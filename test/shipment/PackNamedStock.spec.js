// The stock an order takes when a person names or scans an asset (StockScope.js orderMayTake), packed or given to a reservation:
// the seller's own and its parent company's, a sister company's in a facility that allows other owners, and a sister company's for
// the sister's own order at our facility. By the warehouse's pack and by Mantle's, for a product, a kit's component and a
// reservation moved, under a grant with its filters on writes. Standalone: spec-local organizations, user, facilities, products and
// orders. Run: ./moq test mr-mantle --spec PackNamedStock
const org = "PNS_ORG",
    sister = "PNS_SISTER",
    parent = "PNS_PARENT",
    customer = "PNS_CUST",
    shop = "PNS_SHOP",
    shared = "PNS_SHARED",
    productId = "PNS_PART",
    kitId = "PNS_KIT",
    componentId = "PNS_BOLT",
    pairId = "PNS_PAIR",
    packer = "PNS_PACKER",
    since = "2000-01-01T00:00:00Z"
const ASSETS = "mantle.product.AssetServices.",
    SHIPMENTS = "mantle.shipment.ShipmentServices.",
    WAREHOUSE = "mantle.shipment.WarehouseTaskServices."
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const rows = (entity, conditions) => Array.from(ec.entity.find(entity).condition(conditions).disableAuthz().list())
const one = (entity, conditions) => rows(entity, conditions)[0] || null
let sequence = 0

