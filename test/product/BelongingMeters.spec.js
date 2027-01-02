// The meters of a household's things and their readings (mantle.product.BelongingServices, BelongingMeters.js; mr-home
// plan/design-home-auto.md §7.1, HA-METER): what a vehicle counts in, a reading of today and of an earlier day, one that is less, and
// what was wrong put right. Who may: VehicleAccess.spec. Run: ./moq test mr-mantle --spec BelongingMeters
const fixture = ec.resource
    .script("component://mr-mantle/test/product/VehicleFixture.js")
    .vehicles({prefix: "HVM", artifact: "mantle.spec.BelongingMeters", call, login})
const {HOME, METER, SETTING, ASSET} = fixture
const {id, system, make, rows, doing, must, add, thing, revision, day, setUp, car, get, reading, readings} = fixture
const record = parameters => must(doing("BOB", "record#AssetReading", parameters))
const unitOf = assetId =>
    rows(SETTING, {assetId}, "meterUomId")
        .map(row => [row.productMeterTypeId, row.meterUomId, row.isCumulative].join(" "))
        .join()
const store = (assetId, more) => doing("BOB", "store#Belonging", {assetId, expectedRevision: revision(thing(assetId)), ...more})
const revisionOf = assetMeterId => revision(rows(METER, {assetMeterId})[0])
const US = unitSystemEnumId =>
    system(() => call("update#mantle.party.HouseholdProfile", {organizationPartyId: HOME, unitSystemEnumId}))

spec({
    setupSpec: setUp,
    cleanup() {
        ec.message.clearErrors()
    }
})

feature(
    "what becomes a vehicle has the meter of its kind in the household's unit, and a bicycle, a trailer and a chair have none",
    {
        when() {
            const kinds = ["PassengerVeh", "Motorcycle", "Boat", "Trailer", "Bicycle", "Furniture"]
            const first = kind => unitOf(add(kind, {classEnumId: "AsCls" + kind}))
            const metric = kinds.map(first)
            US("HusUsCustomary")
            const miles = first("PassengerVeh")
            US(null)
            const asked = unitOf(car("In miles", {meterUomId: "LEN_mi"}))
            const none = unitOf(car("No meter", {meterUomId: ""}))
            const bicycle = unitOf(add("Counts", {classEnumId: "AsClsBicycle", meterUomId: "LEN_km"}))
            // one that was written down as something else first
            const later = add("Van")
            const before = unitOf(later)
            store(later, {classEnumId: "AsClsTruck"})
            const wrong = doing("BOB", "store#Belonging", {assetName: "Odd", meterUomId: "TEMP_C"}).error
            return {metric, miles, asked, none, bicycle, before, after: unitOf(later), wrong}
        },
        then({metric, miles, asked, none, bicycle, before, after, wrong}) {
            metric == ["PdMtrOdometer LEN_km Y", "PdMtrOdometer LEN_km Y", "PdMtrMotorTime TF_hr Y", "", "", ""]
            miles == "PdMtrOdometer LEN_mi Y"
            asked == miles
            none == ""
            bicycle == "PdMtrOdometer LEN_km Y"
            before == ""
            after == bicycle
            wrong == "CHOICE_UNAVAILABLE"
        }
    }
)

