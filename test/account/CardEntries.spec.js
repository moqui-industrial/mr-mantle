// New cards that staff add for a customer at the payment gateway (mantle.account.CardEntryServices, CardEntries.js), with the local test
// gateways' vault: whose card it is, what the customer agreed to, a window closed early, a lost answer, and a card of one order removed
// here and at the gateway. The adapters' messages are in ext/AuthorizeNetGateway and ext/PayTraceGateway, the order's own service in
// order/SalesOrderPayments.
// Standalone: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec CardEntries
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {find, one, rows, code} = lib
const S = "mantle.account.CardEntryServices."
const ENTRY = "mantle.account.method.PaymentCardEntry"
const VAULT = "mantle.account.method.PaymentGatewayTestCard"
const METHOD = "mantle.account.method.PaymentMethod"
const org = "CDENT_ORG"
const PAGE = "CDENT_PAGE",
    FIELDS = "CDENT_FIELDS"
const cards = () => ec.resource.script("component://mr-mantle/service/mantle/account/CardEntries.js")
const entryOf = paymentCardEntryId => one(ENTRY, {paymentCardEntryId})
const methodOf = paymentMethodId => one(METHOD, {paymentMethodId})
const cardOf = paymentMethodId => one("mantle.account.method.CreditCard", {paymentMethodId})
const set = (paymentCardEntryId, values) => find(ENTRY, {paymentCardEntryId}).updateAll(values)
const ago = minutes => new Date(Number(ec.user.nowTimestamp) - minutes * 60000)
let first,
    second,
    customers = 0

