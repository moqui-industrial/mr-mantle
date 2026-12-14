// An organization's suppliers (mantle.party.SupplierServices): the dated SupplierProfile with its finance fields (Accounting
// P6, SUPPLIER_TERMS_EDIT) and its buying fields (impl-purchasing P2, SUPPLIER_PROFILE_EDIT), a new supplier, and the
// supplier's buyer as a dated Buyer-to-Supplier PartyRelationship (impl-drawers-commons §4: parties by role). Each write
// checks its permission in the organization (InvoiceWorkflowLib.organization) and that the supplier is not another user's
// private contact. Disabled artifact authorization widens nothing here.
const workflowLib = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const policyModule = ec.resource.script("component://mr-mantle/service/mantle/order/PurchasePolicy.js")
const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const {find, one, rows, call, denied, access, ms} = lib

const PROFILE = "mantle.party.supplier.SupplierProfile"
const financeFields = ["settlementTermId", "selfBillingIndicator"]
const buyingFields = [
    "currencyUomId",
    "incotermEnumId",
    "approvalStatusId",
    "purchaseBlockFromDate",
    "purchaseBlockThruDate",
    "purchaseBlockReason"
]
// the approval decisions (Approved, Rejected) are the purchase approver's (P4's decide#PurchaseApproval goes through here)
const decidedStatuses = ["SupaApproved", "SupaRejected"]
const blank = value => value == null || String(value).trim() === ""
const iso = value => new Date(value).toISOString()
const current = (row, at) => (ms(row.fromDate) ?? -Infinity) <= at && (ms(row.thruDate) ?? Infinity) > at
const given = (p, field) => Object.keys(p).includes(field) && p[field] !== undefined

function supplierParty(partyId) {
    const supplier = partyId ? one("mantle.party.Party", {partyId}) : null
    if (!supplier || (supplier.privateOwnerUserId && supplier.privateOwnerUserId !== ec.user.userId))
        denied("SUPPLIER_UNAVAILABLE", "Choose an available supplier")
    return supplier
}
// The supplier of a buying change (the buying fields, buyer, category): not owned by another organization. A shared (_NA_)
// or unowned supplier, or the organization's own, passes; the finance fields keep Accounting's rule (supplierParty only).
function buyingSupplier(partyId, organizationPartyId) {
    const supplier = supplierParty(partyId)
    const owner = supplier.ownerPartyId
    if (owner && owner !== "_NA_" && owner !== organizationPartyId)
        denied("SUPPLIER_UNAVAILABLE", "The supplier belongs to another organization")
    return supplier
}
function validate(values) {
    if (values.settlementTermId && !one("mantle.account.invoice.SettlementTerm", {settlementTermId: values.settlementTermId}))
        denied("TERM_INVALID", "Choose an existing payment term")
    if (values.selfBillingIndicator && !["Y", "N"].includes(values.selfBillingIndicator))
        denied("SELF_BILLING_INVALID", "Self-billing is Y or N")
    if (values.currencyUomId && one("moqui.basic.Uom", {uomId: values.currencyUomId})?.uomTypeEnumId !== "UT_CURRENCY_MEASURE")
        denied("PROFILE_INVALID", "Choose a currency")
    if (values.incotermEnumId && one("moqui.basic.Enumeration", {enumId: values.incotermEnumId})?.parentEnumId !== "TtInco")
        denied("PROFILE_INVALID", "Choose an Incoterm")
    if (
        values.approvalStatusId &&
        one("moqui.basic.StatusItem", {statusId: values.approvalStatusId})?.statusTypeId !== "SupplierApproval"
    )
        denied("PROFILE_INVALID", "Choose a supplier approval status")
    const blockFrom = ms(values.purchaseBlockFromDate),
        blockThru = ms(values.purchaseBlockThruDate)
    if (blockThru != null && blockFrom == null) denied("BLOCK_INVALID", "A purchase block needs its start")
    if (blockFrom != null && blockThru != null && blockThru <= blockFrom)
        denied("BLOCK_INVALID", "A purchase block ends after it starts")
    if (blockFrom != null && blank(values.purchaseBlockReason)) denied("BLOCK_INVALID", "Give the purchase block's reason")
}
const dateFields = ["purchaseBlockFromDate", "purchaseBlockThruDate"]
const comparable = (field, value) => (blank(value) ? null : dateFields.includes(field) ? ms(value) : String(value))
const same = (field, a, b) => comparable(field, a) === comparable(field, b)

