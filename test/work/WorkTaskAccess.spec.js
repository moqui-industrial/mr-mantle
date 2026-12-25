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

feature("a task or an event made for a request joins one its maker sees, and the task is of the request's organization", {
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
        // the organization's project manager works on it with its maker; a task of no organization is its owner's
        const made = params => as("wta.pat", () => call("mantle.work.TaskServices.create#Task", params).workEffortId)
        const manages = workEffortId =>
            as("wta.nate", () => call("mantle.work.TaskServices.get#TaskAccess", {workEffortId, need: "check", app: "projects"}).canUpdate)
        const forRequest = made({workEffortName: "Another for the request", requestId: mine}),
            own = made({workEffortName: "Pat's note"})
        const organizations = [forRequest, own].map(id => we(id).organizationPartyId ?? null)
        return Object.assign(out, {mine: Number(linked(mine)), theirs: Number(linked(theirs)), organizations, managed: [forRequest, own].map(manages)})
    },
    then({task, event, other, mine, theirs, organizations, managed}) {
        task == null
        event == null
        mine == 3
        organizations == ["WTA_ORG", null]
        managed == [true, false]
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

feature("a project's client budget and costs are for those who manage money; another manager keeps its hours and dates", {
    when() {
        const WORK = "mantle.work.effort.WorkEffort"
        const PROJECT = "mantle.work.ProjectServices."
        const role = {workEffortId: "WTAWG", partyId: parties.Mia, roleTypeId: "Manager", fromDate: new Date(1000)}
        call("create#mantle.work.effort.WorkEffortParty", role)
        // the client's cost over its budget, the hours within the estimate
        const figures = {estimatedWorkTime: 40, remainingWorkTime: 10, actualWorkTime: 20, actualCost: 3000, actualClientCost: 6000}
        call("update#" + WORK, Object.assign({workEffortId: "WTAWG", totalClientCostAllowed: 5000}, figures))
        const budget = () => Number(String(we("WTAWG").totalClientCostAllowed))
        const change = (username, name, fields) => errorOfAs(username, name, Object.assign({workEffortId: "WTAWG"}, fields))
        const refused = []
        for (const name of [PROJECT + "update#Project", "mantle.work.WorkEffortServices.update#WorkEffort"])
            for (const totalClientCostAllowed of ["9000", ""]) refused.push(change("wta.mia", name, {totalClientCostAllowed}))
        const kept = budget()
        const others = change("wta.mia", PROJECT + "update#Project", {totalTimeAllowed: "50", workEffortName: "Renamed by Mia"})
        const same = change("wta.mia", PROJECT + "update#Project", {totalClientCostAllowed: "5000"})
        const read = username => as(username, () => ({
            stats: call(PROJECT + "get#ProjectStats", {workEffortId: "WTAWG"}),
            project: call(PROJECT + "get#ProjectAccess", {workEffortId: "WTAWG"}).project
        }))
        const [mia, nate] = [read("wta.mia"), read("wta.nate")]
        const listed = ec.entity.find("mantle.work.effort.WorkEffortOutsideGoals").condition("workEffortId", "WTAWG").one().getMap()
        const row = we("WTAWG")
        const byMoney = change("wta.nate", PROJECT + "update#Project", {totalClientCostAllowed: "8000"})
        const after = budget()
        ec.entity.find("mantle.work.effort.WorkEffortParty").condition(role).deleteAll()
        return {refused, kept, others, same, mia, nate, listed, row, byMoney, after}
    },
    then({refused, kept, others, same, mia, nate, listed, row, byMoney, after}) {
        refused.length == 4 && refused.every(error => String(error).includes("Only those who manage money"))
        kept == 5000
        others == null && same == null && row.workEffortName == "Renamed by Mia" && Number(String(row.totalTimeAllowed)) == 50
        byMoney == null && after == 8000
        mia.stats.clientBudgetRemaining == null && mia.stats.actualCost == null && mia.stats.actualProfit == null
        mia.stats.projectDanger == false && mia.stats.projectWarning == false
        nate.stats.projectDanger == true && Number(String(nate.stats.clientBudgetRemaining)) == -1000
        const money = ["actualCost", "actualClientCost", "totalClientCostAllowed"]
        money.every(field => !(field in mia.project) && !(field in listed) && nate.project[field] != null)
        mia.project.totalTimeAllowed != null && listed.totalTimeAllowed != null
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
