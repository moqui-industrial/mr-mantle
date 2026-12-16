// The REST reads of a master definition (masterName default) answer with their details: a detail whose relationship was
// retired, or replaced by a later one of the same name, fails the whole read (plans/archive/Data-Model-Review.md R2: the payment
// method master named the retired BitcoinWallet, GiftCard and PayPalAccount; a return item's receipts were replaced by its
// source receipt). The entity lint checks every master's details (master-detail-relationship).
const returnId = "MSTR_SPEC_RETURN"
let rest

spec({
    setupSpec() {
        login("john.doe")
        rest = screenTest("rest")
        ec.artifactExecution.disableAuthz()
        call("create#mantle.order.return.ReturnHeader", {
            returnId,
            statusId: "ReturnRequested",
            customerPartyId: "CustJqp",
            vendorPartyId: "ORG_ZIZI_RETAIL",
            currencyUomId: "USD",
            entryDate: ec.user.nowTimestamp
        })
        call("create#mantle.order.return.ReturnItem", {
            returnId,
            returnItemSeqId: "01",
            statusId: "ReturnRequested",
            productId: "DEMO_1_1",
            returnQuantity: 1,
            returnPrice: 10,
            description: "Master read item"
        })
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        ec.artifactExecution.enableAuthz()
    }
})

feature("a payment method's REST read answers it with its card", {
    when() {
        const out = rest.render("s1/mantle/parties/paymentMethods/CustJqpCc", null, "get")
        return {output: out.output, errors: Array.from(out.errorMessages || []).join(" | ")}
    },
    then({output, errors}) {
        errors == ""
        output.includes('"paymentMethodId" : "CustJqpCc"')
        output.includes('"creditCard"')
        !output.includes("No relationship found")
    }
})

feature("a return's REST read answers it with its items and their receipts", {
    when() {
        const out = rest.render("s1/mantle/returns/" + returnId, null, "get")
        return {output: out.output, errors: Array.from(out.errorMessages || []).join(" | ")}
    },
    then({output, errors}) {
        errors == ""
        output.includes('"returnId" : "' + returnId + '"')
        output.includes("Master read item")
        !output.includes("No relationship found")
    }
})
