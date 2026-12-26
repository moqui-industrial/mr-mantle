// What is still owed of the refunds of cancelled registrations (EventRegistrationRefunds.js, GatewaySends.js refundOutcome): a lost refund
// that its provider turns out to have declined is owed again, and one that Accounting made by hand is not, whatever became of the tries;
// a refund by hand counts once, for the place it was made for, and one that is not made yet ends none; two places of one payment never
// take one answer, and together they get no more than is left of it, the same whichever is sent first; those left to Accounting hide none of
// the others; an approval that stands or expired after a declined capture is released, or refunded once it is taken. Nothing is sent: test gateways, and the messages stay in
// the queue. Standalone (EventFixtures.js).
// Run: ./moq test mr-mantle --spec EventRefundsOwed
const {rows, system} = ec.resource.script("component://mr-mantle/test/marketing/MarketingSpecLib.js")
const {fixtures, must, waitFor, refunds, actions} = ec.resource.script("component://mr-mantle/test/work/EventFixtures.js")
const fx = fixtures("MKRO")
const {manager, paid, paymentOf, refundsMade, gatewayBy, refundBy, cancel, settled, refundByHand, failed, again} = fx
const E = "mantle.work.EventRegistrationServices."
const PAYMENTS = "mantle.account.PaymentServices."
const capture = ec.factory.getTool("MailCapture")
const ids = {}
const idOf = entered => entered.registrationIds[0]
const statesOf = list => list.map(entered => failed(idOf(entered)).state).join()
const setRegistration = (eventRegistrationId, values) =>
    system(() =>
        ec.entity
            .find("mantle.work.registration.EventRegistration")
            .condition("eventRegistrationId", eventRegistrationId)
            .updateAll(values)
    )
// a place whose refund failed before tries were counted, with no answer kept
const failedBefore = entered =>
    setRegistration(idOf(entered), {
        statusId: "EvrCancelled",
        refundStatusId: "ErfFailed",
        refundPercent: 100,
        refundTry: null
    })
const lookUp = (entered, service) => {
    const {paymentId} = refundsMade(entered).find(refund => refund.statusId === "PmntPromised")
    gatewayBy({detailsServiceName: service})
    system(() => call(PAYMENTS + "get#SinglePaymentGatewayDetails", {paymentId}))
    gatewayBy({detailsServiceName: "alwaysPending#PaymentDetails"})
}
const amounts = entered =>
    refundsMade(entered)
        .map(refund => refund.statusId.slice(4) + " " + refund.amount.toString())
        .sort()
        .join()
const reasons = eventRegistrationId => actions(eventRegistrationId, "EraRefunded").map(action => action.reason)
// paid, but its capture failed, so it is only authorized
function authorizedOnly(eventRegistrationOfferId, quantity) {
    gatewayBy({captureServiceName: "alwaysError#PaymentCapture"})
    const entered = fx.enter(eventRegistrationOfferId, 0, quantity)
    fx.startPayment(entered)
    fx.paymentArrives(entered)
    waitFor(() => actions(idOf(entered), "EraInvoiced").length)
    gatewayBy({captureServiceName: "alwaysApprove#PaymentCapture"})
    return entered
}

spec({
    setupSpec() {
        capture.enable()
        system(() => {
            fx.setup("Refunds owed")
            ids.told = fx.eventFor("TOLD", 9)
            ids.once = fx.eventFor("ONCE", 12)
            ids.pair = fx.eventFor("PAIR", 9)
            ids.order = fx.eventFor("ORDER", 9)
            ids.approved = fx.eventFor("APPROVED", 9)
            ids.held = fx.eventFor("HELD", 9)
        })
    },
    cleanupSpec() {
        capture.reset()
        login("john.doe")
    }
})

