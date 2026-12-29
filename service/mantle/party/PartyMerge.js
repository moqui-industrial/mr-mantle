// The guards of a party merge (mantle.party.DuplicateServices merge#Parties and check#PartyMerge; IronStone design-drawers-commons
// §6, design-sales §4 MergeAccounts, crosscut X15; impl-sales P3, §4 F45): inside Mantle, so every path to a merge meets them.
//
// Who may merge (admits):
// - a caller that disabled authorization or runs as the system (a job, Shop's claim of a verified account's guest purchases,
//   ShopCustomer.js): its own code decided, as before P3;
// - a contact administrator (CONTACT_ADMIN, which Mantle grants ADMIN), as Commons' merge has asked since it was built;
// - the owner of a personal contact merging it into a directory party or into another of their own (link#PersonalContactToDirectory),
//   while it is no more than that (personalOnly): no user account, no role but a contact's, a customer's or a supplier's, no
//   relationship but as a contact, no orders, invoices, payments, opportunities or agreements;
// - for an account of their organization, a Sales manager or administrator: SALES_ACCOUNT_EDIT with SALES_TEAM_MANAGE or
//   SALES_CONFIGURE, both parties a Sales account or a contact of one in their sales scope, owned by the same organization of it
//   (SalesAccess.js mergesFor; the user's call, impl-sales §4). No new permission;
// - in a household's request who may change both contacts, two of one's own or two that it shares (HouseholdContacts.js), and nobody
//   else: one's own has notes and messages that are nobody else's, and is shared by a copy without them (share there);
// - HR of every employer that the merged person has or had, and payroll of every employer that pays the merged party what it holds back
//   from pay (humanres/PeopleMerge.js admits), of two parties they may read. For anyone but the system such a merge is theirs alone,
//   however else one is admitted (requireRights, PEOPLE_RIGHTS). A mere contact is merged into an employee by a contact
//   administrator; where their records do not go together, only HR reads why.
// A merge moves the accounts of the merged party to the kept one, and what a party holds (its organizations, projects, approvals,
// pay) is what its accounts may do. So for anyone but the system (accounts):
// - the user's own party is never one of the two (OWN_PARTY);
// - where either party has a user account, the user is an account administrator (ADMIN_IDENTITY_MANAGE, ACCOUNT_MERGE), no account
//   holds what the user does not (heldBeyond: IDENTITY_PRIVILEGED), and no account gains an organization the user does not
//   administer (IDENTITY_ORGANIZATION): one it works for, or was employed by, as its records there are the account's to read.
// What any merge must be (rules):
// - two parties, both found (another user's personal contact is not found), the merged one not an internal organization nor a
//   department (INTERNAL_PARTY, DEPARTMENT_PARTY);
// - of one kind, a person with a person and an organization with an organization;
// - of one owner organization: two parties owned by different organizations (Party.ownerPartyId, neither _NA_) are refused;
// - the merged party's opportunities and agreements of the owner organization only (a cross-organization dependency is refused,
//   never moved), and for a Sales merger its orders with the organizations of their scope only;
// - the records of the two as employees can be one person's (humanres/PeopleMerge.js, which also moves them): no two employments
//   with one employer from now on, payslips of one period for employments at one time, rates that differ at one time, tax details or
//   tax numbers that differ, bank accounts for pay of both, or weeks of time of which one is closed; no pay run being approved or
//   paid; neither manages, reviews or decides for the other, or approved what is not finished of the other; no rule of approval of
//   each for one step; and not both in one training session (EMPLOYMENT_OVERLAP, PAYSLIP_PERIOD, RATE_CONFLICT, TAX_DETAILS_CONFLICT,
//   PAY_ACCOUNT_CONFLICT, TIMESHEET_CONFLICT, PAY_RUN_OPEN, PEOPLE_LINE_CONFLICT, APPROVAL_RULE_CONFLICT, TRAINING_CONFLICT). A payee
//   of what is held back from pay is not merged into the employer itself (PAYEE_INVALID);
// - the two have no place in one household (HOUSEHOLD_PLACE_CONFLICT, told to an instance administrator alone; party/Household.js, which also
//   moves the merged one's places in households);
// - no approved payment run pays the merged party (account/PaymentRuns.js mergePayee: PAYMENT_RUN_OPEN);
// - no active automation enrollment, live event registration of an occurrence not ended or recipient waiting in a send of the
//   merged party (impl-marketing P19, F82: ENROLLMENT_ACTIVE, ENROLLMENT_CONFLICT, REGISTRATION_ACTIVE, RECIPIENT_PENDING;
//   mantle/marketing/MarketingPartyMerge.js, which also moves Marketing's rows after merge#Parties' own moves). A system merge
//   with claimRegistration (a verified account's claim of the person a public reservation made, EventRegistrationClaims.js)
//   moves live registrations instead of refusing them; any other caller's claimRegistration is ignored.
// Refusals carry reason codes (EntityLib.js denied). merge#Parties moves what it may (ExternalAccessContact, agreements and their
// parties, an opportunity's account and parties) after these checks.
// Who may decide that two parties are not duplicates, or undo it (mark# and unmark#PartyNotDuplicate), is guardNotDuplicate's, below.
// hemp: mr-mantle:process/MergeParties
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {one, denied} = lib
const households = () => ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const access = lib.access
const salesAccess = () => ec.resource.script("component://mr-mantle/service/mantle/sales/SalesAccess.js")
const peopleMerge = () => ec.resource.script("component://mr-mantle/service/mantle/humanres/PeopleMerge.js")
const marketingMerge = () => ec.resource.script("component://mr-mantle/service/mantle/marketing/MarketingPartyMerge.js")

