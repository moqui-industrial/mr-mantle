// Who finds the work of confidential issues (mr-pass plan/design-smithy.md §8.3; SmithyIssues.hiddenProjectIds, WorkScope.notHidden): the
// entity filters hide the project of a repository's confidential issues from all but its Owners by Smithy's own rows, whoever is
// on the task or its project, and leave the plain work in it as it was. A new confidential issue changes nobody's filter, from
// which the time it was made could be told; so its task is nowhere else while the issue is confidential, whatever writes it
// (ConfidentialTask.js). Spec-local site, accounts and repositories. Run: ./moq test mr-mantle --spec SmithyConfidentialWork
const lib = ec.resource.script("component://mr-mantle/test/smithy/SmithySpecLib.js")
const {make} = lib
const SITE = "SCW_SITE"
const SETS = ["MANTLE_USER_ORG", "MANTLE_PROJECT_STAFF"]
const WORK = "mantle.work.effort.WorkEffort"
const M = "mantle.smithy."
const ids = {}
const repository = repositoryId => lib.row(M + "SmithyRepository", {repositoryId})
const taskOf = (repositoryId, issueNumber) => lib.row(M + "SmithyIssue", {repositoryId, issueNumber}).workEffortId
const projectOf = workEffortId => lib.row(WORK, {workEffortId}).rootWorkEffortId
const task = (workEffortId, rootWorkEffortId, more = {}) =>
    make(WORK, {
        workEffortId,
        workEffortTypeEnumId: "WetTask",
        purposeEnumId: "WepTask",
        workEffortName: workEffortId,
        statusId: "WeInProgress",
        visibilityEnumId: "WevWorkGroup",
        rootWorkEffortId,
        ...more
    })
const on = (workEffortId, partyId, roleTypeId = "Assignee") =>
    make(WORK + "Party", {workEffortId, partyId, roleTypeId, fromDate: 1000, statusId: "WeptAssigned"})
const file = (username, repositoryId, title, confidential) => {
    lib.settled(SITE, username)
    const out = lib.file(username, SITE, repositoryId, title, {confidential})
    if (out.kind) throw new Error("Not filed: " + out.message)
}
const setConfidential = (repositoryId, issueNumber, confidential) =>
    lib.op("SCW_STAFF", SITE, "setIssueConfidential", {
        repositoryId,
        issueNumber,
        confidential,
        expectedRevision: Number(lib.row(M + "SmithyIssue", {repositoryId, issueNumber}).revision)
    })
// which of some work, or of some requests, a user finds with a filter set
const finds = (username, set, wanted, entity = WORK, key = "workEffortId") =>
    lib.as(username, () => {
        ec.artifactExecution.push("spec." + set, "AT_OTHER", "AUTHZA_VIEW", true)
        try {
            const found = Array.from(
                ec.entity.find(entity).condition(key, "in", wanted).selectField(key).useCache(false).list(),
                row => row[key]
            )
            return wanted.filter(id => found.includes(id))
        } finally {
            ec.artifactExecution.pop()
        }
    })
// the filters' maps of a user, as text; the time now is in them, for the dates of the people on the work
const maps = username =>
    lib.as(username, () =>
        lib.privileged(() => {
            const script = path => ec.resource.script("component://mr-mantle/service/mantle/" + path)
            return JSON.stringify([
                script("work/WorkScope.js").filterMap([]),
                script("work/WorkScope.js").timeEntryMap([]),
                script("AreaFilters.js").projects(),
                script("AreaFilters.js").projectsNew(),
                script("request/RequestScope.js").filterMap([])
            ]).replace(/"1\d{12}"/g, '"now"')
        })
    )

