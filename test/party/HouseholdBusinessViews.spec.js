// What a household on the server costs a business: nothing. An administrator held to no organization has MANTLE_PRIVATE_CONTACT alone, whose
// household rows find nothing in a view that has no alias of the field they compare, and say so in the log only. So every view over a
// place, a thing, a box, a request or maintenance is counted as that administrator with no household on the server, and again with one
// that has a record of each: the numbers are the same (receipts, orders, shipments, inventory, maintenance and service of the demo data).
// A view that is new to this list and not the same wants an alias (data/10-seed/01OrganizationFilterSets.xml).
// Run: ./moq test mr-mantle --spec HouseholdBusinessViews
const prefix = "HBV"
const HOME = prefix + "_HOME"
const BUSINESS = "ORG_ZIZI_RETAIL"
const ROLE = "mantle.party.PartyRole"
const {id, system, make, organization, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdBusinessViews", call, login})
const Households = () => ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const held = [
    "mantle.facility.Facility",
    "mantle.product.asset.Asset",
    "mantle.product.asset.Container",
    "mantle.request.Request",
    "mantle.work.maintenance.MaintenanceSchedule",
    "mantle.work.maintenance.MaintenancePolicy",
    "mantle.product.maintenance.AssetMaintenance",
    "mantle.work.measurement.Measurement",
    "mantle.work.effort.ResourceUnavailability",
    "mantle.work.effort.ResourceBookingPolicy",
    "mantle.product.asset.PhysicalInventory"
]
// asks for a date in the context, and is counted nowhere
const unasked = ["mantle.product.asset.AssetOnHandSummary"]
// views of work or parties, which the demo household has too: asked only that they are open. The first is of no place or thing; the rows of
// households' work closed it
const ofHomes = [
    "mantle.work.effort.WorkEffortPartyAsset",
    "mantle.work.effort.WorkEffortShipmentLoadFind",
    "mantle.party.FindPartyView"
]
// Views that join a place or a thing by a record that each row must have, and not every one does (a reservation, a receipt, a route segment, an
// account's use; the accounts of a place, whose key is the place's own, so that such a find counts every place). A find that names their keys alone joins neither with no filter, and both with one: it has the rows without that record too,
// or not. What reads them names a field of that record, so nothing is lost; they are counted by all their fields alone
const joinedBetween = [
    "mantle.humanres.employment.TimeEntryFacility",
    "mantle.order.OrderHeaderPartFacilityStatus",
    "mantle.product.issuance.AssetIssuanceOriginFacilityAndOwnerDetail",
    "mantle.product.issuance.AssetIssuanceOriginSummary",
    "mantle.shipment.ShipmentSegmentFacilityStatus",
    "mantle.facility.FacilityAndGlAppl",
    "mantle.facility.FacilityShippingReservationSummary",
    "mantle.ledger.transaction.AcctgTransEntryReceiptSummary",
    "mantle.shipment.ShipmentFindView",
    "mantle.shipment.ShipmentReceiveFindView",
    "mantle.shipment.ShipmentShipFindView",
    "mantle.facility.FacilityGlApplAccountOrg",
    "mantle.product.asset.AssetGlApplAccountOrg",
    "mantle.work.effort.WorkEffortProductMeasurementAndType"
]
function viewNames() {
    return Array.from(ec.entity.getAllEntityNames()).filter(name => {
        if (!name.startsWith("mantle.") || unasked.includes(name)) return false
        const definition = ec.entity.getEntityDefinition(name)
        return definition.isViewEntity && Array.from(definition.memberEntities).some(member => held.includes(member.entityName))
    })
}
// views that a business's pages list by, each with records of the demo data, so that the comparison says something
const withRows = [
    "mantle.order.return.ReturnableReceiptView",
    "mantle.product.receipt.AssetReceiptDetail",
    "mantle.order.OrderHeaderPartFacilityStatus",
    "mantle.shipment.ShipmentFindView",
    "mantle.shipment.ShipmentReceiveFindView",
    "mantle.shipment.ShipmentShipFindView",
    "mantle.product.asset.AssetFindView",
    "mantle.product.asset.AssetQuantitySummary",
    "mantle.product.asset.ContainerAndAsset",
    "mantle.facility.FacilityLocationDetail",
    "mantle.work.maintenance.MaintenanceRequestDetail",
    "mantle.work.maintenance.MaintenanceSchedule",
    "mantle.request.RequestAndParty",
    "mantle.request.support.CaseRequest"
]
// as the administrator: how many records each has, and how many the find has that names their keys alone, which joins no other record but one
// that a filter compares
const keyOnly = name => {
    const key = Array.from(ec.entity.getEntityDefinition(name).pkFieldNames)[0]
    const found = key ? Array.from(ec.entity.find(name).selectField(key).list()).length : 0
    return joinedBetween.includes(name) ? "read" : found
}
const counts = names =>
    as("john.doe", undefined, () =>
        Object.fromEntries(names.map(name => [name, Number(ec.entity.find(name).count()) + " and " + keyOnly(name)]))
    )
const roles = (partyIds, verb) => partyIds.forEach(partyId => call(verb + "#" + ROLE, {partyId, roleTypeId: "OrgHousehold"}))

// Counts with the households of the demo data, and those that other specs left, as businesses for as long as it takes, both times: what they have is
// there before and after, so that this household alone makes the difference
function countsApart() {
    const others = Households()
        .ids()
        .filter(partyId => partyId !== HOME)
    system(() => roles(others, "delete"))
    try {
        return counts(names)
    } finally {
        system(() => roles(others, "create"))
    }
}

let names, without

spec({
    setupSpec() {
        names = viewNames().concat(held, ofHomes[0])
        system(() => {
            grant(prefix + "_ADMIN", "ADMIN", ["MANTLE_ACTIVE_ORG", "MANTLE_PRIVATE_CONTACT"], "AUTHZT_ALWAYS")
            // stock, a request, hours and a load of a business at no place
            make("mantle.product.asset.Asset", {
                assetId: id("STOCK"),
                productId: "DEMO_UNIT",
                assetTypeEnumId: "AstTpInventory",
                statusId: "AstAvailable",
                hasQuantity: "Y",
                ownerPartyId: BUSINESS
            })
            make("mantle.request.Request", {
                requestId: id("ASKED"),
                requestName: "Ask",
                statusId: "ReqSubmitted",
                organizationPartyId: BUSINESS
            })
            make("mantle.work.effort.WorkEffort", {
                workEffortId: id("LOAD"),
                purposeEnumId: "WepShipmentShip",
                ownerPartyId: BUSINESS
            })
            // an account that goes by the kind of a place, and one by the product of a thing
            make("mantle.facility.Facility", {
                facilityId: id("SITE"),
                facilityName: "Site",
                facilityTypeEnumId: "FcTpWarehouse",
                ownerPartyId: BUSINESS
            })
            for (const glAccountId of [id("BY_KIND"), id("BY_PRODUCT")]) {
                make("mantle.ledger.account.GlAccount", {
                    glAccountId,
                    accountName: glAccountId,
                    glAccountClassEnumId: "OFFICE_EXPENSE"
                })
                make("mantle.ledger.account.GlAccountOrganization", {glAccountId, organizationPartyId: BUSINESS})
            }
            make("mantle.ledger.account.GlAccountEnumAppl", {glAccountId: id("BY_KIND"), enumId: "FcTpWarehouse"})
            make("mantle.product.ProductGlAppl", {glAccountId: id("BY_PRODUCT"), productId: "DEMO_UNIT"})
            without = countsApart()
            organization(HOME, "Jones Household", true)
            const key = id("R")
            make("mantle.facility.Facility", {facilityId: key, facilityName: "Home", ownerPartyId: HOME})
            make("mantle.product.asset.Container", {containerId: key, description: "Box", facilityId: key})
            make("mantle.product.asset.Asset", {
                assetId: key,
                // of a product, as the views that list stock have only such a thing
                productId: "DEMO_UNIT",
                assetTypeEnumId: "AstTpEquipment",
                statusId: "AstInUse",
                hasQuantity: "N",
                ownerPartyId: HOME,
                facilityId: key,
                containerId: key
            })
            make("mantle.product.maintenance.AssetMaintenance", {
                assetMaintenanceId: key,
                assetId: key,
                statusId: "AsMntScheduled"
            })
            make("mantle.work.measurement.Measurement", {measurementId: key, facilityId: key})
            make("mantle.work.measurement.Measurement", {measurementId: id("RT"), assetId: key})
            make("mantle.work.effort.ResourceUnavailability", {resourceUnavailabilityId: key, assetId: key, fromDate: 0})
            make("mantle.work.effort.ResourceBookingPolicy", {resourceBookingPolicyId: key, facilityId: key, fromDate: 0})
            make("mantle.product.asset.PhysicalInventory", {physicalInventoryId: key, facilityId: key, organizationPartyId: HOME})
            make("mantle.request.Request", {
                requestId: key,
                requestName: "Leak",
                requestTypeEnumId: "RqtMaintenance",
                statusId: "ReqSubmitted",
                organizationPartyId: HOME
            })
            make("mantle.request.RequestParty", {requestId: key, partyId: "EX_JOHN_DOE", roleTypeId: "Assignee", fromDate: 0})
            make("mantle.work.maintenance.MaintenanceSchedule", {maintenanceScheduleId: key, organizationPartyId: HOME})
            make("mantle.work.maintenance.MaintenancePolicy", {maintenancePolicyId: key, organizationPartyId: HOME, fromDate: 0})
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature(
    "an administrator held to no organization finds as many of a business's records in each view as with no household on the server",
    {
        when() {
            let now
            const closed = closedFilters(() => (now = countsApart()))
            return {
                closed: closed.map(({entityName, message}) => entityName + ": " + message).join("\n"),
                differ: names
                    .filter(name => !ofHomes.includes(name) && now[name] !== without[name])
                    .map(name => name + " " + without[name] + " to " + now[name])
                    .join(", "),
                empty: withRows.filter(name => without[name].startsWith("0")).join(", "),
                views: names.length
            }
        },
        then({closed, differ, empty, views}) {
            closed === ""
            differ === ""
            empty === ""
            // as a list that found no view would say that all is well
            views > 80
        }
    }
)

feature("an account that goes by the kind of a place or by the product of a thing is found with that place and thing", {
    when() {
        return as("john.doe", undefined, () => ({
            places: Number(
                ec.entity
                    .find("mantle.facility.FacilityGlApplAccountOrg")
                    .condition({glAccountId: id("BY_KIND"), facilityId: id("SITE")})
                    .count()
            ),
            things: Number(
                ec.entity
                    .find("mantle.product.asset.AssetGlApplAccountOrg")
                    .condition({glAccountId: id("BY_PRODUCT"), assetId: id("STOCK")})
                    .count()
            )
        }))
    },
    then({places, things}) {
        places === 1
        things === 1
    }
})

feature("on a server with no household the filters are no condition, and with one they name it alone", {
    when() {
        const Limits = Households()
        const maps = () => [Limits.limit("ownerPartyId"), Limits.limitPlace()].map(map => JSON.stringify(map))
        const others = Limits.ids()
        let none
        const one = maps()
        system(() => {
            roles(others, "delete")
            try {
                none = maps()
            } finally {
                roles(others, "create")
            }
        })
        return {none, one}
    },
    then({none, one}) {
        none.join() === "{},{}"
        one.every(map => map.includes(HOME))
    }
})
