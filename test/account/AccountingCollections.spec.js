// Collections (AC-10): a contact with its outcome and next action, a promise and its state, dunning levels, and a reminder
// run that leaves out a disputed invoice and, when one recipient fails, sends the rest and later only the one that failed.
// Standalone: spec-local organization, customers and users; mail through the capture.
const helper = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const svc = (name, p) => helper().call(name, p)
const collections = (name, p) => helper().call("mantle.account.CollectionServices." + name, p)
const refused = (name, p) => helper().rejected(name, p)
const one = (entity, key) => helper().lib.one(entity, key)
const rows = (entity, key) => helper().lib.rows(entity, key)
// a run's notices with the invoices each names (DunningNoticeInvoice), as comma separated text
const noticeRows = key =>
    rows("mantle.account.invoice.DunningNotice", key).map(notice =>
        Object.assign(helper().lib.map(notice), {
            invoiceIds: rows("mantle.account.invoice.DunningNoticeInvoice", {
                dunningRunId: notice.dunningRunId,
                dunningNoticeSeqId: notice.dunningNoticeSeqId
            })
                .map(row => row.invoiceId)
                .sort()
                .join(",")
        })
    )
const capture = ec.factory.getTool("MailCapture")
const prefix = "NATIVE_COLL"
// A calendar day from today in the AR users' time zone (America/Chicago unless the runner's user has one), whoever is
// logged in: the services age and remind as those users, so a day written as john.doe (UTC) was a day off between
// midnight UTC and midnight in that zone.
let arZone
const day = offset =>
    ec.l10n.format(new Date(Number(ec.user.nowTimestamp) + offset * 86400000), "yyyy-MM-dd", null, arZone)
let f, second, overdueId, disputedId, secondId, runId
// A customer of the organization with a billing address.
function customer(partyId, email) {
    login("john.doe")
    svc("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    svc("create#mantle.party.Organization", {partyId, organizationName: partyId + " customer"})
    svc("create#mantle.party.PartyRole", {partyId, roleTypeId: "Customer"})
    svc("mantle.party.ContactServices.create#EmailAddress", {partyId, emailAddress: email, contactMechPurposeId: "EmailBilling"})
}

// An issued invoice of the organization (the fixture's, by default) to a customer, due a number of days ago.
function overdue(customerPartyId, amount, daysAgo, fixture = f) {
    login(fixture.users.ar)
    arZone ??= ec.user.userAccount?.timeZone || null
    const made = svc("mantle.account.InvoiceServices.create#Receivable", {organizationPartyId: fixture.org, customerPartyId})
    svc("mantle.account.InvoiceServices.store#InvoiceDraftItem", {
        invoiceId: made.invoiceId,
        itemTypeEnumId: "ItemTimeEntry",
        quantity: "1",
        amount,
        description: "Consulting"
    })
    const invoice = one("mantle.account.invoice.Invoice", {invoiceId: made.invoiceId})
    svc("mantle.account.InvoiceServices.change#InvoiceState", {
        invoiceId: made.invoiceId,
        action: "finalize",
        lastUpdatedStamp: invoice.lastUpdatedStamp
    })
    login("john.doe")
    svc("update#mantle.account.invoice.Invoice", {
        invoiceId: made.invoiceId,
        dueDate: day(-daysAgo)
    })
    // its due schedule moved with it
    for (const row of rows("mantle.account.invoice.InvoiceDueSchedule", {invoiceId: made.invoiceId}))
        svc("update#mantle.account.invoice.InvoiceDueSchedule", {
            invoiceId: made.invoiceId,
            dueScheduleSeqId: row.dueScheduleSeqId,
            dueDate: day(-daysAgo)
        })
    return made.invoiceId
}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = helper().fixtures(prefix)
        svc("mantle.party.ContactServices.create#EmailAddress", {
            partyId: f.customer,
            emailAddress: "payables@customer.example",
            contactMechPurposeId: "EmailBilling"
        })
        second = prefix + "_SECOND"
        svc("create#mantle.party.Party", {partyId: second, partyTypeEnumId: "PtyOrganization"})
        svc("create#mantle.party.Organization", {partyId: second, organizationName: prefix + " second customer"})
        svc("create#mantle.party.PartyRole", {partyId: second, roleTypeId: "Customer"})
        capture.enable()
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    },
    cleanupSpec() {
        capture.reset()
    }
})

