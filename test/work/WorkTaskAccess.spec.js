// Who may change a task or a project, and see a project's money, through Mantle (mr-marble plan/MR-Upgrade.md §6.1 and §6.14):
// get#TaskAccess, get#ProjectAccess, check#Money, check#RateAccess and create#ProjectInvoice moved here from IronStone; the
// generic task writes (set#TaskStatus, update#Task, add#TaskDependency, the labels, the repeat rule, replace#WorkEffortParty) ask them of a user with
// authorization on (WorkAccess.js); PROJECT_VIEW_ALL shows every project of the user's organizations, PROJECT_MANAGE manages the
// projects the user sees; another person's timer is read and stopped by a timesheet approver of their organization
// (get#TimerAccess). New spec, no Groovy original.
const effectiveTime = Date.now()
const dayMillis = 86400000
const users = {}
const parties = {}
const made = {}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    }
})

function errorOf(name, params) {
    try {
        call(name, params)
    } catch (e) {
        ec.message.clearErrors()
        return String(e.message)
    }
    return null
}
const we = id => ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", id).one()
// signed in without the password, whose check is slow by design and not what is tested here
function signIn(username) {
    if (!ec.user.internalLoginUser(username)) throw new Error(username + " not signed in: " + ec.message.getErrorsString())
}
// as the user, authorization on, with Mantle's work services granted as an app would grant them
function as(username, run) {
    signIn(username)
    ec.artifactExecution.enableAuthz()
    try {
        return run()
    } finally {
        ec.artifactExecution.disableAuthz()
        signIn("john.doe")
    }
}
function errorOfAs(username, name, params) {
    return as(username, () => errorOf(name, params))
}

feature("two organizations, a Work group project with a member, and a group holding the project and money permissions", {
    when() {
        const past = effectiveTime - dayMillis
        for (const [orgId, name] of [
            ["WTA_ORG", "Task Access Works"],
            ["WTA_ORG2", "Task Access Other"]
        ]) {
            call("create#mantle.party.Party", {partyId: orgId, partyTypeEnumId: "PtyOrganization", ownerPartyId: "_NA_"})
            call("create#mantle.party.Organization", {partyId: orgId, organizationName: name})
            call("create#mantle.party.PartyRole", {partyId: orgId, roleTypeId: "OrgInternal"})
        }
        // Mia on the project; Nate, Pat and Quinn employees not on it, Nate and Quinn holding the permissions; Olga of the other
        // organization, holding them too
        for (const [first, orgId] of [
            ["Mia", "WTA_ORG"],
            ["Nate", "WTA_ORG"],
            ["Pat", "WTA_ORG"],
            ["Quinn", "WTA_ORG"],
            ["Olga", "WTA_ORG2"]
        ]) {
            const username = `wta.${first.toLowerCase()}`
            const partyId = call("mantle.party.PartyServices.create#Person", {firstName: first, lastName: "Access"}).partyId
            users[first] = call("mantle.party.PartyServices.create#PartyUserAccount", {
                partyId,
                emailAddress: `${username}@example.com`,
                username,
                newPassword: "Lantern-quartz-41!",
                newPasswordVerify: "Lantern-quartz-41!"
            }).userId
            parties[first] = partyId
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtEmployee",
                fromPartyId: partyId,
                fromRoleTypeId: "Employee",
                toPartyId: orgId,
                toRoleTypeId: "OrgInternal",
                fromDate: past
            })
        }
        call("mantle.work.ProjectServices.create#Project", {
            workEffortId: "WTAWG",
            workEffortName: "Task access project",
            visibilityEnumId: "WevWorkGroup",
            ownerPartyId: "WTA_ORG",
            statusId: "WeInProgress",
            assignToPartyId: parties.Mia,
            assignRoleTypeId: "Worker"
        })
        for (const [workEffortId, workEffortName] of [
            ["WTAWG-1", "First task"],
            ["WTAWG-2", "Second task"]
        ])
            call("mantle.work.TaskServices.create#Task", {
                rootWorkEffortId: "WTAWG",
                workEffortId,
                workEffortName,
                statusId: "WeInPlanning"
            })
        // the group: the project and money permissions, and Mantle's work services as an app grants them
        call("create#moqui.security.UserGroup", {userGroupId: "WTA_MANAGERS", description: "Spec project managers"})
        for (const userPermissionId of ["PROJECT_VIEW_ALL", "PROJECT_MANAGE", "TIMESHEET_APPROVE", "TIME_ENTRY_RATE"])
            call("create#moqui.security.UserGroupPermission", {userGroupId: "WTA_MANAGERS", userPermissionId, fromDate: 0})
        call("create#moqui.security.UserGroup", {userGroupId: "WTA_CALLERS", description: "Spec work service callers"})
        for (const first of ["Nate", "Quinn", "Olga"])
            call("create#moqui.security.UserGroupMember", {userGroupId: "WTA_MANAGERS", userId: users[first], fromDate: 0})
        for (const first of ["Mia", "Nate", "Pat", "Quinn", "Olga"])
            call("create#moqui.security.UserGroupMember", {userGroupId: "WTA_CALLERS", userId: users[first], fromDate: 0})
        call("create#moqui.security.ArtifactGroup", {artifactGroupId: "WTA_SERVICES", description: "Spec work services"})
        call("create#moqui.security.ArtifactGroupMember", {
            artifactGroupId: "WTA_SERVICES",
            artifactName: "mantle\\.work\\..*",
            artifactTypeEnumId: "AT_SERVICE",
            nameIsPattern: "Y",
            inheritAuthz: "Y"
        })
        call("create#moqui.security.ArtifactAuthz", {
            artifactAuthzId: "WTA_AUTHZ",
            userGroupId: "WTA_CALLERS",
            artifactGroupId: "WTA_SERVICES",
            authzTypeEnumId: "AUTHZT_ALWAYS",
            authzActionEnumId: "AUTHZA_ALL"
        })
        return {project: we("WTAWG")}
    },
    then({project}) {
        project.visibilityEnumId == "WevWorkGroup"
    }
})

feature(
    "PROJECT_VIEW_ALL shows a Work group project to its holder in the project's organization, not to one without it nor to another organization's",
    {
        when() {
            const sees = first =>
                as(`wta.${first.toLowerCase()}`, () => {
                    const info = call("mantle.work.ProjectServices.get#VisibleProjectInfo", {})
                    return {all: info.allProjects, visible: Array.from(info.visibleProjectIds || []).includes("WTAWG")}
                })
            return {mia: sees("Mia"), nate: sees("Nate"), pat: sees("Pat"), olga: sees("Olga")}
        },
        then({mia, nate, pat, olga}) {
            mia.visible == true
            nate.visible == true
            nate.all == false
            pat.visible == false
            olga.visible == false
        }
    }
)

feature(
    "a task's status: its project's member and a holder of PROJECT_MANAGE who sees it change it, one not on the project is refused",
    {
        when() {
            const access = first =>
                as(`wta.${first.toLowerCase()}`, () =>
                    call("mantle.work.TaskServices.get#TaskAccess", {workEffortId: "WTAWG-1", need: "check", app: "projects"})
                )
            const pat = errorOfAs("wta.pat", "mantle.work.TaskServices.set#TaskStatus", {
                workEffortId: "WTAWG-1",
                statusId: "WeInProgress"
            })
            const patUpdate = errorOfAs("wta.pat", "mantle.work.TaskServices.update#Task", {workEffortId: "WTAWG-1", priority: 2})
            const olga = errorOfAs("wta.olga", "mantle.work.TaskServices.set#TaskStatus", {
                workEffortId: "WTAWG-1",
                statusId: "WeInProgress"
            })
            const afterRefused = we("WTAWG-1").statusId
            const mia = errorOfAs("wta.mia", "mantle.work.TaskServices.set#TaskStatus", {
                workEffortId: "WTAWG-1",
                statusId: "WeInProgress"
            })
            const nate = errorOfAs("wta.nate", "mantle.work.TaskServices.set#TaskStatus", {
                workEffortId: "WTAWG-2",
                statusId: "WeInProgress"
            })
            return {
                miaAccess: access("Mia"),
                nateAccess: access("Nate"),
                patAccess: access("Pat"),
                pat,
                patUpdate,
                olga,
                afterRefused,
                mia,
                nate,
                first: we("WTAWG-1"),
                second: we("WTAWG-2")
            }
        },
        then({miaAccess, nateAccess, patAccess, pat, patUpdate, olga, afterRefused, mia, nate, first, second}) {
            miaAccess.canUpdate == true
            miaAccess.isMember == true
            miaAccess.canManage == false
            nateAccess.canUpdate == true
            nateAccess.canManage == true
            patAccess.canUpdate == false
            // seen as a record (get#RecordLinkInfo, no entity filter in a spec), not changed
            pat.includes("You may not change task WTAWG-1")
            patUpdate.includes("You may not change task WTAWG-1")
            olga.includes("You may not change task WTAWG-1")
            afterRefused == "WeInPlanning"
            mia == null
            nate == null
            first.statusId == "WeInProgress"
            second.statusId == "WeInProgress"
        }
    }
)

