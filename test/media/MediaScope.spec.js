// Whose libraries, items and albums a user finds (service/mantle/media/MediaScope.js, MediaAccess.js; mr-home plan/design-media.md §3, §8): by the filter of a find,
// by the condition of a service's own and for each row, which agree. FAMILY is shared with all of Jones Household, PICKED with Carol alone, BOBS and CAROLS are
// their own, and SMITHS is another household's.
// Run: ./moq test mr-mantle --spec MediaScope
const prefix = "MSC"
const {HOME, OTHER, GROUP, id, system, make, as, people, library, share, item, source, file, libraryOf, itemOf, collectionOf, M} =
    ec.resource.script("component://mr-mantle/test/media/MediaFixture.js").fixture({prefix, call, login})
const Scope = () => ec.resource.script("component://mr-mantle/service/mantle/media/MediaScope.js")
const Media = () => ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const short = value => value.substring(prefix.length + 1)
const KINDS = {
    MediaLibrary: ["mediaLibraryId", (ask, rows) => rows.filter(row => ask.library(row).level)],
    MediaItem: ["mediaItemId", (ask, rows) => rows.filter(row => ask.items(rows).get(row.mediaItemId).level)],
    MediaCollection: ["mediaCollectionId", (ask, rows) => rows.filter(row => ask.collection(row).level)]
}
// what the user finds of a kind: one answer when the three ways agree, else each
function finds(kind) {
    const [key, seen] = KINDS[kind]
    const names = rows =>
        Array.from(rows, row => row[key])
            .filter(value => value.startsWith(prefix + "_"))
            .map(short)
            .sort()
            .join()
    const all = query => query.orderBy(key).list()
    const filtered = names(all(ec.entity.find(M + kind)))
    const asked = names(
        all(
            ec.entity
                .find(M + kind)
                .condition(Scope().condition(kind))
                .disableAuthz()
        )
    )
    const mine = ec.entity.find(M + kind).condition(ec.entity.conditionFactory.makeCondition(key, "like", prefix + "%"))
    const single = names(seen(Media().reader(), Array.from(all(mine.disableAuthz()))))
    return filtered === asked && asked === single ? filtered : {filtered, asked, single}
}
const libraries = () => finds("MediaLibrary")
const items = () => finds("MediaItem")
const count = entity => Number(ec.entity.find(M + entity).count())

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            people()
            library("BOBS", {ownerUserId: id("BOB")})
            library("CAROLS", {ownerUserId: id("CAROL")})
            library("FAMILY", {organizationPartyId: HOME})
            library("PICKED", {organizationPartyId: HOME})
            library("SMITHS", {organizationPartyId: OTHER})
            share(libraryOf("FAMILY"), GROUP)
            for (const name of ["FAMILY", "PICKED"]) share(libraryOf(name), "BOB", "Manage")
            share(libraryOf("PICKED"), "CAROL")
            share(libraryOf("SMITHS"), OTHER + "_ALL")
            for (const name of ["BOBS", "CAROLS", "FAMILY", "PICKED", "SMITHS"]) item(name + "1", name)
            item("GONE", "FAMILY", {removedDate: 1})
            make(M + "MediaEdition", {mediaEditionId: id("E1"), ...itemOf("FAMILY1"), editionTypeEnumId: "MetOriginal"})
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a person finds their own libraries and those shared with them or the household in use", {
    when() {
        return {
            found: ["BOB", "CAROL", "SAM", "DAN"].map(name => as(name, HOME, libraries)),
            items: ["BOB", "SAM"].map(name => as(name, HOME, items)),
            erin: as("ERIN", OTHER, libraries),
            // at work a household's are not there, and one's own are
            business: as("CAROL", undefined, libraries),
            // a part is found as its item is
            parts: ["SAM", "DAN"].map(name => as(name, HOME, () => count("MediaEdition")))
        }
    },
    then({found, items, erin, business, parts}) {
        found == ["BOBS,FAMILY,PICKED", "CAROLS,FAMILY,PICKED", "FAMILY", ""]
        items == ["BOBS1,FAMILY1,GONE,PICKED1", "FAMILY1"]
        erin == "SMITHS"
        business == "CAROLS"
        parts == [1, 0]
    }
})

