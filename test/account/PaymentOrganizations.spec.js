// The books see the same movement. Each bank reconciles its own leg.
const P = "mantle.account.payment.Payment"
const books = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentOrganizations.js")
const seller = "LEG_AR"
const buyer = "LEG_AP"
const customer = "LEG_OTHER"
const transfer = (toPartyId = buyer, extra = {}) =>
    call("create#" + P, {
        fromPartyId: buyer,
        toPartyId,
        paymentTypeEnumId: "PtInternalTransfer",
        amount: "70",
        amountUomId: "USD",
        statusId: "PmntPromised",
        ...extra
    }).paymentId
function rejected(name, input) {
    try {
        call(name, input)
        return ""
    } catch (error) {
        ec.message.clearErrors()
        return String(error.message)
    }
}
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of [buyer, seller, customer]) {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            if (partyId !== customer) call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
        }
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    }
})
feature("a transfer between accounts of the same owner has two independently reversible matches", {
    when() {
        const paymentId = transfer()
        const outgoing = books.requireLeg(paymentId, buyer, "outgoing")
        const incoming = books.requireLeg(paymentId, buyer, "incoming")
        const forged = rejected("update#" + P + "Leg", {paymentLegId: outgoing.paymentLegId, reconcileStatusId: "PmtrRec"})
        books.setLeg({paymentLegId: outgoing.paymentLegId, reconcileStatusId: "PmtrRec"})
        books.setLeg({paymentLegId: incoming.paymentLegId, reconcileStatusId: "PmtrRec"})
        books.setLeg({paymentId, organizationPartyId: buyer, legRole: "incoming", reconcileStatusId: "PmtrNot"})
        const rows = Array.from(
            ec.entity
                .find(P + "LegAndPayment")
                .condition("paymentId", paymentId)
                .list()
        )
        return {
            rows,
            books: ec.entity.find(P + "AndOrganization").condition("paymentId", paymentId).count(),
            forged,
            outgoing: rows.find(r => r.legRole === "outgoing"),
            incoming: rows.find(r => r.legRole === "incoming")
        }
    },
    then(r) {
        r.books == 2 && r.rows.length == 2 && r.incoming.paymentLegId != r.outgoing.paymentLegId
        r.outgoing.reconcileStatusId == "PmtrRec" && r.incoming.reconcileStatusId == "PmtrNot"
        r.outgoing.direction == "payable" && r.incoming.direction == "receivable"
        r.forged.includes("PAYMENT_WORKFLOW_REQUIRED")
    }
})
feature("a refund reverses the movement and retains its trade side", {
    when() {
        const paymentId = transfer(customer, {paymentTypeEnumId: "PtInvoicePayment"})
        const refund = transfer(buyer, {fromPartyId: customer, refundForPaymentId: paymentId, paymentTypeEnumId: "PtRefund"})
        const key = {paymentId: refund, organizationPartyId: buyer, direction: "payable"}
        const forged = rejected("update#" + P + "Organization", {...key, exchangeRate: "3"})
        books.set({...key, exchangeRate: "1.2"})
        return {forged, book: books.requireSide(refund, buyer), movement: books.requireLeg(refund, buyer)}
    },
    then(r) {
        r.forged.includes("PAYMENT_WORKFLOW_REQUIRED")
        r.book.direction == "payable" && r.book.exchangeRate?.eq("1.2")
        r.movement.legRole == "incoming" && r.movement.direction == "payable"
    }
})

