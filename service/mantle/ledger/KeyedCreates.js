// A keyed create that is not a posting (plans/archive/Data-Model-Review.md, M6): the row a caller's operation key makes, claimed as the
// framework's scoped OperationReceipt once the caller holds its locks, so of two first calls under one key one does the work and
// the other waits on the claim, and a retry answers the first. The row keeps its operationKey as a back reference and its own
// unique index or lookup; the receipt is kept (no expireDate), so a business row is never made again after a receipt goes.
// A call with no key or no user (a job, a capability link) claims nothing: its caller keeps its own guard.
const receipts = ec.resource.script("component://framework/service/org/moqui/OperationReceipt.js")
const {denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")

// request: {receiptKind, operationType, callerKey, scopeKey, requestHash}. Answers null (nothing claimed), {earlier} for a
// completed claim of the same request (the caller answers from earlier.resultRecordId or its resultJson), or {row} for a new
// claim the caller completes. The key claimed for another request (another scope's hash) is OPERATION_KEY_CONFLICT.
function claim(request) {
    if (!request.callerKey || !ec.user.userId) return null
    try {
        const {row, duplicate} = receipts.claim(request)
        if (!duplicate) return {row}
        if (!row.completedDate) denied("OPERATION_KEY_CONFLICT", "The operation is still running")
        return {earlier: row}
    } catch (error) {
        if (!error.receiptConflict) throw error
        denied("OPERATION_KEY_CONFLICT", "Operation key was used for another request")
    }
}
// The new claim completed with the record it made and the answer a retry gets.
function complete(claimed, resultEntityName, resultId, result) {
    if (claimed?.row) receipts.complete(claimed.row, JSON.stringify(result ?? {}), resultEntityName, resultId)
    return result
}
;({claim, complete})
