// A product's account mapping (ProductGlAccount, ProductCategoryGlAccount) answers an invoice line only with a row of the
// type of the account its item type posts to: a category's inventory mapping never takes a sales line's revenue, and a
// product's own revenue mapping comes before its category's (plans/archive/Data-Model-Review.md, fault B1). The type is in the
// key of both entities; get#InvoiceItemGlAccount once took the first row of any type. Spec-local organization, product
// and category. Run: ./moq test mr-mantle --spec ProductAccountMapping
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const PRODUCT = "SPEC_PAM_PRODUCT"
const CATEGORY = "SPEC_PAM_CATEGORY"
let f
const make = (entity, values) => ec.entity.makeValue(entity).setAll(values).createOrUpdate()
const accountOf = direction =>
    ec.service
        .sync()
        .name("mantle.ledger.InvoiceAutoPostServices.get#InvoiceItemGlAccount")
        .parameters({organizationPartyId: f.org, itemTypeEnumId: "ItemProduct", productId: PRODUCT, direction})
        .call().glAccountId

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settle().fixtures("SPEC_PAM")
        make("mantle.product.Product", {productId: PRODUCT, productTypeEnumId: "PtAsset", productName: "Spec mapped product"})
        make("mantle.product.category.ProductCategory", {productCategoryId: CATEGORY, categoryName: "Spec mapped category"})
        make("mantle.product.category.ProductCategoryMember", {
            productCategoryId: CATEGORY,
            productId: PRODUCT,
            fromDate: ec.user.nowTimestamp
        })
        // the organization's own item type accounts: a sale to 411000000 (GatSales), a purchase to 149000000
        make("mantle.ledger.config.ItemTypeGlAccount", {
            itemTypeGlAccountId: "SPEC_PAM_ITEM_O",
            itemTypeEnumId: "ItemProduct",
            organizationPartyId: f.org,
            direction: "O",
            glAccountId: "411000000"
        })
        make("mantle.ledger.config.ItemTypeGlAccount", {
            itemTypeGlAccountId: "SPEC_PAM_ITEM_I",
            itemTypeEnumId: "ItemProduct",
            organizationPartyId: f.org,
            direction: "I",
            glAccountId: "149000000"
        })
        // the category's inventory mapping (as the demo's ORG_ZIZI_RETAIL row)
        make("mantle.ledger.config.ProductCategoryGlAccount", {
            productCategoryId: CATEGORY,
            organizationPartyId: f.org,
            glAccountTypeEnumId: "GatInventory",
            glAccountId: "141300000"
        })
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a sales line posts to its item type's account, not to a category's inventory mapping", {
    when() {
        const beforeOwn = accountOf("O")
        // the product's own mapping of the sales type, and the category's, which the product's comes before
        make("mantle.ledger.config.ProductCategoryGlAccount", {
            productCategoryId: CATEGORY,
            organizationPartyId: f.org,
            glAccountTypeEnumId: "GatSales",
            glAccountId: "412000000"
        })
        const category = accountOf("O")
        make("mantle.ledger.config.ProductGlAccount", {
            productId: PRODUCT,
            organizationPartyId: f.org,
            glAccountTypeEnumId: "GatSales",
            glAccountId: "413000000"
        })
        return {beforeOwn, category, own: accountOf("O")}
    },
    then({beforeOwn, category, own}) {
        beforeOwn == "411000000"
        category == "412000000"
        own == "413000000"
    }
})

