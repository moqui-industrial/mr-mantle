/* The people a person's time file import records time for (mantle.work.TimeServices upload# and import#TimeSummaryFile and
 * TimeDetailFile, which need PEOPLE_IMPORT): those who work for one of the importer's organizations (PartyServices
 * get#PartyOrganizationInfo filterOrgIds), anyone's for ADMIN. The file service holds the importer's organizations in the
 * context's shared map while its records (import#TimeSummaryRecord, import#TimeDetailRecord) load beneath it; a record a
 * person calls itself asks the same of them. A system import (no person's call) is held to nothing. CC0 plus patent grant. */
const KEY = "mantle.work.timeImportOrganizations"
const ALL = "*"
function orgsOf(partyId) {
    return partyId
        ? Array.from(
              ec.service
                  .sync()
                  .name("mantle.party.PartyServices.get#PartyOrganizationInfo")
                  .parameters({partyId})
                  .disableAuthz()
                  .call()?.filterOrgIds || []
          )
        : []
}
// every organization's for a holder of PROJECT_ALL_ORGANIZATIONS (ADMIN's by seed), as Mantle's has() reads it
const importerScope = () =>
    ec.resource.script("component://mr-mantle/service/mantle/Access.js").has("PROJECT_ALL_ORGANIZATIONS")
        ? ALL
        : orgsOf(ec.user.userAccount?.partyId || null).join(",")
/* run the file's import with the importer's organizations held for its records, for a person's call (personCall, asked by
 * the file service in its own actions); one already held (an upload's, around its import) stays */
function hold(personCall, run) {
    const shared = ec.context.sharedMap
    if (!personCall || shared[KEY] != null) return run()
    shared[KEY] = importerScope()
    try {
        return run()
    } finally {
        shared[KEY] = null
    }
}
/* whether a record may record the person's time: within the importer's organizations held, or, for a record a person calls
 * itself (personCall), within theirs with PEOPLE_IMPORT; a system import's record always */
function admits(partyId, personCall) {
    let scope = ec.context.sharedMap[KEY]
    if (scope == null && personCall) scope = ec.user.hasPermission("PEOPLE_IMPORT") ? importerScope() : ""
    if (scope == null || scope === ALL) return true
    const mine = scope ? String(scope).split(",") : []
    return orgsOf(partyId).some(id => mine.includes(id))
}
;({hold, admits})