feature("a project's parties are changed by its managers; a task's dependencies by one who may change the task", {
    when() {
        const mia = errorOfAs("wta.mia", "mantle.work.WorkEffortServices.replace#WorkEffortParty", {
            workEffortId: "WTAWG",
            roleTypeId: "ProjectManager",
            newPartyId: parties.Mia
        })
        const nate = errorOfAs("wta.nate", "mantle.work.WorkEffortServices.replace#WorkEffortParty", {
            workEffortId: "WTAWG",
            roleTypeId: "ProjectManager",
            newPartyId: parties.Nate
        })
        const pat = errorOfAs("wta.pat", "mantle.work.TaskServices.add#TaskDependency", {
            workEffortId: "WTAWG-2",
            toWorkEffortId: "WTAWG-1"
        })
        const miaDepends = errorOfAs("wta.mia", "mantle.work.TaskServices.add#TaskDependency", {
            workEffortId: "WTAWG-2",
            toWorkEffortId: "WTAWG-1"
        })
        const managers = Array.from(
            ec.entity
                .find("mantle.work.effort.WorkEffortParty")
                .condition("workEffortId", "WTAWG")
                .condition("roleTypeId", "ProjectManager")
                .conditionDate("fromDate", "thruDate", null)
                .list()
        ).map(row => row.partyId)
        const dependencies = ec.entity
            .find("mantle.work.effort.WorkEffortAssoc")
            .condition("workEffortId", "WTAWG-2")
            .condition("workEffortAssocTypeEnumId", "WeatDependsOn")
            .count()
        return {mia, nate, pat, miaDepends, managers, dependencies}
    },
    then({mia, nate, pat, miaDepends, managers, dependencies}) {
        mia.includes("Only the managers of WTAWG change that")
        nate == null
        managers == [parties.Nate]
        pat.includes("You may not change task WTAWG-2")
        miaDepends == null
        dependencies == 1
    }
})

feature("a task's labels and repeat rule by one who may change the task (add#, remove#TaskLabel, set#TaskRecurrence)", {
    when() {
        const label = call("mantle.work.TaskServices.create#Label", {description: "WTA urgent"}).workEffortCategoryId
        call("update#mantle.work.effort.WorkEffort", {
            workEffortId: "WTAWG-2",
            estimatedCompletionDate: new Date(effectiveTime + 7 * dayMillis)
        })
        const applied = () =>
            ec.entity
                .find("mantle.work.effort.WorkEffortCategoryAppl")
                .condition({workEffortId: "WTAWG-2", workEffortCategoryId: label})
                .count()
        const T = "mantle.work.TaskServices."
        const patLabel = errorOfAs("wta.pat", T + "add#TaskLabel", {workEffortId: "WTAWG-2", workEffortCategoryId: label})
        const miaLabel = errorOfAs("wta.mia", T + "add#TaskLabel", {workEffortId: "WTAWG-2", workEffortCategoryId: label})
        const labelled = applied()
        const patRemove = errorOfAs("wta.pat", T + "remove#TaskLabel", {workEffortId: "WTAWG-2", workEffortCategoryId: label})
        const patRepeat = errorOfAs("wta.pat", T + "set#TaskRecurrence", {workEffortId: "WTAWG-2", rrule: "FREQ=WEEKLY"})
        const miaRepeat = errorOfAs("wta.mia", T + "set#TaskRecurrence", {workEffortId: "WTAWG-2", rrule: "FREQ=WEEKLY"})
        const rule = ec.entity.find("mantle.work.effort.WorkEffortRecurrence").condition("workEffortId", "WTAWG-2").one()
        return {patLabel, miaLabel, labelled, patRemove, after: applied(), patRepeat, miaRepeat, rule}
    },
    then({patLabel, miaLabel, labelled, patRemove, after, patRepeat, miaRepeat, rule}) {
        patLabel.includes("You may not change task WTAWG-2")
        miaLabel == null
        labelled == 1
        patRemove.includes("You may not change task WTAWG-2")
        after == 1
        patRepeat.includes("You may not change task WTAWG-2")
        miaRepeat == null
        rule.rrule == "FREQ=WEEKLY"
    }
})

feature(
    "another person's timer: a timesheet approver of their organization stops it; a colleague without it and another organization's approver are refused",
    {
        when() {
            const timeEntryId = as(
                "wta.mia",
                () => call("mantle.work.TimesheetServices.start#Timer", {workEffortId: "WTAWG-1"}).timeEntryId
            )
            const canAct = first =>
                as(
                    `wta.${first.toLowerCase()}`,
                    () => call("mantle.work.TimesheetServices.get#TimerAccess", {partyId: parties.Mia}).canAct
                )
            const read = first =>
                as(
                    `wta.${first.toLowerCase()}`,
                    () => call("mantle.work.TimesheetServices.get#Timer", {partyId: parties.Mia}).timer
                )
            const pat = errorOfAs("wta.pat", "mantle.work.TimesheetServices.stop#Timer", {timeEntryId})
            const olga = errorOfAs("wta.olga", "mantle.work.TimesheetServices.stop#Timer", {timeEntryId})
            const patRead = read("Pat"),
                nateRead = read("Nate")
            // Quinn holds TIMESHEET_APPROVE, approves no week of Mia's: only under the policy any (SEC-BOS-97)
            const quinnProject = canAct("Quinn")
            call("mantle.work.ProjectPolicyServices.store#ProjectSetting", {
                organizationPartyId: "WTA_ORG",
                settingTypeId: "ProjTimesheetPolicy",
                setting: {ap: "any"}
            })
            const quinnAny = canAct("Quinn")
            const nate = errorOfAs("wta.nate", "mantle.work.TimesheetServices.stop#Timer", {timeEntryId})
            const entry = ec.entity.find("mantle.work.time.TimeEntry").condition("timeEntryId", timeEntryId).one()
            return {
                timeEntryId,
                quinnProject,
                quinnAny,
                nateCan: canAct("Nate"),
                patCan: canAct("Pat"),
                olgaCan: canAct("Olga"),
                pat,
                olga,
                patRead,
                nateRead,
                nate,
                entry
            }
        },
        then({timeEntryId, quinnProject, quinnAny, nateCan, patCan, olgaCan, pat, olga, patRead, nateRead, nate, entry}) {
            timeEntryId != null
            quinnProject == false
            quinnAny == true
            nateCan == true
            patCan == false
            olgaCan == false
            pat.includes("That timer is not yours")
            olga.includes("That timer is not yours")
            patRead == null
            nateRead.timeEntryId == timeEntryId
            nate == null
            // stopped within a minute of its start: discarded
            entry == null
        }
    }
)

feature(
    "a project's money: check#Money and check#RateAccess for a holder of TIME_ENTRY_RATE; create#ProjectInvoice refused to one without it",
    {
        when() {
            const money = first =>
                as(
                    `wta.${first.toLowerCase()}`,
                    () => call("mantle.work.ProjectBillingServices.check#Money", {need: "none"}).managesMoney
                )
            const rates = as("wta.nate", () => call("mantle.work.ProjectBillingServices.check#RateAccess", {need: "none"}))
            const patRates = errorOfAs("wta.pat", "mantle.work.ProjectBillingServices.check#RateAccess", {})
            const patInvoice = errorOfAs("wta.mia", "mantle.work.ProjectBillingServices.create#ProjectInvoice", {
                workEffortId: "WTAWG"
            })
            const nateInvoice = errorOfAs("wta.nate", "mantle.work.ProjectBillingServices.create#ProjectInvoice", {
                workEffortId: "WTAWG"
            })
            return {nate: money("Nate"), pat: money("Pat"), rates, patRates, patInvoice, nateInvoice}
        },
        then({nate, pat, rates, patRates, patInvoice, nateInvoice}) {
            nate == true
            pat == false
            rates.client == true
            rates.worker == true
            patRates.includes("Rates are for those who manage money or payroll")
            patInvoice.includes("Only those who manage money see billing")
            // past the money and project checks: nothing to bill
            nateInvoice.includes("The project has no billable time to invoice")
        }
    }
)

