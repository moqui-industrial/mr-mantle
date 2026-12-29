// The custom fields of a work item (mr-moqui docs/data/Custom-Fields.md) for the user they are asked for: their definitions, and a
// value in words. A project's client contact is told of none, nor of a field's name, wherever they read of an item: such a field is
// the company's own. Whose values and changes a user sees else is the framework's rule.
//
// Not inert: who the user is counts at each call. Nothing is read while no field is defined.
const {blank, one, find} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const values = () => ec.resource.script("component://framework/service/org/moqui/impl/CustomFields.js")
const WORK = "mantle.work.effort.WorkEffort"
const PREFIX = "customFields."
const isCustom = name => String(name || "").startsWith(PREFIX)
// Whether there is any, seen or not.
const anyDefined = () => Array.from(ec.entity.getCustomFields(WORK, true)).length > 0
// Whether the user is told of any: not a project's client contact.
const tells = () => !ec.resource.script("component://mr-mantle/service/mantle/Access.js").projectClient()
// Those the user is told of, ended ones too, in the order they are shown.
function told() {
    const found = Array.from(ec.entity.getCustomFields(WORK))
    return found.length && tells() ? found : []
}
// The values of an item (its row) that the user is told of, by key, null for a field with none: for what goes to the browser, as the row
// has them all.
const toldValues = item => Object.fromEntries(told().map(({key}) => [key, item?.customFields?.[key] ?? null]))
const labelOf = field => ec.l10n.localize(field.label)
// A value in words, a stored one or one of the audit log.
const textOf = (field, value) =>
    ec.resource.script("component://mr-mantle/service/mantle/record/CustomFieldFind.js").wordsOf(field, value)
// Whether the field is one of an item of the type (purposeEnumId), or of any.
const isOfType = ({typeFieldName, recordTypes}, item) =>
    !typeFieldName || !recordTypes.length || Array.from(recordTypes).includes(item?.[typeFieldName])
/* Gives a task that was made without a form the defaults of its fields, seen or not; what a form would ask for is not asked. */
function setDefaults(workEffortId) {
    if (!Array.from(ec.entity.getCustomFields(WORK, true)).some(field => !field.ended && field.defaultValue != null)) return
    ec.service
        .sync()
        .name("org.moqui.impl.CustomFieldServices.store#CustomFieldValues")
        .parameters({entityName: WORK, primaryKey: {workEffortId}, values: {}, isCreate: true, skipRequired: true})
        .disableAuthz()
        .call()
}

// ===== from a file =====

/* The columns of a file that fill a custom field, {column, field}: a column that is taken by no field of the item itself (columnMapping of
 * read#WorkItemRows), whose heading is the field's label or key, or customFields.key. Of those the user may change, on the screen at
 * place or, with none, on any. */
