// Git repositories of projects, and their commits, branches and tags on tasks: mantle.work.GitServices and the gitECA
// rules of service/Work.gitecas.xml, on a database repository whose commits are made through
// org.moqui.git.GitServices.commit#GitFiles (a write, which the rules listen for as for a push). The push itself, the
// rules engine and the HTTP and SSH endpoints are tested in mr-moqui. New spec, no Groovy original.
const PROJECT = "GITP"
let repositoryId, taskOne, taskTwo, taskThree

spec({
    requires: ["git"],
    stepwise: true,
    setupSpec() { login("john.doe") },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() },
})

const countOf = (entityName, fields) => ec.entity.find(entityName).condition(fields).count()
const workEffort = (workEffortId) => ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", workEffortId).one()

// The gitECA post events of a change run on the git pool after it commits: wait for the repository's updates to finish,
// running any left pending here.
function settle() {
    const started = Date.now()
    while (Date.now() - started < 20000) {
        const busy = ["recording", "pending", "running"].reduce((sum, status) =>
            sum + countOf("moqui.resource.GitUpdate", { repositoryId, ecaStatus: status }), 0)
        if (busy == 0) return
        call("org.moqui.git.GitServices.process#PendingGitUpdates", {})
    }
    throw new Error("the git updates did not settle")
}

function commitFiles(message, fileMap, more) {
    const out = call("org.moqui.git.GitServices.commit#GitFiles", { repositoryId, message, fileMap, ...more })
    settle()
    return out.commitId
}

function failures() {
    return Array.from(ec.entity.find("moqui.resource.GitUpdate").condition("repositoryId", repositoryId).list())
        .filter((update) => update.ecaStatus == "failed").map((update) => update.lastError)
}

function commitLinks() {
    return Array.from(ec.entity.find("mantle.work.effort.WorkEffortGitCommit").condition("repositoryId", repositoryId)
        .orderBy("workEffortId").orderBy("commitDate").list())
}

feature("create a project with tasks and a repository", {
    when() {
        call("mantle.work.ProjectServices.create#Project", { workEffortId: PROJECT, workEffortName: "Git Project" })
        taskOne = call("mantle.work.TaskServices.create#Task", { rootWorkEffortId: PROJECT, workEffortName: "Log in",
            statusId: "WeInProgress" }).workEffortId
        taskTwo = call("mantle.work.TaskServices.create#Task", { rootWorkEffortId: PROJECT, workEffortName: "Log out",
            statusId: "WeInPlanning" }).workEffortId
        taskThree = call("mantle.work.TaskServices.create#Task", { rootWorkEffortId: PROJECT, workEffortName: "Help page" })
            .workEffortId
        repositoryId = call("mantle.work.GitServices.create#ProjectRepository", { workEffortId: PROJECT,
            repositoryKind: "db" }).repositoryId
        return { projectIds: Array.from(call("mantle.work.GitServices.get#RepositoryProjects", { repositoryId }).projectIdList) }
    },
    then({ projectIds }) {
        repositoryId == "gitp"
        taskOne.startsWith(PROJECT + "-")
        countOf("mantle.work.effort.WorkEffortGitRepository", { workEffortId: PROJECT, repositoryId }) == 1
        projectIds == [PROJECT]
    },
})

feature("a commit message and a Task trailer link tasks", {
    when() {
        const first = commitFiles(`Log in with a token for ${taskOne}\n\nAlso UTF-8 and ${PROJECT}-NOPE are not tasks.\n\nTask: ${taskThree}`,
            { "src/login.js": "login()\n" })
        return { first, links: commitLinks() }
    },
    then({ first, links }) {
        failures() == []
        links.map((link) => link.workEffortId) == [taskOne, taskThree].sort()
        links.find((link) => link.workEffortId == taskOne).commitId == first
        links.find((link) => link.workEffortId == taskOne).linkSourceEnumId == "WglsMessage"
        links.find((link) => link.workEffortId == taskOne).summary == `Log in with a token for ${taskOne}`
        links.find((link) => link.workEffortId == taskOne).refName == "refs/heads/main"
        links.find((link) => link.workEffortId == taskThree).linkSourceEnumId == "WglsTrailer"
    },
})

feature("Fixes and Closes complete their tasks on the default branch", {
    when() {
        commitFiles(`Fixes ${taskOne}: the token expires\n\nCloses ${taskTwo}`, { "src/login.js": "login(token)\n" })
        return { one: workEffort(taskOne), two: workEffort(taskTwo) }
    },
    then({ one, two }) {
        failures() == []
        one.statusId == "WeComplete"
        one.resolutionEnumId == "WerCompleted"
        // the Default status flow goes from In Planning to Complete too
        two.statusId == "WeComplete"
        countOf("mantle.work.effort.WorkEffortGitCommit", { workEffortId: taskOne }) == 2
    },
})

