// What happened to a belonging and at a place of a household (mantle.product.BelongingServices get#AssetHistory and
// get#FacilityHistory; mr-home plan/design-home-auto.md HA-HISTORY): one dated list whose parts are told to who sees each, paged
// with nothing lost or repeated. Run: ./moq test mr-mantle --spec BelongingHistory
const fixture = ec.resource
    .script("component://mr-mantle/test/product/BelongingFixture.js")
    .belongings({prefix: "HBH", artifact: "mantle.spec.BelongingHistory", call, login})
const {HOME, OTHER, AT_WORK, FACILITY} = fixture
const {id, system, make, people, doing, must, add, addBox, box, thing, revision} = fixture
const AUDIT = "moqui.entity.EntityAuditLog"
const ofThing = (name, assetId, more = {}, household) => doing(name, "get#AssetHistory", {assetId, ...more}, household)
const ofPlace = (name, place, more = {}, household) =>
    doing(name, "get#FacilityHistory", {facilityId: id(place), ...more}, household)
const side = ({placeName, boxName}) => [placeName, boxName].filter(Boolean).join(" in ") || "-"
const money = (amount, uomId) => (amount ? Number(amount) + " " + uomId : "-")
const words = row =>
    ({
        added: () =>
            ["added", row.assetName || row.boxName, row.to && side(row.from) + " to " + side(row.to)].filter(Boolean).join(" "),
        moved: () => ["moved", row.assetName || row.boxName, side(row.from) + " to " + side(row.to)].filter(Boolean).join(" "),
        retired: () =>
            ["retired", row.assetName, row.endReasonText, row.endedToName, row.endedDay, row.placeName].filter(Boolean).join(" "),
        restored: () => ["restored", row.assetName, row.placeName].filter(Boolean).join(" "),
        price: () => "price " + [money(row.fromAmount, row.fromUomId), money(row.toAmount, row.toUomId)].join(" to "),
        reading: () => "reading " + row.meterText + " " + Number(String(row.meterValue)),
        chore: () => "chore " + row.choreName + " by " + row.doneByName + (row.placeName ? " at " + row.placeName : "")
    })
        [row.kind]()
        .trim()
const told = out => out.error || out.historyList.map(words)
// Every page of a list, by pages of this size
function paged(read, pageSize) {
    const [list, sizes] = [[], []]
    let cursor = null
    for (let i = 0; i < 60; i++) {
        const out = must(read({pageSize, cursor}))
        list.push(...out.historyList)
        sizes.push(out.historyList.length)
        cursor = out.nextCursor
        if (!cursor) break
    }
    return {ids: list.map(row => row.entryId), sizes}
}
// A time of a chore that was done, as the chores' own services leave it
function doneChore(key, choreName, about, name, doneDate) {
    make("mantle.work.chore.Chore", {
        ...{choreId: id(key), choreName, organizationPartyId: HOME, statusId: "ChoreActive", scheduleEnumId: "ChsWhenever"},
        ...{assignmentEnumId: "ChaAnyone", passedEnumId: "ChpStays", revision: 1, ...about}
    })
    make("mantle.work.effort.WorkEffort", {
        ...{workEffortId: id(key), workEffortName: choreName, workEffortTypeEnumId: "WetTask", statusId: "WeComplete"},
        ownerPartyId: HOME
    })
    make("mantle.work.chore.ChoreOccurrence", {
        ...{workEffortId: id(key), choreId: id(key), occurrenceKey: "1", outcomeEnumId: "ChoDone", doneByPartyId: id(name)},
        ...{doneDate, revision: 1}
    })
}
let bicycle, crate