// store#SupplierProfile: the row in effect ends at fromDate (now by default) and the next starts there with the fields given
// and the others carried over; nothing changes when nothing differs. The finance fields need SUPPLIER_TERMS_EDIT, the
// buying fields SUPPLIER_PROFILE_EDIT, and an approval decision (Approved or Rejected) PURCHASE_APPROVE too, each in the
// organization. A supplier's first row takes self-billing from the organization's match policy (selfBillingDefault) unless
// the change gives it.
// decided: a purchase approval decision of mantle.order.PurchaseServices.decide#SupplierApproval (PurchaseApprovals.js),
// whose caller checked PURCHASE_APPROVE and the organization.
function store(p, decided = false) {
    const financeGiven = financeFields.filter(field => given(p, field)),
        buyingGiven = buyingFields.filter(field => given(p, field))
    if (!financeGiven.length && !buyingGiven.length) denied("PROFILE_EMPTY", "Give a supplier profile field to change")
    const organizationPartyId = workflowLib.organization(
        p.organizationPartyId,
        decided ? null : financeGiven.length ? "SUPPLIER_TERMS_EDIT" : "SUPPLIER_PROFILE_EDIT",
        true
    )
    if (financeGiven.length && buyingGiven.length && !access.has("SUPPLIER_PROFILE_EDIT"))
        denied("PERMISSION_DENIED", "SUPPLIER_PROFILE_EDIT authority is required")
    const supplierPartyId = p.supplierPartyId
    if (buyingGiven.length) buyingSupplier(supplierPartyId, organizationPartyId)
    else supplierParty(supplierPartyId)
    const fromMillis = blank(p.fromDate) ? ms(ec.user.nowTimestamp) : ms(p.fromDate)
    if (!Number.isFinite(fromMillis)) denied("DATE_INVALID", "Choose a valid start")
    const all = Array.from(find(PROFILE, {organizationPartyId, supplierPartyId}).forUpdate(true).list())
    const currentRow = all.filter(row => current(row, fromMillis)).sort((a, b) => ms(b.fromDate) - ms(a.fromDate))[0] || null
    // a supplier's first row takes the organization's self-billing default (its match policy row)
    let selfBillingDefault = "N"
    if (!currentRow) {
        const matchPolicy = Array.from(
            find("mantle.account.invoice.InvoiceMatchPolicy", {
                organizationPartyId,
                productId: null,
                productCategoryId: null
            }).list()
        )
            .filter(row => current(row, fromMillis))
            .sort((a, b) => ms(b.fromDate) - ms(a.fromDate))[0]
        selfBillingDefault = matchPolicy?.selfBillingDefault || "N"
    }
    // an approval decision that changes the status is the purchase approver's, and so is clearing a status (no status is
    // usable where the policy does not require approval, which would lift a rejection or suspension); the same status given
    // again is no decision
    const newStatus = blank(p.approvalStatusId) ? null : p.approvalStatusId,
        oldStatus = currentRow?.approvalStatusId || null
    if (
        given(p, "approvalStatusId") &&
        newStatus !== oldStatus &&
        (decidedStatuses.includes(newStatus) || newStatus == null) &&
        !decided &&
        !access.has("PURCHASE_APPROVE")
    )
        denied("PERMISSION_DENIED", "PURCHASE_APPROVE authority is required")
    const values = {}
    for (const field of financeFields.concat(buyingFields)) values[field] = currentRow ? (currentRow[field] ?? null) : null
    if (!currentRow) values.selfBillingIndicator = selfBillingDefault
    for (const field of financeGiven.concat(buyingGiven)) values[field] = blank(p[field]) ? null : p[field]
    values.selfBillingIndicator = values.selfBillingIndicator || "N"
    for (const field of dateFields) if (values[field] != null) values[field] = iso(ms(values[field]))
    if (values.purchaseBlockFromDate == null && values.purchaseBlockThruDate == null) values.purchaseBlockReason = null
    validate(values)
    const differs = financeFields
        .concat(buyingFields)
        .some(field =>
            field === "selfBillingIndicator"
                ? (currentRow?.selfBillingIndicator || "N") !== values.selfBillingIndicator
                : !same(field, currentRow?.[field], values[field])
        )
    if (currentRow && !differs) return {supplierProfileId: currentRow.supplierProfileId, changed: false}
    if (currentRow && ms(currentRow.fromDate) >= fromMillis)
        denied("DATE_INVALID", "The change must start after the profile in effect")
    const fromDate = iso(fromMillis)
    const why = blank(p.changeReason) ? null : String(p.changeReason)
    if (why)
        ec.context.putAll(
            Object.fromEntries(
                ["fromDate", "thruDate", ...financeFields, ...buyingFields, "changeReason"].map(name => [
                    name + "_changeReason",
                    why
                ])
            )
        )
    if (currentRow) call("update#" + PROFILE, {supplierProfileId: currentRow.supplierProfileId, thruDate: fromDate})
    // a later row, scheduled before this change, still starts where it did: this one ends there
    const later = all.filter(row => ms(row.fromDate) > fromMillis).sort((a, b) => ms(a.fromDate) - ms(b.fromDate))[0]
    const created = call(
        "create#" + PROFILE,
        Object.assign({organizationPartyId, supplierPartyId, fromDate}, values, {
            thruDate: later ? iso(ms(later.fromDate)) : null,
            changeReason: why,
            changedByUserId: ec.user.userId
        })
    )
    return {supplierProfileId: created.supplierProfileId, changed: true}
}

