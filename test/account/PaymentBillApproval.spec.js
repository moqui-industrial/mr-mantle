// Money about to move for a bill nobody approved is refused before a gateway is asked for it; money a gateway has already moved
// is always recorded, and waits for the approval. Between two internal organizations each keeps its own side.
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const service = "mantle.account.PaymentServices.", tests = "mantle.account.PaymentTestServices."
const P = "mantle.account.payment.Payment", I = "mantle.account.invoice.Invoice"
const RESPONSE = "mantle.account.method.PaymentGatewayResponse"
const call = (name, p) => helper().call(name, p)
const rejected = (name, p) => helper().rejected(name, p)
const one = (entity, key) => helper().lib.one(entity, key)
const rows = (entity, key) => helper().lib.rows(entity, key)
const books = () => ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
const book = (invoiceId, f = buyer) => books().side(invoiceId, f.org, "payable")
const applied = paymentId => rows(P + "Application", {paymentId}).filter(row => !toDecimal(row.amountApplied ?? 0).isZero()).length
const posted = paymentId => rows("mantle.ledger.transaction.AcctgTrans", {paymentId, isPosted: "Y"}).length
let buyer, seller
// NONE has no services, so asking it for money fails as a missing service: a refusal found before it has its own code
const gateway = (kind, authorize, capture, refund, details) => call("create#mantle.account.method.PaymentGatewayConfig", {
    paymentGatewayConfigId: "BILL_" + kind, paymentGatewayTypeEnumId: "PgtTest", description: "Bill approval " + kind,
    authorizeServiceName: authorize, captureServiceName: capture, refundServiceName: refund, detailsServiceName: details})
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        buyer = helper().fixtures("BILL_BUY")
        seller = helper().fixtures("BILL_SELL")
        const none = tests + "none"
        gateway("NONE", none + "#PaymentAuthorization", none + "#PaymentCapture", none + "#PaymentRefund", null)
        gateway("SALE", tests + "none.authorizeAndCapture#Payment", none + "#PaymentCapture", none + "#PaymentRefund", null)
        gateway("OK", tests + "alwaysApprove#PaymentAuthorization", tests + "alwaysApprove#PaymentCapture",
            tests + "alwaysApprove#PaymentRefund", tests + "alwaysApprove#PaymentDetails")
        gateway("WAIT", tests + "alwaysApprove#PaymentAuthorization", tests + "alwaysPending#PaymentCapture", null, null)
        gateway("DECLINE", tests + "alwaysApprove#PaymentAuthorization", tests + "alwaysDecline#PaymentCapture", null, null)
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const f of [buyer, seller]) prefer(f, {invoiceApprovalRequired: "N", postingGuardEnabled: "Y"})
    },
    cleanupSpec() {
        for (const f of [buyer, seller]) if (f) helper().base.cleanupLocks(f.org)
    }
})
// the preference's invoice approval, and the posting guard of the organization's AccountingPolicy (R42)
function prefer(f, {postingGuardEnabled, ...values}) {
    if (Object.keys(values).length) call("update#mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: f.org, ...values})
    if (postingGuardEnabled)
        call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: f.org, settings: {postingGuardEnabled}, changeReason: "Spec guard"})
}
// A bill of the buyer's supplier, received and not approved.
function bill(amount = "40", lines = true) {
    const {invoiceId} = call("create#" + I, {invoiceTypeEnumId: "InvoiceSales", fromPartyId: buyer.customer, toPartyId: buyer.org,
        statusId: "InvoiceIncoming", invoiceDate: buyer.timestamp, accountingDate: buyer.day, currencyUomId: "USD"})
    if (lines) call("mantle.account.InvoiceServices.create#InvoiceItem", {invoiceId, quantity: "1", amount,
        itemTypeEnumId: "ItemTimeEntry", overrideGlAccountId: "550000000", description: "Supplier work"})
    books().set({invoiceId, organizationPartyId: buyer.org, direction: "payable", statusId: "InvoiceReceived"})
    return invoiceId
}
// The seller's invoice to the buyer, a draft unless issued.
function sale(statusId = "InvoiceFinalized", amount = "40") {
    const {invoiceId} = call("create#" + I, {invoiceTypeEnumId: "InvoiceSales", fromPartyId: seller.org, toPartyId: buyer.org,
        statusId: "InvoiceInProcess", invoiceDate: seller.timestamp, accountingDate: seller.day, currencyUomId: "USD"})
    call("mantle.account.InvoiceServices.create#InvoiceItem", {invoiceId, quantity: "1", amount,
        itemTypeEnumId: "ItemTimeEntry", overrideGlAccountId: "412000000", description: "Internal work"})
    if (statusId !== "InvoiceInProcess") call("update#" + I, {invoiceId, statusId})
    return invoiceId
}
function payment(forInvoiceId, kind, extra = {}) {
    const invoice = one(I, {invoiceId: forInvoiceId})
    return call(service + "create#Payment", {forInvoiceId, fromPartyId: invoice.toPartyId, toPartyId: invoice.fromPartyId, amount: "40",
        amountUomId: "USD", paymentTypeEnumId: "PtInvoicePayment", paymentInstrumentEnumId: "PiAch", statusId: "PmntAuthorized",
        paymentRefNum: "REF", paymentGatewayConfigId: kind && "BILL_" + kind, effectiveDate: buyer.timestamp, ...extra}).paymentId
}
const charge = (paymentId, p = {}) => rejected(service + "capture#SinglePayment", {paymentId, ...p})

