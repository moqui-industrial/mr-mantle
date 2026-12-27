// The ledger writes of mr-marble's MR Upgrade, round 2 (plan/MR-Upgrade.md §11 Ledger): a person's post#AcctgTrans needs
// GL posting in the transaction's organization (a clerk and another organization's poster refused); a financial account is
// made and changed (its fields, its status) by payment edit in its organization at its revision; a bank line's
// no-reconcile and unreconcile need bank reconciliation there; a journal batch takes a journal type; and a fiscal year is
// closed in one action, its months first and the year last, stopping at the first refusal with the months before it
// closed. Spec-local organizations and users (AccountingSettlementFixtures).
// Run: ./moq test mr-mantle --spec LedgerWriteGuards
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const L = "mantle.ledger.LedgerServices."
let f, other, poster, clerk, otherPoster, banker, otherBanker
function draft(org, timestamp, description = "Guarded draft") {
    const made = settle().call(L + "create#AcctgTrans", {
        acctgTransTypeEnumId: "AttInternal",
        organizationPartyId: org,
        transactionDate: timestamp,
        description
    })
    for (const [glAccountId, debitCreditFlag] of [
        ["111100000", "D"],
        ["412000000", "C"]
    ])
        settle().call(L + "create#AcctgTransEntry", {acctgTransId: made.acctgTransId, glAccountId, debitCreditFlag, amount: "12"})
    return made.acctgTransId
}
const row = (entity, conditions) => settle().lib.one(entity, conditions)
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settle().fixtures("SPEC_LWG")
        other = settle().fixtures("SPEC_LWG_B")
        poster = settle().user(f, "GL", ["ACCOUNTING_VIEW", "ACCOUNTING_GL_POST", "PAYMENT_VIEW", "PAYMENT_EDIT", "FISCAL_CLOSE"])
        clerk = settle().user(f, "CLERK", ["ACCOUNTING_VIEW", "PAYMENT_VIEW"])
        otherPoster = settle().user(other, "GL", ["ACCOUNTING_VIEW", "ACCOUNTING_GL_POST", "PAYMENT_VIEW", "PAYMENT_EDIT"])
        banker = settle().user(f, "BANK", ["ACCOUNTING_VIEW", "BANK_RECONCILE"])
        otherBanker = settle().user(other, "BANK", ["ACCOUNTING_VIEW", "BANK_RECONCILE", "FISCAL_CLOSE"])
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a person's post of a transaction needs GL posting in its organization; a batch takes a journal type", {
    when() {
        const acctgTransId = draft(f.org, f.timestamp)
        const post = {acctgTransId}
        login(clerk)
        const clerkRefused = settle().rejected(L + "post#AcctgTrans", post)
        login(otherPoster)
        const otherRefused = settle().rejected(L + "post#AcctgTrans", post)
        login(poster)
        settle().call(L + "post#AcctgTrans", post)
        const J = "mantle.ledger.JournalServices.store#Batch"
        const badType = settle().rejected(J, {
            organizationPartyId: f.org,
            glJournalName: "Spec",
            glJournalTypeEnumId: "ItemProduct"
        })
        const batch = settle().call(J, {
            organizationPartyId: f.org,
            glJournalName: "Spec batch",
            glJournalTypeEnumId: "GLJRNL_MANUAL"
        })
        // the batch is posted with its last entry
        login("john.doe")
        const entryId = draft(f.org, f.timestamp, "Batch entry")
        settle().call("update#mantle.ledger.transaction.AcctgTrans", {acctgTransId: entryId, glJournalId: batch.glJournalId})
        login(poster)
        const B = "mantle.ledger.JournalServices."
        const {previewId} = settle().call(B + "validate#Batch", {organizationPartyId: f.org, glJournalId: batch.glJournalId})
        const batchPosted = settle().call(B + "post#Batch", {
            organizationPartyId: f.org,
            glJournalId: batch.glJournalId,
            previewId,
            operationKey: "spec-lwg-batch",
            changeReason: "Spec batch"
        })
        login("john.doe")
        return {
            clerkRefused,
            otherRefused,
            posted: row("mantle.ledger.transaction.AcctgTrans", post).isPosted,
            badType,
            batchPosted,
            journal: row("mantle.ledger.transaction.GlJournal", {glJournalId: batch.glJournalId})
        }
    },
    then({clerkRefused, otherRefused, posted, badType, batchPosted, journal}) {
        clerkRefused.includes("PERMISSION_DENIED") || clerkRefused.includes("RECORD_UNAVAILABLE")
        otherRefused.includes("ORGANIZATION_DENIED") || otherRefused.includes("RECORD_UNAVAILABLE")
        posted == "Y"
        badType.includes("JOURNAL_TYPE_INVALID")
        journal.glJournalTypeEnumId == "GLJRNL_MANUAL" && journal.organizationPartyId == f.org
        batchPosted.complete && journal.isPosted == "Y"
    }
})

