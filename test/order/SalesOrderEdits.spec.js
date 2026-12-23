// The direct edits of a sales order (mantle.order.SalesOrderServices, SalesOrderEdits.js) by the order desk, which has no read of
// Sales: a placed, a processing and a held order's lines, header, delivery, payments and promotion codes changed at the revision
// read, an old revision refused; an approved order, and a line shipped, being picked, billed or returned, refused; another
// organization's order answered as missing and Sales' reads still closed to the desk; an agent only proposes; a payment never more
// than the order's total, never authorized by an edit, and a gateway that takes the money at once kept to PAYMENT_EDIT; a store
// order's promotion code. Also the order record (OrderRecords.js) of an order of two parts, and a proposed change approved and applied
// in one step (OrderChanges.js propose). Standalone: the spec's own organizations, customer, facility, products, stock and users.
// Run: ./moq test mr-mantle --spec SalesOrderEdits
const S = "mantle.order.SalesOrderServices.",
    O = "mantle.order.OrderServices."
const org = "SOE_ORG",
    otherOrg = "SOE_OTHER",
    customer = "SOE_CUST",
    facility = "SOE_FAC",
    since = "2000-01-01T00:00:00Z"
const find = (entity, conditions = {}) => ec.entity.find(entity).condition(conditions).disableAuthz()
const one = (entity, conditions) => find(entity, conditions).one()
const rows = (entity, conditions) => Array.from(find(entity, conditions).list())
const n = value => (value == null ? 0 : Number(String(value)))
const code = out => (/([A-Z][A-Z0-9_]+):/.exec(out.error || "") || [])[1] || (out.error ? "ERROR" : "")
const state = {}

