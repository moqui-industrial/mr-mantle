// Customer credit (AC-11; mantle.account.CreditServices): the organization's policy for a customer in effect, the
// customer's exposure (unpaid invoices and open orders not yet invoiced, less unapplied payments and the payments authorized
// on the open orders), the check of an order on approval, which may put it on a Credit hold, the release of a credit hold
// with its decision, and the policy writers. An organization without a policy is never checked.
// hemp: mr-mantle:process/CheckCredit
const lib = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
const {find, one, rows, call, denied, has} = lib
const POLICY = "mantle.account.billing.CustomerCreditPolicy"
// a credit hold's release is the one approval model's (plans/archive/Data-Model-Review.md M5, R43): kind AakCreditHold on the hold,
// with the facts it was decided on in CreditHoldRelease, keyed by its decision
const KIND = "AakCreditHold"
const RELEASE = "mantle.account.billing.CreditHoldRelease"
const approvals = () => ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")
const orderFacts = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
const I = lib.invoiceEntity
const aging = () => ec.resource.script("component://mr-mantle/service/mantle/ledger/Aging.js")
const HOLD = "mantle.order.OrderHoldReason"
const OPEN_INVOICE_STATUSES = ec.resource.script("component://mr-mantle/service/mantle/ledger/InvoiceBalances.js").openStatuses
const OPEN_ORDER_STATUSES = ["OrderPlaced", "OrderProcessing", "OrderApproved", "OrderHold", "OrderSent"]
const cf = () => ec.entity.conditionFactory
const today = organizationPartyId => lib.entityLib.todayOf(organizationPartyId)
const startOf = (day, organizationPartyId) => lib.entityLib.dayStartOf(day, organizationPartyId)
const dayNumber = day => {
    const [year, month, date] = String(day).split("-").map(Number)
    return Date.UTC(year, month - 1, date) / 86400000
}
const money = (value, currency) => ec.l10n.formatCurrency(toDecimal(value ?? 0), currency)

// The policy in effect for a customer: its own row, else the organization's default (no customer).
function policyFor(organizationPartyId, customerPartyId, date = ec.user.nowTimestamp) {
    const dated = query =>
        query
            .condition(cf().makeConditionDate("fromDate", "thruDate", date))
            .orderBy("-fromDate")
            .limit(1)
            .list()
    const own = customerPartyId ? Array.from(dated(find(POLICY, {organizationPartyId, customerPartyId}))) : []
    if (own.length) return Object.assign(lib.map(own[0]), {source: "customer"})
    const fallback = Array.from(dated(find(POLICY, {organizationPartyId}).condition("customerPartyId", "is-null", null)))
    return fallback.length ? Object.assign(lib.map(fallback[0]), {source: "organization"}) : null
}

