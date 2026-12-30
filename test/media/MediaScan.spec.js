// The scan of a folder of the server against the catalog (service/mantle/media/MediaScan.js, MediaMoves.js, MediaGrouping.js, MediaDetails.js; mr-home
// plan/design-media.md §4): what is new, changed, moved, copied and gone, and what is not marked when the storage may be away. Bob has a library of photos of
// his own on a disk-root in the runtime. Run: ./moq test mr-mantle --spec MediaScan
const prefix = "MSN"
const {id, system, people, library, share, source, by, M} = ec.resource
    .script("component://mr-mantle/test/media/MediaFixture.js")
    .fixture({prefix, call, login})
const DISK = "runtime://tmp/spec-media-scan"
const DISK_ROOT = "disk://specmedia/"
const S = "MediaLibraryServices."
// a png of two pixels whose EXIF says when it was taken
const PHOTO =
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAvmVYSWZJSSoACAAAAAMAEgEDAAEAAAAGAAAAaYcEAAEAAAAyAAAA" +
    "JYgEAAEAAABYAAAAAAAAAAEAA5ACABQAAABEAAAAAAAAADIwMjY6MDc6MDQgMTg6MzA6MDUABAABAAIAAgAAAE4AAAACAAUAAwAA" +
    "AI4AAAADAAIAAgAAAFcAAAAEAAUAAwAAAKYAAAAAAAAADAAAAAEAAAAeAAAAAQAAAAAAAAABAAAALQAAAAEAAAAPAAAAAQAAAAAA" +
    "AAABAAAAvyrubAAAAA1JREFUeJxjOCEHBCcAByMCCeRYiDkAAAAASUVORK5CYII="
const TIME = "2026:07:04 18:30:05"
const EXIF_TIME = 109
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const moves = ec.resource.script("component://mr-mantle/service/mantle/media/MediaMoves.js")
const rows = (entityName, conditions) =>
    Array.from(
        ec.entity
            .find(M + entityName)
            .condition(conditions)
            .orderByKey()
            .list()
    )
const write = (path, text) => ec.resource.getLocationReference(DISK + "/" + path).putText(text)
const change = work => {
    const {failures} = work(ec.resource.makeChangeSet(DISK)).commit(null)
    if (failures.length) throw new Error(failures[0].error)
}
const scan = (name = "BOB") => by(name, null, S + "scan#MediaSource", {mediaSourceId: id("DISK")})
const counts = out => [out.seenCount, out.newCount, out.changedCount, out.movedCount, out.missingCount, out.unclearCount].join()
const files = () => system(() => rows("MediaFile", {mediaSourceId: id("DISK")}))
// the file whose place it is
const fileAt = path => files().find(row => row.path === path && row.pathHash === ec.resource.digestText(path)) || null
const itemOf = path =>
    system(() => {
        const [edition] = rows("MediaEdition", {mediaEditionId: fileAt(path)?.mediaEditionId || "none"})
        return edition ? rows("MediaItem", {mediaItemId: edition.mediaItemId})[0] : null
    })
const statusOf = path => fileAt(path)?.statusId || null
const {calendarDateText} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {toMillis} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const dayOf = item => calendarDateText(item.takenDay)
const sourceRow = () => system(() => rows("MediaSource", {mediaSourceId: id("DISK")})[0])

spec({
    stepwise: true,
    setupSpec() {
        setConf("resource-facade/disk-root[specmedia]@path", ec.factory.getRuntimePath() + "/tmp/spec-media-scan")
        for (const [path, text] of [
            ["trips/IMG_20260704_183005.jpg", "the lake"],
            ["trips/IMG_20260704_183005.mov", "the lake moves"],
            ["trips/IMG_2.jpg", "the hill"],
            ["trips/IMG_2.dng", "the hill as the camera saw it"],
            ["trips/notes.txt", "not a photo"],
            ["trips/.hidden.jpg", "not to see"],
            ["old/IMG_3.jpg", "the barn"],
            ["drafts/IMG_4.jpg", "left out"]
        ])
            write(path, text)
        system(() => {
            people()
            const drive = {driveId: id("DRIVE"), driveName: "Video disk", driveKindEnumId: "RdkShared"}
            call("create#moqui.resource.ResourceDrive", {...drive, rootLocation: "disk://specmedia", ownerUserId: id("BOB")})
            library("PHOTOS", {ownerUserId: id("BOB")})
            source("DISK", "PHOTOS", id("DRIVE"), {connectedByUserId: id("BOB"), excludePatterns: "drafts", scanEveryMinutes: 60})
        })
    },
    cleanup() {
        ec.message.clearErrors()
    },
    cleanupSpec() {
        ec.resource.makeChangeSet("runtime://tmp").delete("spec-media-scan").commit(null)
    }
})

