// New cards at a gateway's own page in random orders of events (CardEntries.js): two staff, the customer's own page in the Shop and
// their payments, windows loaded again and left open, several cards a window, cards edited, deposits, the customer merged into another,
// lost answers, a gateway that cannot be read, the job and time. Whatever the order, each card has the agreement of the page it was
// typed in, a card kept for later always arrives, and nothing of a one-order entry stays at the gateway once its order is done with it.
// The seeds are fixed; a failure names its world and says its steps. Then the same with threads at once.
// Standalone: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec CardEntriesRandom
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {find, one, rows, code} = lib
const S = "mantle.account.CardEntryServices."
const T = "mantle.account.PaymentTestServices."
const ENTRY = "mantle.account.method.PaymentCardEntry"
const VAULT = "mantle.account.method.PaymentGatewayTestCard"
const METHOD = "mantle.account.method.PaymentMethod"
const CONFIG = "mantle.account.method.PaymentGatewayConfig"
const org = "CDRND_ORG"
const PAGE = "CDRND_PAGE"
const WORLDS = 4
const MINUTE = 60000
const DAY = 1440 * MINUTE
const waits = [1 / 60, 1 / 3, 61 / 60, 5, 8, 14, 17.5, 1500].map(minutes => minutes * MINUTE)
const cards = () => ec.resource.script("component://mr-mantle/service/mantle/account/CardEntries.js")
const gatewayLib = () => ec.resource.script("component://mr-mantle/service/mantle/ext/account/gateway/GatewayLib.js")
let staff
let worldCount = 0

// a small generator of the same numbers for a seed
function random(seed) {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6d2b79f5) | 0
        let t = Math.imul(a ^ (a >>> 15), 1 | a)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}
