// The one approval engine (plans/archive/Data-Model-Review.md M5, R4, R14; the design: plans/archive/data-model-review/People.md 3.5), generalized
// from People's (humanres/Approvals.js, which is now People's adapter over it). A domain calls it after its own checks:
// request, recordChanged, keepWaiting, summary, decide, record, requirementsFor, assignStep, reroute, inbox, contribute, holds,
// askUnmet and reask. It never decides who may change rules or ask: the domain does, and the engine checks who may decide.
//
// The records (entity/approval/ApprovalEntities.xml):
// - a kind (ApprovalKind) names its subject's entity, its hook service (define#Kind in ApprovalServices.xml: the revision, the
//   notice's text, the parties it keeps from deciding, its match facts, the default step's candidates, what a completed approval
//   does), its topic, the permission a decider holds and the step taken when no rule is in effect;
// - a rule (ApprovalPolicy) of an organization and kind is one required step, dated; the rows in effect that match the request
//   and are of its most specific scope are its route (rows of one sequenceNum parallel, a later sequenceNum waiting for each
//   earlier one); AprFallback rows name who decides a step no one else may;
// - a request (Approval) is bound to its record's revision and keeps the steps it asked for (ApprovalStep, with the rule's
//   meaning then) and who wrote what each covers (ApprovalStepContributor); its decisions (ApprovalDecision) are facts of their
//   own; an ApprovalStepAssignment gives a step to someone beside its route when no one else may decide it; ApprovalContributor
//   rows name the authors of a record, who do not decide it.
//
// Evaluating a request (evaluate) resolves the requirements in force now and pairs each with the step that asked for it (the
// same rule row, else a predecessor of it, of the same meaning and sequenceNum: who a rule names is not its meaning); a
// requirement no step covers is asked for as a new step (reconcile, at a request, a reroute with the approval locked, a
// decision and askUnmet), and a step no requirement covers stays as history. A step is done when its quorum of distinct
// deciding parties approved it and none of those approvals expired. The stage waiting is the lowest sequenceNum with a step not
// done. Who may decide a waiting step (candidatesOf): those of its role, not excluded (the requester, the person it is about,
// an author of what the step covers, unless the rule allows self-approval; a party the hook excludes; under separation, a
// decider of another sequenceNum; one who already voted), on the organization's staff now with an enabled account holding the
// kind's permissions;
// while they are fewer than the votes still needed, the step's alternate, then the organization's fallback for the kind; and
// whoever an assignment gives it to. A step with fewer candidates than it needs waits, visibly, for an assignment.
//
// Deciding (decide): the approval locked and read again, the revision the caller read (a notice's), the steps it named (a notice
// authorizes only those), a reason for a refusal or a return, the caller's authority rechecked on the steps waiting now. One
// decision per user and step: a retry answers the first, and an operation key replays its first answer. A refusal refuses the
// approval and a return returns it; the last approval approves it and calls the hook's completed. A domain that authorized the
// caller to enter another party's answer (decide's recordFor) records it as that party's decision, the caller recordedByUserId.
// A requester the domain names (request's requestedByUserId: R40's supervisor naming who asked) is the requester, self as one.
//
// The requests and decisions are written past the entity filters of the user's grant, as the user still: the domain has answered
// for who asks and the engine for who decides, and the record's organization need not be one the user works for, or there is none
// (a milestone of a project staffed from several companies, or of a client's own).
// hemp: mr-mantle:process/DecideApproval
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const people = ec.resource.script("component://mr-mantle/service/mantle/humanres/People.js")
const receipts = ec.resource.script("component://framework/service/org/moqui/OperationReceipt.js")
const {find, one, rows, denied, call, uncheckedCall, dateText} = lib
const ms = lib.ms

const KIND = "mantle.approval.ApprovalKind"
const POLICY = "mantle.approval.ApprovalPolicy"
const APPROVAL = "mantle.approval.Approval"
const STEP = "mantle.approval.ApprovalStep"
const DECISION = "mantle.approval.ApprovalDecision"
const ASSIGNMENT = "mantle.approval.ApprovalStepAssignment"
const CONTRIBUTOR = "mantle.approval.ApprovalContributor"
const STEP_CONTRIBUTOR = "mantle.approval.ApprovalStepContributor"
const RELATIONSHIP = "mantle.party.PartyRelationship"
const ACCOUNT = "moqui.security.UserAccount"
const MESSAGE = "moqui.security.user.NotificationMessage"
const MESSAGE_USER = "moqui.security.user.NotificationMessageUser"
const statusTexts = {
    ApvPending: "Waiting for approval",
    ApvApproved: "Approved",
    ApvRefused: "Refused",
    ApvReturned: "Returned for correction",
    ApvSuperseded: "Superseded by a change",
    ApvVoided: "Voided"
}
const decisionTexts = {AdrApproved: "Approved", AdrRefused: "Refused", AdrReturned: "Returned"}
const decisionEnums = {approve: "AdrApproved", refuse: "AdrRefused", return: "AdrReturned"}
const closingStatus = {AdrRefused: "ApvRefused", AdrReturned: "ApvReturned"}
const viaTexts = {
    AviRoute: "route",
    AviAlternate: "alternate",
    AviFallback: "fallback",
    AviAssignment: "assignment",
    AviAuthority: "authority"
}
// a parent chain longer than this is taken to be a cycle
const maxDepth = 50
// the rows one page of a reroute, an inbox scan or an owner lookup reads
const pageSize = 500
// the most waiting approvals an inbox evaluates to find a user's (the rest are reported as truncated)
const inboxEvaluateCap = 500
// a recordRevision longer than this is stored as its hash (R4)
const revisionMax = 255
// the hook answers of a kind that do not change during a run (its permissions and texts), by kind
const kindCache = {}

const {text, yes, nowMillis: nowMs} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const unique = values => Array.from(new Set(values))
const effective = value => (value == null || value === "" ? nowMs() : ec.user.timestampMillis(value))
const stampOf = row => ms(row?.lastUpdatedStamp) ?? 0
const plain = row => (row?.getMap ? row.getMap() : Object.assign({}, row || {}))

// ===== kinds and their hooks =====
function kindOf(approvalKindEnumId) {
    const id = text(approvalKindEnumId)
    const kind = id ? one(KIND, {approvalKindEnumId: id}) : null
    if (!kind) denied("KIND_INVALID", "Choose a kind of approval")
    return kind
}
// A hook operation of a kind (define#Kind): its out-parameters, {} for a kind without a hook. A hook that fails is the caller's
// failure: what it answers decides who may decide.
function hook(kind, hookOperation, parameters = {}) {
    if (!kind.hookServiceName) return {}
    return call(kind.hookServiceName, Object.assign({}, parameters, {approvalKindEnumId: kind.approvalKindEnumId, hookOperation}))
}
// What a kind answers of itself (hookOperation kind), once a run: the permissions a decider holds (any of decidePermissionIds
// beside the kind's own, every one of readPermissionIds beside its read permission), the default step's role text, and the role
// texts the domain uses in place of the generic ones.
function kindInfo(kind) {
    const cached = kindCache[kind.approvalKindEnumId]
    if (cached) return cached
    const answer = hook(kind, "kind")
    const info = {
        decidePermissionIds: unique(
            [kind.decidePermissionId].concat(Array.from(answer.decidePermissionIds || [])).filter(Boolean)
        ),
        readPermissionIds: unique([kind.readPermissionId].concat(Array.from(answer.readPermissionIds || [])).filter(Boolean)),
        defaultRoleText: answer.defaultRoleText || null,
        roleTexts: Object.assign({}, answer.roleTexts || {}),
        // the hook answers who may decide a step itself (approvers, mayDecide): a kind whose deciders are not found by the
        // organization's staff (an accounting approver of any organization the user works for, an all-organizations holder)
        approvers: yes(answer.approvers),
        // the hook answers who holds the kind's permissions by the domain's own check (holdsPermission), in place of the
        // engine's read of group grants: an administrator holds every permission there, as ProductAccess.has reads it
        holdsPermission: yes(answer.holdsPermission),
        // the kind whose rules an organization's are when it has none of this kind's (an agreement approved as an order is)
        ruleKindEnumId: text(answer.ruleKindEnumId) || null
    }
    kindCache[kind.approvalKindEnumId] = info
    return info
}
// The kind's subject entity: a name given must be it.
function recordEntityOf(kind, recordEntityName) {
    const given = text(recordEntityName)
    if (given && given !== kind.recordEntityName) denied("RECORD_INVALID", given + " is not the subject of this kind of approval")
    return kind.recordEntityName
}
// A record's revision as its kind answers it, else its last change; hashed when it is longer than the field.
function revisionOf(kind, recordId) {
    let revision = hook(kind, "revision", {recordEntityName: kind.recordEntityName, recordId}).revision
    if (revision == null) {
        const definition = ec.entity.getEntityDefinition(kind.recordEntityName)
        const pkField = definition ? Array.from(definition.getPkFieldNames())[0] : null
        const row = pkField ? one(kind.recordEntityName, {[pkField]: recordId}) : null
        revision = String(ms(row?.lastUpdatedStamp) ?? 0)
    }
    revision = String(revision)
    return revision.length > revisionMax ? "sha256:" + ec.resource.digestText(revision, "sha256") : revision
}
// What the kind's notice and lists say of a record: {label, message}; never an amount on a lock screen (the hook's rule).
function describe(kind, recordId) {
    const answer = hook(kind, "describe", {recordEntityName: kind.recordEntityName, recordId})
    return {label: answer.label || kind.approvalKindEnumId + " " + recordId, message: Object.assign({}, answer.message || {})}
}
const factsOf = approval => ({
    recordEntityName: approval.recordEntityName,
    recordId: approval.recordId,
    approvalId: approval.approvalId || null,
    organizationPartyId: approval.organizationPartyId,
    departmentPartyId: approval.departmentPartyId || null,
    subjectPartyId: approval.subjectPartyId || null,
    requestedByPartyId: approval.requestedByPartyId || null,
    requestedByUserId: approval.requestedByUserId || null,
    amount: approval.amount ?? null,
    currencyUomId: approval.currencyUomId || null
})

// ===== who may decide =====
// The enabled accounts of the parties ({partyId: [userId]}): not disabled, not terminated.
function accountsOf(partyIds) {
    const found = {}
    if (!partyIds.length) return found
    const now = nowMs()
    for (const row of Array.from(find(ACCOUNT).condition("partyId", "in", partyIds).list())) {
        if (row.disabled === "Y" || (ms(row.terminateDate) ?? Infinity) <= now) continue
        ;(found[row.partyId] || (found[row.partyId] = [])).push(row.userId)
    }
    return found
}
// The groups that hold any of the permissions now.
function groupsHolding(permissions) {
    if (!permissions.length) return []
    return unique(
        Array.from(find("moqui.security.UserGroupPermission").condition("userPermissionId", "in", permissions).list())
            .filter(row => lib.active(row))
            .map(row => row.userGroupId)
    )
}
// The users among userIds who hold one of the permissions through a group they are an active member of (ALL_USERS for all).
function usersHolding(userIds, permissions) {
    if (!userIds.length) return new Set()
    const groupIds = groupsHolding(permissions)
    if (!groupIds.length) return new Set()
    if (groupIds.includes("ALL_USERS")) return new Set(userIds)
    return new Set(
        Array.from(
            find("moqui.security.UserGroupMember")
                .condition("userId", "in", userIds)
                .condition("userGroupId", "in", groupIds)
                .list()
        )
            .filter(row => lib.active(row))
            .map(row => row.userId)
    )
}
// The users among userIds who may decide a step of the kind: one of its decide permissions and every read permission, held
// through a group, or as the kind's hook reads it when it answers holdsPermission (People's kinds keep the group read).
// stepPermissions: the step's own (its rule's approverPermissionId), required of every decider of it beside the kind's.
function authorizedUsers(kind, userIds, stepPermissions = []) {
    const info = kindInfo(kind)
    const required = unique(info.readPermissionIds.concat(stepPermissions.filter(Boolean)))
    if (info.holdsPermission) {
        const ids = unique(userIds.filter(Boolean))
        if (!ids.length) return new Set()
        const held = hook(kind, "holdsPermission", {
            userIds: ids,
            permissionIds: info.decidePermissionIds,
            requiredPermissionIds: required
        }).heldUserIds
        return new Set(Array.from(held || []).filter(userId => ids.includes(userId)))
    }
    let found = usersHolding(unique(userIds.filter(Boolean)), info.decidePermissionIds)
    for (const permission of required) {
        const holding = usersHolding(Array.from(found), [permission])
        found = new Set(Array.from(found).filter(userId => holding.has(userId)))
    }
    return found
}
// The people of the organization's staff (a current employee or agent of it) among partyIds.
function staffOf(partyIds, organizationPartyId, at) {
    if (!partyIds.length) return []
    return unique(
        Array.from(
            people
                .current(
                    find(RELATIONSHIP)
                        .condition("relationshipTypeEnumId", "in", ["PrtEmployee", "PrtAgent"])
                        .condition("toPartyId", organizationPartyId)
                        .condition("fromPartyId", "in", partyIds),
                    at
                )
                .selectField("fromPartyId")
                .list()
        ).map(row => row.fromPartyId)
    )
}
// The staff of the organization whose account holds a permission now.
function holdersOf(permission, organizationPartyId, at) {
    const groupIds = groupsHolding([permission])
    if (!groupIds.length) return []
    const members = Array.from(find("moqui.security.UserGroupMember").condition("userGroupId", "in", groupIds).list())
    const userIds = unique(members.filter(row => lib.active(row)).map(row => row.userId))
    if (!userIds.length) return []
    const partyIds = unique(
        Array.from(find(ACCOUNT).condition("userId", "in", userIds).list())
            .map(row => row.partyId)
            .filter(Boolean)
    )
    return staffOf(partyIds, organizationPartyId, at)
}
// The departments at and above a department, up to its organization (department rows only), on the date.
function departmentChain(departmentPartyId, organizationPartyId, at) {
    const chain = []
    let current = departmentPartyId
    for (let depth = 0; current && current !== organizationPartyId && depth < maxDepth; depth++) {
        if (!one("mantle.party.PartyRole", {partyId: current, roleTypeId: "OrgDepartment"})) break
        chain.push(current)
        const parent = Array.from(
            people
                .current(find(RELATIONSHIP).condition({relationshipTypeEnumId: "PrtOrgRollup", fromPartyId: current}), at)
                .list()
        )[0]
        current = parent?.toPartyId || null
    }
    return chain
}
// The lead of a unit on the date: its current Manager membership.
function leadOf(unitPartyId, at) {
    const row = Array.from(
        people
            .current(
                find(RELATIONSHIP).condition({
                    relationshipTypeEnumId: "PrtMember",
                    toPartyId: unitPartyId,
                    fromRoleTypeId: "Manager"
                }),
                at
            )
            .orderBy("-fromDate")
            .list()
    )[0]
    return row?.fromPartyId || null
}

