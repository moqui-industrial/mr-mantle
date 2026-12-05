// The words a user reads for a record's status, the same on its chip, its history, its list's filter and its board's columns.
// Mantle's StatusItem descriptions are shared by many apps and Marble and say what Moqui Java said ("Open (Tentative)",
// "Placed by Customer", "In Planning"); an app's screens and actions say Draft, Awaiting approval and Released. Each kind of
// record here has its own words for its statuses; an unknown kind or a status a kind does not name reads its StatusItem
// description. Every label goes through ec.l10n.localize, in sentence case.
//
// - statusLabel(statusId, kind, context): one status's label. The context gives what a status alone cannot say:
//   salesQuote: a cancelled quote is Declined (the customer's decline, an issue ended SqeDeclined: SalesQuoteIssues.js
//     respond#Quote) or, never placed and not declined, Withdrawn (the seller cancelled it: withdraw#Quote, whose reason is
//     the status change's); context.cancelEnd ("declined" or "withdrawn", from quoteEnds) or context.orderId to read it; a
//     cancelled order once placed reads Cancelled.
//   salesOrder, purchaseOrder: a held order whose every open hold is a Change hold (a revision or an order change) is In
//     revision; context.inRevision (from revisionHolds) or context.orderId to read it; else On hold.
//   supplierQuote: context.awarded (Awarded) and context.expired (Expired) over the status's word.
//   purchaseRequest: a submitted request refused at its revision (context.refused) is Refused.
//   productionOperation: an operation not started is Ready or Blocked by context.ready, which a caller gives only while
//     its work order is running (Released is not yet Ready), else Not started.
//   supportCase: the agent label of the case's workflow (CaseStatusMapping, SupportCases.js mappingFor): context.requestId
//     (its CaseProfile's workflow; a request that is not a case reads its StatusItem description) or context.caseWorkflowId.
//     A list reads a page's labels with caseLabels.
//   return: Customer Service's words for a return (Requested, Authorized, Shipped, Received, Manual response).
//   A lookup that fails is logged and the status reads its description: a label never fails a list.
// - statusLabels(kind, context): {statusId: label} of every status the kind names, for a filter's options and a board's
//   column-labels (a supportCase map is the workflow's, context.caseWorkflowId or the default).
// - statusOptions(kind, statusIds): [{value, label}] in the kind's order, of the statuses given or all of them, one option for
//   each label (its first status), so a filter never repeats a word. A kind whose statuses share a label (a sales quote's
//   Draft and Accepted, an operation's Not started and Done) is not a filter by status: its other statuses would be left out,
//   so a list of it filters by a state of its own (find#Quotes' open, draft, proposed).
// - quoteEnds(orderIds), revisionHolds(orderIds): the context of a page of quotes or orders, read in one or two queries.
// - caseLabels(rows): {requestId: label} of a page of requests ({requestId, statusId}): a case's agent label, any other
//   request's description, its profiles in one query and each workflow's mappings once.
// - requestStatusOptions(): the Request statuses for a filter of a list that holds cases and other requests, each its
//   description and, where the default case workflow says another word, that word too ("Submitted / New").
const STATUS = "moqui.basic.StatusItem",
    ISSUE = "mantle.sales.quote.SalesQuoteIssue",
    HOLD = "mantle.order.OrderHoldReason",
    PROFILE = "mantle.request.support.CaseProfile",
    ORDER = "mantle.order.OrderHeader"
const defaultWorkflow = "CwfDefault"
// a workflow's agent labels, read once in the run (an inert module is kept for the request, job or call) and per locale
const workflowCache = new Map()