function apart(username, work) {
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
// One customer with two orders: runs the steps and answers what is wrong, each kind with the steps up to it.
function world(steps) {
    let partyId = "CDRND_CUST" + ++worldCount
    lib.party(partyId, "Random Customer " + worldCount, "Customer")
    const orders = [0, 1].map(() => {
        const made = call(lib.O + "create#Order", {customerPartyId: partyId, vendorPartyId: org, currencyUomId: "USD"})
        find("mantle.order.OrderHeader", {orderId: made.orderId}).updateAll({statusId: "OrderPlaced"})
        return made
    })
    const start = Date.parse("2026-06-01T12:00:00Z")
    let now = start
    let cardCount = 0
    const log = []
    const given = {}
    const windows = []
    const entries = []
    const wrong = new Map()
    const deposits = new Set()
    const say = text => log.push(Math.round((now - start) / 6000) / 10 + "m " + text)
    const found = (kind, text) => wrong.has(kind) || wrong.set(kind, log.concat("=> " + kind + ": " + text).join("\n"))
    const goTo = time => {
        now = time
        ec.user.setEffectiveTime(now)
    }
    const readable = on =>
        find(CONFIG, {paymentGatewayConfigId: PAGE}).updateAll({
            cardFindServiceName: T + (on ? "find#TestEnteredCards" : "noSuch#Service")
        })
    // a card typed at the gateway, which knows the record of the page and nothing else
    const save = ({agreed, orderId, entryLabel}) => {
        const testCardId = partyId + "_" + ++cardCount
        const lastFour = String(1000 + cardCount)
        apart("john.doe", () =>
            call("create#" + VAULT, {testCardId, paymentGatewayConfigId: PAGE, partyId, entryLabel, lastFour})
        )
        given["TEST-CARD-" + testCardId] = {agreed, orderId, own: !entryLabel}
        return testCardId
    }
    const last = (list, back) => list[list.length - 1 - (back % list.length)]
    const sync = () => {
        const out = lib.run("john.doe", T + "find#TestEnteredCards", {paymentGatewayConfigId: PAGE, partyId})
        return gatewayLib().keepOwnCards(partyId, PAGE, Array.from(out.cards))
    }
    let merged = false
    const act = {
        open([user, order, agreed]) {
            const out = apart(staff[user], () =>
                cards().open({
                    paymentGatewayConfigId: PAGE,
                    partyId,
                    organizationPartyId: org,
                    keepCard: agreed,
                    currencyUomId: "USD",
                    ...orders[order]
                })
            )
            say("staff " + user + " opens " + agreed + " for order " + order + ": " + (out.error || out.paymentCardEntryId))
            // nobody waits for anybody
            if (out.error) found("REFUSED", out.error)
            else entries.push({id: out.paymentCardEntryId, user, agreed, orderId: orders[order].orderId})
        },
        page([back]) {
            const entry = entries.length && last(entries, back)
            if (!entry) return
            const out = lib.run(staff[entry.user], S + "page#CardEntry", {paymentCardEntryId: entry.id, returnUrl: "x"})
            say("the page of entry " + entry.id + ": " + (code(out) || "window " + windows.length))
            const {entryLabel} = one(ENTRY, {paymentCardEntryId: entry.id})
            // the gateway may take a card long after the time it says
            if (!out.error) windows.push({...entry, entryLabel, until: now + 40 * MINUTE})
        },
        type([back]) {
            const usable = windows.filter(window => window.until >= now)
            if (!usable.length) return
            const window = last(usable, back)
            say("card " + save(window) + " is saved in window " + windows.indexOf(window) + ", agreed " + window.agreed)
        },
        status([back, windowState]) {
            const entry = entries.length && last(entries, back)
            if (!entry) return
            const out = lib.run(staff[entry.user], S + "status#CardEntry", {paymentCardEntryId: entry.id, windowState})
            say("status of entry " + entry.id + " " + (windowState || "") + ": " + (out.state || out.error))
        },
        ownPage() {
            windows.push({agreed: "Y", orderId: null, entryLabel: null, until: now + 40 * MINUTE})
            say("the customer opens their own page: window " + (windows.length - 1))
        },
        ownReturn() {
            say("the customer comes back: " + sync())
        },
        // the customer pays with a new card and keeps it; steps of others come while the gateway stores it
        pay([how, ...meanwhile]) {
            const known = cards().knownReferences({paymentGatewayConfigId: PAGE, partyId})
            const pays = () => {
                const stored = cards().payerCard({fromPartyId: partyId, toPartyId: org, ...orders[0]}, PAGE, known, () => {
                    const id = how === "refused" || how === "lost" ? null : save({agreed: "Y", orderId: null, entryLabel: null})
                    say("the customer pays and keeps the card: " + how + " " + (id || ""))
                    meanwhile.forEach(run)
                    login("john.doe")
                    ec.artifactExecution.disableAuthz()
                    if (["refused", "lost", "saved and lost"].includes(how))
                        throw Object.assign(new Error("PROFILE_NOT_STORED: " + how), {lost: how !== "refused"})
                    const references = {gatewayCimId: "TEST-CARD-" + id, gatewayCustomerId: "TEST-" + partyId}
                    return gatewayLib().keepCard(partyId, PAGE, {...references, lastFour: id.slice(-4)})
                })
                if (how === "rolled back") throw new Error("ROLLED_BACK: the payment")
                return stored
            }
            const out = apart("john.doe", pays)
            if (out.error && !/PROFILE_NOT_STORED|ROLLED_BACK/.test(out.error)) found("PAYMENT", out.error)
        },
        // staff change the name on a card, which makes a new payment method of it
        edit([back]) {
            const list = methods().filter(row => !row.thruDate)
            if (!list.length) return
            const {paymentMethodId} = last(list, back)
            const firstNameOnAccount = "Name " + log.length
            const values = {paymentMethodId, firstNameOnAccount}
            const out = lib.run(staff[0], "mantle.account.PaymentMethodServices.update#CreditCard", values)
            say("payment method " + paymentMethodId + " is edited: " + (out.error || out.paymentMethodId))
            if (out.error) found("EDIT", out.error)
        },
        // a part of an order's total is taken with its one-order card
        deposit([back]) {
            const list = methods().filter(row => !row.thruDate && given[row.gatewayCimId].agreed === "N")
            if (!list.length) return
            const {paymentMethodId, gatewayCimId, gatewayCustomerId} = last(list, back)
            const {orderId} = given[gatewayCimId]
            find("mantle.order.OrderHeader", {orderId}).updateAll({grandTotal: 500})
            call("create#mantle.account.payment.Payment", {
                paymentTypeEnumId: "PtInvoicePayment",
                orderId,
                paymentMethodId,
                fromPartyId: partyId,
                toPartyId: org,
                amount: 5,
                amountUomId: "USD",
                statusId: "PmntDelivered",
                effectiveDate: new Date(now)
            })
            deposits.add(gatewayCustomerId)
            say("a deposit on order " + orderId + " with payment method " + paymentMethodId)
        },
        // the customer is merged into another, once; the test gateway's own record is of a party, so it is read first
        merge() {
            if (merged) return
            merged = true
            sync()
            const toPartyId = partyId + "_KEPT"
            lib.party(toPartyId, "Kept Customer " + worldCount, "Customer")
            const names = {fromPartyId: partyId, toPartyId}
            const out = lib.run("john.doe", "mantle.party.DuplicateServices.merge#Parties", names)
            say("the customer is merged into " + toPartyId)
            if (out.error || rows(ENTRY, {partyId}).length) found("MERGE", out.error || "entries were left")
            partyId = toPartyId
        },
        job() {
            const {added, removed, failed, error} = lib.run("john.doe", S + "finish#CardEntries", {})
            say("the job: added " + added + ", removed " + removed + ", failed " + failed)
            if (failed || error) found("JOB", String(error || failed))
        },
        wait([time]) {
            goTo(now + waits[time])
            say("time passes")
        },
        gateway([on]) {
            readable(on)
            say("the gateway " + (on ? "answers" : "cannot be read"))
        }
    }
    const run = ([name, ...values]) => act[name](values)
    const methods = () => rows(METHOD, {ownerPartyId: partyId}).filter(row => row.gatewayCimId)
    const check = () => {
        const seen = new Set()
        for (const {paymentMethodId, gatewayCimId, gatewayCustomerId, thruDate} of methods()) {
            const {agreed, orderId, own} = given[gatewayCimId]
            const [entry] = rows(ENTRY, {paymentGatewayConfigId: PAGE, gatewayCustomerId})
            // an ended one is of before an edit
            if (!thruDate && seen.has(gatewayCimId)) found("TWICE", gatewayCimId)
            if (!thruDate) seen.add(gatewayCimId)
            if (own ? entry : !entry) found("WHOSE", gatewayCimId)
            if (entry && (entry.keepCard !== agreed || entry.orderId !== orderId)) found("AGREEMENT", gatewayCimId)
            // what decides which order may use it
            const only = cards().orderOnly([paymentMethodId]).get(paymentMethodId) || null
            if (only !== (agreed === "N" ? orderId : null)) found("USED_FOR", paymentMethodId + " " + only)
        }
        for (const gatewayCustomerId of deposits)
            if (!rows(METHOD, {gatewayCustomerId}).some(row => row.gatewayCimId && !row.thruDate))
                found("GONE", gatewayCustomerId)
    }
    goTo(start)
    readable(true)
    for (const step of steps) {
        run(step)
        check()
    }
    // in the end every card kept for later has its method, and the entries of one order have nothing at the gateway
    readable(true)
    for (let day = 0; day < 4; day++) {
        goTo(now + DAY + 10 * MINUTE)
        act.job()
    }
    sync()
    check()
    // and those of a cancelled order go whatever was taken
    deposits.clear()
    for (const {orderId} of orders) find("mantle.order.OrderHeader", {orderId}).updateAll({statusId: "OrderCancelled"})
    goTo(now + DAY)
    act.job()
    const has = new Set(methods().map(row => row.gatewayCimId))
    for (const [gatewayCimId, {agreed}] of Object.entries(given))
        if (agreed === "Y" && !has.has(gatewayCimId)) found("MISSING", gatewayCimId)
    const labels = rows(ENTRY, {partyId, keepCard: "N"}).map(row => row.entryLabel)
    const left = rows(VAULT, {paymentGatewayConfigId: PAGE}).filter(row => labels.includes(row.entryLabel))
    if (left.length) found("LEFT", left.map(row => row.testCardId).join())
    const lasting = rows(ENTRY, {partyId}).filter(row => !["PceDone", "PceEnded"].includes(row.statusId))
    if (lasting.length) found("LASTING", lasting.map(row => row.paymentCardEntryId + " " + row.statusId).join())
    ec.user.setEffectiveTime(null)
    return wrong
}
const weights = {
    open: 7,
    page: 8,
    type: 8,
    status: 4,
    ownPage: 2,
    ownReturn: 2,
    pay: 3,
    edit: 3,
    deposit: 2,
    merge: 1,
    job: 2,
    wait: 4,
    gateway: 1
}
const names = Object.entries(weights).flatMap(([name, weight]) => Array(weight).fill(name))
function step(next, inside = false) {
    const pick = list => list[Math.floor(next() * list.length)]
    const back = () => (next() < 0.7 ? 0 : pick([0, 1, 2]))
    const name = pick(names)
    if (inside && ["pay", "merge"].includes(name)) return ["job"]
    const values = {
        open: () => [pick([0, 1]), pick([0, 1]), pick(["Y", "N"])],
        page: () => [back()],
        type: () => [back()],
        edit: () => [back()],
        deposit: () => [back()],
        status: () => [back(), pick([null, "returned", "closed"])],
        pay: () => [
            pick(["answered", "saved and lost", "lost", "refused", "rolled back"]),
            ...Array.from({length: pick([0, 1, 2])}, () => step(next, true))
        ],
        wait: () => [Math.floor(next() * (next() < 0.9 ? 7 : 8))],
        gateway: () => [next() < 0.7]
    }
    return [name, ...(values[name] ? values[name]() : [])]
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        lib.party(org, "Random Card Org", "OrgInternal")
        staff = ["CDRND_FIRST", "CDRND_SECOND"].map(username => lib.user(username, ["SALES_ORDER_EDIT"], org))
        call("create#" + CONFIG, {
            paymentGatewayConfigId: PAGE,
            paymentGatewayTypeEnumId: "PgtTest",
            description: "Spec random",
            authorizeServiceName: T + "alwaysApprove#PaymentAuthorization",
            cardEntryServiceName: T + "prepare#TestCardEntry",
            cardFindServiceName: T + "find#TestEnteredCards",
            cardRemoveServiceName: T + "remove#TestEnteredCards"
        })
    },
    cleanup() {
        ec.user.setEffectiveTime(null)
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature(
    "in any order of events each card has the agreement of its page, arrives when it is kept, and else leaves nothing behind",
    {
        when() {
            ec.artifactExecution.disableAuthz()
            const wrong = []
            // orders of events that once put a card under another agreement
            const only = [
                ["open", 0, 0, "N"],
                ["page", 0]
            ]
            const keep = [
                ["open", 1, 1, "Y"],
                ["page", 0]
            ]
            const short = {
                "two cards in one window": [
                    ...only,
                    ["type", 0],
                    ["status", 0, "closed"],
                    ...keep,
                    ["type", 1],
                    ["status", 0, "closed"]
                ],
                "a lost card of the customer's payment": [
                    ...only,
                    ["pay", "saved and lost"],
                    ["wait", 3],
                    ["status", 0, "closed"],
                    ...keep,
                    ["type", 1],
                    ["status", 0, "closed"]
                ],
                "a payment rolled back, then one lost": [
                    ...only,
                    ["pay", "rolled back"],
                    ["wait", 3],
                    ["status", 0, "closed"],
                    ["type", 0],
                    ["pay", "lost"],
                    ["wait", 3],
                    ["job"]
                ],
                "saved after the page's time": [...only, ["wait", 6], ...keep, ["type", 1], ["status", 0, "closed"]],
                "edited, then a deposit, then merged": [
                    ...only,
                    ["type", 0],
                    ["status", 0, "closed"],
                    ["edit", 0],
                    ["deposit", 0],
                    ["merge"],
                    ["edit", 0],
                    ["wait", 7],
                    ["job"]
                ]
            }
            for (const [name, steps] of Object.entries(short))
                for (const text of world(steps).values()) wrong.push(name + "\n" + text)
            for (let seed = 1; seed <= WORLDS; seed++) {
                const next = random(seed)
                const steps = Array.from({length: 12 + Math.floor(next() * 14)}, () => step(next))
                for (const text of world(steps).values()) wrong.push("world " + seed + "\n" + text)
            }
            return {wrong}
        },
        then(r) {
            r.wrong.slice(0, 2).join("\n\n") === ""
        }
    }
)

const ROUNDS = 2
feature("with threads at once each card has the agreement of its page and is one payment method", {
    when() {
        ec.artifactExecution.disableAuthz()
        find(CONFIG, {paymentGatewayConfigId: PAGE}).updateAll({cardFindServiceName: T + "find#TestEnteredCards"})
        const wrong = []
        for (let round = 0; round < ROUNDS; round++) {
            const partyId = "CDRND_THR" + round
            const made = ec.transaction.runRequireNew(60, "Error", () => {
                lib.party(partyId, "Threads " + round, "Customer")
                return ["N", "Y"].map(keepCard => {
                    const values = {customerPartyId: partyId, vendorPartyId: org, currencyUomId: "USD"}
                    const {orderId, orderPartSeqId} = call(lib.O + "create#Order", values)
                    find("mantle.order.OrderHeader", {orderId}).updateAll({statusId: "OrderPlaced", grandTotal: 50})
                    login(staff[0])
                    ec.artifactExecution.disableAuthz()
                    const {paymentCardEntryId} = cards().open({
                        paymentGatewayConfigId: PAGE,
                        partyId,
                        organizationPartyId: org,
                        currencyUomId: "USD",
                        keepCard,
                        orderId,
                        orderPartSeqId
                    })
                    login("john.doe")
                    ec.artifactExecution.disableAuthz()
                    return {id: paymentCardEntryId, keepCard, orderId}
                })
            })
            const told = parallel(
                4,
                (index, {made, partyId, PAGE, ENTRY, VAULT, org, user, round}) => {
                    const start = username => {
                        login(username)
                        ec.artifactExecution.disableAuthz()
                    }
                    start("john.doe")
                    const C = ec.resource.script("component://mr-mantle/service/mantle/account/CardEntries.js")
                    const G = ec.resource.script("component://mr-mantle/service/mantle/ext/account/gateway/GatewayLib.js")
                    const run = (name, values) => ec.service.sync().name(name).parameters(values).call()
                    const said = []
                    const apart = work => {
                        try {
                            return ec.transaction.runRequireNew(60, "Error", work)
                        } catch (error) {
                            // what a finished entry or a method another ended meanwhile answers
                            if (!/CARD_ENTRY_OVER|CARD_ENTRY_PENDING/.test(error.message)) said.push(String(error.message))
                            return {}
                        } finally {
                            ec.message.clearErrors()
                        }
                    }
                    const put = (name, lastFour, entryLabel) => {
                        const testCardId = "CDRNDT" + round + "_" + name
                        const values = {testCardId, paymentGatewayConfigId: PAGE, partyId, lastFour, entryLabel}
                        apart(() => run("create#" + VAULT, values))
                        return testCardId
                    }
                    const find = "mantle.account.PaymentTestServices.find#TestEnteredCards"
                    const sync = () =>
                        apart(() => {
                            const {cards} = run(find, {paymentGatewayConfigId: PAGE, partyId})
                            G.keepOwnCards(partyId, PAGE, Array.from(cards))
                        })
                    if (index < 2) {
                        // a window of staff, loaded twice, with a card each time; the first is edited
                        start(user)
                        const {id, keepCard} = made[index]
                        const values = {paymentCardEntryId: id}
                        const label = ec.entity.find(ENTRY).condition(values).disableAuthz().one().entryLabel
                        const lastFour = keepCard === "N" ? "0001" : "0002"
                        apart(() => C.execute("page", {...values, returnUrl: "x"}))
                        put(keepCard + "1", lastFour, label)
                        apart(() => C.execute("page", {...values, returnUrl: "x"}))
                        const {paymentMethodId} = apart(() => C.execute("status", {...values, windowState: "closed"}))
                        put(keepCard + "2", lastFour, label)
                        if (paymentMethodId)
                            apart(() =>
                                run("mantle.account.PaymentMethodServices.update#CreditCard", {
                                    paymentMethodId,
                                    firstNameOnAccount: "Ann"
                                })
                            )
                    } else if (index === 2) {
                        // the customer pays and keeps a card, and their own page comes back
                        const payment = {fromPartyId: partyId, toPartyId: org}
                        const known = C.knownReferences({paymentGatewayConfigId: PAGE, partyId})
                        apart(() =>
                            C.payerCard(payment, PAGE, known, () => {
                                const testCardId = put("O1", "0003", null)
                                sync()
                                return G.keepCard(partyId, PAGE, {
                                    gatewayCimId: "TEST-CARD-" + testCardId,
                                    gatewayCustomerId: "TEST-" + partyId,
                                    lastFour: "0003"
                                })
                            })
                        )
                        put("O2", "0003", null)
                        sync()
                    } else
                        for (let turn = 0; turn < 4; turn++) {
                            ec.entity.find(ENTRY).condition({partyId}).disableAuthz().updateAll({lookupDate: null})
                            apart(() => run("mantle.account.CardEntryServices.finish#CardEntries", {}))
                            sync()
                        }
                    return said.join(" | ")
                },
                {made, partyId, PAGE, ENTRY, VAULT, org, user: staff[0], round},
                {transaction: false}
            )
            wrong.push(...Array.from(told).filter(Boolean))
            const seen = new Set()
            for (const method of rows(METHOD, {ownerPartyId: partyId}).filter(row => row.gatewayCimId)) {
                const {cardNumber} = one("mantle.account.method.CreditCard", {paymentMethodId: method.paymentMethodId})
                const page = {"0001": made[0], "0002": made[1]}[cardNumber.slice(-4)]
                const only = cards().orderOnly([method.paymentMethodId]).get(method.paymentMethodId)
                if (only !== (page?.keepCard === "N" ? page.orderId : undefined))
                    wrong.push(method.gatewayCimId + " is used for " + only)
                if (method.thruDate) continue
                if (seen.has(method.gatewayCimId)) wrong.push(method.gatewayCimId + " is two payment methods")
                seen.add(method.gatewayCimId)
            }
        }
        return {wrong}
    },
    then(r) {
        r.wrong.join("\n") === ""
    }
})