const sharedOwner = "_NA_"
const ownerOf = party => party.ownerPartyId || sharedOwner

// The two parties as the caller may see them: another user's personal contact is not found, nor, but by the system and an instance
// administrator, a person whom a household owns that the request is not in.
function partiesOf(toPartyId, fromPartyId) {
    const everything = !ec.user.userId || ec.artifactExecution.authzDisabled() || access.systemAdmin()
    const read = partyId => {
        const party = partyId ? one("mantle.party.Party", {partyId}) : null
        const hidden = party?.privateOwnerUserId
            ? party.privateOwnerUserId !== ec.user.userId
            : !everything && households().foreign(party?.ownerPartyId)
        if (!party || hidden)
            denied("RECORD_UNAVAILABLE", "Party " + (partyId || "") + " is not available")
        return party
    }
    if (!toPartyId || toPartyId === fromPartyId) denied("SAME_PARTY", "Choose two different parties")
    return {to: read(toPartyId), from: read(fromPartyId)}
}
// A Sales account or a contact of one in the scope.
function salesParty(userScope, partyId) {
    const sales = salesAccess()
    return !!sales.accountOf(userScope, partyId) || sales.contactAccounts(userScope, partyId).length > 0
}
// How the caller is admitted, or PERMISSION_DENIED.
function admits(to, from, options = {}) {
    if (!ec.user.userId || (!options.asUser && ec.artifactExecution.authzDisabled())) return {by: "system"}
    const userId = ec.user.userId
    // in a household's request two of one's own contacts or two that it shares, by who may change them, and nobody of the household
    const home = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdContacts.js")
    if (home.isHome()) {
        const kinds = home.kindsOf([to, from])
        const labels = households().HOME_RELATIONSHIPS
        const may = ({partyId}) => home.mayChange(kinds.get(partyId)) && personalOnly(partyId, labels)
        const [kept, gone] = [to, from].map(({partyId}) => kinds.get(partyId))
        if (kept !== gone && [kept, gone].every(kind => ["mine", "household"].includes(kind)))
            denied(
                "HOUSEHOLD_CONTACT_KINDS",
                "What you wrote about your own contact stays yours: share a copy of it with the household instead"
            )
        if (may(to) && may(from)) return {by: "owner"}
        denied("PERMISSION_DENIED", "You may not merge these contacts")
    }
    if (access.has("CONTACT_ADMIN")) return {by: "contactAdmin"}
    if (
        from.privateOwnerUserId === userId &&
        personalOnly(from.partyId) &&
        (!to.privateOwnerUserId || (to.privateOwnerUserId === userId && personalOnly(to.partyId)))
    )
        return {by: "owner"}
    const owner = ownerOf(to) === ownerOf(from) && ownerOf(to) !== sharedOwner ? ownerOf(to) : null
    if (owner) {
        const userScope = salesAccess().scope()
        if (salesAccess().mergesFor(userScope, owner) && salesParty(userScope, to.partyId) && salesParty(userScope, from.partyId))
            return {by: "sales", userScope}
    }
    // HR and payroll, two parties that they may read (PartyReach.js: no applicant of another's, say)
    const {visibleParties} = ec.resource.script("component://mr-mantle/service/mantle/party/PartyReach.js")
    if (
        !to.privateOwnerUserId &&
        !from.privateOwnerUserId &&
        peopleMerge().admits(to.partyId, from.partyId) &&
        visibleParties([to.partyId, from.partyId], true).length === 2
    )
        return {by: "people"}
    denied("PERMISSION_DENIED", "You may not merge these parties")
}
// Whether a personal contact is no more than one: nothing of its own that a merge would carry to another party.
function personalOnly(partyId, relationships = ["PrtContact"]) {
    const contactRoles = ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js").newPartyRoles
    const others = side =>
        distinctOf("mantle.party.PartyRelationship", {[side]: partyId}, "relationshipTypeEnumId").some(type => !relationships.includes(type))
    return (
        !accountsOf(partyId).length &&
        distinctOf("mantle.party.PartyRole", {partyId}, "roleTypeId").every(role => contactRoles.includes(role)) &&
        !others("fromPartyId") &&
        !others("toPartyId") &&
        !counterparties(partyId).length &&
        !dependencyOrganizations(partyId).length
    )
}
const accountsOf = partyId => Array.from(unfiltered("moqui.security.UserAccount", {partyId}).list())
// The internal organizations a party works for, itself or in a unit of one, now or from a later date.
function membershipsOf(partyId) {
    const now = lib.ms(ec.user.nowTimestamp)
    const rows = Array.from(
        unfiltered("mantle.party.PartyRelationship", {
            fromPartyId: partyId,
            relationshipTypeEnumId: ["PrtAgent", "PrtEmployee", "PrtMember", "PrtRepresentative"]
        }).list()
    ).filter(row => row.thruDate == null || lib.ms(row.thruDate) > now)
    const {internalAbove} = ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js")
    return Array.from(new Set(rows.flatMap(row => internalAbove(row.toPartyId))))
}
// The internal organizations whose records an account of the party reads as its own: where it works, and every employer it had, as
// what somebody was paid stays theirs to read.
function recordsOf(partyId) {
    const employerIds = distinctOf(
        "mantle.party.PartyRelationship",
        {fromPartyId: partyId, relationshipTypeEnumId: "PrtEmployee"},
        "toPartyId"
    )
    const {internalAbove} = ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js")
    return Array.from(new Set(membershipsOf(partyId).concat(employerIds.flatMap(id => internalAbove(id)))))
}
// What a merge by anyone but the system asks for the accounts it moves or adds to (see the head of this file).
function accounts(to, from) {
    const own = ec.user.userAccount?.partyId
    if (own && (own === to.partyId || own === from.partyId)) denied("OWN_PARTY", "Your own party is merged by another administrator")
    const toAccounts = accountsOf(to.partyId)
    const fromAccounts = accountsOf(from.partyId)
    if (!toAccounts.length && !fromAccounts.length) return
    if (!access.has("ADMIN_IDENTITY_MANAGE"))
        denied(
            "ACCOUNT_MERGE",
            "Party " + (toAccounts.length ? to : from).partyId + " has a user account: merging it needs ADMIN_IDENTITY_MANAGE"
        )
    for (const account of toAccounts.concat(fromAccounts)) {
        const held = ec.user.heldBeyond(account.userId)
        if (held) denied("IDENTITY_PRIVILEGED", held + ": its party is not yours to merge")
    }
    const toOrganizations = membershipsOf(to.partyId)
    const fromOrganizations = membershipsOf(from.partyId)
    const gained = (fromAccounts.length ? recordsOf(to.partyId).filter(id => !fromOrganizations.includes(id)) : []).concat(
        toAccounts.length ? recordsOf(from.partyId).filter(id => !toOrganizations.includes(id)) : []
    )
    if (!gained.length || access.systemAdmin()) return
    const administered = ec.resource.script("component://mr-mantle/service/mantle/party/Identity.js").scope().organizationIds
    if (gained.some(id => !administered.includes(id)))
        denied("IDENTITY_ORGANIZATION", "The merge would give a user account an organization you do not administer")
}
// Whether two parties could be one at all: of one kind and one owner organization.
function comparable(to, from) {
    if (isInternal(from.partyId))
        denied("INTERNAL_PARTY", "Party " + from.partyId + " is an internal organization and is not merged")
    if (to.partyTypeEnumId !== from.partyTypeEnumId) denied("PARTY_KIND_MISMATCH", "A person and an organization are not merged")
    const toOwner = ownerOf(to)
    const fromOwner = ownerOf(from)
    if (toOwner !== sharedOwner && fromOwner !== sharedOwner && toOwner !== fromOwner)
        denied("ORGANIZATION_MISMATCH", "Parties of two organizations are not merged")
}
// The rules every merge meets, then for a Sales merger the documents it moves.
function rules(to, from, admitted, options = {}) {
    comparable(to, from)
    // A department's people, positions, rules and history name it in fields that no merge moves. In rules and not in comparable, so
    // that two departments can be marked as not duplicates.
    if (unfiltered("mantle.party.PartyRole", {partyId: from.partyId, roleTypeId: "OrgDepartment"}).one())
        denied(
            "DEPARTMENT_PARTY",
            "Party " + from.partyId + " is a department and is not merged. Close it in Organization, which moves its people"
        )
    if (admitted.by !== "system") accounts(to, from)
    household().checkMerge(to.partyId, from.partyId, admitted.by === "system" || access.systemAdmin())
    const toOwner = ownerOf(to)
    const fromOwner = ownerOf(from)
    const organizationPartyId = toOwner !== sharedOwner ? toOwner : fromOwner !== sharedOwner ? fromOwner : null
    if (organizationPartyId) {
        const other = dependencyOrganizations(from.partyId).find(partyId => partyId !== organizationPartyId)
        if (other)
            denied(
                "DEPENDENCY_OTHER_ORGANIZATION",
                "Party " + from.partyId + " has opportunities or agreements of another organization and is not merged"
            )
    }
    // An owning organization has history of its own. Moving roles cannot transfer those records.
    for (const entity of ["mantle.request.Request", "mantle.request.requirement.Requirement", "mantle.work.effort.WorkEffort"])
        if (lib.find(entity, {organizationPartyId: from.partyId}).limit(1).list().length)
            denied("DEPENDENCY_ORGANIZATION", "A party owning requests, requirements or work cannot be merged")
    ec.resource.script("component://mr-mantle/service/mantle/party/Classifications.js").checkMerge(to.partyId, from.partyId)
    ec.resource.script("component://mr-mantle/service/mantle/party/PartyPoints.js").checkMerge(to, from)
    if (!options.skipContactMechs)
        ec.resource.script("component://mr-mantle/service/mantle/party/PartyContactMerge.js").merge(to.partyId, from.partyId)
    ec.resource.script("component://mr-mantle/service/mantle/party/BookMemberships.js").merge(to.partyId, from.partyId)
    ec.resource.script("component://mr-mantle/service/mantle/request/RequestPartyPeriods.js").checkMerge(to.partyId, from.partyId)
    ec.resource.script("component://mr-mantle/service/mantle/party/PartyPeriodMerge.js")
        .check(to.partyId, from.partyId, admitted.by === "system")
    if (admitted.by !== "system") peopleMerge().requireRights(from.partyId)
    peopleMerge().check(to.partyId, from.partyId, admitted.by === "system")
    ec.resource.script("component://mr-mantle/service/mantle/account/PaymentRuns.js").mergePayee(to.partyId, from.partyId)
    // Marketing P19 (impl-marketing F82; design-marketing §10): an active enrollment, a live registration of an occurrence not ended
    // and a recipient still waiting in a send refuse the merge, naming the record (MarketingPartyMerge.js)
    marketingMerge().refusals(from.partyId, to.partyId, {
        liveRegistrations: !!options.claimRegistration && admitted.by === "system"
    })
    if (admitted.by === "sales") {
        // the merged party's orders, returns, invoices and payments with an internal organization outside the Sales merger's scope
        // (read without the caller's filters, as merge#Parties moves them)
        const sales = salesAccess()
        const others = counterparties(from.partyId).filter(
            partyId => isInternal(partyId) && !sales.covers(admitted.userScope, partyId)
        )
        if (others.length)
            denied(
                "DEPENDENCY_UNAVAILABLE",
                "Party " + from.partyId + " has orders, returns, invoices or payments you may not see and is not merged"
            )
    }
}
// Reads without the caller's entity filters (impl-sales P3 review): the guard sees every row merge#Parties will move, which it moves
// unfiltered too, so a row of an organization the caller's root filters out is neither missed by the guard nor left behind.
function unfiltered(entityName, conditions) {
    let query = ec.entity.find(entityName).disableAuthz()
    for (const [field, value] of Object.entries(conditions))
        query = Array.isArray(value) ? query.condition(field, "in", value) : query.condition(field, value)
    return query
}
const distinctOf = (entityName, conditions, field) =>
    Array.from(unfiltered(entityName, conditions).selectField(field).distinct(true).list())
        .map(row => row[field])
        .filter(Boolean)
