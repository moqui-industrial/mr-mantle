// What a person may do with a library, an item and a file, and sharing them (service/mantle/media/MediaAccess.js, MediaShares.js, MediaBytes.js, MediaDrives.js,
// party/HouseholdFiles.js; mr-home plan/design-media.md §8). FAMILY is a library of Jones Household on a drive of its own, which Bob manages; CAROLS is Carol's.
// Run: ./moq test mr-mantle --spec MediaAccess
const prefix = "MAC"
const {HOME, OTHER, GROUP, id, system, make, as, people, library, share, item, source, file, libraryOf, itemOf, by, M} =
    ec.resource.script("component://mr-mantle/test/media/MediaFixture.js").fixture({prefix, call, login})
const DRIVE_ACCESS = "org.moqui.resource.FileServices.get#DriveAccess"
const code = answer => /\b([A-Z]+_[A-Z_]+):/.exec(answer.error || "")?.[1] || answer.error
const drives = {}
// [level, may download, may see the place] of one thing
const what = (name, home, target) => {
    const out = by(name, home, "MediaAccessServices.get#MediaAccess", target)
    return [out.level, out.mayDownload, out.maySeeLocation].join()
}
const giveIn = (home, name, target, more) => by(name, home, "MediaAccessServices.share#Media", {...target, ...more})
const give = (...asked) => giveIn(HOME, ...asked)
// The level at a path of a drive, asked as the files, WebDAV and SFTP ask, and whether the drive is named with it
const level = (name, home, path, drive = "FAMILY") =>
    as(name, home, () => {
        const out = call(DRIVE_ACCESS, {driveId: drives[drive], path})
        return [out.level, out.canWrite, !!out.drive].join()
    })
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            people()
            library("FAMILY", {organizationPartyId: HOME})
            library("CAROLS", {ownerUserId: id("CAROL")})
            share(libraryOf("FAMILY"), "BOB", "Manage")
        })
        drives.FAMILY = by("BOB", HOME, "MediaLibraryServices.create#LibraryDrive", {
            organizationPartyId: HOME,
            driveName: "Family photos"
        }).driveId
        system(() => {
            source("FAMILY", "FAMILY", drives.FAMILY)
            for (const name of ["LAKE", "HILL"]) {
                item(name, "FAMILY")
                file(name, "FAMILY", drives.FAMILY, "2026/" + name + ".jpg")
            }
            item("GATE", "FAMILY", {itemTypeEnumId: "MitBook"})
            file("GATE", "FAMILY", drives.FAMILY, "books/gate.epub", {contentType: "application/epub+zip"})
            item("CAROLS1", "CAROLS")
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a drive that Media makes is nobody's, and who may make a library makes it", {
    when() {
        const make = name =>
            by(name, HOME, "MediaLibraryServices.create#LibraryDrive", {organizationPartyId: HOME, driveName: "Films"})
        const drive = system(() => ec.entity.find("moqui.resource.ResourceDrive").condition({driveId: drives.FAMILY}).one())
        const listed = as("BOB", HOME, () =>
            Array.from(call("org.moqui.resource.FileServices.get#UserDrives", {}).driveList, row => row.driveId).includes(
                drives.FAMILY
            )
        )
        return {
            refused: code(make("CAROL")),
            ownerUserId: drive.ownerUserId,
            listed,
            whole: [HOME, undefined].map(home => level("BOB", home, null))
        }
    },
    then({refused, ownerUserId, listed, whole}) {
        refused == "PERMISSION_DENIED"
        ownerUserId == null
        listed == false
        // the library's shares open its files, and never the drive
        whole == ["0,false,false", "0,false,true"]
    }
})