// a call as a user, in its own transaction so a refusal rolls back only itself: its result with its error text
function run(username, service, parameters) {
    login(username)
    ec.artifactExecution.disableAuthz()
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
function party(partyId, name, roleTypeId, typeId = "PtyOrganization") {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: typeId})
    if (typeId === "PtyOrganization") call("create#mantle.party.Organization", {partyId, organizationName: name})
    else call("create#mantle.party.Person", {partyId, firstName: name, lastName: "Spec"})
    if (roleTypeId) call("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
function user(partyId, permissions, organizationPartyId = org) {
    call("create#moqui.security.UserGroup", {userGroupId: partyId + "_G"})
    for (const userPermissionId of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: partyId + "_G", userPermissionId, fromDate: since})
    party(partyId, partyId, null, "PtyPerson")
    call("create#moqui.security.UserAccount", {
        userId: partyId,
        username: partyId.toLowerCase(),
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    call("create#moqui.security.UserGroupMember", {userId: partyId, userGroupId: partyId + "_G", fromDate: since})
    call("create#mantle.party.PartyRelationship", {
        fromPartyId: partyId,
        toPartyId: organizationPartyId,
        relationshipTypeEnumId: "PrtAgent",
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
    return partyId.toLowerCase()
}
const address = (address1, purpose = "PostalShippingDest", partyId = customer) =>
    call("mantle.party.ContactServices.create#PostalAddress", {
        partyId,
        address1,
        city: "Springfield",
        postalCode: "11111",
        countryGeoId: "USA",
        contactMechPurposeId: purpose
    }).contactMechId
const paymentMethod = (ownerPartyId, paymentGatewayConfigId) =>
    call("mantle.account.PaymentMethodServices.store#PaymentMethodInfo", {
        partyId: ownerPartyId,
        paymentMethodTypeEnumId: "PmtCreditCard",
        firstNameOnAccount: "Order",
        lastNameOnAccount: "Edits",
        cardNumber: "4111111111111111",
        expireMonth: "12",
        expireYear: "2030",
        paymentMethod: {paymentGatewayConfigId}
    }).paymentMethodId
const addLines = (orderId, orderPartSeqId, lines) => {
    for (const [productId, quantity, unitAmount] of lines)
        call(O + "add#OrderProductQuantity", {orderId, orderPartSeqId, productId, quantity, unitAmount, requireInventory: false})
}
const shipTo = (orderId, orderPartSeqId) =>
    call(O + "set#OrderBillingShippingInfo", {
        orderId,
        orderPartSeqId,
        shippingPostalContactMechId: state.address,
        carrierPartyId: "_NA_",
        shipmentMethodEnumId: "ShMthGround"
    })
// a sales order of the organization ([productId, quantity, unitAmount] lines) placed, with a second part when it has lines
function salesOrder(lines, {vendor = org, part2} = {}) {
    const {orderId, orderPartSeqId} = call(O + "create#Order", {
        vendorPartyId: vendor,
        customerPartyId: customer,
        currencyUomId: "USD",
        facilityId: vendor === org ? facility : null
    })
    addLines(orderId, orderPartSeqId, lines)
    shipTo(orderId, orderPartSeqId)
    if (part2) {
        const part = call(O + "create#OrderPart", {
            orderId,
            vendorPartyId: vendor,
            customerPartyId: customer,
            facilityId: facility
        })
        addLines(orderId, part.orderPartSeqId, part2)
        shipTo(orderId, part.orderPartSeqId)
    }
    call(O + "place#Order", {orderId})
    return orderId
}
const orderOf = orderId => one("mantle.order.OrderHeader", {orderId})
const partOf = (orderId, orderPartSeqId = "01") => one("mantle.order.OrderPart", {orderId, orderPartSeqId})
const itemOf = (orderId, orderItemSeqId) => one("mantle.order.OrderItem", {orderId, orderItemSeqId})
const revisionOf = orderId => n(orderOf(orderId).orderRevision || 1)
const reserved = (orderId, orderItemSeqId) =>
    rows("mantle.product.issuance.AssetReservation", {orderId, orderItemSeqId}).reduce((sum, row) => sum + n(row.quantity), 0)
// an edit as the order desk, at the order's own revision unless one is given
const edit = (service, orderId, parameters = {}, username = state.desk) =>
    run(username, S + service, Object.assign({orderId, orderRevision: revisionOf(orderId)}, parameters))
const hold = orderId => call(O + "hold#Order", {orderId, holdTypeEnumId: "OhtManual", holdComment: "Spec"}).orderHoldReasonId

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of [org, otherOrg]) party(partyId, partyId, "OrgInternal")
        call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
            organizationPartyId: org,
            sourcePartyId: "DefaultSettings",
            baseCurrencyUomId: "USD"
        })
        call("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {
            organizationPartyId: org,
            filterDate: ec.user.nowTimestamp
        })
        party(customer, "Order Edits Customer", "Customer")
        party("SOE_CUST2", "Another Customer", "Customer")
        state.address = address("1 Edit Street")
        state.address2 = address("2 Edit Street")
        state.foreignAddress = address("3 Edit Street", "PostalShippingDest", "SOE_CUST2")
        state.method = paymentMethod(customer, "TEST_APPROVE")
        state.foreignMethod = paymentMethod("SOE_CUST2", "TEST_APPROVE")
        const deskPermissions = ["SALES_ORDER_EDIT", "ORDER_CHANGE_APPLY", "ORDER_CHANGE_HOLD_RELEASE", "PRICE_VIEW"]
        state.desk = user("SOE_DESK", deskPermissions)
        state.outsider = user("SOE_OUTSIDER", deskPermissions, otherOrg)
        state.agent = user("SOE_AGENT", ["ORDER_CHANGE_REQUEST", "PRICE_VIEW"])
        // a Sales user of the organization's orders, who also proposes, approves and applies changes
        state.sales = user("SOE_SALES", [
            "SALES_TEAM_VIEW",
            "SALES_ORDER_EDIT",
            "SALES_ORDER_CHANGE",
            "SALES_APPROVE",
            "ORDER_CHANGE_REQUEST",
            "ORDER_CHANGE_HOLD_RELEASE"
        ])
        state.reader = user("SOE_READER", ["SALES_TEAM_VIEW"])
        state.storeDesk = user("SOE_STORE", deskPermissions, "ORG_ZIZI_RETAIL")
        call("create#mantle.facility.Facility", {facilityId: facility, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: org})
        call("create#mantle.facility.FacilityLocation", {
            facilityId: facility,
            locationSeqId: "PICK1",
            locationTypeEnumId: "FltPick"
        })
        for (const productId of ["SOE_A", "SOE_B"]) {
            call("create#mantle.product.Product", {
                productId,
                productName: productId,
                productTypeEnumId: "PtAsset",
                assetTypeEnumId: "AstTpInventory",
                amountUomId: "OTH_ea",
                ownerPartyId: org
            })
            call("create#mantle.product.ProductPrice", {
                productId,
                vendorPartyId: org,
                pricePurposeEnumId: "PppPurchase",
                priceTypeEnumId: "PptCurrent",
                fromDate: since,
                minQuantity: 1,
                price: 7,
                priceUomId: "USD"
            })
            call("mantle.product.AssetServices.receive#Asset", {
                productId,
                quantity: 100,
                facilityId: facility,
                locationSeqId: "PICK1",
                ownerPartyId: org,
                assetTypeEnumId: "AstTpInventory",
                statusId: "AstAvailable",
                acquireCost: 2,
                acquireCostUomId: "USD"
            })
        }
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