// ===== requirements: the rules in force for a request =====
// The rule rows in effect for an organization and kind on the date, by sequenceNum.
function rulesInEffect(organizationPartyId, approvalKindEnumId, at) {
    return Array.from(
        people
            .current(find(POLICY).condition({organizationPartyId, approvalKindEnumId}), at)
            .orderBy(["sequenceNum", "fromDate"])
            .list()
    )
}
// A rule row's meaning: what a decision of a step asked under it answers, kept by its successor when a change leaves it as it
// was. Not the people it names (a named approver, a user, an alternate: an approver who leaves or hands the rule over changes
// who may decide, not the decision required), nor the row's dates, description and reason.
const meaningFields = [
    "approvalKindEnumId",
    "departmentPartyId",
    "subjectPartyId",
    "fromAmount",
    "thruAmount",
    "currencyUomId",
    "sequenceNum",
    "approverRoleEnumId",
    "approverUserGroupId",
    "approverPermissionId",
    "quorum",
    "selfApprovalAllowed",
    "separateApprover",
    "expiryDays"
]
// A rule for one person says so and not for whom: the only one it can fit is the request's own, whose id a party merge changes.
const meaningOf = row => {
    const values = meaningFields.map(field =>
        row[field] == null ? null : field === "subjectPartyId" ? "person" : String(row[field])
    )
    return ec.resource.digestText(JSON.stringify(values), "sha256").slice(0, 32)
}
// Whether an amount band matches the request: a row with no band matches any; a band in another currency, or a request with
// no amount, matches none.
function inBand(row, facts) {
    if (row.fromAmount == null && row.thruAmount == null) return true
    if (facts.amount == null || (row.currencyUomId && row.currencyUomId !== facts.currencyUomId)) return false
    const amount = toDecimal(facts.amount)
    if (row.fromAmount != null && amount.compare(toDecimal(row.fromAmount)) < 0) return false
    if (row.thruAmount != null && amount.compare(toDecimal(row.thruAmount)) >= 0) return false
    return true
}
// The requirements in force for a request now: the rule rows that match its facts and are of its most specific scope (a row
// naming its person, then the nearest department at or above its own, then the organization's), narrowed by the hook's match
// facts; else the kind's default step, unless the hook says it does not apply to the record (defaultApplies false: nothing is
// required of it, or the rules in effect none of which fits are a missing rule); else none (POLICY_REQUIRED at a request).
// Each: its rule (or the default), sequenceNum, meaning, quorum, expiry, self-approval, separation and how it was chosen (basis).
// The hook's facts answer comes with them (answer), so an evaluation asks it once.
function requirementsOf(kind, facts, at) {
    let rules = rulesInEffect(facts.organizationPartyId, kind.approvalKindEnumId, at)
    // an organization with no rule of the kind that makes a step takes the steps of the kind the hook names, when it names one,
    // and keeps its own fallbacks (the other kind's fallbacks are that kind's)
    const ruleKindEnumId = kindInfo(kind).ruleKindEnumId
    if (ruleKindEnumId && !rules.some(row => row.approverRoleEnumId !== "AprFallback"))
        rules = rules.concat(
            rulesInEffect(facts.organizationPartyId, ruleKindEnumId, at).filter(row => row.approverRoleEnumId !== "AprFallback")
        )
    const fallbackRows = rules.filter(row => row.approverRoleEnumId === "AprFallback")
    const chain = departmentChain(facts.departmentPartyId, facts.organizationPartyId, at)
    const scored = []
    for (const row of rules) {
        if (row.approverRoleEnumId === "AprFallback") continue
        if (row.subjectPartyId && row.subjectPartyId !== facts.subjectPartyId) continue
        if (row.departmentPartyId && !chain.includes(row.departmentPartyId)) continue
        if (!inBand(row, facts)) continue
        const scope = row.subjectPartyId ? 1000 : row.departmentPartyId ? 500 - chain.indexOf(row.departmentPartyId) : 0
        scored.push({row, scope, rank: 0})
    }
    // the domain's own match facts (a purchase rule's category and facility, a sales rule's discount): the rows that fit the
    // record and how specific each is; a hook answering nothing leaves the base match as it is. The same answer says whether
    // the default step applies, the organization's own self-approval default, and who each rule's authors are.
    const answer = hook(
        kind,
        "facts",
        Object.assign({}, facts, {
            approvalPolicyIds: scored.map(item => item.row.approvalPolicyId),
            ruleCount: rules.length - fallbackRows.length
        })
    )
    if (scored.length && answer.matchedPolicies != null) {
        const ranks = Object.fromEntries(
            Array.from(answer.matchedPolicies).map(item => [item.approvalPolicyId, Number(item.rank || 0)])
        )
        for (let index = scored.length - 1; index >= 0; index--) {
            if (!(scored[index].row.approvalPolicyId in ranks)) scored.splice(index, 1)
            else scored[index].rank = ranks[scored[index].row.approvalPolicyId]
        }
    }
    const selfDefault = text(answer.selfApprovalAllowed) || null
    // the domain's part of each rule's meaning (its extension's match facts: a sales rule's type and discount, a purchase rule's
    // category and facility), so a successor that changes only those asks a new step
    const domainMeanings = answer.ruleMeanings || {}
    const fallbacks = fallbackRows.map(row => ({
        partyId: row.approverPartyId,
        userId: row.approverUserId,
        approvalPolicyId: row.approvalPolicyId
    }))
    if (scored.length) {
        const topScope = Math.max(...scored.map(item => item.scope))
        const atScope = scored.filter(item => item.scope === topScope)
        const topRank = Math.max(...atScope.map(item => item.rank))
        const chosen = atScope.filter(item => item.rank === topRank).map(item => item.row)
        const first = chosen[0]
        const basis = first.subjectPartyId ? "subject" : first.departmentPartyId ? "department" : "organization"
        return {
            basis,
            departmentPartyId: basis === "department" ? first.departmentPartyId : null,
            fallbacks,
            requirements: chosen.map(row =>
                requirementOfRow(kind, row, basis, selfDefault, domainMeanings[row.approvalPolicyId])
            ),
            answer
        }
    }
    if (!kind.defaultRoleEnumId || answer.defaultApplies === false || answer.defaultApplies === "false")
        return {basis: "none", departmentPartyId: null, fallbacks, requirements: [], answer}
    // the hook may answer the record's default steps itself (defaultSteps: an amendment of a run asks a method approver, then a
    // supervisor), each a step of the holders of its permission, in its sequenceNum
    const defaultSteps = Array.from(answer.defaultSteps || [])
    return {
        basis: "default",
        departmentPartyId: null,
        fallbacks,
        requirements: defaultSteps.length
            ? defaultSteps.map(step => defaultStepRequirement(kind, step, selfDefault))
            : [defaultRequirement(kind, facts, selfDefault)],
        answer
    }
}
// selfDefault: the organization's own policy where the rule says nothing (the hook's facts selfApprovalAllowed: a purchase
// rule "as the buying policy", accounting's allowAccountingSelfApproval), before the kind's default.
// domainMeaning: the hook's text of the rule's own match facts (facts ruleMeanings), part of its meaning.
function requirementOfRow(kind, row, basis, selfDefault = null, domainMeaning = null) {
    const baseMeaning = meaningOf(row)
    return {
        approvalPolicyId: row.approvalPolicyId,
        sequenceNum: Number(row.sequenceNum || 1),
        ruleRevision:
            domainMeaning == null || domainMeaning === ""
                ? baseMeaning
                : ec.resource.digestText(baseMeaning + ":" + String(domainMeaning), "sha256").slice(0, 32),
        quorum: Math.max(1, Number(row.quorum || 1)),
        expiryDays: row.expiryDays == null ? null : Number(row.expiryDays),
        selfApprovalAllowed: row.selfApprovalAllowed || selfDefault || kind.selfApprovalAllowed || "N",
        separateApprover: row.separateApprover || kind.separateApprover || "N",
        basis,
        rule: {
            approverRoleEnumId: row.approverRoleEnumId,
            approverUserId: row.approverUserId || null,
            approverUserGroupId: row.approverUserGroupId || null,
            approverPartyId: row.approverPartyId || null,
            approverPermissionId: row.approverPermissionId || null,
            alternatePartyId: row.alternatePartyId || null,
            departmentPartyId: row.departmentPartyId || null,
            subjectPartyId: row.subjectPartyId || null,
            fromAmount: row.fromAmount == null ? null : String(row.fromAmount),
            thruAmount: row.thruAmount == null ? null : String(row.thruAmount),
            currencyUomId: row.currencyUomId || null
        }
    }
}
// The kind's default step (no rule in effect): one step of its default role, whose candidates the hook may name; a manager's
// step about no one (a position) is its department head's.
function defaultRequirement(kind, facts, selfDefault = null) {
    const role = kind.defaultRoleEnumId === "AprManager" && !facts.subjectPartyId ? "AprDepartmentHead" : kind.defaultRoleEnumId
    return {
        approvalPolicyId: null,
        sequenceNum: 1,
        ruleRevision: "default:" + kind.defaultRoleEnumId,
        quorum: 1,
        expiryDays: null,
        selfApprovalAllowed: selfDefault || kind.selfApprovalAllowed || "N",
        separateApprover: kind.separateApprover || "N",
        basis: "default",
        isDefault: true,
        rule: {approverRoleEnumId: role}
    }
}
// One of the default steps a hook names (facts defaultSteps): {sequenceNum, approverPermissionId, roleText}, a step of the
// holders of its permission (AprPermission), which every decider of it must hold.
function defaultStepRequirement(kind, step, selfDefault = null) {
    const sequenceNum = Math.max(1, Number(step.sequenceNum || 1))
    const permission = text(step.approverPermissionId) || null
    return {
        approvalPolicyId: null,
        sequenceNum,
        ruleRevision: "default:AprPermission:" + (permission || "") + ":" + sequenceNum,
        quorum: 1,
        expiryDays: null,
        selfApprovalAllowed: selfDefault || kind.selfApprovalAllowed || "N",
        separateApprover: kind.separateApprover || "N",
        basis: "default",
        isDefault: true,
        roleText: text(step.roleText) || null,
        rule: {approverRoleEnumId: "AprPermission", approverPermissionId: permission}
    }
}
// A step covers a requirement of the same meaning and sequenceNum: first one asked under the same rule row, then one asked under
// a predecessor of it (a dated change, a handover) that meant the same.
const sameMeaning = (step, requirement) =>
    step.ruleRevision === requirement.ruleRevision && Number(step.sequenceNum) === requirement.sequenceNum
const sameRow = (step, requirement) =>
    (step.approvalPolicyId || null) === (requirement.approvalPolicyId || null) && sameMeaning(step, requirement)
function pairSteps(requirements, steps) {
    const used = new Set()
    const paired = requirements.map(requirement => {
        const step = steps.find(row => !used.has(row.approvalStepId) && sameRow(row, requirement)) || null
        if (step) used.add(step.approvalStepId)
        return step
    })
    requirements.forEach((requirement, index) => {
        if (paired[index]) return
        const step = steps.find(row => !used.has(row.approvalStepId) && sameMeaning(row, requirement)) || null
        if (step) used.add(step.approvalStepId)
        paired[index] = step
    })
    return {paired, used}
}

