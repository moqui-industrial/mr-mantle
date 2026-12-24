// One receipt settles another seller's invoice without a bank leg at the second seller.
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const books = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
const transaction = "mantle.ledger.transaction.AcctgTrans"
const application = "mantle.account.payment.PaymentApplication"
const auto = "mantle.ledger.PaymentAutoPostServices."
const service = "mantle.account.PaymentServices."
const order = "mantle.order.OrderServices."
let lead, seller
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        lead = helper().fixtures("GROUP_LEAD")
        seller = helper().fixtures("GROUP_SELL")
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanupSpec() {
        for (const org of [lead?.org, seller?.org]) if (org) helper().base.cleanupLocks(org)
    }
})
function receipt(customerPartyId = lead.customer, currencyUomId = "USD") {
    const h = helper()
    const a = h.call(order + "create#Order", {vendorPartyId: lead.org, customerPartyId, currencyUomId})
    const b = h.call(order + "create#OrderPart", {orderId: a.orderId, vendorPartyId: seller.org, customerPartyId})
    for (const [o, grandTotal] of [
        [a, "10"],
        [b, "20"]
    ])
        h.call("update#mantle.order.OrderHeader", {orderId: o.orderId, grandTotal})
    const paymentId = h.payment(lead, "30", "receivable", {
        orderId: a.orderId,
        isGroupPayment: "Y",
        fromPartyId: customerPartyId,
        amountUomId: currencyUomId
    })
    const invoiceId = h.invoice(seller, "20", "receivable", {toPartyId: customerPartyId, currencyUomId})
    const {orderItemSeqId} = h.call("create#mantle.order.OrderItem", {
        orderId: b.orderId,
        orderPartSeqId: b.orderPartSeqId,
        itemTypeEnumId: "ItemTimeEntry",
        quantity: "1",
        unitAmount: "20"
    })
    const {invoiceItemSeqId} = h.lib.one("mantle.account.invoice.InvoiceItem", {invoiceId})
    h.call("create#mantle.order.OrderItemBilling", {
        orderId: b.orderId,
        orderItemSeqId,
        invoiceId,
        invoiceItemSeqId,
        quantity: "1",
        amount: "20"
    })
    return {paymentId, invoiceId, orderId: b.orderId, orderPartSeqId: b.orderPartSeqId}
}
feature("a sibling invoice has one application, two matching balances and a single reversal in each book", {
    when() {
        const h = helper(),
            p = receipt()
        const {paymentId, invoiceId, orderId} = p
        const forged = h.rejected("create#" + application, {
            paymentId,
            invoiceId,
            amountApplied: "10",
            sellerOrderId: orderId,
            sellerOrganizationPartyId: seller.org
        })
        const unrelated = h.invoice(seller, "10", "receivable", {toPartyId: lead.customer})
        const refused = h.rejected(service + "apply#InvoicePayment", {paymentId, invoiceId: unrelated})
        const applied = h.call(service + "apply#OrderPaymentsToInvoice", p)
        const paymentApplicationId = applied.paymentApplicationIdByPaymentId[paymentId]
        const key = {paymentApplicationId}
        h.call(auto + "post#PaymentApplication", key)
        const original = h.lib.rows(transaction, key)
        const entries = original.flatMap(tx =>
            h.lib
                .rows(transaction + "Entry", {acctgTransId: tx.acctgTransId})
                .map(entry => [tx.organizationPartyId, entry.glAccountId, entry.debitCreditFlag, String(entry.amount)].join("/"))
        )
        const sides = books().forPayment(paymentId),
            legs = books().legs(paymentId)
        const remaining = h.call(service + "get#PaymentTotals", {paymentId}).unappliedTotal
        for (let i = 0; i < 2; i++) h.call(service + "unapply#PaymentApplication", key)
        const app = h.lib.one(application, key)
        const history = h.lib.rows(transaction, key)
        const restored = h.call(service + "get#PaymentTotals", {paymentId}).unappliedTotal
        return {forged, refused, original, entries, sides, legs, remaining, app, orderId, history, restored}
    },
    then({forged, refused, original, entries, sides, legs, remaining, app, orderId, history, restored}) {
        forged.includes("GROUP_PAYMENT_UNAVAILABLE") && refused.includes("GROUP_PAYMENT_UNAVAILABLE")
        original.length == 2
        entries.some(e => e.startsWith(lead.org + "/217000000/C/20"))
        entries.some(e => e.startsWith(seller.org + "/127000000/D/20"))
        sides.length == 2 && sides.some(s => s.organizationPartyId === seller.org)
        legs.length == 1 && legs[0].organizationPartyId === lead.org
        toDecimal(remaining).eq(10) && toDecimal(restored).eq(30)
        app.sellerOrderId == orderId && app.sellerOrganizationPartyId == seller.org
        history.length == 4 && history.filter(row => row.reverseOfAcctgTransId).length == 2
    }
})
feature("a cashier in only the collecting organization cannot apply its cash to another seller", {
    when() {
        const p = receipt()
        const payment = helper().lib.one("mantle.account.payment.Payment", {paymentId: p.paymentId})
        const bills = () => ec.resource.script("component://mr-mantle/service/mantle/account/GroupPayment.js").billings(payment)
        login(lead.users.treasury)
        const rejected = helper().rejected(service + "apply#InvoicePayment", p)
        const hidden = bills().length
        login("john.doe")
        const visible = Array.from(bills()).some(row => row.invoiceId === p.invoiceId)
        return {rejected, hidden, visible, count: helper().lib.rows(application, {paymentId: p.paymentId}).length}
    },
    then({rejected, hidden, visible, count}) {
        rejected.includes("GROUP_PAYMENT_UNAVAILABLE")
        count == 0
        hidden == 0 && visible
    }
})
feature("an internal customer keeps its own application and a partial set must be repaired before undo", {
    when() {
        const h = helper()
        const buyer = h.fixtures("GROUP_BUY")
        const {paymentId, invoiceId} = receipt(buyer.org)
        ec.resource
            .script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
            .set({invoiceId, organizationPartyId: buyer.org, direction: "payable", statusId: "InvoiceApproved"})
        const {paymentApplicationId} = h.call(service + "apply#InvoicePayment", {paymentId, invoiceId})
        const key = {paymentApplicationId}
        // the buyer's own book holds all it paid, whichever seller billed it
        const bought = h.lib.rows("mantle.account.payment.PaymentOrgApplicationSummary", {paymentId, direction: "payable"})
        const originals = h.lib.rows(transaction, key)
        const missingId = originals.find(tx => tx.organizationPartyId === seller.org).acctgTransId
        const ledger = "mantle.ledger.LedgerServices."
        h.call(ledger + "unpost#AcctgTrans", {acctgTransId: missingId})
        h.call(ledger + "delete#AcctgTrans", {acctgTransId: missingId})
        const refused = h.rejected(service + "unapply#PaymentApplication", key)
        for (let i = 0; i < 2; i++) h.call(auto + "post#PaymentApplication", key)
        const repaired = h.lib.rows(transaction, key)
        h.call(service + "unapply#PaymentApplication", key)
        const reversals = h.lib.rows(transaction, key).filter(tx => tx.reverseOfAcctgTransId)
        h.base.cleanupLocks(buyer.org)
        return {refused, repaired, reversals, buyer, bought}
    },
    then({refused, repaired, reversals, buyer, bought}) {
        bought.length === 1 && bought[0].organizationPartyId === buyer.org && toDecimal(bought[0].amountApplied).eq(20)
        refused.includes("POSTING_INCOMPLETE")
        repaired.length == 3 &&
            repaired.some(tx => tx.organizationPartyId === buyer.org && tx.acctgTransTypeEnumId === "AttOutgoingPaymentAp")
        reversals.length == 3
    }
})
feature("the collecting book and billing book value a new intercompany balance in their own currencies", {
    when() {
        const h = helper(),
            rates = []
        const pref = "update#mantle.ledger.config.PartyAcctgPreference"
        h.call(pref, {organizationPartyId: seller.org, baseCurrencyUomId: "EUR"})
        try {
            for (const [toUomId, conversionFactor] of [
                ["USD", "1.2"],
                ["EUR", "0.8"]
            ])
                rates.push(
                    h.call("create#moqui.basic.UomConversion", {
                        uomId: "NZD",
                        toUomId,
                        conversionFactor,
                        conversionOffset: 0,
                        fromDate: new Date(Number(ec.user.nowTimestamp) - 86400000),
                        rateSource: "Spec group payment"
                    }).uomConversionId
                )
            const {paymentId, invoiceId} = receipt(lead.customer, "NZD")
            const {paymentApplicationId} = h.call(service + "apply#InvoicePayment", {paymentId, invoiceId})
            const postings = h.lib.rows(transaction, {paymentApplicationId})
            const lines = postings.flatMap(tx => h.lib.rows(transaction + "Entry", {acctgTransId: tx.acctgTransId}))
            return {postings, lines}
        } finally {
            h.call(pref, {organizationPartyId: seller.org, baseCurrencyUomId: "USD"})
            for (const uomConversionId of rates) h.call("delete#moqui.basic.UomConversion", {uomConversionId})
        }
    },
    then({postings, lines}) {
        postings.some(tx => tx.organizationPartyId === lead.org && tx.amountUomId === "USD")
        postings.some(tx => tx.organizationPartyId === seller.org && tx.amountUomId === "EUR")
        lines.some(e => e.glAccountId === "217000000" && toDecimal(e.amount).eq(24))
        lines.some(e => e.glAccountId === "127000000" && toDecimal(e.amount).eq(16))
    }
})
feature("cancelling one seller's invoice with its payments keeps the shared payment for the other seller", {
    when() {
        const h = helper(),
            p = receipt()
        const {paymentId, invoiceId} = p
        h.call(service + "apply#OrderPaymentsToInvoice", p)
        const refused = h.rejected(service + "cancel#PaymentAndInvoices", {paymentId})
        const invoice = h.lib.one("mantle.account.invoice.Invoice", {invoiceId})
        h.call("mantle.account.InvoiceServices.change#InvoiceState", {
            invoiceId,
            organizationPartyId: seller.org,
            action: "cancelWithPayments",
            lastUpdatedStamp: invoice.lastUpdatedStamp,
            changeReason: "Billed in error"
        })
        const payment = h.lib.one("mantle.account.payment.Payment", {paymentId})
        const apps = h.lib.rows(application, {paymentId, invoiceId})
        const unapplied = h.call(service + "get#PaymentTotals", {paymentId}).unappliedTotal
        return {refused, payment, apps, unapplied}
    },
    then({refused, payment, apps, unapplied}) {
        refused.includes("GROUP_PAYMENT_APPLIED")
        !["PmntVoid", "PmntCancelled"].includes(payment.statusId)
        apps.length == 1 && toDecimal(apps[0].amountApplied ?? 0).isZero()
        toDecimal(unapplied).eq(30)
    }
})
feature("a supplier bill reconciles in its payable book with the book's approval, not the shared issue status", {
    when() {
        const h = helper()
        const invoiceId = h.invoice(seller, "25", "payable")
        const rows = Array.from(ec.entity.find("mantle.account.invoice.InvoiceOrgGlImpactSummary")
            .condition({invoiceId, organizationPartyId: seller.org, direction: "payable"})
            .selectField("invoiceId,statusId,sharedStatusId,itemsTotal").list())
        return {rows}
    },
    then({rows}) {
        rows.length >= 1
        rows.every(row => row.statusId == "InvoiceApproved" && row.sharedStatusId != "InvoiceApproved")
    }
})
feature("the workflow of a shared payment ends with its call, and a later direct write or apply is refused", {
    when() {
        const h = helper(),
            p = receipt()
        const {paymentId, invoiceId, orderId} = p
        const shipmentId = h.call("create#mantle.shipment.Shipment", {
            shipmentTypeEnumId: "ShpTpOutgoing",
            statusId: "ShipShipped",
            fromPartyId: seller.org,
            toPartyId: lead.customer
        }).shipmentId
        const bill = h.lib.rows("mantle.order.OrderItemBilling", {invoiceId})[0]
        // the shipment has another line of the order: what it bills is a charge added after its goods were
        const {orderPartSeqId} = h.lib.one("mantle.order.OrderItem", {orderId, orderItemSeqId: bill.orderItemSeqId})
        const {orderItemSeqId} = h.call("create#mantle.order.OrderItem", {orderId, orderPartSeqId, productId: "DEMO_1_1",
            itemTypeEnumId: "ItemProduct", quantity: "1", unitAmount: "0"})
        h.call("create#mantle.shipment.ShipmentItem", {shipmentId, productId: "DEMO_1_1", quantity: "1"})
        h.call("create#mantle.shipment.ShipmentItemSource", {shipmentId, productId: "DEMO_1_1", orderId, orderItemSeqId, quantity: "1"})
        h.call("update#mantle.order.OrderItemBilling", {orderItemBillingId: bill.orderItemBillingId, shipmentId})
        const group = ec.resource.script("component://mr-mantle/service/mantle/account/GroupPayment.js")
        const apps = () => h.lib.rows(application, {paymentId, invoiceId})
        // the seller's clerk has no payment permission and no place in the collecting organization
        login(seller.users.ar)
        const before = h.rejected(service + "apply#OrderPaymentsToInvoice", p)
        // another shipment's number gives nothing
        let other = ""
        try {
            ec.transaction.runRequireNew(null, "Other shipment", () => group.applyShipment({...p, shipmentId: "NO_SHIPMENT"}))
        } catch (error) {
            other = error.message
            ec.message.clearErrors()
        }
        ec.transaction.runUseOrBegin(null, "Invoice shipment", () => group.applyShipment({...p, shipmentId}))
        const shipped = apps()
        const posted = h.lib.rows(transaction, {paymentApplicationId: shipped[0]?.paymentApplicationId})
        login("john.doe")
        const {paymentApplicationId, sellerOrderId, sellerOrganizationPartyId} = shipped[0]
        const zeroed = h.rejected("update#" + application, {paymentApplicationId, amountApplied: "0"})
        h.call(service + "unapply#PaymentApplication", {paymentApplicationId})
        const forged = h.rejected("create#" + application, {
            paymentId, invoiceId, amountApplied: "20", sellerOrderId, sellerOrganizationPartyId
        })
        login(seller.users.ar)
        const after = h.rejected(service + "apply#OrderPaymentsToInvoice", p)
        return {before, other, shipped, posted, zeroed, forged, after, count: apps().length}
    },
    then({before, other, shipped, posted, zeroed, forged, after, count}) {
        [before, other, zeroed, forged, after].every(text => text.includes("GROUP_PAYMENT_UNAVAILABLE"))
        shipped.length === 1 && toDecimal(shipped[0].amountApplied).eq(20)
        posted.length === 2 && posted.every(tx => tx.isPosted === "Y")
        count === 1
    }
})
feature("a shared payment reconciles in each seller's book, and a missing posting shows in that seller's alone", {
    when() {
        const h = helper(),
            p = receipt()
        const {paymentId, invoiceId} = p
        const {paymentApplicationId} = h.call(service + "apply#InvoicePayment", {paymentId, invoiceId})
        const differences = org => {
            const view = Array.from(
                ec.entity.find("mantle.account.payment.PaymentOrgGlImpactSummary")
                    .condition({paymentId, organizationPartyId: org, direction: "receivable"})
                    .condition("debitGlAccountClassEnumId", "ACCOUNTS_RECEIVABLE")
                    .condition("creditGlAccountClassEnumId", "ACCOUNTS_RECEIVABLE")
                    // the fixtures' noon, not now: a run before noon would leave today's application out
                    .condition("appliedDate", "less-equals", lead.timestamp)
                    .selectField("paymentId,amountApplied,debitMinusCredit,creditMinusDebit").list()
            )
            const period = h.lib.find("mantle.party.time.TimePeriod", {partyId: org, timePeriodTypeId: "FiscalMonth"})
                .condition("fromDate", "less-equals", lead.day).condition("thruDate", "greater-equals", lead.day).list()[0]
            const report = h.call("mantle.ledger.LedgerReportServices.run#InvoiceReconciliation", {
                organizationPartyId: org, timePeriodId: period.timePeriodId
            })
            return {
                rows: view.map(row => [toDecimal(row.amountApplied).toNumber(), toDecimal(row.creditMinusDebit).toNumber()].join("/")),
                report: report.reportRows.filter(row => row.check === "paymentVsGl" && row.sourceId === paymentId)
                    .map(row => [row.documentAmount, row.glAmount].map(value => toDecimal(value).toNumber()).join("/"))
            }
        }
        const collecting = differences(lead.org),
            billing = differences(seller.org)
        const {acctgTransId} = h.lib.rows(transaction, {paymentApplicationId}).find(tx => tx.organizationPartyId === seller.org)
        h.call("mantle.ledger.LedgerServices.unpost#AcctgTrans", {acctgTransId})
        h.call("mantle.ledger.LedgerServices.delete#AcctgTrans", {acctgTransId})
        return {collecting, billing, missing: {collecting: differences(lead.org), billing: differences(seller.org)}}
    },
    then({collecting, billing, missing}) {
        collecting.rows.join() === "0/0" && collecting.report.length === 0
        billing.rows.join() === "20/20" && billing.report.length === 0
        missing.collecting.report.length === 0
        missing.billing.rows.join() === "20/0" && missing.billing.report.join() === "20/0"
    }
})
feature("an internal sale is paid in the side named: the buyer's payment needs its approval, the seller's receipt gives none", {
    when() {
        const h = helper()
        const books = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
        const effectiveDate = lead.timestamp, pay = service + "create#InvoicePayment"
        const buyer = {organizationPartyId: lead.org, direction: "payable"}
        const sale = () => h.invoice(seller, "12", "receivable", {toPartyId: lead.org})
        const states = invoiceId => books.forInvoice(invoiceId).map(row => row.direction + ":" + row.statusId).sort().join()
        const canPay = (invoiceId, activeOrgId) =>
            h.call("mantle.account.InvoiceServices.get#InvoiceBasicInfo", {invoiceId, activeOrgId}).canRecordPayments
        const set = invoiceApprovalRequired => h.call("update#mantle.ledger.config.PartyAcctgPreference",
            {organizationPartyId: lead.org, invoiceApprovalRequired})
        const invoiceId = sale()
        set("Y")
        try {
            const payment = h.payment(seller, "12", "receivable", {fromPartyId: lead.org})
            const refusals = {
                unnamed: h.rejected(pay, {invoiceId, amount: "12", effectiveDate}),
                unnamedApply: h.rejected(service + "apply#InvoicePayment", {paymentId: payment, invoiceId}),
                pay: h.rejected(pay, {...buyer, invoiceId, amount: "12", effectiveDate}),
                apply: h.rejected(service + "apply#InvoicePayment", {...buyer, paymentId: payment, invoiceId})
            }
            // before the gateway is asked for the money, not by the delivery after it
            const carded = h.call(service + "create#Payment", {forInvoiceId: invoiceId, amount: "12", amountUomId: "USD", effectiveDate,
                fromPartyId: lead.org, toPartyId: seller.org, statusId: "PmntPromised", paymentInstrumentEnumId: "PiCreditCard",
                paymentGatewayConfigId: "TEST_APPROVE"}).paymentId
            refusals.gateway = h.rejected(service + "capture#SinglePayment", {paymentId: carded})
            h.call(service + "update#Payment", {paymentId: carded, statusId: "PmntCancelled"})
            // a buyer's clerk does not pass as the seller
            login(lead.users.treasury)
            refusals.posing = h.rejected(pay, {invoiceId, amount: "12", effectiveDate, direction: "receivable"})
            // nor through the reviewed settlement, which a person's payment of a bill is delivered by: the seller's side
            // (receivable) of the internal sale is the seller's staff's
            try {
                h.review({org: seller.org, customer: lead.org, timestamp: effectiveDate},
                    [{sourceKey: h.key("payment", payment), targetKey: h.key("invoice", invoiceId), amount: "12"}])
                refusals.settling = ""
            } catch (error) {
                ec.message.clearErrors()
                refusals.settling = String(error.message)
            }
            login("john.doe")
            const offered = [canPay(invoiceId, lead.org), canPay(invoiceId, seller.org)]
            const waiting = states(invoiceId)
            h.call(pay, {invoiceId, amount: "12", effectiveDate, organizationPartyId: seller.org, direction: "receivable"})
            const received = states(invoiceId)
            set("N")
            const paidId = sale()
            h.call(pay, {...buyer, invoiceId: paidId, amount: "12", effectiveDate})
            return {refusals, offered, waiting, received, paid: states(paidId), book: ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceApprovals.js").bookWithApproval(books.requireSide(paidId, lead.org, "payable"))}
        } finally {
            login("john.doe")
            set("N")
        }
    },
    then({refusals, offered, waiting, received, paid, book}) {
        refusals.unnamed.includes("ORGANIZATION_REQUIRED") && refusals.unnamedApply.includes("ORGANIZATION_REQUIRED")
        refusals.pay.includes("APPROVAL_REQUIRED") && refusals.apply.includes("APPROVAL_REQUIRED")
        // a person's delivered payment from the organization is refused by the payment rule (STATUS_FLOW) before the side's
        // check at delivery (ORGANIZATION_DENIED), which a system administrator's and Mantle's own calls still meet
        refusals.posing.includes("STATUS_FLOW") && refusals.settling.includes("ORGANIZATION_DENIED")
        refusals.gateway.includes("ORGANIZATION_REQUIRED") && !refusals.gateway.includes("PaymentBillApproval")
        offered.join() === "false,true"
        waiting === "payable:InvoiceFinalized,receivable:InvoiceFinalized"
        received === "payable:InvoiceFinalized,receivable:InvoicePmtRecvd"
        paid === "payable:InvoicePmtSent,receivable:InvoicePmtRecvd"
        book.approvedByUserId != null && book.isSelfApproved === "Y"
    }
})

feature("a payment between two organizations dated before its invoice posts the cash in both books, then the application", {
    when() {
        const h = helper()
        const invoiceId = h.invoice(seller, "18", "receivable", {toPartyId: lead.org})
        const {paymentId} = h.call(service + "create#InvoicePayment", {invoiceId, amount: "18",
            effectiveDate: new Date(Number(lead.timestamp) - 3600000), organizationPartyId: lead.org, direction: "payable"})
        const posted = h.lib.rows(transaction, {paymentId})
        return {posted: posted.map(tx => tx.organizationPartyId + ":" + tx.acctgTransTypeEnumId + ":" + tx.isPosted).sort(), paymentId,
            legs: books().legs(paymentId), unapplied: h.call(service + "get#PaymentTotals", {paymentId}).unappliedTotal}
    },
    then({posted, legs, unapplied}) {
        posted.join() === [lead.org + ":AttOutgoingPayment:Y", lead.org + ":AttOutgoingPaymentAp:Y",
            seller.org + ":AttIncomingPayment:Y", seller.org + ":AttIncomingPaymentAp:Y"].sort().join()
        legs.length === 2 && legs.every(leg => leg.acctgTransId)
        toDecimal(unapplied).isZero()
    }
})
