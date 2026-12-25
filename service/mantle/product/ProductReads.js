// Which product a service reads: what a person names is found under the organization filters of their grant, what a document already
// holds is found past them, since a sister company's product may be on our order, shipment or return.
// - named(productId): of a call that names a product. A person's own call finds it as they do; a Mantle service beneath has found its
//   document's line first (EntityLib.personCall, asked in the service's own actions).
// - stocked(productId, facilityId): of a call that names one for a facility it has checked: as named, or one the facility holds stock of.
// - held(productId, isHeld): of a call that names one a document may hold: past the filters when it does, else as they are.
// - ofOwners(ownerPartyIds): the condition of a find for the products of these owners and those that all share, of _NA_ or of no owner
//   (FacilityScope.js ownsProduct).
// - shown(productId): what a page tells of a product that a document found under the filters holds.
// - bringing(productId, action): runs a service's call of create#OrderItem (or add#OrderProductQuantity) for the product of a document it
//   has checked, a returned line's replacement: brought(productId) then answers for that product alone, and the new line finds it past
//   the filters. No parameter says so, so no request can.
const {find, one, rows, active, pick, checkedFind, personCall} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
const PRODUCT = "mantle.product.Product"
const BROUGHT = "OrderProductBrought"
const read = (productId, past) => (productId ? (past ? find : checkedFind)(PRODUCT, {productId}).useCache(true).one() : null)
const named = productId => read(productId, !personCall())
const held = (productId, isHeld) => read(productId, isHeld)
const inStock = (productId, facilityId) =>
    find("mantle.product.asset.Asset", {productId, facilityId}).condition("quantityOnHandTotal", "greater", 0).count() > 0
const stocked = (productId, facilityId) =>
    named(productId) || held(productId, !!productId && !!facilityId && inStock(productId, facilityId))
function ofOwners(ownerPartyIds) {
    const factory = ec.entity.conditionFactory
    const owned = factory.makeCondition("ownerPartyId", "in", ["_NA_", ...ownerPartyIds])
    return factory.makeCondition([owned, factory.makeCondition("ownerPartyId", "is-null", null)], "or")
}
// The product of a document's line as a page shows it: its record where the user finds it, else what names it on the document.
const SHOWN = ["productId", "pseudoId", "productName", "productTypeEnumId", "amountUomId"]
const shown = productId => read(productId, false) || pick(read(productId, true) || {productId}, SHOWN)
function bringing(productId, action) {
    const context = ec.context.sharedMap
    const before = context[BROUGHT]
    context[BROUGHT] = productId
    try {
        return action()
    } finally {
        context[BROUGHT] = before
    }
}
const brought = productId => !!productId && ec.context.sharedMap[BROUGHT] === productId
// The variants of the base product that a document's product is a variant of, itself among them, whichever organization has them:
// what a returned one may be exchanged for. None for a product that is no variant.
function variantsOf(productId) {
    const variants = conditions =>
        Array.from(rows("mantle.product.ProductAssoc", {...conditions, productAssocTypeEnumId: "PatVariant"})).filter(row =>
            active(row)
        )
    const bases = new Set(variants({toProductId: productId}).map(row => row.productId))
    return [...new Set([...bases].flatMap(baseId => variants({productId: baseId}).map(row => row.toProductId)))]
}
// bringing for what replaces a return item's product, when that is the one of the order line it returns: the product itself or another
// variant of its base. Any other product a person chose to replace it with is found as they find it.
function replacing(returnItem, action) {
    const {orderId, orderItemSeqId, productId, replacementProductId} = returnItem
    const line = orderId && orderItemSeqId ? one("mantle.order.OrderItem", {orderId, orderItemSeqId}) : null
    const chosen = replacementProductId || productId
    const held = productId && line?.productId === productId && (chosen === productId || variantsOf(productId).includes(chosen))
    return held ? bringing(chosen, action) : action()
}
// What a quantity of a product needs of a part of its kit, through the kits in it; zero when it is no part of it
function partNeed(productId, partId, quantity, above = []) {
    if (above.includes(productId) || read(productId, true)?.productTypeEnumId !== "PtPickAssembly") return toDecimal(0)
    const parts = Array.from(rows("mantle.product.ProductAssoc", {productId, productAssocTypeEnumId: "PatMfgBom"})).filter(part =>
        active(part)
    )
    return parts.reduce((need, {toProductId, quantity: each}) => {
        const wanted = toDecimal(quantity).multiply(each == null || toDecimal(each).isZero() ? 1 : each)
        return need.add(toProductId === partId ? wanted : partNeed(toProductId, partId, wanted, above.concat(productId)))
    }, toDecimal(0))
}
;({named, stocked, held, shown, bringing, brought, variantsOf, replacing, partNeed, ofOwners})
