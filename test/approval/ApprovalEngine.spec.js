// The one approval engine (mantle/approval/Approvals.js; plans/archive/Data-Model-Review.md M5, R14, §9 row 6): a changed rule on an
// unchanged record asks only the new step and keeps the valid decision, and an approval no longer holds at the action when a
// rule is added; an expired vote counts neither toward its quorum nor at the action; the alternate, then the organization's
// fallback, while fewer may decide than the votes a step needs; separation across steps and a quorum of distinct parties; a
// departed approver drops out and the step waits for an authorized assignment; a contributor of the record does not decide it
// unless the rule allows self-approval; the inbox lists only current candidates, and a decision checks authority again.
// Standalone: a spec-local kind of approval over Party records (no hook: the record's own stamp is its revision), its own
// organizations, people, employments, groups and users. People's kinds are PeopleApprovals'.
// Run: ./moq test mr-mantle --spec ApprovalEngine
const prefix = "APR_ENG"
const kindId = prefix + "_KIND"
const permission = prefix + "_DECIDE"
const since = "2000-01-01T00:00:00Z"
const POLICY = "mantle.approval.ApprovalPolicy"
const DECISION = "mantle.approval.ApprovalDecision"
const engine = () => ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")
const state = {}

const find = (entity, conditions) => ec.entity.find(entity).condition(conditions).disableAuthz()
// an engine call as a user, in its own transaction: its answer, or the reason code of its refusal
function as(username, work) {
    login(username)
    ec.artifactExecution.disableAuthz()
    ec.message.pushErrors()
    try {
        return ec.transaction.runRequireNew(null, "The spec's approval call failed", () => work(engine()))
    } catch (error) {
        return {error: error.reason || /[A-Z][A-Z0-9_]{3,}(?=:)/.exec(String(error.message))?.[0] || String(error.message)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
const code = out => out?.error || ""
function organization(name) {
    const partyId = prefix + "_ORG_" + name
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
    call("create#mantle.party.Organization", {partyId, organizationName: "Approval engine " + name})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    return partyId
}
// a person on the staff of the organizations (an agent of each), with an account in a group of their own that holds the kind's
// decide permission when approver is true
function person(name, organizationPartyIds, approver = true) {
    const partyId = prefix + "_" + name
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId, firstName: "Eng", lastName: name})
    for (const organizationPartyId of organizationPartyIds)
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: partyId,
            toPartyId: organizationPartyId,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
    const userId = prefix + "_U_" + name
    call("create#moqui.security.UserGroup", {userGroupId: userId, description: "Approval engine " + name})
    if (approver)
        call("create#moqui.security.UserGroupPermission", {userGroupId: userId, userPermissionId: permission, fromDate: since})
    call("create#moqui.security.UserAccount", {
        userId,
        username: userId,
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA",
        timeZone: ec.user.userAccount?.timeZone || "America/Chicago"
    })
    call("create#moqui.security.UserGroupMember", {userGroupMemberId: userId, userId, userGroupId: userId, fromDate: since})
    state[name] = {partyId, userId}
    return state[name]
}
// a record to approve: a party of its own
let records = 0
function record() {
    const partyId = prefix + "_REC_" + ++records
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    return partyId
}
const rule = (organizationPartyId, values) =>
    call("create#" + POLICY, Object.assign({organizationPartyId, approvalKindEnumId: kindId, fromDate: since}, values))
        .approvalPolicyId
const ask = (organizationPartyId, recordId, username = state.REQ.userId) =>
    as(username, e => e.request({approvalKindEnumId: kindId, recordId, organizationPartyId}))
const decide = (username, approvalId, parameters = {}) =>
    as(username, e => e.decide(Object.assign({approvalId, decision: "approve"}, parameters)))
const summaryOf = (approvalId, username = "john.doe") =>
    as(username, e => e.summaryOf(find("mantle.approval.Approval", {approvalId}).one()))
const waitingSteps = summary => (summary.steps || []).filter(step => step.stateText === "Waiting")
const names = step => step?.approverNames || ""

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#moqui.security.UserPermission", {userPermissionId: permission, description: "Decide spec approvals"})
        call("create#moqui.basic.Enumeration", {enumId: kindId, enumTypeId: "ApprovalKind", description: "Engine spec approval"})
        call("create#mantle.approval.ApprovalKind", {
            approvalKindEnumId: kindId,
            recordEntityName: "mantle.party.Party",
            decidePermissionId: permission,
            selfApprovalAllowed: "N",
            separateApprover: "N"
        })
        state.orgs = {}
        for (const name of ["CHANGE", "EXPIRY", "FALLBACK", "QUORUM", "DEPART", "AUTHOR", "INBOX"])
            state.orgs[name] = organization(name)
        const all = Object.values(state.orgs)
        person("REQ", all)
        for (const name of ["P1", "P2", "P3", "A", "B", "C", "ALT", "FB", "D", "E", "AUTHOR", "CAND", "OTHER"]) person(name, all)
        // one who never worked for the organizations: a rule naming them finds no one
        person("AWAY", [])
        // an assigner without the decide permission
        person("ADMIN", all, false)
    },
    cleanupSpec() {
        ec.message.clearErrors()
        login("john.doe")
    }
})