// What the customer owes and has committed to in one currency, each part summed in its query: unpaid issued invoices,
// open order parts less what was billed of them, less unapplied payments and the payments authorized on its orders.
// With overdue, the oldest invoice portion past due (P8's due schedule less what was applied, as the aging reads it); a
// customer with more unpaid invoices than that check reads is incomplete, which a policy treats as over, never as a pass.
const OVERDUE_LIMIT = 1000
function exposure(organizationPartyId, customerPartyId, currencyUomId, overdue = false) {
    const sum = (entity, conditions, field, extra = query => query) =>
        toDecimal(extra(find(entity, conditions)).selectField(field).one()?.[field] ?? 0)
    const unpaid = sum(
        "mantle.account.invoice.CollectionOverdueSummary",
        {organizationPartyId, direction: "receivable", toPartyId: customerPartyId, currencyUomId},
        "overdueTotal",
        query => query.condition("statusId", "in", OPEN_INVOICE_STATUSES).condition("unpaidTotal", "greater", toDecimal(0))
    )
    const parts = {vendorPartyId: organizationPartyId, customerPartyId, currencyUomId}
    const openParts = query => query.condition("partStatusId", "in", OPEN_ORDER_STATUSES)
    // a recurring base (RecurringTemplate, X5) is the next period's template, never an open order (mr-pass impl-shop P7)
    const notBase = query =>
        openParts(query).condition(
            ec.entity.conditionFactory.makeCondition(
                [
                    ec.entity.conditionFactory.makeCondition("orderPurposeEnumId", "is-null", null),
                    // nor a Sales quote template (impl-sales P12)
                    ec.entity.conditionFactory.makeCondition("orderPurposeEnumId", "not-in", [
                        "OrpRecurringTemplate",
                        "OrpSalesQuoteTemplate"
                    ])
                ],
                "or"
            )
        )
    const ordered = sum("mantle.order.CreditOpenOrderSum", parts, "partTotalSum", notBase)
    const billed = sum("mantle.order.CreditOrderBillingSum", parts, "billedSum", openParts)
    const payments = {fromPartyId: customerPartyId, toPartyId: organizationPartyId, amountUomId: currencyUomId}
    const unapplied = sum("mantle.account.payment.CreditPaymentSum", payments, "unappliedSum", query =>
        query.condition("statusId", "in", ["PmntDelivered", "PmntConfirmed"]).condition("unappliedTotal", "greater", toDecimal(0))
    )
    // payments authorized on the customer's open orders only
    const authorized = sum("mantle.account.payment.CreditOrderPaymentSum", payments, "amountSum", query =>
        query.condition("statusId", "PmntAuthorized").condition("orderStatusId", "in", OPEN_ORDER_STATUSES)
    )
    const round = value => ec.l10n.roundCurrency(value, currencyUomId)
    const uninvoiced = ordered.subtract(billed).compare(0) > 0 ? ordered.subtract(billed) : toDecimal(0)
    const out = {
        currencyUomId,
        unpaidInvoices: round(unpaid),
        openOrders: round(uninvoiced),
        unappliedPayments: round(unapplied),
        authorizedPayments: round(authorized),
        exposure: round(unpaid.add(uninvoiced).subtract(unapplied).subtract(authorized)),
        overdueInvoices: round(toDecimal(0)),
        oldestDueDate: null,
        overdueDays: 0,
        incomplete: false
    }
    if (!overdue) return out
    const invoices = Array.from(
        find("mantle.account.invoice.InvoiceAndOrganization", {organizationPartyId, direction: "receivable", toPartyId: customerPartyId, currencyUomId})
            .condition("statusId", "in", OPEN_INVOICE_STATUSES)
            .condition("unpaidTotal", "greater", toDecimal(0))
            .orderBy("invoiceDate")
            .limit(OVERDUE_LIMIT + 1)
            .list()
    )
    out.incomplete = invoices.length > OVERDUE_LIMIT
    const late = aging().pastDue(invoices.slice(0, OVERDUE_LIMIT), today(organizationPartyId))
    const rows = Object.values(late)
    out.overdueInvoices = round(rows.reduce((total, row) => total.add(row.amount), toDecimal(0)))
    out.oldestDueDate = rows.map(row => row.oldestDueDay).sort()[0] || null
    out.overdueDays = out.oldestDueDate ? dayNumber(today(organizationPartyId)) - dayNumber(out.oldestDueDate) : 0
    return out
}

// The finding of a policy over an exposure: pass, or the policy's action with each reason.
function judge(policy, numbers, orderCurrency, customerName) {
    const reasons = []
    const currency = policy.currencyUomId
    if (orderCurrency && currency && orderCurrency !== currency)
        reasons.push({
            code: "CURRENCY_DIFFERENT",
            message: "the order is in " + orderCurrency + " and the credit limit in " + currency
        })
    if (policy.creditLimit != null && numbers.exposure.compare(policy.creditLimit) > 0)
        reasons.push({
            code: "CREDIT_LIMIT_EXCEEDED",
            message: "exposure " + money(numbers.exposure, currency) + " is over the limit " + money(policy.creditLimit, currency)
        })
    if (numbers.incomplete)
        reasons.push({
            code: "CREDIT_INCOMPLETE",
            message: "the customer has more unpaid invoices than the credit check reads"
        })
    if (policy.overdueDaysLimit != null && numbers.overdueDays > Number(policy.overdueDaysLimit))
        reasons.push({
            code: "OVERDUE_LIMIT_EXCEEDED",
            message: "an invoice is " + numbers.overdueDays + " days overdue (limit " + policy.overdueDaysLimit + ")"
        })
    if (!reasons.length) return {resultEnumId: "pass", reasons, warning: null}
    const resultEnumId = policy.actionEnumId === "CpaHold" ? "hold" : "warn"
    return {
        resultEnumId,
        reasons,
        warning:
            "Credit " +
            (resultEnumId === "hold" ? "hold" : "warning") +
            " for " +
            customerName +
            ": " +
            reasons.map(row => row.message).join("; ")
    }
}

