// A warehouse that works for a sister company, under a grant of the warehouse's organization alone (MANTLE_USER_ORG): what it
// receives of the sister's purchase is the sister's, at the order's cost and in its books; the sister's shipment that leaves the
// warehouse is found, packed and shipped, its order completed and billed, in parts as the whole; our shipment to the sister's
// warehouse shows that warehouse's address; a cancelled line leaves a shipment in the sister's name. What the system makes for
// the sister (invoices, statuses) names who packed or received; the shipment's page and pick sheet show the sister's stock.
// Standalone: spec-local organizations, users, facilities and products. Run: ./moq test mr-mantle --spec SisterWarehouse
const org = "SWH_ORG",
    sister = "SWH_SISTER",
    supplier = "SWH_SUPPLIER",
    customer = "SWH_CUSTOMER",
    ours = "SWH_OURS",
    theirs = "SWH_THEIRS",
    productId = "SWH_PART",
    otherProductId = "SWH_BOLT",
    caseId = "SWH_CASE",
    kitId = "SWH_KIT",
    since = "2000-01-01T00:00:00Z"
const SHIPMENTS = "mantle.shipment.ShipmentServices.",
    TASKS = "mantle.shipment.WarehouseTaskServices.",
    ORDERS = "mantle.order.OrderServices.",
    ORDER_PAGE = "mantle.order.OrderInfoServices.get#OrderDisplayInfo",
    DISPLAY = "mantle.shipment.ShipmentInfoServices.get#ShipmentDisplayInfo",
    CORRECT = "mantle.product.AssetServices.update#AssetAndReceipt",
    MOVE = "mantle.product.AssetServices.move#AssetReservation",
    RETURNS = "mantle.order.ReturnServices.",
    SCAN = "mantle.product.ProductServices.find#ProductByIdValue",
    REQUESTS = "mantle.request.RequestServices.",
    PICK = "mantle.shipment.ShipmentInfoServices.get#ShipmentPickPackInfo"
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const rows = (entity, conditions) => Array.from(ec.entity.find(entity).condition(conditions).disableAuthz().list())
const one = (entity, conditions) => rows(entity, conditions)[0] || null
const number = value => Number(String(value ?? 0))
// a service as a user under the grant, in a transaction of its own, so what follows its commit runs too
const as = (username, name, parameters) =>
    grants.granted(username, () => {
        const out = ec.service.sync().name(name).parameters(parameters).requireNewTransaction(true).call() || {}
        if (!ec.message.hasError()) return out
        const problem = ec.message.getErrorsString()
        ec.message.clearErrors()
        throw new Error(problem)
    })
function party(partyId, roleTypeId, ownerPartyId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId})
    call("create#mantle.party.Organization", {partyId, organizationName: partyId})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
// what the audit log says of a record's change to a status
const changeReason = (entity, id, statusId) =>
    one("moqui.entity.EntityAuditLog", {
        changedEntityName: entity,
        changedFieldName: "statusId",
        pkPrimaryValue: id,
        newValueText: statusId
    })?.changeReason
const drafters = invoiceId =>
    rows("mantle.approval.ApprovalContributor", {recordEntityName: "mantle.account.invoice.Invoice", recordId: invoiceId, isCreator: "Y"})
        .map(row => row.userId)
function user(id, permissions, services, organizations = [org]) {
    call("create#moqui.security.UserGroup", {userGroupId: id, description: "Sister warehouse " + id})
    for (const userPermissionId of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: since})
    call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson", ownerPartyId: org})
    call("create#mantle.party.Person", {partyId: id, firstName: id, lastName: "Spec"})
    for (const toPartyId of organizations)
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: id,
            toPartyId,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
    call("create#moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    call("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: since})
    grants.services(id, services)
}
function fixture() {
    login("john.doe")
    ec.artifactExecution.disableAuthz()
}
// an approved order of one line at 5 a piece, and of two of another product when given
function approvedOrder(vendorPartyId, customerPartyId, facilityId, quantity, alsoProductId, firstProductId = productId) {
    const {orderId, orderPartSeqId} = call(ORDERS + "create#Order", {
        vendorPartyId,
        customerPartyId,
        facilityId,
        currencyUomId: "USD"
    })
    const add = (id, itemQuantity) =>
        call(ORDERS + "add#OrderProductQuantity", {
            orderId,
            orderPartSeqId,
            productId: id,
            quantity: itemQuantity,
            unitAmount: 5,
            itemTypeEnumId: customerPartyId === customer ? "ItemProduct" : "ItemInventory"
        })
    const {orderItemSeqId} = add(firstProductId, quantity)
    if (alsoProductId) add(alsoProductId, 2)
    call(ORDERS + "place#Order", {orderId})
    call(ORDERS + "approve#Order", {orderId})
    return {orderId, orderPartSeqId, orderItemSeqId}
}
const stock = (ownerPartyId, facilityId, quantity, locationSeqId, ofProductId = productId) =>
    call("mantle.product.AssetServices.receive#Asset", {
        locationSeqId,
        productId: ofProductId,
        quantity,
        facilityId,
        ownerPartyId,
        assetTypeEnumId: "AstTpInventory",
        statusId: "AstAvailable",
        acquireCost: 3
    }).assetId

