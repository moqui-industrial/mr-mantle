// The test gateway with transactions of its own (PaymentTestServices.xml ledger#*), for a spec that compares what a gateway
// holds and took with the books. They are in a cache of the server, not in the database: a rollback of the caller leaves them, and
// a worker's call finds them, as at a real one.
//
// A spec reads and writes its state with load and save:
// - tx: the authorizations {ref, key, gw, kind: "auth", paymentId, amount, state, captured, refunded, captures} and the refunds
//   (kind "refund"); told, the reference a lookup answers in place of its own. An authorization is review, authorized, captured, voided, expired or declined.
// - mode: how each operation answers, by its name (authorize, capture, release, refund, details): "ok", or
//   decline, error                    refused
//   held, lostHeld                    an authorization under review, its answer given or lost
//   lostDone, lostNot                 done or not, its answer lost
//   throwAfter, throwBefore, silent   done, not done or done, and the adapter throws or says nothing
//   dup                               refused as a duplicate, with the reference of another transaction
//   and of a lookup, fail (it throws), nothing (it cannot tell) and noAmount (it does not say how much was taken).
// - failRefs: the references of the transactions whose lookup throws.
// - log: every operation asked for.
const STATE = "mantle.testGateway"
const R = "mantle.account.method.PaymentGatewayResponse"
const PAYMENT = "mantle.account.payment.Payment"
const load = () =>
    Object.assign({tx: [], next: 1, mode: {}, failRefs: [], log: []}, JSON.parse(ec.cache.getCache(STATE).get("state") || "{}"))
const save = state => ec.cache.getCache(STATE).put("state", JSON.stringify(state))
// One operation at a time reads and writes the state
function alone(work) {
    const cache = ec.cache.getCache(STATE)
    const until = Date.now() + 5000
    while (!cache.putIfAbsent("busy", "Y") && Date.now() < until);
    try {
        return work()
    } finally {
        cache.remove("busy")
    }
}
const number = value => (value == null ? null : Number(String(value)))
const paymentOf = paymentId => ec.entity.find(PAYMENT).condition({paymentId}).useCache(false).disableAuthz().one()
const enumIds = {authorize: "PgoAuthorize", capture: "PgoCapture", release: "PgoRelease", refund: "PgoRefund"}
const nothingDone = ["decline", "error", "lostNot", "throwBefore", "dup"]

