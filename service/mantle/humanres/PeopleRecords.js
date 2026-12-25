// People's records (employment, pay, leave, time clock, reviews, learning, recruiting, expenses) in the organization filters.
//
// - MANTLE_HR_ORG holds who works with them in People to their organizations.
// - The general sets find them for who has a right to read people's records alone, in the organizations, and some for the person
//   they are of. So a page or a report of another area finds none before somebody gives it a rule. What a person is paid or taxed
//   by, and how pay is set up and run, is found with PAYROLL_VIEW alone (pay), as the services show it.
// - The People services check by name what a user may read and change (People.js, Approvals.js): as staff of the employer, as the
//   person, their line manager, an approver or an interviewer. So they read past the filters, and write past them by call() below:
//   a person of two employers changes their own records at either, whichever they have chosen.
// CC0.
const {call: heldCall, uncheckedCall} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const RIGHTS = ["PEOPLE_HR", "PAYROLL", "PEOPLE_RECRUIT", "PEOPLE_DEVELOP"].flatMap(area => [area + "_VIEW", area + "_EDIT"])
const RECORD_WRITE = /^(create|update|delete|store)#mantle\.(humanres\.|request\.PeopleCase$)/
// Whether the user has a right to read or edit people's records.
const reads = rights => rights.some(userPermissionId => ec.user.hasPermission(userPermissionId))

// The call of a People service, after its own check of the user: a people's record is written past the filters, all else within them.
const call = (name, parameters) => (RECORD_WRITE.test(name) ? uncheckedCall(name, parameters) : heldCall(name, parameters))

// Whose record it is: its own organization's, the employer's of the person it names, or the employer's of the employment it is.
// A former employee stays their employer's.
const EMPLOYERS = {
    organization: ids => ({organizationPartyId: ids}),
    // one of no organization is every employer's
    shared: ids => (ids.length ? {_join: "or", _list: [{organizationPartyId: ids}, {organizationPartyId: null}]} : {organizationPartyId: []}),
    person: ids => ({
        _exists: "mantle.party.PartyRelationship",
        _on: {partyId: "fromPartyId"},
        _where: {relationshipTypeEnumId: "PrtEmployee", toPartyId: ids}
    }),
    employment: ids => ({
        _exists: "mantle.party.PartyRelationship",
        _on: {partyRelationshipId: "partyRelationshipId"},
        _where: {toPartyId: ids}
    }),
    // a payroll adjustment of the employer or of one employment; one of neither (a tax) applies to all, and its rows say so (shared)
    adjustment: ids => ({_join: "or", _list: [{organizationPartyId: ids}, EMPLOYERS.employment(ids)]}),
    // a pay change's salary is of its change, a pay band of its grade
    change: ids => ({
        _exists: "mantle.humanres.employment.EmploymentChange",
        _on: {employmentChangeId: "employmentChangeId"},
        _where: {organizationPartyId: ids}
    }),
    grade: ids => ({_exists: "mantle.humanres.rate.PayGrade", _on: {payGradeId: "payGradeId"}, _where: EMPLOYERS.shared(ids)})
}
// The filter map of the People set: the records of the organizations.
const employers = (kind, organizationIds) => EMPLOYERS[kind](Array.from(organizationIds || []))
function held(rights, kind, organizationIds, own) {
    const theirs = employers(kind, reads(rights) ? organizationIds : [])
    const partyId = own ? ec.user.userAccount?.partyId : null
    return partyId ? {_join: "or", _list: [theirs, {partyId}]} : theirs
}
// The filter map of the general sets: for who reads people's records, and with own also the person's (partyId).
const general = (kind, organizationIds, own = false) => held(RIGHTS, kind, organizationIds, own)
// The same of the records of pay: for who reads payroll.
const pay = (kind, organizationIds, own = false) => held(["PAYROLL_VIEW"], kind, organizationIds, own)
// A job offer is found by who reads people's records, one with its pay terms by who reads payroll.
const offers = organizationIds =>
    ({_join: "or", _list: [pay("organization", organizationIds), {...general("organization", organizationIds), payAmount: null}]})
// The same of the letters issued to people, one that holds pay terms.
const letters = organizationIds =>
    ({_join: "or", _list: [pay("organization", organizationIds),
        {_join: "and", _list: [general("organization", organizationIds), {_join: "or", _list: [{includesPay: null}, {includesPay: "Y", _comp: "not-equals"}]}]}]})
// A confidential case, for who handles them.
const cases = organizationIds => employers("organization", reads(["PEOPLE_CASE_HANDLE"]) ? organizationIds : [])
// A rate is an organization's, else that of its project; one of neither is every organization's. What a person is paid is found
// nearly as the services show it (RateAccess.js workerRates): that of who is or was an employee by who sees their pay, anyone
// else's by who manages money.
function rates(organizationIds) {
    const organizationPartyId = Array.from(organizationIds || [])
    const shown = [
        {_join: "or", _list: [
            {organizationPartyId},
            {_join: "and", _list: [{organizationPartyId: null}, {_join: "or", _list: [
                {workEffortId: null},
                {_exists: "mantle.work.effort.WorkEffort", _on: {workEffortId: "workEffortId"}, _where: {organizationPartyId}}
            ]}]}
        ]}
    ]
    const theirs = ec.resource.script("component://mr-mantle/service/mantle/humanres/RateAccess.js").workerRates(organizationPartyId)
    if (theirs)
        shown.push({_join: "or", _list: [{partyId: null}, {ratePurposeEnumId: null}, {ratePurposeEnumId: "RaprVendor", _comp: "not-equals"}, ...theirs]})
    return {_join: "and", _list: shown}
}
;({call, employers, general, pay, offers, letters, cases, rates})
