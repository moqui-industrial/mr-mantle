// The adjustments that come back with a returned order line: the discounts, charges and tax under it, and its share of the
// discounts of the order itself (a line of the order part of its own, no product, billed below zero), which is spread over the
// part's product lines by what each was billed, its own discounts and charges in and tax aside, as sales tax spreads it
// (SalesTax.js). Freight and other charges of the order itself stay: they are returned by an amount of their own.
//
// A share is counted from the start, as a line's parts are billed (LineUnits.js): what goes with all that is back of the line, this
// item with it, rounded, less what the other returns took. So shares too small to round to a cent come with a later piece, and
// all that comes back has all that was billed. An item that is replaced credits nothing, so it neither has a share nor counts as back,
// but for what was credited of it before. When an item is settled its shares are divided again by what is billed and credited
// then (settling), as an invoice may have come or gone since it was raised. Each is a return item under the line's, a quantity of 1 at the share
// (returnPrice); proratedPrice keeps it as worked out, so that another returnPrice is known for a person's, which stays, and what
// that person took off or put on is not made up by the next return.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, call} = lib
const {dec, rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const lineUnits = ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js")
const ORDER_ITEM = "mantle.order.OrderItem",
    BILLING = "mantle.order.OrderItemBilling",
    CREDIT = "mantle.order.return.ReturnItemBilling",
    INVOICE = "mantle.account.invoice.Invoice",
    INVOICE_ITEM = "mantle.account.invoice.InvoiceItem",
    ITEM = "mantle.order.return.ReturnItem"
const {taxTypes} = ec.resource.script("component://mr-mantle/service/mantle/order/OrderItemKinds.js")
const zero = toDecimal(0),
    whole = toDecimal(1)
const sum = (list, value) => list.reduce((total, row) => total.add(dec(value(row))), zero)
const isProduct = item =>
    !!find("moqui.basic.EnumGroupMember", {enumGroupEnumId: "EngItemsProduct", enumId: item.itemTypeEnumId}).useCache(true).one()
const givenByPerson = item => item.proratedPrice != null && !dec(item.returnPrice).eq(dec(item.proratedPrice))

// What was billed and what is back of the lines of an order part, read at once: billed(seq) and taken(seq) in money, back(line)
// the quantity on returns in stock units, but for the items given and what is under them. before: items whose adjustments are the
// rows given, not those written. settling: of the other items only those credited count, with before, as the shares of the rest are
// divided when they are settled. Before that a draft below nothing, of a discount added late with no goods to take it off, bills
// nothing yet; its settlement is refused while the draft stands (ReturnSettlement.js draftInTheWay).
function read(orderItem, except, before, settling) {
    const {orderId, orderPartSeqId} = orderItem
    const currencyUomId = one("mantle.order.OrderHeader", {orderId})?.currencyUomId || null
    const money = value => ec.l10n.roundCurrency(value, currencyUomId)
    const lines = rows(ORDER_ITEM, {orderId, orderPartSeqId})
    const links = rows(BILLING, {orderId}).filter(row => row.quantity == null || !dec(row.quantity).isZero())
    const waiting = new Set(settling ? [] : rowsIn(INVOICE, "invoiceId", unique(links.map(row => row.invoiceId)), {statusId: "InvoiceInProcess"})
        .filter(row => dec(row.invoiceTotal).compare(0) < 0).map(row => row.invoiceId))
    const billings = links.filter(row => !waiting.has(row.invoiceId))
    const invoiceItems = new Map(
        rowsIn(INVOICE_ITEM, "invoiceId", unique(billings.map(row => row.invoiceId))).map(row => [
            row.invoiceId + ":" + row.invoiceItemSeqId,
            row
        ])
    )
    const linksOf = seq => billings.filter(row => row.orderItemSeqId === seq)
    const linkMoney = row =>
        row.partAmount != null
            ? dec(row.partAmount)
            : money(dec(row.quantity ?? 1).multiply(dec(invoiceItems.get(row.invoiceId + ":" + row.invoiceItemSeqId)?.amount)))
    const keyOf = (row, seq = row.returnItemSeqId) => row.returnId + ":" + seq
    const left = new Set(except.map(row => keyOf(row))),
        given = new Set(before.map(({item}) => keyOf(item)))
    const itemOf = row => keyOf(row, row.parentItemSeqId || row.returnItemSeqId)
    const standing = rows(ITEM, {orderId}).filter(row => row.statusId !== "ReturnCancelled" && !left.has(itemOf(row)))
    const creditedOf = creditedStock(standing.filter(row => !row.parentItemSeqId))
    // how much of an item counts: all of it, or what was credited of one that is replaced
    const counted = new Map()
    for (const item of standing.filter(row => !row.parentItemSeqId)) {
        const replaced = item.returnResponseEnumId === "RrspReplace" && !given.has(itemOf(item))
        const some = !given.has(itemOf(item)) && (settling || replaced)
        if (some && creditedOf(item).isZero()) continue
        counted.set(itemOf(item), {back: replaced ? creditedOf(item) : dec(item.returnQuantity ?? 1), replaced})
    }
    const others = standing
        .filter(row => counted.has(itemOf(row)) && !(row.parentItemSeqId && given.has(itemOf(row))))
        .concat(before.flatMap(({rows: own}) => own))
    return {
        lines,
        money,
        billed: seq => sum(linksOf(seq), linkMoney),
        billedStock: line => lineUnits.of(line).stock(sum(linksOf(line.orderItemSeqId), row => row.quantity ?? 1)),
        back: line => sum(others.filter(row => row.orderItemSeqId === line.orderItemSeqId), row => counted.get(itemOf(row)).back),
        // what an adjustment's other return items took of it: as worked out, else what they come to; under a replaced item what was
        // credited
        taken: seq =>
            sum(
                others.filter(row => row.orderItemSeqId === seq),
                row => {
                    const own = money(dec(row.returnQuantity ?? 1).multiply(dec(row.proratedPrice ?? row.returnPrice)))
                    const responded = dec(row.responseAmount)
                    if (counted.get(itemOf(row))?.replaced) return responded
                    return !givenByPerson(row) && responded.abs().compare(own.abs()) > 0 ? responded : own
                }
            )
    }
}
// What stands credited of return items, in stock units: a function of an item.
function creditedStock(items) {
    const credits = rowsIn(CREDIT, "returnId", unique(items.map(row => row.returnId)))
    const ended = new Set(rowsIn(INVOICE, "invoiceId", unique(credits.map(row => row.invoiceId)), {statusId: "InvoiceCancelled"}).map(row => row.invoiceId))
    return lineUnits.creditedOf(items, credits.filter(row => !ended.has(row.invoiceId)))
}
// The share that goes with `part` of `all`, after what others took: all that is left with all of it, else none of the other sign.
function shareOf(billed, part, all, taken, money) {
    if (part.compare(all) >= 0) return billed.subtract(taken)
    const share = money(billed.multiply(part).divide(all, 12, "HALF_UP")).subtract(taken)
    return share.compare(0) === billed.compare(0) ? share : zero
}
// The adjustments of a return item, or of the item as it would be, by what is billed now: [{orderItem, price}]. A product line's
// go with the quantity returned; those under a line that is no product (tax on freight) with its amount. A return's
// items are worked out one after the other: before are {item, rows} of those before it, after the items after it, which count it
// and not the other way.
function sharesOf(item, before, after, settling) {
    const orderItem = item.orderId ? one(ORDER_ITEM, {orderId: item.orderId, orderItemSeqId: item.orderItemSeqId}) : null
    if (!orderItem || orderItem.parentItemSeqId) return []
    const facts = read(orderItem, [item, ...after], before, settling)
    const {lines, money, billed, taken} = facts
    const under = line => lines.filter(row => row.parentItemSeqId === line.orderItemSeqId && !isProduct(row))
    const product = isProduct(orderItem)
    // how much of a line is back, and of how much, this item with it
    const progress = line => {
        const all = facts.billedStock(line)
        const mine = line.orderItemSeqId === orderItem.orderItemSeqId ? dec(item.returnQuantity ?? 1) : zero
        const back = facts.back(line).add(mine)
        return {all, back: lineUnits.of(line).covers(back, all) ? all : back}
    }
    const shares = []
    const add = (row, part, all) => {
        const total = billed(row.orderItemSeqId)
        if (total.isZero() || all.isZero()) return
        shares.push({orderItem: row, price: shareOf(total, part, all, taken(row.orderItemSeqId), money)})
    }
    if (product) {
        const {all, back} = progress(orderItem)
        for (const row of under(orderItem)) add(row, back, all)
        const own = lines.filter(
            row => !row.parentItemSeqId && !isProduct(row) && billed(row.orderItemSeqId).compare(0) < 0
        )
        if (own.length) {
            const bases = lines
                .filter(row => !row.parentItemSeqId && isProduct(row))
                .map(line => {
                    const amount = sum(
                        [line, ...under(line).filter(row => !taxTypes.includes(row.itemTypeEnumId))],
                        row => billed(row.orderItemSeqId)
                    )
                    return Object.assign(progress(line), {line: line.orderItemSeqId, amount: amount.compare(0) > 0 ? amount : zero})
                })
                .filter(({all}) => !all.isZero())
            const amount = sum(bases, row => row.amount)
            const part = bases.every(({all, back}) => back.eq(all))
                ? amount
                : sum(bases, row => row.amount.multiply(row.back).divide(row.all, 12, "HALF_UP"))
            for (const row of own) add(row, part, amount)
            // no more than the item is worth: a discount over what is billed so far leaves the rest to what comes back later
            const {amount: worth} = bases.find(row => row.line === orderItem.orderItemSeqId) || {amount: zero}
            let left = money(all.isZero() ? zero : worth.multiply(dec(item.returnQuantity ?? 1)).divide(all, 12, "DOWN"))
            for (const share of shares.filter(({orderItem: row}) => own.includes(row))) {
                if (share.price.negate().compare(left) > 0) share.price = left.negate()
                left = left.add(share.price)
            }
        }
    } else {
        const total = billed(orderItem.orderItemSeqId).abs()
        const part = taken(orderItem.orderItemSeqId).add(money(dec(item.returnQuantity ?? 1).multiply(dec(item.returnPrice)))).abs()
        for (const row of under(orderItem)) add(row, part, total)
    }
    return shares.filter(({price}) => !price.isZero())
}
// The adjustments under a return item as they are for its quantity now, as rows of the return: those a person made or priced as
// they are, their quantity with the item's (ratio: how much of the quantity they were for it is now), and the others worked out. One a
// person took off the return is cancelled, and does not come again.
function currentOf(item, {ratio = whole, before = [], after = [], settling = false} = {}) {
    const under = rows(ITEM, {returnId: item.returnId, parentItemSeqId: item.returnItemSeqId})
    const kept = under.filter(row => row.statusId !== "ReturnCancelled"),
        takenOff = under.filter(row => !kept.includes(row))
    // a replacement credits nothing, so nothing comes with it
    if (item.returnResponseEnumId === "RrspReplace") return {rows: [], gone: kept}
    const byPerson = kept.filter(row => row.proratedPrice == null || givenByPerson(row) || ![0, 1].some(count => dec(row.returnQuantity ?? 1).eq(count)))
    const scaled = byPerson.map(row =>
        Object.assign(lib.map(row), {
            returnQuantity: ratio.eq(1) ? row.returnQuantity : dec(row.returnQuantity ?? 1).multiply(ratio).setScale(6, "HALF_UP")
        })
    )
    const worked = sharesOf(item, before, after, settling)
        .filter(({orderItem}) => ![...byPerson, ...takenOff].some(row => row.orderItemSeqId === orderItem.orderItemSeqId))
        .map(({orderItem, price}) => {
            const row = kept.find(own => own.orderItemSeqId === orderItem.orderItemSeqId)
            return {
                returnId: item.returnId,
                returnItemSeqId: row?.returnItemSeqId || null,
                parentItemSeqId: item.returnItemSeqId,
                statusId: row?.statusId || item.statusId,
                returnReasonEnumId: item.returnReasonEnumId,
                returnResponseEnumId: item.returnResponseEnumId,
                responseImmediate: item.responseImmediate,
                orderId: orderItem.orderId,
                orderItemSeqId: orderItem.orderItemSeqId,
                itemTypeEnumId: orderItem.itemTypeEnumId,
                description: orderItem.itemDescription,
                returnQuantity: whole,
                returnPrice: price,
                proratedPrice: price
            }
        })
    return {rows: [...scaled, ...worked], gone: kept.filter(row => ![...byPerson, ...worked].some(own => own.returnItemSeqId === row.returnItemSeqId))}
}
// Writes them, and answers them. One with nothing left is removed, or, once something was credited of it, left at a quantity of none.
function store(item, options) {
    const {rows: current, gone} = currentOf(item, options)
    for (const row of current) {
        const {returnId, returnItemSeqId, returnQuantity, returnPrice, proratedPrice} = row
        const {returnResponseEnumId} = item
        if (!returnItemSeqId) call("create#" + ITEM, row)
        else call("update#" + ITEM, {returnId, returnItemSeqId, returnQuantity, returnPrice, proratedPrice, returnResponseEnumId})
    }
    for (const {returnId, returnItemSeqId} of gone)
        if (find("mantle.order.return.ReturnItemBilling", {returnId, returnItemSeqId}).count())
            call("update#" + ITEM, {returnId, returnItemSeqId, returnQuantity: 0})
        else call("delete#" + ITEM, {returnId, returnItemSeqId})
    return current
}
// Whether a worked out adjustment has nothing to give back: nothing of its line is billed any more and nothing of it was credited, as
// where the draft that billed it was cancelled.
const unbilled = row =>
    row.proratedPrice != null && !givenByPerson(row) && dec(row.responseAmount).isZero() &&
    !rows(BILLING, {orderId: row.orderId, orderItemSeqId: row.orderItemSeqId}).some(link => link.quantity == null || !dec(link.quantity).isZero())
// Whether a person gave an amount of their own for an adjustment on any return.
const everGiven = ({orderId, orderItemSeqId}) => !!orderId && rows(ITEM, {orderId, orderItemSeqId}).some(givenByPerson)
;({currentOf, store, isProduct, givenByPerson, unbilled, everGiven})