feature("the unit can be changed until the meter was read, and somebody who read the thing before finds it changed", {
    when() {
        const assetId = car("Changes")
        const old = revision(thing(assetId))
        store(assetId, {meterUomId: "LEN_mi"})
        const stale = doing("BOB", "store#Belonging", {assetId, expectedRevision: old, meterUomId: "LEN_km"}).error
        const miles = unitOf(assetId)
        const hours = [store(assetId, {meterUomId: "TF_hr"}).error, unitOf(assetId)]
        store(assetId, {meterUomId: "LEN_mi"})
        record({assetId, meterValue: 100})
        const read = ["LEN_km", "TF_hr", ""].map(meterUomId => store(assetId, {meterUomId}).error)
        const same = store(assetId, {meterUomId: "LEN_mi", comments: "As it was"}).error
        const setting = more => doing("BOB", "store#AssetMeterSetting", {assetId, ...more})
        const second = setting({meterUomId: "TF_hr"}).error
        // said twice it is there once; a change of what is there is of what was read
        const twice = setting({meterUomId: "TF_hr"}).error
        const unread = [
            {isCumulative: "N", meterUomId: "LEN_mi"},
            {meterUomId: "TF_hr", isRemoved: "Y"}
        ].map(more => setting(more).error)
        const stillCounts = unitOf(assetId)
        const list = get("SAM", assetId).meterList
        const [odometer, hours2] = list.map(row => row.revision)
        const gauge = [
            setting({meterUomId: "LEN_mi", isCumulative: "N", expectedRevision: odometer}).error,
            unitOf(assetId).split(",")[0],
            setting({meterUomId: "LEN_mi", isCumulative: "Y", expectedRevision: odometer}).error
        ]
        const both = get("SAM", assetId).meterList.map(row => [row.meterUomId, String(row.lastValue), row.lastDay].join(" "))
        const taken = doing("BOB", "store#AssetMeterSetting", {
            assetId,
            productMeterTypeId: "PdMtrMotorTime",
            isRemoved: "Y",
            expectedRevision: hours2
        }).error
        return {
            stale,
            miles,
            hours,
            read,
            same,
            second,
            twice,
            unread,
            stillCounts,
            gauge,
            both,
            taken,
            end: unitOf(assetId),
            today: day(0)
        }
    },
    then({stale, miles, hours, read, same, second, twice, unread, stillCounts, gauge, both, taken, end, today}) {
        stale == "REVISION_CHANGED"
        miles == "PdMtrOdometer LEN_mi Y"
        hours == [undefined, "PdMtrMotorTime TF_hr Y"]
        read == ["METER_IN_USE", "METER_IN_USE", "METER_IN_USE"]
        same == undefined
        second == undefined
        both == ["LEN_mi 100 " + today, "TF_hr null "]
        twice == undefined
        unread == ["REVISION_CHANGED", "REVISION_CHANGED"]
        stillCounts == "PdMtrOdometer LEN_mi Y,PdMtrMotorTime TF_hr Y"
        gauge == [undefined, "PdMtrOdometer LEN_mi N", "REVISION_CHANGED"]
        taken == undefined
        end == "PdMtrOdometer LEN_mi N"
    }
})

feature("a reading of an earlier day is held against those around it, and of one day they are in the order of what they say", {
    when() {
        const assetId = car("Read")
        for (const [value, days] of [
            [1000, -30],
            [3000, 0],
            [2000, -10],
            [2100, -10],
            [1900, -10]
        ])
            must(reading(assetId, value, days))
        const order = readings(assetId)
        const refused = [
            [900, -5],
            [2500, -20],
            [2050, -9],
            [2200, -10]
        ].map(([value, days]) => reading(assetId, value, days))
        const future = reading(assetId, 4000, 1).error
        const words = ["many", "-5", "", "1e12"].map(value => reading(assetId, value).error)
        const more = must(reading(assetId, 2050, -10))
        const again = must(reading(assetId, 2050, -10))
        const noMeter = reading(add("A chair"), 5).error
        // of one that was read today alone, less is less
        const fresh = car("Fresh")
        must(reading(fresh, 1000))
        const today = [reading(fresh, 20).error, reading(fresh, 1100).error, reading(fresh, 1050).error, readings(fresh).join()]
        return {order, refused, future, words, more, again, count: readings(assetId).length, noMeter, today}
    },
    then({order, refused, future, words, more, again, count, noMeter, today}) {
        order == [1000, 1900, 2000, 2100, 3000]
        refused.map(out => out.error || "") == ["READING_LOWER", "READING_HIGHER", "READING_LOWER", ""]
        refused[0].text.includes("2,100") == true
        refused[1].text.includes("1,900") == true
        future == "DATE_FUTURE"
        words == ["VALUE_INVALID", "VALUE_INVALID", "VALUE_INVALID", "VALUE_INVALID"]
        // the same number of the same day is one reading
        again.alreadyApplied == true
        again.assetMeterId == more.assetMeterId
        count == 7
        noMeter == "METER_UNAVAILABLE"
        today == ["READING_LOWER", undefined, undefined, "1000,1050,1100"]
    }
})

