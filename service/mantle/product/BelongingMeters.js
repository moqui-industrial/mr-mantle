// The meters of a household's things and what they read (BelongingServices.xml; mr-home plan/design-home-auto.md §7.1, §10.2, HA-METER).
// A household has no catalog product that says which meter a car has, so the thing says it itself (AssetMeterSetting): an odometer in miles or
// kilometers, or the hours of an engine. Readings are written by MaintenanceResources.js recordMeter alone (record#MaintenanceMeter), which has
// the unit and the check from there; here is what a household asks of it: a reading has a day, and is told in its words.
//
// Of a day the readings are in the order of what they say, as somebody writes them down later: each gets a moment of its day between those
// it fits between. On a day on which the meter was set back there are two orders, before that and after it. What is found wrong is changed or taken away by who may change the thing, but not one that belongs to a repair or to fuel,
// which is changed there.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, uncheckedCall, given, ms} = lib
const {text, textOrNull, unique, yes, blank, rowsIn, enumText} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const belongings = ec.resource.script("component://mr-mantle/service/mantle/product/BelongingAccess.js")
const resources = ec.resource.script("component://mr-mantle/service/mantle/product/MaintenanceResources.js")
const energy = ec.resource.script("component://mr-mantle/service/mantle/product/EnergyUse.js")
const writes = () => ec.resource.script("component://mr-mantle/service/mantle/product/Belongings.js")
const {L, refuse, hold, home, isGone} = belongings
const METER = "mantle.product.maintenance.AssetMeter"
const SETTING = "mantle.product.maintenance.AssetMeterSetting"
const MODEL = "mantle.product.maintenance.ProductMeter"
const TYPE = "mantle.product.maintenance.ProductMeterType"
const ENTRY = "mantle.product.maintenance.AssetEnergyEntry"
const LAST = "mantle.product.maintenance.AssetMeterLastDate"
const AUDIT = "moqui.entity.EntityAuditLog"
const RESET = "AmrReset"
const [ODOMETER, HOURS] = ["PdMtrOdometer", "PdMtrMotorTime"]
// The units that a thing's own meter reads in, each with its type
const UNITS = {LEN_mi: ODOMETER, LEN_km: ODOMETER, TF_hr: HOURS}

// ===== vehicles =====
// What is a vehicle, by its kind, and the meter that one has from the start where nothing is said of it: a distance, the hours of its engine,
// or none
const VEHICLES = {
    AsClsPassengerVeh: ODOMETER,
    AsClsTruck: ODOMETER,
    AsClsMotorcycle: ODOMETER,
    AsClsCamper: ODOMETER,
    AsClsBoat: HOURS,
    AsClsTractor: HOURS,
    AsClsTrailer: null,
    AsClsBicycle: null
}
const isVehicle = classEnumId => Object.hasOwn(VEHICLES, classEnumId || "")
const unitSystemOf = here => one("mantle.party.HouseholdProfile", {organizationPartyId: here})?.unitSystemEnumId || "HusMetric"
// The unit of the meter that a thing of this kind has from the start, or null
function firstUnit(classEnumId, here) {
    const type = VEHICLES[classEnumId || ""]
    if (!type) return null
    return type === HOURS ? "TF_hr" : energy.unitsOf(unitSystemOf(here)).distanceUomId
}

