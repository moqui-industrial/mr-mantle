// The places of a household (mantle.facility.PlaceServices; mr-home plan/design-home-auto.md §5): the tree with what is in it, who reads and
// who changes it, two people at once, and that a place that is closed loses nothing. The household is BelongingFixture.js's.
// Run: ./moq test mr-mantle --spec Places
const prefix = "HPC"
const fixture = ec.resource
    .script("component://mr-mantle/test/product/BelongingFixture.js")
    .belongings({prefix, artifact: "mantle.spec.Places", call, login})
const {HOME, OTHER, BUSINESS, AT_WORK, FACILITY, id, system, make, people, allow, as, rows, codeOf, must, add, addBox, short} =
    fixture
const P = "mantle.facility.PlaceServices."
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
function doing(name, service, parameters = {}, household = HOME) {
    return as(name, household === AT_WORK ? undefined : household, () => {
        try {
            const out =
                ec.service
                    .sync()
                    .name(P + service)
                    .parameters(parameters)
                    .call() || {}
            if (!ec.message.hasError()) return out
            const text = ec.message.getErrorsString().trim()
            return {error: codeOf(text), text}
        } catch (error) {
            return {error: codeOf(error.message), text: String(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    })
}
const tree = (name = "BOB", more = {}, household = HOME) => {
    const out = doing(name, "find#Places", more, household)
    return (
        out.error ||
        out.placeList
            .map(row => "-".repeat(row.depth) + row.placeName + (row.isClosed ? " closed" : "") + " " + row.thingCount)
            .join("|")
    )
}
const read = (facilityId, name = "BOB", household = HOME) => doing(name, "get#Place", {facilityId}, household)
const row = facilityId => rows(FACILITY, {facilityId})[0]
const change = (facilityId, more, name = "BOB") =>
    doing(name, "store#Place", {facilityId, expectedRevision: must(read(facilityId, name)).place.revision, ...more})
const told = ({error, isChanged, isStale, message, placeCount}) =>
    error || (isChanged ? "done " + placeCount : (isStale ? "stale: " : "") + message)
const rooms = (names, more = {}) => ({placeList: names.map(placeName => ({placeName})), ...more})

spec({
    setupSpec() {
        people()
        system(() => {
            for (const [name, household] of [
                ["BOB", HOME],
                ["CAROL", HOME],
                ["CAROL", OTHER],
                ["FINN", OTHER],
                ["LEE", HOME],
                // by mistake: a guest has none of it
                ["DAN", HOME]
            ])
                allow(name, household, "FACILITY_EDIT")
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a home and its rooms are the household's, and read as a tree with the number of things in each", {
    when() {
        const before = tree()
        const home = must(
            doing("BOB", "store#Place", {placeName: "Lake house", kindEnumId: "FcTpHome", organizationPartyId: HOME})
        ).facilityId
        const added = must(
            doing("CAROL", "add#Places", {
                parentFacilityId: home,
                placeList: [{placeName: "Kitchen"}, {placeName: " "}, {placeName: "Garage", kindEnumId: "FcTpGarage"}]
            })
        ).addedList
        const pantry = must(doing("BOB", "store#Place", {placeName: "Pantry", parentFacilityId: added[0].facilityId})).facilityId
        const byName = Object.fromEntries(added.map(place => [place.placeName, place.facilityId]))
        add("Toaster", {facilityId: byName.Kitchen})
        add("Jam jars", {facilityId: pantry})
        system(() =>
            make("mantle.product.asset.Container", {containerId: id("B1"), containerTypeEnumId: "CtBox", facilityId: pantry})
        )
        add("Spoon", {containerId: id("B1")})
        return {
            before,
            shown: tree(),
            sam: tree("SAM"),
            home: read(home),
            pantry: read(pantry, "SAM"),
            stored: [home, pantry, byName.Garage].map(row),
            closed: tree("BOB", {withClosed: "Y"})
        }
    },
    then({before, shown, sam, home, pantry, stored, closed}) {
        before === "HOUSE 0|-ATTIC 0|-GARAGE 0"
        shown === "Lake house 3|-Garage 0|-Kitchen 3|--Pantry 2|" + before
        sam === shown
        closed === shown + "|SHED closed 0"
        stored.every(place => place.ownerPartyId === HOME && place.openedDate != null)
        stored.map(place => place.facilityTypeEnumId).join() === "FcTpHome,FcTpRoom,FcTpGarage"
        // a home has the household's time zone, and a room its home's
        stored.map(place => place.timeZone || "none").join() === "America/Chicago,none,none"
        home.roomList.map(place => place.placeName + place.thingCount).join() === "Garage0,Kitchen3"
        pantry.place.timeZone === "America/Chicago"
        pantry.place.hasOwnZone === false
        pantry.place.boxCount === 1
        pantry.aboveList.map(place => place.placeName).join() === "Kitchen,Lake house"
        home.mayEdit === true
        pantry.mayEdit === false
    }
})

feature("who looks things up changes no place, and nobody reaches one of elsewhere", {
    when() {
        const house = id("HOUSE")
        const reads = (name, household) => [tree(name, {}, household), read(house, name, household).error].join()
        const all = [
            ["store#Place", {placeName: "Attic"}],
            ["store#Place", {facilityId: house, placeName: "Mine"}],
            ["add#Places", {parentFacilityId: house, ...rooms(["Cellar"])}],
            ["store#PlaceAddress", {facilityId: house, city: "Springfield"}],
            ["close#Place", {facilityId: house}],
            ["reopen#Place", {facilityId: id("SHED")}]
        ]
        const writes = (name, household) => all.map(([service, values]) => doing(name, service, values, household).error).join()
        const same = codes => Array.from(new Set(codes.split(","))).join()
        const before = JSON.stringify(rows(FACILITY, {ownerPartyId: HOME}).map(place => Number(place.lastUpdatedStamp)))
        return {
            sam: same(writes("SAM")),
            pat: same(writes("PAT")),
            // Chores and the right to change places, and not to see them
            lee: [reads("LEE"), same(writes("LEE"))].join(),
            dan: [reads("DAN"), same(writes("DAN"))].join(),
            admin: [reads("john.doe", AT_WORK), same(writes("john.doe", AT_WORK))].join(),
            bobAtWork: reads("BOB", AT_WORK),
            ned: reads("NED", AT_WORK),
            // Carol is in both, and each page is of one
            carol: [
                read(house, "CAROL", OTHER).error,
                tree("CAROL", {}, OTHER),
                doing("CAROL", "find#Places", {organizationPartyId: HOME}, OTHER).error
            ],
            finn: writes("FINN", OTHER),
            bob: [
                read(id("THEIRS")).error,
                read(id("OFFICE")).error,
                read("no such place").error,
                doing("BOB", "close#Place", {facilityId: id("THEIRS")}).error,
                doing("BOB", "store#Place", {placeName: "Desk", parentFacilityId: id("THEIRS")}).error,
                change(id("ATTIC"), {parentFacilityId: id("OFFICE")}).error
            ],
            isSame: before === JSON.stringify(rows(FACILITY, {ownerPartyId: HOME}).map(place => Number(place.lastUpdatedStamp)))
        }
    },
    then({sam, pat, lee, dan, admin, bobAtWork, ned, carol, finn, bob, isSame}) {
        sam === "PERMISSION_DENIED"
        pat === "PERMISSION_DENIED"
        lee === "PERMISSION_DENIED,PERMISSION_DENIED,PERMISSION_DENIED"
        dan === "RECORD_UNAVAILABLE,RECORD_UNAVAILABLE,RECORD_UNAVAILABLE"
        admin === dan
        bobAtWork === "RECORD_UNAVAILABLE,RECORD_UNAVAILABLE"
        ned === bobAtWork
        carol.join() === "RECORD_UNAVAILABLE,THEIRS 0,RECORD_UNAVAILABLE"
        // Finn makes a place of his own household by the first
        finn === ",RECORD_UNAVAILABLE,RECORD_UNAVAILABLE,RECORD_UNAVAILABLE,RECORD_UNAVAILABLE,RECORD_UNAVAILABLE"
        bob.every(code => code === "RECORD_UNAVAILABLE")
        isSame
    }
})

feature(
    "two people at one place: the second is told, the same rooms are there once, and a press that is sent again makes nothing",
    {
        when() {
            const home = must(
                doing("BOB", "store#Place", {placeName: "Flat", kindEnumId: "FcTpHome", operationKey: id("K1")})
            ).facilityId
            const again = doing("BOB", "store#Place", {placeName: "Flat", kindEnumId: "FcTpHome", operationKey: id("K1")})
            const old = read(home).place.revision
            sleep(3)
            const first = doing("CAROL", "store#Place", {facilityId: home, expectedRevision: old, comments: "Third floor"})
            const second = doing("BOB", "store#Place", {facilityId: home, expectedRevision: old, comments: "Lost"})
            const stale = told(doing("BOB", "close#Place", {facilityId: home, expectedRevision: old}))
            const press = {parentFacilityId: home, operationKey: id("K2"), ...rooms(["Kitchen", "Bedroom", "kitchen "])}
            const one = doing("BOB", "add#Places", press)
            const two = doing("CAROL", "add#Places", {
                parentFacilityId: home,
                operationKey: id("K3"),
                ...rooms(["Bedroom", "Bathroom"])
            })
            const resent = doing("BOB", "add#Places", press)
            const names = list => Array.from(list, place => place.placeName).join()
            return {
                again: again.facilityId === home && again.alreadyApplied,
                first: first.error,
                second: second.error,
                words: second.text,
                stale,
                comments: row(home).description,
                lists: [one.addedList, one.thereList, two.addedList, two.thereList, resent.addedList].map(names),
                resent: resent.alreadyApplied,
                shown: read(home)
                    .roomList.map(place => place.placeName)
                    .join(),
                taken: [
                    doing("BOB", "store#Place", {placeName: " bathroom", parentFacilityId: home}).error,
                    change(two.addedList[0].facilityId, {placeName: "Bedroom"}).error,
                    // its own, written otherwise
                    change(two.addedList[0].facilityId, {placeName: "bathroom"}).error
                ]
            }
        },
        then({again, first, second, words, stale, comments, lists, resent, shown, taken}) {
            again
            !first
            second === "REVISION_CHANGED"
            words.endsWith("Flat changed since you read it. Open it again")
            stale === "stale: This changed meanwhile. Look at it again"
            comments === "Third floor"
            lists.join("|") === "Kitchen,Bedroom||Bathroom|Bedroom|Bedroom,Kitchen"
            resent
            shown === "Bathroom,Bedroom,Kitchen"
            taken[0] === "NAME_TAKEN"
            taken[1] === "NAME_TAKEN"
            !taken[2]
        }
    }
)

feature("two people who add the same rooms at one moment make each once", {
    when() {
        const home = must(doing("BOB", "store#Place", {placeName: "Cottage", kindEnumId: "FcTpHome"})).facilityId
        const calls = ["BOB", "CAROL"].map(name => [
            id(name),
            {parentFacilityId: home, operationKey: id("AT_" + name), ...rooms(["Kitchen", "Hall", "Attic"])}
        ])
        const answers = parallel(
            2,
            (threadNum, {calls, HOME, service, key}) => {
                const state = ec.cache.getCache("mantle.spec.places")
                const [userId, parameters] = calls[threadNum]
                login(userId)
                ec.artifactExecution.disableAuthz()
                ec.resource.script("component://mr-mantle/service/mantle/Access.js").enterHousehold(HOME)
                state.put(key + threadNum, "here")
                for (let i = 0; i < 300 && !(state.get(key + "0") && state.get(key + "1")); i++) sleep(5)
                try {
                    return ec.transaction.runRequireNew(30, "Not added", () => {
                        const out = ec.service.sync().name(service).parameters(parameters).disableAuthz().call() || {}
                        if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                        return {added: out.addedList.length, there: out.thereList.length}
                    })
                } catch (error) {
                    return {error: String(error.message)}
                } finally {
                    ec.message.clearErrors()
                }
            },
            {calls, HOME, service: P + "add#Places", key: id("ROOMS")}
        )
        return {
            answers: Array.from(answers),
            shown: read(home)
                .roomList.map(place => place.placeName)
                .join()
        }
    },
    then({answers, shown}) {
        answers.map(answer => answer.error || answer.added + "+" + answer.there).sort() == ["0+3", "3+0"]
        shown == "Attic,Hall,Kitchen"
    }
})

feature("a place has a name, a kind that is offered, a place above it that is no part of it, and a time zone", {
    when() {
        const make = more => doing("BOB", "store#Place", more).error
        const home = must(
            doing("BOB", "store#Place", {placeName: "Cabin", kindEnumId: "FcTpHome", timeZone: "America/Denver"})
        ).facilityId
        const room = must(
            doing("BOB", "store#Place", {placeName: "Loft", parentFacilityId: home, timeZone: "Asia/Tokyo"})
        ).facilityId
        const long = "Room ".repeat(51).trim()
        const refused = [
            make({placeName: "  "}),
            make({placeName: "x".repeat(256)}),
            make({placeName: "Silo", kindEnumId: "FcTpWarehouse"}),
            make({placeName: "Moon", timeZone: "Moon/Base"}),
            make({placeName: "In the shed", parentFacilityId: id("SHED")}),
            doing("BOB", "add#Places", {parentFacilityId: home, placeList: []}).error,
            doing("BOB", "add#Places", {parentFacilityId: home, ...rooms(Array.from({length: 51}, (_, at) => "R" + at))}).error,
            change(home, {parentFacilityId: room}).error,
            change(home, {parentFacilityId: home}).error
        ]
        const longest = must(doing("BOB", "store#Place", {placeName: long, parentFacilityId: home}))
        // out of its home it keeps the time that it went by
        must(change(room, {parentFacilityId: ""}))
        const moved = row(room)
        must(change(room, {parentFacilityId: id("HOUSE")}))
        let deep = home
        let levels = 1
        for (; levels < 20; levels++) {
            const out = doing("BOB", "store#Place", {placeName: "Nest " + levels, parentFacilityId: deep})
            if (out.error) return {refused, longest, moved, back: row(room), levels, tooDeep: out.error}
            deep = out.facilityId
        }
        return {refused}
    },
    then({refused, longest, moved, back, levels, tooDeep}) {
        refused.join() ===
            "NAME_REQUIRED,TEXT_TOO_LONG,CHOICE_UNAVAILABLE,TIME_ZONE_REQUIRED,RECORD_UNAVAILABLE,NAME_REQUIRED,TOO_MANY,PARENT_CYCLE,PARENT_CYCLE"
        !!longest.facilityId
        moved.timeZone === "America/Denver"
        moved.parentFacilityId == null
        back.timeZone == null
        levels === 10
        tooDeep === "TOO_DEEP"
    }
})

feature("an address is the place's own or a copy of the household's, and what is in the place goes by it", {
    when() {
        const home = must(doing("BOB", "store#Place", {placeName: "Farm", kindEnumId: "FcTpHome"})).facilityId
        const barn = must(doing("BOB", "store#Place", {placeName: "Barn", parentFacilityId: home})).facilityId
        const save = (more, expectedRevision = read(home).place.revision) =>
            doing("BOB", "store#PlaceAddress", {facilityId: home, expectedRevision, ...more})
        const none = save({ofHousehold: "Y"}).error
        system(() => {
            const contactMechId = id("ELM")
            make("mantle.party.contact.ContactMech", {contactMechId, contactMechTypeEnumId: "CmtPostalAddress"})
            make("mantle.party.contact.PostalAddress", {
                contactMechId,
                address1: "12 Elm St",
                city: "Springfield",
                countryGeoId: "USA"
            })
            make("mantle.party.contact.PartyContactMech", {
                partyId: HOME,
                contactMechId,
                contactMechPurposeId: "PostalPrimary",
                fromDate: 0
            })
        })
        must(save({ofHousehold: "Y"}))
        const copied = read(home).place
        sleep(3)
        must(save({address1: "1 Farm Road", city: "Shelbyville", countryGeoId: "USA"}))
        const inBarn = read(barn, "SAM").place
        const late = doing("CAROL", "store#Place", {facilityId: home, expectedRevision: copied.revision, comments: "Late"}).error
        const partial = save({postalCode: "60601"}).error
        must(save({}))
        return {none, copied, inBarn, late, partial, gone: read(home).place}
    },
    then({none, copied, inBarn, late, partial, gone}) {
        none === "ADDRESS_REQUIRED"
        copied.address.address1 === "12 Elm St"
        copied.addressOfName === null
        inBarn.address.city === "Shelbyville"
        inBarn.addressOfName === "Farm"
        late === "REVISION_CHANGED"
        partial === "ADDRESS_REQUIRED"
        gone.address === null
    }
})

feature("a closed place keeps what is in it, and opens again with the rooms that were closed with it", {
    when() {
        const home = must(doing("BOB", "store#Place", {placeName: "Old flat", kindEnumId: "FcTpHome"})).facilityId
        const [hall, attic] = must(
            doing("BOB", "add#Places", {parentFacilityId: home, ...rooms(["Hall", "Old attic"])})
        ).addedList.map(place => place.facilityId)
        const coat = add("Coat", {facilityId: hall})
        const box = addBox("HOUSE")
        system(() => {
            call("update#mantle.product.asset.Container", {containerId: box, facilityId: attic})
            for (const [choreId, facilityId, statusId] of [
                ["SWEEP", hall, "ChoreActive"],
                ["DUST", home, "ChorePaused"],
                ["OVER", home, "ChoreEnded"]
            ])
                make("mantle.work.chore.Chore", {
                    ...{choreId: id(choreId), organizationPartyId: HOME, choreName: choreId, statusId, facilityId},
                    ...{scheduleEnumId: "ChsWhenever", assignmentEnumId: "ChaAnyone", passedEnumId: "ChpStays", revision: 1}
                })
        })
        must(doing("BOB", "close#Place", {facilityId: attic}))
        sleep(3)
        const before = read(home)
        const closing = told(doing("BOB", "close#Place", {facilityId: home, expectedRevision: before.place.revision}))
        const again = told(doing("CAROL", "close#Place", {facilityId: home, expectedRevision: before.place.revision}))
        const closed = read(home)
        const refused = [
            doing("BOB", "store#Place", {facilityId: home, expectedRevision: closed.place.revision, comments: "x"}).error,
            doing("BOB", "add#Places", {parentFacilityId: home, ...rooms(["Den"])}).error,
            doing("BOB", "reopen#Place", {facilityId: hall}).error
        ]
        const kept = [lib.one("mantle.product.asset.Asset", {assetId: coat}).facilityId === hall, tree("BOB", {withClosed: "Y"})]
        const chores = [before.openList, read(home, "CAROL").openList].map(list => list.map(row => row.name).join())
        // somebody made another by its name meanwhile
        const other = must(doing("BOB", "store#Place", {placeName: "Old flat"})).facilityId
        const taken = doing("BOB", "reopen#Place", {facilityId: home})
        must(change(other, {placeName: "New flat"}))
        const opened = told(doing("CAROL", "reopen#Place", {facilityId: home, expectedRevision: closed.place.revision}))
        return {
            before,
            closing,
            again,
            closed,
            refused,
            kept,
            chores,
            taken,
            opened,
            open: [home, hall, attic].map(place => row(place).closedDate == null)
        }
    },
    then({before, closing, again, closed, refused, kept, chores, taken, opened, open}) {
        before.closingCount === 1
        before.place.thingCount === 1
        before.place.boxCount === 1
        closing === "done 2"
        again === "It is closed already"
        closed.place.closedDay?.length === 10
        refused.join() === "PLACE_CLOSED,RECORD_UNAVAILABLE,PARENT_CLOSED"
        kept[0]
        kept[1].includes("Old flat closed 1|-Hall closed 1|-Old attic closed 0")
        // Carol has no chores to see
        chores.join("|") === "DUST,SWEEP|"
        taken.error === "NAME_TAKEN"
        taken.text.endsWith(
            "There is another place named Old flat there now. Give that one another name first, and then open this one again"
        )
        opened === "done 2"
        open.join() === "true,true,false"
    }
})

feature("text is taken as it is written, of a new place and of one that is changed", {
    when() {
        const [name, comments] = ["Shelves <2 m> & more", "a < b, <b>bold</b>"]
        const facilityId = must(doing("BOB", "store#Place", {placeName: name, comments, shutOffNotes: comments})).facilityId
        const added = must(doing("BOB", "add#Places", {parentFacilityId: facilityId, ...rooms(["Under <1 m>"])})).addedList[0]
        must(change(facilityId, {placeName: name + "!", comments: comments + "!"}))
        const {place, roomList} = read(facilityId)
        return {told: [place.placeName, place.comments, place.shutOffNotes, roomList[0].placeName], added}
    },
    then({told, added}) {
        told.join("|") === "Shelves <2 m> & more!|a < b, <b>bold</b>!|a < b, <b>bold</b>|Under <1 m>"
        added.placeName === "Under <1 m>"
    }
})

feature("a home without a time zone, in a household without one, is changed in all but what needs one", {
    when() {
        system(() => {
            allow("FINN", OTHER, "FACILITY_EDIT")
            call("delete#mantle.party.PartySetting", {partyId: OTHER, partySettingTypeId: "OrganizationTimeZone"})
        })
        const home = id("THEIRS")
        const store = more => {
            const {place} = read(home, "FINN", OTHER)
            return (
                doing("FINN", "store#Place", {facilityId: home, expectedRevision: place.revision, ...more}, OTHER).error ||
                "saved"
            )
        }
        const noted = store({shutOffNotes: "Under the sink"})
        const between = row(home)
        return {
            noted,
            notes: between.shutOffNotes,
            zone: between.timeZone || "none",
            asked: [store({timeZone: ""}), doing("FINN", "store#Place", {placeName: "Hut"}, OTHER).error],
            chosen: store({timeZone: "America/Denver"}),
            later: row(home).timeZone
        }
    },
    then({noted, notes, zone, asked, chosen, later}) {
        noted === "saved"
        notes === "Under the sink"
        zone === "none"
        asked.join() === "TIME_ZONE_REQUIRED,TIME_ZONE_REQUIRED"
        chosen === "saved"
        later === "America/Denver"
    }
})

feature("a closed household is read and not changed", {
    when() {
        system(() => call("update#mantle.party.HouseholdProfile", {organizationPartyId: HOME, closedDate: ec.user.nowTimestamp}))
        const out = {
            refused: doing("BOB", "store#Place", {placeName: "Late"}).error,
            mayEdit: read(id("HOUSE")).mayEdit,
            isRead: tree("SAM").includes("HOUSE")
        }
        system(() => call("update#mantle.party.HouseholdProfile", {organizationPartyId: HOME, closedDate: null}))
        return out
    },
    then({refused, mayEdit, isRead}) {
        refused === "HOUSEHOLD_CLOSED"
        mayEdit === false
        isRead
    }
})
