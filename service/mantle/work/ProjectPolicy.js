// An organization's Projects settings (plans/archive/Data-Model-Review.md M4, section 12 #29, fault B7): the ProjectPolicy row in
// effect, each setting a group of typed columns, in place of eight PartySettings that held JSON objects in 255
// characters. A setting keeps its name (ProjWorkItemTypes, ProjTimesheetPolicy, ProjWorkTypes, ProjBillingDefaults,
// ProjRepositoryDefaults, ProjConventions, ProjIntake, ProjPublicForm) and the keys its object had, which the services
// read and write as before, and which a project falls back on: its WorkEffortSetting type names it (optionValue,
// enumCode), and its ProjectProfile has the column of the same name (profileDefaults).
// Called through ec.resource.script(...).execute(op, parameters), with authorization off for its own reads and writes:
// - setting {organizationPartyId, settingTypeId}: {setting, settingValue}, the object and its JSON, both null when the
//   organization has not set it.
// - profileDefaults {organizationPartyId}: {defaults}, the organization's values of the columns a ProjectProfile has too.
// - organizationsWith {settingTypeId, organizationPartyIdList}: {organizationPartyIdList}, the organizations (of the
//   list, when one is given) that have set it.
// - store {organizationPartyId, settingTypeId, setting or settingValue (its JSON), changeReason}: the setting replaced
//   by the object's keys (a key it lacks is cleared), the others kept; the row in effect is ended and the next one
//   started, under a lock of the organization's Party row. Out: settingValue. An unknown setting or key is refused.

const POLICY = "mantle.work.effort.ProjectPolicy"
const TYPE = "mantle.work.effort.ProjectWorkItemType"
// what ProjWorkItemTypes has by type, each a map of its own in the setting
const BY_TYPE = {icons: "iconName", templates: "descriptionTemplate"}

// each setting's keys: [column, kind]; a kind is how the value is kept and given back (list: comma text; yn: Y or N;
// bool: Y or N kept, true or false given; int, number; text)
const SETTINGS = {
    ProjWorkItemTypes: {offered: ["workItemTypesOffered", "list"]},
    ProjTimesheetPolicy: {
        ws: ["timesheetWeekStart", "int"],
        ap: ["timesheetApprovers", "text"],
        lk: ["timesheetLock", "yn"],
        ri: ["timesheetNeedItem", "yn"],
        rc: ["timesheetNeedComment", "yn"],
        mh: ["timesheetMinHours", "number"],
        fu: ["timesheetFuture", "yn"],
        dh: ["timesheetDayHours", "number"],
        wd: ["timesheetWorkDays", "text"],
        rd: ["timesheetRemindDay", "int"],
        rh: ["timesheetRemindHour", "int"],
        rq: ["timesheetRequired", "yn"]
    },
    ProjWorkTypes: {offered: ["workTypesOffered", "list"]},
    ProjBillingDefaults: {
        billingBasis: ["billingBasis", "text"],
        invoiceGrouping: ["invoiceGrouping", "text"],
        timeDetail: ["billingTimeDetail", "bool"],
        shareHours: ["billingShareHours", "bool"],
        settlementTermId: ["settlementTermId", "text"],
        workerInvoicing: ["workerInvoicing", "text"]
    },
    ProjRepositoryDefaults: {
        storage: ["repositoryStorage", "text"],
        branch: ["repositoryBranch", "text"],
        mergeMethod: ["repositoryMergeMethod", "text"],
        protectDefault: ["repositoryProtectDefault", "yn"],
        requireMergeRequest: ["repositoryRequireMergeRequest", "yn"],
        approvals: ["repositoryApprovals", "int"],
        dismissStale: ["repositoryDismissStale", "yn"]
    },
    ProjConventions: {
        keywordComplete: ["keywordComplete", "yn"],
        commitTime: ["commitTime", "yn"],
        commitWorkType: ["commitWorkTypeEnumId", "text"],
        branchPattern: ["branchPattern", "text"],
        mergeRequestMoves: ["mergeRequestMoves", "yn"]
    },
    ProjIntake: {
        offered: ["intakeTypesOffered", "list"],
        triaged: ["intakeTypesTriaged", "list"],
        defaultType: ["intakeDefaultType", "text"],
        triagePartyId: ["intakeTriagePartyId", "text"]
    },
    ProjPublicForm: {
        captcha: ["publicFormCaptcha", "yn"],
        files: ["publicFormFiles", "yn"],
        maxFiles: ["publicFormMaxFiles", "int"],
        maxMb: ["publicFormMaxMb", "int"],
        confirm: ["publicFormConfirm", "yn"]
    }
}
const COLUMNS = Object.values(SETTINGS).flatMap(keys => Object.values(keys).map(([column]) => column))