feature(
    "a changed rule on an unchanged record asks only the new step and keeps the valid decision; at the action an added rule is unmet",
    {
        when() {
            const org = state.orgs.CHANGE
            const p1Rule = rule(org, {sequenceNum: 1, approverRoleEnumId: "AprParty", approverPartyId: state.P1.partyId})
            rule(org, {sequenceNum: 2, approverRoleEnumId: "AprParty", approverPartyId: state.P2.partyId})
            const recordId = record()
            const asked = ask(org, recordId)
            const first = decide(state.P1.userId, asked.approvalId)
            // a parallel rule of step 1 added after P1 approved: the request is routed again and asks only for it
            rule(org, {
                sequenceNum: 1,
                approverRoleEnumId: "AprParty",
                approverPartyId: state.P3.partyId,
                fromDate: ec.user.nowTimestamp
            })
            as("john.doe", e => e.reroute(org, kindId))
            const changed = summaryOf(asked.approvalId)
            const stepRows = find("mantle.approval.ApprovalStep", {approvalId: asked.approvalId}).count()
            const early = code(decide(state.P2.userId, asked.approvalId))
            // a notice authorizes only the steps and the revision it named: P1's step is done, and revision 0 is not the request's
            const stale = {
                steps: code(
                    decide(state.P3.userId, asked.approvalId, {
                        approvalStepIds: [
                            find("mantle.approval.ApprovalStep", {approvalId: asked.approvalId, approvalPolicyId: p1Rule}).one()
                                .approvalStepId
                        ]
                    })
                ),
                revision: code(decide(state.P3.userId, asked.approvalId, {recordRevision: "0"}))
            }
            const third = decide(state.P3.userId, asked.approvalId)
            const last = decide(state.P2.userId, asked.approvalId)
            // a record approved under one rule: a rule added later is not met at the action, though the record is unchanged
            const second = state.orgs.EXPIRY
            const one = rule(second, {sequenceNum: 1, approverRoleEnumId: "AprParty", approverPartyId: state.A.partyId})
            const held = record()
            const heldAsk = ask(second, held)
            decide(state.A.userId, heldAsk.approvalId)
            const before = as("john.doe", e => e.holds(kindId, held))
            const added = rule(second, {sequenceNum: 1, approverRoleEnumId: "AprParty", approverPartyId: state.B.partyId})
            const after = as("john.doe", e => e.holds(kindId, held))
            // another organization asks of the same record: its own request, which leaves the first as it was
            const otherOrg = ask(org, held)
            // the unmet rule alone is asked for, at the same revision, keeping A's decision
            const unmet = as("john.doe", e => e.askUnmet(kindId, held, second))
            const byB = decide(state.B.userId, heldAsk.approvalId)
            const again = as("john.doe", e => e.holds(kindId, held, second))
            const byOrganization = as("john.doe", e => [
                e.summary(kindId, held, second).statusId,
                e.summary(kindId, held, org).statusId
            ])
            call("update#" + POLICY, {approvalPolicyId: added, thruDate: ec.user.nowTimestamp})
            state.expiryRule = one
            return {
                asked: [asked.statusId, waitingSteps(asked).map(names)],
                first: [first.error || "", first.statusId],
                changed: {
                    waiting: waitingSteps(changed).map(names),
                    votes: changed.steps.map(step => step.votes),
                    decisions: changed.decisions.map(row => row.decidedByName)
                },
                stepRows,
                early,
                stale,
                third: [third.error || "", third.statusId],
                last: [last.error || "", last.statusId, last.complete],
                holds: [before.holds, after.holds, after.reason],
                unmet: [
                    unmet.error || "",
                    unmet.statusId,
                    unmet.met,
                    waitingSteps(unmet).map(names),
                    unmet.steps.map(step => step.votes)
                ],
                otherOrg: [otherOrg.error || "", otherOrg.approvalId !== heldAsk.approvalId],
                byB: [byB.error || "", byB.statusId],
                again: again.holds,
                byOrganization
            }
        },
        then({asked, first, changed, stepRows, early, stale, third, last, holds, unmet, otherOrg, byB, again, byOrganization}) {
            asked == ["ApvPending", ["Eng P1"]]
            first == ["", "ApvPending"]
            changed == {waiting: ["Eng P3"], votes: [1, 0, 0], decisions: ["Eng P1"]}
            stepRows == 3
            early == "NOT_APPROVER"
            stale == {steps: "REVISION_CHANGED", revision: "REVISION_CHANGED"}
            third == ["", "ApvPending"]
            last == ["", "ApvApproved", true]
            holds == [true, false, "REQUIREMENT_UNMET"]
            unmet == ["", "ApvPending", false, ["Eng B"], [1, 0]]
            otherOrg == ["", true]
            byB == ["", "ApvApproved"]
            again == true
            byOrganization == ["ApvApproved", "ApvPending"]
        }
    }
)

feature("an expired vote counts neither toward its quorum nor at the action, and its decider may vote again", {
    when() {
        const org = state.orgs.EXPIRY
        const recordId = record()
        // the rule of the feature before (A decides one step), with a decision that stands for a day
        call("update#" + POLICY, {approvalPolicyId: state.expiryRule, thruDate: ec.user.nowTimestamp})
        rule(org, {sequenceNum: 1, approverRoleEnumId: "AprPermission", quorum: 2, expiryDays: 1, fromDate: ec.user.nowTimestamp})
        const asked = ask(org, recordId)
        decide(state.A.userId, asked.approvalId)
        const decided = find(DECISION, {approvalId: asked.approvalId}).one()
        const expireDays = Math.round((lib().ms(decided.expireDate) - lib().ms(decided.decisionDate)) / 86400000)
        const counted = summaryOf(asked.approvalId).steps[0].votes
        // a day later: the vote has expired
        call("update#" + DECISION, {approvalDecisionId: decided.approvalDecisionId, expireDate: new Date(Date.now() - 60000)})
        const lapsed = summaryOf(asked.approvalId)
        const afterB = decide(state.B.userId, asked.approvalId)
        const again = decide(state.A.userId, asked.approvalId)
        return {
            expireDays,
            counted,
            lapsed: [lapsed.steps[0].votes, lapsed.decisions.map(row => row.expired)],
            afterB: [afterB.error || "", afterB.statusId],
            again: [again.error || "", again.repeated, again.statusId],
            decisions: find(DECISION, {approvalId: asked.approvalId}).count()
        }
    },
    then({expireDays, counted, lapsed, afterB, again, decisions}) {
        expireDays == 1
        counted == 1
        lapsed == [0, [true]]
        afterB == ["", "ApvPending"]
        again == ["", false, "ApvApproved"]
        decisions == 3
    }
})

