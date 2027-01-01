// Whose organization's records an entity has is said for each entity outside the framework's (moqui.*): by a filter of a set
// that holds a user to their organizations (EntityFilterSet.organizationScope Member), by the record that holds it
// (relationship@filter-through), or by a reason in OrganizationRuleReasons.js why neither does. Read from the entity model and
// the filter sets of the components that are here. Run: ./moq test mr-mantle --spec OrganizationRules
const reasons = ec.resource.script("component://mr-mantle/test/OrganizationRuleReasons.js")
const all = (entity, conditions = {}) => Array.from(ec.entity.find(entity).condition(conditions).disableAuthz().list())

// The filters of each set by entity, with those of the set it includes on the entities it does not rule itself: one that is
// someRecordsOnly counts beside the included ones.
const sets = new Map(all("moqui.security.EntityFilterSet").map(set => [set.entityFilterSetId, {set, filters: new Map()}]))
for (const filter of all("moqui.security.EntityFilter")) {
    const filters = sets.get(filter.entityFilterSetId)?.filters
    if (filters) filters.set(filter.entityName, (filters.get(filter.entityName) || []).concat(filter))
}
const included = setId => {
    const own = sets.get(setId)
    if (!own) return new Map()
    const all = new Map(included(own.set.includeFilterSetId))
    for (const [name, filters] of own.filters)
        all.set(name, filters.some(filter => filter.someRecordsOnly !== "Y") ? filters : filters.concat(all.get(name) || []))
    return all
}
// The shipped sets and entities only: an installation's component states its own rules, and none of them fails this check
const shipped = ({set}) => /^(MANTLE|MARBLE|BOSS|CALC|COMMERCE)_/.test(set.entityFilterSetId)
const scoped = scope => Array.from(sets.values()).filter(shipped).filter(({set}) => set.organizationScope === scope)
    .map(({set}) => ({setId: set.entityFilterSetId, filters: included(set.entityFilterSetId)}))
const members = scoped("Member")
const organizations = members.concat(scoped("Active"))
const others = scoped("Other")

// What the check asks of each definition, and no more: the whole definitions of all entities do not fit in a script's heap.
const definitions = new Map()
const read = name => {
    const found = ec.entity.getEntityDefinition(name)
    return found && {
        isViewEntity: found.isViewEntity,
        names: reasons.reached[name] && Array.from(found.allFieldNames),
        filterParents: found.filterParents && Array.from(found.filterParents, ({entityName}) => ({entityName})),
        memberEntities: Array.from(found.memberEntities || [], ({entityName, optional, aggregated}) => ({entityName, optional, aggregated})),
        partyMembers: Array.from(found.memberEntities || []).filter(({entityName}) => entityName === "mantle.party.Party")
            .map(({entityAlias, fieldNames}) => ({entityAlias, aliased: ["ownerPartyId", "partyId"].every(field => fieldNames.includes(field))}))
    }
}
const definition = name => {
    if (!definitions.has(name)) definitions.set(name, read(name))
    return definitions.get(name)
}
// Whether the set says whose the entity's records are: by its own filters but those of some records only, else by a parent.
const holds = (set, name) => {
    const own = (set.filters.get(name) || []).filter(filter => filter.someRecordsOnly !== "Y")
    return own.length ? own.some(filter => !!filter.filterMap) : (definition(name)?.filterParents || []).some(parent => holds(set, parent.entityName))
}
const held = name => members.some(set => holds(set, name))
const names = Array.from(ec.entity.getAllEntityNames()).filter(name => /^(mantle|marble|ironstone|pass)\./.test(name))
const entities = names.filter(name => !definition(name).isViewEntity)
const views = names.filter(name => definition(name).isViewEntity)

feature("an entity has an organization rule, or a reason it has none", {
    when() {
        const listed = Object.values(reasons.entities).flat()
        return {
            entities: entities.length,
            unsaid: entities.filter(name => !held(name) && !listed.includes(name)),
            // a line that no longer holds is taken out with the change that gives the entity its rule
            stale: listed.filter(name => definition(name) && held(name)),
            twice: listed.filter((name, at) => listed.indexOf(name) !== at)
        }
    },
    then({entities, unsaid, stale, twice}) {
        entities > 500
        unsaid.join("\n") == ""
        stale.join("\n") == ""
        twice.join("\n") == ""
    }
})

