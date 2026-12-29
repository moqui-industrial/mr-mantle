// Who makes a library and connects folders to it, and what the jobs do with them (service/mantle/media/MediaLibraries.js, MediaScan.js startDue, MediaUpkeep.js;
// mr-home plan/design-media.md §4): the operator's offer of a folder of the server to one household, no folder in two sources, an offer that ended, a library
// that is closed and opened again. Run: ./moq test mr-mantle --spec MediaLibraries
const prefix = "MLI"
const {HOME, OTHER, id, system, as, people, allow, share, by, M} = ec.resource
    .script("component://mr-mantle/test/media/MediaFixture.js")
    .fixture({prefix, call, login})
const [L, W] = ["MediaLibraryServices.", "mantle.media.MediaWorkServices."]
const DISK = "runtime://tmp/spec-media-libraries"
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
const write = (path, text) => ec.resource.getLocationReference(DISK + "/" + path).putText(text)
const at = {}
const level = (who, home, mediaFileId) => by(who, home, "MediaAccessServices.get#MediaAccess", {mediaFileId}).level
const sourceOf = mediaSourceId => rows("MediaSource", {mediaSourceId})[0]
const scan = (mediaSourceId, who = "BOB", home = HOME) => by(who, home, L + "scan#MediaSource", {mediaSourceId})

spec({
    stepwise: true,
    setupSpec() {
        setConf("resource-facade/disk-root[specmedialib]@path", ec.factory.getRuntimePath() + "/tmp/spec-media-libraries")
        // one folder of the server by two names
        for (const name of ["specmediaown", "specmediaown2"])
            setConf(`resource-facade/disk-root[${name}]@path`, ec.factory.getRuntimePath() + "/tmp/spec-media-own")
        for (const [path, text] of [
            ["films/Heat (1995).mkv", "a film"],
            ["films/Heat (1995).en.srt", "its words"],
            ["music/Ann Lee/Blue/01 - Rain.mp3", "rain"],
            ["music/Ann Lee/Blue/02 - Snow.mp3", "snow"],
            ["music/Ann Lee/Blue/cover.jpg", "a cover"],
            ["music/Ann Lee/Copies/Rain again.mp3", "rain"]
        ])
            write(path, text)
        system(() => {
            people()
            allow("BOB", HOME, "MEDIA_SOURCE_USE")
            allow("ERIN", OTHER, "MEDIA_SOURCE_USE")
            allow("ERIN", OTHER, "MEDIA_LIBRARY_ADD")
            // who runs the server
            call("create#moqui.security.UserGroupMember", {userGroupId: "ADMIN", userId: id("FRANK"), fromDate: 0})
            const drive = {driveId: id("DISK"), driveName: "Video disk", driveKindEnumId: "RdkShared"}
            call("create#moqui.resource.ResourceDrive", {...drive, rootLocation: "disk://specmedialib", ownerUserId: id("FRANK")})
        })
        const make = (name, who, home, values) =>
            by(who, home, L + "create#MediaLibrary", {libraryName: name, ...values}).mediaLibraryId
        at.films = make("Films", "BOB", HOME, {organizationPartyId: HOME, mediaKindEnumId: "MlkVideos"})
        at.music = make("Music", "BOB", HOME, {organizationPartyId: HOME, mediaKindEnumId: "MlkMusic"})
        at.smith = make("Films", "ERIN", OTHER, {organizationPartyId: OTHER, mediaKindEnumId: "MlkVideos"})
    },
    cleanup() {
        ec.message.clearErrors()
    },
    cleanupSpec() {
        for (const name of ["spec-media-libraries", "spec-media-own"])
            ec.resource.makeChangeSet("runtime://tmp").delete(name).commit(null)
    }
})

