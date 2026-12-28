// Regression: grouped client invoice lines retain rated sources, including manual hourly, zero and piece rates and a
// referenced rate (rateAmountId, no hourly rate on the entry); a worker invoice (RaprVendor) is for contractors: an employee's
// entry named is refused (EMPLOYEE_TIME) and one found left out, a contractor's invoiced (the user's call of Nov 12, 2026).
const INVOICE = "mantle.account.InvoiceServices"
const made = {projects: [], invoices: []}
const one = (entity, fields) => ec.entity.find(entity).condition(fields).one()
const count = (entity, fields) => ec.entity.find(entity).condition(fields).count()
const stamp = text => ec.l10n.parseTimestamp(text, "yyyy-MM-dd HH:mm:ss")

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#mantle.party.Party", {partyId: "TMB_CLIENT", partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.party.Organization", {partyId: "TMB_CLIENT", organizationName: "Manual time billing client"})
        call("create#mantle.party.PartyRole", {partyId: "TMB_CLIENT", roleTypeId: "Customer"})
        ec.artifactExecution.enableAuthz()
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
    },
    cleanupSpec() {
        ec.artifactExecution.disableAuthz()
        try {
            for (const invoiceId of made.invoices) {
                const invoice = one("mantle.account.invoice.Invoice", {invoiceId})
                if (invoice && invoice.statusId !== "InvoiceCancelled")
                    call("update#mantle.account.invoice.Invoice", {
                        invoiceId,
                        lastUpdatedStamp: invoice.lastUpdatedStamp,
                        statusId: "InvoiceCancelled"
                    })
            }
            // time in dinars left unbilled would leave Home's unbilled amount, in one currency only, without a total
            ec.entity.find("mantle.work.time.TimeEntry").condition("workEffortId", "in", made.projects.filter(id => id.startsWith("TMBR"))).deleteAll()
            for (const workEffortId of made.projects) {
                const project = one("mantle.work.effort.WorkEffort", {workEffortId})
                if (project) {
                    project.statusId = "WeCancelled"
                    project.update()
                }
            }
        } finally {
            ec.artifactExecution.enableAuthz()
        }
    }
})

