// What comes back with a returned line (service/mantle/order/ReturnAdjustments.js): the discounts and charges under it and its share
// of the order's own discount, on a customer's and a supplier's return, whatever invoice billed them, so that all that was billed of
// what comes back is credited to the cent and no return of a right quantity is refused.
// Run: ./moq test mr-mantle --spec ReturnShares
const lib = ec.resource.script("component://mr-mantle/test/order/ReturnFixtures.js")
const {R, O, ITEM, ORDER_ITEM, INVOICE, CREDIT, num} = lib
const fx = lib.fixtures("RSHR")
const {svc, one, rows} = fx
const DISCOUNT = "ItemDiscount", CHARGE = "ItemMiscCharge", FREIGHT = "ItemShipping"
const all = (count, take) => Array.from({length: count}, take)
const under = returnId => rows(ITEM, {returnId}).filter(row => row.parentItemSeqId)

spec({
    setupSpec() { fx.setup() },
    setup() { fx.signIn() },
    cleanup() { fx.signIn() }
})

feature("the order's own discount comes back in shares with its lines, also over an invoice that billed all of it", {
    when() {
        const two = fx.order([[0, 2, 10], [0, 1, 30]], [[DISCOUNT, 1, -5]])
        fx.ship(two, {"01": 2, "02": 1})
        // the first invoice has the whole discount: 6.00 for one piece, then 30.00 for three
        const split = fx.order([[0, 4, 10]], [[DISCOUNT, 1, -4]])
        for (const quantity of [1, 3]) fx.ship(split, {"01": quantity})
        return {
            two: [fx.totals(two), fx.back(two, {"01": 2}), fx.back(two, {"02": 1})],
            split: [fx.totals(split), fx.back(split, {"01": 1}), fx.back(split, {"01": 3})],
            over: fx.refusal(() => svc("mantle.account.InvoiceServices.create#InvoiceCreditMemo", {originalInvoiceId: fx.invoiceIds(split)[1],
                linkToOriginal: true, organizationPartyId: fx.state.org, amount: 0.01, itemTypeEnumId: DISCOUNT}))
        }
    },
    then({two, split, over}) {
        two == [[45], 18, 27]
        split == [[6, 30], 9, 27]
        // each invoice is credited for its total and no more
        over.includes("CREDIT_EXCEEDS_INVOICE")
    }
})

feature("an invoice is not cancelled while a credit of it stands, over one invoice or several, or once one was paid out", {
    when() {
        const cancel = invoiceId => fx.refusal(() => svc(lib.I + "cancel#Invoice", {invoiceId}))
        const one1 = fx.order([[0, 2, 10]]), split = fx.order([[0, 4, 10]], [[DISCOUNT, 1, -4]])
        fx.ship(one1, {"01": 2})
        fx.back(one1, {"01": 1})
        for (const quantity of [1, 3]) fx.ship(split, {"01": quantity})
        fx.back(split, {"01": 1})
        const [invoiceId] = fx.invoiceIds(one1), [credit] = fx.credits(one1), first = cancel(invoiceId)
        const after = [cancel(credit.invoiceId), cancel(invoiceId)]
        const refunded = fx.order([[0, 1, 10]])
        fx.ship(refunded, {"01": 1})
        fx.back(refunded, {"01": 1})
        svc("mantle.account.PaymentServices.create#Payment", {paymentTypeEnumId: "PtRefund", statusId: "PmntPromised", fromPartyId: fx.state.org,
            toPartyId: fx.state.customer, amount: 10, amountUomId: "USD", forInvoiceId: fx.credits(refunded)[0].invoiceId})
        ec.entity.find("mantle.account.payment.Payment").condition({forInvoiceId: fx.credits(refunded)[0].invoiceId, paymentTypeEnumId: "PtRefund"})
            .updateAll({statusId: "PmntDelivered"})
        return {first: first.includes("INVOICE_CREDITED") && first.includes("cancel credit " + credit.invoiceId + " first"), after,
            split: fx.invoiceIds(split).map(cancel), paid: cancel(fx.invoiceIds(refunded)[0]), statusId: one(INVOICE, {invoiceId}).statusId}
    },
    then({first, after, split, paid, statusId}) {
        first
        after == ["", ""]
        statusId == "InvoiceCancelled"
        split.length == 2 && split.every(refused => refused.includes("INVOICE_CREDITED"))
        paid.includes("was paid out as refund")
    }
})

feature("a share too small for a cent comes with a later piece", {
    when() {
        const o = fx.order([[0, 4, 10, [[DISCOUNT, 1, -0.02]]]])
        for (const quantity of [2, 2]) fx.ship(o, {"01": quantity})
        return {billed: fx.totals(o), credited: all(4, () => fx.back(o, {"01": 1}))}
    },
    then({billed, credited}) {
        billed == [19.99, 19.99]
        credited == [9.99, 10, 9.99, 10]
    }
})

feature("a raised quantity has the discount and charge of all of it, not a multiple of a small share", {
    when() {
        const o = fx.order([[12, 1, 33.33, [[CHARGE, 1, 2.75], [DISCOUNT, 1, -0.05]]]])
        fx.ship(o, {"01": 12})
        const returnId = fx.drafted(o, {"01": 1})
        const before = under(returnId).map(row => num(row.returnPrice))
        svc(R + "update#ReturnItem", {returnId, returnItemSeqId: fx.itemOf(returnId, "01"), returnQuantity: 12})
        const raised = under(returnId).map(row => [num(row.returnQuantity), num(row.returnPrice)])
        svc(R + "approve#Return", {returnId})
        fx.arrive(returnId, {"01": 12})
        return {before, raised, credited: fx.creditedAt(fx.settle(o, returnId))}
    },
    then({before, raised, credited}) {
        // the discount's share of one piece is less than a cent
        before == [0.23]
        raised == [[1, 2.75], [1, -0.05]]
        credited == 36.03
    }
})

