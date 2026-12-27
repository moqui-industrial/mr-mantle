// Sales defaults, approval policies and approvals (mantle.order.SalesApprovalServices; IronStone Sales design §9 SalesDefaults and
// ApprovalPolicies, §5 Approvals and the approval binding, §13.1; impl-sales P9, §4 Nov 11 and Nov 13, F14, F26, F58, F60).
//
// - SalesPolicy: an organization's dated defaults, one in effect at a time; store#SalesPolicy publishes a successor from now or
//   later and ends the row it replaces there (a preview writes nothing). Its quote validity and default team are read by create#Quote,
//   its intake retention by purge#LeadIntakes; its templates, response requirements, thresholds, net-terms option and the approval
//   setting are read by the phases that send, accept and approve (P10, P11, P13). Follow-up 5: its default facility (a warehouse,
//   store or plant the organization owns) is given to a Sales order part that names none when it is made and before it is placed
//   (applyDefaultFacility), so reservation and the shipment's origin have one; facilityRefusal is the one check of a part's facility.
// - Approval rules: an organization's dated rules on the one approval model (mantle.approval, plans/archive/Data-Model-Review.md M5): an
//   ApprovalPolicy of kind SapQuote (a quote's exception, decided before it is proposed) or SapOrder (the final approval of a sales
//   order, a person's approve#Order) with its bounded type (SalesApprovalRule): SarAmount (the total at or above the rule's fromAmount
//   in its currency), SarDiscount (a line's price at or beyond a percent under its calculated price, or entered where there
//   is no calculated price; an entered discount line at or beyond the percent of what it reduces), SarPriceFloor (a line's price
//   under the product's cost and a margin; a line whose cost is not known needs approval; the cost is read here and never answered)
//   and SarFreeLine (a free or zero-price line). A line is judged by what it adds to the order (its price, selected amount and
//   quantity: amountOf), so one that takes from the total is a discount however it is written. With no quote rule in effect, a
//   manual price on a quote needs an approver other than its author (SarOverride, design §9 "until configured"): the kind's
//   default step.
// - A requirement is a rule the order meets at its current revision; every one is required, in any order (parallel steps). Its
//   approval is one mantle.approval Approval of the kind for the order's seller bound to the revision, a step per requirement, each
//   decision with the facts it saw (SalesApprovalFact). A later revision supersedes a waiting approval and voids an approved one (the
//   SECA on increment#OrderRevision), and a rule set since is asked for on the same revision (R14). The approver holds SALES_APPROVE
//   (a quote) or SALES_ORDER_APPROVE or ORDER_APPROVE (an order) in the organization, is in the rule's group when it names one, and is
//   not an author of what the step covers (its owner, who asked, who priced or changed the lines the rule names; for an order who
//   entered and placed it) unless the rule allows it. This module's hook (answerKind) tells the engine which rules an order meets and
//   who wrote what each covers.
// - The SalesQuoteApproval topic (data/15-seed-initial/Notifications.xml) carries the request to the approvers; its title names the quote and the
//   customer and never an amount; its handlers decide at the revision in the message.
// - Sales' pre-approval warnings (§4 Nov 11): for an order whose seller has a rule in effect, an unresolved quote requirement of an
//   accepted quote and an order rule the order meets are added to check#OrderPreApprove's approveWarnings, so with the seller's
//   approval setting off they stop autoApprove#Order as the credit and purchase warnings do; a person's approve#Order does not call
//   that check. An organization with no rule adds nothing.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const salesAccess = ec.resource.script("component://mr-mantle/service/mantle/sales/SalesAccess.js")
const {find, one, rows, denied, call, ms} = lib

const engine = () => ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")

const POLICY = "mantle.sales.policy.SalesPolicy"
const THRESHOLD = "mantle.sales.policy.SalesPolicyThreshold"
const RULE = "mantle.approval.ApprovalPolicy"
const RULE_TYPE = "mantle.sales.policy.SalesApprovalRule"
const FACT = "mantle.sales.policy.SalesApprovalFact"
const APPROVAL = "mantle.approval.Approval"
const DECISION = "mantle.approval.ApprovalDecision"
const ORDER = "mantle.order.OrderHeader"
const PART = "mantle.order.OrderPart"
const ITEM = "mantle.order.OrderItem"
const PART_PARTY = "mantle.order.OrderPartParty"
const purposes = {quote: "SapQuote", order: "SapOrder"}
const ruleTypes = ["SarAmount", "SarDiscount", "SarPriceFloor", "SarFreeLine"]
const overrideRule = "SarOverride"
const ruleKinds = {
    SarAmount: "amount",
    SarDiscount: "discount",
    SarPriceFloor: "price floor",
    SarFreeLine: "free line",
    SarOverride: "manual price"
}
// P10: a quote being revised (Proposed to Being changed, revise#Quote) is a draft again
const draftStatuses = ["OrderOpen", "OrderBeingChanged"]
// the tax line types (OrderItemKinds.js, the one list)
const taxTypes = ec.resource.script("component://mr-mantle/service/mantle/order/OrderItemKinds.js").taxTypes
const policyFields = [
    "defaultTeamPartyId",
    "quoteValidityDays",
    "quoteEmailTemplateId",
    "confirmationEmailTemplateId",
    "reminderEmailTemplateId",
    "responsePoRequired",
    "orderApprovalRequired",
    "approveNetTermsOrders",
    "intakeRetentionDays",
    "reminderDays",
    // P10: the stored text of the quote's cover and terms and of its reminder (F70)
    "quoteTextLocation",
    "reminderTextLocation",
    // P20 review: whether a request for quote made from mail is acknowledged, and its stored text (design §16)
    "rfqAcknowledge",
    "rfqAcknowledgeTextLocation",
    // follow-up 5: the facility a Sales order part ships from when it names none
    "defaultFacilityId",
    // the selling organization's order switches, moved from PartyAcctgPreference (R42)
    "orderConfirmationOnPlace",
    "salesInvoiceFinalizedAtShip",
    "salesCommercialRevisionOnly"
]
const flagFields = [
    "responsePoRequired",
    "orderApprovalRequired",
    "approveNetTermsOrders",
    "rfqAcknowledge",
    "orderConfirmationOnPlace",
    "salesInvoiceFinalizedAtShip",
    "salesCommercialRevisionOnly"
]
const dayFields = ["quoteValidityDays", "intakeRetentionDays", "reminderDays"]
const ruleFields = [
    "purposeEnumId",
    "ruleTypeEnumId",
    "thresholdAmount",
    "currencyUomId",
    "discountPercent",
    "floorMarginPercent",
    "approverUserGroupId",
    "selfApprovalAllowed",
    "description"
]
const minuteMs = 60 * 1000
// follow-up 5: the facility types a Sales order part ships from
const shippingFacilityTypes = ["FcTpWarehouse", "FcTpRetailStore", "FcTpPlant"]

