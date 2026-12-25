// Finance setup that XML Actions do not express well: the readiness checks, posting mappings and their clone, and
// masked method identifiers. Only explicit business fields are accepted; credentials and services are absent. The
// preference, due term and payment method services are inline XML Actions in SetupServices.xml, which read
// preferenceFields from here.
// hemp: mr-mantle:process/ActivateAccounting
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/AccountingPolicy.js")
const {one, rows, find, map, call, pick, ms, hash} = lib
const {oneWith, masked: maskedNumber} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const C = "mantle.ledger.config.",
    PREF = C + "PartyAcctgPreference"
// PartyAcctgPreference's fields a save takes; the dated switches beside them are AccountingPolicy's and DocumentPolicy's
// (OrganizationPolicies.js policyFields), and those of other domains are SalesPolicy's and WarehousePolicy's (R42).
const preferenceFields = [
    "baseCurrencyUomId",
    "localCurrencyUomId",
    "fiscalYearStartMonth",
    "fiscalYearStartDay",
    "cogsMethodEnumId",
    "realTimeGlSummary",
    "settlementTermId",
    "invoiceSequenceEnumId",
    "invoiceIdPrefix",
    "orderSequenceEnumId",
    "orderIdPrefix",
    "glAccountCodeMask",
    "errorGlJournalId",
    "allowAccountingSelfApproval",
    "invoiceApprovalRequired",
    // payroll periods and tax classification (Marble's Accounting Preferences)
    "hourlyTimePeriodTypeId",
    "salaryTimePeriodTypeId",
    "taxClassificationEnumId",
    "taxFormEnumId",
    "employerClassEnumId",
    "payrollTaxFormEnumId"
]
const organizationPolicies = ec.resource.script("component://mr-mantle/service/mantle/ledger/OrganizationPolicies.js")
const policyFields = [...organizationPolicies.accountingFields, ...organizationPolicies.documentFields]
const configStore = ec.resource.script("component://mr-mantle/service/mantle/ledger/LedgerConfigStore.js")
const mappingEntity = descriptor => (descriptor[0].includes(".") ? descriptor[0] : C + descriptor[0])
const mappings = {
    assignment: [
        "mantle.ledger.account.GlAccountOrganization",
        ["glAccountId"],
        ["fromDate", "thruDate", "facilityRequired", "costCenterRequired"]
    ],
    type: ["GlAccountTypeDefault", ["glAccountTypeEnumId"], ["glAccountId"]],
    item: ["ItemTypeGlAccount", ["itemTypeEnumId", "direction"], ["glAccountId"]],
    invoice: ["InvoiceTypeTransType", ["invoiceTypeEnumId", "isPayable"], ["acctgTransTypeEnumId", "glAccountId"]],
    payment: ["PaymentTypeGlAccount", ["paymentTypeEnumId", "isPayable", "isApplied"], ["glAccountId"]],
    instrument: ["PaymentInstrumentGlAccount", ["paymentInstrumentEnumId", "isPayable"], ["glAccountId"]],
    asset: [
        "AssetTypeGlAccount",
        ["assetTypeGlAccountId"],
        [
            "assetTypeEnumId",
            "classEnumId",
            "assetId",
            "assetGlAccountId",
            "wipAssetGlAccountId",
            "receiptGlAccountId",
            "issuanceGlAccountId",
            "transferGlAccountId",
            "accDepreciationGlAccountId",
            "depreciationGlAccountId",
            "profitGlAccountId",
            "lossGlAccountId",
            "shrinkageGlAccountId",
            "foundGlAccountId",
            "scrapGlAccountId",
            "receiptTransTypeEnumId",
            "issuanceTransTypeEnumId"
        ]
    ],
    financialType: ["FinancialAccountTypeGlAccount", ["finAccountTypeId"], ["glAccountId"]],
    financialReason: ["FinancialAccountReasonGlAccount", ["reasonEnumId"], ["glAccountId"]],
    variance: ["VarianceReasonGlAccount", ["varianceReasonEnumId"], ["glAccountId"]],
    product: ["ProductGlAccount", ["productId", "glAccountTypeEnumId"], ["glAccountId", "contraGlAccountId"]],
    category: ["ProductCategoryGlAccount", ["productCategoryId", "glAccountTypeEnumId"], ["glAccountId", "contraGlAccountId"]],
    // AC-24 (impl-maintenance P9): the expense a part issued to maintenance work posts to, dated, by kind and facility
    maintenance: [
        "MaintenanceCostPolicy",
        ["maintenanceCostPolicyId"],
        ["maintenanceKindEnumId", "facilityId", "glAccountId", "fromDate", "thruDate"]
    ]
}
// The match tables with an id of their own (K2): their key fields above are the dimensions a row is found by, one row per
// combination, and the store and the clone find a row by them. An asset mapping (an id from the start) is one row per asset type,
// class and asset the same way.
const sequencedIds = {
    item: "itemTypeGlAccountId",
    invoice: "invoiceTypeTransTypeId",
    payment: "paymentTypeGlAccountId",
    instrument: "paymentInstrumentGlAccountId",
    variance: "varianceReasonGlAccountId",
    asset: "assetTypeGlAccountId"
}
const combinationFields = kind => (kind === "asset" ? ["assetTypeEnumId", "classEnumId", "assetId"] : mappings[kind][1])
// The organization's row of a combination (null when none), the first by id where older loads left two.
function combinationRow(entity, kind, organizationPartyId, values, forUpdate = false) {
    const fields = combinationFields(kind)
    const conditions = Object.fromEntries(fields.filter(f => values[f] != null && values[f] !== "").map(f => [f, values[f]]))
    return (
        Array.from(
            find(entity, Object.assign({organizationPartyId}, conditions)).forUpdate(forUpdate).orderBy(sequencedIds[kind]).list()
        ).find(row => fields.every(f => (row[f] ?? "") === (values[f] ?? ""))) || null
    )
}
// What each mapping kind is called on the screens.
const mappingLabels = {
    type: "Account types",
    item: "Invoice item types",
    invoice: "Invoice types",
    payment: "Payment types",
    instrument: "Payment instruments",
    asset: "Assets",
    financialType: "Financial account types",
    financialReason: "Financial account reasons",
    variance: "Inventory variance reasons",
    product: "Products",
    category: "Product categories",
    maintenance: "Maintenance expense"
}
// The readable key of a mapping row: enumeration descriptions, sides and directions in words, other ids as they are.
const keyWords = {
    direction: {I: "Incoming", O: "Outgoing", E: "Either direction"},
    isPayable: {Y: "Payable", N: "Receivable", E: "Payable or receivable"},
    isApplied: {Y: "Applied", N: "Unapplied", E: "Applied or not"}
}
function keyTexts(rows, keyFields) {
    const enumIds = rows.flatMap(row => keyFields.filter(field => field.endsWith("EnumId")).map(field => row[field]))
    const enums = enumIds.length
        ? Object.fromEntries(
              Array.from(
                  find("moqui.basic.Enumeration")
                      .condition("enumId", "in", [...new Set(enumIds.filter(Boolean))])
                      .list()
              ).map(row => [row.enumId, row.description || row.enumId])
          )
        : {}
    for (const row of rows)
        row.mappingKeyText = keyFields
            .map(field => keyWords[field]?.[row[field]] || enums[row[field]] || row[field] || "")
            .filter(Boolean)
            .join(" · ")
    return rows
}
function readiness(p) {
    const s = lib.scope(p),
        findings = []
    if (!s.organizationPartyId)
        return {
            findings: [
                {
                    code: "ORGANIZATION",
                    message: "Choose an organization to check accounting setup"
                }
            ]
        }
    const org = s.organizationPartyId
    // where the organization's accounting setup stands: not set up, being set up (a setup run not yet activated), active
    // (activated), or set up without a setup run
    const run = find("mantle.ledger.config.AccountingSetupRun", {organizationPartyId: org}).one()
    const setupStatus = run
        ? run.statusId === "AsrActivated"
            ? "active"
            : "inSetup"
        : lib.preference(org).organizationPartyId
          ? "configured"
          : "unconfigured"
    for (const [name, check] of [
        [
            "PREFERENCES",
            () => {
                const pref = lib.preference(org)
                if (!pref.baseCurrencyUomId) throw new Error("Choose a base currency")
                if (!pref.errorGlJournalId) throw new Error("Choose an error journal")
            }
        ],
        [
            "PERIODS",
            () => {
                if (!find("mantle.party.time.TimePeriod").condition("partyId", "in", lib.organizationChain(org)).count())
                    throw new Error("Generate fiscal periods")
            }
        ],
        [
            "CHART",
            () => {
                if (
                    !find("mantle.ledger.account.GlAccountOrganization")
                        .condition("organizationPartyId", "in", lib.organizationChain(org))
                        .count()
                )
                    throw new Error("Assign a chart of accounts")
            }
        ]
    ]) {
        try {
            check()
        } catch (error) {
            ec.logger.error("Accounting readiness " + name + ": " + error.message)
            findings.push({code: name, message: error.message})
        }
    }
    return {findings, setupStatus}
}
function mappingList(p) {
    const s = lib.scope(p, "admin"),
        mappingRows = [],
        missingMappings = []
    const kind = p.mappingKind || "type",
        descriptor = mappings[kind]
    if (!descriptor || !mappingLabels[kind]) throw new Error("Unknown posting mapping kind")
    // the kinds, and the key and account fields of the chosen one, for the screen's mapping form
    const kindOut = {
        mappingKind: kind,
        mappingKindOptions: Object.entries(mappingLabels).map(([key, label]) => ({key, label})),
        mappingKeyFields: descriptor[1],
        mappingFields: [...descriptor[1], ...descriptor[2]]
    }
    if (!s.organizationPartyId)
        return Object.assign(kindOut, {
            mappingRows,
            mappingRowsCount: 0,
            missingMappings,
            errorTransactions: []
        })
    const size = Math.max(1, Math.min(100, Number(p.pageSize || 25))),
        index = Math.max(0, Number(p.pageIndex || 0))
    const conditions = {organizationPartyId: s.organizationPartyId},
        entity = mappingEntity(descriptor)
    const mappingRowsCount = find(entity, conditions).count()
    for (const row of Array.from(
        find(entity, conditions)
            .orderBy(descriptor[1].join(","))
            .offset(index * size)
            .limit(size)
            .list()
    )) {
        const key = descriptor[1].map(f => row[f]).join(" / ")
        mappingRows.push(
            Object.assign(map(row), {
                mappingKind: kind,
                mappingKey: key,
                mappingToken: hash({kind, key})
            })
        )
    }
    keyTexts(mappingRows, descriptor[1])
    if (kind === "maintenance") maintenanceKeyTexts(mappingRows)
    const selectedMapping = p.mappingToken ? mappingRows.find(row => row.mappingToken === p.mappingToken) : null
    if (p.mappingToken && !selectedMapping) throw new Error("Mapping changed; select it again")
    for (const type of rows("moqui.basic.Enumeration", {
        enumTypeId: "GlAccountType"
    })) {
        const out = call("mantle.ledger.LedgerServices.get#DefaultGlAccountByType", {
            organizationPartyId: s.organizationPartyId,
            glAccountTypeEnumId: type.enumId
        })
        if (!out.glAccountId)
            missingMappings.push({
                mappingKind: "type",
                mappingKey: type.enumId,
                description: type.description
            })
    }
    for (const item of rows("moqui.basic.Enumeration", {
        enumTypeId: "ItemType"
    })) {
        for (const direction of ["I", "O"]) {
            const out = call("mantle.ledger.InvoiceAutoPostServices.get#InvoiceItemGlAccount", {
                organizationPartyId: s.organizationPartyId,
                itemTypeEnumId: item.enumId,
                direction
            })
            if (!out.glAccountId)
                missingMappings.push({
                    mappingKind: "item",
                    mappingKey: item.enumId + " / " + direction,
                    description:
                        item.description +
                        (direction === "I" ? ", incoming" : ", outgoing") +
                        " — default without a product override",
                    itemTypeEnumId: item.enumId,
                    direction
                })
        }
    }
    const errorId = lib.preference(s.organizationPartyId).errorGlJournalId
    const errorTransactions = errorId
        ? Array.from(
              find("mantle.ledger.transaction.AcctgTrans", {
                  organizationPartyId: s.organizationPartyId,
                  glJournalId: errorId,
                  isPosted: "N"
              })
                  .limit(100)
                  .list()
          ).map(map)
        : []
    return Object.assign(kindOut, {
        mappingRows,
        mappingRowsCount,
        mappingRowsPageIndex: index,
        mappingRowsPageSize: size,
        mappingRowsPageMaxIndex: Math.max(0, Math.ceil(mappingRowsCount / size) - 1),
        mappingRowsPageRangeLow: mappingRowsCount ? index * size + 1 : 0,
        mappingRowsPageRangeHigh: Math.min(mappingRowsCount, (index + 1) * size),
        selectedMapping,
        missingMappings,
        errorTransactions
    })
}
// AC-24: a maintenance expense row's key in words (its kind, facility and dates) and its checks: a maintenance kind or any, a
// facility of the organization or every facility, an account (checked with the others), from now unless dated, an end after it.
function maintenanceKeyTexts(rows) {
    for (const row of rows) {
        const kind = row.maintenanceKindEnumId ? one("moqui.basic.Enumeration", {enumId: row.maintenanceKindEnumId}) : null
        const facility = row.facilityId ? one("mantle.facility.Facility", {facilityId: row.facilityId}) : null
        row.mappingKeyText = [
            kind ? kind.description || kind.enumId : "Any maintenance",
            facility ? facility.facilityName || facility.facilityId : "Every facility",
            "from " + lib.dateText(row.fromDate) + (row.thruDate ? " to " + lib.dateText(row.thruDate) : "")
        ].join(" · ")
    }
}
function maintenanceMapping(organizationPartyId, values) {
    if (!values.glAccountId) throw new Error("Choose the expense account")
    if (
        values.maintenanceKindEnumId &&
        !oneWith("moqui.basic.Enumeration", {enumId: values.maintenanceKindEnumId}, {enumTypeId: "MaintenanceKind"})
    )
        throw new Error("Choose a maintenance kind")
    if (values.facilityId) {
        const owner = ec.resource
            .script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
            .facilityOrganization(values.facilityId)
        if (owner !== organizationPartyId) throw new Error("Facility is outside the mapping organization")
    }
    // never ended before now (impl-maintenance §2's dated rows, P9 review R3): issues already posted under a row keep it, and a
    // repost takes the same one; an end already stored is left as it is
    const stored = values.maintenanceCostPolicyId
        ? one("mantle.ledger.config.MaintenanceCostPolicy", {maintenanceCostPolicyId: values.maintenanceCostPolicyId})
        : null
    if (
        values.thruDate &&
        !(stored && ms(stored.thruDate) === ms(values.thruDate)) &&
        ms(values.thruDate) < ms(ec.user.nowTimestamp)
    )
        throw new Error("DATE_INVALID: A maintenance expense mapping ends no earlier than now")
    if (!values.fromDate) values.fromDate = ec.user.nowTimestamp
    if (values.thruDate && ms(values.thruDate) <= ms(values.fromDate)) throw new Error("A mapping's end must follow its start")
}
function storeMapping(p) {
    const s = lib.organization(p, "admin"),
        why = lib.reason(p),
        descriptor = mappings[p.mappingKind]
    if (!descriptor) throw new Error("Unknown posting mapping kind")
    const entity = mappingEntity(descriptor),
        values = Object.assign(pick(p.mapping || {}, [...descriptor[1], ...descriptor[2]]), {
            organizationPartyId: s.organizationPartyId
        })
    for (const key of descriptor[1])
        if (
            !values[key] &&
            !(p.mappingKind === "asset" && key === "assetTypeGlAccountId") &&
            !(p.mappingKind === "maintenance" && key === "maintenanceCostPolicyId")
        )
            throw new Error("Mapping requires " + key)
    for (const field of [...descriptor[1], ...descriptor[2]])
        if (field.endsWith("GlAccountId") || field === "glAccountId") {
            if (values[field]) {
                if (p.mappingKind === "assignment") {
                    const account = one("mantle.ledger.account.GlAccount", {
                        glAccountId: values[field]
                    })
                    if (!account || account.disallowPosting === "Y") throw new Error("Choose a posting account")
                    // as store#Assignment: an account assigned already goes on, one of another organization alone is not taken
                    lib.requireAssignableAccount(s, values[field])
                } else lib.account(s.organizationPartyId, values[field])
            }
        }
    if (p.mappingKind === "assignment") {
        if (values.fromDate && values.thruDate && ms(values.fromDate) >= ms(values.thruDate))
            throw new Error("Assignment end must follow start")
        for (const field of ["facilityRequired", "costCenterRequired"])
            if (values[field] != null && !["Y", "N"].includes(values[field]))
                throw new Error("Choose Enabled or Disabled for " + field)
    }
    if (p.mappingKind === "asset" && !values.assetTypeEnumId && !values.assetId)
        throw new Error("Choose an asset type or an owned asset")
    // an asset's receipt and issuance post as accounting transaction types of their own, when given
    for (const field of ["receiptTransTypeEnumId", "issuanceTransTypeEnumId"])
        if (values[field] && one("moqui.basic.Enumeration", {enumId: values[field]})?.enumTypeId !== "AcctgTransType")
            throw new Error("PREFERENCE_VALUE_INVALID: Choose an accounting transaction type for " + field)
    if (p.mappingKind === "maintenance") maintenanceMapping(s.organizationPartyId, values)
    if (values.partyId) lib.counterparty(values.partyId)
    if (values.assetId && one("mantle.product.asset.Asset", {assetId: values.assetId})?.ownerPartyId !== s.organizationPartyId)
        throw new Error("Asset is outside the mapping organization")
    if (values.productId) {
        const product = one("mantle.product.Product", {
            productId: values.productId
        })
        if (!product || !["_NA_", ...lib.organizationChain(s.organizationPartyId)].includes(product.ownerPartyId || "_NA_"))
            throw new Error("Product is outside the mapping organization")
    }
    if (values.productCategoryId) {
        const category = one("mantle.product.category.ProductCategory", {
            productCategoryId: values.productCategoryId
        })
        if (!category || !["_NA_", ...lib.organizationChain(s.organizationPartyId)].includes(category.ownerPartyId || "_NA_"))
            throw new Error("Category is outside the mapping organization")
    }
    find("mantle.party.Party", {partyId: s.organizationPartyId}).forNoKeyUpdate(true).one()
    const key = pick(values, ["organizationPartyId", ...descriptor[1]])
    const idField = sequencedIds[p.mappingKind]
    let old
    if (idField && p.mappingKind !== "asset") {
        // found by its dimensions under the organization lock, so a combination has one row
        old = combinationRow(entity, p.mappingKind, s.organizationPartyId, values, true)
        if (old) values[idField] = old[idField]
    } else old = descriptor[1].every(f => values[f]) ? find(entity, key).forUpdate(true).one() : null
    if (p.mappingKind === "asset") {
        // one row per asset type, class and asset: a new row of a combination saved before is refused, as is an edit onto one
        const same = combinationRow(entity, "asset", s.organizationPartyId, old ? Object.assign(map(old), values) : values, true)
        if (same && same.assetTypeGlAccountId !== old?.assetTypeGlAccountId)
            throw new Error("MAPPING_EXISTS: The organization already maps this asset type, class and asset")
    }
    if (old) lib.revision(old, p.lastUpdatedStamp)
    // a maintenance expense row is ended, not rewritten: an edit changes only its end
    if (old && p.mappingKind === "maintenance")
        for (const field of ["maintenanceKindEnumId", "facilityId", "glAccountId", "fromDate"])
            if (
                Object.hasOwn(values, field) &&
                String(values[field] ?? "") !== String(old[field] ?? "") &&
                !(field === "fromDate" && ms(values[field]) === ms(old[field]))
            )
                throw new Error("End this maintenance expense mapping and add a new one to change its " + field)
    lib.audit(Object.keys(values), why)
    // a new maintenance expense row keeps the reason it started for; an end is the audit log's (createdByUserId, on create)
    if (!old && p.mappingKind === "maintenance") values.changeReason = why
    if (p.mappingKind === "category") categoryConflict(s.organizationPartyId, values)
    // a new row of a match table through its one writer, which refuses a second row of the combination (LedgerConfigStore.js)
    if (!old && configStore.tableOf(entity)) configStore.create(entity, values)
    else call((old ? "update#" : "create#") + entity, values)
    return {complete: true}
}
// A category mapping refused at save (CATEGORY_MAPPING_CONFLICT) when a product in the category now is also in another category of
// the organization mapped for the same account type to other accounts: posting would find the two of one rank and refuse
// (LedgerConfigRank.js). A product put into both later is refused at posting, the save cannot know of it.
function categoryConflict(organizationPartyId, values) {
    const CATEGORY = "mantle.ledger.config.ProductCategoryGlAccount",
        MEMBER = "mantle.product.category.ProductCategoryMember"
    const answer = row => JSON.stringify([row.glAccountId || null, row.contraGlAccountId || null])
    const others = rows(CATEGORY, {organizationPartyId, glAccountTypeEnumId: values.glAccountTypeEnumId}).filter(
        row => row.productCategoryId !== values.productCategoryId && answer(row) !== answer(values)
    )
    if (!others.length) return
    const members = Array.from(
        find(MEMBER, {productCategoryId: values.productCategoryId})
            .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
            .selectField("productId")
            .limit(5000)
            .list()
    ).map(row => row.productId)
    for (let start = 0; start < members.length; start += 500)
        for (const other of others) {
            const both = Array.from(
                find(MEMBER, {productCategoryId: other.productCategoryId})
                    .condition("productId", "in", members.slice(start, start + 500))
                    .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
                    .limit(1)
                    .list()
            )[0]
            if (both)
                throw new Error(
                    "CATEGORY_MAPPING_CONFLICT: Product " +
                        both.productId +
                        " is also in category " +
                        other.productCategoryId +
                        ", which maps this account type to other accounts"
                )
        }
}
// The destination takes the source's posting mappings and, with them, the chart assignments of their accounts: the caller
// administers the accounting of both organizations, so an account of the source alone is meant to become the destination's too.
function clone(p) {
    const sourceAccess = lib.scope({}, "admin"),
        source = p.sourceOrganizationPartyId
    if (!source || !sourceAccess.organizationPartyIds.includes(source)) throw new Error("Source organization is not available")
    const target = lib.organization(p, "admin").organizationPartyId
    if (source === target) throw new Error("Choose different source and destination organizations")
    for (const id of [source, target].sort()) find("mantle.party.Party", {partyId: id}).forNoKeyUpdate(true).one()
    const kinds = p.mappingKinds || Object.keys(mappings),
        copies = [],
        conflicts = []
    const sourcePref = one(PREF, {organizationPartyId: source}),
        targetPref = one(PREF, {organizationPartyId: target})
    if (!sourcePref) throw new Error("Source accounting preferences are unavailable")
    // what only a holder of ACCOUNTING_SELF_APPROVAL changes stays as it is for the destination without one, and is said
    const mayRaise = organizationPolicies.mayRaise(),
        kept = []
    if (targetPref) conflicts.push({kind: "preferences", key: target})
    else {
        const values = Object.assign(
            pick(
                map(sourcePref),
                preferenceFields.filter(f => f !== "errorGlJournalId")
            ),
            {organizationPartyId: target}
        )
        if (!mayRaise && values.allowAccountingSelfApproval === "Y" && lib.preference(target).allowAccountingSelfApproval !== "Y") {
            values.allowAccountingSelfApproval = "N"
            kept.push({
                kind: "allowAccountingSelfApproval",
                key: "N",
                reason: "Self approval stays off: ACCOUNTING_SELF_APPROVAL is required to turn it on"
            })
        }
        copies.push({entity: PREF, values})
    }
    // the dated switches in effect for the source: the destination's first row of each kind, when it has none of its own
    for (const [kind, policy] of Object.entries(organizationPolicies.kinds)) {
        const sourceRow = organizationPolicies.rowOf(kind, source).row
        if (!sourceRow) continue
        if (rows(policy.entity, {organizationPartyId: target}).length) conflicts.push({kind: kind + "Policy", key: target})
        else
            copies.push({
                entity: policy.entity,
                values: Object.assign(pick(map(sourceRow), [...policy.flags, ...policy.values]), {
                    organizationPartyId: target
                })
            })
    }
    // the amount above which a payment needs a second person, inherited until the destination has a preference of its own: kept
    // where the row that governs it then (its own, else the copy of the source's) has a higher one or none
    let keptAmount = null
    if (!targetPref && !mayRaise) {
        const inherited = organizationPolicies.accounting(target).paymentApprovalAmount,
            {entity} = organizationPolicies.kinds.accounting,
            copy = copies.find(row => row.entity === entity),
            governing = copy ? copy.values : rows(entity, {organizationPartyId: target}).find(row => lib.active(row))
        if (organizationPolicies.raises(inherited, governing?.paymentApprovalAmount)) {
            if (copy) copy.values.paymentApprovalAmount = inherited
            else keptAmount = inherited
            kept.push({
                kind: "paymentApprovalAmount",
                key: String(inherited),
                reason:
                    "The amount above which a payment needs approval stays " +
                    String(inherited) +
                    ": ACCOUNTING_SELF_APPROVAL is required to raise or remove it"
            })
        }
    }
    // and in the destination's own rows from now on, against what it would have inherited then
    const keptLater = targetPref ? [] : organizationPolicies.laterRaises(target)
    for (const {fromDate, amount} of keptLater)
        kept.push({
            kind: "paymentApprovalAmount",
            key: String(amount),
            reason:
                "The amount above which a payment needs approval is " +
                String(amount) +
                " from " +
                lib.calendarDateText(fromDate) +
                " too: ACCOUNTING_SELF_APPROVAL is required to raise or remove it"
        })
    conflicts.push(...kept)
    for (const kind of kinds) {
        const descriptor = mappings[kind]
        if (!descriptor) throw new Error("Unknown posting mapping kind")
        for (const row of rows(mappingEntity(descriptor), {
            organizationPartyId: source
        })) {
            if (kind === "asset" && row.assetId) continue
            // a facility is its organization's: a maintenance expense row of one is not copied
            if (kind === "maintenance" && row.facilityId) continue
            const values = Object.assign(pick(map(row), [...descriptor[1], ...descriptor[2]]), {organizationPartyId: target})
            // A source-specific product, category or account must also be usable by the destination.
            // Name incompatible rows in the preview and leave the remaining independent mappings available.
            try {
                for (const field of descriptor[2])
                    if (field.endsWith("GlAccountId") || field === "glAccountId") {
                        if (values[field]) lib.account(target, values[field])
                    }
                const owners = ["_NA_", ...lib.organizationChain(target)]
                for (const [field, entity] of [
                    ["productId", "mantle.product.Product"],
                    ["productCategoryId", "mantle.product.category.ProductCategory"]
                ]) {
                    const mapped = values[field] && one(entity, {[field]: values[field]})
                    if (values[field] && !(mapped && owners.includes(mapped.ownerPartyId || "_NA_")))
                        throw new Error("Mapping record is outside the destination organization")
                }
            } catch (error) {
                conflicts.push({
                    kind,
                    key: descriptor[1].map(field => row[field]).join(" / "),
                    reason: error.message
                })
                continue
            }
            // a maintenance expense row is the destination's own when one of its kind and facility starts at the same time (its
            // id is the source's, which names no row of the destination)
            const old = sequencedIds[kind]
                ? combinationRow(mappingEntity(descriptor), kind, target, values)
                : kind === "maintenance"
                  ? rows(mappingEntity(descriptor), {organizationPartyId: target}).find(
                        other =>
                            (other.maintenanceKindEnumId ?? null) === (values.maintenanceKindEnumId ?? null) &&
                            (other.facilityId ?? null) === (values.facilityId ?? null) &&
                            ms(other.fromDate) === ms(values.fromDate)
                    ) || null
                  : one(mappingEntity(descriptor), pick(values, ["organizationPartyId", ...descriptor[1]]))
            if (old)
                conflicts.push({
                    kind,
                    key: descriptor[1].map(f => row[f]).join(" / ")
                })
            else {
                // the copy has an id of its own, never the source's
                if (sequencedIds[kind]) delete values[sequencedIds[kind]]
                if (kind === "maintenance") delete values.maintenanceCostPolicyId
                copies.push({entity: mappingEntity(descriptor), values})
            }
        }
    }
    if (
        !targetPref &&
        find("mantle.ledger.transaction.AcctgTrans", {
            organizationPartyId: target,
            isPosted: "Y"
        }).count()
    ) {
        const effective = lib.preference(target)
        if (
            ["baseCurrencyUomId", "cogsMethodEnumId", "fiscalYearStartMonth", "fiscalYearStartDay"].some(
                field => String(sourcePref[field] ?? "") !== String(effective[field] ?? "")
            )
        ) {
            if (p.apply === true)
                throw new Error("Posted history requires a migration before cloning a different accounting basis")
            conflicts.push({
                kind: "postedHistory",
                key: target,
                reason: "Accounting basis requires migration"
            })
        }
    }
    const inputHash = hash({
        source: map(sourcePref),
        target: targetPref ? map(targetPref) : null,
        copies,
        conflicts
    })
    if (p.apply === true) {
        lib.reason(p)
        if (p.inputHash !== inputHash) throw new Error("Clone inputs changed; preview again")
        // Conflicting destination configuration is preserved; the result names every skipped key.
        for (const copy of copies) {
            if (copy.entity === PREF)
                copy.values.errorGlJournalId = call("mantle.ledger.LedgerServices.create#GlJournal", {
                    organizationPartyId: target,
                    glJournalName: "Error journal",
                    glJournalTypeEnumId: "GLJRNL_ERROR"
                }).glJournalId
            // a dated switch row (AccountingPolicy, DocumentPolicy) starts now; a maintenance expense row keeps its own dates,
            // and each new row carries the clone's reason
            const switchEntities = Object.values(organizationPolicies.kinds).map(kind => kind.entity)
            if (switchEntities.includes(copy.entity))
                Object.assign(copy.values, {fromDate: ec.user.nowTimestamp, changeReason: lib.reason(p)})
            else if (copy.entity === mappingEntity(mappings.maintenance)) copy.values.changeReason = lib.reason(p)
            if (configStore.tableOf(copy.entity)) configStore.create(copy.entity, copy.values)
            else call("create#" + copy.entity, copy.values)
        }
        // with no copied row to carry it: on the destination's own row, or its first one
        if (keptAmount != null)
            organizationPolicies.store("accounting", target, {paymentApprovalAmount: keptAmount}, lib.reason(p))
        organizationPolicies.keepLaterAmounts(target, keptLater, lib.reason(p))
        if (kept.length) ec.message.addMessage(kept.map(row => row.reason).join(". ") + ".", "warning")
    }
    return {
        inputHash,
        conflicts,
        copyCount: copies.length,
        complete: p.apply === true
    }
}
// Masked identifiers of payment methods by id: a bank account or card number masked (EntityLib.js). Each number is
// read alone, so one that will not decrypt is named and the others go on.
function maskedIdentifiers(p) {
    const masked = {}
    for (const paymentMethodId of Array.from(p.paymentMethodIds || [])) {
        for (const [entity, field] of [
            ["BankAccount", "accountNumber"],
            ["CreditCard", "cardNumber"]
        ]) {
            try {
                const row = one("mantle.account.method." + entity, {paymentMethodId})
                if (row?.[field]) masked[paymentMethodId] = maskedNumber(row[field])
            } catch (error) {
                ec.logger.error("Masked method " + paymentMethodId + ": " + error.message)
                masked[paymentMethodId] = "Identifier unavailable"
            }
        }
    }
    return {maskedIdentifiers: masked}
}
const operations = {readiness, mappingList, storeMapping, clone, maskedIdentifiers}
;({
    mappings,
    preferenceFields,
    policyFields,
    execute: (op, p) => {
        if (!operations[op]) throw new Error("Unknown accounting setup operation " + op)
        return operations[op](p)
    }
})
