// Internal payment writes. Callers authorize the selected book first. A payment's commercial amount
// and status belong to the movement, the method actually used by a book and its bank match to one leg.
const {find, one, denied, pick, map} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const HEADER = "mantle.account.payment.Payment",
    BOOK = HEADER + "Organization",
    LEG = HEADER + "Leg"
const ACCESS = "PaymentBookWrite"
const fields = [
    "acctgTransResultEnumId",
    "overrideGlAccountId",
    "overrideTypeGlAccountId",
    "exchangeRate",
    "exchangeRateDate",
    "exchangeRateSource",
    "exchangeRateToUomId"
]
const legFields = ["paymentMethodFileId", "paymentDepositId", "reconcileStatusId", "acctgTransId"]
const partyIsInternal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
const unavailable = () => denied("PAYMENT_UNAVAILABLE", "Choose an available payment and organization")
const fixed = () => denied("PAYMENT_LEG_FIXED", "A posted or reconciled movement cannot be reassigned")
const sameBook = (a, b) => a.organizationPartyId === b.organizationPartyId && a.direction === b.direction
const keyOf = p => ({paymentId: p.paymentId, organizationPartyId: p.organizationPartyId, direction: p.direction})
const unique = rows => (rows.length === 1 ? rows[0] : null)
function paymentRows(entity, paymentId) {
    return Array.from(find(entity, {paymentId}).useCache(false).orderBy("organizationPartyId,direction").list())
}
const forPayment = paymentId => paymentRows(BOOK, paymentId)
const legs = paymentId => paymentRows(LEG, paymentId)
function side(paymentId, organizationPartyId, direction) {
    if (organizationPartyId && direction) return one(BOOK, {paymentId, organizationPartyId, direction})
    return unique(
        forPayment(paymentId).filter(
            row =>
                (!organizationPartyId || row.organizationPartyId === organizationPartyId) &&
                (!direction || row.direction === direction)
        )
    )
}
function leg(paymentId, organizationPartyId, legRole) {
    return unique(
        legs(paymentId).filter(
            row =>
                (!organizationPartyId || row.organizationPartyId === organizationPartyId) &&
                (!legRole || row.legRole === legRole)
        )
    )
}
const requireSide = (...args) => side(...args) || unavailable()
const requireLeg = (...args) => leg(...args) || unavailable()
const reconciled = row => !!row.reconcileStatusId && row.reconcileStatusId !== "PmtrNot"
const hasMatch = paymentId => legs(paymentId).some(reconciled)
const signature = p => JSON.stringify([p.paymentLegId || null, p.paymentId, p.organizationPartyId, p.direction])
function authorized(row, action) {
    const context = ec.context.sharedMap
    const before = context[ACCESS]
    context[ACCESS] = signature(row)
    try {
        return action()
    } finally {
        context[ACCESS] = before
    }
}
function guard(row) {
    if (ec.context.sharedMap[ACCESS] !== signature(row))
        denied("PAYMENT_WORKFLOW_REQUIRED", "Use the authorized payment workflow")
}
function add(entity, p) {
    const row = ec.entity.makeValue(entity).setAll(p)
    authorized(row, () => row.create())
    return row
}
function write(row, changes) {
    authorized(row, () => row.setAll(changes).update())
    return row
}
function expected(p) {
    const {paymentId, fromPartyId, toPartyId, overrideOrgPartyId, refundForPaymentId} = p
    const entries = []
    if (partyIsInternal(fromPartyId))
        entries.push({partyId: fromPartyId, legRole: "outgoing", direction: "payable", method: p.paymentMethodId})
    if (partyIsInternal(toPartyId))
        entries.push({partyId: toPartyId, legRole: "incoming", direction: "receivable", method: p.toPaymentMethodId})
    if (overrideOrgPartyId && (!partyIsInternal(overrideOrgPartyId) || entries.length > 1)) unavailable()
    // An unassigned proposal can belong to an explicit organization before the payer or payee is known.
    if (overrideOrgPartyId && !entries.length && !["PmntProposed", "PmntCancelled"].includes(p.statusId)) unavailable()
    const original = refundForPaymentId && one(HEADER, {paymentId: refundForPaymentId})
    if (
        refundForPaymentId &&
        (!original ||
            original.paymentId === paymentId ||
            original.fromPartyId !== toPartyId ||
            original.toPartyId !== fromPartyId)
    )
        unavailable()
    return entries.map(entry => {
        const organizationPartyId = overrideOrgPartyId || entry.partyId
        const direction = original ? requireSide(original.paymentId, organizationPartyId).direction : entry.direction
        const method = entry.method && one("mantle.account.method.PaymentMethod", {paymentMethodId: entry.method})
        return {
            paymentId,
            organizationPartyId,
            direction,
            legRole: entry.legRole,
            paymentMethodId: method && method.ownerPartyId === organizationPartyId ? entry.method : null,
            amount: p.amount,
            amountUomId: p.amountUomId
        }
    })
}
const tradeKeys = ["fromPartyId", "toPartyId", "overrideOrgPartyId", "refundForPaymentId", "paymentTypeEnumId"]
const moneyKeys = ["paymentMethodId", "toPaymentMethodId", "amountUomId"]
const changed = (p, old, keys) => keys.some(k => (p[k] || null) !== (old[k] || null))
const amountChanged = (p, old) => toDecimal(p.amount ?? 0).compare(old.amount ?? 0) !== 0
const protectedLeg = row => reconciled(row) || row.acctgTransId || row.paymentMethodFileId || row.paymentDepositId
// The authorized movement can have an opposing bank leg outside the writer's active organization.
// Limit the unfiltered operation to synchronizing that same header. Never return private records.
function maintain(action) {
    const disabled = ec.artifactExecution.disableAuthz()
    try {
        action()
    } finally {
        if (!disabled) ec.artifactExecution.enableAuthz()
    }
}
function sync(p, old) {
    maintain(() => syncBooks(p, old))
}
function syncBooks(p, old) {
    const identity = !old || changed(p, old, tradeKeys)
    if (p.isGroupPayment === "Y" || old?.isGroupPayment === "Y") {
        if (old && (identity || changed(p, old, ["isGroupPayment","orderId","orderPartSeqId"]))) fixed()
        if (p.paymentTypeEnumId !== "PtInvoicePayment" || p.overrideOrgPartyId || p.refundForPaymentId || p.forInvoiceId) unavailable()
        if (!old || changed(p,old,["amountUomId"]) || amountChanged(p,old))
            ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js").checkPayment(p)
    }
    const money = !old || changed(p, old, moneyKeys) || amountChanged(p, old)
    if (!identity && !money && old.statusId === p.statusId) return
    const existing = forPayment(p.paymentId)
    if (!identity && !money && (!p.overrideOrgPartyId || existing.length)) {
        for (const row of existing) if (row.statusId !== p.statusId) write(row, {statusId: p.statusId})
        return
    }
    const planned = expected(p)
    const current = legs(p.paymentId)
    if (identity && current.some(protectedLeg)) fixed()
    for (const row of current) {
        const moved = planned.find(e => sameBook(e, row) && e.legRole === row.legRole)
        if (!moved) {
            if (protectedLeg(row)) fixed()
            authorized(row, () => row.delete())
        } else if (changed(moved, row, ["paymentMethodId", "amountUomId"]) || amountChanged(moved, row)) {
            if (protectedLeg(row)) fixed()
            write(row, pick(moved, ["paymentMethodId", "amountUomId", "amount"]))
        }
    }
    for (const row of existing) {
        if (planned.some(e => sameBook(e, row))) {
            if (row.statusId !== p.statusId) write(row, {statusId: p.statusId})
        } else if (current.some(e => sameBook(e, row))) {
            if (fields.some(k => row[k])) fixed()
            authorized(row, () => row.delete())
        }
    }
    for (const entry of planned) {
        if (!existing.some(e => sameBook(e, entry))) add(BOOK, {...keyOf(entry), statusId: p.statusId})
        if (!current.some(e => sameBook(e, entry) && e.legRole === entry.legRole))
            add(LEG, {paymentLegId: ec.entity.sequencedIdPrimary(LEG, 0, 50), ...entry, reconcileStatusId: "PmtrNot"})
    }
}
function lock(paymentId) {
    if (!paymentId) unavailable()
    return find(HEADER, {paymentId}).useCache(false).forUpdate(true).one() || unavailable()
}
// Trusted static imports initialize only the missing book data. They do not call the posting services.
function initialize(paymentId) {
    return ec.transaction.runUseOrBegin(null, "Initialize payment books", () => {
        const header = lock(paymentId)
        if (!forPayment(paymentId).length) sync(header, null)
        return forPayment(paymentId)
    })
}
// Money stays with its recipient. The other seller only has a claim on the recipient's book.
function addSeller(paymentId, organizationPartyId) {
    maintain(() => {
        const payment = lock(paymentId)
        if (payment.isGroupPayment !== "Y") unavailable()
        if (!side(paymentId, organizationPartyId, "receivable"))
            add(BOOK, {paymentId, organizationPartyId, direction:"receivable", statusId:payment.statusId})
    })
}
// Whether a shared payment's legs can still take a further capture's amount: setCapturedAmount rewrites the one leg,
// which a reconciled, deposited or filed movement refuses. Checked before the gateway is asked for the money.
function capturable(paymentId) {
    return !legs(paymentId).some(leg => reconciled(leg) || leg.paymentDepositId || leg.paymentMethodFileId)
}
function setCapturedAmount(paymentId, amount) {
    maintain(() => {
        const payment = lock(paymentId)
        if (payment.isGroupPayment !== "Y" || amount.compare(0) <= 0 || amount.compare(payment.amount) > 0) unavailable()
        for (const leg of legs(paymentId)) {
            if (!amountChanged({amount},leg)) continue
            if (reconciled(leg) || leg.paymentDepositId || leg.paymentMethodFileId) fixed()
            write(leg, {amount})
        }
    })
}
function set(p) {
    return ec.transaction.runUseOrBegin(null, "Update payment book", () => {
        lock(p.paymentId)
        const book = requireSide(p.paymentId, p.organizationPartyId, p.direction)
        return write(book, pick(p, fields))
    })
}
function setLeg(p) {
    return ec.transaction.runUseOrBegin(null, "Update payment leg", () => {
        const id = p.paymentLegId
        const paymentId = p.paymentId || (id && one(LEG, {paymentLegId: id})?.paymentId)
        lock(paymentId)
        const row = id ? one(LEG, {paymentLegId: id}) : requireLeg(paymentId, p.organizationPartyId, p.legRole)
        if (
            !row ||
            row.paymentId !== paymentId ||
            ["organizationPartyId", "direction", "legRole"].some(k => p[k] && p[k] !== row[k])
        )
            unavailable()
        if (p.reconcileStatusId != null && !["PmtrNot", "PmtrPartly", "PmtrRec"].includes(p.reconcileStatusId)) unavailable()
        if (
            p.paymentDepositId &&
            (row.legRole !== "incoming" ||
                reconciled(row) ||
                (row.paymentDepositId && row.paymentDepositId !== p.paymentDepositId))
        )
            fixed()
        if (p.paymentMethodFileId && row.paymentMethodFileId && p.paymentMethodFileId !== row.paymentMethodFileId) fixed()
        return write(row, pick(p, legFields))
    })
}
function project(payment, book) {
    if (!payment || !book || payment.paymentId !== book.paymentId) unavailable()
    const row = unique(legs(payment.paymentId).filter(r => sameBook(r, book)))
    return {
        ...map(payment),
        ...keyOf(book),
        ...pick(book, fields),
        organizationLastUpdatedStamp: book.lastUpdatedStamp,
        ...(row
            ? {
                  ...pick(row, legFields),
                  paymentLegId: row.paymentLegId,
                  legRole: row.legRole,
                  legAmount: row.amount,
                  legAmountUomId: row.amountUomId,
                  legPaymentMethodId: row.paymentMethodId,
                  legLastUpdatedStamp: row.lastUpdatedStamp
              }
            : {})
    }
}
function overrides(paymentId, organizationPartyId, direction, overrideGlAccountId, overrideTypeGlAccountId) {
    if (!overrideGlAccountId && !overrideTypeGlAccountId) return
    const target = requireSide(paymentId, organizationPartyId, direction)
    if (ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").personCall())
        ec.resource
            .script("component://mr-mantle/service/mantle/account/InvoiceWorkflowLib.js")
            .organization(target.organizationPartyId, "PAYMENT_EDIT")
    const header = lock(paymentId)
    if (!["PmntProposed", "PmntPromised", "PmntAuthorized"].includes(header.statusId)) fixed()
    const changes = keyOf(target)
    if (overrideGlAccountId) changes.overrideGlAccountId = overrideGlAccountId
    if (overrideTypeGlAccountId) changes.overrideTypeGlAccountId = overrideTypeGlAccountId
    set(changes)
}
function remove(p) {
    maintain(() => removeBooks(p))
}
function removeBooks(p) {
    const current = legs(p.paymentId)
    const books = forPayment(p.paymentId)
    if (current.some(protectedLeg) || books.some(row => row.acctgTransResultEnumId)) fixed()
    for (const row of [...current, ...books]) authorized(row, () => row.delete())
}
function pendingFile(payments, organizationPartyId, paymentMethodId) {
    if (!payments.length) return []
    const pending = find(LEG, {organizationPartyId, paymentMethodId, paymentMethodFileId: null})
        .condition(
            "paymentId",
            "in",
            Array.from(payments, row => row.paymentId)
        )
        .list()
    const ids = new Set(Array.from(pending, row => row.paymentId))
    return Array.from(payments).filter(row => ids.has(row.paymentId))
}
function assignFile(paymentId, organizationPartyId, paymentMethodId, paymentMethodFileId) {
    const header = lock(paymentId)
    const row = unique(
        legs(paymentId).filter(r => r.organizationPartyId === organizationPartyId && r.paymentMethodId === paymentMethodId)
    )
    if (!row || (row.paymentMethodFileId && row.paymentMethodFileId !== paymentMethodFileId)) unavailable()
    setLeg({paymentLegId: row.paymentLegId, paymentMethodFileId})
    return {outgoing: row.legRole === "outgoing", lastUpdatedStamp: header.lastUpdatedStamp}
}
function cancelFile(paymentLegId, paymentMethodFileId, outgoingStatusId, incomingStatusId, reset) {
    const id = one(LEG, {paymentLegId})?.paymentId
    const header = lock(id)
    const row = one(LEG, {paymentLegId})
    if (!row || row.paymentMethodFileId !== paymentMethodFileId) unavailable()
    if (reconciled(row)) fixed()
    setLeg({paymentLegId, paymentMethodFileId: null})
    if (reset && header.statusId === "PmntDelivered") {
        if (hasMatch(id)) fixed()
        header.set("statusId", row.legRole === "outgoing" ? outgoingStatusId : incomingStatusId).update()
    }
}
;({
    addSeller,
    capturable,
    setCapturedAmount,
    pendingFile,
    assignFile,
    cancelFile,
    forPayment,
    legs,
    side,
    requireSide,
    leg,
    requireLeg,
    project,
    guard,
    sync,
    initialize,
    set,
    restore: set,
    setLeg,
    hasMatch,
    overrides,
    remove
})
