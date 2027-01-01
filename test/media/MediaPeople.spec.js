// Media as people come to a household, change there and go (service/mantle/media/MediaPeople.js, party/HouseholdInvited.js, HouseholdGuests.js,
// HouseholdOutside.js, HouseholdThings.js; mr-home plan/design-media.md §5, §8). Bob and Carol Jones organize Jones Household, where Carol made the library
// Films and Sam is a child. Dan is a guest there, and Erin is of Smith Household, as Bob is too.
// Run: ./moq test mr-mantle --spec MediaPeople
const prefix = "MPE"
const [HOME, OTHER] = [prefix + "_HOME", prefix + "_HOME2"]
const [M, L] = ["mantle.media.", "mantle.media.MediaLibraryServices."]
const [SHARING, PEOPLE] = ["mantle.media.MediaAccessServices.", "mantle.media.MediaPeopleServices."]
const INVITES = "mantle.party.HouseholdInvitationServices."
const OUTSIDE = "mantle.party.HouseholdOutsideServices."
const HOUSEHOLDS = "mantle.party.HouseholdServices."
const FILES = "org.moqui.resource.FileServices."
const Household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const {id, system, make, organization, person, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.MediaPeople", call, login})
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const members = {}
const at = {}

const code = ({error}) => (error ? /\b([A-Z]+_[A-Z_]+):/.exec(error)?.[1] || error : null)
function answered(action) {
    try {
        const out = action() || {}
        return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
    } catch (error) {
        return {error: String(error.message)}
    } finally {
        ec.message.clearErrors()
    }
}
// a service as the user in a household's request, just signed in: its answer, or {error}
const by = (name, service, parameters = {}, home = HOME) =>
    as(name, home, () => {
        signedInAgo(0)
        return answered(() => call(service, parameters))
    })
function done(...asked) {
    const out = by(...asked)
    if (out.error) throw new Error(asked[0] + " " + asked[1] + ": " + out.error)
    return out
}
const joins = (name, home, kind, bundle) => {
    const place = {organizationPartyId: home, partyId: id(name), memberKindEnumId: "Hmk" + kind}
    const {householdMemberId} = Household().join({...place, householdBundleId: prefix + "_" + bundle})
    if (home === HOME) members[name] = householdMemberId
}
const level = (name, target, home = HOME) => by(name, SHARING + "get#MediaAccess", target, home).level
const nowOf = conditions => rows(M + "MediaShare", conditions).filter(row => row.thruDate == null)
const managers = mediaLibraryId =>
    nowOf({mediaLibraryId, permissionEnumId: "MshManage"})
        .map(row => row.userId.replace(prefix + "_", ""))
        .sort()
        .join()
const sourceOf = mediaSourceId => rows(M + "MediaSource", {mediaSourceId})[0]
const itemsOf = mediaLibraryId => rows(M + "MediaItem", {mediaLibraryId, removedDate: null})
const told = (name, topic) =>
    rows("moqui.security.user.NotificationMessageUser", {userId: id(name)}).filter(
        row =>
            rows("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId})[0].topic === topic
    ).length
// The folder of a drive with films in it, connected to a library by whose it is
function connected(name, mediaLibraryId, driveId, path, ...films) {
    const write = () => {
        const [{rootLocation}] = rows("moqui.resource.ResourceDrive", {driveId})
        for (const film of films) ec.resource.getLocationReference(rootLocation + "/" + path + "/" + film).putText(film)
    }
    system(write)
    const {mediaSourceId} = done(name, L + "add#MediaSource", {mediaLibraryId, driveId, path})
    done(name, L + "scan#MediaSource", {mediaSourceId})
    return mediaSourceId
}
const giveBooks = (name, permission) =>
    system(() =>
        make(M + "MediaShare", {mediaLibraryId: id("BOOKS"), userId: id(name), permissionEnumId: "Msh" + permission, fromDate: 0})
    )
const album = (name, owner, organizationPartyId) =>
    system(
        () =>
            make(M + "MediaCollection", {
                collectionTypeEnumId: "MctAlbum",
                collectionName: name,
                ownerUserId: id(owner),
                organizationPartyId
            }).mediaCollectionId
    )
// somebody puts an item into an album
const puts = (name, mediaCollectionId, mediaItemId, itemSeqId = "01") =>
    system(() => make(M + "MediaCollectionItem", {mediaCollectionId, itemSeqId, mediaItemId, addedByUserId: id(name)}))
const givers = mediaCollectionId => rows(M + "MediaCollectionItem", {mediaCollectionId}).map(row => row.givenByUserId)
const adders = mediaCollectionId => rows(M + "MediaCollectionItem", {mediaCollectionId}).map(row => row.addedByUserId)
// Someone's things of Media, as Shared outside or the page of the guest names them
const listed = list =>
    Array.from(list || [])
        .filter(row => /^media:/.test(row.shareKey || row.thingKey))
        .map(row => row.typeText + ": " + row.name + (row.canEnd ? "" : " (told)"))
        .sort()
        .join()
const reached = name =>
    done(name, OUTSIDE + "find#GuestThings", {organizationPartyId: HOME, householdMemberId: members.DAN}).guestList[0].thingList

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER, "Smith Household", true)
            for (const home of [HOME, OTHER]) make("mantle.party.HouseholdProfile", {organizationPartyId: home})
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Media people users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            const bundle = (name, kind, permissions) => {
                const householdBundleId = prefix + "_" + name
                make("mantle.party.HouseholdBundle", {householdBundleId, memberKindEnumId: "Hmk" + kind, description: name})
                for (const userPermissionId of permissions)
                    make("mantle.party.HouseholdBundlePermission", {householdBundleId, userPermissionId})
            }
            const both = ["HOUSEHOLD_VIEW", "HOUSEHOLD_GUEST_INVITE", "MEDIA_LIBRARY_ADD", "MEDIA_SHARE_OUTSIDE"]
            bundle("ORGANIZER", "Member", ["HOUSEHOLD_MEMBER_MANAGE", "HOUSEHOLD_ACCESS_MANAGE", ...both])
            bundle("MEMBER", "Member", both)
            bundle("CHILD", "Child", ["HOUSEHOLD_VIEW"])
            bundle("GUEST", "Guest", [])
            for (const name of ["BOB", "CAROL", "SAM"]) person(name, HOME, [])
            for (const name of ["DAN", "ERIN"]) person(name, "_NA_", [])
            joins("BOB", HOME, "Member", "ORGANIZER")
            joins("CAROL", HOME, "Member", "ORGANIZER")
            joins("SAM", HOME, "Child", "CHILD")
            joins("BOB", OTHER, "Member", "ORGANIZER")
            joins("ERIN", OTHER, "Member", "MEMBER")
        })
        done("BOB", HOUSEHOLDS + "make#SharedThings", {organizationPartyId: HOME})
        const library = (name, libraryName, values) =>
            done(name, L + "create#MediaLibrary", {libraryName, mediaKindEnumId: "MlkVideos", ...values}).mediaLibraryId
        at.films = library("CAROL", "Films", {organizationPartyId: HOME, storage: "folder"})
        at.carols = library("CAROL", "Carol's own")
        at.bobs = library("BOB", "Bob's own")
        at.drive = done("CAROL", FILES + "ensure#PersonalDrive").driveId
        at.album = album("Summer", "CAROL", HOME)
        for (const target of [{mediaLibraryId: at.films}, {mediaLibraryId: at.carols}, {mediaCollectionId: at.album}])
            done("CAROL", SHARING + "share#Media", {...target, withHousehold: true})
    }
})

