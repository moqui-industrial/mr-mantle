// Who reads a household's record: its owner alone (HhaPrivate), the owner and the people chosen (HhaChosen), or the household
// (HhaHousehold) (mr-home plan/design-core-apps.md §3.6). One rule, asked three ways: filterMap, for the entity's row in the organization
// filter sets; condition, for a service's own find, a report or an index, which read past the filters; sees and permissionOf,
// for one row. A record with an audience has audienceEnumId, its organization and its owner, a person (ownerPartyId) or, for one
// only an account can have, a user (ownerUserId, a field named ...UserId). With no audience set it is its owner's alone.
//
// The household in use is the request's (Households.js). One's own record is found there, and where one is in no household or the
// record is of none; never in another household one is also in. A child counts as a member. A guest reads what they were
// chosen for, which a service reads with condition: the organization filters give a guest nothing. A business's request finds
// one's own records of no household and no other. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {find, active, denied, uncheckedCall} = lib
const CHOSEN = "mantle.party.RecordAudienceParty"
const [PRIVATE, CHOSEN_PEOPLE, HOUSEHOLD] = ["HhaPrivate", "HhaChosen", "HhaHousehold"]
const [VIEW, EDIT] = ["AupView", "AupEdit"]
const now = () => ec.user.nowTimestamp
const me = () => ec.user.userAccount?.partyId || null

// ownerField, the field that names the owner, and key, the record's id field
const shapeOf = ({key, ownerField = "ownerPartyId"}) => ({
    key,
    ownerField,
    owner: /userId$/i.test(ownerField) ? ec.user.userId : me()
})
// The household whose records the request may read, and the user's other ones
function place() {
    const mode = households.mode()
    const inUse = mode?.householdPartyId || null
    const mine = me()
        ? Array.from(
              find("mantle.party.HouseholdMember", {partyId: me()})
                  .conditionDate("fromDate", "thruDate", now())
                  .useCache(false)
                  .list(),
              row => row.organizationPartyId
          )
        : []
    return {mode, inUse, whole: !!mode && households.inside(mode), others: mine.filter(partyId => partyId !== inUse)}
}
// The user's rows of chosen people of a kind of record, in the household in use
const chosenRows = (entityName, inUse) =>
    Array.from(
        find(CHOSEN, {recordEntityName: entityName, organizationPartyId: inUse, partyId: me()})
            .conditionDate("fromDate", "thruDate", now())
            .useCache(false)
            .list()
    )

// The rule as a filter's map. listed: the chosen records by id, for a find's own condition, which has no map with _exists
function ruleMap(entityName, options, listed = false) {
    const {key, ownerField, owner} = shapeOf(options)
    const none = {[key]: []}
    if (!ec.user.userId || !owner) return none
    const {mode, inUse, whole, others} = place()
    const own = {[ownerField]: owner}
    if (!mode) return {_list: [own, {organizationPartyId: null}]}
    const parts = [
        others.length
            ? {_list: [own, {_join: "or", _list: [{organizationPartyId: null}, {organizationPartyId: others, _comp: "not-in"}]}]}
            : own
    ]
    if (whole) parts.push({organizationPartyId: inUse, audienceEnumId: HOUSEHOLD})
    if (inUse && me())
        parts.push({
            organizationPartyId: inUse,
            audienceEnumId: CHOSEN_PEOPLE,
            _list: [
                listed
                    ? {[key]: chosenRows(entityName, inUse).map(row => row.recordId)}
                    : {
                          _exists: CHOSEN,
                          _on: {[key]: "recordId"},
                          _where: {
                              _list: [
                                  {recordEntityName: entityName, organizationPartyId: inUse, partyId: me()},
                                  {_join: "or", _list: [{fromDate: null}, {fromDate: now(), _comp: "<="}]},
                                  {_join: "or", _list: [{thruDate: null}, {thruDate: now(), _comp: ">"}]}
                              ]
                          }
                      }
            ]
        })
    return {_join: "or", _list: parts}
}
const filterMap = (entityName, options) => ruleMap(entityName, options)
// The rule for a find with authorization off
const condition = (entityName, options) => households.conditionOf(ruleMap(entityName, options, true))

