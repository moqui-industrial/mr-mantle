// Catalog permissions and actual owner membership are independent of an application's launcher.
// a refusal is marked as one, so that a web answer with it is a 4xx and a bulk change tells it (IronStone's NotChanged.js)
const {refused} = ec.resource.script("component://framework/service/org/moqui/Refusals.js")
const method = () => ec.resource.script("component://mr-mantle/service/mantle/product/MethodPolicy.js"),
    permissions = () => ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js")
const find = (n, p = {}) => method().find(n, p),
    one = (n, p) => method().one(n, p),
    rows = (n, p = {}) => method().rows(n, p),
    call = (n, p = {}) => method().call(n, p),
    map = r => method().map(r),
    ms = v => method().ms(v),
    iso = v => method().iso(v),
    active = (r, d) => method().active(r, d),
    rowInEffect = (list, d) =>
        ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").rowInEffect(list, d),
    pick = (p, f) => method().pick(p, f),
    fingerprint = v => method().fingerprint(v)
function scope(p = {}, need = "read") {
    const access = permissions(),
        admin = access.has("PRODUCT_CATALOG_ADMIN"),
        edit = admin || access.has("PRODUCT_CATALOG_EDIT"),
        read = edit || access.has("PRODUCT_CATALOG_VIEW")
    if (!{read, edit, admin}[need]) throw refused("Catalog " + need + " authority is required")
    const s = call("mantle.product.ProductServices.get#CatalogOwnerScope"),
        organizationPartyId = p.organizationPartyId || s.activeOrganizationPartyId || s.organizationPartyIds[0] || null
    if (
        organizationPartyId &&
        ((!s.systemAdmin && !s.ownerPartyIds.includes(organizationPartyId)) ||
            !one("mantle.party.PartyRole", {partyId: organizationPartyId, roleTypeId: "OrgInternal"}))
    )
        throw refused("Catalog organization is not available")
    return Object.assign({}, s, {read, edit, admin, organizationPartyId})
}
function product(id, s, write = false) {
    const r = one("mantle.product.Product", {productId: id})
    if (!r || (!s.systemAdmin && !s.ownerPartyIds.includes(r.ownerPartyId || "_NA_")))
        throw refused("Catalog product is not available")
    if (write && (!r.ownerPartyId || r.ownerPartyId === "_NA_") && !s.systemAdmin)
        throw refused("Shared catalog changes require system administration")
    return r
}
function organization(p, need = "admin") {
    const s = scope(p, need)
    if (!s.organizationPartyId) throw refused("Choose an internal organization")
    return s
}
// ===== categories, features and feature groups =====
// One of the user's organizations', or a shared one (_NA_ or no owner), which changes with catalog administration
// (PRODUCT_CATALOG_ADMIN); another organization's answers as a missing one.
const masters = {
    category: ["mantle.product.category.ProductCategory", "productCategoryId"],
    feature: ["mantle.product.feature.ProductFeature", "productFeatureId"],
    featureGroup: ["mantle.product.feature.ProductFeatureGroup", "productFeatureGroupId"]
}
const lib = () => ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const shared = owner => !owner || owner === "_NA_"
const readsOwner = (row, s) => !!row && (s.systemAdmin || s.ownerPartyIds.includes(row.ownerPartyId || "_NA_"))
const masterRow = (kind, id) => (id ? one(masters[kind][0], {[masters[kind][1]]: id}) : null)
function master(kind, id, s, write) {
    const r = masterRow(kind, id)
    if (!readsOwner(r, s))
        throw refused("CATALOG_RECORD_UNAVAILABLE: Catalog record " + (id || "") + " is not available")
    if (write && shared(r.ownerPartyId) && !s.admin && !s.systemAdmin)
        lib().denied(
            "PERMISSION_DENIED",
            "A shared catalog record changes with catalog administration (PRODUCT_CATALOG_ADMIN)"
        )
    return r
}
function ownerAllowed(owner, s) {
    if (shared(owner)) {
        if (!s.admin && !s.systemAdmin)
            lib().denied("PERMISSION_DENIED", "A shared catalog record needs catalog administration (PRODUCT_CATALOG_ADMIN)")
    } else if (!s.systemAdmin && !s.ownerPartyIds.includes(owner))
        throw refused("ORGANIZATION_DENIED: Catalog organization is not available")
}

