// Fuel and charges of a household's vehicles (mantle.product.BelongingServices, BelongingEnergy.js; mr-home plan/design-home-auto.md §7.2,
// HA-ENERGY): an entry and its reading are one, whatever is done with them, and what the list says was used. How that is worked out:
// EnergyUse.spec. Who may: VehicleAccess.spec. Run: ./moq test mr-mantle --spec BelongingEnergy
const fixture = ec.resource
    .script("component://mr-mantle/test/product/VehicleFixture.js")
    .vehicles({prefix: "HVE", artifact: "mantle.spec.BelongingEnergy", call, login})
const {HOME, METER, ENTRY} = fixture
const {id, system, rows, doing, must, add, day, setUp, car, reading, readings, fill} = fixture
const listOf = (assetId, more = {}) => must(doing("SAM", "find#AssetEnergyEntries", {assetId, ...more}))
const entry = (assetId, assetEnergyEntryId) =>
    listOf(assetId).energyList.find(row => row.assetEnergyEntryId === assetEnergyEntryId)
const change = (assetId, assetEnergyEntryId, more) =>
    doing("BOB", "store#AssetEnergyEntry", {
        assetEnergyEntryId,
        expectedRevision: entry(assetId, assetEnergyEntryId)?.revision,
        ...more
    })
const usedIn = assetId =>
    listOf(assetId)
        .energyList.map(row => row.use?.distancePerQuantity ?? "-")
        .join()
const number = value => (value == null ? null : Number(String(value)))