feature("while fewer may decide than a step needs, its alternate joins, then the organization's fallback", {
    when() {
        const org = state.orgs.FALLBACK
        rule(org, {approverRoleEnumId: "AprFallback", approverPartyId: state.FB.partyId})
        const one = rule(org, {
            sequenceNum: 1,
            approverRoleEnumId: "AprParty",
            approverPartyId: state.AWAY.partyId,
            alternatePartyId: state.ALT.partyId
        })
        const single = ask(org, record())
        const route = summary => summary.steps[0].approverNames + " via " + summary.steps[0].via
        const singleStep = find("mantle.approval.ApprovalStep", {approvalId: single.approvalId}).one().approvalStepId
        const assign = username =>
            code(as(username, e => e.assignStep({approvalStepId: singleStep, assignedUserId: state.E.userId, reason: "Cover"})))
        // the alternate decides it, so it is no one else's to give away: not by the alternate, not by an administrator
        const assigning = {byAlternate: assign(state.ALT.userId), byAdmin: assign(state.ADMIN.userId)}
        // the same step needing two votes: the alternate is not enough, so the fallback joins
        call("update#" + POLICY, {approvalPolicyId: one, thruDate: ec.user.nowTimestamp})
        rule(org, {
            sequenceNum: 1,
            approverRoleEnumId: "AprParty",
            approverPartyId: state.AWAY.partyId,
            alternatePartyId: state.ALT.partyId,
            quorum: 2,
            fromDate: ec.user.nowTimestamp
        })
        const pair = ask(org, record())
        const byAlternate = decide(state.ALT.userId, pair.approvalId)
        const byFallback = decide(state.FB.userId, pair.approvalId)
        const vias = Array.from(find(DECISION, {approvalId: pair.approvalId}).orderBy("decisionDate").list()).map(
            row => row.approverViaEnumId
        )
        return {
            assigning,
            single: route(single),
            pair: [pair.steps[0].approverNames, pair.unresolved],
            decided: [byAlternate.statusId, byFallback.statusId],
            vias
        }
    },
    then({assigning, single, pair, decided, vias}) {
        assigning == {byAlternate: "ASSIGNER_INVALID", byAdmin: "STEP_DECIDABLE"}
        single == "Eng ALT via AviAlternate"
        pair == ["Eng ALT, Eng FB", false]
        decided == ["ApvPending", "ApvApproved"]
        vias == ["AviAlternate", "AviFallback"]
    }
})

feature("a quorum counts distinct parties, and a separate approver decides no other step of the request", {
    when() {
        const org = state.orgs.QUORUM
        rule(org, {sequenceNum: 1, approverRoleEnumId: "AprPermission", quorum: 2})
        rule(org, {sequenceNum: 2, approverRoleEnumId: "AprPermission", separateApprover: "Y"})
        const asked = ask(org, record())
        const firstA = decide(state.A.userId, asked.approvalId)
        const retryA = decide(state.A.userId, asked.approvalId)
        const afterA = summaryOf(asked.approvalId)
        const byB = decide(state.B.userId, asked.approvalId)
        const second = summaryOf(asked.approvalId)
        const secondNames = waitingSteps(second)[0].approverNames.split(", ")
        const separated = decide(state.B.userId, asked.approvalId)
        const byC = decide(state.C.userId, asked.approvalId)
        return {
            firstA: [firstA.statusId, retryA.repeated, afterA.steps[0].votes, afterA.steps[0].votesText],
            byB: byB.statusId,
            second: [secondNames.includes("Eng A"), secondNames.includes("Eng B"), secondNames.includes("Eng C")],
            separated: [code(separated), separated.repeated],
            byC: [byC.error || "", byC.statusId]
        }
    },
    then({firstA, byB, second, separated, byC}) {
        firstA == ["ApvPending", true, 1, "1 of 2 approvals"]
        byB == "ApvPending"
        second == [false, false, true]
        // B decided step 1: deciding again answers the first decision, never a second vote
        separated == ["", true]
        byC == ["", "ApvApproved"]
    }
})

feature("an approver who leaves drops out, the step waits for an authorized assignment, and its assignee decides", {
    when() {
        const org = state.orgs.DEPART
        rule(org, {sequenceNum: 1, approverRoleEnumId: "AprParty", approverPartyId: state.D.partyId})
        const asked = ask(org, record())
        const before = asked.steps[0].approverNames
        const stepId = find("mantle.approval.ApprovalStep", {approvalId: asked.approvalId}).one().approvalStepId
        const assign = (username, assignedUserId, reason = "D left the organization") =>
            as(username, e => e.assignStep({approvalStepId: stepId, assignedUserId, reason}))
        // while D works there the step is D's: D does not hand it on, and no one gives it away
        const whileThere = {
            byRoute: code(assign(state.D.userId, state.E.userId)),
            byAdmin: code(assign(state.ADMIN.userId, state.E.userId))
        }
        const agent = find("mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: state.D.partyId,
            toPartyId: org
        }).one()
        call("update#mantle.party.PartyRelationship", {
            partyRelationshipId: agent.partyRelationshipId,
            thruDate: new Date(Date.now() - 60000)
        })
        const left = summaryOf(asked.approvalId)
        const leaver = code(decide(state.D.userId, asked.approvalId))
        const refusals = {
            self: code(assign(state.ADMIN.userId, state.ADMIN.userId)),
            noReason: code(assign(state.ADMIN.userId, state.E.userId, "")),
            notApprover: code(assign(state.ADMIN.userId, state.REQ.userId))
        }
        const assigned = assign(state.ADMIN.userId, state.E.userId)
        const after = summaryOf(asked.approvalId)
        const byE = decide(state.E.userId, asked.approvalId)
        return {
            before,
            whileThere,
            left: [left.unresolved, left.waitingText, left.steps[0].approverNames],
            leaver,
            refusals,
            assigned: !!assigned.approvalStepAssignmentId,
            after: [after.steps[0].approverNames, after.steps[0].via, after.unresolved],
            byE: [byE.error || "", byE.statusId],
            via: find(DECISION, {approvalId: asked.approvalId}).one().approverViaEnumId
        }
    },
    then({before, whileThere, left, leaver, refusals, assigned, after, byE, via}) {
        before == "Eng D"
        whileThere == {byRoute: "ASSIGNER_INVALID", byAdmin: "STEP_DECIDABLE"}
        left == [true, "Waiting: no one may decide one approval yet", ""]
        leaver == "NOT_APPROVER"
        refusals == {self: "ASSIGNER_INVALID", noReason: "REASON_REQUIRED", notApprover: "NOT_APPROVER"}
        assigned == true
        after == ["Eng E", "AviAssignment", false]
        byE == ["", "ApvApproved"]
        via == "AviAssignment"
    }
})

