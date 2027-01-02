// Fuel and charges of a household's vehicles (BelongingServices.xml; mr-home plan/design-home-auto.md §7.2, HA-ENERGY): what was filled
// up, when, and what the meter read then, which is one AssetMeter row written, changed and taken away with it. EnergyUse.js works out what
// the vehicle uses. What was paid is nowhere here: Money keeps it and names the entry.
//
// Not inert: whose request it is counts at each call. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, uncheckedCall, given, ms} = lib
const {text, textOrNull, yes, blank, rowsIn, enumText} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const belongings = ec.resource.script("component://mr-mantle/service/mantle/product/BelongingAccess.js")
const meters = ec.resource.script("component://mr-mantle/service/mantle/product/BelongingMeters.js")
const writes = ec.resource.script("component://mr-mantle/service/mantle/product/Belongings.js")
const {ELECTRIC, quantityUnits, usesOf} = ec.resource.script("component://mr-mantle/service/mantle/product/EnergyUse.js")
const {ASSET, L, refuse, hold, home} = belongings
const {ENTRY, METER} = meters
const MOST = 100000
const is = () => ec.entity.conditionFactory
const entriesOf = assetId => find(ENTRY, {assetId}).useCache(false)

// ===== an entry as it is written =====
function kindOf(value) {
    const enumId = textOrNull(value)
    if (!enumId) refuse("KIND_REQUIRED", "Say what was filled up")
    if (find("moqui.basic.Enumeration", {enumId}).useCache(true).one()?.enumTypeId !== "AssetEnergyType")
        refuse("CHOICE_UNAVAILABLE", "Choose one of those offered")
    return enumId
}
const chargeOf = value => {
    if (blank(value)) return null
    const words = "Give the charge in percent, from 0 to 100"
    const charge = meters.numberOf(value, words)
    return charge.compare(100) > 0 ? refuse("VALUE_INVALID", words) : charge
}
const numberOf = value => (value == null ? null : Number(String(value)))
// What p names beside the day and the reading, with what the row has
function fieldsOf(p, row, here) {
    const sent = (name, read, other = null) => (given(p, name) ? read(p[name]) : (row?.[name] ?? other))
    const energyTypeEnumId = sent("energyTypeEnumId", kindOf) || kindOf(null)
    const units = quantityUnits(energyTypeEnumId, meters.unitSystemOf(here))
    const quantityUomId = sent("quantityUomId", textOrNull) || units[0]
    if (!units.includes(quantityUomId)) refuse("UNIT_MISMATCH", "That is no unit of what was filled up")
    const words = "Give how much it was as a number"
    const quantity = sent("quantity", value => meters.numberOf(value, words))
    if (quantity == null || quantity.compare(0) <= 0 || quantity.compare(MOST) >= 0) refuse("VALUE_INVALID", words)
    const isElectric = energyTypeEnumId === ELECTRIC
    const [chargeBefore, chargeAfter] = ["chargeBefore", "chargeAfter"].map(name => sent(name, chargeOf))
    if (!isElectric && ["chargeBefore", "chargeAfter"].some(name => given(p, name) && !blank(p[name])))
        refuse("VALUE_INVALID", "A charge in percent is of a battery alone")
    if (isElectric && chargeBefore != null && chargeAfter != null && chargeAfter.compare(chargeBefore) < 0)
        refuse("VALUE_INVALID", "The battery has less charge after than before")
    return {
        ...{energyTypeEnumId, quantity, quantityUomId},
        isFull: sent("isFull", value => (yes(value) ? "Y" : "N"), "N"),
        missedPrevious: sent("missedPrevious", value => (yes(value) ? "Y" : "N"), "N"),
        ...{chargeBefore: isElectric ? chargeBefore : null, chargeAfter: isElectric ? chargeAfter : null}
    }
}
const readingOf = row => (row?.assetMeterId ? one(METER, {assetMeterId: row.assetMeterId}) : null)
// Of the two records that it is: a change of its reading alone is one of it
const revisionOf = (row, reading) => [row, reading].filter(Boolean).map(belongings.revisionOf).join("-")
// The entry of this id that is of the household's thing, for a change of it, as the user read it
function entryToChange(p, here) {
    const assetEnergyEntryId = text(p.assetEnergyEntryId)
    const row = assetEnergyEntryId ? one(ENTRY, {assetEnergyEntryId}) : null
    if (!row || (text(p.assetId) && text(p.assetId) !== row.assetId)) belongings.missing()
    const thing = meters.thingToChange(row.assetId, here)
    return {
        thing,
        row: lib.lockRevision(ENTRY, {assetEnergyEntryId}, p.expectedRevision, L("This entry"), each =>
            revisionOf(each, readingOf(each))
        )
    }
}
function answer(assetEnergyEntryId, here, more = {}) {
    const row = one(ENTRY, {assetEnergyEntryId})
    return {
        ...{assetEnergyEntryId, assetId: row.assetId, assetMeterId: row.assetMeterId || null},
        entryDay: zones.dayIn(row.entryDate, belongings.zoneOf(here)),
        revision: revisionOf(row, readingOf(row)),
        ...more
    }
}
// Its moment where it has no reading: after all that were written down for that day
const momentOf = (assetId, day, here) =>
    meters.momentIn(
        day,
        here,
        Array.from(entriesOf(assetId).list(), row => ({at: ms(row.entryDate), value: null}))
    )
