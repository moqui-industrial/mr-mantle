// The one writer of a new row of the six posting match tables (plans/archive/Data-Model-Review.md K2, R5; Accounting.md 2.3): under the
// organization's lock it finds the organization's row of the same dimensions (every one equal, an empty one equal to empty) and
// refuses a second (MAPPING_EXISTS), or with keep answers the row there is. Every writer of a new row goes through it: the posting
// defaults' store and clone (AccountingSetup.js), the chart template's copy (LedgerServices.init#PartyAccountingConfiguration),
// the payroll origin migration (PayrollOrigin.js), the tax authority's account (TaxServices.store#TaxAuthority) and the BOSS demo.
// The table keeps no unique index on the dimensions: a dimension added later would change the index, which the plan's section 2
// refuses once a release is out, so the lock and this find keep one row per combination. Nothing here authorizes.
const {find, call, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const C = "mantle.ledger.config."
const tables = {
    [C + "PaymentTypeGlAccount"]: {id: "paymentTypeGlAccountId", dimensions: ["paymentTypeEnumId", "isPayable", "isApplied"]},
    [C + "PaymentInstrumentGlAccount"]: {
        id: "paymentInstrumentGlAccountId",
        dimensions: ["paymentInstrumentEnumId", "isPayable"]
    },
    [C + "ItemTypeGlAccount"]: {id: "itemTypeGlAccountId", dimensions: ["itemTypeEnumId", "direction"]},
    [C + "InvoiceTypeTransType"]: {id: "invoiceTypeTransTypeId", dimensions: ["invoiceTypeEnumId", "isPayable"]},
    [C + "TaxAuthorityGlAccount"]: {id: "taxAuthorityGlAccountId", dimensions: ["taxAuthorityId"]},
    [C + "VarianceReasonGlAccount"]: {id: "varianceReasonGlAccountId", dimensions: ["varianceReasonEnumId"]}
}
const tableOf = entity => tables[entity.includes(".") ? entity : C + entity]
const empty = value => value == null || value === ""

// The organization's row of the dimensions of values, or null (the first by id where an older load left two).
function rowOf(entity, values, forUpdate = false) {
    const table = tableOf(entity)
    if (!table) throw new Error("Not a posting match table: " + entity)
    const conditions = {organizationPartyId: values.organizationPartyId}
    for (const field of table.dimensions) if (!empty(values[field])) conditions[field] = values[field]
    return (
        Array.from(
            find(entity.includes(".") ? entity : C + entity, conditions)
                .forUpdate(forUpdate)
                .orderBy(table.id)
                .list()
        ).find(row => table.dimensions.every(field => (row[field] ?? "") === (values[field] ?? ""))) || null
    )
}
// Create the organization's row of values (its id made here, never taken from the caller). keep: answer the row of the same
// dimensions when there is one, instead of refusing it. Answers {row id, created}.
function create(entity, values, {keep = false} = {}) {
    const name = entity.includes(".") ? entity : C + entity,
        table = tableOf(name)
    if (!values.organizationPartyId) denied("MAPPING_INVALID", "A mapping names its organization")
    find("mantle.party.Party", {partyId: values.organizationPartyId}).forNoKeyUpdate(true).one()
    const existing = rowOf(name, values, true)
    if (existing) {
        if (keep) return {[table.id]: existing[table.id], created: false}
        denied(
            "MAPPING_EXISTS",
            name.split(".").pop() +
                " " +
                existing[table.id] +
                " already maps " +
                table.dimensions.map(field => values[field] ?? "any").join(" / ") +
                " for " +
                values.organizationPartyId
        )
    }
    const fields = Object.assign({}, values)
    delete fields[table.id]
    return {[table.id]: call("create#" + name, fields)[table.id], created: true}
}

;({tables, tableOf, rowOf, create})
