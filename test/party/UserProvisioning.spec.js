// People's entry into the account lifecycle (mantle.party.IdentityServices request#Provisioning and request#AccessEnd; mr-boss
// design-admin §4.1 Provisioning from People, impl-people P7): one operation per key, its steps waiting for an identity operator
// when the HR officer who hired could not run them, and the operator's retry sending the invitation; an access end for one
// employer keeping the account's access for the other, and the last employer's ending its memberships; the account closed with a
// separation that says so, now or on its date, given back by a withdrawal and restored for a person hired again.
// Standalone: spec-local organizations, people, groups, a registered bundle and accounts; the calls run with authorization on, as
// the services' own checks and the identity scope read it. Run: ./moq test mr-mantle --spec UserProvisioning
const S = "mantle.party.IdentityServices."
const P = "mantle.humanres.PeopleServices."
const prefix = "UPROV_SPEC"
const since = "2001-01-01T00:00:00Z"
const day = 86400000
const state = {}

// confirmed: the user has just said who they are (reauthenticate#User), as ending another account's sessions and keys needs
function as(username, service, parameters = {}, confirmed = false) {
    ec.user.internalLoginUser(username)
    if (confirmed)
        ec.service
            .sync()
            .name("org.moqui.sso.RecentAuthServices.reauthenticate#User")
            .parameters({password: "Lantern-quartz-41!"})
            .disableAuthz()
            .call()
    ec.artifactExecution.enableAuthz()
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
}
const code = out => out.reasonCode || (out.error ? /[A-Z][A-Z0-9_]{3,}(?=:)/.exec(out.error)?.[0] || out.error : "")
const rows = (entity, conditions) => Array.from(ec.entity.find(entity).condition(conditions).disableAuthz().list())
const one = (entity, conditions) => ec.entity.find(entity).condition(conditions).disableAuthz().one()
const steps = operationId =>
    rows("mantle.party.UserLifecycleOperationStep", {userLifecycleOperationId: operationId})
        .sort((a, b) => a.stepSeqId.localeCompare(b.stepSeqId))
        .map(
            step =>
                step.stepKind +
                ":" +
                step.statusId.replace("Ulst", "") +
                (step.reasonCode === "OPERATOR_REQUIRED" ? "(operator)" : "")
        )
        .join(",")
function organization(key, name) {
    const partyId = prefix + "_" + key
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
    call("create#mantle.party.Organization", {partyId, organizationName: name})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    return partyId
}
function group(userGroupId, permissions) {
    call("create#moqui.security.UserGroup", {userGroupId, description: "Spec " + userGroupId})
    for (const permission of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId, userPermissionId: permission, fromDate: since})
}
// a person (with an account, when username is given) related to the organizations
function person(key, organizations, username = null, relationshipTypeEnumId = "PrtEmployee") {
    const partyId = call("mantle.party.PartyServices.create#Person", {firstName: key, lastName: "Provision"}).partyId
    call("mantle.party.ContactServices.create#EmailAddress", {
        emailAddress: key.toLowerCase() + ".uprov@example.com",
        partyId,
        contactMechPurposeId: "EmailWork"
    })
    for (const toPartyId of organizations)
        if (relationshipTypeEnumId === "PrtEmployee")
            call("mantle.humanres.EmploymentServices.create#Employment", {fromPartyId: partyId, toPartyId, fromDate: since})
        else
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId,
                fromPartyId: partyId,
                toPartyId,
                toRoleTypeId: "OrgInternal",
                fromDate: since
            })
    const userId = username
        ? call("mantle.party.PartyServices.create#PartyUserAccount", {
              partyId,
              emailAddress: username + "@example.com",
              username,
              newPassword: "Lantern-quartz-41!",
              newPasswordVerify: "Lantern-quartz-41!"
          }).userId
        : null
    return {partyId, userId, username}
}
const member = (userGroupId, userId) => call("create#moqui.security.UserGroupMember", {userGroupId, userId, fromDate: since})
// an applied People change of the person at the organization, asked for by the user (the People fact the requests are made from)
function change(partyId, organizationPartyId, kind, requestedByUserId, extra = {}) {
    const relationship = rows("mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtEmployee",
        fromPartyId: partyId,
        toPartyId: organizationPartyId
    })[0]
    return call(
        "create#mantle.humanres.employment.EmploymentChange",
        Object.assign(
            {
                partyRelationshipId: relationship?.partyRelationshipId || null,
                partyId,
                organizationPartyId,
                changeKindEnumId: kind,
                statusId: "EchApplied",
                effectiveDate: ec.user.nowTimestamp,
                requestedByUserId,
                requestedDate: ec.user.nowTimestamp,
                appliedDate: ec.user.nowTimestamp
            },
            extra
        )
    ).employmentChangeId
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        state.orgA = organization("A", "Provision Spec A")
        state.orgB = organization("B", "Provision Spec B")
        group(prefix + "_OPERATORS", ["ADMIN_IDENTITY_VIEW", "ADMIN_IDENTITY_MANAGE"])
        group(prefix + "_HR", ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"])
        group(prefix + "_STAFF", [])
        call("create#moqui.security.CapabilityBundle", {
            userGroupId: prefix + "_STAFF",
            appName: "Spec",
            description: "Spec staff"
        })
        // a bundle only an identity operator may give (its delegable permission)
        group(prefix + "_KEYS", [])
        call("create#moqui.security.CapabilityBundle", {
            userGroupId: prefix + "_KEYS",
            appName: "Spec",
            description: "Spec keys",
            delegablePermissionId: "ADMIN_IDENTITY_MANAGE"
        })
        state.operator = person("Operator", [state.orgA, state.orgB], "uprov.operator", "PrtAgent")
        member(prefix + "_OPERATORS", state.operator.userId)
        state.hr = person("Hr", [state.orgA], "uprov.hr", "PrtAgent")
        member(prefix + "_HR", state.hr.userId)
        state.reader = person("Reader", [state.orgA], "uprov.reader", "PrtAgent")
    },
    cleanupSpec() {
        ec.message.clearErrors()
        ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
})

