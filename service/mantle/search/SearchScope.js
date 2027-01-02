// What limits a search of the mantle index for the user, shared by the universal search (UniversalSearchServices.xml
// search#Universal) and Marble's general search (GeneralServices.xml search#MantleFiltered): the organization fields of each
// document type, the user's organization limit, and the clauses that show a type's records under it. CC0 plus patent grant.

// what shows a record of each document type under an organization limit: org fields holding one of the user's
// organizations, user fields holding the user's party, and party fields holding either; a type that is not here
// shows nothing, and null is not limited. thru names, for a field of a child list, the list's thru date: only a current
// row counts (the date empty or later than now), so a party whose time on a record ended no longer finds it by that row
const partyRowThru = {"parties.partyId": "parties.partyThruDate"}
const scopes = {
    MantleParty: {org: ["ownerPartyId"]},
    MantleProduct: {org: ["ownerPartyId"]},
    MantleFacility: {org: ["ownerPartyId"]},
    MantleAsset: {org: ["ownerPartyId"]},
    MantleOrder: {org: ["parts.vendorPartyId", "parts.customerPartyId"]},
    MantleInvoice: {org: ["fromPartyId", "toPartyId", "overrideOrgPartyId"]},
    MantlePayment: {org: ["fromPartyId", "toPartyId", "overrideOrgPartyId"]},
    MantleAcctgTrans: {org: ["organizationPartyId"]},
    MantleGlAccount: {org: ["organizationPartyIds"]},
    MantleShipment: {org: ["fromPartyId", "toPartyId", "overrideOrgPartyId"]},
    MantleProject: {party: ["ownerPartyId", "parties.partyId"], thru: partyRowThru},
    MantleTask: {party: ["ownerPartyId", "parties.partyId"], thru: partyRowThru},
    MantleEvent: {party: ["ownerPartyId", "parties.partyId"], thru: partyRowThru},
    MantleRequest: {org: ["organizationPartyId"], user: ["filedByPartyId"], party: ["parties.partyId"], thru: partyRowThru},
    MantleCommunicationEvent: {user: ["fromPartyId", "toPartyId", "parties.partyId"]},
    MantleWikiPage: null
}
// a type's scope: its row of the table, {} (shows nothing under a limit) for a type not in it
const scopeOf = type => (Object.prototype.hasOwnProperty.call(scopes, type) ? scopes[type] : {})

// Applications can define their own membership filter sets. An active-only binding may not
// apply when the user has no selection, or has selected an organization in another application.
function memberScope(sets) {
    return sets.has("MANTLE_USER_ORG") || (sets.size > 0 && ec.entity.find("moqui.security.EntityFilterSet")
        .condition("entityFilterSetId", "in", Array.from(sets)).condition("organizationScope", "Member")
        .disableAuthz().count() > 0)
}

// the user's organization limit, as get#RecordLinkInfo has it: every filter set on a party find is looked at (an
// authorization may carry MANTLE_PRIVATE_CONTACT and others beside the organization set); the organizations, or null for
// none
function organizationLimit() {
    if (ec.user.context.filterOrgIds === undefined)
        ec.service.sync().name("mantle.party.PartyServices.setup#UserOrganizationInfo").call()
    const filterSetIds = () =>
        new Set(Array.from(ec.artifactExecution.getFindFiltersForUser("mantle.party.Party") || []).map(filter => filter.entityFilterSetId))
    const activeOrgId = ec.user.context.activeOrgId || null
    const filterOrgIds = Array.from(ec.user.context.filterOrgIds || [])
    let filterSets = filterSetIds()
    if (memberScope(filterSets)) return filterOrgIds
    if (filterSets.has("MANTLE_ACTIVE_ORG")) return activeOrgId ? [activeOrgId] : filterOrgIds
    if (activeOrgId) return null
    // MANTLE_ACTIVE_ORG applies only with an active organization (its applyCond): whether the authorization names it is
    // asked with one in the user context for the moment
    const hadActive = "activeOrgId" in ec.user.context
    const oldActive = ec.user.context.activeOrgId
    ec.user.context.activeOrgId = "_NA_"
    try {
        filterSets = filterSetIds()
    } finally {
        if (hadActive) ec.user.context.activeOrgId = oldActive ?? null
        else delete ec.user.context.activeOrgId
    }
    return filterSets.has("MANTLE_ACTIVE_ORG") ? filterOrgIds : null
}

