// What a user may do with a work item they name by its number, and which they are told of (WorkItems.js openable,
// RecordReaders.js; WorkAccess.js requireView): a comment is of one who sees the task; what a user may open is asked with what
// their sign-in has, not with what an access token or an agent's run is without; and an app that opens work items with no
// organization filter tells of none. New spec, no Groovy original.
// Run: ./moq test mr-mantle --spec WorkItemAccess
const effectiveTime = Date.now()
const dayMillis = 86400000
const ADD = "mantle.work.TaskServices.add#TaskComment"
const state = {}
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
        ec.artifactExecution.disableAuthz()
        for (const [orgId, name] of [
            ["WIA_ORG", "Item Access Works"],
            ["WIA_ORG2", "Item Access Other"]
        ]) {
            call("create#mantle.party.Party", {partyId: orgId, partyTypeEnumId: "PtyOrganization", ownerPartyId: "_NA_"})
            call("create#mantle.party.Organization", {partyId: orgId, organizationName: name})
            call("create#mantle.party.PartyRole", {partyId: orgId, roleTypeId: "OrgInternal"})
        }
        call("mantle.work.ProjectServices.create#Project", {
            workEffortId: "WIAWG",
            workEffortName: "Item access project",
            visibilityEnumId: "WevWorkGroup",
            ownerPartyId: "WIA_ORG",
            statusId: "WeInProgress"
        })
        call("mantle.work.TaskServices.create#Task", {
            rootWorkEffortId: "WIAWG",
            workEffortId: "WIAWG-1",
            workEffortName: "First task"
        })
        // Rita: an employee not on the Work group project, who opens work items in an app of the spec's
        const partyId = call("mantle.party.PartyServices.create#Person", {firstName: "Rita", lastName: "Access"}).partyId
        state.rita = call("mantle.party.PartyServices.create#PartyUserAccount", {
            partyId,
            emailAddress: "wia.rita@example.com",
            username: "wia.rita",
            newPassword: "moqui1!!",
            newPasswordVerify: "moqui1!!"
        }).userId
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtEmployee",
            fromPartyId: partyId,
            fromRoleTypeId: "Employee",
            toPartyId: "WIA_ORG",
            toRoleTypeId: "OrgInternal",
            fromDate: effectiveTime - dayMillis
        })
        grants.workItemScreen("WIAN_SCREEN")
        grants.services("WIAN_SCREEN", [ADD])
        for (const userId of [state.rita, "EX_JOHN_DOE"])
            call("create#moqui.security.UserGroupMember", {userGroupId: "WIAN_SCREEN", userId, fromDate: 0})
        call("mantle.work.TaskServices.create#Task", {workEffortId: "WIAN1", workEffortName: "Rita's own", ownerPartyId: partyId})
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
// as the user, authorization on, with Mantle's work services granted as an app would grant them
function as(username, run) {
    login(username, "moqui1!!")
    ec.artifactExecution.enableAuthz()
    try {
        return run()
    } finally {
        ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
}
function errorOfAs(username, name, params) {
    return as(username, () => errorOf(name, params))
}

feature("a comment is added by one who sees the task, not by another who names its number", {
    when() {
        const add = workEffortId => errorOfAs("wia.rita", ADD, {workEffortId, body: "Rita's words"})
        const comments = id =>
            ec.entity.find("mantle.work.effort.WorkEffortCommEvent").condition("workEffortId", id).disableAuthz().count()
        return {hidden: add("WIAWG-1"), none: add("WIAN_NONE"), own: add("WIAN1"), left: [comments("WIAWG-1"), comments("WIAN1")]}
    },
    then({hidden, none, own, left}) {
        hidden.includes("Task WIAWG-1 is not available")
        none.includes("Task WIAN_NONE is not available")
        own == null
        left == [0, 1]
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
        grants.services("WIAN_SCREEN", ["mantle.work.TaskServices.set#TaskStatus"])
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
        ec.message.clearAll()
        const error = errorOf("mantle.work.TaskServices.set#TaskStatus", {workEffortId: "WIAN2", statusId: "WeComplete"})
        const told = Array.from(ec.message.getMessages()).join(" | ")
        login("john.doe")
        return {rita, john, signedIn, byToken, error, told, own: we("WIAN2").statusId, twin: we("WIAS-1").statusId}
    },
    then({rita, john, signedIn, byToken, error, told, own, twin}) {
        rita.whole == ["WIAN1"]
        rita.withheld == []
        rita.after == ["WIAN1"]
        // an administrator sees every organization's projects, but not by a token
        john.includes("WIAS-1")
        signedIn
        byToken.user == "EX_JOHN_DOE"
        !byToken.opens.includes("WIAS-1")
        error == null
        own == "WeComplete"
        twin == "WeInPlanning"
        !told.includes("WIAS")
        !told.includes("Secret")
    }
})

feature("an app that opens work items but has no organization filter tells of none, and is reported when it is listed", {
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
        first == []
        disabled == ["WIAN1"]
        quiet == null
    }
})
