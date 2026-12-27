// The registrations of a cancelled event (mantle.work.EventRegistrationServices find#CalledOffRegistrations, cancel#EventRegistrations;
// EventRegistrationsCalledOff.js): cancelling an event in the calendar changes no registration; an events manager of its organization
// then cancels every open one and refunds what was paid in full, whatever the terms give, or by the part named; one that fails is named
// and the rest go on, and a second run takes only it, with no second refund or message; a payment that arrives after it is refunded, or
// leaves its place open for the step to be run again; of a recurring event only the cancelled dates count, one cancelled with an earlier
// date and those that follow too, while one split off into a series of its own waits for a person; a date that had begun when it
// was cancelled is taken only when it is named, also asked for when nothing else is left, and who was checked in to it by no such step,
// while who was checked in ahead to a date cancelled in time is cancelled as the others are; a refund that fails is told; an event restored
// brings no registration back and says so. Nothing is sent: the messages are asserted in the queue. Standalone: a spec-local organization, users,
// site, sending profile, test gateway, tickets and events (EventFixtures.js).
// Run: ./moq test mr-mantle --spec EventCalledOff
const {make, row, rows, system, signIn, user, as} = ec.resource.script("component://mr-mantle/test/marketing/MarketingSpecLib.js")
const {fixtures, must, waitFor, states, refunds, total, dayMs} = ec.resource.script(
    "component://mr-mantle/test/work/EventFixtures.js"
)
const prefix = "MKCO"
const {
    org,
    otherOrg,
    start,
    users,
    setup,
    eventFor,
    manager,
    enter,
    startPayment,
    paymentArrives,
    paymentOf,
    paid,
    refundsMade,
    refundBy,
    checkIn,
    moveDays,
    cancelInCalendar,
    restoreInCalendar,
    step
} = fixtures(prefix)
const E = "mantle.work.EventRegistrationServices."
const R = "mantle.work.registration.EventRegistration"
const capture = ec.factory.getTool("MailCapture")
const ids = {}
const code = out => (/([A-Z][A-Z0-9_]+)/.exec(out.refusal || "") || [])[1] || ""
const calledOff = workEffortId => Array.from(must(manager(E + "find#CalledOffRegistrations", {workEffortId})).calledOffList)
const messages = eventRegistrationId =>
    rows("mantle.party.MessageDelivery", {eventKey: "evreg-cancelled:" + eventRegistrationId + ":EvrCancelled"}).length
const setOrder = (entered, statusId) =>
    system(() => call("update#mantle.order.OrderHeader", {orderId: paymentOf(entered).orderId, statusId}))
const WORK_EFFORT = "mantle.work.effort.WorkEffort"
const atHome = workEffortId =>
    Array.from(must(manager("mantle.marketing.MarketingWorkspaceServices.get#Attention", {})).rows).filter(
        found => found.recordId === workEffortId
    )