feature("a library of a household takes the permission there, and a change of one takes who manages it", {
    when() {
        const make = (who, home, organizationPartyId) =>
            code(by(who, home, L + "create#MediaLibrary", {libraryName: "More", organizationPartyId}))
        const change = who => code(by(who, HOME, L + "update#MediaLibrary", {mediaLibraryId: at.films, libraryName: "Mine"}))
        return {
            made: [make("CAROL", HOME, HOME), make("BOB", HOME, OTHER), make("CAROL", HOME, null)],
            changed: [change("CAROL"), change("BOB")],
            closed: code(by("CAROL", HOME, L + "close#MediaLibrary", {mediaLibraryId: at.films}))
        }
    },
    then({made, changed, closed}) {
        made == ["PERMISSION_DENIED", "PERMISSION_DENIED", null]
        changed == ["RECORD_UNAVAILABLE", null]
        closed == "RECORD_UNAVAILABLE"
    }
})

feature("who runs the server offers a folder to one household, whose organizer connects it and no other folder of the drive", {
    when() {
        const offer = (who, values) =>
            by(who, undefined, L + "offer#MediaSource", {
                driveId: id("DISK"),
                label: "Video disk",
                organizationPartyId: HOME,
                ...values
            })
        const refused = code(offer("BOB", {path: "films"}))
        const made = offer("FRANK", {path: "films"})
        at.offer = made.mediaSourceOfferId
        at.musicOffer = offer("FRANK", {path: "music", label: "Music disk"}).mediaSourceOfferId
        const add = (who, home, values) => by(who, home, L + "add#MediaSource", values)
        const shown = by("BOB", HOME, L + "get#MediaSourceOffers", {organizationPartyId: HOME}).offerList
        const source = add("BOB", HOME, {mediaLibraryId: at.films, mediaSourceOfferId: at.offer})
        at.source = source.mediaSourceId
        return {
            refused,
            made: code(made),
            twice: code(offer("FRANK", {path: "", organizationPartyId: OTHER})),
            shown: shown.map(row => Object.keys(row).sort().join() + " " + row.label),
            source: code(source),
            others: [
                add("ERIN", OTHER, {mediaLibraryId: at.smith, mediaSourceOfferId: at.offer}),
                add("BOB", HOME, {mediaLibraryId: at.films, driveId: id("DISK"), path: "music"}),
                add("BOB", HOME, {mediaLibraryId: at.films, mediaSourceOfferId: at.offer, path: "../music"}),
                add("BOB", HOME, {mediaLibraryId: at.films, mediaSourceOfferId: at.offer, canWrite: true}),
                // in a source already
                add("BOB", HOME, {mediaLibraryId: at.music, mediaSourceOfferId: at.offer})
            ].map(code),
            kept: [
                sourceOf(at.source).connectedByUserId,
                Number(sourceOf(at.source).scanEveryMinutes),
                sourceOf(at.source).canWrite
            ]
        }
    },
    then({refused, made, twice, shown, source, others, kept}) {
        refused == "PERMISSION_DENIED"
        made == null
        twice == "FOLDER_OFFERED"
        shown ==
            [
                "canWrite,isConnected,label,mediaSourceOfferId,thruDate Video disk",
                "canWrite,isConnected,label,mediaSourceOfferId,thruDate Music disk"
            ]
        source == null
        others == ["OFFER_UNAVAILABLE", "FOLDER_UNAVAILABLE", "FOLDER_UNAVAILABLE", "STORAGE_READ_ONLY", "SOURCE_OVERLAPS"]
        kept == [id("BOB"), 60, "N"]
    }
})