feature("what names say: kinds, the day, songs, books and what is left out", {
    expect() {
        names.kindIn("MlkPhotos", "a/b.HEIC") == "photo"
        names.kindIn("MlkMusic", "a/b.jpg") == null
        names.kindIn("MlkMusic", "a/Cover.jpg") == "cover"
        names.dateIn("x/IMG_20260704_183005.jpg").takenLocal == "2026-07-04T18:30:05"
        names.dateIn("x/IMG-20260704-WA0001.jpg").takenDay == "2026-07-04"
        names.dateIn("x/IMG_20261304_183005.jpg") == null
        names.subtitleOf("Film.en.srt").languageTag == "en"
        names.filmOf("Heat (1995).mkv").releaseYear == 1995
        names.songOf("Music/Ann/Blue/CD2/03 - Rain.flac", "Music").album == "Blue"
        names.songOf("Music/Ann/Blue/CD2/03 - Rain.flac", "Music").discNum == 2
        names.leftOutBy("*.tmp\n/raw/**/old")("a/b/x.tmp") == true
        names.leftOutBy("*.tmp\n/raw/**/old")("raw/1/2/old/a.jpg") == true
        names.leftOutBy("*.tmp\n/raw/**/old")("photos/old/a.jpg") == false
    }
})

feature("the time that a video says: with its zone, else the instant, and nothing of a camera with no clock", {
    when() {
        const details = ec.resource.script("component://mr-mantle/service/mantle/media/MediaTimes.js")
        const file = {path: "IMG_1.mov", modifiedDate: null}
        const said = (tags, path = file.path) => {
            const day = details.videoDay({...file, path}, details.tagsOf({info: {tags}}))
            return [day.takenDay, day.takenZone, day.takenDate ? toMillis(day.takenDate) : null, day.takenSourceEnumId].join()
        }
        return {
            phone: said({"com.apple.quicktime.creationdate": "2026-07-04T23:30:05+0900"}),
            named: said({creationTime: "2026-07-05T02:00:00.000000Z"}, "VID_20260704_200000.mp4"),
            none: said({creation_time: "1904-01-01T00:00:00.000000Z"}),
            ...summer()
        }
        // made on a winter evening and copied in summer: each instant by the zone, the uploader's before the library's, and as it was told once
        function summer() {
            const tags = {creationtime: "2026-01-10T04:30:00.000000Z"}
            const copied = {...file, modifiedDate: Date.UTC(2026, 6, 4, 12)}
            const known = {zone: "America/New_York"}
            const read = (row, more) => details.videoDay(row, tags, {...known, ...more}).takenLocal
            const before = {itemTypeEnumId: "MitVideo", ...details.dayOf(copied, known)}
            const told = {itemTypeEnumId: "MitVideo", ...details.videoDay(copied, tags, known)}
            return {
                library: [before.takenLocal, read(copied, {item: before})],
                uploader: read({...copied, clockZone: "Europe/Berlin"}, {item: before}),
                again: read(copied, {item: told, zone: "Asia/Tokyo"})
            }
        }
    },
    then({phone, named, none, library, uploader, again}) {
        library == ["2026-07-04T08:00:00", "2026-01-09T23:30:00"]
        uploader == "2026-01-10T05:30:00"
        again == "2026-01-09T23:30:00"
        phone == "2026-07-04,+09:00," + Date.UTC(2026, 6, 4, 14, 30, 5) + ",MtsCamera"
        named == "2026-07-04,," + Date.UTC(2026, 6, 5, 2) + ",MtsName"
        none == ",,,"
    }
})

