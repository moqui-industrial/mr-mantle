// The fixtures of the specs of a cancelled event (EventCalledOff, EventRefunds, EventRefundsOwed): an organization with a site, a sending profile, a test
// gateway and a paid seat; events with their published offers; places entered by staff and paid through the gateway; the calendar's
// cancel and restore. fixtures(prefix) gives them for a spec's own records, setup(title) makes these (inside system()), with who edits
// the event in the calendar and an events manager of the organization (users.organizer, users.manager).
const {make, row, rows, system, organization, user, as} = ec.resource.script(
    "component://mr-mantle/test/marketing/MarketingSpecLib.js"
)
const E = "mantle.work.EventRegistrationServices."
const EVENTS = "mantle.work.EventServices."
const R = "mantle.work.registration.EventRegistration"
const WORK_EFFORT = "mantle.work.effort.WorkEffort"
const OFFER = "mantle.work.registration.EventRegistrationOffer"
const PAYMENT = "mantle.account.payment.Payment"
const T = "mantle.account.PaymentTestServices."
const dayMs = 86400000
function waitFor(read, millis = 5000) {
    const end = Date.now() + millis
    let value = read()
    while (!value && Date.now() < end) {
        sleep(20)
        value = read()
    }
    return value
}
const states = registrationIds => registrationIds.map(id => row(R, {eventRegistrationId: id}).statusId).join()
const refunds = registrationIds => registrationIds.map(id => row(R, {eventRegistrationId: id}).refundStatusId).join()
const total = list => list.reduce((sum, item) => sum.add(toDecimal(item.amount)), toDecimal(0))
function must(out) {
    if (out.refusal) throw new Error(out.refusal)
    return out
}
// What the history of a registration has of one kind
const actions = (eventRegistrationId, actionEnumId) =>
    rows("mantle.work.registration.EventRegistrationAction", {eventRegistrationId, actionEnumId})

