// What a commit or a merge request does to the work items it names, in the name of who pushed or merged it: GitServices.xml
// apply#CommitKeywords, link#CommitReferences, complete#MergeRequestItems and move#MergeRequestItemsToReview, which run with authorization off as rules
// of git events. A status changes by set#TaskStatus, as on the page, and only for one who may change the item there
// (get#TaskAccess), whatever other project the repository is linked to. The author that a commit names is text anyone writes:
// it gives no right.
//
// A change that no person made (a mirror's fetch) makes the moves that are kept for no role. That is so only where the event names
// nobody: one who may not sign in when the rules run (their account was disabled, or owes a new password) is a person still, whose
// change then does nothing, and who is told so. Who is signed in is never taken for who made a change.
//
// An agent's push or merge moves nothing, though the user it works for may: for an agent a change of status is a call of its own,
// which that user has turned off or is asked for. They are told what the words asked.
//
// An issue that a public repository tracks follows the repository's own rule: who may push there closes its issues, a confidential
// one only if they may read it, and never a change that no person made.
//
// Not inert: it signs people in, in scopes of their own, and sends notices.
const {find, one, toMillis} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {inLogin} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const rules = ec.resource.script("component://mr-mantle/service/mantle/work/WorkRules.js")
const closing = ec.resource.script("component://mr-mantle/service/mantle/work/WorkClosing.js")
const fieldRules = ec.resource.script("component://mr-mantle/service/mantle/work/WorkFieldRules.js")
const {WORK, DONE} = ec.resource.script("component://mr-mantle/service/mantle/work/WorkItems.js")
const commitWords = ec.resource.script("component://mr-mantle/service/mantle/work/CommitWords.js")
const COMMIT = WORK + "GitCommit"
const {limit} = ec.resource.script("component://mr-mantle/service/mantle/other/Limits.js")
const policy = ec.resource.script("component://mr-mantle/service/mantle/work/ProjectPolicy.js")
const TOPIC = "CommitCommandRefused"
const REFUSED = TOPIC + "|"
const LOGGED_TOPIC = "CommitTimeLogged"
const LOGGED = LOGGED_TOPIC + "|"
const MOST_TOLD = 50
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
// Whether an account may know of the item that a change of the repository names: not a confidential issue of the repository that it
// may not read. Any other item is named in what the change says.
const mayKnow = (workEffortId, repositoryId, userId) =>
    !isOwnIssue(workEffortId, repositoryId) ||
    !!system("mantle.smithy.SmithyIssueServices.check#TaskReference", {repositoryId, workEffortId, userId: userId || null}).allowed
// A service for a merge request that a git event's rule has run on the commit of its transaction. It runs with authorization on, as any
// work after a commit, so what tells it from a call of anybody's is a pass, made here and good once.
const passes = () => ec.cache.getCache("mantle.work.eventPasses")
function runAfterEvent(name, mergeRequestId) {
    const pass = ec.user.randomString(40)
    passes().put(pass, mergeRequestId)
    ec.service.special().name(name).parameters({mergeRequestId, pass}).runOnCommit()
}
const isEventWork = (mergeRequestId, pass) =>
    ec.artifactExecution.authzDisabled() || (!!pass && passes().getAndRemove(pass) === mergeRequestId)