feature("a receiver sees its own bank method and no payer signature", {
    when() {
        const bank = ownerPartyId =>
            call("mantle.account.PaymentMethodServices.create#BankAccount", {
                ownerPartyId,
                bankName: "Bank " + ownerPartyId,
                routingNumber: "021000021",
                accountNumber: "7770001234",
                typeEnumId: "BatChecking",
                currencyUomId: "USD"
            }).paymentMethodId
        const payer = bank(buyer),
            receiver = bank(seller)
        const paymentId = transfer(seller, {
            paymentTypeEnumId: "PtInvoicePayment",
            paymentMethodId: payer,
            toPaymentMethodId: receiver
        })
        const incoming = call("mantle.account.PaymentServices.get#PaymentDisplayInfo", {
            paymentId,
            organizationPartyId: seller
        }).payment
        const outgoing = call("mantle.account.PaymentServices.get#PaymentDisplayInfo", {
            paymentId,
            organizationPartyId: buyer
        }).payment
        const check = call("mantle.account.PaymentServices.get#PaymentAccess", {paymentId, organizationPartyId: seller})
        const checkInfo = call("mantle.account.PaymentServices.get#PaymentCheckInfo", {
            paymentIdList: [paymentId],
            organizationPartyId: seller
        }).paymentInfoList[0]
        return {payer, receiver, incoming, outgoing, check, checkInfo}
    },
    then(r) {
        r.incoming.legPaymentMethodId == r.receiver && r.incoming.paymentMethodId == null
        r.outgoing.legPaymentMethodId == r.payer && r.outgoing.toPaymentMethodId == null
        r.check.canReadCheck == false && r.checkInfo.payment.paymentMethodId == null
        r.checkInfo.paymentSignaturePrimaryLocation == null
    }
})

feature("neither a false nor an ambiguous override bypasses the books", {
    when() {
        const input = {
            fromPartyId: buyer,
            toPartyId: seller,
            paymentTypeEnumId: "PtInvoicePayment",
            amount: 1,
            amountUomId: "USD",
            statusId: "PmntProposed"
        }
        const ambiguous = rejected("create#" + P, {...input, overrideOrgPartyId: seller})
        const invalid = rejected("create#" + P, {...input, toPartyId: customer, overrideOrgPartyId: customer})
        return {ambiguous, invalid}
    },
    then(r) {
        r.ambiguous.includes("PAYMENT_UNAVAILABLE")
        r.invalid.includes("PAYMENT_UNAVAILABLE")
    }
})

feature("the external party cannot be replaced on a reconciled receipt", {
    when() {
        const other = customer + "_2"
        call("create#mantle.party.Party", {partyId: other, partyTypeEnumId: "PtyOrganization"})
        const paymentId = transfer(buyer, {fromPartyId: customer, paymentTypeEnumId: "PtInvoicePayment"})
        books.setLeg({paymentId, organizationPartyId: buyer, legRole: "incoming", reconcileStatusId: "PmtrRec"})
        const refused = rejected("update#" + P, {
            paymentId,
            fromPartyId: other,
            lastUpdatedStamp: ec.entity.find(P).condition("paymentId", paymentId).one().lastUpdatedStamp
        })
        return {refused, payment: ec.entity.find(P).condition("paymentId", paymentId).one()}
    },
    then(r) {
        r.refused.includes("PAYMENT_LEG_FIXED")
        r.payment.fromPartyId == customer
    }
})

// a party merge keeps identity (the duplicate is the same party): it moves even a reconciled receipt to the survivor, while
// any other change of its party stays refused (above)
feature("a party merge moves a reconciled receipt of the merged party to the survivor", {
    when() {
        const [merged, kept] = [customer + "_DUP", customer + "_KEPT"]
        for (const partyId of [merged, kept]) call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
        const paymentId = transfer(buyer, {fromPartyId: merged, paymentTypeEnumId: "PtInvoicePayment"})
        books.setLeg({paymentId, organizationPartyId: buyer, legRole: "incoming", reconcileStatusId: "PmtrRec"})
        const merge = rejected("mantle.party.DuplicateServices.merge#Parties", {fromPartyId: merged, toPartyId: kept})
        return {merge, kept, payment: ec.entity.find(P).condition("paymentId", paymentId).useCache(false).one()}
    },
    then(r) {
        r.merge == ""
        r.payment.fromPartyId == r.kept
    }
})
