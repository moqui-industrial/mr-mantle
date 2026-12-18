// Production's approvals on the one approval model (mantle.approval; plans/archive/Data-Model-Review.md M5, R35, R40, S3, §12 #39;
// plans/archive/data-model-review/Work.md 3 "Approvals and decisions"). Each production form is an ApprovalKind on its own record: a
// loss (WakProductionLoss), an overproduction request (WakOverproduction), a stop (WakDowntime), a schedule change
// (WakScheduleChange), a substitution (WakSubstitution) and an amendment (WakAmendment: a method approver, then a supervisor)
// of a run, a staged release (WakStagedRelease) and a cost review (WakCostReview) of a run, and a start override of an
// operation (WakStartOverride). The fact stays on its own row (the loss, the stop, the change); its approval is the engine's.
//
// The requester never decides it unless the production policy in effect lets a supervisor approve their own
// (ProductionPolicy.allowSelfApproval Y: S3's rule, now the model's): the hook answers that policy as the kind's self-approval
// where no rule says otherwise, and the engine refuses the requester (by party and by user) and the record's contributors.
// A request made and decided in one action (a staged release or a start override a supervisor gives at once, R40) names the
// person who asked (requestedByUserId), who is then the requester.
//
// Who decides: the holders of the kind's permission (PRODUCTION_SUPERVISE; METHOD_APPROVE for an amendment's first step)
// among the users who work for the run's organization (the notices and the inbox), and any holder of the permission the domain
// admitted to the record (mayDecide: the caller of a production decision service, whose run scope the service checked first).
// Who holds a permission is read as ProductAccess.has reads it (an administrator holds every one).
//
// A kind's own facts come from the module of its form, which exports approvalKinds[approvalKindEnumId]:
//   run(recordId): the run (WorkEffort) the record is of, whose organization and facility the policy is read for;
//   revision(recordId): what the request is bound to (the record's own revision);
//   describe(recordId): {label, message} (the notice's fields, never an amount);
//   defaultSteps(recordId): optional, the record's default steps ({sequenceNum, approverPermissionId, roleText});
//   defaultApplies(recordId): optional, false when the record needs no approval.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {denied} = lib

const engine = () => ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")
const approvers = () => ec.resource.script("component://mr-mantle/service/mantle/account/AccountingApprovers.js")
const productionPolicy = () => ec.resource.script("component://mr-mantle/service/mantle/work/ProductionPolicy.js")
const access = () => ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js")
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")

// The module of each kind's form; its approvalKinds[kind] gives the kind's facts.
const modules = {
    WakProductionLoss: "ProductionQuantities",
    WakOverproduction: "ProductionQuantities",
    WakDowntime: "ProductionDowntime",
    WakScheduleChange: "ProductionSchedule",
    WakSubstitution: "ProductionChanges",
    WakAmendment: "ProductionChanges",
    WakStagedRelease: "ProductionOrders",
    WakStartOverride: "ProductionShopFloor",
    WakCostReview: "ProductionCosts"
}
function definitionOf(approvalKindEnumId) {
    const name = modules[approvalKindEnumId]
    if (!name) throw new Error("Not a production kind of approval: " + approvalKindEnumId)
    const definition = ec.resource.script("component://mr-mantle/service/mantle/work/" + name + ".js").approvalKinds?.[
        approvalKindEnumId
    ]
    if (!definition) throw new Error("Production kind " + approvalKindEnumId + " has no definition in " + name + ".js")
    return definition
}
// The organization a run's approvals are of (D1): the run's, else its owner.
const organizationOf = run => run?.organizationPartyId || run?.ownerPartyId || null
// Whether the production policy in effect for the run lets a supervisor approve their own (S3).
function selfAllowed(run) {
    return !!run && productionPolicy().selfApprovalAllowed(organizationOf(run), run.facilityId)
}