// ===== a person's call (EntityLib.personCall) of the catalog services that take a record's id =====
// ProductServices' identification, member, feature, clone and delete services and StoreServices' slugs ask these first, from
// their own actions; a Mantle service that calls one has checked its own. A person changes a product, category or feature with
// catalog edit authority over its owner (product, master), and links to it a category or feature they read. Content has its
// own rule (Content.js requireEdit).
const personCall = () => lib().personCall()
const ASSOC = "mantle.product.ProductAssoc"
const idsOf = list => new Set(Array.from(list || [], id => String(id ?? "").trim()))
// ids: the products changed (productIds) or only copied (readProductId), the category changed (editCategoryId), and the category
// and features only linked to (categoryId, featureIds)
function requireEdit(ids) {
    if (!personCall()) return
    const s = scope({}, "edit")
    for (const id of idsOf(ids.productIds)) product(id, s, true)
    if ("readProductId" in ids) product(ids.readProductId, s)
    if ("editCategoryId" in ids) master("category", ids.editCategoryId, s, true)
    if ("categoryId" in ids) master("category", ids.categoryId, s)
    for (const id of idsOf(ids.featureIds)) master("feature", id, s)
}
// delete#Product and delete#VariantProducts: the product and every variant beneath it, of any period, as they are deleted
// together. The service to call before each is a Mantle service's to name, not a request's.
function requireDelete(productId, callOutServiceName) {
    if (!personCall()) return
    if (callOutServiceName) lib().denied("PERMISSION_DENIED", "A service to call before a product is deleted is not taken here")
    const productIds = new Set([productId])
    for (const id of productIds)
        for (const row of rows(ASSOC, {productId: id, productAssocTypeEnumId: "PatVariant"})) productIds.add(row.toProductId)
    requireEdit({productIds})
}
// The owner of a person's new product or feature: the one given, or its base's. One that would be shared is their organization's,
// unless they may make a shared one: a product by a system administrator, a feature with catalog administration.
function newOwner(kind, given, base = null) {
    const owner = given || base
    if (!personCall()) return owner
    const s = scope({}, "edit")
    const shares = s.systemAdmin || (kind !== "product" && s.admin)
    if (!shared(owner) || shares) {
        ownerAllowed(owner, s)
        return owner
    }
    if (given) lib().denied("PERMISSION_DENIED", "Shared catalog changes require system administration")
    if (!s.organizationPartyId) throw refused("Choose an internal organization")
    return s.organizationPartyId
}
// Of the rows of a base product clone#Product copies to productId, those a person could add themself: a category or feature
// they read, an association to a product they read or from one they change, a price they may set (PricePolicy.js). The rest is
// left out, and a message says how many.
const rowsText = {
    category: "categories",
    feature: "features",
    associationFrom: "associations",
    associationTo: "associations",
    price: "prices"
}
function clonable(kind, list, productId) {
    if (!personCall()) return list
    const s = scope({}, "edit")
    const prices = kind === "price" ? ec.resource.script("component://mr-mantle/service/mantle/product/PricePolicy.js") : null
    const productRow = id => one("mantle.product.Product", {productId: id})
    const rule = {
        category: row => readsOwner(masterRow("category", row.productCategoryId), s),
        feature: row => readsOwner(masterRow("feature", row.productFeatureId), s),
        associationFrom: row => readsOwner(productRow(row.toProductId), s),
        associationTo: row => {
            const from = productRow(row.productId)
            return readsOwner(from, s) && (s.systemAdmin || !shared(from.ownerPartyId))
        },
        price: row => prices.settable(Object.assign(map(row), {productId}), s)
    }[kind]
    const all = Array.from(list)
    const kept = all.filter(rule)
    if (kept.length < all.length)
        ec.message.addMessage(
            ec.resource.expand(ec.l10n.localize("Not copied, as you may not add them: ${rows} (${count})"), "", {
                rows: ec.l10n.localize(rowsText[kind]),
                count: all.length - kept.length
            }),
            "warning"
        )
    return kept
}
const reason = p => method().reason(p),
    audit = (f, r) => method().audit(f, r),
    convert = (q, a, b, d) => method().convert(q, a, b, d),
    unit = id => method().unit(id)
;({
    scope,
    product,
    organization,
    master,
    ownerAllowed,
    requireEdit,
    requireDelete,
    newOwner,
    clonable,
    find,
    one,
    rows,
    call,
    map,
    ms,
    iso,
    active,
    rowInEffect,
    pick,
    fingerprint,
    reason,
    audit,
    convert,
    unit
})
