// Recurring invoices (AC-09) and the aging as of a day (AC-12, F36): a schedule from a template invoice, a period made once
// however often it is retried, the job making the periods due and recording a failure; the aging of a past day, with what
// was paid after it still open and a 121-day-old invoice in the last bucket, and Mantle's aging view fixed the same way;
// another user's private contact counted under its ID, and an instalment's detail row aged by its oldest open portion.
// Standalone: spec-local organization, customer and users.
const helper = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const svc = (name, p) => helper().call(name, p)
const recurring = (name, p) => helper().call("mantle.account.RecurringInvoiceServices." + name, p)
const refused = (name, p) => helper().rejected(name, p)
const one = (entity, key) => helper().lib.one(entity, key)
const rows = (entity, key) => helper().lib.rows(entity, key)
const prefix = "NATIVE_RECUR"
const stamp = offset => new Date(Number(ec.user.nowTimestamp) + offset * 86400000)
// A calendar day offset from today in the user's zone, by calendar arithmetic (as PaymentTerms.js addDays): steps of 24
// hours from now cross a daylight saving change, and in the last hour of the day land on the next day.
function day(offset) {
    const [year, month, date] = ec.l10n.format(new Date(Number(ec.user.nowTimestamp)), "yyyy-MM-dd").split("-").map(Number)
    const value = new Date(Date.UTC(year, month - 1, date + offset))
    const pad = n => String(n).padStart(2, "0")
    return value.getUTCFullYear() + "-" + pad(value.getUTCMonth() + 1) + "-" + pad(value.getUTCDate())
}
const calendar = value => helper().lib.policy.calendarDateText(value)
let f, scheduleId, firstInvoiceId, lateScheduleId, failingScheduleId, paidId, oldId

// An issued invoice dated and due the days given (its stored due schedule moved with it).
function issued(amount, invoiceDaysAgo, dueDaysAgo) {
    login(f.users.ar)
    const invoice = helper().draft(f, amount)
    svc("mantle.account.InvoiceServices.change#InvoiceState", {
        invoiceId: invoice.invoiceId,
        action: "finalize",
        lastUpdatedStamp: invoice.lastUpdatedStamp
    })
    login("john.doe")
    svc("update#mantle.account.invoice.Invoice", {
        invoiceId: invoice.invoiceId,
        invoiceDate: stamp(-invoiceDaysAgo),
        accountingDate: day(-invoiceDaysAgo),
        dueDate: day(-dueDaysAgo)
    })
    for (const row of rows("mantle.account.invoice.InvoiceDueSchedule", {invoiceId: invoice.invoiceId}))
        svc("update#mantle.account.invoice.InvoiceDueSchedule", {
            invoiceId: row.invoiceId,
            dueScheduleSeqId: row.dueScheduleSeqId,
            dueDate: day(-dueDaysAgo)
        })
    return invoice.invoiceId
}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = helper().fixtures(prefix)
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("AR schedules a monthly invoice from a template; AP and an empty template are refused", {
    when() {
        login(f.users.ar)
        const template = helper().draft(f, "1500")
        const empty = svc("mantle.account.InvoiceServices.create#Receivable", {
            organizationPartyId: f.org,
            customerPartyId: f.customer
        })
        const request = {
            organizationPartyId: f.org,
            templateInvoiceId: template.invoiceId,
            description: "Office rent",
            intervalUomId: "TF_mon",
            intervalQuantity: 1,
            startDate: day(0)
        }
        const made = recurring("store#Schedule", request)
        scheduleId = made.invoiceScheduleId
        const emptyRefused = refused(
            "mantle.account.RecurringInvoiceServices.store#Schedule",
            Object.assign({}, request, {templateInvoiceId: empty.invoiceId})
        )
        login(f.users.ap)
        const denied = refused("mantle.account.RecurringInvoiceServices.store#Schedule", request)
        return {schedule: one("mantle.account.invoice.InvoiceSchedule", {invoiceScheduleId: scheduleId}), emptyRefused, denied}
    },
    then({schedule, emptyRefused, denied}) {
        schedule.statusId == "IschActive"
        schedule.partyId == f.customer
        calendar(schedule.nextDate) == day(0)
        emptyRefused.includes("TEMPLATE_EMPTY")
        denied.includes("PERMISSION_DENIED")
    }
})