feature(
    "an HR officer's hire with an account asked records one provisioning operation per key, its account steps waiting for an identity operator; the operator's retry sends the invitation of the work address with the proposal",
    {
        when() {
            const out = {}
            const hired = person("Hired", [state.orgA])
            const changeId = change(hired.partyId, state.orgA, "EckHire", state.hr.userId, {accessRequested: "Y"})
            const plain = change(person("Plain", [state.orgA]).partyId, state.orgA, "EckHire", state.hr.userId, {
                accessRequested: "N"
            })
            const proposal = {bundleGroupIdList: [prefix + "_STAFF"]}
            out.reader = code(
                as(state.reader.username, S + "request#Provisioning", Object.assign({employmentChangeId: changeId}, proposal))
            )
            out.notAsked = code(
                as(state.hr.username, S + "request#Provisioning", Object.assign({employmentChangeId: plain}, proposal))
            )
            out.unregistered = code(
                as(state.hr.username, S + "request#Provisioning", {employmentChangeId: changeId, bundleGroupIdList: ["ADMIN"]})
            )
            // a bundle the HR officer may not give, even by Mantle's service directly (P7 review)
            out.notYours = code(
                as(state.hr.username, S + "request#Provisioning", {
                    employmentChangeId: changeId,
                    bundleGroupIdList: [prefix + "_STAFF", prefix + "_KEYS"]
                })
            )
            const first = as(
                state.hr.username,
                S + "request#Provisioning",
                Object.assign({employmentChangeId: changeId}, proposal)
            )
            const again = as(
                state.hr.username,
                S + "request#Provisioning",
                Object.assign({employmentChangeId: changeId}, proposal)
            )
            out.once = [first.error, first.retried, again.retried, again.operationId === first.operationId]
            const operation = one("mantle.party.UserLifecycleOperation", {userLifecycleOperationId: first.operationId})
            out.operation = [
                operation.kindEnumId,
                operation.organizationPartyId === state.orgA,
                operation.userId || "",
                operation.statusId
            ]
            out.steps = steps(first.operationId)
            // the employer's identity operators are told, on the IdentityOperatorRequest topic (the user's call, Nov 11): the
            // operator of A, not the HR officer who asked; the title names the person and employer only
            const told = userId =>
                Array.from(
                    ec.entity
                        .find("moqui.security.user.NotificationMessageUser")
                        .condition("userId", userId)
                        .disableAuthz()
                        .list()
                )
                    .map(row =>
                        one("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId})
                    )
                    .filter(
                        message =>
                            message?.topic === "IdentityOperatorRequest" &&
                            String(message.messageJson || "").includes(first.operationId)
                    )
            const notices = told(state.operator.userId)
            out.told = [notices.length, notices[0]?.titleText || "", told(state.hr.userId).length]
            out.recorded =
                one("mantle.humanres.employment.EmploymentChange", {employmentChangeId: changeId}).accessOperationId ===
                first.operationId
            out.operations = rows("mantle.party.UserLifecycleOperation", {sourceReference: "EmploymentChange:" + changeId}).length
            // the identity operator runs the invitation as themselves, under Admin's delegation rules
            const invite = rows("mantle.party.UserLifecycleOperationStep", {
                userLifecycleOperationId: first.operationId,
                stepKind: "invite"
            })[0]
            const retried = as(state.operator.username, S + "retry#LifecycleStep", {
                operationId: first.operationId,
                stepSeqId: invite.stepSeqId
            })
            out.retried = [retried.error, retried.applied]
            out.after = steps(first.operationId)
            const invitation = rows("mantle.party.UserInvitation", {partyId: hired.partyId})[0]
            out.invitation = invitation
                ? [
                      invitation.emailAddress,
                      invitation.organizationPartyId === state.orgA,
                      rows("mantle.party.UserInvitationGroup", {userInvitationId: invitation.userInvitationId})
                          .map(group => group.userGroupId)
                          .join(","),
                      invitation.inviterUserId === state.operator.userId
                  ]
                : []
            out.again =
                as(state.hr.username, S + "request#Provisioning", Object.assign({employmentChangeId: changeId}, proposal))
                    .operationId === first.operationId
            out.invitations = rows("mantle.party.UserInvitation", {partyId: hired.partyId}).length
            return out
        },
        then(out) {
            out.reader === "RECORD_UNAVAILABLE"
            out.notAsked === "NOT_REQUESTED"
            out.unregistered === "GRANT_INVALID"
            out.notYours === "GRANT_NOT_YOURS"
            out.told.join("|") === "1|An account to set up: Hired Provision (Provision Spec A)|0"
            out.once.join("|") === "|false|true|true"
            out.operation.join("|") === "UlkProvision|true||UlopAttention"
            out.steps === "membership:Done,invite:Waiting(operator),grants:Skipped,notify:Waiting"
            out.recorded === true
            out.operations === 1
            out.retried.join("|") === "|true"
            out.after.startsWith("membership:Done,invite:Done,grants:Skipped,notify:")
            out.invitation.join("|") === "hired.uprov@example.com|true|" + prefix + "_STAFF|true"
            out.again === true
            out.invitations === 1
        }
    }
)

feature(
    "an access end for one employer keeps the account's access for the other; the last employer's ends its memberships, waiting for an identity operator when an HR officer asks",
    {
        when() {
            const out = {}
            const both = person("Both", [state.orgA, state.orgB], "uprov.both")
            member(prefix + "_STAFF", both.userId)
            // separated from A: the employment ends, the account still works for B
            const relationA = rows("mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtEmployee",
                fromPartyId: both.partyId,
                toPartyId: state.orgA
            })[0]
            call("update#mantle.party.PartyRelationship", {
                partyRelationshipId: relationA.partyRelationshipId,
                thruDate: ec.user.nowTimestamp
            })
            const fromA = change(both.partyId, state.orgA, "EckSeparation", state.operator.userId)
            const ended = as(state.operator.username, S + "request#AccessEnd", {employmentChangeId: fromA})
            out.fromA = [ended.error, steps(ended.operationId)]
            out.reason =
                rows("mantle.party.UserLifecycleOperationStep", {userLifecycleOperationId: ended.operationId, stepKind: "endMemberships"})[0]
                    ?.reason || ""
            out.kept = rows("moqui.security.UserGroupMember", {userId: both.userId, userGroupId: prefix + "_STAFF"}).filter(
                row => row.thruDate == null
            ).length
            out.retry = as(state.operator.username, S + "request#AccessEnd", {employmentChangeId: fromA}).retried
            // separated from B too, asked by B's HR officer (no identity authority): the memberships' end waits for the operator
            const hrB = person("HrB", [state.orgB], "uprov.hrb", "PrtAgent")
            member(prefix + "_HR", hrB.userId)
            const relationB = rows("mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtEmployee",
                fromPartyId: both.partyId,
                toPartyId: state.orgB
            })[0]
            call("update#mantle.party.PartyRelationship", {
                partyRelationshipId: relationB.partyRelationshipId,
                thruDate: ec.user.nowTimestamp
            })
            const fromB = change(both.partyId, state.orgB, "EckSeparation", state.operator.userId)
            const waiting = as(hrB.username, S + "request#AccessEnd", {employmentChangeId: fromB})
            out.fromB = [waiting.error, steps(waiting.operationId)]
            out.stillMember = rows("moqui.security.UserGroupMember", {
                userId: both.userId,
                userGroupId: prefix + "_STAFF"
            }).filter(row => row.thruDate == null).length
            const memberships = rows("mantle.party.UserLifecycleOperationStep", {
                userLifecycleOperationId: waiting.operationId,
                stepKind: "endMemberships"
            })[0]
            const done = as(state.operator.username, S + "retry#LifecycleStep", {
                operationId: waiting.operationId,
                stepSeqId: memberships.stepSeqId
            })
            out.done = [done.error, done.applied]
            out.endedMember = rows("moqui.security.UserGroupMember", {
                userId: both.userId,
                userGroupId: prefix + "_STAFF"
            }).filter(row => row.thruDate == null).length
            // a person with no account has nothing to end
            const noAccount = person("NoAccount", [state.orgA])
            out.none = code(
                as(state.operator.username, S + "request#AccessEnd", {
                    employmentChangeId: change(noAccount.partyId, state.orgA, "EckSeparation", state.operator.userId)
                })
            )
            return out
        },
        then(out) {
            out.fromA.join("|") === "|endRelationships:Done,endMemberships:Skipped"
            out.reason.includes("Provision Spec B")
            out.kept === 1
            out.retry === true
            out.fromB.join("|") === "|endRelationships:Done,revokeSessions:Waiting(operator),endMemberships:Waiting(operator)"
            out.stillMember === 1
            out.done.join("|") === "|true"
            out.endedMember === 0
            out.none === "NO_ACCOUNT"
        }
    }
)

