// submit#ExpenseInvoice (humanres/ExpenseServices.xml; mr-marble plan/MR-Upgrade.md D5): a project expense invoice of no claim is
// submitted or cancelled by the person it is from while it is a draft; an empty one is refused, another's is not available and a
// submitted one no longer changes; store#ExpenseInvoice and store#ExpenseInvoiceItem (mr-marble §6.12 C, My Account's description
// and lines through Mantle) change only the person's own draft and its expense lines. New spec, no Groovy original.
const EXPENSE = "mantle.humanres.ExpenseServices.submit#ExpenseInvoice"
const parties = {}
const users = {}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    }
})

function errorOf(name, params) {
    try {
        call(name, params)
    } catch (e) {
        ec.message.clearErrors()
        return String(e.message)
    }
    return null
}
const as = (first, run) => {
    login(users[first], "Lantern-quartz-41!")
    try {
        return run()
    } finally {
        login("john.doe")
    }
}
const STORE = "mantle.humanres.ExpenseServices.store#ExpenseInvoice",
    STORE_LINE = "mantle.humanres.ExpenseServices.store#ExpenseInvoiceItem"
const statusOf = invoiceId => ec.entity.find("mantle.account.invoice.InvoiceAndOrganization").condition("invoiceId", invoiceId).condition("direction", "payable").one().statusId

feature("a contractor's own expense invoice: empty refused, submitted, then locked; another's not available; a draft cancelled", {
    when() {
        call("create#mantle.party.Party", {partyId: "EIS_VENDOR", partyTypeEnumId: "PtyOrganization", ownerPartyId: "_NA_"})
        call("create#mantle.party.Organization", {partyId: "EIS_VENDOR", organizationName: "Expense Submit Vendor"})
        // an internal organization, so the expense invoice to it starts Incoming (create#Invoice)
        call("create#mantle.party.PartyRole", {partyId: "EIS_VENDOR", roleTypeId: "OrgInternal"})
        for (const first of ["Cora", "Dale"]) {
            const username = `eis.${first.toLowerCase()}`
            parties[first] = call("mantle.party.PartyServices.create#Person", {firstName: first, lastName: "Expense"}).partyId
            users[first] = username
            call("mantle.party.PartyServices.create#PartyUserAccount", {
                partyId: parties[first],
                emailAddress: `${username}@example.com`,
                username,
                newPassword: "Lantern-quartz-41!",
                newPasswordVerify: "Lantern-quartz-41!"
            })
        }
        const make = () =>
            call("mantle.account.InvoiceServices.create#ProjectExpenseInvoice", {
                fromPartyId: parties.Cora,
                toPartyId: "EIS_VENDOR"
            }).invoiceId
        const filled = make()
        const empty = make()
        call("create#mantle.account.invoice.InvoiceItem", {
            invoiceId: filled,
            invoiceItemSeqId: "01",
            itemTypeEnumId: "ItemExpTravAir",
            quantity: 1,
            amount: 120
        })
        const emptyRefused = as("Cora", () => errorOf(EXPENSE, {invoiceId: empty}))
        const otherRefused = as("Dale", () => errorOf(EXPENSE, {invoiceId: filled}))
        const submitted = as("Cora", () => errorOf(EXPENSE, {invoiceId: filled}))
        const afterSubmit = statusOf(filled)
        const again = as("Cora", () => errorOf(EXPENSE, {invoiceId: filled, action: "cancel"}))
        const cancelled = as("Cora", () => errorOf(EXPENSE, {invoiceId: empty, action: "cancel"}))
        return {
            emptyRefused,
            otherRefused,
            submitted,
            afterSubmit,
            again,
            cancelled,
            filledStatus: statusOf(filled),
            emptyStatus: statusOf(empty)
        }
    },
    then({emptyRefused, otherRefused, submitted, afterSubmit, again, cancelled, filledStatus, emptyStatus}) {
        emptyRefused.includes("TOTAL_REQUIRED")
        otherRefused.includes("RECORD_UNAVAILABLE")
        submitted == null
        afterSubmit == "InvoiceReceived"
        again.includes("INVOICE_LOCKED")
        cancelled == null
        filledStatus == "InvoiceReceived"
        emptyStatus == "InvoiceCancelled"
    }
})

feature("a contractor makes an expense invoice for the project they work on, to its vendor", {
    when() {
        call("mantle.work.ProjectServices.create#Project", {
            workEffortId: "EISP",
            workEffortName: "Expense project",
            ownerPartyId: "EIS_VENDOR",
            statusId: "WeInProgress",
            assignToPartyId: parties.Cora,
            assignRoleTypeId: "Worker"
        })
        const {invoiceId} = as("Cora", () =>
            call("mantle.account.InvoiceServices.create#ProjectExpenseInvoice", {
                fromPartyId: parties.Cora,
                toPartyId: "EIS_VENDOR",
                workEffortId: "EISP"
            })
        )
        const linked = ec.entity.find("mantle.work.effort.WorkEffortInvoice").condition({workEffortId: "EISP", invoiceId}).count()
        return {invoiceId, linked, status: statusOf(invoiceId)}
    },
    then({invoiceId, linked, status}) {
        !!invoiceId
        linked == 1
        status == "InvoiceIncoming"
    }
})