// create#Supplier: a new supplier organization or person owned by the organization, in the Supplier role, with its email
// and phone; its profile starts Pending approval when the organization's policy requires supplier approval.
function create(p) {
    const organizationPartyId = workflowLib.organization(p.organizationPartyId, "SUPPLIER_PROFILE_EDIT", false)
    const person = blank(p.organizationName)
    if (person && (blank(p.firstName) || blank(p.lastName)))
        denied("SUPPLIER_INVALID", "Give the supplier organization's name, or the person's first and last name")
    const party = {ownerPartyId: organizationPartyId, externalId: blank(p.externalId) ? null : String(p.externalId).trim()}
    const created = person
        ? call(
              "mantle.party.PartyServices.create#Person",
              Object.assign(party, {firstName: p.firstName, lastName: p.lastName, roleTypeId: "Supplier"})
          )
        : call(
              "mantle.party.PartyServices.create#Organization",
              Object.assign(party, {organizationName: String(p.organizationName).trim(), roleTypeId: "Supplier"})
          )
    const partyId = created.partyId
    if (!one("mantle.party.PartyRole", {partyId, roleTypeId: "Supplier"}))
        call("create#mantle.party.PartyRole", {partyId, roleTypeId: "Supplier"})
    if (!blank(p.emailAddress))
        call("mantle.party.ContactServices.create#EmailAddress", {
            partyId,
            emailAddress: String(p.emailAddress).trim(),
            contactMechPurposeId: "EmailPrimary"
        })
    if (!blank(p.contactNumber))
        call("mantle.party.ContactServices.create#TelecomNumber", {
            partyId,
            contactNumber: String(p.contactNumber).trim(),
            contactMechPurposeId: "PhonePrimary"
        })
    if (!blank(p.partyClassificationId)) classify(partyId, p.partyClassificationId)
    const policy = policyModule.effective(organizationPartyId, null).policy
    let supplierProfileId = null
    if (policy.supplierApprovalRequired === "Y")
        supplierProfileId = store({
            organizationPartyId,
            supplierPartyId: partyId,
            approvalStatusId: "SupaPending",
            changeReason: "New supplier"
        }).supplierProfileId
    // its PurchaseSupplierApproval notice to the purchase approvers (impl-purchasing P4, F49)
    if (supplierProfileId)
        ec.resource
            .script("component://mr-mantle/service/mantle/order/PurchaseApprovals.js")
            .notifyNewSupplier(organizationPartyId, partyId)
    return {partyId, supplierProfileId, approvalStatusId: supplierProfileId ? "SupaPending" : null}
}
// A supplier category (PcltSupplierCategory) on a supplier, replacing its category in effect.
function classify(partyId, partyClassificationId) {
    if (one("mantle.party.PartyClassification", {partyClassificationId})?.classificationTypeEnumId !== "PcltSupplierCategory")
        denied("CLASSIFICATION_INVALID", "Choose a supplier category")
    call("mantle.party.PartyServices.set#PartyClassification", {partyId, partyClassificationId})
}