feature("less than before needs a reason, which is kept, and from there it counts up again", {
    when() {
        const assetId = car("New meter")
        must(reading(assetId, 90000, -20))
        const plain = reading(assetId, 5, -5).error
        const {assetMeterId} = must(reading(assetId, 5, -5, {reason: "A <b>new</b> odometer"}))
        must(reading(assetId, 300, 0))
        const between = reading(assetId, 90100, -10)
        const [log] = rows("moqui.entity.EntityAuditLog", {
            changedEntityName: METER,
            pkPrimaryValue: assetMeterId,
            changedFieldName: "meterValue"
        })
        // put right, it is where it was set back still
        must(reading(assetId, 7, -5, {assetMeterId, expectedRevision: revisionOf(assetMeterId)}))
        const {readingReasonEnumId} = rows(METER, {assetMeterId})[0]
        return {plain, between: between.error, why: log.changeReason, readingReasonEnumId, all: readings(assetId)}
    },
    then({plain, between, why, readingReasonEnumId, all}) {
        plain == "READING_LOWER"
        between == undefined
        why == "A <b>new</b> odometer"
        readingReasonEnumId == "AmrReset"
        all == [90000, 90100, 7, 300]
    }
})

feature(
    "a reason starts the meter anew, also of a reading that is put right and of a new meter that says more than the old one",
    {
        when() {
            const assetId = car("Anew")
            must(reading(assetId, 50000, -30))
            // written down before its odometer only counted up
            const {assetMeterId} = system(() =>
                make(METER, {
                    ...{assetId, productMeterTypeId: "PdMtrOdometer", meterValue: 300},
                    readingDate: new Date(Date.now() - 20 * 86400000)
                })
            )
            const row = () => rows(METER, {assetMeterId})[0]
            const change = more =>
                reading(assetId, 310, -20, {assetMeterId, expectedRevision: revisionOf(assetMeterId), ...more}).error
            const refused = change({})
            const right = change({reason: "New odometer"})
            const first = [Number(String(row().meterValue)), row().readingReasonEnumId]
            const logged = () =>
                rows("moqui.entity.EntityAuditLog", {changedEntityName: METER, pkPrimaryValue: assetMeterId})
                    .map(each => each.changeReason)
                    .filter(Boolean)
                    .join()
            const why = logged()
            const higher = must(reading(assetId, 80000, -10, {reason: "A used one"})).assetMeterId
            const again = must(reading(assetId, 80000, -10, {reason: "A used one"})).alreadyApplied
            const isReset = rows(METER, {assetMeterId: higher})[0].readingReasonEnumId
            // the same number, and the reason that was forgotten
            const late = must(reading(assetId, 80400, -5))
            must(
                reading(assetId, 80400, -5, {
                    assetMeterId: late.assetMeterId,
                    expectedRevision: late.revision,
                    reason: "Forgotten"
                })
            )
            const [lateRow] = rows(METER, {assetMeterId: late.assetMeterId})
            // on another day it is a new meter still, for the reason that was said, though its number was put right since
            const ofHigher = {assetMeterId: higher, expectedRevision: revisionOf(higher)}
            const put = must(reading(assetId, 80001, -10, ofHigher))
            const moved = must(reading(assetId, 80001, -11, {assetMeterId: higher, expectedRevision: put.revision})).assetMeterId
            const movedWhy = rows("moqui.entity.EntityAuditLog", {changedEntityName: METER, pkPrimaryValue: moved})
                .map(each => each.changeReason)
                .filter(Boolean)
            return {
                ...{refused, right, first, why, again, isReset, late: lateRow.readingReasonEnumId, all: readings(assetId)},
                moved: [rows(METER, {assetMeterId: moved})[0].readingReasonEnumId, ...new Set(movedWhy)]
            }
        },
        then({refused, right, first, why, again, isReset, late, moved, all}) {
            refused == "READING_LOWER"
            right == undefined
            first == [310, "AmrReset"]
            why == "New odometer"
            again == true
            isReset == "AmrReset"
            late == "AmrReset"
            moved == ["AmrReset", "A used one"]
            all == [50000, 310, 80001, 80400]
        }
    }
)

