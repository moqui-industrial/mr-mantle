// What a user may do with a work item they name by its number, and which they are told of (WorkItems.js openable,
// RecordReaders.js; WorkAccess.js requireView): a comment is of one who sees the task or the project; what a user may open, and
// what of it completing an item changes, is asked with what their sign-in has, not with what an access token or an agent's run
// is without; an app that opens work items with no organization filter tells of none; and a project's managers make the labels of
// its owner. New spec, no Groovy original.
// Run: ./moq test mr-mantle --spec WorkItemAccess
const ADD = "mantle.work.TaskServices.add#TaskComment"
const state = {}
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const {errorOf, we, as, errorOfAs, organization, employee} = ec.resource.script(
    "component://mr-mantle/test/work/WorkAccessSpecLib.js"
)

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization("WIA_ORG", "Item Access Works")
        organization("WIA_ORG2", "Item Access Other")
        call("mantle.work.ProjectServices.create#Project", {
            workEffortId: "WIAWG",
            workEffortName: "Item access project",
            visibilityEnumId: "WevWorkGroup",
            ownerPartyId: "WIA_ORG",
            statusId: "WeInProgress"
        })
        for (const [first, roleTypeId] of [
            ["Tess", "Worker"],
            ["Mara", "ProjectManager"],
            ["Cleo", "ClientManager"]
        ]) {
            const {userId, partyId} = employee("wia." + first.toLowerCase(), first, "WIA_ORG")
            Object.assign(state, {[first]: partyId, [first + "User"]: userId})
            call("create#mantle.work.effort.WorkEffortParty", {workEffortId: "WIAWG", partyId, roleTypeId, fromDate: 0})
        }
        call("mantle.work.TaskServices.create#Task", {
            rootWorkEffortId: "WIAWG",
            workEffortId: "WIAWG-1",
            workEffortName: "First task"
        })
        // Rita: an employee not on the Work group project, who opens work items in an app of the spec's
        const {userId, partyId} = employee("wia.rita", "Rita", "WIA_ORG")
        state.rita = userId
        grants.workItemScreen("WIAN_SCREEN")
        grants.services("WIAN_SCREEN", [ADD])
        const PS = "mantle.work.ProjectServices."
        call("create#moqui.security.UserGroup", {userGroupId: "WIA_TEAM", description: "Spec team"})
        for (const userId of [state.TessUser, state.MaraUser])
            call("create#moqui.security.UserGroupMember", {userGroupId: "WIA_TEAM", userId, fromDate: 0})
        grants.services("WIA_TEAM", [
            PS + "create#Component",
            PS + "update#Milestone",
            "mantle.work.WorkEffortServices.add#WorkEffortParty",
            "mantle.work.TaskServices.create#Task",
            "mantle.work.TaskServices.get#TaskAccess"
        ])
        for (const userId of [state.rita, "EX_JOHN_DOE"])
            call("create#moqui.security.UserGroupMember", {userGroupId: "WIAN_SCREEN", userId, fromDate: 0})
        call("mantle.work.TaskServices.create#Task", {workEffortId: "WIAN1", workEffortName: "Rita's own", ownerPartyId: partyId})
        call("mantle.work.ProjectServices.create#Project", {
            workEffortId: "WIAG",
            workEffortName: "Open project",
            visibilityEnumId: "WevGeneral",
            ownerPartyId: "WIA_ORG"
        })
        call("create#mantle.work.effort.WorkEffort", {
            workEffortId: "WIA_OFF",
            workEffortTypeEnumId: "WetTimeOff",
            workEffortName: "Someone's days off",
            statusId: "WeInPlanning"
        })
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    }
})

