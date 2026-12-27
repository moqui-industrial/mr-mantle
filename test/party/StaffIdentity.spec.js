// Organization-scoped staff identity (service/mantle/party/IdentityServices.xml; mr-boss impl-admin P4, design-admin §4.1):
// an identity operator of one internal organization finds its staff and not another organization's only staff; an
// account-wide change of an identity shared with an organization the operator does not administer is refused without
// ADMIN_IDENTITY_GLOBAL, while a reset request is sent, and a second factor is recovered (mr-moqui
// docs/security/Factor-Recovery.md) and never ended; a reset mails reset#Password and sets no password; an organization
// membership is dated and ended, never deleted; and a staff account comes with its organization relationship and the grant
// proposal's registered bundles, an unregistered group refused with nothing written. Scope is the organization entity filters
// of the authorization (impl-admin §4, the P4 follow-up): the operators call under the services' ALL_USERS grant
// (MANTLE_USER_ORG), the chief under a spec grant naming MANTLE_ACTIVE_ORG and ADMIN under its own (every organization with
// none active, F65), an account's notes follow the same filters (F75), and relating another organization's staff to one's own
// needs ADMIN_IDENTITY_GLOBAL (F78). The operators hold the framework's ADMIN_IDENTITY_* permissions through spec
// groups, never an app group. New spec, no Groovy original.
// Run: ./moq test mr-mantle --spec party/StaffIdentity
const S = "mantle.party.IdentityServices."
const dayMillis = 86400000
const effectiveTime = Date.now()
const users = {}
const parties = {}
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
// as username with artifact authorization on, as a screen calls the services
function as(username, run) {
    login(username, "Lantern-quartz-41!")
    ec.artifactExecution.enableAuthz()
    try {
        return run()
    } finally {
        ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
}
const rows = (entityName, conditions) => Array.from(ec.entity.find(entityName).condition(conditions).disableAuthz().list())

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

feature("two internal organizations, an operator of one, staff of each and an identity working for both", {
    when() {
        orgId = call("mantle.party.PartyServices.create#Organization", {
            organizationName: "Staff One Co",
            roleTypeId: "OrgInternal"
        }).partyId
        otherOrgId = call("mantle.party.PartyServices.create#Organization", {
            organizationName: "Staff Two Co",
            roleTypeId: "OrgInternal"
        }).partyId
        call("create#moqui.security.UserGroup", {userGroupId: "SID_OPERATORS", description: "Spec identity operators"})
        call("create#moqui.security.UserGroup", {userGroupId: "SID_GLOBAL", description: "Spec identity global"})
        for (const permission of ["ADMIN_IDENTITY_VIEW", "ADMIN_IDENTITY_MANAGE"])
            call("create#moqui.security.UserGroupPermission", {
                userGroupId: "SID_OPERATORS",
                userPermissionId: permission,
                fromDate: effectiveTime - dayMillis
            })
        call("create#moqui.security.UserGroupPermission", {
            userGroupId: "SID_GLOBAL",
            userPermissionId: "ADMIN_IDENTITY_GLOBAL",
            fromDate: effectiveTime - dayMillis
        })
        // a registered bundle (the capability registry) an app would supply, and a group that is not one
        call("create#moqui.security.UserGroup", {userGroupId: "SID_BUNDLE", description: "Spec staff bundle"})
        call("create#moqui.security.CapabilityBundle", {
            userGroupId: "SID_BUNDLE",
            appName: "Spec",
            description: "Spec staff bundle"
        })
        call("create#moqui.security.UserGroup", {userGroupId: "SID_UNREGISTERED", description: "Spec unregistered"})
        const person = (key, username, orgs) => {
            parties[key] = call("mantle.party.PartyServices.create#Person", {firstName: key, lastName: "Staff"}).partyId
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
        // the chief's grant names MANTLE_ACTIVE_ORG, as an administrator's app root does; ALWAYS, so it is the one the
        // services run under rather than their ALL_USERS grant; the notes grant names MANTLE_USER_ORG, as an app's groups do
        call("create#moqui.security.UserGroup", {userGroupId: "SID_CHIEFS", description: "Spec identity chiefs"})
        call("create#moqui.security.UserGroup", {userGroupId: "SID_NOTES", description: "Spec record notes"})
        call("create#moqui.security.ArtifactGroup", {artifactGroupId: "SID_IDENTITY", description: "Spec identity services"})
        call("create#moqui.security.ArtifactGroupMember", {
            artifactGroupId: "SID_IDENTITY",
            artifactTypeEnumId: "AT_SERVICE",
            artifactName: "mantle\\.party\\.IdentityServices\\..*",
            nameIsPattern: "Y",
            inheritAuthz: "Y"
        })
        call("create#moqui.security.ArtifactGroup", {artifactGroupId: "SID_NOTES", description: "Spec record notes"})
        call("create#moqui.security.ArtifactGroupMember", {
            artifactGroupId: "SID_NOTES",
            artifactTypeEnumId: "AT_SERVICE",
            artifactName: "mantle.party.CommunicationServices.get#RecordLinkInfo",
            nameIsPattern: "N",
            inheritAuthz: "Y"
        })
        for (const [authzId, groupId, artifactGroupId, type, filterSetId] of [
            ["SID_CHIEFS", "SID_CHIEFS", "SID_IDENTITY", "AUTHZT_ALWAYS", "MANTLE_ACTIVE_ORG"],
            ["SID_NOTES", "SID_NOTES", "SID_NOTES", "AUTHZT_ALLOW", "MANTLE_USER_ORG"]
        ]) {
            call("create#moqui.security.ArtifactAuthz", {
                artifactAuthzId: authzId,
                userGroupId: groupId,
                artifactGroupId,
                authzTypeEnumId: type,
                authzActionEnumId: "AUTHZA_ALL"
            })
            call("create#moqui.security.ArtifactAuthzFilter", {artifactAuthzId: authzId, entityFilterSetId: filterSetId})
        }
        person("Operator", "sid.operator", [orgId])
        person("Chief", "sid.chief", [orgId])
        person("Global", "sid.global", [orgId])
        person("One", "sid.one", [orgId])
        person("Two", "sid.two", [otherOrgId])
        person("Both", "sid.both", [orgId, otherOrgId])
        // works for the one, and starts at the other in three days
        person("Later", "sid.later", [orgId])
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtEmployee",
            fromPartyId: parties.Later,
            toPartyId: otherOrgId,
            toRoleTypeId: "OrgInternal",
            fromDate: effectiveTime + 3 * dayMillis
        })
        for (const [groupId, keys] of [
            ["SID_OPERATORS", ["Operator", "Global", "Chief"]],
            ["SID_CHIEFS", ["Chief"]],
            ["SID_NOTES", ["Operator", "Two"]]
        ])
            for (const key of keys)
                call("create#moqui.security.UserGroupMember", {
                    userGroupId: groupId,
                    userId: users[key],
                    fromDate: effectiveTime - dayMillis
                })
        call("create#moqui.security.UserGroupMember", {
            userGroupId: "SID_GLOBAL",
            userId: users.Global,
            fromDate: effectiveTime - dayMillis
        })
        call("create#moqui.security.UserAuthcFactor", {
            factorId: "SID_FACTOR",
            userId: users.Both,
            factorTypeEnumId: "UafTotp",
            fromDate: effectiveTime - dayMillis,
            needsValidation: "N"
        })
    },
    then() {
        orgId && otherOrgId && users.Operator && users.Both
    }
})

