const helper = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const native = (name, p) => helper().call("mantle.account.InvoiceServices." + name, p)
// a book's row with its approval and contributors on the one approval model (AakInvoice)
const withApproval = row =>
    ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceApprovals.js").bookWithApproval(row)
let f, invoiceId, finalized, creditId, originalRevision
spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = helper().fixtures("NATIVE_AR")
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    },
    cleanupSpec() {
        login("john.doe")
        helper().cleanupLocks(f.org)
    }
})
feature("an edit-only finance user creates and finalizes without opening Accounting reads", {
    when() {
        login(f.users.edit)
        const invoice = helper().draft(f)
        invoiceId = invoice.invoiceId
        originalRevision = invoice.lastUpdatedStamp
        const readDenied = helper().rejected("mantle.account.InvoiceServices.get#InvoiceFinanceDetail", {invoiceId})
        finalized = native("change#InvoiceState", {
            invoiceId,
            action: "finalize",
            lastUpdatedStamp: invoice.lastUpdatedStamp,
            operationKey: "native-ar-finalize"
        })
        return {readDenied, finalized}
    },
    then({readDenied, finalized}) {
        readDenied.includes("PERMISSION_DENIED")
        finalized.statusId == "InvoiceFinalized"
        finalized.reasonCode == "OK"
    }
})
feature("finalization replay returns the original result and rejects changed key reuse", {
    when() {
        login(f.users.edit)
        const op = helper().lib.one("mantle.ledger.transaction.PostingOperation", {operationKey: "native-ar-finalize"})
        const original = JSON.parse(op.resultJson)
        const replay = native("change#InvoiceState", {
            invoiceId,
            action: "finalize",
            lastUpdatedStamp: originalRevision,
            operationKey: "native-ar-finalize"
        })
        return {replay}
    },
    then({replay}) {
        replay.alreadyApplied == true
    }
})
feature("invoice detail omits ledger authority fields for AR while reporting readers retain ledger evidence", {
    when() {
        login(f.users.ar)
        const ar = native("get#InvoiceFinanceDetail", {invoiceId})
        login(f.users.read)
        const read = native("get#InvoiceFinanceDetail", {invoiceId})
        return {ar, read}
    },
    then({ar, read}) {
        ar.ledgerRows.length == 0
        ar.lines.every(row => row.overrideGlAccountId == null)
        ar.paymentRows.every(row => row.overrideGlAccountId == null)
        ar.capabilities.canCancel == false
        ar.capabilities.canResume == false
        read.ledgerRows.length > 0
    }
})
// lookup#ById (a shell's id search, record cards) finds an invoice only for a reader of it, as its screens do: an edit
// permission alone opens nothing, so none of the invoice's values reach the edit-only user (mr-marble SHL-UI-001)
feature("lookup by id finds the invoice for a receivables reader and nothing for an edit-only user", {
    when() {
        login(f.users.ar)
        const reader = helper().call("mantle.GeneralServices.lookup#ById", {lookupId: invoiceId})
        login(f.users.edit)
        const editOnly = helper().call("mantle.GeneralServices.lookup#ById", {lookupId: invoiceId})
        return {reader, editOnly}
    },
    then({reader, editOnly}) {
        reader.invoiceId == invoiceId && reader.invoice?.invoiceId == invoiceId
        editOnly.invoiceId == null && editOnly.invoice == null
    }
})
feature("active organization selection narrows an otherwise authorized child for AR and finance administrators", {
    when() {
        const child = helper().fixtures("NATIVE_AR_CHILD")
        helper().call("create#mantle.party.PartyRelationship", {
            fromPartyId: child.org,
            toPartyId: f.org,
            relationshipTypeEnumId: "PrtOrgRollup",
            fromDate: 0
        })
        const document = helper().draft(child, "3")
        const outcomes = []
        for (const user of [f.users.ar, f.users.financeadmin]) {
            login(user)
            const savedPreference = ec.user.getPreference("ACTIVE_ORGANIZATION")
            try {
                ec.user.setPreference("ACTIVE_ORGANIZATION", null)
                const allowed = native("get#InvoiceFinanceDetail", {
                    invoiceId: document.invoiceId,
                    organizationPartyId: child.org
                })
                ec.user.setPreference("ACTIVE_ORGANIZATION", f.org)
                const denied = [
                    ["get#InvoiceFinanceDetail", {invoiceId: document.invoiceId, organizationPartyId: child.org}],
                    ["find#Receivables", {organizationPartyId: child.org}],
                    ["get#ReceivableSummary", {organizationPartyId: child.org}]
                ].map(([name, parameters]) => helper().rejected("mantle.account.InvoiceServices." + name, parameters))
                const parent = native("find#Receivables", {organizationPartyId: f.org})
                outcomes.push({allowed: allowed.invoice.invoiceId, denied, parent: parent.recordsCount})
            } finally {
                ec.user.setPreference("ACTIVE_ORGANIZATION", savedPreference)
            }
        }
        return {outcomes, id: document.invoiceId}
    },
    then({outcomes, id}) {
        outcomes.length == 2
        outcomes.every(
            row => row.allowed == id && row.denied.every(message => message.includes("ORGANIZATION_DENIED")) && row.parent > 0
        )
    }
})
feature("another currency with no rate is refused at finalize; every invoice gets its book day", {
    when() {
        // XTS, the ISO code reserved for testing: a currency no other spec gives a rate
        if (!helper().lib.one("moqui.basic.Uom", {uomId: "XTS"}))
            helper().call("create#moqui.basic.Uom", {
                uomId: "XTS",
                uomTypeEnumId: "UT_CURRENCY_MEASURE",
                description: "Testing currency",
                abbreviation: "XTS"
            })
        const foreign = helper().draft(f, "25", "XTS")
        const adopted = helper().rejected("mantle.account.InvoiceServices.change#InvoiceState", {
            invoiceId: foreign.invoiceId,
            action: "finalize",
            lastUpdatedStamp: foreign.lastUpdatedStamp
        })
        const legacyFixture = helper().fixtures("NATIVE_LEGACY_AR")
        helper().call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: legacyFixture.org, settings: {postingGuardEnabled: "N"}, changeReason: "Spec switch"})
        // without the guard a document with no rate cannot finalize either (its posting must complete), so this one is
        // in the base currency
        const legacyInvoice = helper().draft(legacyFixture, "25", "USD")
        const legacyPrimitive = helper().call("mantle.account.InvoiceServices.create#Invoice", {
            fromPartyId: legacyFixture.org,
            toPartyId: legacyFixture.customer,
            currencyUomId: "USD"
        })
        const primitive = withApproval(helper().lib.one("mantle.account.invoice.InvoiceAndOrganization", {invoiceId: legacyPrimitive.invoiceId}))
        const legacy = native("change#InvoiceState", {
            invoiceId: legacyInvoice.invoiceId,
            action: "finalize",
            lastUpdatedStamp: legacyInvoice.lastUpdatedStamp
        })
        return {adopted, legacy, explicit: withApproval(legacyInvoice), primitive}
    },
    then({adopted, legacy, explicit, primitive}) {
        adopted.includes("RATE_MISSING")
        legacy.statusId == "InvoiceFinalized"
        !!explicit.accountingDate
        !!explicit.draftedByUserId
        helper().lib.policy.calendarDateText(primitive.accountingDate) == ec.l10n.format(primitive.invoiceDate, "yyyy-MM-dd")
        primitive.draftedByUserId == ec.user.userId
    }
})
feature("an approval-only user approves another drafter while AR cannot approve", {
    when() {
        login(f.users.ar)
        const record = helper().draft(f, "40")
        const parameters = {invoiceId: record.invoiceId, action: "approve", lastUpdatedStamp: record.lastUpdatedStamp}
        const denied = helper().rejected("mantle.account.InvoiceServices.change#InvoiceState", parameters)
        const arCapabilities = native("get#InvoiceFinanceDetail", {invoiceId: record.invoiceId}).capabilities
        login(f.users.approve)
        const approverCapabilities = native("get#InvoiceFinanceDetail", {invoiceId: record.invoiceId}).capabilities
        const approved = native("change#InvoiceState", parameters)
        return {denied, arCapabilities, approverCapabilities, approved}
    },
    then({denied, arCapabilities, approverCapabilities, approved}) {
        denied.includes("PERMISSION_DENIED")
        arCapabilities.canApprove == false
        arCapabilities.approveRefusal == "A finance approver must approve this invoice"
        approverCapabilities.canApprove == true
        approverCapabilities.approveRefusal == null
        approved.statusId == "InvoiceFinalized"
    }
})
feature("stale header edits and posted resumes are refused without changing history", {
    when() {
        const record = helper().draft(f, "12")
        const stale = helper().rejected("mantle.account.InvoiceServices.store#InvoiceDraft", {
            invoiceId: record.invoiceId,
            lastUpdatedStamp: 0,
            description: "Stale"
        })
        const resume = helper().rejected("mantle.account.InvoiceServices.change#InvoiceState", {
            invoiceId,
            action: "resume",
            changeReason: "Attempt old rewrite",
            lastUpdatedStamp: helper().lib.one(helper().lib.invoiceEntity, {invoiceId}).lastUpdatedStamp
        })
        return {stale, resume}
    },
    then({stale, resume}) {
        stale.includes("STALE_REVISION")
        resume.includes("INVOICE_POSTED")
    }
})
feature("legacy invoice date edits recompute the chosen book day and ignore caller authority fields", {
    when() {
        login(f.users.ar)
        const invoice = helper().draft(f, "9")
        helper().call("mantle.account.InvoiceServices.update#Invoice", {
            invoiceId: invoice.invoiceId,
            invoiceDate: new Date(Date.UTC(2026, 9, 29, 4, 30)),
            accountingDate: "2020-01-01",
            draftedByUserId: "john.doe",
            approvedByUserId: "john.doe",
            approvedSourceVersion: "forged"
        })
        const detail = native("get#InvoiceFinanceDetail", {invoiceId: invoice.invoiceId})
        return {detail}
    },
    then({detail}) {
        detail.invoice.invoiceDateValue == "2026-10-28"
        detail.invoice.draftedByUserId == f.users.ar
        detail.invoice.approvedByUserId == null
    }
})
feature("an AR-only user creates a linked credit with original revenue accounts, refused its finalization; an approver issues it, under a tolerance the AR user does", {
    when() {
        const originalTransactions = helper()
            .lib.rows("mantle.ledger.transaction.AcctgTrans", {
                invoiceId,
                organizationPartyId: f.org,
                isPosted: "Y"
            })
            .filter(row => !row.paymentApplicationId && !row.reverseOfAcctgTransId && !row.reversedByAcctgTransId)
        const originalEntries = originalTransactions.flatMap(row =>
            helper().lib.rows("mantle.ledger.transaction.AcctgTransEntry", {
                acctgTransId: row.acctgTransId,
                debitCreditFlag: "C"
            })
        )
        const expected = {}
        const sourceTotal = originalEntries.reduce((sum, row) => sum.add(row.amount || 0), toDecimal(0))
        for (const row of originalEntries)
            expected[row.glAccountId] = (expected[row.glAccountId] || toDecimal(0)).add(row.amount || 0)
        const mappingKey = {organizationPartyId: f.org, itemTypeEnumId: "ItemTimeEntry", direction: "O"}
        const previousMapping = helper().lib.one("mantle.ledger.config.ItemTypeGlAccount", mappingKey)
        const changedAccount = helper()
            .lib.rows("mantle.ledger.account.GlAccountAndOrganization", {organizationPartyId: f.org})
            .find(row => row.disallowPosting !== "Y" && !expected[row.glAccountId]).glAccountId
        // the organization's one row of the combination (an id of its own, K2), changed in place or added
        const changedId = helper().call(
            "store#mantle.ledger.config.ItemTypeGlAccount",
            Object.assign({itemTypeGlAccountId: previousMapping?.itemTypeGlAccountId}, mappingKey, {glAccountId: changedAccount})
        ).itemTypeGlAccountId
        try {
            login(f.users.ar)
            const credit = native("create#InvoiceCreditMemo", {
                originalInvoiceId: invoiceId,
                amount: "25",
                linkToOriginal: true,
                allocateToLines: true,
                operationKey: "native-ar-credit"
            })
            creditId = credit.invoiceId
            const stampOf = id => helper().lib.one(helper().lib.invoiceEntity, {invoiceId: id}).lastUpdatedStamp
            // SEC-BOS-127: a linked customer credit clears the invoice's balance, so an approver issues it
            const capabilities = id => native("get#InvoiceFinanceDetail", {invoiceId: id}).capabilities
            const clerk = capabilities(creditId)
            const clerkFinalize = helper().rejected("mantle.account.InvoiceServices.change#InvoiceState", {
                invoiceId: creditId, organizationPartyId: f.org, action: "finalize", lastUpdatedStamp: stampOf(creditId)})
            login(f.users.approve)
            const approver = capabilities(creditId)
            const status = native("change#InvoiceState", {
                invoiceId: creditId,
                organizationPartyId: f.org,
                action: "approve",
                lastUpdatedStamp: stampOf(creditId)
            })
            // within the organization's write-off tolerance the AR user issues a small one alone
            login("john.doe")
            helper().call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: f.org, settings: {writeOffToleranceAmount: "2"}, changeReason: "Spec switch"})
            login(f.users.ar)
            const small = native("create#InvoiceCreditMemo", {originalInvoiceId: invoiceId, amount: "1.50", linkToOriginal: true, allocateToLines: true, operationKey: "native-ar-small-credit"})
            const tolerated = capabilities(small.invoiceId)
            const smallStatus = native("change#InvoiceState", {
                invoiceId: small.invoiceId, organizationPartyId: f.org, action: "finalize", lastUpdatedStamp: stampOf(small.invoiceId)}).statusId
            // round 3: a second credit of the same invoice that the tolerance would let through alone is refused, the first
            // counted; a line retyped to a prompt discount is refused, and one made with that type is no discount PaymentTerms
            // confirmed, so it is not let through either
            const second = native("create#InvoiceCreditMemo", {originalInvoiceId: invoiceId, amount: "1.00", linkToOriginal: true,
                allocateToLines: true, operationKey: "native-ar-split-credit"})
            const splitFinalize = helper().rejected("mantle.account.InvoiceServices.change#InvoiceState", {
                invoiceId: second.invoiceId, organizationPartyId: f.org, action: "finalize", lastUpdatedStamp: stampOf(second.invoiceId)})
            const secondLine = helper().lib.rows("mantle.account.invoice.InvoiceItem", {invoiceId: second.invoiceId})[0]
            const retype = helper().rejected("mantle.account.InvoiceServices.store#InvoiceDraftItem", {invoiceId: second.invoiceId,
                invoiceItemSeqId: secondLine.invoiceItemSeqId, lastUpdatedStamp: secondLine.lastUpdatedStamp, itemTypeEnumId: "ItemPromptDiscount"})
            helper().call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: f.org, settings: {writeOffToleranceAmount: null}, changeReason: "Spec switch"})
            const typed = native("create#InvoiceCreditMemo", {originalInvoiceId: invoiceId, amount: "3", linkToOriginal: true,
                itemTypeEnumId: "ItemPromptDiscount", overrideGlAccountId: secondLine.overrideGlAccountId, operationKey: "native-ar-typed-credit"})
            const typedFinalize = helper().rejected("mantle.account.InvoiceServices.change#InvoiceState", {
                invoiceId: typed.invoiceId, organizationPartyId: f.org, action: "finalize", lastUpdatedStamp: stampOf(typed.invoiceId)})
            login("john.doe")
            login(f.users.ar)
            const applied = native("apply#InvoiceCredit", {
                invoiceId: creditId,
                toInvoiceId: invoiceId,
                organizationPartyId: f.org,
                amount: "25",
                operationKey: "native-ar-credit-apply"
            })
            const replay = native("apply#InvoiceCredit", {
                invoiceId: creditId,
                toInvoiceId: invoiceId,
                organizationPartyId: f.org,
                amount: "25",
                operationKey: "native-ar-credit-apply"
            })
            const creditTransactions = helper()
                .lib.rows("mantle.ledger.transaction.AcctgTrans", {
                    invoiceId: creditId,
                    organizationPartyId: f.org,
                    isPosted: "Y"
                })
                .filter(row => !row.paymentApplicationId && !row.reverseOfAcctgTransId && !row.reversedByAcctgTransId)
            const creditEntries = creditTransactions.flatMap(row =>
                helper().lib.rows("mantle.ledger.transaction.AcctgTransEntry", {
                    acctgTransId: row.acctgTransId,
                    debitCreditFlag: "D"
                })
            )
            const actual = {}
            for (const row of creditEntries)
                actual[row.glAccountId] = (actual[row.glAccountId] || toDecimal(0)).add(row.amount || 0)
            return {
                clerk, approver, tolerated, clerkFinalize,
                smallStatus,
                splitFinalize,
                retype,
                typedFinalize,
                status,
                applied,
                replay,
                expected,
                actual,
                sourceTotal,
                changedAccount,
                creditTotal: creditEntries.reduce((sum, row) => sum.add(row.amount || 0), toDecimal(0))
            }
        } finally {
            login("john.doe")
            if (previousMapping) helper().call("store#mantle.ledger.config.ItemTypeGlAccount", helper().lib.map(previousMapping))
            else helper().call("delete#mantle.ledger.config.ItemTypeGlAccount", {itemTypeGlAccountId: changedId})
        }
    },
    then({clerk, approver, tolerated, clerkFinalize, smallStatus, splitFinalize, retype, typedFinalize, status, applied, replay, expected, actual, sourceTotal, changedAccount, creditTotal}) {
        clerk.approvalRequired && !clerk.canApprove && !clerk.canFinalize && !clerk.canSend
        approver.approvalRequired && approver.canApprove && !approver.canFinalize
        !tolerated.approvalRequired && tolerated.canFinalize && tolerated.canSend
        clerkFinalize.includes("INVOICE_APPROVE")
        smallStatus == "InvoiceFinalized"
        splitFinalize.includes("INVOICE_APPROVE") && retype.includes("ITEM_TYPE_FIXED") && typedFinalize.includes("INVOICE_APPROVE")
        status.statusId == "InvoiceFinalized"
        applied.amountApplied.eq(25)
        replay.paymentApplicationId == applied.paymentApplicationId
        replay.alreadyApplied == true
        creditTotal.eq(25)
        actual[changedAccount] == null
        Object.keys(actual).length == Object.keys(expected).length
        Object.entries(expected).every(([account, amount]) =>
            actual[account]?.eq(ec.l10n.roundCurrency(amount.multiply(25).divide(sourceTotal, 12, "HALF_UP"), "USD"))
        )
    }
})
feature("receivable credits stay in AR and unauthorized private counterparties stay outside counts and aggregates", {
    when() {
        helper().call("update#mantle.party.Party", {partyId: f.customer, privateOwnerUserId: f.users.ar})
        login(f.users.read)
        const hidden = native("find#Receivables", {organizationPartyId: f.org})
        const totals = native("get#ReceivableSummary", {organizationPartyId: f.org})
        login(f.users.ar)
        const credits = native("find#Receivables", {organizationPartyId: f.org, queue: "credits"})
        return {hidden, totals, credits}
    },
    then({hidden, totals, credits}) {
        hidden.recordsCount == 0
        totals.summaryRows.length == 0
        credits.records.some(row => row.invoiceId == creditId)
    }
})
feature("fresh state changes require an authoritative revision and approval policy blocks AR finalization", {
    when() {
        helper().call("update#mantle.party.Party", {partyId: f.customer, privateOwnerUserId: null})
        login(f.users.ar)
        const invoice = helper().draft(f, "15")
        const missing = helper().rejected("mantle.account.InvoiceServices.change#InvoiceState", {
            invoiceId: invoice.invoiceId,
            action: "finalize"
        })
        login("john.doe")
        helper().call("update#mantle.ledger.config.PartyAcctgPreference", {
            organizationPartyId: f.org,
            invoiceApprovalRequired: "Y"
        })
        login(f.users.ar)
        const policy = helper().rejected("mantle.account.InvoiceServices.change#InvoiceState", {
            invoiceId: invoice.invoiceId,
            action: "finalize",
            lastUpdatedStamp: invoice.lastUpdatedStamp
        })
        login(f.users.approve)
        const approved = native("change#InvoiceState", {
            invoiceId: invoice.invoiceId,
            action: "approve",
            lastUpdatedStamp: invoice.lastUpdatedStamp
        })
        login("john.doe")
        helper().call("update#mantle.ledger.config.PartyAcctgPreference", {
            organizationPartyId: f.org,
            invoiceApprovalRequired: "N"
        })
        return {missing, policy, approved}
    },
    then({missing, policy, approved}) {
        missing.includes("STALE_REVISION")
        policy.includes("APPROVAL_REQUIRED")
        approved.statusId == "InvoiceFinalized"
    }
})
feature("self approval is refused by default and explicitly recorded when organization policy allows it", {
    when() {
        const invoice = helper().draft(f, "18")
        const parameters = {invoiceId: invoice.invoiceId, action: "approve", lastUpdatedStamp: invoice.lastUpdatedStamp}
        const refused = helper().rejected("mantle.account.InvoiceServices.change#InvoiceState", parameters)
        helper().call("update#mantle.ledger.config.PartyAcctgPreference", {
            organizationPartyId: f.org,
            allowAccountingSelfApproval: "Y"
        })
        native("change#InvoiceState", parameters)
        const saved = withApproval(helper().lib.one("mantle.account.invoice.InvoiceAndOrganization", {invoiceId: invoice.invoiceId}))
        helper().call("update#mantle.ledger.config.PartyAcctgPreference", {
            organizationPartyId: f.org,
            allowAccountingSelfApproval: "N"
        })
        return {refused, saved}
    },
    then({refused, saved}) {
        refused.includes("SELF_APPROVAL_DENIED")
        saved.isSelfApproved == "Y"
        !!saved.approvalRevision
    }
})
// SEC-BOS-126: a user who changed a draft's lines does not approve it either, though another created it; an approver who
// changed nothing does
feature("the user who changed a draft's lines is refused its approval; another approver approves it", {
    when() {
        const id = "NATIVE_AR_APPROVE_EDIT"
        helper().call("create#moqui.security.UserGroup", {userGroupId: id, description: "Native finance approve and edit"})
        for (const permission of ["INVOICE_APPROVE", "ACCOUNTING_VIEW", "RECEIVABLE_EDIT", "RECEIVABLE_VIEW"])
            helper().call("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId: permission, fromDate: 0})
        helper().call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
        helper().call("create#moqui.security.UserAccount", {userId: id, username: id, partyId: id, currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA", timeZone: ec.user.userAccount?.timeZone || "America/Chicago"})
        helper().call("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: 0})
        helper().call("create#mantle.party.PartyRelationship", {partyRelationshipId: id, fromPartyId: id, toPartyId: f.org, relationshipTypeEnumId: "PrtAgent", fromDate: 0})
        const invoice = helper().draft(f, "21")
        const line = helper().lib.rows("mantle.account.invoice.InvoiceItem", {invoiceId: invoice.invoiceId})[0]
        login(id)
        native("store#InvoiceDraftItem", {invoiceId: invoice.invoiceId, invoiceItemSeqId: line.invoiceItemSeqId,
            lastUpdatedStamp: line.lastUpdatedStamp, amount: "2100"})
        const stamp = () => helper().lib.one(helper().lib.invoiceEntity, {invoiceId: invoice.invoiceId}).lastUpdatedStamp
        const changer = helper().rejected("mantle.account.InvoiceServices.change#InvoiceState", {invoiceId: invoice.invoiceId, action: "approve", lastUpdatedStamp: stamp()})
        const changerCapabilities = native("get#InvoiceFinanceDetail", {invoiceId: invoice.invoiceId}).capabilities
        login(f.users.approve)
        const other = native("change#InvoiceState", {invoiceId: invoice.invoiceId, action: "approve", lastUpdatedStamp: stamp()})
        login("john.doe")
        return {
            changer,
            changerCapabilities,
            other,
            saved: withApproval(helper().lib.one("mantle.account.invoice.InvoiceAndOrganization", {invoiceId: invoice.invoiceId}))
        }
    },
    then({changer, changerCapabilities, other, saved}) {
        changer.includes("SELF_APPROVAL_DENIED")
        changer.includes("You changed this invoice; another finance approver must approve it")
        changerCapabilities.canApprove == false
        changerCapabilities.approveRefusal == "You changed this invoice; another finance approver must approve it"
        other.statusId == "InvoiceFinalized"
        saved.approvedByUserId == f.users.approve && saved.isSelfApproved == "N"
        saved.contributorUserIds.includes("NATIVE_AR_APPROVE_EDIT")
    }
})
feature("negative customer drafts become positive credits using outgoing revenue and credit edits cannot exceed the original", {
    when() {
        login(f.users.ar)
        const negative = helper().draft(f, "-10")
        native("reverse#DraftInvoice", {invoiceId: negative.invoiceId, lastUpdatedStamp: negative.lastUpdatedStamp})
        const normalized = helper().lib.one("mantle.account.invoice.InvoiceAndOrganization", {invoiceId: negative.invoiceId})
        // a credit of no invoice is issued by an approver
        login(f.users.approve)
        const status = native("change#InvoiceState", {
            invoiceId: negative.invoiceId,
            action: "approve",
            lastUpdatedStamp: normalized.lastUpdatedStamp
        })
        login(f.users.ar)
        const linked = native("create#InvoiceCreditMemo", {
            originalInvoiceId: invoiceId,
            amount: "5",
            linkToOriginal: true,
            allocateToLines: true,
            operationKey: "native-cap-credit"
        })
        const line = helper().lib.rows("mantle.account.invoice.InvoiceItem", {invoiceId: linked.invoiceId})[0]
        const cap = helper().rejected("mantle.account.InvoiceServices.store#InvoiceDraftItem", {
            invoiceId: linked.invoiceId,
            invoiceItemSeqId: line.invoiceItemSeqId,
            lastUpdatedStamp: line.lastUpdatedStamp,
            amount: "200"
        })
        return {normalized, status, cap}
    },
    then({normalized, status, cap}) {
        normalized.invoiceTypeEnumId == "InvoiceCreditMemo"
        normalized.financeDirection == "receivable"
        status.statusId == "InvoiceFinalized"
        cap.includes("CREDIT_EXCEEDS_INVOICE")
    }
})
feature("finance bills only approved project time without a Projects permission and source retries never duplicate it", {
    when() {
        helper().call("update#mantle.party.Party", {partyId: f.customer, privateOwnerUserId: null})
        const id = "NATIVE_AR_PROJECT",
            sheetId = "NATIVE_AR_SHEET"
        const start = Number(ec.user.nowTimestamp) - 3600000,
            end = Number(ec.user.nowTimestamp) - 60000
        helper().call("create#mantle.work.effort.WorkEffort", {
            workEffortId: id,
            workEffortTypeEnumId: "WetProject",
            ownerPartyId: f.org,
            workEffortName: "Native approved billing"
        })
        for (const [partyId, roleTypeId] of [
            [f.org, "Vendor"],
            [f.customer, "Customer"]
        ])
            helper().call("create#mantle.work.effort.WorkEffortParty", {workEffortId: id, partyId, roleTypeId, fromDate: 0})
        helper().call("create#mantle.work.time.Timesheet", {
            timesheetId: sheetId,
            partyId: f.users.ar,
            statusId: "TmshApproved",
            fromDate: start,
            thruDate: end
        })
        helper().call("create#mantle.work.time.TimeEntry", {
            timeEntryId: "NATIVE_AR_TIME",
            timesheetId: sheetId,
            partyId: f.users.ar,
            vendorPartyId: f.org,
            clientPartyId: f.customer,
            workEffortId: id,
            fromDate: start,
            thruDate: end,
            hours: "1",
            clientHourRate: "85",
            vendorHourRate: "40",
            hasModifiedRates: "Y"
        })
        login(f.users.ar)
        const ready = native("find#ApprovedTimeBilling", {organizationPartyId: f.org, workEffortId: id})
        const parameters = {organizationPartyId: f.org, workEffortId: id, operationKey: "native-approved-time"}
        const made = native("create#InvoiceFromApprovedTime", parameters)
        const retry = native("create#InvoiceFromApprovedTime", parameters)
        return {ready, made, retry}
    },
    then({ready, made, retry}) {
        ready.records.length == 1
        ready.records[0].approvedHours.eq(1)
        made.invoiceItemCreatedCount == 1
        retry.invoiceId == made.invoiceId
        retry.alreadyApplied == true
    }
})
feature("worker billing uses vendor-unbilled time and vendor rates after the client side has already been billed", {
    when() {
        // worker billing is for contractors (the user's call of Nov 12, 2026): an employee's approved time of the project,
        // billed to the client already, is left out of the payable list
        const billed = helper().lib.one("mantle.work.time.TimeEntry", {timeEntryId: "NATIVE_AR_TIME"})
        helper().call("create#mantle.party.Party", {partyId: "NATIVE_AR_EMPLOYEE", partyTypeEnumId: "PtyPerson"})
        helper().call("create#mantle.party.Person", {partyId: "NATIVE_AR_EMPLOYEE", firstName: "Native", lastName: "Employee"})
        helper().call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtEmployee",
            fromPartyId: "NATIVE_AR_EMPLOYEE",
            toPartyId: f.org,
            fromDate: 0
        })
        helper().call("create#mantle.work.time.TimeEntry", {
            timeEntryId: "NATIVE_AR_EMPLOYEE_TIME",
            timesheetId: billed.timesheetId,
            partyId: "NATIVE_AR_EMPLOYEE",
            vendorPartyId: f.org,
            clientPartyId: f.customer,
            workEffortId: "NATIVE_AR_PROJECT",
            fromDate: billed.fromDate,
            thruDate: billed.thruDate,
            hours: "1",
            clientHourRate: "85",
            vendorHourRate: "30",
            hasModifiedRates: "Y",
            invoiceId: billed.invoiceId
        })
        login(f.users.ar)
        const refused = helper().rejected("mantle.account.InvoiceServices.find#ApprovedTimeBilling", {
            organizationPartyId: f.org,
            workEffortId: "NATIVE_AR_PROJECT",
            direction: "payable"
        })
        login(f.users.ap)
        const ready = native("find#ApprovedTimeBilling", {
            organizationPartyId: f.org,
            workEffortId: "NATIVE_AR_PROJECT",
            direction: "payable"
        })
        const made = native("create#InvoiceFromApprovedTime", {
            organizationPartyId: f.org,
            workEffortId: "NATIVE_AR_PROJECT",
            workerPartyId: f.users.ar,
            direction: "payable",
            operationKey: "native-worker-time"
        })
        const invoice = helper().lib.one(helper().lib.invoiceEntity, {invoiceId: made.invoiceId})
        const entry = helper().lib.one("mantle.work.time.TimeEntry", {timeEntryId: "NATIVE_AR_TIME"})
        return {refused, ready, made, invoice, entry}
    },
    then({refused, ready, made, invoice, entry}) {
        refused.includes("PERMISSION_DENIED")
        ready.records.length == 1
        ready.records[0].workerPartyId == f.users.ar
        ready.records[0].approvedAmount.eq(40)
        made.invoiceItemCreatedCount == 1
        invoice.fromPartyId == f.users.ar
        invoice.toPartyId == f.org
        entry.vendorInvoiceId == made.invoiceId
        !!entry.invoiceId
        entry.vendorInvoiceId != entry.invoiceId
    }
})
feature("appending approved time preserves the original draft author", {
    when() {
        const target = helper().draft(f, "4")
        const entry = helper().lib.one("mantle.work.time.TimeEntry", {timeEntryId: "NATIVE_AR_TIME"})
        helper().call("create#mantle.work.time.TimeEntry", {
            timeEntryId: "NATIVE_AR_APPEND_TIME",
            timesheetId: entry.timesheetId,
            partyId: entry.partyId,
            vendorPartyId: f.org,
            clientPartyId: f.customer,
            workEffortId: "NATIVE_AR_PROJECT",
            fromDate: entry.fromDate,
            thruDate: entry.thruDate,
            hours: "1",
            clientHourRate: "85",
            vendorHourRate: "40",
            hasModifiedRates: "Y"
        })
        login(f.users.ar)
        const result = native("create#InvoiceFromApprovedTime", {
            organizationPartyId: f.org,
            workEffortId: "NATIVE_AR_PROJECT",
            invoiceId: target.invoiceId,
            operationKey: "native-approved-append"
        })
        const stored = withApproval(helper().lib.one("mantle.account.invoice.InvoiceAndOrganization", {invoiceId: target.invoiceId}))
        return {result, stored, creator: withApproval(target).draftedByUserId}
    },
    then({result, stored, creator}) {
        result.invoiceItemCreatedCount == 1
        stored.draftedByUserId == creator
        stored.draftedByUserId != f.users.ar
    }
})
// Big-Reviews1 3.6: each entry is rounded, then added, in the list and on the invoice
feature("approved time of part cents comes to the same in the list and on its invoice, lines by #grouping", {
    where: [
        {grouping: "worker", workEffortId: "NATIVE_AR_CENTS_W"},
        {grouping: "entry", workEffortId: "NATIVE_AR_CENTS_E"}
    ],
    when({grouping, workEffortId}) {
        const sheet = helper().lib.one("mantle.work.time.Timesheet", {timesheetId: "NATIVE_AR_SHEET"})
        helper().call("create#mantle.work.effort.WorkEffort", {
            workEffortId,
            workEffortTypeEnumId: "WetProject",
            ownerPartyId: f.org,
            workEffortName: "Native part cents"
        })
        for (const [partyId, roleTypeId] of [
            [f.org, "Vendor"],
            [f.customer, "Customer"]
        ])
            helper().call("create#mantle.work.effort.WorkEffortParty", {workEffortId, partyId, roleTypeId, fromDate: 0})
        for (const number of [1, 2, 3])
            helper().call("create#mantle.work.time.TimeEntry", {
                timeEntryId: workEffortId + number,
                timesheetId: sheet.timesheetId,
                partyId: sheet.partyId,
                vendorPartyId: f.org,
                clientPartyId: f.customer,
                workEffortId,
                fromDate: sheet.fromDate,
                thruDate: sheet.thruDate,
                hours: "0.5",
                clientHourRate: "33.33",
                hasModifiedRates: "Y"
            })
        login(f.users.ar)
        const ready = native("find#ApprovedTimeBilling", {organizationPartyId: f.org, workEffortId})
        const made = native("create#InvoiceFromApprovedTime", {
            organizationPartyId: f.org,
            workEffortId,
            entryGrouping: grouping,
            operationKey: "native-part-cents-" + grouping
        })
        return {ready, invoice: helper().lib.one(helper().lib.invoiceEntity, {invoiceId: made.invoiceId})}
    },
    then({ready, invoice}) {
        ready.records.length == 1
        toDecimal(invoice.invoiceTotal).eq("50.01")
        ready.records[0].approvedAmount.eq("50.01")
    }
})
feature("fully applied invoices with a retained sent status stay outside unpaid and overdue queues", {
    when() {
        login(f.users.ar)
        const invoice = helper().draft(f, "11")
        native("change#InvoiceState", {
            invoiceId: invoice.invoiceId,
            action: "finalize",
            lastUpdatedStamp: invoice.lastUpdatedStamp
        })
        const credit = native("create#InvoiceCreditMemo", {
            originalInvoiceId: invoice.invoiceId,
            amount: "11",
            linkToOriginal: true,
            allocateToLines: true,
            operationKey: "native-paid-credit"
        })
        const creditRecord = helper().lib.one(helper().lib.invoiceEntity, {invoiceId: credit.invoiceId})
        // an approver issues the linked credit (SEC-BOS-127)
        login(f.users.approve)
        native("change#InvoiceState", {
            invoiceId: creditRecord.invoiceId,
            action: "approve",
            lastUpdatedStamp: creditRecord.lastUpdatedStamp
        })
        login(f.users.ar)
        native("apply#InvoiceCredit", {
            invoiceId: creditRecord.invoiceId,
            toInvoiceId: invoice.invoiceId,
            amount: "11",
            operationKey: "native-paid-apply"
        })
        // Imported legacy records may retain a sent status after an application. Balance remains authoritative for queues.
        const stored = helper().lib.one(helper().lib.invoiceEntity, {invoiceId: invoice.invoiceId})
        stored.set("statusId", "InvoiceSent")
        stored.set("dueDate", helper().lib.entityLib.daysAgo(1, f.org))
        stored.update()
        const all = native("find#Receivables", {organizationPartyId: f.org, invoiceId: invoice.invoiceId})
        const unpaid = native("find#Receivables", {organizationPartyId: f.org, invoiceId: invoice.invoiceId, queue: "unpaid"})
        const overdue = native("find#Receivables", {organizationPartyId: f.org, invoiceId: invoice.invoiceId, queue: "overdue"})
        return {all, unpaid, overdue}
    },
    then({all, unpaid, overdue}) {
        all.recordsCount == 1
        all.records[0].unpaidTotal.eq(0)
        unpaid.recordsCount == 0
        overdue.recordsCount == 0
    }
})
// Big-Reviews1 1.12: overdue from the day after the due day in the organization's zone (here UTC+14, at noon UTC, a day
// after the server's in any zone west of it), by an instalment past due, and with no due date by its invoice day (R:C1-2)
feature("an invoice due today is not yet overdue; one with an instalment past due is, and one with no due date by its day", {
    when() {
        login(f.users.ar)
        const invoice = helper().draft(f, "14")
        const invoiceId = invoice.invoiceId
        native("change#InvoiceState", {invoiceId, action: "finalize", lastUpdatedStamp: invoice.lastUpdatedStamp})
        const zone = {partyId: f.org, partySettingTypeId: "OrganizationTimeZone"}
        const zoneBefore = helper().lib.one("mantle.party.PartySetting", zone).settingValue
        const noon = Math.floor(Number(ec.user.nowTimestamp) / 86400000) * 86400000 + 12 * 3600000
        const pin = () => ec.user.setEffectiveTime(noon)
        helper().call("update#mantle.party.PartySetting", Object.assign({settingValue: "Pacific/Kiritimati"}, zone))
        try {
            pin()
            const policy = helper().lib.policy
            const today = policy.todayOf(f.org)
            const shift = days => {
                const [year, month, date] = today.split("-").map(Number)
                const value = new Date(Date.UTC(year, month - 1, date + days))
                return [value.getUTCFullYear(), value.getUTCMonth() + 1, value.getUTCDate()]
                    .map(n => String(n).padStart(2, "0"))
                    .join("-")
            }
            const overdue = () =>
                native("find#Receivables", {organizationPartyId: f.org, invoiceId, queue: "overdue"}).recordsCount
            const due = (day, portions, changes = {}) => {
                login("john.doe")
                pin()
                if (day)
                    helper().call("update#mantle.account.invoice.Invoice", {invoiceId, dueDate: day})
                else {
                    // with no due date, as an imported invoice may be: the stored row, without the rule that fills one from
                    // the term (InvoiceSetDueDate)
                    const wasDisabled = ec.artifactExecution.disableEntityEca()
                    try {
                        const stored = helper().lib.one("mantle.account.invoice.Invoice", {invoiceId})
                        stored.set("dueDate", null)
                        for (const [field, value] of Object.entries(changes)) stored.set(field, value)
                        stored.update()
                    } finally {
                        if (!wasDisabled) ec.artifactExecution.enableEntityEca()
                    }
                }
                for (const row of helper().lib.rows("mantle.account.invoice.InvoiceDueSchedule", {invoiceId}))
                    helper().call("delete#mantle.account.invoice.InvoiceDueSchedule", {
                        invoiceId,
                        dueScheduleSeqId: row.dueScheduleSeqId
                    })
                portions.forEach(([dueDate, amount], index) =>
                    helper().call("create#mantle.account.invoice.InvoiceDueSchedule", {
                        invoiceId,
                        dueScheduleSeqId: "0" + (index + 1),
                        dueDate,
                        amount
                    })
                )
                login(f.users.ar)
                pin()
                return overdue()
            }
            // due at the start of the organization's today; then due in twenty days, its first half due yesterday; then
            // with no due date, its book day yesterday
            return {
                today: due(today, [[today, 14]]),
                instalment: due(shift(20), [
                    [shift(-1), 7],
                    [shift(20), 7]
                ]),
                undated: due(null, [], {accountingDate: shift(-1)})
            }
        } finally {
            ec.user.setEffectiveTime(null)
            helper().call("update#mantle.party.PartySetting", Object.assign({settingValue: zoneBefore}, zone))
        }
    },
    then({today, instalment, undated}) {
        today == 0
        instalment == 1
        undated == 1
    }
})
feature("missing posting mappings roll back finalization instead of leaving an issued error-journal invoice", {
    when() {
        login(f.users.ar)
        const invoice = helper().draft(f, "10")
        native("store#InvoiceDraftItem", {invoiceId: invoice.invoiceId, itemTypeEnumId: "ItemSales", amount: "5", quantity: "1"})
        const current = helper().lib.one(helper().lib.invoiceEntity, {invoiceId: invoice.invoiceId})
        const failure = helper().rejected("mantle.account.InvoiceServices.change#InvoiceState", {
            invoiceId: invoice.invoiceId,
            action: "finalize",
            lastUpdatedStamp: current.lastUpdatedStamp
        })
        const saved = helper().lib.one(helper().lib.invoiceEntity, {invoiceId: invoice.invoiceId})
        const count = helper().lib.find("mantle.ledger.transaction.AcctgTrans", {invoiceId: invoice.invoiceId}).count()
        return {failure, saved, count}
    },
    then({failure, saved, count}) {
        failure.includes("ENTRY_INVALID")
        saved.statusId == "InvoiceInProcess"
        count == 0
    }
})
feature("a named active soft-lock exception permits invoice posting while a hard lock remains absolute", {
    when() {
        const soft = helper().draft(f, "7"),
            hard = helper().draft(f, "8")
        helper().call("create#mantle.ledger.config.AccountingLock", {
            accountingLockId: "NATIVE_AR_LOCK",
            organizationPartyId: f.org,
            lockScope: "sales",
            lockThroughDate: ec.l10n.format(ec.user.nowTimestamp, "yyyy-MM-dd"),
            isHard: "N",
            changeReason: "Native lock review"
        })
        helper().call("create#mantle.ledger.config.AccountingLockException", {
            accountingLockExceptionId: "NATIVE_AR_EXCEPTION",
            accountingLockId: "NATIVE_AR_LOCK",
            organizationPartyId: f.org,
            userId: f.users.ar,
            lockScope: "sales",
            fromDate: Number(ec.user.nowTimestamp) - 60000,
            thruDate: Number(ec.user.nowTimestamp) + 60000,
            changeReason: "Allowed invoice"
        })
        login(f.users.ar)
        const posted = native("change#InvoiceState", {
            invoiceId: soft.invoiceId,
            action: "finalize",
            lastUpdatedStamp: soft.lastUpdatedStamp
        })
        login("john.doe")
        helper().call("update#mantle.ledger.config.AccountingLock", {accountingLockId: "NATIVE_AR_LOCK", isHard: "Y"})
        login(f.users.ar)
        const refused = helper().rejected("mantle.account.InvoiceServices.change#InvoiceState", {
            invoiceId: hard.invoiceId,
            action: "finalize",
            lastUpdatedStamp: hard.lastUpdatedStamp
        })
        login("john.doe")
        helper().call("delete#mantle.ledger.config.AccountingLockException", {accountingLockExceptionId: "NATIVE_AR_EXCEPTION"})
        helper().call("delete#mantle.ledger.config.AccountingLock", {accountingLockId: "NATIVE_AR_LOCK"})
        return {posted, refused}
    },
    then({posted, refused}) {
        posted.statusId == "InvoiceFinalized"
        refused.includes("HARD_LOCK")
    }
})
feature("Chicago book dates retain hard locks when a UTC approver views and directly posts the same source timestamp", {
    when() {
        helper().call("update#moqui.security.UserAccount", {userId: f.users.ar, timeZone: "America/Chicago"})
        helper().call("update#moqui.security.UserAccount", {userId: f.users.approve, timeZone: "UTC"})
        login(f.users.ar)
        const source = native("create#Receivable", {
            organizationPartyId: f.org,
            customerPartyId: f.customer,
            invoiceDate: new Date(Date.UTC(2026, 9, 29, 4, 30))
        })
        native("store#InvoiceDraftItem", {
            invoiceId: source.invoiceId,
            itemTypeEnumId: "ItemTimeEntry",
            quantity: "1",
            amount: "16"
        })
        const invoice = helper().lib.one(helper().lib.invoiceEntity, {invoiceId: source.invoiceId})
        const fingerprint = helper().lib.fingerprint(invoice)
        const bookDate = helper().lib.policy.calendarDateText(invoice.accountingDate)
        login("john.doe")
        helper().call("create#mantle.ledger.config.AccountingLock", {
            accountingLockId: "NATIVE_AR_ZONE_LOCK",
            organizationPartyId: f.org,
            lockScope: "sales",
            lockThroughDate: "2026-10-28",
            isHard: "Y",
            changeReason: "Zone-independent book date"
        })
        const transaction = helper().call("mantle.ledger.LedgerServices.create#AcctgTrans", {
            organizationPartyId: f.org,
            invoiceId: source.invoiceId,
            transactionDate: invoice.invoiceDate,
            acctgTransTypeEnumId: "AttSalesInvoice",
            amountUomId: "USD"
        })
        const accounts = helper()
            .lib.rows("mantle.ledger.account.GlAccountAndOrganization", {organizationPartyId: f.org})
            .filter(row => row.disallowPosting !== "Y")
        for (const [glAccountId, debitCreditFlag] of [
            [accounts[0].glAccountId, "D"],
            [accounts[1].glAccountId, "C"]
        ])
            helper().call("mantle.ledger.LedgerServices.create#AcctgTransEntry", {
                acctgTransId: transaction.acctgTransId,
                glAccountId,
                debitCreditFlag,
                amount: "16"
            })
        // the documents' footer is the organization's DocumentPolicy in effect (R42), printed on the invoice
        const footer = documentFooter =>
            helper().call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {
                organizationPartyId: f.org,
                settings: {documentFooter},
                changeReason: "Spec footer"
            })
        footer("Spec footer: thank you")
        login(f.users.approve)
        const visibleDay = ec.l10n.format(invoice.invoiceDate, "yyyy-MM-dd")
        const detail = native("get#InvoiceFinanceDetail", {invoiceId: source.invoiceId})
        const printed = native("get#InvoiceOutput", {invoiceId: source.invoiceId})
        const refused = helper().rejected("mantle.account.InvoiceServices.change#InvoiceState", {
            invoiceId: source.invoiceId,
            action: "approve",
            lastUpdatedStamp: invoice.lastUpdatedStamp
        })
        const direct = helper().call("mantle.ledger.LedgerServices.post#AcctgTrans", {
            acctgTransId: transaction.acctgTransId,
            verifyOnly: true
        })
        const unchanged = helper().lib.one(helper().lib.invoiceEntity, {invoiceId: source.invoiceId})
        login("john.doe")
        footer(null)
        helper().call("delete#mantle.ledger.config.AccountingLock", {accountingLockId: "NATIVE_AR_ZONE_LOCK"})
        return {bookDate, visibleDay, refused, direct, fingerprint, detail, printed, after: helper().lib.fingerprint(unchanged)}
    },
    then({bookDate, visibleDay, refused, direct, fingerprint, detail, printed, after}) {
        bookDate == "2026-10-28"
        visibleDay == "2026-10-29"
        detail.invoice.invoiceDateText == "2026-10-28"
        detail.invoice.invoiceDateValue == "2026-10-28"
        printed.printHtml.includes("<th>Date</th><td>2026-10-28</td>")
        printed.printHtml.includes("<footer>Spec footer: thank you</footer>")
        refused.includes("HARD_LOCK")
        direct.valid == false
        direct.findings.some(row => row.code == "HARD_LOCK")
        after == fingerprint
    }
})
feature("a linked customer credit meets sales locks at the posting choke point despite its reversed parties", {
    when() {
        const credit = helper().lib.one(helper().lib.invoiceEntity, {invoiceId: creditId})
        const day = helper().lib.policy.calendarDateText(credit.accountingDate)
        helper().call("create#mantle.ledger.config.AccountingLock", {
            accountingLockId: "NATIVE_AR_CREDIT_LOCK",
            organizationPartyId: f.org,
            lockScope: "sales",
            lockThroughDate: day,
            isHard: "Y",
            changeReason: "Logical receivables lock"
        })
        const transaction = helper().lib.rows("mantle.ledger.transaction.AcctgTrans", {
            invoiceId: creditId,
            organizationPartyId: f.org,
            isPosted: "Y"
        })[0]
        login(f.users.approve)
        const result = helper().call("mantle.ledger.LedgerServices.post#AcctgTrans", {
            acctgTransId: transaction.acctgTransId,
            verifyOnly: true
        })
        login("john.doe")
        helper().call("delete#mantle.ledger.config.AccountingLock", {accountingLockId: "NATIVE_AR_CREDIT_LOCK"})
        return {result}
    },
    then({result}) {
        result.valid == false
        result.findings.some(row => row.code == "HARD_LOCK" && row.message.includes("sales"))
    }
})
feature("an open-period credit settles a closed-period original without rewriting its posted history", {
    when() {
        let october, fixture
        try {
            ec.user.setEffectiveTime(Date.UTC(2026, 10, 15, 18))
            fixture = helper().fixtures("NATIVE_SETTLE")
            const months = helper().lib.rows("mantle.party.time.TimePeriod", {
                partyId: fixture.org,
                timePeriodTypeId: "FiscalMonth"
            })
            const november = months.find(row => helper().lib.policy.calendarDateText(row.fromDate) == "2026-11-01")
            helper().call("mantle.party.TimeServices.getOrCreate#PreviousTimePeriod", {timePeriodId: november.timePeriodId})
            october = helper()
                .lib.rows("mantle.party.time.TimePeriod", {partyId: fixture.org, timePeriodTypeId: "FiscalMonth"})
                .find(row => helper().lib.policy.calendarDateText(row.fromDate) == "2026-10-01")
            login(fixture.users.ar)
            const source = native("create#Receivable", {
                organizationPartyId: fixture.org,
                customerPartyId: fixture.customer,
                invoiceDate: Date.UTC(2026, 9, 15, 18)
            })
            native("store#InvoiceDraftItem", {
                invoiceId: source.invoiceId,
                itemTypeEnumId: "ItemTimeEntry",
                amount: "14",
                quantity: "1"
            })
            const current = helper().lib.one(helper().lib.invoiceEntity, {invoiceId: source.invoiceId})
            native("change#InvoiceState", {
                invoiceId: source.invoiceId,
                action: "finalize",
                lastUpdatedStamp: current.lastUpdatedStamp
            })
            const original = helper().lib.rows("mantle.ledger.transaction.AcctgTrans", {
                invoiceId: source.invoiceId,
                isPosted: "Y"
            })[0]
            const originalJson = JSON.stringify(helper().lib.map(original))
            helper().call("update#mantle.party.time.TimePeriod", {timePeriodId: october.timePeriodId, isClosed: "Y"})
            const credit = native("create#InvoiceCreditMemo", {
                originalInvoiceId: source.invoiceId,
                amount: "14",
                linkToOriginal: true,
                allocateToLines: true,
                operationKey: "native-closed-source-credit"
            })
            const creditRow = helper().lib.one(helper().lib.invoiceEntity, {invoiceId: credit.invoiceId})
            // an approver issues the linked credit (SEC-BOS-127)
            login(fixture.users.approve)
            native("change#InvoiceState", {
                invoiceId: creditRow.invoiceId,
                action: "approve",
                lastUpdatedStamp: creditRow.lastUpdatedStamp
            })
            login(fixture.users.ar)
            helper().call("create#mantle.ledger.config.AccountingLock", {
                accountingLockId: "NATIVE_SETTLE_LOCK",
                organizationPartyId: fixture.org,
                lockScope: "sales",
                lockThroughDate: "2026-11-15",
                isHard: "Y",
                changeReason: "Current settlement lock"
            })
            const parameters = {
                invoiceId: creditRow.invoiceId,
                toInvoiceId: source.invoiceId,
                amount: "14",
                operationKey: "native-closed-source-apply"
            }
            const denied = helper().rejected("mantle.account.InvoiceServices.apply#InvoiceCredit", parameters)
            helper().call("delete#mantle.ledger.config.AccountingLock", {accountingLockId: "NATIVE_SETTLE_LOCK"})
            const result = native("apply#InvoiceCredit", parameters)
            const application = helper().lib.one("mantle.account.payment.PaymentApplication", {
                paymentApplicationId: result.paymentApplicationId
            })
            const transactions = helper().lib.rows("mantle.ledger.transaction.AcctgTrans", {
                paymentApplicationId: result.paymentApplicationId
            })
            const unchanged = helper().lib.one("mantle.ledger.transaction.AcctgTrans", {acctgTransId: original.acctgTransId})
            return {
                denied,
                result,
                application,
                transactions,
                originalJson,
                afterJson: JSON.stringify(helper().lib.map(unchanged))
            }
        } finally {
            login("john.doe")
            if (october) helper().call("update#mantle.party.time.TimePeriod", {timePeriodId: october.timePeriodId, isClosed: "N"})
            if (fixture) helper().cleanupLocks(fixture.org)
            ec.user.setEffectiveTime(null)
        }
    },
    then({denied, result, application, transactions, originalJson, afterJson}) {
        denied.includes("HARD_LOCK")
        result.amountApplied.eq(14)
        helper().lib.policy.calendarDateText(application.appliedDate) == "2026-11-15"
        transactions.length > 0
        transactions.every(row => row.isPosted == "Y")
        originalJson == afterJson
    }
})