function fixture() {
    login("john.doe")
    ec.artifactExecution.disableAuthz()
}
// a service as the packer under the grant, in a transaction of its own
function as(name, parameters) {
    try {
        return grants.granted(packer, () => {
            const out = ec.service.sync().name(name).parameters(parameters).requireNewTransaction(true).call() || {}
            if (!ec.message.hasError()) return out
            throw new Error(ec.message.getErrorsString())
        })
    } finally {
        ec.message.clearErrors()
        fixture()
    }
}
function party(partyId, roleTypeId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
    call("create#mantle.party.Organization", {partyId, organizationName: partyId})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
const worksFor = toPartyId =>
    call("create#mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtAgent",
        fromPartyId: packer,
        toPartyId,
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
const receive = (id, ownerPartyId, facilityId, quantity = 2) =>
    call(ASSETS + "receive#Asset", {
        productId: id,
        quantity,
        facilityId,
        ownerPartyId,
        assetTypeEnumId: "AstTpInventory",
        statusId: "AstAvailable",
        acquireCost: 2,
        acquireCostUomId: "USD"
    }).assetId
// an order of one on each line; an approved one is reserved as its line is made, from the earliest stock its seller may take
function order(vendorPartyId, id, facilityId, statusId = "OrderApproved", lines = ["01"]) {
    const key = {orderId: "PNS_ORDER_" + ++sequence, orderPartSeqId: "01"}
    call("create#mantle.order.OrderHeader", {
        orderId: key.orderId,
        statusId,
        entryDate: ec.user.nowTimestamp,
        currencyUomId: "USD"
    })
    call("create#mantle.order.OrderPart", {
        ...key,
        vendorPartyId,
        customerPartyId: customer,
        facilityId,
        statusId
    })
    for (const orderItemSeqId of lines)
        call("create#mantle.order.OrderItem", {
            ...key,
            orderItemSeqId,
            itemTypeEnumId: "ItemProduct",
            productId: id,
            quantity: 1,
            unitAmount: 5
        })
    return key
}
const shipment = (vendorPartyId, id, facilityId, lines) =>
    call(SHIPMENTS + "create#OrderPartShipment", {...order(vendorPartyId, id, facilityId, "OrderApproved", lines), createPackage: true}).shipmentId
// each beside an earlier receipt of the seller's own, which a pack without a named asset would take: [named, issued]
function packed(vendorPartyId, ownerPartyId, facilityId, pack) {
    receive(productId, vendorPartyId, facilityId, 1)
    const assetId = receive(productId, ownerPartyId, facilityId)
    const shipmentId = shipment(vendorPartyId, productId, facilityId)
    pack(shipmentId, assetId)
    return [assetId, rows("mantle.product.issuance.AssetIssuance", {shipmentId}).map(row => row.assetId).join()]
}
const byProduct = (shipmentId, assetId) => as(SHIPMENTS + "pack#ShipmentProduct", {shipmentId, productId, assetId, quantity: 1})
const byLine = (shipmentId, assetId) => {
    const {shipmentItemSourceId} = one("mantle.shipment.ShipmentItemSource", {shipmentId})
    return as(SHIPMENTS + "pack#ShipmentItemSource", {shipmentItemSourceId, assetId, quantity: 1})
}
const byScan = (shipmentId, assetId) => as(SHIPMENTS + "pack#ShipmentProductScan", {shipmentId, scanInput: assetId, quantity: 1})
const byIssue = (shipmentId, assetId) => as(ASSETS + "issue#Asset", {shipmentId, assetId, quantity: 1})
const otherLine = () => ({
    shipmentItemSourceId: one("mantle.shipment.ShipmentItemSource", {shipmentId: shipment(org, productId, shop)}).shipmentItemSourceId
})
const invoiceOf = fromPartyId => () =>
    call("create#mantle.account.invoice.Invoice", {
        ...{invoiceTypeEnumId: "InvoiceSales", statusId: "InvoiceInProcess", currencyUomId: "USD"},
        ...{fromPartyId, toPartyId: customer, invoiceDate: ec.user.nowTimestamp}
    })
// what an issue of our own stock that names more comes to: the quantity issued, or why it was refused
function issueNaming(statusId, extra) {
    const assetId = receive(productId, org, shop, 1)
    const shipmentId = shipment(org, productId, shop)
    ec.artifactExecution.disableEntityEca()
    ec.entity.find("mantle.shipment.Shipment").condition({shipmentId}).one().set("statusId", statusId).update()
    ec.artifactExecution.enableEntityEca()
    try {
        as(ASSETS + "issue#Asset", {shipmentId, assetId, quantity: 1, ...extra()})
        return String(rows("mantle.product.issuance.AssetIssuance", {shipmentId}).length)
    } catch (error) {
        return /\b([A-Z]+_[A-Z_]+):/.exec(error.message)?.[1] || error.message
    }
}
const atWarehouse = parameters => (shipmentId, assetId) =>
    as(WAREHOUSE + "pack#ShipmentStock", {operationKey: "pns-" + ++sequence, shipmentId, quantity: 1, ...parameters(assetId)})

spec({
    setupSpec() {
        fixture()
        for (const partyId of [org, sister, parent]) {
            party(partyId, "OrgInternal")
            call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
                organizationPartyId: partyId,
                sourcePartyId: "DefaultSettings",
                baseCurrencyUomId: "USD"
            })
            call("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {
                organizationPartyId: partyId,
                filterDate: ec.user.nowTimestamp
            })
        }
        party(customer, "Customer")
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtOrgRollup",
            fromPartyId: org,
            fromRoleTypeId: "OrgInternal",
            toPartyId: parent,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
        for (const [facilityId, assetAllowOtherOwner] of [
            [shop, "N"],
            [shared, "Y"]
        ])
            call("create#mantle.facility.Facility", {
                facilityId,
                facilityName: facilityId,
                facilityTypeEnumId: "FcTpWarehouse",
                ownerPartyId: org,
                assetAllowOtherOwner
            })
        for (const id of [productId, kitId, pairId, componentId])
            call("create#mantle.product.Product", {
                productId: id,
                productName: id,
                productTypeEnumId: [kitId, pairId].includes(id) ? "PtPickAssembly" : "PtAsset",
                assetTypeEnumId: "AstTpInventory",
                amountUomId: "OTH_ea"
            })
        for (const [id, quantity] of [
            [kitId, 1],
            [pairId, 2]
        ])
            call("create#mantle.product.ProductAssoc", {
                productId: id,
                toProductId: componentId,
                productAssocTypeEnumId: "PatMfgBom",
                fromDate: since,
                quantity
            })
        call("create#moqui.security.UserGroup", {userGroupId: packer, description: "Named stock"})
        for (const userPermissionId of ["SHIPMENT_PACK", "SALES_ORDER_EDIT"])
            call("create#moqui.security.UserGroupPermission", {userGroupId: packer, userPermissionId, fromDate: since})
        call("create#mantle.party.Party", {partyId: packer, partyTypeEnumId: "PtyPerson", ownerPartyId: org})
        call("create#mantle.party.Person", {partyId: packer, firstName: "Named", lastName: "Stock"})
        worksFor(org)
        call("create#moqui.security.UserAccount", {
            userId: packer,
            username: packer,
            partyId: packer,
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA"
        })
        call("create#moqui.security.UserGroupMember", {userId: packer, userGroupId: packer, fromDate: since})
        grants.services(packer, [
            ...["pack#ShipmentProduct", "pack#ShipmentItemSource", "pack#ShipmentProductScan"].map(name => SHIPMENTS + name),
            ...["pack#ShipmentStock", "pack#ShipmentAssembly"].map(name => WAREHOUSE + name),
            ...["move#AssetReservation", "reserve#AssetForOrderItem", "issue#Asset"].map(name => ASSETS + name)
        ])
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

feature("a pack issues the asset named for it: our own, our parent company's, and a sister company's where the facility shares stock", {
    when() {
        return {
            own: packed(org, org, shop, byProduct),
            parents: packed(org, parent, shop, byLine),
            sisters: packed(org, sister, shared, byProduct),
            scanned: packed(org, parent, shop, byScan),
            issued: packed(org, org, shop, byIssue),
            notShared: packed(org, sister, shop, (shipmentId, assetId) => {
                try {
                    byIssue(shipmentId, assetId)
                } catch (error) {
                    if (!String(error.message).includes("OTHER_OWNER")) throw error
                }
            }),
            // a line of the shipment itself, an invoice of its seller, while it is packed
            named: [
                ...[() => ({}), otherLine, invoiceOf(sister), invoiceOf(org)].map(extra => issueNaming("ShipInput", extra)),
                issueNaming("ShipPacked", () => ({}))
            ]
        }
    },
    then({own, parents, sisters, scanned, issued, notShared, named}) {
        named == ["1", "RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE", "1", "STATUS_FLOW"]
        issued[1] == issued[0]
        notShared[1] == ""
        own[1] == own[0]
        parents[1] == parents[0]
        sisters[1] == sisters[0]
        scanned[1] == scanned[0]
    }
})

feature("the warehouse's pack does the same, and packs a sister company's own order from its stock at our facility", {
    when() {
        const named = assetId => ({productId, assetId})
        const own = packed(org, org, shop, atWarehouse(named)),
            parents = packed(org, parent, shop, atWarehouse(assetId => ({scanInput: assetId}))),
            sisters = packed(org, sister, shared, atWarehouse(named))
        // who sees the sister company's shipments works for it too
        worksFor(sister)
        return {own, parents, sisters, theirOrder: packed(sister, sister, shop, atWarehouse(named))}
    },
    then({own, parents, sisters, theirOrder}) {
        own[1] == own[0]
        parents[1] == parents[0]
        sisters[1] == sisters[0]
        theirOrder[1] == theirOrder[0]
    }
})

feature("a kit is packed with the component named for it, our parent company's", {
    when() {
        receive(componentId, org, shop, 1)
        const assetId = receive(componentId, parent, shop)
        const shipmentId = shipment(org, kitId, shop)
        as(WAREHOUSE + "pack#ShipmentAssembly", {
            operationKey: "pns-" + ++sequence,
            shipmentId,
            productId: componentId,
            quantity: 1,
            assetId
        })
        const {assemblyWorkEffortId: workEffortId} = one("mantle.shipment.Shipment", {shipmentId})
        return {
            assetId,
            components: rows("mantle.product.issuance.AssetIssuance", {workEffortId}).map(row => row.assetId),
            kits: rows("mantle.product.issuance.AssetIssuance", {shipmentId}).map(row => row.productId)
        }
    },
    then({assetId, components, kits}) {
        components == [assetId]
        kits == [kitId]
    }
})

feature("a component named for a kit on two lines, packed for one kit at a time, is issued by what is packed", {
    when() {
        receive(componentId, org, shop, 2)
        const assetId = receive(componentId, org, shop, 5)
        const shipmentId = shipment(org, kitId, shop, ["01", "02"])
        const left = [1, 2].map(() => {
            as(WAREHOUSE + "pack#ShipmentAssembly", {
                operationKey: "pns-" + ++sequence,
                shipmentId,
                productId: componentId,
                quantity: 1,
                assetId
            })
            return one("mantle.product.asset.Asset", {assetId}).quantityOnHandTotal.toNumber()
        })
        // a kit of two takes both from the component named
        const pairShipmentId = shipment(org, pairId, shop)
        const both = receive(componentId, org, shop, 2)
        as(WAREHOUSE + "pack#ShipmentAssembly", {
            operationKey: "pns-" + ++sequence,
            shipmentId: pairShipmentId,
            productId: componentId,
            quantity: 2,
            assetId: both
        })
        const {assemblyWorkEffortId: workEffortId} = one("mantle.shipment.Shipment", {shipmentId: pairShipmentId})
        return {
            left,
            kits: rows("mantle.product.issuance.AssetIssuance", {shipmentId}).map(row => row.quantity.toNumber()),
            both,
            pair: rows("mantle.product.issuance.AssetIssuance", {workEffortId}).map(row => [row.assetId, row.quantity.toNumber()])
        }
    },
    then({left, kits, both, pair}) {
        pair == [[both, 2]]
        left == [4, 3]
        kits == [1, 1]
    }
})

feature("a reservation is moved to our parent company's asset, and an order takes one of theirs in the facility it ships from, not one elsewhere", {
    when() {
        const own = receive(productId, org, shop, 1),
            parents = receive(productId, parent, shop)
        const reserved = key => rows("mantle.product.issuance.AssetReservation", {orderId: key.orderId})
        const moved = order(org, productId, shop, "OrderOpen")
        as(ASSETS + "reserve#AssetForOrderItem", {orderId: moved.orderId, orderItemSeqId: "01", assetId: own})
        const before = reserved(moved)
        as(ASSETS + "move#AssetReservation", {assetReservationId: before[0].assetReservationId, assetId: parents, quantity: 1})
        const ids = list => list.map(row => row.assetId)
        const reservedAs = assetId => {
            const key = order(org, productId, shared, "OrderOpen")
            as(ASSETS + "reserve#AssetForOrderItem", {orderId: key.orderId, orderItemSeqId: "01", assetId})
            return ids(reserved(key))
        }
        const there = receive(productId, parent, shared)
        return {own, parents, there, before: ids(before), after: ids(reserved(moved)),
            inFacility: reservedAs(there), elsewhere: reservedAs(parents)}
    },
    then({own, parents, there, before, after, inFacility, elsewhere}) {
        before == [own] && after == [parents]
        inFacility == [there]
        elsewhere.length == 1 && !elsewhere.includes(parents)
    }
})