function isInternal(partyId) {
    return !!unfiltered("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"}).one()
}
// The other parties of the party's orders, returns, invoices and payments.
function counterparties(partyId) {
    const ids = new Set()
    for (const [entityName, mine, other] of [
        ["mantle.order.OrderPart", "customerPartyId", "vendorPartyId"],
        ["mantle.order.OrderPart", "vendorPartyId", "customerPartyId"],
        ["mantle.order.return.ReturnHeader", "customerPartyId", "vendorPartyId"],
        ["mantle.order.return.ReturnHeader", "vendorPartyId", "customerPartyId"],
        ["mantle.account.invoice.Invoice", "toPartyId", "fromPartyId"],
        ["mantle.account.invoice.Invoice", "fromPartyId", "toPartyId"],
        ["mantle.account.payment.Payment", "toPartyId", "fromPartyId"],
        ["mantle.account.payment.Payment", "fromPartyId", "toPartyId"]
    ])
        for (const id of distinctOf(entityName, {[mine]: partyId}, other)) if (id !== partyId) ids.add(id)
    return Array.from(ids)
}
// The organizations of the party's opportunities (as the account or a party of one) and agreements (as the other party or a party).
function dependencyOrganizations(partyId) {
    const ids = new Set(distinctOf("mantle.sales.opportunity.SalesOpportunity", {accountPartyId: partyId}, "organizationPartyId"))
    const opportunityIds = distinctOf("mantle.sales.opportunity.SalesOpportunityParty", {partyId}, "salesOpportunityId")
    if (opportunityIds.length)
        for (const id of distinctOf(
            "mantle.sales.opportunity.SalesOpportunity",
            {salesOpportunityId: opportunityIds},
            "organizationPartyId"
        ))
            ids.add(id)
    for (const id of distinctOf("mantle.party.agreement.Agreement", {otherPartyId: partyId}, "organizationPartyId")) ids.add(id)
    const agreementIds = distinctOf("mantle.party.agreement.AgreementParty", {partyId}, "agreementId")
    if (agreementIds.length)
        for (const id of distinctOf("mantle.party.agreement.Agreement", {agreementId: agreementIds}, "organizationPartyId"))
            ids.add(id)
    return Array.from(ids)
}

