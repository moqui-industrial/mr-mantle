// The relationships of two parties as a person makes and changes them (PartyServices create# and update#PartyRelationship):
// Marble's party, customer and related party screens call these, and BOSS Commons asks staff() and mayGive() before it relates
// contacts or ends or retitles a relationship of one.
//
// Some kinds say who belongs to an internal organization, and so what a person may read and do (get#PartyInternalOrgIds,
// Identity.js, the organization filters). Each is written by the service that owns the decision:
// - an agent, employee, member or representative of an internal organization (staff): IdentityServices
//   store#OrganizationMembership, with its permission (ADMIN_IDENTITY_MANAGE), the caller's organizations and its rules for a
//   person who has an account. One that touches a unit of an internal organization (a department, a team) or names the internal
//   organization as its from party is People's or no membership at all, and is refused (RELATIONSHIP_RESTRICTED);
// - an organization's parent (PrtOrgRollup): IdentityServices store#OrganizationParent, never changed here;
// - a household's trust in another (PrtTrustedHousehold): HouseholdServices add# and end#TrustedHousehold alone, which no permission
//   does here;
// - a reporting line and the membership of a service or sales team, and an account's manager (keptKinds): a holder of the
//   permission their own service asks.
// Any other relationship is between two parties the user may read (PartyNotes.js readable), neither a person who is only an
// applicant (SearchScope.js hitHidden).
//
// A change is decided by the stored row, never by the request: the kind and the two parties of a relationship are not changed
// (RELATIONSHIP_RESTRICTED), and a staff relationship is only ended here, its history kept.
//
// These are a person's rules. Services that write a relationship after a check of their own (a hire, an invitation, a sales
// account, a supplier's contact, a merge) and data loads write the row themselves. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {one, ms, call, denied, access} = lib
const {textOrNull: text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const partyNotes = ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js")

const RELATIONSHIP = "mantle.party.PartyRelationship"
const ROLLUP = "PrtOrgRollup"
const staffKinds = ["PrtAgent", "PrtEmployee", "PrtMember", "PrtRepresentative"]
// the kinds another service keeps, with the permissions that service asks (any one of them)
const keptKinds = {
    // People's change#Manager
    PrtManager: ["PEOPLE_HR_EDIT"],
    // Customer Service's save#ServiceTeamMember, by its policy editor
    PrtServiceTeam: ["SUPPORT_POLICY_EDIT"],
    // Sales' store#SalesTeam and its members, and set#AccountManager by a sales manager
    PrtSalesTeamOf: ["SALES_TEAM_MANAGE", "SALES_CONFIGURE"],
    PrtSalesTeamMember: ["SALES_TEAM_MANAGE", "SALES_CONFIGURE"],
    PrtAccountManager: ["SALES_TEAM_MANAGE", "SALES_CONFIGURE"],
    // chosen in a household's settings (TrustedHouseholds.js)
    PrtTrustedHousehold: []
}

// Whether a relationship of this kind between these parties says who belongs to an internal organization or how the internal
// organizations are structured: a staff kind or a rollup with an internal organization, or a unit of one, on either side.
function staff(relationshipTypeEnumId, fromPartyId, toPartyId) {
    if (relationshipTypeEnumId !== ROLLUP && !staffKinds.includes(relationshipTypeEnumId)) return false
    return [toPartyId, fromPartyId].some(partyId => !!partyId && partyNotes.internalAbove(partyId).length > 0)
}
// A party the user may name in a relationship, or PARTY_UNAVAILABLE.
function requireSeen(partyId) {
    const party = partyNotes.readable(partyId)
    const wasDisabled = ec.artifactExecution.disableAuthz()
    let hidden
    try {
        hidden = ec.resource
            .script("component://mr-mantle/service/mantle/search/SearchScope.js")
            .hitHidden("MantleParty", party, ec.user.userAccount?.partyId || null)
    } finally {
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
    }
    if (hidden) denied("PARTY_UNAVAILABLE", "Party " + partyId + " not found")
    return party
}
// Whether the user may make, change and end a relationship of this kind: one no other service keeps, or a kept one with a
// permission its service asks.
const mayGive = relationshipTypeEnumId =>
    !Object.hasOwn(keptKinds, relationshipTypeEnumId) || keptKinds[relationshipTypeEnumId].some(permission => access.has(permission))
// The kinds the user may not give, for a form that offers the others.
const withheldKinds = () => Object.keys(keptKinds).filter(kind => !mayGive(kind))
function requireKind(relationshipTypeEnumId, toPartyId) {
    if (!mayGive(relationshipTypeEnumId) && !keptKinds[relationshipTypeEnumId].length)
        denied("RELATIONSHIP_RESTRICTED", "A household's organizers choose whom it trusts, in its settings")
    if (!mayGive(relationshipTypeEnumId))
        denied("PERMISSION_DENIED", "This kind of relationship needs " + keptKinds[relationshipTypeEnumId].join(" or "))
    // one's own reporting line is another HR editor's, as in People
    if (relationshipTypeEnumId === "PrtManager")
        ec.resource.script("component://mr-mantle/service/mantle/humanres/People.js").refuseOwnManager(toPartyId)
}
// A service of IdentityServices as the caller, whose authorization says which organizations are theirs; its refusal is an error.
function identity(name, parameters, otherwise) {
    const out =
        ec.service
            .sync()
            .name("mantle.party.IdentityServices." + name)
            .parameters(parameters)
            .call() || {}
    if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
    if (out.applied === false) denied(out.reasonCode || "REFUSED", out.reason || otherwise)
    return {partyRelationshipId: out.partyRelationshipId ?? null}
}
const given = (p, names) => Object.fromEntries(names.filter(name => p[name] != null).map(name => [name, p[name]]))

function create(p) {
    const written = given(p, [
        "relationshipTypeEnumId",
        "fromPartyId",
        "fromRoleTypeId",
        "toPartyId",
        "toRoleTypeId",
        "relationshipName",
        "comments",
        "statusId",
        "fromDate",
        "thruDate"
    ])
    const plain = () => ({partyRelationshipId: call("create#" + RELATIONSHIP, written).partyRelationshipId})
    if (!lib.personCall()) return plain()
    const kind = text(p.relationshipTypeEnumId)
    const fromPartyId = text(p.fromPartyId)
    const toPartyId = text(p.toPartyId)
    if (!kind || one("moqui.basic.Enumeration", {enumId: kind})?.enumTypeId !== "PartyRelationshipType")
        denied("RELATIONSHIP_INVALID", "Choose the kind of relationship")
    if (kind === ROLLUP)
        return identity(
            "store#OrganizationParent",
            {organizationPartyId: fromPartyId, parentPartyId: toPartyId, fromDate: p.fromDate || null},
            "The organization's parent was not set"
        )
    requireSeen(fromPartyId)
    requireSeen(toPartyId)
    if (staff(kind, fromPartyId, toPartyId)) {
        if (!one("mantle.party.PartyRole", {partyId: toPartyId, roleTypeId: "OrgInternal"}))
            denied("RELATIONSHIP_RESTRICTED", "The people of an internal organization's unit are kept in People")
        return identity(
            "store#OrganizationMembership",
            {
                partyId: fromPartyId,
                organizationPartyId: toPartyId,
                relationshipTypeEnumId: kind,
                relationshipName: p.relationshipName ?? null,
                fromDate: p.fromDate || null,
                thruDate: p.thruDate || null
            },
            "The relationship with the organization was not made"
        )
    }
    requireKind(kind, toPartyId)
    return plain()
}

function update(p) {
    const partyRelationshipId = text(p.partyRelationshipId)
    const row = partyRelationshipId ? one(RELATIONSHIP, {partyRelationshipId}) : null
    if (!row) denied("RECORD_UNAVAILABLE", "Relationship " + (partyRelationshipId || "") + " is not available")
    const written = given(p, ["fromRoleTypeId", "toRoleTypeId", "relationshipName", "comments", "statusId", "fromDate", "thruDate"])
    if (lib.personCall()) {
        if (row.relationshipTypeEnumId === ROLLUP || text(p.relationshipTypeEnumId) === ROLLUP)
            denied("RELATIONSHIP_RESTRICTED", "An organization's parent is changed in Admin's organizations")
        for (const name of ["relationshipTypeEnumId", "fromPartyId", "toPartyId"])
            if (text(p[name]) && text(p[name]) !== row[name])
                denied("RELATIONSHIP_RESTRICTED", "A relationship keeps its kind and its parties: end it and make another")
        for (const partyId of [row.fromPartyId, row.toPartyId]) if (partyId) requireSeen(partyId)
        if (staff(row.relationshipTypeEnumId, row.fromPartyId, row.toPartyId)) {
            if (p.thruDate == null || p.thruDate === "")
                denied("RELATIONSHIP_RESTRICTED", "A relationship with an internal organization is changed in Admin, and only ended here")
            return identity(
                "store#OrganizationMembership",
                {
                    partyRelationshipId,
                    expectedRevision: text(p.expectedRevision) || String(ms(row.lastUpdatedStamp) ?? ""),
                    // an end the form dated as it was drawn is now
                    thruDate: ms(p.thruDate) > ms(ec.user.nowTimestamp) ? p.thruDate : null
                },
                "The relationship with the organization was not ended"
            )
        }
        requireKind(row.relationshipTypeEnumId, row.toPartyId)
    }
    call("update#" + RELATIONSHIP, {...written, partyRelationshipId})
    return {partyRelationshipId}
}

const entry = {create, update}
;({
    staff,
    mayGive,
    withheldKinds,
    execute: (op, parameters) => {
        if (!Object.hasOwn(entry, op)) throw new Error("Unknown party relationship operation " + op)
        return entry[op](parameters)
    }
})