feature("with the right to share outside a guest is invited to a library or an album one manages, and sees them and no more", {
    when() {
        const keys = ["library:" + at.films, "collection:" + at.album]
        const found = name =>
            Array.from(done(name, INVITES + "find#InvitationThings", {organizationPartyId: HOME}).thingList)
                .filter(row => ["library", "collection"].includes(row.kind))
                .map(row => row.typeText + ": " + row.name)
                .sort()
                .join()
        const invite = (name, thingKeys) =>
            by(name, INVITES + "invite#Person", {
                organizationPartyId: HOME,
                firstName: "Dan",
                lastName: "Jones",
                memberKindEnumId: "HmkGuest",
                householdBundleId: prefix + "_GUEST",
                thingList: thingKeys.map(thingKey => ({thingKey}))
            })
        const out = {found: [found("CAROL"), found("BOB")], refused: keys.map(key => code(invite("BOB", [key])))}
        const {householdInvitationId} = invite("CAROL", keys)
        const {invitationUrl} = done("CAROL", INVITES + "reveal#Link", {
            householdInvitationId,
            baseUrl: "https://home.example.com"
        })
        const holder = (name, service) => {
            if (name) login(id(name))
            else logout()
            try {
                return ec.service
                    .sync()
                    .name(INVITES + service)
                    .parameters({token: invitationUrl.split("/h/")[1]})
                    .call()
            } finally {
                login("john.doe")
            }
        }
        out.said = Array.from(holder(null, "get#InvitationSummary").thingList, row => row.typeText + ": " + row.name).join()
        holder("DAN", "accept#Invitation")
        members.DAN = rows("mantle.party.HouseholdMember", {organizationPartyId: HOME, partyId: id("DAN")})[0].householdMemberId
        const given = nowOf({userId: id("DAN")})
        return {
            ...out,
            given: given.map(row => [row.permissionEnumId, row.mayDownload, row.showLocation].join(" ")),
            levels: [{mediaLibraryId: at.films}, {mediaCollectionId: at.album}, {mediaLibraryId: at.carols}].map(target =>
                level("DAN", target)
            )
        }
    },
    then({found, refused, said, given, levels}) {
        found == ["Album: Summer,Media library: Carol's own,Media library: Films", "Media library: Bob's own"]
        refused == ["THING_UNAVAILABLE", "THING_UNAVAILABLE"]
        said == "Media library: Films,Album: Summer"
        given == ["MshView N N", "MshView N N"]
        levels == [1, 1, 0]
    }
})

