// People's records (employment, pay, leave, time clock, reviews, learning, recruiting, expenses) in the organization filters.
//
// - MANTLE_HR_ORG holds who works with them in People to their organizations.
// - The general sets find them for who has a right to read people's records alone, in the organizations, and some for the person
//   they are of. So a page or a report of another area finds none before somebody gives it a rule.
// - A person, their line manager, an approver or an interviewer reads and changes them through the People services, which find
//   the person's part by name (People.js, Approvals.js) and read past the filters. Their writes are made by call() below.
// CC0.
const {call: heldCall, uncheckedCall} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const RIGHTS = ["PEOPLE_HR", "PAYROLL", "PEOPLE_RECRUIT", "PEOPLE_DEVELOP"].flatMap(area => [area + "_VIEW", area + "_EDIT"])
// a confidential case and a job application are for who handles the one and sees the recruiting
const OWN_RIGHTS = {
    "mantle.request.PeopleCase": ["PEOPLE_CASE_HANDLE"],
    "mantle.humanres.employment.EmploymentApplication": ["PEOPLE_RECRUIT_VIEW"]
}
const RECORD_WRITE = /^(create|update|delete|store)#mantle\.(humanres\.|request\.PeopleCase$)/
// Whether the user has a right to read or edit people's records.
const reads = rights => rights.some(userPermissionId => ec.user.hasPermission(userPermissionId))

// The call of a People service, after its own check of the user. A write of a people's record by who reads them is held to their
// organizations; anyone else's is not, as they find no such record through the filters.
const call = (name, parameters) =>
    RECORD_WRITE.test(name) && !reads(OWN_RIGHTS[name.split("#")[1]] || RIGHTS)
        ? uncheckedCall(name, parameters)
        : heldCall(name, parameters)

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
    adjustment: ids => ({_join: "or", _list: [{organizationPartyId: ids}, EMPLOYERS.employment(ids)]})
}
// The filter map of the People set: the records of the organizations.
const employers = (kind, organizationIds) => EMPLOYERS[kind](Array.from(organizationIds || []))
// The filter map of the general sets: for who reads people's records, and with own also the person's (partyId).
function general(kind, organizationIds, own = false) {
    const theirs = employers(kind, reads(RIGHTS) ? organizationIds : [])
    const partyId = own ? ec.user.userAccount?.partyId : null
    return partyId ? {_join: "or", _list: [theirs, {partyId}]} : theirs
}
// A confidential case, for who handles them.
const cases = organizationIds => employers("organization", reads(OWN_RIGHTS["mantle.request.PeopleCase"]) ? organizationIds : [])
// A rate is an organization's, else that of its project; one of neither is every organization's. What a person is paid is found
// by who sees pay or manages money; RateAccess.js says who sees and changes which.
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
    if (!reads(["PAYROLL_VIEW", "TIME_ENTRY_RATE"]))
        shown.push({_join: "or", _list: [{partyId: null}, {ratePurposeEnumId: null}, {ratePurposeEnumId: "RaprVendor", _comp: "not-equals"}]})
    return {_join: "and", _list: shown}
}
;({call, employers, general, cases, rates})
