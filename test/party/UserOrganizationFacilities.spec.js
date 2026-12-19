// The facilities of the user's organizations for the entity filters (mantle.party.PartyServices.setup#UserOrganizationInfo
// filterFacilityIds, the stock-by-where-it-is term of Marble ERP's asset filter): the facilities an organization of the user
// owns and the owner-less ones below them, not a child another organization owns nor another organization's facility; none for
// a user with no organization.
const org = "UOF_ORG",
    other = "UOF_OTHER"
const since = "2000-01-01T00:00:00Z"

function organization(partyId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    call("create#mantle.party.Organization", {partyId, organizationName: partyId})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
function facility(facilityId, ownerPartyId, parentFacilityId = null) {
    call("create#mantle.facility.Facility", {facilityId, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId, parentFacilityId})
}
function user(partyId, organizationPartyId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId, firstName: partyId})
    call("create#moqui.security.UserAccount", {
        userId: partyId,
        username: partyId.toLowerCase(),
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    if (organizationPartyId)
        call("create#mantle.party.PartyRelationship", {
            fromPartyId: partyId,
            toPartyId: organizationPartyId,
            relationshipTypeEnumId: "PrtAgent",
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
}
function facilitiesOf(username) {
    login(username)
    ec.artifactExecution.disableAuthz()
    try {
        const out = call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
        return {
            out: Array.from(out.filterFacilityIds || []).filter(id => id.startsWith("UOF_")),
            context: Array.from(ec.user.context.filterFacilityIds || []).filter(id => id.startsWith("UOF_"))
        }
    } finally {
        delete ec.user.context.filterFacilityIds
        delete ec.user.context.thirdPartyFacilityIds
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(org)
        organization(other)
        facility("UOF_WH", org)
        facility("UOF_ROOM", null, "UOF_WH")
        facility("UOF_SHELF", null, "UOF_ROOM")
        facility("UOF_TENANT", other, "UOF_WH")
        facility("UOF_OTHER_WH", other)
        facility("UOF_OTHER_ROOM", null, "UOF_OTHER_WH")
        call("create#mantle.party.Party", {partyId: "UOF_VENDOR", partyTypeEnumId: "PtyOrganization"})
        facility("UOF_VENDOR_WH", "UOF_VENDOR")
        facility("UOF_VENDOR_ROOM", null, "UOF_VENDOR_WH")
        facility("UOF_UNOWNED", null)
        for (const facilityId of ["UOF_ROOM", "UOF_VENDOR_ROOM", "UOF_OTHER_ROOM"])
            call("create#mantle.facility.FacilityLocation", {facilityId, locationSeqId: "UOF_BIN"})
        for (const fromPartyId of [org, other]) {
            call("create#mantle.shipment.Shipment", {shipmentId: fromPartyId, shipmentTypeEnumId: "ShpTpSales", fromPartyId})
            call("create#mantle.shipment.ShipmentRouteSegment", {shipmentId: fromPartyId, shipmentRouteSegmentSeqId: "01"})
        }
        user("UOF_USER", org)
        user("UOF_NOBODY", null)
        user("UOF_TRADER", org)
        const artifactGroupId = "UOF_READ"
        call("create#moqui.security.ArtifactGroup", {artifactGroupId, description: "Facility filter spec"})
        for (const artifactName of [
            "mantle.facility.Facility",
            "mantle.facility.FacilityLocation",
            "mantle.facility.FacilityLocationDetail",
            "mantle.shipment.ShipmentRouteSegmentDetail"
        ])
            call("create#moqui.security.ArtifactGroupMember", {
                artifactGroupId,
                artifactTypeEnumId: "AT_ENTITY",
                artifactName,
                nameIsPattern: "N",
                inheritAuthz: "Y"
            })
        for (const userGroupId of ["UOF_USER", "UOF_TRADER"]) {
            call("create#moqui.security.UserGroup", {userGroupId, description: "Facility filter spec"})
            call("create#moqui.security.UserGroupMember", {userGroupId, userId: userGroupId, fromDate: since})
            call("create#moqui.security.ArtifactAuthz", {
                artifactAuthzId: userGroupId,
                userGroupId,
                artifactGroupId,
                authzTypeEnumId: "AUTHZT_ALLOW",
                authzActionEnumId: "AUTHZA_VIEW"
            })
            call("create#moqui.security.ArtifactAuthzFilter", {
                artifactAuthzId: userGroupId,
                entityFilterSetId: "MANTLE_USER_ORG"
            })
        }
        call("create#moqui.security.ArtifactAuthzFilter", {
            artifactAuthzId: "UOF_USER",
            entityFilterSetId: "MANTLE_STOCK_FACILITY"
        })
    }
})

function visible(username) {
    login(username)
    ec.artifactExecution.disableAuthz()
    try {
        call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
        ec.artifactExecution.enableAuthz()
        const ids = (entity, field = "facilityId") =>
            Array.from(ec.entity.find(entity).condition(field, "like", "UOF_%").useCache(false).list(), row => row[field]).sort()
        const facilities = ids("mantle.facility.Facility")
        if (username === "uof_trader") return facilities
        return {
            facilities,
            locations: ids("mantle.facility.FacilityLocation"),
            details: ids("mantle.facility.FacilityLocationDetail"),
            routes: ids("mantle.shipment.ShipmentRouteSegmentDetail", "shipmentId")
        }
    } finally {
        ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
}

feature("only trading includes external facilities, and a route without either end follows its shipment", {
    when() {
        return {stock: visible("uof_user"), trading: visible("uof_trader")}
    },
    then({stock, trading}) {
        stock.facilities == ["UOF_ROOM", "UOF_SHELF", "UOF_WH"]
        stock.locations == ["UOF_ROOM"]
        stock.details == ["UOF_ROOM"]
        stock.routes == [org]
        trading == ["UOF_ROOM", "UOF_SHELF", "UOF_UNOWNED", "UOF_VENDOR_ROOM", "UOF_VENDOR_WH", "UOF_WH"]
    }
})

feature("a user's facilities are their organization's and the owner-less ones below them", {
    when() {
        return {member: facilitiesOf("uof_user"), nobody: facilitiesOf("uof_nobody")}
    },
    then({member, nobody}) {
        JSON.stringify(member.out) == JSON.stringify(["UOF_ROOM", "UOF_SHELF", "UOF_WH"])
        JSON.stringify(member.context) == JSON.stringify(member.out)
        nobody.out.length == 0
    }
})