// ===== candidates =====
// The candidates of a step's role ({partyIds} or {userIds}), before who may decide: a user, a group's members, a person, the
// manager of the person it is about (the head of its department for a request about no one), the head of the nearest
// department with one, the holders of a permission on the organization's staff; the default step's from the hook when it names
// them.
function roleCandidates(kind, requirement, facts, at) {
    const rule = requirement.rule
    if (requirement.isDefault) {
        const named = hook(kind, "candidates", Object.assign({}, facts, {at: new Date(at)})).candidatePartyIds
        if (named != null) return {partyIds: Array.from(named)}
    }
    const headOf = () => {
        for (const departmentPartyId of departmentChain(
            rule.departmentPartyId || facts.departmentPartyId,
            facts.organizationPartyId,
            at
        )) {
            const lead = leadOf(departmentPartyId, at)
            if (lead) return {partyIds: [lead], of: departmentPartyId}
        }
        return {partyIds: [], of: rule.departmentPartyId || facts.departmentPartyId || null}
    }
    switch (rule.approverRoleEnumId) {
        case "AprUser":
            return {userIds: rule.approverUserId ? [rule.approverUserId] : []}
        case "AprGroup":
            return {
                userIds: rule.approverUserGroupId
                    ? unique(
                          rows("moqui.security.UserGroupMember", {userGroupId: rule.approverUserGroupId})
                              .filter(row => lib.active(row))
                              .map(row => row.userId)
                      )
                    : []
            }
        case "AprParty":
            return {partyIds: rule.approverPartyId ? [rule.approverPartyId] : []}
        case "AprDepartmentHead":
            return headOf()
        case "AprManager":
            if (!facts.subjectPartyId) return headOf()
            return {
                partyIds: people
                    .linesOf({reportPartyIds: [facts.subjectPartyId]}, at)
                    .filter(line => line.organizationPartyIds.includes(facts.organizationPartyId))
                    .map(line => line.managerPartyId),
                of: facts.subjectPartyId
            }
        case "AprPermission": {
            const permissions = rule.approverPermissionId ? [rule.approverPermissionId] : kindInfo(kind).decidePermissionIds
            return {partyIds: unique(permissions.flatMap(permission => holdersOf(permission, facts.organizationPartyId, at)))}
        }
    }
    return {partyIds: []}
}
// Users with their parties ({userIds, partyIds}), the party of each user read from its account.
function usersWithParties(userIds) {
    const ids = unique(userIds.filter(Boolean))
    const accounts = ids.length ? Array.from(find(ACCOUNT).condition("userId", "in", ids).list()) : []
    return {userIds: ids, partyIds: unique(accounts.map(row => row.partyId).filter(Boolean))}
}
// Who may not decide a request of the kind: self (the requester and the person it is about), the record's contributors (since
// the hook's date, when it gives one), the contributors the hook names for each rule (contributorsByPolicy: what each rule
// covers, its key "default" for the kind's default step), and the parties the hook excludes (who never decide, whatever a rule
// allows). answer: the hook's facts answer already read for these facts (requirementsOf), else it is asked.
function exclusionsOf(kind, facts, approvalPolicyIds = [], answer = null) {
    answer = answer || hook(kind, "facts", Object.assign({}, facts, {approvalPolicyIds}))
    const sinceMs = ms(answer.contributorsSince)
    const contributors = rows(CONTRIBUTOR, {recordEntityName: facts.recordEntityName, recordId: facts.recordId}).filter(
        row => sinceMs == null || (ms(row.lastDate) ?? 0) >= sinceMs
    )
    const byPolicy = {}
    for (const [key, userIds] of Object.entries(answer.contributorsByPolicy || {})) byPolicy[key] = Array.from(userIds || [])
    return {
        self: unique([facts.requestedByPartyId, facts.subjectPartyId].filter(Boolean)),
        // the requester's user too, so a requester with no party is self as well
        selfUsers: unique([facts.requestedByUserId].filter(Boolean)),
        record: usersWithParties(contributors.map(row => row.userId)),
        byPolicy,
        hookPartyIds: unique(Array.from(answer.excludedPartyIds || []).filter(Boolean))
    }
}
const policyKey = requirement => requirement.approvalPolicyId || "default"
// Who wrote what a requirement's step covers ({userIds, partyIds}): its step's ApprovalStepContributor rows, with the record's
// contributors now unless the hook named the step's own; for a requirement not asked yet, the hook's for its rule, else the
// record's.
function stepContributors(exclusions, requirement, step) {
    if (step) {
        const kept = rows(STEP_CONTRIBUTOR, {approvalStepId: step.approvalStepId}).map(row => row.userId)
        const split = !!lib.json(step.requirementsJson, {}).contributorsSplit
        return usersWithParties(split ? kept : kept.concat(exclusions.record.userIds))
    }
    const named = exclusions.byPolicy[policyKey(requirement)]
    return named ? usersWithParties(named) : exclusions.record
}
// Whether a user is self for a step: the requester or the person it is about, or one who wrote what it covers.
const selfFor = (exclusions, contributors, userId, partyId) =>
    (!!partyId && (exclusions.self.includes(partyId) || contributors.partyIds.includes(partyId))) ||
    contributors.userIds.includes(userId) ||
    (exclusions.selfUsers || []).includes(userId)
// A decider's key, as a quorum and separation count them: their party, else their user (a decision of a user with no party).
const deciderKey = (partyId, userId) => partyId || "user:" + userId
// Who may decide a waiting step now ({partyId, userId, via} each) and how many more votes it needs. separationParties: the
// deciders (deciderKey) of another sequenceNum of the approval; voted: those who already approved this step; contributors: who
// wrote what the step covers.
function candidatesOf(kind, requirement, facts, at, context) {
    // the step's own permission (its rule's approverPermissionId) is required of every decider of it, whoever finds them: the
    // route, the hook's approvers or membership test, the alternate, the fallback, an assignment
    const stepPermissions = requirement.rule.approverPermissionId ? [requirement.rule.approverPermissionId] : []
    const selfAllowed = requirement.selfApprovalAllowed === "Y"
    const contributors = context.contributors || {userIds: [], partyIds: []}
    const blocked = new Set(context.exclusions.hookPartyIds.concat(context.voted))
    if (!selfAllowed) for (const partyId of context.exclusions.self.concat(contributors.partyIds)) blocked.add(partyId)
    if (requirement.separateApprover === "Y") for (const key of context.separationParties) blocked.add(key)
    const blockedUsers = new Set(selfAllowed ? [] : contributors.userIds.concat(context.exclusions.selfUsers || []))
    for (const key of blocked) if (String(key).startsWith("user:")) blockedUsers.add(String(key).slice(5))
    const found = []
    const seen = new Set()
    // parties: not blocked, on the staff now, an enabled account holding the permissions
    const pickParties = (partyIds, via) => {
        const open = unique(partyIds.filter(partyId => partyId && !blocked.has(partyId)))
        const staff = new Set(staffOf(open, facts.organizationPartyId, at))
        const accounts = accountsOf(open.filter(partyId => staff.has(partyId)))
        const authorized = authorizedUsers(kind, Object.values(accounts).flat(), stepPermissions)
        for (const partyId of open) {
            if (seen.has(partyId)) continue
            const userId = (accounts[partyId] || []).find(id => authorized.has(id) && !blockedUsers.has(id))
            if (!userId) continue
            seen.add(partyId)
            found.push({partyId, userId, via})
        }
    }
    // users named by the rule: an enabled account holding the permissions, its party not blocked
    const pickUsers = (userIds, via) => {
        const open = unique(userIds.filter(Boolean)).filter(userId => !blockedUsers.has(userId))
        if (!open.length) return
        const now = nowMs()
        const accounts = Array.from(find(ACCOUNT).condition("userId", "in", open).list()).filter(
            row => row.disabled !== "Y" && (ms(row.terminateDate) ?? Infinity) > now
        )
        const authorized = authorizedUsers(
            kind,
            accounts.map(row => row.userId),
            stepPermissions
        )
        for (const account of accounts) {
            const partyId = deciderKey(account.partyId, account.userId)
            if (!authorized.has(account.userId) || blocked.has(partyId) || seen.has(partyId)) continue
            seen.add(partyId)
            found.push({partyId: account.partyId || null, userId: account.userId, via})
        }
    }
    // a kind whose hook answers its approvers: the users it names (no staff filter: an approver of any organization they work
    // for, an all-organizations holder), each still with an enabled account holding the kind's permissions, not self, not a
    // contributor, not separated; null leaves the step to the engine's own route
    const info = kindInfo(kind)
    const hookFacts = info.approvers
        ? Object.assign({}, facts, {
              approvalPolicyId: requirement.approvalPolicyId || null,
              approverRoleEnumId: requirement.rule.approverRoleEnumId || null,
              approverPermissionId: requirement.rule.approverPermissionId || null,
              isDefault: !!requirement.isDefault,
              at: new Date(at)
          })
        : null
    const approversAnswer = hookFacts ? hook(kind, "approvers", hookFacts) : {}
    const answered = approversAnswer.candidateUserIds ?? null
    // the parties the hook names beside its users (candidatePartyIds: a client contact who may have no account yet), whose
    // decision another may record for them (decide's recordFor); they decide through their users alone
    const role =
        answered != null
            ? {
                  userIds: Array.from(answered),
                  partyIds: approversAnswer.candidatePartyIds ? Array.from(approversAnswer.candidatePartyIds) : undefined
              }
            : roleCandidates(kind, requirement, facts, at)
    if (role.userIds) pickUsers(role.userIds, "AviRoute")
    else pickParties(role.partyIds || [], "AviRoute")
    // the caller, when the hook's membership test admits them beside the users it lists (an all-organizations holder is not
    // listed, so the inbox and the notices do not go to every one of them), under the same checks
    const caller = context.callerUserId || null
    if (hookFacts && caller && !found.some(row => row.userId === caller) && !blockedUsers.has(caller)) {
        const admitted = hook(kind, "mayDecide", Object.assign({}, hookFacts, {userId: caller})).mayDecide
        if (yes(admitted)) pickUsers([caller], "AviAuthority")
    }
    const needed = Math.max(0, requirement.quorum - context.voted.length)
    if (found.length < needed && requirement.rule.alternatePartyId)
        pickParties([requirement.rule.alternatePartyId], "AviAlternate")
    if (found.length < needed && context.fallbacks.length) {
        pickParties(context.fallbacks.map(row => row.partyId).filter(Boolean), "AviFallback")
        pickUsers(context.fallbacks.map(row => row.userId).filter(Boolean), "AviFallback")
    }
    // an assignment of the step (authorized reassignment): its users meet the step's authority too
    if (context.approvalStepId) {
        const assigned = rows(ASSIGNMENT, {approvalStepId: context.approvalStepId}).filter(row => lib.active(row))
        if (assigned.length) {
            const accounts = Array.from(
                find(ACCOUNT)
                    .condition("userId", "in", unique(assigned.map(row => row.assignedUserId)))
                    .list()
            )
            pickParties(accounts.map(row => row.partyId).filter(Boolean), "AviAssignment")
        }
    }
    return {
        candidatePartyIds: role.partyIds || [],
        candidateUserIds: role.userIds || [],
        candidateOf: role.of || null,
        selfExcluded: (role.partyIds || []).some(partyId => context.exclusions.self.includes(partyId) && !selfAllowed),
        approvers: found,
        needed,
        unresolved: found.length < needed
    }
}

// ===== a request's state =====
const decisionsOf = approvalId =>
    rows(DECISION, {approvalId}).sort((a, b) => (ms(a.decisionDate) ?? 0) - (ms(b.decisionDate) ?? 0))
const stepsOf = approvalId =>
    rows(STEP, {approvalId}).sort(
        (a, b) =>
            Number(a.sequenceNum) - Number(b.sequenceNum) || String(a.approvalStepId).localeCompare(String(b.approvalStepId))
    )
