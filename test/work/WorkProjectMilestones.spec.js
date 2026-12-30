// IronStone Projects billing, second part (design-projects.md §4 ProjectMoney and MilestoneDetail, §10 OrderDetail and Unbilled's
// Milestones due, §14 the project estimate, §15 Milestone approval and Milestone billing share; impl-projects.md P8b): the order line a
// project fulfils (mantle.work.ProjectServices.link#ProjectOrderItem), the estimate sent for approval (get#ProjectEstimate,
// send#EstimateForApproval: a file of the Estimate milestone and its gate's request) and its approval moving the project and its order
// on, milestone gates (store#MilestoneGate, request#, approve#, refuse#MilestoneApproval: an approval of the one model, kind WakMilestone,
// with its MilestoneApprovalFact; never decided by the one who asked, a manager recording the approver's decision for them;
// update#Milestone refusing a gated milestone whose approval does not hold), billing shares (store#MilestoneShare, get#MilestoneBilling), what is due (get#UnbilledSummary's milestones), a share on
// a client invoice (mantle.account.InvoiceServices.create#MilestoneInvoiceItems: WorkEffortBilling, OrderItemBilling) with approved time
// on the same invoice, a removed line and a cancelled invoice making the shares due again, and the project's money
// (get#ProjectMoneySummary). New spec, no Groovy original.
// In a Work group project of its own (TMS: john.doe its manager, joe.developer a programmer, Biziwork Services the vendor, a client
// organization of its own and its contact as the ClientManager, who has no user), in May 2027.
const PROJECT = "mantle.work.ProjectServices"
const INVOICE = "mantle.account.InvoiceServices"
const TS = "mantle.work.TimesheetServices"
const CLIENT = "TMS_CLIENT"
const CONTACT = "TMS_CONTACT"
const at = (month, day, hour, minute) => Number(String(ec.l10n.parseTimestamp(`2027-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")} `
        + `${String(hour).padStart(2, "0")}:${String(minute || 0).padStart(2, "0")}:00.000`, "yyyy-MM-dd HH:mm:ss.SSS")))
const NOW = at(5, 21, 16)
const made = {}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(NOW)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
        ec.user.setEffectiveTime(NOW)
    },
    cleanupSpec() {
        ec.artifactExecution.disableAuthz()
        try {
            for (const link of ec.entity.find("mantle.work.effort.WorkEffortInvoice").condition("workEffortId", "in", ["TMS", "TMK"]).list()) {
                const invoice = one("mantle.account.invoice.Invoice", { invoiceId: link.invoiceId })
                if (invoice && invoice.statusId !== "InvoiceCancelled") call("update#mantle.account.invoice.Invoice", {
                    invoiceId: invoice.invoiceId,
                    lastUpdatedStamp: invoice.lastUpdatedStamp,
                    statusId: "InvoiceCancelled"
                })
            }
            // shares in dinars still due would leave Home's unbilled amount, in one currency only, without a total
            ec.entity.find("mantle.order.OrderItemWorkEffort").condition("workEffortId", "in", Array.from(ec.entity.find("mantle.work.effort.WorkEffort")
                .condition("rootWorkEffortId", "TMK").list(), (row) => row.workEffortId).concat("TMK")).deleteAll()
            for (const rate of ec.entity.find("mantle.humanres.rate.RateAmount").condition("workEffortId", "in", ["TMS", "TMK"]).list()) { rate.thruDate = rate.fromDate; rate.update() }
            for (const workEffortId of ["TMS", "TMK"]) {
                const project = one("mantle.work.effort.WorkEffort", { workEffortId })
                if (project) { project.statusId = "WeCancelled"; project.update() }
            }
        } finally { ec.artifactExecution.enableAuthz() }
        ec.user.setEffectiveTime(null)
    },
})

function errorOf(name, params) {
    try { call(name, params) } catch (e) { const thrown = String(e.message); ec.message.clearErrors(); return thrown }
    const errors = ec.message.hasError() ? ec.message.getErrorsString() : null
    ec.message.clearErrors()
    return errors
}
function as(username, run) {
    login(username)
    ec.user.setEffectiveTime(NOW)
    try { return run() } finally { login("john.doe"); ec.user.setEffectiveTime(NOW) }
}
const one = (entityName, fields) => ec.entity.find(entityName).condition(fields).one()
const dec = (value) => value == null ? null : String(toDecimal(value).setScale(2, "HALF_UP"))
const statusOf = (workEffortId) => one("mantle.work.effort.WorkEffort", { workEffortId }).statusId
const billing = (parameters) => call(`${PROJECT}.get#MilestoneBilling`, parameters)
const shareOf = (milestoneId) => billing({ workEffortId: milestoneId }).shareList[0]
const OTHER_VENDOR = "TMS_OTHER_VENDOR"
const unbilledRow = () => call(`${PROJECT}.get#UnbilledSummary`, { workEffortId: "TMS", withEntries: true }).projectList[0]

