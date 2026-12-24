// What a commit or a merge request does to the work items it names, in the name of who pushed or merged it: GitServices.xml
// apply#CommitKeywords, link#CommitReferences, complete#MergeRequestItems and move#MergeRequestItemsToReview, which run with authorization off as rules
// of git events. A status changes by set#TaskStatus, as on the page, and only for one who may change the item there
// (get#TaskAccess), whatever other project the repository is linked to. The author that a commit names is text anyone writes:
// it gives no right.
//
// A change with no person (a mirror's fetch, an account that may not sign in now) makes the moves that are kept for no role.
//
// An agent's push or merge moves nothing, though the user it works for may: for an agent a change of status is a call of its own,
// which that user has turned off or is asked for. They are told what the words asked.
//
// An issue that a public repository tracks follows the repository's own rule: who may push there closes its issues.
//
// Not inert: it signs people in, in scopes of their own, and sends notices.
const {find, one, toMillis} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {inLogin} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const rules = ec.resource.script("component://mr-mantle/service/mantle/work/WorkRules.js")
const closing = ec.resource.script("component://mr-mantle/service/mantle/work/WorkClosing.js")
const {WORK, DONE} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkItems.js")
const commitWords = ec.resource.script("component://mr-mantle/service/mantle/work/CommitWords.js")
const COMMIT = WORK + "GitCommit"
const policy = ec.resource.script("component://mr-mantle/service/mantle/work/ProjectPolicy.js")
const TOPIC = "CommitCommandRefused"
const REFUSED = TOPIC + "|"
const SUMMARY = 200
const L = (text, values) => ec.resource.expand(text, "", values || {})
const system = (name, parameters) => ec.service.sync().name(name).parameters(parameters).disableAuthz().call() || {}
// A service's answer {out, error}, its errors as text in place of the caller's.
function quiet(call) {
    ec.message.pushErrors()
    try {
        const out = call.call() || {}
        return {out, error: ec.message.getErrorsString().trim() || null}
    } catch (error) {
        // what a service refused is in the messages; the error then tells of its transaction
        return {out: {}, error: ec.message.getErrorsString().trim() || String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
// The same for an item that is not there and for one the person may not change, so the answer tells of neither.
const unavailable = workEffortId => L("Work item ${workEffortId} is not available, or you may not change it", {workEffortId})
const isOwnIssue = (workEffortId, repositoryId) =>
    !!repositoryId && one("mantle.smithy.SmithyIssue", {workEffortId})?.repositoryId === repositoryId
// Why the signed-in person may not change the item, null when they may, and with no person.
function accessRefusal(workEffortId, repositoryId) {
    if (!ec.user.userId || isOwnIssue(workEffortId, repositoryId)) return null
    const {out, error} = quiet(
        ec.service
            .sync()
            .name("mantle.work.TaskServices.get#TaskAccess")
            .parameters({workEffortId, need: "check", app: "projects"})
    )
    if (!error && out.canUpdate) return null
    const isOn = out.isOwner || out.isAssignee || out.isMember || out.canManage
    return !error && isOn ? L("The project of ${workEffortId} is closed", {workEffortId}) : unavailable(workEffortId)
}
// The work of move#TaskFromCommit: {moved, refusal}, neither for an item that is done already.
function moveSignedIn(workEffortId, statusId, repositoryId) {
    const task = one(WORK, {workEffortId})
    if (!task) return {moved: false, refusal: unavailable(workEffortId)}
    if (DONE.includes(task.statusId) || task.statusId === statusId) return {moved: false, refusal: null}
    const refusal =
        accessRefusal(workEffortId, repositoryId) ||
        (ec.user.agentAtWork ? L("An agent made this change, so ${workEffortId} is left as it is: change its status yourself", {workEffortId}) : null) ||
        (ec.user.userId || rules.isOpenMove(task, statusId) ? rules.moveRefusal(task, statusId) : rules.reason(task, statusId)) ||
        closing.refusal(workEffortId, statusId)
    if (refusal) return {moved: false, refusal}
    const {error} = quiet(ec.service.sync().name("mantle.work.TaskServices.set#TaskStatus").parameters({workEffortId, statusId}))
    // its transaction ends with it, so it is this service's error too
    if (error) ec.message.addError(error)
    return {moved: !error, refusal: null}
}
// body() as the account, in a scope of its own whoever is signed in: the organization that a person has selected in an app does not
// limit their push. {refusal} when they may not sign in.
const asPerson = (userId, body) =>
    inLogin(
        userId,
        () => {
            ec.user.context.queuedActiveOrgId = ""
            return body()
        },
        () => ({refusal: L("the account may not sign in now")})
    )
// The answer of move for a merge that the current user has only found: they may not be who merged, whose rights it would take.
const unknownMerger = workEffortId => ({
    moved: false,
    refusal: L("It is not known who merged the merge request, so ${workEffortId} is left as it is", {workEffortId})
})
// Moves an item to a status in the name of an account, or of no person, in a transaction of its own, so an item that any rule
// refuses takes neither the others back nor what named it: {moved, refusal}.
function move(workEffortId, statusId, {userId, repositoryId}) {
    const run = () => {
        const call = ec.service.sync().name("mantle.work.GitServices.move#TaskFromCommit").parameters({workEffortId, statusId, repositoryId})
        const {out, error} = quiet(call.requireNewTransaction(true).disableAuthz())
        return {moved: !!out.moved, refusal: error || out.refusal || null}
    }
    // whoever is signed in where no person is named has no part in it
    if (!userId) return ec.user.userId ? ec.artifactExecution.runAsSystem(run) : run()
    return asPerson(userId, run)
}

// ---- a commit's word acts once ----
// The rows of an item for a commit and for what a rebase, an amend or a cherry-pick made of it, in any repository: these keep the
// author and the author's date, and change the id.
const sameCommit = (workEffortId, {authorEmail, authorDate}) =>
    authorDate == null ? [] : Array.from(find(COMMIT, {workEffortId, authorEmail, authorDate}).list())
// Whether an older commit is still in the history of a newer one, so both are there and neither was made of the other: two written
// in the same second. One that the repository has no more is not.
const isBefore = (repositoryId, older, newer) =>
    quiet(
        ec.service
            .sync()
            .name("org.moqui.git.GitServices.get#GitCompare")
            .parameters({repositoryId, base: newer, head: older, withFiles: false})
            .disableAuthz()
    ).out.aheadBy === 0
// Whether the commit has had its effect on the item: keywordDate for its word, timeEntryId for its time.
const hasActed = (workEffortId, repositoryId, commit, effect = "keywordDate") =>
    sameCommit(workEffortId, commit).some(
        row =>
            row[effect] != null &&
            (row.commitId === commit.commitId ||
                row.repositoryId !== repositoryId ||
                !isBefore(repositoryId, row.commitId, commit.commitId))
    )
function mark(workEffortId, commit, fields) {
    for (const row of sameCommit(workEffortId, commit))
        if (row.commitId === commit.commitId) {
            row.setFields(fields, true, null, null)
            row.update()
        }
}
// Whether the commit takes another one back (git revert), whose words its own message repeats.
const isRevert = message => /^\s*This reverts commit [0-9a-f]{7,64}\b/m.test(String(message ?? ""))
// (projectId) => the words of commits and merge requests that act on the project's items, a map to their statuses: those of its
// organization, none where the project, or else the organization, has them turned off.
function wordsByProject() {
    const byProject = new Map()
    return projectId => {
        if (!byProject.has(projectId)) {
            const {settings, organizationPartyId} = system("mantle.work.ProjectServices.get#ProjectSettings", {workEffortId: projectId})
            const words = settings?.WstKeywordComplete === "N" ? [] : commitWords.wordsOf(organizationPartyId)
            byProject.set(projectId, new Map(words.map(({word, statusId}) => [word, statusId])))
        }
        return byProject.get(projectId)
    }
}
// Whether any do: for an issue that a text names by its number, whose words are the tracker's own.
function wordsAct() {
    const words = wordsByProject()
    return projectId => words(projectId).size > 0
}

// Tells who pushed or merged, alone, of what was not done: refusals [{workEffortId, commitId, text}] of one change, in one notice.
function tell(userId, repositoryId, refusals) {
    for (const {workEffortId, commitId, text} of refusals) ec.logger.info(`Commit ${commitId} does not move work item ${workEffortId}: ${text}`)
    if (!refusals.length || !userId) return
    const words = refusals.map(({text}) => text).join("; ")
    try {
        ec.makeNotificationMessage()
            .topic(TOPIC)
            .userIds([userId])
            .directOnly()
            .message({
                repositoryId,
                commitId: refusals[0].commitId,
                refusedCount: refusals.length,
                refusalList: refusals,
                summary: words.length > SUMMARY ? words.slice(0, SUMMARY - 1) + "…" : words
            })
            .send()
    } catch (error) {
        ec.logger.error(`${userId} was not told what a change of ${repositoryId} did not do: ${error}`)
    }
}

// What the rules of one change did not do is kept until all of them have run, in the context they share.
function refused(repositoryId, refusal) {
    const kept = ec.context.sharedMap[REFUSED + repositoryId]
    ec.context.sharedMap[REFUSED + repositoryId] = (kept || []).concat([refusal])
}
function tellRefused(userId, repositoryId) {
    const refusals = Array.from(ec.context.sharedMap[REFUSED + repositoryId] || [])
    ec.context.sharedMap[REFUSED + repositoryId] = null
    tell(userId, repositoryId, refusals)
}

// ---- the time in a commit ----
// The work of log#CommitTime: {timeEntryId, refusal}.
function logSignedIn({workEffortId, hours, date, workTypeEnumId, comments}) {
    const spent = Number(String(hours))
    const refusal =
        accessRefusal(workEffortId, null) ||
        (ec.user.agentAtWork ? L("an agent made this change: log the time yourself") : null) ||
        (spent > 0 && spent <= 24 ? null : L("Hours are more than 0 and at most 24"))
    if (refusal) return {refusal}
    const partyId = ec.user.userAccount.partyId
    const day = ec.l10n.format(date, "yyyy-MM-dd")
    const call = (name, parameters) => quiet(ec.service.sync().name("mantle.work.TimeServices." + name).parameters(parameters))
    const checked = call("check#TimeDay", {partyId, day}).error || call("check#TimeItem", {workEffortId, app: "projects"}).error
    // its transaction ends with it, so it is this service's error too
    if (checked) {
        ec.message.addError(checked)
        return {}
    }
    // from nine, as time with hours alone is on the page
    const from = toMillis(ec.l10n.parseTimestamp(day + " 09:00:00.000", "yyyy-MM-dd HH:mm:ss.SSS"))
    const {out, error} = call("store#TimeEntry", {
        partyId,
        workEffortId,
        hours,
        fromDate: new Date(from),
        thruDate: new Date(from + Math.round(spent * 3600000)),
        rateTypeEnumId: "RatpStandard",
        workTypeEnumId,
        comments
    })
    if (error) ec.message.addError(error)
    return {timeEntryId: out.timeEntryId}
}
// Logs the time that a pushed commit has for items (PROJ-12 @2h), for organizations whose commits log time. It is the time of who
// wrote the commit, so it is logged only when that is who pushed it, by the address of their account. A merge, a revert and
// git's own message of a squash repeat what other commits have.
function logTimes({repositoryId, commit, userId, source, referenceList, linkList}) {
    const timed = Array.from(referenceList || []).filter(({hours}) => hours != null)
    const repeats = Array.from(commit.parentIds || []).length > 1 || /^\s*Squashed commit of the following:/m.test(String(commit.message))
    if (!timed.length || source !== "push" || !userId || repeats || isRevert(commit.message)) return
    const written = toMillis(commit.authorDate)
    for (const {workEffortId, rootWorkEffortId, hours} of timed) {
        const {organizationPartyId} = system("mantle.work.ProjectServices.get#ProjectSettings", {workEffortId: rootWorkEffortId})
        const {setting} = policy.execute("setting", {organizationPartyId, settingTypeId: "ProjConventions"})
        const link = Array.from(linkList || []).find(({workEffortId: projectId}) => projectId === rootWorkEffortId)
        if (setting?.commitTime !== "Y" || !link || written + 999 < toMillis(link.fromDate)) continue
        if (hasActed(workEffortId, repositoryId, commit, "timeEntryId")) continue
        const log = () => {
            const call = ec.service
                .sync()
                .name("mantle.work.GitServices.log#CommitTime")
                .parameters({workEffortId, hours, date: commit.authorDate, workTypeEnumId: setting.commitWorkType, comments: commit.summary})
            const {out, error} = quiet(call.requireNewTransaction(true).disableAuthz())
            return {timeEntryId: out.timeEntryId, refusal: error || out.refusal}
        }
        const address = one("moqui.security.UserAccount", {userId})?.emailAddress
        const isOwn = !!address && String(commit.authorEmail).trim().toLowerCase() === address.trim().toLowerCase()
        const {timeEntryId, refusal} = isOwn
            ? asPerson(userId, log)
            : {refusal: L("its author, ${author}, did not push it", {author: commit.authorEmail})}
        if (timeEntryId) mark(workEffortId, commit, {timeEntryId})
        else {
            const text = L("${hours} h on ${workEffortId} not logged: ${reason}", {
                hours: ec.l10n.format(hours, "#,##0.##"),
                workEffortId,
                reason: refusal
            })
            refused(repositoryId, {workEffortId, commitId: commit.commitId, text})
        }
    }
}

// ---- the words in a commit ----
// The words of the commits that the default branch gained by a push of userId (none for a mirror's fetch).
function applyWords({repositoryId, newCommitIds, userId}) {
    const {projectIdList, linkList} = system("mantle.work.GitServices.get#RepositoryProjects", {repositoryId})
    if (!projectIdList?.length) return
    const linkedFrom = new Map(Array.from(linkList, link => [link.workEffortId, toMillis(link.fromDate)]))
    const acts = wordsAct()
    for (const commitId of newCommitIds) {
        const {commit} = system("org.moqui.git.GitServices.get#GitCommit", {repositoryId, commitId, stats: false})
        if (!commit || isRevert(commit.message)) continue
        const {referenceList, missingIdList} = system("mantle.work.GitServices.find#TaskReferences", {
            repositoryId,
            text: commit.message,
            projectIdList,
            userId
        })
        // a commit time has whole seconds
        const heeds = projectId => toMillis(commit.committerDate) + 999 >= linkedFrom.get(projectId) && acts(projectId)
        // an issue's number asks to complete it, with no status of its own
        const statusOf = ({statusId, complete}) => statusId || (complete ? "WeComplete" : null)
        for (const id of missingIdList || [])
            if (heeds(projectIdList.find(projectId => id.startsWith(projectId + "-"))))
                refused(repositoryId, {workEffortId: id, commitId, text: unavailable(id)})
        const asked = new Map(
            Array.from(referenceList || [])
                .filter(reference => statusOf(reference) && heeds(reference.rootWorkEffortId))
                .map(reference => [reference.workEffortId, statusOf(reference)])
        )
        // a sub-item or a blocker the same message names first
        for (const workEffortId of closing.order(asked.keys())) {
            if (hasActed(workEffortId, repositoryId, commit)) continue
            const {refusal} = move(workEffortId, asked.get(workEffortId), {userId, repositoryId})
            if (refusal) refused(repositoryId, {workEffortId, commitId, text: refusal})
            else mark(workEffortId, commit, {keywordDate: ec.user.nowTimestamp})
        }
    }
}

;({move, moveSignedIn, unknownMerger, wordsAct, wordsByProject, applyWords, logSignedIn, logTimes, tell, tellRefused})