feature("a bill whose approval would fail refuses its payment before the gateway is asked for the money", {
    when() {
        const held = bill(), empty = bill("0", false)
        call("mantle.account.InvoiceServices.hold#Invoice", {organizationPartyId: buyer.org, invoiceId: held, holdReasonEnumId: "IhrApReview"})
        const refusals = {
            capture: charge(payment(held, "NONE")),
            empty: charge(payment(empty, "NONE")),
            // the authorization a capture follows, and a sale
            authorize: charge(payment(held, "NONE", {statusId: "PmntPromised", paymentRefNum: null})),
            sale: rejected(service + "authorize#SinglePayment", {paymentId: payment(empty, "SALE", {statusId: "PmntPromised"})})
        }
        const asked = charge(payment(bill(), "NONE"))
        const declinedId = bill(), declined = payment(declinedId, "DECLINE")
        call(service + "capture#SinglePayment", {paymentId: declined})
        // the check does not wait for the payment's own transaction, which has written it twice
        const paidId = bill(), paid = payment(paidId, "OK")
        ec.transaction.runRequireNew(null, "Capture", () => {
            for (const comments of ["One", "Two"]) call("update#" + P, {paymentId: paid, comments})
            call(service + "capture#SinglePayment", {paymentId: paid})
        })
        return {refusals, asked, declined: one(P, {paymentId: declined}).statusId, unapproved: book(declinedId), paid: book(paidId)}
    },
    then({refusals, asked, declined, unapproved, paid}) {
        refusals.capture.includes("INVOICE_HELD") && refusals.authorize.includes("INVOICE_HELD")
        refusals.empty.includes("INVOICE_EMPTY") && refusals.sale.includes("INVOICE_EMPTY")
        asked.includes("none#PaymentCapture")
        // the check approves nothing: a declined card leaves the bill as it was
        declined == "PmntDeclined" && unapproved.statusId == "InvoiceReceived" && unapproved.approvedByUserId == null
        paid.statusId == "InvoicePmtSent" && paid.approvedByUserId != null && paid.isSelfApproved == "Y"
    }
})

feature("a gateway refund of a return's credit nobody approved is refused before the gateway is asked", {
    when() {
        prefer(seller, {invoiceApprovalRequired: "Y"})
        const original = helper().payment(seller, "40", "receivable", {paymentGatewayConfigId: "BILL_NONE", paymentInstrumentEnumId: "PiAch"})
        const {invoiceId} = call("mantle.account.InvoiceServices.create#Invoice", {invoiceTypeEnumId: "InvoiceReturn",
            fromPartyId: seller.customer, toPartyId: seller.org, invoiceDate: seller.timestamp, currencyUomId: "USD"})
        call("mantle.account.InvoiceServices.create#InvoiceItem", {invoiceId, quantity: "1", amount: "40",
            itemTypeEnumId: "ItemTimeEntry", overrideGlAccountId: "412000000", description: "Returned"})
        const refund = payment(invoiceId, null, {statusId: "PmntPromised", paymentTypeEnumId: "PtRefund"})
        return {refused: rejected(service + "refund#SinglePayment", {paymentId: original, refundPaymentId: refund})}
    },
    then({refused}) {
        refused.includes("APPROVAL_REQUIRED")
    }
})

