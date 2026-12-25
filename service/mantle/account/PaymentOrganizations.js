// Internal payment writes. Callers authorize the selected book first. The commercial amount and status belong to the
// payment, the way its money moves to a book, and the bank match and posting of each movement to its own leg: one for a
// payment that moves once, one for each capture of a shared payment.
const {find, one, denied, pick, map} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const HEADER = "mantle.account.payment.Payment",
    BOOK = HEADER + "Organization",
    LEG = HEADER + "Leg",
    RESPONSE = "mantle.account.method.PaymentGatewayResponse"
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
// The book whose money moves this way, with its method, whether or not it has moved yet
function movement(paymentId, organizationPartyId, legRole) {
    return unique(
        forPayment(paymentId).filter(
            row =>
                row.legRole &&
                (!organizationPartyId || row.organizationPartyId === organizationPartyId) &&
                (!legRole || row.legRole === legRole)
        )
    )
}
const requireSide = (...args) => side(...args) || unavailable()
const requireMovement = (...args) => movement(...args) || unavailable()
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
const live = p => ["PmntDelivered", "PmntConfirmed"].includes(p.statusId)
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
// A party merge moving a payment from the merged party to the survivor (PeriodGuard.js merging, set by merge#Parties alone):
// the same counterparty, so not a new trade, when only the parties changed and neither moved party has a book of its own
// (an internal organization's books are its own trade). Any other change of a party stays guarded (PAYMENT_LEG_FIXED).
function mergeMove(p, old) {
    if (!old || !ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js").merging()) return false
    if (!changed(p, old, ["fromPartyId", "toPartyId"])) return false
    if (changed(p, old, tradeKeys.filter(key => key !== "fromPartyId" && key !== "toPartyId"))) return false
    const moved = ["fromPartyId", "toPartyId"].filter(key => p[key] !== old[key]).map(key => old[key])
    return !forPayment(p.paymentId).some(row => moved.includes(row.organizationPartyId))
}
function syncBooks(p, old) {
    const identity = !old || (changed(p, old, tradeKeys) && !mergeMove(p, old))
    if (p.isGroupPayment === "Y" || old?.isGroupPayment === "Y") {
        if (old && (identity || changed(p, old, ["isGroupPayment","orderId","orderPartSeqId"]))) fixed()
        if (p.paymentTypeEnumId !== "PtInvoicePayment" || p.overrideOrgPartyId || p.refundForPaymentId || p.forInvoiceId) unavailable()
        if (!old || changed(p,old,["amountUomId"]) || amountChanged(p,old))
            ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js").checkPayment(p)
    }
    const money = !old || changed(p, old, moneyKeys) || amountChanged(p, old)
    const existing = forPayment(p.paymentId)
    // books a load made with the rules off may not say how their money moves: any later update of the payment does
    const filled = existing.some(row => row.legRole)
    if (filled && !identity && !money && old.statusId === p.statusId) return
    if (filled && !identity && !money && (!p.overrideOrgPartyId || existing.length)) {
        for (const row of existing) if (row.statusId !== p.statusId) write(row, {statusId: p.statusId})
        if (p.isGroupPayment === "Y") syncLegs(p, expected(p))
        return
    }
    const planned = expected(p)
    if (identity && legs(p.paymentId).some(protectedLeg)) fixed()
    for (const row of existing) {
        if (row.legRole && !planned.some(e => sameBook(e, row)) && fields.some(k => row[k])) fixed()
    }
    const bookOf = entry => ({statusId: p.statusId, legRole: entry.legRole, legPaymentMethodId: entry.paymentMethodId})
    for (const entry of planned) {
        const book = existing.find(e => sameBook(e, entry))
        if (!book) add(BOOK, {...keyOf(entry), ...bookOf(entry)})
        else if (changed(bookOf(entry), book, ["statusId", "legRole", "legPaymentMethodId"])) write(book, bookOf(entry))
    }
    syncLegs(p, planned)
    for (const row of existing) if (row.legRole && !planned.some(e => sameBook(e, row))) authorized(row, () => row.delete())
}
const captureRequests = paymentId =>
    Array.from(
        find(RESPONSE, {paymentId})
            .condition("paymentOperationEnumId", "in", ["PgoCapture", "PgoAuthAndCapture"])
            .useCache(false)
            .orderBy("transactionDate,paymentGatewayResponseId")
            .list()
    )
const captureRows = paymentId => captureRequests(paymentId).filter(row => row.resultSuccess === "Y")
const refusals = ["resultDeclined", "resultError", "resultNsf", "resultBadExpire", "resultBadCardNumber"]
// The captures asked for whose answer is pending or was lost, which a lookup decides (get#SinglePaymentGatewayDetails)
const openCaptures = paymentId =>
    captureRequests(paymentId).filter(
        row => row.resultSuccess !== "Y" && row.outcomeFound !== "N" && !refusals.some(key => row[key] === "Y")
    )
// Its money is what the gateway took, never the payment's amount, so a shared payment is not delivered before the lookup
function requireDecided(paymentId) {
    const sends = ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
    if (openCaptures(paymentId).length || sends.unknown(paymentId))
        denied("GROUP_CAPTURE_PENDING", "A capture of payment " + paymentId + " has no answer yet: look up its gateway details first")
}
// The movements a payment has now. Its books move once, or once for each capture of a shared payment, whose own amount no
// later change of the payment rewrites. A shared payment its gateway has not captured has none yet.
function movements(p, planned, current) {
    const captures = p.isGroupPayment === "Y" ? captureRows(p.paymentId) : []
    if (captures.length) {
        const gross = captures.reduce((sum, row) => sum.add(row.amount ?? 0), toDecimal(0))
        if (gross.compare(p.amount ?? 0) > 0) unavailable()
        return captures.flatMap(({paymentGatewayResponseId, amount, amountUomId}) =>
            planned.map(entry => ({...entry, paymentGatewayResponseId, amount, amountUomId}))
        )
    }
    if (p.isGroupPayment === "Y" && live(p)) requireDecided(p.paymentId)
    if (p.isGroupPayment === "Y" && p.paymentGatewayConfigId && !live(p) && !current.length) return []
    return planned.map(entry => ({...entry, paymentGatewayResponseId: null}))
}
function syncLegs(p, planned) {
    const current = legs(p.paymentId)
    const wanted = movements(p, planned, current)
    const same = (a, b) =>
        sameBook(a, b) &&
        a.legRole === b.legRole &&
        (a.paymentGatewayResponseId || null) === (b.paymentGatewayResponseId || null)
    for (const row of current) {
        const moved = wanted.find(e => same(e, row))
        if (!moved) {
            if (protectedLeg(row)) fixed()
            authorized(row, () => row.delete())
        } else if (changed(moved, row, ["paymentMethodId", "amountUomId"]) || amountChanged(moved, row)) {
            if (protectedLeg(row)) fixed()
            write(row, pick(moved, ["paymentMethodId", "amountUomId", "amount"]))
        }
    }
    for (const entry of wanted)
        if (!current.some(e => same(e, entry)))
            add(LEG, {paymentLegId: ec.entity.sequencedIdPrimary(LEG, 0, 50), ...entry, reconcileStatusId: "PmtrNot"})
}
// A successful capture moves money on each book of the payment. Called where it is posted.
function received(paymentId) {
    maintain(() => {
        const payment = lock(paymentId)
        if (payment.isGroupPayment !== "Y") unavailable()
        syncLegs(payment, expected(payment))
    })
}
// Whether a shared payment is being collected outside its gateway, by a bank file, a deposit or a posted receipt, so a
// capture would take the money twice.
const collectedElsewhere = paymentId => legs(paymentId).some(row => !row.paymentGatewayResponseId && protectedLeg(row))
function lock(paymentId) {
    if (!paymentId) unavailable()
    return find(HEADER, {paymentId}).useCache(false).forUpdate(true).one() || unavailable()
}
// Trusted static imports initialize only the missing book data. They do not call the posting services.
function initialize(paymentId) {
    return ec.transaction.runUseOrBegin(null, "Initialize payment books", () => {
        const header = lock(paymentId)
        if (!forPayment(paymentId).some(row => row.legRole)) sync(header, null)
        return forPayment(paymentId)
    })
}
// The posting of a payment goes to the books its money moves in. None says so when the payment was loaded with the rules off.
function requireBooks(payment) {
    if (forPayment(payment.paymentId).some(row => row.legRole) || !expected(payment).length) return
    denied("PAYMENT_BOOKS_INCOMPLETE", "The books of payment " + payment.paymentId +
        " do not say which way its money moves. Save the payment again, then post it")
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
// What the posting of a payment leaves on one of its movements (leg): its transaction, and on the movement's book the outcome.
// Who posts a payment between two of our organizations may work for only one of them, so these two rows of a party of the
// payment are written past the user's filters, as the user still. Those of any other book are held to them.
function posted(leg, acctgTransId) {
    const {paymentId, paymentLegId, organizationPartyId, direction} = leg
    const acctgTransResultEnumId = acctgTransId ? "AtrSuccess" : "AtrNoAcctgPreference"
    const record = () => {
        if (leg.acctgTransId !== acctgTransId) setLeg({paymentLegId, acctgTransId})
        if (requireSide(paymentId, organizationPartyId, direction).acctgTransResultEnumId !== acctgTransResultEnumId)
            set({paymentId, organizationPartyId, direction, acctgTransResultEnumId})
    }
    const {fromPartyId, toPartyId} = one(HEADER, {paymentId})
    if ([fromPartyId, toPartyId].includes(organizationPartyId)) maintain(record)
    else record()
}
// One book of a payment. What only a movement has (its posting, deposit, bank file) is given where the book has one
// movement; with several, reconcileStatusId says whether all, some or none of them are reconciled.
function project(payment, book) {
    if (!payment || !book || payment.paymentId !== book.paymentId) unavailable()
    const rows = legs(payment.paymentId).filter(r => sameBook(r, book))
    const row = unique(rows)
    const state = rows.every(r => r.reconcileStatusId === "PmtrRec") ? "PmtrRec" : rows.some(reconciled) ? "PmtrPartly" : "PmtrNot"
    return {
        ...map(payment),
        ...keyOf(book),
        ...pick(book, fields),
        legRole: book.legRole || null,
        legPaymentMethodId: book.legPaymentMethodId || null,
        organizationLastUpdatedStamp: book.lastUpdatedStamp,
        ...(rows.length ? {reconcileStatusId: state} : {}),
        ...(row ? {...pick(row, legFields), paymentLegId: row.paymentLegId} : {})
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
    // a capture's money has come through the gateway already
    const pending = find(LEG, {organizationPartyId, paymentMethodId, paymentMethodFileId: null, paymentGatewayResponseId: null})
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
        legs(paymentId).filter(
            r =>
                r.organizationPartyId === organizationPartyId &&
                r.paymentMethodId === paymentMethodId &&
                !r.paymentGatewayResponseId
        )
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
    captureRows,
    openCaptures,
    requireBooks,
    received,
    collectedElsewhere,
    pendingFile,
    assignFile,
    cancelFile,
    forPayment,
    legs,
    side,
    requireSide,
    movement,
    requireMovement,
    leg,
    requireLeg,
    project,
    guard,
    sync,
    initialize,
    set,
    restore: set,
    setLeg,
    posted,
    hasMatch,
    overrides,
    remove
})
