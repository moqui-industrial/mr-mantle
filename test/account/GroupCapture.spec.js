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
        seller.bankId = helper().call("mantle.account.PaymentMethodServices.create#BankAccount", {ownerPartyId: seller.org,
            bankName: "Capture bank", routingNumber: "021000021", accountNumber: "7770009876", typeEnumId: "BatChecking",
            currencyUomId: "USD"}).paymentMethodId
    },
    cleanupSpec() {
        for (const org of [seller?.org, other?.org]) if (org) helper().base.cleanupLocks(org)
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
})
function group(mode, renew = "alwaysApprove", extra = {}) {
    const h = helper()
    const {call, lib} = h
    const paymentGatewayConfigId = "SPLIT_" + mode
    call("create#mantle.account.method.PaymentGatewayConfig", {
        paymentGatewayConfigId, paymentGatewayTypeEnumId: "PgtTest", description: "Two shipment test",
        supportsMultipleCaptures: mode.startsWith("once") ? "N" : "Y",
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
        orderId, isGroupPayment:"Y", paymentRefNum:"ONE", statusId:"PmntAuthorized", ...extra}).paymentId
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
feature("a discounted group is charged its net total by a gateway that takes one capture, and a later discount leaves credit", {
    when() {
        const {run, state, docs, paymentId} = group("once_net")
        const {call, lib} = helper()
        // $10 off the second seller's order before anything is captured
        const total = grandTotal => lib.one("mantle.order.OrderHeader", {orderId: docs[1].orderId}).set("grandTotal", grandTotal).update()
        total(30)
        run(0)
        const first = {...state(), amount: lib.one(payment, {paymentId}).amount}
        // and $5 more after it: nothing is captured or refunded for it
        total(25)
        const offer = ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js").payments(docs[1].orderId)[0]
        call("mantle.account.PaymentServices.apply#InvoicePayment", {paymentId, invoiceId: docs[1].invoiceId, amount: offer.applicableAmount})
        return {first, offer, last: state(), credit: call("mantle.account.PaymentServices.get#PaymentTotals", {paymentId}).unappliedTotal}
    },
    then({first, offer, last, credit}) {
        first.charges === "90" && first.status === "PmntDelivered" && toDecimal(first.amount).eq(90)
        toDecimal(offer.applicableAmount).eq(25)
        last.charges === "90" && last.applications === 2 && toDecimal(credit).eq(5)
    }
})
feature("a renewal approved in a change that then failed is not asked for again: the next try captures from it", {
    when() {
        const {run, state, expire, paymentId} = group("multiple_kept")
        run(0)
        expire()
        // the change ends after the renewal and before the capture
        const captureBy = captureServiceName =>
            ec.transaction.runUseOrBegin(null, "Change the test gateway", () =>
                helper().call("update#mantle.account.method.PaymentGatewayConfig", {
                    paymentGatewayConfigId: "SPLIT_multiple_kept",
                    captureServiceName
                })
            )
        captureBy(null)
        let failed = ""
        try {
            ec.transaction.runRequireNew(null, "Spec", () => {
                run(1)
                throw new Error("a later change failed")
            })
        } catch (error) {
            failed = String(error.message)
        }
        const lost = state()
        captureBy(adapters + "alwaysApprove#PaymentCapture")
        run(1)
        return {failed, lost, last: state(), reference: helper().lib.one(payment, {paymentId}).paymentRefNum}
    },
    then({failed, lost, last, reference}) {
        failed.includes("a later change failed")
        lost.authorized === "100" && lost.charges === "60"
        last.authorized === "40,100" && last.charges === "40,60" && last.status === "PmntDelivered"
        reference === "TEST"
    }
})
feature("a capture made in a change that then failed is not asked for again, though the next try has another invoice", {
    when() {
        const {run, money, docs, paymentId} = late("multiple_undone", "alwaysApprove")
        const {invoiceId} = docs[0]
        let failed = ""
        try {
            ec.transaction.runRequireNew(null, "Spec", () => {
                docs[0].invoiceId = helper().invoice(seller, "60", "receivable", {toPartyId: seller.customer})
                ec.entity.find("mantle.order.OrderItemBilling").condition({invoiceId}).updateAll({invoiceId: docs[0].invoiceId})
                run(0)
                throw new Error("a later change failed")
            })
        } catch (error) {
            failed = String(error.message)
        }
        docs[0].invoiceId = invoiceId
        const refused = helper().rejected("update#" + payment, {paymentId, statusId: "PmntDelivered",
            lastUpdatedStamp: helper().lib.one(payment, {paymentId}).lastUpdatedStamp})
        const lost = money()
        run(0)
        const first = money()
        run(1)
        return {failed, refused, lost, first, last: money()}
    },
    then({failed, refused, lost, first, last}) {
        failed.includes("a later change failed")
        refused.includes("GROUP_CAPTURE_PENDING")
        lost.asked === 0 && lost.applications === 0
        first.charges === "60" && first.asked === 1 && first.applications === 1 && first.legs === "60" && first.posted && first.linked
        last.charges === "40,60" && last.status === "PmntDelivered" && last.applications === 2
    }
})
feature("a renewal whose answer was lost is found by its lookup, and the next try captures from it", {
    when() {
        const {run, ask, expire, money, paymentId} = late("multiple_found", "alwaysApprove")
        const {call, lib} = helper()
        const authorizeBy = verb => call("update#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: "SPLIT_multiple_found", authorizeServiceName: adapters + verb + "#PaymentAuthorization"})
        run(0)
        expire()
        authorizeBy("alwaysUnknown")
        run(1)
        const waiting = money()
        ask()
        const {paymentRefNum, paymentAuthCode, statusId} = lib.one(payment, {paymentId})
        authorizeBy("alwaysDecline")
        run(1)
        return {waiting, paymentRefNum, paymentAuthCode, statusId, last: money()}
    },
    then({waiting, paymentRefNum, paymentAuthCode, statusId, last}) {
        waiting.charges === "60" && waiting.authorized === "100"
        paymentRefNum.startsWith("TEST-") && paymentAuthCode === "TESTFOUND" && statusId === "PmntAuthorized"
        last.authorized === "40,100" && last.charges === "40,60" && last.status === "PmntDelivered"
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
// A shared payment whose gateway answers its captures this way, and what its movements came to
function late(mode, capture, details = "alwaysApprove") {
    const made = group(mode)
    const {call, lib} = helper(), {paymentId} = made
    const answer = (captures, lookup = details) => call("update#mantle.account.method.PaymentGatewayConfig", {
        paymentGatewayConfigId: "SPLIT_" + mode, captureServiceName: adapters + captures + "#PaymentCapture",
        detailsServiceName: adapters + lookup + "#PaymentDetails"})
    answer(capture)
    const total = (i, grandTotal) =>
        lib.one("mantle.order.OrderHeader", {orderId: made.docs[i].orderId}).set("grandTotal", grandTotal).update()
    const ask = () => call("mantle.account.PaymentServices.get#SinglePaymentGatewayDetails", {paymentId})
    const numbers = rows => rows.map(row => toDecimal(row.amount).toNumber()).sort((a, b) => a - b).join()
    const money = () => {
        const legs = lib.rows(payment + "Leg", {paymentId})
        const cash = lib.rows("mantle.ledger.transaction.AcctgTrans", {paymentId}).filter(tx => tx.acctgTransTypeEnumId === "AttIncomingPayment")
        return {...made.state(), amount: toDecimal(lib.one(payment, {paymentId}).amount).toNumber(), legs: numbers(legs),
            linked: legs.every(leg => leg.paymentGatewayResponseId && leg.acctgTransId), posted: cash.every(tx => tx.isPosted === "Y"),
            cash: numbers(cash.flatMap(tx => lib.rows("mantle.ledger.transaction.AcctgTransEntry", {acctgTransId: tx.acctgTransId})
                .filter(row => row.debitCreditFlag === "D"))), asked: lib.rows(response, {paymentId}).filter(r => r.paymentOperationEnumId === "PgoCapture").length}
    }
    return {...made, answer, total, ask, money}
}
feature("a discounted capture answered late, pending or lost, is recorded at the amount taken", {
    when() {
        const results = ["alwaysPending", "alwaysUnknown"].map(capture => {
            const {run, total, ask, money, paymentId} = late("once_late_" + capture.slice(6), capture)
            total(1, 30)
            run(0)
            const waiting = money()
            // nobody can deliver it at the authorized amount before the answer is known
            const refused = helper().rejected("update#" + payment, {paymentId, statusId: "PmntDelivered",
                lastUpdatedStamp: helper().lib.one(payment, {paymentId}).lastUpdatedStamp})
            ask()
            ask()
            const found = money()
            run(0)
            run(1)
            return {waiting, refused, found, last: money()}
        })
        return {results}
    },
    then({results}) {
        for (const {waiting, refused, found, last} of results) {
            assert(waiting.charges === "" && waiting.legs === "" && waiting.cash === "", "nothing taken yet")
            assert(refused.includes("GROUP_CAPTURE_PENDING"), refused)
            assert(found.status === "PmntDelivered" && found.amount === 90 && found.charges === "90", "delivered at 90: " + JSON.stringify(found))
            assert(found.legs === "90" && found.linked && found.posted && found.cash === "90", "moved and posted at 90: " + JSON.stringify(found))
            assert(last.applications === 2 && last.asked === 1, "applied from the one capture")
        }
    }
})
feature("with several captures each late one is recorded at its own amount, and the rest stays authorized", {
    when() {
        const {run, answer, ask, money} = late("multiple_late", "alwaysPending")
        run(0)
        ask()
        const first = money()
        run(0)
        // the second shipment's answer is lost: the payment's status cannot tell whether it was taken, its lookup does
        answer("alwaysUnknown", "alwaysPending")
        run(1)
        ask()
        const waiting = money()
        answer("alwaysUnknown")
        run(1)
        return {first, waiting, last: money()}
    },
    then({first, waiting, last}) {
        first.status === "PmntAuthorized" && first.amount === 100 && first.legs === "60" && first.cash === "60" && first.linked
        waiting.status === "PmntAuthorized" && waiting.legs === "60" && waiting.applications === 1
        last.status === "PmntDelivered" && last.legs === "40,60" && last.cash === "40,60" && last.linked && last.applications === 2
        last.asked === 2
    }
})
feature("whoever ships for the second seller, and does not find the first one's payment, has its capture looked up", {
    when() {
        const {run, answer, money, docs, paymentId} = late("multiple_ship", "alwaysApprove")
        run(0)
        const userId = helper().user(other, "SHIPPER", ["SHIPMENT_PACK", "SHIPMENT_SHIP"])
        const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
        const settle = "mantle.account.PaymentServices.apply#OrderPaymentsToInvoice"
        ec.transaction.runRequireNew(null, "The shipper's grant was not made", () => grants.services(userId, [settle]))
        // beneath the service that settles the invoice of what was shipped, which has checked the shipment (GroupPayment.js)
        const capture = () => {
            try {
                return grants.granted(userId, () => {
                    ec.artifactExecution.push(settle, "AT_SERVICE", "AUTHZA_ALL", true)
                    try {
                        return ec.transaction.runUseOrBegin(null, "Capture for the shipment", () => captures().captureGroup({...docs[1], paymentId}))
                    } finally {
                        ec.artifactExecution.pop()
                    }
                })
            } finally {
                login("john.doe")
                ec.artifactExecution.disableAuthz()
            }
        }
        answer("alwaysUnknown")
        const lost = {...capture(), ...money()}
        return {lost, found: {...capture(), ...money()}}
    },
    then({lost, found}) {
        lost.held && lost.charges === "60" && lost.asked === 2
        !found.held && found.charges === "40,60" && found.asked === 2 && found.cash === "40,60"
    }
})
feature("a capture with no answer is looked up before another amount is asked for", {
    when() {
        const results = ["alwaysApprove", "notFound"].map(details => {
            const {run, total, answer, money} = late("once_retry_" + details.slice(0, 3), "alwaysUnknown", details)
            run(0)
            total(1, 30)
            answer("alwaysApprove")
            run(0)
            return money()
        })
        return {results}
    },
    then({results}) {
        const [made, none] = results
        // the gateway did the first, so nothing more is taken; it has none, so the discounted total is
        made.charges === "100" && made.asked === 1 && made.amount === 100 && made.applications === 1
        none.charges === "90" && none.asked === 2 && none.amount === 90 && none.legs === "90" && none.applications === 1
    }
})
feature("a capture recorded but not posted is posted before the next shipment, which is not held", {
    when() {
        const {run, money, paymentId, docs} = late("multiple_unposted", "alwaysApprove")
        helper().call("create#" + response, {paymentId, paymentGatewayConfigId: "SPLIT_multiple_unposted", amount: 60, amountUomId: "USD",
            referenceNum: "TEST", resultSuccess: "Y", paymentOperationEnumId: "PgoCapture", captureInvoiceId: docs[0].invoiceId,
            transactionDate: ec.user.nowTimestamp})
        run(0)
        const first = money()
        run(1)
        return {first, last: money()}
    },
    then({first, last}) {
        first.asked === 1 && first.applications === 1 && first.legs === "60" && first.posted && first.linked
        last.charges === "40,60" && last.applications === 2 && last.status === "PmntDelivered"
    }
})
feature("money found taken on a day since locked is delivered, its posting waiting in the error journal", {
    when() {
        const {run, total, ask, money} = late("once_shut", "alwaysPending")
        const {call, lib} = helper()
        total(1, 30)
        run(0)
        const key = {accountingLockId: "CAPTURE_LATE_LOCK"}
        call("create#mantle.ledger.config.AccountingLock", {...key, organizationPartyId: seller.org, lockScope: "all",
            lockThroughDate: seller.day, isHard: "Y", changeReason: "Audit"})
        ask()
        // its invoice waits for finance to post it, and nothing is taken again
        run(0)
        lib.one("mantle.ledger.config.AccountingLock", key).delete()
        return {last: money()}
    },
    then({last}) {
        last.status === "PmntDelivered" && last.amount === 90 && last.legs === "90" && last.linked
        !last.posted && last.applications === 0 && last.asked === 1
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
// The shared payment's bank lines: one for each capture, the day's date
function bankLine(fitId, amount) {
    const {call} = helper()
    const reconciliation = "mantle.account.ReconciliationServices."
    const key = {paymentMethodId: seller.bankId, fitId}
    call(reconciliation + "create#PaymentMethodTrans", {...key, postedDate: ec.user.nowTimestamp, transAmount: amount, transType: "PMTT_CREDIT"})
    const line = () => helper().lib.one("mantle.account.method.PaymentMethodTrans", key)
    const offered = () => call(reconciliation + "find#BankLineCandidates", key).candidateRows.filter(row => row.kind === "payment")
    const step = (name, more = {}) => call(reconciliation + name + "#PaymentMethodTrans", {...key, ...more})
    return {line, offered, step}
}
feature("each capture reconciles with its own bank line, the first while the rest is not captured, and undoing one leaves the other", {
    when() {
        const {run, state, paymentId} = group("bank", "alwaysApprove", {toPaymentMethodId: seller.bankId})
        const {call, lib, rejected} = helper()
        const service = "mantle.account.PaymentServices.", T = "mantle.ledger.transaction.AcctgTrans"
        const legs = () => lib.rows(payment + "Leg", {paymentId}).sort((a, b) => toDecimal(b.amount).compare(a.amount))
        const states = () => legs().map(leg => leg.reconcileStatusId).join()
        const before = legs().length
        run(0)
        const first = bankLine("CAPTURE-60", "60")
        const offered = first.offered().filter(row => row.id === paymentId)
        const whole = bankLine("CAPTURE-100", "100")
        const refusedWhole = rejected("mantle.account.ReconciliationServices.reconcile#PaymentMethodTrans",
            {paymentMethodId: seller.bankId, fitId: "CAPTURE-100", paymentId})
        whole.step("unreconcile")
        first.step("reconcile", {paymentId})
        const partly = state()
        // the reconciled movement does not hold the next shipment's capture
        run(1)
        const second = bankLine("CAPTURE-40", "40")
        second.step("reconcile", {paymentId, paymentLegId: legs()[1].paymentLegId})
        const both = states()
        const postings = legs().map(leg => lib.one(T, {acctgTransId: leg.acctgTransId}))
        const own = legs().every((leg, i) => postings[i].paymentGatewayResponseId === leg.paymentGatewayResponseId)
        first.step("unreconcile")
        const undone = {states: states(), first: first.line().paymentLegId, second: second.line().paymentLegId}
        first.step("reconcile", {paymentId})
        for (const app of lib.rows(payment + "Application", {paymentId}))
            call(service + "unapply#PaymentApplication", {paymentApplicationId: app.paymentApplicationId})
        const refund = call(service + "refund#SinglePayment", {paymentId, amount: 40})
        const refundLegs = lib.rows(payment + "Leg", {paymentId: refund.refundPaymentId})
        return {before, offered, refusedWhole, partly, both, own, undone, last: state(), after: states(), refundLegs, legs: legs(),
            lines: [first, second].map(row => row.line().paymentLegId).join()}
    },
    then({before, offered, refusedWhole, partly, both, own, undone, last, after, refundLegs, legs, lines}) {
        before === 0
        offered.length === 1 && offered[0].value === "payment:" + offered[0].id + ":" + legs[0].paymentLegId
        refusedWhole.includes("PAYMENT_MISMATCH")
        partly.status === "PmntAuthorized" && partly.charges === "60"
        last.charges === "40,60" && last.status === "PmntDelivered"
        both === "PmtrRec,PmtrRec" && own
        undone.states === "PmtrNot,PmtrRec" && undone.first == null && undone.second === legs[1].paymentLegId
        after === "PmtrRec,PmtrRec" && lines === legs.map(leg => leg.paymentLegId).join()
        refundLegs.length === 1 && toDecimal(refundLegs[0].amount).eq(40) && refundLegs[0].reconcileStatusId === "PmtrNot"
    }
})
feature("a posting of one capture reversed and made again is linked to its own movement", {
    when() {
        const {run, paymentId} = group("repost")
        const {call, lib} = helper()
        run(0)
        run(1)
        const link = () => Object.fromEntries(lib.rows(payment + "Leg", {paymentId}).map(leg => [String(toDecimal(leg.amount).toNumber()), leg.acctgTransId]))
        const first = link()
        for (const app of lib.rows(payment + "Application", {paymentId}))
            call("mantle.account.PaymentServices.unapply#PaymentApplication", {paymentApplicationId: app.paymentApplicationId})
        call("mantle.ledger.LedgerServices.post#ReverseAcctgTrans", {acctgTransId: first["60"], reviewed: true})
        call("mantle.ledger.PaymentAutoPostServices.post#Payment", {paymentId})
        const last = link()
        const live = lib.rows("mantle.ledger.transaction.AcctgTrans", {paymentId, acctgTransTypeEnumId: "AttIncomingPayment"})
            .filter(tx => !tx.reversedByAcctgTransId && !tx.reverseOfAcctgTransId)
        return {first, last, live}
    },
    then({first, last, live}) {
        last["40"] === first["40"] && last["60"] !== first["60"]
        live.length === 2 && live.some(tx => tx.acctgTransId === last["60"])
    }
})
feature("a payment captured twice is one row in every list and counted once in every sum", {
    when() {
        const {run, paymentId} = group("lists")
        const {lib} = helper()
        run(0)
        run(1)
        const key = {paymentId, organizationPartyId: seller.org}
        const views = ["AndOrganization", "OrgFindView", "Finance", "LifecycleBalance"].map(name => payment + name)
            .concat("mantle.account.payment.SettlementPaymentBalance")
        const total = lib.find(payment + "OrgSummary", {organizationPartyId: seller.org}).condition("fromPartyId", seller.customer)
            .selectField("paymentCount,amountTotal").one()
        const each = lib.rows(payment + "AndOrganization", {organizationPartyId: seller.org, fromPartyId: seller.customer})
        const applied = lib.find(payment + "OrgAndApplicationSummary", key).selectField("paymentId,amount,amountApplied").list()
        return {rows: views.map(name => lib.find(name, key).count()).join(), applied, movements: lib.rows(payment + "LegAndPayment", key),
            total, each, open: lib.one(payment + "OrgFindView", key).reconcileStatusId}
    },
    then({rows, applied, movements, total, each, open}) {
        rows === "1,1,1,1,1"
        applied.length === 1 && toDecimal(applied[0].amountApplied).eq(100)
        movements.length === 2 && movements.every(row => row.movementDate && row.legRole === "incoming")
        total.amountTotal.eq(each.reduce((sum, row) => sum.add(row.amount), toDecimal(0)))
        toDecimal(total.paymentCount).eq(each.length)
        open === "PmtrNot"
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