// The rules of a push to the default branch, as the git events run them: signed in as who pushed, with authorization on but for the
// rule's own call. The commit itself is written by the spec's user.
function pushed(account, commitId) {
    event(account, "apply#CommitKeywords", { repositoryId, userId: account.userId, newId: commitId, newCommitIds: [commitId] })
    event(account, "notify#CommitCommands", { repositoryId, userId: account.userId })
}
function event({ username, password }, name, parameters) {
    login(username, password)
    ec.artifactExecution.enableAuthz()
    try {
        ec.service.sync().name("mantle.work.GitServices." + name).parameters(parameters).disableAuthz().call()
    } finally {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
const john = () => ({ userId: ec.user.userId, username: "john.doe" })
const toldOf = (userId) => Array.from(ec.entity.find("moqui.security.user.NotificationMessageByUser").condition({ topic: "CommitCommandRefused", userId })
    .orderBy("notificationMessageId").useCache(false).list(), (row) => JSON.parse(row.messageJson).refusalList.map(({ workEffortId, text }) => workEffortId + ": " + text))

feature("a commit acts once on a task: not again when it is reverted, nor as a rebase makes another commit of it", {
    when() {
        const reopen = () => call("mantle.work.TaskServices.set#TaskStatus", { workEffortId: taskOne, statusId: "WeInProgress" })
        const status = () => workEffort(taskOne).statusId
        reopen()
        // on a branch of its own, and acted on there as if it were the default one
        const first = commitFiles(`Fixed ${taskOne} for good`, { "src/again.js": "again()\n" }, { newBranch: "again" })
        const onBranch = status()
        pushed(john(), first)
        const acted = status()
        reopen()
        commitFiles(`Revert "Fixes ${taskOne}: the token expires"\n\nThis reverts commit ${first}.`, { "src/login.js": "login()\n" })
        const reverted = status()
        const { madeCommitIds } = call("org.moqui.git.GitServices.merge#GitRefs", { repositoryId, source: "again", target: "main", method: "GmmRebase" })
        settle()
        return { onBranch, acted, reverted, rebased: status(), again: !madeCommitIds.includes(first) && countOf("mantle.work.effort.WorkEffortGitCommit",
            { workEffortId: taskOne, repositoryId, commitId: madeCommitIds[0] }) }
    },
    then({ onBranch, acted, reverted, rebased, again }) {
        failures() == []
        [onBranch, acted, reverted, rebased] == ["WeInProgress", "WeComplete", "WeInProgress", "WeInProgress"]
        again == 1
    },
})

feature("a word completes a task only for who pushed it and may change it, in a project whose commits complete tasks; they alone are told", {
    when() {
        const password = "Lantern-quartz-41!"
        const account = (name) => ({ username: `git.${name}`, password, ...call("mantle.party.PartyServices.create#Account", { firstName: name, lastName: "Pusher",
            emailAddress: `git.${name}@test.com`, username: `git.${name}`, newPassword: password, newPasswordVerify: password, loginAfterCreate: false }) })
        // Ann works on this project alone, Ben on the other one too; neither holds an app
        const [ann, ben] = [account("ann"), account("ben")]
        call("mantle.work.ProjectServices.create#Project", { workEffortId: "GITQ", workEffortName: "Another project of the repository", vendorPartyId: "ORG_ZIZI_SERVICES" })
        call("mantle.work.GitServices.add#ProjectRepository", { workEffortId: "GITQ", repositoryId })
        const on = (workEffortId, partyId) => call("create#mantle.work.effort.WorkEffortParty", { workEffortId, partyId, roleTypeId: "Programmer", fromDate: ec.user.nowTimestamp })
        on(PROJECT, ann.partyId); on(PROJECT, ben.partyId); on("GITQ", ben.partyId)
        const task = (root) => call("mantle.work.TaskServices.create#Task", { rootWorkEffortId: root, workEffortName: "Pushed", statusId: "WeInProgress" }).workEffortId
        const [own, off, theirs, merged, selected] = [PROJECT, PROJECT, "GITQ", "GITQ", "GITQ"].map(task)
        const settings = (settingValue) => call("mantle.work.ProjectServices.store#ProjectSetting", { workEffortId: PROJECT, settingTypeEnumId: "WstKeywordComplete", settingValue })
        // the commit is on a branch that is not the default, so the rules leave the word to the push told of below
        const commitId = commitFiles(`Fixes ${own}. Fixes ${theirs}. Fixes GITQ-NOPE`, { "src/both.js": "both()\n" }, { newBranch: "both" })
        const status = (...ids) => ids.map((id) => workEffort(id).statusId)
        pushed(ann, commitId)
        const byAnn = status(own, theirs)
        pushed(ben, commitId)
        const byBen = status(own, theirs)
        settings("N")
        pushed(ann, commitFiles(`Fixes ${off}`, { "src/off.js": "off()\n" }, { newBranch: "off" }))
        call("create#moqui.resource.GitMergeRequest", { mergeRequestId: "GITP_MR0", repositoryId, mergeRequestNum: 1, statusId: "GmrOpen", title: `Closes ${off}` })
        call("mantle.work.GitServices.link#MergeRequestItems", { mergeRequestId: "GITP_MR0" })
        const switchedOff = [...status(off), ec.entity.find("mantle.work.effort.WorkEffortGitMergeRequest").condition({ workEffortId: off, mergeRequestId: "GITP_MR0" }).one().completeOnMerge]
        settings("Y")
        // a merge has the rights of who merged
        call("create#moqui.resource.GitMergeRequest", { mergeRequestId: "GITP_MR", repositoryId, mergeRequestNum: 2, statusId: "GmrMerged", title: "Merged" })
        call("create#mantle.work.effort.WorkEffortGitMergeRequest", { workEffortId: merged, mergeRequestId: "GITP_MR", completeOnMerge: "Y" })
        const mergedBy = (mergedByUserId) => call("update#moqui.resource.GitMergeRequest", { mergeRequestId: "GITP_MR", mergedByUserId })
        // Ben, who may, but found it merged by someone not known; Ann, who may not; then Ben as who merged it
        const byMerge = [[ben, null], [ann, ann.userId], [ben, ben.userId]].flatMap(([account, mergedByUserId]) => {
            mergedBy(mergedByUserId)
            event(account, "handle#MergeRequestEvent", { mergeRequestId: "GITP_MR", action: "merged" })
            return status(merged)
        })
        // an administrator who works in another organization at the moment
        ec.user.setPreference("ACTIVE_ORGANIZATION", "ORG_ZIZI_RETAIL")
        try { pushed(john(), commitFiles(`Fixes ${selected}`, { "src/selected.js": "selected()\n" }, { newBranch: "selected" })) }
        finally { ec.user.setPreference("ACTIVE_ORGANIZATION", null) }
        return { theirs, merged, byAnn, byBen, byMerge, bySelected: status(selected), organization: workEffort(selected).organizationPartyId, switchedOff, told: [ann, ben].map(({ userId }) => toldOf(userId)), others: toldOf(ec.user.userId) }
    },
    then({ theirs, merged, byAnn, byBen, byMerge, bySelected, organization, switchedOff, told, others }) {
        failures() == []
        byAnn == ["WeComplete", "WeInProgress"]
        byBen == ["WeComplete", "WeComplete"]
        byMerge == ["WeInProgress", "WeInProgress", "WeComplete"]
        [organization, bySelected] == ["ORG_ZIZI_SERVICES", ["WeComplete"]]
        switchedOff == ["WeInProgress", "N"]
        // a task that is not there is told as one they may not change
        told[0] == [["GITQ-NOPE", theirs], [merged]].map((ids) => ids.map((id) => `${id}: Work item ${id} is not available, or you may not change it`))
        // of a merge whose merger is not known, Ben, who found it, is told nothing: it is no change of his
        told[1] == [["GITQ-NOPE: Work item GITQ-NOPE is not available, or you may not change it"]]
        others == []
    },
})

feature("each organization has its own words for commits and their statuses, by the item's project", {
    when() {
        const words = ec.resource.script("component://mr-mantle/service/mantle/work/CommitWords.js")
        const ORG = "ORG_ZIZI_SERVICES"
        const refusal = (...args) => {
            ec.transaction.runUseOrBegin(null, "Not saved", () => words.save(ORG, ...args))
            const text = ec.message.getErrorsString().trim()
            ec.message.clearErrors()
            return text
        }
        const before = words.wordsOf(ORG).length
        const saved = [refusal(" Tested ", "WeInTesting"), refusal("fixes", null)]
        const refused = [refusal("no way", "WeComplete"), refusal("ships", "OrderPlaced")]
        const task = (rootWorkEffortId, statusFlowId, statusId) => call("mantle.work.TaskServices.create#Task", { rootWorkEffortId, workEffortName: "Worded", statusFlowId, statusId }).workEffortId
        const mine = task(PROJECT, null, "WeInProgress")
        const theirs = [1, 2, 3].map(() => task("GITQ", "WorkEffortDevelopment", "WeInReview"))
        commitFiles(`Fixes ${mine}, ${theirs[0]}\n\nTested ${theirs[1]} and ${theirs[2]}. Tested ${mine}`, { "src/words.js": "words()\n" })
        const statuses = [mine, ...theirs].map((id) => workEffort(id).statusId)
        ec.entity.find("mantle.work.effort.WorkCommitWord").condition("organizationPartyId", ORG).deleteAll()
        return { before, saved, refused, statuses }
    },
    then({ before, saved, refused, statuses }) {
        failures() == []
        before == 9
        saved == ["", ""]
        refused[0].includes("no way is not a word for commits")
        refused[1].includes("is not a status of a work item")
        // "tested" is no word of the first project, "fixes" none of the other any more
        statuses == ["WeComplete", "WeInReview", "WeInTesting", "WeInTesting"]
    },
})

feature("a pushed commit logs the time it has for an item once, for its author alone, where the organization has commits log time", {
    when() {
        const password = "Lantern-quartz-41!"
        const cara = { username: "git.cara", password, ...call("mantle.party.PartyServices.create#Account", { firstName: "Cara", lastName: "Pusher",
            emailAddress: "Git.Cara@test.com", username: "git.cara", newPassword: password, newPasswordVerify: password, loginAfterCreate: false }) }
        call("create#mantle.work.effort.WorkEffortParty", { workEffortId: "GITQ", partyId: cara.partyId, roleTypeId: "Programmer", fromDate: ec.user.nowTimestamp })
        const item = call("mantle.work.TaskServices.create#Task", { rootWorkEffortId: "GITQ", workEffortName: "Timed", statusId: "WeInProgress", estimatedWorkTime: 8 }).workEffortId
        const conventions = (setting) => call("mantle.work.ProjectPolicyServices.store#ProjectSetting", { organizationPartyId: "ORG_ZIZI_SERVICES", settingTypeId: "ProjConventions", setting })
        const { commit } = call("org.moqui.git.GitServices.get#GitCommit", { repositoryId, commitId: "main", stats: false })
        const at = ec.user.timestampMillis(ec.user.nowTimestamp)
        // the event of a pushed commit of Cara's; each has an id and a second of its own
        let made = 0
        const push = (text, more) => {
            made++
            event(cara, "link#CommitReferences", { repositoryId, userId: cara.userId, source: "push", refName: "refs/heads/timed", commit: { ...commit, commitId: String(made).padStart(40, "a"),
                authorEmail: "git.cara@TEST.com", authorDate: new Date(at + made * 1000), committerEmail: "git.cara@test.com",
                committerDate: new Date(at + made * 1000), message: text, summary: text.split("\n")[0], treeId: String(made), ...more } })
            event(cara, "notify#CommitCommands", { repositoryId, userId: cara.userId })
        }
        const entries = () => Array.from(ec.entity.find("mantle.work.time.TimeEntry").condition("workEffortId", item).orderBy("fromDate,hours").list(),
            ({ partyId, hours, workTypeEnumId, comments }) => [partyId === cara.partyId, Number(String(hours)), workTypeEnumId, comments])
        const text = `${item} @1h30 the form`
        push(text)
        const off = entries()
        conventions({ keywordComplete: "Y", commitTime: "Y", commitWorkType: "WktpProgramming" })
        push(text)
        const same = { authorDate: new Date(at + made * 1000), treeId: String(made) }
        const logged = entries()
        // amended; a merge; a squash made by git; a revert; more than a day; another's commit
        push(text + " again", same)
        push("Merge " + text, { parentIds: ["b".repeat(40), "c".repeat(40)] })
        push("All of it\n\nSquashed commit of the following:\n\n    " + text)
        push(`Revert "${text}"\n\nThis reverts commit ${"a".repeat(40)}.`)
        push(`${item} @25h`)
        push(text, { authorEmail: "git.ann@test.com" })
        // one that names her as its author alone; no time, said as such, and none at all
        push(text, { committerEmail: "git.ann@test.com" })
        push(`${item} @1:75`)
        push(`${item} @0h`)
        const after = entries()
        const loggedNotices = Array.from(ec.entity.find("moqui.security.user.NotificationMessageByUser").condition({ topic: "CommitTimeLogged", userId: cara.userId }).useCache(false).list(),
            (row) => JSON.parse(row.messageJson)).map(({ hours, summary, weekDate }) => [hours, summary, weekDate])
        // Cara's day, not the administrator's: their time zones may differ
        login(cara.username, password)
        const day = ec.l10n.format(new Date(at), "yyyy-MM-dd")
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        // a subject is text; another commit of the same second, which neither says nor holds the same, is another commit
        push(`${item} @1h Vec<String> & a < b`)
        push(`${item} @2h other work`, { authorDate: new Date(at + made * 1000) })
        const more = entries().map(([, hours, , comments]) => [hours, comments]).filter(([hours]) => hours !== 1.5)
        // a submitted week takes no time
        const { timesheetId } = ec.entity.find("mantle.work.time.TimeEntry").condition("workEffortId", item).one()
        call("update#mantle.work.time.Timesheet", { timesheetId, statusId: "TmshCompleted" })
        push(`${item} @2h`)
        const locked = entries()
        conventions({})
        return { item, off, logged, after, more, loggedNotices, day, locked: locked.length, told: toldOf(cara.userId).flat() }
    },
    then({ item, off, logged, after, more, loggedNotices, day, locked, told }) {
        off == []
        logged == [[true, 1.5, "WktpProgramming", `${item} @1h30 the form`]]
        after == logged
        loggedNotices == [["1.5", `${item} 1.5 h`, day]]
        more == [[1, `${item} @1h Vec<String> & a < b`], [2, `${item} @2h other work`]]
        locked == 3
        told.length == 5
        told[0] == `${item}: 25 h on ${item} not logged: Hours are more than 0 and at most 24`
        told[1] == `${item}: 1.5 h on ${item} not logged: its author, git.ann@test.com, did not push it`
        told[2] == `${item}: 1.5 h on ${item} not logged: git.ann@test.com, who committed it, did not push it`
        told[3] == `${item}: @1:75 on ${item} not logged: it is no time (as @2h, @1h30, @90m or @1:30)`
        told[4] == `${item}: 2 h on ${item} not logged: This week is submitted: return or reopen it to change its time`
    },
})

feature("a word in an agent's push or merge moves nothing, and the user it works for is told; one item refused does not undo a merge", {
    when() {
        const task = (name, more) => call("mantle.work.TaskServices.create#Task", { rootWorkEffortId: PROJECT, workEffortName: name, statusId: "WeInProgress", ...more }).workEffortId
        const [byAgent, blocked, merged] = ["By an agent", "Blocked", "Merged"].map((name) => task(name))
        task("Open", { parentWorkEffortId: blocked })
        const updateOf = () => ec.entity.find("moqui.resource.GitUpdate").condition("repositoryId", repositoryId).orderBy("-updateId").limit(1).useCache(false).list()[0]
        // the session of an agent's run, whose user turned a tool off
        const asAgent = (body) => withWithheld({ tools: ["request_create"] }, body)
        const before = toldOf(ec.user.userId).length
        asAgent(() => commitFiles(`Fixes ${byAgent}`, { "src/agent.js": "agent()\n" }))
        const update = updateOf()
        const merge = (name, run) => {
            commitFiles("A page", { [`docs/${name}.md`]: name + "\n" }, { newBranch: name })
            const { mergeRequestId } = call("org.moqui.git.GitReviewServices.create#MergeRequest", { repositoryId, sourceRef: name, targetRef: "main", title: name,
                description: `Closes ${blocked}, closes ${merged}` })
            // under an app's screen, as an agent's tool acts: a narrowed session has nothing of the spec's own grants
            run(() => {
                ec.artifactExecution.push("component://tools/screen/System.xml", "AT_XML_SCREEN", "AUTHZA_ALL", true)
                try { call("org.moqui.git.GitReviewServices.merge#MergeRequest", { mergeRequestId }) } finally { ec.artifactExecution.pop() }
            })
            settle()
            return ec.entity.find("moqui.resource.GitMergeRequest").condition("mergeRequestId", mergeRequestId).useCache(false).one().statusId
        }
        const status = () => [byAgent, blocked, merged].map((id) => workEffort(id).statusId)
        const agentMerge = merge("byagent", asAgent)
        const afterAgent = status()
        const ownMerge = merge("byperson", (run) => run())
        const after = status()
        // one that a push merges has who pushed as who merged it
        const byPush = task("By a push")
        commitFiles("A page", { "docs/bypush.md": "by push\n" }, { newBranch: "bypush" })
        const open = call("org.moqui.git.GitReviewServices.create#MergeRequest", { repositoryId, sourceRef: "bypush", targetRef: "main", title: `Closes ${byPush}` })
        call("org.moqui.git.GitServices.merge#GitRefs", { repositoryId, source: "bypush", target: "main" })
        settle()
        const { mergedByUserId } = ec.entity.find("moqui.resource.GitMergeRequest").condition("mergeRequestId", open.mergeRequestId).useCache(false).one()
        return { pushed: [mergedByUserId === ec.user.userId, workEffort(byPush).statusId], byAgent, blocked, merged, agents: [update.agentId, updateOf().agentId], merges: [agentMerge, ownMerge], afterAgent, after,
            told: toldOf(ec.user.userId).slice(before) }
    },
    then({ pushed, byAgent, blocked, merged, agents, merges, afterAgent, after, told }) {
        failures() == []
        agents == ["_NA_", null]
        merges == ["GmrMerged", "GmrMerged"]
        pushed == [true, "WeComplete"]
        afterAgent == ["WeInProgress", "WeInProgress", "WeInProgress"]
        after == ["WeInProgress", "WeInProgress", "WeComplete"]
        told.length == 3
        told[0] == [`${byAgent}: An agent made this change, so ${byAgent} is left as it is: change its status yourself`]
        told[1].map((line) => line.split(":")[0]).sort() == [blocked, merged].sort()
        told[2].length == 1
        told[2][0].includes(`${blocked} cannot be completed yet`)
    },
})

feature("a merge is of who pushed it, whoever's event finds it, and one who may not sign in then changes nothing, and is told", {
    when() {
        const password = "Lantern-quartz-41!"
        const account = (name, ...projects) => {
            const made = { username: `git.${name}`, password, ...call("mantle.party.PartyServices.create#Account", { firstName: name, lastName: "Merger", emailAddress: `git.${name}@test.com`,
                username: `git.${name}`, newPassword: password, newPasswordVerify: password, loginAfterCreate: false }) }
            for (const workEffortId of projects)
                call("create#mantle.work.effort.WorkEffortParty", { workEffortId, partyId: made.partyId, roleTypeId: "Programmer", fromDate: ec.user.nowTimestamp })
            return made
        }
        // Dan works on the one project, Eva on the other too
        const [dan, eva] = [account("dan", PROJECT), account("eva", PROJECT, "GITQ")]
        const by = ({ username }, body) => { login(username, password); ec.artifactExecution.disableAuthz(); try { return body() } finally { login("john.doe"); ec.artifactExecution.disableAuthz() } }
        const task = (root) => call("mantle.work.TaskServices.create#Task", { rootWorkEffortId: root, workEffortName: "Merged", statusId: "WeInProgress" }).workEffortId
        // a merge request, Dan's when not said, for an item of the other project, on a branch of its own
        const open = (name, item, who = dan) => {
            commitFiles("Work", { [`merge/${name}.txt`]: name + "\n" }, { newBranch: name })
            return by(who, () => call("org.moqui.git.GitReviewServices.create#MergeRequest", { repositoryId, sourceRef: name, targetRef: "main", title: `Closes ${item}` })).mergeRequestId
        }
        const push = (who, name) => by(who, () => call("org.moqui.git.GitServices.merge#GitRefs", { repositoryId, source: name, target: "main" }))
        const typo = (who, name) => by(who, () => call("org.moqui.git.GitServices.commit#GitFiles", { repositoryId, message: "Typo", fileMap: { [`merge/${name}.md`]: "typo\n" } }))
        // the changes are made together, so the events of the first run when the last is there
        const together = (body) => { ec.transaction.runRequireNew(60, "Not pushed", body); settle() }
        const mergerOf = (mergeRequestId) => {
            const { statusId, mergedByUserId, mergeUpdateId } = ec.entity.find("moqui.resource.GitMergeRequest").condition("mergeRequestId", mergeRequestId).useCache(false).one()
            return [statusId, { [dan.userId]: "Dan", [eva.userId]: "Eva" }[mergedByUserId] || null, !!mergeUpdateId]
        }
        const run = (name, body, who) => {
            const item = task("GITQ")
            const mergeRequestId = open(name, item, who)
            together(() => body(name, mergeRequestId, item))
            return [workEffort(item).statusId, ...mergerOf(mergeRequestId)]
        }
        const disabled = (who, value) => call("update#moqui.security.UserAccount", { userId: who.userId, disabled: value })
        const raced = run("raced", (name) => { typo(eva, name); push(dan, name) })
        const honest = run("honest", (name) => { typo(dan, name); push(eva, name) }, eva)
        // Dan's, or with a text that he changed last, which Eva pushes without its page, and which she merges on it
        const byPush = run("bypusheva", (name) => push(eva, name))
        const retitle = (mergeRequestId, title) => call("org.moqui.git.GitReviewServices.update#MergeRequest", { mergeRequestId, title })
        const edited = run("edited", (name, mergeRequestId, item) => { by(eva, () => retitle(mergeRequestId, "Tidy")); by(dan, () => retitle(mergeRequestId, `Fixes ${item}`)); push(eva, name) }, eva)
        const onPage = run("onpage", (name, mergeRequestId) => by(eva, () => call("org.moqui.git.GitReviewServices.merge#MergeRequest", { mergeRequestId })))
        const before = toldOf(dan.userId).length
        const absent = run("absent", (name) => { push(dan, name); disabled(dan, "Y") })
        disabled(dan, "N")
        // a word of a person who may not sign in is none's either
        const item = task("GITQ")
        together(() => { by(eva, () => call("org.moqui.git.GitServices.commit#GitFiles", { repositoryId, message: `Fixes ${item}`, fileMap: { "merge/word.txt": "word\n" } })); disabled(eva, "Y") })
        disabled(eva, "N")
        // run by a person's own code, the services of the events do nothing
        const refused = by(eva, () => {
            ec.artifactExecution.enableAuthz()
            return ["complete#MergeRequestItems", "move#MergeRequestItemsToReview"].map((name) => {
                ec.service.sync().name("mantle.work.GitServices." + name).parameters({ mergeRequestId: "GITP_MR", pass: "guessed" }).call()
                const text = ec.message.getErrorsString().trim()
                ec.message.clearErrors()
                return text
            })
        })
        return { raced, honest, byPush, edited, onPage, absent, word: workEffort(item).statusId, refused, toldDan: toldOf(dan.userId).slice(before).flat(), toldEva: toldOf(eva.userId).flat() }
    },
    then({ raced, honest, byPush, edited, onPage, absent, word, refused, toldDan, toldEva }) {
        failures() == []
        raced == ["WeInProgress", "GmrMerged", "Dan", true]
        honest == ["WeComplete", "GmrMerged", "Eva", true]
        byPush == ["WeInProgress", "GmrMerged", "Eva", true]
        edited == ["WeInProgress", "GmrMerged", "Eva", true]
        onPage == ["WeComplete", "GmrMerged", "Eva", false]
        absent == ["WeInProgress", "GmrMerged", "Dan", true]
        toldDan.length == 1
        toldDan[0].includes("Who merged the merge request may not sign in now")
        word == "WeInProgress"
        toldEva.length == 3
        toldEva.slice(0, 2).every((text) => text.includes("who named the item there may not change it")) == true
        toldEva[2].includes("may not sign in now")
        refused.every((text) => text.includes("Only Git events can dispatch this operation")) == true
    },
})

feature("the same commit in two repositories logs its time once, and a run again after its rule was taken back finds that it did", {
    when() {
        const { userId, emailAddress } = ec.entity.find("moqui.security.UserAccount").condition("username", "john.doe").one()
        const other = call("mantle.work.GitServices.create#ProjectRepository", { workEffortId: "GITQ", repositoryKind: "db", repositoryId: "gitq2" }).repositoryId
        const conventions = (setting) => call("mantle.work.ProjectPolicyServices.store#ProjectSetting", { organizationPartyId: "ORG_ZIZI_SERVICES", settingTypeId: "ProjConventions", setting })
        const item = call("mantle.work.TaskServices.create#Task", { rootWorkEffortId: "GITQ", workEffortName: "Once", statusId: "WeInProgress" }).workEffortId
        const now = new Date(ec.user.timestampMillis(ec.user.nowTimestamp) + 1000)
        const commit = { commitId: "d".repeat(40), treeId: "t", parentIds: [], authorName: "J", authorEmail: emailAddress, committerEmail: emailAddress, authorDate: now, committerDate: now,
            message: `${item} @1h once`, summary: `${item} @1h once` }
        const push = (repository) => event(john(), "link#CommitReferences", { repositoryId: repository, userId, source: "push", refName: "refs/heads/main", commit })
        const entries = () => countOf("mantle.work.time.TimeEntry", { workEffortId: item })
        conventions({ keywordComplete: "Y", commitTime: "Y" })
        // the rule's transaction is taken back after the time was logged, as by a crash
        try { ec.transaction.runRequireNew(60, "Taken back", () => { push(repositoryId); throw new Error("crash") }) } catch (err) { ec.message.clearErrors() }
        const first = entries()
        const marked = ec.entity.find("mantle.work.effort.WorkEffortGitCommit").condition({ workEffortId: item, repositoryId, commitId: commit.commitId }).one()?.timeEntryId != null
        push(repositoryId)
        push(other)
        conventions({})
        return { first, marked, after: entries() }
    },
    then({ first, marked, after }) {
        [first, marked, after] == [1, true, 1]
    },
})

feature("a commit linked by hand by an ID prefix, and one that is not there", {
    when() {
        const head = call("org.moqui.git.GitServices.get#GitLog", { repositoryId, limit: 1 }).commitList[0].commitId
        call("mantle.work.GitServices.add#TaskCommit", { workEffortId: taskThree, repositoryId, commitId: head.substring(0, 8) })
        let error = ""
        try {
            call("mantle.work.GitServices.add#TaskCommit", { workEffortId: taskThree, repositoryId, commitId: "deadbeef" })
        } catch (e) { error = String(e.message) }
        ec.message.clearErrors()
        return { head, error }
    },
    then({ head, error }) {
        ec.entity.find("mantle.work.effort.WorkEffortGitCommit")
            .condition({ workEffortId: taskThree, repositoryId, commitId: head }).one().linkSourceEnumId == "WglsExplicit"
        error.includes("No commit deadbeef")
    },
})

feature("branch and tag names link to their task or project", {
    when() {
        const head = call("org.moqui.git.GitServices.get#GitLog", { repositoryId, limit: 1 }).commitList[0].commitId
        // what the ref-update and tag rules call for a branch or tag a push creates
        for (const refName of [`refs/heads/${taskThree}-help-text`, `refs/tags/${PROJECT}/v1.0`, `refs/tags/${taskTwo}/done`]) {
            call("mantle.work.GitServices.link#RefByName", { repositoryId, refName, newId: head,
                tag: refName.startsWith("refs/tags/") ? { commitId: head, annotated: false } : null })
        }
        call("mantle.work.GitServices.link#RefByName", { repositoryId, refName: "refs/heads/feature/nothing-here", newId: head })
        const refs = Array.from(ec.entity.find("mantle.work.effort.WorkEffortGitRef").condition("repositoryId", repositoryId)
            .orderBy("refName").list()).map((ref) => [ref.workEffortId, ref.refName, ref.linkSourceEnumId])
        call("mantle.work.GitServices.close#RefLinks", { repositoryId, refName: `refs/heads/${taskThree}-help-text` })
        const closed = ec.entity.find("mantle.work.effort.WorkEffortGitRef")
            .condition({ workEffortId: taskThree, repositoryId, refName: `refs/heads/${taskThree}-help-text` }).one()
        return { refs, closed }
    },
    then({ refs, closed }) {
        // by ref name: '-' sorts before '/'
        refs == [
            [taskThree, `refs/heads/${taskThree}-help-text`, "WglsBranchName"],
            [taskTwo, `refs/tags/${taskTwo}/done`, "WglsTagName"],
            [PROJECT, `refs/tags/${PROJECT}/v1.0`, "WglsTagName"],
        ]
        closed.thruDate != null
    },
})

feature("an inherited service grant cannot impersonate a Git branch deletion", {
    when() {
        const refName = `refs/tags/${taskTwo}/done`
        let refusal = ""
        ec.artifactExecution.enableAuthz()
        ec.artifactExecution.push("component://tools/screen/System.xml", "AT_XML_SCREEN", "AUTHZA_ALL", true)
        try {
            call("mantle.work.GitServices.close#RefLinks", {repositoryId, refName})
            refusal = ec.message.getErrorsString()
        } catch (error) {
            refusal = String(error.message || error)
        } finally {
            ec.message.clearErrors()
            ec.artifactExecution.pop()
            ec.artifactExecution.disableAuthz()
        }
        const ref = ec.entity.find("mantle.work.effort.WorkEffortGitRef").condition({repositoryId, refName}).one()
        return {refusal, ref}
    },
    then({refusal, ref}) {
        refusal.includes("Only Git events")
        ref.thruDate == null
    },
})

feature("the members of a project may use its repositories", {
    when() {
        const account = call("mantle.party.PartyServices.create#Account", { firstName: "Git", lastName: "Member",
            emailAddress: "git.member@test.com", username: "git.member", newPassword: "Lantern-quartz-41!",
            newPasswordVerify: "Lantern-quartz-41!", loginAfterCreate: false })
        const check = (action) => call("mantle.work.GitServices.check#GitRepositoryAuthz", { userId: account.userId,
            authzActionEnumId: action, artifactName: repositoryId }).authzTypeEnumId
        const before = check("AUTHZA_VIEW")
        call("create#mantle.work.effort.WorkEffortParty", { workEffortId: PROJECT, partyId: account.partyId,
            roleTypeId: "Assignee", fromDate: ec.user.nowTimestamp })
        return { before, view: check("AUTHZA_VIEW"), update: check("AUTHZA_UPDATE"), del: check("AUTHZA_DELETE") }
    },
    then({ before, view, update, del }) {
        before == "AUTHZT_NONE"
        view == "AUTHZT_ALLOW"
        update == "AUTHZT_ALLOW"
        del == "AUTHZT_NONE"
    },
})

feature("unlinking then relinking a repository or ref preserves both periods", {
    when() {
        const project = {workEffortId: PROJECT, repositoryId}
        const git = "mantle.work.GitServices."
        const first = call(git + "add#ProjectRepository", project)
        call(git + "remove#ProjectRepository", {...project, workEffortGitRepositoryId: first.workEffortGitRepositoryId})
        const gap = countOf("mantle.work.effort.WorkEffortGitRepository", {...project, thruDate: null})
        const second = call(git + "add#ProjectRepository", project)
        const branch = {workEffortId: taskOne, repositoryId, refName: "refs/heads/recreated"}
        const refs = () => Array.from(ec.entity.find("mantle.work.effort.WorkEffortGitRef").condition(branch).list())
        call(git + "store#WorkEffortRef", {...branch, objectId: "old"})
        call(git + "remove#WorkEffortRef", {...branch, workEffortGitRefId: refs()[0].workEffortGitRefId})
        call(git + "store#WorkEffortRef", {...branch, objectId: "new"})
        return {first, second, gap, links: countOf("mantle.work.effort.WorkEffortGitRepository", project), history: refs()}
    },
    then({first, second, gap, links, history}) {
        first.workEffortGitRepositoryId != second.workEffortGitRepositoryId
        gap == 0
        links == 2
        history.length == 2
        history.find(link => link.objectId == "old").thruDate != null
        history.find(link => link.objectId == "new").thruDate == null
    },
})