feature("a client project in planning with a work breakdown, its client rate, and a sales order line it fulfils, linked by link#ProjectOrderItem", {
    when() {
        call(`${PROJECT}.create#Project`, { workEffortId: "TMS", workEffortName: "Milestone walk", visibilityEnumId: "WevWorkGroup" })
        call("update#mantle.work.effort.WorkEffort", { workEffortId: "TMS", statusId: "WeInPlanning", ownerPartyId: "ORG_ZIZI_SERVICES", costUomId: "USD" })
        if (!one("mantle.party.Party", { partyId: CLIENT })) {
            call("create#mantle.party.Party", { partyId: CLIENT, partyTypeEnumId: "PtyOrganization" })
            call("create#mantle.party.Organization", { partyId: CLIENT, organizationName: "Milestone Walk Client" })
            call("create#mantle.party.PartyRole", { partyId: CLIENT, roleTypeId: "Customer" })
            call("create#mantle.party.Party", { partyId: CONTACT, partyTypeEnumId: "PtyPerson" })
            call("create#mantle.party.Person", { partyId: CONTACT, firstName: "Mila", lastName: "Walker" })
        }
        for (const [partyId, roleTypeId] of [["EX_JOHN_DOE", "ProjectManager"], ["ORG_ZIZI_JD", "Programmer"], ["ORG_ZIZI_SERVICES", "Vendor"], [CLIENT, "Customer"],
                [CONTACT, "ClientManager"]])
            call("create#mantle.work.effort.WorkEffortParty", { workEffortId: "TMS", partyId, roleTypeId, fromDate: at(1, 1, 0), statusId: "WeptAssigned" })
        const task = (name, hours, parent) => call("mantle.work.TaskServices.create#Task", { rootWorkEffortId: "TMS", parentWorkEffortId: parent || null,
            workEffortName: name, estimatedWorkTime: hours }).workEffortId
        made.design = task("Design", null)
        made.wire = task("Wireframes", 12, made.design)
        made.mock = task("Mockups", 8, made.design)
        made.build = task("Build", 40)
        call("mantle.humanres.RateServices.create#RateAmount", { workEffortId: "TMS", ratePurposeEnumId: "RaprClient", rateTypeEnumId: "RatpStandard",
            timePeriodUomId: "TF_hr", rateCurrencyUomId: "USD", rateAmount: 150, fromDate: at(1, 1, 0) })
        // the sales order of the work, open (not placed): one line of 10,000
        made.orderId = call("mantle.order.OrderServices.create#Order", { customerPartyId: CLIENT, vendorPartyId: "ORG_ZIZI_SERVICES", currencyUomId: "USD",
            orderName: "Milestone walk" }).orderId
        made.partSeq = one("mantle.order.OrderPart", { orderId: made.orderId }).orderPartSeqId
        // work counted by the hour and sold by the day
        call("create#mantle.product.Product", { productId: "TMS_WORK", productTypeEnumId: "PtService", amountUomId: "TF_hr" })
        made.lineSeq = call("mantle.order.OrderServices.create#OrderItem", { orderId: made.orderId, orderPartSeqId: made.partSeq, itemTypeEnumId: "ItemServiceProduct",
            productId: "TMS_WORK", quantityUomId: "TF_day", itemDescription: "Milestone walk, fixed fee", quantity: 1, unitAmount: 10000 }).orderItemSeqId
        call(`${PROJECT}.link#ProjectOrderItem`, { workEffortId: "TMS", orderId: made.orderId, orderItemSeqId: made.lineSeq })
        // a recurring base of the client (impl-sales P16 review) is never a project's: its generated orders are
        const baseId = call("mantle.order.OrderServices.create#Order", { customerPartyId: CLIENT, vendorPartyId: "ORG_ZIZI_SERVICES", currencyUomId: "USD",
            orderName: "Milestone walk, recurring" }).orderId
        const baseLine = call("mantle.order.OrderServices.create#OrderItem", { orderId: baseId, orderPartSeqId: one("mantle.order.OrderPart", { orderId: baseId }).orderPartSeqId,
            itemTypeEnumId: "ItemServiceProduct", itemDescription: "Monthly retainer", quantity: 1, unitAmount: 500 }).orderItemSeqId
        call("update#mantle.order.OrderHeader", { orderId: baseId, orderPurposeEnumId: "OrpRecurringTemplate" })
        const baseRefused = errorOf(`${PROJECT}.link#ProjectOrderItem`, { workEffortId: "TMS", orderId: baseId, orderItemSeqId: baseLine })
        // another organization's order to the same client is not the project's (SEC-BOS-95)
        if (!one("mantle.party.Party", { partyId: OTHER_VENDOR })) {
            call("create#mantle.party.Party", { partyId: OTHER_VENDOR, partyTypeEnumId: "PtyOrganization", ownerPartyId: OTHER_VENDOR })
            call("create#mantle.party.Organization", { partyId: OTHER_VENDOR, organizationName: "Milestone Walk Other Vendor" })
        }
        const otherId = call("mantle.order.OrderServices.create#Order", { customerPartyId: CLIENT, vendorPartyId: OTHER_VENDOR, currencyUomId: "USD",
            orderName: "Milestone walk, another vendor" }).orderId
        const otherLine = call("mantle.order.OrderServices.create#OrderItem", { orderId: otherId, orderPartSeqId: one("mantle.order.OrderPart", { orderId: otherId }).orderPartSeqId,
            itemTypeEnumId: "ItemServiceProduct", itemDescription: "Their work", quantity: 1, unitAmount: 900 }).orderItemSeqId
        const otherRefused = errorOf(`${PROJECT}.link#ProjectOrderItem`, { workEffortId: "TMS", orderId: otherId, orderItemSeqId: otherLine })
        return { link: one("mantle.order.OrderItemWorkEffort", { orderId: made.orderId, orderItemSeqId: made.lineSeq, workEffortId: "TMS" }), baseRefused,
            baseLink: one("mantle.order.OrderItemWorkEffort", { orderId: baseId, orderItemSeqId: baseLine, workEffortId: "TMS" }), otherRefused,
            otherLink: one("mantle.order.OrderItemWorkEffort", { orderId: otherId, orderItemSeqId: otherLine, workEffortId: "TMS" }) }
    },
    then({ link, baseRefused, baseLink, otherRefused, otherLink }) {
        link != null
        String(baseRefused).includes("RECURRING_TEMPLATE")
        baseLink == null
        String(otherRefused).includes("not from the project's organization")
        otherLink == null
    },
})

