// The timeline of the photos that a person sees, with their favorites and what they correct (service/mantle/media/MediaTimeline.js, MediaEditing.js). FAMILY is the
// household's, managed by Bob, with Carol who adds to it and Sam who sees it; BOBS is Bob's own, of which Dan has one photo and an album with another.
// Run: ./moq test mr-mantle --spec MediaTimeline
const prefix = "MPTL"
const {HOME, OTHER, GROUP, id, as, system, make, people, library, share, item, source, file, libraryOf, itemOf, collectionOf, by, M} =
    ec.resource.script("component://mr-mantle/test/media/MediaFixture.js").fixture({prefix, call, login})
const {one} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const I = "MediaItemServices."
const short = value => value.substring(prefix.length + 1)
const code = answer => /\b([A-Z]+_[A-Z_]+):/.exec(answer.error || "")?.[1] || answer.error || null
const months = (who, filter = {}, home = HOME) =>
    Array.from(by(who, home, I + "get#MediaTimeline", filter).groupList, row => row.groupId + " " + row.itemCount).join()
const month = (who, groupId, filter = {}) =>
    Array.from(by(who, HOME, I + "get#MediaTimelineItems", {groupId, ...filter}).itemList, row => short(row.mediaItemId)).join()
const versions = who =>
    Object.fromEntries(Array.from(by(who, HOME, I + "get#MediaTimeline").groupList, row => [row.groupId, row.version]))
const get = (who, name) => by(who, HOME, I + "get#MediaItem", itemOf(name))
const update = (who, names, values) =>
    by(who, HOME, I + "update#MediaItem", {mediaItemIdList: names.map(name => id(name)), ...values})

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            people()
            library("BOBS", {ownerUserId: id("BOB")})
            library("FAMILY", {organizationPartyId: HOME})
            library("FILMS", {ownerUserId: id("BOB"), mediaKindEnumId: "MlkVideos"})
            share(libraryOf("FAMILY"), "BOB", "Manage")
            share(libraryOf("FAMILY"), "CAROL", "Contribute")
            share(libraryOf("FAMILY"), GROUP)
            const {driveId} = make("moqui.resource.ResourceDrive", {
                driveId: id("DRIVE"),
                driveName: "Photos",
                driveKindEnumId: "RdkShared",
                rootLocation: "dbresource://spec/" + prefix
            })
            for (const name of ["BOBS", "FAMILY"]) source(name, name, driveId, {canWrite: "Y"})
            const photo = (name, of, takenDay, time, values = {}) => {
                const takenLocal = time ? takenDay + "T" + time : null
                item(name, of, {mediaSourceId: id(of), takenDay, takenLocal, addedByUserId: id("BOB"), ...values})
                file(name, of, driveId, `${of}/${name}.jpg`, {contentTag: "tag-" + name})
            }
            photo("LAKE", "FAMILY", "2026-07-04", "18:30:05")
            photo("SHORE", "FAMILY", "2026-07-04", "18:30:05")
            photo("DAWN", "FAMILY", "2026-07-04", "05:10:00", {addedByUserId: id("CAROL")})
            photo("SCAN", "FAMILY", "2026-07-04", null)
            photo("BOAT", "FAMILY", "2026-07-01", "09:00:00", {itemTypeEnumId: "MitVideo"})
            photo("SNOW", "BOBS", "2025-12-31", "23:59:00")
            photo("ICE", "BOBS", "2025-12-30", "10:00:00")
            photo("PAPER", "BOBS", null, null)
            photo("GONE", "FAMILY", "2026-07-02", "09:00:00", {removedDate: 1})
            item("FILM", "FILMS", {itemTypeEnumId: "MitVideo", takenDay: "2026-07-03"})
            const collection = {mediaCollectionId: id("TRIP"), collectionTypeEnumId: "MctAlbum", collectionName: "Trip"}
            make(M + "MediaCollection", {...collection, ownerUserId: id("BOB"), organizationPartyId: HOME})
            make(M + "MediaCollectionItem", {
                ...collectionOf("TRIP"),
                itemSeqId: "01",
                ...itemOf("SNOW"),
                addedByUserId: id("BOB")
            })
            share(collectionOf("TRIP"), "DAN")
            share(itemOf("LAKE"), "DAN")
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a person has the months of what they see, each in one order, and no other's", {
    when() {
        const page = from =>
            Array.from(by("BOB", HOME, I + "get#MediaTimelineItems", {groupId: "2026-07", from, count: 2}).itemList, row =>
                short(row.mediaItemId)
            ).join()
        const placeOf = name => {
            const {groupId, itemIndex} = by("BOB", HOME, I + "get#MediaTimelinePlace", itemOf(name))
            return groupId + " " + itemIndex
        }
        return {
            months: ["BOB", "SAM", "DAN"].map(who => months(who)).concat(months("ERIN", {}, OTHER)),
            july: month("BOB", "2026-07"),
            pages: [page(0), page(2), page(4)],
            undated: month("BOB", "none"),
            places: ["LAKE", "SHORE", "SCAN", "BOAT", "PAPER"].map(placeOf),
            narrowed: [
                months("BOB", {kind: "video"}),
                months("BOB", {year: "2025"}),
                months("BOB", libraryOf("BOBS")),
                month("BOB", "2026-07", {addedByUserId: id("CAROL")}),
                // a library that is not theirs
                months("SAM", libraryOf("BOBS"))
            ]
        }
    },
    then({months: all, july, pages, undated, places, narrowed}) {
        all == ["2026-07 5,2025-12 2,none 1", "2026-07 5", "2026-07 1,2025-12 1", ""]
        july == "LAKE,SHORE,DAWN,SCAN,BOAT"
        pages == ["LAKE,SHORE", "DAWN,SCAN", "BOAT"]
        undated == "PAPER"
        places == ["2026-07 0", "2026-07 1", "2026-07 3", "2026-07 4", "none 0"]
        narrowed == ["2026-07 1", "2025-12 2", "2025-12 2,none 1", "DAWN", ""]
    }
})