// the words of each kind, in the order its filters list them (English: localized when read)
const orderWords = {
    OrderOpen: "Draft",
    OrderBeingChanged: "In revision",
    OrderRequested: "Requested",
    OrderProposed: "Proposed",
    OrderPlaced: "Awaiting approval",
    OrderProcessing: "Processing",
    OrderApproved: "Approved",
    OrderSent: "Sent",
    OrderHold: "On hold",
    OrderCompleted: "Completed",
    OrderRejected: "Rejected",
    OrderCancelled: "Cancelled"
}
const words = {
    salesQuote: {
        OrderOpen: "Draft",
        // a proposed quote being revised is a draft again until it is proposed (SalesQuotes.js draftStatuses)
        OrderBeingChanged: "Draft",
        OrderProposed: "Proposed",
        // a quote past placement is the accepted quote of an order
        OrderPlaced: "Accepted",
        OrderProcessing: "Accepted",
        OrderApproved: "Accepted",
        OrderSent: "Accepted",
        OrderHold: "Accepted",
        OrderCompleted: "Accepted",
        OrderCancelled: "Cancelled"
    },
    salesOrder: orderWords,
    purchaseOrder: orderWords,
    supplierQuote: {
        OrderRequested: "Awaiting the supplier",
        OrderProposed: "Quoted",
        OrderRejected: "Declined",
        // a quote cancelled when its RFQ closed was not awarded (close#QuoteRequest)
        OrderCancelled: "Not awarded"
    },
    // the states Sales reaches (SalesQuoteRequests.js): received, quoted, declined (decline#QuoteRequest)
    salesRfq: {
        ReqDraft: "Draft",
        ReqSubmitted: "Received",
        // a first quote puts an RFQ in progress (SalesQuoteRequests.js create#QuoteFromRequest)
        ReqInProgress: "Quoted",
        ReqCancelled: "Declined"
    },
    purchaseRfq: {
        ReqDraft: "Draft",
        ReqSubmitted: "Sent",
        ReqReviewed: "Reviewed",
        ReqInProgress: "Quoted",
        ReqCompleted: "Closed",
        ReqCancelled: "Cancelled"
    },
    purchaseRequest: {
        ReqDraft: "Draft",
        ReqSubmitted: "Submitted",
        ReqReviewed: "Reviewed",
        // the last approval step makes the lines requirements and the request In Progress (PurchaseRequests.js)
        ReqInProgress: "Approved",
        ReqCompleted: "Completed",
        ReqCancelled: "Cancelled"
    },
    productionRun: {
        WeInPlanning: "Draft",
        // its own key: the shared "Released" is a software release's in Projects, Commerce and Marketing (mr-l10n Voice.md)
        WeApproved: "Released##Production",
        WeInProgress: "Running",
        WeOnHold: "On hold",
        WeComplete: "Completed",
        WeClosed: "Closed",
        WeCancelled: "Cancelled"
    },
    productionOperation: {
        WeInPlanning: "Not started",
        WeApproved: "Not started",
        WeInProgress: "Running",
        WeOnHold: "Paused",
        WeComplete: "Done",
        WeClosed: "Done",
        WeCancelled: "Cancelled"
    },
    // Customer Service's return views (CustomerService ReturnFind): Approved is authorized and waits for the goods
    return: {
        ReturnCreated: "Draft",
        ReturnRequested: "Requested",
        ReturnApproved: "Authorized",
        ReturnShipped: "Shipped",
        ReturnReceived: "Received",
        ReturnCompleted: "Completed",
        ReturnManResp: "Manual response",
        ReturnCancelled: "Cancelled"
    }
}

const L = text => ec.l10n.localize(text)
const describe = statusId =>
    statusId
        ? L(ec.entity.find(STATUS).condition("statusId", statusId).useCache(true).disableAuthz().one()?.description || statusId)
        : ""
const supportCases = () => ec.resource.script("component://mr-mantle/service/mantle/request/SupportCases.js")
const idsOf = ids =>
    Array.from(
        new Set(
            Array.from(ids || [])
                .filter(id => id != null && id !== "")
                .map(String)
        )
    )

// How the cancelled quotes among orderIds ended: {orderId: "declined" | "withdrawn"}. Declined by the customer's decline (an
// issue ended SqeDeclined); else withdrawn by the seller when it was never placed; a placed order cancelled is not named.
function quoteEnds(orderIds) {
    const ids = idsOf(orderIds)
    const ends = {}
    if (!ids.length) return ends
    const declined = new Set(
        Array.from(
            ec.entity
                .find(ISSUE)
                .condition("orderId", "in", ids)
                .condition("endReasonEnumId", "SqeDeclined")
                .selectField("orderId")
                .disableAuthz()
                .list()
        ).map(row => row.orderId)
    )
    const orders = ec.entity
        .find(ORDER)
        .condition("orderId", "in", ids)
        .condition("statusId", "OrderCancelled")
        .selectField("orderId,placedDate")
        .disableAuthz()
        .list()
    for (const order of Array.from(orders))
        if (declined.has(order.orderId)) ends[order.orderId] = "declined"
        else if (order.placedDate == null) ends[order.orderId] = "withdrawn"
    return ends
}
// The orders among orderIds held only by Change holds (a purchase revision or an order change), as an array of ids.
function revisionHolds(orderIds) {
    const ids = idsOf(orderIds)
    if (!ids.length) return []
    const open = Array.from(
        ec.entity.find(HOLD).condition("orderId", "in", ids).condition("releasedDate", "is-null", null).disableAuthz().list()
    )
    const byOrder = {}
    for (const hold of open) (byOrder[hold.orderId] ??= []).push(hold.holdTypeEnumId)
    return Object.keys(byOrder).filter(orderId => byOrder[orderId].every(type => type === "OhtChange"))
}
// The agent labels of a workflow, {statusId: label}, its own mappings over the default workflow's (SupportCases.js mappings).
function workflowLabels(caseWorkflowId) {
    const key = (caseWorkflowId || defaultWorkflow) + "|" + (ec.user.locale || "")
    if (workflowCache.has(key)) return workflowCache.get(key)
    const labels = {}
    for (const row of Array.from(
        supportCases().execute("mappings", {caseWorkflowId: caseWorkflowId || defaultWorkflow}).mappingList || []
    ))
        if (row.agentLabel) labels[row.statusId] = L(row.agentLabel)
    workflowCache.set(key, labels)
    return labels
}
// The labels of a page of requests ({requestId, statusId}): a case's (a CaseProfile, read in one query) by its workflow, each
// workflow's mappings read once; any other request's, and any status its workflow does not map, the description.
function caseLabels(rows) {
    const list = Array.from(rows || []).filter(row => row?.requestId)
    const labels = {}
    let workflows = {}
    const byWorkflow = {}
    try {
        const ids = idsOf(list.map(row => row.requestId))
        if (ids.length)
            for (const profile of Array.from(
                ec.entity
                    .find(PROFILE)
                    .condition("requestId", "in", ids)
                    .selectField("requestId,caseWorkflowId")
                    .disableAuthz()
                    .list()
            ))
                workflows[profile.requestId] = profile.caseWorkflowId || defaultWorkflow
    } catch (error) {
        ec.logger.error("Status labels: the case profiles of " + list.length + " requests were not read: " + error.message)
        workflows = {}
    }
    for (const row of list) {
        const workflowId = workflows[row.requestId]
        let label = null
        if (workflowId)
            try {
                byWorkflow[workflowId] ??= workflowLabels(workflowId)
                label = byWorkflow[workflowId][row.statusId] || null
            } catch (error) {
                ec.logger.error(
                    "Status labels: case " + row.requestId + " workflow " + workflowId + " was not read: " + error.message
                )
                byWorkflow[workflowId] = {}
            }
        labels[row.requestId] = label || describe(row.statusId)
    }
    return labels
}