feature("a draft transaction and its entries are entered, changed and deleted by a user of its organization", {
    when() {
        const T = "mantle.ledger.transaction.AcctgTrans"
        login(poster)
        const acctgTransId = draft(f.org, f.timestamp)
        const entries = settle().lib.rows(T + "Entry", {acctgTransId})
        settle().call(L + "update#AcctgTrans", {acctgTransId, description: "Changed draft"})
        const {acctgTransEntrySeqId} = entries[0]
        settle().call(L + "update#AcctgTransEntry", {acctgTransId, acctgTransEntrySeqId, amount: "15"})
        const changed = row(T + "Entry", {acctgTransId, acctgTransEntrySeqId}).amount
        settle().call(L + "delete#AcctgTransEntry", {acctgTransId, acctgTransEntrySeqId})
        const left = settle().lib.rows(T + "Entry", {acctgTransId}).length
        const {description} = row(T, {acctgTransId})
        settle().call(L + "delete#AcctgTrans", {acctgTransId})
        login("john.doe")
        return {entries, changed, left, description, deleted: row(T, {acctgTransId})}
    },
    then({entries, changed, left, description, deleted}) {
        entries.length == 2 && left == 1
        toDecimal(changed).toNumber() == 15
        description == "Changed draft"
        deleted == null
    }
})

feature("a financial account is made and changed by payment edit in its organization, at its revision", {
    when() {
        const F = "mantle.account.FinancialAccountServices."
        const account = {
            organizationPartyId: f.org,
            ownerPartyId: f.customer,
            finAccountTypeId: "GiftCertificate",
            finAccountName: "Spec card"
        }
        login(clerk)
        const clerkCreate = settle().rejected(F + "create#FinancialAccount", account)
        const clerkGetOrCreate = settle().rejected(F + "getOrCreate#FinancialAccount", {
            organizationPartyId: f.org,
            ownerPartyId: f.customer,
            finAccountTypeId: "GiftCertificate"
        })
        login(poster)
        const {finAccountId} = settle().call(F + "create#FinancialAccount", account)
        const stamp = () => row("mantle.account.financial.FinancialAccount", {finAccountId}).lastUpdatedStamp
        const stale = settle().rejected(F + "update#FinancialAccount", {
            finAccountId,
            finAccountName: "Stale",
            lastUpdatedStamp: Number(stamp()) - 1000
        })
        login(otherPoster)
        const otherOrg = settle().rejected(F + "update#FinancialAccount", {
            finAccountId,
            statusId: "FaManFrozen",
            lastUpdatedStamp: stamp()
        })
        login(poster)
        settle().call(F + "update#FinancialAccount", {finAccountId, statusId: "FaManFrozen", lastUpdatedStamp: stamp()})
        login("john.doe")
        return {
            clerkCreate,
            clerkGetOrCreate,
            stale,
            otherOrg,
            after: row("mantle.account.financial.FinancialAccount", {finAccountId})
        }
    },
    then({clerkCreate, clerkGetOrCreate, stale, otherOrg, after}) {
        clerkCreate.includes("PERMISSION_DENIED") && clerkGetOrCreate.includes("PERMISSION_DENIED")
        stale.includes("STALE_REVISION")
        otherOrg.includes("ORGANIZATION_DENIED") || otherOrg.includes("FINANCIAL_ACCOUNT_UNAVAILABLE")
        after.statusId == "FaManFrozen" && after.finAccountName == "Spec card"
    }
})

