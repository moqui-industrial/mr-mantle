// The files of an order that show what was sent or received: rendered and stored by the order's own services (its confirmation, an
// issued quote or purchase order, an applied change) or taken in by them as evidence (a supplier's quote, acknowledgement and
// delivery report, accepted service work). No person adds a file as one of these types, nor changes or removes one: a new issue is a
// new file. Its description may be corrected. Every service of files asks here (OrderNotes.js requirePersonFile), as do the rule on
// the entity (OrderScope.eecas.xml OrderContentKept) and an app's files of a record.
//
// An issued purchase order and a supplier's quote show their prices: read by who sees the prices of purchase documents
// (PurchaseAgreements.js readsPrices), and kept from others who see the order (withheldTypeIds, readsFile).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {denied, ms} = lib
const {blank} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const issuedTypeIds = [
    "OctOrderConfirmation",
    "OctSalesQuoteIssued",
    "OctPurchaseOrderIssued",
    "OctOrderChangeApplied",
    "OctSupplierQuote",
    "OctSupplierAcknowledgement",
    "OctSupplierDeliveryReport",
    "OctServiceEvidence"
]
const pricedTypeIds = ["OctPurchaseOrderIssued", "OctSupplierQuote"]
// what such a file is, who it is of and where it is
const keptFields = [
    "orderContentTypeEnumId",
    "orderId",
    "orderItemSeqId",
    "partyId",
    "roleTypeId",
    "contentLocation",
    "contentHash",
    "contentDigest",
    "contentDate",
    "userId"
]
const issued = content => issuedTypeIds.includes(content?.orderContentTypeEnumId)
const same = (a, b) => (a?.getTime || b?.getTime ? ms(a) === ms(b) : String(a ?? "") === String(b ?? ""))
const kept = content => denied("CONTENT_KEPT", "File " + content.orderContentId + " is kept as it was sent or received; add another file")
function requireType(orderContentTypeEnumId) {
    if (issuedTypeIds.includes(orderContentTypeEnumId))
        denied("CONTENT_TYPE_RESERVED", "Files of this type are stored by the order's own services; choose another type")
}
// A person's change of a stored file (content), given the fields named in it, with a new file or not.
function requireChange(content, given, withFile) {
    if (issued(content)) {
        if (withFile || keptFields.some(name => !blank(given[name]) && !same(given[name], content[name]))) kept(content)
    } else requireType(given.orderContentTypeEnumId)
}
// The rule on the entity: a person's own write of such a row, or its removal.
function keepRow(operation, value, original) {
    if (!original || !lib.personCall()) return
    if (issued(original) && (operation === "delete" || keptFields.some(name => !same(value[name], original[name])))) kept(original)
    if (!issued(original) && operation !== "delete") requireType(value.orderContentTypeEnumId)
}
// The types whose files of an order the user sees are kept from them.
const withheldTypeIds = () =>
    ec.resource.script("component://mr-mantle/service/mantle/party/PurchaseAgreements.js").readsPrices() ? [] : pricedTypeIds
// Whether the user, who sees the order, reads what is under name in its content folder (order/<orderId>/<name>/...).
function readsFile(name) {
    const orderContentId = /^content_(.+)$/i.exec(name)?.[1]
    const withheld = orderContentId ? withheldTypeIds() : []
    if (!withheld.length) return true
    return !lib
        .find("mantle.order.OrderContent")
        // a store may read a folder's name in any case
        .condition("orderContentId", "in", [orderContentId, orderContentId.toUpperCase(), orderContentId.toLowerCase()])
        .condition("orderContentTypeEnumId", "in", withheld)
        .count()
}
;({issuedTypeIds, pricedTypeIds, issued, requireType, requireChange, keepRow, withheldTypeIds, readsFile})
