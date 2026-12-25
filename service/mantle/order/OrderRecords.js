// The one read of a sales order for its page in every app (OrderRecordServices.xml get#OrderRecord; Customer Service's own service
// over the same record): the facts, every part with its delivery and lines, the totals by kind, holds, approval, payments with their
// gateway history, shipments with tracking, invoices, returns, cases, changes, child orders, confirmations, history, the alerts, and
// what the user may do now (can), each with the reason when not.
//
// - Access is the app's own, checked before anything is read: Sales' SalesAccess.js orderOf (never the order desk's reach, which is no
//   read of Sales), Commerce's StoreOperations.js storeOrder, Customer Service's CustomerService.js recordOf. A record a user may not
//   see is orderFound false, as a missing one.
// - What is shown is the audience's (salesAudience, commerceAudience, Customer Service's Orders.js orderAudience): amounts, invoice
//   amounts, payments, credit facts, contacts, links and the trail (who changed what and why, where a line's price came from, its list
//   and calculated prices and its earlier ones) as that app's own read allows them, and never a cost or a margin. An amount not
//   shown is "Withheld", never zero. Who may change the order also sees its payments, as they add and change them.
// - can: {shown, allowed, reason}. shown is whether the user holds what the action needs, so a page leaves the others out; reason is
//   the refusal its service would give now (SalesOrderEdits.js refusals), for a disabled button. The service decides again.
// - The order's rows are read once each (OrderFacts.js) and names in one query for all the lines, so an order of some hundred lines
//   takes no more queries than one of three.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const salesAccess = ec.resource.script("component://mr-mantle/service/mantle/sales/SalesAccess.js")
const orderFacts = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
const salesOrders = ec.resource.script("component://mr-mantle/service/mantle/order/SalesOrders.js")
const {refusals, remainingOf} = ec.resource.script("component://mr-mantle/service/mantle/order/SalesOrderEdits.js")
const statusLabels = ec.resource.script("component://mr-mantle/service/mantle/other/StatusLabels.js")
const releases = () => ec.resource.script("component://mr-mantle/service/mantle/account/OrderReleases.js")
const itemKinds = ec.resource.script("component://mr-mantle/service/mantle/order/OrderItemKinds.js")
const approvals = () => ec.resource.script("component://mr-mantle/service/mantle/order/SalesApprovals.js")
const quotes = () => ec.resource.script("component://mr-mantle/service/mantle/order/SalesQuotes.js")
const changes = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderChanges.js")
const holdRules = () => ec.resource.script("component://mr-mantle/service/mantle/order/PurchaseOrders.js")
const confirmations = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderConfirmations.js")
const storeOperations = () => ec.resource.script("component://mr-mantle/service/mantle/order/StoreOperations.js")
const gatewaySends = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
const personPrivacy = () => ec.resource.script("component://mr-mantle/service/mantle/party/PersonPrivacy.js")
const delays = () => ec.resource.script("component://mr-mantle/service/mantle/order/OrderDelays.js")
const {find, one, rows, denied, ms, access} = lib
const {blank, text, enumText, statusText, rowsIn, unique, dayText, quantityText} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const L = value => ec.l10n.localize(value)

const ORDER = "mantle.order.OrderHeader"
const RECEIVABLE = "mantle.account.invoice.InvoiceAndOrganization"
const openStatuses = ["OrderPlaced", "OrderProcessing", "OrderApproved", "OrderSent", "OrderHold"]
const deliveredStatuses = ["OrderApproved", "OrderSent", "OrderCompleted"]
const endedStatuses = ["OrderCancelled", "OrderRejected"]
const authorizedStatuses = ["PmntAuthorized", "PmntDelivered", "PmntConfirmed"]
const confirmPermissions = ["SUPPORT_CASE_EDIT", "ORDER_APPROVE", "SALES_ORDER_APPROVE"]
const priceFields = ["unitAmount", "calculatedUnitAmount", "priceOverrideReason"]
const linkCap = 50
const duplicateCap = 20
const usualPriority = 5

// ===== values =====
const byId = (list, field) => new Map(list.map(row => [row[field], row]))
const groupBy = (list, field) => {
    const groups = new Map()
    for (const row of list) groups.set(row[field], (groups.get(row[field]) || []).concat(row))
    return groups
}
// a moment as an order shows it, in the user's time zone: the day, with the time unless it is midnight
function dateText(value) {
    if (value == null || value === "") return ""
    const shown = ec.l10n.format(new Date(ms(value)), "d MMM yyyy HH:mm")
    return shown.endsWith(" 00:00") ? shown.slice(0, -6) : shown
}
// a quantity, "" for none
const someText = value => (value == null || toDecimal(value).isZero() ? "" : quantityText(value))
const moneyText = (value, currencyUomId) =>
    value == null ? "" : ec.l10n.formatCurrency(ec.l10n.roundCurrency(toDecimal(value), currencyUomId), currencyUomId)
const withheld = () => L("Withheld")
// What the user may do: shown to who holds what it needs, allowed when nothing refuses it now ({code, message} or null).
const can = (shown, refusal = null, extra) =>
    Object.assign({shown: !!shown, allowed: !!shown && !refusal, reason: shown && refusal ? refusal.message : ""}, extra)
const because = message => (message ? {message} : null)

// ===== the pieces the apps' reads share =====
// The state of an order's delivery: its shipments and, for a store's order, its downloads (StoreItemFulfillment); none is
// Completed or Not shipped, "" for an order that will not ship.
function fulfillmentText(order, shipments, digital = []) {
    const steps = digital.map(row => row.statusId)
    const downloads = !steps.length
        ? ""
        : steps.every(step => step === "SifCompleted")
          ? "Downloads ready"
          : steps.some(step => step === "SifHeld")
            ? "Downloads held"
            : steps.every(step => step === "SifRevoked")
              ? "Downloads revoked"
              : "Downloads pending"
    const found = [orderFacts.shipmentsText(shipments), downloads].filter(Boolean)
    if (found.length) return found.map(L).join(" · ")
    if (order.statusId === "OrderCompleted") return L("Completed")
    return openStatuses.includes(order.statusId) ? L("Not shipped") : ""
}
// The email addresses of these people that the user is not shown (PersonPrivacy.js), in lower case.
function privateAddresses(partyIds) {
    const privacy = personPrivacy().contactPrivacy(partyIds)
    const mechIds = partyIds.flatMap(partyId => Array.from(privacy.leftOutMechs(partyId)))
    return rowsIn("mantle.party.contact.ContactMech", "contactMechId", unique(mechIds)).map(row =>
        text(row.infoString).trim().toLowerCase()
    )
}
// The newest stored confirmation and the sends of any: each with its recipient, by name alone where the address is private, when,
// which one it was, and the result on its message.
function confirmationOf(orderId, timeText = dateText) {
    const versions = confirmations().versionsOf(orderId)
    const stored = confirmations().storedOf(orderId)
    const versionText = orderContentId => {
        const at = versions.findIndex(row => row.orderContentId === orderContentId)
        return at === 0 ? L("As placed") : at > 0 ? L("As changed") + " " + timeText(versions[at].contentDate) : orderContentId
    }
    const sent = rows("mantle.order.OrderEmailMessage", {orderId}).filter(row => row.orderContentId)
    const messages = byId(
        rowsIn("moqui.basic.email.EmailMessage", "emailMessageId", unique(sent.map(row => row.emailMessageId))),
        "emailMessageId"
    )
    const recipientIds = unique(sent.map(row => row.partyId))
    const names = lib.partyNames(recipientIds)
    const hidden = recipientIds.length ? privateAddresses(recipientIds) : []
    const sends = sent
        .map(row => {
            const message = messages.get(row.emailMessageId)
            const address = text(message?.toAddresses).trim()
            return {
                emailMessageId: row.emailMessageId,
                recipient: hidden.includes(address.toLowerCase()) ? names[row.partyId] || "" : address,
                recipientName: row.partyId ? names[row.partyId] || "" : "",
                sentText: timeText(message?.sentDate || message?.messageDate),
                sortDate: ms(message?.sentDate || message?.messageDate) || 0,
                statusText: message ? statusText(message.statusId) : "",
                versionText: versionText(row.orderContentId)
            }
        })
        .sort((a, b) => b.sortDate - a.sortDate)
    return {
        stored: !!stored,
        storedText: stored ? timeText(stored.contentDate) : "",
        description: stored?.description || "",
        sends
    }
}
// The addresses a confirmation may go to (OrderConfirmations.js allowedRecipients), with their parties' names.
function recipientOptions(customerIds) {
    const allowed = Array.from(confirmations().allowedRecipients(customerIds).entries())
    const names = lib.partyNames(unique(allowed.map(([, partyId]) => partyId)))
    return allowed.map(([address, partyId]) => ({value: address, label: address + " · " + (names[partyId] || partyId)}))
}
// The mail accounts the user may send from.
function senderOptions() {
    try {
        const {accountList} = lib.call("org.moqui.mail.EmailClientServices.get#EmailAccountAccess")
        return Array.from(accountList || [])
            .filter(account => account.canSend)
            .map(account => ({value: account.emailAccountId, label: account.accountName || account.emailAddress}))
    } catch (error) {
        ec.logger.warn("The order record's sender accounts: " + error.message)
        return []
    }
}
// The seller's receivable invoices that bill an order.
const receivablesOf = (invoiceIds, organizationPartyIds) =>
    rowsIn(RECEIVABLE, "invoiceId", invoiceIds).filter(
        row => row.direction === "receivable" && organizationPartyIds.includes(row.organizationPartyId)
    )