feature("the order desk edits a placed order's lines at the revision it read, and the second of two edits is refused", {
    when() {
        const orderId = salesOrder([
            ["SOE_A", 4, 5],
            ["SOE_B", 2, 6]
        ])
        const read = revisionOf(orderId)
        const line = {orderItemSeqId: "01", quantity: 3}
        const refusals = {
            agent: code(edit("store#SalesOrderLine", orderId, line, state.agent)),
            outsider: code(edit("store#SalesOrderLine", orderId, line, state.outsider)),
            noRevision: code(edit("store#SalesOrderLine", orderId, Object.assign({orderRevision: 0}, line))),
            sales: run(state.desk, S + "get#SalesOrder", {orderId}).orderFound,
            list: n(run(state.desk, "mantle.sales.SalesWorkspaceServices.find#SalesOrders", {}).ordersListCount)
        }
        const changed = edit("store#SalesOrderLine", orderId, line)
        const second = edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", quantity: 9, orderRevision: read})
        const after = {item: itemOf(orderId, "01"), reserved: reserved(orderId, "01"), total: orderOf(orderId).grandTotal}
        const notAll = edit("add#SalesOrderLines", orderId, {
            lines: [
                {productId: "SOE_A", quantity: 1},
                {productId: "SOE_NONE", quantity: 1}
            ]
        })
        const lineCount = rows("mantle.order.OrderItem", {orderId}).length
        const quick = edit("add#SalesOrderLines", orderId, {
            lines: [
                {productId: "SOE_A", quantity: 1},
                {productId: "SOE_B", quantity: 2}
            ]
        })
        const [firstId, secondId] = Array.from(quick.orderItemSeqIds || [])
        const added = itemOf(orderId, firstId)
        const addedReserved = reserved(orderId, secondId)
        // a line whose stock reservation is in the stock history is closed, not deleted; a charge is deleted
        const kept = edit("delete#SalesOrderLine", orderId, {orderItemSeqId: firstId})
        const keptClosed = edit("close#SalesOrderLine", orderId, {orderItemSeqId: firstId})
        const charge = edit("store#SalesOrderLine", orderId, {itemTypeEnumId: "ItemShipping", unitAmount: 3})
        const charged = n(orderOf(orderId).grandTotal)
        const deleted = edit("delete#SalesOrderLine", orderId, {orderItemSeqId: charge.orderItemSeqId})
        const closed = edit("close#SalesOrderLine", orderId, {orderItemSeqId: secondId})
        const closedAgain = edit("close#SalesOrderLine", orderId, {orderItemSeqId: secondId})
        return {
            read,
            refusals,
            changed,
            second,
            after,
            notAll,
            lineCount,
            quick,
            added,
            addedReserved,
            kept,
            keptClosed,
            charge,
            charged,
            deleted,
            gone: itemOf(orderId, charge.orderItemSeqId || "NONE"),
            closed,
            closedAgain,
            closedItem: itemOf(orderId, secondId),
            closedReserved: reserved(orderId, secondId),
            order: orderOf(orderId)
        }
    },
    then(r) {
        r.refusals.agent === "RECORD_UNAVAILABLE"
        r.refusals.outsider === "RECORD_UNAVAILABLE"
        r.refusals.noRevision === "REVISION_CHANGED"
        // the reach is the one order's: nothing of Sales opens
        r.refusals.sales === false
        r.refusals.list === 0
        r.changed.error === ""
        r.changed.orderRevision > r.read
        code(r.second) === "REVISION_CHANGED"
        n(r.after.item.quantity) === 3
        // the price agreed stays, not the calculated 7
        n(r.after.item.unitAmount) === 5
        r.after.reserved === 3
        n(r.after.total) === 27
        code(r.notAll) === "PRODUCT_REQUIRED"
        r.notAll.error.includes("Item 2 (SOE_NONE)")
        r.lineCount === 2
        r.quick.error === ""
        n(r.added.unitAmount) === 7
        r.addedReserved === 2
        code(r.kept) === "LINE_RECORDED"
        r.keptClosed.error === ""
        r.charge.error === ""
        r.charged === 27 + 14 + 3
        r.deleted.error === ""
        r.gone == null
        r.closed.error === ""
        code(r.closedAgain) === "NOTHING_TO_CANCEL"
        n(r.closedItem.quantity) === 0
        n(r.closedItem.quantityCancelled) === 2
        r.closedReserved === 0
        n(r.order.grandTotal) === 27
        r.order.statusId === "OrderPlaced"
    }
})

