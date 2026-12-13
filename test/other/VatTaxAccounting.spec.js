// VAT tax calculation and accounting (ITA / EU VAT): bucket-level VAT rounding (ItemVatTaxTotal),
// purchase VAT deductibility and non-deductible capitalization, zero-VAT purchase safety,
// taxAuthorityId routing on purchase VAT, customs import VAT clearing (InvoiceCustoms + ItemCustomsVatAdvance -> 212600000),
// and periodic VAT settlement closing Output/Input VAT onto 224900000 (GatVatTaxSettlement).
const helper = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const one = (entity, conditions) => helper().lib.one(entity, conditions)
const rows = (entity, conditions) => helper().lib.rows(entity, conditions)
const sum = (list, field) => list.reduce((acc, r) => acc.add(toDecimal(r[field] ?? 0)), toDecimal(0))

let f,
    vatAuthorityId = "VAT_SPEC_AUTH",
    vatRateId = "VAT_SPEC_22",
    customAuthId = "VAT_SPEC_CUSTOM_AUTH",
    customAuthGlId = "VAT_SPEC_144900000",
    customerPartyId,
    supplierPartyId = "VAT_SPEC_SUPPLIER",
    brokerPartyId = "VAT_SPEC_BROKER",
    nonDedProductId = "VAT_SPEC_NONDED_PROD"

function createOrgParty(id, name, roleTypeId, countryGeoId) {
    helper().call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyOrganization"})
    helper().call("create#mantle.party.Organization", {partyId: id, organizationName: name})
    helper().call("create#mantle.party.PartyRole", {partyId: id, roleTypeId})
    if (countryGeoId) {
        helper().call("mantle.party.ContactServices.store#PartyContactInfo", {
            partyId: id,
            postalContactMechPurposeId: "PostalShippingDest",
            address1: "Via Roma 1",
            city: "Milano",
            postalCode: "20121",
            countryGeoId
        })
    }
}

function glBalance(glAccountId) {
    const entries = rows("mantle.ledger.transaction.AcctgTransEntry", {glAccountId}).filter(e => {
        const tx = one("mantle.ledger.transaction.AcctgTrans", {acctgTransId: e.acctgTransId})
        return tx && tx.organizationPartyId === f.org && tx.isPosted === "Y"
    })
    return entries.reduce((acc, e) => {
        const amt = toDecimal(e.amount ?? 0)
        return e.debitCreditFlag === "D" ? acc.add(amt) : acc.subtract(amt)
    }, toDecimal(0))
}

