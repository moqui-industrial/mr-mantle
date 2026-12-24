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
const store = (username, paymentCardEntryId, paymentToken) =>
    lib.run(username, S + "store#CardEntry", {paymentCardEntryId, paymentToken})
const job = () => lib.run("john.doe", S + "finish#CardEntries", {})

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
                cardFindServiceName: T + "find#TestEnteredCards"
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
        r.waiting.state === "waiting"
        r.done.state === "done"
        r.again.paymentMethodId === r.done.paymentMethodId
        code(r.over) === "CARD_ENTRY_OVER"
        r.duplicate.state === "ended"
        r.duplicate.reasonText.includes("may be on file already")
        r.methods.length === 1
        r.method.thruDateSetAuto == null
        r.card.cardNumber === "XXXX1111"
        r.card.expireDate === "12/2030"
        r.entry.consentText.includes("Card Customer")
        r.entry.keepCard === "Y"
        r.entry.userId === "CDENT_FIRST"
    }
})

feature("two people adding a card for one customer: each card belongs to one entry, and a card found late to its own", {
    when() {
        const partyId = customer()
        const mine = open(first, partyId)
        page(first, mine.paymentCardEntryId)
        const busy = open(second, partyId)
        // saved at the gateway, and the window closed before the page came back; the second one begins before anyone asked
        choose(first, mine.paymentCardEntryId)
        set(mine.paymentCardEntryId, {closedDate: ago(0)})
        const {orderId} = order(partyId)
        const theirs = open(second, partyId, {keepCard: "N", orderId})
        page(second, theirs.paymentCardEntryId)
        // two typed in one window
        for (const choice of ["mastercard", "visa"]) choose(second, theirs.paymentCardEntryId, choice)
        call("create#" + VAULT, {testCardId: "CDENT_TWO", paymentGatewayConfigId: PAGE, partyId, lastFour: "0005"})
        const done = status(second, theirs.paymentCardEntryId, "closed")
        const entries = rows(ENTRY, {partyId, statusId: "PceDone"})
        return {
            busy,
            theirs,
            done,
            mine: entryOf(mine.paymentCardEntryId),
            entries: entries
                .map(row =>
                    [
                        cardOf(row.paymentMethodId).cardNumber,
                        row.userId,
                        row.keepCard,
                        methodOf(row.paymentMethodId).thruDateSetAuto || ""
                    ].join(" ")
                )
                .sort(),
            methods: new Set(entries.map(row => row.paymentMethodId)).size
        }
    },
    then(r) {
        code(r.busy) === "CARD_ENTRY_BUSY"
        r.busy.error.includes("Try again when that is done")
        !r.theirs.error
        r.done.state === "done"
        r.mine.statusId === "PceDone"
        r.entries == ["XXXX0005 CDENT_SECOND N Y", "XXXX1111 CDENT_FIRST Y ", "XXXX4444 CDENT_SECOND N Y"]
        r.methods === 3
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
            label: "card-entry-" + beside.paymentCardEntryId,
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
        set(empty, {expiresDate: ago(3)})
        set(never, {expiresDate: ago(1)})
        const unreachable = open(first, customer(), {paymentGatewayConfigId: "CDENT_SILENT"})
        const beforeIt = open(second, entryOf(silent).partyId, {paymentGatewayConfigId: "CDENT_SILENT"})
        const out = job()
        return {
            beforeIt,
            none,
            unreachable,
            out,
            statuses: [late, empty, open1, never, silent].map(id => entryOf(id).statusId),
            asked: entryOf(silent).lookupDate
        }
    },
    then(r) {
        r.none.state === "ended"
        code(r.unreachable) === "GATEWAY_UNAVAILABLE"
        code(r.beforeIt) === "CARD_ENTRY_PENDING"
        !r.out.error
        r.statuses == ["PceDone", "PceEnded", "PceSent", "PceEnded", "PceSent"]
        r.asked != null
    }
})

feature("a card of one order pays for that order alone, and leaves the gateway when its payments are done or none names it", {
    when() {
        const partyId = customer()
        const added = (values = {}) => {
            const made = order(partyId)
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
        for (const {paymentCardEntryId} of [unused, declined, waiting]) set(paymentCardEntryId, {finishedDate: ago(1500)})
        const out = job()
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
            states: [paid, unused, fresh, declined, waiting].map(state),
            vault: rows(VAULT, {partyId}).length
        }
    },
    then(r) {
        code(r.elsewhere) === "CARD_OF_ONE_ORDER"
        !r.own.error
        r.out.failed === 0
        r.states == ["ended removed true", "ended removed true", "current kept false", "ended removed true", "current kept false"]
        r.vault === 2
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
