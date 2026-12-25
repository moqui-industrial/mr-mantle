// What returned pieces are credited where it was not all settled when they were raised (service/mantle/order/ReturnAdjustments.js,
// ReturnSettlement.js): pieces that are replaced, a late discount whose draft is cancelled, and a price finer than a cent. ReturnShares
// has the shares themselves. Run: ./moq test mr-mantle --spec ReturnSettledShares
const lib = ec.resource.script("component://mr-mantle/test/order/ReturnFixtures.js")
const {R, ORDER_ITEM, ITEM} = lib
const fx = lib.fixtures("RSET")
const {svc, rows} = fx
const DISCOUNT = "ItemDiscount", CHARGE = "ItemMiscCharge"

spec({
    setupSpec() { fx.setup() },
    setup() { fx.signIn() },
    cleanup() { fx.signIn() }
})

// The pieces of the first line that come back in a return with a response, approved and arrived: the return
function arrived(o, quantity, returnResponseEnumId = "RrspCredit") {
    const returnId = fx.drafted(o, {"01": quantity}, {returnResponseEnumId})
    svc(R + "approve#Return", {returnId})
    fx.arrive(returnId, {"01": quantity})
    return returnId
}
const settled = (o, returnId, taken) => fx.creditedAt(fx.settle(o, returnId, taken))

feature("a piece that is replaced takes none of its line's discount or charge, and the pieces credited have their own share", {
    when() {
        const pair = (type, amount) => {
            const o = fx.order([[0, 2, 100, [[type, 1, amount]]]])
            fx.ship(o, {"01": 2})
            const [replaced, credited] = [arrived(o, 1, "RrspReplace"), arrived(o, 1)]
            fx.settle(o, replaced)
            return settled(o, credited)
        }
        // of a return of two one is credited and the other replaced, then the rest comes back
        const four = fx.order([[0, 4, 10, [[DISCOUNT, 1, -2]]]])
        fx.ship(four, {"01": 4})
        const both = arrived(four, 2), item = fx.itemOf(both, "01")
        const first = settled(four, both, [[item, 1]])
        const p = {returnId: both, lineList: [{returnItemSeqId: item, quantity: 1, returnResponseEnumId: "RrspReplace"}]}
        fx.as("ar", () => svc(R + "settle#Return", {...p, previewVersion: svc(R + "preview#ReturnSettlement", p).previewVersion, operationKey: fx.key()}))
        return {discount: pair(DISCOUNT, -60), charge: pair(CHARGE, 60), four: [first, fx.back(four, {"01": 1}), fx.back(four, {"01": 1})]}
    },
    then({discount, charge, four}) {
        discount == 70
        charge == 130
        four == [9.5, 9.5, 9.5]
    }
})

feature("a return raised while a late discount's draft stands names the draft, and once that is cancelled is credited without it", {
    when() {
        const late = (own, item) => {
            const o = fx.order([[0, 2, 10, own]])
            fx.whole(o)
            svc("create#" + ORDER_ITEM, {...fx.partOf(o), itemTypeEnumId: DISCOUNT, quantity: 1, unitAmount: -3, itemDescription: "Late", ...item})
            const {invoiceId} = svc(lib.I + "create#InvoiceFromSource", fx.partOf(o))
            const shipmentId = fx.picked(o, {"01": 2})
            for (const verb of ["pack", "ship"]) svc(lib.S + verb + "#Shipment", {shipmentId})
            const returnIds = [arrived(o, 1), arrived(o, 1)]
            const raised = rows(ITEM, {returnId: returnIds[0]}).filter(row => row.parentItemSeqId).map(row => lib.num(row.returnPrice))
            const refused = fx.refusal(() => fx.settle(o, returnIds[0]))
            svc(lib.I + "cancel#Invoice", {invoiceId})
            return {raised, told: refused.includes("CREDIT_EXCEEDS_INVOICE: Invoice " + invoiceId + " is a draft of -$3.00") && refused.includes("Cancel it"),
                credited: returnIds.map(returnId => settled(o, returnId))}
        }
        return {order: late([]), line: late([[DISCOUNT, 1, -1]], {parentItemSeqId: "01"})}
    },
    then({order, line}) {
        order == {raised: [], told: true, credited: [10, 10]}
        line == {raised: [-0.5], told: true, credited: [9.5, 9.5]}
    }
})

