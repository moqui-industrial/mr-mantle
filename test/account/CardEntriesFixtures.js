// What the card entry specs share (CardEntries, CardEntriesOneOrder): two local test gateways, one with its own page and one with fields,
// two users who add cards, and the steps of an entry. make(prefix) answers them with ids of the spec's own.
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {find, one, rows, code} = lib
const S = "mantle.account.CardEntryServices."
const ENTRY = "mantle.account.method.PaymentCardEntry"
const VAULT = "mantle.account.method.PaymentGatewayTestCard"
const METHOD = "mantle.account.method.PaymentMethod"
function make(prefix) {
    const D = 1440
    const org = prefix + "_ORG"
    const PAGE = prefix + "_PAGE",
        FIELDS = prefix + "_FIELDS"
    const cards = () => ec.resource.script("component://mr-mantle/service/mantle/account/CardEntries.js")
    const entryOf = paymentCardEntryId => one(ENTRY, {paymentCardEntryId})
    const methodOf = paymentMethodId => one(METHOD, {paymentMethodId})
    const cardOf = paymentMethodId => one("mantle.account.method.CreditCard", {paymentMethodId})
    const set = (paymentCardEntryId, values) => find(ENTRY, {paymentCardEntryId}).updateAll(values)
    const ago = minutes => new Date(Number(ec.user.nowTimestamp) - minutes * 60000)
    const users = {}
    const first = () => users.first
    let customers = 0

    // a customer of its own for each feature, so no feature sees another's entries
    function customer() {
        const partyId = prefix + "_CUST" + ++customers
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
        as("john.doe", () => {
            const known = cards().knownReferences({paymentGatewayConfigId: PAGE, partyId})
            return cards().payerCard({fromPartyId: partyId, toPartyId: org}, PAGE, known, work)
        })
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

    const jobNow = () => {
        find(ENTRY).updateAll({lookupDate: null})
        return job()
    }
    // a one-order card of the page's gateway, with its order and a payment by it when a status is given
    function oneOrder({statusId = "OrderPlaced", grandTotal = 50, paid = null, partyId = customer()} = {}) {
        const made = order(partyId, statusId)
        find("mantle.order.OrderHeader", {orderId: made.orderId}).updateAll({grandTotal})
        const {paymentCardEntryId} = open(first(), partyId, {keepCard: "N", ...made})
        page(first(), paymentCardEntryId)
        choose(first(), paymentCardEntryId)
        const {paymentMethodId} = status(first(), paymentCardEntryId, "returned")
        const card = {partyId, orderId: made.orderId, paymentCardEntryId, paymentMethodId}
        return Object.assign(card, {paymentId: paid && payBy(card, paid)})
    }
    const payBy = ({partyId, orderId, paymentMethodId}, statusId = "PmntPromised", amount = 5) =>
        call("create#mantle.account.payment.Payment", {
            paymentTypeEnumId: "PtInvoicePayment",
            paymentInstrumentEnumId: "PiCreditCard",
            orderId,
            paymentMethodId,
            paymentGatewayConfigId: PAGE,
            fromPartyId: partyId,
            toPartyId: org,
            amount,
            amountUomId: "USD",
            statusId
        }).paymentId
    const authorizeAt = paymentId =>
        code(
            lib.run("john.doe", "mantle.account.PaymentServices.authorize#SinglePayment", {
                paymentId,
                paymentGatewayConfigId: PAGE
            })
        ) || one("mantle.account.payment.Payment", {paymentId}).statusId

    function setUp() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        lib.party(org, "Card Entry Org", "OrgInternal")
        users.first = lib.user(prefix + "_FIRST", ["SALES_ORDER_EDIT"], org)
        users.second = lib.user(prefix + "_SECOND", ["SALES_ORDER_EDIT"], org)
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
    }
    return {
        org,
        PAGE,
        FIELDS,
        cards,
        entryOf,
        methodOf,
        cardOf,
        set,
        ago,
        users,
        customer,
        order,
        open,
        page,
        choose,
        status,
        cameBack,
        store,
        job,
        as,
        pays,
        lostAnswer,
        inVault,
        gatewayLib,
        sync,
        jobNow,
        oneOrder,
        payBy,
        authorizeAt,
        setUp,
        D
    }
}
;({make, lib, S, ENTRY, VAULT, METHOD})