feature("one item, and an album, give what they hold and nothing beside it, while who shared it may", {
    when() {
        const [shareId] = system(() => {
            item("BOBS2", "BOBS")
            item("RECORD", "BOBS", {itemTypeEnumId: "MitMusicAlbum"})
            item("TRACK", "BOBS", {itemTypeEnumId: "MitTrack", parentItemId: id("RECORD")})
            const collection = {mediaCollectionId: id("TRIP"), collectionTypeEnumId: "MctAlbum", collectionName: "Trip"}
            make(M + "MediaCollection", {...collection, ownerUserId: id("BOB"), organizationPartyId: HOME})
            const put = (itemSeqId, name, by) =>
                make(M + "MediaCollectionItem", {...collectionOf("TRIP"), itemSeqId, ...itemOf(name), addedByUserId: id(by)})
            put("01", "BOBS1", "BOB")
            put("02", "CAROLS1", "CAROL")
            // of a library that Carol sees and does not contribute to
            put("03", "PICKED1", "CAROL")
            put("04", "RECORD", "BOB")
            share(itemOf("RECORD"), "SAM")
            return [share(collectionOf("TRIP"), "DAN")]
        })
        const dan = as("DAN", HOME, items)
        const now = {
            sam: as("SAM", HOME, items),
            dan,
            album: as("DAN", HOME, () => finds("MediaCollection")),
            bob: as("BOB", HOME, items)
        }
        // an album that was removed gives nothing of its tracks
        system(() => call("update#" + M + "MediaItem", {...itemOf("RECORD"), removedDate: 1}))
        const removed = ["SAM", "DAN"].map(name => as(name, HOME, items))
        system(() => call("update#" + M + "MediaShare", {mediaShareId: shareId, thruDate: 1}))
        return {...now, removed, ended: as("DAN", HOME, items)}
    },
    then({sam, dan, removed, album, bob, ended}) {
        sam == "FAMILY1,RECORD,TRACK"
        // what Carol put there is not for a guest, as Carol may not share outside the household
        dan == "BOBS1,RECORD,TRACK"
        removed == ["FAMILY1", "BOBS1"]
        album == "TRIP"
        // the owner of the album sees what others put in it
        bob == "BOBS1,BOBS2,CAROLS1,FAMILY1,GONE,PICKED1,RECORD,TRACK"
        ended == ""
    }
})

feature("nobody adds to a library that is not there for them, nor finds what another marked", {
    when() {
        const refused = (name, action) =>
            as(name, HOME, () => {
                try {
                    action()
                    return ec.message.hasError()
                } catch (error) {
                    return true
                } finally {
                    ec.message.clearErrors()
                }
            })
        const add = libraryName => () =>
            ec.entity
                .makeValue(M + "MediaItem")
                .setAll({mediaItemId: id("NEW" + libraryName), ...libraryOf(libraryName), itemTypeEnumId: "MitPhoto"})
                .create()
        system(() => {
            for (const name of ["BOB", "SAM"])
                make(M + "MediaItemUser", {userId: id(name), ...itemOf("FAMILY1"), isFavorite: "Y"})
        })
        return {
            own: refused("CAROL", add("CAROLS")),
            others: refused("CAROL", add("BOBS")),
            favorites: ["BOB", "SAM", "CAROL"].map(name => as(name, HOME, () => count("MediaItemUser")))
        }
    },
    then({own, others, favorites}) {
        own == false
        others == true
        favorites == [1, 1, 0]
    }
})

feature(
    "who only sees a library finds the names on its items, and no file, source or place, nor an item whose source does not count",
    {
        when() {
            system(() => {
                // Bob's drive, which Carol connected and has no more
                const driveId = id("DISK")
                make("moqui.resource.ResourceDrive", {
                    driveId,
                    driveName: "Disk",
                    driveKindEnumId: "RdkShared",
                    ownerUserId: id("BOB"),
                    rootLocation: "dbresource://" + driveId
                })
                source("LOST", "FAMILY", driveId, {path: "Old", connectedByUserId: id("CAROL")})
                source("KEPT", "FAMILY", driveId, {path: "New", connectedByUserId: id("BOB")})
                item("LOST1", "FAMILY", {mediaSourceId: id("LOST")})
                item("KEPT1", "FAMILY", {mediaSourceId: id("KEPT")})
                file("KEPT1", "KEPT", driveId, "New/a.jpg")
                for (const name of ["KEPT1", "GONE", "LOST1"]) {
                    make(M + "MediaTag", {
                        mediaTagId: id("OF_" + name),
                        ...libraryOf("FAMILY"),
                        tagTypeEnumId: "MttKeyword",
                        tagName: name
                    })
                    make(M + "MediaItemTag", {...itemOf(name), mediaTagId: id("OF_" + name)})
                    make(M + "MediaItemPlace", {...itemOf(name), latitude: 45.1, longitude: 7.2})
                }
            })
            const finds = name =>
                as(name, HOME, () => {
                    const tags = Array.from(
                        ec.entity
                            .find(M + "MediaTag")
                            .orderBy("tagName")
                            .list(),
                        row => row.tagName
                    ).join()
                    const places = call("mantle.media.MediaItemServices.get#MediaPlaces", {
                        mediaItemIdList: [id("KEPT1")]
                    }).placeList
                    return [tags, ...["MediaFile", "MediaSource", "MediaItemPlace"].map(count), places.length]
                })
            return {items: ["SAM", "BOB"].map(name => as(name, HOME, items)), sam: finds("SAM"), bob: finds("BOB")}
        },
        then({items, sam, bob}) {
            items == ["FAMILY1,KEPT1", "BOBS1,BOBS2,CAROLS1,FAMILY1,GONE,KEPT1,LOST1,PICKED1,RECORD,TRACK"]
            sam == ["KEPT1", 0, 0, 0, 0]
            bob == ["GONE,KEPT1,LOST1", 1, 2, 0, 1]
        }
    }
)