feature(
    "a task of no project: ADMIN and a holder of PROJECT_MANAGE of its organization change it; one of another organization and one without it are refused",
    {
        when() {
            call("create#mantle.work.effort.WorkEffort", {
                workEffortId: "WTA-LOOSE",
                workEffortTypeEnumId: "WetTask",
                workEffortName: "Loose task",
                statusId: "WeInPlanning",
                ownerPartyId: "WTA_ORG"
            })
            const pat = errorOfAs("wta.pat", "mantle.work.TaskServices.update#Task", {workEffortId: "WTA-LOOSE", priority: 2})
            const olga = errorOfAs("wta.olga", "mantle.work.TaskServices.update#Task", {workEffortId: "WTA-LOOSE", priority: 2})
            const nate = errorOfAs("wta.nate", "mantle.work.TaskServices.update#Task", {workEffortId: "WTA-LOOSE", priority: 3})
            call("create#moqui.security.UserGroupMember", {userGroupId: "WTA_CALLERS", userId: "EX_JOHN_DOE", fromDate: 0})
            login("john.doe")
            ec.artifactExecution.enableAuthz()
            let admin
            try {
                admin = errorOf("mantle.work.TaskServices.set#TaskStatus", {workEffortId: "WTA-LOOSE", statusId: "WeInProgress"})
            } finally {
                ec.artifactExecution.disableAuthz()
            }
            return {pat, olga, nate, admin, task: we("WTA-LOOSE")}
        },
        then({pat, olga, nate, admin, task}) {
            pat.includes("You may not change task WTA-LOOSE")
            olga.includes("You may not change task WTA-LOOSE")
            nate == null
            admin == null
            task.priority == 3
            task.statusId == "WeInProgress"
        }
    }
)

feature("a new task and a task's parties by either rule: the projects rule or the owner's and assignees' (Commons)", {
    when() {
        const T = "mantle.work.TaskServices.create#Task",
            A = "mantle.work.WorkEffortServices.add#WorkEffortParty"
        const made = (username, params) => as(username, () => call(T, params).workEffortId)
        const patInProject = errorOfAs("wta.pat", T, {rootWorkEffortId: "WTAWG", workEffortName: "Not my project"})
        const miaTask = made("wta.mia", {rootWorkEffortId: "WTAWG", workEffortId: "WTAWG-9", workEffortName: "Member's task"})
        const patOwn = made("wta.pat", {workEffortName: "Pat's own"})
        const patForMia = errorOfAs("wta.pat", T, {workEffortName: "For Mia", ownerPartyId: parties.Mia})
        const nateForMia = made("wta.nate", {workEffortName: "Managed for Mia", ownerPartyId: parties.Mia})
        const olgaForMia = errorOfAs("wta.olga", T, {workEffortName: "Other organization", ownerPartyId: parties.Mia})
        // a task's text is what was written, and it is handed to a colleague, not to another organization
        const U = "mantle.work.TaskServices.update#Task"
        const text = {workEffortName: "Keep cost < budget", description: "See <https://example.com/costs>"}
        const errand = made("wta.pat", text)
        const newText = {workEffortName: "Keep cost < 90% of budget", description: "See <https://example.com/budget>"}
        const written = we(errand)
        const handed = [
            errorOfAs("wta.pat", U, Object.assign({workEffortId: errand}, newText)),
            errorOfAs("wta.pat", U, {workEffortId: errand, ownerPartyId: "WTA_ORG2"}),
            errorOfAs("wta.pat", U, {workEffortId: errand, ownerPartyId: parties.Quinn})
        ]
        const errandRow = we(errand)
        // an all-users project Pat sees and is not on, and Mia a client contact on it: neither adds a task to it
        call("mantle.work.ProjectServices.create#Project", {
            workEffortId: "WTAGEN",
            workEffortName: "Task access open project",
            visibilityEnumId: "WevGeneral",
            ownerPartyId: "WTA_ORG",
            statusId: "WeInProgress"
        })
        call("create#moqui.security.UserGroup", {userGroupId: "WTA_CLIENTS", description: "Spec client contacts"})
        call("create#moqui.security.UserGroupPermission", {
            userGroupId: "WTA_CLIENTS",
            userPermissionId: "PROJECT_CLIENT",
            fromDate: 0
        })
        const clientUser = users.Quinn
        const {userGroupMemberId} = call("create#moqui.security.UserGroupMember", {userGroupId: "WTA_CLIENTS", userId: clientUser, fromDate: 0})
        call("create#mantle.work.effort.WorkEffortParty", {
            workEffortId: "WTAGEN",
            partyId: parties.Quinn,
            roleTypeId: "ClientManager",
            fromDate: 0
        })
        const nonMember = errorOfAs("wta.pat", T, {rootWorkEffortId: "WTAGEN", workEffortName: "Seen, not on it"})
        const client = errorOfAs("wta.quinn", T, {rootWorkEffortId: "WTAGEN", workEffortName: "A client's"})
        call("delete#moqui.security.UserGroupMember", {userGroupMemberId})
        // someone else's task as the parent of a personal task
        const otherParent = errorOfAs("wta.pat", T, {workEffortName: "Under Mia's", parentWorkEffortId: "WTAWG-1"})
        const simpleUnder = errorOfAs("wta.pat", "mantle.work.TaskServices.create#SimpleTask", {
            workEffortName: "Simple under Mia's",
            ownerPartyId: parties.Pat,
            parentWorkEffortId: "WTAWG-1"
        })
        // a viewer is no party of a task by watching it
        const patWatcher = errorOfAs("wta.pat", A, {workEffortId: "WTAWG-1", partyId: parties.Pat, roleTypeId: "Watcher"})
        const patAdds = errorOfAs("wta.pat", A, {workEffortId: "WTAWG-1", partyId: parties.Quinn, roleTypeId: "Assignee"})
        const patOwnAdds = errorOfAs("wta.pat", A, {workEffortId: patOwn, partyId: parties.Quinn, roleTypeId: "Assignee"})
        const miaAdds = errorOfAs("wta.mia", A, {workEffortId: "WTAWG-1", partyId: parties.Pat, roleTypeId: "Assignee"})
        // ending one asks the same of the caller
        const R = "mantle.work.WorkEffortServices.remove#WorkEffortParty"
        const assignment = () =>
            ec.entity.find("mantle.work.effort.WorkEffortParty").condition({workEffortId: "WTAWG-1", partyId: parties.Pat}).useCache(false).one()
        const key = {workEffortId: "WTAWG-1", workEffortPartyId: assignment().workEffortPartyId}
        const olgaEnds = errorOfAs("wta.olga", R, key)
        const kept = assignment().thruDate == null
        const miaEnds = errorOfAs("wta.mia", R, key)
        const ended = assignment().thruDate != null
        return {
            patInProject,
            miaTask,
            patOwn,
            patForMia,
            nateForMia,
            olgaForMia,
            text,
            written,
            newText,
            handed,
            errandRow,
            nonMember,
            client,
            otherParent,
            simpleUnder,
            patWatcher,
            patAdds,
            patOwnAdds,
            miaAdds,
            olgaEnds,
            kept,
            miaEnds,
            ended
        }
    },
    then({
        patInProject,
        miaTask,
        patOwn,
        patForMia,
        nateForMia,
        olgaForMia,
        text,
        written,
        newText,
        handed,
        errandRow,
        nonMember,
        client,
        otherParent,
        simpleUnder,
        patWatcher,
        patAdds,
        patOwnAdds,
        miaAdds,
        olgaEnds,
        kept,
        miaEnds,
        ended
    }) {
        olgaEnds.includes("PERMISSION_DENIED") && kept
        miaEnds == null && ended
        patInProject.includes("PERMISSION_DENIED")
        miaTask == "WTAWG-9"
        we(patOwn).ownerPartyId == parties.Pat
        patForMia.includes("PERMISSION_DENIED")
        we(nateForMia).ownerPartyId == parties.Mia
        olgaForMia.includes("PERMISSION_DENIED")
        handed[0] == null && handed[2] == null
        handed[1].includes("PERMISSION_DENIED: Work is given to organization WTA_ORG2 by one who works for it")
        written.workEffortName == text.workEffortName && written.description == text.description
        errandRow.workEffortName == newText.workEffortName && errandRow.description == newText.description
        errandRow.ownerPartyId == parties.Quinn
        nonMember.includes("PERMISSION_DENIED") && client.includes("PERMISSION_DENIED")
        otherParent.includes("PERMISSION_DENIED") && simpleUnder.includes("PERMISSION_DENIED")
        patWatcher.includes("PERMISSION_DENIED")
        patAdds.includes("You may not change task WTAWG-1")
        patOwnAdds == null
        miaAdds == null
    }
})