// ===== the meters of things =====
const byType = (a, b) => (a.productMeterTypeId === ODOMETER ? 0 : 1) - (b.productMeterTypeId === ODOMETER ? 0 : 1)
// The meters of these things (rows of Asset): a Map of assetId to [{productMeterId, productMeterTypeId, meterText, meterUomId, isCumulative, revision}],
// an odometer first; revision is of its own setting (store#AssetMeterSetting), and null of a product's meter. Of one with a catalog product that has meters they are the product's
function metersOf(things) {
    const settings = rowsIn(SETTING, "assetId", unique(things.map(row => row.assetId)))
    const models = rowsIn(MODEL, "productId", unique(things.map(row => row.productId).filter(Boolean)))
    const typeIds = unique([...settings, ...models].map(row => row.productMeterTypeId).filter(Boolean))
    const names = belongings.byKey(rowsIn(TYPE, "productMeterTypeId", typeIds), "productMeterTypeId")
    const told = row => ({
        productMeterId: row.productMeterId || null,
        productMeterTypeId: row.productMeterTypeId,
        meterText: names.get(row.productMeterTypeId)?.description ? L(names.get(row.productMeterTypeId).description) : null,
        meterUomId: row.meterUomId || null,
        isCumulative: row.isCumulative === "Y",
        revision: row.productMeterId ? null : belongings.revisionOf(row)
    })
    return new Map(
        things.map(({assetId, productId}) => {
            const ofModel = productId ? models.filter(row => row.productId === productId) : []
            const rows = ofModel.length ? ofModel : settings.filter(row => row.assetId === assetId)
            return [assetId, Array.from(rows, told).sort(byType)]
        })
    )
}
// None where there is no thing
const metersOfThing = row => (row ? metersOf([row]).get(row.assetId) : [])
const readingsOf = (assetId, {productMeterId, productMeterTypeId}) => {
    const query = find(METER, {assetId}).useCache(false)
    return productMeterId
        ? query.condition("productMeterId", productMeterId)
        : query.condition("productMeterId", "is-null", null).condition("productMeterTypeId", productMeterTypeId)
}
const lastOf = (assetId, meter) =>
    Array.from(readingsOf(assetId, meter).orderBy("-readingDate,-assetMeterId").limit(1).list())[0] || null
// The last reading of each meter of these things, read for all of them at once: a function of a thing (its id) and a meter of it
function lastsOf(assetIds) {
    const dates = Array.from(rowsIn(LAST, "assetId", assetIds))
    const moments = unique(dates.map(row => ms(row.lastReadingDate))).map(at => new Date(at))
    const keyOf = (assetId, {productMeterId, productMeterTypeId}) =>
        [assetId, productMeterId ? "" : productMeterTypeId, productMeterId || ""].join("|")
    const rows = new Map()
    if (moments.length)
        for (const row of find(METER)
            .condition("assetId", "in", assetIds)
            .condition("readingDate", "in", moments)
            .orderBy("readingDate,assetMeterId")
            .useCache(false)
            .list())
            rows.set(keyOf(row.assetId, row), row)
    return (assetId, meter) => rows.get(keyOf(assetId, meter)) || null
}
// Those meters as a page shows them, with the last reading of each. lastIn: lastsOf, where there are several things
function dressedMeters(assetId, meters, zone, lastIn = lastOf) {
    return meters.map(meter => {
        const last = lastIn(assetId, meter)
        return {...meter, lastValue: last?.meterValue ?? null, lastDay: last ? zones.dayIn(last.readingDate, zone) : null}
    })
}
// The meter of a thing that is read: that of the type named, or its first
function meterOf(row, productMeterTypeId) {
    const meters = metersOfThing(row)
    const type = text(productMeterTypeId)
    const meter = type ? meters.find(each => each.productMeterTypeId === type) : meters[0]
    return meter || refuse("METER_UNAVAILABLE", "This has no meter to read. Say first what it counts")
}

// ===== which meter a thing has =====
const isRead = (assetId, productMeterTypeId) => Array.from(readingsOf(assetId, {productMeterTypeId}).limit(1).list()).length > 0
const settingsOf = assetId => Array.from(find(SETTING, {assetId}).useCache(false).list()).sort(byType)
const keepsMeter = () =>
    refuse(
        "METER_IN_USE",
        "Its readings are in the unit it has, so that stays. Take the readings away first, or leave it as it is"
    )
