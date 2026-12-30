// Payroll processing (mantle.humanres.PayrollServices): a salaried and an hourly employee, a closed PayrollMonth, the
// payroll invoices, the payments for them, and re-opening a period. New spec, no Groovy original.
const organizationPartyId = "ORG_ZIZI_RETAIL"
const effectiveTime = Date.now()
const day = (y, m, d) => Date.UTC(y, m - 1, d)
let salaryEmployeeId, hourlyEmployeeId, salaryRelId, hourlyRelId, timePeriodId, febPeriodId
let processOut, invoiceIdByRel

spec({
    stepwise: true,
    tempSequences: { start: 56100, banks: { "mantle.party.Party": 10, "mantle.humanres.position.EmplPosition": 10,
        "mantle.account.invoice.Invoice": 10, "mantle.account.payment.Payment": 10, "mantle.work.time.TimeEntry": 10 } },
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() },
})

function errorOf(name, params) {
    try { call(name, params) } catch (e) { ec.message.clearErrors(); return String(e.message) }
    return null
}
function periodFor(basisDate, type) {
    call("mantle.humanres.EmploymentServices.check#NextPayrollTimePeriods", { organizationPartyId, basisDate })
    const list = ec.entity.find("mantle.party.time.TimePeriod").condition("partyId", organizationPartyId)
            .condition("timePeriodTypeId", type).condition("fromDate", "less-equals", basisDate)
            .condition("thruDate", "greater-equals", basisDate).list()
    return list[0].timePeriodId
}
function employ(firstName, lastName, positionId) {
    const partyId = call("mantle.party.PartyServices.create#Person", { firstName, lastName, roleTypeId: "Employee" }).partyId
    call("create#mantle.humanres.employment.Employee", { partyId, taxFederalAllowances: 1 })
    const partyRelationshipId = call("mantle.humanres.EmploymentServices.create#Employment",
            { fromPartyId: partyId, toPartyId: organizationPartyId, fromDate: day(2026, 1, 1), emplPositionId: positionId,
                timePeriodTypeId: "PayrollMonth" }).partyRelationshipId
    return { partyId, partyRelationshipId }
}

feature("set up employees, positions, salary and time", {
    when() {
        const salaryPos = call("create#mantle.humanres.position.EmplPosition", { organizationPartyId, emplPositionClassId: "Programmer",
                description: "Salaried Programmer", salaryFlag: "Y", fromDate: day(2025, 1, 1) }).emplPositionId
        const hourlyPos = call("create#mantle.humanres.position.EmplPosition", { organizationPartyId, emplPositionClassId: "Programmer",
                description: "Hourly Programmer", salaryFlag: "N", fromDate: day(2025, 1, 1) }).emplPositionId
        const salaried = employ("Sally", "Salaried", salaryPos)
        const hourly = employ("Hank", "Hourly", hourlyPos)
        salaryEmployeeId = salaried.partyId; salaryRelId = salaried.partyRelationshipId
        hourlyEmployeeId = hourly.partyId; hourlyRelId = hourly.partyRelationshipId
        call("mantle.humanres.EmploymentServices.create#EmploymentSalary",
                { partyRelationshipId: salaryRelId, amount: 5000, currencyUomId: "USD", fromDate: day(2026, 1, 1) })
        // Cancelled before the raise took effect. March must still pay the January salary.
        call("create#mantle.humanres.employment.EmploymentSalary", {
            partyRelationshipId: salaryRelId, amount: 6000, currencyUomId: "USD", timePeriodTypeId: "PayrollMonth",
            fromDate: day(2026, 3, 10), thruDate: day(2026, 3, 10)
        })
        // hourly: a rate and two days of time
        const rateAmountId = call("mantle.humanres.RateServices.create#RateAmount",
                { rateTypeEnumId: "RatpStandard", ratePurposeEnumId: "RaprVendor", partyId: hourlyEmployeeId,
                    rateAmount: 25, rateCurrencyUomId: "USD", fromDate: day(2026, 1, 1) }).rateAmountId
        for (const d of [10, 11]) {
            call("create#mantle.work.time.TimeEntry", { partyId: hourlyEmployeeId, clientPartyId: organizationPartyId,
                    fromDate: day(2026, 3, d) + 9 * 3600000, thruDate: day(2026, 3, d) + 17 * 3600000, hours: 8,
                    vendorRateAmountId: rateAmountId, rateTypeEnumId: "RatpStandard" })
        }
        // what a party merge has written on two more: of another employment, and done outside one for another organization
        for (const written of [{ partyRelationshipId: salaryRelId }, { isOutsideEmployment: "Y", vendorPartyId: salaryEmployeeId }])
            call("create#mantle.work.time.TimeEntry", { partyId: hourlyEmployeeId, clientPartyId: organizationPartyId,
                    fromDate: day(2026, 3, 12) + 9 * 3600000, thruDate: day(2026, 3, 12) + 17 * 3600000, hours: 8,
                    vendorRateAmountId: rateAmountId, rateTypeEnumId: "RatpStandard", ...written })
        timePeriodId = periodFor("2026-03-15", "PayrollMonth")
        febPeriodId = periodFor("2026-02-15", "PayrollMonth")
        return { salaryPos, hourlyPos }
    },
    then({ salaryPos, hourlyPos }) {
        salaryPos != null
        hourlyPos != null
        timePeriodId != null
        febPeriodId != null
        timePeriodId != febPeriodId
    },
})

