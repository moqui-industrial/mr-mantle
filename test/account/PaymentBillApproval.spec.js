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
// the buyer's book with its approval (the one approval model's AakPayable: approvedByUserId, approvedDate, isSelfApproved)
const book = (invoiceId, f = buyer) =>
    books().project(one("mantle.account.invoice.Invoice", {invoiceId}), books().side(invoiceId, f.org, "payable"))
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
        asked.includes("names no service that captures")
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
        prefer(buyer, {invoiceApprovalRequired: "Y", allowAccountingSelfApproval: "Y"})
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
                // the bill's approval, by a user of both organizations, who drafted it (the buyer allows that here)
                ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflow.js")
                    .execute("approveBill", {invoiceId, organizationPartyId: buyer.org})
                results.push({waiting, applied: applied(paymentId), book: book(invoiceId).statusId})
            }
        prefer(buyer, {allowAccountingSelfApproval: "N"})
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
        // a person's payment from one of the organizations starts proposed or promised (STATUS_FLOW), before the bill's
        // approval is asked; a system administrator's or Mantle's delivered one meets the approval (the features above)
        delivered.includes("STATUS_FLOW") && named.includes("STATUS_FLOW")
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
                inputHash: preview.inputHash, operationKey: "bill-gw-" + paymentId})}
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
        ec.entity.makeValue("mantle.work.registration.EventRegistration").setAll({eventRegistrationId: "BILL_PLACE", orderId: ticket.orderId,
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

// the organization is locked before the payment (OrderLocks.js), so the check of the approval has to do without waiting for that lock
feature("whatever way a gateway is asked for an unapproved bill's money, the bill is not told to be busy", {
    when() {
        const promised = {statusId: "PmntPromised", paymentRefNum: null}
        const approval = paymentId => call("create#" + RESPONSE, {paymentId, paymentGatewayConfigId: "BILL_OK", paymentOperationEnumId: "PgoAuthorize",
            amount: "40", amountUomId: "USD", resultSuccess: "Y", referenceNum: "REF", transactionDate: buyer.timestamp})
        const paid = (invoiceId, paymentId, refused) => [refused, one(P, {paymentId}).statusId, book(invoiceId).statusId]
        const first = bill(), whole = payment(first, "OK", promised)
        const captured = paid(first, whole, charge(whole))
        const sold = rejected(service + "authorize#SinglePayment", {paymentId: payment(bill(), "SALE", promised)})
        // beside an approval that stands its gateway is asked about that first, and says that it holds the money still
        const second = bill(), again = payment(second, "OK")
        approval(again)
        helper().lib.find(P, {paymentId: again}).updateAll({statusId: "PmntPromised"})
        const authorized = paid(second, again, rejected(service + "authorize#SinglePayment", {paymentId: again}))
        // the payments of an order, over an invoice between two organizations
        const order = call("mantle.order.OrderServices.create#Order", {vendorPartyId: seller.org, customerPartyId: buyer.org, currencyUomId: "USD"})
        const third = sale(), ordered = payment(third, "OK", order)
        const settled = paid(third, ordered, rejected(service + "apply#OrderPaymentsToInvoice", {...order, invoiceId: third, organizationPartyId: buyer.org}))
        // a refund that pays out a return's credit
        const original = helper().payment(seller, "40", "receivable", {paymentGatewayConfigId: "BILL_OK", paymentInstrumentEnumId: "PiAch"})
        const {invoiceId: credit} = call("mantle.account.InvoiceServices.create#Invoice", {invoiceTypeEnumId: "InvoiceReturn",
            fromPartyId: seller.customer, toPartyId: seller.org, invoiceDate: seller.timestamp, currencyUomId: "USD"})
        call("mantle.account.InvoiceServices.create#InvoiceItem", {invoiceId: credit, quantity: "1", amount: "40",
            itemTypeEnumId: "ItemTimeEntry", overrideGlAccountId: "412000000", description: "Returned"})
        const refundPaymentId = payment(credit, null, {...promised, paymentTypeEnumId: "PtRefund"})
        const refunded = [rejected(service + "refund#SinglePayment", {paymentId: original, refundPaymentId}), one(P, {paymentId: refundPaymentId}).statusId]
        return {captured, sold, authorized, settled, refunded, warnings: ec.message.getMessagesString()}
    },
    then({captured, sold, authorized, settled, refunded, warnings}) {
        captured == ["", "PmntDelivered", "InvoicePmtSent"]
        sold.includes("names no service")
        authorized == ["", "PmntAuthorized", "InvoiceReceived"]
        settled == ["", "PmntDelivered", "InvoicePmtSent"]
        refunded == ["", "PmntDelivered"]
        !warnings.includes("BILL_BUSY")
    }
})

feature("a second bill captured in the transaction of the first is not sent, without waiting for it, and the first charge is kept", {
    when() {
        const first = payment(bill(), "OK"), second = payment(bill(), "NONE"), started = Date.now()
        // a sale of a third bill (authorize and capture at once) in the same transaction
        const third = payment(bill(), "SALE", {statusId: "PmntPromised", paymentRefNum: null})
        let refused = "", busy = null, sale = null, warnings = []
        try {
            ec.transaction.runRequireNew(null, "Pay two bills", () => {
                call(service + "capture#SinglePayment", {paymentId: first})
                busy = call(service + "capture#SinglePayment", {paymentId: second})
                sale = call(service + "authorize#SinglePayment", {paymentId: third})
                warnings = Array.from(ec.message.messageInfos || [])
                    .filter(info => String(info.message).includes("BILL_BUSY"))
                    .map(info => info.typeString)
            })
        } catch (error) {
            refused = String(error.message)
        }
        ec.message.clearErrors()
        const status = paymentId => one(P, {paymentId}).statusId
        return {refused, busy, sale, warnings, third: status(third), seconds: (Date.now() - started) / 1000, first: status(first),
            second: status(second),
            captures: rows("mantle.account.method.PaymentGatewayResponse", {paymentId: second}).filter(row =>
                row.paymentOperationEnumId === "PgoCapture").length}
    },
    then({refused, busy, sale, warnings, third, seconds, first, second, captures}) {
        refused == "" && busy.reasonCode == "BILL_BUSY" && !busy.paymentGatewayResponseId
        sale.reasonCode == "BILL_BUSY" && third == "PmntPromised"
        warnings.length == 2 && warnings.every(type => type == "warning")
        seconds < 10
        // the transaction goes on with the record of the first charge; the second is left authorized, its gateway not asked
        first == "PmntDelivered"
        second == "PmntAuthorized" && captures == 0
    }
})

feature("a bill captured while somebody else has its organization for some seconds waits, and is paid", {
    when() {
        const paymentId = payment(bill(), "OK")
        const [, captured] = parallel(2, (threadNum, args) => {
            login("john.doe")
            try {
                return ec.transaction.runRequireNew(30, "Not done", () => {
                    ec.artifactExecution.disableAuthz()
                    if (!threadNum) {
                        ec.entity.find("mantle.party.Party").condition("partyId", args.org).forNoKeyUpdate(true).one()
                        sleep(3500)
                        return ""
                    }
                    sleep(200)
                    const {reasonCode} = ec.service.sync().name(args.capture).parameters({paymentId: args.paymentId}).call() || {}
                    return (reasonCode || "") + ec.message.getErrorsString()
                })
            } catch (e) { ec.message.clearErrors(); return String(e.message) }
        }, {org: buyer.org, paymentId, capture: service + "capture#SinglePayment"}, {timeout: 40, transaction: false})
        return {captured, statusId: one(P, {paymentId}).statusId, applied: applied(paymentId)}
    },
    then({captured, statusId, applied}) {
        captured == ""
        statusId == "PmntDelivered" && applied == 1
    }
})

feature("a bill captured while somebody else has the bill itself for some seconds is not sent, without an error that undoes an earlier charge", {
    when() {
        const invoiceId = bill(), paymentId = payment(invoiceId, "NONE")
        const [, captured] = parallel(2, (threadNum, args) => {
            login("john.doe")
            try {
                return ec.transaction.runRequireNew(30, "Not done", () => {
                    ec.artifactExecution.disableAuthz()
                    if (!threadNum) {
                        ec.entity.find("mantle.account.invoice.Invoice").condition("invoiceId", args.invoiceId).forNoKeyUpdate(true).one()
                        sleep(5000)
                        return ""
                    }
                    sleep(200)
                    const {reasonCode} = ec.service.sync().name(args.capture).parameters({paymentId: args.paymentId}).call() || {}
                    return (reasonCode || "") + ec.message.getErrorsString()
                })
            } catch (e) { ec.message.clearErrors(); return String(e.message) }
        }, {invoiceId, paymentId, capture: service + "capture#SinglePayment"}, {timeout: 40, transaction: false})
        return {captured, statusId: one(P, {paymentId}).statusId}
    },
    then({captured, statusId}) {
        captured == "BILL_BUSY"
        statusId != "PmntDelivered"
    }
})

// M5: a bill a Mantle service approves as a step (a return's credit, respond#ReturnItems: approveBill) is no longer approved
// regardless of the organization's invoice approval: with it required, refused to the user who drafted it unless self-approval
// is allowed, and approved by a second finance approver; the decision is the book's AakPayable approval
feature("with invoice approval required a return's credit is refused to its drafter and approved by a second approver", {
    when() {
        prefer(buyer, {invoiceApprovalRequired: "Y"})
        const approveBill = invoiceId => {
            try {
                ec.transaction.runRequireNew(null, "Approve the credit", () =>
                    ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceWorkflow.js")
                        .execute("approveBill", {invoiceId, organizationPartyId: buyer.org}))
                return ""
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message)
            }
        }
        // drafted by john.doe, who holds INVOICE_APPROVE
        const credit = bill()
        const byDrafter = approveBill(credit)
        login(buyer.users.approve)
        ec.artifactExecution.disableAuthz()
        const bySecond = approveBill(credit)
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        // where the organization allows self-approval its drafter approves it, marked self-approved
        call("update#mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: buyer.org, allowAccountingSelfApproval: "Y"})
        const own = bill()
        const byOwnDrafter = approveBill(own)
        call("update#mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: buyer.org, allowAccountingSelfApproval: "N"})
        const decision = invoiceId => {
            const approval = rows("mantle.approval.Approval", {recordId: invoiceId, approvalKindEnumId: "AakPayable"})[0]
            const row = rows("mantle.approval.ApprovalDecision", {approvalId: approval.approvalId})[0]
            return {status: approval.statusId, organization: approval.organizationPartyId, source: row.decisionSourceEnumId,
                self: row.isSelfApproved || null}
        }
        return {byDrafter, bySecond, second: book(credit), secondDecision: decision(credit), byOwnDrafter, ownDecision: decision(own)}
    },
    then({byDrafter, bySecond, second, secondDecision, byOwnDrafter, ownDecision}) {
        byDrafter.includes("SELF_APPROVAL_DENIED")
        bySecond == "" && second.statusId == "InvoiceApproved" && second.approvedByUserId == buyer.users.approve
        secondDecision.status == "ApvApproved" && secondDecision.organization == buyer.org && secondDecision.self == null
        byOwnDrafter == "" && ownDecision.self == "Y" && ownDecision.source == "AdsPerson"
    }
})

// M5, the lead's (a): who decides a bill's step is accounting's own (the hook's approvers and mayDecide): an accountant of every
// organization (Accounting administration) who is not on the buyer's staff decides it through the engine's route, and a user
// without INVOICE_APPROVE does not
const approvePayable = (username, invoiceId) => {
    login(username)
    ec.artifactExecution.disableAuthz()
    try {
        return ec.transaction.runRequireNew(null, "Approve the bill", () => {
            const out = call("mantle.account.InvoiceServices.approve#Payable", {
                invoiceId,
                organizationPartyId: buyer.org,
                lastUpdatedStamp: one(I, {invoiceId}).lastUpdatedStamp
            })
            return out.statusId
        })
    } catch (error) {
        ec.message.clearErrors()
        return String(error.message)
    } finally {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
// a user of no organization's staff in a group of the permissions
function outsider(suffix, permissions) {
    const id = "BILL_OUT_" + suffix
    call("create#moqui.security.UserGroup", {userGroupId: id, description: "Bill approval outsider"})
    for (const permission of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId: permission, fromDate: 0})
    call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    call("create#moqui.security.UserAccount", {userId: id, username: id, partyId: id, timeZone: "America/Chicago",
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394", passwordHashType: "SHA"})
    call("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: 0})
    return id
}
const payableDecisions = invoiceId => {
    const approvalIds = rows("mantle.approval.Approval", {recordId: invoiceId, approvalKindEnumId: "AakPayable"}).map(row => row.approvalId)
    return approvalIds.flatMap(approvalId => rows("mantle.approval.ApprovalDecision", {approvalId}))
}
feature("an accountant of every organization who is not on its staff decides a bill's step, and a user without INVOICE_APPROVE does not", {
    when() {
        prefer(buyer, {invoiceApprovalRequired: "Y"})
        const everywhere = outsider("ALL", ["INVOICE_APPROVE", "PAYABLE_VIEW", "ACCOUNTING_VIEW"])
        ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea(everywhere, "ACCOUNTING")
        const clerk = helper().user(buyer, "NOAPPROVE", ["PAYABLE_EDIT", "PAYABLE_VIEW", "ACCOUNTING_VIEW"])
        const invoiceId = bill()
        const refused = approvePayable(clerk, invoiceId)
        const approved = approvePayable(everywhere, invoiceId)
        const decision = payableDecisions(invoiceId)[0]
        return {refused, approved, book: book(invoiceId), decision, everywhere}
    },
    then({refused, approved, book, decision, everywhere}) {
        refused.includes("PERMISSION_DENIED")
        approved == "InvoiceApproved" && book.statusId == "InvoiceApproved" && book.approvedByUserId == everywhere
        decision.decidedByUserId == everywhere && decision.approverViaEnumId == "AviAuthority" && decision.decisionSourceEnumId == "AdsPerson"
    }
})

// an administrator holds every permission as accounting reads a user's (ProductAccess.has), not through a group grant: with
// ADMIN's own grant of INVOICE_APPROVE ended, an ADMIN member off the organization's staff still decides the routed step (the
// hook's mayDecide and holdsPermission; the Approve transitions carry no permission of their own); one of every organization
// without INVOICE_APPROVE does not
feature("an administrator who holds INVOICE_APPROVE only as an administrator decides a bill's routed step; a non-holder does not", {
    when() {
        prefer(buyer, {invoiceApprovalRequired: "Y"})
        const admin = outsider("ADM", [])
        call("create#moqui.security.UserGroupMember", {userId: admin, userGroupId: "ADMIN", fromDate: 0})
        const noGrant = outsider("NOGRANT", ["PAYABLE_VIEW", "ACCOUNTING_VIEW"])
        ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea(noGrant, "ACCOUNTING")
        const grant = one("moqui.security.UserGroupPermission", {userGroupPermissionId: "SEED_UGP_0075"})
        call("update#moqui.security.UserGroupPermission", {userGroupPermissionId: "SEED_UGP_0075", thruDate: ec.user.nowTimestamp})
        try {
            const invoiceId = bill()
            const refused = approvePayable(noGrant, invoiceId)
            const approved = approvePayable(admin, invoiceId)
            const decision = payableDecisions(invoiceId)[0]
            return {grantWas: grant?.userGroupId, refused, approved, decision, admin}
        } finally {
            call("update#moqui.security.UserGroupPermission", {userGroupPermissionId: "SEED_UGP_0075", thruDate: null})
        }
    },
    then({grantWas, refused, approved, decision, admin}) {
        grantWas == "ADMIN"
        refused.includes("PERMISSION_DENIED")
        approved == "InvoiceApproved"
        decision.decidedByUserId == admin && decision.approverViaEnumId != null
    }
})

// R39 by the organization's rules, not its switch alone: with invoiceApprovalRequired N, an AakPayable rule over 10,000 that takes
// two approvers keeps a 50,000 bill's payer from approving it (refused before the gateway); a 5,000 bill under the band has no
// rule that applies, so its payer is recorded as its approver, self-approved
feature("a bill a rule of the organization applies to is not approved by its payer, though invoice approval is off; one under the band is", {
    when() {
        prefer(buyer, {invoiceApprovalRequired: "N"})
        const ruleId = call("create#mantle.approval.ApprovalPolicy", {organizationPartyId: buyer.org, approvalKindEnumId: "AakPayable",
            sequenceNum: 1, approverRoleEnumId: "AprPermission", fromAmount: "10000", currencyUomId: "USD", quorum: 2,
            fromDate: "2000-01-01 00:00:00"}).approvalPolicyId
        try {
            const big = bill("50000"), small = bill("5000")
            const refused = charge(payment(big, "OK", {amount: "50000"}))
            const paid = charge(payment(small, "OK", {amount: "5000"}))
            return {refused, paid, big: book(big), small: book(small)}
        } finally {
            call("update#mantle.approval.ApprovalPolicy", {approvalPolicyId: ruleId, thruDate: ec.user.nowTimestamp})
        }
    },
    then({refused, paid, big, small}) {
        refused.includes("APPROVAL_REQUIRED")
        big.statusId == "InvoiceReceived" && big.approvedByUserId == null
        !paid.includes("APPROVAL_REQUIRED")
        small.statusId == "InvoicePmtSent" && small.approvedByUserId != null && small.isSelfApproved == "Y"
    }
})

// the organization's rules: two steps, the first by two approvers, the second by a third (separate): the bill is approved only
// once every step is, and stays received with each decision kept until then
feature("a two-step bill rule whose first step takes two approvers approves the bill only after both steps", {
    when() {
        prefer(buyer, {invoiceApprovalRequired: "Y"})
        const approvers = ["RULE_A", "RULE_B", "RULE_C"].map(suffix =>
            helper().user(buyer, suffix, ["INVOICE_APPROVE", "PAYABLE_VIEW", "ACCOUNTING_VIEW"]))
        const rule = (sequenceNum, quorum) => call("create#mantle.approval.ApprovalPolicy", {organizationPartyId: buyer.org,
            approvalKindEnumId: "AakPayable", sequenceNum, approverRoleEnumId: "AprPermission", quorum, separateApprover: "Y",
            fromDate: "2000-01-01 00:00:00"}).approvalPolicyId
        const policyIds = [rule(1, 2), rule(2, 1)]
        try {
            const invoiceId = bill()
            const first = approvePayable(approvers[0], invoiceId)
            const second = approvePayable(approvers[1], invoiceId)
            const beforeLast = book(invoiceId).statusId
            // a first-step approver may not take the second step too
            const again = approvePayable(approvers[0], invoiceId)
            const last = approvePayable(approvers[2], invoiceId)
            const decisions = payableDecisions(invoiceId).filter(row => row.decisionEnumId === "AdrApproved")
            return {first, second, beforeLast, again, last, after: book(invoiceId).statusId,
                steps: decisions.map(row => Number(row.sequenceNum)).sort()}
        } finally {
            for (const approvalPolicyId of policyIds)
                call("update#mantle.approval.ApprovalPolicy", {approvalPolicyId, thruDate: ec.user.nowTimestamp})
        }
    },
    then({first, second, beforeLast, again, last, after, steps}) {
        first == "InvoiceReceived" && second == "InvoiceReceived" && beforeLast == "InvoiceReceived"
        again == "InvoiceReceived"
        last == "InvoiceApproved" && after == "InvoiceApproved"
        steps == [1, 1, 2]
    }
})

// the lead's bug 2: two payments of one bill delivered at once, each approving it by its payer (R39, approval not required),
// lock the bill in one order (the engine's lock is for no key update, as the application's is): both settle, the bill is
// approved once, and neither deadlocks
feature("two payments of one bill captured at once both settle and approve it once, without a deadlock", {
    when() {
        const invoiceId = bill("40")
        const paymentIds = [payment(invoiceId, "OK", {amount: "20"}), payment(invoiceId, "OK", {amount: "20"})]
        const results = parallel(
            2,
            (threadNum, args) => {
                login("john.doe")
                ec.artifactExecution.disableAuthz()
                try {
                    const out = ec.service.sync().name("mantle.account.PaymentServices.capture#SinglePayment")
                        .parameters({paymentId: args.paymentIds[threadNum]}).disableAuthz().requireNewTransaction(true).call()
                    const failed = ec.message.getErrorsString()
                    // a busy bill is not sent, with no error (reasonCode BILL_BUSY)
                    return failed ? failed : out?.reasonCode === "BILL_BUSY" ? "BILL_BUSY: not sent" : "ok"
                } catch (error) {
                    return String(error.message)
                } finally {
                    ec.message.clearErrors()
                }
            },
            {paymentIds}
        )
        return {results, statuses: paymentIds.map(paymentId => one(P, {paymentId}).statusId), book: book(invoiceId),
            approvals: rows("mantle.approval.Approval", {recordId: invoiceId, approvalKindEnumId: "AakPayable"}).length}
    },
    then({results, statuses, book, approvals}) {
        // no deadlock: each either settled or was refused as busy and waits to be paid again
        results.every(text => text == "ok" || text.includes("BILL_BUSY"))
        !results.some(text => /deadlock/i.test(text))
        results.includes("ok")
        book.approvedByUserId != null && book.isSelfApproved == "Y"
        approvals == 1
        statuses.filter(statusId => statusId == "PmntDelivered").length == results.filter(text => text == "ok").length
    }
})