feature("AR records a call with its outcome and a next action on the customer; a reader cannot", {
    when() {
        overdueId = overdue(f.customer, "120", 12)
        login(f.users.ar)
        const recorded = collections("record#Activity", {
            organizationPartyId: f.org,
            customerPartyId: f.customer,
            activityType: "call",
            outcomeEnumId: "CaoReached",
            note: "Will pay next week",
            nextActionDate: new Date(Number(ec.user.nowTimestamp) + 2 * 86400000),
            nextActionName: "Call again",
            assignToPartyId: f.users.read
        })
        const history = collections("get#CustomerCollections", {organizationPartyId: f.org, customerPartyId: f.customer})
        login(f.users.read)
        const denied = refused("mantle.account.CollectionServices.record#Activity", {
            organizationPartyId: f.org,
            customerPartyId: f.customer,
            outcomeEnumId: "CaoReached"
        })
        return {
            recorded,
            done: one("mantle.work.effort.WorkEffort", {workEffortId: recorded.workEffortId}),
            next: one("mantle.work.effort.WorkEffort", {workEffortId: recorded.nextWorkEffortId}),
            link: one("mantle.work.effort.WorkEffortRecord", {
                workEffortId: recorded.workEffortId,
                recordEntityName: "mantle.party.Party",
                recordId: f.customer
            }),
            assigned: rows("mantle.work.effort.WorkEffortParty", {
                workEffortId: recorded.nextWorkEffortId,
                roleTypeId: "Assignee"
            }),
            history,
            denied
        }
    },
    then({done, next, link, assigned, history, denied}) {
        done.statusId == "WeComplete"
        done.purposeEnumId == "WepPhoneCall"
        next.statusId != "WeComplete"
        next.workEffortName == "Call again"
        link != null
        assigned.some(row => row.partyId == f.users.read)
        history.activities.length == 2
        history.nextActions.length == 1
        history.activities.some(row => row.outcomeText == "Reached the customer" && row.description == "Will pay next week")
        denied.includes("PERMISSION_DENIED")
    }
})

feature("a promise to pay is open until its day and cannot be dated in the past; a dispute marks its invoice", {
    when() {
        disputedId = overdue(f.customer, "40", 5)
        login(f.users.ar)
        const past = refused("mantle.account.CollectionServices.store#Promise", {
            organizationPartyId: f.org,
            customerPartyId: f.customer,
            amount: "50",
            promisedDate: day(-1)
        })
        const promise = collections("store#Promise", {
            organizationPartyId: f.org,
            customerPartyId: f.customer,
            amount: "50",
            promisedDate: day(3),
            invoiceIdList: [overdueId]
        })
        const open = collections("get#CustomerCollections", {organizationPartyId: f.org, customerPartyId: f.customer}).promises
        collections("store#Promise", {
            organizationPartyId: f.org,
            customerPartyId: f.customer,
            collectionPromiseId: promise.collectionPromiseId,
            // as Y does
            cancel: true
        })
        collections("record#Activity", {
            organizationPartyId: f.org,
            customerPartyId: f.customer,
            outcomeEnumId: "CaoDisputed",
            note: "Hours not agreed",
            invoiceIdList: [disputedId]
        })
        const after = collections("get#CustomerCollections", {organizationPartyId: f.org, customerPartyId: f.customer})
        return {
            past,
            open,
            after,
            disputed: one("mantle.account.invoice.Invoice", {invoiceId: disputedId}),
            // the invoices each names are rows (D2): which promises and activities name an invoice is a find
            promised: rows("mantle.account.invoice.CollectionPromiseInvoice", {invoiceId: overdueId}),
            disputing: rows("mantle.account.invoice.CollectionActivityInvoice", {invoiceId: disputedId})
        }
    },
    then({past, open, after, disputed, promised, disputing}) {
        past.includes("PROMISED_DATE_PAST")
        open.length == 1
        open[0].state == "open"
        open[0].invoiceIds == overdueId
        promised.length == 1 && promised[0].collectionPromiseId == open[0].collectionPromiseId
        disputing.length == 1
        after.activities.some(row => row.workEffortId == disputing[0].workEffortId && row.invoiceIds == disputedId)
        after.promises[0].state == "cancelled"
        disputed.disputedDate != null
        disputed.disputeNote == "Hours not agreed"
        after.disputedInvoices.some(row => row.invoiceId == disputedId)
    }
})