feature("get TimePeriodEmployments", {
    when() {
        // an employment ended at the instant the period starts has no time in it
        const { fromTimestamp } = call("mantle.party.TimeServices.get#TimePeriodInfo", { timePeriodId })
        const ended = employ("Edna", "Ended", null).partyRelationshipId
        call("update#mantle.party.PartyRelationship", { partyRelationshipId: ended, thruDate: fromTimestamp })
        return { ended, out: call("mantle.humanres.PayrollServices.get#TimePeriodEmployments", { timePeriodId }) }
    },
    then({ ended, out }) {
        !out.employmentList.map(e => e.partyRelationshipId).includes(ended)
        out.employmentList.map(e => e.partyRelationshipId).includes(salaryRelId)
        out.employmentList.map(e => e.partyRelationshipId).includes(hourlyRelId)
        out.timePeriod.timePeriodId == timePeriodId
    },
})

feature("get EmploymentPayAmount for salary and hourly employees", {
    when() {
        const salary = call("mantle.humanres.PayrollServices.get#EmploymentPayAmount", { partyRelationshipId: salaryRelId, timePeriodId })
        const hourly = call("mantle.humanres.PayrollServices.get#EmploymentPayAmount", { partyRelationshipId: hourlyRelId, timePeriodId })
        return { salary, hourly }
    },
    then({ salary, hourly }) {
        salary.payAmount == 5000
        salary.salaryFlag == "Y"
        salary.currencyUomId == "USD"
        hourly.payAmount == 400
        hourly.salaryFlag == "N"
        hourly.timeEntryList.length == 2
    },
})

feature("get TimePeriodTotalPayAmount", {
    when() { return { out: call("mantle.humanres.PayrollServices.get#TimePeriodTotalPayAmount", { timePeriodId }) } },
    then({ out }) { out.payAmountByCurrencyUomId.USD == 5400 },
})

// a person's own call, with authorization on, of who signed in six minutes ago: asked for a recent sign-in, and nothing done
const asksOf = (name, params) => {
    const { as, asked } = ec.resource.script("component://mr-mantle/test/RecentAuthCalls.js")
    const refused = asked(as("john.doe", 6, "mantle.humanres.PayrollServices." + name, params))
    ec.user.setEffectiveTime(effectiveTime)
    return refused
}

// its job has no session to ask, so the person who starts it or changes it is asked (recent-auth-job in MoquiConf.xml)
feature("starting or changing the job that processes a period's pay asks for a recent sign-in, its schedule too; another job of Mantle's does not", {
    when() {
        const jobs = { pay: "ProcessTimePeriodPay", other: "expire_SubscriptionAccess" }
        const asks = Object.fromEntries(Object.entries(jobs).map(([key, jobName]) => [key, UserSecurityChecks.jobAsksRecentAuth(jobName)]))
        const tried = (minutes, jobName, action) => {
            login("john.doe")
            signedInAgo(minutes)
            ec.message.pushErrors()
            try {
                action(jobName)
                return ec.message.hasError() ? ec.message.getErrorsString() : ""
            } catch (error) {
                return String(error.message || error)
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
            }
        }
        ec.resource.script("component://mr-mantle/test/ServiceGrants.js").services("ADMIN", ["mantle.humanres.PayrollServices.process#TimePeriodPay"], [])
        const start = (jobName) => ec.service.job(jobName).parameters({ timePeriodId: "NONE" }).run()
        const schedule = (jobName) => call("update#moqui.service.job.ServiceJob", { jobName, paused: "Y" })
        const refused = [start, schedule].map((action) => tried(6, jobs.pay, action))
        const taken = [tried(6, jobs.other, schedule), tried(1, jobs.pay, schedule)]
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        ec.user.setEffectiveTime(effectiveTime)
        return { asks, refused, taken }
    },
    then({ asks, refused, taken }) {
        asks.pay === true && asks.other === false
        refused.every((error) => error.includes("Confirm it is you"))
        taken == ["", ""]
    },
})