function endSetting({assetId, productMeterTypeId}) {
    if (isRead(assetId, productMeterTypeId)) keepsMeter()
    uncheckedCall("delete#" + SETTING, {assetId, productMeterTypeId})
}
function putSetting(assetId, productMeterTypeId, values) {
    const was = one(SETTING, {assetId, productMeterTypeId})
    if (!was) return void uncheckedCall("create#" + SETTING, {assetId, productMeterTypeId, isCumulative: "Y", ...values})
    if (values.meterUomId !== was.meterUomId && isRead(assetId, productMeterTypeId)) keepsMeter()
    uncheckedCall("update#" + SETTING, {assetId, productMeterTypeId, ...values})
}
const unitOf = value => {
    const meterUomId = textOrNull(value)
    if (meterUomId && !Object.hasOwn(UNITS, meterUomId)) refuse("CHOICE_UNAVAILABLE", "Choose one of those offered")
    return meterUomId
}
const hasModelMeter = ({productId}) => !!productId && Number(find(MODEL, {productId}).count()) > 0
// The one meter that a form asks for with the thing (its row), by its unit: another, or none. Whether anything changed
function setMeter(row, value) {
    const meterUomId = unitOf(value)
    const {assetId} = row
    const [first] = settingsOf(assetId)
    if ((first?.meterUomId || null) === meterUomId) return false
    if (hasModelMeter(row)) refuse("METER_UNAVAILABLE", "Its model says which meter it has")
    if (first && UNITS[meterUomId] !== first.productMeterTypeId) endSetting(first)
    if (meterUomId) putSetting(assetId, UNITS[meterUomId], {meterUomId})
    return true
}
// The thing for a change about it, locked, and the household's still
function thingToChange(assetId, here) {
    const row = belongings.lockThing(belongings.thing(assetId, here).assetId, here)
    if (isGone(row)) refuse("NOT_OURS", "It is no longer the household's. Bring it back first")
    return row
}
// store#AssetMeterSetting: one meter of a thing, as a second beside its first
function storeSetting(p) {
    const here = hold(p.organizationPartyId)
    const row = thingToChange(p.assetId, here)
    const {assetId} = row
    const meterUomId = unitOf(p.meterUomId)
    const productMeterTypeId = textOrNull(p.productMeterTypeId) || UNITS[meterUomId] || null
    if (![ODOMETER, HOURS].includes(productMeterTypeId) || (meterUomId && UNITS[meterUomId] !== productMeterTypeId))
        refuse("CHOICE_UNAVAILABLE", "Choose one of those offered")
    if (hasModelMeter(row)) refuse("METER_UNAVAILABLE", "Its model says which meter it has")
    const key = {assetId, productMeterTypeId}
    const was = one(SETTING, key)
    const isRemoved = yes(p.isRemoved)
    if (!isRemoved && !meterUomId) refuse("UNIT_REQUIRED", "Choose what it counts in")
    const values = {
        meterUomId,
        ...(given(p, "isCumulative") && !blank(p.isCumulative) ? {isCumulative: yes(p.isCumulative) ? "Y" : "N"} : {})
    }
    const answer = () => ({...key, revision: belongings.revisionOf(one(SETTING, key))})
    if (isRemoved && !was) return {...key, revision: null}
    // the same said twice, as by a second press, changes nothing; any other change is of the meter as it was read
    if (was && !isRemoved && Object.keys(values).every(name => was[name] === values[name])) return answer()
    if (was) lib.lockRevision(SETTING, key, p.expectedRevision, L("The meter"), belongings.revisionOf)
    if (isRemoved) endSetting(was)
    else putSetting(assetId, productMeterTypeId, values)
    // a form of the thing that was opened before finds it changed, and who added the thing does not take it back under somebody else's meter
    uncheckedCall("update#" + belongings.ASSET, {assetId, besideDate: ec.user.nowTimestamp})
    noteBeside(assetId, isRemoved ? {meterUomId: null} : values)
    return isRemoved ? {...key, revision: null} : answer()
}