feature("a library is shared by who manages it, with people of the household or all of it", {
    when() {
        const carol = {userId: id("CAROL")}
        return {
            none: what("CAROL", HOME, libraryOf("FAMILY")),
            byOthers: code(give("CAROL", libraryOf("FAMILY"), {withHousehold: true})),
            outside: give("BOB", libraryOf("FAMILY"), {userId: id("ERIN")}).error,
            business: code(giveIn(undefined, "CAROL", libraryOf("CAROLS"), {userId: id("BOB")})),
            own: code(give("BOB", libraryOf("FAMILY"), {userId: id("BOB")})),
            all: !!give("BOB", libraryOf("FAMILY"), {withHousehold: true}).mediaShareId,
            seen: what("SAM", HOME, libraryOf("FAMILY")),
            // the share with Carol gives more, and one that changes takes the place of the one before
            more: [
                give("BOB", libraryOf("FAMILY"), {...carol, permissionEnumId: "MshContribute"}),
                what("CAROL", HOME, libraryOf("FAMILY"))
            ][1],
            less: [give("BOB", libraryOf("FAMILY"), {...carol, mayDownload: true}), what("CAROL", HOME, libraryOf("FAMILY"))][1],
            shares: by("BOB", HOME, "MediaAccessServices.get#MediaShares", libraryOf("FAMILY"))
                .shareList.map(row => row.withKind)
                .sort()
                .join(),
            listed: code(by("CAROL", HOME, "MediaAccessServices.get#MediaShares", libraryOf("FAMILY")))
        }
    },
    then({none, byOthers, outside, business, own, all, seen, more, less, shares, listed}) {
        none == "0,false,false"
        byOthers == "RECORD_UNAVAILABLE"
        !!outside
        business == "NO_HOUSEHOLD"
        own == "OWN_SHARE"
        all
        seen == "1,false,false"
        more == "2,true,true"
        less == "1,true,false"
        shares == "household,person,person"
        listed == "RECORD_UNAVAILABLE"
    }
})

feature("a guest is shared with by who may share outside, to see, and an organizer sees nothing of a member's own", {
    when() {
        const dan = {userId: id("DAN")}
        const byCarol = code(give("CAROL", itemOf("CAROLS1"), dan))
        const changes = code(give("BOB", libraryOf("FAMILY"), {...dan, permissionEnumId: "MshManage"}))
        const {mediaShareId} = give("BOB", itemOf("LAKE"), {...dan, mayDownload: true, showLocation: true})
        const seen = ["LAKE", "HILL"].map(name => what("DAN", HOME, itemOf(name)))
        const incoming = by("DAN", HOME, "MediaAccessServices.get#MediaShares").incomingList.map(row => row.targetName)
        const asked = parameters => by("BOB", HOME, "MediaAccessServices.get#MediaAccess", {...itemOf("LAKE"), ...parameters})
        const another = asked({userId: id("DAN")}).error
        const checked = system(
            () => call("mantle.media.MediaAccessServices.get#MediaAccess", {...itemOf("LAKE"), userId: id("DAN")}).level
        )
        by("DAN", HOME, "MediaAccessServices.end#MediaShare", {mediaShareId})
        return {
            byCarol,
            changes,
            seen,
            incoming,
            another,
            checked,
            ended: what("DAN", HOME, itemOf("LAKE")),
            organizer: [libraryOf("CAROLS"), itemOf("CAROLS1")].map(target => what("BOB", HOME, target)),
            list: by("CAROL", HOME, "MediaAccessServices.get#MediaAccess", {mediaItemIdList: ["CAROLS1", "HILL", "NONE"].map(id)})
                .accessList.map(row => row.level)
                .join()
        }
    },
    then({byCarol, changes, seen, incoming, another, checked, ended, organizer, list}) {
        byCarol == "PERMISSION_DENIED"
        changes == "GUEST_SEES"
        seen == ["1,true,true", "0,false,false"]
        incoming == ["LAKE"]
        !!another
        checked == 1
        ended == "0,false,false"
        organizer == ["0,false,false", "0,false,false"]
        list == "3,1,0"
    }
})

feature("a share opens the file at its path in the drive when it gives the original with its place, and nothing beside it", {
    when() {
        const at = name => "2026/" + name + ".jpg"
        const paths = name => ["LAKE", "HILL"].map(file => level(name, HOME, at(file)))
        const hidden = give("BOB", itemOf("LAKE"), {userId: id("DAN"), mayDownload: true}).mediaShareId && paths("DAN")
        const {mediaShareId} = give("BOB", itemOf("LAKE"), {userId: id("DAN"), mayDownload: true, showLocation: true})
        const open = paths("DAN")
        const others = {
            // WebDAV and SFTP name no household
            business: level("DAN", undefined, at("LAKE")),
            folder: level("DAN", HOME, "2026"),
            trash: level("DAN", HOME, ".trash/" + at("LAKE")),
            manager: level("BOB", HOME, at("HILL")),
            elsewhere: level("ERIN", OTHER, at("LAKE")),
            // as the system asks for somebody else
            asked: system(() => call(DRIVE_ACCESS, {driveId: drives.FAMILY, path: at("LAKE"), userId: id("DAN")}).level)
        }
        by("BOB", HOME, "MediaAccessServices.end#MediaShare", {mediaShareId})
        // a book to read, and not to save
        const book = [{showLocation: true}, {showLocation: true, mayDownload: true}].map(more => {
            const share = give("BOB", itemOf("GATE"), {userId: id("DAN"), ...more})
            const found = level("DAN", HOME, "books/gate.epub")
            by("BOB", HOME, "MediaAccessServices.end#MediaShare", {mediaShareId: share.mediaShareId})
            return found
        })
        return {hidden, open, ...others, book, ended: paths("DAN")}
    },
    then({hidden, open, book, business, folder, trash, manager, elsewhere, asked, ended}) {
        hidden == ["0,false,false", "0,false,false"]
        open == ["1,false,true", "0,false,false"]
        business == "1,false,true"
        folder == "0,false,false"
        trash == "0,false,false"
        // never above view: files are added by Media's own services
        manager == "1,false,true"
        elsewhere == "0,false,false"
        asked == 1
        book == ["0,false,false", "1,false,true"]
        ended == ["0,false,false", "0,false,false"]
    }
})

