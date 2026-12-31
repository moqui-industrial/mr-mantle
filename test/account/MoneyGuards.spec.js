// Guarded money actions of mr-marble's MR Upgrade, round 2 (plan/MR-Upgrade.md §11). cancel#PaymentWithInvoices, the
// guarded form of the legacy cancel#PaymentAndInvoices: a posted payment and the invoice it was made for are cancelled with a
// reason at the payment's revision by a holder of payment edit and posted ledger edit authority, its replay answers the first
// result, and a clerk without posted ledger edit, a user without payment edit and another organization's payment are refused.
// cancel#PaymentWithInvoices also cancels a payment of no open invoice alone and refuses another organization's invoice and a
// reconciled payment. An intercompany bill (the payable side of an invoice between two of the organizations, issued by its
// seller) is approved straight from Finalized by the buying organization's approver, never received, its seller's approval
// fields kept and the buyer's approval in the status's audit record; refused to the seller's approver, a third organization's
// approver, a user without INVOICE_APPROVE, its drafter (self-approval), and for an organization its issue did not post.
// The legacy invoice edits (update#Invoice, create#, update# and delete#InvoiceItem) check the side's permission and organization and refuse a
// posted invoice to a person; a call with no user is not refused by the posting check. A line's split (create#, update# and
// delete#InvoiceItemDetail) is a clerk's of the organization, on a draft. A settlement's effective date in a closed period is refused (preview#Settlement).
// A stored-value account's movements and a payment's application are the finance clerk's of the organization. A payment or an
// invoice left without its posting is posted by who edits it or posts to the ledger, and a payroll payment is applied by who sees it.
// Run: ./moq test mr-mantle --spec MoneyGuards
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const I = "mantle.account.InvoiceServices."
const books = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
const row = invoiceId => settle().lib.one(settle().lib.invoiceEntity, {invoiceId})
const paymentRow = paymentId => settle().lib.one("mantle.account.payment.Payment", {paymentId})
let f, buyer, clerk, ledger, reader, buyClerk, buyApprover, buyReader, buySelf, outsider
const outsiderOrg = "SPEC_MGD_C_ORG"
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settle().fixtures("SPEC_MGD")
        buyer = settle().fixtures("SPEC_MGD_B")
        const money = ["RECEIVABLE_EDIT", "RECEIVABLE_VIEW", "PAYMENT_VIEW", "PAYMENT_EDIT"]
        clerk = settle().user(f, "CLERK", money)
        ledger = settle().user(f, "LEDGER", money.concat(["ACCOUNTING_POSTED_EDIT"]))
        reader = settle().user(f, "READER", ["RECEIVABLE_EDIT", "RECEIVABLE_VIEW", "PAYMENT_VIEW"])
        buyClerk = settle().user(buyer, "AP", ["PAYABLE_EDIT", "PAYABLE_VIEW"])
        buyApprover = settle().user(buyer, "APPROVE", ["INVOICE_APPROVE", "ACCOUNTING_VIEW", "PAYABLE_VIEW"])
        buyReader = settle().user(buyer, "APREAD", ["PAYABLE_VIEW"])
        buySelf = settle().user(buyer, "APSELF", ["INVOICE_APPROVE", "ACCOUNTING_VIEW", "PAYABLE_VIEW"])
        // a third internal organization, with no accounting setup, and its approver
        settle().call("create#mantle.party.Party", {partyId: outsiderOrg, partyTypeEnumId: "PtyOrganization"})
        settle().call("create#mantle.party.Organization", {partyId: outsiderOrg, organizationName: "Spec third organization"})
        settle().call("create#mantle.party.PartyRole", {partyId: outsiderOrg, roleTypeId: "OrgInternal"})
        outsider = settle().user({org: outsiderOrg}, "APPROVE", [
            "INVOICE_APPROVE",
            "ACCOUNTING_VIEW",
            "PAYABLE_VIEW",
            "PAYABLE_EDIT"
        ])
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    },
    cleanupSpec() {
        login("john.doe")
        settle().base.cleanupLocks(f.org)
        settle().base.cleanupLocks(buyer.org)
    }
})