feature("a sign-in the server made as the user is not the last sign-in, and the access events tell it apart", {
    when() {
        const at = Date.now() - 3600000
        const signIn = (minutes, madeForEnumId) =>
            call("create#moqui.security.UserLoginHistory", {
                userId: users.One,
                fromDate: new Date(at + minutes * 60000),
                successfulLogin: "Y",
                madeForEnumId
            })
        signIn(0, null)
        signIn(30, "LmfScreenshot")
        const accessEnds = terminateDate => call("update#moqui.security.UserAccount", {userId: users.One, terminateDate})
        accessEnds("2037-12-28T12:00:00.000Z")
        const out = as("sid.operator", () => ({
            found: result(S + "find#Users", {text: "sid."}).userList.find(row => row.userId == users.One),
            events: result(S + "get#AccountHistory", {userId: users.One}).eventList
        }))
        accessEnds(null)
        return {at, out}
    },
    then({at, out}) {
        // a date of a change is a time as the page shows them, not the text it was written with
        out.events.some(row => row.event == "Access ends changed" && /^ → 2037-12-2[89] \d\d:\d\d$/.test(row.detail))
        Number(out.found.lastLoginDate) == at
        out.events.some(row => row.event == "Signed in by the server" && row.detail == "A screenshot for Assist" && !row.actor)
        out.events.some(row => row.event == "Signed in" && row.time == at && row.actor)
    }
})