feature(
    "a contractor's own draft: its description and expense lines through Mantle, nobody else's, no other line, none once sent",
    {
        when() {
            const invoiceId = call("mantle.account.InvoiceServices.create#ProjectExpenseInvoice", {
                fromPartyId: parties.Cora,
                toPartyId: "EIS_VENDOR"
            }).invoiceId
            // a worker's time line, as create#ProjectInvoiceItems bills it
            call("create#mantle.account.invoice.InvoiceItem", {
                invoiceId,
                invoiceItemSeqId: "50",
                itemTypeEnumId: "ItemTimeEntry",
                quantity: 2,
                amount: 40
            })
            const described = as("Cora", () => errorOf(STORE, {invoiceId, description: "Site visit"}))
            const otherDescribed = as("Dale", () => errorOf(STORE, {invoiceId, description: "Not mine"}))
            const added = as("Cora", () =>
                call(STORE_LINE, {invoiceId, itemTypeEnumId: "ItemExpTravAir", description: "Fare", quantity: 1, amount: 30})
            )
            const wrongType = as("Cora", () =>
                errorOf(STORE_LINE, {invoiceId, itemTypeEnumId: "ItemProduct", description: "Widget", amount: 5})
            )
            const timeChanged = as("Cora", () => errorOf(STORE_LINE, {invoiceId, invoiceItemSeqId: "50", amount: 1}))
            const otherLine = as("Dale", () => errorOf(STORE_LINE, {invoiceId, description: "Mine?", amount: 5}))
            const changed = as("Cora", () =>
                errorOf(STORE_LINE, {invoiceId, invoiceItemSeqId: added.invoiceItemSeqId, amount: 35})
            )
            const line = ec.entity
                .find("mantle.account.invoice.InvoiceItem")
                .condition({invoiceId, invoiceItemSeqId: added.invoiceItemSeqId})
                .one()
            const sentLocked = as("Cora", () =>
                errorOf(STORE, {
                    invoiceId: ec.entity
                        .find("mantle.account.invoice.InvoiceAndOrganization")
                        .condition({direction: "payable", fromPartyId: parties.Cora, statusId: "InvoiceReceived"})
                        .one().invoiceId,
                    description: "After"
                })
            )
            const removed = as("Cora", () =>
                errorOf(STORE_LINE, {invoiceId, invoiceItemSeqId: added.invoiceItemSeqId, remove: true})
            )
            const lines = ec.entity.find("mantle.account.invoice.InvoiceItem").condition("invoiceId", invoiceId).count()
            const invoice = ec.entity.find("mantle.account.invoice.Invoice").condition("invoiceId", invoiceId).one()
            return {
                described,
                otherDescribed,
                added,
                wrongType,
                timeChanged,
                otherLine,
                changed,
                line,
                sentLocked,
                removed,
                lines,
                invoice
            }
        },
        then({
            described,
            otherDescribed,
            added,
            wrongType,
            timeChanged,
            otherLine,
            changed,
            line,
            sentLocked,
            removed,
            lines,
            invoice
        }) {
            described == null
            invoice.description == "Site visit"
            otherDescribed.includes("RECORD_UNAVAILABLE")
            !!added.invoiceItemSeqId
            wrongType.includes("EXPENSE_TYPE_INVALID")
            timeChanged.includes("LINE_NOT_EXPENSE")
            otherLine.includes("RECORD_UNAVAILABLE")
            changed == null
            Number(String(line.amount)) == 35
            sentLocked.includes("INVOICE_LOCKED")
            removed == null
            lines == 1
        }
    }
)

