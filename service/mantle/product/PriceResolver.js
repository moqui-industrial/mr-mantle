// One resolver for public/base prices, dated list policies and the authorized explanation.
// hemp: mr-mantle:process/ProductPriceChoice
const P = "mantle.product.",
    E = P + "ProductPrice"
const {find, one, rows} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const ms = v => (v == null || v === "" ? null : Number.isFinite(Number(String(v))) ? Number(String(v)) : Date.parse(String(v)))
const {active, rowInEffect} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const policy = () => ec.resource.script("component://mr-mantle/service/mantle/product/PriceLists.js")
const call = (name, p) => {
    const out =
        ec.service
            .sync()
            .name(name)
            .parameters(p || {})
            .disableAuthz()
            .call() || {}
    if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
    return out
}
const internal = id => !!id && !!one("mantle.party.PartyRole", {partyId: id, roleTypeId: "OrgInternal"})
// ===== agreements (impl-sales P15, F20; design-sales §7, Products' owner contract) =====
// An agreement's price row or list applies only while its agreement does: the agreement active (or outside the status flow, with no
// status at all, as Mantle's older agreements and Customer Service's service agreements are, judged by its dates alone), in its dates
// at the price date, not a template, of the context's price organization and, when it names a counterparty, with the context's (the
// customer of a sale, the supplier of a purchase). A draft, expired, closed or cancelled agreement, one not yet started or past its
// end, or another customer's never prices a transaction; an order priced earlier keeps its price.
const AGREEMENT = "mantle.party.agreement.Agreement"
const sellingAgreementTypes = ["AgrSales", "AgrProduct"]
function agreementApplies(agreementId, c) {
    if (!agreementId) return true
    if (!c.agreementChecks) c.agreementChecks = {}
    if (Object.hasOwn(c.agreementChecks, agreementId)) return c.agreementChecks[agreementId]
    const agreement = one(AGREEMENT, {agreementId})
    const counterparty = c.direction === "purchase" ? c.vendorPartyId : c.customerPartyId
    const applies =
        !!agreement &&
        agreement.isTemplate !== "Y" &&
        (!agreement.statusId || agreement.statusId === "AgmStActive") &&
        active(agreement, c.validDate) &&
        (!agreement.organizationPartyId || !c.organizationPartyId || agreement.organizationPartyId === c.organizationPartyId) &&
        (!agreement.otherPartyId || agreement.otherPartyId === counterparty)
    c.agreementChecks[agreementId] = applies
    return applies
}
// The agreements a seller's quote line is priced under (get#SellerProductPrice, impl-sales P15): the selling organization's customer
// agreements (AgrSales, AgrProduct) with the customer that are active and in their dates at the price date, latest first. Only the
// seller's authority reads them; a caller naming an agreement (agreementId) gets that one, and every other caller none.
function sellerAgreementIds(c) {
    if (!c.customerPartyId || !c.organizationPartyId) return []
    return Array.from(
        find(AGREEMENT, {organizationPartyId: c.organizationPartyId, otherPartyId: c.customerPartyId, statusId: "AgmStActive"})
            .condition("agreementTypeEnumId", "in", sellingAgreementTypes)
            .list()
    )
        .filter(row => row.isTemplate !== "Y" && active(row, c.validDate))
        .sort((a, b) => (ms(b.fromDate) ?? 0) - (ms(a.fromDate) ?? 0))
        .map(row => row.agreementId)
}
// Whether a row or list naming an agreement is chosen by the context: the agreement (and item) named, else one of the seller's
// current agreements with the customer (sellerAgreementIds).
function agreementChosen(agreementId, agreementItemSeqId, c) {
    if (c.agreementId)
        return agreementId === c.agreementId && (agreementItemSeqId == null || agreementItemSeqId === c.agreementItemSeqId)
    return Array.isArray(c.agreementIds) && c.agreementIds.includes(agreementId)
}
const has = permission => ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js").has(permission)
const read = (direction, cost = false) =>
    has("ADMIN") ||
    (cost
        ? ["PRODUCT_COST_VIEW", "PRODUCT_COST_ESTIMATE", "PRODUCT_COST_APPROVE", "ACCOUNTING_VIEW", "ACCOUNTING_GL_POST"]
        : direction === "purchase"
          ? ["SUPPLIER_PRICE_VIEW", "SUPPLIER_PRICE_EDIT"]
          : ["PRICE_VIEW", "PRICE_EDIT"]
    ).some(has)