// The organizations a find of entityName is held to now by the user's organization filters, for the trusted filter of an index
// search that stands in for that find (a party or product lookup); null for none. What a filter reads (its filterMap) says so,
// not the id of its set, which an app names itself (Marble's MARBLE_USER_ORG), and every filter is looked at, as the sets come
// in no order (SEC-DAT-86, SET-UI-015). filterOrgIds not set is no organization, never every one. A filter of the active
// organization counts only with one chosen: with none an administrator's search has no limit, as their finds have none
// (organizationLimit above answers their own organizations there).
function findOrganizations(entityName) {
    const maps = Array.from(ec.artifactExecution.getFindFiltersForUser(entityName) || []).map(filter =>
        String(filter.filterMap ?? "")
    )
    if (maps.some(map => /\bfilterOrgIds\b/.test(map))) return Array.from(ec.user.context.filterOrgIds || [])
    const activeOrgId = ec.user.context.activeOrgId
    return activeOrgId && maps.some(map => /\bactiveOrgId\b/.test(map)) ? [activeOrgId] : null
}

// a scope field's clause, held to the current rows of its child list when the scope names the list's thru date (thru):
// one row has both the value and a thru date that is empty or later than now (the user's now, as the finds of these
// rows have it; the index holds the date as a time, compared by epoch millis)
function currentRowClause(scope, name, clause) {
    const thruName = scope.thru?.[name]
    if (!thruName) return clause
    const current = {
        bool: {
            any: [
                {field: {name: thruName, op: "exists", negate: true}},
                {field: {name: thruName, op: "range", gt: Number(ec.user.nowTimestamp)}}
            ]
        }
    }
    return {child: {path: name.slice(0, name.lastIndexOf(".")), query: {bool: {all: [clause, current]}}}}
}

// the clauses that show a type's records under the limit, any one of them; none leaves the type out. extraClauses: more
// alternatives the caller has (the mailboxes the user reads, for a communication event)
function scopeClauses(type, scope, orgIds, userPartyId, extraClauses = []) {
    const orgValues = ["MantleParty", "MantleProduct"].includes(type) ? orgIds.concat(["_NA_"]) : orgIds
    const partyValues = userPartyId ? orgIds.concat([userPartyId]) : orgIds
    const any = []
    const add = (name, field) => any.push(currentRowClause(scope, name, {field: Object.assign({name}, field)}))
    if (orgValues.length) for (const name of scope.org || []) add(name, {op: "in", values: orgValues})
    if (userPartyId) for (const name of scope.user || []) add(name, {op: "eq", value: userPartyId})
    if (partyValues.length) for (const name of scope.party || []) add(name, {op: "in", values: partyValues})
    // a product with no owner is every organization's, as one of _NA_ is (FacilityScope.js ownsProduct)
    if (type === "MantleProduct") any.push({field: {name: "ownerPartyId", op: "exists", negate: true}})
    return any.concat(extraClauses)
}

// The clauses that leave out the records of households the request is not in (party/Households.js), for a search under no
// organization limit: by the type's organization fields, or the owner's, and that of a task or an event. A project's is not in its document:
// the read of each hit drops it, and the types of work count by the page then (UniversalSearchServices.xml ruledTypes).
function householdClauses(type) {
    const {ids, foreign} = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
    const homes = ids().filter(foreign)
    const scope = scopeOf(type)
    if (!homes.length || !scope) return []
    const fields = (scope.org || [])
        .concat((scope.party || []).filter(name => name === "ownerPartyId"))
        .concat(["MantleTask", "MantleEvent"].includes(type) ? ["organizationPartyId"] : [])
    return fields.map(name => ({field: {name, op: "in", values: homes, negate: true}}))
}
// a party that is a personal contact (privateOwnerUserId) only for its owner, with or without a limit
function privateClause() {
    const notPrivate = {field: {name: "privateOwnerUserId", op: "exists", negate: true}}
    return ec.user.userId
        ? {bool: {any: [notPrivate, {field: {name: "privateOwnerUserId", op: "eq", value: ec.user.userId}}]}}
        : notPrivate
}

