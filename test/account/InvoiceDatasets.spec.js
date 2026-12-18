// The invoice datasets (Big-Reviews1 D-1; report/mantle-sales-invoices.json and mantle-sales-invoices-due.json, over the
// MantleSalesInvoice document of data/15-seed-initial/SalesDocumentsAndReports.xml): each reader reads the invoices of their own
// organizations (get#OrganizationRowFilter on fromPartyId), only those the books count (the posted statuses; the due dataset
// the open ones), never a draft or a pay run's invoice (payrollOrigin), and a user the dataset is not granted to reads nothing.
// Standalone: spec-local organizations, users and invoices, the datasets admitted and granted to a spec group.
// Run: ./moq test mr-mantle --spec InvoiceDatasets
const fixtures = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const GRANT = "INVDS_GRANT"
const DATASETS = ["mantle-sales-invoices", "mantle-sales-invoices-due"]
let a, b
const invoices = {}

function system(action) {
    login("john.doe")
    const was = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
// The invoice ids of this spec a user reads in a dataset over a time range, through the report engine as that user.
function seen(userId, datasetId, from, thru) {
    login(userId)
    ec.artifactExecution.enableAuthz()
    ec.message.pushErrors()
    try {
        const out = ec.service
            .sync()
            .name("org.moqui.report.ReportServices.query#Documents")
            .parameters({datasetId, from, thru, pageSize: 200})
            .requireNewTransaction(true)
            .call()
        if (ec.message.hasError()) return "refused: " + ec.message.getErrorsString()
        const mine = Object.values(invoices)
        return Array.from(out?.hits || [])
            .map(hit => hit.body?.invoiceId)
            .filter(id => mine.includes(id))
            .sort()
            .join(",")
    } catch (error) {
        return "refused: " + error.message
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
}

spec({
    setupSpec() {
        system(() => {
            const h = fixtures()
            a = h.fixtures("INVDS_A")
            b = h.fixtures("INVDS_B")
            call("create#moqui.security.UserGroup", {userGroupId: GRANT, description: "Invoice dataset spec grant"})
            call("create#moqui.security.ArtifactGroup", {artifactGroupId: GRANT, description: "Invoice dataset spec"})
            for (const artifactName of DATASETS.map(id => "org.moqui.report.dataset." + id).concat([
                "org.moqui.report.ReportServices.query#Documents"
            ]))
                call("create#moqui.security.ArtifactGroupMember", {
                    artifactGroupId: GRANT,
                    artifactName,
                    artifactTypeEnumId: "AT_SERVICE",
                    nameIsPattern: "N",
                    inheritAuthz: "Y"
                })
            call("create#moqui.security.ArtifactAuthz", {
                artifactAuthzId: GRANT,
                userGroupId: GRANT,
                artifactGroupId: GRANT,
                authzTypeEnumId: "AUTHZT_ALLOW",
                authzActionEnumId: "AUTHZA_ALL"
            })
            call("create#moqui.entity.document.DataDocumentUserGroup", {dataDocumentId: "MantleSalesInvoice", userGroupId: GRANT})
            for (const datasetId of DATASETS)
                if (!ec.entity.find("moqui.report.BusinessDataset").condition("datasetId", datasetId).one())
                    call("create#moqui.report.BusinessDataset", {datasetId, admittedDate: new Date(), versionNumber: 1})
            for (const userId of [a.users.read, b.users.read])
                call("create#moqui.security.UserGroupMember", {userGroupId: GRANT, userId, fromDate: 0})
            // A's issued invoice, due ten days ago; a pay run's invoice; a draft; B's issued invoice
            invoices.issued = h.invoice(a, "100")
            invoices.payroll = h.invoice(a, "40")
            invoices.draft = call("create#mantle.account.invoice.Invoice", {
                invoiceTypeEnumId: "InvoiceSales",
                fromPartyId: a.org,
                toPartyId: a.customer,
                statusId: "InvoiceInProcess",
                invoiceDate: a.timestamp,
                currencyUomId: "USD"
            }).invoiceId
            invoices.other = h.invoice(b, "70")
            const set = (invoiceId, fields) =>
                ec.entity.find("mantle.account.invoice.Invoice").condition("invoiceId", invoiceId).one().setAll(fields).update()
            set(invoices.issued, {dueDate: new Date(Number(ec.user.nowTimestamp) - 10 * 86400000)})
            set(invoices.payroll, {payrollOrigin: "Y", dueDate: new Date(Number(ec.user.nowTimestamp) - 10 * 86400000)})
            set(invoices.other, {dueDate: new Date(Number(ec.user.nowTimestamp) - 10 * 86400000)})
            ec.search.indexDocuments(
                Object.values(invoices).flatMap(invoiceId =>
                    Array.from(ec.entity.getDataDocuments("MantleSalesInvoice", {invoiceId}))
                )
            )
        })
    }
})

feature("each organization's reader reads its own posted invoices and open ones past due, never a draft or a pay run's", {
    when() {
        const document = system(
            () => Array.from(ec.entity.getDataDocuments("MantleSalesInvoice", {invoiceId: invoices.payroll}))[0]
        )
        return {
            document,
            aInvoices: seen(a.users.read, "mantle-sales-invoices", "now-2d", "now+2d"),
            aDue: seen(a.users.read, "mantle-sales-invoices-due", "now-30d", "now/d"),
            bInvoices: seen(b.users.read, "mantle-sales-invoices", "now-2d", "now+2d"),
            notGranted: seen(a.users.ar, "mantle-sales-invoices", "now-2d", "now+2d")
        }
    },
    then({document, aInvoices, aDue, bInvoices, notGranted}) {
        document.payrollOrigin == "Y"
        aInvoices == invoices.issued
        aDue == invoices.issued
        bInvoices == invoices.other
        notGranted.startsWith("refused")
    }
})