feature("a first scan makes one item of a photo, its motion video and its raw file", {
    when() {
        const out = scan()
        const lake = itemOf("trips/IMG_20260704_183005.jpg")
        const editions = system(() => rows("MediaEdition", {mediaItemId: lake.mediaItemId}).map(row => row.editionTypeEnumId))
        const [row] = files().filter(file => file.path === "old/IMG_3.jpg")
        return {
            out,
            editions: editions.sort().join(),
            day: dayOf(lake),
            sameItem: itemOf("trips/IMG_2.dng").mediaItemId === itemOf("trips/IMG_2.jpg").mediaItemId,
            all: files().map(file => file.path),
            filled: ["quickTag", "contentTag", "fileSize", "pathHash", "folderHash", "nameHash", "modifiedDate"].every(
                name => row[name] != null
            ),
            step: row.workStepEnumId
        }
    },
    then({out, editions, day, sameItem, all, filled, step}) {
        out.error == null
        out.isDone == true
        counts(out) == "7,5,0,0,0,0"
        editions == "MetMotion,MetOriginal"
        day == "2026-07-04"
        sameItem == true
        all.length == 5
        filled == true
        step == "MwsDetails"
    }
})

feature("a scan with nothing changed writes nothing of the files, and who sees a library alone starts none", {
    when() {
        const before = files()
            .map(row => String(row.lastUpdatedStamp))
            .join()
        const out = scan()
        const run = ec.resource.script("component://mr-mantle/service/mantle/record/BackgroundRuns.js").kinds.MediaScan
        return {
            told: run.told(out),
            out,
            isSame:
                before ===
                files()
                    .map(row => String(row.lastUpdatedStamp))
                    .join(),
            refused: scan("CAROL").error
        }
    },
    then({told, out, isSame, refused}) {
        told.message.filter(Boolean) == ["0 new, 0 changed, 0 moved, 0 missing"]
        told.problems == false
        counts(out) == "7,0,0,0,0,0"
        isSame == true
        refused.includes("RECORD_UNAVAILABLE") == true
    }
})

feature("a file that moved keeps its item, a copy is a new one, a changed one is read again, and one that is gone is missing", {
    when() {
        const before = {barn: itemOf("old/IMG_3.jpg").mediaItemId, hill: itemOf("trips/IMG_2.jpg").mediaItemId}
        change(set => set.move("old/IMG_3.jpg", "barns/red.jpg"))
        write("copies/IMG_2.jpg", "the hill")
        write("trips/IMG_20260704_183005.jpg", "the lake again")
        change(set => set.delete("trips/IMG_2.dng"))
        const out = scan()
        const changed = fileAt("trips/IMG_20260704_183005.jpg")
        return {
            out,
            moved: itemOf("barns/red.jpg")?.mediaItemId === before.barn,
            old: statusOf("old/IMG_3.jpg"),
            copy: [itemOf("trips/IMG_2.jpg"), itemOf("copies/IMG_2.jpg")].map(item => item.mediaItemId === before.hill),
            raw: statusOf("trips/IMG_2.dng"),
            // the photo is there still
            hillMissing: itemOf("trips/IMG_2.jpg").missingDate,
            step: changed.workStepEnumId
        }
    },
    then({out, moved, old, copy, raw, hillMissing, step}) {
        counts(out) == "7,1,1,1,1,0"
        moved == true
        old == null
        copy == [true, false]
        raw == "MfilMissing"
        hillMissing == null
        step == "MwsDetails"
    }
})