feature("an operator finds its organization's staff, not another organization's, and is refused that one's account", {
    when() {
        return as("sid.operator", () => ({
            found: result(S + "find#Users", {text: "sid."}),
            other: result(S + "get#Account", {userId: users.Two}),
            shared: result(S + "get#Account", {userId: users.Both}),
            otherOrganization: result(S + "find#Users", {organizationPartyId: otherOrgId})
        }))
    },
    then({found, other, shared, otherOrganization}) {
        const ids = found.userList.map(row => row.userId)
        ids.includes(users.One) && ids.includes(users.Both) && !ids.includes(users.Two)
        found.userList.find(row => row.userId == users.Both).organizations == "Staff One Co"
        found.userList.find(row => row.userId == users.Both).otherOrganizationCount == 1
        other.error.includes("RECORD_UNAVAILABLE")
        shared.error == "" && shared.sharedBeyondScope == true && shared.canChangeAccount == false
        // the other organization is not named, and its factor is metadata only
        shared.organizations.length == 1 && shared.organizations[0].partyId == orgId
        shared.factorList.some(row => row.factorId == "SID_FACTOR") && !JSON.stringify(shared).includes("factorOption")
        otherOrganization.error.includes("RECORD_UNAVAILABLE")
    }
})

feature(
    "an authorization naming MANTLE_ACTIVE_ORG sees every organization's staff with none active, the active one's with one (F65)",
    {
        when() {
            // ADMIN, called directly (as the Assistant's tool is), under its own MANTLE_ACTIVE_ORG grant of the services
            ec.artifactExecution.enableAuthz()
            let admin
            try {
                admin = result(S + "find#Users", {text: "sid."}).userList.map(row => row.userId)
            } finally {
                ec.artifactExecution.disableAuthz()
            }
            return Object.assign(
                {admin},
                as("sid.chief", () => {
                    const none = {
                        found: result(S + "find#Users", {text: "sid."}),
                        shared: result(S + "get#Account", {userId: users.Both})
                    }
                    ec.user.setPreference("ACTIVE_ORGANIZATION", orgId)
                    try {
                        return {
                            none,
                            active: result(S + "find#Users", {text: "sid."}),
                            other: result(S + "get#Account", {userId: users.Two}),
                            shared: result(S + "get#Account", {userId: users.Both})
                        }
                    } finally {
                        ec.user.setPreference("ACTIVE_ORGANIZATION", null)
                    }
                })
            )
        },
        then({admin, none, active, other, shared}) {
            admin.includes(users.One) && admin.includes(users.Two)
            const noneIds = none.found.userList.map(row => row.userId)
            noneIds.includes(users.One) && noneIds.includes(users.Two)
            none.shared.error == "" && none.shared.sharedBeyondScope == false
            const activeIds = active.userList.map(row => row.userId)
            activeIds.includes(users.One) && !activeIds.includes(users.Two)
            other.error.includes("RECORD_UNAVAILABLE")
            shared.sharedBeyondScope == true && shared.canChangeAccount == false
        }
    }
)

