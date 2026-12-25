// What our people's services decide on where a sister company's records come in, under a grant of our organization alone
// (MANTLE_USER_ORG): an order of ours on the sister's stock in its warehouse is changed and cancelled, and what is let go serves
// the sister's order that waits for it; a line of the sister's product counts in the product's stock unit; a kit of the sister's
// product is packed from its parts; and what we receive and are paid is posted where our books are a parent organization's that
// the person has no part in. What a person names is another matter: no product, warehouse or stock of an unrelated organization of
// ours comes to their order that way, and what a service tells of it is what it tells of none. A record a person may not see is refused to a call of their own as one that is not there.
// The warehouse's own work for a sister: SisterWarehouse. Standalone: spec-local records.
// Run: ./moq test mr-mantle --spec SisterStock
const org = "SSK_ORG",
    sister = "SSK_SISTER",
    parent = "SSK_PARENT",
    customer = "SSK_CUSTOMER",
    ours = "SSK_OURS",
    theirs = "SSK_THEIRS",
    bolt = "SSK_BOLT",
    theirPart = "SSK_THEIR_PART",
    theirKit = "SSK_THEIR_KIT",
    stranger = "SSK_STRANGER",
    strangers = "SSK_STRANGERS",
    strangerPart = "SSK_STRANGER_PART",
    box = "SSK_BX3",
    person = "SSK_PERSON",
    since = "2000-01-01T00:00:00Z"