feature(
    "files that were renamed in a row or in a circle keep each its item, and who was shown one photo sees no other at its old place",
    {
        when() {
            const paths = ["row/1.jpg", "row/2.jpg", "row/3.jpg", "row/a.jpg", "row/b.jpg"]
            for (const path of paths) write(path, "photo " + path)
            scan()
            const known = paths.map(path => itemOf(path).mediaItemId)
            system(() => share({mediaItemId: known[1]}, "CAROL", "View", {mayDownload: "Y", showLocation: "Y"}))
            const opens = path => {
                const out = by("CAROL", null, "MediaAccessServices.get#PathAccess", {driveId: id("DRIVE"), path: path})
                return out.level ?? out.error
            }
            const before = opens("row/2.jpg")
            change(set => set.move("row/3.jpg", "row/4.jpg").move("row/a.jpg", "row/c.jpg"))
            change(set => set.move("row/2.jpg", "row/3.jpg").move("row/b.jpg", "row/a.jpg"))
            change(set => set.move("row/1.jpg", "row/2.jpg").move("row/c.jpg", "row/b.jpg"))
            const changed = opens("row/2.jpg")
            // what a scan had written that was cut off
            const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
            const found = path => ({...catalog.fileAt(DISK_ROOT + path), path})
            system(() => catalog.takeFiles(catalog.placeOf(sourceRow()), ["row/2.jpg", "row/3.jpg", "row/a.jpg"].map(found)))
            const half = ["row/2.jpg", "row/3.jpg"].map(opens)
            const out = scan()
            const now = ["row/2.jpg", "row/3.jpg", "row/4.jpg", "row/b.jpg", "row/a.jpg"].map(path => itemOf(path)?.mediaItemId)
            write("row/4.jpg", "photo row/4.jpg, cropped")
            const next = scan()
            return {
                opened: [before, changed, ...half, ...["row/2.jpg", "row/3.jpg"].map(opens)],
                moved: [out.movedCount, out.missingCount, out.unclearCount].join(),
                isSame: now.join() === known.join(),
                edited: [next.newCount, next.changedCount, itemOf("row/4.jpg").mediaItemId === known[2]].join()
            }
        },
        then({opened, moved, isSame, edited}) {
            opened == [1, 0, 0, 0, 0, 1]
            moved == "5,0,0"
            isSame == true
            edited == "0,1,true"
        }
    }
)

feature("a file that only its name or its times say is another keeps its share, and nothing of it is read again", {
    when() {
        const opens = path => by("CAROL", null, "MediaAccessServices.get#PathAccess", {driveId: id("DRIVE"), path}).level
        const rename = (from, to) => change(set => set.move(`row/${from}.jpg`, `row/${to}.jpg`))
        // as Files tells of what it did
        const told = (from, to) =>
            system(() =>
                call("mantle.media.MediaWorkServices.follow#DriveChange", {
                    driveId: id("DRIVE"),
                    change: {kind: "move", fromPath: `row/${from}.jpg`, toPath: `row/${to}.jpg`}
                })
            )
        rename("3", "5")
        told("3", "5")
        const renamed = opens("row/5.jpg")
        const work = () => [fileAt("row/5.jpg").workStepEnumId, itemOf("row/5.jpg").placeholder].join()
        system(() => itemOf("row/5.jpg").setAll({placeholder: "#112233"}).update())
        const before = work()
        // the disk has other times for it than the catalog
        rename("5", "x")
        rename("x", "5")
        const out = scan()
        const again = [opens("row/5.jpg"), out.changedCount, work() === before].join()
        // another one that had its name since the last look is not taken for it
        rename("5", "x")
        rename("2", "5")
        rename("5", "6")
        told("5", "6")
        const other = opens("row/6.jpg")
        rename("6", "2")
        rename("x", "5")
        scan()
        return {renamed, again, other, back: opens("row/5.jpg")}
    },
    then({renamed, again, other, back}) {
        renamed == 1
        again == "1,0,true"
        other == 0
        back == 1
    }
})

