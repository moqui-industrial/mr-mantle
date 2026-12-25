// An order line's two units. What is ordered and billed (OrderItem, OrderItemBilling, InvoiceItem, ReturnItemBilling) is in
// the line's unit, with the line's price; what is moved (shipment items and sources, reservations, issuances, receipts,
// return items) is in the product's stock unit. of(orderItem) goes from one to the other with the one factor
// (OrderServices.get#OrderItemStockFactor). A line in the stock unit, or in a unit nothing relates to it, answers every
// quantity as given and makes no find but the cached product.
//
// Rounding: a quantity in the line's unit keeps six decimals, so a third of a box is 0.333333. A part of a line is therefore
// counted from the line's start, never on its own: its quantity is what is billed with it less what stands billed before it,
// and its money is what all of that comes to, rounded half up, less what the parts before it came to, which each billing link
// keeps (partAmount). The parts of a line add up to the line, with no cent lost or gained, in whatever order they are billed,
// cancelled and billed again. Two parts billed at the same moment would each count without the other, so whatever bills a
// line locks it first (lock).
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
        .parameters({productId: orderItem.productId, quantityUomId: orderItem.quantityUomId}).disableAuthz().call()
    return found?.converted ? dec(found.stockFactor) : null
}
// the currency's smallest amount, at the digits its money is rounded to (an amount that is zero or whole has fewer)
function smallest(currencyUomId) {
    const digits = ec.l10n.roundCurrency(toDecimal("0.123456789"), currencyUomId || null).scale()
    return toDecimal(1).divide(toDecimal(10 ** digits), digits, "HALF_UP")
}
// What stands billed or credited of a line by its billing links (OrderItemBilling, ReturnItemBilling): {value, money}, what
// their quantities come to at their prices, not rounded, and what they came to when they were billed. The invoice lines are
// not read: what a person took off an invoice, or put on it, is not billed or taken back by the next one.
function standingOf(links, currencyUomId) {
    let value = zero(),
        money = zero()
    for (const row of links.filter(link => !dec(link.quantity).isZero())) {
        const own = dec(row.quantity).multiply(dec(row.amount))
        value = value.add(own)
        money = money.add(row.partAmount != null ? dec(row.partAmount) : ec.l10n.roundCurrency(own, currencyUomId || null))
    }
    return {value, money}
}
// How a part of a line (share: its quantity, for its billing link), after what stands, reads on an invoice: {quantity,
// amount}, the share at the line's price, or, where a share of six decimals does not come to the part's money, the nearest
// quantity that does (0.334 of a box at 10.00 for 3.34), or for a price no such quantity meets, the price that does. Of a line that is
// not converted the quantity stays, and the price comes to the money.
function part(stands, share, price, currencyUomId, keepsQuantity) {
    const money = value => ec.l10n.roundCurrency(value, currencyUomId || null)
    const amount = dec(price)
    const due = money(stands.value.add(share.multiply(amount))).subtract(stands.money)
    const meets = (quantity, at) => money(quantity.multiply(at)).eq(due)
    if (share.isZero() || amount.isZero() || meets(share, amount)) return {quantity: share, amount: price}
    const quantity = due.divide(amount, SCALE, "HALF_UP")
    if (!keepsQuantity && meets(quantity, amount)) return {quantity, amount: price}
    const at = due.divide(share, AMOUNT_SCALE, "HALF_UP")
    return meets(share, at) ? {quantity: share, amount: at} : {quantity: toDecimal(1), amount: due}
}