function fixtures(prefix) {
    const host = prefix.toLowerCase() + ".example.test"
    const org = prefix + "_ORG",
        otherOrg = prefix + "_ORG_B",
        site = prefix + "_SITE",
        gateway = prefix + "_HOSTED",
        seat = prefix + "_SEAT"
    // a whole minute, some days ahead
    const start = Math.floor(Date.now() / 60000) * 60000 + 5 * dayMs
    const users = {}
    let keys = 0
    // an event with a published offer for each occurrence start: a paid ticket (T0) and a free one (T1)
    function eventFor(key, seats, {starts = [start], rrule = null, offer = {}} = {}) {
        const workEffortId = prefix + "_EV_" + key
        make("mantle.work.effort.WorkEffort", {
            workEffortId,
            workEffortTypeEnumId: "WetEvent",
            workEffortName: "Spec event " + key,
            statusId: "WeInPlanning",
            ownerPartyId: users.organizer,
            estimatedStartDate: new Date(starts[0]),
            estimatedCompletionDate: new Date(starts[0] + 2 * 3600000)
        })
        if (rrule) make("mantle.work.effort.WorkEffortRecurrence", {workEffortId, rrule, timeZone: "UTC"})
        make("mantle.work.registration.RegistrationEvent", {workEffortId, organizationPartyId: org, createdDate: new Date()})
        const offers = starts.map((occurrence, index) => {
            const eventRegistrationOfferId = prefix + "_OF_" + key + index
            make(
                "mantle.work.registration.EventRegistrationOffer",
                Object.assign(
                    {
                        eventRegistrationOfferId,
                        workEffortId,
                        occurrenceStart: new Date(occurrence),
                        occurrenceEnd: new Date(occurrence + 2 * 3600000),
                        organizationPartyId: org,
                        statusId: "EroPublished",
                        publicTitle: "Spec offer " + key + index,
                        timeZone: "UTC",
                        siteId: site,
                        totalSeats: seats,
                        holdMinutes: 15,
                        waitlistEnabled: "Y",
                        questionScopeEnumId: "ErqAttendee",
                        offerRevision: 1,
                        termsRevision: 0,
                        publishedDate: new Date()
                    },
                    offer
                )
            )
            ;[{priceSourceEnumId: "EtpProduct", productId: seat}, {priceSourceEnumId: "EtpFree"}].forEach((ticket, number) =>
                make(
                    "mantle.work.registration.EventTicketType",
                    Object.assign(
                        {
                            eventTicketTypeId: eventRegistrationOfferId + "_T" + number,
                            eventRegistrationOfferId,
                            ticketName: "Ticket " + number,
                            sequenceNum: number,
                            fromDate: new Date(Date.now() - dayMs)
                        },
                        ticket
                    )
                )
            )
            return eventRegistrationOfferId
        })
        return {workEffortId, offers, offerId: offers[0]}
    }
    const manager = (service, parameters) => as(users.manager, service, parameters)
    // places entered by staff and completed: a free ticket's are confirmed, a paid one's wait for the payment; {reservationId, registrationIds}
    function enter(eventRegistrationOfferId, ticket, quantity, completed = true) {
        const name = "Guest " + ++keys
        const made = must(
            manager(E + "reserve#Registration", {
                eventRegistrationOfferId,
                ticketTypeId: eventRegistrationOfferId + "_T" + ticket,
                quantity,
                buyerName: name,
                buyerEmail: "guest" + keys + "@" + host,
                requestKey: prefix + "key" + keys + "x" + Math.floor(Math.random() * 1e9)
            })
        )
        if (completed && made.state === "held")
            must(
                manager(E + "complete#Registration", {
                    reservationId: made.reservationId,
                    attendees: Array.from({length: quantity}, (_, index) => ({name: name + "-" + index})),
                    acceptTerms: true
                })
            )
        return {reservationId: made.reservationId, registrationIds: Array.from(made.registrationIds)}
    }
    const startPayment = entered => must(manager(E + "start#RegistrationPayment", {reservationId: entered.reservationId}))
    // the provider says a payment is still out, until it is made to say that it arrived
    const provider = service =>
        call("update#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: gateway,
            detailsServiceName: T + service
        })
    const paymentArrives = entered =>
        system(() => {
            provider("alwaysApprove#PaymentDetails")
            call(E + "refresh#RegistrationPayment", {reservationId: entered.reservationId})
            provider("alwaysPending#PaymentDetails")
        })
    const paymentOf = entered =>
        row(PAYMENT, {
            paymentId: row("mantle.work.registration.EventReservation", {eventReservationId: entered.reservationId}).paymentId
        })
    // paid, confirmed by the order's approval, and the payment taken by its invoice
    function paid(eventRegistrationOfferId, quantity) {
        const entered = enter(eventRegistrationOfferId, 0, quantity)
        startPayment(entered)
        paymentArrives(entered)
        waitFor(() => paymentOf(entered).statusId === "PmntDelivered")
        return entered
    }
    const cancelInCalendar = (workEffortId, parameters = {}) =>
        must(as(users.organizer, EVENTS + "cancel#EventOccurrence", {workEffortId, ...parameters}))
    const restoreInCalendar = (workEffortId, instanceStart) =>
        must(as(users.organizer, EVENTS + "restore#EventOccurrence", {workEffortId, instanceStart}))
    const step = (workEffortId, parameters = {}) =>
        manager(E + "cancel#EventRegistrations", {workEffortId, reason: "The hall is closed", ...parameters})
    const refundsMade = entered => rows(PAYMENT, {refundForPaymentId: paymentOf(entered).paymentId})
    // the gateway answers with these services of the test gateways, by the name of the configuration's field
    const gatewayBy = services =>
        system(() =>
            call("update#mantle.account.method.PaymentGatewayConfig", {
                paymentGatewayConfigId: gateway,
                ...Object.fromEntries(Object.entries(services).map(([name, service]) => [name, T + service]))
            })
        )
    const refundBy = service => gatewayBy({refundServiceName: service})
    // registrations cancelled by staff, and their refunds waited for
    const cancel = (registrationIds, parameters = {}) =>
        must(manager(E + "change#Registrations", {action: "cancel", registrationIds, reason: "Asked by phone", ...parameters}))
    const settled = registrationIds => waitFor(() => !refunds(registrationIds).includes("ErfRequested"))
    // Accounting refunds a part of a payment by itself
    const refundByHand = (entered, amount) =>
        system(() =>
            call("mantle.account.PaymentServices.refund#SinglePayment", {paymentId: paymentOf(entered).paymentId, amount})
        )
    // what a registration's page says of its failed refund, and its button
    const failed = registrationId => must(manager(E + "get#Registration", {registrationId})).failedRefund
    const again = registrationId =>
        manager(E + "send#RefundsAgain", {
            registrationId,
            expectedRevision: must(manager(E + "get#Registration", {registrationId})).registration.revision
        })
    const checkIn = (eventRegistrationId, eventRegistrationOfferId) =>
        system(() =>
            make("mantle.work.registration.EventAttendance", {
                eventRegistrationId,
                eventRegistrationOfferId,
                organizationPartyId: org,
                methodEnumId: "EamCode",
                checkInDate: new Date()
            })
        )
    // an event and its dates moved by some days, as time that passes would
    const moveDays = (event, days) =>
        system(() => {
            const moved = value => new Date(Number(value) + days * dayMs)
            const {estimatedStartDate, estimatedCompletionDate} = row(WORK_EFFORT, {workEffortId: event.workEffortId})
            call("update#" + WORK_EFFORT, {
                workEffortId: event.workEffortId,
                estimatedStartDate: moved(estimatedStartDate),
                estimatedCompletionDate: moved(estimatedCompletionDate)
            })
            for (const eventRegistrationOfferId of event.offers) {
                const {occurrenceStart, occurrenceEnd} = row(OFFER, {eventRegistrationOfferId})
                call("update#" + OFFER, {
                    eventRegistrationOfferId,
                    occurrenceStart: moved(occurrenceStart),
                    occurrenceEnd: moved(occurrenceEnd)
                })
            }
        })
    function setup(title) {
        organization(org, title)
        organization(otherOrg, title + " B")
        make("mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: org, baseCurrencyUomId: "USD"})
        call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {
            organizationPartyId: org,
            settings: {taxGatewayConfigId: "LOCAL"},
            changeReason: "Spec gateway"
        })
        call("mantle.party.ContactServices.store#PartyContactInfo", {
            partyId: org,
            postalContactMechPurposeId: "PostalShippingOrigin",
            address1: "1 Event St",
            city: "Orem",
            stateProvinceGeoId: "USA_UT",
            postalCode: "84057",
            countryGeoId: "USA"
        })
        make("moqui.basic.email.EmailServer", {
            emailServerId: prefix + "_RELAY",
            smtpHost: "relay." + host,
            smtpPort: "9"
        })
        make("mantle.public.PublicSite", {
            siteId: site,
            ownerPartyId: org,
            name: title + " site",
            statusId: "PsiPublished",
            registrationModeEnumId: "PrmClosed",
            locale: "en",
            timeZone: "UTC",
            policyRevision: 1,
            generation: 1
        })
        make("mantle.public.PublicSiteHost", {hostname: host, siteId: site, canonical: "Y"})
        make("mantle.public.PublicSiteApp", {
            siteId: site,
            appMountId: "marketing",
            appCode: "marketing",
            pathPrefix: "/marketing",
            disabled: "N",
            targetId: org
        })
        make("moqui.basic.email.EmailAccount", {
            emailAccountId: site + "_BOUNCES",
            accountKindEnumId: "EakHosted",
            emailAddress: "bounces@bounce." + host,
            statusId: "EasActive"
        })
        make("mantle.party.MessageSendingProfile", {
            messageSendingProfileId: site + "_PROFILE",
            organizationPartyId: org,
            profileName: "Notices",
            channelEnumId: "MdcEmail",
            emailServerId: prefix + "_RELAY",
            fromAddress: "events@" + host,
            purposeEnumId: "MtpTransactional",
            trackingPolicyEnumId: "MtrNone",
            bounceDomain: "bounce." + host,
            fromDate: new Date(Date.now() - dayMs)
        })
        make("mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: gateway,
            paymentGatewayTypeEnumId: "PgtTest",
            description: title + " test gateway",
            authorizeServiceName: T + "hostedAuthorize#PaymentAuthorization",
            captureServiceName: T + "alwaysApprove#PaymentCapture",
            releaseServiceName: T + "alwaysApprove#PaymentRelease",
            refundServiceName: T + "alwaysApprove#PaymentRefund",
            detailsServiceName: T + "alwaysPending#PaymentDetails"
        })
        make("mantle.account.method.PaymentGatewayOrganization", {
            organizationPartyId: org,
            paymentGatewayConfigId: gateway,
            fromDate: 0,
            disabled: "N"
        })
        make("mantle.product.Product", {
            productId: seat,
            productName: "Spec seat",
            productTypeEnumId: "PtService",
            ownerPartyId: org
        })
        make("mantle.product.ProductPrice", {
            productId: seat,
            pricePurposeEnumId: "PppPurchase",
            priceTypeEnumId: "PptCurrent",
            fromDate: 0,
            minQuantity: 1,
            price: "40.00",
            priceUomId: "USD"
        })
        // who edits the event in the calendar has no right in Marketing
        users.organizer = user(prefix, "organizer", [org], [])
        users.manager = user(prefix, "manager", [org], ["MARKETING_VIEW", "MARKETING_EVENT_MANAGE"])
    }
    return {
        org,
        otherOrg,
        site,
        gateway,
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
        gatewayBy,
        refundBy,
        cancel,
        settled,
        refundByHand,
        failed,
        again,
        checkIn,
        moveDays,
        cancelInCalendar,
        restoreInCalendar,
        step
    }
}
;({fixtures, must, waitFor, states, refunds, actions, total, dayMs})