feature(
    "another person's time: clocked in or recorded by a timesheet approver of their organization; a colleague without it and another organization's approver are refused",
    {
        when() {
            const CLOCK = "mantle.work.TimeServices.create#TimeEntryClockIn",
                STORE = "mantle.work.TimeServices.store#TimeEntry"
            const past = effectiveTime - 2 * 3600000
            const forMia = {partyId: parties.Mia, workEffortId: "WTAWG-1", fromDate: past, hours: 1}
            const miaEntries = () =>
                ec.entity.find("mantle.work.time.TimeEntry").condition("partyId", parties.Mia).useCache(false).count()
            const patClock = errorOfAs("wta.pat", CLOCK, {partyId: parties.Mia, workEffortId: "WTAWG-1"})
            const olgaClock = errorOfAs("wta.olga", CLOCK, {partyId: parties.Mia, workEffortId: "WTAWG-1"})
            const patStore = errorOfAs("wta.pat", STORE, forMia)
            const olgaStore = errorOfAs("wta.olga", STORE, forMia)
            // and through Mantle's own time services a person calls (a Marble form, REST)
            const patTaskTime = errorOfAs("wta.pat", "mantle.work.TaskServices.add#TaskTime", forMia)
            const patPartyTime = errorOfAs("wta.pat", "mantle.work.TimeServices.store#WorkEffortPartyTime", forMia)
            const refusedEntries = miaEntries()
            const nateStore = as("wta.nate", () => call(STORE, forMia).timeEntryId)
            // Mia's entry is not changed by Pat, nor Pat's own moved onto Mia
            const patChange = errorOfAs("wta.pat", STORE, {timeEntryId: nateStore, hours: 2})
            const patOwn = as("wta.pat", () => call(STORE, {fromDate: past, hours: 1}).timeEntryId)
            const patMove = errorOfAs("wta.pat", STORE, {timeEntryId: patOwn, partyId: parties.Mia})
            const patDelete = errorOfAs("wta.pat", "mantle.work.TimeServices.delete#TimeEntry", {timeEntryId: nateStore})
            const nateClock = as("wta.nate", () => call(CLOCK, {partyId: parties.Mia}).timeEntryId)
            const entry = id => ec.entity.find("mantle.work.time.TimeEntry").condition("timeEntryId", id).useCache(false).one()
            made.miaClock = nateClock
            return {
                patTaskTime,
                patPartyTime,
                patClock,
                olgaClock,
                patStore,
                olgaStore,
                refusedEntries,
                patChange,
                patMove,
                patDelete,
                nateStore: entry(nateStore),
                patOwn: entry(patOwn),
                nateClock: entry(nateClock)
            }
        },
        then({
            patTaskTime,
            patPartyTime,
            patClock,
            olgaClock,
            patStore,
            olgaStore,
            refusedEntries,
            patChange,
            patMove,
            patDelete,
            nateStore,
            patOwn,
            nateClock
        }) {
            patTaskTime.includes("PERMISSION_DENIED")
            patPartyTime.includes("PERMISSION_DENIED")
            patClock.includes("PERMISSION_DENIED")
            olgaClock.includes("PERMISSION_DENIED")
            patStore.includes("PERMISSION_DENIED")
            olgaStore.includes("PERMISSION_DENIED")
            refusedEntries == 0
            patChange.includes("PERMISSION_DENIED")
            patMove.includes("PERMISSION_DENIED")
            patDelete.includes("PERMISSION_DENIED")
            nateStore.partyId == parties.Mia
            Number(String(nateStore.hours)) == 1
            patOwn.partyId == parties.Pat
            nateClock.partyId == parties.Mia
            nateClock.thruDate == null
        }
    }
)

feature("one running time entry a person: a second clock-in is refused naming the running one; the badge scan closes it first", {
    when() {
        const CLOCK = "mantle.work.TimeServices.create#TimeEntryClockIn"
        const open = () =>
            Array.from(
                ec.entity
                    .find("mantle.work.time.TimeEntry")
                    .condition("partyId", parties.Mia)
                    .condition("thruDate", "is-null", null)
                    .condition("fromDate", "is-not-null", null)
                    .useCache(false)
                    .list()
            ).map(row => row.timeEntryId)
        const mia = errorOfAs("wta.mia", CLOCK, {workEffortId: "WTAWG-2"})
        const nate = errorOfAs("wta.nate", CLOCK, {partyId: parties.Mia})
        const afterRefused = open()
        call("create#mantle.party.PartyBadge", {
            partyBadgeId: "WTA_BADGE_MIA",
            partyId: parties.Mia,
            organizationPartyId: "WTA_ORG",
            fromDate: 0
        })
        const scan = call("mantle.party.PartyServices.scan#PartyBadge", {
            scanValue: "WTA_BADGE_MIA",
            scanPurposeEnumId: "PbspClockIn"
        })
        return {mia, nate, afterRefused, scan, afterScan: open()}
    },
    then({mia, nate, afterRefused, scan, afterScan}) {
        mia.includes("TIMER_RUNNING") && mia.includes(made.miaClock)
        nate.includes("TIMER_RUNNING")
        afterRefused == [made.miaClock]
        scan.closedTimeEntryId == made.miaClock
        afterScan == [scan.timeEntryId]
    }
})

feature(
    "a task's organization is one of the user's: one in another organization assigned to oneself is refused, in one's own made",
    {
        when() {
            const T = "mantle.work.TaskServices.create#Task",
                S = "mantle.work.TaskServices.create#SimpleTask"
            // a task owned by an organization is in it (OrganizationScope.js); its assignee is the one who made it
            const patOther = errorOfAs("wta.pat", T, {
                workEffortName: "Pat's elsewhere",
                ownerPartyId: "WTA_ORG2",
                assignToPartyId: parties.Pat
            })
            const patNamed = errorOfAs("wta.pat", T, {
                workEffortName: "Pat's named elsewhere",
                ownerPartyId: "WTA_ORG2",
                organizationPartyId: "WTA_ORG2",
                assignToPartyId: parties.Pat
            })
            const patSimpleOther = errorOfAs("wta.pat", S, {
                workEffortName: "Pat's simple elsewhere",
                ownerPartyId: "WTA_ORG2",
                assignToPartyId: parties.Pat
            })
            const patOwn = as(
                "wta.pat",
                () =>
                    call(T, {workEffortName: "Pat's at home", ownerPartyId: "WTA_ORG", assignToPartyId: parties.Pat}).workEffortId
            )
            const olgaOwn = as(
                "wta.olga",
                () =>
                    call(S, {
                        workEffortName: "Olga's at home",
                        ownerPartyId: "WTA_ORG2",
                        organizationPartyId: "WTA_ORG2",
                        assignToPartyId: parties.Olga
                    }).workEffortId
            )
            const elsewhere = ec.entity
                .find("mantle.work.effort.WorkEffort")
                .condition("workEffortName", "in", ["Pat's elsewhere", "Pat's named elsewhere", "Pat's simple elsewhere"])
                .count()
            return {patOther, patNamed, patSimpleOther, patOwn: we(patOwn), olgaOwn: we(olgaOwn), elsewhere}
        },
        then({patOther, patNamed, patSimpleOther, patOwn, olgaOwn, elsewhere}) {
            patOther.includes("PERMISSION_DENIED")
            patNamed.includes("PERMISSION_DENIED")
            patSimpleOther.includes("PERMISSION_DENIED")
            elsewhere == 0
            patOwn.organizationPartyId == "WTA_ORG"
            olgaOwn.organizationPartyId == "WTA_ORG2"
        }
    }
)