feature("a processing and a held order take edits, an approved one does not; a held one is approved again after an edit", {
    when() {
        const orderId = salesOrder([["SOE_A", 2, 5]])
        call(O + "update#OrderStatus", {orderId, statusId: "OrderProcessing"})
        const processing = edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", quantity: 3})
        call(O + "approve#Order", {orderId})
        const approved = ["store#SalesOrderLine", "delete#SalesOrderLine", "close#SalesOrderLine"].map(service =>
            code(edit(service, orderId, {orderItemSeqId: "01", quantity: 4}))
        )
        const approvedOthers = [
            edit("update#SalesOrder", orderId, {orderName: "Name"}),
            edit("update#SalesOrderPart", orderId, {shippingInstructions: "Ring"}),
            edit("add#SalesOrderPayment", orderId, {paymentInstrumentEnumId: "PiPersonalCheck"}),
            edit("cancel#SalesOrder", orderId, {reason: "Spec"}),
            edit("cancel#SalesOrderRemainder", orderId)
        ].map(code)
        const orderHoldReasonId = hold(orderId)
        const before = one("mantle.order.OrderHoldReason", {orderHoldReasonId}).returnStatusId
        const held = edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", quantity: 4})
        const after = one("mantle.order.OrderHoldReason", {orderHoldReasonId}).returnStatusId
        const cancelled = edit("cancel#SalesOrder", orderId, {reason: "The customer changed their mind"})
        return {
            processing,
            approved,
            approvedOthers,
            before,
            held,
            after,
            cancelled,
            order: orderOf(orderId),
            reserved: reserved(orderId, "01")
        }
    },
    then(r) {
        r.processing.error === ""
        r.processing.statusId === "OrderProcessing"
        r.approved.every(value => value === "ORDER_APPROVED")
        r.approvedOthers.every(value => value === "ORDER_APPROVED")
        r.before === "OrderApproved"
        r.held.error === ""
        r.held.statusId === "OrderHold"
        r.after === "OrderPlaced"
        r.cancelled.error === ""
        r.order.statusId === "OrderCancelled"
        r.reserved === 0
    }
})

feature("a line shipped, being picked, billed or returned takes no edit, and a part on a shipment keeps its delivery", {
    when() {
        const orderId = salesOrder([
            ["SOE_A", 2, 5],
            ["SOE_B", 3, 5]
        ])
        call(O + "approve#Order", {orderId})
        const {shipmentId} = call("mantle.shipment.ShipmentServices.create#OrderPartShipment", {orderId, orderPartSeqId: "01"})
        const sourceOf = seq => rows("mantle.shipment.ShipmentItemSource", {orderId, orderItemSeqId: seq})[0]
        hold(orderId)
        const line = (seq, service = "store#SalesOrderLine") => code(edit(service, orderId, {orderItemSeqId: seq, quantity: 1}))
        const planned = {delete: line("02", "delete#SalesOrderLine")}
        planned.delivery = code(edit("update#SalesOrderPart", orderId, {postalContactMechId: state.address2}))
        planned.instructions = edit("update#SalesOrderPart", orderId, {shippingInstructions: "Ring twice"}).error
        const key = {shipmentItemSourceId: sourceOf("02").shipmentItemSourceId}
        call("update#mantle.shipment.ShipmentItemSource", Object.assign({quantityPicked: 1}, key))
        const picked = line("02")
        call("update#mantle.shipment.ShipmentItemSource", Object.assign({quantityPicked: 0}, key))
        const {returnId} = call("create#mantle.order.return.ReturnHeader", {
            statusId: "ReturnRequested",
            customerPartyId: customer,
            vendorPartyId: org
        })
        call("create#mantle.order.return.ReturnItem", {
            returnId,
            returnItemSeqId: "01",
            orderId,
            orderItemSeqId: "02",
            productId: "SOE_B",
            returnQuantity: 1,
            statusId: "ReturnRequested"
        })
        const returned = line("02")
        call("update#mantle.order.return.ReturnHeader", {returnId, statusId: "ReturnCancelled"})
        const {assetId} = rows("mantle.product.asset.Asset", {productId: "SOE_A", ownerPartyId: org})[0]
        call("create#mantle.product.issuance.AssetIssuance", {
            orderId,
            orderItemSeqId: "01",
            shipmentId,
            assetId,
            productId: "SOE_A",
            quantity: 1,
            issuedDate: ec.user.nowTimestamp
        })
        const packed = line("01")
        const cancel = code(edit("cancel#SalesOrder", orderId, {reason: "Spec"}))
        // shipped, before anything of the order is billed
        ec.entity.makeValue("mantle.shipment.Shipment").setAll({shipmentId, statusId: "ShipShipped"})
        ec.entity.find("mantle.shipment.Shipment").condition({shipmentId}).disableAuthz().updateAll({statusId: "ShipShipped"})
        const shipped = line("01")
        const {invoiceId} = call("create#mantle.account.invoice.Invoice", {
            invoiceTypeEnumId: "InvoiceSales",
            fromPartyId: org,
            toPartyId: customer,
            statusId: "InvoiceInProcess",
            currencyUomId: "USD",
            invoiceDate: ec.user.nowTimestamp
        })
        call("create#mantle.order.OrderItemBilling", {orderId, orderItemSeqId: "02", invoiceId, quantity: 1, amount: 5})
        const billed = line("02")
        const billedTerm = code(edit("update#SalesOrder", orderId, {settlementTermId: "Net30"}))
        const billedName = edit("update#SalesOrder", orderId, {orderName: "Named", otherPartyOrderId: "PO 7"}).error
        return {planned, picked, returned, packed, cancel, shipped, billed, billedTerm, billedName, part: partOf(orderId)}
    },
    then(r) {
        r.planned.delete === "LINE_ON_SHIPMENT"
        r.planned.delivery === "PART_ON_SHIPMENT"
        r.planned.instructions === ""
        r.picked === "ACTIVE_PICK"
        r.returned === "ALREADY_RETURNED"
        r.packed === "ACTIVE_PICK"
        r.cancel === "ACTIVE_PICK"
        r.shipped === "ALREADY_SHIPPED"
        r.billed === "PART_BILLED"
        r.billedTerm === "PART_BILLED"
        r.billedName === ""
        r.part.shippingInstructions === "Ring twice"
        r.part.otherPartyOrderId === "PO 7"
    }
})