// The tasks of the ids kept from the user by a rule of their own, whichever project or organization they are in, as a Set: a
// protected People task, the task of a confidential Smithy issue, a maintenance work order outside the user's reach (hitHidden,
// and work/WorkAccess.js seenWork). Each rule reads the list once, and asks only the tasks it is about one by one.
function keptTasks(workEffortIds, userPartyId) {
    const ids = Array.from(new Set(workEffortIds))
    if (!ids.length) return new Set()
    const script = location => ec.resource.script("component://mr-mantle/service/mantle/" + location)
    const smithy = (name, parameters) =>
        ec.service.sync().name("mantle.smithy.SmithyIssueServices." + name).parameters(parameters).disableAuthz().call()
    const protectedIds = script("request/PeopleCases.js").protectedTaskIds(ids)
    const kept = new Set(protectedIds.length ? script("humanres/Checklists.js").hiddenTaskIds(protectedIds, userPartyId) : [])
    // of a list the confidential issues' tasks first (all of it when they are not answered), then check#TaskHidden decides
    const issues =
        ids.length > 1 ? smithy("get#HiddenTaskIds", {userId: ec.user.userId, workEffortIdList: ids})?.workEffortIdList : null
    for (const workEffortId of Array.from(issues || ids))
        if (smithy("check#TaskHidden", {workEffortId})?.hidden !== false) kept.add(workEffortId)
    for (const workEffortId of script("work/MaintenanceAccess.js").hiddenWork(ids, userPartyId)) kept.add(workEffortId)
    return kept
}

// Of the messages, those that are on a confidential case or are a support case's internal ones that the user does not read, as a Set.
function hiddenEventsOf(communicationEventIds) {
    const ids = Array.from(new Set(communicationEventIds))
    if (!ids.length) return new Set()
    const script = name => ec.resource.script("component://mr-mantle/service/mantle/request/" + name)
    const confidential = script("PeopleCases.js").caseEvents(ids)
    return new Set([...ids.filter(id => confidential[id]), ...script("CaseNotes.js").hiddenEventIds(ids)])
}

// Whether a hit's record is kept from the user inside their organizations, by the record's own rule as get#RecordLinkInfo
// has it: a confidential HR case and a message filed on one (PeopleCases.js), an internal message of a support case the user
// neither may open nor handles (CaseNotes.js), a person who is only an applicant the user does not recruit
// (Recruiting.js hiddenApplicants), a protected People task (Checklists.js hiddenTaskIds), the task of a
// confidential Smithy issue (check#TaskHidden), and a maintenance work order or request outside the user's Maintenance reach
// (MaintenanceAccess.js). current is the hit's primary entity row. search#Universal and Marble's search#MantleFiltered ask
// it of every hit (SEC-DAT-98), with hiddenEvents, the answer for all messages of their page (hiddenEventsOf).
function hitHidden(documentId, current, userPartyId, hiddenEvents = null) {
    if (!current) return true
    const script = location => ec.resource.script("component://mr-mantle/service/mantle/" + location)
    if (documentId === "MantleRequest") {
        if (current.requestTypeEnumId === "RqtHrCase") return true
        // Sharing the organization does not open a members-only project or a restricted queue.
        if (current.rootWorkEffortId || current.requestCategoryId) {
            const access = ec.service.sync().name("mantle.party.CommunicationServices.get#RecordLinkInfo")
                .parameters({recordEntityName: "mantle.request.Request", recordId: current.requestId, checkOnly: true}).call()
            if (access?.recordVisible !== true) return true
        }
    }
    if (
        documentId === "MantleCommunicationEvent" &&
        (hiddenEvents || hiddenEventsOf([current.communicationEventId])).has(current.communicationEventId)
    )
        return true
    if (
        documentId === "MantleParty" &&
        current.partyTypeEnumId === "PtyPerson" &&
        script("humanres/Recruiting.js").hiddenApplicants([current.partyId]).length
    )
        return true
    if (documentId === "MantleTask") {
        if (keptTasks([current.workEffortId], userPartyId).size) return true
        // a task the user may not name by the record's own rule: sharing the organization does not open a members-only
        // project's task, nor a restricted or confidential one to more than its parties and its project's managers; so no
        // count of a search tells that one matches (Big-Reviews1 small faults 2)
        const access = ec.service
            .sync()
            .name("mantle.party.CommunicationServices.get#RecordLinkInfo")
            .parameters({recordEntityName: "mantle.work.effort.WorkEffort", recordId: current.workEffortId, checkOnly: true})
            .call()
        if (access?.recordVisible !== true) return true
    }
    if (
        documentId === "MantleRequest" &&
        current.requestTypeEnumId === "RqtMaintenance" &&
        script("work/MaintenanceAccess.js").requestHidden(current, userPartyId)
    )
        return true
    return false
}
// Whether the user sees the request (MantleRequest) or the work effort (MantleTask) of an ID a caller names: the record's own
// rule, which holds it to the user's organizations, projects and parties (get#RecordLinkInfo), and what is hidden inside them
// (hitHidden, which alone is for a hit already found in the user's organizations).
const namedEntities = {
    MantleRequest: ["mantle.request.Request", "requestId"],
    MantleTask: ["mantle.work.effort.WorkEffort", "workEffortId"]
}
function recordSeen(documentId, recordId) {
    const [recordEntityName, key] = namedEntities[documentId]
    const row = ec.entity.find(recordEntityName).condition(key, recordId).disableAuthz().one()
    if (hitHidden(documentId, row, ec.user.userAccount?.partyId || null)) return false
    return (
        ec.service
            .sync()
            .name("mantle.party.CommunicationServices.get#RecordLinkInfo")
            .parameters({recordEntityName, recordId, checkOnly: true})
            .call()?.recordVisible === true
    )
}

