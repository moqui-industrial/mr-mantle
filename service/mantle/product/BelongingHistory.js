// What happened to a belonging or at a place of a household, as one dated list, the latest first (BelongingServices.xml
// get#AssetHistory and get#FacilityHistory; mr-home plan/design-home-auto.md HA-HISTORY). The list is made of parts, each with a
// find of its own and its own right: who may not see a part is told nothing of it, not that it is left out. An entry has the day
// and not the time, as what a person did of a chore has everywhere.
//
// A part: {key, of (thing, place or both), permission (beside that of seeing things), source({assetId, here} or {facilityIds,
// here}), dress(rows, about)}. source answers {find: () => a new find with its conditions, date, id} (names of fields), with
// isGrouped when several rows are one entry, or null for nothing to find. dress answers an entry for each row, in order: a map
// with a kind of its own, or null for one that is not to be told. To add one, add it to PARTS: nothing else here knows them by
// name.
//
// The entries are in order by the moment, then by the key of the part, then by the id in it, and each page starts after the last
// entry of the one before. nextCursor names that entry by part and id, and its moment is read again here, so that no answer has a
// time. So entries of one moment are neither lost nor repeated, and what is added meanwhile moves none of them.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, ms} = lib
const {text, unique, rowsIn, enumText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const belongings = ec.resource.script("component://mr-mantle/service/mantle/product/BelongingAccess.js")
const {WITH_BOX, LEFT_BOX} = ec.resource.script("component://mr-mantle/service/mantle/product/Belongings.js")
const {ASSET, BOX, home, isGone} = belongings
const AUDIT = "moqui.entity.EntityAuditLog"
const TIMES = "mantle.work.chore.ChoreOccurrenceDetail"
const METER = "mantle.product.maintenance.AssetMeter"
const MOST = 100
const is = () => ec.entity.conditionFactory
const either = (...parts) => is().makeCondition(parts, "or")

// ===== the parts =====
// Rows of the log of one thing, by the fields that were changed
const logOf = (assetId, fields) =>
    find(AUDIT, {changedEntityName: ASSET, pkPrimaryValue: assetId})
        .condition("changedFieldName", "in", fields)
        .condition("changeId", "is-not-null", null)
const LOGGED = {date: "changedDate", id: "auditHistorySeqId"}
const placeNames = (ids, {all}) => Object.fromEntries(unique(ids).map(id => [id, belongings.placeName(all.get(id))]))
// A move from one place or box to another, by ids as the log has them. One that is there no more has no name
function moves(list, about) {
    const names = placeNames(
        list.flatMap(({from, to}) => [from.facilityId, to.facilityId]),
        about
    )
    const boxes = belongings.boxesById(list.flatMap(({from, to}) => [from.containerId, to.containerId]))
    const where = ({facilityId, containerId}) => ({
        facilityId: about.all.has(facilityId) ? facilityId : null,
        placeName: names[facilityId] || null,
        ...(boxes.has(containerId) ? {containerId, boxName: belongings.boxLabel(boxes.get(containerId))} : {})
    })
    return list.map(({from, to, ...more}) => ({...more, from: where(from), to: where(to)}))
}
// Where a thing was put: its place, its box, or both by one change
const movedThing = {
    key: "moved",
    of: "thing",
    source: ({assetId}) => ({
        find: () =>
            logOf(assetId, ["facilityId", "containerId"])
                .condition("changeOperation", "update")
                .condition(is().makeCondition("changeReason", "not-equals", LEFT_BOX, true)),
        date: "changedDate",
        id: "changeId",
        isGrouped: true
    }),
    dress(rows, about) {
        const logged = Array.from(
            logOf(about.assetId, ["facilityId", "containerId"])
                .condition(
                    "changeId",
                    "in",
                    rows.map(row => row.changeId)
                )
                .list()
        )
        return moves(
            rows.map(({changeId}) => {
                const [from, to] = [{}, {}]
                const mine = logged.filter(row => row.changeId === changeId)
                for (const {changedFieldName, oldValueText, newValueText} of mine) {
                    from[changedFieldName] = oldValueText
                    to[changedFieldName] = newValueText
                }
                return {
                    kind: "moved",
                    isPlaceChanged: mine.some(row => row.changedFieldName === "facilityId"),
                    isWithBox: mine.some(row => row.changeReason === WITH_BOX),
                    from,
                    to
                }
            }),
            about
        )
    }
}
// That it was added, stopped being the household's and came back
const ended = {
    key: "ended",
    of: "thing",
    source: ({assetId}) => ({
        find: () =>
            logOf(assetId, ["statusId"]).condition(
                either(
                    is().makeCondition("changeOperation", "equals", "create"),
                    is().makeCondition("newValueText", "equals", "AstDelivered"),
                    is().makeCondition("oldValueText", "equals", "AstDelivered")
                )
            ),
        ...LOGGED
    }),
    dress(rows, {assetId}) {
        const logged = Array.from(
            logOf(assetId, ["endReasonEnumId", "endedToName"])
                .condition(
                    "changeId",
                    "in",
                    rows.map(row => row.changeId)
                )
                .list()
        )
        // the day that it left is in the record, for as long as it is gone: of one before that the log has the day on which it
        // was said
        const record = one(ASSET, {assetId})
        const [last] = isGone(record)
            ? Array.from(
                  logOf(assetId, ["statusId"])
                      .condition("newValueText", "AstDelivered")
                      .orderBy("-changedDate,-auditHistorySeqId")
                      .limit(1)
                      .list()
              )
            : []
        return rows.map(({auditHistorySeqId, changeId, changeOperation, newValueText}) => {
            if (changeOperation === "create") return {kind: "added"}
            if (newValueText !== "AstDelivered") return {kind: "restored"}
            const given = name =>
                logged.find(row => row.changeId === changeId && row.changedFieldName === name)?.newValueText || null
            const endReasonEnumId = given("endReasonEnumId")
            return {
                ...{
                    kind: "retired",
                    endReasonEnumId,
                    endReasonText: enumText(endReasonEnumId) || null,
                    endedToName: given("endedToName")
                },
                endedDay:
                    auditHistorySeqId === last?.auditHistorySeqId ? lib.calendarDateText(record.actualEndOfLife) || null : null
            }
        })
    }
}
// What it cost, as that was corrected
const price = {
    key: "price",
    of: "thing",
    permission: "HOUSEHOLD_VALUE_VIEW",
    source: ({assetId}) => ({find: () => logOf(assetId, ["acquireCost"]), ...LOGGED}),
    dress: rows =>
        rows.map(({oldValueText, newValueText}) => ({
            kind: "price",
            fromAmount: oldValueText || null,
            toAmount: newValueText || null
        }))
}
const readings = {
    key: "reading",
    of: "thing",
    source: ({assetId}) => ({find: () => find(METER, {assetId}), date: "readingDate", id: "assetMeterId"}),
    dress(rows) {
        const meters = belongings.byKey(
            rowsIn("mantle.product.maintenance.ProductMeter", "productMeterId", unique(rows.map(row => row.productMeterId))),
            "productMeterId"
        )
        const typeOf = row => row.productMeterTypeId || meters.get(row.productMeterId)?.productMeterTypeId
        const types = belongings.byKey(
            rowsIn("mantle.product.maintenance.ProductMeterType", "productMeterTypeId", unique(rows.map(typeOf))),
            "productMeterTypeId"
        )
        return rows.map(row => ({
            kind: "reading",
            assetMeterId: row.assetMeterId,
            meterText: types.get(typeOf(row))?.description || null,
            meterValue: row.meterValue,
            meterUomId: meters.get(row.productMeterId)?.meterUomId || null,
            reasonText:
                row.readingReasonEnumId && row.readingReasonEnumId !== "AmrReading" ? enumText(row.readingReasonEnumId) : null
        }))
    }
}
// The chores that were done of it, or there. Who did one is told as the chore's own history tells it, to who sees all chores
const chores = {
    key: "chore",
    of: "both",
    permission: "CHORE_VIEW",
    source({assetId, facilityIds, here}) {
        const where = assetId ? {assetId} : {facilityId: facilityIds}
        const [[field, value]] = Object.entries(where)
        return {
            find: () =>
                find(TIMES, {organizationPartyId: here, outcomeEnumId: "ChoDone"})
                    .condition(field, Array.isArray(value) ? "in" : "equals", value)
                    .condition("doneDate", "is-not-null", null),
            date: "doneDate",
            id: "workEffortId"
        }
    },
    dress(rows, {all, facilityIds}) {
        const names = lib.partyNames(rows.map(row => row.doneByPartyId))
        return rows.map(row => ({
            kind: "chore",
            choreId: row.choreId,
            workEffortId: row.workEffortId,
            choreName: row.workEffortName || row.choreName,
            doneByName: row.doneByPartyId ? names[row.doneByPartyId] || ec.l10n.localize("Somebody") : null,
            ...(facilityIds ? {placeName: belongings.placeName(all.get(row.facilityId))} : {})
        }))
    }
}
// What came to a place, or to one inside it, and what left it. entityName: things, which are told of when they moved by
// themselves, or boxes, which are told of once with all that is in them (the log has no place of a new one, so none is told of as
// added). Of the log's rows of this place those of the household's own things are read, as another keeper's may have been here
const passing = (key, entityName, idField, {held, own, named}) => ({
    key,
    of: "place",
    source: about => ({
        find: () =>
            find(AUDIT, {changedEntityName: entityName, changedFieldName: "facilityId"})
                .condition(
                    either(...["oldValueText", "newValueText"].map(field => is().makeCondition(field, "in", about.facilityIds)))
                )
                .condition("changeOperation", "in", ["create", "update"])
                .condition(is().makeConditionExists(entityName, {pkPrimaryValue: idField}, held(about)))
                .condition(own()),
        ...LOGGED
    }),
    dress(rows, about) {
        const records = belongings.byKey(rowsIn(entityName, idField, unique(rows.map(row => row.pkPrimaryValue))), idField)
        const whats = rows.map(row => named(records.get(row.pkPrimaryValue), about))
        const list = rows.map(({changeOperation, oldValueText, newValueText}, at) => ({
            kind: changeOperation === "create" ? "added" : "moved",
            ...whats[at],
            from: {facilityId: oldValueText},
            to: {facilityId: newValueText}
        }))
        return moves(list, about).map((entry, at) => (whats[at] ? entry : null))
    }
})
const passingThings = passing("passed", ASSET, "assetId", {
    held: ({here}) => ({ownerPartyId: here}),
    own: () => is().makeCondition("changeReason", "not-equals", WITH_BOX, true),
    named: (row, {here}) =>
        belongings.isThing(row, here) ? {assetId: row.assetId, assetName: row.assetName || row.assetId} : null
})
const passingBoxes = passing("passedBox", BOX, "containerId", {
    // a box names nobody, and is its place's
    held: ({all}) => is().makeCondition("facilityId", "in", Array.from(all.keys())),
    own: () => null,
    named: row => ({containerId: row.containerId, boxName: belongings.boxLabel(row)})
})
const PARTS = [movedThing, ended, price, readings, chores, passingThings, passingBoxes]

// ===== the one list =====
// The entries of a part in order, read as they are asked for: peek() the next one or null, {at, id, row}; take() goes on. after:
// {at, isBefore (the part comes before the one that the last entry was of), id (the last entry, where it was of this part)}, or
// null for the newest
function stream({find: make, date, id, isGrouped = false}, after, size) {
    let [buffer, isMore, last] = [[], true, after]
    const fill = () => {
        const query = make()
            .useCache(false)
            .orderBy("-" + date + ",-" + id)
            .limit(size)
        if (isGrouped) query.selectFields(date + "," + id).distinct(true)
        if (last) {
            const at = new Date(last.at)
            const earlier = is().makeCondition(date, "less", at)
            const inMoment = more => is().makeCondition([is().makeCondition(date, "equals", at), more].filter(Boolean), "and")
            if (last.id) query.condition(either(earlier, inMoment(is().makeCondition(id, "less", last.id))))
            else query.condition(last.isBefore ? earlier : either(earlier, inMoment(null)))
        }
        buffer = Array.from(query.list(), row => ({at: ms(row[date]), id: row[id], row}))
        isMore = buffer.length === size
        if (buffer.length) last = buffer[buffer.length - 1]
    }
    return {
        peek() {
            if (!buffer.length && isMore) fill()
            return buffer[0] || null
        },
        take: () => buffer.shift()
    }
}
const badCursor = () => belongings.refuse("CURSOR_INVALID", "This list changed meanwhile. Open it again")
// The moment of the entry that a cursor names, by the find of its part alone: one of another record, or of a part that is not the
// user's, is none
function positionOf(cursor, parts) {
    const words = text(cursor)
    if (!words) return null
    const [key, id] = [words.slice(0, words.indexOf(":")), words.slice(words.indexOf(":") + 1)]
    const part = parts.find(each => each.key === key)
    const {find: make, date, id: idField} = part?.source || badCursor()
    const [row] = Array.from(make().condition(idField, "equals", id).limit(1).useCache(false).list())
    return row ? {key, id, at: ms(row[date])} : badCursor()
}
function pageOf(about, p) {
    const size = Math.min(MOST, Math.max(1, Number(p.pageSize) || 20))
    const kind = about.assetId ? "thing" : "place"
    const parts = PARTS.filter(
        part => [kind, "both"].includes(part.of) && (!part.permission || access.hasIn(part.permission, about.here))
    )
        .map(part => ({...part, source: part.source(about)}))
        .filter(part => part.source)
        .sort((a, b) => (a.key < b.key ? -1 : 1))
    const from = positionOf(p.cursor, parts)
    const streams = parts.map(part => ({
        part,
        rows: stream(
            part.source,
            from && {at: from.at, isBefore: part.key < from.key, id: part.key === from.key ? from.id : null},
            size + 1
        )
    }))
    // the newest of all parts, one after another; the parts are in order, so of one moment the first comes first
    const next = () =>
        streams.reduce((best, each) => {
            const [one, other] = [best?.rows.peek(), each.rows.peek()]
            return other && (!one || other.at > one.at) ? each : best
        }, null)
    const list = []
    let last = null
    while (list.length < size) {
        const taken = []
        for (let each = next(); each && taken.length < size - list.length; each = next())
            taken.push({part: each.part, ...each.rows.take()})
        if (!taken.length) break
        last = taken[taken.length - 1]
        list.push(...told(taken, about))
    }
    return {historyList: list, nextCursor: last && next() ? last.part.key + ":" + last.id : null}
}
// The entries in words, each part by one look at all of its own; those that are not to be told are left out
function told(taken, about) {
    const entries = new Map()
    for (const part of new Set(taken.map(each => each.part))) {
        const mine = taken.filter(each => each.part === part)
        part.dress(
            mine.map(each => each.row),
            about
        ).forEach((entry, at) => entries.set(mine[at], entry))
    }
    return taken
        .filter(each => entries.get(each))
        .map(each => ({entryId: each.part.key + ":" + each.id, day: zones.dayIn(each.at, about.zone), ...entries.get(each)}))
}
const aboutOf = (here, more) => ({here, all: belongings.places(here), zone: belongings.zoneOf(here), ...more})
// get#AssetHistory
function ofThing(p) {
    const here = home(p.organizationPartyId)
    return pageOf(aboutOf(here, {assetId: belongings.thing(p.assetId, here).assetId}), p)
}
// get#FacilityHistory: of the place and those inside it
function ofPlace(p) {
    const here = home(p.organizationPartyId)
    const about = aboutOf(here)
    const facilityId = text(p.facilityId)
    if (!about.all.has(facilityId)) belongings.missing()
    return pageOf({...about, facilityIds: belongings.inside(facilityId, about.all)}, p)
}

;({ofThing, ofPlace})