feature("the estimate: the breakdown to depth 2 with roll-up hours at the client rate, the order line, the total", {
    when() { return call(`${PROJECT}.get#ProjectEstimate`, { workEffortId: "TMS", depth: 2 }) },
    then({ estimate, estimateHtml }) {
        estimate.clientName == "Milestone Walk Client"
        estimate.lineList.map((line) => line.workEffortName + " " + line.level + " " + dec(line.hours)) == ["Design 1 20.00", "Wireframes 2 12.00", "Mockups 2 8.00", "Build 1 40.00"]
        dec(estimate.totalHours) == "60.00"
        dec(estimate.totalAmount) == "9000.00"
        dec(estimate.lineList[0].amount) == "3000.00"
        estimate.orderLineList.length == 1 && dec(estimate.orderLineList[0].total) == "10000.00"
        estimateHtml.includes("Wireframes") && estimateHtml.includes("$9,000.00")
    },
})

feature("the estimate sent for approval: the Estimate milestone made with a gate to the ClientManager, the file kept, its approval requested, the order a quote", {
    when() {
        const out = call(`${PROJECT}.send#EstimateForApproval`, { workEffortId: "TMS", depth: 2, comments: "The estimate for May" })
        made.estimateId = out.milestoneId
        const content = one("mantle.work.effort.WorkEffortContent", { workEffortContentId: out.workEffortContentId })
        const approval = one("mantle.approval.Approval", { approvalId: out.approvalId })
        const fact = one("mantle.work.effort.MilestoneApprovalFact", { approvalId: out.approvalId })
        const access = call(`${PROJECT}.get#MilestoneApprovalAccess`, { workEffortId: made.estimateId })
        return { out, content, text: content ? ec.resource.getLocationReference(content.contentLocation).getText() : "", approval, fact, access,
            profile: one("mantle.work.effort.ProjectProfile", { workEffortId: "TMS" }),
            order: one("mantle.order.OrderHeader", { orderId: made.orderId }) }
    },
    then({ out, content, text, approval, fact, access, profile, order }) {
        made.estimateId == "TMS-MS-1"
        profile.estimateMilestoneId == made.estimateId
        content.contentTypeEnumId == "WectEstimate" && content.workEffortId == made.estimateId
        text.includes("Mockups") && text.includes("Milestone Walk Client")
        approval.statusId == "ApvPending" && approval.approvalKindEnumId == "WakMilestone" && approval.recordId == made.estimateId
        fact.approverPartyId == CONTACT && fact.workEffortContentId == out.workEffortContentId
        approval.justification == "The estimate for May"
        access.gate.required == true && access.gate.awaiting == true && access.gate.approverName == "Mila Walker"
        order.statusId == "OrderProposed"
    },
})