feature("a bank line is set not to reconcile and back by bank reconciliation in its organization", {
    when() {
        const R = "mantle.account.ReconciliationServices."
        const paymentMethodId = "SPEC_LWG_BANK"
        settle().call("create#mantle.account.method.PaymentMethod", {
            paymentMethodId,
            ownerPartyId: f.org,
            paymentMethodTypeEnumId: "PmtBankAccount",
            currencyUomId: "USD",
            fromDate: 0,
            description: "Guarded bank",
            glAccountId: "111100000"
        })
        settle().call(R + "create#PaymentMethodTrans", {
            paymentMethodId,
            fitId: "LWG-1",
            postedDate: f.timestamp,
            transAmount: "-5",
            transType: "PMTT_SRVCHG"
        })
        const line = {paymentMethodId, fitId: "LWG-1"}
        login(poster)
        const refused = settle().rejected(R + "noReconcile#PaymentMethodTrans", Object.assign({noReconcileReason: "Fee"}, line))
        const unrefused = settle().rejected(R + "unreconcile#PaymentMethodTrans", line)
        login(otherBanker)
        const otherOrg = settle().rejected(R + "noReconcile#PaymentMethodTrans", Object.assign({noReconcileReason: "Fee"}, line))
        login(banker)
        settle().call(R + "noReconcile#PaymentMethodTrans", Object.assign({noReconcileReason: "Fee"}, line))
        const marked = row("mantle.account.method.PaymentMethodTrans", line).noReconcile
        settle().call(R + "unreconcile#PaymentMethodTrans", line)
        login("john.doe")
        return {refused, unrefused, otherOrg, marked, after: row("mantle.account.method.PaymentMethodTrans", line).noReconcile}
    },
    then({refused, unrefused, otherOrg, marked, after}) {
        refused.includes("PERMISSION_DENIED")
        otherOrg.includes("ORGANIZATION") || otherOrg.includes("UNAVAILABLE") || otherOrg.includes("DENIED")
        unrefused.includes("PERMISSION_DENIED")
        marked == "Y" && after == "N"
    }
})

feature("a fiscal year closes in one action, months first and the year last, stopping at the first refusal", {
    when() {
        const T = "mantle.party.TimeServices.create#TimePeriod"
        const year = settle().call(T, {
            partyId: f.org,
            timePeriodTypeId: "FiscalYear",
            fromDate: "2022-01-01",
            thruDate: "2022-12-31"
        }).timePeriodId
        const january = settle().call(T, {
            partyId: f.org,
            timePeriodTypeId: "FiscalMonth",
            fromDate: "2022-01-01",
            thruDate: "2022-01-31",
            parentPeriodId: year
        }).timePeriodId
        const rest = settle().call(T, {
            partyId: f.org,
            timePeriodTypeId: "FiscalMonth",
            fromDate: "2022-02-01",
            thruDate: "2022-12-31",
            parentPeriodId: year
        }).timePeriodId
        const open = draft(f.org, ec.l10n.parseTimestamp("2022-03-15 12:00:00", "yyyy-MM-dd HH:mm:ss"), "Unposted in the year")
        const C = "mantle.ledger.CloseServices.close#Year"
        const p = {organizationPartyId: f.org, timePeriodId: year, changeReason: "Year end", operationKey: "spec-lwg-year"}
        login(otherBanker)
        const otherOrg = settle().rejected(C, p)
        login(clerk)
        const clerkRefused = settle().rejected(C, p)
        login(poster)
        const noReason = settle().rejected(C, Object.assign({}, p, {changeReason: " "}))
        const monthRefused = settle().rejected(C, Object.assign({}, p, {timePeriodId: january}))
        const first = settle().call(C, p)
        login("john.doe")
        settle().call(L + "delete#AcctgTrans", {acctgTransId: open})
        login(poster)
        const second = settle().call(C, p)
        login("john.doe")
        const closed = id => row("mantle.party.time.TimePeriod", {timePeriodId: id}).isClosed
        return {
            otherOrg,
            clerkRefused,
            noReason,
            monthRefused,
            first,
            second,
            year,
            january,
            rest,
            closed: [january, rest, year].map(closed)
        }
    },
    then({otherOrg, clerkRefused, noReason, monthRefused, first, second, year, january, rest, closed}) {
        otherOrg.includes("ORGANIZATION_DENIED") || otherOrg.includes("UNAVAILABLE")
        clerkRefused.includes("PERMISSION_DENIED")
        noReason.includes("CHANGE_REASON_REQUIRED")
        monthRefused.includes("YEAR_REQUIRED")
        first.results.length == 2 && first.results[0].timePeriodId == january && first.results[0].closed
        first.results[1].timePeriodId == rest && !first.results[1].closed && first.results[1].message.includes("CLOSE_BLOCKED")
        first.complete == false && first.closedCount == 1 && first.refusedTimePeriodId == rest
        second.results.map(r => r.timePeriodId).join(",") == [rest, year].join(",") && second.complete
        closed.join(",") == "Y,Y,Y"
    }
})