feature("a short video is the motion of the photo of its name once its length is known, and not when somebody marked it", {
    when() {
        for (const name of ["short", "marked", "unread"]) write(`film/${name}.mov`, "film " + name)
        write("film/gone.jpg", "a photo that goes")
        scan()
        const videos = ["short", "marked", "unread"].map(name => itemOf(`film/${name}.mov`))
        system(() => {
            for (const item of videos.slice(0, 2)) item.setAll({durationMs: 2500}).update()
            const {mediaItemId} = videos[1]
            ec.entity
                .makeValue(M + "MediaItemUser")
                .setAll({mediaItemId, userId: id("BOB"), isFavorite: "Y"})
                .create()
        })
        for (const name of ["short", "marked", "unread"]) write(`film/${name}.jpg`, "photo " + name)
        // beside a photo that is gone it is an item of its own
        change(set => set.delete("film/gone.jpg"))
        write("film/gone.dng", "another, as the camera saw it")
        scan()
        const isOne = name => itemOf(`film/${name}.mov`).mediaItemId === itemOf(`film/${name}.jpg`).mediaItemId
        const old = files().find(row => row.path === "film/gone.jpg")
        return {
            joined: ["short", "marked", "unread"].map(isOne),
            raw: [
                old.statusId,
                fileAt("film/gone.dng").mediaEditionId !== old.mediaEditionId,
                itemOf("film/gone.dng").missingDate
            ]
        }
    },
    then({joined, raw}) {
        joined == [true, false, false]
        raw == ["MfilMissing", true, null]
    }
})

feature(
    "a video that comes after its photo is one of its own until it is known to be short, and never part of a photo that is shared",
    {
        when() {
            const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
            const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
            const names = ["alone", "shown"]
            for (const name of names) write(`after/${name}.jpg`, "photo " + name)
            scan()
            system(() => share({mediaItemId: itemOf("after/shown.jpg").mediaItemId}, "CAROL"))
            for (const name of names) for (const type of ["mov", "dng"]) write(`after/${name}.${type}`, type + name)
            scan()
            const isOne = type =>
                names.map(name => itemOf(`after/${name}.${type}`).mediaItemId === itemOf(`after/${name}.jpg`).mediaItemId)
            const before = isOne("mov")
            for (const name of names)
                system(() => {
                    const row = fileAt(`after/${name}.mov`)
                    const item = itemOf(row.path)
                    item.setAll({durationMs: 2500}).update()
                    const [edition] = rows("MediaEdition", {mediaEditionId: row.mediaEditionId})
                    grouping.joinFilm(catalog.placeOf(sourceRow()), row, edition, item)
                })
            return {before, after: isOne("mov"), raw: isOne("dng")}
        },
        then({before, after, raw}) {
            before == [false, false]
            after == [true, false]
            raw == [true, false]
        }
    }
)

