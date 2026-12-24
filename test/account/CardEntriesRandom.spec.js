// New cards at a gateway's own page in random orders of events (CardEntries.js): two staff, the customer's own page in the Shop and
// their payments, windows loaded again and left open, several cards a window, lost answers, a gateway that cannot be read, the job and
// time. Whatever the order, each card has the agreement of the page it was typed in, a card kept for later always arrives, and nothing
// of a one-order entry stays at the gateway. The seeds are fixed; a failure names its world and says its steps.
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
    const partyId = "CDRND_CUST" + ++worldCount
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
            const pays = () => {
                const stored = cards().payerCard({fromPartyId: partyId, toPartyId: org, ...orders[0]}, PAGE, () => {
                    const id = how === "refused" || how === "lost" ? null : save({agreed: "Y", orderId: null, entryLabel: null})
                    say("the customer pays and keeps the card: " + how + " " + (id || ""))
                    meanwhile.forEach(run)
                    login("john.doe")
                    ec.artifactExecution.disableAuthz()
                    if (["refused", "lost", "saved and lost"].includes(how))
                        throw Object.assign(new Error("PROFILE_NOT_STORED: " + how), {lost: how !== "refused"})
                    const references = {gatewayCimId: "TEST-CARD-" + id, gatewayCustomerId: "TEST-" + partyId}
                    const kept = gatewayLib().keptMethod(partyId, PAGE, references)
                    const all = Object.assign({paymentGatewayConfigId: PAGE}, references)
                    return kept || {paymentMethodId: gatewayLib().createCardMethod(partyId, all, id.slice(-4))}
                })
                if (how === "rolled back") throw new Error("ROLLED_BACK: the payment")
                return stored
            }
            const out = apart("john.doe", pays)
            if (out.error && !/PROFILE_NOT_STORED|ROLLED_BACK/.test(out.error)) found("PAYMENT", out.error)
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
        for (const {paymentMethodId, gatewayCimId, thruDateSetAuto} of methods()) {
            const {agreed, orderId, own} = given[gatewayCimId]
            const [entry] = rows(ENTRY, {paymentMethodId}).filter(row => row.entryLabel)
            if (seen.has(gatewayCimId)) found("TWICE", gatewayCimId)
            seen.add(gatewayCimId)
            if (own ? entry : !entry) found("WHOSE", gatewayCimId)
            if (entry && entry.keepCard !== agreed) found("AGREEMENT", gatewayCimId + " was given as " + agreed)
            if ((thruDateSetAuto === "Y") !== (agreed === "N")) found("KEPT", gatewayCimId + " was given as " + agreed)
            if (entry && entry.orderId !== orderId) found("OTHER_ORDER", gatewayCimId)
        }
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
    const has = new Set(methods().map(row => row.gatewayCimId))
    for (const [gatewayCimId, {agreed}] of Object.entries(given))
        if (agreed === "Y" && !has.has(gatewayCimId)) found("MISSING", gatewayCimId)
    const labels = rows(ENTRY, {partyId, keepCard: "N"}).map(row => row.entryLabel)
    const left = rows(VAULT, {partyId}).filter(row => labels.includes(row.entryLabel))
    if (left.length) found("LEFT", left.map(row => row.testCardId).join())
    const lasting = rows(ENTRY, {partyId}).filter(row => !["PceDone", "PceEnded"].includes(row.statusId))
    if (lasting.length) found("LASTING", lasting.map(row => row.paymentCardEntryId + " " + row.statusId).join())
    ec.user.setEffectiveTime(null)
    return wrong
}
const weights = {open: 7, page: 8, type: 8, status: 4, ownPage: 2, ownReturn: 2, pay: 3, job: 2, wait: 4, gateway: 1}
const names = Object.entries(weights).flatMap(([name, weight]) => Array(weight).fill(name))
function step(next, inside = false) {
    const pick = list => list[Math.floor(next() * list.length)]
    const back = () => (next() < 0.7 ? 0 : pick([0, 1, 2]))
    const name = pick(names)
    if (inside && name === "pay") return ["job"]
    const values = {
        open: () => [pick([0, 1]), pick([0, 1]), pick(["Y", "N"])],
        page: () => [back()],
        type: () => [back()],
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
                "saved after the page's time": [...only, ["wait", 6], ...keep, ["type", 1], ["status", 0, "closed"]]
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