// store#SupplierBuyer: the supplier's buyer for the organization from a date: the Buyer-to-Supplier relationships of the
// organization's people to the supplier in effect then end there, and the buyer's starts (none with no buyer).
function storeBuyer(p) {
    const organizationPartyId = workflowLib.organization(p.organizationPartyId, "SUPPLIER_PROFILE_EDIT", true)
    const supplierPartyId = p.supplierPartyId
    buyingSupplier(supplierPartyId, organizationPartyId)
    if (!one("mantle.party.PartyRole", {partyId: supplierPartyId, roleTypeId: "Supplier"}))
        denied("SUPPLIER_UNAVAILABLE", "Choose an available supplier")
    const at = blank(p.fromDate) ? ms(ec.user.nowTimestamp) : ms(p.fromDate)
    if (!Number.isFinite(at)) denied("DATE_INVALID", "Choose a valid start")
    const members = partyId =>
        Array.from(call("mantle.party.PartyServices.get#PartyOrganizationInfo", {partyId}).userOrgIds || []).includes(
            organizationPartyId
        )
    const buyerPartyId = blank(p.buyerPartyId) ? null : String(p.buyerPartyId)
    if (buyerPartyId && (!one("mantle.party.Person", {partyId: buyerPartyId}) || !members(buyerPartyId)))
        denied("BUYER_INVALID", "Choose a person of the organization as the buyer")
    const relationships = rows("mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtSupplier",
        toPartyId: supplierPartyId,
        fromRoleTypeId: "Buyer"
    }).filter(row => current(row, at) && members(row.fromPartyId))
    if (buyerPartyId && relationships.length === 1 && relationships[0].fromPartyId === buyerPartyId)
        return {partyRelationshipId: relationships[0].partyRelationshipId, changed: false}
    if (relationships.some(row => ms(row.fromDate) >= at))
        denied("DATE_INVALID", "The change must start after the buyer in effect")
    for (const row of relationships)
        call("update#mantle.party.PartyRelationship", {partyRelationshipId: row.partyRelationshipId, thruDate: iso(at)})
    if (!buyerPartyId) return {partyRelationshipId: null, changed: relationships.length > 0}
    if (!one("mantle.party.PartyRole", {partyId: buyerPartyId, roleTypeId: "Buyer"}))
        call("create#mantle.party.PartyRole", {partyId: buyerPartyId, roleTypeId: "Buyer"})
    const created = call("create#mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtSupplier",
        fromPartyId: buyerPartyId,
        fromRoleTypeId: "Buyer",
        toPartyId: supplierPartyId,
        toRoleTypeId: "Supplier",
        fromDate: iso(at)
    })
    return {partyRelationshipId: created.partyRelationshipId, changed: true}
}

