// Orders sold and bought, billed in parts and sent back, for the specs of what a return credits (ReturnShares, ReturnsRandom) and
// of the locks an order's services take (OrderLocks): a spec-local organization, customer, supplier, warehouse and three products,
// sold and bought by the piece or by the box of 2, 3, 6, 7 or 12. Lines are numbered as the order numbers them, from "01".
const receivables = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const R = "mantle.order.ReturnServices.",
    S = "mantle.shipment.ShipmentServices.",
    O = "mantle.order.OrderServices.",
    I = "mantle.account.InvoiceServices.",
    W = "mantle.shipment.WarehouseTaskServices."
const INVOICE = "mantle.account.invoice.Invoice",
    ORDER_ITEM = "mantle.order.OrderItem",
    BILLING = "mantle.order.OrderItemBilling",
    ITEM = "mantle.order.return.ReturnItem",
    CREDIT = "mantle.order.return.ReturnItemBilling",
    SOURCE = "mantle.shipment.ShipmentItemSource",
    RECEIPT = "mantle.product.receipt.AssetReceipt"
const dec = value => toDecimal(value ?? 0)
const num = value => dec(value).toNumber()
const cents = value => ec.l10n.roundCurrency(dec(value), "USD")
const sum = (list, value) => list.reduce((total, row) => total.add(dec(value(row))), toDecimal(0))
const unique = list => [...new Set(list)].sort()