feature("a posted payment is cancelled with the invoice it pays by a reason, its revision and posted ledger authority", {
    when() {
        const invoiceId = settle().invoice(f, "100")
        const paymentId = settle().payment(f, "40", "receivable", {forInvoiceId: invoiceId})
        // another organization's payment
        const otherPaymentId = settle().payment(buyer, "15")
        const cancel = (extra = {}) =>
            Object.assign(
                {paymentId, lastUpdatedStamp: paymentRow(paymentId).lastUpdatedStamp, changeReason: "Paid in error"},
                extra
            )
        const service = "mantle.account.PaymentServices.cancel#PaymentWithInvoices"
        login(reader)
        const readerRefused = settle().rejected(service, cancel())
        login(clerk)
        const clerkRefused = settle().rejected(service, cancel())
        login(ledger)
        const otherOrg = settle().rejected(service, {
            paymentId: otherPaymentId,
            organizationPartyId: buyer.org,
            lastUpdatedStamp: paymentRow(otherPaymentId).lastUpdatedStamp,
            changeReason: "Not ours"
        })
        const stale = settle().rejected(
            service,
            cancel({lastUpdatedStamp: Number(paymentRow(paymentId).lastUpdatedStamp) - 1000})
        )
        const noReason = settle().rejected(service, cancel({changeReason: " "}))
        const first = cancel({operationKey: "spec-mgd-cancel"})
        const cancelled = settle().call(service, first)
        const replay = settle().call(service, first)
        login("john.doe")
        return {
            readerRefused,
            clerkRefused,
            otherOrg,
            stale,
            noReason,
            cancelled,
            replay,
            payment: paymentRow(paymentId).statusId,
            invoice: row(invoiceId).statusId,
            other: paymentRow(otherPaymentId).statusId
        }
    },
    then({readerRefused, clerkRefused, otherOrg, stale, noReason, cancelled, replay, payment, invoice, other}) {
        readerRefused.includes("PERMISSION_DENIED")
        clerkRefused.includes("ACCOUNTING_POSTED_EDIT")
        otherOrg.includes("ORGANIZATION_DENIED") && other == "PmntDelivered"
        stale.includes("STALE_REVISION")
        noReason.includes("REASON_REQUIRED")
        cancelled.statusId == "PmntVoid" && cancelled.invoiceIds.length == 1
        payment == "PmntVoid" && invoice == "InvoiceCancelled"
        replay.alreadyApplied == true && replay.statusId == "PmntVoid"
    }
})

feature("a payment's form sent back as it was read saves, and its original amount from the bank is corrected", {
    when() {
        const service = "mantle.account.PaymentServices.update#Payment"
        const paymentId = settle().payment(f, "40", "receivable", {originalCurrencyAmount: "100", originalCurrencyUomId: "EUR"})
        const form = {paymentId, amount: "40.00", originalCurrencyAmount: "100.00", originalCurrencyUomId: "EUR"}
        login(clerk)
        settle().call(service, Object.assign({}, form, {paymentRefNum: "BANK-1"}))
        const saved = paymentRow(paymentId).getMap()
        settle().call(service, Object.assign({}, form, {originalCurrencyAmount: "101.50", originalCurrencyUomId: "GBP"}))
        login("john.doe")
        return {saved, corrected: paymentRow(paymentId).getMap()}
    },
    then({saved, corrected}) {
        saved.paymentRefNum == "BANK-1" && toDecimal(saved.originalCurrencyAmount).toNumber() == 100
        toDecimal(corrected.originalCurrencyAmount).toNumber() == 101.5 && corrected.originalCurrencyUomId == "GBP"
    }
})

