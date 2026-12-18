// Definitions and assignments are scoped to the same organization, including the
// first assignment and the conditions of a saved reply or routing rule.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, call, denied, access} = lib
const scope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const TYPE = "mantle.record.RecordTagDefinition"
const TAG = "mantle.record.RecordTag"
const REQUEST = "mantle.request.Request"
const SEED = "mantle.record.RecordTagDefinition.default"
const defaults = {
    RtgBilling: "Billing",
    RtgShipping: "Shipping",
    RtgProduct: "Product issue",
    RtgVip: "Key customer",
    RtgFollowUp: "Follow up"
}
const unknown = () => denied("TAG_UNKNOWN", "Choose a tag of this organization")
const internal = organizationPartyId =>
    !!organizationPartyId && !!one("mantle.party.PartyRole", {partyId: organizationPartyId, roleTypeId: "OrgInternal"})
const owned = organizationPartyId => internal(organizationPartyId) && scope.owns(scope.requestScope(), organizationPartyId)

function definition(organizationPartyId, recordTagDefinitionId) {
    const tag = recordTagDefinitionId && organizationPartyId && one(TYPE, {recordTagDefinitionId})
    return tag && tag.organizationPartyId === organizationPartyId ? tag : null
}
function guardDefinition(row, original, operation) {
    // Rule condition values hold a tag ID as text and cannot have a foreign key.
    if (operation === "delete") denied("TAG_HISTORY", "A tag definition must remain available to rules and history")
    if (original && original.organizationPartyId !== row.organizationPartyId) unknown()
    if (!internal(row.organizationPartyId)) unknown()
    const seeded = !original && ec.context.sharedMap[SEED] === row.organizationPartyId && Object.hasOwn(defaults, row.tagCode)
    if (
        ec.user.userId &&
        !seeded &&
        !access.systemAdmin() &&
        (!owned(row.organizationPartyId) || !access.has("SUPPORT_POLICY_EDIT"))
    )
        denied("PERMISSION_DENIED", "Tag definitions need policy authority for this organization")
    if (!String(row.description || "").trim() || !String(row.tagCode || "").trim()) unknown()
}
// Show defaults before first use without writing during a read-only search. The
// first write on a default materializes all five under an organization lock.
function options(organizationPartyId) {
    const rows = Array.from(find(TYPE, {organizationPartyId}).list())
    for (const [index, [tagCode, description]] of Object.entries(defaults).entries()) {
        if (rows.some(row => row.tagCode === tagCode)) continue
        const recordTagDefinitionId = "RT" + ec.resource.digestText(JSON.stringify([organizationPartyId, tagCode])).slice(0, 32)
        rows.push({organizationPartyId, tagCode, recordTagDefinitionId, description, sequenceNum: index + 1})
    }
    return rows.sort((a, b) => (a.sequenceNum ?? 99) - (b.sequenceNum ?? 99) || a.description.localeCompare(b.description))
}
// The tags offered for new tagging, a rule or a saved reply: the organization's, less those retired (Big-Reviews1 6.11, C2-5).
function choices(organizationPartyId) {
    return owned(organizationPartyId) ? options(organizationPartyId).filter(row => !row.retiredDate) : []
}
// Every tag of the organization, the retired ones too, for its settings; none for an organization not the user's.
function definitions(organizationPartyId) {
    return owned(organizationPartyId) ? options(organizationPartyId) : []
}
function seed(organizationPartyId) {
    if (!owned(organizationPartyId)) return []
    const list = () => Array.from(find(TYPE, {organizationPartyId}).orderBy("sequenceNum,description").list())
    const rows = list()
    if (Object.keys(defaults).every(code => rows.some(row => row.tagCode === code))) return rows
    return ec.transaction.runUseOrBegin(null, "Set up case tags", () => {
        find("mantle.party.Party", {partyId: organizationPartyId}).forNoKeyUpdate(true).one()
        const missing = options(organizationPartyId).filter(row => !row.getMap)
        const context = ec.context.sharedMap
        const before = context[SEED]
        context[SEED] = organizationPartyId
        try {
            for (const row of missing) call("create#" + TYPE, row)
        } finally {
            context[SEED] = before
        }
        return list()
    })
}
function forWrite(organizationPartyId, recordTagDefinitionId) {
    if (!recordTagDefinitionId || !organizationPartyId) return null
    const existing = definition(organizationPartyId, recordTagDefinitionId)
    if (existing) return existing
    if (!choices(organizationPartyId).some(row => row.recordTagDefinitionId === recordTagDefinitionId)) return null
    return seed(organizationPartyId).find(row => row.recordTagDefinitionId === recordTagDefinitionId)
}
function save(params) {
    const {organizationPartyId, recordTagDefinitionId, tagCode, description, sequenceNum} = params
    if (!owned(organizationPartyId) || !access.has("SUPPORT_POLICY_EDIT"))
        denied("PERMISSION_DENIED", "Tag definitions need policy authority for this organization")
    seed(organizationPartyId)
    if (!recordTagDefinitionId)
        return call("create#" + TYPE, {organizationPartyId, tagCode, description, sequenceNum}).recordTagDefinitionId
    const current = definition(organizationPartyId, recordTagDefinitionId)
    if (!current || (tagCode && tagCode !== current.tagCode)) unknown()
    call("update#" + TYPE, {recordTagDefinitionId, description, sequenceNum: sequenceNum ?? current.sequenceNum})
    return recordTagDefinitionId
}
// Retire a tag (Big-Reviews1 6.11, C2-5), or with restore put it back: a retired tag is offered for no new tagging, rule or
// saved reply and cannot be put on a record again (TAG_RETIRED); the records, rules and replies that have it keep it. A
// definition is never deleted (TAG_HISTORY). The same authority as a save.
function retire(params) {
    const {organizationPartyId, recordTagDefinitionId} = params
    if (!owned(organizationPartyId) || !access.has("SUPPORT_POLICY_EDIT"))
        denied("PERMISSION_DENIED", "Tag definitions need policy authority for this organization")
    const current = forWrite(organizationPartyId, recordTagDefinitionId)
    if (!current) unknown()
    const restore = params.restore === true || params.restore === "true"
    if (!!current.retiredDate !== restore) return recordTagDefinitionId
    call("update#" + TYPE, {recordTagDefinitionId, retiredDate: restore ? null : ec.user.nowTimestamp})
    return recordTagDefinitionId
}
function guard(row, original, operation) {
    if (operation === "delete") denied("TAG_HISTORY", "End a tag to preserve its history")
    const {recordEntityName, recordId, recordTagDefinitionId, recordTagId, fromDate, thruDate} = row
    const registration = recordEntityName && one("mantle.record.RecordLinkType", {recordEntityName})
    if (!registration || registration.disabled === "Y" || !recordId) unknown()
    const keys = Object.keys(ec.entity.makeValue(recordEntityName).getPrimaryKeys())
    if (keys.length !== 1) unknown()
    const key = {[keys[0]]: recordId}
    const parent = find(recordEntityName, key).forNoKeyUpdate(true).one()
    // tagging is a change of the record, so a user tags only a record its registration's edit rule lets them change
    // (RecordLinkType editService: a request's is SupportCaseServices check#CaseEditable); a type with none is refused
    if (ec.user.userId) {
        const editable =
            !!registration.editService &&
            !!parent &&
            ec.service.sync().name(registration.editService).parameters({recordEntityName, recordId}).disableAuthz().call()
                ?.canChange
        if (ec.message.hasError()) throw lib.errorsError()
        if (!editable) denied("TAG_EDIT_DENIED", "This record's tags are changed by those who may change it")
    }
    const owner = parent?.[registration.organizationField || "organizationPartyId"]
    const tagDefinition = definition(owner, recordTagDefinitionId)
    if (!tagDefinition || (row.organizationPartyId && row.organizationPartyId !== owner)) unknown()
    // a retired tag stays where it is, and is put on no record again (Big-Reviews1 6.11, C2-5)
    if (!original && tagDefinition.retiredDate) denied("TAG_RETIRED", "This tag is retired")
    if (ec.user.userId && !owned(owner)) unknown()
    if (ec.user.userId && !original) {
        if (row.userId && row.userId !== ec.user.userId) denied("TAG_AUTHOR", "A tag records its actual author")
        row.userId = ec.user.userId
    }
    row.organizationPartyId = owner
    ec.resource
        .script("component://mr-mantle/service/mantle/PeriodGuard.js")
        .guard(
            recordEntityName,
            key,
            TAG,
            {recordEntityName, recordId, recordTagDefinitionId},
            "recordTagId",
            {recordTagId, fromDate, thruDate},
            original
        )
}
function guardRule(row, original) {
    if (!original || row.organizationPartyId === original.organizationPartyId) return
    if (
        find("mantle.request.support.ServiceAssignmentCondition", {
            assignmentRuleId: row.assignmentRuleId,
            fieldEnumId: "AcfTag"
        }).count()
    )
        denied("TAG_OWNER_FIXED", "Remove tag conditions before changing the rule organization")
}
function guardReply(row, original) {
    if (!original || row.organizationPartyId === original.organizationPartyId) return
    if (
        find("mantle.request.support.SavedReplyAction", {
            emailTextBlockId: row.emailTextBlockId,
            actionEnumId: "SraAddTag"
        }).count()
    )
        denied("TAG_OWNER_FIXED", "Remove tag actions before changing the reply organization")
}
function guardReference(row, field) {
    if (field === "reply") {
        if (row.actionEnumId !== "SraAddTag") {
            if (row.recordTagDefinitionId) unknown()
            return
        }
        const reply = one("mantle.request.support.SavedReply", {emailTextBlockId: row.emailTextBlockId})
        if (!definition(reply?.organizationPartyId, row.recordTagDefinitionId)) unknown()
    } else if (row.fieldEnumId === "AcfTag") {
        const rule = one("mantle.request.support.ServiceAssignmentRule", {assignmentRuleId: row.assignmentRuleId})
        if (!definition(rule?.organizationPartyId, row.conditionValue)) unknown()
    }
}
const active = (recordEntityName, fields = {}) =>
    find(TAG, {...fields, recordEntityName}).conditionDate("fromDate", "thruDate", null)
;({
    TAG,
    TYPE,
    REQUEST,
    definition,
    guardDefinition,
    choices,
    definitions,
    seed,
    save,
    retire,
    forWrite,
    guard,
    guardReference,
    guardReply,
    guardRule,
    active
})