feature("pieces at a price finer than a cent are credited from the line's start: all of them come to what was billed", {
    when() {
        const pieces = (quantity, price, taken, options) => {
            const o = fx.order([[0, quantity, price]], [], options)
            fx.ship(o, {"01": quantity})
            return [fx.totals(o), taken.map(count => fx.back(o, {"01": count}))]
        }
        return {three: pieces(3, 10.005, [1, 1, 1]), eighths: pieces(100, 0.125, [1, 1, 1, 1, 96]), bought: pieces(3, 10.005, [1, 1, 1], {buy: true})}
    },
    then({three, eighths, bought}) {
        three == [[30.02], [10.01, 10.01, 10]]
        eighths == [[12.5], [0.13, 0.12, 0.13, 0.12, 12]]
        bought == [[30.02], [10.01, 10.01, 10]]
    }
})

feature("pieces at a price finer than a cent on two invoices are credited by them where a return needs no settlement", {
    when() {
        const pieces = (counts, options) => {
            const o = fx.order([[0, 4, 0.3525]])
            for (const _ of [1, 2]) fx.ship(o, {"01": 2})
            return [fx.totals(o), counts.map(count => {
                const returnId = fx.drafted(o, {"01": count}, {responseImmediate: "Y"})
                svc(R + "approve#Return", {returnId})
                return fx.creditedAt(new Set(rows(lib.CREDIT, {returnId}).map(row => row.invoiceId)))
            })]
        }
        fx.switches({returnSettlementRequired: "N"})
        try {
            return {pairs: pieces([2, 2]), odd: pieces([1, 3]), all: pieces([4])}
        } finally {
            fx.switches({returnSettlementRequired: "Y"})
        }
    },
    then({pairs, odd, all}) {
        pairs == [[0.71, 0.71], [0.71, 0.71]]
        odd[1][0] + odd[1][1] == 1.42
        all == [[0.71, 0.71], [1.42]]
    }
})

feature("a discount taken off a return by a person does not come again when it is settled; a price given for it stays", {
    when() {
        const changed = change => {
            const o = fx.order([[0, 2, 10, [[DISCOUNT, 1, -2]]]])
            fx.ship(o, {"01": 2})
            const returnId = fx.drafted(o, {"01": 1}, {returnResponseEnumId: "RrspCredit"})
            change({returnId, returnItemSeqId: rows(ITEM, {returnId}).find(row => row.parentItemSeqId).returnItemSeqId})
            svc(R + "approve#Return", {returnId})
            fx.arrive(returnId, {"01": 1})
            return settled(o, returnId)
        }
        return {off: changed(item => svc(R + "delete#ReturnItem", item)), given: changed(item => svc(R + "update#ReturnItem", {...item, returnPrice: -4}))}
    },
    then({off, given}) {
        off == 10
        given == 6
    }
})

feature("a charge and a discount added late are on an invoice without the line's goods: what is over that one is credited on the first", {
    when() {
        const o = fx.order([[0, 2, 10], [0, 2, 10]])
        fx.whole(o)
        const late = item => svc("create#" + ORDER_ITEM, {...fx.partOf(o), quantity: 1, ...item})
        late({parentItemSeqId: "01", itemTypeEnumId: CHARGE, unitAmount: 9})
        late({itemTypeEnumId: DISCOUNT, unitAmount: -6})
        fx.whole(o)
        fx.ship(o, {"01": 2, "02": 2})
        return {billed: fx.totals(o), back: [fx.back(o, {"01": 2}), fx.back(o, {"02": 2})]}
    },
    then({billed, back}) {
        billed == [40, 3]
        back == [25.45, 17.55]
    }
})
