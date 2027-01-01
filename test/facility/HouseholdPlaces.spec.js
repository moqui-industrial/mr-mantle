// A household's places, boxes, belongings, reported problems and care (mr-home plan/design-home-auto.md §10.2, §11): an administrator
// held to no organization finds none of them, by a find, a count, a view, a link, a map or a file, and finds a business's and those of
// none as before; in the household a person sees its places and things who holds MAINTENANCE_RESOURCE_VIEW there, and not who is only in it.
// Run: ./moq test mr-mantle --spec HouseholdPlaces
const prefix = "HPL"
const HOME = prefix + "_HOME",
    BUSINESS = prefix + "_BUS"
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdPlaces", call, login})
const same = (found, wanted) => JSON.stringify(found) === JSON.stringify(wanted)
const VIEW = "MAINTENANCE_RESOURCE_VIEW"
const FACILITY = "mantle.facility.Facility",
    ASSET = "mantle.product.asset.Asset",
    BOX = "mantle.product.asset.Container"

// a record of each, and of no organization; a room of the home names its owner too, as its box needs it
const owners = {HOME, BUS: BUSINESS, NONE: null}
const keys = Object.keys(owners).map(name => id("R_" + name))
const kinds = {
    [FACILITY]: "facilityId",
    [BOX]: "containerId",
    [ASSET]: "assetId",
    "mantle.request.Request": "requestId",
    "mantle.work.maintenance.MaintenanceSchedule": "maintenanceScheduleId",
    "mantle.work.maintenance.MaintenancePolicy": "maintenancePolicyId",
    // what names one of them
    "mantle.facility.FacilityContactMech": "facilityId",
    "mantle.product.asset.AssetIdentification": "assetId",
    "mantle.request.RequestParty": "requestId",
    "mantle.record.RecordContent": "recordId",
    "mantle.product.maintenance.AssetMaintenance": "assetId",
    "mantle.work.measurement.Measurement": "measurementId",
    "mantle.work.effort.ResourceUnavailability": "assetId",
    "mantle.work.effort.ResourceBookingPolicy": "facilityId",
    "mantle.product.asset.PhysicalInventory": "physicalInventoryId",
    // and views of them
    "mantle.product.asset.ContainerAndAsset": "containerId",
    "mantle.facility.FacilityAndParty": "facilityId",
    "mantle.request.RequestAndParty": "requestId"
}
// one of these is always an organization's
const ofSomebody = ["MaintenancePolicy", "PhysicalInventory"]
const names = rows =>
    Array.from(new Set(rows))
        .map(key => key.substring(prefix.length + 3))
        .sort()
        .join()
const found = (entity, key = kinds[entity]) =>
    names(Array.from(ec.entity.find(entity).condition(key, "in", keys).selectField(key).list(), row => row[key]))
const foundAll = () => Object.fromEntries(Object.keys(kinds).map(entity => [entity.split(".").pop(), found(entity)]))

const info = (recordEntityName, name) =>
    call("mantle.party.CommunicationServices.get#RecordLinkInfo", {
        recordEntityName,
        recordId: id("R_" + name),
        checkOnly: true
    }).recordVisible === true
const links = name => [FACILITY, ASSET, BOX, "mantle.record.RecordContent"].map(entity => info(entity, name))
const place = (noun, key, name) =>
    !!call("mantle.other.MapPlaceServices.get#" + noun, {recordKey: {[key]: id("R_" + name)}}).geometry
const extent = {west: 9.9, south: 49.9, east: 10.3, north: 50.3}
const layer = noun =>
    names(
        Array.from(call("mantle.other.MapPlaceServices.find#" + noun, {extent, limit: 50}).features || [], row =>
            String(row.featureId)
        ).filter(key => keys.includes(key))
    )
const maps = name => [place("FacilityPlace", "facilityId", name), place("AssetPlace", "assetId", name)]
const layers = () => [layer("FacilityPlaces"), layer("AssetPlaces")]