// a date as its organizer's calendar names it, in their own zone, and one of an all day series
const day = index => {
    signIn(users.organizer)
    return ec.l10n.format(new Date(start + index * 7 * dayMs), "yyyy-MM-dd HH:mm")
}
const dayOnly = index => new Date(start + index * 7 * dayMs).toISOString().slice(0, 10)
// the subject and the text of a cancelled place's message, as they are built for it
const messageOf = eventRegistrationId => {
    const {messageDeliveryId} = rows("mantle.party.MessageDelivery", {
        eventKey: "evreg-cancelled:" + eventRegistrationId + ":EvrCancelled"
    })[0]
    const built = system(() => call(E + "build#RegistrationDelivery", {deliveryId: messageDeliveryId}))
    return built.subject + "|" + built.bodyText
}
spec({
    setupSpec() {
        capture.enable()
        system(() => {
            setup("Called off")
            // terms by which a buyer who cancels now gets nothing back
            ids.whole = eventFor("WHOLE", 4, {offer: {cancelDeadlineHours: 240, refundPercent: 50, lateCancelAllowed: "N"}})
            ids.late = eventFor("LATE", 5)
            ids.guard = eventFor("GUARD", 5)
            ids.series = eventFor("SERIES", 5, {
                starts: [0, 7, 14, 21].map(days => start + days * dayMs),
                rrule: "FREQ=WEEKLY;COUNT=6"
            })
            ids.rest = eventFor("REST", 5, {
                starts: [0, 7, 14].map(days => start + days * dayMs),
                rrule: "FREQ=WEEKLY;COUNT=6",
                offer: {refundPercent: 50}
            })
            // the organization's own event, which its organizer edits by their calendar: only such a one can be split
            call("update#" + WORK_EFFORT, {workEffortId: ids.rest.workEffortId, ownerPartyId: org})
            make("mantle.work.calendar.Calendar", {
                calendarId: prefix + "_CAL",
                calendarName: "Events",
                ownerPartyId: users.organizer
            })
            make("mantle.work.calendar.CalendarWorkEffort", {calendarId: prefix + "_CAL", workEffortId: ids.rest.workEffortId})
            ids.allDay = eventFor("ALLDAY", 5, {
                starts: [0, 1].map(index => Date.parse(dayOnly(index) + "T00:00:00Z")),
                rrule: "FREQ=WEEKLY;COUNT=6",
                offer: {refundPercent: 50}
            })
            call("update#" + WORK_EFFORT, {
                workEffortId: ids.allDay.workEffortId,
                allDayStart: dayOnly(0),
                estimatedStartDate: null,
                estimatedCompletionDate: null
            })
            ids.held = eventFor("HELD", 5, {
                starts: [0, 7, 14].map(days => start + days * dayMs),
                rrule: "FREQ=WEEKLY;COUNT=6"
            })
            ids.running = eventFor("RUNNING", 5)
            ids.intime = eventFor("INTIME", 5)
            ids.refused = eventFor("REFUSED", 5)
            // an all-day series that starts today where the day begins first on earth, for an event there and for one where it begins last
            const today = ec.l10n.format(new Date(), "yyyy-MM-dd", null, "Pacific/Kiritimati")
            for (const [key, timeZone] of [
                ["EAST", "Pacific/Kiritimati"],
                ["WEST", "Etc/GMT+12"]
            ]) {
                ids[key] = eventFor(key, 5, {starts: [Date.parse(today + "T00:00:00Z")], rrule: "FREQ=WEEKLY", offer: {timeZone}})
                call("update#" + WORK_EFFORT, {
                    workEffortId: ids[key].workEffortId,
                    allDayStart: today,
                    estimatedStartDate: null,
                    estimatedCompletionDate: null
                })
            }
            // the step runs in the background as who asks for it, by their own grants
            ec.resource
                .script("component://mr-mantle/test/ServiceGrants.js")
                .services(users.manager, [E + "cancel#EventRegistrations"], [])
            users.reader = user(prefix, "reader", [org], ["MARKETING_VIEW"])
            users.other = user(prefix, "other", [otherOrg], ["MARKETING_VIEW", "MARKETING_EVENT_MANAGE"])
        })
    },
    cleanupSpec() {
        capture.reset()
        login("john.doe")
    }
})