// an invoice of the seller's to the organization, issued (posted for each organization with an accounting setup)
function intercompanyInvoice(toPartyId, extra = {}) {
    const made = settle().call(
        "create#mantle.account.invoice.Invoice",
        Object.assign(
            {
                invoiceTypeEnumId: "InvoiceSales",
                fromPartyId: f.org,
                toPartyId,
                statusId: "InvoiceInProcess",
                invoiceDate: f.timestamp,
                accountingDate: f.day,
                currencyUomId: "USD"
            },
            extra
        )
    )
    // its drafter (the invoice's contributor) and the seller's approval of its receivable book, on the one approval model
    const approvals = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceApprovals.js")
    if (extra.draftedByUserId) approvals.setDrafter(made.invoiceId, extra.draftedByUserId)
    if (extra.approvedByUserId) {
        const caller = ec.user.username
        login(extra.approvedByUserId)
        ec.artifactExecution.disableAuthz()
        approvals.approveBook({invoiceId: made.invoiceId, organizationPartyId: f.org, direction: "receivable"}, false)
        login(caller)
        ec.artifactExecution.disableAuthz()
    }
    settle().call("mantle.account.InvoiceServices.create#InvoiceItem", {
        invoiceId: made.invoiceId,
        quantity: "1",
        amount: "70",
        itemTypeEnumId: "ItemTimeEntry",
        overrideGlAccountId: "412000000",
        description: "Intercompany service"
    })
    settle().call("update#mantle.account.invoice.Invoice", {invoiceId: made.invoiceId, statusId: "InvoiceFinalized"})
    return made.invoiceId
}
feature(
    "an intercompany bill is approved by the buying organization from its seller's Finalized, keeping the seller's approval",
    {
        when() {
            // the seller's approval on the receivable, and a buyer's approver who drafted it (self-approval)
            const invoiceId = intercompanyInvoice(buyer.org, {approvedByUserId: f.users.approve, draftedByUserId: buySelf})
            const approve = key => ({
                invoiceId,
                organizationPartyId: buyer.org,
                lastUpdatedStamp: row(invoiceId).lastUpdatedStamp,
                operationKey: key
            })
            login(buyApprover)
            const can = settle().call(I + "get#InvoiceCapabilities", {invoiceId, organizationPartyId: buyer.org}).capabilities
            // the seller's own approver, on the buyer's side
            login(f.users.approve)
            const sellerClerk = settle().rejected(I + "approve#Payable", approve("spec-mgd-ic-1"))
            login(outsider)
            const thirdOrg = settle().rejected(I + "approve#Payable", approve("spec-mgd-ic-2"))
            login(buyClerk)
            const noApprove = settle().rejected(I + "approve#Payable", approve("spec-mgd-ic-3"))
            const noReceive = settle().rejected(I + "request#PayableApproval", {
                invoiceId,
                organizationPartyId: buyer.org,
                lastUpdatedStamp: row(invoiceId).lastUpdatedStamp
            })
            login(buySelf)
            const selfApproval = settle().rejected(I + "approve#Payable", approve("spec-mgd-ic-4"))
            login(buyApprover)
            const approved = settle().call(I + "approve#Payable", approve("spec-mgd-ic-5"))
            // the buyer's side reads its own approval, the seller's side the seller's
            const buyerView = settle().call(I + "get#InvoiceFinanceDetail", {invoiceId, organizationPartyId: buyer.org}).invoice
            login("john.doe")
            const sellerDetail = settle().call(I + "get#InvoiceFinanceDetail", {invoiceId, organizationPartyId: f.org})
            const sellerView = sellerDetail.invoice
            const auditRows = sellerDetail.auditRows
            // where the buying organization allows self-approval, its drafter approves and it is recorded as self-approved
            const own = intercompanyInvoice(buyer.org, {draftedByUserId: buySelf})
            const allowSelf = flag =>
                settle().call("update#mantle.ledger.config.PartyAcctgPreference", {
                    organizationPartyId: buyer.org,
                    allowAccountingSelfApproval: flag
                })
            allowSelf("Y")
            login(buySelf)
            let selfApproved
            try {
                selfApproved = settle().call(I + "approve#Payable", {
                    invoiceId: own,
                    organizationPartyId: buyer.org,
                    lastUpdatedStamp: row(own).lastUpdatedStamp
                })
            } finally {
                login("john.doe")
                allowSelf("N")
            }
            // an organization with no accounting setup: its side was not posted when the seller issued it
            const unposted = intercompanyInvoice(outsiderOrg)
            login(outsider)
            const notPosted = settle().rejected(I + "approve#Payable", {
                invoiceId: unposted,
                organizationPartyId: outsiderOrg,
                lastUpdatedStamp: row(unposted).lastUpdatedStamp
            })
            login("john.doe")
            const audit = settle().lib.rows("moqui.entity.EntityAuditLog", {
                changedEntityName: "mantle.account.invoice.InvoiceOrganization",
                pkSecondaryValue: buyer.org,
                changedFieldName: "statusId",
                pkPrimaryValue: invoiceId,
                newValueText: "InvoiceApproved"
            })
            return {
                can,
                sellerClerk,
                thirdOrg,
                noApprove,
                noReceive,
                selfApproval,
                approved,
                notPosted,
                invoice: row(invoiceId),
                audit,
                auditRows,
                buyerView,
                sellerView,
                selfApproved,
                ownRow: books.project(row(own), books.requireSide(own, buyer.org, "payable"))
            }
        },
        then({
            can,
            sellerClerk,
            thirdOrg,
            noApprove,
            noReceive,
            selfApproval,
            approved,
            notPosted,
            invoice,
            audit,
            auditRows,
            buyerView,
            sellerView,
            selfApproved,
            ownRow
        }) {
            can.intercompanyBill == true && can.canApprove == true && can.canReceive == false
            sellerClerk.includes("ORGANIZATION_DENIED")
            thirdOrg.includes("ORGANIZATION_DENIED")
            noApprove.includes("PERMISSION_DENIED")
            noReceive.includes("STATE_TRANSITION_INVALID")
            selfApproval.includes("SELF_APPROVAL_DENIED")
            approved.statusId == "InvoiceApproved" && invoice.statusId == "InvoiceFinalized"
            sellerView.statusId == "InvoiceFinalized" && sellerView.isSelfApproved == "N"
            buyerView.statusId == "InvoiceApproved" && buyerView.isSelfApproved == "N"
            approved.isSelfApproved == "N"
            buyerView.approvedByUserId == buyApprover && sellerView.approvedByUserId == f.users.approve
            selfApproved.isSelfApproved == "Y" && ownRow.isSelfApproved == "Y" && ownRow.approvedByUserId == buySelf
            audit.some(log => log.changedByUserId == buyApprover)
            auditRows.some(log => log.newValueText == "InvoiceFinalized" && log.pkSecondaryValue == f.org)
            !auditRows.some(log => log.pkSecondaryValue == buyer.org)
            notPosted.includes("INTERCOMPANY_NOT_POSTED")
        }
    }
)