feature("a paid break's child entry and a deletion with its child entries ask whose each entry is", {
    when() {
        const STORE = "mantle.work.TimeServices.store#TimeEntry"
        const past = effectiveTime - 6 * 3600000
        const entry = id => ec.entity.find("mantle.work.time.TimeEntry").condition("timeEntryId", id).useCache(false).one()
        const miaEntry = () => call(STORE, {partyId: parties.Mia, workEffortId: "WTAWG-1", fromDate: past, hours: 1}).timeEntryId
        // Mia's entry named as the child of Pat's own paid break, on a task of the project every user sees
        const target = miaEntry()
        const openTask = call("mantle.work.TaskServices.create#Task", {rootWorkEffortId: "WTAGEN", workEffortName: "Open task"}).workEffortId
        const adopt = errorOfAs("wta.pat", "mantle.work.TimeServices.store#WorkEffortPartyTime", {
            workEffortId: openTask,
            partyId: parties.Pat,
            fromDate: past,
            hours: 1,
            paidBreakHours: 1,
            childTimeEntryId: target
        })
        // Mia's entry under Pat's own, deleted with its child entries
        const patEntry = as("wta.pat", () => call(STORE, {fromDate: past, hours: 1}).timeEntryId)
        const child = miaEntry()
        call("update#mantle.work.time.TimeEntry", {timeEntryId: child, parentEntryId: patEntry})
        const cascade = errorOfAs("wta.pat", "mantle.work.TimeServices.delete#TimeEntry", {
            timeEntryId: patEntry,
            deleteChildTimeEntries: true
        })
        return {adopt, adopted: entry(target), cascade, child: entry(child), patEntry: entry(patEntry)}
    },
    then({adopt, adopted, cascade, child, patEntry}) {
        adopt.includes("PERMISSION_DENIED")
        adopted.partyId == parties.Mia
        adopted.parentEntryId == null
        cascade.includes("PERMISSION_DENIED")
        child.partyId == parties.Mia
        patEntry != null
    }
})

feature("a new task's organization is its facility's too, as OrganizationScope assigns it: another organization's is refused", {
    when() {
        const T = "mantle.work.TaskServices.create#Task",
            S = "mantle.work.TaskServices.create#SimpleTask"
        for (const [facilityId, ownerPartyId] of [
            ["WTA_ORG_FAC", "WTA_ORG"],
            ["WTA_ORG2_FAC", "WTA_ORG2"]
        ])
            call("create#mantle.facility.Facility", {
                facilityId,
                ownerPartyId,
                facilityName: facilityId,
                facilityTypeEnumId: "FcTpWarehouse"
            })
        const elsewhere = {facilityId: "WTA_ORG2_FAC", assignToPartyId: parties.Pat}
        // a task with no owner, a maintenance task and a production run take the facility's organization
        const noOwner = errorOfAs("wta.pat", S, Object.assign({workEffortName: "Unowned elsewhere"}, elsewhere))
        const maintenance = errorOfAs(
            "wta.pat",
            T,
            Object.assign({workEffortName: "Upkeep elsewhere", purposeEnumId: "WepMaintenance"}, elsewhere)
        )
        const production = errorOfAs(
            "wta.pat",
            T,
            Object.assign({workEffortName: "Run elsewhere", purposeEnumId: "WepProductionRun"}, elsewhere)
        )
        const home = as(
            "wta.pat",
            () =>
                call(S, {workEffortName: "Unowned at home", facilityId: "WTA_ORG_FAC", assignToPartyId: parties.Pat}).workEffortId
        )
        const made = ec.entity
            .find("mantle.work.effort.WorkEffort")
            .condition("workEffortName", "in", ["Unowned elsewhere", "Upkeep elsewhere", "Run elsewhere"])
            .count()
        return {noOwner, maintenance, production, home: we(home), made}
    },
    then({noOwner, maintenance, production, home, made}) {
        noOwner.includes("PERMISSION_DENIED")
        maintenance.includes("PERMISSION_DENIED")
        production.includes("PERMISSION_DENIED")
        made == 0
        home.organizationPartyId == "WTA_ORG"
    }
})

feature(
    "under the line policy a manager of the entry's project changes it, a holder of TIME_ENTRY_RATE of the person's organization its rate alone; one who is neither is refused",
    {
        when() {
            const STORE = "mantle.work.TimeServices.store#TimeEntry"
            const past = effectiveTime - 8 * 3600000
            call("mantle.work.ProjectPolicyServices.store#ProjectSetting", {
                organizationPartyId: "WTA_ORG",
                settingTypeId: "ProjTimesheetPolicy",
                setting: {ap: "line"}
            })
            // Quinn is Mia's line manager, so Nate, who manages the project, approves none of her weeks
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtManager",
                fromPartyId: parties.Quinn,
                toPartyId: parties.Mia,
                fromDate: 0
            })
            const timeEntryId = call(STORE, {partyId: parties.Mia, workEffortId: "WTAWG-1", fromDate: past, hours: 1}).timeEntryId
            const nateApproves = as(
                "wta.nate",
                () => call("mantle.work.TimesheetServices.get#TimesheetAccess", {partyId: parties.Mia}).isApprover
            )
            const nate = errorOfAs("wta.nate", STORE, {timeEntryId, hours: 2})
            const patHours = errorOfAs("wta.pat", STORE, {timeEntryId, hours: 3})
            const patRateWithout = errorOfAs("wta.pat", STORE, {timeEntryId, rateTypeEnumId: "RatpNoCharge"})
            call("create#moqui.security.UserGroup", {userGroupId: "WTA_RATES", description: "Spec rate keepers"})
            call("create#moqui.security.UserGroupPermission", {
                userGroupId: "WTA_RATES",
                userPermissionId: "TIME_ENTRY_RATE",
                fromDate: 0
            })
            const {userGroupMemberId} = call("create#moqui.security.UserGroupMember", {
                userGroupId: "WTA_RATES",
                userId: users.Pat,
                fromDate: 0
            })
            const patRate = errorOfAs("wta.pat", STORE, {timeEntryId, rateTypeEnumId: "RatpNoCharge"})
            const patRateAndHours = errorOfAs("wta.pat", STORE, {timeEntryId, rateTypeEnumId: "RatpStandard", hours: 3})
            call("delete#moqui.security.UserGroupMember", {userGroupMemberId})
            const olgaRate = errorOfAs("wta.olga", STORE, {timeEntryId, rateTypeEnumId: "RatpStandard"})
            const quinn = errorOfAs("wta.quinn", STORE, {
                timeEntryId,
                rateTypeEnumId: "RatpNoCharge",
                comments: "Seen by the line manager"
            })
            const entry = ec.entity.find("mantle.work.time.TimeEntry").condition("timeEntryId", timeEntryId).useCache(false).one()
            return {nateApproves, nate, patHours, patRateWithout, patRate, patRateAndHours, olgaRate, quinn, entry}
        },
        then({nateApproves, nate, patHours, patRateWithout, patRate, patRateAndHours, olgaRate, quinn, entry}) {
            nateApproves == false
            nate == null
            patHours.includes("PERMISSION_DENIED")
            patRateWithout.includes("PERMISSION_DENIED")
            patRate == null
            patRateAndHours.includes("PERMISSION_DENIED")
            olgaRate.includes("PERMISSION_DENIED")
            quinn == null
            Number(String(entry.hours)) == 2
            entry.rateTypeEnumId == "RatpNoCharge"
            entry.comments == "Seen by the line manager"
        }
    }
)

