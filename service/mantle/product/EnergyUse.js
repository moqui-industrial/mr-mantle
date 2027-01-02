// How much fuel or energy a vehicle uses, out of what was filled up or charged (mr-home plan/design-home-auto.md §7.2): a function of plain
// values, which reads no record. Between two full fills of one kind is used what was put in since the first, the partial ones with the last;
// the distance is between the readings of the two. Nothing is guessed: where a fill was missed, the meter was set back, a unit is none of
// its kind or the meter counts no distance, nothing is said, and it starts again at the next full one. CC0 plus patent grant.
//
// Each kind is worked out by itself over the whole distance, so of a car with a tank and a battery each says what it took of that one beside
// the other: isWithOther.
const KM = {LEN_km: 1, LEN_mi: 1.609344}
const LITERS = {VLIQ_L: 1, VLIQ_galUS: 3.785411784, VLIQ_galUK: 4.54609}
const KWH = {EN_kw_h: 1}
const ELECTRIC = "AenElectric"
const measureOf = energyTypeEnumId => (energyTypeEnumId === ELECTRIC ? KWH : LITERS)
// The units that a household reads: miles and gallons, or kilometers and liters
const unitsOf = unitSystemEnumId =>
    unitSystemEnumId === "HusUsCustomary"
        ? {distanceUomId: "LEN_mi", fuelUomId: "VLIQ_galUS"}
        : {distanceUomId: "LEN_km", fuelUomId: "VLIQ_L"}
// The units in which a kind can be written down, that of the household first
function quantityUnits(energyTypeEnumId, unitSystemEnumId) {
    if (energyTypeEnumId === ELECTRIC) return Object.keys(KWH)
    const {fuelUomId} = unitsOf(unitSystemEnumId)
    return [fuelUomId, ...Object.keys(LITERS).filter(uomId => uomId !== fuelUomId)]
}
// An amount in another unit of the same measure, a distance or a fuel; as it is where either unit is none of them
function convert(value, fromUomId, toUomId) {
    const measure = [KM, LITERS, KWH].find(each => each[fromUomId] && each[toUomId])
    return measure && fromUomId !== toUomId ? (value * measure[fromUomId]) / measure[toUomId] : value
}
const round = value => Number(value.toFixed(4))
function said(km, amount, energyTypeEnumId, {distanceUomId, fuelUomId}, isWithOther) {
    const quantityUomId = energyTypeEnumId === ELECTRIC ? "EN_kw_h" : fuelUomId
    const distance = km / KM[distanceUomId]
    const quantity = amount / measureOf(energyTypeEnumId)[quantityUomId]
    return {
        ...{distance: round(distance), distanceUomId, quantity: round(quantity), quantityUomId},
        // distance per volume, and volume per 100 of distance
        ...{distancePerQuantity: round(distance / quantity), quantityPer100: round((quantity / distance) * 100), isWithOther}
    }
}
// entries: [{id, at (a number), energyTypeEnumId, quantity, quantityUomId, isFull, missedPrevious, reading (null for none)}], in any order.
// meterUomId: the unit of their readings. resets: when the meter was set back [number]. Answers {byId: {id: the use up to that fill}, byKind:
// {energyTypeEnumId: that of all of them together}}, each use as said() has it, and an id or a kind with none left out
function usesOf(entries, {meterUomId, unitSystemEnumId, resets = []}) {
    const [byId, byKind] = [{}, {}]
    if (!KM[meterUomId]) return {byId, byKind}
    const units = unitsOf(unitSystemEnumId)
    const inOrder = Array.from(entries).sort((a, b) => a.at - b.at || (a.reading ?? 0) - (b.reading ?? 0))
    for (const kind of new Set(inOrder.map(entry => entry.energyTypeEnumId))) {
        const total = {km: 0, amount: 0, isWithOther: false}
        // the full fill from which it is worked out: {at, reading}, with the last reading and what was put in since
        let from = null
        const others = inOrder.filter(each => each.energyTypeEnumId !== kind)
        for (const entry of inOrder.filter(each => each.energyTypeEnumId === kind)) {
            const {id, at, quantity, reading} = entry
            const isReset = from && resets.some(moment => moment > from.at && moment <= at)
            if (entry.missedPrevious || isReset || (from && reading != null && reading < from.last)) from = null
            const factor = measureOf(kind)[entry.quantityUomId]
            if (from) {
                from.amount += quantity * factor
                from.last = reading ?? from.last
            }
            if (!entry.isFull || reading == null) continue
            const km = from ? (reading - from.reading) * KM[meterUomId] : 0
            // an amount in a unit that is none of its kind is no number
            if (km > 0 && from.amount > 0) {
                const isWithOther = others.some(each => each.at > from.at && each.at <= at)
                byId[id] = said(km, from.amount, kind, units, isWithOther)
                total.km += km
                total.amount += from.amount
                total.isWithOther = total.isWithOther || isWithOther
            }
            from = {at, reading, last: reading, amount: 0}
        }
        if (total.km > 0) byKind[kind] = said(total.km, total.amount, kind, units, total.isWithOther)
    }
    return {byId, byKind}
}

;({ELECTRIC, unitsOf, quantityUnits, convert, usesOf})