// Whether one of the parties has a bank account it is paid to. A merge with one changes where a party is paid: the account is then
// the kept party's, for the bills of both. A person confirms who they are for it, as for any change of bank details (mr-moqui
// docs/security/Recent-Auth.md, "Money"). A user's own personal contact has no bills (personalOnly), so there only its own account
// counts.
const paidByBank = partyIds =>
    unfiltered("mantle.account.method.PaymentMethod", {ownerPartyId: partyIds, paymentMethodTypeEnumId: "PmtBankAccount"})
        .list()
        .some(row => !row.thruDate || Number(row.thruDate) > Date.now())

// The guard merge#Parties runs before it changes anything: throws the refusal. recentAuth: the merge asks for a recent sign-in.
function guard(toPartyId, fromPartyId, options = {}) {
    const {to, from} = partiesOf(toPartyId, fromPartyId)
    const admitted = admits(to, from)
    rules(to, from, admitted, options)
    const own = from.privateOwnerUserId === ec.user.userId && personalOnly(from.partyId)
    const paid = own ? [from.partyId] : [to.partyId, from.partyId]
    return {admittedBy: admitted.by, recentAuth: admitted.by !== "system" && paidByBank(paid)}
}
// check#PartyMerge: whether the caller may merge fromPartyId into toPartyId, without failing: {allowed, admittedBy, recentAuth,
// reasonCode, message}.
function check(toPartyId, fromPartyId) {
    try {
        const found = guard(toPartyId, fromPartyId)
        return {allowed: true, admittedBy: found.admittedBy, recentAuth: found.recentAuth, reasonCode: null, message: null}
    } catch (error) {
        const reasonCode = lib.reasonCode(error)
        if (!reasonCode) throw error
        return {allowed: false, admittedBy: null, recentAuth: false, reasonCode, message: String(error.message).replace(/^[A-Z0-9_]+: /, "")}
    }
}

