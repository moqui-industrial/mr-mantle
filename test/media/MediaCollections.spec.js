// Albums and other collections (service/mantle/media/MediaCollections.js) and what sharing one opens and tells. FAMILY is the household's, managed by Bob, with Carol
// who adds to it and Sam who sees it; BOBS is Bob's own and CAROLS is Carol's. Dan is a guest of the household, with whom Bob may share.
// Run: ./moq test mr-mantle --spec MediaCollections
const prefix = "MPCL"
const {HOME, OTHER, GROUP, id, system, people, member, allow, library, share, item, source, file, libraryOf, by, M, make} =
    ec.resource.script("component://mr-mantle/test/media/MediaFixture.js").fixture({prefix, call, login})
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
            library("SAMS", {ownerUserId: id("SAM")})
            item("KITE", "SAMS", {addedByUserId: id("SAM")})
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
        const odd = [[null], [{itemSeqId: seqOf("DAWN"), was: "1e40", now: 1000}]]
        return {
            orders,
            left: back.leftCount,
            was: second.sortEnumId,
            odd: odd.map(backList => code(ask("BOB", "move#CollectionItems", {...at("TRIP"), backList})))
        }
    },
    then({orders, left, was, odd}) {
        orders ==
            ["LAKE,SHORE,DAWN", "DAWN,LAKE,SHORE", "LAKE,SHORE,DAWN", "SHORE,DAWN,LAKE", "DAWN,LAKE,SHORE", "SHORE,DAWN,LAKE"]
        left == 0
        was == "MctsTaken"
        odd == ["LIST_UNKNOWN", "LIST_UNKNOWN"]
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
        const hers = ask("CAROL", "remove#CollectionItems", {...at("TRIP"), entryList: [entryOf("CAROL", "TRIP", "LAKE")]})
        const notHers = hers.removedCount + " " + hers.leftCount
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
        notHers == "0 1"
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

feature("a photo that somebody added who may not show it is there by the next who may, and who shares is told whose are in it", {
    when() {
        by("CAROL", HOME, A + "share#Media", {mediaItemId: id("TREE"), userId: id("SAM")})
        ids.KIDS = ask("BOB", "create#MediaCollection", {collectionName: "Kids", mediaItemIdList: [id("LAKE")]}).mediaCollectionId
        for (const who of ["SAM", "CAROL"])
            by("BOB", HOME, A + "share#Media", {
                ...at("KIDS"),
                userId: id(who),
                permissionEnumId: "MshContribute",
                mayDownload: true
            })
        const first = add("SAM", "KIDS", ["TREE", "KITE"])
        const bobSees = [sees("BOB", "TREE")]
        const again = add("CAROL", "KIDS", ["TREE"])
        bobSees.push(sees("BOB", "TREE"))
        const {content} = by("BOB", HOME, A + "get#MediaShareChoices", at("KIDS"))
        const {shareList} = by("BOB", HOME, A + "get#MediaAudience", at("KIDS"))
        return {
            first: first.addedCount + " " + first.unsharedCount,
            bobSees,
            again: [again.addedCount, again.alreadyCount, again.nowSharedCount].join(" "),
            content: content.itemCount + " " + content.sharerCount,
            givers: Array.from(content.giverList, person => short(person.userId) + " " + person.itemCount),
            shares: Array.from(shareList, row => row.makerCount + " " + row.itemCount)
        }
    },
    then({first, bobSees, again, content, givers, shares}) {
        first == "2 1"
        bobSees == [0, 1]
        again == "0 1 1"
        // a child first; what Bob's share says of files is so for the one of his
        content == "3 1"
        givers == ["SAM 1", "CAROL 1"]
        shares == ["1 3", "1 3"]
    }
})

feature("a guest sees by an album what is there of who may share outside, and a child's photos stay hidden", {
    when() {
        system(() => item("SWIM", "FAMILY", {addedByUserId: id("SAM")}))
        add("BOB", "KIDS", ["SWIM"])
        by("BOB", HOME, A + "share#Media", {...at("KIDS"), userId: id("DAN")})
        const danHas = () => [
            inside("DAN", "KIDS"),
            ["LAKE", "TREE", "KITE", "SWIM"].filter(name => sees("DAN", name) === 1).join()
        ]
        const before = danHas()
        const {personList} = by("BOB", HOME, A + "get#MediaShareChoices", at("KIDS"))
        const {content} = personList.find(person => person.userId === id("DAN"))
        const {alreadyCount, hiddenCount} = add("BOB", "KIDS", ["KITE", "LAKE"])
        system(() => allow("SAM", HOME, "MEDIA_SHARE_OUTSIDE"))
        return {
            before,
            allowed: danHas(),
            hidden: Array.from(content.hiddenList, person => short(person.userId) + " " + person.itemCount),
            told: [content.itemCount, alreadyCount, hiddenCount].join(" ")
        }
    },
    then({before, allowed, hidden, told}) {
        // of the household's library Bob shows what Sam had uploaded too
        before == ["LAKE,SWIM", "LAKE,SWIM"]
        allowed == ["LAKE,KITE,SWIM", "LAKE,KITE,SWIM"]
        hidden == ["SAM 1", "CAROL 1"]
        told == "2 2 1"
    }
})

feature("what another household shares with a child as its guest opens for them once Media is on for them at home", {
    when() {
        system(() => {
            library("ERINS", {ownerUserId: id("ERIN")})
            library("SMITHS", {organizationPartyId: OTHER})
            share(libraryOf("SMITHS"), "ERIN", "Manage")
            item("BARN", "ERINS")
            item("GOAT", "SMITHS")
            member("SAM", OTHER, "HmkGuest")
            allow("ERIN", OTHER, "MEDIA_SHARE_OUTSIDE")
        })
        const {mediaCollectionId} = ask(
            "ERIN",
            "create#MediaCollection",
            {collectionName: "Farm", mediaItemIdList: [id("BARN"), id("GOAT")]},
            OTHER
        )
        const before = told("SAM").length
        const gives = target => by("ERIN", OTHER, A + "share#Media", {...target, userId: id("SAM")}).error
        const errors = [{mediaCollectionId}, libraryOf("ERINS"), {mediaItemId: id("GOAT")}].map(gives)
        const has = () => {
            const {incomingList} = by("SAM", OTHER, A + "get#MediaShares")
            const album = ask("SAM", "get#MediaCollectionItems", {mediaCollectionId}, OTHER)
            const found = by("SAM", OTHER, "MediaItemServices.get#MediaTimeline").itemCount
            return [
                ["BARN", "GOAT", "LAKE"].map(name => sees("SAM", name, name === "LAKE" ? HOME : OTHER)).join(""),
                album.itemList?.length ?? code(album),
                incomingList.length,
                found
            ].join(" ")
        }
        const off = has()
        const isTold = told("SAM").length > before
        const [{isChildElsewhere}] = by("ERIN", OTHER, A + "get#MediaShareChoices", {mediaCollectionId}).personList.filter(
            person => person.userId === id("SAM")
        )
        system(() =>
            make("mantle.party.HouseholdMemberApp", {householdMemberId: id("SAM") + "_" + HOME, appKey: "Media", fromDate: 0})
        )
        return {errors, off, isTold, isChildElsewhere, on: has()}
    },
    then({errors, off, isTold, isChildElsewhere, on}) {
        errors == [undefined, undefined, undefined]
        // what is shared where Sam lives is there either way, as the photo from Carol, and so is a photo of their own
        off == "001 RECORD_UNAVAILABLE 1 2"
        !isTold
        isChildElsewhere
        on == "111 2 4 4"
    }
})

feature("a notice of one household holds back none of another", {
    when() {
        system(() => ["BOB", "CAROL"].forEach(name => member(name, OTHER, "HmkMember")))
        const before = told("CAROL").length
        const {mediaCollectionId} = ask("BOB", "create#MediaCollection", {collectionName: "Cabin"}, OTHER)
        const {error} = by("BOB", OTHER, A + "share#Media", {mediaCollectionId, userId: id("CAROL")})
        return {error, more: told("CAROL").length - before}
    },
    then({error, more}) {
        error == undefined
        more == 1
    }
})

feature("who lives in one of the homes of an album's owner is no guest of it", {
    when() {
        const parameters = {collectionName: "Both homes", mediaItemIdList: [id("TREE")]}
        ids.BOTH = ask("CAROL", "create#MediaCollection", parameters).mediaCollectionId
        const {error} = by("CAROL", HOME, A + "share#Media", {...at("BOTH"), withHousehold: true})
        return {error, seen: ["BOB", "SAM"].map(who => inside(who, "BOTH") + sees(who, "TREE")), dan: sees("DAN", "TREE")}
    },
    then({error, seen, dan}) {
        error == undefined
        // Sam lives in one of Carol's two homes, and Carol may not share outside either
        seen == ["TREE1", "TREE1"]
        dan == 0
    }
})

feature("who became a guest adds to an album of their own what others see with the permission of a guest", {
    when() {
        ids.CAROLS = ask("CAROL", "create#MediaCollection", {collectionName: "Garden"}).mediaCollectionId
        system(() => {
            const [row] = rows("mantle.party.HouseholdMember", {partyId: id("CAROL"), organizationPartyId: HOME})
            row.setAll({thruDate: new Date(Date.now() - 1000)}).update()
            const {organizationPartyId, partyId} = row
            make("mantle.party.HouseholdMember", {
                householdMemberId: id("CAROL_GUEST"),
                organizationPartyId,
                partyId,
                memberKindEnumId: "HmkGuest",
                fromDate: 0
            })
        })
        const alone = add("CAROL", "CAROLS", ["TREE"])
        system(() => share(at("CAROLS"), "BOB"))
        const out = ask("CAROL", "remove#CollectionItems", {...at("CAROLS"), entryList: alone.undoList})
        return {alone: alone.addedCount, out: out.removedCount, seen: code(add("CAROL", "CAROLS", ["TREE"]))}
    },
    then({alone, out, seen}) {
        alone == 1
        out == 1
        seen == "PERMISSION_DENIED"
    }
})

feature("a photo of somebody's own library goes to a guest by another only while its owner may share outside", {
    when() {
        const gives = (item, whom) => code(by("BOB", HOME, A + "share#Media", {mediaItemId: id(item), ...whom}))
        const dan = {userId: id("DAN")}
        const found = () => by("DAN", HOME, "MediaItemServices.get#MediaTimeline").itemCount
        system(() => share(libraryOf("CAROLS"), "BOB", "Contribute"))
        const refused = [gives("TREE", dan), gives("TREE", {withHousehold: true}), gives("SHORE", dan)]
        const {personList, withHousehold} = by("BOB", HOME, A + "get#MediaShareChoices", {mediaItemId: id("TREE")})
        const words = personList.find(person => person.userId === id("DAN")).keptText
        // a share that is there is asked as it is read
        system(() => share({mediaItemId: id("TREE")}, "DAN"))
        const before = [sees("DAN", "TREE"), found()]
        system(() => allow("CAROL", OTHER, "MEDIA_SHARE_OUTSIDE"))
        const after = [sees("DAN", "TREE"), found()]
        return {refused, withHousehold, words, before, after, given: gives("TREE", dan)}
    },
    then({refused, withHousehold, words, before, after, given}) {
        // of the household's library it is Bob's to show
        refused == ["OWNER_KEEPS", "OWNER_KEEPS", null]
        withHousehold == false
        words.includes("may not share with guests")
        before[0] == 0
        after == [1, before[1] + 1]
        given == null
    }
})