feature(
    "a cancelled event: every open registration cancelled and refunded in full, a failing one named, a second run only the rest",
    {
        when() {
            const {workEffortId, offerId} = ids.whole
            const bought = paid(offerId, 2)
            const unpaid = enter(offerId, 0, 1)
            startPayment(unpaid)
            const free = enter(offerId, 1, 1)
            const waiting = enter(offerId, 1, 1)
            const all = [bought, unpaid, free, waiting].flatMap(entered => entered.registrationIds)
            const before = states(all)
            const tooEarly = step(workEffortId)
            cancelInCalendar(workEffortId)
            const afterCalendar = states(all)
            // a seat that comes free in a cancelled event goes to no one
            must(
                manager(E + "change#Registrations", {
                    action: "cancel",
                    registrationIds: free.registrationIds,
                    reason: "Asked by phone"
                })
            )
            system(() => call(E + "run#RegistrationHolds", {}))
            const stillWaiting = states(waiting.registrationIds)
            const found = calledOff(workEffortId)[0]
            const refused = {
                reader: as(users.reader, E + "cancel#EventRegistrations", {workEffortId, reason: "Spec"}),
                other: as(users.other, E + "cancel#EventRegistrations", {workEffortId, reason: "Spec"}),
                noReason: step(workEffortId, {reason: ""})
            }
            // the order of the unpaid one is being changed: it cannot be cancelled now
            setOrder(unpaid, "OrderBeingChanged")
            const first = step(workEffortId)
            const afterFirst = states(all)
            setOrder(unpaid, "OrderOpen")
            const left = calledOff(workEffortId)[0]
            const second = step(workEffortId)
            const third = step(workEffortId)
            waitFor(() => refunds(bought.registrationIds) === "ErfRefunded,ErfRefunded" && all.every(id => messages(id)))
            const refundTotal = total(refundsMade(bought))
            const refundCount = refundsMade(bought).length
            // the payment that was out arrives now
            paymentArrives(unpaid)
            waitFor(() => refunds(unpaid.registrationIds) === "ErfRefunded")
            return {
                before,
                tooEarly,
                afterCalendar,
                stillWaiting,
                found,
                refused,
                first,
                afterFirst,
                left,
                second,
                third,
                refundTotal,
                refundCount,
                all,
                unpaid,
                bought
            }
        },
        then(r) {
            r.before == "EvrConfirmed,EvrConfirmed,EvrHeld,EvrConfirmed,EvrWaitlisted"
            code(r.tooEarly) == "EVENT_NOT_CANCELLED"
            r.afterCalendar == r.before
            r.stillWaiting == "EvrWaitlisted"
            r.found.kind == "event" && r.found.openCount == 4 && r.found.paidCount == 2 && r.found.paidText == "$80.00"
            code(r.refused.reader) == "PERMISSION_DENIED"
            code(r.refused.other) == "RECORD_UNAVAILABLE"
            code(r.refused.noReason) == "VALUE_INVALID"
            r.first.refusal == "" && r.first.cancelledCount == 3 && r.first.refundCount == 2
            r.first.failedCount == 1 && r.first.leftCount == 1
            r.first.failures[0].registrationId == r.unpaid.registrationIds[0] && r.first.failures[0].name.startsWith("Guest")
            r.afterFirst == "EvrCancelled,EvrCancelled,EvrHeld,EvrCancelled,EvrCancelled"
            r.left.openCount == 1 && r.left.cancelledCount == 3
            r.second.cancelledCount == 1 && r.second.refundCount == 0 && r.second.leftCount == 0
            r.third.cancelledCount == 0 && r.third.failedCount == 0
            r.refundCount == 2 && r.refundTotal.eq(toDecimal("80.00"))
            r.all.every(id => messages(id) == 1)
            states(r.unpaid.registrationIds) == "EvrCancelled"
            // the part the terms did not give is on the record, with who asked and why
            rows("mantle.work.registration.EventRegistrationAction", {
                eventRegistrationId: r.bought.registrationIds[0],
                actionEnumId: "EraRefundOverride"
            }).length == 1
        }
    }
)

feature(
    "a payment that arrives after its hold ended leaves the place open, and the step run again refunds it; a lower part refunds that",
    {
        when() {
            const {workEffortId, offerId} = ids.late
            const bought = paid(offerId, 1)
            const slow = enter(offerId, 0, 1)
            startPayment(slow)
            system(() => {
                call("update#" + R, {eventRegistrationId: slow.registrationIds[0], holdExpireDate: new Date(Date.now() - 60000)})
                call(E + "run#RegistrationHolds", {})
            })
            cancelInCalendar(workEffortId)
            const first = step(workEffortId, {refundPercent: "25"})
            const beforePayment = states(slow.registrationIds)
            paymentArrives(slow)
            const afterPayment = states(slow.registrationIds)
            const open = calledOff(workEffortId)[0]
            const second = step(workEffortId)
            waitFor(() => refunds(slow.registrationIds.concat(bought.registrationIds)) === "ErfRefunded,ErfRefunded")
            return {first, beforePayment, afterPayment, open, second, refundTotal: total(refundsMade(bought)), slow}
        },
        then(r) {
            r.first.cancelledCount == 1 && r.first.leftCount == 0
            r.beforePayment == "EvrExpired"
            r.afterPayment == "EvrReview"
            r.open.openCount == 1 && r.open.paidCount == 1
            r.second.cancelledCount == 1 && r.second.refundCount == 1
            states(r.slow.registrationIds) == "EvrCancelled"
            r.refundTotal.eq(toDecimal("10.00"))
        }
    }
)

