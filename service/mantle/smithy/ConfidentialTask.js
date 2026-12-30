/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * Where the task of a confidential issue is (mr-pass plan/design-smithy.md §8.3): in its repository's project for them
 * (SmithyRepository.confidentialWorkEffortId, SmithyIssues.js confidentialProject), and nowhere else as long as the issue is
 * confidential. The filters of work hide it by that project (work/WorkScope.js notHidden) and read no issue: once a repository has its
 * project, which its first confidential issue makes, nobody can tell from theirs when another is made. So Smithy.eecas.xml asks here
 * at each write of a task, an issue and a repository, whatever makes it. An Owner makes the issue public first, which moves its task
 * (SmithyIssues.js moveTask).
 *
 * A move and a mark at the same moment wait for each other by the issue's row, which each locks before it writes a task's: the
 * mark in issueFor, a move in beforeMove or, where nothing asked it, in beforeWrite and the rule. Only a row read with a lock is as
 * it is now: in a transaction that holds its writes a find that is repeated gives its first answer (mr-moqui docs/logic/Services.md). */
const {find, one, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const [WORK, ISSUE, REPOSITORY] = ["mantle.work.effort.WorkEffort", "mantle.smithy.SmithyIssue", "mantle.smithy.SmithyRepository"]
const MARKING = "ConfidentialTask|marking"
const MOST = 500
const isConfidential = issue => issue?.confidential === "Y"
const projectFor = repositoryId => one(REPOSITORY, {repositoryId})?.confidentialWorkEffortId || null
/* The issues of tasks, locked until the transaction is over, in the order of the tasks' ids. */
function lock(workEffortIds) {
    const ids = Array.from(new Set(workEffortIds)).sort()
    const issues = []
    for (let start = 0; start < ids.length; start += MOST)
        issues.push(
            ...find(ISSUE)
                .condition("workEffortId", "in", ids.slice(start, start + MOST))
                .orderBy("workEffortId")
                .useCache(false)
                .forNoKeyUpdate(true)
                .list()
        )
    return issues
}
/* What is under a task that goes to another project: the ids of what goes along, at every depth, and of what stays. The task of
   a confidential issue (hidden) stays in its project with what is under it, and nobody is told: who moves the one above may not
   know of it. */
function walk(workEffortId, hidden) {
    const [along, stays] = [new Set(), new Set()]
    for (let level = [workEffortId]; level.length; ) {
        const children = find(WORK)
            .condition("parentWorkEffortId", "in", level)
            .selectField("workEffortId")
            .orderBy("workEffortId")
            .list()
        level = []
        for (const {workEffortId: id} of children) {
            if (id === workEffortId || along.has(id)) continue
            if (hidden.has(id)) stays.add(id)
            else level.push(id)
        }
        for (const id of level) along.add(id)
    }
    return {along: Array.from(along), stays: Array.from(stays)}
}
function subtree(workEffortId) {
    const [asked, hidden] = [new Set(), new Set()]
    for (;;) {
        const found = walk(workEffortId, hidden)
        const more = [workEffortId, ...found.along].filter(id => !asked.has(id))
        if (!more.length) return found
        for (const id of more) asked.add(id)
        for (const issue of lock(more)) if (isConfidential(issue)) hidden.add(issue.workEffortId)
    }
}
/* Before a service locks or writes the row of a task that it may move: the issues of the task and of what is under it come first. */
function beforeMove(workEffortId, rootWorkEffortId) {
    const row = one(WORK, {workEffortId})
    if (row && (row.rootWorkEffortId || null) !== (rootWorkEffortId || null)) subtree(workEffortId)
}
/* The same for the row of one task, however it is written. */
function beforeWrite(row, original) {
    if ((original.rootWorkEffortId || null) !== (row.rootWorkEffortId || null)) lock([row.workEffortId])
}

/* One whom the task is hidden from, who moves it while it is marked, is told what is said of any task that is not theirs to see. */
function refused(workEffortId) {
    const {userId} = ec.user
    const script = name => ec.resource.script("component://mr-mantle/service/mantle/" + name)
    if (userId && workEffortId && script("smithy/Smithy.js").taskHidden(workEffortId, userId))
        denied("RECORD_UNAVAILABLE", script("work/StatusWords.js").missing(workEffortId))
    denied(
        "CONFIDENTIAL_ISSUE",
        ec.l10n.localize("The task of a confidential issue stays in the project of its repository's Owners; make the issue public to move it")
    )
}
/* Before a task is made (isNew) in a project (null: in none), or goes to it. */
function task(workEffortId, rootWorkEffortId, isNew) {
    const [issue] = lock([workEffortId])
    if (!isConfidential(issue) || (rootWorkEffortId && projectFor(issue.repositoryId) === rootWorkEffortId)) return
    // an id that is taken is refused as every other is, by its key: the answer does not say whose it is
    if (isNew && one(WORK, {workEffortId})) return
    refused(workEffortId)
}
/* Before an issue is confidential: its task is there already, or is not made yet. */
function issue(repositoryId, workEffortId) {
    if (ec.context.sharedMap[MARKING] === workEffortId) return
    if (workEffortId) lock([workEffortId])
    const projectId = projectFor(repositoryId)
    const row = workEffortId ? one(WORK, {workEffortId}) : null
    if (!projectId || (row && row.rootWorkEffortId !== projectId)) refused()
}
/* Before a repository has another project for its confidential issues, or none. */
function repository(repositoryId) {
    if (find(ISSUE, {repositoryId, confidential: "Y"}).count() > 0) refused()
}
/* Runs body, which marks an issue and then moves its task: in that order, so that what follows the move (a notice, an entry of a
   timeline) finds it hidden already. The issue is asked about when both are done. */
function marking(repositoryId, workEffortId, body) {
    ec.context.sharedMap[MARKING] = workEffortId
    try {
        body()
    } finally {
        ec.context.sharedMap[MARKING] = null
    }
    issue(repositoryId, workEffortId)
}
;({subtree, beforeMove, beforeWrite, task, issue, repository, marking})