feature("a record that is held as its parent is names a parent an organization filter holds", {
    when() {
        const marked = entities.filter(name => definition(name).filterParents == null || definition(name).filterParents.length)
        return {
            broken: marked.filter(name => definition(name).filterParents == null),
            unheld: marked.flatMap(name => (definition(name).filterParents || []).filter(parent => !held(parent.entityName))
                .map(parent => name + " through " + parent.entityName))
        }
    },
    then({broken, unheld}) {
        broken.join("\n") == ""
        unheld.join("\n") == ""
    }
})

// A user of a set that stands in for the organization filters (a client of a project) is not one of those who may change what
// all share, and the set has to say so itself.
feature("a set that stands in for the organization filters says who has the records others share", {
    when() {
        const shared = members.flatMap(set => Array.from(set.filters.values()).flat()).filter(filter => filter.emptyMeans)
            .map(filter => filter.entityName)
        return {unsaid: others.flatMap(set => Array.from(new Set(shared)).filter(name => !set.filters.has(name)).map(name => set.setId + " " + name))}
    },
    then({unsaid}) {
        unsaid.join("\n") == ""
    }
})

// A view finds a main record that has none of an optional member's, so what holds the member does not hold that record.
feature("a view that may have none of a held record has a main record an organization filter holds, or a reason it has none", {
    when() {
        const listed = Object.values(reasons.views).flat()
        const anySet = Array.from(sets.values()).filter(shipped).filter(({set}) => set.organizationScope !== "Other")
            .map(({set}) => ({filters: included(set.entityFilterSetId)}))
        const found = views.filter(name => {
            const {memberEntities} = definition(name)
            const main = memberEntities.filter(member => !member.optional)
            return memberEntities.some(member => member.optional && anySet.some(set => holds(set, member.entityName)))
                && !organizations.every(set => main.some(member => holds(set, member.entityName)))
        })
        return {
            open: found.filter(name => !listed.includes(name)),
            stale: listed.filter(name => definition(name) && !found.includes(name)),
            unreached: Object.entries(reasons.reached).filter(([name, {entityName, alias}]) => definition(name)
                && !(listed.includes(name) && definition(name).names.includes(alias) && organizations.every(set => holds(set, entityName))))
                .map(([name]) => name)
        }
    },
    then({open, stale, unreached}) {
        unreached.join("\n") == ""
        open.join("\n") == ""
        stale.join("\n") == ""
    }
})

// The filters of Party read its owner, and its id for a user whose own party is another organization's: a view without an alias
// of one of them finds nothing for that user.
feature("a view with a party has aliases of the party's owner and of its id", {
    when() {
        return {missing: views.flatMap(name => definition(name).partyMembers.filter(({aliased}) => !aliased)
            .map(({entityAlias}) => name + " " + entityAlias))}
    },
    then({missing}) {
        missing.join("\n") == ""
    }
})