feature("the finance admin sets the dunning levels; AR cannot, and two levels cannot start on the same day", {
    when() {
        const level = {organizationPartyId: f.org, emailTemplateId: f.emailTemplateId, changeReason: "Setup"}
        login(f.users.ar)
        const denied = refused(
            "mantle.account.CollectionServices.store#Level",
            Object.assign({description: "Friendly reminder", daysOverdueFrom: 1}, level)
        )
        login(f.users.financeadmin)
        const first = collections("store#Level", Object.assign({description: "Friendly reminder", daysOverdueFrom: 1}, level))
        const secondLevel = collections(
            "store#Level",
            Object.assign({description: "Second reminder", daysOverdueFrom: 30, cadenceDays: 14}, level)
        )
        const duplicate = refused(
            "mantle.account.CollectionServices.store#Level",
            Object.assign({description: "Again", daysOverdueFrom: 30}, level)
        )
        // a change that gives only the wording keeps the rest; the new row holds its own reason and author, the ended one its own
        const changed = collections("store#Level", {
            organizationPartyId: f.org,
            dunningLevelId: secondLevel.dunningLevelId,
            description: "Second reminder, please pay",
            changeReason: "Clearer wording"
        })
        // a level ended with true, as Y does, has no successor
        const third = collections("store#Level", Object.assign({description: "Last reminder", daysOverdueFrom: 90}, level))
        collections("store#Level", {organizationPartyId: f.org, dunningLevelId: third.dunningLevelId, ended: true, changeReason: "Two are enough"})
        const levels = rows("mantle.account.invoice.DunningLevel", {organizationPartyId: f.org})
        return {
            ended3: levels.find(row => row.dunningLevelId == third.dunningLevelId),
            successor3: levels.some(row => row.previousLevelId == third.dunningLevelId),
            denied,
            first,
            secondLevel,
            duplicate,
            ended: one("mantle.account.invoice.DunningLevel", {dunningLevelId: secondLevel.dunningLevelId}),
            successor: one("mantle.account.invoice.DunningLevel", {dunningLevelId: changed.dunningLevelId})
        }
    },
    then({denied, first, secondLevel, duplicate, ended, successor, ended3, successor3}) {
        ended3.thruDate != null && successor3 == false
        denied.includes("PERMISSION_DENIED")
        !!first.dunningLevelId
        ended.sequenceNum == 2
        duplicate.includes("LEVEL_DUPLICATE")
        ended.thruDate != null && ended.changeReason == "Setup"
        successor.dunningLevelId != secondLevel.dunningLevelId
        successor.description == "Second reminder, please pay"
        successor.cadenceDays == 14 && successor.daysOverdueFrom == 30 && successor.emailTemplateId == f.emailTemplateId
        successor.changeReason == "Clearer wording" && successor.createdByUserId == f.users.financeadmin
        successor.previousLevelId == secondLevel.dunningLevelId
    }
})

feature("a reminder run leaves out the disputed invoice and names why", {
    when() {
        secondId = overdue(second, "75", 8)
        login(f.users.ar)
        const preview = collections("preview#Dunning", {organizationPartyId: f.org})
        runId = preview.dunningRunId
        const run = collections("get#DunningRun", {dunningRunId: runId})
        return {preview, notices: run.notices}
    },
    then({preview, notices}) {
        preview.noticeCount == 2
        preview.incomplete == false
        notices.some(row => row.customerPartyId == f.customer && row.statusId == "DntPending" && row.invoiceIds == overdueId)
        notices.some(row => row.statusId == "DntExcluded" && row.excludedReason == "DISPUTED" && row.invoiceIds == disputedId)
        notices.some(row => row.customerPartyId == second && row.statusId == "DntPending" && row.invoiceIds == secondId)
    }
})

