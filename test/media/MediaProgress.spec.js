// Where a person is in a film or a book, and their bookmarks (service/mantle/media/MediaProgress.js, MediaBookmarks.js): two devices of one person, two people of one household, a
// share that ends and comes back, forgetting, and what was removed for good and is added again. Bob has the libraries, which Carol sees. Run: ./moq test mr-mantle --spec MediaProgress
const prefix = "MPG"
const {HOME, id, as, system, people, library, source, item, libraryOf, by, M, make, share} = ec.resource
    .script("component://mr-mantle/test/media/MediaFixture.js")
    .fixture({prefix, call, login})
const P = "MediaProgressServices."
const code = answer => /\b([A-Z]+_[A-Z_]+):/.exec(answer.error || "")?.[1] || answer.error || null
const rows = (entityName, userName) =>
    system(() =>
        Array.from(
            ec.entity
                .find(M + entityName)
                .condition({userId: id(userName)})
                .useCache(false)
                .list()
        )
    )
const film = {mediaFileId: id("FILM")}
const book = {mediaEditionId: id("EMMA")}
const cfi = n => ({locator: {cfi: `epubcfi(/6/${n}!/4/2)`, memberPath: `text/${n}.xhtml`}, fraction: n / 100})
// each post of a device is later by its own clock
let clock = 1000
const post = (who, deviceKey, baseRevision, place, more = {}) =>
    by(who, HOME, P + "save#MediaProgress", {deviceKey, baseRevision, savedAt: ++clock, ...place, ...more})
const at = offsetMs => ({...film, offsetMs})
const placeOf = (who, of = film) => by(who, HOME, P + "get#MediaProgress", of)
// revisions count from the first of the place, which is a time
let begun = 0
const told = ({isTaken, isAsked, revision, place}) =>
    [isTaken, isAsked ?? null, revision == null ? null : revision - begun + 1, place?.offsetMs ?? null].join()
// an item with an edition, whose files have their names, or its own
function thing(name, of, itemTypeEnumId, editionTypeEnumId, contentType, {files = [{}], ...edition} = {}) {
    item(name, of, {itemTypeEnumId})
    make(M + "MediaEdition", {
        mediaEditionId: id(name),
        mediaItemId: id(name),
        editionTypeEnumId,
        durationMs: 100000,
        ...edition
    })
    for (const {path = name, ...file} of files)
        make(M + "MediaFile", {
            mediaFileId: id(path),
            mediaEditionId: id(name),
            mediaSourceId: id("DISK"),
            driveId: id("DISK"),
            path,
            pathHash: ec.resource.digestText(path),
            fileRoleEnumId: "MfrContent",
            statusId: "MfilPresent",
            contentType,
            ...file
        })
}

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            people()
            for (const [name, kind] of [
                ["FILMS", "MlkVideos"],
                ["BOOKS", "MlkBooks"]
            ])
                library(name, {ownerUserId: id("BOB"), mediaKindEnumId: kind})
            for (const name of ["FILMS", "BOOKS"]) share(libraryOf(name), "CAROL")
            const drive = {driveName: "Shelf", driveKindEnumId: "RdkShared", rootLocation: "runtime://tmp/spec-media-progress"}
            make("moqui.resource.ResourceDrive", {driveId: id("DISK"), ...drive, ownerUserId: id("BOB")})
            source("DISK", "FILMS", id("DISK"), {connectedByUserId: id("BOB")})
            thing("FILM", "FILMS", "MitVideo", "MetOriginal", "video/mp4")
            thing("EMMA", "BOOKS", "MitBook", "MetEpub", "application/epub+zip")
            thing("SNAP", "FILMS", "MitPhoto", "MetOriginal", "image/jpeg")
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a save goes on from what its device read or wrote, and one of another device since is kept to be offered once", {
    when() {
        const one = post("BOB", "phone", 0, at(10000))
        begun = one.revision
        const first = told(one)
        const again = told(post("BOB", "phone", 0, at(12000)))
        // the same one twice, at once and after another device
        const sentAt = clock
        const twice = told(post("BOB", "phone", 0, at(12000), {savedAt: sentAt}))
        const read = placeOf("BOB").revision
        const other = told(post("BOB", "desk", read, at(40000), {deviceName: "Desk"}))
        const repeated = told(post("BOB", "phone", 1, at(12000), {savedAt: sentAt}))
        const late = told(post("BOB", "phone", read, at(15000), {isMoved: true, isLate: true}))
        const step = told(post("BOB", "phone", read, at(16000)))
        const asked = post("BOB", "phone", read, at(17000), {isMoved: true, deviceName: "Phone"})
        const kept = placeOf("BOB").progress.offsetMs
        const offer = () => by("BOB", HOME, P + "offer#DevicePlace", {...film, deviceKey: "desk"}).place
        const offers = [offer(), offer()].map(place => place && [place.offsetMs, place.deviceName, place.isThisDevice].join())
        const stays = told(post("BOB", "phone", asked.revision, at(17000), {isMoved: true}))
        // from another page of it, after its clock was set right
        const slow = told(post("BOB", "phone", read, at(30000), {isMoved: true, savedAt: 5}))
        return {
            first,
            again,
            twice,
            other,
            repeated,
            late,
            step,
            asked: [told(asked), asked.place.deviceName],
            kept,
            offers,
            stays,
            slow
        }
    },
    then({first, again, twice, other, repeated, late, step, asked, kept, offers, stays, slow}) {
        first == "true,,1,"
        again == "true,,2,"
        twice == "false,,2,"
        other == "true,,3,"
        repeated == "false,,,"
        late == "false,false,3,40000"
        step == "false,false,3,40000"
        asked == ["false,true,3,40000", "Desk"]
        kept == 40000
        offers == ["17000,Phone,false", null]
        stays == "true,,4,"
        slow == "false,true,4,17000"
    }
})

