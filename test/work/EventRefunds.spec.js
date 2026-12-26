// What a cancelled registration gets back (EventRegistrationPlaces.js cancelTermsOf, EventRegistrationRefunds.js): of an event called
// off before it began all of it, whatever the terms say, for a buyer who cancels online and for staff who name no percentage, less what
// was refunded of the payment before; a percentage that is typed counts, 0 too; an event restored, or that had begun, goes by the
// terms. A refund that failed is sent again (find#FailedRefunds, send#RefundsAgain) only when it was declined, or never sent, for
// certain: once however often and by how many it is asked for, for what is left of the payment then, its history saying who and what
// came of it; one whose outcome is not known stays as it is. Nothing is sent: test gateways, and the messages stay in the queue.
// Standalone (EventFixtures.js).
// Run: ./moq test mr-mantle --spec EventRefunds
const {row, rows, system, signIn} = ec.resource.script("component://mr-mantle/test/marketing/MarketingSpecLib.js")
const {fixtures, must, waitFor, states, refunds, total} = ec.resource.script("component://mr-mantle/test/work/EventFixtures.js")
const fx = fixtures("MKRF")
const {manager, paid, paymentOf, refundsMade, refundBy, cancelInCalendar} = fx
const E = "mantle.work.EventRegistrationServices."
const capture = ec.factory.getTool("MailCapture")
const ids = {}
let keys = 0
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
// the buyer's own page, by the link of their messages
const tokenOf = entered =>
    system(
        () =>
            ec.resource.script("component://mr-mantle/service/mantle/party/ExternalAccess.js").create({
                recordType: "EventRegistration",
                recordId: entered.reservationId,
                scopes: ["RegistrationView", "RegistrationCancel"],
                validDays: 1
            }).token
    )
function buyer(service, token, input = {}) {
    logout()
    ec.message.pushErrors()
    try {
        return ec.service
            .sync()
            .throwOnError(true)
            .name("mantle.marketing.MarketingPortalServices." + service)
            .parameters({input: {siteId: fx.site, token, operationId: "MKRFkey" + ++keys, ...input}})
            .call().result.registration
    } catch (error) {
        return {refusal: String(error.message)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        signIn("john.doe")
    }
}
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
            // terms by which who cancels now gets nothing back, and a buyer cannot do it online
            const offer = {cancelDeadlineHours: 240, refundPercent: 50, lateCancelAllowed: "N"}
            ids.off = fx.eventFor("OFF", 9, {offer})
            ids.back = fx.eventFor("BACK", 3, {offer})
            ids.began = fx.eventFor("BEGAN", 2)
            ids.again = fx.eventFor("AGAIN", 9)
            ids.many = fx.eventFor("MANY", 9)
        })
    },
    cleanupSpec() {
        capture.reset()
        login("john.doe")
    }
})

feature("once an event is called off who cancels gets all of it back, less what was refunded before; a typed percentage counts", {
    when() {
        const {workEffortId, offerId} = ids.off
        const [online, partly, staff, typed] = [paid(offerId, 1), paid(offerId, 2), paid(offerId, 1), paid(offerId, 1)]
        const token = tokenOf(online)
        const before = buyer("get#Registration", token)
        refundByHand(partly, "15")
        cancelInCalendar(workEffortId)
        const page = buyer("get#Registration", token)
        const read = must(manager(E + "get#Registration", {registrationId: idOf(staff)}))
        const cancelled = buyer("cancel#Registration", token, {confirm: "Y", fullRefund: "Y"})
        cancel([...partly.registrationIds, idOf(staff)])
        cancel([idOf(typed)], {refundPercent: "0"})
        // the organizer's step finds them cancelled already
        const step = fx.step(workEffortId)
        const all = [online, partly, staff, typed].flatMap(entered => entered.registrationIds)
        settled(all)
        return {before, page, read, cancelled, step, refunds: refunds(all), online, partly, staff, typed}
    },
    then(r) {
        r.before.canCancel == false && !r.before.fullRefund
        r.page.canCancel && r.page.fullRefund && r.page.cancelRule.includes("full refund") && r.page.cancellationTerms == ""
        r.read.calledOff && toDecimal(r.read.termsRefundPercent).eq(toDecimal("100"))
        r.cancelled.state == "cancelled"
        r.step.cancelledCount == 0 && r.step.refundCount == 0
        r.refunds == "ErfRefunded,ErfRefunded,ErfRefunded,ErfRefunded,ErfNone"
        refundedOf(r.online) == "40" && refundedOf(r.staff) == "40" && refundedOf(r.typed) == "0"
        // 15 before, then the rest of the two places
        refundsMade(r.partly).length == 3 && refundedOf(r.partly) == "80"
        actions(idOf(r.online), "EraRefundOverride")[0].reason.includes("Refund 100% instead of the terms' 0%")
    }
})

feature("an event restored, or that had begun when it was called off, goes by the terms again", {
    when() {
        const {workEffortId, offerId} = ids.back
        const entered = paid(offerId, 1)
        const token = tokenOf(entered)
        const {occurrenceStart} = row("mantle.work.registration.EventRegistrationOffer", {eventRegistrationOfferId: offerId})
        cancelInCalendar(workEffortId)
        const page = buyer("get#Registration", token)
        fx.restoreInCalendar(workEffortId, occurrenceStart)
        // the page that told of the full refund is still open
        const late = buyer("cancel#Registration", token, {confirm: "Y", fullRefund: "Y"})
        const kept = states(entered.registrationIds)
        const restored = buyer("get#Registration", token)
        const began = paid(ids.began.offerId, 1)
        fx.checkIn(idOf(began), ids.began.offerId)
        fx.moveDays(ids.began, -6)
        cancelInCalendar(ids.began.workEffortId)
        const beganPage = buyer("get#Registration", tokenOf(began))
        cancel(began.registrationIds)
        settled(began.registrationIds)
        return {page, late, kept, restored, beganPage, began}
    },
    then(r) {
        r.page.fullRefund
        r.late.refusal.includes("CANCELLATION_CHANGED") && r.kept == "EvrConfirmed"
        r.restored.canCancel == false && !r.restored.fullRefund && r.restored.cancelRule.includes("50%")
        r.beganPage.canCancel == false && !r.beganPage.fullRefund
        refunds(r.began.registrationIds) == "ErfNone" && refundedOf(r.began) == "0"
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