feature("a folder of a disk is offered by a drive that nobody has in Files, and what is in an offered one is not listed", {
    when() {
        const folders = path =>
            by("FRANK", undefined, L + "get#StorageFolders", {diskRoot: "specmedialib", path}).folderList.map(row =>
                [row.path, row.isOffered].join()
            )
        const values = {diskRoot: "specmedialib", path: "music/Ann Lee/Blue", label: "Blue", organizationPartyId: OTHER}
        const before = [folders(""), folders("music")]
        by("FRANK", undefined, L + "end#MediaSourceOffer", {mediaSourceOfferId: at.musicOffer})
        const {mediaSourceOfferId} = by("FRANK", undefined, L + "offer#MediaSource", values)
        const [offer] = rows("MediaSourceOffer", {mediaSourceOfferId})
        const drive = system(() => call(F + "get#DriveAccess", {driveId: offer.driveId, userId: id("ERIN")}))
        const {offerList} = by("FRANK", undefined, L + "get#MediaStorage", {})
        const refused = ["get#MediaStorage", "get#StorageFolders"].map(name =>
            code(by("BOB", HOME, L + name, {diskRoot: "specmedialib"}))
        )
        const inOffer = by("ERIN", OTHER, L + "get#OfferedFolders", {mediaSourceOfferId, path: ""})
        const elsewhere = code(by("BOB", HOME, L + "get#OfferedFolders", {mediaSourceOfferId}))
        const isFree = [
            by("ERIN", OTHER, L + "check#MediaFolder", {organizationPartyId: OTHER, mediaSourceOfferId}),
            by("BOB", HOME, L + "check#MediaFolder", {organizationPartyId: HOME, mediaSourceOfferId})
        ].map(out => code(out) || out.canWrite)
        by("FRANK", undefined, L + "end#MediaSourceOffer", {mediaSourceOfferId})
        at.musicOffer = by("FRANK", undefined, L + "offer#MediaSource", {
            driveId: id("DISK"),
            path: "music",
            label: "Music disk",
            organizationPartyId: HOME
        }).mediaSourceOfferId
        return {
            before,
            level: Number(drive.level),
            shown: offerList.filter(row => row.label === "Blue").map(row => [row.placeName, row.mayEnd, row.isConnected].join()),
            refused,
            inOffer: code(inOffer) || inOffer.folderList.length,
            elsewhere,
            isFree
        }
    },
    then({before, level, shown, refused, inOffer, elsewhere, isFree}) {
        before == [["films,true", "music,true"], []]
        level == 0
        shown == ["specmedialib/music/Ann Lee/Blue,true,false"]
        refused == ["PERMISSION_DENIED", "PERMISSION_DENIED"]
        inOffer == 0
        elsewhere == "OFFER_UNAVAILABLE"
        isFree == [false, "OFFER_UNAVAILABLE"]
    }
})

feature("each is told of a library as far as they have it, and who manages it alone goes on managing it", {
    when() {
        const made = by("BOB", HOME, L + "create#MediaLibrary", {
            libraryName: "Scans",
            organizationPartyId: HOME,
            mediaKindEnumId: "MlkPhotos",
            storage: "folder"
        })
        const {mediaLibraryId, mediaSourceId} = made
        const read = who => {
            const out = by(who, HOME, L + "get#MediaLibrary", {mediaSourceId})
            return (
                code(out) || [out.library.level, out.sourceList.map(row => row.storageKind + " " + row.statusId).join("+")].join()
            )
        }
        const listed = who =>
            Array.from(by(who, HOME, L + "get#MediaLibraries", {}).libraryList)
                .filter(row => row.libraryName === "Scans")
                .map(row => [row.level, row.sourceCount ?? "", row.audienceText ?? ""].join())
                .join()
        const told = [read("BOB"), read("CAROL"), listed("BOB"), listed("CAROL")]
        system(() => share({mediaLibraryId}, "CAROL"))
        const shared = [read("CAROL"), listed("BOB"), listed("CAROL")]
        by("BOB", HOME, L + "remove#MediaSource", {mediaSourceId})
        const removed = read("BOB")
        const [managing] = rows("MediaShare", {mediaLibraryId, permissionEnumId: "MshManage"})
        const last = code(by("BOB", HOME, "MediaAccessServices.end#MediaShare", {mediaShareId: managing.mediaShareId}))
        const refused = code(by("CAROL", HOME, L + "add#MediaSource", {mediaLibraryId, mediaSourceId}))
        const again = by("BOB", HOME, L + "add#MediaSource", {mediaLibraryId, mediaSourceId})
        return {
            told,
            shared,
            removed,
            last,
            refused,
            isSame: again.mediaSourceId === mediaSourceId,
            canWrite: sourceOf(mediaSourceId).canWrite
        }
    },
    then({told, shared, removed, last, refused, isSame, canWrite}) {
        last == "LAST_MANAGER"
        told == ["3,home MsoActive", "RECORD_UNAVAILABLE", "3,1,Only you", ""]
        shared == ["1,", "3,1,People who were chosen", "1,,"]
        removed == "3,home MsoDisconnected"
        refused == "PERMISSION_DENIED"
        isSame == true
        canWrite == "Y"
    }
})

