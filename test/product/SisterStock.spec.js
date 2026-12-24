// What our people's services decide on where a sister company's records come in, under a grant of our organization alone
// (MANTLE_USER_ORG): an order of ours on the sister's stock in its warehouse is changed and cancelled, and what is let go serves
// the sister's order that waits for it; a line of the sister's product counts in the product's stock unit; a kit of the sister's
// product is packed from its parts; and what we receive and are paid is posted where our books are a parent organization's that
// the person has no part in. A record a person may not see is refused to a call of their own as one that is not there.
// The warehouse's own work for a sister: SisterWarehouse. Standalone: spec-local records.
// Run: ./moq test mr-mantle --spec SisterStock
const org = "SST_ORG",
    sister = "SST_SISTER",
    parent = "SST_PARENT",
    customer = "SST_CUSTOMER",
    ours = "SST_OURS",
    theirs = "SST_THEIRS",
    bolt = "SST_BOLT",
    theirPart = "SST_THEIR_PART",
    theirKit = "SST_THEIR_KIT",
    box = "SST_BX3",
    person = "SST_PERSON",
    since = "2000-01-01T00:00:00Z"
const ORDERS = "mantle.order.OrderServices.",
    STOCK = "mantle.product.AssetServices.",
    SHIPMENTS = "mantle.shipment.ShipmentServices.",
    PICK = "mantle.shipment.ShipmentInfoServices.get#ShipmentPickPackInfo",
    PAYMENT = "mantle.account.payment.Payment",
    RESERVATION = "mantle.product.issuance.AssetReservation"
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const rows = (entity, conditions) => Array.from(ec.entity.find(entity).condition(conditions).disableAuthz().list())
const one = (entity, conditions) => rows(entity, conditions)[0] || null
const number = value => Number(String(value ?? 0))
const total = (list, field) => list.reduce((sum, row) => sum + number(row[field]), 0)
// a service as our person under the grant, in a transaction of its own; its errors are thrown
const as = (name, parameters) =>
    grants.granted(person, () => {
        const out = ec.service.sync().name(name).parameters(parameters).requireNewTransaction(true).call() || {}
        if (!ec.message.hasError()) return out
        const problem = ec.message.getErrorsString()
        ec.message.clearErrors()
        throw new Error(problem)
    })
const refusal = work => {
    try {
        work()
        return null
    } catch (error) {
        return error.message
    }
}
function fixture() {
    login("john.doe")
    ec.artifactExecution.disableAuthz()
}
function party(partyId, roleTypeId, ownerPartyId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId})
    call("create#mantle.party.Organization", {partyId, organizationName: partyId})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
