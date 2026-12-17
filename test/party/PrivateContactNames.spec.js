// A party's name where a record names it (EntityLib partyName, R:B1-1): another user's personal contact (privateOwnerUserId)
// is not named, its owner still sees the name, and a document to that party (an invitation to the person) names it whoever
// reads it. Two representative readers: the refusal of store#OrganizationMembership (Identity.js) and the summary an
// invitation's token holder reads (Invitations.js). Standalone: a spec-local organization, operators and personal contact,
// with authorization on as a screen calls the services. Run: ./moq test mr-mantle --spec PrivateContactNames
const S = "mantle.party.IdentityServices."
const run = String(Date.now()).slice(-7)
const since = Date.now() - 86400000
const ids = {group: "PCN_OPERATORS", bundle: "PCN_BUNDLE"}
const users = {}
const NAME = "Priya Pcnprivate"
let orgId
let contactId

const rows = (entityName, conditions) => Array.from(ec.entity.find(entityName).condition(conditions).disableAuthz().list())
function result(name, params) {
    try {
        const out = ec.service.sync().name(name).parameters(params).call() || {}
        const error = ec.message.hasError() ? ec.message.getErrorsString() : ""
        ec.message.clearErrors()
        return Object.assign({}, out, {error})
    } catch (e) {
        ec.message.clearErrors()
        return {error: String(e.message)}
    }
}
// as username (null: no one signed in) with artifact authorization on
function as(username, action) {
    if (username) ec.user.internalLoginUser(username)
    else logout()
    ec.artifactExecution.enableAuthz()
    try {
        return action()
    } finally {
        ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
}
// an identity operator of the organization: an employee with an account in the operators' group
function operator(key) {
    const username = "pcn." + key + "." + run
    const partyId = call("mantle.party.PartyServices.create#Person", {firstName: key, lastName: "Pcn"}).partyId
    users[key] = call("mantle.party.PartyServices.create#PartyUserAccount", {
        partyId,
        emailAddress: username + "@example.com",
        username,
        newPassword: "moqui1!!",
        newPasswordVerify: "moqui1!!"
    }).userId
    call("create#mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtEmployee",
        fromPartyId: partyId,
        toPartyId: orgId,
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
    call("create#moqui.security.UserGroupMember", {userGroupId: ids.group, userId: users[key], fromDate: since})
    return username
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        orgId = call("mantle.party.PartyServices.create#Organization", {
            organizationName: "Private Names Co",
            roleTypeId: "OrgInternal"
        }).partyId
        call("create#moqui.security.UserGroup", {userGroupId: ids.group, description: "Spec " + ids.group})
        for (const userPermissionId of ["ADMIN_IDENTITY_VIEW", "ADMIN_IDENTITY_MANAGE"])
            call("create#moqui.security.UserGroupPermission", {userGroupId: ids.group, userPermissionId, fromDate: since})
        call("create#moqui.security.UserGroup", {userGroupId: ids.bundle, description: "Spec " + ids.bundle})
        call("create#moqui.security.CapabilityBundle", {
            userGroupId: ids.bundle,
            appName: "Spec",
            description: "Spec " + ids.bundle
        })
        users.ownerName = operator("Owner")
        users.otherName = operator("Other")
        // the owner's personal contact, already an employee of the organization
        contactId = "PCN_CONTACT_" + run
        call("create#mantle.party.Party", {partyId: contactId, partyTypeEnumId: "PtyPerson", privateOwnerUserId: users.Owner})
        call("create#mantle.party.Person", {partyId: contactId, firstName: "Priya", lastName: "Pcnprivate"})
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtEmployee",
            fromPartyId: contactId,
            toPartyId: orgId,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
    },
    cleanupSpec() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    }
})

feature("a record naming another user's personal contact shows its ID, not its name; its owner sees the name", {
    when() {
        const membership = {partyId: contactId, organizationPartyId: orgId}
        return {
            other: as(users.otherName, () => result(S + "store#OrganizationMembership", membership)),
            owner: as(users.ownerName, () => result(S + "store#OrganizationMembership", membership))
        }
    },
    then({other, owner}) {
        other.reasonCode == "MEMBERSHIP_EXISTS" && owner.reasonCode == "MEMBERSHIP_EXISTS"
        !other.reason.includes(NAME) && other.reason.includes(contactId)
        owner.reason.includes(NAME)
    }
})

feature("an invitation to the personal contact names the person to whoever holds its link", {
    when() {
        const token = as(users.ownerName, () => {
            const sent = result(S + "invite#User", {
                partyId: contactId,
                emailAddress: "pcn.contact." + run + "@example.com",
                organizationPartyId: orgId,
                bundleGroupIdList: [ids.bundle]
            })
            const shown = sent.invitationId ? result(S + "reveal#InvitationLink", {invitationId: sent.invitationId}) : {}
            return String(shown.acceptUrl || "").split("/i/")[1] || ""
        })
        return {token, summary: as(null, () => result(S + "get#InvitationSummary", {token}))}
    },
    then({token, summary}) {
        token.length > 0
        summary.step == "invitation" && summary.personName == NAME && summary.organizationName == "Private Names Co"
    }
})