// An alias of a joined member's key that a filter compares is no part of the view's key, so a row is found by the key alone.
// The key aliases of a view that are not selected and whose value, by its joins, a selected one has: a row found by the view would
// have an empty key field. They say is-pk="false". Read from the view files, as a definition does not tell its joins.
const viewNodes = (location = null) => {
    if (!location) return ["mr-mantle", "mr-marble", "mr-boss"].flatMap(name => viewNodes("component://" + name + "/entity"))
    const found = ec.resource.getLocationReference(location)
    if (!found?.exists) return []
    if (found.isDirectory()) return Array.from(found.directoryEntries).flatMap(entry => viewNodes(entry.location))
    return location.endsWith(".xml") ? Array.from(MNode.parse(location)?.children("view-entity") || []) : []
}
function emptyKeys(node) {
    const name = node.attribute("package") + "." + node.attribute("entity-name")
    const joins = new Map()
    const valueOf = field => (joins.has(field) ? valueOf(joins.get(field)) : field)
    const members = new Map()
    for (const member of node.childNodes.filter(child => ["member-entity", "member-relationship"].includes(child.name))) {
        const [alias, from, relationship] = ["entity-alias", "join-from-alias", "relationship"].map(field => member.attribute(field))
        const related = relationship && members.get(from).getRelationshipInfo(relationship)
        const entity = ec.entity.getEntityDefinition(related ? related.relatedEntityName : member.attribute("entity-name"))
        members.set(alias, entity)
        const fields = Array.from(entity.allFieldNames)
        const own = field => (fields.includes(field) || entity.pkFieldNames.length > 1 ? field : entity.pkFieldNames[0])
        const keyMap = related ? Object.entries(related.keyMap) : member.children("key-map")
            .map(map => [map.attribute("field-name"), map.attribute("related") || own(map.attribute("field-name"))])
        for (const [field, to] of keyMap) {
            const [left, right] = [valueOf(from + "." + field), valueOf(alias + "." + to)]
            if (left !== right) joins.set(right, left)
        }
    }
    const declared = node.children("alias")
    const aliases = declared.filter(alias => alias.attribute("entity-alias") && !alias.attribute("function"))
        .map(alias => ({name: alias.attribute("name"), unselected: alias.attribute("default-select") === "false",
            value: valueOf(alias.attribute("entity-alias") + "." + (alias.attribute("field") || alias.attribute("name")))}))
    const keys = aliases.some(alias => alias.unselected) ? Array.from(ec.entity.getEntityDefinition(name).pkFieldNames) : []
    const unselected = aliases.filter(alias => alias.unselected && keys.includes(alias.name))
    if (!unselected.length) return []
    // the fields of an alias-all, but for a name that is taken
    const taken = new Set(declared.map(alias => alias.attribute("name")))
    for (const all of node.children("alias-all")) {
        const [alias, prefix] = [all.attribute("entity-alias"), all.attribute("prefix")]
        const excluded = all.children("exclude").map(row => row.attribute("field"))
        for (const field of Array.from(members.get(alias).allFieldNames)) {
            const as = prefix ? prefix + field[0].toUpperCase() + field.slice(1) : field
            if (excluded.includes(field) || taken.has(as)) continue
            taken.add(as)
            aliases.push({value: valueOf(alias + "." + field)})
        }
    }
    return unselected.filter(alias => aliases.some(other => !other.unselected && other.value === alias.value)).map(alias => name + " " + alias.name)
}
feature("a view has the key of its rows beside the aliases its filters compare", {
    when() {
        const nodes = viewNodes()
        const [assocId, workEffortId, toWorkEffortId] = ["SPEC_VIEW_KEY", "SPEC_VIEW_KEY_A", "SPEC_VIEW_KEY_B"]
        const make = (entity, values) => ec.service.sync().name("create#" + entity).parameters(values).disableAuthz().call()
        for (const id of [workEffortId, toWorkEffortId])
            make("mantle.work.effort.WorkEffort", {workEffortId: id, workEffortTypeEnumId: "WetTask", workEffortName: id})
        const assoc = {workEffortAssocId: assocId, workEffortId, toWorkEffortId, workEffortAssocTypeEnumId: "WeatDependsOn", fromDate: 0}
        make("mantle.work.effort.WorkEffortAssoc", assoc)
        const view = "mantle.work.effort.WorkEffortAssocAndTo"
        const found = ec.entity.find(view).condition({workEffortAssocId: assocId}).disableAuthz().one()
        return {
            read: nodes.length,
            empty: nodes.flatMap(emptyKeys),
            // a work effort has several facilities, so the facility is a part of the key
            facilityKey: Array.from(ec.entity.getEntityDefinition("mantle.humanres.employment.TimeEntryFacility").pkFieldNames).sort(),
            found: found?.toWorkEffortId,
            foundKeys: found && Object.keys(found.getPrimaryKeys()).join()
        }
    },
    then({read, empty, facilityKey, found, foundKeys}) {
        read > 300
        empty.join("\n") == ""
        facilityKey == ["timeEntryId", "wefFacilityId"]
        found == "SPEC_VIEW_KEY_B"
        foundKeys == "workEffortAssocId"
    }
})

