// What a person may do with a library, an item and a file, and sharing them (service/mantle/media/MediaAccess.js, MediaShares.js, MediaBytes.js, MediaDrives.js,
// party/HouseholdFiles.js; mr-home plan/design-media.md §8). FAMILY is a library of Jones Household on a drive of its own, which Bob manages; CAROLS is Carol's.
// Run: ./moq test mr-mantle --spec MediaAccess
const prefix = "MAC"
const {HOME, OTHER, GROUP, id, system, make, as, people, library, share, item, source, file, libraryOf, itemOf, by, M} =
    ec.resource.script("component://mr-mantle/test/media/MediaFixture.js").fixture({prefix, call, login})
const Media = () => ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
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
        Media().forget()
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
        return {hidden, open, ...others, ended: paths("DAN")}
    },
    then({hidden, open, business, folder, trash, manager, elsewhere, asked, ended}) {
        hidden == ["0,false,false", "0,false,false"]
        open == ["1,false,true", "0,false,false"]
        business == "1,false,true"
        folder == "0,false,false"
        trash == "0,false,false"
        // never above view: files are added by Media's own services
        manager == "1,false,true"
        elsewhere == "0,false,false"
        asked == 1
        ended == ["0,false,false", "0,false,false"]
    }
})

feature("who sees a library is said with the people of the drive its files are in", {
    when() {
        const driveId = system(() => {
            const {driveId} = call("org.moqui.resource.FileServices.ensure#PersonalDrive", {userId: id("CAROL")})
            source("CAROLS", "CAROLS", driveId, {path: "Media"})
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
        const {location, tag, size} = system(() => {
            const {rootLocation} = ec.entity.find("moqui.resource.ResourceDrive").condition({driveId: drives.FAMILY}).one()
            const location = rootLocation + "/2026/Shore.png"
            ec.resource.getLocationReference(location).putBytes(StringUtilities.base64Decode(PNG))
            const {versionName} = ec.resource.getLastChange(location)
            const {tag, size} = ec.resource.getContentAddress(location + "#" + versionName)
            item("SHORE", "FAMILY")
            const values = {versionName, contentTag: tag, fileSize: size, contentType: "image/png"}
            file("SHORE", "FAMILY", drives.FAMILY, "2026/Shore.png", values)
            item("FILM", "FAMILY", {itemTypeEnumId: "MitVideo"})
            file("FILM", "FAMILY", drives.FAMILY, "2026/Film.mp4", {...values, contentType: "video/mp4"})
            return {location: location + "#" + versionName, tag, size}
        })
        const openIn = (home, name, more = {}, fileName = "SHORE") =>
            by(name, home, "MediaItemServices.open#MediaFile", {mediaFileId: id(fileName), revision: tag, ...more})
        const open = (...asked) => openIn(HOME, ...asked)
        const [plain, again] = [open("CAROL"), open("CAROL", {download: true})]
        return {
            location,
            size,
            manager: open("BOB"),
            plain,
            again,
            film: ["BOB", "CAROL"].map(name => open(name, {}, "FILM").reasonCode),
            // Sam sees the library and may not download
            sam: [open("SAM"), open("SAM", {download: true})].map(out => out.reasonCode),
            changed: open("BOB", {revision: "other"}).reasonCode,
            others: [openIn(OTHER, "ERIN"), open("BOB", {}, "NONE")].map(out => out.reasonCode),
            anywhere: openIn(undefined, "BOB").location
        }
    },
    then({location, size, manager, plain, again, film, sam, changed, others, anywhere}) {
        manager.location == location
        manager.fileSize == size
        manager.fileName == "Shore.png"
        !!plain.location && plain.location !== location && plain.reasonCode == null
        again.location == plain.location && again.inline == false
        film == [null, "notFound"]
        sam == ["notFound", "notFound"]
        changed == "changed"
        others == ["notFound", "notFound"]
        anywhere == location
    }
})
