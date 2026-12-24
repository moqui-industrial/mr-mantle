// What a party has (its name, contact links, classifications, settings, identifications and content) is found as the party is,
// under a grant with the organization filters: a party of one organization by who works for it, one shared by all. Tax and
// government numbers by who keeps the books or works for HR. A document keeps its party's name and address.
// Run: ./moq test mr-mantle --spec PartyRecordScope
const prefix = "PRS"
const orgA = prefix + "_ORG_A",
    orgB = prefix + "_ORG_B"
const artifact = "mantle.spec.PartyRecordScope"
// the parties the organizations deal with: one of each and one they share
const parties = {[orgA]: prefix + "_OF_A", [orgB]: prefix + "_OF_B", _NA_: prefix + "_SHARED"}
const NUMBERS = "mantle.party.PartyIdentification"
const CONTACTS = "mantle.party.contact.PartyContactMech"
// each entity of a party's records with the fields a row of it needs beside the party
const kept = {
    "mantle.party.Organization": {organizationName: "Party record scope"},
    "mantle.party.PartyClassificationAppl": {partyClassificationId: prefix, fromDate: 0},
    "mantle.party.PartyContent": {partyContentTypeEnumId: "PcntLogoImage", contentLocation: "dbresource://party/logo.png"},
    "mantle.party.PartyDimension": {uomDimensionTypeId: prefix, value: 1},
    "mantle.party.PartyIdentification": {partyIdTypeEnumId: "PtidDuns", idValue: "11-111-1111"},
    "mantle.party.PartySetting": {partySettingTypeId: prefix, settingValue: "Y"},
    [CONTACTS]: {contactMechId: prefix + "_ADDRESS", contactMechPurposeId: "PostalPrimary", fromDate: 0},
    "mantle.facility.FacilityGroupParty": {facilityGroupId: prefix, roleTypeId: "Customer"}
}

function system(action) {
    login("john.doe")
    const was = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
const make = (entity, values) => call("create#" + entity, values)
// a row as it is stored, without the rules that write others beside it
function put(entity, values) {
    const was = ec.artifactExecution.disableEntityEca()
    try {
        ec.entity.makeValue(entity).setAll(values).create()
    } finally {
        if (!was) ec.artifactExecution.enableEntityEca()
    }
}
function organization(partyId, name) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    make("mantle.party.Organization", {partyId, organizationName: name})
    make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
function user(kind, organizationPartyIds, permissions, grantGroupId) {
    const id = prefix + "_" + kind.toUpperCase()
    make("mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId: id, firstName: "Party record scope", lastName: kind})
    for (const toPartyId of organizationPartyIds)
        make("mantle.party.PartyRelationship", {fromPartyId: id, toPartyId, relationshipTypeEnumId: "PrtAgent",
            toRoleTypeId: "OrgInternal", fromDate: 0})
    make("moqui.security.UserGroup", {userGroupId: id, description: "Party record scope " + kind})
    for (const userPermissionId of permissions)
        make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: 0})
    make("moqui.security.UserAccount", {userId: id, username: id, partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394", passwordHashType: "SHA"})
    for (const userGroupId of [id, grantGroupId]) make("moqui.security.UserGroupMember", {userId: id, userGroupId, fromDate: 0})
    return id
}
function grant(groupId, authzTypeEnumId, organizationSetId) {
    make("moqui.security.UserGroup", {userGroupId: groupId, description: "Party record scope grant"})
    make("moqui.security.ArtifactAuthz", {artifactAuthzId: groupId, userGroupId: groupId, artifactGroupId: prefix + "_ARTIFACT",
        authzTypeEnumId, authzActionEnumId: "AUTHZA_ALL"})
    for (const entityFilterSetId of [organizationSetId, "MANTLE_PRIVATE_CONTACT"])
        make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: groupId, entityFilterSetId})
}
// What the action reads or writes as the user, under the spec's artifact, with their organizations and the one chosen.
function as(username, activeOrganizationPartyId, action) {
    login(username)
    ec.user.setPreference("ACTIVE_ORGANIZATION", activeOrganizationPartyId)
    const was = ec.artifactExecution.disableAuthz()
    call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
    ec.artifactExecution.enableAuthz()
    ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_ALL", true)
    try {
        return action()
    } finally {
        ec.artifactExecution.pop()
        if (was) ec.artifactExecution.disableAuthz()
        ec.user.setPreference("ACTIVE_ORGANIZATION", null)
        for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) ec.user.context.remove(name)
        login("john.doe")
    }
}
const users = {}
const partiesOf = entity =>
    Array.from(ec.entity.find(entity).condition("partyId", "in", Object.values(parties)).selectField("partyId").distinct(true)
        .orderBy("partyId").list()).map(row => row.partyId).join()
