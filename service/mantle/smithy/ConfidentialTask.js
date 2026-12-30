/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * Where the task of a confidential issue is (mr-pass plan/design-smithy.md §8.3): in its repository's project for them
 * (SmithyRepository.confidentialWorkEffortId, SmithyIssues.js confidentialProject), and nowhere else as long as the issue is
 * confidential. The filters of work hide it by that project (work/WorkScope.js notHidden) and read no issue, so nobody can tell from
 * theirs when one is made; a task anywhere else would be found. So Smithy.eecas.xml asks here at each write of a task, an issue
 * and a repository, whatever makes it. An Owner makes the issue public first, which moves its task (SmithyIssues.js moveTask). */
const {find, one, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const [ISSUE, REPOSITORY] = ["mantle.smithy.SmithyIssue", "mantle.smithy.SmithyRepository"]
const MARKING = "ConfidentialTask|marking"
// no id is said: who moves the task above a hidden one may be no Owner
const refused = () =>
    denied(
        "CONFIDENTIAL_ISSUE",
        "The task of a confidential issue stays in the project of its repository's Owners; make the issue public to move it"
    )
const projectFor = repositoryId => one(REPOSITORY, {repositoryId})?.confidentialWorkEffortId || null

/* Before a task is made in a project (null: in none), or goes to it. */
function task(workEffortId, rootWorkEffortId) {
    const issue = one(ISSUE, {workEffortId, confidential: "Y"})
    if (issue && (!rootWorkEffortId || projectFor(issue.repositoryId) !== rootWorkEffortId)) refused()
}
/* Before an issue is confidential: its task is there already, or is not made yet. */
function issue(repositoryId, workEffortId) {
    if (ec.context.sharedMap[MARKING] === workEffortId) return
    const projectId = projectFor(repositoryId)
    const row = workEffortId ? one("mantle.work.effort.WorkEffort", {workEffortId}) : null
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
;({task, issue, repository, marking})