feature("joe may not decide the estimate; john.doe, who sent it, may not record the client's answer; joe as a milestone approver records it: the Estimate reached, the project Approved, the order Approved", {
    when() {
        const joeDecides = as("joe.developer", () => errorOf(`${PROJECT}.approve#MilestoneApproval`, { workEffortId: made.estimateId }))
        // the one who asked does not enter the approver's answer to it (M5: a second person)
        const johnRecords = errorOf(`${PROJECT}.approve#MilestoneApproval`, { workEffortId: made.estimateId, comments: "Approved by phone" })
        // joe, given MILESTONE_APPROVE for this, records the client's approval
        call("create#moqui.security.UserGroup", { userGroupId: "TMS_MILESTONE_RECORDER", description: "Milestone walk recorder" })
        call("create#moqui.security.UserGroupPermission", { userGroupId: "TMS_MILESTONE_RECORDER", userPermissionId: "MILESTONE_APPROVE", fromDate: "2000-01-01 00:00:00" })
        call("create#moqui.security.UserGroupMember", { userGroupMemberId: "TMS_MILESTONE_RECORDER_JD", userGroupId: "TMS_MILESTONE_RECORDER", userId: "ORG_ZIZI_JD", fromDate: "2000-01-01 00:00:00" })
        // Milestone and money authority cannot send an estimate of an invisible project.
        call("create#moqui.security.UserGroupPermission", { userGroupId: "TMS_MILESTONE_RECORDER", userPermissionId: "TIME_ENTRY_RATE", fromDate: 0 })
        call("create#mantle.work.effort.WorkEffort", { workEffortId: "TMS_PRIVATE", workEffortTypeEnumId: "WetProject",
            visibilityEnumId: "WevRestricted", workEffortName: "Other team" })
        const outside = as("joe.developer", () => errorOf(`${PROJECT}.send#EstimateForApproval`, { workEffortId: "TMS_PRIVATE" }))
        let out
        try { out = as("joe.developer", () => call(`${PROJECT}.approve#MilestoneApproval`, { workEffortId: made.estimateId, comments: "Approved by phone" })) }
        finally { call("delete#moqui.security.UserGroupMember", { userGroupMemberId: "TMS_MILESTONE_RECORDER_JD" }) }
        return { joeDecides, johnRecords, outside, out, approval: one("mantle.approval.Approval", { approvalId: out.approvalId }),
            decision: one("mantle.approval.ApprovalDecision", { approvalId: out.approvalId }),
            estimate: statusOf(made.estimateId), project: statusOf("TMS"), order: one("mantle.order.OrderHeader", { orderId: made.orderId }) }
    },
    then({ joeDecides, johnRecords, outside, out, approval, decision, estimate, project, order }) {
        outside.includes("Project TMS_PRIVATE is not available")
        joeDecides.includes("Only the approver")
        johnRecords.includes("may not record the answer to your own request")
        // the client's decision, recorded for them by joe: the contact's party decides, joe is its recorder
        approval.statusId == "ApvApproved"
        decision.decidedByPartyId == CONTACT && decision.decidedByUserId == null && decision.recordedByUserId == "ORG_ZIZI_JD"
        decision.reason == "Approved by phone"
        estimate == "WeComplete"
        out.projectMoved == true && project == "WeApproved"
        order.statusId == "OrderApproved"
    },
})

feature("billing shares: Design 30% of the line, Delivery a fixed 7,000; a share passing the line's total is refused", {
    when() {
        call("update#mantle.work.effort.WorkEffort", { workEffortId: "TMS", statusId: "WeInProgress" })
        made.msDesign = call(`${PROJECT}.create#Milestone`, { rootWorkEffortId: "TMS", workEffortName: "Design sign-off", statusId: "WeInProgress",
            estimatedCompletionDate: at(5, 14, 17) }).workEffortId
        made.msDelivery = call(`${PROJECT}.create#Milestone`, { rootWorkEffortId: "TMS", workEffortName: "Delivery", statusId: "WeInProgress",
            estimatedCompletionDate: at(6, 30, 17) }).workEffortId
        const line = { orderId: made.orderId, orderItemSeqId: made.lineSeq }
        call(`${PROJECT}.store#MilestoneShare`, Object.assign({ workEffortId: made.msDesign, invoicePercent: 30 }, line))
        call(`${PROJECT}.store#MilestoneShare`, Object.assign({ workEffortId: made.msDelivery, invoiceAmount: 7000 }, line))
        const over = errorOf(`${PROJECT}.store#MilestoneShare`, Object.assign({ workEffortId: made.estimateId, invoicePercent: 1 }, line))
        return { over, out: billing({ rootWorkEffortId: "TMS" }) }
    },
    then({ over, out }) {
        over.includes("pass its total")
        out.shareList.length == 2
        out.shareList.map((share) => share.milestoneName + " " + dec(share.amount) + " " + dec(share.percent)) == ["Design sign-off 3000.00 30.00", "Delivery 7000.00 70.00"]
        out.shareList.every((share) => !share.due && !share.billed)
        out.lineList.length == 1 && dec(out.lineList[0].sharedAmount) == "10000.00"
    },
})