function txSummary(invoiceId) {
    const txList = rows("mantle.ledger.transaction.AcctgTrans", {invoiceId, organizationPartyId: f.org})
    const allPosted = txList.length > 0 && txList.every(tx => tx.isPosted === "Y")
    let balanced = txList.length > 0
    for (const tx of txList) {
        const entries = rows("mantle.ledger.transaction.AcctgTransEntry", {acctgTransId: tx.acctgTransId})
        const debits = sum(entries.filter(e => e.debitCreditFlag === "D"), "amount")
        const credits = sum(entries.filter(e => e.debitCreditFlag === "C"), "amount")
        if (debits.compare(credits) !== 0) balanced = false
    }
    const entries = txList.length ? rows("mantle.ledger.transaction.AcctgTransEntry", {acctgTransId: txList[0].acctgTransId}) : []
    return {allPosted, balanced, entries}
}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = helper().fixtures("VAT_SPEC")
        helper().call("update#mantle.ledger.config.PartyAcctgPreference", {
            organizationPartyId: f.org,
            baseCurrencyUomId: "EUR",
            taxGatewayConfigId: "LOCAL"
        })
        customerPartyId = f.customer
        helper().call("mantle.party.ContactServices.store#PartyContactInfo", {
            partyId: customerPartyId,
            postalContactMechPurposeId: "PostalShippingDest",
            address1: "Via Roma 1",
            city: "Milano",
            postalCode: "20121",
            countryGeoId: "ITA"
        })
        createOrgParty(supplierPartyId, "VAT Spec Supplier", "Supplier", "ITA")
        createOrgParty(brokerPartyId, "VAT Spec Customs Broker", "Supplier", "ITA")

        // Create VAT TaxAuthority (TartVatTax) with nexus for f.org in ITA
        helper().call("create#mantle.other.tax.TaxAuthority", {
            taxAuthorityId: vatAuthorityId,
            taxAuthGeoId: "ITA",
            taxAuthorityTypeEnumId: "TatFederal",
            taxAuthorityRateTypeEnumId: "TartVatTax",
            description: "Spec Italian VAT Authority"
        })
        helper().call("create#mantle.other.tax.TaxAuthorityParty", {
            taxAuthorityId: vatAuthorityId,
            partyId: f.org,
            fromDate: 0,
            isNexus: "Y"
        })
        helper().call("create#mantle.other.tax.TaxAuthorityRate", {
            taxAuthorityRateId: vatRateId,
            taxAuthorityId: vatAuthorityId,
            rateTypeEnumId: "TarVatTax",
            fromDate: 0,
            taxPercentage: "22.0",
            taxShipping: "Y",
            description: "Spec VAT 22%"
        })

        // Custom authority + GL account for testing purchase taxAuthorityId routing
        helper().call("create#mantle.ledger.account.GlAccount", {
            glAccountId: customAuthGlId,
            accountCode: "144900000",
            accountName: "VAT Receivable Custom Authority",
            glAccountClassEnumId: "CURRENT_ASSET",
            glAccountTypeEnumId: "GatVatTaxReceivable",
            glResourceTypeEnumId: "GlrtMoney",
            isDebit: "Y"
        })
        helper().call("create#mantle.ledger.account.GlAccountOrganization", {
            glAccountId: customAuthGlId,
            organizationPartyId: f.org,
            fromDate: 0
        })
        helper().call("create#mantle.other.tax.TaxAuthority", {
            taxAuthorityId: customAuthId,
            taxAuthGeoId: "ITA",
            taxAuthorityTypeEnumId: "TatFederal",
            taxAuthorityRateTypeEnumId: "TartVatTax",
            description: "Spec Custom VAT Authority"
        })
        helper().call("create#mantle.ledger.config.TaxAuthorityGlAccount", {
            taxAuthorityId: customAuthId,
            organizationPartyId: f.org,
            glAccountId: customAuthGlId
        })

        // Product with 50% non-deductible VAT (e.g. company car / phone)
        helper().call("create#mantle.product.Product", {
            productId: nonDedProductId,
            productName: "Partially non-deductible service",
            productTypeEnumId: "PtService",
            notDeductibleTaxCode: "50%"
        })
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("sales VAT rounds at bucket level (ItemVatTaxTotal) and posts to Output VAT 224000000", {
    when() {
        login(f.users.ar)
        const inv = helper().call("mantle.account.InvoiceServices.create#Receivable", {
            organizationPartyId: f.org,
            customerPartyId,
            currencyUomId: "EUR"
        })
        // Two lines of 10.02 each: per-line 22% = 2.2044 -> 2.20 * 2 = 4.40,
        // whereas bucket-level 20.04 * 22% = 4.4088 -> 4.41 (Art. 21 DPR 633/72)
        for (const desc of ["Line A", "Line B"]) {
            helper().call("mantle.account.InvoiceServices.store#InvoiceDraftItem", {
                invoiceId: inv.invoiceId,
                itemTypeEnumId: "ItemProduct",
                quantity: "1",
                amount: "10.02",
                description: desc
            })
        }
        const invoice = one("mantle.account.invoice.Invoice", {invoiceId: inv.invoiceId})
        helper().call("mantle.account.InvoiceServices.change#InvoiceState", {
            invoiceId: invoice.invoiceId,
            action: "finalize",
            lastUpdatedStamp: invoice.lastUpdatedStamp
        })
        const vatItems = rows("mantle.account.invoice.InvoiceItem", {
            invoiceId: invoice.invoiceId,
            itemTypeEnumId: "ItemVatTaxTotal"
        })
        const tx = txSummary(invoice.invoiceId)
        const vatEntry = tx.entries.find(e => e.glAccountId === "224000000" && e.debitCreditFlag === "C")
        return {vatItems, tx, vatEntry}
    },
    then({vatItems, tx, vatEntry}) {
        vatItems.length == 1
        toDecimal(vatItems[0].amount).compare(toDecimal("4.41")) == 0
        toDecimal(vatItems[0].taxableAmount).compare(toDecimal("20.04")) == 0
        tx.allPosted
        tx.balanced
        vatEntry != null
        toDecimal(vatEntry.amount).compare(toDecimal("4.41")) == 0
    }
})