feature("who sees a library is said with the people of the drive its files are in", {
    when() {
        const driveId = system(() => {
            const {driveId} = call("org.moqui.resource.FileServices.ensure#PersonalDrive", {userId: id("CAROL")})
            source("CAROLS", "CAROLS", driveId, {path: "Media", connectedByUserId: id("CAROL")})
            return driveId
        })
        const before = by("CAROL", HOME, "MediaAccessServices.get#MediaAudience", libraryOf("CAROLS")).audienceEnumId
        system(() =>
            make("moqui.resource.ResourceDriveMember", {driveId, userId: id("SAM"), permissionEnumId: "RdpView", fromDate: 0})
        )
        return {
            before,
            after: by("CAROL", HOME, "MediaAccessServices.get#MediaAudience", libraryOf("CAROLS")),
            family: by("BOB", HOME, "MediaAccessServices.get#MediaAudience", itemOf("LAKE"))
        }
    },
    then({before, after, family}) {
        before == "HhaPrivate"
        after.audienceEnumId == "HhaChosen"
        after.driveList.length == 1 && after.driveList[0].nameList[0].startsWith("SAM")
        family.audienceEnumId == "HhaHousehold"
        family.shareList.every(row => row.via === "library")
    }
})

feature("a file is sent by its revision to who sees it: a photo as it is, or without what it says of itself", {
    when() {
        const {location, tag, size, wordsTag} = system(() => {
            const {rootLocation} = ec.entity.find("moqui.resource.ResourceDrive").condition({driveId: drives.FAMILY}).one()
            const location = rootLocation + "/2026/Shore.png"
            ec.resource.getLocationReference(location).putBytes(StringUtilities.base64Decode(PNG))
            const {versionName} = ec.resource.getLastChange(location)
            const {tag, size} = ec.resource.getContentAddress(location + "#" + versionName)
            item("SHORE", "FAMILY")
            const values = {versionName, contentTag: tag, fileSize: size, contentType: "image/png"}
            file("SHORE", "FAMILY", drives.FAMILY, "2026/Shore.png", values)
            item("FILM", "FAMILY", {itemTypeEnumId: "MitVideo"})
            const shore = "2026/Shore.png"
            file("FILM", "FAMILY", drives.FAMILY, shore, {...values, pathHash: "FILM", contentType: "video/mp4"})
            // the subtitles of the film
            const words = rootLocation + "/2026/Shore.vtt"
            ec.resource.getLocationReference(words).putText("WEBVTT\n\n00:01.000 --> 00:03.000\nThe shore at 7.30\n")
            const lines = {versionName: ec.resource.getLastChange(words).versionName, contentType: "text/vtt"}
            const address = ec.resource.getContentAddress(words + "#" + lines.versionName)
            Object.assign(lines, {contentTag: address.tag, fileSize: address.size})
            item("WORDS", "FAMILY")
            file("WORDS", "FAMILY", drives.FAMILY, "2026/Shore.vtt", lines)
            // a recording, and rows that the storage does not bear out
            for (const [name, path, more] of [
                ["VOICE", shore, {contentType: "audio/mp4"}],
                ["GONE", "2026/Gone.png", {}],
                ["OLD", shore, {contentTag: "sha256-old"}],
                ["BARE", shore, {versionName: null}],
                ["LEFT", shore, {statusId: "MfilLeftOut"}]
            ]) {
                item(name, "FAMILY")
                file(name, "FAMILY", drives.FAMILY, path, {...values, pathHash: name, ...more})
            }
            return {location: location + "#" + versionName, tag, size, wordsTag: address.tag}
        })
        const openIn = (home, name, more = {}, fileName = "SHORE") =>
            by(name, home, "MediaItemServices.open#MediaFile", {mediaFileId: id(fileName), revision: tag, ...more})
        const open = (...asked) => openIn(HOME, ...asked)
        // with room for no copy, whether a media helper is there or not
        const played = fileName =>
            withConf("media/plain-copies@max-mb", "0", () =>
                ["BOB", "CAROL"].map(name => open(name, {}, fileName).reasonCode)
            )
        const [plain, again] = [open("CAROL"), open("CAROL", {download: true})]
        return {
            location,
            size,
            manager: open("BOB"),
            plain,
            again,
            film: played("FILM"),
            // the text of a film that somebody published, and what a camera may have written beside a photo
            words: ["MlkVideos", "MlkPhotos"].map(mediaKindEnumId => {
                system(() => ec.entity.makeValue("mantle.media.MediaLibrary").setAll({mediaLibraryId: id("FAMILY"), mediaKindEnumId}).update())
                const {fileName, reasonCode} = open("CAROL", {revision: wordsTag}, "WORDS")
                return fileName || reasonCode
            }),
            // of a file on a disk the address says neither its size nor its time
            onDisk: ec.resource
                .script("component://mr-mantle/service/mantle/media/MediaBytes.js")
                .revisionOf({contentTag: "disk-68-1700000000000000000"}),
            // Sam sees the library and may not download
            sam: [open("SAM"), open("SAM", {download: true})].map(out => out.reasonCode),
            changed: open("BOB", {revision: "other"}).reasonCode,
            // for who has a copy and for who has the original
            replaced: ["CAROL", "BOB"].map(name => open(name, {revision: "sha256-old"}, "OLD").reasonCode),
            absent: ["GONE", "BARE", "LEFT"].flatMap(fileName =>
                ["CAROL", "BOB"].map(name => open(name, {}, fileName).reasonCode)
            ),
            voice: played("VOICE"),
            others: [openIn(OTHER, "ERIN"), open("BOB", {}, "NONE")].map(out => out.reasonCode),
            anywhere: openIn(undefined, "BOB").location
        }
    },
    then({location, size, manager, plain, again, film, words, onDisk, sam, changed, replaced, absent, voice, others, anywhere}) {
        manager.location == location
        manager.fileSize == size
        manager.fileName == "Shore.png"
        !!plain.location && plain.location !== location && plain.reasonCode == null
        again.location == plain.location && again.inline == false
        film == [null, "noCopy"]
        words == ["Shore.vtt", "noCopy"]
        onDisk.startsWith("file-") && onDisk.length === 37 && !onDisk.includes("17000")
        sam == ["notFound", "notFound"]
        changed == "changed"
        replaced == ["changed", "changed"]
        absent.every(reasonCode => reasonCode === "notFound")
        voice == [null, "noCopy"]
        others == ["notFound", "notFound"]
        anywhere == location
    }
})

