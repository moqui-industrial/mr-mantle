// A card a customer gave for one order alone (CardEntries.js): it pays for nothing else, also once it was edited, and leaves the gateway
// when the order is done with it.
// Standalone: CardEntriesFixtures, SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec CardEntriesOneOrder
const fixtures = ec.resource.script("component://mr-mantle/test/account/CardEntriesFixtures.js")
const {lib, VAULT, METHOD} = fixtures
const {find, one, rows, code} = lib
const f = fixtures.make("CDONE")
const {
    org,
    PAGE,
    FIELDS,
    cards,
    entryOf,
    methodOf,
    set,
    ago,
    customer,
    order,
    open,
    store,
    job,
    as,
    pays,
    jobNow,
    oneOrder,
    payBy,
    authorizeAt,
    D
} = f
let first

spec({
    setupSpec() {
        f.setUp()
        first = f.users.first
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature("a card of one order pays for that order alone, and leaves the gateway when its payments are done or none names it", {
    when() {
        const partyId = customer()
        const added = (values = {}, statusId = "OrderPlaced") => {
            const made = order(partyId, statusId)
            const {paymentCardEntryId} = open(
                first,
                partyId,
                Object.assign({paymentGatewayConfigId: FIELDS, keepCard: "N"}, made, values)
            )
            const {paymentMethodId} = store(first, paymentCardEntryId, {choice: "visa"})
            return {paymentCardEntryId, paymentMethodId, orderId: made.orderId}
        }
        const pay = ({orderId, paymentMethodId}, statusId = "PmntPromised") =>
            call("create#mantle.account.payment.Payment", {
                paymentTypeEnumId: "PtInvoicePayment",
                paymentInstrumentEnumId: "PiCreditCard",
                orderId,
                paymentMethodId,
                paymentGatewayConfigId: FIELDS,
                fromPartyId: partyId,
                toPartyId: org,
                amount: 5,
                amountUomId: "USD",
                statusId
            }).paymentId
        const [paid, unused, fresh, declined, waiting] = [added(), added(), added(), added(), added()]
        // of orders that are not placed: 31 days old with a payment declined, with one promised, with one authorized and with one
        // whose answer the gateway owes; and 29 days old
        const [never, promised, held, owed, young] = ["OrderOpen", "OrderProposed", "OrderOpen", "OrderOpen", "OrderOpen"].map(
            statusId => added({}, statusId)
        )
        // and one that is the customer's for any order
        const theirs = added({keepCard: "Y"})
        const authorize = paymentId =>
            lib.run("john.doe", "mantle.account.PaymentServices.authorize#SinglePayment", {
                paymentId,
                paymentGatewayConfigId: FIELDS
            })
        const elsewhere = authorize(pay({orderId: fresh.orderId, paymentMethodId: paid.paymentMethodId}))
        find("mantle.account.payment.Payment", {paymentMethodId: paid.paymentMethodId}).updateAll({paymentMethodId: null})
        const paymentId = pay(paid)
        const own = authorize(paymentId)
        call("mantle.account.PaymentServices.capture#SinglePayment", {paymentId})
        pay(declined, "PmntDeclined")
        pay(waiting, "PmntDeclined")
        find("mantle.order.OrderHeader", {orderId: declined.orderId}).updateAll({statusId: "OrderCancelled"})
        for (const {paymentCardEntryId} of [unused, declined, waiting, theirs]) set(paymentCardEntryId, {finishedDate: ago(1500)})
        pay(never, "PmntDeclined")
        const promisedId = pay(promised)
        const heldAnswer = authorize(pay(held))
        call("create#mantle.account.method.PaymentGatewayResponse", {
            paymentGatewayConfigId: FIELDS,
            paymentOperationEnumId: "PgoAuthorize",
            paymentId: pay(owed),
            transactionDate: ago(60),
            resultUnknown: "Y"
        })
        pay(young, "PmntDeclined")
        for (const [{paymentCardEntryId}, days] of [
            [never, 31],
            [promised, 31],
            [held, 31],
            [owed, 31],
            [young, 29]
        ])
            set(paymentCardEntryId, {openedDate: ago(days * 1440), finishedDate: ago(days * 1440)})
        const onAnother = authorize(pay({orderId: fresh.orderId, paymentMethodId: theirs.paymentMethodId}))
        const out = job()
        // the order is placed all the same, and says what its payment needs; a person's authorization is refused with it
        const placed = () => {
            find("mantle.order.OrderHeader", {orderId: promised.orderId}).updateAll({statusId: "OrderProposed", grandTotal: 5})
            return as("john.doe", () => {
                ec.message.clearAll()
                call("update#mantle.order.OrderHeader", {orderId: promised.orderId, statusId: "OrderPlaced"})
                const said = Array.from(ec.message.messages || [])
                ec.message.clearAll()
                return said.map(String).join()
            })
        }
        const placing = [placed(), one("mantle.order.OrderHeader", {orderId: promised.orderId}).statusId]
        const charged = authorize(promisedId)
        // with another payment for the order's total none is asked for
        pay({orderId: promised.orderId, paymentMethodId: theirs.paymentMethodId})
        placing.push(placed())
        const state = ({paymentCardEntryId, paymentMethodId}) => {
            const method = methodOf(paymentMethodId)
            return [
                method.thruDate ? "ended" : "current",
                method.gatewayCimId ? "kept" : "removed",
                !!entryOf(paymentCardEntryId).removedDate
            ].join(" ")
        }
        return {
            elsewhere,
            own,
            out,
            unplaced: [never, promised, held, owed, young].map(state),
            heldAnswer,
            placing,
            promisedId,
            charged,
            promisedStatus: one("mantle.account.payment.Payment", {paymentId: promisedId}).statusId,
            kept: state(theirs),
            onAnother,
            states: [paid, unused, fresh, declined, waiting].map(state),
            vault: rows(VAULT, {partyId}).length
        }
    },
    then(r) {
        code(r.elsewhere) === "CARD_OF_ONE_ORDER"
        !r.own.error
        r.out.failed === 0
        r.states == ["ended removed true", "ended removed true", "current kept false", "ended removed true", "current kept false"]
        !r.heldAnswer.error
        r.unplaced ==
            ["ended removed true", "ended removed true", "current kept false", "current kept false", "current kept false"]
        r.placing[0].includes("Payment " + r.promisedId + ": The card the customer gave for this order only was removed")
        r.placing[1] === "OrderPlaced" && !r.placing[2].includes("was removed")
        code(r.charged) === "CARD_REMOVED" && r.charged.error.includes("Add a card again")
        r.promisedStatus === "PmntPromised"
        // for any order, and no job removes it
        r.kept === "current kept false" && !r.onAnother.error
        r.vault === 6
    }
})

feature("a one-order card that is edited stays that order's, and its payment keeps it", {
    when() {
        const edited = ["update#CreditCard", "store#PaymentMethodInfo"].map(service => {
            const card = oneOrder({paid: "PmntPromised"})
            const other = oneOrder({partyId: card.partyId})
            const {paymentMethodId, error} = lib.run(first, "mantle.account.PaymentMethodServices." + service, {
                partyId: card.partyId,
                paymentMethodId: card.paymentMethodId,
                paymentMethodTypeEnumId: "PmtCreditCard",
                firstNameOnAccount: "Ann",
                expireDate: "11/2031",
                expireMonth: "11",
                expireYear: "2031"
            })
            set(card.paymentCardEntryId, {finishedDate: ago(2 * D)})
            jobNow()
            return {
                error,
                isNew: paymentMethodId !== card.paymentMethodId,
                elsewhere: authorizeAt(payBy({...other, paymentMethodId})),
                ordinary: cards().ordinary(rows(METHOD, {ownerPartyId: card.partyId})).length,
                reference: methodOf(paymentMethodId).gatewayCimId != null,
                // the payment names the card of before the edit, or the new one
                own: authorizeAt(card.paymentId),
                removed: entryOf(card.paymentCardEntryId).removedDate
            }
        })
        const moved = oneOrder()
        const toAnother = lib.run(first, "mantle.account.PaymentMethodServices.update#CreditCard", {
            paymentMethodId: moved.paymentMethodId,
            paymentGatewayConfigId: FIELDS
        })
        // and it is removed as a whole
        const last = oneOrder()
        lib.run(first, "mantle.account.PaymentMethodServices.update#CreditCard", {
            paymentMethodId: last.paymentMethodId,
            firstNameOnAccount: "Ann"
        })
        set(last.paymentCardEntryId, {finishedDate: ago(2 * D)})
        jobNow()
        const left = rows(METHOD, {ownerPartyId: last.partyId})
        return {
            edited,
            toAnother: code(toAnother),
            versions: left.length,
            left: left.filter(row => row.gatewayCimId || !row.thruDate).length,
            vault: rows(VAULT, {partyId: last.partyId}).length
        }
    },
    then(r) {
        for (const one1 of r.edited) {
            assert(!one1.error && one1.isNew, one1.error)
            assert(one1.elsewhere === "CARD_OF_ONE_ORDER" && one1.ordinary === 0, one1.elsewhere)
            assert(one1.reference && one1.removed == null, "the card is gone")
            assert(one1.own === "PmntAuthorized", one1.own)
        }
        r.toAnother === "PAYMENT_FIELD_RESTRICTED"
        r.versions === 2 && r.left === 0 && r.vault === 0
    }
})

feature(
    "a one-order card is done with when its order is paid in full, cancelled, long completed or not placed; a deposit ends nothing",
    {
        when() {
            const setOrder = ({orderId}, values) => find("mantle.order.OrderHeader", {orderId}).updateAll(values)
            const taken = (amount, values = {}) => {
                const card = oneOrder(values)
                const paymentId = payBy(card, "PmntPromised", amount)
                authorizeAt(paymentId)
                lib.run("john.doe", "mantle.account.PaymentServices.capture#SinglePayment", {paymentId})
                return card
            }
            const deposit = taken(5)
            const paid = taken(50)
            const more = taken(50)
            payBy(more)
            const authorized = taken(50)
            authorizeAt(payBy(authorized))
            const completed = days => {
                const card = oneOrder({paid: "PmntPromised"})
                setOrder(card, {statusId: "OrderCompleted", completedDate: ago(days * D)})
                return card
            }
            const [soon, late] = [completed(59), completed(61)]
            const owed = oneOrder()
            call("create#mantle.account.method.PaymentGatewayResponse", {
                paymentGatewayConfigId: PAGE,
                paymentOperationEnumId: "PgoAuthorize",
                paymentId: payBy(owed),
                transactionDate: ago(60),
                resultUnknown: "Y"
            })
            setOrder(owed, {statusId: "OrderCompleted", completedDate: ago(D)})
            const cancelled = oneOrder({paid: "PmntPromised"})
            setOrder(cancelled, {statusId: "OrderCancelled"})
            const cards1 = [deposit, paid, more, authorized, soon, late, owed, cancelled]
            for (const {paymentCardEntryId} of cards1) set(paymentCardEntryId, {finishedDate: ago(2 * D)})
            jobNow()
            const rest = payBy(deposit, "PmntPromised", 45)
            return {
                removed: cards1.map(card => !!entryOf(card.paymentCardEntryId).removedDate),
                rest: authorizeAt(rest),
                text: cards().consentTexts(deposit.partyId).order
            }
        },
        then(r) {
            // the deposit, paid in full, another promised, another authorized, completed 59 and 61 days ago, an answer owed, cancelled
            r.removed == [false, true, false, false, false, true, false, true]
            r.rest === "PmntAuthorized"
            const parts = ["paid in full or cancelled", "after a day", "after 30 days", "60 days after"]
            parts.every(part => r.text.includes(part))
        }
    }
)
