// The private notes of work items: read by their author and by those with RECORD_NOTE_PRIVATE_VIEW, written by those with
// RECORD_NOTE_PRIVATE_ADD, never a client contact. Nobody else is told that one exists, so a private note is kept apart from what
// reads a record's notes and messages:
//
// - it is a note (CommunicationEvent) with the audience RecPrivate, whose item is in noteWorkEffortId: it has no row of a link
//   (WorkEffortCommEvent, CommunicationEventRecord), so what finds an item's notes by their links finds none
// - it is from nobody (its author is noteUserId alone) and to nobody, so it is in no party's messages
// - the filter MANTLE_PRIVATE_NOTE keeps it out of every find with authorization on, and what reads an event by its id with
//   authorization off answers one of hidden() as missing
//
// This file alone writes and reads them. Its callers check first that the user may open the item.
//
// Not inert: it turns authorization off for its own reads and writes.
const {find} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const notes = ec.resource.script("component://mr-mantle/service/mantle/record/RecordNotes.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const {itemOf} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkItems.js")
const {PRIVATE, EVENT} = notes

// a client contact reads and writes none, those they wrote before they were one among them
const mayAny = () => !!ec.user.userId && !access.projectClient()
const may = permission => mayAny() && access.holds(permission)
const canRead = () => may("RECORD_NOTE_PRIVATE_VIEW")
// Whether the user may write private notes on the record: only a work item has them.
const canWrite = workEffortId => may("RECORD_NOTE_PRIVATE_ADD") && !!itemOf(workEffortId)
const readable = event => mayAny() && (notes.author(event) || canRead())

const rows = workEffortId =>
    find(EVENT, {noteWorkEffortId: workEffortId, audienceEnumId: PRIVATE}).condition("statusId", "not-equals", "CeCancelled")
// The private notes of the item that the user may read, newest first.
function list(workEffortId, before, limit) {
    if (!mayAny()) return []
    const query = rows(workEffortId).orderBy("-entryDate,-communicationEventId")
    if (!canRead()) query.condition("noteUserId", ec.user.userId)
    if (before) query.condition("entryDate", "less", before)
    if (limit) query.limit(limit)
    return Array.from(query.list())
}
// The private note of the item with the id, or null when there is none the user may read.
function one(workEffortId, communicationEventId) {
    if (!communicationEventId) return null
    // a list: one() of a primary key leaves out the other conditions
    const event = rows(workEffortId).condition("communicationEventId", communicationEventId).list()[0]
    return event && readable(event) ? event : null
}
const write = (name, parameters) =>
    notes.scoped(() => {
        const out = ec.service.sync().name(name).parameters(parameters).disableAuthz().call() || {}
        if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
        return out
    })
function create(workEffortId, {body, contentType, subject, parentCommEventId}) {
    const parent = parentCommEventId ? one(workEffortId, parentCommEventId) : null
    if (parentCommEventId && !parent) return ec.message.addError(`Note ${parentCommEventId} not found`)
    if (!canWrite(workEffortId)) return ec.message.addError("You may not write private notes here")
    return write("create#" + EVENT, {
        ...notes.content({body, contentType: contentType || "text/plain", subject}),
        communicationEventTypeId: "Comment",
        contactMechTypeEnumId: "CmtWebForm",
        statusId: "CeSent",
        isRecordNote: "Y",
        audienceEnumId: PRIVATE,
        noteWorkEffortId: workEffortId,
        noteUserId: ec.user.userId,
        entryDate: ec.user.nowTimestamp,
        parentCommEventId: parent?.communicationEventId || null,
        rootCommEventId: parent ? parent.rootCommEventId || parent.communicationEventId : null
    }).communicationEventId
}
function update(communicationEventId, {body, contentType, subject}) {
    write("update#" + EVENT, {
        ...notes.content({body, contentType, subject}),
        communicationEventId,
        editedDate: ec.user.nowTimestamp
    })
}
// The note, its replies left as notes of their own: they may be others', which its author may not read.
function remove(communicationEventId) {
    for (const field of ["parentCommEventId", "rootCommEventId"])
        for (const reply of find(EVENT, {[field]: communicationEventId}).list())
            write("update#" + EVENT, {communicationEventId: reply.communicationEventId, [field]: null})
    write("mantle.party.CommunicationServices.delete#CommunicationEventRows", {communicationEventId})
}
// With the item itself deleted: nothing says it had any.
function removeAll(workEffortId) {
    for (const event of find(EVENT, {noteWorkEffortId: workEffortId}).list()) remove(event.communicationEventId)
}

;({canRead, canWrite, readable, list, one, create, update, remove, removeAll})
