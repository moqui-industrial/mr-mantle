// An administrator may select any internal organization for Projects. An outside selection made for another
// application cannot replace a Project member's own organizations. Read from the same source as the picker.
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const info = partyId => partyId ? ec.service.sync().name("mantle.party.PartyServices.get#PartyOrganizationInfo")
    .parameters({partyId}).disableAuthz().throwOnError(true).call() : {}
function scope() {
    const admin = access.areaAdmin("PROJECTS")
    const own = ec.user.userId ? access.organizations() : {}
    const selection = admin ? own.activeOrgId || null : null
    return {admin, selection, all: admin && !selection, orgIds: selection ? [selection] : Array.from(own.filterOrgIds || [])}
}
function adminForPerson(partyId) {
    const user = scope()
    return user.all || (!!user.selection && Array.from(info(partyId).userOrgIds || []).includes(user.selection))
}
/* Whether the user makes, changes and removes what every organization's work shares (labels with no owner, work statuses, status
 * flows), beside who may at all (Access.js). */
const changesShared = () => access.changesShared("PROJECTS")
;({scope, adminForPerson, isEvery: access.isEvery, changesShared})