// ===== readings =====
const valueText = value => ec.l10n.format(value, "#,##0.###")
function numberOf(value, words) {
    let number = null
    try {
        number = blank(value) ? null : toDecimal(typeof value === "string" ? value.trim() : value)
    } catch (_) {
        // told below
    }
    if (!number || number.compare(0) < 0 || number.compare(1000000000) >= 0) refuse("VALUE_INVALID", words)
    return number
}
const readingValue = value => numberOf(value, "Give the reading as a number")
function dayOf(value, here) {
    const today = belongings.today(here)
    const day = lib.calendarDateText(textOrNull(value)) || today
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || lib.addDays(day, 0) !== day) refuse("DATE_INVALID", "Give the day as a date")
    if (day > today) refuse("DATE_FUTURE", "Give today or an earlier day")
    return day
}
// The moments (taken: [{at, value, isReset}]) that are on a day, in order
function onDay(day, here, taken) {
    const [start, end] = boundsOf(day, here)
    return taken.filter(({at}) => at >= start && at < end).sort((a, b) => a.at - b.at)
}
const boundsOf = (day, here) => [day, lib.addDays(day, 1)].map(each => ms(zones.dayStart(each, belongings.zoneOf(here))))
// A moment for one more on a day, after so many of those that it has (there, in order). Today's last is now
function momentAfter(day, here, there, after) {
    const now = ms(ec.user.nowTimestamp)
    const [start, end] = boundsOf(day, here)
    if (after === there.length && day === belongings.today(here)) return new Date(Math.max(now, (there[after - 1]?.at ?? 0) + 1))
    const [low, high] = [there[after - 1]?.at ?? start, there[after]?.at ?? Math.min(end, now)]
    return new Date(Math.floor((low + high) / 2))
}
// A moment of a day for one more among those that are taken: after those that say as much or less, and before the first that says more; with
// no value, after all
function momentIn(day, here, taken, value = null) {
    const there = onDay(day, here, taken)
    const next = value == null ? -1 : there.findIndex(each => each.value != null && value.compare(each.value) < 0)
    return momentAfter(day, here, there, next < 0 ? there.length : next)
}
// The readings of a meter as moments; exceptId: one that is to go (an AssetMeter), or none
const momentsOf = (assetId, meter, exceptId = null) =>
    Array.from(readingsOf(assetId, meter).list())
        .filter(row => row.assetMeterId !== exceptId)
        .map(row => ({
            ...{at: ms(row.readingDate), value: row.meterValue},
            isReset: row.readingReasonEnumId === RESET
        }))