feature("the legacy invoice edits check the side's permission and organization, and refuse a posted invoice", {
    when() {
        const draft = settle().base.draft(f)
        const header = (user, extra = {}) => {
            login(user)
            return settle().rejected(
                I + "update#Invoice",
                Object.assign(
                    {invoiceId: draft.invoiceId, description: "Edited", lastUpdatedStamp: row(draft.invoiceId).lastUpdatedStamp},
                    extra
                )
            )
        }
        const nonHolder = header(f.users.read)
        // a receivables clerk of another organization
        const otherOrg = header(buyer.users.ar)
        const holder = header(f.users.ar)
        const contributed = settle().lib.rows("mantle.approval.ApprovalContributor", {recordId: draft.invoiceId}).map(entry => entry.userId)
        // a line added and removed: refused to a non-holder and to another organization's clerk, done by the holder
        const line = (user, verb, extra) => {
            login(user)
            return settle().rejected(I + verb + "#InvoiceItem", Object.assign({invoiceId: draft.invoiceId}, extra))
        }
        const newLine = {itemTypeEnumId: "ItemTimeEntry", quantity: "1", amount: "5", description: "Extra"}
        const addNonHolder = line(f.users.read, "create", newLine)
        const addOtherOrg = line(buyer.users.ar, "create", newLine)
        const added = line(f.users.ar, "create", newLine)
        const extra = settle().lib.rows("mantle.account.invoice.InvoiceItem", {
            invoiceId: draft.invoiceId,
            description: "Extra"
        })[0]
        const removeKey = {invoiceItemSeqId: extra?.invoiceItemSeqId}
        const removeNonHolder = line(f.users.read, "delete", removeKey)
        const removeOtherOrg = line(buyer.users.ar, "delete", removeKey)
        const removed = line(f.users.ar, "delete", removeKey)
        const lineLeft = settle().lib.rows("mantle.account.invoice.InvoiceItem", {
            invoiceId: draft.invoiceId,
            description: "Extra"
        })
        // an issued, posted invoice cannot be put back into draft through a private status or have its price changed
        const posted = settle().invoice(f, "70")
        const forged = settle().rejected("update#mantle.account.invoice.Invoice", {invoiceId: posted, statusId: "InvoiceReceived"})
        const postedItem = settle().lib.rows("mantle.account.invoice.InvoiceItem", {invoiceId: posted})[0]
        login(f.users.ar)
        const postedLine = settle().rejected(I + "update#InvoiceItem", {
            invoiceId: posted,
            invoiceItemSeqId: postedItem.invoiceItemSeqId,
            amount: "700",
            lastUpdatedStamp: postedItem.lastUpdatedStamp
        })
        const postedAdd = settle().rejected(I + "create#InvoiceItem", Object.assign({invoiceId: posted}, newLine))
        // a call with no user (a job, a load) is the system's: the posting check passes it, and the status rule answers
        logout()
        const wasDisabled = ec.artifactExecution.disableAuthz()
        const systemAdd = settle().rejected(
            I + "create#InvoiceItem",
            Object.assign({invoiceId: posted}, newLine, {description: "System"})
        )
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
        login(f.users.ar)
        // an issued invoice's line and an unlinked credit of it: another organization's clerk and a non-holder refused
        const issued = settle().invoice(f, "40")
        const issuedLine = settle().lib.rows("mantle.account.invoice.InvoiceItem", {invoiceId: issued})[0]
        const closedEdit = user => {
            login(user)
            return settle().rejected(I + "update#InvoiceItemClosed", {
                invoiceId: issued,
                invoiceItemSeqId: issuedLine.invoiceItemSeqId,
                description: "Renamed"
            })
        }
        const closedOtherOrg = closedEdit(buyer.users.ar)
        const closedHolder = closedEdit(f.users.ar)
        const credit = user => {
            login(user)
            return settle().rejected(I + "create#InvoiceCreditMemo", {originalInvoiceId: issued, amount: "5"})
        }
        const creditOtherOrg = credit(buyer.users.ar)
        const creditNonHolder = credit(f.users.read)
        login(f.users.ar)
        const basic = settle().call(I + "get#InvoiceBasicInfo", {invoiceId: posted, activeOrgId: f.org})
        login("john.doe")
        return {
            nonHolder,
            otherOrg,
            holder,
            contributed,
            forged,
            postedLine,
            postedAdd,
            systemAdd,
            closedOtherOrg,
            closedHolder,
            creditOtherOrg,
            creditNonHolder,
            editable: basic.invoiceEditable,
            after: row(draft.invoiceId),
            addNonHolder,
            addOtherOrg,
            added,
            removeNonHolder,
            removeOtherOrg,
            removed,
            lineLeft
        }
    },
    then({
        nonHolder,
        otherOrg,
        holder,
        contributed,
        forged,
        postedLine,
        postedAdd,
        systemAdd,
        closedOtherOrg,
        closedHolder,
        creditOtherOrg,
        creditNonHolder,
        editable,
        after,
        addNonHolder,
        addOtherOrg,
        added,
        removeNonHolder,
        removeOtherOrg,
        removed,
        lineLeft
    }) {
        addNonHolder.includes("PERMISSION_DENIED") && addOtherOrg.includes("ORGANIZATION_DENIED") && added == ""
        removeNonHolder.includes("PERMISSION_DENIED") && removeOtherOrg.includes("ORGANIZATION_DENIED") && removed == ""
        lineLeft.length == 0
        forged.includes("STATE_TRANSITION_INVALID")
        postedAdd.includes("INVOICE_POSTED")
        !systemAdd.includes("INVOICE_POSTED") && systemAdd.includes("not in a status that allows change")
        closedOtherOrg.includes("ORGANIZATION_DENIED") && closedHolder == ""
        creditOtherOrg.includes("ORGANIZATION_DENIED") && creditNonHolder.includes("PERMISSION_DENIED")
        nonHolder.includes("PERMISSION_DENIED")
        otherOrg.includes("ORGANIZATION_DENIED")
        holder == "" && after.description == "Edited"
        contributed.includes(f.users.ar)
        postedLine.includes("INVOICE_POSTED")
        editable == false
    }
})

