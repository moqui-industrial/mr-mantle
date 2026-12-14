// Two shipping sellers, one authorization. Each fixture has its own gateway and books.
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const payment = "mantle.account.payment.Payment", response = "mantle.account.method.PaymentGatewayResponse"
const adapters = "mantle.account.PaymentTestServices."
const captures = () => ec.resource.script("component://mr-mantle/service/mantle/account/GroupCapture.js")
let seller, other
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        seller = helper().fixtures("CAPTURE_A")
        other = helper().fixtures("CAPTURE_B")
    },
    cleanupSpec() {
        for (const org of [seller?.org, other?.org]) if (org) helper().base.cleanupLocks(org)
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
})
function group(mode, renew = "alwaysApprove") {
    const h = helper()
    const {call, lib} = h
    const paymentGatewayConfigId = "SPLIT_" + mode
    call("create#mantle.account.method.PaymentGatewayConfig", {
        paymentGatewayConfigId, paymentGatewayTypeEnumId: "PgtTest", description: "Two shipment test",
        supportsMultipleCaptures: mode === "once" ? "N" : "Y",
        authorizeServiceName: adapters + renew + "#PaymentAuthorization",
        captureServiceName: adapters + "alwaysApprove#PaymentCapture",
        refundServiceName: adapters + "alwaysApprove#PaymentRefund",
        releaseServiceName: adapters + "alwaysApprove#PaymentRelease"
    })
    const orderId = call("create#mantle.order.OrderHeader", {statusId: "OrderOpen", currencyUomId: "USD"}).orderId
    const docs = [seller, other].map((f, i) => {
        const amount = i ? 40 : 60
        const part = call("mantle.order.OrderServices.create#OrderPart",
            {orderId, vendorPartyId: f.org, customerPartyId: seller.customer, statusId: "OrderOpen"})
        const item = call("create#mantle.order.OrderItem", {...part, itemTypeEnumId: "ItemTimeEntry", quantity: 1, unitAmount: amount})
        const invoiceId = h.invoice(f, String(amount), "receivable", {toPartyId: seller.customer})
        const line = lib.one("mantle.account.invoice.InvoiceItem", {invoiceId})
        call("create#mantle.order.OrderItemBilling", {orderId: part.orderId, orderItemSeqId: item.orderItemSeqId,
            invoiceId, invoiceItemSeqId: line.invoiceItemSeqId, quantity: 1, amount})
        return {orderId: part.orderId, orderPartSeqId: part.orderPartSeqId, invoiceId, amount}
    })
    for (const d of docs) {
        lib.one("mantle.order.OrderHeader", {orderId:d.orderId}).set("grandTotal", d.amount).set("statusId","OrderApproved").update()
        lib.one("mantle.order.OrderPart", {orderId:d.orderId, orderPartSeqId:d.orderPartSeqId}).set("statusId","OrderApproved").update()
    }
    const paymentId = call("create#" + payment, {fromPartyId:seller.customer, toPartyId:seller.org, amount:100, amountUomId:"USD",
        paymentGatewayConfigId, paymentTypeEnumId:"PtInvoicePayment", paymentInstrumentEnumId:"PiCompanyCheck",
        orderId, isGroupPayment:"Y", paymentRefNum:"ONE", statusId:"PmntAuthorized"}).paymentId
    const auth = call("create#" + response, {paymentId, paymentGatewayConfigId, amount:100, amountUomId:"USD",
        referenceNum:"ONE", resultSuccess:"Y", paymentOperationEnumId:"PgoAuthorize", transactionDate:new Date(100000)})
    const run = i => ec.transaction.runUseOrBegin(null, "Settle shipment", () => {
        const p = docs[i]
        return ec.resource.script("component://mr-mantle/service/mantle/account/GroupPayment.js")
            .applyOrder(p.orderId,p.orderPartSeqId,p.invoiceId)
    })
    const expire = () => ec.transaction.runUseOrBegin(null, "Expire first authorization", () => lib.one(response, {paymentGatewayResponseId:auth.paymentGatewayResponseId})
        .set("authorizationExpiresDate",new Date(150000)).update())
    const state = () => {
        const responses = lib.rows(response,{paymentId})
        const amounts = kind => responses.filter(r => r.paymentOperationEnumId === kind && r.resultSuccess === "Y")
            .map(r => toDecimal(r.amount).toNumber()).sort((a,b)=>a-b).join()
        return {status:lib.one(payment,{paymentId}).statusId, authorized:amounts("PgoAuthorize"), charges:amounts("PgoCapture"),
            gross:captures().captured(paymentId), applications:lib.rows(payment+"Application",{paymentId}).length}
    }
    return {run, state, expire, docs, paymentId}
}
feature("one capture becomes credit for the next seller, without a second charge", {
    when() {
        const {run,state} = group("once")
        run(0)
        const first = state()
        run(0)
        run(1)
        return {first, last:state()}
    },
    then({first,last}) {
        first.charges === "100" && first.applications === 1 && first.status === "PmntDelivered"
        last.charges === "100" && last.applications === 2 && last.gross.eq(100)
    }
})
feature("retrying a shipment cannot double capture and a renewal authorizes only the uncaptured amount", {
    when() {
        const {run,state,expire} = group("multiple")
        run(0)
        run(0)
        const first = state()
        expire()
        run(1)
        run(1)
        return {first, last:state()}
    },
    then({first,last}) {
        first.charges === "60" && first.applications === 1 && first.status === "PmntAuthorized"
        last.charges === "40,60" && last.authorized === "40,100" && last.status === "PmntDelivered"
        last.applications === 2 && last.gross.eq(100)
    }
})
feature("a refused renewal holds only the second shipment and leaves the first paid", {
    when() {
        const {run,state,expire,docs} = group("declined", "alwaysDecline")
        run(0)
        expire()
        run(1)
        const holds = docs.map(d=>helper().lib.rows("mantle.order.OrderHoldReason",{orderId:d.orderId,holdTypeEnumId:"OhtPayment"}).length)
        return {holds, last:state()}
    },
    then({holds,last}) {
        holds.join() === "0,1"
        last.charges === "60" && last.status === "PmntAuthorized" && last.applications === 1
    }
})
feature("two captures can be replayed once and refunded from the collecting bank after undoing both invoices", {
    when() {
        const {run,paymentId} = group("refund")
        const {call,lib,rejected} = helper()
        const service = "mantle.account.PaymentServices."
        run(0)
        run(1)
        call("mantle.ledger.PaymentAutoPostServices.post#Payment", {paymentId})
        const cash = lib.rows("mantle.ledger.transaction.AcctgTrans",{paymentId})
            .filter(row=>row.acctgTransTypeEnumId === "AttIncomingPayment")
        const ids = new Set(cash.map(row=>row.paymentGatewayResponseId))
        const postings = lib.rows(payment+"Application",{paymentId})
        const undo = app => call(service + "unapply#PaymentApplication",{paymentApplicationId:app.paymentApplicationId})
        undo(postings.find(a=>a.sellerOrganizationPartyId===seller.org))
        const denied = rejected(service + "refund#SinglePayment",{paymentId,amount:10})
        undo(postings.find(a=>a.sellerOrganizationPartyId===other.org))
        const refund = call(service + "refund#SinglePayment",{paymentId,amount:40})
        const legs = lib.rows(payment+"Leg",{paymentId:refund.refundPaymentId})
        const applied = lib.rows(payment+"Application",{paymentId:refund.refundPaymentId,toPaymentId:paymentId})
        return {cash,ids,denied,refund:lib.one(response,{paymentGatewayResponseId:refund.paymentGatewayResponseId}),legs,applied}
    },
    then({cash,ids,denied,refund,legs,applied}) {
        cash.length === 2 && ids.size === 2 && cash.every(tx=>tx.paymentGatewayResponseId && tx.isPosted === "Y")
        denied.includes("GROUP_PAYMENT_APPLIED")
        refund.resultSuccess === "Y"
        legs.length === 1 && legs[0].organizationPartyId === seller.org && legs[0].legRole === "outgoing"
        applied.length === 1 && toDecimal(applied[0].amountApplied).eq(40)
    }
})
feature("a shared payment is not captured on a locked day", {
    when() {
        const {run, state, paymentId} = group("locked")
        const {call, lib} = helper()
        // asking it would fail as a missing service
        call("update#mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: "SPLIT_locked", captureServiceName: adapters + "none#PaymentCapture"})
        const key = {accountingLockId: "CAPTURE_LOCK"}
        call("create#mantle.ledger.config.AccountingLock", {...key, organizationPartyId: seller.org, lockScope: "all",
            lockThroughDate: seller.day, isHard: "Y", changeReason: "Audit"})
        let refused = ""
        try { run(0) } catch (error) { refused = String(error.message) }
        ec.message.clearErrors()
        lib.one("mantle.ledger.config.AccountingLock", key).delete()
        return {refused, last: state()}
    },
    then({refused, last}) {
        refused.includes("HARD_LOCK") && last.charges === "" && last.status === "PmntAuthorized"
    }
})
feature("a reconciled first capture holds the next shipment before the customer is charged again", {
    when() {
        const {run,state,docs,paymentId} = group("fixed")
        const {lib} = helper()
        run(0)
        const books = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
        for (const leg of lib.rows(payment + "Leg", {paymentId}))
            books.setLeg({paymentLegId: leg.paymentLegId, reconcileStatusId: "PmtrRec"})
        run(1)
        const holds = docs.map(d=>lib.rows("mantle.order.OrderHoldReason",{orderId:d.orderId,holdTypeEnumId:"OhtPayment"}).length)
        return {holds, last:state()}
    },
    then({holds,last}) {
        holds.join() === "0,1"
        last.charges === "60" && last.applications === 1 && last.gross.eq(60)
    }
})
feature("when one seller completes and the other cancels, the uncaptured rest of the authorization is released", {
    when() {
        const {run,state,docs,paymentId} = group("settle")
        const {call,lib} = helper()
        run(0)
        call("update#mantle.order.OrderHeader", {orderId: docs[0].orderId, statusId: "OrderCompleted"})
        const open = state()
        call("update#mantle.order.OrderHeader", {orderId: docs[1].orderId, statusId: "OrderCancelled"})
        const releases = lib.rows(response, {paymentId}).filter(r => r.paymentOperationEnumId === "PgoRelease")
        return {open, last: state(), amount: lib.one(payment, {paymentId}).amount, releases}
    },
    then({open, last, amount, releases}) {
        open.status === "PmntAuthorized"
        last.status === "PmntDelivered" && last.charges === "60" && last.applications === 1
        toDecimal(amount).eq(60) && releases.length === 1
    }
})
