// The refund of a cancelled registration (EventRegistrationRefunds.js) that failed is sent again (find#FailedRefunds, send#RefundsAgain)
// only when it was declined, or never sent, for certain: once however often and by how many it is asked for, for what is left of the
// payment then, its history saying who and what came of it; one whose outcome is not known stays as it is. Nothing is sent: test
// gateways, and the messages stay in the queue.
// Standalone (EventFixtures.js).
// Run: ./moq test mr-mantle --spec EventRefunds
const {rows, system} = ec.resource.script("component://mr-mantle/test/marketing/MarketingSpecLib.js")
const {fixtures, must, waitFor, refunds, total} = ec.resource.script("component://mr-mantle/test/work/EventFixtures.js")
const fx = fixtures("MKRF")
const {manager, paid, paymentOf, refundsMade, refundBy} = fx
const E = "mantle.work.EventRegistrationServices."
const capture = ec.factory.getTool("MailCapture")
const ids = {}
const idOf = entered => entered.registrationIds[0]
const cancel = (registrationIds, parameters = {}) =>
    must(manager(E + "change#Registrations", {action: "cancel", registrationIds, reason: "Asked by phone", ...parameters}))
const settled = registrationIds => waitFor(() => !refunds(registrationIds).includes("ErfRequested"))
const refundedOf = entered => total(refundsMade(entered)).toString()
const actions = (eventRegistrationId, actionEnumId) =>
    rows("mantle.work.registration.EventRegistrationAction", {eventRegistrationId, actionEnumId})
// Accounting refunds a part of a payment by itself
const refundByHand = (entered, amount) =>
    system(() => call("mantle.account.PaymentServices.refund#SinglePayment", {paymentId: paymentOf(entered).paymentId, amount}))
const failed = registrationId => must(manager(E + "get#Registration", {registrationId})).failedRefund
const again = registrationId =>
    manager(E + "send#RefundsAgain", {
        registrationId,
        expectedRevision: must(manager(E + "get#Registration", {registrationId})).registration.revision
    })

spec({
    setupSpec() {
        capture.enable()
        system(() => {
            fx.setup("Refunds")
            ids.again = fx.eventFor("AGAIN", 9)
            ids.many = fx.eventFor("MANY", 9)
        })
    },
    cleanupSpec() {
        capture.reset()
        login("john.doe")
    }
})

feature(
    "a declined refund is sent again, once each time, for what is left of its payment, and its history says who and what came of it",
    {
        when() {
            const {offerId} = ids.again
            const [declined, partly, byHand, unsent] = [1, 2, 3, 4].map(() => paid(offerId, 1))
            const three = [declined, partly, byHand].map(idOf)
            refundBy("alwaysDecline#PaymentRefund")
            cancel(three)
            settled(three)
            refundBy("unsent#PaymentRefund")
            cancel(unsent.registrationIds)
            settled(unsent.registrationIds)
            const first = {refunds: refunds([...three, idOf(unsent)]), told: failed(idOf(declined)), unsent: failed(idOf(unsent))}
            // declined twice
            refundBy("alwaysDecline#PaymentRefund")
            const second = again(idOf(declined))
            settled([idOf(declined)])
            const secondTold = failed(idOf(declined))
            // Accounting refunds a part of one and all of another meanwhile
            refundBy("alwaysApprove#PaymentRefund")
            refundByHand(partly, "15")
            refundByHand(byHand, "40")
            const partlyTold = failed(idOf(partly))
            const third = [declined, partly, byHand, unsent].map(entered => again(idOf(entered)))
            settled([...three, idOf(unsent)])
            const more = again(idOf(declined))
            return {declined, partly, byHand, unsent, first, second, secondTold, partlyTold, third, more}
        },
        then(r) {
            r.first.refunds == "ErfFailed,ErfFailed,ErfFailed,ErfFailed"
            r.first.told.state == "again" && r.first.told.amountText == "$40.00" && r.first.told.refundedBeforeText == ""
            r.first.unsent.state == "again"
            r.second.sentCount == 1 && r.second.sentText == "$40.00" && r.secondTold.state == "again"
            r.partlyTold.amountText == "$25.00" && r.partlyTold.refundedBeforeText == "$15.00"
            r.third.map(out => out.sentCount + " " + out.doneCount).join() == "1 0,1 0,0 1,1 0"
            refunds([r.declined, r.partly, r.byHand, r.unsent].map(idOf)) == "ErfRefunded,ErfRefunded,ErfRefunded,ErfRefunded"
            refundsMade(r.declined).length == 1 && refundsMade(r.unsent).length == 1 && refundsMade(r.byHand).length == 1
            refundsMade(r.partly).length == 2 && refundedOf(r.partly) == "40"
            r.more.sentCount == 0 && r.more.doneCount == 1
            actions(idOf(r.declined), "EraRefundAgain")
                .map(action => action.actorUserId)
                .join() == [fx.users.manager, fx.users.manager].join()
            actions(idOf(r.declined), "EraRefunded")
                .map(action => action.reason)
                .sort()
                .join("|") ==
                "Refunded $40.00|The payment provider declined the refund of $40.00|The payment provider declined the refund of $40.00"
            actions(idOf(r.unsent), "EraRefunded").some(action =>
                action.reason.endsWith("was not sent: The payment is not settled yet")
            )
        }
    }
)