feature(
    "an expense claim's description and lines go through the claim's services: stale, another's, a page as receipt refused; its tax kept",
    {
        when() {
            call("create#mantle.party.Party", {
                partyId: "EIS_EMPLOYER",
                partyTypeEnumId: "PtyOrganization",
                ownerPartyId: "EIS_EMPLOYER"
            })
            call("create#mantle.party.Organization", {partyId: "EIS_EMPLOYER", organizationName: "Expense Submit Employer"})
            call("create#mantle.party.PartyRole", {partyId: "EIS_EMPLOYER", roleTypeId: "OrgInternal"})
            call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
                organizationPartyId: "EIS_EMPLOYER",
                sourcePartyId: "DefaultSettings",
                baseCurrencyUomId: "USD"
            })
            call("mantle.humanres.EmploymentServices.create#Employment", {
                fromPartyId: parties.Cora,
                toPartyId: "EIS_EMPLOYER",
                fromDate: "2001-01-01T00:00:00Z"
            })
            call("create#moqui.security.UserGroup", {userGroupId: "EIS_SELF", description: "Expense submit spec: self-service"})
            call("create#moqui.security.UserGroupPermission", {
                userGroupId: "EIS_SELF",
                userPermissionId: "PEOPLE_SELF_SERVICE",
                fromDate: "2001-01-01T00:00:00Z"
            })
            for (const first of ["Cora", "Dale"]) {
                const userId = ec.entity.find("moqui.security.UserAccount").condition("username", users[first]).one().userId
                call("create#moqui.security.UserGroupMember", {userGroupId: "EIS_SELF", userId, fromDate: "2001-01-01T00:00:00Z"})
            }
            const invoiceId = as(
                "Cora",
                () =>
                    call("mantle.account.InvoiceServices.create#ProjectExpenseInvoice", {
                        expenseClaim: true,
                        fromPartyId: parties.Cora,
                        purpose: "Spec trip"
                    }).invoiceId
            )
            const stale = as("Cora", () => errorOf(STORE, {invoiceId, description: "Stale", revision: "1"}))
            const described = as("Cora", () => errorOf(STORE, {invoiceId, description: "Spec trip to the plant"}))
            const otherDescribed = as("Dale", () => errorOf(STORE, {invoiceId, description: "Not mine"}))
            const added = as("Cora", () =>
                call(STORE_LINE, {
                    invoiceId,
                    itemTypeEnumId: "ItemExpTravMealsEnt",
                    description: "Lunch",
                    itemDate: "2026-03-02",
                    amount: 50,
                    taxAmount: 5
                })
            )
            const seq = added.invoiceItemSeqId
            const taxOf = () =>
                ec.entity.find("mantle.humanres.expense.ExpenseClaimItem").condition({invoiceId, invoiceItemSeqId: seq}).one()
                    ?.taxAmount
            // My Account (store#ExpenseInvoiceItem) sends no tax: the line's stays; store#ClaimItem's empty tax clears it
            const kept = as("Cora", () => errorOf(STORE_LINE, {invoiceId, invoiceItemSeqId: seq, amount: 60}))
            const keptTax = taxOf()
            const cleared = as("Cora", () =>
                errorOf("mantle.humanres.ExpenseServices.store#ClaimItem", {invoiceId, invoiceItemSeqId: seq, taxAmount: null})
            )
            const clearedTax = taxOf()
            const page = as("Cora", () =>
                errorOf(STORE_LINE, {
                    invoiceId,
                    invoiceItemSeqId: seq,
                    receiptFile: {fileName: "receipt.html", contentType: "text/plain", size: 20}
                })
            )
            const otherLine = as("Dale", () => errorOf(STORE_LINE, {invoiceId, invoiceItemSeqId: seq, amount: 1}))
            // a line's day by the user's calendar: today is taken, tomorrow's midnight, under a day away, is not
            const dayText = offset => ec.l10n.format(new Date(Number(ec.user.nowTimestamp) + offset * 86400000), "yyyy-MM-dd")
            const onDay = offset =>
                as("Cora", () => errorOf(STORE_LINE, {invoiceId, invoiceItemSeqId: seq, itemDate: dayText(offset)}))
            const tomorrow = onDay(1)
            const today = onDay(0)
            // a receipt is a claim line's: a contractor's draft is refused one
            const draft = call("mantle.account.InvoiceServices.create#ProjectExpenseInvoice", {
                fromPartyId: parties.Cora,
                toPartyId: "EIS_VENDOR"
            }).invoiceId
            const contractorReceipt = as("Cora", () =>
                errorOf(STORE_LINE, {
                    invoiceId: draft,
                    description: "Fare",
                    amount: 5,
                    receiptFile: {fileName: "r.pdf", size: 20}
                })
            )
            const contractorTomorrow = as("Cora", () =>
                errorOf(STORE_LINE, {invoiceId: draft, description: "Fare", amount: 5, itemDate: dayText(1)})
            )
            const invoice = ec.entity.find("mantle.account.invoice.Invoice").condition("invoiceId", invoiceId).one()
            return {
                tomorrow,
                today,
                contractorTomorrow,
                stale,
                described,
                otherDescribed,
                kept,
                keptTax,
                cleared,
                clearedTax,
                page,
                otherLine,
                contractorReceipt,
                invoice
            }
        },
        then({
            tomorrow,
            today,
            contractorTomorrow,
            stale,
            described,
            otherDescribed,
            kept,
            keptTax,
            cleared,
            clearedTax,
            page,
            otherLine,
            contractorReceipt,
            invoice
        }) {
            stale.includes("REVISION_CHANGED")
            described == null
            invoice.description == "Spec trip to the plant"
            otherDescribed.includes("RECORD_UNAVAILABLE")
            kept == null
            Number(String(keptTax)) == 5
            cleared == null
            clearedTax == null
            page.includes("RECEIPT_INVALID")
            otherLine.includes("RECORD_UNAVAILABLE")
            contractorReceipt.includes("RECEIPT_CLAIM_ONLY")
            tomorrow.includes("DATE_FUTURE") && contractorTomorrow.includes("DATE_FUTURE")
            today == null
        }
    }
)
