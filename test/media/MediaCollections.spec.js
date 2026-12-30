// Albums and other collections (service/mantle/media/MediaCollections.js) and what sharing one opens and tells. FAMILY is the household's, managed by Bob, with Carol
// who adds to it and Sam who sees it; BOBS is Bob's own and CAROLS is Carol's. Dan is a guest of the household, with whom Bob may share.
// Run: ./moq test mr-mantle --spec MediaCollections
const prefix = "MPCL"
const {HOME, OTHER, GROUP, id, system, people, library, share, item, source, file, libraryOf, by, M, make} = ec.resource
    .script("component://mr-mantle/test/media/MediaFixture.js")
    .fixture({prefix, call, login})
const {rows} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const C = "MediaCollectionServices."
const A = "MediaAccessServices."
const short = value => value.substring(prefix.length + 1)
const code = answer => /\b([A-Z]+_[A-Z_]+):/.exec(answer.error || "")?.[1] || answer.error || null
const ids = {}
const at = name => ({mediaCollectionId: ids[name]})
const ask = (who, service, parameters, home = HOME) => by(who, home, C + service, parameters)
const add = (who, name, items) => ask(who, "add#CollectionItems", {...at(name), mediaItemIdList: items.map(one => id(one))})
const entries = (who, name) => Array.from(ask(who, "get#MediaCollectionItems", at(name)).itemList || [])
const inside = (who, name) =>
    entries(who, name)
        .map(row => short(row.mediaItemId))
        .join()
const entryOf = (who, name, item) => {
    const {itemSeqId, mediaItemId} = entries(who, name).find(row => row.mediaItemId === id(item))
    return {itemSeqId, mediaItemId}
}
const sees = (who, item, home = HOME) => by(who, home, A + "get#MediaAccess", {mediaItemId: id(item)}).level
const told = who =>
    system(() =>
        rows("moqui.security.user.NotificationMessageByUser", {topic: "MediaShared", userId: id(who)}).map(row => ({
            title: row.titleText,
            of: JSON.parse(row.messageJson).mediaCollectionId || JSON.parse(row.messageJson).mediaItemId
        }))
    )

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            people()
            library("BOBS", {ownerUserId: id("BOB")})
            library("CAROLS", {ownerUserId: id("CAROL")})
            library("FAMILY", {organizationPartyId: HOME})
            share(libraryOf("FAMILY"), "BOB", "Manage")
            share(libraryOf("FAMILY"), "CAROL", "Contribute")
            share(libraryOf("FAMILY"), "SAM")
            const {driveId} = make("moqui.resource.ResourceDrive", {
                driveId: id("DRIVE"),
                driveName: "Photos",
                driveKindEnumId: "RdkShared",
                rootLocation: "dbresource://spec/" + prefix
            })
            for (const name of ["BOBS", "CAROLS", "FAMILY"]) source(name, name, driveId, {canWrite: "Y"})
            const photo = (name, of, takenDay, values = {}) => {
                item(name, of, {mediaSourceId: id(of), takenDay, sortTitle: name, addedByUserId: id("BOB"), ...values})
                file(name, of, driveId, `${of}/${name}.jpg`, {contentTag: "tag-" + name})
            }
            photo("LAKE", "FAMILY", "2026-07-04")
            photo("SHORE", "FAMILY", "2026-07-02")
            photo("DAWN", "FAMILY", "2026-07-03")
            photo("ICE", "BOBS", "2025-12-30")
            photo("TREE", "CAROLS", "2026-05-01")
            item("SONG", "FAMILY", {itemTypeEnumId: "MitTrack"})
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a person makes an album of what they see, and nobody else has it", {
    when() {
        const make = (who, collectionName, more = {}, home = HOME) =>
            ask(who, "create#MediaCollection", {collectionName, ...more}, home)
        ids.TRIP = make("BOB", "Trip", {mediaItemIdList: [id("LAKE"), id("SHORE")]}).mediaCollectionId
        ids.SAMS = make("SAM", "Sam's best", {mediaItemIdList: [id("DAWN")]}).mediaCollectionId
        return {
            trip: inside("BOB", "TRIP"),
            again: add("BOB", "TRIP", ["LAKE", "DAWN"]),
            guest: code(make("DAN", "Dan's")),
            unnamed: code(make("BOB", " ")),
            song: code(add("BOB", "TRIP", ["SONG"])),
            unseen: code(add("SAM", "SAMS", ["ICE"])),
            others: ["CAROL", "DAN"].map(who => code(ask(who, "get#MediaCollection", at("TRIP")))),
            gone: code(ask("CAROL", "get#MediaCollection", {mediaCollectionId: "none"})),
            lists: ["BOB", "CAROL", "SAM"].map(who =>
                Array.from(
                    ask(who, "get#MediaCollections", {}).collectionList,
                    row => row.collectionName + " " + row.itemCount
                ).join()
            )
        }
    },
    then({trip, again, guest, unnamed, song, unseen, others, gone, lists}) {
        trip == "LAKE,SHORE"
        again.addedCount == 1
        again.alreadyCount == 1
        guest == "PERMISSION_DENIED"
        unnamed == "NAME_REQUIRED"
        song == "KIND_DIFFERS"
        unseen == "RECORD_UNAVAILABLE"
        others == ["RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE"]
        gone == "RECORD_UNAVAILABLE"
        lists == ["Trip 3", "", "Sam's best 1"]
    }
})