feature(
    "a project's manager records only the time of the project's people; a rate change carries nothing else; an edit naming no rate type keeps it",
    {
        when() {
            const STORE = "mantle.work.TimeServices.store#TimeEntry",
                CLOCK = "mantle.work.TimeServices.create#TimeEntryClockIn"
            const past = effectiveTime - 10 * 3600000
            const entry = id => ec.entity.find("mantle.work.time.TimeEntry").condition("timeEntryId", id).useCache(false).one()
            const countOf = partyId =>
                ec.entity.find("mantle.work.time.TimeEntry").condition("partyId", partyId).useCache(false).count()
            const before = {olga: countOf(parties.Olga), pat: countOf(parties.Pat)}
            // Nate manages the project: Mia is on it, Pat (his organization) and Olga (another) are not
            const nateForOlga = errorOfAs("wta.nate", STORE, {
                partyId: parties.Olga,
                workEffortId: "WTAWG-1",
                fromDate: past,
                hours: 8
            })
            const nateForPat = errorOfAs("wta.nate", STORE, {
                partyId: parties.Pat,
                workEffortId: "WTAWG-1",
                fromDate: past,
                hours: 8
            })
            const nateClocksPat = errorOfAs("wta.nate", CLOCK, {partyId: parties.Pat, workEffortId: "WTAWG-1"})
            const nateForMia = as(
                "wta.nate",
                () =>
                    call(STORE, {
                        partyId: parties.Mia,
                        workEffortId: "WTAWG-1",
                        fromDate: past,
                        hours: 1,
                        rateTypeEnumId: "RatpNoCharge"
                    }).timeEntryId
            )
            // a holder of TIME_ENTRY_RATE: the rate with another timesheet or the task's hours is no change of the rate alone; an
            // entry's invoice is the billing's to set, so one named here is not taken
            const patSheet = ec.entity
                .find("mantle.work.time.TimeEntry")
                .condition("partyId", parties.Pat)
                .condition("timesheetId", "is-not-null", null)
                .useCache(false)
                .list()[0].timesheetId
            const {userGroupMemberId} = call("create#moqui.security.UserGroupMember", {
                userGroupId: "WTA_RATES",
                userId: users.Pat,
                fromDate: 0
            })
            const rateAndInvoice = errorOfAs("wta.pat", STORE, {
                timeEntryId: nateForMia,
                rateTypeEnumId: "RatpNoCharge",
                invoiceId: "WTA_NO_INVOICE"
            })
            const rateAndSheet = errorOfAs("wta.pat", STORE, {
                timeEntryId: nateForMia,
                rateTypeEnumId: "RatpNoCharge",
                timesheetId: patSheet
            })
            const rateAndTask = errorOfAs("wta.pat", STORE, {
                timeEntryId: nateForMia,
                rateTypeEnumId: "RatpNoCharge",
                remainingWorkTime: 1
            })
            call("delete#moqui.security.UserGroupMember", {userGroupMemberId})
            // the manager moves it and the line manager comments: neither names the rate type, which stays no charge
            const moved = errorOfAs("wta.nate", STORE, {timeEntryId: nateForMia, workEffortId: "WTAWG-2"})
            const commented = errorOfAs("wta.quinn", STORE, {timeEntryId: nateForMia, comments: "Moved to the timer bar"})
            const after = {olga: countOf(parties.Olga), pat: countOf(parties.Pat)}
            return {
                nateForOlga,
                nateForPat,
                nateClocksPat,
                rateAndInvoice,
                rateAndSheet,
                rateAndTask,
                moved,
                commented,
                before,
                after,
                miaEntry: entry(nateForMia),
                patSheet
            }
        },
        then({
            nateForOlga,
            nateForPat,
            nateClocksPat,
            rateAndInvoice,
            rateAndSheet,
            rateAndTask,
            moved,
            commented,
            before,
            after,
            miaEntry,
            patSheet
        }) {
            nateForOlga.includes("PERMISSION_DENIED")
            nateForPat.includes("PERMISSION_DENIED")
            nateClocksPat.includes("PERMISSION_DENIED")
            after.olga == before.olga && after.pat == before.pat
            rateAndInvoice == null
            rateAndSheet.includes("PERMISSION_DENIED")
            rateAndTask.includes("PERMISSION_DENIED")
            miaEntry.invoiceId == null
            miaEntry.timesheetId != patSheet
            moved == null
            commented == null
            miaEntry.workEffortId == "WTAWG-2"
            miaEntry.rateTypeEnumId == "RatpNoCharge"
        }
    }
)

feature("time entries' rates are found again for a person or a work item, by one who manages money and keeps their rates", {
    when() {
        const ENTRIES = "mantle.work.TimeServices.resetAndGet#TimeEntryRates",
            PROJECT = "mantle.work.TimeServices.resetAndGet#ProjectTimeEntryRates"
        const mia = {partyId: parties.Mia, workEffortId: "WTAWG-1"}
        const reset = (first, name, params) => errorOfAs(`wta.${first}`, name, params)
        return {
            entries: reset("nate", ENTRIES, mia),
            project: reset("nate", PROJECT, {rootWorkEffortId: "WTAWG"}),
            unlimited: reset("nate", ENTRIES, {}),
            member: reset("mia", ENTRIES, mia),
            otherEntries: reset("olga", ENTRIES, mia),
            otherProject: reset("olga", PROJECT, {rootWorkEffortId: "WTAWG"})
        }
    },
    then({entries, project, unlimited, member, otherEntries, otherProject}) {
        entries == null
        project == null
        unlimited.includes("Choose a person or a work item")
        member.includes("manage money")
        otherEntries.includes("PERMISSION_DENIED")
        otherProject != null
    }
})

feature("an entry goes only on its own person's timesheet: one who may record the time is refused another person's", {
    when() {
        const STORE = "mantle.work.TimeServices.store#TimeEntry"
        const past = effectiveTime - 12 * 3600000
        const sheetOf = partyId =>
            ec.entity
                .find("mantle.work.time.TimeEntry")
                .condition("partyId", partyId)
                .condition("timesheetId", "is-not-null", null)
                .useCache(false)
                .list()[0].timesheetId
        const patSheet = sheetOf(parties.Pat),
            miaSheet = sheetOf(parties.Mia)
        const nateNew = errorOfAs("wta.nate", STORE, {
            partyId: parties.Mia,
            workEffortId: "WTAWG-1",
            fromDate: past,
            hours: 1,
            timesheetId: patSheet
        })
        const miaOwn = as("wta.mia", () => call(STORE, {workEffortId: "WTAWG-1", fromDate: past, hours: 1}).timeEntryId)
        const miaMove = errorOfAs("wta.mia", STORE, {timeEntryId: miaOwn, timesheetId: patSheet})
        const miaKeeps = errorOfAs("wta.mia", STORE, {timeEntryId: miaOwn, timesheetId: miaSheet, comments: "On my own week"})
        const onPat = ec.entity
            .find("mantle.work.time.TimeEntry")
            .condition("partyId", parties.Mia)
            .condition("timesheetId", patSheet)
            .useCache(false)
            .count()
        return {nateNew, miaMove, miaKeeps, onPat}
    },
    then({nateNew, miaMove, miaKeeps, onPat}) {
        nateNew.includes("TIMESHEET_OTHER_PERSON")
        miaMove.includes("TIMESHEET_OTHER_PERSON")
        miaKeeps == null
        onPat == 0
    }
})

feature("a Projects administrator sees every project and changes tasks outside projects across organizations", {
    when() {
        call("create#mantle.work.effort.WorkEffort", {
            workEffortId: "WTA_O2_TASK",
            workEffortTypeEnumId: "WetTask",
            workEffortName: "Other organization's task",
            ownerPartyId: "WTA_ORG2",
            statusId: "WeInPlanning"
        })
        call("create#moqui.security.UserGroup", {userGroupId: "WTA_ALL_ORGS", description: "Spec every organization's work"})
        ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea("WTA_ALL_ORGS", "PROJECTS")
        const {userGroupMemberId} = call("create#moqui.security.UserGroupMember", {userGroupId: "WTA_ALL_ORGS", userId: users.Pat, fromDate: 0})
        const reads = first =>
            as(`wta.${first.toLowerCase()}`, () => ({
                all: !!call("mantle.work.ProjectServices.get#VisibleProjectInfo", {}).allProjects,
                update: !!call("mantle.work.TaskServices.get#TaskAccess", {workEffortId: "WTA_O2_TASK", need: "check", app: "projects"})
                    .canUpdate
            }))
        const pat = reads("Pat"),
            mia = reads("Mia")
        call("delete#moqui.security.UserGroupMember", {userGroupMemberId})
        return {pat, mia}
    },
    then({pat, mia}) {
        pat.all == true
        pat.update == true
        mia.all == false
        mia.update == false
    }
})

