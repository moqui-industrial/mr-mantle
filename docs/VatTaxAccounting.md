# VAT Tax Calculation and Accounting

`mr-mantle` supports both line-level sales tax (`TarSalesTax` / `ItemSalesTax`) and bucket-level VAT (`TartVatTax` / `TarVatTax` -> `ItemVatTaxTotal`).

## Implemented VAT Mechanisms

1. **Bucket-level VAT Rounding (`SalesTax.js`)**
   - Authorities with `taxAuthorityRateTypeEnumId = "TartVatTax"` (or rates with `rateTypeEnumId = "TarVatTax"`) aggregate taxable amounts per `TaxAuthorityRate` and round once per rate bucket, emitting `ItemVatTaxTotal` (`parentEnumId = "ItemVatTax"`).
2. **Purchase VAT Deductibility (`InvoiceAutoPostServices.xml`, `TaxServices.xml`)**
   - Deductible purchase VAT posts to `144000000` (`GatVatTaxReceivable`), routing per `taxAuthorityId` via `TaxAuthorityGlAccount` (or `overrideGlAccountId`) when specified.
   - Non-deductible VAT (`calculate#NonDeductibleTax`) is capitalized onto the expense/asset line only when the invoice actually has VAT lines (`vatTaxTotal != 0`) or is in reverse charge.
3. **Customs Import VAT (`CustomsAccountingServices.xml`)**
   - `record#CustomsDeclaration` creates an `InvoiceCustoms` document (`fromPartyId = "IT_ADM"`) with `ItemVatTaxTotal`, posting Input VAT (`144000000` D) against `212600000` (`Accounts Payable - Customs` C).
   - Freight forwarder / customs broker recharges using `ItemCustomsVatAdvance` debit `212600000`, clearing the customs payable account automatically.
4. **Periodic VAT Settlement (`FiscalRegisterServices.xml`)**
   - `post#VatSettlement` closes Output VAT (`224000000` / `GatVatTaxPayable`) and deductible Input VAT (`144000000` / `GatVatTaxReceivable`) onto `224900000` (`GatVatTaxSettlement`), matching `PtVatTaxSettlement` payments.
5. **Reverse Charge (`InvoiceAutoPostServices.xml`)**
   - Purchase invoices with `InvoiceTerm` types `TtRevChgInternal` (`TD16`), `TtIntegrationForPurchaseServicesAbroad` (`TD17`), `TtIntegrationForPurchaseIntraUE` (`TD18`), `TtIntegrationForPurchaseArt17` (`TD19`), or `ItemVatTaxRevChg*` items post integrated Output VAT (`224000000` C) and deductible Input VAT (`144000000` D, capitalizing any non-deductible share) while keeping Accounts Payable (`212000000` C) at the net supplier amount.
6. **Split Payment (`InvoiceAutoPostServices.xml`)**
   - Invoices with `InvoiceTerm` `TtVatSplitPayment` (`S`):
     - Sales: AR (`121000000` D) is posted for the net taxable amount only, and Output VAT (`224000000`) is netted to zero.
     - Purchases: AP (`212000000` C) is posted for the net supplier amount, while the VAT portion is credited to `224000000` (Treasury split-payment liability).

## Automated Verification

Run the VAT accounting spec:

```bash
./moq test --nobuild mr-mantle --spec VatTaxAccounting
```
7. **VAT Registers, CU/770, F24, and General Journal (`FiscalRegisterServices.xml`)**
   - `get#VatRegisterData` excludes draft/cancelled/written-off invoices, displays `Invoice.referenceNumber`, excludes sales Split Payment VAT from VAT due (`salesTaxTotal`), and integrates Reverse Charge purchase VAT.
   - `get#WithholdingTaxRegisterData` applies cash basis (`PaymentApplication -> Payment.effectiveDate`) when payments exist, excludes drafts/cancelled invoices, and separates `ItemTaxWithholding` lines.
   - `generate#Cu770Export` and `generate#F24Export` map `fiscalCode`, `paymentReason`, and `f24TaxCode` (e.g. `1038` for `RT04`).
   - `get#GeneralJournalData` / `finalize#GeneralJournalPeriod` produce sequential balanced journal pages.