feature("Design's gate: the ClientManager approves; reaching it before approval is refused; refused with a reason, asked again and approved, it is reached", {
    when() {
        call(`${PROJECT}.store#MilestoneGate`, { workEffortId: made.msDesign, approvalRequired: "Y", approverPartyId: CONTACT })
        const reachEarly = errorOf(`${PROJECT}.update#Milestone`, { workEffortId: made.msDesign, statusId: "WeComplete" })
        const first = as("joe.developer", () => call(`${PROJECT}.request#MilestoneApproval`, { workEffortId: made.msDesign, comments: "Designs are in the drive" }).approvalId)
        call(`${PROJECT}.refuse#MilestoneApproval`, { workEffortId: made.msDesign, reason: "The mobile mockups are missing" })
        const refused = one("mantle.approval.Approval", { approvalId: first })
        const refusal = one("mantle.approval.ApprovalDecision", { approvalId: first })
        const afterRefusal = statusOf(made.msDesign)
        const notice = one("moqui.security.user.NotificationMessage", { topic: "MilestoneDecision", recordId: made.msDesign })
        as("joe.developer", () => call(`${PROJECT}.request#MilestoneApproval`, { workEffortId: made.msDesign }))
        const notDue = shareOf(made.msDesign)
        // an approval of another kind on the milestone is no gate's: named by its id, approving or refusing it is refused and
        // decides nothing (plans/archive/Big-Reviews1.md 1.3)
        const otherKind = call("create#mantle.approval.Approval", { approvalKindEnumId: "WakDowntime", recordEntityName: "mantle.work.effort.WorkEffort",
            recordId: made.msDesign, statusId: "ApvPending" }).approvalId
        const otherApproved = errorOf(`${PROJECT}.approve#MilestoneApproval`, { approvalId: otherKind })
        const otherRefused = errorOf(`${PROJECT}.refuse#MilestoneApproval`, { approvalId: otherKind, reason: "Not this one" })
        const otherLeft = statusOf(made.msDesign)
        call("delete#mantle.approval.Approval", { approvalId: otherKind })
        call(`${PROJECT}.approve#MilestoneApproval`, { workEffortId: made.msDesign })
        return { reachEarly, refused, refusal, afterRefusal, notice, notDue, otherApproved, otherRefused, otherLeft,
            reached: one("mantle.work.effort.WorkEffort", { workEffortId: made.msDesign }), share: shareOf(made.msDesign) }
    },
    then({ reachEarly, refused, refusal, afterRefusal, notice, notDue, otherApproved, otherRefused, otherLeft, reached, share }) {
        otherApproved.includes("No approval waits on this milestone")
        otherRefused.includes("No approval waits on this milestone")
        otherLeft == "WeInProgress"
        reachEarly.includes("needs approval before it is reached")
        refused.statusId == "ApvRefused" && refusal.reason == "The mobile mockups are missing" && refusal.decidedByPartyId == CONTACT
        afterRefusal == "WeInProgress"
        notice != null
        notDue.awaiting == true && notDue.due == false
        reached.statusId == "WeComplete" && reached.actualCompletionDate != null
        share.due == true && share.approved == true
    },
})

feature("Acceptance's gate: john may not approve his own request; a gate given to another approver withdraws it; the client's approval recorded by john reaches it, and once the gate names another approver it is not reached again unasked", {
    when() {
        const id = call(`${PROJECT}.create#Milestone`, { rootWorkEffortId: "TMS", workEffortName: "Acceptance", statusId: "WeInProgress",
            estimatedCompletionDate: at(6, 15, 17) }).workEffortId
        call(`${PROJECT}.store#MilestoneGate`, { workEffortId: id, approvalRequired: "Y", approverPartyId: "EX_JOHN_DOE" })
        const own = call(`${PROJECT}.request#MilestoneApproval`, { workEffortId: id }).approvalId
        const selfRefused = errorOf(`${PROJECT}.approve#MilestoneApproval`, { workEffortId: id })
        call(`${PROJECT}.store#MilestoneGate`, { workEffortId: id, approvalRequired: "Y", approverPartyId: CONTACT })
        const withdrawn = one("mantle.approval.Approval", { approvalId: own })
        const asked = as("joe.developer", () => call(`${PROJECT}.request#MilestoneApproval`, { workEffortId: id }).approvalId)
        call(`${PROJECT}.approve#MilestoneApproval`, { workEffortId: id })
        const reached = statusOf(id)
        const decision = one("mantle.approval.ApprovalDecision", { approvalId: asked })
        // opened again and given to another approver: the client's approval no longer holds at the action
        call(`${PROJECT}.update#Milestone`, { workEffortId: id, statusId: "WeInProgress" })
        call(`${PROJECT}.store#MilestoneGate`, { workEffortId: id, approvalRequired: "Y", approverPartyId: "EX_JOHN_DOE" })
        const reachAgain = errorOf(`${PROJECT}.update#Milestone`, { workEffortId: id, statusId: "WeComplete" })
        const gate = call(`${PROJECT}.get#MilestoneApprovalAccess`, { workEffortId: id }).gate
        errorOf(`${PROJECT}.update#Milestone`, { workEffortId: id, statusId: "WeCancelled" })
        return { selfRefused, withdrawn, reached, decision, reachAgain, gate }
    },
    then({ selfRefused, withdrawn, reached, decision, reachAgain, gate }) {
        selfRefused.includes("may not decide your own request")
        withdrawn.statusId == "ApvSuperseded" && withdrawn.closeReason == "The gate was given to another approver"
        reached == "WeComplete"
        decision.decidedByPartyId == CONTACT && decision.recordedByUserId == "EX_JOHN_DOE"
        reachAgain.includes("needs approval before it is reached")
        gate.approved == false && gate.approval.statusId == "ApvApproved"
    },
})