// A posting reads the dated rows as of its transaction's date: the product's categories, and the parent the organization
// had, for the preference, the item type, the account type and the asset type accounts.
const day = 86400000
const at = days => new Date(Number(ec.user.nowTimestamp) + days * day)
const svc = (name, parameters) => ec.service.sync().name("mantle.ledger." + name).parameters(parameters).call()
feature("an invoice dated before its product joined a category posts as it would have then", {
    when() {
        const productId = "SPEC_PAM_DATED", productCategoryId = "SPEC_PAM_DATED_CAT"
        make("mantle.product.Product", {productId, productTypeEnumId: "PtAsset", productName: "Spec dated product"})
        make("mantle.product.category.ProductCategory", {productCategoryId, categoryName: "Spec dated category"})
        make("mantle.product.category.ProductCategoryMember", {productCategoryId, productId, fromDate: at(-2)})
        make("mantle.ledger.config.ProductCategoryGlAccount", {
            productCategoryId, organizationPartyId: f.org, glAccountTypeEnumId: "GatSales", glAccountId: "412000000"
        })
        const posted = invoiceDate => {
            const {invoiceId} = settle().call("create#mantle.account.invoice.Invoice", {
                invoiceTypeEnumId: "InvoiceSales", fromPartyId: f.org, toPartyId: f.customer, statusId: "InvoiceInProcess",
                currencyUomId: "USD", invoiceDate
            })
            settle().call("mantle.account.InvoiceServices.create#InvoiceItem", {
                invoiceId, itemTypeEnumId: "ItemProduct", productId, quantity: 1, amount: 10
            })
            settle().call("update#mantle.account.invoice.Invoice", {invoiceId, statusId: "InvoiceFinalized"})
            return ec.entity.find("mantle.ledger.transaction.AcctgTransAndEntry")
                .condition({invoiceId, debitCreditFlag: "C", isPosted: "Y"}).list().map(row => row.glAccountId).join()
        }
        return {before: posted(at(-5)), after: posted(at(-1))}
    },
    then({before, after}) {
        before == "411000000"
        after == "412000000"
    }
})
feature("an organization that changed parent takes the accounts of the parent it had on the posting's date", {
    when() {
        const child = "SPEC_PAM_CHILD", parents = ["SPEC_PAM_OLD", "SPEC_PAM_NEW"], codes = ["411000000", "412000000"]
        for (const partyId of [child, ...parents]) {
            make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            make("mantle.party.Organization", {partyId, organizationName: partyId})
            make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
        }
        parents.forEach((organizationPartyId, i) => {
            const account = {organizationPartyId, glAccountId: codes[i]}
            make("mantle.ledger.config.PartyAcctgPreference", {organizationPartyId, baseCurrencyUomId: i ? "EUR" : "USD"})
            make("mantle.ledger.config.ItemTypeGlAccount", {
                ...account, itemTypeGlAccountId: "SPEC_PAM_IT" + i, itemTypeEnumId: "ItemTimeEntry", direction: "O"
            })
            make("mantle.ledger.config.GlAccountTypeDefault", {...account, glAccountTypeEnumId: "GatSales"})
            make("mantle.ledger.config.AssetTypeGlAccount", {
                assetTypeGlAccountId: "SPEC_PAM_AT" + i, organizationPartyId, assetTypeEnumId: "AstTpInventory", assetGlAccountId: codes[i]
            })
            ec.service.sync().name("create#mantle.party.PartyRelationship").parameters({
                fromPartyId: child, toPartyId: organizationPartyId, fromRoleTypeId: "OrgInternal", toRoleTypeId: "OrgInternal",
                relationshipTypeEnumId: "PrtOrgRollup", fromDate: at(i ? -3 : -30), thruDate: i ? null : at(-3)
            }).call()
        })
        const read = asOfDate => {
            const org = {organizationPartyId: child, asOfDate}
            return [
                svc("LedgerServices.find#PartyAcctgPreference", org).partyAcctgPreference?.organizationPartyId,
                svc("LedgerServices.expand#ParentOrganizationList", org).orgPartyIdList.join("+"),
                svc("InvoiceAutoPostServices.get#InvoiceItemGlAccount", {...org, itemTypeEnumId: "ItemTimeEntry", direction: "O"}).glAccountId,
                svc("LedgerServices.get#DefaultGlAccountByType", {...org, glAccountTypeEnumId: "GatSales"}).glAccountId,
                svc("AssetAutoPostServices.get#AssetTypeGlAccount", {...org, assetTypeEnumId: "AstTpInventory"}).assetTypeGlAccount?.assetGlAccountId
            ].join()
        }
        const children = asOfDate => svc("LedgerServices.expand#ChildOrganizationList", {organizationPartyId: parents[0], asOfDate})
            .orgPartyIdList.join()
        return {then: read(at(-10)), now: read(), before: read(at(-60)), children: [children(at(-10)), children()]}
    },
    then(r) {
        r.then == "SPEC_PAM_OLD,SPEC_PAM_CHILD+SPEC_PAM_OLD,411000000,411000000,411000000"
        r.now == "SPEC_PAM_NEW,SPEC_PAM_CHILD+SPEC_PAM_NEW,412000000,412000000,412000000"
        // before its first parent it had no settings: it reads those it has now
        r.before == r.now
        r.children.join(" ") == "SPEC_PAM_OLD,SPEC_PAM_CHILD SPEC_PAM_OLD"
    }
})

feature("a document dated before its organization's first rollup posts with the settings it has now, not silently nothing", {
    when() {
        const parent = "SPEC_PAM_PARENT", child = "SPEC_PAM_LATE"
        for (const partyId of [child, parent]) {
            make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            make("mantle.party.Organization", {partyId, organizationName: partyId})
            make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
        }
        svc("LedgerServices.init#PartyAccountingConfiguration", {
            organizationPartyId: parent, sourcePartyId: "DefaultSettings", baseCurrencyUomId: "USD"
        })
        settle().call("create#mantle.party.PartyRelationship", {
            fromPartyId: child, toPartyId: parent, fromRoleTypeId: "OrgInternal", toRoleTypeId: "OrgInternal",
            relationshipTypeEnumId: "PrtOrgRollup", fromDate: at(-1)
        })
        const {invoiceId} = settle().call("create#mantle.account.invoice.Invoice", {
            invoiceTypeEnumId: "InvoiceSales", fromPartyId: child, toPartyId: f.customer, statusId: "InvoiceInProcess",
            currencyUomId: "USD", invoiceDate: at(-3)
        })
        settle().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId, itemTypeEnumId: "ItemTimeEntry", quantity: 1, amount: 10
        })
        settle().call("update#mantle.account.invoice.Invoice", {invoiceId, statusId: "InvoiceFinalized"})
        const {paymentId} = settle().call("mantle.account.PaymentServices.create#Payment", {
            fromPartyId: f.customer, toPartyId: child, amount: 10, amountUomId: "USD", statusId: "PmntDelivered", effectiveDate: at(-3),
            paymentTypeEnumId: "PtInvoicePayment", paymentInstrumentEnumId: "PiCompanyCheck"
        })
        const posted = key => ec.entity.find("mantle.ledger.transaction.AcctgTransAndEntry")
            .condition({...key, organizationPartyId: child, isPosted: "Y"}).list().length
        return {invoice: posted({invoiceId}), payment: posted({paymentId})}
    },
    then({invoice, payment}) {
        invoice == 2 && payment == 2
    }
})
