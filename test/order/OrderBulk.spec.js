// Orders stored from an external source (store#Order create and revise) and bulk part status changes
// (mantle.order.OrderBulkServices). New spec, no Groovy original.
// The seller is the spec's own internal organization, with no tax nexus and no organization above it (so no inherited tax
// gateway): the orders stay untaxed whatever a component's demo data gives Biziwork Retail (the BOSS demo's Utah nexus).
const effectiveTime = Date.now()
const vendorId = "OBULK_SELLER", facilityId = "ZIRET_WH"
let orderId, partSeqId, firstItemSeqId, otherOrderId

spec({
    stepwise: true,
    tempSequences: { start: 59100, banks: { "mantle.party.Party": 20, "mantle.order.OrderHeader": 20, "mantle.contact.ContactMech": 10 } },
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
        ec.artifactExecution.disableAuthz()
        call("store#mantle.party.Party", { partyId: vendorId, partyTypeEnumId: "PtyOrganization", ownerPartyId: vendorId })
        call("store#mantle.party.Organization", { partyId: vendorId, organizationName: "Order Bulk Seller" })
        call("store#mantle.party.PartyRole", { partyId: vendorId, roleTypeId: "OrgInternal" })
        ec.artifactExecution.enableAuthz()
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() },
})

const n = (value) => dec(value).toNumber()
function errorOf(name, params) {
    try { call(name, params) } catch (e) { ec.message.clearErrors(); return String(e.message) }
    return null
}
const items = (id) => Array.from(ec.entity.find("mantle.order.OrderItem").condition("orderId", id).orderBy("orderItemSeqId").list())
const header = (id) => ec.entity.find("mantle.order.OrderHeader").condition("orderId", id).one()
function purchaseOrder(extra) {
    return Object.assign({
        header: { externalId: "EXT-PO-1", otherPartyOrderId: "PO-1001", externalRevision: "1", placedDate: effectiveTime - 3600000, vendorPartyId: vendorId, facilityId },
        parties: [{ idValue: "BULK-CUST-1", partyIdTypeEnumId: "PtidCust", roleTypeId: "Customer", organizationName: "Bulk Customer Inc",
                    address: { contactMechPurposeId: "PostalShippingDest", address1: "10 Bulk Way", city: "Orem", stateProvinceGeoId: "USA_UT", postalCode: "84057", countryGeoId: "USA" } }],
        notes: [{ noteText: "Ship with care" }],
        items: [{ productId: "DEMO_1_1", itemTypeEnumId: "ItemProduct", externalItemSeqId: "1", quantity: 2, unitAmount: 10, itemDescription: "First" },
                { productId: "NO_SUCH_PRODUCT", itemTypeEnumId: "ItemProduct", externalItemSeqId: "2", quantity: 1, unitAmount: 3, itemDescription: "Unknown product" }],
    }, extra)
}

feature("store a new order from an external source: parties, notes and items", {
    when() {
        const out = call("mantle.order.OrderBulkServices.store#Order", purchaseOrder())
        orderId = out.orderId; partSeqId = out.orderPartSeqId
        const list = items(orderId)
        firstItemSeqId = list[0].orderItemSeqId
        const customer = Array.from(ec.entity.find("mantle.party.PartyIdentification").condition("idValue", "BULK-CUST-1").list())[0]
        const roles = Array.from(ec.entity.find("mantle.order.OrderPartParty").condition("orderId", orderId).list())
        const notes = ec.resource.script("component://mr-mantle/service/mantle/order/OrderNotes.js").list(orderId)
        return { out, list, customer, roles, notes, h: header(orderId) }
    },
    then({ out, list, customer, roles, notes, h }) {
        orderId != null
        n(out.orderRevision) >= 1
        list.length == 2
        list[0].productId == "DEMO_1_1"
        // an unknown product is kept as an item with a comment and no product
        list[1].productId == null
        list[1].comments.includes("does not exist")
        customer != null
        roles.length == 1
        roles[0].partyId == customer.partyId
        notes.length == 1
        notes[0].noteText == "Ship with care"
        h.externalId == "EXT-PO-1"
        ec.entity.find("mantle.order.OrderPart").condition("orderId", orderId).one().otherPartyOrderId == "PO-1001"
    },
})