// Who may decide that two parties are not duplicates, or undo the decision (DuplicateServices mark#PartyNotDuplicate and
// unmark#PartyNotDuplicate; Marble's Find Duplicates, MR-Upgrade §6.5 C; the rule BOSS Commons' mark#NotDuplicate applies, kept
// here so every caller meets it): a call with no user (the system's own code), a contact administrator (CONTACT_ADMIN), or a
// merger the guards above admit as Sales for the pair, either way round (two accounts of their organization they could merge).
// Anyone else is refused, a caller with authorization disabled too: the decision is recorded as the user's (decidedByUserId), so a
// Sales manager is admitted as the user they are, whether or not authorization is disabled (salesDecides).
function guardNotDuplicate(partyId, otherPartyId) {
    if (!ec.user.userId) return {admittedBy: "system"}
    if (access.has("CONTACT_ADMIN")) return {admittedBy: "contactAdmin"}
    if (salesDecides(partyId, otherPartyId) || salesDecides(otherPartyId, partyId)) return {admittedBy: "sales"}
    denied(
        "PERMISSION_DENIED",
        "Only a contact administrator, or a Sales manager for their organization's accounts, decides that two parties are not duplicates"
    )
}
// Whether the merge guards admit the user as Sales for merging fromPartyId into toPartyId, as the user even with authorization
// disabled, and the two are of one kind and organization. What only a merge would meet (conflicting roles, tax registrations or
// classifications, staff authority, documents it moves) is no bar: such a difference is often why the two are not duplicates.
function salesDecides(toPartyId, fromPartyId) {
    try {
        const {to, from} = partiesOf(toPartyId, fromPartyId)
        const admitted = admits(to, from, {asUser: true})
        if (admitted.by !== "sales") return false
        comparable(to, from)
        return true
    } catch (error) {
        if (!lib.reasonCode(error)) throw error
        return false
    }
}
// check#PartyMerge's notDuplicateAllowed: guardNotDuplicate without failing.
function mayDecideNotDuplicate(partyId, otherPartyId) {
    try {
        guardNotDuplicate(partyId, otherPartyId)
        return true
    } catch (error) {
        if (!lib.reasonCode(error)) throw error
        return false
    }
}

// The internal organizations with records of the party: its orders, returns, invoices, payments, opportunities and agreements.
const organizationsWith = partyId =>
    Array.from(new Set(counterparties(partyId).filter(isInternal).concat(dependencyOrganizations(partyId))))

;({guard, check, guardNotDuplicate, mayDecideNotDuplicate, organizationsWith, membershipsOf, paidByBank})
