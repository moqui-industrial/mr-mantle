// The saved lists of orders as conditions of mantle.order.OrderFindView, so the database selects, sorts and counts them: open, held,
// awaiting approval, to ship, late. It checks no access: each app gives its own scope as conditions of the view, whose names are those
// of OrderHeaderAndPart, and shows only what it may.
//
// - A line is compared in its own unit, what was issued and shipped of it is in the product's stock unit. A line in the stock unit is
//   compared in the database; one in another unit by LineUnits.js, the newest CONVERTED_CAP of them, and a list says when there are
//   more (more).
// - Late is the order record's own rule (OrderDelays.js lateOf), so the list and the alert agree: the day of the part's ship-by date, or
//   of the line's required-by date, is over for the reader, and something of the line has not shipped.
const VIEW = "mantle.order.OrderFindView"
const CONVERTED_CAP = 1000
const delays = ec.resource.script("component://mr-mantle/service/mantle/order/OrderDelays.js")
const lineUnits = ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js")
const {ms} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const cf = ec.entity.conditionFactory
const {dec} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")

const is = (field, operator, value = null) => cf.makeCondition(field, operator, value)
const both = (...parts) => cf.makeCondition(parts, "and")
const either = (...parts) => cf.makeCondition(parts, "or")
const orNull = (field, operator, value) => cf.makeCondition(field, operator, value, true)
const none = () => is("orderId", "equals", "_NONE_")
const within = (field, values) => (values.length ? is(field, "in", values) : none())
const find = () => ec.entity.find(VIEW).disableAuthz()

const openStatuses = ["OrderPlaced", "OrderProcessing", "OrderApproved", "OrderSent", "OrderHold"]
const shipStatuses = ["OrderApproved", "OrderProcessing"]

// ===== lines =====
const sameUnit = () =>
    either(
        is("quantityUomId", "is-null"),
        is("productAmountUomId", "is-null"),
        cf.makeConditionToField("quantityUomId", "equals", "productAmountUomId")
    )
const otherUnit = () => cf.makeConditionToField("quantityUomId", "not-equals", "productAmountUomId")
// a line of goods of a part that is not over
const goods = () =>
    both(
        is("productTypeEnumId", "in", delays.shippingTypes),
        is("itemTypeEnumId", "in", delays.goodsItemTypes()),
        orNull("partStatusId", "not-in", delays.finishedStatuses)
    )
// The lines that pass a comparison of a line's quantity with what moved of it: same is the condition of a line in its product's unit,
// moved the field of the stock and compare(units, line) the comparison of one in another unit, looked at within the conditions around.
function comparedLines({same, moved, compare}, around) {
    let query = find().condition(otherUnit()).condition(is(moved, "greater", 0))
    for (const condition of around) query = query.condition(condition)
    const found = Array.from(
        query
            .selectField("orderId,orderItemSeqId,productId,quantity,quantityUomId,selectedAmount,shippedQuantity,billedQuantity,entryDate")
            .distinct(true)
            .orderBy("-entryDate,-orderId")
            .limit(CONVERTED_CAP + 1)
            .list()
    )
    const passing = found
        .slice(0, CONVERTED_CAP)
        .filter(line => compare(lineUnits.of(line), line))
        .map(({orderId, orderItemSeqId}) => cf.makeCondition({orderId, orderItemSeqId}))
    return {condition: either(both(sameUnit(), same), ...passing), more: found.length > CONVERTED_CAP}
}
// something of the line has not shipped
function leftToShip(around) {
    const lines = [goods(), is("quantity", "greater", 0)]
    const left = comparedLines(
        {
            same: cf.makeConditionToField("quantity", "greater", "shippedQuantity"),
            moved: "shippedQuantity",
            compare: (units, line) => dec(line.quantity).compare(units.line(line.shippedQuantity)) > 0
        },
        around.concat(lines)
    )
    return {condition: both(...lines, either(is("shippedQuantity", "equals", 0), left.condition)), more: left.more}
}
// more of the line has shipped than is billed
function shippedNotBilled(around) {
    const left = comparedLines(
        {
            same: cf.makeConditionToField("shippedQuantity", "greater", "billedQuantity"),
            moved: "shippedQuantity",
            compare: (units, line) => units.exceeds(units.line(line.shippedQuantity), line.billedQuantity)
        },
        around
    )
    return {
        condition: both(is("shippedQuantity", "greater", 0), either(is("billedQuantity", "is-null"), left.condition)),
        more: left.more
    }
}