feature(
    "the shared identity's account-wide change is refused without ADMIN_IDENTITY_GLOBAL; a reset request is sent and sets no password; a second factor is recovered and not ended",
    {
        when() {
            const before = rows("moqui.security.UserAccount", {userId: users.Both})[0]
            const proof = {userId: users.Both, verifyMethodEnumId: "FvmPhoneCall", verifyNote: "Called their extension"}
            const operator = as("sid.operator", () => {
                const revision = result(S + "get#Account", {userId: users.Both}).account.revision
                return {
                    account: result(S + "store#Account", {
                        userId: users.Both,
                        expectedRevision: revision,
                        emailAddress: "taken@example.com"
                    }),
                    recovery: result(S + "request#FactorRecovery", proof),
                    lock: result(S + "reset#Authentication", {userId: users.Both, resetKind: "lock"}),
                    later: result(S + "reset#Authentication", {userId: users.Later, resetKind: "lock"}),
                    laterFound: result(S + "get#Account", {userId: users.Later}),
                    password: result(S + "reset#Authentication", {userId: users.Both, resetKind: "password", reason: "Forgot it"}),
                    // addresses no sign-in reads: the framework's rule (admin/Identity.js ipAllowedRefusal), as a refusal
                    addresses: result(S + "store#Account", {
                        userId: users.One,
                        expectedRevision: result(S + "get#Account", {userId: users.One}).account.revision,
                        ipAllowed: "10.1.0.0/16"
                    })
                }
            })
            const after = rows("moqui.security.UserAccount", {userId: users.Both})[0]
            const global = as("sid.global", () => {
                const reset = result(S + "reset#Authentication", {userId: users.Both, resetKind: "factor"})
                const asked = result(S + "request#FactorRecovery", proof)
                const found = result(S + "get#Account", {userId: users.Both})
                return {reset, asked, found}
            })
            const id = {userId: users.Both, factorRecoveryId: global.asked.factorRecoveryId}
            const others = as("sid.operator", () => [
                result(S + "reveal#FactorRecoveryCode", id),
                result(S + "cancel#FactorRecovery", id),
                // named with a user of the operator's own organization, it is still the other's
                result(S + "cancel#FactorRecovery", {...id, userId: users.One})
            ])
            const shown = as("sid.global", () => result(S + "reveal#FactorRecoveryCode", id))
            const cancelled = as("sid.global", () => result(S + "cancel#FactorRecovery", id))
            const factor = rows("moqui.security.UserAuthcFactor", {factorId: "SID_FACTOR"})[0]
            return {before, operator, after, global, others, shown, cancelled, factor}
        },
        then({before, operator, after, global, others, shown, cancelled, factor}) {
            operator.account.applied == false && operator.account.reasonCode == "IDENTITY_GLOBAL"
            operator.recovery.applied == false && operator.recovery.reasonCode == "IDENTITY_GLOBAL"
            operator.lock.reasonCode == "IDENTITY_GLOBAL"
            operator.later.reasonCode == "IDENTITY_GLOBAL"
            operator.laterFound.organizations.length == 1 && operator.laterFound.otherOrganizationCount == 0
            operator.laterFound.canChangeAccount == false
            after.emailAddress == before.emailAddress
            // reset#Password: a reset password for the user to change, the current password kept
            operator.password.applied == true
            operator.addresses.applied == false && operator.addresses.reasonCode == "IP_INVALID"
            after.resetPassword != null && after.currentPassword == before.currentPassword
            global.reset.applied == false && global.reset.reasonCode == "FACTOR_RECOVERY"
            global.asked.applied == true
            global.found.recoveryList.length == 1 && global.found.recoveryList[0].canReveal == true
            global.found.canRecoverFactor == false
            !JSON.stringify(global.found).includes("codeHash")
            others.slice(0, 2).every(out => out.applied == false && out.reasonCode == "IDENTITY_GLOBAL")
            others[2].error.includes("RECORD_UNAVAILABLE")
            shown.applied == true && shown.recoveryCode.length == 19
            cancelled.applied == true
            factor.thruDate == null
        }
    }
)

// Who could approve or start a recovery, which moqui operator asks before it acts (user-facade/factor-recovery@approver-scope-service).
feature("an administrator who does not reach an account, by its organizations, is not counted as one who could recover its factor", {
    when() {
        const admin = rows("moqui.security.UserAccount", {username: "john.doe"})[0].userId
        const administratorIds = [users.Operator, users.Global, admin]
        const names = new Map([[users.Operator, "operator"], [users.Global, "global"], [admin, "admin"]])
        const reach = userId => result(S + "filter#AdministratorsInReach", {userId, administratorIds}).administratorIds.map(id => names.get(id))
        call("create#moqui.security.UserAccount", {userId: "SID_NO_ORG", username: "sid.none", emailAddress: "sid.none@example.com"})
        // through the framework's service: the account of the organization that none of the spec's operators administers
        call("create#moqui.security.UserAuthcFactor", {factorId: "SID_FACTOR_TWO", userId: users.Two, factorTypeEnumId: "UafTotp",
            fromDate: effectiveTime - dayMillis, needsValidation: "N"})
        const asked = operatorCall("org.moqui.impl.FactorRecoveryServices.start#ByOperator", {username: "sid.two", verifyMethodEnumId: "FvmInPerson", verifyNote: "Spec"})
        // signs in by password again below
        ec.entity.find("moqui.security.UserAuthcFactor").condition("factorId", "SID_FACTOR_TWO").deleteAll()
        return {
            one: reach(users.One),
            two: reach(users.Two),
            both: reach(users.Both),
            later: reach(users.Later),
            none: reach("SID_NO_ORG"),
            asked
        }
    },
    then({one, two, both, later, none, asked}) {
        one == ["operator", "global", "admin"]
        // of the other organization, of both, and of none
        two == ["admin"]
        both == ["global", "admin"]
        later == both
        none == ["admin"]
        asked.reasonCode == "ADMINISTRATOR"
        asked.reason.includes("john.doe")
        !asked.reason.includes("sid.")
    }
})