feature("a lost refund that its provider declined is sent again; a refund by Accounting ends one whatever became of it", {
    when() {
        const [lost, pending, before] = [1, 2, 3].map(() => paid(ids.told.offerId, 1))
        const all = [lost, pending, before]
        refundBy("alwaysUnknown#PaymentRefund")
        cancel(lost.registrationIds)
        settled(lost.registrationIds)
        refundBy("alwaysPending#PaymentRefund")
        cancel(pending.registrationIds)
        settled(pending.registrationIds)
        failedBefore(before)
        const first = statesOf(all)
        lookUp(lost, "foundDeclined#PaymentDetails")
        lookUp(pending, "alwaysDecline#PaymentDetails")
        const told = statesOf(all)
        // the provider has not decided Accounting's own refund of one yet
        refundByHand(before, "40")
        refundBy("alwaysApprove#PaymentRefund")
        refundByHand(pending, "40")
        const byHand = statesOf(all)
        lookUp(before, "alwaysApprove#PaymentDetails")
        const sent = all.map(entered => again(idOf(entered))).map(out => out.sentCount + " " + out.doneCount)
        settled(all.map(idOf))
        return {all, first, told, byHand, sent, amounts: all.map(amounts)}
    },
    then(r) {
        r.first == "unknown,unknown,unknown"
        r.told == "again,again,unknown"
        r.byHand == "again,done,unknown"
        r.sent.join() == "1 0,0 1,0 1"
        refunds(r.all.map(idOf)) == "ErfRefunded,ErfRefunded,ErfRefunded"
        r.amounts.join("|") == "Declined 40,Delivered 40|Declined 40,Delivered 40|Delivered 40"
    }
})

feature("a refund by hand counts once, for the place it was decided with; one that is not made yet ends no place", {
    when() {
        const {offerId} = ids.once
        const byGateway = (service, work) => {
            refundBy(service)
            work()
            refundBy("alwaysApprove#PaymentRefund")
        }
        const ask = (registrationIds, parameters) => {
            cancel(registrationIds, parameters)
            settled(registrationIds)
        }
        // made while the refund of the first place waits: it ends the second, and not the first as well
        const first = paid(offerId, 2)
        byGateway("alwaysPending#PaymentRefund", () => ask([first.registrationIds[0]]))
        refundByHand(first, "40")
        ask([first.registrationIds[1]])
        lookUp(first, "alwaysDecline#PaymentDetails")
        // taken off one place, whose rest waits: not off the other too
        const ten = paid(offerId, 2)
        const [one, other] = [...ten.registrationIds].sort()
        refundByHand(ten, "10")
        byGateway("alwaysPending#PaymentRefund", () => ask([other]))
        ask([one])
        lookUp(ten, "alwaysApprove#PaymentDetails")
        // made before a part was decided: it does not pay the part once that is declined
        const part = paid(offerId, 2)
        refundByHand(part, "40")
        byGateway("alwaysDecline#PaymentRefund", () => ask([idOf(part)], {refundPercent: "50"}))
        // not made yet: nothing is sent, and no place is refunded by it, whether it is made or declined then
        const [declined, made] = [
            ["40", "50"],
            ["20", "100"]
        ].map(([amount, refundPercent]) => {
            const entered = paid(offerId, 1)
            byGateway("alwaysPending#PaymentRefund", () => refundByHand(entered, amount))
            ask(entered.registrationIds, {refundPercent})
            return entered
        })
        const waits = [declined, made].map(entered => failed(idOf(entered)))
        const before = [declined, made].map(amounts)
        lookUp(declined, "alwaysDecline#PaymentDetails")
        lookUp(made, "alwaysApprove#PaymentDetails")
        const asked = [idOf(first), other, idOf(part), idOf(declined), idOf(made)]
        const sent = asked.map(again).map(out => out.sentCount + " " + out.doneCount)
        settled(asked)
        const all = [first, ten, part, declined, made]
        return {waits, before, sent, amounts: all.map(amounts), states: refunds([...asked, one, first.registrationIds[1]])}
    },
    then(r) {
        r.waits.map(told => told.state + " " + told.because).join() == "unknown waits,unknown waits"
        r.before.join() == "Promised 40,Promised 20"
        r.sent.join() == "1 0,0 1,1 0,1 0,1 0"
        r.states == Array(7).fill("ErfRefunded").join()
        r.amounts[0] == "Declined 40,Delivered 40,Delivered 40"
        r.amounts[1] == "Delivered 10,Delivered 30,Delivered 40"
        r.amounts[2] == "Delivered 20,Delivered 40"
        r.amounts[3] == "Declined 40,Delivered 20"
        r.amounts[4] == "Delivered 20,Delivered 20"
    }
})