feature("#grouping grouping links manual-rate sources exactly once and releases them on line removal and cancellation", {
    where: [{grouping: "worker"}, {grouping: "all"}],
    when({grouping}) {
        const projectId = grouping === "worker" ? "TMBW" : "TMBA"
        made.projects.push(projectId)
        call("mantle.work.ProjectServices.create#Project", {
            workEffortId: projectId,
            workEffortName: "Manual billing " + grouping
        })
        for (const [partyId, roleTypeId] of [
            ["ORG_ZIZI_SERVICES", "Vendor"],
            ["TMB_CLIENT", "Customer"]
        ])
            call("create#mantle.work.effort.WorkEffortParty", {
                workEffortId: projectId,
                partyId,
                roleTypeId,
                fromDate: stamp("2026-10-01 00:00:00"),
                statusId: "WeptAssigned"
            })
        const taskId = call("mantle.work.TaskServices.create#Task", {
            rootWorkEffortId: projectId,
            workEffortName: "Manual billing sources"
        }).workEffortId
        const timesheetId = call("create#mantle.work.time.Timesheet", {
            partyId: "ORG_ZIZI_JD",
            statusId: "TmshApproved",
            fromDate: stamp("2026-10-12 00:00:00"),
            thruDate: stamp("2026-10-19 00:00:00")
        }).timesheetId
        const ids = []
        for (const [hours, clientHourRate, pieceCount, clientPieceRate] of [
            [2, 150, 0, null],
            [1, 0, 0, null],
            [0, null, 3, 25]
        ])
            ids.push(
                call("create#mantle.work.time.TimeEntry", {
                    partyId: "ORG_ZIZI_JD",
                    vendorPartyId: "ORG_ZIZI_SERVICES",
                    workEffortId: taskId,
                    timesheetId,
                    fromDate: stamp("2026-10-12 09:00:00"),
                    thruDate: stamp("2026-10-12 11:00:00"),
                    hours,
                    clientHourRate,
                    pieceCount,
                    clientPieceRate,
                    rateTypeEnumId: "RatpStandard",
                    hasModifiedRates: "Y"
                }).timeEntryId
            )
        // a referenced rate, on this task only so no other spec's rate lookup finds it
        const rateAmountId = call("create#mantle.humanres.rate.RateAmount", {
            rateAmountId: "TMB_RATE_" + grouping,
            rateTypeEnumId: "RatpStandard",
            ratePurposeEnumId: "RaprClient",
            rateCurrencyUomId: "USD",
            timePeriodUomId: "TF_hr",
            workEffortId: taskId,
            partyId: "ORG_ZIZI_JD",
            fromDate: stamp("2026-10-01 00:00:00"),
            rateAmount: 50
        }).rateAmountId
        ids.push(
            call("create#mantle.work.time.TimeEntry", {
                partyId: "ORG_ZIZI_JD",
                vendorPartyId: "ORG_ZIZI_SERVICES",
                workEffortId: taskId,
                timesheetId,
                fromDate: stamp("2026-10-12 12:00:00"),
                thruDate: stamp("2026-10-12 13:00:00"),
                hours: 1,
                rateAmountId,
                rateTypeEnumId: "RatpStandard",
                hasModifiedRates: "Y"
            }).timeEntryId
        )
        const unratedId = call("create#mantle.work.time.TimeEntry", {
            partyId: "ORG_ZIZI_JD",
            vendorPartyId: "ORG_ZIZI_SERVICES",
            workEffortId: taskId,
            timesheetId,
            fromDate: stamp("2026-10-12 11:00:00"),
            thruDate: stamp("2026-10-12 12:00:00"),
            hours: 0,
            pieceCount: 2,
            rateTypeEnumId: "RatpStandard",
            hasModifiedRates: "Y"
        }).timeEntryId
        const unrated = () => {
            const entry = one("mantle.work.time.TimeEntry", {timeEntryId: unratedId})
            return {invoiceId: entry.invoiceId || null, seq: entry.invoiceItemSeqId || null}
        }
        const fields = {
            workEffortId: projectId,
            timeEntryIdList: ids,
            approvedOnly: true,
            billableOnly: true,
            createItemPerWorker: grouping === "worker",
            createSingleItem: grouping === "all",
            currencyUomId: "USD"
        }
        const created = call(INVOICE + ".create#ProjectInvoiceItems", {
            workEffortId: projectId,
            timeEntryIdList: ids,
            approvedOnly: true,
            billableOnly: true,
            includeExpenses: false,
            entryGrouping: grouping,
            currencyUomId: "USD"
        })
        made.invoices.push(created.invoiceId)
        const links = () =>
            ids.map(timeEntryId => {
                const entry = one("mantle.work.time.TimeEntry", {timeEntryId})
                return {invoiceId: entry.invoiceId || null, seq: entry.invoiceItemSeqId || null}
            })
        const linked = links()
        const unratedAfterCreate = unrated()
        const detail = call(INVOICE + ".get#InvoiceTimeDetail", {invoiceId: created.invoiceId})
        const items = Array.from(
            ec.entity.find("mantle.account.invoice.InvoiceItem").condition("invoiceId", created.invoiceId).list()
        )
        const amount = items.reduce((total, item) => total + Number(String(item.amount)) * Number(String(item.quantity)), 0)
        // what is named and cannot be billed is refused with its reason; an entry found, not named, is left out
        const refusal = extra => {
            ec.message.pushErrors()
            try {
                call(INVOICE + ".create#TimeEntryInvoiceItems", Object.assign({}, fields, {invoiceId: created.invoiceId}, extra))
                return null
            } catch (error) {
                return String(error.message)
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
            }
        }
        const again = refusal({})
        const named = refusal({timeEntryIdList: [unratedId]})
        const emptyId = call("create#mantle.work.time.TimeEntry", {
            partyId: "ORG_ZIZI_JD",
            vendorPartyId: "ORG_ZIZI_SERVICES",
            workEffortId: taskId,
            timesheetId,
            fromDate: stamp("2026-10-12 11:00:00"),
            thruDate: stamp("2026-10-12 11:00:00"),
            clientHourRate: 150,
            rateTypeEnumId: "RatpStandard",
            hasModifiedRates: "Y"
        }).timeEntryId
        const empty = refusal({timeEntryIdList: [emptyId]})
        call("delete#mantle.work.time.TimeEntry", {timeEntryId: emptyId})
        const found = call(
            INVOICE + ".create#TimeEntryInvoiceItems",
            Object.assign({}, fields, {invoiceId: created.invoiceId, timeEntryIdList: null})
        )
        const itemsAfterRetry = count("mantle.account.invoice.InvoiceItem", {invoiceId: created.invoiceId})
        const unbilledAfterRetry = ec.entity
            .find("mantle.work.time.TimeEntry")
            .condition("timeEntryId", "in", ids.concat(unratedId))
            .condition("invoiceId", "is-null", null)
            .count()
        call(INVOICE + ".delete#InvoiceItem", {invoiceId: created.invoiceId, invoiceItemSeqId: items[0].invoiceItemSeqId})
        const removed = links()
        const rebuilt = call(INVOICE + ".create#TimeEntryInvoiceItems", Object.assign({}, fields, {invoiceId: created.invoiceId}))
        const relinked = links()
        const unratedAfterRebuild = unrated()
        call("update#mantle.account.invoice.Invoice", {
            invoiceId: created.invoiceId,
            lastUpdatedStamp: one("mantle.account.invoice.Invoice", {invoiceId: created.invoiceId}).lastUpdatedStamp,
            statusId: "InvoiceCancelled"
        })
        const cancelled = links()
        return {
            created,
            ids,
            linked,
            unratedAfterCreate,
            detail,
            amount,
            again,
            named,
            empty,
            found,
            itemsAfterRetry,
            unbilledAfterRetry,
            removed,
            rebuilt,
            relinked,
            unratedAfterRebuild,
            cancelled
        }
    },
    then({
        created,
        ids,
        linked,
        unratedAfterCreate,
        detail,
        amount,
        again,
        named,
        empty,
        found,
        itemsAfterRetry,
        unbilledAfterRetry,
        removed,
        rebuilt,
        relinked,
        unratedAfterRebuild,
        cancelled
    }) {
        created.invoiceItemCreatedCount == 1
        amount == 425
        linked.every(row => row.invoiceId === created.invoiceId && row.seq)
        new Set(linked.map(row => row.seq)).size == 1
        unratedAfterCreate.invoiceId == null && unratedAfterCreate.seq == null
        detail.entryList.map(row => row.timeEntryId).sort() == ids.slice().sort()
        Number(String(detail.hours)) == 4
        again.includes("TIME_NOT_BILLED") && again.includes("is on an invoice already")
        named.includes("TIME_NOT_BILLED") && named.includes("has no rate")
        empty.includes("TIME_NOT_BILLED") && empty.includes("has no hours or pieces")
        found.invoiceItemCreatedCount == 0
        itemsAfterRetry == 1
        unbilledAfterRetry == 1
        removed.every(row => row.invoiceId == null && row.seq == null)
        rebuilt.invoiceItemCreatedCount == 1
        relinked.every(row => row.invoiceId === created.invoiceId && row.seq)
        unratedAfterRebuild.invoiceId == null && unratedAfterRebuild.seq == null
        cancelled.every(row => row.invoiceId == null && row.seq == null)
    }
})

