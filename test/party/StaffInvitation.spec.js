// Staff invitations (service/mantle/party/IdentityServices.xml, Invitations.js; mr-boss impl-admin P5, design-admin §4.1): with
// no mail server the acceptance link comes back once and no row keeps the token; an invitation never carries ADMIN or a sealed
// right, and a retry with the same key answers the same invitation; acceptance makes exactly one account, in the invitation's
// organization with its bundles whatever the request says, and the token is single use; a resend invalidates the earlier
// token, and revoked, expired and wrong-address tokens are refused; an existing account is linked, not duplicated; a proposal
// changed after it was sent (ADMIN put into it) is refused with nothing written; another organization's staff or a site
// identity needs ADMIN_IDENTITY_GLOBAL to invite, and the inviter's again at acceptance; a bundle requiring a factor leaves
// the acceptance at the factor step, its key for the accepting session or the account only. The operators hold the framework's ADMIN_IDENTITY_* permissions through spec groups, never
// an app group. Who invites confirms who they are (mr-moqui docs/security/Recent-Auth.md). New spec, no Groovy original.
// Run: ./moq test mr-mantle --spec party/StaffInvitation
const S = "mantle.party.IdentityServices."
const dayMillis = 86400000
const effectiveTime = Date.now()
const run = String(effectiveTime).slice(-7)
const users = {}
const parties = {}
const tokens = {}
const invitations = {}
let orgId
let otherOrgId

function result(name, params) {
    try {
        const out =
            ec.service
                .sync()
                .name(name)
                .parameters(params || {})
                .call() || {}
        const error = ec.message.hasError() ? ec.message.getErrorsString() : ""
        ec.message.clearErrors()
        return Object.assign({}, out, {error})
    } catch (e) {
        ec.message.clearErrors()
        return {error: String(e.message)}
    }
}
// as username (null: no one signed in) with artifact authorization on, as a screen calls the services; their sign-in just now,
// as an invitation asks of who sends it, or that many minutes ago
function as(username, action, minutesAgo = 0) {
    if (username) {
        ec.user.internalLoginUser(username)
        signedInAgo(minutesAgo)
    } else logout()
    ec.artifactExecution.enableAuthz()
    try {
        return action()
    } finally {
        ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
}
const rows = (entityName, conditions) => Array.from(ec.entity.find(entityName).condition(conditions).disableAuthz().list())
const invitation = invitationId => rows("mantle.party.UserInvitation", {userInvitationId: invitationId})[0]
const tokenOf = acceptUrl => String(acceptUrl || "").split("/i/")[1] || ""
const email = key => "sinv." + key + "." + run + "@example.com"
// an invitation by the operator (or another inviter) and its link, shown once (no mail server)
function invite(key, params, inviter = "sinv.operator." + run) {
    return as(inviter, () => {
        const sent = result(S + "invite#User", Object.assign({emailAddress: email(key), organizationPartyId: orgId}, params))
        const shown = sent.invitationId ? result(S + "reveal#InvitationLink", {invitationId: sent.invitationId}) : {}
        invitations[key] = sent.invitationId
        tokens[key] = tokenOf(shown.acceptUrl)
        return {sent, shown}
    })
}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    }
})