feature("a contributor of the record does not decide it; a rule that allows self-approval lets them, marked self-approved", {
    when() {
        const org = state.orgs.AUTHOR
        const strict = rule(org, {sequenceNum: 1, approverRoleEnumId: "AprPermission"})
        const recordId = record()
        as(state.AUTHOR.userId, e => e.contribute("mantle.party.Party", recordId, {creator: true}))
        const asked = ask(org, recordId)
        const listed = asked.steps[0].approverNames.split(", ")
        const byAuthor = code(decide(state.AUTHOR.userId, asked.approvalId))
        const byRequester = code(decide(state.REQ.userId, asked.approvalId))
        // the organization's explicit rule allows self-approval
        call("update#" + POLICY, {approvalPolicyId: strict, thruDate: ec.user.nowTimestamp})
        rule(org, {sequenceNum: 1, approverRoleEnumId: "AprPermission", selfApprovalAllowed: "Y", fromDate: ec.user.nowTimestamp})
        const allowedRecord = record()
        as(state.AUTHOR.userId, e => e.contribute("mantle.party.Party", allowedRecord, {creator: true}))
        const allowedAsk = ask(org, allowedRecord)
        const allowed = decide(state.AUTHOR.userId, allowedAsk.approvalId)
        return {
            listed: [listed.includes("Eng AUTHOR"), listed.includes("Eng REQ"), listed.includes("Eng A")],
            byAuthor,
            byRequester,
            allowed: [
                allowed.error || "",
                allowed.statusId,
                find(DECISION, {approvalId: allowedAsk.approvalId}).one()?.isSelfApproved
            ]
        }
    },
    then({listed, byAuthor, byRequester, allowed}) {
        listed == [false, false, true]
        byAuthor == "SELF_APPROVAL"
        byRequester == "SELF_APPROVAL"
        allowed == ["", "ApvApproved", "Y"]
    }
})

feature("the inbox lists a request only for its current candidates, and a decision checks authority again", {
    when() {
        const org = state.orgs.INBOX
        rule(org, {sequenceNum: 1, approverRoleEnumId: "AprParty", approverPartyId: state.CAND.partyId})
        const asked = ask(org, record())
        const listed = username =>
            as(username, e => e.inbox(50, [kindId]))
                .lines.map(row => row.approvalId)
                .filter(id => id === asked.approvalId).length
        // two hundred waiting requests of an organization the candidate is not on the staff of: the inbox does not read them
        const far = organization("FAR")
        for (let n = 0; n < 200; n++)
            call("create#mantle.approval.Approval", {
                approvalKindEnumId: kindId,
                recordEntityName: "mantle.party.Party",
                recordId: far,
                recordRevision: "0",
                organizationPartyId: far,
                statusId: "ApvPending",
                requestedDate: ec.user.nowTimestamp
            })
        const started = Date.now()
        const candidate = listed(state.CAND.userId)
        const elapsed = Date.now() - started
        const other = listed(state.OTHER.userId)
        // a second request for the candidate: an inbox that evaluates one says it left some unread
        ask(org, record())
        const capped = as(state.CAND.userId, e => e.inbox(50, [kindId], {evaluateCap: 1}))
        const truncated = [capped.lines.length, capped.truncated, as(state.CAND.userId, e => e.inbox(50, [kindId])).truncated]
        // the candidate loses the decide permission after reading the inbox
        call("update#moqui.security.UserGroupMember", {
            userGroupMemberId: state.CAND.userId,
            thruDate: new Date(Date.now() - 60000)
        })
        const afterLoss = listed(state.CAND.userId)
        const decided = code(decide(state.CAND.userId, asked.approvalId))
        return {
            candidate,
            fast: elapsed < 3000,
            truncated,
            other,
            afterLoss,
            decided,
            status: find("mantle.approval.Approval", {approvalId: asked.approvalId}).one().statusId
        }
    },
    then({candidate, fast, truncated, other, afterLoss, decided, status}) {
        candidate == 1
        fast == true
        truncated == [1, true, false]
        other == 0
        afterLoss == 0
        decided == "NOT_APPROVER"
        status == "ApvPending"
    }
})

feature("two parallel rules with different authors: each author decides the other's step, never their own", {
    when() {
        const org = organization("LINES")
        const lines = prefix + "_LINES"
        call("create#moqui.basic.Enumeration", {enumId: lines, enumTypeId: "ApprovalKind", description: "Engine spec lines"})
        call("create#mantle.approval.ApprovalKind", {
            approvalKindEnumId: lines,
            recordEntityName: "mantle.party.Party",
            hookServiceName: "mantle.approvaltest.ApprovalTestServices.answer#ApprovalKind",
            decidePermissionId: permission,
            selfApprovalAllowed: "N",
            separateApprover: "N"
        })
        for (const name of ["A", "AUTHOR", "C"])
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtAgent",
                fromPartyId: state[name].partyId,
                toPartyId: org,
                toRoleTypeId: "OrgInternal",
                fromDate: since
            })
        const ruleOf = author =>
            call("create#" + POLICY, {
                organizationPartyId: org,
                approvalKindEnumId: lines,
                sequenceNum: 1,
                approverRoleEnumId: "AprPermission",
                description: "authors: " + author.userId,
                fromDate: since
            }).approvalPolicyId
        // the discount rule covers the lines AUTHOR wrote, the free-line rule those A wrote
        const discount = ruleOf(state.AUTHOR)
        const freeLine = ruleOf(state.A)
        const recordId = record()
        for (const name of ["AUTHOR", "A"]) as(state[name].userId, e => e.contribute("mantle.party.Party", recordId))
        const asked = as(state.REQ.userId, e => e.request({approvalKindEnumId: lines, recordId, organizationPartyId: org}))
        const named = asked.steps.map(step => [step.approvalPolicyId === discount ? "discount" : "freeLine", step.approverNames])
        const byAuthor = decide(state.AUTHOR.userId, asked.approvalId)
        const decidedStep = find("mantle.approval.ApprovalStep", {
            approvalStepId: find(DECISION, {approvalId: asked.approvalId}).one().approvalStepId
        }).one().approvalPolicyId
        const byA = decide(state.A.userId, asked.approvalId)
        const stepIds = Array.from(find("mantle.approval.ApprovalStep", {approvalId: asked.approvalId}).list()).map(
            row => row.approvalStepId
        )
        const kept = Array.from(find("mantle.approval.ApprovalStepContributor", {userId: state.AUTHOR.userId}).list()).filter(
            row => stepIds.includes(row.approvalStepId)
        ).length
        return {
            named: named
                .map(([which, approvers]) => [
                    which,
                    approvers.split(", ").includes("Eng AUTHOR"),
                    approvers.split(", ").includes("Eng A")
                ])
                .sort((a, b) => a[0].localeCompare(b[0])),
            byAuthor: [byAuthor.error || "", byAuthor.statusId, decidedStep === freeLine],
            byA: [byA.error || "", byA.statusId],
            kept
        }
    },
    then({named, byAuthor, byA, kept}) {
        named ==
            [
                ["discount", false, true],
                ["freeLine", true, false]
            ]
        byAuthor == ["", "ApvPending", true]
        byA == ["", "ApvApproved"]
        kept == 1
    }
})

