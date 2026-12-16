// The row a posting takes from a match table (plans/archive/Data-Model-Review.md K2, R5; LedgerConfigRank.js): the organization's own
// before its parents', nearest first, then the most specific row within the organization, and two rows of one rank that answer
// differently refused; the order of the tables stays (a parent's mapping of the product before the organization's of its
// category). Spec-local organizations: a child with two parents. Run: ./moq test mr-mantle --spec LedgerConfigRank
const CHILD = "SPEC_LCR_CHILD",
    PARENT = "SPEC_LCR_PARENT",
    OTHER = "SPEC_LCR_OTHER",
    LONE = "SPEC_LCR_LONE"
const PRODUCT = "SPEC_LCR_PRODUCT",
    CATEGORY = "SPEC_LCR_CATEGORY"
const make = (entity, values) => ec.entity.makeValue(entity).setAll(values).createOrUpdate()
const remove = (entity, values) => ec.entity.find(entity).condition(values).deleteAll()
const rank = () => ec.resource.script("component://mr-mantle/service/mantle/ledger/LedgerConfigRank.js")
const paymentAccount = (organizationPartyId, isApplied) =>
    ec.service
        .sync()
        .name("mantle.ledger.PaymentAutoPostServices.get#PaymentTypeGlAccount")
        .parameters({organizationPartyId, paymentTypeEnumId: "PtInvoicePayment", isPayable: "Y", isApplied})
        .call().glAccountId
const payment = (paymentTypeGlAccountId, organizationPartyId, isApplied, glAccountId) =>
    make("mantle.ledger.config.PaymentTypeGlAccount", {
        paymentTypeGlAccountId,
        organizationPartyId,
        paymentTypeEnumId: "PtInvoicePayment",
        isPayable: "Y",
        isApplied,
        glAccountId
    })
const refusal = test => {
    try {
        test()
        return null
    } catch (error) {
        return String(error.message)
    }
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of [CHILD, PARENT, OTHER, LONE]) {
            make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            make("mantle.party.Organization", {partyId, organizationName: partyId})
            make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
        }
        for (const toPartyId of [PARENT, OTHER])
            if (!ec.entity.find("mantle.party.PartyRelationship").condition({fromPartyId: CHILD, toPartyId}).count())
                ec.service
                    .sync()
                    .name("create#mantle.party.PartyRelationship")
                    .parameters({
                        fromPartyId: CHILD,
                        toPartyId,
                        fromRoleTypeId: "OrgInternal",
                        toRoleTypeId: "OrgInternal",
                        relationshipTypeEnumId: "PrtOrgRollup",
                        fromDate: Number(ec.user.nowTimestamp) - 86400000
                    })
                    .call()
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("the organization's own row comes before a parent's, though the parent's is more specific", {
    when() {
        payment("SPEC_LCR_P_APPLIED", PARENT, "Y", "212000000")
        payment("SPEC_LCR_C_EITHER", CHILD, "E", "215000000")
        return {child: paymentAccount(CHILD, "Y"), parent: paymentAccount(PARENT, "Y")}
    },
    then({child, parent}) {
        child == "215000000"
        parent == "212000000"
    }
})

feature("within one organization the exact row comes before one of either, whichever was saved first", {
    when() {
        // the child has E (above); its exact row added after it, and a lone organization's rows in the other order
        payment("SPEC_LCR_C_APPLIED", CHILD, "Y", "214000000")
        payment("SPEC_LCR_L_APPLIED", LONE, "Y", "214000000")
        payment("SPEC_LCR_L_EITHER", LONE, "E", "215000000")
        return {
            childApplied: paymentAccount(CHILD, "Y"),
            childUnapplied: paymentAccount(CHILD, "N"),
            loneApplied: paymentAccount(LONE, "Y"),
            loneUnapplied: paymentAccount(LONE, "N")
        }
    },
    then({childApplied, childUnapplied, loneApplied, loneUnapplied}) {
        childApplied == "214000000"
        childUnapplied == "215000000"
        loneApplied == "214000000"
        loneUnapplied == "215000000"
    }
})

feature("two parents at one distance with rows that answer differently are refused, naming both rows", {
    when() {
        const find = () =>
            rank().best("mantle.ledger.config.InvoiceTypeTransType", CHILD, {
                match: {invoiceTypeEnumId: "InvoiceSales", isPayable: "N"},
                outputs: ["acctgTransTypeEnumId", "glAccountId"]
            })
        const row = (invoiceTypeTransTypeId, organizationPartyId, glAccountId) =>
            make("mantle.ledger.config.InvoiceTypeTransType", {
                invoiceTypeTransTypeId,
                organizationPartyId,
                invoiceTypeEnumId: "InvoiceSales",
                isPayable: "N",
                acctgTransTypeEnumId: "AttSalesInvoice",
                glAccountId
            })
        row("SPEC_LCR_ITT_PARENT", PARENT, "121000000")
        row("SPEC_LCR_ITT_OTHER", OTHER, "121000000")
        const same = find()?.glAccountId
        row("SPEC_LCR_ITT_OTHER", OTHER, "122000000")
        const conflict = refusal(find)
        // the child's own row decides before either parent's
        row("SPEC_LCR_ITT_CHILD", CHILD, "123000000")
        const own = find()?.glAccountId
        for (const id of ["SPEC_LCR_ITT_PARENT", "SPEC_LCR_ITT_OTHER", "SPEC_LCR_ITT_CHILD"])
            remove("mantle.ledger.config.InvoiceTypeTransType", {invoiceTypeTransTypeId: id})
        return {same, conflict, own}
    },
    then({same, conflict, own}) {
        same == "121000000"
        conflict.includes("LEDGER_CONFIG_CONFLICT")
        conflict.includes("SPEC_LCR_ITT_PARENT") && conflict.includes("SPEC_LCR_ITT_OTHER")
        own == "123000000"
    }
})

feature("a parent's mapping of the product comes before the organization's of its category", {
    when() {
        make("mantle.product.Product", {productId: PRODUCT, productTypeEnumId: "PtAsset", productName: "Spec ranked product"})
        make("mantle.product.category.ProductCategory", {productCategoryId: CATEGORY, categoryName: "Spec ranked category"})
        make("mantle.product.category.ProductCategoryMember", {
            productCategoryId: CATEGORY,
            productId: PRODUCT,
            fromDate: Number(ec.user.nowTimestamp) - 86400000
        })
        // the child's sales account (GatSales) gives the account type the mappings are matched by
        make("mantle.ledger.config.ItemTypeGlAccount", {
            itemTypeGlAccountId: "SPEC_LCR_ITEM",
            itemTypeEnumId: "ItemProduct",
            organizationPartyId: CHILD,
            direction: "E",
            glAccountId: "411000000"
        })
        make("mantle.ledger.config.ProductCategoryGlAccount", {
            productCategoryId: CATEGORY,
            organizationPartyId: CHILD,
            glAccountTypeEnumId: "GatSales",
            glAccountId: "412000000"
        })
        const account = () =>
            ec.service
                .sync()
                .name("mantle.ledger.InvoiceAutoPostServices.get#InvoiceItemGlAccount")
                .parameters({organizationPartyId: CHILD, itemTypeEnumId: "ItemProduct", productId: PRODUCT, direction: "O"})
                .call().glAccountId
        const category = account()
        make("mantle.ledger.config.ProductGlAccount", {
            productId: PRODUCT,
            organizationPartyId: PARENT,
            glAccountTypeEnumId: "GatSales",
            glAccountId: "413000000"
        })
        return {category, product: account()}
    },
    then({category, product}) {
        category == "412000000"
        product == "413000000"
    }
})