spec({
    setupSpec() {
        fixture()
        for (const partyId of [org, sister]) {
            party(partyId, "OrgInternal", partyId)
            call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
                organizationPartyId: partyId,
                sourcePartyId: "DefaultSettings",
                baseCurrencyUomId: "USD"
            })
        }
        // the sister's postings are checked as they are made
        call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {
            organizationPartyId: sister,
            settings: {postingGuardEnabled: "Y"},
            changeReason: "Spec switch"
        })
        party(supplier, "Supplier", sister)
        party(customer, "Customer", sister)
        user("SWH_WORKER", ["STOCK_RECEIVE", "SHIPMENT_PACK", "SHIPMENT_SHIP", "SHIPMENT_VIEW"], [
            TASKS + "receive#ShipmentStock",
            SHIPMENTS + "pack#ShipmentProduct",
            SHIPMENTS + "pack#ShipmentAssemblyComponent",
            SHIPMENTS + "unpack#ShipmentItemIssuance",
            SHIPMENTS + "cancel#Shipment",
            SHIPMENTS + "pack#Shipment",
            SHIPMENTS + "ship#Shipment",
            DISPLAY,
            PICK
        ])
        // two who receive and correct what is posted
        for (const id of ["SWH_COUNTER", "SWH_COLLEAGUE", "SWH_WIDE"])
            user(id, ["STOCK_RECEIVE", "SHIPMENT_PACK", "SHIPMENT_SHIP", "SHIPMENT_VIEW", "ACCOUNTING_POSTED_EDIT"], [
                TASKS + "receive#ShipmentStock",
                CORRECT,
                MOVE,
                SCAN,
                REQUESTS + "add#InventoryRequestItem",
                SHIPMENTS + "cancel#Shipment",
                SHIPMENTS + "deliver#Shipment"
            ])
        // these administer the warehouses of every company, and work in no other area of the sister's
        ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea("SWH_WIDE", "WAREHOUSE")
        user("SWH_ADMIN", ["SHIPMENT_PACK", "SHIPMENT_VIEW"], [SHIPMENTS + "pack#ShipmentProduct"])
        ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea("SWH_ADMIN", "WAREHOUSE")
        user("SWH_BOTH", ["STOCK_RECEIVE", "SHIPMENT_VIEW"], [TASKS + "receive#ShipmentStock", SHIPMENTS + "deliver#Shipment", MOVE], [org, sister])
        user("SWH_SELLER", ["SALES_ORDER_EDIT", "ORDER_APPROVE"], [ORDERS + "cancel#OrderItem", ORDER_PAGE])
        for (const [facilityId, ownerPartyId] of [
            [ours, org],
            [theirs, sister]
        ])
            call("create#mantle.facility.Facility", {
                facilityId,
                facilityName: "Warehouse " + facilityId,
                facilityTypeEnumId: "FcTpWarehouse",
                ownerPartyId,
                assetAllowOtherOwner: "Y"
            })
        call("create#mantle.facility.FacilityLocation", {facilityId: theirs, locationSeqId: "SWH-01", description: "Sister shelf"})
        call("create#mantle.party.contact.ContactMech", {contactMechId: "SWH_ADDRESS", contactMechTypeEnumId: "CmtPostalAddress"})
        call("create#mantle.party.contact.PostalAddress", {
            contactMechId: "SWH_ADDRESS",
            address1: "7 Sister Road",
            city: "Orem",
            stateProvinceGeoId: "USA_UT",
            countryGeoId: "USA",
            postalCode: "84058"
        })
        call("create#mantle.facility.FacilityContactMech", {
            facilityId: theirs,
            contactMechId: "SWH_ADDRESS",
            contactMechPurposeId: "PostalShippingDest",
            fromDate: since
        })
        for (const id of [productId, otherProductId, caseId, kitId, "SWH_POOLED", "SWH_BACK"])
            call("create#mantle.product.Product", {
                productId: id,
                productName: "Sister Warehouse " + id,
                productTypeEnumId: id === kitId ? "PtPickAssembly" : "PtAsset",
                assetTypeEnumId: "AstTpInventory",
                amountUomId: "OTH_ea"
            })
        // a kit is a case and two bolts
        for (const [toProductId, quantity] of [
            [caseId, 1],
            [otherProductId, 2]
        ])
            call("create#mantle.product.ProductAssoc", {
                productId: kitId,
                toProductId,
                productAssocTypeEnumId: "PatMfgBom",
                quantity,
                fromDate: since
            })
    },
    setup() {
        fixture()
    },
    cleanup() {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature("our warehouse receives a sister company's purchase: the sister's stock, at the order's cost, in its books", {
    when() {
        const {orderId, orderPartSeqId} = approvedOrder(supplier, sister, ours, 4)
        const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", {orderId, orderPartSeqId, destinationFacilityId: ours})
        const {result} = as("SWH_WORKER", TASKS + "receive#ShipmentStock", {
            operationKey: "swh-receive-1",
            shipmentId,
            productId,
            quantityAccepted: 4
        })
        const [receipt, ...more] = rows("mantle.product.receipt.AssetReceipt", {shipmentId})
        return {
            result,
            receipt,
            more,
            asset: one("mantle.product.asset.Asset", {assetId: receipt?.assetId}),
            details: rows("mantle.product.asset.AssetDetail", {assetReceiptId: receipt?.assetReceiptId})
        }
    },
    then({result, receipt, more, asset, details}) {
        result != null && more.length == 0
        receipt.organizationPartyId == sister && receipt.receivedByUserId == "SWH_WORKER"
        number(receipt.quantityAccepted) == 4
        asset.ownerPartyId == sister && asset.facilityId == ours
        number(asset.acquireCost) == 5 && number(asset.quantityOnHandTotal) == 4
        details.length == 1 && number(details[0].unitCost) == 5
    }
})

feature("who received a sister company's stock corrects the quantity in its name, another receiver does not, and a cancel undoes it", {
    allowMessageErrors: true,
    when() {
        const {orderId, orderPartSeqId} = approvedOrder(supplier, sister, ours, 4)
        const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", {orderId, orderPartSeqId, destinationFacilityId: ours})
        as("SWH_COUNTER", TASKS + "receive#ShipmentStock", {operationKey: "swh-correct", shipmentId, productId, quantityAccepted: 4})
        const [{assetId, assetReceiptId}] = rows("mantle.product.receipt.AssetReceipt", {shipmentId})
        const correct = (username, change) => {
            try {
                as(username, CORRECT, {assetId, assetReceiptId, shipmentId, ...change})
            } catch (problem) {
                return String(problem.message)
            }
            return ""
        }
        const now = () => [
            number(one("mantle.product.receipt.AssetReceipt", {assetReceiptId}).quantityAccepted),
            number(one("mantle.product.asset.Asset", {assetId}).quantityOnHandTotal)
        ]
        // what a page of the shipment offers each to correct
        const stockRows = rows("mantle.product.asset.AssetAndReceipt", {assetReceiptId})
        const offered = ["SWH_COUNTER", "SWH_COLLEAGUE", "SWH_WIDE"].map(username =>
            grants.granted(username, () => {
                const {pageScope, heldAssets, correctableReceipts} = ec.resource.script(
                    "component://mr-mantle/service/mantle/product/StockScope.js"
                )
                const page = pageScope()
                const elsewhere = stockRows.map(({assetId}) => ({assetId, facilityId: theirs, ownerPartyId: sister}))
                return [heldAssets(stockRows, page), heldAssets(elsewhere, page), correctableReceipts(stockRows, page)].map(
                    ids => Object.keys(ids).length
                )
            })
        )
        const others = ["SWH_COLLEAGUE", "SWH_WIDE"].map(username => correct(username, {quantityAccepted: 3}))
        // a lot of the sister's own warehouse, which who works in ours does not find
        fixture()
        const {lotId} = call("create#mantle.product.asset.Lot", {lotNumber: "SWH-LOT-1"})
        call("update#mantle.product.asset.Asset", {assetId: stock(sister, theirs, 1, null, "SWH_BACK"), lotId})
        const lots = [{lotId}, {lotNumber: "SWH-LOT-1"}].map(change => correct("SWH_COUNTER", change))
        const theirsToChange = [{acquireCost: 7}, {receivedDate: since}, {assetPoolId: "SWH_ANY"}, {manufacturedDate: since}].map(change =>
            correct("SWH_COUNTER", change)
        )
        const kept = now()
        const own = correct("SWH_COUNTER", {quantityAccepted: 3})
        const corrected = now()
        const details = rows("mantle.product.asset.AssetDetail", {assetId})
        as("SWH_COLLEAGUE", SHIPMENTS + "cancel#Shipment", {shipmentId})
        return {
            offered,
            others,
            lots,
            theirsToChange,
            kept,
            own,
            corrected,
            reasons: details.filter(detail => number(detail.quantityOnHandDiff) < 0).map(detail => detail.description),
            owners: [...new Set(details.map(detail => detail.organizationPartyId))],
            cancelled: now(),
            statusId: one("mantle.shipment.Shipment", {shipmentId}).statusId
        }
    },
    then({offered, others, lots, theirsToChange, kept, own, corrected, reasons, owners, cancelled, statusId}) {
        offered == [[1, 0, 1], [1, 0, 0], [1, 1, 0]]
        others.every(text => text.includes("is not available"))
        lots.every(text => text.includes("Lot ") && text.includes("is not available"))
        theirsToChange.every(text => text.includes("CHANGE_PATH"))
        kept == [4, 4]
        own == ""
        corrected == [3, 3]
        reasons == ["Changed by user SWH_COUNTER"]
        owners == [sister]
        cancelled == [0, 0] && statusId == "ShipCancelled"
    }
})

feature("a sister company's own product is found by what is scanned of its shipment, and named where our warehouse has stock of it", {
    allowMessageErrors: true,
    when() {
        const [own, elsewhere] = ["SWH_OWN", "SWH_ELSEWHERE"]
        for (const id of [own, elsewhere])
            call("create#mantle.product.Product", {
                productId: id,
                pseudoId: id + "_CODE",
                productName: "Sister's " + id,
                productTypeEnumId: "PtAsset",
                assetTypeEnumId: "AstTpInventory",
                amountUomId: "OTH_ea",
                ownerPartyId: sister
            })
        call("create#mantle.product.ProductIdentification", {productId: own, productIdTypeEnumId: "PidtUpca", idValue: "012345678905"})
        const {orderId, orderPartSeqId} = approvedOrder(supplier, sister, ours, 2, null, own)
        const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", {orderId, orderPartSeqId, destinationFacilityId: ours})
        const scan = (idValue, of = {shipmentId}) => as("SWH_COUNTER", SCAN, {idValue, ...of}).productId || null
        const values = [own + "_CODE", "012345678905", own]
        const scanned = values.map(value => scan(value))
        const loose = values.map(value => scan(value, {}))
        const notOnIt = [elsewhere + "_CODE", elsewhere].map(value => scan(value))
        fixture()
        const {requestId} = call(REQUESTS + "create#Request", {requestTypeEnumId: "RqtInventory", requestName: "Sister's part", facilityId: ours})
        const ask = () => {
            try {
                return as("SWH_COUNTER", REQUESTS + "add#InventoryRequestItem", {requestId, productId: own, quantity: 1}).requestItemSeqId
            } catch (problem) {
                return String(problem.message)
            }
        }
        const without = ask()
        fixture()
        stock(sister, ours, 1, null, own)
        return {own, scanned, loose, notOnIt, without, item: ask()}
    },
    then({own, scanned, loose, notOnIt, without, item}) {
        scanned == [own, own, own]
        loose == [null, null, null] && notOnIt == [null, null]
        without.includes("PRODUCT_REQUIRED")
        item == "01"
    }
})

feature("who administers every company's warehouses, but no books of the sister's, corrects what they received in her name", {
    when() {
        const {orderId, orderPartSeqId} = approvedOrder(supplier, sister, ours, 2)
        const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", {orderId, orderPartSeqId, destinationFacilityId: ours})
        as("SWH_WIDE", TASKS + "receive#ShipmentStock", {operationKey: "swh-wide", shipmentId, productId, quantityAccepted: 2})
        const [{assetId, assetReceiptId}] = rows("mantle.product.receipt.AssetReceipt", {shipmentId})
        as("SWH_WIDE", CORRECT, {assetId, assetReceiptId, shipmentId, quantityAccepted: 1, lotNumber: "SWH-LOT-NEW", comments: "One short"})
        const asset = one("mantle.product.asset.Asset", {assetId})
        const [less] = rows("mantle.product.asset.AssetDetail", {assetId}).filter(detail => number(detail.quantityOnHandDiff) < 0)
        as("SWH_WIDE", SHIPMENTS + "cancel#Shipment", {shipmentId})
        return {asset, less, lot: one("mantle.product.asset.Lot", {lotId: asset.lotId})}
    },
    then({asset, less, lot}) {
        number(asset.quantityOnHandTotal) == 1 && asset.comments == "One short"
        lot.lotNumber == "SWH-LOT-NEW"
        less.organizationPartyId == sister && less.description == "Changed by user SWH_WIDE"
    }
})

feature("a sister company's reservation is moved, by who works for both, to stock of a pool that its own order may take", {
    allowMessageErrors: true,
    when() {
        const from = stock(sister, ours, 1, null, "SWH_POOLED")
        const {orderId} = approvedOrder(sister, customer, ours, 1, null, "SWH_POOLED")
        call("create#mantle.product.asset.AssetPool", {assetPoolId: "SWH_POOL", ownerPartyId: sister})
        const member = {partyId: customer, roleTypeId: "Customer", fromDate: since}
        call("create#mantle.product.asset.AssetPoolParty", {assetPoolId: "SWH_POOL", ...member})
        const to = stock(sister, ours, 1, null, "SWH_POOLED")
        call("update#mantle.product.asset.Asset", {assetId: to, assetPoolId: "SWH_POOL"})
        const reserved = () => rows("mantle.product.issuance.AssetReservation", {orderId})
        const [{assetId, assetReservationId}] = reserved()
        const move = {assetReservationId, assetId: to, quantity: 1}
        let told = ""
        try {
            as("SWH_COUNTER", MOVE, move)
        } catch (problem) {
            told = String(problem.message)
        }
        const {quantityMoved} = as("SWH_BOTH", MOVE, move)
        return {told, from, to, before: assetId, moved: number(quantityMoved), after: reserved().map(row => row.assetId)}
    },
    then({told, from, to, before, moved, after}) {
        told.includes("ORDER_UNAVAILABLE")
        before == from
        moved == 1
        after == [to]
    }
})

// one that the sister sold from our warehouse, returned for credit and received there, its return shipment not yet delivered
function soldAndBack() {
    const productId = "SWH_BACK"
    stock(sister, ours, 1, null, productId)
    const {orderId, orderPartSeqId, orderItemSeqId} = approvedOrder(sister, customer, ours, 1, null, productId)
    const part = {orderId, orderPartSeqId}
    const sold = call(SHIPMENTS + "create#OrderPartShipment", {...part, originFacilityId: ours, createPackage: true})
    call(SHIPMENTS + "pack#ShipmentProduct", {shipmentId: sold.shipmentId, productId, quantity: 1})
    call(SHIPMENTS + "pack#Shipment", {shipmentId: sold.shipmentId})
    call(SHIPMENTS + "ship#Shipment", {shipmentId: sold.shipmentId})
    const {returnId} = call(RETURNS + "create#ReturnFromOrder", part)
    call(RETURNS + "add#OrderItemToReturn", {
        returnId,
        orderId,
        orderItemSeqId,
        returnQuantity: 1,
        returnReasonEnumId: "RrsnDidNotWant",
        returnResponseEnumId: "RrspCredit"
    })
    call(RETURNS + "request#Return", {returnId})
    call(RETURNS + "approve#Return", {returnId})
    const [{shipmentId}] = rows("mantle.shipment.ShipmentItemSource", {returnId})
    call(SHIPMENTS + "receive#ShipmentProduct", {shipmentId, productId, quantityAccepted: 1})
    return {returnId, shipmentId}
}

feature("our warehouse takes back what a sister company sold: its return and credit memo name who delivered it", {
    when() {
        const {returnId, shipmentId} = soldAndBack()
        as("SWH_COUNTER", SHIPMENTS + "deliver#Shipment", {shipmentId})
        const [item] = rows("mantle.order.return.ReturnItem", {returnId})
        const [billed] = rows("mantle.order.return.ReturnItemBilling", {returnId})
        return {
            received: number(item.receivedQuantity),
            reason: changeReason("mantle.order.return.ReturnHeader", returnId, "ReturnReceived"),
            memo: billed && one("mantle.account.invoice.Invoice", {invoiceId: billed.invoiceId}),
            drafters: billed && drafters(billed.invoiceId)
        }
    },
    then({received, reason, memo, drafters}) {
        received == 1
        reason == "Changed by user SWH_COUNTER"
        memo.toPartyId == sister || memo.fromPartyId == sister
        drafters == ["SWH_COUNTER"]
    }
})

feature("who works for both companies, with one chosen, receives for the other: the bill and the order name them", {
    when() {
        const {orderId, orderPartSeqId} = approvedOrder(supplier, sister, ours, 2)
        const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", {orderId, orderPartSeqId, destinationFacilityId: ours})
        login("SWH_BOTH")
        ec.user.setPreference("ACTIVE_ORGANIZATION", org)
        as("SWH_BOTH", TASKS + "receive#ShipmentStock", {
            operationKey: "swh-receive-2",
            shipmentId,
            productId,
            quantityAccepted: 2
        })
        as("SWH_BOTH", SHIPMENTS + "deliver#Shipment", {shipmentId})
        const [{invoiceId}] = rows("mantle.order.OrderItemBilling", {orderId})
        return {
            shipment: one("mantle.shipment.Shipment", {shipmentId}),
            bill: one("mantle.account.invoice.Invoice", {invoiceId}),
            drafters: drafters(invoiceId),
            reason: changeReason("mantle.order.OrderHeader", orderId, "OrderCompleted")
        }
    },
    then({shipment, bill, drafters, reason}) {
        shipment.statusId == "ShipDelivered"
        bill.toPartyId == sister
        drafters == ["SWH_BOTH"]
        reason == "Changed by user SWH_BOTH"
    }
})

feature("a shipment whose receipt is billed or credited is cancelled once the bill or the credit is", {
    allowMessageErrors: true,
    when() {
        const INVOICES = "mantle.account.InvoiceServices."
        const cancel = shipmentId => {
            try {
                as("SWH_COUNTER", SHIPMENTS + "cancel#Shipment", {shipmentId})
                return "cancelled"
            } catch (problem) {
                return String(problem.message)
            } finally {
                fixture()
            }
        }
        const left = shipmentId => {
            const [receipt] = rows("mantle.product.receipt.AssetReceipt", {shipmentId})
            const {quantityOnHandTotal} = one("mantle.product.asset.Asset", {assetId: receipt.assetId})
            return [receipt.invoiceId, number(quantityOnHandTotal), one("mantle.shipment.Shipment", {shipmentId}).statusId]
        }
        const {orderId, orderPartSeqId} = approvedOrder(supplier, sister, ours, 2)
        const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", {orderId, orderPartSeqId, destinationFacilityId: ours})
        as("SWH_COUNTER", TASKS + "receive#ShipmentStock", {
            operationKey: "swh-billed",
            shipmentId,
            productId,
            quantityAccepted: 2
        })
        fixture()
        const {invoiceIdList} = call(INVOICES + "create#PurchaseShipmentInvoices", {shipmentId, acceptedOnly: true})
        const billId = invoiceIdList[0]
        const billed = cancel(shipmentId)
        // billed in part, as a match of a supplier's bill leaves it: the receipt has no mark of its own
        const [{assetReceiptId, invoiceItemSeqId}] = rows("mantle.product.receipt.AssetReceipt", {shipmentId})
        const mark = values => call("update#mantle.product.receipt.AssetReceipt", {assetReceiptId, ...values})
        mark({invoiceId: null, invoiceItemSeqId: null})
        const matched = cancel(shipmentId)
        mark({invoiceId: billId, invoiceItemSeqId})
        call(INVOICES + "cancel#Invoice", {invoiceId: billId})
        const afterBill = [cancel(shipmentId), ...left(shipmentId)]

        const back = soldAndBack()
        for (const {returnItemSeqId} of rows("mantle.order.return.ReturnItem", {returnId: back.returnId}))
            call("update#mantle.order.return.ReturnItem", {returnId: back.returnId, returnItemSeqId, statusId: "ReturnReceived"})
        const {returnInvoiceId} = call(RETURNS + "process#ReturnItemResponses", {returnId: back.returnId})
        const credited = cancel(back.shipmentId)
        call(INVOICES + "cancel#Invoice", {invoiceId: returnInvoiceId})
        return {
            billId,
            billed,
            matched,
            afterBill,
            returnInvoiceId,
            credited,
            afterCredit: [cancel(back.shipmentId), ...left(back.shipmentId)]
        }
    },
    then({billId, billed, matched, afterBill, returnInvoiceId, credited, afterCredit}) {
        !!billId && !!returnInvoiceId
        billed.includes("DELIVERY_FINAL") && billed.includes("by " + billId + ": cancel that first")
        matched == billed
        afterBill == ["cancelled", null, 0, "ShipCancelled"]
        credited.includes("by " + returnInvoiceId + ": cancel that first")
        afterCredit == ["cancelled", null, 0, "ShipCancelled"]
    }
})

feature("our warehouse packs and ships what a sister company sold, and the sister's books, order and invoice follow", {
    when() {
        const assetId = stock(sister, ours, 5)
        const {orderId, orderPartSeqId} = approvedOrder(sister, customer, ours, 2)
        const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", {
            orderId,
            orderPartSeqId,
            originFacilityId: ours,
            createPackage: true
        })
        const pack = username => as(username, SHIPMENTS + "pack#ShipmentProduct", {shipmentId, productId, quantity: 1})
        pack("SWH_ADMIN")
        const lines = Array.from(as("SWH_WORKER", DISPLAY, {shipmentId}).shipmentItemDetailList, line => ({
            productId: line.productId,
            quantity: number(line.quantity),
            packed: number(line.quantityTotal)
        }))
        pack("SWH_WORKER")
        as("SWH_WORKER", SHIPMENTS + "pack#Shipment", {shipmentId})
        as("SWH_WORKER", SHIPMENTS + "ship#Shipment", {shipmentId})
        const [source] = rows("mantle.shipment.ShipmentItemSource", {shipmentId})
        return {
            shipment: one("mantle.shipment.Shipment", {shipmentId}),
            part: one("mantle.order.OrderPart", {orderId, orderPartSeqId}),
            issued: rows("mantle.product.issuance.AssetIssuance", {shipmentId}),
            assetId,
            lines,
            invoice: one("mantle.account.invoice.Invoice", {invoiceId: source?.invoiceId || "none"}),
            drafters: drafters(source?.invoiceId)
        }
    },
    then({shipment, part, issued, assetId, lines, invoice, drafters}) {
        // partly packed, the line stays on the shipment's page
        lines == [{productId, quantity: 2, packed: 1}]
        drafters == ["SWH_WORKER"]
        shipment.statusId == "ShipShipped"
        part.statusId == "OrderCompleted"
        issued.every(issuance => issuance.organizationPartyId == sister)
        issued.reduce((sum, issuance) => sum + number(issuance.quantity), 0) == 2
        invoice.fromPartyId == sister && number(invoice.invoiceTotal) == 10
    }
})