// The credit check of an order: each sales part (an internal organization selling to an outside customer), or the part
// given, against its customer's policy. A part released by a credit decision that has not expired passes while the exposure is not
// above the decision's. With placeHold a Hold result holds the part (the whole order when it has one part) and notifies the
// organization's credit managers (CreditHoldRelease). The answer is the part found worst, with every part held.
function evaluate(p) {
    const pass = {resultEnumId: "pass", reasons: [], warning: null, held: false, heldPartSeqIds: []}
    const header = one("mantle.order.OrderHeader", {orderId: p.orderId})
    if (!header) return pass
    const allParts = rows("mantle.order.OrderPart", {orderId: p.orderId})
    const vendors = [...new Set(allParts.map(row => row.vendorPartyId).filter(Boolean))]
    // most organizations have no credit policy: one indexed count and the check is done
    if (!vendors.length || !find(POLICY).condition("organizationPartyId", "in", vendors).count()) return pass
    const internal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    // an edit of an order (forEdit, SalesOrderEdits.js): a part on hold is checked as the status its holds return it to
    const facts = p.forEdit ? orderFacts().factsOf(p.orderId) : null
    // an order change (SEC-BAP-91): a part held by the change's own Change hold alone is checked as the status it returns to,
    // and a change (or its preview, forChange) checks an approved part too
    const changeHold = p.changeHoldReasonId ? one(HOLD, {orderHoldReasonId: p.changeHoldReasonId}) : null
    const openHolds = changeHold ? rows(HOLD, {orderId: p.orderId}).filter(row => !row.releasedDate) : []
    const statusOf = part =>
        facts
            ? orderFacts().standingStatus(facts, part)
            : changeHold &&
                part.statusId === "OrderHold" &&
                (!changeHold.orderPartSeqId || changeHold.orderPartSeqId === part.orderPartSeqId) &&
                openHolds.every(row => row.orderHoldReasonId === changeHold.orderHoldReasonId)
              ? changeHold.returnStatusId || "OrderPlaced"
              : part.statusId
    const checked = ["OrderPlaced", "OrderProcessing"].concat(changeHold || p.forChange ? ["OrderApproved"] : [])
    const salesParts = allParts.filter(
        part =>
            (!p.orderPartSeqId || part.orderPartSeqId === p.orderPartSeqId) &&
            // only a part awaiting approval: an approved, held or completed part is never checked or held, but for a change
            checked.includes(statusOf(part)) &&
            internal(part.vendorPartyId) &&
            part.customerPartyId &&
            !internal(part.customerPartyId)
    )
    const rank = {pass: 0, warn: 1, hold: 2}
    let worst = null
    const heldPartSeqIds = []
    for (const part of salesParts) {
        const out = evaluatePart(p, header, part, allParts.length > 1)
        if (!out) continue
        if (out.held) heldPartSeqIds.push(part.orderPartSeqId)
        if (!worst || rank[out.resultEnumId] > rank[worst.resultEnumId]) worst = out
    }
    if (!worst) return pass
    return Object.assign(worst, {held: heldPartSeqIds.length > 0, heldPartSeqIds})
}
// A release decision for the order (or the part) that stands now: the release of one of its credit holds whose approval still
// holds (Approvals.js holds: approved, not past its decision's expireDate), with the facts it was decided on
// ({approvalDecisionId, exposureAmount, currencyUomId}), the newest first; null when none does.
function standingRelease(orderId, orderPartSeqId) {
    const held = rows(HOLD, {orderId, holdTypeEnumId: "OhtCredit"})
        .filter(row => !row.orderPartSeqId || row.orderPartSeqId === orderPartSeqId)
        .sort((a, b) => (lib.ms(b.placedDate) ?? 0) - (lib.ms(a.placedDate) ?? 0))
    const engine = approvals()
    for (const hold of held) {
        const standing = engine.holds(KIND, hold.orderHoldReasonId)
        if (!standing.holds) continue
        const decision = Array.from(
            find("mantle.approval.ApprovalDecision", {approvalId: standing.approvalId, decisionEnumId: "AdrApproved"})
                .orderBy("-decisionDate")
                .limit(1)
                .list()
        )[0]
        const facts = decision ? one(RELEASE, {approvalDecisionId: decision.approvalDecisionId}) : null
        if (decision)
            return {
                approvalDecisionId: decision.approvalDecisionId,
                exposureAmount: facts?.exposureAmount ?? null,
                currencyUomId: facts?.currencyUomId || null
            }
    }
    return null
}
function evaluatePart(p, header, part, multiPart) {
    const organizationPartyId = part.vendorPartyId,
        customerPartyId = part.customerPartyId
    const policy = policyFor(organizationPartyId, customerPartyId)
    if (!policy) return null
    const base = {
        held: false,
        orderHoldReasonId: null,
        organizationPartyId,
        customerPartyId,
        customerCreditPolicyId: policy.customerCreditPolicyId,
        creditLimit: policy.creditLimit,
        overdueDaysLimit: policy.overdueDaysLimit,
        currencyUomId: policy.currencyUomId || header.currencyUomId
    }
    const currencyUomId = base.currencyUomId
    const numbers = exposure(organizationPartyId, customerPartyId, currencyUomId, policy.overdueDaysLimit != null)
    // a part not yet counted as open (an approval of an order in another state) adds its own total
    if (!OPEN_ORDER_STATUSES.includes(part.statusId) && header.currencyUomId === currencyUomId)
        numbers.exposure = numbers.exposure.add(part.partTotal ?? header.grandTotal ?? 0)
    // a release covers the exposure it was decided on (exposureAmount): one the customer's exposure has since risen past, in the
    // decision's currency, does not stand, and the order is checked again
    const decision = standingRelease(p.orderId, part.orderPartSeqId)
    const outgrown =
        !!decision &&
        (decision.exposureAmount == null ||
            (decision.currencyUomId || currencyUomId) !== currencyUomId ||
            numbers.exposure.compare(toDecimal(decision.exposureAmount)) > 0)
    if (decision && !outgrown)
        return Object.assign(base, {
            resultEnumId: "pass",
            reasons: [{code: "CREDIT_RELEASED", message: "released by the credit decision " + decision.approvalDecisionId}],
            warning: null,
            exposure: null,
            overdueDays: null
        })
    const names = lib.partyNames([customerPartyId])
    const finding = judge(policy, numbers, header.currencyUomId, names[customerPartyId] || customerPartyId)
    const out = Object.assign(base, finding, {exposure: numbers.exposure, overdueDays: numbers.overdueDays})
    if (finding.resultEnumId !== "hold" || !p.placeHold) return out
    const placed = call("mantle.order.OrderServices.hold#Order", {
        orderId: p.orderId,
        orderPartSeqId: multiPart ? part.orderPartSeqId : null,
        holdTypeEnumId: "OhtCredit",
        holdComment: finding.warning.slice(0, 255)
    })
    out.held = true
    out.orderHoldReasonId = placed.orderHoldReasonId
    if (!placed.alreadyHeld)
        ec.resource.script("component://mr-mantle/service/mantle/account/Payables.js").execute("notify", {
            topic: "CreditHoldRelease",
            permission: "CREDIT_HOLD_RELEASE",
            organizationPartyId,
            recordEntityName: "mantle.order.OrderHeader",
            recordId: p.orderId,
            message: {
                orderId: p.orderId,
                orderPartSeqId: multiPart ? part.orderPartSeqId : null,
                organizationPartyId,
                customerPartyId,
                customerName: names[customerPartyId] || customerPartyId,
                exposure: String(numbers.exposure),
                creditLimit: policy.creditLimit == null ? null : String(policy.creditLimit),
                currencyUomId
            }
        })
    return out
}

