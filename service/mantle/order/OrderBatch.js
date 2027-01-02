// mantle.order.OrderServices.apply#OrderBatch and apply#OrderBatchItem (mr-marble plan/MR-Upgrade.md §6.14, impl-orders): the generic
// twin of SalesOrderServices.apply#SalesOrderBatch. One status operation on each order part chosen, for any order: a sales order with or
// without a purpose, a purchase order, one between two internal organizations. Each part is its own call of apply#OrderBatchItem in a
// transaction of its own (EntityLib probe), so one refusal is named with its reason code and the rest go on; the batch's operation key
// answers the first result. The item checks everything itself (a direct call is checked as the batch is): the part, the organization
// (PurchaseOrders.js holdScopeRefusal, as hold#Order's), the revision when given, the status the operation starts from, and the
// operation's permission; the primitives it calls keep their own checks (approve#Order's by direction and the seller's approval
// setting, hold#Order's and release#OrderHold's by hold type, release#CreditHold's CREDIT_HOLD_RELEASE).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const purchaseOrders = () => ec.resource.script("component://mr-mantle/service/mantle/order/PurchaseOrders.js")
const {one, rows, denied, probe, reasonCode} = lib

const ORDER = "mantle.order.OrderHeader"
const PART = "mantle.order.OrderPart"
const HOLD = "mantle.order.OrderHoldReason"
const SERVICES = "mantle.order.OrderServices."