feature("money is never a client's: a user holding TIME_ENTRY_RATE and PROJECT_CLIENT sees no money in Mantle's reads (check#Money), one holding the rate alone does", {
    when() {
        const {userGroupMemberId} = call("create#moqui.security.UserGroupMember", {userGroupId: "WTA_CLIENTS", userId: users.Quinn, fromDate: 0})
        const reads = first =>
            as(`wta.${first.toLowerCase()}`, () => ({
                money: !!call("mantle.work.ProjectBillingServices.check#Money", {need: "none"}).managesMoney,
                report: !!call("mantle.work.ProjectReportServices.get#ReportScope", {}).moneyShown,
                rates: !!call("mantle.work.TimeServices.find#TimeEntries", {withRates: true, pageSize: 1}).ratesShown,
                summary: errorOf("mantle.work.ProjectServices.get#ProjectMoneySummary", {workEffortId: "WTAWG"})
            }))
        const quinn = reads("Quinn"),
            nate = reads("Nate")
        call("delete#moqui.security.UserGroupMember", {userGroupMemberId})
        return {quinn, nate}
    },
    then({quinn, nate}) {
        quinn.money == false
        quinn.report == false
        quinn.rates == false
        String(quinn.summary).includes("manage money")
        nate.money == true
        nate.report == true
        nate.rates == true
        !String(nate.summary).includes("manage money")
    }
})

feature("the look-up by id, a project's drop-downs and the calendar name the work the user sees", {
    when() {
        call("create#moqui.security.ArtifactGroupMember", {
            artifactGroupId: "WTA_SERVICES",
            artifactName: "mantle.GeneralServices.lookup#ById",
            artifactTypeEnumId: "AT_SERVICE",
            nameIsPattern: "N",
            inheritAuthz: "Y"
        })
        const due = effectiveTime + dayMillis
        const day = days => ec.l10n.format(new Date(effectiveTime + days * dayMillis), "yyyy-MM-dd")
        for (const [workEffortId, visibilityEnumId] of [
            ["WTAWG-20", null],
            ["WTAWG-21", "WevRestricted"]
        ]) {
            call("mantle.work.TaskServices.create#Task", {
                rootWorkEffortId: "WTAWG",
                workEffortId,
                workEffortName: workEffortId + " due",
                visibilityEnumId,
                estimatedCompletionDate: due
            })
            call("create#mantle.work.effort.WorkEffortParty", {workEffortId, partyId: parties.Quinn, roleTypeId: "Assignee", fromDate: 0})
        }
        const own = call("mantle.work.TaskServices.create#Task", {workEffortName: "Pat's errand", ownerPartyId: parties.Pat}).workEffortId
        // a picklist in the warehouse of another party, which ships for Pat's organization
        call("create#mantle.party.Party", {partyId: "WTA_3PL", partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.facility.Facility", {
            facilityId: "WTA_3PL_FAC",
            ownerPartyId: "WTA_3PL",
            facilityName: "Shipping partner",
            facilityTypeEnumId: "FcTpWarehouse"
        })
        call("create#mantle.work.effort.WorkEffort", {
            workEffortId: "WTA_LOAD",
            workEffortTypeEnumId: "WetEvent",
            purposeEnumId: "WepShipmentShip",
            workEffortName: "Partner's picklist",
            facilityId: "WTA_3PL_FAC",
            statusId: "WeInProgress"
        })
        call("create#mantle.shipment.Shipment", {
            shipmentId: "WTA_SHIPMENT",
            shipmentTypeEnumId: "ShpTpOutgoing",
            statusId: "ShipInput",
            fromPartyId: "WTA_ORG",
            shipWorkEffortId: "WTA_LOAD"
        })
        const reads = first =>
            as(`wta.${first.toLowerCase()}`, () => {
                const list = name => Array.from(call("mantle.work.ProjectServices." + name, {rootWorkEffortId: "WTAWG"}).resultList)
                const found = id => call("mantle.GeneralServices.lookup#ById", {lookupId: id}).workEffortId || null
                return {
                    tasks: list("get#ProjectTasks").map(row => row.workEffortId),
                    people: list("get#ProjectParties").length,
                    calendar: Array.from(
                        call("mantle.work.TaskServices.get#FullCalendarData", {
                            partyId: parties.Quinn,
                            start: day(0),
                            end: day(2)
                        }).eventList,
                        event => event.id
                    ),
                    project: found("WTAWG"),
                    task: found("WTAWG-20"),
                    restricted: found("WTAWG-21"),
                    own: found(own),
                    picklist: found("WTA_LOAD")
                }
            })
        return {mia: reads("Mia"), nate: reads("Nate"), pat: reads("Pat"), own}
    },
    then({mia, nate, pat, own}) {
        // on the project: its tasks, not the restricted one of another; its manager: that one too
        mia.tasks.includes("WTAWG-1") && mia.tasks.includes("WTAWG-20") && !mia.tasks.includes("WTAWG-21")
        nate.tasks.includes("WTAWG-20") && nate.tasks.includes("WTAWG-21")
        mia.people > 0 && nate.people > 0
        mia.calendar.includes("WTAWG-20") && !mia.calendar.includes("WTAWG-21")
        nate.calendar.includes("WTAWG-20") && nate.calendar.includes("WTAWG-21")
        [mia.project, mia.task, mia.restricted] == ["WTAWG", "WTAWG-20", null]
        [nate.project, nate.task, nate.restricted] == ["WTAWG", "WTAWG-20", "WTAWG-21"]
        // not on it: none of it, and their own task
        pat.tasks == [] && pat.people == 0 && pat.calendar == []
        [pat.project, pat.task, pat.own] == [null, null, own]
        // a picklist with a shipment of their organization's
        pat.picklist == "WTA_LOAD"
    }
})

feature("a person's time goes on work they see: their project's, an open project's, their own task or none", {
    when() {
        const STORE = "mantle.work.TimeServices.store#TimeEntry"
        const at = hours => effectiveTime - hours * 3600000
        const open = call("mantle.work.TaskServices.create#Task", {rootWorkEffortId: "WTAGEN", workEffortName: "For everyone"}).workEffortId
        const own = call("mantle.work.TaskServices.create#Task", {workEffortName: "Pat's own work", ownerPartyId: parties.Pat}).workEffortId
        return {
            onOpen: errorOfAs("wta.pat", STORE, {workEffortId: open, fromDate: at(30), hours: 1}),
            onOwn: errorOfAs("wta.pat", "mantle.work.TaskServices.add#TaskTime", {workEffortId: own, fromDate: at(29), hours: 1}),
            onNone: errorOfAs("wta.pat", STORE, {fromDate: at(28), hours: 1}),
            member: errorOfAs("wta.mia", STORE, {workEffortId: "WTAWG-1", fromDate: at(30), hours: 1}),
            outside: errorOfAs("wta.pat", STORE, {workEffortId: "WTAWG-1", fromDate: at(27), hours: 1})
        }
    },
    then({onOpen, onOwn, onNone, member, outside}) {
        onOpen == null
        onOwn == null
        onNone == null
        member == null
        outside.includes("Work item WTAWG-1 is not available")
    }
})

feature("a task or an event made for a request joins one its maker sees", {
    when() {
        const request = (filedByPartyId, organizationPartyId) =>
            call("create#mantle.request.Request", {
                requestName: "Spec request",
                requestTypeEnumId: "RqtNewFeature",
                statusId: "ReqSubmitted",
                organizationPartyId,
                filedByPartyId
            }).requestId
        const mine = request(parties.Pat, "WTA_ORG"),
            theirs = request(parties.Olga, "WTA_ORG2")
        const linked = requestId => ec.entity.find("mantle.request.RequestWorkEffort").condition("requestId", requestId).disableAuthz().count()
        const task = requestId =>
            errorOfAs("wta.pat", "mantle.work.TaskServices.create#Task", {workEffortName: "For a request", ownerPartyId: parties.Pat, requestId})
        const event = requestId =>
            errorOfAs("wta.pat", "mantle.work.EventServices.create#Event", {
                workEffortName: "About a request",
                ownerPartyId: parties.Pat,
                estimatedStartDate: effectiveTime,
                estimatedCompletionDate: effectiveTime + 3600000,
                requestId
            })
        const out = {task: task(mine), event: event(mine), other: task(theirs)}
        return Object.assign(out, {mine: Number(linked(mine)), theirs: Number(linked(theirs))})
    },
    then({task, event, other, mine, theirs}) {
        task == null
        event == null
        mine == 2
        other.includes("is not available")
        theirs == 0
    }
})