feature("a source counts while who connected it has its folder in Files, or while its offer is in effect", {
    when() {
        const path = "Trip/Boat.jpg"
        system(() => {
            const {driveId} = call("org.moqui.resource.FileServices.create#Drive", {driveName: "Bob's disk"})
            drives.LENT = driveId
            call("update#moqui.resource.ResourceDrive", {driveId, ownerUserId: id("BOB")})
            make("moqui.resource.ResourceDriveMember", {
                driveId,
                userId: id("CAROL"),
                permissionEnumId: "RdpManage",
                fromDate: 0
            })
            library("LENT", {ownerUserId: id("CAROL")})
            source("LENT", "LENT", driveId, {path: "Trip", connectedByUserId: id("CAROL")})
            item("BOAT", "LENT", {mediaSourceId: id("LENT")})
            file("BOAT", "LENT", driveId, path)
            share(libraryOf("LENT"), "SAM", "View", {mayDownload: "Y", showLocation: "Y"})
            // storage that is offered to the household
            make(M + "MediaSourceOffer", {
                mediaSourceOfferId: id("OFFER"),
                driveId,
                path: "Films",
                label: "Video disk",
                organizationPartyId: HOME,
                fromDate: 0
            })
            source("OFFERED", "FAMILY", driveId, {path: "Films", mediaSourceOfferId: id("OFFER")})
            item("REEL", "FAMILY", {mediaSourceId: id("OFFERED")})
            file("REEL", "OFFERED", driveId, "Films/Reel.jpg")
        })
        const boat = () => [
            what("SAM", HOME, {mediaFileId: id("BOAT")}),
            what("SAM", HOME, itemOf("BOAT")),
            level("SAM", HOME, path, "LENT"),
            what("CAROL", HOME, {mediaFileId: id("BOAT")}),
            what("CAROL", HOME, itemOf("BOAT"))
        ]
        const reel = () => what("BOB", HOME, {mediaFileId: id("REEL")})
        const lent = boat()
        system(() => {
            const member = ec.entity
                .find("moqui.resource.ResourceDriveMember")
                .condition({driveId: drives.LENT, userId: id("CAROL")})
                .one()
            call("update#moqui.resource.ResourceDriveMember", {...member.getMap(), thruDate: 1})
        })
        const taken = boat()
        system(() => {
            login(id("BOB"))
            const shared = {driveId: drives.LENT, path: "Trip", isDirectory: "Y", isLink: "N", userId: id("CAROL")}
            make("moqui.resource.ResourceShare", {...shared, permissionEnumId: "RspEdit", createdByUserId: id("BOB")})
            login("john.doe")
        })
        const shared = boat()
        const offered = reel()
        system(() => call("update#" + M + "MediaSourceOffer", {mediaSourceOfferId: id("OFFER"), thruDate: 1}))
        return {lent, taken, shared, offered, ended: reel()}
    },
    then({lent, taken, shared, offered, ended}) {
        lent == ["1,true,true", "1,true,true", "1,false,true", "3,true,true", "3,true,true"]
        // the item stays for who manages the library, without its file
        // (the request knows the drive of somebody of the household, and gives nothing of it)
        taken == ["0,false,false", "0,false,false", "0,false,true", "0,false,false", "3,true,true"]
        shared == lent
        offered == "3,true,true"
        ended == "0,false,false"
    }
})

