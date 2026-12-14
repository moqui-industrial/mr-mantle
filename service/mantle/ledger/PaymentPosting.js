// The recovery key is the source, book and posting purpose. A transfer may post twice to the same
// organization, so organization alone cannot identify a posting or its bank leg.
const books = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
const {denied, call, one} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const cashTypes = ["AttPayment", "AttDisbursement", "AttReceipt", "AttIncomingPayment", "AttOutgoingPayment"]
const conflict = () => denied("POSTING_MISMATCH", "Payment posting evidence is ambiguous or belongs to a different book")
const byRole = role => role === "outgoing" ? "AttOutgoingPayment" : "AttIncomingPayment"
const out = leg => leg.legRole === "outgoing"
function movement(paymentId, role) {
    const leg = books.leg(paymentId, null, role)
    if (!leg) return null
    const {organizationPartyId, direction} = leg
    const book = books.requireSide(paymentId, organizationPartyId, direction)
    return {organizationPartyId, paymentMethodId: leg.paymentMethodId, direction,
        overrideGlAccountId: book.overrideGlAccountId, overrideTypeGlAccountId: book.overrideTypeGlAccountId}
}
function link(leg, acctgTransId) {
    if (leg.acctgTransId !== acctgTransId)
        books.setLeg({paymentLegId: leg.paymentLegId, acctgTransId})
    const {organizationPartyId, direction, paymentId} = leg
    const acctgTransResultEnumId = acctgTransId ? "AtrSuccess" : "AtrNoAcctgPreference"
    if (books.requireSide(paymentId, organizationPartyId, direction).acctgTransResultEnumId !== acctgTransResultEnumId)
        books.set({paymentId, organizationPartyId, direction, acctgTransResultEnumId})
}
function cash(paymentId, existing) {
    const legs = books.legs(paymentId)
    const found = {}
    const posted = new Set()
    for (const tx of existing) {
        const matches = legs.filter(leg => leg.organizationPartyId === tx.organizationPartyId &&
            (byRole(leg.legRole) === tx.acctgTransTypeEnumId ||
             (["AttPayment","AttReceipt","AttDisbursement"].includes(tx.acctgTransTypeEnumId) &&
              (tx.acctgTransTypeEnumId === "AttPayment" || out(leg) === (tx.acctgTransTypeEnumId === "AttDisbursement")))))
        if (matches.length !== 1) conflict()
        const leg = matches[0]
        const key = out(leg) ? "from" : "to"
        const reference = key + ":" + (tx.paymentGatewayResponseId || "")
        if (posted.has(reference) || (found[key] && (!tx.paymentGatewayResponseId || posted.has(key + ":")))) conflict()
        posted.add(reference)
        found[key] ||= tx.acctgTransId
    }
    return found
}
function result(paymentId, existing, outgoing, incoming) {
    for (const leg of books.legs(paymentId))
        link(leg, leg.acctgTransId || (out(leg) ? existing.from || outgoing : existing.to || incoming) || null)
}
function unlink(paymentId, transactionId) {
    for (const leg of books.legs(paymentId)) {
        if (leg.acctgTransId !== transactionId) continue
        books.setLeg({paymentLegId: leg.paymentLegId, acctgTransId: null})
    }
}

// A direct cash posting already applied to the invoice counts for that book. All other application
// postings need unapplied cash in the same book, never just a posting of the opposite party.
function applications(app, existing, from, to, paymentTrans, unapplied) {
    const found = {}
    const expected = app.paymentId && app.invoiceId ? ["AttOutgoingPaymentAp", "AttIncomingPaymentAp"]
        : [app.paymentId ? "AttPaymentInOutAppl" : "AttInvoiceInOutAppl"]
    const sides = [["from", from, expected[0]], ["to", to, expected[1] || expected[0]]]
    for (const tx of existing) {
        const type = tx.acctgTransTypeEnumId
        const candidates = sides.filter(([key, org, kind]) => org === tx.organizationPartyId &&
            (kind === type || ["AttPaymentApplied", "AttPaymentAdjust"].includes(type) ||
                (cashTypes.includes(type) && (type === (key === "from" ? "AttOutgoingPayment" : "AttIncomingPayment") ||
                    ["AttPayment","AttDisbursement","AttReceipt"].includes(type)))))
        if (candidates.length !== 1 || found[candidates[0][0]]) conflict()
        found[candidates[0][0]] = true
    }
    if (app.paymentId && unapplied) {
        const active = cash(app.paymentId, paymentTrans)
        for (const [key, org] of sides)
            if (org && !found[key] && !unapplied.includes(active[key])) conflict()
    }
    return found
}
// Partial forward posting can be completed. A partial reversal must first be repaired, so
// the one surviving book cannot silently become the whole application. Which books post is read on the posting's date.
function requirePair(found, from, to, asOfDate) {
    for (const [key, organizationPartyId] of [["from", from], ["to", to]]) {
        if (!organizationPartyId || found[key]) continue
        if (call("mantle.ledger.LedgerServices.find#PartyAcctgPreference", {organizationPartyId, asOfDate}).partyAcctgPreference)
            denied("POSTING_INCOMPLETE", "Restore the missing book before reversing the shared posting")
    }
}
function checkCashReversal(paymentId, originals) {
    for (const id of new Set(Array.from(originals, tx => tx.paymentGatewayResponseId))) {
        const captures = Array.from(originals).filter(tx => tx.paymentGatewayResponseId === id)
        requirePair(cash(paymentId, captures), movement(paymentId, "outgoing")?.organizationPartyId,
            movement(paymentId, "incoming")?.organizationPartyId, captures[0].transactionDate)
    }
}
function checkReversal(app, originals) {
    if (app.sellerOrderId)
        return ec.resource.script("component://mr-mantle/service/mantle/ledger/GroupPosting.js").checkReversal(app, originals)
    let from, to
    if (app.paymentId) {
        from = movement(app.paymentId, "outgoing")?.organizationPartyId
        to = movement(app.paymentId, "incoming")?.organizationPartyId
    } else {
        const invoice = one("mantle.account.invoice.Invoice", {invoiceId: app.invoiceId})
        const scope = ec.resource.script("component://mr-mantle/service/mantle/ledger/InvoicePosting.js").books(invoice)
        from = scope.from
        to = scope.to
    }
    requirePair(applications(app, originals, from, to), from, to, originals[0].transactionDate)
}
;({movement, cash, result, unlink, applications, checkReversal, checkCashReversal})
