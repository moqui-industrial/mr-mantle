// Dated pricing policies. Role associations carry counterparties; audit rows carry changes.
const periods = ec.resource.script("component://mr-mantle/service/mantle/product/SettingPeriods.js")
const P = "mantle.product.",
    L = P + "ProductPriceList",
    R = P + "ProductPriceRule",
    A = P + "ProductPriceListParty",
    S = P + "ProductPricingSetting"
const find = (name, where = {}) => ec.entity.find(name).condition(where).disableAuthz()
const one = (name, where) => find(name, where).one()
const rows = (name, where) => Array.from(find(name, where).list())
const map = r => (r?.getMap ? r.getMap() : Object.assign({}, r))
const ms = v => (v == null || v === "" ? null : Number.isFinite(Number(String(v))) ? Number(String(v)) : Date.parse(String(v)))
const {active: at, rowInEffect, denied, endRow} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const iso = v => new Date(ms(v)).toISOString()
const call = (name, params = {}) => {
    const out = ec.service.sync().name(name).parameters(params).disableAuthz().call() || {}
    if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
    return out
}
// The services keep the former parameter and answer names (priceListId, priceRuleId, defaultPriceListId); the rows are named
// for their entities (K3): input gives a request the rows' names, answer gives a row the former ones beside its own.
const renamed = {priceListId: "productPriceListId", priceRuleId: "productPriceRuleId", defaultPriceListId: "defaultProductPriceListId"}
const input = p =>
    Object.assign(
        {},
        p,
        Object.fromEntries(
            Object.entries(renamed)
                .filter(([old]) => Object.keys(p).includes(old) && p[old] != null)
                .map(([old, field]) => [field, p[old]])
        )
    )
const answer = r => {
    const m = map(r)
    for (const [old, field] of Object.entries(renamed)) if (field in m) m[old] = m[field]
    return m
}
const pick = (p, fields) =>
    Object.fromEntries(fields.filter(k => Object.keys(p).includes(k)).map(k => [k, p[k] === "" ? null : p[k]]))
const listFields =
    "listName,organizationPartyId,direction,pricePurposeEnumId,priceUomId,productStoreId,agreementId,agreementItemSeqId,partyClassificationId,geoId,priority,state,fromDate,thruDate,changeReason".split(
        ","
    )
const ruleFields =
    "productPriceListId,sequenceNum,selector,productId,productCategoryId,productFeatureId,partyClassificationId,geoId,minQuantity,maxQuantity,quantityUomId,fromDate,thruDate,baseType,basePriceTypeEnumId,basePriceListId,fixedPrice,percentChange,amountChange,roundingIncrement,minimumPrice,maximumPrice,changeReason".split(
        ","
    )
const settingFields =
    "defaultProductPriceListId,defaultCurrencyUomId,defaultPurposeEnumId,roundingIncrement,allowedPurposeIds,changeReason".split(",")
