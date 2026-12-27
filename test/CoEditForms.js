// The forms that say whose record they are filled in together for (form-single co-edit="mantle.request.Request"), checked from
// the XML of an application's screens: docs/logic/Entity-Watch.md in MR Moqui, "Which forms". Nothing is rendered: which kinds of
// field are shared is the framework's own test (crates/moqui-core/src/screen/tests/watch.rs).
const eachFile = (root, work) => {
    const walk = reference => {
        if (reference.isDirectory()) Array.from(reference.directoryEntries).forEach(walk)
        else if (reference.location.endsWith(".xml")) work(reference)
    }
    const reference = ec.resource.getLocationReference(root)
    if (reference?.exists) walk(reference)
}
// What the entities say of their watching (entity@watch), by full name: read from their files, as a definition does not tell it.
const said = new Map()
for (const base of Object.values(ec.factory.componentBaseLocations)) eachFile(base + "/entity", reference => {
    if (!/\swatch="/.test(reference.getText())) return
    for (const node of MNode.parse(reference.location)?.childNodes || []) if (node.attribute("watch"))
        said.set((node.attribute("package") || node.attribute("package-name")) + "." + node.attribute("entity-name"), node.attribute("watch"))
})
const entityFaults = name => {
    const definition = ec.entity.getEntityDefinition(name)
    if (!definition) return ["there is no entity " + name]
    if (definition.isViewEntity) return [name + " is a view"]
    const node = definition.getEntityNode()
    const [cache, use] = ["cache", "use"].map(attribute => node.attribute(attribute))
    const watch = said.get(definition.fullEntityName) || (cache === "true" || ["configuration", "logging"].includes(use) ? "false" : "true")
    return watch === "true" ? [] : [name + " is not watched, or not for who has it open: " + JSON.stringify({watch, cache, use})]
}
// The server takes the key by the names of its fields, from the form's map or the context.
const keyFaults = (screen, form, name) => {
    const parameters = screen.children("parameter").map(parameter => parameter.attribute("name"))
    const fields = new Map(form.children("field").map(field => [field.attribute("name"), field.attribute("from")]))
    return Array.from(ec.entity.getEntityDefinition(name)?.pkFieldNames || []).filter(key => !parameters.includes(key))
        .filter(key => !fields.has(key) || (fields.get(key) && fields.get(key) !== key))
        .map(key => "its key field " + key + " is no field of the form by that name, nor a parameter of the screen")
}
// Whether the page of a screen names its record, and shows who has it open: in its own file, in a template that includes, or in
// a screen it is under.
const namesRecord = (location, screen) => {
    const named = node => node.descendants("context").some(context => context.attribute("record-entity") && context.attribute("record-id")
        && context.attribute("viewers") !== "false")
    if (named(screen)) return true
    const included = Array.from(new Set(screen.descendants("section-include").map(include => include.attribute("location"))))
    if (included.some(from => from && !from.includes("${") && MNode.parse(from) && named(MNode.parse(from)))) return true
    const above = location.replace(/\/[^/]*$/, ".xml")
    const parent = above !== location && ec.resource.getLocationReference(above)?.exists ? MNode.parse(above) : null
    return !!parent && namesRecord(above, parent)
}
// What is wrong with the declared forms of a screen or template, how many it has, and the fields they leave to their user.
function check(location, screen) {
    const forms = screen.descendants("form-single").filter(form => (form.attribute("co-edit") || "").includes("."))
    const record = forms.length && !namesRecord(location, screen) ? ["its page names no record whose viewers are shown (<context record-entity record-id>)"] : []
    return {
        count: forms.length,
        left: forms.flatMap(form => form.children("field").filter(field => field.attribute("co-edit") === "false")
            .map(field => form.attribute("name") + "." + field.attribute("name"))),
        faults: forms.flatMap(form => entityFaults(form.attribute("co-edit")).concat(keyFaults(screen, form, form.attribute("co-edit")), record)
            .map(fault => location + " " + form.attribute("name") + ": " + fault))
    }
}
// The same of all screens and templates of a component.
function checkAll(component) {
    const found = {count: 0, left: [], faults: []}
    for (const root of ["screen", "template"]) eachFile("component://" + component + "/" + root, reference => {
        if (!/\sco-edit="[^"]*\./.test(reference.getText())) return
        const {count, left, faults} = check(reference.location, MNode.parse(reference.location))
        found.count += count
        found.left.push(...left)
        found.faults.push(...faults)
    })
    return found
}
;({check, checkAll})
