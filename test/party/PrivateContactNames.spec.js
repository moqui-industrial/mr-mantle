// A party's name where a record names it (EntityLib partyName, R:B1-1): another user's personal contact (privateOwnerUserId)
// is not named, its owner still sees the name, a document to that party (an invitation to the person) names it whoever
// reads it, and text kept for others (partyName's stored form) names no personal contact whoever writes it. Another identity
// operator may not invite, resend an invitation to, make an account for or add a membership of the personal contact
// (EntityLib partyVisible): the invitation would name the contact to an address of the operator's choosing. Readers:
// find#Invitations' rows and get#InvitationSummary (Invitations.js), store#OrganizationMembership's refusal (Identity.js),
// get#InternalOrganization's members (Organizations.js).
// Standalone: a spec-local organization, operators and personal contact, with authorization on as a screen calls the
// services. Run: ./moq test mr-mantle --spec PrivateContactNames
const S = "mantle.party.IdentityServices."
const run = String(Date.now()).slice(-7)
const since = Date.now() - 86400000
const ids = {group: "PCN_OPERATORS", bundle: "PCN_BUNDLE"}
const users = {}
const NAME = "Priya Pcnprivate"
let orgId
let contactId
// the owner's invitation of the contact at an address, its ID and token
function ownerInvites(key) {
    return as(users.ownerName, () => {
        const sent = result(S + "invite#User", {
            partyId: contactId,
            emailAddress: "pcn." + key + "." + run + "@example.com",
            organizationPartyId: orgId,
            bundleGroupIdList: [ids.bundle]
        })
        const shown = sent.invitationId ? result(S + "reveal#InvitationLink", {invitationId: sent.invitationId}) : {}
        return {invitationId: sent.invitationId, token: String(shown.acceptUrl || "").split("/i/")[1] || ""}
    })
}
// the organization's invitation row of an invitation, as a user
const listed = (username, invitationId) =>
    as(username, () => result(S + "find#Invitations", {organizationPartyId: orgId}).invitationList || []).find(
        row => row.invitationId == invitationId
    ) || {}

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
        for (const userPermissionId of ["ADMIN_IDENTITY_VIEW", "ADMIN_IDENTITY_MANAGE", "ADMIN_SETTINGS_VIEW"])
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

feature("an invitation to the personal contact names the person to whoever holds its link; the list names it to its owner only", {
    when() {
        const {invitationId, token} = ownerInvites("contact")
        return {
            token,
            summary: as(null, () => result(S + "get#InvitationSummary", {token})),
            other: listed(users.otherName, invitationId),
            owner: listed(users.ownerName, invitationId)
        }
    },
    then({token, summary, other, owner}) {
        token.length > 0
        summary.step == "invitation" && summary.personName == NAME && summary.organizationName == "Private Names Co"
        other.personName == contactId
        owner.personName == NAME
    }
})

feature("an organization's member list names the personal contact to its owner only", {
    when() {
        const member = username =>
            (as(username, () => result(S + "get#InternalOrganization", {organizationPartyId: orgId})).members || []).find(
                row => row.partyId == contactId
            ) || {}
        return {other: member(users.otherName), owner: member(users.ownerName)}
    },
    then({other, owner}) {
        other.name == contactId
        owner.name == NAME
    }
})

feature("another operator may not invite, resend to, make an account for or add a membership of the personal contact", {
    when() {
        const {invitationId} = ownerInvites("resend")
        const revision = listed(users.ownerName, invitationId).revision
        const membership = {partyId: contactId, organizationPartyId: orgId}
        return as(users.otherName, () => ({
            invite: result(S + "invite#User", {
                partyId: contactId,
                emailAddress: "pcn.elsewhere." + run + "@example.com",
                organizationPartyId: orgId,
                bundleGroupIdList: [ids.bundle]
            }),
            resend: result(S + "resend#Invitation", {invitationId, expectedRevision: revision}),
            account: result(S + "create#StaffAccount", {
                partyId: contactId,
                emailAddress: "pcn.account." + run + "@example.com",
                organizationPartyId: orgId,
                bundleGroupIdList: [ids.bundle]
            }),
            membership: result(S + "store#OrganizationMembership", membership),
            owner: as(users.ownerName, () => result(S + "store#OrganizationMembership", membership))
        }))
    },
    then({invite, resend, account, membership, owner}) {
        invite.error.includes("RECORD_UNAVAILABLE") && !invite.invitationId
        resend.error.includes("RECORD_UNAVAILABLE") && !resend.applied
        account.error.includes("RECORD_UNAVAILABLE") && !account.applied
        membership.error.includes("RECORD_UNAVAILABLE") && !membership.applied
        !(invite.error + resend.error + account.error + membership.error).includes(NAME)
        rows("mantle.party.UserInvitation", {emailAddress: "pcn.elsewhere." + run + "@example.com"}).length == 0
        owner.reasonCode == "MEMBERSHIP_EXISTS" && owner.reason.includes(NAME)
    }
})

feature("text kept for others names no personal contact, whoever writes it", {
    when() {
        const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
        return as(users.ownerName, () => ({
            shown: lib.partyName(contactId),
            stored: lib.partyName(contactId, {stored: true}),
            organization: lib.partyName(orgId, {stored: true})
        }))
    },
    then({shown, stored, organization}) {
        shown == NAME && stored == contactId && organization == "Private Names Co"
    }
})
