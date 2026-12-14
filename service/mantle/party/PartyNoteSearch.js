// A party's public document contains only notes explicitly filed on the party as public.
// Search internal notes live for staff. The shared search backend sees party IDs, never the
// restricted text, so snippets, suggestions and documents cannot disclose a private body.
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
    if (!out.partyId || out.privateOwnerUserId || !document.notes?.length) return out
    const rows = Array.from(notes().condition("partyId", out.partyId).condition("audienceEnumId", "RecPublic").list())
    out.publicNotes = safe(rows)
        .map(event => event.body)
        .join("\n")
    return out
}
function matches(text) {
    const term = String(text || "").trim()
    if (!term || /[:*"()[\]\\]/.test(term) || !ec.user.userId || ec.user.hasPermission("PROJECT_CLIENT") || ec.user.hasPermission("EXTERNAL_USER")) return []
    const admin = access.systemAdmin()
    const organizations = admin ? [] : Array.from(call("mantle.party.PartyServices.get#PartyOrganizationInfo").userOrgIds || [])
    if (!admin && !organizations.length) return []
    const pattern = "%" + term.replace(/[\\%_]/g, c => "\\" + c) + "%"
    const events = Array.from(
        notes()
            .condition(ec.entity.conditionFactory.makeCondition("body", "like", pattern).ignoreCase())
            .selectField("communicationEventId")
            .selectField("partyId")
            .list()
    )
    const ids = Array.from(new Set(safe(events).map(event => event.partyId)))
    if (!ids.length) return []
    const visible = Array.from(ec.entity.find(PARTY).condition("partyId", "in", ids).list())
    return visible
        .filter(
            row =>
                (admin || !row.ownerPartyId || row.ownerPartyId === "_NA_" || organizations.includes(row.ownerPartyId)) &&
                (!row.privateOwnerUserId || row.privateOwnerUserId === ec.user.userId)
        )
        .map(row => row.partyId)
}
function query(text, queryString) {
    const ids = matches(text).filter(id => /^[\w.-]+$/.test(id))
    return !ids.length ? queryString : "(" + [queryString, ...ids.map(id => 'partyId:"' + id + '"')].join(" OR ") + ")"
}
;({documentData, matches, query})
