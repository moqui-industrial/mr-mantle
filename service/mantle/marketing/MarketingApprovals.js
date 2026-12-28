// Marketing's approvals (mantle.marketing.CampaignServices; IronStone Marketing design §3 Approvals, §12 CampaignDefaults;
// impl-marketing P2, F42, §4 Nov 11) on the one approval model (mantle.approval; plans/archive/Data-Model-Review.md M5): each target is
// an ApprovalKind on its own record (MakCampaign, MakSend, MakAutomation, MakPage), its request an Approval bound to the target's
// revision, its decisions ApprovalDecisions; this module is the domain's adapter and the kinds' hook (answerKind).
//
// - A target is a campaign (P2), a send (P8), an automation (P11) or a landing page's optional review (P15): targetKinds below says
//   how each is read, its revision, its authors, its organization, its recipients and what an approval or a refusal does to it.
// - request: the author asks for approval at the target's current revision (APPROVAL_PENDING when one waits at it); the engine
//   asks the kind's default step (one holder of MARKETING_APPROVE) unless the organization has rules of the kind, and tells who
//   may decide it (the kind's topic): the holders of MARKETING_APPROVE who work for the target's organization, its authors left
//   out where they may not decide. A failure to notify is logged and the request stays.
// - decide: a holder of MARKETING_APPROVE in the target's organization approves or refuses (a refusal needs its reason,
//   REASON_REQUIRED) the waiting request at the revision named: a revision that is not the current one STALE_REVISION (naming
//   it), none waiting APPROVAL_NOT_REQUESTED, one already decided ALREADY_DECIDED (the target read locked and the approval locked
//   by the engine, so two concurrent decisions decide once). The authors (every user who wrote it since its last approval,
//   ApprovalContributor rows written by each material change, a page's saved versions: the hook's contributors of every step,
//   authorsOf) and the requester never decide it (SELF_APPROVAL) unless the organization's
//   MarketingPolicy has the one-person-team flag on and, for a send, it has fewer than 500 recipients (the hook's self-approval
//   answer); such a decision is the engine's self-approval (isSelfApproved Y).
// - supersede: a material change of a target (a campaign's organization, parent, dates, currency, budget or manager; a send's or an
//   automation's revision) closes its waiting request (ApvSuperseded) and voids its approval (ApvVoided), notices read. A landing
//   page's text saved again (textSaved) closes the request that waits on an earlier version, and leaves an approval, its version's.
// - currentApproval: whether the target's approval still holds at the action that consumes it (a campaign's start, a send's
//   release and resume, an automation's activation): approved at its revision now, with every requirement in force met (R14).
// - decisions: a target's requests and decisions, newest first, for a reader of its organization.
//
// Refusals carry reason codes (EntityLib.js denied).
// hemp: mr-mantle:process/ApproveMarketing
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const marketingAccess = ec.resource.script("component://mr-mantle/service/mantle/marketing/MarketingAccess.js")
const {find, one, rows, denied, call} = lib
const engine = () => ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")

const APPROVAL = "mantle.approval.Approval"
const DECISION = "mantle.approval.ApprovalDecision"
const CONTRIBUTOR = "mantle.approval.ApprovalContributor"
const STEP = "mantle.approval.ApprovalStep"
const STEP_CONTRIBUTOR = "mantle.approval.ApprovalStepContributor"
const CAMPAIGN = "mantle.marketing.campaign.MarketingCampaign"
const POLICY = "mantle.marketing.campaign.MarketingPolicy"
// the user's call (§4 Nov 11): under the one-person-team flag an author approves their own send to fewer than this many recipients
const selfApprovalLimit = 500

const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const organizationName = partyId => (partyId ? one("mantle.party.Organization", {partyId})?.organizationName || partyId : "")

// ===== policy =====
// The organization's MarketingPolicy in effect at a date (now by default), or null: none means the defaults (no self-approval, a
// manager required).
function policyOf(organizationPartyId, date = ec.user.nowTimestamp) {
    return organizationPartyId ? lib.rowInEffect(rows(POLICY, {organizationPartyId}), date) : null
}
// Whether the author may decide their own draft (the one-person team's flag, §4 Nov 11): with the flag on, a campaign (which
// sends nothing itself: each of its sends is approved on its own) and a send to fewer than 500 recipients; never with the flag off,
// never a send of 500 or more (or of an unknown count), never an automation (its steps send without a count).
function selfApprovalAdmits(policy, kindKey, recipientCount) {
    if (policy?.selfApprovalAllowed !== "Y") return false
    if (kindKey === "campaign") return true
    if (kindKey === "send") return recipientCount != null && Number(recipientCount) < selfApprovalLimit
    return false
}