feature("a comment is added by one who sees the task or the project, not by another, nor to work of another kind", {
    when() {
        const add = workEffortId => errorOfAs("wia.rita", ADD, {workEffortId, body: "Rita's words"})
        const comments = id =>
            ec.entity.find("mantle.work.effort.WorkEffortCommEvent").condition("workEffortId", id).disableAuthz().count()
        const refused = ["WIAWG-1", "WIAWG", "WIA_OFF", "WIAN_NONE"]
        const allowed = ["WIAN1", "WIAG"]
        return {
            unsaid: refused.filter(id => !add(id)?.includes(`Task ${id} is not available`)),
            errors: allowed.map(add),
            left: refused.concat(allowed).map(comments)
        }
    },
    then({unsaid, errors, left}) {
        unsaid == []
        errors == [null, null]
        left == [0, 0, 0, 0, 1, 1]
    }
})

feature("who makes a restricted task of a project is its reporter and sees it; one who takes it themself, or makes another kind, has no such part", {
    when() {
        const make = fields => {
            const made = {}
            const error = errorOfAs("wia.tess", "mantle.work.TaskServices.create#Task", {
                rootWorkEffortId: "WIAWG",
                workEffortName: "Tess's own",
                ...fields
            })
            made.workEffortId = ec.entity.find("mantle.work.effort.WorkEffort").condition({rootWorkEffortId: "WIAWG", workEffortName: "Tess's own"})
                .orderBy("-lastUpdatedStamp,-workEffortId").list()[0]?.workEffortId
            const roles = Array.from(ec.entity.find("mantle.work.effort.WorkEffortParty").condition("workEffortId", made.workEffortId).list(),
                row => row.roleTypeId + " " + (row.partyId === state.Tess))
            const {visible} = as("wia.tess", () => call("mantle.work.TaskServices.get#TaskAccess", {workEffortId: made.workEffortId, need: "check", app: "projects"}))
            call("update#mantle.work.effort.WorkEffort", {workEffortId: made.workEffortId, workEffortName: "Made"})
            return {error, roles, visible}
        }
        return {
            made: make({visibilityEnumId: "WevRestricted"}),
            taken: make({visibilityEnumId: "WevRestricted", assignToPartyId: state.Tess}),
            open: make({visibilityEnumId: "WevWorkGroup"})
        }
    },
    then({made, taken, open}) {
        made == {error: null, roles: ["Reporter true"], visible: true}
        taken == {error: null, roles: ["Assignee true"], visible: true}
        open == {error: null, roles: [], visible: true}
    }
})

feature("a component's lead is one of the project's team, chosen by those who manage it, one at a time", {
    when() {
        const PS = "mantle.work.ProjectServices."
        const {leads, leadOf} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkComponents.js")
        const {Tess, Mara, Cleo} = state
        const make = (username, fields) => errorOfAs(username, PS + "create#Component", {rootWorkEffortId: "WIAWG", ...fields})
        const byTeam = [
            make("wia.tess", {workEffortId: "WIAWG-A", workEffortName: "Api"}),
            make("wia.tess", {workEffortName: "Led", leadPartyId: Tess})
        ]
        const component = "WIAWG-A"
        const change = (username, fields) => errorOfAs(username, PS + "update#Milestone", {workEffortId: component, ...fields})
        const add = errorOfAs("wia.tess", "mantle.work.WorkEffortServices.add#WorkEffortParty", {
            workEffortId: component,
            partyId: Tess,
            roleTypeId: "DefaultAssignee"
        })
        const refused = [change("wia.tess", {leadPartyId: Tess}), add, change("wia.mara", {leadPartyId: Cleo})]
        const now = () => leads([component]).get(component) || null
        const steps = [now()]
        for (const fields of [{leadPartyId: Tess}, {leadPartyId: Mara}, {clearFields: "leadPartyId"}, {leadPartyId: Tess}])
            steps.push(change("wia.mara", fields) || now())
        const active = leadOf(component)
        const [role] = ec.entity
            .find("mantle.work.effort.WorkEffortParty")
            .condition({workEffortId: "WIAWG", partyId: Tess})
            .list()
        role.thruDate = ec.user.nowTimestamp
        role.update()
        return {
            byTeam,
            refused,
            steps,
            active,
            gone: [now(), leadOf(component)],
            parties: [null, Tess, Mara, null, Tess],
            tess: Tess
        }
    },
    then({byTeam, refused, steps, active, gone, parties, tess}) {
        ;[byTeam[0], byTeam[1].includes("Only the managers of WIAWG")] == [null, true]
        refused.map((text, index) =>
            String(text).includes(["Only the managers of WIAWG", "PERMISSION_DENIED", "does not work on project WIAWG"][index])
        ) == [true, true, true]
        steps == parties
        active == tess
        gone == [tess, null]
    }
})