function user(permissions, services) {
    call("create#moqui.security.UserGroup", {userGroupId: person, description: "Sister stock"})
    for (const userPermissionId of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: person, userPermissionId, fromDate: since})
    call("create#mantle.party.Party", {partyId: person, partyTypeEnumId: "PtyPerson", ownerPartyId: org})
    call("create#mantle.party.Person", {partyId: person, firstName: "Our", lastName: "Person"})
    call("create#mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtAgent",
        fromPartyId: person,
        toPartyId: org,
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
    call("create#moqui.security.UserAccount", {
        userId: person,
        username: person,
        partyId: person,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    call("create#moqui.security.UserGroupMember", {userId: person, userGroupId: person, fromDate: since})
    grants.services(person, services)
}
const product = (productId, more = {}) =>
    call("create#mantle.product.Product", {
        productId,
        productName: "Sister stock " + productId,
        productTypeEnumId: "PtAsset",
        assetTypeEnumId: "AstTpInventory",
        amountUomId: "OTH_ea",
        ...more
    })
const stock = (ownerPartyId, facilityId, productId, quantity) =>
    call(STOCK + "receive#Asset", {
        productId,
        quantity,
        facilityId,
        ownerPartyId,
        assetTypeEnumId: "AstTpInventory",
        statusId: "AstAvailable",
        acquireCost: 3
    }).assetId
// an approved order of one line at 5 a piece
function approvedOrder(vendorPartyId, facilityId, productId, quantity) {
    const {orderId, orderPartSeqId} = call(ORDERS + "create#Order", {
        vendorPartyId,
        customerPartyId: customer,
        facilityId,
        currencyUomId: "USD"
    })
    const line = {orderId, orderPartSeqId, productId, quantity, unitAmount: 5, itemTypeEnumId: "ItemProduct"}
    const {orderItemSeqId} = call(ORDERS + "add#OrderProductQuantity", line)
    call(ORDERS + "place#Order", {orderId})
    call(ORDERS + "approve#Order", {orderId})
    return {orderId, orderPartSeqId, orderItemSeqId}
}

spec({
    setupSpec() {
        fixture()
        for (const partyId of [org, sister, parent]) party(partyId, "OrgInternal", partyId)
        call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
            organizationPartyId: parent,
            sourcePartyId: "DefaultSettings",
            baseCurrencyUomId: "USD"
        })
        // the accounts of stock are those of the parent's account types
        ec.entity.find("mantle.ledger.config.AssetTypeGlAccount").condition({organizationPartyId: parent}).deleteAll()
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtOrgRollup",
            fromPartyId: org,
            fromRoleTypeId: "OrgInternal",
            toPartyId: parent,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
        party(customer, "Customer", "_NA_")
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
        call("create#moqui.basic.Uom", {
            uomId: box,
            description: "Box of 3",
            abbreviation: "sstbx3",
            uomTypeEnumId: "UT_OTHER_MEASURE"
        })
        call("create#moqui.basic.UomConversion", {uomId: box, toUomId: "OTH_ea", conversionFactor: 3})
        product(bolt)
        product(theirPart, {ownerPartyId: sister})
        product(theirKit, {ownerPartyId: sister, productTypeEnumId: "PtPickAssembly"})
        call("create#mantle.product.ProductAssoc", {
            productId: theirKit,
            toProductId: theirPart,
            productAssocTypeEnumId: "PatMfgBom",
            quantity: 2,
            fromDate: since
        })
        user(
            [
                "SALES_ORDER_EDIT",
                "ORDER_APPROVE",
                "SHIPMENT_PACK",
                "SHIPMENT_VIEW",
                "STOCK_RECEIVE",
                "PAYMENT_EDIT",
                "ACCOUNTING_VIEW"
            ],
            [
                ORDERS + "cancel#OrderItem",
                ORDERS + "get#OrderItemStockFactor",
                STOCK + "get#AvailableForOrder",
                STOCK + "receive#Asset",
                STOCK + "reduce#AssetReservation",
                STOCK + "reserve#AssetForOrderItem",
                SHIPMENTS + "pack#ShipmentProductScan",
                PICK,
                "update#" + PAYMENT
            ]
        )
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

feature(
    "our order on a sister company's stock in its warehouse is changed and cancelled; the stock let go serves the sister's order",
    {
        when() {
            const assetId = stock(sister, theirs, bolt, 3)
            const {orderId, orderPartSeqId, orderItemSeqId} = approvedOrder(org, theirs, bolt, 3)
            const waiting = approvedOrder(sister, theirs, bolt, 1).orderId
            // a person cancels a line of an order in processing; one of an approved order takes a proposal (ApprovedOrders.js)
            for (const entity of ["mantle.order.OrderHeader", "mantle.order.OrderPart"])
                ec.entity.find(entity).condition({orderId}).updateAll({statusId: "OrderProcessing"})
            const reserved = order =>
                rows(RESERVATION, {orderId: order}).map(row => [
                    row.assetId,
                    number(row.quantity),
                    number(row.quantityNotAvailable)
                ])
            const now = () => ({
                ours: reserved(orderId),
                theirs: reserved(waiting),
                free: number(one("mantle.product.asset.Asset", {assetId}).availableToPromiseTotal)
            })
            const line = {orderId, orderItemSeqId}
            const before = now()
            as(ORDERS + "cancel#OrderItem", {...line, cancelQuantity: 1})
            const fewer = now()
            // reserved again from the start, by a call of the person's own
            as(STOCK + "reserve#AssetForOrderItem", {...line, resetReservations: true})
            const again = now()
            as(ORDERS + "cancel#OrderItem", line)
            const [hidden] = rows(RESERVATION, {orderId: waiting})
            return {
                assetId,
                before,
                fewer,
                again,
                end: now(),
                available: number(
                    as(STOCK + "get#AvailableForOrder", {orderId, orderPartSeqId, productId: bolt}).availableToPromiseTotal
                ),
                hidden: hidden.assetReservationId,
                refused: refusal(() => as(STOCK + "reduce#AssetReservation", {assetReservationId: hidden.assetReservationId}))
            }
        },
        then({assetId, before, fewer, again, end, available, hidden, refused}) {
            before == {ours: [[assetId, 3, 0]], theirs: [[assetId, 1, 1]], free: -1}
            fewer == {ours: [[assetId, 2, 0]], theirs: [[assetId, 1, 0]], free: 0}
            again == fewer
            end == {ours: [], theirs: [[assetId, 1, 0]], free: 2}
            available == 2
            refused.includes("Reservation " + hidden + " not found")
        }
    }
)

feature("our order of a sister company's kit is packed from its parts, the kit and its boxes counted in stock units", {
    when() {
        stock(org, ours, theirPart, 4)
        const {orderId, orderPartSeqId} = approvedOrder(org, ours, theirKit, 2)
        const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", {
            orderId,
            orderPartSeqId,
            originFacilityId: ours,
            createPackage: true
        })
        const page = Array.from(as(PICK, {shipmentId}).productInfoList).map(info => info.productId)
        as(SHIPMENTS + "pack#ShipmentProductScan", {shipmentId, scanInput: theirPart, quantity: 4})
        return {
            page,
            sources: rows("mantle.shipment.ShipmentItemSource", {shipmentId}),
            issued: rows("mantle.product.issuance.AssetIssuance", {shipmentId}),
            boxed: number(as(ORDERS + "get#OrderItemStockFactor", {productId: theirPart, quantityUomId: box}).stockFactor)
        }
    },
    then({page, sources, issued, boxed}) {
        page == [theirPart]
        sources.length == 1 && number(sources[0].quantityNotHandled) == 0 && sources[0].statusId == "SisPacked"
        total(issued, "quantity") == 2 && issued.every(row => row.productId == theirKit)
        boxed == 3
    }
})

feature("what we receive and are paid is posted by our parent organization's settings, though the person has no part in it", {
    when() {
        as(STOCK + "receive#Asset", {productId: bolt, quantity: 5, facilityId: ours, ownerPartyId: org, acquireCost: 3})
        fixture()
        const {paymentId} = call("create#" + PAYMENT, {
            fromPartyId: customer,
            toPartyId: org,
            amount: 10,
            amountUomId: "USD",
            paymentTypeEnumId: "PtInvoicePayment",
            paymentInstrumentEnumId: "PiCompanyCheck",
            statusId: "PmntPromised"
        })
        const {lastUpdatedStamp} = one(PAYMENT, {paymentId})
        as("update#" + PAYMENT, {paymentId, statusId: "PmntDelivered", effectiveDate: ec.user.nowTimestamp, lastUpdatedStamp})
        const posted = rows("mantle.ledger.transaction.AcctgTrans", {organizationPartyId: org})
            .filter(trans => trans.paymentId || trans.assetReceiptId)
            .map(trans => {
                const entries = rows("mantle.ledger.transaction.AcctgTransEntry", {acctgTransId: trans.acctgTransId})
                const amounts = entries
                    .filter(entry => entry.glAccountId)
                    .map(entry => entry.debitCreditFlag + number(entry.amount))
                return [trans.acctgTransTypeEnumId, trans.isPosted, trans.glJournalId, ...amounts.sort()].join(" ")
            })
            .sort()
        return {posted}
    },
    then({posted}) {
        // with the kit's parts, received by the administrator
        posted == ["AttIncomingPayment Y  C10 D10", "AttInventoryReceipt Y  C12 D12", "AttInventoryReceipt Y  C15 D15"]
    }
})