feature("a schedule is changed by its own side's editor, and keeps its side and party whatever template is named", {
    when() {
        login("john.doe")
        const bill = svc("create#mantle.account.invoice.Invoice", {
            invoiceTypeEnumId: "InvoiceSales",
            fromPartyId: f.customer,
            toPartyId: f.org,
            currencyUomId: "USD",
            statusId: "InvoiceIncoming",
            invoiceDate: ec.user.nowTimestamp
        }).invoiceId
        const store = "mantle.account.RecurringInvoiceServices.store#Schedule"
        const status = () => one("mantle.account.invoice.InvoiceSchedule", {invoiceScheduleId: scheduleId}).statusId
        const otherSide = refused(store, {invoiceScheduleId: scheduleId, templateInvoiceId: bill})
        login(f.users.ap)
        const byPayables = refused(store, {invoiceScheduleId: scheduleId, templateInvoiceId: bill, statusId: "IschPaused"})
        const after = status()
        login(f.users.ar)
        recurring("store#Schedule", {invoiceScheduleId: scheduleId, statusId: "IschPaused"})
        const paused = status()
        recurring("store#Schedule", {invoiceScheduleId: scheduleId, statusId: "IschActive"})
        const template = one("mantle.account.invoice.InvoiceSchedule", {invoiceScheduleId: scheduleId}).templateInvoiceId
        const another = helper().draft(f, "1600").invoiceId
        // another template with the state: both are written, each with its check
        recurring("store#Schedule", {invoiceScheduleId: scheduleId, statusId: "IschPaused", description: "Rent of the office"})
        const both = refused(store, {invoiceScheduleId: scheduleId, statusId: "IschActive", templateInvoiceId: bill})
        const kept = Object.assign({}, one("mantle.account.invoice.InvoiceSchedule", {invoiceScheduleId: scheduleId}))
        recurring("store#Schedule", {invoiceScheduleId: scheduleId, statusId: "IschActive", templateInvoiceId: another})
        const resumed = Object.assign({}, one("mantle.account.invoice.InvoiceSchedule", {invoiceScheduleId: scheduleId}))
        recurring("store#Schedule", {invoiceScheduleId: scheduleId, templateInvoiceId: template})
        return {otherSide, byPayables, after, paused, final: status(), both, kept, resumed, another, template}
    },
    then({otherSide, byPayables, after, paused, final, both, kept, resumed, another, template}) {
        both.includes("PERMISSION_DENIED")
        kept.statusId == "IschPaused" && kept.templateInvoiceId == template && kept.description == "Rent of the office"
        resumed.statusId == "IschActive" && resumed.templateInvoiceId == another
        otherSide.includes("TEMPLATE_PARTY")
        byPayables.includes("PERMISSION_DENIED")
        after == "IschActive" && paused == "IschPaused" && final == "IschActive"
    }
})

feature("a period previews its draft, and generating it twice makes one draft", {
    when() {
        login(f.users.ar)
        const preview = recurring("preview#Period", {invoiceScheduleId: scheduleId})
        const first = recurring("generate#Invoices", {invoiceScheduleId: scheduleId, occurrenceDate: day(0)})
        const again = recurring("generate#Invoices", {invoiceScheduleId: scheduleId, occurrenceDate: day(0)})
        firstInvoiceId = first.invoiceId
        const made = one("mantle.account.invoice.Invoice", {invoiceId: first.invoiceId})
        return {
            preview,
            first,
            again,
            made,
            items: rows("mantle.account.invoice.InvoiceItem", {invoiceId: first.invoiceId}),
            occurrences: rows("mantle.account.invoice.InvoiceScheduleOccurrence", {invoiceScheduleId: scheduleId}),
            schedule: one("mantle.account.invoice.InvoiceSchedule", {invoiceScheduleId: scheduleId})
        }
    },
    then({preview, first, again, made, items, occurrences, schedule}) {
        preview.total.eq(1500)
        preview.lines.length == 1
        preview.invoiceId == null
        first.alreadyGenerated == false
        again.alreadyGenerated == true
        again.invoiceId == first.invoiceId
        made.statusId == "InvoiceInProcess"
        made.toPartyId == f.customer
        items.length == 1
        occurrences.length == 1
        calendar(schedule.nextDate) > day(0)
    }
})