// set#SupplierCategory: a supplier's category for the organization's buyers (SUPPLIER_PROFILE_EDIT), or none.
function setCategory(p) {
    const organizationPartyId = workflowLib.organization(p.organizationPartyId, "SUPPLIER_PROFILE_EDIT", false)
    buyingSupplier(p.supplierPartyId, organizationPartyId)
    if (!one("mantle.party.PartyRole", {partyId: p.supplierPartyId, roleTypeId: "Supplier"}))
        denied("SUPPLIER_UNAVAILABLE", "Choose an available supplier")
    find("mantle.party.Party", {partyId: p.supplierPartyId}).forUpdate(true).one()
    const inEffect = rows("mantle.party.PartyClassificationAppl", {partyId: p.supplierPartyId}).filter(
        row =>
            current(row, ms(ec.user.nowTimestamp)) &&
            one("mantle.party.PartyClassification", {partyClassificationId: row.partyClassificationId})
                ?.classificationTypeEnumId === "PcltSupplierCategory"
    )
    if (!blank(p.partyClassificationId)) {
        // the category already in effect alone is no change
        if (inEffect.length === 1 && inEffect[0].partyClassificationId === p.partyClassificationId) return {changed: false}
        classify(p.supplierPartyId, p.partyClassificationId)
        return {changed: true}
    }
    for (const row of inEffect)
        call("mantle.party.PartyServices.remove#PartyClassification", {
            partyId: p.supplierPartyId,
            partyClassificationId: row.partyClassificationId,
            partyClassificationApplId: row.partyClassificationApplId
        })
    return {changed: inEffect.length > 0}
}