// a sister company's order of two kits, on a shipment out of our warehouse
const kitParts = facilityId => [stock(sister, facilityId, 2, null, caseId), stock(sister, facilityId, 4, null, otherProductId)]
function kitShipment(reservedAt = ours) {
    const there = reservedAt === ours ? [] : kitParts(reservedAt)
    const {orderId, orderPartSeqId} = approvedOrder(sister, customer, reservedAt, 2, null, kitId)
    // what is reserved elsewhere is there before our stock is
    const parts = kitParts(ours)
    const made = {orderId, orderPartSeqId, originFacilityId: ours, createPackage: true}
    const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", made)
    const pack = (componentId, quantity) =>
        as("SWH_WORKER", SHIPMENTS + "pack#ShipmentAssemblyComponent", {shipmentId, productId: componentId, quantity})
    const shipment = () => one("mantle.shipment.Shipment", {shipmentId})
    const onHand = () => parts.map(assetId => number(one("mantle.product.asset.Asset", {assetId}).quantityOnHandTotal))
    // on hand, available and reserved for the order
    const held = () =>
        [parts, there].map(assetIds =>
            assetIds.map(assetId => {
                const asset = one("mantle.product.asset.Asset", {assetId})
                const [reservation] = rows("mantle.product.issuance.AssetReservation", {assetId, orderId})
                return [asset.quantityOnHandTotal, asset.availableToPromiseTotal, reservation?.quantityNotIssued].map(number).join()
            })
        )
    const kits = () => rows("mantle.product.receipt.AssetReceipt", {workEffortId: shipment().assemblyWorkEffortId})
    return {orderId, orderPartSeqId, shipmentId, pack, shipment, onHand, held, kits}
}