feature("an offer that ended opens no file, and its folder is unavailable with nothing marked", {
    when() {
        const out = scan(at.source)
        const film = rows("MediaFile", {mediaSourceId: at.source}).find(row => row.fileRoleEnumId === "MfrContent")
        const words = rows("MediaFile", {mediaSourceId: at.source}).find(row => row.fileRoleEnumId === "MfrSubtitle")
        const before = level("BOB", HOME, film.mediaFileId)
        const refused = code(by("BOB", HOME, L + "end#MediaSourceOffer", {mediaSourceOfferId: at.offer}))
        by("FRANK", undefined, L + "end#MediaSourceOffer", {mediaSourceOfferId: at.offer})
        const after = level("BOB", HOME, film.mediaFileId)
        const next = scan(at.source)
        const [row] = rows("MediaFile", {mediaFileId: film.mediaFileId})
        return {
            count: out.newCount,
            words: [words.mediaEditionId === film.mediaEditionId, words.languageTag].join(),
            before,
            refused,
            after,
            next: next.reasonCode,
            state: [sourceOf(at.source).statusId, row.statusId].join()
        }
    },
    then({count, words, before, refused, after, next, state}) {
        count == 2
        words == "true,en"
        before == 3
        refused == "PERMISSION_DENIED"
        after == 0
        next == "unavailable"
        state == "MsoUnavailable,MfilPresent"
    }
})

feature("a folder whose offer ended is free: for another household, and by a new offer for its library, which has it as it was", {
    when() {
        const offer = (organizationPartyId, path) =>
            by("FRANK", undefined, L + "offer#MediaSource", {driveId: id("DISK"), label: "Films", organizationPartyId, path})
                .mediaSourceOfferId
        const add = (who, home, mediaLibraryId, mediaSourceOfferId, path) =>
            by(who, home, L + "add#MediaSource", {mediaLibraryId, mediaSourceOfferId, path})
        const film = rows("MediaFile", {mediaSourceId: at.source}).find(row => row.fileRoleEnumId === "MfrContent")
        const theirs = offer(OTHER, "films")
        const smith = add("ERIN", OTHER, at.smith, theirs)
        const {statusId, disconnectedByUserId, statusMessage} = sourceOf(at.source)
        const given = [statusId, disconnectedByUserId || "not said by whom", /connected anew/.test(statusMessage)].join()
        by("FRANK", undefined, L + "end#MediaSourceOffer", {mediaSourceOfferId: theirs})
        const again = add("BOB", HOME, at.films, offer(HOME, "films"))
        const opened = level("BOB", HOME, film.mediaFileId)
        // by the folder around it, and with who sees the library alone
        system(() => share({mediaLibraryId: at.films}, "CAROL"))
        by("BOB", HOME, L + "remove#MediaSource", {mediaSourceId: at.source})
        const around = add("BOB", HOME, at.films, offer(HOME, ""))
        scan(around.mediaSourceId)
        const seen = level("CAROL", HOME, film.mediaFileId)
        // an item that a scan before left with the folder that was taken away
        const [edition] = rows("MediaEdition", {mediaEditionId: film.mediaEditionId})
        const {mediaItemId} = edition
        system(() => call("update#" + M + "MediaItem", {mediaItemId, mediaSourceId: at.source}))
        scan(around.mediaSourceId)
        const repaired = level("CAROL", HOME, film.mediaFileId)
        by("BOB", HOME, L + "remove#MediaSource", {mediaSourceId: around.mediaSourceId})
        return {smith: code(smith), given, isSame: again.mediaSourceId === at.source, levels: [opened, seen, repaired]}
    },
    then({smith, given, isSame, levels}) {
        smith == null
        given == "MsoDisconnected,not said by whom,true"
        isSame == true
        levels == [3, 1, 1]
    }
})

