// Purchasing's supplier returns (impl-purchasing P8; design-purchasing §9 ReturnDetail): a buyer holding SUPPLIER_RETURN_AUTHORIZE
// authorizes a supplier return of their organization with the supplier's RMA, which makes its outbound shipment, and records
// a later RMA number; a return with no items, another organization's and a user without the permission (a customer return's
// authorizer, RETURN_AUTHORIZE, among them) are refused. A
// replacement (PURCHASE_ORDER_EDIT) of an authorized return is a purchase order from the supplier at no price, approved, with
// its expected receipt, linked from the return item, never more than the item leaves open; a retry answers the first. Mantle's
// own response processing at authorization orders nothing for a supplier return, so the replacement is this service's. With
// the buying policy's approval gate on, the replacement (zero total) is still approved: it commits no new spend.
// Standalone: a spec-local organization, supplier, facility and users, with artifact authorization disabled (the rules are
// the services' own permission checks). Run: ./moq test mr-mantle --spec PurchaseReturns
const helper = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const svc = (name, p) => helper().call(name, p)
const one = (entity, key) => helper().lib.one(entity, key)
const rows = (entity, key) => helper().lib.rows(entity, key)
const prefix = "PUR_RET_SPEC"
const org = prefix + "_ORG",
    otherOrg = prefix + "_ORG2",
    supplier = prefix + "_SUPPLIER",
    facility = prefix + "_WH",
    product = "DEMO_1_1"
const R = "mantle.order.ReturnServices."
const users = {}
const ids = {}
let keySeq = 0
const key = () => prefix + "-" + Date.now() + "-" + ++keySeq