// ===== targets =====
const campaignStatusText = {
    MKTG_CAMP_PLANNED: "Planned",
    MKTG_CAMP_APPROVED: "Approved",
    MKTG_CAMP_INPROGRESS: "In progress",
    MKTG_CAMP_COMPLETED: "Completed",
    MKTG_CAMP_CANCELLED: "Cancelled"
}
// What approval needs of a campaign (design §3: organization, dates, budget currency, responsible parties); the problems found.
function campaignProblems(campaign, policy) {
    const problems = []
    if (marketingAccess.unowned(campaign.organizationPartyId)) problems.push("it belongs to no organization")
    if (!campaign.fromDate || !campaign.thruDate) problems.push("it needs its dates")
    // its Through day is its last, so a one-day campaign's dates are the same day (MKT-UI-002)
    else if (lib.ms(campaign.thruDate) < lib.ms(campaign.fromDate)) problems.push("it ends before it starts")
    if ((campaign.budgetedCost != null || campaign.estimatedCost != null) && !campaign.costUomId)
        problems.push("its budget needs a currency")
    if (policy?.managerRequired !== "N") {
        const managers = rows("mantle.marketing.campaign.MarketingCampaignParty", {
            marketingCampaignId: campaign.marketingCampaignId,
            roleTypeId: "MarketingCampaignManager"
        }).filter(row => lib.active(row))
        if (!managers.length) problems.push("it needs a manager")
    }
    return problems
}
// Each kind of target: its kind of approval, topic, how it is read and what a decision does to it.
const targetKinds = {
    campaign: {
        name: "Campaign",
        approvalKindEnumId: "MakCampaign",
        topic: "MarketingCampaignApproval",
        entity: CAMPAIGN,
        read: (targetId, lock) => {
            const query = find(CAMPAIGN, {marketingCampaignId: targetId})
            return (lock ? query.forUpdate(true) : query).one()
        },
        revision: row => Number(row.campaignRevision || 1),
        organization: row => row.organizationPartyId,
        // its creator and whoever made the current revision's material change (P2 review): an approver who changed the budget
        // does not approve that budget
        authors: row => Array.from(new Set([row.createdByUserId, row.revisedByUserId].filter(Boolean))),
        label: row => row.campaignName || row.marketingCampaignId,
        recipientCount: () => null,
        // approval is asked of a planned campaign only
        requestable: row => {
            if (row.statusId !== "MKTG_CAMP_PLANNED")
                denied(
                    "STATUS_INVALID",
                    "Campaign " + row.marketingCampaignId + " is " + (campaignStatusText[row.statusId] || row.statusId)
                )
        },
        problems: (row, policy) => campaignProblems(row, policy),
        approved: row =>
            call("update#" + CAMPAIGN, {
                marketingCampaignId: row.marketingCampaignId,
                statusId: "MKTG_CAMP_APPROVED",
                statusId_changeReason: "Approved by " + (ec.user.username || ec.user.userId)
            }),
        refused: () => {},
        linkFields: row => ({marketingCampaignId: row.marketingCampaignId})
    },
    // P8: a send (CampaignSend), its rules in MarketingSends.js sendKind: requested while a draft, approved to Approved, refused back
    // to draft; what approval needs is its preparation at the current revision with an eligible recipient, an approved campaign and
    // a ready promotional profile; its recipients are those counted at that preparation
    send: {
        name: "Send",
        approvalKindEnumId: "MakSend",
        topic: "MarketingSendApproval",
        entity: "mantle.marketing.campaign.CampaignSend",
        read: (targetId, lock) => sendKind().read(targetId, lock),
        revision: row => sendKind().revision(row),
        organization: row => row.organizationPartyId,
        authors: row => sendKind().authors(row),
        label: row => row.sendName || row.campaignSendId,
        recipientCount: row => sendKind().recipientCount(row),
        requestable: row => sendKind().requestable(row),
        problems: row => sendKind().problems(row),
        requested: row => sendKind().requested(row),
        approved: row => sendKind().approved(row),
        refused: row => sendKind().refused(row),
        linkFields: row => ({campaignSendId: row.campaignSendId})
    },
    // P11: an automation (MarketingAutomation), its rules in MarketingAutomations.js automationKind: requested while a draft, approved to
    // Approved (a dispatcher activates it), refused back to draft; what approval needs is an approved campaign, a ready promotional
    // profile, a send step and the trigger's source; it has no recipient count, so it is never self-approved (selfApprovalAdmits)
    automation: {
        name: "Automation",
        approvalKindEnumId: "MakAutomation",
        topic: "MarketingAutomationApproval",
        entity: "mantle.marketing.automation.MarketingAutomation",
        read: (targetId, lock) => automationKind().read(targetId, lock),
        revision: row => automationKind().revision(row),
        organization: row => row.organizationPartyId,
        authors: row => automationKind().authors(row),
        label: row => row.automationName || row.marketingAutomationId,
        recipientCount: () => null,
        requestable: row => automationKind().requestable(row),
        problems: row => automationKind().problems(row),
        requested: row => automationKind().requested(row),
        approved: row => automationKind().approved(row),
        refused: row => automationKind().refused(row),
        linkFields: row => ({marketingAutomationId: row.marketingAutomationId})
    },
    // P15 (§4 Nov 14): a landing page's optional review (PublicSitePage of a Marketing mount), its rules in MarketingContent.js
    // pageKind: asked by a content author at the page's text version (the count of its saved versions), decided by an approver who did
    // not save that version or ask; it publishes nothing and stops nothing (publish#SitePage stays the content grant's act), and has no
    // recipient count, so it is never self-approved
    page: {
        name: "Landing page",
        approvalKindEnumId: "MakPage",
        topic: "MarketingPageReview",
        entity: "mantle.public.PublicSitePage",
        editCapability: "contentEdit",
        read: (targetId, lock) => pageKind().read(targetId, lock),
        revision: row => pageKind().revision(row),
        organization: row => row.organizationPartyId,
        authors: row => pageKind().authors(row),
        authorsSince: (row, sinceMs) => pageKind().authorsSince(row, sinceMs),
        label: row => row.title || row.sitePageId,
        recipientCount: () => null,
        requestable: row => pageKind().requestable(row),
        problems: () => [],
        approved: () => {},
        refused: () => {},
        linkFields: row => ({sitePageId: row.sitePageId})
    }
}
const sendKind = () => ec.resource.script("component://mr-mantle/service/mantle/marketing/MarketingSends.js").sendKind
const automationKind = () =>
    ec.resource.script("component://mr-mantle/service/mantle/marketing/MarketingAutomations.js").automationKind