feature("the second part of an order takes its own line and delivery, to its customer's addresses alone", {
    when() {
        const orderId = salesOrder([["SOE_A", 1, 5]], {part2: [["SOE_B", 1, 6]]})
        const newLine = {productId: "SOE_A", quantity: 2, unitAmount: 4, overrideReason: "Agreed"}
        const noPart = edit("store#SalesOrderLine", orderId, newLine)
        const stored = edit("store#SalesOrderLine", orderId, Object.assign({orderPartSeqId: "02"}, newLine))
        const foreign = edit("update#SalesOrderPart", orderId, {orderPartSeqId: "02", postalContactMechId: state.foreignAddress})
        const dates = edit("update#SalesOrderPart", orderId, {
            orderPartSeqId: "02",
            shipAfterDate: "2030-02-02 00:00:00",
            shipBeforeDate: "2030-01-01 00:00:00"
        })
        const moved = edit("update#SalesOrderPart", orderId, {
            orderPartSeqId: "02",
            postalContactMechId: state.address2,
            carrierAndShipmentMethod: "_NA_:ShMthNextDay",
            shipBeforeDate: "2030-01-01 00:00:00",
            isGift: "Y",
            giftMessage: "Enjoy"
        })
        const read = revisionOf(orderId)
        const typed = edit("update#SalesOrderPart", orderId, {
            orderPartSeqId: "02",
            address: {address1: "9 New Road", city: "Shelbyville", postalCode: "22222", countryGeoId: "USA"}
        })
        const typedTo = one("mantle.party.contact.PostalAddress", {contactMechId: partOf(orderId, "02").postalContactMechId})
        return {
            noPart,
            stored,
            item: itemOf(orderId, stored.orderItemSeqId),
            foreign,
            dates,
            moved,
            read,
            typed,
            typedTo,
            part1: partOf(orderId, "01"),
            part2: partOf(orderId, "02")
        }
    },
    then(r) {
        code(r.noPart) === "PART_REQUIRED"
        r.stored.error === ""
        r.item.orderPartSeqId === "02"
        n(r.item.unitAmount) === 4
        n(r.part2.partTotal) === 14
        code(r.foreign) === "ADDRESS_INVALID"
        code(r.dates) === "DATE_INVALID"
        r.moved.error === ""
        r.typed.error === ""
        r.typed.orderRevision > r.read
        r.typedTo.address1 === "9 New Road"
        r.part2.shipmentMethodEnumId === "ShMthNextDay"
        r.part2.giftMessage === "Enjoy"
        r.part1.postalContactMechId === state.address
        r.part1.shipmentMethodEnumId === "ShMthGround"
    }
})