// ===== names =====
// Every name the record's lines and parts need, each kind in one query.
function namesOf(facts, audience) {
    const {items, parts, reservations} = facts
    const assets = byId(rowsIn("mantle.product.asset.Asset", "assetId", unique(reservations.map(row => row.assetId))), "assetId")
    const assetRows = Array.from(assets.values())
    const priceChanges =
        audience.trail && audience.amounts
            ? Array.from(
                  find("moqui.entity.EntityAuditLog", {
                      changedEntityName: "mantle.order.OrderItem",
                      changedFieldName: "unitAmount"
                  })
                      .condition("pkPrimaryValue", facts.orderId)
                      .orderBy("-changedDate")
                      .limit(500)
                      .list()
              ).filter(row => !blank(row.oldValueText))
            : []
    const userIds = audience.trail
        ? unique(
              items
                  .map(item => item.priceOverrideUserId)
                  .concat(
                      priceChanges.map(row => row.changedByUserId),
                      facts.holds.map(row => row.placedByUserId)
                  )
          )
        : []
    return {
        products: byId(rowsIn("mantle.product.Product", "productId", unique(items.map(item => item.productId))), "productId"),
        uoms: byId(rowsIn("moqui.basic.Uom", "uomId", unique(items.map(item => item.quantityUomId))), "uomId"),
        priceLists: byId(
            rowsIn("mantle.product.ProductPriceList", "productPriceListId", unique(items.map(item => item.productPriceListId))),
            "productPriceListId"
        ),
        assets,
        lots: byId(rowsIn("mantle.product.asset.Lot", "lotId", unique(assetRows.map(row => row.lotId))), "lotId"),
        facilities: byId(
            rowsIn(
                "mantle.facility.Facility",
                "facilityId",
                unique(assetRows.map(row => row.facilityId).concat(parts.map(part => part.facilityId)))
            ),
            "facilityId"
        ),
        priceChanges: groupBy(priceChanges, "pkSecondaryValue"),
        users: new Map(
            rowsIn("moqui.security.UserAccount", "userId", userIds).map(row => [row.userId, row.userFullName || row.username])
        )
    }
}
const facilityName = (names, facilityId) => (facilityId ? names.facilities.get(facilityId)?.facilityName || facilityId : "")

// ===== lines =====
// A line's price as its dialog explains it: the list and calculated prices, where the price came from, and its changes. All of it is
// the trail's: a reader without it has the line's unit price and amount.
function priceOf(item, names, currencyUomId) {
    const list = names.priceLists.get(item.productPriceListId)
    const source = quotes().sourceTexts[item.priceSource]
    return {
        listText: moneyText(item.unitListPrice, currencyUomId),
        calculatedText: moneyText(item.calculatedUnitAmount, currencyUomId),
        priceSource: item.priceSource || null,
        priceSourceText: source ? L(source) : "",
        priceListName: list?.listName || item.productPriceListId || "",
        priceReason: item.priceOverrideReason || "",
        priceByName: names.users.get(item.priceOverrideUserId) || "",
        priceDateText: dateText(item.priceOverrideDate),
        priceHistory: (names.priceChanges.get(item.orderItemSeqId) || []).map(row => ({
            dateText: dateText(row.changedDate),
            fromText: moneyText(row.oldValueText, currencyUomId),
            toText: moneyText(row.newValueText, currencyUomId),
            userName: names.users.get(row.changedByUserId) || "",
            reason: row.changeReason || ""
        }))
    }
}
const noPrice = () => ({
    listText: "",
    calculatedText: "",
    priceSource: null,
    priceSourceText: "",
    priceListName: "",
    priceReason: "",
    priceByName: "",
    priceDateText: "",
    priceHistory: []
})
function lineRow(facts, line, names, audience, children, rights) {
    const {item} = line
    const {currencyUomId} = facts.order
    const product = names.products.get(item.productId)
    const amount = value => (audience.amounts ? moneyText(value, currencyUomId) : withheld())
    const shipped = new Map()
    for (const row of line.sources)
        shipped.set(row.shipmentId, toDecimal(shipped.get(row.shipmentId) ?? 0).add(row.quantity ?? 0))
    const {part, partRefused} = rights
    // what is reserved, moved or returned is in stock units
    const stockText = value => someText(line.inLineUnit(value ?? 0))
    const partCan = refused => can(rights.editor, partRefused || refused)
    return Object.assign(audience.trail && audience.amounts ? priceOf(item, names, currencyUomId) : noPrice(), {
        orderItemSeqId: item.orderItemSeqId,
        orderPartSeqId: item.orderPartSeqId,
        kind: itemKinds.kindOf(item),
        itemTypeEnumId: item.itemTypeEnumId,
        itemTypeText: enumText(item.itemTypeEnumId),
        productId: item.productId || null,
        productName: product?.productName || product?.pseudoId || item.productId || "",
        description: item.itemDescription || product?.productName || enumText(item.itemTypeEnumId),
        isPromo: item.isPromo === "Y",
        quantity: item.quantity == null ? null : String(item.quantity),
        quantityText: quantityText(item.quantity),
        quantityUomId: item.quantityUomId || null,
        uomText: names.uoms.get(item.quantityUomId)?.abbreviation || "",
        cancelledText: someText(item.quantityCancelled),
        unitAmount: audience.amounts && item.unitAmount != null ? String(item.unitAmount) : null,
        unitText: amount(item.unitAmount ?? 0),
        totalText: amount(orderFacts.lineTotal(item, currencyUomId)),
        requiredByDate: item.requiredByDate || null,
        requiredText: dayText(item.requiredByDate),
        reservedText: stockText(line.reserved),
        reservations: (rights.reservations.get(item.orderItemSeqId) || []).map(row => {
            const asset = names.assets.get(row.assetId)
            const lot = names.lots.get(asset?.lotId)
            return {
                assetId: row.assetId,
                quantityText: stockText(row.quantity),
                notIssuedText: stockText(row.quantityNotIssued),
                notAvailableText: stockText(row.quantityNotAvailable),
                facilityName: facilityName(names, asset?.facilityId),
                locationSeqId: asset?.locationSeqId || "",
                lotNumber: lot?.lotNumber || asset?.lotId || "",
                expirationText: dayText(lot?.expirationDate || asset?.expirationDate),
                reservedText: dateText(row.reservedDate),
                promisedText: dayText(row.currentPromisedDate || row.promisedDatetime)
            }
        }),
        pickedText: stockText(line.picked),
        packedText: stockText(line.issued - line.shipped),
        shippedText: stockText(line.shipped),
        shortText: stockText(line.short),
        billedText: someText(line.billedFinal),
        draftBilledText: someText(line.billedInProcess),
        returnedText: stockText(line.returned),
        openText: item.productId ? someText(line.open) : "",
        shipments: Array.from(shipped, ([shipmentId, quantity]) => ({
            shipmentId,
            quantityText: stockText(quantity),
            statusText: statusText(line.shipments.get(shipmentId)?.statusId)
        })),
        // its discounts and charges; its tax is in the totals alone
        adjustments: (children.get(item.orderItemSeqId) || [])
            .filter(child => itemKinds.kindOf(child) !== "tax")
            .map(child => ({
                orderItemSeqId: child.orderItemSeqId,
                kind: itemKinds.kindOf(child),
                description: child.itemDescription || enumText(child.itemTypeEnumId),
                totalText: amount(orderFacts.lineTotal(child, currencyUomId))
            })),
        // no change is proposed of a line worked out from the others
        workedOut: !!refusals.workedOut(facts, part, item),
        can: {
            edit: partCan(refusals.line(facts, part, line)),
            // its description and required-by date alone
            details: partCan(refusals.lineDetails(facts, part, line)),
            delete: partCan(refusals.deleteLine(facts, part, line)),
            // to another part or address (move#SalesOrderLines)
            move: can(rights.editor, rights.moveRefused || refusals.moveLine(facts, part, line)),
            close: can(rights.editor && !rights.draft && !!item.productId, partRefused || refusals.closeLine(line))
        }
    })
}

