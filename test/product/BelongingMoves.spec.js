// Where the things of a household are (mantle.product.BelongingServices; mr-home plan/design-home-auto.md §6.2 to §6.4): boxes,
// moves, what is no longer the household's and comes back, two people at once, and that none of it reaches stock or the books.
// Run: ./moq test mr-mantle --spec BelongingMoves
const prefix = "HBM"
const fixture = ec.resource
    .script("component://mr-mantle/test/product/BelongingFixture.js")
    .belongings({prefix, artifact: "mantle.spec.BelongingMoves", call, login})
const {HOME, OTHER, BUSINESS, ASSET, BOX, FACILITY, B} = fixture
const {id, system, make, people, rows, doing, must, add, addBox, thing, box, revision, where, list} = fixture
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const act = (name, verb, parameters) => doing(name, verb, parameters)
const move = (name, parameters) => act(name, "move#Belongings", parameters)
const told = ({error, isChanged, isStale, message}) => error || (isChanged ? "done" : (isStale ? "stale: " : "") + message)
const change = (containerId, more, name = "BOB") =>
    doing(name, "store#Box", {containerId, expectedRevision: revision(box(containerId)), ...more})
const OLD = "stale: This changed meanwhile. Look at it again"
// what would show that something reached stock or the books
const books = () =>
    [
        "mantle.ledger.transaction.AcctgTrans",
        "mantle.ledger.transaction.PostingOperation",
        ...["AssetDetail", "AssetBookEvent", "AssetDepreciation", "PhysicalInventory"].map(
            name => "mantle.product.asset." + name
        ),
        "mantle.product.receipt.AssetReceipt",
        ...["AssetIssuance", "AssetReservation"].map(name => "mantle.product.issuance." + name)
    ]
        .map(entity => entity.split(".").pop() + " " + ec.entity.find(entity).disableAuthz().count())
        .join()
let before