// The units of an order line, or of a line as the changed fields would make it.
function of(line, changed = null) {
    const {productId, quantityUomId, selectedAmount, quantity: given} = line || {}
    const orderItem = Object.assign({productId, quantityUomId, selectedAmount, quantity: given}, changed)
    const factor = factorOf(orderItem),
        converted = factor != null
    const selected = dec(orderItem.selectedAmount)
    // what the line bills in all
    const quantity = dec(orderItem.quantity ?? 1).multiply(selected.isZero() ? 1 : selected)
    // the decimals a quantity of each unit is known to after a trip through the other
    const size = converted ? Math.log10(factor.toNumber()) : 0
    const lineDigits = Math.max(0, SCALE - Math.max(0, Math.ceil(-size))),
        stockDigits = Math.max(0, SCALE - Math.max(0, Math.ceil(size)))
    const step = converted ? toDecimal(1).divide(toDecimal(10 ** stockDigits), SCALE, "HALF_UP") : zero()
    // The stock the line moves, with no more decimals than say its quantity: 2.833333 boxes of twelve, what is left of three with
    // 34 pieces shipped, are 34 pieces and not 33.999996, where a kilogram of 2.2046226 pounds is 2.204623 and not 2.20462.
    const inStock = digits => plain(quantity.multiply(factor).setScale(digits, "HALF_UP"))
    const isQuantity = value => value.divide(factor, SCALE, "HALF_UP").compare(quantity.setScale(SCALE, "HALF_UP")) === 0
    const stockQuantity = !converted ? quantity : isQuantity(inStock(stockDigits)) ? inStock(stockDigits) : inStock(SCALE)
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
    // What stands of the line by its billing links (standingOf); of a line that is not converted its quantity alone, unless its money
    // is counted too, for a price finer than the currency (counted).
    function standing(links, currencyUomId, counted = converted) {
        const list = Array.from(links || [])
        return Object.assign(
            {quantity: list.reduce((sum, row) => sum.add(dec(row.quantity)), zero())},
            counted ? standingOf(list, currencyUomId) : null
        )
    }
    // The part of the line that takes it from what stands to `to`: {share, quantity, amount} as part() reads, what that comes
    // to for the billing link (partAmount; of a line that is not converted only where its quantity at the price comes to another
    // amount), and in stands what stands with it. A line that is not converted is counted by its money where stands has that.
    function bill(stands, to, price, currencyUomId) {
        const share = to.subtract(stands.quantity)
        if (!converted && stands.money == null) return {share, quantity: share, amount: price, stands: {quantity: to}}
        const money = value => ec.l10n.roundCurrency(value, currencyUomId || null)
        const {quantity: billed, amount} = part(stands, share, price, currencyUomId, !converted)
        const partAmount = money(dec(billed).multiply(dec(amount)))
        return {
            share,
            quantity: billed,
            amount,
            ...(converted || !partAmount.eq(money(share.multiply(dec(price)))) ? {partAmount} : {}),
            stands: {
                quantity: to,
                value: stands.value.add(share.multiply(dec(price))),
                money: stands.money.add(partAmount)
            }
        }
    }
    // What to bill of `source` stock units of the line, with `moved` stock units of it moved in all (the source's among them)
    // and what stands billed so far: `stock` is what of the source is not billed yet, take(stock) bills some of it, `share` is
    // what was taken, in the line's unit, and whole() is a charge of the same quantity for all that was taken, after what
    // stands of the charge.
    function due(moved, stands, source) {
        const start = stands.quantity,
            open = dec(moved).subtract(stock(start))
        const left = converted && near(open, dec(source)) ? dec(source) : less(open, dec(source))
        let taken = zero(),
            now = stands
        const share = () => now.quantity.subtract(start)
        return {
            // none for a line already billed for more than has moved of it
            stock: left.compare(step) <= 0 ? zero() : left,
            take(quantityTaken, price, currencyUomId) {
                taken = taken.add(dec(quantityTaken))
                const billed = bill(now, after(start, taken), price, currencyUomId)
                now = billed.stands
                return billed
            },
            share,
            whole: (charged, price, currencyUomId) => bill(charged, charged.quantity.add(share()), price, currencyUomId)
        }
    }
    const perOrdered = selected.isZero() ? toDecimal(1) : selected
    const ordered = moved =>
        converted && !selected.isZero() ? plain(inLine(moved).divide(selected, SCALE, "HALF_UP")) : inLine(moved)
    // The ordered quantity left once so much of it is cancelled: 1.666667 boxes of three less 0.333333 are 1.333333, which says the
    // four pieces left, where 1.333334 would leave a millionth of one to ship.
    function left(cancelled) {
        const all = dec(orderItem.quantity ?? 1),
            rest = all.subtract(dec(cancelled))
        if (!converted || rest.isZero()) return rest
        const stockLeft = stockQuantity.subtract(stock(dec(cancelled).multiply(perOrdered)))
        const says = value => of(line, Object.assign({}, changed, {quantity: value})).stockQuantity.eq(stockLeft)
        return !says(rest) && says(ordered(stockLeft)) ? ordered(stockLeft) : rest
    }
    return {
        converted,
        factor: factor ?? toDecimal(1),
        quantity,
        stockQuantity,
        // the stock it takes, as reservations and shipments count it
        needs: converted ? stockQuantity : dec(orderItem.quantity),
        line: inLine,
        stock,
        // the ordered quantity (OrderItem.quantity, for each of which the selected amount is taken) that needs so much stock
        ordered,
        // the stock a shipment takes for so much of the ordered quantity
        shipped: value => stock(dec(value).multiply(perOrdered)),
        left,
        // a price or cost of one of the line's unit, for one of the stock unit
        unitPrice: price => (converted && price != null ? dec(price).divide(factor, SCALE, "HALF_UP") : price),
        after,
        standing,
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
// What is left to bill of an order line after what stands of it by its billing links: null for nothing, else {share, quantity,
// amount} as bill() answers, and price, the billing link's amount. A line is counted by quantity. A discount, charge or tax
// under a line, whose parts are billed as shares of its total in a quantity of 1, is counted in money.
function leftOf(orderItem, links, currencyUomId) {
    const units = of(orderItem),
        stands = units.standing(links, currencyUomId),
        price = orderItem.unitAmount
    const open = units.quantity.subtract(stands.quantity)
    const under = orderItem.parentItemSeqId &&
        !ec.entity.find("moqui.basic.EnumGroupMember").condition("enumGroupEnumId", "EngItemsProduct")
            .condition("enumId", orderItem.itemTypeEnumId).useCache(true).disableAuthz().one()
    if (!under || stands.quantity.isZero())
        return units.exceeds(units.quantity, stands.quantity)
            ? Object.assign(units.bill(stands, units.quantity, price, currencyUomId), {price})
            : null
    const money = value => ec.l10n.roundCurrency(value, currencyUomId || null)
    const left = money(units.quantity.multiply(dec(price))).subtract(standingOf(Array.from(links), currencyUomId).money)
    if (left.isZero()) return null
    if (open.compare(0) > 0 && money(open.multiply(dec(price))).eq(left)) return {share: open, quantity: open, amount: price, price}
    const one = toDecimal(1)
    return {share: one, quantity: one, amount: left, price: left}
}
// The unitAmount of a discount, charge or tax under a line, for a total and not for each of the line, once the line is cut to a
// quantity of `left`: its share, rounded as an invoice rounds it, or, with exactly that much of the line billed, what was billed of
// it, unless its amount was changed since.
function cutAmount(under, line, left, currencyUomId) {
    const linksOf = ({orderId, orderItemSeqId}) =>
        Array.from(ec.entity.find("mantle.order.OrderItemBilling").condition({orderId, orderItemSeqId}).disableAuthz().list())
            .filter(row => !dec(row.quantity).isZero())
    const count = of(under).quantity,
        price = dec(under.unitAmount),
        rest = of(line, {quantity: left}),
        billed = rest.standing(linksOf(line), currencyUomId).quantity,
        links = linksOf(under)
    if (rest.quantity.isZero()) return zero()
    const all = links.length > 0 && !rest.exceeds(billed, rest.quantity) && !rest.exceeds(rest.quantity, billed)
    const share = ec.l10n.roundCurrency(
        count.multiply(price).multiply(rest.quantity).divide(of(line).quantity, 12, "HALF_UP"),
        currencyUomId || null
    )
    const money = all ? standingOf(links, currencyUomId).money : share
    const total = money.subtract(share).abs().compare(smallest(currencyUomId).multiply(links.length || 1)) <= 0 ? money : share
    return count.eq(1) ? total : total.divide(count, AMOUNT_SCALE, "HALF_UP")
}
// What handle#OrderMajorChange works out anew when a line of an order part changes: its promotions, and its tax. Those of a line whose
// quantity was cut are for what is left of it already, so they are not cut with it (cancel#OrderItem, reject#OrderItem).
const reworkedKey = ({orderId, orderPartSeqId}) => "OrderPartReworked" + orderId + ":" + orderPartSeqId
const reworked = {
    watch: part => void (ec.context.sharedMap[reworkedKey(part)] = {}),
    mark: (part, what) =>
        void (ec.context.sharedMap[reworkedKey(part)] = {...ec.context.sharedMap[reworkedKey(part)], [what]: true}),
    has(under) {
        const done = ec.context.sharedMap[reworkedKey(under)] || {}
        return ["ItemSalesTax", "ItemVatTax"].includes(under.itemTypeEnumId) ? !!done.tax : under.isPromo === "Y" && !!done.promotions
    }
}
// Whether an invoice line's quantity bills the same as the billing links' (see part): they differ by less than the
// currency's smallest amount at the line's price.
function billsSame(quantity, share, price, currencyUomId) {
    const apart = dec(quantity).subtract(dec(share)).abs()
    return apart.isZero() || apart.multiply(dec(price)).abs().compare(smallest(currencyUomId)) < 0
}
// What a part of an invoice line that is there already comes to, for the billing link of a converted line: `share` of the
// line's quantity after `before` of it. The parts of the whole line come to its money.
function amountOf(invoiceItem, before, share, currencyUomId) {
    const quantity = dec(invoiceItem.quantity ?? 1),
        price = dec(invoiceItem.amount)
    const upTo = value => {
        const all = !value.isZero() && billsSame(quantity, value, price, currencyUomId)
        return ec.l10n.roundCurrency((all ? quantity : value).multiply(price), currencyUomId || null)
    }
    return upTo(dec(before).add(dec(share))).subtract(upTo(dec(before)))
}
// Locks the order lines that rows (order lines, shipment sources, allocations) name, always in the same order. Whatever bills
// an order line calls it, once for all the lines it bills, before it reads or locks what stands of them and of their shipment
// sources: of two invoices one waits for the other, and never each for the other (OrderLocks.js: what is locked before the lines,
// and what after).
// It answers the lines as they stand once locked: one read before may have been cut or cancelled while this waited.
// The lock lets another transaction add an issuance or a receipt of the line meanwhile. Two that each issued stock of it and
// then bill it would wait for each other with a for-update lock; `alone` takes that one, for a caller that reads the
// receipts and issues nothing.
function lock(rows, {alone = false} = {}) {
    const named = new Map()
    for (const {orderId, orderItemSeqId} of Array.from(rows).filter(row => row.orderId && row.orderItemSeqId))
        named.set(orderId, (named.get(orderId) || new Set()).add(orderItemSeqId))
    const locked = []
    for (const orderId of [...named.keys()].sort()) {
        const lines = ec.entity.find("mantle.order.OrderItem").condition("orderId", orderId)
            .condition("orderItemSeqId", "in", [...named.get(orderId)]).orderBy("orderItemSeqId").disableAuthz()
        locked.push(...(alone ? lines.forUpdate(true) : lines.forNoKeyUpdate(true)).list())
    }
    return locked
}

;({of, ofReturnItems, creditedOf, leftOf, cutAmount, reworked, billsSame, amountOf, smallest, lock})