// find#SupplierDuplicates (MR-Upgrade §6.14, from IronStone's Purchasing): the suppliers a new one may duplicate, by its
// organization name, its person's first and last name (each ignoring case), its external ID or its email, at most ten. The
// suppliers looked in are the Supplier-role parties owned by the user's organizations (the one given, else the active one,
// else all of the user's; every organization for a system administrator) or shared (_NA_), never hidden, an internal
// organization or another user's private contact. A search before a create, so it needs the create's authority.
const likeText = value => "%" + String(value).replace(/[\\%_]/g, character => "\\" + character) + "%"
function supplierOwners(organizationPartyId, permission = "SUPPLIER_PROFILE_EDIT") {
    if (!blank(organizationPartyId)) return [workflowLib.organization(organizationPartyId, permission, false)]
    if (!access.has(permission)) denied("PERMISSION_DENIED", permission + " authority is required")
    return facilityScope.requestScope().organizationPartyIds
}
function supplierFind(owners, roleTypeIds = ["Supplier"]) {
    const factory = ec.entity.conditionFactory
    let query = find("mantle.party.PartyDetailAndRole")
        .condition("roleTypeId", "in", roleTypeIds)
        .condition(
            factory.makeCondition(
                [factory.makeCondition("disabled", "is-null", null), factory.makeCondition("disabled", "equals", "N")],
                "or"
            )
        )
        .condition(
            factory.makeCondition(
                [
                    factory.makeCondition("privateOwnerUserId", "is-null", null),
                    factory.makeCondition("privateOwnerUserId", "equals", ec.user.userId || "_NA_")
                ],
                "or"
            )
        )
    if (owners) query = query.condition("ownerPartyId", "in", ["_NA_"].concat(owners))
    return query
}
function partyName(partyId) {
    const organization = one("mantle.party.Organization", {partyId})
    if (organization?.organizationName) return organization.organizationName
    const person = one("mantle.party.Person", {partyId})
    return (person ? [person.firstName, person.lastName].filter(Boolean).join(" ") : "") || partyId
}
// the party's primary email, else its first
function emailOf(partyId) {
    const at = ms(ec.user.nowTimestamp)
    const mechs = rows("mantle.party.contact.PartyContactMech", {partyId})
        .filter(row => current(row, at))
        .sort((a, b) => (b.contactMechPurposeId === "EmailPrimary") - (a.contactMechPurposeId === "EmailPrimary"))
    for (const row of mechs) {
        const mech = one("mantle.party.contact.ContactMech", {contactMechId: row.contactMechId})
        if (mech?.contactMechTypeEnumId === "CmtEmailAddress") return mech.infoString || ""
    }
    return ""
}
// The parties a new one may duplicate: suppliers (find#SupplierDuplicates, SUPPLIER_PROFILE_EDIT), or with customers set
// customers and sales accounts (find#CustomerDuplicates, SALES_ACCOUNT_EDIT), by the same matches and scope.
function duplicates(p) {
    const roleTypeIds = p.customers ? ["Customer", "Account"] : ["Supplier"]
    const owners = supplierOwners(p.organizationPartyId, p.customers ? "SALES_ACCOUNT_EDIT" : "SUPPLIER_PROFILE_EDIT")
    const supplierFindOf = owners => supplierFind(owners, roleTypeIds)
    const factory = ec.entity.conditionFactory
    const internal = partyId => !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    const conditions = []
    const name = String(p.organizationName || "").trim()
    if (name) conditions.push(factory.makeCondition("organizationName", "like", likeText(name)).ignoreCase())
    if (!blank(p.firstName) && !blank(p.lastName))
        conditions.push(
            factory.makeCondition(
                [
                    factory.makeCondition("firstName", "like", likeText(String(p.firstName).trim())).ignoreCase(),
                    factory.makeCondition("lastName", "like", likeText(String(p.lastName).trim())).ignoreCase()
                ],
                "and"
            )
        )
    if (!blank(p.externalId)) conditions.push(factory.makeCondition("externalId", "equals", String(p.externalId).trim()))
    const found = new Set()
    if (conditions.length)
        for (const row of supplierFindOf(owners)
            .condition(factory.makeCondition(conditions, "or"))
            .selectField("partyId")
            .distinct(true)
            .limit(20)
            .list())
            if (found.size < 10 && !internal(row.partyId)) found.add(row.partyId)
    if (!blank(p.emailAddress) && found.size < 10) {
        const mechIds = Array.from(
            find("mantle.party.contact.ContactMech", {contactMechTypeEnumId: "CmtEmailAddress"})
                .condition(factory.makeCondition("infoString", "equals", String(p.emailAddress).trim()).ignoreCase())
                .limit(20)
                .list()
        ).map(row => row.contactMechId)
        const partyIds = mechIds.length
            ? Array.from(
                  new Set(
                      Array.from(
                          find("mantle.party.contact.PartyContactMech").condition("contactMechId", "in", mechIds).list()
                      ).map(row => row.partyId)
                  )
              )
            : []
        if (partyIds.length)
            for (const row of supplierFindOf(owners)
                .condition("partyId", "in", partyIds)
                .selectField("partyId")
                .distinct(true)
                .list())
                if (found.size < 10 && !internal(row.partyId)) found.add(row.partyId)
    }
    return {
        duplicateRows: Array.from(found).map(partyId => ({
            partyId,
            pseudoId: one("mantle.party.Party", {partyId})?.pseudoId || partyId,
            supplierName: partyName(partyId),
            emailText: emailOf(partyId)
        }))
    }
}

const operations = {store, create, storeBuyer, setCategory, duplicates}
;({
    // a purchase approval decision's status change (PurchaseApprovals.js decideSupplier, which checked PURCHASE_APPROVE)
    storeDecision: p => store(p, true),
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown supplier operation " + op)
        return operations[op](parameters)
    }
})