// The meter that is read with fuel: the thing's first, so an odometer before the hours of an engine
function meterFor(thing) {
    const [meter] = meters.metersOfThing(thing)
    return meter || refuse("METER_UNAVAILABLE", "This has no meter to read. Say first what it counts")
}
// store#AssetEnergyEntry
function store(p) {
    const here = hold(p.organizationPartyId)
    if (text(p.assetEnergyEntryId)) return change(p, here)
    const operationKey = writes.keyOf(p.operationKey)
    const earlier = operationKey
        ? Array.from(
              find(ENTRY, {operationKey})
                  .condition(is().makeConditionExists(ASSET, {assetId: "assetId"}, {ownerPartyId: here}))
                  .limit(1)
                  .useCache(false)
                  .list()
          )[0]
        : null
    if (earlier) return answer(earlier.assetEnergyEntryId, here, {isNew: true, alreadyApplied: true})
    const thing = meters.thingToChange(p.assetId, here)
    const {assetId} = thing
    const fields = fieldsOf(p, null, here)
    const day = meters.dayOf(p.entryDay, here)
    const value = blank(p.meterValue) ? null : meters.readingValue(p.meterValue)
    const reading = value && meters.write(thing, meterFor(thing), {value, day, ...meters.saidOf(p)}, here)
    const created = uncheckedCall("create#" + ENTRY, {
        ...{assetId, operationKey, ...fields},
        assetMeterId: reading?.assetMeterId || null,
        entryDate: reading ? one(METER, {assetMeterId: reading.assetMeterId}).readingDate : momentOf(assetId, day, here)
    })
    meters.noteBeside(assetId, {assetEnergyEntryId: created.assetEnergyEntryId})
    return answer(created.assetEnergyEntryId, here, {isNew: true, alreadyApplied: false})
}
function change(p, here) {
    const {thing, row} = entryToChange(p, here)
    const {assetEnergyEntryId, assetId} = row
    const fields = fieldsOf(p, row, here)
    const was = zones.dayIn(row.entryDate, belongings.zoneOf(here))
    const day = text(p.entryDay) ? meters.dayOf(p.entryDay, here) : was
    const old = readingOf(row)
    const value = given(p, "meterValue")
        ? blank(p.meterValue)
            ? null
            : meters.readingValue(p.meterValue)
        : (old?.meterValue ?? null)
    const write = more => uncheckedCall("update#" + ENTRY, {assetEnergyEntryId, ...more})
    if (old && value != null && day === was) {
        if (value.compare(old.meterValue) !== 0 || textOrNull(p.reason)) {
            const words = {reason: p.reason, why: meters.WITH_FUEL}
            meters.correct(thing, meters.meterOfReading(thing, old), old, value, words, here)
        }
        write(fields)
    } else if (!old && value == null && day === was) write(fields)
    else {
        // the day of a reading is never changed: the old one goes, and there is another where a number is said
        const meter = value == null ? null : old ? meters.meterOfReading(thing, old) : meterFor(thing)
        const said = meters.saidOf(p, day === was ? null : old)
        write({...fields, assetMeterId: null})
        if (old) uncheckedCall("delete#" + METER, {assetMeterId: old.assetMeterId})
        const reading = meter && meters.write(thing, meter, {value, day, ...said}, here)
        write({
            assetMeterId: reading?.assetMeterId || null,
            entryDate: reading
                ? one(METER, {assetMeterId: reading.assetMeterId}).readingDate
                : day === was
                  ? row.entryDate
                  : momentOf(assetId, day, here)
        })
    }
    meters.noteBeside(assetId, {assetEnergyEntryId})
    return answer(assetEnergyEntryId, here, {isNew: false, alreadyApplied: false})
}
// delete#AssetEnergyEntry: with its reading
function remove(p) {
    const here = hold(p.organizationPartyId)
    const {row} = entryToChange(p, here)
    uncheckedCall("delete#" + ENTRY, {assetEnergyEntryId: row.assetEnergyEntryId})
    if (row.assetMeterId) uncheckedCall("delete#" + METER, {assetMeterId: row.assetMeterId})
    meters.noteBeside(row.assetId, {assetEnergyEntryId: row.assetEnergyEntryId})
    return {assetEnergyEntryId: row.assetEnergyEntryId}
}

