// The labels of work items: WorkEffortCategory rows of type WcatLabel, an organization's (ownerPartyId), or shared by all when
// they have no owner. A user finds and makes those of their own organizations (the entity filters). One who manages a project
// also makes, finds and uses the labels of its owner, whichever organization that is: a sister company's or a client's project
// is labelled as its owner's are.
//
// Not inert: it asks what the user may do.
const {find, one, unique} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const base = "component://mr-mantle/service/mantle/work/"
const CATEGORY = "mantle.work.effort.WorkEffortCategory"
const LABEL = {categoryTypeEnumId: "WcatLabel"}

// get#ProjectAccess of the current user, {} when it gives no answer; its errors are kept from the caller's
function access(workEffortId) {
    if (!workEffortId) return {}
    ec.message.pushErrors()
    try {
        const parameters = {workEffortId: String(workEffortId), need: "none"}
        return ec.service.sync().name("mantle.work.ProjectServices.get#ProjectAccess").parameters(parameters).call() || {}
    } catch (error) {
        return {}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
// the owner of a project the user manages; null for another, and for a project with no owner
const managedOwner = workEffortId => {
    const {canManage, project} = access(workEffortId)
    return (canManage && project?.ownerPartyId) || null
}
const systemCall = () => ec.resource.script(base + "WorkAccess.js").systemCall()
const userScope = () => ec.resource.script(base + "ProjectScope.js")
const refused = (text, parameters) => {
    ec.message.addError(ec.resource.expand(text, "", parameters || {}))
    return null
}
/* Whose label create#Label makes, {ownerPartyId, managed}: for a project its user manages and may change, its owner's (managed,
 * past the user's filters); else the organization given, else the project's owner. Null, with an error, for a project the user
 * does not see and no organization, and for a label of no owner by one who may not change those (mayChange). */
function making(rootWorkEffortId, ownerPartyId) {
    const {canChange, project} = rootWorkEffortId ? access(rootWorkEffortId) : {}
    if (canChange && project.ownerPartyId) return {ownerPartyId: project.ownerPartyId, managed: true}
    if (rootWorkEffortId && !ownerPartyId && !project)
        return refused("Project ${rootWorkEffortId} is not available", {rootWorkEffortId})
    const owner = ownerPartyId || project?.ownerPartyId || null
    if (owner || mayChange({ownerPartyId: null})) return {ownerPartyId: owner, managed: false}
    return refused("PERMISSION_DENIED: A label of no organization is shared by all: name the organization it is for")
}
// a find of labels, of a managed project's owner past the user's filters
const labels = managed => (managed ? find(CATEGORY, LABEL) : ec.entity.find(CATEGORY).condition(LABEL))
/* Whether the user changes, merges away or deletes the label (a row the user finds): one of their organizations', or any for an
 * administrator of Projects limited to no organization. One with no owner, which every organization uses, is for those who
 * change what all share (ProjectScope.js changesShared). */
function mayChange(label) {
    if (systemCall()) return true
    if (!label.ownerPartyId) return userScope().changesShared()
    const user = userScope().scope()
    return user.all || user.orgIds.includes(label.ownerPartyId)
}
/* The label with the id for a change of it; null, with an error, when there is none or it is not the user's to change. */
function changeable(workEffortCategoryId) {
    const label = ec.entity.find(CATEGORY).condition({workEffortCategoryId}).one()
    if (label?.categoryTypeEnumId !== "WcatLabel")
        return refused("${workEffortCategoryId} is not a label", {workEffortCategoryId})
    if (mayChange(label)) return label
    const message = label.ownerPartyId
        ? "PERMISSION_DENIED: Label ${name} is another organization's"
        : "PERMISSION_DENIED: Label ${name} is shared by all organizations: make one of your own organization instead"
    return refused(message, {name: label.description || workEffortCategoryId})
}
/* The labels of a project's owner for one who manages it, by name; none for anyone else. */
function ofManaged(rootWorkEffortId) {
    const ownerPartyId = managedOwner(rootWorkEffortId)
    return ownerPartyId ? Array.from(labels(true).condition({ownerPartyId}).orderBy("description").limit(300).list()) : []
}
/* The label with the id as the user may put it on the work item, or on the items of a project: one they find, or one of the
 * owner of the project when they manage it; else null. */
function usable(workEffortCategoryId, workEffortId) {
    const own = labels(false).condition({workEffortCategoryId}).list()[0]
    if (own) return own
    // its type is asked of the row: a find of one by its key leaves out what else is in its map
    const label = one(CATEGORY, {workEffortCategoryId})
    if (label?.categoryTypeEnumId !== LABEL.categoryTypeEnumId || !label.ownerPartyId) return null
    const item = one("mantle.work.effort.WorkEffort", {workEffortId})
    return managedOwner(item?.rootWorkEffortId || workEffortId) === label.ownerPartyId ? label : null
}
/* The labels on work items the user sees (rows with workEffortId and rootWorkEffortId), a map of each item's id to its labels:
 * those the user finds, and on the items of a project they manage those of its owner. */
function onItems(items) {
    const roots = new Map(Array.from(items || [], item => [item.workEffortId, item.rootWorkEffortId]))
    const on = new Map()
    if (!roots.size) return on
    const APPL = "mantle.work.effort.WorkEffortCategoryAppl"
    const appls = Array.from(ec.entity.find(APPL).condition("workEffortId", "in", Array.from(roots.keys())).list())
    const ids = unique(appls.map(appl => appl.workEffortCategoryId))
    if (!ids.length) return on
    const byId = (managed, among) => {
        const rows = among.length ? Array.from(labels(managed).condition("workEffortCategoryId", "in", among).list()) : []
        return new Map(rows.map(row => [row.workEffortCategoryId, row]))
    }
    const found = byId(false, ids)
    const others = byId(
        true,
        ids.filter(id => !found.has(id))
    )
    const owners = new Map()
    const ownerOf = root => {
        if (!owners.has(root)) owners.set(root, managedOwner(root))
        return owners.get(root)
    }
    for (const {workEffortId, workEffortCategoryId} of appls) {
        const other = others.get(workEffortCategoryId)
        const theirs = other?.ownerPartyId && ownerOf(roots.get(workEffortId)) === other.ownerPartyId
        const label = found.get(workEffortCategoryId) || (theirs ? other : null)
        if (label) on.set(workEffortId, [...(on.get(workEffortId) || []), label])
    }
    return on
}

;({making, labels, mayChange, changeable, ofManaged, usable, onItems})
