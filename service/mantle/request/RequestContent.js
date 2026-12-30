// The RequestContent types a request's customer side may see: a client on a project request (BOSS record files) and the
// customer audience of a case's files (CaseRelations). Internal, unclassified and case summary files stay with the team:
// a case summary (RqCntCaseSummary) is the record of what was sent, never itself a shared file (entity/request/SupportEntities.xml).
const customerContentTypeIds = [
    "RqCntUserDefined",
    "RqCntDocumentation",
    "RqCntStory",
    "RqCntImage",
    "RqCntCustomerShared",
    "RqCntRfqPublished"
]
function customerVisibleContentType(contentTypeEnumId) {
    return !!contentTypeEnumId && customerContentTypeIds.includes(String(contentTypeEnumId))
}
// The request whose files a service adds or changes: a confidential case's only for its own people (PeopleCases.js), another's,
// in a person's call, only for one who sees it (SearchScope.js recordSeen). Ask it from the service's own actions.
function requireSeen(requestId) {
    const script = name => ec.resource.script("component://mr-mantle/service/mantle/" + name)
    const {personCall, denied} = script("ledger/EntityLib.js")
    const cases = script("request/PeopleCases.js")
    const person = personCall() && !ec.artifactExecution.authzDisabled() && !cases.caseIds([requestId]).length
    if (cases.hiddenRequestIds([requestId]).length || (person && !script("search/SearchScope.js").recordSeen("MantleRequest", requestId)))
        denied("RECORD_UNAVAILABLE", "Request not found")
}
// The same for a change of a file of the request (its row): an account from outside, such as the customer's, changes its own
// files alone; staff who work on the request any of them. Ask it after requireSeen, from the service's own actions.
function requireChange(row) {
    const {personCall, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
    if (!row || !personCall() || ec.artifactExecution.authzDisabled()) return
    if (row.userId !== ec.user.userId && ec.user.isOutsideAccount())
        denied("PERMISSION_DENIED", "You may change only your own files")
}
function audience(contentTypeEnumId) {
    return customerVisibleContentType(contentTypeEnumId) ? "RecExternal" : "RecInternal"
}
;({customerContentTypeIds, customerVisibleContentType, requireSeen, requireChange, audience})
