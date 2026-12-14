// Different sellers, one customer reference and one spendable balance.
const groups = ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js")
const O = "mantle.order.OrderServices.",
    P = "mantle.account.payment.Payment"
const first = "SPLIT_SELLER_A",
    second = "SPLIT_SELLER_B",
    customer = "SPLIT_CUSTOMER"
const one = (entity, key) => ec.entity.find(entity).condition(key).one()
const header = orderId => one("mantle.order.OrderHeader", {orderId})
function rejected(service, parameters) {
    try {
        call(service, parameters)
        return ""
    } catch (error) {
        ec.message.clearErrors()
        return String(error.message)
    }
}
function create() {
    const lead = call(O + "create#Order", {
        vendorPartyId: first,
        customerPartyId: customer,
        currencyUomId: "USD",
        displayId: "PUBLIC"
    })
    const sibling = call(O + "create#OrderPart", {orderId: lead.orderId, vendorPartyId: second, customerPartyId: customer})
    return {lead, sibling}
}
function line(part, amount) {
    return call(O + "create#OrderItem", {
        orderId: part.orderId,
        orderPartSeqId: part.orderPartSeqId,
        itemTypeEnumId: "ItemProduct",
        quantity: 1,
        unitAmount: amount
    })
}
function payment(orderId, amount = 30) {
    return call("create#" + P, {
        orderId,
        amount,
        isGroupPayment: "Y",
        amountUomId: "USD",
        paymentTypeEnumId: "PtInvoicePayment",
        statusId: "PmntPromised",
        fromPartyId: customer,
        toPartyId: first
    }).paymentId
}
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of [first, second, customer]) {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            call("create#mantle.party.Organization", {partyId, organizationName: partyId})
            if (partyId !== customer) call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
        }
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    }
})
feature("the second seller receives an independent order and another part stays with that seller", {
    when() {
        const {lead, sibling} = create()
        const next = call(O + "create#OrderPart", {orderId: lead.orderId, vendorPartyId: second, customerPartyId: customer})
        const other = header(sibling.orderId)
        const clone = call(O + "clone#Order", {baseOrderId: sibling.orderId})
        const removed = rejected("delete#mantle.order.OrderPart", lead)
        const wrong = rejected("create#mantle.order.OrderPart", {
            orderId: lead.orderId,
            customerPartyId: customer,
            vendorPartyId: second
        })
        const wrongCustomer = rejected(O + "create#OrderPart", {
            orderId: lead.orderId,
            customerPartyId: first,
            vendorPartyId: second
        })
        const wrongCurrency = rejected("update#mantle.order.OrderHeader", {orderId: sibling.orderId, currencyUomId: "EUR"})
        const chain = rejected("create#mantle.order.OrderHeader", {leadOrderId: sibling.orderId, organizationPartyId: first})
        return {
            removed,
            lead: header(lead.orderId),
            sibling,
            other,
            next,
            copy: header(clone.orderId),
            wrong,
            wrongCustomer,
            wrongCurrency,
            chain
        }
    },
    then(r) {
        r.lead.organizationPartyId == first && r.lead.leadOrderId == null
        r.other.organizationPartyId == second && r.other.leadOrderId == r.lead.orderId
        r.next.orderId == r.other.orderId && r.next.orderPartSeqId != r.sibling.orderPartSeqId
        r.copy.leadOrderId == null && r.copy.parentOrderId == r.sibling.orderId
        r.removed.includes("LEAD_ORDER_REQUIRED")
        r.wrong.includes("ORDER_OWNER_MISMATCH") && r.wrongCustomer.includes("ORDER_OWNER_MISMATCH")
        r.wrongCurrency.includes("ORDER_OWNER_MISMATCH") && r.chain.includes("ORDER_OWNER_MISMATCH")
    }
})
feature("an unassigned discount belongs to its eligible source lines and shared money counts once", {
    when() {
        const {lead, sibling} = create()
        line(lead, 60)
        line(sibling, 40)
        const paymentId = payment(lead.orderId)
        const offers = [lead, sibling].map(r => groups.payments(r.orderId)[0])
        const info = call(O + "get#OrderGroupInfo", {orderId: sibling.orderId})
        const {allocationCount} = call(O + "add#OrderGroupAdjustment", {
            orderId: lead.orderId,
            itemTypeEnumId: "ItemDiscount",
            amount: -10
        })
        const discounts = [lead, sibling].map(
            r =>
                ec.entity
                    .find("mantle.order.OrderItem")
                    .condition("orderId", r.orderId)
                    .condition("itemTypeEnumId", "ItemDiscount")
                    .list()[0]
        )
        const tie = groups.prorate(
            toDecimal("-0.01"),
            [1, 1, 1].map(n => toDecimal(n)),
            "USD"
        )
        const yen = groups.prorate(
            toDecimal(11),
            [1, 1].map(n => toDecimal(n)),
            "JPY"
        )
        return {
            offers,
            paymentId,
            info,
            allocationCount,
            discounts,
            tie,
            yen,
            totals: [header(lead.orderId), header(sibling.orderId)]
        }
    },
    then(r) {
        r.offers[0].paymentId == r.paymentId && r.offers[1].paymentId == r.paymentId
        r.offers[0].orderAmount.eq(18) && r.offers[1].orderAmount.eq(12)
        r.offers[1].applicableAmount.eq(30)
        r.info.displayId == "PUBLIC" && r.info.remainingAmount.eq(30) && r.info.capturedAmount.eq(0)
        r.info.orderId == null && r.info.grandTotal == null && r.info.paymentId == null
        r.allocationCount == 2
        r.discounts[0].unitAmount.eq(-6) && r.discounts[1].unitAmount.eq(-4)
        r.discounts[0].parentItemSeqId != null && r.discounts[1].organizationPartyId == second
        r.totals[0].grandTotal.eq(54) && r.totals[1].grandTotal.eq(36)
        r.tie[0].eq("-0.01") && r.tie[1].eq(0)
        r.yen[0].eq(6) && r.yen[1].eq(5)
    }
})
function cancelOrder(cancelLead) {
    const {lead, sibling} = create()
    line(lead, 60)
    line(sibling, 40)
    const paymentId = payment(lead.orderId)
    const [a, b] = cancelLead ? [lead, sibling] : [sibling, lead]
    call(O + "cancel#Order", {orderId: a.orderId})
    const before = one(P, {paymentId})
    const offer = groups.payments(b.orderId)[0]
    const link = header(sibling.orderId)
    call(O + "cancel#Order", {orderId: b.orderId})
    return {before, offer, lead, link, after: one(P, {paymentId})}
}
feature("lead cancelled first keeps the balance for the surviving order", {
    when() {
        return cancelOrder(true)
    },
    then(r) {
        r.before.statusId == "PmntPromised" && r.offer.applicableAmount.eq(30)
        r.link.leadOrderId == r.lead.orderId
        r.after.statusId == "PmntCancelled"
    }
})
feature("sibling cancelled first keeps the balance for the surviving order", {
    when() {
        return cancelOrder(false)
    },
    then(r) {
        r.before.statusId == "PmntPromised" && r.offer.applicableAmount.eq(30)
        r.link.leadOrderId == r.lead.orderId
        r.after.statusId == "PmntCancelled"
    }
})