feature("our warehouse packs a sister company's kits: they are made in the sister's name, naming who packed them, shipped and billed", {
    when() {
        const {orderId, orderPartSeqId, shipmentId, pack, shipment, onHand, kits} = kitShipment()
        pack(caseId, 2)
        const partly = kits().length
        pack(otherProductId, 4)
        const work = one("mantle.work.effort.WorkEffort", {workEffortId: shipment().assemblyWorkEffortId})
        const made = kits()
        const parts = rows("mantle.product.issuance.AssetIssuance", {workEffortId: work.workEffortId})
        as("SWH_WORKER", SHIPMENTS + "pack#Shipment", {shipmentId})
        as("SWH_WORKER", SHIPMENTS + "ship#Shipment", {shipmentId})
        const [source] = rows("mantle.shipment.ShipmentItemSource", {shipmentId})
        return {
            partly,
            work,
            made,
            parts,
            onHand: onHand(),
            shipment: shipment(),
            part: one("mantle.order.OrderPart", {orderId, orderPartSeqId}),
            invoice: one("mantle.account.invoice.Invoice", {invoiceId: source?.invoiceId || "none"})
        }
    },
    then({partly, work, made, parts, onHand, shipment, part, invoice}) {
        partly == 0
        work.ownerPartyId == sister && work.organizationPartyId == sister && work.statusId == "WeComplete"
        made.map(receipt => [receipt.productId, number(receipt.quantityAccepted), receipt.organizationPartyId]) == [[kitId, 2, sister]]
        made[0].receivedByUserId == "SWH_WORKER" && parts.every(issuance => issuance.issuedByUserId == "SWH_WORKER")
        parts.every(issuance => issuance.organizationPartyId == sister)
        onHand == [0, 0]
        shipment.statusId == "ShipShipped" && part.statusId == "OrderCompleted"
        invoice.fromPartyId == sister && number(invoice.invoiceTotal) == 10
    }
})