feature("a same or older revision is refused; a newer one updates items, adds notes and removes missing items", {
    when() {
        const same = errorOf("mantle.order.OrderBulkServices.store#Order", purchaseOrder())
        const revised = purchaseOrder({
            header: { externalId: "EXT-PO-1", otherPartyOrderId: "PO-1001", externalRevision: "2", placedDate: effectiveTime - 3600000, vendorPartyId: vendorId, facilityId },
            notes: [{ noteText: "Ship with care" }, { noteText: "Second note" }],
            items: [{ productId: "DEMO_1_1", itemTypeEnumId: "ItemProduct", externalItemSeqId: "1", quantity: 5, unitAmount: 10, itemDescription: "First changed" },
                    { productId: "DEMO_2_1", itemTypeEnumId: "ItemProduct", externalItemSeqId: "3", quantity: 1, unitAmount: 7, itemDescription: "New item" }],
        })
        // the customer is found again by its identification
        const customerId = Array.from(ec.entity.find("mantle.party.PartyIdentification").condition("idValue", "BULK-CUST-1").list())[0].partyId
        revised.header.customerPartyId = customerId
        // a note is keyed by its date, so the revision comes a minute later than the first store
        ec.user.setEffectiveTime(effectiveTime + 60000)
        const out = call("mantle.order.OrderBulkServices.store#Order", revised)
        const list = items(orderId)
        const notes = ec.resource.script("component://mr-mantle/service/mantle/order/OrderNotes.js").list(orderId)
        return { same, out, list, notes, h: header(orderId) }
    },
    then({ same, out, list, notes }) {
        same.includes("Newer or same revision")
        out.orderId == orderId
        // item 1 changed, the unknown product item (2) was missing so it is gone, item 3 is new
        list.length == 2
        n(list.find(i => i.externalItemSeqId == "1").quantity) == 5
        list.find(i => i.externalItemSeqId == "3").productId == "DEMO_2_1"
        list.some(i => i.externalItemSeqId == "2") == false
        notes.length == 2
    },
})

feature("a revision that names no seller keeps its order's", {
    when() {
        const customerPartyId = Array.from(ec.entity.find("mantle.party.PartyIdentification").condition("idValue", "BULK-CUST-1").list())[0].partyId
        const revised = call("mantle.order.OrderBulkServices.store#Order", purchaseOrder({
            header: { externalId: "EXT-PO-1", otherPartyOrderId: "PO-1001", externalRevision: "3", customerPartyId }, notes: [],
            items: [{ productId: "DEMO_1_1", itemTypeEnumId: "ItemProduct", externalItemSeqId: "1", quantity: 4, unitAmount: 10 }],
        }))
        return { revised, part: ec.entity.find("mantle.order.OrderPart").condition("orderId", orderId).one(), list: items(orderId) }
    },
    then({ revised, part, list }) {
        revised.orderId == orderId
        part.vendorPartyId == vendorId
        list.length == 1 && n(list[0].quantity) == 4
    },
})

feature("a revision that keeps the items it does not name takes none off", {
    when() {
        const customerPartyId = Array.from(
            ec.entity.find("mantle.party.PartyIdentification").condition("idValue", "BULK-CUST-1").list()
        )[0].partyId
        const store = (externalRevision, externalItemSeqId, extra) =>
            call(
                "mantle.order.OrderBulkServices.store#Order",
                purchaseOrder(
                    Object.assign(
                        {
                            header: {
                                externalId: "EXT-PO-K",
                                externalRevision,
                                placedDate: effectiveTime,
                                vendorPartyId: vendorId,
                                facilityId,
                                customerPartyId
                            },
                            notes: [],
                            parties: [],
                            items: [
                                {
                                    productId: "DEMO_1_1",
                                    itemTypeEnumId: "ItemProduct",
                                    externalItemSeqId,
                                    quantity: 1,
                                    unitAmount: 10
                                }
                            ]
                        },
                        extra
                    )
                )
            ).orderId
        store("1", "1")
        return {kept: items(store("2", "2", {removeMissingItems: false})).map(row => row.externalItemSeqId)}
    },
    then({kept}) {
        kept == ["1", "2"]
    }
})

feature("the prices a person stores are entered ones, judged as on the screens; an integration account's are the external order's", {
    when() {
        const customerPartyId = Array.from(ec.entity.find("mantle.party.PartyIdentification").condition("idValue", "BULK-CUST-1").list())[0].partyId
        const store = (externalId, externalRevision, unitAmount) => call("mantle.order.OrderBulkServices.store#Order", purchaseOrder({
            header: { externalId, externalRevision, placedDate: effectiveTime, vendorPartyId: vendorId, facilityId, customerPartyId }, notes: [], parties: [],
            items: [{ productId: "DEMO_1_1", itemTypeEnumId: "ItemProduct", externalItemSeqId: "1", quantity: 1, unitAmount }],
        })).orderId
        const line = (id) => items(id)[0].getMap()
        const person = store("EXT-PO-P", "1", 9)
        const entered = line(person)
        store("EXT-PO-P", "2", 8)
        const revised = line(person)
        call("create#moqui.service.message.SystemMessageRemote", { systemMessageRemoteId: "OBULK_PARTNER", description: "Order Bulk partner",
                receiveUserId: ec.user.userId })
        const partner = store("EXT-PO-I", "1", 9)
        store("EXT-PO-I", "2", 8)
        call("delete#moqui.service.message.SystemMessageRemote", { systemMessageRemoteId: "OBULK_PARTNER" })
        return { entered, revised, external: line(partner), userId: ec.user.userId }
    },
    then({ entered, revised, external, userId }) {
        entered.priceSource == "manual" && entered.priceOverrideUserId == userId
        revised.priceSource == "manual" && n(revised.unitAmount) == 8
        external.priceSource == "external" && n(external.unitAmount) == 8
    },
})