feature(
    "a payment with no open invoice is cancelled alone; another organization's invoice and a reconciled payment are refused",
    {
        when() {
            const service = "mantle.account.PaymentServices.cancel#PaymentWithInvoices"
            const cancel = (paymentId, key) => ({
                paymentId,
                organizationPartyId: f.org,
                lastUpdatedStamp: paymentRow(paymentId).lastUpdatedStamp,
                changeReason: "Not owed",
                operationKey: key
            })
            const alone = settle().payment(f, "25", "receivable", {statusId: "PmntPromised"})
            const otherInvoice = settle().invoice(buyer, "30")
            const forOther = settle().payment(f, "30", "receivable", {forInvoiceId: otherInvoice})
            const reconciled = settle().payment(f, "35")
            ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
                .setLeg({paymentId: reconciled, organizationPartyId:f.org, reconcileStatusId: "PmtrRec"})
            login(ledger)
            const cancelled = settle().call(service, cancel(alone, "spec-mgd-alone"))
            const otherRefused = settle().rejected(service, cancel(forOther, "spec-mgd-other"))
            const reconciledRefused = settle().rejected(service, cancel(reconciled, "spec-mgd-rec"))
            login("john.doe")
            return {
                cancelled,
                otherRefused,
                reconciledRefused,
                other: row(otherInvoice).statusId,
                forOther: paymentRow(forOther).statusId,
                reconciled: paymentRow(reconciled).statusId
            }
        },
        then({cancelled, otherRefused, reconciledRefused, other, forOther, reconciled}) {
            cancelled.statusId == "PmntCancelled" && cancelled.invoiceIds.length == 0
            otherRefused.includes("ORGANIZATION_DENIED") && other == "InvoiceFinalized" && forOther == "PmntDelivered"
            reconciledRefused.includes("PAYMENT_RECONCILED") && reconciled == "PmntDelivered"
        }
    }
)