feature("our warehouse takes a sister company's kits off a shipment, and cancels one: the parts are the sister's stock again", {
    when() {
        const {shipmentId, pack, shipment, onHand, kits} = kitShipment()
        const packKits = () => {
            pack(caseId, 2)
            pack(otherProductId, 4)
        }
        packKits()
        const [issuance] = rows("mantle.product.issuance.AssetIssuance", {shipmentId, productId: kitId})
        as("SWH_WORKER", SHIPMENTS + "unpack#ShipmentItemIssuance", {assetIssuanceId: issuance.assetIssuanceId})
        const unpacked = {onHand: onHand(), kits: kits().map(receipt => number(receipt.quantityAccepted))}
        packKits()
        const again = onHand()
        as("SWH_WORKER", SHIPMENTS + "cancel#Shipment", {shipmentId})
        return {unpacked, again, cancelled: onHand(), statusId: shipment().statusId}
    },
    then({unpacked, again, cancelled, statusId}) {
        unpacked == {onHand: [2, 4], kits: [0]}
        again == [0, 0]
        cancelled == [2, 4]
        statusId == "ShipCancelled"
    }
})

feature("a sister company's kits reserved in its own warehouse take the parts of ours, which packs them, and theirs stay reserved", {
    when() {
        const {shipmentId, pack, held} = kitShipment(theirs)
        const before = held()
        pack(caseId, 2)
        pack(otherProductId, 3)
        const short = held()
        pack(otherProductId, 1)
        const packed = held()
        const [issuance] = rows("mantle.product.issuance.AssetIssuance", {shipmentId, productId: kitId})
        as("SWH_WORKER", SHIPMENTS + "unpack#ShipmentItemIssuance", {assetIssuanceId: issuance.assetIssuanceId})
        const unpacked = held()
        pack(caseId, 2)
        as("SWH_WORKER", SHIPMENTS + "cancel#Shipment", {shipmentId})
        return {before, short, packed, unpacked, cancelled: held()}
    },
    then({before, short, packed, unpacked, cancelled}) {
        before == [["2,2,0", "4,4,0"], ["2,0,2", "4,0,4"]]
        short == [["0,0,0", "1,1,0"], ["2,0,2", "4,0,4"]]
        packed == [["0,0,0", "0,0,0"], ["2,0,2", "4,0,4"]]
        unpacked == before
        cancelled == before
    }
})