// An order's open credit hold (the part's when one is named) and its sales part, for a credit manager of its organization.
function heldOrder(p, permission) {
    const reasons = rows(HOLD, {orderId: p.orderId, holdTypeEnumId: "OhtCredit"})
        .filter(row => !row.releasedDate)
        .filter(row => !p.orderPartSeqId || row.orderPartSeqId === p.orderPartSeqId)
    const reason = reasons[0] || null
    const parts = rows("mantle.order.OrderPart", {orderId: p.orderId})
    const part =
        parts.find(row => reason?.orderPartSeqId && row.orderPartSeqId === reason.orderPartSeqId) ||
        parts.find(row => one("mantle.party.PartyRole", {partyId: row.vendorPartyId, roleTypeId: "OrgInternal"}))
    if (!part) denied("ORDER_UNAVAILABLE", "The order is not available")
    lib.organization(part.vendorPartyId, permission)
    return {part, reason, organizationPartyId: part.vendorPartyId, customerPartyId: part.customerPartyId}
}

const accountingApprovers = () => ec.resource.script("component://mr-mantle/service/mantle/account/AccountingApprovers.js")

// Release a credit hold with a reason: its approval (kind AakCreditHold) is asked by the hold itself and decided by the caller
// at once, who must be a candidate of its step (a holder of CREDIT_HOLD_RELEASE among the organization's users, or an
// all-organizations holder, with no rule) and not the order's enterer or placer unless the organization allows self-approval (SELF_APPROVAL); the decision stands until
// expireDate (the credit check passes the order, or its part, while it does and the customer's exposure is not above the one it was
// made on) and CreditHoldRelease keeps the exposure and limit it was made on. The hold is then released (release#OrderHold, which
// returns the order to where it was when no other reason is open) and its notifications marked read. An order back in Placed then
// goes through Mantle's automatic approval (autoApprove#Order), which approves it when its payments cover it and its checks pass;
// otherwise it waits for an approver.
// An organization whose rules ask for more than one approver keeps the hold until the approval is complete (pending).
function release(p) {
    const reasonText = String(p.reason || "").trim()
    if (!reasonText) denied("REASON_REQUIRED", "Give the reason for releasing the hold")
    const scope = heldOrder(p, "CREDIT_HOLD_RELEASE")
    if (!scope.reason) denied("HOLD_UNAVAILABLE", "The order has no open credit hold")
    if (p.expireDate && lib.ms(p.expireDate) <= lib.ms(ec.user.nowTimestamp))
        denied("EXPIRE_DATE_PAST", "The decision must stand until a later day")
    const header = one("mantle.order.OrderHeader", {orderId: p.orderId})
    const policy = policyFor(scope.organizationPartyId, scope.customerPartyId)
    const currencyUomId = policy?.currencyUomId || header.currencyUomId
    const numbers = exposure(scope.organizationPartyId, scope.customerPartyId, currencyUomId)
    const holdId = scope.reason.orderHoldReasonId
    const engine = approvals()
    const asked = engine.summary(KIND, holdId, scope.organizationPartyId)
    const approvalId = asked?.waiting
        ? asked.approvalId
        : engine.request({
              approvalKindEnumId: KIND,
              recordId: holdId,
              organizationPartyId: scope.organizationPartyId,
              amount: numbers.exposure,
              currencyUomId,
              systemRequest: true
          }).approvalId
    const decided = engine.decide({
        approvalId,
        recordId: holdId,
        decision: "approve",
        reason: reasonText.slice(0, 255),
        expireDate: p.expireDate || null
    })
    for (const approvalDecisionId of decided.approvalDecisionIds)
        call("create#" + RELEASE, {
            approvalDecisionId,
            organizationPartyId: scope.organizationPartyId,
            orderHoldReasonId: holdId,
            customerPartyId: scope.customerPartyId,
            exposureAmount: numbers.exposure,
            creditLimit: policy?.creditLimit ?? null,
            currencyUomId
        })
    if (!decided.complete)
        return {
            approvalId,
            approvalDecisionId: decided.approvalDecisionId,
            approvalStatusId: decided.statusId,
            statusId: header.statusId,
            stillHeld: true
        }
    const released = call("mantle.order.OrderServices.release#OrderHold", {
        orderHoldReasonId: holdId,
        releaseComment: reasonText.slice(0, 255)
    })
    ec.resource.script("component://mr-mantle/service/mantle/account/Payables.js").execute("clearNotices", {
        topic: "CreditHoldRelease",
        recordEntityName: "mantle.order.OrderHeader",
        recordId: p.orderId
    })
    if (!released.stillHeld && one("mantle.order.OrderHeader", {orderId: p.orderId})?.statusId === "OrderPlaced")
        call("mantle.order.OrderServices.autoApprove#Order", {orderId: p.orderId})
    const after = one("mantle.order.OrderHeader", {orderId: p.orderId})
    const partAfter = scope.reason.orderPartSeqId
        ? one("mantle.order.OrderPart", {orderId: p.orderId, orderPartSeqId: scope.reason.orderPartSeqId})
        : null
    return {
        approvalId,
        approvalDecisionId: decided.approvalDecisionId,
        approvalStatusId: decided.statusId,
        statusId: (partAfter || after).statusId,
        stillHeld: released.stillHeld
    }
}
// The recent releases of a customer's holds by the organization, newest first, as a reader sees them: the order (and part),
// who released it, when, why, until when, and the exposure and limit it was decided on.
function releasesOf(organizationPartyId, customerPartyId, limit = 20) {
    const facts = rows(RELEASE, {customerPartyId})
    if (!facts.length) return []
    const byId = Object.fromEntries(facts.map(row => [row.approvalDecisionId, row]))
    const decisions = Array.from(
        find("mantle.approval.ApprovalDecision")
            .condition("approvalDecisionId", "in", Object.keys(byId))
            .orderBy("-decisionDate")
            .list()
    )
    const out = []
    for (const decision of decisions) {
        const approval = one("mantle.approval.Approval", {approvalId: decision.approvalId})
        if (approval?.organizationPartyId !== organizationPartyId) continue
        const fact = byId[decision.approvalDecisionId]
        const hold = one(HOLD, {orderHoldReasonId: fact.orderHoldReasonId})
        out.push(
            lib.display({
                approvalDecisionId: decision.approvalDecisionId,
                approvalId: decision.approvalId,
                orderId: hold?.orderId || null,
                orderPartSeqId: hold?.orderPartSeqId || null,
                orderHoldReasonId: fact.orderHoldReasonId,
                organizationPartyId,
                customerPartyId,
                decisionEnumId: decision.decisionEnumId,
                reason: decision.reason,
                decidedByUserId: decision.decidedByUserId,
                decidedDate: decision.decisionDate,
                expireDate: decision.expireDate,
                exposureAmount: fact.exposureAmount,
                creditLimit: fact.creditLimit,
                currencyUomId: fact.currencyUomId
            })
        )
        if (out.length >= limit) break
    }
    return out
}
// answer#ApprovalKind, the hook of AakCreditHold (mantle.approval.ApprovalServices.define#Kind): a hold's revision is its
// placement (its release changes the row, not what was decided), its words (an order held for credit, never an amount),
// the order's enterer and placer as the authors of every step (a second person releases), and the organization's
// allowAccountingSelfApproval as its self-approval policy where a rule says nothing.
function answerKind(p) {
    const holdId = p.recordId == null ? null : String(p.recordId)
    const hold = holdId ? one(HOLD, {orderHoldReasonId: holdId}) : null
    switch (p.hookOperation) {
        case "kind":
            // its approvers are accounting's users of the organization, and an all-organizations holder decides too
            return {defaultRoleText: "Credit manager", approvers: true, holdsPermission: true}
        case "approvers":
        case "mayDecide":
        case "holdsPermission":
            return accountingApprovers().answer(p)
        case "revision":
            return hold ? {revision: "placed:" + String(lib.ms(hold.placedDate) ?? 0)} : {}
        case "describe":
            return {
                label: "credit hold of order " + (hold?.orderId || holdId),
                message: {orderId: hold?.orderId || null, orderPartSeqId: hold?.orderPartSeqId || null, subjectText: "a credit hold"}
            }
        case "facts": {
            const authors = hold ? orderAuthors(hold.orderId) : []
            const byPolicy = {default: authors}
            for (const approvalPolicyId of Array.from(p.approvalPolicyIds || [])) byPolicy[approvalPolicyId] = authors
            return {
                contributorsByPolicy: byPolicy,
                selfApprovalAllowed:
                    p.organizationPartyId && lib.policy.preference(p.organizationPartyId).allowAccountingSelfApproval === "Y"
                        ? "Y"
                        : null
            }
        }
        case "candidates":
        case "completed":
            return {}
    }
    throw new Error("Unknown approval hook operation " + p.hookOperation)
}
// The users who entered or placed an order: the enterer party's accounts and whoever moved it to Placed (its audit log), but for a
// hold's release, which places nothing: who released one credit hold may release the next.
function orderAuthors(orderId) {
    const header = one("mantle.order.OrderHeader", {orderId})
    if (!header) return []
    const users = header.enteredByPartyId ? rows("moqui.security.UserAccount", {partyId: header.enteredByPartyId}).map(row => row.userId) : []
    for (const row of Array.from(
        find("moqui.entity.EntityAuditLog", {
            changedEntityName: "mantle.order.OrderHeader",
            changedFieldName: "statusId",
            pkPrimaryValue: orderId,
            newValueText: "OrderPlaced"
        }).list()
    ))
        if (row.changedByUserId && row.oldValueText !== "OrderHold") users.push(row.changedByUserId)
    return [...new Set(users)]
}

