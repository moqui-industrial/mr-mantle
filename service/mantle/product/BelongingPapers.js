// The papers of a household's things: a registration, an inspection, an insurance or another (BelongingServices.xml; mr-home
// plan/design-home-auto.md §7.1, §7.4, HA-PAPERS). Each is a row of AssetRegistration with a kind, which a business's has not
// (MaintenanceResourceServices.store#MaintenanceRegistration writes those). Its days are days as they are on the paper, whatever time it is where
// they live and wherever they move: fromDay and thruDay, as a chore has its own. fromDate and thruDate, the moments of a business's, are empty;
// a row that has those alone is read by the day that they are in where the household lives.
//
// One that is renewed stays as it was, and the new one names it (renewsAssetRegSeqId). Who is told that one ends: the person who drives the
// vehicle, where they see such things, else everybody who may change them; nobody for one that was renewed or ended.
//
// The files of a paper are the thing's own (RecordContent of the Asset), so who sees the thing reads them and nobody else, and
// AssetRegistrationContent says which are of which paper.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, uncheckedCall, given, ms} = lib
const {text, textOrNull, unique, yes, rowsIn, enumText} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const belongings = ec.resource.script("component://mr-mantle/service/mantle/product/BelongingAccess.js")
const meters = ec.resource.script("component://mr-mantle/service/mantle/product/BelongingMeters.js")
const writes = ec.resource.script("component://mr-mantle/service/mantle/product/Belongings.js")
const contacts = () => ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdContacts.js")
const content = () => ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
const {ASSET, L, refuse, hold, home} = belongings
const PAPER = "mantle.product.maintenance.AssetRegistration"
const FILE = "mantle.product.maintenance.AssetRegistrationContent"
const REGISTRATION = "ArtRegistration"
const is = () => ec.entity.conditionFactory

// ===== one paper =====
const keyOf = ({assetId, assetRegSeqId}) => ({assetId, assetRegSeqId})
// What paper it is: one that was written down with no kind, as a business's is, is a registration
const kindOfRow = row => row.registrationTypeEnumId || REGISTRATION
// The papers of a household's things, as a find
const papers = (here, conditions = {}) =>
    find(PAPER, conditions)
        .condition(is().makeConditionExists(ASSET, {assetId: "assetId"}, {ownerPartyId: here}))
        .useCache(false)
const textOf = (value, most = 255) => {
    const words = textOrNull(value)
    if (words && words.length > most) refuse("TEXT_TOO_LONG", "That text is too long")
    return words
}
const firstMoment = (day, here) => (day ? zones.dayStart(day, belongings.zoneOf(here)) : null)
const lastMoment = (day, here) => (day ? new Date(ms(firstMoment(lib.addDays(day, 1), here)) - 1) : null)
const dayOf = (value, words) => writes.dayOf(value, words)
// The first and the last day of a paper, {fromDay, thruDay}
const dayAt = (day, moment, zone) => lib.calendarDateText(day) || (moment == null ? null : zones.dayIn(moment, zone))
const daysOf = (row, zone) => ({
    fromDay: dayAt(row.fromDay, row.fromDate, zone),
    thruDay: dayAt(row.thruDay, row.thruDate, zone)
})
const kindOf = value => {
    const enumId = textOrNull(value)
    if (!enumId) refuse("KIND_REQUIRED", "Say what paper it is")
    if (find("moqui.basic.Enumeration", {enumId}).useCache(true).one()?.enumTypeId !== "AssetRegistrationType")
        refuse("CHOICE_UNAVAILABLE", "Choose one of those offered")
    return enumId
}
// The fields that p names, as they are written, beside those of the row
function fieldsOf(p, row, here) {
    const fields = {}
    const take = (name, field, read) => {
        if (given(p, name)) fields[field] = read(p[name])
    }
    if (!row || given(p, "registrationTypeEnumId")) fields.registrationTypeEnumId = kindOf(p.registrationTypeEnumId)
    take("registrationNumber", "registrationNumber", value => textOf(value))
    take("description", "description", value => textOf(value))
    take("fromDay", "fromDay", value => dayOf(value, "Give the first day of the paper as a date"))
    take("thruDay", "thruDay", value => dayOf(value, "Give the last day of the paper as a date"))
    if ("fromDay" in fields) fields.fromDate = null
    if ("thruDay" in fields) fields.thruDate = null
    take("providerPartyId", "providerPartyId", value => {
        const partyId = textOrNull(value)
        // one that it has already stays, though the household shares them no more
        if (partyId && partyId !== row?.providerPartyId && !contacts().isShared(partyId))
            refuse(
                "PROVIDER_UNAVAILABLE",
                "Choose a contact that the household shares. Everybody who sees this reads who it is with"
            )
        return partyId
    })
    const all = {...(row ? row.getMap() : {}), ...fields}
    if (kindOfRow(all) === REGISTRATION && !all.registrationNumber && !all.licenseNumber)
        refuse("NUMBER_REQUIRED", "Give the number of the registration")
    const {fromDay, thruDay} = daysOf(all, belongings.zoneOf(here))
    if (fromDay && thruDay && thruDay < fromDay) refuse("DATES_INVALID", "It cannot end before it starts")
    return fields
}
// A paper of a thing (its row, locked), for a change of it, as the user read it
function paperToChange(p, {assetId}) {
    const assetRegSeqId = text(p.assetRegSeqId)
    const row = assetRegSeqId ? one(PAPER, {assetId, assetRegSeqId}) : null
    if (!row) belongings.missing()
    return lib.lockRevision(PAPER, {assetId, assetRegSeqId}, p.expectedRevision, nameOf(row), belongings.revisionOf)
}
const nameOf = row => row.description || enumText(kindOfRow(row))
const answer = (key, more = {}) => ({...keyOf(key), revision: belongings.revisionOf(one(PAPER, keyOf(key))), ...more})
const renewalOf = (assetId, assetRegSeqId) =>
    Array.from(find(PAPER, {assetId, renewsAssetRegSeqId: assetRegSeqId}).useCache(false).limit(1).list())[0] || null
