// An order line's two units. What is ordered and billed (OrderItem, OrderItemBilling, InvoiceItem, ReturnItemBilling) is in
// the line's unit, with the line's price; what is moved (shipment items and sources, reservations, issuances, receipts,
// return items) is in the product's stock unit. of(orderItem) goes from one to the other with the one factor
// (OrderServices.get#OrderItemStockFactor). A line in the stock unit, or in a unit nothing relates to it, answers every
// quantity as given and makes no find but the cached product.
//
// Rounding: a quantity in the line's unit keeps six decimals, so a third of a box is 0.333333. A part of a line is therefore
// counted from the line's start, never on its own: what was billed before and after the part are each rounded, half up, and
// the part is the difference, in its quantity and in its money. The parts of a line add up to the line, with no cent lost or
// gained, whatever they are.
const SCALE = 6,
    AMOUNT_SCALE = 5
const {dec} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const zero = () => toDecimal(0)
// a converted quantity without the zeros its rounding leaves at its end (6, not 6.0000)
const plain = value => (value.isZero() ? zero() : toDecimal(String(value).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "")))
const less = (a, b) => (a.compare(b) < 0 ? a : b)

// Stock units in one unit of the line, or null where there is nothing to convert.
function factorOf(orderItem) {
    if (!orderItem.productId || !orderItem.quantityUomId) return null
    const product = ec.entity.find("mantle.product.Product").condition("productId", orderItem.productId)
        .useCache(true).disableAuthz().one()
    if (!product?.amountUomId || product.amountUomId === orderItem.quantityUomId) return null
    const found = ec.service.sync().name("mantle.order.OrderServices.get#OrderItemStockFactor")
        .parameters({orderItem}).disableAuthz().call()
    return found?.converted ? dec(found.stockFactor) : null
}
// How a part of a line, from one billed quantity to another, reads on an invoice: {share, quantity, amount}. share is the
// part's own quantity, for its billing link. quantity at amount is the invoice line: the share at the line's price, or, where
// a share of six decimals does not come to the part's money, the nearest quantity that does (0.334 of a box at 10.00 for
// 3.34), or for a price no such quantity meets, the price that does.
function part(from, to, price, currencyUomId) {
    const money = value => ec.l10n.roundCurrency(value, currencyUomId || null)
    const share = to.subtract(from),
        amount = dec(price)
    const due = money(to.multiply(amount)).subtract(money(from.multiply(amount)))
    const meets = (quantity, at) => money(quantity.multiply(at)).eq(due)
    if (share.isZero() || meets(share, amount)) return {share, quantity: share, amount: price}
    const quantity = due.divide(amount, SCALE, "HALF_UP")
    if (meets(quantity, amount)) return {share, quantity, amount: price}
    const at = due.divide(share, AMOUNT_SCALE, "HALF_UP")
    return meets(share, at) ? {share, quantity: share, amount: at} : {share, quantity: toDecimal(1), amount: due}
}

