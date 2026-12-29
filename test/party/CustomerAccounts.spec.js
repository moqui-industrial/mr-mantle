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
const ORG = "ORG_ZIZI_SERVICES"
const DAY = 86400000
const at = days => Number(ec.user.nowTimestamp) + days * DAY
const make = (entity, fields) => ec.entity.makeValue(entity).setAll(fields).createOrUpdate()
const member = (userGroupId, more = {}) => ({member: {userGroupId, ...more}})
const works = (relationshipTypeEnumId, more = {}) => ({works: {relationshipTypeEnumId, ...more}})
const later = {fromDate: at(5)}
const over = {fromDate: at(-5), thruDate: at(-1)}

/** Each kind of account: what it is, whether it is offered (and taken) for a group for people from outside, and whether it is a customer's now. */
const KINDS = [
    ["person", {}, true, true],
    ["partyless", {party: false}, true, true],
    ["unverified", {party: false, verified: false}, true, false],
    ["customergroup", {party: false, ...member(CUSTOMERS)}, true, true],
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
    if (household) {
        // by the place in it alone: the application with households gives groups with one, which would say it too
        const wasOff = ec.artifactExecution.disableEntityEca()
        make("mantle.party.HouseholdMember", {householdMemberId: id, organizationPartyId: "CUSACC_HOME", partyId, memberKindEnumId: household, fromDate: at(-10)})
        if (!wasOff) ec.artifactExecution.enableEntityEca()
    }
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
        assert.deepEqual(taken, those(2))
        assert.deepEqual(customers, those(3))
        unverified == "CUSACC_UNVERIFIED"
        first == 2
        none == "false,false"
    }
})

feature("a membership that would make an account of ours one from outside is refused with its reason, by the group and in a proposal, and one that is there is changed and ended", {
    when() {
        const add = (kind, more = {}) => access("store#Membership", {userGroupId: OUTSIDE, userId: idOf(kind), ...more}),
            there = make(S + "UserGroupMember", {userGroupMemberId: "CUSACC_THERE", userGroupId: OUTSIDE, userId: idOf("employee"), fromDate: at(-1)}),
            revision = () => String(ec.entity.find(S + "UserGroupMember").condition("userGroupMemberId", "CUSACC_THERE").one().lastUpdatedStamp),
            one = {userGroupId: OUTSIDE, userId: idOf("employee"), userGroupMemberId: there.userGroupMemberId}
        return {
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
    then({given, again, hire, staff, other, proposed, changed, ended}) {
        given == true
        again == "MEMBERSHIP_EXISTS"
        hire.includes("Account laterhire works for an organization here")
        staff.includes("Account staffgroup is in the group CUSACC_STAFF, which is not for customers")
        other == true
        proposed[0] == true
        proposed[1].includes("Account representative works for")
        changed == true
        ended == true
    }
})

feature("EXTERNAL_USER is not granted to a group that has a member without it, alone or with its bundle, and the preview says so", {
    when() {
        const grant = (userGroupId, change) => {
                const grantList = [change],
                    preview = access("preview#Grants", {userGroupId, grantList})
                return {preview, applied: access("apply#Grants", {userGroupId, grantList, expectedRevision: preview.revision})}
            },
            alone = {action: "add", userPermissionId: "EXTERNAL_USER"},
            whole = {action: "add", bundleGroupId: OUTSIDE}
        // a group whose members are from outside by another one already
        make(S + "UserGroupMember", {userGroupMemberId: "CUSACC_BOTH", userGroupId: GUARDED, userId: idOf("partyless"), fromDate: at(-1)})
        ec.entity.find(S + "UserGroupMember").condition({userGroupId: GUARDED, userId: idOf("guarded")}).deleteAll()
        return {refused: [alone, whole].map(change => grant(STAFF, change)), taken: grant(GUARDED, alone)}
    },
    then({refused, taken}) {
        refused.every(({preview}) => preview.allowed === false && preview.changeList[0].reason.includes("3 member(s) whose accounts are not from outside"))
        refused.every(({applied}) => applied.error.includes("End their memberships first"))
        taken.preview.allowed == true
        taken.applied.applied == true
    }
})