feature("a failed recipient does not stop the others, and sending again sends only the one that failed", {
    when() {
        capture.clear()
        login(f.users.ar)
        // A template can create a Ready message even when its server refuses the recipient.
        // These notices must stay eligible for the next send after the server policy is corrected.
        login("john.doe")
        const server = {emailServerId: prefix + "_SMTP"}
        let refusedDelivery
        try {
            svc("update#moqui.basic.email.EmailServer", {...server, allowedToDomains: "unrelated.example"})
            login(f.users.ar)
            refusedDelivery = collections("send#Dunning", {dunningRunId: runId, operationKey: "dunning-refused"})
        } finally {
            login("john.doe")
            svc("update#moqui.basic.email.EmailServer", {...server, allowedToDomains: null})
            login(f.users.ar)
        }
        const sent = collections("send#Dunning", {dunningRunId: runId, operationKey: "dunning-first"})
        const repeated = collections("send#Dunning", {dunningRunId: runId, operationKey: "dunning-first"})
        const firstCount = capture.count()
        login("john.doe")
        // the second customer's notice failed for want of an address: it is given one, and the run sent again
        svc("mantle.party.ContactServices.create#EmailAddress", {
            partyId: second,
            emailAddress: "billing@second.example",
            contactMechPurposeId: "EmailBilling"
        })
        const failed = noticeRows({dunningRunId: runId, customerPartyId: second})[0]
        svc("update#mantle.account.invoice.DunningNotice", {
            dunningRunId: runId,
            dunningNoticeSeqId: failed.dunningNoticeSeqId,
            toAddresses: "billing@second.example"
        })
        login(f.users.ar)
        const again = collections("send#Dunning", {dunningRunId: runId, operationKey: "dunning-second"})
        return {
            refusedDelivery,
            sent,
            repeated,
            firstCount,
            totalCount: capture.count(),
            last: capture.last(),
            run: one("mantle.account.invoice.DunningRun", {dunningRunId: runId}),
            notices: noticeRows({dunningRunId: runId})
        }
    },
    then({refusedDelivery, sent, repeated, firstCount, totalCount, last, run, notices}) {
        refusedDelivery.sentCount == 0
        refusedDelivery.failedCount == 2
        refusedDelivery.results.some(row => row.customerPartyId == f.customer && row.reasonCode == "DELIVERY_FAILED")
        sent.sentCount == 1
        sent.failedCount == 1
        sent.results.some(row => row.customerPartyId == second && row.reasonCode == "RECIPIENT_REQUIRED")
        repeated.alreadyApplied == true
        firstCount == 1
        totalCount == 2
        last.toList.join() == "billing@second.example"
        last.body.includes(secondId)
        run.statusId == "DrnSent"
        notices.filter(row => row.statusId == "DntSent").length == 2
    }
})

feature("an invoice disputed after the preview is left out when the run is sent, and no reminder goes", {
    when() {
        const third = prefix + "_THIRD"
        customer(third, "ap@third.example")
        const invoiceId = overdue(third, "60", 6)
        login(f.users.ar)
        const preview = collections("preview#Dunning", {organizationPartyId: f.org})
        const notices = noticeRows({dunningRunId: preview.dunningRunId})
        collections("record#Activity", {
            organizationPartyId: f.org,
            customerPartyId: third,
            outcomeEnumId: "CaoDisputed",
            note: "Wrong rate",
            invoiceIdList: [invoiceId]
        })
        capture.clear()
        const sent = collections("send#Dunning", {dunningRunId: preview.dunningRunId, operationKey: "dunning-disputed"})
        const notice = noticeRows({
            dunningRunId: preview.dunningRunId,
            customerPartyId: third
        })[0]
        return {notices, sent, notice, count: capture.count(), invoiceId}
    },
    then({notices, sent, notice, count, invoiceId}) {
        // the reminders the earlier run sent are the same ones again: left out as sent within their cadence
        notices.filter(row => row.statusId == "DntExcluded" && row.excludedReason == "RECENT_NOTICE").length == 2
        notices.some(row => row.statusId == "DntPending" && row.invoiceIds == invoiceId)
        notice.statusId == "DntExcluded"
        notice.excludedReason == "DISPUTED"
        sent.sentCount == 0
        count == 0
    }
})

