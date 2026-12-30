// Media in a search and on a map (service/mantle/media/MediaSearch.js, MediaMap.js). FAMILY is the household's, managed by Bob and seen by Sam without places; Dan, a guest,
// has two of its photos, one with its place, and Erin of another household has nothing of it.
// Run: ./moq test mr-mantle --spec MediaFinding
const prefix = "MPFD"
const {HOME, OTHER, id, system, make, people, library, share, item, libraryOf, itemOf, collectionOf, by, M} = ec.resource
    .script("component://mr-mantle/test/media/MediaFixture.js")
    .fixture({prefix, call, login})
const short = value => value.substring(prefix.length + 1)
const homeOf = who => (who === "ERIN" ? OTHER : HOME)
const search = (who, text) => by(who, homeOf(who), "MediaSearchServices.search#Media", {text})
const found = (who, text) => Array.from(search(who, text).itemList, row => short(row.mediaItemId)).join()
const WORLD = {west: -180, south: -90, east: 180, north: 90}
const SHORES = {west: 7, south: 61, east: 8, north: 62}
const points = (who, extent, limit = 100) => by(who, homeOf(who), "MediaMapServices.find#PhotoPlaces", {extent, limit})
const counts = (who, extent) => Array.from(points(who, extent).features, row => row.itemCount).join()