feature("Unbilled lists the project for its share due even with no time; create#MilestoneInvoiceItems bills it once, with WorkEffortBilling and OrderItemBilling", {
    when() {
        const row = unbilledRow()
        const out = call(`${INVOICE}.create#MilestoneInvoiceItems`, { workEffortId: made.msDesign, invoiceDate: NOW, settlementTermId: "Net30" })
        made.invoiceId = out.invoiceId
        const items = Array.from(ec.entity.find("mantle.account.invoice.InvoiceItem").condition("invoiceId", made.invoiceId).list())
        const again = errorOf(`${INVOICE}.create#MilestoneInvoiceItems`, { workEffortId: made.msDesign })
        return { row, out, items, again, invoice: one("mantle.account.invoice.Invoice", { invoiceId: made.invoiceId }),
            web: one("mantle.work.effort.WorkEffortBilling", { workEffortId: made.msDesign, invoiceId: made.invoiceId }),
            oib: one("mantle.order.OrderItemBilling", { orderId: made.orderId, invoiceId: made.invoiceId }),
            link: one("mantle.work.effort.WorkEffortInvoice", { workEffortId: "TMS", invoiceId: made.invoiceId }), share: shareOf(made.msDesign), after: unbilledRow() }
    },
    then({ row, out, items, again, invoice, web, oib, link, share, after }) {
        row.entryCount == 0 && row.milestoneDueCount == 1 && dec(row.milestoneDueAmount) == "3000.00"
        row.canInvoice == true && row.timeReady == false
        out.invoiceItemCreatedCount == 1 && dec(out.amount) == "3000.00"
        invoice.statusId == "InvoiceInProcess" && invoice.toPartyId == CLIENT && invoice.fromPartyId == "ORG_ZIZI_SERVICES"
        dec(invoice.invoiceTotal) == "3000.00" && invoice.settlementTermId == "Net30"
        items.length == 1 && items[0].itemTypeEnumId == "ItemServiceProduct"
        items[0].description == "Design sign-off: 30% of Milestone walk, fixed fee"
        dec(web.percentage) == "30.00"
        String(toDecimal(oib.quantity).setScale(2, "HALF_UP")) == "0.30" && oib.orderItemSeqId == made.lineSeq
        // what the share came to, which the rest of the line is counted from
        dec(oib.partAmount) == "3000.00"
        link != null
        again.includes("is billed on invoice")
        share.billed == true && share.invoiceId == made.invoiceId && share.due == false
        after == null || after.milestoneDueCount == 0
    },
})

feature("approved time and the reached Delivery share on one invoice: the time's lines and the milestone's, the milestone line removed is due again", {
    when() {
        made.entry = call("mantle.work.TimeServices.store#TimeEntry", { partyId: "ORG_ZIZI_JD", workEffortId: made.build, fromDate: at(5, 17, 9), thruDate: at(5, 17, 13), hours: 4,
            rateTypeEnumId: "RatpStandard", workTypeEnumId: "WktpDevelopment", comments: "Build start" }).timeEntryId
        const sheet = one("mantle.work.time.TimeEntry", { timeEntryId: made.entry }).timesheetId
        as("joe.developer", () => call(`${TS}.submit#Timesheet`, { timesheetId: sheet }))
        call(`${TS}.approve#Timesheet`, { timesheetId: sheet, recordRevision: call("mantle.work.TimesheetServices.get#TimesheetAccess", {timesheetId: sheet}).recordRevision })
        call(`${PROJECT}.update#Milestone`, { workEffortId: made.msDelivery, statusId: "WeComplete" })
        const ready = unbilledRow()
        call(`${INVOICE}.create#MilestoneInvoiceItems`, { workEffortId: made.msDelivery, invoiceId: made.invoiceId })
        call(`${INVOICE}.create#ProjectInvoiceItems`, { workEffortId: "TMS", invoiceId: made.invoiceId, approvedOnly: true, billableOnly: true, timeEntryIdList: [made.entry] })
        const invoice = one("mantle.account.invoice.Invoice", { invoiceId: made.invoiceId })
        const detail = call(`${INVOICE}.get#InvoiceTimeDetail`, { invoiceId: made.invoiceId })
        const deliveryLine = one("mantle.work.effort.WorkEffortBilling", { workEffortId: made.msDelivery, invoiceId: made.invoiceId })
        call(`${INVOICE}.delete#InvoiceItem`, { invoiceId: made.invoiceId, invoiceItemSeqId: deliveryLine.invoiceItemSeqId })
        ec.message.clearErrors()
        return { ready, invoice, detail, share: shareOf(made.msDelivery), web: one("mantle.work.effort.WorkEffortBilling", { workEffortId: made.msDelivery, invoiceId: made.invoiceId }),
            total: one("mantle.account.invoice.Invoice", { invoiceId: made.invoiceId }).invoiceTotal }
    },
    then({ ready, invoice, detail, share, web, total }) {
        ready.timeReady == true && ready.milestoneDueCount == 1 && dec(ready.readyAmount) == "600.00"
        // 3,000 and 7,000 of the shares, 4 h at 150
        dec(invoice.invoiceTotal) == "10600.00"
        detail.entryList.length == 1 && dec(detail.hours) == "4.00"
        share.due == true && share.billed == false
        web == null
        dec(total) == "3600.00"
    },
})