const sameKind = (row, kind) =>
    kindOfRow(row) === kind || refuse("KIND_MISMATCH", "A paper renews one of its own kind alone. This is another kind")
// The paper that a new one goes on from: one of the same thing and of the same kind, that none goes on from yet
function renewed(value, assetId, kind) {
    const assetRegSeqId = textOrNull(value)
    if (!assetRegSeqId) return null
    sameKind(one(PAPER, {assetId, assetRegSeqId}) || belongings.missing(), kind)
    if (renewalOf(assetId, assetRegSeqId)) refuse("ALREADY_RENEWED", "Somebody has renewed this already. Look at it again")
    return assetRegSeqId
}
// store#AssetPaper
function store(p) {
    const here = hold(p.organizationPartyId)
    const isNew = !text(p.assetRegSeqId)
    const operationKey = writes.keyOf(p.operationKey)
    const earlier = isNew && operationKey ? Array.from(papers(here, {operationKey}).limit(1).list())[0] : null
    if (earlier) return answer(earlier, {isNew: true, alreadyApplied: true})
    const thing = meters.thingToChange(p.assetId, here)
    const {assetId} = thing
    const row = isNew ? null : paperToChange(p, thing)
    const fields = fieldsOf(p, row, here)
    if (isNew) fields.renewsAssetRegSeqId = renewed(p.renewsAssetRegSeqId, assetId, kindOfRow(fields))
    // one that renews another or is renewed stays what it is
    else if (row.renewsAssetRegSeqId || renewalOf(assetId, row.assetRegSeqId))
        sameKind(row, kindOfRow({...row.getMap(), ...fields}))
    // one that gets another last day is not over after all
    if (row?.isEnded === "Y" && given(p, "thruDay")) fields.isEnded = null
    const assetRegSeqId = row
        ? row.assetRegSeqId
        : // the day it was written down, by which the history of the thing has it
          uncheckedCall("create#" + PAPER, {assetId, operationKey, registrationDate: ec.user.nowTimestamp, ...fields})
              .assetRegSeqId
    if (row && Object.keys(fields).length) uncheckedCall("update#" + PAPER, {assetId, assetRegSeqId, ...fields})
    const paper = {assetId, assetRegSeqId}
    if (text(p.removeContentId)) {
        if (!one(FILE, {...paper, recordContentId: text(p.removeContentId)})) belongings.missing()
        removeFiles(paper, [text(p.removeContentId)])
    }
    if (p.paperFile) {
        const recordContentId = content().create(ASSET, assetId, {
            contentTypeEnumId: "AcntAssetDocument",
            contentFile: p.paperFile
        })
        uncheckedCall("create#" + FILE, {...paper, recordContentId})
    }
    noteBeside(paper)
    return answer(paper, {isNew, alreadyApplied: false})
}
const noteBeside = ({assetId, assetRegSeqId}) => meters.noteBeside(assetId, {assetRegSeqId})
// Takes files of a paper away (ids), which came with it: those of the thing that are there still and that nothing protects
function removeFiles(paper, recordContentIds) {
    for (const recordContentId of recordContentIds) {
        uncheckedCall("delete#" + FILE, {...paper, recordContentId})
        const file = content().one(ASSET, paper.assetId, recordContentId)
        if (file) writes.removeFile(file)
    }
}
const filesOf = paper => Array.from(find(FILE, keyOf(paper)).useCache(false).list(), row => row.recordContentId)
// end#AssetPaper: it is over on a day and is not renewed, as an insurance that was given up
function end(p) {
    const here = hold(p.organizationPartyId)
    const row = paperToChange(p, meters.thingToChange(p.assetId, here))
    const day = dayOf(p.endedDay, "Give the day as a date") || belongings.today(here)
    const {fromDay, thruDay} = daysOf(row, belongings.zoneOf(here))
    if (fromDay && day < fromDay) refuse("DATES_INVALID", "It cannot end before it starts")
    // one that was over before stays so
    const isOver = !!thruDay && thruDay <= day
    uncheckedCall("update#" + PAPER, {...keyOf(row), isEnded: "Y", ...(isOver ? {} : {thruDay: day, thruDate: null})})
    noteBeside(row)
    return answer(row)
}
// delete#AssetPaper: one that was written down by mistake, with its files. What it went on from is as it was before
function remove(p) {
    const here = hold(p.organizationPartyId)
    const row = paperToChange(p, meters.thingToChange(p.assetId, here))
    if (renewalOf(row.assetId, row.assetRegSeqId))
        refuse("PAPER_IN_USE", "Another one renews this, so it stays. Take that one away first")
    removeFiles(keyOf(row), filesOf(row))
    uncheckedCall("delete#" + PAPER, keyOf(row))
    noteBeside(row)
    return keyOf(row)
}

