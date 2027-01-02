// An organization's dated accounting and document switches (plans/archive/Data-Model-Review.md M4, R42; Accounting.md 3.4):
// AccountingPolicy and DocumentPolicy, in the one form of a dated policy. They are read where the PartyAcctgPreference they came
// from was: of the organization whose preference governs it (its own, else the one find#PartyAcctgPreference inherits through the
// rollup), the whole row in effect (now unless a date is given); with no row of that organization every switch is off, even
// where a parent has one. A save publishes a successor from now under the organization lock (PolicyPeriods.js), keeping each
// setting it is not given; nothing changed writes nothing. SetupServices.store#Preferences checks finance administration and the
// values; the one right asked here is that of who raises or removes the amount above which a payment needs a second person
// (requireApprovalAmount, for whichever service writes it, and guardPolicy, for a write of the row itself). guardSelfApproval asks
// the same right of who turns self approval on in a write of the PartyAcctgPreference row itself.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const periods = ec.resource.script("component://mr-mantle/service/mantle/PolicyPeriods.js")
const {find, map, ms, keepUnsent, denied} = lib

const kinds = {
    accounting: {
        entity: "mantle.ledger.config.AccountingPolicy",
        id: "accountingPolicyId",
        label: "Accounting",
        flags: [
            "postingGuardEnabled",
            "requiredLedgerDimensionsEnabled",
            "forwardIssuanceRepostEnabled",
            "forwardReceiptRepostEnabled",
            "projectCostPostingEnabled",
            "inventoryRevaluationEnabled",
            "receiptInvoiceSelfBilledOnly",
            "returnSettlementRequired"
        ],
        values: [
            "writeOffToleranceAmount",
            "paymentApprovalAmount",
            "taxGatewayConfigId",
            "invoicePayGatewayConfigId",
            "rateProviderServiceName"
        ]
    },
    document: {
        entity: "mantle.ledger.config.DocumentPolicy",
        id: "documentPolicyId",
        label: "Document",
        flags: [],
        values: [
            "invoiceDocumentTemplate",
            "paymentDocumentTemplate",
            "documentLocale",
            "documentFooter",
            "invoiceEmailTemplateId"
        ]
    }
}
const fieldsOf = kind => [...kinds[kind].flags, ...kinds[kind].values]
const accountingFields = fieldsOf("accounting"),
    documentFields = fieldsOf("document")

