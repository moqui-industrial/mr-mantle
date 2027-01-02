// Whom a user reaches as people to message, call, mention or look up (mantle.party.PartyServices filter#VisibleParties;
// plans/archive/Security-Review-Medium.md SEC-BOS-98, SEC-BOS-99, SEC-BOS-100, the owner's decisions of 2026-11-19).
// visibleParties(partyIdList, includeDisabled): of the parties, those read with authorization on under the caller's own
// entity filters (not another user's personal contact, not disabled unless includeDisabled), and a person working for an
// internal organization (or a unit whose PrtOrgRollup root is one) only when one of those organizations is one the user may
// see or shares its top-level organization with one the user works for or their filter names, nor a person who is only an
// applicant but to who recruits them (withoutApplicants). A script, so a caller in a
// frame of its own (a shell provider run as its app) asks it under that frame's filters, with no service to authorize.
// CC0 plus patent grant.
function visibleParties(partyIdList, includeDisabled) {
    const cf = ec.entity.conditionFactory
    const ids = Array.from(
        new Set(
            Array.from(partyIdList || [])
                .map(id => String(id || ""))
                .filter(id => id)
        )
    )
    if (!ids.length) return []
    if (ec.artifactExecution.authzDisabled()) {
        const exists = new Set(
            Array.from(ec.entity.find("mantle.party.Party").condition("partyId", "in", ids).selectField("partyId").list()).map(
                row => row.partyId
            )
        )
        return ids.filter(id => exists.has(id))
    }
    if (!ec.user.userId) return []
    const visible = cf.makeCondition(
        [
            cf.makeCondition("privateOwnerUserId", "equals", null),
            cf.makeCondition("privateOwnerUserId", "equals", ec.user.userId)
        ],
        "or"
    )
    // with authorization on: the calling app's filters
    let find = ec.entity
        .find("mantle.party.PartyDetail")
        .condition("partyId", "in", ids)
        .condition(visible)
        .selectField("partyId")
    if (!includeDisabled) find = find.condition(cf.makeCondition("disabled", "not-equals", "Y", true))
    const seen = new Set(withoutApplicants(find.list()).map(row => row.partyId))
    if (!seen.size) return []
    // a user with no party and no filter organization belongs to no organization (a system or service account, a
    // framework-only user): no organization's staff is kept from them by employment, as no organization is kept from a
    // person with no party; what they read is still their filters' alone
    const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
    if (!ec.user.userAccount?.partyId && !Array.from(ec.user.context.filterOrgIds || []).length) {
        // but for who is in a household and works nowhere else
        const homes = households.ids()
        const employers = homes.length ? workplaces().employersOf(Array.from(seen)) : []
        const of = id => employers.filter(row => row.fromPartyId === id).map(row => row.toPartyId)
        return ids.filter(id => seen.has(id) && (!of(id).length || of(id).some(partyId => !homes.includes(partyId))))
    }
    // the organizations each works for, read with no authorization (a relationship is no record the user reads here), each
    // with its top-level organization (its PrtOrgRollup root): a party is staff when one of them, or its root, is internal
    // A household is reached in its own request alone, and there only its people and those who work for nobody are: in a
    // business's request it counts as an employer the user does not reach, so a child who is in a household alone is found by
    // no colleague of a parent, where one with no employer would be found by everybody.
    const orgsOf = {}
    const home = households.mode()
    const people = new Set(home ? households.peopleOf(home.householdPartyId, true) : [])
    const {employersOf, root, rootOf, internalOf} = workplaces()
    let userRoots = new Set()
    const me = ec.user.userAccount?.partyId || null
    const relationships = employersOf(Array.from(seen))
    const mine = me ? employersOf([me]).map(row => row.toPartyId) : []
    const targets = Array.from(new Set(relationships.map(row => row.toPartyId)))
    const candidates = Array.from(new Set(targets.concat(targets.map(root))))
    const internal = internalOf(candidates)
    for (const row of relationships)
        if (internal.has(row.toPartyId) || internal.has(root(row.toPartyId)))
            (orgsOf[row.fromPartyId] || (orgsOf[row.fromPartyId] = [])).push(row.toPartyId)
    // the user's own top-level organizations: of what they work for, departments too, and their filter's organizations.
    // Reaching staff only (the owner's decision, 2026-11-19): departments, their parent and siblings reach each other;
    // what the user reads is still their filters' alone.
    userRoots = new Set(mine.concat(Array.from(ec.user.context.filterOrgIds || [])).map(root))
    const organizations = Array.from(new Set(Object.values(orgsOf).flat()))
    // the organizations the user may see, under the same filters, or of one of the user's top-level organizations
    const seenOrganizations = new Set(
        organizations.length
            ? Array.from(
                  ec.entity
                      .find("mantle.party.PartyDetail")
                      .condition("partyId", "in", organizations)
                      .selectField("partyId")
                      .list()
              ).map(row => row.partyId)
            : []
    )
    const reached = org => !households.isHousehold(org) && (seenOrganizations.has(org) || userRoots.has(rootOf[org] ?? org))
    return ids.filter(id => seen.has(id) && (!orgsOf[id] || (home ? people.has(id) : orgsOf[id].some(reached))))
}