feature("payments: within the order's total, by its payer's method, authorized only when asked, a capture for PAYMENT_EDIT", {
    when() {
        const orderId = salesOrder([["SOE_A", 4, 5]])
        const paymentsOf = () => rows("mantle.account.payment.Payment", {orderId})
        const add = parameters => edit("add#SalesOrderPayment", orderId, parameters)
        const foreign = add({paymentMethodId: state.foreignMethod})
        const over = add({paymentMethodId: state.method, amount: 21})
        const added = add({paymentMethodId: state.method, amount: 12, operationKey: "soe-pay-1"})
        const repeated = add({paymentMethodId: state.method, amount: 12, operationKey: "soe-pay-1"})
        const rest = add({paymentInstrumentEnumId: "PiPersonalCheck"})
        const nothing = add({paymentInstrumentEnumId: "PiPersonalCheck"})
        const paymentId = added.paymentId
        const payment = () => one("mantle.account.payment.Payment", {paymentId})
        const lastUpdated = payment().lastUpdatedStamp
        const change = parameters =>
            edit(
                "update#SalesOrderPayment",
                orderId,
                Object.assign({paymentId, lastUpdated: payment().lastUpdatedStamp}, parameters)
            )
        const changed = change({amount: 11})
        const stale = change({amount: 10, lastUpdated})
        const tooMuch = change({amount: 13})
        // an edit of the order leaves the payments as they are
        const revision = revisionOf(orderId)
        const line = edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", quantity: 5})
        const untouched = payment()
        const authorize = (id = paymentId) =>
            edit("authorize#SalesOrderPayment", orderId, {
                paymentId: id,
                lastUpdated: one("mantle.account.payment.Payment", {paymentId: id}).lastUpdatedStamp
            })
        const noMethod = authorize(rest.paymentId)
        // a gateway that authorizes and captures in one call: the money taken, which is PAYMENT_EDIT's
        call("create#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: "SOE_SALE",
            paymentGatewayTypeEnumId: "PgtTest",
            description: "Spec sale",
            authorizeServiceName: "mantle.account.PaymentTestServices.authorizeAndCapture#Payment"
        })
        const gateway = paymentGatewayConfigId =>
            call("update#mantle.account.method.PaymentMethod", {paymentMethodId: state.method, paymentGatewayConfigId})
        gateway("SOE_SALE")
        const sale = authorize()
        gateway("TEST_DECLINE")
        const declined = authorize()
        gateway("TEST_APPROVE")
        const authorized = authorize()
        const again = authorize()
        const options = run(state.desk, S + "get#SalesOrderEditOptions", {orderId})
        return {
            foreign,
            over,
            added,
            repeated,
            rest,
            restAmount: one("mantle.account.payment.Payment", {paymentId: rest.paymentId}).amount,
            nothing,
            changed,
            stale,
            tooMuch,
            line,
            revision,
            untouched,
            noMethod,
            sale,
            declined,
            authorized,
            again,
            count: paymentsOf().length,
            optionsText: JSON.stringify(options),
            options
        }
    },
    then(r) {
        code(r.foreign) !== ""
        code(r.over) === "PAYMENT_EXCEEDS_ORDER"
        r.added.error === ""
        r.repeated.paymentId === r.added.paymentId
        n(r.restAmount) === 8
        code(r.nothing) === "NOTHING_DUE"
        r.changed.error === ""
        code(r.stale) === "REVISION_CHANGED"
        code(r.tooMuch) === "PAYMENT_EXCEEDS_ORDER"
        r.line.error === ""
        n(r.untouched.amount) === 11
        r.untouched.statusId === "PmntPromised"
        code(r.noMethod) === "PAYMENT_METHOD_REQUIRED"
        code(r.sale) === "CAPTURE_DENIED"
        r.declined.outcome === "declined"
        r.authorized.outcome === "authorized"
        r.authorized.paymentStatusId === "PmntAuthorized"
        code(r.again) === "PAYMENT_NOT_EDITABLE"
        r.count === 2
        r.options.paymentMethodOptions.length === 1
        r.options.paymentMethodOptions[0].label.endsWith("1111")
        r.optionsText.includes("4111") === false
        r.options.addressOptions.length >= 2
        r.options.addressOptions.some(row => row.value === state.foreignAddress) === false
        r.options.instrumentOptions.length > 1
    }
})

