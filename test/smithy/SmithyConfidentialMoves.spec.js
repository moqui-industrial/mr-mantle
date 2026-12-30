// Where the task of a confidential issue is (mr-pass plan/design-smithy.md §8.3; ConfidentialTask.js): in its repository's project
// for them and nowhere else as long as the issue is confidential, whatever writes the task, the issue or the repository, also when it
// is moved at the moment the issue is marked; and one who may not know of the issue is told nothing of it. Who finds that work is
// in SmithyConfidentialWork.spec.js. Spec-local site, accounts and repositories.
// Run: ./moq test mr-mantle --spec SmithyConfidentialMoves
const lib = ec.resource.script("component://mr-mantle/test/smithy/SmithySpecLib.js")
const {make} = lib
const SITE = "SCM_SITE"
const WORK = "mantle.work.effort.WorkEffort"
const M = "mantle.smithy."
const ids = {}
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
// the code of a refusal, before its colon; the whole text of any other error, and nothing for none
const codeOf = message => {
    const text = String(message || "").replace(/^(?:Error: )+/, "")
    return (/^([A-Z_]{4,}): /.exec(text) || [null, text])[1]
}
const said = work => {
    try {
        work()
        return ""
    } catch (error) {
        return codeOf(error.message)
    }
}
const moved = (username, name, parameters) => codeOf(lib.service(username, name, parameters).message)
const file = (username, repositoryId, title, confidential) => {
    lib.settled(SITE, username)
    const out = lib.file(username, SITE, repositoryId, title, {confidential})
    if (out.kind) throw new Error("Not filed: " + out.message)
    return out
}
const setConfidential = (repositoryId, issueNumber, confidential) =>
    lib.op("SCM_STAFF", SITE, "setIssueConfidential", {
        repositoryId,
        issueNumber,
        confidential,
        expectedRevision: Number(lib.row(M + "SmithyIssue", {repositoryId, issueNumber}).revision)
    })