feature("the project's money: the caps against the actuals, the invoice, the order contracted, the shares billed and due", {
    when() {
        call("update#mantle.work.effort.WorkEffort", { workEffortId: "TMS", totalTimeAllowed: 80, totalClientCostAllowed: 10000 })
        return { summary: call(`${PROJECT}.get#ProjectMoneySummary`, { workEffortId: "TMS" }).summary }
    },
    then({ summary }) {
        summary.clientName == "Milestone Walk Client" && summary.currencyUomId == "USD"
        dec(summary.hoursBudget) == "80.00" && dec(summary.clientBudget) == "10000.00"
        dec(summary.actualHours) == "4.00"
        summary.invoiceList.length == 1 && summary.invoiceList[0].invoiceId == made.invoiceId
        dec(summary.invoiced) == "3600.00"
        dec(summary.contracted) == "10000.00"
        dec(summary.sharesBilled) == "3000.00" && dec(summary.sharesDue) == "7000.00"
        dec(summary.unbilledAmount) == "0.00"
    },
})

feature("cancelling the invoice makes Design's share due again and frees the time", {
    when() {
        call("update#mantle.account.invoice.Invoice", {
            invoiceId: made.invoiceId,
            lastUpdatedStamp: one("mantle.account.invoice.Invoice", {invoiceId: made.invoiceId}).lastUpdatedStamp,
            statusId: "InvoiceCancelled"
        })
        return { share: shareOf(made.msDesign), entry: one("mantle.work.time.TimeEntry", { timeEntryId: made.entry }), row: unbilledRow() }
    },
    then({ share, entry, row }) {
        share.due == true && share.billed == false
        entry.invoiceId == null
        row.milestoneDueCount == 2 && dec(row.milestoneDueAmount) == "10000.00" && row.readyCount == 1
    },
})

// Big-Reviews1 3.6: a client in dinars is billed in fils, not in hundredths of a dinar
feature("a project in dinars: the estimate, the order line, its shares and the invoice agree to three decimals", {
    when() {
        call(`${PROJECT}.create#Project`, { workEffortId: "TMK", workEffortName: "Dinar walk", visibilityEnumId: "WevWorkGroup" })
        call("update#mantle.work.effort.WorkEffort", { workEffortId: "TMK", statusId: "WeInProgress", ownerPartyId: "ORG_ZIZI_SERVICES", costUomId: "KWD" })
        for (const [partyId, roleTypeId] of [["EX_JOHN_DOE", "ProjectManager"], ["ORG_ZIZI_SERVICES", "Vendor"], [CLIENT, "Customer"]])
            call("create#mantle.work.effort.WorkEffortParty", { workEffortId: "TMK", partyId, roleTypeId, fromDate: at(1, 1, 0), statusId: "WeptAssigned" })
        call("mantle.work.TaskServices.create#Task", { rootWorkEffortId: "TMK", workEffortName: "Design", estimatedWorkTime: 0.5 })
        call("mantle.humanres.RateServices.create#RateAmount", { workEffortId: "TMK", ratePurposeEnumId: "RaprClient", rateTypeEnumId: "RatpStandard",
            timePeriodUomId: "TF_hr", rateCurrencyUomId: "KWD", rateAmount: "12.345", fromDate: at(1, 1, 0) })
        const { orderId } = call("mantle.order.OrderServices.create#Order", { customerPartyId: CLIENT, vendorPartyId: "ORG_ZIZI_SERVICES", currencyUomId: "KWD", orderName: "Dinar walk" })
        // 3 of 0.61725 for each of 2: 3.7035, a total of 3.704
        const { orderItemSeqId } = call("mantle.order.OrderServices.create#OrderItem", { orderId, orderPartSeqId: one("mantle.order.OrderPart", { orderId }).orderPartSeqId,
            itemTypeEnumId: "ItemServiceProduct", itemDescription: "Dinar walk, fixed fee", quantity: 3, unitAmount: "0.61725", selectedAmount: 2 })
        call(`${PROJECT}.link#ProjectOrderItem`, { workEffortId: "TMK", orderId, orderItemSeqId })
        const { estimate } = call(`${PROJECT}.get#ProjectEstimate`, { workEffortId: "TMK" })
        const [first, rest] = ["First", "Rest"].map((workEffortName) => call(`${PROJECT}.create#Milestone`, { rootWorkEffortId: "TMK", workEffortName, statusId: "WeInProgress" }).workEffortId)
        call(`${PROJECT}.store#MilestoneShare`, { workEffortId: first, orderId, orderItemSeqId, invoicePercent: 30 })
        // the line's last fils and no more
        const over = errorOf(`${PROJECT}.store#MilestoneShare`, { workEffortId: rest, orderId, orderItemSeqId, invoiceAmount: "2.594" })
        call(`${PROJECT}.store#MilestoneShare`, { workEffortId: rest, orderId, orderItemSeqId, invoiceAmount: "2.593" })
        const line = billing({ orderId }).lineList[0]
        call(`${PROJECT}.update#Milestone`, { workEffortId: first, statusId: "WeComplete" })
        const { invoiceId } = call(`${INVOICE}.create#MilestoneInvoiceItems`, { workEffortId: first, invoiceDate: NOW })
        const invoice = one("mantle.account.invoice.Invoice", { invoiceId })
        const billed = shareOf(first)
        // as a share was billed before, at two digits: it keeps them, and so does what is billed of the line
        const item = one("mantle.account.invoice.InvoiceItem", { invoiceId })
        call(`${INVOICE}.update#InvoiceItem`, { invoiceId, invoiceItemSeqId: item.invoiceItemSeqId, amount: "1.11", lastUpdatedStamp: item.lastUpdatedStamp })
        return { estimate, over, line, invoice, billed, kept: shareOf(first), keptLine: billing({ orderId }).lineList[0] }
    },
    then({ estimate, over, line, invoice, billed, kept, keptLine }) {
        toDecimal(estimate.lineList[0].amount).eq("6.173") && toDecimal(estimate.totalAmount).eq("6.173")
        toDecimal(estimate.orderLineList[0].total).eq("3.704")
        over.includes("pass its total")
        toDecimal(line.total).eq("3.704") && toDecimal(line.sharedAmount).eq("3.704")
        toDecimal(billed.amount).eq("1.111") && toDecimal(invoice.invoiceTotal).eq("1.111")
        toDecimal(kept.amount).eq("1.11") && toDecimal(keptLine.billedAmount).eq("1.11")
    },
})