feature("a kit that a sister company sells to us is not ours to make, and the packer is told so", {
    allowMessageErrors: true,
    when() {
        kitParts(ours)
        const {orderId, orderPartSeqId} = approvedOrder(sister, org, ours, 1, null, kitId)
        const made = {orderId, orderPartSeqId, originFacilityId: ours, createPackage: true}
        const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", made)
        try {
            as("SWH_WORKER", SHIPMENTS + "pack#ShipmentAssemblyComponent", {shipmentId, productId: caseId, quantity: 1})
        } catch (problem) {
            return {shipmentId, told: String(problem.message)}
        }
        return {shipmentId}
    },
    then({shipmentId, told}) {
        told.includes("The kits of shipment " + shipmentId + " are made by the company that sells them")
        !told.includes("AT_ENTITY")
    }
})

feature("a kit short of any one of its parts is made, shipped and billed only as often as that part allows", {
    when() {
        // two of each part a kit: one of them short leaves half a kit, whichever part is read first
        const pairId = "SWH_PAIR"
        call("create#mantle.product.Product", {
            productId: pairId,
            productName: "Sister Warehouse pair",
            productTypeEnumId: "PtPickAssembly",
            assetTypeEnumId: "AstTpInventory",
            amountUomId: "OTH_ea"
        })
        const pair = [caseId, otherProductId]
        for (const toProductId of pair)
            call("create#mantle.product.ProductAssoc", {
                productId: pairId,
                toProductId,
                productAssocTypeEnumId: "PatMfgBom",
                quantity: 2,
                fromDate: since
            })
        const kitsAndBilled = pair.map(shortId => {
            fixture()
            for (const partId of pair) stock(org, ours, 4, null, partId)
            const {orderId, orderPartSeqId} = approvedOrder(org, customer, ours, 2, null, pairId)
            const made = {orderId, orderPartSeqId, originFacilityId: ours, createPackage: true}
            const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", made)
            for (const partId of pair)
                as("SWH_WORKER", SHIPMENTS + "pack#ShipmentAssemblyComponent", {
                    shipmentId,
                    productId: partId,
                    quantity: partId === shortId ? 3 : 4
                })
            const {assemblyWorkEffortId: workEffortId} = one("mantle.shipment.Shipment", {shipmentId})
            const kits = rows("mantle.product.receipt.AssetReceipt", {workEffortId}).map(receipt => number(receipt.quantityAccepted))
            as("SWH_WORKER", SHIPMENTS + "pack#Shipment", {shipmentId})
            as("SWH_WORKER", SHIPMENTS + "ship#Shipment", {shipmentId})
            const [{invoiceId}] = rows("mantle.shipment.ShipmentItemSource", {shipmentId}).filter(source => source.invoiceId)
            return [...kits, number(one("mantle.account.invoice.Invoice", {invoiceId}).invoiceTotal)].join()
        })
        return {kitsAndBilled}
    },
    then({kitsAndBilled}) {
        kitsAndBilled == ["1,5", "1,5"]
    }
})