// On a day on which a counting meter was set back, where one more is right: before that, as the last that the old one read, or after it. The one
// place that it fits, or null where that day has no such reading or it fits nowhere. Where it fits both, isBefore (Y or N) says which, or it is asked
function momentBesideReset(day, here, taken, value, isBefore) {
    const there = onDay(day, here, taken)
    const resets = there.flatMap((each, at) => (each.isReset ? [at] : []))
    if (!resets.length) return null
    const [start, end] = boundsOf(day, here)
    const inOrder = Array.from(taken).sort((a, b) => a.at - b.at)
    const [before, after] = [inOrder.filter(({at}) => at < start).pop(), inOrder.find(({at}) => at >= end)]
    const isLeast = each => each?.value == null || value.compare(each.value) >= 0
    const isMost = each => each?.value == null || each.isReset || value.compare(each.value) <= 0
    // each part of the day, from one setting back to the next
    const places = [0, ...resets].flatMap((from, part) => {
        const to = resets[part] ?? there.length
        const more = there.slice(from, to).findIndex(each => !isLeast(each))
        const place = more < 0 ? to : from + more
        // less than all that the old one ever said is the new one's, whatever there was before
        const isAbove = place > from || (part === 0 && (before ? isLeast(before) : to === 0))
        const isBelow = place < to || part < resets.length || isMost(after)
        return isAbove && isBelow ? [place] : []
    })
    if (!places.length) return null
    if (places.length > 1 && blank(isBefore))
        refuse(
            "READING_UNCLEAR",
            "The meter was new or was set back on that day. Say whether it read this before that or after it"
        )
    return momentAfter(day, here, there, yes(isBefore) ? places[0] : places[places.length - 1])
}
// What a counting meter cannot have read then, in words: less than before, with no reason why, or more than it did after. lowerWords: what
// another form says of the first
const LOWER = "On ${day} it read ${value} already. If this is right, say why it is less now"
function requireFits(assetId, meter, value, at, here, isReset, {lowerWords = LOWER, exceptId = null} = {}) {
    if (!meter.isCumulative) return false
    const {before, after} = resources.readingsAround(assetId, meter, at, exceptId)
    const told = row => ({
        value: valueText(row.meterValue),
        day: ec.l10n.format(row.readingDate, ec.l10n.localize("MMM d, yyyy"), null, belongings.zoneOf(here))
    })
    if (after?.meterValue != null && after.readingReasonEnumId !== RESET && value.compare(after.meterValue) > 0)
        refuse(
            "READING_HIGHER",
            "On ${day} it read ${value}, which is less than that. Look at the day and the number",
            told(after)
        )
    const isLower = before?.meterValue != null && value.compare(before.meterValue) < 0
    if (isLower && !isReset) refuse("READING_LOWER", lowerWords, told(before))
    return isLower
}
function reasonOf(reason) {
    const words = textOrNull(reason)
    return words && words.length > 255 ? refuse("TEXT_TOO_LONG", "That text is too long") : words
}
const typed = ({productMeterId, productMeterTypeId}) => (productMeterId ? {productMeterId} : {productMeterTypeId})
// Where one more reading of a thing (its row) on a day goes, {readingDate, words, isReset}, or the refusal of it. reason: why a counting meter does
// not go on from what it said, which is that it is another one or was set back, whether it says less now or more. ifLower: that reason where it
// says less alone. isBeforeReset: momentBesideReset; exceptId: a reading that it takes the place of
function placeOf(row, meter, {value, day, reason, ifLower, isBeforeReset, lowerWords, exceptId = null}, here) {
    const {assetId} = row
    const taken = momentsOf(assetId, meter, exceptId)
    const plain = () => {
        const beside = meter.isCumulative ? momentBesideReset(day, here, taken, value, isBeforeReset) : null
        if (beside) return beside
        const fits = momentIn(day, here, taken, value)
        // less today than there ever was is a slip, or the meter was set back, and no first reading that was forgotten
        const isLeast = day === belongings.today(here) && taken.length > 0 && !taken.some(({at}) => at < ms(fits))
        return isLeast ? momentIn(day, here, taken) : fits
    }
    let words = reasonOf(reason)
    let readingDate = words ? momentIn(day, here, taken) : plain()
    if (!words && ifLower && requireFits(assetId, meter, value, readingDate, here, true, {exceptId})) {
        words = ifLower
        readingDate = momentIn(day, here, taken)
    }
    const isReset = meter.isCumulative && !!words
    requireFits(assetId, meter, value, readingDate, here, isReset, {lowerWords, exceptId})
    return {readingDate, words, isReset}
}
// Writes one reading of a thing (its row) on a day, as placeOf takes it: {assetMeterId, readingDate}. workEffortId: the work that it was read in
function write(row, meter, {workEffortId = null, ...said}, here) {
    const {readingDate, words, isReset} = placeOf(row, meter, said, here)
    return resources.execute("recordMeter", {
        ...{assetId: row.assetId, meterValue: said.value, readingDate, workEffortId, ...typed(meter)},
        ...(words ? {changeReason: words} : {}),
        ...(isReset ? {readingReasonEnumId: RESET} : {})
    })
}
// Puts the number of a reading right. reason: as of a new one; why: what the log keeps where there is none
function correct(row, meter, reading, value, {reason, why}, here) {
    const {assetMeterId} = reading
    const words = reasonOf(reason)
    const isSetBack = meter.isCumulative && !!words
    requireFits(row.assetId, meter, value, reading.readingDate, here, isSetBack || reading.readingReasonEnumId === RESET)
    resources.execute("recordMeter", {
        ...{assetId: row.assetId, assetMeterId, meterValue: value, ...typed(meter)},
        ...{readingReasonEnumId: "AmrCorrection", changeReason: words || why, isSetBack}
    })
    // the log has the reason with a number that changed
    if (isSetBack && reading.meterValue != null && value.compare(reading.meterValue) === 0)
        writes().note(METER, assetMeterId, {readingReasonEnumId: RESET}, {changeReason: words})
}
// Somebody did something about a thing that is a record beside it: its log says so, by which who added it does not take it back under that
const noteBeside = (assetId, values) => writes().note(belongings.ASSET, assetId, values)
const ofEntries = assetMeterIds => new Set(Array.from(rowsIn(ENTRY, "assetMeterId", assetMeterIds), row => row.assetMeterId))
// A reading of a thing of the household, for a change of it, as the user read it
function readingToChange(p, row) {
    const assetMeterId = text(p.assetMeterId)
    const reading = assetMeterId ? one(METER, {assetMeterId}) : null
    if (!reading || reading.assetId !== row.assetId) belongings.missing()
    return lib.lockRevision(METER, {assetMeterId}, p.expectedRevision, L("This reading"), belongings.revisionOf)
}
function requireAlone(reading) {
    if (ofEntries([reading.assetMeterId]).size) refuse("READING_IN_USE", "It was written down with fuel. Change it there")
}
function requireFree(reading) {
    requireAlone(reading)
    if (reading.workEffortId || reading.assetMaintenanceId)
        refuse("READING_IN_USE", "It was read as something was repaired or serviced, so it stays. Its number can be put right")
}
const readingAnswer = (assetMeterId, here, more = {}) => {
    const row = one(METER, {assetMeterId})
    return {
        assetMeterId,
        readingDay: zones.dayIn(row.readingDate, belongings.zoneOf(here)),
        revision: belongings.revisionOf(row),
        ...more
    }
}
// What the log keeps of a change that says no reason
const [CORRECTED, WITH_FUEL] = ["Corrected", "Changed with its fuel"]
// Why a reading (its row) started the meter anew, by the log; null for one that did not
function resetReasonOf(reading) {
    if (reading?.readingReasonEnumId !== RESET) return null
    const [said] = Array.from(
        find(AUDIT, {changedEntityName: METER, pkPrimaryValue: reading.assetMeterId})
            .condition("changeReason", "is-not-null", null)
            .condition("changeReason", "not-in", [CORRECTED, WITH_FUEL])
            .orderBy("-changedDate,-auditHistorySeqId")
            .limit(1)
            .list()
    )
    return said?.changeReason || "The meter is new or was set back"
}
// What a form says of a reading beside its number and its day. old: the one that it takes the place of, on another day: where that started the
// meter anew this one does too, with no reason said again
const saidOf = ({reason, isBeforeReset}, old = null) => ({reason: textOrNull(reason) || resetReasonOf(old), isBeforeReset})
// record#AssetReading
function record(p) {
    const here = hold(p.organizationPartyId)
    const row = thingToChange(p.assetId, here)
    const value = readingValue(p.meterValue)
    if (!text(p.assetMeterId)) {
        const meter = meterOf(row, p.productMeterTypeId)
        const day = dayOf(p.readingDay, here)
        const same = saidBefore(row, meter, value, day, p.reason, here)
        // the same said twice is one reading
        if (same) return readingAnswer(same.assetMeterId, here, {isNew: true, alreadyApplied: true})
        const {assetMeterId} = write(row, meter, {value, day, ...saidOf(p)}, here)
        noteBeside(row.assetId, {assetMeterId})
        return readingAnswer(assetMeterId, here, {isNew: true, alreadyApplied: false})
    }
    const reading = readingToChange(p, row)
    requireAlone(reading)
    const meter = meterOfReading(row, reading)
    const was = zones.dayIn(reading.readingDate, belongings.zoneOf(here))
    const day = text(p.readingDay) ? dayOf(p.readingDay, here) : was
    if (day === was) {
        correct(row, meter, reading, value, {reason: p.reason, why: CORRECTED}, here)
        noteBeside(row.assetId, {assetMeterId: reading.assetMeterId})
        return readingAnswer(reading.assetMeterId, here, {isNew: false, alreadyApplied: false})
    }
    // the day of a reading is never changed: it is another one
    requireFree(reading)
    const said = saidOf(p, reading)
    uncheckedCall("delete#" + METER, {assetMeterId: reading.assetMeterId})
    const {assetMeterId} = write(row, meter, {value, day, ...said}, here)
    noteBeside(row.assetId, {assetMeterId})
    return readingAnswer(assetMeterId, here, {isNew: false, alreadyApplied: false})
}
// What a refusal of record#AssetReading asks for, by its code
const ASKS = {READING_LOWER: "reason", READING_UNCLEAR: "isBeforeReset"}
// check#AssetReading: whether a reading would be taken as it is, for a form that asks no more than it has to. Nothing is written and nothing is held
function checkReading(p) {
    const here = home(p.organizationPartyId, [belongings.VIEW, belongings.EDIT])
    const row = belongings.thing(p.assetId, here)
    const exceptId = textOrNull(p.assetMeterId)
    const old = exceptId ? one(METER, {assetMeterId: exceptId}) : null
    if (exceptId && old?.assetId !== row.assetId) belongings.missing()
    try {
        const value = readingValue(p.meterValue)
        const meter = old ? meterOfReading(row, old) : meterOf(row, p.productMeterTypeId)
        const was = old && zones.dayIn(old.readingDate, belongings.zoneOf(here))
        const day = text(p.readingDay) || !old ? dayOf(p.readingDay, here) : was
        // as correct() and write() hold it against the others
        if (old && day === was) {
            const isReset = old.readingReasonEnumId === RESET || (meter.isCumulative && !!textOrNull(p.reason))
            requireFits(row.assetId, meter, value, old.readingDate, here, isReset)
        } else if (old || yes(p.isWithFuel) || !saidBefore(row, meter, value, day, p.reason, here))
            placeOf(row, meter, {value, day, ...saidOf(p, old), exceptId}, here)
        return {asks: null, message: null}
    } catch (error) {
        const code = lib.reasonCode(error)
        if (!code) throw error
        return {asks: ASKS[code] || null, message: String(error.message).replace(/^(?:Error: )*[A-Z_]+: /, "")}
    }
}
// The reading of a counting meter that one without an id says again, or null: on its day it says the same, and where a reason is said it started the meter anew
function saidBefore(row, meter, value, day, reason, here) {
    if (!meter.isCumulative) return null
    const isSame = each => !textOrNull(reason) || each.readingReasonEnumId === RESET
    return sameOf(row.assetId, meter, value, day, here).filter(isSame)[0] || null
}
function sameOf(assetId, meter, value, day, here) {
    const zone = belongings.zoneOf(here)
    return Array.from(
        readingsOf(assetId, meter)
            .condition("readingDate", "greater-equals", zones.dayStart(day, zone))
            .condition("readingDate", "less", zones.dayStart(lib.addDays(day, 1), zone))
            .orderBy("readingDate")
            .list()
    ).filter(row => row.meterValue != null && value.compare(row.meterValue) === 0)
}
// A reading may be of a meter that the thing no longer says it has: then it counts nothing
const meterOfReading = (row, reading) =>
    metersOfThing(row).find(meter =>
        reading.productMeterId
            ? meter.productMeterId === reading.productMeterId
            : !meter.productMeterId && meter.productMeterTypeId === reading.productMeterTypeId
    ) || {...lib.pick(reading, ["productMeterId", "productMeterTypeId"]), meterUomId: null, isCumulative: false}