const expired = (decision, at = nowMs()) => decision.expireDate != null && (ms(decision.expireDate) ?? Infinity) <= at
// A waiting request whose record's revision moved is superseded, whatever its row says.
function statusOf(approval, kind = kindOf(approval.approvalKindEnumId)) {
    if (approval.statusId !== "ApvPending") return approval.statusId
    return revisionOf(kind, approval.recordId) !== approval.recordRevision ? "ApvSuperseded" : "ApvPending"
}
// A request evaluated now: each requirement in force with the step that asked for it (null when none did yet), its votes and
// whether it is done; the stage waiting (the lowest sequenceNum with a requirement not done) with who may decide each of its
// requirements; and the steps no requirement covers now (history).
function evaluate(approval, options = {}) {
    const kind = options.kind || kindOf(approval.approvalKindEnumId)
    const at = nowMs()
    const facts = factsOf(approval)
    const resolved = requirementsOf(kind, facts, at)
    const steps = options.steps || stepsOf(approval.approvalId)
    const decisions = options.decisions || decisionsOf(approval.approvalId)
    const exclusions = exclusionsOf(
        kind,
        facts,
        resolved.requirements.map(requirement => requirement.approvalPolicyId).filter(Boolean),
        resolved.answer
    )
    const approvedOf = stepId =>
        unique(
            decisions
                .filter(row => row.approvalStepId === stepId && row.decisionEnumId === "AdrApproved" && !expired(row, at))
                .map(row => deciderKey(row.decidedByPartyId, row.decidedByUserId))
        )
    // a step withdrawn when its refused approval was asked again (reask) covers no requirement: it is history
    const {paired, used} = pairSteps(
        resolved.requirements,
        steps.filter(row => !lib.json(row.requirementsJson, {}).withdrawn)
    )
    const items = resolved.requirements.map((requirement, index) => {
        const step = paired[index]
        const voted = step ? approvedOf(step.approvalStepId) : []
        return {
            requirement,
            step,
            voted,
            done: voted.length >= requirement.quorum,
            contributors: stepContributors(exclusions, requirement, step)
        }
    })
    const open = items.filter(item => !item.done)
    const stage = open.length ? Math.min(...open.map(item => item.requirement.sequenceNum)) : null
    // who may decide each requirement not done (the stage waiting, and the later ones as they would be decided now)
    for (const item of items) {
        if (item.done) continue
        const sequence = item.requirement.sequenceNum
        const separationParties = unique(
            decisions
                .filter(row => row.decisionEnumId === "AdrApproved" && Number(row.sequenceNum) !== sequence)
                .map(row => deciderKey(row.decidedByPartyId, row.decidedByUserId))
        )
        item.waiting = sequence === stage
        item.route = candidatesOf(kind, item.requirement, facts, at, {
            exclusions,
            contributors: item.contributors,
            separationParties,
            voted: item.voted,
            fallbacks: resolved.fallbacks,
            approvalStepId: item.step?.approvalStepId || null,
            callerUserId: options.callerUserId || null
        })
    }
    return {
        kind,
        facts,
        basis: resolved.basis,
        departmentPartyId: resolved.departmentPartyId,
        fallbacks: resolved.fallbacks,
        items,
        waiting: items.filter(item => item.waiting),
        history: steps.filter(row => !used.has(row.approvalStepId)),
        exclusions,
        decisions,
        complete: !!items.length && !open.length
    }
}
// The requirements no step covers asked for as new steps of the request (at a request, a reroute and a decision: R14's
// supplemental request on the same revision); answers the evaluation with them.
// callerUserId: the user deciding, whom a hook's membership test may admit to a step (mayDecide).
function reconcile(approval, kind = kindOf(approval.approvalKindEnumId), callerUserId = null) {
    let state = evaluate(approval, {kind, callerUserId})
    const uncovered = state.items.filter(item => !item.step)
    if (!uncovered.length) return state
    for (const item of uncovered) {
        const requirement = item.requirement
        const split = !!state.exclusions.byPolicy[policyKey(requirement)]
        const created = uncheckedCall("create#" + STEP, {
            approvalId: approval.approvalId,
            approvalPolicyId: requirement.approvalPolicyId,
            sequenceNum: requirement.sequenceNum,
            ruleRevision: requirement.ruleRevision,
            quorum: requirement.quorum,
            expiryDays: requirement.expiryDays,
            selfApprovalAllowed: requirement.selfApprovalAllowed,
            separateApprover: requirement.separateApprover,
            requirementsJson: JSON.stringify({
                version: 1,
                requestedDate: nowMs(),
                basis: requirement.basis,
                isDefault: !!requirement.isDefault,
                rule: requirement.rule,
                facts: {
                    organizationPartyId: state.facts.organizationPartyId,
                    departmentPartyId: state.facts.departmentPartyId,
                    subjectPartyId: state.facts.subjectPartyId,
                    amount: state.facts.amount == null ? null : String(state.facts.amount),
                    currencyUomId: state.facts.currencyUomId,
                    recordRevision: approval.recordRevision
                },
                route: (item.route?.approvers || []).map(row => ({partyId: row.partyId, userId: row.userId, via: row.via})),
                contributorsSplit: split,
                excludedPartyIds: state.exclusions.hookPartyIds
            })
        })
        // who wrote what the step covers, as it was asked
        const accounts = Object.fromEntries(
            item.contributors.userIds.length
                ? Array.from(find(ACCOUNT).condition("userId", "in", item.contributors.userIds).list()).map(row => [
                      row.userId,
                      row.partyId
                  ])
                : []
        )
        for (const userId of item.contributors.userIds)
            uncheckedCall("create#" + STEP_CONTRIBUTOR, {
                approvalStepId: created.approvalStepId,
                userId,
                partyId: accounts[userId] || null
            })
    }
    return evaluate(approval, {kind, callerUserId})
}

// ===== notices =====
function noticeQuery(kind, approval) {
    return find(MESSAGE).condition({topic: kind.topic, recordEntityName: approval.recordEntityName, recordId: approval.recordId})
}
// The unread copies of a record's notices of the kind's topic, marked read so the request leaves every approver's list.
function clearNotices(approval, kind = kindOf(approval.approvalKindEnumId)) {
    if (!kind.topic) return 0
    const messageIds = Array.from(noticeQuery(kind, approval).selectField("notificationMessageId").list()).map(
        row => row.notificationMessageId
    )
    if (!messageIds.length) return 0
    let cleared = 0
    for (const user of Array.from(
        find(MESSAGE_USER).condition("notificationMessageId", "in", messageIds).condition("viewedDate", "is-null", null).list()
    )) {
        call("update#" + MESSAGE_USER, {
            notificationMessageId: user.notificationMessageId,
            userId: user.userId,
            viewedDate: ec.user.nowTimestamp
        })
        cleared++
    }
    return cleared
}
const stageLabel = (state, item) => {
    const stages = unique(state.items.map(row => row.requirement.sequenceNum)).sort((a, b) => a - b)
    return stages.length > 1
        ? "step " + (stages.indexOf(item.requirement.sequenceNum) + 1) + " of " + stages.length
        : "one approval"
}
// The steps waiting, to who may decide them: one message for the stage, naming the steps and revision it authorizes, unless the
// unread notices already go to them. A request no one may decide waits with no notice. To the candidates alone (directOnly): a
// subscription to every message of a topic receives none. A failure is logged and the change stays.
function notify(approval, state = null) {
    const kind = kindOf(approval.approvalKindEnumId)
    if (!kind.topic) return {notifiedCount: 0}
    try {
        state = state || evaluate(approval, {kind})
        const waiting = statusOf(approval, kind) === "ApvPending" ? state.waiting.filter(item => item.step) : []
        const userIds = unique(waiting.flatMap(item => item.route.approvers.map(row => row.userId)))
        const messageIds = Array.from(noticeQuery(kind, approval).selectField("notificationMessageId").list()).map(
            row => row.notificationMessageId
        )
        // the unread copies, and the notices they are of: those of this request naming the same steps stand
        const unreadRows = messageIds.length
            ? Array.from(
                  find(MESSAGE_USER)
                      .condition("notificationMessageId", "in", messageIds)
                      .condition("viewedDate", "is-null", null)
                      .list()
              )
            : []
        const unread = unique(unreadRows.map(row => row.userId))
        const unreadMessageIds = unique(unreadRows.map(row => row.notificationMessageId))
        const stepIds = waiting.map(item => item.step.approvalStepId)
        const sameSteps =
            !unreadMessageIds.length ||
            Array.from(
                find(MESSAGE).condition("notificationMessageId", "in", unreadMessageIds).selectField("messageJson").list()
            ).every(row => {
                const message = lib.json(row.messageJson, {})
                return message.approvalId === approval.approvalId && String(message.approvalStepIds || []) === String(stepIds)
            })
        if (sameSteps && unread.length === userIds.length && unread.every(userId => userIds.includes(userId)))
            return {notifiedCount: 0}
        clearNotices(approval, kind)
        if (!userIds.length) return {notifiedCount: 0}
        const described = describe(kind, approval.recordId)
        ec.makeNotificationMessage()
            .topic(kind.topic)
            .reason("approval")
            .message(
                Object.assign({}, described.message, {
                    approvalId: approval.approvalId,
                    recordRevision: approval.recordRevision,
                    approvalStepIds: stepIds,
                    stepText: stageLabel(state, waiting[0])
                })
            )
            .record(approval.recordEntityName, approval.recordId)
            .actorUserId(approval.requestedByUserId || ec.user.userId)
            .userIds(userIds)
            .directOnly()
            .send()
        return {notifiedCount: userIds.length}
    } catch (error) {
        ec.logger.error("Approval notice of request " + approval.approvalId + " was not sent: " + error.message)
        return {notifiedCount: 0}
    }
}
// The waiting requests of an organization and kind (every kind when none is given) evaluated again after a rule, a reporting
// line, a membership or an approver's employment changed: a requirement no step covers is asked for, and the notices follow
// who may decide now. Every page of them; each on its own: a failure is logged and the rest go on.
function reroute(organizationPartyId, approvalKindEnumId = null) {
    let notified = 0
    const conditions = {organizationPartyId, statusId: "ApvPending"}
    if (approvalKindEnumId) conditions.approvalKindEnumId = approvalKindEnumId
    for (let offset = 0; ; offset += pageSize) {
        const page = Array.from(find(APPROVAL).condition(conditions).orderBy("approvalId").offset(offset).limit(pageSize).list())
        for (const row of page) {
            try {
                const kind = kindOf(row.approvalKindEnumId)
                // locked and read again, so a decision or another reroute meanwhile neither adds a step twice nor misses one
                const approval = lockApproval(row.approvalId)
                if (approval?.statusId === "ApvPending" && statusOf(approval, kind) === "ApvPending")
                    notified += notify(approval, reconcile(approval, kind)).notifiedCount
            } catch (error) {
                ec.logger.error("Approval request " + row.approvalId + " was not routed again: " + error.message)
            }
        }
        if (page.length < pageSize) break
    }
    return notified
}

// ===== operation keys (R8: one scoped receipt per operation, kind and record) =====
function receiptRequest(operationType, scopeKey, operationKey, request) {
    return {
        receiptKind: "approval",
        operationType,
        callerKey: operationKey,
        scopeKey,
        requestHash: lib.hash(request)
    }
}
// The first answer of an operation key already used for the same request, or null; a key used for another is refused.
function replayed(request) {
    let row
    try {
        row = receipts.previous(request)
    } catch (error) {
        if (error.receiptConflict) denied("OPERATION_KEY_CONFLICT", "The operation key was used for another request")
        throw error
    }
    return row?.completedDate ? row : null
}
// The key claimed for this request ({row, duplicate}): a duplicate is a claim another call of the same request made first,
// whose answer the caller replays.
function claimed(request) {
    try {
        return receipts.claim(request)
    } catch (error) {
        if (error.receiptConflict) denied("OPERATION_KEY_CONFLICT", "The operation key was used for another request")
        throw error
    }
}

// ===== requests =====
const activeKeyOf = (kind, recordId, organizationPartyId) =>
    ec.resource.digestText(
        JSON.stringify([kind.recordEntityName, recordId, kind.approvalKindEnumId, organizationPartyId || ""]),
        "sha256"
    )
