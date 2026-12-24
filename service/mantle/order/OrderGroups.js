// One lead and one payment balance across the sellers. Trusted readers first check
// their own order. Only info() projects facts of the lead to another seller.
const {find, one, rows, denied, call, map} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const ORDER = "mantle.order.OrderHeader",
    PART = "mantle.order.OrderPart",
    PAYMENT = "mantle.account.payment.Payment"
const zero = toDecimal(0)
const sum = (list, value) => list.reduce((total, row) => total.add(value(row) ?? 0), zero)
const positive = value => (value.compare(0) > 0 ? value : zero)
const min = (a, b) => (a.compare(b) < 0 ? a : b)
const open = order => !["OrderRejected", "OrderCancelled"].includes(order.statusId)
// an order that will take no more of the shared payment: rejected, cancelled or completed
const done = order => !open(order) || order.statusId === "OrderCompleted"
const live = p => !["PmntVoid", "PmntCancelled", "PmntDeclined", "PmntRefunded"].includes(p.statusId)
const unavailable = () => denied("ORDER_UNAVAILABLE", "Choose an available seller order")
const header = orderId => orderId && one(ORDER, {orderId})
const group = lead => [lead, ...Array.from(find(ORDER, {leadOrderId: lead.orderId}).orderBy("orderId").list())]
const leadOf = order => (order.leadOrderId ? header(order.leadOrderId) : order)
const shared = p => p.isGroupPayment === "Y"
function sameGroup(payment, orderId) {
    const order = header(orderId)
    return !!(order && shared(payment) && !payment.orderPartSeqId && (order.leadOrderId || order.orderId) === payment.orderId)
}
function checkPayment(payment) {
    if (!shared(payment)) return
    const lead = header(payment.orderId)
    if (
        toDecimal(payment.amount ?? 0).compare(0) <= 0 ||
        !lead ||
        lead.leadOrderId ||
        payment.orderPartSeqId ||
        payment.toPartyId !== lead.organizationPartyId ||
        payment.amountUomId !== lead.currencyUomId ||
        !payment.fromPartyId ||
        group(lead).length < 2
    )
        unavailable()
    const parts = rows(PART, {orderId: lead.orderId})
    if (
        !parts.length ||
        parts.some(part => part.customerPartyId !== payment.fromPartyId || part.vendorPartyId !== payment.toPartyId)
    )
        unavailable()
}
function needsPayment(paymentId) {
    const p = one(PAYMENT, {paymentId})
    return !!(p && shared(p) && group(header(p.orderId)).some(order => !done(order)))
}
// Largest remainders in currency units. Compare exact numerators to avoid a
// rounded ratio deciding the last cent. Input order is the stable tie-break.
function prorate(amount, weights, currency) {
    const total = sum(weights, v => v)
    if (total.compare(0) <= 0 || weights.some(v => v.compare(0) < 0))
        denied("ALLOCATION_BASIS_REQUIRED", "Choose positive eligible line values")
    const rounded = ec.l10n.roundCurrency(amount, currency)
    if (!rounded.eq(amount)) denied("CURRENCY_PRECISION", "Use the currency precision for the adjustment")
    const digits = ec.l10n.roundCurrency(toDecimal("0.123456789"), currency).scale()
    const unit = toDecimal(1).divide("1" + "0".repeat(digits), digits)
    const shares = weights.map((weight, index) => {
        const product = rounded.abs().multiply(weight)
        const value = product.divide(total, digits, "DOWN")
        return {index, value, remainder: product.subtract(value.multiply(total))}
    })
    const units = rounded
        .abs()
        .subtract(sum(shares, row => row.value))
        .divide(unit, 0)
        .toNumber()
    const ranked = shares.slice().sort((a, b) => b.remainder.compare(a.remainder) || a.index - b.index)
    for (let i = 0; i < units; i++) ranked[i].value = ranked[i].value.add(unit)
    return shares.map(row => (rounded.compare(0) < 0 ? row.value.negate() : row.value))
}
function sellerBalances(orders, all) {
    return orders.map(order => {
        if (!open(order)) return zero
        const explicit = all.filter(
            row => row.orderId === order.orderId && !shared(row) && live(row) && !row.refundForPaymentId
        )
        return positive(toDecimal(order.grandTotal ?? 0).subtract(sum(explicit, row => row.amount)))
    })
}
// 'applicableAmount' is the shared balance still spendable on this order, never a
// second authorization. 'orderAmount' allocates the unassigned balance for reports.
function payments(orderId, orderPartSeqId = null, {lock = false} = {}) {
    return acrossBooks(() => calculate(orderId, orderPartSeqId, lock))
}
// Under an inherited artifact grant, siblings' private applications are invisible.
// Only the trusted group calculation and release on final cancellation span all books.
function acrossBooks(action) {
    const disabled = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!disabled) ec.artifactExecution.enableAuthz()
    }
}
function calculate(orderId, orderPartSeqId, lock) {
    const order = header(orderId)
    if (!order) return []
    const lead = leadOf(order)
    const orders = group(lead)
    const ids = orders.map(r => r.orderId)
    const query = find(PAYMENT).condition("orderId", "in", ids).orderBy("paymentId").useCache(false)
    const all = Array.from((lock ? query.forUpdate(true) : query).list())
    const direct = all
        .filter(
            p =>
                !shared(p) &&
                p.orderId === orderId &&
                (!orderPartSeqId || !p.orderPartSeqId || p.orderPartSeqId === orderPartSeqId)
        )
        .map(p =>
            Object.assign(map(p), {
                orderAmount: toDecimal(p.amount ?? 0),
                applicableAmount: toDecimal(p.unappliedTotal ?? p.amount ?? 0)
            })
        )
    const joint = all.filter(p => shared(p) && p.orderId === lead.orderId)
    if (!joint.length) return direct
    const index = ids.indexOf(orderId)
    const {balances, allocations} = allocate(lead, orders, all, joint)
    for (const {p, available, assigned, share} of allocations)
        direct.push(
            Object.assign(map(p), {
                orderAmount: assigned[index].add(share[index]),
                applicableAmount: live(p) ? min(available, balances[index]) : zero,
                sharedRemaining: available
            })
        )
    return direct
}
// What the live payments of an order's other parts have left over for an invoice of this part, as a payment stays with its part when
// lines leave it: all of them less what their part has still to bill and what is unpaid of its invoices. Each as payments answers it,
// applicableAmount its share of that, the money already taken first. Only payments of the same payer and seller.
function spare(orderId, orderPartSeqId, {fromPartyId, toPartyId}, {lock = false} = {}) {
    return acrossBooks(() => {
        const parts = rows(PART, {orderId}).filter(part => part.orderPartSeqId !== orderPartSeqId)
        if (!parts.length) return []
        const all = calculate(orderId, null, lock).filter(p => !shared(p) && live(p) && !p.refundForPaymentId)
        const taken = p => ["PmntDelivered", "PmntConfirmed"].includes(p.statusId)
        return parts.flatMap(part => {
            const own = all
                .filter(p => p.orderPartSeqId === part.orderPartSeqId)
                .sort((a, b) => Number(taken(b)) - Number(taken(a)))
            if (!own.length) return []
            const {currencyUomId} = header(orderId)
            let left = positive(
                ec.l10n.roundCurrency(sum(own, p => p.applicableAmount).subtract(neededBy(part, currencyUomId)), currencyUomId)
            )
            return own
                .filter(p => p.fromPartyId === fromPartyId && p.toPartyId === toPartyId)
                .map(p => {
                    const applicableAmount = min(left, p.applicableAmount)
                    left = left.subtract(applicableAmount)
                    return Object.assign(p, {applicableAmount})
                })
                .filter(p => p.applicableAmount.compare(0) > 0)
        })
    })
}
// What a part has still to bill, and what is unpaid of the invoices that bill it.
function neededBy({orderId, orderPartSeqId, statusId}, currencyUomId) {
    const items = rows("mantle.order.OrderItem", {orderId, orderPartSeqId})
    const billings = items.flatMap(({orderItemSeqId}) => rows("mantle.order.OrderItemBilling", {orderId, orderItemSeqId}))
    const invoices = [...new Set(billings.map(row => row.invoiceId).filter(Boolean))]
        .map(invoiceId => one("mantle.account.invoice.Invoice", {invoiceId}))
        .filter(invoice => invoice && invoice.statusId !== "InvoiceCancelled")
    const billed = new Set(invoices.map(invoice => invoice.invoiceId))
    const {lineTotal} = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
    const unbilled = item => {
        const total = toDecimal(lineTotal(item, currencyUomId))
        const own = billings.filter(row => row.orderItemSeqId === item.orderItemSeqId && billed.has(row.invoiceId))
        if (!own.length) return total
        const quantity = toDecimal(item.quantity ?? 1)
        // a product line by its quantity; shipping, tax and the like by what each invoice took of them
        if (item.productId && !quantity.isZero())
            return total.subtract(total.multiply(sum(own, row => row.quantity)).divide(quantity, 6, "HALF_UP"))
        return total.subtract(sum(own, row => toDecimal(row.quantity ?? 1).multiply(row.amount ?? 0)))
    }
    const toBill = ["OrderCancelled", "OrderRejected"].includes(statusId) ? zero : positive(sum(items, unbilled))
    return toBill.add(
        sum(
            invoices,
            invoice => call("mantle.account.InvoiceServices.get#InvoiceTotal", {invoiceId: invoice.invoiceId}).unpaidTotal
        )
    )
}
// What each shared payment has settled and has left for each order of the group. balances is what the orders still owe
// before the payments' open shares.
function allocate(lead, orders, all, joint) {
    const ids = orders.map(r => r.orderId)
    const balances = sellerBalances(orders, all)
    const contributions = joint.map(p => {
        const applications = rows(PAYMENT + "Application", {paymentId: p.paymentId})
        const refunds = rows(PAYMENT + "Application", {toPaymentId: p.paymentId})
        const available = positive(toDecimal(p.amount ?? 0).subtract(sum([...applications, ...refunds], a => a.amountApplied)))
        const assigned = ids.map((id, i) => {
            const amount = sum(
                applications.filter(a => (a.sellerOrderId || p.orderId) === id),
                a => a.amountApplied
            )
            balances[i] = positive(balances[i].subtract(amount))
            return amount
        })
        return {p, available, assigned}
    })
    const left = balances.slice()
    const allocations = contributions.map(({p, available, assigned}) => {
        const total = sum(left, v => v)
        const share =
            live(p) && total.compare(0) > 0 ? prorate(min(available, total), left, lead.currencyUomId) : ids.map(() => zero)
        for (let i = 0; i < ids.length; i++) left[i] = left[i].subtract(share[i])
        return {p, available, assigned, share}
    })
    return {balances, allocations}
}
// The part of a shared payment the group's orders need now, what it has settled already included: less than it was
// authorized for after a discount or a cancelled order.
function needed(paymentId) {
    return acrossBooks(() => {
        const lead = header(one(PAYMENT, {paymentId}).orderId)
        const orders = group(lead)
        const all = Array.from(
            find(PAYMENT)
                .condition("orderId", "in", orders.map(r => r.orderId))
                .orderBy("paymentId")
                .useCache(false)
                .list()
        )
        const joint = all.filter(p => shared(p) && p.orderId === lead.orderId)
        const own = allocate(lead, orders, all, joint).allocations.find(row => row.p.paymentId === paymentId)
        return own ? sum([...own.assigned, ...own.share], v => v) : zero
    })
}
function capture(p) {
    const gross = ec.resource.script("component://mr-mantle/service/mantle/account/GroupCapture.js").captured(p.paymentId)
    return gross.isZero() && ["PmntDelivered", "PmntConfirmed"].includes(p.statusId) ? toDecimal(p.amount) : gross
}
function info(orderId) {
    const order = header(orderId)
    if (!order || !order.organizationPartyId) unavailable()
    const scope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    const user = scope.scope("SALES")
    if (!scope.owns(user, order.organizationPartyId)) unavailable()
    return acrossBooks(() => {
        const lead = leadOf(order)
        const livePayments = payments(orderId).filter(p => shared(p) && live(p))
        return {
            displayId: lead.displayId || lead.orderId,
            remainingAmount: sum(livePayments, p => p.sharedRemaining),
            capturedAmount: sum(livePayments, capture)
        }
    })
}
// An order projection never hands another seller the lead's bank, reference, or gateway data.
function displayPayments(orderId) {
    return payments(orderId).map(p => {
        if (!shared(p)) return p
        return {
            isGroupPayment: "Y",
            amount: p.orderAmount,
            amountUomId: p.amountUomId,
            statusId: p.statusId,
            paymentId: p.orderId === orderId ? p.paymentId : null
        }
    })
}
function adjust({orderId, itemTypeEnumId, amount, itemDescription}) {
    const lead = find(ORDER, {orderId}).forUpdate(true).one()
    if (!lead || lead.leadOrderId || !["ItemDiscount", "ItemShipping", "ItemMiscCharge"].includes(itemTypeEnumId)) unavailable()
    const orders = group(lead)
    const owners = orders.map(order => order.organizationPartyId)
    ec.resource.script("component://mr-mantle/service/mantle/order/OrderScope.js").authority(...owners)
    if (orders.length < 2 || orders.some(order => order.statusId !== "OrderOpen")) unavailable()
    const eligible = []
    const itemTypes = rows("moqui.basic.EnumGroupMember", {enumGroupEnumId: "EngItemsProduct"}).map(r => r.enumId)
    for (const order of orders) {
        const items = find("mantle.order.OrderItem", {orderId: order.orderId}).orderBy("orderItemSeqId").forUpdate(true).list()
        for (const row of items) {
            if (!itemTypes.includes(row.itemTypeEnumId) || row.parentItemSeqId || !row.orderPartSeqId) continue
            const weight = toDecimal(row.quantity ?? 1)
                .multiply(row.unitAmount ?? 0)
                .multiply(!row.selectedAmount || toDecimal(row.selectedAmount).isZero() ? 1 : row.selectedAmount)
            if (weight.compare(0) > 0) eligible.push({row, weight})
        }
    }
    const portions = prorate(
        amount,
        eligible.map(e => e.weight),
        lead.currencyUomId
    )
    let count = 0
    for (const [index, {row}] of eligible.entries()) {
        if (portions[index].isZero()) continue
        call("mantle.order.OrderServices.create#OrderItem", {
            orderId: row.orderId,
            orderPartSeqId: row.orderPartSeqId,
            parentItemSeqId: row.orderItemSeqId,
            itemTypeEnumId,
            quantity: 1,
            unitAmount: portions[index],
            itemDescription
        })
        count++
    }
    return count
}
// Serialize on the shared movement when sellers cancel or complete concurrently. Only the last order to close
// releases the authorization. A captured movement keeps the payment and gets a linked refund.
function closed(orderId) {
    const order = header(orderId)
    if (!order || !done(order)) return
    acrossBooks(() => releaseIfUnused(order))
}
// An authorization partly captured when no order can take more: the captured cash, all applied to the sellers'
// invoices, is the payment; the rest of the authorization is released and the payment is settled at the captured
// amount. Captured cash not applied (a cancelled order's capture) is left for review.
function settleCaptured(p, operationKey) {
    const paymentId = p.paymentId
    const captures = ec.resource.script("component://mr-mantle/service/mantle/account/GroupCapture.js")
    const gross = captures.captured(paymentId)
    if (captures.available(paymentId, gross).compare(0) > 0)
        denied("GROUP_CAPTURE_REVIEW", "Review the partial capture before releasing this authorization")
    if (p.statusId === "PmntAuthorized" && p.paymentGatewayConfigId)
        call("mantle.account.PaymentServices.release#SinglePayment", {paymentId, operationKey})
    const current = find(PAYMENT, {paymentId}).useCache(false).one()
    call("update#" + PAYMENT, {
        paymentId,
        amount: gross,
        statusId: "PmntDelivered",
        effectiveDate: current.effectiveDate || ec.user.nowTimestamp,
        lastUpdatedStamp: current.lastUpdatedStamp
    })
}
function releaseIfUnused(order) {
    const orderId = order.orderId
    const lead = leadOf(order)
    if (lead.orderId === orderId && !find(ORDER, {leadOrderId: orderId}).count()) return
    const joint = find(PAYMENT, {orderId: lead.orderId, isGroupPayment: "Y"}).orderBy("paymentId").forUpdate(true).list()
    for (const p of joint) {
        if (!live(p) || needsPayment(p.paymentId)) continue
        const paymentId = p.paymentId,
            operationKey = "group-end-" + paymentId
        if (["PmntAuthorized", "PmntPromised"].includes(p.statusId) && capture(p).compare(0) > 0)
            settleCaptured(p, operationKey)
        else if (["PmntPromised", "PmntProposed"].includes(p.statusId)) {
            // the gateway may hold the money: the payment stays until it is asked
            const why = ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js").unanswered(p)
            if (why) ec.logger.warn("Orders of group " + lead.orderId + " are closed and their payment is not: " + why.message)
            else call("update#" + PAYMENT, {paymentId, statusId: "PmntCancelled", lastUpdatedStamp: p.lastUpdatedStamp})
        } else if (p.statusId === "PmntAuthorized" && p.paymentGatewayConfigId) {
            call("mantle.account.PaymentServices.release#SinglePayment", {paymentId, operationKey})
            const released = one(PAYMENT, {paymentId})
            if (released.statusId !== "PmntPromised")
                denied("GROUP_RELEASE_REVIEW", "Check the authorization before closing this group")
            call("update#" + PAYMENT, {paymentId, statusId: "PmntCancelled", lastUpdatedStamp: released.lastUpdatedStamp})
        } else if (p.statusId === "PmntAuthorized")
            call("update#" + PAYMENT, {paymentId, statusId: "PmntVoid", lastUpdatedStamp: p.lastUpdatedStamp})
        else if (["PmntDelivered", "PmntConfirmed"].includes(p.statusId)) {
            const amount = call("mantle.account.PaymentServices.get#PaymentTotals", {paymentId}).unappliedTotal
            if (amount.compare(0) > 0)
                call("mantle.account.PaymentServices.refund#OrderPayment", {
                    paymentId,
                    amount,
                    operationKey,
                    reason: "All seller orders cancelled"
                })
        }
    }
}
;({payments, spare, sameGroup, checkPayment, needsPayment, needed, prorate, info, adjust, closed, displayPayments})