spec({
    setupSpec() {
        setUp()
        system(() =>
            call("update#mantle.party.HouseholdProfile", {organizationPartyId: HOME, unitSystemEnumId: "HusUsCustomary"})
        )
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature(
    "fuel has its reading, in the household's units, and the list says what was used, an earlier one that is added later too",
    {
        when() {
            const assetId = car("Fuel")
            const first = must(fill(assetId, {entryDay: day(-30), quantity: "10", meterValue: "1000"}))
            must(fill(assetId, {entryDay: day(-10), quantity: "10", meterValue: "1300"}))
            const before = usedIn(assetId)
            // half of it was forgotten
            must(fill(assetId, {entryDay: day(-20), quantity: "5", isFull: "N"}))
            const [row] = rows(ENTRY, {assetEnergyEntryId: first.assetEnergyEntryId})
            const [meter] = rows(METER, {assetMeterId: first.assetMeterId})
            const out = listOf(assetId)
            const [latest] = out.energyList
            return {
                ...{before, after: usedIn(assetId), readings: readings(assetId)},
                sameMoment: Number(row.entryDate) === Number(meter.readingDate),
                latest: {
                    ...latest.use,
                    day: latest.entryDay,
                    unit: latest.quantityUomId,
                    meter: latest.meterUomId,
                    kind: latest.energyText
                },
                all: out.useList.map(each => [each.energyText, each.entryCount, each.use.distancePerQuantity]),
                meter: out.meterList.map(each => [number(each.lastValue), each.lastDay]),
                page: [listOf(assetId, {pageSize: 1}).energyList.length, out.energyListCount],
                on: day(-10)
            }
        },
        then({before, after, readings, sameMoment, latest, all, meter, page, on}) {
            before == "30,-"
            after == "20,-,-"
            readings == [1000, 1300]
            sameMoment == true
            latest ==
                {
                    distance: 300,
                    distanceUomId: "LEN_mi",
                    quantity: 15,
                    quantityUomId: "VLIQ_galUS",
                    distancePerQuantity: 20,
                    quantityPer100: 5,
                    isWithOther: false,
                    day: on,
                    unit: "VLIQ_galUS",
                    meter: "LEN_mi",
                    kind: "Gasoline"
                }
            all == [["Gasoline", 3, 20]]
            meter == [[1300, on]]
            page == [1, 3]
        }
    }
)

feature("a car with a tank and a battery has both, each in its own unit, and a charge in percent is of the battery alone", {
    when() {
        const assetId = car("Hybrid")
        const electric = {energyTypeEnumId: "AenElectric"}
        const charged = must(
            fill(assetId, {
                ...electric,
                entryDay: day(-9),
                quantity: "8.5",
                meterValue: 100,
                chargeBefore: 20,
                chargeAfter: "100"
            })
        )
        const refused = [
            {quantity: "5", chargeBefore: "20"},
            {quantity: "5", quantityUomId: "EN_kw_h"},
            {quantity: "5", energyTypeEnumId: "ArtOther"},
            {quantity: "5", energyTypeEnumId: ""},
            {...electric, quantity: "5", quantityUomId: "VLIQ_L"},
            {...electric, quantity: "5", chargeBefore: 90, chargeAfter: 20},
            {...electric, quantity: "5", chargeAfter: 101},
            {quantity: "0"},
            {quantity: "-3"},
            {quantity: "some"},
            {},
            {quantity: "5", entryDay: day(1)},
            {quantity: "5", meterValue: "90"}
        ].map(parameters => fill(assetId, parameters).error)
        must(fill(assetId, {entryDay: day(-8), quantity: 4, meterValue: 120}))
        must(fill(assetId, {...electric, entryDay: day(-2), quantity: 10, meterValue: 140}))
        const row = entry(assetId, charged.assetEnergyEntryId)
        return {
            refused,
            row: [row.quantityUomId, number(row.quantity), number(row.chargeBefore), number(row.chargeAfter)],
            uses: listOf(assetId).useList.map(each => [
                each.energyText,
                each.use?.distancePerQuantity ?? null,
                each.use?.isWithOther ?? null
            ]),
            electric: listOf(assetId, electric).energyList.length,
            count: rows(METER, {assetId}).length
        }
    },
    then({refused, row, uses, electric, count}) {
        refused.slice(0, 4) == ["VALUE_INVALID", "UNIT_MISMATCH", "CHOICE_UNAVAILABLE", "KIND_REQUIRED"]
        refused.slice(4, 7) == ["UNIT_MISMATCH", "VALUE_INVALID", "VALUE_INVALID"]
        refused.slice(7, 11) == ["VALUE_INVALID", "VALUE_INVALID", "VALUE_INVALID", "VALUE_INVALID"]
        refused.slice(11) == ["DATE_FUTURE", "READING_LOWER"]
        row == ["EN_kw_h", 8.5, 20, 100]
        uses ==
            [
                ["Electricity", 4, true],
                ["Gasoline", null, null]
            ]
        electric == 2
        // what was refused left no reading behind
        count == 3
    }
})

feature(
    "an entry that is changed has one reading still, of its new day and number, and one that is taken back takes its reading with it",
    {
        when() {
            const assetId = car("Changed fuel")
            must(reading(assetId, 1000, -40))
            const {
                assetEnergyEntryId: key,
                assetMeterId: first,
                revision: read
            } = must(fill(assetId, {entryDay: day(-20), quantity: 10, meterValue: 1500}))
            must(reading(assetId, 2000, 0))
            const state = () => [readings(assetId).join(), entry(assetId, key).entryDay, number(entry(assetId, key).meterValue)]
            const steps = {}
            must(change(assetId, key, {quantity: "11"}))
            steps.quantity = [...state(), number(entry(assetId, key).quantity), entry(assetId, key).isFull]
            steps.stale = [
                change(assetId, key, {expectedRevision: read, quantity: 12}).error,
                doing("BOB", "delete#AssetEnergyEntry", {assetEnergyEntryId: key, expectedRevision: read}).error
            ]
            must(change(assetId, key, {meterValue: "1600"}))
            steps.value = state()
            steps.isSame = entry(assetId, key).assetMeterId === first
            steps.refused = [
                change(assetId, key, {meterValue: "900"}).error,
                change(assetId, key, {meterValue: "2100"}).error,
                change(assetId, key, {entryDay: day(-50)}).error
            ]
            steps.kept = state()
            must(change(assetId, key, {entryDay: day(-30)}))
            steps.day = state()
            const assetMeterId = entry(assetId, key).assetMeterId
            const expectedRevision = String(Number(rows(METER, {assetMeterId})[0].lastUpdatedStamp))
            steps.alone = [
                doing("BOB", "record#AssetReading", {assetId, assetMeterId, expectedRevision, meterValue: 1700}).error,
                doing("BOB", "delete#AssetReading", {assetId, assetMeterId, expectedRevision}).error
            ]
            must(change(assetId, key, {meterValue: ""}))
            steps.none = state()
            must(change(assetId, key, {meterValue: 1650}))
            steps.again = state()
            must(
                doing("BOB", "delete#AssetEnergyEntry", {assetEnergyEntryId: key, expectedRevision: entry(assetId, key).revision})
            )
            steps.end = [readings(assetId).join(), rows(ENTRY, {assetId}).length]
            return {steps, on: [day(-20), day(-30)]}
        },
        then({steps, on}) {
            steps.quantity == ["1000,1500,2000", on[0], 1500, 11, true]
            steps.stale == ["REVISION_CHANGED", "REVISION_CHANGED"]
            steps.value == ["1000,1600,2000", on[0], 1600]
            steps.isSame == true
            steps.refused == ["READING_LOWER", "READING_HIGHER", "READING_HIGHER"]
            steps.kept == steps.value
            steps.day == ["1000,1600,2000", on[1], 1600]
            steps.alone == ["READING_IN_USE", "READING_IN_USE"]
            steps.none == ["1000,2000", on[1], null]
            steps.again == ["1000,1650,2000", on[1], 1650]
            steps.end == ["1000,2000", 0]
        }
    }
)

feature("a new odometer, hours or no meter at all: nothing is said that would be a guess", {
    when() {
        const assetId = car("New odometer")
        must(fill(assetId, {entryDay: day(-30), quantity: 10, meterValue: 90000}))
        const plain = fill(assetId, {entryDay: day(-20), quantity: 10, meterValue: 50}).error
        must(fill(assetId, {entryDay: day(-20), quantity: 10, meterValue: 50, reason: "New"}))
        must(fill(assetId, {entryDay: day(-10), quantity: 10, meterValue: 350}))
        const boat = add("Boat", {classEnumId: "AsClsBoat"})
        for (const [days, hours] of [
            [-5, 10],
            [-1, 20]
        ])
            must(fill(boat, {entryDay: day(days), quantity: 10, meterValue: hours}))
        const mower = add("Mower")
        const noMeter = fill(mower, {quantity: 1, meterValue: 5}).error
        must(fill(mower, {quantity: 1, quantityUomId: "VLIQ_L"}))
        // one that was set back between two fills and has counted past the first since
        const passed = car("Passed it")
        must(fill(passed, {entryDay: day(-30), quantity: 10, meterValue: 100}))
        must(reading(passed, 0, -20, {reason: "New"}))
        must(fill(passed, {entryDay: day(-10), quantity: 10, meterValue: 400}))
        // one that says more than the old one, and the reason said as the fill is put right
        const used = car("A used one")
        must(fill(used, {entryDay: day(-30), quantity: 30, meterValue: 50000}))
        const swap = must(fill(used, {entryDay: day(-20), quantity: 30, meterValue: 80000})).assetEnergyEntryId
        must(fill(used, {entryDay: day(-10), quantity: 10, meterValue: 80400}))
        const guessed = usedIn(used)
        must(change(used, swap, {reason: "A used one"}))
        const anew = usedIn(used)
        // on another day and back, with no reason said again
        must(change(used, swap, {entryDay: day(-21)}))
        const moved = usedIn(used)
        must(change(used, swap, {entryDay: day(-20)}))
        must(fill(used, {entryDay: day(-20), quantity: 1, isFull: "N", meterValue: 50100, isBeforeReset: "Y"}))
        return {
            ...{guessed, anew, moved, used: usedIn(used), all: readings(used)},
            plain,
            odometer: usedIn(assetId),
            boat: usedIn(boat),
            noMeter,
            mower: usedIn(mower),
            passed: usedIn(passed)
        }
    },
    then({guessed, anew, moved, used, all, plain, odometer, boat, noMeter, mower, passed}) {
        guessed == "40,1000,-"
        anew == "40,-,-"
        moved == anew
        used == "40,-,-,-"
        all == [50000, 50100, 80000, 80400]
        plain == "READING_LOWER"
        odometer == "30,-,-"
        boat == "-,-"
        noMeter == "METER_UNAVAILABLE"
        mower == "-"
        passed == "-,-"
    }
})