feature("two requests at once of one record: one waits and the other is refused, or with one key, replays it", {
    when() {
        const org = state.orgs.QUORUM
        const work = (threadNum, args) => {
            login(args.username)
            ec.artifactExecution.disableAuthz()
            try {
                const asked = ec.resource
                    .script("component://mr-mantle/service/mantle/approval/Approvals.js")
                    .request({
                        approvalKindEnumId: args.kindId,
                        recordId: args.recordId,
                        organizationPartyId: args.org,
                        operationKey: args.key
                    })
                return {approvalId: asked.approvalId, repeated: !!asked.repeated, error: ""}
            } catch (error) {
                return {error: error.reason || String(error.message)}
            } finally {
                ec.message.clearErrors()
            }
        }
        const plain = record()
        const keyed = record()
        const args = {username: state.REQ.userId, kindId, org}
        const unkeyed = parallel(2, work, Object.assign({recordId: plain, key: null}, args))
        const withKey = parallel(2, work, Object.assign({recordId: keyed, key: "APR-ENG-CONC"}, args))
        const waiting = recordId => find("mantle.approval.Approval", {recordId, statusId: "ApvPending"}).count()
        return {
            unkeyed: unkeyed.map(row => row.error).sort(),
            plainWaiting: waiting(plain),
            withKey: [
                withKey.map(row => row.error).join(""),
                withKey.map(row => row.repeated).sort(),
                withKey[0].approvalId === withKey[1].approvalId
            ],
            keyedWaiting: waiting(keyed)
        }
    },
    then({unkeyed, plainWaiting, withKey, keyedWaiting}) {
        unkeyed == ["", "APPROVAL_PENDING"]
        plainWaiting == 1
        withKey == ["", [false, true], true]
        keyedWaiting == 1
    }
})

feature("two reroutes at once ask for a new rule's step once", {
    when() {
        const org = organization("REROUTE")
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: state.P1.partyId,
            toPartyId: org,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
        rule(org, {sequenceNum: 1, approverRoleEnumId: "AprParty", approverPartyId: state.P1.partyId})
        const asked = ask(org, record())
        rule(org, {sequenceNum: 2, approverRoleEnumId: "AprParty", approverPartyId: state.P1.partyId})
        parallel(
            2,
            (threadNum, args) => {
                ec.artifactExecution.disableAuthz()
                ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js").reroute(args.org, args.kindId)
                return true
            },
            {org, kindId}
        )
        return {steps: find("mantle.approval.ApprovalStep", {approvalId: asked.approvalId}).count()}
    },
    then({steps}) {
        steps == 2
    }
})

feature("separation and the quorum count a decider with no party as their user", {
    when() {
        const org = organization("NOPARTY")
        // a user with no party who holds the decide permission
        const userId = prefix + "_U_NOPARTY"
        call("create#moqui.security.UserAccount", {
            userId,
            username: userId,
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA",
            timeZone: ec.user.userAccount?.timeZone || "America/Chicago"
        })
        call("create#moqui.security.UserGroupMember", {
            userGroupMemberId: userId,
            userId,
            userGroupId: state.A.userId,
            fromDate: since
        })
        rule(org, {sequenceNum: 1, approverRoleEnumId: "AprUser", approverUserId: userId})
        rule(org, {sequenceNum: 2, approverRoleEnumId: "AprUser", approverUserId: userId, separateApprover: "Y"})
        const asked = ask(org, record())
        const first = decide(userId, asked.approvalId)
        const after = summaryOf(asked.approvalId)
        const second = decide(userId, asked.approvalId)
        return {
            first: [first.error || "", first.statusId],
            after: [after.steps[0].votes, waitingSteps(after)[0].approverNames, after.unresolved],
            second: [second.error || "", second.repeated, second.statusId]
        }
    },
    then({first, after, second}) {
        first == ["", "ApvPending"]
        after == [1, "", true]
        second == ["", true, "ApvPending"]
    }
})

feature("a request of a kind with no rule in effect and no default step is refused", {
    when() {
        const org = organization("NORULE")
        return {code: code(ask(org, record()))}
    },
    then({code}) {
        code == "POLICY_REQUIRED"
    }
})

feature("a system's request has no requester, and a decision may stand for a time the domain sets", {
    when() {
        const org = organization("SYSTEM")
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: state.A.partyId,
            toPartyId: org,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
        rule(org, {sequenceNum: 1, approverRoleEnumId: "AprParty", approverPartyId: state.A.partyId, expiryDays: 30})
        const recordId = record()
        // A asks as the record (a hold the system placed) and decides it at once: not their own request
        const until = new Date(Date.now() + 86400000)
        const released = as(state.A.userId, e => {
            const asked = e.request({approvalKindEnumId: kindId, recordId, organizationPartyId: org, systemRequest: true})
            return Object.assign(e.decide({approvalId: asked.approvalId, decision: "approve", expireDate: until}), {
                requester: find("mantle.approval.Approval", {approvalId: asked.approvalId}).one().requestedByUserId
            })
        })
        const decided = find(DECISION, {approvalId: released.approvalId}).one()
        const before = as("john.doe", e => e.holds(kindId, recordId, org).holds)
        call("update#" + DECISION, {approvalDecisionId: decided.approvalDecisionId, expireDate: new Date(Date.now() - 60000)})
        const after = as("john.doe", e => e.holds(kindId, recordId, org))
        return {
            released: [released.error || "", released.statusId, released.requester || null],
            // the decision carries its approval's organization (its organization filter)
            decisionOrg: decided.organizationPartyId === org,
            // the domain's day, not the rule's thirty
            expireDays: Math.round((lib().ms(decided.expireDate) - lib().ms(decided.decisionDate)) / 86400000),
            holds: [before, after.holds, after.reason]
        }
    },
    then({released, decisionOrg, expireDays, holds}) {
        released == ["", "ApvApproved", null]
        decisionOrg == true
        expireDays == 1
        holds == [true, false, "REQUIREMENT_UNMET"]
    }
})