// ===== parts =====
const sumOf = (list, field) => list.reduce((total, row) => total.add(row[field] ?? 0), toDecimal(0))
function totalsRow(items, currencyUomId, audience) {
    const totals = orderFacts.totalsOf(items, currencyUomId)
    const amount = value => (audience.amounts ? moneyText(value, currencyUomId) : withheld())
    return Object.fromEntries(Object.entries(totals).map(([kind, value]) => [kind + "Text", amount(value)]))
}
function phoneText(contactMechId) {
    const phone = contactMechId ? one("mantle.party.contact.TelecomNumber", {contactMechId}) : null
    return phone ? [phone.countryCode, phone.areaCode, phone.contactNumber].filter(Boolean).join(" ") : ""
}
const termText = settlementTermId =>
    settlementTermId ? one("mantle.account.invoice.SettlementTerm", {settlementTermId})?.description || settlementTermId : ""
// A part's place in line for short stock, "" for the usual one.
function priorityText(priority) {
    const place = Number(priority ?? usualPriority)
    if (place === usualPriority) return ""
    const words =
        place === 1 ? "First in line for short stock" : place < usualPriority ? "Ahead for short stock" : "Behind for short stock"
    return L(words) + " (" + L("priority") + " " + place + ")"
}
function partRow(facts, part, names, audience, children, order) {
    const {currencyUomId} = facts.order
    const {editor, so, salesRead} = order
    const items = facts.items.filter(item => item.orderPartSeqId === part.orderPartSeqId)
    const target = so ? Object.assign({}, so, {part}) : null
    const moveRefused = refusals.movePart(facts, part)
    const rights = Object.assign({part, moveRefused, partRefused: refusals.lines(facts, part)}, order)
    const partRefused = refusals.part(facts, part)
    const shipTo = orderFacts.shipToOf(part)
    const lines = items
        .filter(item => !item.parentItemSeqId && itemKinds.kindOf(item) !== "tax")
        .map(item => lineRow(facts, facts.lines.get(String(item.orderItemSeqId)), names, audience, children, rights))
    const productLines = items
        .filter(item => delays().shipsLine(item, names.products.get(item.productId)))
        .map(item => facts.lines.get(String(item.orderItemSeqId)))
    const toShip = productLines.some(line => line.open > 0)
    // a shipment that is not sent yet has its share of the part already
    const toPlan = productLines.some(line => line.open > 0 && line.quantity > line.inLineUnit(sumOf(line.sources, "quantity")))
    const unbilled = items.some(item => facts.lines.get(String(item.orderItemSeqId)).notBilled)
    const partApproved = deliveredStatuses.includes(part.statusId)
        ? null
        : because(
              L("The order is not approved yet") + "; " + salesOrders.orderText(facts.order.statusId, {orderId: facts.orderId})
          )
    const date = name => ({[name]: part[name] || null, [name.replace(/Date$/, "Text")]: dayText(part[name])})
    return Object.assign(
        {
            orderPartSeqId: part.orderPartSeqId,
            partName: part.partName || "",
            statusId: part.statusId,
            statusText: salesOrders.orderText(part.statusId),
            facilityId: part.facilityId || null,
            facilityName: facilityName(names, part.facilityId),
            shipTo,
            telecomContactMechId: part.telecomContactMechId || null,
            phoneText: phoneText(part.telecomContactMechId),
            carrierPartyId: part.carrierPartyId || null,
            carrierName:
                part.carrierPartyId && part.carrierPartyId !== "_NA_"
                    ? order.partyNames[part.carrierPartyId] || part.carrierPartyId
                    : "",
            shipmentMethodEnumId: part.shipmentMethodEnumId || null,
            methodText: enumText(part.shipmentMethodEnumId),
            shippingInstructions: part.shippingInstructions || "",
            isGift: part.isGift === "Y",
            giftMessage: part.giftMessage || "",
            maySplit: part.maySplit || null,
            signatureRequiredEnumId: part.signatureRequiredEnumId || null,
            signatureText: enumText(part.signatureRequiredEnumId),
            priority: Number(part.priority ?? usualPriority),
            priorityText: priorityText(part.priority),
            otherPartyOrderId: part.otherPartyOrderId || "",
            settlementTermId: part.settlementTermId || null,
            termText: termText(part.settlementTermId),
            totals: totalsRow(items, currencyUomId, audience),
            lines,
            can: {
                addLine: can(editor, rights.partRefused),
                quickItems: can(editor, rights.partRefused),
                // dates, instructions and gift
                edit: can(editor, partRefused),
                // address, method and carrier
                delivery: can(editor, refusals.delivery(facts, part)),
                // lines of it to another part or address, and those of another part to it
                moveLines: can(editor, moveRefused),
                terms: can(editor, rights.partRefused),
                addPayment: can(editor, partRefused || refusals.addPayment(facts)),
                checkAddress: can(!!target && salesOrders.addressCheckable(target)),
                confirmAddress: can(
                    !!target && salesOrders.addressEditable(target) && !!shipTo?.correction,
                    refusals.part(facts, part)
                ),
                changeFacility: can(
                    salesRead && so.canEdit && salesOrders.salesOwned(facts.order),
                    refusals.facility(facts, part)
                ),
                createShipment: can(
                    access.has("SHIPMENT_LOAD_EDIT"),
                    order.held
                        ? because(L("The order is on hold"))
                        : partApproved ||
                              (toPlan
                                  ? null
                                  : because(L(toShip ? "What is left to ship is on a shipment" : "Nothing is left to ship")))
                ),
                createInvoice: can(
                    access.has("RECEIVABLE_EDIT"),
                    partApproved || (unbilled ? null : because(L("Nothing is left to invoice")))
                ),
                return: can(
                    access.has("SUPPORT_CASE_EDIT") || access.has("RETURN_AUTHORIZE"),
                    partApproved ||
                        (items.some(item => facts.lines.get(String(item.orderItemSeqId)).shipped > 0)
                            ? null
                            : because(L("Nothing has shipped yet")))
                )
            }
        },
        date("shipAfterDate"),
        date("shipBeforeDate"),
        date("estimatedShipDate"),
        date("estimatedDeliveryDate")
    )
}

// ===== holds, approval =====
// Who releases a hold, for a reader who may not (PurchaseOrders.js releaseAllowed): of the type as they see it.
function releaserText(facts, holdTypeEnumId) {
    const approved = refusals.order(facts)?.code === "ORDER_APPROVED"
    const texts = {
        OhtManual: approved ? L("An order approver releases it") : L("An order approver or the order desk releases it"),
        OhtChange: L("The order desk or who applies changes in Sales releases it"),
        OhtCredit: L("A credit approver in Accounting releases it"),
        OhtPayment: L("A payment operator in Accounting releases it"),
        OhtPurchase: L("A buyer releases it")
    }
    return texts[holdTypeEnumId] || L("Whoever is responsible for the hold releases it")
}
function holdRows(facts, names, audience, so) {
    return orderFacts.openHolds(facts).map(row => {
        const seen = row.holdTypeEnumId !== "OhtCredit" || audience.credit
        const sales = salesOrders.salesHolds.includes(row.holdTypeEnumId)
        const release = can(!!so && sales && holdRules().releaseAllowed(row))
        return {
            orderHoldReasonId: row.orderHoldReasonId,
            orderPartSeqId: row.orderPartSeqId || null,
            holdTypeEnumId: seen ? row.holdTypeEnumId : null,
            typeText: seen ? enumText(row.holdTypeEnumId) : L("On hold"),
            comment: seen ? row.holdComment || "" : withheld(),
            placedText: dateText(row.placedDate),
            placedByName: names.users.get(row.placedByUserId) || "",
            releaserText: release.allowed ? "" : releaserText(facts, seen ? row.holdTypeEnumId : null),
            can: {release}
        }
    })
}
// The kinds of hold the user may place now (hold#SalesOrder).
function holdTypes(facts, so) {
    if (!so || !openStatuses.includes(facts.order.statusId)) return []
    return salesOrders.salesHolds
        .filter(
            type =>
                holdRules().holdAllowed(facts.orderId, null, type, one("moqui.basic.Enumeration", {enumId: type})?.enumCode) &&
                !holdRules().holdScopeRefusal(facts.orderId, null, type)
        )
        .map(type => ({value: type, label: enumText(type)}))
}