feature("a clerk of the organization divides a draft's line over facilities and parties, and changes and removes a part", {
    when() {
        const {invoiceId} = settle().base.draft(f)
        const D = "mantle.account.invoice.InvoiceItemDetail"
        const lines = settle().lib.rows("mantle.account.invoice.InvoiceItem", {invoiceId})
        const itemKey = {invoiceId, invoiceItemSeqId: lines[0].invoiceItemSeqId}
        settle().call("create#mantle.facility.Facility", {facilityId: "SPEC_MGD_FAC", facilityName: "Spec split", ownerPartyId: f.org})
        login(f.users.ar)
        const add = extra => settle().call(I + "create#InvoiceItemDetail", Object.assign({}, itemKey, extra)).invoiceItemDetailId
        const party = add({partyId: f.org, quantity: "0.25"})
        const facility = add({facilityId: "SPEC_MGD_FAC", quantity: "0.5"})
        // a row of the add form left with no quantity
        const none = add({partyId: buyer.org, createNoQuantity: false})
        settle().call(I + "update#InvoiceItemDetail", {invoiceItemDetailId: party, quantity: "0.75"})
        const changed = settle().lib.one(D, {invoiceItemDetailId: party})
        settle().call(I + "delete#InvoiceItemDetail", {invoiceItemDetailId: facility})
        const contributors = settle().lib.rows("mantle.approval.ApprovalContributor", {recordId: invoiceId}).map(entry => entry.userId)
        login("john.doe")
        return {itemKey, party, none, changed, contributors, left: settle().lib.rows(D, itemKey)}
    },
    then({itemKey, party, none, changed, contributors, left}) {
        none == null
        toDecimal(changed.quantity).toNumber() == 0.75 && changed.partyId == f.org
        changed.invoiceId == itemKey.invoiceId && changed.invoiceItemSeqId == itemKey.invoiceItemSeqId
        left.length == 1 && left[0].invoiceItemDetailId == party
        contributors.includes(f.users.ar)
    }
})

feature("a clerk of the invoice's side reverses its draft: the parties swapped, the amounts negated", {
    when() {
        const {invoiceId} = settle().base.draft(f)
        const amounts = () =>
            settle().lib.rows("mantle.account.invoice.InvoiceItem", {invoiceId}).map(line => toDecimal(line.amount).toNumber())
        const before = row(invoiceId), amountsBefore = amounts()
        login(f.users.ar)
        settle().call(I + "reverse#Invoice", {invoiceId, organizationPartyId: f.org})
        login("john.doe")
        return {before, after: row(invoiceId), amountsBefore, amountsAfter: amounts()}
    },
    then({before, after, amountsBefore, amountsAfter}) {
        before.statusId == "InvoiceInProcess" && after.statusId == "InvoiceIncoming"
        after.fromPartyId == before.toPartyId && after.toPartyId == before.fromPartyId
        amountsAfter.join() == amountsBefore.map(amount => -amount).join()
    }
})

feature("a clerk with payment edit moves the balance of the organization's stored-value account, and a reader of payments does not", {
    when() {
        const F = "mantle.account.FinancialAccountServices."
        const {finAccountId} = settle().call(F + "create#FinancialAccount", {
            finAccountTypeId: "CustomerCredit",
            finAccountName: "Spec store credit",
            organizationPartyId: f.org,
            ownerPartyId: f.customer,
            currencyUomId: "USD"
        })
        login(clerk)
        settle().call(F + "deposit#FinancialAccount", {finAccountId, amount: "50"})
        settle().call(F + "withdraw#FinancialAccount", {finAccountId, amount: "15"})
        settle().call(F + "adjust#FinancialAccount", {finAccountId, amount: "5", comments: "Goodwill"})
        const {finAccountAuthId} = settle().call(F + "authorize#FinancialAccount", {finAccountId, amount: "10"})
        settle().call(F + "expire#FinancialAccountAuth", {finAccountAuthId})
        login(reader)
        const byReader = settle().rejected(F + "adjust#FinancialAccount", {finAccountId, amount: "5"})
        login("john.doe")
        return {byReader, account: settle().lib.one("mantle.account.financial.FinancialAccount", {finAccountId})}
    },
    then({byReader, account}) {
        toDecimal(account.actualBalance).toNumber() == 40
        byReader.includes("PERMISSION_DENIED")
    }
})