function answer(p, operation, values) {
    const payment = paymentOf(p.paymentId)
    const flags = ["Success", "Declined", "Error", "Nsf", "BadExpire", "BadCardNumber", "Unknown"]
    return ec.service
        .sync()
        .name("create#" + R)
        .disableAuthz()
        .parameters({
            paymentGatewayConfigId: p.paymentGatewayConfigId,
            paymentOperationEnumId: enumIds[operation],
            paymentId: p.paymentId,
            refundPaymentId: p.refundPaymentId || null,
            paymentMethodId: payment.paymentMethodId,
            amount: p.amount ?? payment.amount,
            amountUomId: payment.amountUomId,
            transactionDate: ec.user.nowTimestamp,
            idempotencyKey: p.idempotencyKey,
            operationKey: p.operationKey,
            ...Object.fromEntries(flags.map(flag => ["result" + flag, "N"])),
            ...values
        })
        .call()
}
// What the operation does to the state: {tx, refused}.
function perform(state, operation, p, mode) {
    const {paymentId, idempotencyKey: key, paymentGatewayConfigId: gw} = p
    const payment = paymentOf(paymentId)
    const amount = number(p.amount ?? payment.amount)
    const add = values => {
        const tx = Object.assign({ref: "G" + state.next++, key, gw, paymentId, amount}, values)
        state.tx.push(tx)
        return {tx}
    }
    if (operation === "authorize")
        return add({
            kind: "auth",
            state: ["held", "lostHeld"].includes(mode) ? "review" : "authorized",
            captured: 0,
            refunded: 0,
            captures: 0
        })
    const tx = state.tx.find(row => row.ref === payment.paymentRefNum && row.gw === gw)
    if (operation === "capture") {
        if (tx?.state !== "authorized") return {refused: "not capturable " + tx?.state}
        Object.assign(tx, {state: "captured", captured: Math.min(amount, tx.amount), captures: tx.captures + 1})
        return {tx}
    }
    if (operation === "release") {
        if (!["authorized", "review"].includes(tx?.state)) return {refused: "not voidable " + tx?.state}
        tx.state = "voided"
        return {tx}
    }
    if (tx?.state !== "captured" || tx.refunded + amount > tx.captured) return {refused: "not refundable " + tx?.state}
    tx.refunded += amount
    return add({kind: "refund", state: "refunded"})
}
function run(operation, p) {
    const {state, mode, tx, refused} = alone(() => {
        const state = load()
        const mode = state.mode[operation] || "ok"
        state.log.push([operation, mode, p.paymentId, p.idempotencyKey].join(" "))
        // the same key again is the same operation
        const before = state.tx.find(row => row.key === p.idempotencyKey && row.gw === p.paymentGatewayConfigId)
        const done = before ? {tx: before} : nothingDone.includes(mode) ? {} : perform(state, operation, p, mode)
        save(state)
        return {state, mode, ...done}
    })
    if (mode.startsWith("throw")) throw new Error("TEST_GATEWAY: the adapter threw")
    if (mode === "silent") return {}
    if (mode.startsWith("lost")) return answer(p, operation, {resultUnknown: "Y", reasonCode: "TIMEOUT"})
    if (mode === "dup") return answer(p, operation, {resultUnknown: "Y", reasonCode: "DUPLICATE", referenceNum: "GOTHER"})
    if (mode === "decline") return answer(p, operation, {resultDeclined: "Y", referenceNum: "D" + state.next})
    if (mode === "error" || refused) return answer(p, operation, {resultError: "Y", reasonMessage: refused || "error"})
    if (mode === "held") return answer(p, operation, {referenceNum: tx.ref})
    const approvalCode = operation === "authorize" ? "AP" + tx.ref : null
    return answer(p, operation, {resultSuccess: "Y", referenceNum: tx.ref, approvalCode})
}
const statusOf = {
    authorized: "PmntAuthorized",
    captured: "PmntDelivered",
    declined: "PmntDeclined",
    expired: "PmntPromised",
    refunded: "PmntDelivered"
}
// A lookup, as the real adapters answer it (get#PaymentGatewayDetails).
function details(p) {
    const {paymentId, idempotencyKey, referenceNum, paymentOperationEnumId, paymentGatewayConfigId: gw} = p
    const {state, mode} = alone(() => {
        const state = load()
        const mode = state.mode.details || "ok"
        state.log.push(["details", mode, paymentId, idempotencyKey || "", referenceNum || ""].join(" "))
        save(state)
        return {state, mode}
    })
    if (mode === "fail" || state.failRefs.includes(referenceNum)) throw new Error("TEST_GATEWAY: the lookup failed")
    if (mode === "nothing") return {}
    const payment = paymentOf(paymentId)
    const voided =
        {PmntAuthorized: "PmntVoid", PmntPromised: "PmntDeclined", PmntDeclined: "PmntDeclined"}[payment.statusId] || null
    const told = tx => ({
        operationFound: true,
        operationEnded: ["voided", "expired", "declined"].includes(tx.state),
        gatewayStatusId: tx.state === "voided" ? voided : statusOf[tx.state] || null,
        referenceNum: tx.told || tx.ref,
        approvalCode: tx.kind === "auth" ? "AP" + tx.ref : null,
        capturedAmount: tx.state === "captured" && mode !== "noAmount" ? tx.captured : null
    })
    const own = state.tx.find(row => row.ref === payment.paymentRefNum && row.gw === gw)
    if (!idempotencyKey) return own ? told(own) : {}
    if (["PgoCapture", "PgoRelease"].includes(paymentOperationEnumId)) {
        if (!own) return {}
        if (paymentOperationEnumId === "PgoCapture" && own.state === "captured") return told(own)
        if (paymentOperationEnumId === "PgoRelease" && own.state === "voided")
            return {operationFound: true, gatewayStatusId: "PmntPromised"}
        if (["expired", "voided"].includes(own.state))
            return {operationFound: false, gatewayStatusId: own.state === "expired" ? "PmntPromised" : voided}
        return own.state === "authorized" ? {operationFound: false, gatewayStatusId: payment.statusId} : {}
    }
    const found = state.tx.find(row => (referenceNum ? row.ref === referenceNum : row.key === idempotencyKey && row.gw === gw))
    if (found) return told(found)
    return {operationFound: false, gatewayStatusId: paymentOperationEnumId === "PgoRefund" ? "PmntCancelled" : payment.statusId}
}
;({run, details, load, save})