function sys(run) {
    const wasDisabled = ec.artifactExecution.disableAuthz()
    try {
        return run()
    } finally {
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
    }
}
const {blank} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
function keysOf(settingTypeId) {
    const keys = SETTINGS[settingTypeId]
    if (!keys) throw new Error("Not a Projects setting: " + settingTypeId)
    return keys
}

/** The policy row of an organization in effect now, or null. */
function inEffect(organizationPartyId) {
    return (
        Array.from(
            ec.entity
                .find(POLICY)
                .condition("organizationPartyId", organizationPartyId)
                .conditionDate("fromDate", "thruDate", null)
                .orderBy("-fromDate")
                .limit(1)
                .list()
        )[0] || null
    )
}

/** The value a column holds as the setting's key gives it. */
function given(value, kind) {
    if (value == null || value === "") return null
    if (kind === "bool") return value === "Y"
    // a number-decimal column reads as a decimal, which converts by its text
    if (kind === "int" || kind === "number") return Number(String(value))
    return String(value)
}
/** The value a key's value is kept as; undefined when it is not one. */
function kept(value, kind) {
    if (value == null || value === "") return null
    if (kind === "bool" || kind === "yn") return value === true || value === "Y" || value === "true" ? "Y" : "N"
    if (kind === "int") return Number.isInteger(Number(String(value))) ? Number(String(value)) : undefined
    if (kind === "number") return Number.isFinite(Number(String(value))) ? Number(String(value)) : undefined
    if (kind === "list")
        return (Array.isArray(value) ? value : String(value).split(","))
            .map(part => String(part).trim())
            .filter(part => part)
            .join(",")
    return String(value)
}

function settingOf(row, organizationPartyId, settingTypeId) {
    const keys = keysOf(settingTypeId)
    const out = {}
    let set = false
    for (const [key, [column, kind]] of Object.entries(keys)) {
        const value = row ? given(row[column], kind) : null
        if (value == null) continue
        out[key] = value
        set = true
    }
    if (settingTypeId === "ProjWorkItemTypes") {
        const rows = Array.from(ec.entity.find(TYPE).condition("organizationPartyId", organizationPartyId).list())
        for (const [key, column] of Object.entries(BY_TYPE)) {
            const chosen = rows.filter(row => !blank(row[column])).map(row => [row.workItemTypeEnumId, row[column]])
            if (!chosen.length) continue
            out[key] = Object.fromEntries(chosen)
            set = true
        }
    }
    return set ? out : null
}

function setting(p) {
    if (blank(p.organizationPartyId)) return {setting: null, settingValue: null}
    return sys(() => {
        const found = settingOf(inEffect(p.organizationPartyId), p.organizationPartyId, p.settingTypeId)
        return {setting: found, settingValue: found ? JSON.stringify(found) : null}
    })
}

// the columns of ProjectPolicy a project's ProjectProfile may have its own value of
const PROFILE_COLUMNS = ["workItemTypesOffered", "intakeTypesOffered", "intakeDefaultType", "intakeTriagePartyId"]
function profileDefaults(p) {
    const row = blank(p.organizationPartyId) ? null : sys(() => inEffect(p.organizationPartyId))
    return {defaults: Object.fromEntries(PROFILE_COLUMNS.filter(name => row && !blank(row[name])).map(name => [name, row[name]]))}
}