spec({
    setupSpec() {
        system(() => {
            people()
            library("BOBS", {ownerUserId: id("BOB"), libraryName: "Attic"})
            library("FAMILY", {organizationPartyId: HOME, libraryName: "Family photos"})
            share(libraryOf("FAMILY"), "BOB", "Manage")
            share(libraryOf("FAMILY"), "SAM")
            const photo = (name, of, title, takenDay, place, values = {}) => {
                item(name, of, {title, takenDay, addedByUserId: id("BOB"), ...values})
                if (place) make(M + "MediaItemPlace", {...itemOf(name), latitude: place[0], longitude: place[1]})
            }
            photo("LAKE", "FAMILY", "Morning at the lake", "2026-07-04", [61.5, 7.5], {description: "With Grandma"})
            photo("SHORE", "FAMILY", "100% sand", "2026-07-02", [61.5001, 7.5001])
            photo("DAWN", "FAMILY", "Dawn", "2025-07-04", [61.9, 7.9], {addedByUserId: id("CAROL")})
            photo("ICE", "BOBS", "Ice on the lake", "2025-12-30", [-33, 151])
            photo("GONE", "FAMILY", "Old lake", "2026-07-04", [61.5, 7.5], {removedDate: 1})
            make(M + "MediaTag", {mediaTagId: id("SKI"), ...libraryOf("BOBS"), tagTypeEnumId: "MttGenre", tagName: "Skiing"})
            make(M + "MediaItemTag", {...itemOf("ICE"), mediaTagId: id("SKI")})
            make(M + "MediaCollection", {...collectionOf("TRIP"), collectionTypeEnumId: "MctAlbum", collectionName: "Norway", ownerUserId: id("BOB"), organizationPartyId: HOME})
            make(M + "MediaCollectionItem", {...collectionOf("TRIP"), itemSeqId: "01", ...itemOf("SHORE"), addedByUserId: id("BOB")})
            share(collectionOf("TRIP"), "DAN", "View", {showLocation: "Y"})
            share(itemOf("LAKE"), "DAN")
            library("FRANKS", {ownerUserId: id("FRANK")})
            photo("TENTH", "FRANKS", "Edge", "2026-01-01", [0.3, 0.3])
            photo("HALF", "FRANKS", "Edge", "2026-01-02", [1.1, 2.3])
            photo("SOUTH", "FRANKS", "Edge", "2026-01-03", [-0.7, 0.29])
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a search finds what the person sees, by its words, tags, albums and days", {
    expect() {
        found("BOB", "lake") == "LAKE,ICE"
        found("BOB", "LAKE grand") == "LAKE"
        found("BOB", "ski") == "ICE"
        found("BOB", "norway") == "SHORE"
        found("BOB", "100%") == "SHORE"
        found("BOB", "july 2026") == "LAKE,SHORE"
        found("BOB", "4 July") == "LAKE,DAWN"
        found("BOB", "2025") == "ICE,DAWN"
        found("BOB", "2026-07-02") == "SHORE"
        found("SAM", "lake") == "LAKE"
        found("ERIN", "lake") == ""
        Array.from(search("BOB", "nor").collectionList, row => row.collectionName) == ["Norway"]
        Array.from(search("SAM", "nor").collectionList) == []
        Array.from(search("BOB", "photos").libraryList, row => row.libraryName) == ["Family photos"]
    }
})

feature("who added something, and in which library it is, is found by who has the library", {
    expect() {
        found("SAM", "carol") == "DAWN"
        found("SAM", "family") == "LAKE,SHORE,DAWN"
        found("DAN", "bob") == ""
        found("DAN", "family") == ""
        found("DAN", "2026") == "LAKE,SHORE"
        Array.from(search("DAN", "norway").collectionList, row => row.collectionName) == ["Norway"]
    }
})

feature("a map has the places that the person may see, many in one square as one point", {
    when() {
        const [near] = Array.from(points("BOB", SHORES).features)
        const square = by("BOB", HOME, "MediaMapServices.get#PhotosInArea", {featureId: near.featureId})
        const placeOf = (who, name) => {
            const {geometry, reasonCode} = by(who, homeOf(who), "MediaMapServices.get#PhotoPlace", {recordKey: itemOf(name)})
            return reasonCode || Array.from(geometry.coordinates).join(" ")
        }
        return {
            counts: ["BOB", "SAM", "DAN", "ERIN"].map(who => counts(who, WORLD)),
            shores: counts("BOB", SHORES),
            bounded: points("BOB", WORLD, 1),
            square: Array.from(square.itemList, row => short(row.mediaItemId)).join() + " " + square.itemCount,
            hidden: Array.from(by("DAN", HOME, "MediaMapServices.get#PhotosInArea", {extent: WORLD}).itemList, row => short(row.mediaItemId)).join(),
            places: [placeOf("BOB", "LAKE"), placeOf("DAN", "SHORE"), placeOf("DAN", "LAKE"), placeOf("SAM", "LAKE"), placeOf("BOB", "none")],
            // the condition of a find says what the grant of an item says
            granted: ["BOB", "SAM", "DAN"].map(who =>
                Array.from(by(who, HOME, "MediaItemServices.get#MediaPlaces", {mediaItemIdList: ["LAKE", "SHORE", "DAWN", "ICE"].map(name => id(name))}).placeList).length)
        }
    },
    then({counts: all, shores, bounded, square, hidden, places, granted}) {
        all == ["3,1", "", "1", ""]
        shores == "2,1"
        bounded.features.length == 1
        bounded.truncated == true
        square == "LAKE,SHORE 2"
        hidden == "SHORE"
        places == ["7.5 61.5", "7.5001 61.5001", "RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE"]
        granted == [4, 0, 1]
    }
})

feature("a point of the map has the photos that it counts, at the edge of a square too", {
    when() {
        const frank = (service, values) => by("FRANK", OTHER, "MediaMapServices." + service, values)
        const inside = [3, 0.35].flatMap(east => {
            const extent = {west: 0, south: -1, east, north: east}
            return Array.from(frank("find#PhotoPlaces", {extent, limit: 100}).features, ({featureId, itemCount}) => {
                const {itemList, itemCount: count} = frank("get#PhotosInArea", {featureId})
                return [itemCount, count, itemList.length].join(" ")
            })
        })
        return {inside}
    },
    then({inside}) {
        inside == ["1 1 1", "1 1 1", "1 1 1", "1 1 1", "1 1 1"]
    }
})