feature(
    "an internal organization, its operator, registered bundles (one requiring a factor) and a sealed one, and no mail server",
    {
        when() {
            orgId = call("mantle.party.PartyServices.create#Organization", {
                organizationName: "Invite One Co",
                roleTypeId: "OrgInternal"
            }).partyId
            otherOrgId = call("mantle.party.PartyServices.create#Organization", {
                organizationName: "Invite Two Co",
                roleTypeId: "OrgInternal"
            }).partyId
            const group = (userGroupId, extra) =>
                rows("moqui.security.UserGroup", {userGroupId}).length ||
                call("create#moqui.security.UserGroup", Object.assign({userGroupId, description: "Spec " + userGroupId}, extra))
            const grant = (userGroupId, userPermissionId) =>
                rows("moqui.security.UserGroupPermission", {userGroupId, userPermissionId}).length ||
                call("create#moqui.security.UserGroupPermission", {
                    userGroupId,
                    userPermissionId,
                    fromDate: effectiveTime - dayMillis
                })
            const bundle = userGroupId =>
                rows("moqui.security.CapabilityBundle", {userGroupId}).length ||
                call("create#moqui.security.CapabilityBundle", {userGroupId, appName: "Spec", description: "Spec " + userGroupId})
            group("SINV_OPERATORS")
            grant("SINV_OPERATORS", "ADMIN_IDENTITY_VIEW")
            grant("SINV_OPERATORS", "ADMIN_IDENTITY_MANAGE")
            group("SINV_GLOBAL")
            grant("SINV_GLOBAL", "ADMIN_IDENTITY_GLOBAL")
            group("SINV_BUNDLE")
            bundle("SINV_BUNDLE")
            group("SINV_FACTOR", {requireAuthcFactor: "Y"})
            bundle("SINV_FACTOR")
            // a registered bundle granting a sealed permission: never in an invitation
            group("SINV_SEALED")
            grant("SINV_SEALED", "ADMIN_IDENTITY_GLOBAL")
            bundle("SINV_SEALED")
            const person = (key, username, orgs) => {
                parties[key] = call("mantle.party.PartyServices.create#Person", {firstName: key, lastName: "Invite"}).partyId
                users[key] = call("mantle.party.PartyServices.create#PartyUserAccount", {
                    partyId: parties[key],
                    emailAddress: username + "@example.com",
                    username,
                    newPassword: "Lantern-quartz-41!",
                    newPasswordVerify: "Lantern-quartz-41!"
                }).userId
                for (const org of orgs)
                    call("create#mantle.party.PartyRelationship", {
                        relationshipTypeEnumId: "PrtEmployee",
                        fromPartyId: parties[key],
                        toPartyId: org,
                        toRoleTypeId: "OrgInternal",
                        fromDate: effectiveTime - dayMillis
                    })
            }
            person("Operator", "sinv.operator." + run, [orgId])
            // a person of the other organization with an account, invited to this one later
            person("Existing", "sinv.existing." + run, [otherOrgId])
            // a site identity: an account of no internal organization
            person("Site", "sinv.site." + run, [])
            // an operator of this organization who also holds ADMIN_IDENTITY_GLOBAL
            person("Global", "sinv.global." + run, [orgId])
            const member = (userGroupId, userId) =>
                call("create#moqui.security.UserGroupMember", {userGroupId, userId, fromDate: effectiveTime - dayMillis})
            member("SINV_OPERATORS", users.Operator)
            member("SINV_OPERATORS", users.Global)
            member("SINV_GLOBAL", users.Global)
            const server = rows("moqui.basic.email.EmailServer", {emailServerId: "SYSTEM"})[0]
            return {smtpHost: server?.smtpHost || ""}
        },
        then({smtpHost}) {
            orgId && users.Operator
            smtpHost == ""
        }
    }
)

feature("with no mail server the link comes back once, its showing is audited, and no row keeps the token", {
    when() {
        const nell = {firstName: "Nell", lastName: "New", bundleGroupIdList: ["SINV_BUNDLE"], operationKey: "SINV-" + run}
        const stale = as(
            "sinv.operator." + run,
            () => result(S + "invite#User", {...nell, emailAddress: email("new"), organizationPartyId: orgId}),
            10
        )
        const first = invite("new", nell)
        const again = as("sinv.operator." + run, () => result(S + "reveal#InvitationLink", {invitationId: invitations.new}))
        const retry = as("sinv.operator." + run, () =>
            result(S + "invite#User", {
                emailAddress: email("new"),
                organizationPartyId: orgId,
                bundleGroupIdList: ["SINV_BUNDLE"],
                operationKey: "SINV-" + run
            })
        )
        const audits = rows("moqui.entity.EntityAuditLog", {
            changedEntityName: "mantle.party.UserInvitation",
            pkPrimaryValue: invitations.new
        })
        return {stale, first, again, retry, row: invitation(invitations.new), audits}
    },
    then({stale, first, again, retry, row, audits}) {
        stale.error.includes("Confirm it is you") && !stale.invitationId
        first.sent.applied == true && first.sent.mailSent == false && first.sent.linkPending == true
        first.shown.applied == true && tokens.new.length == 43
        first.shown.acceptUrl.endsWith("/i/" + tokens.new)
        again.applied == false && again.reasonCode == "LINK_SHOWN" && !again.acceptUrl
        retry.retried == true && retry.invitationId == invitations.new
        rows("mantle.party.UserInvitation", {emailAddress: email("new")}).length == 1
        row.linkShownDate != null && row.tokenHash != tokens.new
        !JSON.stringify(row).includes(tokens.new)
        audits.some(audit => audit.changedFieldName == "linkShownDate")
        !JSON.stringify(audits).includes(tokens.new)
    }
})