feature("a recorded decision (a policy's, or a person's where none was required) holds on its own until it expires", {
    when() {
        const org = organization("RECORDED")
        const recordId = record()
        // no rule and no default step: nothing is required, and a person's approval is recorded as self-approved
        const required = as("john.doe", e => e.requirementsFor({approvalKindEnumId: kindId, recordId, organizationPartyId: org}))
        const byPayer = as(state.REQ.userId, e =>
            e.record({approvalKindEnumId: kindId, recordId, organizationPartyId: org, selfApproved: true, operationKey: "rec-1"})
        )
        const again = as(state.REQ.userId, e =>
            e.record({approvalKindEnumId: kindId, recordId, organizationPartyId: org, selfApproved: true, operationKey: "rec-1"})
        )
        const payerDecision = find(DECISION, {approvalId: byPayer.approvalId}).one()
        const held = as("john.doe", e => e.holds(kindId, recordId, org).holds)
        const shown = summaryOf(byPayer.approvalId)
        // a policy's decision has no decider: the caller is who recorded it; past its date it no longer holds
        const other = record()
        const byPolicy = as(state.REQ.userId, e =>
            e.record({
                approvalKindEnumId: kindId,
                recordId: other,
                organizationPartyId: org,
                decisionSourceEnumId: "AdsPolicy",
                expireDate: new Date(Date.now() - 60000)
            })
        )
        const policyDecision = find(DECISION, {approvalId: byPolicy.approvalId}).one()
        const lapsed = as("john.doe", e => e.holds(kindId, other, org))
        const refusedNoReason = code(
            as(state.REQ.userId, e => e.record({approvalKindEnumId: kindId, recordId: other, organizationPartyId: org, decision: "refuse"}))
        )
        // a recorded decision is always an organization's
        const noOrganization = code(as(state.REQ.userId, e => e.record({approvalKindEnumId: kindId, recordId: other})))
        return {
            noOrganization,
            required: [required.required, required.basis],
            byPayer: [byPayer.error || "", byPayer.statusId, payerDecision.isSelfApproved, payerDecision.decisionSourceEnumId],
            again: [again.repeated, again.approvalId === byPayer.approvalId],
            held,
            shown: [shown.statusId, shown.recorded, shown.steps.length],
            byPolicy: [
                byPolicy.error || "",
                policyDecision.decidedByUserId || null,
                policyDecision.recordedByUserId,
                policyDecision.decisionSourceEnumId
            ],
            lapsed: [lapsed.holds, lapsed.reason],
            refusedNoReason
        }
    },
    then({noOrganization, required, byPayer, again, held, shown, byPolicy, lapsed, refusedNoReason}) {
        noOrganization == "ORGANIZATION_REQUIRED"
        required == [false, "none"]
        byPayer == ["", "ApvApproved", "Y", "AdsPerson"]
        again == [true, true]
        held == true
        shown == ["ApvApproved", true, 0]
        byPolicy == ["", null, state.REQ.userId, "AdsPolicy"]
        lapsed == [false, "EXPIRED"]
        refusedNoReason == "REASON_REQUIRED"
    }
})

feature("a refused approval asked again keeps the other rule's approval at its revision and asks the refused rule anew", {
    when() {
        const org = organization("REASK")
        for (const name of ["P1", "P2"])
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtAgent",
                fromPartyId: state[name].partyId,
                toPartyId: org,
                toRoleTypeId: "OrgInternal",
                fromDate: since
            })
        rule(org, {sequenceNum: 1, approverRoleEnumId: "AprParty", approverPartyId: state.P1.partyId})
        rule(org, {sequenceNum: 1, approverRoleEnumId: "AprParty", approverPartyId: state.P2.partyId})
        const recordId = record()
        const asked = ask(org, recordId)
        const notRefused = code(as(state.REQ.userId, e => e.reask(kindId, recordId, org)))
        decide(state.P1.userId, asked.approvalId)
        const refused = decide(state.P2.userId, asked.approvalId, {decision: "refuse", reason: "Not this one"})
        const again = as(state.REQ.userId, e => e.reask(kindId, recordId, org))
        const last = decide(state.P2.userId, asked.approvalId)
        return {
            notRefused,
            refused: refused.statusId,
            again: [again.error || "", again.statusId, waitingSteps(again).map(names), again.steps.map(step => step.votes)],
            steps: find("mantle.approval.ApprovalStep", {approvalId: asked.approvalId}).count(),
            last: [last.error || "", last.statusId]
        }
    },
    then({notRefused, refused, again, steps, last}) {
        notRefused == "NOT_REFUSED"
        refused == "ApvRefused"
        again == ["", "ApvPending", ["Eng P2"], [1, 0]]
        steps == 3
        last == ["", "ApvApproved"]
    }
})

