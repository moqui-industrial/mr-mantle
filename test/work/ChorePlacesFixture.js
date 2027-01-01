// A household with chores, and who does what in it, for ChoreGuests.spec and ChorePlaces.spec: made for one spec by its prefix, its user of the grant and the spec's own
// functions. organizations() makes the Jones Household (_HOME), Bob Jones Consulting (_WORKS) and the Lake Household (_LAKE) with their bundles; each spec adds the people
// that it needs. CC0.
function places({prefix, artifact, call, login, logout, signedInAgo}) {
    const [HOME, WORKS, LAKE] = ["_HOME", "_WORKS", "_LAKE"].map(name => prefix + name)
    const base = ec.resource
        .script("component://mr-mantle/test/party/HouseholdFixture.js")
        .fixture({prefix, artifact, call, login})
    const {id, system, make, organization, grant, as} = base
    const Household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
    const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
    const times = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
    const C = "mantle.work.ChoreServices."
    const S = "mantle.party.HouseholdServices."
    const MEMBER = "mantle.party.HouseholdMember"
    const AT_WORK = "at work"
    const rows = (entity, conditions, orderBy = null) =>
        Array.from(ec.entity.find(entity).condition(conditions).orderBy(orderBy).useCache(false).disableAuthz().list())
    const open = list => list.filter(row => row.thruDate == null)
    const nameOf = partyId => (partyId ? partyId.substring(prefix.length + 1) : null)
    const codeOf = error => String(error || "").replace(/^[^]*?\b([A-Z]+_[A-Z_]+): [^]*$/, "$1")
    // A service as a person in the household, just signed in: its answer, or {error: the code of its refusal}
    const by = (name, service, parameters = {}, home = HOME) =>
        as(name, home === AT_WORK ? undefined : home, () => {
            signedInAgo(0)
            try {
                const out = call(service, parameters) || {}
                return ec.message.hasError() ? {error: codeOf(ec.message.getErrorsString().trim())} : out
            } catch (error) {
                return {error: codeOf(error.message)}
            } finally {
                ec.message.clearErrors()
            }
        })
    const said = ({error}) => error || "yes"
    function add(choreName, more = {}, name = "BOB") {
        const {error, choreId} = by(name, C + "store#Chore", {choreName, ...more})
        if (error) throw new Error(choreName + ": " + error)
        return choreId
    }
    const chore = choreId => rows(chores.CHORE, {choreId})[0]
    const revised = (name, service, choreId, more = {}) =>
        said(by(name, C + service, {choreId, expectedRevision: String(chore(choreId).revision), ...more}))
    const people = names => ({participantList: names.map(name => ({partyId: id(name)}))})
    const on = choreId =>
        open(rows(chores.PARTICIPANT, {choreId}, "sequenceNum"))
            .map(row => nameOf(row.partyId))
            .join()
    const who = workEffortId => chores.assigneesOf(workEffortId).map(nameOf).sort().join("+") || "nobody"
    const time = workEffortId => rows(chores.OCCURRENCE, {workEffortId})[0]
    // Who has the open time of a chore, and whose turn it is
    const now = choreId => {
        const workEffortId = times.openOf(choreId)
        return workEffortId ? who(workEffortId) + " of " + nameOf(time(workEffortId).turnPartyId) : ""
    }
    const act = (name, verb, workEffortId, more = {}) => said(by(name, C + verb + "#ChoreOccurrence", {workEffortId, ...more}))
    const place = name => open(rows(MEMBER, {organizationPartyId: HOME, partyId: id(name)}))[0]
    // Whether Chores is on for somebody, and whether they may do chores
    function has(name) {
        const member = place(name)
        const app =
            member &&
            open(rows("mantle.party.HouseholdMemberApp", {householdMemberId: member.householdMemberId, appKey: "Chores"}))
        const held = {organizationPartyId: HOME, userId: id(name), userPermissionId: "CHORE_DO"}
        return [app?.length ? "on" : "off", open(rows("mantle.party.OrganizationPermission", held)).length ? "does" : ""]
            .join(" ")
            .trim()
    }
    const turn = (name, isOn) =>
        said(
            by("BOB", S + "store#MemberApps", {
                organizationPartyId: HOME,
                householdMemberId: place(name).householdMemberId,
                appList: [{appKey: "Chores", on: isOn}]
            })
        )
    const joins = (name, kind, bundle, organizationPartyId = HOME) =>
        Household().join({
            organizationPartyId,
            partyId: id(name),
            memberKindEnumId: "Hmk" + kind,
            householdBundleId: prefix + "_" + bundle
        })
    const daily = {scheduleEnumId: "ChsDays", rrule: "FREQ=DAILY"}
    const one = name => ({partyIdList: [id(name)]})
    const turns = (...names) => ({assignmentEnumId: "ChaTurns", partyIdList: names.map(id)})
    const anyone = {assignmentEnumId: "ChaAnyone"}
    // As the chores' own services write, in a transaction
    const written = body => system(() => ec.transaction.runRequireNew(null, null, () => chores.own(body)))
    function job(name = C + "run#ChoreAdvance") {
        logout()
        try {
            ec.service.sync().name(name).call()
        } finally {
            login("john.doe")
        }
    }
    function organizations() {
        organization(HOME, "Jones Household", true)
        organization(WORKS, "Bob Jones Consulting", false)
        organization(LAKE, "Lake Household", true)
        for (const organizationPartyId of [HOME, LAKE]) make("mantle.party.HouseholdProfile", {organizationPartyId})
        make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Chore places users"})
        grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG"])
        const bundle = (name, kind, permissions, appKeys) => {
            const householdBundleId = prefix + "_" + name
            make("mantle.party.HouseholdBundle", {householdBundleId, memberKindEnumId: "Hmk" + kind, description: name})
            for (const userPermissionId of permissions)
                make("mantle.party.HouseholdBundlePermission", {
                    householdBundleId,
                    userPermissionId,
                    appKey: userPermissionId.startsWith("CHORE_") ? "Chores" : null
                })
            for (const word of appKeys)
                make("mantle.party.HouseholdBundleApp", {
                    householdBundleId,
                    appKey: word.replace("?", ""),
                    isOptional: word.startsWith("?") ? "Y" : "N"
                })
        }
        const home = names => names.map(name => "HOUSEHOLD_" + name)
        const [SEE, DO, EDIT] = ["CHORE_VIEW", "CHORE_DO", "CHORE_EDIT"]
        bundle(
            "ORGANIZER",
            "Member",
            [...home(["VIEW", "MEMBER_MANAGE", "ACCESS_MANAGE", "GUEST_INVITE"]), SEE, DO, EDIT],
            ["Chores"]
        )
        bundle("MEMBER", "Member", [...home(["VIEW", "GUEST_INVITE"]), SEE, DO], ["Chores"])
        bundle("PLAIN", "Member", [...home(["VIEW", "GUEST_INVITE"]), SEE, DO], ["?Chores"])
        bundle("CHILD", "Child", [...home(["VIEW"]), SEE, DO], ["Chores"])
        bundle("GUEST", "Guest", [DO], ["?Chores"])
    }
    return {
        ...base,
        HOME,
        WORKS,
        LAKE,
        organizations,
        Household,
        chores,
        times,
        C,
        S,
        MEMBER,
        AT_WORK,
        rows,
        open,
        nameOf,
        by,
        said,
        add,
        chore,
        revised,
        people,
        on,
        who,
        time,
        now,
        act,
        place,
        has,
        turn,
        joins,
        daily,
        one,
        turns,
        anyone,
        written,
        job
    }
}
;({places})