spec({
    setupSpec() {
        people()
        crate = addBox("GARAGE", {boxName: "Crate"})
        bicycle = add("Bicycle", {facilityId: id("HOUSE"), acquireCost: "400", acquireCostUomId: "USD"})
        const step = (verb, parameters) => {
            sleep(2)
            return must(doing("BOB", verb, parameters))
        }
        const change = more => step("store#Belonging", {assetId: bicycle, expectedRevision: revision(thing(bicycle)), ...more})
        step("move#Belongings", {assetIdList: [bicycle], containerId: crate})
        change({acquireCost: "450", comments: "Blue"})
        step("move#Belongings", {containerIdList: [crate], facilityId: id("ATTIC")})
        sleep(2)
        system(() => {
            doneChore("OIL", "Oil the chain", {assetId: bicycle}, "SAM", ec.user.nowTimestamp)
            make("mantle.product.maintenance.ProductMeterType", {productMeterTypeId: id("KM"), description: "Distance"})
            sleep(2)
            make("mantle.product.maintenance.AssetMeter", {
                ...{assetId: bicycle, productMeterTypeId: id("KM"), meterValue: 120, readingDate: ec.user.nowTimestamp},
                readingReasonEnumId: "AmrReading"
            })
        })
        step("retire#Belonging", {assetId: bicycle, endReasonEnumId: "AerGivenAway", endedToName: "Ann", endedDate: "2026-11-05"})
        step("restore#Belonging", {assetId: bicycle})
        step("move#Belongings", {assetIdList: [bicycle], facilityId: id("ATTIC")})
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature(
    "a thing's history is one list of all that happened to it, the latest first, and each part is told to who sees that alone",
    {
        when() {
            const bob = ofThing("BOB", bicycle)
            return {
                all: told(bob),
                carol: told(ofThing("CAROL", bicycle)),
                pat: ofThing("PAT", bicycle),
                fields: bob.historyList.map(row => Object.keys(row)).flat(),
                days: bob.historyList.every(row => /^\d{4}-\d{2}-\d{2}$/.test(row.day)),
                box: bob.historyList.filter(row => row.isWithBox).map(words)
            }
        },
        then({all, carol, pat, fields, days, box}) {
            all ==
                [
                    "moved Crate to -",
                    "restored",
                    "retired Given away Ann 2026-11-05",
                    "reading Distance 120",
                    "chore Oil the chain by SAM Household mode",
                    "moved GARAGE to ATTIC",
                    "price 400 USD to 450 USD",
                    "moved HOUSE to GARAGE in Crate",
                    "added",
                    "price - to 400 USD"
                ]
            // Carol sees no chores, and Pat neither those nor a price, and no word that there is more
            carol == all.filter(text => !text.startsWith("chore"))
            told(pat) == all.filter(text => !/^(chore|price)/.test(text))
            pat.nextCursor === null
            !pat.historyList.some(row => row.kind === "price" || Object.keys(row).some(name => /amount/i.test(name)))
            // no time of anything, and nobody who moved it
            days
            fields.filter(name => /date|time|user/i.test(name)).join() === ""
            box == ["moved GARAGE to ATTIC"]
        }
    }
)

feature(
    "a place's history has the chores done there and the things and boxes that came and went, with the rooms inside it, a box's things once as the box",
    {
        when() {
            system(() => {
                doneChore("SWEEP", "Sweep", {facilityId: id("GARAGE")}, "BOB", ec.user.nowTimestamp)
                // of the other household, by a mistake of whoever wrote it
                make(AUDIT, {
                    ...{
                        changedEntityName: fixture.ASSET,
                        changedFieldName: "facilityId",
                        changeOperation: "update",
                        newValueText: id("GARAGE")
                    },
                    ...{pkPrimaryValue: add("Their saw", {}, "FINN", OTHER), changedDate: ec.user.nowTimestamp, changeId: "X"}
                })
            })
            return {
                garage: told(ofPlace("BOB", "GARAGE")),
                house: told(ofPlace("BOB", "HOUSE")),
                pat: told(ofPlace("PAT", "GARAGE"))
            }
        },
        then({garage, house, pat}) {
            garage ==
                [
                    "chore Sweep by BOB Household mode at GARAGE",
                    "moved Crate GARAGE to ATTIC",
                    "moved Bicycle HOUSE to GARAGE",
                    "added Crate - to GARAGE"
                ]
            pat == garage.slice(1)
            house ==
                [
                    "chore Sweep by BOB Household mode at GARAGE",
                    "restored Bicycle ATTIC",
                    "retired Bicycle Given away Ann 2026-11-05 ATTIC",
                    "moved Crate GARAGE to ATTIC",
                    "moved Bicycle HOUSE to GARAGE",
                    "added Bicycle - to HOUSE",
                    "added Crate - to GARAGE"
                ]
        }
    }
)

feature(
    "what a thing cost is in its history from the first time it was said, in its currency, and so is a change of the currency alone",
    {
        when() {
            const clock = add("Clock")
            const change = more => {
                sleep(2)
                must(doing("BOB", "store#Belonging", {assetId: clock, expectedRevision: revision(thing(clock)), ...more}))
            }
            change({acquireCost: "20", acquireCostUomId: "USD"})
            change({acquireCostUomId: "EUR"})
            change({acquireCost: "", comments: "A gift"})
            change({acquireCost: "35.50", acquireCostUomId: "USD"})
            return {bob: told(ofThing("BOB", clock)), pat: told(ofThing("PAT", clock))}
        },
        then({bob, pat}) {
            bob == ["price - to 35.5 USD", "price 20 EUR to -", "price 20 USD to 20 EUR", "price - to 20 USD", "added"]
            pat == ["added"]
        }
    }
)

feature("a place tells what was sold there, and not what was sold after it went elsewhere", {
    when() {
        const step = (verb, parameters) => {
            sleep(2)
            return must(doing("BOB", verb, parameters))
        }
        system(() =>
            make(FACILITY, {facilityId: id("STALL"), facilityName: "STALL", facilityTypeEnumId: "FcTpRoom", ownerPartyId: HOME})
        )
        const sell = assetId => step("retire#Belonging", {assetId, endReasonEnumId: "AerSold", endedDate: "2026-12-01"})
        const [pony, cart] = ["Pony", "Cart"].map(name => add(name, {facilityId: id("STALL")}))
        sell(pony)
        step("move#Belongings", {assetIdList: [cart], facilityId: id("ATTIC")})
        sell(cart)
        // what was given away elsewhere before is no reason for a further page
        return {stall: told(ofPlace("PAT", "STALL")), sizes: paged(more => ofPlace("PAT", "STALL", more), 1).sizes}
    },
    then({stall, sizes}) {
        stall ==
            ["moved Cart STALL to ATTIC", "retired Pony Sold 2026-12-01 STALL", "added Cart - to STALL", "added Pony - to STALL"]
        sizes.join() === "1,1,1,1"
    }
})

feature("who does not see the household's things reads no history of them, and that of another household's is not there", {
    when() {
        const theirs = add("Their bicycle", {}, "FINN", OTHER)
        return {
            thing: ["SAM", "LEE", "DAN"].map(name => ofThing(name, bicycle).error || "told"),
            place: ["SAM", "LEE", "DAN"].map(name => ofPlace(name, "GARAGE").error || "told"),
            away: [
                ofThing("BOB", bicycle, {}, AT_WORK),
                ofThing("NED", bicycle, {}, AT_WORK),
                ofThing("john.doe", bicycle, {}, AT_WORK),
                ofThing("CAROL", bicycle, {}, OTHER),
                ofThing("CAROL", theirs),
                ofPlace("CAROL", "THEIRS"),
                ofPlace("BOB", "OFFICE"),
                ofPlace("john.doe", "GARAGE", {}, AT_WORK)
            ].map(out => out.error)
        }
    },
    then({thing, place, away}) {
        thing.join() === "told,PERMISSION_DENIED,RECORD_UNAVAILABLE"
        place.join() === thing.join()
        away.every(error => error === "RECORD_UNAVAILABLE")
    }
})

feature("pages of any size give each entry once, also where many have one moment, and a cursor of something else is refused", {
    when() {
        const kettle = add("Kettle")
        const at = new Date(Date.UTC(2031, 5, 1, 12))
        system(() => {
            for (let i = 0; i < 4; i++) doneChore("K" + i, "Descale " + i, {assetId: kettle, facilityId: id("HOUSE")}, "SAM", at)
            for (let i = 0; i < 5; i++) {
                const common = {
                    changedEntityName: fixture.ASSET,
                    pkPrimaryValue: kettle,
                    changeOperation: "update",
                    changedDate: at
                }
                // a move of place and box, which is one entry of two rows
                make(AUDIT, {
                    ...common,
                    auditHistorySeqId: id("A" + i),
                    changeId: id("A" + i),
                    changedFieldName: "facilityId",
                    newValueText: id("HOUSE")
                })
                make(AUDIT, {
                    ...common,
                    auditHistorySeqId: id("B" + i),
                    changeId: id("A" + i),
                    changedFieldName: "containerId",
                    newValueText: crate
                })
                make(AUDIT, {
                    ...{...common, auditHistorySeqId: id("C" + i), changeId: id("C" + i), changedFieldName: "acquireCost"},
                    ...{oldValueText: "1", newValueText: "2"}
                })
            }
        })
        const read = name => more => ofThing(name, kettle, more)
        const whole = ofThing("BOB", kettle, {pageSize: 100}).historyList.map(row => row.entryId)
        const pages = [1, 2, 3, 7].map(size => paged(read("BOB"), size))
        const pat = paged(read("PAT"), 2).ids
        const place = [100, 2].map(size => paged(more => ofPlace("BOB", "HOUSE", more), size).ids.join())
        // what happens while somebody reads moves no page
        const first = ofThing("BOB", kettle, {pageSize: 4})
        system(() => doneChore("LATE", "Descale late", {assetId: kettle}, "SAM", new Date(Date.UTC(2032, 0, 1))))
        const next = ofThing("BOB", kettle, {pageSize: 4, cursor: first.nextCursor})
        const cursor = first.nextCursor
        const choreCursor = whole.find(text => text.startsWith("chore:"))
        const bad = [
            ofThing("BOB", bicycle, {cursor}),
            ofThing("PAT", kettle, {cursor: choreCursor}),
            ofThing("PAT", kettle, {cursor: whole.find(text => text.startsWith("price:"))}),
            ofThing("BOB", kettle, {cursor: "none"}),
            ofThing("BOB", kettle, {cursor: "chore:NONE"})
        ].map(out => out.error)
        return {whole, pages, pat, place, next: next.historyList.map(row => row.entryId), bad}
    },
    then({whole, pages, pat, place, next, bad}) {
        whole.length === 15
        new Set(whole).size === 15
        pages.every(({ids}) => ids.join() === whole.join())
        // no page is short or empty before the last
        pages.every(({sizes}) => sizes.slice(0, -1).every(size => size === sizes[0]) && sizes[sizes.length - 1] > 0)
        pat.join() === whole.filter(text => !/^(chore|price):/.test(text)).join()
        place[0] === place[1]
        next.join() === whole.slice(4, 8).join()
        bad.every(error => error === "CURSOR_INVALID")
    }
})