feature("money a gateway has already taken is recorded and posted, and the bill's approval applies it", {
    when() {
        prefer(buyer, {invoiceApprovalRequired: "Y"})
        const promised = {statusId: "PmntPromised", paymentRefNum: null}
        const record = {
            // a sale or a lost answer, one the gateway had captured before, and one its details lookup finds
            record: id => call(service + "record#PaymentAuthorized", {paymentId: id, captured: true, referenceNum: "REF"}),
            capture: id => call(service + "capture#SinglePayment", {paymentId: id, organizationPartyId: buyer.org}),
            lookup: id => call(service + "get#SinglePaymentGatewayDetails", {paymentId: id})
        }
        const results = []
        for (const [how, run] of Object.entries(record))
            for (const invoiceId of [bill(), sale()]) {
                const paymentId = payment(invoiceId, "OK", how === "record" ? promised : {})
                if (how !== "record") call("create#" + RESPONSE, {paymentId, paymentGatewayConfigId: "BILL_OK",
                    paymentOperationEnumId: "PgoCapture", amount: "40", amountUomId: "USD", resultSuccess: "Y",
                    transactionDate: buyer.timestamp})
                run(paymentId)
                const waiting = {statusId: one(P, {paymentId}).statusId, posted: posted(paymentId) > 0, applied: applied(paymentId),
                    book: book(invoiceId).approvedByUserId}
                ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflow.js")
                    .execute("approveBill", {invoiceId, organizationPartyId: buyer.org})
                results.push({waiting, applied: applied(paymentId), book: book(invoiceId).statusId})
            }
        const warnings = ec.message.getMessagesString()
        // a caller cannot say its money was taken
        const own = payment(bill(), null)
        const claimed = rejected("update#" + P, {paymentId: own, statusId: "PmntDelivered", PaymentMoneyTaken: own})
        return {results, warnings, claimed}
    },
    then({results, warnings, claimed}) {
        results.length == 6
        results.every(row => row.waiting.statusId == "PmntDelivered" && row.waiting.posted && row.waiting.applied == 0)
        results.every(row => row.waiting.book == null && row.applied == 1 && row.book == "InvoicePmtSent")
        warnings.includes("PAYMENT_UNAPPROVED")
        claimed.includes("APPROVAL_REQUIRED")
    }
})

feature("a buyer's user neither settles the seller's invoice as the seller nor issues it", {
    when() {
        prefer(buyer, {invoiceApprovalRequired: "Y", postingGuardEnabled: "N"})
        prefer(seller, {postingGuardEnabled: "N"})
        const draft = sale("InvoiceInProcess")
        const pay = {invoiceId: draft, amount: "40", effectiveDate: buyer.timestamp, organizationPartyId: buyer.org}
        const order = call("mantle.order.OrderServices.create#Order", {vendorPartyId: seller.org, customerPartyId: buyer.org, currencyUomId: "USD"})
        call("create#mantle.order.OrderItem", {...order, orderItemSeqId: "01", itemTypeEnumId: "ItemTimeEntry", quantity: "1", unitAmount: "40"})
        const orderPayment = helper().payment(seller, "40", "receivable", {fromPartyId: buyer.org, orderId: order.orderId, orderPartSeqId: order.orderPartSeqId})
        login(buyer.users.treasury)
        const delivered = rejected(service + "create#InvoicePayment", pay)
        const named = rejected(service + "create#Payment", {forInvoiceId: draft, fromPartyId: buyer.org, toPartyId: seller.org, amount: "40",
            amountUomId: "USD", statusId: "PmntDelivered", effectiveDate: buyer.timestamp, organizationPartyId: buyer.org})
        const promised = rejected(service + "create#InvoicePayment", {...pay, statusId: "PmntPromised"})
        const after = one(I, {invoiceId: draft}).statusId
        const orderInvoice = {orderId: order.orderId, orderPartSeqId: order.orderPartSeqId, statusId: "InvoiceFinalized"}
        const entire = rejected("mantle.account.InvoiceServices.create#EntireOrderPartInvoice", orderInvoice)
        const taken = applied(orderPayment)
        // the seller's own user issues and settles it
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const {invoiceId} = call("mantle.account.InvoiceServices.create#EntireOrderPartInvoice", orderInvoice)
        return {delivered, named, promised, after, promises: rows(P, {forInvoiceId: draft}), entire, taken,
            settled: applied(orderPayment), states: books().forInvoice(invoiceId).map(row => row.direction + ":" + row.statusId).sort().join()}
    },
    then({delivered, named, promised, after, promises, entire, taken, settled, states}) {
        delivered.includes("APPROVAL_REQUIRED") && named.includes("APPROVAL_REQUIRED")
        promised == "" && promises.length == 1 && promises[0].statusId == "PmntPromised"
        after == "InvoiceInProcess"
        entire != "" && taken == 0
        settled == 1 && states == "payable:InvoiceFinalized,receivable:InvoicePmtRecvd"
    }
})