feature("the order is that of who manages it, and a move is taken back but for what was moved since", {
    when() {
        const seqOf = name => entryOf("BOB", "TRIP", name).itemSeqId
        const move = (names, before, more = {}) =>
            ask("BOB", "move#CollectionItems", {
                ...at("TRIP"),
                itemSeqIdList: names.map(seqOf),
                beforeItemSeqId: before && seqOf(before),
                ...more
            })
        const orders = [inside("BOB", "TRIP")]
        const first = move(["DAWN"], "LAKE")
        orders.push(inside("BOB", "TRIP"))
        const back = ask("BOB", "move#CollectionItems", {...at("TRIP"), backList: first.undoList, sortEnumId: first.sortEnumId})
        orders.push(inside("BOB", "TRIP"))
        ask("BOB", "update#MediaCollection", {...at("TRIP"), sortEnumId: "MctsTaken"})
        orders.push(inside("BOB", "TRIP"))
        const second = move(["SHORE"], null)
        orders.push(inside("BOB", "TRIP"))
        ask("BOB", "move#CollectionItems", {...at("TRIP"), backList: second.undoList, sortEnumId: second.sortEnumId})
        orders.push(inside("BOB", "TRIP"))
        return {orders, left: back.leftCount, was: second.sortEnumId}
    },
    then({orders, left, was}) {
        orders ==
            ["LAKE,SHORE,DAWN", "DAWN,LAKE,SHORE", "LAKE,SHORE,DAWN", "SHORE,DAWN,LAKE", "DAWN,LAKE,SHORE", "SHORE,DAWN,LAKE"]
        left == 0
        was == "MctsTaken"
    }
})

feature("a shared album opens what is in it and what is put there later, by who may show it", {
    when() {
        const before = sees("DAN", "LAKE")
        const shared = by("BOB", HOME, A + "share#Media", {...at("TRIP"), userId: id("DAN")})
        by("BOB", HOME, A + "share#Media", {...at("TRIP"), userId: id("CAROL"), permissionEnumId: "MshContribute"})
        ids.share = shared.mediaShareId
        const opened = [before, sees("DAN", "LAKE"), sees("DAN", "ICE")]
        add("BOB", "TRIP", ["ICE"])
        opened.push(sees("DAN", "ICE"))
        const readers = ask("CAROL", "get#MediaCollection", at("TRIP")).collection.readers
        return {
            opened,
            // Carol may not share with a guest, who has the album
            carol: code(add("CAROL", "TRIP", ["TREE"])),
            readers: Array.from(readers.personList, person => person.name + (person.isGuest ? " guest" : ""))
                .sort()
                .join(),
            guestLists: ask("DAN", "get#MediaCollection", at("TRIP")).collection.readers,
            guestAdds: code(add("DAN", "TRIP", ["LAKE"])),
            guestRenames: code(ask("DAN", "update#MediaCollection", {...at("TRIP"), collectionName: "Mine"})),
            elsewhere: code(ask("ERIN", "get#MediaCollection", at("TRIP"), OTHER))
        }
    },
    then({opened, carol, readers, guestLists, guestAdds, guestRenames, elsewhere}) {
        opened == [0, 1, 0, 1]
        carol == "PERMISSION_DENIED"
        readers.includes("guest")
        guestLists == null
        guestAdds == "PERMISSION_DENIED"
        guestRenames == "PERMISSION_DENIED"
        elsewhere == "RECORD_UNAVAILABLE"
    }
})