// The units of an order line, or of a line as the changed fields would make it.
function of(line, changed = null) {
    const {productId, quantityUomId, selectedAmount, quantity: given} = line || {}
    const orderItem = Object.assign({productId, quantityUomId, selectedAmount, quantity: given}, changed)
    const factor = factorOf(orderItem),
        converted = factor != null
    const selected = dec(orderItem.selectedAmount)
    // what the line bills in all, and the stock it moves
    const quantity = dec(orderItem.quantity ?? 1).multiply(selected.isZero() ? 1 : selected)
    const stockQuantity = converted ? plain(quantity.multiply(factor).setScale(SCALE, "HALF_UP")) : quantity
    // the decimals a quantity of each unit is known to after a trip through the other
    const size = converted ? Math.log10(factor.toNumber()) : 0
    const lineDigits = Math.max(0, SCALE - Math.max(0, Math.ceil(-size))),
        stockDigits = Math.max(0, SCALE - Math.max(0, Math.ceil(size)))
    const step = converted ? toDecimal(1).divide(toDecimal(10 ** stockDigits), SCALE, "HALF_UP") : zero()
    const near = (a, b) => a.subtract(b).abs().compare(step) <= 0
    const covers = (a, b) => dec(a).add(step).compare(dec(b)) >= 0
    // stock in the line's unit: all of the line's stock is all of the line
    function inLine(moved) {
        const value = dec(moved)
        if (!converted) return value
        return near(value, stockQuantity) ? quantity : plain(value.divide(factor, lineDigits, "HALF_UP"))
    }
    // a quantity of the line in stock units
    function stock(value) {
        const given = dec(value)
        if (!converted) return given
        return given.eq(quantity) ? stockQuantity : plain(given.multiply(factor).setScale(stockDigits, "HALF_UP"))
    }
    // A part of the line of `moved` stock units, after `billed` (line's unit) of it.
    function after(billed, moved) {
        return converted ? inLine(stock(billed).add(dec(moved))) : dec(billed).add(dec(moved))
    }
    const bill = (from, to, price, currencyUomId) => {
        if (converted) return part(from, to, price, currencyUomId)
        const share = to.subtract(from)
        return {share, quantity: share, amount: price}
    }
    // What to bill of `source` stock units of the line, with `moved` stock units of it moved in all (the source's among them)
    // and `billed` (line's unit) billed so far: `stock` is what of the source is not billed yet, take(stock) bills some of it,
    // `share` is what was taken, in the line's unit, and whole() is a charge of the same quantity for all that was taken.
    function due(moved, billed, source) {
        const start = dec(billed),
            open = dec(moved).subtract(stock(start))
        const left = converted && near(open, dec(source)) ? dec(source) : less(open, dec(source))
        let taken = zero(),
            position = start
        return {
            stock: converted && left.compare(step) <= 0 ? zero() : left,
            take(quantityTaken, price, currencyUomId) {
                const from = position
                taken = taken.add(dec(quantityTaken))
                position = after(start, taken)
                return bill(from, position, price, currencyUomId)
            },
            share: () => position.subtract(start),
            whole: (price, currencyUomId) => bill(start, position, price, currencyUomId)
        }
    }
    return {
        converted,
        factor: factor ?? toDecimal(1),
        quantity,
        stockQuantity,
        line: inLine,
        stock,
        // a price or cost of one of the line's unit, for one of the stock unit
        unitPrice: price => (converted && price != null ? dec(price).divide(factor, SCALE, "HALF_UP") : price),
        after,
        bill,
        due,
        // whether one quantity of the line is more than another, by more than rounding explains
        exceeds: (a, b) => (converted ? !covers(stock(b), stock(a)) : dec(a).compare(dec(b)) > 0),
        // whether one stock quantity is as much as another, or as all of the line
        covers,
        isAll: value => covers(value, stockQuantity)
    }
}
// The units of the order lines that return items return, read together: a function of a return item. One with no order line
// answers every quantity as given.
function ofReturnItems(items) {
    const orderIds = [...new Set(Array.from(items, item => item.orderId).filter(Boolean))]
    const lines = new Map(),
        known = new Map()
    if (orderIds.length)
        for (const row of ec.entity.find("mantle.order.OrderItem").condition("orderId", "in", orderIds)
            .condition("quantityUomId", "is-not-null", null).disableAuthz().list())
            lines.set(row.orderId + ":" + row.orderItemSeqId, row)
    return item => {
        // an adjustment (tax, discount) is a charge, not a quantity
        const key = item.parentItemSeqId ? null : item.orderId + ":" + item.orderItemSeqId
        if (!known.has(key)) known.set(key, of(lines.get(key)))
        return known.get(key)
    }
}
// What return items were credited, in stock units as the items are, by the billing links given, which are in the unit of
// the order line: a function of a return item.
function creditedOf(items, billings) {
    if (!billings.length) return zero
    const unitsOf = ofReturnItems(items),
        shares = new Map()
    for (const row of billings) {
        const key = row.returnId + ":" + row.returnItemSeqId
        shares.set(key, (shares.get(key) || zero()).add(dec(row.quantity)))
    }
    return item => unitsOf(item).stock(shares.get(item.returnId + ":" + item.returnItemSeqId))
}
// Whether an invoice line's quantity bills the same as the billing links' (see part): they differ by less than the
// currency's smallest amount at the line's price.
function billsSame(quantity, share, price, currencyUomId) {
    const apart = dec(quantity).subtract(dec(share)).abs()
    if (apart.isZero()) return true
        // the stock it takes, as reservations and shipments count it
        needs: converted ? stockQuantity : dec(orderItem.quantity),
    const digits = ec.l10n.roundCurrency(zero(), currencyUomId || null).scale()
    return apart.multiply(dec(price)).abs().compare(toDecimal(1).divide(toDecimal(10 ** digits), digits, "HALF_UP")) < 0
}

;({of, ofReturnItems, creditedOf, billsSame})
