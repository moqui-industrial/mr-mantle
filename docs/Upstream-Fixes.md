# Fixes to upstream behaviour

Defects found here in behaviour that Mantle carries over from the Java components
[mantle-udm](https://github.com/moqui/mantle-udm) and [mantle-usl](https://github.com/moqui/mantle-usl), with what was
changed here. Each is a candidate to take back upstream. Add one entry per fix, newest first.

## A useful life that ends on the last day of a year (Dec 31, 2026)

- **Behavior:** `calculate#FixedAssetDepreciation` takes the useful life as the difference of the calendar years, so an asset acquired
  on Jan 1, 2027 with an end of life of Dec 31, 2031 had four years and not five: too much in each month, and nothing in the last
  year (an asset of one year had a life of 0). For an end on the last day of any other month the years were right and the last month
  was not posted.
- **Fixed here:** an end of life on the day before an anniversary of the day acquired ends on that anniversary
  (`ledger/DepreciationYears.js`). A year that the month before moved already, by the rule before, is not moved again.
- **Not changed:** months posted, and any other end of life. A part of a year is still not counted.
- **Verification:** Mantle `AccountingFixedAssets`; whole lives of three years by the three methods, from Jan 1 and from Jul 1, posted
  month by month: 36 months that add up to the cost.
- **Upstream candidate:** the same in the service's script; no schema change.

## Depreciation years that never moved, negative months and the last cents (Dec 27, 2026)

- **Behavior:** `calculate#FixedAssetDepreciation` compared days of the year. By the sum of the years' digits `yearsRemaining` went
  to 0 and below after the end of life, so an asset with a rest got negative months from a year after it on. `isLastYearPeriod` was
  never true for a life that ends in January or on the last days or, but for some leap years, the first (in some years also the second) of a month, so
  `Asset.yearBeginDepreciation` never moved: double declining kept its first year's amount (an asset of three years was used up
  in 19 months). For an end on the first of a month the sum of the years' digits gave each year's twelfth month the next year's
  digits, and the last month nothing. The day a month was posted on changed the year too: on a day before the one the asset was
  acquired on, a year moved a month late or once more in the first month. In currencies of two decimals the cents that rounding left
  stayed after the last month.
- **Fixed here:** a year runs between the anniversaries of the end of life and is counted in months, on any posting day
  (`ledger/DepreciationYears.js`), `yearsRemaining` is 0 from the month of the end of life on, and the last month takes the rounding's
  rest in every currency. An asset with an earlier year whose last month did not move it begins its year with what was posted before it.
  A disposal no longer waits for months that post nothing.
- **Not changed:** months posted, and months never posted, which the last month does not catch up.
- **Verification:** Mantle `AccountingFixedAssets`; whole lives of one to ten years by the three methods, month by month against
  the old calculation: 12 months a year that add up to the cost less the residual, and the same months where the old ones were right.
- **Upstream candidate:** the same date arithmetic in the service's script and the last month's rest; no schema change.

## Delivery quotes without the store's label markup (Dec 27, 2026)

- **Behavior:** `get#OrderShippingRatesBulk` added the store's markup to the rates of a gateway's bulk service, not to those it asks
  for one method at a time (`getOrderRateServiceName`, as the local gateway has), though `calculate#OrderPartShipping` charges it: a
  quote of 1.005 was charged as 1.106.
- **Fixed here:** one function (`shipment/ShipLabelMarkup.js`, `markUpQuote`) marks up both.
- **Verification:** Mantle `StoreShippingRates` (the quote, the charge and its line, in dinars and dollars) and `CarrierServices`.
- **Upstream candidate:** the same markup in the loop over the single methods; no schema change.

## Invoice adjustments and grouped time were not rounded, financial accounts to two decimals (Dec 27, 2026)

- **Behavior:** `post#InvoiceAdjustment` posted quantity times amount unrounded and counted a quantity of 0 as 1, while
  `get#InvoiceTotal` rounds the line and counts nothing, so the receivable and the invoice could differ. `create#TimeEntryInvoiceItems`
  added unrounded entries when it billed them in one line. `deposit#`, `withdraw#` and `adjust#FinancialAccount` rounded to two decimals
  in every currency, and `create#OrderPayments50Split` to as many as the amount given had (101 became 51 and 50).