// a kind whose hook finds its deciders itself (service/mantle/approval/ApprovalTestServices.xml: approvers are the members of
// APR_ENG_LISTED, mayDecide admits a member of APR_ENG_ADMITTED, holdsPermission is ProductAccess.heldBy)
feature("a hook's deciders: the listed and the admitted, each with the step's own permission, never self, a disabled administrator, a project client or across separation", {
    when() {
        const hookKind = prefix + "_HOOK"
        const stepPermission = prefix + "_STEP"
        call("create#moqui.security.UserPermission", {userPermissionId: stepPermission, description: "A spec step's permission"})
        call("create#moqui.basic.Enumeration", {enumId: hookKind, enumTypeId: "ApprovalKind", description: "Engine spec hook kind"})
        call("create#mantle.approval.ApprovalKind", {
            approvalKindEnumId: hookKind,
            recordEntityName: "mantle.party.Party",
            hookServiceName: "mantle.approval.ApprovalTestServices.answer#TestKind",
            decidePermissionId: permission,
            selfApprovalAllowed: "N",
            separateApprover: "N"
        })
        for (const userGroupId of ["APR_ENG_LISTED", "APR_ENG_ADMITTED"])
            call("create#moqui.security.UserGroup", {userGroupId, description: "Engine spec " + userGroupId})
        const grant = (name, userPermissionId) =>
            call("create#moqui.security.UserGroupPermission", {userGroupId: state[name].userId, userPermissionId, fromDate: since})
        const join = (name, userGroupId) =>
            call("create#moqui.security.UserGroupMember", {userId: state[name].userId, userGroupId, fromDate: since})
        // none of them is on the organization's staff
        for (const name of ["H_NOSTEP", "H_LISTED", "H_ADMITTED", "H_DISABLED", "H_CLIENT"]) person(name, [])
        join("H_NOSTEP", "APR_ENG_LISTED")
        join("H_LISTED", "APR_ENG_LISTED")
        // an administrator listed with a disabled account: not a candidate
        join("H_DISABLED", "APR_ENG_LISTED")
        grant("H_LISTED", stepPermission)
        for (const name of ["H_ADMITTED", "H_DISABLED", "H_CLIENT", "REQ"]) join(name, "APR_ENG_ADMITTED")
        for (const name of ["H_ADMITTED", "H_CLIENT", "H_DISABLED", "REQ"]) grant(name, stepPermission)
        // an administrator holds every permission, but not with a disabled account; a project client holds none
        join("H_DISABLED", "ADMIN")
        call("update#moqui.security.UserAccount", {userId: state.H_DISABLED.userId, disabled: "Y"})
        grant("H_CLIENT", "PROJECT_CLIENT")
        const org = organization("HOOK")
        const rule = values =>
            call("create#" + POLICY, Object.assign({organizationPartyId: org, approvalKindEnumId: hookKind, fromDate: since}, values))
        rule({sequenceNum: 1, approverRoleEnumId: "AprPermission", approverPermissionId: stepPermission})
        rule({sequenceNum: 2, approverRoleEnumId: "AprPermission", approverPermissionId: stepPermission, separateApprover: "Y"})
        const recordId = record()
        const asked = as(state.REQ.userId, e => e.request({approvalKindEnumId: hookKind, recordId, organizationPartyId: org}))
        const listed = waitingSteps(summaryOf(asked.approvalId)).map(names)
        const by = name => decide(state[name].userId, asked.approvalId)
        const self = code(by("REQ"))
        const client = code(by("H_CLIENT"))
        const noStep = code(by("H_NOSTEP"))
        const admitted = by("H_ADMITTED")
        const via = find(DECISION, {approvalId: asked.approvalId, decidedByUserId: state.H_ADMITTED.userId}).one().approverViaEnumId
        // separation: the admitted approver of step 1 does not take step 2 (their first decision is answered again)
        const again = by("H_ADMITTED")
        const stillWaiting = waitingSteps(summaryOf(asked.approvalId)).map(names)
        const last = by("H_LISTED")
        return {
            listed,
            self,
            client,
            noStep,
            admitted: [admitted.error || "", admitted.statusId],
            via,
            again: [again.error || "", again.repeated, again.statusId],
            stillWaiting,
            last: [last.error || "", last.statusId]
        }
    },
    then({listed, self, client, noStep, admitted, via, again, stillWaiting, last}) {
        listed == ["Eng H_LISTED"]
        self == "SELF_APPROVAL"
        client == "NOT_APPROVER"
        noStep == "NOT_APPROVER"
        admitted == ["", "ApvPending"]
        via == "AviAuthority"
        again == ["", true, "ApvPending"]
        stillWaiting == ["Eng H_LISTED"]
        last == ["", "ApvApproved"]
    }
})

feature("asked again after a refusal, the new step keeps separation from the deciders of the other steps", {
    when() {
        const org = organization("REASKSEP")
        for (const name of ["P1", "A", "B"])
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtAgent",
                fromPartyId: state[name].partyId,
                toPartyId: org,
                toRoleTypeId: "OrgInternal",
                fromDate: since
            })
        rule(org, {sequenceNum: 1, approverRoleEnumId: "AprParty", approverPartyId: state.P1.partyId})
        rule(org, {sequenceNum: 2, approverRoleEnumId: "AprPermission", separateApprover: "Y"})
        const recordId = record()
        const asked = ask(org, recordId)
        decide(state.P1.userId, asked.approvalId)
        decide(state.A.userId, asked.approvalId, {decision: "refuse", reason: "Not yet"})
        const again = as(state.REQ.userId, e => e.reask(kindId, recordId, org))
        const byP1 = decide(state.P1.userId, asked.approvalId)
        const last = decide(state.B.userId, asked.approvalId)
        return {
            again: [again.error || "", again.statusId, waitingSteps(again).map(names).join()],
            byP1: [byP1.error || "", byP1.repeated, byP1.statusId],
            last: [last.error || "", last.statusId]
        }
    },
    then({again, byP1, last}) {
        again[0] == "" && again[1] == "ApvPending"
        !again[2].includes("Eng P1") && again[2].includes("Eng A") && again[2].includes("Eng B")
        byP1 == ["", true, "ApvPending"]
        last == ["", "ApvApproved"]
    }
})