// A customer's credit for a reader: the policy in effect and its history, the exposure in its currency (the
// organization's base currency without one), what is left of the limit, the open credit holds and recent decisions.
function status(p) {
    const organizationPartyId = lib.organization(p.organizationPartyId, "CUSTOMER_CREDIT_VIEW")
    const customerPartyId = p.customerPartyId
    const customer = customerPartyId ? one("mantle.party.Party", {partyId: customerPartyId}) : null
    if (!customer || (customer.privateOwnerUserId && customer.privateOwnerUserId !== ec.user.userId))
        denied("CUSTOMER_UNAVAILABLE", "The customer is not available")
    const policy = policyFor(organizationPartyId, customerPartyId)
    const preference = lib.policy.preference(organizationPartyId)
    const currencyUomId = policy?.currencyUomId || preference.baseCurrencyUomId || null
    const numbers = currencyUomId ? exposure(organizationPartyId, customerPartyId, currencyUomId, true) : null
    const history = Array.from(find(POLICY, {organizationPartyId, customerPartyId}).orderBy("-fromDate").limit(20).list()).map(
        row => lib.display(row)
    )
    const holdRows = []
    const heldParts = Array.from(
        find("mantle.order.OrderHeaderAndPart", {vendorPartyId: organizationPartyId, customerPartyId, partStatusId: "OrderHold"})
            .selectField("orderId")
            .selectField("grandTotal")
            .selectField("currencyUomId")
            .limit(100)
            .list()
    )
    const heldIds = [...new Set(heldParts.map(row => row.orderId))]
    if (heldIds.length)
        for (const reason of find(HOLD, {holdTypeEnumId: "OhtCredit"})
            .condition("orderId", "in", heldIds)
            .condition("releasedDate", "is-null", null)
            .orderBy("placedDate")
            .list()) {
            const order = heldParts.find(row => row.orderId === reason.orderId)
            holdRows.push(
                Object.assign(lib.display(reason), {
                    grandTotal: order?.grandTotal ?? null,
                    currencyUomId: order?.currencyUomId ?? null
                })
            )
        }
    const decisions = releasesOf(organizationPartyId, customerPartyId)
    const available =
        policy?.creditLimit != null && numbers
            ? ec.l10n.roundCurrency(toDecimal(policy.creditLimit).subtract(numbers.exposure), currencyUomId)
            : null
    return {
        policy: policy ? lib.display(policy) : null,
        policyHistory: history,
        exposure: numbers,
        available,
        currencyUomId,
        holds: holdRows,
        decisions,
        canEditPolicy: has("ACCOUNTING_ADMIN") || has("CREDIT_HOLD_RELEASE"),
        canRelease: has("CREDIT_HOLD_RELEASE")
    }
}