feature("purchase invoice with 50% non-deductible VAT capitalizes half to expense and posts half to 144000000", {
    when() {
        login("john.doe")
        const inv = helper().call("mantle.account.InvoiceServices.create#Invoice", {
            fromPartyId: supplierPartyId,
            toPartyId: f.org,
            invoiceTypeEnumId: "InvoiceSales",
            currencyUomId: "EUR",
            statusId: "InvoiceReceived"
        })
        helper().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: inv.invoiceId,
            itemTypeEnumId: "ItemExpense",
            productId: nonDedProductId,
            quantity: 1,
            amount: "100.00",
            taxPercentage: "22.0",
            nonDeductiblePercentage: "50.0",
            description: "Car rental 50% non-deductible"
        })
        helper().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: inv.invoiceId,
            itemTypeEnumId: "ItemVatTaxTotal",
            quantity: 1,
            amount: "22.00",
            taxableAmount: "100.00",
            taxPercentage: "22.0",
            taxAuthorityId: vatAuthorityId,
            description: "VAT 22%"
        })
        helper().call("update#mantle.account.invoice.Invoice", {
            invoiceId: inv.invoiceId,
            statusId: "InvoiceApproved"
        })
        const tx = txSummary(inv.invoiceId)
        return {
            tx,
            vatRec: tx.entries.find(e => e.glAccountId === "144000000" && e.debitCreditFlag === "D"),
            apCredit: tx.entries.find(e => e.glAccountId === "212000000" && e.debitCreditFlag === "C"),
            expDebit: tx.entries.find(e => e.debitCreditFlag === "D" && e.glAccountId !== "144000000")
        }
    },
    then({tx, vatRec, apCredit, expDebit}) {
        tx.allPosted
        tx.balanced
        toDecimal(vatRec.amount).compare(toDecimal("11.00")) == 0
        toDecimal(expDebit.amount).compare(toDecimal("111.00")) == 0
        toDecimal(apCredit.amount).compare(toDecimal("122.00")) == 0
    }
})

feature("purchase invoice with zero VAT items does not capitalize non-deductible VAT and stays balanced", {
    when() {
        login("john.doe")
        const inv = helper().call("mantle.account.InvoiceServices.create#Invoice", {
            fromPartyId: supplierPartyId,
            toPartyId: f.org,
            invoiceTypeEnumId: "InvoiceSales",
            currencyUomId: "EUR",
            statusId: "InvoiceReceived"
        })
        helper().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: inv.invoiceId,
            itemTypeEnumId: "ItemExpense",
            productId: nonDedProductId,
            quantity: 1,
            amount: "100.00",
            taxPercentage: "22.0",
            nonDeductiblePercentage: "50.0",
            description: "Exempt/no-VAT purchase of product with non-deductible flag"
        })
        helper().call("update#mantle.account.invoice.Invoice", {
            invoiceId: inv.invoiceId,
            statusId: "InvoiceApproved"
        })
        const tx = txSummary(inv.invoiceId)
        return {
            tx,
            expDebit: tx.entries.find(e => e.debitCreditFlag === "D"),
            apCredit: tx.entries.find(e => e.glAccountId === "212000000" && e.debitCreditFlag === "C")
        }
    },
    then({tx, expDebit, apCredit}) {
        tx.allPosted
        tx.balanced
        toDecimal(expDebit.amount).compare(toDecimal("100.00")) == 0
        toDecimal(apCredit.amount).compare(toDecimal("100.00")) == 0
    }
})

feature("purchase VAT routes to TaxAuthorityGlAccount when taxAuthorityId is specified", {
    when() {
        login("john.doe")
        const inv = helper().call("mantle.account.InvoiceServices.create#Invoice", {
            fromPartyId: supplierPartyId,
            toPartyId: f.org,
            invoiceTypeEnumId: "InvoiceSales",
            currencyUomId: "EUR",
            statusId: "InvoiceReceived"
        })
        helper().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: inv.invoiceId,
            itemTypeEnumId: "ItemExpense",
            quantity: 1,
            amount: "50.00",
            description: "Expense under custom VAT authority"
        })
        helper().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: inv.invoiceId,
            itemTypeEnumId: "ItemVatTaxTotal",
            quantity: 1,
            amount: "11.00",
            taxableAmount: "50.00",
            taxPercentage: "22.0",
            taxAuthorityId: customAuthId,
            description: "Custom Authority VAT"
        })
        helper().call("update#mantle.account.invoice.Invoice", {
            invoiceId: inv.invoiceId,
            statusId: "InvoiceApproved"
        })
        const tx = txSummary(inv.invoiceId)
        return {
            tx,
            customVatEntry: tx.entries.find(e => e.glAccountId === customAuthGlId && e.debitCreditFlag === "D")
        }
    },
    then({tx, customVatEntry}) {
        tx.allPosted
        tx.balanced
        customVatEntry != null
        toDecimal(customVatEntry.amount).compare(toDecimal("11.00")) == 0
    }
})