function requestScope(kind, recordId, organizationPartyId) {
    return kind.approvalKindEnumId + ":" + kind.recordEntityName + ":" + recordId + ":" + (organizationPartyId || "")
}
const lockApproval = approvalId => find(APPROVAL, {approvalId}).forUpdate(true).one()
// The record a request is of, locked: two requests of it at once are one after the other, so the second sees the first waiting
// (APPROVAL_PENDING) or replays its key, never a second waiting row.
function lockRecord(kind, recordId) {
    const definition = ec.entity.getEntityDefinition(kind.recordEntityName)
    const pkField = definition ? Array.from(definition.getPkFieldNames())[0] : null
    if (pkField)
        find(kind.recordEntityName, {[pkField]: recordId})
            .forNoKeyUpdate(true)
            .one()
}
const replayOf = (row, repeated = true) => {
    const approval = row?.resultRecordId ? one(APPROVAL, {approvalId: row.resultRecordId}) : null
    return approval ? Object.assign(summaryOf(approval), {repeated}) : null
}
// A retried request: the summary of the approval its operation key made (repeated), or null.
function retried(p) {
    const kind = kindOf(p.approvalKindEnumId)
    recordEntityOf(kind, p.recordEntityName)
    const recordId = text(p.recordId)
    const operationKey = text(p.operationKey)
    if (!operationKey || !recordId || !ec.user.userId) return null
    const organizationPartyId = text(p.organizationPartyId) || null
    return replayOf(
        replayed(receiptRequest("ApprovalRequest", requestScope(kind, recordId, organizationPartyId), operationKey, {recordId}))
    )
}
// A request of a kind for a record at its current revision, for an organization (D1), with the facts it routes by. A retry
// with the same operation key answers the first; a record with a request waiting at this revision is refused
// (APPROVAL_PENDING), one waiting at an earlier revision superseded. Its requirements are asked for as steps and the first
// stage's candidates notified; with none who may decide it waits. A kind with no rule in effect and no default step refuses it
// (POLICY_REQUIRED). With systemRequest the record itself asks (a hold the system placed, whose release is decided next): the
// request has no requester, so the caller is not its self.
function request(p) {
    const kind = kindOf(p.approvalKindEnumId)
    const recordEntityName = recordEntityOf(kind, p.recordEntityName)
    const recordId = text(p.recordId)
    if (!recordId) denied("RECORD_REQUIRED", "Name the record to approve")
    const organizationPartyId = text(p.organizationPartyId) || null
    const operationKey = text(p.operationKey) || null
    const receiptOf =
        operationKey && ec.user.userId
            ? receiptRequest("ApprovalRequest", requestScope(kind, recordId, organizationPartyId), operationKey, {recordId})
            : null
    lockRecord(kind, recordId)
    if (receiptOf) {
        const first = retried(p)
        if (first) return first
    }
    const claim = receiptOf ? claimed(receiptOf) : null
    if (claim?.duplicate) {
        const first = replayOf(claim.row)
        if (first) return first
        denied("APPROVAL_PENDING", "This " + describe(kind, recordId).label + " is already being asked for")
    }
    const receipt = claim?.row || null
    const revision = revisionOf(kind, recordId)
    // the organization's own request of the record waiting (another organization's, of a record two share, is its own)
    for (const row of rows(APPROVAL, {
        approvalKindEnumId: kind.approvalKindEnumId,
        recordEntityName,
        recordId,
        statusId: "ApvPending"
    })) {
        if ((row.organizationPartyId || null) !== organizationPartyId) continue
        if (row.recordRevision === revision)
            denied("APPROVAL_PENDING", "This " + describe(kind, recordId).label + " is already waiting for approval")
        close(row, "ApvSuperseded", null, kind)
    }
    const system = yes(p.systemRequest)
    // the requester: the caller, or a user the domain names as the one who asked (R40: a supervisor's override names who asked
    // for it, and that person is the requester, refused as self); none for the record's own request
    const namedRequester = system ? null : text(p.requestedByUserId) || null
    const namedAccount = namedRequester ? one(ACCOUNT, {userId: namedRequester}) : null
    // an enabled account, not terminated: the domain checks it is one who may ask (an operation's assignee, a planner)
    if (
        namedRequester &&
        (!namedAccount || namedAccount.disabled === "Y" || (ms(namedAccount.terminateDate) ?? Infinity) <= nowMs())
    )
        denied("REQUESTER_INVALID", "The user named as having asked for it is not an active user")
    const requesterUserId = system ? null : namedRequester || ec.user.userId || null
    const facts = {
        recordEntityName,
        recordId,
        organizationPartyId,
        departmentPartyId: text(p.departmentPartyId) || null,
        subjectPartyId: text(p.subjectPartyId) || null,
        requestedByPartyId: system ? null : namedAccount ? namedAccount.partyId || null : ec.user.userAccount?.partyId || null,
        requestedByUserId: requesterUserId,
        amount: p.amount == null || p.amount === "" ? null : toDecimal(p.amount),
        currencyUomId: text(p.currencyUomId) || null
    }
    if (!requirementsOf(kind, facts, nowMs()).requirements.length)
        denied("POLICY_REQUIRED", "No approval rule is in effect for this " + describe(kind, recordId).label)
    const created = uncheckedCall("create#" + APPROVAL, {
        approvalKindEnumId: kind.approvalKindEnumId,
        recordEntityName,
        recordId,
        recordRevision: revision,
        organizationPartyId,
        departmentPartyId: facts.departmentPartyId,
        subjectPartyId: facts.subjectPartyId,
        amount: facts.amount,
        currencyUomId: facts.currencyUomId,
        requestedByUserId: requesterUserId,
        requestedByPartyId: facts.requestedByPartyId,
        requestedDate: ec.user.nowTimestamp,
        effectiveDate: p.effectiveDate == null || p.effectiveDate === "" ? null : new Date(effective(p.effectiveDate)),
        justification: text(p.justification) || null,
        statusId: "ApvPending",
        activeKey: activeKeyOf(kind, recordId, organizationPartyId)
    })
    const approval = one(APPROVAL, {approvalId: created.approvalId})
    notify(approval, reconcile(approval, kind))
    const summary = summaryOf(approval)
    if (receipt) receipts.complete(receipt, JSON.stringify({approvalId: approval.approvalId}), APPROVAL, approval.approvalId)
    return Object.assign(summary, {repeated: false})
}
// An approval closed: its status, the date, a reason, its active key released and its notices read.
function close(approval, statusId, reason = null, kind = kindOf(approval.approvalKindEnumId)) {
    uncheckedCall("update#" + APPROVAL, {
        approvalId: approval.approvalId,
        statusId,
        closedDate: ec.user.nowTimestamp,
        closeReason: reason,
        activeKey: null
    })
    clearNotices(approval, kind)
}
// A record changed: its requests waiting at an earlier revision are superseded (every one waiting with always), and with
// voidApproved an approved one is voided with the reason (a record changed after its approval). Answers how many it closed.
function recordChanged(approvalKindEnumId, recordId, options = {}) {
    const kind = kindOf(approvalKindEnumId)
    recordEntityOf(kind, options.recordEntityName)
    const revision = revisionOf(kind, text(recordId))
    let closed = 0
    for (const approval of rows(APPROVAL, {
        approvalKindEnumId: kind.approvalKindEnumId,
        recordEntityName: kind.recordEntityName,
        recordId: text(recordId)
    })) {
        if (approval.statusId === "ApvPending" && (options.always || approval.recordRevision !== revision)) {
            // with a reason when the domain gives one (a request withdrawn, a procedure changed)
            close(approval, "ApvSuperseded", text(options.reason) || null, kind)
            closed++
        } else if (
            approval.statusId === "ApvApproved" &&
            options.voidApproved &&
            (options.always || approval.recordRevision !== revision)
        ) {
            close(approval, "ApvVoided", text(options.reason) || null, kind)
            closed++
        }
    }
    return closed
}
// Work on a record that leaves what was asked as it was (a working schedule assigned to an employment whose change waits): the
// requests waiting at the record's revision before the work are bound to its revision after it, so the work neither supersedes
// them nor leaves them stale, and their stage is sent again. A request already stale before the work stays so.
function keepWaiting(approvalKindEnumId, recordIds, work) {
    const kind = kindOf(approvalKindEnumId)
    const bind = holdWaiting(
        unique((recordIds || []).map(text).filter(Boolean)).flatMap(recordId =>
            rows(APPROVAL, {
                approvalKindEnumId: kind.approvalKindEnumId,
                recordEntityName: kind.recordEntityName,
                recordId,
                statusId: "ApvPending"
            })
        )
    )
    const result = work()
    bind()
    return result
}
// The same for work on the records of several requests (a party merge, humanres/PeopleMerge.js): those of the waiting requests
// given that are not stale now, bound by the function returned once the work is done.
function holdWaiting(waiting) {
    const kept = waiting
        .map(approval => ({approval, kind: kindOf(approval.approvalKindEnumId)}))
        .filter(({approval, kind}) => approval.recordRevision === revisionOf(kind, approval.recordId))
    return () => {
        for (const {approval, kind} of kept) {
            uncheckedCall("update#" + APPROVAL, {
                approvalId: approval.approvalId,
                recordRevision: revisionOf(kind, approval.recordId)
            })
            clearNotices(approval, kind)
            notify(one(APPROVAL, {approvalId: approval.approvalId}))
        }
    }
}

// ===== reading a request =====
// The latest request of a record of a kind, of the organization when one is given (as activeKey scopes a waiting one).
function latestOf(kind, recordId, organizationPartyId = null) {
    const conditions = {
        approvalKindEnumId: kind.approvalKindEnumId,
        recordEntityName: kind.recordEntityName,
        recordId: text(recordId)
    }
    if (text(organizationPartyId)) conditions.organizationPartyId = text(organizationPartyId)
    return Array.from(find(APPROVAL).condition(conditions).orderBy(["-requestedDate", "-approvalId"]).limit(1).list())[0] || null
}
// The latest request of a record of a kind (and organization) as its record shows it, or null when it has none.
function summary(approvalKindEnumId, recordId, organizationPartyId = null) {
    const kind = kindOf(approvalKindEnumId)
    const latest = latestOf(kind, recordId, organizationPartyId)
    return latest ? summaryOf(latest) : null
}
// The decisions of a record's requests of a kind (every kind with null), oldest first: for a domain's own reads (who decided
// it, whether a person ever did).
function decisionsOfRecord(recordEntityName, recordId, approvalKindEnumId = null) {
    const conditions = {recordEntityName, recordId: text(recordId)}
    if (approvalKindEnumId) conditions.approvalKindEnumId = approvalKindEnumId
    const approvalIds = Array.from(find(APPROVAL).condition(conditions).selectField("approvalId").list()).map(
        row => row.approvalId
    )
    if (!approvalIds.length) return []
    return Array.from(find(DECISION).condition("approvalId", "in", approvalIds).orderBy("decisionDate").list())
}
// The steps of a request in force now, explained for a summary and a preview: each step's role, who decides it and how.
function explain(state, names, roleTextOf) {
    const stages = unique(state.items.map(item => item.requirement.sequenceNum)).sort((a, b) => a - b)
    const nameOf = partyId => names[partyId] || partyId
    return state.items.map(item => {
        const requirement = item.requirement
        const route = item.route
        const roleText = roleTextOf(requirement)
        const stageIndex = stages.indexOf(requirement.sequenceNum)
        const stepText = stages.length > 1 ? "Step " + (stageIndex + 1) + " of " + stages.length : "One step"
        // a step done names who approved it; one waiting, who may decide it now
        const approverNames = item.done
            ? item.voted.map(partyId => nameOf(partyId))
            : route
              ? route.approvers.map(row => nameOf(row.partyId) || row.userId)
              : []
        let explanation = roleText
        if (route) {
            const of = route.candidateOf ? " of " + nameOf(route.candidateOf) : ""
            const found = route.candidatePartyIds.map(nameOf).concat(route.candidateUserIds)
            const routed = route.approvers.filter(row => row.via === "AviRoute")
            let detail
            if (!route.unresolved && routed.length >= route.needed) detail = approverNames.join(", ")
            else {
                const why = !found.length
                    ? "none"
                    : route.selfExcluded
                      ? found.join(", ") + " may not decide their own request"
                      : found.join(", ") + " may not decide"
                const others = route.approvers.filter(row => row.via !== "AviRoute")
                const added = others.length
                    ? others
                          .map(
                              row =>
                                  "the " +
                                  (viaTexts[row.via] === "fallback"
                                      ? roleTextOf({rule: {approverRoleEnumId: "AprFallback"}})
                                      : viaTexts[row.via]) +
                                  " " +
                                  nameOf(row.partyId) +
                                  " decides"
                          )
                          .join("; ")
                    : ""
                detail = why + (added ? "; " + added : "") + (route.unresolved ? "; no one may decide, so the request waits" : "")
            }
            explanation = roleText + of + ": " + detail
        }
        return {
            approvalStepId: item.step?.approvalStepId || null,
            approvalPolicyId: requirement.approvalPolicyId,
            sequenceNum: requirement.sequenceNum,
            stepText,
            approverRoleEnumId: requirement.rule.approverRoleEnumId,
            roleText,
            quorum: requirement.quorum,
            votes: item.voted.length,
            votesText: requirement.quorum > 1 ? item.voted.length + " of " + requirement.quorum + " approvals" : "",
            approverPartyIds: route ? route.approvers.map(row => row.partyId).filter(Boolean) : [],
            approverNames: approverNames.join(", "),
            via: route ? route.approvers[0]?.via || null : null,
            unresolved: !!route && route.unresolved,
            explanation,
            done: item.done,
            stateText: item.done ? "Approved" : item.waiting ? "Waiting" : "Next"
        }
    })
}
function namesOf(partyIds) {
    const ids = unique(partyIds.filter(Boolean))
    return Object.assign({}, people.organizationNames(ids), people.personNames(ids))
}
// The text of a step's role: the default step's and the domain's own where the kind gives them, else the role's name.
function roleTexter(kind) {
    const info = kindInfo(kind)
    const texts = {}
    return requirement => {
        const role = requirement.rule.approverRoleEnumId
        if (requirement.roleText) return requirement.roleText
        if (requirement.isDefault && info.defaultRoleText) return info.defaultRoleText
        if (info.roleTexts[role]) return info.roleTexts[role]
        if (!(role in texts)) texts[role] = one("moqui.basic.Enumeration", {enumId: role})?.description || role
        return texts[role]
    }
}
function partiesOfState(state) {
    return state.items.flatMap(item =>
        item.route
            ? item.route.candidatePartyIds.concat(
                  item.route.approvers.map(row => row.partyId),
                  [item.route.candidateOf]
              )
            : []
    )
}
// A request as its record shows it: its state, requester, dates, justification, each step in force with who decides it, its
// decisions, and the steps the caller may decide now (canDecide; approvalStepIds, what a form names when it decides).
function summaryOf(approval) {
    const kind = kindOf(approval.approvalKindEnumId)
    const statusId = statusOf(approval, kind)
    const state = evaluate(approval, {kind, callerUserId: ec.user.userId || null})
    const decisions = state.decisions
    const names = namesOf(
        partiesOfState(state).concat(
            decisions.map(row => row.decidedByPartyId),
            [approval.requestedByPartyId, approval.subjectPartyId]
        )
    )
    // a recorded approval (record) shows its decision alone: no route asked it
    const recordedApproval = isRecorded(approval)
    const steps = recordedApproval ? [] : explain(state, names, roleTexter(kind))
    const waiting = statusId === "ApvPending" ? state.waiting : []
    const callerPartyId = ec.user.userAccount?.partyId || null
    const mine = waiting.filter(item => item.step && item.route.approvers.some(row => row.userId === ec.user.userId))
    const current = waiting[0] || null
    const stages = unique(state.items.map(item => item.requirement.sequenceNum)).sort((a, b) => a - b)
    const stepNumber = sequenceNum => {
        const index = stages.indexOf(Number(sequenceNum))
        return index < 0 || stages.length < 2 ? "" : "Step " + (index + 1)
    }
    const unresolved = waiting.some(item => item.route.unresolved)
    const waitingNames = unique(
        waiting.flatMap(item => item.route.approvers.map(row => names[row.partyId] || row.partyId || row.userId))
    )
    return {
        approvalId: approval.approvalId,
        approvalKindEnumId: approval.approvalKindEnumId,
        recordEntityName: approval.recordEntityName,
        recordId: approval.recordId,
        recordRevision: approval.recordRevision,
        organizationPartyId: approval.organizationPartyId,
        statusId,
        statusText: statusTexts[statusId] || statusId,
        waiting: statusId === "ApvPending",
        recorded: recordedApproval,
        unresolved,
        waitingText: !current
            ? ""
            : unresolved
              ? "Waiting: no one may decide " + stageLabel(state, current) + " yet"
              : "Waiting for " + waitingNames.join(", "),
        requestedByName: names[approval.requestedByPartyId] || approval.requestedByUserId || "",
        requestedDateText: dateText(approval.requestedDate),
        effectiveDateText: dateText(approval.effectiveDate),
        justification: approval.justification || "",
        closedDateText: dateText(approval.closedDate),
        closeReason: approval.closeReason || "",
        steps,
        decisions: decisions.map(row => ({
            approvalDecisionId: row.approvalDecisionId,
            approvalStepId: row.approvalStepId,
            stepText: stepNumber(row.sequenceNum),
            decidedByName: names[row.decidedByPartyId] || row.decidedByUserId || "",
            decisionEnumId: row.decisionEnumId,
            decisionText: decisionTexts[row.decisionEnumId] || row.decisionEnumId,
            decisionDateText: dateText(row.decisionDate),
            expired: expired(row),
            reason: row.reason || ""
        })),
        canDecide: !!callerPartyId && mine.length > 0,
        approvalStepIds: mine.map(item => item.step.approvalStepId)
    }
}
// A request's line as its requester or approver reads it: the kind, what it is about, the requester, the dates and the state.
function lineOf(approval, statusId = null, kind = kindOf(approval.approvalKindEnumId)) {
    statusId = statusId || statusOf(approval, kind)
    const described = describe(kind, approval.recordId)
    return {
        approvalId: approval.approvalId,
        approvalKindEnumId: approval.approvalKindEnumId,
        kindText:
            one("moqui.basic.Enumeration", {enumId: approval.approvalKindEnumId})?.description || approval.approvalKindEnumId,
        summary: described.label ? described.label.charAt(0).toUpperCase() + described.label.slice(1) : approval.recordId,
        message: described.message,
        recordEntityName: approval.recordEntityName,
        recordId: approval.recordId,
        subjectPartyId: approval.subjectPartyId || null,
        organizationPartyId: approval.organizationPartyId,
        requestedDate: approval.requestedDate,
        requestedDateText: dateText(approval.requestedDate),
        effectiveDateText: dateText(approval.effectiveDate),
        statusId,
        statusText: statusTexts[statusId] || statusId
    }
}
// The route a request of a kind would take now (a preview): its basis and each step with who would decide it.
function previewRoute(p) {
    const kind = kindOf(p.approvalKindEnumId)
    const facts = {
        recordEntityName: kind.recordEntityName,
        recordId: text(p.recordId) || null,
        approvalId: null,
        organizationPartyId: text(p.organizationPartyId) || null,
        departmentPartyId: text(p.departmentPartyId) || null,
        subjectPartyId: text(p.subjectPartyId) || null,
        requestedByPartyId: text(p.requesterPartyId) || null,
        amount: p.amount == null || p.amount === "" ? null : toDecimal(p.amount),
        currencyUomId: text(p.currencyUomId) || null
    }
    const at = nowMs()
    const resolved = requirementsOf(kind, facts, at)
    const exclusions = facts.recordId
        ? exclusionsOf(kind, facts, resolved.requirements.map(row => row.approvalPolicyId).filter(Boolean), resolved.answer)
        : {
              self: unique([facts.requestedByPartyId, facts.subjectPartyId].filter(Boolean)),
              selfUsers: [],
              record: {userIds: [], partyIds: []},
              byPolicy: {},
              hookPartyIds: []
          }
    const stages = unique(resolved.requirements.map(row => row.sequenceNum)).sort((a, b) => a - b)
    const items = resolved.requirements.map(requirement => ({
        requirement,
        step: null,
        voted: [],
        done: false,
        waiting: true,
        route: candidatesOf(kind, requirement, facts, at, {
            exclusions,
            contributors: stepContributors(exclusions, requirement, null),
            // a preview's later steps are decided by others than its earlier ones' approvers, whom it does not know yet
            separationParties: [],
            voted: [],
            fallbacks: resolved.fallbacks,
            approvalStepId: null
        })
    }))
    const state = {items, stages}
    const names = namesOf(partiesOfState(state).concat([facts.subjectPartyId, facts.requestedByPartyId]))
    const steps = explain(state, names, roleTexter(kind))
    return {
        basis: resolved.basis,
        departmentPartyId: resolved.departmentPartyId,
        steps,
        unresolved: !steps.length || steps.some(step => step.unresolved)
    }
}