feature("a worker invoice refuses an employee's time when named and leaves it out when found; a contractor's time is invoiced", {
    when() {
        const projectId = "TMBV"
        made.projects.push(projectId)
        call("mantle.work.ProjectServices.create#Project", {workEffortId: projectId, workEffortName: "Worker invoice"})
        call("create#mantle.work.effort.WorkEffortParty", {
            workEffortId: projectId,
            partyId: "ORG_ZIZI_SERVICES",
            roleTypeId: "Vendor",
            fromDate: stamp("2026-10-01 00:00:00"),
            statusId: "WeptAssigned"
        })
        const taskId = call("mantle.work.TaskServices.create#Task", {
            rootWorkEffortId: projectId,
            workEffortName: "Worker invoice sources"
        }).workEffortId
        // an employee and a contractor (an agent) of the organization, made here
        const worker = (partyId, relationshipTypeEnumId) => {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
            call("create#mantle.party.Person", {partyId, firstName: "Worker", lastName: partyId})
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId,
                fromPartyId: partyId,
                toPartyId: "ORG_ZIZI_SERVICES",
                fromDate: stamp("2026-01-01 00:00:00")
            })
            const timesheetId = call("create#mantle.work.time.Timesheet", {
                partyId,
                statusId: "TmshApproved",
                fromDate: stamp("2026-10-12 00:00:00"),
                thruDate: stamp("2026-10-19 00:00:00")
            }).timesheetId
            const timeEntryId = call("create#mantle.work.time.TimeEntry", {
                partyId,
                vendorPartyId: "ORG_ZIZI_SERVICES",
                workEffortId: taskId,
                timesheetId,
                fromDate: stamp("2026-10-12 09:00:00"),
                thruDate: stamp("2026-10-12 11:00:00"),
                hours: 2,
                vendorHourRate: 40,
                rateTypeEnumId: "RatpStandard",
                hasModifiedRates: "Y"
            }).timeEntryId
            const invoiceId = call("create#mantle.account.invoice.Invoice", {
                invoiceTypeEnumId: "InvoiceSales",
                fromPartyId: partyId,
                toPartyId: "ORG_ZIZI_SERVICES",
                statusId: "InvoiceIncoming",
                currencyUomId: "USD",
                invoiceDate: stamp("2026-10-20 10:00:00")
            }).invoiceId
            made.invoices.push(invoiceId)
            return {timeEntryId, invoiceId}
        }
        const employee = worker("TMB_EMPLOYEE", "PrtEmployee")
        const contractor = worker("TMB_CONTRACTOR", "PrtAgent")
        const bill = (invoiceId, extra) => {
            ec.message.pushErrors()
            try {
                const out = ec.service
                    .sync()
                    .name(INVOICE + ".create#TimeEntryInvoiceItems")
                    .parameters(Object.assign({invoiceId, ratePurposeEnumId: "RaprVendor", currencyUomId: "USD"}, extra))
                    .call()
                return ec.message.hasError()
                    ? /[A-Z][A-Z_]{3,}(?=:)/.exec(ec.message.getErrorsString())?.[0] || ec.message.getErrorsString()
                    : Number(out.invoiceItemCreatedCount)
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
            }
        }
        const vendorInvoiceOf = timeEntryId => one("mantle.work.time.TimeEntry", {timeEntryId}).vendorInvoiceId || null
        return {
            named: bill(employee.invoiceId, {timeEntryIdList: [employee.timeEntryId]}),
            found: bill(employee.invoiceId, {workEffortId: projectId, workerPartyId: "TMB_EMPLOYEE"}),
            employeeInvoiced: vendorInvoiceOf(employee.timeEntryId),
            contractor: bill(contractor.invoiceId, {timeEntryIdList: [contractor.timeEntryId]}),
            contractorInvoiced: vendorInvoiceOf(contractor.timeEntryId) === contractor.invoiceId
        }
    },
    then({named, found, employeeInvoiced, contractor, contractorInvoiced}) {
        named == "EMPLOYEE_TIME"
        found == 0
        employeeInvoiced == null
        contractor == 1
        contractorInvoiced
    }
})