// ===== payments =====
// What one who may change the payment's money may do about an answer of its gateway that is not known or still to come: ask the
// gateway, or record what it did where asking does not tell (get#PaymentGatewayActions). None for who may not see the payment in
// Accounting.
function outcomeActions(paymentId, open) {
    if (!open || !access.has("PAYMENT_EDIT")) return []
    try {
        return Array.from(lib.probe("mantle.account.PaymentServices.get#PaymentGatewayActions", {paymentId}).actionList || [])
    } catch (_) {
        return []
    }
}
// The order's payments with the gateway's answers to each; a payment's reference numbers are finance's.
function paymentRows(facts, audience, editor) {
    if (!audience.payments) return []
    const {currencyUomId} = facts.order
    const ids = facts.payments.map(row => row.paymentId)
    const methods = orderFacts.methodTexts(facts.payments.map(row => row.paymentMethodId))
    const answers = groupBy(
        audience.finance || editor
            ? rowsIn("mantle.account.method.PaymentGatewayResponse", "paymentId", ids).sort(
                  (a, b) => (ms(b.transactionDate) ?? 0) - (ms(a.transactionDate) ?? 0)
              )
            : [],
        "paymentId"
    )
    const amount = (value, uomId) => (audience.amounts ? moneyText(value ?? 0, uomId || currencyUomId) : withheld())
    return facts.payments.map(payment => {
        const gatewayHistory = (answers.get(payment.paymentId) || []).map(row => ({
            dateText: dateText(row.transactionDate),
            operationText: enumText(row.paymentOperationEnumId),
            amountText: amount(row.amount, row.amountUomId || payment.amountUomId),
            resultText: L(
                row.resultSuccess === "Y"
                    ? "Approved"
                    : row.resultDeclined === "Y"
                      ? "Declined"
                      : row.resultError === "Y"
                        ? "Error"
                        : ["resultNsf", "resultBadExpire", "resultBadCardNumber"].some(name => row[name] === "Y")
                          ? "Refused"
                          : "No answer yet"
            ),
            message: row.reasonMessage || "",
            referenceNum: audience.finance ? row.referenceNum || "" : "",
            approvalCode: audience.finance ? row.approvalCode || "" : ""
        }))
        const operation = audience.finance || editor ? gatewaySends().openOperation(payment) : null
        // an authorized payment its gateway no longer captures is settled in Accounting; nothing of it waits for an answer
        const open = operation?.authorized ? null : operation
        const late = audience.finance || editor ? gatewaySends().approvedLater(payment) : []
        const actions = outcomeActions(payment.paymentId, open || late[0])
        const shown = editor && payment.isGroupPayment !== "Y"
        // promised again after its authorization expired or was released, refused without a decline, or changed since it was sent
        const waits = payment.statusId === "PmntPromised" && (audience.finance || editor)
        return {
            paymentId: payment.paymentId,
            authorizationResult: waits ? orderFacts.authorizationResult(payment, answers.get(payment.paymentId) || []) : "",
            orderPartSeqId: payment.orderPartSeqId || null,
            statusId: payment.statusId,
            statusText: statusText(payment.statusId),
            amount: audience.amounts && payment.amount != null ? String(payment.amount) : null,
            amountText: amount(payment.amount, payment.amountUomId),
            dateText: dateText(payment.effectiveDate),
            paymentInstrumentEnumId: payment.paymentInstrumentEnumId || null,
            instrumentText: enumText(payment.paymentInstrumentEnumId) || L("Payment"),
            paymentMethodId: payment.paymentMethodId || null,
            methodText: methods.get(payment.paymentMethodId) || "",
            shared: payment.isGroupPayment === "Y",
            lastUpdated: payment.lastUpdatedStamp == null ? null : ms(payment.lastUpdatedStamp),
            outcomeUnknown: !!open && !open.held,
            gatewayHeld: !!open?.held && gatewaySends().held(payment),
            approvalStands: (audience.finance || editor) && !!gatewaySends().standing(payment),
            voidedThere: (audience.finance || editor) && !!gatewaySends().voidedThere(payment),
            takenThereText: audience.finance || editor ? takenText(payment, amount) : "",
            approvedLaterText: late
                .map(row => [amount(row.amount, row.amountUomId), audience.finance ? row.referenceNum : ""].filter(Boolean).join(" · "))
                .join("; "),
            gatewayText: open
                ? L("No answer yet") + ": " + enumText(open.paymentOperationEnumId) + " · " + dateText(open.sentDate)
                : gatewayHistory.length
                  ? [gatewayHistory[0].resultText, gatewayHistory[0].message].filter(Boolean).join(": ")
                  : "",
            gatewayHistory,
            can: {
                change: can(shown, shown ? refusals.changePayment(facts, payment) : null),
                authorize: can(
                    shown && !authorizedStatuses.includes(payment.statusId),
                    shown && !authorizedStatuses.includes(payment.statusId) ? refusals.authorizePayment(facts, payment) : null
                ),
                lookup: can(actions.includes("lookup")),
                recordOutcome: can(actions.includes("record"))
            }
        }
    })
}

// How much the order's payments have taken, "" while none has and for a reader who does not see them.
function paidText(facts, audience) {
    const {captured} = orderFacts.paymentTotals(facts.payments)
    return audience.payments && audience.amounts && captured.compare(0) > 0 ? moneyText(captured, facts.order.currencyUomId) : ""
}

// What becomes of the order's card authorizations when it is cancelled, or what is left of it, in words, "" for none (OrderReleases.js).
// Each with the amount and without, for a reader who sees none.
const releaseTexts = {
    cancel: ["The card's authorization of ${amountText} is released.", "The card's authorization is released."],
    remainder: [
        "The card's authorization of ${amountText} is released once what was shipped is billed and paid another way.",
        "The card's authorization is released once what was shipped is billed and paid another way."
    ],
    stays: [
        "The card's authorization of ${amountText} stays: its gateway has no release here, so Accounting releases it there.",
        "The card's authorization stays: its gateway has no release here, so Accounting releases it there."
    ]
}
function releaseTextOf(facts, audience, kind) {
    if (!audience.payments) return ""
    return releases()
        .wouldRelease(facts.payments)
        .map(({amount, amountUomId, releases: does}) => {
            const [withAmount, plain] = releaseTexts[does ? kind : "stays"]
            return audience.amounts ? ec.resource.expand(withAmount, "", {amountText: moneyText(amount, amountUomId)}) : L(plain)
        })
        .join(" ")
}
// The releases a cancel made, in the order's history: whose cancel is in the reason
function releaseHistory(payments) {
    const ids = payments.map(row => row.paymentId)
    if (!ids.length) return []
    return Array.from(
        find("moqui.entity.EntityAuditLog", {changedEntityName: "mantle.account.payment.Payment", changedFieldName: "statusId"})
            .condition("pkPrimaryValue", "in", ids)
            .condition("oldValueText", "equals", "PmntAuthorized")
            .condition("newValueText", "equals", "PmntPromised")
            .condition("changeReason", "is-not-null", null)
            .list(),
        row => ({
            changedMs: ms(row.changedDate),
            changedText: lib.dateText(row.changedDate),
            fieldName: "paymentRelease",
            fieldText: L("Payment") + " " + row.pkPrimaryValue,
            lineText: "",
            oldText: statusText(row.oldValueText),
            newText: L("Released##Payment"),
            reason: row.changeReason,
            userName: ""
        })
    )
}
// A change of the order as its other facts read: a quantity without the zeros it is stored with, a price with its currency's digits.
function historyTexts({changedMs, fieldName, oldText, newText}, currencyUomId) {
    const shown = value =>
        value === ""
            ? ""
            : fieldName === "quantity"
              ? quantityText(value)
              : ["unitAmount", "calculatedUnitAmount"].includes(fieldName)
                ? moneyText(value, currencyUomId)
                : value
    return {changedText: dateText(changedMs), oldText: shown(oldText), newText: shown(newText)}
}