feature("a charge lowered by a person is credited as given, however little it was, and the next return has its own share", {
    when() {
        const o = fx.order([[0, 4, 10, [[CHARGE, 1, 0.04]]]])
        for (const quantity of [1, 1, 2]) fx.ship(o, {"01": quantity})
        const returnId = fx.drafted(o, {"01": 3})
        const [{returnItemSeqId}] = under(returnId)
        svc(R + "update#ReturnItem", {returnId, returnItemSeqId, returnPrice: 0.01})
        svc(R + "approve#Return", {returnId})
        fx.arrive(returnId, {"01": 3})
        return {credited: [fx.creditedAt(fx.settle(o, returnId)), fx.back(o, {"01": 1})]}
    },
    then({credited}) { credited == [30.01, 10.01] }
})

feature("an item that was to be replaced and is credited after all has its line's discount", {
    when() {
        const o = fx.order([[0, 2, 10, [[DISCOUNT, 1, -1]]]])
        fx.ship(o, {"01": 2})
        const returnId = fx.drafted(o, {"01": 1}, {returnResponseEnumId: "RrspReplace"})
        svc(R + "approve#Return", {returnId})
        fx.arrive(returnId, {"01": 1})
        const lineList = [{returnItemSeqId: fx.itemOf(returnId, "01"), quantity: 1, returnResponseEnumId: "RrspCredit"}]
        return {replaced: under(returnId).length, credited: fx.creditedAt(fx.settle(o, returnId, [], {lineList}))}
    },
    then({replaced, credited}) {
        replaced == 0
        credited == 9.5
    }
})

// 50.00 of freight with a charge of 5.00 under it, returned by 20.00 and then 30.00
feature("freight is credited and paid out by the amount given for it, with its share of what is under it", {
    when() {
        const returned = settles => {
            const o = fx.order([[0, 1, 10]], [[FREIGHT, 1, 50]])
            svc("create#" + ORDER_ITEM, {orderId: o.orderId, orderPartSeqId: o.orderPartSeqId, parentItemSeqId: "02", itemTypeEnumId: CHARGE, quantity: 1, unitAmount: 5})
            fx.ship(o, {"01": 1})
            return [20, 30].map(responseAmount => {
                const returnId = fx.drafted(o, {"02": 1}, {responseAmount, responseImmediate: settles ? "N" : "Y"})
                svc(R + "approve#Return", {returnId})
                // it has nothing to receive: settled, it is a credit without receipt
                const memoIds = settles ? fx.settle(o, returnId, [], {receiptless: true, reason: "Spec"}) : [rows(CREDIT, {returnId})[0].invoiceId]
                const {refundPaymentId} = rows(ITEM, {returnId})[0]
                return [fx.creditedAt(memoIds), num(one("mantle.account.payment.Payment", {paymentId: refundPaymentId}).amount)]
            })
        }
        for (const userPermissionId of ["RETURN_CREDIT_APPROVE", "INVOICE_APPROVE"])
            svc("create#moqui.security.UserGroupPermission", {userGroupId: fx.state.users.ar, userPermissionId, fromDate: 0})
        svc("update#mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: fx.state.org, allowAccountingSelfApproval: "Y"})
        const settled = returned(true)
        fx.switches({returnSettlementRequired: "N"})
        try {
            return {settled, responded: returned(false)}
        } finally {
            fx.switches({returnSettlementRequired: "Y"})
        }
    },
    then({settled, responded}) {
        settled == [[22, 22], [33, 33]]
        responded == [[22, 22], [33, 33]]
    }
})

feature("a supplier return is credited with its line's discount and charge and its share of the order's discount", {
    when() {
        const line = fx.order([[0, 10, 6, [[DISCOUNT, 1, -0.51]]]], [], {buy: true})
        fx.ship(line, {"01": 10})
        const several = fx.order([[0, 4, 10, [[CHARGE, 1, 2]]], [0, 1, 58]], [[DISCOUNT, 1, -10]], {buy: true})
        for (const taken of [{"01": 1, "03": 1}, {"01": 3}]) fx.ship(several, taken)
        // sent back before the bill came
        const early = fx.order([[0, 2, 10, [[DISCOUNT, 1, -1]]]], [], {buy: true})
        const shipmentId = fx.received(early, {"01": 2})
        const returnId = fx.sentBack(early, {"01": 1})
        fx.bill(early, shipmentId)
        return {
            line: [fx.totals(line), fx.back(line, {"01": 4}), fx.back(line, {"01": 6})],
            several: [fx.totals(several), fx.back(several, {"01": 2}), fx.back(several, {"03": 1}), fx.back(several, {"01": 2})],
            early: fx.creditedAt(fx.settle(early, returnId))
        }
    },
    then({line, several, early}) {
        line == [[59.49], 23.8, 35.69]
        several == [[58.5, 31.5], 18.9, 52.2, 18.9]
        early == 9.5
    }
})