// ===== deciding =====
// A decision of the steps waiting of a request (approvalId, else the latest of the kind's record) at the revision the caller
// read (recordRevision, from a notice): approve, refuse or return (each of those two with a reason). approvalStepIds, when given
// (a notice's), are the only steps it may decide. A decision this user already made of the request answers the first
// (repeated); an operation key replays its first answer. Refused: no request, or one of another record than the recordId given
// (RECORD_UNAVAILABLE); another decision than the caller's first (ALREADY_DECIDED); a request no longer waiting (NOT_PENDING);
// a notice of an earlier revision (REVISION_CHANGED); a record changed since the request (SOURCE_CHANGED); a refusal or return
// with no reason (REASON_REQUIRED); the requester, the person it is about or a contributor where no rule allows it, or a party
// the kind excludes (SELF_APPROVAL); anyone not a candidate of a step waiting it may decide (NOT_APPROVER). The domain checks
// its own permissions and the record first; options.beforeDecision(approval, state) runs with the request locked. expireDate,
// when given, is until when the decision stands (the earlier of it and the rule's expiry); a domain's facts of the decision go
// in its own extension keyed by the approvalDecisionIds answered.
function decide(p, options = {}) {
    const decision = text(p.decision) || "approve"
    const decisionEnumId = decisionEnums[decision]
    if (!decisionEnumId) denied("DECISION_INVALID", "Approve, refuse or return")
    let kind = text(p.approvalKindEnumId) ? kindOf(p.approvalKindEnumId) : null
    let approval = text(p.approvalId) ? one(APPROVAL, {approvalId: text(p.approvalId)}) : null
    if (!approval && kind && text(p.recordId)) approval = latestOf(kind, p.recordId, p.organizationPartyId)
    if (!approval || (kind && approval.approvalKindEnumId !== kind.approvalKindEnumId))
        denied("RECORD_UNAVAILABLE", "This approval is not available")
    kind = kind || kindOf(approval.approvalKindEnumId)
    // a request named by its id decides the record the caller acts on, never another one
    if (
        text(p.recordId) &&
        (approval.recordId !== text(p.recordId) || approval.recordEntityName !== recordEntityOf(kind, p.recordEntityName))
    )
        denied("RECORD_UNAVAILABLE", "This approval is not available")
    // locked and read again, so two approvers of one step do not both record it and a decision made meanwhile is seen
    approval = lockApproval(approval.approvalId)
    const userId = ec.user.userId
    const partyId = ec.user.userAccount?.partyId || null
    // a decision recorded for another party (options.recordFor: the domain authorized the caller to enter it, as a manager records
    // a client approver's answer): the party's own, counted as theirs, the caller its recordedByUserId
    const forPartyId = options.recordFor ? text(p.decidedForPartyId) || null : null
    if (options.recordFor && !forPartyId) denied("DECIDER_REQUIRED", "Name whose decision is recorded")
    const namedStepIds = Array.from(p.approvalStepIds || [])
        .map(text)
        .filter(Boolean)
    const operationKey = text(p.operationKey) || null
    const receiptOf =
        operationKey && userId
            ? receiptRequest("ApprovalDecision", approval.approvalId, operationKey, {
                  decision,
                  namedStepIds,
                  recordRevision: text(p.recordRevision)
              })
            : null
    const replayDecision = row => {
        const recorded = row?.resultRecordId ? one(DECISION, {approvalDecisionId: row.resultRecordId}) : null
        return recorded ? answer(one(APPROVAL, {approvalId: approval.approvalId}), [recorded], true) : null
    }
    if (receiptOf) {
        const first = replayDecision(replayed(receiptOf))
        if (first) return first
    }
    const decisions = decisionsOf(approval.approvalId)
    const own = decisions.filter(
        row =>
            (forPartyId ? row.decidedByPartyId === forPartyId : row.decidedByUserId === userId) &&
            !expired(row) &&
            (!namedStepIds.length || namedStepIds.includes(row.approvalStepId))
    )
    const stillMine = () => {
        if (forPartyId) return false
        if (namedStepIds.length || approval.statusId !== "ApvPending" || statusOf(approval, kind) !== "ApvPending") return false
        return evaluate(approval, {kind, decisions, callerUserId: userId}).waiting.some(
            item => item.step && item.route.approvers.some(row => row.userId === userId)
        )
    }
    if (own.length && !stillMine()) {
        const first = own[0]
        if (first.decisionEnumId !== decisionEnumId)
            denied(
                "ALREADY_DECIDED",
                "You already " + (decisionTexts[first.decisionEnumId] || "decided").toLowerCase() + " this request"
            )
        return answer(one(APPROVAL, {approvalId: approval.approvalId}), own, true)
    }
    const statusId = statusOf(approval, kind)
    if (statusId === "ApvSuperseded" && approval.statusId === "ApvPending")
        denied("SOURCE_CHANGED", "It changed since approval was asked; it is asked for again at its new terms")
    if (statusId !== "ApvPending") denied("NOT_PENDING", "This request is " + (statusTexts[statusId] || statusId).toLowerCase())
    if (text(p.recordRevision) && text(p.recordRevision) !== approval.recordRevision)
        denied(
            "REVISION_CHANGED",
            text(p.changedText)
                ? ec.l10n.localize(text(p.changedText))
                : "This notice is of an earlier version; open the request again"
        )
    const reason = text(p.reason) || null
    if (decision !== "approve" && !reason)
        denied("REASON_REQUIRED", "Give the reason for " + (decision === "refuse" ? "refusing" : "returning it"))
    // at the action: the requirements in force now, a requirement no step covers asked for on the same revision
    const state = reconcile(approval, kind, userId)
    const waiting = state.waiting.filter(
        item => item.step && (!namedStepIds.length || namedStepIds.includes(item.step.approvalStepId))
    )
    // for a party recorded for: the steps whose role names the party (by party, or by one of its users), the party not excluded,
    // not self unless the rule allows it, not separated and not already counted
    // the party's own users, for the requester's and the contributors' user ids
    const forUserIds = forPartyId ? Array.from(find(ACCOUNT, {partyId: forPartyId}).list()).map(row => row.userId) : []
    const forBlocked = item =>
        state.exclusions.hookPartyIds.includes(forPartyId) ||
        item.voted.includes(forPartyId) ||
        (item.requirement.selfApprovalAllowed !== "Y" &&
            (state.exclusions.self.includes(forPartyId) ||
                item.contributors.partyIds.includes(forPartyId) ||
                forUserIds.some(
                    id => (state.exclusions.selfUsers || []).includes(id) || item.contributors.userIds.includes(id)
                ))) ||
        (item.requirement.separateApprover === "Y" &&
            state.decisions.some(
                row =>
                    row.decisionEnumId === "AdrApproved" &&
                    Number(row.sequenceNum) !== item.requirement.sequenceNum &&
                    deciderKey(row.decidedByPartyId, row.decidedByUserId) === forPartyId
            ))
    const namesParty = item =>
        item.route.candidatePartyIds.includes(forPartyId) ||
        item.route.approvers.some(row => row.partyId === forPartyId) ||
        usersWithParties(item.route.candidateUserIds).partyIds.includes(forPartyId)
    // the recorder is not self for the step either (the requester, the person it is about, an author of what it covers), unless
    // the rule allows self-approval: a second eligible person enters another's answer (M5)
    const recorderSelf = item =>
        item.requirement.selfApprovalAllowed !== "Y" && selfFor(state.exclusions, item.contributors, userId, partyId)
    if (forPartyId && waiting.some(item => namesParty(item)) && waiting.every(item => !namesParty(item) || recorderSelf(item)))
        denied("SELF_APPROVAL", "You may not record the answer to your own request; another person records it")
    const mine = forPartyId
        ? waiting
              .filter(item => namesParty(item) && !forBlocked(item) && !recorderSelf(item))
              .map(item => ({item, candidate: {via: "AviRoute"}}))
        : waiting
              .map(item => ({item, candidate: item.route.approvers.find(row => row.userId === userId)}))
              .filter(row => row.candidate)
    // self for every step waiting the caller might decide (the requester, the person it is about, an author of what each covers),
    // where no rule allows it, or a party the kind keeps from deciding: their own request, not another's
    if (!mine.length && forPartyId) {
        if (waiting.some(item => namesParty(item)))
            denied("SELF_APPROVAL", "That party may not decide this request; another approver decides it")
        denied("NOT_APPROVER", "That party does not decide this step")
    }
    if (!mine.length) {
        const selfEverywhere =
            waiting.length &&
            waiting.every(
                item =>
                    item.requirement.selfApprovalAllowed !== "Y" && selfFor(state.exclusions, item.contributors, userId, partyId)
            )
        if ((partyId && state.exclusions.hookPartyIds.includes(partyId)) || selfEverywhere)
            denied("SELF_APPROVAL", "You may not decide your own request; another approver decides it")
        if (namedStepIds.length && !state.waiting.some(item => item.step && namedStepIds.includes(item.step.approvalStepId)))
            denied("REVISION_CHANGED", "This notice is of steps no longer waiting; open the request again")
        denied(
            "NOT_APPROVER",
            waiting.some(item => !item.route.unresolved)
                ? "This step is decided by someone else"
                : "No one may decide this step yet; it waits"
        )
    }
    if (options.beforeDecision) options.beforeDecision(approval, state, decision)
    const claim = receiptOf ? claimed(receiptOf) : null
    if (claim?.duplicate) {
        const first = replayDecision(claim.row)
        if (first) return first
        denied("ALREADY_DECIDED", "This decision is being recorded already")
    }
    const receipt = claim?.row || null
    const now = nowMs()
    // a decision that stands for a time the domain sets (a credit hold's release: p.expireDate), else the rule's expiry; the
    // earlier of the two when both are given
    const givenExpiry = p.expireDate == null || p.expireDate === "" ? null : ec.user.timestampMillis(p.expireDate)
    const expiryOf = requirement => {
        const ruled = requirement.expiryDays == null ? null : now + requirement.expiryDays * 86400000
        const at = ruled == null ? givenExpiry : givenExpiry == null ? ruled : Math.min(ruled, givenExpiry)
        return at == null ? null : new Date(at)
    }
    const recorded = mine.map(({item, candidate}) => {
        const requirement = item.requirement
        const created = uncheckedCall("create#" + DECISION, {
            approvalId: approval.approvalId,
            organizationPartyId: approval.organizationPartyId || null,
            approvalStepId: item.step.approvalStepId,
            approvalPolicyId: requirement.approvalPolicyId,
            sequenceNum: requirement.sequenceNum,
            approverRoleEnumId: requirement.rule.approverRoleEnumId,
            approverViaEnumId: candidate.via,
            decisionEnumId,
            decisionDate: ec.user.nowTimestamp,
            decidedByUserId: forPartyId ? null : userId,
            decidedByPartyId: forPartyId || partyId,
            decisionSourceEnumId: "AdsPerson",
            recordedByUserId: forPartyId ? userId : null,
            recordRevision: approval.recordRevision,
            reason,
            isSelfApproved:
                requirement.selfApprovalAllowed === "Y" &&
                (forPartyId
                    ? selfFor(state.exclusions, item.contributors, null, forPartyId)
                    : selfFor(state.exclusions, item.contributors, userId, partyId))
                    ? "Y"
                    : null,
            expireDate: expiryOf(requirement)
        })
        return one(DECISION, {approvalDecisionId: created.approvalDecisionId})
    })
    if (closingStatus[decisionEnumId]) close(approval, closingStatus[decisionEnumId], null, kind)
    else {
        const after = evaluate(approval, {kind})
        if (after.complete) {
            close(approval, "ApvApproved", null, kind)
            hook(kind, "completed", Object.assign({}, factsOf(approval), {approvalId: approval.approvalId}))
        } else notify(approval, after)
    }
    if (receipt)
        receipts.complete(
            receipt,
            JSON.stringify({approvalDecisionId: recorded[0].approvalDecisionId}),
            DECISION,
            recorded[0].approvalDecisionId
        )
    return answer(one(APPROVAL, {approvalId: approval.approvalId}), recorded, false)
}
const answer = (approval, decisions, repeated) => ({
    approvalId: approval.approvalId,
    approvalDecisionId: decisions[0].approvalDecisionId,
    approvalDecisionIds: decisions.map(row => row.approvalDecisionId),
    decisionEnumId: decisions[0].decisionEnumId,
    statusId: approval.statusId,
    complete: approval.statusId === "ApvApproved",
    recordId: approval.recordId,
    repeated
})
// Whether a record's approval of a kind (and organization) still holds at the action (R14): its latest approval approved at
// the record's revision now, and every requirement in force now met by decisions that have not expired. Answers {holds,
// approvalId, reason}: NOT_APPROVED, SOURCE_CHANGED (ask again) or REQUIREMENT_UNMET (askUnmet).
// A recorded approval (record: a policy applied it, it was imported, or a person's where none was required) holds on its own
// decision while it has not expired (EXPIRED), whatever the rules say now: the domain chose to record it. So a domain that
// records a kind's decisions does not rely on holds to tell whether the kind's rules are met now: it records only where no
// rule applies (R39's payer, a policy's own decision) and asks the engine otherwise.
function holds(approvalKindEnumId, recordId, organizationPartyId = null) {
    const kind = kindOf(approvalKindEnumId)
    const approval = latestOf(kind, recordId, organizationPartyId)
    if (!approval || approval.statusId !== "ApvApproved")
        return {holds: false, approvalId: approval?.approvalId || null, reason: "NOT_APPROVED"}
    if (revisionOf(kind, approval.recordId) !== approval.recordRevision)
        return {holds: false, approvalId: approval.approvalId, reason: "SOURCE_CHANGED"}
    if (isRecorded(approval)) {
        const decisions = decisionsOf(approval.approvalId)
        const standing = decisions.length && decisions.every(row => row.decisionEnumId === "AdrApproved" && !expired(row))
        return standing
            ? {holds: true, approvalId: approval.approvalId, reason: null}
            : {holds: false, approvalId: approval.approvalId, reason: "EXPIRED"}
    }
    const state = evaluate(approval, {kind})
    return state.complete
        ? {holds: true, approvalId: approval.approvalId, reason: null}
        : {holds: false, approvalId: approval.approvalId, reason: "REQUIREMENT_UNMET"}
}