// ===== alerts =====
const settlement = () => ec.resource.script("component://mr-mantle/service/mantle/account/OrderSettlement.js")
// What a gateway took by the payment that is not recorded here (GatewaySends.js takenOther), or ""
function takenText(payment, amountText) {
    const row = gatewaySends().takenThere(payment)
    if (!row) return ""
    if (row.takenThereAmount == null)
        return L("The gateway took money and did not say how much; it is not recorded here, and Accounting settles it")
    return [
        L("The gateway took another amount than it was asked for; it is not recorded here, and Accounting settles it"),
        amountText(row.takenThereAmount, payment.amountUomId)
    ]
        .filter(Boolean)
        .join(": ")
}
// What is authorized for a completed order that nothing of it needs (OrderSettlement.js leftOver)
function leftOn({orderId, payments}) {
    const {left} = settlement().leftOver(orderId)
    return payments.filter(row => left.includes(row.paymentId)).reduce((total, row) => total.add(row.amount ?? 0), toDecimal(0))
}
// What the page says above everything: {key, level (warning or info), text, action (a can key) and the record it is about}.
function alertsOf(facts, record, audience, invoices) {
    const {order} = facts
    const {currencyUomId} = order
    const found = []
    const add = (key, level, text, extra) => found.push(Object.assign({key, level, text, action: null}, extra))
    // nothing holds an order that ended, or goes to its address
    const ended = endedStatuses.includes(order.statusId)
    for (const hold of ended ? [] : record.holds)
        add("hold", "warning", [L("On hold") + ": " + hold.typeText, hold.comment].filter(Boolean).join(" · "), {
            action: hold.can.release.allowed ? "release" : null,
            orderHoldReasonId: hold.orderHoldReasonId
        })
    if (record.approval.waiting)
        add("approval", "info", L("Waiting for approval"), {action: record.can.approve.allowed ? "approve" : null})
    // one alert an address, for all the parts that go there: its correction is confirmed for them together
    const addAddress = (parts, text, action = null) => {
        const orderPartSeqIds = parts.map(part => part.orderPartSeqId)
        const first = action ? parts.find(part => part.can[action].allowed) : null
        add("address", "warning", delays().partsSaid(record, orderPartSeqIds) + text, {
            orderPartSeqId: (first || parts[0]).orderPartSeqId,
            orderPartSeqIds,
            action: first ? action : null
        })
    }
    const addressed = new Map()
    for (const part of ended ? [] : record.parts) {
        const {shipTo} = part
        if (shipTo) {
            const key = shipTo.contactMechId + ":" + (shipTo.correction?.contactMechId || "")
            addressed.set(key, (addressed.get(key) || []).concat(part))
        } else if (order.placedDate && order.statusId !== "OrderCompleted" && part.lines.some(line => line.productId))
            addAddress([part], L("No ship-to address"), "delivery")
    }
    for (const parts of addressed.values()) {
        const {correction, validateMessage} = parts[0].shipTo
        if (correction) addAddress(parts, L("The carrier corrected the address to") + " " + correction.text, "confirmAddress")
        else if (validateMessage) addAddress(parts, L("Address") + ": " + validateMessage)
    }
    if (!audience.payments) return found
    const amount = value => (audience.amounts ? moneyText(value, currencyUomId) : "")
    // one released for a cancelled part, or not sent for it yet, pays for nothing
    const cancelledSeqIds = facts.parts.filter(part => endedStatuses.includes(part.statusId)).map(part => part.orderPartSeqId)
    const {captured, authorized, live} = orderFacts.paymentTotals(
        facts.payments.filter(row => !(row.statusId === "PmntPromised" && cancelledSeqIds.includes(row.orderPartSeqId)))
    )
    const secured = captured.add(authorized)
    for (const payment of record.payments.filter(row => row.outcomeUnknown || row.gatewayHeld))
        add(
            payment.outcomeUnknown ? "paymentUnknown" : "paymentHeld",
            "warning",
            [
                payment.outcomeUnknown
                    ? L("A payment was sent to its gateway and the answer is not known; nothing more is sent until it is")
                    : L("A payment is held for review by its gateway; nothing more is sent until the gateway decides"),
                payment.amountText
            ]
                .filter(Boolean)
                .join(": "),
            {
                action: ["lookup", "recordOutcome"].find(name => payment.can[name].allowed) || null,
                paymentId: payment.paymentId
            }
        )
    for (const payment of record.payments.filter(row => row.approvedLaterText))
        add(
            "paymentApprovedLater",
            "warning",
            L("A gateway approved a payment that was recorded as not done, after it was sent again or ended; release it at the gateway") +
                ": " +
                payment.approvedLaterText,
            {action: payment.can.lookup.allowed ? "lookup" : null, paymentId: payment.paymentId}
        )
    for (const payment of record.payments.filter(row => row.voidedThere))
        add(
            "paymentVoidedThere",
            "warning",
            [L("The gateway voided a payment that is recorded as taken; Accounting corrects it"), payment.amountText]
                .filter(Boolean)
                .join(": ")
        )
    for (const payment of record.payments.filter(row => row.takenThereText))
        add("paymentTakenThere", "warning", payment.takenThereText)
    const completed = order.statusId === "OrderCompleted"
    if (completed) {
        const left = facts.payments.some(row => row.paymentRefNum && !["PmntDelivered", "PmntConfirmed"].includes(row.statusId))
            ? leftOn(facts)
            : toDecimal(0)
        if (left.compare(0) > 0)
            add(
                "paymentLeft",
                "warning",
                [
                    L(
                        "A card is still authorized that the completed order does not need; it is released once what was shipped is billed and paid another way, or Accounting releases it"
                    ),
                    amount(left)
                ]
                    .filter(Boolean)
                    .join(": ")
            )
    }
    if (ended) {
        // with what a gateway still holds of one whose capture was declined
        const standing = record.payments.filter(row => row.approvalStands).map(row => row.paymentId)
        const left = facts.payments
            .filter(row => standing.includes(row.paymentId))
            .reduce((total, row) => total.add(row.amount ?? 0), secured)
        if (left.compare(0) > 0)
            add(
                "paymentLeft",
                "warning",
                [L("The order ended with a payment authorized or taken; Accounting voids or refunds it"), amount(left)]
                    .filter(Boolean)
                    .join(": ")
            )
        return found
    }
    // authorized for a part that is cancelled: no invoice charges it (OrderSettlement.js)
    const cancelledParts = facts.parts.filter(part => part.statusId === "OrderCancelled").map(part => part.orderPartSeqId)
    const unused = facts.payments
        .filter(row => !completed && row.statusId === "PmntAuthorized" && cancelledParts.includes(row.orderPartSeqId))
        .reduce((total, row) => total.add(row.amount ?? 0), toDecimal(0))
    if (unused.compare(0) > 0)
        add(
            "paymentOfCancelledPart",
            "warning",
            [
                L("A payment is authorized for a cancelled part and is not charged; it is released, or Accounting releases it"),
                amount(unused)
            ]
                .filter(Boolean)
                .join(": ")
        )
    const ofLivePart = row => !cancelledSeqIds.includes(row.orderPartSeqId)
    // one released as the completed order was paid another way is not authorized again
    const again = record.payments.some(row => ["approved", "changed"].includes(row.authorizationResult))
    const done = completed && again && settlement().paidUp(order.orderId)
    for (const payment of record.payments.filter(row => !row.outcomeUnknown && !row.gatewayHeld && ofLivePart(row))) {
        const extra = {action: payment.can.authorize.allowed ? "authorize" : null, paymentId: payment.paymentId}
        if (payment.statusId === "PmntDeclined" || payment.authorizationResult === "refused")
            // the same card is seldom accepted the second time: another payment first, for as long as the order takes one
            add(
                "paymentDeclined",
                "warning",
                [
                    L("Payment declined") + ": " + (payment.methodText || payment.instrumentText),
                    payment.amountText,
                    ...payment.gatewayHistory.slice(0, 1).map(row => row.message),
                    payment.approvalStands ? L("The gateway may still hold its amount; Accounting releases it") : ""
                ]
                    .filter(Boolean)
                    .join(" · "),
                record.can.addPayment.allowed ? {...extra, action: "addPayment"} : extra
            )
        else if (done) continue
        else if (payment.authorizationResult === "approved")
            add("paymentLapsed", "warning", L("A payment's authorization expired or was released; authorize it again"), extra)
        else if (payment.authorizationResult === "changed")
            add("paymentChanged", "warning", L("A payment changed since it was sent to its gateway; authorize it again"), extra)
    }
    const total = toDecimal(order.grandTotal ?? 0)
    // the payments promised, authorized and taken against the total; then what of them is not authorized yet
    const compared = live.compare(0) > 0 && live.compare(total) !== 0 ? live : secured.compare(0) > 0 ? secured : null
    if (compared && compared.compare(total) !== 0 && openStatuses.includes(order.statusId)) {
        const under = compared.compare(total) < 0
        const difference = under ? total.subtract(compared) : compared.subtract(total)
        const differenceText = amount(difference)
        // none that waits is authorized while the payments come to more than the total
        const waiting = under ? null : record.payments.find(row => row.statusId === "PmntPromised")
        const text = under
            ? compared === secured
                ? L("Payment short, less is authorized than the order's total")
                : L("Payment short, the payments come to less than the order's total")
            : waiting
              ? L("The payments come to more than the order's total; lower one not authorized yet")
              : L("The payments come to more than the order's total")
        add("paymentDifference", under || waiting ? "warning" : "info", [text, differenceText].filter(Boolean).join(": "), {
            ...(waiting ? {paymentId: waiting.paymentId} : {}),
            action: !under
                ? waiting?.can.change.allowed
                    ? "changePayment"
                    : null
                : record.can.addPayment.allowed
                  ? "addPayment"
                  : record.payments.some(payment => payment.can.authorize.allowed)
                    ? "authorize"
                    : null,
            under,
            differenceText
        })
    }
    // money taken that no invoice has, while one is unpaid or once nothing more is billed
    const taken = facts.payments.filter(
        row => ["PmntDelivered", "PmntConfirmed"].includes(row.statusId) && !row.refundForPaymentId
    )
    // of another currency than the order: what it pays is for a person to say, and no card is charged for an invoice meanwhile
    const foreign = new Set(taken.filter(row => row.amountUomId !== currencyUomId).map(row => row.paymentId))
    const foreignLeft = taken.filter(row => foreign.has(row.paymentId) && toDecimal(row.unappliedTotal ?? 0).compare(0) > 0)
    if (foreignLeft.length)
        add(
            "paymentOtherCurrency",
            "warning",
            [
                L(
                    "Money taken is in another currency than the order, so it pays no invoice yet and no other payment is charged for its part; Accounting settles or refunds it"
                ),
                audience.amounts ? foreignLeft.map(row => moneyText(row.unappliedTotal, row.amountUomId)).join(", ") : ""
            ]
                .filter(Boolean)
                .join(": ")
        )
    const unposted = ec.resource
        .script("component://mr-mantle/service/mantle/account/OrderSettlement.js")
        .unposted(taken.map(row => row.paymentId))
    const {unapplied: waiting} = orderFacts.openMoney(
        invoices,
        taken.filter(row => unposted.has(row.paymentId) && !foreign.has(row.paymentId))
    )
    if (waiting.compare(0) > 0)
        add(
            "paymentUnposted",
            "warning",
            [
                L(
                    "The posting of money taken is in the error journal, so it pays no invoice yet, and what it covers is charged to no other payment; Accounting posts it"
                ),
                amount(waiting)
            ]
                .filter(Boolean)
                .join(": ")
        )
    const {unpaid, unapplied} = orderFacts.openMoney(
        invoices,
        taken.filter(row => !unposted.has(row.paymentId) && !foreign.has(row.paymentId))
    )
    if (unapplied.compare(0) > 0 && (unpaid.compare(0) > 0 || order.statusId === "OrderCompleted"))
        add(
            "paymentUnapplied",
            unpaid.compare(0) > 0 ? "warning" : "info",
            [
                unpaid.compare(0) > 0
                    ? L("Money taken is applied to no invoice while one is unpaid; Accounting applies it")
                    : L("Money taken is left over; Accounting applies or refunds it"),
                amount(unapplied)
            ]
                .filter(Boolean)
                .join(": ")
        )
    return found
}