feature("a second payment of a bill does not approve it again, and another supplier's payment does not approve it", {
    when() {
        const invoiceId = bill()
        call(service + "create#InvoicePayment", {invoiceId, amount: "40", effectiveDate: buyer.timestamp})
        const paid = book(invoiceId)
        // what the second of two payments delivered at once reads, after it waited for the first
        ec.transaction.runRequireNew(null, "Approve the bill again", () =>
            ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflow.js")
                .execute("approveByPayer", {invoiceId, organizationPartyId: buyer.org}))
        const again = book(invoiceId)
        const otherId = bill()
        const paymentId = payment(otherId, null, {toPartyId: seller.customer, amount: "1", statusId: "PmntDelivered"})
        return {paid, again, other: book(otherId), payment: one(P, {paymentId}), applied: applied(paymentId)}
    },
    then({paid, again, other, payment, applied}) {
        paid.statusId == "InvoicePmtSent" && again.statusId == "InvoicePmtSent"
        Number(again.approvedDate) == Number(paid.approvedDate)
        other.statusId == "InvoiceReceived" && other.approvedByUserId == null
        payment.statusId == "PmntDelivered" && applied == 0
    }
})

feature("a gateway payment between two organizations is made in the side named, and one without it is refused before the gateway", {
    when() {
        prefer(buyer, {invoiceApprovalRequired: "Y"})
        const invoiceId = sale()
        const unnamed = charge(payment(invoiceId, "NONE"))
        const unapproved = charge(payment(invoiceId, "NONE"), {organizationPartyId: buyer.org})
        const review = (organizationPartyId, forId = invoiceId) => {
            const paymentId = payment(forId, "OK")
            const preview = call(service + "preview#PaymentGatewayAction", {organizationPartyId, paymentId, action: "capture", reason: "Due"})
            return {paymentId, refused: rejected(service + "execute#PaymentGatewayAction", {previewId: preview.previewId,
                inputFingerprint: preview.inputFingerprint, operationKey: "bill-gw-" + paymentId})}
        }
        const bought = review(buyer.org), sold = review(seller.org)
        // a customer's payment to the seller is not the buyer's user to charge
        const receipt = helper().payment(seller, "40", "receivable", {statusId: "PmntAuthorized", paymentRefNum: "REF",
            paymentInstrumentEnumId: "PiAch", paymentGatewayConfigId: "BILL_NONE"})
        login(buyer.users.treasury)
        const foreign = charge(receipt)
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        prefer(buyer, {invoiceApprovalRequired: "N"})
        const billId = bill(), payable = review(buyer.org, billId)
        return {unnamed, unapproved, foreign, payable: payable.refused, billed: book(billId).statusId, bought: bought.refused, sold: sold.refused, delivered: one(P, {paymentId: sold.paymentId}).statusId,
            states: books().forInvoice(invoiceId).map(row => row.direction + ":" + row.statusId).sort().join()}
    },
    then({unnamed, unapproved, foreign, payable, billed, bought, sold, delivered, states}) {
        unnamed.includes("ORGANIZATION_REQUIRED") && foreign.includes("ORGANIZATION_DENIED")
        unapproved.includes("APPROVAL_REQUIRED") && bought.includes("APPROVAL_REQUIRED")
        sold == "" && delivered == "PmntDelivered"
        payable == "" && billed == "InvoicePmtSent"
        states == "payable:InvoiceFinalized,receivable:InvoicePmtRecvd"
    }
})

