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
    login(users[first], "moqui1!!")
    try {
        return run()
    } finally {
        login("john.doe")
    }
}
const STORE = "mantle.humanres.ExpenseServices.store#ExpenseInvoice",
    STORE_LINE = "mantle.humanres.ExpenseServices.store#ExpenseInvoiceItem"
const statusOf = invoiceId => ec.entity.find("mantle.account.invoice.Invoice").condition("invoiceId", invoiceId).one().statusId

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
                newPassword: "moqui1!!",
                newPasswordVerify: "moqui1!!"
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
                        .find("mantle.account.invoice.Invoice")
                        .condition({fromPartyId: parties.Cora, statusId: "InvoiceReceived"})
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