feature(
    "an invitation never carries ADMIN or a sealed right, and another organization is not the operator's; the email links /i/<token>",
    {
        when() {
            const mail = ec.screen
                .makeTest()
                .rootScreen("component://mr-mantle/template/party/StaffInvitation.xml")
                .renderMode("html")
                .render(
                    "",
                    {
                        organizationName: "Invite One Co",
                        inviterName: "Olive",
                        bundleSummary: "Spec",
                        expiresText: "2026-11-14",
                        acceptUrl: "https://boss.example.com/i/TokenForTheMailOnly0000"
                    },
                    null
                )
            return as("sinv.operator." + run, () => ({
                mail: String(mail.output || ""),
                admin: result(S + "invite#User", {
                    emailAddress: email("admin"),
                    firstName: "A",
                    lastName: "Dmin",
                    organizationPartyId: orgId,
                    bundleGroupIdList: ["ADMIN"]
                }),
                sealed: result(S + "invite#User", {
                    emailAddress: email("sealed"),
                    firstName: "S",
                    lastName: "Ealed",
                    organizationPartyId: orgId,
                    bundleGroupIdList: ["SINV_SEALED"]
                }),
                other: result(S + "invite#User", {
                    emailAddress: email("other"),
                    firstName: "O",
                    lastName: "Ther",
                    organizationPartyId: otherOrgId,
                    bundleGroupIdList: ["SINV_BUNDLE"]
                }),
                // the proposal's rows are bounded: at most 50 bundles
                many: result(S + "invite#User", {
                    emailAddress: email("many"),
                    firstName: "M",
                    lastName: "Any",
                    organizationPartyId: orgId,
                    bundleGroupIdList: Array.from({length: 51}, (_, i) => "SINV_BUNDLE_" + i)
                })
            }))
        },
        then({mail, admin, sealed, other, many}) {
            mail.includes("Olive invited you to join Invite One Co") &&
                mail.includes('href="https://boss.example.com/i/TokenForTheMailOnly0000"')
            admin.applied == false && admin.reasonCode == "PRIVILEGED_GROUP"
            sealed.applied == false && sealed.reasonCode == "SEALED_PERMISSION"
            other.error.includes("RECORD_UNAVAILABLE")
            many.error.includes("BUNDLES_TOO_MANY")
            rows("mantle.party.UserInvitation", {emailAddress: email("admin")}).length == 0
            rows("mantle.party.UserInvitation", {emailAddress: email("many")}).length == 0
        }
    }
)

feature("no invitation, account of staff or display gives a group for people from outside, nor does one accepted after the group became such; who invites somebody from outside is told", {
    when() {
        const S_ = "moqui.security.",
            outside = "SINV_OUTSIDE",
            turned = "SINV_TURNED",
            grant = userGroupId =>
                call("create#" + S_ + "UserGroupPermission", {userGroupId, userPermissionId: "EXTERNAL_USER", fromDate: effectiveTime - dayMillis})
        for (const userGroupId of [outside, turned]) {
            call("create#" + S_ + "UserGroup", {userGroupId, description: "Spec " + userGroupId})
            call("create#" + S_ + "CapabilityBundle", {userGroupId, appName: "Spec", description: "Spec " + userGroupId})
        }
        grant(outside)
        const named = {firstName: "Ola", lastName: "Outside", bundleGroupIdList: ["SINV_BUNDLE", outside]},
            refused = [
                ["invite#User", {...named, emailAddress: email("outside")}],
                ["create#StaffAccount", {...named, emailAddress: email("outside"), username: "sinv.outside." + run}],
                ["create#DisplayAccount", {displayName: "Outside", bundleGroupIdList: [outside]}]
            ].map(([name, params]) => result(S + name, {...params, organizationPartyId: orgId}).reasonCode)
        invite("turned", {firstName: "Tove", lastName: "Turned", bundleGroupIdList: [turned]}, "john.doe")
        grant(turned)
        const accepted = as(null, () =>
            result(S + "accept#Invitation", {
                token: tokens.turned,
                username: "sinv.turned." + run,
                newPassword: "Harbour-quartz-49!",
                newPasswordVerify: "Harbour-quartz-49!"
            })
        )
        // the site's identity is a visitor, and is hired
        const visit = call("create#" + S_ + "UserGroupMember", {userGroupId: outside, userId: users.Site, fromDate: effectiveTime - dayMillis})
        ec.message.clearAll()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const sent = result(S + "invite#User", {
                emailAddress: "sinv.site." + run + "@example.com",
                partyId: parties.Site,
                organizationPartyId: orgId,
                bundleGroupIdList: ["SINV_BUNDLE"]
            }),
            told = String(ec.message.messagesString || "")
        // by the address alone, with nobody named: the account that has it
        ec.message.clearAll()
        const byAddress = result(S + "invite#User", {
                emailAddress: "sinv.site." + run + "@example.com",
                organizationPartyId: otherOrgId,
                bundleGroupIdList: ["SINV_BUNDLE"]
            }),
            toldByAddress = String(ec.message.messagesString || "")
        // as it was, for the features after this one
        call("delete#" + S_ + "UserGroupMember", {userGroupMemberId: visit.userGroupMemberId})
        for (const entity of ["UserInvitationGroup", "UserInvitation"])
            for (const {invitationId} of [sent, byAddress]) ec.entity.find("mantle.party." + entity).condition({userInvitationId: invitationId}).deleteAll()
        return {refused, accepted, sent, told, byAddress, toldByAddress, made: rows(S_ + "UserAccount", {emailAddress: email("outside")}).length + rows(S_ + "UserAccount", {emailAddress: email("turned")}).length}
    },
    then({refused, accepted, sent, told, byAddress, toldByAddress, made}) {
        assert.deepEqual(refused, ["OUTSIDE_GROUP", "OUTSIDE_GROUP", "OUTSIDE_GROUP"])
        accepted.applied == false && accepted.reasonCode == "GRANT_CHANGED"
        made == 0
        sent.applied == true
        told.includes("is in SINV_OUTSIDE, for people from outside, and stays an outside one")
        byAddress.applied == true
        toldByAddress.includes("is in SINV_OUTSIDE, for people from outside")
    }
})