// ===== other orders, the customer's email =====
// The orders that may be this one entered twice: of the same seller and outside customer with the same customer reference, the newest
// first and at most duplicateCap of them, as a customer may write the same reference on every order.
function duplicatesOf(facts, audience) {
    const parts = facts.parts.filter(
        part => part.otherPartyOrderId && part.customerPartyId && !salesAccess.isInternal(part.customerPartyId)
    )
    if (!parts.length) return []
    const found = find("mantle.order.OrderHeaderAndPart", {})
        .condition("orderId", "!=", facts.orderId)
        .condition("vendorPartyId", "in", unique(parts.map(part => part.vendorPartyId)))
        .condition("otherPartyOrderId", "in", unique(parts.map(part => part.otherPartyOrderId)))
        .condition("customerPartyId", "in", unique(parts.map(part => part.customerPartyId)))
        .orderBy("-entryDate")
        .limit(duplicateCap)
        .list()
    const same = row =>
        parts.some(part => ["otherPartyOrderId", "customerPartyId", "vendorPartyId"].every(name => part[name] === row[name]))
    const orders = byId(Array.from(found).filter(same), "orderId")
    return Array.from(orders.values()).filter(row => audience.sees(row.orderId))
}
// Whether an order may still turn out to be a double: open, and not approved yet.
const undecided = facts =>
    openStatuses.includes(facts.order.statusId) && !orderFacts.approvedStatuses.includes(orderFacts.standingStatus(facts))
// The email the order's confirmation goes to, as the user is shown it, and whose it is: {address, partyId}.
function emailOf(facts) {
    const part = facts.parts[0]
    if (!part) return {address: "", partyId: null}
    // a store's order writes to its customer's address for orders, any other one to its contact
    const store = !!facts.order.productStoreId
    const partyId = store ? part.customerPartyId : salesOrders.recipientOf(facts.orderId, part)
    if (!partyId) return {address: "", partyId: null}
    const {emailAddress} = lib.call(
        "mantle.party.ContactServices.get#PrimaryEmailAddress",
        Object.assign({partyId, shownOnly: true}, store ? {purposeIds: ["EmailOrder", "EmailPrimary"]} : {anyPurpose: true})
    )
    return {address: String(emailAddress || "").trim(), partyId}
}