// delete#AssetReading
function remove(p) {
    const here = hold(p.organizationPartyId)
    const reading = readingToChange(p, thingToChange(p.assetId, here))
    requireFree(reading)
    uncheckedCall("delete#" + METER, {assetMeterId: reading.assetMeterId})
    noteBeside(reading.assetId, {assetMeterId: reading.assetMeterId})
    return {assetMeterId: reading.assetMeterId}
}
// find#AssetReadings
function findReadings(p) {
    const here = home(p.organizationPartyId)
    const row = belongings.thing(p.assetId, here)
    const query = find(METER, {assetId: row.assetId}).useCache(false).orderBy("-readingDate,-assetMeterId")
    if (text(p.productMeterTypeId)) query.condition("productMeterTypeId", text(p.productMeterTypeId))
    const result = lib.page(query, p, "readingList", query.count(), {noLimitCap: Infinity})
    const zone = belongings.zoneOf(here)
    const withFuel = ofEntries(result.rows.map(each => each.assetMeterId))
    const meters = metersOfThing(row)
    result.readingList = result.rows.map(each => {
        const meter = meters.find(({productMeterId, productMeterTypeId}) =>
            each.productMeterId ? productMeterId === each.productMeterId : productMeterTypeId === each.productMeterTypeId
        )
        return {
            ...lib.pick(each, ["assetMeterId", "productMeterTypeId", "meterValue", "workEffortId"]),
            ...{
                readingDay: zones.dayIn(each.readingDate, zone),
                meterText: meter?.meterText || null,
                meterUomId: meter?.meterUomId || null
            },
            reasonText: reasonText(each.readingReasonEnumId),
            isWithFuel: withFuel.has(each.assetMeterId),
            revision: belongings.revisionOf(each)
        }
    })
    delete result.rows
    return {...result, meterList: dressedMeters(row.assetId, meters, zone), mayEdit: belongings.mayEdit(here)}
}
const reasonText = enumId => (enumId && enumId !== "AmrReading" ? enumText(enumId) : null)

;({
    METER,
    SETTING,
    ENTRY,
    WITH_FUEL,
    ODOMETER,
    VEHICLES,
    isVehicle,
    unitSystemOf,
    firstUnit,
    metersOf,
    metersOfThing,
    dressedMeters,
    lastOf,
    lastsOf,
    meterOfReading,
    settingsOf,
    setMeter,
    storeSetting,
    thingToChange,
    numberOf,
    readingValue,
    dayOf,
    momentIn,
    momentsOf,
    write,
    correct,
    saidOf,
    noteBeside,
    record,
    checkReading,
    remove,
    findReadings,
    reasonText
})