// a customer of its own for each feature, so no feature sees another's entries
function customer() {
    const partyId = "CDENT_CUST" + ++customers
    lib.party(partyId, "Card Customer " + customers, "Customer")
    return partyId
}
function order(customerPartyId, statusId = "OrderPlaced") {
    const {orderId, orderPartSeqId} = call(lib.O + "create#Order", {
        customerPartyId,
        vendorPartyId: org,
        currencyUomId: "USD"
    })
    find("mantle.order.OrderHeader", {orderId}).updateAll({statusId})
    return {orderId, orderPartSeqId}
}
// opened as the order's service does, by a user and in a transaction of its own
function open(username, partyId, values = {}) {
    login(username)
    ec.artifactExecution.disableAuthz()
    try {
        return ec.transaction.runRequireNew(60, "Error opening a card entry", () =>
            cards().open(
                Object.assign(
                    {paymentGatewayConfigId: PAGE, partyId, organizationPartyId: org, keepCard: "Y", currencyUomId: "USD"},
                    values
                )
            )
        )
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
const page = (username, paymentCardEntryId) =>
    lib.run(username, S + "page#CardEntry", {paymentCardEntryId, returnUrl: "http://localhost/back"})
const choose = (username, paymentCardEntryId, choice = "visa") =>
    lib.run(username, "mantle.account.PaymentTestServices.add#EnteredTestCard", {paymentCardEntryId, choice})
const status = (username, paymentCardEntryId, windowState) =>
    lib.run(username, S + "status#CardEntry", {paymentCardEntryId, windowState})
const cameBack = (username, paymentCardEntryId, returnKey) =>
    code(lib.run(username, S + "check#CardEntryReturn", {paymentCardEntryId, returnKey})) || "ok"
const store = (username, paymentCardEntryId, paymentToken) =>
    lib.run(username, S + "store#CardEntry", {paymentCardEntryId, paymentToken})
const job = (values = {}) => lib.run("john.doe", S + "finish#CardEntries", values)
// work as a user in a transaction of its own, or the error's text
function as(username, work) {
    login(username)
    ec.artifactExecution.disableAuthz()
    try {
        return ec.transaction.runRequireNew(60, "Error in a card entry", work)
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
// a payer's card kept with a payment at the page's gateway, as GatewayLib.js submitBrowserToken has it: work stores it there
const pays = (partyId, work) =>
    as("john.doe", () => cards().payerCard({fromPartyId: partyId, toPartyId: org}, PAGE, label => work(label)))
const lostAnswer = () => {
    throw Object.assign(new Error("PROFILE_NOT_STORED: no answer"), {lost: true})
}
// a card in the customer's own record at the gateway, or in an entry's
const inVault = (partyId, testCardId, lastFour, entryLabel) =>
    call("create#" + VAULT, {testCardId, paymentGatewayConfigId: PAGE, partyId, lastFour, entryLabel})
// the customer's own record read after the Shop's page, as Authorize.Net's sync#CustomerProfile does
const gatewayLib = () => ec.resource.script("component://mr-mantle/service/mantle/ext/account/gateway/GatewayLib.js")
const sync = partyId => {
    const T = "mantle.account.PaymentTestServices."
    const {cards} = call(T + "find#TestEnteredCards", {paymentGatewayConfigId: PAGE, partyId})
    return gatewayLib().keepOwnCards(partyId, PAGE, Array.from(cards))
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        lib.party(org, "Card Entry Org", "OrgInternal")
        first = lib.user("CDENT_FIRST", ["SALES_ORDER_EDIT"], org)
        second = lib.user("CDENT_SECOND", ["SALES_ORDER_EDIT"], org)
        const T = "mantle.account.PaymentTestServices."
        for (const [paymentGatewayConfigId, cardStoreServiceName] of [
            [PAGE, null],
            [FIELDS, T + "store#TestEnteredCard"]
        ])
            call("create#mantle.account.method.PaymentGatewayConfig", {
                paymentGatewayConfigId,
                paymentGatewayTypeEnumId: "PgtTest",
                description: "Spec " + paymentGatewayConfigId,
                authorizeServiceName: T + "alwaysApprove#PaymentAuthorization",
                captureServiceName: T + "alwaysApprove#PaymentCapture",
                cardEntryServiceName: T + "prepare#TestCardEntry",
                cardStoreServiceName,
                cardFindServiceName: T + "find#TestEnteredCards",
                cardRemoveServiceName: cardStoreServiceName ? null : T + "remove#TestEnteredCards"
            })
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

feature("a card typed at the gateway becomes the customer's method, as the gateway has it and with what they agreed to", {
    when() {
        const partyId = customer()
        // a card another system put in the vault, which nobody agreed to here
        call("create#" + VAULT, {testCardId: "CDENT_OLD", paymentGatewayConfigId: PAGE, partyId, lastFour: "4444"})
        const unsaid = open(first, partyId, {keepCard: null})
        const {paymentCardEntryId, error} = open(first, partyId)
        const early = status(first, paymentCardEntryId)
        const others = [page, status, choose].map(work => code(work(second, paymentCardEntryId)))
        const shown = page(first, paymentCardEntryId)
        const {returnKey} = entryOf(paymentCardEntryId)
        const returns = [
            cameBack(first, paymentCardEntryId, returnKey),
            cameBack(first, paymentCardEntryId, returnKey + "x"),
            cameBack(first, paymentCardEntryId, null),
            cameBack(second, paymentCardEntryId, returnKey)
        ]
        choose(first, paymentCardEntryId)
        // while the window is open only our row is read
        const waiting = status(first, paymentCardEntryId)
        const done = status(first, paymentCardEntryId, "returned")
        const again = status(first, paymentCardEntryId, "closed")
        const over = page(first, paymentCardEntryId)
        const same = open(first, partyId)
        page(first, same.paymentCardEntryId)
        choose(first, same.paymentCardEntryId)
        const duplicate = status(first, same.paymentCardEntryId, "returned")
        return {
            unsaid,
            error,
            early,
            others,
            shown,
            returnKey,
            returns,
            waiting,
            done,
            again,
            over,
            duplicate,
            entry: entryOf(paymentCardEntryId),
            methods: rows(METHOD, {ownerPartyId: partyId}),
            method: methodOf(done.paymentMethodId),
            card: cardOf(done.paymentMethodId)
        }
    },
    then(r) {
        code(r.unsaid) === "CONSENT_REQUIRED"
        !r.error
        r.early.state === "open"
        r.others == ["CARD_ENTRY_UNAVAILABLE", "CARD_ENTRY_UNAVAILABLE", "CARD_ENTRY_UNAVAILABLE"]
        r.shown.kind === "page"
        r.shown.pageFields.returnUrl === "http://localhost/back?returnKey=" + r.returnKey && r.returnKey.length >= 32
        r.returns == ["ok", "CARD_ENTRY_UNAVAILABLE", "CARD_ENTRY_UNAVAILABLE", "CARD_ENTRY_UNAVAILABLE"]
        r.waiting.state === "waiting"
        r.done.state === "done"
        r.again.paymentMethodId === r.done.paymentMethodId
        code(r.over) === "CARD_ENTRY_OVER"
        // each entry has a record of its own at the gateway, so the same card typed again is a second one
        r.duplicate.state === "done" && r.duplicate.paymentMethodId !== r.done.paymentMethodId
        r.methods.length === 2
        r.method.thruDateSetAuto == null
        r.card.cardNumber === "XXXX1111"
        r.card.expireDate === "12/2030"
        r.entry.consentText.includes("Card Customer")
        r.entry.keepCard === "Y"
        r.entry.userId === "CDENT_FIRST"
    }
})

feature("two people and the customer add cards at once: each card has the agreement of the page it was typed in", {
    when() {
        const partyId = customer()
        const [one1, two] = [order(partyId), order(partyId)]
        const given = (username, values) => {
            const {paymentCardEntryId} = open(username, partyId, values)
            const shown = page(username, paymentCardEntryId)
            return shown.error ? shown : paymentCardEntryId
        }
        const only = given(first, {keepCard: "N", ...one1})
        // another person, and the same one with another choice for the same order, wait for nothing
        const keep = given(second, two)
        const changed = given(first, one1)
        const said = status(first, only, "closed")
        inVault(partyId, "CDENT_SHOP", "0009")
        choose(second, keep)
        choose(first, only, "mastercard")
        const own = sync(partyId)
        const kept = status(second, keep, "returned")
        // the window that was closed did save one; and a second card comes from a page whose first is kept already
        const late = status(first, only)
        set(only, {closedDate: ago(3)})
        const looked = job()
        inVault(partyId, "CDENT_SECOND_CARD", "0008", entryOf(keep).entryLabel)
        set(keep, {expiresDate: ago(1430)})
        const early = job()
        set(keep, {expiresDate: ago(1450)})
        const {added} = job()
        const again = job()
        const facts = rows(ENTRY, {partyId, statusId: "PceDone"}).map(row =>
            [cardOf(row.paymentMethodId).cardNumber, row.userId, row.keepCard, row.orderId === one1.orderId ? 1 : 2].join(" ")
        )
        const labels = rows(ENTRY, {partyId}).map(row => row.entryLabel)
        return {
            given: [only, keep, changed],
            said,
            own,
            kept,
            late,
            added: [looked.added, early.added, added, again.added],
            facts: facts.sort(),
            labels,
            changed: entryOf(changed).statusId,
            shopCard: rows(ENTRY, {partyId}).some(
                row => row.paymentMethodId && cardOf(row.paymentMethodId).cardNumber === "XXXX0009"
            )
        }
    },
    then(r) {
        r.given.every(id => typeof id === "string") && new Set(r.given).size === 3
        r.said.state === "ended" && r.said.reasonText === "No card was added"
        // the customer's own record has the Shop's card alone, and no entry takes it
        r.own === 1 && !r.shopCard
        r.kept.state === "done"
        r.added == [1, 0, 1, 0]
        r.facts == ["XXXX0008 CDENT_SECOND Y 2", "XXXX1111 CDENT_SECOND Y 2", "XXXX4444 CDENT_FIRST N 1"]
        r.changed === "PceSent"
        r.labels.every(label => label.length <= 20 && label.startsWith("card-"))
    }
})

feature("the customer record of an entry goes with its one-order cards, and a day after the page's time when no card is in it", {
    when() {
        const partyId = customer()
        const given = values => {
            const {paymentCardEntryId} = open(first, partyId, values)
            page(first, paymentCardEntryId)
            return paymentCardEntryId
        }
        const vault = id => rows(VAULT, {entryLabel: entryOf(id).entryLabel}).length
        const cardsOfOne = given({keepCard: "N", ...order(partyId)})
        for (const choice of ["visa", "mastercard"]) choose(first, cardsOfOne, choice)
        status(first, cardsOfOne, "returned")
        const {entryLabel} = entryOf(cardsOfOne)
        // a third that nobody saw
        inVault(partyId, "CDENT_THIRD", "0003", entryLabel)
        const both = rows(ENTRY, {partyId}).map(row => row.paymentCardEntryId)
        set(both[0], {finishedDate: ago(1500)})
        const halfway = [job().removed, vault(cardsOfOne)]
        find(ENTRY, {entryLabel}).updateAll({finishedDate: ago(1500), lookupDate: null})
        const all = [job().removed, vault(cardsOfOne)]
        const none = given()
        set(none, {expiresDate: ago(1430), sentDate: ago(1440)})
        job()
        const waits = entryOf(none).statusId
        set(none, {expiresDate: ago(1450), lookupDate: null})
        // not ended before the gateway says that the record is gone
        const T = "mantle.account.PaymentTestServices."
        const gateway = find("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: PAGE})
        gateway.updateAll({cardRemoveServiceName: T + "noSuch#Service"})
        const {failed} = job()
        const stays = entryOf(none).statusId
        gateway.updateAll({cardRemoveServiceName: T + "remove#TestEnteredCards"})
        set(none, {lookupDate: null})
        job()
        return {both: both.length, halfway, all, waits, failed, stays, over: entryOf(none).statusId}
    },
    then(r) {
        r.both === 2
        r.halfway == [1, 2]
        r.all == [1, 0]
        r.waits === "PceSent"
        r.failed === 1 && r.stays === "PceSent"
        r.over === "PceEnded"
    }
})

feature("a payment whose answer was lost keeps the card it stored, and none that was there before", {
    when() {
        const partyId = customer()
        inVault(partyId, "CDENT_OTHERS", "0001")
        const staff = open(first, partyId, {keepCard: "N", ...order(partyId)}).paymentCardEntryId
        page(first, staff)
        const stored = pays(partyId, () => {
            ec.transaction.runRequireNew(60, "Error", () => inVault(partyId, "CDENT_PAID", "0002"))
            lostAnswer()
        })
        const blind = customer()
        const gateway = find("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: PAGE})
        const T = "mantle.account.PaymentTestServices."
        gateway.updateAll({cardFindServiceName: T + "noSuch#Service"})
        pays(blind, () => {
            ec.transaction.runRequireNew(60, "Error", () => inVault(blind, "CDENT_BLIND", "0004"))
            lostAnswer()
        })
        gateway.updateAll({cardFindServiceName: T + "find#TestEnteredCards"})
        const during = status(first, staff, "returned").state
        find(ENTRY, {statusId: "PceUnknown"}).updateAll({sentDate: ago(5), expiresDate: ago(5), closedDate: ago(5)})
        job()
        const of = ownerPartyId => rows(METHOD, {ownerPartyId}).map(row => cardOf(row.paymentMethodId).cardNumber)
        return {stored, during, cards: of(partyId), blind: of(blind), ended: rows(ENTRY, {partyId: blind})[0].statusId}
    },
    then(r) {
        r.stored.error.includes("PROFILE_NOT_STORED")
        // the staff entry has nothing to do with it
        r.during === "ended"
        r.cards == ["XXXX0002"]
        r.blind == [] && r.ended === "PceEnded"
    }
})

feature("with the gateway's fields a refused card may be tried again, a lost answer is looked for, and no card number is taken", {
    when() {
        const partyId = customer()
        const {paymentCardEntryId} = open(first, partyId, {paymentGatewayConfigId: FIELDS})
        // each has a label of its own at the gateway, so another may be open
        const beside = open(second, partyId, {paymentGatewayConfigId: FIELDS})
        const shown = page(first, paymentCardEntryId)
        const number = store(first, paymentCardEntryId, {choice: ["4111", "1111", "1111", "1111"].join(" ")})
        const stranger = store(second, paymentCardEntryId, {choice: "visa"})
        const refused = store(first, paymentCardEntryId, {choice: "refused"})
        const done = store(first, paymentCardEntryId, {choice: "visa"})
        const twice = store(first, paymentCardEntryId, {choice: "visa"})
        const lost = store(second, beside.paymentCardEntryId, {choice: "lost"})
        // what the gateways owe an answer about lists it
        set(beside.paymentCardEntryId, {sentDate: ago(3)})
        const owed = Array.from(
            lib.run("john.doe", "mantle.account.PaymentServices.find#OpenPaymentGatewaySends", {organizationPartyId: org}).rows
        ).filter(row => row.fromPartyId === partyId)
        const pending = entryOf(beside.paymentCardEntryId).statusId
        set(beside.paymentCardEntryId, {sentDate: ago(1)})
        const found = status(second, beside.paymentCardEntryId)
        return {
            shown,
            number,
            stranger,
            refused,
            done,
            twice,
            lost,
            owed: owed.map(row => [row.paymentOperationEnumId, row.outcome, row.referenceNum]),
            label: entryOf(beside.paymentCardEntryId).entryLabel,
            pending,
            found,
            kept: rows(METHOD, {ownerPartyId: partyId}).length,
            vault: rows(VAULT, {partyId}).length,
            told: JSON.stringify(rows(ENTRY, {partyId}).map(row => row.getMap()))
        }
    },
    then(r) {
        r.shown.kind === "fields"
        code(r.number) === "CARD_NUMBER_REFUSED"
        code(r.stranger) === "CARD_ENTRY_UNAVAILABLE"
        r.refused.state === "open"
        r.refused.reasonText === "The card was declined"
        r.done.state === "done"
        code(r.twice) === "CARD_ENTRY_OVER"
        r.lost.state === "unknown"
        r.owed == [["PgoStoreCim", "unknown", r.label]]
        r.pending === "PceUnknown"
        r.found.state === "done"
        r.kept === 2
        r.vault === 2
        r.told.includes("4111") === false
    }
})

feature("the job: a card saved after the window was closed is kept, an entry with none ends, one the gateway cannot tell stays", {
    when() {
        const started = values => {
            const partyId = customer()
            const {paymentCardEntryId} = open(first, partyId, values)
            page(first, paymentCardEntryId)
            return paymentCardEntryId
        }
        const late = started()
        const none = status(first, late, "closed")
        choose(first, late)
        const empty = started()
        const open1 = started()
        const never = open(first, customer()).paymentCardEntryId
        const silent = started()
        call("create#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: "CDENT_SILENT",
            paymentGatewayTypeEnumId: "PgtTest",
            cardEntryServiceName: "mantle.account.PaymentTestServices.prepare#TestCardEntry",
            cardFindServiceName: "mantle.account.PaymentTestServices.noSuch#Service"
        })
        set(silent, {paymentGatewayConfigId: "CDENT_SILENT", expiresDate: ago(5)})
        set(late, {closedDate: ago(3)})
        set(empty, {expiresDate: ago(1450)})
        set(never, {expiresDate: ago(1)})
        const out = job()
        return {
            none,
            out,
            statuses: [late, empty, open1, never, silent].map(id => entryOf(id).statusId),
            asked: entryOf(silent).lookupDate
        }
    },
    then(r) {
        r.none.state === "ended"
        !r.out.error
        r.statuses == ["PceDone", "PceEnded", "PceSent", "PceEnded", "PceSent"]
        r.asked != null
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

feature("the job gives every row its turn, whatever waits or fails before it", {
    when() {
        const partyId = customer()
        const row = values =>
            call("create#" + ENTRY, {
                paymentGatewayConfigId: PAGE,
                partyId,
                keepCard: "N",
                openedDate: ago(60),
                ...values
            }).paymentCardEntryId
        const {orderId} = order(partyId)
        const method = gatewayCimId =>
            call("create#" + METHOD, {
                paymentMethodTypeEnumId: "PmtCreditCard",
                ownerPartyId: partyId,
                fromDate: ago(60),
                gatewayCimId
            }).paymentMethodId
        // a card that waits for its order, before one that is gone already
        const waits = row({statusId: "PceDone", orderId, paymentMethodId: method("TEST-CARD-CDENT"), finishedDate: ago(60)})
        const gone = row({
            statusId: "PceDone",
            orderId,
            paymentMethodId: method(null),
            finishedDate: ago(50),
            openedDate: ago(50)
        })
        // an entry whose gateway is not there any more, before one whose time is over
        const sent = {statusId: "PceSent", sentDate: ago(60), expiresDate: ago(45)}
        const fails = row({...sent, paymentGatewayConfigId: "CDENT_GONE"})
        const over = row({...sent, openedDate: ago(50), knownReferences: "[]"})
        const others = conditions => rows(ENTRY, conditions).length
        const most = Math.max(
            others({statusId: "PceDone", keepCard: "N"}),
            others({statusId: "PceSent"}),
            others({statusId: "PceOpen"})
        )
        const failed = []
        for (let turn = 0; turn < most; turn++) failed.push(job({limit: 1}).failed)
        return {
            failed: failed.reduce((sum, count) => sum + count, 0),
            waits: entryOf(waits),
            gone: entryOf(gone).removedDate,
            fails: entryOf(fails),
            over: entryOf(over).statusId
        }
    },
    then(r) {
        r.failed === 1
        !r.waits.removedDate && r.waits.lookupDate != null
        r.gone != null
        r.fails.statusId === "PceSent" && r.fails.lookupDate != null
        r.over === "PceEnded"
    }
})

feature("a gateway that keeps no card, is not enabled or takes another currency says so before anything is opened", {
    when() {
        const none = "CDENT_NONE"
        call("create#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: none,
            paymentGatewayTypeEnumId: "PgtTest",
            description: "Spec none"
        })
        call("create#mantle.account.method.PaymentGatewayOrganization", {
            organizationPartyId: org,
            paymentGatewayConfigId: FIELDS,
            fromDate: ago(10),
            disabled: "Y"
        })
        const of = paymentGatewayConfigId => cards().availability({paymentGatewayConfigId, organizationPartyId: org})
        return {
            told: [of(null), of(none), of(FIELDS), of(PAGE)].map(out => out.code || out.ready),
            text: of(none).reasonText,
            refused: open(first, customer(), {paymentGatewayConfigId: none}),
            entries: rows(ENTRY, {paymentGatewayConfigId: none}).length
        }
    },
    then(r) {
        r.told == ["NO_GATEWAY", "NO_VAULT", "NOT_SET_UP", true]
        r.text === "Spec none does not keep cards"
        code(r.refused) === "NO_VAULT"
        r.entries === 0
    }
})