const {blank, textOrNull: text, yes: flag, enumText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const L = value => ec.l10n.localize(value)
const nowMs = () => ms(ec.user.nowTimestamp)
const partyName = partyId => (partyId ? lib.partyNames([partyId])[partyId] || partyId : "")
const userName = userId => {
    if (!userId) return ""
    const account = one("moqui.security.UserAccount", {userId})
    return account?.userFullName || account?.username || userId
}
const moneyText = (value, currencyUomId) =>
    value == null ? "" : ec.l10n.formatCurrency(ec.l10n.roundCurrency(toDecimal(value), currencyUomId), currencyUomId)
const percentText = value => (value == null ? "" : String(Number(toDecimal(value).setScale(1, "HALF_UP").toNumber())) + " %")
const revisionOf = order => Number(order?.orderRevision ?? 1)
const inEffect = lib.active
const stamp = row => String(ms(row?.lastUpdatedStamp) ?? 0)

// The audit log's reason for each field a write sets (entity-auto's <field>_changeReason).
const auditReasons = (fields, reason) => Object.fromEntries(fields.map(field => [field + "_changeReason", reason]))
function decimal(value, label) {
    let number
    try {
        number = toDecimal(value)
    } catch (_) {
        number = null
    }
    if (number == null || number.compare(0) < 0) denied("VALUE_INVALID", "Enter " + label + " of zero or more")
    return number
}
function days(value, label) {
    if (blank(value)) return null
    const number = Number(value)
    if (!Number.isInteger(number) || number < 1 || number > 3650) denied("VALUE_INVALID", label + " is a whole number of days")
    return number
}
function fromNow(value, label) {
    if (blank(value)) return nowMs()
    const millis = ms(value)
    if (!Number.isFinite(millis) || millis < nowMs() - minuteMs) denied("DATE_INVALID", label + " is now or later")
    return millis
}

// ===== scope =====
function configurer(organizationPartyId) {
    if (!ec.user.userId) denied("PERMISSION_DENIED", "Sign in to change Sales' defaults")
    const userScope = salesAccess.scope()
    salesAccess.requireCapability(userScope, "configure")
    const chosen = text(organizationPartyId) || salesAccess.defaultOrganization(userScope)
    if (!chosen || !salesAccess.isInternal(chosen)) denied("ORGANIZATION_DENIED", "Choose the organization")
    salesAccess.requireOrganization(userScope, chosen)
    return {userScope, organizationPartyId: chosen}
}
// The quote as an approver or the caller may see it: SalesAccess.js quoteOf, which admits a holder of SALES_APPROVE to a quote of
// their organizations that asked for an approval (P9).
function quoteFor(userScope, orderId) {
    const quote = salesAccess.quoteOf(userScope, text(orderId))
    if (!quote) denied("RECORD_UNAVAILABLE", "Quote " + (orderId || "") + " is not available")
    return quote
}
function requireRevision(order, given) {
    if (blank(given)) denied("REVISION_REQUIRED", "Reload the quote and try again (revision " + revisionOf(order) + ")")
    if (Number(given) !== revisionOf(order))
        denied("REVISION_CHANGED", "Quote " + order.orderId + " changed; its current revision is " + revisionOf(order))
}

// ===== policies =====
// The organization's SalesPolicy in effect at a time (now when not given), or null.
function policyOf(organizationPartyId, at = nowMs()) {
    return organizationPartyId ? lib.rowInEffect(rows(POLICY, {organizationPartyId}), at) : null
}
// Whether one of the selling organization's order switches is on now (R42: the order confirmation at placement, the sales
// invoice finalized at ship, the commercial revision): its SalesPolicy in effect when that sets it, else the nearest rollup
// parent's that does, walking the parents as the accounting preference these came from was inherited
// (OrganizationPolicies.js rollupChain); off when none sets it.
function switchOn(organizationPartyId, field) {
    if (!organizationPartyId) return false
    const chain = ec.resource
        .script("component://mr-mantle/service/mantle/ledger/OrganizationPolicies.js")
        .rollupChain(organizationPartyId)
    for (const partyId of chain) {
        const value = policyOf(partyId)?.[field]
        if (value != null && value !== "") return value === "Y"
    }
    return false
}
function thresholdsOf(salesPolicyId) {
    return salesPolicyId
        ? rows(THRESHOLD, {salesPolicyId}).map(row => ({currencyUomId: row.currencyUomId, thresholdAmount: row.thresholdAmount}))
        : []
}
function policyView(row) {
    if (!row) return null
    const view = {salesPolicyId: row.salesPolicyId, fromDate: row.fromDate, thruDate: row.thruDate}
    for (const field of policyFields) view[field] = row[field] ?? null
    view.fromText = lib.dateText(row.fromDate)
    view.thruText = row.thruDate ? lib.dateText(row.thruDate) : ""
    view.teamName = row.defaultTeamPartyId ? partyName(row.defaultTeamPartyId) : ""
    view.facilityName = row.defaultFacilityId ? facilityName(row.defaultFacilityId) : ""
    view.changeReason = row.changeReason || ""
    view.changedByName = userName(row.createdByUserId)
    view.thresholds = thresholdsOf(row.salesPolicyId).map(found =>
        Object.assign(found, {thresholdText: moneyText(found.thresholdAmount, found.currencyUomId)})
    )
    view.revision = stamp(row)
    return view
}
// The values a policy publishes: the one replaced (or none), changed by the fields given; a team of the organization, positive day
// counts, Y or N flags and one threshold per currency.
function policyValues(organizationPartyId, replaced, p) {
    const values = {}
    for (const field of policyFields) values[field] = replaced ? (replaced[field] ?? null) : null
    // a field not given (or null) keeps the value it replaces; an empty one clears it
    for (const field of policyFields) if (Object.hasOwn(p, field) && p[field] != null) values[field] = text(p[field])
    for (const field of flagFields) values[field] = values[field] == null ? null : flag(values[field]) ? "Y" : "N"
    for (const field of dayFields) values[field] = days(values[field], field)
    if (values.defaultTeamPartyId && salesAccess.teamOrganization(values.defaultTeamPartyId) !== organizationPartyId)
        denied("TEAM_INVALID", "Choose a team of the organization")
    const facilityRefused = values.defaultFacilityId ? facilityRefusal(organizationPartyId, values.defaultFacilityId) : null
    if (facilityRefused) denied("FACILITY_INVALID", facilityRefused)
    for (const field of ["quoteEmailTemplateId", "confirmationEmailTemplateId", "reminderEmailTemplateId"])
        if (values[field] && !one("moqui.basic.email.EmailTemplate", {emailTemplateId: values[field]}))
            denied("TEMPLATE_INVALID", "Choose a mail template")
    // a text the quote or its mail renders: a locked template, or a component's file (TemplateLocation.js)
    const locations = ec.resource.script("component://mr-mantle/service/mantle/record/TemplateLocation.js")
    for (const field of ["quoteTextLocation", "reminderTextLocation", "rfqAcknowledgeTextLocation"])
        if (values[field] && !locations.template(values[field]))
            denied("TEMPLATE_INVALID", "A text is a .html.fancy-locked template or a component's file")
    let thresholds = replaced ? thresholdsOf(replaced.salesPolicyId) : []
    if (Array.isArray(p.acceptanceThresholds) || (p.acceptanceThresholds && typeof p.acceptanceThresholds.length === "number")) {
        thresholds = []
        for (const entry of Array.from(p.acceptanceThresholds)) {
            const currencyUomId = text(entry?.currencyUomId)
            if (!currencyUomId || one("moqui.basic.Uom", {uomId: currencyUomId})?.uomTypeEnumId !== "UT_CURRENCY_MEASURE")
                denied("CURRENCY_INVALID", "A threshold names its currency")
            if (blank(entry.thresholdAmount)) continue
            if (thresholds.some(found => found.currencyUomId === currencyUomId))
                denied("THRESHOLD_DUPLICATE", "One threshold per currency")
            thresholds.push({currencyUomId, thresholdAmount: decimal(entry.thresholdAmount, "a threshold")})
        }
    }
    return {values, thresholds}
}
// store#SalesPolicy: the organization's defaults published from now or later as a successor of the row in effect then (ended there);
// a successor that starts after another scheduled one replaces nothing earlier. previewOnly Y answers the values and their changes
// and writes nothing. Each change names the revision of the row it replaces (REVISION_CHANGED).
function storePolicy(p) {
    const {organizationPartyId} = configurer(p.organizationPartyId)
    return publishPolicy(organizationPartyId, p)
}
// The publication of store#SalesPolicy for an organization already authorized (or for Mantle's own writers: the order switches
// of OrganizationPolicies.js storeSwitches).
function publishPolicy(organizationPartyId, p) {
    const reason = text(p.changeReason)
    const fromMillis = fromNow(p.fromDate, "The start")
    const current = policyOf(organizationPartyId, fromMillis)
    if (current && !blank(p.revision) && String(p.revision) !== stamp(current))
        denied("REVISION_CHANGED", "The defaults changed since you read them; open them again")
    const {values, thresholds} = policyValues(organizationPartyId, current, p)
    const changes = []
    for (const field of policyFields) {
        const before = current ? (current[field] ?? null) : null
        if (String(before ?? "") !== String(values[field] ?? ""))
            changes.push({field, beforeText: before ?? "", afterText: values[field] ?? ""})
    }
    const beforeThresholds = current ? thresholdsOf(current.salesPolicyId) : []
    const thresholdText = list =>
        list
            .map(found => found.currencyUomId + " " + String(found.thresholdAmount))
            .sort()
            .join(", ")
    if (thresholdText(beforeThresholds) !== thresholdText(thresholds))
        changes.push({
            field: "acceptanceThresholds",
            beforeText: thresholdText(beforeThresholds),
            afterText: thresholdText(thresholds)
        })
    if (flag(p.previewOnly)) return {salesPolicyId: current?.salesPolicyId || null, changes, published: false}
    if (!reason) denied("REASON_REQUIRED", "Give the reason for the change")
    // a successor names the revision of the defaults it replaces (§2 "every write names the revision it read")
    if (current && blank(p.revision)) denied("REVISION_REQUIRED", "Open the defaults again and publish from them")
    if (current && !changes.length) denied("NO_CHANGE", "Nothing changed")
    if (current && ms(current.fromDate) >= fromMillis)
        denied("DATE_INVALID", "The new defaults start after the ones they replace (" + lib.dateText(current.fromDate) + ")")
    // a scheduled row that starts later stays; the successor ends where it starts
    const later = rows(POLICY, {organizationPartyId})
        .filter(row => (ms(row.fromDate) ?? 0) > fromMillis)
        .sort((a, b) => ms(a.fromDate) - ms(b.fromDate))[0]
    const reasons = auditReasons(policyFields.concat(["fromDate", "thruDate", "changeReason"]), reason)
    if (current)
        call("update#" + POLICY, {
            salesPolicyId: current.salesPolicyId,
            thruDate: new Date(fromMillis),
            thruDate_changeReason: reason
        })
    const created = call(
        "create#" + POLICY,
        Object.assign({}, values, reasons, {
            organizationPartyId,
            fromDate: new Date(fromMillis),
            thruDate: later ? later.fromDate : current?.thruDate || null,
            changeReason: reason
        })
    )
    for (const found of thresholds)
        call("create#" + THRESHOLD, {
            salesPolicyId: created.salesPolicyId,
            currencyUomId: found.currencyUomId,
            thresholdAmount: found.thresholdAmount
        })
    return {salesPolicyId: created.salesPolicyId, changes, published: true}
}
// ===== follow-up 5: the facility a Sales order part ships from =====
function facilityName(facilityId) {
    const facility = facilityId ? one("mantle.facility.Facility", {facilityId}) : null
    return facility ? facility.facilityName || facility.pseudoId || facilityId : facilityId || ""
}
// Why a facility may not be a Sales order part's of the organization, or null: one it owns, a warehouse, store or plant, not closed.
function facilityRefusal(organizationPartyId, facilityId) {
    const facility = facilityId ? one("mantle.facility.Facility", {facilityId: String(facilityId)}) : null
    if (!facility || !organizationPartyId || facility.ownerPartyId !== organizationPartyId)
        return "Choose a facility of " + (partyName(organizationPartyId) || "the selling organization")
    if (!shippingFacilityTypes.includes(facility.facilityTypeEnumId))
        return "Choose a warehouse, store or plant to ship from; " + facilityName(facilityId) + " is not one"
    if (facility.closedDate && ms(facility.closedDate) <= nowMs()) return facilityName(facilityId) + " is closed"
    return null
}
// The facilities a Sales order part of the organization may ship from, searched ignoring case by name or id ({value, label}), for a
// drop-down (the caller has checked the organization).
function facilityOptions(organizationPartyId, term, limit = 30) {
    if (!organizationPartyId) return []
    const factory = ec.entity.conditionFactory
    let query = find("mantle.facility.Facility")
        .condition("ownerPartyId", organizationPartyId)
        .condition("facilityTypeEnumId", "in", shippingFacilityTypes)
        .condition(
            factory.makeCondition(
                [
                    factory.makeCondition("closedDate", "is-null", null),
                    factory.makeCondition("closedDate", "greater", ec.user.nowTimestamp)
                ],
                "or"
            )
        )
        .orderBy("facilityName")
        .limit(limit)
    const searched = text(term)
    if (searched) {
        const like = "%" + searched.replace(/[\\%_]/g, character => "\\" + character) + "%"
        query = query.condition(
            factory.makeCondition(
                ["facilityId", "facilityName", "pseudoId"].map(field => factory.makeCondition(field, "like", like).ignoreCase()),
                "or"
            )
        )
    }
    return Array.from(query.list()).map(row => ({
        value: row.facilityId,
        label: row.facilityName || row.pseudoId || row.facilityId
    }))
}
// The organization's default facility in effect now, while it still qualifies (a facility since sold or closed is none), or null.
function defaultFacilityOf(organizationPartyId) {
    const facilityId = policyOf(organizationPartyId)?.defaultFacilityId || null
    return facilityId && !facilityRefusal(organizationPartyId, facilityId) ? facilityId : null
}
// Each Sales part of the order (an internal seller, a customer that is not internal) that names no facility given its seller's
// default (a quote or direct order made, a copy, a recurring order, a part placed); a part with a facility keeps it, and a seller
// with no default leaves it as it is. Answers the parts given one.
function applyDefaultFacility(orderId) {
    let applied = 0
    if (blank(orderId)) return applied
    for (const part of rows(PART, {orderId: String(orderId)})) {
        if (part.facilityId || !part.vendorPartyId || !part.customerPartyId) continue
        if (!salesAccess.isInternal(part.vendorPartyId) || salesAccess.isInternal(part.customerPartyId)) continue
        const facilityId = defaultFacilityOf(part.vendorPartyId)
        if (!facilityId) continue
        call("update#" + PART, {orderId: part.orderId, orderPartSeqId: part.orderPartSeqId, facilityId})
        applied++
    }
    return applied
}

// get#SalesPolicy: the organization's defaults in effect, the scheduled ones and the earlier ones (each with who and why), and the
// commercial revision flag (X2, F9) of the defaults in effect, for a configurer of the organization.
function getPolicy(p) {
    const {organizationPartyId} = configurer(p.organizationPartyId)
    const now = nowMs()
    const all = rows(POLICY, {organizationPartyId}).sort((a, b) => (ms(b.fromDate) ?? 0) - (ms(a.fromDate) ?? 0))
    const current = all.find(row => inEffect(row, now)) || null
    return {
        organizationPartyId,
        organizationName: partyName(organizationPartyId),
        policy: policyView(current),
        scheduled: all.filter(row => (ms(row.fromDate) ?? 0) > now).map(policyView),
        earlier: all
            .filter(row => (ms(row.thruDate) ?? Infinity) <= now)
            .slice(0, 20)
            .map(policyView),
        commercialRevisionOnly: switchOn(organizationPartyId, "salesCommercialRevisionOnly")
    }
}
// store#SalesCommercialRevision: the seller's SalesPolicy.salesCommercialRevisionOnly (X2, F9: a quote is issued only where it is
// on), published from now as a successor of the defaults in effect, which keeps their other values, with the reason. Turning it to
// the value it has changes nothing.
function storeCommercialRevision(p) {
    const {organizationPartyId} = configurer(p.organizationPartyId)
    const on = flag(p.commercialRevisionOnly)
    const current = policyOf(organizationPartyId)
    if (current?.salesCommercialRevisionOnly === (on ? "Y" : "N")) return {commercialRevisionOnly: on}
    publishPolicy(organizationPartyId, {
        revision: current ? stamp(current) : null,
        salesCommercialRevisionOnly: on ? "Y" : "N",
        changeReason: p.changeReason
    })
    return {commercialRevisionOnly: on}
}

// ===== approval rules =====
// A Sales rule is a mantle.approval rule (ApprovalPolicy of kind SapQuote or SapOrder) with its type (SalesApprovalRule): read as
// one map in the words of the rule form (purposeEnumId is the kind, thresholdAmount the rule's fromAmount).
function ruleRows(conditions) {
    const policies = rows(RULE, conditions)
        .filter(row => Object.values(purposes).includes(row.approvalKindEnumId))
        .sort(
            (a, b) =>
                (ms(a.fromDate) ?? 0) - (ms(b.fromDate) ?? 0) ||
                String(a.approvalPolicyId).localeCompare(String(b.approvalPolicyId))
        )
    if (!policies.length) return []
    const types = Object.fromEntries(
        Array.from(
            find(RULE_TYPE)
                .condition(
                    "approvalPolicyId",
                    "in",
                    policies.map(row => row.approvalPolicyId)
                )
                .list()
        ).map(row => [row.approvalPolicyId, row])
    )
    return policies
        .filter(row => !!types[row.approvalPolicyId])
        .map(row => {
            const type = types[row.approvalPolicyId]
            return {
                approvalPolicyId: row.approvalPolicyId,
                organizationPartyId: row.organizationPartyId,
                purposeEnumId: row.approvalKindEnumId,
                ruleTypeEnumId: type.ruleTypeEnumId,
                thresholdAmount: row.fromAmount ?? null,
                currencyUomId: row.currencyUomId || null,
                discountPercent: type.discountPercent ?? null,
                floorMarginPercent: type.floorMarginPercent ?? null,
                approverUserGroupId: row.approverUserGroupId || null,
                selfApprovalAllowed: row.selfApprovalAllowed || null,
                description: row.description || null,
                fromDate: row.fromDate,
                thruDate: row.thruDate,
                changeReason: row.changeReason || null,
                changedByUserId: row.createdByUserId || null,
                lastUpdatedStamp: row.lastUpdatedStamp
            }
        })
}
function rulesOf(organizationPartyId, purposeEnumId = null, at = nowMs()) {
    if (!organizationPartyId) return []
    return ruleRows(purposeEnumId ? {organizationPartyId, approvalKindEnumId: purposeEnumId} : {organizationPartyId}).filter(
        row => inEffect(row, new Date(at))
    )
}
function approverText(rule) {
    if (rule?.approverUserGroupId)
        return one("moqui.security.UserGroup", {userGroupId: rule.approverUserGroupId})?.description || rule.approverUserGroupId
    return L("A sales approver")
}
// A rule in words, for a reader who does not see prices (amounts false) without its figures.
function ruleText(rule, amounts = true) {
    switch (rule.ruleTypeEnumId) {
        case "SarAmount":
            return amounts
                ? L("Total at or above") + " " + moneyText(rule.thresholdAmount, rule.currencyUomId)
                : L("Total at or above a set amount")
        case "SarDiscount":
            return amounts
                ? L("Discount at or beyond") + " " + percentText(rule.discountPercent)
                : L("Discount at or beyond a set share")
        case "SarPriceFloor":
            if (!amounts) return L("Price under its floor")
            return (
                L("Price under its floor") +
                (rule.floorMarginPercent != null && !toDecimal(rule.floorMarginPercent).isZero()
                    ? " (" + L("cost and") + " " + percentText(rule.floorMarginPercent) + ")"
                    : " (" + L("cost") + ")")
            )
        case "SarFreeLine":
            return L("Free or zero-price line")
        default:
            return L("Manual price")
    }
}
function ruleView(row) {
    return {
        approvalPolicyId: row.approvalPolicyId,
        purposeEnumId: row.purposeEnumId,
        purposeText: enumText(row.purposeEnumId),
        ruleTypeEnumId: row.ruleTypeEnumId,
        ruleText: ruleText(row),
        thresholdAmount: row.thresholdAmount ?? null,
        currencyUomId: row.currencyUomId || null,
        discountPercent: row.discountPercent ?? null,
        floorMarginPercent: row.floorMarginPercent ?? null,
        approverUserGroupId: row.approverUserGroupId || null,
        approverText: approverText(row),
        selfApprovalAllowed: row.selfApprovalAllowed === "Y" ? "Y" : "N",
        description: row.description || "",
        fromDate: row.fromDate,
        thruDate: row.thruDate,
        fromText: lib.dateText(row.fromDate),
        thruText: row.thruDate ? lib.dateText(row.thruDate) : "",
        stateText: !inEffect(row)
            ? (ms(row.fromDate) ?? 0) > nowMs()
                ? L("From") + " " + lib.dateText(row.fromDate)
                : L("Ended") + " " + lib.dateText(row.thruDate)
            : row.thruDate
              ? L("Ends") + " " + lib.dateText(row.thruDate)
              : L("In effect"),
        current: inEffect(row),
        ended: (ms(row.thruDate) ?? Infinity) <= nowMs(),
        changeReason: row.changeReason || "",
        changedByName: userName(row.changedByUserId),
        revision: stamp(row)
    }
}
// The rule's values: a purpose and a type, each type with its own inputs (an amount with its currency, a percent, a margin), an
// approver group whose members hold SALES_APPROVE, and self-approval Y or N. No permissive monetary threshold is assumed.
function ruleValues(replaced, p) {
    const values = {}
    for (const field of ruleFields) values[field] = replaced ? (replaced[field] ?? null) : null
    // a field not given (or null) keeps the value it replaces; an empty one clears it
    for (const field of ruleFields) if (Object.hasOwn(p, field) && p[field] != null) values[field] = text(p[field])
    if (!Object.values(purposes).includes(values.purposeEnumId)) denied("PURPOSE_INVALID", "Choose the rule's purpose")
    if (!ruleTypes.includes(values.ruleTypeEnumId)) denied("RULE_INVALID", "Choose the rule's type")
    const type = values.ruleTypeEnumId
    if (type === "SarAmount") {
        if (blank(values.thresholdAmount)) denied("THRESHOLD_REQUIRED", "Give the amount at which approval is needed")
        values.thresholdAmount = decimal(values.thresholdAmount, "an amount")
        if (
            !values.currencyUomId ||
            one("moqui.basic.Uom", {uomId: values.currencyUomId})?.uomTypeEnumId !== "UT_CURRENCY_MEASURE"
        )
            denied("CURRENCY_INVALID", "Choose the amount's currency")
    } else {
        values.thresholdAmount = null
        values.currencyUomId = null
    }
    if (type === "SarDiscount") {
        if (blank(values.discountPercent)) denied("PERCENT_REQUIRED", "Give the discount at which approval is needed")
        values.discountPercent = decimal(values.discountPercent, "a percent")
        if (values.discountPercent.isZero() || values.discountPercent.compare(100) > 0)
            denied("PERCENT_INVALID", "A discount is more than 0 and at most 100 %")
    } else values.discountPercent = null
    if (type === "SarPriceFloor")
        values.floorMarginPercent = blank(values.floorMarginPercent) ? null : decimal(values.floorMarginPercent, "a margin")
    else values.floorMarginPercent = null
    if (values.approverUserGroupId) {
        if (!one("moqui.security.UserGroup", {userGroupId: values.approverUserGroupId}))
            denied("APPROVER_INVALID", "Choose the approvers' group")
        const holds = rows("moqui.security.UserGroupPermission", {
            userGroupId: values.approverUserGroupId,
            userPermissionId: "SALES_APPROVE"
        }).some(row => lib.active(row))
        if (!holds) denied("APPROVER_INVALID", "The approvers' group holds no SALES_APPROVE")
    }
    values.selfApprovalAllowed = flag(values.selfApprovalAllowed) ? "Y" : "N"
    return values
}
// A rule's row (ApprovalPolicy) and its type (SalesApprovalRule) from the form's values: one step of the kind, decided in parallel
// with the others (sequenceNum 1), by the group's members (AprGroup) or with none by the kind's permission holders on the
// organization's staff (AprPermission); the amount type's threshold is the band's lower end in its currency.
const policyValuesOf = values => ({
    approvalKindEnumId: values.purposeEnumId,
    fromAmount: values.thresholdAmount,
    currencyUomId: values.currencyUomId,
    sequenceNum: 1,
    approverRoleEnumId: values.approverUserGroupId ? "AprGroup" : "AprPermission",
    approverUserGroupId: values.approverUserGroupId,
    selfApprovalAllowed: values.selfApprovalAllowed,
    description: values.description
})
const typeValuesOf = values => ({
    ruleTypeEnumId: values.ruleTypeEnumId,
    discountPercent: values.discountPercent,
    floorMarginPercent: values.floorMarginPercent
})
// The waiting approvals of the organization's kind follow a rule changed: a rule added is asked for on the same revision, and the
// notices follow who may decide (the engine's reroute; a failure is logged there and the change stays).
function rerouteAfter(organizationPartyId, purposeEnumId) {
    try {
        engine().reroute(organizationPartyId, purposeEnumId)
        // a proposed change of an approved order meets the order rules too
        if (purposeEnumId === purposes.order) engine().reroute(organizationPartyId, "OakOrderChange")
    } catch (error) {
        ec.logger.error("Sales approvals of " + organizationPartyId + " were not routed again: " + error.message)
    }
}
// store#SalesApprovalPolicy: a new rule from its date; given a rule (approvalPolicyId), its next version (the rule ends where the
// next starts), or with endPolicy Y the rule ended (from thruDate, now when empty). Each change has its reason (an end's on the audit
// row of thruDate) and names the revision it read; an ended rule is not changed.
function storeRule(p) {
    let replaced = null
    if (!blank(p.approvalPolicyId)) {
        replaced = ruleRows({approvalPolicyId: String(p.approvalPolicyId)})[0] || null
        if (!replaced) denied("RECORD_UNAVAILABLE", "Approval rule " + p.approvalPolicyId + " is not available")
    }
    const {userScope, organizationPartyId} = configurer(replaced ? replaced.organizationPartyId : p.organizationPartyId)
    if (replaced && !salesAccess.covers(userScope, replaced.organizationPartyId))
        denied("RECORD_UNAVAILABLE", "Approval rule " + p.approvalPolicyId + " is not available")
    const reason = text(p.changeReason)
    if (!reason) denied("REASON_REQUIRED", "Give the reason for the change")
    if (replaced && blank(p.revision)) denied("REVISION_REQUIRED", "Open the rule again and change it from there")
    if (replaced && String(p.revision) !== stamp(replaced))
        denied("REVISION_CHANGED", "The rule changed since you read it; open it again")
    if (replaced && (ms(replaced.thruDate) ?? Infinity) <= nowMs()) denied("RULE_ENDED", "The rule has ended")
    if (replaced && flag(p.endPolicy)) {
        const thru = blank(p.thruDate) ? nowMs() : fromNow(p.thruDate, "The end")
        if (thru <= (ms(replaced.fromDate) ?? 0)) denied("DATE_INVALID", "A rule ends after it starts")
        call("update#" + RULE, {
            approvalPolicyId: replaced.approvalPolicyId,
            thruDate: new Date(thru),
            thruDate_changeReason: reason
        })
        rerouteAfter(replaced.organizationPartyId, replaced.purposeEnumId)
        return {approvalPolicyId: replaced.approvalPolicyId, ended: true}
    }
    const values = ruleValues(replaced, p)
    const fromMillis = fromNow(p.fromDate, "The start")
    const thruMillis = blank(p.thruDate) ? null : ms(p.thruDate)
    if (thruMillis != null && (!Number.isFinite(thruMillis) || thruMillis <= fromMillis))
        denied("DATE_INVALID", "A rule ends after it starts")
    if (replaced && (ms(replaced.fromDate) ?? 0) >= fromMillis)
        denied("DATE_INVALID", "The new version starts after the one it replaces")
    if (replaced)
        call("update#" + RULE, {
            approvalPolicyId: replaced.approvalPolicyId,
            thruDate: new Date(fromMillis),
            thruDate_changeReason: reason
        })
    const policy = policyValuesOf(values)
    const created = call(
        "create#" + RULE,
        Object.assign(
            {},
            policy,
            auditReasons(Object.keys(policy).concat(["organizationPartyId", "fromDate", "thruDate"]), reason),
            {
                organizationPartyId,
                fromDate: new Date(fromMillis),
                thruDate: thruMillis == null ? null : new Date(thruMillis),
                changeReason: reason,
                createdByUserId: ec.user.userId
            }
        )
    )
    const type = typeValuesOf(values)
    call(
        "create#" + RULE_TYPE,
        Object.assign({approvalPolicyId: created.approvalPolicyId}, type, auditReasons(Object.keys(type), reason))
    )
    rerouteAfter(organizationPartyId, values.purposeEnumId)
    if (replaced && replaced.purposeEnumId !== values.purposeEnumId) rerouteAfter(organizationPartyId, replaced.purposeEnumId)
    return {approvalPolicyId: created.approvalPolicyId, ended: false}
}
// find#SalesApprovalPolicies: the organization's rules (in effect and scheduled; ended too with includeEnded Y), for a configurer, an
// approver or a Sales reader of the organization (the rules tell a rep what needs approval).
function findRules(p) {
    const userScope = salesAccess.scope()
    salesAccess.requireCapability(userScope, "anyRead")
    const organizationPartyId = text(p.organizationPartyId) || salesAccess.defaultOrganization(userScope)
    if (!organizationPartyId) denied("ORGANIZATION_DENIED", "Choose the organization")
    salesAccess.requireOrganization(userScope, organizationPartyId)
    const now = nowMs()
    const ruleList = ruleRows({organizationPartyId})
        .filter(row => flag(p.includeEnded) || (ms(row.thruDate) ?? Infinity) > now)
        .sort(
            (a, b) =>
                String(a.purposeEnumId).localeCompare(String(b.purposeEnumId)) ||
                ruleTypes.indexOf(a.ruleTypeEnumId) - ruleTypes.indexOf(b.ruleTypeEnumId) ||
                (ms(a.fromDate) ?? 0) - (ms(b.fromDate) ?? 0)
        )
        .map(ruleView)
    return {
        organizationPartyId,
        organizationName: partyName(organizationPartyId),
        ruleList,
        configured: rulesOf(organizationPartyId, purposes.quote).length > 0,
        canConfigure: !!userScope.capabilities.configure
    }
}

// ===== evaluation =====
// The product lines of an order with their price facts (tax and child lines left out).
const isProductLine = item => !taxTypes.includes(item.itemTypeEnumId) && !item.parentItemSeqId && !!item.productId
function linesOf(orderId) {
    return rows(ITEM, {orderId})
        .filter(isProductLine)
        .sort((a, b) => String(a.orderItemSeqId).localeCompare(String(b.orderItemSeqId)))
}
// The unit cost of a product for the seller in a currency: its approved standard cost in effect, else the seller's average cost;
// null when neither is known. Read on the server for the floor rule and never answered.
function costOf(productId, organizationPartyId, currencyUomId) {
    const standard = rows("mantle.product.cost.ProductStandardCost", {
        productId,
        organizationPartyId,
        statusId: "PscApproved"
    }).filter(
        row => lib.active(row) && !row.facilityId && (!row.priceUomId || row.priceUomId === currencyUomId) && row.unitCost != null
    )[0]
    if (standard) return toDecimal(standard.unitCost)
    const average = rows("mantle.product.ProductPrice", {
        productId,
        vendorPartyId: organizationPartyId,
        priceTypeEnumId: "PptAverage",
        priceUomId: currencyUomId
    }).filter(row => lib.active(row) && row.price != null)[0]
    return average ? toDecimal(average.price) : null
}
// The selected amount of a line as get#OrderItemTotal reads it: none or zero counts as one.
const selectedOf = item => {
    const selected = toDecimal(item.selectedAmount ?? 0)
    return selected.isZero() ? toDecimal(1) : selected
}
// The price of one of a line, to hold against its calculated price and its product's cost: a product sold by an amount
// (amountRequire) is priced and costed by the amount's unit; any other's selected amount is part of its price.
function unitOf(item) {
    const unit = toDecimal(item.unitAmount ?? 0)
    if (item.selectedAmount == null || selectedOf(item).eq(1)) return unit
    const product = item.productId && one("mantle.product.Product", {productId: item.productId})
    return product?.amountRequire === "Y" ? unit : unit.multiply(selectedOf(item))
}
// The lines the rules judge: the product lines, and what a person entered beside them (a product under another line, a
// discount), which lowers what the customer pays as a line's own price does. Never the tax.
const wasEntered = item => ["manual", "free"].includes(item.priceSource)
const isDiscount = item => amountOf(item).compare(0) < 0
const isBesideLine = item =>
    !taxTypes.includes(item.itemTypeEnumId) &&
    wasEntered(item) &&
    (item.parentItemSeqId || !item.productId) &&
    (isDiscount(item) || (item.productId && item.itemTypeEnumId === "ItemProduct"))
const besideLines = orderId => rows(ITEM, {orderId}).filter(isBesideLine)
// a line a proposed change adds has no number yet
const lineLabel = item => (item.orderItemSeqId ? L("Line") + " " + item.orderItemSeqId : L("New line"))
const amountOf = item => toDecimal(item.unitAmount ?? 0).multiply(selectedOf(item)).multiply(toDecimal(item.quantity ?? 1))
// An entered discount against what it reduces, its line or the order's product lines: {amount, base, unit: its line's unit
// price after it, as unitOf reads it}.
function reduced(item, lines) {
    const on = lines.filter(row => !isDiscount(row) && (!item.parentItemSeqId || row.orderItemSeqId === item.parentItemSeqId))
    const base = on.reduce((sum, row) => sum.add(amountOf(row)), toDecimal(0))
    const quantity = item.parentItemSeqId && on.length ? toDecimal(on[0].quantity ?? 1) : toDecimal(0)
    const amount = amountOf(item).negate()
    const after = base.subtract(amount)
    const unit = quantity.compare(0) <= 0 ? null : base.compare(0) > 0 ? unitOf(on[0]).multiply(after).divide(base) : after.divide(quantity)
    return {amount, base, line: on[0], unit}
}
const shareOf = (amount, base) => (base.compare(0) > 0 ? amount.divide(base, 6, "HALF_UP") : toDecimal(1))
// What a rule finds on a line: null, or {lineText, share} (the inputs of the requirement, never a cost; for an entered discount
// share, the part it takes of what it reduces).
function lineFinding(rule, item, context) {
    const unit = unitOf(item)
    const basis = item.calculatedUnitAmount == null ? null : toDecimal(item.calculatedUnitAmount)
    switch (rule.ruleTypeEnumId) {
        case "SarFreeLine":
            return unit.isZero() ? {lineText: lineLabel(item) + ": " + L("free of charge")} : null
        case "SarDiscount": {
            if (isDiscount(item)) {
                const {amount, base} = reduced(item, context.lines)
                if (base.compare(0) > 0 && amount.multiply(100).divide(base).compare(toDecimal(rule.discountPercent)) < 0) return null
                return {
                    lineText: lineLabel(item) + ": " + L("a discount of") + " " + moneyText(amount, context.currencyUomId),
                    share: shareOf(amount, base)
                }
            }
            // an entered price with no calculated one to hold it against is for the approver to judge
            if (basis == null && wasEntered(item))
                return {lineText: lineLabel(item) + ": " + L("entered") + " " + moneyText(unit, context.currencyUomId)}
            if (basis == null || basis.compare(0) <= 0 || unit.compare(basis) >= 0) return null
            const percent = basis.subtract(unit).multiply(100).divide(basis)
            if (percent.compare(toDecimal(rule.discountPercent)) < 0) return null
            return {
                lineText:
                    lineLabel(item) +
                    ": " +
                    moneyText(unit, context.currencyUomId) +
                    " " +
                    L("under the calculated") +
                    " " +
                    moneyText(basis, context.currencyUomId) +
                    " (" +
                    percentText(percent) +
                    ")"
            }
        }
        case "SarPriceFloor": {
            const after = isDiscount(item) ? reduced(item, context.lines) : null
            // an order's own discount is the discount and amount rules'
            if (after && !(after.unit && after.line.productId)) return null
            const cost = costOf((after?.line || item).productId, context.organizationPartyId, context.currencyUomId)
            if (cost == null) return {lineText: lineLabel(item) + ": " + L("the product's cost is not known")}
            const margin = rule.floorMarginPercent == null ? toDecimal(0) : toDecimal(rule.floorMarginPercent)
            const floor = cost.multiply(toDecimal(100).add(margin)).divide(toDecimal(100))
            // the cost is of one of the stock unit, the price of one of the line's
            const units = ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js").of(after?.line || item)
            return units.unitPrice(after?.unit || unit).compare(floor) < 0
                ? {
                      lineText: lineLabel(item) + ": " + L("under its price floor"),
                      share: after && shareOf(after.amount, after.base)
                  }
                : null
        }
        case overrideRule:
            return wasEntered(item)
                ? {
                      lineText:
                          lineLabel(item) +
                          ": " +
                          L("entered") +
                          " " +
                          moneyText(unit, context.currencyUomId) +
                          (basis == null ? "" : " (" + L("calculated") + " " + moneyText(basis, context.currencyUomId) + ")")
                  }
                : null
        default:
            return null
    }
}
// The users who entered or changed the order's lines (all, or those of seqIds) since its last approval of the kind (the audit log
// of OrderItem's quantity, selected amount, price and product): each is an author of a requirement those lines meet, so an editor
// of a quote's quantities does not approve its amount rule, a refusal between included (SEC-BAP-113).
function lineEditors(orderId, purposeEnumId, seqIds = null) {
    const decided = engine()
        .decisionsOfRecord(ORDER, orderId, purposeEnumId)
        .filter(row => row.decisionEnumId === "AdrApproved")
        .map(row => Number(ms(row.decisionDate) || 0))
    const since = decided.length ? Math.max(...decided) : 0
    let query = find("moqui.entity.EntityAuditLog")
        .condition({changedEntityName: "mantle.order.OrderItem", pkPrimaryValue: orderId})
        .condition("changedFieldName", "in", ["quantity", "selectedAmount", "unitAmount", "productId"])
    if (since) query = query.condition("changedDate", "greater", new Date(since))
    return Array.from(
        new Set(
            Array.from(query.list())
                .filter(row => !seqIds || seqIds.includes(row.pkSecondaryValue))
                .map(row => row.changedByUserId)
                .filter(Boolean)
        )
    )
}
// The requirements of an order of an organization for a purpose at its current lines and total: each rule it meets, with its inputs,
// the lines it names and their authors; with no quote rule in effect, a quote's manual prices (SarOverride, the kind's default
// step: its key is "default").
function requirementsOf(order, part, purposeEnumId) {
    const organizationPartyId = part.vendorPartyId
    const context = {organizationPartyId, currencyUomId: order.currencyUomId}
    let rules = rulesOf(organizationPartyId, purposeEnumId)
    const configured = rules.length > 0
    if (!configured && purposeEnumId === purposes.quote)
        rules = [{approvalPolicyId: null, purposeEnumId, ruleTypeEnumId: overrideRule, selfApprovalAllowed: "N"}]
    const lines = linesOf(order.orderId).concat(besideLines(order.orderId))
    context.lines = lines
    const found = []
    for (const rule of rules) {
        const inputs = []
        const lineSeqIds = []
        const authorUserIds = []
        if (rule.ruleTypeEnumId === "SarAmount") {
            if (rule.currencyUomId !== order.currencyUomId) continue
            const total = toDecimal(order.grandTotal ?? 0)
            if (total.compare(toDecimal(rule.thresholdAmount)) < 0) continue
            inputs.push(L("Total") + " " + moneyText(total, order.currencyUomId))
        } else {
            for (const item of lines) {
                const finding = lineFinding(rule, item, context)
                if (!finding) continue
                inputs.push(finding.lineText)
                lineSeqIds.push(item.orderItemSeqId)
                if (item.priceOverrideUserId) authorUserIds.push(item.priceOverrideUserId)
            }
            if (!lineSeqIds.length) continue
        }
        authorUserIds.push(...lineEditors(order.orderId, purposeEnumId, rule.ruleTypeEnumId === "SarAmount" ? null : lineSeqIds))
        found.push(requirementOf(rule, purposeEnumId, inputs, lineSeqIds, Array.from(new Set(authorUserIds))))
    }
    return {configured, requirements: found}
}
const requirementOf = (rule, purposeEnumId, inputs, lineSeqIds, authorUserIds) => ({
    key: keyOf(rule),
    approvalPolicyId: rule.approvalPolicyId || null,
    purposeEnumId,
    ruleTypeEnumId: rule.ruleTypeEnumId,
    ruleText: ruleText(rule),
    plainRuleText: ruleText(rule, false),
    approverUserGroupId: rule.approverUserGroupId || null,
    approverText: approverText(rule),
    selfApprovalAllowed: rule.selfApprovalAllowed === "Y",
    inputs,
    lineSeqIds,
    authorUserIds
})
// A requirement's key: its rule, "default" for the manual-price rule of an organization with no quote rule (the kind's default step).
const keyOf = row => row.approvalPolicyId || "default"
const stepKey = step => step.approvalPolicyId || "default"
// The order's Sales part of a seller (a vendor of the order), or null.
const partOf = (orderId, organizationPartyId) =>
    rows(PART, {orderId}).find(part => !organizationPartyId || part.vendorPartyId === organizationPartyId) || null
// The latest approval of a kind of the order for its seller at the order's current revision (waiting, approved or refused), or null:
// one of an earlier revision, superseded or voided asks nothing of the order now.
function currentApproval(purposeEnumId, order, organizationPartyId) {
    const latest = Array.from(
        find(APPROVAL)
            .condition({approvalKindEnumId: purposeEnumId, recordEntityName: ORDER, recordId: order.orderId, organizationPartyId})
            .orderBy(["-requestedDate", "-approvalId"])
            .limit(1)
            .list()
    )[0]
    if (!latest || latest.recordRevision !== String(revisionOf(order))) return null
    return ["ApvPending", "ApvApproved", "ApvRefused"].includes(latest.statusId) ? latest : null
}
// Each requirement's state in the approval at the order's revision (the engine's steps of it): approved (its step done), refused (its
// step's latest decision a refusal), requested (a step waiting), else required (not asked yet, or again after a refusal). A rule set
// after an approval was asked is required until a step asks for it (a request, a reroute, a decision).
function withStates(requirements, approval) {
    const summary = approval ? engine().summaryOf(approval) : null
    const decisions = approval
        ? rows(DECISION, {approvalId: approval.approvalId}).sort((a, b) => (ms(b.decisionDate) ?? 0) - (ms(a.decisionDate) ?? 0))
        : []
    return requirements.map(requirement => {
        const step = (summary?.steps || []).find(row => stepKey(row) === requirement.key) || null
        const stepId = step?.approvalStepId || null
        const stepDecisions = stepId ? decisions.filter(row => row.approvalStepId === stepId) : []
        const latest = stepDecisions[0] || null
        const state = step?.done
            ? "approved"
            : latest?.decisionEnumId === "AdrRefused"
              ? "refused"
              : stepId && approval.statusId === "ApvPending"
                ? "requested"
                : "required"
        const decision =
            state === "approved"
                ? stepDecisions.find(row => row.decisionEnumId === "AdrApproved") || null
                : state === "refused"
                  ? latest
                  : null
        return Object.assign({}, requirement, {
            state,
            decision,
            approvalStepId: stepId,
            approvalId: approval?.approvalId || null,
            requestedByUserId: approval?.requestedByUserId || null
        })
    })
}
const ownersOf = quote =>
    rows(PART_PARTY, {orderId: quote.order.orderId, roleTypeId: salesAccess.quoteRoles.owner}).map(row => row.partyId)
// The parties and users who may not approve a quote's requirement unless its rule allows it: its owner, who asked for its approval at
// the revision, who priced the lines it names, and who entered or changed them (for an amount rule, any line) since the last
// approval (lineEditors, SEC-BAP-113).
function authorsOf(quote, requirement) {
    return {partyIds: ownersOf(quote), userIds: [requirement.requestedByUserId].concat(requirement.authorUserIds).filter(Boolean)}
}
const isMember = (userGroupId, userId) =>
    rows("moqui.security.UserGroupMember", {userGroupId, userId}).some(row => lib.active(row))
// Why the user may not decide a requirement (a reason code and message), or null.
function decideRefusal(userScope, quote, requirement, userId = ec.user.userId, partyId = userScope.partyId) {
    if (!userScope.capabilities.approve)
        return {code: "PERMISSION_DENIED", message: "A sales approver (SALES_APPROVE) decides it"}
    if (requirement.approverUserGroupId && !isMember(requirement.approverUserGroupId, userId))
        return {code: "APPROVER_INVALID", message: requirement.approverText + " decides it"}
    if (!requirement.selfApprovalAllowed) {
        const authors = authorsOf(quote, requirement)
        if ((partyId && authors.partyIds.includes(partyId)) || authors.userIds.includes(userId))
            return {code: "SELF_APPROVAL", message: "Another approver decides a quote you made or priced"}
    }
    return null
}
const stateTexts = {approved: "Approved", refused: "Refused", requested: "Waiting for approval", required: "Needs approval"}
// The quote's approval at its current revision: its requirements with their states and who may decide them.
function approvalOf(userScope, quote) {
    const revision = revisionOf(quote.order)
    const {configured, requirements} = requirementsOf(quote.order, quote.part, purposes.quote)
    const states = withStates(requirements, currentApproval(purposes.quote, quote.order, quote.organizationPartyId))
    const draft = draftStatuses.includes(quote.order.statusId)
    const open = states.filter(row => row.state !== "approved")
    return {
        orderId: quote.order.orderId,
        orderRevision: revision,
        configured,
        needsApproval: states.length > 0,
        approved: open.length === 0,
        requested: states.some(row => row.state === "requested"),
        refused: states.some(row => row.state === "refused"),
        canRequest: draft && quote.canEdit && states.some(row => row.state === "required" || row.state === "refused"),
        requirements: states.map(row => {
            const refusal = draft && row.state !== "approved" ? decideRefusal(userScope, quote, row) : null
            return {
                key: row.key,
                approvalPolicyId: row.approvalPolicyId,
                approvalStepId: row.approvalStepId,
                ruleTypeEnumId: row.ruleTypeEnumId,
                ruleText: row.ruleText,
                inputs: row.inputs,
                inputsText: row.inputs.join(" · "),
                approverText: row.approverText,
                selfApprovalAllowed: row.selfApprovalAllowed,
                state: row.state,
                stateText: L(stateTexts[row.state]),
                decidedByName: row.decision ? userName(row.decision.decidedByUserId) : "",
                decidedText: row.decision ? lib.dateText(row.decision.decisionDate) : "",
                reason: row.decision?.reason || "",
                canDecide: draft && row.state !== "approved" && !refusal,
                decideRefusal: refusal?.message || ""
            }
        })
    }
}
// preview#Quote: the rules the quote meets now, each with its inputs, the approver it needs and its state; the cost behind a floor is
// checked here and never answered.
function preview(p) {
    const userScope = salesAccess.scope()
    const quote = quoteFor(userScope, p.orderId)
    return {approval: approvalOf(userScope, quote)}
}
// Whether a free or zero-price line a rep enters on a quote or an order is covered by an approval it will need (the user's call of
// Nov 13): a rule of its kind of the organization must meet it (a free-line rule, a discount rule its calculated price makes it meet,
// or a floor rule). With no quote rule in effect the manual-price rule covers a quote's (or a template's); an order has no such rule,
// and its rules ask nobody while its seller's approval setting is off.
function freeLineCovered(quote, candidate) {
    const {unplacedQuote} = ec.resource.script("component://mr-mantle/service/mantle/order/SalesQuoteGuard.js")
    const ofQuote = unplacedQuote(quote.order) || quote.order.orderPurposeEnumId === salesAccess.templatePurpose
    const rules = rulesOf(quote.organizationPartyId, ofQuote ? purposes.quote : purposes.order)
    if (!rules.length) return ofQuote
    if (!ofQuote && !orderGateOn(quote.organizationPartyId)) return false
    const context = {organizationPartyId: quote.organizationPartyId, currencyUomId: quote.order.currencyUomId}
    const item = Object.assign({orderItemSeqId: "", priceSource: "free", unitAmount: toDecimal(0)}, candidate)
    return rules.some(rule => rule.ruleTypeEnumId !== "SarAmount" && !!lineFinding(rule, item, context))
}
// P9: a free line an approval it will need covers is the user's to enter; elsewhere a sales approver's. One rule for store#QuoteLine,
// store#SalesOrderLine and the older order services (OrderNotes.js personPrice), and for a line nobody priced (unpriced) at the
// order's placing and approval (OrderNotes.js requirePricedLines).
function requireFreeLine(quote, candidate) {
    if (salesAccess.scope().capabilities.approve || freeLineCovered(quote, candidate)) return
    if (candidate.unpriced)
        denied(
            "FREE_LINE_DENIED",
            "Line " +
                candidate.orderItemSeqId +
                " (" +
                candidate.productId +
                ") has no price; enter its price, or a sales approver (SALES_APPROVE) places or approves the order with it free"
        )
    denied("FREE_LINE_DENIED", "No approval rule covers a free line here; it needs a sales approver (SALES_APPROVE)")
}
// get#Quote's approval summary of a quote the caller sees.
function summary(userScope, quote) {
    try {
        return approvalOf(userScope, quote)
    } catch (error) {
        ec.logger.error("Approval of quote " + quote.order.orderId + " could not be evaluated: " + error.message)
        return null
    }
}

// ===== asking and deciding (mantle.approval: one approval of the kind for the order's seller at its revision) =====
// The approval of a kind of the order waiting at its revision with a step for every requirement in force: the one waiting (a rule
// set since asked for on it), an approved one a rule set since leaves unmet (its unmet requirements alone asked for, R14), else a new
// request. With system the order asks (a decider deciding a quote nobody asked for, a sales order at its approval), so the decider is
// not its requester and the authors alone are kept from deciding it.
function ensureWaiting(purposeEnumId, order, part, options = {}) {
    const organizationPartyId = part.vendorPartyId
    const current = currentApproval(purposeEnumId, order, organizationPartyId)
    if (current && current.statusId !== "ApvRefused") {
        engine().askUnmet(purposeEnumId, order.orderId, organizationPartyId)
        return one(APPROVAL, {approvalId: current.approvalId})
    }
    // refused at the order's revision now: asked again only by the requester's request#QuoteApproval (reask), keeping the
    // approvals of the other rules that still stand (R14), the refused rule's step and any unmet ones asked anew; a decision
    // path answers the refusal, so an approver does not undo a refusal by deciding again
    if (current && !options.reask)
        denied("REFUSED", "This approval was refused at the order's revision; its requester asks for it again")
    if (current) {
        engine().reask(purposeEnumId, order.orderId, organizationPartyId)
        return one(APPROVAL, {approvalId: current.approvalId})
    }
    const asked = engine().request({
        approvalKindEnumId: purposeEnumId,
        recordEntityName: ORDER,
        recordId: order.orderId,
        organizationPartyId,
        amount: order.grandTotal ?? 0,
        currencyUomId: order.currencyUomId,
        justification: options.note || null,
        systemRequest: !!options.system
    })
    return one(APPROVAL, {approvalId: asked.approvalId})
}
// The step ids of the requirements chosen in an approval, each the caller's to decide now (the engine's route: SALES_APPROVE or the
// kind's permission, the rule's group, on the organization's staff, not an author), else NOT_APPROVER.
function stepsToDecide(approval, chosen) {
    const summary = engine().summaryOf(approval)
    const stepIds = chosen.map(row => (summary.steps || []).find(step => stepKey(step) === row.key)?.approvalStepId || null)
    const mine = Array.from(summary.approvalStepIds || [])
    if (stepIds.some(stepId => !stepId || !mine.includes(stepId)))
        denied("NOT_APPROVER", "This approval is decided by someone else in the organization")
    return stepIds
}
// What each decision saw (SalesApprovalFact): the order's status and when its rules were evaluated, with the decision's
// organization (the seller: its organization filter).
function recordFacts(approvalDecisionIds, order) {
    for (const approvalDecisionId of approvalDecisionIds || [])
        call("create#" + FACT, {
            approvalDecisionId,
            organizationPartyId: one(DECISION, {approvalDecisionId})?.organizationPartyId || null,
            orderStatusId: order.statusId,
            evaluatedDate: ec.user.nowTimestamp
        })
}
// request#QuoteApproval: the rep asks for each requirement not asked for or refused at the quote's revision (a request of kind
// SapQuote, or the rules set since asked for on the one waiting or approved), and the engine's one SalesQuoteApproval notice, naming
// the quote and the customer and never an amount, goes to the approvers of every step waiting (its approvalStepIds: what deciding
// the notice decides). Needs SALES_QUOTE_EDIT on a draft the caller sees, at its current revision; a quote that needs no approval or
// is approved, and one whose every open rule is asked for already, are refused.
function requestApproval(p) {
    const userScope = salesAccess.scope()
    const quote = salesAccess.requireQuote(userScope, text(p.orderId), true)
    if (!draftStatuses.includes(quote.order.statusId))
        denied("QUOTE_NOT_DRAFT", "Quote " + quote.order.orderId + " is not a draft")
    requireRevision(quote.order, p.orderRevision)
    const revision = revisionOf(quote.order)
    const {requirements} = requirementsOf(quote.order, quote.part, purposes.quote)
    if (!requirements.length) denied("APPROVAL_NOT_NEEDED", "Quote " + quote.order.orderId + " needs no approval")
    const states = withStates(requirements, currentApproval(purposes.quote, quote.order, quote.organizationPartyId))
    const open = states.filter(row => row.state !== "approved")
    if (!open.length) denied("APPROVAL_NOT_NEEDED", "Quote " + quote.order.orderId + " is approved")
    const asking = open.filter(row => row.state === "required" || row.state === "refused")
    if (!asking.length) denied("APPROVAL_REQUESTED", "Its approval is asked already")
    const approval = ensureWaiting(purposes.quote, quote.order, quote.part, {note: text(p.note), reask: true})
    const asked = engine().summaryOf(approval)
    const notifiedCount = new Set(
        (asked.steps || []).filter(step => !step.done).flatMap(step => Array.from(step.approverPartyIds || []))
    ).size
    return {orderId: quote.order.orderId, orderRevision: revision, notifiedCount}
}
// decide#Quote: approve or refuse the quote's requirements at the revision read (one rule with approvalPolicyId, "default" for the
// manual-price rule; the open ones of a list with approvalPolicyIds; a notice's steps with approvalStepIds; else every open one), each
// a decision of its step of the quote's approval (asked for by the quote itself when nobody asked) with the reason (a refusal needs
// one) and the facts it saw. Every rule chosen must be the caller's to decide, or none is decided: a notice decided leaves every
// approver's list, so it never decides some rules and strands the rest. Needs SALES_APPROVE in the quote's organization; refuses a
// quote not a draft (QUOTE_NOT_DRAFT), an expired one (QUOTE_EXPIRED), a missing or stale revision naming the current one
// (REVISION_REQUIRED, REVISION_CHANGED), a rule the quote no longer meets (APPROVAL_NOT_NEEDED), the author unless the rule allows it
// (SELF_APPROVAL), one outside the rule's group (APPROVER_INVALID) and one the engine's route does not name (NOT_APPROVER). The same
// operation key answers the first result.
function decide(p) {
    const userScope = salesAccess.scope()
    salesAccess.requireCapability(userScope, "approve")
    const quote = quoteFor(userScope, p.orderId)
    const decision = String(p.decision || "approve")
    if (!["approve", "refuse"].includes(decision)) denied("DECISION_INVALID", "Approve or refuse")
    const operation = !blank(p.operationKey)
        ? lib.operation(p, "SalesQuoteDecide", quote.organizationPartyId, {
              orderId: quote.order.orderId,
              orderRevision: p.orderRevision ?? null,
              approvalPolicyId: p.approvalPolicyId ?? null,
              approvalPolicyIds: keysOf(p.approvalPolicyIds),
              approvalStepIds: keysOf(p.approvalStepIds),
              decision
          })
        : null
    if (operation?.old) return lib.previous(operation)
    if (!draftStatuses.includes(quote.order.statusId))
        denied("QUOTE_NOT_DRAFT", "Quote " + quote.order.orderId + " is not a draft")
    requireRevision(quote.order, p.orderRevision)
    const thru = ms(quote.part.validThruDate)
    if (thru != null && thru < nowMs()) denied("QUOTE_EXPIRED", "Quote " + quote.order.orderId + " has expired")
    const reason = text(p.reason)
    if (decision === "refuse" && !reason) denied("REASON_REQUIRED", "Give the reason for the refusal")
    const revision = revisionOf(quote.order)
    const {requirements} = requirementsOf(quote.order, quote.part, purposes.quote)
    const states = withStates(requirements, currentApproval(purposes.quote, quote.order, quote.organizationPartyId))
    const wanted = text(p.approvalPolicyId)
    const listed = keysOf(p.approvalPolicyIds)
    const steps = keysOf(p.approvalStepIds)
    const chosen = wanted
        ? states.filter(row => row.key === wanted)
        : states.filter(
              row =>
                  row.state !== "approved" &&
                  (!listed || listed.includes(row.key)) &&
                  (!steps || (!!row.approvalStepId && steps.includes(row.approvalStepId)))
          )
    if (!chosen.length)
        denied("APPROVAL_NOT_NEEDED", "Quote " + quote.order.orderId + " needs no such approval at revision " + revision)
    for (const row of chosen) {
        const refusal = decideRefusal(userScope, quote, row)
        if (refusal) denied(refusal.code, refusal.message)
    }
    const approval = ensureWaiting(purposes.quote, quote.order, quote.part, {system: true})
    const decided = engine().decide({
        approvalId: approval.approvalId,
        approvalStepIds: stepsToDecide(approval, chosen),
        decision,
        reason,
        recordRevision: String(revision)
    })
    recordFacts(decided.approvalDecisionIds, quote.order)
    const after = withStates(requirements, currentApproval(purposes.quote, quote.order, quote.organizationPartyId))
    const result = {
        orderId: quote.order.orderId,
        orderRevision: revision,
        decidedCount: Array.from(decided.approvalDecisionIds || []).length,
        decisionEnumId: decided.decisionEnumId,
        approved: after.every(row => row.state === "approved")
    }
    if (operation) lib.complete(operation, ORDER, quote.order.orderId, result)
    if (decision === "refuse" || result.approved) notifyDecision(quote, one(APPROVAL, {approvalId: approval.approvalId}), decision, reason)
    return Object.assign(result, {alreadyApplied: false})
}
// The decision on the desk of who asked for it and of the quote's owner (SalesQuoteDecision), but not of who decided: a refusal, or
// the approval that leaves nothing open. It names the quote, the customer and the reason, never an amount.
function notifyDecision(quote, approval, decision, reason) {
    try {
        const accounts = ownersOf(quote).flatMap(partyId => rows("moqui.security.UserAccount", {partyId}))
        if (approval?.requestedByUserId) accounts.push(...rows("moqui.security.UserAccount", {userId: approval.requestedByUserId}))
        const told = accounts.filter(row => row.disabled !== "Y" && row.userId !== ec.user.userId)
        const userIds = [...new Set(told.map(row => row.userId))]
        if (!userIds.length) return
        ec.makeNotificationMessage()
            .topic("SalesQuoteDecision")
            .message({
                orderId: quote.order.orderId,
                quoteName: quote.order.orderName || "",
                customerName: partyName(quote.part.customerPartyId),
                decision: L(decision === "refuse" ? "refused" : "approved"),
                decidedByName: userName(ec.user.userId),
                reasonSuffix: reason ? ": " + reason : ""
            })
            .record(ORDER, quote.order.orderId)
            .userIds(userIds)
            .send()
    } catch (error) {
        ec.logger.error("The decision on quote " + quote.order.orderId + " was not sent to who asked for it: " + error.message)
    }
}
// A list of rule keys or step ids (a List parameter or a message's array), or null.
function keysOf(value) {
    if (value == null || typeof value === "string" || typeof value.length !== "number") return null
    const keys = Array.from(value)
        .map(key => text(key))
        .filter(Boolean)
    return keys.length ? keys : null
}
// The SalesQuoteApproval topic's handlers (approve#QuoteMessage, refuse#QuoteMessage), called by the framework as the user deciding
// the notice: the decision at the revision the message names (recordRevision), never the current one, of the steps it asked for
// (approvalStepIds), never one asked after it was sent; each must be the approver's to decide, else none is (decide#Quote).
function decideMessage(p, decision) {
    if (p.recordEntityName && p.recordEntityName !== ORDER) denied("SOURCE_INVALID", "Not a quote approval")
    const message = p.message || {}
    if (message.recordRevision == null || message.recordRevision === "")
        denied("REVISION_REQUIRED", "The approval names no revision of the quote; open it to decide")
    const stepIds = keysOf(message.approvalStepIds)
    if (!stepIds) denied("SOURCE_INVALID", "The approval names no rule of the quote; open it to decide")
    return decide({
        orderId: p.recordId,
        orderRevision: message.recordRevision,
        approvalStepIds: stepIds,
        decision,
        reason: p.reason
    })
}
// The approvals a quote needs before it is proposed (propose#Quote's guard, design §5 "a direct service call cannot propose an
// unapproved quote"): APPROVAL_REQUIRED naming the rules still open at its revision, a rule set since an approval among them (R14:
// the requirements in force at the action).
function requireApproved(userScope, quote) {
    const approval = approvalOf(userScope, quote)
    const open = approval.requirements.filter(row => row.state !== "approved")
    if (open.length)
        denied(
            "APPROVAL_REQUIRED",
            "Quote " +
                quote.order.orderId +
                " needs approval first: " +
                open.map(row => row.ruleText + " (" + row.stateText + ")").join("; ")
        )
    return approval
}
// ===== rules on the native order =====
// handle#SalesApprovalRevision, the SECA on increment#OrderRevision: a commercial change of an order supersedes its Sales approvals
// waiting at an earlier revision and voids those approved (the engine's recordChanged, which reads their notices), so a stale
// approval leaves the approvers' lists. An order with no Sales approval returns at once (every order's revision passes here). No
// permission check: it runs as any user.
function revisionChanged(p) {
    if (blank(p.orderId) || ["status", "content", "note"].includes(p.revisionKind)) return {supersededCount: 0}
    const orderId = String(p.orderId)
    const kinds = Object.values(purposes)
    if (
        !find(APPROVAL)
            .condition({recordEntityName: ORDER, recordId: orderId})
            .condition("approvalKindEnumId", "in", kinds)
            .count()
    )
        return {supersededCount: 0}
    let closed = 0
    for (const kind of kinds)
        closed += engine().recordChanged(kind, orderId, {
            voidApproved: true,
            reason: "The order changed after it was approved"
        })
    return {supersededCount: closed}
}
// check#SalesPreApprove, the SECA on check#OrderPreApprove (§4 Nov 11, F60): for each sales part of a seller with a Sales rule in
// effect, the quote rules an accepted quote meets without a current approval and the order rules the order meets, as warnings; none
// for an organization with no rule or an order that meets none. They stop autoApprove#Order as the credit and purchase warnings do;
// with the seller's approval setting on, OrderDetail shows them to the person approving, whom they do not refuse (P11).
// A warning's rule: its kind and id, never its threshold, the order's amounts or a cost (a warning reaches whoever reads the order's
// pre-approval check and the server log; the quote's approval box shows the inputs to its readers).
const warningRule = row =>
    L(ruleKinds[row.ruleTypeEnumId] || "approval") + " " + L("rule") + (row.approvalPolicyId ? " " + row.approvalPolicyId : "")
function preApproveWarnings(p) {
    const order = blank(p.orderId) ? null : one(ORDER, {orderId: String(p.orderId)})
    if (!order) return {approveWarnings: []}
    const warnings = []
    for (const part of rows(PART, {orderId: order.orderId})) {
        if (!part.vendorPartyId || !salesAccess.isInternal(part.vendorPartyId)) continue
        if (!part.customerPartyId || salesAccess.isInternal(part.customerPartyId)) continue
        if (!rulesOf(part.vendorPartyId).length) continue
        if (order.orderPurposeEnumId === salesAccess.quotePurpose) {
            const {configured, requirements} = requirementsOf(order, part, purposes.quote)
            if (configured) {
                const states = withStates(requirements, currentApproval(purposes.quote, order, part.vendorPartyId))
                for (const row of states.filter(found => found.state !== "approved"))
                    warnings.push(L("Sales approval needed") + ": " + warningRule(row))
            }
        }
        for (const row of requirementsOf(order, part, purposes.order).requirements)
            warnings.push(L("Sales order approval needed") + ": " + warningRule(row))
    }
    return {approveWarnings: Array.from(new Set(warnings))}
}

// ===== P11: a sales order's approval (impl-sales P11, §4 Nov 11; design-sales §1.1, §6 OrderDetail) =====
// The seller's approval setting (SalesPolicy.orderApprovalRequired): Y, no sales order of the seller is approved automatically and a
// person's approval needs SALES_ORDER_APPROVE and a current approval of every order rule (kind SapOrder) the order meets; N or no
// policy, every caller approves as built. Read for each part's seller (its vendor) by approve#Order, autoApprove#Order and the callers
// that approve as built (SalesOrders.js).
const orderGateOn = organizationPartyId => policyOf(organizationPartyId)?.orderApprovalRequired === "Y"
// The order rules an order meets at its revision for its part's seller, with their states (approved, refused, requested, required);
// none for a seller with no order rule in effect.
function orderRequirements(order, part) {
    if (!rulesOf(part.vendorPartyId, purposes.order).length) return []
    const {requirements} = requirementsOf(order, part, purposes.order)
    return withStates(requirements, currentApproval(purposes.order, order, part.vendorPartyId))
}
// Who placed the order: the users of the audit log's change of its status to placed.
const placersOf = orderId =>
    rows("moqui.entity.EntityAuditLog", {
        changedEntityName: ORDER,
        changedFieldName: "statusId",
        pkPrimaryValue: orderId,
        newValueText: "OrderPlaced"
    }).map(row => row.changedByUserId)
// Who changed a placed order's lines or terms (ApprovedOrders.js requireChange).
const changersOf = orderId => engine().contributorsOf(ORDER, orderId)
// The parties and users who may not decide an order rule unless it allows it: the order's owner, who entered it, who placed it and
// who changed it since, and who entered a line the rule names.
function orderAuthors(order, requirement) {
    const owners = rows(PART_PARTY, {orderId: order.orderId, roleTypeId: salesAccess.quoteRoles.owner}).map(row => row.partyId)
    return {
        partyIds: owners.concat(order.enteredByPartyId ? [order.enteredByPartyId] : []),
        userIds: placersOf(order.orderId).concat(changersOf(order.orderId), requirement.authorUserIds).filter(Boolean)
    }
}
// Why the user may not decide an order rule ({code, message}), or null.
function orderDecideRefusal(userScope, order, requirement) {
    if (!userScope.capabilities.orderApprove && !ec.user.hasPermission("ORDER_APPROVE"))
        return {code: "PERMISSION_DENIED", message: "An order approver decides it"}
    if (requirement.approverUserGroupId && !isMember(requirement.approverUserGroupId, ec.user.userId))
        return {code: "APPROVER_INVALID", message: requirement.approverText + " decides it"}
    if (!requirement.selfApprovalAllowed) {
        const authors = orderAuthors(order, requirement)
        if ((userScope.partyId && authors.partyIds.includes(userScope.partyId)) || authors.userIds.includes(ec.user.userId))
            return {code: "SELF_APPROVAL", message: "Another approver decides an order you own, entered, placed or changed"}
    }
    return null
}
// The order's approval as OrderDetail shows it: the setting, each order rule it meets with its state and whether the user may decide
// it, and the pre-approval warnings (check#OrderPreApprove: the credit, purchase, store and Sales warnings), shown to the person
// approving; with the setting on they refuse nothing (§4).
function orderApprovalOf(userScope, order, part) {
    const states = orderRequirements(order, part)
    return {
        gateOn: orderGateOn(part.vendorPartyId),
        requirements: states.map(row => {
            const refusal = row.state === "approved" ? null : orderDecideRefusal(userScope, order, row)
            return {
                key: row.key,
                approvalPolicyId: row.approvalPolicyId,
                ruleTypeEnumId: row.ruleTypeEnumId,
                ruleText: row.ruleText,
                plainRuleText: row.plainRuleText,
                inputsText: row.inputs.join(" · "),
                approverText: row.approverText,
                state: row.state,
                stateText: L(stateTexts[row.state]),
                decidedByName: row.decision ? userName(row.decision.decidedByUserId) : "",
                canDecide: row.state !== "approved" && !refusal,
                decideRefusal: refusal?.message || ""
            }
        })
    }
}
// approve#Order's sales direction for a part whose seller has the setting on: null when the user may approve it, else the refusal.
// SALES_ORDER_APPROVE in an organization of the user's sales scope, and every order rule the order meets approved at its revision.
function orderApproveRefusal(order, part) {
    if (!ec.user.hasPermission("SALES_ORDER_APPROVE"))
        return (
            "PERMISSION_DENIED: SALES_ORDER_APPROVE is required to approve sales order " +
            order.orderId +
            "; its seller's sales orders wait for a Sales approver"
        )
    if (!salesAccess.covers(salesAccess.scope(), part.vendorPartyId))
        return "ORGANIZATION_DENIED: Order " + order.orderId + " is of an organization outside your sales scope"
    const open = orderRequirements(order, part).filter(row => row.state !== "approved")
    if (open.length)
        return (
            "SALES_APPROVAL_REQUIRED: Sales order " +
            order.orderId +
            " revision " +
            revisionOf(order) +
            " needs a Sales decision first (" +
            open.map(row => warningRule(row)).join("; ") +
            "); approve it through Sales"
        )
    return null
}
// The decisions approve#SalesOrder records before the native approval: an approval of kind SapOrder of the order at its revision,
// asked for by the order itself, with the user's decision of each order rule it meets and has not approved at its revision, each the
// user's to decide (refused naming the first that is not). Answers the number of rule decisions recorded. P12 review (the user's call
// of Nov 14: a decision on every approval, rule or not): with no rule the order meets, the user's approval is recorded where none was
// required (the engine's record), so the approver keeps read-only sight of every order they approved (SalesAccess.js orderOf).
function decideOrderRules(userScope, order, part) {
    const states = orderRequirements(order, part)
    const open = states.filter(row => row.state !== "approved")
    for (const row of open) {
        const refusal = orderDecideRefusal(userScope, order, row)
        if (refusal) denied(refusal.code, refusal.message)
    }
    if (!states.length) {
        const recorded = engine().record({
            approvalKindEnumId: purposes.order,
            recordEntityName: ORDER,
            recordId: order.orderId,
            organizationPartyId: part.vendorPartyId,
            amount: order.grandTotal ?? 0,
            currencyUomId: order.currencyUomId
        })
        recordFacts([recorded.approvalDecisionId], order)
        return 0
    }
    if (!open.length) return 0
    const approval = ensureWaiting(purposes.order, order, part, {system: true})
    const decided = engine().decide({
        approvalId: approval.approvalId,
        approvalStepIds: stepsToDecide(approval, open),
        decision: "approve",
        recordRevision: String(revisionOf(order))
    })
    recordFacts(decided.approvalDecisionIds, order)
    return open.length
}

// ===== the rules a proposed change of an approved order meets (OrderChanges.js) =====
// The order rules an order meets as a change would make it, only for what the change alters: a line it adds, or whose price it
// changes or quantity it raises, is judged as it would be; any other line where a rule finds it for the first time, or finds that a
// discount takes a larger share than before; and the order's total where it rises. What the order was approved with asks nobody
// again. change: {items: the order's lines without it, changed, added: the rows of its lines as they would be, before, after: the
// order's total}.
function changeRequirements(order, part, change) {
    const rules = rulesOf(part.vendorPartyId, purposes.order)
    if (!rules.length) return []
    const judged = items => items.filter(item => isProductLine(item) || isBesideLine(item))
    const items = change.items.slice().sort((a, b) => a.orderItemSeqId.localeCompare(b.orderItemSeqId))
    const byId = lines => new Map(lines.map(item => [item.orderItemSeqId, item]))
    const itemsById = byId(items)
    const changedById = byId(change.changed)
    const context = {organizationPartyId: part.vendorPartyId, currencyUomId: order.currencyUomId}
    const before = Object.assign({lines: judged(items)}, context)
    const after = Object.assign(
        {lines: judged(items.map(item => changedById.get(item.orderItemSeqId) || item).concat(change.added))},
        context
    )
    const isAltered = item => {
        const was = itemsById.get(item.orderItemSeqId)
        return (
            !was ||
            !toDecimal(item.unitAmount ?? 0).eq(was.unitAmount ?? 0) ||
            toDecimal(item.quantity ?? 0).compare(toDecimal(was.quantity ?? 0)) > 0
        )
    }
    const alteredFinding = (rule, item) => {
        const finding = lineFinding(rule, item, after)
        if (!finding || isAltered(item)) return finding
        const was = before.lines.includes(item) ? lineFinding(rule, item, before) : null
        return !was || (finding.share && was.share && finding.share.compare(was.share) > 0) ? finding : null
    }
    const found = []
    for (const rule of rules) {
        if (rule.ruleTypeEnumId === "SarAmount") {
            const met =
                rule.currencyUomId === order.currencyUomId &&
                change.after.compare(change.before) > 0 &&
                change.after.compare(toDecimal(rule.thresholdAmount)) >= 0
            if (met)
                found.push(
                    requirementOf(rule, purposes.order, [L("Total") + " " + moneyText(change.after, order.currencyUomId)], [], [])
                )
            continue
        }
        const findings = after.lines.map(item => ({item, finding: alteredFinding(rule, item)})).filter(row => row.finding)
        if (findings.length)
            found.push(
                requirementOf(
                    rule,
                    purposes.order,
                    findings.map(row => row.finding.lineText),
                    findings.map(row => row.item.orderItemSeqId).filter(Boolean),
                    []
                )
            )
    }
    return found
}
// The order rules of a seller, each with who decides it, for who proposes a change: [{ruleText, approverText}]. amounts: whether they
// see prices.
const orderRuleTexts = (organizationPartyId, amounts) =>
    rulesOf(organizationPartyId, purposes.order).map(rule => ({
        ruleText: ruleText(rule, amounts),
        approverText: approverText(rule)
    }))
// The rules a change meets as its page shows them: {ruleText, approverText, inputsText, state, stateText, decidedByName}, in the
// change's approval at its revision (or null). amounts: whether the reader sees prices.
const changeRuleRows = (requirements, approval, amounts) =>
    withStates(requirements, approval).map(row => ({
        approvalPolicyId: row.approvalPolicyId,
        ruleText: amounts ? row.ruleText : row.plainRuleText,
        approverText: row.approverText,
        inputsText: amounts ? row.inputs.join(" · ") : "",
        state: row.state,
        stateText: L(stateTexts[row.state]),
        decidedByName: row.decision ? userName(row.decision.decidedByUserId) : ""
    }))
// What the engine asks of a change's rules (OrderChanges.js answerKind), as of an order's own. facts: who may not decide each rule
// unless it allows it, as for the order itself and who wrote the change (writerUserIds), and what each rule means. approvers, mayDecide: a rule's step is decided by who
// would decide it on an order, in its group when it names one.
function changeRuleFacts(order, requirements, writerUserIds) {
    const authors = baseAuthors(order, purposes.order).concat(writerUserIds)
    const policyIds = requirements.map(row => row.approvalPolicyId)
    return {
        matchedPolicies: policyIds.map(approvalPolicyId => ({approvalPolicyId, rank: 0})),
        ruleMeanings: ruleMeaningsOf(policyIds),
        contributorsByPolicy: Object.fromEntries(policyIds.map(approvalPolicyId => [approvalPolicyId, authors]))
    }
}
function changeRuleHook(p) {
    const hook = operation => answerKind(Object.assign({}, p, {approvalKindEnumId: purposes.order, hookOperation: operation}))
    if (p.hookOperation !== "approvers" || p.approverRoleEnumId !== "AprGroup") return hook(p.hookOperation)
    const userGroupId = one(RULE, {approvalPolicyId: String(p.approvalPolicyId)})?.approverUserGroupId
    const members = rows("moqui.security.UserGroupMember", {userGroupId}).filter(row => lib.active(row))
    const userIds = Array.from(new Set(members.map(row => row.userId)))
    return {candidateUserIds: holdingAny(userIds, kindPermissions[purposes.order])}
}

// ===== the hook of Sales' kinds of approval (answer#ApprovalKind, mantle.approval.ApprovalServices.define#Kind) =====
// The users of the parties' accounts.
function usersOf(partyIds) {
    const ids = Array.from(new Set(partyIds.filter(Boolean)))
    if (!ids.length) return []
    return Array.from(find("moqui.security.UserAccount").condition("partyId", "in", ids).selectField("userId").list()).map(
        row => row.userId
    )
}
// Who wrote what every rule of the kind covers on the order, beside each rule's line authors: its owner (a quote's, an order's) and,
// for a sales order, who entered it, who placed it and who changed it since.
function baseAuthors(order, purposeEnumId) {
    const owners = rows(PART_PARTY, {orderId: order.orderId, roleTypeId: salesAccess.quoteRoles.owner}).map(row => row.partyId)
    if (purposeEnumId !== purposes.order) return usersOf(owners)
    return usersOf(owners.concat(order.enteredByPartyId ? [order.enteredByPartyId] : [])).concat(
        placersOf(order.orderId),
        changersOf(order.orderId)
    )
}
// The permissions that decide a step of each kind (the kind's own and the hook's decidePermissionIds).
const kindPermissions = {SapQuote: ["SALES_APPROVE"], SapOrder: ["SALES_ORDER_APPROVE", "ORDER_APPROVE"]}
const RELATIONSHIP = "mantle.party.PartyRelationship"
// The users who hold one of the permissions through an active group membership and whose party works in the organization as
// Sales' scope reads it (get#PartyInternalOrgIds: an agent, employee or member of it, or of an internal organization it rolls up
// to): who decides a Sales step routed to the kind's permission. The engine still checks each one's account, permission, self,
// authorship and separation.
function scopeHolders(permissions, organizationPartyId) {
    if (!organizationPartyId) return []
    const groupIds = Array.from(
        find("moqui.security.UserGroupPermission").condition("userPermissionId", "in", permissions).list()
    )
        .filter(row => lib.active(row))
        .map(row => row.userGroupId)
    if (!groupIds.length) return []
    const userIds = Array.from(
        new Set(
            Array.from(find("moqui.security.UserGroupMember").condition("userGroupId", "in", groupIds).list())
                .filter(row => lib.active(row))
                .map(row => row.userId)
        )
    )
    if (!userIds.length) return []
    const accounts = Array.from(find("moqui.security.UserAccount").condition("userId", "in", userIds).list()).filter(
        row => row.partyId && row.disabled !== "Y"
    )
    if (!accounts.length) return []
    // the organization and the internal organizations it rolls up to: membership of a parent reaches its direct children
    const parents = Array.from(
        find(RELATIONSHIP).condition({relationshipTypeEnumId: "PrtOrgRollup", fromPartyId: organizationPartyId}).list()
    )
        .filter(row => lib.active(row))
        .map(row => row.toPartyId)
        .filter(partyId => !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"}))
    const members = new Set(
        Array.from(
            find(RELATIONSHIP)
                .condition("relationshipTypeEnumId", "in", ["PrtAgent", "PrtEmployee", "PrtMember"])
                .condition("toPartyId", "in", [organizationPartyId].concat(parents))
                .condition("fromPartyId", "in", Array.from(new Set(accounts.map(row => row.partyId))))
                .list()
        )
            .filter(row => lib.active(row))
            .map(row => row.fromPartyId)
    )
    return accounts.filter(row => members.has(row.partyId)).map(row => row.userId)
}
// A rule's type, discount and floor margin are part of its meaning.
const ruleMeaningsOf = approvalPolicyIds =>
    Object.fromEntries(
        approvalPolicyIds.map(approvalPolicyId => {
            const rule = one(RULE_TYPE, {approvalPolicyId: String(approvalPolicyId)})
            return [
                String(approvalPolicyId),
                [rule?.ruleTypeEnumId, rule?.discountPercent, rule?.floorMarginPercent]
                    .map(value => (value == null ? "" : String(value)))
                    .join("|")
            ]
        })
    )
// The users who hold any of the permissions and every required one, as ProductAccess.has reads a user's.
const holdingAny = (userIds, permissionIds, requiredPermissionIds = []) =>
    ec.resource
        .script("component://mr-mantle/service/mantle/product/ProductAccess.js")
        .heldBy(userIds, permissionIds, requiredPermissionIds)
const kindTexts = {
    SapQuote: {defaultRoleText: "A sales approver", roleTexts: {AprPermission: "A sales approver", AprGroup: "Approver group"}},
    SapOrder: {defaultRoleText: "An order approver", roleTexts: {AprPermission: "An order approver", AprGroup: "Approver group"}}
}
function answerKind(p) {
    const purposeEnumId = p.approvalKindEnumId
    if (!Object.values(purposes).includes(purposeEnumId)) throw new Error("Not a Sales kind of approval: " + purposeEnumId)
    const order = p.recordId ? one(ORDER, {orderId: String(p.recordId)}) : null
    switch (p.hookOperation) {
        case "kind":
            return {
                // ORDER_APPROVE decides an order rule as SALES_ORDER_APPROVE does (orderDecideRefusal)
                decidePermissionIds: purposeEnumId === purposes.order ? ["ORDER_APPROVE"] : [],
                readPermissionIds: [],
                defaultRoleText: L(kindTexts[purposeEnumId].defaultRoleText),
                roleTexts: Object.fromEntries(Object.entries(kindTexts[purposeEnumId].roleTexts).map(([k, v]) => [k, L(v)])),
                // a step routed to the kind's permission is decided as Sales' scope says (approvers, mayDecide)
                approvers: true,
                // and who holds the kind's permissions, as ProductAccess.has reads a user's (an administrator holds every one)
                holdsPermission: true
            }
        case "revision":
            return {revision: String(revisionOf(order))}
        case "describe": {
            if (!order) return {label: "order " + p.recordId}
            const part = partOf(order.orderId, null)
            const quote = purposeEnumId === purposes.quote
            const requirements = part ? requirementsOf(order, part, purposeEnumId).requirements : []
            const latest = Array.from(
                find(APPROVAL)
                    .condition({approvalKindEnumId: purposeEnumId, recordEntityName: ORDER, recordId: order.orderId})
                    .orderBy(["-requestedDate", "-approvalId"])
                    .limit(1)
                    .list()
            )[0]
            return {
                label: (quote ? L("quote") : L("sales order")) + " " + (order.orderName || order.orderId),
                message: {
                    orderId: order.orderId,
                    quoteName: order.orderName || order.orderId,
                    customerName: partyName(part?.customerPartyId),
                    organizationName: partyName(part?.vendorPartyId),
                    // the kinds of the rules, never an amount (a notice's title names the quote alone)
                    ruleText: Array.from(new Set(requirements.map(row => L(ruleKinds[row.ruleTypeEnumId] || "approval")))).join(
                        ", "
                    ),
                    requestedByName: latest?.requestedByPartyId
                        ? partyName(latest.requestedByPartyId)
                        : latest?.requestedByUserId
                          ? userName(latest.requestedByUserId)
                          : ""
                }
            }
        }
        case "facts": {
            const part = order ? partOf(order.orderId, text(p.organizationPartyId)) : null
            if (!part) return {matchedPolicies: [], defaultApplies: false, excludedPartyIds: []}
            const {requirements} = requirementsOf(order, part, purposeEnumId)
            const authors = baseAuthors(order, purposeEnumId)
            const contributorsByPolicy = {}
            for (const row of requirements) contributorsByPolicy[row.key] = Array.from(new Set(authors.concat(row.authorUserIds)))
            return {
                // every rule the order meets, in parallel; the amount band is the engine's
                matchedPolicies: requirements
                    .filter(row => row.approvalPolicyId)
                    .map(row => ({approvalPolicyId: row.approvalPolicyId, rank: 0})),
                ruleMeanings: ruleMeaningsOf(Array.from(p.approvalPolicyIds || [])),
                // the manual-price rule of a quote whose organization has no quote rule (the kind's default step)
                defaultApplies: requirements.some(row => row.key === "default"),
                excludedPartyIds: [],
                contributorsByPolicy
            }
        }
        case "candidates":
            return {candidatePartyIds: null}
        case "approvers": {
            // a rule naming a user or a group is the engine's to route; one routed to a permission (and the default step) goes to
            // its holders who work in the seller organization
            if (p.approverRoleEnumId && p.approverRoleEnumId !== "AprPermission") return {candidateUserIds: null}
            const permissions = p.approverPermissionId ? [String(p.approverPermissionId)] : kindPermissions[purposeEnumId]
            return {candidateUserIds: scopeHolders(permissions, text(p.organizationPartyId) || null)}
        }
        case "mayDecide": {
            // beside them, the caller whose Sales scope is every organization (a system administrator, a holder of
            // sales administrator access) decides a permission step; never a step of a named user or group
            if (p.approverRoleEnumId && p.approverRoleEnumId !== "AprPermission") return {mayDecide: false}
            const caller = text(p.userId) === (ec.user.userId || "")
            return {mayDecide: caller && salesAccess.scope().allOrganizations}
        }
        case "holdsPermission":
            return {
                heldUserIds: holdingAny(
                    Array.from(p.userIds || []),
                    Array.from(p.permissionIds || []),
                    Array.from(p.requiredPermissionIds || [])
                )
            }
        case "completed":
            // Sales acts on the engine's answer in decide#Quote and approve#SalesOrder
            return {}
    }
    throw new Error("Unknown approval hook operation " + p.hookOperation)
}

const operations = {
    storePolicy,
    getPolicy,
    storeCommercialRevision,
    storeRule,
    findRules,
    preview,
    requestApproval,
    decide,
    approveMessage: p => decideMessage(p, "approve"),
    refuseMessage: p => decideMessage(p, "refuse"),
    answerKind,
    revisionChanged,
    preApproveWarnings
}
;({
    // for SalesQuotes.js and SalesIntake.js, never a service's parameters
    policyOf,
    // the order switches for the order, shipment and invoice services (R42), and their writer for Mantle's own (no user checks)
    switchOn,
    publishPolicy,
    stamp,
    // follow-up 5: a Sales order part's facility (SalesQuotes.js, SalesOrders.js, SalesQuoteIssues.js, SalesRecurrence.js)
    facilityName,
    facilityRefusal,
    facilityOptions,
    defaultFacilityOf,
    applyDefaultFacility,
    freeLineCovered,
    requireFreeLine,
    summary,
    // P10: propose#Quote's approval guard and the quote's product lines (SalesQuoteIssues.js)
    requireApproved,
    linesOf,
    // P11: a sales order's approval (SalesOrders.js, PurchaseOrders.js approveRefusal)
    orderGateOn,
    orderRequirements,
    orderApprovalOf,
    orderApproveRefusal,
    decideOrderRules,
    preApproveWarnings,
    // a proposed change of an approved order (OrderChanges.js, SalesOrderChanges.js)
    amountOf,
    changeRequirements,
    changeRuleRows,
    changeRuleFacts,
    changeRuleHook,
    orderRuleTexts,
    orderDecideRefusal,
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown sales approval operation " + op)
        // a quote reached here passes the generic order verbs' refusal (SalesQuoteGuard.js)
        return ec.resource
            .script("component://mr-mantle/service/mantle/order/SalesQuoteGuard.js")
            .asQuoteModule(() => operations[op](parameters || {}))
    }
})