feature("a favorite is its person's own, and of what they see", {
    when() {
        const before = versions("SAM")
        const mark = (who, names, isFavorite) =>
            by(who, HOME, I + "set#MediaItemUser", {mediaItemIdList: names.map(name => id(name)), isFavorite})
        const changed = Array.from(mark("SAM", ["LAKE", "DAWN"], true).changedIdList, short)
        const again = Array.from(mark("SAM", ["LAKE"], true).changedIdList)
        return {
            changed,
            again,
            own: months("SAM", {isFavorite: true}),
            others: months("BOB", {isFavorite: true}),
            isSame: before["2026-07"] === versions("SAM")["2026-07"],
            refused: code(mark("SAM", ["LAKE", "SNOW"], true))
        }
    },
    then({changed, again, own, others, isSame, refused}) {
        changed.sort() == ["DAWN", "LAKE"]
        again == []
        own == "2026-07 2"
        others == ""
        isSame == true
        refused == "RECORD_UNAVAILABLE"
    }
})

feature("an agent that works for somebody is not told which photos, videos and music are their favorites", {
    when() {
        system(() => {
            library("SONGS", {ownerUserId: id("BOB"), mediaKindEnumId: "MlkMusic"})
            item("SONG", "SONGS", {itemTypeEnumId: "MitTrack"})
        })
        by("BOB", HOME, I + "set#MediaItemUser", {mediaItemIdList: ["SNOW", "FILM", "SONG"].map(name => id(name)), isFavorite: true})
        const ask = (service, parameters) => call(M + service, parameters)
        const lists = isFavorite => [
            ask(I + "get#MediaTimelineItems", {groupId: "2025-12", isFavorite}).itemList,
            ask("MediaVideoServices.find#Videos", {isFavorite}).videoList,
            ask("MediaMusicServices.find#MusicTracks", {isFavorite}).trackList
        ]
        const said = () => ({
            // how many are listed as favorites, by the filter and by what each says of itself
            asked: lists(true).map(rows => Array.from(rows).length).join(),
            marked: lists(false).map(rows => Array.from(rows).filter(row => row.isFavorite).length).join(),
            months: ask(I + "get#MediaTimeline", {isFavorite: true}).itemCount,
            first: Array.from(ask(I + "get#MediaHighlights", {}).favoriteList).length
        })
        return as("BOB", HOME, () => ({own: said(), agent: withWithheld({tools: ["spec"]}, said)}))
    },
    then({own, agent}) {
        own == {asked: "1,1,1", marked: "1,1,1", months: 1, first: 1}
        agent == {asked: "0,0,0", marked: "0,0,0", months: 0, first: 0}
    }
})