feature("what a user may open is asked with what their sign-in has: not with what a token or an agent's run is without", {
    when() {
        const work = () => ec.resource.script("component://mr-mantle/service/mantle/work/WorkItems.js")
        const opens = () => Array.from(work().openable(["WIAN1", "WIAS-1"]))
        // a project of the other organization, which John made but has no role on
        call("mantle.work.ProjectServices.create#Project", {
            workEffortId: "WIAS",
            workEffortName: "Another's project",
            visibilityEnumId: "WevWorkGroup",
            ownerPartyId: "WIA_ORG2",
            statusId: "WeInProgress"
        })
        ec.entity.find("mantle.work.effort.WorkEffortParty").condition("workEffortId", "WIAS").deleteAll()
        call("mantle.work.TaskServices.create#Task", {
            rootWorkEffortId: "WIAS",
            workEffortId: "WIAS-1",
            workEffortName: "Secret twin",
            ownerPartyId: "WIA_ORG2"
        })
        call("mantle.work.TaskServices.create#Task", {
            workEffortId: "WIAN2",
            workEffortName: "John's own",
            ownerPartyId: "EX_JOHN_DOE"
        })
        call("create#mantle.work.effort.WorkEffortAssoc", {
            workEffortId: "WIAS-1",
            toWorkEffortId: "WIAN2",
            workEffortAssocTypeEnumId: "WeatDuplicates"
        })
        const rita = as("wia.rita", () => ({
            whole: opens(),
            withheld: withWithheld({artifactGroups: ["WIAN_SCREEN"]}, opens),
            after: opens()
        }))
        const john = opens()
        const token = call("org.moqui.impl.UserServices.create#UserAccessToken", {description: "Spec access token"}).accessToken
        ec.user.logoutUser()
        const signedIn = ec.user.loginUserKey(token, "git")
        const byToken = {opens: opens(), user: ec.user.userId}
        login("john.doe")
        state.token = token
        return {rita, john, signedIn, byToken}
    },
    then({rita, john, signedIn, byToken}) {
        rita.whole == ["WIAN1"]
        rita.withheld == []
        rita.after == ["WIAN1"]
        // an administrator sees every organization's projects, but not by a token
        john.includes("WIAS-1")
        signedIn
        byToken.user == "EX_JOHN_DOE"
        !byToken.opens.includes("WIAS-1")
    }
})

feature("an item completed with a token leaves a duplicate that the token may not change open, and tells nothing of it", {
    when() {
        grants.services("WIAN_SCREEN", ["mantle.work.TaskServices.set#TaskStatus"])
        ec.user.logoutUser()
        const signedIn = ec.user.loginUserKey(state.token, "git")
        ec.message.clearAll()
        const error = errorOf("mantle.work.TaskServices.set#TaskStatus", {workEffortId: "WIAN2", statusId: "WeComplete"})
        const told = Array.from(ec.message.getMessages()).join(" | ")
        login("john.doe")
        return {signedIn, error, told, own: we("WIAN2").statusId, twin: we("WIAS-1").statusId}
    },
    then({signedIn, error, told, own, twin}) {
        signedIn
        error == null
        own == "WeComplete"
        twin == "WeInPlanning"
        !told.includes("WIAS")
        !told.includes("Secret")
    }
})

