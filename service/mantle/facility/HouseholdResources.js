// Who sees a household's places, belongings and boxes (mr-home plan/design-home-auto.md §11): a person who holds
// MAINTENANCE_RESOURCE_VIEW in that household, and not everybody in it. Asked where a record is read past the organization filters or by its
// link: the map adapters (mantle/other/MapPlaces.js) and get#RecordLinkInfo, and so for its files and comments. A business's record is
// not held here: its own rules are asked beside this one. CC0 plus patent grant.
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const VIEW = "MAINTENANCE_RESOURCE_VIEW"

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

;({opens, sees, isForeign, atWork})