const store = values => {
    ec.message.pushErrors()
    try {
        const out = call("mantle.facility.FacilityServices.store#Facility", values)
        return ec.message.hasError() ? ec.message.getErrorsString() : out.facilityId ? "stored" : "none"
    } catch (error) {
        return String(error.message || error)
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}

spec({
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household places users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            grant(prefix + "_ADMIN", "ADMIN", ["MANTLE_ACTIVE_ORG", "MANTLE_PRIVATE_CONTACT"], "AUTHZT_ALWAYS")
            person("BOB", HOME, [HOME, BUSINESS])
            member("BOB", HOME, "HmkMember")
            allow("BOB", HOME, VIEW)
            allow("BOB", HOME, "FACILITY_EDIT")
            // in the household, with Chores and not Home & Auto
            person("SAM", HOME, [HOME])
            member("SAM", HOME, "HmkChild")
            person("GUEST", BUSINESS, [BUSINESS])
            member("GUEST", HOME, "HmkGuest")
            person("NED", BUSINESS, [BUSINESS])
            for (const [name, organizationPartyId] of Object.entries(owners)) {
                const key = id("R_" + name)
                for (const point of ["F", "A"])
                    make("moqui.basic.GeoPoint", {geoPointId: key + point, latitude: 50.1, longitude: 10.1})
                make(FACILITY, {
                    facilityId: key,
                    facilityName: name,
                    facilityTypeEnumId: "FcTpRoom",
                    ownerPartyId: organizationPartyId,
                    geoPointId: key + "F"
                })
                make("mantle.facility.FacilityParty", {facilityId: key, partyId: id("NED"), roleTypeId: "Manager", fromDate: 0})
                make("mantle.party.contact.ContactMech", {contactMechId: key, contactMechTypeEnumId: "CmtPostalAddress"})
                make("mantle.party.contact.PostalAddress", {contactMechId: key, address1: name})
                make("mantle.facility.FacilityContactMech", {
                    facilityId: key,
                    contactMechId: key,
                    contactMechPurposeId: "PostalPrimary",
                    fromDate: 0
                })
                make(BOX, {containerId: key, description: name, facilityId: key})
                make(ASSET, {
                    assetId: key,
                    assetTypeEnumId: "AstTpEquipment",
                    statusId: "AstInUse",
                    assetName: name,
                    hasQuantity: "N",
                    ownerPartyId: organizationPartyId,
                    facilityId: key,
                    containerId: key,
                    geoPointId: key + "A"
                })
                make("mantle.product.asset.AssetIdentification", {
                    assetId: key,
                    identificationTypeEnumId: "AitShopBarcode",
                    idValue: name
                })
                make("mantle.record.RecordContent", {
                    recordContentId: key,
                    recordEntityName: BOX,
                    recordId: key,
                    contentTypeEnumId: "AcntPhoto",
                    contentLocation: "dbresource://" + key
                })
                make("mantle.request.Request", {
                    requestId: key,
                    requestName: name,
                    requestTypeEnumId: "RqtMaintenance",
                    statusId: "ReqSubmitted",
                    organizationPartyId
                })
                make("mantle.request.RequestParty", {requestId: key, partyId: id("NED"), roleTypeId: "Assignee", fromDate: 0})
                make("mantle.work.maintenance.MaintenanceSchedule", {maintenanceScheduleId: key, organizationPartyId})
                make("mantle.product.maintenance.AssetMaintenance", {
                    assetMaintenanceId: key,
                    assetId: key,
                    statusId: "AsMntScheduled"
                })
                // a reading of a place alone
                make("mantle.work.measurement.Measurement", {measurementId: key, facilityId: key})
                make("mantle.work.effort.ResourceUnavailability", {resourceUnavailabilityId: key, assetId: key, fromDate: 0})
                make("mantle.work.effort.ResourceBookingPolicy", {resourceBookingPolicyId: key, facilityId: key, fromDate: 0})
                if (!organizationPartyId) continue
                make("mantle.product.asset.PhysicalInventory", {physicalInventoryId: key, organizationPartyId, facilityId: key})
                make("mantle.work.maintenance.MaintenancePolicy", {
                    maintenancePolicyId: key,
                    organizationPartyId,
                    fromDate: 0
                })
            }
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("an administrator held to no organization finds the records of a business and of none, and no household's", {
    when() {
        return as("john.doe", undefined, () => {
            const closed = closedFilters(() => foundAll())
            const was = ec.artifactExecution.disableAuthz()
            let past
            try {
                past = ["HOME", "BUS"].map(links)
            } finally {
                if (!was) ec.artifactExecution.enableAuthz()
            }
            return {
                closed,
                all: foundAll(),
                count: Number(ec.entity.find(ASSET).condition("assetId", "in", keys).count()),
                byNumber: Number(ec.entity.find("mantle.product.asset.AssetIdentification").condition("idValue", "HOME").count()),
                home: links("HOME"),
                business: links("BUS"),
                past,
                homeMaps: maps("HOME"),
                businessMaps: maps("BUS"),
                layers: layers()
            }
        })
    },
    then({closed, all, count, byNumber, home, business, past, homeMaps, businessMaps, layers}) {
        closed.length === 0
        Object.entries(all)
            .filter(([entity, list]) => list !== (ofSomebody.includes(entity) ? "BUS" : "BUS,NONE"))
            .join("; ") === ""
        count === 2
        byNumber === 0
        same(home, [false, false, false, false])
        same(business, [true, true, true, true])
        same(past, [home, business])
        same(homeMaps, [false, false])
        same(businessMaps, [true, true])
        // one of no organization is on the map of a business's as before
        layers.every(list => list.includes("BUS") && !list.includes("HOME"))
    }
})

feature("in the household who may see places and things finds them, and who is only in it opens none by its link or on a map", {
    when() {
        const seen = name =>
            as(name, HOME, () => ({
                links: links("HOME"),
                maps: maps("HOME"),
                layers: layers(),
                other: links("BUS"),
                box: found(BOX)
            }))
        return {bob: seen("BOB"), sam: seen("SAM"), guest: seen("GUEST")}
    },
    then({bob, sam, guest}) {
        same(bob.links, [true, true, true, true])
        same(bob.maps, [true, true])
        same(bob.layers, ["HOME", "HOME"])
        for (const one of [sam, guest]) {
            same(one.links, [false, false, false, false])
            same(one.maps, [false, false])
            same(one.layers, ["", ""])
        }
        for (const one of [bob, sam, guest]) same(one.other, [false, false, false, false])
        // the boxes of the household are not a guest's to find
        bob.box.includes("HOME")
        !guest.box.includes("HOME")
    }
})

feature("in a business's request the household's are no one's, a member's and a guest's too", {
    when() {
        const seen = name => as(name, undefined, () => [links("HOME"), maps("HOME"), found(FACILITY), found(ASSET)])
        return {list: ["BOB", "GUEST", "NED"].map(seen)}
    },
    then({list}) {
        for (const [seen, onMap, places, things] of list) {
            !seen.includes(true)
            !onMap.includes(true)
            !places.includes("HOME")
            !things.includes("HOME")
        }
    }
})

feature("a place of a household is of a kind of its own or a business's; a business's place is of no kind of a household's", {
    when() {
        const values = {facilityName: "New", facilityTypeEnumId: "FcTpGarage"}
        return {
            home: as("BOB", HOME, () => [
                store({...values, ownerPartyId: HOME}),
                store({...values, ownerPartyId: HOME, facilityTypeEnumId: "FcTpRoom"}),
                store({...values, ownerPartyId: HOME, facilityTypeEnumId: "CtBox"})
            ]),
            business: as("john.doe", undefined, () => store({...values, ownerPartyId: BUSINESS})),
            // what a business chooses from is of the types it had
            offered: ["FacilityType", "AssetClass", "ContainerType"]
                .map(enumTypeId =>
                    Array.from(
                        ec.entity.find("moqui.basic.Enumeration").condition({enumTypeId}).disableAuthz().list(),
                        row => row.enumId
                    ).filter(enumId =>
                        ["FcTpHome", "FcTpYard", "FcTpGarage", "AsClsAppliance", "AsClsBicycle", "CtBox"].includes(enumId)
                    )
                )
                .flat()
        }
    },
    then({home, business, offered}) {
        same(home.slice(0, 2), ["stored", "stored"])
        home[2].includes("VALUE_INVALID")
        business.includes("VALUE_INVALID")
        offered.length === 0
    }
})