- **Fixed here:** an adjustment is posted at what the invoice's total counts for it, each entry is rounded by the invoice's currency
  and then added, a financial account rounds by its own currency and the split by its order's.
- **Verification:** Mantle `InvoicePaymentMisc`, `OrderLifecycle`, `WorkManualTimeBilling` and `FinancialAccountServices`.
- **Upstream candidate:** round by `ec.l10n.roundCurrency` at these sites; no schema change.

## Bank files, depreciation and shipping markups at two decimals in every currency (Dec 27, 2026)

- **Behavior:** `import#BaiVersion2` divided every BAI2 amount by 100, though the format has no decimal point and the
  currency says how many digits are decimals: 5,000 yen became 50.00 and 5.000 dinars 50.00.
  `calculate#FixedAssetDepreciation` rounded the year and the month to two decimals. A store's shipping markup
  (`CarrierServices`, `ShipmentInfoServices`, six copies in the first and one in the second) rounded the percentage alone to two
  decimals and left the rest of the charge as it was.
- **Fixed here:** a BAI2 amount is read by the digits of its account's currency (`account/BankReconciliation.js`), its key
  still made of the amount as cents, so a file imported before adds nothing. Depreciation rounds by
  `ec.l10n.roundCurrency`; in a currency without two decimals the last month takes what the rounding of the months before
  left (28 yen of 1,000,000 over nine years, by the straight line). One function (`shipment/ShipLabelMarkup.js`) rounds the whole marked
  up charge to its currency.
- **Changed later:** in a currency of two decimals the rounding of the months still left some cents after an asset's last
  month; the last month takes them too now (the entry on depreciation years).
- **Verification:** Mantle `AccountingBankReconciliation` (yen and dinar files, imported again), `AccountingFixedAssets`
  (yen, dinars and dollars; the last month by each method), `StoreShippingRates` and `CarrierServices` (markups).
- **Upstream candidate:** the same rounding by currency at these places; lines already imported in such a currency need
  their amounts corrected (docs/Upgrading.md). No schema change.

## Order and invoice lines rounded to two decimals in every currency (Dec 17, 2026)

- **Behavior:** an order's and an invoice's line amounts rounded to a literal two decimals in every currency (the
  "CurrencyRoundingMarker" notes and the other `setScale(2)` sites): `get#OrderItemTotal`, `get#InvoiceTotal`, the
  invoice's GL item entries, the sales tax basis, the order lines and adjustments an invoice of a shipment bills
  (`create#SalesShipmentInvoices`), the amount an order line has billed (`get#OrderItemDisplayInfo`), the returnable and
  returned totals and amounts of a return (`ReturnServices`), a cancelled or rejected line's adjustments and the percent
  promotions. A KWD line lost its third decimal, so a KWD order's lines, its invoice and its payment disagreed: an order of
  2 × 5.000 with a discount of 1.235 billed its discount as 1.24 and left 0.005 unapplied. The invoice print added
  unrounded lines and rounded the sum, so it could differ from the invoice total by a cent.
- **Fixed here:** each rounds by the currency (`ec.l10n.roundCurrency`: two decimals for USD and EUR, three for KWD, none
  for JPY), and the print adds the rounded lines as the total does. An invoice posted at two digits before keeps them,
  so its total stays its posted receivable (`account/InvoiceRounding.js`; docs/Upgrading.md). A new `get#OrderTotals`
  gives an order's totals by kind over `get#OrderItemTotal`; the shop's checkout asks that total, which a price of three
  decimals had left a cent from the order's own.
- **Changed later:** time entry and project billing amounts, shipping rate markups and asset depreciation (the two entries of
  Dec 27, 2026).