feature("a service that shares without authorization is held to the household, and each shares an item for themselves", {
    when() {
        const unheld = whom =>
            as("BOB", HOME, () => {
                const was = ec.artifactExecution.disableAuthz()
                try {
                    return call("mantle.media.MediaAccessServices.share#Media", {...libraryOf("FAMILY"), ...whom}).mediaShareId
                } catch (error) {
                    return code({error: String(error.message)})
                } finally {
                    ec.message.clearErrors()
                    if (!was) ec.artifactExecution.enableAuthz()
                }
            })
        const sam = {userId: id("SAM")}
        const outside = [{userGroupId: "ALL_USERS"}, {userGroupId: OTHER + "_ALL"}, {userId: id("ERIN")}].map(unheld)
        give("BOB", libraryOf("FAMILY"), {userId: id("CAROL"), permissionEnumId: "MshContribute"})
        const {mediaShareId} = give("BOB", itemOf("LAKE"), {...sam, mayDownload: true, showLocation: true})
        const carols = give("CAROL", itemOf("LAKE"), sam).mediaShareId
        const ends = code(by("CAROL", HOME, "MediaAccessServices.end#MediaShare", {mediaShareId}))
        return {outside, isAnother: !!carols && carols !== mediaShareId, ends, seen: what("SAM", HOME, itemOf("LAKE"))}
    },
    then({outside, isAnother, ends, seen}) {
        outside == ["PERSON_UNAVAILABLE", "PERSON_UNAVAILABLE", "PERSON_UNAVAILABLE"]
        isAnother
        ends == "RECORD_UNAVAILABLE"
        seen == "1,true,true"
    }
})

feature("who sees a track is told with its album's shares, and of an album of somebody else only that there are others", {
    when() {
        system(() => {
            item("RECORD", "CAROLS", {itemTypeEnumId: "MitMusicAlbum"})
            item("TRACK", "CAROLS", {itemTypeEnumId: "MitTrack", parentItemId: id("RECORD")})
            const collection = {mediaCollectionId: id("OWN"), collectionTypeEnumId: "MctAlbum", collectionName: "Own"}
            make(M + "MediaCollection", {...collection, ownerUserId: id("BOB"), organizationPartyId: HOME})
            const place = {mediaCollectionId: id("OWN"), itemSeqId: "01", addedByUserId: id("BOB")}
            make(M + "MediaCollectionItem", {...place, ...itemOf("HILL")})
            share({mediaCollectionId: id("OWN")}, "SAM")
        })
        give("CAROL", itemOf("RECORD"), {userId: id("SAM")})
        const audience = (name, target) => {
            const out = by(name, HOME, "MediaAccessServices.get#MediaAudience", target)
            return [
                out.shareList
                    .map(row => row.via)
                    .filter(via => via !== "library")
                    .join(),
                out.hasOthers,
                out.audienceEnumId
            ].join()
        }
        return {
            track: audience("CAROL", itemOf("TRACK")),
            manager: audience("BOB", itemOf("HILL")),
            contributor: audience("CAROL", itemOf("HILL"))
        }
    },
    then({track, manager, contributor}) {
        track == "album,false,HhaChosen"
        manager == "collection,false,HhaHousehold"
        contributor == ",true,HhaHousehold"
    }
})