feature(
    "another picture in the place of a shared one waits for who manages the library, and is shown to nobody by that share meanwhile",
    {
        when() {
            const put = (name, time, more) => {
                const text = StringUtilities.base64Decode(PHOTO)
                const bytes = Uint8Array.from([...text, ...Array.from(more, character => character.charCodeAt(0))])
                Array.from(time).forEach((character, index) => (bytes[EXIF_TIME + index] = character.charCodeAt(0)))
                ec.resource.getLocationReference(`${DISK}/shown/${name}.png`).putBytes(bytes)
            }
            const all = ["edited", "kept1", "kept2", "new1", "new2", "late", "own"]
            for (const name of all) put(name, TIME, name)
            scan()
            const known = Object.fromEntries(all.map(name => [name, itemOf(`shown/${name}.png`).mediaItemId]))
            const item = name => system(() => rows("MediaItem", {mediaItemId: known[name]})[0])
            system(() => {
                for (const name of all)
                    item(name).setAll({takenLocal: "2026-07-04T18:30:05", takenSourceEnumId: "MtsCamera"}).update()
                item("late").setAll({heldFields: "takenDay"}).update()
                for (const name of all.slice(0, 6)) share({mediaItemId: known[name]}, "CAROL")
            })
            // the same second is the same photo, unless a person said when it was taken
            for (const name of ["edited", "late"]) put(name, TIME, name + ", cropped")
            for (const name of ["kept1", "kept2", "new1", "new2", "own"]) put(name, "2026:07:05 10:00:00", name + ", another")
            const out = scan()
            const sees = name => {
                const [file] = files().filter(row => row.path === `shown/${name}.png` && row.statusId === "MfilPresent")
                return by("CAROL", null, "MediaAccessServices.get#MediaAccess", {mediaFileId: file.mediaFileId}).level
            }
            const seen = all.map(sees)
            // nothing changed since, and they wait still
            const again = scan()
            const problems = () =>
                by("BOB", null, "MediaItemServices.get#MediaProblems", {mediaLibraryId: id("PHOTOS"), problemKind: "unclear"})
                    .problemList
            const list = problems()
            const shownOf = (rows, name) => rows.find(row => row.path === `shown/${name}.png`)
            const answer = (who, isSame, ...some) =>
                by(who, null, "MediaItemServices.settle#MediaFile", {shownList: some.map(name => shownOf(list, name)), isSame})
            const refused = answer("CAROL", true, "kept1").error
            // another one came in the place of kept2 since the page was shown, which stays asked
            put("kept2", "2026:07:05 10:00:00", "kept2, a third one")
            scan()
            // one whose time is read by the work on files
            system(() => {
                item("late").setAll({heldFields: null}).update()
                fileAt("shown/late.png")
                    .setAll({nextWorkDate: new Date(Date.now() - 1000)})
                    .update()
                call("mantle.media.MediaWorkServices.drain#MediaWork", {mostSeconds: 20})
            })
            const first = answer("BOB", true, "kept1", "kept2")
            const isAsked = [sees("kept2"), shownOf(problems(), "kept2").contentTag !== shownOf(list, "kept2").contentTag]
            const second = by("BOB", null, "MediaItemServices.settle#MediaFile", {
                shownList: [shownOf(problems(), "kept2")],
                isSame: true
            })
            const settled = [first, second, answer("BOB", false, "new1", "new2")].map(
                ({settledCount, changedCount}) => `${settledCount},${changedCount}`
            )
            return {
                counts: [out, again].map(({changedCount, newCount, replacedCount}) =>
                    [changedCount, newCount, replacedCount].join()
                ),
                seen,
                list: list.length,
                told: list.find(row => row.path === "shown/new1.png"),
                known: known.new1,
                refused,
                settled,
                isAsked,
                isSame: all.map(name => itemOf(`shown/${name}.png`)?.mediaItemId === known[name]),
                after: all.map(sees),
                left: [problems().length, item("new1").missingDate != null, item("kept1").missingDate]
            }
        },
        then({counts, seen, list, told, known, refused, settled, isAsked, isSame, after, left}) {
            counts == ["2,0,5", "0,0,5"]
            seen == [1, 0, 0, 0, 0, 0, 0]
            list == 5
            told.isReplaced == true
            told.message == "Another picture is in the place of new1"
            told.candidateList[0].mediaItemId == known
            refused.includes("RECORD_UNAVAILABLE") == true
            settled == ["1,1", "1,0", "2,0"]
            isAsked == [0, true]
            isSame == [true, true, true, false, false, true, true]
            after == [1, 1, 1, 0, 0, 1, 0]
            left == [0, true, null]
        }
    }
)

feature("two that moved with one content are not guessed: who manages the library says which was which", {
    when() {
        write("twins/a.jpg", "twins")
        write("twins/b.jpg", "twins")
        scan()
        const known = ["twins/a.jpg", "twins/b.jpg"].map(path => itemOf(path).mediaItemId)
        change(set => set.move("twins/a.jpg", "later/c.jpg").move("twins/b.jpg", "later/d.jpg"))
        const out = scan()
        const list = by("BOB", null, "MediaItemServices.get#MediaProblems", {
            mediaLibraryId: id("PHOTOS"),
            problemKind: "unclear"
        }).problemList
        const others = by("CAROL", null, "MediaItemServices.get#MediaProblems", {mediaLibraryId: id("PHOTOS")}).error
        const [first] = list
        const candidate = first.candidateList.find(row => row.mediaItemId === known[1])
        const settled = by("BOB", null, "MediaItemServices.settle#MediaFile", {
            mediaFileId: first.mediaFileId,
            knownMediaFileId: candidate.mediaFileId
        })
        const next = scan()
        return {
            out,
            list,
            others,
            known,
            settled,
            next,
            first: itemOf("later/c.jpg")?.mediaItemId,
            second: itemOf("later/d.jpg")?.mediaItemId
        }
    },
    then({out, list, others, known, settled, next, first, second}) {
        out.unclearCount == 2
        list.length == 2
        list[0].candidateList.length == 2
        others.includes("RECORD_UNAVAILABLE") == true
        settled.mediaItemId == known[1]
        first == known[1]
        // one of each is left then
        next.movedCount == 1
        second == known[0]
    }
})