const typesOf = partyId =>
    Array.from(ec.entity.find(NUMBERS).condition("partyId", partyId).orderBy("partyIdTypeEnumId").list())
        .map(row => row.partyIdTypeEnumId).join()

spec({
    setupSpec() {
        system(() => {
            organization(orgA, "Party record scope A")
            organization(orgB, "Party record scope B")
            make("moqui.security.ArtifactGroup", {artifactGroupId: prefix + "_ARTIFACT", description: "Party record scope spec"})
            make("moqui.security.ArtifactGroupMember", {artifactGroupId: prefix + "_ARTIFACT", artifactName: artifact,
                artifactTypeEnumId: "AT_OTHER", nameIsPattern: "N", inheritAuthz: "Y"})
            grant(prefix + "_USER_GRANT", "AUTHZT_ALLOW", "MANTLE_USER_ORG")
            grant(prefix + "_ADMIN_GRANT", "AUTHZT_ALWAYS", "MANTLE_ACTIVE_ORG")
            for (const [kind, orgs, permissions] of [["one", [orgA], []], ["other", [orgB], []], ["both", [orgA, orgB], []],
                ["none", [], []], ["books", [orgA], ["ACCOUNTING_VIEW"]], ["people", [orgA], ["PEOPLE_HR_VIEW"]],
                ["editor", [orgA], ["CONTACT_ADMIN"]], ["left", [], []]])
                users[kind] = user(kind, orgs, permissions, prefix + "_USER_GRANT")
            users.admin = user("admin", [orgA, orgB], [], prefix + "_ADMIN_GRANT")

            put("mantle.party.PartyClassification", {partyClassificationId: prefix, description: "Party record scope"})
            put("mantle.party.PartySettingType", {partySettingTypeId: prefix, description: "Party record scope", defaultValue: "N"})
            put("moqui.basic.UomDimensionType", {uomDimensionTypeId: prefix, description: "Party record scope"})
            put("mantle.facility.FacilityGroup", {facilityGroupId: prefix, description: "Party record scope"})
            put("mantle.party.contact.ContactMech", {contactMechId: prefix + "_ADDRESS", contactMechTypeEnumId: "CmtPostalAddress"})
            put("mantle.party.contact.PostalAddress", {contactMechId: prefix + "_ADDRESS", address1: "1 Main St", city: "Orem"})
            for (const [ownerPartyId, partyId] of Object.entries(parties)) {
                make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId})
                for (const [entity, values] of Object.entries(kept)) {
                    const key = Array.from(ec.entity.getEntityDefinition(entity).pkFieldNames)
                    put(entity, {...values, partyId, ...(key.length === 1 && key[0] !== "partyId" ? {[key[0]]: partyId} : {})})
                }
            }
            for (const partyId of [parties._NA_, users.one])
                for (const [partyIdTypeEnumId, idValue] of [["PtidFein", "11-1111111"], ["PtidPassport", "P0000001"]])
                    make(NUMBERS, {partyId, partyIdTypeEnumId, idValue})
        })
    }
})

feature("a party's records are found as the party is: by who works for its organization, and a shared party's by all", {
    when() {
        const found = []
        for (const [username, active, organizations] of [[users.one, null, [orgA]], [users.other, null, [orgB]],
            [users.both, null, [orgA, orgB]], [users.none, null, []], [users.admin, orgB, [orgB]]]) {
            const expected = organizations.concat("_NA_").map(ownerPartyId => parties[ownerPartyId]).join()
            as(username, active, () => {
                for (const entity of Object.keys(kept)) {
                    const ids = partiesOf(entity)
                    if (ids !== expected) found.push([username, entity, ids, expected].join(" "))
                }
            })
        }
        return {found}
    },
    then({found}) {
        found.join("\n") == ""
    }
})