// ===== the hook (mantle.work.ProductionServices.answer#ApprovalKind, define#Kind) =====
function answerKind(p) {
    const kindId = text(p.approvalKindEnumId)
    const recordId = p.recordId == null ? null : text(p.recordId)
    switch (p.hookOperation) {
        case "kind":
            return Object.assign(
                {defaultRoleText: "Production supervisor", approvers: true, holdsPermission: true},
                // an amendment's method step is decided by a method approver, who need not supervise production
                kindId === "WakAmendment" ? {decidePermissionIds: ["METHOD_APPROVE"]} : {}
            )
        case "approvers":
            // the users of the run's organization, for the notices and the inbox; a rule naming a user, a group or a person is
            // the engine's own route
            if (!(p.isDefault === true || p.isDefault === "true" || text(p.approverRoleEnumId) === "AprPermission"))
                return {candidateUserIds: null}
            return {candidateUserIds: approvers().usersOf(text(p.organizationPartyId))}
        case "mayDecide": {
            // a holder of the step's permission (or the kind's) whom a production decision service admitted to the record
            const userId = text(p.userId)
            const kindRow = lib.one("mantle.approval.ApprovalKind", {approvalKindEnumId: kindId})
            const permissions = text(p.approverPermissionId)
                ? [text(p.approverPermissionId)]
                : [kindRow?.decidePermissionId || "PRODUCTION_SUPERVISE"].concat(
                      kindId === "WakAmendment" ? ["METHOD_APPROVE"] : []
                  )
            return {mayDecide: !!userId && access().heldBy([userId], permissions).length > 0}
        }
        case "holdsPermission":
            return approvers().holdsPermission(p)
        case "revision":
            return recordId ? {revision: String(definitionOf(kindId).revision(recordId))} : {}
        case "describe":
            return recordId ? definitionOf(kindId).describe(recordId) : {}
        case "facts": {
            const definition = definitionOf(kindId)
            const run = recordId ? definition.run(recordId) : null
            const answer = {selfApprovalAllowed: selfAllowed(run) ? "Y" : null}
            if (recordId && definition.defaultSteps) answer.defaultSteps = definition.defaultSteps(recordId) || []
            if (recordId && definition.defaultApplies) answer.defaultApplies = definition.defaultApplies(recordId) !== false
            return answer
        }
        case "candidates":
        case "completed":
            return {}
    }
    throw new Error("Unknown approval hook operation " + p.hookOperation)
}

