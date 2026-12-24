// The facts of one order, each table read once however many lines the order has: the one place that adds up what a line has
// reserved, picked, issued, shipped, billed and returned, what the order's lines come to, and the words for its shipments and
// payments. Read by the order record (OrderRecords.js), the edits of an order (SalesOrderEdits.js), its proposed changes
// (OrderChanges.js) and the order reads of Sales, Commerce and Customer Service. It checks no access: each caller has checked its
// own first, and shows only what its app may.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const kinds = ec.resource.script("component://mr-mantle/service/mantle/order/OrderItemKinds.js")
const lineUnits = ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js")
const orderGroups = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js")
const personPrivacy = () => ec.resource.script("component://mr-mantle/service/mantle/party/PersonPrivacy.js")
const gatewaySends = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
const {find, one, rows, ms} = lib
const {blank, enumText, statusText, rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const L = value => ec.l10n.localize(value)

const ORDER = "mantle.order.OrderHeader"
const PART = "mantle.order.OrderPart"
const ITEM = "mantle.order.OrderItem"
const HOLD = "mantle.order.OrderHoldReason"
const SOURCE = "mantle.shipment.ShipmentItemSource"
const SHIPMENT = "mantle.shipment.Shipment"
const INVOICE = "mantle.account.invoice.Invoice"
const shippedStatuses = ["ShipShipped", "ShipDelivered"]
const deadShipmentStatuses = ["ShipCancelled", "ShipRejected"]
// An order or a part of it that an approver, or its sending, has settled: it changes only by a proposed change (OrderChanges.js).
const approvedStatuses = ["OrderApproved", "OrderSent"]
// A part that is over: no status change of the whole order moves it.
const cancelledStatuses = ["OrderCancelled", "OrderRejected"]
// A part a hold of the whole order leaves as it is: nothing of it is left to stop. A proposed change does not change its lines.
const finishedStatuses = cancelledStatuses.concat(["OrderCompleted", "OrderSent"])

const number = value => (value == null || value === "" ? 0 : Number(String(value)))
const by = field => (a, b) => String(a[field]).localeCompare(String(b[field]))
const groupBy = (list, field) => {
    const groups = new Map()
    for (const row of list) {
        const key = String(row[field] ?? "")
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(row)
    }
    return groups
}

// ===== the order, read once =====
// The order's rows, each kind read when it is first asked for and kept: order, parts and items (in their order), sources
// (shipment item sources), shipments, issuances, reservations, billings, invoiceIds, returnItems, holds, payments
// (OrderGroups.js displayPayments), lines (lineFacts of every line) and recordedLines (the ids of the lines another record names,
// which keeps them from being deleted), and dropShipped (the lines a supplier's purchase order is for, DropShip.js linkedLines). With
// an orderItemSeqId, the rows of that line alone.
function factsOf(orderId, orderItemSeqId = null) {
    const facts = {orderId: String(orderId)}
    const key = orderItemSeqId == null ? {orderId} : {orderId, orderItemSeqId: String(orderItemSeqId)}
    const lazy = (name, read) =>
        Object.defineProperty(facts, name, {
            configurable: true,
            get() {
                const value = read()
                Object.defineProperty(facts, name, {value})
                return value
            }
        })
    lazy("order", () => one(ORDER, {orderId}))
    lazy("parts", () => rows(PART, {orderId}).sort(by("orderPartSeqId")))
    lazy("items", () => rows(ITEM, key).sort(by("orderItemSeqId")))
    lazy("sources", () => rows(SOURCE, key))
    lazy("issuances", () => rows("mantle.product.issuance.AssetIssuance", key))
    lazy("reservations", () => rows("mantle.product.issuance.AssetReservation", key))
    lazy("billings", () => rows("mantle.order.OrderItemBilling", key))
    lazy("returnItems", () => rows("mantle.order.return.ReturnItem", key))
    lazy("holds", () => rows(HOLD, {orderId}))
    lazy("payments", () => orderGroups().displayPayments(facts.orderId))
    lazy("dropShipped", () =>
        ec.resource.script("component://mr-mantle/service/mantle/order/DropShip.js").linkedLines(facts.orderId)
    )
    lazy("invoiceIds", () => unique(facts.billings.map(row => row.invoiceId)))
    lazy("shipments", () =>
        rowsIn(SHIPMENT, "shipmentId", unique(facts.sources.map(row => row.shipmentId))).sort(
            (a, b) => (ms(a.entryDate) ?? 0) - (ms(b.entryDate) ?? 0) || by("shipmentId")(a, b)
        )
    )
    lazy("lines", () => linesFrom(facts))
    lazy("recordedLines", () => {
        const named = entityName => Array.from(find(entityName, key).selectField("orderItemSeqId").distinct(true).list())
        const lists = [named("mantle.product.asset.AssetDetail"), named("mantle.request.RequestItemOrder")]
        return new Set(
            lists
                .concat([facts.sources, facts.issuances, facts.billings, facts.returnItems])
                .flat()
                .filter(row => row.orderItemSeqId)
                .map(row => String(row.orderItemSeqId))
        )
    })
    return facts
}
// What stays cancelled of a line whose quantity becomes the one given: a raise takes back what was cancelled of it first, so the two
// never count the same units twice. Null when that does not change.
function cancelledAfter(item, quantity) {
    const cancelled = toDecimal(item.quantityCancelled ?? 0)
    const raise = toDecimal(quantity ?? 0).subtract(item.quantity ?? 0)
    if (cancelled.compare(0) <= 0 || raise.compare(0) <= 0) return null
    const left = cancelled.subtract(raise)
    return left.compare(0) > 0 ? left : toDecimal(0)
}
// A line with nothing left of it: all that was ordered is cancelled.
const cancelledWhole = item => number(item.quantity) <= 0 && number(item.quantityCancelled) > 0
// The parts of an order that are not cancelled or rejected: the first of them is the one meant when none is named.
const liveParts = parts => parts.filter(part => !cancelledStatuses.includes(part.statusId))
// The parts a change of the whole order's status moves with it.
const movedParts = (parts, statusId) => {
    const left = statusId === "OrderHold" ? finishedStatuses : cancelledStatuses
    return Array.from(parts).filter(part => !left.includes(part.statusId))
}
// Why a proposed change may not change a part of the order, {code, message}, or null: it is applied under a hold of the whole order,
// which leaves a finished part alone.
const finishedRefusal = (orderId, part) =>
    part && finishedStatuses.includes(part.statusId)
        ? {
              code: "PART_FINISHED",
              message:
                  "Part " +
                  part.orderPartSeqId +
                  " of order " +
                  orderId +
                  " is " +
                  statusText(part.statusId) +
                  ", so it no longer changes"
          }
        : null
// The holds of the order still open.
const openHolds = facts => facts.holds.filter(row => !row.releasedDate)
// The status an order, or the part given, counts as when it is asked what may be done with it: its own, and on hold the one it had
// before and returns to. A hold takes no approval away: what was approved or sent before it still counts as that. One with no
// holdReturnStatusId counts as its open reasons say, or the one just released. A part still Open when its order was held counts as
// Placed, as the order is: no hold returns to Open.
function standingStatus(facts, part = null, released = null) {
    const {statusId, holdReturnStatusId} = part || facts.order
    if (statusId !== "OrderHold") return statusId
    if (holdReturnStatusId) return holdReturnStatusId === "OrderOpen" ? "OrderPlaced" : holdReturnStatusId
    const returns = (released ? [released] : openHolds(facts))
        .filter(row => !row.orderPartSeqId || (part && row.orderPartSeqId === part.orderPartSeqId))
        .map(row => row.returnStatusId)
        .filter(Boolean)
    return returns.find(status => approvedStatuses.includes(status)) || returns[0] || "OrderPlaced"
}

// ===== a line's quantities =====
// What each line has, by its orderItemSeqId: its quantity, cancelled, reserved, picked, issued (packed on a shipment not shipped
// yet), shipped, billed on a final and on a draft invoice, returned (a return not cancelled), the shortage a picker reported, what
// is still open, and the live shipment sources with their shipments. Every quantity is in the line's own unit but those of the
// stock (reserved, picked, issued, packed, shipped, short, returned), which are in the product's stock unit: units goes from one
// to the other (LineUnits.js), and inLineUnit counts stock in the line's. notBilled is whether some of the line is on no invoice.
function linesFrom(facts) {
    const sources = facts.sources.filter(row => row.statusId !== "SisCancelled")
    const shipments = new Map(
        rowsIn(
            SHIPMENT,
            "shipmentId",
            unique(sources.map(row => row.shipmentId).concat(facts.issuances.map(row => row.shipmentId)))
        ).map(row => [row.shipmentId, row])
    )
    const invoices = new Map(rowsIn(INVOICE, "invoiceId", facts.invoiceIds).map(row => [row.invoiceId, row]))
    const live = sources.filter(row => !deadShipmentStatuses.includes(shipments.get(row.shipmentId)?.statusId))
    const shorts = groupBy(
        rowsIn(
            "mantle.shipment.ShipmentPickException",
            "shipmentItemSourceId",
            live.map(row => row.shipmentItemSourceId)
        ),
        "shipmentItemSourceId"
    )
    const returnIds = unique(facts.returnItems.map(row => row.returnId))
    const cancelledReturns = new Set(
        rowsIn("mantle.order.return.ReturnHeader", "returnId", returnIds)
            .filter(row => row.statusId === "ReturnCancelled")
            .map(row => row.returnId)
    )
    const of = Object.fromEntries(
        Object.entries({
            reservations: facts.reservations,
            sources: live,
            issuances: facts.issuances,
            billings: facts.billings,
            returnItems: facts.returnItems.filter(
                row => row.statusId !== "ReturnCancelled" && !cancelledReturns.has(row.returnId)
            )
        }).map(([name, list]) => [name, groupBy(list, "orderItemSeqId")])
    )
    const sum = (list, field) => list.reduce((total, row) => total + number(row[field]), 0)
    return new Map(
        facts.items.map(item => {
            const rowsOf = name => of[name].get(String(item.orderItemSeqId)) || []
            let issued = 0,
                shipped = 0
            const packed = new Map()
            for (const issuance of rowsOf("issuances")) {
                const quantity = number(issuance.quantity)
                if (quantity <= 0) continue
                issued += quantity
                const shipment = shipments.get(issuance.shipmentId)
                if (!shipment || shippedStatuses.includes(shipment.statusId)) shipped += quantity
                else packed.set(shipment.shipmentId, (packed.get(shipment.shipmentId) || 0) + quantity)
            }
            let billedFinal = toDecimal(0),
                billedInProcess = toDecimal(0)
            for (const billing of rowsOf("billings")) {
                const invoice = invoices.get(billing.invoiceId)
                if (!invoice || invoice.statusId === "InvoiceCancelled") continue
                if (invoice.statusId === "InvoiceInProcess") billedInProcess = billedInProcess.add(billing.quantity ?? 0)
                else billedFinal = billedFinal.add(billing.quantity ?? 0)
            }
            const quantity = number(item.quantity)
            const lineSources = rowsOf("sources")
            const units = lineUnits.of(item)
            const inLineUnit = stock => number(units.line(stock))
            return [
                String(item.orderItemSeqId),
                {
                    item,
                    orderItemSeqId: String(item.orderItemSeqId),
                    productId: item.productId,
                    quantity,
                    cancelled: number(item.quantityCancelled),
                    reserved: sum(rowsOf("reservations"), "quantity"),
                    picked: sum(lineSources, "quantityPicked"),
                    issued,
                    shipped,
                    packed,
                    billedFinal: number(billedFinal),
                    billedInProcess: number(billedInProcess),
                    returned: sum(rowsOf("returnItems"), "returnQuantity"),
                    short: lineSources.reduce(
                        (total, row) => total + sum(shorts.get(String(row.shipmentItemSourceId)) || [], "quantityShort"),
                        0
                    ),
                    open: Math.max(0, quantity - inLineUnit(issued)),
                    notBilled: units.exceeds(quantity, billedFinal.add(billedInProcess)),
                    units,
                    inLineUnit,
                    sources: lineSources,
                    shipments
                }
            ]
        })
    )
}
// One line's quantities, or null for a line that is not on the order.
const lineFacts = (orderId, orderItemSeqId) => factsOf(orderId, orderItemSeqId).lines.get(String(orderItemSeqId)) || null

// ===== what the lines come to =====
// A line's amount as the order totals it (get#OrderItemTotal): its quantity, selected amount and price, rounded to the currency.
function lineTotal(item, currencyUomId) {
    const selected = item.selectedAmount == null || toDecimal(item.selectedAmount).isZero() ? toDecimal(1) : item.selectedAmount
    return ec.l10n.roundCurrency(
        toDecimal(item.quantity ?? 1)
            .multiply(selected)
            .multiply(item.unitAmount ?? 0),
        currencyUomId || null
    )
}
// The totals of the items by kind (get#OrderTotals): product, discount, shipping, tax and grand.
function totalsOf(items, currencyUomId) {
    const totals = {product: toDecimal(0), discount: toDecimal(0), shipping: toDecimal(0), tax: toDecimal(0)}
    for (const item of items) {
        const kind = kinds.kindOf(item)
        totals[kind] = totals[kind].add(lineTotal(item, currencyUomId))
    }
    totals.grand = totals.product.add(totals.discount).add(totals.shipping).add(totals.tax)
    return totals
}

// ===== payments =====
const voidPaymentStatuses = ["PmntCancelled", "PmntVoid", "PmntDeclined"]
const waitingPaymentStatuses = ["PmntPromised", "PmntProposed"]
// What the gateway made of a payment's authorizations by its present method and for its present amount: "approved" once it approved
// one, whatever became of it since; "refused" when it declined or refused them; "changed" when it answered for another method or
// amount only; "" when it did neither, as for a payment never sent or one that failed on the way. answers are the payment's gateway
// responses, read unless given.
function authorizationResult(
    payment,
    answers = rows("mantle.account.method.PaymentGatewayResponse", {paymentId: payment.paymentId})
) {
    const sent = answers.filter(row => ["PgoAuthorize", "PgoAuthAndCapture"].includes(row.paymentOperationEnumId))
    const approvals = sent.filter(row => row.resultSuccess === "Y" || row.outcomeFound === "Y")
    const code = payment.paymentAuthCode
    // update#Payment clears the code with the method it was given for, so an approval with it is the present method's: a hosted
    // page's approval names no method, and its payment gets one after it
    const ofMethod = row =>
        row.paymentMethodId
            ? row.paymentMethodId === payment.paymentMethodId
            : !payment.paymentMethodId || (!!code && row.approvalCode === code)
    const present = row =>
        ofMethod(row) &&
        (!payment.finAccountId || !row.finAccountId || row.finAccountId === payment.finAccountId) &&
        (row.amount == null || toDecimal(row.amount).compare(payment.amount ?? 0) === 0)
    // a code no answer has came from elsewhere, as with an imported order
    if (approvals.some(present) || (code && !approvals.some(row => row.approvalCode === code))) return "approved"
    const refusals = ["resultDeclined", "resultNsf", "resultBadExpire", "resultBadCardNumber"]
    const refused = sent.filter(row => refusals.some(name => row[name] === "Y"))
    if (refused.some(present) || (payment.statusId === "PmntDeclined" && !refused.length)) return "refused"
    return approvals.length || refused.length ? "changed" : ""
}
// What the order's live payments come to: captured, authorized, promised (or proposed) and all of them. A refund is none of them.
function paymentTotals(payments) {
    const live = payments.filter(row => !voidPaymentStatuses.includes(row.statusId) && !row.refundForPaymentId)
    const sum = statuses =>
        live.filter(row => statuses.includes(row.statusId)).reduce((total, row) => total.add(row.amount ?? 0), toDecimal(0))
    const captured = sum(["PmntDelivered", "PmntConfirmed"])
    const authorized = sum(["PmntAuthorized"])
    const promised = sum(waitingPaymentStatuses)
    return {captured, authorized, promised, live: captured.add(authorized).add(promised)}
}
// Whether the live payments of an order (its displayPayments) come to more than its total once the one given is sent: a declined
// one counts again then.
function exceedsOrder(order, payments, paymentId) {
    const payment = payments.find(row => row.paymentId === paymentId)
    const others = paymentTotals(payments.filter(row => row !== payment)).live
    return others.add(payment?.amount ?? 0).compare(order.grandTotal ?? 0) > 0
}
// The one payment of a part whose amount follows the part's total, and that amount: its only proposed or promised one, else its only
// declined one, which may be sent again. It is for what the part's other live payments leave of the total; a declined one they leave
// nothing keeps its amount. One its gateway has not answered stays as it was sent. Null when no payment's amount changes; else its row
// is locked.
function followingPayment(orderId, orderPartSeqId, partTotal) {
    const payments = rows("mantle.account.payment.Payment", {orderId, orderPartSeqId}).filter(row => !row.refundForPaymentId)
    const waiting = payments.filter(row => waitingPaymentStatuses.includes(row.statusId))
    const [payment, another] = waiting.length ? waiting : payments.filter(row => row.statusId === "PmntDeclined")
    if (!payment || another) return null
    const left = toDecimal(partTotal).subtract(paymentTotals(payments.filter(row => row !== payment)).live)
    if (left.compare(0) <= 0 && !waiting.length) return null
    const amount = left.compare(0) > 0 ? left : toDecimal(0)
    if (payment.amount != null && amount.compare(payment.amount) === 0) return null
    const {paymentId, statusId} = payment
    // asked before its row is locked, so a payment on its way to the gateway is not waited for, and again once it is
    if (gatewaySends().unanswered(payment)) return null
    const locked = find("mantle.account.payment.Payment", {paymentId}).forUpdate(true).one()
    return locked?.statusId === statusId && !gatewaySends().unanswered(locked) ? {paymentId, amount} : null
}
// What the issued invoices leave unpaid, and what the money taken of the payments has applied to nothing: {unpaid, unapplied}.
const issuedUnpaid = ["InvoiceFinalized", "InvoiceSent", "InvoiceAcked"]
function openMoney(invoices, payments) {
    const sum = (list, field) => list.reduce((total, row) => total.add(row[field] ?? 0), toDecimal(0))
    return {
        unpaid: sum(
            invoices.filter(row => issuedUnpaid.includes(row.statusId)),
            "unpaidTotal"
        ),
        unapplied: sum(
            payments.filter(row => ["PmntDelivered", "PmntConfirmed"].includes(row.statusId) && !row.refundForPaymentId),
            "unappliedTotal"
        )
    }
}
// The order's payment state, computed (never a guessed order status): held when a Payment hold is open; paid when its invoices
// (reads.invoices: those billing it, of its seller) are all paid, or its captured payments (reads.payments) cover the total and
// leave no invoice of it unpaid;
// authorized when captured and authorized payments cover it; promised; no charge; else unpaid: {key, text}. reads are read only
// when the order and its holds do not say.
function paymentState(order, holds, reads) {
    if (holds.some(hold => hold.holdTypeEnumId === "OhtPayment")) return {key: "held", text: "Payment hold"}
    // a cancelled or rejected order is owed nothing, so it is never unpaid
    if (["OrderCancelled", "OrderRejected"].includes(order.statusId)) return {key: "notDue", text: "Not due"}
    const live = reads.invoices.filter(row => row.statusId !== "InvoiceCancelled")
    if (live.length && live.every(row => row.statusId === "InvoicePmtRecvd")) return {key: "paid", text: "Paid"}
    const total = toDecimal(order.grandTotal ?? 0)
    const {captured, authorized, promised} = paymentTotals(reads.payments)
    if (total.compare(0) <= 0) return {key: "none", text: "No charge"}
    if (captured.compare(total) >= 0)
        return openMoney(live, []).unpaid.compare(0) > 0 ? {key: "unpaid", text: "Unpaid"} : {key: "paid", text: "Paid"}
    if (captured.add(authorized).compare(total) >= 0) return {key: "authorized", text: "Authorized"}
    if (promised.compare(0) > 0) return {key: "promised", text: "Promised"}
    return {key: "unpaid", text: "Unpaid"}
}
// Paid, not paid or not invoiced, from the invoices alone: a state, never an amount.
function invoicedState(invoices) {
    const live = invoices.filter(row => row.statusId !== "InvoiceCancelled")
    if (!live.length) return L("Not invoiced")
    return live.every(row => row.statusId === "InvoicePmtRecvd") ? L("Paid") : L("Not paid")
}

// The current payment methods of the parties as choices for the order, each its kind, last four digits and expiry, never a number. A
// card the customer gave for one order alone is a choice of that one only.
function methodOptions(partyIds, orderId) {
    const current = rowsIn("mantle.account.method.PaymentMethod", "ownerPartyId", partyIds).filter(row => !row.thruDate)
    const orderOnly = ec.resource
        .script("component://mr-mantle/service/mantle/account/CardEntries.js")
        .orderOnly(current.map(row => row.paymentMethodId))
    const methods = current.filter(row => !orderOnly.has(row.paymentMethodId) || orderOnly.get(row.paymentMethodId) === orderId)
    const texts = methodTexts(
        methods.map(row => row.paymentMethodId),
        true
    )
    return methods.map(row => ({
        value: row.paymentMethodId,
        label: texts.get(row.paymentMethodId) + (orderOnly.has(row.paymentMethodId) ? ", " + L("this order only") : "")
    }))
}
// Payment methods in words, by id: the card's or the method's type and, for a card, "ending" and its last four digits; with expiry
// also when it expires, which tells two cards of the same number apart.
function methodTexts(paymentMethodIds, expiry = false) {
    const ids = unique(paymentMethodIds)
    const cards = new Map(
        rowsIn("mantle.account.method.CreditCard", "paymentMethodId", ids).map(row => [row.paymentMethodId, row])
    )
    return new Map(
        rowsIn("mantle.account.method.PaymentMethod", "paymentMethodId", ids).map(method => {
            const card = cards.get(method.paymentMethodId)
            const last4 = lib.lastFour(card?.cardNumber)
            const kind = enumText(card?.creditCardTypeEnumId || method.paymentMethodTypeEnumId)
            const name = [kind, last4 ? L("ending") + " " + last4 : ""].filter(Boolean).join(" ") || L("Payment method")
            return [method.paymentMethodId, expiry && card?.expireDate ? name + ", " + L("expires") + " " + card.expireDate : name]
        })
    )
}

// ===== shipments =====
// The state of an order's shipments in one word, "" with none.
function shipmentsText(shipments) {
    if (!shipments.length) return ""
    const statuses = shipments.map(row => row.statusId)
    if (statuses.every(statusId => statusId === "ShipDelivered")) return "Delivered"
    if (statuses.some(statusId => shippedStatuses.includes(statusId))) return "Shipped"
    return statuses.some(statusId => statusId === "ShipPacked") ? "Packed" : "Preparing"
}
// The tracking of the shipments by shipmentId: each route segment's carrier, method, state, tracking codes (the master one first)
// with the carrier's page of each, and the arrival.
function trackingOf(shipmentIds) {
    const segments = rowsIn("mantle.shipment.ShipmentRouteSegment", "shipmentId", shipmentIds)
    const packages = rowsIn("mantle.shipment.ShipmentPackageRouteSeg", "shipmentId", shipmentIds)
    const names = lib.partyNames(segments.map(row => row.carrierPartyId).filter(id => id !== "_NA_"))
    const tracking = new Map(shipmentIds.map(shipmentId => [shipmentId, []]))
    for (const segment of segments) {
        const codes = packages
            .filter(
                row =>
                    row.shipmentId === segment.shipmentId &&
                    row.shipmentRouteSegmentSeqId === segment.shipmentRouteSegmentSeqId &&
                    row.trackingCode
            )
            .map(row => ({code: row.trackingCode, url: row.trackingUrl || null}))
        if (segment.masterTrackingCode) codes.unshift({code: segment.masterTrackingCode, url: segment.masterTrackingUrl || null})
        tracking.get(segment.shipmentId).push({
            carrierName: names[segment.carrierPartyId] || "",
            methodText: enumText(segment.shipmentMethodEnumId),
            statusText: statusText(segment.statusId),
            codes,
            trackingText: codes.map(row => row.code).join(", "),
            trackingUrl: codes.find(row => row.url)?.url || null,
            arrivalDate: segment.actualArrivalDate || segment.estimatedArrivalDate || null
        })
    }
    return tracking
}

// ===== the ship-to =====
// The ids of a customer's current addresses and phone numbers, as the user may see them: without the private ones of a customer who is
// an employee (PersonPrivacy.js).
const contactIdsOf = partyId =>
    unique(
        personPrivacy()
            .shownContacts(rows("mantle.party.contact.PartyContactMech", {partyId}).filter(row => lib.active(row)))
            .map(row => row.contactMechId)
    )
const geoName = geoId => (blank(geoId) ? null : one("moqui.basic.Geo", {geoId})?.geoName || geoId)
// An address in words.
function addressText(contactMechId) {
    const address = contactMechId ? one("mantle.party.contact.PostalAddress", {contactMechId}) : null
    if (!address) return contactMechId || ""
    return [
        address.toName,
        address.address1,
        address.address2,
        address.city,
        geoName(address.stateProvinceGeoId),
        address.postalCode,
        geoName(address.countryGeoId)
    ]
        .filter(value => !blank(value))
        .join(", ")
}
// The carrier's correction of the part's ship-to, waiting for a person to confirm it: the newest postal address of the
// part's customer that replaces it (ContactMech.replacesContactMechId, as validate#PostalAddress's gateway writes one), or null.
function correctionOf(part) {
    const from = part.postalContactMechId
    if (!from || !part.customerPartyId) return null
    const replacing = rows("mantle.party.contact.ContactMech", {replacesContactMechId: from})
    if (!replacing.length) return null
    const owned = new Set(
        rows("mantle.party.contact.PartyContactMech", {partyId: part.customerPartyId}).map(row => row.contactMechId)
    )
    const found = replacing
        .filter(
            row => owned.has(row.contactMechId) && one("mantle.party.contact.PostalAddress", {contactMechId: row.contactMechId})
        )
        .sort((a, b) => String(b.contactMechId).localeCompare(String(a.contactMechId)))
    return found.length ? {contactMechId: found[0].contactMechId, text: addressText(found[0].contactMechId)} : null
}
// The part's ship-to as an order shows it: the address in words, what the last check of it said (the gateway's message
// is the gateway's own text, shown as text), and the carrier's correction waiting to be confirmed.
function shipToOf(part) {
    const contactMechId = part.postalContactMechId
    if (!contactMechId) return null
    const mech = one("mantle.party.contact.ContactMech", {contactMechId})
    return {
        contactMechId,
        text: addressText(contactMechId),
        trustLevelEnumId: mech?.trustLevelEnumId || null,
        trustText: ["", "CmtlNew"].includes(mech?.trustLevelEnumId || "") ? L("Not checked") : enumText(mech.trustLevelEnumId),
        validateMessage: mech?.validateMessage || "",
        correction: correctionOf(part)
    }
}

;({
    factsOf,
    openHolds,
    approvedStatuses,
    cancelledWhole,
    cancelledAfter,
    liveParts,
    movedParts,
    finishedRefusal,
    standingStatus,
    authorizationResult,
    lineFacts,
    lineTotal,
    totalsOf,
    paymentTotals,
    exceedsOrder,
    followingPayment,
    paymentState,
    openMoney,
    shippedStatuses,
    invoicedState,
    voidPaymentStatuses,
    methodOptions,
    methodTexts,
    shipmentsText,
    trackingOf,
    contactIdsOf,
    addressText,
    correctionOf,
    shipToOf
})