function party(partyId, name, roleTypeId) {
    svc("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    svc("create#mantle.party.Organization", {partyId, organizationName: name})
    svc("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
function user(kind, permissions, organizationPartyId = org) {
    const id = prefix + "_" + kind.toUpperCase()
    users[kind] = id
    svc("create#moqui.security.UserGroup", {userGroupId: id, description: "Purchase returns " + kind})
    for (const permission of permissions)
        svc("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId: permission, fromDate: 0})
    svc("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    svc("create#moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    svc("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: 0})
    svc("create#mantle.party.PartyRelationship", {
        partyRelationshipId: id,
        fromPartyId: id,
        toPartyId: organizationPartyId,
        relationshipTypeEnumId: "PrtAgent",
        fromDate: 0
    })
}
// The call as the user: its out-map, or the refusal's message in `error`.
function as(kind, name, p) {
    login(users[kind])
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(name).parameters(p).requireNewTransaction(true).call() || {}
        if (ec.message.hasError()) return {error: ec.message.getErrorsString()}
        return Object.assign({error: ""}, out)
    } catch (error) {
        return {error: String(error.message)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
    }
}
// F-P8-4: an approved order of eight at 5.00, received and accepted; its order line and receipt. Bought in another unit
// (quantityUomId), its stock received is the pieces given.
function received(quantity, {productId = product, unitAmount = 5, quantityUomId = null, pieces = quantity} = {}) {
    const order = svc("mantle.order.OrderServices.create#Order", {
        customerPartyId: org,
        vendorPartyId: supplier,
        currencyUomId: "USD",
        facilityId: facility
    })
    const item = svc("mantle.order.OrderServices.add#OrderProductQuantity", {
        orderId: order.orderId,
        orderPartSeqId: order.orderPartSeqId,
        productId,
        quantity,
        unitAmount,
        itemTypeEnumId: "ItemInventory"
    })
    if (quantityUomId)
        svc("update#mantle.order.OrderItem", {orderId: order.orderId, orderItemSeqId: item.orderItemSeqId, quantityUomId})
    svc("mantle.order.OrderServices.place#Order", {orderId: order.orderId})
    svc("mantle.order.OrderServices.approve#Order", {orderId: order.orderId})
    const shipment = svc("mantle.shipment.ShipmentServices.create#OrderPartShipment", {
        orderId: order.orderId,
        orderPartSeqId: "01",
        destinationFacilityId: facility
    })
    svc("mantle.shipment.ShipmentServices.receive#ShipmentProduct", {
        shipmentId: shipment.shipmentId,
        productId,
        quantityAccepted: pieces,
        quantityRejected: 0,
        facilityId: facility
    })
    const receipt = rows("mantle.product.receipt.AssetReceipt", {shipmentId: shipment.shipmentId})[0]
    return {orderId: order.orderId, orderItemSeqId: item.orderItemSeqId, assetReceiptId: receipt.assetReceiptId}
}
const SHIPPED_AT = "2025-01-15T12:00:00Z"
const ms = value => (value == null ? null : Number(value))
// A supplier return of released stock of the receipt, authorized, issued and shipped by the warehouse.
function sentBack(source, quantity, response) {
    const returnId = svc(R + "create#ReturnFromOrder", {orderId: source.orderId, orderPartSeqId: "01"}).returnId
    const added = as("buyer", R + "add#ReceiptToReturn", {
        returnId,
        assetReceiptId: source.assetReceiptId,
        returnQuantity: quantity,
        returnResponseEnumId: response
    })
    const authorized = as("buyer", R + "authorize#SupplierReturn", {returnId, supplierRmaId: "RMA-" + returnId})
    const shipmentId = authorized.result?.shipmentId
    const issued = as("warehouse", "mantle.shipment.WarehouseTaskServices.issue#SupplierReturnStock", {
        operationKey: key(),
        shipmentId,
        returnId,
        returnItemSeqId: added.returnItemSeqId,
        quantity
    })
    const shipped = as("warehouse", "mantle.shipment.WarehouseTaskServices.ship#SupplierReturn", {
        operationKey: key(),
        shipmentId,
        actualStartDate: SHIPPED_AT
    })
    return {
        returnId,
        returnItemSeqId: added.returnItemSeqId,
        shippedAt: ms(one("mantle.shipment.ShipmentRouteSegment", {shipmentId, shipmentRouteSegmentSeqId: "01"})?.actualStartDate),
        errors: [added, authorized, issued, shipped].map(r => r.error).join("")
    }
}
// The supplier's bill of one product line, taken in by AP.
function supplierBill(quantity, productId = product, amount = 5) {
    const invoiceId = as("ap", "mantle.account.InvoiceServices.import#Bill", {
        organizationPartyId: org,
        supplierPartyId: supplier,
        referenceNumber: prefix + "-" + key()
    }).invoiceId
    svc("mantle.account.InvoiceServices.create#InvoiceItem", {
        invoiceId,
        itemTypeEnumId: "ItemInventory",
        productId,
        quantity,
        amount
    })
    return invoiceId
}
// The bill as AP has it once it is approved.
function approve(invoiceId) {
    for (const statusId of ["InvoiceReceived", "InvoiceApproved"])
        if (one("mantle.account.invoice.InvoiceAndOrganization", {invoiceId, direction: "payable"}).statusId != statusId)
            ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js").set({invoiceId, direction: "payable", statusId})
}
const allocations = (invoiceId, source, quantity) => [
    {
        invoiceItemSeqId: rows("mantle.account.invoice.InvoiceItem", {invoiceId})[0].invoiceItemSeqId,
        orderId: source.orderId,
        orderItemSeqId: source.orderItemSeqId,
        assetReceiptId: source.assetReceiptId,
        quantity: String(quantity)
    }
]
const M = "mantle.account.InvoiceMatchServices."
// Bills of a received line as the supplier rounded them, each [quantity, price, discount] of it, linked to the line and its
// discount (the order's line discountSeqId).
function billed(source, parts, discountSeqId = null) {
    return parts.map(([quantity, amount, discount = 0]) => {
        const {invoiceId} = svc("mantle.account.InvoiceServices.create#Invoice", {fromPartyId: supplier, toPartyId: org,
            invoiceTypeEnumId: "InvoiceSales", currencyUomId: "USD", statusId: "InvoiceIncoming"})
        const line = (itemTypeEnumId, orderItemSeqId, quantity, amount) => {
            const {invoiceItemSeqId} = svc("mantle.account.InvoiceServices.create#InvoiceItem", {invoiceId, itemTypeEnumId, quantity, amount})
            svc("create#mantle.order.OrderItemBilling", {orderId: source.orderId, orderItemSeqId, invoiceId, invoiceItemSeqId, quantity, amount})
        }
        line("ItemInventory", source.orderItemSeqId, quantity, amount)
        if (discount) line("ItemDiscount", discountSeqId, 1, -discount)
        approve(invoiceId)
        return invoiceId
    })
}
// A settlement of a supplier return, all of it or the quantity given: its error, or each credit as [bill, amount].
function credited({returnId, returnItemSeqId}, billIds, quantity = null) {
    const request = {returnId, lineList: [{returnItemSeqId, quantity}]}
    const preview = as("ap", R + "preview#ReturnSettlement", request)
    const settled = as("ap", R + "settle#Return", {...request, previewVersion: preview.previewVersion, operationKey: key()})
    return preview.error || settled.error || Array.from(settled.creditInvoiceIds).map(invoiceId => {
        const memo = one("mantle.account.invoice.Invoice", {invoiceId})
        return [billIds.indexOf(memo.creditForInvoiceId), toDecimal(memo.invoiceTotal).toNumber()]
    })
}
const appliedMatch = invoiceId => one("mantle.account.invoice.InvoiceMatch", {invoiceId, statusId: "ImApplied"})
const openHolds = invoiceId => rows("mantle.account.invoice.InvoiceHold", {invoiceId}).filter(row => !row.releasedDate)
const returnOf = () => svc(R + "create#ReturnFromOrder", {orderId: ids.orderId, orderPartSeqId: "01"}).returnId

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        party(org, "Purchase returns organization", "OrgInternal")
        svc("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
            organizationPartyId: org,
            sourcePartyId: "DefaultSettings",
            baseCurrencyUomId: "USD"
        })
        svc("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: org, settings: {receiptInvoiceSelfBilledOnly: "Y"}, changeReason: "Spec switch"})
        party(otherOrg, "Purchase returns other organization", "OrgInternal")
        party(supplier, "Purchase returns supplier", "Supplier")
        svc("create#mantle.facility.Facility", {facilityId: facility, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: org})
        user("buyer", ["PURCHASE_ORDER_EDIT", "SUPPLIER_RETURN_AUTHORIZE"])
        user("customerReturns", ["PURCHASE_ORDER_EDIT", "RETURN_AUTHORIZE"])
        user("editor", ["PURCHASE_ORDER_EDIT"])
        user("reader", ["PURCHASE_APPROVE"])
        user("other", ["PURCHASE_ORDER_EDIT", "SUPPLIER_RETURN_AUTHORIZE"], otherOrg)
        // the bill match of returned stock (F-P8-4): the warehouse sends back, AP takes in, matches and settles
        user("warehouse", ["STOCK_ISSUE", "SHIPMENT_SHIP"])
        user("ap", ["PAYABLE_EDIT", "PAYABLE_VIEW", "PAYABLE_IMPORT", "INVOICE_MATCH"])
        svc("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {
            organizationPartyId: org,
            filterDate: ec.user.nowTimestamp
        })
        // ten bought at 5.00, six received and accepted (not delivered, so no receipt bill)
        const order = svc("mantle.order.OrderServices.create#Order", {
            customerPartyId: org,
            vendorPartyId: supplier,
            currencyUomId: "USD",
            facilityId: facility
        })
        svc("mantle.order.OrderServices.add#OrderProductQuantity", {
            orderId: order.orderId,
            orderPartSeqId: order.orderPartSeqId,
            productId: product,
            quantity: 10,
            unitAmount: 5,
            itemTypeEnumId: "ItemInventory"
        })
        svc("mantle.order.OrderServices.place#Order", {orderId: order.orderId})
        svc("mantle.order.OrderServices.approve#Order", {orderId: order.orderId})
        const shipment = svc("mantle.shipment.ShipmentServices.create#OrderPartShipment", {
            orderId: order.orderId,
            orderPartSeqId: "01",
            destinationFacilityId: facility
        })
        svc("mantle.shipment.ShipmentServices.receive#ShipmentProduct", {
            shipmentId: shipment.shipmentId,
            productId: product,
            quantityAccepted: 6,
            quantityRejected: 0,
            facilityId: facility
        })
        ids.orderId = order.orderId
        ids.assetReceiptId = rows("mantle.product.receipt.AssetReceipt", {shipmentId: shipment.shipmentId})[0].assetReceiptId
    },
    cleanupSpec() {
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature("a buyer authorizes a supplier return with the supplier's RMA; the refusals name their reason", {
    when() {
        ids.returnId = returnOf()
        ids.emptyReturnId = returnOf()
        const added = as("buyer", R + "add#ReceiptToReturn", {
            returnId: ids.returnId,
            assetReceiptId: ids.assetReceiptId,
            returnQuantity: 2,
            returnResponseEnumId: "RrspReplace"
        })
        const editor = as("editor", R + "authorize#SupplierReturn", {returnId: ids.returnId, supplierRmaId: "RMA-1"})
        const other = as("other", R + "authorize#SupplierReturn", {returnId: ids.returnId, supplierRmaId: "RMA-1"})
        const customerSide = as("customerReturns", R + "authorize#SupplierReturn", {
            returnId: ids.returnId,
            supplierRmaId: "RMA-1"
        })
        const empty = as("buyer", R + "authorize#SupplierReturn", {returnId: ids.emptyReturnId})
        ec.message.clearAll()
        const authorized = as("buyer", R + "authorize#SupplierReturn", {returnId: ids.returnId, supplierRmaId: "RMA-1"})
        const authorizedMessages = ec.message.messages.join(" ")
        const again = as("buyer", R + "authorize#SupplierReturn", {returnId: ids.returnId, supplierRmaId: "RMA-1"})
        const recorded = as("buyer", R + "authorize#SupplierReturn", {returnId: ids.returnId, supplierRmaId: "RMA-2"})
        // Mantle's response processing at authorization answers nothing for a supplier return: no replacement yet
        ids.mantleReplacementId = rows("mantle.order.return.ReturnItem", {returnId: ids.returnId})[0].replacementOrderId
        const header = one("mantle.order.return.ReturnHeader", {returnId: ids.returnId})
        const shipment = authorized.result?.shipmentId
            ? one("mantle.shipment.Shipment", {shipmentId: authorized.result.shipmentId})
            : null
        return {added, editor, other, customerSide, empty, authorized, authorizedMessages, again, recorded, header, shipment}
    },
    then({added, editor, other, customerSide, empty, authorized, authorizedMessages, again, recorded, header, shipment}) {
        added.error == ""
        editor.error.includes("PERMISSION_DENIED")
        customerSide.error.includes("SUPPLIER_RETURN_AUTHORIZE")
        other.error.includes("RECORD_UNAVAILABLE")
        empty.error.includes("RETURN_EMPTY")
        authorized.error == ""
        // nothing says its responses were not processed: a supplier return has none
        !authorizedMessages.includes("return responses")
        authorized.result.resultCode == "AUTHORIZED"
        authorized.result.statusId == "ReturnApproved"
        shipment.shipmentTypeEnumId == "ShpTpPurchaseReturn"
        again.result.resultCode == "ALREADY_AUTHORIZED"
        recorded.result.resultCode == "RMA_RECORDED"
        header.supplierRmaId == "RMA-2"
        ids.mantleReplacementId == null
    }
})

feature("a replacement is an approved purchase order at no price with its expected receipt, at most what the item leaves", {
    when() {
        const notApproved = as("buyer", R + "create#ReplacementOrder", {operationKey: key(), returnId: ids.emptyReturnId})
        const reader = as("reader", R + "create#ReplacementOrder", {operationKey: key(), returnId: ids.returnId})
        const other = as("other", R + "create#ReplacementOrder", {operationKey: key(), returnId: ids.returnId})
        const itemSeq = rows("mantle.order.return.ReturnItem", {returnId: ids.returnId})[0].returnItemSeqId
        const tooMany = as("buyer", R + "create#ReplacementOrder", {
            operationKey: key(),
            returnId: ids.returnId,
            lineList: [{returnItemSeqId: itemSeq, quantity: 3}]
        })
        // the approval gate on: the replacement, at no price, is approved all the same
        svc("create#mantle.order.purchase.PurchasePolicy", {
            organizationPartyId: org,
            fromDate: Number(ec.user.nowTimestamp) - 1,
            approvalGateEnabled: "Y",
            changeReason: "Spec"
        })
        const operationKey = key()
        const created = as("buyer", R + "create#ReplacementOrder", {operationKey, returnId: ids.returnId})
        const retry = as("buyer", R + "create#ReplacementOrder", {operationKey, returnId: ids.returnId})
        const nothing = as("buyer", R + "create#ReplacementOrder", {operationKey: key(), returnId: ids.returnId})
        const orderId = created.result?.orderId
        return {
            notApproved,
            reader,
            other,
            tooMany,
            created,
            retry,
            nothing,
            part: orderId ? one("mantle.order.OrderPart", {orderId, orderPartSeqId: "01"}) : null,
            order: orderId ? one("mantle.order.OrderHeader", {orderId}) : null,
            lines: orderId ? rows("mantle.order.OrderItem", {orderId}) : [],
            item: one("mantle.order.return.ReturnItem", {returnId: ids.returnId, returnItemSeqId: itemSeq}),
            receipt: created.result?.shipmentId ? one("mantle.shipment.Shipment", {shipmentId: created.result.shipmentId}) : null
        }
    },
    then(r) {
        r.notApproved.error.includes("RETURN_NOT_APPROVED")
        r.reader.error.includes("PERMISSION_DENIED")
        r.other.error.includes("RECORD_UNAVAILABLE")
        r.tooMany.error.includes("QUANTITY_EXCEEDS_ELIGIBLE")
        r.created.error == ""
        r.created.result.resultCode == "CREATED"
        r.part.statusId == "OrderApproved"
        r.part.vendorPartyId == supplier
        r.part.customerPartyId == org
        r.lines.length == 1
        String(r.lines[0].quantity) == "2"
        r.lines[0].unitAmount.isZero()
        r.order.grandTotal.isZero()
        r.item.replacementOrderId == r.created.result.orderId
        String(r.item.replacedQuantity) == "2"
        r.receipt.shipmentTypeEnumId == "ShpTpPurchase"
        r.retry.result.alreadyApplied == true
        r.retry.result.orderId == r.created.result.orderId
        r.nothing.error.includes("NOTHING_TO_REPLACE")
    }
})

feature("released stock sent back unbilled leaves the bill match: a bill for the eight received holds, six eligible", {
    when() {
        // the earlier feature's approval gate off again: these orders are approved directly
        for (const row of rows("mantle.order.purchase.PurchasePolicy", {organizationPartyId: org}))
            svc("update#mantle.order.purchase.PurchasePolicy", {
                purchasePolicyId: row.purchasePolicyId,
                approvalGateEnabled: "N"
            })
        const source = received(8)
        const returned = sentBack(source, 2, "RrspCredit")
        const invoiceId = supplierBill(8)
        const whole = as("ap", M + "evaluate#InvoiceMatch", {invoiceId, allocationList: allocations(invoiceId, source, 8)})
        const applied = as("ap", M + "apply#InvoiceMatch", {invoiceId, allocationList: allocations(invoiceId, source, 6)})
        return {returned, whole, applied, holds: openHolds(invoiceId)}
    },
    then({returned, whole, applied, holds}) {
        returned.errors == ""
        // the ship date given, not now
        returned.shippedAt == Date.parse(SHIPPED_AT)
        whole.sourceRows[0].refusedReason == "QUANTITY_EXCESS"
        String(whole.sourceRows[0].supplierReturnedQuantity) == "2"
        String(whole.sourceRows[0].remainingQuantity) == "6"
        applied.error == ""
        applied.resultEnumId == "ImrException"
        holds.length == 1
    }
})

feature("a billed return credited and an unbilled return replaced leave their bills matched", {
    when() {
        // billed, then two sent back: the bill's match is stale and stays matched; the credit keeps it so
        const billed = received(8)
        const billId = supplierBill(8)
        const applied = as("ap", M + "apply#InvoiceMatch", {invoiceId: billId, allocationList: allocations(billId, billed, 8)})
        for (const statusId of ["InvoiceReceived", "InvoiceApproved"])
            if (one("mantle.account.invoice.InvoiceAndOrganization", {invoiceId: billId, direction: "payable"}).statusId != statusId)
                ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js").set({invoiceId: billId, direction: "payable", statusId})
        const credited = sentBack(billed, 2, "RrspCredit")
        const staleAfterShip = appliedMatch(billId).staleDate
        svc(M + "run#MatchReevaluation", {})
        const afterShip = appliedMatch(billId)
        const preview = as("ap", R + "preview#ReturnSettlement", {returnId: credited.returnId})
        const settled = as("ap", R + "settle#Return", {
            returnId: credited.returnId,
            previewVersion: preview.previewVersion,
            operationKey: key()
        })
        svc(M + "run#MatchReevaluation", {})
        const afterCredit = appliedMatch(billId)
        // unbilled, two sent back and replaced: a bill for all eight matches again
        const replacedSource = received(8)
        const replaced = sentBack(replacedSource, 2, "RrspReplace")
        const laterBill = supplierBill(8)
        const before = as("ap", M + "evaluate#InvoiceMatch", {
            invoiceId: laterBill,
            allocationList: allocations(laterBill, replacedSource, 8)
        })
        const replacement = as("buyer", R + "create#ReplacementOrder", {operationKey: key(), returnId: replaced.returnId})
        const after = as("ap", M + "evaluate#InvoiceMatch", {
            invoiceId: laterBill,
            allocationList: allocations(laterBill, replacedSource, 8)
        })
        return {
            applied,
            credited,
            staleAfterShip,
            afterShip,
            settled,
            afterCredit,
            billHolds: openHolds(billId),
            replaced,
            before,
            replacement,
            after
        }
    },
    then(r) {
        r.applied.resultEnumId == "ImrMatched"
        r.credited.errors == ""
        r.staleAfterShip != null
        r.afterShip.staleDate == null
        r.afterShip.resultEnumId == "ImrMatched"
        r.settled.error == ""
        r.settled.resultCode == "SETTLED"
        r.afterCredit.resultEnumId == "ImrMatched"
        r.billHolds.length == 0
        r.replaced.errors == ""
        r.before.sourceRows[0].refusedReason == "QUANTITY_EXCESS"
        r.replacement.error == ""
        r.after.resultEnumId == "ImrMatched"
        String(r.after.sourceRows[0].supplierReturnedQuantity) == "0"
    }
})

// eight on two bills of four, six sent back with a discount of 3.00: a credit for each bill, of what it billed and its share
// of the discount
feature("a supplier return of stock billed on two bills credits each bill for its own", {
    when() {
        const source = received(8)
        const billIds = billed(source, [[4, 5], [4, 5]])
        const {returnId, returnItemSeqId} = sentBack(source, 6, "RrspCredit")
        svc("create#mantle.order.return.ReturnItem", {returnId, parentItemSeqId: returnItemSeqId, statusId: "ReturnShipped",
            itemTypeEnumId: "ItemDiscount", returnQuantity: 1, returnPrice: -3})
        const preview = as("ap", R + "preview#ReturnSettlement", {returnId})
        const settled = as("ap", R + "settle#Return", {returnId, previewVersion: preview.previewVersion, operationKey: key()})
        return {
            preview,
            settled,
            credits: Array.from(settled.creditInvoiceIds || []).map(invoiceId => {
                const memo = one("mantle.account.invoice.Invoice", {invoiceId})
                return [billIds.indexOf(memo.creditForInvoiceId), toDecimal(memo.invoiceTotal).toNumber()]
            }),
            item: one("mantle.order.return.ReturnItem", {returnId, returnItemSeqId})
        }
    },
    then({preview, settled, credits, item}) {
        toDecimal(preview.creditTotal).eq(27)
        settled.error == ""
        credits == [[0, 18], [1, 9]]
        toDecimal(item.responseAmount).eq(27)
        item.statusId == "ReturnCompleted"
    }
})

feature("two of three dozen received by the piece match a bill of two dozen, not of three; pieces sent back are credited in dozens", {
    when() {
        const pieces = prefix + "_PIECE", dozen = prefix + "_dz"
        svc("create#mantle.product.Product", {productId: pieces, productName: "Piece", productTypeEnumId: "PtAsset",
            assetTypeEnumId: "AstTpInventory", amountUomId: "OTH_ea"})
        svc("create#moqui.basic.Uom", {uomId: dozen, description: "Dozen", abbreviation: "dz", uomTypeEnumId: "UT_OTHER_MEASURE"})
        svc("create#moqui.basic.UomConversion", {uomId: dozen, toUomId: "OTH_ea", conversionFactor: 12})
        const source = received(3, {productId: pieces, unitAmount: 60, quantityUomId: dozen, pieces: 24})
        const tooMuch = supplierBill(3, pieces, 60)
        const refused = as("ap", M + "evaluate#InvoiceMatch", {
            invoiceId: tooMuch,
            allocationList: allocations(tooMuch, source, 3)
        })
        // an older bill that the receipt names, with no billing link: what was received is two of its three dozen
        const receipt = {assetReceiptId: source.assetReceiptId}
        svc("update#mantle.product.receipt.AssetReceipt", {...receipt, invoiceId: tooMuch,
            invoiceItemSeqId: rows("mantle.account.invoice.InvoiceItem", {invoiceId: tooMuch})[0].invoiceItemSeqId})
        const legacy = as("ap", M + "preview#LegacyMatches", {organizationPartyId: org, supplierPartyId: supplier})
        svc("update#mantle.product.receipt.AssetReceipt", {...receipt, invoiceId: null, invoiceItemSeqId: null})
        const billId = supplierBill(2, pieces, 60)
        const applied = as("ap", M + "apply#InvoiceMatch", {invoiceId: billId, allocationList: allocations(billId, source, 2)})
        approve(billId)
        const covered = one("mantle.product.receipt.AssetReceipt", receipt).invoiceId == billId
        // a third of a dozen received, billed as 0.333 of it at the same money
        const third = received(1, {productId: pieces, unitAmount: 10, quantityUomId: dozen, pieces: 4})
        const thirdBill = supplierBill(0.333, pieces, 10)
        const thirdMatch = as("ap", M + "apply#InvoiceMatch", {invoiceId: thirdBill, allocationList: allocations(thirdBill, third, 0.333333)})
        // a bill applied by hand, matched for less and unmatched: its link has its quantity and money again
        const link = () => rows("mantle.order.OrderItemBilling", {invoiceId: quarterBill})
            .map(row => [row.quantity, row.partAmount].map(value => toDecimal(value).toNumber()))
        const quarter = received(1, {productId: pieces, unitAmount: 10.01, quantityUomId: dozen, pieces: 3})
        const quarterBill = supplierBill(0.25, pieces, 10.01)
        svc("mantle.account.InvoiceServices.apply#InvoiceToOrder", {invoiceId: quarterBill, orderId: quarter.orderId})
        const links = [link()]
        const short = as("ap", M + "apply#InvoiceMatch", {invoiceId: quarterBill, allocationList: allocations(quarterBill, quarter, 0.2)})
        links.push(link())
        as("ap", M + "unapply#InvoiceMatch", {invoiceId: quarterBill})
        links.push(link())
        const back = sentBack(source, 6, "RrspCredit")
        const revision = as("buyer", "mantle.order.OrderServices.preview#PurchaseRevision", {orderId: source.orderId})
        const request = {returnId: back.returnId, lineList: [{returnItemSeqId: back.returnItemSeqId, quantity: 3}]}
        const preview = as("ap", R + "preview#ReturnSettlement", request)
        const settled = as("ap", R + "settle#Return", {...request, previewVersion: preview.previewVersion, operationKey: key()})
        const replaced = as("buyer", R + "create#ReplacementOrder", {operationKey: key(), returnId: back.returnId,
            lineList: [{returnItemSeqId: back.returnItemSeqId}]})
        svc(M + "run#MatchReevaluation", {})
        return {
            links, short, refused, legacy: legacy.previewRows.filter(row => row.invoiceId == tooMuch), covered, thirdMatch, revision,
            applied, holds: openHolds(billId), back, preview, settled, replaced,
            credits: rows("mantle.order.return.ReturnItemBilling", {returnId: back.returnId}),
            memo: one("mantle.account.invoice.Invoice", {invoiceId: settled.creditInvoiceIds?.[0] || "_NA_"}),
            item: one("mantle.order.return.ReturnItem", {returnId: back.returnId, returnItemSeqId: back.returnItemSeqId}),
            match: appliedMatch(billId)
        }
    },
    then(r) {
        r.links == [[[0.25, 2.5]], [[0.2, 2]], [[0.25, 2.5]]]
        // what it does not allocate, 0.50 of the bill, is no rounding
        r.short.resultEnumId == "ImrException"
        r.refused.sourceRows[0].refusedReason == "QUANTITY_EXCESS"
        r.legacy.some(row => row.result == "link" && toDecimal(row.linkQuantity).eq(2))
        r.applied.error == ""
        r.applied.resultEnumId == "ImrMatched"
        r.covered
        r.thirdMatch.error == ""
        r.thirdMatch.resultEnumId == "ImrMatched"
        r.holds.length == 0
        r.back.errors == ""
        r.revision.lineRows[0].returnedText == "0.5"
        String(r.preview.itemRows[0].eligibleQuantity) == "6"
        r.settled.error == ""
        r.credits.length == 1 && toDecimal(r.credits[0].quantity).eq(0.25)
        toDecimal(r.memo.invoiceTotal).eq(15)
        r.replaced.error == ""
        toDecimal(r.item.replacedQuantity).eq(3)
        r.item.statusId == "ReturnCompleted"
        r.match.resultEnumId == "ImrMatched"
    }
})

// a dozen billed with a discount under its line and sent back, a third of it credited at a time: each credit is of its share of
// the price and of the discount, and together they are what was billed
feature("a dozen sent back is credited in full a third at a time, with the discount under its line", {
    when() {
        const source = received(1, {productId: prefix + "_PIECE", unitAmount: 10, quantityUomId: prefix + "_dz", pieces: 12})
        const {orderItemSeqId} = svc("create#mantle.order.OrderItem", {orderId: source.orderId, orderPartSeqId: "01",
            parentItemSeqId: source.orderItemSeqId, itemTypeEnumId: "ItemDiscount", quantity: 1, unitAmount: -3})
        const {invoiceId} = svc("mantle.account.InvoiceServices.create#EntireOrderPartInvoice", {orderId: source.orderId, orderPartSeqId: "01"})
        approve(invoiceId)
        const sent = sentBack(source, 12, "RrspCredit")
        svc("create#mantle.order.return.ReturnItem", {returnId: sent.returnId, parentItemSeqId: sent.returnItemSeqId, orderId: source.orderId,
            orderItemSeqId, statusId: "ReturnShipped", itemTypeEnumId: "ItemDiscount", returnQuantity: 1, returnPrice: -3})
        return {credits: [1, 2, 3].map(() => credited(sent, [invoiceId], 4))}
    },
    then({credits}) {
        credits == [[[0, 2.33]], [[0, 2.34]], [[0, 2.33]]]
    }
})

// three billed one by one with 0.17, 0.17 and 0.16 off, two sent back with 0.33 off: a credit's share of a discount and its
// bill's are rounded apart, and the credit takes the bill's
feature("a supplier return credits each bill to the cent of the discount it billed", {
    when() {
        const source = received(3, {unitAmount: 10})
        const {orderItemSeqId} = svc("create#mantle.order.OrderItem", {orderId: source.orderId, orderPartSeqId: "01",
            parentItemSeqId: source.orderItemSeqId, itemTypeEnumId: "ItemDiscount", quantity: 1, unitAmount: -0.5})
        const billIds = billed(source, [[1, 10, 0.17], [1, 10, 0.17], [1, 10, 0.16]], orderItemSeqId)
        const sent = sentBack(source, 2, "RrspCredit")
        svc("create#mantle.order.return.ReturnItem", {returnId: sent.returnId, parentItemSeqId: sent.returnItemSeqId, orderId: source.orderId,
            orderItemSeqId, statusId: "ReturnShipped", itemTypeEnumId: "ItemDiscount", returnQuantity: 1, returnPrice: -0.33})
        return {credits: credited(sent, billIds)}
    },
    then({credits}) {
        credits == [[0, 9.83], [1, 9.83]]
    }
})

// eight on two bills of four, the first at no price: four are on that one, all eight on both
feature("a supplier return over a bill at no price is credited on the other bill; pieces billed at nothing alone are refused", {
    when() {
        const source = received(8)
        const billIds = billed(source, [[4, 0], [4, 5]])
        const sent = sentBack(source, 8, "RrspCredit")
        const refused = credited(sent, billIds, 4)
        const credits = credited(sent, billIds)
        return {
            refused,
            credits,
            links: rows("mantle.order.return.ReturnItemBilling", {returnId: sent.returnId})
                .map(row => [billIds.indexOf(row.originalInvoiceId), toDecimal(row.quantity).toNumber()]).sort(),
            item: one("mantle.order.return.ReturnItem", {returnId: sent.returnId, returnItemSeqId: sent.returnItemSeqId})
        }
    },
    then({refused, credits, links, item}) {
        refused.includes("CREDIT_CAP_EXCEEDED")
        credits == [[1, 20]]
        links == [[0, 4], [1, 4]]
        toDecimal(item.responseAmount).eq(20)
        item.statusId == "ReturnCompleted"
    }
})

// a box of six on three bills of 0.333333 of it each: together 0.999999, which is all six pieces
feature("a box billed in thirds and sent back is credited for all of its pieces and complete", {
    when() {
        const six = prefix + "_bx6"
        svc("create#moqui.basic.Uom", {uomId: six, abbreviation: "bx6", uomTypeEnumId: "UT_OTHER_MEASURE"})
        svc("create#moqui.basic.UomConversion", {uomId: six, toUomId: "OTH_ea", conversionFactor: 6})
        const source = received(1, {productId: prefix + "_PIECE", unitAmount: 10, quantityUomId: six, pieces: 6})
        const billIds = billed(source, [[0.333333, 10], [0.333333, 10], [0.333333, 10]])
        const sent = sentBack(source, 6, "RrspCredit")
        return {
            refused: credited(sent, billIds, 6.01),
            credits: credited(sent, billIds, 6),
            item: one("mantle.order.return.ReturnItem", {returnId: sent.returnId, returnItemSeqId: sent.returnItemSeqId})
        }
    },
    then({refused, credits, item}) {
        refused.includes("CREDIT_CAP_EXCEEDED")
        credits == [[0, 3.33], [1, 3.33], [2, 3.33]]
        item.statusId == "ReturnCompleted"
    }
})

// two boxes of four at 40.00 billed 80.00, one box sent back by the piece: a person's line has the price of a box, as the
// line and a receipt's do, and at most what a box was billed at; a third of a box billed 3.33 was billed at its price of 10
feature("a buyer's return line of a box ordered by the box is priced by the box, at most what was billed for one", {
    when() {
        const pieces = prefix + "_PIECE", box = prefix + "_bx4", third = prefix + "_bx3"
        for (const [uomId, conversionFactor] of [[box, 4], [third, 3]]) {
            svc("create#moqui.basic.Uom", {uomId, abbreviation: uomId.slice(-3), uomTypeEnumId: "UT_OTHER_MEASURE"})
            svc("create#moqui.basic.UomConversion", {uomId, toUomId: "OTH_ea", conversionFactor})
        }
        const add = (source, returnQuantity, more = {}) => {
            const {returnId} = svc(R + "create#ReturnFromOrder", {orderId: source.orderId, orderPartSeqId: "01"})
            return {returnId, ...as("buyer", R + "add#OrderItemToReturn", {returnId, orderId: source.orderId, orderItemSeqId: source.orderItemSeqId,
                returnQuantity, returnReasonEnumId: "RrsnDefective", returnResponseEnumId: "RrspCredit", ...more})}
        }
        const priceOf = ({returnId, returnItemSeqId, error}) =>
            error || toDecimal(one("mantle.order.return.ReturnItem", {returnId, returnItemSeqId}).returnPrice).toNumber()
        const source = received(2, {productId: pieces, unitAmount: 40, quantityUomId: box, pieces: 8})
        billed(source, [[2, 40]])
        const added = add(source, 4)
        const own = priceOf(added)
        const reprice = returnPrice => as("buyer", R + "update#ReturnItem",
            {returnId: added.returnId, returnItemSeqId: added.returnItemSeqId, returnPrice}).error
        const changes = [reprice(41), reprice(39), reprice(40)]
        const part = received(1, {productId: pieces, unitAmount: 10, quantityUomId: third, pieces: 3})
        billed(part, [[0.333333, 10]])
        return {own, changes, over: add(source, 4, {returnPrice: 41}).error, third: priceOf(add(part, 1))}
    },
    then({own, changes, over, third}) {
        own == 40
        changes[0].includes("PRICE_ABOVE_BILLED")
        changes[1] == ""
        changes[2] == ""
        over.includes("PRICE_ABOVE_BILLED")
        third == 10
    }
})