// ===== lists =====
// the start of the reader's day: what was due before it is late
const today = () => ec.user.getPeriodRange("day", "0", null)[0]
const overdue = () => either(is("shipBeforeDate", "less", today()), is("requiredByDate", "less", today()))
const withLines = (conditions, lines) => around => {
    const own = conditions()
    const found = lines(around.concat(own))
    return {condition: both(...own, found.condition), more: found.more}
}
const statusOf = (...statusIds) => () => ({condition: is("statusId", "in", statusIds), more: false})
const toShip = () => [is("statusId", "in", shipStatuses)]
const lists = {
    open: statusOf(...openStatuses),
    held: statusOf("OrderHold"),
    awaiting: statusOf("OrderPlaced"),
    toShip: withLines(toShip, leftToShip),
    partShipped: withLines(() => toShip().concat(is("orderShippedQuantity", "greater", 0)), leftToShip),
    late: withLines(
        () => [is("placedDate", "is-not-null"), is("statusId", "not-in", delays.finishedStatuses), overdue()],
        leftToShip
    ),
    toInvoice: withLines(() => [is("statusId", "in", shipStatuses.concat("OrderSent", "OrderCompleted"))], shippedNotBilled),
    all: () => ({condition: null, more: false})
}
// The orders of a list within the conditions given: {more, query(fields, orderBy), count()}, one row an order, of the order's own
// fields. more: lines in another unit were left out of the comparison. custom is the find and the order by the orders' custom fields
// (CustomFieldFind.js of), which come before orderBy.
function search(list, conditions = [], custom = null) {
    if (!Object.hasOwn(lists, list)) throw new Error("LIST_INVALID: Unknown order list " + list)
    const {condition, more} = lists[list](conditions)
    const start = () => {
        let query = find()
        for (const part of conditions.concat(condition || [])) query = query.condition(part)
        return custom ? custom.narrow(query) : query
    }
    return {
        more,
        query(fields, orderBy) {
            const query = start().selectField(fields).distinct(true)
            return custom ? custom.distinct(query).orderBy(custom.orderBy.concat(orderBy).join(",")) : query.orderBy(orderBy)
        },
        count: () => Number(start().selectField("orderId").distinct(true).count())
    }
}
// Which of the orders the conditions leave.
const among = (orderIds, conditions) =>
    orderIds.length
        ? Array.from(
              search("all", conditions.concat(within("orderId", orderIds)))
                  .query("orderId", "orderId")
                  .list()
          ).map(row => row.orderId)
        : []
// How many orders each list has within the conditions given, by its name.
const counts = (names, conditions = [], custom = null) =>
    Object.fromEntries(names.map(name => [name, search(name, conditions, custom).count()]))
// When the late ones among a page of orders were due, {orderId: milliseconds}: the first day over of what has not shipped.
function dueOf(orderIds) {
    const due = {}
    if (!orderIds.length) return due
    const from = ms(today())
    const rows = search("late", [is("orderId", "in", orderIds)]).query(
        "orderId,orderItemSeqId,shipBeforeDate,requiredByDate",
        "orderId"
    )
    for (const row of rows.list())
        for (const date of [row.shipBeforeDate, row.requiredByDate].filter(value => value && ms(value) < from))
            due[row.orderId] = Math.min(due[row.orderId] ?? Infinity, ms(date))
    return due
}
// Those among a page of orders of which some has shipped and some is left to ship.
function partShipped(orderIds) {
    if (!orderIds.length) return new Set()
    const rows = search("partShipped", [is("orderId", "in", orderIds)])
        .query("orderId", "orderId")
        .list()
    return new Set(Array.from(rows).map(row => row.orderId))
}
// The condition that no part of the order is outside a scope, for an app that opens an order only whole. The parameter is the condition of
// a part that is outside, on the view's each... fields.
const noneOutside = outside => both(outside, is("outsideParts", "equals", 0))
// each part is sold by the order's own organization
const oneSeller = () =>
    noneOutside(
        either(
            is("eachVendorPartyId", "is-null"),
            cf.makeConditionToField("eachVendorPartyId", "not-equals", "eachOrganizationPartyId")
        )
    )
// The order's first part, whose vendor, customer and reference are the view's first... fields.
const firstPart = () => cf.makeConditionToField("firstSeqId", "equals", "lowestSeqId")

;({VIEW, openStatuses, lists: Object.keys(lists), search, among, counts, dueOf, partShipped, noneOutside, oneSeller, firstPart})
