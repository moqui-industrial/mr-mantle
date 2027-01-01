// A household whose people do its chores, for ChoreActs.spec, ChoreHands.spec and ChoreMoments.spec: made for one spec by its prefix, its user of the grant and the spec's own
// functions. people() makes them: Bob arranges the chores of Jones Household and works at Bob Jones Consulting, Carol and Sam (a child) do them, Lee sees them alone, Dan is a
// guest, Gran has no account, Leo has left, and Finn is of another household. It is Wednesday, January 6, 2049, noon in Chicago (NOON), unless a feature says another moment: a
// year far off, as the task of a time is made by the clock of the server, and nothing is pressed before that. CC0.
function acts({prefix, artifact, call, login, logout}) {
    const [HOME, OTHER, BUSINESS] = [prefix + "_HOME", prefix + "_HOME2", prefix + "_BUS"]
    // A request of no household, as at work
    const AT_WORK = "at work"
    const base = ec.resource
        .script("component://mr-mantle/test/party/HouseholdFixture.js")
        .fixture({prefix, artifact, call, login})
    const {id, system, make, organization, person, member, allow, as, grant} = base
    const chores = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreAccess.js")
    const times = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreTimes.js")
    const C = "mantle.work.ChoreServices.",
        T = "mantle.work.TaskServices."
    const WORK = "mantle.work.effort.WorkEffort"
    const HELP = "mantle.work.effort.WorkHelpRequest"
    const REMINDER = WORK + "Reminder"
    const MEMBER_APP = "mantle.party.HouseholdMemberApp"
    const memberId = name => id(name) + "_" + HOME
    // What one is told whose page is older than what somebody did
    const OLD = "This changed meanwhile. Look at it again"
    const CHICAGO = "America/Chicago"
    const [HOUR, DAY] = [3600000, 86400000]
    const NOON = Date.UTC(2049, 0, 6, 18)
    const rows = (entity, conditions, orderBy = null) =>
        Array.from(ec.entity.find(entity).condition(conditions).orderBy(orderBy).useCache(false).disableAuthz().list())
    const nameOf = partyId => (partyId ? partyId.substring(prefix.length + 1) : null)
    const chore = choreId => rows(chores.CHORE, {choreId})[0]
    const task = workEffortId => rows(WORK, {workEffortId})[0]
    const time = workEffortId => rows(chores.OCCURRENCE, {workEffortId})[0]
    const at = millis => ec.user.setEffectiveTime(millis)
    const wall = value => (value ? ec.l10n.format(value, "MM-dd HH:mm", null, CHICAGO) : null)
    const codeOf = error => String(error || "").replace(/^(?:Error: )*([A-Z_]+): [^]*$/, "$1")

    // The action as a person in a household, signed in once for all that is done in it
    let current = null
    function session(name, action, household = HOME) {
        current = name + "|" + household
        try {
            return as(name, household === AT_WORK ? undefined : household, action)
        } finally {
            current = null
        }
    }
    function doing(name, service, parameters, household = HOME) {
        const run = () => {
            try {
                const out = ec.service.sync().name(service).parameters(parameters).call() || {}
                return ec.message.hasError() ? {error: codeOf(ec.message.getErrorsString().trim())} : out
            } catch (error) {
                return {error: codeOf(error.message)}
            } finally {
                ec.message.clearErrors()
            }
        }
        return current === name + "|" + household ? run() : as(name, household === AT_WORK ? undefined : household, run)
    }
    const act = (name, verb, workEffortId, more = {}, household = HOME) =>
        doing(name, C + verb + "#ChoreOccurrence", {workEffortId, ...more}, household)
    // What became of an act: true, the words for one that changed nothing, or the code of its refusal
    const did = ({error, isChanged, message}) => error || isChanged || message
    const doneBy = (...given) => did(act(...given))
    function add(choreName, more = {}, name = "BOB") {
        const {error, choreId} = doing(name, C + "store#Chore", {choreName, ...more})
        if (error) throw new Error(error)
        return choreId
    }
    const openOf = choreId =>
        rows(chores.OCCURRENCE + "Detail", {choreId, outcomeEnumId: null})
            .filter(row => !chores.CLOSED.includes(row.statusId))
            .map(row => row.workEffortId)
            .join()
    // The open times of new chores, [name, more], added by one person at once
    const opened = (list, name = "BOB") =>
        session(name, () => list.map(([choreName, more]) => openOf(add(choreName, more, name))))
    const who = workEffortId => chores.assigneesOf(workEffortId).map(nameOf).sort().join("+") || "anyone"
    const now = choreId => {
        const workEffortId = openOf(choreId)
        return workEffortId ? [wall(task(workEffortId).estimatedCompletionDate), who(workEffortId)].join(" ") : ""
    }
    const how = workEffortId => {
        const {outcomeEnumId, doneByPartyId, closedByPartyId, doneDate} = time(workEffortId)
        return [task(workEffortId).statusId, outcomeEnumId, nameOf(doneByPartyId), nameOf(closedByPartyId), wall(doneDate)]
    }
    const daily = {scheduleEnumId: "ChsDays", rrule: "FREQ=DAILY"}
    const anyone = {assignmentEnumId: "ChaAnyone"}
    const one = name => ({partyIdList: [id(name)]})
    const turns = (...names) => ({assignmentEnumId: "ChaTurns", partyIdList: names.map(id)})
    const ask = (name, workEffortId, helpKindEnumId, asked, more = {}) =>
        doing(name, C + "ask#ChoreQuestion", {workEffortId, helpKindEnumId, askedPartyId: asked ? id(asked) : null, ...more})
    const answer = (name, workHelpRequestId, isAgreed = true, more = {}, household = HOME) =>
        doing(name, C + "answer#ChoreQuestion", {workHelpRequestId, isAgreed, ...more}, household)
    const isOver = workHelpRequestId => !!rows(HELP, {workHelpRequestId})[0].thruDate
    function job() {
        logout()
        try {
            ec.service
                .sync()
                .name(C + "run#ChoreAdvance")
                .call()
        } finally {
            login("john.doe")
        }
    }
    function people() {
        at(NOON)
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER, "Smith Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            for (const partyId of [HOME, OTHER]) {
                make("mantle.party.PartySetting", {partyId, partySettingTypeId: "OrganizationTimeZone", settingValue: CHICAGO})
                make("mantle.party.HouseholdProfile", {organizationPartyId: partyId})
            }
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Chore users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            person("BOB", BUSINESS, [BUSINESS, HOME])
            for (const name of ["CAROL", "SAM", "LEE"]) person(name, HOME, [HOME])
            person("DAN", "_NA_", [])
            person("LEO", "_NA_", [])
            person("FINN", OTHER, [OTHER])
            make("mantle.party.Party", {partyId: id("GRAN"), partyTypeEnumId: "PtyPerson", ownerPartyId: HOME})
            make("mantle.party.Person", {partyId: id("GRAN"), firstName: "Gran", lastName: "Jones"})
            for (const name of ["BOB", "CAROL", "LEE", "GRAN"]) member(name, HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            member("FINN", OTHER, "HmkMember")
            for (const [name, permissions] of [
                ["BOB", ["CHORE_VIEW", "CHORE_DO", "CHORE_EDIT"]],
                ["CAROL", ["CHORE_VIEW", "CHORE_DO"]],
                ["SAM", ["CHORE_VIEW", "CHORE_DO"]],
                ["LEE", ["CHORE_VIEW"]],
                ["DAN", ["CHORE_DO"]]
            ])
                for (const permission of permissions) allow(name, HOME, permission)
            allow("FINN", OTHER, "CHORE_EDIT")
            for (const name of ["BOB", "CAROL", "SAM", "LEE", "DAN"])
                make(MEMBER_APP, {householdMemberId: memberId(name), appKey: "Chores", fromDate: 0})
            make("moqui.security.UserGroupMember", {userGroupId: prefix + "_USERS", userId: ec.user.userId, fromDate: 0})
        })
    }
    return {
        ...base,
        people,
        HOME,
        OTHER,
        AT_WORK,
        chores,
        times,
        C,
        WORK,
        HELP,
        REMINDER,
        MEMBER_APP,
        memberId,
        OLD,
        CHICAGO,
        HOUR,
        DAY,
        NOON,
        rows,
        nameOf,
        chore,
        task,
        time,
        at,
        wall,
        session,
        doing,
        act,
        did,
        doneBy,
        add,
        openOf,
        opened,
        who,
        now,
        how,
        daily,
        anyone,
        one,
        turns,
        ask,
        answer,
        isOver,
        job,
        T
    }
}
;({acts})
