// The account of a person whose employment ends (mantle.party.IdentityServices, mantle.humanres.PeopleServices): a fixed term's end
// closes it, told ahead to HR and the operators, unless the person is hired on, works elsewhere after a merge, or the employment is
// ended in Admin; an invitation to an account is sent and accepted only while the employment goes on, and an account made from one
// has the end that is set already. Standalone, with UserProvisioning's people (EmploymentAccessFixtures).
// Run: ./moq test mr-mantle --spec EmploymentEndAccess
const prefix = "EEND_SPEC"
const {
    S,
    P,
    since,
    setup,
    day,
    state,
    as,
    code,
    rows,
    one,
    organization,
    person,
    member,
    change,
    leaver,
    employmentAt,
    leaves,
    endAccess,
    hireAt,
    endOf,
    runDueJob,
    openAccount,
    fixedTerm,
    setTerm,
    operationsOf,
    operationOf,
    termSteps,
    toldOf
} = ec.resource.script("component://mr-mantle/test/party/EmploymentAccessFixtures.js")({
    prefix,
    tag: "eend",
    title: "Ending Spec"
})

spec({
    setupSpec() {
        setup()
    },
    cleanupSpec() {
        ec.message.clearErrors()
        ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
})

feature("a fixed term's end closes the account as a separation does, told to HR and the operator days ahead, unless the person is hired on", {
    when() {
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const date = now + 5 * day
        const fixed = key => fixedTerm(key, date)
        // one hired for the term, a contractor before
        ec.resource.script("component://mr-mantle/test/ServiceGrants.js").grantEmployment(prefix + "_HR", ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"])
        const ends = person("TermEnds", [state.orgA], "eend.termends", "PrtAgent")
        ec.entity
            .find("mantle.party.PartyRelationship")
            .condition({fromPartyId: ends.partyId, toPartyId: state.orgA})
            .updateAll({thruDate: ec.user.nowTimestamp})
        const hired = as(state.hr.username, P + "hire#Employee", {
            partyId: ends.partyId,
            workEmail: "termends.eend@example.com",
            organizationPartyId: state.orgA,
            fromDate: now,
            thruDate: date
        })
        if (hired.error) throw new Error(hired.error)
        member(prefix + "_STAFF", ends.userId)
        call("create#moqui.security.UserAppPassword", {
            appPasswordId: prefix + "_APP_TermEnds",
            userId: ends.userId,
            name: "Phone mail",
            passwordHash: "eend-TermEnds",
            createdDate: ec.user.nowTimestamp
        })
        call("create#moqui.security.UserSshKey", {
            sshKeyId: prefix + "_SSH_TermEnds",
            userId: ends.userId,
            fingerprint: "SHA256:eendTermEnds",
            publicKey: "ssh-ed25519 AAAA eend",
            fromDate: ec.user.nowTimestamp
        })
        const renewed = fixed("TermRenewed")
        const extended = fixed("TermExtended")
        const separated = fixed("TermSeparated")
        const contractor = fixed("TermAgent")
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: contractor.partyId,
            toPartyId: state.orgA,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
        const everyone = [ends, renewed, extended, separated, contractor]
        const out = {set: runDueJob(everyone).termEnds, again: runDueJob(everyone).termEnds}
        out.first = operationsOf(ends)
        const operationId = operationOf(ends)
        const hrNotices = rows("moqui.security.user.NotificationMessageUser", {userId: state.hr.userId})
            .map(row => one("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId}))
            .filter(message => message?.topic === "PeopleTermEnding" && JSON.parse(message.messageJson).partyId === ends.partyId)
        out.told = [toldOf(operationId).length, hrNotices.length, hrNotices[0]?.titleText]
        out.dayText = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").dateText(date)
        // before the date one is hired again, one's term is made longer and one is separated, keeping the account
        hireAt(renewed, state.orgA, date)
        setTerm(extended, now + 90 * day)
        change(separated.partyId, state.orgA, "EckSeparation", state.hr.userId, {effectiveDate: date, closeAccount: "N"})
        out.closed = runDueJob(everyone, date).accountsClosed
        out.after = everyone.map(who => operationsOf(who).join(";"))
        out.accounts = everyone.map((who, index) =>
            openAccount(who, ["TermEnds", "TermRenewed", "TermExtended", "TermSeparated", "TermAgent"][index])
        )
        // HR makes the term longer once it has closed the account: it stays closed, and the operator is told, once
        call("mantle.humanres.EmploymentServices.update#Employment", {partyRelationshipId: hired.partyRelationshipId, thruDate: now + 90 * day})
        runDueJob([ends], date)
        runDueJob([ends], date)
        out.longer = [operationsOf(ends).join(";"), openAccount(ends, "TermEnds"), toldOf(operationId).slice(1).join()]
        return out
    },
    then(out) {
        const all = termSteps
        out.set === 4 && out.again === 0
        out.first.join() === "Scheduled " + all("Scheduled")
        out.told.join("|") ===
            "1|1|Fixed term ends " + out.dayText + ", and the account closes unless they are hired on: TermEnds Provision (Ending Spec A)"
        out.closed === 1
        out.after.join("|") ===
            ["Completed " + all("Done"), "Completed " + all("Skipped"), "Withdrawn " + all("Skipped"), "Withdrawn " + all("Skipped"), ""].join("|")
        out.accounts.join("|") === ["disabled  "].concat(Array(4).fill("enabled app ssh")).join("|")
        out.longer.join("|") ===
            "Withdrawn " + all("Done") + "|disabled  |An account that is closed, of a person who works again Ending Spec A"
    }
})

feature("only a term HR set closes an account by itself, and only one the job may close, after a notice; a separation asked for decides first", {
    when() {
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const date = now + 5 * day
        const out = {}
        // an operator ends one membership in Admin and removes another person from the organization
        const inAdmin = leaver("EndedInAdmin", null, "Y")
        const membership = one("mantle.party.PartyRelationship", {partyRelationshipId: inAdmin.employmentId})
        const ended = as(state.operator.username, S + "store#OrganizationMembership", {
            partyRelationshipId: inAdmin.employmentId,
            expectedRevision: String(ec.user.timestampMillis(membership.lastUpdatedStamp)),
            thruDate: date
        })
        const removed = leaver("Removed", null, "Y")
        const removal = as(state.operator.username, S + "start#Lifecycle", {
            userId: removed.userId,
            kind: "removeOrganization",
            organizationPartyId: state.orgA,
            effectiveDate: date,
            reason: "Moves on"
        })
        out.ended = [ended.error, ended.applied, removal.error, removal.applied]
        // an administrator's account, a term that had ended before the job saw it, one long over, and one whose separation is asked for
        const held = fixedTerm("TermHeld", date)
        const administrator = person("TermAdmin", [state.orgA], "eend.termadmin")
        for (const who of [held, administrator]) member("ADMIN", who.userId)
        const late = fixedTerm("TermLate", now - day)
        const old = fixedTerm("TermOld", now - 100 * day)
        const asked = fixedTerm("TermAsked", date)
        const separation = change(asked.partyId, state.orgA, "EckSeparation", state.hr.userId, {
            effectiveDate: date,
            closeAccount: "N",
            statusId: "EchRequested"
        })
        const everyone = [inAdmin, removed, held, late, old, asked]
        const keys = ["EndedInAdmin", "Removed", "TermHeld", "TermLate", "TermOld", "TermAsked"]
        out.set = runDueJob(everyone).termEnds
        out.late = [operationsOf(late).join(), toldOf(operationOf(late)).length]
        out.closed = runDueJob(everyone, date).accountsClosed
        out.accounts = everyone.map((who, index) => openAccount(who, keys[index]))
        out.held = [
            operationsOf(held).join(),
            one("mantle.party.UserLifecycleOperationStep", {
                userLifecycleOperationId: operationOf(held),
                stepKind: "disableAccount"
            }).reasonCode,
            toldOf(operationOf(held)).length,
            toldOf(operationOf(held), administrator.userId).join()
        ]
        out.none = operationsOf(old).length
        out.waits = operationsOf(asked).join()
        // an employer with no HR editor or operator of its own: HR of the organization above it is told, and the members of ADMIN
        const branch = organization("BRANCH", "Ending Spec Branch")
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtOrgRollup",
            fromPartyId: branch,
            toPartyId: state.orgA,
            fromDate: since
        })
        const alone = organization("ALONE", "Ending Spec Alone")
        const [ofBranch, ofAlone] = [branch, alone].map((organizationPartyId, index) => {
            const who = person("TermBranch" + index, [organizationPartyId], "eend.termbranch" + index)
            who.employmentId = employmentAt(who, organizationPartyId)
            setTerm(who, date)
            return who
        })
        runDueJob([ofBranch, ofAlone])
        out.above = [
            rows("moqui.security.user.NotificationMessageUser", {userId: state.hr.userId})
                .map(row => one("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId}))
                .filter(message => message?.topic === "PeopleTermEnding" && JSON.parse(message.messageJson).partyId === ofBranch.partyId).length,
            toldOf(operationOf(ofAlone), administrator.userId).length
        ]
        // a step that goes on failing, here as the account has no end date, waits for the operator after two weeks, told once
        const failing = fixedTerm("TermFails", date)
        runDueJob([failing])
        const step = kind => ({userLifecycleOperationId: operationOf(failing), stepKind: kind})
        const STEP = "mantle.party.UserLifecycleOperationStep"
        ec.entity.find(STEP).condition(step("endDate")).disableAuthz().deleteAll()
        ec.entity.find(STEP).condition(step("revokeAccess")).updateAll({attemptCount: 12})
        out.failing = [1, 2, 3].map(run => {
            runDueJob([failing], date)
            const {statusId, attemptCount} = one(STEP, step("revokeAccess"))
            // open again for the next day's try, with the memberships still to end
            if (run === 1) {
                call("update#moqui.security.UserAccount", {userId: failing.userId, disabled: "N"})
                ec.entity.find(STEP).condition(step("endMemberships")).updateAll({statusId: "UlstScheduled"})
            }
            return statusId + " " + attemptCount
        })
        out.failingTold = toldOf(operationOf(failing)).filter(notice => notice.startsWith("Access to end")).length
        // refused: the term closes the account after all
        call("update#mantle.humanres.employment.EmploymentChange", {employmentChangeId: separation, statusId: "EchRefused"})
        out.refused = [runDueJob([asked], date).accountsClosed, openAccount(asked, "TermAsked")]
        return out
    },
    then(out) {
        out.ended.join("|") === "|true||true"
        out.set === 3
        out.late.join("|") === "Attention " + termSteps("Waiting(operator)") + "|1"
        out.closed === 0
        out.accounts.every(text => text === "enabled app ssh")
        out.held.join("|") === "Attention " + termSteps("Failed") + "|IDENTITY_PRIVILEGED|1|Access to end Ending Spec A"
        out.none === 0
        out.waits === "Scheduled " + termSteps("Scheduled")
        out.above.join() === "1,1"
        out.failing.join() === "UlstFailed 13,UlstWaiting 14,UlstWaiting 14"
        out.failingTold === 2
        out.refused.join("|") === "1|disabled  "
    }
})

// ===== a hire with no account, and the invitation to one =====
// a person hired by A with an account asked for by the user; the operator's request sends the invitation
function invited(key, {fromDate = since, by = state.operator, employment = null} = {}) {
    const who = employment || person(key, [])
    if (!employment) hireAt(who, state.orgA, fromDate)
    const open = rows("mantle.party.PartyRelationship", {fromPartyId: who.partyId, toPartyId: state.orgA, thruDate: null})[0]
    who.employmentId = open.partyRelationshipId
    const hireId = change(who.partyId, state.orgA, "EckHire", by.userId, {
        partyRelationshipId: who.employmentId,
        effectiveDate: fromDate,
        accessRequested: "Y",
        accessEmailAddress: key.toLowerCase() + ".eend@example.com"
    })
    who.provisionId = as(by.username, S + "request#Provisioning", {employmentChangeId: hireId, bundleGroupIdList: [prefix + "_STAFF"]}, true)
        .operationId
    who.token = linkOf({operationKey: "people-invite-" + who.provisionId})
    return who
}
// the link of an invitation the operator sent, shown to them as the instance sends no mail
function linkOf(conditions) {
    const invitation = one("mantle.party.UserInvitation", conditions)
    if (!invitation) return ""
    const shown = as(state.operator.username, S + "reveal#InvitationLink", {invitationId: invitation.userInvitationId}, true)
    return String(shown.acceptUrl || "").split("/i/")[1] || ""
}
// the link opened by its holder, who makes an account; the refusal, or "" with who.userId
function accept(who, username) {
    logout()
    ec.artifactExecution.enableAuthz()
    try {
        const out = ec.service.sync().name(S + "accept#Invitation")
            .parameters({
                token: who.token,
                username: "eend." + username,
                userFullName: username + " Provision",
                newPassword: "Lantern-quartz-41!",
                newPasswordVerify: "Lantern-quartz-41!"
            })
            .requireNewTransaction(true).call() || {}
        who.userId = out.userId || null
        who.refusal = out.reason || ""
        return out.reasonCode || (ec.message.hasError() ? ec.message.getErrorsString() : "")
    } finally {
        ec.message.clearErrors()
        ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
}
// an invitation the operator sends the person from Invitations, for the kind of work
function inviteAs(who, relationshipTypeEnumId, emailAddress) {
    as(state.operator.username, S + "invite#User", {
        emailAddress,
        partyId: who.partyId,
        organizationPartyId: state.orgA,
        relationshipTypeEnumId,
        bundleGroupIdList: [prefix + "_STAFF"]
    }, true)
    who.token = linkOf({partyId: who.partyId})
    return who
}
// the invitation sent again by the operator: true, or the refusal
function resend(who) {
    const {userInvitationId, lastUpdatedStamp} = one("mantle.party.UserInvitation", {partyId: who.partyId})
    const out = as(state.operator.username, S + "resend#Invitation", {
        invitationId: userInvitationId,
        expectedRevision: String(ec.user.timestampMillis(lastUpdatedStamp))
    }, true)
    return out.applied === true || code(out)
}
const inviteState = who => one("mantle.party.UserInvitation", {operationKey: "people-invite-" + who.provisionId})?.statusId
const inviteStep = who => one("mantle.party.UserLifecycleOperationStep", {userLifecycleOperationId: who.provisionId, stepKind: "invite"})
const employments = who =>
    rows("mantle.party.PartyRelationship", {fromPartyId: who.partyId, toPartyId: state.orgA, relationshipTypeEnumId: "PrtEmployee"}).length
const isOpen = who => one("moqui.security.UserAccount", {userId: who.userId}).disabled !== "Y"
const openGroups = (who, at) =>
    rows("moqui.security.UserGroupMember", {userId: who.userId})
        .filter(row => row.thruDate == null || ec.user.timestampMillis(row.thruDate) > at).length

feature("an invitation to an account goes with the employment: after its end none is sent or accepted, and one accepted before gives an account that closes on the date", {
    when() {
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const date = now + 5 * day
        const out = {}
        // the invitation still waits for an operator as the person leaves
        const waiting = invited("InvWaiting", {by: state.hr})
        leaves(waiting, state.orgA, now, "Y")
        const step = inviteStep(waiting)
        as(state.operator.username, S + "retry#LifecycleStep", {operationId: waiting.provisionId, stepSeqId: step.stepSeqId})
        out.waiting = [step.statusId, inviteStep(waiting).statusId, inviteStep(waiting).reason, inviteState(waiting) || ""]
        // sent, and the person leaves: it gives no account, and the daily job ends it
        const mailed = invited("InvMailed")
        const other = person("InvOther", [state.orgA])
        other.employmentId = employmentAt(other, state.orgA)
        inviteAs(other, "PrtAgent", "invother.eend@example.com")
        for (const who of [mailed, other]) leaves(who, state.orgA, ec.user.timestampMillis(ec.user.nowTimestamp), "Y")
        out.mailed = [accept(mailed, "invmailed"), accept(other, "invother"), mailed.refusal, inviteState(mailed)]
        out.accounts = rows("moqui.security.UserAccount", {partyId: mailed.partyId}).length + rows("moqui.security.UserAccount", {partyId: other.partyId}).length
        runDueJob([mailed, other])
        out.ended = [inviteState(mailed), one("mantle.party.UserInvitation", {partyId: other.partyId}).statusId, inviteStep(mailed).reasonCode]
        // hired again: a new invitation makes the account, and no other employment
        const back = {partyId: mailed.partyId}
        hireAt(back, state.orgA, now + 60000)
        invited("InvMailed", {employment: back, fromDate: now + 60000})
        out.back = [accept(back, "invback"), isOpen(back), employments(back)]
        // accepted as the separation is set for later, and before a fixed term's end
        const notice = invited("InvNotice")
        const separation = leaves(notice, state.orgA, date, "Y")
        out.notice = [accept(notice, "invnotice"), endOf(notice) === date, openGroups(notice, now), openGroups(notice, date)]
        const again = endAccess(separation)
        out.recorded = [again.retried, operationsOf(notice).length, operationsOf(notice)[0]]
        const term = invited("InvTerm")
        setTerm(term, date)
        out.term = [accept(term, "invterm"), operationsOf(term).join()]
        out.closed = runDueJob([notice, term], date).accountsClosed
        out.open = [isOpen(notice), isOpen(term), openGroups(notice, date + 1), openGroups(term, date + 3600000)]
        // an address that is not the hire's any more
        const moved = invited("InvMoved")
        ec.entity.find("mantle.party.contact.PartyContactMech").condition("partyId", moved.partyId).updateAll({thruDate: ec.user.nowTimestamp})
        out.moved = accept(moved, "invmoved")
        return out
    },
    then(out) {
        out.waiting[0] === "UlstWaiting" && out.waiting[1] === "UlstFailed" && out.waiting[3] === ""
        out.waiting[2] === "The person is not employed by Ending Spec A any more: nothing is given. Hire them again to give them access"
        out.mailed.join("|") ===
            "EMPLOYMENT_ENDED|EMPLOYMENT_ENDED|This invitation ended with your employment at Ending Spec A: ask them for a new invitation|UinvPending"
        out.accounts === 0
        out.ended.join() === "UinvRevoked,UinvRevoked,INVITATION_ENDED"
        out.back.join("|") === "|true|2"
        out.notice.join("|") === "|true|1|0"
        out.recorded.join("|") ===
            "true|1|Scheduled endRelationships:Done,endDate:Done,endMemberships:Done,revokeAccess:Scheduled,disableAccount:Scheduled"
        out.term.join("|") === "|Scheduled " + termSteps("Scheduled")
        out.closed === 2
        out.open.join() === "false,false,0,0"
        out.moved === "ADDRESS_CHANGED"
    }
})

feature("an end that is set follows the person into a merge, and a person who works elsewhere keeps the account", {
    when() {
        const date = ec.user.timestampMillis(ec.user.nowTimestamp) + 5 * day
        const merged = fixedTerm("TermMerged", date)
        const kept = person("TermMergedInto", [state.orgB])
        runDueJob([merged])
        call("mantle.party.DuplicateServices.merge#Parties", {toPartyId: kept.partyId, fromPartyId: merged.partyId})
        const moved = one("mantle.party.UserLifecycleOperation", {userId: merged.userId}).partyId === kept.partyId
        // a separation's too, whose access end was asked for before the merge or is after it
        const separated = [true, false].map((before, index) => {
            const who = leaver("SepMerged" + index, date, "Y")
            const into = person("SepMergedInto" + index, [state.orgB])
            if (before) endAccess(who.changeId)
            call("mantle.party.DuplicateServices.merge#Parties", {toPartyId: into.partyId, fromPartyId: who.partyId})
            if (!before) endAccess(who.changeId)
            return {userId: who.userId, partyId: into.partyId}
        })
        // merged into one who works nowhere else, and asked for then: the account's access ends
        const leaves = leaver("SepMergedAway", date, "Y")
        const alone = person("SepMergedAlone", [])
        call("mantle.party.DuplicateServices.merge#Parties", {toPartyId: alone.partyId, fromPartyId: leaves.partyId})
        endAccess(leaves.changeId)
        const closed = runDueJob([kept, ...separated], date).accountsClosed
        runDueJob([alone], date)
        return {
            moved,
            closed,
            open: isOpen(merged),
            separated: separated.map(who => isOpen(who) && endOf(who) == null && operationsOf(who).length === 1).join(),
            alone: isOpen(leaves)
        }
    },
    then(out) {
        out.moved === true
        out.closed === 0
        out.open === true
        out.separated === "true,true"
        out.alone === false
    }
})

feature("an employment ended in Admin before its term keeps the account open, told once to HR and the operators", {
    when() {
        const date = ec.user.timestampMillis(ec.user.nowTimestamp) + 5 * day
        const who = fixedTerm("TermInAdmin", date)
        runDueJob([who])
        call("update#mantle.party.PartyRelationship", {partyRelationshipId: who.employmentId, thruDate: date - 2 * day})
        for (const run of [1, 2]) runDueJob([who])
        return {
            closed: runDueJob([who], date).accountsClosed,
            open: isOpen(who),
            operation: operationsOf(who).join(),
            told: toldOf(operationOf(who)).filter(notice => notice.includes("without a separation")).length,
            toldHr: rows("moqui.security.user.NotificationMessageUser", {userId: state.hr.userId})
                .map(row => one("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId}))
                .filter(message => message?.topic === "PeopleTermEnding")
                .map(message => JSON.parse(message.messageJson))
                .filter(message => message.partyId === who.partyId && message.noticeText.includes("without a separation")).length
        }
    },
    then(out) {
        out.closed === 0
        out.open === true
        out.operation === "Withdrawn " + termSteps("Skipped")
        out.told === 1 && out.toldHr === 1
    }
})

feature("the end of an employment closes each open account of the person, told to HR once; a repeat of the request answers the first", {
    when() {
        const date = ec.user.timestampMillis(ec.user.nowTimestamp) + 5 * day
        // a second account, of a record of the person that is merged into theirs
        const withTwo = (who, key) => {
            const other = person(key, [], "eend." + key.toLowerCase())
            call("mantle.party.DuplicateServices.merge#Parties", {toPartyId: who.partyId, fromPartyId: other.partyId})
            return [who, {partyId: who.partyId, userId: other.userId}]
        }
        const separated = withTwo(leaver("TwoLeaver", date, "Y"), "TwoLeaverOther")
        const term = withTwo(fixedTerm("TwoTerm", date), "TwoTermOther")
        const first = endAccess(separated[0].changeId)
        const again = endAccess(separated[0].changeId)
        const out = {
            ends: separated.map(who => endOf(who) === date).join(),
            again: again.retried && again.operationId === first.operationId,
            noted:
                one("mantle.humanres.employment.EmploymentChange", {employmentChangeId: separated[0].changeId}).accessOperationId ===
                first.operationId
        }
        for (const run of [1, 2]) runDueJob([term[0]])
        out.operations = separated.concat(term).map(who => operationsOf(who).length).join()
        out.toldHr = rows("moqui.security.user.NotificationMessageUser", {userId: state.hr.userId})
            .map(row => one("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId}))
            .filter(message => message?.topic === "PeopleTermEnding" && JSON.parse(message.messageJson).partyId === term[0].partyId).length
        out.closed = runDueJob([separated[0], term[0]], date).accountsClosed
        out.open = separated.concat(term).map(isOpen).join()
        return out
    },
    then(out) {
        out.ends === "true,true"
        out.again === true
        out.noted === true
        out.operations === "1,1,1,1"
        out.toldHr === 1
        out.closed === 4
        out.open === "false,false,false,false"
    }
})

feature("an invitation from Invitations to a person who starts next week gives the account, and makes no other employment", {
    when() {
        const who = person("InvStarts", [])
        hireAt(who, state.orgA, ec.user.timestampMillis(ec.user.nowTimestamp) + 7 * day)
        inviteAs(who, "PrtEmployee", "invstarts.eend@example.com")
        return {answer: [accept(who, "invstarts"), isOpen(who), employments(who)]}
    },
    then(out) {
        out.answer.join("|") === "|true|1"
    }
})

feature("an invitation of a person employed there again after a term ended is resent, kept by the daily job, and accepted", {
    when() {
        const who = person("InvAgain", [state.orgA])
        const employmentId = employmentAt(who, state.orgA)
        inviteAs(who, "PrtEmployee", "invagain.eend@example.com")
        const end = ec.user.timestampMillis(ec.user.nowTimestamp)
        call("update#mantle.party.PartyRelationship", {partyRelationshipId: employmentId, thruDate: end})
        hireAt(who, state.orgA, end + 60000)
        const resent = resend(who)
        runDueJob([who])
        const invitation = one("mantle.party.UserInvitation", {partyId: who.partyId})
        who.token = linkOf({partyId: who.partyId})
        return {answer: [resent, invitation.statusId, accept(who, "invagain"), employments(who)]}
    },
    then(out) {
        out.answer.join("|") === "true|UinvPending||2"
    }
})

feature("an invitation of a contractor ends with that work, and not with an employment there that ended", {
    when() {
        const who = person("InvContractor", [state.orgA], null, "PrtAgent")
        inviteAs(who, "PrtAgent", "invcontractor.eend@example.com")
        const {partyRelationshipId} = one("mantle.party.PartyRelationship", {fromPartyId: who.partyId, toPartyId: state.orgA})
        call("update#mantle.party.PartyRelationship", {partyRelationshipId, thruDate: ec.user.nowTimestamp})
        const stays = person("InvStays", [state.orgA])
        const employmentId = employmentAt(stays, state.orgA)
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: stays.partyId,
            toPartyId: state.orgA,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
        inviteAs(stays, "PrtAgent", "invstays.eend@example.com")
        call("update#mantle.party.PartyRelationship", {partyRelationshipId: employmentId, thruDate: ec.user.nowTimestamp})
        const resent = resend(stays)
        stays.token = linkOf({partyId: stays.partyId})
        return {
            answer: [resend(who), accept(who, "invcontractor"), who.refusal],
            stays: [resent, accept(stays, "invstays"), isOpen(stays)].join("|")
        }
    },
    then(out) {
        out.answer.join("|") ===
            "WORK_ENDED|WORK_ENDED|This invitation ended with your work for Ending Spec A: ask them for a new invitation"
        out.stays === "true||true"
    }
})

feature("a merge of a person whose separation is still to come with one who has an account gives both accounts the end", {
    when() {
        const date = ec.user.timestampMillis(ec.user.nowTimestamp) + 5 * day
        const out = {}
        for (const kept of ["leaver", "other"]) {
            const who = leaver("MergeEnds" + kept, date, "Y")
            endAccess(who.changeId)
            const other = person("MergeOther" + kept, [], "eend.mergeother" + kept)
            const [to, from] = kept === "leaver" ? [who, other] : [other, who]
            call("mantle.party.DuplicateServices.merge#Parties", {toPartyId: to.partyId, fromPartyId: from.partyId})
            const ends = [who, other].map(each => endOf(each) === date).join()
            const {accountsClosed} = runDueJob([to], date)
            out[kept] = [ends, accountsClosed, isOpen(who), isOpen(other)].join()
        }
        return out
    },
    then(out) {
        out.leaver === "true,true,2,false,false"
        out.other === "true,true,2,false,false"
    }
})

feature("who is also in a household loses what the work gave them and keeps their account, and no step names the household", {
    when() {
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        const date = now + 5 * day
        const home = organization("HOME", "Ending Spec Household")
        call("create#mantle.party.PartyRole", {partyId: home, roleTypeId: "OrgHousehold"})
        call("create#moqui.security.UserGroup", {userGroupId: prefix + "_HOME", description: "Ending Spec Home"})
        const named = "mantle@household-account-groups"
        setConf(named, [ec.factory.getConfValue(named), prefix + "_HOME"].filter(Boolean).join())
        const joins = who => {
            call("create#mantle.party.PartyRelationship", {
                fromPartyId: who.partyId,
                toPartyId: home,
                relationshipTypeEnumId: "PrtMember",
                toRoleTypeId: "OrgInternal",
                fromDate: since
            })
            call("create#mantle.party.HouseholdMember", {
                organizationPartyId: home,
                partyId: who.partyId,
                memberKindEnumId: "HmkMember",
                fromDate: since
            })
            call("create#moqui.security.UserGroupMember", {
                userGroupId: prefix + "_HOME",
                userId: who.userId,
                fromDate: since,
                byHousehold: "Y"
            })
            return who
        }
        const groupsOf = (who, at = now) =>
            rows("moqui.security.UserGroupMember", {userId: who.userId})
                .filter(row => row.thruDate == null || ec.user.timestampMillis(row.thruDate) > at)
                .map(row => row.userGroupId)
                .filter(userGroupId => userGroupId.startsWith(prefix))
                .map(userGroupId => userGroupId.replace(prefix + "_", ""))
                .sort()
                .join()
        const stateOf = who => [isOpen(who), endOf(who) == null, groupsOf(who, date + day)].join()
        const out = {}
        // at once, and for a date; the mark keeps nothing in a group of the business
        const atOnce = joins(leaver("HomeNow", now, "Y"))
        call("create#moqui.security.UserGroupMember", {
            userGroupId: prefix + "_KEYS",
            userId: atOnce.userId,
            fromDate: since,
            byHousehold: "Y"
        })
        out.asked = as(state.operator.username, S + "request#AccessEnd", {employmentChangeId: atOnce.changeId}, true).error
        const later = joins(leaver("HomeLater", date, "Y"))
        endAccess(later.changeId)
        // into the household once the end was set: by a separation and by a fixed term
        const between = leaver("HomeBetween", date, "Y")
        endAccess(between.changeId)
        out.set = endOf(between) === date
        const term = fixedTerm("HomeTerm", date)
        runDueJob([term])
        for (const who of [between, term]) joins(who)
        const people = [atOnce, later, between, term]
        out.closed = runDueJob(people, date).accountsClosed
        out.now = operationsOf(atOnce).join()
        out.states = people.map(stateOf)
        out.keys = openAccount(atOnce, "HomeNow")
        // taken out of the organization by its operator: things of no organization stay with them, and the household's are not listed
        const removed = joins(person("HomeRemoved", [state.orgA], "eend.homeremoved"))
        member(prefix + "_STAFF", removed.userId)
        const removal = {userId: removed.userId, kind: "removeOrganization", organizationPartyId: state.orgA}
        const thing = (resourceId, organizationPartyId) => ({
            providerKey: "spec.things",
            action: "transfer",
            actionService: "mantle.work.CalendarServices.transfer#CalendarOwner",
            resourceParameter: "calendarId",
            resourceId,
            organizationPartyId
        })
        out.preview = as(state.operator.username, S + "preview#Lifecycle", removal).memberships.map(row => row.userGroupId).join()
        const participantSteps = [thing("THEIRS", null), thing("WORK", state.orgA), thing("HOME", home)]
        const started = as(state.operator.username, S + "start#Lifecycle", {...removal, reason: "Left", participantSteps}, true)
        out.removed = [started.reasonCode || started.error || "", stateOf(removed)].join("|")
        const stepsOf = userLifecycleOperationId => rows("mantle.party.UserLifecycleOperationStep", {userLifecycleOperationId})
        out.things = stepsOf(started.operationId)
            .filter(step => step.stepKind === "transfer")
            .map(step => step.resourceId + ":" + step.statusId)
            .sort()
            .join()
        out.named = people
            .concat(removed)
            .flatMap(who => rows("mantle.party.UserLifecycleOperation", {userId: who.userId}))
            .flatMap(row => stepsOf(row.userLifecycleOperationId))
            .filter(step => /household/i.test([step.reason, step.title, step.resourceName].join())).length
        return out
    },
    then(out) {
        out.asked === ""
        out.set === true
        out.closed === 0
        out.now === "Completed endRelationships:Done,revokeSessions:Done,endMemberships:Done,disableAccount:Skipped"
        out.states.join(" ") === "true,true,HOME true,true,HOME true,true,HOME true,true,HOME"
        out.keys === "enabled app ssh"
        out.preview === prefix + "_STAFF"
        out.removed === "|true,true,HOME"
        out.things === "THEIRS:UlstSkipped,WORK:UlstWaiting"
        out.named === 0
    }
})

feature("the invitation of a person hired again takes the place of the earlier hire's", {
    when() {
        const earlier = invited("InvTwice")
        const later = invited("InvTwice", {employment: {partyId: earlier.partyId}})
        return {
            states: [inviteState(earlier), inviteStep(earlier).reasonCode, inviteState(later)].join(),
            accepted: [accept(earlier, "invtwice"), accept(later, "invtwice")].join()
        }
    },
    then(out) {
        out.states === "UinvRevoked,INVITATION_REPLACED,UinvPending"
        out.accepted === "INVITATION_SPENT,"
    }
})
