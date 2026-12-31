// The lists that are read with their user's own rights: a row that an entity filter of the user's grants hides is neither in the list
// nor in the count beside it. Only such a list is held for its page by Entity Watch, which tells the user of a new row at once, and
// never of one that the filter hides (mr-moqui docs/logic/Entity-Watch.md, Lists). One list of each kind is enough here: tracking
// links are of a module whose operations run without authorization, and give the list its caller's rights again (EntityLib's
// withoutAuthz). A caller without authorization, such as a job, reads every row as before.
// Not for a list whose service lets in more people than the filters do, as Maintenance's procedures: their authors have no
// maintenance work, so the filter of work items hides every procedure from them. Nor for the rows of a parent the user has, when the
// filter goes by the row's own organization and a row may have none, as a campaign's tracking codes.
// Run: ./moq test mr-mantle --spec OwnRightsLists
const {make, system, organization, user, as} = ec.resource.script("component://mr-mantle/test/marketing/MarketingSpecLib.js")
const {held} = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const ORG = "OWR_ORG"
const FILTERS = "OWR_FILTERS"
// a user whose grants have the filter, and one whose grants have none
let filtered, reader

spec({
    setupSpec() {
        system(() => {
            organization(ORG, "Own rights")
            const permissions = ["MARKETING_VIEW", "MAINTENANCE_VIEW", "MAINTENANCE_RESOURCE_VIEW", "WAREHOUSE_VIEW"]
            reader = user("OWR", "reader", [ORG], permissions)
            filtered = user("OWR", "filtered", [ORG], permissions)
            make("moqui.security.EntityFilterSet", {entityFilterSetId: FILTERS, description: "Hides one of two"})
            const facilityId = "OWR_WH"
            make("mantle.facility.Facility", {
                facilityId,
                facilityTypeEnumId: "FcTpWarehouse",
                facilityName: "Own rights",
                ownerPartyId: ORG
            })
            for (const [entity, key, fields] of [
                [
                    "mantle.marketing.campaign.MarketingCampaign",
                    "marketingCampaignId",
                    {organizationPartyId: ORG, campaignName: "Own rights", statusId: "MKTG_CAMP_PLANNED"}
                ],
                [
                    "mantle.marketing.tracking.TrackingCode",
                    "trackingCodeId",
                    {organizationPartyId: ORG, description: "Own rights", fromDate: 0}
                ],
                [
                    "mantle.product.asset.Asset",
                    "assetId",
                    {ownerPartyId: ORG, assetName: "Own rights", assetTypeEnumId: "AstTpEquipment", facilityId}
                ],
                ["mantle.product.asset.AssetPool", "assetPoolId", {ownerPartyId: ORG, description: "Own rights"}]
            ]) {
                for (const id of ["OWR_SEEN", "OWR_HIDDEN"])
                    make(entity, {[key]: id, ...fields, ...(key === "trackingCodeId" ? {publicCode: id} : {})})
                make("moqui.security.EntityFilter", {
                    entityFilterSetId: FILTERS,
                    entityFilterId: "OWR_" + key,
                    entityName: entity,
                    filterMap: `({${key}: 'OWR_SEEN'})`
                })
            }
            // a campaign's code from before codes had an organization
            make("mantle.marketing.tracking.TrackingCode", {
                trackingCodeId: "OWR_NO_ORG",
                publicCode: "OWR_NO_ORG",
                marketingCampaignId: "OWR_SEEN",
                description: "Own rights",
                fromDate: 0
            })
        })
    }
})

feature("a row that the user's filters hide is in no list of theirs, and in no count", {
    when() {
        const ids = (out, list, key) => ({
            error: out.error || out.refusal || "",
            ids: Array.from(out[list] || [])
                .map(row => row[key])
                .sort(),
            count: out[list + "Count"]
        })
        const both = (service, parameters, list, key) => ({
            all: ids(held(reader, service, parameters, []), list, key),
            own: ids(held(filtered, service, parameters, [FILTERS]), list, key)
        })
        return {
            campaigns: both("mantle.marketing.CampaignServices.find#Campaigns", {}, "campaignList", "marketingCampaignId"),
            links: both("mantle.marketing.TrackingServices.find#TrackingLinks", {}, "trackingLinkList", "trackingCodeId"),
            ofCampaign: both(
                "mantle.marketing.TrackingServices.find#TrackingLinks",
                {marketingCampaignId: "OWR_SEEN"},
                "trackingLinkList",
                "trackingCodeId"
            ),
            withoutAuthz: ids(
                as(filtered, "mantle.marketing.TrackingServices.find#TrackingLinks"),
                "trackingLinkList",
                "trackingCodeId"
            ),
            equipment: both(
                "mantle.product.MaintenanceResourceServices.find#MaintenanceEquipment",
                {},
                "equipmentList",
                "assetId"
            ),
            pools: both("mantle.product.AssetPoolServices.find#AssetPools", {term: "Own rights"}, "poolList", "assetPoolId")
        }
    },
    then({campaigns, links, ofCampaign, withoutAuthz, equipment, pools}) {
        // with no such filter the user has both
        campaigns.all == {error: "", ids: ["OWR_HIDDEN", "OWR_SEEN"], count: 2}
        links.all == {error: "", ids: ["OWR_HIDDEN", "OWR_SEEN"], count: 2}
        equipment.all == {error: "", ids: ["OWR_HIDDEN", "OWR_SEEN"], count: 2}
        pools.all.ids == ["OWR_HIDDEN", "OWR_SEEN"]
        campaigns.own == {error: "", ids: ["OWR_SEEN"], count: 1}
        links.own == {error: "", ids: ["OWR_SEEN"], count: 1}
        // the campaign is the user's, so are its codes: one with no organization of its own is not lost to the filter
        ofCampaign.all == {error: "", ids: ["OWR_NO_ORG"], count: 1}
        ofCampaign.own == {error: "", ids: ["OWR_NO_ORG"], count: 1}
        withoutAuthz == {error: "", ids: ["OWR_HIDDEN", "OWR_SEEN"], count: 2}
        equipment.own == {error: "", ids: ["OWR_SEEN"], count: 1}
        pools.own.ids == ["OWR_SEEN"]
    }
})

feature("a module's operations run without authorization, and a list in one with its caller's rights, when the caller had them", {
    when() {
        const {operation, asCaller} = ec.resource
            .script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
            .withoutAuthz()
        const isOff = () => {
            const was = ec.artifactExecution.disableAuthz()
            if (!was) ec.artifactExecution.enableAuthz()
            return was
        }
        const steps = () =>
            operation(() => [isOff(), asCaller(isOff), isOff(), operation(() => asCaller(isOff)), asCaller(isOff)])
        const fails = () => {
            try {
                operation(() =>
                    asCaller(() => {
                        throw new Error("no")
                    })
                )
            } catch (error) {
                return isOff()
            }
        }
        const was = ec.artifactExecution.disableAuthz()
        try {
            const off = {steps: steps(), after: fails()}
            ec.artifactExecution.enableAuthz()
            return {off, on: {steps: steps(), after: fails()}}
        } finally {
            if (was) ec.artifactExecution.disableAuthz()
            else ec.artifactExecution.enableAuthz()
        }
    },
    then({off, on}) {
        // the fourth: an operation that another one calls has a caller without authorization
        on == {steps: [true, false, true, true, false], after: false}
        off == {steps: [true, true, true, true, true], after: true}
    }
})
