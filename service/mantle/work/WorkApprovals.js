// Work's approvals on the one approval model (mantle.approval; plans/archive/Data-Model-Review.md M5, R35; plans/archive/data-model-review/Work.md
// 3 "Approvals and decisions"). Each form is an ApprovalKind on its own record, and the domain's own row keeps its lifecycle:
// - WakMilestone, a milestone's gate (mantle.work.ProjectServices request#, approve#, refuse#, cancel#MilestoneApproval) on the
//   milestone WorkEffort: one step, whose candidate is the party the gate names (WorkEffortSetting WstApproverParty, a manager
//   or a client contact, read when the gate is asked); the approver's users decide, or one who manages the project records the
//   approver's decision for them (the engine's recordFor: decidedByPartyId the approver, recordedByUserId the manager). The one
//   who asked never decides. The file put to the approver (the estimate) and the approver named are MilestoneApprovalFact.
//   Its revision is the gate's approver: a gate given to someone else is a new question.
// - WakProcedure, a maintenance procedure (MaintenanceProcedures.js) on its template root: a holder of WORK_PROCESS_APPROVE of
//   its organization, not one who authored it since it was last approved (its ApprovalContributor rows) unless the
//   organization's MaintenancePolicy.procedureSelfApproval is Y. Its revision is its latest authored change.
// - WakRoutingRelease and WakBomRelease, a method's release (Routings.js, Boms.js, MethodReleases.js) on the routing WorkEffort or
//   the ProductBom: a holder of METHOD_APPROVE of the method's organization, not the one who asked for the release; the release
//   (MethodReleaseDecision) names its approval. Its revision is the method's draft fingerprint.
// - WakAllocation, an allocation of a person to a project (mantle.work.ResourceServices) on the WorkEffortAllocation: a holder of
//   ALLOCATION_APPROVE who sees the project, not the one who asked for it unless a rule of the organization allows it. Its
//   revision is what it allocates (the person, role, skill, days and hours).
// The notices stay the domains' own (MilestoneApproval, WorkProcessApproval, RoutingRelease, BomRelease, AllocationRequest): the
// kinds have no topic, so the engine sends none.
// hemp: mr-mantle:process/PlanProject
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, uncheckedCall, denied} = lib

const engine = () => ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")
const approvers = () => ec.resource.script("component://mr-mantle/service/mantle/account/AccountingApprovers.js")
const access = () => ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js")