const pageKind = () => ec.resource.script("component://mr-mantle/service/mantle/marketing/MarketingContent.js").pageKind
const kindOf = kindKey => {
    if (!Object.hasOwn(targetKinds, kindKey)) denied("KIND_UNAVAILABLE", "Approval of " + kindKey + " is not available")
    return targetKinds[kindKey]
}
// ===== authors (S3: every user who wrote the target since its last approval) =====
// A user's material change of a target (its creation with creator): an ApprovalContributor row of it, in the change's transaction.
function contribute(kindKey, targetId, creator = false) {
    if (!text(targetId) || !ec.user.userId) return
    engine().contribute(kindOf(kindKey).entity, text(targetId), {creator})
}
const targetIdOf = (kind, row) => String(Object.values(kind.linkFields(row))[0])
// When the target was last approved: its latest approving decision of an approval that was approved (approved now, or voided by a
// later change); null when it never was.
function lastApprovedMs(kind, targetId) {
    let last = null
    for (const approval of rows(APPROVAL, {
        approvalKindEnumId: kind.approvalKindEnumId,
        recordEntityName: kind.entity,
        recordId: targetId
    })) {
        if (!["ApvApproved", "ApvVoided"].includes(approval.statusId)) continue
        for (const decision of rows(DECISION, {approvalId: approval.approvalId, decisionEnumId: "AdrApproved"})) {
            const at = lib.ms(decision.decisionDate)
            if (at != null && (last == null || at > last)) last = at
        }
    }
    return last
}
// The authors of a target's revision now, who never decide it unless the one-person-team flag admits them: every user who wrote
// it since its last approval (its ApprovalContributor rows; a page's saved versions), the maker of the current revision, and, until it
// is first approved, its creator (a target made before its authors were recorded has only these two). An author of an earlier
// revision that was approved may decide a later one.
function authorsOf(kindKey, row) {
    const kind = kindOf(kindKey)
    const targetId = targetIdOf(kind, row)
    const since = lastApprovedMs(kind, targetId)
    const written = kind.authorsSince
        ? kind.authorsSince(row, since)
        : rows(CONTRIBUTOR, {recordEntityName: kind.entity, recordId: targetId})
              .filter(entry => since == null || (lib.ms(entry.lastDate) ?? 0) > since)
              .map(entry => entry.userId)
    const recorded = since == null ? kind.authors(row) : [row.revisedByUserId].filter(Boolean)
    return Array.from(new Set(written.concat(recorded).filter(Boolean)))
}