feature(
    "an organization membership is dated and ended, never deleted, refused for another organization, and relating another's staff needs ADMIN_IDENTITY_GLOBAL (F78)",
    {
        when() {
            const cover = {partyId: parties.Two, organizationPartyId: orgId, relationshipTypeEnumId: "PrtAgent"}
            // Two is the other organization's staff: relating it to the operator's organization would make it readable
            const crossing = as("sid.operator", () => result(S + "store#OrganizationMembership", cover))
            const {added, duplicate} = as("sid.global", () => ({
                added: result(S + "store#OrganizationMembership", Object.assign({reason: "Covering"}, cover)),
                duplicate: result(S + "store#OrganizationMembership", cover)
            }))
            return Object.assign(
                {crossing, added, duplicate},
                as("sid.operator", () => {
                    const elsewhere = result(S + "store#OrganizationMembership", {
                        partyId: parties.One,
                        organizationPartyId: otherOrgId
                    })
                    const stale = result(S + "store#OrganizationMembership", {
                        partyRelationshipId: added.partyRelationshipId,
                        expectedRevision: "1"
                    })
                    // the job title alone (SEC-BOS-89: Commons no longer retitles staff), then the end
                    const titled = result(S + "store#OrganizationMembership", {
                        partyRelationshipId: added.partyRelationshipId,
                        expectedRevision: added.revision,
                        changeTitle: true,
                        relationshipName: "Covering agent",
                        reason: "Title"
                    })
                    const title = rows("mantle.party.PartyRelationship", {partyRelationshipId: added.partyRelationshipId})[0]
                    const ended = result(S + "store#OrganizationMembership", {
                        partyRelationshipId: added.partyRelationshipId,
                        expectedRevision: titled.revision,
                        reason: "Cover over"
                    })
                    return {elsewhere, stale, ended, titled, title}
                })
            )
        },
        then({crossing, added, duplicate, elsewhere, stale, ended, titled, title}) {
            titled.applied == true
            title.relationshipName == "Covering agent" && title.thruDate == null
            crossing.applied == false && crossing.reasonCode == "IDENTITY_GLOBAL"
            added.applied == true && duplicate.reasonCode == "MEMBERSHIP_EXISTS"
            elsewhere.error.includes("RECORD_UNAVAILABLE")
            stale.reasonCode == "REVISION_CHANGED"
            ended.applied == true
            const kept = rows("mantle.party.PartyRelationship", {partyRelationshipId: added.partyRelationshipId})
            kept.length == 1 && kept[0].thruDate != null
            rows("moqui.entity.EntityAuditLog", {
                changedEntityName: "mantle.party.PartyRelationship",
                pkPrimaryValue: added.partyRelationshipId
            }).some(row => row.changedFieldName == "thruDate" && row.changeReason == "Cover over")
        }
    }
)