// An approval found unmet at the action (holds answers REQUIREMENT_UNMET) asks for the unmet requirements alone, at the same
// revision: an approved one waits again, its active key taken back (APPROVAL_PENDING when another request of the record waits),
// a step is asked for each requirement no step covers, every decision that still holds counts, and the history stays (the
// status's audit rows, the earlier steps and decisions). A record changed since is SOURCE_CHANGED: it is asked again instead.
// Answers the summary; nothing changes when every requirement is met (met).
function askUnmet(approvalKindEnumId, recordId, organizationPartyId = null) {
    const kind = kindOf(approvalKindEnumId)
    const latest = latestOf(kind, recordId, organizationPartyId)
    if (!latest || !["ApvApproved", "ApvPending"].includes(latest.statusId))
        denied("NOT_APPROVED", "This record has no approval to complete")
    lockRecord(kind, latest.recordId)
    let approval = lockApproval(latest.approvalId)
    if (revisionOf(kind, approval.recordId) !== approval.recordRevision)
        denied("SOURCE_CHANGED", "It changed since it was approved; ask for its approval again")
    let state = evaluate(approval, {kind})
    if (state.complete) return Object.assign(summaryOf(approval), {met: true})
    if (approval.statusId === "ApvApproved") {
        const activeKey = activeKeyOf(kind, approval.recordId, approval.organizationPartyId)
        if (find(APPROVAL, {activeKey}).count()) denied("APPROVAL_PENDING", "Another request of it is waiting for approval")
        uncheckedCall("update#" + APPROVAL, {
            approvalId: approval.approvalId,
            statusId: "ApvPending",
            statusId_changeReason: "A requirement in force is not met",
            closedDate: null,
            activeKey
        })
        approval = one(APPROVAL, {approvalId: approval.approvalId})
    }
    state = reconcile(approval, kind)
    notify(approval, state)
    return Object.assign(summaryOf(approval), {met: false})
}

// A refused approval asked again at the same revision (R14: keep the decisions that still qualify): the steps whose latest
// decision refused it are withdrawn (history), a new step is asked for each requirement no live step covers (the refused rule's
// among them), and every other step keeps its unexpired approvals. The approval waits again (ApvRefused to ApvPending,
// audited), its active key taken back. Refused: its latest approval not refused (NOT_REFUSED), the record changed since
// (SOURCE_CHANGED: request it again instead), another request waiting (APPROVAL_PENDING). The domain checks the caller may ask.
// Answers the summary.
function reask(approvalKindEnumId, recordId, organizationPartyId = null) {
    const kind = kindOf(approvalKindEnumId)
    const latest = latestOf(kind, recordId, organizationPartyId)
    if (!latest || latest.statusId !== "ApvRefused") denied("NOT_REFUSED", "This record has no refused approval to ask again")
    lockRecord(kind, latest.recordId)
    let approval = lockApproval(latest.approvalId)
    if (approval.statusId !== "ApvRefused") denied("NOT_REFUSED", "This record has no refused approval to ask again")
    if (revisionOf(kind, approval.recordId) !== approval.recordRevision)
        denied("SOURCE_CHANGED", "It changed since it was refused; ask for its approval again")
    const activeKey = activeKeyOf(kind, approval.recordId, approval.organizationPartyId)
    if (find(APPROVAL, {activeKey}).count()) denied("APPROVAL_PENDING", "Another request of it is waiting for approval")
    const decisions = decisionsOf(approval.approvalId)
    for (const step of stepsOf(approval.approvalId)) {
        const own = decisions.filter(row => row.approvalStepId === step.approvalStepId)
        if (own[own.length - 1]?.decisionEnumId !== "AdrRefused") continue
        const asked = lib.json(step.requirementsJson, {})
        uncheckedCall("update#" + STEP, {
            approvalStepId: step.approvalStepId,
            requirementsJson: JSON.stringify(Object.assign(asked, {withdrawn: true, withdrawnDate: nowMs()}))
        })
    }
    uncheckedCall("update#" + APPROVAL, {
        approvalId: approval.approvalId,
        statusId: "ApvPending",
        statusId_changeReason: "Asked again after a refusal",
        closedDate: null,
        closeReason: null,
        activeKey
    })
    approval = one(APPROVAL, {approvalId: approval.approvalId})
    notify(approval, reconcile(approval, kind))
    return summaryOf(approval)
}

