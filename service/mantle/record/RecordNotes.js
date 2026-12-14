// Domain services check access to the parent before using this module. Pass only the fields
// the service accepts, never an unfiltered web request. Cloning and import can preserve an actor.
const {find, call, denied, access} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const EVENT = "mantle.party.communication.CommunicationEvent"
const PARTY = "mantle.party.Party"
const ORDER = "mantle.order.OrderHeader"
const JOINS = {
    [ORDER]: {entityName: "mantle.order.OrderCommunicationEvent", keyField: "orderId"},
    "mantle.request.Request": {entityName: "mantle.request.RequestCommEvent", keyField: "requestId"},
    "mantle.work.effort.WorkEffort": {entityName: "mantle.work.effort.WorkEffortCommEvent", keyField: "workEffortId"},
    "moqui.resource.wiki.WikiPage": {
        entityName: "mantle.party.communication.WikiPageCommunicationEvent",
        keyField: "wikiPageId"
    }
}
const external = row => row?.audienceEnumId === "RecExternal" || row?.audienceEnumId === "RecPublic"
const unavailable = () => denied("NOTE_UNAVAILABLE", "The note is unavailable")
function link(recordEntityName, recordId) {
    if (!recordId || !recordEntityName) unavailable()
    if (recordEntityName === PARTY) return {entity: EVENT + "Party", key: {partyId: recordId, roleTypeId: "_NA_"}}
    const join = JOINS[recordEntityName]
    if (join) return {entity: join.entityName, key: {[join.keyField]: recordId}}
    return {entity: EVENT + "Record", key: {recordEntityName, recordId}}
}
const visible = (entity, fields) => ec.entity.find(entity).condition(fields)
function visibleList(recordEntityName, recordId, options = {}) {
    return list(recordEntityName, recordId, options, visible)
}
function list(recordEntityName, recordId, options = {}, read = find) {
    const {entity, key} = link(recordEntityName, recordId)
    const ids = Array.from(read(entity, key).selectField("communicationEventId").list(), row => row.communicationEventId)
    if (!ids.length) return []
    const query = read(EVENT, {isRecordNote: "Y", communicationEventTypeId: "Comment"})
        .condition("communicationEventId", "in", ids)
        .condition("statusId", "not-equals", "CeCancelled")
        .orderBy("-entryDate,-communicationEventId")
    if (options.external) query.condition("audienceEnumId", "in", ["RecExternal", "RecPublic"])
    if (options.limit) query.limit(options.limit)
    const events = Array.from(query.list())
    return recordEntityName === PARTY ? partyOnly(events) : events
}
// Linking a note on a restricted case or order to a party must not grant access through
// the party. The same exclusion protects contact panels, search and the party timeline.
function partyOnly(events) {
    if (!events.length) return events
    const ids = events.map(event => event.communicationEventId)
    const blocked = new Set()
    for (const entity of [EVENT + "Record", ...Object.values(JOINS).map(join => join.entityName)]) {
        const rows = find(entity).condition("communicationEventId", "in", ids).selectField("communicationEventId").list()
        for (const row of rows) blocked.add(row.communicationEventId)
    }
    const seen = new Set()
    for (const row of find(EVENT + "Party", {roleTypeId: "_NA_"})
        .condition("communicationEventId", "in", ids)
        .list()) {
        if (seen.has(row.communicationEventId)) blocked.add(row.communicationEventId)
        seen.add(row.communicationEventId)
    }
    return events.filter(event => seen.has(event.communicationEventId) && !blocked.has(event.communicationEventId))
}
function one(recordEntityName, recordId, communicationEventId, lock = false) {
    if (!communicationEventId) return null
    const {entity, key} = link(recordEntityName, recordId)
    const event = find(EVENT, {communicationEventId}).forUpdate(lock).one()
    if (
        !event ||
        event.communicationEventTypeId !== "Comment" ||
        event.isRecordNote !== "Y" ||
        event.statusId === "CeCancelled"
    )
        return null
    if (
        !find(entity, {...key, communicationEventId})
            .forUpdate(lock)
            .one()
    )
        return null
    return event
}
function author(event) {
    if (!ec.user.userId || !event) return false
    if (event.noteUserId) return event.noteUserId === ec.user.userId
    return !!event.fromPartyId && event.fromPartyId === ec.user.userAccount?.partyId
}
function editable(recordEntityName, recordId, communicationEventId) {
    const event = one(recordEntityName, recordId, communicationEventId, true)
    if (!event || (!author(event) && !access.has("RECORD_NOTE_ADMIN"))) unavailable()
    if (!exclusive(event, recordEntityName, recordId)) unavailable()
    return event
}
function exclusive(event, recordEntityName, recordId) {
    if (event.isRecordNote !== "Y") return true
    if (event.noteOrderId && (recordEntityName !== ORDER || event.noteOrderId !== recordId)) return false
    const {communicationEventId} = event
    // A party or order editor does not gain write access to a different record by filing a copy there.
    const joins = [EVENT + "Record", ...Object.values(JOINS).map(join => join.entityName)]
    let count = find(EVENT + "Party", {communicationEventId, roleTypeId: "_NA_"}).count()
    for (const entity of joins) count += find(entity, {communicationEventId}).count()
    return Number(count) === 1
}
function changed(recordEntityName, recordId) {
    if (recordEntityName === ORDER)
        call("mantle.order.OrderServices.increment#OrderRevision", {orderId: recordId, revisionKind: "note"})
}
function content(fields) {
    const body = String(fields.body ?? "").trim()
    if (!body) denied("NOTE_REQUIRED", "Write the note")
    const result = {body}
    if (fields.contentType) {
        result.contentType = fields.contentType
        if (/html/i.test(fields.contentType)) result.body = StringUtilities.cleanHtml(body)
    }
    if (fields.audienceEnumId != null) {
        if (fields.audienceEnumId !== "RecInternal" && !external(fields)) denied("AUDIENCE_INVALID", "Choose a record audience")
        result.audienceEnumId = fields.audienceEnumId
    }
    if (fields.subject !== undefined) result.subject = fields.subject
    return result
}
function create(recordEntityName, recordId, fields) {
    return ec.transaction.runUseOrBegin(null, "Record a note", () => {
        const {entity, key} = link(recordEntityName, recordId)
        if (entity === EVENT + "Record") {
            const registration = find("mantle.record.RecordLinkType", {recordEntityName}).one()
            if (!registration || registration.disabled === "Y") unavailable()
            const keys = Object.keys(ec.entity.makeValue(recordEntityName).getPrimaryKeys())
            if (keys.length !== 1 || !find(recordEntityName, {[keys[0]]: recordId}).one()) unavailable()
        }
        const partyId = ec.user.userAccount?.partyId || null
        const fromPartyId = fields.fromPartyId !== undefined ? fields.fromPartyId : partyId
        const noteUserId =
            fields.noteUserId !== undefined
                ? fields.noteUserId
                : fields.fromPartyId === null || fromPartyId !== partyId
                  ? null
                  : ec.user.userId || null
        const {communicationEventId} = call("create#" + EVENT, {
            communicationEventTypeId: "Comment",
            contactMechTypeEnumId: "CmtWebForm",
            statusId: "CeSent",
            isRecordNote: "Y",
            entryDate: fields.entryDate || ec.user.nowTimestamp,
            audienceEnumId: "RecInternal",
            fromPartyId,
            noteUserId,
            parentCommEventId: fields.parentCommEventId || null,
            rootCommEventId: fields.rootCommEventId || null,
            contentType: "text/plain",
            ...content(fields)
        })
        if (entity === EVENT + "Record")
            Object.assign(key, {linkedByUserId: ec.user.userId || null, linkedDate: ec.user.nowTimestamp})
        call("create#" + entity, {...key, communicationEventId})
        changed(recordEntityName, recordId)
        return communicationEventId
    })
}
function update(recordEntityName, recordId, communicationEventId, fields) {
    editable(recordEntityName, recordId, communicationEventId)
    call("update#" + EVENT, {communicationEventId, ...content(fields), editedDate: ec.user.nowTimestamp})
    changed(recordEntityName, recordId)
    return communicationEventId
}
function remove(recordEntityName, recordId, communicationEventId) {
    editable(recordEntityName, recordId, communicationEventId)
    call("mantle.party.CommunicationServices.delete#CommunicationEventRows", {communicationEventId})
    changed(recordEntityName, recordId)
}
function legacy(event) {
    return {
        communicationEventId: event.communicationEventId,
        noteDate: event.entryDate,
        noteText: event.body,
        userId: event.noteUserId,
        fromPartyId: event.fromPartyId,
        audienceEnumId: event.audienceEnumId,
        internalNote: external(event) ? "N" : "Y"
    }
}
// The order join owns these projections. An order's first part can establish its books after a note exists.
const SCOPE = "mantle.record.RecordNotes.scope"
function orderScope(communicationEventId, orderId, organizationPartyId, buyerOrganizationPartyId) {
    const note = find(EVENT, {communicationEventId}).forNoKeyUpdate(true).one()
    if (note?.isRecordNote !== "Y") return
    if (note.noteOrderId && note.noteOrderId !== orderId) denied("NOTE_ORDER_FIXED", "An order note belongs to one order")
    const vars = ec.context.sharedMap,
        previous = vars[SCOPE]
    vars[SCOPE] = communicationEventId
    try {
        call("update#" + EVENT, {
            communicationEventId,
            noteOrderId: orderId,
            noteOrganizationPartyId: organizationPartyId || null,
            noteBuyerOrganizationPartyId: buyerOrganizationPartyId || null
        })
    } finally {
        vars[SCOPE] = previous
    }
}
function guard(row, original) {
    if (row.audienceEnumId && !external(row) && row.audienceEnumId !== "RecInternal")
        denied("AUDIENCE_INVALID", "Choose a record audience")
    if (row.isRecordNote === "Y" && row.communicationEventTypeId !== "Comment")
        denied("NOTE_INVALID", "A record note is a comment")
    const scoped = ec.context.sharedMap[SCOPE] && ec.context.sharedMap[SCOPE] === row.communicationEventId
    if (
        !scoped &&
        ["noteOrderId", "noteOrganizationPartyId", "noteBuyerOrganizationPartyId"].some(
            field => (row[field] || null) !== (original?.[field] || null)
        )
    )
        denied("NOTE_ORDER_FIXED", "The order sets its notes' books")
}
;({
    JOINS,
    create,
    update,
    remove,
    one,
    list,
    visibleList,
    partyOnly,
    exclusive,
    changed,
    author,
    legacy,
    external,
    orderScope,
    guard
})