feature(
    "a staff account comes with its organization and registered bundles; an unregistered group is refused with nothing written",
    {
        when() {
            return as("sid.operator", () => ({
                refused: result(S + "create#StaffAccount", {
                    firstName: "Nora",
                    lastName: "Refused",
                    emailAddress: "sid.refused@example.com",
                    organizationPartyId: orgId,
                    bundleGroupIdList: ["SID_UNREGISTERED"],
                    sendReset: false
                }),
                created: result(S + "create#StaffAccount", {
                    firstName: "Nina",
                    lastName: "New",
                    emailAddress: "sid.new@example.com",
                    organizationPartyId: orgId,
                    bundleGroupIdList: ["SID_BUNDLE"],
                    sendReset: false,
                    reason: "Seasonal"
                })
            }))
        },
        then({refused, created}) {
            refused.applied == false && refused.reasonCode == "UNREGISTERED_BUNDLE"
            rows("moqui.security.UserAccount", {username: "sid.refused@example.com"}).length == 0
            created.applied == true && created.userId
            const account = rows("moqui.security.UserAccount", {userId: created.userId})[0]
            account.currentPassword == null
            rows("moqui.security.UserGroupMember", {userId: created.userId, userGroupId: "SID_BUNDLE"}).length == 1
            rows("mantle.party.PartyRelationship", {fromPartyId: created.partyId, toPartyId: orgId}).length == 1
        }
    }
)

feature("an organization's own contact, applicant and customer company's contact join its staff with ADMIN_IDENTITY_MANAGE", {
    when() {
        const person = (key, ownerPartyId) =>
            call("mantle.party.PartyServices.create#Person", {firstName: key, lastName: "Known", ownerPartyId}).partyId
        const owned = person("Olly", orgId)
        const applicant = person("Abby", "_NA_")
        call("create#mantle.humanres.employment.EmploymentApplication", {
            organizationPartyId: orgId,
            applyingPartyId: applicant,
            applicationDate: ec.user.nowTimestamp
        })
        const contact = person("Carl", "_NA_")
        const company = call("mantle.party.PartyServices.create#Organization", {
            organizationName: "Staff Customer Co",
            roleTypeId: "Customer",
            ownerPartyId: orgId
        }).partyId
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtContact",
            fromPartyId: contact,
            toPartyId: company,
            fromDate: effectiveTime - dayMillis
        })
        return as("sid.operator", () => ({
            owned: result(S + "store#OrganizationMembership", {partyId: owned, organizationPartyId: orgId}),
            applicant: result(S + "store#OrganizationMembership", {partyId: applicant, organizationPartyId: orgId}),
            contact: result(S + "create#StaffAccount", {
                partyId: contact,
                emailAddress: "sid.known@example.com",
                organizationPartyId: orgId,
                bundleGroupIdList: ["SID_BUNDLE"],
                sendReset: false
            })
        }))
    },
    then({owned, applicant, contact}) {
        owned.applied == true
        applicant.applied == true
        contact.applied == true
        contact.userId != null
    }
})