function organizationsWith(p) {
    const keys = keysOf(p.settingTypeId)
    return sys(() => {
        let find = ec.entity.find(POLICY).conditionDate("fromDate", "thruDate", null)
        if (p.organizationPartyIdList != null) {
            const ids = Array.from(p.organizationPartyIdList).filter(id => !blank(id))
            if (!ids.length) return {organizationPartyIdList: []}
            find = find.condition("organizationPartyId", "in", ids)
        }
        const out = new Set()
        for (const row of find.list())
            if (Object.values(keys).some(([column]) => !blank(row[column]))) out.add(row.organizationPartyId)
        if (p.settingTypeId === "ProjWorkItemTypes")
            for (const {organizationPartyId} of ec.entity.find(TYPE).list())
                if (p.organizationPartyIdList == null || Array.from(p.organizationPartyIdList).includes(organizationPartyId))
                    out.add(organizationPartyId)
        return {organizationPartyIdList: Array.from(out)}
    })
}

function store(p) {
    const keys = keysOf(p.settingTypeId)
    if (blank(p.organizationPartyId)) throw new Error("The organization is required to keep a Projects setting")
    let value = p.setting
    if (value == null && !blank(p.settingValue)) value = JSON.parse(String(p.settingValue))
    if (value == null || typeof value !== "object" || Array.isArray(value)) throw new Error("A Projects setting is an object")
    const values = {}
    for (const [key, raw] of Object.entries(value)) {
        if (BY_TYPE[key] && p.settingTypeId === "ProjWorkItemTypes") continue
        if (!keys[key]) throw new Error(`${key} is not a key of ${p.settingTypeId}`)
        const [column, kind] = keys[key]
        const stored = kept(raw, kind)
        if (stored === undefined) throw new Error(`${key} of ${p.settingTypeId} is not a ${kind}`)
        values[column] = stored
    }
    return sys(() => {
        const organizationPartyId = p.organizationPartyId
        // one change of an organization's settings at a time: the next starts from what the last one left
        ec.entity.find("mantle.party.Party").condition("partyId", organizationPartyId).forUpdate(true).one()
        const now = ec.user.nowTimestamp
        const current = inEffect(organizationPartyId)
        const next = ec.entity.makeValue(POLICY)
        const fields = {organizationPartyId, fromDate: now, changeReason: p.changeReason || null}
        for (const column of COLUMNS) fields[column] = current ? current[column] ?? null : null
        for (const [column] of Object.values(keys)) fields[column] = values[column] ?? null
        if (current) {
            current.thruDate = now
            current.update()
        }
        next.setFields(fields, true, null, null)
        next.setSequencedIdPrimary()
        next.create()
        // the icons and templates are the setting's too: those it names, no others
        if (p.settingTypeId === "ProjWorkItemTypes") {
            ec.entity.find(TYPE).condition("organizationPartyId", organizationPartyId).deleteAll()
            const byType = {}
            for (const [key, column] of Object.entries(BY_TYPE))
                for (const [workItemTypeEnumId, chosen] of Object.entries(value[key] || {}))
                    if (!blank(chosen)) (byType[workItemTypeEnumId] ??= {})[column] = String(chosen)
            for (const [workItemTypeEnumId, columns] of Object.entries(byType)) {
                const row = ec.entity.makeValue(TYPE)
                row.setFields({organizationPartyId, workItemTypeEnumId, ...columns}, true, null, null)
                row.create()
            }
        }
        const found = settingOf(next, organizationPartyId, p.settingTypeId)
        return {settingValue: found ? JSON.stringify(found) : null}
    })
}

const operations = {setting, profileDefaults, organizationsWith, store}

function execute(op, parameters) {
    if (!operations[op]) throw new Error("Unknown Projects policy operation " + op)
    return operations[op](parameters || {}) || {}
}

;({execute})