// the labels of a project's owner (WorkLabels.js): made and used by the project's managers, whichever organization owns it
feature(
    "one who manages another organization's project makes its owner's labels, by hand and by import, and puts them on its items",
    {
        when() {
            const TASK = "mantle.work.TaskServices."
            const IMPORT = "mantle.work.WorkItemImportServices.import#WorkItems"
            const lena = employee("wia.lena", "Lena", "WIA_ORG")
            call("create#moqui.security.UserGroup", {userGroupId: "WIA_LABELS", description: "Spec project managers"})
            call("create#moqui.security.UserGroupMember", {userGroupId: "WIA_LABELS", userId: lena.userId, fromDate: 0})
            grants.services("WIA_LABELS", [TASK + "create#Label", TASK + "add#TaskLabel", IMPORT])
            call("mantle.work.ProjectServices.create#Project", {
                workEffortId: "WIALB",
                workEffortName: "A sister company's project",
                visibilityEnumId: "WevWorkGroup",
                ownerPartyId: "WIA_ORG2",
                statusId: "WeInProgress",
                assignToPartyId: lena.partyId,
                assignRoleTypeId: "ProjectManager"
            })
            call(TASK + "create#Task", {rootWorkEffortId: "WIALB", workEffortId: "WIALB-1", workEffortName: "Label this"})
            const holidays = {workEffortCategoryId: "WIALB_HOLIDAYS", categoryTypeEnumId: "WcatHoliday"}
            call("create#mantle.work.effort.WorkEffortCategory", {...holidays, ownerPartyId: "WIA_ORG2", description: "Holidays"})
            const label = {description: "WIA blue", rootWorkEffortId: "WIALB"}
            const fileText = "Summary,Labels\nImported,WIA blue\nImported too,WIA red\n"
            const {made, again, added, other, imported} = as("wia.lena", () => {
                const made = call(TASK + "create#Label", label).workEffortCategoryId
                return {
                    made,
                    again: errorOf(TASK + "create#Label", label),
                    added: errorOf(TASK + "add#TaskLabel", {workEffortId: "WIALB-1", workEffortCategoryId: made}),
                    other: errorOf(TASK + "add#TaskLabel", {
                        workEffortId: "WIALB-1",
                        workEffortCategoryId: holidays.workEffortCategoryId
                    }),
                    imported: call(IMPORT, {fileText, rootWorkEffortId: "WIALB"})
                }
            })
            const rows = (entity, fields) =>
                Array.from(
                    ec.entity
                        .find("mantle.work.effort." + entity)
                        .condition(fields)
                        .list()
                )
            const labels = rows("WorkEffortCategory", {ownerPartyId: "WIA_ORG2", categoryTypeEnumId: "WcatLabel"})
            const nameOf = id => labels.find(row => row.workEffortCategoryId === id)?.description
            const labelsOf = workEffortId =>
                rows("WorkEffortCategoryAppl", {workEffortId}).map(appl => nameOf(appl.workEffortCategoryId))
            const on = rows("WorkEffort", {rootWorkEffortId: "WIALB", workEffortTypeEnumId: "WetTask"}).map(
                row => `${row.workEffortName}: ${labelsOf(row.workEffortId).join()}`
            )
            return {made, again, added, other, imported, names: labels.map(row => row.description).sort(), on: on.sort()}
        },
        then({made, again, added, other, imported, names, on}) {
            !!made
            again.includes("There is a label WIA blue already")
            added == null
            // a category of another type is no label
            other.includes("is not a label")
            imported.createdCount == 2
            imported.warningList.length == 0
            names == ["WIA blue", "WIA red"]
            on == ["Imported too: WIA red", "Imported: WIA blue", "Label this: WIA blue"]
        }
    }
)

