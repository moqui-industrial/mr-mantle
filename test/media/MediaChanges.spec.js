// What Files does in a drive that a library is on, known at once (service/mantle/media/MediaChanges.js, service/Media.secas.xml), and what is done with items and
// their files (MediaItems.js): out of the library and back, the trash, for good, another library, joined and separated. Bob keeps photos in My files and in a
// second library, and Carol adds to the household's. Run: ./moq test mr-mantle --spec MediaChanges
const prefix = "MCH"
const {HOME, id, system, as, people, share, libraryOf, by, M} = ec.resource
    .script("component://mr-mantle/test/media/MediaFixture.js")
    .fixture({prefix, call, login})
const [L, I] = ["MediaLibraryServices.", "MediaItemServices."]
const F = "org.moqui.resource.FileServices."
const code = answer => /\b([A-Z]+_[A-Z_]+):/.exec(answer.error || "")?.[1] || answer.error || null
const rows = (entityName, conditions) =>
    system(() =>
        Array.from(
            ec.entity
                .find(M + entityName)
                .condition(conditions)
                .orderByKey()
                .list()
        )
    )
const {uncheckedCall, toMillis} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const at = {}
// In Files, as Bob
const files = (service, parameters) => as("BOB", null, () => call(F + service, parameters))
const root = name =>
    system(() => {
        const [source] = Array.from(
            ec.entity
                .find(M + "MediaSource")
                .condition({mediaSourceId: at[name].mediaSourceId})
                .list()
        )
        const drive = ec.entity.find("moqui.resource.ResourceDrive").condition({driveId: source.driveId}).one()
        return {
            driveId: source.driveId,
            path: source.path || "",
            location: [drive.rootLocation, source.path].filter(Boolean).join("/")
        }
    })
// A file written by Files, which ends every write with index#DriveFiles
function write(name, path, text, who = "BOB") {
    const {driveId, path: top, location} = root(name)
    as(who, HOME, () => {
        ec.artifactExecution.disableAuthz()
        ec.resource.getLocationReference(location + "/" + path).putText(text)
        uncheckedCall(F + "index#DriveFiles", {driveId, pathList: [[top, path].filter(Boolean).join("/")]})
    })
}
const fileAt = (name, path) => {
    const {path: top} = root(name)
    const full = [top, path].filter(Boolean).join("/")
    return rows("MediaFile", {mediaSourceId: at[name].mediaSourceId}).find(row => row.path === full) || null
}
const itemAt = (name, path) => {
    const [edition] = rows("MediaEdition", {mediaEditionId: fileAt(name, path)?.mediaEditionId || "none"})
    return edition ? rows("MediaItem", {mediaItemId: edition.mediaItemId})[0] : null
}
const itemOf = mediaItemId => rows("MediaItem", {mediaItemId})[0] || null
const act = (service, item, more = {}, who = "BOB") => by(who, HOME, I + service, {mediaItemIdList: [item.mediaItemId], ...more})

