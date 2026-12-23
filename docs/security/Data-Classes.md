# Data classes of the business model

The personal and financial data of Mantle's entities, which mr-boss and mr-pass share, in the classes of the
framework's [Data-Classes](https://github.com/moqui/mr-moqui/blob/master/docs/security/Data-Classes.md): what a class
gets by default is there, and what these fields get besides is here.

## Secret

Encrypted by the server in the row and in the audit log. No screen or service of BOSS or PASS answers one whole, but
where the table says.

| Field | What it is | Answered to |
| --- | --- | --- |
| `CreditCard.cardNumber`, `BankAccount.accountNumber` | Card and bank account numbers | The owner's own user, and `PAYMENT_NUMBER_VIEW`; masked to anyone else. A pay run's bank file has the account numbers |
| `CreditCard.cardSecurityCode` | The card's security code | Nobody. Cleared after the authorization it was given for, and by the hourly job `clear_StaleCardSecurityCodes` when none came within an hour |
| `FinancialAccount.finAccountCode`, `FinancialAccount.finAccountPin` | The code and PIN that spend an account's balance, a gift card's among them | - |
| `PaymentGatewayAccessToken.accessToken` | A payment provider's access token; its login is in the framework's `SystemMessageRemote` | Nobody |
| `EventRegistrationOffer.entryCodeKey`, `CalendarShare.publishToken` | What entry codes and publish links are made from | The link, to who shares the calendar |

## Restricted

| Field | What it is | At rest | Read by |
| --- | --- | --- | --- |
| `PartyIdentification.idValue` | Government, tax and other identification numbers | Encrypted, with a blind index | The last four characters where shown; a tax identification never |
| `PartyQualification.referenceNumber` | The number of a licence, certificate or identity document | Encrypted, and kept from AI | People, within its scope |
| `PayrollTaxProfile.profileValues` | A worker's tax declarations | Encrypted | `PAYROLL_VIEW` of the employer |
| `Person.mothersMaidenName` | A security answer elsewhere | Encrypted | - |
| `TaxAuthorityParty.partyTaxId`, `Employee.taxAccountNumbers` | Tax identification numbers | **Not encrypted** | As the record |
| `BankAccount.routingNumber` | The bank of an account | Not encrypted: it is public, and names no account | As the payment method |
| `EmploymentChangePay.salaryAmount`, and the rows of `EmploymentSalary`, `EmploymentPayHistory` and `Payslip` | Pay | Not encrypted | `PAYROLL_VIEW` of the employer; a worker their own issued payslips |
| `EmploymentLeave.leaveReasonEnumId`, and the rows of `LeaveRequest` | Leave, which can tell of health | Not encrypted | By the caller's People scope |
| `Person.birthDate`, `Person.gender`, `Person.maritalStatusEnumId` | About a person | Not encrypted | As the person's record |

## Confidential

Everything else that is about a person or a deal: parties with their addresses, orders, invoices, payments, the ledger,
cases, messages, prices and costs. Read by artifact authorization, the organization filter and each service's own
check; nothing of it is encrypted by the server.

## How long it is kept

Only these have a rule in the code: a card's security code, above; a kiosk's refused attempts, 90 days
(`prune_KioskAttempts`); what `run_MarketingRetention` removes; and a forum's operational data, by its `ForumRetentionPolicy`, when a site starts
retention. All other records stay until someone deletes them. A period for the rest is the deployer's to decide, and there is no setting that
carries one out.

The spec `SecurityDocuments` fails when a component's entity has an encrypted field, or this page a field, that the
other does not.