feature("an operator's access end of a person whose access only a wider administrator gives names what stays open, and such an operator is told and ends it", {
    when() {
        const out = {}
        // a bundle that the holders of ADMIN_ACCESS_MANAGE assign, and an operator who holds that permission too
        group(prefix + "_APPADMIN", [])
        call("create#moqui.security.CapabilityBundle", {
            userGroupId: prefix + "_APPADMIN",
            appName: "Spec",
            description: "Spec app administrators",
            delegablePermissionId: "ADMIN_ACCESS_MANAGE"
        })
        group(prefix + "_WIDER", ["ADMIN_IDENTITY_VIEW", "ADMIN_IDENTITY_MANAGE", "ADMIN_ACCESS_MANAGE"])
        const wider = person("Wider", [state.orgA], "uprov.wider", "PrtAgent")
        member(prefix + "_WIDER", wider.userId)
        const leaver = person("Leaver", [state.orgA], "uprov.leaver")
        member(prefix + "_APPADMIN", leaver.userId)
        const ended = as(state.operator.username, S + "request#AccessEnd", {
            employmentChangeId: change(leaver.partyId, state.orgA, "EckSeparation", state.operator.userId)
        })
        const stepRows = rows("mantle.party.UserLifecycleOperationStep", {userLifecycleOperationId: ended.operationId})
        const memberships = stepRows.find(step => step.stepKind === "endMemberships")
        out.first = [ended.error, ended.statusId, steps(ended.operationId)]
        out.code = memberships.reasonCode
        out.reason = memberships.reason
        out.told = rows("moqui.security.user.NotificationMessageUser", {userId: wider.userId}).filter(row => {
            const message = one("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId})
            return (
                message?.topic === "IdentityOperatorRequest" && String(message.messageJson || "").includes(ended.operationId)
            )
        }).length
        const done = as(wider.username, S + "retry#LifecycleStep", {
            operationId: ended.operationId,
            stepSeqId: memberships.stepSeqId
        })
        out.done = [done.error, done.applied]
        out.open = rows("moqui.security.UserGroupMember", {userId: leaver.userId}).filter(row => row.thruDate == null).length
        return out
    },
    then(out) {
        out.first.join("|") === "|UlopAttention|endRelationships:Done,revokeSessions:Failed,endMemberships:Failed"
        out.code === "IDENTITY_PRIVILEGED"
        out.reason.endsWith("the account keeps its memberships until someone who may act on the account runs this step again")
        out.told === 1
        out.done.join("|") === "|true"
        out.open === 0
    }
})

// ===== the account closed with a separation (EmploymentChange closeAccount) =====
// a person of A who left at the date, with an account, a membership, an app password and an SSH key
function leaver(key, effectiveDate, closeAccount) {
    const who = person(key, [state.orgA], "uprov." + key.toLowerCase())
    member(prefix + "_STAFF", who.userId)
    call("create#moqui.security.UserAppPassword", {
        appPasswordId: prefix + "_APP_" + key,
        userId: who.userId,
        name: "Phone mail",
        passwordHash: "uprov-" + key,
        createdDate: ec.user.nowTimestamp
    })
    call("create#moqui.security.UserSshKey", {
        sshKeyId: prefix + "_SSH_" + key,
        userId: who.userId,
        fingerprint: "SHA256:uprov" + key,
        publicKey: "ssh-ed25519 AAAA uprov",
        fromDate: ec.user.nowTimestamp
    })
    who.employmentId = rows("mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtEmployee",
        fromPartyId: who.partyId,
        toPartyId: state.orgA
    })[0].partyRelationshipId
    call("update#mantle.party.PartyRelationship", {partyRelationshipId: who.employmentId, thruDate: effectiveDate})
    who.changeId = change(who.partyId, state.orgA, "EckSeparation", state.hr.userId, {effectiveDate, closeAccount})
    return who
}
// what is left of the account: open or closed, its keys and its open memberships
function accountOf(who, key) {
    const account = one("moqui.security.UserAccount", {userId: who.userId})
    return [
        account.disabled === "Y" ? "disabled" : "enabled",
        one("moqui.security.UserAppPassword", {appPasswordId: prefix + "_APP_" + key}).revokedDate == null ? "app" : "",
        one("moqui.security.UserSshKey", {sshKeyId: prefix + "_SSH_" + key}).thruDate == null ? "ssh" : "",
        rows("moqui.security.UserGroupMember", {userId: who.userId}).filter(row => row.thruDate == null).length
    ].join(" ")
}
const runDueJob = () =>
    ec.service.sync().name(P + "apply#DueAssignments").parameters({partyRelationshipIds: ["_NA_"]}).disableAuthz().call()