feature("an internal customer's order is settled in its seller's book by the services that fulfil it", {
    when() {
        prefer(buyer, {invoiceApprovalRequired: "Y"})
        const resource = {subscriptionResourceId: "BILL_ACCESS"}, productId = "BILL_ACCESS"
        call("create#mantle.product.Product", {productId, productTypeEnumId: "PtDigital", productName: "Internal access"})
        call("create#mantle.product.subscription.SubscriptionResource", {...resource, description: "Internal access"})
        call("create#mantle.product.subscription.ProductSubscriptionResource", {...resource, productId, fromDate: 0,
            availableTime: 3, availableTimeUomId: "TF_mon"})
        const order = (kind, orderPurposeEnumId, item) => {
            const {orderId, orderPartSeqId} = call("mantle.order.OrderServices.create#Order",
                {vendorPartyId: seller.org, customerPartyId: buyer.org, currencyUomId: "USD", orderPurposeEnumId})
            call("create#mantle.order.OrderItem", {orderId, orderPartSeqId, orderItemSeqId: "01", quantity: "1", unitAmount: "40", ...item})
            // for the whole order, so it names no invoice
            const {paymentId} = call(service + "create#Payment", {orderId, fromPartyId: buyer.org, toPartyId: seller.org, amount: "40",
                amountUomId: "USD", paymentTypeEnumId: "PtInvoicePayment", paymentInstrumentEnumId: "PiAch", statusId: "PmntAuthorized",
                paymentRefNum: "REF", paymentGatewayConfigId: "BILL_" + kind, effectiveDate: buyer.timestamp})
            return {orderId, orderPartSeqId, paymentId}
        }
        const access = order("WAIT", null, {itemTypeEnumId: "ItemProduct", productId})
        const subscribed = rejected("mantle.product.SubscriptionServices.fulfill#OrderPartSubscriptions", access)

        const ticket = order("OK", "OrpEventRegistration", {itemTypeEnumId: "ItemTimeEntry"})
        for (const [entity, key] of [["OrderHeader", {orderId: ticket.orderId}],
            ["OrderPart", {orderId: ticket.orderId, orderPartSeqId: ticket.orderPartSeqId}]])
            one("mantle.order." + entity, key).set("statusId", "OrderApproved").update()
        ec.entity.makeValue("mantle.work.registration.EventRegistration").setAll({registrationId: "BILL_PLACE", orderId: ticket.orderId,
            orderItemSeqId: "01", paymentId: ticket.paymentId, statusId: "EvrConfirmed", organizationPartyId: seller.org}).create()
        const {invoiceIds} = call("mantle.work.EventRegistrationServices.invoice#RegistrationOrder", {orderId: ticket.orderId})
        return {subscribed, subscriptions: rows("mantle.product.subscription.Subscription", {orderId: access.orderId}).length,
            settled: applied(ticket.paymentId),
            states: books().forInvoice(invoiceIds[0]).map(row => row.direction + ":" + row.statusId).sort().join()}
    },
    then({subscribed, subscriptions, settled, states}) {
        subscribed == "" && subscriptions == 1
        settled == 1 && states == "payable:InvoiceFinalized,receivable:InvoicePmtRecvd"
    }
})

