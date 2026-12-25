// The posted-ledger tools need ACCOUNTING_POSTED_EDIT when a person or an app's service asks for one (PostingGuard.js
// requirePostedEdit; mr-marble's MR-Upgrade D12): un-post, re-post, force post, edit a posted transaction and move an entry are
// refused without it and nothing changes, through Mantle's REST resource too; with it the tool runs. A draft's delete is no
// tool, and a Mantle service that un-posts and deletes as part of its own work (an invoice adjustment's re-post) needs nothing
// more, with no user too (a job, a load); a tool asked directly with no user is refused. The posting rules of each tool are
// LedgerMaintenance's.
// Run: ./moq test mr-mantle --spec PostedLedgerEdit
const GROUP = "SPEC_PLE_HOLDERS",
    REST = "SPEC_PLE_REST",
    PLAIN = "SPEC_PLE_PLAIN",
    HOLDER = "SPEC_PLE_HOLDER"
const POSTED = "SPEC_PLE_POSTED",
    DRAFT = "SPEC_PLE_DRAFT",
    INVOICE = "SPEC_PLE_INV",
    ADJUST = "SPEC_PLE_ADJ"
const T = "mantle.ledger.transaction.AcctgTrans"
const year = String(new Date(Date.now()).getUTCFullYear())
// a new organization's books (LedgerMaintenance's way): its id, two accounts that take postings, a third, a posted transaction
const books = {}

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
    if (username) login(username)
    else logout()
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
// a POST to Mantle's REST API as the user, artifact authorization on as for a request: its status, errors and output
function restPost(username, path, parameters) {
    login(username)
    const wasDisabled = ec.artifactExecution.authzDisabled()
    ec.artifactExecution.enableAuthz()
    try {
        const out = ec.screen
            .makeTest()
            .rootScreen("component://webroot/screen/webroot.xml")
            .render("rest/s1/mantle/" + path, parameters, "post")
        return {status: out.status, errors: Array.from(out.errorMessages || []).join(" | "), output: String(out.output || "")}
    } finally {
        ec.message.clearErrors()
        if (wasDisabled) ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
}

spec({
    setupSpec() {
        login("john.doe")
        system(() => {
            const org = call("mantle.party.PartyServices.create#Organization", {
                organizationName: "Posted Ledger Org",
                roleTypeId: "Supplier"
            })
            books.org = org.partyId
            call("create#mantle.party.PartyRole", {partyId: books.org, roleTypeId: "OrgInternal"})
            call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
                sourcePartyId: "DefaultSettings",
                organizationPartyId: books.org,
                startYear: year
            })
            const accounts = Array.from(
                ec.entity
                    .find("mantle.ledger.account.GlAccountAndOrganization")
                    .condition("organizationPartyId", books.org)
                    .condition("glAccountClassEnumId", "in", ["CASH_EQUIVALENT", "GEN_ADMIN_EXPENSE", "OPERATING_EXPENSE"])
                    .orderBy("accountCode")
                    .list()
            ).filter(row => row.disallowPosting !== "Y")
            ;[books.debit, books.credit, books.other] = accounts.map(row => row.glAccountId)
            books.trans = call("mantle.ledger.LedgerServices.create#AcctgTrans", {
                acctgTransTypeEnumId: "AttCapitalization",
                organizationPartyId: books.org,
                amountUomId: "USD"
            }).acctgTransId
            call("mantle.ledger.LedgerServices.create#AcctgTransEntry", {
                acctgTransId: books.trans,
                glAccountId: books.debit,
                debitCreditFlag: "D",
                amount: 100
            })
            books.entry = call("mantle.ledger.LedgerServices.create#AcctgTransEntry", {
                acctgTransId: books.trans,
                glAccountId: books.credit,
                debitCreditFlag: "C",
                amount: 100
            }).acctgTransEntrySeqId
            call("mantle.ledger.LedgerServices.post#AcctgTrans", {acctgTransId: books.trans})
        })
        make("moqui.security.UserGroup", {userGroupId: GROUP, description: "Posted ledger edit (spec)"})
        make("moqui.security.UserGroupPermission", {userGroupId: GROUP, userPermissionId: "ACCOUNTING_POSTED_EDIT", fromDate: 0})
        // both users may reach Mantle's REST API, so a refusal there is the tool's own
        make("moqui.security.UserGroup", {userGroupId: REST, description: "Mantle REST API (spec)"})
        // and may post an invoice, which its re-post asks too
        make("moqui.security.UserGroupPermission", {userGroupId: REST, userPermissionId: "RECEIVABLE_EDIT", fromDate: 0})
        make("moqui.security.ArtifactAuthz", {
            artifactAuthzId: REST,
            userGroupId: REST,
            artifactGroupId: "MANTLE_API",
            authzTypeEnumId: "AUTHZT_ALLOW",
            authzActionEnumId: "AUTHZA_ALL"
        })
        for (const userId of [PLAIN, HOLDER]) {
            make("mantle.party.Party", {partyId: userId, partyTypeEnumId: "PtyPerson"})
            make("moqui.security.UserAccount", {
                userId,
                username: userId.toLowerCase(),
                partyId: userId,
                currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
                passwordHashType: "SHA"
            })
            make("moqui.security.UserGroupMember", {userGroupId: REST, userId, fromDate: 0})
        }
        make("moqui.security.UserGroupMember", {userGroupId: GROUP, userId: HOLDER, fromDate: 0})
        // both work for the books' organization: a person's change of a transaction is of an organization they work for
        for (const fromPartyId of [PLAIN, HOLDER])
            make("mantle.party.PartyRelationship", {
                fromPartyId,
                toPartyId: books.org,
                relationshipTypeEnumId: "PrtAgent",
                fromDate: 0
            })
        const now = ec.user.nowTimestamp
        const tx = {
            acctgTransTypeEnumId: "AttCapitalization",
            organizationPartyId: books.org,
            amountUomId: "USD",
            transactionDate: now
        }
        make(T, Object.assign({acctgTransId: POSTED, isPosted: "Y", postedDate: now, description: "As posted"}, tx))
        make(T, Object.assign({acctgTransId: DRAFT, isPosted: "N"}, tx))
        // a finalized invoice with a posted adjustment, which repost#InvoiceAdjustment un-posts, deletes and posts again
        make("mantle.account.invoice.Invoice", {
            invoiceId: INVOICE,
            invoiceTypeEnumId: "InvoiceSales",
            fromPartyId: books.org,
            toPartyId: PLAIN,
            statusId: "InvoiceFinalized",
            invoiceDate: now,
            currencyUomId: "USD"
        })
        make("mantle.account.invoice.InvoiceItem", {
            invoiceId: INVOICE,
            invoiceItemSeqId: "01",
            itemTypeEnumId: "ItemDiscount",
            isAdjustment: "Y",
            quantity: 1,
            amount: -5
        })
        make(
            T,
            Object.assign({acctgTransId: ADJUST, isPosted: "Y", postedDate: now, invoiceId: INVOICE}, tx, {
                acctgTransTypeEnumId: "AttInvoiceAdjust"
            })
        )
        for (const [glAccountId, debitCreditFlag] of [
            [books.debit, "D"],
            [books.credit, "C"]
        ])
            make("mantle.ledger.transaction.AcctgTransEntry", {
                acctgTransId: ADJUST,
                acctgTransEntrySeqId: debitCreditFlag === "D" ? "01" : "02",
                glAccountId,
                debitCreditFlag,
                amount: 5,
                invoiceItemSeqId: "01"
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
                acctgTransId: books.trans,
                acctgTransEntrySeqId: books.entry,
                glAccountId: books.other
            }),
            force: refusal(user, L + "post#AcctgTrans", {acctgTransId: DRAFT, forcePost: true}),
            invoice: refusal(user, "mantle.ledger.InvoiceAutoPostServices.repost#Invoice", {invoiceId: INVOICE}),
            invoices: refusal(user, "mantle.ledger.InvoiceAutoPostServices.repost#AllInvoices", {fromDate: ec.user.nowTimestamp}),
            payment: refusal(user, "mantle.ledger.PaymentAutoPostServices.repost#PaymentAndApplications", {paymentId: "SPEC_PLE"})
        }
        const unrefused = Object.entries(messages)
            .filter(([, message]) => !message.includes("PERMISSION_DENIED") || !message.includes("ACCOUNTING_POSTED_EDIT"))
            .map(([tool, message]) => tool + ": " + (message || "ran"))
        return {unrefused, posted: trans(POSTED), draft: trans(DRAFT)}
    },
    then({unrefused, posted, draft}) {
        unrefused.join("\n") == ""
        posted.description == "As posted"
        posted.isPosted == "Y"
        draft.isPosted == "N"
    }
})