// the forms of work and production (plans/archive/data-model-review/Work.md 3, R40): a requester the domain names is the requester and
// self; a requester with no party is self by their user; a hook's default steps are asked in order, each decided by a holder
// of its permission; a decision recorded for the party a step names counts as that party's, the recorder kept beside it
feature("a named requester and one with no party are self; a hook's default steps in order; a decision recorded for a named party", {
    when() {
        const org = organization("NAMED")
        for (const name of ["REQ", "A", "B", "C", "D"])
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtAgent",
                fromPartyId: state[name].partyId,
                toPartyId: org,
                toRoleTypeId: "OrgInternal",
                fromDate: since
            })
        // the requester named by the caller (A names B): B is refused as self, A decides it
        rule(org, {sequenceNum: 1, approverRoleEnumId: "AprPermission"})
        const namedRecord = record()
        const unknown = as(state.A.userId, e =>
            e.request({approvalKindEnumId: kindId, recordId: namedRecord, organizationPartyId: org, requestedByUserId: "NO_SUCH_USER"})
        )
        const named = as(state.A.userId, e =>
            e.request({approvalKindEnumId: kindId, recordId: namedRecord, organizationPartyId: org, requestedByUserId: state.B.userId})
        )
        const namedRow = find("mantle.approval.Approval", {approvalId: named.approvalId}).one()
        const byNamed = code(decide(state.B.userId, named.approvalId))
        const byCaller = decide(state.A.userId, named.approvalId)
        // a requester with no party, whom a rule names by user: self by their user
        const loneId = prefix + "_U_LONE"
        call("create#moqui.security.UserGroup", {userGroupId: loneId, description: "Approval engine lone"})
        call("create#moqui.security.UserGroupPermission", {userGroupId: loneId, userPermissionId: permission, fromDate: since})
        call("create#moqui.security.UserAccount", {
            userId: loneId,
            username: loneId,
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA",
            timeZone: ec.user.userAccount?.timeZone || "America/Chicago"
        })
        call("create#moqui.security.UserGroupMember", {userGroupMemberId: loneId, userId: loneId, userGroupId: loneId, fromDate: since})
        const loneOrg = organization("LONE")
        call("create#" + POLICY, {
            organizationPartyId: loneOrg,
            approvalKindEnumId: kindId,
            fromDate: since,
            sequenceNum: 1,
            approverRoleEnumId: "AprUser",
            approverUserId: loneId
        })
        const loneAsked = as(loneId, e => e.request({approvalKindEnumId: kindId, recordId: record(), organizationPartyId: loneOrg}))
        const byLone = code(decide(loneId, loneAsked.approvalId))
        // a hook's default steps: a holder of the first step's permission, then of the second's
        const stepsKind = prefix + "_STEPS_KIND"
        for (const userPermissionId of ["APR_ENG_SA", "APR_ENG_SB"])
            call("create#moqui.security.UserPermission", {userPermissionId, description: "A spec default step's permission"})
        call("create#moqui.security.UserGroupPermission", {userGroupId: state.A.userId, userPermissionId: "APR_ENG_SA", fromDate: since})
        call("create#moqui.security.UserGroupPermission", {userGroupId: state.B.userId, userPermissionId: "APR_ENG_SB", fromDate: since})
        call("create#moqui.basic.Enumeration", {enumId: stepsKind, enumTypeId: "ApprovalKind", description: "Engine spec steps"})
        call("create#mantle.approval.ApprovalKind", {
            approvalKindEnumId: stepsKind,
            recordEntityName: "mantle.party.Party",
            hookServiceName: "mantle.approvaltest.ApprovalTestServices.answer#ApprovalKind",
            decidePermissionId: permission,
            defaultRoleEnumId: "AprPermission",
            selfApprovalAllowed: "N",
            separateApprover: "N"
        })
        const stepsRecord = prefix + "_REC_STEPS"
        call("create#mantle.party.Party", {partyId: stepsRecord, partyTypeEnumId: "PtyOrganization"})
        const stepsAsked = as(state.REQ.userId, e =>
            e.request({approvalKindEnumId: stepsKind, recordId: stepsRecord, organizationPartyId: org})
        )
        const firstWaiting = waitingSteps(stepsAsked).map(step => step.roleText + ": " + names(step))
        const secondFirst = code(decide(state.B.userId, stepsAsked.approvalId))
        const first = decide(state.A.userId, stepsAsked.approvalId)
        const second = decide(state.B.userId, stepsAsked.approvalId)
        // a decision recorded for the party a rule names (D records C's answer): C's, with D as its recorder
        const forOrg = organization("RECFOR")
        for (const name of ["REQ", "B", "C"])
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtAgent",
                fromPartyId: state[name].partyId,
                toPartyId: forOrg,
                toRoleTypeId: "OrgInternal",
                fromDate: since
            })
        rule(forOrg, {sequenceNum: 1, approverRoleEnumId: "AprParty", approverPartyId: state.C.partyId})
        const forAsked = ask(forOrg, record())
        const recordFor = (partyId, approvalId) =>
            as(state.D.userId, e => e.decide({approvalId, decision: "approve", decidedForPartyId: partyId}, {recordFor: true}))
        const notNamed = code(recordFor(state.B.partyId, forAsked.approvalId))
        // the requester does not record the answer to their own request
        const byRequester = code(
            as(state.REQ.userId, e =>
                e.decide({approvalId: forAsked.approvalId, decision: "approve", decidedForPartyId: state.C.partyId}, {recordFor: true})
            )
        )
        const recorded = recordFor(state.C.partyId, forAsked.approvalId)
        const row = find(DECISION, {approvalId: forAsked.approvalId}).one()
        return {
            unknown: code(unknown),
            namedRequester: [namedRow.requestedByUserId, namedRow.requestedByPartyId],
            byNamed,
            byCaller: [code(byCaller), byCaller.statusId],
            byLone,
            firstWaiting,
            secondFirst,
            steps: [first.statusId, second.statusId],
            notNamed,
            byRequester,
            recorded: [code(recorded), recorded.statusId],
            row: [row.decidedByPartyId, row.decidedByUserId || null, row.recordedByUserId]
        }
    },
    then(out) {
        out.unknown == "REQUESTER_INVALID"
        out.namedRequester == [state.B.userId, state.B.partyId]
        out.byNamed == "SELF_APPROVAL"
        out.byCaller == ["", "ApvApproved"]
        out.byLone == "SELF_APPROVAL"
        out.firstWaiting.length == 1 && out.firstWaiting[0].startsWith("First reviewer") && out.firstWaiting[0].includes("Eng A")
        out.secondFirst == "NOT_APPROVER"
        out.steps == ["ApvPending", "ApvApproved"]
        out.notNamed == "NOT_APPROVER"
        out.byRequester == "SELF_APPROVAL"
        out.recorded == ["", "ApvApproved"]
        out.row == [state.C.partyId, null, state.D.userId]
    }
})

// A view-only reader of a record asks its kind's hook whether it needs approval (a finance reader's draft invoice), so a hook
// left at its verb's action (all) hides the record from them.
feature("the hook of every shipped kind of approval is declared a read", {
    when() {
        const hooks = Array.from(find("mantle.approval.ApprovalKind", {}).condition("hookServiceName", "is-not-null", null).list())
            .filter(row => !row.approvalKindEnumId.startsWith(prefix) && !row.hookServiceName.startsWith("mantle.approvaltest."))
            .map(row => row.hookServiceName)
        const names = Array.from(new Set(hooks))
        const notRead = names.filter(name => {
            const [path, noun] = name.split("#")
            const at = path.lastIndexOf(".")
            const definition = MNode.parse("component://mr-mantle/service/" + path.slice(0, at).replace(/\./g, "/") + ".xml")
                .children("service")
                .find(node => node.attribute("verb") === path.slice(at + 1) && node.attribute("noun") === noun)
            return definition?.attribute("authz-action") !== "view"
        })
        return {count: names.length, notRead}
    },
    then({count, notRead}) {
        count > 5
        notRead == []
    }
})

function lib() {
    return ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
}