feature("acceptance makes exactly one account, in the invitation's organization with its bundles, and the token is single use", {
    when() {
        return as(null, () => {
            const summary = result(S + "get#InvitationSummary", {token: tokens.new})
            const accepted = result(S + "accept#Invitation", {
                token: tokens.new,
                username: "sinv.new." + run,
                userFullName: "Nell New",
                newPassword: "Harbour-quartz-49!",
                newPasswordVerify: "Harbour-quartz-49!",
                // not parameters of the redemption: ignored
                organizationPartyId: otherOrgId,
                bundleGroupIdList: ["ADMIN"]
            })
            const again = result(S + "accept#Invitation", {
                token: tokens.new,
                username: "sinv.new2." + run,
                newPassword: "Harbour-quartz-49!",
                newPasswordVerify: "Harbour-quartz-49!"
            })
            const spent = result(S + "get#InvitationSummary", {token: tokens.new})
            const unknown = result(S + "check#InvitationToken", {token: "NoSuchInvitationToken0000", routeName: "i"})
            return {summary, accepted, again, spent, unknown}
        })
    },
    then({summary, accepted, again, spent, unknown}) {
        summary.step == "invitation" && summary.accountMode == "create" && summary.organizationName == "Invite One Co"
        summary.bundleList[0].description == "Spec SINV_BUNDLE" && !JSON.stringify(summary).includes('"SINV_BUNDLE"')
        accepted.applied == true && accepted.accountCreated == true && accepted.step == "done"
        const accounts = rows("moqui.security.UserAccount", {emailAddress: email("new")})
        accounts.length == 1 && accounts[0].userId == accepted.userId && accounts[0].currentPassword != null
        rows("mantle.party.PartyRelationship", {fromPartyId: accounts[0].partyId, toPartyId: orgId}).length == 1
        rows("mantle.party.PartyRelationship", {fromPartyId: accounts[0].partyId, toPartyId: otherOrgId}).length == 0
        const groups = rows("moqui.security.UserGroupMember", {userId: accepted.userId}).map(row => row.userGroupId)
        groups.includes("SINV_BUNDLE") && !groups.includes("ADMIN")
        invitation(invitations.new).statusId == "UinvAccepted"
        again.applied == false && again.reasonCode == "INVITATION_SPENT"
        rows("moqui.security.UserAccount", {username: "sinv.new2." + run}).length == 0
        // within fifteen minutes the holder sees the done step; nothing more of the invitation
        spent.step == "done" && spent.emailAddress == null
        unknown.valid == true && unknown.routeContext.open == false
    }
})