const kindByEnum = approvalKindEnumId =>
    Object.entries(targetKinds).find(([, kind]) => kind.approvalKindEnumId === approvalKindEnumId)?.[0] || null

// A target the caller may act on in their scope: missing or outside it RECORD_UNAVAILABLE, a reader's scope.
function targetOf(userScope, kindKey, targetId, lock = false) {
    const kind = kindOf(kindKey)
    const row = targetId ? kind.read(targetId, lock) : null
    if (!row || !marketingAccess.covers(userScope, kind.organization(row)))
        denied("RECORD_UNAVAILABLE", kind.name + " " + (targetId || "") + " is not available")
    return {kind, row}
}

// The target's organization, from its row (null when it cannot be read).
function organizationOfTarget(kind, targetId) {
    const row = targetId ? kind.read(targetId) : null
    return row ? kind.organization(row) : null
}
// The waiting request of a target at a revision (an Approval, ApvPending), or null.
function pendingRequest(kind, targetId, revision) {
    return (
        Array.from(
            find(APPROVAL, {
                approvalKindEnumId: kind.approvalKindEnumId,
                recordEntityName: kind.entity,
                recordId: targetId,
                statusId: "ApvPending"
            })
                .orderBy("-requestedDate")
                .list()
        ).find(row => Number(row.recordRevision) === Number(revision)) || null
    )
}
// The approval of a target that still holds at the action (R14: approved at its revision now, every requirement in force met by
// unexpired decisions), with its requester, its authors (who wrote what was asked) and its deciders, or null: what a campaign's start, a send's release and resume and an
// automation's activation need. revision: the target's revision the caller read, which it must be at.
function currentApproval(kindKey, targetId, revision = null) {
    const kind = kindOf(kindKey)
    const organizationPartyId = organizationOfTarget(kind, targetId)
    if (!organizationPartyId) return null
    const held = engine().holds(kind.approvalKindEnumId, targetId, organizationPartyId)
    if (!held.holds) return null
    const approval = one(APPROVAL, {approvalId: held.approvalId})
    if (!approval || (revision != null && Number(approval.recordRevision) !== Number(revision))) return null
    const approvedRows = rows(DECISION, {approvalId: approval.approvalId, decisionEnumId: "AdrApproved"}).sort(
        (a, b) => (lib.ms(a.decisionDate) ?? 0) - (lib.ms(b.decisionDate) ?? 0)
    )
    const last = approvedRows[approvedRows.length - 1] || null
    return {
        approvalId: approval.approvalId,
        approvalDecisionId: last?.approvalDecisionId || null,
        recordRevision: Number(approval.recordRevision),
        requestedByUserId: approval.requestedByUserId || null,
        authorUserIds: Array.from(
            new Set(
                rows(STEP, {approvalId: approval.approvalId}).flatMap(step =>
                    rows(STEP_CONTRIBUTOR, {approvalStepId: step.approvalStepId}).map(row => row.userId)
                )
            )
        ),
        decidedByUserId: last?.decidedByUserId || null,
        decidedByUserIds: Array.from(new Set(approvedRows.map(row => row.decidedByUserId).filter(Boolean))),
        isSelfApproved: approvedRows.some(row => row.isSelfApproved === "Y")
    }
}