feature("a final cancellation never voids a partial capture", {
    when() {
        const {lead, sibling} = create()
        line(lead, 60)
        line(sibling, 40)
        const paymentId = call("create#" + P, {
            orderId: lead.orderId,
            amount: 100,
            isGroupPayment: "Y",
            amountUomId: "USD",
            paymentTypeEnumId: "PtInvoicePayment",
            statusId: "PmntAuthorized",
            fromPartyId: customer,
            toPartyId: first
        }).paymentId
        call("create#mantle.account.method.PaymentGatewayResponse", {
            paymentId,
            amount: 60,
            amountUomId: "USD",
            resultSuccess: "Y",
            paymentOperationEnumId: "PgoCapture",
            transactionDate: ec.user.nowTimestamp
        })
        call(O + "cancel#Order", {orderId: lead.orderId})
        const refused = rejected(O + "cancel#Order", {orderId: sibling.orderId})
        return {refused, sibling: header(sibling.orderId), payment: one(P, {paymentId})}
    },
    then(r) {
        r.refused.includes("GROUP_CAPTURE_REVIEW")
        r.sibling.statusId == "OrderOpen" && r.payment.statusId == "PmntAuthorized"
    }
})

feature("an explicit seller payment is reserved ahead of unassigned money", {
    when() {
        const {lead, sibling} = create()
        const noBasis = rejected(O + "add#OrderGroupAdjustment", {
            orderId: lead.orderId,
            itemTypeEnumId: "ItemDiscount",
            amount: -10
        })
        line(lead, 60)
        line(sibling, 40)
        call("create#" + P, {
            orderId: sibling.orderId,
            amount: 30,
            orderPartSeqId: sibling.orderPartSeqId,
            amountUomId: "USD",
            paymentTypeEnumId: "PtInvoicePayment",
            statusId: "PmntPromised",
            fromPartyId: customer,
            toPartyId: second
        })
        const id = payment(lead.orderId, 70)
        const shared = order => groups.payments(order.orderId).find(p => p.paymentId === id)
        return {noBasis, a: shared(lead), b: shared(sibling)}
    },
    then(r) {
        r.noBasis.includes("ALLOCATION_BASIS_REQUIRED")
        r.a.orderAmount.eq(60) && r.b.orderAmount.eq(10) && r.b.applicableAmount.eq(10)
    }
})