feature("a separation closes the account when it says so: at once for an identity operator, by one for an HR officer; without it the account stays open with no access", {
    when() {
        const out = {}
        const now = ec.user.nowTimestamp
        const closes = leaver("Closes", now, "Y")
        const closed = as(state.operator.username, S + "request#AccessEnd", {employmentChangeId: closes.changeId}, true)
        out.closed = [closed.error, closed.statusId, steps(closed.operationId), accountOf(closes, "Closes")]

        const open = leaver("Open", now, "N")
        const ended = as(state.operator.username, S + "request#AccessEnd", {employmentChangeId: open.changeId}, true)
        out.open = [ended.error, steps(ended.operationId), accountOf(open, "Open")]

        const asked = leaver("Asked", now, "Y")
        const waiting = as(state.hr.username, S + "request#AccessEnd", {employmentChangeId: asked.changeId})
        out.asked = [waiting.error, waiting.statusId, steps(waiting.operationId), accountOf(asked, "Asked")]
        for (const step of rows("mantle.party.UserLifecycleOperationStep", {userLifecycleOperationId: waiting.operationId}))
            if (step.statusId === "UlstWaiting")
                as(
                    state.operator.username,
                    S + "retry#LifecycleStep",
                    {operationId: waiting.operationId, stepSeqId: step.stepSeqId},
                    true
                )
        out.done = [steps(waiting.operationId), accountOf(asked, "Asked")]
        return out
    },
    then(out) {
        out.closed.join("|") ===
            "|UlopCompleted|endRelationships:Done,revokeAccess:Done,disableAccount:Done,endMemberships:Done|disabled   0"
        out.open.join("|") === "|endRelationships:Done,revokeSessions:Done,endMemberships:Done|enabled app ssh 0"
        out.asked.join("|") ===
            "|UlopAttention|endRelationships:Done,revokeAccess:Waiting(operator),disableAccount:Waiting(operator),endMemberships:Waiting(operator)|enabled app ssh 1"
        out.done.join("|") ===
            "endRelationships:Done,revokeAccess:Done,disableAccount:Done,endMemberships:Done|disabled   0"
    }
})

