// A user group for people from outside (one that grants EXTERNAL_USER, such as the visitors of mr-three's village) is for a customer's account alone: the one rule
// (service/mantle/party/CustomerAccounts.js) of the accounts offered for it, of the refusal of another one, and of who is a customer; and the permission is not
// granted to a group with members of ours. Accounts made as rows, one of each kind.
// Run: ./moq test mr-mantle --spec CustomerAccounts
const accounts = ec.resource.script("component://mr-mantle/service/mantle/party/CustomerAccounts.js")
const S = "moqui.security."
const ACCESS = "org.moqui.admin.AccessServices."
const TERM = "cusacc"
const OUTSIDE = "CUSACC_OUTSIDE"
const CUSTOMERS = "CUSACC_CUSTOMERS"
const STAFF = "CUSACC_STAFF"
const GUARDED = "CUSACC_GUARDED"
const LATER = "CUSACC_LATER"
const ORG = "ORG_ZIZI_SERVICES"
const DAY = 86400000
const at = days => Number(ec.user.nowTimestamp) + days * DAY
const make = (entity, fields) => ec.entity.makeValue(entity).setAll(fields).createOrUpdate()
/** Writes rows as they could be from before the rule, with no rule of an entity asked. */
function unruled(write) {
    const wasOff = ec.artifactExecution.disableEntityEca()
    try {
        return write()
    } finally {
        if (!wasOff) ec.artifactExecution.enableEntityEca()
    }
}
const member = (userGroupId, more = {}) => ({member: {userGroupId, ...more}})
const works = (relationshipTypeEnumId, more = {}) => ({works: {relationshipTypeEnumId, ...more}})
const later = {fromDate: at(5)}
const over = {fromDate: at(-5), thruDate: at(-1)}

/** Each kind of account: what it is, whether it is offered (and taken) for a group for people from outside, and whether it is a customer's now. One without an
 *  address, as those of the server's own agents are, is not offered, and is a client's as well as any if somebody names it. */
const KINDS = [
    ["person", {}, true, true],
    ["partyless", {party: false}, true, true],
    ["unverified", {party: false, verified: false}, true, false],
    ["customergroup", {party: false, ...member(CUSTOMERS)}, true, true],
    // a row of the group that everybody is in says nothing
    ["everybody", {party: false, ...member("ALL_USERS")}, true, true],
    ["leftgroup", {party: false, ...member(STAFF, over)}, true, true],
    ["leftwork", works("PrtEmployee", over), true, true],
    ["staffgroup", {party: false, ...member(STAFF)}, false, false],
    // of a person with a party their relationships say where they work, so an administrator may give a customer more later
    ["partystaffgroup", member(STAFF), false, true],
    ["latergroup", member(STAFF, later), false, true],
    ["guarded", {party: false, ...member(GUARDED)}, false, false],
    ["employee", works("PrtEmployee"), false, false],
    ["laterhire", works("PrtEmployee", later), false, true],
    ["representative", works("PrtRepresentative"), false, false],
    ["guest", {household: "HmkGuest"}, false, false],
    ["ours", {roleTypeId: "OrgInternal"}, false, false],
    ["disabled", {account: {disabled: "Y"}}, false, false],
    ["ended", {account: {terminateDate: at(-1)}}, false, true],
    ["display", {account: {displayAccount: "Y"}}, false, true],
    ["noaddress", {party: false, account: {emailAddress: null}}, false, false]
]
const idOf = kind => "CUSACC_" + kind.toUpperCase()