feature("on the day of a new meter, what the old one read last goes before it where it fits there alone, else it is asked", {
    when() {
        const swapped = (name, days, more = {}) => {
            const assetId = car(name)
            must(reading(assetId, 90000, -20))
            must(reading(assetId, 5, days, {reason: "New"}))
            return assetId
        }
        const [early, today] = [-5, 0].map(days => {
            const assetId = swapped("Swapped " + days, days)
            const asked = reading(assetId, 90200, days).error
            const before = reading(assetId, 90200, days, {isBeforeReset: "Y"}).error
            // what the new one counts is less than all that the old one said
            const after = reading(assetId, 40, days).error
            return [asked, before, after, readings(assetId).join()]
        })
        const next = reading(rows(ASSET, {assetName: "Swapped -5", ownerPartyId: HOME})[0].assetId, 300, 0).error
        // with a later reading of the new one there is one place for it
        const alone = swapped("Alone", -5)
        must(reading(alone, 300, -1))
        const fits = reading(alone, 90200, -5).error
        const both = swapped("After", -5)
        const said = reading(both, 90200, -5, {isBeforeReset: "N"}).error
        const none = reading(alone, 400, -5).error
        return {early, today, next, fits, alone: readings(alone), said, both: readings(both), none}
    },
    then({early, today, next, fits, alone, said, both, none}) {
        early == ["READING_UNCLEAR", undefined, undefined, "90000,90200,5,40"]
        today == early
        next == undefined
        fits == undefined
        alone == [90000, 90200, 5, 300]
        said == undefined
        both == [90000, 5, 90200]
        none == "READING_LOWER"
    }
})

feature("whether a reading would be taken is asked before it is sent, as the record of it then answers, and nothing is written", {
    when() {
        const assetId = car("Asked first")
        must(reading(assetId, 90000, -20))
        const first = must(reading(assetId, 90500, -9)).assetMeterId
        const check = (meterValue, days, more) => {
            const {asks, message, error} = doing("BOB", "check#AssetReading", {
                assetId,
                meterValue,
                readingDay: day(days),
                ...more
            })
            return error || [asks || "", message ? "told" : ""].join()
        }
        const before = [
            check(91000, 0),
            check(80000, 0),
            check(80000, 0, {reason: "New"}),
            // above a later one, where no reason helps
            check(90600, -10),
            check("many", 0),
            check(95000, 1)
        ]
        // the last one is put right: it is not held against itself
        const own = [
            check(90100, -9, {assetMeterId: first}),
            check(90100, 0, {assetMeterId: first}),
            check(80000, 0, {assetMeterId: first})
        ]
        must(reading(assetId, 5, 0, {reason: "New"}))
        const unclear = [check(90700, 0), check(90700, 0, {isBeforeReset: "Y"})]
        const left = readings(assetId)
        // the same said twice is one reading, and beside fuel it is one more
        must(reading(assetId, 90700, 0, {isBeforeReset: "Y"}))
        const same = [check(90700, 0), check(90700, 0, {isWithFuel: "Y"})]
        const again = reading(assetId, 90700, 0)
        return {before, own, unclear, same, again: again.alreadyApplied, left}
    },
    then({before, own, unclear, same, again, left}) {
        before == [",", "reason,told", ",", ",told", ",told", ",told"]
        own == [",", ",", "reason,told"]
        unclear == ["isBeforeReset,told", ","]
        same == [",", "isBeforeReset,told"]
        again == true
        left == [90000, 90500, 5]
    }
})