feature("processing, approving and paying a period, one employment's pay and its adjustments ask for a recent sign-in; dates and reads do not", {
    when() {
        const asked = [
            asksOf("process#TimePeriodPay", { timePeriodId }),
            asksOf("process#EmploymentPay", { timePeriodId, partyRelationshipId: salaryRelId }),
            asksOf("approve#PeriodInvoices", { timePeriodId }),
            asksOf("create#PeriodPayments", { timePeriodId, effectiveDate: effectiveTime }),
            asksOf("authorize#PeriodPayments", { timePeriodId }),
            asksOf("deliver#PeriodPayments", { timePeriodId }),
            asksOf("create#PayrollAdjustmentAndDetail", { organizationPartyId, description: "Asked", itemTypeEnumId: "ItemDedMisc",
                payrollPhaseEnumId: "PrphDeductible", rateBasisEnumId: "PrbsGross", fromDate: effectiveTime, flatAmount: "-50" }),
        ]
        const unasked = [
            asksOf("get#TimePeriodTotalPayAmount", { timePeriodId }),
            asksOf("set#PeriodPaymentRefNums", { timePeriodId }),
        ]
        const history = ec.entity.find("mantle.humanres.employment.EmploymentPayHistory").condition("timePeriodId", timePeriodId).count()
        const open = ec.entity.find("mantle.party.time.TimePeriod").condition("timePeriodId", timePeriodId).one().isClosed
        return { asked, unasked, history, open }
    },
    then({ asked, unasked, history, open }) {
        asked == [true, true, true, true, true, true, true]
        unasked == [false, false]
        history == 0 && open != "Y"
    },
})

feature("process TimePeriodPay closes the period and makes an invoice per employee", {
    when() {
        processOut = call("mantle.humanres.PayrollServices.process#TimePeriodPay", { timePeriodId })
        invoiceIdByRel = processOut.invoiceIdByPartyRelationshipId
        const period = ec.entity.find("mantle.party.time.TimePeriod").condition("timePeriodId", timePeriodId).one()
        const history = ec.entity.find("mantle.humanres.employment.EmploymentPayHistory").condition("timePeriodId", timePeriodId).list()
        const salaryInvoice = ec.entity.find("mantle.account.invoice.InvoiceAndOrganization").condition("direction", "payable").condition("invoiceId", invoiceIdByRel[salaryRelId]).one()
        return { period, history, salaryInvoice }
    },
    then({ period, history, salaryInvoice }) {
        period.isClosed == "Y"
        history.length == 2
        processOut.totalPayAmount == 5400
        processOut.totalNetPayAmount <= processOut.totalPayAmount
        salaryInvoice.invoiceTypeEnumId == "InvoicePayroll"
        salaryInvoice.statusId == "InvoiceReceived"
        salaryInvoice.fromPartyId == salaryEmployeeId
        salaryInvoice.toPartyId == organizationPartyId
    },
})

feature("process TimePeriodPay on a closed period reports an error", {
    when() { return { error: errorOf("mantle.humanres.PayrollServices.process#TimePeriodPay", { timePeriodId }) } },
    then({ error }) { error.includes("already closed") },
})

// people of an organization with the permissions, and what they do under the grants of the general filter sets
const { user, grants, organization, as: under } = ec.resource.script("component://mr-mantle/test/party/RecordScopeFixtures.js")("PSV", "Payroll")