spec({
    requires: ["git"],
    setupSpec() {
        login(lib.OPERATOR)
        lib.site(SITE)
        Object.assign(ids, lib.tracker(SITE, "SCM", "scmtrack"))
        for (const name of ["STAFF", "MANAGER"]) lib.account(SITE, "SCM_" + name, {internal: true, handle: "scm" + name.toLowerCase()})
        lib.role(SITE, {groupId: ids.groupId}, "SCM_STAFF", "SmrOwner")
        file("SCM_AUTHOR", ids.repositoryId, "A hole", true)
        file("SCM_AUTHOR", ids.repositoryId, "An open one", false)
        ids.secret = taskOf(ids.repositoryId, 1)
        ids.open = taskOf(ids.repositoryId, 2)
        ids.companion = lib.row(M + "SmithyRepository", {repositoryId: ids.repositoryId}).confidentialWorkEffortId
        // a step of the hidden task, and a task of no issue in the same project, whose manager is no Owner of the repository
        task("SCM_STEP", ids.companion, {parentWorkEffortId: ids.secret})
        task("SCM_PLAIN", ids.companion)
        for (const id of [ids.projectId, ids.companion]) on(id, "SCM_MANAGER", "Manager")
    }
})
feature("a confidential issue's task stays in its project until the issue is public, and one who moves the task above is told nothing of it", {
    when() {
        const secret = ids.secret
        const update = (workEffortId, fields, username = "SCM_STAFF") =>
            moved(username, "mantle.work.TaskServices.update#Task", {workEffortId, ...fields})
        const stays = {
            elsewhere: [update(secret, {rootWorkEffortId: ids.projectId}), projectOf(secret) === ids.companion],
            nowhere: [update(secret, {rootWorkEffortId: ""}), projectOf(secret) === ids.companion]
        }
        // one who began to move it before it was marked gets as far as the rule, which answers as for a task that is not there
        const answer = lib.service("SCM_MANAGER", "update#" + WORK, {workEffortId: secret, rootWorkEffortId: ids.projectId}).message
        stays.unknown = [answer === `RECORD_UNAVAILABLE: Task ${secret} is not available`, projectOf(secret) === ids.companion]
        // under a plain task, which a manager who may not know of the issue moves with what else is under it
        task("SCM_ALONG", ids.companion, {parentWorkEffortId: "SCM_PLAIN"})
        const under = update(secret, {parentWorkEffortId: "SCM_PLAIN"})
        const above = update("SCM_PLAIN", {rootWorkEffortId: ids.projectId}, "SCM_MANAGER")
        const at = ["SCM_PLAIN", "SCM_ALONG", secret, "SCM_STEP"].map(id => (projectOf(id) === ids.companion ? "stays" : "moved"))
        const parentOf = workEffortId => lib.row(WORK, {workEffortId}).parentWorkEffortId
        const parents = [parentOf(secret) === null, parentOf("SCM_STEP") === secret]
        update("SCM_PLAIN", {rootWorkEffortId: ids.companion})
        // work of no issue, and a public issue's task, move as before
        const free = [update("SCM_STEP", {parentWorkEffortId: "", rootWorkEffortId: ids.projectId}), projectOf("SCM_STEP") === ids.projectId]
        const made = setConfidential(ids.repositoryId, 1, false)
        const opened = [made.kind || "", projectOf(secret) === ids.projectId]
        const back = setConfidential(ids.repositoryId, 1, true)
        const closed = [back.kind || "", projectOf(secret) === ids.companion]
        return {stays, under, above, at, parents, free, opened, closed}
    },
    then({stays, under, above, at, parents, free, opened, closed}) {
        stays.elsewhere.join() == "CONFIDENTIAL_ISSUE,true"
        stays.nowhere.join() == "CONFIDENTIAL_ISSUE,true"
        stays.unknown.join() == "true,true"
        under == ""
        above == ""
        at.join() == "moved,moved,stays,stays"
        // it is under no task of another project, and its own step is still under it
        parents.join() == "true,true"
        free.join() == ",true"
        opened.join() == ",true"
        closed.join() == ",true"
    }
})
feature("no write leaves a confidential issue's task outside its project: a new issue, one marked, another project of the repository", {
    when() {
        const key = {repositoryId: ids.repositoryId, issueNumber: 90}
        task("SCM_ROW", ids.projectId)
        const made = fields => said(() => make(M + "SmithyIssue", {...key, siteId: SITE, workEffortId: "SCM_ROW", ...fields}))
        const elsewhere = made({confidential: "Y"})
        const open = made({confidential: "N"})
        const marked = said(() => lib.set(M + "SmithyIssue", key, {confidential: "Y"}))
        const other = made({confidential: "Y", issueNumber: 91, workEffortId: "SCM_LATER"})
        const later = said(() => task("SCM_LATER", ids.projectId))
        const there = said(() => task("SCM_LATER", ids.companion))
        // a repository that has no such project yet
        const bare = lib.createRepository(lib.OPERATOR, {siteId: SITE, groupId: ids.groupId, slug: "bare", visibility: "public"}).repositoryId
        const none = made({confidential: "Y", repositoryId: bare, workEffortId: "SCM_BARE"})
        const project = said(() => lib.set(M + "SmithyRepository", {repositoryId: ids.repositoryId}, {confidentialWorkEffortId: null}))
        // what goes on after an error is asked too
        const late = work =>
            said(() => {
                ec.message.addError("An error before")
                try {
                    work()
                } finally {
                    ec.message.clearErrors()
                }
            })
        const pending = [
            late(() => lib.set(WORK, {workEffortId: ids.secret}, {rootWorkEffortId: ids.projectId})),
            late(() => lib.set(M + "SmithyIssue", key, {confidential: "Y"})),
            late(() => lib.set(M + "SmithyRepository", {repositoryId: ids.repositoryId}, {confidentialWorkEffortId: null}))
        ]
        return {elsewhere, open, marked, other, later, there, none, project, pending}
    },
    then({elsewhere, open, marked, other, later, there, none, project, pending}) {
        elsewhere == "CONFIDENTIAL_ISSUE"
        open == ""
        marked == "CONFIDENTIAL_ISSUE"
        // the issue's row before its task, as one is filed
        other == ""
        later == "CONFIDENTIAL_ISSUE"
        there == ""
        none == "CONFIDENTIAL_ISSUE"
        project == "CONFIDENTIAL_ISSUE"
        pending.join() == "CONFIDENTIAL_ISSUE,CONFIDENTIAL_ISSUE,CONFIDENTIAL_ISSUE"
    }
})
feature("a new task with the id of a hidden one is refused as with any id that is taken", {
    when() {
        const answers = ["create#" + WORK, "mantle.work.TaskServices.create#Task"].map(name =>
            [ids.secret, ids.open].map(workEffortId =>
                lib
                    .service("SCM_MANAGER", name, {
                        workEffortId,
                        workEffortTypeEnumId: "WetTask",
                        workEffortName: "Mine",
                        statusId: "WeInPlanning",
                        rootWorkEffortId: ids.projectId
                    })
                    .message.replaceAll(workEffortId, "the id")
            )
        )
        return {same: answers.map(([hidden, open]) => !!hidden && hidden === open), stays: projectOf(ids.secret) === ids.companion}
    },
    then({same, stays}) {
        same.join() == "true,true"
        stays == true
    }
})
feature("of a move and a mark at one time the later waits, and the task is in the Owners' project after both, by every way to move it", {
    when() {
        const postgres = ec.entity.getDatabaseConfName(WORK) === "postgres"
        // who waits for a row, and whether they have locked one of a task: then the two could wait for each other
        const waiting = `SELECT count(DISTINCT w.pid), count(t.pid) FROM pg_locks w JOIN pg_stat_activity a ON a.pid = w.pid
            LEFT JOIN pg_locks t ON t.pid = w.pid AND t.relation = 'work_effort'::regclass AND t.mode IN ('RowShareLock', 'RowExclusiveLock')
            WHERE NOT w.granted AND a.datname = current_database()`
        // first, in a transaction that is over when the second waits for it, which is asked for by another user on another thread
        const atOnce = (first, [username, name, parameters]) => {
            let answer, second, waits
            ec.transaction.runRequireNew(60, "The first was not done", () => {
                answer = first()
                second = lib.as(username, () => ec.service.async().name(name).parameters(parameters).disableAuthz().callFuture())
                for (let i = 0; i < (postgres ? 500 : 40) && !waits; i++, sleep(10)) {
                    const [count, locked] = postgres ? ec.entity.runSqlStatement("transactional", waiting, 1).records[0] : [0, 0]
                    if (Number(count)) waits = Number(locked) ? "waits with a task" : "waits"
                }
            })
            // a worker's refusal is in the log alone; a mark answers with its own
            return [answer, second.get()?.result?.error?.message || "", postgres ? waits : "waits"]
        }
        const marks = issueNumber => ({
            repositoryId: ids.repositoryId,
            issueNumber,
            confidential: true,
            expectedRevision: Number(lib.row(M + "SmithyIssue", {repositoryId: ids.repositoryId, issueNumber}).revision)
        })
        // a project with an organization, which the task takes: the rule of organizations locks its row
        for (const [workEffortId, organizationPartyId] of [["SCM_OTHER", null], ["SCM_ORG", "ORG_ZIZI_SERVICES"]]) {
            make(WORK, {
                workEffortId,
                workEffortTypeEnumId: "WetProject",
                workEffortName: workEffortId,
                statusId: "WeInProgress",
                visibilityEnumId: "WevWorkGroup",
                organizationPartyId
            })
            on(workEffortId, "SCM_MANAGER", "Manager")
        }
        // with a field rule in some flow update#Task locks each task that it changes
        make("moqui.basic.StatusFlow", {statusFlowId: "SCM_FLOW", statusTypeId: "WorkEffort", description: "Ruled"})
        make(WORK.replace("WorkEffort", "WorkFlow"), {statusFlowId: "SCM_FLOW"})
        make(WORK.replace("WorkEffort", "WorkFieldRule"), {
            workFieldRuleId: "SCM_RULE",
            statusFlowId: "SCM_FLOW",
            statusId: "WeComplete",
            fieldName: "description",
            ruleEnumId: "WfrRequired"
        })
        const ways = {
            task: "mantle.work.TaskServices.update#Task",
            above: "mantle.work.TaskServices.update#Task",
            work: "mantle.work.WorkEffortServices.update#WorkEffort",
            update: "update#" + WORK,
            store: "store#" + WORK
        }
        const marking = "mantle.smithy.SmithyIssueServices.set#IssueConfidential"
        // a worker asks again whether its user may call the service
        const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
        lib.privileged(() => grants.services("ALL_USERS", [...new Set(Object.values(ways)), marking], []))
        const out = {}
        for (const [way, name] of Object.entries(ways))
            for (const markFirst of [true, false]) {
                const {issueNumber} = file("SCM_AUTHOR", ids.repositoryId, `Open ${way} ${markFirst}`, false)
                const workEffortId = taskOf(ids.repositoryId, issueNumber)
                const above = `SCM_ABOVE_${markFirst}`
                if (way === "above") {
                    task(above, ids.projectId)
                    lib.set(WORK, {workEffortId}, {parentWorkEffortId: above})
                }
                const move = {workEffortId: way === "above" ? above : workEffortId, rootWorkEffortId: markFirst ? "SCM_ORG" : "SCM_OTHER"}
                const mark = marks(issueNumber)
                const told = markFirst
                    ? atOnce(() => lib.op("SCM_STAFF", SITE, "setIssueConfidential", mark).message || "", ["SCM_MANAGER", name, move])
                    : atOnce(
                          () => moved("SCM_MANAGER", name, move),
                          ["SCM_STAFF", marking, {input: {siteId: SITE, ...mark}}]
                      )
                const {confidential} = lib.row(M + "SmithyIssue", {repositoryId: ids.repositoryId, issueNumber})
                out[way + (markFirst ? ", marked first" : ", moved first")] = [
                    ...told,
                    confidential,
                    projectOf(workEffortId) === ids.companion,
                    way !== "above" || projectOf(above) === move.rootWorkEffortId
                ].join()
            }
        return {out}
    },
    then({out}) {
        Object.keys(out).length == 10
        Object.entries(out).filter(([, found]) => found !== ",,waits,Y,true,true").join(" | ") == ""
    }
})