feature("a resend invalidates the earlier token; revoked, expired and wrong-address tokens are refused", {
    when() {
        invite("resent", {firstName: "Rae", lastName: "Resent", bundleGroupIdList: ["SINV_BUNDLE"]})
        const firstToken = tokens.resent
        // a new link asks who the sender is, as an invitation does
        const unsure = as("sinv.operator." + run, () => result(S + "resend#Invitation", {
            invitationId: invitations.resent,
            expectedRevision: result(S + "find#Invitations", {text: email("resent")}).invitationList[0].revision
        }), 10)
        const resent = as("sinv.operator." + run, () => {
            const out = result(S + "resend#Invitation", {
                invitationId: invitations.resent,
                expectedRevision: result(S + "find#Invitations", {text: email("resent")}).invitationList[0].revision
            })
            tokens.resent = tokenOf(result(S + "reveal#InvitationLink", {invitationId: invitations.resent}).acceptUrl)
            return out
        })
        const afterResend = as(null, () => ({
            first: result(S + "get#InvitationSummary", {token: firstToken}),
            second: result(S + "get#InvitationSummary", {token: tokens.resent})
        }))
        // the wrong account: signed in with another address
        const wrong = as("sinv.operator." + run, () => result(S + "accept#Invitation", {token: tokens.resent}))
        const revoked = as("sinv.operator." + run, () =>
            result(S + "revoke#Invitation", {
                invitationId: invitations.resent,
                expectedRevision: result(S + "find#Invitations", {text: email("resent")}).invitationList[0].revision,
                reason: "Hired elsewhere"
            })
        )
        const afterRevoke = as(null, () =>
            result(S + "accept#Invitation", {
                token: tokens.resent,
                username: "sinv.rae." + run,
                newPassword: "Harbour-quartz-50!",
                newPasswordVerify: "Harbour-quartz-50!"
            })
        )
        invite("expired", {firstName: "Eve", lastName: "Expired", bundleGroupIdList: ["SINV_BUNDLE"]})
        {
            const v = ec.entity.makeValue("mantle.party.UserInvitation")
            v.setFields(
                {userInvitationId: invitations.expired, expireDate: new Date(effectiveTime - 60000).toISOString()},
                true,
                null,
                null
            )
            v.update()
        }
        const expired = as(null, () => result(S + "get#InvitationSummary", {token: tokens.expired}))
        const listed = as("sinv.operator." + run, () => result(S + "find#Invitations", {state: "expired"}))
        return {unsure, resent, afterResend, wrong, revoked, afterRevoke, expired, listed}
    },
    then({unsure, resent, afterResend, wrong, revoked, afterRevoke, expired, listed}) {
        unsure.error.includes("Confirm it is you") && !unsure.applied
        resent.applied == true && resent.linkPending == true
        afterResend.first.step == "spent" && afterResend.first.message == "This invitation is no longer valid"
        afterResend.second.step == "invitation"
        wrong.applied == false && wrong.reasonCode == "WRONG_ACCOUNT"
        revoked.applied == true
        afterRevoke.reasonCode == "INVITATION_SPENT"
        rows("moqui.security.UserAccount", {username: "sinv.rae." + run}).length == 0
        expired.step == "spent"
        listed.invitationList.some(row => row.invitationId == invitations.expired && row.stateText == "Expired")
        !JSON.stringify(listed).includes("tokenHash")
    }
})

feature("another organization's staff and a site identity need ADMIN_IDENTITY_GLOBAL, at invitation and acceptance", {
    when() {
        const plain = invite("staff", {emailAddress: "sinv.existing." + run + "@example.com", bundleGroupIdList: ["SINV_BUNDLE"]})
        const site = invite("site", {emailAddress: "sinv.site." + run + "@example.com", bundleGroupIdList: ["SINV_BUNDLE"]})
        invite(
            "siteGlobal",
            {emailAddress: "sinv.site." + run + "@example.com", bundleGroupIdList: ["SINV_BUNDLE"]},
            "sinv.global." + run
        )
        // the inviter's ADMIN_IDENTITY_GLOBAL ends before the site identity accepts
        const ended = rows("moqui.security.UserGroupMember", {userGroupId: "SINV_GLOBAL", userId: users.Global})[0]
        ended.set("thruDate", new Date(Date.now() - 1000))
        ended.update()
        const accepted = as("sinv.site." + run, () => result(S + "accept#Invitation", {token: tokens.siteGlobal}), 10)
        return {plain: plain.sent, site: site.sent, accepted}
    },
    then({plain, site, accepted}) {
        plain.applied == false && plain.reasonCode == "IDENTITY_GLOBAL"
        site.applied == false && site.reasonCode == "IDENTITY_GLOBAL"
        accepted.applied == false && accepted.reasonCode == "IDENTITY_GLOBAL"
        rows("mantle.party.PartyRelationship", {fromPartyId: parties.Site, toPartyId: orgId}).length == 0
        invitation(invitations.siteGlobal).statusId == "UinvPending"
    }
})