spec({
    requires: ["git"],
    setupSpec() {
        login(lib.OPERATOR)
        lib.site(SITE)
        Object.assign(ids, lib.tracker(SITE, "SCW", "scwtrack"))
        // Owners: by the group, the group above, the repository and their own namespace; one whose row ended, one suspended
        for (const name of ["STAFF", "ONREPO", "NAMESPACE", "ENDED", "SUSPENDED", "MANAGER", "ASSIGNEE", "HOLDER", "ADMIN", "CLIENT", "OUTSIDER"])
            lib.account(SITE, "SCW_" + name, {internal: true, handle: "scw" + name.toLowerCase()})
        const below = lib.createGroup(lib.OPERATOR, {siteId: SITE, parentGroupId: ids.groupId, pathSegment: "below", visibility: "public"}).groupId
        const added = slug => {
            const {repositoryId} = lib.createRepository(lib.OPERATOR, {siteId: SITE, groupId: below, slug, visibility: "public"})
            lib.issuesOn(SITE, repositoryId)
            return repositoryId
        }
        ids.nested = added("nested")
        ids.personal = added("personal")
        lib.set(M + "SmithyRepository", {repositoryId: ids.personal}, {smithyGroupId: null, ownerPartyId: "SCW_NAMESPACE"})
        lib.role(SITE, {groupId: ids.groupId}, "SCW_STAFF", "SmrOwner")
        lib.role(SITE, {groupId: ids.groupId}, "SCW_SUSPENDED", "SmrOwner")
        lib.role(SITE, {groupId: ids.groupId}, "SCW_ENDED", "SmrOwner", {fromDate: 1000, thruDate: 2000})
        lib.role(SITE, {repositoryId: ids.repositoryId}, "SCW_ONREPO", "SmrOwner")
        lib.sanction(SITE, "SCW_SUSPENDED", "suspend")
        file("SCW_AUTHOR", ids.repositoryId, "A hole", true)
        file("SCW_AUTHOR", ids.nested, "A nested hole", true)
        file("SCW_AUTHOR", ids.personal, "A personal hole", true)
        file("SCW_AUTHOR", ids.repositoryId, "An open one", false)
        ids.secret = [ids.repositoryId, ids.nested, ids.personal].map(repositoryId => taskOf(repositoryId, 1))
        ids.open = taskOf(ids.repositoryId, 2)
        ids.companion = repository(ids.repositoryId).confidentialWorkEffortId
        // a step of the hidden task, and a task of no issue in the same project
        task("SCW_STEP", ids.companion, {parentWorkEffortId: ids.secret[0]})
        task("SCW_PLAIN", ids.companion)
        // rows that would show it in Projects: on the task, its owner, on both projects, the area's administrator, a client
        for (const id of [ids.secret[0], "SCW_STEP"]) on(id, "SCW_ASSIGNEE")
        for (const id of [ids.secret[0], "SCW_PLAIN"]) lib.set(WORK, {workEffortId: id}, {ownerPartyId: "SCW_HOLDER"})
        for (const id of [ids.projectId, ids.companion]) {
            on(id, "SCW_MANAGER", "Manager")
            on(id, "SCW_CLIENT", "Customer")
            make("mantle.work.effort.WorkEffortSetting", {workEffortId: id, settingTypeEnumId: "WstClientSignIn", settingValue: "Y"})
        }
        make("moqui.security.UserGroupPermission", {userGroupId: "SCW_CLIENT", userPermissionId: "PROJECT_CLIENT", fromDate: 0})
        ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea("SCW_ADMIN", "PROJECTS")
        for (const set of SETS) {
            const artifactGroupId = "SCW_" + set
            make("moqui.security.ArtifactGroup", {artifactGroupId, description: "Smithy spec"})
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId,
                artifactName: "spec." + set,
                artifactTypeEnumId: "AT_OTHER",
                nameIsPattern: "N",
                inheritAuthz: "Y"
            })
            make("moqui.security.ArtifactAuthz", {
                artifactAuthzId: artifactGroupId,
                userGroupId: "ALL_USERS",
                artifactGroupId,
                authzTypeEnumId: "AUTHZT_ALLOW",
                authzActionEnumId: "AUTHZA_ALL"
            })
            make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: artifactGroupId, entityFilterSetId: set})
        }
    }
})
feature("a confidential issue's task is found by its repository's Owners alone, and the plain work beside it as any other", {
    when() {
        const work = [...ids.secret, ids.open, "SCW_STEP", "SCW_PLAIN"]
        const names = ["the hole", "the nested hole", "the personal hole", "the open one", "the step", "the plain task"]
        const said = found => found.map(id => names[work.indexOf(id)]).join(", ")
        const seen = {}
        for (const name of ["STAFF", "MANAGER", "ASSIGNEE", "HOLDER", "ADMIN", "CLIENT", "ENDED", "SUSPENDED", "OUTSIDER", "AUTHOR"])
            seen[name] = SETS.map(set => said(finds("SCW_" + name, set, work)))
        return {seen}
    },
    then({seen}) {
        // an Owner who is a member of the project of the confidential issues, by the group they own
        seen.STAFF[0].startsWith("the hole, the nested hole") == true
        seen.STAFF[1].startsWith("the hole, the nested hole") == true
        seen.STAFF.some(found => found.includes("personal")) == false
        // on the project, on the task or its owner: the plain work, never the issue's
        seen.MANAGER.join(" | ") == "the open one, the step, the plain task | the open one, the step, the plain task"
        seen.ASSIGNEE.join(" | ") == "the step | "
        seen.HOLDER.join(" | ") == "the plain task | "
        seen.ADMIN[1] == "the open one, the step, the plain task"
        ;[...seen.ADMIN, ...seen.CLIENT, ...seen.ENDED, ...seen.SUSPENDED, ...seen.OUTSIDER, ...seen.AUTHOR].some(found => found.includes("hole")) == false
    }
})
feature("a request in the project of the confidential issues is its Owners', and that of who filed it or has a part in it and sees no project", {
    when() {
        const request = (requestId, fields) =>
            make("mantle.request.Request", {
                requestId,
                requestTypeEnumId: "RqtBugFix",
                statusId: "ReqSubmitted",
                requestName: requestId,
                rootWorkEffortId: ids.companion,
                ...fields
            })
        request("SCW_FILED", {filedByPartyId: "SCW_OUTSIDER"})
        request("SCW_OPEN", {filedByPartyId: "SCW_MANAGER", rootWorkEffortId: ids.projectId})
        for (const partyId of ["SCW_MANAGER", "SCW_ASSIGNEE", "SCW_OUTSIDER"])
            make("mantle.request.RequestParty", {requestId: "SCW_FILED", partyId, roleTypeId: "Assignee", fromDate: 1000})
        const wanted = ["SCW_FILED", "SCW_OPEN"]
        const scope = "component://mr-mantle/service/mantle/request/RequestScope.js"
        const seen = {}
        for (const name of ["STAFF", "MANAGER", "ASSIGNEE", "OUTSIDER", "HOLDER"]) {
            const username = "SCW_" + name
            const one = lib.as(username, () =>
                lib.privileged(() => wanted.filter(requestId => ec.resource.script(scope).visible(lib.row("mantle.request.Request", {requestId}))))
            )
            seen[name] = [finds(username, "MANTLE_USER_ORG", wanted, "mantle.request.Request", "requestId").join(), one.join()]
        }
        return {seen}
    },
    then({seen}) {
        seen.STAFF.join(" | ") == "SCW_FILED | SCW_FILED"
        // on both projects and on the request, but no Owner
        seen.MANAGER.join(" | ") == "SCW_OPEN | SCW_OPEN"
        // the hidden issue's task is given to them
        seen.ASSIGNEE.join(" | ") == " | "
        seen.OUTSIDER.join(" | ") == "SCW_FILED | SCW_FILED"
        seen.HOLDER.join(" | ") == " | "
    }
})
feature("the Owners by the filters are those of Smithy's own rule, for every account and repository", {
    when() {
        const core = ec.resource.script("component://mr-mantle/service/mantle/smithy/SmithyCore.js")
        const accounts = Array.from(ec.entity.find("moqui.security.UserAccount").condition("userId", "like", "SCW_%").disableAuthz().list())
        const repos = [ids.repositoryId, ids.nested, ids.personal].map(repository)
        const differ = []
        const owners = {}
        for (const {userId} of accounts)
            lib.privileged(() => {
                const a = core.actor(userId)
                const byRule = repos.filter(repo => core.repositoryRights(repo, a).rank >= core.RANK.SmrOwner).map(repo => repo.repositoryId)
                const among = core.withMemo(() => core.ownedAmong(repos, core.actor(userId))).map(repo => repo.repositoryId)
                if (byRule.join() !== among.join()) differ.push([userId, byRule, among])
                if (among.length) owners[userId] = among.length
            })
        return {differ, owners, checked: accounts.length}
    },
    then({differ, owners, checked}) {
        checked >= 16
        differ.length == 0
        JSON.stringify(Object.entries(owners).sort()) == '[["SCW_NAMESPACE",1],["SCW_ONREPO",1],["SCW_OWNER",2],["SCW_STAFF",2]]'
    }
})
feature("a new confidential issue changes nobody's filter", {
    when() {
        const people = ["MANAGER", "ASSIGNEE", "ADMIN", "OUTSIDER", "STAFF"].map(name => "SCW_" + name)
        const before = people.map(maps)
        file("SCW_STRANGER", ids.repositoryId, "Another hole", true)
        const issueTask = taskOf(ids.repositoryId, 3)
        const after = people.map(maps)
        return {
            changed: people.filter((name, i) => before[i] !== after[i]),
            naming: people.filter((name, i) => after[i].includes(JSON.stringify(issueTask)) || after[i].includes(JSON.stringify(ids.secret[0]))),
            hiding: people.filter((name, i) => after[i].includes(JSON.stringify(ids.companion))),
            found: finds("SCW_ADMIN", "MANTLE_PROJECT_STAFF", [issueTask]).length
        }
    },
    then({changed, naming, hiding, found}) {
        changed.length == 0
        // SCW_ASSIGNEE's own assignment is by the task's id; what is hidden is by the project
        naming.filter(name => name !== "SCW_ASSIGNEE").length == 0
        hiding.includes("SCW_OUTSIDER") == true
        found == 0
    }
})
feature("a confidential issue's task stays in its project, on its own or under another task, until the issue is public", {
    when() {
        const secret = ids.secret[0]
        const update = (workEffortId, fields) => {
            const out = lib.service("SCW_STAFF", "mantle.work.TaskServices.update#Task", {workEffortId, ...fields})
            return out.refused ? out.message.split(":")[0] : ""
        }
        const refused = {
            elsewhere: [update(secret, {rootWorkEffortId: ids.projectId}), projectOf(secret) === ids.companion],
            nowhere: [update(secret, {rootWorkEffortId: ""}), projectOf(secret) === ids.companion]
        }
        // under a plain task that is moved with what is under it
        const under = update(secret, {parentWorkEffortId: "SCW_PLAIN"})
        refused.under = [update("SCW_PLAIN", {rootWorkEffortId: ids.projectId}), projectOf(secret) === ids.companion]
        const plainStays = projectOf("SCW_PLAIN") === ids.companion
        update(secret, {parentWorkEffortId: ""})
        // work of no issue, and a public issue's task, move as before
        const free = [update("SCW_STEP", {parentWorkEffortId: "", rootWorkEffortId: ids.projectId}), projectOf("SCW_STEP") === ids.projectId]
        const made = setConfidential(ids.repositoryId, 1, false)
        const opened = [made.kind || "", projectOf(secret) === ids.projectId, finds("SCW_MANAGER", "MANTLE_PROJECT_STAFF", [secret]).length]
        const back = setConfidential(ids.repositoryId, 1, true)
        const closed = [back.kind || "", projectOf(secret) === ids.companion, finds("SCW_MANAGER", "MANTLE_PROJECT_STAFF", [secret]).length]
        return {refused, under, plainStays, free, opened, closed}
    },
    then({refused, under, plainStays, free, opened, closed}) {
        refused.elsewhere.join() == "CONFIDENTIAL_ISSUE,true"
        refused.nowhere.join() == "CONFIDENTIAL_ISSUE,true"
        under == ""
        refused.under.join() == "CONFIDENTIAL_ISSUE,true"
        plainStays == true
        free.join() == ",true"
        opened.join() == ",true,1"
        closed.join() == ",true,0"
    }
})
feature("no write leaves a confidential issue's task outside its project: a new issue, one marked, another project of the repository", {
    when() {
        const said = work => {
            try {
                work()
                return ""
            } catch (error) {
                return String(error.message).replace(/^(?:Error: )+/, "").split(":")[0]
            }
        }
        const key = {repositoryId: ids.repositoryId, issueNumber: 90}
        task("SCW_ROW", ids.projectId)
        const made = fields => said(() => make(M + "SmithyIssue", {...key, siteId: SITE, workEffortId: "SCW_ROW", ...fields}))
        const elsewhere = made({confidential: "Y"})
        const open = made({confidential: "N"})
        const marked = said(() => lib.set(M + "SmithyIssue", key, {confidential: "Y"}))
        const other = made({confidential: "Y", issueNumber: 91, workEffortId: "SCW_LATER"})
        const later = said(() => task("SCW_LATER", ids.projectId))
        const there = said(() => task("SCW_LATER", ids.companion))
        // a repository that has no such project yet
        const bare = lib.createRepository(lib.OPERATOR, {siteId: SITE, groupId: ids.groupId, slug: "bare", visibility: "public"}).repositoryId
        const none = made({confidential: "Y", repositoryId: bare, workEffortId: "SCW_BARE"})
        const project = said(() => lib.set(M + "SmithyRepository", {repositoryId: ids.repositoryId}, {confidentialWorkEffortId: null}))
        return {elsewhere, open, marked, other, later, there, none, project}
    },
    then({elsewhere, open, marked, other, later, there, none, project}) {
        elsewhere == "CONFIDENTIAL_ISSUE"
        open == ""
        marked == "CONFIDENTIAL_ISSUE"
        // the issue's row before its task, as one is filed
        other == ""
        later == "CONFIDENTIAL_ISSUE"
        there == ""
        none == "CONFIDENTIAL_ISSUE"
        project == "CONFIDENTIAL_ISSUE"
    }
})