function context(p) {
    const out = Object.assign({}, p)
    out.validDate = p.validDate || ec.user.nowTimestamp
    out.quantity = p.quantity == null ? toDecimal(1) : toDecimal(p.quantity)
    out.priceUomId = p.priceUomId || ec.user.getPreference("CurrencyDefault") || "USD"
    out.pricePurposeEnumId = p.pricePurposeEnumId || "PppPurchase"
    if (!Number.isFinite(ms(out.validDate)) || out.quantity.compare(0) < 0)
        throw new Error("Choose a valid price date and nonnegative quantity")
    if (out.productStoreId) {
        const store = one(P + "store.ProductStore", {productStoreId: out.productStoreId})
        if (store && !out.vendorPartyId) out.vendorPartyId = store.organizationPartyId
    }
    const inferred = out.vendorPartyId && !internal(out.vendorPartyId) ? "purchase" : "sales"
    out.direction = out.direction || inferred
    if (!["sales", "purchase"].includes(out.direction) || out.direction !== inferred)
        throw new Error("Price direction does not match the transaction parties")
    out.organizationPartyId = out.organizationPartyId || (out.direction === "purchase" ? out.customerPartyId : out.vendorPartyId)
    if (out.organizationPartyId) {
        if (!internal(out.organizationPartyId)) throw new Error("Choose an internal price organization")
        if (out.direction === "sales") {
            if (out.vendorPartyId && out.vendorPartyId !== out.organizationPartyId)
                throw new Error("Selling organization does not match")
            out.vendorPartyId = out.organizationPartyId
        } else if (!out.customerPartyId) out.customerPartyId = out.organizationPartyId
    }
    if (out.direction === "purchase" && (!out.vendorPartyId || !internal(out.customerPartyId)))
        throw new Error("Purchase prices need an external supplier and an internal buyer")
    // Shop's catalog prices as the authority for its routed store and signed-in customer (impl-shop P3, F18): only
    // get#StoreProductPrice sets this, in its own script (no service declares it, so no caller's input can)
    out.storeAuthority = p.storeAuthority === true && !!out.productStoreId && out.direction === "sales"
    // A seller's prices as the authority for a sale its own checks admitted (impl-sales P7): only get#SellerProductPrice sets
    // this, in its own script, for Sales' quote lines after SalesQuotes.js checked the seller and the customer
    out.sellerAuthority =
        p.sellerAuthority === true && !out.storeAuthority && out.direction === "sales" && !!out.organizationPartyId
    // P15: the seller's current agreements with the customer, whose price rows and lists its authority then reads
    out.agreementIds = out.sellerAuthority && !out.agreementId ? sellerAgreementIds(out) : []
    out.traceAllowed = !!p.explain && !out.storeAuthority && !out.sellerAuthority && read(out.direction)
    out.priceTrace = []
    out.priceWarnings = []
    return out
}
function step(c, data) {
    if (c.traceAllowed) c.priceTrace.push(Object.assign({sequence: c.priceTrace.length + 1}, data))
}
function readable(row, c) {
    if (row.priceTypeEnumId === "PptAverage" && !read(c.direction, true)) return false
    const d = internal(row.vendorPartyId) ? "sales" : row.vendorPartyId ? "purchase" : "sales"
    if (d !== c.direction) return false
    // The store's authority (get#StoreProductPrice) and the seller's (get#SellerProductPrice): the public rows, the store's or
    // selling organization's and the customer's own; never an average cost or another party's. The store's never an agreement's;
    // the seller's (P15) an agreement's row only of a current agreement of the seller with the customer (sellerAgreementIds).
    if (c.storeAuthority || c.sellerAuthority)
        return (
            row.priceTypeEnumId !== "PptAverage" &&
            (!row.agreementId ||
                (c.sellerAuthority &&
                    agreementChosen(row.agreementId, row.agreementItemSeqId, c) &&
                    agreementApplies(row.agreementId, c))) &&
            (!row.vendorPartyId || row.vendorPartyId === c.vendorPartyId) &&
            (!row.customerPartyId || (!!c.customerPartyId && row.customerPartyId === c.customerPartyId))
        )
    // A purchase context never falls back to a public sales row. Anonymous users see only public, unscoped sale prices.
    if (!ec.user.userId)
        return !row.vendorPartyId && !row.customerPartyId && !row.agreementId && row.priceTypeEnumId !== "PptAverage"
    if (row.priceTypeEnumId === "PptAverage") {
        try {
            ec.resource.script("component://mr-mantle/service/mantle/product/PricePolicy.js").execute("access", row)
        } catch (e) {
            return false
        }
    }
    if (row.vendorPartyId || row.customerPartyId) {
        if (row.priceTypeEnumId !== "PptAverage" && !read(d)) return false
        try {
            ec.resource
                .script("component://mr-mantle/service/mantle/product/PricePolicy.js")
                .execute(
                    "access",
                    row.vendorPartyId && !internal(row.vendorPartyId) && !row.customerPartyId
                        ? Object.assign({}, row.getMap ? row.getMap() : row, {customerPartyId: c.customerPartyId})
                        : row
                )
        } catch (e) {
            return false
        }
    }
    return true
}
// The conversion in effect from one unit to another (BasicServices.get#UomConversionFactor): the direct row, else the inverse.
const unitFactor = (uomId, toUomId, date) =>
    call("org.moqui.impl.BasicServices.get#UomConversionFactor", {uomId, toUomId, effectiveDate: date ?? ec.user.nowTimestamp})