feature(
    "of a recurring event only the cancelled dates count, with those that follow them; a restore brings no registration back",
    {
        when() {
            const {workEffortId, offers} = ids.series
            const entered = offers.map(offerId => enter(offerId, 1, 1).registrationIds[0])
            cancelInCalendar(workEffortId, {scope: "this", instanceStart: day(1)})
            // no ticket is sent for the date alone that is cancelled
            must(manager(E + "change#Registrations", {action: "notify", registrationIds: [entered[1]]}))
            const ticket = waitFor(() =>
                rows("mantle.party.MessageDelivery", {
                    recipientPartyId: row(R, {eventRegistrationId: entered[1]}).buyerPartyId
                }).find(
                    delivery =>
                        delivery.eventKey.startsWith("evreg-ticket:" + entered[1] + ":again-") &&
                        delivery.statusId !== "MdsQueued"
                )
            )
            cancelInCalendar(workEffortId, {scope: "following", instanceStart: day(3)})
            const kinds = calledOff(workEffortId).map(found => found.kind + found.openCount)
            const gone = Array.from(must(manager(E + "get#EventSetup", {workEffortId})).offers)
                .map(offer => offer.occurrenceText)
                .filter(shown => shown.includes("No longer an occurrence"))
            const live = step(workEffortId, {eventRegistrationOfferId: offers[0]})
            const certain = step(workEffortId)
            const afterCertain = states(entered)
            const restored = restoreInCalendar(workEffortId, day(1))
            // a date nobody's registration was cancelled with says nothing of them
            cancelInCalendar(workEffortId, {scope: "this", instanceStart: day(2)})
            const waiting = calledOff(workEffortId).filter(found => found.openCount).length
            const untouched = restoreInCalendar(workEffortId, day(2))
            return {
                ticket,
                kinds,
                gone,
                live,
                certain,
                afterCertain,
                restored,
                untouched,
                waiting,
                afterRestore: states(entered)
            }
        },
        then(r) {
            r.ticket.statusId == "MdsSuppressed" && r.ticket.lastError == "The event is cancelled"
            r.kinds.join() == "occurrence1,occurrence1"
            // each offer of a cancelled date still says which date it was
            r.gone.length == 2 && r.gone.every(shown => /^\d{4}-\d\d-\d\d \d\d:\d\d · /.test(shown)) && r.gone[0] != r.gone[1]
            code(r.live) == "EVENT_NOT_CANCELLED"
            r.certain.cancelledCount == 2
            r.afterCertain == "EvrConfirmed,EvrCancelled,EvrConfirmed,EvrCancelled"
            r.restored.message.includes("stay cancelled")
            !r.untouched.message.includes("stay cancelled")
            r.waiting == 1
            r.afterRestore == r.afterCertain
        }
    }
)

