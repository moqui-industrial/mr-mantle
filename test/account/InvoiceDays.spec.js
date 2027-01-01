// The day chosen for an invoice, a bill, a journal entry, a bank line or a financial account's movement is a day of the
// organization, whatever the user's zone (PaymentDays is the same for payments). The organization is in Honolulu and the user
// east of it, so the start of the user's day is the day before there.
const life = () => ec.resource.script("component://mr-mantle/test/account/AccountingPaymentLifecycleFixtures.js")
const entityLib = () => ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const I = "mantle.account.invoice.Invoice", T = "mantle.ledger.transaction.AcctgTrans"
const invoices = "mantle.account.InvoiceServices.", journals = "mantle.ledger.JournalServices."
const one = (entity, conditions) => entityLib().one(entity, conditions)
const dayOf = stamp => entityLib().bookDay(null, stamp, f.org)
// An invoice's day by its timestamp and by its book day, one text when they agree
const invoiceDay = invoiceId => {
    const {invoiceDate, accountingDate} = one(I, {invoiceId})
    return [...new Set([dayOf(invoiceDate), entityLib().calendarDateText(accountingDate)])].join(" and ")
}
let f, day, laterDay
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = life().fixtures("INV_DAYS")
        call("store#mantle.party.PartySetting", {
            partyId: f.org, partySettingTypeId: "OrganizationTimeZone", settingValue: "Pacific/Honolulu"
        })
        day = entityLib().addDays(f.day, -5)
        laterDay = entityLib().addDays(day, 1)
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
})
feature("a customer invoice keeps its day when it is made, when its date changes and when only another field does", {
    when() {
        const {invoiceId} = call(invoices + "create#Receivable", {organizationPartyId: f.org, customerPartyId: f.customer, invoiceDate: day})
        const made = invoiceDay(invoiceId)
        const save = fields => call(invoices + "store#InvoiceDraft", {
            invoiceId, organizationPartyId: f.org, lastUpdatedStamp: one(I, {invoiceId}).lastUpdatedStamp, ...fields
        })
        save({invoiceDate: laterDay})
        const moved = invoiceDay(invoiceId)
        // the form sends back the day it shows with any change
        const shown = entityLib().calendarDateText(one(I, {invoiceId}).accountingDate)
        save({invoiceDate: shown, referenceNumber: "DAYS-1"})
        const resaved = invoiceDay(invoiceId)
        call(invoices + "update#Invoice", {invoiceId, invoiceDate: day})
        const updated = invoiceDay(invoiceId)
        save({referenceNumber: "DAYS-2"})
        const {invoiceItemSeqId} = call(invoices + "store#InvoiceDraftItem", {
            invoiceId, organizationPartyId: f.org, itemTypeEnumId: "ItemTimeEntry", amount: "10", itemDate: day
        })
        return {made, moved, resaved, updated, untouched: invoiceDay(invoiceId),
            line: dayOf(one("mantle.account.invoice.InvoiceItem", {invoiceId, invoiceItemSeqId}).itemDate)}
    },
    then({made, moved, resaved, updated, untouched, line}) {
        made === day
        moved === laterDay && resaved === laterDay
        updated === day && untouched === day
        line === day
    }
})
feature("a bill, its hold's review and a credit of an invoice are of the day chosen", {
    when() {
        const {invoiceId} = call(invoices + "import#Bill", {
            organizationPartyId: f.org, supplierPartyId: f.customer, referenceNumber: "DAYS-BILL", amount: "10", invoiceDate: day
        })
        const {invoiceHoldId} = call(invoices + "hold#Invoice", {
            invoiceId, organizationPartyId: f.org, holdReasonEnumId: ec.entity.find("moqui.basic.Enumeration")
                .condition("enumTypeId", "InvoiceHoldReason").orderBy("enumId").list()[0].enumId, reviewDate: laterDay
        })
        const held = call(invoices + "get#InvoiceHolds", {invoiceId, organizationPartyId: f.org}).holdRows[0]
        const original = life().settlement.invoice(f, "20")
        const credit = call(invoices + "create#InvoiceCreditMemo", {
            organizationPartyId: f.org, originalInvoiceId: original, amount: "5", linkToOriginal: true, allocateToLines: true, invoiceDate: day
        }).invoiceId
        return {billed: invoiceDay(invoiceId), credited: invoiceDay(credit), shown: held.reviewDateText,
            review: dayOf(one("mantle.account.invoice.InvoiceHold", {invoiceHoldId}).reviewDate)}
    },
    then({billed, credited, shown, review}) {
        billed === day && credited === day
        review === laterDay && shown === laterDay
    }
})
feature("a journal entry, its reversal and an entry of a template are of the days chosen", {
    when() {
        const {acctgTransId} = call(journals + "store#DraftEntry", {organizationPartyId: f.org, description: "Chosen day", transactionDate: day})
        for (const [glAccountId, debitCreditFlag] of [["111100000", "D"], ["412000000", "C"]])
            call(journals + "store#DraftLine", {acctgTransId, organizationPartyId: f.org, glAccountId, debitCreditFlag, amount: "10",
                lastUpdatedStamp: one(T, {acctgTransId}).lastUpdatedStamp})
        call("mantle.ledger.LedgerServices.post#AcctgTrans", {acctgTransId, reviewed: true})
        const reverse = {organizationPartyId: f.org, acctgTransId, reversalDate: laterDay, operationKey: "days-reverse", changeReason: "Wrong account"}
        const reversal = call(journals + "reverse#Entry", reverse)
        const retry = call(journals + "reverse#Entry", reverse)
        const posted = id => entityLib().bookDay(one(T, {acctgTransId: id}).accountingDate, one(T, {acctgTransId: id}).transactionDate, f.org)
        const template = call("create#mantle.ledger.transaction.AcctgTransTemplate", {
            organizationPartyId: f.org, templateName: "Days", amountUomId: "USD", acctgTransTypeEnumId: "AttInternal", isPublished: "Y", fromDate: 0
        }).acctgTransTemplateId
        const made = call(journals + "create#FromTemplate", {organizationPartyId: f.org, acctgTransTemplateId: template, transactionDate: day})
        return {entry: posted(acctgTransId), reversed: posted(reversal.acctgTransId), repeated: retry.acctgTransId === reversal.acctgTransId,
            instance: posted(made.acctgTransId)}
    },
    then({entry, reversed, repeated, instance}) {
        entry === day && reversed === laterDay && repeated
        instance === day
    }
})
feature("a bank line and a financial account's movement are of the day chosen", {
    when() {
        const line = {paymentMethodId: f.methodId, fitId: "DAYS-1"}, rec = "mantle.account.ReconciliationServices."
        const lineDay = () => dayOf(one("mantle.account.method.PaymentMethodTrans", line).postedDate)
        call(rec + "create#PaymentMethodTrans", {...line, postedDate: day, transAmount: "5", transType: "PMTT_CREDIT"})
        const made = lineDay()
        call(rec + "update#PaymentMethodTrans", {...line, transName: "Renamed"})
        const renamed = lineDay()
        call(rec + "update#PaymentMethodTrans", {...line, postedDate: laterDay})
        const moved = lineDay()
        const fin = "mantle.account.FinancialAccountServices."
        for (const glAccountId of ["258100000", "251500000", "251100000"])
            if (!one("mantle.ledger.account.GlAccountOrganization", {glAccountId, organizationPartyId: f.org}))
                call("create#mantle.ledger.account.GlAccountOrganization", {glAccountId, organizationPartyId: f.org, fromDate: 0})
        const {finAccountId} = call(fin + "create#FinancialAccount", {
            finAccountTypeId: "CustomerCredit", finAccountName: "Days credit", organizationPartyId: f.org, ownerPartyId: f.customer
        })
        const {finAccountTransId} = call(fin + "record#FinancialAccountMovement", {
            finAccountId, movement: "deposit", amount: "30", transactionDate: day
        })
        return {made, renamed, moved, deposited: dayOf(one("mantle.account.financial.FinancialAccountTrans", {finAccountTransId}).transactionDate),
            posted: dayOf(one(T, {finAccountTransId}).transactionDate)}
    },
    then({made, renamed, moved, deposited, posted}) {
        made === day && renamed === day && moved === laterDay
        deposited === day && posted === day
    }
})
feature("unbilled work and expenses through a day take in all of that day in the organization, in the list and on the invoice", {
    when() {
        const id = "INV_DAYS_PROJECT", sheet = {timesheetId: "INV_DAYS_SHEET", partyId: "EX_JOHN_DOE"}
        call("update#mantle.party.Party", {partyId: f.customer, privateOwnerUserId: null})
        call("create#mantle.work.effort.WorkEffort", {workEffortId: id, workEffortTypeEnumId: "WetProject", ownerPartyId: f.org, workEffortName: "Days"})
        for (const [partyId, roleTypeId] of [[f.org, "Vendor"], [f.customer, "Customer"]])
            call("create#mantle.work.effort.WorkEffortParty", {workEffortId: id, partyId, roleTypeId, fromDate: 0})
        call("create#mantle.work.time.Timesheet", {...sheet, statusId: "TmshApproved", fromDate: 0})
        // time that ends at the midnight of the day before, of the day and of the day after: an hour, two and four
        const end = days => Number(entityLib().dayStartOf(entityLib().addDays(day, days), f.org))
        for (const [days, hours] of [[0, 1], [1, 2], [2, 4]])
            call("create#mantle.work.time.TimeEntry", {...sheet, timeEntryId: "INV_DAYS_TIME" + hours, vendorPartyId: f.org, clientPartyId: f.customer,
                workEffortId: id, fromDate: end(days) - 1800000, thruDate: end(days), hours, clientHourRate: "10", hasModifiedRates: "Y"})
        // an expense of the day, and one of the day after, from the same midnight
        for (const [invoiceDate, amount] of [[day, "7"], [laterDay, "9"]]) {
            const invoiceId = life().settlement.invoice(f, amount, "payable", {
                invoiceDate: entityLib().dayStartOf(invoiceDate, f.org), accountingDate: invoiceDate
            })
            call("create#mantle.work.effort.WorkEffortInvoice", {workEffortId: id, invoiceId})
            call("mantle.account.PaymentServices.create#InvoicePayment", {invoiceId, statusId: "PmntDelivered", effectiveDate: f.timestamp,
                paymentInstrumentEnumId: "PiCompanyCheck"})
        }
        const found = throughDate => call(invoices + "find#ApprovedTimeBilling", {organizationPartyId: f.org, workEffortId: id, throughDate})
            .records.reduce((sum, row) => [sum[0] + row.approvedHours.toNumber(), sum[1] + row.expenseAmount.toNumber()], [0, 0]).join(" h, ")
        const list = {before: found(entityLib().addDays(day, -1)), day: found(day), moment: found(end(1) - 1), open: found(""), invalid: null}
        try {
            found("2026-02-30")
        } catch (error) {
            list.invalid = String(error.message)
            ec.message.clearErrors()
        }
        const request = {organizationPartyId: f.org, workEffortId: id, throughDate: day, operationKey: "days-time"}
        const made = call(invoices + "create#InvoiceFromApprovedTime", request)
        const retry = call(invoices + "create#InvoiceFromApprovedTime", request)
        return {list, lines: made.invoiceItemCreatedCount, total: one(I, {invoiceId: made.invoiceId}).invoiceTotal,
            same: retry.alreadyApplied && retry.invoiceId === made.invoiceId, left: found(laterDay)}
    },
    then({list, lines, total, same, left}) {
        list.before === "1 h, 0"
        list.day === "3 h, 7"
        // a time is that moment, and none is now
        list.moment === "1 h, 7" && list.open === "7 h, 16"
        list.invalid.includes("valid date")
        lines == 3 && toDecimal(total).eq(37) && same
        left === "4 h, 9"
    }
})
