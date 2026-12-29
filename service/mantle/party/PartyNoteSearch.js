// A party's public document contains only notes explicitly filed on the party as public.
// Search internal notes live for staff. The shared search backend sees party IDs, never the
// restricted text, so snippets, suggestions and documents cannot disclose a private body. Nor does it see an employee's private
// contacts, which the document leaves out for every reader (PersonPrivacy.js).
const {find, call, access} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const PARTY = "mantle.party.Party"
const NOTE = "mantle.party.communication.CommunicationEventPartyAndEvent"
const notes = () =>
    find(NOTE, {roleTypeId: "_NA_", communicationEventTypeId: "Comment", isRecordNote: "Y"}).condition(
        "statusId",
        "not-equals",
        "CeCancelled"
    )
function safe(events) {
    if (!events.length) return events
    const ids = events.map(event => event.communicationEventId)
    const hidden = ec.resource.script("component://mr-mantle/service/mantle/request/PeopleCases.js").caseEvents(ids)
    const links = ec.resource.script("component://mr-mantle/service/mantle/record/RecordNotes.js")
    return links.partyOnly(events.filter(event => !hidden[event.communicationEventId]))
}
function documentData(document) {
    const out = {...document}
    delete out.notes
    out.publicNotes = ""
    if (out.partyId && !out.privateOwnerUserId && document.contactMechs?.length)
        out.contactMechs = ec.resource.script("component://mr-mantle/service/mantle/party/PersonPrivacy.js").openContacts(
            out.partyId,
            document.contactMechs
        )
    if (!out.partyId || out.privateOwnerUserId || !document.notes?.length) return out
    const rows = Array.from(notes().condition("partyId", out.partyId).condition("audienceEnumId", "RecPublic").list())
    out.publicNotes = safe(rows)
        .map(event => event.body)
        .join("\n")
    return out
}
// The parties whose staff notes have the term, that the user may see: {partyIds, truncated}. Only the newest noteLimit
// notes (500) are read and at most partyLimit parties (200) given, with truncated when there were more; a term under 3
// letters reads none. In a household's request the notes are the household's and of no organization, and one about a person of it, who is
// known to others at work too, finds nobody (HouseholdContacts.js keepsRecords).
function notesMatched(text, limits = {}) {
    const none = {partyIds: [], truncated: false}
    const term = String(text || "").trim()
    if (
        term.length < 3 ||
        /[:*"()[\]\\]/.test(term) ||
        !ec.user.userId ||
        ec.resource.script("component://mr-mantle/service/mantle/Access.js").projectClient() ||
        ec.user.hasPermission("EXTERNAL_USER")
    )
        return none
    const admin = access.systemAdmin()
    const organizations = admin ? [] : Array.from(ec.resource.script("component://mr-mantle/service/mantle/Access.js").organizations().userOrgIds || [])
    if (!admin && !organizations.length) return none
    const noteLimit = limits.noteLimit ?? 500,
        partyLimit = limits.partyLimit ?? 200
    const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
    const {keepsRecords} = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdContacts.js")
    let found = notes()
    if (households.mode()) found = found.condition(households.conditionOf(households.here("noteWriterOrganizationPartyId")))
    const events = Array.from(
        found
            .condition(ec.entity.conditionFactory.makeCondition("body", "contains", term).ignoreCase())
            .selectField("communicationEventId")
            .selectField("partyId")
            .selectField("entryDate")
            .orderBy("-entryDate,-communicationEventId")
            .limit(noteLimit + 1)
            .list()
    )
    let truncated = events.length > noteLimit
    const ids = Array.from(new Set(safe(events.slice(0, noteLimit)).map(event => event.partyId)))
    if (!ids.length) return {partyIds: [], truncated}
    const visible = Array.from(ec.entity.find(PARTY).condition("partyId", "in", ids).list())
        .filter(
            row =>
                (admin || !row.ownerPartyId || row.ownerPartyId === "_NA_" || organizations.includes(row.ownerPartyId)) &&
                (!row.privateOwnerUserId || row.privateOwnerUserId === ec.user.userId)
        )
        .map(row => row.partyId)
        .filter(keepsRecords)
    if (visible.length > partyLimit) truncated = true
    return {partyIds: visible.slice(0, partyLimit), truncated}
}
const matches = text => notesMatched(text).partyIds
// The party search's query string with the parties whose notes match, and whether more notes or parties matched than it holds
function queryOf(text, queryString) {
    const matched = notesMatched(text)
    const ids = matched.partyIds.filter(id => /^[\w.-]+$/.test(id))
    return {
        queryString: !ids.length ? queryString : "(" + [queryString, ...ids.map(id => 'partyId:"' + id + '"')].join(" OR ") + ")",
        truncated: matched.truncated
    }
}
const query = (text, queryString) => queryOf(text, queryString).queryString
;({documentData, matches, notesMatched, queryOf, query})