feature("change the status of order parts in bulk: place, approve and cancel", {
    when() {
        const { orderId: second } = (() => {
            const created = call("mantle.order.OrderServices.create#Order", { vendorPartyId: vendorId, customerPartyId: "JoeDist", facilityId })
            call("mantle.order.OrderServices.add#OrderProductQuantity", { orderId: created.orderId, orderPartSeqId: created.orderPartSeqId, productId: "DEMO_1_1", quantity: 1, unitAmount: 4, requireInventory: false })
            return created
        })()
        otherOrderId = second
        const noTransitions = errorOf("mantle.order.OrderBulkServices.change#OrderPartsStatus", { toStatusId: "OrderNoSuchStatus", inputFieldsMap: {} })
        call("mantle.order.OrderBulkServices.change#OrderPartsStatus", { toStatusId: "OrderPlaced", inputFieldsMap: { orderId: otherOrderId, orderType: "Sales" } })
        const placed = header(otherOrderId).statusId
        call("mantle.order.OrderBulkServices.change#OrderPartsStatus", { toStatusId: "OrderApproved", inputFieldsMap: { orderId: otherOrderId, orderType: "Sales" } })
        const approved = header(otherOrderId).statusId
        call("mantle.order.OrderBulkServices.change#OrderPartsStatus", { toStatusId: "OrderCancelled", inputFieldsMap: { orderId: otherOrderId, orderType: "Sales" } })
        const cancelled = header(otherOrderId).statusId
        return { noTransitions, placed, approved, cancelled }
    },
    then({ noTransitions, placed, approved, cancelled }) {
        noTransitions.includes("No status transitions found")
        placed == "OrderPlaced"
        approved == "OrderApproved"
        cancelled == "OrderCancelled"
    },
})

// The random order is of this spec's own product, in its own category, from its own stock: of every finished good it
// could take and ship any demo stock at the store's warehouse (another component's, such as a Warehouse spec's serialized
// asset, which a later spec then did not find).
const generatedCategoryId = "OBULK_GEN", generatedProductId = "OBULK_GEN_ITEM"
// v5.0.0-15.2.3: Mantle's test order generator makes nothing on a production instance; the control is the order it makes here.
feature("generate test orders: refused unless sure and on a production instance, then one random order of the category's products only", {
    when() {
        call("create#mantle.product.Product", { productId: generatedProductId, productTypeEnumId: "PtAsset", assetTypeEnumId: "AstTpInventory",
                assetClassEnumId: "AsClsInventoryFin", productName: "Bulk generated item", ownerPartyId: vendorId, amountUomId: "OTH_ea" })
        call("create#mantle.product.category.ProductCategory", { productCategoryId: generatedCategoryId, categoryName: "Bulk generated" })
        call("create#mantle.product.category.ProductCategoryMember", { productCategoryId: generatedCategoryId, productId: generatedProductId,
                fromDate: effectiveTime - 86400000 })
        call("mantle.product.AssetServices.receive#Asset", { productId: generatedProductId, facilityId, quantity: 10, ownerPartyId: vendorId })
        const issuances = () => ec.entity.find("mantle.product.issuance.AssetIssuance")
        const issued = () => issuances().count() - issuances().condition("productId", generatedProductId).count()
        const refused = errorOf("mantle.order.OrderTestServices.generate#TestOrders", { orderCount: 1 })
        const production = withConf("instance@purpose", "production", () => [
            errorOf("mantle.order.OrderTestServices.generate#TestOrders", { orderCount: 1, ifSureSetToTrue: true }),
            errorOf("mantle.order.OrderTestServices.generate#TestOrder", { productStoreId: "POPC_DEFAULT", vendorPartyId: vendorId,
                customerIdList: [vendorId], productIdList: [generatedProductId] })])
        const before = ec.entity.find("mantle.order.OrderHeader").count(), otherIssuedBefore = issued()
        call("mantle.order.OrderTestServices.generate#TestOrders", { orderCount: 1, vendorPartyId: vendorId, maxItems: 2, maxQuantity: 2, maxDaysPast: 1,
                productCategoryId: generatedCategoryId, ifSureSetToTrue: true })
        return { refused, production, before, after: ec.entity.find("mantle.order.OrderHeader").count(), otherIssuedBefore, otherIssuedAfter: issued() }
    },
    then({ refused, production, before, after, otherIssuedBefore, otherIssuedAfter }) {
        refused.includes("didn't say you were sure")
        production.every(text => text.includes("not made on a production instance"))
        after >= before
        // no other product's stock was issued
        otherIssuedAfter == otherIssuedBefore
    },
})