feature("a purchase order with an authorized payment is billed, and its bill's approval is not asked for before there is one", {
    when() {
        const order = kind => {
            const {orderId, orderPartSeqId} = call("mantle.order.OrderServices.create#Order",
                {vendorPartyId: buyer.customer, customerPartyId: buyer.org, currencyUomId: "USD"})
            call("create#mantle.order.OrderItem", {orderId, orderPartSeqId, orderItemSeqId: "01", itemTypeEnumId: "ItemTimeEntry",
                itemDescription: "Supplier work", quantity: "1", unitAmount: "40"})
            for (const [entity, key] of [["OrderHeader", {orderId}], ["OrderPart", {orderId, orderPartSeqId}]])
                one("mantle.order." + entity, key).set("statusId", "OrderApproved").update()
            const {paymentId} = call(service + "create#Payment", {orderId, orderPartSeqId, fromPartyId: buyer.org, toPartyId: buyer.customer,
                amount: "40", amountUomId: "USD", paymentTypeEnumId: "PtInvoicePayment", paymentRefNum: kind && "REF",
                paymentInstrumentEnumId: kind ? "PiAch" : "PiCompanyCheck", statusId: "PmntAuthorized",
                paymentGatewayConfigId: kind && "BILL_" + kind, effectiveDate: buyer.timestamp})
            return {orderId, orderPartSeqId, paymentId}
        }
        const results = []
        for (const invoiceApprovalRequired of ["Y", "N"])
            for (const kind of [null, "NONE"])
                for (const made of ["create#EntireOrderPartInvoice", "create#InvoiceFromSource"]) {
                    prefer(buyer, {invoiceApprovalRequired})
                    const {orderId, orderPartSeqId, paymentId} = order(kind)
                    const refused = rejected("mantle.account.InvoiceServices." + made, {orderId, orderPartSeqId, organizationPartyId: buyer.org})
                    const billed = rows("mantle.order.OrderItemBilling", {orderId})
                    results.push({refused, billed: billed.length, statusId: one(P, {paymentId}).statusId,
                        book: billed.length && book(billed[0].invoiceId).statusId})
                }
        return {results}
    },
    then({results}) {
        results.length == 8
        results.every(row => row.refused == "" && row.billed == 1 && row.statusId == "PmntAuthorized" && row.book == "InvoiceIncoming")
    }
})

feature("an approver of the buyer alone approves a bill its gateway was paid for, and the payment waits for a user of both", {
    when() {
        prefer(buyer, {invoiceApprovalRequired: "Y"})
        const invoiceId = sale(), paymentId = payment(invoiceId, "OK", {statusId: "PmntPromised", paymentRefNum: null})
        call(service + "record#PaymentAuthorized", {paymentId, captured: true, referenceNum: "REF"})
        login(buyer.users.approve)
        call("mantle.account.InvoiceServices.approve#Payable", {organizationPartyId: buyer.org, invoiceId,
            lastUpdatedStamp: one("mantle.account.invoice.InvoiceAndOrganization", {invoiceId, organizationPartyId: buyer.org}).lastUpdatedStamp})
        const warnings = ec.message.getMessagesString(), approved = book(invoiceId), waiting = applied(paymentId)
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call(service + "apply#InvoicePayment", {paymentId, invoiceId, organizationPartyId: buyer.org})
        return {warnings, approved, waiting, applied: applied(paymentId), paid: book(invoiceId).statusId}
    },
    then({warnings, approved, waiting, applied, paid}) {
        approved.statusId == "InvoiceApproved" && approved.approvedByUserId == buyer.users.approve
        waiting == 0 && warnings.includes("PAYMENT_WAITS")
        applied == 1 && paid == "InvoicePmtSent"
    }
})

feature("a second bill captured in the transaction of the first is refused before its gateway, without waiting for it", {
    when() {
        const first = payment(bill(), "OK"), second = payment(bill(), "NONE"), started = Date.now()
        let refused = ""
        try {
            ec.transaction.runRequireNew(null, "Pay two bills", () => {
                call(service + "capture#SinglePayment", {paymentId: first})
                call(service + "capture#SinglePayment", {paymentId: second})
            })
        } catch (error) {
            refused = String(error.message)
        }
        ec.message.clearErrors()
        return {refused, seconds: (Date.now() - started) / 1000, first: one(P, {paymentId: first}).statusId}
    },
    then({refused, seconds, first}) {
        refused.includes("BILL_BUSY")
        seconds < 10
        // the refusal ends the transaction, with the record of the first charge
        first == "PmntAuthorized"
    }
})
