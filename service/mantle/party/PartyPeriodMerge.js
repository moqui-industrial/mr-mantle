// The party-keyed rows that merge#Parties moves to the surviving party, each entity a line of one table. The preview
// (PartyMerge.js rules) runs check. The merge runs fold, while the merged party is still writable, and then move. A row keeps its
// id and dates: the past both parties share stands, a current or scheduled period both hold is kept once, and any other overlap
// refuses the merge (PeriodGuard.mergePeriods). Each entity's guard lets the party change only while the merge runs.
// Classifications, request roles, contacts, contact books and Marketing's rows have rules of their own (Classifications.js,
// RequestPartyPeriods.js, PartyContactMerge.js, BookMemberships.js, MarketingPartyMerge.js).
const {find, ms, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const script = path => ec.resource.script("component://mr-mantle/service/mantle/" + path)
const periods = script("PeriodGuard.js")
const PRICE_LIST_PARTY = "mantle.product.ProductPriceListParty"

// Whether the kept period says all the folded one does: each field empty on the folded one, or the same on both.
const covers = fields => (kept, theirs) => fields.every(name => (theirs[name] ?? "") === "" || theirs[name] === kept[name])
// Whether both say the same, an indicator not set being N.
const equal = (fields, indicators) => (kept, theirs) =>
    fields.every(name => (theirs[name] || null) === (kept[name] || null)) &&
    indicators.every(name => (theirs[name] || "N") === (kept[name] || "N"))

// - scope: the fields that, with the party, a party holds one period of at a time (the guard's business match)
// - same: whether two overlapping periods hold the same thing, so one is kept; any two of a scope do when not given
// - refusal: the code and text of an overlap that is neither past nor the same
// - authority: for a live row, the check of the service that gives a person that authority, which a user who merges meets too.
//   The surviving party gains it from the merged party's rows, and the merged party's account gains it from the survivor's. It
//   throws the refusal
// - move: how a row gets its party, where its guard needs more than the running merge
const MERGED = [
    {
        entity: "mantle.product.ProductParty",
        scope: ["productId", "roleTypeId"],
        same: covers(["otherPartyItemId", "otherPartyItemName"]),
        refusal: ["DATED_OVERLAP", "Resolve conflicting roles on the same product before merging"]
    },
    {
        entity: "mantle.product.store.ProductStoreParty",
        scope: ["productStoreId", "roleTypeId"],
        refusal: ["DATED_OVERLAP", "Resolve conflicting roles in the same store before merging"],
        authority: ({roleTypeId, productStoreId}) =>
            roleTypeId === "StoreStaff" && script("product/StoreAdmin.js").staffedStore(productStoreId)
    },
    {
        entity: "mantle.product.store.ProductStoreGroupParty",
        scope: ["productStoreGroupId", "roleTypeId"],
        refusal: ["DATED_OVERLAP", "Resolve conflicting roles in the same store group before merging"],
        authority: ({roleTypeId, productStoreGroupId}) =>
            roleTypeId === "StoreStaff" && script("product/StoreAdmin.js").staffedGroup(productStoreGroupId)
    },
    {
        entity: "mantle.request.requirement.RequirementParty",
        scope: ["requirementId", "roleTypeId"],
        refusal: ["DATED_OVERLAP", "Resolve conflicting roles on the same requirement before merging"]
    },
    {
        entity: "mantle.product.asset.AssetPartyAssignment",
        scope: ["assetId", "roleTypeId"],
        refusal: ["DATED_OVERLAP", "Resolve conflicting assignments of the same asset before merging"],
        authority: bookingApprover
    },
    {
        // a period with no role counts in every role
        entity: "mantle.product.asset.AssetPoolParty",
        scope: ["assetPoolId"],
        same: (kept, theirs) => !kept.roleTypeId || kept.roleTypeId === theirs.roleTypeId,
        refusal: ["DATED_OVERLAP", "Resolve conflicting memberships of the same asset pool before merging"]
    },
    {
        entity: "mantle.humanres.position.EmplPositionParty",
        scope: ["emplPositionId", "roleTypeId"],
        refusal: ["DATED_OVERLAP", "Resolve conflicting roles on the same position before merging"],
        authority: ({roleTypeId, emplPositionId}) =>
            roleTypeId === "Employee" && script("humanres/Positions.js").editedPosition(emplPositionId)
    },
    {
        entity: "mantle.humanres.position.EmplPositionClassParty",
        scope: ["emplPositionClassId"],
        refusal: ["DATED_OVERLAP", "Resolve conflicting periods in the same position class before merging"]
    },
    {
        entity: "mantle.order.return.ReturnParty",
        scope: ["returnId", "roleTypeId"],
        refusal: ["DATED_OVERLAP", "Resolve conflicting roles on the same return before merging"]
    },
    {
        // a tax id or an exemption decides what is charged and reported, so a difference is a person's to settle
        entity: "mantle.other.tax.TaxAuthorityParty",
        scope: ["taxAuthorityId"],
        same: equal(["partyTaxId"], ["isExempt", "isNexus"]),
        refusal: ["DATED_OVERLAP", "Resolve the two parties' registrations with the same tax authority before merging"]
    },
    {
        entity: "mantle.facility.FacilityParty",
        scope: ["facilityId", "roleTypeId"],
        refusal: ["FACILITY_PERIOD_OVERLAP", "Resolve conflicting facility roles before merging"],
        authority: bookingApprover
    },
    {
        entity: "mantle.sales.opportunity.SalesOpportunityParty",
        scope: ["salesOpportunityId", "roleTypeId"],
        refusal: ["DEAL_PERIOD_OVERLAP", "Resolve overlapping roles on the same deal before merging"]
    },
    {
        // an invitation's answer and a billed position differ between two people, not between two records of one
        entity: "mantle.work.effort.WorkEffortParty",
        scope: ["workEffortId", "roleTypeId"],
        same: equal(["statusId", "emplPositionClassId", "emplPositionId"], []),
        refusal: ["DATED_OVERLAP", "Resolve conflicting assignments on the same work before merging"],
        move: (row, partyId) => script("work/WorkPartyPeriods.js").transfer(row, partyId)
    }
]
function bookingApprover({roleTypeId, assetId, facilityId}) {
    if (roleTypeId !== "BookingApprover") return
    const policy = script("work/ResourcePolicy.js")
    policy.requireEditor(policy.resourceOf({assetId, facilityId}, false, true))
}

const rowsOf = (entity, partyIds) =>
    Array.from(find(entity).condition("partyId", "in", partyIds).useCache(false).orderBy("fromDate").list())
function mergeRows(line, rows, toPartyId, fromPartyId, write) {
    const scope = row => JSON.stringify(line.scope.map(name => row[name]))
    const refuse = () => denied(...line.refusal)
    return periods.mergePeriods(rows, toPartyId, fromPartyId, scope, line.same || (() => true), refuse, write)
}

// The preview: refuses what the merge could not move, and authority the user (not the system) may not give.
function check(toPartyId, fromPartyId, system) {
    const now = ms(ec.user.nowTimestamp)
    // merge#Parties moves the accounts too, so a login of the merged party gets what the surviving party may do
    const bringsLogin = find("moqui.security.UserAccount", {partyId: fromPartyId})
        .list()
        .some(row => row.disabled !== "Y")
    const live = row => (ms(row.thruDate) ?? Infinity) > Math.max(now, ms(row.fromDate) ?? -Infinity)
    for (const line of MERGED) {
        const rows = rowsOf(line.entity, [toPartyId, fromPartyId])
        mergeRows(line, rows, toPartyId, fromPartyId, false)
        if (!system && line.authority)
            for (const row of rows) if ((bringsLogin || row.partyId === fromPartyId) && live(row)) line.authority(row)
    }
}
// Ends the merged party's periods that the surviving party holds too.
function fold(toPartyId, fromPartyId) {
    for (const line of MERGED) mergeRows(line, rowsOf(line.entity, [toPartyId, fromPartyId]), toPartyId, fromPartyId, true)
}
// Moves the rows, in the running merge (PeriodGuard.beginMerge). Returns the count moved by entity.
function move(toPartyId, fromPartyId) {
    const counts = {}
    for (const {entity, scope, move: moveRow} of MERGED) {
        const rows = rowsOf(entity, [fromPartyId]).sort((a, b) => String(a[scope[0]]).localeCompare(String(b[scope[0]])))
        for (const row of rows) {
            if (moveRow) moveRow(row, toPartyId)
            else {
                row.set("partyId", toPartyId)
                row.update()
            }
        }
        counts[entity] = rows.length
    }
    counts[PRICE_LIST_PARTY] = movePriceLists(toPartyId, fromPartyId)
    return counts
}
// A price list's parties have the party in their key and one party a role, so a row is deleted and then made again for the
// surviving party. Two parties never hold one role of a list, so there is nothing to check.
function movePriceLists(toPartyId, fromPartyId) {
    const rows = Array.from(find(PRICE_LIST_PARTY, {partyId: fromPartyId}).useCache(false).orderBy("productPriceListId").list())
    for (const row of rows) {
        const moved = row.cloneValue()
        moved.set("partyId", toPartyId)
        row.delete()
        moved.create()
    }
    return rows.length
}

;({check, fold, move})