// ===== the record =====
// The order's record for an audience whose own access check passed; with an orderItemSeqId that line's alone (lineRecord), and without
// the approval's warnings (check#OrderPreApprove) where the reader does not show them (approvalWarnings false).
function record(orderId, audienceOf, {orderItemSeqId = null, approvalWarnings = true} = {}) {
    const facts = orderFacts.factsOf(orderId)
    const {order, parts} = facts
    const salesScope = salesAccess.scope()
    // the order as its editor, or a Sales reader, has it: null for who has neither
    const so = salesAccess.editableOrderOf(salesScope, orderId)
    const editor = !!so?.canEdit
    const audience = Object.assign({}, audienceOf(facts))
    audience.payments = audience.payments || editor
    const {currencyUomId} = order
    const names = namesOf(facts, audience)
    const vendorIds = unique(parts.map(part => part.vendorPartyId))
    const customerIds = unique(parts.map(part => part.customerPartyId))
    const store = order.productStoreId ? one("mantle.product.store.ProductStore", {productStoreId: order.productStoreId}) : null
    const roleParty = roleTypeId => rows("mantle.order.OrderPartParty", {orderId, roleTypeId})[0]?.partyId || null
    const people = audience.sales
        ? {
              contact: roleParty(salesAccess.quoteRoles.contact),
              owner: roleParty(salesAccess.quoteRoles.owner),
              team: roleParty(salesAccess.quoteRoles.team)
          }
        : {}
    const partyNames = lib.partyNames(
        unique(
            vendorIds.concat(
                customerIds,
                Object.values(people),
                parts.map(part => part.carrierPartyId).filter(id => id !== "_NA_")
            )
        )
    )
    const amount = value => (audience.amounts ? moneyText(value, currencyUomId) : withheld())
    const draft = !!so && salesOrders.isDirectDraft(so)
    const heldRows = holdRows(facts, names, audience, so)
    const held = order.statusId === "OrderHold" || heldRows.length > 0
    const children = groupBy(
        facts.items.filter(item => item.parentItemSeqId),
        "parentItemSeqId"
    )
    const reservations = groupBy(facts.reservations, "orderItemSeqId")
    const context = {editor, so, draft, held, reservations, partyNames, salesRead: !!audience.sales}
    const allRows = parts.map(part => partRow(facts, part, names, audience, children, context))
    // a part whose lines all moved to another is no part of the order any more
    const liveRows = allRows.filter(row => row.statusId !== "OrderCancelled" || row.lines.length)
    const partRows = liveRows.length ? liveRows : allRows
    const proposals = changes().proposals(orderId)
    const proposeChange = can(proposals.kinds.length > 0, because(proposals.reason), {kinds: proposals.kinds})
    const shown = {
        orderFound: true,
        amountsShown: !!audience.amounts,
        paymentsShown: !!audience.payments,
        invoiceAmountsShown: !!audience.invoiceAmounts
    }
    if (orderItemSeqId) return Object.assign(shown, lineRecord(facts, partRows, proposeChange, held, orderItemSeqId))
    const invoices = receivablesOf(facts.invoiceIds, vendorIds)
    const digital = store ? rows("mantle.product.store.StoreItemFulfillment", {orderId}) : []
    const payment = orderFacts.paymentState(order, orderFacts.openHolds(facts), {invoices, payments: facts.payments})
    // what the live payments leave open of the total, of an order that still takes one
    const left = audience.payments && audience.amounts && !endedStatuses.includes(order.statusId) ? remainingOf(facts) : null
    const unpaid = left && left.compare(0) > 0 ? left : null
    const tracking = orderFacts.trackingOf(facts.shipments.map(row => row.shipmentId))
    const shippedOf = shipmentId =>
        facts.sources
            .filter(row => row.shipmentId === shipmentId && row.statusId !== "SisCancelled")
            .reduce((total, row) => total.add(row.quantity ?? 0), toDecimal(0))
    const urlOf = audience.urlOf || (() => null)
    const waiting = ["OrderPlaced", "OrderHold"].includes(order.statusId)
    const approval = waiting && audience.sales ? approvals().orderApprovalOf(salesScope, order, so.part) : null
    // the rules without their figures for who does not see the order's amounts
    const requirements = Array.from(approval?.requirements || []).map(row =>
        audience.amounts ? row : Object.assign({}, row, {ruleText: row.plainRuleText, inputs: [], inputsText: ""})
    )
    const gated = waiting && salesOrders.gatedParts(parts).length > 0
    const returnIds = unique(facts.returnItems.map(row => row.returnId))
    const returns = audience.returns(rowsIn("mantle.order.return.ReturnHeader", "returnId", returnIds)).map(row => ({
        returnId: row.returnId,
        statusId: row.statusId,
        statusText: statusText(row.statusId),
        dateText: dateText(row.entryDate),
        quantityText: quantityText(
            facts.returnItems
                .filter(item => item.returnId === row.returnId)
                .reduce((total, item) => total.add(item.returnQuantity ?? 0), toDecimal(0))
        ),
        url: urlOf("return", row.returnId)
    }))
    const orderLink = row => ({
        orderId: row.orderId,
        orderName: row.orderName || "",
        statusText: salesOrders.orderText(row.statusId, {orderId: row.orderId}),
        entryText: dateText(row.entryDate),
        url: urlOf("order", row.orderId)
    })
    const childOrders = Array.from(find(ORDER, {parentOrderId: orderId}).orderBy("-entryDate").limit(linkCap).list())
        .filter(row => audience.sees(row.orderId))
        .map(orderLink)
    const parent = order.parentOrderId && audience.sees(order.parentOrderId) ? one(ORDER, {orderId: order.parentOrderId}) : null
    const changeRows = audience.changes(orderId)
    const caseRows = audience.cases(orderId)
    const duplicates = duplicatesOf(facts, audience)
    const email = audience.customerContact ? emailOf(facts) : {address: "", partyId: null}
    const mayConfirm = confirmPermissions.some(permission => access.has(permission))
    const recipients = mayConfirm && order.placedDate ? recipientOptions(customerIds) : []
    const productLines = partRows.flatMap(part => part.lines).filter(line => line.kind === "product")
    const types = holdTypes(facts, so)
    // a draft is not placed with a product that is not sold now: said at the line and where it would be placed
    const unsold = draft ? salesOrders.unsoldLines(orderId) : []
    for (const line of partRows.flatMap(part => part.lines))
        line.unsoldText = L(unsold.find(row => row.orderItemSeqId === line.orderItemSeqId)?.reason || "")
    const orderRefused = refusals.order(facts)
    const openLines = Array.from(facts.lines.values()).some(line => line.productId && line.open > 0)
    const out = Object.assign(shown, {
        order: {
            orderId,
            orderName: order.orderName || "",
            displayId: order.displayId || "",
            externalId: audience.sales ? "" : order.externalId || "",
            orderRevision: salesOrders.revisionOf(order),
            statusId: order.statusId,
            statusText: salesOrders.orderText(order.statusId, {orderId}),
            held,
            draft,
            placed: !!order.placedDate,
            kindText: salesOrders.kindText(order),
            fromQuote: order.orderPurposeEnumId === salesAccess.quotePurpose,
            currencyUomId,
            organizationPartyId: vendorIds[0] || null,
            organizationName: vendorIds.map(id => partyNames[id] || id).join(", "),
            customerPartyId: audience.customerPartyId || null,
            customerName: customerIds.map(id => partyNames[id] || L("Customer")).join(", "),
            customerUrl: audience.customerPartyId ? urlOf("customer", audience.customerPartyId) : null,
            contactName: partyNames[people.contact] || "",
            emailAddress: email.address,
            // whose the email is, when it is not the customer's own
            emailName:
                email.address && !customerIds.includes(email.partyId) ? lib.partyNames([email.partyId])[email.partyId] || "" : "",
            firstOrder: parts.some(part => part.isNewCustomer === "Y"),
            ownerName: partyNames[people.owner] || "",
            teamName: partyNames[people.team] || "",
            productStoreId: order.productStoreId || null,
            storeName: store?.storeName || "",
            salesChannelText: enumText(order.salesChannelEnumId),
            customerReference: unique(parts.map(part => part.otherPartyOrderId)).join(", "),
            entryText: dateText(order.entryDate),
            placedText: dateText(order.placedDate),
            approvedText: dateText(order.approvedDate),
            completedText: dateText(order.completedDate),
            shipByText: unique(partRows.map(part => part.shipBeforeText)).join(", "),
            totalText: amount(order.grandTotal ?? 0),
            fulfillmentText: fulfillmentText(order, facts.shipments, digital),
            paymentKey: audience.payments ? payment.key : null,
            paymentText: audience.payments ? L(payment.text) : orderFacts.invoicedState(invoices),
            unpaidAmount: unpaid ? String(unpaid) : null,
            unpaidText: unpaid ? amount(unpaid) : "",
            paidText: paidText(facts, audience),
            parentOrder: parent ? orderLink(parent) : null
        },
        // Sales' own facts of the order: its opportunity and the acceptance of its quote
        sales: audience.sales ? audience.sales(facts) : null,
        // Commerce's: its notices, its checkout and whether it may be ordered again
        store: audience.store ? audience.store(facts) : null,
        parts: partRows,
        totals: totalsRow(facts.items, currencyUomId, audience),
        promoCodes: promoCodesOf(orderId),
        holds: heldRows,
        approval: {
            waiting: order.statusId === "OrderPlaced" && gated,
            gateOn: gated,
            requirements,
            warnings: approvalWarnings && waiting && audience.sales ? salesOrders.warningsOf(orderId) : []
        },
        payments: paymentRows(facts, audience, editor),
        shipments: facts.shipments.map(shipment => {
            const rowsOf = (tracking.get(shipment.shipmentId) || []).map(({arrivalDate, ...row}) =>
                Object.assign(row, {trackingUrl: lib.httpsUrl(row.trackingUrl), arrivalText: dayText(arrivalDate)})
            )
            return {
                shipmentId: shipment.shipmentId,
                statusId: shipment.statusId,
                statusText: statusText(shipment.statusId),
                quantityText: quantityText(shippedOf(shipment.shipmentId)),
                shipText: dayText(shipment.shipAfterDate || shipment.estimatedShipDate),
                arrivalText: dayText(shipment.estimatedArrivalDate),
                trackingText: rowsOf
                    .map(row => row.trackingText)
                    .filter(Boolean)
                    .join(", "),
                trackingUrl: rowsOf.find(row => row.trackingUrl)?.trackingUrl || null,
                tracking: rowsOf,
                url: urlOf("shipment", shipment.shipmentId)
            }
        }),
        invoices: audience.invoices
            ? invoices.map(invoice => {
                  const shown = value =>
                      audience.invoiceAmounts ? moneyText(value ?? 0, invoice.currencyUomId || currencyUomId) : withheld()
                  return {
                      invoiceId: invoice.invoiceId,
                      statusId: invoice.statusId,
                      statusText: statusText(invoice.statusId),
                      dateText: dayText(invoice.invoiceDate),
                      dueText: invoice.dueDate == null ? "" : ec.l10n.format(invoice.dueDate, "d MMM yyyy", null, "UTC"),
                      totalText: shown(invoice.invoiceTotal),
                      unpaidText: shown(invoice.unpaidTotal),
                      paid: invoice.statusId === "InvoicePmtRecvd",
                      url: urlOf("invoice", invoice.invoiceId)
                  }
              })
            : [],
        returns,
        cases: caseRows,
        changes: changeRows,
        childOrders,
        duplicates: duplicates.map(orderLink),
        confirmation: audience.confirmation || mayConfirm ? confirmationOf(orderId) : null,
        history: quotes()
            .history(orderId, "salesOrder")
            .concat(audience.payments ? releaseHistory(facts.payments) : [])
            .sort((a, b) => b.changedMs - a.changedMs)
            .filter(row => (audience.trail && audience.amounts) || !priceFields.includes(row.fieldName))
            .map(row => Object.assign(row, historyTexts(row, currencyUomId), audience.trail ? null : {reason: "", userName: ""})),
        can: {
            edit: can(editor, orderRefused),
            place: can(
                editor && draft,
                !productLines.length
                    ? because(L("Add a product first"))
                    : unsold.length
                      ? because(L("Not everything on it is sold now"))
                      : null
            ),
            approve: can(
                audience.sales &&
                    order.statusId === "OrderPlaced" &&
                    (salesScope.capabilities.orderApprove || (!gated && access.has("ORDER_APPROVE"))),
                because(requirements.find(row => row.state !== "approved" && !row.canDecide)?.decideRefusal)
            ),
            // unpaidAmount is what add#SalesOrderPayment compares, which its refusals tell an editor anyway
            addPayment: can(editor, refusals.addPayment(facts), editor ? {unpaidAmount: String(remainingOf(facts))} : {}),
            promoCode: can(editor && !!order.productStoreId, refusals.promo(facts)),
            hold: can(types.length > 0, null, {types}),
            cancel: can(editor && !draft, refusals.cancel(facts), {releaseText: releaseTextOf(facts, audience, "cancel")}),
            cancelRemainder: can(
                editor && !draft && openLines && salesOrders.openStatuses.includes(order.statusId),
                refusals.remainder(facts, !!so?.orderDesk),
                {releaseText: releaseTextOf(facts, audience, "remainder")}
            ),
            clone: can(editor),
            proposeChange,
            print: can(audience.amounts, order.placedDate ? null : because(L("The order has not been placed"))),
            resendConfirmation: can(
                mayConfirm,
                !order.placedDate
                    ? because(L("The order has not been placed"))
                    : recipients.length
                      ? null
                      : because(L("The customer has no email address")),
                {recipientOptions: recipients, senderOptions: recipients.length ? senderOptions() : []}
            ),
            newCase: can(audience.newCase)
        }
    })
    out.alerts = alertsOf(facts, out, audience, invoices)
    out.alerts.unshift(...delays().alertsOf(facts, out, names.products))
    for (const line of partRows.flatMap(part => part.lines).filter(row => row.unsoldText))
        out.alerts.push({
            key: "unsold",
            level: "warning",
            text: `${L("Line")} ${line.orderItemSeqId}, ${line.description}: ${line.unsoldText}`,
            action: null
        })
    const doubles = undecided(facts) ? duplicates.filter(row => !endedStatuses.includes(row.statusId)) : []
    if (doubles.length)
        out.alerts.push({
            key: "duplicate",
            level: "warning",
            text:
                L("Possible duplicate: the customer's reference is also on order") +
                " " +
                doubles.map(row => row.orderId).join(", "),
            action: null
        })
    out.counts = {
        lines: productLines.length,
        payments: out.payments.length,
        shipments: out.shipments.length,
        invoices: out.invoices.length,
        returns: returns.length,
        cases: caseRows.length,
        openCases: caseRows.filter(row => row.open).length,
        changes: changeRows.length,
        childOrders: childOrders.length,
        duplicates: duplicates.length
    }
    return out
}
// What a dialog of one line needs: the order's own facts, its part with that line alone, and what may be done with it.
function lineRecord(facts, partRows, proposeChange, held, orderItemSeqId) {
    const {order} = facts
    const part = partRows.find(row => row.lines.some(line => line.orderItemSeqId === orderItemSeqId))
    if (!part) return {orderFound: false}
    return {
        order: {
            orderId: facts.orderId,
            orderName: order.orderName || "",
            orderRevision: salesOrders.revisionOf(order),
            statusId: order.statusId,
            statusText: salesOrders.orderText(order.statusId, {orderId: facts.orderId}),
            held,
            placed: !!order.placedDate,
            currencyUomId: order.currencyUomId,
            productStoreId: order.productStoreId || null
        },
        parts: [Object.assign({}, part, {lines: part.lines.filter(line => line.orderItemSeqId === orderItemSeqId)})],
        can: {proposeChange}
    }
}
// The order as it is now for a reader of its amounts, to print: its HTML and file name. Nothing is stored or sent.
function printOf(orderId, audienceOf) {
    const audience = audienceFor(orderId, audienceOf)
    if (!audience) denied("RECORD_UNAVAILABLE", "Order " + (orderId || "") + " is not available")
    if (!audience(orderFacts.factsOf(orderId)).amounts)
        denied("PERMISSION_DENIED", "The order's prices are not shown to you, so you cannot print it")
    return confirmations().printNow(orderId)
}
function promoCodesOf(orderId) {
    const ids = rows("mantle.order.OrderPromoCode", {orderId}).map(row => row.promoCodeId)
    return rowsIn("mantle.product.store.ProductStorePromoCode", "promoCodeId", ids).map(row => ({
        promoCodeId: row.promoCodeId,
        promoCode: row.promoCode
    }))
}