spec({
    stepwise: true,
    setupSpec() {
        system(() => people())
        const make = (name, home, values) =>
            (at[name] = by("BOB", home, L + "create#MediaLibrary", {libraryName: name, storage: "folder", ...values}))
        make("Photos", null, {mediaKindEnumId: "MlkPhotos"})
        make("Books", null, {mediaKindEnumId: "MlkBooks"})
        make("Family", HOME, {mediaKindEnumId: "MlkPhotos", organizationPartyId: HOME})
        make("Kept", HOME, {mediaKindEnumId: "MlkPhotos", organizationPartyId: HOME, storage: "gitDb"})
        for (const name of ["Songs", "Vinyl"]) make(name, null, {mediaKindEnumId: "MlkMusic"})
        system(() => share({mediaLibraryId: at.Family.mediaLibraryId}, "CAROL", "Contribute"))
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a library is made with its place, and its maker manages it", {
    when() {
        const level = (who, home, name) =>
            by(who, home, "MediaAccessServices.get#MediaAccess", {mediaLibraryId: at[name].mediaLibraryId}).level
        return {
            errors: Object.values(at).map(answer => answer.error || null),
            paths: [root("Photos").path, root("Family").path],
            levels: [
                level("BOB", null, "Photos"),
                level("BOB", HOME, "Family"),
                level("CAROL", HOME, "Family"),
                level("CAROL", null, "Photos")
            ]
        }
    },
    then({errors, paths, levels}) {
        errors.filter(Boolean) == []
        paths == ["Media/Photos", ""]
        levels == [3, 3, 2, 0]
    }
})

feature("a file that is written is found at once, with who added it, and one that is renamed or moved keeps its item", {
    when() {
        write("Photos", "lake.jpg", "the lake")
        const item = itemAt("Photos", "lake.jpg")
        const {driveId, path} = root("Photos")
        files("rename#Resource", {driveId, path: path + "/lake.jpg", newName: "shore.jpg"})
        const renamed = itemAt("Photos", "shore.jpg")
        files("create#Folder", {driveId, path, name: "2026"})
        files("move#Resource", {driveId, path: path + "/shore.jpg", toPath: path + "/2026"})
        const isMoved = itemAt("Photos", "2026/shore.jpg")?.mediaItemId === item?.mediaItemId
        // the library's own folder, by another name
        files("rename#Resource", {driveId, path, newName: "Pictures"})
        return {
            isMoved,
            top: root("Photos").path,
            addedBy: item?.addedByUserId,
            renamed: renamed?.mediaItemId === item?.mediaItemId,
            moved: itemAt("Photos", "2026/shore.jpg")?.mediaItemId === item?.mediaItemId,
            count: rows("MediaFile", {mediaSourceId: at.Photos.mediaSourceId}).length
        }
    },
    then({isMoved, top, addedBy, renamed, moved, count}) {
        isMoved == true
        top == "Media/Pictures"
        addedBy == id("BOB")
        renamed == true
        moved == true
        count == 1
    }
})

feature("a file that goes to the trash takes its item out of the library, and brings it back", {
    when() {
        const {driveId, path} = root("Photos")
        const item = itemAt("Photos", "2026/shore.jpg")
        // with its folder
        const [{trashId}] = Array.from(files("trash#Resource", {driveId, pathList: [path + "/2026"]}).trashList)
        const gone = {status: fileAt("Photos", "2026/shore.jpg").statusId, removed: !!itemOf(item.mediaItemId).removedDate}
        const refused = code(act("restore#MediaOriginal", item))
        files("restore#Resource", {trashId})
        const back = {status: fileAt("Photos", "2026/shore.jpg").statusId, removed: !!itemOf(item.mediaItemId).removedDate}
        return {gone, refused, back}
    },
    then({gone, refused, back}) {
        gone == {status: "MfilTrashed", removed: true}
        refused == "TRASHED_WITH_FOLDER"
        back == {status: "MfilPresent", removed: false}
    }
})

feature("an item out of the library stays out when it is scanned, and who sees it alone takes nothing away", {
    when() {
        const item = itemAt("Photos", "2026/shore.jpg")
        act("remove#MediaItem", item)
        const out = by("BOB", null, L + "scan#MediaSource", {mediaSourceId: at.Photos.mediaSourceId})
        const left = [fileAt("Photos", "2026/shore.jpg").statusId, !!itemOf(item.mediaItemId).removedDate, out.newCount].join()
        act("restore#MediaItem", item)
        write("Family", "hill.jpg", "the hill")
        write("Family", "cake.jpg", "the cake", "CAROL")
        const [hill, cake] = ["hill.jpg", "cake.jpg"].map(path => itemAt("Family", path))
        return {
            left,
            back: [fileAt("Photos", "2026/shore.jpg").statusId, !!itemOf(item.mediaItemId).removedDate].join(),
            others: ["remove#MediaItem", "trash#MediaOriginal", "restore#MediaItem"].map(service =>
                code(act(service, hill, {}, "CAROL"))
            ),
            own: code(act("remove#MediaItem", cake, {}, "CAROL")),
            unseen: code(act("remove#MediaItem", item, {}, "CAROL"))
        }
    },
    then({left, back, others, own, unseen}) {
        left == "MfilLeftOut,true,0"
        back == "MfilPresent,false"
        others == ["PERMISSION_DENIED", "PERMISSION_DENIED", "PERMISSION_DENIED"]
        own == null
        unseen == "RECORD_UNAVAILABLE"
    }
})

feature("an original goes to the trash, comes back, and is deleted for good with its item", {
    when() {
        const item = itemAt("Family", "hill.jpg")
        const trashed = act("trash#MediaOriginal", item)
        const inTrash = [fileAt("Family", "hill.jpg").statusId, !!itemOf(item.mediaItemId).removedDate].join()
        // what Carol took out was hers, and is what she is told of
        const told = who => {
            const out = by(who, HOME, I + "get#MediaRemoved", {mediaLibraryId: at.Family.mediaLibraryId})
            const paths = list => Array.from(list, row => [row.path, row.isOpen ?? row.isThere].join())
            return [...paths(out.removedList), "|", ...paths(out.trashedList)].join(" ")
        }
        const listed = [told("BOB"), told("CAROL")]
        const [{trashIdList}] = Array.from(
            by("BOB", HOME, I + "get#MediaRemoved", {mediaLibraryId: at.Family.mediaLibraryId}).trashedList
        )
        act("restore#MediaOriginal", item, {trashIdList})
        const back = [fileAt("Family", "hill.jpg").statusId, !!itemOf(item.mediaItemId).removedDate].join()
        act("trash#MediaOriginal", item)
        // a page that was shown before it was put back and trashed again
        const stale = ["restore", "delete"].map(verb => code(act(verb + "#MediaOriginal", item, {trashIdList})))
        const deleted = act("delete#MediaOriginal", item)
        return {
            trashed: trashed.trashedCount,
            inTrash,
            listed,
            back,
            stale,
            deleted: [deleted.deletedCount, deleted.hasHistory].join(),
            left: [itemOf(item.mediaItemId), fileAt("Family", "hill.jpg")]
        }
    },
    then({trashed, inTrash, listed, back, stale, deleted, left}) {
        trashed == 1
        inTrash == "MfilTrashed,true"
        listed == ["cake.jpg,true | hill.jpg,true", "cake.jpg,true |"]
        back == "MfilPresent,false"
        stale == ["TRASH_CHANGED", "TRASH_CHANGED"]
        deleted == "1,false"
        left == [null, null]
    }
})

feature("an Undo brings back what its own press put in the trash, and not what was there before", {
    when() {
        write("Photos", "reef.jpg", "the reef")
        write("Photos", "reef.dng", "the reef as the camera saw it")
        const [item, raw] = ["reef.jpg", "reef.dng"].map(path => itemAt("Photos", path))
        const {driveId, path: top} = root("Photos")
        files("trash#Resource", {driveId, pathList: [[top, "reef.dng"].filter(Boolean).join("/")]})
        const {undoList} = act("trash#MediaOriginal", item)
        const undo = () => by("BOB", HOME, I + "restore#MediaOriginal", {backList: undoList})
        const {restoredCount} = undo()
        const states = ["reef.jpg", "reef.dng"].map(path => fileAt("Photos", path).statusId)
        const again = undo().leftCount
        act("remove#MediaItem", item)
        return {isOne: raw.mediaItemId === item.mediaItemId, listed: undoList[0].trashIdList.length, restoredCount, states, again}
    },
    then({isOne, listed, restoredCount, states, again}) {
        isOne == true
        listed == 1
        restoredCount == 1
        states == ["MfilPresent", "MfilTrashed"]
        again == 1
    }
})

feature("of two files that are the same one goes to the trash while the other is there, and a press is of what was shown", {
    when() {
        for (const name of ["one.jpg", "two.jpg"]) write("Family", name, "the same picture")
        const [one, two] = ["one.jpg", "two.jpg"].map(path => itemAt("Family", path))
        system(() => call("mantle.media.MediaWorkServices.hash#MediaFiles", {}))
        const same = () =>
            by("BOB", HOME, I + "get#MediaProblems", {mediaLibraryId: at.Family.mediaLibraryId, problemKind: "duplicate"})
                .problemList
        const [{fileList}] = same()
        const shown = path => fileList.filter(row => row.path === path)
        const press = (item, path, kept) => act("trash#MediaOriginal", item, {shownList: shown(path), keptFile: shown(kept)[0]})
        const first = press(one, "one.jpg", "two.jpg").trashedCount
        // as another page still shows them
        const second = code(press(two, "two.jpg", "one.jpg"))
        const left = same().length
        write("Family", "two.jpg", "another picture")
        const other = code(act("remove#MediaItem", two, {shownList: shown("two.jpg")}))
        return {
            isAlone: fileList.map(row => row.isAlone),
            first,
            second,
            left,
            other,
            state: fileAt("Family", "two.jpg").statusId
        }
    },
    then({isAlone, first, second, left, other, state}) {
        isAlone == [true, true]
        first == 1
        second == "COPY_GONE"
        left == 0
        other == "FILE_CHANGED"
        state == "MfilPresent"
    }
})

feature("an item moves to another library with its id, and its file is copied, compared and then put in the trash", {
    when() {
        const item = itemAt("Photos", "2026/shore.jpg")
        const refused = code(
            by("CAROL", HOME, I + "move#MediaItems", {
                mediaItemIdList: [item.mediaItemId],
                mediaSourceId: at.Family.mediaSourceId
            })
        )
        const out = act("move#MediaItems", item, {mediaSourceId: at.Family.mediaSourceId})
        const moved = itemAt("Family", "2026/shore.jpg")
        const {location} = root("Family")
        return {
            refused,
            out: [out.movedCount, out.failureList?.length, out.error].join(),
            same: moved?.mediaItemId === item.mediaItemId && moved.mediaLibraryId === at.Family.mediaLibraryId,
            text: system(() => ec.resource.getLocationReference(location + "/2026/shore.jpg").getText()),
            old: system(() => ec.resource.getLastChange(root("Photos").location + "/2026/shore.jpg")),
            oldRow: fileAt("Photos", "2026/shore.jpg")
        }
    },
    then({refused, out, same, text, old, oldRow}) {
        refused == "RECORD_UNAVAILABLE"
        out == "1,0,"
        same == true
        text == "the lake"
        old == null
        oldRow == null
    }
})

feature("a file that was renamed on the disk since the last scan keeps its item when another one moves to its old place", {
    when() {
        write("Photos", "2027/lake.jpg", "another lake")
        write("Family", "2027/lake.jpg", "the family's lake")
        const [mine, theirs] = ["Photos", "Family"].map(name => itemAt(name, "2027/lake.jpg"))
        // not by Files, which would tell it
        system(() =>
            ec.resource
                .makeChangeSet(root("Family").location.replace(/\/$/, ""))
                .move("2027/lake.jpg", "2027/pond.jpg")
                .commit(null)
        )
        const out = act("move#MediaItems", mine, {mediaSourceId: at.Family.mediaSourceId})
        by("BOB", HOME, L + "scan#MediaSource", {mediaSourceId: at.Family.mediaSourceId})
        return {
            out: [out.movedCount, out.failureList?.length, out.error].join(),
            same: [
                itemAt("Family", "2027/lake.jpg")?.mediaItemId === mine.mediaItemId,
                itemAt("Family", "2027/pond.jpg")?.mediaItemId === theirs.mediaItemId
            ]
        }
    },
    then({out, same}) {
        out == "1,0,"
        same == [true, true]
    }
})

feature("a file that is deleted is in the trash by its own deletion alone, whatever of its name is there", {
    when() {
        const {driveId, path, location} = root("Photos")
        const full = path + "/twice.jpg"
        write("Photos", "twice.jpg", "the first")
        files("trash#Resource", {driveId, pathList: [full]})
        const first = fileAt("Photos", "twice.jpg")
        write("Photos", "twice.jpg", "the second")
        const second = rows("MediaFile", {mediaSourceId: at.Photos.mediaSourceId}).find(
            row => row.path === full && row.statusId === "MfilPresent"
        )
        system(() => {
            ec.resource.makeChangeSet(location).delete("twice.jpg").commit(null)
            uncheckedCall(F + "index#DriveFiles", {driveId, removePathList: [full]})
        })
        const now = [first, second].map(({mediaFileId}) => rows("MediaFile", {mediaFileId})[0])
        return {states: now.map(row => row.statusId), trash: now.map(row => !!row.trashId)}
    },
    then({states, trash}) {
        states == ["MfilTrashed", "MfilMissing"]
        trash == [true, false]
    }
})

feature("commits to a git drive ask for a scan, which goes by them: what moved keeps its item, and what was deleted is missing", {
    when() {
        const {mediaSourceId} = at.Kept
        const scan = () => {
            const out = by("BOB", HOME, L + "scan#MediaSource", {mediaSourceId})
            return [out.seenCount, out.newCount, out.movedCount, out.missingCount, out.reasonCode].join()
        }
        const commit = work =>
            system(
                () => work(ec.resource.makeChangeSet(root("Kept").location.replace(/\/$/, ""))).commit("Photos").failures.length
            )
        const empty = scan()
        const waits = () => Number(toMillis(rows("MediaSource", {mediaSourceId})[0].nextScanDate)) <= Date.now()
        const before = waits()
        commit(set => set.write("a/one.jpg", "one").write("a/two.jpg", "two").write("three.jpg", "three"))
        // the rule runs beside the commit
        for (let tries = 0; tries < 50 && !waits(); tries++) sleep(100)
        const asked = waits()
        const first = scan()
        const item = itemAt("Kept", "a/one.jpg")
        commit(set => set.move("a/one.jpg", "b/first.jpg").delete("a/two.jpg"))
        const second = scan()
        return {
            empty,
            asked: [before, asked],
            first,
            second,
            same: itemAt("Kept", "b/first.jpg")?.mediaItemId === item.mediaItemId,
            gone: fileAt("Kept", "a/two.jpg").statusId,
            stays: fileAt("Kept", "three.jpg").statusId,
            version: !!fileAt("Kept", "b/first.jpg").versionName,
            again: scan(),
            replaced: replaced()
        }
        // the branch is another one than the last scan read, and one run is not enough for it
        function replaced() {
            setConf("mantle/media-library@scan-seconds", "0")
            system(() =>
                call("update#" + M + "MediaSource", {
                    mediaSourceId,
                    scannedVersionName: "0123456789012345678901234567890123456789"
                })
            )
            const runs = [scan(), !!rows("MediaSource", {mediaSourceId})[0].scannedVersionName, scan()]
            setConf("mantle/media-library@scan-seconds", "900")
            return [...runs, !!rows("MediaSource", {mediaSourceId})[0].scannedVersionName]
        }
    },
    then({empty, asked, first, second, same, gone, stays, version, again, replaced}) {
        replaced == ["0,0,0,0,", false, "2,0,0,0,", true]
        empty == "0,0,0,0,"
        asked == [false, true]
        first == "3,3,0,0,"
        // the files of the commits since alone
        second == "1,0,1,1,"
        same == true
        gone == "MfilMissing"
        stays == "MfilPresent"
        version == true
        again == "0,0,0,0,"
    }
})

feature("songs are an album by their folders, and it moves to another library whole, with its cover and its artist", {
    when() {
        for (const [path, text] of [
            ["Ann Lee/Blue/01 - Rain.mp3", "rain"],
            ["Ann Lee/Blue/02 - Snow.mp3", "snow"],
            ["Ann Lee/Blue/cover.jpg", "cover"]
        ])
            write("Songs", path, text)
        system(() => call("mantle.media.MediaWorkServices.drain#MediaWork", {mostSeconds: 20}))
        const song = itemAt("Songs", "Ann Lee/Blue/01 - Rain.mp3")
        const album = itemOf(song.parentItemId)
        const creators = item =>
            rows("MediaItemCreator", {mediaItemId: item.mediaItemId}).map(({mediaCreatorId}) => {
                const [row] = rows("MediaCreator", {mediaCreatorId})
                return [row.creatorName, row.mediaLibraryId === itemOf(item.mediaItemId).mediaLibraryId].join()
            })
        const before = creators(album)
        const out = act("move#MediaItems", album, {mediaSourceId: at.Vinyl.mediaSourceId, keepOriginals: true})
        const moved = itemOf(album.mediaItemId)
        return {
            title: album.title,
            hasCover: album.coverFileId === fileAt("Vinyl", "Ann Lee/Blue/cover.jpg")?.mediaFileId,
            before,
            out: [out.movedCount, out.failureList?.length].join(),
            library: moved.mediaLibraryId === at.Vinyl.mediaLibraryId,
            songs: rows("MediaItem", {parentItemId: album.mediaItemId, mediaLibraryId: at.Vinyl.mediaLibraryId}).length,
            after: creators(moved),
            left: rows("MediaFile", {mediaSourceId: at.Songs.mediaSourceId}).map(row => row.statusId),
            rest:
                rows("MediaItem", {mediaLibraryId: at.Songs.mediaLibraryId}).length +
                rows("MediaCreator", {mediaLibraryId: at.Songs.mediaLibraryId}).length
        }
    },
    then({title, hasCover, before, out, library, songs, after, left, rest}) {
        title == "Blue"
        hasCover == true
        before == ["Ann Lee,true"]
        out == "3,0"
        library == true
        songs == 2
        after == ["Ann Lee,true"]
        left == ["MfilLeftOut", "MfilLeftOut", "MfilLeftOut"]
        rest == 0
    }
})

feature("a book's EPUB and PDF are one item, two books are joined and separated by hand, and a scan leaves that so", {
    when() {
        for (const [path, text] of [
            ["Ann Lee - Rivers.epub", "epub"],
            ["Ann Lee - Rivers.pdf", "pdf"],
            ["Ann Lee - Hills.epub", "hills"]
        ])
            write("Books", path, text)
        const [epub, pdf, hills] = ["Ann Lee - Rivers.epub", "Ann Lee - Rivers.pdf", "Ann Lee - Hills.epub"].map(path =>
            itemAt("Books", path)
        )
        const joined = by("BOB", null, I + "join#MediaEditions", {
            mediaItemId: epub.mediaItemId,
            fromMediaItemId: hills.mediaItemId
        })
        const together = itemAt("Books", "Ann Lee - Hills.epub").mediaItemId === epub.mediaItemId
        const {mediaEditionId} = fileAt("Books", "Ann Lee - Hills.epub")
        const own = by("BOB", null, I + "separate#MediaEdition", {mediaEditionId})
        by("BOB", null, L + "scan#MediaSource", {mediaSourceId: at.Books.mediaSourceId})
        return {
            one: epub.mediaItemId === pdf.mediaItemId,
            title: epub.title,
            joined: joined.error || null,
            together,
            apart: itemAt("Books", "Ann Lee - Hills.epub").mediaItemId === own.mediaItemId,
            held: itemOf(own.mediaItemId).heldFields
        }
    },
    then({one, title, joined, together, apart, held}) {
        one == true
        title == "Rivers"
        joined == null
        together == true
        apart == true
        held == "editions"
    }
})

feature(
    "an audiobook whose files say another title is that book still, with its shares, everybody's place in it and what they marked",
    {
        when() {
            const [catalog, grouping] = ["MediaCatalog", "MediaGrouping"].map(name =>
                ec.resource.script(`component://mr-mantle/service/mantle/media/${name}.js`)
            )
            const paths = ["Wind/1.mp3", "Wind/2.mp3"]
            for (const path of paths) write("Books", path, path)
            const row = (entityName, conditions) => rows(entityName, conditions)[0]
            const tell = title => {
                for (const path of paths)
                    system(() => {
                        const file = fileAt("Books", path)
                        const edition = row("MediaEdition", {mediaEditionId: file.mediaEditionId})
                        const place = catalog.placeOf(row("MediaSource", {mediaSourceId: at.Books.mediaSourceId}))
                        grouping.placePart(place, file, edition, itemOf(edition.mediaItemId), {title})
                    })
                return itemAt("Books", paths[0])
            }
            const first = tell("The Wind")
            const {mediaEditionId, mediaFileId} = fileAt("Books", paths[1])
            system(() => {
                const make = (entityName, values) =>
                    ec.entity
                        .makeValue(M + entityName)
                        .setAll({userId: id("BOB"), ...values})
                        .create()
                make("MediaItemUser", {mediaItemId: first.mediaItemId, isFavorite: "Y"})
                make("MediaProgress", {mediaEditionId, mediaFileId, offsetMs: 5000})
                share({mediaItemId: first.mediaItemId}, "CAROL")
            })
            const second = tell("The Winds")
            const now = fileAt("Books", paths[1]).mediaEditionId
            return {
                titles: [first.title, second.title],
                isOne: itemAt("Books", paths[1]).mediaItemId === second.mediaItemId,
                isSame: second.mediaItemId === first.mediaItemId,
                level: by("CAROL", null, "MediaAccessServices.get#MediaAccess", {mediaItemId: second.mediaItemId}).level,
                books: rows("MediaItem", {mediaLibraryId: at.Books.mediaLibraryId, title: "The Winds"}).length,
                favorite: row("MediaItemUser", {mediaItemId: second.mediaItemId})?.isFavorite,
                place: Number(row("MediaProgress", {mediaEditionId: now})?.offsetMs)
            }
        },
        then({titles, isOne, isSame, level, books, favorite, place}) {
            titles == ["The Wind", "The Winds"]
            isOne == true
            isSame == true
            level == 1
            books == 1
            favorite == "Y"
            place == 5000
        }
    }
)