feature("an instalment past due is reminded and listed for its portion, and the credit check ages it by its schedule", {
    when() {
        const fourth = prefix + "_FOURTH"
        customer(fourth, "ap@fourth.example")
        // issued today, its first half due ten days ago and its second in twenty
        const invoiceId = overdue(fourth, "200", -20)
        login("john.doe")
        for (const row of rows("mantle.account.invoice.InvoiceDueSchedule", {invoiceId}))
            svc("delete#mantle.account.invoice.InvoiceDueSchedule", {invoiceId, dueScheduleSeqId: row.dueScheduleSeqId})
        for (const [dueScheduleSeqId, offset] of [
            ["01", -10],
            ["02", 20]
        ])
            svc("create#mantle.account.invoice.InvoiceDueSchedule", {invoiceId, dueScheduleSeqId, dueDate: day(offset), amount: 100})
        login(f.users.ar)
        const preview = collections("preview#Dunning", {organizationPartyId: f.org})
        const notice = noticeRows({
            dunningRunId: preview.dunningRunId,
            customerPartyId: fourth
        })[0]
        const credit = ec.resource
            .script("component://mr-mantle/service/mantle/account/Credit.js")
            .exposure(f.org, fourth, "USD", true)
        // the collections work list (Big-Reviews1 3.1), though the invoice's due date is in twenty days
        const work = collections("find#CollectionWork", {organizationPartyId: f.org, customerPartyId: fourth}).workRows
        return {notice, credit, invoiceId, work}
    },
    then({notice, credit, invoiceId, work}) {
        notice.statusId == "DntPending"
        notice.invoiceIds == invoiceId
        notice.overdueAmount.eq(100)
        work.length == 1
        work[0].overdueTotal.eq(100)
        work[0].daysOverdue == 10
        work[0].invoiceCount == 1
        work[0].bucket == "d30"
        credit.overdueDays == 10
        credit.overdueInvoices.eq(100)
        credit.unpaidInvoices.eq(200)
    }
})

// Big-Reviews1 3.1, 1.13: an invoice with no due date is overdue from its invoice day (R:C1-2); a customer another user
// keeps private is listed under its ID
feature("an invoice with no due date is listed from its invoice day, and another user's private customer under its ID", {
    when() {
        const fifth = prefix + "_FIFTH"
        customer(fifth, "ap@fifth.example")
        const invoiceId = overdue(fifth, "45", 0)
        login("john.doe")
        // with no due date, as an imported invoice may be: the stored row, without the rule that fills one (InvoiceSetDueDate)
        const wasDisabled = ec.artifactExecution.disableEntityEca()
        try {
            const stored = one("mantle.account.invoice.Invoice", {invoiceId})
            stored.set("dueDate", null)
            stored.set("accountingDate", day(-3))
            stored.update()
        } finally {
            if (!wasDisabled) ec.artifactExecution.enableEntityEca()
        }
        for (const row of rows("mantle.account.invoice.InvoiceDueSchedule", {invoiceId}))
            svc("delete#mantle.account.invoice.InvoiceDueSchedule", {invoiceId, dueScheduleSeqId: row.dueScheduleSeqId})
        svc("update#mantle.party.Party", {partyId: fifth, privateOwnerUserId: f.users.ap})
        login(f.users.ar)
        return {fifth, work: collections("find#CollectionWork", {organizationPartyId: f.org, customerPartyId: fifth}).workRows}
    },
    then({fifth, work}) {
        work.length == 1
        work[0].customerName == fifth
        work[0].overdueTotal.eq(45)
        work[0].daysOverdue == 3
    }
})

feature("a reminder sent by one organization does not keep another's reminder to the same customer", {
    when() {
        const other = helper().fixtures(prefix + "2")
        login(other.users.financeadmin)
        collections("store#Level", {
            organizationPartyId: other.org,
            description: "Reminder",
            daysOverdueFrom: 1,
            emailTemplateId: other.emailTemplateId
        })
        // the first organization's customer, reminded by it in the earlier run, owes this organization too
        const invoiceId = overdue(f.customer, "45", 4, other)
        login(other.users.ar)
        const preview = collections("preview#Dunning", {organizationPartyId: other.org})
        return {notices: noticeRows({dunningRunId: preview.dunningRunId}), invoiceId}
    },
    then({notices, invoiceId}) {
        notices.some(row => row.customerPartyId == f.customer && row.statusId == "DntPending" && row.invoiceIds == invoiceId)
        !notices.some(row => row.excludedReason == "RECENT_NOTICE")
    }
})