// Who a target's release or activation is apart from: everyone who wrote what its approval covers (its creator and every one who
// changed it since the approval before), who asked for the approval and who gave it.
function releaseParties(kindKey, row, approval) {
    const ids = new Set(kindOf(kindKey).authors(row).concat(approval?.authorUserIds || [], approval?.decidedByUserIds || []))
    if (approval?.requestedByUserId) ids.add(approval.requestedByUserId)
    return ids
}

// ===== the kinds' hook (CampaignServices answer#ApprovalKind, mantle.approval.ApprovalServices define#Kind) =====
// The holders of MARKETING_APPROVE who work for the organization (an agent or employee), enabled: a step's approvers, notified.
function approvers(organizationPartyId) {
    const groupIds = rows("moqui.security.UserGroupPermission", {userPermissionId: "MARKETING_APPROVE"})
        .filter(row => lib.active(row))
        .map(row => row.userGroupId)
    if (!groupIds.length || !organizationPartyId) return []
    const userIds = new Set()
    for (const member of Array.from(find("moqui.security.UserGroupMember").condition("userGroupId", "in", groupIds).list())) {
        if (!lib.active(member) || userIds.has(member.userId)) continue
        const account = one("moqui.security.UserAccount", {userId: member.userId})
        if (!account?.partyId || account.disabled === "Y") continue
        const works = find("mantle.party.PartyRelationship")
            .condition({fromPartyId: account.partyId, toPartyId: organizationPartyId})
            .condition("relationshipTypeEnumId", "in", ["PrtAgent", "PrtEmployee"])
            .list()
        if (Array.from(works).some(row => lib.active(row))) userIds.add(member.userId)
    }
    return Array.from(userIds)
}
const productAccess = () => ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js")
// The hook of the four kinds: the target's revision (its own counter: campaignRevision, sendRevision, automationRevision, the
// page's saved versions), its words (the notice's fields: never an audience or an address), its authors as the contributors of
// every step (whoever made it and its current revision's change), the one-person-team flag as the self-approval where no rule
// says otherwise (a campaign, a send to fewer than 500 recipients; never an automation or a page), and who decides: the holders
// of MARKETING_APPROVE who work for the target's organization (notified), and a holder the Marketing service admitted to the
// target (its scope checked first).
function answerKind(p) {
    const kindKey = kindByEnum(text(p.approvalKindEnumId))
    if (!kindKey) throw new Error("Not a Marketing kind of approval: " + p.approvalKindEnumId)
    const kind = targetKinds[kindKey]
    const targetId = text(p.recordId) || null
    const row = () => (targetId ? kind.read(targetId) : null)
    switch (p.hookOperation) {
        case "kind":
            return {defaultRoleText: "Marketing approver", approvers: true, holdsPermission: true}
        case "approvers":
            if (!(p.isDefault === true || p.isDefault === "true" || text(p.approverRoleEnumId) === "AprPermission"))
                return {candidateUserIds: null}
            return {candidateUserIds: approvers(text(p.organizationPartyId))}
        case "mayDecide":
            return {
                mayDecide:
                    !!text(p.userId) &&
                    productAccess().heldBy([text(p.userId)], [text(p.approverPermissionId) || "MARKETING_APPROVE"]).length > 0
            }
        case "holdsPermission":
            return {
                heldUserIds: productAccess().heldBy(
                    Array.from(p.userIds || []),
                    Array.from(p.permissionIds || []),
                    Array.from(p.requiredPermissionIds || [])
                )
            }
        case "revision": {
            const target = row()
            return target ? {revision: String(kind.revision(target))} : {}
        }
        case "describe": {
            const target = row()
            if (!target) return {label: kind.name.toLowerCase() + " " + (targetId || ""), message: {}}
            const organizationPartyId = kind.organization(target)
            return {
                label: kind.name.toLowerCase() + " " + kind.label(target),
                message: Object.assign(
                    {
                        targetKind: kindKey,
                        targetId,
                        targetRevision: kind.revision(target),
                        targetName: kind.label(target),
                        organizationPartyId,
                        organizationName: organizationName(organizationPartyId)
                    },
                    kind.linkFields(target)
                )
            }
        }
        case "facts": {
            const target = row()
            const authors = target ? authorsOf(kindKey, target) : []
            const byPolicy = {default: authors}
            for (const approvalPolicyId of Array.from(p.approvalPolicyIds || [])) byPolicy[approvalPolicyId] = authors
            const organizationPartyId = text(p.organizationPartyId) || (target ? kind.organization(target) : null)
            return {
                contributorsByPolicy: byPolicy,
                selfApprovalAllowed:
                    target && selfApprovalAdmits(policyOf(organizationPartyId), kindKey, kind.recipientCount(target)) ? "Y" : null
            }
        }
        case "candidates":
        case "completed":
            // decide below acts on the engine's answer itself
            return {}
    }
    throw new Error("Unknown approval hook operation " + p.hookOperation)
}