feature("approve PeriodInvoices and create PeriodPayments, each as the employee asked, by a payer of their employer", {
    when() {
        call("mantle.humanres.PayrollServices.approve#PeriodInvoices", { timePeriodId })
        const approved = ec.entity.find("mantle.account.invoice.InvoiceAndOrganization").condition("direction", "payable").condition("timePeriodId", timePeriodId)
                .condition("invoiceTypeEnumId", "InvoicePayroll").condition("statusId", "InvoiceApproved").list()
        call("create#moqui.basic.Enumeration", { enumId: "PSV_DIST", enumTypeId: "ItemType", description: "Mail room" })
        call("update#mantle.humanres.employment.Employee", { partyId: salaryEmployeeId, distGroupEnumId: "PSV_DIST" })
        grants()
        const pays = ["PAYMENT_EDIT", "PAYMENT_CREATE", "PAYMENT_APPROVE", "INVOICE_APPROVE", "PEOPLE_DIRECTORY_VIEW", "PAYROLL_VIEW", "PAYROLL_EDIT"]
        const payer = user("payer", [organizationPartyId], pays, "PSV_USER_GRANT")
        // to a payer of another employer the period is a missing one, for each step of paying it
        organization("PSV_OTHER_ORG", "Payroll other employer")
        const other = user("other", ["PSV_OTHER_ORG"], pays, "PSV_USER_GRANT")
        const steps = ["approve#PeriodInvoices", "create#PeriodPayments", "set#PeriodPaymentDates", "set#PeriodPaymentRefNums", "authorize#PeriodPayments", "deliver#PeriodPayments"]
        const answered = steps.filter(name => !under(other, null, () => {
            try {
                call("mantle.humanres.PayrollServices." + name, { timePeriodId, effectiveDate: effectiveTime })
            } catch (e) {
                ec.message.clearErrors()
                return String(e.message).includes("RECORD_UNAVAILABLE")
            }
        }))
        under(payer, null, () => call("mantle.humanres.PayrollServices.create#PeriodPayments", { timePeriodId, effectiveDate: effectiveTime }))
        const payments = ec.entity.find("mantle.account.payment.Payment").condition("timePeriodId", timePeriodId).list()
        return { approved, payments, answered }
    },
    then({ approved, payments, answered }) {
        approved.length == 2
        answered.join() == ""
        // each approval on the one approval model (AakPayable), bound to the invoice's fingerprint
        Array.from(approved).map(i => ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceApprovals.js").bookWithApproval(i))
            .every(i => i.approvedByUserId == ec.user.userId && i.approvedDate != null && i.approvalRevision && i.isSelfApproved)
        payments.length == 2
        payments.find(payment => payment.toPartyId == salaryEmployeeId).distGroupEnumId == "PSV_DIST"
    },
})

feature("set PeriodPaymentDates, PeriodPaymentRefNums and deliver PeriodPayments", {
    when() {
        call("mantle.humanres.PayrollServices.set#PeriodPaymentDates", { timePeriodId, effectiveDate: effectiveTime + 86400000, overrideDates: true })
        const dated = ec.entity.find("mantle.account.payment.Payment").condition("timePeriodId", timePeriodId).list()
        call("mantle.humanres.PayrollServices.set#PeriodPaymentRefNums", { timePeriodId })
        call("mantle.humanres.PayrollServices.authorize#PeriodPayments", { timePeriodId })
        call("mantle.humanres.PayrollServices.deliver#PeriodPayments", { timePeriodId })
        const delivered = ec.entity.find("mantle.account.payment.Payment").condition("timePeriodId", timePeriodId).list()
        return { dated, delivered }
    },
    then({ dated, delivered }) {
        dated.length == 2
        String(dated[0].effectiveDate)  == String(effectiveTime + 86400000)
        delivered.every(p => p.statusId == "PmntDelivered")
    },
})

feature("reopen PayrollPeriod is refused once invoices are approved", {
    when() { return { error: errorOf("mantle.humanres.PayrollServices.reopen#PayrollPeriod", { timePeriodId }) } },
    then({ error }) { error.includes("cannot re-open period") },
})

feature("process then reopen a PayrollPeriod", {
    when() {
        const out = call("mantle.humanres.PayrollServices.process#TimePeriodPay", { timePeriodId: febPeriodId })
        const closed = ec.entity.find("mantle.party.time.TimePeriod").condition("timePeriodId", febPeriodId).one().isClosed
        const invoices = ec.entity.find("mantle.account.invoice.Invoice").condition("timePeriodId", febPeriodId).list().length
        const header = "mantle.humanres.employment.EmploymentPayHistory"
        const detail = "mantle.humanres.employment.EmploymentPayDetail"
        const pay = ec.entity.find(header).condition({ timePeriodId: febPeriodId, partyRelationshipId: salaryRelId }).one()
        const other = call("create#" + header, { partyRelationshipId: salaryRelId, payDate: pay.payDate, internalPayroll: "N" })
        for (const employmentPayHistoryId of [pay.employmentPayHistoryId, other.employmentPayHistoryId])
            call("create#" + detail, { employmentPayHistoryId, amount: "32" })
        const unconfirmed = asksOf("reopen#PayrollPeriod", { timePeriodId: febPeriodId })
            && ec.entity.find("mantle.party.time.TimePeriod").condition("timePeriodId", febPeriodId).one().isClosed
        call("mantle.humanres.PayrollServices.reopen#PayrollPeriod", { timePeriodId: febPeriodId })
        const detailsOf = row => ec.entity.find(detail).condition("employmentPayHistoryId", row.employmentPayHistoryId).count()
        const reopened = ec.entity.find("mantle.party.time.TimePeriod").condition("timePeriodId", febPeriodId).one().isClosed
        const invoicesAfter = ec.entity.find("mantle.account.invoice.Invoice").condition("timePeriodId", febPeriodId).list().length
        const history = ec.entity.find("mantle.humanres.employment.EmploymentPayHistory").condition("timePeriodId", febPeriodId).list().length
        return { unconfirmed, out, closed, invoices, reopened, invoicesAfter, history, removed: detailsOf(pay), retained: detailsOf(other) }
    },
    then({ unconfirmed, out, closed, invoices, reopened, invoicesAfter, history, removed, retained }) {
        removed == 0 && retained == 1
        unconfirmed == "Y"
        closed == "Y"
        invoices >= 1
        reopened == "N"
        invoicesAfter == 0
        history == 0
    },
})

feature("pay amounts are for a payroll reader of the employer, processing for its payroll editor", {
    when() {
        const PAYROLL = "mantle.humanres.PayrollServices."
        const otherEmployerId = call("mantle.party.PartyServices.create#Organization", { organizationName: "Other employer", roleTypeId: "OrgInternal" }).partyId
        call("create#moqui.security.UserGroup", { userGroupId: "PSV_ALL", description: "Payroll people" })
        // as the payroll groups: pay, and the employers of who reads People's directory
        const reader = user("reader", [organizationPartyId], ["PAYROLL_VIEW", "PEOPLE_DIRECTORY_VIEW"], "PSV_ALL")
        const editing = ["PAYROLL_VIEW", "PAYROLL_EDIT", "PEOPLE_DIRECTORY_VIEW"]
        const editor = user("editor", [organizationPartyId], editing, "PSV_ALL")
        const elsewhere = user("elsewhere", [otherEmployerId], editing, "PSV_ALL")
        const as = (username, action) => {
            ec.user.internalLoginUser(username)
            try {
                return action()
            } finally {
                ec.user.internalLoginUser("john.doe")
            }
        }
        return {
            pay: as(reader, () => call(PAYROLL + "get#EmploymentPayAmount", { partyRelationshipId: salaryRelId, timePeriodId }).payAmount),
            reopen: as(reader, () => errorOf(PAYROLL + "reopen#PayrollPeriod", { timePeriodId })),
            other: as(elsewhere, () => errorOf(PAYROLL + "process#TimePeriodPay", { timePeriodId: febPeriodId })),
            // an editor of the one employer reads, processes and opens its period again
            total: as(editor, () => call(PAYROLL + "get#TimePeriodTotalPayAmount", { timePeriodId: febPeriodId }).payAmountByCurrencyUomId.USD),
            paid: as(editor, () => call(PAYROLL + "process#TimePeriodPay", { timePeriodId: febPeriodId }).totalPayAmount),
            opened: as(editor, () => errorOf(PAYROLL + "reopen#PayrollPeriod", { timePeriodId: febPeriodId })),
        }
    },
    then({ pay, reopen, other, total, paid, opened }) {
        dec(pay) == "5000"
        reopen.includes("PERMISSION_DENIED")
        other.includes("RECORD_UNAVAILABLE")
        dec(total) == "5000"
        dec(paid) == "5000"
        opened == null
    },
})