feature("a sister company's line sold by the box ships in two parts, which with the charge under it bill what the order comes to", {
    when() {
        call("create#moqui.basic.Uom", {
            uomId: "SWH_BX3",
            description: "Box of 3",
            abbreviation: "swhbx3",
            uomTypeEnumId: "UT_OTHER_MEASURE"
        })
        call("create#moqui.basic.UomConversion", {uomId: "SWH_BX3", toUomId: "OTH_ea", conversionFactor: 3})
        stock(sister, ours, 3)
        const {orderId, orderPartSeqId} = call(ORDERS + "create#Order", {
            vendorPartyId: sister,
            customerPartyId: customer,
            facilityId: ours,
            currencyUomId: "USD"
        })
        const part = {orderId, orderPartSeqId}
        call(ORDERS + "create#OrderItem", {...part, productId, quantity: 1, quantityUomId: "SWH_BX3", unitAmount: 10})
        call("create#mantle.order.OrderItem", {
            ...part,
            parentItemSeqId: "01",
            itemTypeEnumId: "ItemMiscCharge",
            quantity: 1,
            unitAmount: 1
        })
        call(ORDERS + "place#Order", {orderId})
        call(ORDERS + "approve#Order", {orderId})
        // one piece, then the two that are left
        const invoices = [1, 2].map(quantity => {
            const made = {...part, originFacilityId: ours, createPackage: true}
            const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", made)
            call(SHIPMENTS + "update#ShipmentItem", {shipmentId, productId, quantity})
            as("SWH_WORKER", SHIPMENTS + "pack#ShipmentProduct", {shipmentId, productId, quantity})
            as("SWH_WORKER", SHIPMENTS + "pack#Shipment", {shipmentId})
            fixture()
            const {invoiceId} = rows("mantle.shipment.ShipmentItemSource", {shipmentId}).find(source => source.invoiceId)
            return one("mantle.account.invoice.Invoice", {invoiceId})
        })
        return {invoices, lines: rows("mantle.order.OrderItemBilling", {orderId})}
    },
    then({invoices, lines}) {
        invoices.every(invoice => invoice.fromPartyId == sister)
        invoices.map(invoice => number(invoice.invoiceTotal)) == [3.66, 7.34]
        lines.length == 4
    }
})

