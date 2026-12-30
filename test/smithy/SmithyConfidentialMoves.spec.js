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
        // and under it again, elsewhere: it is not left when it comes to the project of the hidden task
        const again = update(secret, {parentWorkEffortId: "SCM_PLAIN"})
        const joined = [update("SCM_PLAIN", {rootWorkEffortId: ids.companion}), parentOf(secret)]
        // work of no issue, and a public issue's task, move as before
        const free = [update("SCM_STEP", {parentWorkEffortId: "", rootWorkEffortId: ids.projectId}), projectOf("SCM_STEP") === ids.projectId]
        const made = setConfidential(ids.repositoryId, 1, false)
        const opened = [made.kind || "", projectOf(secret) === ids.projectId]
        const back = setConfidential(ids.repositoryId, 1, true)
        const closed = [back.kind || "", projectOf(secret) === ids.companion]
        return {stays, under, above, at, parents, again, joined, free, opened, closed}
    },
    then({stays, under, above, at, parents, again, joined, free, opened, closed}) {
        stays.elsewhere.join() == "CONFIDENTIAL_ISSUE,true"
        stays.nowhere.join() == "CONFIDENTIAL_ISSUE,true"
        stays.unknown.join() == "true,true"
        under == ""
        above == ""
        at.join() == "moved,moved,stays,stays"
        // it is under no task of another project, and its own step is still under it
        parents.join() == "true,true"
        again == ""
        joined.join() == ",SCM_PLAIN"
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
// How many transactions wait for a row, and whether one of them has locked a row of a task
const WAITING = `SELECT count(DISTINCT w.pid), count(t.pid) FROM pg_locks w JOIN pg_stat_activity a ON a.pid = w.pid
    LEFT JOIN pg_locks t ON t.pid = w.pid AND t.relation = 'work_effort'::regclass
        AND t.mode IN ('RowShareLock', 'RowExclusiveLock')
    WHERE NOT w.granted AND a.datname = current_database()`
// a row as no service leaves it, written past the rules
const unruled = (entity, key, fields) => {
    const isDisabled = ec.artifactExecution.disableEntityEca()
    try {
        lib.set(entity, key, fields)
    } finally {
        if (!isDisabled) ec.artifactExecution.enableEntityEca()
    }
}
const isPostgres = () => ec.entity.getDatabaseConfName(WORK) === "postgres"
const marks = issueNumber => ({
    repositoryId: ids.repositoryId,
    issueNumber,
    confidential: true,
    expectedRevision: Number(lib.row(M + "SmithyIssue", {repositoryId: ids.repositoryId, issueNumber}).revision)
})
feature("who marks an issue whose task another has, who waits for the issue, is told that it was not marked and to try again", {
    when() {
        // the database ends one of two that wait for each other, the one who waited first, after its deadlock_timeout (a second)
        if (!isPostgres()) skip("Another database waits another way")
        const {issueNumber} = file("SCM_AUTHOR", ids.repositoryId, "Held", false)
        const workEffortId = taskOf(ids.repositoryId, issueNumber)
        const lose = (confidential, rootWorkEffortId) => {
            const [held, marked] = parallel(
                2,
                (thread, {site, mark, workEffortId, rootWorkEffortId, waiting, work}) => {
                    const lib = ec.resource.script("component://mr-mantle/test/smithy/SmithySpecLib.js")
                    login(lib.OPERATOR)
                    const until = sql =>
                        lib.privileged(() => {
                            for (let i = 0; i < 1000; i++, sleep(10)) {
                                // within a transaction pg_stat_activity is answered as it was first asked, until that is cleared
                                ec.entity.runSqlStatement("transactional", "SELECT pg_stat_clear_snapshot()", 1)
                                if (Number(ec.entity.runSqlStatement("transactional", sql, 1).records[0][0])) return
                            }
                            throw new Error("Nothing was waited for")
                        })
                    if (thread === 1) {
                        until(`SELECT count(*) FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
                            WHERE l.relation = 'work_effort'::regclass AND l.mode = 'RowShareLock'
                                AND a.datname = current_database()`)
                        return lib.op("SCM_STAFF", site, "setIssueConfidential", mark)
                    }
                    return lib.privileged(() =>
                        ec.transaction.runRequireNew(60, "The task was not written", () => {
                            ec.entity.find(work).condition({workEffortId}).forNoKeyUpdate(true).one()
                            until(waiting)
                            ec.service.sync().name("update#" + work).parameters({workEffortId, rootWorkEffortId}).call()
                            return ec.message.getErrorsString() || "written"
                        })
                    )
                },
                {
                    site: SITE,
                    mark: {...marks(issueNumber), confidential},
                    workEffortId,
                    rootWorkEffortId,
                    waiting: WAITING,
                    work: WORK
                },
                {transaction: false}
            )
            const row = lib.row(M + "SmithyIssue", {repositoryId: ids.repositoryId, issueNumber})
            return [held, marked.kind, marked.message, row.confidential, projectOf(workEffortId) === rootWorkEffortId]
        }
        const kept = lose(true, ids.projectId)
        const done = setConfidential(ids.repositoryId, issueNumber, true)
        return {kept, done, hidden: lose(false, ids.companion)}
    },
    then({kept, done, hidden}) {
        const words = made => `The issue was not ${made}: its task was changed at the same moment. Try again.`
        kept.join() == ["written", "Conflict", words("marked confidential"), "N", true].join()
        done.confidential == true
        hidden.join() == ["written", "Conflict", words("made public"), "Y", true].join()
    }
})
feature("of a write and a mark at one time the later waits, and the task is in the Owners' project after both", {
    when() {
        const postgres = isPostgres()
        const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
        const call = (name, parameters) => ec.service.sync().name(name).parameters(parameters).call()
        // first, in a transaction that is over when the second waits for it, which another user asks for on another thread. Both
        // have authorization on, and one who writes a task finds and writes what an employee does
        const atOnce = (first, second) => {
            let answer, later, waits
            ec.transaction.runRequireNew(60, "The first was not done", () => {
                try {
                    grants.granted(first[0], () => call(first[1], first[2]))
                    answer = ec.message.getErrorsString()
                } finally {
                    ec.message.clearErrors()
                    login(lib.OPERATOR)
                }
                later = lib.as(second[0], () => ec.service.async().name(second[1]).parameters(second[2]).callFuture())
                for (let i = 0; i < (postgres ? 500 : 40) && !waits; i++, sleep(10)) {
                    // to wait with the row of a task is to wait for each other: a mark has the issue's and goes on to the task's
                    const [count, locked] = postgres ? ec.entity.runSqlStatement("transactional", WAITING, 1).records[0] : [0, 0]
                    if (Number(count)) waits = Number(locked) ? "waits with a task" : "waits"
                }
            })
            later.get()
            return [answer || "", postgres ? waits : "waits"]
        }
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
        // to the group that each has of their own (lib.account)
        lib.privileged(() => {
            grants.services("SCM_MANAGER", [...new Set(Object.values(ways))], ["MANTLE_USER_ORG"])
            grants.services("SCM_STAFF", [marking], [])
        })
        const out = {}
        const meet = (title, name, {markFirst = true, isAbove = false, fields = {}, hasOrganization = true} = {}) => {
            const {issueNumber} = file("SCM_AUTHOR", ids.repositoryId, title, false)
            const workEffortId = taskOf(ids.repositoryId, issueNumber)
            if (!hasOrganization) unruled(WORK, {workEffortId}, {organizationPartyId: null})
            const above = "SCM_ABOVE_" + issueNumber
            if (isAbove) {
                task(above, ids.projectId)
                lib.set(WORK, {workEffortId}, {parentWorkEffortId: above})
            }
            const project = markFirst ? "SCM_ORG" : "SCM_OTHER"
            const write = {workEffortId: isAbove ? above : workEffortId, rootWorkEffortId: project, ...fields}
            const calls = [
                ["SCM_STAFF", marking, {input: {siteId: SITE, ...marks(issueNumber)}}],
                ["SCM_MANAGER", name, write]
            ]
            const told = markFirst ? atOnce(calls[0], calls[1]) : atOnce(calls[1], calls[0])
            const {confidential} = lib.row(M + "SmithyIssue", {repositoryId: ids.repositoryId, issueNumber})
            const {workEffortTypeEnumId, workEffortName, parentWorkEffortId} = lib.row(WORK, {workEffortId})
            out[title] = [
                ...told,
                confidential,
                projectOf(workEffortId) === ids.companion,
                // nothing else of a refused write is there
                workEffortTypeEnumId === "WetTask" && workEffortName === title && !parentWorkEffortId,
                !isAbove || projectOf(above) === write.rootWorkEffortId
            ].join()
        }
        for (const [way, name] of Object.entries(ways))
            for (const markFirst of [true, false])
                meet(way + (markFirst ? ", marked first" : ", moved first"), name, {markFirst, isAbove: way === "above"})
        // no task any more by the same write, and shown to more people
        meet("update as an event", ways.update, {fields: {workEffortTypeEnumId: "WetEvent", visibilityEnumId: "WevWorkGroup"}})
        // with the project that it has, as a form gives it back
        for (const way of ["task", "update"])
            meet(way + " in its project", ways[way], {fields: {rootWorkEffortId: ids.projectId, workEffortName: "Renamed"}})
        // and under a task there, whose organization it takes: a project that had none when the task was made
        unruled(WORK, {workEffortId: ids.projectId}, {organizationPartyId: "ORG_ZIZI_SERVICES"})
        task("SCM_PARENT", ids.projectId)
        meet("update under another", ways.update, {
            fields: {rootWorkEffortId: ids.projectId, parentWorkEffortId: "SCM_PARENT"},
            hasOrganization: false
        })
        return {out}
    },
    then({out}) {
        Object.keys(out).length == 14
        Object.entries(out).filter(([, found]) => found !== ",waits,Y,true,true,true").join(" | ") == ""
    }
})
feature("a move that a field rule of a sub-task refuses says nothing of a hidden sub-task that the rule holds too", {
    when() {
        // a milestone that is read only: a sub-task in it does not go to another project, and the refusal names it
        const flow = {statusFlowId: "SCM_KEEPS"}
        make("moqui.basic.StatusFlow", {...flow, statusTypeId: "WorkEffort", description: "Keeps its milestone"})
        make(WORK.replace("WorkEffort", "WorkFlow"), flow)
        make(WORK.replace("WorkEffort", "WorkFieldRule"), {
            ...flow,
            workFieldRuleId: "SCM_KEPT",
            fieldName: "milestone",
            ruleEnumId: "WfrReadOnly"
        })
        for (const project of ["SCM_FROM", "SCM_AWAY"]) {
            task(project, null, {workEffortTypeEnumId: "WetProject", purposeEnumId: null})
            on(project, "SCM_MANAGER", "Manager")
        }
        task("SCM_MILESTONE", "SCM_FROM", {workEffortTypeEnumId: "WetMilestone", purposeEnumId: null})
        // one of an organization, with an app that opens work items, is told of an item by its name
        const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
        lib.privileged(() => grants.workItemScreen("SCM_SCREEN"))
        make("moqui.security.UserGroupMember", {userGroupId: "SCM_SCREEN", userId: "SCM_MANAGER", fromDate: 1000})
        make("mantle.party.PartyRelationship", {
            fromPartyId: "SCM_MANAGER",
            fromRoleTypeId: "Employee",
            toPartyId: "ORG_ZIZI_SERVICES",
            toRoleTypeId: "OrgInternal",
            relationshipTypeEnumId: "PrtEmployee",
            fromDate: 1000
        })
        task("SCM_OVER", "SCM_FROM")
        const hold = workEffortId => {
            lib.set(WORK, {workEffortId}, {...flow, parentWorkEffortId: "SCM_OVER"})
            make(WORK + "Assoc", {
                workEffortId: "SCM_MILESTONE",
                toWorkEffortId: workEffortId,
                workEffortAssocTypeEnumId: "WeatMilestone",
                fromDate: 1000
            })
        }
        const move = () =>
            lib.service("SCM_MANAGER", "mantle.work.TaskServices.update#Task", {
                workEffortId: "SCM_OVER",
                rootWorkEffortId: "SCM_AWAY"
            }).message || ""
        task("SCM_SEEN", "SCM_FROM")
        hold("SCM_SEEN")
        const alone = move()
        const {issueNumber} = file("SCM_AUTHOR", ids.repositoryId, "Held hole", true)
        const hidden = taskOf(ids.repositoryId, issueNumber)
        hold(hidden)
        const beside = move()
        // with nothing else to refuse it the move is done, and the hidden one is where it was
        lib.set(WORK, {workEffortId: "SCM_SEEN"}, {parentWorkEffortId: null})
        const free = move()
        return {alone, beside, free, over: projectOf("SCM_OVER"), stays: projectOf(hidden) === ids.companion}
    },
    then({alone, beside, free, over, stays}) {
        alone.includes("SCM_SEEN") == true
        beside == alone
        free == ""
        over == "SCM_AWAY"
        stays == true
    }
})