function account(kind, {party = true, verified = true, account: fields, member: group, works: relationship, household, roleTypeId}) {
    const id = idOf(kind),
        partyId = party ? id : null,
        emailAddress = `${kind}@${TERM}.example`
    if (party) make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    if (roleTypeId) make("mantle.party.PartyRole", {partyId, roleTypeId})
    make(S + "UserAccount", {userId: id, username: `${TERM}.${kind}`, userFullName: `Account ${kind}`, partyId, emailAddress, ...fields})
    if (verified) make(S + "public.VerifiedAddress", {userId: id, emailAddress, verifiedDate: at(-10)})
    if (group) make(S + "UserGroupMember", {userGroupMemberId: id, userId: id, fromDate: at(-10), ...group})
    if (relationship)
        make("mantle.party.PartyRelationship", {partyRelationshipId: id, fromPartyId: partyId, toPartyId: ORG, toRoleTypeId: "OrgInternal", fromDate: at(-10), ...relationship})
    // by the place in it alone: the application with households gives groups with one, which would say it too
    if (household)
        unruled(() => make("mantle.party.HouseholdMember", {householdMemberId: id, organizationPartyId: "CUSACC_HOME", partyId, memberKindEnumId: household, fromDate: at(-10)}))
}
/** A service of the access administration as john.doe, with its answer or the error that it ended with. */
function access(name, parameters) {
    try {
        const out = ec.service.sync().name(ACCESS + name).parameters(parameters).call()
        return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
    } catch (error) {
        return {error: ec.message.getErrorsString() || error.message}
    } finally {
        ec.message.clearErrors()
    }
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const userGroupId of [OUTSIDE, CUSTOMERS, STAFF, GUARDED]) {
            make(S + "UserGroup", {userGroupId, description: "Spec " + userGroupId})
            make(S + "CapabilityBundle", {userGroupId, appName: "Spec", description: "Spec " + userGroupId})
        }
        const grants = {[OUTSIDE]: "EXTERNAL_USER", [CUSTOMERS]: "SITE_CUSTOMER", [GUARDED]: "GUARDED_ACCOUNT"}
        for (const [userGroupId, userPermissionId] of Object.entries(grants))
            make(S + "UserGroupPermission", {userGroupPermissionId: userGroupId, userGroupId, userPermissionId, fromDate: at(-10)})
        make(S + "CapabilityBundlePermission", {userGroupId: OUTSIDE, userPermissionId: "EXTERNAL_USER"})
        make("mantle.party.Party", {partyId: "CUSACC_HOME", partyTypeEnumId: "PtyOrganization"})
        // a household only once it has both roles: it stays none for the other specs of the run
        make("mantle.party.PartyRole", {partyId: "CUSACC_HOME", roleTypeId: "OrgHousehold"})
        for (const [kind, shape] of KINDS) account(kind, shape)
    },
    cleanupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const userGroupId of [OUTSIDE, CUSTOMERS, STAFF, GUARDED])
            for (const entity of ["UserGroupMember", "UserGroupPermission", "CapabilityBundlePermission", "CapabilityBundle"])
                ec.entity.find(S + entity).condition({userGroupId}).deleteAll()
        ec.artifactExecution.enableAuthz()
    }
})

feature("a customer's account, with or without a person, is offered for a group for people from outside, and who is anything else here is not and is refused it", {
    when() {
        const kinds = KINDS.map(([kind]) => kind),
            offered = accounts.choices(TERM, 100)
        return {
            offered: offered.map(({userId}) => kinds.find(kind => idOf(kind) === userId)).sort(),
            unverified: offered.filter(({isVerified}) => !isVerified).map(({userId}) => userId).join(),
            // the first by name, however many others have the name too
            first: accounts.choices("account", 2).length,
            taken: kinds.filter(kind => !accounts.against(idOf(kind), OUTSIDE)).sort(),
            customers: kinds.filter(kind => accounts.isCustomer(idOf(kind))).sort(),
            none: [accounts.isCustomer(null), accounts.isCustomer("CUSACC_NOBODY")].join()
        }
    },
    then({offered, unverified, first, taken, customers, none}) {
        const those = column => KINDS.filter(row => row[column]).map(([kind]) => kind).sort()
        assert.deepEqual(offered, those(2))
        assert.deepEqual(taken, [...those(2), "noaddress"].sort())
        assert.deepEqual(customers, those(3))
        unverified == "CUSACC_UNVERIFIED"
        first == 2
        none == "false,false"
    }
})