feature("each of a household has their own place, which nobody else is told, and an end counts once until it is begun again", {
    when() {
        post("CAROL", "phone", 0, at(50000))
        const of = who => {
            const {progress} = placeOf(who)
            return [progress.offsetMs, progress.fraction, progress.stateEnumId, progress.finishedCount].join()
        }
        const both = [of("BOB"), of("CAROL")]
        const going = who =>
            Array.from(by(who, HOME, P + "find#MediaToContinue").goingList, row => `${row.title} ${row.offsetMs}`).join()
        const before = [going("BOB"), going("CAROL"), going("SAM")]
        for (const offsetMs of [96000, 97000]) post("CAROL", "phone", 1, at(offsetMs))
        const ended = [of("CAROL"), going("CAROL")]
        by("CAROL", HOME, P + "restart#MediaProgress", {...film, deviceKey: "phone"})
        const {progress} = placeOf("CAROL")
        const refused = [
            post("SAM", "phone", 0, at(1000)),
            placeOf("SAM"),
            post("BOB", "phone", 0, {mediaFileId: id("SNAP"), offsetMs: 1}),
            post("BOB", "phone", 0, at(-1)),
            post("BOB", "phone", 0, {...book, locator: {cfi: "javascript:x"}})
        ].map(code)
        return {both, before, ended, anew: [progress.hasPlace, progress.stateEnumId, progress.finishedCount].join(), refused}
    },
    then({both, before, ended, anew, refused}) {
        both == ["17000,0.17,MpsInProgress,0", "50000,0.5,MpsInProgress,0"]
        before == ["FILM 17000", "FILM 50000", ""]
        ended == ["97000,0.97,MpsFinished,1", ""]
        anew == "false,MpsInProgress,1"
        refused == ["RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE", "PLACE_UNKNOWN", "PLACE_UNKNOWN"]
    }
})

