// The approvals of invoices and payment runs on the one approval model (mantle.approval; plans/archive/Data-Model-Review.md M5, R27,
// R39; plans/archive/data-model-review/Accounting.md 3.5). The approval is on an organization's own book of an invoice: AakInvoice for
// its receivable book (its issue), AakPayable for its payable book (a bill), told apart by kind and organizationPartyId; and
// AakPaymentRun for a run, with PaymentRunApprovalFact (the approved total); AakPayment is a single payment's (PaymentApprovals.js,
// which says when one needs it, its revision and its authors). The record's revision is the hook's: an invoice's
// draft fingerprint (InvoiceWorkflowLib.fingerprint), a run's selection version (PaymentRuns.js version). Who drafted or changed
// an invoice or a run is an ApprovalContributor row of it; none of them approves it unless the organization allows
// self-approval (PartyAcctgPreference.allowAccountingSelfApproval, SEC-BOS-126), and its approval is then marked self-approved.
//
// Where the kind requires an approval of the record now (its organization's rules, or the default step: a payment run always,
// an invoice where invoiceApprovalRequired is Y), it is asked and decided through the engine (request, decide): rules,
// quorum, steps and separation apply, and an approval complete only when every step is. Who may decide a step is accounting's
// own (the hook's approvers): the holders of the step's permission who work for the organization (an agent, employee or
// member of it or of an organization it rolls up to, AccountingApprovers.usersOf); an accounting administrator access holder or an
// administrator decides too (mayDecide) without being listed; who holds a permission is read as ProductAccess.has reads it
// (holdsPermission: an administrator holds every one, a project client none). The workflow checks the permission and the
// contributors first, for its own refusals. Where nothing is required (an invoice of an organization that does not approve its
// invoices and has no rule of the kind, R39's payer of a bill its organization does not approve) the workflow's check is the decision, recorded (engine.record AdsPerson); an
// opening bill is recorded as imported (AdsImport). engine.holds then answers whether it still holds at the action: a changed
// draft or selection no longer matches its revision. The hook (InvoiceApprovalServices answer#ApprovalKind) answers the
// revision, the words, the organization's switches and the approvers.
// hemp: mr-mantle:process/ApproveBill
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, call} = lib
const engine = () => ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")

const INVOICE = "mantle.account.invoice.Invoice"
const RUN = "mantle.account.payment.PaymentRun"
const APPROVAL = "mantle.approval.Approval"
const DECISION = "mantle.approval.ApprovalDecision"
const CONTRIBUTOR = "mantle.approval.ApprovalContributor"
const RUN_FACT = "mantle.account.payment.PaymentRunApprovalFact"
const RUN_KIND = "AakPaymentRun"
const PAYMENT_KIND = "AakPayment"
const payments = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentApprovals.js")

const kindOfDirection = direction => (direction === "payable" ? "AakPayable" : "AakInvoice")
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")

// ===== contributors =====
// A user who drafted (creator) or changed an invoice or a run: written in the transaction of the change.
function contribute(recordEntityName, recordId, options = {}) {
    if (!text(recordId)) return
    engine().contribute(recordEntityName, recordId, options)
}
const contributeInvoice = (invoiceId, options = {}) => contribute(INVOICE, invoiceId, options)
// The user's contribution to a record: null, "creator" (drafted it and changed nothing since) or "changer".
function contributionOf(recordEntityName, recordId, userId = ec.user.userId) {
    if (!userId || !text(recordId)) return null
    const row = one(CONTRIBUTOR, {recordEntityName, recordId: text(recordId), userId})
    if (!row) return null
    const changed = row.isCreator !== "Y" || (lib.ms(row.lastDate) ?? 0) > (lib.ms(row.firstDate) ?? 0)
    return changed ? "changer" : "creator"
}
const contributorsOf = (recordEntityName, recordId) => engine().contributorsOf(recordEntityName, recordId)
// An invoice drafted, as a data load names it, by another user than the one loading it: its contributors are that user alone.
function setDrafter(invoiceId, userId) {
    for (const row of rows(CONTRIBUTOR, {recordEntityName: INVOICE, recordId: text(invoiceId)}))
        call("delete#" + CONTRIBUTOR, {recordEntityName: INVOICE, recordId: row.recordId, userId: row.userId})
    contributeInvoice(invoiceId, {userId, creator: true})
}