feature("through Mantle's REST resource a move of a posted entry is refused without ACCOUNTING_POSTED_EDIT and made with it", {
    when() {
        const path = `gl/trans/${books.trans}/entry/${books.entry}/move`
        const plain = restPost(PLAIN.toLowerCase(), path, {glAccountId: books.other})
        const afterPlain = system(() => ec.entity.find(T).condition("organizationPartyId", books.org).count())
        const holder = restPost(HOLDER.toLowerCase(), path, {glAccountId: books.other})
        const afterHolder = system(() => ec.entity.find(T).condition("organizationPartyId", books.org).count())
        return {plain, refusal: plain.errors + plain.output, holder, afterPlain, afterHolder}
    },
    then({plain, refusal, holder, afterPlain, afterHolder}) {
        plain.status != 200
        refusal.includes("PERMISSION_DENIED")
        refusal.includes("ACCOUNTING_POSTED_EDIT")
        holder.status == 200
        holder.errors == ""
        afterHolder == afterPlain + 1
    }
})

feature("with ACCOUNTING_POSTED_EDIT the tool runs; a draft's delete and a Mantle re-post's own un-post need nothing more", {
    when() {
        const edited = refusal(HOLDER.toLowerCase(), "mantle.ledger.LedgerServices.update#AcctgTransPosted", {
            acctgTransId: POSTED,
            description: "Corrected"
        })
        const deleted = refusal(PLAIN.toLowerCase(), "mantle.ledger.LedgerServices.delete#AcctgTrans", {acctgTransId: DRAFT})
        // repost#InvoiceAdjustment un-posts and deletes the adjustment's posting itself, then posts it again
        const reposted = refusal(PLAIN.toLowerCase(), "mantle.ledger.InvoiceAutoPostServices.repost#InvoiceAdjustment", {
            invoiceId: INVOICE,
            invoiceItemSeqId: "01"
        })
        return {edited, deleted, reposted, posted: trans(POSTED), draft: trans(DRAFT), adjust: trans(ADJUST)}
    },
    then({edited, deleted, reposted, posted, draft, adjust}) {
        edited == ""
        posted.description == "Corrected"
        deleted == ""
        draft == null
        reposted == ""
        adjust == null
    }
})

feature("with no user (a job, a load) a Mantle re-post's own un-post passes, and a tool asked directly is refused", {
    when() {
        const reposted = refusal(null, "mantle.ledger.InvoiceAutoPostServices.repost#InvoiceAdjustment", {
            invoiceId: INVOICE,
            invoiceItemSeqId: "01"
        })
        const unpost = refusal(null, "mantle.ledger.LedgerServices.unpost#AcctgTrans", {acctgTransId: POSTED})
        return {reposted, unpost, posted: trans(POSTED)}
    },
    then({reposted, unpost, posted}) {
        reposted == ""
        unpost.includes("PERMISSION_DENIED") && unpost.includes("ACCOUNTING_POSTED_EDIT")
        posted.isPosted == "Y"
    }
})