feature("a receivables clerk applies a receipt to an invoice, and one with payment edit un-applies it", {
    when() {
        const P = "mantle.account.PaymentServices."
        const invoiceId = settle().invoice(f, "100"), paymentId = settle().payment(f, "60")
        const unpaid = () => toDecimal(row(invoiceId).unpaidTotal).toNumber()
        login(reader)
        const {paymentApplicationId, amountApplied} = settle().call(P + "apply#InvoicePayment", {paymentId, invoiceId})
        const applied = unpaid()
        const undone = settle().rejected(P + "unapply#PaymentApplication", {paymentApplicationId})
        login(clerk)
        settle().call(P + "unapply#PaymentApplication", {paymentApplicationId})
        login("john.doe")
        return {undone, amountApplied, applied, after: unpaid()}
    },
    then({undone, amountApplied, applied, after}) {
        undone.includes("PERMISSION_DENIED")
        toDecimal(amountApplied).toNumber() == 60 && applied == 40 && after == 100
    }
})

feature("a payroll payment is applied by a payments clerk who sees payroll, and is not available to one who does not", {
    when() {
        const apply = "mantle.account.PaymentServices.apply#InvoicePayment"
        const payrollClerk = settle().user(f, "PAYROLL", ["PAYMENT_VIEW", "PAYMENT_EDIT", "RECEIVABLE_VIEW", "PAYROLL_VIEW"])
        const invoiceId = settle().invoice(f, "100"), paymentId = settle().payment(f, "60")
        settle().call("update#mantle.account.payment.Payment", {paymentId, payrollOrigin: "Y"})
        login(clerk)
        const unseen = settle().rejected(apply, {paymentId, invoiceId})
        login(payrollClerk)
        const {amountApplied} = settle().call(apply, {paymentId, invoiceId})
        login("john.doe")
        return {unseen, amountApplied}
    },
    then({unseen, amountApplied}) {
        unseen.includes("PAYMENT_UNAVAILABLE")
        toDecimal(amountApplied).toNumber() == 60
    }
})

feature("a payment and an invoice left without their posting are posted by who edits them, or by who posts to the ledger", {
    when() {
        const post = {payment: "mantle.ledger.PaymentAutoPostServices.post#Payment", invoice: "mantle.ledger.InvoiceAutoPostServices.post#Invoice",
            application: "mantle.ledger.PaymentAutoPostServices.post#PaymentApplication"}
        const poster = settle().user(f, "POSTER", ["ACCOUNTING_GL_POST", "ACCOUNTING_VIEW"])
        const posted = key =>
            settle().lib.rows("mantle.ledger.transaction.AcctgTrans", {...key, isPosted: "Y"})
                .filter(tx => !tx.reversedByAcctgTransId && !tx.reverseOfAcctgTransId).length
        // a delivered receipt and an issued invoice whose postings were reversed
        const payment = () => {
            const paymentId = settle().payment(f, "20")
            settle().call("mantle.ledger.PaymentAutoPostServices.revert#PaymentPost", {paymentId})
            return paymentId
        }
        const invoice = () => {
            const invoiceId = settle().invoice(f, "20")
            settle().call("mantle.ledger.InvoiceAutoPostServices.revert#InvoicePost", {invoiceId})
            return invoiceId
        }
        const ids = {clerk: [payment(), invoice()], poster: [payment(), invoice()]}
        const {paymentApplicationId} = settle().call("mantle.account.PaymentServices.apply#InvoicePayment", {paymentId: settle().payment(f, "20"), invoiceId: settle().invoice(f, "20")})
        const before = posted({paymentId: ids.clerk[0]}) + posted({invoiceId: ids.clerk[1]})
        login(reader)
        const byReader = settle().rejected(post.payment, {paymentId: ids.clerk[0]})
        const applicationByReader = settle().rejected(post.application, {paymentApplicationId})
        login(clerk)
        const oneSide = [settle().rejected(post.payment, {paymentId: ids.clerk[0], bookSide: "to"}),
            settle().rejected(post.invoice, {invoiceId: ids.clerk[1], bookSide: "from"})]
        settle().call(post.application, {paymentApplicationId})
        for (const [username, [paymentId, invoiceId]] of [[clerk, ids.clerk], [poster, ids.poster]]) {
            login(username)
            settle().call(post.payment, {paymentId})
            settle().call(post.invoice, {invoiceId})
        }
        // one that is not delivered posts by its delivery
        login("john.doe")
        const promisedId = settle().payment(f, "20", "receivable", {statusId: "PmntPromised"})
        login(clerk)
        const promised = [settle().rejected(post.payment, {paymentId: promisedId}), posted({paymentId: promisedId})]
        login("john.doe")
        return {before, byReader, applicationByReader, oneSide, promised, counts: Object.values(ids).flatMap(([paymentId, invoiceId]) => [posted({paymentId}), posted({invoiceId})])}
    },
    then({before, byReader, applicationByReader, oneSide, promised, counts}) {
        before == 0
        byReader.includes("PERMISSION_DENIED") && applicationByReader.includes("PERMISSION_DENIED")
        oneSide.every(refusal => refusal.includes("BOOK_SIDE_DENIED"))
        counts == [1, 1, 1, 1]
        promised[0].includes("PAYMENT_STATE_INVALID") && promised[1] == 0
    }
})

