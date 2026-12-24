/* The status of an organization's purchase or stock request given through the general request services (create#Request,
 * update#Request). In Progress and Completed read as approved there, and approval is its own services' (PurchaseRequests.js decide,
 * InventoryRequests.js approve), so a person moves one to or from them only with the permission that approves it; anyone who may
 * change the request goes on submitting and cancelling it (an approved purchase request's cancel is
 * PurchaseRequests.js cancel). A request of no organization is in no approval and follows its work.
 * Mantle's own callers, work with authorization off and a call with no user pass. CC0 plus patent grant. */
const base = "component://mr-mantle/service/mantle/"
const approvers = {RqtPurchase: "PURCHASE_APPROVE", RqtInventory: "STOCK_POLICY_PLAN"}
const approved = ["ReqInProgress", "ReqCompleted"]
/* what gives a request its organization when it has none: itself, or OrganizationScope.js request */
const sources = ["organizationPartyId", "rootWorkEffortId", "facilityId", "requestCategoryId", "productStoreId"]
/* true when the user may make the change (request: the stored row, empty for a new one; fields: those given, a statusId of ""
 * clearing it); else an error is added and false is answered */
function requireMove(request, fields) {
    if (ec.artifactExecution.authzDisabled() || !ec.resource.script(base + "ledger/EntityLib.js").personCall()) return true
    const type = fields.requestTypeEnumId || request.requestTypeEnumId
    const status = fields.statusId ?? request.statusId
    const kept = !!request.organizationPartyId
    const was = kept && type === request.requestTypeEnumId && approved.includes(request.statusId)
    const is = (kept || sources.some(field => fields[field])) && approved.includes(status)
    if (!approvers[type] || status === "ReqCancelled" || is === was) return true
    if (ec.resource.script(base + "Access.js").has(approvers[type])) return true
    const name = request.requestId ? "Request " + request.requestId : "A new request in progress"
    ec.message.addError("PERMISSION_DENIED: " + name + " is approved by those who approve requests of its type")
    return false
}
;({requireMove})