// ===== a record's approvals =====
function latestOf(approvalKindEnumId, recordEntityName, recordId, organizationPartyId, statusIds = null) {
    const query = find(APPROVAL, {approvalKindEnumId, recordEntityName, recordId: text(recordId)})
    if (organizationPartyId) query.condition("organizationPartyId", organizationPartyId)
    if (statusIds) query.condition("statusId", "in", statusIds)
    return Array.from(query.orderBy(["-requestedDate", "-approvalId"]).limit(1).list())[0] || null
}
// The last approval of a record that was approved (approved now, or voided by a later change), as its columns once read:
// {approvalId, statusId, approvedByUserId, approvedDate, isSelfApproved, approvalDecisionId, voidedDate, voidReason}; null
// when it was never approved.
function lastApproved(approvalKindEnumId, recordEntityName, recordId, organizationPartyId) {
    const approval = latestOf(approvalKindEnumId, recordEntityName, recordId, organizationPartyId, ["ApvApproved", "ApvVoided"])
    if (!approval) return null
    const decision = Array.from(
        find(DECISION, {approvalId: approval.approvalId, decisionEnumId: "AdrApproved"}).orderBy("-decisionDate").limit(1).list()
    )[0]
    return {
        approvalId: approval.approvalId,
        statusId: approval.statusId,
        approvedByUserId: decision?.decidedByUserId || null,
        approvedDate: decision?.decisionDate || approval.closedDate || null,
        isSelfApproved: decision?.isSelfApproved === "Y" ? "Y" : "N",
        approvalDecisionId: decision?.approvalDecisionId || null,
        voidedDate: approval.statusId === "ApvVoided" ? approval.closedDate : null,
        voidReason: approval.statusId === "ApvVoided" ? approval.closeReason || null : null
    }
}

// ===== invoices =====
// The approval fields a reader of a book sees (as InvoiceOrganization's columns were): who approved it last and when, and
// whether it was self-approved; an approval voided by a change of the draft still names its approver.
function bookApproval(book) {
    const found = lastApproved(kindOfDirection(book.direction), INVOICE, book.invoiceId, book.organizationPartyId)
    return {
        approvedByUserId: found?.approvedByUserId || null,
        approvedDate: found?.approvedDate || null,
        isSelfApproved: found ? found.isSelfApproved : null,
        approvalId: found?.approvalId || null
    }
}
// The user who drafted an invoice (its creator contributor), or null.
function drafterOf(invoiceId) {
    const row = rows(CONTRIBUTOR, {recordEntityName: INVOICE, recordId: text(invoiceId)}).find(item => item.isCreator === "Y")
    return row?.userId || null
}
// A book's row (InvoiceOrganization or InvoiceAndOrganization) with its approval and contributors, as a reader reads them:
// approvedByUserId, approvedDate, isSelfApproved, approvalRevision (the revision its approval is bound to), draftedByUserId
// and contributorUserIds (who drafted or changed the invoice).
function bookWithApproval(row) {
    if (!row) return null
    const approval = bookApproval(row)
    const approved = approval.approvalId ? one(APPROVAL, {approvalId: approval.approvalId}) : null
    return Object.assign(lib.map(row), approval, {
        approvalRevision: approved?.recordRevision || null,
        draftedByUserId: drafterOf(row.invoiceId),
        contributorUserIds: contributorsOf(INVOICE, row.invoiceId)
    })
}
// Whether a book was ever approved (a recorded approval, voided or not): its invoice organization is then fixed.
const everApproved = book =>
    !!latestOf(kindOfDirection(book.direction), INVOICE, book.invoiceId, book.organizationPartyId, ["ApvApproved", "ApvVoided"])