feature("a file that cannot be read has its row and a plain reason, and is tried again after a day", {
    when() {
        const out = system(() => call("mantle.media.MediaWorkServices.drain#MediaWork", {mostSeconds: 20}))
        const file = fileAt("barns/red.jpg")
        const days = (toMillis(file.nextWorkDate) - Date.now()) / 86400000
        return {
            out,
            file: {step: file.workStepEnumId, message: file.workMessage},
            days,
            day: dayOf(itemOf("trips/IMG_20260704_183005.jpg"))
        }
    },
    then({out, file, days, day}) {
        out.failedCount > 0
        file == {step: "MwsUnreadable", message: "This photo could not be read"}
        days > 0.9
        days < 1.1
        day == "2026-07-04"
    }
})

feature("a folder that is there and empty keeps its files, until who manages the library says that it is empty", {
    when() {
        const problems = () => by("BOB", null, "MediaItemServices.get#MediaProblems", {mediaLibraryId: id("PHOTOS")}).unreadList
        const confirm = (name, path) => by(name, null, S + "confirm#EmptySource", {mediaSourceId: id("DISK"), path}).error || null
        const state = () => files().find(row => row.path === "copies/IMG_2.jpg").statusId
        change(set => set.delete("copies/IMG_2.jpg"))
        const out = scan()
        const first = [out.emptyCount, out.missingCount, state()].join()
        const [problem] = problems()
        write("copies/IMG_2.jpg", "the hill")
        scan()
        const back = [problems().length, state()].join()
        const early = confirm("BOB", "copies")
        change(set => set.delete("copies/IMG_2.jpg"))
        scan()
        const errors = [confirm("CAROL", "copies"), confirm("BOB", "trips"), confirm("BOB", null), confirm("BOB", "copies")]
        const next = scan()
        return {
            first,
            problem: [problem.path, problem.isEmpty, problem.reason].join(),
            back,
            refused: [early, ...errors].map(error => /[A-Z]+_[A-Z]+/.exec(error || "")?.[0] || null),
            next: [next.emptyCount, next.missingCount, state()].join(),
            isUsedUp: sourceRow().emptyPaths == null
        }
    },
    then({first, problem, back, refused, next, isUsedUp}) {
        first == "1,0,MfilPresent"
        problem == "copies,true,This folder is empty. Is a disk not connected?"
        back == "0,MfilPresent"
        refused == ["SOURCE_AVAILABLE", "RECORD_UNAVAILABLE", "SOURCE_AVAILABLE", "SOURCE_AVAILABLE", null]
        next == "0,1,MfilMissing"
        isUsedUp == true
    }
})

feature("an empty folder with files in the catalog is unavailable, until who manages the library says that it is empty", {
    when() {
        const there = files().filter(row => row.statusId === "MfilPresent").length
        const folders = ["trips", "barns", "copies", "later", "drafts", "row", "film", "after", "shown"]
        change(set => folders.reduce((all, folder) => all.delete(folder), set))
        const out = scan()
        const first = {
            reason: out.reasonCode,
            status: sourceRow().statusId,
            present: files().filter(row => row.statusId === "MfilPresent").length === there
        }
        const refused = by("CAROL", null, S + "confirm#EmptySource", {mediaSourceId: id("DISK")}).error
        by("BOB", null, S + "confirm#EmptySource", {mediaSourceId: id("DISK")})
        const next = scan()
        return {
            first,
            refused,
            next,
            status: sourceRow().statusId,
            isUsedUp: sourceRow().emptyConfirmedDate == null,
            present: files().filter(row => row.statusId === "MfilPresent").length
        }
    },
    then({first, refused, next, status, isUsedUp, present}) {
        isUsedUp == true
        first == {reason: "unavailable", status: "MsoUnavailable", present: true}
        refused.includes("RECORD_UNAVAILABLE") == true
        next.isDone == true
        status == "MsoActive"
        present == 0
    }
})