// ===== papers as they are read =====
const MOST_DAYS = 400
// How long one that is over is told of, whatever was asked of the days before
const DAYS_AFTER = 30
// Who is told that a paper of these things ends: a Map of assetId to the people (parties)
function hearersOf(assetIds, here) {
    const access = ec.resource.script("component://mr-mantle/service/mantle/work/MaintenanceAccess.js")
    const those = permission => unique(access.holders(here, permission).map(account => account.partyId))
    const see = new Set(those(belongings.VIEW))
    const others = those(belongings.EDIT).filter(partyId => see.has(partyId))
    const drivers = writes.personsOf(assetIds, writes.OPERATOR, here)
    return new Map(
        assetIds.map(assetId => {
            const partyId = drivers.get(assetId)
            return [assetId, see.has(partyId) ? [partyId] : others]
        })
    )
}
// find#AssetPapers: of one thing all, the one that lasts longest first; or of all things of the household those that end within so many
// days or ended in the last DAYS_AFTER, and were neither renewed nor ended
function findPapers(p) {
    const here = home(p.organizationPartyId)
    const [assetId, asked] = [text(p.assetId), text(p.endsWithinDays)]
    const today = belongings.today(here)
    if (!assetId && !asked) refuse("RECORD_REQUIRED", "Choose a thing, or within how many days a paper ends")
    const query = papers(here)
    if (assetId) query.condition("assetId", belongings.thing(assetId, here).assetId)
    if (asked) {
        const days = Number(asked)
        if (!Number.isInteger(days) || days < 0 || days > MOST_DAYS) refuse("VALUE_INVALID", "Give the days as a whole number")
        const [first, last] = [lib.addDays(today, -DAYS_AFTER), lib.addDays(today, days)]
        const all = (...parts) => is().makeCondition(parts, "and")
        query
            .condition(
                is().makeCondition(
                    [
                        all(
                            is().makeCondition("thruDay", "greater-equals", first),
                            is().makeCondition("thruDay", "less-equals", last)
                        ),
                        all(
                            is().makeCondition("thruDay", "is-null", null),
                            is().makeCondition("thruDate", "greater-equals", firstMoment(first, here)),
                            is().makeCondition("thruDate", "less-equals", lastMoment(last, here))
                        )
                    ],
                    "or"
                )
            )
            .condition(is().makeCondition("isEnded", "not-equals", "Y", true))
            .condition(
                is().makeConditionExists(
                    ASSET,
                    {assetId: "assetId"},
                    is().makeCondition("statusId", "not-in", belongings.LEFT, true)
                )
            )
            .orderBy("assetId,assetRegSeqId")
    } else query.orderBy("-assetRegSeqId")
    const found = Array.from(query.list())
    const assetIds = unique(found.map(row => row.assetId))
    const renewals = new Set(
        Array.from(
            rowsIn(PAPER, "assetId", assetIds),
            row => row.renewsAssetRegSeqId && row.assetId + "|" + row.renewsAssetRegSeqId
        )
    )
    const isRenewed = row => renewals.has(row.assetId + "|" + row.assetRegSeqId)
    const rows = asked ? found.filter(row => !isRenewed(row)) : found
    const hearers = hearersOf(assetIds, here)
    const me = ec.user.userAccount?.partyId
    const mine = yes(p.isForMe) ? rows.filter(row => hearers.get(row.assetId).includes(me)) : rows
    const paperList = dressed(mine, here, today).map((row, at) => ({
        ...row,
        isRenewed: isRenewed(mine[at]),
        hearerPartyIds: hearers.get(row.assetId),
        isForMe: hearers.get(row.assetId).includes(me)
    }))
    const byDay = (a, b) => order(a.thruDay).localeCompare(order(b.thruDay))
    paperList.sort(asked ? byDay : (a, b) => byDay(b, a))
    return {paperList, mayEdit: belongings.mayEdit(here)}
}
// one with no last day goes on
const order = day => day || "9999"
function dressed(rows, here, today) {
    if (!rows.length) return []
    const zone = belongings.zoneOf(here)
    const assetIds = unique(rows.map(row => row.assetId))
    const things = belongings.byKey(rowsIn(ASSET, "assetId", assetIds), "assetId")
    const shared = contacts().sharedOf(rows.map(row => row.providerPartyId))
    const names = lib.partyNames(Array.from(shared))
    const links = Array.from(rowsIn(FILE, "assetId", assetIds))
    const files = belongings.byKey(
        Array.from(content().findMany(ASSET, assetIds).orderBy("contentDate,recordContentId").list()),
        "recordContentId"
    )
    return rows.map(row => {
        const {fromDay, thruDay} = daysOf(row, zone)
        return {
            ...lib.pick(row, ["assetId", "assetRegSeqId", "renewsAssetRegSeqId"]),
            registrationTypeEnumId: kindOfRow(row),
            assetName: things.get(row.assetId)?.assetName || row.assetId,
            kindText: enumText(kindOfRow(row)),
            description: row.description || null,
            registrationNumber: row.registrationNumber || row.licenseNumber || null,
            // one that the household shares no more is not named
            providerPartyId: shared.has(row.providerPartyId) ? row.providerPartyId : null,
            providerName: shared.has(row.providerPartyId) ? names[row.providerPartyId] : null,
            ...{fromDay, thruDay},
            daysLeft: thruDay ? Math.round((Date.parse(thruDay) - Date.parse(today)) / 86400000) : null,
            isOver: !!thruDay && thruDay < today,
            isEnded: row.isEnded === "Y",
            fileList: links
                .filter(link => link.assetId === row.assetId && link.assetRegSeqId === row.assetRegSeqId)
                .map(link => files.get(link.recordContentId))
                .filter(Boolean)
                .map(file => ({recordContentId: file.recordContentId, fileName: text(file.contentLocation).split("/").pop()})),
            revision: belongings.revisionOf(row)
        }
    })
}

;({PAPER, store, end, remove, findPapers, dressed})
