// Domain services check access to the parent before using this module. Pass only the fields
// the service accepts, never an unfiltered web request. Cloning and import can preserve an actor.
const {find, call, uncheckedCall, denied, access, personCall} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
const EVENT = "mantle.party.communication.CommunicationEvent"
const PARTY = "mantle.party.Party"
const ORDER = "mantle.order.OrderHeader"
const WORK = "mantle.work.effort.WorkEffort"
const JOINS = {
    [ORDER]: {entityName: "mantle.order.OrderCommunicationEvent", keyField: "orderId"},
    "mantle.request.Request": {entityName: "mantle.request.RequestCommEvent", keyField: "requestId"},
    [WORK]: {entityName: "mantle.work.effort.WorkEffortCommEvent", keyField: "workEffortId"},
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
// The notes the user reads on the record: not those of a case they do not read there (a note may be filed on both).
function visibleList(recordEntityName, recordId, options = {}) {
    return list(recordEntityName, recordId, options, visible, caseHidden)
}
const caseHidden = ids =>
    ["PeopleCases.js", "CaseNotes.js"].flatMap(name =>
        Array.from(ec.resource.script("component://mr-mantle/service/mantle/request/" + name).hiddenEventIds(ids))
    )
function list(recordEntityName, recordId, options = {}, read = find, hiddenOf = () => []) {
    const {entity, key} = link(recordEntityName, recordId)
    let ids = Array.from(read(entity, key).selectField("communicationEventId").list(), row => row.communicationEventId)
    // a party's list leaves out every note that is on another record (partyOnly)
    if (ids.length && recordEntityName !== PARTY) {
        const hidden = new Set(hiddenOf(ids))
        ids = ids.filter(id => !hidden.has(id))
    }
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
// true when a new message or comment (create#Message) may be from the party: in a person's call their own (or none), else
// an error is added and false is answered. Mantle's own callers, work with authorization off and a call with no user name
// another.
function requireOwnName(fromPartyId) {
    if (!fromPartyId || ec.artifactExecution.authzDisabled() || !personCall()) return true
    if (fromPartyId === ec.user.userAccount?.partyId) return true
    ec.message.addError("PERMISSION_DENIED: You write as yourself only")
    return false
}
// Whether the user may read the note by its writer's organization (Big-Reviews1 2.6): its author, a note for the other
// side, one with no writer's organization or one of an organization the user works for, and a system administrator. The
// note reads here have authorization off, so another organization's internal note is not changed, deleted or copied by
// its id.
function writerReadable(event) {
    return writerReader()(event)
}
// writerReadable for many notes, the user's organizations read once. A call with no user (a job) reads every note, as
// before the writer's organization.
function writerReader() {
    let orgIds = null
    return event => {
        if (!event?.noteWriterOrganizationPartyId || external(event) || !ec.user.userId || author(event)) return true
        if (access.systemAdmin()) return true
        const partyId = ec.user.userAccount?.partyId
        if (!partyId) return false
        if (!orgIds)
            orgIds = new Set(Array.from(call("mantle.party.PartyServices.get#PartyOrganizationInfo", {partyId}).userOrgIds || []))
        return orgIds.has(event.noteWriterOrganizationPartyId) || guestReads(event)
    }
}
// A guest of the household whose note it is, on a task that they have there
function guestReads({communicationEventId, noteWriterOrganizationPartyId}) {
    const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
    const {[WORK]: join} = JOINS
    if (households.mode()?.householdPartyId !== noteWriterOrganizationPartyId) return false
    const tasks = households.guestTasks()
    return tasks.length > 0 && find(join.entityName, {communicationEventId}).condition(join.keyField, "in", tasks).count() > 0
}
function editable(recordEntityName, recordId, communicationEventId) {
    const event = one(recordEntityName, recordId, communicationEventId, true)
    if (!event || (!author(event) && !access.has("RECORD_NOTE_ADMIN")) || !writerReadable(event)) unavailable()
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
// options.linkUnchecked: the note of an operation that checked its records itself, on one the user may not find afterwards; its
// link is written past their filters. Never from a service's parameters.
function create(recordEntityName, recordId, fields, options = {}) {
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
        ;(options.linkUnchecked ? uncheckedCall : call)("create#" + entity, {...key, communicationEventId})
        // a copy keeps its original's writer's organization (OrderNotes.js copy)
        if (fields.noteWriterOrganizationPartyId && !find(EVENT, {communicationEventId}).one()?.noteWriterOrganizationPartyId)
            setWriter(communicationEventId, fields.noteWriterOrganizationPartyId)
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
// The writer's organization of a note on a record two internal organizations may share (Big-Reviews1 2.6, Q5): of the
// record's organizations, the one the writer works for (its filterOrgIds: the active organization when one is set), and
// none when the writer works for none or for more than one of them. An internal note with one is that organization's
// alone (the organization filters' NoteWriter maps). Set once, when the note's own writer files it on the record; a link
// made by anyone else and a note with no user leave it empty, and an empty one keeps the record's visibility; a reply
// in an internal thread takes its root's, and a copy keeps its original's (create's noteWriterOrganizationPartyId,
// for trusted callers).
const WRITER_RECORDS = {
    "mantle.account.invoice.Invoice": invoiceId => {
        const invoice = find("mantle.account.invoice.Invoice", {invoiceId}).one()
        const books = find("mantle.account.invoice.InvoiceOrganization", {invoiceId}).selectField("organizationPartyId").list()
        return [
            invoice?.fromPartyId,
            invoice?.toPartyId,
            invoice?.overrideOrgPartyId,
            ...Array.from(books, row => row.organizationPartyId)
        ]
    },
    "mantle.account.payment.Payment": paymentId => {
        const payment = find("mantle.account.payment.Payment", {paymentId}).one()
        const books = find("mantle.account.payment.PaymentOrganization", {paymentId}).selectField("organizationPartyId").list()
        return [
            payment?.fromPartyId,
            payment?.toPartyId,
            payment?.overrideOrgPartyId,
            ...Array.from(books, row => row.organizationPartyId)
        ]
    },
    [ORDER]: orderId => {
        const parts = find("mantle.order.OrderPart", {orderId}).selectField("vendorPartyId,customerPartyId").list()
        return Array.from(parts).flatMap(part => [part.vendorPartyId, part.customerPartyId])
    }
}
function writerOrganization(recordEntityName, recordId, more = []) {
    const orgsOf = WRITER_RECORDS[recordEntityName]
    const partyId = ec.user.userAccount?.partyId
    if (!orgsOf || !recordId || !ec.user.userId || !partyId) return null
    const recordOrgIds = new Set([...more, ...orgsOf(recordId)].filter(id => id))
    const {filterOrgIds} = call("mantle.party.PartyServices.get#PartyOrganizationInfo", {partyId})
    const mine = Array.from(filterOrgIds || []).filter(id => recordOrgIds.has(id))
    return mine.length === 1 ? mine[0] : null
}
function writerScope(communicationEventId, recordEntityName, recordId, more = []) {
    if (!WRITER_RECORDS[recordEntityName] || !communicationEventId) return
    const note = find(EVENT, {communicationEventId}).forNoKeyUpdate(true).one()
    if (!note || note.communicationEventTypeId !== "Comment" || note.noteWriterOrganizationPartyId || !author(note)) return
    // a reply in an internal thread is the thread's: the internal root's writer's organization; a reply to a note for both
    // sides, or to none, has its writer's own
    const rootId = note.rootCommEventId || note.parentCommEventId
    const root = rootId ? find(EVENT, {communicationEventId: rootId}).one() : null
    const rootOrg = root && !external(root) ? root.noteWriterOrganizationPartyId : null
    setWriter(communicationEventId, rootOrg || writerOrganization(recordEntityName, recordId, more))
}
// A comment on a household's work is that household's (party/Households.js here), a guest's too, whose organizations are none
function householdScope(communicationEventId, workEffortId) {
    const work = find("mantle.work.effort.WorkEffort", {workEffortId}).selectField("organizationPartyId").one()
    if (!ec.resource.script("component://mr-mantle/service/mantle/party/Households.js").isHousehold(work?.organizationPartyId)) return
    const note = find(EVENT, {communicationEventId}).forNoKeyUpdate(true).one()
    if (note?.communicationEventTypeId !== "Comment" || note.noteWriterOrganizationPartyId) return
    setWriter(communicationEventId, work.organizationPartyId, uncheckedCall)
}
function setWriter(communicationEventId, noteWriterOrganizationPartyId, write = call) {
    if (!noteWriterOrganizationPartyId) return
    const vars = ec.context.sharedMap,
        previous = vars[SCOPE]
    vars[SCOPE] = communicationEventId
    try {
        write("update#" + EVENT, {communicationEventId, noteWriterOrganizationPartyId})
    } finally {
        vars[SCOPE] = previous
    }
}
// A private note is written, changed and deleted by PrivateNotes.js alone (scoped), on one work item, from its author and to
// nobody, and stays so. Whatever else writes one by its id is told it is not there.
const PRIVATE = "RecPrivate"
const PRIVATE_SCOPE = "mantle.record.RecordNotes.private"
function scoped(body) {
    const vars = ec.context.sharedMap,
        previous = vars[PRIVATE_SCOPE]
    vars[PRIVATE_SCOPE] = true
    try {
        return body()
    } finally {
        vars[PRIVATE_SCOPE] = previous
    }
}
// The communication events among the ids the user may not read by their id alone: private notes, which only PrivateNotes.js reads,
// the notes and messages of a confidential case the user is no part of, and the internal ones of a support case the user neither
// may open nor handles (CaseNotes.js). A reader answers them as missing.
const isPrivate = communicationEventId =>
    !!communicationEventId && find(EVENT, {communicationEventId, audienceEnumId: PRIVATE}).count() > 0
function hidden(communicationEventIds) {
    const cases = ec.resource.script("component://mr-mantle/service/mantle/request/PeopleCases.js")
    const caseNotes = ec.resource.script("component://mr-mantle/service/mantle/request/CaseNotes.js")
    return Array.from(communicationEventIds)
        .filter(isPrivate)
        .concat(cases.hiddenEventIds(communicationEventIds), caseNotes.hiddenEventIds(communicationEventIds))
}
const notFound = communicationEventId => {
    throw new Error("Communication event " + communicationEventId + " not found")
}
function privateGuard(row, original) {
    if (!ec.context.sharedMap[PRIVATE_SCOPE]) {
        if (original?.audienceEnumId === PRIVATE) notFound(original.communicationEventId)
        denied("AUDIENCE_INVALID", "Choose a record audience")
    }
    const isNote = row.isRecordNote === "Y" && row.communicationEventTypeId === "Comment" && row.noteUserId
    const kept = !original || (original.audienceEnumId === PRIVATE && original.noteWorkEffortId === row.noteWorkEffortId)
    if (row.audienceEnumId !== PRIVATE || !row.noteWorkEffortId || !isNote || !kept || row.fromPartyId || row.toPartyId)
        denied("AUDIENCE_INVALID", "Choose a record audience")
}
function deleteGuard(communicationEventId) {
    if (!ec.context.sharedMap[PRIVATE_SCOPE] && isPrivate(communicationEventId)) notFound(communicationEventId)
}
// What is not private does not answer a private note: a reader of the one would learn of the other.
function threadGuard(row, original) {
    for (const field of ["parentCommEventId", "rootCommEventId"])
        if (row[field] && row[field] !== original?.[field] && isPrivate(row[field])) notFound(row[field])
}
function guard(row, original) {
    if (row.noteWorkEffortId || [row, original].some(event => event?.audienceEnumId === PRIVATE))
        return privateGuard(row, original)
    threadGuard(row, original)
    if (row.audienceEnumId && !external(row) && row.audienceEnumId !== "RecInternal")
        denied("AUDIENCE_INVALID", "Choose a record audience")
    if (row.isRecordNote === "Y" && row.communicationEventTypeId !== "Comment")
        denied("NOTE_INVALID", "A record note is a comment")
    const scoped = ec.context.sharedMap[SCOPE] && ec.context.sharedMap[SCOPE] === row.communicationEventId
    if (
        !scoped &&
        ["noteOrderId", "noteOrganizationPartyId", "noteBuyerOrganizationPartyId", "noteWriterOrganizationPartyId"].some(
            field => (row[field] || null) !== (original?.[field] || null)
        )
    )
        denied("NOTE_ORDER_FIXED", "The order sets its notes' books")
}
// A note or a message as one line of text, for a notice: without its tags, and with what it writes as &lt; or &amp; read, once. Who shows it encodes it
const CHARACTERS = {lt: "<", gt: ">", amp: "&", quot: '"', apos: "'", nbsp: " "}
function lineOf(body) {
    return StringUtilities.stripTags(String(body || ""), " ")
        .replace(/&(?:(lt|gt|amp|quot|apos|nbsp)|#(\d{1,7})|#x([\da-f]{1,6}));/gi, (written, name, number, hex) => {
            if (name) return CHARACTERS[name.toLowerCase()]
            const code = number ? Number(number) : parseInt(hex, 16)
            return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : written
        })
        .replace(/\s+/g, " ")
        .trim()
}

;({
    EVENT,
    JOINS,
    PRIVATE,
    content,
    deleteGuard,
    hidden,
    isPrivate,
    scoped,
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
    requireOwnName,
    legacy,
    external,
    orderScope,
    writerScope,
    householdScope,
    writerReadable,
    writerReader,
    guard,
    lineOf
})