feature("who puts something there takes it out, and it is put back in the name of who gave it", {
    when() {
        by("BOB", HOME, A + "end#MediaShare", {mediaShareId: ids.share})
        const ended = sees("DAN", "LAKE")
        const added = add("CAROL", "TRIP", ["TREE"])
        const bobSees = [sees("BOB", "TREE")]
        const notHers = code(
            ask("CAROL", "remove#CollectionItems", {...at("TRIP"), entryList: [entryOf("CAROL", "TRIP", "LAKE")]})
        )
        const out = ask("BOB", "remove#CollectionItems", {...at("TRIP"), entryList: [entryOf("BOB", "TRIP", "TREE")]})
        bobSees.push(sees("BOB", "TREE"))
        const notTheirs = code(ask("CAROL", "restore#CollectionItems", {...at("TRIP"), removalId: out.removalId}))
        const back = ask("BOB", "restore#CollectionItems", {...at("TRIP"), removalId: out.removalId})
        bobSees.push(sees("BOB", "TREE"))
        const [link] = rows(M + "MediaCollectionItem", {...at("TRIP"), mediaItemId: id("TREE")})
        // an Undo of what was added, twice
        const undone = [1, 2].map(() => ask("CAROL", "remove#CollectionItems", {...at("TRIP"), entryList: added.undoList}))
        return {
            ended,
            bobSees,
            notHers,
            notTheirs,
            back,
            giver: short(link.addedByUserId),
            undone: undone.map(row => row.removedCount + " " + row.leftCount)
        }
    },
    then({ended, bobSees, notHers, notTheirs, back, giver, undone}) {
        ended == 0
        bobSees == [1, 0, 1]
        notHers == "PERMISSION_DENIED"
        notTheirs == "RECORD_UNAVAILABLE"
        back.restoredCount == 1
        giver == "CAROL"
        undone == ["1 0", "0 1"]
    }
})

feature("a deleted album is there for nobody, and comes back with its shares", {
    when() {
        const levels = () => [sees("CAROL", "ICE"), code(ask("CAROL", "get#MediaCollection", at("TRIP")))]
        const all = [levels()]
        const notHers = code(ask("CAROL", "delete#MediaCollection", at("TRIP")))
        ask("BOB", "delete#MediaCollection", at("TRIP"))
        all.push(levels())
        const notTheirs = code(ask("CAROL", "restore#MediaCollection", at("TRIP")))
        const deleted = ["BOB", "CAROL"].map(who =>
            Array.from(ask(who, "get#DeletedCollections").collectionList, row => row.collectionName).join()
        )
        ask("BOB", "restore#MediaCollection", at("TRIP"))
        all.push(levels())
        return {all, notHers, notTheirs, deleted}
    },
    then({all, notHers, notTheirs, deleted}) {
        deleted == ["Trip", ""]
        all ==
            [
                [1, null],
                [0, "RECORD_UNAVAILABLE"],
                [1, null]
            ]
        notHers == "PERMISSION_DENIED"
        notTheirs == "RECORD_UNAVAILABLE"
    }
})

feature("who something is shared with is told once for many, with no name in it, and who shares is not", {
    when() {
        const before = ["DAN", "CAROL"].map(told)
        // more of the same person's while that is not read yet, a change of what was shared, and the household as a whole
        by("BOB", HOME, A + "share#Media", {mediaItemId: id("LAKE"), userId: id("DAN")})
        by("BOB", HOME, A + "share#Media", {...at("TRIP"), userId: id("CAROL")})
        ids.PARTY = ask("BOB", "create#MediaCollection", {
            collectionName: "Party",
            mediaItemIdList: [id("LAKE")]
        }).mediaCollectionId
        by("BOB", HOME, A + "share#Media", {...at("PARTY"), withHousehold: true})
        const {personList} = by("SAM", HOME, A + "get#MediaShareChoices", at("SAMS"))
        return {
            before: before.map(list => list.map(row => row.of === ids.TRIP)),
            title: before[0][0].title,
            after: ["DAN", "CAROL", "SAM", "BOB"].map(who => told(who).length),
            // a child is not told of guests, whom they do not share with
            choices: Array.from(personList, person => short(person.userId))
                .sort()
                .join(),
            outside: code(by("SAM", HOME, A + "share#Media", {...at("SAMS"), userId: id("DAN")}))
        }
    },
    then({before, title, after, choices, outside}) {
        before == [[true], [true]]
        !title.includes("Trip")
        after == [1, 1, 1, 0]
        choices == "BOB,CAROL"
        outside == "PERMISSION_DENIED"
    }
})
