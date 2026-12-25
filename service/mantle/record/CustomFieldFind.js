// The custom fields of a record in a service's list (mr-moqui docs/data/Custom-Fields.md, On screens): the find options, the order
// and the values of those the user sees in it, by their definitions. The list's screen passes customFind, {place, values}: the
// screen-path of its auto-fields-custom and the parameters of the request. Nothing is read while no field is defined, and a name
// that is of no field the user sees is no condition, no order and no value, as any other name is.
//
//     const custom = ec.resource.script("component://mr-mantle/service/mantle/record/CustomFieldFind.js").of(PARTY, p.customFind)
//     if (custom) query = custom.narrow(query)
//     query.orderBy([...(custom?.orderBy || []), "partyId"])
//     custom?.onto(rows)
//
// The view of the find has the record's field as an alias, left out of what it selects by itself:
//     <alias name="customFields" entity-alias="PTY" default-select="false"/>
// A find that is distinct is ordered by what it selects, as it is: it calls custom.distinct(query) too.
const FIELD = "customFields"
const PREFIX = FIELD + "."
// customFields.weight:number-decimal, as the entity engine takes it too, is customFields.weight
const plainName = name => name.replace(/^([-+^]*customFields\.[A-Za-z0-9]+):[A-Za-z-]+/, "$1")
const ORDER = /^([-+^]*)(customFields\.[A-Za-z0-9]+)$/
const keyOf = entityName => ec.entity.getEntityDefinition(entityName).getPkFieldNames()[0]

// Of the names of a request those that ask for something of a custom field; how a text is compared (_op, _not, _ic) says nothing without it.
// get(name) is the value.
const asked = (names, get) =>
    names.filter(name => {
        const isBlank = one => get(one) == null || get(one) === "" || get(one).length === 0
        if (!name.startsWith(PREFIX) || isBlank(name)) return false
        const compared = name.replace(/_(op|not|ic)$/, "")
        return compared === name || !isBlank(compared) || get(compared + "_op") === "empty"
    })

// What a find has of custom fields that are not among told, the definitions its user is told of: {name: null} for each, and the order
// without them. A saved find is another's, so its names and values are not to come back in the links and forms of the page; get(name) is a
// value of the find.
function untold(names, get, told) {
    const known = new Set(Array.from(told, ({name}) => name))
    const isUntold = name => name.startsWith(PREFIX) && !known.has(/^customFields\.[A-Za-z0-9]*/.exec(name)[0])
    const out = Object.fromEntries(names.filter(isUntold).map(name => [name, null]))
    const order = String(get("orderByField") || "").split(",")
    const left = order.filter(part => !isUntold(part.trim().replace(/^[-+^]+/, "")))
    if (left.length < order.length) out.orderByField = left.join(",") || null
    return out
}
// Takes them out of the parameters of a list's page: its actions call this before they read them, for every list with custom fields.
function forgetUntold(told) {
    const found = untold(Array.from(ec.context.keySet()), name => ec.context.get(name), told)
    for (const [name, value] of Object.entries(found)) ec.context.put(name, value)
}

function of(entityName, customFind) {
    if (!customFind) return null
    const {place, values = {}} = customFind
    const fields = Array.from(ec.entity.getCustomFields(entityName)).filter(
        ({ended, screens}) => !ended && (!place || !screens.length || screens.includes(place))
    )
    if (!fields.length) return null
    const typed = new Map(fields.map(({name, typedKey}) => [name, PREFIX + typedKey]))
    const given = {}
    for (const [spelled, value] of Object.entries(values)) {
        const name = plainName(spelled)
        const [field] = /^customFields\.[A-Za-z0-9]+/.exec(name) || []
        if (field && typed.has(field) && value != null && value !== "") given[name] = value
    }
    // as a list's header asks: -customFields.weight, with ^ for a text whatever its case
    const ordered = String(values.orderByField || "")
        .split(",")
        .map(part => ORDER.exec(plainName(part.trim())) || [])
        .filter(([, , name]) => typed.has(name))
        .map(([, sign, name]) => ({sign, field: typed.get(name)}))
    return {
        // the conditions as searchFormMap takes them, for a find that has others of a form
        given,
        // a part of an order by one of the fields, as the find takes it; null for any other
        orderOf(part) {
            const [, sign, name] = ORDER.exec(plainName(part.trim())) || []
            return typed.has(name) ? sign + typed.get(name) : null
        },
        orderBy: ordered.map(({sign, field}) => sign + field),
        distinct(query) {
            for (const order of ordered) {
                query.selectField(order.field)
                order.sign = order.sign.replace("^", "")
            }
            this.orderBy = ordered.map(({sign, field}) => sign + field)
            return query
        },
        narrow: query => (Object.keys(given).length ? query.searchFormMap(given, null, null, null, false) : query),
        // Gives each row, a plain map with the record's key, the values of its fields; withTexts also name_display, what is shown for a value
        // where that is another text, for a view whose rows have no cells
        onto(rows, idField = keyOf(entityName), withTexts = false) {
            const ids = Array.from(new Set(rows.map(row => row[idField]).filter(Boolean)))
            if (!ids.length) return rows
            const key = keyOf(entityName)
            const query = ec.entity.find(entityName).condition(key, "in", ids).selectField(key).disableAuthz()
            for (const field of typed.values()) query.selectField(field)
            const found = new Map(Array.from(query.list(), row => [row[key], row]))
            for (const row of rows) for (const field of typed.keys()) row[field] = found.get(row[idField])?.get(field) ?? null
            if (!withTexts) return rows
            for (const row of rows)
                for (const field of fields)
                    if (row[field.name] != null) row[field.name + "_display"] = wordsOf(field, row[field.name])
            return rows
        }
    }
}

// ===== a history =====

// The rows are those of ec.entity.customFieldAuditCondition, so a field the user does not see is not among them.
const fieldOf = (entityName, name) =>
    String(name || "").startsWith(PREFIX)
        ? Array.from(ec.entity.getCustomFields(entityName)).find(field => field.name === name)
        : null
// The name of a changed field: a custom field's label, any other's as it is.
const changedText = (entityName, changedFieldName) => fieldOf(entityName, changedFieldName)?.label || changedFieldName
// A value of a field in words, as it is stored or as the audit log has it, which writes a list as JSON.
function wordsOf(field, value) {
    if (value == null || value === "") return ""
    let found = value
    if (field.type === "CftChoices" && typeof value === "string")
        try {
            found = JSON.parse(value)
        } catch (error) {
            found = [value]
        }
    return ec.resource.script("component://framework/service/org/moqui/impl/CustomFields.js").valueText(field, found)
}
// An old or new value of the audit log: a custom field's in words, any other's as it is.
function changedValue(entityName, changedFieldName, value) {
    const field = fieldOf(entityName, changedFieldName)
    return field ? wordsOf(field, value) : value
}

;({of, asked, untold, forgetUntold, changedText, changedValue, wordsOf})