feature("orders of both companies in one shipment: each company's invoice names who packed it", {
    when() {
        stock(sister, ours, 1)
        stock(org, ours, 1)
        const theirOrder = approvedOrder(sister, customer, ours, 1)
        const ourOrder = approvedOrder(org, customer, ours, 1)
        const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", {
            orderId: theirOrder.orderId,
            orderPartSeqId: theirOrder.orderPartSeqId,
            originFacilityId: ours,
            createPackage: true
        })
        call(SHIPMENTS + "add#OrderPartToShipment", {orderId: ourOrder.orderId, orderPartSeqId: ourOrder.orderPartSeqId, shipmentId})
        as("SWH_WORKER", SHIPMENTS + "pack#ShipmentProduct", {shipmentId, productId, quantity: 2})
        as("SWH_WORKER", SHIPMENTS + "pack#Shipment", {shipmentId})
        const invoiceIds = [theirOrder, ourOrder].map(({orderId}) => rows("mantle.order.OrderItemBilling", {orderId})[0].invoiceId)
        return {
            sellers: invoiceIds.map(invoiceId => one("mantle.account.invoice.Invoice", {invoiceId}).fromPartyId),
            drafters: invoiceIds.map(drafters)
        }
    },
    then({sellers, drafters}) {
        sellers == [sister, org]
        drafters == [["SWH_WORKER"], ["SWH_WORKER"]]
    }
})

feature("our order that ships from a sister company's stock has its pick sheet, before it is packed and after", {
    when() {
        stock(sister, theirs, 2, "SWH-01")
        const {orderId, orderPartSeqId} = approvedOrder(org, customer, theirs, 2)
        const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", {
            orderId,
            orderPartSeqId,
            originFacilityId: theirs,
            createPackage: true
        })
        const sheet = list => {
            const [info] = Array.from(as("SWH_WORKER", PICK, {shipmentId}).productInfoList)
            return Array.from(info[list], place => ({locationSeqId: place.locationSeqId, quantity: number(place.quantity)}))
        }
        const toPick = sheet("reservedLocationInfoList")
        fixture()
        call(SHIPMENTS + "pack#ShipmentProduct", {shipmentId, productId, quantity: 2})
        const [part] = Array.from(as("SWH_SELLER", ORDER_PAGE, {orderId}).orderPartInfoList)
        return {
            toPick,
            packed: sheet("productIssuedLocationInfoList"),
            from: [part.facility.facilityName, part.facilityContactInfo.postalAddress.address1]
        }
    },
    then({toPick, packed, from}) {
        from == ["Warehouse " + theirs, "7 Sister Road"]
        toPick == [{locationSeqId: "SWH-01", quantity: 2}]
        packed == [{locationSeqId: "SWH-01", quantity: 2}]
    }
})

feature("our shipment to a sister company's warehouse shows that warehouse's address", {
    when() {
        const {shipmentId} = call(SHIPMENTS + "create#Shipment", {
            shipmentTypeEnumId: "ShpTpTransfer",
            statusId: "ShipInput",
            fromPartyId: org,
            toPartyId: sister,
            originFacilityId: ours,
            destinationFacilityId: theirs
        })
        return as("SWH_WORKER", DISPLAY, {shipmentId}).toContactInfo
    },
    then(toContactInfo) {
        toContactInfo.postalAddress.address1 == "7 Sister Road"
    }
})

feature("the cancelled lines of our order leave a shipment in a sister company's name", {
    when() {
        const {orderId, orderPartSeqId, orderItemSeqId} = approvedOrder(org, customer, ours, 3, otherProductId)
        const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", {orderId, orderPartSeqId, originFacilityId: ours})
        const now = () => ({
            status: one("mantle.shipment.Shipment", {shipmentId}).statusId,
            quantities: [productId, otherProductId].map(id =>
                number(one("mantle.shipment.ShipmentItem", {shipmentId, productId: id}).quantity)
            )
        })
        const before = now()
        // the order's page counts what is on a shipment, and lists the shipments the user finds
        const page = () => {
            const {shipmentIdSet, quantityNotShippedByItem, orderPartInfoList} = as("SWH_SELLER", ORDER_PAGE, {orderId})
            fixture()
            return [
                Array.from(shipmentIdSet).length,
                number(quantityNotShippedByItem[orderItemSeqId]),
                orderPartInfoList[0].partOtherShipments
            ]
        }
        const listed = page()
        ec.entity.find("mantle.shipment.Shipment").condition({shipmentId}).updateAll({fromPartyId: sister})
        ec.entity.find("mantle.shipment.ShipmentRouteSegment").condition({shipmentId}).updateAll({originFacilityId: theirs})
        const counted = page()
        // a person cancels a line of an order in processing; one of an approved order takes a proposal (ApprovedOrders.js)
        for (const entity of ["mantle.order.OrderHeader", "mantle.order.OrderPart"])
            ec.entity.find(entity).condition({orderId}).updateAll({statusId: "OrderProcessing"})
        const cancel = seqId => as("SWH_SELLER", ORDERS + "cancel#OrderItem", {orderId, orderItemSeqId: seqId})
        cancel(orderItemSeqId)
        const after = now()
        const [other] = rows("mantle.order.OrderItem", {orderId, productId: otherProductId})
        cancel(other.orderItemSeqId)
        return {
            before,
            listed,
            counted,
            after,
            end: now(),
            reason: changeReason("mantle.shipment.Shipment", shipmentId, "ShipCancelled")
        }
    },
    then({before, listed, counted, after, end, reason}) {
        listed == [1, 0, false]
        counted == [0, 0, true]
        before.quantities == [3, 2]
        after.quantities == [0, 2] && after.status == before.status
        // with nothing left on it the shipment is cancelled
        end.quantities == [0, 0] && end.status == "ShipCancelled"
        reason == "Changed by user SWH_SELLER"
    }
})