feature("the job makes the periods due and records a failure with its reason and notice", {
    when() {
        login(f.users.ar)
        const late = helper().draft(f, "200")
        lateScheduleId = recurring("store#Schedule", {
            organizationPartyId: f.org,
            templateInvoiceId: late.invoiceId,
            intervalUomId: "TF_wk",
            intervalQuantity: 1,
            startDate: day(-15)
        }).invoiceScheduleId
        const failing = helper().draft(f, "90")
        failingScheduleId = recurring("store#Schedule", {
            organizationPartyId: f.org,
            templateInvoiceId: failing.invoiceId,
            intervalUomId: "TF_mon",
            intervalQuantity: 1,
            startDate: day(0)
        }).invoiceScheduleId
        login("john.doe")
        for (const item of rows("mantle.account.invoice.InvoiceItem", {invoiceId: failing.invoiceId}))
            svc("delete#mantle.account.invoice.InvoiceItem", {invoiceId: item.invoiceId, invoiceItemSeqId: item.invoiceItemSeqId})
        const ran = recurring("run#Schedules", {})
        const again = recurring("run#Schedules", {})
        const failed = one("mantle.account.invoice.InvoiceScheduleOccurrence", {
            invoiceScheduleId: failingScheduleId,
            occurrenceDate: day(0)
        })
        const notices = rows("moqui.security.user.NotificationMessage", {
            topic: "RecurringInvoiceFailed",
            recordId: failingScheduleId
        })
        const recipients = notices.length
            ? rows("moqui.security.user.NotificationMessageUser", {notificationMessageId: notices[0].notificationMessageId})
            : []
        return {
            ran,
            again,
            lateMade: rows("mantle.account.invoice.InvoiceScheduleOccurrence", {invoiceScheduleId: lateScheduleId}),
            failed,
            recipients,
            noticeCount: notices.length
        }
    },
    then({ran, again, lateMade, failed, recipients, noticeCount}) {
        ran.generatedCount == 3
        ran.failedCount == 1
        again.generatedCount == 0
        lateMade.length == 3
        lateMade.every(row => row.statusId == "IsoGenerated" && row.invoiceId)
        failed.statusId == "IsoFailed"
        failed.errorMessage.includes("TEMPLATE_EMPTY")
        failed.invoiceId == null
        recipients.some(row => row.userId == f.users.ar)
        // failed again on the second run, still one notice for the period
        again.failedCount == 1
        noticeCount == 1
        failed.attemptCount == 2
    }
})

feature("a schedule whose template got other parties, exchanged them or was cancelled bills nobody, and is changed, paused and ended", {
    when() {
        const S = "mantle.account.invoice.InvoiceSchedule"
        login("john.doe")
        const other = prefix + "_OTHERCUST"
        svc("create#mantle.party.Party", {partyId: other, partyTypeEnumId: "PtyOrganization"})
        const walk = (change, sideless = false) => {
            login(f.users.ar)
            const {invoiceId} = helper().draft(f, "75")
            const cadence = {organizationPartyId: f.org, templateInvoiceId: invoiceId, intervalUomId: "TF_mon", intervalQuantity: 1, startDate: day(0)}
            // sideless: one made before a schedule kept its side
            const {invoiceScheduleId} = sideless
                ? svc("create#" + S, {...cadence, partyId: f.customer, nextDate: day(0), statusId: "IschActive"})
                : recurring("store#Schedule", cadence)
            login("john.doe")
            svc("update#mantle.account.invoice.Invoice", {invoiceId, ...change})
            recurring("run#Schedules", {})
            const made = one("mantle.account.invoice.InvoiceScheduleOccurrence", {invoiceScheduleId, occurrenceDate: day(0)})
            const notices = rows("moqui.security.user.NotificationMessage", {topic: "RecurringInvoiceFailed", recordId: invoiceScheduleId})
            const told = rows("moqui.security.user.NotificationMessageUser", {notificationMessageId: notices[0]?.notificationMessageId})
                .map(row => row.userId)
            login(f.users.ap)
            const byPayables = refused("mantle.account.RecurringInvoiceServices.store#Schedule", {invoiceScheduleId, statusId: "IschPaused"})
            login(f.users.ar)
            const states = [{description: "Later"}, {statusId: "IschPaused"}, {statusId: "IschActive"}, {statusId: "IschEnded"}].map(values => {
                recurring("store#Schedule", {invoiceScheduleId, ...values})
                return one(S, {invoiceScheduleId}).statusId
            })
            return {made, states, told, byPayables, description: one(S, {invoiceScheduleId}).description}
        }
        return {all: [
            walk({toPartyId: other}),
            walk({statusId: "InvoiceCancelled"}),
            walk({fromPartyId: other}),
            walk({fromPartyId: other}, true),
            walk({fromPartyId: f.customer, toPartyId: f.org})
        ]}
    },
    then({all}) {
        all.every(walk => walk.states.join() == "IschActive,IschPaused,IschActive,IschEnded" && walk.description == "Later")
        all.every(walk => walk.made.statusId == "IsoFailed" && walk.made.invoiceId == null)
        // the schedule stays a customer's: its billers are told, and who does the bills does not change it
        all.every(walk => walk.told.includes(f.users.ar) && !walk.told.includes(f.users.ap) && walk.byPayables.includes("PERMISSION_DENIED"))
        Array.of(0, 2, 3, 4).every(index => all[index].made.errorMessage.includes("TEMPLATE_PARTY"))
    }
})