- **Verification:** Mantle `OrderLifecycle` (a three-decimal price in USD with its print, a KWD order and invoice, a KWD
  order with a discount shipped, invoiced and paid, an invoice posted at two digits) and `ShopCheckout` (the checkout's
  due amount and payment equal to the order's total).
- **Upstream candidate:** round by `ec.l10n.roundCurrency` at these sites, with the same care for invoices already
  posted; no schema change.

## Grouped invoices did not link manual-rate time sources (Nov 9, 2026)

- **Behavior:** `mantle.account.InvoiceServices.create#TimeEntryInvoiceItems` included manual hourly and piece
  amounts in worker/all totals, but linked sources only when they had an hourly RateAmount ID. Those entries
  remained unbilled and could be invoiced again.
- **Fixed here:** each aggregate retains the sources whose calculation resolved an hourly or piece rate,
  including explicit zero rates, and links them to the created item. Unresolved piece-only sources stay unbilled.
  Existing locking, amount calculation and transaction errors remain in place.
- **Verification:** standalone Mantle `WorkManualTimeBilling` covers both groupings, manual/zero/piece sources and
  a referenced-rate source, a missing-piece-rate control, retry, item removal, recreation and invoice cancellation.
- **Upstream candidate:** replace the hourly RateAmount-ID guard with resolved contributor tracking in both
  aggregate branches; no schema or service parameter change is needed.

## Manual hourly rates were missing from project actuals (Nov 9, 2026)

- **Behavior:** `mantle.work.TaskServices.update#TaskFromTime` summed only joined RateAmount values from
  `TimeEntryAndRates`. An explicit hourly rate on TimeEntry could correctly bill the client while task/project
  actual client value and worker cost used a different referenced rate or zero.
- **Fixed here:** the view exposes `clientHourRate` and `vendorHourRate`; actuals use each explicit value before
  the referenced rate, including an explicit zero. Existing time-entry EECAs propagate the corrected totals.
- **Verification:** standalone Mantle regression `WorkManualTimeRates` checks explicit rates, zero, referenced
  fallback and deletion at task and project level.
- **Upstream candidate:** apply the same precedence where the corresponding view/rollup uses only joined rates;
  no physical schema migration or service parameter change is needed.

## Two subscriptions to one resource share their terms (Nov 6, 2026)

- **Upstream:** `mantle.product.SubscriptionServices.fulfill#ProductSubscriptionResource` (mantle-usl) extends the
  person's latest subscription to the resource, with a TODO for the resource instance. Two independent subscriptions
  to the same resource (two contracts, or a purchase and a manual grant) therefore extend one shared term.
- **How it showed here:** Shop P7's recurring contracts each pay for their own term of the Forum's paid access; a
  second contract's renewal extended the first one's subscription.
- **Fixed here:** the service takes an optional `resourceInstanceId` and, when given, extends only that instance's
  subscription; Shop passes its contract's id (mr-mantle `33c9df55`). Called without it, the service behaves as before.
- **For upstream:** carry the resource instance on Subscription and match it in the fulfillment, as the TODO says.

## An organization's own accounting preferences lose what it inherited (Nov 6, 2026)

- **Upstream:** `mantle.ledger.LedgerServices.find#PartyAcctgPreference` (mantle-usl `LedgerServices.xml`) inherits
  the whole row. It returns the organization's own `PartyAcctgPreference` if there is one, and only otherwise the
  parent's through the `PrtOrgRollup` relationship. So an own row with only a few fields set (one flag, say) hides
  every inherited field: the base currency, the costing method and the fiscal year start.
- **How it showed here:** `SetupServices.store#Preferences` (mr-mantle's, Accounting P3) created an organization's
  first own row from only the settings passed. Customer Service's returns walk set one flag on ORG_ZIZI_RETAIL, which
  inherits from ORG_ZIZI_CORP. Retail then had no base currency, and Purchasing's plan conversion refused it with
  CURRENCY_REQUIRED.
- **Fixed here:** `store#Preferences` now starts an organization's first own row from the inherited preference fields
  (not the error journal), then applies the settings passed. AccountingSetup's rolled-up organization feature checks
  it (mr-mantle `a96bce5c`). `find#PartyAcctgPreference` is unchanged.
- **For upstream:** any code path that creates a partial own row has the same effect. Either copy the inherited fields
  when the first own row is created, as here, or have `find#PartyAcctgPreference` fall back to the parent field by
  field. Once an own row exists it is a snapshot: later changes at the parent no longer reach that organization.