// What the user may do with one record by its audience: "own", AupEdit, AupView or null. What a member may change of the
// household's is the application's to say.
function permissionOf(entityName, row, options) {
    const {key, ownerField, owner} = shapeOf(options)
    if (!row || !ec.user.userId || !owner) return null
    const {mode, inUse, whole, others} = place()
    const organizationPartyId = row.organizationPartyId || null
    if (row[ownerField] === owner && (!organizationPartyId || (mode && !others.includes(organizationPartyId)))) return "own"
    if (!inUse || organizationPartyId !== inUse) return null
    if (row.audienceEnumId === HOUSEHOLD) return whole ? VIEW : null
    if (row.audienceEnumId !== CHOSEN_PEOPLE || !me()) return null
    const rows = chosenRows(entityName, inUse).filter(chosen => chosen.recordId === String(row[key]))
    return rows.length ? (rows.some(chosen => chosen.permissionEnumId === EDIT) ? EDIT : VIEW) : null
}
const sees = (entityName, row, options) => permissionOf(entityName, row, options) !== null

// The people chosen for a record of the user's own, [{partyId, permissionEnumId}]: those named stay or come in, the others end.
// Each is in the record's household now, a guest too. The caller has the record locked and sets its audience.
function choose(entityName, row, options, people) {
    if (permissionOf(entityName, row, options) !== "own") denied("RECORD_UNAVAILABLE", "That is not available")
    const {organizationPartyId} = row
    if (!households.isHousehold(organizationPartyId)) denied("NO_HOUSEHOLD", "People are chosen in a household")
    // one's own record of a household one has left stays readable, and is shared there no more
    const profile = find("mantle.party.HouseholdProfile", {organizationPartyId}).useCache(false).one()
    if (!households.membershipOf(organizationPartyId, me()) || profile?.closedDate)
        denied("RECORD_UNAVAILABLE", "That is not available")
    const recordId = String(row[shapeOf(options).key])
    const wanted = new Map()
    for (const person of Array.from(people || [])) {
        const partyId = text(person.partyId)
        const permissionEnumId = text(person.permissionEnumId) || VIEW
        if (!partyId || partyId === me()) continue
        if (![VIEW, EDIT].includes(permissionEnumId) || !households.membershipOf(organizationPartyId, partyId))
            denied("PERSON_UNAVAILABLE", "Choose people of the household")
        wanted.set(partyId, permissionEnumId)
    }
    const held = Array.from(find(CHOSEN, {recordEntityName: entityName, recordId}).useCache(false).list()).filter(row =>
        active(row)
    )
    for (const chosen of held) {
        if (wanted.get(chosen.partyId) === chosen.permissionEnumId) wanted.delete(chosen.partyId)
        else uncheckedCall("update#" + CHOSEN, {recordAudiencePartyId: chosen.recordAudiencePartyId, thruDate: now()})
    }
    for (const [partyId, permissionEnumId] of wanted)
        uncheckedCall("create#" + CHOSEN, {
            recordEntityName: entityName,
            recordId,
            organizationPartyId,
            partyId,
            permissionEnumId,
            fromDate: now()
        })
}
// A person who left a household is chosen for nothing in it, also when they come back
function endChosen(organizationPartyId, partyId) {
    for (const row of Array.from(find(CHOSEN, {organizationPartyId, partyId}).useCache(false).list()).filter(row => active(row)))
        uncheckedCall("update#" + CHOSEN, {recordAudiencePartyId: row.recordAudiencePartyId, thruDate: now()})
}
// Two parties that are one person: what the merged one was chosen for, now or before, the kept one was; in one household when it is given
function mergeChosen(toPartyId, fromPartyId, organizationPartyId = null) {
    const chosen = {partyId: fromPartyId, ...(organizationPartyId ? {organizationPartyId} : {})}
    for (const {recordAudiencePartyId} of Array.from(find(CHOSEN, chosen).useCache(false).list()))
        uncheckedCall("update#" + CHOSEN, {recordAudiencePartyId, partyId: toPartyId})
}

;({PRIVATE, CHOSEN_PEOPLE, HOUSEHOLD, filterMap, condition, permissionOf, sees, choose, endChosen, mergeChosen})