feature("a draft copies every template line but its calculated tax, a child under its parent, and no reference", {
    when() {
        login(f.users.ar)
        const template = helper().draft(f, "100")
        login("john.doe")
        svc("update#mantle.account.invoice.Invoice", {invoiceId: template.invoiceId, referenceNumber: "PO-TEMPLATE"})
        const parent = rows("mantle.account.invoice.InvoiceItem", {invoiceId: template.invoiceId})[0]
        svc("create#mantle.account.invoice.InvoiceItem", {
            invoiceId: template.invoiceId,
            invoiceItemSeqId: "90",
            parentItemSeqId: parent.invoiceItemSeqId,
            itemTypeEnumId: "ItemDiscount",
            quantity: 1,
            amount: -10,
            isAdjustment: "Y",
            itemDate: stamp(-3),
            description: "Loyalty discount"
        })
        svc("create#mantle.account.invoice.InvoiceItem", {
            invoiceId: template.invoiceId,
            invoiceItemSeqId: "91",
            parentItemSeqId: parent.invoiceItemSeqId,
            itemTypeEnumId: "ItemSalesTax",
            quantity: 1,
            amount: 6,
            taxCalculated: "Y",
            description: "Sales tax"
        })
        login(f.users.ar)
        const scheduleId = recurring("store#Schedule", {
            organizationPartyId: f.org,
            templateInvoiceId: template.invoiceId,
            intervalUomId: "TF_mon",
            intervalQuantity: 1,
            startDate: day(0)
        }).invoiceScheduleId
        const made = recurring("generate#Invoices", {invoiceScheduleId: scheduleId})
        return {
            parent,
            invoice: one("mantle.account.invoice.Invoice", {invoiceId: made.invoiceId}),
            lines: rows("mantle.account.invoice.InvoiceItem", {invoiceId: made.invoiceId})
        }
    },
    then({parent, invoice, lines}) {
        lines.length == 2
        lines.some(
            line =>
                line.invoiceItemSeqId == "90" &&
                line.parentItemSeqId == parent.invoiceItemSeqId &&
                line.isAdjustment == "Y" &&
                line.itemDate != null
        )
        !lines.some(line => line.itemTypeEnumId == "ItemSalesTax")
        invoice.invoiceTotal.eq(90)
        invoice.referenceNumber == null
    }
})