feature("customs declaration posts to 212600000 and is cleared by broker ItemCustomsVatAdvance invoice", {
    when() {
        login("john.doe")
        const before2126 = glBalance("212600000")
        const decl = helper().call("mantle.account.CustomsAccountingServices.record#CustomsDeclaration", {
            mrn: "26IT000000000001A1",
            organizationPartyId: f.org,
            declarationDate: ec.l10n.format(ec.user.nowTimestamp, "yyyy-MM-dd"),
            customsBrokerPartyId: brokerPartyId,
            customsTaxableValue: "1000.00",
            importVatAmount: "220.00"
        })
        const declTx = txSummary(decl.vatRegisterInvoiceId)
        const afterDeclDelta = glBalance("212600000").subtract(before2126)

        const brokerInv = helper().call("mantle.account.InvoiceServices.create#Invoice", {
            fromPartyId: brokerPartyId,
            toPartyId: f.org,
            invoiceTypeEnumId: "InvoiceSales",
            currencyUomId: "EUR",
            statusId: "InvoiceReceived"
        })
        helper().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: brokerInv.invoiceId,
            itemTypeEnumId: "ItemCustomsVatAdvance",
            quantity: 1,
            amount: "220.00",
            description: "Customs VAT advance Art. 15 MRN 26IT000000000001A1"
        })
        helper().call("update#mantle.account.invoice.Invoice", {
            invoiceId: brokerInv.invoiceId,
            statusId: "InvoiceApproved"
        })
        const brokerTx = txSummary(brokerInv.invoiceId)
        const afterBrokerDelta = glBalance("212600000").subtract(before2126)
        return {decl, declTx, afterDeclDelta, brokerTx, afterBrokerDelta}
    },
    then({decl, declTx, afterDeclDelta, brokerTx, afterBrokerDelta}) {
        decl.vatRegisterInvoiceId != null
        declTx.allPosted
        declTx.balanced
        afterDeclDelta.compare(toDecimal("-220.00")) == 0
        brokerTx.allPosted
        brokerTx.balanced
        afterBrokerDelta.compare(toDecimal("0.00")) == 0
    }
})

feature("periodic VAT settlement closes 224000000 and 144000000 onto 224900000 (not 212300000)", {
    when() {
        login("john.doe")
        const before2123 = glBalance("212300000")
        const nowMs = Number(ec.user.nowTimestamp)
        const settle = helper().call("mantle.ledger.FiscalRegisterServices.post#VatSettlement", {
            organizationPartyId: f.org,
            fromDate: new Date(nowMs - 86400000),
            thruDate: new Date(nowMs + 86400000)
        })
        const tx = one("mantle.ledger.transaction.AcctgTrans", {acctgTransId: settle.acctgTransId})
        const entries = rows("mantle.ledger.transaction.AcctgTransEntry", {acctgTransId: settle.acctgTransId})
        return {
            settle,
            tx,
            entry2123: entries.find(e => e.glAccountId === "212300000"),
            entry2249: entries.find(e => e.glAccountId === "224900000"),
            after2123: glBalance("212300000"),
            before2123
        }
    },
    then({settle, tx, entry2123, entry2249, after2123, before2123}) {
        settle.acctgTransId != null
        tx.isPosted == "Y"
        entry2123 == null
        entry2249 != null
        after2123.compare(before2123) == 0
    }
})