feature("a user finds their own party and what it has, also when it is of an organization they do not work for", {
    when() {
        const partyId = users.left
        const names = ["mantle.party.Party", "mantle.party.Person", CONTACTS, "mantle.party.contact.PartyContactMechInfo",
            "mantle.party.FindPartyView", "mantle.party.PartyFromAndRelationship"]
        const foundBy = username => as(username, null, () => names.filter(entity =>
            ec.entity.find(entity).condition(entity.endsWith("Relationship") ? "fromPartyId" : "partyId", partyId).list().length > 0).join())
        system(() => {
            make("mantle.party.PartyRole", {partyId, roleTypeId: "Contact"})
            make("mantle.party.PartyRelationship", {fromPartyId: partyId, toPartyId: parties._NA_, relationshipTypeEnumId: "PrtContact",
                toRoleTypeId: "_NA_", fromDate: 0})
            put(CONTACTS, {...kept[CONTACTS], partyId, partyContactMechId: partyId})
            call("update#mantle.party.Party", {partyId, ownerPartyId: orgB})
        })
        const found = {all: names.join(), own: foundBy(partyId), colleague: foundBy(users.other), outside: foundBy(users.one)}
        system(() => ec.entity.find("mantle.party.Party").condition({partyId}).useCache(false).one().set("ownerPartyId", null).update())
        return {...found, unowned: foundBy(partyId)}
    },
    then({all, own, unowned, colleague, outside}) {
        own == all
        unowned == all
        colleague == all
        outside == ""
    }
})

feature("a party's tax and government numbers are its own, the accountants' and HR's, its trade numbers everyone's", {
    when() {
        const shared = username => as(username, null, () => typesOf(parties._NA_))
        return {
            reader: shared(users.one),
            books: shared(users.books),
            people: shared(users.people),
            own: as(users.one, null, () => typesOf(users.one))
        }
    },
    then({reader, books, people, own}) {
        reader == "PtidDuns"
        books == "PtidDuns,PtidFein,PtidPassport"
        people == books
        own == "PtidFein,PtidPassport"
    }
})

feature("a document keeps the name and the address of its party, whichever organization has the party", {
    when() {
        const facilityId = prefix + "_WH",
            orderId = prefix + "_ORDER"
        const otherParty = parties[orgB]
        system(() => {
            put("mantle.facility.Facility", {facilityId, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: orgA})
            put("mantle.facility.FacilityParty", {facilityId, partyId: otherParty, roleTypeId: "Customer", fromDate: 0})
            put("mantle.order.OrderHeader", {orderId, statusId: "OrderOpen", currencyUomId: "USD", organizationPartyId: orgA})
            put("mantle.order.OrderPart", {orderId, orderPartSeqId: "01", customerPartyId: otherParty, vendorPartyId: orgA,
                organizationPartyId: orgA})
        })
        return as(users.one, null, () => ({
            name: ec.entity.find("mantle.facility.FacilityAndParty").condition({facilityId, partyId: otherParty}).one()?.organizationName,
            addresses: Array.from(
                call("mantle.order.OrderInfoServices.get#OrderPartBillingAddress", {orderId, orderPartSeqId: "01"}).postalContactMechIdList
            ).join()
        }))
    },
    then({name, addresses}) {
        name == "Party record scope"
        addresses == "PRS_ADDRESS"
    }
})

feature("a user adds a contact and a setting to a party their organization shares, and finds them", {
    when() {
        return as(users.editor, null, () => {
            const partyId = parties._NA_
            const {contactMechId} = call("mantle.party.ContactServices.create#EmailAddress", {partyId,
                emailAddress: "party.record.scope@example.com", contactMechPurposeId: "EmailPrimary"})
            call("mantle.party.PartyServices.set#PartyClassification", {partyId, partyClassificationId: "CustConsumer"})
            return {
                contact: ec.entity.find(CONTACTS).condition({partyId, contactMechId}).count(),
                email: call("mantle.party.ContactServices.get#PartyContactInfo", {partyId, emailContactMechPurposeId: "EmailPrimary"}).emailAddress,
                classes: ec.entity.find("mantle.party.PartyClassificationAppl").condition({partyId}).count(),
                setting: call("mantle.party.PartyServices.get#PartySettingValue", {partyId, partySettingTypeId: prefix}).settingValue
            }
        })
    },
    then({contact, email, classes, setting}) {
        contact == 1
        email == "party.record.scope@example.com"
        classes == 2
        setting == "Y"
    }
})
