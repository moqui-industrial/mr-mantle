// Who may change a task or a project through Mantle (mr-marble plan/MR-Upgrade.md §6.1 and §6.14): get#TaskAccess and
// get#ProjectAccess moved here from IronStone; the generic task writes (set#TaskStatus, update#Task, add#TaskDependency, the
// labels, the repeat rule, replace#WorkEffortParty) ask them of a user with authorization on (WorkAccess.js); PROJECT_VIEW_ALL
// shows every project of the user's organizations, PROJECT_MANAGE manages the projects the user sees. Time and money are in
// WorkTimeAccess. New spec, no Groovy original.
// Run: ./moq test mr-mantle --spec WorkTaskAccess
const effectiveTime = Date.now()
const dayMillis = 86400000
const {errorOf, we, as, errorOfAs, accessProject} = ec.resource.script("component://mr-mantle/test/work/WorkAccessSpecLib.js")
let users, parties

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
        ec.artifactExecution.disableAuthz()
        ;({users, parties} = accessProject("WTA"))
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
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

feature("a task's comment is changed and deleted by its author, on its own task: another who may change the task does neither", {
    when() {
        const T = "mantle.work.TaskServices."
        const EVENT = "mantle.party.communication.CommunicationEvent"
        const comment = as("wta.mia", () =>
            call(T + "add#TaskComment", {workEffortId: "WTAWG-1", subject: "Plan", body: "Mia's words"})
        ).communicationEventId
        const row = () => ec.entity.find(EVENT).condition("communicationEventId", comment).one()
        const change = (username, workEffortId, communicationEventId) =>
            errorOfAs(username, T + "update#TaskComment", {workEffortId, communicationEventId, body: "Other words"})
        const remove = (username, workEffortId, communicationEventId) =>
            errorOfAs(username, T + "delete#TaskComment", {workEffortId, communicationEventId})
        const refused = [change, remove].map(write => [
            write("wta.nate", "WTAWG-1", comment),
            write("wta.mia", "WTAWG-2", comment),
            write("wta.mia", "WTAWG-1", "WTA_NONE")
        ])
        const kept = row()
        const changed = change("wta.mia", "WTAWG-1", comment)
        const after = row()
        return {refused, comment, kept, changed, after, removed: remove("wta.mia", "WTAWG-1", comment), left: row()}
    },
    then({refused, comment, kept, changed, after, removed, left}) {
        refused[0][0].includes("You may change only your own notes")
        refused[1][0].includes("You may delete only your own notes")
        refused[0][1].includes(`Note ${comment} not found`)
        refused[1][1].includes(`Note ${comment} not found`)
        refused[0][2].includes("Note WTA_NONE not found")
        refused[1][2].includes("Note WTA_NONE not found")
        kept.body == "Mia's words"
        kept.fromPartyId == parties.Mia
        changed == null
        after.body == "Other words"
        after.subject == "Plan"
        removed == null
        left == null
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
        nonMember.includes("PERMISSION_DENIED") && client.includes("PERMISSION_DENIED")
        otherParent.includes("PERMISSION_DENIED") && simpleUnder.includes("PERMISSION_DENIED")
        patWatcher.includes("PERMISSION_DENIED")
        patAdds.includes("You may not change task WTAWG-1")
        patOwnAdds == null
        miaAdds == null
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
