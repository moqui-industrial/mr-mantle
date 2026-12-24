// A person's change of an approved sales order (ApprovedOrders.js) as it comes in: over the REST API with authorization on, at the
// same moment as the approval, which it then waits for and is refused by, and through what works out the order's shipping and tax or
// gives a part another payment term. ApprovedOrders has the rule itself. Fixtures: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec ApprovedOrderCalls
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {O, rows, n, code, run, race, orderOf, partOf, itemOf} = lib
const fx = lib.fixtures("SAC")
const {org, productA, productB, state, salesOrder} = fx

spec({
    setupSpec() {
        fx.setup()
        ec.artifactExecution.disableAuthz()
        call("create#mantle.facility.Facility", {facilityId: "SAC_FAC2", facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: org})
        ec.artifactExecution.enableAuthz()
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature("over REST an approved order's ship-to, facility and lines are refused and its handling is taken", {
    when() {
        const orderId = salesOrder([[productA, 2, 5]])
        call(O + "approve#Order", {orderId})
        const rest = screenTest("rest")
        // as the API runs, with authorization on
        ec.artifactExecution.enableAuthz()
        const send = (method, path, parameters) => {
            const out = rest.render(
                "s1/mantle/orders/" + (path.startsWith("/") ? orderId : "") + path,
                {moquiSessionToken: "TestSessionToken", ...parameters},
                method
            )
            const told = Array.from(out.errorMessages || []).join(" ") + " " + out.output
            ec.message.clearErrors()
            return told
        }
        const added = {orderPartSeqId: "01", productId: productB, quantity: 1}
        const sent = {
            address: send("patch", "/parts/01", {postalContactMechId: state.address2}),
            facility: send("patch", "/parts/01", {facilityId: "SAC_FAC2"}),
            shippingInfo: send("put", "/shippingBilling", {shippingPostalContactMechId: state.address2}),
            quantity: send("patch", "/items/01", {quantity: 1}),
            deleted: send("delete", "/items/01", {}),
            created: send("post", "/items", {...added, unitAmount: 1}),
            productItem: send("patch", "/productItems/01", {quantity: 5}),
            productQuantity: send("put", "productQuantity", {orderId, ...added}),
            shipping: send("post", "/shipping/calculate", {}),
            partShipping: send("post", "/parts/01/shipping/calculate", {}),
            salesTax: send("post", "/salesTax/calculate", {}),
            paymentTerm: send("post", "/parts/01/payments", {settlementTermId: "Net30"})
        }
        const handling = send("patch", "/parts/01", {priority: 2, facilityId: "SAC_FAC"})
        ec.artifactExecution.disableAuthz()
        return {
            sent,
            handling,
            part: partOf(orderId),
            lines: rows("mantle.order.OrderItem", {orderId}).length,
            quantityAfter: n(itemOf(orderId, "01").quantity),
            address1: state.address
        }
    },
    then(r) {
        Object.keys(r.sent).filter(name => !r.sent[name].includes("ORDER_APPROVED")) == []
        r.lines === 1
        !r.handling.includes("ORDER_APPROVED")
        n(r.part.priority) === 2
        r.part.postalContactMechId === r.address1 && r.part.facilityId === "SAC_FAC"
        r.quantityAfter === 2
    }
})

feature("of an approval and a change at the same moment, the change that waited for the approval is refused", {
    when() {
        const changes = {
            part: ["update#OrderPart", {orderPartSeqId: "01", postalContactMechId: state.address2}],
            address: ["set#OrderPartAddress", {orderPartSeqId: "01", postalContactMechId: state.address2}],
            shippingInfo: ["set#OrderBillingShippingInfo", {orderPartSeqId: "01", shippingPostalContactMechId: state.address2}],
            line: ["update#OrderItem", {orderItemSeqId: "01", quantity: 5}],
            cancelled: ["cancel#OrderItem", {orderItemSeqId: "01"}],
            placed: ["place#Order", {}]
        }
        const tried = Object.values(changes).map(([service, parameters]) => {
            const orderId = salesOrder([[productA, 2, 5]])
            const told = race(orderId, [
                {username: "john.doe", service: O + "approve#Order", parameters: {orderId}},
                {username: state.desk, service: O + service, parameters: {orderId, ...parameters}}
            ])
            return {
                approval: told[0],
                change: told[1],
                kept: [
                    orderOf(orderId).statusId,
                    partOf(orderId).postalContactMechId === state.address,
                    n(itemOf(orderId, "01").quantity)
                ]
            }
        })
        return {tried}
    },
    then({tried}) {
        tried.map(row => row.approval) == Array(6).fill("")
        tried.map(row => row.change.includes("ORDER_APPROVED: ")) == Array(6).fill(true)
        tried.map(row => row.kept) == Array(6).fill(["OrderApproved", true, 2])
    }
})

feature("a person's payment term, shipping and tax on an order take the order's edit permission, and Mantle's own go on", {
    when() {
        const orderId = salesOrder([[productA, 2, 5]])
        const part = {orderId, orderPartSeqId: "01"}
        const calculations = username => [
            run(username, "mantle.shipment.CarrierServices.calculate#OrderPartShipping", part),
            run(username, "mantle.shipment.CarrierServices.calculate#OrderShipping", {orderId}),
            run(username, "mantle.other.TaxServices.calculate#OrderSalesTax", {orderId})
        ]
        const agent = calculations(state.agent)
        const placed = calculations(state.desk)
        const term = run("john.doe", O + "add#OrderPartPayment", {...part, settlementTermId: "Net30"})
        call(O + "approve#Order", {orderId})
        // a payment with no other term is no change of the order
        const payment = run("john.doe", O + "add#OrderPartPayment", {...part, amount: 1})
        return {agent, placed, term, payment, approved: calculations(state.desk)}
    },
    then(r) {
        r.agent.map(code) == ["PERMISSION_DENIED", "PERMISSION_DENIED", "PERMISSION_DENIED"]
        r.placed.map(out => out.error) == ["", "", ""] && r.term.error === "" && r.payment.error === ""
        r.approved.map(code) == ["ORDER_APPROVED", "ORDER_APPROVED", "ORDER_APPROVED"]
    }
})