// Big-Reviews1 3.6: a line's selected amount was once left out of its shares
feature("a share billed at the old total of a line with a selected amount counts at what its invoice says, and the rest of the line stays open", {
    when() {
        const { orderId } = call("mantle.order.OrderServices.create#Order", { customerPartyId: CLIENT, vendorPartyId: "ORG_ZIZI_SERVICES", currencyUomId: "USD", orderName: "Selected amount" })
        const { orderItemSeqId } = call("mantle.order.OrderServices.create#OrderItem", { orderId, orderPartSeqId: one("mantle.order.OrderPart", { orderId }).orderPartSeqId,
            itemTypeEnumId: "ItemServiceProduct", itemDescription: "Selected amount", quantity: 1, unitAmount: 100, selectedAmount: 2 })
        call(`${PROJECT}.link#ProjectOrderItem`, { workEffortId: "TMS", orderId, orderItemSeqId })
        const [first, rest] = ["Selected, first", "Selected, rest"].map((workEffortName) => call(`${PROJECT}.create#Milestone`, { rootWorkEffortId: "TMS", workEffortName, statusId: "WeInProgress" }).workEffortId)
        call(`${PROJECT}.store#MilestoneShare`, { workEffortId: first, orderId, orderItemSeqId, invoicePercent: 30 })
        call(`${PROJECT}.update#Milestone`, { workEffortId: first, statusId: "WeComplete" })
        const { invoiceId, amount } = call(`${INVOICE}.create#MilestoneInvoiceItems`, { workEffortId: first, invoiceDate: NOW })
        const item = one("mantle.account.invoice.InvoiceItem", { invoiceId })
        call(`${INVOICE}.update#InvoiceItem`, { invoiceId, invoiceItemSeqId: item.invoiceItemSeqId, amount: 30, lastUpdatedStamp: item.lastUpdatedStamp })
        const line = billing({ orderId }).lineList[0]
        const over = errorOf(`${PROJECT}.store#MilestoneShare`, { workEffortId: rest, orderId, orderItemSeqId, invoiceAmount: "170.01" })
        const within = errorOf(`${PROJECT}.store#MilestoneShare`, { workEffortId: rest, orderId, orderItemSeqId, invoiceAmount: 170 })
        return { amount, share: shareOf(first), line, over, within, summary: call(`${PROJECT}.get#ProjectMoneySummary`, { workEffortId: "TMS" }).summary }
    },
    then({ amount, share, line, over, within, summary }) {
        dec(amount) == "60.00"
        share.billed == true && dec(share.amount) == "30.00"
        dec(line.total) == "200.00" && dec(line.sharedAmount) == "30.00" && dec(line.billedAmount) == "30.00"
        dec(summary.sharesBilled) == "30.00"
        over.includes("pass its total")
        within == null
    },
})
