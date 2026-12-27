// The words a user reads for a record's status (service/mantle/other/StatusLabels.js): each kind's words over Mantle's
// StatusItem descriptions, the context a status alone cannot give (a quote declined or withdrawn, an order held for its
// revision, an operation's readiness, a case's workflow), the description for a kind or a status it does not name, and the
// labels localized. Regression suite: these are the rules every chip, filter, history and board reads.
// Run: ./moq test mr-mantle --spec StatusLabels
const labels = () => ec.resource.script("component://mr-mantle/service/mantle/other/StatusLabels.js")
const ids = {
    declined: "STLBL_Q_DECLINED",
    withdrawn: "STLBL_Q_WITHDRAWN",
    placedCancelled: "STLBL_Q_CANCELLED",
    revision: "STLBL_O_REVISION",
    credit: "STLBL_O_CREDIT",
    caseRequest: "STLBL_CASE",
    plainRequest: "STLBL_REQUEST",
    workflow: "STLBL_CWF"
}
const make = (entity, fields) => ec.entity.makeValue(entity).setAll(fields).createOrUpdate()
const wipe = (entity, conditions) => ec.entity.find(entity).condition(conditions).disableAuthz().deleteAll()
const localized = [
    {original: "Released##Production", locale: "xx", localized: "xx released"},
    {original: "Awaiting approval", locale: "xx", localized: "xx awaiting approval"}
]
function clean() {
    for (const orderId of [ids.declined, ids.withdrawn, ids.placedCancelled, ids.revision, ids.credit]) {
        wipe("mantle.sales.quote.SalesQuoteIssue", {orderId})
        wipe("mantle.order.OrderHoldReason", {orderId})
        wipe("mantle.order.OrderHeader", {orderId})
    }
    wipe("mantle.request.support.CaseProfile", {requestId: ids.caseRequest})
    for (const requestId of [ids.caseRequest, ids.plainRequest]) wipe("mantle.request.Request", {requestId})
    wipe("mantle.request.support.CaseStatusMapping", {caseWorkflowId: ids.workflow})
    wipe("moqui.basic.StatusFlow", {statusFlowId: ids.workflow})
    for (const row of localized) wipe("moqui.basic.LocalizedMessage", {original: row.original, locale: row.locale})
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        clean()
        const past = new Date(Date.now() - 86400000)
        for (const orderId of [ids.declined, ids.withdrawn])
            make("mantle.order.OrderHeader", {orderId, statusId: "OrderCancelled", entryDate: past})
        // an order placed from its quote, then cancelled: an order's Cancelled, not a quote's end
        make("mantle.order.OrderHeader", {
            orderId: ids.placedCancelled,
            statusId: "OrderCancelled",
            entryDate: past,
            placedDate: past
        })
        for (const orderId of [ids.revision, ids.credit])
            make("mantle.order.OrderHeader", {orderId, statusId: "OrderHold", entryDate: past})
        // a quote declined after a revision; the withdrawn quote was never issued (withdraw#Quote of a proposed quote no issue
        // stood for): no issue tells it, its never being placed and not declined does
        make("mantle.sales.quote.SalesQuoteIssue", {
            salesQuoteIssueId: "STLBL_I1",
            orderId: ids.declined,
            endReasonEnumId: "SqeRevised",
            endedDate: past
        })
        make("mantle.sales.quote.SalesQuoteIssue", {
            salesQuoteIssueId: "STLBL_I2",
            orderId: ids.declined,
            endReasonEnumId: "SqeDeclined",
            endedDate: new Date()
        })
        // held for a revision only, and held for a revision and for credit
        make("mantle.order.OrderHoldReason", {
            orderHoldReasonId: "STLBL_H1",
            orderId: ids.revision,
            holdTypeEnumId: "OhtChange",
            placedDate: past
        })
        make("mantle.order.OrderHoldReason", {
            orderHoldReasonId: "STLBL_H2",
            orderId: ids.credit,
            holdTypeEnumId: "OhtChange",
            placedDate: past
        })
        make("mantle.order.OrderHoldReason", {
            orderHoldReasonId: "STLBL_H3",
            orderId: ids.credit,
            holdTypeEnumId: "OhtCredit",
            placedDate: past
        })
        make("mantle.order.OrderHoldReason", {
            orderHoldReasonId: "STLBL_H4",
            orderId: ids.revision,
            holdTypeEnumId: "OhtCredit",
            placedDate: past,
            releasedDate: past
        })
        // a case on a workflow of its own, whose In progress the agents call "Being worked"
        make("moqui.basic.StatusFlow", {statusFlowId: ids.workflow, statusTypeId: "Request", description: "Status labels spec"})
        make("mantle.request.support.CaseStatusMapping", {
            caseStatusMappingId: "STLBL_CSM",
            caseWorkflowId: ids.workflow,
            statusId: "ReqInProgress",
            agentLabel: "Being worked",
            customerLabel: "In progress",
            statusCategoryEnumId: "CscOpen",
            fromDate: past
        })
        for (const requestId of [ids.caseRequest, ids.plainRequest])
            make("mantle.request.Request", {requestId, requestTypeEnumId: "RqtSupport", statusId: "ReqInProgress"})
        make("mantle.request.support.CaseProfile", {requestId: ids.caseRequest, caseWorkflowId: ids.workflow, intakeDate: past})
        for (const row of localized) make("moqui.basic.LocalizedMessage", row)
    },
    cleanupSpec() {
        ec.artifactExecution.disableAuthz()
        clean()
    }
})

