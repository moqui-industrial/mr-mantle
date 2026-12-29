// The scan of a folder of the server against the catalog (service/mantle/media/MediaScan.js, MediaMoves.js, MediaGrouping.js, MediaDetails.js; mr-home
// plan/design-media.md §4): what is new, changed, moved, copied and gone, and what is not marked when the storage may be away. Bob has a library of photos of
// his own on a disk-root in the runtime. Run: ./moq test mr-mantle --spec MediaScan
const prefix = "MSN"
const {id, system, people, library, source, by, M} = ec.resource
    .script("component://mr-mantle/test/media/MediaFixture.js")
    .fixture({prefix, call, login})
const DISK = "runtime://tmp/spec-media-scan"
const S = "MediaLibraryServices."
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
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
        const details = ec.resource.script("component://mr-mantle/service/mantle/media/MediaDetails.js")
        const file = {path: "IMG_1.mov", modifiedDate: null}
        const said = (tags, path = file.path) => {
            const day = details.videoDay({...file, path}, details.tagsOf({info: {tags}}))
            return [day.takenDay, day.takenZone, day.takenDate ? toMillis(day.takenDate) : null, day.takenSourceEnumId].join()
        }
        return {
            phone: said({"com.apple.quicktime.creationdate": "2026-07-04T23:30:05+0900"}),
            named: said({creationTime: "2026-07-05T02:00:00.000000Z"}, "VID_20260704_200000.mp4"),
            none: said({creation_time: "1904-01-01T00:00:00.000000Z"})
        }
    },
    then({phone, named, none}) {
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

feature("an empty folder with files in the catalog is unavailable, until who manages the library says that it is empty", {
    when() {
        const there = files().filter(row => row.statusId === "MfilPresent").length
        const folders = ["trips", "barns", "copies", "later", "drafts"]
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
            present: files().filter(row => row.statusId === "MfilPresent").length
        }
    },
    then({first, refused, next, status, present}) {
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
        change(set => set.delete("later/z.jpg"))
        scan()
        write("later/z.jpg", "a new photo with an old name")
        const out = scan()
        return {
            moved,
            newCount: out.newCount,
            status: statusOf("later/z.jpg"),
            isOther: itemOf("later/z.jpg")?.mediaItemId !== item.mediaItemId
        }
    },
    then({moved, newCount, status, isOther}) {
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