// ===== what the forms call =====
// A request of a record's approval by the caller (or, with requestedByUserId, by the person the caller names as having
// asked), with a justification; answers the engine's summary.
function ask(approvalKindEnumId, recordId, run, options = {}) {
    return engine().request({
        approvalKindEnumId,
        recordId,
        organizationPartyId: organizationOf(run),
        requestedByUserId: options.requestedByUserId || null,
        subjectPartyId: options.subjectPartyId || null,
        justification: options.justification || null,
        systemRequest: !!options.systemRequest
    })
}
// The caller's decision of the record's approval waiting (approve, refuse with a reason): the engine's answer ({complete,
// statusId, approvalId, approvalDecisionId}). Refused: SELF_APPROVAL (the requester or a contributor, unless the policy allows
// it), NOT_APPROVER, NOT_PENDING, REVISION_CHANGED, REASON_REQUIRED.
function decide(approvalKindEnumId, recordId, run, decision = "approve", reason = null, options = {}) {
    return engine().decide(
        {
            approvalKindEnumId,
            recordId,
            organizationPartyId: organizationOf(run),
            decision,
            reason: reason || null,
            approvalStepIds: options.approvalStepIds || null,
            recordRevision: options.recordRevision || null
        },
        options.engineOptions || {}
    )
}
// One action (R40): the request, by the person named as having asked (the caller when none is named), and the caller's
// approval at once; a refusal (SELF_APPROVAL: the caller asked for it and the policy does not allow it) undoes both with the
// service's transaction. With options.complete (R40: no request waits) an approval a rule leaves waiting for more is refused
// too (APPROVAL_REQUIRED), and both are undone.
function askAndApprove(approvalKindEnumId, recordId, run, options = {}) {
    const asked = ask(approvalKindEnumId, recordId, run, options)
    const decided = decide(approvalKindEnumId, recordId, run, "approve", options.reason || null)
    if (options.complete && !decided.complete)
        denied(
            "APPROVAL_REQUIRED",
            "A rule of the organization asks for more approvers than one supervisor; this is one supervisor's action and is not left waiting"
        )
    return Object.assign({}, decided, {approvalId: asked.approvalId})
}
// The latest approval of the record (the run's organization) as the engine summarizes it, or null.
function summary(approvalKindEnumId, recordId, run) {
    return engine().summary(approvalKindEnumId, recordId, organizationOf(run))
}
// Whether the record's approval still holds at the action that consumes it (R14): {holds, approvalId, reason}.
function holds(approvalKindEnumId, recordId, run) {
    return engine().holds(approvalKindEnumId, recordId, organizationOf(run))
}
// Who decided the record's latest approval and when ({decidedByUserId, decisionDate, decisionEnumId, isSelfApproved}), for
// a reader that showed the columns the approval had on the row; null when none decided it.
function lastDecision(approvalKindEnumId, recordEntityName, recordId) {
    const decisions = engine().decisionsOfRecord(recordEntityName, recordId, approvalKindEnumId)
    const last = decisions[decisions.length - 1]
    return last
        ? {
              approvalId: last.approvalId,
              decidedByUserId: last.decidedByUserId || null,
              decisionDate: last.decisionDate || null,
              decisionEnumId: last.decisionEnumId,
              isSelfApproved: last.isSelfApproved === "Y" ? "Y" : "N",
              reason: last.reason || null
          }
        : null
}
// The latest approval of each of a page of records of a kind, in two reads (the approvals, then their decisions), for a list
// that shows who asked and who decided: a Map of recordId to {approvalId, statusId, recordRevision, requestedByUserId,
// requestedDate, justification, decidedByUserId, decisionDate, decisionEnumId, reason, isSelfApproved} (the decision fields
// of the latest decision, empty while none was made).
function latestByRecords(approvalKindEnumId, recordEntityName, recordIds) {
    const ids = Array.from(new Set((recordIds || []).filter(Boolean).map(String)))
    const found = new Map()
    if (!ids.length) return found
    const approvals = Array.from(
        lib
            .find("mantle.approval.Approval")
            .condition({approvalKindEnumId, recordEntityName})
            .condition("recordId", "in", ids)
            .orderBy(["-requestedDate", "-approvalId"])
            .list()
    )
    for (const approval of approvals) if (!found.has(approval.recordId)) found.set(approval.recordId, approval)
    const approvalIds = Array.from(found.values()).map(row => row.approvalId)
    const lastOf = new Map()
    if (approvalIds.length)
        for (const decision of Array.from(
            lib.find("mantle.approval.ApprovalDecision").condition("approvalId", "in", approvalIds).orderBy("decisionDate").list()
        ))
            lastOf.set(decision.approvalId, decision)
    const out = new Map()
    for (const [recordId, approval] of found) {
        const decision = lastOf.get(approval.approvalId) || null
        out.set(recordId, {
            approvalId: approval.approvalId,
            statusId: approval.statusId,
            recordRevision: approval.recordRevision || null,
            requestedByUserId: approval.requestedByUserId || null,
            requestedDate: approval.requestedDate || null,
            justification: approval.justification || null,
            decidedByUserId: decision?.decidedByUserId || null,
            decisionDate: decision?.decisionDate || null,
            decisionEnumId: decision?.decisionEnumId || null,
            reason: decision?.reason || null,
            isSelfApproved: decision?.isSelfApproved === "Y" ? "Y" : "N"
        })
    }
    return out
}
// The ids of the records of a kind whose approval waits (ApvPending) in the organizations given (all with null): a list's
// "needs approval" filter.
function waitingRecordIds(approvalKindEnumId, organizationPartyIds = null) {
    let query = lib.find("mantle.approval.Approval").condition({approvalKindEnumId, statusId: "ApvPending"})
    if (organizationPartyIds) query = query.condition("organizationPartyId", "in", organizationPartyIds)
    return Array.from(query.selectField("recordId").list()).map(row => row.recordId)
}
// The engine's refusal of the caller's own request, in production's words (SELF_APPROVAL_DENIED, as S3's check answered).
function refusingOwn(work, what) {
    try {
        return work()
    } catch (error) {
        if (lib.reasonCode(error) === "SELF_APPROVAL")
            denied("SELF_APPROVAL_DENIED", "You asked for " + what + "; another supervisor must approve it")
        throw error
    }
}

;({
    answerKind,
    ask,
    decide,
    askAndApprove,
    summary,
    holds,
    lastDecision,
    latestByRecords,
    waitingRecordIds,
    refusingOwn,
    organizationOf,
    selfAllowed,
    execute: (op, parameters) => {
        if (op !== "answerKind") throw new Error("Unknown production approval operation " + op)
        return answerKind(parameters)
    }
})