feature("each kind says its own words for a status, never the StatusItem description", {
    when() {
        const l = labels()
        const of = (kind, statusIds, context) => statusIds.map(statusId => l.statusLabel(statusId, kind, context))
        return {
            run: of("productionRun", [
                "WeInPlanning",
                "WeApproved",
                "WeInProgress",
                "WeOnHold",
                "WeComplete",
                "WeClosed",
                "WeCancelled"
            ]),
            operation: of("productionOperation", ["WeInProgress", "WeOnHold", "WeComplete", "WeApproved"]),
            ready: l.statusLabel("WeApproved", "productionOperation", {ready: true}),
            blocked: l.statusLabel("WeInPlanning", "productionOperation", {ready: false}),
            quote: of("salesQuote", ["OrderOpen", "OrderBeingChanged", "OrderProposed", "OrderPlaced", "OrderApproved"]),
            salesOrder: of("salesOrder", [
                "OrderOpen",
                "OrderPlaced",
                "OrderApproved",
                "OrderHold",
                "OrderRejected",
                "OrderCancelled"
            ]),
            purchaseOrder: of("purchaseOrder", ["OrderPlaced", "OrderSent", "OrderHold", "OrderCancelled"]),
            supplierQuote: of("supplierQuote", ["OrderRequested", "OrderProposed", "OrderRejected", "OrderCancelled"]),
            awarded: l.statusLabel("OrderPlaced", "supplierQuote", {awarded: true}),
            expired: l.statusLabel("OrderProposed", "supplierQuote", {expired: true}),
            salesRfq: of("salesRfq", ["ReqSubmitted", "ReqInProgress", "ReqCancelled"]),
            purchaseRfq: of("purchaseRfq", [
                "ReqDraft",
                "ReqSubmitted",
                "ReqReviewed",
                "ReqInProgress",
                "ReqCompleted",
                "ReqCancelled"
            ]),
            request: of("purchaseRequest", ["ReqDraft", "ReqSubmitted", "ReqInProgress", "ReqCompleted", "ReqCancelled"]),
            refused: l.statusLabel("ReqSubmitted", "purchaseRequest", {refused: true}),
            runMap: l.statusLabels("productionRun"),
            requestOptions: l.statusOptions("purchaseRequest", ["ReqInProgress", "ReqDraft"]),
            // a filter never repeats a word: one status for each label
            quoteOptions: l.statusOptions("salesQuote").map(option => option.label),
            returns: of("return", ["ReturnCreated", "ReturnRequested", "ReturnApproved", "ReturnManResp", "ReturnCancelled"])
        }
    },
    then(r) {
        r.run == ["Draft", "Released", "Running", "On hold", "Completed", "Closed", "Cancelled"]
        r.operation == ["Running", "Paused", "Done", "Not started"]
        r.ready == "Ready"
        r.blocked == "Blocked"
        r.quote == ["Draft", "Draft", "Proposed", "Accepted", "Accepted"]
        r.salesOrder == ["Draft", "Awaiting approval", "Approved", "On hold", "Rejected", "Cancelled"]
        r.purchaseOrder == ["Awaiting approval", "Sent", "On hold", "Cancelled"]
        r.supplierQuote == ["Awaiting the supplier", "Quoted", "Declined", "Not awarded"]
        r.awarded == "Awarded"
        r.expired == "Expired"
        r.salesRfq == ["Received", "Quoted", "Declined"]
        r.purchaseRfq == ["Draft", "Sent", "Reviewed", "Quoted", "Closed", "Cancelled"]
        r.request == ["Draft", "Submitted", "Approved", "Completed", "Cancelled"]
        r.refused == "Refused"
        r.runMap.WeInPlanning == "Draft" && r.runMap.WeApproved == "Released" && r.runMap.WeInProgress == "Running"
        r.quoteOptions == ["Draft", "Proposed", "Accepted", "Cancelled"]
        r.returns == ["Draft", "Requested", "Authorized", "Manual response", "Cancelled"]
        r.requestOptions ==
            [
                {value: "ReqInProgress", label: "Approved"},
                {value: "ReqDraft", label: "Draft"}
            ]
    }
})