// The parties (ids or rows with a partyId), but at work for the people who are here by a household alone: with a place in one, and nothing that ties them
// to a business (HouseholdSignIn.js businessOf) nor a role, by which the directory has its customers, suppliers and contacts and which no household gives. A
// customer or a contact who has a household here is found as any other, and on a server with no household nobody is left out. In HOME its own rules say who is found (HouseholdContacts.js).
function withoutHouseholdPeople(parties) {
    const list = Array.from(parties || [])
    const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
    if (!list.length || !ec.user.userId || households.mode() || !households.ids().length) return list
    const idOf = row => String((typeof row === "string" ? row : row.partyId) || "")
    const {businessOf} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdSignIn.js")
    const {isAtHomeOnly} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdComms.js")
    const {rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
    const ids = unique(list.map(idOf).filter(id => id && id !== ec.user.userAccount?.partyId))
    const now = Number(ec.user.nowTimestamp)
    const placed = []
    for (let start = 0; start < ids.length; start += 1000)
        for (const row of rowsIn("mantle.party.HouseholdMember", "partyId", ids.slice(start, start + 1000)))
            if (!row.thruDate || Number(row.thruDate) > now) placed.push(row.partyId)
    const people = unique(placed)
    if (!people.length) return list
    const inDirectory = new Set(rowsIn("mantle.party.PartyRole", "partyId", people).map(row => row.partyId))
    const accounts = rowsIn("moqui.security.UserAccount", "partyId", people)
    const isAlone = partyId => {
        const own = accounts.filter(row => row.partyId === partyId).map(row => row.userId)
        return !inDirectory.has(partyId) && own.every(isAtHomeOnly) && ![null, ...own].some(userId => businessOf(partyId, userId))
    }
    const hidden = new Set(people.filter(isAlone))
    return list.filter(row => !hidden.has(idOf(row)))
}
// What a search at work names of what it found (ids or rows with a partyId): neither who is only an applicant nor who is here by a household alone. A
// search with a limit reads more than it shows, as this leaves some out.
const reached = parties => withoutHouseholdPeople(withoutApplicants(parties))

// Who works for which organization, read with no authorization (a relationship is no record the user reads here): employersOf
// the parties, the root of an organization (up its current PrtOrgRollup parents, child to parent, at most ten levels; those
// found so far in rootOf), and internalOf, those of organizations that are internal.
function workplaces() {
    const employersOf = partyIds =>
        Array.from(
            ec.entity
                .find("mantle.party.PartyRelationship")
                .condition("fromPartyId", "in", partyIds)
                .condition("relationshipTypeEnumId", "in", ["PrtAgent", "PrtEmployee", "PrtMember"])
                .conditionDate("fromDate", "thruDate", null)
                .selectField("fromPartyId")
                .selectField("toPartyId")
                .disableAuthz()
                .list()
        )
    const rootOf = {}
    const root = orgId => {
        if (orgId in rootOf) return rootOf[orgId]
        let at = orgId
        for (let depth = 0; depth < 10; depth++) {
            const parent = Array.from(
                ec.entity
                    .find("mantle.party.PartyRelationship")
                    .condition("fromPartyId", at)
                    .condition("relationshipTypeEnumId", "PrtOrgRollup")
                    .conditionDate("fromDate", "thruDate", null)
                    .selectField("toPartyId")
                    .disableAuthz()
                    .list()
            )[0]?.toPartyId
            if (!parent || parent === at) break
            at = parent
        }
        rootOf[orgId] = at
        return at
    }
    const internalOf = partyIds =>
        new Set(
            partyIds.length
                ? Array.from(
                      ec.entity
                          .find("mantle.party.PartyRole")
                          .condition("partyId", "in", partyIds)
                          .condition("roleTypeId", "OrgInternal")
                          .selectField("partyId")
                          .disableAuthz()
                          .list()
                  ).map(row => row.partyId)
                : []
        )
    return {employersOf, root, rootOf, internalOf}
}

// Of the users, those who work for the same internal organization as the current user: their employers have one top-level
// organization, and it or the employer is internal; in a household's request, those of the household, which counts in no
// business's. Nobody for a user with no party, or of customers' and suppliers' people.
function sameOrganization(userIdList) {
    const me = ec.user.userAccount?.partyId
    const ids = Array.from(new Set(Array.from(userIdList || []).map(String)))
    if (!me || !ids.length) return []
    const partyOf = {}
    for (const account of ec.entity
        .find("moqui.security.UserAccount")
        .condition("userId", "in", ids)
        .selectField("userId")
        .selectField("partyId")
        .disableAuthz()
        .list())
        if (account.partyId) partyOf[account.userId] = account.partyId
    const {employersOf, root, internalOf} = workplaces()
    const rows = employersOf(Array.from(new Set([me].concat(Object.values(partyOf)))))
    const employers = Array.from(new Set(rows.map(row => row.toPartyId)))
    const internal = internalOf(Array.from(new Set(employers.concat(employers.map(root)))))
    const known = new Set(ec.resource.script("component://mr-mantle/service/mantle/party/Households.js").inMode(employers))
    const rootsOf = partyId =>
        rows
            .filter(
                row =>
                    row.fromPartyId === partyId &&
                    known.has(row.toPartyId) &&
                    (internal.has(row.toPartyId) || internal.has(root(row.toPartyId)))
            )
            .map(row => root(row.toPartyId))
    const mine = new Set(rootsOf(me))
    return ids.filter(id => partyOf[id] && rootsOf(partyOf[id]).some(org => mine.has(org)))
}

// The parties (ids, rows with a partyId or documents of the search index) but for the people who are only applicants and whom
// the user may not find: a person known to the instance by a job application alone (no relationship, no account and no other
// role) is found by its recruiters and panel (Recruiting.js hiddenApplicants). Every find, look-up and read of the party
// directory by a user asks it; work with no user is the system's.
function withoutApplicants(parties) {
    const list = Array.from(parties || [])
    if (!list.length || !ec.user.userId) return list
    const idOf = row => String((typeof row === "string" ? row : row.partyId || String(row._id || "").split("::")[0]) || "")
    const recruiting = ec.resource.script("component://mr-mantle/service/mantle/humanres/Recruiting.js")
    const ids = list.map(idOf)
    const hidden = new Set()
    // a find with no page limit may give thousands, more than one condition takes
    for (let start = 0; start < ids.length; start += 1000)
        for (const partyId of recruiting.hiddenApplicants(ids.slice(start, start + 1000))) hidden.add(partyId)
    return hidden.size ? list.filter(row => !hidden.has(idOf(row))) : list
}

// Whether the user may name the party for work between the parties given (an agreement's signer, the owner of a supplier's risk):
// one of them, or a party with a current relationship to one of them (its people, its contacts); never another user's personal
// contact.
function takesPart(partyId, partyIds) {
    const {partyVisible, find} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
    const ids = partyIds.filter(Boolean)
    if (!partyVisible(partyId)) return false
    return (
        ids.includes(partyId) ||
        find("mantle.party.PartyRelationship", {fromPartyId: partyId})
            .condition("toPartyId", "in", ids)
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .count() > 0
    )
}

// The condition of a find of parties (by its partyId) that holds for everybody whom withoutApplicants, or with households reached, may
// leave out of it, so that the count of a find of many pages is checked for them alone; null when nobody is.
function mayBeLeftOut(households = false) {
    if (!ec.user.userId) return null
    const cf = ec.entity.conditionFactory
    const applicants = cf.makeConditionExists("mantle.humanres.employment.EmploymentApplication", {partyId: "applyingPartyId"})
    const {mode, ids} = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
    if (!households || mode() || !ids().length) return applicants
    return cf.makeCondition([applicants, cf.makeConditionExists("mantle.party.HouseholdMember", {partyId: "partyId"})], "or")
}

;({visibleParties, reached, mayBeLeftOut, withoutHouseholdPeople, sameOrganization, withoutApplicants, takesPart})