// ===== a decision no route decides =====
const recordedSources = ["AdsPerson", "AdsPolicy", "AdsImport"]
// Whether every step of an approval was recorded (record), not asked of a route.
const isRecorded = approval => {
    const steps = stepsOf(approval.approvalId)
    return steps.length > 0 && steps.every(step => !!lib.json(step.requirementsJson, {}).recorded)
}
// A decision no route decides, recorded with its approval at the record's revision now, for an organization (D1): a policy
// applied it (AdsPolicy: no decider; the caller is recordedByUserId and the domain names the policy in its extension: a
// customer's cancel under the service policy), it was imported (AdsImport: an opening bill), or a person's the domain
// authorized itself (AdsPerson: the payer of a bill its organization does not approve, R39, with selfApproved; an invoice or
// payment run approver, whom accounting checks as all of accounting does). The domain checks that the record may be decided
// so first: no route, contributor or quorum rule of the engine applies. A request of the record waiting for the organization is superseded by it. decision:
// approve (default) or refuse with a reason; expireDate: until when it stands. An operation key replays its first answer.
// Answers {approvalId, approvalDecisionId, statusId, repeated}.
function record(p) {
    const kind = kindOf(p.approvalKindEnumId)
    const recordEntityName = recordEntityOf(kind, p.recordEntityName)
    const recordId = text(p.recordId)
    if (!recordId) denied("RECORD_REQUIRED", "Name the record to approve")
    const organizationPartyId = text(p.organizationPartyId) || null
    // a recorded decision is always an organization's (its filter and its books are by organization)
    if (!organizationPartyId) denied("ORGANIZATION_REQUIRED", "Name the organization the decision is of")
    const source = text(p.decisionSourceEnumId) || "AdsPerson"
    if (!recordedSources.includes(source)) denied("DECISION_INVALID", "A recorded decision is a person's, a policy's or imported")
    const decision = text(p.decision) || "approve"
    const decisionEnumId = decisionEnums[decision]
    if (!decisionEnumId || decision === "return") denied("DECISION_INVALID", "Approve or refuse")
    const reason = text(p.reason) || null
    if (decision === "refuse" && !reason) denied("REASON_REQUIRED", "Give the reason for refusing")
    lockRecord(kind, recordId)
    const operationKey = text(p.operationKey) || null
    const receiptOf =
        operationKey && ec.user.userId
            ? receiptRequest("ApprovalRecord", requestScope(kind, recordId, organizationPartyId), operationKey, {
                  recordId,
                  decision,
                  source
              })
            : null
    const replayRecord = row => {
        const approval = row?.resultRecordId ? one(APPROVAL, {approvalId: row.resultRecordId}) : null
        const first = approval ? decisionsOf(approval.approvalId)[0] : null
        return first
            ? {
                  approvalId: approval.approvalId,
                  approvalDecisionId: first.approvalDecisionId,
                  statusId: approval.statusId,
                  repeated: true
              }
            : null
    }
    if (receiptOf) {
        const first = replayRecord(replayed(receiptOf))
        if (first) return first
    }
    const claim = receiptOf ? claimed(receiptOf) : null
    if (claim?.duplicate) {
        const first = replayRecord(claim.row)
        if (first) return first
        denied("ALREADY_DECIDED", "This decision is being recorded already")
    }
    for (const row of rows(APPROVAL, {
        approvalKindEnumId: kind.approvalKindEnumId,
        recordEntityName,
        recordId,
        statusId: "ApvPending"
    }))
        if ((row.organizationPartyId || null) === organizationPartyId)
            close(row, "ApvSuperseded", "Decided by a recorded decision", kind)
    const revision = revisionOf(kind, recordId)
    const byPolicy = source === "AdsPolicy"
    const userId = byPolicy ? null : ec.user.userId || null
    const partyId = byPolicy ? null : ec.user.userAccount?.partyId || null
    const statusId = decisionEnumId === "AdrApproved" ? "ApvApproved" : closingStatus[decisionEnumId]
    const amount = p.amount == null || p.amount === "" ? null : toDecimal(p.amount)
    const created = uncheckedCall("create#" + APPROVAL, {
        approvalKindEnumId: kind.approvalKindEnumId,
        recordEntityName,
        recordId,
        recordRevision: revision,
        organizationPartyId,
        subjectPartyId: text(p.subjectPartyId) || null,
        amount,
        currencyUomId: text(p.currencyUomId) || null,
        requestedByUserId: userId,
        requestedByPartyId: partyId,
        requestedDate: ec.user.nowTimestamp,
        justification: text(p.justification) || null,
        statusId,
        closedDate: ec.user.nowTimestamp,
        activeKey: null
    })
    const approvalId = created.approvalId
    const step = uncheckedCall("create#" + STEP, {
        approvalId,
        sequenceNum: 1,
        ruleRevision: "recorded:" + source,
        quorum: 1,
        selfApprovalAllowed: yes(p.selfApproved) ? "Y" : "N",
        separateApprover: "N",
        requirementsJson: JSON.stringify({
            version: 1,
            recorded: true,
            source,
            requestedDate: nowMs(),
            facts: {
                organizationPartyId,
                amount: amount == null ? null : String(amount),
                currencyUomId: text(p.currencyUomId) || null,
                recordRevision: revision
            }
        })
    })
    const decided = uncheckedCall("create#" + DECISION, {
        approvalId,
        organizationPartyId,
        approvalStepId: step.approvalStepId,
        sequenceNum: 1,
        decisionEnumId,
        decisionDate: ec.user.nowTimestamp,
        decidedByUserId: userId,
        decidedByPartyId: partyId,
        decisionSourceEnumId: source,
        recordedByUserId: byPolicy ? ec.user.userId || null : null,
        recordRevision: revision,
        reason,
        isSelfApproved: yes(p.selfApproved) && !byPolicy ? "Y" : null,
        expireDate: p.expireDate == null || p.expireDate === "" ? null : new Date(ec.user.timestampMillis(p.expireDate))
    })
    if (claim?.row) receipts.complete(claim.row, JSON.stringify({approvalId}), APPROVAL, approvalId)
    return {approvalId, approvalDecisionId: decided.approvalDecisionId, statusId, repeated: false}
}
// What a kind would require of a record now, without asking ({required, basis, requirements}: each requirement's rule, or the
// default step, its sequenceNum and quorum): a domain reads it to tell whether a record needs approval at all (a sales quote with
// no rule it meets, a bill its organization does not approve).
function requirementsFor(p) {
    const kind = kindOf(p.approvalKindEnumId)
    const facts = {
        recordEntityName: kind.recordEntityName,
        recordId: text(p.recordId) || null,
        approvalId: null,
        organizationPartyId: text(p.organizationPartyId) || null,
        departmentPartyId: text(p.departmentPartyId) || null,
        subjectPartyId: text(p.subjectPartyId) || null,
        requestedByPartyId: ec.user.userAccount?.partyId || null,
        requestedByUserId: ec.user.userId || null,
        amount: p.amount == null || p.amount === "" ? null : toDecimal(p.amount),
        currencyUomId: text(p.currencyUomId) || null
    }
    const resolved = requirementsOf(kind, facts, nowMs())
    return {
        required: resolved.requirements.length > 0,
        basis: resolved.basis,
        requirements: resolved.requirements.map(row => ({
            approvalPolicyId: row.approvalPolicyId,
            sequenceNum: row.sequenceNum,
            quorum: row.quorum,
            isDefault: !!row.isDefault,
            selfApprovalAllowed: row.selfApprovalAllowed
        }))
    }
}

// ===== reassignment =====
// A waiting step no one may decide given to a user beside its route (authorized reassignment), with the reason: the domain checks
// that the caller may assign it; the engine refuses a step that still has the approvers it needs (STEP_DECIDABLE: its route,
// alternate, fallback or an earlier assignment), an assigner who is a candidate of the step (an outgoing approver never selects
// their own replacement) or the assignee themselves (ASSIGNER_INVALID), a step not waiting (NOT_PENDING) and an assignee who may
// not decide it now (NOT_APPROVER: authority, separation and self-approval still hold). The step's candidates are notified.
function assignStep(p) {
    const step = one(STEP, {approvalStepId: text(p.approvalStepId)})
    const approval = step ? lockApproval(step.approvalId) : null
    if (!approval) denied("RECORD_UNAVAILABLE", "This approval step is not available")
    const kind = kindOf(approval.approvalKindEnumId)
    if (statusOf(approval, kind) !== "ApvPending") denied("NOT_PENDING", "This request is no longer waiting")
    const assignedUserId = text(p.assignedUserId)
    const reason = text(p.reason)
    if (!reason) denied("REASON_REQUIRED", "Say why the step is given to someone else")
    if (!assignedUserId || assignedUserId === ec.user.userId)
        denied("ASSIGNER_INVALID", "Give the step to someone other than yourself")
    let state = evaluate(approval, {kind})
    const item = state.waiting.find(row => row.step?.approvalStepId === step.approvalStepId)
    if (!item) denied("NOT_PENDING", "This step is not waiting")
    if (item.route.approvers.some(row => row.userId === ec.user.userId))
        denied("ASSIGNER_INVALID", "An approver of the step does not choose who decides it in their place")
    if (!item.route.unresolved)
        denied("STEP_DECIDABLE", "This step has the approvers it needs; it is given to someone else only when it has not")
    const created = uncheckedCall("create#" + ASSIGNMENT, {
        approvalStepId: step.approvalStepId,
        assignedUserId,
        assignedByUserId: ec.user.userId,
        reason,
        fromDate: ec.user.nowTimestamp
    })
    state = evaluate(approval, {kind})
    const after = state.waiting.find(row => row.step?.approvalStepId === step.approvalStepId)
    if (!after || !after.route.approvers.some(row => row.userId === assignedUserId && row.via === "AviAssignment"))
        denied("NOT_APPROVER", "That user may not decide this step")
    notify(approval, state)
    return {approvalStepAssignmentId: created.approvalStepAssignmentId}
}

// ===== contributors =====
// A user who made or changed a record that is, or will be, a subject of approval: written in the transaction of the change
// (userId, the caller by default; creator for the one who made it; revision, the record's after the change).
function contribute(recordEntityName, recordId, options = {}) {
    const userId = text(options.userId) || ec.user.userId
    if (!userId || !text(recordId)) return
    const key = {recordEntityName, recordId: text(recordId), userId}
    const row = one(CONTRIBUTOR, key)
    const values = Object.assign({}, key, {
        lastDate: ec.user.nowTimestamp,
        lastRevision: options.revision == null ? null : String(options.revision)
    })
    if (row) call("update#" + CONTRIBUTOR, values)
    else {
        const account = one(ACCOUNT, {userId})
        call(
            "create#" + CONTRIBUTOR,
            Object.assign(values, {
                partyId: account?.partyId || null,
                isCreator: options.creator ? "Y" : null,
                firstDate: ec.user.nowTimestamp
            })
        )
    }
}
// The users who contributed to a record (since a time, by their latest change, when given), first-come.
function contributorsOf(recordEntityName, recordId, since = null) {
    const sinceMs = ms(since)
    return rows(CONTRIBUTOR, {recordEntityName, recordId: text(recordId)})
        .filter(row => sinceMs == null || (ms(row.lastDate) ?? 0) >= sinceMs)
        .sort((a, b) => (ms(a.firstDate) ?? 0) - (ms(b.firstDate) ?? 0))
        .map(row => row.userId)
}

// ===== the inbox: what waits for a user, derived =====
// The kinds a user may decide (a decide permission and the read permissions), among those given.
function kindsDecidedBy(userId, approvalKindEnumIds = null) {
    const kinds = approvalKindEnumIds
        ? approvalKindEnumIds.map(id => one(KIND, {approvalKindEnumId: id})).filter(Boolean)
        : rows(KIND, {})
    return kinds.filter(kind => authorizedUsers(kind, [userId]).has(userId))
}
// The organizations a party is on the staff of now (a current employee or agent of each).
function staffOrganizations(partyId) {
    if (!partyId) return []
    return unique(
        Array.from(
            people
                .current(
                    find(RELATIONSHIP)
                        .condition("relationshipTypeEnumId", "in", ["PrtEmployee", "PrtAgent"])
                        .condition("fromPartyId", partyId),
                    nowMs()
                )
                .selectField("toPartyId")
                .list()
        ).map(row => row.toPartyId)
    )
}
// The waiting requests whose stage the caller may decide now (a current candidate), newest first, up to limit ({lines,
// truncated}): read from the waiting requests of the organizations the caller is on the staff of (APPR_ORG_STATUS) and of the
// kinds they may decide; a request whose record changed since is passed over before it is evaluated; at most evaluateCap are
// evaluated, and truncated says some were left unread. It grants nothing: a decision checks again. An approver named by user
// or group outside an organization's staff is reached by the step's notice.
function inbox(limit = 50, approvalKindEnumIds = null, options = {}) {
    const userId = ec.user.userId
    const none = {lines: [], truncated: false}
    if (!userId) return none
    const organizationPartyIds = staffOrganizations(ec.user.userAccount?.partyId || null)
    if (!organizationPartyIds.length) return none
    const kinds = kindsDecidedBy(userId, approvalKindEnumIds)
    if (!kinds.length) return none
    const byKind = Object.fromEntries(kinds.map(kind => [kind.approvalKindEnumId, kind]))
    const evaluateCap = Number(options.evaluateCap || inboxEvaluateCap)
    const found = []
    let evaluated = 0
    let truncated = false
    for (let offset = 0; found.length < limit && !truncated; offset += pageSize) {
        const page = Array.from(
            find(APPROVAL)
                .condition("organizationPartyId", "in", organizationPartyIds)
                .condition("statusId", "ApvPending")
                .condition("approvalKindEnumId", "in", Object.keys(byKind))
                .orderBy(["-requestedDate", "-approvalId"])
                .offset(offset)
                .limit(pageSize)
                .list()
        )
        for (const approval of page) {
            if (found.length >= limit) break
            if (evaluated >= evaluateCap) {
                truncated = true
                break
            }
            try {
                const kind = byKind[approval.approvalKindEnumId]
                if (statusOf(approval, kind) !== "ApvPending") continue
                evaluated++
                const state = evaluate(approval, {kind})
                const mine = state.waiting.filter(item => item.step && item.route.approvers.some(row => row.userId === userId))
                if (!mine.length) continue
                found.push({approval, state, steps: mine, kind})
            } catch (error) {
                // one request that cannot be read is logged and the rest go on
                ec.logger.error("Approval " + approval.approvalId + " could not be read for the inbox: " + error.message)
            }
        }
        if (page.length < pageSize) break
    }
    const lines = found.map(row =>
        Object.assign(lineOf(row.approval, "ApvPending", row.kind), {
            stepText: stageLabel(row.state, row.steps[0]),
            approvalStepIds: row.steps.map(item => item.step.approvalStepId),
            recordRevision: row.approval.recordRevision,
            requestedByPartyId: row.approval.requestedByPartyId || null
        })
    )
    return {lines, truncated}
}
// The waiting requests whose route names a party now (a candidate of a waiting step), every page: for an offboarding preview.
function waitingOnParty(partyId, approvalKindEnumIds = null) {
    const found = []
    const conditions = find(APPROVAL).condition("statusId", "ApvPending")
    const query = approvalKindEnumIds ? conditions.condition("approvalKindEnumId", "in", approvalKindEnumIds) : conditions
    for (let offset = 0; ; offset += pageSize) {
        const page = Array.from(query.orderBy("approvalId").offset(offset).limit(pageSize).list())
        for (const approval of page) {
            try {
                const kind = kindOf(approval.approvalKindEnumId)
                if (statusOf(approval, kind) !== "ApvPending") continue
                const state = evaluate(approval, {kind})
                if (state.waiting.some(item => item.route.approvers.some(row => row.partyId === partyId)))
                    found.push({approval, label: describe(kind, approval.recordId).label})
            } catch (error) {
                ec.logger.error("Approval " + approval.approvalId + " could not be read for its owner: " + error.message)
            }
        }
        if (page.length < pageSize) break
    }
    return found
}

;({
    kindOf,
    revisionOf,
    describe,
    request,
    retried,
    recordChanged,
    keepWaiting,
    holdWaiting,
    summary,
    summaryOf,
    lineOf,
    statusOf,
    decisionsOfRecord,
    previewRoute,
    decide,
    holds,
    askUnmet,
    reask,
    record,
    requirementsFor,
    assignStep,
    reroute,
    notify,
    contribute,
    contributorsOf,
    inbox,
    waitingOnParty,
    holdersOf,
    staffOf,
    statusTexts,
    decisionTexts
})
