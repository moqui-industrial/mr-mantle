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
const {one, rows, denied, call, probe, reasonCode} = lib

const ORDER = "mantle.order.OrderHeader"
const PART = "mantle.order.OrderPart"
const HOLD = "mantle.order.OrderHoldReason"
const SERVICES = "mantle.order.OrderServices."

const blank = value => value == null || String(value).trim() === ""
const text = value => (blank(value) ? null : String(value).trim())
const revisionOf = order => Number(order?.orderRevision ?? 1)
const statusText = statusId => (statusId ? one("moqui.basic.StatusItem", {statusId})?.description || statusId : "")
const enumText = enumId => (enumId ? one("moqui.basic.Enumeration", {enumId})?.description || enumId : "")
// a refusal's text without its code ("STATUS_INVALID: it is Completed" is "it is Completed")
// (a probe's error text may start with the error's class, "Error: ")
const unwrapped = message => String(message ?? "").replace(/^(Error:\s*)+/, "")
const plainText = message => unwrapped(message).replace(/^[A-Z][A-Z0-9_]+:\s*/, "")
const codeOf = error => error?.reason || reasonCode({message: unwrapped(error?.message ?? error)})
const isInternal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
const isPurchasePart = part => isInternal(part.customerPartyId) && !!part.vendorPartyId && !isInternal(part.vendorPartyId)

// The edit permissions of a part by its direction: a sales part's SALES_ORDER_EDIT, a purchase part's PURCHASE_ORDER_EDIT, either
// on a part between two internal organizations.
function editPermissions(part) {
    const vendorInternal = isInternal(part.vendorPartyId),
        customerInternal = isInternal(part.customerPartyId)
    if (vendorInternal && !customerInternal) return ["SALES_ORDER_EDIT"]
    if (customerInternal && !vendorInternal) return ["PURCHASE_ORDER_EDIT"]
    return ["SALES_ORDER_EDIT", "PURCHASE_ORDER_EDIT"]
}
function requireEdit(orderId, parts) {
    for (const part of parts) {
        const permissions = editPermissions(part)
        if (!permissions.some(permission => ec.user.hasPermission(permission)))
            denied("PERMISSION_DENIED", permissions.join(" or ") + " is required to change order " + orderId)
    }
}
// The open hold reasons of the part (with the order's own, which hold every part), or of the whole order.
function openHolds(orderId, orderPartSeqId) {
    return rows(HOLD, {orderId}).filter(
        row => !row.releasedDate && (!orderPartSeqId || !row.orderPartSeqId || row.orderPartSeqId === orderPartSeqId)
    )
}

// ===== the operations: the statuses each starts from (a part's, or the order's when no part is named) and what it does =====
const operations = {
    approve: {
        from: ["OrderPlaced", "OrderProcessing", "OrderHold"],
        run: ({orderId, orderPartSeqId}) => {
            const out = call(SERVICES + "approve#Order", {orderId, orderPartSeqId})
            return out.creditHeld
                ? {outcome: "held", message: plainText(out.creditWarning) || "held for credit"}
                : {outcome: "approved", message: plainText(out.creditWarning) || ""}
        }
    },
    place: {
        from: ["OrderOpen", "OrderProposed", "OrderBeingChanged", "OrderHold"],
        edit: true,
        run: ({orderId, orderPartSeqId}) => {
            // a held part placed past its reasons would leave them open on a placed order: release it instead
            if (openHolds(orderId, orderPartSeqId).length)
                denied("ORDER_HOLD_OPEN", "Order " + orderId + " is on hold; release its hold instead")
            call(SERVICES + "place#Order", {orderId, orderPartSeqId, requireInventory: false})
            return {outcome: "placed"}
        }
    },
    hold: {
        // a sent purchase order is un-sent by hold#Order first
        from: ["OrderPlaced", "OrderProcessing", "OrderApproved", "OrderSent"],
        run: ({orderId, orderPartSeqId}, p) => {
            const out = call(SERVICES + "hold#Order", {
                orderId,
                orderPartSeqId,
                holdTypeEnumId: text(p.holdTypeEnumId),
                holdComment: text(p.holdComment)
            })
            return {outcome: out.alreadyHeld ? "alreadyHeld" : "held"}
        }
    },
    release: {
        from: ["OrderHold"],
        run: ({orderId, orderPartSeqId}, p) => {
            const comment = text(p.releaseComment)
            if (!comment) denied("COMMENT_REQUIRED", "Give the reason for the release")
            if (!openHolds(orderId, orderPartSeqId).length) denied("NOTHING_HELD", "no hold is open on it")
            // each reason read again before its release: a credit release releases the part's Credit reason itself
            let reason
            while ((reason = openHolds(orderId, orderPartSeqId)[0])) {
                if (reason.holdTypeEnumId === "OhtCredit")
                    call("mantle.account.CreditServices.release#CreditHold", {
                        orderId,
                        orderPartSeqId: reason.orderPartSeqId || null,
                        reason: comment
                    })
                else call(SERVICES + "release#OrderHold", {orderHoldReasonId: reason.orderHoldReasonId, releaseComment: comment})
                const after = one(HOLD, {orderHoldReasonId: reason.orderHoldReasonId})
                if (!after?.releasedDate) denied("HOLD_NOT_RELEASED", "its " + enumText(reason.holdTypeEnumId) + " hold stays")
            }
            return {outcome: "released"}
        }
    },
    send: {
        from: ["OrderApproved"],
        purchaseOnly: true,
        edit: true,
        run: ({orderId, orderPartSeqId}) => {
            call(SERVICES + "update#OrderStatus", {orderId, orderPartSeqId, statusId: "OrderSent"})
            return {outcome: "sent"}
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
        from: ["OrderOpen", "OrderPlaced", "OrderProcessing", "OrderApproved", "OrderHold"],
        edit: true,
        run: ({orderId, orderPartSeqId}) => {
            if (orderPartSeqId) call(SERVICES + "cancel#OrderPart", {orderId, orderPartSeqId})
            else call(SERVICES + "cancel#Order", {orderId})
            return {outcome: "closed"}
        }
    }
}
function operationOf(name) {
    const operation = operations[text(name)]
    if (!operation) denied("OPERATION_INVALID", "Choose approve, place, hold, release, send, complete or close")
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
    const statusId = part ? part.statusId : order.statusId
    if (!operation.from.includes(statusId)) denied("STATUS_INVALID", "it is " + statusText(statusId))
    const targets = part ? [part] : parts
    if (operation.purchaseOnly && !targets.every(isPurchasePart)) denied("NOT_PURCHASE", "not a purchase order")
    if (operation.edit) requireEdit(orderId, targets)
    const out = operation.run({orderId, orderPartSeqId: part ? orderPartSeqId : null}, p)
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
                releaseComment: p.releaseComment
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
    execute: (op, parameters) => {
        if (!entry[op]) throw new Error("Unknown order batch operation " + op)
        return entry[op](parameters)
    }
})