function fixtures(prefix) {
    const svc = (name, p) => receivables().call(name, p)
    const one = (entity, key) => receivables().lib.one(entity, key)
    const rows = (entity, key) => receivables().lib.rows(entity, key)
    const facility = prefix + "_WH",
        supplier = prefix + "_SUP",
        product = i => prefix + "_P" + i
    const state = {}
    let keys = 0
    const key = () => prefix + "-" + ++keys
    const signIn = (username = "john.doe") => {
        login(username)
        ec.artifactExecution.disableAuthz()
    }
    // run as one of the finance users (ar, ap)
    function as(kind, run) {
        signIn(state.users[kind])
        try {
            return run()
        } finally {
            signIn()
        }
    }
    const switches = settings =>
        svc("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: state.org, settings, changeReason: "Spec"})
    function setup({settles = "Y"} = {}) {
        signIn()
        Object.assign(state, receivables().fixtures(prefix))
        switches({returnSettlementRequired: settles, receiptInvoiceSelfBilledOnly: "Y"})
        for (const [group, permissions] of [["ar", ["PAYMENT_EDIT"]], ["ap", ["PAYABLE_IMPORT", "INVOICE_MATCH"]]])
            for (const userPermissionId of permissions)
                svc("create#moqui.security.UserGroupPermission", {userGroupId: state.users[group], userPermissionId, fromDate: 0})
        svc("create#mantle.facility.Facility", {facilityId: facility, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: state.org})
        svc("create#mantle.party.Party", {partyId: supplier, partyTypeEnumId: "PtyOrganization"})
        svc("create#mantle.party.Organization", {partyId: supplier, organizationName: prefix + " supplier"})
        svc("create#mantle.party.PartyRole", {partyId: supplier, roleTypeId: "Supplier"})
        for (const i of [1, 2, 3]) {
            svc("create#mantle.product.Product", {productId: product(i), productName: product(i), productTypeEnumId: "PtAsset",
                assetTypeEnumId: "AstTpInventory", amountUomId: "OTH_ea"})
            svc("mantle.product.AssetServices.receive#Asset", {productId: product(i), facilityId: facility, ownerPartyId: state.org, quantity: 100000})
        }
        for (const size of [2, 3, 6, 7, 12]) {
            svc("create#moqui.basic.Uom", {uomId: prefix + "_bx" + size, abbreviation: "bx" + size, uomTypeEnumId: "UT_OTHER_MEASURE"})
            svc("create#moqui.basic.UomConversion", {uomId: prefix + "_bx" + size, toUomId: "OTH_ea", conversionFactor: size})
        }
    }
    // An approved order of lines [size of the box or 0, quantity, price, [[type, quantity, amount] under it]], each of its own
    // product, and of charges and discounts of its own [type, quantity, amount]; seqs are the numbers of both
    function order(lines, own = [], {buy = false} = {}) {
        const {orderId, orderPartSeqId} = svc(O + "create#Order", {facilityId: facility, currencyUomId: "USD",
            ...(buy ? {customerPartyId: state.org, vendorPartyId: supplier} : {vendorPartyId: state.org, customerPartyId: state.customer})})
        const add = item => svc(O + "create#OrderItem", {orderId, orderPartSeqId, ...item}).orderItemSeqId
        const seqs = lines.map(([box, quantity, unitAmount, under = []], i) => {
            const seq = add({productId: product(i + 1), quantity, unitAmount, itemTypeEnumId: buy ? "ItemInventory" : "ItemProduct",
                quantityUomId: box ? prefix + "_bx" + box : null})
            for (const [itemTypeEnumId, count, amount] of under)
                add({parentItemSeqId: seq, itemTypeEnumId, quantity: count, unitAmount: amount})
            return seq
        })
        for (const [itemTypeEnumId, quantity, unitAmount] of own) seqs.push(add({itemTypeEnumId, itemDescription: itemTypeEnumId, quantity, unitAmount}))
        for (const verb of ["place", "approve"]) svc(O + verb + "#Order", {orderId})
        return {orderId, orderPartSeqId, seqs, buy, returns: []}
    }
    const partOf = ({orderId, orderPartSeqId}) => ({orderId, orderPartSeqId})
    // the order's standing billing links, its invoices, and what each came to
    const links = ({orderId}) => rows(BILLING, {orderId}).filter(row => !dec(row.quantity).isZero())
    const invoiceIds = o => unique(links(o).map(row => row.invoiceId))
    const totals = o => invoiceIds(o).map(invoiceId => num(one(INVOICE, {invoiceId}).invoiceTotal))
    // an invoice made as a draft is issued, a bill approved
    function issue(o) {
        for (const invoiceId of invoiceIds(o)) {
            if (!o.buy) {
                if (one(INVOICE, {invoiceId}).statusId === "InvoiceInProcess") svc("update#" + INVOICE, {invoiceId, statusId: "InvoiceFinalized"})
                continue
            }
            for (const statusId of ["InvoiceReceived", "InvoiceApproved"])
                if (["InvoiceIncoming", "InvoiceReceived"].includes(one(INVOICE + "AndOrganization", {invoiceId, direction: "payable"}).statusId))
                    ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js").set({invoiceId, direction: "payable", statusId})
        }
    }
    // a shipment of the pieces taken by line, with their stock issued, not packed; or of a purchase received and accepted
    function picked(o, taken) {
        const {shipmentId, shipmentPackageSeqId} = svc(S + "create#OrderPartShipment", {...partOf(o), createPackage: true})
        for (const source of rows(SOURCE, {shipmentId})) {
            const quantity = taken[source.orderItemSeqId]
            if (!quantity) {
                source.delete()
                continue
            }
            svc(S + "pack#ShipmentItemSource", {shipmentItemSourceId: source.shipmentItemSourceId, shipmentPackageSeqId, quantity})
            svc("update#" + SOURCE, {shipmentItemSourceId: source.shipmentItemSourceId, quantity, quantityNotHandled: 0})
        }
        return shipmentId
    }
    function received(o, taken) {
        const {shipmentId} = svc(S + "create#OrderPartShipment", {...partOf(o), destinationFacilityId: facility})
        for (const [seq, quantityAccepted] of Object.entries(taken))
            svc(S + "receive#ShipmentProduct", {shipmentId, productId: one(ORDER_ITEM, {orderId: o.orderId, orderItemSeqId: seq}).productId,
                quantityAccepted, quantityRejected: 0, facilityId: facility})
        svc(S + "deliver#Shipment", {shipmentId})
        return shipmentId
    }
    // what bills a shipment: a sale's packed and shipped, a purchase's receipts billed
    function bill(o, shipmentId) {
        if (o.buy) svc(I + "create#PurchaseShipmentInvoices", {shipmentId})
        else for (const verb of ["pack", "ship"]) svc(S + verb + "#Shipment", {shipmentId})
        issue(o)
        return shipmentId
    }
    const ship = (o, taken) => bill(o, o.buy ? received(o, taken) : picked(o, taken))
    function whole(o) {
        const {invoiceId} = svc(I + "create#EntireOrderPartInvoice", partOf(o))
        issue(o)
        return invoiceId
    }
    // ===== back =====
    const itemOf = (returnId, orderItemSeqId) =>
        rows(ITEM, {returnId}).find(row => row.orderItemSeqId === orderItemSeqId && !row.parentItemSeqId).returnItemSeqId
    // a customer's return with the quantities by line, not authorized yet
    function drafted(o, taken, fields = {}) {
        const {returnId} = svc(R + "create#ReturnFromOrder", partOf(o))
        for (const [orderItemSeqId, returnQuantity] of Object.entries(taken))
            svc(R + "add#OrderItemToReturn", {returnId, orderId: o.orderId, orderItemSeqId, returnQuantity,
                returnReasonEnumId: "RrsnDefective", returnResponseEnumId: "RrspCredit", ...fields})
        o.returns.push(returnId)
        return returnId
    }
    function arrive(returnId, taken) {
        svc(W + "receive#ReturnItems", {
            shipmentId: rows(SOURCE, {returnId})[0].shipmentId,
            itemList: Object.entries(taken).map(([seq, quantityAccepted]) => ({returnId, returnItemSeqId: itemOf(returnId, seq), quantityAccepted}))
        })
    }
    // a return to the supplier of pieces of the first receipts of each line, sent
    function sentBack(o, taken) {
        const {returnId} = svc(R + "create#ReturnFromOrder", partOf(o))
        const sent = []
        for (const [seq, quantity] of Object.entries(taken)) {
            let left = quantity
            for (const {assetReceiptId, quantityAccepted} of rows(RECEIPT, {orderId: o.orderId, orderItemSeqId: seq}).filter(row => !row.returnId)) {
                const returnQuantity = Math.min(left, num(quantityAccepted) - num(sum(rows(ITEM, {assetReceiptId}), row => row.returnQuantity)))
                if (returnQuantity <= 0) continue
                sent.push({returnItemSeqId: svc(R + "add#ReceiptToReturn", {returnId, assetReceiptId, returnQuantity,
                    returnResponseEnumId: "RrspCredit"}).returnItemSeqId, quantity: returnQuantity})
                left -= returnQuantity
            }
        }
        const {shipmentId} = svc(R + "authorize#SupplierReturn", {returnId, supplierRmaId: "RMA"}).result
        for (const item of sent) svc(W + "issue#SupplierReturnStock", {operationKey: key(), shipmentId, returnId, ...item})
        svc(W + "ship#SupplierReturn", {operationKey: key(), shipmentId})
        o.returns.push(returnId)
        return returnId
    }
    // the settlement of a return, all of it or [[return item, quantity]]: the call's parameters, or what its credits come to
    function request(returnId, taken = [], fields = {}) {
        const p = {returnId, lineList: taken.map(([returnItemSeqId, quantity]) => ({returnItemSeqId, quantity})), ...fields}
        const {previewVersion} = svc(R + "preview#ReturnSettlement", p)
        return {...p, previewVersion, operationKey: key()}
    }
    const settle = (o, returnId, taken, fields) =>
        as(o.buy ? "ap" : "ar", () => svc(R + "settle#Return", request(returnId, taken, fields)).creditInvoiceIds)
    const creditedAt = invoiceIds => num(sum(Array.from(invoiceIds), invoiceId => one(INVOICE, {invoiceId}).invoiceTotal))
    // the quantities by line come back, all at once, and are credited: what the credits come to
    function back(o, taken) {
        if (o.buy) return creditedAt(settle(o, sentBack(o, taken)))
        const returnId = drafted(o, taken)
        svc(R + "approve#Return", {returnId})
        arrive(returnId, taken)
        return creditedAt(settle(o, returnId))
    }
    // the credits of the order's returns that are not cancelled
    const credits = o => unique(o.returns.flatMap(returnId => rows(CREDIT, {returnId})).map(row => row.invoiceId))
        .map(invoiceId => one(INVOICE, {invoiceId})).filter(row => row.statusId !== "InvoiceCancelled")
    const refusal = run => {
        try {
            run()
            return ""
        } catch (error) {
            ec.message.clearAll()
            signIn()
            return String(error.message)
        }
    }
    return {
        state, svc, one, rows, facility, supplier, product, key, signIn, as, switches, setup, order, partOf, links, invoiceIds, totals, issue,
        picked, received, bill, ship, whole, itemOf, drafted, arrive, sentBack, request, settle, creditedAt, back, credits, refusal
    }
}
// The calls [service, parameters, user] started one after the other while another transaction has the rows of the key: each goes as far
// as it can without them, then the first of them gets them first. A user of null is the system. Answers each one's refusal.
// On Postgres each starts once the one before it waits for a lock, or is done, so a busy machine does not change who is first.
let queues = 0
function queued([entity, key], calls) {
    const queue = "queued-" + ++queues + "-" + Date.now()
    return parallel(calls.length + 1, (threadNum, args) => {
        const states = ec.cache.getCache("mantle.spec.queued")
        const postgres = ec.entity.getDatabaseConfName(args.entity) === "postgres"
        const read = text => ec.entity.runSqlStatement("transactional", text, 1).records[0][0]
        const say = state => states.put(args.queue + "-" + threadNum, String(state))
        // a call in a transaction of its own waits on another connection, so what is not seen ends too
        const waits = thread => {
            for (let i = 0; i < 300; i++, sleep(10)) {
                const pid = states.get(args.queue + "-" + thread)
                if (pid === "done" || (pid && !thread)) return
                if (pid && Number(read("SELECT count(*) FROM pg_locks WHERE NOT granted AND pid = " + Number(pid)))) return
            }
        }
        const [service, parameters, username] = threadNum ? args.calls[threadNum - 1] : []
        if (username === null) logout()
        else login(username || "john.doe")
        try {
            ec.transaction.runRequireNew(30, "Not done", () => {
                ec.artifactExecution.disableAuthz()
                if (service) {
                    if (postgres) waits(threadNum - 1)
                    else sleep(threadNum * 120)
                    if (postgres) say(read("SELECT pg_backend_pid()"))
                    return call(service, parameters)
                }
                ec.entity.find(args.entity).condition(args.key).forUpdate(true).list()
                say("holds")
                if (postgres) waits(args.calls.length)
                else sleep(400)
                return 1
            })
        } catch (e) { ec.message.clearErrors(); return String(e.message) } finally { if (threadNum) say("done") }
        return ""
    }, {calls, entity, key, queue}, {timeout: 30, transaction: false}).slice(1)
}
;({fixtures, queued, R, S, O, I, W, INVOICE, ORDER_ITEM, BILLING, ITEM, CREDIT, SOURCE, RECEIPT, dec, num, cents, sum, unique})