// Whether the book's approval holds now: approved at the draft's current fingerprint.
function approvedNow(book) {
    return engine().holds(kindOfDirection(book.direction), book.invoiceId, book.organizationPartyId).holds
}
// The approval of a book by the user, the workflow having checked who may approve it: where the kind requires one now, the
// user's decision of the steps waiting (engine.decide, asked first by the invoice itself when no request of this version
// waits); else the user's decision recorded (none for a job), self-approved where they drafted or changed the invoice, or an
// import's (source AdsImport). recorded: the user's decision recorded whatever the kind requires (R39's payer of a bill its
// organization does not approve, whose payment the workflow decided). Answers {complete (every step approved), approvalId}.
// The facts a book's approval routes by: its kind, the invoice, the book's organization, the invoice's total and currency.
function bookFacts(book) {
    const invoice = one(INVOICE, {invoiceId: book.invoiceId})
    return {
        approvalKindEnumId: kindOfDirection(book.direction),
        recordId: book.invoiceId,
        organizationPartyId: book.organizationPartyId,
        amount: invoice ? workflowLib().totals(invoice).invoiceTotal.abs() : null,
        currencyUomId: invoice?.currencyUomId || null
    }
}
// Whether a book needs an approval now (R39, the finalize of a receivable): a rule of its kind applies to it (its amount band,
// its organization's rules), or the default step (invoiceApprovalRequired Y). Not the switch alone: a rule of an organization
// whose switch is N still requires its approvers.
// added: an amount about to be added to the invoice, so the rules of the total it will have apply.
function approvalRequired(book, added = 0) {
    const facts = bookFacts(book)
    if (facts.amount) facts.amount = facts.amount.add(added)
    return engine().requirementsFor(facts).required
}
function approveBook(book, selfApproved, source = "AdsPerson", recorded = false) {
    return ec.transaction.runUseOrBegin(null, "Record the approval of invoice " + book.invoiceId, () => {
        const facts = bookFacts(book)
        if (!recorded && source === "AdsPerson" && ec.user.userId && engine().requirementsFor(facts).required)
            return decideRecord(facts)
        const made = engine().record(
            Object.assign({}, facts, {decisionSourceEnumId: source, selfApproved: !!selfApproved, amount: null})
        )
        return {complete: true, approvalId: made.approvalId, approvalDecisionIds: [made.approvalDecisionId]}
    })
}
// The user's decision of a record's approval through the engine's route: the request of the record's version waiting (one
// approved whose requirements changed asks only the unmet ones), else a new one the record asks (systemRequest: no
// requester, so the approver deciding at once is not its self). Answers {complete, approvalId, approvalDecisionIds}.
function decideRecord(facts, options = {}) {
    const e = engine()
    const latest = latestOf(
        facts.approvalKindEnumId,
        options.recordEntityName || INVOICE,
        facts.recordId,
        facts.organizationPartyId
    )
    let approvalId = null
    if (latest && latest.statusId === "ApvPending" && e.statusOf(latest) === "ApvPending") approvalId = latest.approvalId
    else if (latest && latest.statusId === "ApvApproved") {
        const held = e.holds(facts.approvalKindEnumId, facts.recordId, facts.organizationPartyId)
        if (held.holds) return {complete: true, approvalId: latest.approvalId, approvalDecisionIds: [], repeated: true}
        if (held.reason === "REQUIREMENT_UNMET")
            approvalId = e.askUnmet(facts.approvalKindEnumId, facts.recordId, facts.organizationPartyId).approvalId
    }
    if (!approvalId) approvalId = e.request(Object.assign({}, facts, {systemRequest: true})).approvalId
    const decided = e.decide({approvalId, decision: "approve", recordId: facts.recordId, expireDate: options.expireDate})
    return {complete: !!decided.complete, approvalId, approvalDecisionIds: Array.from(decided.approvalDecisionIds || [])}
}
// The invoice's draft changed: every approval of each of its books no longer holds (voided, with the reason).
function invoiceChanged(invoiceId, reason = "The draft changed") {
    ec.transaction.runUseOrBegin(null, "Void the approvals of invoice " + invoiceId, () => {
        for (const kind of ["AakInvoice", "AakPayable"])
            engine().recordChanged(kind, invoiceId, {voidApproved: true, always: true, reason})
    })
}

