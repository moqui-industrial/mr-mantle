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

// REST calls about an order, as the API runs them with authorization on: what each one answers. A path with no slash first is the
// orders' own.
const sender = orderId => {
    const rest = screenTest("rest")
    return (method, path, parameters) => {
        const out = rest.render(
            "s1/mantle/orders/" + (path.startsWith("/") ? orderId : "") + path,
            {moquiSessionToken: "TestSessionToken", ...parameters},
            method
        )
        const told = Array.from(out.errorMessages || []).join(" ") + " " + out.output
        ec.message.clearErrors()
        return told
    }
}

feature("over REST an approved order's ship-to, facility and lines are refused and its handling is taken", {
    when() {
        const orderId = salesOrder([[productA, 2, 5]])
        call(O + "approve#Order", {orderId})
        const send = sender(orderId)
        ec.artifactExecution.enableAuthz()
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

const invoiced = orderId =>
    code(run("john.doe", "mantle.account.InvoiceServices.create#EntireOrderPartInvoice", {orderId, orderPartSeqId: "01"}))
feature("a person invoices no cancelled part of a sale, nor one being cancelled at the same moment, and a placed one goes on", {
    when() {
        const [placed, cancelled, cancelling] = [1, 2, 3].map(() => salesOrder([[productA, 2, 5]]))
        const key = {orderId: cancelling, orderPartSeqId: "01"}
        call("update#mantle.order.OrderPart", {...key, orderId: cancelled, statusId: "OrderCancelled"})
        const told = parallel(
            2,
            (index, key) => {
                login("john.doe")
                ec.artifactExecution.disableAuthz()
                try {
                    ec.transaction.runRequireNew(30, "Not done", () => {
                        if (index) {
                            sleep(200)
                            return call("mantle.account.InvoiceServices.create#EntireOrderPartInvoice", key)
                        }
                        call("update#mantle.order.OrderPart", {...key, statusId: "OrderCancelled"})
                        return sleep(500)
                    })
                    return ""
                } catch (error) {
                    ec.message.clearErrors()
                    return String(error.message)
                }
            },
            key,
            {timeout: 30, transaction: false}
        )
        return {placed: invoiced(placed), cancelled: invoiced(cancelled), told}
    },
    then(r) {
        r.placed === ""
        r.cancelled === "ORDER_STATE_INVALID"
        r.told[0] === "" && r.told[1].includes("ORDER_STATE_INVALID")
    }
})

feature(
    "a line under another line is in its part: a person puts none under another part's line, and a moved line takes its own along",
    {
        when() {
            const orderId = salesOrder([[productA, 2, 10]], {part2: [[productB, 1, 6]]})
            const lineOf = orderPartSeqId =>
                rows("mantle.order.OrderItem", {orderId, orderPartSeqId}).find(
                    row => row.productId === (orderPartSeqId === "01" ? productA : productB)
                ).orderItemSeqId
            const [first, second] = ["01", "02"].map(lineOf)
            const discount = {orderId, orderPartSeqId: "02", itemTypeEnumId: "ItemDiscount", quantity: 1, unitAmount: -1}
            const add = parentItemSeqId => run(state.desk, O + "create#OrderItem", {...discount, parentItemSeqId})
            const own = add(second)
            const nested = add(own.orderItemSeqId)
            const change = fields =>
                run(state.desk, O + "update#OrderItem", {orderId, orderItemSeqId: own.orderItemSeqId, ...fields})
            const told = {
                under: add(first),
                putUnder: change({parentItemSeqId: first, unitAmount: -1}),
                movedAlone: change({orderPartSeqId: "01", unitAmount: -1}),
                unknown: add("99")
            }
            const lines = rows("mantle.order.OrderItem", {orderId}).length
            const moved = run(state.desk, O + "update#OrderItem", {
                orderId,
                orderItemSeqId: second,
                orderPartSeqId: "01",
                unitAmount: 6
            })
            logout()
            const system = call(O + "create#OrderItem", {...discount, parentItemSeqId: first})
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            return {
                errors: [own, nested, moved].map(out => out.error),
                told,
                lines,
                parts: [second, own.orderItemSeqId, nested.orderItemSeqId].map(seq => itemOf(orderId, seq).orderPartSeqId),
                total: n(partOf(orderId).partTotal),
                system: system.orderItemSeqId
            }
        },
        then(r) {
            r.errors == ["", "", ""]
            Object.values(r.told).map(code) == Array(4).fill("PARENT_LINE_OTHER_PART")
            r.lines === 4
            r.parts == ["01", "01", "01"]
            r.total === 24
            !!r.system
        }
    }
)

// (from here on the seller's approval setting stays on)
feature(
    "an approved part keeps the order's currency, store and other terms whatever the setting, and its name and references stay free",
    {
        when() {
            const partApproved = () => {
                const orderId = salesOrder([[productA, 2, 10]], {part2: [[productB, 1, 6]]})
                call(O + "update#OrderStatus", {orderId, orderPartSeqId: "01", statusId: "OrderApproved"})
                return orderId
            }
            const terms = {
                currencyUomId: "EUR",
                productStoreId: "POPC_DEFAULT",
                orderPurposeEnumId: "OrpRecurringTemplate",
                organizationPartyId: "SAC_CUST"
            }
            const tried = orderId => {
                const change = values => code(run(state.desk, O + "update#OrderHeader", {orderId, ...values}))
                const {currencyUomId, enteredByPartyId} = orderOf(orderId)
                // who entered the order stays, whoever changes its name
                return {
                    terms: Object.keys(terms).map(name => change({[name]: terms[name]})),
                    free: change({orderName: "Spring", externalId: "X-" + orderId, currencyUomId, enteredByPartyId: "SAC_CUST"}),
                    name: orderOf(orderId).orderName,
                    entered: orderOf(orderId).enteredByPartyId === enteredByPartyId,
                    currency: orderOf(orderId).currencyUomId
                }
            }
            const off = tried(partApproved())
            const waiting = salesOrder([[productA, 2, 10]])
            const placed = run(state.desk, O + "update#OrderHeader", {orderId: waiting, currencyUomId: "EUR"}).error
            const policy = {
                salesPolicyId: "SAC_POLICY",
                organizationPartyId: org,
                fromDate: lib.since,
                orderApprovalRequired: "Y"
            }
            call("create#mantle.sales.policy.SalesPolicy", policy)
            return {off, on: tried(partApproved()), placed}
        },
        then(r) {
            const told = {terms: Array(4).fill("ORDER_APPROVED"), free: "", name: "Spring", entered: true, currency: "USD"}
            r.off == told
            r.on == told
            r.placed === ""
        }
    }
)

feature("with the approval setting on, a person invoices a sale once it is approved", {
    when() {
        const orderId = salesOrder([[productA, 2, 5]])
        const placed = invoiced(orderId)
        call(O + "update#OrderStatus", {orderId, orderPartSeqId: "01", statusId: "OrderApproved"})
        return {placed, approved: invoiced(orderId)}
    },
    then(r) {
        r.placed === "ORDER_STATE_INVALID"
        r.approved === ""
    }
})

feature("with the approval setting on, a part not approved changes over REST while another is approved, as on the order's page", {
    when() {
        const orderId = salesOrder([[productA, 2, 5]], {part2: [[productB, 1, 6]]})
        call(O + "update#OrderStatus", {orderId, orderPartSeqId: "01", statusId: "OrderApproved"})
        const lineOf = orderPartSeqId =>
            rows("mantle.order.OrderItem", {orderId, orderPartSeqId}).find(row => row.productId).orderItemSeqId
        const [first, second] = ["01", "02"].map(lineOf)
        const send = sender(orderId)
        const changes = (orderPartSeqId, orderItemSeqId) => ({
            address: send("patch", "/parts/" + orderPartSeqId, {postalContactMechId: state.address2}),
            shippingInfo: send("put", "/shippingBilling", {orderPartSeqId, shippingPostalContactMechId: state.address2}),
            line: send("patch", "/items/" + orderItemSeqId, {quantity: 3}),
            productItem: send("patch", "/productItems/" + orderItemSeqId, {quantity: 4}),
            created: send("post", "/items", {orderPartSeqId, productId: productA, quantity: 1, unitAmount: 5}),
            shipping: send("post", "/parts/" + orderPartSeqId + "/shipping/calculate", {})
        })
        ec.artifactExecution.enableAuthz()
        const approved = changes("01", first)
        const placed = changes("02", second)
        const across = {
            moved: send("patch", "/items/" + second, {orderPartSeqId: "01"}),
            movedOut: send("patch", "/items/" + first, {orderPartSeqId: "02"}),
            whole: send("post", "/salesTax/calculate", {}),
            newPart: send("post", "/parts", {vendorPartyId: org, customerPartyId: "SAC_CUST"})
        }
        ec.artifactExecution.disableAuthz()
        const party = orderPartSeqId => {
            const key = {orderId, orderPartSeqId, partyId: "SAC_CUST2", roleTypeId: "CustomerBillTo"}
            return run("john.doe", O + "add#OrderPartParty", key)
        }
        return {
            approved,
            placed,
            across,
            parties: ["01", "02"].map(seq => code(party(seq))),
            quantities: [first, second].map(seq => n(itemOf(orderId, seq).quantity)),
            addresses: ["01", "02"].map(seq => partOf(orderId, seq).postalContactMechId === state.address2),
            statuses: ["01", "02"].map(seq => partOf(orderId, seq).statusId)
        }
    },
    then(r) {
        const refused = out => /(ORDER_APPROVED|PART_NOT_EDITABLE): /.test(out)
        Object.keys(r.approved).filter(name => !refused(r.approved[name])) == []
        Object.keys(r.across).filter(name => !refused(r.across[name])) == []
        Object.keys(r.placed).filter(name => /[A-Z]+_[A-Z_]+: /.test(r.placed[name])) == []
        r.parties == ["PART_NOT_EDITABLE", ""]
        r.quantities == [2, 4]
        r.addresses == [false, true]
        r.statuses == ["OrderApproved", "OrderPlaced"]
    }
})