feature("an existing account is linked after it signs in, not duplicated; a proposal changed to name ADMIN is refused", {
    when() {
        // the inviter of another organization's staff holds ADMIN_IDENTITY_GLOBAL
        call("create#moqui.security.UserGroupMember", {
            userGroupId: "SINV_GLOBAL",
            userId: users.Global,
            fromDate: Date.now() - 500
        })
        invite(
            "existing",
            {emailAddress: "sinv.existing." + run + "@example.com", bundleGroupIdList: ["SINV_BUNDLE"]},
            "sinv.global." + run
        )
        const anonymous = as(null, () => ({
            summary: result(S + "get#InvitationSummary", {token: tokens.existing}),
            accept: result(S + "accept#Invitation", {
                token: tokens.existing,
                username: "sinv.dup." + run,
                newPassword: "Harbour-quartz-50!",
                newPasswordVerify: "Harbour-quartz-50!"
            })
        }))
        // The invitation grants immediate access. A scheduled return must retain its own identity and start.
        const next = effectiveTime + dayMillis
        const group = {userGroupId: "SINV_BUNDLE", userId: users.Existing}
        const future = call("create#moqui.security.UserGroupMember", {...group, fromDate: next})
        // who accepts gives nothing, so their sign-in may be old
        const linked = as("sinv.existing." + run, () => result(S + "accept#Invitation", {token: tokens.existing}), 10)
        invite("tampered", {firstName: "Tom", lastName: "Tampered", bundleGroupIdList: ["SINV_BUNDLE"]})
        {
            // a bundle added to the proposal's rows behind the services is read at acceptance and refused
            const v = ec.entity.makeValue("mantle.party.UserInvitationGroup")
            v.setFields({userInvitationId: invitations.tampered, userGroupId: "ADMIN", sequenceNum: 2}, true, null, null)
            v.create()
        }
        const tampered = as(null, () =>
            result(S + "accept#Invitation", {
                token: tokens.tampered,
                username: "sinv.tom." + run,
                newPassword: "Harbour-quartz-50!",
                newPasswordVerify: "Harbour-quartz-50!"
            })
        )
        const periods = rows("moqui.security.UserGroupMember", group)
        return {anonymous, linked, tampered, next, future, periods}
    },
    then({anonymous, linked, tampered, next, future, periods}) {
        periods.length == 2
        periods.some(
            p => p.userGroupMemberId == future.userGroupMemberId && ec.user.timestampMillis(p.fromDate) == next && !p.thruDate
        )
        periods.some(p => p.userGroupMemberId != future.userGroupMemberId && ec.user.timestampMillis(p.thruDate) == next)
        anonymous.summary.accountMode == "signIn"
        anonymous.accept.reasonCode == "ACCOUNT_EXISTS"
        linked.applied == true && linked.accountCreated == false && linked.userId == users.Existing
        invitation(invitations.existing).statusId == "UinvAccepted"
        rows("moqui.security.UserAccount", {emailAddress: "sinv.existing." + run + "@example.com"}).length == 1
        rows("mantle.party.PartyRelationship", {fromPartyId: parties.Existing, toPartyId: orgId}).length == 1
        tampered.applied == false && tampered.reasonCode == "GRANT_CHANGED"
        rows("moqui.security.UserAccount", {username: "sinv.tom." + run}).length == 0
        invitation(invitations.tampered).statusId == "UinvPending"
    }
})

feature("an invitation open for an account's address is revoked when an administrator gives the account another one", {
    when() {
        const userId = "SINV_MOVED_" + run
        call("create#moqui.security.UserAccount", {userId, username: "sinv.moved." + run, emailAddress: email("moved")})
        invite("moved", {bundleGroupIdList: ["SINV_BUNDLE"]})
        invite("stays", {bundleGroupIdList: ["SINV_BUNDLE"], firstName: "Sinv", lastName: "Stays"})
        const before = invitation(invitations.moved).statusId
        call("org.moqui.impl.UserServices.update#UserAccount", {userId, emailAddress: email("moved.new")})
        return {before, after: invitation(invitations.moved), other: invitation(invitations.stays)}
    },
    then({before, after, other}) {
        before == "UinvPending"
        after.statusId == "UinvRevoked"
        after.revokedDate != null
        other.statusId == "UinvPending"
    }
})

