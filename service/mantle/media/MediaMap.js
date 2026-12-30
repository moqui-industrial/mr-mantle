// Where photos and videos were taken, on a map (mr-home plan/design-media.md §8, Location, and §12, HM-PHOTO-MAP; MediaMapServices.xml), for the adapter homePhotos of the
// framework's maps and for HOME's own page. Whose place a user sees is one condition of each find (MediaScope.js placed), so that neither a count nor the word that there
// are more tells of a photo whose place is hidden. Many in one square of the map are read as one point with their count, so that a map of any size costs one find.
//
// A page of HOME has the photos of the household in use, and a map outside of one, as Maps is, those of each household of the user. CC0 plus patent grant.
const {find, one, text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {calendarDateText, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const scope = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScope.js")
const {listOf, shown, FIELDS, ORDER, MOST_ITEMS} = ec.resource.script(
    "component://mr-mantle/service/mantle/media/MediaTimeline.js"
)
const {M, ITEM, readIn} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const [SPOT, CELL] = ["Spot", "Cell"].map(name => M + "MediaItem" + name)
// The squares of the entity MediaItemCell, in degrees, and how many of them an area is across at the most
const CELLS = [10, 1, 0.1, 0.01, 0.001]
const MOST_ACROSS = 40
const L = words => ec.l10n.localize(words)
const factory = () => ec.entity.conditionFactory
const where = (field, operator, value) => factory().makeCondition(field, operator, value)
const readerHere = () => media.reader({everywhere: !households.mode()})

function boxOf(extent) {
    const [west, south, east, north] = ["west", "south", "east", "north"].map(side => {
        const value = extent?.[side]
        return value == null || value === "" ? NaN : Number(value)
    })
    const isLongitude = value => value >= -180 && value <= 180
    const isLatitude = value => value >= -90 && value <= 90
    if (!isLongitude(west) || !isLongitude(east) || !isLatitude(south) || !isLatitude(north) || south > north)
        denied("AREA_UNKNOWN", L("That is no area of a map"))
    return {west, south, east, north}
}
function inBox({west, south, east, north}) {
    const across = [where("longitude", "greater-equals", west), where("longitude", "less-equals", east)]
    return factory().makeCondition([
        where("latitude", "greater-equals", south),
        where("latitude", "less-equals", north),
        factory().makeCondition(across, west > east ? "or" : "and")
    ])
}
// The photos and videos of which the user sees where they were taken, as a find
function spots(ask) {
    const list = ask && listOf({}, ask)
    // by a field of the place each find has its table, also where it asks for no other
    const isPlaced = where("latitude", "is-not-null", null)
    return list ? view => list.narrow(find(view)).condition(isPlaced).condition(scope.placed(ask)) : null
}
const shownDay = day => (day == null ? "" : ec.l10n.format(calendarDateText(day), "MMM d, yyyy"))
const labelOf = item => [text(item.title), shownDay(item.takenDay)].filter(Boolean).join(", ") || L("Photo")

// find#PhotoPlaces
function features({extent, limit}) {
    const box = boxOf(extent)
    const most = Math.max(0, Math.floor(Number(limit) || 0))
    const query = most ? spots(readerHere()) : null
    if (!query) return {features: [], truncated: false}
    const width = box.west > box.east ? 360 - box.west + box.east : box.east - box.west
    const size = Math.max(width, box.north - box.south)
    const cell = Math.max(
        0,
        CELLS.findLastIndex(degrees => size / degrees <= MOST_ACROSS)
    )
    const [latitude, longitude] = ["latCell" + cell, "lonCell" + cell]
    const found = Array.from(
        query(CELL)
            .condition(inBox(box))
            .selectField([latitude, longitude, "itemCount", "oneItemId", "middleLatitude", "middleLongitude"].join())
            .orderBy("-itemCount," + latitude + "," + longitude)
            .limit(most + 1)
            .list()
    )
    const points = found.slice(0, most)
    const alone = points.filter(point => Number(point.itemCount) === 1).map(point => point.oneItemId)
    const items = new Map(readIn(ITEM, "mediaItemId", alone).map(item => [item.mediaItemId, item]))
    return {
        features: points.map(point => {
            const count = Number(point.itemCount)
            const item = count === 1 ? items.get(point.oneItemId) : null
            const label = item ? labelOf(item) : ec.resource.expand(L("${count} photos and videos"), "", {count})
            return {
                featureId: [cell, Number(point[latitude]), Number(point[longitude])].join("_"),
                label,
                geometry: {type: "Point", coordinates: [Number(point.middleLongitude), Number(point.middleLatitude)]},
                itemCount: count,
                links: item ? linksOf(item) : []
            }
        }),
        truncated: found.length > most
    }
}
const linksOf = item => [{label: labelOf(item), route: "page.mediaPhoto", parameters: {mediaItemId: item.mediaItemId}}]
// The square that a featureId names. What is in it is asked by its numbers, as the database made them: at an edge its division and one here differ
function squareOf(featureId) {
    const found = /^([0-4])_(-?\d{1,6})_(-?\d{1,6})$/.exec(text(featureId))
    if (!found) denied("AREA_UNKNOWN", L("That is no area of a map"))
    const [cell, south, west] = found.slice(1).map(Number)
    // by its number, as the sum of many tenths is no whole one
    const parts = Math.round(1 / Math.min(1, CELLS[cell]))
    const edge = number => (CELLS[cell] >= 1 ? number * CELLS[cell] : number / parts)
    const condition = factory().makeCondition([where("latCell" + cell, "equals", south), where("lonCell" + cell, "equals", west)])
    return {condition, extent: {west: edge(west), south: edge(south), east: edge(west + 1), north: edge(south + 1)}}
}

// get#PhotosInArea
function inArea({extent, featureId, from, count}) {
    const square = text(featureId) ? squareOf(featureId) : null
    const box = square ? square.extent : boxOf(extent)
    const ask = readerHere()
    const query = spots(ask)
    if (!query) return {itemList: [], itemCount: 0, extent: box}
    const condition = square ? square.condition : inBox(box)
    const offset = Math.max(0, Math.floor(Number(from) || 0))
    const most = Math.min(MOST_ITEMS, Math.max(1, Math.floor(Number(count) || 100)))
    const found = query(SPOT).condition(condition).selectField(FIELDS).orderBy(ORDER).offset(offset).limit(most).list()
    return {itemList: shown(Array.from(found), ask), itemCount: Number(query(SPOT).condition(condition).count()), extent: box}
}

// get#PhotoPlace
function place({recordKey}) {
    const missing = {reasonCode: "RECORD_UNAVAILABLE"}
    const ask = readerHere()
    const mediaItemId = text(recordKey?.mediaItemId)
    const item = ask && mediaItemId ? one(ITEM, {mediaItemId}) : null
    const isSeen = !!item && !item.removedDate && ["MitPhoto", "MitVideo"].includes(item.itemTypeEnumId)
    if (!isSeen || !ask.items([item]).get(mediaItemId).seesPlace) return missing
    const spot = one(M + "MediaItemPlace", {mediaItemId})
    return {
        label: labelOf(item),
        geometry: spot ? {type: "Point", coordinates: [Number(spot.longitude), Number(spot.latitude)]} : null,
        sourceText: spot ? L("The file of the photo says it") : null,
        recordVersion: "0",
        permittedActions: ["view"],
        links: linksOf(item)
    }
}

;({features, inArea, place})