feature("a notice left sending is settled by AR as failed or sent with a note; a reader cannot, nor one not sending", {
    when() {
        // the instalment's notice, its email's outcome unknown (as after an exception during the email call)
        const fourth = prefix + "_FOURTH"
        const notice = noticeRows({customerPartyId: fourth})[0]
        // the row is keyed by dunningNoticeSeqId; resolve#DunningNotice keeps its noticeSeqId parameter
        const key = {dunningRunId: notice.dunningRunId, dunningNoticeSeqId: notice.dunningNoticeSeqId}
        const params = {dunningRunId: key.dunningRunId, noticeSeqId: key.dunningNoticeSeqId}
        const resolve = "mantle.account.CollectionServices.resolve#DunningNotice"
        const sending = () => {
            login("john.doe")
            svc("update#mantle.account.invoice.DunningNotice", Object.assign({statusId: "DntSending"}, key))
            login(f.users.ar)
        }
        sending()
        login(f.users.read)
        const reader = refused(resolve, Object.assign({statusId: "DntSent", note: "Customer confirmed"}, params))
        login(f.users.ar)
        const noNote = refused(resolve, Object.assign({statusId: "DntSent", note: " "}, params))
        const failed = collections("resolve#DunningNotice", Object.assign({statusId: "DntFailed", note: "Bounced"}, params))
        const failedNotice = one("mantle.account.invoice.DunningNotice", key)
        const partial = one("mantle.account.invoice.DunningRun", {dunningRunId: key.dunningRunId}).statusId
        const notSending = refused(resolve, Object.assign({statusId: "DntSent", note: "Again"}, params))
        sending()
        collections("resolve#DunningNotice", Object.assign({statusId: "DntSent", note: "Customer confirmed"}, params))
        return {
            reader,
            noNote,
            failed,
            failedNotice,
            partial,
            notSending,
            notice: one("mantle.account.invoice.DunningNotice", key),
            run: one("mantle.account.invoice.DunningRun", {dunningRunId: key.dunningRunId})
        }
    },
    then({reader, noNote, failed, failedNotice, partial, notSending, notice, run}) {
        reader.includes("PERMISSION_DENIED")
        noNote.includes("NOTE_REQUIRED")
        failed.statusId == "DntFailed"
        failedNotice.errorMessage == "Settled: Bounced"
        partial == "DrnPartial"
        notSending.includes("NOTICE_NOT_SENDING")
        notice.statusId == "DntSent"
        notice.sentDate != null
        notice.errorMessage == "Settled: Customer confirmed"
        run.statusId == "DrnSent"
    }
})

feature("a reminder from an organization with no billing email is not sent, and says why", {
    when() {
        const fourth = prefix + "_NOSENDER"
        customer(fourth, "ap@fourth.example")
        overdue(fourth, "70", 6)
        const disputed = overdue(fourth, "30", 6)
        // the organization's billing email, which a reminder is sent from, ended for this run
        login("john.doe")
        const billing = rows("mantle.party.contact.PartyContactMech", {partyId: f.org, contactMechPurposeId: "EmailBilling"})
            .filter(row => !row.thruDate)
        for (const row of billing)
            svc("update#mantle.party.contact.PartyContactMech", {partyContactMechId: row.partyContactMechId, thruDate: ec.user.nowTimestamp})
        let sent, notice
        try {
            login(f.users.ar)
            const preview = collections("preview#Dunning", {organizationPartyId: f.org})
            // one of its invoices disputed after the preview: a notice that cannot be sent keeps naming both
            login("john.doe")
            svc("update#mantle.account.invoice.Invoice", {invoiceId: disputed, disputedDate: ec.user.nowTimestamp})
            login(f.users.ar)
            capture.clear()
            sent = collections("send#Dunning", {dunningRunId: preview.dunningRunId, operationKey: "dunning-no-sender"})
            notice = noticeRows({dunningRunId: preview.dunningRunId, customerPartyId: fourth})[0]
        } finally {
            login("john.doe")
            for (const row of billing) svc("update#mantle.party.contact.PartyContactMech", {partyContactMechId: row.partyContactMechId, thruDate: null})
        }
        return {sent, notice, count: capture.count(), billing: billing.length, disputed}
    },
    then({sent, notice, count, billing, disputed}) {
        billing > 0
        notice.invoiceIds.split(",").length == 2 && notice.invoiceIds.includes(disputed)
        sent.results.some(row => row.reasonCode == "SENDER_REQUIRED")
        notice.statusId == "DntFailed" && notice.errorMessage.startsWith("SENDER_REQUIRED")
        count == 0
    }
})