feature("a clerk sends an invoice's promised receipt: delivered with its reference, and applied", {
    when() {
        const invoiceId = settle().invoice(f, "100")
        const paymentId = settle().payment(f, "30", "receivable", {statusId: "PmntPromised"})
        login(clerk)
        const sent = settle().call("mantle.account.PaymentServices.send#PromisedPayment", {paymentId, invoiceId, paymentRefNum: "SPEC-RCPT"})
        login("john.doe")
        return {sent, payment: paymentRow(paymentId)}
    },
    then({sent, payment}) {
        toDecimal(sent.amountApplied).toNumber() == 30
        payment.statusId == "PmntDelivered" && payment.paymentRefNum == "SPEC-RCPT"
    }
})

feature("a settlement dated in a closed period is refused", {
    when() {
        const lib = settle().lib
        const invoiceId = settle().invoice(f, "20")
        const paymentId = settle().payment(f, "20")
        const k = settle().key
        // a period's thruDate is its last day, which is in it
        const {todayOf, calendarDateText: day} = lib.policy.lib
        const today = todayOf(f.org)
        const year = lib
            .rows("mantle.party.time.TimePeriod", {partyId: f.org, timePeriodTypeId: "FiscalYear"})
            .find(row => day(row.fromDate) <= today && day(row.thruDate) >= today)
        lib.call("update#mantle.party.time.TimePeriod", {timePeriodId: year.timePeriodId, isClosed: "Y"})
        let refused = ""
        try {
            settle().review(f, [{sourceKey: k("payment", paymentId), targetKey: k("invoice", invoiceId), amount: "20"}])
        } catch (error) {
            refused = String(error.message || error)
        } finally {
            ec.message.clearErrors()
            lib.call("update#mantle.party.time.TimePeriod", {timePeriodId: year.timePeriodId, isClosed: "N"})
        }
        return {refused}
    },
    then({refused}) {
        refused.includes("PERIOD_CLOSED")
    }
})

// SEC-BOS-127: an issued supplier credit without an approver counts against the same bill's write-off tolerance.
feature("a supplier credit consumes the buyer's write-off tolerance", {
    when() {
        const h = settle()
        const original = h.invoice(f, "10", "payable")
        const tolerance = value =>
            h.call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: f.org, settings: {writeOffToleranceAmount: value}, changeReason: "Spec tolerance"})
        tolerance("4")
        try {
            h.call("create#mantle.account.invoice.Invoice", {
                invoiceTypeEnumId: "InvoiceCreditMemo",
                creditForInvoiceId: original,
                fromPartyId: f.org,
                toPartyId: f.customer,
                statusId: "InvoiceFinalized",
                invoiceTotal: "3",
                currencyUomId: "USD"
            })
            const within = h.lib.writeOffTolerated(f.org, "1", "USD", original)
            const above = h.lib.writeOffTolerated(f.org, "2", "USD", original)
            return {within, above}
        } finally {
            tolerance(null)
        }
    },
    then({within, above}) {
        within == true && above == false
    }
})