feature(
    "a date cancelled with the ones that follow is refunded in full; one split off goes by its terms until a person names it",
    {
        when() {
            const {workEffortId, offers} = ids.rest
            const [cancelled, split] = [offers[1], offers[2]].map(offerId => paid(offerId, 1).registrationIds[0])
            const named = enter(offers[2], 1, 1).registrationIds[0]
            const series = () => row("mantle.work.effort.WorkEffortRecurrence", {workEffortId})
            // the same of an all day series: from its second date, then from its first, which cancels all of it
            const allDay = () => {
                const event = ids.allDay
                const {registrationIds} = paid(event.offers[1], 1)
                cancelInCalendar(event.workEffortId, {scope: "following", instanceStart: dayOnly(1)})
                const kinds = calledOff(event.workEffortId).map(date => date.kind + " " + date.certain)
                const {calledOff: isOff, termsRefundPercent} = must(
                    manager(E + "get#Registration", {registrationId: registrationIds[0]})
                )
                cancelInCalendar(event.workEffortId, {scope: "following", instanceStart: dayOnly(0)})
                const {statusId} = row(WORK_EFFORT, {workEffortId: event.workEffortId})
                return [...kinds, isOff, toNumber(termsRefundPercent), statusId]
            }
            const organizer = (service, parameters) =>
                must(as(users.organizer, "mantle.work.EventServices." + service, parameters))
            organizer("update#EventOccurrence", {
                workEffortId,
                scope: "following",
                instanceStart: day(2),
                workEffortName: "Spec event of its own"
            })
            cancelInCalendar(workEffortId, {scope: "following", instanceStart: day(1)})
            const found = calledOff(workEffortId)
            const read = [cancelled, split].map(registrationId => must(manager(E + "get#Registration", {registrationId})))
            must(
                manager(E + "change#Registrations", {
                    action: "cancel",
                    registrationIds: [cancelled, split],
                    reason: "Asked by phone"
                })
            )
            waitFor(() => refunds([cancelled, split]) === "ErfRefunded,ErfRefunded")
            const certain = step(workEffortId)
            const byName = step(workEffortId, {eventRegistrationOfferId: offers[2]})
            // extended, then ended there again by a change of its repeat: nothing says that the date was cancelled
            const ended = series().rrule
            const kindOfFirst = () => calledOff(workEffortId).find(date => date.eventRegistrationOfferId === offers[1])?.kind
            organizer("store#EventRecurrence", {workEffortId, rrule: "FREQ=WEEKLY;COUNT=6", timeZone: "UTC"})
            const extended = [kindOfFirst(), series().cancelledRule]
            organizer("store#EventRecurrence", {workEffortId, rrule: ended, timeZone: "UTC"})
            return {found, read, cancelled, split, certain, byName, named, extended, again: kindOfFirst(), allDay: allDay()}
        },
        then(r) {
            r.found.map(date => date.kind + " " + date.certain).join() == "occurrence true,ended false"
            r.read.map(out => [out.calledOff, toNumber(out.termsRefundPercent), out.termsWhy].join(" ")).join() ==
                "true 100 ,false 50 ended"
            const back = id =>
                row("mantle.account.payment.Payment", {paymentId: row(R, {eventRegistrationId: id}).refundPaymentId}).amount
            toNumber(back(r.cancelled)) == 40 && toNumber(back(r.split)) == 20
            code(r.certain) == "DATE_REQUIRED" && r.byName.cancelledCount == 1 && states([r.named]) == "EvrCancelled"
            r.extended.every(value => !value) && r.again == "ended"
            r.allDay.join() == "occurrence true,true,100,WeCancelled"
        }
    }
)

feature("nothing of a cancelled event is completed, paid or confirmed; Home and Today tell its events managers what is open", {
    when() {
        const {workEffortId, offerId} = ids.guard
        const started = enter(offerId, 1, 1, false)
        const unpaid = enter(offerId, 0, 1)
        const waitingAt = () => ({
            home: atHome(workEffortId),
            today: Array.from(must(manager("mantle.marketing.MarketingWorkspaceServices.get#TodayItems", {})).items).filter(
                found => found.recordId === workEffortId
            )
        })
        const before = waitingAt()
        cancelInCalendar(workEffortId)
        const complete = manager(E + "complete#Registration", {
            reservationId: started.reservationId,
            attendees: [{name: "Too late"}],
            acceptTerms: true
        })
        const pay = manager(E + "start#RegistrationPayment", {reservationId: unpaid.reservationId})
        const registrationId = started.registrationIds[0]
        const confirm = manager(E + "confirm#Registration", {
            registrationId,
            expectedRevision: must(manager(E + "get#Registration", {registrationId})).registration.revision
        })
        const open = waitingAt()
        const reader = Array.from(must(as(users.reader, "mantle.marketing.MarketingWorkspaceServices.get#Attention", {})).rows)
        must(step(workEffortId))
        return {before, complete, pay, confirm, open, reader, after: waitingAt()}
    },
    then(r) {
        r.before.home.length == 0 && r.before.today.length == 0
        code(r.complete) == "OFFER_UNAVAILABLE"
        code(r.pay) == "OFFER_UNAVAILABLE"
        code(r.confirm) == "EVENT_CANCELLED"
        r.open.home.length == 1 && r.open.home[0].reason == "Cancelled: 2 registrations are still open"
        r.open.home[0].route == "marketingRegistrations" && r.open.home[0].recordParameter == "workEffortId"
        r.open.today.length == 1
        !r.reader.some(found => found.sourceKey == "calledOff")
        r.after.home.length == 0 && r.after.today.length == 0
    }
})