feature("reverse charge purchase (TD17 InvoiceTerm) posts integrated VAT to 144000000 D and 224000000 C while AP stays net", {
    when() {
        login("john.doe")
        const inv = helper().call("mantle.account.InvoiceServices.create#Invoice", {
            fromPartyId: supplierPartyId,
            toPartyId: f.org,
            invoiceTypeEnumId: "InvoiceSales",
            currencyUomId: "EUR",
            statusId: "InvoiceReceived"
        })
        helper().call("create#mantle.account.invoice.InvoiceTerm", {
            invoiceId: inv.invoiceId,
            termTypeEnumId: "TtIntegrationForPurchaseServicesAbroad",
            termNumber: "22.0"
        })
        helper().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: inv.invoiceId,
            itemTypeEnumId: "ItemExpense",
            quantity: 1,
            amount: "100.00",
            description: "Foreign SaaS service under TD17 reverse charge"
        })
        helper().call("update#mantle.account.invoice.Invoice", {
            invoiceId: inv.invoiceId,
            statusId: "InvoiceApproved"
        })
        const tx = txSummary(inv.invoiceId)
        return {
            tx,
            vatIn: tx.entries.find(e => e.glAccountId === "144000000" && e.debitCreditFlag === "D"),
            vatOut: tx.entries.find(e => e.glAccountId === "224000000" && e.debitCreditFlag === "C"),
            apCredit: tx.entries.find(e => e.glAccountId === "212000000" && e.debitCreditFlag === "C")
        }
    },
    then({tx, vatIn, vatOut, apCredit}) {
        tx.allPosted
        tx.balanced
        toDecimal(vatIn.amount).compare(toDecimal("22.00")) == 0
        toDecimal(vatOut.amount).compare(toDecimal("22.00")) == 0
        toDecimal(apCredit.amount).compare(toDecimal("100.00")) == 0
    }
})

feature("reverse charge purchase with 50% non-deductible VAT splits 144000000 D / expense D while 224000000 C stays full", {
    when() {
        login("john.doe")
        const inv = helper().call("mantle.account.InvoiceServices.create#Invoice", {
            fromPartyId: supplierPartyId,
            toPartyId: f.org,
            invoiceTypeEnumId: "InvoiceSales",
            currencyUomId: "EUR",
            statusId: "InvoiceReceived"
        })
        helper().call("create#mantle.account.invoice.InvoiceTerm", {
            invoiceId: inv.invoiceId,
            termTypeEnumId: "TtRevChgInternal",
            termNumber: "22.0"
        })
        helper().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: inv.invoiceId,
            itemTypeEnumId: "ItemExpense",
            productId: nonDedProductId,
            nonDeductiblePercentage: "50.0",
            quantity: 1,
            amount: "100.00",
            description: "Reverse charge with 50% non-deductible VAT"
        })
        helper().call("update#mantle.account.invoice.Invoice", {
            invoiceId: inv.invoiceId,
            statusId: "InvoiceApproved"
        })
        const tx = txSummary(inv.invoiceId)
        return {
            tx,
            expDebit: tx.entries.find(e => e.debitCreditFlag === "D" && e.glAccountId !== "144000000"),
            vatIn: tx.entries.find(e => e.glAccountId === "144000000" && e.debitCreditFlag === "D"),
            vatOut: tx.entries.find(e => e.glAccountId === "224000000" && e.debitCreditFlag === "C"),
            apCredit: tx.entries.find(e => e.glAccountId === "212000000" && e.debitCreditFlag === "C")
        }
    },
    then({tx, expDebit, vatIn, vatOut, apCredit}) {
        tx.allPosted
        tx.balanced
        toDecimal(expDebit.amount).compare(toDecimal("111.00")) == 0
        toDecimal(vatIn.amount).compare(toDecimal("11.00")) == 0
        toDecimal(vatOut.amount).compare(toDecimal("22.00")) == 0
        toDecimal(apCredit.amount).compare(toDecimal("100.00")) == 0
    }
})