feature("receivables staff of the project's organization bill its time without being on the project, and find it to bill", {
    when() {
        const projectId = "TMBR"
        const clerkId = "TMB_CLERK"
        made.projects.push(projectId)
        call("mantle.work.ProjectServices.create#Project", {workEffortId: projectId, workEffortName: "Billed by receivables"})
        for (const [partyId, roleTypeId] of [
            ["ORG_ZIZI_SERVICES", "Vendor"],
            ["TMB_CLIENT", "Customer"]
        ])
            call("create#mantle.work.effort.WorkEffortParty", {
                workEffortId: projectId,
                partyId,
                roleTypeId,
                fromDate: stamp("2026-10-01 00:00:00"),
                statusId: "WeptAssigned"
            })
        call("create#mantle.work.time.TimeEntry", {
            partyId: "ORG_ZIZI_JD",
            vendorPartyId: "ORG_ZIZI_SERVICES",
            workEffortId: projectId,
            fromDate: stamp("2026-10-13 09:00:00"),
            thruDate: stamp("2026-10-13 11:00:00"),
            hours: 2,
            clientHourRate: 100,
            rateTypeEnumId: "RatpStandard",
            hasModifiedRates: "Y"
        })
        call("create#moqui.security.UserGroup", {userGroupId: clerkId, description: "Receivables clerk"})
        call("create#moqui.security.UserGroupPermission", {userGroupId: clerkId, userPermissionId: "RECEIVABLE_EDIT", fromDate: 0})
        call("create#mantle.party.Party", {partyId: clerkId, partyTypeEnumId: "PtyPerson"})
        call("create#mantle.party.Person", {partyId: clerkId, firstName: "Receivables", lastName: "Clerk"})
        call("create#moqui.security.UserAccount", {userId: clerkId, username: clerkId, partyId: clerkId})
        call("create#moqui.security.UserGroupMember", {userId: clerkId, userGroupId: clerkId, fromDate: 0})
        call("create#mantle.party.PartyRelationship", {
            fromPartyId: clerkId,
            toPartyId: "ORG_ZIZI_SERVICES",
            relationshipTypeEnumId: "PrtEmployee",
            fromDate: 0
        })
        ec.user.internalLoginUser(clerkId)
        try {
            const billing = ec.resource.script("component://mr-mantle/service/mantle/account/TimeBillingAccess.js")
            const offered = billing.billedProjectIds().includes(projectId)
            const created = call(INVOICE + ".create#ProjectInvoiceItems", {workEffortId: projectId, currencyUomId: "USD"})
            made.invoices.push(created.invoiceId)
            return {offered, created}
        } finally {
            ec.user.internalLoginUser("john.doe")
        }
    },
    then({offered, created}) {
        offered
        created.invoiceItemCreatedCount == 1
    }
})