feature("of two places of one payment each gets its own refund, whatever the other got, and together no more than is left", {
    when() {
        const {workEffortId, offerId} = ids.pair
        const [terms, kept] = [1, 2].map(() => paid(offerId, 2))
        const half = paid(offerId, 1)
        // nothing by the terms for one, Accounting gives it back all the same, then the other is cancelled
        cancel([terms.registrationIds[0]], {refundPercent: "0"})
        settled([terms.registrationIds[0]])
        refundByHand(terms, "40")
        cancel([terms.registrationIds[1]])
        // the refund of one was made and the server stopped before it was recorded; the other is asked for first
        const [one, other] = kept.registrationIds
        const {paymentId, fromPartyId, toPartyId} = paymentOf(kept)
        for (const id of [one, other])
            setRegistration(id, {statusId: "EvrCancelled", refundStatusId: "ErfRequested", refundPercent: 100, refundTry: 1})
        system(() => {
            call("create#mantle.account.method.PaymentGatewaySend", {
                paymentGatewayConfigId: fx.gateway,
                paymentOperationEnumId: "PgoRefund",
                paymentId,
                amount: "40.00",
                amountUomId: "USD",
                fromPartyId,
                toPartyId,
                organizationPartyId: toPartyId,
                operationKey: "evreg-refund-" + one,
                idempotencyKey: "mkrf-kept",
                sentDate: new Date(Date.now() - 2000),
                answeredDate: new Date(Date.now() - 1000),
                resultSuccess: "Y",
                referenceNum: "MKRF-KEPT"
            })
            for (const registrationId of [other, one]) call(E + "refund#RegistrationPayment", {registrationId})
        })
        // a half that was declined, and that Accounting then made; and a payment of which only a part was captured
        const part = authorizedOnly(offerId, 2)
        system(() => call(PAYMENTS + "capture#SinglePayment", {paymentId: paymentOf(part).paymentId, amount: "50.00"}))
        refundBy("alwaysDecline#PaymentRefund")
        cancel([idOf(half)], {refundPercent: "50"})
        cancel(part.registrationIds)
        settled([idOf(half), ...part.registrationIds])
        refundBy("alwaysApprove#PaymentRefund")
        refundByHand(half, "20")
        const halfTold = failed(idOf(half))
        const partTold = part.registrationIds.map(failed)
        // both places of one payment at one press
        const sent = must(manager(E + "send#RefundsAgain", {workEffortId}))
        const all = [terms, kept, part, half].flatMap(entered => entered.registrationIds)
        settled(all)
        return {terms, kept, part, half, halfTold, partTold, sent, states: refunds(all)}
    },
    then(r) {
        r.sent.sentCount == 2 && r.sent.doneCount == 1 && r.sent.keptCount == 0 && r.sent.errorCount == 0
        r.states == "ErfNone" + ",ErfRefunded".repeat(6)
        amounts(r.terms) == "Delivered 40,Delivered 40"
        amounts(r.kept) == "Delivered 40,Delivered 40"
        r.halfTold.state == "done" && amounts(r.half) == "Delivered 20"
        r.partTold.map(told => told.amountText + " " + told.short).join() == "$40.00 false,$10.00 true"
        amounts(r.part) == "Delivered 10,Delivered 40"
        reasons(r.part.registrationIds[1]).includes("Refunded $10.00, all that was left of the payment")
    }
})