feature(
    "bounded delegation: an account holding a sealed permission the operator lacks, one in a group a wider administrator assigns, or a site identity, is refused (review R1, R2)",
    {
        when() {
            // a person with an account and no organization: a site identity
            parties.Site = call("mantle.party.PartyServices.create#Person", {firstName: "Site", lastName: "Staff"}).partyId
            users.Site = call("mantle.party.PartyServices.create#PartyUserAccount", {
                partyId: parties.Site,
                emailAddress: "sid.site@example.com",
                username: "sid.site"
            }).userId
            // staff in a bundle that only the holders of ADMIN_ACCESS_MANAGE assign, which the operator does not hold
            call("create#moqui.security.UserGroup", {userGroupId: "SID_ASSIGNED", description: "Spec app administrators"})
            call("create#moqui.security.CapabilityBundle", {
                userGroupId: "SID_ASSIGNED",
                delegablePermissionId: "ADMIN_ACCESS_MANAGE",
                appName: "Spec",
                description: "Spec app administrators"
            })
            parties.Assigned = call("mantle.party.PartyServices.create#Person", {firstName: "Assigned", lastName: "Staff"}).partyId
            users.Assigned = call("mantle.party.PartyServices.create#PartyUserAccount", {
                partyId: parties.Assigned,
                emailAddress: "sid.assigned@example.com",
                username: "sid.assigned"
            }).userId
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtEmployee",
                fromPartyId: parties.Assigned,
                toPartyId: orgId,
                toRoleTypeId: "OrgInternal",
                fromDate: effectiveTime - dayMillis
            })
            call("create#moqui.security.UserGroupMember", {
                userGroupId: "SID_ASSIGNED",
                userId: users.Assigned,
                fromDate: effectiveTime - dayMillis
            })
            const before = rows("moqui.security.UserAccount", {userId: users.Global})[0]
            const operator = as("sid.operator", () => ({
                account: result(S + "store#Account", {
                    userId: users.Global,
                    expectedRevision: result(S + "get#Account", {userId: users.Global}).account.revision,
                    emailAddress: "sid.taken@example.com"
                }),
                lock: result(S + "reset#Authentication", {userId: users.Global, resetKind: "lock"}),
                assigned: result(S + "reset#Authentication", {userId: users.Assigned, resetKind: "lock"}),
                ordinary: result(S + "reset#Authentication", {userId: users.One, resetKind: "lock"}),
                site: result(S + "store#OrganizationMembership", {partyId: parties.Site, organizationPartyId: orgId})
            }))
            const global = as("sid.global", () =>
                result(S + "store#OrganizationMembership", {partyId: parties.Site, organizationPartyId: orgId})
            )
            return {before, operator, global, after: rows("moqui.security.UserAccount", {userId: users.Global})[0]}
        },
        then({before, operator, global, after}) {
            // sid.global holds the sealed ADMIN_IDENTITY_GLOBAL, which sid.operator does not
            operator.account.applied == false && operator.account.reasonCode == "IDENTITY_PRIVILEGED"
            operator.lock.reasonCode == "IDENTITY_PRIVILEGED"
            operator.assigned.reasonCode == "IDENTITY_PRIVILEGED"
            operator.ordinary.error == "" && operator.ordinary.reasonCode != "IDENTITY_PRIVILEGED"
            after.emailAddress == before.emailAddress
            operator.site.applied == false && operator.site.reasonCode == "IDENTITY_GLOBAL"
            global.applied == true
        }
    }
)

feature("an account's notes follow the organization filters, and with none named are nobody's (F75)", {
    when() {
        // as the user, with authorization on (the notes grant's MANTLE_USER_ORG) or off (no organization filter)
        const visible = (username, userId, authz = true) => {
            login(username, "Lantern-quartz-41!")
            if (authz) ec.artifactExecution.enableAuthz()
            try {
                return result("mantle.party.CommunicationServices.get#RecordLinkInfo", {
                    recordEntityName: "moqui.security.UserAccount",
                    recordId: userId,
                    checkOnly: true
                }).recordVisible
            } finally {
                ec.artifactExecution.disableAuthz()
                login("john.doe")
            }
        }
        return {
            inScope: visible("sid.operator", users.One),
            outOfScope: visible("sid.operator", users.Two),
            otherOrganization: visible("sid.two", users.One),
            ownOrganization: visible("sid.two", users.Both),
            noFilter: visible("sid.operator", users.One, false)
        }
    },
    then({inScope, outOfScope, otherOrganization, ownOrganization, noFilter}) {
        inScope == true && outOfScope == false
        otherOrganization == false && ownOrganization == true
        noFilter == false
    }
})

feature("an identity operator narrows the addresses their own account signs in from, and another widens them", {
    when() {
        const addresses = () => rows("moqui.security.UserAccount", {userId: users.Operator})[0].ipAllowed
        const store = ipAllowed => result(S + "store#Account", {userId: users.Operator, ipAllowed, reason: "Spec addresses",
            expectedRevision: result(S + "get#Account", {userId: users.Operator}).account.revision})
        const own = as("sid.operator", () => ({first: store("10.0.*.*"), wider: store("10.*.*.*"), none: store(""), narrower: store("10.0.3.*")}))
        own.stored = addresses()
        const chief = as("sid.chief", () => store(""))
        const reasons = rows("moqui.entity.EntityAuditLog", {changedEntityName: "moqui.security.UserAccount", changedFieldName: "ipAllowed",
            pkPrimaryValue: users.Operator}).map(row => row.changeReason)
        return {own, chief, after: addresses(), reasons}
    },
    then({own, chief, after, reasons}) {
        own.first.applied == true
        [own.wider, own.none].map(out => out.reasonCode) == ["OWN_ACCOUNT", "OWN_ACCOUNT"]
        own.narrower.applied == true && own.stored == "10.0.3.*"
        chief.applied == true && !after
        reasons == ["Spec addresses", "Spec addresses", "Spec addresses"]
    }
})