// ===== notices =====
// The users told of a request (the engine's notice of its kind's topic on the target naming the approval).
function notifiedOf(kind, targetId, approvalId) {
    let count = 0
    for (const message of rows("moqui.security.user.NotificationMessage", {
        topic: kind.topic,
        recordEntityName: kind.entity,
        recordId: targetId
    })) {
        if (lib.json(message.messageJson, {})?.approvalId !== approvalId) continue
        count += find("moqui.security.user.NotificationMessageUser", {
            notificationMessageId: message.notificationMessageId
        }).count()
    }
    return count
}

// ===== request#MarketingApproval =====
function request(p) {
    const userScope = marketingAccess.scope()
    const kindKey = text(p.targetKind) || "campaign"
    const kind = kindOf(kindKey)
    // the author's: the edit permission of the kind (P2: a campaign; P8 a send and P11 an automation, both an author's sends)
    marketingAccess.requireCapability(userScope, kind.editCapability || (kindKey === "campaign" ? "campaignEdit" : "sendEdit"))
    const targetId = text(p.targetId)
    const {row} = targetOf(userScope, kindKey, targetId, true)
    kind.requestable(row)
    const revision = kind.revision(row)
    if (p.targetRevision != null && p.targetRevision !== "" && Number(p.targetRevision) !== revision)
        denied("STALE_REVISION", kind.name + " " + targetId + " is at revision " + revision + "; review it again")
    const policy = policyOf(kind.organization(row))
    const problems = kind.problems(row, policy)
    if (problems.length) denied("NOT_READY", kind.name + " " + targetId + " cannot be approved yet: " + problems.join(", "))
    if (pendingRequest(kind, targetId, revision))
        denied("APPROVAL_PENDING", kind.name + " " + targetId + " already awaits approval at revision " + revision)
    const asked = engine().request({
        approvalKindEnumId: kind.approvalKindEnumId,
        recordId: targetId,
        organizationPartyId: kind.organization(row),
        justification: text(p.reason) || null
    })
    // P8: a kind whose state shows a request (a send awaits approval)
    if (kind.requested) kind.requested(row)
    return {approvalId: asked.approvalId, targetRevision: revision, notifiedCount: notifiedOf(kind, targetId, asked.approvalId)}
}