const has = permission => ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js").has(permission)
function scope() {
    return call(P + "ProductServices.get#CatalogOwnerScope")
}
function guard(r, write = false) {
    const s = scope(),
        group = r.direction === "purchase" ? "SUPPLIER_PRICE_" : "PRICE_"
    if (
        !ec.user.userId ||
        (!s.systemAdmin &&
            (!s.ownerPartyIds.includes(r.organizationPartyId) ||
                !(write ? has(group + "EDIT") : has(group + "VIEW") || has(group + "EDIT"))))
    )
        throw new Error("Price list is not available in your direction and organization")
    return s
}
function party(id, s) {
    const p = one("mantle.party.Party", {partyId: id})
    if (
        !p ||
        (p.privateOwnerUserId && p.privateOwnerUserId !== ec.user.userId) ||
        (!s.systemAdmin && !s.ownerPartyIds.includes(p.ownerPartyId) && !s.organizationPartyIds.includes(id))
    )
        throw new Error("Price-list party is not available")
    return p
}
function getList(id, write = false) {
    const r = one(L, {productPriceListId: id})
    if (!r) throw new Error("Price list is not available")
    const s = guard(r, write)
    for (const role of rows(A, {productPriceListId: id})) party(role.partyId, s)
    return r
}
function audit(fields, reason) {
    ec.context.putAll(Object.fromEntries(fields.map(k => [k + "_changeReason", reason])))
}
function interval(r) {
    if (
        !Number.isFinite(ms(r.fromDate)) ||
        (r.thruDate && (!Number.isFinite(ms(r.thruDate)) || ms(r.thruDate) <= ms(r.fromDate)))
    )
        throw new Error("Choose a valid effective interval")
}
function reason(p) {
    if (!String(p.changeReason || "").trim()) throw new Error("Give a reason for the policy change")
}
function lock() {
    find("moqui.basic.EnumerationType", {enumTypeId: "ProductPriceType"}).forUpdate(true).one()
}
function assertStamp(old, p) {
    if (p.expectedLastUpdatedStamp && ms(old.lastUpdatedStamp) !== ms(p.expectedLastUpdatedStamp))
        throw new Error("Policy changed; reload before saving")
}
function validateList(r) {
    const s = guard(r, true)
    interval(r)
    if (!String(r.listName || "").trim() || !["sales", "purchase"].includes(r.direction))
        throw new Error("Choose a name and sales or purchase direction")
    if (!one("mantle.party.PartyRole", {partyId: r.organizationPartyId, roleTypeId: "OrgInternal"}))
        throw new Error("Choose an internal organization")
    if (one("moqui.basic.Uom", {uomId: r.priceUomId})?.uomTypeEnumId !== "UT_CURRENCY_MEASURE")
        throw new Error("Choose a currency")
    const setting = rowInEffect(rows(S, {organizationPartyId: r.organizationPartyId}), r.fromDate)
    if (
        setting?.allowedPurposeIds &&
        r.pricePurposeEnumId &&
        !String(setting.allowedPurposeIds).split(",").includes(r.pricePurposeEnumId)
    )
        throw new Error("Purpose is not permitted by the dated pricing policy")
    if (
        r.pricePurposeEnumId &&
        one("moqui.basic.Enumeration", {enumId: r.pricePurposeEnumId})?.enumTypeId !== "ProductPricePurpose"
    )
        throw new Error("Choose a price purpose")
    if (
        r.productStoreId &&
        one(P + "store.ProductStore", {productStoreId: r.productStoreId})?.organizationPartyId !== r.organizationPartyId
    )
        throw new Error("Store belongs to another organization")
    if (r.agreementId) {
        const agreement = one("mantle.party.agreement.Agreement", {agreementId: r.agreementId})
        if (!agreement || agreement.organizationPartyId !== r.organizationPartyId)
            throw new Error("Agreement belongs to another organization")
        if (agreement.otherPartyId) party(agreement.otherPartyId, s)
    }
    if (
        r.agreementItemSeqId &&
        (!r.agreementId ||
            !one("mantle.party.agreement.AgreementItem", {agreementId: r.agreementId, agreementItemSeqId: r.agreementItemSeqId}))
    )
        throw new Error("Choose the agreement item")
    if (r.geoId && !one("moqui.basic.Geo", {geoId: r.geoId})) throw new Error("Choose a geography")
    if (r.partyClassificationId && !one("mantle.party.PartyClassification", {partyClassificationId: r.partyClassificationId}))
        throw new Error("Choose a party classification")
    return s
}
function parties(id) {
    return rows(A, {productPriceListId: id})
}
function listInfo(r, date) {
    const result = answer(r)
    result.parties = parties(r.productPriceListId).map(answer)
    result.effective = at(r, date) && r.state === "published"
    return result
}
function findLists(p) {
    const date = p.asOfDate || ec.user.nowTimestamp,
        out = []
    for (const r of rows(L)) {
        try {
            getList(r.productPriceListId)
            if (
                (p.organizationPartyId && r.organizationPartyId !== p.organizationPartyId) ||
                (p.direction && r.direction !== p.direction) ||
                (p.priceUomId && r.priceUomId !== p.priceUomId) ||
                (p.pricePurposeEnumId && r.pricePurposeEnumId !== p.pricePurposeEnumId) ||
                (p.state && r.state !== p.state) ||
                (!p.includeHistory && !at(r, date))
            )
                continue
            out.push(listInfo(r, date))
        } catch (e) {
            /* Inaccessible policies never enter the projection. */
        }
    }
    out.sort(
        (a, b) => Number(a.priority || 0) - Number(b.priority || 0) || String(a.priceListId).localeCompare(String(b.priceListId))
    )
    return {priceListRows: out}
}
function findRules(p) {
    const list = getList(p.priceListId),
        date = p.asOfDate || ec.user.nowTimestamp
    return {
        priceList: listInfo(list, date),
        priceRuleRows: rows(R, {productPriceListId: p.priceListId})
            .filter(r => p.includeHistory || at(r, date))
            .sort(
                (a, b) =>
                    Number(a.sequenceNum) - Number(b.sequenceNum) ||
                    String(a.productPriceRuleId).localeCompare(String(b.productPriceRuleId))
            )
            .map(answer)
    }
}
// The parties are part of a list's version: once it is published, change them by a successor list. Only a party merge moves
// them in place, to the surviving party (PartyPeriodMerge.js). A write with no user is the system's (a data load).
function guardParty({productPriceListId, partyId}, creating) {
    if (creating && one("mantle.party.Party", {partyId})?.mergedToPartyId) denied("PARTY_UNAVAILABLE", "Choose an available party")
    if (!ec.user.userId || ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js").merging()) return
    const state = one(L, {productPriceListId})?.state
    if (state === "published")
        denied("PRICE_LIST_PUBLISHED", "Make a successor of this price list to change its parties")
}
function storeRoles(id, p, list, s) {
    audit(["partyId", "roleTypeId"], p.changeReason)
    for (const [field, role] of [
        ["vendorPartyId", "Vendor"],
        ["customerPartyId", "Customer"]
    ])
        if (p[field]) {
            party(p[field], s)
            if (
                (list.direction === "sales" && role === "Vendor" && p[field] !== list.organizationPartyId) ||
                (list.direction === "purchase" && role === "Customer" && p[field] !== list.organizationPartyId)
            )
                throw new Error("The internal pricing party must match the list organization")
            if (
                list.direction === "purchase" &&
                role === "Vendor" &&
                !one("mantle.party.PartyRole", {partyId: p[field], roleTypeId: "Supplier"})
            )
                throw new Error("Choose a supplier")
            call("create#" + A, {
                productPriceListId: id,
                partyId: p[field],
                roleTypeId: role,
                changeReason: p.changeReason
            })
        }
}
function storeList(p) {
    lock()
    reason(p)
    const old = p.priceListId ? getList(p.priceListId, true) : null,
        source = old || (p.cloneFromPriceListId ? getList(p.cloneFromPriceListId) : null)
    if (old) assertStamp(old, p)
    const data = Object.assign(
        {direction: "sales", priority: 100, fromDate: ec.user.nowTimestamp, state: "draft"},
        source ? map(source) : {},
        pick(p, listFields),
        {state: "draft"}
    )
    if (!data.fromDate) data.fromDate = ec.user.nowTimestamp
    const s = validateList(data)
    audit(listFields, p.changeReason)
    // A changed policy receives a new dated identity, retaining prior transaction references.
    if (old) {
        if (["organizationPartyId", "direction", "priceUomId"].some(k => data[k] !== old[k]))
            throw new Error("Create a separate list for another organization, direction or currency")
        const date = ms(p.fromDate || new Date(Math.max(ms(ec.user.nowTimestamp), ms(old.fromDate) + 1)))
        if (date <= ms(old.fromDate) || (ms(old.thruDate) != null && date >= ms(old.thruDate)))
            throw new Error("Successor must start within and after the prior interval start")
        data.fromDate = iso(date)
        endRow(L, {productPriceListId: old.productPriceListId}, data.fromDate, p.changeReason)
    }
    const saved = call("create#" + L, pick(data, listFields)),
        id = saved.productPriceListId
    if (source) {
        for (const r of rows(R, {productPriceListId: source.productPriceListId}).filter(r => at(r, data.fromDate)))
            call(
                "create#" + R,
                Object.assign(pick(map(r), ruleFields), {
                    productPriceListId: id,
                    fromDate: data.fromDate,
                    thruDate: data.thruDate,
                    changeReason: p.changeReason
                })
            )
        const prior = Object.fromEntries(
            parties(source.productPriceListId).map(r => [
                r.roleTypeId === "Vendor" ? "vendorPartyId" : "customerPartyId",
                r.partyId
            ])
        )
        storeRoles(id, Object.assign(prior, p), data, s)
    } else storeRoles(id, p, data, s)
    return {priceListId: id}
}
function cycle(listId, baseId, from, thru, path = []) {
    if (from >= thru) return
    if (baseId === listId || path.includes(baseId)) throw new Error("Price-list base cycle")
    const base = getList(baseId),
        start = Math.max(from, ms(base.fromDate) ?? -Infinity),
        end = Math.min(thru, ms(base.thruDate) ?? Infinity)
    for (const rule of rows(R, {productPriceListId: baseId}).filter(r => r.baseType === "list"))
        cycle(
            listId,
            rule.basePriceListId,
            Math.max(start, ms(rule.fromDate) ?? -Infinity),
            Math.min(end, ms(rule.thruDate) ?? Infinity),
            path.concat(baseId)
        )
}
function validateRule(r, ignoreId) {
    const list = getList(r.productPriceListId, true)
    interval(r)
    if (!Number.isInteger(Number(r.sequenceNum)) || Number(r.sequenceNum) < 0)
        throw new Error("Choose a nonnegative integer sequence")
    if (!["all", "product", "category", "feature"].includes(r.selector)) throw new Error("Choose a rule selector")
    const selectorField = {product: "productId", category: "productCategoryId", feature: "productFeatureId"}[r.selector],
        selectorEntity = {
            product: P + "Product",
            category: P + "category.ProductCategory",
            feature: P + "feature.ProductFeature"
        }[r.selector]
    if (selectorField) {
        const selected = one(selectorEntity, {[selectorField]: r[selectorField]}),
            s = scope()
        if (!selected || (!s.systemAdmin && !s.ownerPartyIds.includes(selected.ownerPartyId)))
            throw new Error("Rule selector is not available")
    }
    if (
        toDecimal(r.minQuantity || 0).compare(0) < 0 ||
        (r.maxQuantity != null && toDecimal(r.maxQuantity).compare(r.minQuantity || 0) <= 0)
    )
        throw new Error("Maximum quantity must be above the minimum")
    if (r.quantityUomId) {
        const u = one("moqui.basic.Uom", {uomId: r.quantityUomId})
        if (
            !u ||
            u.uomTypeEnumId === "UT_CURRENCY_MEASURE" ||
            (u.uomTypeEnumId === "UT_OTHER_MEASURE" && !["OTH_ea", "OTH_ct", "OTH_pp"].includes(r.quantityUomId))
        )
            throw new Error("Choose a dimensional quantity unit, not a product pack")
    }
    if (!["typed", "fixed", "list", "standard"].includes(r.baseType)) throw new Error("Choose a rule base")
    if (r.baseType === "standard") {
        if (list.direction !== "sales") throw new Error("Standard estimates are a sales-price base")
        if (!ec.resource.script("component://mr-mantle/service/mantle/product/CostPolicy.js").capabilities().read)
            throw new Error("Cost-read authority is required to author a standard-estimate rule")
    }
    if (
        r.baseType === "typed" &&
        (!r.basePriceTypeEnumId ||
            one("moqui.basic.Enumeration", {enumId: r.basePriceTypeEnumId})?.enumTypeId !== "ProductPriceType")
    )
        throw new Error("Choose a typed base price")
    if (r.basePriceTypeEnumId === "PptAverage")
        throw new Error("Valuation cost is not a sales-price base; use an approved standard estimate")
    if (r.baseType === "fixed" && (r.fixedPrice == null || toDecimal(r.fixedPrice).compare(0) < 0))
        throw new Error("Choose a nonnegative fixed price")
    if (r.baseType === "list") {
        const base = getList(r.basePriceListId)
        if (base.direction !== list.direction || base.organizationPartyId !== list.organizationPartyId)
            throw new Error("Base list belongs to another direction or organization")
        cycle(r.productPriceListId, r.basePriceListId, ms(r.fromDate), ms(r.thruDate) ?? Infinity)
    }
    if (r.roundingIncrement != null && toDecimal(r.roundingIncrement).compare(0) <= 0)
        throw new Error("Rounding increment must be positive")
    for (const field of ["minimumPrice", "maximumPrice"])
        if (r[field] != null && toDecimal(r[field]).compare(0) < 0) throw new Error("Price bounds cannot be negative")
    if (r.minimumPrice != null && r.maximumPrice != null && toDecimal(r.minimumPrice).compare(r.maximumPrice) > 0)
        throw new Error("Minimum price exceeds maximum")
    if (r.geoId && !one("moqui.basic.Geo", {geoId: r.geoId})) throw new Error("Choose a geography")
    if (r.partyClassificationId && !one("mantle.party.PartyClassification", {partyClassificationId: r.partyClassificationId}))
        throw new Error("Choose a party classification")
    for (const other of rows(R, {productPriceListId: r.productPriceListId, sequenceNum: r.sequenceNum}))
        if (
            other.productPriceRuleId !== ignoreId &&
            Math.max(ms(other.fromDate) ?? -Infinity, ms(r.fromDate)) <
                Math.min(ms(other.thruDate) ?? Infinity, ms(r.thruDate) ?? Infinity)
        )
            throw new Error("Another rule has this effective sequence")
}
function storeRule(p) {
    lock()
    reason(p)
    const old = p.priceRuleId ? one(R, {productPriceRuleId: p.priceRuleId}) : null
    if (p.priceRuleId && !old) throw new Error("Rule is not available")
    if (old) {
        getList(old.productPriceListId, true)
        assertStamp(old, p)
        // the list as either name gives it (the parameter, or the field the entity's parameters also take)
        const listId = input(p).productPriceListId
        if (listId && listId !== old.productPriceListId) throw new Error("Rule belongs to another list")
    }
    const data = Object.assign(
        {
            selector: "all",
            minQuantity: 0,
            sequenceNum: 10,
            baseType: "typed",
            basePriceTypeEnumId: "PptCurrent",
            fromDate: ec.user.nowTimestamp
        },
        old ? map(old) : {},
        pick(input(p), ruleFields)
    )
    if (old) {
        const date = ms(p.fromDate || new Date(Math.max(ms(ec.user.nowTimestamp), ms(old.fromDate) + 1)))
        if (
            date < ms(old.fromDate) ||
            (date === ms(old.fromDate) && getList(old.productPriceListId).state !== "draft") ||
            (ms(old.thruDate) != null && date >= ms(old.thruDate))
        )
            throw new Error("New rule must start after and within the old rule interval")
        data.fromDate = iso(date)
    }
    if (!data.fromDate) data.fromDate = ec.user.nowTimestamp
    if (data.roundingIncrement == null) {
        const list = getList(data.productPriceListId, true),
            setting = rowInEffect(rows(S, {organizationPartyId: list.organizationPartyId}), data.fromDate)
        if (setting?.roundingIncrement != null) data.roundingIncrement = setting.roundingIncrement
    }
    validateRule(data, old?.productPriceRuleId)
    audit(ruleFields, p.changeReason)
    if (old) endRow(R, {productPriceRuleId: old.productPriceRuleId}, data.fromDate, p.changeReason)
    return answer(call("create#" + R, pick(data, ruleFields)))
}
function publication(p) {
    const list = getList(p.priceListId),
        rules = rows(R, {productPriceListId: p.priceListId})
            .sort((a, b) => String(a.productPriceRuleId).localeCompare(String(b.productPriceRuleId)))
            .map(answer),
        roles = rows(A, {productPriceListId: p.priceListId})
            .sort(
                (a, b) =>
                    String(a.partyId).localeCompare(String(b.partyId)) ||
                    String(a.roleTypeId).localeCompare(String(b.roleTypeId))
            )
            .map(map)
    return {
        priceList: listInfo(list, p.asOfDate || ec.user.nowTimestamp),
        priceRuleRows: rules,
        publicationToken: ec.user.singleUseCodeHash(JSON.stringify([map(list), rules, roles]))
    }
}
function publish(p) {
    lock()
    getList(p.priceListId, true)
    reason(p)
    const state = publication(p)
    if (!p.publicationToken || p.publicationToken !== state.publicationToken)
        throw new Error("Review the exact current list scope and rules before publishing")
    if (!state.priceRuleRows.length) throw new Error("Add at least one rule")
    for (const r of state.priceRuleRows.filter(r => !r.thruDate || ms(r.thruDate) > ms(r.fromDate)))
        validateRule(r, r.productPriceRuleId)
    audit(["state", "changeReason"], p.changeReason)
    call("update#" + L, {productPriceListId: p.priceListId, state: "published", changeReason: p.changeReason})
    // the publication as a marker on the organization's time series, after the commit (BusinessEvents.js)
    ec.resource
        .script("component://mr-mantle/service/mantle/party/BusinessEvents.js")
        .register("PriceListPublished", p.priceListId)
    return {priceListId: p.priceListId}
}
function retire(p) {
    lock()
    const list = getList(p.priceListId, true)
    reason(p)
    const date = ms(p.thruDate || ec.user.nowTimestamp)
    if (date <= ms(list.fromDate) || date < ms(ec.user.nowTimestamp))
        throw new Error("Choose an end now or later after the list starts")
    audit(["state", "thruDate", "changeReason"], p.changeReason)
    endRow(L, {productPriceListId: p.priceListId}, iso(date), p.changeReason)
    return {priceListId: p.priceListId}
}
function settings(p) {
    const s = scope(),
        org = p.organizationPartyId || s.activeOrganizationPartyId || s.organizationPartyIds[0]
    if (!s.systemAdmin && !(has("PRODUCT_CATALOG_ADMIN") && s.ownerPartyIds.includes(org)))
        guard({
            organizationPartyId: org,
            direction: has("SUPPLIER_PRICE_VIEW") || has("SUPPLIER_PRICE_EDIT") ? "purchase" : "sales"
        })
    const date = p.asOfDate || ec.user.nowTimestamp,
        schedule = rows(S, {organizationPartyId: org}),
        r = rowInEffect(schedule, date)
    return {
        organizationPartyId: org,
        ...periods.tokens(schedule, "productPricingSettingId", r),
        fromDate: r?.fromDate,
        settings: r
            ? answer(r)
            : {
                  defaultCurrencyUomId: "USD",
                  defaultPurposeEnumId: "PppPurchase",
                  roundingIncrement: null,
                  allowedPurposeIds: "PppPurchase,PppRecurring,PppUsage,PppComponent"
              }
    }
}
function storeSettings(p) {
    const s = scope(),
        org = p.organizationPartyId
    if (!s.systemAdmin && (!has("PRODUCT_CATALOG_ADMIN") || !s.ownerPartyIds.includes(org)))
        throw new Error("Catalog administrator authority in the organization is required")
    lock()
    reason(p)
    find("mantle.party.Party", {partyId: org}).forNoKeyUpdate(true).one()
    const now = ms(ec.user.nowTimestamp),
        schedule = rows(S, {organizationPartyId: org}),
        old = rowInEffect(schedule, now)
    periods.check(periods.tokens(schedule, "productPricingSettingId", old), p, "productPricingSettingId", "Pricing settings")
    const data = Object.assign({}, old ? map(old) : {}, pick(input(p), settingFields)),
        date = p.fromDate || now
    if (!one("mantle.party.PartyRole", {partyId: org, roleTypeId: "OrgInternal"}) || !Number.isFinite(ms(date)) || ms(date) < now)
        throw new Error("Choose an internal organization and an effective date now or later")
    if (schedule.some(r => ms(r.fromDate) > now && at(r, r.fromDate)))
        throw new Error("A future pricing policy is already scheduled")
    if (old && ms(date) <= ms(old.fromDate)) throw new Error("New settings must start after the current row")
    if (one("moqui.basic.Uom", {uomId: data.defaultCurrencyUomId})?.uomTypeEnumId !== "UT_CURRENCY_MEASURE")
        throw new Error("Choose a default currency")
    const allowed = String(data.allowedPurposeIds || "")
        .split(",")
        .map(v => v.trim())
        .filter(Boolean)
    if (
        !allowed.length ||
        allowed.some(enumId => one("moqui.basic.Enumeration", {enumId})?.enumTypeId !== "ProductPricePurpose") ||
        !allowed.includes(data.defaultPurposeEnumId)
    )
        throw new Error("Choose permitted price purposes and a default among them")
    data.allowedPurposeIds = allowed.join(",")
    if (data.roundingIncrement != null && toDecimal(data.roundingIncrement).compare(0) <= 0)
        throw new Error("Rounding increment must be positive")
    if (data.defaultProductPriceListId) {
        const list = one(L, {productPriceListId: data.defaultProductPriceListId})
        if (!list || list.organizationPartyId !== org || list.direction !== "sales")
            throw new Error("Default list must be a sales list in this organization")
        for (const role of rows(A, {productPriceListId: list.productPriceListId})) party(role.partyId, s)
    }
    audit([...settingFields, "fromDate", "thruDate"], p.changeReason)
    if (old && (!old.thruDate || ms(old.thruDate) > ms(date)))
        call("update#" + S, {
            productPricingSettingId: old.productPricingSettingId,
            thruDate: iso(date)
        })
    const thruDate = old?.thruDate && ms(old.thruDate) > ms(date) ? old.thruDate : null
    call("create#" + S, Object.assign(pick(data, settingFields), {organizationPartyId: org, fromDate: iso(date), thruDate}))
    return settings({organizationPartyId: org, asOfDate: date})
}
function execute(op, p) {
    return {findLists, findRules, storeList, storeRule, publication, publish, retire, settings, storeSettings}[op](p)
}
;({execute, getList, guard, guardParty, scope, parties, party, at, ms, has})