feature("what a place gets is the same whichever is sent first; a refund by hand that was declined holds nothing up", {
    when() {
        const {offerId} = ids.order
        const byHand = (entered, amount, service = "alwaysApprove#PaymentRefund") => {
            refundBy(service)
            refundByHand(entered, amount)
        }
        const places = entered => [...entered.registrationIds].sort()
        const ask = (id, refundPercent, service = "alwaysApprove#PaymentRefund") => {
            refundBy(service)
            cancel([id], {refundPercent})
            settled([id])
            refundBy("alwaysApprove#PaymentRefund")
        }
        const told = list => list.map(id => failed(id).amountText).join()
        // declined, asked again and made, and then both places cancelled
        const asked = paid(offerId, 2)
        byHand(asked, "50", "alwaysDecline#PaymentRefund")
        byHand(asked, "50")
        for (const id of places(asked)) ask(id, "50")
        // both failed between two refunds by hand
        const both = paid(offerId, 2)
        const [one, other] = places(both)
        byHand(both, "5")
        ask(one, "100", "alwaysDecline#PaymentRefund")
        ask(other, "50", "alwaysDecline#PaymentRefund")
        byHand(both, "5")
        const before = told([one, other])
        again(one)
        settled([one])
        const after = told([other])
        again(other)
        // the refund by hand after the failure of the second is its own, though an older one ended the first
        const ended = paid(offerId, 2)
        const [first, second] = places(ended)
        byHand(ended, "40")
        ask(first, "100")
        ask(second, "50", "alwaysDecline#PaymentRefund")
        byHand(ended, "20")
        const {state} = failed(second)
        const sent = again(second)
        settled([other, second])
        const all = [asked, both, ended]
        return {before, after, state, sent, amounts: all.map(amounts), states: refunds(all.flatMap(places))}
    },
    then(r) {
        r.states == Array(6).fill("ErfRefunded").join()
        r.amounts[0] == "Delivered 10,Delivered 20,Delivered 50"
        r.before == "$35.00,$20.00" && r.after == "$20.00"
        r.amounts[1] == "Delivered 20,Delivered 35,Delivered 5,Delivered 5"
        r.state == "done" && r.sent.sentCount == 0 && r.sent.doneCount == 1
        r.amounts[2] == "Delivered 20,Delivered 40"
    }
})

feature("refunds left to Accounting do not hide the ones after them; an approval that still stands is not taken for a refund", {
    when() {
        const {workEffortId, offerId} = ids.held
        const authorized = authorizedOnly(offerId, 1)
        gatewayBy({releaseServiceName: "alwaysDecline#PaymentRelease"})
        cancel(authorized.registrationIds)
        settled(authorized.registrationIds)
        const before = paid(offerId, 1)
        failedBefore(before)
        const declined = paid(offerId, 1)
        refundBy("alwaysDecline#PaymentRefund")
        cancel(declined.registrationIds)
        settled(declined.registrationIds)
        refundBy("alwaysApprove#PaymentRefund")
        const {paymentId} = paymentOf(authorized)
        gatewayBy({captureServiceName: "alwaysDecline#PaymentCapture"})
        system(() => call(PAYMENTS + "capture#SinglePayment", {paymentId}))
        const standing = [paymentOf(authorized).statusId, failed(idOf(authorized)).state]
        // with a batch smaller than those left to Accounting
        const found = must(manager(E + "find#FailedRefunds", {workEffortId, batchSize: 1}))
        const sent = must(manager(E + "send#RefundsAgain", {workEffortId, batchSize: 1}))
        settled(declined.registrationIds)
        // Accounting releases it
        gatewayBy({releaseServiceName: "alwaysApprove#PaymentRelease"})
        system(() => call(PAYMENTS + "release#SinglePayment", {paymentId}))
        const released = failed(idOf(authorized))
        const recorded = again(idOf(authorized))
        return {authorized, declined, standing, found, sent, released, recorded}
    },
    then(r) {
        r.standing.join() == "PmntDeclined,accounting"
        r.found.failedCount == 3 && r.found.againCount == 1 && r.found.unknownCount == 1 && r.found.accountingCount == 1
        r.found.leftCount == 0
        r.sent.sentCount == 1 && r.sent.keptCount == 2
        refunds(r.declined.registrationIds) == "ErfRefunded" && amounts(r.declined) == "Delivered 40"
        r.released.state == "done" && r.released.because == "released" && r.recorded.doneCount == 1
        reasons(idOf(r.authorized)).includes("The payment's authorization was released")
        refundsMade(r.authorized).length == 0
    }
})