// The organization's own rows of a kind, by start. Not from the entity cache: a change and the reads after it in one
// transaction see the same rows (a successor, and the row it ended).
function ownRows(kind, organizationPartyId) {
    return Array.from(find(kinds[kind].entity, {organizationPartyId}).useCache(false).orderBy("fromDate").list())
}
// The organization whose PartyAcctgPreference governs this one (its own, else its parent's through the rollup, as
// find#PartyAcctgPreference reads it), or the organization itself when none does.
function ownerOf(organizationPartyId, date) {
    if (!organizationPartyId) return null
    // The seller's configuration can be inherited from a parent outside the caller's scope.
    // Resolve only its key here. The public preference service still requires access to the parent.
    const owner = at => rollupChain(organizationPartyId, at).find(id =>
        !!find("mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: id})
            .selectField("organizationPartyId").useCache(true).one())
    return owner(date) || (date && owner()) || organizationPartyId
}
// Posting reaches an inherited book through the organization of an already checked invoice
// or transaction. Only the settings used to post are needed from the governing organization.
function postingPreference(organizationPartyId) {
    if (!organizationPartyId) return null
    return find("mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: ownerOf(organizationPartyId)})
        .selectField("organizationPartyId,baseCurrencyUomId,realTimeGlSummary,errorGlJournalId").one()
}
// The organization and its rollup parents as the preference lookup walks them (find#PartyAcctgPreference): at each step the first
// parent its find answers, so of two parents at one distance the same one; for the switches read field by field (SalesPolicy's
// order switches, the kit cost).
function rollupChain(organizationPartyId, date) {
    const chain = []
    for (let partyId = organizationPartyId; partyId && !chain.includes(partyId); ) {
        chain.push(partyId)
        const parents = Array.from(
            find("mantle.party.PartyRelationship", {
                fromPartyId: partyId,
                relationshipTypeEnumId: "PrtOrgRollup",
                fromRoleTypeId: "OrgInternal",
                toRoleTypeId: "OrgInternal"
            })
                .conditionDate("fromDate", "thruDate", date || ec.user.nowTimestamp)
                .useCache(true)
                .list()
        )
        partyId = parents[0]?.toPartyId || null
    }
    return chain
}
// The row of a kind in effect at a date of the organization that governs this one: {row, ownerPartyId}, row absent with none.
function rowOf(kind, organizationPartyId, date) {
    if (!organizationPartyId) return {}
    const ownerPartyId = ownerOf(organizationPartyId, date)
    const row = lib.rowInEffect(ownRows(kind, ownerPartyId), date || ec.user.nowTimestamp)
    return row ? {row, ownerPartyId} : {ownerPartyId}
}
// The switches of a kind in effect: each field (a flag N when no row sets it), with the row's id and the organization it is of.
function settingsOf(kind, organizationPartyId, date) {
    const {row, ownerPartyId} = rowOf(kind, organizationPartyId, date)
    const out = {}
    for (const field of kinds[kind].flags) out[field] = row?.[field] || "N"
    for (const field of kinds[kind].values) out[field] = row?.[field] ?? null
    out[kinds[kind].id] = row?.[kinds[kind].id] || null
    out.policyOrganizationPartyId = ownerPartyId || null
    return out
}
const accounting = (organizationPartyId, date) => settingsOf("accounting", organizationPartyId, date)
const document = (organizationPartyId, date) => settingsOf("document", organizationPartyId, date)
// The revision of an organization's policies: the latest change of any of its own rows of both kinds, so a form read before
// another change is refused (SetupServices.store#Preferences joins it to the preference's).
function revision(organizationPartyId) {
    let latest = null
    for (const kind of Object.keys(kinds))
        for (const row of ownRows(kind, organizationPartyId)) {
            const stamp = ms(row.lastUpdatedStamp)
            if (stamp != null && (latest == null || stamp > latest)) latest = stamp
        }
    return latest
}
// The edit of a dated row: a successor from now, or a correction of the row in effect when it starts now or later (a second change
// at one instant, as under a fixed effective time, would otherwise start after now and not be read now).
function startsNow(all, id, selected) {
    const tokens = periods.tokens(all, id, selected)
    return selected && ms(selected.fromDate) >= ms(ec.user.nowTimestamp) ? {...tokens, correct: true} : tokens
}
// The amount above which a payment needs a second person (paymentApprovalAmount) is raised or removed by a holder of
// ACCOUNTING_SELF_APPROVAL, beside finance administration, as self approval is turned on: who pays does not lift the limit on
// their own payments. A first amount or a lower one needs no more than finance administration. A run with no user is the system's.
const raises = (before, after) => before != null && (after == null || toDecimal(String(after)).compare(toDecimal(String(before))) > 0)
const mayRaise = () => !ec.user.userId || ec.user.hasPermission("ACCOUNTING_SELF_APPROVAL")
const refuseRaise = () =>
    denied(
        "APPROVAL_AMOUNT_PERMISSION",
        "ACCOUNTING_SELF_APPROVAL is required to raise or remove the amount above which a payment needs approval"
    )
// Of an organization that is about to get a preference of its own, and be governed by its own rows from then: when those would raise
// the amount it would have inherited that day, each {row, fromDate, amount} with the inherited one: a row starting later whose amount
// is higher or none, and the time from the end of one to the next, or for good, that no row covers (row null, with its thruDate).
// None for who may raise it. keepLaterAmounts keeps that amount, on the row or on one made for the time between.
function laterRaises(organizationPartyId) {
    if (mayRaise()) return []
    const now = ms(ec.user.nowTimestamp)
    const start = row => ms(row.fromDate),
        end = row => ms(row.thruDate) ?? Infinity
    const own = ownRows("accounting", organizationPartyId).filter(row => end(row) > now && end(row) > start(row))
    const later = own.filter(row => start(row) > now).map(row => ({row, fromDate: row.fromDate}))
    const uncovered = [...new Set(own.map(end))]
        .filter(at => at < Infinity && !own.some(row => start(row) <= at && end(row) > at))
        .map(at => ({row: null, fromDate: new Date(at), thruDate: own.find(row => start(row) > at)?.fromDate ?? null}))
    return [...later, ...uncovered]
        .map(period => ({...period, amount: accounting(organizationPartyId, period.fromDate).paymentApprovalAmount}))
        .filter(({row, amount}) => raises(amount, row?.paymentApprovalAmount ?? null))
}
function keepLaterAmounts(organizationPartyId, later, changeReason) {
    const {entity, id} = kinds.accounting
    for (const {row, fromDate, thruDate, amount} of later) {
        ec.context.putAll({paymentApprovalAmount_changeReason: changeReason, changeReason_changeReason: changeReason})
        const values = {paymentApprovalAmount: amount, changeReason}
        if (row) lib.call("update#" + entity, {[id]: row[id], ...values})
        else lib.call("create#" + entity, {organizationPartyId, fromDate, thruDate, ...values})
    }
}
// The amount given for an organization against the one in effect, its own or inherited.
function requireApprovalAmount(organizationPartyId, amount) {
    if (amount === undefined || mayRaise()) return
    if (raises(accounting(organizationPartyId).paymentApprovalAmount, amount === "" ? null : amount)) refuseRaise()
}
// A write of an AccountingPolicy row that no Mantle service makes (entity REST, a data page, an app's script): the same rule for
// the row as it will be against what is in effect from its start on, and for an amount that would hold no longer, or not as long.
function guardPolicy(row, original) {
    if (mayRaise()) return
    const services = Array.from(ec.artifactExecution.getStackArray() || []).filter(frame => frame.typeEnumId === "AT_SERVICE")
    if (services.some(frame => String(frame.name).startsWith("mantle."))) return
    const now = ms(ec.user.nowTimestamp)
    const end = value => ms(value.thruDate) ?? Infinity
    const start = value => Math.max(ms(value.fromDate) ?? now, now)
    if (original?.paymentApprovalAmount != null && end(original) > now) {
        const kept = row && row.organizationPartyId === original.organizationPartyId &&
            start(row) <= start(original) && end(row) >= end(original)
        if (!kept || raises(original.paymentApprovalAmount, row.paymentApprovalAmount)) refuseRaise()
    }
    if (!row || end(row) <= now) return
    const {paymentApprovalAmount} = accounting(row.organizationPartyId, new Date(start(row)))
    if (raises(paymentApprovalAmount, row.paymentApprovalAmount)) refuseRaise()
}
// A write of a PartyAcctgPreference row that no Mantle service makes: self approval is turned on by a holder of
// ACCOUNTING_SELF_APPROVAL, as SetupServices.store#Preferences asks. An organization without a row of its own has its parent's, so
// a first row may say what it had, and the end of a row may not turn on what the row had off. row is null for a delete.
function guardSelfApproval(row, original) {
    if (mayRaise() || lib.mantleInStack()) return
    const on = value => value?.allowAccountingSelfApproval === "Y"
    const {organizationPartyId} = row || original
    const inherited = () => {
        const PREFERENCE = "mantle.ledger.config.PartyAcctgPreference"
        for (const id of rollupChain(organizationPartyId).slice(1)) {
            const parent = find(PREFERENCE, {organizationPartyId: id}).one()
            if (parent) return on(parent)
        }
        return false
    }
    if ((row ? on(row) : inherited()) && !(original ? on(original) : inherited()))
        denied("SELF_APPROVAL_PERMISSION", "ACCOUNTING_SELF_APPROVAL is required to turn self approval on")
}
// Publish a successor of a kind from now for the organization's own rows with the settings given (only the kind's fields are read;
// undefined is not given, an empty value clears one), the reason on the new row. Answers the new row's id, or null when nothing
// changed. An organization's first own preference takes the switches it inherited (SetupServices.store#Preferences passes them).
function store(kind, organizationPartyId, settings, changeReason) {
    const {entity, id, label} = kinds[kind]
    const fields = fieldsOf(kind)
    const given = {}
    for (const field of fields) if (settings[field] !== undefined) given[field] = settings[field] === "" ? null : settings[field]
    if (!Object.keys(given).length) return null
    const all = ownRows(kind, organizationPartyId)
    const selected = all.find(row => lib.active(row))
    const base = selected || null
    const values = keepUnsent(given, base ? map(base) : null, fields)
    // the same value: as text, or as numbers for an amount (5 and 5.00)
    const number = value => /^-?\d+(\.\d+)?$/.test(String(value ?? "").trim())
    const same = (a, b) =>
        String(a ?? "") === String(b ?? "") || (number(a) && number(b) && toDecimal(String(a)).eq(toDecimal(String(b))))
    // an empty flag and N are both off
    const before = field => base?.[field] ?? (kinds[kind].flags.includes(field) ? "N" : null)
    if (fields.every(field => same(values[field] ?? (kinds[kind].flags.includes(field) ? "N" : null), before(field)))) return null
    const edit = periods.edit(startsNow(all, id, selected), entity, id, {organizationPartyId}, label)
    ec.context.putAll(
        Object.fromEntries(
            ["fromDate", "thruDate", "changeReason", ...fields].map(field => [field + "_changeReason", changeReason])
        )
    )
    return edit.save({...Object.fromEntries(fields.map(field => [field, values[field] ?? null])), changeReason})
}

// The order switches on SalesPolicy and the kit cost on WarehousePolicy's operation policy (R42).
const salesFields = ["orderConfirmationOnPlace", "salesInvoiceFinalizedAtShip", "salesCommercialRevisionOnly"]
const warehouseFields = ["kitCostFromComponents"]
// The organization's switches wherever they are kept, for Mantle's own writers (an accounting setup, a data load, a demo, a
// spec): each kind a value is given for gets a successor from now keeping the rest (the accounting and document ones as store
// does, on the organization whose preference governs this one; the order ones as store#SalesPolicy publishes and the kit cost as
// an organization operation policy, both on the organization itself). No user checks but requireApprovalAmount's:
// SetupServices.store#Preferences, store#SalesPolicy and store#OperationPolicy are the people's.
function storeSwitches(organizationPartyId, settings, changeReason) {
    const given = fields =>
        Object.fromEntries(fields.filter(field => settings[field] !== undefined).map(field => [field, settings[field]]))
    requireApprovalAmount(organizationPartyId, settings.paymentApprovalAmount)
    // the accounting and document switches of the preference that governs the organization, as an update of that preference did
    const owner = ownerOf(organizationPartyId)
    store("accounting", owner, settings, changeReason)
    store("document", owner, settings, changeReason)
    const sales = given(salesFields)
    if (Object.keys(sales).length) {
        const approvals = ec.resource.script("component://mr-mantle/service/mantle/order/SalesApprovals.js")
        const current = approvals.policyOf(organizationPartyId)
        const changed =
            !current || Object.entries(sales).some(([field, value]) => String(current[field] ?? "") !== String(value ?? ""))
        // the defaults in effect started at this instant: corrected in place (see startsNow)
        if (changed && current && ms(current.fromDate) >= ms(ec.user.nowTimestamp)) {
            ec.context.putAll(Object.fromEntries(Object.keys(sales).map(field => [field + "_changeReason", changeReason])))
            lib.call("update#mantle.sales.policy.SalesPolicy", {
                salesPolicyId: current.salesPolicyId,
                ...Object.fromEntries(Object.entries(sales).map(([field, value]) => [field, value === "" ? null : value]))
            })
        } else if (changed)
            approvals.publishPolicy(organizationPartyId, {
                ...sales,
                revision: current ? approvals.stamp(current) : null,
                changeReason
            })
    }
    const warehouse = given(warehouseFields)
    if (Object.keys(warehouse).length) {
        const entity = "mantle.facility.WarehousePolicy"
        const key = {organizationPartyId, policyType: "operation", facilityId: null, productId: null}
        const all = Array.from(find(entity, key).useCache(false).orderBy("fromDate").list())
        const selected = all.find(row => lib.active(row))
        if (
            !selected ||
            Object.entries(warehouse).some(([field, value]) => String(selected[field] ?? "") !== String(value ?? ""))
        ) {
            const kept = selected ? map(selected) : {}
            for (const field of [
                "warehousePolicyId",
                "fromDate",
                "thruDate",
                "changeReason",
                "createdByUserId",
                "lastUpdatedStamp"
            ])
                delete kept[field]
            const edit = periods.edit(
                startsNow(all, "warehousePolicyId", selected),
                entity,
                "warehousePolicyId",
                key,
                "operation"
            )
            edit.save({...kept, ...warehouse, changeReason})
        }
    }
}

;({
    kinds,
    accountingFields,
    documentFields,
    salesFields,
    warehouseFields,
    rowOf,
    ownerOf,
    postingPreference,
    rollupChain,
    accounting,
    document,
    revision,
    requireApprovalAmount,
    guardPolicy,
    guardSelfApproval,
    raises,
    laterRaises,
    keepLaterAmounts,
    mayRaise,
    store,
    storeSwitches
})