// A held member that a view may have none of reads as one that is not there, and a sum over it leaves out what the user does
// not see. A filter does not reach the records inside a member that is itself a view: the main record or another member has to
// hold them, so a new view of this kind is looked at before it is listed.
feature("a view that sums over a held member it may not have, or reads a view of held records, is one listed", {
    when() {
        const parts = name => definition(name)?.isViewEntity ? definition(name).memberEntities.flatMap(member => parts(member.entityName)) : [name]
        const sums = views.filter(name => definition(name).memberEntities.some(member => member.aggregated && member.optional && held(member.entityName)))
        const nested = views.filter(name => definition(name).memberEntities.some(member => definition(member.entityName)?.isViewEntity && parts(member.entityName).some(held)))
        const differs = (found, listed) => found.filter(name => !listed.includes(name)).map(name => "new " + name)
            .concat(listed.filter(name => definition(name) && !found.includes(name)).map(name => "gone " + name))
        return {sums: differs(sums, reasons.sums), nested: differs(nested, reasons.nested)}
    },
    then({sums, nested}) {
        sums.join("\n") == ""
        nested.join("\n") == ""
    }
})

const hasIn = (node, alias, field) =>
    node.children("alias").some(found => found.attribute("entity-alias") === alias
        && !found.attribute("function") && (found.attribute("field") || found.attribute("name")) === field)
    || node.children("alias-all").some(found => found.attribute("entity-alias") === alias
        && !found.children("exclude").some(left => left.attribute("field") === field))

// The filters of a household's records (the MPC_HOME rows of MANTLE_PRIVATE_CONTACT) are no condition until the server has a household,
// and the set refuses a view without an alias of a field they compare: such a view finds nothing from then on.
feature("a view with a record a household may have has an alias of each field its household filter compares", {
    when() {
        const compared = new Map()
        for (const row of all("moqui.security.EntityFilter", {entityFilterSetId: "MANTLE_PRIVATE_CONTACT"})) {
            if (!row.entityFilterId.startsWith("MPC_HOME_")) continue
            const rule = String(row.filterMap).split("Households.js').")[1]
            const known = Array.from(ec.entity.getEntityDefinition(row.entityName).allFieldNames)
            const named = Array.from(rule.matchAll(/'(\w+)'|(\w+):/g), found => found[1] || found[2]).filter(name => known.includes(name))
            const fields = rule.startsWith("limitParty") ? ["ownerPartyId", "partyId", "privateOwnerUserId"]
                : rule.startsWith("limitRelationship") ? ["toPartyId", "fromPartyId", "relationshipTypeEnumId"]
                : rule.startsWith("limitWork") ? ["workEffortId"] : rule.startsWith("limitPlace") ? ["facilityId"] : named.length ? named : ["organizationPartyId"]
            compared.set(row.entityName, fields)
        }
        // how a member is joined: from which one, by which relationship or fields
        const joined = member => [member.attribute("entity-name"), member.attribute("join-from-alias"),
            ...member.children("key-map").map(key => key.attribute("field-name") + "=" + (key.attribute("related") || ""))].join()
        const missing = viewNodes().flatMap(node => node.children("member-entity").flatMap(member => {
            // the field of the same record, in an optional member beside this one (FOWN of AssetFindView), is the one that the filter compares
            const twins = node.children("member-entity").filter(other => joined(other) === joined(member) && other.attribute("join-optional") === "true")
                .map(other => other.attribute("entity-alias"))
            const has = field => [member.attribute("entity-alias"), ...twins].some(alias => hasIn(node, alias, field))
            return (compared.get(member.attribute("entity-name")) || []).filter(field => !has(field))
                .map(field => node.attribute("entity-name") + " " + member.attribute("entity-alias") + "." + field)
        }))
        return {entities: compared.size, missing}
    },
    then({entities, missing}) {
        entities > 10
        missing.join("\n") == ""
    }
})
