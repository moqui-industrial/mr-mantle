// A capture is cash once per successful response and bank leg. Applying it to a sibling
// creates a liability at the collecting seller and a receivable at the invoicing seller.
const {call, denied, one, find} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const books = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
const txEntity = "mantle.ledger.transaction.AcctgTrans"
const payEntity = "mantle.account.payment.Payment"
const ledger = "mantle.ledger.LedgerServices."
const auto = "mantle.ledger.PaymentAutoPostServices."
const mismatch = () => denied("POSTING_MISMATCH", "Check the shared payment, capture and all affected books")
const captured = p => ec.resource.script("component://mr-mantle/service/mantle/account/GroupCapture.js").captured(p.paymentId)
const posting = (work, action) =>
    ec.resource.script("component://mr-mantle/service/mantle/account/GroupPayment.js").within({step: "post", ...work}, action)
const active = criteria =>
    find(txEntity, criteria)
        .condition("reversedByAcctgTransId", "is-null", null)
        .condition("reverseOfAcctgTransId", "is-null", null)
        .useCache(false)
        .forUpdate(true)

function postCapture(paymentId, paymentGatewayResponseId) {
    if (!paymentGatewayResponseId) mismatch()
    return ec.transaction.runUseOrBegin(null, "Post group payment capture", () => {
        posting({paymentId, paymentGatewayResponseId}, () =>
            call(auto + "post#Payment", {paymentId, captureResponseId: paymentGatewayResponseId})
        )
        call("mantle.account.PaymentServices.update#PaymentTotals", {paymentId})
    })
}
// post#Payment locks the payment before reading the receipts. Delivery replays the set,
// including a partially imported pair, and never posts the face amount again.
function resolve(payment, id) {
    if (payment.isGroupPayment !== "Y") {
        if (id) mismatch()
        return {amount: payment.amount}
    }
    const paymentId = payment.paymentId
    const receipts = books.captureRows(paymentId)
    if (!id && !receipts.length) {
        if (!["PmntDelivered", "PmntConfirmed"].includes(payment.statusId)) return {skip: true}
        if (
            payment.paymentGatewayConfigId &&
            one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: payment.paymentGatewayConfigId})
                ?.supportsMultipleCaptures === "Y"
        )
            denied("GROUP_CAPTURE_REQUIRED", "A shared gateway payment requires successful capture evidence")
        return {amount: payment.amount}
    }
    if (!id) {
        for (const r of receipts) postCapture(paymentId, r.paymentGatewayResponseId)
        return {skip: true}
    }
    const r = receipts.find(row => row.paymentGatewayResponseId === id)
    if (
        !r ||
        !["PmntAuthorized", "PmntPromised", "PmntDelivered", "PmntConfirmed"].includes(payment.statusId) ||
        r.amountUomId !== payment.amountUomId ||
        toDecimal(r.amount ?? 0).compare(0) <= 0
    )
        mismatch()
    const gross = captured(payment)
    if (["PmntDelivered", "PmntConfirmed"].includes(payment.statusId) && !gross.eq(payment.amount)) mismatch()
    books.received(paymentId)
    return {amount: r.amount, transactionDate: r.transactionDate || ec.user.nowTimestamp}
}
function plan(app) {
    const payment = one(payEntity, {paymentId: app.paymentId})
    const invoice = one("mantle.account.invoice.Invoice", {invoiceId: app.invoiceId})
    const owner = payment.toPartyId,
        seller = app.sellerOrganizationPartyId,
        customer = payment.fromPartyId
    if (
        !seller ||
        seller !== invoice.fromPartyId ||
        customer !== invoice.toPartyId ||
        !ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js").sameGroup(payment, app.sellerOrderId)
    )
        mismatch()
    const sides = [
        {
            org: owner,
            other: owner === seller ? customer : seller,
            first: "cash",
            second: owner === seller ? "invoice" : "GatDueToOrg"
        }
    ]
    if (owner !== seller) sides.push({org: seller, other: owner, first: "GatDueFromOrg", second: "invoice"})
    if (books.movement(app.paymentId, customer, "outgoing"))
        sides.push({org: customer, other: seller, first: "cash", second: "invoice", payable: true})
    for (const side of sides) side.kind = side.payable ? "AttOutgoingPaymentAp" : "AttIncomingPaymentAp"
    return {sides, payment, invoice}
}
function remaining(app, existing, sides) {
    const pending = sides.slice()
    for (const tx of existing) {
        const i = pending.findIndex(s => s.org === tx.organizationPartyId && s.kind === tx.acctgTransTypeEnumId)
        if (
            i < 0 ||
            tx.paymentId !== app.paymentId ||
            tx.isPosted !== "Y" ||
            (tx.invoiceId || null) !== (pending[i].second === "invoice" ? app.invoiceId : null)
        )
            mismatch()
        pending.splice(i, 1)
    }
    return pending
}
function checkReversal(app, originals) {
    if (remaining(app, originals, plan(app).sides).length)
        denied("POSTING_INCOMPLETE", "Restore all affected books before reversing this application")
}
function account(role, side, payment, invoice, asOfDate) {
    const organizationPartyId = side.org,
        isPayable = side.payable ? "Y" : "N"
    if (role === "cash") {
        const book = books.requireMovement(payment.paymentId, side.org, side.payable ? "outgoing" : "incoming")
        const posted = books
            .legs(payment.paymentId)
            .filter(leg => leg.organizationPartyId === side.org && leg.direction === book.direction && leg.acctgTransId)
        if (!posted.some(leg => active({acctgTransId: leg.acctgTransId}).condition("isPosted", "Y").list().length)) mismatch()
        return call(auto + "get#PaymentTypeGlAccount", {
            organizationPartyId,
            isPayable,
            isApplied: "N",
            paymentTypeEnumId: payment.paymentTypeEnumId,
            otherPartyId: side.payable ? payment.toPartyId : payment.fromPartyId,
            glAccountId: book.overrideTypeGlAccountId,
            asOfDate
        })
    }
    if (role === "invoice")
        return call("mantle.ledger.InvoiceAutoPostServices.get#InvoiceTypeTransType", {
            organizationPartyId,
            isPayable,
            invoiceTypeEnumId: invoice.invoiceTypeEnumId,
            asOfDate
        })
    const query = {organizationPartyId, glAccountTypeEnumId: role}
    return {...query, glAccountId: call(ledger + "get#DefaultGlAccountByType", {...query, asOfDate}).glAccountId}
}
function postApplication(app) {
    const {paymentId, invoiceId, paymentApplicationId, amountApplied} = app
    const {sides, payment, invoice} = plan(app)
    books.addSeller(paymentId, app.sellerOrganizationPartyId)
    const pending = remaining(app, active({paymentApplicationId}).list(), sides)
    const transactionDate = app.appliedDate || payment.effectiveDate
    const postSide = side => {
        const organizationPartyId = side.org
        const {acctgTransId} = call(ledger + "create#AcctgTrans", {
            acctgTransTypeEnumId: side.kind,
            organizationPartyId,
            otherPartyId: side.other,
            paymentId,
            paymentApplicationId,
            invoiceId: side.second === "invoice" ? invoiceId : null,
            amountUomId: payment.amountUomId,
            transactionDate
        })
        for (const role of [side.first, side.second]) {
            const {glAccountId, glAccountTypeEnumId} = account(role, side, payment, invoice, transactionDate)
            if (!glAccountId) mismatch()
            call(ledger + "create#AcctgTransEntry", {
                acctgTransId,
                amount: amountApplied,
                glAccountId,
                glAccountTypeEnumId,
                debitCreditFlag: (role === side.first) !== !!side.payable ? "D" : "C"
            })
        }
        const conversion = ec.resource
            .script("component://mr-mantle/service/mantle/ledger/Currencies.js")
            .execute("convertApplication", {acctgTransId})
        if (conversion.missing) denied(conversion.code, conversion.message)
        posting({paymentId, paymentApplicationId}, () => call(ledger + "post#AcctgTrans", {acctgTransId}))
        if (one(txEntity, {acctgTransId}).isPosted !== "Y") mismatch()
        books.set({
            paymentId,
            organizationPartyId,
            direction: side.payable ? "payable" : "receivable",
            acctgTransResultEnumId: "AtrSuccess"
        })
    }
    // each seller's posting is in its own books, whichever of them the user works for
    const {inBooks, inOrder} = ec.resource.script("component://mr-mantle/service/mantle/party/OtherCompany.js")
    for (const side of inOrder(pending.map(side => ({...side, organizationPartyId: side.org})))) inBooks(side.org, () => postSide(side))
    if (app.acctgTransResultEnumId !== "AtrSuccess") app.set("acctgTransResultEnumId", "AtrSuccess").update()
}
;({captured, postCapture, resolve, postApplication, checkReversal})