// ===== decide#MarketingApproval =====
function decide(p) {
    const userScope = marketingAccess.scope()
    marketingAccess.requireCapability(userScope, "approve")
    const kindKey = text(p.targetKind) || "campaign"
    const kind = kindOf(kindKey)
    const decision = text(p.decision)
    if (!["approve", "refuse"].includes(decision)) denied("DECISION_INVALID", "Approve or refuse")
    const reason = text(p.reason)
    if (decision === "refuse" && !reason) denied("REASON_REQUIRED", "A refusal needs its reason")
    const targetId = text(p.targetId)
    // the target read locked: two decisions of one draft at once decide once (the engine locks the approval too)
    const {row} = targetOf(userScope, kindKey, targetId, true)
    const revision = kind.revision(row)
    if (p.targetRevision == null || p.targetRevision === "")
        denied("REVISION_REQUIRED", "Name the revision of " + kind.name.toLowerCase() + " " + targetId + " you reviewed")
    if (Number(p.targetRevision) !== revision)
        denied("STALE_REVISION", kind.name + " " + targetId + " is at revision " + revision + "; review it again")
    const pending = pendingRequest(kind, targetId, revision)
    if (!pending) {
        const decided = rows(APPROVAL, {
            approvalKindEnumId: kind.approvalKindEnumId,
            recordEntityName: kind.entity,
            recordId: targetId
        }).some(row => Number(row.recordRevision) === revision && ["ApvApproved", "ApvRefused"].includes(row.statusId))
        if (decided) denied("ALREADY_DECIDED", kind.name + " " + targetId + " revision " + revision + " is already decided")
        denied("APPROVAL_NOT_REQUESTED", kind.name + " " + targetId + " does not await approval")
    }
    // the engine's decision: the caller one who may decide the step waiting (not an author or the requester unless the
    // one-person-team flag admits them: SELF_APPROVAL), at the revision the caller reviewed (and the steps a notice named)
    const decided = engine().decide({
        approvalId: pending.approvalId,
        approvalKindEnumId: kind.approvalKindEnumId,
        recordId: targetId,
        recordEntityName: kind.entity,
        decision,
        reason: reason || null,
        recordRevision: String(revision),
        approvalStepIds: p.approvalStepIds || null
    })
    if (decision === "approve") {
        // what approval needs, checked again: a refusal undoes the decision with the service's transaction
        const problems = kind.problems(row, policyOf(kind.organization(row)))
        if (problems.length) denied("NOT_READY", kind.name + " " + targetId + " cannot be approved: " + problems.join(", "))
        if (decided.complete) kind.approved(row)
    } else kind.refused(row)
    const recorded = one(DECISION, {approvalDecisionId: decided.approvalDecisionId})
    return {
        approvalId: decided.approvalId,
        approvalDecisionId: decided.approvalDecisionId,
        decision,
        targetRevision: revision,
        complete: !!decided.complete,
        selfApproval: recorded?.isSelfApproved === "Y"
    }
}
// The topics' handlers (approve#MarketingTarget, refuse#MarketingTarget): decide at the revision the notice names, only the steps
// it named; a notice with none is refused (REVISION_REQUIRED), one of another record too (SOURCE_INVALID).
function decideNotice(p, decision) {
    const message = p.message || {}
    const kindKey = text(message.targetKind)
    const kind = kindOf(kindKey)
    if (text(p.recordEntityName) && text(p.recordEntityName) !== kind.entity)
        denied("SOURCE_INVALID", "This notice is not of a marketing " + kindKey)
    if (text(message.targetId) && text(message.targetId) !== text(p.recordId))
        denied("SOURCE_INVALID", "This notice names another record")
    if (message.targetRevision == null || message.targetRevision === "")
        denied("REVISION_REQUIRED", "The notice names no revision; open the record to decide")
    return decide({
        targetKind: kindKey,
        targetId: text(p.recordId),
        targetRevision: message.targetRevision,
        approvalStepIds: message.approvalStepIds || null,
        decision,
        reason: p.reason
    })
}
const approveNotice = p => decideNotice(p, "approve")
const refuseNotice = p => decideNotice(p, "refuse")

// ===== supersede (a material change) =====
// A material change of the target, whatever revision it moves to: its waiting request superseded and its approval voided (the
// notices read); the count closed.
function supersede(kindKey, targetId, newRevision) {
    const kind = kindOf(kindKey)
    return engine().recordChanged(kind.approvalKindEnumId, targetId, {
        always: true,
        voidApproved: true,
        reason: "Revision " + newRevision
    })
}
// A landing page's text saved (SitePages.js): a request that waits on an earlier version superseded and its notices read, so that no
// list offers a review which can no longer be given. An approval stays: it is of its own version only.
function textSaved(sitePageId) {
    return engine().recordChanged(targetKinds.page.approvalKindEnumId, sitePageId, {reason: "The text was saved again"})
}