feature("an invitation open for an account's address is revoked when the account is closed, by who closed it, and stays so when it opens", {
    when() {
        const userId = "SINV_CLOSED_" + run
        call("create#moqui.security.UserAccount", {userId, username: "sinv.closed." + run, emailAddress: email("closed")})
        invite("closed", {bundleGroupIdList: ["SINV_BUNDLE"]})
        const before = invitation(invitations.closed).statusId
        call("update#moqui.security.UserAccount", {userId, disabled: "Y"})
        const after = invitation(invitations.closed)
        // sent while it is closed, for the account as it opens again
        invite("closed", {bundleGroupIdList: ["SINV_BUNDLE"]})
        call("update#moqui.security.UserAccount", {userId, disabled: "N"})
        return {before, after, closer: ec.user.userId, newer: invitation(invitations.closed)}
    },
    then({before, after, closer, newer}) {
        before == "UinvPending"
        after.statusId == "UinvRevoked"
        after.revokedByUserId == closer
        newer.statusId == "UinvPending"
    }
})

feature("a bundle whose group requires a factor leaves the acceptance at the factor step, a wrong code refused", {
    when() {
        const {partyId} = call("mantle.party.PartyServices.create#Person", {firstName: "Fay", lastName: "Factor"})
        call("update#mantle.party.Party", {partyId, ownerPartyId: orgId})
        invite("factor", {partyId, bundleGroupIdList: ["SINV_FACTOR"]})
        const steps = as(null, () => {
            const before = result(S + "get#InvitationSummary", {token: tokens.factor})
            const accepted = result(S + "accept#Invitation", {
                token: tokens.factor,
                username: "sinv.fay." + run,
                newPassword: "Harbour-quartz-49!",
                newPasswordVerify: "Harbour-quartz-49!"
            })
            // another holder of the link (no session of the acceptance here, no one signed in) never sees the key
            const elsewhere = result(S + "get#InvitationSummary", {token: tokens.factor})
            const refusedElsewhere = result(S + "confirm#InvitationFactor", {token: tokens.factor, code: "000000"})
            return {before, accepted, elsewhere, refusedElsewhere}
        })
        const own = as("sinv.fay." + run, () => ({
            step: result(S + "get#InvitationSummary", {token: tokens.factor}),
            wrong: result(S + "confirm#InvitationFactor", {token: tokens.factor, code: "000000"})
        }))
        return Object.assign(steps, own)
    },
    then({before, accepted, elsewhere, refusedElsewhere, step, wrong}) {
        before.factorRequired == true
        accepted.applied == true && accepted.step == "factor"
        // a person known before who leaves the display name empty has their own
        rows("moqui.security.UserAccount", {userId: accepted.userId})[0].userFullName == "Fay Factor"
        elsewhere.step != "factor" && elsewhere.factor == null
        refusedElsewhere.reasonCode == "INVITATION_SPENT"
        step.step == "factor" && step.factor.qrUri.startsWith("otpauth://totp/")
        wrong.applied == false && wrong.reasonCode == "CODE_INVALID"
        rows("moqui.security.UserAuthcFactor", {userId: accepted.userId}).length == 1
    }
})

// SEC-BOS-84: a group granting a sealed permission is given by invitation only by a holder of it, checked at the invitation and
// against the inviter again at acceptance; the operator, who does not hold it, was refused above
feature("a holder of a sealed permission (ADMIN) invites into a group that grants it, and the acceptance gives the membership", {
    when() {
        const sent = invite(
            "sealedHolder",
            {firstName: "Hal", lastName: "Holder", bundleGroupIdList: ["SINV_SEALED"]},
            "john.doe"
        )
        const accepted = as(null, () =>
            result(S + "accept#Invitation", {
                token: tokens.sealedHolder,
                username: "sinv.hal." + run,
                newPassword: "Harbour-quartz-49!",
                newPasswordVerify: "Harbour-quartz-49!"
            })
        )
        return {sent: sent.sent, accepted}
    },
    then({sent, accepted}) {
        sent.applied == true
        accepted.applied == true
        rows("moqui.security.UserGroupMember", {userId: accepted.userId, userGroupId: "SINV_SEALED"}).length == 1
        invitation(invitations.sealedHolder).statusId == "UinvAccepted"
        invitation(invitations.sealedHolder).userId == accepted.userId
    }
})