feature("a membership that would make an account of ours one from outside is refused with its reason, by the group and in a proposal, and one that is there is changed and ended", {
    when() {
        const add = (kind, more = {}) => access("store#Membership", {userGroupId: OUTSIDE, userId: idOf(kind), ...more}),
            there = unruled(() => make(S + "UserGroupMember", {userGroupMemberId: "CUSACC_THERE", userGroupId: OUTSIDE, userId: idOf("employee"), fromDate: at(-1)})),
            revision = () => String(ec.entity.find(S + "UserGroupMember").condition("userGroupMemberId", "CUSACC_THERE").one().lastUpdatedStamp),
            one = {userGroupId: OUTSIDE, userId: idOf("employee"), userGroupMemberId: there.userGroupMemberId}
        // who may give no membership is told nothing of the account
        login("joe@public.com")
        ec.artifactExecution.disableAuthz()
        const stranger = add("laterhire").error
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        return {
            stranger,
            given: add("partyless").applied,
            again: add("partyless").reasonCode,
            hire: add("laterhire").error,
            staff: add("staffgroup").error,
            // any other group is given as before
            other: access("store#Membership", {userGroupId: CUSTOMERS, userId: idOf("staffgroup")}).applied,
            proposed: [CUSTOMERS, OUTSIDE].map(id => access("apply#GrantProposal", {userId: idOf("representative"), bundleGroupIdList: [id]})).map(({applied, error}) => applied || error),
            changed: access("store#Membership", {...one, expectedRevision: revision(), thruDate: at(3)}).applied,
            ended: access("end#Membership", {...one, expectedRevision: revision()}).applied
        }
    },
    then({stranger, given, again, hire, staff, other, proposed, changed, ended}) {
        stranger.includes("ADMIN_ACCESS_MANAGE") && !stranger.includes("works for")
        given == true
        again == "MEMBERSHIP_EXISTS"
        // the reason alone, with no "Error: " of a script before it
        hire.startsWith("Account laterhire works for an organization here")
        staff.includes("Account staffgroup is in the group CUSACC_STAFF, which is not for customers")
        other == true
        proposed[0] == true
        proposed[1].includes("Account representative works for")
        changed == true
        ended == true
    }
})

/** What a write says to who makes it: null where it is taken. */
function refusalOf(write) {
    try {
        write()
        return ec.message.hasError() ? ec.message.getErrorsString() : null
    } catch (error) {
        return error.message
    } finally {
        ec.message.clearErrors()
    }
}

feature("the rule stands where the row is written, whatever writes it; the reason is told to who may manage access alone, and a load of a household and a sign-on are not kept from it", {
    when() {
        const row = (kind, more) => () => {
                const value = ec.entity.makeValue(S + "UserGroupMember")
                value.setAll({userGroupId: OUTSIDE, userId: idOf(kind), fromDate: at(0), ...more}).setSequencedIdPrimary()
                value.create()
                return value
            },
            ended = row("representative", {fromDate: at(-3), thruDate: at(-2)})(),
            entered = {
                employee: refusalOf(row("employee")),
                // the kind of a group with a member of ours is asked in the same way
                permission: refusalOf(() => make(S + "UserGroupPermission", {userGroupPermissionId: "CUSACC_RAW", userGroupId: STAFF, userPermissionId: "EXTERNAL_USER", fromDate: at(0)})),
                resumed: refusalOf(() => make(S + "UserGroupMember", {userGroupMemberId: ended.userGroupMemberId, thruDate: null})),
                household: refusalOf(row("guest", {byHousehold: "Y"})),
                // a row that is there already, put into the group or given to somebody else
                moved: refusalOf(() => make(S + "UserGroupMember", {userGroupMemberId: idOf("staffgroup"), userGroupId: OUTSIDE})),
                handed: refusalOf(() => make(S + "UserGroupMember", {userGroupMemberId: row("noaddress")().userGroupMemberId, userId: idOf("employee")}))
            }
        // a group whose members will be from outside from a later day on
        make(S + "UserGroup", {userGroupId: LATER, description: "Spec"})
        make(S + "UserGroupPermission", {userGroupPermissionId: LATER, userGroupId: LATER, userPermissionId: "EXTERNAL_USER", fromDate: at(1)})
        const fromLater = [refusalOf(row("employee", {userGroupId: LATER})), accounts.againstStaff([LATER])]
        for (const entity of ["UserGroupMember", "UserGroupPermission"]) ec.entity.find(S + entity).condition({userGroupId: LATER}).deleteAll()
        // a load of a component's data, whose files are as somebody wrote them
        const loaded = []
        ec.entity.makeDataLoader().location("component://mr-mantle/test/party/CustomerAccountsData.xml").load([], loaded)
        const isLoaded = ec.entity.find(S + "UserGroupMember").condition("userGroupMemberId", "CUSACC_LOADED").count()
        // somebody who writes with authorization off and may manage no access, and nobody at all
        login("joe@public.com")
        const untold = refusalOf(row("ours"))
        logout()
        const signOn = [refusalOf(row("ours"))]
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        // somebody signed in, who confirms with the provider who they are (/sso/reauth)
        ec.artifactExecution.push("org.moqui.sso.AuthServices.handle#Callback", "AT_SERVICE", "AUTHZA_ALL", false)
        try {
            signOn.push(refusalOf(row("employee")))
        } finally {
            ec.artifactExecution.pop()
        }
        // who was let in is from outside now, and would be so for the features after this one
        ec.entity.find(S + "UserGroupMember").condition({userGroupId: OUTSIDE}).deleteAll()
        return {...entered, untold, signOn, fromLater, loaded, isLoaded}
    },
    then({employee, permission, resumed, household, moved, handed, untold, signOn, fromLater, loaded, isLoaded}) {
        employee.includes("Account employee works for an organization here")
        permission.includes("EXTERNAL_USER would make their accounts outside ones")
        resumed.includes("Account representative works for")
        household == null
        untold.includes("This account is given no group for people from outside")
        !untold.includes("works for")
        moved.includes("Account staffgroup is in the group")
        handed.includes("Account employee works for")
        assert.deepEqual(signOn, [null, null])
        fromLater[0].includes("Account employee works for")
        fromLater[1].includes(LATER + " is a group for people from outside")
        assert.deepEqual(loaded, [])
        isLoaded == 1
    }
})

