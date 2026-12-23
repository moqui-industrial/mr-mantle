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

The number of a tax registration (`TaxAuthorityParty.partyTaxId`) has its authority's own format, the regular expression in
`TaxAuthority.taxIdFormatPattern`, which the whole number must match (`other/TaxIds.js`: `store#Authority` for the
organization's own, `store#CustomerTaxRegistration` for a customer's). An authority without a pattern takes any number, and so
does one whose pattern cannot be read, which is logged; `store#Authority` saves no such pattern. There is no format for a
postal code, which is taken as it is written.

## Forum and repositories

Each operation of the public forum and of Smithy, the repositories, takes the fields of its schema (`ForumSchema.js`,
`SmithySchema.js`) and refuses another, or one of the wrong JSON type, before it runs (`execute` in `forum/Forum.js` and
`smithy/Smithy.js`).

| Value | Rule |
| --- | --- |
| Handle | 3 to 32 lower case letters, digits, underscores and hyphens, a letter or digit first; not `former-` |
| Topic title; post | At most 250 characters; 1 to 100000 characters, or the site's `maxPostLength` |
| Poll | A question of at most 250 characters, 2 to 20 different choices of at most 200 |
| Tags | At most 5 a topic; each 1 to 40 lower case letters, digits and hyphens |
| Search | 2 to 200 characters |
| Forum attachment | 1 byte to 10 MiB, or the site's `mediaMaxBytes`; PNG, JPEG, WebP, GIF, PDF or plain text, by its declared type |
| A list in a forum call; in a Smithy call | At most 100 items of 40 characters; of 64 |
| Smithy text: `body`, `value`, `notes`; a file's `content`, `csv`; every other field | At most 200000 characters; 8388608, and a commit from the editor at most the site's `maxEditBytes` (1 MiB unless set); 4096 |
| Line comments of one review | At most 50 |
| Group path; repository path | 2 to 39, and 1 to 100, lower case letters, digits, underscores and hyphens, a repository's dots too; it does not end in `.`, `.git`, `.lock` or `.atom` |
| Name of a group or repository | At most 255 characters |
| Commit id | 7 to 40 hexadecimal digits |
| Branch and tag names | As git takes them |
| Pipeline name; variable name; environment name | 1 to 64 letters, digits, dots, underscores and hyphens; letters, digits and underscores; as a pipeline's, a letter or digit first |
| Mirror address | `https`, with no user or password in it |

The text of a post or of a file has no other rule of form.

## Values checked together

| Values | Rule | Where |
| --- | --- | --- |
| State or province, and country | The state is one of the country; one without either is taken, and so is a country with no states on file | `ledger/EntityLib.js` `regionOfCountry`: every service that saves the address of a party or a facility (`party/PartyContacts.js` `checkRegion`), so a page, an import, REST and an agent alike; a shop customer's addresses and a checkout's |
| Start and end | The end is after the start | People's offers, positions, pay terms, training sessions and approval rules (`DATES_INVALID`) |
| Pay date and period | From 31 days before to 62 days after the period's last day | `humanres/PayrollConfiguration.js` |
| Posting date and accounting period | The period is open | The ledger's posting services |
| A record and its organization | The record is of an organization the caller works in | Each application's own scope check |
| A form and what was read | A change names the revision it was read at; another since is a conflict | Records with a revision |

A data load, which writes the row itself, is not checked.
