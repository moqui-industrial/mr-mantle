// The public projection of an issue and its references in commits (mr-pass plan/design-smithy.md §8.2, §8.4;
// mantle.work.PublicProjectionServices, SmithyIssues.js, mantle.work.GitServices): getIssue answers the fields of §8.2 and
// nothing else of the task, so its notes, time, estimate, priority, internal members and a sibling that is not public do
// not leave; a Reporter also gets the work item's key; "Fixes #1" in a commit on the default branch completes that
// repository's issue 1 and "#2" links issue 2, another repository's issue 1 is left alone, a message with a '<' is read
// as text, and an item a commit names that the reader may not see is a count; a confidential issue is named and completed
// only by a pusher, or for a merge who merges, who may read it. Spec-local site, accounts and db
// repositories. Regression suite: these are rules. Run: ./moq test mr-mantle --spec SmithyIssueProjection
const lib = ec.resource.script("component://mr-mantle/test/smithy/SmithySpecLib.js")
const SITE = "SIP_SITE"
const ids = {}
const issue = (username, issueNumber, repositoryId = ids.repositoryId) =>
    lib.op(username, SITE, "getIssue", {repositoryId, issueNumber})
const PUBLIC_FIELDS = [
    "assignees",
    "author",
    "closedAt",
    "commentCount",
    "confidential",
    "createdAt",
    "discussion",
    "duplicateOfNumber",
    "issueNumber",
    "labels",
    "linkedCommits",
    "linkedMergeRequests",
    "linkedRefs",
    "milestone",
    "reactionCounts",
    "repositoryPath",
    "revision",
    "state",
    "stateReason",
    "title",
    "topic",
    "updatedAt"
]

spec({
    requires: ["git"],
    setupSpec() {
        login(lib.OPERATOR)
        lib.site(SITE)
        Object.assign(ids, lib.tracker(SITE, "SIP", "siptrack"))
        ids.other = lib.createRepository(lib.OPERATOR, {
            siteId: SITE,
            groupId: ids.groupId,
            slug: "other",
            visibility: "public"
        }).repositoryId
        lib.issuesOn(SITE, ids.other)
        lib.file("SIP_AUTHOR", SITE, ids.repositoryId, "Shown")
        lib.file("SIP_STRANGER", SITE, ids.repositoryId, "Linked")
        lib.settled(SITE, "SIP_AUTHOR")
        lib.file("SIP_AUTHOR", SITE, ids.repositoryId, "Kept quiet", {confidential: true})
        lib.settled(SITE, "SIP_STRANGER")
        lib.file("SIP_STRANGER", SITE, ids.other, "Another repository's first")
        ids.task = lib.row("mantle.smithy.SmithyIssue", {repositoryId: ids.repositoryId, issueNumber: 1}).workEffortId
        // what Projects keeps on the task: an estimate and a priority, a note, time with a rate, an internal member
        lib.run("update#mantle.work.effort.WorkEffort", {
            workEffortId: ids.task,
            estimatedWorkTime: 8,
            actualWorkTime: 3,
            priority: 1
        })
        lib.run("mantle.work.TaskServices.add#TaskComment", {workEffortId: ids.task, body: "SIP-INTERNAL-NOTE"})
        lib.make("mantle.work.time.TimeEntry", {
            workEffortId: ids.task,
            partyId: "SIP_MAINT",
            hours: 2.5,
            comments: "SIP-TIME-NOTE"
        })
        lib.make("mantle.work.effort.WorkEffortParty", {
            workEffortId: ids.task,
            partyId: "SIP_MAINT",
            roleTypeId: "Manager",
            fromDate: ec.user.nowTimestamp
        })
        ids.sibling = lib.run("mantle.work.TaskServices.create#Task", {
            rootWorkEffortId: ids.projectId,
            workEffortName: "SIP-INTERNAL-SIBLING",
            visibilityEnumId: "WevWorkGroup",
            parentWorkEffortId: ids.task
        }).workEffortId
    }
})

feature("an issue answers the fields of the projection and nothing else of its task", {
    when() {
        const anyone = issue(null, 1)
        return {anyone, text: JSON.stringify(anyone), reporter: issue("SIP_REPORTER", 1).issue}
    },
    then({anyone, text, reporter}) {
        Object.keys(anyone.issue).sort() == PUBLIC_FIELDS
        anyone.issue.title == "Shown"
        anyone.issue.author == {handle: "sipauthor", displayName: "SIP_AUTHOR", avatarUrl: null, imported: false}
        // no note, time, estimate, member or sibling, by name or by id
        !/SIP-INTERNAL|SIP-TIME|SIP_MAINT|sipmaint|estimated|actualWork|priority|2\.5/.test(text)
        !text.includes(ids.task)
        !text.includes(ids.sibling)
        // a Reporter also has the work item's key and status
        reporter.workItemKey == ids.task
        reporter.statusId == "WeInPlanning"
    }
})