spec({
    setupSpec() {
        people()
        before = books()
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a box stands at a place of the household, has a number of its own there, and the next one is offered", {
    when() {
        const first = act("BOB", "store#Box", {facilityId: id("GARAGE"), boxName: "Skis"})
        const second = act("CAROL", "store#Box", {facilityId: id("ATTIC"), boxNumber: "12"})
        const offered = act("PAT", "find#Boxes")
        const third = act("PAT", "store#Box", {facilityId: id("ATTIC")})
        const made = more => act("BOB", "store#Box", more).error
        const elsewhere = doing("FINN", "store#Box", {facilityId: id("THEIRS"), boxNumber: "12"}, OTHER)
        return {
            numbers: [first, second, third, elsewhere].map(row => row.boxNumber),
            next: offered.nextBoxNumber,
            seen: offered.boxList.map(row => [row.boxLabel, row.placeName, row.thingCount].join()),
            row: box(first.containerId),
            refused: [
                made({boxName: "Nowhere"}),
                change(first.containerId, {facilityId: ""}).error,
                made({facilityId: id("THEIRS")}),
                made({facilityId: id("SHED")}),
                made({facilityId: id("GARAGE"), boxNumber: " 12 "}),
                change(first.containerId, {boxNumber: "12"}).error,
                change(elsewhere.containerId, {boxName: "Mine"}).error,
                act("SAM", "store#Box", {facilityId: id("GARAGE")}).error,
                act("LEE", "find#Boxes").error
            ],
            sam: act("SAM", "find#Boxes")
        }
    },
    then({numbers, next, seen, row, refused, sam}) {
        numbers.join() === "1,12,13,12"
        next === "13"
        seen.join("|") === "Skis,GARAGE,0|Box 12,ATTIC,0"
        row.containerTypeEnumId === "CtBox"
        refused.join() ===
            "PLACE_REQUIRED,PLACE_REQUIRED,RECORD_UNAVAILABLE,RECORD_UNAVAILABLE,NUMBER_TAKEN,NUMBER_TAKEN,RECORD_UNAVAILABLE,PERMISSION_DENIED,PERMISSION_DENIED"
        sam.boxListCount === 3
        sam.nextBoxNumber === null
    }
})

feature("things go into a box and out of it, a box goes with what is in it, and of a move that is refused nothing moves", {
    when() {
        const [crate, chest] = [addBox("GARAGE"), addBox("ATTIC")]
        const [tent, lamp, rope] = ["Tent", "Lamp", "Rope"].map(name => add(name, {facilityId: id("HOUSE")}))
        const all = () => [tent, lamp, rope].map(where)
        // the box says the place
        const into = move("PAT", {assetIdList: [tent, lamp], containerId: crate, facilityId: id("HOUSE")})
        const boxed = all()
        const again = told(move("PAT", {assetIdList: [tent], containerId: crate}))
        const lampAt = revision(thing(lamp))
        sleep(3)
        const carried = move("BOB", {containerIdList: [crate], facilityId: id("ATTIC")})
        const moved = all()
        const renamed = change(crate, {boxName: "Camping"})
        const edit = doing("BOB", "store#Belonging", {assetId: lamp, expectedRevision: lampAt, assetName: "Old lamp"}).error
        const out = told(move("BOB", {assetIdList: [lamp], facilityId: id("ATTIC")}))
        const both = move("BOB", {assetIdList: [lamp, rope], containerIdList: [crate], facilityId: id("GARAGE")})
        const settled = all()
        const stock = id("FLOUR")
        system(() => {
            const common = {assetTypeEnumId: "AstTpInventory", statusId: "AstAvailable", assetName: "Flour", ownerPartyId: HOME}
            make(ASSET, {...common, assetId: stock, hasQuantity: "Y", facilityId: id("ATTIC"), containerId: chest})
            make(ASSET, {assetId: id("DESK"), assetTypeEnumId: "AstTpEquipment", assetName: "Desk", ownerPartyId: BUSINESS})
        })
        const tried = parameters => move("BOB", {assetIdList: [rope], ...parameters}).error
        const refused = [
            tried({containerIdList: [chest], containerId: crate}),
            tried({}),
            move("BOB", {facilityId: id("ATTIC")}).error,
            tried({facilityId: id("SHED")}),
            tried({facilityId: id("THEIRS")}),
            tried({assetIdList: [rope, stock], facilityId: id("ATTIC")}),
            tried({assetIdList: [rope, id("DESK")], facilityId: id("ATTIC")}),
            tried({containerIdList: [chest], facilityId: id("GARAGE")}),
            move("SAM", {assetIdList: [rope], facilityId: id("ATTIC")}).error
        ]
        return {into, boxed, again, carried, moved, renamed, edit, out, both, settled, refused, crate, after: all()}
    },
    then({into, boxed, again, carried, moved, renamed, edit, out, both, settled, refused, crate, after}) {
        into.movedCount === 2
        boxed ==
            [
                ["GARAGE", crate],
                ["GARAGE", crate],
                ["HOUSE", null]
            ]
        again === "It is there already"
        carried.movedCount === 1
        moved ==
            [
                ["ATTIC", crate],
                ["ATTIC", crate],
                ["HOUSE", null]
            ]
        !renamed.error
        // a form from before the box was moved has an older place in it
        edit === "REVISION_CHANGED"
        out === "done"
        both.movedCount === 3
        settled ==
            [
                ["GARAGE", crate],
                ["GARAGE", null],
                ["GARAGE", null]
            ]
        refused.join() ===
            "BOX_IN_BOX,PLACE_REQUIRED,RECORD_REQUIRED,RECORD_UNAVAILABLE,RECORD_UNAVAILABLE,RECORD_UNAVAILABLE,RECORD_UNAVAILABLE,BOX_HAS_STOCK,PERMISSION_DENIED"
        after == settled
    }
})

feature("a saved form moves a thing by what was changed in it, and a box that is renamed changes none of its things", {
    when() {
        const crate = addBox("GARAGE")
        const lamp = add("Form lamp", {containerId: crate})
        const save = more =>
            must(doing("BOB", "store#Belonging", {assetId: lamp, expectedRevision: revision(thing(lamp)), ...more})) &&
            where(lamp)
        const steps = [
            // the form has both, and neither was touched
            save({facilityId: id("GARAGE"), containerId: crate, assetName: "Form lamp 2"}),
            save({comments: "Nothing of its place"}),
            // another place chosen, its box left as it was
            save({facilityId: id("ATTIC"), containerId: crate}),
            save({facilityId: id("ATTIC"), containerId: crate + ""}),
            save({containerId: ""}),
            save({facilityId: ""})
        ]
        must(move("BOB", {assetIdList: [lamp], containerId: crate}))
        const was = revision(thing(lamp))
        sleep(3)
        must(change(crate, {boxName: "Lamps"}))
        return {steps, crate, isSame: revision(thing(lamp)) === was}
    },
    then({steps, crate, isSame}) {
        steps ==
            [
                ["GARAGE", crate],
                ["GARAGE", crate],
                ["ATTIC", null],
                ["GARAGE", crate],
                ["GARAGE", null],
                [null, null]
            ]
        isSame
    }
})

feature(
    "a box with something in it is not ended; an empty one leaves the lists, takes nothing, and is used again with a free number at a place in use",
    {
        when() {
            const old = must(act("BOB", "store#Box", {facilityId: id("GARAGE"), boxNumber: "A1"})).containerId
            const kite = add("Kite", {containerId: old})
            const full = change(old, {isEnded: "Y"}).error
            must(move("BOB", {assetIdList: [kite], facilityId: id("ATTIC")}))
            must(change(old, {isEnded: "Y"}))
            const ended = [
                act("BOB", "find#Boxes", {text: "A1"}).boxListCount,
                act("BOB", "find#Boxes", {text: "A1", isEnded: "Y"}).boxListCount,
                act("BOB", "find#Boxes", {containerId: old}).boxList[0].isEnded,
                move("BOB", {assetIdList: [kite], containerId: old}).error,
                move("BOB", {containerIdList: [old], facilityId: id("ATTIC")}).error,
                change(old, {boxName: "Late"}).error
            ]
            // its number is free, and then it is not
            const next = must(act("BOB", "store#Box", {facilityId: id("GARAGE"), boxNumber: "a1"})).containerId
            const taken = change(old, {isEnded: "N"}).error
            system(() => call("update#" + FACILITY, {facilityId: id("GARAGE"), closedDate: "2001-01-01T00:00:00Z"}))
            const nowhere = change(old, {isEnded: "N", boxNumber: "A2"}).error
            const back = change(old, {isEnded: "N", boxNumber: "A2", facilityId: id("ATTIC")})
            system(() => call("update#" + FACILITY, {facilityId: id("GARAGE"), closedDate: null}))
            return {
                full,
                ended,
                taken,
                nowhere,
                back: back.error || [back.boxNumber, box(old).thruDate],
                next: box(next).serialNumber
            }
        },
        then({full, ended, taken, nowhere, back, next}) {
            full === "BOX_NOT_EMPTY"
            ended.join() === "0,1,true,BOX_ENDED,BOX_ENDED,BOX_ENDED"
            taken === "NUMBER_TAKEN"
            nowhere === "RECORD_UNAVAILABLE"
            back == ["A2", null]
            next === "a1"
        }
    }
)

feature(
    "what is no longer ours goes the way of the states, leaves lists and box, hands back what is open for who sees it, and ends none of it",
    {
        when() {
            const crate = addBox("ATTIC")
            const drill = add("Drill", {containerId: crate, whosePartyId: id("SAM"), acquiredDate: "2026-03-01"})
            system(() => {
                make("mantle.work.chore.Chore", {
                    ...{choreId: id("OIL"), choreName: "Oil the drill", organizationPartyId: HOME, assetId: drill},
                    ...{
                        statusId: "ChoreActive",
                        scheduleEnumId: "ChsWhenever",
                        assignmentEnumId: "ChaAnyone",
                        passedEnumId: "ChpStays",
                        revision: 1
                    }
                })
                make("mantle.work.maintenance.MaintenanceSchedule", {
                    ...{maintenanceScheduleId: id("PLAN"), scheduleName: "Yearly check", organizationPartyId: HOME},
                    ...{assetId: drill, statusId: "MschActive"}
                })
                // one that nobody has taken, and one that is a repair now, which is named once
                for (const [key, requestName] of Object.entries({NEW: "It hums", TAKEN: "It is slow"})) {
                    make("mantle.request.Request", {
                        ...{requestId: id(key), requestName, requestTypeEnumId: "RqtMaintenance", organizationPartyId: HOME},
                        statusId: "ReqReviewed"
                    })
                    make("mantle.request.RequestRecord", {requestId: id(key), recordEntityName: ASSET, recordId: drill})
                }
                ec.resource.script("component://mr-mantle/service/mantle/work/RepairTasks.js").own(() => {
                    make("mantle.work.effort.WorkEffort", {
                        ...{workEffortId: id("WORK"), workEffortTypeEnumId: "WetTask", purposeEnumId: "WepMaintenance"},
                        ...{workEffortName: "It is slow", statusId: "WeApproved", ownerPartyId: HOME}
                    })
                    make("mantle.work.maintenance.MaintenanceWorkOrder", {workEffortId: id("WORK"), assetId: drill, revision: 1})
                })
                make("mantle.request.RequestWorkEffort", {requestId: id("TAKEN"), workEffortId: id("WORK")})
                fixture.allow("BOB", HOME, "MAINTENANCE_VIEW")
            })
            const give = (more, name = "PAT") =>
                act(name, "retire#Belonging", {assetId: drill, endReasonEnumId: "AerGivenAway", ...more})
            const refused = [
                give({}, "SAM").error,
                give({endReasonEnumId: ""}).error,
                give({endReasonEnumId: "AdtSale"}).error,
                give({endedDate: "2999-01-01"}).error,
                give({endedDate: "2026-02-28"}).error,
                give({expectedRevision: "1"}).message
            ]
            const open = name =>
                doing(name, "get#Belonging", {assetId: drill})
                    .openList.map(row => row.kind + " " + row.name)
                    .join()
            const beforehand = ["BOB", "PAT"].map(open)
            const done = give({endedDate: "2026-12-24", endedToName: "The neighbor"})
            const row = thing(drill)
            const entry = doing("SAM", "get#AssetHistory", {assetId: drill}).historyList[0]
            const states = rows(
                "moqui.entity.EntityAuditLog",
                {changedEntityName: ASSET, pkPrimaryValue: drill, changedFieldName: "statusId"},
                "auditHistorySeqId"
            )
            return {
                ...{refused, beforehand, done, again: told(give({})), at: where(drill)},
                row: [row.statusId, lib.calendarDateText(row.actualEndOfLife), row.endReasonEnumId, row.endedToName],
                entry: [entry.kind, entry.endedDay, entry.endReasonText].join(),
                way: states.map(each => each.newValueText).join(),
                lists: [
                    list("PAT", {text: "drill"}),
                    list("PAT", {text: "drill", isGone: "Y"}),
                    list("PAT", {containerId: crate})
                ],
                gone: doing("PAT", "find#Belongings", {text: "drill", isGone: "Y"}).belongingList[0],
                empty: !change(crate, {isEnded: "Y"}).error,
                edit: doing("PAT", "store#Belonging", {assetId: drill, expectedRevision: revision(row), assetName: "X"}).error,
                move: move("PAT", {assetIdList: [drill], facilityId: id("ATTIC")}).error,
                still: [rows("mantle.work.chore.Chore", {choreId: id("OIL")})[0].statusId, open("BOB")]
            }
        },
        then({refused, beforehand, done, again, at, row, entry, way, lists, gone, empty, edit, move, still}) {
            refused.join() ===
                "PERMISSION_DENIED,REASON_REQUIRED,CHOICE_UNAVAILABLE,DATE_FUTURE,DATE_BEFORE_ACQUIRED,This changed meanwhile. Look at it again"
            // Pat sees neither chores nor repairs
            beforehand.join("|") === "chore Oil the drill,plan Yearly check,repair It is slow,report It hums|"
            done.isChanged === true
            done.openList.length === 0
            again === "It is no longer the household's already"
            at == ["ATTIC", null]
            row == ["AstDelivered", "2026-12-24", "AerGivenAway", "The neighbor"]
            entry === "retired,2026-12-24,Given away"
            way === "AstInUse,AstInStorage,AstDelivered"
            lists.join("|") === "|Drill|"
            "2026-12-24,Given away,The neighbor,SAM Household mode" ===
                [gone.endedDay, gone.endReasonText, gone.endedToName, gone.whoseName].join()
            empty
            edit === "NOT_OURS"
            move === "NOT_OURS"
            still == ["ChoreActive", "chore Oil the drill,plan Yearly check,repair It is slow,report It hums"]
        }
    }
)

feature("what comes back is in its box where that is now, or says that the box or the place is gone", {
    when() {
        const gone = assetId => must(act("BOB", "retire#Belonging", {assetId, endReasonEnumId: "AerLost"}))
        const back = (assetId, name = "BOB") => act(name, "restore#Belonging", {assetId})
        system(() =>
            make(FACILITY, {facilityId: id("CABIN"), facilityName: "Cabin", facilityTypeEnumId: "FcTpRoom", ownerPartyId: HOME})
        )
        const [crate, old] = [addBox("GARAGE", {boxName: "Crate"}), addBox("GARAGE")]
        const [same, moved, unboxed, homeless] = [
            add("Same", {containerId: crate}),
            add("Moved", {containerId: crate}),
            add("Unboxed", {containerId: old}),
            add("Homeless", {facilityId: id("CABIN")})
        ]
        for (const assetId of [same, moved, unboxed, homeless]) gone(assetId)
        const sam = back(same, "SAM").error
        const older = told(act("BOB", "restore#Belonging", {assetId: same, expectedRevision: "1"}))
        const stillGone = thing(same).statusId
        const answers = [back(same)]
        const again = told(back(same))
        must(move("BOB", {containerIdList: [crate], facilityId: id("ATTIC")}))
        must(change(old, {isEnded: "Y"}))
        system(() => call("update#" + FACILITY, {facilityId: id("CABIN"), closedDate: "2001-01-01T00:00:00Z"}))
        const was = where(moved)
        answers.push(back(moved), back(unboxed), back(homeless))
        const row = thing(moved)
        return {
            ...{sam, older, stillGone, again, was, crate},
            places: [same, moved, unboxed, homeless].map(where),
            said: answers.map(row => [row.isChanged, row.isBoxGone, row.isPlaceGone, row.message].join()),
            row: [row.statusId, row.actualEndOfLife, row.endReasonEnumId, row.endedToName],
            listed: list("BOB", {containerId: crate})
        }
    },
    then({sam, older, stillGone, again, was, crate, places, said, row, listed}) {
        sam === "PERMISSION_DENIED"
        older === OLD
        stillGone === "AstDelivered"
        again === "It is the household's already"
        // it stayed where it was last while the box went on
        was == ["GARAGE", null]
        places ==
            [
                ["ATTIC", crate],
                ["ATTIC", crate],
                ["GARAGE", null],
                [null, null]
            ]
        said ==
            [
                "true,false,false,",
                "true,false,false,It is in Crate again, which is at ATTIC now",
                "true,true,false,The box it was in is no longer in use, so it is at GARAGE without one",
                "true,false,true,The place where it was is no longer in use, so it has no place now"
            ]
        row == ["AstInUse", null, null, null]
        listed === "Moved,Same"
    }
})

// Calls [service, parameters] of Bob and Carol in turn at the same moment, each in a transaction of its own. They wait one after
// the other for a third that holds the household, so the first is first. Answers of each its refusal, its message, or whether it
// changed anything
const atOnce = calls =>
    parallel(
        calls.length + 1,
        (threadNum, {calls, HOME, people}) => {
            const until = test => {
                for (let i = 0; i < 300 && !test(); i++) sleep(10)
                return test()
            }
            const waiting = () => {
                const sql = "SELECT count(DISTINCT pid) FROM pg_locks WHERE NOT granted"
                return Number(ec.entity.runSqlStatement("transactional", sql, 1).records[0][0])
            }
            login(threadNum ? people[threadNum % 2] : "john.doe")
            ec.artifactExecution.disableAuthz()
            const held = ec.cache.getCache("mantle.spec.belongings")
            const key = calls.map(([, parameters]) => JSON.stringify(parameters)).join()
            try {
                if (!threadNum) {
                    let all = false
                    ec.transaction.runRequireNew(30, "Not held", () => {
                        ec.entity
                            .find("mantle.party.HouseholdProfile")
                            .condition({organizationPartyId: HOME})
                            .forUpdate(true)
                            .one()
                        all = until(() => {
                            const count = waiting()
                            held.put(key, count + 1)
                            return count >= calls.length
                        })
                    })
                    return all ? "" : "They did not all wait for the household"
                }
                until(() => Number(held.get(key) || 0) >= threadNum)
                ec.resource.script("component://mr-mantle/service/mantle/Access.js").enterHousehold(HOME)
                const [service, parameters] = calls[threadNum - 1]
                return ec.transaction.runRequireNew(30, "Not done", () => {
                    const out = ec.service.sync().name(service).parameters(parameters).disableAuthz().call() || {}
                    if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                    return out.message || String(out.isChanged ?? "stored")
                })
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message).replace(/^[^]*?\b([A-Z]+_[A-Z_]+): [^]*$/, "$1")
            }
        },
        {calls, HOME, people: [id("BOB"), id("CAROL")]},
        {timeout: 30, transaction: false}
    )