feature("a separation set for a later date ends sign-in on it, and the daily job closes the account; a withdrawal gives the account back, and a person hired by another organization keeps theirs", {
    when() {
        const out = {}
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const date = now + day
        const endOf = who => {
            const value = one("moqui.security.UserAccount", {userId: who.userId}).terminateDate
            return value == null ? null : ec.user.timestampMillis(value)
        }
        const later = leaver("Later", date, "Y")
        const request = as(state.operator.username, S + "request#AccessEnd", {employmentChangeId: later.changeId})
        out.asked = [request.error, request.statusId, steps(request.operationId), accountOf(later, "Later")]
        out.endDate = endOf(later) === date

        // an end date the account had before the separation is its end date again
        const stays = leaver("Remains", date, "Y")
        call("update#moqui.security.UserAccount", {userId: stays.userId, terminateDate: now + 30 * day})
        const withdrawn = as(state.operator.username, S + "request#AccessEnd", {employmentChangeId: stays.changeId})
        const between = endOf(stays)
        const lifecycle = ec.resource.script("component://mr-mantle/service/mantle/party/Lifecycle.js")
        ec.transaction.runUseOrBegin(null, "Error withdrawing the separation", () =>
            lifecycle.withdrawAccessEnd(stays.changeId, "Staying")
        )
        out.withdrawn = [withdrawn.error, between === date, endOf(stays) === now + 30 * day]

        const moves = leaver("Moves", date, "Y")
        const moving = as(state.operator.username, S + "request#AccessEnd", {employmentChangeId: moves.changeId})
        call("mantle.humanres.EmploymentServices.create#Employment", {
            fromPartyId: moves.partyId,
            toPartyId: state.orgB,
            fromDate: date
        })

        runDueJob()
        out.before = steps(request.operationId)
        ec.user.setEffectiveTime(date + 3600000)
        try {
            runDueJob()
            out.after = [
                steps(request.operationId),
                one("mantle.party.UserLifecycleOperation", {userLifecycleOperationId: request.operationId}).statusId,
                accountOf(later, "Later").split(" ").slice(0, 3).join(" ")
            ]
            out.moves = [steps(moving.operationId), accountOf(moves, "Moves").split(" ").slice(0, 3).join(" ")]
            out.stays = accountOf(stays, "Remains").split(" ").slice(0, 3).join(" ")
        } finally {
            ec.user.setEffectiveTime(null)
        }
        return out
    },
    then(out) {
        out.asked.join("|") ===
            "|UlopScheduled|endRelationships:Done,endDate:Done,endMemberships:Done,revokeAccess:Scheduled,disableAccount:Scheduled|enabled app ssh 0"
        out.endDate === true
        out.withdrawn.join("|") === "|true|true"
        out.before === "endRelationships:Done,endDate:Done,endMemberships:Done,revokeAccess:Scheduled,disableAccount:Scheduled"
        out.after.join("|") ===
            "endRelationships:Done,endDate:Done,endMemberships:Done,revokeAccess:Done,disableAccount:Done|UlopCompleted|disabled  "
        out.moves.join("|") ===
            "endRelationships:Done,endDate:Done,endMemberships:Done,revokeAccess:Skipped,disableAccount:Skipped|enabled app ssh"
        out.stays === "enabled app ssh"
    }
})