feature("an event's declined refunds are sent again together, by two people at once too; one whose outcome is not known is not", {
    when() {
        const {workEffortId, offerId} = ids.many
        const entered = [paid(offerId, 2), paid(offerId, 1)]
        const lost = paid(offerId, 1)
        const declined = entered.flatMap(one => one.registrationIds)
        refundBy("alwaysDecline#PaymentRefund")
        cancel(declined)
        settled(declined)
        refundBy("alwaysUnknown#PaymentRefund")
        cancel(lost.registrationIds)
        settled(lost.registrationIds)
        refundBy("alwaysApprove#PaymentRefund")
        const found = must(manager(E + "find#FailedRefunds", {workEffortId}))
        const sent = parallel(
            2,
            (thread, args) => {
                ec.user.internalLoginUser(args.user)
                ec.artifactExecution.disableAuthz()
                const out = ec.service.sync().name(args.service).parameters({workEffortId: args.workEffortId}).call()
                return {sentCount: out.sentCount, others: out.underWayCount + out.doneCount, errorCount: out.errorCount}
            },
            {user: fx.users.manager, service: E + "send#RefundsAgain", workEffortId},
            {transaction: false}
        )
        settled(declined)
        const left = must(manager(E + "find#FailedRefunds", {workEffortId}))
        const lostTold = failed(idOf(lost))
        const lostMade = refundsMade(lost).length
        // the lookup finds that the gateway did it
        system(() =>
            call("update#mantle.account.method.PaymentGatewayConfig", {
                paymentGatewayConfigId: fx.gateway,
                detailsServiceName: "mantle.account.PaymentTestServices.alwaysApprove#PaymentDetails"
            })
        )
        system(() =>
            call("mantle.account.PaymentServices.get#SinglePaymentGatewayDetails", {paymentId: refundsMade(lost)[0].paymentId})
        )
        const toldNow = failed(idOf(lost))
        const recorded = again(idOf(lost))
        return {entered, lost, declined, found, sent, left, lostTold, lostMade, toldNow, recorded}
    },
    then(r) {
        r.found.failedCount == 4 && r.found.againCount == 3 && r.found.againText == "$120.00" && r.found.unknownCount == 1
        r.sent.reduce((sum, out) => sum + out.sentCount, 0) == 3 && r.sent.every(out => out.errorCount == 0)
        refunds(r.declined) == "ErfRefunded,ErfRefunded,ErfRefunded"
        r.entered.map(one => refundsMade(one).length + " " + refundedOf(one)).join() == "2 80,1 40"
        r.left.failedCount == 1 && r.left.againCount == 0 && r.left.unknownCount == 1
        r.lostTold.state == "unknown" && r.lostMade == 1
        r.toldNow.state == "done" && r.recorded.sentCount == 0 && r.recorded.doneCount == 1
        refunds(r.lost.registrationIds) == "ErfRefunded" && refundsMade(r.lost).length == 1
    }
})