// a person's closing entries of a period need GL posting and period close (FISCAL_CLOSE) in the organization whose books close:
// the period's, or one given that rolls up to it; Mantle's period close beneath and a call with no user (a job) are the
// system's (plans/archive/Big-Reviews1.md 1.4)
feature(
    "a person's closing entries of a period need GL posting and period close in its organization; a call with no user passes",
    {
        when() {
            const timePeriodId = settle().call("mantle.party.TimeServices.create#TimePeriod", {
                partyId: f.org,
                timePeriodTypeId: "FiscalMonth",
                fromDate: "2021-01-01",
                thruDate: "2021-01-31"
            }).timePeriodId
            // a child organization rolling up to f.org, with a poster who has both permissions there only; made here, after the
            // year close above, which would close a rollup child too
            const child = "SPEC_LWG_CHILD"
            settle().call("create#mantle.party.Party", {partyId: child, partyTypeEnumId: "PtyOrganization"})
            settle().call("create#mantle.party.Organization", {partyId: child, organizationName: "LWG child"})
            settle().call("create#mantle.party.PartyRole", {partyId: child, roleTypeId: "OrgInternal"})
            settle().call("create#mantle.party.PartyRelationship", {
                fromPartyId: child,
                fromRoleTypeId: "OrgInternal",
                toPartyId: f.org,
                toRoleTypeId: "OrgInternal",
                relationshipTypeEnumId: "PrtOrgRollup",
                fromDate: 0
            })
            const childPoster = settle().user({org: child}, "GL", ["ACCOUNTING_VIEW", "ACCOUNTING_GL_POST", "FISCAL_CLOSE"])
            const glOnly = settle().user(f, "GLONLY", ["ACCOUNTING_VIEW", "ACCOUNTING_GL_POST"])
            const C = L + "create#PeriodCloseAcctgTrans"
            const p = {timePeriodId}
            login(clerk)
            const clerkRefused = settle().rejected(C, p)
            const reviewedRefused = settle().rejected(C, {timePeriodId, reviewed: true, postTransactions: false})
            login(glOnly)
            const glOnlyRefused = settle().rejected(C, p)
            login(otherPoster)
            const otherRefused = settle().rejected(C, p)
            login(childPoster)
            const childRefused = settle().rejected(C, p)
            // the child's own books closed on its parent's period, the child named (its net income account given, so the check
            // is what this asks: the period has no balances to close)
            const childGiven = settle().rejected(C, {
                timePeriodId,
                organizationPartyId: child,
                netIncomeGlAccountId: "SPEC_LWG_NI"
            })
            login(poster)
            const posterPassed = settle().rejected(C, p)
            ec.user.logoutUser()
            const noUser = settle().rejected(C, p)
            login("john.doe")
            return {clerkRefused, reviewedRefused, glOnlyRefused, otherRefused, childRefused, childGiven, posterPassed, noUser}
        },
        then({clerkRefused, reviewedRefused, glOnlyRefused, otherRefused, childRefused, childGiven, posterPassed, noUser}) {
            childRefused.includes("ORGANIZATION_DENIED")
            childGiven == ""
            glOnlyRefused.includes("PERMISSION_DENIED")
            clerkRefused.includes("PERMISSION_DENIED")
            reviewedRefused.includes("PERMISSION_DENIED")
            otherRefused.includes("ORGANIZATION_DENIED") || otherRefused.includes("RECORD_UNAVAILABLE")
            posterPassed == ""
            noUser == ""
        }
    }
)
