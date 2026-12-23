// One effective classification of each type per party. Lock the party even for the first
// assignment, when no period exists to lock. See plans/archive/data-model-review/Party.md §2.
const {denied, ms, personCall} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const guards = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
const entity = "mantle.party.PartyClassificationAppl"
const view = "mantle.party.PartyClassificationAndAppl"

// A person's change of a party's classifications needs the right to change the party, as its contacts and settings do
// (PartyNotes.js requirePartyEdit), and one's own classes, which prices and policies read, party administration
// (CONTACT_ADMIN); Mantle's own services, which ask what they need, and a call with no user pass.
function requireEdit(partyId) {
    if (!personCall()) return
    ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js").requirePartyEdit(partyId)
    const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
    if (partyId === ec.user.userAccount?.partyId && !access.has("CONTACT_ADMIN") && !access.systemAdmin())
        denied("PERMISSION_DENIED", "Your own classification is set by party administration (CONTACT_ADMIN)")
}
function lockParty(partyId) {
    const party = ec.entity.find("mantle.party.Party").condition("partyId", partyId).forUpdate(true).one()
    if (!party || party.mergedToPartyId) denied("PARTY_UNAVAILABLE", "Choose an available party")
}
function typeOf(partyClassificationId) {
    const row = ec.entity.find("mantle.party.PartyClassification").condition("partyClassificationId", partyClassificationId).one()
    if (!row) denied("CLASSIFICATION_INVALID", "Choose an existing classification")
    return row.classificationTypeEnumId ?? null
}
// The periods of one schedule: a party's classifications of one type, or of one class when it has no type.
function periods(partyId, classificationTypeEnumId, partyClassificationId) {
    const query = ec.entity.find(view).condition("partyId", partyId)
    return classificationTypeEnumId
        ? query.condition("classificationTypeEnumId", classificationTypeEnumId)
        : query.condition("partyClassificationId", partyClassificationId)
}
const refusals = {
    stale: ["STALE_REVISION", "The classification changed. Reload before saving"],
    dates: ["CLASSIFICATION_DATES", "Check the dates of this classification"],
    overlap: ["CLASSIFICATION_OVERLAP", "Resolve overlapping periods of the same classification type first"]
}
const overlap = () => denied(...refusals.overlap)
function end(row, thruDate) {
    ec.service
        .sync()
        .name("update#" + entity)
        .parameters({partyClassificationApplId: row.partyClassificationApplId, thruDate})
        .call()
}

function assign({partyId, partyClassificationId, fromDate}) {
    requireEdit(partyId)
    lockParty(partyId)
    const at = fromDate ?? ec.user.nowTimestamp
    const type = typeOf(partyClassificationId)
    const current = periods(partyId, type, partyClassificationId).conditionDate("fromDate", "thruDate", at).limit(2).list()
    if (current.length > 1) overlap()
    if (current[0]?.partyClassificationId === partyClassificationId) return current[0].partyClassificationApplId
    if (current.length) end(current[0], at)
    // A cancelled period has no duration and never starts a new classification.
    const next = periods(partyId, type, partyClassificationId)
        .condition("fromDate", ">", at)
        .orderBy("fromDate")
        .list()
        .find(row => row.thruDate == null || ms(row.thruDate) > ms(row.fromDate))
    return ec.service
        .sync()
        .name("create#" + entity)
        .parameters({
            partyId,
            partyClassificationId,
            fromDate: at,
            thruDate: next?.fromDate ?? null
        })
        .call()?.partyClassificationApplId
}

function remove({partyId, partyClassificationId, partyClassificationApplId, fromDate}) {
    if (!partyClassificationApplId && !(partyId && partyClassificationId))
        denied("CLASSIFICATION_REQUIRED", "Choose a period or both a party and a classification")
    // Discover the owner before locking, then verify the selection again under the party lock.
    if (!partyId) {
        partyId = ec.entity.find(entity).condition("partyClassificationApplId", partyClassificationApplId).one()?.partyId
        if (!partyId) return
    }
    requireEdit(partyId)
    lockParty(partyId)
    const now = ec.user.nowTimestamp
    const query = ec.entity.find(entity).condition("partyId", partyId)
    if (partyClassificationApplId) query.condition("partyClassificationApplId", partyClassificationApplId)
    if (partyClassificationId) query.condition("partyClassificationId", partyClassificationId)
    if (fromDate != null) query.condition("fromDate", fromDate)
    if (!partyClassificationApplId && fromDate == null) query.conditionDate("fromDate", "thruDate", now)
    const selected = query.limit(2).list()
    if (selected.length > 1) overlap()
    const row = selected[0]
    if (!row) return
    const until = ms(row.fromDate) > ms(now) ? row.fromDate : now
    if (row.thruDate == null || ms(row.thruDate) > ms(until)) end(row, until)
}

// A period named by its ID must be the party's. Each field is a condition of its own, since one() with the whole key
// leaves out a map's other fields.
function selected({partyId, partyClassificationApplId}) {
    requireEdit(partyId)
    lockParty(partyId)
    const row = ec.entity
        .find(entity)
        .condition("partyId", partyId)
        .condition("partyClassificationApplId", partyClassificationApplId)
        .one()
    if (!row) denied("RECORD_UNAVAILABLE", "Choose a classification period of this party")
    return row
}
function correct(p) {
    const {partyClassificationApplId} = selected(p)
    const changes = {partyClassificationApplId}
    const given = Object.keys(p)
    if (p.fromDate != null) changes.fromDate = p.fromDate
    if (given.includes("thruDate")) changes.thruDate = p.thruDate || null
    ec.service
        .sync()
        .name("update#" + entity)
        .parameters(changes)
        .call()
}
function expire(p) {
    remove({partyId: p.partyId, partyClassificationApplId: selected(p).partyClassificationApplId})
}

// Corrections, generic entity services and merges all pass through the same rule.
// Ending a row at its exact start is the empty interval and occupies no time.
function guard(row, original) {
    lockParty(row.partyId)
    if (original && original.partyId !== row.partyId) {
        const former = ec.entity.find("mantle.party.Party").condition("partyId", original.partyId).disableAuthz().one()
        if (former?.mergedToPartyId !== row.partyId)
            denied("CLASSIFICATION_PARTY", "Only a party merge can transfer a classification")
    }
    const others = () => periods(row.partyId, typeOf(row.partyClassificationId), row.partyClassificationId).disableAuthz().list()
    guards.guard(null, null, entity, {partyId: row.partyId}, "partyClassificationApplId", row, original, {others, refusals})
}

// Used by the preview as well as merge#Parties, which already holds both party locks: the shared past stands, a
// current duplicate of the same class is folded, and any other current or future overlap of a schedule is refused
// (PeriodGuard.mergePeriods). The merge passes write to fold.
function checkMerge(toPartyId, fromPartyId, write = false) {
    const rows = Array.from(ec.entity.find(entity).disableAuthz().condition("partyId", "in", [toPartyId, fromPartyId]).list())
    const types = new Map()
    const schedule = row => {
        if (!types.has(row.partyClassificationId)) types.set(row.partyClassificationId, typeOf(row.partyClassificationId))
        return types.get(row.partyClassificationId) ?? "class:" + row.partyClassificationId
    }
    const same = (a, b) => a.partyClassificationId === b.partyClassificationId
    return guards.mergePeriods(rows, toPartyId, fromPartyId, schedule, same, overlap, write)
}

;({assign, remove, correct, expire, guard, checkMerge})