feature("the aging of a past day buckets by that day, keeps what was paid after it open and ages 121 days as the last", {
    when() {
        paidId = issued("100", 80, 55)
        oldId = issued("200", 150, 131)
        issued("50", 5, 0)
        login("john.doe")
        svc("create#mantle.account.payment.Payment", {
            paymentId: prefix + "_PAY",
            fromPartyId: f.customer,
            toPartyId: f.org,
            amount: 100,
            amountUomId: "USD",
            statusId: "PmntDelivered",
            effectiveDate: ec.user.nowTimestamp
        })
        svc("create#mantle.account.payment.PaymentApplication", {
            paymentApplicationId: prefix + "_APP",
            paymentId: prefix + "_PAY",
            invoiceId: paidId,
            amountApplied: 100,
            appliedDate: ec.user.nowTimestamp
        })
        login(f.users.read)
        const past = svc("mantle.ledger.LedgerReportServices.run#Aging", {organizationPartyId: f.org, asOfDate: day(-10)})
        const now = svc("mantle.ledger.LedgerReportServices.run#Aging", {
            organizationPartyId: f.org,
            partyId: f.customer
        })
        return {past, now, row: past.agingRows.find(row => row.partyId == f.customer)}
    },
    then({past, now, row}) {
        past.complete == true
        row.period2.eq(100)
        row.periodRemaining.eq(200)
        row.current.eq(0)
        row.total.eq(300)
        past.totals[0].total.eq(300)
        now.detailRows.some(detail => detail.invoiceId == oldId && detail.bucket == 5)
        !now.detailRows.some(detail => detail.invoiceId == paidId)
    }
})

feature("the aging refuses a day after today, another organization and a user without the side's reads", {
    when() {
        login(f.users.ar)
        const future = refused("mantle.ledger.LedgerReportServices.run#Aging", {organizationPartyId: f.org, asOfDate: day(2)})
        const payables = refused("mantle.ledger.LedgerReportServices.run#Aging", {
            organizationPartyId: f.org,
            invoiceType: "payable"
        })
        const other = refused("mantle.ledger.LedgerReportServices.run#Aging", {organizationPartyId: "ORG_ZIZI_RETAIL"})
        const receivables = svc("mantle.ledger.LedgerReportServices.run#Aging", {organizationPartyId: f.org})
        return {future, payables, other, receivables}
    },
    then({future, payables, other, receivables}) {
        future.includes("AS_OF_FUTURE")
        payables.includes("PERMISSION_DENIED")
        other.includes("ORGANIZATION_DENIED")
        receivables.agingRows.length == 1
    }
})

feature("Mantle's aging view puts an invoice 121 days past due in its last bucket", {
    when() {
        issued("70", 140, 121)
        login("john.doe")
        // the view's day arithmetic is per database, named by dbConfName in the context
        globalThis.dbConfName = ec.entity.getDatabaseConfName("mantle.account.invoice.Invoice")
        const found = ec.entity
            .find("mantle.account.invoice.InvoiceAgingSummary")
            .condition("fromPartyId", f.org)
            .condition("toPartyId", f.customer)
            .condition("statusId", "in", ["InvoiceFinalized", "InvoiceSent"])
            .selectField("periodRemaining")
            .selectField("totalDue")
            .disableAuthz()
            .one()
        // a customer with a second role: the sums are not multiplied, and a filter by its role (Marble's Aging) finds
        // them once
        svc("create#mantle.party.PartyRole", {partyId: f.customer, roleTypeId: "Supplier"})
        const sums = role => {
            let query = ec.entity
                .find("mantle.account.invoice.InvoiceAgingSummary")
                .condition("fromPartyId", f.org)
                .condition("toPartyId", f.customer)
                .condition("statusId", "in", ["InvoiceFinalized", "InvoiceSent"])
            if (role) query = query.condition("toRoleTypeId", role)
            return query.selectField("totalDue").disableAuthz().list()
        }
        return {found, plain: sums(null), customer: sums("Customer"), supplier: sums("Supplier"), carrier: sums("Carrier")}
    },
    then({found, plain, customer, supplier, carrier}) {
        // 131 and 121 days past due today: 200 and 70 beyond the fourth period
        found.periodRemaining.eq(270)
        found.totalDue.eq(320)
        plain.length == 1
        plain[0].totalDue.eq(320)
        customer.length == 1
        customer[0].totalDue.eq(320)
        supplier[0].totalDue.eq(320)
        carrier.length == 0 || carrier[0].totalDue == null
    }
})