feature("one photo says to each what they may know and do", {
    when() {
        const said = (who, name) => {
            const {item: its, mayDownload, mayShare, fileList, collectionList, error} = get(who, name)
            if (error) return code({error})
            return [
                its.mayChange,
                !!its.originalFile,
                mayDownload,
                mayShare,
                Array.from(fileList, row => row.fileName || "-").join(),
                Array.from(collectionList, row => row.collectionName).join(),
                its.libraryName || "-"
            ].join(" ")
        }
        return {
            lake: ["BOB", "CAROL", "SAM", "DAN"].map(who => said(who, "LAKE")),
            snow: ["DAN", "SAM"].map(who => said(who, "SNOW")),
            gone: said("BOB", "GONE")
        }
    },
    then({lake, snow, gone}) {
        lake ==
            [
                "true true true true LAKE.jpg  FAMILY",
                "false true true true LAKE.jpg  FAMILY",
                "false false false false -  FAMILY",
                "false false false false -  -"
            ]
        snow == ["false false false false - Trip -", "RECORD_UNAVAILABLE"]
        gone == "RECORD_UNAVAILABLE"
    }
})

feature("who manages the library or added a photo corrects it, and may take the day back", {
    when() {
        const before = versions("BOB")
        const refused = [update("SAM", ["LAKE"], {title: "Sea"}), update("CAROL", ["LAKE"], {title: "Sea"})].map(code)
        const own = update("CAROL", ["DAWN"], {title: "Dawn", description: "At the lake"}).changedCount
        // the clock of the camera was an hour behind: one goes into the next month, and one with a day alone stays
        const shift = update("BOB", ["SNOW", "ICE"], {shiftMinutes: 60})
        const after = [months("BOB"), month("BOB", "2026-01")]
        const back = by("BOB", HOME, I + "update#MediaItem", {backList: shift.undoList}).changedCount
        const held = Array.from(get("BOB", "SNOW").item.heldFieldList)
        update("BOB", ["LAKE", "SCAN"], {takenDay: "2026-07-05"})
        const {takenLocal, takenSourceEnumId} = get("BOB", "LAKE").item
        const july = month("BOB", "2026-07")
        const now = versions("BOB")
        return {
            refused,
            own,
            shifted: shift.changedCount,
            after,
            back,
            again: months("BOB"),
            held,
            takenLocal,
            takenSourceEnumId,
            july,
            isOther: before["2026-07"] !== now["2026-07"],
            isSame: before.none === now.none,
            wrong: [{takenDay: "2026-02-30"}, {takenDay: "2026-07-04", takenTime: "25:00"}].map(values =>
                code(update("BOB", ["LAKE"], values))
            )
        }
    },
    then({refused, own, shifted, after, back, again, held, takenLocal, takenSourceEnumId, july, isOther, isSame, wrong}) {
        refused == ["PERMISSION_DENIED", "PERMISSION_DENIED"]
        own == 1
        shifted == 2
        after == ["2026-07 5,2026-01 1,2025-12 1,none 1", "SNOW"]
        back == 2
        again == "2026-07 5,2025-12 2,none 1"
        held == []
        takenLocal == "2026-07-05T18:30:05"
        takenSourceEnumId == "MtsPerson"
        july == "LAKE,SCAN,SHORE,DAWN,BOAT"
        isOther == true
        isSame == true
        wrong == ["DAY_UNKNOWN", "TIME_UNKNOWN"]
    }
})

feature("who added a photo is told to who has its library alone, and a year is one that has something", {
    when() {
        const choices = who => by(who, HOME, I + "get#MediaTimelineChoices")
        update("BOB", ["ICE"], {takenDay: "2019-02-03"})
        return {
            names: ["SAM", "DAN"].map(who => Array.from(choices(who).addedByList, row => short(row.userId)).sort()),
            byBob: ["SAM", "DAN"].map(who => months(who, {addedByUserId: id("BOB")})),
            // nor is it told in which library a photo is
            inFamily: ["SAM", "DAN"].map(who => months(who, libraryOf("FAMILY")) !== ""),
            years: Array.from(choices("BOB").yearList)
        }
    },
    then({names, byBob, inFamily, years}) {
        inFamily == [true, false]
        names == [["BOB", "CAROL"], []]
        byBob == ["2026-07 4", ""]
        years == ["2026", "2025", "2019"]
    }
})