feature("an author's own issue over internal work: told in general words why it stays open; closing one completes its duplicates by the task's rules", {
    when() {
        const INTERNAL = "SIP-INTERNAL-TWIN"
        const close = issueNumber =>
            lib.op("SIP_AUTHOR", SITE, "setIssueState", {
                repositoryId: ids.repositoryId,
                issueNumber,
                state: "closed",
                expectedRevision: issue("SIP_AUTHOR", issueNumber).issue.revision
            })
        const refused = close(1)
        lib.settled(SITE, "SIP_AUTHOR")
        const own = lib.file("SIP_AUTHOR", SITE, ids.repositoryId, "Said twice").issueNumber
        lib.settled(SITE, "SIP_STRANGER")
        const twin = lib.file("SIP_STRANGER", SITE, ids.repositoryId, "Said again").issueNumber
        const taskOf = issueNumber =>
            lib.row("mantle.smithy.SmithyIssue", {repositoryId: ids.repositoryId, issueNumber}).workEffortId
        const internal = lib.run("mantle.work.TaskServices.create#Task", {
            rootWorkEffortId: ids.projectId,
            workEffortName: INTERNAL,
            visibilityEnumId: "WevWorkGroup"
        }).workEffortId
        for (const workEffortId of [taskOf(twin), internal])
            lib.make("mantle.work.effort.WorkEffortAssoc", {
                workEffortId,
                toWorkEffortId: taskOf(own),
                workEffortAssocTypeEnumId: "WeatDuplicates",
                fromDate: ec.user.nowTimestamp
            })
        ec.message.clearAll()
        const closed = close(own)
        const told = Array.from(ec.message.getMessages())
        const afterAuthor = issue(null, twin).issue.state
        // one who may change them all closes it again
        lib.run("mantle.work.TaskServices.set#TaskStatus", {workEffortId: taskOf(own), statusId: "WeInProgress"})
        lib.run("mantle.work.TaskServices.set#TaskStatus", {workEffortId: taskOf(own), statusId: "WeComplete"})
        const twinIssue = issue(null, twin).issue
        const lines = lib
            .op(null, SITE, "getPosts", {rootCommEventId: twinIssue.topic.rootCommEventId})
            .postList.filter(post => post.postKind == "event")
            .map(post => post.body)
        return {refused, state: issue(null, 1).issue.state, closed, told, afterAuthor, twin: twinIssue.state, lines}
    },
    then({refused, state, closed, told, afterAuthor, twin, lines}) {
        refused.message == "It cannot be completed yet: other work on it is still open"
        state == "open"
        closed.state == "closed"
        // nothing of duplicates they may not change, by name or number
        told == []
        afterAuthor == "open"
        twin == "closed"
        lines == ["closed as completed"]
    }
})

feature(
    "a key names a task only where the repository may: never a sibling's issue, and an internal task only by a member of its project",
    {
        when() {
            // the other repository is linked to this one's project too, as two repositories of a group's project are
            lib.run("mantle.work.GitServices.add#ProjectRepository", {workEffortId: ids.projectId, repositoryId: ids.other})
            const second = lib.row("mantle.smithy.SmithyIssue", {repositoryId: ids.repositoryId, issueNumber: 2}).workEffortId
            const links = () =>
                Array.from(
                    ec.entity
                        .find("mantle.work.effort.WorkEffortGitCommit")
                        .condition("repositoryId", ids.other)
                        .disableAuthz()
                        .list()
                ).map(row => row.workEffortId)
            lib.commit(ids.other, `Fixes ${second} and ${ids.sibling}\n\nTask: ${ids.task}`, {"b.txt": "b\n"})
            lib.settle(ids.other)
            const stranger = links()
            // the operator joins the project: its internal task may be named, a sibling's issue still not
            lib.make("mantle.work.effort.WorkEffortParty", {
                workEffortId: ids.projectId,
                partyId: "EX_JOHN_DOE",
                roleTypeId: "Manager",
                fromDate: ec.user.timestampMillis(ec.user.nowTimestamp) - 1000
            })
            lib.commit(ids.other, `Fixes ${second}. Fixes ${ids.sibling}`, {"c.txt": "c\n"})
            lib.settle(ids.other)
            return {
                stranger,
                member: links(),
                state: issue(null, 2).issue.state,
                sibling: lib.row("mantle.work.effort.WorkEffort", {workEffortId: ids.sibling}).statusId
            }
        },
        then({stranger, member, state, sibling}) {
            stranger == []
            member == [ids.sibling]
            state == "open"
            sibling == "WeComplete"
        }
    }
)

