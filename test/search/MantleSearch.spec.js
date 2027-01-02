// Mantle's search callers on the search facade, over Mantle's data and a small sales fixture: the feed indexes the Mantle
// document types, including the wiki pages; the sales report services and projected inventory aggregate the fixture's
// orders and invoices; party search, the universal search and the general search run; and a user limited to their
// organizations sees nothing owned by another, in results, totals or facets, whatever the filter set that limits them is
// named. Ported from mr-moqui's
// crates/moqui-host/tests/mantle_search.rs. New spec, no Groovy original.
const dayMillis = 86400000
// the fixture's dates are days before now at noon, so the weekly periods hold them whatever today is
const noon = (() => { const date = new Date(); date.setHours(12, 0, 0, 0); return date.getTime() })()
const day = (days) => noon - days * dayMillis
const pad = (n) => String(n).padStart(2, "0")
const ymd = (millis) => { const date = new Date(millis); return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` }
const customers = ["SF_CUST_A", "SF_CUST_B"]

spec({
    stepwise: true,
    setupSpec() { login("john.doe") },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() },
})

// two customers (one wholesale), three orders from the retail org (one cancelled), two invoices, and a payment applied
// before the first invoice's date; and a user employed by the retail org whose group may run the general search with the
// user organization filter, which administrators may run without it, and the party search with an app's own filter set on
// filterOrgIds (administrators with the active organization's); a colleague of theirs who reads sales prices too; and a party
// of the retail org, a shared and another's
function fixture() {
    const [d8, d9, d15, d30] = [day(8), day(9), day(15), day(3650)]
    return `<entity-facade-xml>
    <mantle.party.Party partyId="SF_CUST_A" partyTypeEnumId="PtyPerson" ownerPartyId="ORG_ZIZI_RETAIL">
        <mantle.party.Person firstName="Sally" lastName="Sfixture"/>
        <mantle.party.PartyRole roleTypeId="Customer"/>
        <mantle.party.PartyIdentification partyIdTypeEnumId="PtidSsn" idValue="SFSECRETID987"/>
    </mantle.party.Party>
    <mantle.party.Party partyId="SF_CUST_B" partyTypeEnumId="PtyOrganization" ownerPartyId="ORG_ZIZI_RETAIL">
        <mantle.party.Organization organizationName="Sfixture Wholesale"/>
        <mantle.party.PartyRole roleTypeId="Customer"/>
        <mantle.party.PartyClassificationAppl partyClassificationApplId="SF_PCA_B" partyClassificationId="CustWholesale" fromDate="${d30}"/>
    </mantle.party.Party>

    <mantle.order.OrderHeader orderId="SF_ORD_1" entryDate="${d8}" placedDate="${d8}" statusId="OrderCompleted" currencyUomId="USD" productStoreId="POPC_DEFAULT" grandTotal="18.00">
        <mantle.order.OrderPart orderPartSeqId="01" vendorPartyId="ORG_ZIZI_RETAIL" customerPartyId="SF_CUST_A" statusId="OrderCompleted" isNewCustomer="Y"/>
        <mantle.order.OrderItem orderItemSeqId="01" orderPartSeqId="01" itemTypeEnumId="ItemProduct" productId="DEMO_1_1" quantity="2" unitAmount="10.00"/>
        <mantle.order.OrderItem orderItemSeqId="02" orderPartSeqId="01" itemTypeEnumId="ItemDiscount" quantity="1" unitAmount="-2.00"/>
    </mantle.order.OrderHeader>
    <mantle.order.OrderHeader orderId="SF_ORD_2" entryDate="${d15}" placedDate="${d15}" statusId="OrderApproved" currencyUomId="USD" productStoreId="POPC_DEFAULT">
        <mantle.order.OrderPart orderPartSeqId="01" vendorPartyId="ORG_ZIZI_RETAIL" customerPartyId="SF_CUST_B" statusId="OrderApproved" isNewCustomer="N"/>
        <mantle.order.OrderItem orderItemSeqId="01" orderPartSeqId="01" itemTypeEnumId="ItemProduct" productId="DEMO_2_1" quantity="3" unitAmount="5.00"/>
    </mantle.order.OrderHeader>
    <mantle.order.OrderHeader orderId="SF_ORD_3" entryDate="${d8}" placedDate="${d8}" statusId="OrderCancelled" currencyUomId="USD" productStoreId="POPC_DEFAULT">
        <mantle.order.OrderPart orderPartSeqId="01" vendorPartyId="ORG_ZIZI_RETAIL" customerPartyId="SF_CUST_A" statusId="OrderCancelled"/>
        <mantle.order.OrderItem orderItemSeqId="01" orderPartSeqId="01" itemTypeEnumId="ItemProduct" productId="DEMO_1_1" quantity="100" unitAmount="10.00"/>
    </mantle.order.OrderHeader>

    <mantle.account.invoice.Invoice invoiceId="SF_INV_1" invoiceTypeEnumId="InvoiceSales" fromPartyId="ORG_ZIZI_RETAIL" toPartyId="SF_CUST_A"
            statusId="InvoiceFinalized" invoiceDate="${d8}" currencyUomId="USD" invoiceTotal="20.00" appliedPaymentsTotal="20.00" unpaidTotal="0">
        <mantle.account.invoice.InvoiceItem invoiceFromPartyId="ORG_ZIZI_RETAIL" invoiceToPartyId="SF_CUST_A" invoiceItemSeqId="01" itemTypeEnumId="ItemProduct" productId="DEMO_1_1" quantity="2" amount="10.00"/>
    </mantle.account.invoice.Invoice>
    <mantle.account.invoice.Invoice invoiceId="SF_INV_2" invoiceTypeEnumId="InvoiceSales" fromPartyId="ORG_ZIZI_RETAIL" toPartyId="SF_CUST_B"
            statusId="InvoiceFinalized" invoiceDate="${d15}" currencyUomId="USD" invoiceTotal="15.00" appliedPaymentsTotal="0" unpaidTotal="15.00">
        <mantle.account.invoice.InvoiceItem invoiceFromPartyId="ORG_ZIZI_RETAIL" invoiceToPartyId="SF_CUST_B" invoiceItemSeqId="01" itemTypeEnumId="ItemProduct" productId="DEMO_2_1" quantity="3" amount="5.00"/>
    </mantle.account.invoice.Invoice>
    <mantle.account.payment.Payment paymentId="SF_PAY_1" paymentTypeEnumId="PtInvoicePayment" fromPartyId="SF_CUST_A" toPartyId="ORG_ZIZI_RETAIL"
            statusId="PmntDelivered" effectiveDate="${d9}" amount="20.00" amountUomId="USD"/>
    <mantle.account.payment.PaymentApplication paymentApplicationId="SF_PA_1" paymentId="SF_PAY_1" invoiceId="SF_INV_1" amountApplied="20.00" appliedDate="${d8}"/>

    <mantle.party.Party partyId="SF_EMP" partyTypeEnumId="PtyPerson">
        <mantle.party.Person firstName="Olga" lastName="Orgonly"/>
        <mantle.party.PartyRole roleTypeId="Employee"/>
    </mantle.party.Party>
    <mantle.party.PartyRelationship partyRelationshipId="SF_EMP_REL" relationshipTypeEnumId="PrtEmployee" fromPartyId="SF_EMP"
            fromRoleTypeId="Employee" toPartyId="ORG_ZIZI_RETAIL" toRoleTypeId="OrgInternal" fromDate="${d30}"/>
    <moqui.security.UserAccount userId="SF_ORG_USER" username="sf.org.user" partyId="SF_EMP" userFullName="Olga Orgonly"/>
    <mantle.party.Party partyId="SF_PRIVATE" partyTypeEnumId="PtyPerson" ownerPartyId="ORG_ZIZI_RETAIL" privateOwnerUserId="SF_ORG_USER">
        <mantle.party.Person firstName="Pia" lastName="Sfixture"/>
    </mantle.party.Party>
    <moqui.security.UserGroup userGroupId="SF_ORG_GROUP" description="Search fixture org users"/>
    <moqui.security.UserGroupMember userGroupId="SF_ORG_GROUP" userId="SF_ORG_USER" fromDate="${d30}"/>
    <mantle.party.Party partyId="SF_SELLER" partyTypeEnumId="PtyPerson">
        <mantle.party.Person firstName="Sela" lastName="Saleside"/>
        <mantle.party.PartyRole roleTypeId="Employee"/>
    </mantle.party.Party>
    <mantle.party.PartyRelationship partyRelationshipId="SF_SELLER_REL" relationshipTypeEnumId="PrtEmployee" fromPartyId="SF_SELLER"
            fromRoleTypeId="Employee" toPartyId="ORG_ZIZI_RETAIL" toRoleTypeId="OrgInternal" fromDate="${d30}"/>
    <moqui.security.UserAccount userId="SF_SALE_USER" username="sf.sale.user" partyId="SF_SELLER" userFullName="Sela Saleside"/>
    <moqui.security.UserGroup userGroupId="SF_SALE_GROUP" description="Search fixture readers of sales prices"/>
    <moqui.security.UserGroupPermission userGroupId="SF_SALE_GROUP" userPermissionId="PRICE_VIEW" fromDate="${d30}"/>
    <moqui.security.UserGroupMember userGroupId="SF_ORG_GROUP" userId="SF_SALE_USER" fromDate="${d30}"/>
    <moqui.security.UserGroupMember userGroupId="SF_SALE_GROUP" userId="SF_SALE_USER" fromDate="${d30}"/>
    <moqui.security.ArtifactGroup artifactGroupId="SF_SEARCH" description="General search, limited to the user's organizations">
        <artifacts artifactName="mantle.GeneralServices.search#MantleFiltered" artifactTypeEnumId="AT_SERVICE" inheritAuthz="Y"/>
        <artifacts artifactName="mantle.party.PartyServices.setup#UserOrganizationInfo" artifactTypeEnumId="AT_SERVICE" inheritAuthz="Y"/>
        <artifacts artifactName="mantle.search.UniversalSearchServices.search#Universal" artifactTypeEnumId="AT_SERVICE" inheritAuthz="Y"/>
        <authz artifactAuthzId="SF_SEARCH_ORG" userGroupId="SF_ORG_GROUP" authzTypeEnumId="AUTHZT_ALWAYS" authzActionEnumId="AUTHZA_ALL">
            <filters entityFilterSetId="MANTLE_USER_ORG"/></authz>
        <authz artifactAuthzId="SF_SEARCH_ADMIN" userGroupId="ADMIN" authzTypeEnumId="AUTHZT_ALWAYS" authzActionEnumId="AUTHZA_ALL"/>
    </moqui.security.ArtifactGroup>

    <mantle.party.Party partyId="SF_OTHER_ORG" partyTypeEnumId="PtyOrganization" ownerPartyId="SF_OTHER_ORG">
        <mantle.party.Organization organizationName="Another Organization"/></mantle.party.Party>
    <mantle.party.Party partyId="SF_SCOPE_OWN" partyTypeEnumId="PtyPerson" ownerPartyId="ORG_ZIZI_RETAIL">
        <mantle.party.Person firstName="Own" lastName="Sfscope"/></mantle.party.Party>
    <mantle.party.Party partyId="SF_SCOPE_SHARED" partyTypeEnumId="PtyPerson" ownerPartyId="_NA_">
        <mantle.party.Person firstName="Shared" lastName="Sfscope"/></mantle.party.Party>
    <mantle.party.Party partyId="SF_SCOPE_OTHER" partyTypeEnumId="PtyPerson" ownerPartyId="SF_OTHER_ORG">
        <mantle.party.Person firstName="Other" lastName="Sfscope"/></mantle.party.Party>
    <mantle.party.communication.CommunicationEvent communicationEventId="SF_PUBLIC_NOTE" isRecordNote="Y" audienceEnumId="RecPublic"
            communicationEventTypeId="Comment" statusId="CeSent" body="Sfnoteopen"/>
    <mantle.party.communication.CommunicationEvent communicationEventId="SF_STAFF_NOTE" isRecordNote="Y" audienceEnumId="RecInternal"
            communicationEventTypeId="Comment" statusId="CeSent" body="Sfnotestaff"/>
    <mantle.party.communication.CommunicationEvent communicationEventId="SF_OTHER_NOTE" isRecordNote="Y" audienceEnumId="RecInternal"
            communicationEventTypeId="Comment" statusId="CeSent" body="Sfnotestaff"/>
    <mantle.party.communication.CommunicationEvent communicationEventId="SF_NOT_NOTE" audienceEnumId="RecPublic"
            communicationEventTypeId="Email" statusId="CeSent" body="Sfnoteunrelated"/>
    <mantle.party.communication.CommunicationEventParty communicationEventId="SF_PUBLIC_NOTE" partyId="SF_SCOPE_OWN" roleTypeId="_NA_"/>
    <mantle.party.communication.CommunicationEventParty communicationEventId="SF_STAFF_NOTE" partyId="SF_SCOPE_OWN" roleTypeId="_NA_"/>
    <mantle.party.communication.CommunicationEventParty communicationEventId="SF_OTHER_NOTE" partyId="SF_SCOPE_OTHER" roleTypeId="_NA_"/>
    <mantle.party.communication.CommunicationEventParty communicationEventId="SF_NOT_NOTE" partyId="SF_SCOPE_OWN" roleTypeId="_NA_"/>
    <mantle.product.Product productId="SF_PROD_OWN" productName="Sfproduct own" productTypeEnumId="PtAsset" ownerPartyId="ORG_ZIZI_RETAIL"/>
    <mantle.product.Product productId="SF_PROD_SHARED" productName="Sfproduct shared" productTypeEnumId="PtAsset" ownerPartyId="_NA_"/>
    <mantle.product.Product productId="SF_PROD_NONE" productName="Sfproduct unowned" productTypeEnumId="PtAsset"/>
    <mantle.product.Product productId="SF_PROD_OTHER" productName="Sfproduct other" productTypeEnumId="PtAsset" ownerPartyId="SF_OTHER_ORG"/>
    <moqui.security.EntityFilterSet entityFilterSetId="SF_APP_ORG" description="An app's own organization filter set" allowMissingAlias="Y">
        <filters entityFilterId="SF_APP_ORG_PTY" entityName="mantle.party.Party" filterMap="({ownerPartyId: ['_NA_'].concat(filterOrgIds || [])})"/>
    </moqui.security.EntityFilterSet>
    <moqui.security.ArtifactGroup artifactGroupId="SF_PARTY_SEARCH" description="Party search">
        <artifacts artifactName="mantle.party.PartyServices.search#Party" artifactTypeEnumId="AT_SERVICE" inheritAuthz="Y"/>
        <authz artifactAuthzId="SF_PARTY_SEARCH_ORG" userGroupId="SF_ORG_GROUP" authzTypeEnumId="AUTHZT_ALWAYS" authzActionEnumId="AUTHZA_ALL">
            <filters entityFilterSetId="SF_APP_ORG"/></authz>
        <authz artifactAuthzId="SF_PARTY_SEARCH_ADMIN" userGroupId="ADMIN" authzTypeEnumId="AUTHZT_ALWAYS" authzActionEnumId="AUTHZA_ALL">
            <filters entityFilterSetId="MANTLE_ACTIVE_ORG"/></authz>
    </moqui.security.ArtifactGroup>
</entity-facade-xml>`
}

const num = (value) => value == null ? 0 : Number(String(value))
// the period lines of a summary, without the average and total lines at the end
const periods = (list) => (list || []).slice(0, Math.max(0, (list || []).length - 2))
const total = (lines, field) => Math.round(lines.reduce((acc, line) => acc + num(line[field]), 0) * 1000) / 1000
const documentCount = (indexName, documentType, queryString) => num(call("org.moqui.search.SearchServices.search#DataDocuments",
    { indexName, documentType, queryString, pageSize: 100 }).documentListCount)

// deliver the feed of the fixture, and wait until the sales index has its orders and invoices
function settle() {
    const started = Date.now()
    while (Date.now() - started < 30000) {
        call("org.moqui.EntityServices.process#DataFeedPending", {})
        if (documentCount("mantle_sales", "MantleSalesOrderItem", "orderId:SF_ORD_1") > 0 &&
                documentCount("mantle_sales", "MantleSalesInvoice", "invoiceId:SF_INV_2") > 0 &&
                documentCount("mantle", "MantleProduct", "Sfproduct") === 4 &&
                documentCount("mantle", "MantleParty", "partyId:SF_CUST_B") > 0) return true
    }
    return false
}

// the universal search for a name every organization in the demo data has, with the type facet
// limit 500: a one-sided finance reader's total is the authorized page (F439, F446), so a page of 100 fills up in a full
// run (Shop P5 review) and the limited total could no longer be less than the administrator's
const universalSearch = () => call("mantle.search.UniversalSearchServices.search#Universal", { q: "biziwork", limit: 500, facets: ["entityType"] })
const generalSearch = () => call("mantle.GeneralServices.search#MantleFiltered", { indexName: "mantle", queryString: "Biziwork", pageSize: 100 })

feature("the sales fixture loads and its feed is indexed", {
    when() {
        const searchAvailable = ec.search.isAvailable()
        ec.entity.makeDataLoader().xmlText(fixture()).load()
        ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
            .restore({invoiceId: "SF_INV_1", direction: "receivable", statusId: "InvoicePmtRecvd"})
        return { searchAvailable, settled: settle() }
    },
    then({ searchAvailable, settled }) {
        searchAvailable
        settled
    },
})

// every Mantle document type that has records is in its index; the wiki pages carry their page text from the manual
// data service
feature("the feed indexed the Mantle document types and the wiki pages' text", {
    expect() {
        for (const documentType of ["MantleParty", "MantleProduct", "MantleFacility", "MantleWikiPage"])
            assert(documentCount("mantle", documentType, "*:*") > 0, `${documentType} has no documents`)
        documentCount("mantle", "MantleWikiPage", '"About Us"') == 1
    },
})

// an identification number is encrypted in the database, so the party document leaves it out of the index (SEC-DAT-02)
feature("the party document indexes no identification number", {
    expect() {
        documentCount("mantle", "MantleParty", "partyId:SF_CUST_A") == 1
        documentCount("mantle", "MantleParty", "SFSECRETID987") == 0
    },
})

// totals are summed over every period line so the result does not depend on where today falls in the week; the fixture's
// customers are the filter, so the orders and invoices of other specs are out
feature("the sales order and invoice summaries over the fixture", {
    when() {
        const orders = call("mantle.sales.SalesReportServices.get#SalesOrderSummary", { interval: "w", customerPartyIds: customers })
        const invoices = call("mantle.sales.SalesReportServices.get#SalesInvoiceSummary", { interval: "w", toPartyIds: customers })
        return { orders: periods(orders.salesOrderSummaryList), invoices: periods(invoices.salesInvoiceSummaryList) }
    },
    then({ orders, invoices }) {
        // the cancelled order is out
        total(orders, "orderCount") == 2
        total(orders, "newCustomerOrderCount") == 1
        total(orders, "productSaleTotal") == 35
        total(orders, "discountTotal") == -2
        total(orders, "totalSales") == 33
        total(orders, "netSales") == 33
        total(orders, "productQuantityTotal") == 5

        total(invoices, "invoiceCount") == 2
        total(invoices, "invoiceTotal") == 35
        total(invoices, "invoicePaymentsApplied") == 20
        // paid the day before the invoice date
        total(invoices, "prePaymentsTotal") == 20
        total(invoices, "productSaleTotal") == 35
    },
})

feature("the top product of the first order's week and the invoices by customer class", {
    when() {
        // the week before the one seven days after the first order is that order's week
        const top = call("mantle.sales.SalesReportServices.get#SalesTopProduct", { interval: "w", thruDate: ymd(day(8) + 7 * dayMillis) })
        // Other currencies have their own line for each class. Only the retail fixture's USD totals apply here.
        const classes = call("mantle.sales.SalesReportServices.get#InvoicesByCustomerClass", { interval: "M", poffset: 0, thruDate: ymd(day(1)),
                fromPartyIds: ["ORG_ZIZI_RETAIL"], currencyUomIds: ["USD"] })
        const byClass = {}
        for (const line of classes.topCustomerClassList || []) if (line.customerClassId) byClass[line.customerClassId] = num(line.invoiceTotal)
        return { products: top.topProductList || [], byClass }
    },
    then({ products, byClass }) {
        products.some((product) => product.productId == "DEMO_1_1")
        // both invoices fall in this month only when the month is old enough; either way each class has at least its own total
        byClass.CustConsumer == null || byClass.CustConsumer >= 20
        byClass.CustWholesale == null || byClass.CustWholesale >= 15
    },
})

// open order quantity per product from the order items, and the available quantity from the assets
feature("projected inventory of the fixture's products", {
    when() {
        const out = call("mantle.product.InventoryReportServices.get#InventoryProjectedInfo", { productIdList: ["DEMO_1_1", "DEMO_2_1"] })
        return { info: out.infoByProductId || {} }
    },
    then({ info }) {
        // the approved order's quantity is in it; completed and cancelled orders are out
        num(info.DEMO_2_1?.orderQuantitySum) >= 3
        num(info.DEMO_1_1?.availableToPromiseTotalSum) > 0
    },
})

feature("party search by any field finds both fixture customers", {
    when() {
        const out = call("mantle.party.PartyServices.search#Party", { anyField: "Sfixture" })
        return { ids: (out.documentList || []).map((doc) => doc.partyId) }
    },
    then({ ids }) {
        ids.includes("SF_CUST_A")
        ids.includes("SF_CUST_B")
    },
})

feature("only linked public notes reach a party document, while staff search finds notes under the party's scope", {
    when() {
        const open = documentCount("mantle", "MantleParty", "Sfnoteopen")
        const staff = documentCount("mantle", "MantleParty", "Sfnotestaff")
        const messages = documentCount("mantle", "MantleCommunicationEvent", "Sfnotestaff")
        const unrelated = documentCount("mantle", "MantleParty", "Sfnoteunrelated")
        ec.user.internalLoginUser("sf.org.user")
        ec.artifactExecution.enableAuthz()
        try {
            call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
            const found = call("mantle.party.PartyServices.search#Party", {anyField: "Sfnotestaff"})
            const universal = call("mantle.search.UniversalSearchServices.search#Universal", {q: "Sfnotestaff", entityType: "MantleParty"})
            // the note search reads the newest notes up to its limit and says when there are more; a term under 3 letters reads
            // none (called as its services call it, with their grant)
            ec.artifactExecution.disableAuthz()
            const noteSearch = ec.resource.script("component://mr-mantle/service/mantle/party/PartyNoteSearch.js")
            const limited = noteSearch.notesMatched("Sfnotestaff", {noteLimit: 1})
            return {
                open, staff, messages, unrelated, limited,
                unlimited: noteSearch.notesMatched("Sfnotestaff"),
                short: noteSearch.matches("Sf"),
                parties: Array.from(found.documentList || [], row => row.partyId),
                // both say whether more notes matched than they took in
                flags: [found.noteMatchesTruncated, universal.noteMatchesTruncated],
                universal: Array.from(universal.results || [], row => row.id),
                text: JSON.stringify([found.documentList, universal.results])
            }
        } finally {
            ec.artifactExecution.disableAuthz()
            ec.user.internalLoginUser("john.doe")
        }
    },
    then(r) {
        r.open == 1
        r.staff == 0 && r.messages == 0 && r.unrelated == 0
        r.parties == ["SF_SCOPE_OWN"]
        r.universal == ["SF_SCOPE_OWN"]
        !r.text.includes("Sfnotestaff")
        r.flags == [false, false]
        r.limited.truncated == true && r.limited.partyIds.length <= 1
        r.unlimited.truncated == false
        r.short == []
    }
})

// the party search's trusted organization filter is what the user's organization filters read, whatever their set is named
// (SearchScope.js findOrganizations; SET-UI-015: Marble's set went unseen, and its members searched every organization's
// parties): their own and shared parties; only shared ones while their organizations are not known; and for an administrator
// every party with no organization active, the active one's and shared ones with one
feature("party search is held to the organizations the user's filters read, whatever the filter set's name (SET-UI-015)", {
    when() {
        // The any-field search checks notes and loads the actor's organizations. A structured lookup
        // exercises the filter before that context has been initialized.
        const found = () => Array.from(call("mantle.party.PartyServices.search#Party", { lastName: "Sfscope" }).documentList || [])
            .map((document) => document.partyId).sort().join()
        const context = ec.user.context
        const forget = () => { for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete context[name] }
        // signed in again, so the fixture's grant of the service is read
        ec.user.internalLoginUser("john.doe")
        ec.artifactExecution.enableAuthz()
        try {
            forget()
            const admin = found()
            context.activeOrgId = "SF_OTHER_ORG"
            const adminActive = found()
            forget()
            ec.user.internalLoginUser("sf.org.user")
            forget()
            const unknown = found()
            call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
            return { admin, adminActive, unknown, member: found() }
        } finally {
            ec.message.clearAll()
            ec.artifactExecution.disableAuthz()
            forget()
            login("john.doe")
        }
    },
    then({ admin, adminActive, unknown, member }) {
        admin == "SF_SCOPE_OTHER,SF_SCOPE_OWN,SF_SCOPE_SHARED"
        adminActive == "SF_SCOPE_OTHER,SF_SCOPE_SHARED"
        unknown == "SF_SCOPE_SHARED"
        member == "SF_SCOPE_OWN,SF_SCOPE_SHARED"
    },
})

// as an administrator: typed results with titles and no link of the boss set, the facility found by its title prefix; a mode the backend
// lacks is a message, not a silent fallback
feature("the universal search as an administrator", {
    when() {
        const typed = call("mantle.search.UniversalSearchServices.search#Universal", { q: "sfixture", entityType: "MantleOrder,MantleInvoice" })
        const suggest = call("mantle.search.UniversalSearchServices.search#Universal", { q: "biziwork ret", mode: "autocomplete" })
        let semanticError = ""
        try {
            call("mantle.search.UniversalSearchServices.search#Universal", { q: "pump", mode: "semantic" })
        } catch (e) { semanticError = String(e.message) }
        semanticError += ec.message.getErrorsString() || ""
        ec.message.clearErrors()
        return { typed, suggested: (suggest.results || []).map((result) => result.title), semanticError }
    },
    then({ typed, suggested, semanticError }) {
        // three orders and two invoices for the fixture customers
        num(typed.total) == 5
        // no link of the boss set leads to the generic entity screens
        typed.results.every((result) => result.url == null)
        suggested.includes("Biziwork Retail Warehouse")
        semanticError.includes("semantic capability")
    },
})

// the general and universal searches as a user of the retail org: everything found is owned by one of the user's
// organizations, and less is found than without the limit
feature("a user limited to their organizations finds only their records", {
    when() {
        // an administrator with no active organization has no limit
        const everything = num(generalSearch().documentListCount)
        const universalAll = num(universalSearch().total)
        // the fixture user has no password
        ec.user.internalLoginUser("sf.org.user")
        ec.artifactExecution.enableAuthz()
        try {
            const allowed = call("mantle.party.PartyServices.setup#UserOrganizationInfo", {}).filterOrgIds || []
            const limited = generalSearch()
            const universal = universalSearch()
            // the type facet's counts, and the owners of each party, facility and asset found
            const facetTotal = (universal.facetCounts?.entityType || []).reduce((acc, facet) => acc + num(facet.count), 0)
            const unowned = universal.results.filter((result) => ["MantleParty", "MantleFacility", "MantleAsset"].includes(result.entityType))
                .filter((result) => !["ownerPartyId", "fromPartyId", "toPartyId"]
                    .map((name) => result.attributes?.[name] ?? result.key?.[name]).filter((owner) => owner != null)
                    .some((owner) => allowed.includes(owner) || owner == "_NA_"))
                .map((result) => `${result.entityType}:${result.id}`)
            // a message only from a list everyone reads: a public forum category (the demo community's)
            const hiddenMessages = universal.results.filter((result) => result.entityType == "MantleCommunicationEvent").filter((result) => {
                const event = ec.entity.find("mantle.party.communication.CommunicationEvent").condition("communicationEventId", result.key.communicationEventId).disableAuthz().one()
                return ec.entity.find("mantle.forum.ForumCategory").condition("contactListId", event.contactListId).disableAuthz().one()?.visibilityEnumId != "FcvPublic"
            })
            return { everything, universalAll, allowed, limited, universal, facetTotal, unowned, hiddenMessages }
        } finally {
            ec.artifactExecution.disableAuthz()
            for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
            login("john.doe")
        }
    },
    then({ everything, universalAll, allowed, limited, universal, facetTotal, unowned, hiddenMessages }) {
        allowed.includes("ORG_ZIZI_RETAIL")
        // the user's own organization's records
        limited.documentList.length > 0
        // (a party of no organization, _NA_, is everyone's, as the universal search has it; other types by their own fields)
        limited.documentList.every((document) => document.ownerPartyId == null || allowed.includes(document.ownerPartyId) || document.ownerPartyId == "_NA_")
        // the limit removes other organizations' records
        num(limited.documentListCount) < everything

        // the universal search under the same limit: only the user's organizations, and no type without an organization
        num(universal.total) > 0
        num(universal.total) < universalAll
        // the type facet counts the same authorized matches as the total
        facetTotal == num(universal.total)
        hiddenMessages.length == 0
        unowned.length == 0
    },
})

// the general search takes only the index's own document types but messages and wiki pages, which have access rules of
// their own screens, for any user; under an organization limit each type by its own organization fields, as the universal
// search has them; a personal contact only for its owner, in a list of types too (SEC-DAT-81)
feature("the general search takes only its index's types, each under the user's organization limit", {
    when() {
        const typed = (documentType, queryString = "*:*") => {
            const out = call("mantle.GeneralServices.search#MantleFiltered",
                { indexName: "mantle", documentType, queryString, pageSize: 100 })
            const messages = String(ec.message.messagesString || "")
            ec.message.clearAll()
            return Object.assign({ messages }, out)
        }
        const ids = (out) => (out.documentList || []).map((document) => document._id)
        // an administrator: no organization limit
        const admin = {
            orders: num(typed("MantleOrder").documentListCount),
            otherIndex: typed("MantleSalesOrderItem"),
            messages: typed("MantleCommunicationEvent"),
            wiki: typed("MantleWikiPage", '"About Us"'),
            any: ids(typed(null, '"About Us"')),
            listed: ids(typed("MantleParty,MantleProduct", "Sfixture")),
        }
        ec.user.internalLoginUser("sf.org.user")
        ec.artifactExecution.enableAuthz()
        try {
            call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
            const orders = typed("MantleOrder")
            const products = { general: ids(typed("MantleProduct", "Sfproduct")).sort(), universal: call("mantle.search.UniversalSearchServices.search#Universal",
                { q: "Sfproduct", entityType: "MantleProduct" }).results.map((result) => result.id).sort() }
            return { admin, orders, products, ordersOwned: (orders.documentList || []).every((document) =>
                (document.parts || []).some((part) => ["ORG_ZIZI_RETAIL"].includes(part.vendorPartyId) || ["ORG_ZIZI_RETAIL"].includes(part.customerPartyId))),
                ownList: ids(typed("MantleParty,MantleProduct", "Sfixture")) }
        } finally {
            ec.message.clearAll()
            ec.artifactExecution.disableAuthz()
            for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
            login("john.doe")
        }
    },
    then({ admin, orders, products, ordersOwned, ownList }) {
        // the organization's products, and those all share: of _NA_ or of no owner
        products.general == ["SF_PROD_NONE", "SF_PROD_OWN", "SF_PROD_SHARED"]
        products.universal == products.general
        admin.orders > 0
        num(admin.otherIndex.documentListCount) == 0
        admin.otherIndex.messages.includes("MantleSalesOrderItem is not available")
        num(admin.messages.documentListCount) == 0
        admin.messages.messages.includes("MantleCommunicationEvent is not available")
        num(admin.wiki.documentListCount) == 0
        admin.any.length == 0
        // another user's personal contact is not found in a list of types; its owner finds it
        admin.listed.includes("SF_CUST_A")
        !admin.listed.includes("SF_PRIVATE")
        ownList.includes("SF_PRIVATE")
        // the organization's orders, by the order's own organization fields
        num(orders.documentListCount) > 0
        num(orders.documentListCount) < admin.orders
        ordersOwned
    },
})

// what a result carries of a record's amounts is what the record's own screens show the user (SearchScope.js amountScope)
feature("a reader of the books finds an order by its total and is shown it; a colleague finds the order, without it", {
    when() {
        const universal = (q) => call("mantle.search.UniversalSearchServices.search#Universal", { q, entityType: "MantleOrder" }).results || []
        const general = (queryString) => call("mantle.GeneralServices.search#MantleFiltered",
            { indexName: "mantle", documentType: "MantleOrder", queryString }).documentList || []
        const found = () => ({ result: universal("SF_ORD_1").find((result) => result.id == "SF_ORD_1"),
            document: general("SF_ORD_1").find((document) => document._id == "SF_ORD_1") })
        const reader = Object.assign(found(), { byTotal: universal("grandTotal:18 AND orderId:SF_ORD_1").map((result) => result.id) })
        ec.user.internalLoginUser("sf.org.user")
        ec.artifactExecution.enableAuthz()
        try {
            call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
            return { reader, colleague: found() }
        } finally {
            ec.artifactExecution.disableAuthz()
            for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
            login("john.doe")
        }
    },
    then({ reader, colleague }) {
        num(reader.result.attributes.grandTotal) == 18
        reader.result.attributes.currencyUomId == "USD"
        num(reader.document.grandTotal) == 18
        reader.byTotal.includes("SF_ORD_1")
        colleague.result.title == reader.result.title
        colleague.result.attributes.grandTotal == null
        colleague.document.parts.length == 1
        colleague.document.grandTotal == null
    },
})

feature("a reader of sales prices finds their organization's sale by its total and is shown it", {
    when() {
        ec.user.internalLoginUser("sf.sale.user")
        ec.artifactExecution.enableAuthz()
        try {
            call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
            const query = "grandTotal:18 AND orderId:SF_ORD_1"
            return {
                results: call("mantle.search.UniversalSearchServices.search#Universal", { q: query, entityType: "MantleOrder" }).results || [],
                documents: call("mantle.GeneralServices.search#MantleFiltered",
                    { indexName: "mantle", documentType: "MantleOrder", queryString: query }).documentList || []
            }
        } finally {
            ec.artifactExecution.disableAuthz()
            for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
            login("john.doe")
        }
    },
    then({ results, documents }) {
        results.map((result) => result.id).join() == "SF_ORD_1"
        num(results[0].attributes.grandTotal) == 18
        documents.map((document) => document._id).join() == "SF_ORD_1"
        num(documents[0].grandTotal) == 18
    },
})

feature("an invoice found has its totals for a reader of its side, and none for a reader of the other", {
    when() {
        const scopes = ec.resource.script("component://mr-mantle/service/mantle/search/SearchScope.js")
        const sales = {field: {name: "fromPartyId", op: "in", values: ["ORG_ZIZI_RETAIL"]}}
        const {shown} = scopes.amountScope({invoiceTotal: sales, unpaidTotal: sales})
        const invoice = (fromPartyId, toPartyId) =>
            shown("MantleInvoice", "SF_INV", {invoiceId: "SF_INV", fromPartyId, toPartyId, invoiceTotal: 20, unpaidTotal: 5})
        return {sale: invoice("ORG_ZIZI_RETAIL", "SF_CUST_A"), bill: invoice("SF_CUST_A", "ORG_ZIZI_RETAIL")}
    },
    then({sale, bill}) {
        sale.invoiceTotal == 20 && sale.unpaidTotal == 5
        bill == {invoiceId: "SF_INV", fromPartyId: "SF_CUST_A", toPartyId: "ORG_ZIZI_RETAIL"}
    },
})

// the general search keeps each hit by its record's own rule inside the user's organizations, as the universal search does
// (SearchScope.js hitHidden; SEC-DAT-98): a reported maintenance problem of the user's organization is no hit for a user
// who is not its reporter, on it or in Maintenance; an administrator finds it
feature("the general search leaves out a maintenance request the user's Maintenance reach does not admit (SEC-DAT-98)", {
    when() {
        ec.entity.makeDataLoader().xmlText(`<entity-facade-xml>
    <mantle.request.Request organizationPartyId="ORG_ZIZI_RETAIL" requestId="SF_MAINT_REQ" requestTypeEnumId="RqtMaintenance" statusId="ReqSubmitted"
            requestName="SFMAINTLEAK pump leak" requestDate="${day(2)}"/>
</entity-facade-xml>`).load()
        const found = () => (call("mantle.GeneralServices.search#MantleFiltered",
            { indexName: "mantle", documentType: "MantleRequest", queryString: "SFMAINTLEAK", pageSize: 20 }).documentList || [])
            .map((document) => document._id)
        const started = Date.now()
        let admin = []
        while (Date.now() - started < 10000 && !admin.length) {
            call("org.moqui.EntityServices.process#DataFeedPending", {})
            admin = found()
        }
        ec.user.internalLoginUser("sf.org.user")
        ec.artifactExecution.enableAuthz()
        try {
            call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
            return { admin, limited: found() }
        } finally {
            ec.message.clearAll()
            ec.artifactExecution.disableAuthz()
            for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
            login("john.doe")
        }
    },
    then({ admin, limited }) {
        admin.includes("SF_MAINT_REQ")
        !limited.includes("SF_MAINT_REQ")
    },
})

// party search leaves out a person who is only an applicant the user does not recruit, as the universal search does
// (Recruiting.js hiddenApplicants; SEC-DAT-98 review): Marble's FindParty, FindCustomer and FindSupplier search through it
feature("party search leaves out a person who is only an applicant the user does not recruit (SEC-DAT-98)", {
    when() {
        ec.entity.makeDataLoader().xmlText(`<entity-facade-xml>
    <mantle.party.Party partyId="SF_APPLICANT" partyTypeEnumId="PtyPerson" ownerPartyId="ORG_ZIZI_RETAIL">
        <mantle.party.Person firstName="Zed" lastName="Sfapplicant"/>
    </mantle.party.Party>
    <mantle.humanres.employment.EmploymentApplication employmentApplicationId="SF_APPLICATION" applyingPartyId="SF_APPLICANT"
            organizationPartyId="ORG_ZIZI_RETAIL" applicationDate="${day(1)}"/>
</entity-facade-xml>`).load()
        const indexed = () => num(call("org.moqui.search.SearchServices.search#DataDocuments",
            { indexName: "mantle_party", documentType: "MantleParty", queryString: "Sfapplicant", pageSize: 20 }).documentListCount)
        const started = Date.now()
        let count = 0
        while (Date.now() - started < 10000 && !count) {
            call("org.moqui.EntityServices.process#DataFeedPending", {})
            count = indexed()
        }
        ec.user.internalLoginUser("sf.org.user")
        ec.artifactExecution.enableAuthz()
        try {
            call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
            // the service as a screen calls it (artifact authorization off: the rule is the service's own)
            ec.artifactExecution.disableAuthz()
            const found = call("mantle.party.PartyServices.search#Party", { anyField: "Sfapplicant" })
            return { count, found: (found.documentList || []).map((document) => document.partyId), total: num(found.documentListCount) }
        } finally {
            ec.message.clearAll()
            ec.artifactExecution.disableAuthz()
            for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
            login("john.doe")
        }
    },
    then({ count, found, total }) {
        count > 0
        !found.includes("SF_APPLICANT")
        total == 0
    },
})

// the general search reads an invoice by its own side's read, as the universal search does (SearchScope.js financeHidden;
// SEC-DAT-98 review), and its count is the page's, never a total that counts a hidden hit
feature("the general search leaves out invoices the user does not read, and counts only what it shows (SEC-DAT-98)", {
    when() {
        const typed = () => call("mantle.GeneralServices.search#MantleFiltered",
            { indexName: "mantle", documentType: "MantleInvoice", queryString: "*:*", pageSize: 100 })
        const admin = typed()
        ec.user.internalLoginUser("sf.org.user")
        ec.artifactExecution.enableAuthz()
        try {
            call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
            const limited = typed()
            return { admin: num(admin.documentListCount), limitedIds: (limited.documentList || []).map((document) => document._id),
                limitedCount: num(limited.documentListCount), maxIndex: num(limited.documentListPageMaxIndex) }
        } finally {
            ec.message.clearAll()
            ec.artifactExecution.disableAuthz()
            for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
            login("john.doe")
        }
    },
    then({ admin, limitedIds, limitedCount, maxIndex }) {
        admin > 0
        limitedIds.length == 0
        limitedCount == 0
        maxIndex == 0
    },
})

// a confidential HR case is no hit in the trusted filter itself (SearchScope.js hideClauses; SEC-DAT-82): no total, no
// short page and no "more than shown" says it is there, for any user
feature("an HR case is no hit of the universal or the general search, counted or not (SEC-DAT-82)", {
    when() {
        ec.entity.makeDataLoader().xmlText(`<entity-facade-xml>
    <mantle.request.Request requestId="SF_HR_CASE" requestTypeEnumId="RqtHrCase" statusId="ReqSubmitted" requestName="SFHRCASEZED"
            requestDate="${day(2)}"/>
    <mantle.request.RequestParty requestPartyId="SF_HR_CASE_ORG" requestId="SF_HR_CASE" partyId="ORG_ZIZI_RETAIL" roleTypeId="OrgInternal" fromDate="${day(2)}"/>
</entity-facade-xml>`).load()
        // the feed's worker takes a case out of the index: delivered first, or it may remove the document put there below
        call("org.moqui.EntityServices.process#DataFeedPending", {})
        // its text is kept out of the index (PeopleCases.js documentData): an older index's document of it, as one stood
        const raw = () => num(call("org.moqui.search.SearchServices.search#DataDocuments",
            { indexName: "mantle", documentType: "MantleRequest", queryString: "requestId:SF_HR_CASE", pageSize: 5 }).documentListCount)
        ec.search.indexDocuments([{ _index: "mantle", _type: "MantleRequest", _id: "SF_HR_CASE", requestId: "SF_HR_CASE",
            requestTypeEnumId: "RqtHrCase", requestName: "SFHRCASEZED", parties: [{ partyId: "ORG_ZIZI_RETAIL" }] }])
        const indexed = raw()
        const universal = call("mantle.search.UniversalSearchServices.search#Universal", { q: "requestId:SF_HR_CASE", limit: 1,
            facets: ["entityType"] })
        const facet = (universal.facetCounts?.entityType || []).find((row) => row.value === "MantleRequest" || row.key === "MantleRequest")
        // the trusted filter itself, as each search passes it
        const filtered = ec.search.search({ indexName: "mantle", documentType: "MantleRequest", queryString: "requestId:SF_HR_CASE",
            filter: { bool: { all: ec.resource.script("component://mr-mantle/service/mantle/search/SearchScope.js").hideClauses("MantleRequest") } },
            limit: 1 })
        return { indexed, total: num(universal.total), facetCount: num(facet?.count), filtered: num(filtered.total) }
    },
    then({ indexed, total, facetCount, filtered }) {
        indexed == 1
        total == 0
        // the type facet counts the whole authorized match: no hidden HR case in it
        facetCount == 0
        filtered == 0
    },
})