// ===== get#Decisions =====
const decisionText = {AdrApproved: "Approved", AdrRefused: "Refused", AdrReturned: "Returned"}
// A target's requests and decisions, newest first (as of a date for a print: rows decided by then), each with who and why.
function decisions(p) {
    const userScope = marketingAccess.scope()
    if (!userScope.capabilities.anyRead) denied("PERMISSION_DENIED", "Marketing is not open to you")
    const kindKey = text(p.targetKind) || "campaign"
    const kind = kindOf(kindKey)
    const targetId = text(p.targetId)
    const {row} = targetOf(userScope, kindKey, targetId)
    return {decisions: decisionRows(kind, targetId, p.asOf), targetRevision: kind.revision(row)}
}
// Each request (an Approval) and each of its decisions, newest first: a request or decision of a revision a later change ended
// is superseded (its approval superseded or voided by then).
function decisionRows(kind, targetId, asOf) {
    const asOfMs = asOf ? lib.ms(asOf) : null
    const by = dateValue => asOfMs == null || (lib.ms(dateValue) ?? 0) <= asOfMs
    const found = []
    for (const approval of rows(APPROVAL, {
        approvalKindEnumId: kind.approvalKindEnumId,
        recordEntityName: kind.entity,
        recordId: targetId
    })) {
        if (!by(approval.requestedDate)) continue
        const ended = ["ApvSuperseded", "ApvVoided"].includes(approval.statusId) && by(approval.closedDate)
        const shared = {
            approvalId: approval.approvalId,
            targetRevision: Number(approval.recordRevision),
            superseded: ended,
            supersededDateText: ended ? lib.dateText(approval.closedDate) : "",
            stateText: ended ? "Ended by a later change" : "Current"
        }
        found.push(
            Object.assign({}, shared, {
                approvalDecisionId: null,
                decisionEnumId: null,
                decisionText: "Approval requested",
                selfApproval: false,
                date: approval.requestedDate,
                order: 0,
                partyId: approval.requestedByPartyId,
                userId: approval.requestedByUserId,
                reason: approval.justification || ""
            })
        )
        rows(DECISION, {approvalId: approval.approvalId})
            .filter(row => by(row.decisionDate))
            .forEach((row, index) =>
                found.push(
                    Object.assign({}, shared, {
                        approvalDecisionId: row.approvalDecisionId,
                        decisionEnumId: row.decisionEnumId,
                        decisionText:
                            (decisionText[row.decisionEnumId] || row.decisionEnumId) +
                            (row.isSelfApproved === "Y" ? " (self-approval)" : ""),
                        selfApproval: row.isSelfApproved === "Y",
                        date: row.decisionDate,
                        order: index + 1,
                        partyId: row.decidedByPartyId,
                        userId: row.decidedByUserId,
                        reason: row.reason || ""
                    })
                )
            )
    }
    found.sort((a, b) => (lib.ms(b.date) ?? 0) - (lib.ms(a.date) ?? 0) || b.order - a.order)
    const names = lib.partyNames(found.map(row => row.partyId).filter(Boolean))
    return found.map(row => {
        const out = Object.assign({}, row, {
            decisionDateText: lib.dateText(row.date),
            decidedByName: names[row.partyId] || row.userId || ""
        })
        for (const field of ["date", "order", "partyId", "userId"]) delete out[field]
        return out
    })
}
// The requests awaiting a decision in the organizations named, of every Marketing kind (Home's card and attention), each with its
// kind (targetKindEnumId: the kind of approval), target, revision and date.
function pendingRows(organizationPartyIds) {
    if (!organizationPartyIds.length) return []
    return Array.from(
        find(APPROVAL)
            .condition(
                "approvalKindEnumId",
                "in",
                Object.values(targetKinds).map(kind => kind.approvalKindEnumId)
            )
            .condition("organizationPartyId", "in", organizationPartyIds)
            .condition("statusId", "ApvPending")
            .orderBy("requestedDate")
            .list()
    ).map(row => ({
        approvalId: row.approvalId,
        targetKindEnumId: row.approvalKindEnumId,
        targetId: row.recordId,
        targetRevision: Number(row.recordRevision),
        decisionDate: row.requestedDate,
        requestedByUserId: row.requestedByUserId || null
    }))
}

const operations = {request, decide, approveNotice, refuseNotice, decisions, answerKind}
;({
    execute: (op, parameters) => {
        if (!Object.hasOwn(operations, op)) throw new Error("Unknown marketing approval operation " + op)
        return operations[op](parameters || {})
    },
    answerKind,
    contribute,
    releaseParties,
    authorsOf,
    selfApprovalLimit,
    selfApprovalAdmits,
    policyOf,
    targetKinds,
    kindByEnum,
    currentApproval,
    pendingRequest,
    pendingRows,
    supersede,
    textSaved,
    decisionRows,
    campaignProblems,
    approvers
})
