// Who sees a household's places, belongings and boxes (mr-home plan/design-home-auto.md §11): a person who holds
// MAINTENANCE_RESOURCE_VIEW in that household, and not everybody in it. Asked where a record is read past the organization filters or by its
// link: the map adapters (mantle/other/MapPlaces.js) and get#RecordLinkInfo, and so for its files and comments. A business's record is
// not held here: its own rules are asked beside this one. CC0 plus patent grant.
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const VIEW = "MAINTENANCE_RESOURCE_VIEW"
const CONTAINER = "mantle.product.asset.Container"

const ofPlace = facilityId => (facilityId ? facilityScope.facilityOrganization(facilityId) : null)
const ofThing = ({ownerPartyId, facilityId}) => [ownerPartyId, ofPlace(facilityId)]
// the organizations a record is of: a place's is its nearest owning ancestor's, a thing's its owner's and its place's
const organizationsOf = {
    "mantle.facility.Facility": row => [facilityScope.facilityOrganization(row)],
    "mantle.product.asset.Asset": ofThing,
    "mantle.product.asset.Container": ({facilityId}) => [ofPlace(facilityId)],
    "mantle.product.maintenance.AssetMaintenance": ({assetId}) => {
        const asset = assetId
            ? ec.entity.find("mantle.product.asset.Asset").condition("assetId", assetId).disableAuthz().one()
            : null
        return asset ? ofThing(asset) : []
    }
}

// Whether the user sees the places and things of an organization, by this rule alone: any of a business, and of a household the request may
// know with the permission there
const opens = partyId => !households.isHousehold(partyId) || (!households.foreign(partyId) && access.hasIn(VIEW, partyId))
// The same of a record, which two households may have a part in (a thing of one in a place of the other): then both answer
function sees(entityName, row) {
    if (!organizationsOf[entityName] || !households.ids().length) return true
    return organizationsOf[entityName](row).every(opens)
}
// Whether a record is of a household that the request is not in: to somebody held to no organization, every organization is every business
const isForeign = (entityName, row) => households.ids().length > 0 && organizationsOf[entityName](row).some(households.foreign)

// Whether the user changes a household's place, thing or box, its files and its point on a map with it, so that a child who only looks things up
// changes none. Null for a record of no household, which its own rules answer for
const CHANGES = {
    "mantle.facility.Facility": "FACILITY_EDIT",
    "mantle.product.asset.Asset": "MAINTENANCE_RESOURCE_EDIT",
    "mantle.product.asset.Container": "MAINTENANCE_RESOURCE_EDIT"
}
// The households that have a part in a record
const homesOf = (entityName, row) =>
    row && households.ids().length ? Array.from(new Set(organizationsOf[entityName](row).filter(households.isHousehold))) : []
function changes(entityName, row) {
    const owners = CHANGES[entityName] ? homesOf(entityName, row) : []
    if (!owners.length) return null
    return owners.every(partyId => opens(partyId) && access.hasIn(CHANGES[entityName], partyId))
}

// Of what people hold (AssetPartyAssignment rows), what is no household's: a thing they have at home is nothing of an employer's, to read, to
// count or to take back, whoever reads it. A thing of nobody in a household's place is the household's; a business's that is there stays
function atWork(holdings) {
    if (!holdings.length || !households.ids().length) return holdings
    const assets = ec.entity
        .find("mantle.product.asset.Asset")
        .condition("assetId", "in", Array.from(new Set(holdings.map(row => row.assetId))))
        .selectField("assetId,ownerPartyId,facilityId")
        .disableAuthz()
        .list()
    const atHome = new Set(
        Array.from(assets)
            .filter(({ownerPartyId, facilityId}) => households.isHousehold(ownerPartyId || ofPlace(facilityId)))
            .map(row => row.assetId)
    )
    return holdings.filter(row => !atHome.has(row.assetId))
}

// ===== numbers that people write on things =====
// A serial number names one record among those of one side: a household's own, or those of all businesses. A household numbers its boxes 1, 2,
// 3, which takes no number from a business, and a business's takes none from a household
const sideOf = partyId => (households.isHousehold(partyId) ? String(partyId) : null)
// Of these rows, which have one number, those on the side of an organization
function beside(entityName, rows, organizationPartyId) {
    if (!households.ids().length) return rows
    const side = sideOf(organizationPartyId)
    return rows.filter(row => {
        const sides = organizationsOf[entityName](row).map(sideOf)
        return side ? sides.includes(side) : sides.every(each => !each)
    })
}
// Whether another container on the side of this one's place has the number
const isNumberTaken = (serialNumber, containerId, facilityId) =>
    beside(CONTAINER, numbered(CONTAINER, serialNumber, true), ofPlace(facilityId)).some(row => row.containerId !== containerId)
function numbered(entityName, serialNumber, isPastFilters = false) {
    const query = ec.entity.find(entityName).condition("serialNumber", serialNumber)
    return Array.from((isPastFilters ? query.disableAuthz() : query).list())
}
// The container or asset that somebody scanned by its serial number, or null: of those that the caller finds, and where a service reads past
// the filters, no household's but the one that the request is in
const scanned = (entityName, serialNumber) => numbered(entityName, serialNumber).find(row => !isForeign(entityName, row)) || null

;({opens, sees, changes, homesOf, isForeign, atWork, beside, isNumberTaken, scanned})