feature("a reading is put right or taken back as it was read, not one that somebody changed meanwhile, nor one of a repair", {
    when() {
        const assetId = car("Put right")
        must(reading(assetId, 1000, -30))
        const {assetMeterId, revision: read} = must(reading(assetId, 1500, -10))
        must(reading(assetId, 2000, 0))
        const change = (meterValue, more = {}) =>
            reading(assetId, meterValue, -10, {assetMeterId, expectedRevision: read, ...more})
        const wrong = [change(900).error, change(2500).error]
        must(change(1600))
        const stale = [
            change(1700).error,
            doing("BOB", "delete#AssetReading", {assetId, assetMeterId, expectedRevision: read}).error
        ]
        const moved = must(reading(assetId, 1600, -20, {assetMeterId, expectedRevision: revisionOf(assetMeterId)}))
        const inWork = system(() =>
            make(METER, {
                ...{assetId, productMeterTypeId: "PdMtrOdometer", meterValue: 1700},
                readingDate: new Date(Date.now() - 86400000),
                workEffortId: id("WORK")
            })
        )
        const ofWork = doing("BOB", "delete#AssetReading", {
            assetId,
            assetMeterId: inWork.assetMeterId,
            expectedRevision: revisionOf(inWork.assetMeterId)
        }).error
        must(doing("BOB", "delete#AssetReading", {assetId, assetMeterId: moved.assetMeterId, expectedRevision: moved.revision}))
        return {wrong, stale, moved: moved.readingDay, twentyAgo: day(-20), ofWork, all: readings(assetId)}
    },
    then({wrong, stale, moved, twentyAgo, ofWork, all}) {
        wrong == ["READING_LOWER", "READING_HIGHER"]
        stale == ["REVISION_CHANGED", "REVISION_CHANGED"]
        moved == twentyAgo
        ofWork == "READING_IN_USE"
        all == [1000, 1700, 2000]
    }
})

feature(
    "record#MaintenanceMeter has the unit and the check of the thing's own setting, and a thing with a product's meter goes by that",
    {
        when() {
            const direct = parameters =>
                fixture.as("BOB", HOME, () => {
                    try {
                        ec.service
                            .sync()
                            .name("mantle.product.MaintenanceResourceServices.record#MaintenanceMeter")
                            .parameters(parameters)
                            .call()
                        return ec.message.hasError() ? fixture.codeOf(ec.message.getErrorsString().trim()) : "done"
                    } catch (error) {
                        return fixture.codeOf(error.message)
                    } finally {
                        ec.message.clearErrors()
                    }
                })
            const assetId = car("Direct", {meterUomId: "LEN_mi"})
            const plain = add("No setting")
            const of = (id, more) => direct({assetId: id, productMeterTypeId: "PdMtrOdometer", ...more})
            const at = days => new Date(Date.now() + 86400000 * days)
            const own = [
                of(assetId, {meterValue: 100, meterUomId: "LEN_km"}),
                of(assetId, {meterValue: 100, meterUomId: "LEN_mi", readingDate: at(-5)}),
                of(assetId, {meterValue: 90}),
                of(assetId, {meterValue: 110, readingDate: at(-6)}),
                of(assetId, {meterValue: 90, readingReasonEnumId: "AmrReset", changeReason: "New"})
            ]
            const without = [of(plain, {meterValue: 100, meterUomId: "LEN_km", readingDate: at(-5)}), of(plain, {meterValue: 90})]
            const modelled = add("By its model")
            system(() => {
                make("mantle.product.Product", {productId: id("MODEL"), productName: "Model", ownerPartyId: HOME})
                make("mantle.product.maintenance.ProductMeter", {
                    ...{productMeterId: id("PM"), productId: id("MODEL")},
                    productMeterTypeId: "PdMtrOdometer",
                    meterUomId: "LEN_km",
                    isCumulative: "Y"
                })
                make(SETTING, {assetId: modelled, productMeterTypeId: "PdMtrOdometer", meterUomId: "LEN_mi", isCumulative: "N"})
                call("update#" + ASSET, {assetId: modelled, productId: id("MODEL")})
            })
            const model = [
                of(modelled, {meterValue: 100, meterUomId: "LEN_mi"}),
                of(modelled, {meterValue: 100, meterUomId: "LEN_km", readingDate: at(-5)}),
                of(modelled, {meterValue: 90})
            ]
            return {own, without, model}
        },
        then({own, without, model}) {
            own == ["UNIT_MISMATCH", "done", "READING_DECREASING", "READING_DECREASING", "done"]
            without == ["done", "done"]
            model == ["UNIT_MISMATCH", "done", "READING_DECREASING"]
        }
    }
)
