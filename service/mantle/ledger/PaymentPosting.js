// The recovery key is the source, book and posting purpose. A transfer may post twice to the same
// organization, so organization alone cannot identify a posting or its bank leg.
const books = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
const bookSides = ec.resource.script("component://mr-mantle/service/mantle/ledger/BookSides.js")
const {denied, call, one, rows} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const cashTypes = ["AttPayment", "AttDisbursement", "AttReceipt", "AttIncomingPayment", "AttOutgoingPayment"]
const {unmapped} = ec.resource.script("component://mr-mantle/service/mantle/ledger/PostingGuard.js")
const conflict = () => denied("POSTING_MISMATCH", "Payment posting evidence is ambiguous or belongs to a different book")
const byRole = role => role === "outgoing" ? "AttOutgoingPayment" : "AttIncomingPayment"
const out = leg => leg.legRole === "outgoing"
const response = row => row.paymentGatewayResponseId || null
function movement(paymentId, role) {
    const book = books.movement(paymentId, null, role)
    if (!book) return null
    const {organizationPartyId, direction, overrideGlAccountId, overrideTypeGlAccountId} = book
    return {organizationPartyId, paymentMethodId: book.legPaymentMethodId, direction, overrideGlAccountId, overrideTypeGlAccountId}
}
// The settings a side of a payment posts by, whoever's: its own company's or those of a parent, which the user may have no part in
const preference = organizationPartyId =>
    ec.resource.script("component://mr-mantle/service/mantle/ledger/OrganizationPolicies.js").postingPreference(organizationPartyId)