feature(
    "songs are albums by their folders until they are read, with the cover there, and files of one content are told to who manages the library",
    {
        when() {
            const {mediaSourceId} = by("BOB", HOME, L + "add#MediaSource", {
                mediaLibraryId: at.music,
                mediaSourceOfferId: at.musicOffer
            })
            at.musicSource = mediaSourceId
            scan(mediaSourceId)
            system(() => call(W + "hash#MediaFiles", {}))
            const {problemList} = by("BOB", HOME, "MediaItemServices.get#MediaProblems", {
                mediaLibraryId: at.music,
                problemKind: "duplicate"
            })
            const tracks = rows("MediaItem", {mediaLibraryId: at.music, itemTypeEnumId: "MitTrack"})
            const hashed = rows("MediaFile", {mediaSourceId}).filter(row => row.contentHash).length
            return {
                tracks: tracks.map(row => [row.trackNum ?? "", row.title].join(" ")).sort(),
                same: Array.from(problemList, group =>
                    group.fileList
                        .map(row => row.title)
                        .sort()
                        .join()
                ),
                hashed
            }
        },
        then({tracks, same, hashed}) {
            tracks == [" Rain again", "1 Rain", "2 Snow"]
            same == ["Rain,Rain again"]
            // no other is read whole
            hashed == 2
        }
    }
)

feature("a folder that is taken away or a library that is closed comes back as it was, and after a month it is gone", {
    when() {
        const [file] = rows("MediaFile", {mediaSourceId: at.musicSource, fileRoleEnumId: "MfrContent"})
        by("BOB", HOME, L + "remove#MediaSource", {mediaSourceId: at.musicSource})
        const removed = level("BOB", HOME, file.mediaFileId)
        const again = by("BOB", HOME, L + "add#MediaSource", {
            mediaLibraryId: at.music,
            mediaSourceOfferId: at.musicOffer
        }).mediaSourceId
        const back = level("BOB", HOME, file.mediaFileId)
        by("BOB", HOME, L + "close#MediaLibrary", {mediaLibraryId: at.music})
        const closed = level("BOB", HOME, file.mediaFileId)
        const opened = by("BOB", HOME, L + "reopen#MediaLibrary", {mediaLibraryId: at.music}).reconnectedCount
        const open = level("BOB", HOME, file.mediaFileId)
        by("BOB", HOME, L + "remove#MediaSource", {mediaSourceId: at.musicSource})
        const clean = () => system(() => call(W + "clean#MediaCatalog", {}).droppedCount)
        const soon = clean()
        system(() =>
            call("update#" + M + "MediaSource", {
                mediaSourceId: at.musicSource,
                disconnectedDate: new Date(Date.now() - 31 * 86400000)
            })
        )
        return {
            same: again === at.musicSource,
            levels: [removed, back, closed, open],
            opened,
            soon,
            later: clean(),
            left: rows("MediaItem", {mediaLibraryId: at.music}).length
        }
    },
    then({same, levels, opened, soon, later, left}) {
        same == true
        levels == [0, 3, 0, 3]
        opened == 1
        soon == 0
        later == 4
        left == 0
    }
})