feature("the staffing candidates are the people of the user's organizations and projects, and contractors on no other's alone", {
    when() {
        const contractor = (firstName, workEffortId) => {
            const {partyId} = call("mantle.party.PartyServices.create#Person", {firstName, lastName: "Contractor"})
            if (workEffortId) call("create#mantle.work.effort.WorkEffortParty", {workEffortId, partyId, roleTypeId: "Programmer", fromDate: 0})
            else call("create#mantle.humanres.ability.PartySkill", {partyId, skillTypeEnumId: "WtaSkill", skillLevel: 3})
            return partyId
        }
        call("create#moqui.basic.Enumeration", {enumId: "WtaSkill", enumTypeId: "SkillType", description: "Task access skill"})
        call("mantle.work.ProjectServices.create#Project", {
            workEffortId: "WTATWO",
            workEffortName: "The other organization's project",
            visibilityEnumId: "WevWorkGroup",
            ownerPartyId: "WTA_ORG2",
            statusId: "WeInProgress",
            assignToPartyId: parties.Olga,
            assignRoleTypeId: "Worker"
        })
        const people = {
            mia: parties.Mia,
            olga: parties.Olga,
            ours: contractor("Cody", "WTAWG"),
            theirs: contractor("Tara", "WTATWO"),
            free: contractor("Fred")
        }
        const day = days => ec.l10n.format(new Date(effectiveTime + days * dayMillis), "yyyy-MM-dd")
        const offers = first => {
            const list = as(`wta.${first.toLowerCase()}`, () =>
                call("mantle.work.ResourceServices.find#StaffingCandidates", {
                    fromDate: day(7),
                    thruDate: day(20),
                    hoursPerWeek: 4,
                    skillTypeEnumId: "WtaSkill",
                    limit: 200
                })
            ).candidateList
            return Object.keys(people).filter(key => list.some(one => one.partyId === people[key]))
        }
        // Cody, who works for no organization, manages the project they are on
        const {userId} = call("mantle.party.PartyServices.create#PartyUserAccount", {
            partyId: people.ours,
            emailAddress: "wta.cody@example.com",
            username: "wta.cody",
            newPassword: "Lantern-quartz-41!",
            newPasswordVerify: "Lantern-quartz-41!"
        })
        call("create#moqui.security.UserGroupMember", {userGroupId: "WTA_CALLERS", userId, fromDate: 0})
        call("create#mantle.work.effort.WorkEffortParty", {
            workEffortId: "WTAWG",
            partyId: people.ours,
            roleTypeId: "ProjectManager",
            fromDate: 0
        })
        return {nate: offers("Nate"), olga: offers("Olga"), cody: offers("Cody")}
    },
    then({nate, olga, cody}) {
        nate == ["mia", "ours", "free"]
        olga == ["olga", "theirs", "free"]
        // the people of the organization of the project they manage
        cody == ["mia", "ours", "free"]
    }
})

feature("a project's sprints and release are its team's to change, its settings and status updates its managers'", {
    when() {
        const PROJECT = "mantle.work.ProjectServices."
        const release = call(PROJECT + "create#Release", {rootWorkEffortId: "WTAWG", workEffortName: "1.0"}).workEffortId
        const steps = first => {
            const user = `wta.${first.toLowerCase()}`
            const sprint = errorOfAs(user, PROJECT + "create#Sprint", {rootWorkEffortId: "WTAWG", workEffortName: "Sprint of " + first})
            const notes = errorOfAs(user, PROJECT + "store#ReleaseNotes", {workEffortId: release, notesText: "By " + first})
            const setting = errorOfAs(user, PROJECT + "store#ProjectSetting", {
                workEffortId: "WTAWG",
                settingTypeEnumId: "WstSeveralSprints",
                settingValue: "Y"
            })
            const update = errorOfAs(user, PROJECT + "post#ProjectUpdate", {
                workEffortId: "WTAWG",
                healthEnumId: "WehOnTrack",
                body: "By " + first
            })
            return {sprint, notes, setting, update}
        }
        const answers = {nate: steps("Nate"), mia: steps("Mia"), pat: steps("Pat")}
        const read = as("wta.mia", () => call(PROJECT + "get#ReleaseNotes", {workEffortId: release})).notesText
        const setting = ec.entity
            .find("mantle.work.effort.WorkEffortSetting")
            .condition({workEffortId: "WTAWG", settingTypeEnumId: "WstSeveralSprints"})
            .one()
        const sprints = ec.entity.find("mantle.work.effort.WorkEffort").condition({rootWorkEffortId: "WTAWG", workEffortTypeEnumId: "WetSprint"})
        return Object.assign(answers, {read, setting: setting?.settingValue, sprints: Number(sprints.count())})
    },
    then({nate, mia, pat, read, setting, sprints}) {
        Object.values(nate).every(error => error == null)
        mia.sprint == null && mia.notes == null
        mia.setting.includes("Only the managers of WTAWG") && mia.update.includes("Only the managers of WTAWG")
        Object.values(pat).every(error => String(error).includes("WTAWG is not available"))
        read == "By Mia"
        setting == "Y"
        sprints == 2
    }
})

feature(
    "with writes held to a grant's filters, a project made from a template has its items, and a personal task goes by its assignee or its owner's organization",
    {
        when() {
            const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
            for (const entityFilterSetId of ["MANTLE_USER_ORG", "MANTLE_PROJECT_STAFF"])
                call("create#moqui.security.ArtifactAuthzFilter", {artifactAuthzId: "WTA_AUTHZ", entityFilterSetId})
            // Pat makes projects, and sees those of everyone and their own alone
            call("create#moqui.security.UserGroup", {userGroupId: "WTA_MAKERS", description: "Spec project makers"})
            call("create#moqui.security.UserGroupPermission", {
                userGroupId: "WTA_MAKERS",
                userPermissionId: "PROJECT_MANAGE",
                fromDate: 0
            })
            call("create#moqui.security.UserGroupMember", {userGroupId: "WTA_MAKERS", userId: users.Pat, fromDate: 0})
            call("mantle.work.ProjectServices.create#Project", {
                workEffortId: "WTATP",
                workEffortName: "Template for makers",
                visibilityEnumId: "WevGeneral",
                ownerPartyId: "WTA_ORG",
                isTemplate: "Y"
            })
            const create = "mantle.work.TaskServices.create#"
            call(create + "Task", {rootWorkEffortId: "WTATP", workEffortName: "First step"})
            const pat = grants.granted("wta.pat", () => ({
                // seen by its members only, and Pat is put on it after
                copy: call("mantle.work.ProjectServices.clone#Project", {
                    baseWorkEffortId: "WTATP",
                    workEffortId: "WTACP",
                    workEffortName: "Made from the template",
                    visibilityEnumId: "WevWorkGroup"
                }).workEffortId,
                own: call(create + "SimpleTask", {workEffortName: "Assigned to Pat", assignToPartyId: parties.Pat}).workEffortId,
                forMia: call(create + "Task", {workEffortName: "Mia's own", ownerPartyId: parties.Mia}).workEffortId
            }), "Lantern-quartz-41!")
            login("john.doe")
            const items = ec.entity.find("mantle.work.effort.WorkEffort").condition("rootWorkEffortId", "WTACP").list()
            return {pat, items: Array.from(items, row => row.workEffortName), copy: we("WTACP"), own: we(pat.own), forMia: we(pat.forMia)}
        },
        then({pat, items, copy, own, forMia}) {
            pat.copy == "WTACP"
            copy.organizationPartyId == "WTA_ORG"
            items == ["First step"]
            own.workEffortName == "Assigned to Pat"
            forMia.ownerPartyId == parties.Mia
        }
    }
)