feature(
    "a date that had begun when its series was cancelled is taken only when it is named, and only its checked-in people keep their places",
    {
        when() {
            const {workEffortId, offers} = ids.held
            const held = paid(offers[0], 2).registrationIds
            const coming = paid(offers[1], 2).registrationIds
            const later = enter(offers[2], 1, 1).registrationIds
            checkIn(held[0], offers[0])
            checkIn(coming[0], offers[1])
            // the first date was two days before the series is cancelled
            moveDays(ids.held, -7)
            cancelInCalendar(workEffortId)
            const found = calledOff(workEffortId)
            const home = atHome(workEffortId)
            const certain = step(workEffortId)
            const afterCertain = states([...held, ...coming, ...later])
            const homeAfter = atHome(workEffortId)
            // as the page starts it, with no date chosen
            const unnamed = manager("mantle.record.BackgroundRunServices.start#Run", {
                runKind: "EventCancellation",
                parameters: {workEffortId, reason: "The hall is closed"}
            })
            const named = step(workEffortId, {eventRegistrationOfferId: offers[0], refundPercent: "0"})
            waitFor(
                () =>
                    refunds([held[1], ...coming]) === "ErfNone,ErfRefunded,ErfRefunded" &&
                    [held[1], ...coming].every(id => messages(id))
            )
            return {
                found,
                home,
                certain,
                afterCertain,
                homeAfter,
                unnamed,
                named,
                again: step(workEffortId),
                held,
                coming,
                after: states([...held, ...coming, ...later])
            }
        },
        then(r) {
            r.found.map(date => [date.kind, date.began, date.certain, date.openCount, date.attendedCount].join(" ")).join() ==
                "event true false 1 1,event false true 2 0,event false true 1 0"
            r.found[0].kindText == "Cancelled after this date began"
            r.home
                .map(found => found.reason)
                .sort()
                .join() == "Cancelled: 1 registration is still open,Cancelled: 2 registrations are still open"
            r.certain.cancelledCount == 3 && r.certain.leftCount == 0 && r.certain.attendedCount == 0
            r.afterCertain == "EvrConfirmed,EvrConfirmed,EvrCancelled,EvrCancelled,EvrCancelled"
            r.homeAfter.length == 0
            code(r.unnamed) == "DATE_REQUIRED"
            // nothing is refunded of 0%, and no refund is said
            r.named.cancelledCount == 1 &&
                r.named.refundCount == 0 &&
                r.named.refundFailedCount == 0 &&
                r.named.attendedCount == 1
            refunds(r.held) == ",ErfNone"
            // with nothing open on any date there is none to choose
            r.again.cancelledCount == 0
            r.after == "EvrConfirmed,EvrCancelled,EvrCancelled,EvrCancelled,EvrCancelled"
            // who was checked in ahead gets the refund and the message too, which says that the date is not held
            refunds(r.coming) == "ErfRefunded,ErfRefunded" && r.coming.every(id => messages(id) == 1)
            messageOf(r.coming[0]).includes("The event does not take place: Spec offer HELD1|Spec offer HELD1")
            !messageOf(r.coming[0]).includes("The hall is closed")
            messageOf(r.held[1]).startsWith("Your registration is cancelled: Spec offer HELD0|")
        }
    }
)