// Whether a finance hit is kept from the user by its own read, as get#RecordLinkInfo has it: an invoice and a payment of their
// side (a receivable reader does not read a bill; InvoiceWorkflowLib.js readable, PaymentWorkflow.js paymentScope), and a ledger
// transaction of payroll origin only for a payroll reader (PayrollOrigin.js). memo: the invoice reads of one search.
// search#Universal and Marble's search#MantleFiltered ask it (IronStone Accounting P21, F431, F438; SEC-DAT-98).
function financeHidden(documentId, current, memo = {}) {
    if (!current) return true
    const account = "component://mr-mantle/service/mantle/account/"
    if (documentId === "MantleInvoice")
        return !ec.resource.script(account + "InvoiceWorkflowLib.js").readable(current.invoiceId, memo)
    if (documentId === "MantlePayment") {
        ec.message.pushErrors()
        try {
            ec.resource.script(account + "PaymentWorkflow.js").paymentScope({paymentId: current.paymentId})
            return ec.message.hasError()
        } catch (error) {
            return true
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    }
    if (documentId === "MantleAcctgTrans" && current.payrollOrigin === "Y")
        return !ec.resource.script(account + "PayrollOrigin.js").canRead()
    return false
}

// A search page with the hits the caller keeps: keep(doc) answers whether a hit stays. The count is the page's (what was
// skipped before it and what it keeps) unless the page holds the whole match, so a total never counts a hidden hit, and one
// more page is offered after a full page (SEC-DAT-98 review). out: search#DataDocuments' document list fields.
function keepPage(out, keep) {
    const before = Array.from(out.documentList || [])
    const pageIndex = Number(out.documentListPageIndex || 0)
    const pageSize = Number(out.documentListPageSize || before.length || 20)
    const total = Number(out.documentListCount || 0)
    const kept = before.filter(keep)
    const whole = pageIndex === 0 && before.length >= total
    const count = whole ? kept.length : pageIndex * pageSize + kept.length
    const rangeLow = kept.length ? pageIndex * pageSize + 1 : 0
    return {
        documentList: kept,
        documentListCount: count,
        documentListPageIndex: pageIndex,
        documentListPageSize: pageSize,
        documentListPageMaxIndex: whole || before.length < pageSize ? pageIndex : pageIndex + 1,
        documentListPageRangeLow: rangeLow,
        documentListPageRangeHigh: kept.length ? rangeLow + kept.length - 1 : 0
    }
}

// The trusted-filter clauses of the hide rules an indexed field can say, so a total and a short page count no such hit
// (SEC-DAT-82): a confidential HR case is never a hit. The rules that depend on the user and on records the index does not
// hold (a protected task's assignees, an applicant's recruiters, a maintenance request's reach) stay per hit (hitHidden).
function hideClauses(type) {
    if (type === "MantleRequest") return [{field: {name: "requestTypeEnumId", op: "eq", value: "RqtHrCase", negate: true}}]
    return []
}

// ===== amounts =====
// The indexed fields that hold amounts not every finder of a record is shown, each with the trusted clause of the documents it
// is shown of to the user, or null for none of them; a field the user reads in every document is not in it, and {} is no limit.
// An order's total goes by the side of the order (order/OrderAmounts.js), an invoice's totals by the side of the invoice
// (AccountingPolicy.js capabilities), and a product's prices, sales prices and suppliers' in one list which does not say whose
// each is, are for a reader of both (PriceResolver.js).
function withheldFields() {
    const has = permission => ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js").has(permission)
    let internalIds = null
    // the clause of a side: the party of it is an internal organization
    const ofSide = name => {
        internalIds ??= Array.from(
            ec.entity
                .find("mantle.party.PartyRole")
                .condition("roleTypeId", "OrgInternal")
                .selectField("partyId")
                .disableAuthz()
                .useCache(true)
                .list()
        ).map(row => row.partyId)
        return {field: {name, op: "in", values: internalIds}}
    }
    const out = {}
    const bySide = (names, ours, theirs, ourField, theirField) => {
        if (ours && theirs) return
        for (const name of names) out[name] = ours ? ofSide(ourField) : theirs ? ofSide(theirField) : null
    }
    const order = ec.resource.script("component://mr-mantle/service/mantle/order/OrderAmounts.js").sidesRead()
    bySide(["grandTotal"], order.sale, order.purchase, "parts.vendorPartyId", "parts.customerPartyId")
    const finance = ec.resource.script("component://mr-mantle/service/mantle/ledger/AccountingPolicy.js").capabilities()
    const books = finance.systemAdmin || finance.admin || finance.reportRead
    bySide(["invoiceTotal", "unpaidTotal"], books || finance.arRead, books || finance.apRead, "fromPartyId", "toPartyId")
    const salePrices = has("PRICE_VIEW") || has("PRICE_EDIT")
    const supplierPrices = has("SUPPLIER_PRICE_VIEW") || has("SUPPLIER_PRICE_EDIT")
    if (!salePrices || !supplierPrices) out.prices = null
    return out
}
// The withheld field a name is of, itself or as its child list ("prices.price"), or null.
const withheldName = (fields, name) => {
    const root = String(name ?? "")
        .replace(/^[+-]/, "")
        .split(".")[0]
    return Object.hasOwn(fields, root) ? root : null
}
// matches no document of any type
const noDocument = {field: {name: "_document", op: "eq", value: ""}}

// The caller's query (a query map, or a query string) held to what the user is shown (withheldFields): words match by the
// other fields alone, so that a number finds no order by its total, and a clause that names a withheld field matches only in
// the documents the field is shown of. Such a clause tests the value and does not score, so the order of the hits does not tell
// it either. A name with a wildcard names every field that fits it, so it matches nothing here.
function withhold(query, fields) {
    const names = Object.keys(fields)
    if (!names.length || query == null || query === "match_all") return query
    if (typeof query === "string") return withhold(ec.search.parseQuery(query), fields)
    const keys = Object.keys(query)
    // not a query: the search says so
    if (keys.length !== 1 || query[keys[0]] == null) return query
    const kind = keys[0]
    const body = query[kind]
    const held = (name, clause) => {
        if (/[*?]/.test(String(name))) return noDocument
        const field = withheldName(fields, name)
        return !field ? clause : fields[field] ? {bool: {all: [clause, fields[field]]}} : noDocument
    }
    const each = list => (list == null ? null : [].concat(list).map(item => withhold(item, fields)))
    if (kind === "lucene") return withhold(String(body), fields)
    if (kind === "bool") return {bool: {...body, all: each(body.all), any: each(body.any), none: each(body.none)}}
    if (kind === "boost") return {boost: {...body, query: withhold(body.query, fields)}}
    if (kind === "field") return held(body.name, query)
    if (kind === "child")
        return withheldName(fields, body.path) ? held(body.path, query) : {child: {...body, query: withhold(body.query, fields)}}
    if (!["text", "near", "fuzzy"].includes(kind)) return query
    // a fuzzy query with no fields is of the title
    if (body.fields == null && kind === "fuzzy") return query
    if (body.fields == null || body.fields === "all" || body.fields === "*") return {[kind]: {...body, fields: {not: names}}}
    if (body.fields.not) return {[kind]: {...body, fields: {not: names.concat(body.fields.not)}}}
    const asked = [].concat(body.fields)
    const others = asked.filter(name => held(name, true) === true)
    const any = others.length ? [{[kind]: {...body, fields: others}}] : []
    if (kind === "text") {
        const op = {prefix: "prefix", wildcard: "wildcard", contains: "wildcard"}[body.match] || "eq"
        const value = body.match === "contains" ? "*" + body.terms + "*" : body.terms
        for (const name of asked) if (withheldName(fields, name)) any.push(held(name, {field: {name, op, value}}))
    }
    return any.length === 1 ? any[0] : any.length ? {bool: {any}} : noDocument
}

// What a search answers the user of those amounts, asked once for a search (fields: what is withheld, withheldFields):
// withhold(query), heldSearch(asked) and shown(type, id, document).
function amountScope(fields = withheldFields()) {
    const names = Object.keys(fields)
    let orders = null
    // What a caller asks of search#DataDocuments ({queryString, query, nestedQueryMap, orderByFields, highlightFields}) held to
    // what the user is shown: the same map when nothing is withheld, else its query as one query map, found by words, and not
    // sorted or marked by a withheld field. Text that does not parse is left as it is: the search answers that it does not.
    function heldSearch(asked) {
        if (!names.length) return asked
        const all = []
        try {
            all.push(ec.search.parseQuery(asked.queryString))
            for (const [path, nested] of Object.entries(asked.nestedQueryMap || {})) {
                const inner = ec.search.elasticQuery(nested)
                all.push(path && path !== "null" ? {child: {path, query: inner}} : inner)
            }
        } catch (error) {
            return asked
        }
        if (asked.query) all.push(asked.query)
        const others = list => (list ? Array.from(list).filter(name => !withheldName(fields, name)) : null)
        return {
            ...asked,
            queryString: "*:*",
            query: withhold({bool: {all}}, fields),
            nestedQueryMap: null,
            orderByFields: others(asked.orderByFields),
            highlightFields: others(asked.highlightFields),
            retrieval: "lexical"
        }
    }
    // A document of the index as the user is shown it: an order without its total and currency when they are not shown to them
    // (order/OrderAmounts.js), an invoice without its totals when those of its side are withheld, a product without its prices when
    // those are.
    function shown(type, id, document) {
        const without = dropped => Object.fromEntries(Object.entries(document).filter(([name]) => !dropped.includes(name)))
        if (type === "MantleOrder" && document.grandTotal != null) {
            orders ??= ec.resource.script("component://mr-mantle/service/mantle/order/OrderAmounts.js").reader()
            if (!orders.shown(document.orderId || id)) return without(["grandTotal", "currencyUomId"])
        }
        if (type === "MantleInvoice" && Object.hasOwn(fields, "invoiceTotal")) {
            // the side they are shown of (ofSide), or none
            const side = fields.invoiceTotal?.field
            if (!side?.values.includes(document[side.name])) return without(["invoiceTotal", "unpaidTotal"])
        }
        return type === "MantleProduct" && Object.hasOwn(fields, "prices") ? without(["prices"]) : document
    }
    return {withhold: query => withhold(query, fields), heldSearch, shown}
}

;({
    scopes,
    scopeOf,
    memberScope,
    organizationLimit,
    findOrganizations,
    currentRowClause,
    scopeClauses,
    privateClause,
    keptTasks,
    hitHidden,
    hiddenEventsOf,
    recordSeen,
    financeHidden,
    keepPage,
    householdClauses,
    hideClauses,
    withhold,
    amountScope
})
