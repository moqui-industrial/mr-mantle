// Orders made at random from a seed, sold and bought, with discounts and charges of their lines and of their own, by the piece and by
// the box, billed in parts and sent back in parts until all of them is back: no return is refused, and the credits come to what was
// billed, to the cent, by the invoices alone. ReturnShares has the rules one by one. Run: ./moq test mr-mantle --spec ReturnsRandom
const lib = ec.resource.script("component://mr-mantle/test/order/ReturnFixtures.js")
const {R, num, sum} = lib
const fx = lib.fixtures("RRND")
const {svc} = fx
const SEED = 20261224, ORDERS = 5, SECONDS = 5
let state = SEED
const random = () => (state = (state * 48271) % 2147483647) / 2147483647
const between = (low, high) => low + Math.floor(random() * (high - low + 1)),
    pick = list => list[between(0, list.length - 1)],
    money = value => Math.max(0.01, Math.round(value * 100) / 100)

spec({
    setupSpec() {
        fx.setup()
        for (const userPermissionId of ["RETURN_CREDIT_APPROVE", "INVOICE_APPROVE"])
            svc("create#moqui.security.UserGroupPermission", {userGroupId: fx.state.users.ar, userPermissionId, fromDate: 0})
        svc("update#mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: fx.state.org, allowAccountingSelfApproval: "Y"})
    },
    setup() { fx.signIn() },
    cleanup() { fx.signIn() }
})

// One order all the way: what it is, what was billed and what its credits came to.
function there(buy) {
    const lines = Array.from({length: between(1, 2)}, () => {
        const box = pick([0, 0, 3, 7, 12]), quantity = box ? 1 : between(2, 5), price = pick([10, 19.99, 7.77, 33.33, 94.34])
        const under = []
        if (random() < 0.6) under.push(["ItemDiscount", 1, -money(price * random() * 0.5)])
        if (random() < 0.4) under.push(["ItemMiscCharge", 1, money(random() * 3)])
        return [box, quantity, price, under]
    })
    const value = lines.reduce((total, [, quantity, price]) => total + quantity * price, 0)
    const own = [["ItemDiscount", 1, -money(value * random() * 0.08)]]
    const freight = buy ? 0 : money(random() * 40)
    if (freight) own.push(["ItemShipping", 1, freight])
    const o = fx.order(lines, own, {buy})
    // the pieces of the lines by their numbers, billed in two parts and back in up to three
    const pieces = lines.map(([box, quantity], i) => [o.seqs[i], (box || 1) * quantity])
    const inParts = (count, run) => {
        const left = new Map(pieces)
        for (let part = 1; part <= count; part++) {
            const taken = {}
            for (const [seq, quantity] of left) if (quantity) taken[seq] = part === count ? quantity : between(1, quantity)
            for (const seq of Object.keys(taken)) left.set(seq, left.get(seq) - taken[seq])
            if (Object.keys(taken).length) run(taken)
        }
    }
    inParts(2, taken => fx.ship(o, taken))
    const credits = [],
        back = {seq: o.seqs[o.seqs.length - 1], first: money(freight * random())}
    const freightBack = amount => {
        const returnId = fx.drafted(o, {[back.seq]: 1}, {responseAmount: amount})
        svc(R + "approve#Return", {returnId})
        credits.push(fx.creditedAt(fx.settle(o, returnId, [], {receiptless: true, reason: "Spec"})))
    }
    if (freight > back.first) freightBack(back.first)
    inParts(between(2, 3), taken => credits.push(fx.back(o, taken)))
    if (freight) freightBack(freight > back.first ? money(freight - back.first) : freight)
    return {lines, own, billed: num(sum(fx.totals(o), total => total)), credited: num(sum(credits, total => total)), credits}
}

feature("whatever was billed of an order is credited once all of it is back, to the cent", {
    when() {
        const start = Date.now(), done = []
        while (done.length < ORDERS && Date.now() - start < SECONDS * 1000) done.push(there(done.length % 3 === 2))
        return {done}
    },
    then({done}) {
        done.length > 2
        done.filter(order => order.billed !== order.credited) == []
    }
})