// ===== the entries as they are read =====
// find#AssetEnergyEntries. What was used between two of them needs all there are of the thing, so all are read and a page of them is answered
function findEntries(p) {
    const here = home(p.organizationPartyId)
    const thing = belongings.thing(p.assetId, here)
    const {assetId} = thing
    const zone = belongings.zoneOf(here)
    const rows = Array.from(entriesOf(assetId).orderBy("-entryDate,-assetEnergyEntryId").list())
    const readings = belongings.byKey(Array.from(find(METER, {assetId}).useCache(false).list()), "assetMeterId")
    const own = meters.metersOfThing(thing)
    const sameMeter = (meter, row) =>
        meter.productMeterId
            ? row.productMeterId === meter.productMeterId
            : !row.productMeterId && row.productMeterTypeId === meter.productMeterTypeId
    const [meter = null] = own
    const ofMeter = row => !!meter && !!row && sameMeter(meter, row)
    const {byId, byKind} = usesOf(
        rows.map(row => ({
            ...{id: row.assetEnergyEntryId, at: ms(row.entryDate), energyTypeEnumId: row.energyTypeEnumId},
            ...{quantity: numberOf(row.quantity), quantityUomId: row.quantityUomId},
            ...{isFull: row.isFull === "Y", missedPrevious: row.missedPrevious === "Y"},
            reading: ofMeter(readings.get(row.assetMeterId)) ? numberOf(readings.get(row.assetMeterId).meterValue) : null
        })),
        {
            meterUomId: meter?.meterUomId || null,
            unitSystemEnumId: meters.unitSystemOf(here),
            resets: Array.from(readings.values())
                .filter(row => row.readingReasonEnumId === "AmrReset" && ofMeter(row))
                .map(row => ms(row.readingDate))
        }
    )
    const kind = textOrNull(p.energyTypeEnumId)
    const shown = kind ? rows.filter(row => row.energyTypeEnumId === kind) : rows
    const result = lib.pageList(shown, p, "energyList", {noLimitCap: Infinity})
    const kinds = Array.from(new Set(rows.map(row => row.energyTypeEnumId)))
    result.energyList = Array.from(result.energyList, row => {
        const reading = readings.get(row.assetMeterId)
        return {
            ...lib.pick(row, ["assetEnergyEntryId", "assetId", "energyTypeEnumId", "quantity", "quantityUomId", "assetMeterId"]),
            entryDay: zones.dayIn(row.entryDate, zone),
            energyText: enumText(row.energyTypeEnumId),
            ...{isFull: row.isFull === "Y", missedPrevious: row.missedPrevious === "Y"},
            ...{chargeBefore: row.chargeBefore ?? null, chargeAfter: row.chargeAfter ?? null},
            meterValue: reading?.meterValue ?? null,
            meterUomId: reading ? own.find(each => sameMeter(each, reading))?.meterUomId || null : null,
            use: byId[row.assetEnergyEntryId] || null,
            revision: revisionOf(row, reading)
        }
    })
    delete result.rows
    return {
        ...result,
        useList: kinds.sort().map(energyTypeEnumId => ({
            ...{energyTypeEnumId, energyText: enumText(energyTypeEnumId)},
            entryCount: rows.filter(row => row.energyTypeEnumId === energyTypeEnumId).length,
            use: byKind[energyTypeEnumId] || null
        })),
        meterList: meters.dressedMeters(assetId, own, zone),
        mayEdit: belongings.mayEdit(here)
    }
}

;({store, remove, findEntries})