function statusLabel(statusId, kind, context) {
    if (statusId == null || statusId === "") return ""
    statusId = String(statusId)
    try {
        return labelOf(statusId, kind, context || {})
    } catch (error) {
        ec.logger.error(
            "Status labels: status " + statusId + " of kind " + kind + " fell back to its description: " + error.message
        )
        return describe(statusId)
    }
}
function labelOf(statusId, kind, given) {
    if (kind === "supportCase") {
        if (given.requestId) return caseLabels([{requestId: given.requestId, statusId}])[given.requestId]
        return workflowLabels(given.caseWorkflowId)[statusId] || describe(statusId)
    }
    // an awarded quote is past its quote statuses (a purchase order)
    if (kind === "supplierQuote") {
        if (given.awarded) return L("Awarded")
        if (given.expired) return L("Expired")
    }
    const table = words[kind]
    if (!table || !Object.hasOwn(table, statusId)) return describe(statusId)
    if (kind === "salesQuote" && statusId === "OrderCancelled") {
        const end = given.cancelEnd || (given.orderId ? quoteEnds([given.orderId])[given.orderId] : null)
        if (end === "declined") return L("Declined")
        if (end === "withdrawn") return L("Withdrawn")
    }
    if ((kind === "salesOrder" || kind === "purchaseOrder") && statusId === "OrderHold") {
        const inRevision = given.inRevision ?? (given.orderId ? revisionHolds([given.orderId]).length > 0 : false)
        if (inRevision) return L("In revision")
    }
    if (kind === "purchaseRequest" && statusId === "ReqSubmitted" && given.refused) return L("Refused")
    if (kind === "productionOperation" && ["WeInPlanning", "WeApproved"].includes(statusId) && given.ready != null)
        return L(given.ready ? "Ready" : "Blocked")
    return L(table[statusId])
}
function statusLabels(kind, context) {
    if (kind === "supportCase") {
        try {
            return workflowLabels(context?.caseWorkflowId)
        } catch (error) {
            ec.logger.error("Status labels: the case labels were not read: " + error.message)
            return {}
        }
    }
    const table = words[kind]
    if (!table) return {}
    return Object.fromEntries(Object.keys(table).map(statusId => [statusId, L(table[statusId])]))
}
function statusOptions(kind, statusIds) {
    const labels = statusLabels(kind)
    const ids = statusIds ? idsOf(statusIds) : Object.keys(labels)
    const seen = new Set()
    const options = []
    for (const statusId of ids) {
        const label = labels[statusId] ?? describe(statusId)
        if (seen.has(label)) continue
        seen.add(label)
        options.push({value: statusId, label})
    }
    return options
}
function requestStatusOptions() {
    const cases = statusLabels("supportCase")
    return Array.from(
        ec.entity.find(STATUS).condition("statusTypeId", "Request").orderBy("sequenceNum").useCache(true).disableAuthz().list()
    ).map(row => {
        const description = L(row.description || row.statusId)
        const caseWord = cases[row.statusId]
        return {value: row.statusId, label: caseWord && caseWord !== description ? description + " / " + caseWord : description}
    })
}

;({statusLabel, statusLabels, statusOptions, quoteEnds, revisionHolds, caseLabels, requestStatusOptions})