feature("who is from outside already may be in a second such group, unless they work here", {
    when() {
        const second = "CUSACC_SECOND"
        make(S + "UserGroup", {userGroupId: second, description: "Spec"})
        make(S + "UserGroupPermission", {userGroupPermissionId: second, userGroupId: second, userPermissionId: "EXTERNAL_USER", fromDate: at(-10)})
        const out = ["guest", "guarded", "employee"].map(kind => {
            unruled(() => make(S + "UserGroupMember", {userGroupMemberId: "CUSACC2_" + kind, userGroupId: second, userId: idOf(kind), fromDate: at(-1)}))
            return !accounts.against(idOf(kind), OUTSIDE)
        })
        for (const entity of ["UserGroupMember", "UserGroupPermission"]) ec.entity.find(S + entity).condition({userGroupId: second}).deleteAll()
        return {out}
    },
    then({out}) {
        assert.deepEqual(out, [true, true, false])
    }
})

feature("who hires somebody from outside, or gives them a group of ours, is told that they stay from outside, and the one hired is not", {
    when() {
        const userId = idOf("person"),
            told = write => {
                write()
                const said = String(ec.message.messagesString || "")
                ec.message.clearAll()
                return said
            },
            hire = id => () =>
                make("mantle.party.PartyRelationship", {partyRelationshipId: "CUSACC_HIRE" + id, relationshipTypeEnumId: "PrtEmployee", fromPartyId: userId, toPartyId: ORG, toRoleTypeId: "OrgInternal", fromDate: at(1)}),
            // not one of work, or with nobody of ours
            relate = (id, fields) => () =>
                make("mantle.party.PartyRelationship", {partyRelationshipId: "CUSACC_HIRE" + id, relationshipTypeEnumId: "PrtEmployee", fromPartyId: userId, toPartyId: ORG, fromDate: at(1), ...fields}),
            join = (userGroupId, more) => () => make(S + "UserGroupMember", {userGroupMemberId: "CUSACC_JOIN" + userGroupId, userGroupId, userId, fromDate: at(0), ...more})
        ec.message.clearAll()
        const before = told(hire(0))
        ec.entity.find("mantle.party.PartyRelationship").condition("partyRelationshipId", "CUSACC_HIRE0").deleteAll()
        make(S + "UserGroupMember", {userGroupMemberId: "CUSACC_VISITS", userGroupId: OUTSIDE, userId, fromDate: at(-1)})
        const said = [before, told(join(CUSTOMERS)), told(join(STAFF))]
        // a customer's other relationships and groups are nobody's hire
        make(S + "UserGroup", {userGroupId: LATER, description: "Spec"})
        make(S + "UserGroupPermission", {userGroupPermissionId: LATER, userGroupId: LATER, userPermissionId: "EXTERNAL_USER", fromDate: at(-1)})
        const quiet = [
            relate(3, {relationshipTypeEnumId: "PrtEmergencyContact"}),
            relate(4, {toPartyId: "CUSACC_HOME"}),
            join(LATER),
            join("ALL_USERS"),
            join(GUARDED, {byHousehold: "Y"})
        ].map(told)
        for (const entity of ["UserGroupMember", "UserGroupPermission"]) ec.entity.find(S + entity).condition({userGroupId: LATER}).deleteAll()
        said.push(told(hire(1)))
        ec.user.internalLoginUser("cusacc.person")
        ec.artifactExecution.disableAuthz()
        said.push(told(hire(2)))
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const id of [1, 2, 3, 4]) ec.entity.find("mantle.party.PartyRelationship").condition("partyRelationshipId", "CUSACC_HIRE" + id).deleteAll()
        ec.entity.find(S + "UserGroupMember").condition({userId}).deleteAll()
        return {said, quiet}
    },
    then({said, quiet}) {
        assert.deepEqual(quiet, ["", "", "", "", ""])
        assert.deepEqual(said.map(text => text.includes("The account of Account person is in CUSACC_OUTSIDE")), [false, false, true, true, false])
    }
})

