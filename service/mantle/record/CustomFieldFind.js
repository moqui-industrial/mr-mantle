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
const keyOf = entityName => ec.entity.getEntityDefinition(entityName).getPkFieldNames()[0]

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
        .map(part => /^([-+^]*)(customFields\.[A-Za-z0-9]+)$/.exec(plainName(part.trim())) || [])
        .filter(([, , name]) => typed.has(name))
        .map(([, sign, name]) => ({sign, field: typed.get(name)}))
    return {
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
        // Gives each row, a plain map with the record's key, the values of its fields
        onto(rows, idField = keyOf(entityName)) {
            const ids = Array.from(new Set(rows.map(row => row[idField]).filter(Boolean)))
            if (!ids.length) return rows
            const key = keyOf(entityName)
            const query = ec.entity.find(entityName).condition(key, "in", ids).selectField(key).disableAuthz()
            for (const field of typed.values()) query.selectField(field)
            const found = new Map(Array.from(query.list(), row => [row[key], row]))
            for (const row of rows) for (const field of typed.keys()) row[field] = found.get(row[idField])?.get(field) ?? null
            return rows
        }
    }
}

// The name of a changed field for a history: a custom field's label, any other's as it is. The rows are those of
// ec.entity.customFieldAuditCondition, so a field the user does not see is not among them.
const changedText = (entityName, changedFieldName) =>
    String(changedFieldName || "").startsWith(PREFIX)
        ? Array.from(ec.entity.getCustomFields(entityName)).find(({name}) => name === changedFieldName)?.label || changedFieldName
        : changedFieldName

;({of, changedText})