feature("whether a date had begun goes by when it was cancelled, not by when the step is run, and by the event's own zone", {
    when() {
        // of several days, cancelled on its second
        const running = enter(ids.running.offerId, 1, 1).registrationIds
        moveDays(ids.running, -6)
        system(() =>
            call("update#" + WORK_EFFORT, {
                workEffortId: ids.running.workEffortId,
                estimatedCompletionDate: new Date(Date.now() + 2 * dayMs)
            })
        )
        cancelInCalendar(ids.running.workEffortId)
        const home = atHome(ids.running.workEffortId)
        const unnamed = step(ids.running.workEffortId)
        const kept = states(running)
        const named = step(ids.running.workEffortId, {eventRegistrationOfferId: ids.running.offerId})
        // cancelled before it began, and its time has come since
        const intime = enter(ids.intime.offerId, 1, 1).registrationIds
        cancelInCalendar(ids.intime.workEffortId)
        sleep(10)
        system(() => call("update#" + WORK_EFFORT, {workEffortId: ids.intime.workEffortId, estimatedStartDate: new Date()}))
        sleep(10)
        const passed = calledOff(ids.intime.workEffortId)[0]
        const late = step(ids.intime.workEffortId)
        // two dates of a series left out of it one after the other, the second when the first had begun
        const first = Math.ceil(Date.now() / 1000) * 1000 + 1000
        const text = millis =>
            new Date(millis)
                .toISOString()
                .replace(/[-:]/g, "")
                .replace(/\.\d{3}/, "")
        const pair = system(() => eventFor("PAIR", 5, {starts: [first, first + 7 * dayMs], rrule: "FREQ=WEEKLY;COUNT=6"}))
        const leaveOut = values =>
            system(() =>
                call("update#mantle.work.effort.WorkEffortRecurrence", {workEffortId: pair.workEffortId, exdates: values})
            )
        leaveOut(text(first))
        sleep(Math.max(0, first + 20 - Date.now()))
        leaveOut(text(first) + "," + text(first + 7 * dayMs))
        const began = event => {
            cancelInCalendar(event.workEffortId)
            return calledOff(event.workEffortId)[0].began
        }
        return {
            home,
            unnamed,
            kept,
            named,
            passed,
            late,
            running,
            intime,
            pair: calledOff(pair.workEffortId).map(date => date.kind + " " + date.certain),
            east: began(ids.EAST),
            west: began(ids.WEST)
        }
    },
    then(r) {
        r.home.length == 0
        code(r.unnamed) == "DATE_REQUIRED" && r.kept == "EvrConfirmed"
        r.named.cancelledCount == 1 && states(r.running) == "EvrCancelled"
        r.passed.certain && !r.passed.began
        r.late.cancelledCount == 1 && states(r.intime) == "EvrCancelled"
        r.pair.join() == "occurrence true,occurrence true"
        r.east == true
        r.west == false
    }
})

feature(
    "a payment under way when its event is cancelled still confirms its place, and a refund that fails is told as a problem",
    {
        when() {
            const {workEffortId, offerId} = ids.refused
            const entered = enter(offerId, 0, 1)
            startPayment(entered)
            cancelInCalendar(workEffortId)
            paymentArrives(entered)
            waitFor(() => paymentOf(entered).statusId === "PmntDelivered")
            const confirmed = states(entered.registrationIds)
            refundBy("alwaysDecline#PaymentRefund")
            must(
                manager("mantle.record.BackgroundRunServices.start#Run", {
                    runKind: "EventCancellation",
                    parameters: {workEffortId, reason: "The hall is closed"}
                })
            )
            const run = waitFor(() => {
                const latest = manager("mantle.record.BackgroundRunServices.get#LatestRun", {
                    runKind: "EventCancellation",
                    recordKey: workEffortId
                }).backgroundRun
                return latest && !latest.running ? latest : null
            }, 9000)
            refundBy("alwaysApprove#PaymentRefund")
            return {confirmed, run, found: calledOff(workEffortId)[0], again: step(workEffortId), entered}
        },
        then(r) {
            r.confirmed == "EvrConfirmed"
            r.run.hasProblems
            r.run.resultMessage.includes("Registrations cancelled: 1") && r.run.resultMessage.includes("Refunds not confirmed: 1")
            states(r.entered.registrationIds) == "EvrCancelled" && refunds(r.entered.registrationIds) == "ErfFailed"
            r.found.openCount == 0 && r.found.refundFailedCount == 1
            // it is Accounting's to finish: not asked for again
            r.again.cancelledCount == 0 && r.again.refundCount == 0 && r.again.refundFailedCount == 0
        }
    }
)