feature("a kind or a status it does not name reads the StatusItem description", {
    when() {
        const l = labels()
        return {
            unknownKind: l.statusLabel("OrderPlaced", "noSuchKind"),
            unnamed: l.statusLabel("OrderWishList", "salesOrder"),
            unknownStatus: l.statusLabel("NoSuchStatus", "salesOrder"),
            empty: l.statusLabel(null, "salesOrder"),
            noMap: l.statusLabels("noSuchKind")
        }
    },
    then(r) {
        r.unknownKind == "Placed by Customer"
        r.unnamed == "Wish List"
        r.unknownStatus == "NoSuchStatus"
        r.empty == ""
        Object.keys(r.noMap).length == 0
    }
})

feature(
    "a cancelled quote is Declined by its issues, else Withdrawn when never placed; a held order In revision only for its Change holds",
    {
        when() {
            const l = labels()
            const quote = orderId => l.statusLabel("OrderCancelled", "salesQuote", {orderId})
            return {
                declined: quote(ids.declined),
                withdrawn: quote(ids.withdrawn),
                cancelled: quote(ids.placedCancelled),
                ends: l.quoteEnds([ids.declined, ids.withdrawn, ids.placedCancelled]),
                fromEnd: l.statusLabel("OrderCancelled", "salesQuote", {cancelEnd: "withdrawn"}),
                revision: l.statusLabel("OrderHold", "purchaseOrder", {orderId: ids.revision}),
                credit: l.statusLabel("OrderHold", "salesOrder", {orderId: ids.credit}),
                holds: l.revisionHolds([ids.revision, ids.credit]),
                given: l.statusLabel("OrderHold", "salesOrder", {inRevision: true})
            }
        },
        then(r) {
            r.declined == "Declined"
            r.withdrawn == "Withdrawn"
            r.cancelled == "Cancelled"
            r.ends == {[ids.declined]: "declined", [ids.withdrawn]: "withdrawn"}
            r.fromEnd == "Withdrawn"
            r.revision == "In revision"
            r.credit == "On hold"
            r.holds == [ids.revision]
            r.given == "In revision"
        }
    }
)

feature("a support case reads its workflow's agent label wherever it shows; a request that is not a case its description", {
    when() {
        const l = labels()
        return {
            ownWorkflow: l.statusLabel("ReqInProgress", "supportCase", {requestId: ids.caseRequest}),
            // a status the case's workflow does not map takes the default workflow's
            defaultMapping: l.statusLabel("ReqSubmitted", "supportCase", {requestId: ids.caseRequest}),
            notCase: l.statusLabel("ReqInProgress", "supportCase", {requestId: ids.plainRequest}),
            defaultMap: l.statusLabels("supportCase"),
            // a page at once: the profiles in one query, each workflow's mappings once
            page: l.caseLabels([
                {requestId: ids.caseRequest, statusId: "ReqInProgress"},
                {requestId: ids.plainRequest, statusId: "ReqInProgress"}
            ]),
            ownMap: l.statusLabels("supportCase", {caseWorkflowId: ids.workflow})
        }
    },
    then(r) {
        r.ownWorkflow == "Being worked"
        r.defaultMapping == "New"
        r.notCase == "In Progress"
        r.defaultMap.ReqSubmitted == "New" && r.defaultMap.ReqInProgress == "In progress"
        r.page == {[ids.caseRequest]: "Being worked", [ids.plainRequest]: "In Progress"}
        r.ownMap.ReqInProgress == "Being worked" && r.ownMap.ReqSubmitted == "New"
    }
})

feature("the labels are localized in the user's language", {
    when() {
        const before = ec.user.locale
        ec.user.setLocale("xx")
        try {
            return {
                released: labels().statusLabel("WeApproved", "productionRun"),
                awaiting: labels().statusLabels("purchaseOrder").OrderPlaced,
                untranslated: labels().statusLabel("WeInProgress", "productionRun")
            }
        } finally {
            ec.user.setLocale(before)
        }
    },
    then(r) {
        r.released == "xx released"
        r.awaiting == "xx awaiting approval"
        r.untranslated == "Running"
    }
})

// The statusColor seed (Big-Reviews1 5.1, Q8; plans/archive/big-reviews1/status-colors.tsv): a status the maps agreed on keeps its
// color where the framework's word guess differs, the ones the maps disagreed on take the rule, and cancelled is grey.
feature("Mantle's statuses carry the seeded colors, which win over the word guess", {
    when() {
        const statusIdList = [
            "OrderPlaced",
            "AstQuarantine",
            "ApvApproved",
            "ReqSubmitted",
            "ShipShipped",
            "InvoiceWriteOff",
            "InvoiceCancelled",
            "PmntCancelled"
        ]
        return ec.service
            .sync()
            .name("org.moqui.ui.StatusServices.get#StatusColors")
            .parameter("statusIdList", statusIdList)
            .call().colors
    },
    then(r) {
        r.OrderPlaced == "warning"
        r.AstQuarantine == "negative"
        r.ApvApproved == "positive"
        r.ReqSubmitted == "warning"
        r.ShipShipped == "info"
        r.InvoiceWriteOff == "negative"
        r.InvoiceCancelled == "grey-7"
        r.PmntCancelled == "grey-7"
    }
})
