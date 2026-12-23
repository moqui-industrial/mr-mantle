# Input rules of the business model

What a business value has to look like, and which values are checked together. Mantle's services check these on the
server, for mr-boss and mr-pass alike; a page's own check only says so sooner. A parameter with a type (a date, a
decimal, an integer) is refused when the text is not one, before the service runs.

## Formats

| Value | Rule | Checked by |
| --- | --- | --- |
| Email address | An address by the framework's `text-email` | `create#EmailAddress`, `create#StaffAccount`, `invite#User`, `create#PartyUserAccount`, `send#CustomerPastDueEmail`, `send#InvoiceStoreEmail`; other scripts by a pattern of their own |
| Web address | A URL by `text-url` | `create#WebAddress` |
| Phone number | Begins and ends with two digits; digits, spaces, dots and dashes between | `contactNumber` in `ContactServices`, `PartyServices`, `FacilityServices`, `PaymentMethodServices` |
| Country code, area code, extension | Digits | The same services |
| Card number | Digits with a right check digit, of a card type (`credit-card`) | `create#CreditCard` |
| Card expiry | `MM/yyyy`, after now | `create#CreditCard`, `store#PaymentMethodInfo`, `create#PersonCustomer` |
| NACHA destination, origin; ODFI | 9 or 10 digits; at most 8 digits | `nachaImmedDest`, `nachaImmedOrig`, `nachaOdfiId` |
| Kiosk PIN | 4 to 8 digits | `KioskIdentity.js` `validPin` |
| Product identifiers | By the identifier's policy, its check digit included | `product/Identifiers.js` |
| Quantity of a cart line | At most 999 | `order/ShopCart.js` |

There is no format for a postal code or a tax identification: a postal code is taken as it is written, and
`TaxAuthority.taxIdFormatPattern` holds a pattern that no service applies.

## Values checked together

| Values | Rule | Where |
| --- | --- | --- |
| State or province, and country | The state is one of the country; one without either is taken, and so is a country with no states on file | `ledger/EntityLib.js` `regionOfCountry`: a shop customer's addresses and a checkout's |
| Start and end | The end is after the start | People's offers, positions, pay terms, training sessions and approval rules (`DATES_INVALID`) |
| Pay date and period | From 31 days before to 62 days after the period's last day | `humanres/PayrollConfiguration.js` |
| Posting date and accounting period | The period is open | The ledger's posting services |
| A record and its organization | The record is of an organization the caller works in | Each application's own scope check |
| A form and what was read | A change names the revision it was read at; another since is a conflict | Records with a revision |

An address saved by a BOSS contact form is not checked for state and country.