feature("an organization's label is changed by its people, and one that all organizations share by an administrator of all", {
    when() {
        const TASK = "mantle.work.TaskServices."
        const label = (description, ownerPartyId) =>
            call(TASK + "create#Label", {description, ownerPartyId}).workEffortCategoryId
        const [own, second, shared] = [label("WIA own", "WIA_ORG"), label("WIA second", "WIA_ORG"), label("WIA shared")]
        grants.services("WIA_LABELS", [TASK + "create#Label", TASK + "update#Label", TASK + "merge#Labels", TASK + "delete#Label"])
        const member = {userGroupId: "WIA_LABELS", userId: "EX_JOHN_DOE"}
        call("create#moqui.security.UserGroupMember", {...member, fromDate: 0})
        const lena = as("wia.lena", () => [
            errorOf(TASK + "update#Label", {workEffortCategoryId: own, description: "WIA ours"}),
            errorOf(TASK + "merge#Labels", {fromCategoryId: second, intoCategoryId: own})
        ])
        const nameOf = workEffortCategoryId =>
            ec.entity.find("mantle.work.effort.WorkEffortCategory").condition({workEffortCategoryId}).one()?.description ?? null
        const renamed = nameOf(own)
        const john = [
            errorOfAs("john.doe", TASK + "create#Label", {description: "WIA made for all"}),
            errorOfAs("john.doe", TASK + "update#Label", {workEffortCategoryId: shared, description: "WIA for all"}),
            errorOfAs("john.doe", TASK + "delete#Label", {workEffortCategoryId: shared})
        ]
        ec.entity.find("moqui.security.UserGroupMember").condition(member).deleteAll()
        return {lena, renamed, second: nameOf(second), john, shared: nameOf(shared)}
    },
    then({lena, renamed, second, john, shared}) {
        lena == [null, null]
        renamed == "WIA ours"
        second == null
        john == [null, null, null]
        shared == null
    }
})

feature("an app whose grant has no organization filter tells of no work item, and is reported unless a filter set stands in", {
    when() {
        const readers = () => ec.resource.script("component://mr-mantle/service/mantle/record/RecordReaders.js")
        const opens = () =>
            as("wia.rita", () =>
                Array.from(
                    ec.resource.script("component://mr-mantle/service/mantle/work/WorkItems.js").openable(["WIAN1", "WIAWG-1"])
                )
            )
        const screen = id =>
            ec.entity
                .find("mantle.record.RecordLinkScreen")
                .condition("screenLocation", `component://mr-mantle/test/work/${id}.xml`)
                .useCache(false)
                .one()
        const change = (id, fields) => call("update#mantle.record.RecordLinkScreen", {...screen(id).getPrimaryKeys(), ...fields})
        grants.workItemScreen("WIAU_SCREEN", [])
        call("create#moqui.security.UserGroupMember", {userGroupId: "WIAU_SCREEN", userId: state.rita, fromDate: 0})
        const problems = ["WIAN_SCREEN", "WIAU_SCREEN"].map(id => readers().problemOf(screen(id)))
        for (const organizationScope of ["Other", null]) {
            const entityFilterSetId = "WIA_" + organizationScope
            call("create#moqui.security.EntityFilterSet", {entityFilterSetId, organizationScope, description: "Spec filters"})
            grants.workItemScreen("WIAF_" + organizationScope, [entityFilterSetId])
            problems.push(readers().problemOf(screen("WIAF_" + organizationScope)))
        }
        change("WIAU_SCREEN", {sequenceNum: 1})
        const first = opens()
        change("WIAU_SCREEN", {disabled: "Y"})
        const disabled = opens()
        const quiet = readers().problemOf(screen("WIAU_SCREEN"))
        // a grant of the screen alone, not of what it calls, opens nothing: the next app the user holds is asked under
        change("WIAU_SCREEN", {disabled: "N"})
        const member = ec.entity
            .find("moqui.security.ArtifactGroupMember")
            .condition("artifactGroupId", "WIAU_SCREEN")
            .useCache(false)
            .one()
        call("update#moqui.security.ArtifactGroupMember", {...member.getPrimaryKeys(), inheritAuthz: "N"})
        return {problems, first, disabled, quiet, alone: opens()}
    },
    then({problems, first, disabled, quiet, alone}) {
        alone == ["WIAN1"]
        problems[0] == null
        problems[1].includes("a grant with no organization filter (WIAU_SCREEN)")
        problems[2] == null
        problems[3].includes("a grant with no organization filter (WIAF_null)")
        first == []
        disabled == ["WIAN1"]
        quiet == null
    }
})