feature("a note that was changed on another device since is not replaced, and a change of what the person saw is taken", {
    when() {
        const save = (values, was) =>
            by("CAROL", HOME, P + "save#MediaBookmark", {...values, wasList: was.map(([noteText, color]) => ({noteText, color}))})
        const {mediaBookmarkId} = save({...book, ...cfi(35), clientRef: "n1", noteText: "First", color: "yellow"}, [])
        const change = (noteText, color, ...was) => {
            const out = save({mediaBookmarkId, noteText, color}, was)
            return [out.noteText, out.color, out.isChangedElsewhere, out.isRemoved].join()
        }
        const remove = noteText =>
            by("CAROL", HOME, P + "remove#MediaBookmark", {mediaBookmarkId, wasList: [{noteText}]}).isChangedElsewhere
        const first = ["First", "yellow"]
        const seen = change("Tuesday", "yellow", first)
        const other = [change("Monday", "yellow", first), change("Monday", "yellow")]
        const same = change("Tuesday", "yellow", first)
        // only the color was changed here, and only the note there
        const both = change("First", "green", first)
        const color = change("Tuesday", "blue", ["Tuesday", "yellow"])
        // the answer to "Then" was lost
        change("Then", "green", ["Tuesday", "green"])
        const lost = change("Now", "green", ["Tuesday", "green"], ["Then", "green"])
        const kept = remove("Tuesday")
        const gone = remove("Now")
        const removed = change("Late", "green", ["Now", "green"])
        system(() => ec.entity.find(M + "MediaBookmark").condition({mediaBookmarkId}).deleteAll())
        return {seen, other, same, both, color, lost, kept, gone, removed}
    },
    then({seen, other, same, both, color, lost, kept, gone, removed}) {
        seen == "Tuesday,yellow,false,false"
        other == ["Tuesday,yellow,true,false", "Tuesday,yellow,true,false"]
        same == "Tuesday,yellow,false,false"
        both == "Tuesday,green,false,false"
        color == "Tuesday,green,true,false"
        lost == "Now,green,false,false"
        kept == true
        gone == false
        removed == "Now,green,false,true"
    }
})

feature("who does not see a book any more is told nothing of it, and with access again their place and bookmarks are there", {
    when() {
        post("CAROL", "phone", 0, {...book, ...cfi(20), quoteText: "It was  a truth " + "x".repeat(100)})
        const mark = (clientRef, more = {}) =>
            by("CAROL", HOME, P + "save#MediaBookmark", {...book, ...cfi(30), clientRef, quoteText: "a < b", ...more})
        const [one, same] = [mark("r1"), mark("r1")].map(row => row.mediaBookmarkId)
        const {mediaBookmarkId} = mark("r2", {color: "yellow", noteText: "Two\nlines", quoteText: "y".repeat(500)})
        mark("r2", {noteText: "Better", wasList: [{noteText: "Two\nlines", color: "yellow"}]})
        by("CAROL", HOME, P + "remove#MediaBookmark", {clientRef: "r1"})
        const late = mark("r1").isRemoved
        const has = () => {
            const place = placeOf("CAROL", book)
            const marks = by("CAROL", HOME, P + "find#MediaBookmarks", book)
            const {progressList, bookmarkList} = by("CAROL", HOME, P + "export#MediaRecord")
            const kept = Array.from(progressList).concat(Array.from(bookmarkList))
            return {
                place: place.progress ? [place.progress.locator.memberPath, place.progress.quoteText.length].join() : code(place),
                marks: marks.error
                    ? code(marks)
                    : Array.from(marks.bookmarkList, row => [row.noteText, row.color, row.quoteText.length].join()).join(),
                going: Array.from(by("CAROL", HOME, P + "find#MediaToContinue").goingList, row => row.title).join(),
                record: kept
                    .filter(row => row.mediaEditionId === id("EMMA"))
                    .map(row => [row.title, !!row.quoteText, !!row.locator, row.fraction != null].join())
            }
        }
        const shares = () =>
            Array.from(
                ec.entity
                    .find(M + "MediaShare")
                    .condition({mediaLibraryId: id("BOOKS"), userId: id("CAROL")})
                    .list()
            )
        const before = has()
        system(() => shares().forEach(row => row.setAll({thruDate: new Date(Date.now() - 1000)}).update()))
        const without = {...has(), saved: code(post("CAROL", "phone", 1, {...book, ...cfi(25)}))}
        system(() => share(libraryOf("BOOKS"), "CAROL"))
        const others = Array.from(by("BOB", HOME, P + "find#MediaBookmarks", book).bookmarkList).length
        return {isOne: one === same && mediaBookmarkId !== one, late, before, without, after: has(), others}
    },
    then({isOne, late, before, without, after, others}) {
        isOne == true
        late == true
        before.place == "text/20.xhtml,80"
        before.marks == "Better,yellow,5"
        before.going == "EMMA,FILM"
        before.record == ["EMMA,true,true,true", "EMMA,true,true,true"]
        without.place == "RECORD_UNAVAILABLE"
        without.marks == "RECORD_UNAVAILABLE"
        without.going == "FILM"
        without.record == [",false,false,false", ",false,false,false"]
        without.saved == "RECORD_UNAVAILABLE"
        after == before
        others == 0
    }
})