function conversion(amount, from, to, date, c, kind = "currency-conversion") {
    if (!from || !to || from === to) return toDecimal(amount)
    const source = one("moqui.basic.Uom", {uomId: from}),
        target = one("moqui.basic.Uom", {uomId: to})
    if (!source || !target || source.uomTypeEnumId !== target.uomTypeEnumId)
        throw new Error("Missing compatible conversion from " + from + " to " + to)
    const rate = unitFactor(from, to, date)
    if (
        !rate.uomConversionId ||
        rate.factor == null ||
        toDecimal(rate.factor).compare(0) <= 0 ||
        (rate.offset != null && !toDecimal(rate.offset).isZero())
    )
        throw new Error("Missing linear conversion from " + from + " to " + to)
    const reverse = rate.reverse
    const result = reverse ? toDecimal(amount).divide(rate.factor) : toDecimal(amount).multiply(rate.factor)
    if (c)
        step(c, {
            kind,
            sourceEntity: "moqui.basic.UomConversion",
            sourceId: rate.uomConversionId,
            eligible: true,
            validDate: date,
            beforeAmount: amount,
            operand: rate.factor,
            operation: reverse ? "divide" : "multiply",
            afterAmount: result,
            reason: from + " to " + to + " at " + new Date(ms(date)).toISOString()
        })
    return result
}
function typed(c, type, productId = c.productId) {
    const product = one(P + "Product", {productId}),
        matches = []
    for (const row of rows(E, {productId, priceTypeEnumId: type, priceUomId: c.priceUomId})) {
        if (!readable(row, c)) continue
        let why = "Eligible",
            eligible = true,
            specificity = 0,
            quantity = c.quantity,
            unit = row.quantityUomId || product?.amountUomId
        for (const key of [
            "pricePurposeEnumId",
            "productStoreId",
            "vendorPartyId",
            "customerPartyId",
            "agreementId",
            "agreementItemSeqId",
            "termUomId"
        ])
            if (row[key] != null) {
                // an agreement's row is matched below, by the agreement the context names or chooses and the agreement's guard
                if (row.agreementId != null && (key === "agreementId" || key === "agreementItemSeqId")) {
                    specificity++
                    continue
                }
                if (row[key] !== c[key]) {
                    eligible = false
                    why = "Different " + key
                    break
                }
                specificity++
            }
        if (eligible && row.agreementId != null) {
            if (!agreementChosen(row.agreementId, row.agreementItemSeqId, c)) {
                eligible = false
                why = "Different agreementId"
            } else if (!agreementApplies(row.agreementId, c)) {
                eligible = false
                why = "Agreement not active, outside its dates or not with these parties"
            }
        }
        if (eligible && !active(row, c.validDate)) {
            eligible = false
            why = "Outside effective interval"
        }
        if (eligible && c.quantityUomId && unit && c.quantityUomId !== unit) {
            try {
                quantity = conversion(c.quantity, c.quantityUomId, unit, c.validDate, c, "quantity-conversion")
            } catch (e) {
                eligible = false
                why = String(e.message || e)
            }
        }
        if (eligible && toDecimal(row.minQuantity || 0).compare(quantity) > 0) {
            eligible = false
            why = "Below minimum quantity"
        }
        if (eligible && row.price == null) {
            eligible = false
            why = "No configured amount"
        }
        step(c, {
            kind: "base-candidate",
            sourceEntity: E,
            sourceId: row.productPriceId,
            productId,
            eligible,
            reason: why,
            quantity: String(quantity),
            quantityUomId: unit,
            priceUomId: c.priceUomId,
            afterAmount: row.price
        })
        if (eligible) {
            const factor = conversion(1, c.quantityUomId || unit, unit, c.validDate, c, "quantity-unit-factor"),
                price = toDecimal(row.price).multiply(factor)
            matches.push({
                price,
                productPriceId: row.productPriceId,
                productId,
                quantity,
                quantityUomId: c.quantityUomId || unit,
                fromDate: ms(row.fromDate) || 0,
                minQuantity: toDecimal(row.minQuantity || 0),
                specificity,
                agreement: row.agreementId ? 1 : 0,
                // of the seller's current agreements, the latest first (sellerAgreementIds)
                agreementRank: row.agreementId && c.agreementIds?.length ? c.agreementIds.indexOf(row.agreementId) : 0,
                taxInPrice: row.taxInPrice
            })
        }
    }
    matches.sort(
        (a, b) =>
            b.agreement - a.agreement ||
            a.agreementRank - b.agreementRank ||
            b.specificity - a.specificity ||
            b.minQuantity.compare(a.minQuantity) ||
            b.fromDate - a.fromDate ||
            String(a.productPriceId).localeCompare(String(b.productPriceId))
    )
    return matches[0] || null
}
function fallback(c, type) {
    let found = typed(c, type)
    if (found) return found
    const virtuals = rows(P + "ProductAssoc", {productAssocTypeEnumId: "PatVariant", toProductId: c.productId})
        .filter(r => active(r, c.validDate))
        .sort((a, b) => String(a.productId).localeCompare(String(b.productId)))
    for (const association of virtuals) {
        found = typed(c, type, association.productId)
        if (found) {
            step(c, {
                kind: "virtual-fallback",
                eligible: true,
                sourceEntity: P + "ProductAssoc",
                sourceId: association.productAssocId,
                reason: "No price for the actual variant",
                afterAmount: found.price
            })
            return Object.assign(found, {virtualFallback: true})
        }
    }
    return null
}
// The feature extras of a virtual's price for a variant priced by its virtual: for a price reader, the features of its
// scope's owners; as the store's authority (get#StoreProductPrice, impl-shop P4, F64), the features with no owner (_NA_) or the
// store organization's (the selling vendor), so a shopper's variant price is the one staff see.
function extras(c, selected) {
    const authority = c.storeAuthority || c.sellerAuthority
    if (!selected?.virtualFallback || c.direction !== "sales" || !(authority || read("sales"))) return selected
    let price = toDecimal(selected.price)
    const unit = one(P + "Product", {productId: selected.productId})?.amountUomId,
        factor = conversion(1, c.quantityUomId || unit, unit, c.validDate, c, "quantity-unit-factor"),
        s = authority ? null : policy().scope()
    const owned = feature =>
        authority
            ? !feature.ownerPartyId || feature.ownerPartyId === "_NA_" || feature.ownerPartyId === c.vendorPartyId
            : s.systemAdmin || s.ownerPartyIds.includes(feature.ownerPartyId)
    for (const appl of rows(P + "feature.ProductFeatureAppl", {productId: c.productId}).filter(
        r => active(r, c.validDate) && ["PfatStandard", "PfatDistinguishing"].includes(r.applTypeEnumId)
    )) {
        const feature = one(P + "feature.ProductFeature", {productFeatureId: appl.productFeatureId})
        if (!feature || !owned(feature)) continue
        const key = c.pricePurposeEnumId === "PppRecurring" ? "recurringAmount" : "amount"
        let amount = appl[key],
            source = appl
        if (amount == null) {
            source = rows(P + "feature.ProductFeatureAppl", {
                productId: selected.productId,
                productFeatureId: appl.productFeatureId,
                applTypeEnumId: "PfatSelectable"
            })
                .filter(r => active(r, c.validDate))
                .sort((a, b) => ms(b.fromDate) - ms(a.fromDate))[0]
            amount = source?.[key]
        }
        if (amount == null && key === "amount")
            for (const membership of rows(P + "category.ProductCategoryMember", {productId: selected.productId}).filter(r =>
                active(r, c.validDate)
            )) {
                for (const group of rows(P + "feature.ProductCategoryFeatGrpAppl", {
                    productCategoryId: membership.productCategoryId,
                    applTypeEnumId: "PfatSelectable"
                }).filter(r => active(r, c.validDate))) {
                    const value = rows(P + "feature.ProductFeatureGroupAppl", {
                        productFeatureGroupId: group.productFeatureGroupId,
                        productFeatureId: appl.productFeatureId
                    })
                        .filter(r => active(r, c.validDate))
                        .sort((a, b) => ms(b.fromDate) - ms(a.fromDate))[0]
                    if (value?.amount != null) {
                        amount = value.amount
                        source = value
                        break
                    }
                }
                if (amount != null) break
            }
        if (amount != null) {
            const before = price,
                change = toDecimal(amount).multiply(factor)
            price = price.add(change)
            step(c, {
                kind: "feature-extra",
                sourceEntity: P + "feature." + (source.productFeatureApplId ? "ProductFeatureAppl" : "ProductFeatureGroupAppl"),
                sourceId: source.productFeatureApplId || source.productFeatureGroupApplId,
                eligible: true,
                beforeAmount: before,
                operand: change,
                afterAmount: price,
                quantityUomId: c.quantityUomId || unit,
                reason: "Selected feature extra on the virtual fallback"
            })
        }
    }
    return Object.assign({}, selected, {price})
}
function byType(p) {
    const c = context(p),
        r = typed(c, p.priceTypeEnumId)
    return {
        price: r?.price,
        productPriceId: r?.productPriceId,
        priceUomId: c.priceUomId,
        priceAvailable: !!r,
        priceTrace: c.priceTrace
    }
}
function resolve(p) {
    const c = context(p),
        current = fallback(c, "PptCurrent"),
        list = fallback(c, "PptList"),
        selected = current || (p.defaultToListPrice !== false && p.defaultToListPrice !== "false" ? list : null)
    const price = extras(c, selected)?.price
    step(c, {
        kind: "base-selected",
        eligible: !!selected,
        sourceId: selected?.productPriceId,
        reason: selected ? "Selected dated base price" : "No eligible configured price",
        afterAmount: price
    })
    return {
        price: price ?? toDecimal(0),
        productPriceId: selected?.productPriceId,
        listPrice: list?.price,
        listProductPriceId: list?.productPriceId,
        priceUomId: c.priceUomId,
        priceAvailable: !!selected,
        listPriceAvailable: !!list,
        priceSource: current ? "product-price" : selected ? "list-price-fallback" : "unavailable",
        priceTrace: c.priceTrace,
        priceWarnings: c.priceWarnings,
        pricingContext: c,
        taxInPrice: selected?.taxInPrice,
        virtualPriceFallback: !!selected?.virtualFallback,
        priceListId: null,
        priceRuleId: null
    }
}
function geoMatches(scopeId, country) {
    if (!scopeId) return true
    if (!country) return false
    const visited = new Set(),
        pending = [scopeId]
    while (pending.length) {
        const id = pending.shift()
        if (id === country) return true
        if (visited.has(id)) continue
        visited.add(id)
        for (const edge of rows("moqui.basic.GeoAssoc", {geoId: id}).filter(r =>
            ["GAT_GROUP_MEMBER", "GAT_REGIONS"].includes(r.geoAssocTypeEnumId)
        ))
            pending.push(edge.toGeoId)
    }
    return false
}
function classified(id, c) {
    if (!id) return true
    const counterparty = c.direction === "purchase" ? c.vendorPartyId : c.customerPartyId
    return (
        !!counterparty &&
        rows("mantle.party.PartyClassificationAppl", {partyId: counterparty, partyClassificationId: id}).some(r =>
            active(r, c.validDate)
        )
    )
}
function listEligible(list, c) {
    if (
        list.statusId !== "PplPublished" ||
        !active(list, c.validDate) ||
        list.direction !== c.direction ||
        list.organizationPartyId !== c.organizationPartyId
    )
        return false
    if (
        (list.pricePurposeEnumId && list.pricePurposeEnumId !== c.pricePurposeEnumId) ||
        (list.productStoreId && list.productStoreId !== c.productStoreId) ||
        (list.agreementId &&
            (!agreementChosen(list.agreementId, list.agreementItemSeqId, c) || !agreementApplies(list.agreementId, c))) ||
        (!list.agreementId && list.agreementItemSeqId && list.agreementItemSeqId !== c.agreementItemSeqId) ||
        !classified(list.partyClassificationId, c) ||
        !geoMatches(list.geoId, c.shipToCountryGeoId || c.billToCountryGeoId || c.countryGeoId)
    )
        return false
    return policy()
        .parties(list.productPriceListId)
        .every(
            r =>
                r.partyId ===
                (r.roleTypeId === "Vendor" ? c.vendorPartyId : r.roleTypeId === "Customer" ? c.customerPartyId : null)
        )
}
function eligibleRule(rule, c) {
    if (
        !active(rule, c.validDate) ||
        !classified(rule.partyClassificationId, c) ||
        !geoMatches(rule.geoId, c.shipToCountryGeoId || c.billToCountryGeoId || c.countryGeoId)
    )
        return false
    if (rule.selector === "product" && rule.productId !== c.productId) return false
    if (
        rule.selector === "category" &&
        !rows(P + "category.ProductCategoryMember", {productId: c.productId, productCategoryId: rule.productCategoryId}).some(r =>
            active(r, c.validDate)
        )
    )
        return false
    if (
        rule.selector === "feature" &&
        !rows(P + "feature.ProductFeatureAppl", {productId: c.productId, productFeatureId: rule.productFeatureId}).some(
            r => active(r, c.validDate) && r.applTypeEnumId !== "PfatSelectable"
        )
    )
        return false
    const product = one(P + "Product", {productId: c.productId}),
        quantity = conversion(
            c.quantity,
            c.quantityUomId || product?.amountUomId,
            rule.quantityUomId || c.quantityUomId || product?.amountUomId,
            c.validDate
        )
    return (
        toDecimal(rule.minQuantity || 0).compare(quantity) <= 0 &&
        (rule.maxQuantity == null || toDecimal(rule.maxQuantity).compare(quantity) > 0)
    )
}
function evaluate(list, c, path = []) {
    if (path.includes(list.productPriceListId)) throw new Error("Price-list cycle at " + list.productPriceListId)
    const rules = rows(P + "ProductPriceRule", {productPriceListId: list.productPriceListId}).sort(
        (a, b) => Number(a.sequenceNum) - Number(b.sequenceNum) || String(a.productPriceRuleId).localeCompare(String(b.productPriceRuleId))
    )
    for (const rule of rules) {
        const eligible = eligibleRule(rule, c)
        step(c, {
            kind: "rule-candidate",
            sourceEntity: P + "ProductPriceRule",
            sourceId: rule.productPriceRuleId,
            eligible,
            reason: eligible ? "First eligible rule in sequence" : "Selector, tier, geography or effective date differs"
        })
        if (!eligible) continue
        let base, source
        if (rule.baseType === "fixed") base = toDecimal(rule.fixedPrice)
        else if (rule.baseType === "typed") {
            source = extras(
                Object.assign({}, c, {priceUomId: list.priceUomId}),
                fallback(Object.assign({}, c, {priceUomId: list.priceUomId}), rule.basePriceTypeEnumId)
            )
            if (!source)
                throw Object.assign(new Error("Missing " + rule.basePriceTypeEnumId + " base for rule " + rule.productPriceRuleId), {isNoBase: true})
            base = source.price
        } else if (rule.baseType === "list") {
            const nested = listOf(c, rule.basePriceListId)
            if (!listEligible(nested, c))
                throw new Error("Base list " + rule.basePriceListId + " is not effective for this context")
            source = evaluate(nested, Object.assign({}, c, {priceUomId: nested.priceUomId}), path.concat(list.productPriceListId))
            if (!source) throw new Error("No eligible rule in base list " + rule.basePriceListId)
            base = conversion(source.price, nested.priceUomId, list.priceUomId, c.validDate, c)
        } else if (rule.baseType === "standard") {
            source = ec.resource
                .script("component://mr-mantle/service/mantle/product/Costs.js")
                .pricingBase(Object.assign({}, c, {priceUomId: list.priceUomId}))
            base = toDecimal(source.unitCost)
        } else throw new Error("Choose a supported price-rule base")
        const sensitive = rule.baseType === "standard" || source?.containsCostBase,
            hideCost = sensitive && !read("sales", true)
        const input = base,
            percentage = base.multiply(toDecimal(1).add(toDecimal(rule.percentChange || 0).divide(100))),
            adjusted = percentage.add(rule.amountChange || 0)
        let rounded = adjusted
        if (rule.roundingIncrement != null)
            rounded = adjusted.divide(rule.roundingIncrement).setScale(0, "HALF_UP").multiply(rule.roundingIncrement)
        let bounded = rounded
        if (rule.minimumPrice != null && bounded.compare(rule.minimumPrice) < 0) bounded = toDecimal(rule.minimumPrice)
        if (rule.maximumPrice != null && bounded.compare(rule.maximumPrice) > 0) bounded = toDecimal(rule.maximumPrice)
        if (bounded.compare(0) < 0) throw new Error("Rule " + rule.productPriceRuleId + " produces a negative price")
        if (!hideCost) {
            step(c, {
                kind: "rule-base",
                sourceEntity: P + "ProductPriceRule",
                sourceId: rule.productPriceRuleId,
                eligible: true,
                priceUomId: list.priceUomId,
                afterAmount: input,
                operation: rule.baseType
            })
            step(c, {kind: "percentage", beforeAmount: input, operand: rule.percentChange || 0, afterAmount: percentage})
            step(c, {kind: "adjustment", beforeAmount: percentage, operand: rule.amountChange || 0, afterAmount: adjusted})
            step(c, {kind: "rounding", beforeAmount: adjusted, operand: rule.roundingIncrement, afterAmount: rounded})
            step(c, {kind: "bounds", beforeAmount: rounded, afterAmount: bounded})
        } else
            step(c, {
                kind: "restricted-standard-base",
                eligible: true,
                reason: "Cost-read authority is required for the base and intermediate amounts"
            })
        const stockUnit = one(P + "Product", {productId: c.productId})?.amountUomId,
            unitFactor =
                rule.baseType === "fixed"
                    ? conversion(1, c.quantityUomId || stockUnit, rule.quantityUomId || c.quantityUomId || stockUnit, c.validDate)
                    : toDecimal(1)
        return {
            price: conversion(bounded.multiply(unitFactor), list.priceUomId, c.priceUomId, c.validDate, c),
            productPriceId: source?.productPriceId,
            priceListId: list.productPriceListId,
            priceRuleId: rule.productPriceRuleId,
            taxInPrice: source?.taxInPrice,
            containsCostBase: !!sensitive
        }
    }
    return null
}
// A price list as the context reads it: the reader's (PricePolicy getList), or, as the seller's authority, the row itself, which
// listEligible then keeps to the selling organization's published lists (a rule's base list too).
function listOf(c, id) {
    if (!c.sellerAuthority) return policy().getList(id)
    const found = one(P + "ProductPriceList", {productPriceListId: id})
    if (!found) throw new Error("Price list is not available")
    return found
}
function applyList(p) {
    const c = p.pricingContext || context(p)
    if (p.listModifierApplied) return {}
    // the seller's authority (get#SellerProductPrice) reads its organization's published lists, which listEligible keeps to
    // the selling organization, without the reader's own price grant
    if (!c.sellerAuthority && (!ec.user.userId || !read(c.direction))) return {listModifierApplied: true}
    const getList = id => listOf(c, id)
    let selected
    if (c.priceListId) {
        selected = getList(c.priceListId)
        if (!listEligible(selected, c)) throw new Error("Selected price list is not effective for the transaction context")
    } else {
        const defaults = c.organizationPartyId
            ? rowInEffect(rows(P + "ProductPricingSetting", {organizationPartyId: c.organizationPartyId}), c.validDate)
            : null
        if (defaults?.defaultProductPriceListId && c.direction === "sales") {
            const candidate = getList(defaults.defaultProductPriceListId)
            if (
                listEligible(candidate, c) &&
                rows(P + "ProductPriceRule", {productPriceListId: candidate.productPriceListId}).some(r => eligibleRule(r, c))
            )
                selected = candidate
        }
        // listEligible requires the same organization. Avoid checking grants on every other seller's lists.
        const owner = c.organizationPartyId ? {organizationPartyId: c.organizationPartyId} : {}
        if (!selected)
            for (const list of rows(P + "ProductPriceList", owner).sort(
                (a, b) =>
                    Number(a.priority || 0) - Number(b.priority || 0) ||
                    String(a.productPriceListId).localeCompare(String(b.productPriceListId))
            )) {
                try {
                    getList(list.productPriceListId)
                } catch (e) {
                    continue
                }
                if (
                    listEligible(list, c) &&
                    rows(P + "ProductPriceRule", {productPriceListId: list.productPriceListId}).some(r => eligibleRule(r, c))
                ) {
                    selected = list
                    break
                }
            }
    }
    if (!selected) return {listModifierApplied: true}
    let result
    try {
        result = evaluate(selected, c)
    } catch (error) {
        // a person gives the price, and this one is only compared with it: the list says nothing of the product
        if (!c.priceEntered || !error.isNoBase) throw error
        ec.logger.warn("Price list " + selected.productPriceListId + " is not compared with an entered price: " + error.message)
        return {listModifierApplied: true}
    }
    if (!result) throw new Error("No eligible rule in price list " + selected.productPriceListId)
    step(c, {
        kind: "list-selected",
        sourceEntity: P + "ProductPriceList",
        sourceId: selected.productPriceListId,
        eligible: true,
        afterAmount: result.price,
        priceUomId: c.priceUomId
    })
    return Object.assign(result, {
        priceAvailable: true,
        priceSource: "price-list",
        priceTrace: c.priceTrace,
        listModifierApplied: true
    })
}
function finalize(p) {
    return {priceTrace: p.pricingContext?.traceAllowed ? p.priceTrace || [] : [], pricingContext: null, listModifierApplied: null}
}
function execute(op, p) {
    return {resolve, byType, applyList, finalize}[op](p)
}
;({
    execute,
    // impl-sales P16: the recurrence worker checks a base's agreement by the same rule at each occurrence
    agreementApplies
})