feature("a scan that is due is started, and one that a server left is gone on with", {
    when() {
        // beside those of other specs
        setConf("mantle/media-library@scans-at-once", "100")
        const personal = by("CAROL", null, L + "create#MediaLibrary", {libraryName: "Trips", storage: "folder"})
        const start = () => {
            const count = system(() => call(W + "start#MediaScans", {}).startedCount)
            ec.factory.waitWorkerPoolEmpty(100)
            return [count > 0, !!sourceOf(personal.mediaSourceId).lastScanDate].join()
        }
        const set = values =>
            system(() => call("update#" + M + "MediaSource", {mediaSourceId: personal.mediaSourceId, ...values}))
        const due = start()
        set({nextScanDate: null, lastScanDate: null, scanClaimKey: "gone:1", scanClaimDate: new Date(Date.now() - 60000)})
        const running = scan(personal.mediaSourceId, "CAROL", null).reasonCode
        set({scanClaimDate: new Date(Date.now() - 3600000)})
        return {due, running, left: start(), next: sourceOf(personal.mediaSourceId).nextScanDate != null}
    },
    then({due, running, left, next}) {
        due == "true,true"
        running == "running"
        left == "true,true"
        next == true
    }
})

feature("a folder in or around the drive of somebody is not offered, and an offer counts no more when such a drive is made", {
    when() {
        for (const path of ["own/Dan/letter.pdf", "later/new.mkv"])
            ec.resource.getLocationReference("runtime://tmp/spec-media-own/" + path).putText(path)
        const rowsOf = (entity, conditions) =>
            system(() =>
                Array.from(
                    ec.entity
                        .find("moqui.security.user." + entity)
                        .condition(conditions)
                        .list()
                )
            )
        const driveOf = (who, path) =>
            system(() =>
                call("create#moqui.resource.ResourceDrive", {
                    driveId: id("DRIVE_" + who),
                    driveName: who,
                    driveKindEnumId: "RdkShared",
                    rootLocation: "disk://specmediaown2/" + path,
                    ownerUserId: id(who)
                })
            )
        const folders = path =>
            by("FRANK", undefined, L + "get#StorageFolders", {diskRoot: "specmediaown", path}).folderList.map(row =>
                [row.name, row.isSomebodys].join()
            )
        const offer = path =>
            by("FRANK", undefined, L + "offer#MediaSource", {
                diskRoot: "specmediaown",
                path,
                label: "More",
                organizationPartyId: OTHER
            })
        const {mediaSourceOfferId} = offer("later")
        const add = () => code(by("ERIN", OTHER, L + "add#MediaSource", {mediaLibraryId: at.smith, mediaSourceOfferId}))
        const offered = () =>
            by("ERIN", OTHER, L + "get#MediaSourceOffers", {organizationPartyId: OTHER}).offerList.filter(
                row => row.mediaSourceOfferId === mediaSourceOfferId
            ).length
        driveOf("DAN", "own/Dan")
        const refused = [offer("own"), offer("own/Dan")].map(code)
        const listed = [folders("own"), folders("own/Dan")]
        const before = [offered(), add()].join()
        driveOf("CAROL", "later")
        // who offered it and who manages the library are told, once
        for (let i = 0; i < 2; i++) system(() => call(W + "start#MediaScans", {}))
        ec.factory.waitWorkerPoolEmpty(100)
        const told = [
            ["FRANK", "MediaOfferStopped"],
            ["ERIN", "MediaFolderStopped"]
        ].map(([who, topic]) => {
            const ids = rowsOf("NotificationMessageUser", {userId: id(who)}).map(row => row.notificationMessageId)
            return ids.filter(key => rowsOf("NotificationMessage", {notificationMessageId: key})[0].topic === topic).length
        })
        return {refused, listed, before, told, after: offered(), added: add()}
    },
    then({refused, listed, before, told, after, added}) {
        refused == ["FOLDER_OF_SOMEBODY", "FOLDER_OF_SOMEBODY"]
        listed == [["Dan,true"], []]
        before == "1,"
        told == [1, 1]
        after == 0
        added == "OFFER_UNAVAILABLE"
    }
})
