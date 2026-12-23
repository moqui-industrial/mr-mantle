// Where a template or a screen may be when a request, a setting or a record names it. Its renderer is chosen by its ending,
// and all but a locked template (.fancy-locked, which sees only the map it is given) run as server script, so such a location
// is a component's own file, never a stored one (dbresource://, a file or a URL), which a user may have written. A fixed
// location in Mantle's own code needs no check. The framework asks the same of a screen's text (template_location_allowed).
// The renderer goes by the file's name, before a #version (template.rs renderer_for), and so does the test here. A locked
// template is on this server, as a screen is (definition.rs remote_location).
//
// - componentFile(location): a file of a component, by its plain path (no version, no segment that starts with a dot)
// - template(location): a component's file or a locked template of this server, which ec.resource.template may render
// - render(location, map): that template with the map; empty when there is no such file, or logged when it is no such template
// - print(location, configured): a component's file that is the print configured (a setting's value) or one of Mantle's own
// - requireSetting(location): refuses a setting's value that is not a component's file (TEMPLATE_LOCATION_INVALID)
// CC0 plus patent grant.
const {denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const path = /^component:\/\/[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_-][A-Za-z0-9_ .-]*)+$/
const ownTemplates = "component://mr-mantle/template/"

const componentFile = location => path.test(String(location ?? ""))
const locked = location => {
    const file = String(location ?? "").split("#")[0]
    return file.endsWith(".fancy-locked") && !/^\s*(https?|ftps?):/i.test(file)
}
const template = location => componentFile(location) || locked(location)
const print = (location, configured) =>
    componentFile(location) && (location === configured || String(location).startsWith(ownTemplates))
function render(location, map) {
    if (!location) return ""
    if (!template(location)) {
        ec.logger.error("Template " + location + " is neither a locked template nor a component's file and is not rendered")
        return ""
    }
    return ec.resource.getLocationReference(location).getExists() ? String(ec.resource.template(location, map) || "") : ""
}
function requireSetting(location) {
    if (!componentFile(location))
        denied("TEMPLATE_LOCATION_INVALID", "A template is a component's file, named by its component:// location")
}
;({componentFile, template, render, print, requireSetting})