function cash(paymentId, existing) {
    const legs = books.legs(paymentId)
    const found = {}
    const posted = new Set()
    for (const tx of existing) {
        const matches = legs.filter(leg => leg.organizationPartyId === tx.organizationPartyId && response(leg) === response(tx) &&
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
// Links the movement this posting is of: the one of its capture, or the payment's only one
function result(paymentId, existing, outgoing, incoming, captureResponseId = null) {
    for (const leg of books.legs(paymentId).filter(row => response(row) === (captureResponseId || null)))
        books.posted(leg, (out(leg) ? existing.from || outgoing : existing.to || incoming) || leg.acctgTransId || null)
}
function unlink(paymentId, transactionId) {
    for (const leg of books.legs(paymentId)) {
        if (leg.acctgTransId !== transactionId) continue
        books.setLeg({paymentLegId: leg.paymentLegId, acctgTransId: null})
    }
}

// A direct cash posting already applied to the invoice counts for that book. All other application
// postings need unapplied cash in the same book, never just a posting of the opposite party: a book
// without the cash counts as done, and gets both when the payment is posted there (BookSides.js).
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
            if (org && !found[key] && active[key] && !unapplied.includes(active[key])) conflict()
        return bookSides.follows(found, active)
    }
    return found
}
// An application's partial forward posting can be completed. Its partial reversal must first be repaired, so
// the one surviving book cannot silently become the whole application (whole: in each book that has the cash).
function requirePair(found, from, to) {
    for (const [key, organizationPartyId] of [["from", from], ["to", to]]) {
        if (!organizationPartyId || found[key]) continue
        if (call("mantle.ledger.LedgerServices.find#PartyAcctgPreference", {organizationPartyId}).partyAcctgPreference)
            denied("POSTING_INCOMPLETE", "Restore the missing book before reversing the shared posting")
    }
}
// Cash that stands in one of its two books only (BookSides.js) is reversed there. Each posting is to be of one of the payment's sides,
// and one alone of it (cash).
function checkCashReversal(paymentId, originals) {
    for (const id of new Set(Array.from(originals, tx => tx.paymentGatewayResponseId)))
        cash(paymentId, Array.from(originals).filter(tx => tx.paymentGatewayResponseId === id))
}
function checkReversal(app, originals) {
    if (app.sellerOrderId)
        return ec.resource.script("component://mr-mantle/service/mantle/ledger/GroupPosting.js").checkReversal(app, originals)
    let from, to
    if (app.paymentId) {
        const inBook = cash(app.paymentId, rows("mantle.ledger.transaction.AcctgTrans", {paymentId: app.paymentId})
            .filter(tx => cashTypes.includes(tx.acctgTransTypeEnumId) && !tx.reversedByAcctgTransId && !tx.reverseOfAcctgTransId))
        from = movement(app.paymentId, "outgoing")?.organizationPartyId
        to = movement(app.paymentId, "incoming")?.organizationPartyId
        // both sides say whose a posting is, also of a payment whose cash is reversed first, as a void does; only a book that has the
        // cash is to have the application's posting
        return requirePair(applications(app, originals, from, to), inBook.from && from, inBook.to && to)
    } else {
        const invoice = one("mantle.account.invoice.Invoice", {invoiceId: app.invoiceId})
        const scope = ec.resource.script("component://mr-mantle/service/mantle/ledger/InvoicePosting.js").books(invoice)
        from = scope.from
        to = scope.to
    }
    requirePair(applications(app, originals, from, to), from, to)
}
// After a payment's repost, of the cash postings it found (postings), of which it took out some (removed)
function reposted(payment, removed, postings) {
    const isCash = tx => cashTypes.includes(tx.acctgTransTypeEnumId)
    const taken = new Set(Array.from(removed, tx => tx.acctgTransId))
    bookSides.requireAgain(Array.from(removed).filter(isCash), rows("mantle.ledger.transaction.AcctgTrans", {paymentId: payment.paymentId})
        .filter(tx => isCash(tx) && !tx.reversedByAcctgTransId && !tx.reverseOfAcctgTransId),
        ["outgoing", "incoming"].map(role => movement(payment.paymentId, role)?.organizationPartyId))
    // a capture of a shared payment is posted at its own amount and day
    const kept = Array.from(postings).filter(tx => isCash(tx) && !taken.has(tx.acctgTransId) && !tx.paymentGatewayResponseId)
    bookSides.tellKept(kept, "Payment " + payment.paymentId,
        {date: payment.effectiveDate, amount: payment.amount, currencyUomId: payment.amountUomId},
        tx => rows("mantle.ledger.transaction.AcctgTransEntry", {acctgTransId: tx.acctgTransId, debitCreditFlag: "D"})
            .reduce((sum, row) => sum.add((tx.originalCurrencyUomId ? row.originalCurrencyAmount : row.amount) ?? 0), toDecimal(0)))
}
const isDelivered = paymentId => ["PmntDelivered", "PmntConfirmed"].includes(one("mantle.account.payment.Payment", {paymentId}).statusId)
// Whether a book that had a payment's cash is to have it again once it is unapplied: not of a payment that is no longer delivered, nor
// where the organization has no accounting settings any more
const staysPosted = (paymentId, organizationPartyId) => isDelivered(paymentId) && !!preference(organizationPartyId)
// The books whose accounts a payment's own cash posting would not find, before it is delivered: what PostingGuard.js refuseUnmapped
// refuses then
function unmappedFindings(paymentId) {
    const payment = one("mantle.account.payment.Payment", {paymentId})
    const {accounting} = ec.resource.script("component://mr-mantle/service/mantle/ledger/OrganizationPolicies.js")
    const {inBooks} = ec.resource.script("component://mr-mantle/service/mantle/party/OtherCompany.js")
    const account = (name, p) => call("mantle.ledger.PaymentAutoPostServices.get#" + name, p).glAccountId
    return [["outgoing", "Y", payment.toPartyId], ["incoming", "N", payment.fromPartyId]].flatMap(([role, isPayable, otherPartyId]) => {
        const book = movement(paymentId, role), organizationPartyId = book?.organizationPartyId
        if (!preference(organizationPartyId) || accounting(organizationPartyId).postingGuardEnabled !== "Y") return []
        const p = {organizationPartyId, otherPartyId, isPayable, asOfDate: payment.effectiveDate}
        const {paymentTypeEnumId} = payment, glAccountId = book.overrideTypeGlAccountId
        const isMapped = inBooks(organizationPartyId, () => [
            account("PaymentTypeGlAccount", {...p, paymentTypeEnumId, glAccountId, isApplied: "N"}),
            account("PaymentMethodGlAccount", {...p, paymentId})
        ].every(Boolean))
        return isMapped ? [] : [{...unmapped, organizationPartyId}]
    })
}
;({reposted, isDelivered, staysPosted, unmappedFindings, movement, preference, cash, result, unlink, applications,
    checkReversal, checkCashReversal})