feature("the day of a camera whose clock was ahead is corrected and taken back, and none goes to a day that there is not", {
    when() {
        const [takenDay, minutes] = ["2091-03-01", -65 * 365 * 1440]
        system(() => {
            const taken = {takenDay, takenLocal: takenDay + "T10:00:00", takenSourceEnumId: "MtsCamera"}
            item("AHEAD", "BOBS", {mediaSourceId: id("BOBS"), addedByUserId: id("BOB"), ...taken})
        })
        const day = () => get("BOB", "AHEAD").item.takenDay
        const further = code(update("BOB", ["AHEAD"], {shiftMinutes: 1440}))
        const {undoList} = update("BOB", ["AHEAD"], {shiftMinutes: minutes})
        const corrected = day()
        const {changedCount} = by("BOB", HOME, I + "update#MediaItem", {backList: undoList})
        return {further, corrected, changedCount, again: day()}
    },
    then({further, corrected, changedCount, again}) {
        further == "DAY_UNKNOWN"
        corrected == "2026-03-17"
        changedCount == 1
        again == "2091-03-01"
    }
})

feature("an undo leaves what somebody corrected since, and says how many", {
    when() {
        const undo = (service, backList) => by("BOB", HOME, I + service, {backList})
        const titleOf = name => get("BOB", name).item.title
        const dayOf = name => get("BOB", name).item.takenDay
        const days = update("BOB", ["LAKE", "SHORE"], {takenDay: "2026-07-06"})
        update("BOB", ["LAKE"], {takenDay: "2026-07-07"})
        const daysBack = undo("update#MediaItem", days.undoList)
        const words = update("CAROL", ["DAWN"], {title: "First light"})
        update("BOB", ["DAWN"], {title: "Morning"})
        const wordsBack = by("CAROL", HOME, I + "update#MediaItem", {backList: words.undoList})
        const removed = by("BOB", HOME, I + "remove#MediaItem", {mediaItemIdList: [id("SHORE"), id("SCAN")]})
        by("BOB", HOME, I + "restore#MediaItem", {mediaItemIdList: [id("SCAN")]})
        const removedBack = undo("restore#MediaItem", removed.undoList)
        return {
            days: [daysBack.changedCount, daysBack.leftCount, dayOf("LAKE"), dayOf("SHORE")],
            words: [wordsBack.changedCount, wordsBack.leftCount, titleOf("DAWN")],
            removed: [removed.undoList.length, removedBack.leftCount]
        }
    },
    then({days, words, removed}) {
        days == [1, 1, "2026-07-07", "2026-07-04"]
        words == [0, 1, "Morning"]
        removed == [2, 1]
    }
})

feature("a page that shows another content than there is takes nothing away", {
    when() {
        const shown = Array.from(by("BOB", HOME, I + "get#MediaItemList", {mediaItemIdList: [id("BOAT")]}).itemList)[0].shownList
        const remove = () => by("BOB", HOME, I + "remove#MediaItem", {mediaItemIdList: [id("BOAT")], shownList: shown})
        system(() =>
            one(M + "MediaFile", {mediaFileId: shown[0].mediaFileId})
                .setAll({contentTag: "tag-other"})
                .update()
        )
        const stale = code(remove())
        const isThere = !get("BOB", "BOAT").error
        system(() =>
            one(M + "MediaFile", {mediaFileId: shown[0].mediaFileId})
                .setAll({contentTag: "tag-BOAT"})
                .update()
        )
        return {
            stale,
            isThere,
            removedCount: remove().removedCount,
            toSam: by("SAM", HOME, I + "get#MediaItemList", {mediaItemIdList: [id("LAKE")]}).itemList[0].shownList.length
        }
    },
    then({stale, isThere, removedCount, toSam}) {
        stale == "FILE_CHANGED"
        isThere == true
        removedCount == 1
        toSam == 0
    }
})