function columnsOf({columnList, columnMapping}, place) {
    const taken = new Set(Object.values(columnMapping || {}))
    const here = told().filter(
        ({ended, mayChange, screens}) => !ended && mayChange && (!place || !screens.length || Array.from(screens).includes(place))
    )
    const plain = text => String(text).trim().toLowerCase()
    const found = []
    for (const {columnName: column} of here.length ? Array.from(columnList || []) : []) {
        const heading = plain(column)
        const field = here.find(one => [one.label, labelOf(one), one.key, one.name].some(name => plain(name) === heading))
        if (field && !taken.has(column) && !found.some(other => other.field === field)) found.push({column, field})
    }
    return found
}
// A cell as a value of the field: an option by its label too, a user by the full name, and either as an export of the list has it, a user
// or party with the ID before the name.
function given(field, cell) {
    const text = String(cell).trim()
    const optionOf = word => {
        const same = option =>
            [option.value, option.label, ec.l10n.localize(option.label)].some(
                name => String(name).toLowerCase() === word.toLowerCase()
            )
        return Array.from(field.options).find(same)?.value
    }
    // a label may have a comma of its own: the longest one that there is
    const optionsOf = parts => {
        for (let size = parts.length; size > 0; size--) {
            const value = optionOf(parts.slice(0, size).join(",").trim())
            if (value !== undefined) return [value, ...(size < parts.length ? optionsOf(parts.slice(size)) : [])]
        }
        return [parts[0].trim(), ...(parts.length > 1 ? optionsOf(parts.slice(1)) : [])]
    }
    if (field.type === "CftYesNo")
        return ["Yes", "No"].find(word => ec.l10n.localize(word).toLowerCase() === text.toLowerCase()) || text
    if (field.type === "CftChoice") return optionOf(text) ?? text
    if (field.type === "CftChoices") return optionsOf(text.split(","))
    if (field.type !== "CftUser" && field.type !== "CftParty") return text
    const USER = "moqui.security.UserAccount"
    const named =
        one(USER, {userId: text}) || one(USER, {username: text}) || Array.from(find(USER, {userFullName: text}).limit(2).list())
    const user = named.length === undefined ? named : named.length === 1 ? named[0] : null
    const [, id] = /^(\S+): /.exec(text) || []
    return (field.type === "CftUser" ? user?.userId : user?.partyId) || id || text
}
/* What a row of a file gives: {values (by key), problems, warnings}. An empty cell says nothing, nor does one that has the value of the
 * item there is (now, its custom fields) as an export writes it, which may round it. A value that is none of its field is a problem of the
 * row, and a field for other types than the row's is left out with a warning. */
function ofRow(columns, cells, purposeEnumId, now = null) {
    const out = {values: {}, problems: [], warnings: []}
    for (const {column, field} of columns) {
        if (blank(cells?.[column])) continue
        const label = labelOf(field)
        if (!isOfType(field, {purposeEnumId})) {
            out.warnings.push(ec.resource.expand("${field} is not for this type of item; left out", "", {field: label}))
            continue
        }
        const read = given(field, cells[column])
        const had = now?.[field.key]
        if (!blank(had) && (read === had || textOf(field, had) === String(cells[column]).trim())) continue
        const {value, error} = values().checkValue(field, read)
        // one the user may not see is in the words of one that is not there
        const partyId =
            field.type === "CftParty"
                ? value
                : field.type === "CftUser" && value
                  ? one("moqui.security.UserAccount", {userId: value})?.partyId
                  : null
        const isRefused =
            ["CftUser", "CftParty"].includes(field.type) &&
            (error || !(partyId && ec.resource.script("component://mr-mantle/service/mantle/party/PartyNotes.js").reads(partyId)))
        const refusal = isRefused
            ? ec.resource.expand(field.type === "CftUser" ? "There is no user ${id}" : "There is no party ${id}", "", {
                  id: cells[column]
              })
            : error
        if (refusal) out.problems.push(label + ": " + refusal)
        else out.values[field.key] = value
    }
    return out
}
// Stores what ofRow found in an item that the import made or changes, which has asked the rules of its flow.
function storeRow(workEffortId, found) {
    const types = new Map(told().map(({key, type}) => [key, type]))
    // a number and a moment as such, not as a text in the user's own form
    const typed = (key, value) =>
        ["CftInteger", "CftDecimal"].includes(types.get(key))
            ? toDecimal(value)
            : types.get(key) === "CftDateTime"
              ? new Date(value)
              : value
    const customFields = Object.fromEntries(Object.entries(found).map(([key, value]) => [key, typed(key, value)]))
    ec.service
        .sync()
        .name("org.moqui.impl.CustomFieldServices.store#CustomFieldValues")
        .parameters({entityName: WORK, primaryKey: {workEffortId}, values: {customFields}, skipRequired: true})
        .call()
}

;({PREFIX, isCustom, anyDefined, tells, told, toldValues, labelOf, textOf, isOfType, setDefaults, columnsOf, ofRow, storeRow})