feature(
    "an approval after a declined capture is released with its last place, or refunded once it is taken, expired or not; one taken never released",
    {
        when() {
            const {offerId} = ids.approved
            const capture = (entered, service) => {
                gatewayBy({captureServiceName: service})
                system(() => call(PAYMENTS + "capture#SinglePayment", {paymentId: paymentOf(entered).paymentId}))
            }
            const released = entered =>
                rows("mantle.account.method.PaymentGatewayResponse", {
                    operationKey: "evreg-release-" + paymentOf(entered).paymentId
                }).length
            const expired = entered =>
                system(() =>
                    ec.entity
                        .find("mantle.account.method.PaymentGatewayResponse")
                        .condition({paymentId: paymentOf(entered).paymentId, paymentOperationEnumId: "PgoAuthorize"})
                        .updateAll({authorizationExpiresDate: new Date(Date.now() - 1000)})
                )
            // one place cancelled before the capture is declined, one after it and one once the approval has expired, the last kept
            const four = authorizedOnly(offerId, 4)
            const waiting = four.registrationIds.slice(0, 3)
            cancel([waiting[0]])
            capture(four, "alwaysDecline#PaymentCapture")
            cancel([waiting[1]])
            expired(four)
            cancel([waiting[2]])
            const handOver = () =>
                system(() => {
                    for (const registrationId of waiting) call(E + "refund#RegistrationPayment", {registrationId})
                })
            handOver()
            const held = {
                status: paymentOf(four).statusId,
                states: refunds(waiting),
                text: must(manager(E + "get#Registration", {registrationId: waiting[1]})).registration.refundText
            }
            // Accounting authorizes it again, a second approval, and takes it whole
            gatewayBy({authorizeServiceName: "alwaysApprove#PaymentAuthorization"})
            system(() => {
                const {paymentId} = paymentOf(four)
                call("update#mantle.account.method.PaymentGatewayConfig", {
                    paymentGatewayConfigId: fx.gateway,
                    detailsServiceName: null
                })
                call(PAYMENTS + "authorize#SinglePayment", {paymentId})
            })
            gatewayBy({
                authorizeServiceName: "hostedAuthorize#PaymentAuthorization",
                detailsServiceName: "alwaysPending#PaymentDetails"
            })
            capture(four, "alwaysApprove#PaymentCapture")
            handOver()
            settled(waiting)
            // the last place, of an order that was paid in cash since, and one whose approval has expired
            const [last, over] = [1, 2].map(() => {
                const entered = authorizedOnly(offerId, 1)
                capture(entered, "alwaysDecline#PaymentCapture")
                return entered
            })
            const {orderId} = paymentOf(last)
            const {orderPartSeqId} = rows("mantle.order.OrderPart", {orderId})[0]
            const cash = system(
                () =>
                    call("mantle.order.OrderServices.add#OrderPartPayment", {
                        orderId,
                        orderPartSeqId,
                        paymentInstrumentEnumId: "PiCash",
                        amount: "40.00",
                        statusId: "PmntDelivered",
                        effectiveDate: new Date()
                    }).paymentId
            )
            expired(over)
            for (const {registrationIds} of [last, over]) {
                cancel(registrationIds)
                settled(registrationIds)
            }
            gatewayBy({captureServiceName: "alwaysApprove#PaymentCapture"})
            return {four, waiting, held, last, over, cash, releases: [four, last, over].map(released)}
        },
        then(r) {
            r.held.status == "PmntDeclined" && r.held.text == "Refund requested"
            r.held.states == "ErfRequested,ErfRequested,ErfRequested"
            paymentOf(r.four).statusId == "PmntDelivered" && refunds(r.waiting) == "ErfRefunded,ErfRefunded,ErfRefunded"
            amounts(r.four) == "Delivered 40,Delivered 40,Delivered 40"
            r.releases.join() == "0,1,0"
            refunds(r.last.registrationIds) == "ErfRefunded" && refundsMade(r.last).length == 0
            reasons(idOf(r.last))[0].startsWith("The payment's authorization was released; payment " + r.cash + " of the order was taken")
            refunds(r.over.registrationIds) == "ErfNone" && reasons(idOf(r.over))[0] == "Nothing was taken"
        }
    }
)