feature("a file that was left out stays so where it moved, and another one that comes to its place is found", {
    when() {
        write("later/x.jpg", "one to leave out")
        write("later/y.jpg", "another")
        scan()
        const item = itemOf("later/x.jpg")
        by("BOB", null, "MediaItemServices.remove#MediaItem", {mediaItemIdList: [item.mediaItemId]})
        change(set => set.move("later/x.jpg", "later/z.jpg"))
        scan()
        const moved = statusOf("later/z.jpg")
        // with no scan between
        write("later/z.jpg", "a new photo with an old name")
        const out = scan()
        const found = {status: statusOf("later/z.jpg"), isOther: itemOf("later/z.jpg")?.mediaItemId !== item.mediaItemId}
        // and not where files are left out since
        const leaveOut = excludePatterns =>
            by("BOB", null, S + "update#MediaSource", {mediaSourceId: id("DISK"), excludePatterns})
        by("BOB", null, "MediaItemServices.remove#MediaItem", {mediaItemIdList: [itemOf("later/z.jpg").mediaItemId]})
        leaveOut("drafts\nlater")
        write("later/z.jpg", "a new photo with an old name, cropped")
        const last = scan()
        leaveOut("drafts")
        change(set => set.delete("later/z.jpg"))
        return {moved, newCount: out.newCount, ...found, stays: [last.newCount, statusOf("later/z.jpg")]}
    },
    then({moved, newCount, status, isOther, stays}) {
        stays == [0, null]
        moved == "MfilLeftOut"
        newCount == 1
        status == "MfilPresent"
        isOther == true
    }
})

feature("a file that comes back is its item's again, and another one with its name is not", {
    when() {
        const known = files().find(row => row.path === "copies/IMG_2.jpg")
        write("copies/IMG_2.jpg", "another photo with its name")
        write("barns/red.jpg", "the barn")
        const out = scan()
        const item = itemOf("barns/red.jpg")
        const old = files().find(row => row.mediaFileId === known.mediaFileId)
        return {
            isOther: old.statusId === "MfilMissing" && fileAt("copies/IMG_2.jpg").mediaFileId !== old.mediaFileId,
            out,
            status: statusOf("barns/red.jpg"),
            missing: item?.missingDate
        }
    },
    then({isOther, out, status, missing}) {
        isOther == true
        out.newCount == 1
        status == "MfilPresent"
        missing == null
    }
})

// as on FAT, or on FUSE and SMB under Linux, whose tags say no more than a size and a time
feature("files of one size and time that swap their names are told apart by a scan where the disk does not say so", {
    when() {
        const [left, right] = ["flat/left.jpg", "flat/right.jpg"]
        write(left, "the pier")
        write(right, "the boat")
        scan()
        const itemIds = () => [left, right].map(path => itemOf(path).mediaItemId)
        const before = itemIds()
        const [size, date, tag] = [8, 1700000000000, "disk-8-1700000000000000000"]
        const look = () =>
            system(() => {
                const place = catalog.placeOf(sourceRow())
                const out = catalog.takeFiles(
                    place,
                    [left, right].map(path => ({path, size, date, tag}))
                )
                moves.settle(place, {ids: out.newIds})
                moves.settleChanged(place, {isScan: true})
                return out.displacedIds.length
            })
        const first = [look(), itemIds().join() === before.join()].join()
        change(set => set.move(left, "flat/x.jpg"))
        change(set => set.move(right, left))
        change(set => set.move("flat/x.jpg", right))
        const second = [look(), itemIds().reverse().join() === before.join(), look()].join()
        change(set => set.delete("flat"))
        return {first, second}
    },
    then({first, second}) {
        first == "0,true"
        second == "2,true,0"
    }
})

feature("a folder on a disk is due again as the server starts", {
    when() {
        const isDue = () => toMillis(sourceRow().nextScanDate) <= Date.now()
        const before = isDue()
        system(() => call("mantle.media.MediaWorkServices.ask#DiskScans"))
        return {before, after: isDue()}
    },
    then({before, after}) {
        before == false
        after == true
    }
})
