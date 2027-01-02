// What the specs of the things a leaver owns share (EmploymentLeaverThings, LeaverHandOvers): EmploymentAccessFixtures' people, the
// stand-in for the app's owners (test/service/mantle/leavertest) over real calendars, and what an operation says of the things.
;({prefix, tag, title}) => {
    const people = ec.resource.script("component://mr-mantle/test/party/EmploymentAccessFixtures.js")({prefix, tag, title})
    const {S, since, setup, state, as, rows, one, group, person, member, hireAt, fixedTerm, toldOf} = people
    const T = "mantle.leavertest.LeaverTestServices."
    const OWNERS = "mantle@leaver-resources-service"
    const OPERATION = "mantle.party.UserLifecycleOperation"
    const waits = "What they own waits for a new owner: Calendars"

    // with state.heir, who takes over what the operator hands on
    function setupOwners() {
        setup(T + "find#LeaverResources")
        group(prefix + "_OWNERS", ["CALENDAR_OWNER_CHANGE"])
        // and to ADMIN, as whose member the spec runs the daily job
        for (const userGroupId of [prefix + "_OWNERS", "ADMIN"])
            ec.resource.script("component://mr-mantle/test/ServiceGrants.js").services(userGroupId, [T + "pause#Calendars"])
        member(prefix + "_OWNERS", state.operator.userId)
        state.heir = person("Heir", [state.orgA], tag + ".heir")
    }
    // the action with another of the stand-in's services as the app's owners
    const withOwners = (service, action) => withConf(OWNERS, T + service, action)
    const nowMs = () => ec.user.timestampMillis(ec.user.nowTimestamp)
    // a shared calendar of the person, or of an organization with the person as its only manager
    function calendar(who, calendarName, organizationPartyId = null) {
        const {calendarId} = call("create#mantle.work.calendar.Calendar", {
            calendarName,
            calendarKindEnumId: "CalkShared",
            ownerPartyId: organizationPartyId || who.partyId,
            createdDate: ec.user.nowTimestamp
        })
        // one of the person's own goes on as others use it
        call("create#mantle.work.calendar.CalendarShare", {
            calendarId,
            ...(organizationPartyId
                ? {userId: who.userId, permissionEnumId: "CalpManage"}
                : {userGroupId: prefix + "_OWNERS", permissionEnumId: "CalpView"}),
            fromDate: ec.user.nowTimestamp
        })
        return calendarId
    }
    const stepsOf = operationId =>
        rows("mantle.party.UserLifecycleOperationStep", {userLifecycleOperationId: operationId}).sort(
            (a, b) => Number(a.stepSeqId) - Number(b.stepSeqId)
        )
    // the things and pauses of an operation: "Team:Waiting,pause:Scheduled"
    const things = operationId =>
        stepsOf(operationId)
            .filter(step => ["transfer", "pause", "lookup"].includes(step.stepKind))
            .map(
                step =>
                    (step.stepKind === "transfer" ? step.resourceName : step.stepKind) + ":" + step.statusId.replace("Ulst", "")
            )
            .sort()
            .join()
    const thing = (operationId, resourceName) => stepsOf(operationId).find(step => step.resourceName === resourceName)
    const handOn = (operationId, resourceName, username = state.operator.username, to = state.heir) =>
        as(username, S + "retry#LifecycleStep", {
            operationId,
            stepSeqId: thing(operationId, resourceName).stepSeqId,
            toUserId: to.userId,
            reason: "Handed on"
        })
    const lifecycle = () => ec.resource.script("component://mr-mantle/service/mantle/party/Lifecycle.js")
    const hrText = operationId => lifecycle().resourcesWaiting(operationId)
    const termText = who => lifecycle().termResourcesWaiting(who.employmentId)
    const operationsAt = (who, organizationPartyId) =>
        rows(OPERATION, {userId: who.userId, organizationPartyId})
            .sort((a, b) => Number(a.userLifecycleOperationId) - Number(b.userLifecycleOperationId))
            .map(row => row.userLifecycleOperationId)
    const statusOf = userLifecycleOperationId => one(OPERATION, {userLifecycleOperationId}).statusId.replace("Ulop", "")
    // a person whose fixed term with A ended, or ends, at the date and who works for B all the while
    function worksOn(name, date) {
        const who = fixedTerm(name, date)
        hireAt(who, state.orgB, since)
        return who
    }
    const ownerOf = calendarId => one("mantle.work.calendar.Calendar", {calendarId}).ownerPartyId
    // the operator runs the account's own steps, which wait for one
    function endAccount(operationId) {
        for (const step of stepsOf(operationId).filter(
            step => step.providerKey === "identity" && step.statusId === "UlstWaiting"
        ))
            as(state.operator.username, S + "retry#LifecycleStep", {operationId, stepSeqId: step.stepSeqId}, true)
    }
    // how often the operator was told of the operation with the text
    const toldOften = (operationId, actionText) => toldOf(operationId).filter(told => told.startsWith(actionText)).length
    const disable = (who, effectiveDate, calendars, unansweredList = []) =>
        as(
            state.operator.username,
            S + "start#Lifecycle",
            {
                userId: who.userId,
                kind: "disable",
                reason: "Leaves",
                ...(effectiveDate ? {effectiveDate} : {}),
                unansweredList,
                participantSteps: calendars.map(([resourceId, resourceName]) => ({
                    providerKey: "spec.calendars",
                    title: "Calendars",
                    action: "transfer",
                    actionService: "mantle.work.CalendarServices.transfer#CalendarOwner",
                    resourceParameter: "calendarId",
                    resourceId,
                    resourceName
                }))
            },
            true
        )
    return {
        ...people,
        T,
        OPERATION,
        waits,
        setupOwners,
        withOwners,
        nowMs,
        calendar,
        stepsOf,
        things,
        thing,
        handOn,
        hrText,
        termText,
        operationsAt,
        statusOf,
        worksOn,
        ownerOf,
        endAccount,
        toldOften,
        disable
    }
}