const ORDERS = "mantle.order.OrderServices.",
    SALES = "mantle.order.SalesOrderServices.",
    QUOTES = "mantle.order.SalesQuoteServices.",
    STOCK = "mantle.product.AssetServices.",
    SHIPMENTS = "mantle.shipment.ShipmentServices.",
    PICK = "mantle.shipment.ShipmentInfoServices.get#ShipmentPickPackInfo",
    ORDER_PAGE = "mantle.order.OrderInfoServices.get#OrderDisplayInfo",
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
        for (const partyId of [org, sister, parent, stranger]) party(partyId, "OrgInternal", partyId)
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
            [theirs, sister],
            [strangers, stranger]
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
        product(strangerPart, {ownerPartyId: stranger})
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
                "ACCOUNTING_VIEW",
                "SALES_VIEW",
                "SALES_TEAM_VIEW",
                "SALES_QUOTE_EDIT",
                "PRICE_VIEW",
                "PURCHASE_ORDER_EDIT"
            ],
            [
                ORDERS + "cancel#OrderItem",
                ORDERS + "create#Order",
                ORDERS + "create#OrderPart",
                ORDERS + "create#OrderItem",
                ORDERS + "add#OrderProductQuantity",
                SALES + "create#SalesOrder",
                SALES + "store#SalesOrderLine",
                SALES + "add#SalesOrderLines",
                QUOTES + "create#Quote",
                QUOTES + "store#QuoteLine",
                "mantle.order.PurchaseServices.store#PurchaseOrderItem",
                ORDER_PAGE,
                SHIPMENTS + "create#OrderPartShipment",
                SHIPMENTS + "create#ShipmentItem",
                SHIPMENTS + "pack#ShipmentProduct",
                SHIPMENTS + "convert#ProductBoxQuantity",
                STOCK + "remove#OrderItemReservations",
                STOCK + "change#AssetQuantity",
                STOCK + "displace#AssetReservations",
                STOCK + "cancel#AssetIssuance",
                STOCK + "create#ProductAssetAdHoc",
                "update#mantle.product.asset.Asset",
                "create#mantle.product.asset.AssetDetail",
                ORDERS + "get#OrderItemStockFactor",
                STOCK + "get#AvailableForOrder",
                STOCK + "get#AvailableInventory",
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

feature("our order of a sister company's kit ships as ours do: packed from its parts, the kit and its boxes in stock units", {
    when() {
        stock(org, ours, theirPart, 4)
        const {orderId, orderPartSeqId} = approvedOrder(org, ours, theirKit, 2)
        const boxLine = call("create#mantle.order.OrderItem", {
            orderId,
            orderPartSeqId,
            productId: theirPart,
            quantityUomId: box,
            quantity: 0,
            itemTypeEnumId: "ItemProduct"
        }).orderItemSeqId
        const toShip = () => number(as(ORDER_PAGE, {orderId}).quantityNotShippedByPart[orderPartSeqId])
        const before = toShip()
        const {shipmentId} = as(SHIPMENTS + "create#OrderPartShipment", {
            orderId,
            orderPartSeqId,
            originFacilityId: ours,
            createPackage: true
        })
        const page = Array.from(as(PICK, {shipmentId}).productInfoList).map(info => info.productId)
        as(SHIPMENTS + "pack#ShipmentProductScan", {shipmentId, scanInput: theirPart, quantity: 4})
        return {
            page,
            left: [before, toShip()],
            sources: rows("mantle.shipment.ShipmentItemSource", {shipmentId}),
            issued: rows("mantle.product.issuance.AssetIssuance", {shipmentId}),
            boxed: number(as(ORDERS + "get#OrderItemStockFactor", {orderId, orderItemSeqId: boxLine}).stockFactor)
        }
    },
    then({page, left, sources, issued, boxed}) {
        page == [theirPart]
        left == [2, 0]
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

feature(
    "our stock that a sister company's order holds is counted down and put on hold; a person's own call moves no reservation of it",
    {
        when() {
            const nut = product("SSK_NUT").productId
            const assetId = stock(org, ours, nut, 20)
            const held = approvedOrder(sister, ours, nut, 18).orderId
            const now = () => {
                const asset = one("mantle.product.asset.Asset", {assetId})
                const mine = rows(RESERVATION, {orderId: held, assetId})
                return [
                    asset.statusId,
                    number(asset.quantityOnHandTotal),
                    number(asset.availableToPromiseTotal),
                    total(mine, "quantity")
                ]
            }
            const all = () => total(rows(RESERVATION, {orderId: held}), "quantity")
            const refused = refusal(() => as(STOCK + "displace#AssetReservations", {assetId, quantity: 20}))
            const start = now()
            as(STOCK + "change#AssetQuantity", {assetId, quantityDiff: -5})
            const counted = [now(), all()]
            const {lastUpdatedStamp} = one("mantle.product.asset.Asset", {assetId})
            as("update#mantle.product.asset.Asset", {assetId, statusId: "AstOnHold", lastUpdatedStamp})
            return {assetId, refused, start, counted, end: [now(), all()]}
        },
        then({assetId, refused, start, counted, end}) {
            refused.includes("Asset " + assetId + " is reserved for an order that is not available to you")
            start == ["AstAvailable", 20, 2, 18]
            counted == [["AstAvailable", 15, 0, 15], 18]
            end == [["AstOnHold", 15, 15, 0], 18]
        }
    }
)

feature(
    "a person moves what our orders hold of an asset and takes back what was issued of our stock, not of a sister company's",
    {
        when() {
            const pin = product("SSK_PIN").productId
            const [first, second] = [stock(org, ours, pin, 4), stock(org, ours, pin, 4)]
            const {orderId} = approvedOrder(org, ours, pin, 4)
            const held = () => rows(RESERVATION, {orderId}).map(row => [row.assetId, number(row.quantity)])
            const before = held()
            as(STOCK + "displace#AssetReservations", {assetId: before[0][0], quantity: 4})
            const moved = held()
            const issued = assetId => {
                const issue = {assetId, productId: pin, quantity: 2, issuedDate: ec.user.nowTimestamp}
                const {assetIssuanceId} = call("create#mantle.product.issuance.AssetIssuance", issue)
                const {productId, issuedDate: effectiveDate} = issue
                const taken = {quantityOnHandDiff: -2, availableToPromiseDiff: -2}
                call("create#mantle.product.asset.AssetDetail", {assetId, productId, assetIssuanceId, effectiveDate, ...taken})
                const left = () => [
                    number(one("mantle.product.issuance.AssetIssuance", {assetIssuanceId}).quantity),
                    number(one("mantle.product.asset.Asset", {assetId}).quantityOnHandTotal)
                ]
                return {assetIssuanceId, left}
            }
            const cancel = ({assetIssuanceId, left}) => {
                const refused = refusal(() => as(STOCK + "cancel#AssetIssuance", {assetIssuanceId}))
                return {refused, left: left()}
            }
            const own = cancel(issued(moved[0][0] === first ? second : first))
            fixture()
        const sisters = issued(stock(sister, ours, pin, 4))
            return {
                other: before[0][0] === first ? second : first,
                before,
                moved,
                own,
                sisterIssuanceId: sisters.assetIssuanceId,
                theirs: cancel(sisters)
            }
        },
        then({other, before, moved, own, sisterIssuanceId, theirs}) {
            before.length == 1 && before[0][1] == 4
            moved == [[other, 4]]
            own == {refused: null, left: [0, 4]}
            theirs == {refused: theirs.refused, left: [2, 2]}
            theirs.refused.includes("Asset of issuance " + sisterIssuanceId + " not found")
        }
    }
)

feature("a line that is short gives back all that was reserved for it", {
    when() {
        const assetId = stock(org, ours, theirPart, 6)
        const {orderId, orderItemSeqId} = approvedOrder(org, ours, theirPart, 20)
        const before = total(rows(RESERVATION, {orderId}), "quantity")
        as(STOCK + "remove#OrderItemReservations", {orderId, orderItemSeqId})
        return {
            before,
            left: rows(RESERVATION, {orderId}).length,
            free: number(one("mantle.product.asset.Asset", {assetId}).availableToPromiseTotal)
        }
    },
    then({before, left, free}) {
        before == 20 && left == 0 && free == 6
    }
})

feature("a person names no product, warehouse or stock of an unrelated organization for their order, by whichever service", {
    when() {
        const assetId = stock(stranger, strangers, strangerPart, 60)
        const parties = {vendorPartyId: org, customerPartyId: customer, currencyUomId: "USD"}
        const draft = as(ORDERS + "create#Order", {...parties, facilityId: ours})
        const line = {orderId: draft.orderId, orderPartSeqId: draft.orderPartSeqId, productId: strangerPart, quantity: 1}
        const purchase = as(ORDERS + "create#Order", {
            vendorPartyId: customer,
            customerPartyId: org,
            currencyUomId: "USD",
            facilityId: ours
        })
        const sold = {organizationPartyId: org, customerPartyId: customer}
        const revised = name => {
            const {orderId} = as(name, sold)
            return {orderId, orderRevision: one("mantle.order.OrderHeader", {orderId}).orderRevision || 1}
        }
        const sale = revised(SALES + "create#SalesOrder")
        const quote = revised(QUOTES + "create#Quote")
        const entered = {productId: strangerPart, quantity: 1, unitAmount: 9, overrideReason: "Asked"}
        const refusals = names => names.map(([name, parameters]) => refusal(() => as(name, parameters)))
        const lines = refusals([
            [ORDERS + "create#OrderItem", line],
            [ORDERS + "add#OrderProductQuantity", {...line, unitAmount: 5}],
            [ORDERS + "create#OrderItem", {...line, requireInventory: true}],
            [SALES + "store#SalesOrderLine", {...sale, ...entered}],
            [SALES + "add#SalesOrderLines", {...sale, lines: [entered]}],
            [QUOTES + "store#QuoteLine", {...quote, ...entered}],
            ["mantle.order.PurchaseServices.store#PurchaseOrderItem", {...line, ...purchase, unitAmount: 5}]
        ])
        const written = [draft, purchase, sale, quote].flatMap(({orderId}) => rows("mantle.order.OrderItem", {orderId})).length
        const facilities = refusals([
            [ORDERS + "create#Order", {...parties, facilityId: strangers}],
            [ORDERS + "create#OrderPart", {...parties, orderId: draft.orderId, facilityId: strangers}]
        ])
        fixture()
        // an order that is there already: its line of another product reserves no part that a person names
        const {orderId, orderPartSeqId, orderItemSeqId} = approvedOrder(org, strangers, bolt, 4)
        const part = {orderId, orderItemSeqId, componentProductId: strangerPart, componentQuantity: 1000}
        const parts = [
            refusal(() => as(STOCK + "reserve#AssetForOrderItem", part)),
            refusal(() => as(STOCK + "get#AvailableForOrder", {orderId, orderPartSeqId, productId: strangerPart}))
        ]
        fixture()
        // what each says of the hidden product is what it says of none
        const {shipmentId} = call(SHIPMENTS + "create#OrderPartShipment", {orderId, orderPartSeqId, originFacilityId: ours})
        const told = productId => {
            const known = [
                refusal(() => as(STOCK + "create#ProductAssetAdHoc", {productId, facilityId: ours, ownerPartyId: org})),
                refusal(() =>
                    as(SHIPMENTS + "convert#ProductBoxQuantity", {productId, originalQuantity: 1, originalQuantityUomId: box})
                ),
                refusal(() => as(SHIPMENTS + "create#ShipmentItem", {shipmentId, productId, quantity: 1})),
                refusal(() => as(SHIPMENTS + "pack#ShipmentProduct", {shipmentId, productId, quantity: 1})),
                String(as(ORDERS + "get#OrderItemStockFactor", {productId, quantityUomId: box}).stockFactor)
            ]
            return known
                .join("|")
                .replaceAll(productId, "X")
                .replace(/\s+at .*/g, "")
        }
        const hidden = told(strangerPart)
        // stock we received once that is the stranger's now: a detail by our old receipt does not change it
        const none = told("SSK_NONE")
        fixture()
        const passedId = stock(org, ours, bolt, 9)
        const [{assetReceiptId}] = rows("mantle.product.receipt.AssetReceipt", {assetId: passedId})
        ec.entity
            .find("mantle.product.asset.Asset")
            .condition({assetId: passedId})
            .updateAll({ownerPartyId: stranger, facilityId: strangers})
        const passed = refusal(() =>
            as("create#mantle.product.asset.AssetDetail", {
                assetId: passedId,
                assetReceiptId,
                quantityOnHandDiff: -4,
                availableToPromiseDiff: -4
            })
        )
        const quantity = id => number(one("mantle.product.asset.Asset", {assetId: id}).availableToPromiseTotal)
        return {lines, written, facilities, parts, hidden, none, passed, free: [quantity(assetId), quantity(passedId)]}
    },
    then({lines, written, facilities, parts, hidden, none, passed, free}) {
        lines.length == 7
// a service that asks for the product itself says so in its own words, the others that it is not found
        lines.filter(message => !/Product SSK_STRANGER_PART not found|PRODUCT_REQUIRED/.test(message)) == []
        written == 0
        facilities.every(message => message.includes("FACILITY_UNAVAILABLE"))
        parts[0].includes("COMPONENT_GIVEN")
        parts[1].includes("Product " + strangerPart + " not found")
        hidden == none
        passed != null
        free == [60, 9]
    }
})

feature("a sister company's warehouse that shares the stock in it does so for whoever asks", {
    when() {
        product("SSK_SHARED")
        stock(org, theirs, "SSK_SHARED", 4)
        const asked = {productId: "SSK_SHARED", facilityId: theirs, vendorPartyId: sister}
        const available = () => number(as(STOCK + "get#AvailableInventory", asked).availableToPromiseTotal)
        const shared = available()
        const share = assetAllowOtherOwner => call("update#mantle.facility.Facility", {facilityId: theirs, assetAllowOtherOwner})
        share("N")
        const kept = available()
        share("Y")
        return {shared, kept}
    },
    then({shared, kept}) {
        shared == 4
        kept == 0
    }
})

feature(
    "a returned product of a sister company is replaced by itself or another variant of its base, not by any other of theirs",
    {
        when() {
            fixture()
            const [base, small, large] = ["_BASE", "_SMALL", "_LARGE"].map(name => "SSK" + name)
            product(base, {ownerPartyId: sister, productTypeEnumId: "PtVirtual"})
            for (const productId of [small, large]) {
                product(productId, {ownerPartyId: sister})
                const variant = {productId: base, toProductId: productId, productAssocTypeEnumId: "PatVariant", fromDate: since}
                call("create#mantle.product.ProductAssoc", variant)
            }
            const {orderId, orderItemSeqId} = approvedOrder(org, ours, small, 1)
            const {replacing, brought, variantsOf} = ec.resource.script(
                "component://mr-mantle/service/mantle/product/ProductReads.js"
            )
            const found = replacementProductId =>
                replacing({orderId, orderItemSeqId, productId: small, replacementProductId}, () =>
                    brought(replacementProductId || small)
                )
            return {
                found: [null, large, theirPart].map(found),
                offered: variantsOf(small).sort(),
                none: variantsOf(bolt),
                small,
                large
            }
        },
        then({found, offered, none, small, large}) {
            found == [true, true, false]
            offered == [large, small]
            none == []
        }
    }
)