feature("a promotion code of a store's order, added and removed; a wrong one, and one on an order of no store, refused", {
    when() {
        const {orderId, orderPartSeqId} = call(O + "create#Order", {
            productStoreId: "POPC_DEFAULT",
            vendorPartyId: "ORG_ZIZI_RETAIL",
            customerPartyId: customer,
            currencyUomId: "USD"
        })
        addLines(orderId, orderPartSeqId, [["DEMO_1_1", 2, null]])
        shipTo(orderId, orderPartSeqId)
        call(O + "place#Order", {orderId})
        const discount = () => rows("mantle.order.OrderItem", {orderId, itemTypeEnumId: "ItemDiscount"}).length
        const before = discount()
        const store = (service, parameters) => edit(service, orderId, parameters, state.storeDesk)
        const wrong = store("add#SalesOrderPromoCode", {promoCode: "NO-SUCH-CODE"})
        const added = store("add#SalesOrderPromoCode", {promoCode: "TEST2"})
        const withCode = discount()
        const removed = store("remove#SalesOrderPromoCode", {promoCodeId: added.promoCodeId})
        const without = discount()
        const noStore = edit("add#SalesOrderPromoCode", salesOrder([["SOE_A", 1, 5]]), {promoCode: "TEST2"})
        return {before, wrong, added, withCode, removed, without, noStore}
    },
    then(r) {
        code(r.wrong) === "PROMO_CODE_REFUSED"
        r.added.error === ""
        r.withCode > r.before
        r.removed.error === ""
        r.without === r.before
        code(r.noStore) === "PROMO_STORE_ONLY"
    }
})

feature("the order desk takes a new order for its own organization, and none for another", {
    when() {
        const create = parameters => run(state.desk, S + "create#SalesOrder", Object.assign({currencyUomId: "USD"}, parameters))
        const foreign = create({customerPartyId: customer, organizationPartyId: otherOrg})
        const created = create({customerPartyId: customer, organizationPartyId: org})
        const {orderId} = created
        const line = edit("store#SalesOrderLine", orderId, {productId: "SOE_A", quantity: 2})
        const delivered = edit("update#SalesOrderPart", orderId, {postalContactMechId: state.address})
        const placed = edit("place#SalesOrder", orderId)
        const held = edit("hold#SalesOrder", orderId, {holdTypeEnumId: "OhtChange", holdComment: "Asked to wait"})
        const released = run(state.desk, S + "release#SalesOrderHold", {
            orderHoldReasonId: held.orderHoldReasonId,
            releaseComment: "Go on"
        })
        return {foreign, created, line, delivered, placed, held, released, order: orderOf(orderId)}
    },
    then(r) {
        code(r.foreign) === "ORGANIZATION_DENIED"
        r.created.error === ""
        r.line.error === ""
        r.delivered.error === ""
        r.placed.error === ""
        r.placed.outcome === "placed"
        r.held.error === ""
        r.held.outcome === "held"
        r.released.error === ""
        r.order.statusId === "OrderPlaced"
        n(r.order.grandTotal) === 14
    }
})