// Store a customer's policy (or, isDefault, the organization's default): the row in effect ends and the next starts, with the
// reason and each setting not sent kept, unless nothing changed; ended ends it. Why a row ended is the change reason of its thruDate in the audit log; its own
// reason stays (createdByUserId, filled on create, is who started it).
function store(p) {
    const isDefault = !!p.isDefault
    const organizationPartyId = lib.organization(p.organizationPartyId, isDefault ? "ACCOUNTING_ADMIN" : null)
    if (!isDefault && !has("ACCOUNTING_ADMIN") && !has("CREDIT_HOLD_RELEASE"))
        denied("PERMISSION_DENIED", "ACCOUNTING_ADMIN or CREDIT_HOLD_RELEASE authority is required")
    const customerPartyId = isDefault ? null : p.customerPartyId
    if (!isDefault) {
        const customer = customerPartyId ? one("mantle.party.Party", {partyId: customerPartyId}) : null
        if (!customer || (customer.privateOwnerUserId && customer.privateOwnerUserId !== ec.user.userId))
            denied("CUSTOMER_UNAVAILABLE", "The customer is not available")
    }
    const changeReason = String(p.changeReason || "").trim()
    if (!changeReason) denied("CHANGE_REASON_REQUIRED", "Give the reason for the change")
    const reasons = Object.fromEntries(
        ["currencyUomId", "creditLimit", "overdueDaysLimit", "actionEnumId", "fromDate", "thruDate", "changeReason"].map(field => [
            field + "_changeReason",
            changeReason
        ])
    )
    const lockKey = {organizationPartyId}
    find("mantle.party.Party", {partyId: organizationPartyId}).forNoKeyUpdate(true).one()
    let query = find(POLICY, lockKey).condition(cf().makeConditionDate("fromDate", "thruDate", ec.user.nowTimestamp))
    query = customerPartyId
        ? query.condition("customerPartyId", customerPartyId)
        : query.condition("customerPartyId", "is-null", null)
    const current = Array.from(query.list())
    const end = () => {
        for (const row of current)
            call("update#" + POLICY, {
                customerCreditPolicyId: row.customerCreditPolicyId,
                thruDate: ec.user.nowTimestamp,
                thruDate_changeReason: changeReason
            })
    }
    if (p.ended === "Y") {
        end()
        return {customerCreditPolicyId: null, changed: current.length > 0}
    }
    // a setting not sent is the one of the row in effect (M4); one sent empty is cleared. A service's parameter that was not passed
    // reads as null, so a sent one is told by its presence (Object.hasOwn), not by its value. A request that sends none stores
    // nothing.
    const settings = ["currencyUomId", "actionEnumId", "creditLimit", "overdueDaysLimit"]
    if (!settings.some(field => Object.hasOwn(p, field))) denied("POLICY_EMPTY", "Give a credit limit or overdue days")
    p = Object.assign(
        {},
        p,
        Object.fromEntries(
            settings.map(field => [field, Object.hasOwn(p, field) || current.length !== 1 ? p[field] : current[0][field]])
        )
    )
    const preference = lib.policy.preference(organizationPartyId)
    const currencyUomId = p.currencyUomId || preference.baseCurrencyUomId
    if (!currencyUomId) denied("CURRENCY_REQUIRED", "Choose the currency of the limit")
    const actionEnumId = p.actionEnumId || "CpaHold"
    if (!["CpaWarn", "CpaHold"].includes(actionEnumId)) denied("ACTION_INVALID", "Choose warn or hold")
    let creditLimit = null
    if (p.creditLimit != null && p.creditLimit !== "") {
        creditLimit = toDecimal(p.creditLimit)
        if (creditLimit.compare(0) < 0) denied("LIMIT_INVALID", "The credit limit is not negative")
        creditLimit = ec.l10n.roundCurrency(creditLimit, currencyUomId)
    }
    let overdueDaysLimit = null
    if (p.overdueDaysLimit != null && p.overdueDaysLimit !== "") {
        overdueDaysLimit = Number(p.overdueDaysLimit)
        if (!Number.isInteger(overdueDaysLimit) || overdueDaysLimit < 0)
            denied("OVERDUE_DAYS_INVALID", "The overdue days are a whole number, not negative")
    }
    if (creditLimit == null && overdueDaysLimit == null) denied("POLICY_EMPTY", "Give a credit limit or overdue days")
    const same =
        current.length === 1 &&
        current[0].currencyUomId === currencyUomId &&
        current[0].actionEnumId === actionEnumId &&
        String(current[0].creditLimit ?? "") === String(creditLimit ?? "") &&
        String(current[0].overdueDaysLimit ?? "") === String(overdueDaysLimit ?? "")
    if (same) return {customerCreditPolicyId: current[0].customerCreditPolicyId, changed: false}
    end()
    const created = call("create#" + POLICY, {
        organizationPartyId,
        customerPartyId,
        currencyUomId,
        creditLimit,
        overdueDaysLimit,
        actionEnumId,
        fromDate: ec.user.nowTimestamp,
        changeReason,
        ...reasons
    })
    return {customerCreditPolicyId: created.customerCreditPolicyId, changed: true}
}

const operations = {evaluate, release, status, store, answerKind}
;({
    policyFor,
    exposure,
    execute(op, parameters) {
        if (!operations[op]) throw new Error("Unknown credit operation " + op)
        return operations[op](parameters)
    }
})