feature("EXTERNAL_USER is not granted to a group with a member who is no customer, alone or with its bundle, and the preview says so; a group of customers or clients gets it", {
    when() {
        const grant = (userGroupId, change) => {
                const grantList = [change],
                    preview = access("preview#Grants", {userGroupId, grantList})
                return {preview, applied: access("apply#Grants", {userGroupId, grantList, expectedRevision: preview.revision})}
            },
            alone = {action: "add", userPermissionId: "EXTERNAL_USER"},
            whole = {action: "add", bundleGroupId: OUTSIDE},
            put = (userGroupId, kind) => unruled(() => make(S + "UserGroupMember", {userGroupMemberId: "CUSACC_PUT_" + kind, userGroupId, userId: idOf(kind), fromDate: at(-1)})),
            refused = [alone, whole].map(change => grant(STAFF, change))
        ec.entity.find(S + "UserGroupMember").condition({userGroupId: CUSTOMERS}).deleteAll()
        // customers, with a person and without, and accounts that are no longer in use
        for (const kind of ["person", "everybody", "disabled"]) put(CUSTOMERS, kind)
        const customers = grant(CUSTOMERS, alone),
            [{userGroupPermissionId}] = Array.from(ec.entity.find(S + "UserGroupPermission").condition({userGroupId: CUSTOMERS, userPermissionId: "EXTERNAL_USER"}).list())
        // with a member of ours in it by a row from before, it is ended all the same
        put(CUSTOMERS, "employee")
        const ended = grant(CUSTOMERS, {action: "end", userPermissionId: "EXTERNAL_USER", userGroupPermissionId}),
            again = grant(CUSTOMERS, alone)
        // who is from outside by another group loses nothing
        ec.entity.find(S + "UserGroupMember").condition({userGroupId: GUARDED}).deleteAll()
        put(GUARDED, "unverified")
        const plain = grant(GUARDED, alone).applied
        unruled(() => make(S + "UserGroupMember", {userGroupMemberId: "CUSACC_BOTH", userGroupId: OUTSIDE, userId: idOf("unverified"), fromDate: at(-1)}))
        const both = grant(GUARDED, alone).applied
        // the same members in a group that is marked as one of clients, as Mantle's own data asks for
        make(S + "UserGroupPermission", {userGroupPermissionId: "CUSACC_CLIENTS", userGroupId: STAFF, userPermissionId: "PROJECT_CLIENT", fromDate: at(-1)})
        const clients = grant(STAFF, alone).applied
        return {refused, customers, ended, again, plain, both, clients}
    },
    then({refused, customers, ended, again, plain, both, clients}) {
        clients.applied == true
        refused.every(({preview}) => preview.allowed === false && preview.changeList[0].reason.includes("1 member(s) who work here or are no customers"))
        refused.every(({applied}) => String(applied.error || applied.reason).includes("End their memberships first"))
        customers.preview.allowed == true
        customers.applied.applied == true
        ended.applied.applied == true
        again.preview.allowed == false
        plain.applied != true
        both.applied == true
    }
})