feature("who forgets what they read, heard and watched has their favorites and bookmarks still, and nobody else loses anything", {
    when() {
        by("CAROL", HOME, "MediaItemServices.set#MediaItemUser", {mediaItemIdList: [id("EMMA")], isFavorite: true})
        const counts = who => ["MediaProgress", "MediaBookmark", "MediaItemUser"].map(name => rows(name, who).length).join()
        const before = [counts("CAROL"), counts("BOB")]
        by("CAROL", HOME, P + "clear#MediaHistory")
        const cleared = [counts("CAROL"), counts("BOB")]
        // what waited on a device meanwhile does not bring it back
        const late = [post("CAROL", "tablet", 1, {...book, ...cfi(40)}, {isLate: true}).isTaken, counts("CAROL")]
        // one that was taken away is gone for good after a day
        system(() => {
            for (const row of rows("MediaBookmark", "CAROL"))
                if (row.removedDate) row.setAll({removedDate: new Date(Date.now() - 2 * 86400000)}).update()
            ec.resource.script("component://mr-mantle/service/mantle/media/MediaBookmarks.js").clean()
        })
        const cleaned = counts("CAROL")
        by("CAROL", HOME, P + "clear#MediaHistory", {withBookmarks: true})
        const audited = system(
            () =>
                Array.from(
                    ec.entity
                        .find("moqui.entity.EntityAuditLog")
                        .condition(
                            "changedEntityName",
                            "in",
                            ["MediaProgress", "MediaProgressDevice", "MediaBookmark"].map(name => M + name)
                        )
                        .list()
                ).length
        )
        return {before, cleared, late, cleaned, all: counts("CAROL"), audited}
    },
    then({before, cleared, late, cleaned, all, audited}) {
        before == ["2,2,1", "1,0,0"]
        cleared == ["0,2,1", "1,0,0"]
        late == [false, "0,2,1"]
        cleaned == "0,1,1"
        all == "0,0,1"
        audited == 0
    }
})

feature(
    "what waited on a device while the person forgot their places brings none back, and two first saves at once make one place",
    {
        when() {
            const forget = () => by("CAROL", HOME, P + "forget#MediaProgress", film)
            const late = (base, offsetMs) =>
                post("CAROL", "tablet", base, at(offsetMs), {isLate: true, savedAt: Date.now() + 86400000}).isTaken
            const offsetOf = () => placeOf("CAROL").progress?.offsetMs ?? null
            // a page of before, with no place there, and one with a place that is forgotten
            const none = placeOf("CAROL").revision
            const old = post("CAROL", "phone", none, at(5000)).revision
            forget()
            const first = [late(none, 9000), offsetOf()]
            post("CAROL", "phone", placeOf("CAROL").revision, at(7000))
            const second = [late(old, 9000), late(none, 9000), offsetOf(), rows("MediaProgressDevice", "CAROL").length]
            forget()
            const after = [late(placeOf("CAROL").revision, 9000), offsetOf()]
            forget()
            const once = as("CAROL", HOME, () =>
                ["phone", "desk"]
                    .map(deviceKey => {
                        const values = {...at(8000), deviceKey, savedAt: 1, baseRevision: 0}
                        return ec.service
                            .async()
                            .name("mantle.media." + P + "save#MediaProgress")
                            .parameters(values)
                            .callFuture()
                    })
                    .map(future => future.get().isTaken)
            )
            // the database would say whose and of what
            const {put} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaKeptPlaces.js")
            let error = ""
            try {
                const keys = {userId: id("CAROL"), mediaEditionId: id("FILM")}
                system(() => ec.transaction.runRequireNew(null, "Twice", () => put("create", M + "MediaProgress", keys)))
            } catch (thrown) {
                error = String(thrown.message)
            }
            ec.message.clearErrors()
            return {first, second, after, once: Array.from(once).sort(), said: [!!error, error.includes(prefix + "_")]}
        },
        then({first, second, after, once, said}) {
            first == [false, null]
            second == [false, false, 7000, 0]
            after == [true, 9000]
            once == [false, true]
            said == [true, false]
        }
    }
)

