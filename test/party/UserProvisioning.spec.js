// People's entry into the account lifecycle (mantle.party.IdentityServices request#Provisioning and request#AccessEnd; mr-boss
// design-admin §4.1 Provisioning from People, impl-people P7): one operation per key, its steps waiting for an identity operator
// when the HR officer who hired could not run them, and the operator's retry sending the invitation; an access end for one
// employer keeping the account's access for the other, and the last employer's ending its memberships; the account closed with a
// separation that says so, now or on its date, given back by a withdrawal or to a person who works on, and restored for a person
// hired again; a fixed term's end closes it too, told ahead; of two employers' separations the last to take effect closes it; a move keeps the groups the new employer gives;
// an operator of one organization gives a hire's groups to an account of its own people, one of both to a person of both.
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
            const changeId = change(hired.partyId, state.orgA, "EckHire", state.hr.userId, {
                accessRequested: "Y",
                accessEmailAddress: "hired.uprov@example.com"
            })
            // a work email added since, which HR did not confirm
            call("mantle.party.ContactServices.create#EmailAddress", {
                emailAddress: "another.uprov@example.com",
                partyId: hired.partyId,
                contactMechPurposeId: "EmailWork"
            })
            // one whose confirmed address is no longer theirs
            const moved = change(person("Moved", [state.orgA]).partyId, state.orgA, "EckHire", state.hr.userId, {
                accessRequested: "Y",
                accessEmailAddress: "earlier.uprov@example.com"
            })
            const plain = change(person("Plain", [state.orgA]).partyId, state.orgA, "EckHire", state.hr.userId, {
                accessRequested: "N"
            })
            const proposal = {bundleGroupIdList: [prefix + "_STAFF"]}
            out.reader = code(
                as(state.reader.username, S + "request#Provisioning", Object.assign({employmentChangeId: changeId}, proposal))
            )
            const movedId = as(state.hr.username, S + "request#Provisioning", Object.assign({employmentChangeId: moved}, proposal)).operationId
            out.moved = one("mantle.party.UserLifecycleOperationStep", {userLifecycleOperationId: movedId, stepKind: "invite"}).reason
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
            out.moved.endsWith("is no longer the person's: invite them from Invitations, at their own address")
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
        const admin = person("Admin", [state.orgB], "uprov.admin", "PrtAgent")
        member("ADMIN", admin.userId)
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
        const told = userId =>
            rows("moqui.security.user.NotificationMessageUser", {userId}).filter(row => {
                const message = one("moqui.security.user.NotificationMessage", {
                    notificationMessageId: row.notificationMessageId
                })
                return (
                    message?.topic === "IdentityOperatorRequest" &&
                    String(message.messageJson || "").includes(ended.operationId)
                )
            }).length
        // who may act on the account is told, a member of ADMIN too, and the HR officer reads whom it waits for
        out.told = [told(wider.userId), told(admin.userId), told(state.operator.userId)]
        // (as People's page reads it: the service's own checks, with the page's authorization)
        ec.user.internalLoginUser(state.hr.username)
        ec.artifactExecution.disableAuthz()
        out.waits = call(P + "find#EmploymentChanges", {partyId: leaver.partyId, includeDone: true}).changes[0]?.accessWaitsText
        login("john.doe")
        ec.artifactExecution.disableAuthz()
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
        out.told.join("|") === "1|1|0"
        out.waits.startsWith("Access is still open: waits for ")
        out.waits.includes("Wider Provision")
        out.done.join("|") === "|true"
        out.open === 0
    }
})

// ===== the account closed with a separation (EmploymentChange closeAccount) =====
// a person of A (and others) who left it at the date, with an account, a membership, an app password and an SSH key
function leaver(key, effectiveDate, closeAccount, others = []) {
    const who = person(key, [state.orgA, ...others], "uprov." + key.toLowerCase())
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
    who.employmentId = employmentAt(who, state.orgA)
    who.changeId = leaves(who, state.orgA, effectiveDate, closeAccount)
    return who
}
const employmentAt = (who, organizationPartyId) =>
    rows("mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtEmployee",
        fromPartyId: who.partyId,
        toPartyId: organizationPartyId
    })[0].partyRelationshipId
// the person's separation from the organization at the date
function leaves(who, organizationPartyId, effectiveDate, closeAccount) {
    call("update#mantle.party.PartyRelationship", {
        partyRelationshipId: employmentAt(who, organizationPartyId),
        thruDate: effectiveDate
    })
    return change(who.partyId, organizationPartyId, "EckSeparation", state.hr.userId, {effectiveDate, closeAccount})
}
const endAccess = (employmentChangeId, username = state.operator.username) =>
    as(username, S + "request#AccessEnd", {employmentChangeId})