feature(
    "what a guest has of Media is told to who gave it, and to an organizer of the household's libraries alone; who gave it ends it",
    {
        when() {
            const key = Array.from(reached("CAROL")).find(row => row.name === "Summer").thingKey
            const lists = ["CAROL", "BOB", "SAM"].map(name => listed(reached(name)))
            const end = (name, thingKey) =>
                code(by(name, OUTSIDE + "end#GuestThing", {organizationPartyId: HOME, householdMemberId: members.DAN, thingKey}))
            return {lists, ended: [end("BOB", key), end("CAROL", key)], level: level("DAN", {mediaCollectionId: at.album})}
        },
        then(it) {
            // Bob sees the films as they are shared with the household
            it.lists == ["Album: Summer,Media library: Films", "Media library: Films (told)", ""]
            it.ended == ["RECORD_UNAVAILABLE", null]
            it.level == 0
        }
    }
)

feature("Shared outside has the own libraries that somebody of another household sees, and ends them", {
    when() {
        const target = {mediaLibraryId: at.bobs}
        const {endOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLastDay.js")
        const thruDate = system(() => endOf("2049-07-04", {ownerUserId: id("BOB")}))
        done("BOB", SHARING + "share#Media", {...target, userId: id("ERIN"), thruDate}, OTHER)
        const list = name => done(name, OUTSIDE + "find#OutsideShares", {organizationPartyId: HOME})
        const {ownList} = list("BOB")
        const {shareKey, untilDay} = Array.from(ownList).find(row => row.shareKey.startsWith("media:"))
        const end = name => code(by(name, OUTSIDE + "end#OutsideShare", {organizationPartyId: HOME, shareKey}))
        const before = level("ERIN", target, OTHER)
        const [carol, bob] = [end("CAROL"), end("BOB")]
        return {
            own: listed(ownList),
            untilDay,
            others: listed(list("CAROL").ownList),
            before,
            ended: [carol, bob],
            after: level("ERIN", target, OTHER)
        }
    },
    then(it) {
        it.own == "Media library: Bob's own"
        it.untilDay == "2049-07-04"
        it.others == ""
        it.before == 1
        it.ended == ["RECORD_UNAVAILABLE", null]
        it.after == 0
    }
})

feature("with a guest's place ends what they had of Media", {
    when() {
        const before = level("DAN", {mediaLibraryId: at.films})
        done("BOB", SHARING + "share#Media", {mediaLibraryId: at.bobs, userId: id("DAN")})
        done("BOB", HOUSEHOLDS + "end#Member", {
            organizationPartyId: HOME,
            householdMemberId: members.DAN,
            endReason: "The visit is over"
        })
        return {before, left: nowOf({userId: id("DAN")}).length}
    },
    then({before, left}) {
        before == 1
        left == 0
    }
})

feature("who is to leave is told of their folders in the household's libraries, and leaves copies in one of them", {
    when() {
        const old = ["Heat (1995).mkv", "Casino (1995).mkv", "Se7en (1995).mkv"]
        at.copied = connected("CAROL", at.films, at.drive, "Old films", ...old)
        at.taken = connected("CAROL", at.films, at.drive, "New films", "Ronin (1998).mkv")
        const {driveId} = rows("mantle.party.HouseholdProfile", {organizationPartyId: HOME})[0]
        at.homes = connected("CAROL", at.films, driveId, "Films", "Alien (1979).mkv")
        at.items = itemsOf(at.films).map(row => row.mediaItemId)
        const folders = name => Array.from(done(name, PEOPLE + "find#LeavingFolders", {organizationPartyId: HOME}).folderList)
        const copy = name => by(name, PEOPLE + "copy#LeavingFolder", {organizationPartyId: HOME, mediaSourceId: at.copied})
        const refused = code(copy("BOB"))
        const list = folders("CAROL").map(row => [row.folderName, row.libraryName, row.fileCount, row.canCopy].join())
        const {copiedCount} = copy("CAROL")
        const [{rootLocation}] = rows("moqui.resource.ResourceDrive", {driveId: at.drive})
        return {
            others: folders("BOB").length,
            refused,
            list: list.sort(),
            copiedCount,
            kept: system(() => ec.resource.getLocationReference(rootLocation + "/Old films/Heat (1995).mkv").getText())
        }
    },
    then(it) {
        it.others == 0
        it.refused == "RECORD_UNAVAILABLE"
        it.list == ["New films,Films,1,true", "Old films,Films,3,true"]
        it.copiedCount == 3
        it.kept == "Heat (1995).mkv"
    }
})

feature("an album that the household is shown stays as a copy of an organizer's, with what is of the household's libraries", {
    when() {
        const films = itemsOf(at.films)
        at.alien = films.find(row => row.title === "Alien").mediaItemId
        puts("CAROL", at.album, at.alien)
        const [{mediaCollectionId, itemCount, canCopy}] = Array.from(
            done("CAROL", PEOPLE + "find#LeavingAlbums", {organizationPartyId: HOME}).albumList
        )
        const target = {
            mediaCollectionId: done("CAROL", PEOPLE + "copy#LeavingAlbum", {organizationPartyId: HOME, mediaCollectionId})
                .mediaCollectionId
        }
        return {
            itemCount,
            canCopy,
            owner: rows(M + "MediaCollection", target)[0].ownerUserId,
            adders: adders(target.mediaCollectionId),
            sam: [level("SAM", target), level("SAM", {mediaCollectionId})],
            left: done("CAROL", PEOPLE + "find#LeavingAlbums", {organizationPartyId: HOME}).albumList.length
        }
    },
    then(it) {
        it.itemCount == 1
        it.canCopy == true
        it.owner == id("BOB")
        it.adders == [id("BOB")]
        it.sam == [1, 0]
        it.left == 0
    }
})

feature("a member manages each library of the household: a child may too, and does not take the last one's right away", {
    when() {
        done("CAROL", SHARING + "share#Media", {mediaLibraryId: at.films, userId: id("SAM"), permissionEnumId: "MshManage"})
        const lowered = by("SAM", SHARING + "share#Media", {mediaLibraryId: at.films, userId: id("CAROL")})
        // nor is the last one's right made to end on a day
        const dated = by("SAM", SHARING + "share#Media", {
            mediaLibraryId: at.films,
            userId: id("CAROL"),
            permissionEnumId: "MshManage",
            thruDate: Date.now() + 86400000
        })
        return {lowered: code(lowered), dated: code(dated), managers: managers(at.films)}
    },
    then({lowered, dated, managers: held}) {
        lowered == "LAST_MANAGER"
        dated == "LAST_MANAGER"
        held == "CAROL,SAM"
    }
})

feature(
    "who leaves takes their own library, album and folder along, and the household keeps its libraries, with an organizer to manage them",
    {
        when() {
            const managed = managers(at.films)
            // Carol put a film into an album of Bob's and one of Erin's, and shares her album with Bob by name
            const albums = ["BOB", "ERIN"].map(name => album("Films of " + name, name))
            for (const mediaCollectionId of albums) puts("CAROL", mediaCollectionId, at.alien)
            done("CAROL", SHARING + "share#Media", {mediaCollectionId: at.album, userId: id("BOB")})
            // and reads a book of the household
            system(() => {
                const mediaLibraryId = id("BOOKS")
                make(M + "MediaLibrary", {
                    mediaLibraryId,
                    libraryName: "Books",
                    mediaKindEnumId: "MlkBooks",
                    organizationPartyId: HOME
                })
                make(M + "MediaItem", {mediaItemId: id("GATE"), mediaLibraryId, itemTypeEnumId: "MitBook", title: "Gate"})
            })
            giveBooks("BOB", "Manage")
            for (const name of ["CAROL", "SAM"]) giveBooks(name, "View")
            const book = (name, home) => code(by(name, M + "MediaBookServices.get#Book", {mediaItemId: id("GATE")}, home))
            const reads = [book("CAROL")]
            done("CAROL", HOUSEHOLDS + "end#Member", {organizationPartyId: HOME, householdMemberId: members.CAROL})
            reads.push(book("CAROL", null), book("SAM"))
            const titles = itemsOf(at.films).filter(
                row => level("BOB", {mediaItemId: row.mediaItemId}) && sourceOf(row.mediaSourceId).statusId === "MsoActive"
            )
            return {
                reads,
                managers: [managed, managers(at.films)],
                adders: albums.map(adders),
                givers: givers(albums[0]),
                album: [level("CAROL", {mediaCollectionId: at.album}, null), level("BOB", {mediaCollectionId: at.album}, OTHER)],
                carol: [{mediaLibraryId: at.films}, {mediaLibraryId: at.carols}].map(target => level("CAROL", target, null)),
                sam: [{mediaLibraryId: at.films}, {mediaLibraryId: at.carols}, {mediaCollectionId: at.album}].map(target =>
                    level("SAM", target)
                ),
                films: titles
                    .map(row => row.title)
                    .sort()
                    .join(),
                states: [at.copied, at.taken, at.homes].map(key => sourceOf(key).statusId),
                message: Array.from(done("BOB", L + "get#MediaLibrary", {mediaLibraryId: at.films}).sourceList).find(
                    row => row.mediaSourceId === at.taken
                ).statusMessage,
                standsFor: sourceOf(at.homes).connectedByUserId,
                told: ["MediaLibraryManager", "MediaSourceProblem"].map(topic => told("BOB", topic))
            }
        },
        then(it) {
            it.managers == ["CAROL,SAM", "BOB,SAM"]
            it.reads == [null, "RECORD_UNAVAILABLE", null]
            // Bob may add to the library, and Erin may not
            it.adders == [[id("BOB")], []]
            // whose it was says still what a guest of Bob's sees of it
            it.givers == [id("CAROL")]
            it.album == [3, 1]
            it.carol == [0, 3]
            it.sam == [3, 0, 0]
            it.films == "Alien,Casino,Heat,Se7en"
            it.states == ["MsoDisconnected", "MsoDisconnected", "MsoActive"]
            it.message.startsWith("This folder went with CAROL ")
            it.standsFor == id("BOB")
            it.told == [1, 1]
        }
    }
)

feature("once the last manager's share ran out an organizer has the library, and its drive says nothing of it by its name", {
    when() {
        const library = {mediaLibraryId: at.films}
        const {driveId} = rows(M + "MediaSource", library).find(
            row => ![at.copied, at.taken, at.homes].includes(row.mediaSourceId)
        )
        system(() => {
            for (const {mediaShareId} of nowOf({...library, userId: id("BOB")}))
                call("update#" + M + "MediaShare", {mediaShareId, thruDate: Date.now() - 1000})
            call("update#moqui.resource.ResourceDrive", {driveId, driveName: "Films"})
            call(M + "MediaWorkServices.clean#MediaCatalog", {})
        })
        return {managers: managers(at.films), driveName: rows("moqui.resource.ResourceDrive", {driveId})[0].driveName}
    },
    then(it) {
        it.managers == "BOB,SAM"
        it.driveName == "Media library " + at.films
    }
})

feature("copies of the files of a folder that went with somebody take its items back", {
    when() {
        const [source] = rows(M + "MediaSource", {mediaLibraryId: at.films}).filter(
            row => row.statusId === "MsoActive" && row.mediaSourceId !== at.homes
        )
        const ronin = () => itemsOf(at.films).filter(row => row.title === "Ronin")
        const before = ronin()[0]
        system(() => {
            const [{rootLocation}] = rows("moqui.resource.ResourceDrive", {driveId: source.driveId})
            ec.resource.getLocationReference(rootLocation + "/Ronin (1998).mkv").putText("Ronin (1998).mkv")
        })
        // to who only sees the library
        done("BOB", SHARING + "share#Media", {mediaLibraryId: at.films, userId: id("SAM")})
        const hidden = level("SAM", {mediaItemId: before.mediaItemId})
        done("BOB", L + "scan#MediaSource", {mediaSourceId: source.mediaSourceId})
        return {hidden, count: ronin().length, shown: level("SAM", {mediaItemId: before.mediaItemId})}
    },
    then({hidden, count, shown}) {
        hidden == 0
        count == 1
        shown == 1
    }
})

feature("a child's library is closed to who organizes the household, and stays the child's once they are grown up", {
    when() {
        const {mediaLibraryId} = done("SAM", L + "create#MediaLibrary", {libraryName: "Sam's own"})
        const target = {mediaLibraryId}
        const refused = code(by("SAM", L + "create#MediaLibrary", {libraryName: "Ours", organizationPartyId: HOME}))
        const found = as("BOB", HOME, () =>
            ec.entity
                .find(M + "MediaLibrary")
                .condition(target)
                .count()
        )
        done("SAM", SHARING + "share#Media", {...target, userId: id("BOB")})
        const kinds = {memberKindEnumId: "HmkMember", householdBundleId: prefix + "_MEMBER"}
        const changed = done("BOB", HOUSEHOLDS + "change#MemberKind", {
            organizationPartyId: HOME,
            householdMemberId: members.SAM,
            ...kinds
        })
        members.SAM = changed.householdMemberId
        return {refused, found: Number(found), sam: level("SAM", target), bob: level("BOB", target)}
    },
    then(it) {
        it.refused == "PERMISSION_DENIED"
        it.found == 0
        it.sam == 3
        it.bob == 1
    }
})

feature(
    "a copied album is an organizer's who may add to the libraries of its items, or has what one of them can show the household",
    {
        when() {
            const {driveId} = done("BOB", FILES + "ensure#PersonalDrive")
            system(() => {
                for (const name of ["FAY", "GIL"]) {
                    person(name, HOME, [])
                    joins(name, HOME, "Member", "ORGANIZER")
                }
            })
            // a library that one of them alone may add to, and nobody else is shown
            const itemsFor = (name, ...films) => {
                const values = {
                    libraryName: "With " + name,
                    mediaKindEnumId: "MlkVideos",
                    organizationPartyId: HOME,
                    storage: "folder"
                }
                const {mediaLibraryId} = done("BOB", L + "create#MediaLibrary", values)
                done("BOB", SHARING + "share#Media", {mediaLibraryId, userId: id(name), permissionEnumId: "MshContribute"})
                connected("BOB", mediaLibraryId, driveId, "With " + name, ...films)
                return itemsOf(mediaLibraryId).map(row => row.mediaItemId)
            }
            const ofFay = itemsFor("FAY", "Speed (1994).mkv")
            const ofGil = itemsFor("GIL", "Twister (1996).mkv", "Fargo (1996).mkv")
            const albums = [ofFay, ofGil, ofFay.concat(ofGil)].map((items, index) => {
                const mediaCollectionId = album("Copied " + index, "BOB", HOME)
                items.forEach((mediaItemId, at) => puts("BOB", mediaCollectionId, mediaItemId, "0" + (at + 1)))
                done("BOB", SHARING + "share#Media", {mediaCollectionId, withHousehold: true})
                return mediaCollectionId
            })
            const {albumList} = done("BOB", PEOPLE + "find#LeavingAlbums", {organizationPartyId: HOME})
            const copies = albums.map(asked => {
                const said = Array.from(albumList).find(row => row.mediaCollectionId === asked).itemCount
                const {mediaCollectionId} = done("BOB", PEOPLE + "copy#LeavingAlbum", {
                    organizationPartyId: HOME,
                    mediaCollectionId: asked
                })
                const items = rows(M + "MediaCollectionItem", {mediaCollectionId})
                const seen = items.filter(({mediaItemId}) => level("SAM", {mediaItemId}) === 1)
                const [{ownerUserId}] = rows(M + "MediaCollection", {mediaCollectionId})
                return [ownerUserId, said, items.length, seen.length].join()
            })
            return {copies}
        },
        then({copies}) {
            copies == [id("FAY") + ",1,1,1", id("GIL") + ",2,2,2", id("GIL") + ",2,2,2"]
        }
    }
)

feature("a member who becomes a guest keeps what they shared of Media there", {
    when() {
        const mediaCollectionId = album("Fay's", "FAY", HOME)
        done("FAY", SHARING + "share#Media", {mediaCollectionId, withHousehold: true})
        done("BOB", HOUSEHOLDS + "change#MemberKind", {
            organizationPartyId: HOME,
            householdMemberId: members.FAY,
            memberKindEnumId: "HmkGuest",
            householdBundleId: prefix + "_GUEST"
        })
        const target = {mediaCollectionId}
        return {
            of: rows(M + "MediaCollection", target)[0].organizationPartyId,
            levels: ["FAY", "SAM"].map(name => level(name, target))
        }
    },
    then({of, levels}) {
        of == HOME
        levels == [3, 1]
    }
})