feature(
    "what was removed for good and is added again has the place of each person at their next opening, until they forget it or a year is over",
    {
        when() {
            const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
            const parts = (first, second) => ({
                files: [first, second].map((path, n) => ({path, partNum: n + 1, quickTag: "part" + n}))
            })
            const add = (film, novel, spoken, again) =>
                system(() => {
                    thing(film, "FILMS", "MitVideo", "MetOriginal", "video/mp4", {files: [{quickTag: "film"}]})
                    const identifier = again ? "9780141439587" : "urn:isbn:978-0-14-143958-7"
                    thing(novel, "BOOKS", "MitBook", "MetEpub", "application/epub+zip", {identifier})
                    thing(spoken, "BOOKS", "MitBook", "MetAudiobook", "audio/mpeg", parts(spoken + "1", spoken + "2"))
                })
            // each file by itself, as the trash does
            const remove = (...names) =>
                system(() => {
                    for (const name of names)
                        catalog.dropFiles(
                            ec.entity
                                .find(M + "MediaFile")
                                .condition({mediaFileId: id(name)})
                                .list()
                        )
                })
            const edition = name => ({mediaEditionId: id(name)})
            const opened = (who, name) => {
                const out = by(who, HOME, P + "open#MediaProgress", edition(name))
                const {progress} = out
                return progress ? [progress.offsetMs ?? progress.locator?.cfi, progress.mediaFileId].join() : code(out)
            }
            const kept = who => rows("MediaProgressKept", who)
            add("OLD", "NOVEL", "SPOKEN")
            post("BOB", "phone", 0, {mediaFileId: id("OLD"), offsetMs: 30000})
            post("CAROL", "phone", 0, {mediaFileId: id("OLD"), offsetMs: 60000})
            post("BOB", "phone", 0, {mediaFileId: id("SPOKEN2"), offsetMs: 5000})
            const cfi = "epubcfi(/6/20[storm]!/4/2)"
            for (const who of ["BOB", "CAROL"])
                post(who, "phone", 0, {...edition("NOVEL"), locator: {cfi, memberPath: "storm.xhtml"}, quoteText: "A storm"})
            remove("OLD", "NOVEL", "SPOKEN2", "SPOKEN1")
            const counts = [kept("BOB").length, kept("CAROL").length]
            const said = /storm|OLD|NOVEL|SPOKEN|97801/.test(JSON.stringify(kept("BOB").map(row => row.getMap())))
            const listed = Array.from(by("CAROL", HOME, P + "export#MediaRecord").keptList).length
            add("NEW", "NOVEL2", "SPOKEN3", true)
            const untold = placeOf("BOB", edition("NEW")).progress
            by("CAROL", HOME, P + "clear#MediaHistory")
            const places = {
                bob: ["NEW", "NOVEL2", "SPOKEN3"].map(name => opened("BOB", name)),
                carol: ["NEW", "NOVEL2"].map(name => opened("CAROL", name)),
                sam: opened("SAM", "NEW"),
                left: kept("BOB").length
            }
            // removed once more, forgotten in the next one before it was opened, and a year later
            remove("NEW", "NOVEL2")
            add("LAST", "NOVEL3", "SPOKEN5", true)
            by("BOB", HOME, P + "forget#MediaProgress", edition("LAST"))
            const forgotten = [opened("BOB", "LAST"), kept("BOB").length]
            system(() => {
                for (const row of kept("BOB")) row.setAll({keptDate: new Date(Date.now() - 366 * 86400000)}).update()
                ec.resource.script("component://mr-mantle/service/mantle/media/MediaKeptPlaces.js").clean()
            })
            return {counts, said, listed, untold, places, forgotten, over: opened("BOB", "NOVEL3")}
        },
        then({counts, said, listed, untold, places, forgotten, over}) {
            counts == [3, 2]
            said == false
            listed == 2
            untold == null
            places.bob == ["30000," + id("NEW"), "epubcfi(/6/20!/4/2),", "5000," + id("SPOKEN32")]
            places.carol == [null, null]
            places.sam == "RECORD_UNAVAILABLE"
            places.left == 0
            forgotten == [null, 1]
            over == null
        }
    }
)
