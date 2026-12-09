// The posted-ledger tools need ACCOUNTING_POSTED_EDIT when a person asks for one (PostingGuard.js requirePostedEdit; mr-marble's
// MR-Upgrade D12): un-post, re-post, force post, edit a posted transaction, move an entry and delete a transaction are refused
// without it and nothing changes; with it the tool runs; a Mantle service that deletes a transaction as part of its own work (the
// reversal of an unposted draft) needs nothing more. The posting rules of each tool are LedgerMaintenance's.
// Run: ./moq test mr-mantle --spec PostedLedgerEdit
const ORG = "SPEC_PLE_ORG",
    GROUP = "SPEC_PLE_HOLDERS",
    PLAIN = "SPEC_PLE_PLAIN",
    HOLDER = "SPEC_PLE_HOLDER"
const POSTED = "SPEC_PLE_POSTED",
    DRAFT = "SPEC_PLE_DRAFT",
    NESTED = "SPEC_PLE_NESTED"
const T = "mantle.ledger.transaction.AcctgTrans"

function system(run) {
    const wasDisabled = ec.artifactExecution.disableAuthz()
    try {
        return run()
    } finally {
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
    }
}
const make = (entity, values) => system(() => call("create#" + entity, values))
const trans = id => system(() => ec.entity.find(T).condition("acctgTransId", id).useCache(false).one())
// the message a call as the user is refused with, or "" when it runs; artifact authorization off, the rule is the service's own
function refusal(username, service, parameters) {
    login(username)
    ec.message.pushErrors()
    try {
        system(() => ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call())
        return ec.message.hasError() ? ec.message.getErrorsString() : ""
    } catch (error) {
        return String(error.message)
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
    }
}

spec({
    setupSpec() {
        login("john.doe")
        make("mantle.party.Party", {partyId: ORG, partyTypeEnumId: "PtyOrganization"})
        make("moqui.security.UserGroup", {userGroupId: GROUP, description: "Posted ledger edit (spec)"})
        make("moqui.security.UserGroupPermission", {userGroupId: GROUP, userPermissionId: "ACCOUNTING_POSTED_EDIT", fromDate: 0})
        for (const userId of [PLAIN, HOLDER]) {
            make("mantle.party.Party", {partyId: userId, partyTypeEnumId: "PtyPerson"})
            make("moqui.security.UserAccount", {
                userId,
                username: userId.toLowerCase(),
                partyId: userId,
                currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
                passwordHashType: "SHA"
            })
        }
        make("moqui.security.UserGroupMember", {userGroupId: GROUP, userId: HOLDER, fromDate: 0})
        const now = ec.user.nowTimestamp
        make(T, {
            acctgTransId: POSTED,
            acctgTransTypeEnumId: "AttCapitalization",
            organizationPartyId: ORG,
            amountUomId: "USD",
            transactionDate: now,
            isPosted: "Y",
            postedDate: now,
            description: "As posted"
        })
        for (const acctgTransId of [DRAFT, NESTED])
            make(T, {
                acctgTransId,
                acctgTransTypeEnumId: "AttCapitalization",
                organizationPartyId: ORG,
                amountUomId: "USD",
                transactionDate: now,
                isPosted: "N"
            })
    },
    cleanup() {
        login("john.doe")
    }
})

feature("without ACCOUNTING_POSTED_EDIT each posted-ledger tool is refused and nothing changes", {
    when() {
        const user = PLAIN.toLowerCase()
        const L = "mantle.ledger.LedgerServices."
        const messages = {
            edit: refusal(user, L + "update#AcctgTransPosted", {acctgTransId: POSTED, description: "Changed"}),
            unpost: refusal(user, L + "unpost#AcctgTrans", {acctgTransId: POSTED}),
            move: refusal(user, L + "move#AcctgTransEntry", {
                acctgTransId: POSTED,
                acctgTransEntrySeqId: "01",
                glAccountId: "SPEC_PLE"
            }),
            remove: refusal(user, L + "delete#AcctgTrans", {acctgTransId: DRAFT}),
            force: refusal(user, L + "post#AcctgTrans", {acctgTransId: DRAFT, forcePost: true}),
            invoice: refusal(user, "mantle.ledger.InvoiceAutoPostServices.repost#Invoice", {invoiceId: "SPEC_PLE"}),
            invoices: refusal(user, "mantle.ledger.InvoiceAutoPostServices.repost#AllInvoices", {fromDate: ec.user.nowTimestamp}),
            payment: refusal(user, "mantle.ledger.PaymentAutoPostServices.repost#PaymentAndApplications", {paymentId: "SPEC_PLE"})
        }
        const unrefused = Object.entries(messages)
            .filter(([, message]) => !message.includes("ACCOUNTING_POSTED_EDIT"))
            .map(([tool, message]) => tool + ": " + (message || "ran"))
        return {unrefused, posted: trans(POSTED), draft: trans(DRAFT)}
    },
    then({unrefused, posted, draft}) {
        unrefused.join("\n") == ""
        posted.description == "As posted"
        posted.isPosted == "Y"
        draft != null
        draft.isPosted == "N"
    }
})

feature("with ACCOUNTING_POSTED_EDIT the tool runs; Mantle's own delete of an unposted draft needs nothing more", {
    when() {
        const edited = refusal(HOLDER.toLowerCase(), "mantle.ledger.LedgerServices.update#AcctgTransPosted", {
            acctgTransId: POSTED,
            description: "Corrected"
        })
        // post#ReverseAcctgTrans deletes an unposted transaction itself (deleteIfNotPosted): the delete is its own
        const reversed = refusal(PLAIN.toLowerCase(), "mantle.ledger.LedgerServices.post#ReverseAcctgTrans", {
            acctgTransId: NESTED,
            deleteIfNotPosted: true
        })
        return {edited, reversed, posted: trans(POSTED), nested: trans(NESTED)}
    },
    then({edited, reversed, posted, nested}) {
        edited == ""
        posted.description == "Corrected"
        reversed == ""
        nested == null
    }
})
