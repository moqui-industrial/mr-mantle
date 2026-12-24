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
// the customer's own page, as the Shop opens it, and their coming back from it
const ownPage = (username, partyId, work = () => ({token: "page"})) =>
    as(username, () => cards().customerPage({paymentGatewayConfigId: PAGE, partyId, minutes: 15}, work))
const ownReturn = (username, partyId) => as(username, () => cards().customerReturned({paymentGatewayConfigId: PAGE, partyId}))
const inVault = (partyId, testCardId, lastFour) =>
    call("create#" + VAULT, {testCardId, paymentGatewayConfigId: PAGE, partyId, lastFour})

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

feature(
    "a page given out may save a card until its time is over: nobody begins with another agreement, and one's own order goes on",
    {
        when() {
            const partyId = customer()
            const [one1, two] = [order(partyId), order(partyId)]
            const given = (username, values) => {
                const out = open(username, partyId, values)
                if (!out.error) page(username, out.paymentCardEntryId)
                return out
            }
            const mine = given(first, {keepCard: "N", ...one1})
            const id = mine.paymentCardEntryId
            const said = status(first, id, "closed")
            const refused = [
                open(second, partyId, two),
                open(first, partyId, two),
                // kept for later is more than the customer agreed to for the window before
                open(first, partyId, one1)
            ]
            const again = given(first, {keepCard: "N", ...one1})
            status(first, id, "closed")
            // the card comes from the window that was closed; whoever begins next has it read
            choose(first, id)
            const next = given(second, two)
            const late = entryOf(id)
            // for this order only takes the place of keeping
            const stricter = given(second, {keepCard: "N", ...two})
            status(second, stricter.paymentCardEntryId, "closed")
            const at = minutes => {
                set(stricter.paymentCardEntryId, {expiresDate: ago(minutes)})
                return open(first, partyId, one1)
            }
            const [soon, over] = [at(1), at(3)]
            return {
                said,
                refused,
                id,
                orderId: one1.orderId,
                same: again.paymentCardEntryId,
                late,
                next,
                stricter: entryOf(stricter.paymentCardEntryId),
                soon,
                over
            }
        },
        then(r) {
            r.said.state === "ended" && r.said.reasonText === "No card was added"
            r.refused.map(code) == ["CARD_ENTRY_BUSY", "CARD_ENTRY_BUSY", "CARD_ENTRY_BUSY"]
            r.refused[0].error.includes("is adding a card for this customer. Try again when that is done, or after ")
            r.refused[1].error.includes(
                "The card page you opened for this customer on order " + r.orderId + " may still save a card"
            )
            r.refused[1].error.includes("Until then use another way to pay")
            r.same === r.id
            r.late.statusId === "PceDone" && r.late.keepCard === "N" && r.late.orderId === r.orderId
            r.stricter.paymentCardEntryId === r.next.paymentCardEntryId
            r.stricter.keepCard === "N" && r.stricter.consentText.startsWith("Use it for this order only")
            r.stricter.statusId === "PceEnded"
            code(r.soon) === "CARD_ENTRY_BUSY"
            !r.over.error
        }
    }
)

feature(
    "the customer's own page and staff's wait for each other, and a card that could be of two entries is for one order only",
    {
        when() {
            const partyId = customer()
            const own = lib.user("CDENT_OWN", [], org)
            find("moqui.security.UserAccount", {username: own}).updateAll({partyId})
            const made = order(partyId)
            const staff = open(first, partyId, {keepCard: "N", ...made})
            page(first, staff.paymentCardEntryId)
            const shut = ownPage(own, partyId)
            // the customer comes back from a page of before, and a payment of theirs has a card on its way
            choose(first, staff.paymentCardEntryId)
            const early = ownReturn(own, partyId)
            const methodsEarly = rows(METHOD, {ownerPartyId: partyId}).length
            const lost = (entryPartyId, values) =>
                call("create#" + ENTRY, {
                    statusId: "PceUnknown",
                    paymentGatewayConfigId: PAGE,
                    partyId: entryPartyId,
                    keepCard: "Y",
                    openedDate: ago(5),
                    sentDate: ago(5),
                    expiresDate: ago(5),
                    ...values
                }).paymentCardEntryId
            const paying = lost(partyId)
            job()
            const waits = [entryOf(paying).statusId, rows(METHOD, {ownerPartyId: partyId}).length]
            const storing = lost(partyId, {statusId: "PceSent", sentDate: ago(0), expiresDate: ago(0)})
            const during = status(first, staff.paymentCardEntryId, "returned").state
            find(ENTRY, {paymentCardEntryId: storing}).deleteAll()
            const done = status(first, staff.paymentCardEntryId, "returned")
            job()
            // their own page, once no other may have a card
            const failed = ownPage(own, partyId, () => {
                throw new Error("HOSTED_FORM_UNAVAILABLE: no page")
            })
            const form = ownPage(own, partyId)
            const busy = open(first, partyId, made)
            choose(first, staff.paymentCardEntryId)
            inVault(partyId, "CDENT_THREE", "0009")
            const back = ownReturn(own, partyId)
            const twice = ownReturn(own, partyId)
            const kept = rows(ENTRY, {partyId, statusId: "PceDone"}).map(row =>
                [cardOf(row.paymentMethodId).cardNumber, row.userId, row.keepCard].join(" ")
            )
            // two pages at once, which nothing here gives out: the one that keeps its card leaves it to the other
            const both = customer()
            const known = {knownReferences: "[]", statusId: "PceSent", sentDate: ago(1), expiresDate: ago(-10)}
            const keeps = lost(both, {...known, userId: "CDENT_FIRST"})
            const strict = lost(both, {...known, userId: "CDENT_SECOND", ...order(both), keepCard: "N"})
            inVault(both, "CDENT_BOTH", "0010")
            status(first, keeps, "returned")
            const left = entryOf(keeps).statusId
            status(second, strict, "returned")
            return {
                shut,
                early,
                methodsEarly,
                waits,
                during,
                done,
                failed,
                form,
                busy,
                back,
                twice,
                kept,
                left,
                strict: entryOf(strict)
            }
        },
        then(r) {
            code(r.shut) === "CARD_ENTRY_BUSY" && r.shut.error.includes("A card is being added for you at the payment provider")
            !r.shut.error.includes("CDENT")
            r.early.added === 0 && r.methodsEarly === 0
            r.waits == ["PceUnknown", 0]
            r.during !== "done"
            r.done.state === "done"
            r.failed.error.includes("HOSTED_FORM_UNAVAILABLE")
            r.form.token === "page"
            code(r.busy) === "CARD_ENTRY_BUSY" && r.busy.error.includes("The customer is adding a card themselves")
            r.back.added === 1 && r.twice.added === 0
            r.kept.sort() == ["XXXX0009 CDENT_OWN Y", "XXXX1111 CDENT_FIRST N"]
            r.left === "PceSent"
            r.strict.statusId === "PceDone" && r.strict.keepCard === "N"
        }
    }
)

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
        // and one the customer keeps themselves meanwhile
        const theirs = added()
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
        const {gatewayCimId, gatewayCustomerId} = methodOf(theirs.paymentMethodId)
        const gatewayLib = ec.resource.script("component://mr-mantle/service/mantle/ext/account/gateway/GatewayLib.js")
        const kept = as("john.doe", () => gatewayLib.keptMethod(partyId, FIELDS, {gatewayCimId, gatewayCustomerId}))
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
            kept: kept.paymentMethodId === theirs.paymentMethodId && state(theirs),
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
        // the customer's own from then on: for any order, and no job removes it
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
