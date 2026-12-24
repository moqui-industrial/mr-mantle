// The payments of a sales order and its invoices.
//
// This applies money a customer has paid on a sales order to that order's own issued, undisputed receivables; and as an invoice is
// issued it says which authorized payments are charged for it: those of the invoice's part, then those of live parts that have
// money over (offers, which GroupPayment.js applyOffers asks).
//
// - The receivables (receivable): invoices that bill this order alone, issued by our organization to a customer outside it, unpaid,
//   not disputed and not on hold. A supplier's order has none, so nothing of one is applied, charged or sent.
// - The money: a payment of the order by that customer to that organization, taken. Not one shared by a seller group, nor what its
//   gateway gave back or its refunds will take, one whose record was lost too.
// - Money that waits (aside) is applied to nothing here, but no other payment is charged for what it covers (waitsFor): taken money
//   whose posting is in the error journal, or that a person took off an invoice, until a person applies it again
//   (PaymentApplication.takenOffByUserId), or that another payer gave for the part; and a payment its gateway may have taken, as its
//   answer is not known or it has not decided.
// - A payment made for an invoice (forInvoiceId) pays that one alone until it is paid or cancelled.
// - A part's payments pay its own invoices and keep what it has still to bill and owes. What is over pays the other invoices. What is
//   authorized for a cancelled part is never charged; Accounting releases it, as a cancelled order's.
// - settleLater is called by what changes either side: an invoice issued, cancelled or no longer disputed, a payment taken or ended, a
//   refund called off, a part cancelled or lowered. settle runs as soon as that is committed, as the system and each application
//   in a transaction of its own. So it never fails, holds up or locks what set it off, nor waits on a gateway: an application that
//   cannot be made is logged and the money stays, which the order's page says. One another change is in the way of is tried
//   again, and then by a worker. It charges nothing.
// hemp: mr-mantle:process/InvoiceShipment
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, call} = lib
const {rowsIn, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {openStatuses} = ec.resource.script("component://mr-mantle/service/mantle/ledger/InvoiceBalances.js")
const {lineTotal} = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
const guard = () => ec.resource.script("component://mr-mantle/service/mantle/ledger/PostingGuard.js")
const gateways = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
const INVOICE = "mantle.account.invoice.Invoice",
    PAYMENT = "mantle.account.payment.Payment",
    SEND = "mantle.account.method.PaymentGatewaySend",
    ANSWER = "mantle.account.method.PaymentGatewayResponse",
    BILLING = "mantle.order.OrderItemBilling",
    SETTLE = "mantle.account.PaymentServices.settle#OrderPayments"
const zero = toDecimal(0)
const min = (a, b) => (a.compare(b) < 0 ? a : b)
const above = value => (value.compare(0) > 0 ? value : zero)
const sum = (list, value) => list.reduce((total, row) => total.add(value(row) ?? 0), zero)
const taken = p => ["PmntDelivered", "PmntConfirmed"].includes(p.statusId)
const ended = part => ["OrderCancelled", "OrderRejected"].includes(part.statusId)

// ===== what an order has =====
// Those of the payments taken whose posting waits in the error journal
const unposted = paymentIds =>
    new Set(
        paymentIds.length
            ? Array.from(
                  find("mantle.ledger.transaction.AcctgTrans")
                      .condition("paymentId", "in", paymentIds)
                      .condition("acctgTransTypeEnumId", "in", guard().cashTypes)
                      .condition("isPosted", "not-equals", "Y")
                      .condition("postingFailureCode", "is-not-null", null)
                      .list(),
                  row => row.paymentId
              )
            : []
    )
// What payments taken have, by id: what is applied to nothing, less what was given back or will be. aside: why it is not used now.
function moneyOf(payments) {
    const ids = payments.map(p => p.paymentId)
    const waiting = unposted(ids)
    const off = new Set(
        rowsIn(PAYMENT + "Application", "paymentId", ids)
            .filter(row => row.takenOffByUserId)
            .map(row => row.paymentId)
    )
    // a refund paid out is off its payment once it is applied to it
    const refunds = rowsIn(PAYMENT, "refundForPaymentId", ids).filter(
        p => !["PmntCancelled", "PmntVoid", "PmntDeclined"].includes(p.statusId) && !(taken(p) && p.forInvoiceId)
    )
    const sent = new Set(rowsIn(SEND, "paymentId", ids).map(row => row.paymentId))
    const voided = new Set(
        rowsIn(ANSWER, "paymentId", ids)
            .filter(row => row.voidedThereDate)
            .map(row => row.paymentId)
    )
    return new Map(
        payments.map(p => {
            const {paymentId} = p
            const back = sum(
                refunds.filter(row => row.refundForPaymentId === paymentId),
                row => (taken(row) ? row.unappliedTotal : row.amount)
            ).add(sent.has(paymentId) ? gateways().lostRefundTotal(paymentId) : 0)
            const gone = voided.has(paymentId) && gateways().voidedThere(p)
            const money = gone ? zero : above(toDecimal(p.unappliedTotal ?? p.amount ?? 0).subtract(back))
            return [paymentId, {money, aside: waiting.has(paymentId) ? "posting" : off.has(paymentId) ? "takenOff" : null}]
        })
    )
}
// Its parts, payments and live invoices, read at once: a large order is settled as each of its parts is invoiced.
function read(orderId) {
    const order = one("mantle.order.OrderHeader", {orderId})
    if (!order) return null
    const payments = rows(PAYMENT, {orderId})
        .filter(p => p.isGroupPayment !== "Y" && !p.refundForPaymentId && p.paymentTypeEnumId === "PtInvoicePayment")
        .sort((a, b) => a.paymentId.localeCompare(b.paymentId))
    const paymentIds = payments.map(p => p.paymentId)
    const billings = rows(BILLING, {orderId}).filter(row => row.invoiceId)
    const billedIds = unique(billings.map(row => row.invoiceId))
    const invoiceIds = unique([...billedIds, ...payments.map(p => p.forInvoiceId)]).sort()
    const invoices = new Map(
        rowsIn(INVOICE, "invoiceId", invoiceIds)
            .filter(row => row.statusId !== "InvoiceCancelled")
            .map(row => [row.invoiceId, row])
    )
    const items = rows("mantle.order.OrderItem", {orderId})
    const partOf = new Map(items.map(item => [item.orderItemSeqId, item.orderPartSeqId]))
    const moneys = moneyOf(payments)
    return {
        orderId,
        currencyUomId: order.currencyUomId,
        parts: rows("mantle.order.OrderPart", {orderId}).sort((a, b) => a.orderPartSeqId.localeCompare(b.orderPartSeqId)),
        payments: payments.map(p => {
            const {money, aside} = moneys.get(p.paymentId)
            return {
                payment: p,
                paymentId: p.paymentId,
                orderPartSeqId: p.orderPartSeqId,
                taken: taken(p),
                // what of it may be used now, what waits and why, and what it is made for while that is owed
                money: aside ? zero : money,
                waiting: aside ? money : zero,
                aside,
                forInvoiceId: p.forInvoiceId
            }
        }),
        items,
        billings: billings.filter(row => invoices.has(row.invoiceId)),
        invoices,
        partsOf: invoiceId =>
            unique(billings.filter(row => row.invoiceId === invoiceId).map(row => partOf.get(row.orderItemSeqId))),
        books: rowsIn(INVOICE + "Organization", "invoiceId", billedIds),
        elsewhere: new Set(
            rowsIn(BILLING, "invoiceId", billedIds)
                .filter(row => row.orderId !== orderId)
                .map(row => row.invoiceId)
        ),
        held: new Set(
            rowsIn(INVOICE + "Hold", "invoiceId", billedIds)
                .filter(row => !row.releasedDate)
                .map(row => row.invoiceId)
        )
    }
}
const owed = invoice => (invoice ? toDecimal(invoice.unpaidTotal ?? 0) : zero)
// The invoice a payment is made for, while that is owed
const madeFor = (state, p) => (owed(state.invoices.get(p.forInvoiceId)).compare(0) > 0 ? p.forInvoiceId : null)
// The customer's invoice of our organization that bills the order, whatever its state
function saleOf(state, invoiceId) {
    const books = state.books.filter(row => row.invoiceId === invoiceId)
    return books.length === 1 && books[0].direction === "receivable" && !state.elsewhere.has(invoiceId) ? books[0] : null
}
function receivable(state, invoiceId) {
    const book = saleOf(state, invoiceId)
    const invoice = state.invoices.get(invoiceId)
    return (
        !!book &&
        !!invoice &&
        openStatuses.includes(book.statusId) &&
        !invoice.disputedDate &&
        !state.held.has(invoiceId) &&
        owed(invoice).compare(0) > 0
    )
}
const between = ({payment}, invoice) =>
    payment.fromPartyId === invoice.toPartyId &&
    payment.toPartyId === invoice.fromPartyId &&
    payment.amountUomId === invoice.currencyUomId

// ===== what a part has over =====
// What a part has still to bill, and what is unpaid of the live invoices that bill it, drafts and disputed ones too.
function needOf(state, part) {
    const items = state.items.filter(item => item.orderPartSeqId === part.orderPartSeqId)
    const ids = new Set(items.map(item => item.orderItemSeqId))
    const billings = state.billings.filter(row => ids.has(row.orderItemSeqId))
    const unbilled = item => {
        const total = toDecimal(lineTotal(item, state.currencyUomId))
        const own = billings.filter(row => row.orderItemSeqId === item.orderItemSeqId)
        if (!own.length) return total
        const quantity = toDecimal(item.quantity ?? 1)
        // a product line by its quantity; shipping, tax and the like by what each invoice took of them
        if (item.productId && !quantity.isZero())
            return total.subtract(total.multiply(sum(own, row => row.quantity)).divide(quantity, 6, "HALF_UP"))
        return total.subtract(sum(own, row => toDecimal(row.quantity ?? 1).multiply(row.amount ?? 0)))
    }
    return (ended(part) ? zero : above(sum(items, unbilled))).add(
        sum(unique(billings.map(row => row.invoiceId)), invoiceId => owed(state.invoices.get(invoiceId)))
    )
}
// What a part's payments have beyond its need, those made for an invoice of it counted there.
function overOf(state, part) {
    const own = state.payments.filter(
        p => p.orderPartSeqId === part.orderPartSeqId && (p.taken || p.aside || (!ended(part) && charges(p.payment)))
    )
    const free = own.filter(p => !madeFor(state, p))
    const covered = sum(
        own.filter(p => madeFor(state, p) && state.partsOf(p.forInvoiceId).includes(part.orderPartSeqId)),
        p => min(p.money, owed(state.invoices.get(p.forInvoiceId)))
    )
    const need = above(needOf(state, part).subtract(covered))
    return {
        free,
        over: above(ec.l10n.roundCurrency(sum(free, p => p.money).subtract(need), state.currencyUomId))
    }
}
// Whether applying a payment not taken yet asks a gateway for its money (capture#SinglePayment's gateway).
const charges = p =>
    p.statusId === "PmntAuthorized" ||
    (p.statusId === "PmntPromised" &&
        !!(
            p.paymentGatewayConfigId ||
            p.paymentInstrumentEnumId === "PiFinancialAccount" ||
            (p.paymentMethodId &&
                one("mantle.account.method.PaymentMethod", {paymentMethodId: p.paymentMethodId})?.paymentGatewayConfigId)
        ))
// What the parts other than those given have over, by payment, what waits and then the money taken first: [{...payment, amount}].
function overs(state, partSeqIds = []) {
    return state.parts
        .filter(part => !partSeqIds.includes(part.orderPartSeqId))
        .flatMap(part => {
            let {free, over} = overOf(state, part)
            return free
                .sort((a, b) => Number(!!b.aside) - Number(!!a.aside) || Number(b.taken) - Number(a.taken))
                .map(p => {
                    const amount = min(over, p.money)
                    over = over.subtract(amount)
                    return Object.assign({}, p, {amount})
                })
                .filter(p => p.amount.compare(0) > 0)
        })
}

// ===== an invoice being issued =====
// The payments not taken that their gateway may have taken all the same: sent with no answer known, with it for its decision, or open on
// the customer's payment page (GatewaySends.js unanswered). By id, why.
function undecided(payments) {
    const ids = payments.map(p => p.paymentId)
    const open = new Set(
        [...rowsIn(SEND, "paymentId", ids), ...rowsIn(ANSWER, "paymentId", ids).filter(row => row.resultUnknown === "Y")].map(
            row => row.paymentId
        )
    )
    const reviewed = p => p.statusId !== "PmntAuthorized" && (p.paymentGatewayConfigId || p.paymentMethodId)
    return new Map(
        payments
            .filter(p => open.has(p.paymentId) || reviewed(p))
            .map(p => [p.paymentId, gateways().unanswered(p)])
            .filter(([, why]) => why)
    )
}
// Why money that waits is not used for an invoice, to say it with a code.
const waitsFor = ({paymentId, aside}, invoiceId) =>
    aside === "posting"
        ? "PAYMENT_UNPOSTED: Payment " +
          paymentId +
          " waits: its posting is in the error journal. Post it, then apply it to invoice " +
          invoiceId
        : aside === "takenOff"
          ? "PAYMENT_TAKEN_OFF: Payment " +
            paymentId +
            " waits: it was taken off an invoice. Apply it to invoice " +
            invoiceId +
            " or refund it"
          : aside === "payer"
            ? "PAYMENT_OTHER_PAYER: Payment " +
              paymentId +
              " waits: another party than the customer of invoice " +
              invoiceId +
              " paid it"
            : aside.reasonCode + ": " + aside.message
// What pays an invoice of a part as it is issued, in the order it is asked: money taken, what waits, then what is charged, each time the
// part's own before what other live parts have over. {payment, amount: the most of it, ownPart, waits: why it is not used, as what
// it covers is not charged elsewhere, asks: a gateway without an answer is asked again}; null for an invoice that is no customer's,
// whose own part's payments settle it as they are (GroupPayment.js).
function offers(orderId, orderPartSeqId, invoiceId) {
    const state = read(orderId)
    const invoice = state?.invoices.get(invoiceId)
    if (!invoice || !saleOf(state, invoiceId)) return null
    const isOwn = p =>
        madeFor(state, p) ? p.forInvoiceId === invoiceId : !p.orderPartSeqId || p.orderPartSeqId === orderPartSeqId
    // money made for the invoice that names no order
    const named = rows(PAYMENT, {forInvoiceId: invoiceId}).filter(
        p => !p.orderId && !p.refundForPaymentId && p.isGroupPayment !== "Y" && p.paymentTypeEnumId === "PtInvoicePayment"
    )
    const moneys = moneyOf(named.filter(taken))
    for (const payment of named) {
        const {money, aside} = moneys.get(payment.paymentId) || {money: toDecimal(payment.amount ?? 0), aside: null}
        const {paymentId} = payment
        state.payments.push({
            payment,
            paymentId,
            taken: taken(payment),
            money: zero,
            waiting: money,
            aside,
            forInvoiceId: invoiceId
        })
    }
    const may = undecided(
        state.payments
            .map(p => p.payment)
            .filter(p => ["PmntProposed", "PmntPromised", "PmntAuthorized", "PmntDeclined"].includes(p.statusId))
    )
    for (const p of state.payments) {
        if (may.has(p.paymentId))
            Object.assign(p, {aside: may.get(p.paymentId), waiting: p.payment.orderId ? p.money : p.waiting})
        else if (p.taken && !p.aside && isOwn(p) && !between(p, invoice) && p.payment.amountUomId === invoice.currencyUomId)
            Object.assign(p, {aside: "payer", waiting: p.money})
        // here it covers what it would pay
        if (p.aside) p.money = p.waiting
    }
    // what waits goes first to what else the part owes, as it will once it is used
    let owes = sum(
        [...state.invoices.keys()].filter(
            id => id !== invoiceId && receivable(state, id) && state.partsOf(id).includes(orderPartSeqId)
        ),
        id => owed(state.invoices.get(id))
    )
    const own = state.payments
        .filter(p => isOwn(p) && p.money.compare(0) > 0 && (p.aside || between(p, invoice)))
        .map(p => {
            const first = p.aside && p.forInvoiceId !== invoiceId ? min(owes, p.money) : zero
            owes = owes.subtract(first)
            return Object.assign({}, p, {amount: p.money.subtract(first)})
        })
        .filter(p => p.amount.compare(0) > 0)
    // one authorized for a cancelled part is not charged
    const live = p => p.taken || !state.parts.some(part => part.orderPartSeqId === p.orderPartSeqId && ended(part))
    const others = overs(state, unique([orderPartSeqId, ...state.partsOf(invoiceId)])).filter(p => between(p, invoice))
    const charged = p => !p.taken && live(p) && charges(p.payment)
    const turn = p => (p.aside ? 1 : p.taken ? 0 : 2)
    return [...own, ...others]
        .filter(p => p.taken || p.aside || charged(p))
        .sort((a, b) => turn(a) - turn(b))
        .map(p => ({
            payment: p.payment,
            amount: p.amount,
            taken: p.taken,
            ownPart: own.some(row => row.paymentId === p.paymentId),
            waits: p.aside ? waitsFor(p, invoiceId) : null,
            asks: !!p.aside && charged(p)
        }))
}

// ===== money taken over the order's receivables =====
// The applications to make now: [{paymentId, invoiceId, amount}].
function plan(orderId) {
    const state = read(orderId)
    if (!state) return []
    const due = [...state.invoices.values()].filter(({invoiceId}) => receivable(state, invoiceId))
    const money = state.payments.filter(p => p.taken && p.money.compare(0) > 0)
    if (!due.length || !money.length) return []
    const found = []
    const use = (p, invoice, most) => {
        const amount = min(min(p.money, owed(invoice)), most)
        if (amount.compare(0) <= 0 || !between(p, invoice)) return zero
        found.push({paymentId: p.paymentId, invoiceId: invoice.invoiceId, amount})
        const real = state.payments.find(row => row.paymentId === p.paymentId)
        real.money = real.money.subtract(amount)
        state.invoices.set(
            invoice.invoiceId,
            Object.assign(lib.map(state.invoices.get(invoice.invoiceId)), {unpaidTotal: owed(invoice).subtract(amount)})
        )
        return amount
    }
    const now = invoiceId => state.invoices.get(invoiceId)
    for (const {invoiceId} of due) {
        const parts = state.partsOf(invoiceId)
        for (const p of money)
            if (madeFor(state, p) ? p.forInvoiceId === invoiceId : !p.orderPartSeqId || parts.includes(p.orderPartSeqId))
                use(p, now(invoiceId), p.money)
    }
    // each part's own invoices have what they take of its money, so what is over then changes by its use alone
    const left = due.some(({invoiceId}) => owed(now(invoiceId)).compare(0) > 0) ? overs(state).filter(p => p.taken) : []
    for (const {invoiceId} of due) {
        const parts = state.partsOf(invoiceId)
        for (const p of left)
            if (!parts.includes(p.orderPartSeqId)) p.amount = p.amount.subtract(use(p, now(invoiceId), p.amount))
    }
    return found
}
// The time an application is dated: null for that of the later document, or now where the books of that day take no more of it.
function dateFor({effectiveDate}, {invoiceId, invoiceDate, fromPartyId}) {
    const later = Number(effectiveDate ?? 0) > Number(invoiceDate ?? 0) ? effectiveDate : invoiceDate
    return later && guard().closedOn(fromPartyId, later, invoiceId) ? ec.user.nowTimestamp : null
}
// A change in the way ends the wait before the database looks for a deadlock, so it is never the other change that fails.
const WAIT = "400ms"
const inTheWay = text => /lock timeout|deadlock|could not serialize/i.test(text)
function applyOne(orderId, wanted, tries) {
    for (let i = 0; i < tries; i++) {
        try {
            ec.transaction.runRequireNew(null, "Error applying a payment of order " + orderId, () => {
                if (ec.entity.getDatabaseConfName(PAYMENT) === "postgres")
                    ec.entity.runSqlStatement(
                        ec.entity.getEntityGroupName(PAYMENT) || "transactional",
                        "SET LOCAL lock_timeout = '" + WAIT + "'",
                        1
                    )
                const {paymentId, invoiceId} = wanted
                ec.resource
                    .script("component://mr-mantle/service/mantle/account/PaymentSettlement.js")
                    .execute("lockApplication", {paymentIds: [paymentId], invoiceIds: [invoiceId]})
                // as the order is now that both are locked
                const current = plan(orderId).find(row => row.paymentId === paymentId && row.invoiceId === invoiceId)
                if (!current) return
                const appliedDate = dateFor(one(PAYMENT, {paymentId}), one(INVOICE, {invoiceId}))
                // a customer's payment to the organization, checked here: its application posts there though no user of it makes it
                ec.context.sharedMap[guard().PORTAL_PAYMENT] = paymentId
                call("mantle.account.PaymentServices.apply#InvoicePayment", {
                    ...current,
                    ...(appliedDate ? {appliedDate} : {})
                })
            })
            return true
        } catch (error) {
            const text = [String(error.message || error), ec.message.getErrorsString()].filter(Boolean).join(" ")
            ec.message.clearErrors()
            if (inTheWay(text)) continue
            ec.logger.warn(
                "Payment " +
                    wanted.paymentId +
                    " of order " +
                    orderId +
                    " is not applied to invoice " +
                    wanted.invoiceId +
                    ": " +
                    text
            )
            return true
        } finally {
            delete ec.context.sharedMap[guard().PORTAL_PAYMENT]
        }
    }
    return false
}
// settle#OrderPayments. again: a worker's turn, which waits longer.
function settle({orderId, again}) {
    ec.artifactExecution.runAsSystem(() => {
        const left = plan(orderId).filter(wanted => !applyOne(orderId, wanted, again ? 100 : 3))
        if (!left.length) return
        if (!again) ec.service.async().name(SETTLE).parameters({orderId, again: true}).call()
        else ec.logger.warn("Order " + orderId + " has money no invoice took: another change was in the way")
    })
}
function settleLater(orderId) {
    if (orderId && find(BILLING, {orderId}).count()) ec.service.special().name(SETTLE).parameters({orderId}).runOnCommit()
}
// After a payment's status changed: a refund paid out leaves nothing, one called off gives the money back.
function paymentChanged(paymentId) {
    const payment = one(PAYMENT, {paymentId})
    if (!payment || payment.isGroupPayment === "Y") return
    if (!payment.refundForPaymentId) settleLater(payment.orderId)
    else if (!taken(payment)) settleLater(one(PAYMENT, {paymentId: payment.refundForPaymentId})?.orderId)
}
const orderOf = invoiceId => {
    const [orderId, another] = unique(rows(BILLING, {invoiceId}).map(row => row.orderId))
    return another ? null : orderId
}
// Whether an invoice is a customer's of an order of ours, and the parts of it that it bills.
function saleParts(orderId, invoiceId) {
    const state = read(orderId)
    return state && saleOf(state, invoiceId) ? state.partsOf(invoiceId) : []
}
;({offers, charges, unposted, dateFor, settle, settleLater, paymentChanged, orderOf, saleParts, plan})