feature("a person hired again whose account closed: the provisioning waits for an identity operator, who restores it", {
    when() {
        const out = {}
        const who = leaver("Again", ec.user.nowTimestamp, "Y")
        as(state.operator.username, S + "request#AccessEnd", {employmentChangeId: who.changeId}, true)
        call("mantle.humanres.EmploymentServices.create#Employment", {
            fromPartyId: who.partyId,
            toPartyId: state.orgA,
            fromDate: ec.user.nowTimestamp
        })
        const hire = change(who.partyId, state.orgA, "EckHire", state.hr.userId, {accessRequested: "Y"})
        const provisioned = as(state.hr.username, S + "request#Provisioning", {
            employmentChangeId: hire,
            bundleGroupIdList: [prefix + "_STAFF"]
        })
        const invite = rows("mantle.party.UserLifecycleOperationStep", {
            userLifecycleOperationId: provisioned.operationId,
            stepKind: "invite"
        })[0]
        out.waits = [provisioned.error, invite.statusId, invite.reasonCode, invite.reason.includes("restore it")]
        const restored = as(state.operator.username, S + "start#Lifecycle", {userId: who.userId, kind: "restore", reason: "Back"})
        const retried = as(state.operator.username, S + "retry#LifecycleStep", {
            operationId: provisioned.operationId,
            stepSeqId: invite.stepSeqId
        })
        out.back = [restored.error, restored.applied, retried.error, retried.applied]
        return out
    },
    then(out) {
        out.waits.join("|") === "|UlstWaiting|OPERATOR_REQUIRED|true"
        out.back.join("|") === "|true||true"
    }
})