// ===== payment runs =====
// A run's approval as its columns once read: approvedByUserId, approvedDate, approvedTotal, isSelfApproved, and the void of an
// approval its selection changed after (approvalVoidedDate, approvalVoidReason).
function runApproval(run) {
    const found = lastApproved(RUN_KIND, RUN, run.paymentRunId, run.organizationPartyId)
    const fact = found?.approvalDecisionId ? one(RUN_FACT, {approvalDecisionId: found.approvalDecisionId}) : null
    const approved = found?.statusId === "ApvApproved"
    return {
        approvedByUserId: found?.approvedByUserId || null,
        approvedDate: found?.approvedDate || null,
        approvedTotal: approved ? (fact?.approvedTotal ?? null) : null,
        isSelfApproved: found ? found.isSelfApproved : null,
        approvalVoidedDate: found?.voidedDate || null,
        approvalVoidReason: found?.voidReason || null
    }
}
// The user's decision of a run's approval through the engine's route (a run always needs one: its rules, else one payment run
// approver), with the total it decided on each decision. Answers {complete, approvalId, approvalDecisionIds}.
function approveRun(run, approvedTotal) {
    return ec.transaction.runUseOrBegin(null, "Decide the approval of payment run " + run.paymentRunId, () => {
        const decided = decideRecord(
            {
                approvalKindEnumId: RUN_KIND,
                recordId: run.paymentRunId,
                organizationPartyId: run.organizationPartyId,
                amount: approvedTotal,
                currencyUomId: run.currencyUomId
            },
            {recordEntityName: RUN}
        )
        for (const approvalDecisionId of decided.approvalDecisionIds)
            call("create#" + RUN_FACT, {approvalDecisionId, organizationPartyId: run.organizationPartyId, approvedTotal})
        return decided
    })
}
// The approved totals of runs (as runApproval answers approvedTotal for each), in three queries for a list of them: {paymentRunId:
// approvedTotal} of each run whose latest approval is approved.
function runApprovedTotals(runs) {
    const ids = [...new Set(runs.map(row => row.paymentRunId).filter(Boolean))]
    if (!ids.length) return {}
    const latest = {}
    for (const row of Array.from(
        find(APPROVAL, {approvalKindEnumId: RUN_KIND, recordEntityName: RUN})
            .condition("recordId", "in", ids)
            .condition("statusId", "in", ["ApvApproved", "ApvVoided"])
            .orderBy(["-requestedDate", "-approvalId"])
            .list()
    )) {
        const run = runs.find(item => item.paymentRunId === row.recordId)
        if (!(row.recordId in latest) && (!run?.organizationPartyId || row.organizationPartyId === run.organizationPartyId))
            latest[row.recordId] = row
    }
    const approved = Object.values(latest).filter(row => row.statusId === "ApvApproved")
    if (!approved.length) return {}
    const decisions = Array.from(
        find(DECISION, {decisionEnumId: "AdrApproved"})
            .condition(
                "approvalId",
                "in",
                approved.map(row => row.approvalId)
            )
            .orderBy("-decisionDate")
            .list()
    )
    const facts = decisions.length
        ? Object.fromEntries(
              Array.from(
                  find(RUN_FACT)
                      .condition(
                          "approvalDecisionId",
                          "in",
                          decisions.map(row => row.approvalDecisionId)
                      )
                      .list()
              ).map(row => [row.approvalDecisionId, row.approvedTotal])
          )
        : {}
    const totals = {}
    for (const approval of approved) {
        const decision = decisions.find(row => row.approvalId === approval.approvalId && facts[row.approvalDecisionId] != null)
        if (decision) totals[approval.recordId] = facts[decision.approvalDecisionId]
    }
    return totals
}
const runHolds = run => engine().holds(RUN_KIND, run.paymentRunId, run.organizationPartyId).holds
// A run's selection changed after its approval: the approval is voided with the reason.
const runChanged = (run, reason) =>
    ec.transaction.runUseOrBegin(null, "Void the approval of payment run " + run.paymentRunId, () =>
        engine().recordChanged(RUN_KIND, run.paymentRunId, {voidApproved: true, always: true, reason})
    )

// ===== the hook (mantle.account.InvoiceApprovalServices answer#ApprovalKind) =====
const workflowLib = () => ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
// The holders of a permission who work for the organization, as accounting scopes a user (its agents, employees and members,
// and those of the organizations it rolls up to: AccountingApprovers.usersOf), as ProductAccess.has reads a user's (an
// administrator holds every one, a project client none). Bounded by the organization's users, not every holder in the
// system: their enabled accounts in one read, their memberships and the grants in one read each (ProductAccess.heldBy).
function organizationHolders(permission, organizationPartyId) {
    if (!organizationPartyId) return []
    const users = accountingApprovers().usersOf(organizationPartyId)
    return access().heldBy(users, [permission])
}
// Whether a user does accounting in every organization: an administrator, or accounting administrator access as
// ProductAccess.has reads it (never a project client).
function allOrganizations(userId) {
    const memberships = Array.from(find("moqui.security.UserGroupMember", {userId}).list()).filter(row => lib.active(row))
    if (memberships.some(row => row.userGroupId === "ADMIN")) return true
    return access().areaAdminFor(userId, "ACCOUNTING")
}
const access = () => ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js")
const accountingApprovers = () => ec.resource.script("component://mr-mantle/service/mantle/account/AccountingApprovers.js")
const preferenceOf = organizationPartyId =>
    organizationPartyId
        ? call("mantle.ledger.LedgerServices.find#PartyAcctgPreference", {organizationPartyId}).partyAcctgPreference || {}
        : {}