// Big-Reviews1 3.6: each entry is rounded to the currency's digits, then added, as the unbilled list and the time detail add them
feature("#currencyUomId time in one line of an invoice (#grouping) comes to what the unbilled list and the time detail say", {
    where: [
        {currencyUomId: "USD", grouping: "all", rate: "33.33", each: "16.67", total: "50.01"},
        {currencyUomId: "USD", grouping: "worker", rate: "33.33", each: "16.67", total: "50.01"},
        {currencyUomId: "KWD", grouping: "all", rate: "3.3331", each: "1.667", total: "5.001"}
    ],
    when({currencyUomId, grouping, rate}) {
        const projectId = "TMBR" + currencyUomId + (grouping === "worker" ? "W" : "A")
        made.projects.push(projectId)
        call("mantle.work.ProjectServices.create#Project", {workEffortId: projectId, workEffortName: "Rounded billing " + projectId})
        call("update#mantle.work.effort.WorkEffort", {workEffortId: projectId, costUomId: currencyUomId})
        for (const [partyId, roleTypeId] of [
            ["ORG_ZIZI_SERVICES", "Vendor"],
            ["TMB_CLIENT", "Customer"]
        ])
            call("create#mantle.work.effort.WorkEffortParty", {
                workEffortId: projectId,
                partyId,
                roleTypeId,
                fromDate: stamp("2026-10-01 00:00:00"),
                statusId: "WeptAssigned"
            })
        const timesheetId = call("create#mantle.work.time.Timesheet", {
            partyId: "ORG_ZIZI_JD",
            statusId: "TmshApproved",
            fromDate: stamp("2026-10-12 00:00:00"),
            thruDate: stamp("2026-10-19 00:00:00")
        }).timesheetId
        for (const hour of ["09", "10", "11"])
            call("create#mantle.work.time.TimeEntry", {
                partyId: "ORG_ZIZI_JD",
                vendorPartyId: "ORG_ZIZI_SERVICES",
                workEffortId: projectId,
                timesheetId,
                fromDate: stamp("2026-10-13 " + hour + ":00:00"),
                thruDate: stamp("2026-10-13 " + hour + ":30:00"),
                hours: 0.5,
                clientHourRate: rate,
                rateTypeEnumId: "RatpStandard",
                hasModifiedRates: "Y"
            })
        const unbilled = call("mantle.work.ProjectServices.get#UnbilledSummary", {workEffortId: projectId, withEntries: true}).projectList[0]
        const {invoiceId} = call(INVOICE + ".create#ProjectInvoiceItems", {
            workEffortId: projectId,
            approvedOnly: true,
            billableOnly: true,
            includeExpenses: false,
            entryGrouping: grouping,
            currencyUomId
        })
        made.invoices.push(invoiceId)
        return {
            unbilled,
            invoice: one("mantle.account.invoice.Invoice", {invoiceId}),
            items: Array.from(ec.entity.find("mantle.account.invoice.InvoiceItem").condition("invoiceId", invoiceId).list()),
            detail: call(INVOICE + ".get#InvoiceTimeDetail", {invoiceId})
        }
    },
    then({unbilled, invoice, items, detail, currencyUomId, each, total}) {
        unbilled.currencyUomId == currencyUomId && unbilled.entryList.every(entry => dec(entry.amount).eq(dec(each)))
        dec(unbilled.readyAmount).eq(dec(total))
        items.length == 1 && dec(items[0].amount).eq(dec(total))
        dec(invoice.invoiceTotal).eq(dec(total))
        detail.entryList.every(entry => dec(entry.amount).eq(dec(each)))
        dec(detail.amount).eq(dec(total))
    }
})