const {blank, textOrNull: text, enumText, statusText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const revisionOf = order => Number(order?.orderRevision ?? 1)
// a refusal's text without its code ("STATUS_INVALID: it is Completed" is "it is Completed")
// (a probe's error text may start with the error's class, "Error: ")
const unwrapped = message => String(message ?? "").replace(/^(Error:\s*)+/, "")
const plainText = message => unwrapped(message).replace(/^[A-Z][A-Z0-9_]+:\s*/, "")
const codeOf = error => error?.reason || reasonCode({message: unwrapped(error?.message ?? error)})
// A verb's service, its refusal once: the service left it in the messages and the call throws it again, which read as two errors.
// A fault, a sign-in or an authorization refusal goes on as it is.
function call(name, parameters) {
    try {
        return lib.call(name, parameters)
    } catch (error) {
        const code = codeOf(error)
        if (!code || error.moquiErrorKind || ec.message.isFault(error)) throw error
        ec.message.clearErrors()
        denied(code, plainText(error.message))
    }
}
const isInternal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
const isPurchasePart = part => isInternal(part.customerPartyId) && !!part.vendorPartyId && !isInternal(part.vendorPartyId)

// A purchase order that waits for its approval again asks its approvers, as one placed the first time does (place#PurchaseOrder):
// its request closed when it was approved without them (approve#Order). One they approved at this revision stays decided.
function askApproval(orderId) {
    if (one(ORDER, {orderId})?.statusId !== "OrderPlaced") return
    const approvals = ec.resource.script("component://mr-mantle/service/mantle/order/PurchaseApprovals.js")
    const part = rows(PART, {orderId})[0]
    approvals.notify(
        approvals.orderSource({orderId, part, organizationPartyId: part.customerPartyId, supplierPartyId: part.vendorPartyId})
    )
}

// A permission for one side does not authorize an actor who works for the other side only.
function editPermissions(part) {
    const vendorInternal = isInternal(part.vendorPartyId),
        customerInternal = isInternal(part.customerPartyId)
    if (vendorInternal && !customerInternal) return ["SALES_ORDER_EDIT"]
    if (customerInternal && !vendorInternal) return ["PURCHASE_ORDER_EDIT"]
    const scope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    const permissions = []
    if (scope.owns(scope.scope("SALES"), part.vendorPartyId)) permissions.push("SALES_ORDER_EDIT")
    if (scope.owns(scope.scope("PURCHASING"), part.customerPartyId)) permissions.push("PURCHASE_ORDER_EDIT")
    return permissions
}
function requireEdit(orderId, parts) {
    for (const part of parts) {
        const permissions = editPermissions(part)
        if (!permissions.some(permission => ec.user.hasPermission(permission)))
            denied(
                "PERMISSION_DENIED",
                (permissions.join(" or ") || "The order edit permission of its organization") +
                    " is required to " + (orderId ? "change order " + orderId : "make this order")
            )
    }
}
// The open hold reasons of a part: its own, and with ordersOwn the order's own (no part); of the whole order, every one.
function openHolds(orderId, orderPartSeqId, ordersOwn) {
    return rows(HOLD, {orderId}).filter(
        row =>
            !row.releasedDate && (!orderPartSeqId || row.orderPartSeqId === orderPartSeqId || (!row.orderPartSeqId && ordersOwn))
    )
}
// A held part placed past its reasons, its own or the whole order's, would leave them open on a placed order: it is released instead.
// Asked by the batch, and by place#Order and change#OrderPartsStatus on a person's call.
function requireNoHold(orderId, orderPartSeqId) {
    if (openHolds(orderId, orderPartSeqId, true).length)
        denied("ORDER_HOLD_OPEN", "Order " + orderId + " is on hold; release its hold instead")
}
// The statuses an order gets by a service of its own, with what that asks and does (stock, shipments, payments, holds, notices);
// approve#Order's is passed on to it. update#OrderStatus and change#OrderPartsStatus ask it on a person's call: a person gives
// an order the others by them (Requested, Being Changed and from it Open again, Processing), none of them past an open hold.
const STATUS_SERVICES = {
    OrderProposed: "propose#Order",
    OrderPlaced: "place#Order",
    OrderHold: "hold#Order",
    OrderSent: "send#PurchaseOrder",
    OrderCompleted: "complete#Order or complete#OrderPart",
    OrderCancelled: "cancel#Order or cancel#OrderPart",
    OrderRejected: "reject#Order or reject#OrderPart"
}
function requirePersonStatus(orderId, orderPartSeqId, statusId) {
    const owner = STATUS_SERVICES[statusId]
    if (owner) denied("STATUS_BY_SERVICE", "An order gets this status by " + owner)
    requireNoHold(orderId, orderPartSeqId)
}
const orderNotes = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderNotes.js")
const approvedOrders = () => ec.resource.script("component://mr-mantle/service/mantle/order/ApprovedOrders.js")
// The hold types a user places (hold#Order checks each one's permission): a Credit hold is the credit policy's and a Payment
// hold the payment reconciliation's (CreditServices, ShopCheckoutServices), never a person's through the batch, whose
// hold#Order call would skip the permission and the organization checks those owners make
const personHolds = ["OhtManual", "OhtChange", "OhtPurchase"]
// the reasons the batch releases: a Credit hold is released on the order, one at a time with its decision and expiry
// (release#CreditHold), a Payment hold by treasury
const batchReleases = ["OhtManual", "OhtChange", "OhtPurchase"]
const SALES_ORDERS = "mantle.order.SalesOrderServices."
const PURCHASES = "mantle.order.PurchaseServices."
// a part's or a whole order's operation key for a purpose-bound verb, from the caller's
const itemKey = (p, orderId) => (blank(p.operationKey) ? null : (String(p.operationKey) + "-" + orderId).slice(-40))

// ===== the operations: the statuses each starts from (a part's, or the order's when no part is named) and what it does =====
// ctx: {orderId, orderPartSeqId (null for the whole order), order, whole (the whole order: no part named, or its only one),
// purchase (every part a purchase part)}. Place and Approve go by the order's purpose, as Order Detail's do: a direct sales
// order draft through place#SalesOrder, a draft purchase order through place#PurchaseOrder, a placed order of Sales' purposes
// through approve#SalesOrder; any other order, or one part of several, through the generic verbs.
const operations = {
    approve: {
        from: ["OrderPlaced", "OrderProcessing", "OrderHold"],
        run: (ctx, p) => {
            const {orderId, orderPartSeqId, order, whole} = ctx
            if (
                whole &&
                order.statusId === "OrderPlaced" &&
                ["OrpSalesOrder", "OrpSalesQuote"].includes(order.orderPurposeEnumId)
            ) {
                const out = call(SALES_ORDERS + "approve#SalesOrder", {
                    orderId,
                    orderRevision: blank(p.orderRevision) ? revisionOf(order) : p.orderRevision,
                    operationKey: itemKey(p, orderId)
                })
                return out.outcome === "held" || out.creditHeld
                    ? {outcome: "held", message: plainText(out.creditWarning) || "held for credit"}
                    : {outcome: "approved", message: plainText(out.creditWarning) || ""}
            }
            orderNotes().requirePricedLines(orderId, orderPartSeqId)
            const out = call(SERVICES + "approve#Order", {orderId, orderPartSeqId})
            return out.creditHeld
                ? {outcome: "held", message: plainText(out.creditWarning) || "held for credit"}
                : {outcome: "approved", message: plainText(out.creditWarning) || ""}
        }
    },
    // back to Approved from Completed (Order Detail's Uncomplete), checked as approve#Order checks an approval
    uncomplete: {
        from: ["OrderCompleted"],
        run: ({orderId, orderPartSeqId}) => {
            orderNotes().requirePricedLines(orderId, orderPartSeqId)
            call(SERVICES + "approve#Order", {orderId, orderPartSeqId})
            return {outcome: "approved"}
        }
    },
    place: {
        from: ["OrderOpen", "OrderProposed", "OrderBeingChanged", "OrderHold"],
        edit: true,
        run: (ctx, p) => {
            const {orderId, orderPartSeqId, order, whole, purchase} = ctx
            requireNoHold(orderId, orderPartSeqId)
            approvedOrders().requireStatus(orderId, orderPartSeqId, "OrderPlaced")
            if (whole && order.statusId === "OrderOpen" && order.orderPurposeEnumId === "OrpSalesOrder") {
                call(SALES_ORDERS + "place#SalesOrder", {
                    orderId,
                    orderRevision: blank(p.orderRevision) ? revisionOf(order) : p.orderRevision
                })
                return {outcome: "placed"}
            }
            if (whole && order.statusId === "OrderOpen" && purchase && !order.orderPurposeEnumId) {
                const out = call(PURCHASES + "place#PurchaseOrder", {orderId})
                return {outcome: "placed", message: out.supplierResult === "Warn" ? plainText(out.supplierMessage) : ""}
            }
            ec.resource.script("component://mr-mantle/service/mantle/order/Awards.js").requirePlaceable(orderId)
            orderNotes().requirePricedLines(orderId, orderPartSeqId)
            call(SERVICES + "place#Order", {orderId, orderPartSeqId, requireInventory: false})
            return {outcome: "placed"}
        }
    },
    // a purchase order back to Placed from Approved (Order Detail's Un-approve), by who may change the order
    unapprove: {
        from: ["OrderApproved"],
        edit: true,
        run: ({orderId, orderPartSeqId, singlePart, purchase}) => {
            approvedOrders().requireStatus(orderId, orderPartSeqId, "OrderPlaced")
            requireNoHold(orderId, orderPartSeqId)
            call(SERVICES + "place#Order", {orderId, orderPartSeqId, requireInventory: false})
            if (singlePart && purchase) askApproval(orderId)
            return {outcome: "placed"}
        }
    },
    hold: {
        // a sent purchase order is un-sent by hold#Order first
        from: ["OrderPlaced", "OrderProcessing", "OrderApproved", "OrderSent", "OrderHold"],
        run: ({orderId, orderPartSeqId}, p) => {
            const holdTypeEnumId = text(p.holdTypeEnumId)
            if (!personHolds.includes(holdTypeEnumId)) denied("HOLD_TYPE_INVALID", "Choose a Manual, Change or Purchase hold")
            const holdComment = text(p.holdComment)
            if (!holdComment) denied("COMMENT_REQUIRED", "Give the reason for the hold")
            const out = call(SERVICES + "hold#Order", {orderId, orderPartSeqId, holdTypeEnumId, holdComment})
            return {outcome: out.alreadyHeld ? "alreadyHeld" : "held"}
        }
    },
    release: {
        from: ["OrderHold"],
        run: ({orderId, orderPartSeqId, singlePart}, p) => {
            const comment = text(p.releaseComment)
            if (!comment) denied("COMMENT_REQUIRED", "Give the reason for the release")
            // the order's own hold is let go for a part only when it is the order's one part, whose it is then
            const open = openHolds(orderId, orderPartSeqId, singlePart)
            if (!open.length) denied("NOTHING_HELD", "no hold is open on it")
            const releasable = open.filter(row => batchReleases.includes(row.holdTypeEnumId))
            const kept = open.filter(row => !batchReleases.includes(row.holdTypeEnumId)).map(row => enumText(row.holdTypeEnumId))
            if (!releasable.length)
                denied("HOLD_TYPE_DENIED", "its " + kept.join(", ") + " hold is released on the order, not from a list")
            for (const reason of releasable)
                call(SERVICES + "release#OrderHold", {orderHoldReasonId: reason.orderHoldReasonId, releaseComment: comment})
            return {outcome: "released", message: kept.length ? "its " + kept.join(", ") + " hold stays" : ""}
        }
    },
    send: {
        from: ["OrderApproved"],
        purchaseOnly: true,
        edit: true,
        // emailed to its supplier with the PDF (send#PurchaseOrder), which makes it Sent once an address is sent to; one that
        // reached nobody is refused and stays Approved
        run: ({orderId}, p) => {
            const out = call(SERVICES + "send#PurchaseOrder", {
                orderId,
                orderRevision: blank(p.orderRevision) ? null : p.orderRevision,
                operationKey: itemKey(p, orderId)
            })
            const recipients = Array.from(out.recipientResults || [])
            const failed = recipients.filter(row => row.status === "failed").map(row => row.recipient)
            if (out.statusId !== "OrderSent") denied("SEND_FAILED", "the email to " + failed.join(", ") + " did not go")
            const reached = recipients.filter(row => row.status !== "failed").map(row => row.recipient)
            return {
                outcome: "sent",
                message: "to " + reached.join(", ") + (failed.length ? "; not to " + failed.join(", ") + ", which failed" : "")
            }
        }
    },
    complete: {
        from: ["OrderApproved", "OrderSent"],
        edit: true,
        run: ({orderId, orderPartSeqId}) => {
            if (orderPartSeqId) call(SERVICES + "complete#OrderPart", {orderId, orderPartSeqId})
            else call(SERVICES + "complete#Order", {orderId})
            return {outcome: "completed"}
        }
    },
    close: {
        from: ["OrderOpen", "OrderProposed", "OrderPlaced", "OrderProcessing", "OrderApproved", "OrderHold"],
        edit: true,
        run: ({orderId, orderPartSeqId, whole}) => {
            if (orderPartSeqId && !whole) {
                // one part of several of an approved order is lines cancelled (ApprovedOrders.js)
                approvedOrders().requirePartCancel(orderId, orderPartSeqId)
                call(SERVICES + "cancel#OrderPart", {orderId, orderPartSeqId})
            } else call(SERVICES + "cancel#Order", {orderId})
            return {outcome: "closed"}
        }
    }
}
function operationOf(name) {
    const operation = operations[text(name)]
    if (!operation)
        denied("OPERATION_INVALID", "Choose approve, uncomplete, place, unapprove, hold, release, send, complete or close")
    return operation
}

// ===== apply#OrderBatchItem: one order part, checked =====
function item(p) {
    const operation = operationOf(p.operation)
    const orderId = text(p.orderId)
    const order = orderId ? one(ORDER, {orderId}) : null
    const parts = order
        ? rows(PART, {orderId}).sort((a, b) => String(a.orderPartSeqId).localeCompare(String(b.orderPartSeqId)))
        : []
    // an order of one part acts on that part
    const orderPartSeqId = text(p.orderPartSeqId) || (parts.length === 1 ? parts[0].orderPartSeqId : null)
    const part = orderPartSeqId ? parts.find(row => row.orderPartSeqId === orderPartSeqId) : null
    if (!order || !parts.length || (orderPartSeqId && !part))
        denied("ORDER_UNAVAILABLE", "Order " + (orderId || "") + " not found")
    // another organization's order answers as a missing one (hold#Order's check, for every operation)
    const refusal = purchaseOrders().holdScopeRefusal(orderId, orderPartSeqId, null)
    if (refusal) denied(codeOf(refusal) || "ORDER_UNAVAILABLE", plainText(refusal))
    if (!blank(p.orderRevision) && Number(p.orderRevision) !== revisionOf(order))
        denied("REVISION_CHANGED", "Order " + orderId + " changed; its current revision is " + revisionOf(order))
    // a sales quote not yet placed is the quote verbs' (SalesQuoteGuard.js): no batch operation acts on it
    if (ec.resource.script("component://mr-mantle/service/mantle/order/SalesQuoteGuard.js").unplacedQuote(order))
        denied("QUOTE_VERB_REQUIRED", "it is a quote: propose, send, accept or withdraw it as a quote")
    // the base of a recurring order is kept by its own verbs (SalesRecurrence.js), at its revision and with a reason; a hold of one
    // may be released
    if (order.orderPurposeEnumId === "OrpRecurringTemplate" && text(p.operation) !== "release")
        denied("RECURRING_BASE", "it is the base of a recurring order: use its Schedule, Pause or End")
    const statusId = part ? part.statusId : order.statusId
    if (!operation.from.includes(statusId)) denied("STATUS_INVALID", "it is " + statusText(statusId))
    const targets = part ? [part] : parts
    if (operation.purchaseOnly && !targets.every(isPurchasePart)) denied("NOT_PURCHASE", "not a purchase order")
    if (operation.edit) requireEdit(orderId, targets)
    const ctx = {
        orderId,
        orderPartSeqId: part ? orderPartSeqId : null,
        order,
        singlePart: parts.length === 1,
        whole: !text(p.orderPartSeqId) || parts.length === 1,
        purchase: targets.every(isPurchasePart)
    }
    const out = operation.run(ctx, p)
    const after = part ? one(PART, {orderId, orderPartSeqId}) : one(ORDER, {orderId})
    return {statusId: after.statusId, outcome: out.outcome, message: out.message || ""}
}

// ===== apply#OrderBatch =====
// "orderId", "orderId:orderPartSeqId", either with "@orderRevision": each once, in the order given
function keysOf(value) {
    const list = value == null ? [] : typeof value === "string" ? value.split(",") : Array.from(value)
    return Array.from(new Set(list.map(key => text(key)).filter(Boolean)))
}
function parseKey(key) {
    const at = key.lastIndexOf("@")
    const base = at > 0 ? key.slice(0, at) : key
    const cut = base.lastIndexOf(":")
    return {
        orderId: cut > 0 ? base.slice(0, cut) : base,
        orderPartSeqId: cut > 0 ? base.slice(cut + 1) : null,
        orderRevision: at > 0 ? key.slice(at + 1) : null
    }
}
function apply(p) {
    const name = text(p.operation)
    operationOf(name)
    const keys = keysOf(p.orderKeys)
    if (!keys.length) denied("SELECTION_REQUIRED", "Choose the orders")
    if (name === "hold" && !text(p.holdTypeEnumId)) denied("HOLD_TYPE_REQUIRED", "Choose the hold type")
    if (name === "hold" && !personHolds.includes(text(p.holdTypeEnumId)))
        denied("HOLD_TYPE_INVALID", "Choose a Manual, Change or Purchase hold")
    if (name === "hold" && !text(p.holdComment)) denied("COMMENT_REQUIRED", "Give the reason for the hold")
    if (name === "release" && !text(p.releaseComment)) denied("COMMENT_REQUIRED", "Give the reason for the release")
    const op = lib.operation(p, "OrderBatch", null, {
        operation: name,
        keys,
        holdTypeEnumId: text(p.holdTypeEnumId),
        holdComment: text(p.holdComment),
        releaseComment: text(p.releaseComment)
    })
    if (op.old) return lib.previous(op)
    const results = []
    for (const key of keys) {
        const {orderId, orderPartSeqId, orderRevision} = parseKey(key)
        const row = {key, orderId, orderPartSeqId}
        try {
            const out = probe(SERVICES + "apply#OrderBatchItem", {
                operation: name,
                orderId,
                orderPartSeqId,
                orderRevision,
                holdTypeEnumId: p.holdTypeEnumId,
                holdComment: p.holdComment,
                releaseComment: p.releaseComment,
                operationKey: p.operationKey
            })
            results.push(
                Object.assign(row, {
                    ok: true,
                    reasonCode: null,
                    message: out.message || "",
                    outcome: out.outcome,
                    statusId: out.statusId
                })
            )
        } catch (error) {
            results.push(
                Object.assign(row, {
                    ok: false,
                    reasonCode: codeOf(error),
                    message: plainText(error.message || error),
                    outcome: null
                })
            )
        }
    }
    const result = {results, successCount: results.filter(row => row.ok).length}
    lib.complete(op, ORDER, results[0]?.orderId || null, result)
    return Object.assign(result, {alreadyApplied: false})
}

const entry = {apply, item}
;({
    operations,
    // the edit permission of an order's direction, for the order's other writes (OrderNotes.js)
    requireEdit,
    requireNoHold,
    requirePersonStatus,
    execute: (op, parameters) => {
        if (!entry[op]) throw new Error("Unknown order batch operation " + op)
        return entry[op](parameters)
    }
})