feature("Fixes #1 completes this repository's issue, #2 links, and what the reader may not see is a count", {
    when() {
        // names issue 1 to complete, issue 2 (by its task's key too), the confidential issue 3 and an internal task; a '<' is text
        const key = lib.row("mantle.smithy.SmithyIssue", {repositoryId: ids.repositoryId, issueNumber: 2}).workEffortId
        const commitId = lib.commit(ids.repositoryId, `Fixes #1 when a < b\n\nSee #2 (${key}). Closes #3 and ${ids.sibling}.`, {
            "a.txt": "a\n"
        })
        lib.settle(ids.repositoryId)
        const read = repositoryId => issue(null, 1, repositoryId).issue
        const page = username => lib.op(username, SITE, "getCommit", {repositoryId: ids.repositoryId, commitId})
        return {
            commitId,
            key,
            fixed: read(ids.repositoryId),
            linked: issue(null, 2).issue,
            elsewhere: read(ids.other),
            confidential: issue("SIP_OWNER", 3).issue.state,
            stranger: page(null),
            owner: page("SIP_OWNER")
        }
    },
    then({commitId, key, fixed, linked, elsewhere, confidential, stranger, owner}) {
        fixed.state == "closed"
        fixed.stateReason == "completed"
        fixed.linkedCommits.map(link => link.commitId) == [commitId]
        linked.state == "open"
        linked.linkedCommits.map(link => link.repositoryPath) == ["siptrack/code"]
        // only an issue of the pushed repository is completed
        elsewhere.state == "open"
        elsewhere.linkedCommits == []
        // a confidential issue is completed by its commit and named to nobody but its Owners
        confidential == "closed"
        stranger.commit.issueNumbers == [1, 2]
        stranger.linkedIssues.map(row => row.title) == ["Shown", "Linked"]
        stranger.hiddenItemCount == 2
        // DG12: a Reporter gets the key of an issue the message names by its key (the page links it); a key is not public
        owner.linkedIssues.find(row => row.issueNumber == 2).key == key
        stranger.linkedIssues.map(row => row.key || "") == ["", ""]
        owner.commit.issueNumbers == [1, 2, 3]
        owner.hiddenItemCount == 1
    }
})

feature("SEC-PFS-224: a closing word completes a confidential issue only of who may read it, and a merge counts as who merges", {
    when() {
        const file = title => {
            lib.settled(SITE, "SIP_AUTHOR")
            return lib.file("SIP_AUTHOR", SITE, ids.repositoryId, title, {confidential: true}).issueNumber
        }
        const numbers = {
            pushed: file("Named by a push"),
            merged: file("Named by a merge request a Maintainer merges"),
            owned: file("Named by a merge request an Owner merges")
        }
        const read = name => issue("SIP_OWNER", numbers[name]).issue
        // a Maintainer, who does not read it, pushes; then an Owner, who does
        const push = (username, name) => {
            lib.as(username, () => lib.commit(ids.repositoryId, "Fixes #" + numbers.pushed, {[name]: "text\n"}))
            lib.settle(ids.repositoryId)
            const {state, linkedCommits} = read("pushed")
            return {state, linked: linkedCommits.length}
        }
        const byMaintainer = push("SIP_MAINT", "push-1.txt")
        const byOwner = push("SIP_OWNER", "push-2.txt")
        // what a text names with no known user, as from a mirror's fetch
        const nobody = lib.run("mantle.work.GitServices.find#TaskReferences", {
            repositoryId: ids.repositoryId,
            text: "Fixes #" + numbers.merged + " and see #2"
        }).referenceList
        const merge = (username, name) => {
            lib.run("org.moqui.git.GitServices.commit#GitFiles", {
                repositoryId: ids.repositoryId,
                message: "Add " + name,
                fileMap: {[name + ".txt"]: "text\n"},
                branch: "main",
                newBranch: name
            })
            const {mergeRequestNum} = lib.op("SIP_OWNER", SITE, "createMergeRequest", {
                repositoryId: ids.repositoryId,
                sourceRef: name,
                title: "Merge " + name,
                body: "Fixes #" + numbers[name],
                operationId: "sip-merge-" + name
            })
            const request = {repositoryId: ids.repositoryId, mergeRequestNum}
            const {mergeRequest, mergeEffects} = lib.op(username, SITE, "getMergeRequest", request)
            const {state} = lib.op(username, SITE, "mergeMergeRequest", {...request, expectedRevision: mergeRequest.revision})
            lib.settle(ids.repositoryId)
            const told = ec.entity
                .find("moqui.security.user.NotificationMessageByUser")
                .condition({topic: "CommitCommandRefused", userId: username})
                .disableAuthz()
                .count()
            // what the page says that the merge does, and what who merged was told that it did not do
            const said = {closes: mergeEffects.issues.map(({issueNumber}) => issueNumber), others: mergeEffects.otherCount}
            return {merge: state, issue: read(name).state, said, told: Number(told)}
        }
        return {
            numbers,
            byMaintainer,
            byOwner,
            nobody,
            maintainerMerges: merge("SIP_MAINT", "merged"),
            ownerMerges: merge("SIP_OWNER", "owned")
        }
    },
    then({numbers, byMaintainer, byOwner, nobody, maintainerMerges, ownerMerges}) {
        byMaintainer == {state: "open", linked: 0}
        byOwner == {state: "closed", linked: 1}
        // issue 2 is public
        nobody.length == 1
        nobody[0].complete == false
        // the Maintainer learns nothing of it, neither before the merge nor after
        maintainerMerges == {merge: "merged", issue: "open", said: {closes: [], others: 0}, told: 0}
        ownerMerges == {merge: "merged", issue: "closed", said: {closes: [numbers.owned], others: 0}, told: 0}
    }
})