function answer(p) {
    const kind = p.approvalKindEnumId
    if (!["AakInvoice", "AakPayable", RUN_KIND, PAYMENT_KIND].includes(kind)) throw new Error("Not an invoice kind of approval: " + kind)
    const recordId = p.recordId == null ? null : String(p.recordId)
    const run = kind === RUN_KIND
    const single = kind === PAYMENT_KIND
    const approverText = run ? "Payment run approver" : single ? "Payment approver" : "Finance approver"
    switch (p.hookOperation) {
        case "kind":
            return {
                decidePermissionIds: [],
                readPermissionIds: [],
                defaultRoleText: approverText,
                roleTexts: {AprPermission: approverText},
                // accounting answers who decides its steps (approvers, mayDecide)
                approvers: true,
                // and who holds the kind's permissions, as ProductAccess.has reads a user's (an administrator holds every one)
                holdsPermission: true
            }
        case "revision": {
            if (run) {
                const row = one(RUN, {paymentRunId: recordId})
                return {
                    revision: row
                        ? ec.resource.script("component://mr-mantle/service/mantle/account/PaymentRuns.js").version(row)
                        : "0"
                }
            }
            if (single) {
                const payment = payments().paymentOf(recordId)
                return {revision: payment ? payments().version(payment) : "0"}
            }
            const invoice = one(INVOICE, {invoiceId: recordId})
            return {revision: invoice ? workflowLib().fingerprint(invoice) : "0"}
        }
        case "describe": {
            if (single)
                return {
                    label: "payment " + recordId,
                    message: {paymentId: recordId, organizationPartyId: payments().payerOf({paymentId: recordId})}
                }
            const label = (run ? "payment run " : kind === "AakPayable" ? "bill " : "invoice ") + recordId
            return {label, message: run ? {paymentRunId: recordId} : {invoiceId: recordId}}
        }
        case "facts": {
            const preference = preferenceOf(p.organizationPartyId)
            // a payment's authors are read from its audit log, for every step (a rule's or the default)
            const authors = single && recordId ? payments().authorsOf(recordId) : []
            return {
                // an invoice of an organization that does not approve its invoices needs no step (its rules, where it has some,
                // do: the workflow's check is the decision otherwise); a run always needs one, and a payment asked for
                defaultApplies: run || single || preference.invoiceApprovalRequired === "Y",
                selfApprovalAllowed: preference.allowAccountingSelfApproval === "Y" ? "Y" : null,
                matchedPolicies: null,
                contributorsByPolicy: single
                    ? Object.fromEntries(["default", ...Array.from(p.approvalPolicyIds || [])].map(id => [id, authors]))
                    : null,
                excludedPartyIds: []
            }
        }
        case "candidates":
            return {candidatePartyIds: null}
        case "approvers": {
            // a step decided by a permission's holders: accounting's own; a user, a group or a person a rule names is the engine's
            if (p.approverRoleEnumId && p.approverRoleEnumId !== "AprPermission") return {candidateUserIds: null}
            const permission = p.approverPermissionId || (run || single ? "PAYMENT_RUN_APPROVE" : "INVOICE_APPROVE")
            return {candidateUserIds: organizationHolders(permission, p.organizationPartyId)}
        }
        case "mayDecide":
            // every organization's accountant or an administrator, not listed (their accounts still hold the permission)
            return {mayDecide: !!p.userId && allOrganizations(String(p.userId))}
        case "holdsPermission":
            return {
                heldUserIds: access().heldBy(
                    Array.from(p.userIds || []),
                    Array.from(p.permissionIds || []),
                    Array.from(p.requiredPermissionIds || [])
                )
            }
        case "completed":
            // the workflow acts on its own decision
            return {}
    }
    throw new Error("Unknown approval hook operation " + p.hookOperation)
}

;({
    INVOICE,
    RUN,
    kindOfDirection,
    contribute,
    contributeInvoice,
    contributionOf,
    contributorsOf,
    setDrafter,
    bookApproval,
    drafterOf,
    bookWithApproval,
    everApproved,
    approvedNow,
    approvalRequired,
    approveBook,
    decideRecord,
    lastApproved,
    invoiceChanged,
    runApproval,
    runApprovedTotals,
    approveRun,
    runHolds,
    runChanged,
    answer
})