feature("withdrawing a scheduled separation restores only the memberships it shortened, with their original ends", {
    when() {
        const who = person("Stays", [state.orgA], "uprov.stays")
        const key = {userId: who.userId, userGroupId: prefix + "_STAFF"}
        const memberEntity = "moqui.security.UserGroupMember"
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const effectiveDate = now + day
        const meanwhile = now + 2 * day
        const next = now + 3 * day
        const cancelled = now + 5 * day
        const create = (fromDate, thruDate) => call("create#" + memberEntity, {...key, fromDate, thruDate})
        create(now, meanwhile)
        create(next, null)
        create(cancelled, cancelled)
        const periods = () =>
            rows(memberEntity, key)
                .sort((a, b) => ec.user.timestampMillis(a.fromDate) - ec.user.timestampMillis(b.fromDate))
                .map(row => row.thruDate == null ? null : ec.user.timestampMillis(row.thruDate))
        const employmentChangeId = change(who.partyId, state.orgA, "EckSeparation", state.operator.userId, {effectiveDate})
        const result = as(state.operator.username, S + "request#AccessEnd", {employmentChangeId})
        const ended = periods()
        const lifecycle = ec.resource.script("component://mr-mantle/service/mantle/party/Lifecycle.js")
        const undo = ec.transaction.runUseOrBegin(null, "Error withdrawing the separation", () =>
            lifecycle.withdrawAccessEnd(employmentChangeId, "Staying")
        )
        return {result, undo, ended, restored: periods(), effectiveDate, meanwhile, next, cancelled}
    },
    then({result, undo, ended, restored, effectiveDate, meanwhile, next, cancelled}) {
        result.error === "" && result.applied === true
        ended.join() === [effectiveDate, next, cancelled].join()
        undo.withdrawn === 1
        restored.join() === [meanwhile, null, cancelled].join()
    }
})

feature("withdrawing a separation restores a membership up to a return added since, not over it", {
    when() {
        const who = person("Returns", [state.orgA], "uprov.returns")
        const key = {userId: who.userId, userGroupId: prefix + "_STAFF"}
        const memberEntity = "moqui.security.UserGroupMember"
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const effectiveDate = now + day
        const returns = now + 4 * day
        call("create#" + memberEntity, {...key, fromDate: now, thruDate: null})
        const employmentChangeId = change(who.partyId, state.orgA, "EckSeparation", state.operator.userId, {effectiveDate})
        const result = as(state.operator.username, S + "request#AccessEnd", {employmentChangeId})
        // HR schedules the return before the separation is withdrawn
        call("create#" + memberEntity, {...key, fromDate: returns, thruDate: null})
        const lifecycle = ec.resource.script("component://mr-mantle/service/mantle/party/Lifecycle.js")
        const undo = ec.transaction.runUseOrBegin(null, "Error withdrawing the separation", () =>
            lifecycle.withdrawAccessEnd(employmentChangeId, "Staying")
        )
        const periods = rows(memberEntity, key)
            .sort((a, b) => ec.user.timestampMillis(a.fromDate) - ec.user.timestampMillis(b.fromDate))
            .map(row => row.thruDate == null ? null : ec.user.timestampMillis(row.thruDate))
        return {result, undo, periods, returns}
    },
    then({result, undo, periods, returns}) {
        result.error === "" && result.applied === true
        undo.withdrawn === 1
        periods.join() === [returns, null].join()
    }
})
