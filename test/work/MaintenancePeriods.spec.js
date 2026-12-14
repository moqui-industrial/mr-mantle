// The parent locks also protect the first interval when no child row exists yet.
const parent = "SPEC_MNT_POLICY_PARENT"
const schedule = "SPEC_MNT_POLICY_PLAN"
const task = "SPEC_MNT_POLICY_TASK"
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#mantle.party.Party", {partyId: parent, partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.work.effort.WorkEffort", {workEffortId: task, workEffortTypeEnumId: "WetTask"})
        call("create#mantle.work.maintenance.MaintenanceSchedule", {
            maintenanceScheduleId: schedule, statusId: "MschDraft", organizationPartyId: parent
        })
    }
})

feature("exclusive work policies serialize concurrent starts, including on a new scope", {
    when() {
        const results = []
        for (const [entity, fields] of [
            ["effort.WorkEffortStepPolicy", {workEffortId: task}],
            ["maintenance.MaintenanceScheduleTerm", {maintenanceScheduleId: schedule}],
            ["maintenance.MaintenancePolicy", {organizationPartyId: parent}],
            ["maintenance.MaintenanceTeamDefaults", {teamPartyId: parent, organizationPartyId: parent}]
        ]) {
            results.push(parallel(2, (i, p) => {
                ec.artifactExecution.disableAuthz()
                try {
                    call("create#mantle.work." + p.entity, {...p.fields, fromDate: 1000 + i})
                    return "written"
                } catch (error) {
                    ec.message.clearErrors()
                    return String(error.message)
                }
            }, {entity, fields}, {transaction: false}))
        }
        return {results}
    },
    then({results}) {
        results.every(pair => pair.includes("written"))
        results.every(pair => pair.some(message => message.includes("DATED_OVERLAP")))
    }
})