feature("of two people at once the first is first, the second is told what is so, and a thing is always where its box is", {
    when() {
        const [crate, chest] = [addBox("GARAGE"), addBox("GARAGE")]
        const [saw, axe, hat] = ["Saw", "Axe", "Hat"].map(name => add(name, {facilityId: id("HOUSE")}))
        const read = (...ids) => Object.fromEntries(ids.map(assetId => [assetId, revision(thing(assetId))]))
        const call = (verb, parameters) => [B + verb, parameters]
        const answers = []
        // the same things, by two pages that read them before: in another order of the list too
        answers.push(
            atOnce([
                call("move#Belongings", {assetIdList: [saw, axe], facilityId: id("ATTIC"), expectedRevisionMap: read(saw, axe)}),
                call("move#Belongings", {assetIdList: [axe, saw], facilityId: id("GARAGE"), expectedRevisionMap: read(saw, axe)})
            ])
        )
        const moved = [saw, axe].map(where)
        // a box is moved while a thing is put in it
        answers.push(
            atOnce([
                call("move#Belongings", {containerIdList: [crate], facilityId: id("ATTIC")}),
                call("move#Belongings", {assetIdList: [saw], containerId: crate})
            ])
        )
        answers.push(
            atOnce([
                call("move#Belongings", {assetIdList: [axe], containerId: chest}),
                call("move#Belongings", {containerIdList: [chest], facilityId: id("ATTIC")})
            ])
        )
        const boxed = [saw, axe].map(where)
        // one is moved as it goes out of the house
        answers.push(
            atOnce([
                call("retire#Belonging", {assetId: hat, endReasonEnumId: "AerSold"}),
                call("move#Belongings", {assetIdList: [hat], containerId: crate}),
                call("retire#Belonging", {assetId: hat, endReasonEnumId: "AerLost"})
            ])
        )
        // a box is ended as something is put in it, and two boxes want one number
        const spare = addBox("GARAGE")
        answers.push(
            atOnce([
                call("store#Box", {containerId: spare, isEnded: "Y", expectedRevision: revision(box(spare))}),
                call("move#Belongings", {assetIdList: [saw], containerId: spare})
            ])
        )
        answers.push(
            atOnce([
                call("store#Box", {facilityId: id("GARAGE"), boxNumber: "77"}),
                call("store#Box", {facilityId: id("ATTIC"), boxNumber: "77"})
            ])
        )
        return {
            answers: answers.map(list => Array.from(list).slice(1)),
            held: answers.map(list => list[0]).join(""),
            moved,
            boxed,
            crate,
            chest,
            hat: thing(hat)
        }
    },
    then({answers, held, moved, boxed, crate, chest, hat}) {
        held === ""
        answers[0] == ["true", "This changed meanwhile. Look at it again"]
        moved ==
            [
                ["ATTIC", null],
                ["ATTIC", null]
            ]
        answers[1] == ["true", "true"]
        answers[2] == ["true", "true"]
        boxed ==
            [
                ["ATTIC", crate],
                ["ATTIC", chest]
            ]
        answers[3] == ["true", "NOT_OURS", "It is no longer the household's already"]
        hat.endReasonEnumId === "AerSold"
        answers[4] == ["stored", "BOX_ENDED"]
        answers[5] == ["stored", "NUMBER_TAKEN"]
    }
})

feature("nothing of all this reached stock or the books, and HR of a business reads none of it", {
    when() {
        const things = rows(ASSET, {ownerPartyId: HOME, assetTypeEnumId: "AstTpEquipment"})
        const held = ec.resource
            .script("component://mr-mantle/service/mantle/facility/HouseholdResources.js")
            .atWork(rows(ASSET + "PartyAssignment", {partyId: id("SAM")}))
        return {
            count: things.length,
            after: books(),
            states: Array.from(new Set(things.map(row => row.statusId)))
                .sort()
                .join(),
            counted: things.filter(
                row =>
                    row.hasQuantity !== "N" ||
                    row.quantityOnHandTotal != null ||
                    row.availableToPromiseTotal != null ||
                    row.depreciationTypeEnumId
            ).length,
            assigned: rows(ASSET + "PartyAssignment", {partyId: id("SAM")}).length,
            held: held.length,
            boxes: rows(BOX, {containerTypeEnumId: "CtBox"}).filter(row => !row.facilityId).length
        }
    },
    then({count, after, states, counted, assigned, held, boxes}) {
        count > 12
        after === before
        states === "AstDelivered,AstInUse"
        counted === 0
        assigned === 1
        held === 0
        boxes === 0
    }
})