feature("a payroll-origin invoice is no template: a schedule of one is refused, and one whose template is such cannot be previewed (SEC-BOS-92)", {
    when() {
        login(f.users.ar)
        const payroll = helper().draft(f, "2100")
        const later = helper().draft(f, "900")
        const request = {organizationPartyId: f.org, description: "Payroll copy", intervalUomId: "TF_mon", intervalQuantity: 1, startDate: day(0)}
        const laterSchedule = recurring("store#Schedule", Object.assign({}, request, {templateInvoiceId: later.invoiceId})).invoiceScheduleId
        login("john.doe")
        // the mark a pay run's finalization writes (PayrollObligations.js)
        for (const invoiceId of [payroll.invoiceId, later.invoiceId])
            svc("update#mantle.account.invoice.Invoice", {invoiceId, payrollOrigin: "Y"})
        login(f.users.ar)
        const scheduled = refused(
            "mantle.account.RecurringInvoiceServices.store#Schedule",
            Object.assign({}, request, {templateInvoiceId: payroll.invoiceId})
        )
        const previewed = refused("mantle.account.RecurringInvoiceServices.preview#Period", {invoiceScheduleId: laterSchedule})
        return {scheduled, previewed}
    },
    then({scheduled, previewed}) {
        scheduled.includes("TEMPLATE_UNAVAILABLE")
        previewed.includes("TEMPLATE_UNAVAILABLE")
    }
})

feature("another user's private contact is counted under its ID; an instalment's detail ages by its oldest open portion", {
    when() {
        // issued today, its first half due ten days ago and its second in twenty
        const invoiceId = issued("200", 0, -20)
        login("john.doe")
        for (const row of rows("mantle.account.invoice.InvoiceDueSchedule", {invoiceId}))
            svc("delete#mantle.account.invoice.InvoiceDueSchedule", {invoiceId, dueScheduleSeqId: row.dueScheduleSeqId})
        for (const [dueScheduleSeqId, offset] of [
            ["01", -10],
            ["02", 20]
        ])
            svc("create#mantle.account.invoice.InvoiceDueSchedule", {
                invoiceId,
                dueScheduleSeqId,
                dueDate: day(offset),
                amount: 100
            })
        svc("update#mantle.party.Party", {partyId: f.customer, privateOwnerUserId: f.users.ar})
        try {
            login(f.users.read)
            const all = svc("mantle.ledger.LedgerReportServices.run#Aging", {organizationPartyId: f.org})
            const party = svc("mantle.ledger.LedgerReportServices.run#Aging", {
                organizationPartyId: f.org,
                partyId: f.customer
            })
            return {all, detail: party.detailRows.find(row => row.invoiceId == invoiceId)}
        } finally {
            login("john.doe")
            svc("update#mantle.party.Party", {partyId: f.customer, privateOwnerUserId: null})
        }
    },
    then({all, detail}) {
        all.agingRows.length == 1
        all.agingRows[0].partyName == f.customer
        all.agingRows[0].total.eq(all.totals[0].total)
        all.complete == true
        detail.bucket == 1
        detail.daysPastDue == 10
    }
})