feature("split payment sales invoice (TtVatSplitPayment) posts AR for net taxable only and nets 224000000 to zero", {
    when() {
        login(f.users.ar)
        const inv = helper().call("mantle.account.InvoiceServices.create#Receivable", {
            organizationPartyId: f.org,
            customerPartyId,
            currencyUomId: "EUR"
        })
        helper().call("create#mantle.account.invoice.InvoiceTerm", {
            invoiceId: inv.invoiceId,
            termTypeEnumId: "TtVatSplitPayment"
        })
        helper().call("mantle.account.InvoiceServices.store#InvoiceDraftItem", {
            invoiceId: inv.invoiceId,
            itemTypeEnumId: "ItemProduct",
            quantity: "1",
            amount: "100.00",
            description: "PA supply under split payment"
        })
        const invoice = one("mantle.account.invoice.Invoice", {invoiceId: inv.invoiceId})
        helper().call("mantle.account.InvoiceServices.change#InvoiceState", {
            invoiceId: invoice.invoiceId,
            action: "finalize",
            lastUpdatedStamp: invoice.lastUpdatedStamp
        })
        const tx = txSummary(invoice.invoiceId)
        const arDebit = tx.entries.find(e => e.glAccountId === "121000000" && e.debitCreditFlag === "D")
        const vatNet = tx.entries
            .filter(e => e.glAccountId === "224000000")
            .reduce((acc, e) => (e.debitCreditFlag === "C" ? acc.add(toDecimal(e.amount)) : acc.subtract(toDecimal(e.amount))), toDecimal(0))
        return {tx, arDebit, vatNet}
    },
    then({tx, arDebit, vatNet}) {
        tx.allPosted
        tx.balanced
        toDecimal(arDebit.amount).compare(toDecimal("100.00")) == 0
        vatNet.compare(toDecimal("0.00")) == 0
    }
})

feature("split payment purchase invoice (TtVatSplitPayment) posts AP for net and VAT payable to 224000000", {
    when() {
        login("john.doe")
        const inv = helper().call("mantle.account.InvoiceServices.create#Invoice", {
            fromPartyId: supplierPartyId,
            toPartyId: f.org,
            invoiceTypeEnumId: "InvoiceSales",
            currencyUomId: "EUR",
            statusId: "InvoiceReceived"
        })
        helper().call("create#mantle.account.invoice.InvoiceTerm", {
            invoiceId: inv.invoiceId,
            termTypeEnumId: "TtVatSplitPayment"
        })
        helper().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: inv.invoiceId,
            itemTypeEnumId: "ItemExpense",
            quantity: 1,
            amount: "100.00",
            description: "Purchase subject to split payment"
        })
        helper().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: inv.invoiceId,
            itemTypeEnumId: "ItemVatTaxTotal",
            quantity: 1,
            amount: "22.00",
            taxableAmount: "100.00",
            taxPercentage: "22.0",
            taxAuthorityId: vatAuthorityId,
            description: "Split payment VAT 22%"
        })
        helper().call("update#mantle.account.invoice.Invoice", {
            invoiceId: inv.invoiceId,
            statusId: "InvoiceApproved"
        })
        const tx = txSummary(inv.invoiceId)
        return {
            tx,
            vatIn: tx.entries.find(e => e.glAccountId === "144000000" && e.debitCreditFlag === "D"),
            vatOut: tx.entries.find(e => e.glAccountId === "224000000" && e.debitCreditFlag === "C"),
            apCredit: tx.entries.find(e => e.glAccountId === "212000000" && e.debitCreditFlag === "C")
        }
    },
    then({tx, vatIn, vatOut, apCredit}) {
        tx.allPosted
        tx.balanced
        toDecimal(vatIn.amount).compare(toDecimal("22.00")) == 0
        toDecimal(vatOut.amount).compare(toDecimal("22.00")) == 0
        toDecimal(apCredit.amount).compare(toDecimal("100.00")) == 0
    }
})