// ===== audiences =====
const finance = () => access.has("RECEIVABLE_VIEW") || access.has("ACCOUNTING_VIEW")
// An order's changes, as who reads them sees them (find#OrderChanges); none for who does not.
function changesOf(orderId) {
    try {
        return Array.from(changes().execute("find", {orderId, pageNoLimit: true}).changeList || [])
    } catch (error) {
        if (lib.reasonCode(error) !== "PERMISSION_DENIED") throw error
        ec.message.clearErrors()
        return []
    }
}
// Sales: an order the caller sees in Sales (SalesAccess.js orderOf), with its people, its opportunity and its quote's acceptance.
function salesAudience(orderId) {
    const userScope = salesAccess.scope()
    const so = salesAccess.orderOf(userScope, orderId)
    if (!so) return null
    const customerPartyId = salesAccess.accountOf(userScope, so.customerPartyId) ? so.customerPartyId : null
    return () => ({
        amounts: true,
        trail: true,
        finance: finance(),
        payments: finance(),
        invoices: finance(),
        invoiceAmounts: finance(),
        credit: true,
        customerPartyId,
        customerContact: !!customerPartyId,
        sees: id => !!salesAccess.orderOf(userScope, id),
        returns: list => list,
        cases: () => [],
        changes: changesOf,
        sales: () => {
            const link = rows("mantle.sales.opportunity.SalesOpportunityOrder", {orderId})[0]
            const opportunity = link ? salesAccess.opportunityOf(userScope, link.salesOpportunityId) : null
            const accepted = rows("mantle.sales.quote.SalesQuoteResponse", {orderId}).find(
                row => row.responseTypeEnumId === "SqrAccept"
            )
            return {
                salesOpportunityId: opportunity ? link.salesOpportunityId : null,
                opportunityName: opportunity ? opportunity.opportunity.opportunityName : "",
                acceptedText: accepted
                    ? [
                          L("Accepted"),
                          dateText(accepted.respondedDate),
                          accepted.otherPartyOrderId ? "PO " + accepted.otherPartyOrderId : ""
                      ]
                          .filter(Boolean)
                          .join(" · ")
                    : "",
                approverOnly: !!so.approverOnly
            }
        }
    })
}
// Commerce: a submitted order of the user's stores (StoreOperations.js storeOrder), which shows its amounts and payments to every
// reader of its orders.
function commerceAudience(orderId) {
    const operations = storeOperations()
    const scope = operations.scope()
    operations.storeOrder(scope, orderId, false)
    return facts => ({
        amounts: true,
        finance: finance(),
        payments: true,
        invoices: true,
        invoiceAmounts: true,
        credit: true,
        customerPartyId: facts.parts[0]?.customerPartyId || null,
        customerContact: true,
        sees: id => {
            const order = one(ORDER, {orderId: id})
            return !!order && scope.storeIds.includes(order.productStoreId) && scope.owned(id) && order.statusId !== "OrderOpen"
        },
        returns: list => operations.returnsSeen(scope, list),
        cases: operations.casesOf,
        changes: id => {
            const found = changesOf(id)
            return found.length ? found : operations.changesOf(id)
        },
        store: () => operations.storeFacts(scope, facts.order, facts.parts, facts.items)
    })
}
const audiences = {Sales: salesAudience, Commerce: commerceAudience}

// An app's check of an order (audienceOf: orderId => (facts => audience), or null or a refusal when the user may not see it): the
// audience's maker, or null for an order the user may not see and for a missing one alike.
function audienceFor(orderId, audienceOf) {
    if (blank(orderId)) return null
    try {
        return audienceOf(String(orderId))
    } catch (error) {
        if (lib.reasonCode(error) !== "RECORD_UNAVAILABLE") throw error
        ec.message.clearErrors()
        return null
    }
}
// The record behind an app's check, as define#OrderRecord's parameters ask for it: whole or with one line alone (orderItemSeqId).
function read(p, audienceOf) {
    const audience = audienceFor(p.orderId, audienceOf)
    if (!audience) return {orderFound: false}
    return record(String(p.orderId), audience, {
        orderItemSeqId: text(p.orderItemSeqId),
        approvalWarnings: p.approvalWarnings !== false
    })
}
function appOf(p) {
    const app = p.appRoot || "Sales"
    if (!Object.hasOwn(audiences, app)) denied("VALUE_INVALID", "Unknown app " + app)
    return audiences[app]
}
const operations = {
    getOrderRecord: p => read(p, appOf(p)),
    getOrderPrint: p => printOf(p.orderId, appOf(p))
}

;({
    read,
    printOf,
    changesOf,
    fulfillmentText,
    confirmationOf,
    recipientOptions,
    senderOptions,
    receivablesOf,
    execute: (op, parameters) => {
        if (!Object.hasOwn(operations, op)) throw new Error("Unknown order record operation " + op)
        return operations[op](parameters || {})
    }
})
