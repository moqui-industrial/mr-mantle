// Where a person is in a film or a book, and their bookmarks (service/mantle/media/MediaProgress.js, MediaBookmarks.js): two devices of one person, two people of one household, a
// share that ends and comes back, and forgetting. Bob has the libraries, which Carol sees. Run: ./moq test mr-mantle --spec MediaProgress
const prefix = "MPG"
const {HOME, id, system, people, library, source, item, libraryOf, by, M, make, share} = ec.resource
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
const told = ({isTaken, isAsked, revision, place}) => [isTaken, isAsked ?? null, revision ?? null, place?.offsetMs ?? null].join()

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
            for (const [name, of, itemTypeEnumId, editionTypeEnumId, contentType] of [
                ["FILM", "FILMS", "MitVideo", "MetOriginal", "video/mp4"],
                ["EMMA", "BOOKS", "MitBook", "MetEpub", "application/epub+zip"],
                ["SNAP", "FILMS", "MitPhoto", "MetOriginal", "image/jpeg"]
            ]) {
                item(name, of, {itemTypeEnumId})
                make(M + "MediaEdition", {mediaEditionId: id(name), mediaItemId: id(name), editionTypeEnumId, durationMs: 100000})
                make(M + "MediaFile", {
                    mediaFileId: id(name),
                    mediaEditionId: id(name),
                    mediaSourceId: id("DISK"),
                    driveId: id("DISK"),
                    path: name,
                    pathHash: ec.resource.digestText(name),
                    fileRoleEnumId: "MfrContent",
                    statusId: "MfilPresent",
                    contentType
                })
            }
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a save goes on from what its device read or wrote, and one of another device since is kept to be offered once", {
    when() {
        const first = told(post("BOB", "phone", 0, at(10000)))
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
            stays
        }
    },
    then({first, again, twice, other, repeated, late, step, asked, kept, offers, stays}) {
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

feature("who does not see a book any more is told nothing of it, and with access again their place and bookmarks are there", {
    when() {
        post("CAROL", "phone", 0, {...book, ...cfi(20), quoteText: "It was  a truth " + "x".repeat(100)})
        const mark = (clientRef, more = {}) =>
            by("CAROL", HOME, P + "save#MediaBookmark", {...book, ...cfi(30), clientRef, quoteText: "a < b", ...more})
        const [one, same] = [mark("r1"), mark("r1")].map(row => row.mediaBookmarkId)
        const {mediaBookmarkId} = mark("r2", {color: "yellow", noteText: "Two\nlines", quoteText: "y".repeat(500)})
        mark("r2", {noteText: "Better"})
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
                record: kept.filter(row => row.mediaEditionId === id("EMMA")).map(row => [row.title, !!row.quoteText].join())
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
        before.record == ["EMMA,true", "EMMA,true"]
        without.place == "RECORD_UNAVAILABLE"
        without.marks == "RECORD_UNAVAILABLE"
        without.going == "FILM"
        without.record == [",false", ",false"]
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