feature("VAT register excludes cancelled invoices, uses referenceNumber, excludes sales split payment from VAT due, and includes reverse charge", {
    when() {
        login("john.doe")
        // Create a cancelled sales invoice that must NOT appear in VAT register
        const cancelledInv = helper().call("mantle.account.InvoiceServices.create#Invoice", {
            fromPartyId: f.org,
            toPartyId: customerPartyId,
            invoiceTypeEnumId: "InvoiceSales",
            currencyUomId: "EUR",
            referenceNumber: "CANC-999",
            statusId: "InvoiceCancelled"
        })
        helper().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: cancelledInv.invoiceId,
            itemTypeEnumId: "ItemVatTaxTotal",
            quantity: 1,
            amount: "99.00",
            taxableAmount: "450.00",
            taxPercentage: "22.0"
        })

        // Create an approved purchase invoice with referenceNumber to verify documentNum
        const refInv = helper().call("mantle.account.InvoiceServices.create#Invoice", {
            fromPartyId: supplierPartyId,
            toPartyId: f.org,
            invoiceTypeEnumId: "InvoiceSales",
            currencyUomId: "EUR",
            referenceNumber: "FT-SUP-2026-42",
            statusId: "InvoiceReceived"
        })
        helper().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: refInv.invoiceId,
            itemTypeEnumId: "ItemExpense",
            quantity: 1,
            amount: "10.00"
        })
        helper().call("update#mantle.account.invoice.Invoice", {
            invoiceId: refInv.invoiceId,
            statusId: "InvoiceApproved"
        })

        const nowMs = Number(ec.user.nowTimestamp)
        const regPurchases = helper().call("mantle.ledger.FiscalRegisterServices.get#VatRegisterData", {
            organizationPartyId: f.org,
            registerType: "purchases",
            fromDate: new Date(nowMs - 86400000),
            thruDate: new Date(nowMs + 86400000)
        })
        const regSales = helper().call("mantle.ledger.FiscalRegisterServices.get#VatRegisterData", {
            organizationPartyId: f.org,
            registerType: "sales",
            fromDate: new Date(nowMs - 86400000),
            thruDate: new Date(nowMs + 86400000)
        })
        const purDocs = (regPurchases.pages || []).flatMap(p => p.documents || [])
        const salDocs = (regSales.pages || []).flatMap(p => p.documents || [])
        return {cancelledInv, refInv, purDocs, salDocs}
    },
    then({cancelledInv, refInv, purDocs, salDocs}) {
        !salDocs.some(r => r.invoiceId === cancelledInv.invoiceId)
        purDocs.find(r => r.invoiceId === refInv.invoiceId)?.documentNum == "FT-SUP-2026-42"
        salDocs.some(r => r.isSplitPayment === true)
        purDocs.some(r => r.isReverseCharge === true)
    }
})

feature("CU/770 and F24 exports populate recipient fiscalCode, paymentReason, and f24TaxCode (e.g. RT04 -> 1038)", {
    when() {
        login("john.doe")
        helper().call("create#mantle.party.PartyIdentification", {
            partyId: supplierPartyId,
            partyIdTypeEnumId: "PtidSsn",
            idValue: "RSSMRA80A01H501U"
        })
        const inv = helper().call("mantle.account.InvoiceServices.create#Invoice", {
            fromPartyId: supplierPartyId,
            toPartyId: f.org,
            invoiceTypeEnumId: "InvoiceCommission",
            currencyUomId: "EUR",
            referenceNumber: "PROV-2026-01",
            statusId: "InvoiceReceived"
        })
        helper().call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: inv.invoiceId,
            itemTypeEnumId: "ItemExpense",
            quantity: 1,
            amount: "1000.00",
            withholdingTaxTypeEnumId: "RT04",
            withholdingTaxRate: "23.0",
            withholdingPaymentReason: "Q",
            description: "Agent commission"
        })
        helper().call("update#mantle.account.invoice.Invoice", {
            invoiceId: inv.invoiceId,
            statusId: "InvoiceApproved"
        })

        const yr = ec.l10n.format(ec.user.nowTimestamp, "yyyy")
        const cu = helper().call("mantle.ledger.FiscalRegisterServices.generate#Cu770Export", {
            organizationPartyId: f.org,
            fiscalYear: yr
        })
        const f24 = helper().call("mantle.ledger.FiscalRegisterServices.generate#F24Export", {
            organizationPartyId: f.org,
            fiscalYear: yr
        })
        return {cu, f24}
    },
    then({cu, f24}) {
        cu.xmlText.includes("<CodiceFiscale>RSSMRA80A01H501U</CodiceFiscale>")
        cu.xmlText.includes("<Causale>Q</Causale>")
        cu.xmlText.includes("<CodiceTributo>1038</CodiceTributo>")
        cu.xmlText.includes("<RitenutaAcconto>230.00</RitenutaAcconto>")
        f24.csvText.includes("ERARIO,1038,0101,")
        f24.csvText.includes(",230.00,0.00")
    }
})

feature("general journal (Libro Giornale) returns posted entries with balanced totalDebit and totalCredit", {
    when() {
        login("john.doe")
        const yr = ec.l10n.format(ec.user.nowTimestamp, "yyyy")
        const gj = helper().call("mantle.ledger.FiscalRegisterServices.get#GeneralJournalData", {
            organizationPartyId: f.org,
            fiscalYear: yr
        })
        return {gj}
    },
    then({gj}) {
        gj.totalTransactions > 0
        gj.totalEntries > 0
        Math.abs(gj.totalDebit - gj.totalCredit) < 0.01
    }
})