// plans/archive/Data-Model-Review.md M7, 12 #41: with a mail server the invitation's mail is one delivery of the outbound ledger, queued
// with the invitation and sent once it commits; its build makes the link's token at the attempt (only the hash kept, and no
// stored message keeps the link), and a resend's delivery replaces the earlier send's, whose retry is suppressed
feature("with a mail server the invitation's mail is a queued delivery whose attempt makes the link, kept in no stored message", {
    when() {
        const capture = ec.factory.getTool("MailCapture")
        const template = rows("moqui.basic.email.EmailTemplate", {emailTemplateId: "MANTLE_STAFF_INVITATION"})[0]
        if (!rows("moqui.basic.email.EmailServer", {emailServerId: "SINV_SMTP"}).length)
            call("create#moqui.basic.email.EmailServer", {
                emailServerId: "SINV_SMTP",
                smtpHost: "127.0.0.1",
                smtpPort: "9",
                smtpStartTls: "N"
            })
        call("update#moqui.basic.email.EmailTemplate", {
            emailTemplateId: "MANTLE_STAFF_INVITATION",
            emailServerId: "SINV_SMTP",
            fromAddress: "staff@example.com"
        })
        capture.enable()
        capture.clear()
        try {
            const sent = as("sinv.operator." + run, () =>
                result(S + "invite#User", {
                    emailAddress: email("mailed"),
                    organizationPartyId: orgId,
                    firstName: "Mia",
                    lastName: "Mailed",
                    bundleGroupIdList: ["SINV_BUNDLE"],
                    baseUrl: "https://boss.example.com"
                })
            )
            assert(ec.factory.waitWorkerPoolEmpty(50), "Invitation mail worker pool did not drain")
            const delivery = rows("mantle.party.MessageDelivery", {messageDeliveryId: sent.deliveryId})[0]
            const attempt = rows("mantle.party.MessageDeliveryAttempt", {messageDeliveryId: sent.deliveryId})[0]
            const message = capture.last() || {}
            const token = tokenOf(
                (String(message.body || "").match(/https:\/\/boss\.example\.com\/i\/[A-Za-z0-9_-]+/) || [""])[0]
            )
            const row = invitation(sent.invitationId)
            // a resend: the earlier send's delivery, tried again, is no longer the invitation's
            const resent = as("sinv.operator." + run, () =>
                result(S + "resend#Invitation", {
                    invitationId: sent.invitationId,
                    expectedRevision: String(ec.user.timestampMillis(row.lastUpdatedStamp))
                })
            )
            assert(ec.factory.waitWorkerPoolEmpty(50), "Invitation mail worker pool did not drain")
            call("update#mantle.party.MessageDelivery", {
                messageDeliveryId: sent.deliveryId,
                statusId: "MdsRetry",
                nextAttemptDate: new Date(Date.now() - 1000)
            })
            call("mantle.party.MessageServices.attempt#Delivery", {deliveryId: sent.deliveryId})
            return {
                sent,
                delivery,
                attempt,
                token,
                invitationRow: row,
                hashMatches: !!token && ec.user.singleUseCodeHash(token) === row.tokenHash,
                resent,
                replaced: rows("mantle.party.MessageDelivery", {messageDeliveryId: sent.deliveryId})[0],
                resentDelivery: rows("mantle.party.MessageDelivery", {messageDeliveryId: resent.deliveryId})[0]
            }
        } finally {
            call("update#moqui.basic.email.EmailTemplate", {
                emailTemplateId: "MANTLE_STAFF_INVITATION",
                emailServerId: template.emailServerId,
                fromAddress: template.fromAddress || ""
            })
        }
    },
    then({sent, delivery, attempt, token, invitationRow, hashMatches, resent, replaced, resentDelivery}) {
        sent.applied == true && sent.mailSent == true && sent.linkPending == false
        // the answers keep their names (invitationId, deliveryId); the rows are keyed by their entities (K3)
        invitationRow.userInvitationId == sent.invitationId && delivery.messageDeliveryId == sent.deliveryId
        delivery.sourceEnumId == "MdsrcUserInvitation" && delivery.recordId == sent.invitationId
        delivery.statusId == "MdsSent"
        attempt.emailMessageId == null
        token.length > 20 && hashMatches
        resent.applied == true && resent.deliveryId != sent.deliveryId
        resentDelivery.statusId == "MdsSent"
        replaced.statusId == "MdsSuppressed"
    }
})