const hireAt = (who, organizationPartyId, fromDate) =>
    call("mantle.humanres.EmploymentServices.create#Employment", {
        fromPartyId: who.partyId,
        toPartyId: organizationPartyId,
        fromDate
    })
// when sign-in on the account stops, null for never
function endOf(who) {
    const value = one("moqui.security.UserAccount", {userId: who.userId}).terminateDate
    return value == null ? null : ec.user.timestampMillis(value)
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
// the daily job for the people's separations, an hour into the day when a date is given
function runDueJob(people, date = null) {
    if (date != null) ec.user.setEffectiveTime(date + 3600000)
    try {
        const partyRelationshipIds = people.flatMap(who =>
            rows("mantle.party.PartyRelationship", {relationshipTypeEnumId: "PrtEmployee", fromPartyId: who.partyId}).map(
                row => row.partyRelationshipId
            )
        )
        return ec.service.sync().name(P + "apply#DueAssignments").parameters({partyRelationshipIds}).disableAuthz().call()
    } finally {
        ec.user.setEffectiveTime(null)
    }
}
const openAccount = (who, key) => accountOf(who, key).split(" ").slice(0, 3).join(" ")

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

feature("a separation set for a later date ends sign-in on it, and the daily job closes the account; a withdrawal gives the account back", {
    when() {
        const out = {}
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const date = now + day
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

        out.none = runDueJob([later, stays]).accountsClosed
        out.before = steps(request.operationId)
        // a step that failed on the date is tried again by the job's next run
        ec.entity
            .find("mantle.party.UserLifecycleOperationStep")
            .condition({userLifecycleOperationId: request.operationId, stepSeqId: "05"})
            .updateAll({statusId: "UlstFailed", reasonCode: "STEP_FAILED"})
        out.closed = runDueJob([later, stays], date).accountsClosed
        out.after = [
            steps(request.operationId),
            one("mantle.party.UserLifecycleOperation", {userLifecycleOperationId: request.operationId}).statusId,
            openAccount(later, "Later")
        ]
        out.stays = openAccount(stays, "Remains")
        return out
    },
    then(out) {
        out.asked.join("|") ===
            "|UlopScheduled|endRelationships:Done,endDate:Done,endMemberships:Done,revokeAccess:Scheduled,disableAccount:Scheduled|enabled app ssh 0"
        out.endDate === true
        out.withdrawn.join("|") === "|true|true"
        out.none === 0
        out.closed === 1
        out.before === "endRelationships:Done,endDate:Done,endMemberships:Done,revokeAccess:Scheduled,disableAccount:Scheduled"
        out.after.join("|") ===
            "endRelationships:Done,endDate:Done,endMemberships:Done,revokeAccess:Done,disableAccount:Done|UlopCompleted|disabled  "
        out.stays === "enabled app ssh"
    }
})

// a person of A with an account and keys whose employment is a fixed term to the date
function fixedTerm(key, date) {
    const who = leaver(key, date, "Y")
    call("delete#mantle.humanres.employment.EmploymentChange", {employmentChangeId: who.changeId})
    setTerm(who, date)
    return who
}
// HR gives the employment's end
const setTerm = (who, thruDate) =>
    call("mantle.humanres.EmploymentServices.update#Employment", {partyRelationshipId: who.employmentId, thruDate})
const operationsOf = who =>
    rows("mantle.party.UserLifecycleOperation", {userId: who.userId}).map(row =>
        [row.statusId.replace("Ulop", ""), steps(row.userLifecycleOperationId)].join(" ")
    )
const operationOf = who => rows("mantle.party.UserLifecycleOperation", {userId: who.userId})[0]?.userLifecycleOperationId
const termSteps = state => ["endDate", "revokeAccess", "disableAccount", "endMemberships"].map(kind => kind + ":" + state).join()

feature("a fixed term's end closes the account as a separation does, told to HR and the operator days ahead, unless the person is hired on", {
    when() {
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const date = now + 5 * day
        const fixed = key => fixedTerm(key, date)
        // one hired for the term, a contractor before
        ec.resource.script("component://mr-mantle/test/ServiceGrants.js").grantEmployment(prefix + "_HR", ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"])
        const ends = person("TermEnds", [state.orgA], "uprov.termends", "PrtAgent")
        ec.entity
            .find("mantle.party.PartyRelationship")
            .condition({fromPartyId: ends.partyId, toPartyId: state.orgA})
            .updateAll({thruDate: ec.user.nowTimestamp})
        const hired = as(state.hr.username, P + "hire#Employee", {
            partyId: ends.partyId,
            workEmail: "termends.uprov@example.com",
            organizationPartyId: state.orgA,
            fromDate: now,
            thruDate: date
        })
        if (hired.error) throw new Error(hired.error)
        member(prefix + "_STAFF", ends.userId)
        call("create#moqui.security.UserAppPassword", {
            appPasswordId: prefix + "_APP_TermEnds",
            userId: ends.userId,
            name: "Phone mail",
            passwordHash: "uprov-TermEnds",
            createdDate: ec.user.nowTimestamp
        })
        call("create#moqui.security.UserSshKey", {
            sshKeyId: prefix + "_SSH_TermEnds",
            userId: ends.userId,
            fingerprint: "SHA256:uprovTermEnds",
            publicKey: "ssh-ed25519 AAAA uprov",
            fromDate: ec.user.nowTimestamp
        })
        const renewed = fixed("TermRenewed")
        const extended = fixed("TermExtended")
        const separated = fixed("TermSeparated")
        const contractor = fixed("TermAgent")
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: contractor.partyId,
            toPartyId: state.orgA,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
        const everyone = [ends, renewed, extended, separated, contractor]
        const out = {set: runDueJob(everyone).termEnds, again: runDueJob(everyone).termEnds}
        out.first = operationsOf(ends)
        const operationId = operationOf(ends)
        const hrNotices = rows("moqui.security.user.NotificationMessageUser", {userId: state.hr.userId})
            .map(row => one("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId}))
            .filter(message => message?.topic === "PeopleTermEnding" && JSON.parse(message.messageJson).partyId === ends.partyId)
        out.told = [toldOf(operationId).length, hrNotices.length, hrNotices[0]?.titleText]
        out.dayText = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").dateText(date)
        // before the date one is hired again, one's term is made longer and one is separated, keeping the account
        hireAt(renewed, state.orgA, date)
        setTerm(extended, now + 90 * day)
        change(separated.partyId, state.orgA, "EckSeparation", state.hr.userId, {effectiveDate: date, closeAccount: "N"})
        out.closed = runDueJob(everyone, date).accountsClosed
        out.after = everyone.map(who => operationsOf(who).join(";"))
        out.accounts = everyone.map((who, index) =>
            openAccount(who, ["TermEnds", "TermRenewed", "TermExtended", "TermSeparated", "TermAgent"][index])
        )
        // HR makes the term longer once it has closed the account: it stays closed, and the operator is told, once
        call("mantle.humanres.EmploymentServices.update#Employment", {partyRelationshipId: hired.partyRelationshipId, thruDate: now + 90 * day})
        runDueJob([ends], date)
        runDueJob([ends], date)
        out.longer = [operationsOf(ends).join(";"), openAccount(ends, "TermEnds"), toldOf(operationId).slice(1).join()]
        return out
    },
    then(out) {
        const all = termSteps
        out.set === 4 && out.again === 0
        out.first.join() === "Scheduled " + all("Scheduled")
        out.told.join("|") ===
            "1|1|Fixed term ends " + out.dayText + ", and the account closes unless they are hired on: TermEnds Provision (Provision Spec A)"
        out.closed === 1
        out.after.join("|") ===
            ["Completed " + all("Done"), "Completed " + all("Skipped"), "Withdrawn " + all("Skipped"), "Withdrawn " + all("Skipped"), ""].join("|")
        out.accounts.join("|") === ["disabled  "].concat(Array(4).fill("enabled app ssh")).join("|")
        out.longer.join("|") ===
            "Withdrawn " + all("Done") + "|disabled  |An account that is closed, of a person who works again Provision Spec A"
    }
})

feature("only a term HR set closes an account by itself, and only one the job may close, after a notice; a separation asked for decides first", {
    when() {
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const date = now + 5 * day
        const out = {}
        // an operator ends one membership in Admin and removes another person from the organization
        const inAdmin = leaver("EndedInAdmin", null, "Y")
        const membership = one("mantle.party.PartyRelationship", {partyRelationshipId: inAdmin.employmentId})
        const ended = as(state.operator.username, S + "store#OrganizationMembership", {
            partyRelationshipId: inAdmin.employmentId,
            expectedRevision: String(ec.user.timestampMillis(membership.lastUpdatedStamp)),
            thruDate: date
        })
        const removed = leaver("Removed", null, "Y")
        const removal = as(state.operator.username, S + "start#Lifecycle", {
            userId: removed.userId,
            kind: "removeOrganization",
            organizationPartyId: state.orgA,
            effectiveDate: date,
            reason: "Moves on"
        })
        out.ended = [ended.error, ended.applied, removal.error, removal.applied]
        // an administrator's account, a term that had ended before the job saw it, one long over, and one whose separation is asked for
        const held = fixedTerm("TermHeld", date)
        const administrator = person("TermAdmin", [state.orgA], "uprov.termadmin")
        for (const who of [held, administrator]) member("ADMIN", who.userId)
        const late = fixedTerm("TermLate", now - day)
        const old = fixedTerm("TermOld", now - 100 * day)
        const asked = fixedTerm("TermAsked", date)
        const separation = change(asked.partyId, state.orgA, "EckSeparation", state.hr.userId, {
            effectiveDate: date,
            closeAccount: "N",
            statusId: "EchRequested"
        })
        const everyone = [inAdmin, removed, held, late, old, asked]
        const keys = ["EndedInAdmin", "Removed", "TermHeld", "TermLate", "TermOld", "TermAsked"]
        out.set = runDueJob(everyone).termEnds
        out.late = [operationsOf(late).join(), toldOf(operationOf(late)).length]
        out.closed = runDueJob(everyone, date).accountsClosed
        out.accounts = everyone.map((who, index) => openAccount(who, keys[index]))
        out.held = [
            operationsOf(held).join(),
            one("mantle.party.UserLifecycleOperationStep", {
                userLifecycleOperationId: operationOf(held),
                stepKind: "disableAccount"
            }).reasonCode,
            toldOf(operationOf(held)).length,
            toldOf(operationOf(held), administrator.userId).join()
        ]
        out.none = operationsOf(old).length
        out.waits = operationsOf(asked).join()
        // an employer with no HR editor or operator of its own: HR of the organization above it is told, and the members of ADMIN
        const branch = organization("BRANCH", "Provision Spec Branch")
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtOrgRollup",
            fromPartyId: branch,
            toPartyId: state.orgA,
            fromDate: since
        })
        const alone = organization("ALONE", "Provision Spec Alone")
        const [ofBranch, ofAlone] = [branch, alone].map((organizationPartyId, index) => {
            const who = person("TermBranch" + index, [organizationPartyId], "uprov.termbranch" + index)
            who.employmentId = employmentAt(who, organizationPartyId)
            setTerm(who, date)
            return who
        })
        runDueJob([ofBranch, ofAlone])
        out.above = [
            rows("moqui.security.user.NotificationMessageUser", {userId: state.hr.userId})
                .map(row => one("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId}))
                .filter(message => message?.topic === "PeopleTermEnding" && JSON.parse(message.messageJson).partyId === ofBranch.partyId).length,
            toldOf(operationOf(ofAlone), administrator.userId).length
        ]
        // a step that goes on failing, here as the account has no end date, waits for the operator after two weeks, told once
        const failing = fixedTerm("TermFails", date)
        runDueJob([failing])
        const step = kind => ({userLifecycleOperationId: operationOf(failing), stepKind: kind})
        const STEP = "mantle.party.UserLifecycleOperationStep"
        ec.entity.find(STEP).condition(step("endDate")).disableAuthz().deleteAll()
        ec.entity.find(STEP).condition(step("revokeAccess")).updateAll({attemptCount: 12})
        out.failing = [1, 2, 3].map(run => {
            runDueJob([failing], date)
            const {statusId, attemptCount} = one(STEP, step("revokeAccess"))
            // open again for the next day's try, with the memberships still to end
            if (run === 1) {
                call("update#moqui.security.UserAccount", {userId: failing.userId, disabled: "N"})
                ec.entity.find(STEP).condition(step("endMemberships")).updateAll({statusId: "UlstScheduled"})
            }
            return statusId + " " + attemptCount
        })
        out.failingTold = toldOf(operationOf(failing)).filter(notice => notice.startsWith("Access to end")).length
        // refused: the term closes the account after all
        call("update#mantle.humanres.employment.EmploymentChange", {employmentChangeId: separation, statusId: "EchRefused"})
        out.refused = [runDueJob([asked], date).accountsClosed, openAccount(asked, "TermAsked")]
        return out
    },
    then(out) {
        out.ended.join("|") === "|true||true"
        out.set === 3
        out.late.join("|") === "Attention " + termSteps("Waiting(operator)") + "|1"
        out.closed === 0
        out.accounts.every(text => text === "enabled app ssh")
        out.held.join("|") === "Attention " + termSteps("Failed") + "|IDENTITY_PRIVILEGED|1|Access to end Provision Spec A"
        out.none === 0
        out.waits === "Scheduled " + termSteps("Scheduled")
        out.above.join() === "1,1"
        out.failing.join() === "UlstFailed 13,UlstWaiting 14,UlstWaiting 14"
        out.failingTold === 2
        out.refused.join("|") === "1|disabled  "
    }
})

feature("a person who works for another organization on the separation's date keeps the account with the end date it had before, or the one of their next separation", {
    when() {
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const date = now + day
        const next = now + 3 * day
        const sooner = now + day / 2
        const late = now + 30 * day
        const setEnd = (who, terminateDate) => call("update#moqui.security.UserAccount", {userId: who.userId, terminateDate})

        const moves = leaver("Moves", date, "Y")
        const moving = endAccess(moves.changeId)
        // an end date the account had before the separation, after its date and before it
        const dated = leaver("Dated", date, "Y")
        setEnd(dated, late)
        endAccess(dated.changeId)
        const soon = leaver("Sooner", date, "Y")
        setEnd(soon, sooner)
        endAccess(soon.changeId)
        for (const who of [moves, dated, soon]) hireAt(who, state.orgB, date)
        // and one who leaves the second organization too, recorded before the first separation's date
        const again = leaver("Twice", date, "Y")
        endAccess(again.changeId)
        hireAt(again, state.orgB, date)
        const second = endAccess(leaves(again, state.orgB, next, "Y"))

        // one whom the employer has back as a contractor from the date, said before the separation's access end and after it
        const contracts = who =>
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtAgent",
                fromPartyId: who.partyId,
                toPartyId: state.orgA,
                toRoleTypeId: "OrgInternal",
                fromDate: date
            })
        const [before, after] = ["AgentBefore", "AgentAfter"].map(key => leaver(key, date, "Y"))
        contracts(before)
        for (const who of [before, after]) endAccess(who.changeId)
        contracts(after)

        const out = {set: [endOf(moves), endOf(dated), endOf(soon), endOf(again)].map(at => at - now).join()}
        const everyone = [moves, dated, soon, again, before, after]
        out.closed = runDueJob(everyone, date).accountsClosed
        out.moves = [steps(moving.operationId), openAccount(moves, "Moves"), endOf(moves)]
        out.dated = [openAccount(dated, "Dated"), endOf(dated) === late]
        out.sooner = endOf(soon) === sooner
        out.again = [openAccount(again, "Twice"), endOf(again) === next]
        out.agents = [openAccount(before, "AgentBefore"), openAccount(after, "AgentAfter"), endOf(before), endOf(after)]
        out.last = [runDueJob(everyone, next).accountsClosed, openAccount(again, "Twice"), steps(second.operationId)]
        return out
    },
    then(out) {
        out.set === [day, day, day / 2, day].join()
        out.closed === 0
        out.moves.join("|") ===
            "endRelationships:Done,endDate:Skipped,endMemberships:Done,revokeAccess:Skipped,disableAccount:Skipped|enabled app ssh|"
        out.dated.join("|") === "enabled app ssh|true"
        out.sooner === true
        out.again.join("|") === "enabled app ssh|true"
        out.agents.join("|") === "enabled app ssh|enabled app ssh||"
        out.last.join("|") ===
            "1|disabled  |endRelationships:Done,endDate:Done,endMemberships:Done,revokeAccess:Done,disableAccount:Done"
    }
})

feature("two employers' separations close the account when the last takes effect, whichever was recorded first; what that one says, and who may decide it, holds", {
    when() {
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const first = now + day
        const last = now + 2 * day
        // the later one recorded first, by an operator, by an HR officer, and one that leaves the account open
        const outOfOrder = (key, closeAccount, username) => {
            const who = leaver(key, last, closeAccount, [state.orgB])
            who.last = endAccess(who.changeId, username)
            who.first = endAccess(leaves(who, state.orgB, first, "Y"))
            return who
        }
        const later = outOfOrder("LaterFirst", "Y")
        const open = outOfOrder("LaterOpen", "N")
        const asked = outOfOrder("LaterAsked", "Y", state.hr.username)
        // the earlier one recorded first
        const inOrder = leaver("SoonerFirst", first, "Y", [state.orgB])
        inOrder.first = endAccess(inOrder.changeId)
        inOrder.last = endAccess(leaves(inOrder, state.orgB, last, "Y"))

        const everyone = [later, open, asked, inOrder]
        const keys = ["LaterFirst", "LaterOpen", "LaterAsked", "SoonerFirst"]
        const out = {recorded: everyone.map(who => steps(who.last.operationId))}
        out.firstClosed = runDueJob(everyone, first).accountsClosed
        out.afterFirst = everyone.map((who, index) => steps(who.first.operationId) + "|" + openAccount(who, keys[index]))
        out.lastClosed = runDueJob(everyone, last).accountsClosed
        out.afterLast = everyone.map((who, index) => steps(who.last.operationId) + "|" + accountOf(who, keys[index]))
        return out
    },
    then(out) {
        const scheduled = "endDate:Scheduled,revokeAccess:Scheduled,disableAccount:Scheduled,endMemberships:Scheduled"
        const skipped = "endRelationships:Done," + scheduled.replaceAll("Scheduled", "Skipped") + "|enabled app ssh"
        const done = scheduled.replaceAll("Scheduled", "Done")
        out.recorded[0] === "endRelationships:Done," + scheduled
        out.recorded[1] === "endRelationships:Done,endMemberships:Scheduled"
        out.recorded[2] === "endRelationships:Done," + scheduled.replaceAll("Scheduled", "Scheduled(operator)")
        out.recorded[3] ===
            "endRelationships:Done,endDate:Done,endMemberships:Done,revokeAccess:Scheduled,disableAccount:Scheduled"
        out.firstClosed === 0
        out.afterFirst.every(text => text === skipped)
        out.lastClosed === 2
        out.afterLast[0] === "endRelationships:Done," + done + "|disabled   0"
        out.afterLast[1] === "endRelationships:Done,endMemberships:Done|enabled app ssh 0"
        out.afterLast[2] === "endRelationships:Done," + scheduled.replaceAll("Scheduled", "Waiting(operator)") + "|enabled app ssh 1"
        out.afterLast[3] ===
            "endRelationships:Done,endDate:Done,endMemberships:Done,revokeAccess:Done,disableAccount:Done|disabled   0"
    }
})

// the notices of an operation to an identity operator: what each is for
const toldOf = (operationId, userId = state.operator.userId) =>
    rows("moqui.security.user.NotificationMessageUser", {userId})
        .map(row => one("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId}))
        .filter(message => message?.topic === "IdentityOperatorRequest")
        .map(message => JSON.parse(message.messageJson))
        .filter(message => message.operationId === operationId)
        .map(message => message.actionText + " " + message.organizationName)
const withdraw = employmentChangeId =>
    ec.transaction.runUseOrBegin(null, "Error withdrawing the separation", () =>
        ec.resource.script("component://mr-mantle/service/mantle/party/Lifecycle.js").withdrawAccessEnd(employmentChangeId, "Staying")
    )
// the ends of the person's memberships of a group, in days from the time given
const endsOf = (who, groupKey, now) =>
    rows("moqui.security.UserGroupMember", {userId: who.userId, userGroupId: prefix + groupKey})
        .map(row => (row.thruDate == null ? "open" : (ec.user.timestampMillis(row.thruDate) - now) / day))
        .sort()
        .join()

feature("a hire's groups are given to an account at once: to their own people by an operator of one organization, to a person of two, now or later, by an operator of both, who is told", {
    when() {
        const operatorA = person("OperatorA", [state.orgA], "uprov.operatora", "PrtAgent")
        member(prefix + "_OPERATORS", operatorA.userId)
        const given = (operator, hired) => {
            const out = as(operator.username, S + "request#Provisioning", {
                employmentChangeId: change(hired.partyId, state.orgA, "EckHire", operator.userId, {accessRequested: "Y"}),
                bundleGroupIdList: [prefix + "_STAFF"]
            })
            return [
                out.error,
                steps(out.operationId),
                rows("moqui.security.UserGroupMember", {userId: hired.userId, userGroupId: prefix + "_STAFF"}).length
            ].join("|")
        }
        // starts at the other organization in three days
        const starter = person("LaterHire", [state.orgA], "uprov.laterhire")
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtEmployee",
            fromPartyId: starter.partyId,
            toPartyId: state.orgB,
            toRoleTypeId: "OrgInternal",
            fromDate: new Date(ec.user.timestampMillis(ec.user.nowTimestamp) + 3 * day).toISOString()
        })
        const later = [given(operatorA, starter)]
        const {userLifecycleOperationId: operationId} = one("mantle.party.UserLifecycleOperation", {userId: starter.userId})
        const {stepSeqId, reasonCode} = one("mantle.party.UserLifecycleOperationStep", {userLifecycleOperationId: operationId, stepKind: "grants"})
        later.push(reasonCode, toldOf(operationId).join())
        later.push(as(state.operator.username, S + "retry#LifecycleStep", {operationId, stepSeqId}).applied, steps(operationId))
        // an HR officer's hires wait for the operator: meanwhile one person left, and another's account was closed
        const waited = (key, meanwhile) => {
            const who = person(key, [state.orgA], "uprov." + key.toLowerCase())
            const waiting = as(state.hr.username, S + "request#Provisioning", {
                employmentChangeId: change(who.partyId, state.orgA, "EckHire", state.hr.userId, {accessRequested: "Y"}),
                bundleGroupIdList: [prefix + "_STAFF"]
            }).operationId
            meanwhile(who)
            const {stepSeqId} = one("mantle.party.UserLifecycleOperationStep", {userLifecycleOperationId: waiting, stepKind: "grants"})
            const out = as(state.operator.username, S + "retry#LifecycleStep", {operationId: waiting, stepSeqId})
            const groups = rows("moqui.security.UserGroupMember", {userId: who.userId, userGroupId: prefix + "_STAFF"})
            return [out.applied, out.reason, groups.length].join("|")
        }
        const left = waited("HiredLeft", who =>
            call("update#mantle.party.PartyRelationship", {
                partyRelationshipId: employmentAt(who, state.orgA),
                thruDate: ec.user.nowTimestamp
            })
        )
        const closed = waited("HiredClosed", who => call("update#moqui.security.UserAccount", {userId: who.userId, disabled: "Y"}))
        return {
            own: given(operatorA, person("OwnHire", [state.orgA], "uprov.ownhire")),
            both: given(state.operator, person("BothHire", [state.orgA, state.orgB], "uprov.bothhire")),
            later,
            left,
            closed
        }
    },
    then({own, both, later, left, closed}) {
        left ===
            "false|The person is not employed by Provision Spec A any more: nothing is given. Hire them again to give them access|0"
        closed === "false|The account uprov.hiredclosed is closed: restore it, then run this step|0"
        own === "|membership:Done,invite:Skipped,grants:Done,notify:Skipped|1"
        both === own
        later.slice(0, 2).join(" ") === "|membership:Done,invite:Skipped,grants:Failed,notify:Skipped|0 IDENTITY_GLOBAL"
        later.slice(2).join(" ") === "An account to set up Provision Spec A true membership:Done,invite:Skipped,grants:Done,notify:Skipped"
    }
})

feature("a move to another employer keeps the groups the hire gives, and the operators there are told of the others that end with the separation", {
    when() {
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const date = now + day
        const who = leaver("Mover", date, "Y")
        member(prefix + "_KEYS", who.userId)
        const left = endAccess(who.changeId)
        hireAt(who, state.orgB, date)
        const hire = change(who.partyId, state.orgB, "EckHire", state.operator.userId, {effectiveDate: date, accessRequested: "Y"})
        const given = as(state.operator.username, S + "request#Provisioning", {
            employmentChangeId: hire,
            bundleGroupIdList: [prefix + "_STAFF"]
        })
        const out = {given: given.error, ends: [endsOf(who, "_STAFF", now), endsOf(who, "_KEYS", now)]}
        runDueJob([who], date)
        out.steps = steps(left.operationId)
        out.told = toldOf(left.operationId)
        out.end = endOf(who)
        return out
    },
    then({given, ends, steps, told, end}) {
        given === ""
        ends.join("|") === "1,open|1"
        steps.endsWith("endMemberships:Done,revokeAccess:Skipped,disableAccount:Skipped")
        told.join() === "Groups ended with a separation (Spec " + prefix + "_KEYS) Provision Spec B"
        end === null
    }
})

feature("a separation that stands keeps its date for the account and its memberships when another one, of that day or an earlier one, is withdrawn", {
    when() {
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const ends = who => [endOf(who) == null ? "open" : (endOf(who) - now) / day, endsOf(who, "_STAFF", now)].join(" ")
        const twice = (key, second) => {
            const who = leaver(key, now + day, "Y")
            endAccess(who.changeId)
            hireAt(who, state.orgB, now)
            who.second = leaves(who, state.orgB, second, "Y")
            endAccess(who.second)
            withdraw(who.changeId)
            return who
        }
        const same = twice("SameDay", now + day)
        const later = twice("OtherDay", now + 3 * day)
        const out = {same: ends(same), later: ends(later)}
        withdraw(later.second)
        out.none = ends(later)
        return out
    },
    then({same, later, none}) {
        same === "1 1"
        later === "3 3"
        none === "open open"
    }
})

feature("on its date a separation of a restored account waits for an identity operator, who is told and closes it", {
    when() {
        const date = ec.user.timestampMillis(ec.user.nowTimestamp) + day
        const who = leaver("Restored", date, "Y")
        const {operationId} = endAccess(who.changeId)
        as(state.operator.username, S + "start#Lifecycle", {userId: who.userId, kind: "restore", reason: "Needed this week"})
        const out = {closed: runDueJob([who], date).accountsClosed, steps: steps(operationId), told: toldOf(operationId)}
        const [step] = rows("mantle.party.UserLifecycleOperationStep", {userLifecycleOperationId: operationId, stepKind: "disableAccount"})
        out.done = as(state.operator.username, S + "retry#LifecycleStep", {operationId, stepSeqId: step.stepSeqId}).applied
        out.after = accountOf(who, "Restored").split(" ")[0]
        return out
    },
    then({closed, steps, told, done, after}) {
        closed === 0
        steps.endsWith("revokeAccess:Waiting(operator),disableAccount:Waiting(operator)")
        told.join() === "Access to end Provision Spec A"
        done === true && after === "disabled"
    }
})

feature("a person who works on whose account was closed for another reason: nothing waits, and the operators where they work are told", {
    when() {
        const date = ec.user.timestampMillis(ec.user.nowTimestamp) + day
        const who = leaver("Suspended", date, "Y")
        const {operationId} = endAccess(who.changeId, state.hr.username)
        const lifecycle = ec.resource.script("component://mr-mantle/service/mantle/party/Lifecycle.js")
        const waits = [lifecycle.accessEndWaits(operationId).split(":")[0]]
        hireAt(who, state.orgB, date)
        waits.push(lifecycle.accessEndWaits(operationId))
        call("update#moqui.security.UserAccount", {userId: who.userId, disabled: "Y"})
        runDueJob([who], date)
        waits.push(lifecycle.accessEndWaits(operationId))
        return {waits, steps: steps(operationId), told: toldOf(operationId), after: accountOf(who, "Suspended").split(" ")[0]}
    },
    then({waits, steps, told, after}) {
        waits.join("|") === "Access does not end on the date yet||"
        steps === "endRelationships:Done,endDate:Skipped,endMemberships:Skipped,revokeAccess:Skipped,disableAccount:Skipped"
        told.includes("An account that is closed Provision Spec B")
        after === "disabled"
    }
})

feature("a separation's step that runs late, by the daily job or an operator, ends the memberships of that employment, none of a person who works on or of one given since", {
    when() {
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const run = (key, meanwhile) => {
            const who = leaver(key, ec.user.nowTimestamp, "N")
            const {operationId} = endAccess(who.changeId, state.hr.username)
            meanwhile(who)
            const [step] = rows("mantle.party.UserLifecycleOperationStep", {userLifecycleOperationId: operationId, stepKind: "endMemberships"})
            as(state.operator.username, S + "retry#LifecycleStep", {operationId, stepSeqId: step.stepSeqId})
            const isOpen = groupKey => endsOf(who, groupKey, now).includes("open")
            return [steps(operationId).split(",").pop(), isOpen("_STAFF"), isOpen("_KEYS")].join(" ")
        }
        const give = (who, fromDate = now + day) =>
            call("create#moqui.security.UserGroupMember", {userGroupId: prefix + "_KEYS", userId: who.userId, fromDate})
        // left for the date, as they worked elsewhere too, and out there by then
        const byJob = leaver("LateJob", now + day, "N")
        hireAt(byJob, state.orgB, now)
        endAccess(byJob.changeId)
        call("update#mantle.party.PartyRelationship", {partyRelationshipId: employmentAt(byJob, state.orgB), thruDate: now + day})
        give(byJob, now + day + 1800000)
        runDueJob([byJob], now + day)
        return {
            worksOn: run("LateOn", who => {
                hireAt(who, state.orgB, ec.user.nowTimestamp)
                give(who)
            }),
            since: run("LateSince", who => give(who)),
            byJob: [endsOf(byJob, "_STAFF", now), endsOf(byJob, "_KEYS", now)].join(" ")
        }
    },
    then({worksOn, since, byJob}) {
        byJob === "1 open"
        worksOn === "endMemberships:Skipped true true"
        since === "endMemberships:Done false true"
    }
})

feature("the daily job run for some employments closes only the accounts of their separations", {
    when() {
        const date = ec.user.timestampMillis(ec.user.nowTimestamp) + day
        const people = ["ListedOne", "ListedTwo"].map(key => leaver(key, date, "Y"))
        for (const who of people) endAccess(who.changeId)
        const states = () => people.map((who, index) => openAccount(who, ["ListedOne", "ListedTwo"][index])).join()
        const one = [runDueJob([people[0]], date).accountsClosed, states()]
        const other = [runDueJob([people[1]], date).accountsClosed, states()]
        return {one, other}
    },
    then({one, other}) {
        one.join("|") === "1|disabled  ,enabled app ssh"
        other.join("|") === "1|disabled  ,disabled  "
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
        // one that somebody ended for that day themselves, while the separation's own step waited
        const other = leaver("StaysToo", effectiveDate, "N")
        endAccess(other.changeId, state.hr.username)
        const [membership] = rows(memberEntity, {userId: other.userId, userGroupId: prefix + "_STAFF"})
        call("update#" + memberEntity, {userGroupMemberId: membership.userGroupMemberId, thruDate: effectiveDate})
        withdraw(other.changeId)
        return {result, undo, ended, restored: periods(), effectiveDate, meanwhile, next, cancelled, byHand: endsOf(other, "_STAFF", now)}
    },
    then({result, undo, ended, restored, effectiveDate, meanwhile, next, cancelled, byHand}) {
        byHand === "1"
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