// Why the signed-in person may not change the item, null when they may, and with no person.
function accessRefusal(workEffortId, repositoryId) {
    // an issue has its repository's rule: a confidential one is for who may read it
    if (isOwnIssue(workEffortId, repositoryId)) return mayKnow(workEffortId, repositoryId, ec.user.userId) ? null : unavailable(workEffortId)
    if (!ec.user.userId) return null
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
        closing.refusal(workEffortId, statusId) ||
        // the resolution is worked out by the move, and with no person nobody is left out of a rule
        fieldRules.refusal(task, {status: statusId}, {now: fieldRules.workedOut(statusId)}, ec.user.userId ? null : () => false)
    if (refusal) return {moved: false, refusal}
    const status = ec.service.sync().name("mantle.work.TaskServices.set#TaskStatus").parameters({workEffortId, statusId})
    const {error} = fieldRules.settled(workEffortId, () => quiet(status))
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
// Why an account may not change an item, null when it may.
const refusalOf = (userId, workEffortId, repositoryId) => {
    const check = () => {
        const call = ec.service
            .sync()
            .name("mantle.work.GitServices.move#TaskFromCommit")
            .parameters({workEffortId, repositoryId, isCheck: true})
        const {out, error} = quiet(call.requireNewTransaction(true).disableAuthz())
        return {refusal: error || out.refusal || null}
    }
    return asPerson(userId, check).refusal
}
// Why an item that a push merged is not completed: who pushed may not have seen that the merge request names it, as its page shows
// before a merge there. So whoever named it has to be one who may change it too: the merge request's author, and who last changed
// the text that names it; for an item linked by hand, who linked it. Null when they may, and for an issue of the repository, which
// has the rights of a push.
function writerRefusal(mr, {workEffortId, linkSourceEnumId, linkedByUserId}) {
    const {repositoryId, mergedByUserId} = mr
    if (!mr.mergeUpdateId || isOwnIssue(workEffortId, repositoryId) || DONE.includes(one(WORK, {workEffortId})?.statusId)) return null
    // first who merged: of an item that is not theirs to know of they are told no more than that
    const refusal = mergedByUserId && refusalOf(mergedByUserId, workEffortId, repositoryId)
    if (refusal) return refusal
    const writers = [linkSourceEnumId === "WglsExplicit" ? null : mr.authorUserId, linkedByUserId].filter(Boolean)
    const may = userId => userId === mergedByUserId || !refusalOf(userId, workEffortId, repositoryId)
    if (writers.length && writers.every(may)) return null
    return L("${workEffortId} is left as it is: a push merged the merge request, and who named the item there may not change it", {workEffortId})
}
// Moves the item of a link that a merged merge request completes, in the name of who merged it: {moved, refusal}. Nobody has merged it
// where the change that did (mergeUpdateId) names no user; without one, who merged it is not known, whose rights it would take.
function moveMerged(mr, link) {
    const {workEffortId} = link
    const userId = mr.mergedByUserId || null
    const isNoPersons = !userId && !!mr.mergeUpdateId
    if (!userId && !isNoPersons)
        return {
            moved: false,
            refusal: L("It is not known who merged the merge request, so ${workEffortId} is left as it is", {workEffortId})
        }
    // the merge's own event is signed in as them, with what narrows them (an agent); else they may not sign in
    if (userId && userId !== ec.user.userId)
        return {
            moved: false,
            refusal: L("Who merged the merge request may not sign in now, so ${workEffortId} is left as it is", {workEffortId})
        }
    const refusal = writerRefusal(mr, link)
    return refusal ? {moved: false, refusal} : move(workEffortId, "WeComplete", {userId, repositoryId: mr.repositoryId})
}
// Moves an item to a status in the name of an account, or of no person (userId null), in a transaction of its own, so an item that
// any rule refuses takes neither the others back nor what named it; joined, in the caller's: {moved, refusal}.
function move(workEffortId, statusId, {userId, repositoryId, joined = false}) {
    const run = () => {
        const call = ec.service.sync().name("mantle.work.GitServices.move#TaskFromCommit").parameters({workEffortId, statusId, repositoryId})
        const {out, error} = quiet(call.requireNewTransaction(!joined).disableAuthz())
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
// Two commits of one second are the same where they change the same or say the same: one that a rebase or an amend made of another
// keeps its files or its subject.
const summaryOf = commit => String(commit.summary ?? "").slice(0, 255)
const isAlike = (row, commit) => row.summary === summaryOf(commit) || (!!row.treeId && row.treeId === commit.treeId)
// Whether a commit was forced out of a branch by this change, for the one that is there now, whatever that changes and says.
const isReplaced = (row, {repositoryId, commit, refUpdates}) =>
    row.repositoryId === repositoryId &&
    Array.from(refUpdates || []).some(
        ({changeType, oldId, newId}) =>
            changeType === "force" &&
            isBefore(repositoryId, row.commitId, oldId) &&
            isBefore(repositoryId, commit.commitId, newId) &&
            !isBefore(repositoryId, row.commitId, newId)
    )
// Whether the commit has had its effect on the item: keywordDate for its word, timeEntryId for its time.
const hasActed = ({workEffortId, repositoryId, commit, refUpdates}, effect) =>
    sameCommit(workEffortId, commit).some(
        row =>
            row[effect] != null &&
            (row.commitId === commit.commitId ||
                (isAlike(row, commit) &&
                    (row.repositoryId !== repositoryId || !isBefore(repositoryId, row.commitId, commit.commitId))) ||
                isReplaced(row, {repositoryId, commit, refUpdates}))
    )
// What a commit does to an item, once: body() is {fields, refusal}, whose fields mark the commit's row. The lock of the item, what
// body does and the mark are one transaction, so neither the same commit in another repository at the same moment nor a run again
// after a crash does it twice. {refusal} when it was not done.
function actOnce(act, effect, body) {
    const {workEffortId, repositoryId, commit, refName, linkSourceEnumId} = act
    let done = {}
    ec.message.pushErrors()
    try {
        ec.transaction.runRequireNew(null, "A commit's word or time was not kept", () => {
            find(WORK, {workEffortId}).forUpdate(true).one()
            system("mantle.work.GitServices.store#TaskCommit", {workEffortId, repositoryId, commit, refName, linkSourceEnumId})
            if (hasActed(act, effect)) return
            done = body()
            if (done.refusal) return
            const row = one(COMMIT, {workEffortId, repositoryId, commitId: commit.commitId})
            row.setFields(done.fields, true, null, null)
            row.update()
        })
    } catch (error) {
        // a refusal that is an error takes its transaction with it
        if (!done.refusal) done = {refusal: ec.message.getErrorsString().trim() || String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
    return done
}
// What is read of the text of a commit or a merge request (mantle@work-commit-text-chars).
const textOf = text => String(text ?? "").slice(0, limit("work-commit-text-chars"))
// Whether the commit takes another one back (git revert), whose words its own message repeats.
const isRevert = message => /^[ \t]*This reverts commit [0-9a-f]{7,64}\b/m.test(textOf(message))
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

// Sends one notice to an account about its own change; a notice that fails is logged.
function notify(topic, userId, message) {
    try {
        ec.makeNotificationMessage().topic(topic).userIds([userId]).directOnly().message(message).send()
    } catch (error) {
        ec.logger.error(`${userId} was not told what a change of ${message.repositoryId} did: ${error}`)
    }
}
const cut = words => (words.length > SUMMARY ? words.slice(0, SUMMARY - 1) + "…" : words)
// Tells who pushed or merged, alone, of what was not done: refusals [{workEffortId, commitId, text}] of one change, in one notice.
// One of an item that they may not know of (mayKnow) is in the log only.
function tell(userId, repositoryId, all) {
    for (const {workEffortId, commitId, text} of all) ec.logger.info(`Commit ${commitId} does not move work item ${workEffortId}: ${text}`)
    const refusals = userId ? all.filter(({workEffortId}) => mayKnow(workEffortId, repositoryId, userId)) : []
    if (!refusals.length) return
    notify(TOPIC, userId, {
        repositoryId,
        commitId: refusals[0].commitId,
        refusedCount: refusals.length,
        refusalList: refusals.slice(0, MOST_TOLD),
        summary: cut(refusals.map(({text}) => text).join("; "))
    })
}
// Tells who pushed, alone, of the time that their commits logged: [{workEffortId, commitId, hours, day}] of one change, in one
// notice, with the last of the weeks it went to.
function tellLogged(userId, repositoryId, entries) {
    if (!entries.length || !userId) return
    const format = hours => ec.l10n.format(hours, "#,##0.##")
    const total = entries.reduce((sum, {hours}) => sum + hours, 0)
    notify(LOGGED_TOPIC, userId, {
        repositoryId,
        weekDate: entries.map(({day}) => day).sort().pop(),
        hours: format(total),
        entryList: entries.slice(0, MOST_TOLD),
        summary: cut(entries.map(({workEffortId, hours}) => `${workEffortId} ${format(hours)} h`).join(", "))
    })
}

// What the rules of one change did and did not do is kept until all of them have run, in the context they share.
function keep(key, what) {
    ec.context.sharedMap[key] = Array.from(ec.context.sharedMap[key] || []).concat([what])
}
function taken(key) {
    const kept = Array.from(ec.context.sharedMap[key] || [])
    ec.context.sharedMap[key] = null
    return kept
}
const refused = (repositoryId, refusal) => keep(REFUSED + repositoryId, refusal)
function tellOfChange(userId, repositoryId) {
    tell(userId, repositoryId, taken(REFUSED + repositoryId))
    tellLogged(userId, repositoryId, taken(LOGGED + repositoryId))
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
// Why a commit is not of who pushed it, by the address of their account; null when it is. Who wrote it and who committed it are text
// that anyone writes, so another's commit that they merge logs no time as theirs unless it names them as both.
function strangerRefusal(commit, userId) {
    const plain = address =>
        String(address ?? "")
            .trim()
            .toLowerCase()
    const address = plain(one("moqui.security.UserAccount", {userId})?.emailAddress)
    if (!address || plain(commit.authorEmail) !== address) return L("its author, ${author}, did not push it", {author: commit.authorEmail})
    if (plain(commit.committerEmail) !== address) return L("${committer}, who committed it, did not push it", {committer: commit.committerEmail})
    return null
}
// Logs the time that a pushed commit has for items (PROJ-12 @2h), for organizations whose commits log time. It is the time of who
// wrote the commit, so it is logged only when that is who pushed it. A merge, a revert and git's own message of a squash repeat
// what other commits have. Runs before the rule writes anything of the items, which it locks.
function logTimes({repositoryId, commit, userId, source, refName, refUpdates, referenceList, linkList}) {
    const timed = Array.from(referenceList || []).filter(({hours, badTimes}) => hours != null || badTimes?.length)
    if (!timed.length || source !== "push" || !userId) return
    const message = textOf(commit.message)
    if (Array.from(commit.parentIds || []).length > 1 || /^[ \t]*Squashed commit of the following:/m.test(message) || isRevert(message)) return
    const written = toMillis(commit.authorDate)
    const stranger = strangerRefusal(commit, userId)
    for (const {workEffortId, rootWorkEffortId, hours, badTimes, linkSourceEnumId} of timed) {
        const {organizationPartyId} = system("mantle.work.ProjectServices.get#ProjectSettings", {workEffortId: rootWorkEffortId})
        const {setting} = policy.execute("setting", {organizationPartyId, settingTypeId: "ProjConventions"})
        const link = Array.from(linkList || []).find(({workEffortId: projectId}) => projectId === rootWorkEffortId)
        if (setting?.commitTime !== "Y" || !link || written + 999 < toMillis(link.fromDate)) continue
        const {commitId} = commit
        for (const time of badTimes || [])
            refused(repositoryId, {
                workEffortId,
                commitId,
                text: L("@${time} on ${workEffortId} not logged: it is no time (as @2h, @1h30, @90m or @1:30)", {time, workEffortId})
            })
        if (hours == null) continue
        let day // in the person's own time zone, as the entry's
        const log = () => {
            day = ec.l10n.format(commit.authorDate, "yyyy-MM-dd")
            const call = ec.service
                .sync()
                .name("mantle.work.GitServices.log#CommitTime")
                .parameters({workEffortId, hours, date: commit.authorDate, workTypeEnumId: setting.commitWorkType, comments: commit.summary})
            const {out, error} = quiet(call.disableAuthz())
            return {fields: {timeEntryId: out.timeEntryId}, refusal: error || out.refusal || null}
        }
        const {fields, refusal} = actOnce(
            {workEffortId, repositoryId, commit, refName, refUpdates, linkSourceEnumId},
            "timeEntryId",
            () => (stranger ? {refusal: stranger} : asPerson(userId, log))
        )
        if (fields && !refusal)
            keep(LOGGED + repositoryId, {workEffortId, commitId, hours, day})
        if (refusal) {
            const text = L("${hours} h on ${workEffortId} not logged: ${reason}", {
                hours: ec.l10n.format(hours, "#,##0.##"),
                workEffortId,
                reason: refusal
            })
            refused(repositoryId, {workEffortId, commitId, text})
        }
    }
}

// ---- the words in a commit ----
// (commit) => {asked, missingIds} for the commits of a repository: asked is a map of the items that the words of one ask something of,
// each to its status, with a sub-item or a blocker that it names too before what waits for it; missingIds those that are not there.
function readerOf(repositoryId, userId) {
    const {projectIdList, linkList} = system("mantle.work.GitServices.get#RepositoryProjects", {repositoryId})
    if (!projectIdList?.length) return null
    const linkedFrom = new Map(Array.from(linkList, link => [link.workEffortId, toMillis(link.fromDate)]))
    const acts = wordsAct()
    // an issue's number asks to complete it, with no status of its own
    const statusOf = ({statusId, complete}) => statusId || (complete ? "WeComplete" : null)
    return commit => {
        if (!commit || isRevert(commit.message)) return {asked: new Map(), missingIds: []}
        const {referenceList, missingIdList} = system("mantle.work.GitServices.find#TaskReferences", {
            repositoryId,
            text: commit.message,
            projectIdList,
            userId
        })
        // a commit time has whole seconds
        const heeds = projectId => toMillis(commit.committerDate) + 999 >= linkedFrom.get(projectId) && acts(projectId)
        const found = new Map(
            Array.from(referenceList || [])
                .filter(reference => statusOf(reference) && heeds(reference.rootWorkEffortId))
                .map(reference => [reference.workEffortId, statusOf(reference)])
        )
        return {
            asked: new Map(closing.order(found.keys()).map(id => [id, found.get(id)])),
            missingIds: Array.from(missingIdList || []).filter(id => heeds(projectIdList.find(projectId => id.startsWith(projectId + "-"))))
        }
    }
}
// The words of the commits that the default branch gained by a push of userId (none for a mirror's fetch). Each is done and marked
// in a transaction of its own (actOnce): what is done of a push with many stays when it stops, and its next run goes on from there.
function applyWords({repositoryId, refName, refUpdates, newCommitIds, userId}) {
    const read = readerOf(repositoryId, userId)
    if (!read) return
    for (const commitId of newCommitIds) {
        const {commit} = system("org.moqui.git.GitServices.get#GitCommit", {repositoryId, commitId, stats: false})
        const {asked, missingIds} = read(commit)
        for (const id of missingIds) refused(repositoryId, {workEffortId: id, commitId, text: unavailable(id)})
        for (const [workEffortId, statusId] of asked) {
            const act = {workEffortId, repositoryId, commit, refName, refUpdates, linkSourceEnumId: "WglsMessage"}
            const {refusal} = actOnce(act, "keywordDate", () => ({
                ...move(workEffortId, statusId, {userId, repositoryId, joined: true}),
                fields: {keywordDate: ec.user.nowTimestamp}
            }))
            if (refusal) refused(repositoryId, {workEffortId, commitId, text: refusal})
        }
    }
}
// What a merge of an open merge request does to work items that are not done: [{workEffortId, statusId, commitId}], for the merge
// request's own items with no commitId, and into the default branch for the words of its commits, which act as those of any push.
// An issue of the repository that the signed-in person may not read is left out: their merge does not complete it.
function mergeEffects(mr) {
    if (!["GmrDraft", "GmrOpen"].includes(mr.statusId)) return []
    const {repositoryId, mergeRequestId} = mr
    const own = Array.from(find(WORK + "GitMergeRequest", {mergeRequestId, completeOnMerge: "Y"}).orderBy("workEffortId").list()).filter(
        ({workEffortId}) => mayKnow(workEffortId, repositoryId, ec.user.userId)
    )
    const effects = own.map(({workEffortId}) => ({workEffortId, statusId: "WeComplete", commitId: null}))
    const read = (one("moqui.resource.GitRepository", {repositoryId})?.branch || "main") === mr.targetRef ? readerOf(repositoryId, ec.user.userId) : null
    const {commitList} = read
        ? system("org.moqui.git.GitReviewServices.get#MergeRequestDiff", {mergeRequestId, withDiffs: false})
        : {commitList: []}
    for (const commit of commitList || [])
        for (const [workEffortId, statusId] of read(commit).asked) effects.push({workEffortId, statusId, commitId: commit.commitId})
    return effects.filter(({workEffortId, statusId}) => {
        const task = one(WORK, {workEffortId})
        return task && !DONE.includes(task.statusId) && task.statusId !== statusId
    })
}

;({
    move,
    moveSignedIn,
    moveMerged,
    accessRefusal,
    runAfterEvent,
    isEventWork,
    textOf,
    wordsAct,
    wordsByProject,
    applyWords,
    mergeEffects,
    logSignedIn,
    logTimes,
    tell,
    tellOfChange
})
