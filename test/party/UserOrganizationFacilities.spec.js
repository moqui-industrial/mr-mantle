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
        user("UOF_USER", org)
        user("UOF_NOBODY", null)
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