feature("the order record has every part with its lines, totals, holds, payments and what may be done, and why not", {
    when() {
        const orderId = salesOrder([["SOE_A", 4, 5]], {part2: [["SOE_B", 2, 6]]})
        edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", unitAmount: 4.5, overrideReason: "Agreed on the phone"})
        edit("add#SalesOrderPayment", orderId, {orderPartSeqId: "01", paymentMethodId: state.method, amount: 10})
        const record = (username, parameters = {}) =>
            run(username, "mantle.order.OrderRecordServices.get#OrderRecord", Object.assign({orderId}, parameters))
        const sales = record(state.sales)
        const totals = call(O + "get#OrderTotals", {orderId})
        hold(orderId)
        call(O + "hold#Order", {orderId, holdTypeEnumId: "OhtChange", holdComment: "Asked to wait"})
        const held = record(state.sales)
        for (const row of rows("mantle.order.OrderHoldReason", {orderId}))
            call("mantle.order.OrderServices.release#OrderHold", {
                orderHoldReasonId: row.orderHoldReasonId,
                releaseComment: "Spec"
            })
        call(O + "approve#Order", {orderId})
        const approved = record(state.sales)
        return {
            sales,
            totals,
            held,
            approved,
            reader: record(state.reader),
            desk: record(state.desk),
            agent: record(state.agent),
            commerce: record(state.sales, {appRoot: "Commerce"})
        }
    },
    then(r) {
        r.sales.error === ""
        r.sales.orderFound === true
        r.sales.parts.length === 2
        r.sales.parts[1].lines[0].productId === "SOE_B"
        r.sales.parts[1].shipTo.text.includes("1 Edit Street")
        r.sales.parts[0].methodText === "Ground Parcel"
        r.sales.totals.grandText === ec.l10n.formatCurrency(r.totals.orderTotal ?? r.totals.grandTotal, "USD")
        r.sales.totals.productText === ec.l10n.formatCurrency(r.totals.productTotal, "USD")
        // the line's price with its source and its change, and its stock
        r.sales.parts[0].lines[0].priceSourceText === "Entered price"
        r.sales.parts[0].lines[0].priceReason === "Agreed on the phone"
        r.sales.parts[0].lines[0].priceHistory[0].fromText.includes("5.00")
        r.sales.parts[0].lines[0].reservedText === "4"
        r.sales.parts[0].lines[0].reservations[0].locationSeqId === "PICK1"
        r.sales.payments[0].methodText.endsWith("1111")
        r.sales.payments[0].can.authorize.allowed === true
        r.sales.alerts.some(row => row.key === "paymentDifference" && row.under && row.differenceText.includes("20.00"))
        r.sales.can.edit.allowed === true
        r.sales.parts[0].lines[0].can.delete.reason.includes("close it instead")
        r.sales.parts[0].can.createShipment.shown === false
        // two holds open: each in the alerts, a Manual one for its approver
        r.held.holds.length === 2
        r.held.alerts.filter(row => row.key === "hold").length === 2
        r.held.can.edit.allowed === true
        r.approved.can.edit.shown === true
        r.approved.can.edit.allowed === false
        r.approved.can.edit.reason.includes("propose a change")
        r.approved.parts[0].lines[0].can.edit.allowed === false
        r.approved.can.proposeChange.allowed === true
        // a reader sees the order without its payments and changes nothing; the desk's reach is no read of Sales
        r.reader.orderFound === true
        r.reader.payments.length === 0
        r.reader.can.edit.shown === false
        r.desk.orderFound === false
        r.agent.orderFound === false
        code(r.commerce) === "PERMISSION_DENIED"
    }
})

feature(
    "a proposed change is approved and applied in one step only where the service policy and the user's permissions allow it",
    {
        when() {
            const orderId = salesOrder([["SOE_A", 4, 5]])
            call(O + "approve#Order", {orderId})
            const propose = (username, unitAmount, extra) =>
                run(
                    username,
                    "mantle.order.OrderChangeServices.propose#OrderChange",
                    Object.assign(
                        {
                            orderId,
                            orderChangeKindEnumId: "OckPrice",
                            reason: "Agreed",
                            lines: [{orderItemSeqId: "01", proposedUnitAmount: unitAmount}],
                            expectedOrderRevision: revisionOf(orderId),
                            applyNow: true
                        },
                        extra
                    )
                )
            const priceNow = () => n(itemOf(orderId, "01").unitAmount)
            const noPolicy = propose(state.sales, 4)
            const afterNoPolicy = priceNow()
            call("create#mantle.request.support.ServicePolicy", {
                organizationPartyId: org,
                orderChangeSelfApproval: "Y",
                fromDate: since
            })
            const agent = propose(state.agent, 4)
            const outsider = propose(state.outsider, 4)
            const noRevision = propose(state.sales, 4, {expectedOrderRevision: null})
            const stale = propose(state.sales, 4, {expectedOrderRevision: 1})
            const beforeApplied = priceNow()
            const applied = propose(state.sales, 4)
            return {
                noPolicy,
                afterNoPolicy,
                agent,
                outsider,
                noRevision,
                stale,
                beforeApplied,
                applied,
                price: priceNow(),
                request: one("mantle.request.Request", {requestId: applied.requestId}),
                waiting: one("mantle.request.Request", {requestId: agent.requestId})
            }
        },
        then(r) {
            r.noPolicy.error === ""
            r.noPolicy.outcome === "waiting"
            r.noPolicy.reason !== ""
            r.afterNoPolicy === 5
            r.agent.error === ""
            r.agent.outcome === "waiting"
            r.agent.reason.includes("SALES_APPROVE")
            r.waiting.statusId === "ReqSubmitted"
            code(r.outsider) === "PERMISSION_DENIED"
            code(r.noRevision) === "REVISION_REQUIRED"
            code(r.stale) === "STALE_ORDER"
            r.beforeApplied === 5
            r.applied.error === ""
            r.applied.outcome === "applied"
            r.price === 4
            r.request.statusId === "ReqCompleted"
        }
    }
)