const WORK = "mantle.work.effort.WorkEffort"
const BOM = "mantle.product.bom.ProductBom"
const ALLOCATION = "mantle.work.effort.WorkEffortAllocation"
const SETTING = "mantle.work.effort.WorkEffortSetting"
const MAINTENANCE_POLICY = "mantle.work.maintenance.MaintenancePolicy"
const APPROVAL = "mantle.approval.Approval"
const DECISION = "mantle.approval.ApprovalDecision"
const CONTRIBUTOR = "mantle.approval.ApprovalContributor"
const MILESTONE_FACT = "mantle.work.effort.MilestoneApprovalFact"
const ACCOUNT = "moqui.security.UserAccount"
const {text, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")

// ===== the records =====
const workOf = id => (id ? one(WORK, {workEffortId: id}) : null)
// The organization a work effort's approvals are of (D1): its own, else its project's, else the project's owner.
function organizationOfWork(row) {
    if (!row) return null
    if (row.organizationPartyId) return row.organizationPartyId
    const root = row.rootWorkEffortId && row.rootWorkEffortId !== row.workEffortId ? workOf(row.rootWorkEffortId) : null
    return root?.organizationPartyId || root?.ownerPartyId || row.ownerPartyId || null
}
function settingOf(workEffortId, settingTypeEnumId) {
    return one(SETTING, {workEffortId, settingTypeEnumId})?.settingValue || null
}
const enabledAccounts = partyId =>
    partyId
        ? rows(ACCOUNT, {partyId}).filter(
              row => row.disabled !== "Y" && (lib.ms(row.terminateDate) ?? Infinity) > lib.ms(ec.user.nowTimestamp)
          )
        : []
// a party's name, else its pseudo ID; another user's personal contact by its pseudo ID (EntityLib partyName). Read for each
// reader: an approval's notice keeps only the record's ids.
const partyName = partyId => lib.partyName(partyId, {pseudoId: true})
// The latest change of a record by its authors (ApprovalContributor), in milliseconds: a procedure's revision.
function latestContribution(recordEntityName, recordId) {
    return Math.max(0, ...rows(CONTRIBUTOR, {recordEntityName, recordId}).map(row => lib.ms(row.lastDate) ?? 0))
}
// The latest approval of a kind on a record that was approved (its decision date), or null.
function lastApprovedDate(approvalKindEnumId, recordEntityName, recordId) {
    const approval = Array.from(
        find(APPROVAL, {approvalKindEnumId, recordEntityName, recordId})
            .condition("statusId", "in", ["ApvApproved", "ApvVoided"])
            .orderBy("-closedDate")
            .limit(1)
            .list()
    )[0]
    return approval?.closedDate || null
}
// An allocation's revision, what its approval is bound to and its approver's decision names: the person, role, skill, days and hours.
const allocationFields = ["partyId", "roleTypeId", "skillTypeEnumId", "fromDate", "thruDate", "hoursPerWeek", "allocationPercent"]
const allocationRevision = row =>
    "v1:" +
    ec.resource.digestText(JSON.stringify(allocationFields.map(field => (row[field] == null ? null : String(row[field])))), "sha256")

// Each kind: its records' organization, revision, words and the organization's self-approval answer.
const kinds = {
    WakMilestone: {
        organizationOf: id => organizationOfWork(workOf(id)),
        revision: id => "gate:" + (settingOf(id, "WstApproverParty") || ""),
        describe: id => {
            const milestone = workOf(id)
            const project = milestone?.rootWorkEffortId ? workOf(milestone.rootWorkEffortId) : null
            return {
                label: "milestone " + (milestone?.workEffortName || id),
                message: {
                    workEffortId: id,
                    milestoneName: milestone?.workEffortName || id,
                    rootWorkEffortId: milestone?.rootWorkEffortId || null,
                    projectName: project?.workEffortName || milestone?.rootWorkEffortId || ""
                }
            }
        }
    },
    WakProcedure: {
        organizationOf: id => workOf(id)?.ownerPartyId || null,
        revision: id => "a:" + latestContribution(WORK, id),
        describe: id => {
            const root = workOf(id)
            return {
                label: "procedure " + (root?.workEffortName || id),
                message: {workEffortId: id, workEffortName: root?.workEffortName || id}
            }
        },
        facts: (id, p) => {
            const policy = Array.from(
                find(MAINTENANCE_POLICY, {organizationPartyId: text(p.organizationPartyId) || "_NA_"})
                    .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
                    .orderBy("-fromDate")
                    .limit(1)
                    .list()
            )[0]
            // the authors of the draft since it was last approved: a new draft's authors start again
            return {
                selfApprovalAllowed: yes(policy?.procedureSelfApproval) ? "Y" : null,
                contributorsSince: lastApprovedDate("WakProcedure", WORK, id)
            }
        }
    },
    WakRoutingRelease: {
        organizationOf: id => {
            const routing = workOf(id)
            return routing?.organizationPartyId || routing?.ownerPartyId || null
        },
        revision: id => {
            const routing = workOf(id)
            return routing
                ? ec.resource.script("component://mr-mantle/service/mantle/work/Routings.js").revision(lib.map(routing))
                : "0"
        },
        describe: id => {
            const routing = workOf(id)
            return {
                label: "routing " + (routing?.workEffortName || id),
                message: {workEffortId: id, methodName: routing?.workEffortName || id}
            }
        },
        // who wrote the draft since the routing's last release does not release it (Routings.js records them)
        facts: id => ({contributorsSince: lastApprovedDate("WakRoutingRelease", WORK, id)})
    },
    WakBomRelease: {
        organizationOf: id => one(BOM, {productBomId: id})?.organizationPartyId || null,
        revision: id => {
            const bom = one(BOM, {productBomId: id})
            return bom ? ec.resource.script("component://mr-mantle/service/mantle/product/Boms.js").revision(lib.map(bom)) : "0"
        },
        describe: id => {
            const bom = one(BOM, {productBomId: id})
            return {
                label: "BOM " + (bom?.bomName || bom?.productId || id),
                message: {productBomId: id, productId: bom?.productId || null, methodName: bom?.bomName || bom?.productId || id}
            }
        },
        // who wrote the draft since the BOM's last release does not release it (Boms.js records them)
        facts: id => ({contributorsSince: lastApprovedDate("WakBomRelease", BOM, id)})
    },
    WakAllocation: {
        organizationOf: id => {
            const row = one(ALLOCATION, {workEffortAllocationId: id})
            return row ? organizationOfWork(workOf(row.rootWorkEffortId)) : null
        },
        revision: id => {
            const row = one(ALLOCATION, {workEffortAllocationId: id})
            return row ? allocationRevision(row) : "0"
        },
        describe: id => {
            const row = one(ALLOCATION, {workEffortAllocationId: id})
            const project = row ? workOf(row.rootWorkEffortId) : null
            return {
                label:
                    "allocation of " +
                    (row?.partyId ? partyName(row.partyId) : "a placeholder") +
                    " to " +
                    (project?.workEffortName || ""),
                message: {
                    workEffortAllocationId: id,
                    rootWorkEffortId: row?.rootWorkEffortId || null,
                    projectName: project?.workEffortName || ""
                }
            }
        }
    }
}
function kindOf(approvalKindEnumId) {
    const kind = kinds[text(approvalKindEnumId)]
    if (!kind) throw new Error("Not a work kind of approval: " + approvalKindEnumId)
    return kind
}
const roleTexts = {
    WakMilestone: "The gate's approver",
    WakProcedure: "Procedure approver",
    WakRoutingRelease: "Method approver",
    WakBomRelease: "Method approver",
    WakAllocation: "Allocation approver"
}

// ===== the hook (mantle.work.WorkApprovalServices.answer#ApprovalKind, define#Kind) =====
function answerKind(p) {
    const kindId = text(p.approvalKindEnumId)
    const kind = kindOf(kindId)
    const recordId = p.recordId == null ? null : text(p.recordId)
    const milestone = kindId === "WakMilestone"
    const routed = p.isDefault === true || p.isDefault === "true" || text(p.approverRoleEnumId) === "AprPermission"
    switch (p.hookOperation) {
        case "kind":
            return {defaultRoleText: roleTexts[kindId], approvers: true, holdsPermission: true}
        case "approvers": {
            if (milestone) {
                // the gate's approver, as asked (the request's fact), else as the gate names them now: their enabled users,
                // and the party itself, whose decision one who manages the project may record
                const fact = p.approvalId ? one(MILESTONE_FACT, {approvalId: text(p.approvalId)}) : null
                const approverPartyId = fact?.approverPartyId || (recordId ? settingOf(recordId, "WstApproverParty") : null)
                if (!approverPartyId) return {candidateUserIds: [], candidatePartyIds: []}
                return {
                    candidateUserIds: enabledAccounts(approverPartyId).map(row => row.userId),
                    candidatePartyIds: [approverPartyId]
                }
            }
            // the users of the organization holding the kind's permission, for the inbox; a rule naming a user, a group or a
            // person is the engine's own route
            if (!routed) return {candidateUserIds: null}
            return {candidateUserIds: approvers().usersOf(text(p.organizationPartyId))}
        }
        case "mayDecide": {
            // a holder of the permission whom the domain's service admitted to the record (it checked the record's scope)
            if (milestone || !routed) return {mayDecide: false}
            const kindRow = one("mantle.approval.ApprovalKind", {approvalKindEnumId: kindId})
            const permission = text(p.approverPermissionId) || kindRow?.decidePermissionId
            const userId = text(p.userId)
            return {mayDecide: !!userId && !!permission && access().heldBy([userId], [permission]).length > 0}
        }
        case "holdsPermission":
            // a gate's approver needs no permission: the gate names them
            if (milestone) return {heldUserIds: Array.from(p.userIds || [])}
            return approvers().holdsPermission(p)
        case "revision":
            return recordId ? {revision: String(kind.revision(recordId))} : {}
        case "describe":
            return recordId ? kind.describe(recordId) : {}
        case "facts":
            return recordId && kind.facts ? kind.facts(recordId, p) : {}
        case "candidates":
        case "completed":
            return {}
    }
    throw new Error("Unknown approval hook operation " + p.hookOperation)
}

// ===== what the forms call =====
const organizationOf = (approvalKindEnumId, recordId) => kindOf(approvalKindEnumId).organizationOf(text(recordId))
// The latest approval of a record of a kind, as the engine summarizes it, or null.
function summary(approvalKindEnumId, recordId) {
    return engine().summary(approvalKindEnumId, recordId, organizationOf(approvalKindEnumId, recordId))
}
function latest(approvalKindEnumId, recordEntityName, recordId) {
    return (
        Array.from(
            find(APPROVAL, {approvalKindEnumId, recordEntityName, recordId: text(recordId)})
                .orderBy(["-requestedDate", "-approvalId"])
                .limit(1)
                .list()
        )[0] || null
    )
}
// Whether a record's approval still holds at the action that consumes it (R14).
function holds(approvalKindEnumId, recordId) {
    return engine().holds(approvalKindEnumId, recordId, organizationOf(approvalKindEnumId, recordId))
}
// A request by the caller, with the justification; systemRequest: the record's own (no requester).
function ask(approvalKindEnumId, recordId, justification = null, systemRequest = false) {
    return engine().request({
        approvalKindEnumId,
        recordId: text(recordId),
        organizationPartyId: organizationOf(approvalKindEnumId, recordId),
        justification: text(justification) || null,
        systemRequest
    })
}
// The caller's decision of the record's waiting approval; recordFor: the party whose decision the caller records.
function decide(approvalKindEnumId, recordId, decision = "approve", reason = null, recordForPartyId = null) {
    return engine().decide(
        Object.assign(
            {
                approvalKindEnumId,
                recordId: text(recordId),
                organizationPartyId: organizationOf(approvalKindEnumId, recordId),
                decision,
                reason: text(reason) || null
            },
            recordForPartyId ? {decidedForPartyId: recordForPartyId} : {}
        ),
        recordForPartyId ? {recordFor: true} : {}
    )
}
// A waiting request withdrawn (the record changed, the request cancelled): closed with the reason.
function withdraw(approvalKindEnumId, recordId, reason) {
    return engine().recordChanged(approvalKindEnumId, text(recordId), {always: true, reason: text(reason) || null})
}
// An author's change of a record that is, or will be, approved (a procedure's definition).
function contribute(recordEntityName, recordId) {
    engine().contribute(recordEntityName, text(recordId))
}
// The release's approval at the release (R14: evaluated at the action): the caller decides the request waiting for the method;
// with none, the method asks it itself (no requester: the draft is released, not submitted) and the caller decides it at once.
// Either way the engine refuses who asked and who wrote the draft since its last release (its ApprovalContributor rows),
// unless a rule of the kind allows self-approval, and an organization's rules (a quorum, steps) apply. Answers {complete,
// approvalId}; refused as the engine refuses (SELF_APPROVAL).
function releaseDecision(approvalKindEnumId, recordId, reason) {
    const organizationPartyId = organizationOf(approvalKindEnumId, recordId)
    const waiting = engine().summary(approvalKindEnumId, recordId, organizationPartyId)
    const approvalId = waiting?.waiting ? waiting.approvalId : ask(approvalKindEnumId, recordId, reason, true).approvalId
    const decided = decide(approvalKindEnumId, recordId, "approve", reason)
    return {complete: decided.complete, approvalId: decided.approvalId || approvalId}
}
// Who decided an approval last and when ({decidedByUserId, decidedByPartyId, recordedByUserId, decisionDate, decisionEnumId,
// reason}), or null.
function lastDecisionOf(approvalId) {
    if (!approvalId) return null
    const last = Array.from(find(DECISION, {approvalId}).orderBy("-decisionDate").limit(1).list())[0]
    return last
        ? {
              approvalDecisionId: last.approvalDecisionId,
              decidedByUserId: last.decidedByUserId || null,
              decidedByPartyId: last.decidedByPartyId || null,
              recordedByUserId: last.recordedByUserId || null,
              decisionDate: last.decisionDate || null,
              decisionEnumId: last.decisionEnumId,
              reason: last.reason || null
          }
        : null
}

// ===== a milestone's gate =====
// A gate's request as its readers read the old row: approvalId, workEffortId, approverPartyId, statusId (the Approval's:
// ApvPending, ApvApproved, ApvRefused, ApvSuperseded when withdrawn or the gate changed), workEffortContentId,
// requestedByUserId, requestedDate, requestComments, decidedByUserId (the user who entered it), decidedDate, decisionComments,
// recordedFor (Y: a manager recorded the approver's decision) and closeReason.
function milestoneRequestOf(approval) {
    if (!approval) return null
    const fact = one(MILESTONE_FACT, {approvalId: approval.approvalId})
    const decision = lastDecisionOf(approval.approvalId)
    return {
        approvalId: approval.approvalId,
        workEffortId: approval.recordId,
        approverPartyId: fact?.approverPartyId || null,
        statusId: approval.statusId,
        workEffortContentId: fact?.workEffortContentId || null,
        requestedByUserId: approval.requestedByUserId || null,
        requestedDate: approval.requestedDate || null,
        requestComments: approval.justification || null,
        decidedByUserId: decision ? decision.recordedByUserId || decision.decidedByUserId : null,
        decidedByPartyId: decision?.decidedByPartyId || null,
        decidedDate: decision?.decisionDate || approval.closedDate || null,
        decisionComments: decision?.reason || approval.closeReason || null,
        recordedFor: decision ? (decision.recordedByUserId ? "Y" : "N") : null,
        closeReason: approval.closeReason || null
    }
}
// A milestone's gate requests, newest first (limit), as milestoneRequestOf reads each.
function milestoneRequests(workEffortId, limit = 20) {
    return Array.from(
        find(APPROVAL, {approvalKindEnumId: "WakMilestone", recordEntityName: WORK, recordId: text(workEffortId)})
            .orderBy(["-requestedDate", "-approvalId"])
            .limit(limit)
            .list()
    ).map(milestoneRequestOf)
}
const latestMilestoneRequest = workEffortId => milestoneRequestOf(latest("WakMilestone", WORK, workEffortId))
// The milestones among ids whose gate's request waits.
function awaitingMilestones(workEffortIds) {
    const ids = Array.from(new Set((workEffortIds || []).map(text).filter(Boolean)))
    const out = new Set()
    for (let i = 0; i < ids.length; i += 500)
        for (const row of Array.from(
            find(APPROVAL, {approvalKindEnumId: "WakMilestone", recordEntityName: WORK, statusId: "ApvPending"})
                .condition("recordId", "in", ids.slice(i, i + 500))
                .selectField("recordId")
                .list()
        ))
            out.add(row.recordId)
    return out
}
// The gate requests waiting for an approver party (a client's own), newest first, as milestoneRequestOf reads each.
function milestoneRequestsAwaiting(approverPartyId, limit = 50) {
    const facts = rows(MILESTONE_FACT, {approverPartyId: text(approverPartyId) || "_NA_"})
    if (!facts.length) return []
    return Array.from(
        find(APPROVAL)
            .condition(
                "approvalId",
                "in",
                facts.map(row => row.approvalId)
            )
            .condition("statusId", "ApvPending")
            .orderBy("-requestedDate")
            .limit(limit)
            .list()
    ).map(milestoneRequestOf)
}
// A milestone's gate asked of its approver by the caller, with the comments and the file put to them (the estimate).
function askMilestone(workEffortId, approverPartyId, comments = null, workEffortContentId = null) {
    const asked = ask("WakMilestone", workEffortId, comments)
    uncheckedCall("create#" + MILESTONE_FACT, {
        approvalId: asked.approvalId,
        organizationPartyId: organizationOf("WakMilestone", workEffortId),
        workEffortId: text(workEffortId),
        approverPartyId,
        workEffortContentId: text(workEffortContentId) || null
    })
    return asked
}
// The decision of a milestone's waiting gate: the approver's own (their user), else recorded for the approver by the caller.
function decideMilestone(workEffortId, decision, reason = null) {
    const request = latestMilestoneRequest(workEffortId)
    if (!request || request.statusId !== "ApvPending") denied("NOT_PENDING", "No approval waits on this milestone")
    const callerPartyId = ec.user.userAccount?.partyId || null
    const recordFor = callerPartyId && callerPartyId === request.approverPartyId ? null : request.approverPartyId
    return decide("WakMilestone", workEffortId, decision, reason, recordFor)
}

// ===== an allocation =====
// An allocation's latest approval as its readers read the old columns: approvalId, statusId, requestedByUserId, requestedDate,
// reviewedByUserId (who decided it), reviewedDate, reviewComments (a rejection's reason); every field null when none was asked.
function allocationApprovalOf(approval) {
    const decision = approval ? lastDecisionOf(approval.approvalId) : null
    return {
        approvalId: approval?.approvalId || null,
        statusId: approval?.statusId || null,
        requestedByUserId: approval?.requestedByUserId || null,
        requestedDate: approval?.requestedDate || null,
        reviewedByUserId: decision?.decidedByUserId || null,
        reviewedDate: decision?.decisionDate || null,
        reviewComments: decision?.decisionEnumId === "AdrRefused" ? decision.reason : null
    }
}
const allocationApproval = workEffortAllocationId =>
    allocationApprovalOf(latest("WakAllocation", ALLOCATION, workEffortAllocationId))
// The latest approval of each allocation of ids (allocationApprovalOf), by id.
function allocationApprovals(workEffortAllocationIds) {
    const ids = Array.from(new Set((workEffortAllocationIds || []).map(text).filter(Boolean)))
    const latestOf = {}
    for (let i = 0; i < ids.length; i += 500)
        for (const row of Array.from(
            find(APPROVAL, {approvalKindEnumId: "WakAllocation", recordEntityName: ALLOCATION})
                .condition("recordId", "in", ids.slice(i, i + 500))
                .orderBy(["requestedDate", "approvalId"])
                .list()
        ))
            latestOf[row.recordId] = row
    return Object.fromEntries(ids.map(id => [id, allocationApprovalOf(latestOf[id] || null)]))
}
// The allocations whose approval the user asked for.
function allocationsRequestedBy(userId) {
    if (!text(userId)) return []
    return Array.from(
        new Set(
            Array.from(
                find(APPROVAL, {
                    approvalKindEnumId: "WakAllocation",
                    recordEntityName: ALLOCATION,
                    requestedByUserId: text(userId)
                })
                    .selectField("recordId")
                    .list()
            ).map(row => row.recordId)
        )
    )
}
// Work on an allocation that leaves its request waiting (the requester's change of its days, a person named for a placeholder):
// the request waiting is bound to the allocation's terms after it.
function keepAllocationWaiting(workEffortAllocationId, work) {
    return engine().keepWaiting("WakAllocation", [text(workEffortAllocationId)], work)
}
// An allocation is decided, or changed, as the caller read it (its revision and status): it is locked for the transaction and one
// changed since is refused. Check the caller's right first.
function requireAllocationRead(workEffortAllocationId, recordRevision, statusId) {
    const row = find(ALLOCATION, {workEffortAllocationId}).forUpdate(true).one()
    lib.requireRevision(
        "This allocation changed since it was read; open it again",
        recordRevision,
        row?.statusId === statusId ? allocationRevision(row) : null
    )
}
// A request that waits, changed since beforeRevision in what its approver decides: the approvers are told of it as it is now (a
// notice names the revision), and the notices of its terms before are done with.
function askAgain(workEffortAllocationId, beforeRevision) {
    if (allocationRevision(one(ALLOCATION, {workEffortAllocationId})) === beforeRevision) return
    ec.service
        .sync()
        .name("mantle.work.ResourceServices.notify#Allocation")
        .parameters({workEffortAllocationId, change: "requested"})
        .call()
}
// Whether the user asked for the allocation, or wrote it (its ApprovalContributor): another approver decides what they widen.
function allocationAuthor(workEffortAllocationId) {
    const userId = ec.user.userId
    return (
        !!userId &&
        (allocationApproval(workEffortAllocationId).requestedByUserId === userId ||
            engine().contributorsOf(ALLOCATION, text(workEffortAllocationId)).includes(userId))
    )
}
// Whether an allocation's changed fields go past those it has: days outside its own, more hours a week or a larger percent (or one
// in place of the other, which do not compare), another role or skill.
function allocationWidens(current, fields) {
    const day = value => (/^\d{4}-\d{2}-\d{2}/.test(String(value)) ? String(value).slice(0, 10) : new Date(Number(value)).toISOString().slice(0, 10))
    const more = field => fields[field] != null && (current[field] == null || Number(String(fields[field])) > Number(String(current[field])))
    const other = field => Object.hasOwn(fields, field) && (fields[field] || null) !== (current[field] || null)
    return (
        day(fields.fromDate) < day(current.fromDate) ||
        day(fields.thruDate) > day(current.thruDate) ||
        more("hoursPerWeek") ||
        more("allocationPercent") ||
        other("roleTypeId") ||
        other("skillTypeEnumId")
    )
}

;({
    answerKind,
    allocationAuthor,
    allocationRevision,
    requireAllocationRead,
    askAgain,
    allocationWidens,
    allocationApproval,
    allocationApprovals,
    allocationsRequestedBy,
    keepAllocationWaiting,
    organizationOf,
    organizationOfWork,
    summary,
    latest,
    holds,
    ask,
    decide,
    withdraw,
    contribute,
    releaseDecision,
    lastDecisionOf,
    lastApprovedDate,
    milestoneRequestOf,
    milestoneRequests,
    latestMilestoneRequest,
    awaitingMilestones,
    milestoneRequestsAwaiting,
    askMilestone,
    decideMilestone
})