// Big-Reviews1 3.2: the aging Marble's reports show, from Mantle
feature("a party's aging by currency: an instalment, a credit, an unapplied payment; by invoice day; invoice rows a page", {
    when() {
        const customer = prefix + "_CUST2"
        login("john.doe")
        svc("create#mantle.party.Party", {partyId: customer, partyTypeEnumId: "PtyOrganization"})
        svc("create#mantle.party.Organization", {partyId: customer, organizationName: prefix + " second customer"})
        svc("create#mantle.party.PartyRole", {partyId: customer, roleTypeId: "Customer"})
        // issued to the customer, dated and due the days ago given, with its portions (days ago and amount)
        const issue = (amount, invoiceDaysAgo, dueDaysAgo, portions, changes = {}) => {
            login(f.users.ar)
            const made = svc("mantle.account.InvoiceServices.create#Receivable", {
                organizationPartyId: f.org,
                customerPartyId: customer
            })
            const invoiceId = made.invoiceId
            svc("mantle.account.InvoiceServices.store#InvoiceDraftItem", {
                invoiceId,
                itemTypeEnumId: "ItemTimeEntry",
                quantity: "1",
                amount,
                description: "Aging"
            })
            const lastUpdatedStamp = one("mantle.account.invoice.Invoice", {invoiceId}).lastUpdatedStamp
            svc("mantle.account.InvoiceServices.change#InvoiceState", {invoiceId, action: "finalize", lastUpdatedStamp})
            login("john.doe")
            svc(
                "update#mantle.account.invoice.Invoice",
                Object.assign(
                    {
                        invoiceId,
                        invoiceDate: stamp(-invoiceDaysAgo),
                        accountingDate: day(-invoiceDaysAgo),
                        dueDate: day(-dueDaysAgo)
                    },
                    changes
                )
            )
            for (const row of rows("mantle.account.invoice.InvoiceDueSchedule", {invoiceId}))
                svc("delete#mantle.account.invoice.InvoiceDueSchedule", {invoiceId, dueScheduleSeqId: row.dueScheduleSeqId})
            portions.forEach(([daysAgo, portion], index) =>
                svc("create#mantle.account.invoice.InvoiceDueSchedule", {
                    invoiceId,
                    dueScheduleSeqId: "0" + (index + 1),
                    dueDate: day(-daysAgo),
                    amount: portion
                })
            )
            return invoiceId
        }
        // half due ten days ago, half in twenty; in euros, due in 25 days; a credit of 30
        const instalment = issue("100", 40, -20, [
            [10, 50],
            [-20, 50]
        ])
        issue("80", 5, -25, [[-25, 80]], {currencyUomId: "EUR"})
        login(f.users.ar)
        const credit = svc("mantle.account.InvoiceServices.create#InvoiceCreditMemo", {
            originalInvoiceId: instalment,
            amount: "30",
            itemTypeEnumId: "ItemTimeEntry",
            operationKey: prefix + "-aging-credit"
        }).invoiceId
        // an approver issues it (SEC-BOS-127)
        login(f.users.approve)
        const lastUpdatedStamp = one("mantle.account.invoice.Invoice", {invoiceId: credit}).lastUpdatedStamp
        svc("mantle.account.InvoiceServices.change#InvoiceState", {invoiceId: credit, action: "approve", lastUpdatedStamp})
        login("john.doe")
        svc("update#mantle.account.invoice.Invoice", {
            invoiceId: credit,
            invoiceDate: stamp(-3),
            accountingDate: day(-3),
            dueDate: day(27)
        })
        svc("create#mantle.account.payment.Payment", {
            paymentId: prefix + "_UNAPPLIED",
            paymentTypeEnumId: "PtInvoicePayment",
            fromPartyId: customer,
            toPartyId: f.org,
            amount: 25,
            amountUomId: "USD",
            statusId: "PmntDelivered",
            effectiveDate: ec.user.nowTimestamp
        })
        login(f.users.read)
        const aging = p => svc("mantle.ledger.LedgerReportServices.run#Aging", Object.assign({organizationPartyId: f.org}, p))
        const row = (report, currency) => report.agingRows.find(row => row.partyId == customer && row.currencyUomId == currency)
        const due = aging({partyId: customer})
        const dated = aging({partyId: customer, ageBy: "invoiceDate"})
        const page = aging({detail: "Y", pageSize: 2, pageIndex: 1})
        return {
            due: {usd: row(due, "USD"), eur: row(due, "EUR"), detail: due.detailRows},
            dated: {usd: row(dated, "USD"), eur: row(dated, "EUR"), ageBy: dated.ageBy},
            page,
            instalment,
            credit
        }
    },
    then({due, dated, page, instalment, credit}) {
        due.usd.current.eq(20) && due.usd.period1.eq(50) && due.usd.total.eq(70)
        due.usd.unappliedTotal.eq(25) && due.usd.balanceDue.eq(45)
        due.eur.current.eq(80) && due.eur.total.eq(80) && due.eur.unappliedTotal.eq(0)
        due.detail.length == 3
        due.detail.find(row => row.invoiceId == instalment).period1.eq(50)
        due.detail.find(row => row.invoiceId == credit).openAmount.eq(-30)
        dated.ageBy == "invoiceDate"
        dated.usd.period2.eq(100) && dated.usd.period1.eq(-30) && dated.usd.current.eq(0)
        dated.eur.period1.eq(80)
        page.detailRows.length == 2
        page.detailPageIndex == 1
        page.detailRowsCount == page.invoiceCount
    }
})
