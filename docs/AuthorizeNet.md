# Authorize.Net payment gateway

Mantle's Authorize.Net gateway: `service/mantle/ext/account/gateway/AuthorizeNetServices.xml` and `AuthorizeNet.js`, on the gateway
interfaces of `PaymentServices.xml` (authorize, capture, release, refund, details), with what it shares with the
[PayTrace](PayTrace.md) gateway (the response record, the browser endpoints' checks) in `GatewayLib.js`. It uses the
current Authorize.Net JSON API (`createTransactionRequest`, customer profiles, transaction reporting) with the framework
HTTP client, no SDK.
It was ported from the Java Moqui [AuthorizeDotNet](https://github.com/moqui/AuthorizeDotNet/tree/eaa351c) component
(1.2.5, `eaa351c`); the AIM `x_` name/value protocol it also used is deprecated and not ported. The plan and its
implementation record are [plan/payments-shipping-edi.md](../plan/payments-shipping-edi.md) (P1).

## Configuration

| Record | What goes there |
| --- | --- |
| `PaymentGatewayConfig` | `paymentGatewayTypeEnumId` `PgtAuthorizeNet`, the service names (`mantle.ext.account.gateway.AuthorizeNetServices.authorize#Payment`, `capture#`, `release#`, `refund#Payment`, `get#PaymentGatewayDetails`; for a sale `authorizeAndCapture#Payment` with no capture service), for new cards staff add `cardEntryServiceName` `prepare#CardEntry` and `cardFindServiceName` `find#EnteredCards`, and `systemMessageRemoteId` |
| `SystemMessageRemote` | `sendUrl` the API endpoint (`https://apitest.authorize.net/xml/v1/request.api` sandbox, `https://api.authorize.net/xml/v1/request.api` production), `usageCode` `T` or `P` (it picks the Accept.js host), `username` the API login id, `password` the transaction key, `sharedSecret` the webhook signature key, `messageAuthEnumId` `SmatHmacSha512`, `authHeaderName` `X-ANET-Signature`. The secrets are encrypted fields |
| `PaymentGatewayAuthorizeNet` | Non-secret options: `publicClientKey` (Accept.js), `validationMode` for new payment profiles, `duplicateWindow`, `lookupGraceSeconds` |

`data/30-demo/10Integrations.xml` names a sandbox gateway `AuthorizeNetDemo` and remote `AuthorizeNetSandbox` without
credentials. Enter them in the System Message Remote screen or a deployment's own data file, never in seed data. A
product store takes cards with it through a `ProductStorePaymentGateway`.

## Payments

- **Card data.** The server never sends a card number. An authorization uses a single-use browser token (Accept.js
  `opaqueData`, the `paymentToken` input) or the payment method's customer payment profile (`gatewayCustomerId`,
  `gatewayCimId`). A method with neither is refused (`NO_PAYMENT_PROFILE`). Requests and answers are not logged; a
  response keeps the transaction id, codes and AVS/CVV results, and a method only the masked card.
- **Operation identity.** Authorize.Net has no idempotency key. The first 20 characters of Mantle's idempotency key go in
  `refId` and `order.invoiceNumber`. A lost answer (timeout, reset, 408, a 5xx, an unreadable answer, or the duplicate
  refusal 11) is recorded as unknown, and `get#PaymentGatewayDetails` looks the transaction up: by `transrefId`, then
  the invoice numbers of the unsettled transactions (those held for review, `pendingApproval`, and the others), then
  those of the batches settled since. Not found answers "not done" only once the lost request is older than
  `lookupGraceSeconds` (300 by default, and always the duplicate window plus 60). What a captured transaction took is
  its `settleAmount`; one that is not the payment's amount is not recorded ([Accounting](AccountingImplementation.md),
  Taken at the gateway itself).
- **Held for review** (response code 4) is pending with its transaction id on the payment, and the payment is not
  authorized again meanwhile (`GATEWAY_OUTCOME_PENDING`); the details lookup or the fraud webhook finishes it, as an
  approved answer would (approval code, security code cleared). One declined in the review is voided there, and the payment
  becomes Declined. A lost answer whose transaction is held stays unknown, with its transaction id on the payment.
- **Refunds** are linked (`refTransId`); unlinked credits are not used. The settlement state decides: a settled
  transaction is refunded (any amount up to what is left); a captured, unsettled one can only be voided whole, recorded as
  the refund (`VOID_BEFORE_SETTLEMENT`; the original stays Delivered with its refund applied); a partial refund before
  settlement is refused (`REFUND_BEFORE_SETTLEMENT`) and can be sent after settlement. A refund of a card whose payment profile
  was removed since, as one for a single order is, is sent with the card's last four digits in place of the profile.
- **Profiles.** `store#CustomerPaymentProfile` makes a payment profile from a token (on the party's customer profile at
  that gateway, made when it has none) and keeps the references on the payment method. A card the profile has already is
  the payment method there is, not a second one. When the answer is lost, or the payment is rolled back after the card was
  stored, the job `finish_CardEntries` finds the card in the profile, also when the customer profile was made by the same request,
  and keeps it for the payer who agreed to that. Deleting the method (`delete#PaymentMethod`), ending it by its date with no open
  payment, or removing its rows (`expunge#PaymentMethod`) deletes its profile (`delete#CustomerPaymentProfile`, through
  `service/mantle/account/GatewayCards.js`), once no other method of the card, as an edit makes one, is in use or has an open payment.

## Webhooks

Point an Authorize.Net webhook at `/rest/sm/AuthorizeNetWebhook/{systemMessageRemoteId}`. The framework checks
`X-ANET-Signature` (HMAC-SHA512 of the body with the signature key, `SmatHmacSha512`) before anything is kept;
`receive#Webhook` keeps each notification once per remote (`store#ReceivedSystemMessage`), and `consume#Webhook` looks up
the payment it is about through `get#SinglePaymentGatewayDetails`, among the payments of the gateways on that remote. The
payload's status is not applied, so repeated, late and out-of-order events converge on the provider's state. The poll
job (`poll#PaymentGatewayDetails`) stays the path for missed events, and `run_PaymentGatewayLookups` for payments whose
answer is still owed.

## In the browser

The example [examples/AuthorizeNetAcceptUI.html](examples/AuthorizeNetAcceptUI.html) uses the Accept.js hosted payment
form (AcceptUI): the card is typed into Authorize.Net's form, and the page posts only the opaque data to Mantle.

| Endpoint | Service |
| --- | --- |
| `GET /rest/s1/mantle/my/payments/{paymentId}/authorizeNet` | `get#BrowserPaymentConfig`: API login id, public client key, the script addresses, the amount |
| `POST /rest/s1/mantle/my/payments/{paymentId}/authorizeNet` | `submit#BrowserPaymentToken`: `paymentToken` (Accept.js's `opaqueData`: `dataDescriptor`, `dataValue`), `savePaymentMethod`, `operationId`; answers `state` (approved, pending, declined, unknown, error) |

The payment, made by the order or invoice flow, decides the organization, gateway, amount and currency; only its payer,
or a user with treasury authority over the organization paid, may use the endpoints. `savePaymentMethod` is the payer's
consent to keep the card; the page asks for it explicitly, it is ignored for anyone else, and a declined card is not
kept. The page makes a new `operationId` for each attempt (after a decline or an error), so a repeated submit of one
attempt is answered from its first response and sends nothing; so does a submit while an earlier one is pending. A browser's "paid" is not proof of payment: the state comes
from the gateway response, and an unknown one is looked up.

**Accept Hosted** (mr-pass impl-shop P5) hosts the whole payment page at Authorize.Net. Configure a gateway with
`authorizeHosted#Payment` (an authorization, captured later) or `authorizeAndCaptureHosted#Payment` (a sale) as its
authorization service. Authorizing sends nothing: the payment waits at the hosted page (a response with
`transactionStatus` `HostedPending` and no result). Each visit of the payer's frontend asks `get#HostedPaymentForm` for a
fresh form token (`getHostedPaymentPageRequest`: the amount, the attempt's 20-character reference in `refId` and
`order.invoiceNumber`, the canonical return and cancel addresses, the receipt shown, the merchant's name) and posts it to
`accept.authorize.net` (`test.authorize.net` for a sandbox connection); the token is never stored, only when it was issued.
The return carries no result: the return, the webhook and the poll only look the payment up, finding its transaction by
the reference (a webhook with no `merchantReferenceId` is matched by the transaction's invoice number). The found
transaction's amount and `networkTransId` are kept on its details response. When nothing is found and no issued token can
still be used (15 minutes and the lookup grace), the payment is cancelled. After an approved payment its payer asked to
keep, `store#HostedPaymentProfile` takes the transaction's customer payment profile, or makes one from it
(`createCustomerProfileFromTransactionRequest`). A card kept here already stays the one payment method: one the payer gave
staff for a single order becomes theirs for any order, as they asked to keep it.

One page per reference (Shop P6): `get#HostedPaymentForm` searches the reference's transactions first (the unsettled
lists) and issues no new token once one exists, paid, declined or held, so two pages open at once cannot each take a
payment; a search that cannot tell issues none. A lookup that finds an approval also lists the reference's transactions
and, finding another approved one, records a `DUPLICATE_APPROVAL` response naming it (resultSuccess N), which Shop's
checkout holds the placed order for (OhtPayment), as it does an amount mismatch. A second page paid after the first was
confirmed is found by `check#HostedDuplicates` (Shop P8), which Shop's `run_ShopOperations` job calls once for each
recently completed checkout after its last form token expired: the same search and flag, or a `DUPLICATES_CHECKED` response
when there is no other approval.

**Hosted profile page** (Shop P6, F40): `get#HostedProfileForm` gives a payer's frontend a form token of
`getHostedProfilePageRequest` (the customer profile made when it has none) with the
canonical return address; after the page, `sync#CustomerProfile` reads the profile (`getCustomerProfileRequest`, by the
kept reference) and keeps each new payment profile as a masked card method.

**A card staff add** (`CardEntries.js`, [AccountingImplementation](AccountingImplementation.md)) is typed in the same page, in a
window of its own, for a customer profile made for that entry alone, with the entry's label as its `merchantCustomerId`:
`prepare#CardEntry` makes the profile, or finds it by the label when an answer was lost, and gives its form token, for cards alone, with the gateway's `validationMode` as the page's
own check when that is `liveMode` or `testMode`, else `testMode` (`liveMode` checks the card with the bank and needs the billing
address; `testMode` mails the merchant a receipt). The page sends its user back to an https address only, so without https the
choice is closed with that reason. `find#EnteredCards` reads the entry's profile: the card's type, last four digits, expiry
and the name on it. `remove#EnteredCards` deletes the profile. A customer with several kept cards may have several profiles;
each payment method names its own (`gatewayCustomerId`).

**Whose profile**: a customer profile is a party's here only when a payment method of the party keeps it or this instance made
it for the party (recorded as a `PgoStoreCim` response, reason `CUSTOMER_PROFILE_MADE`, with the party in `subReference` and the
`merchantCustomerId` in `altReference`). Each profile is made under a `merchantCustomerId` of its own, the party id and a random
suffix, so on a gateway account shared with another system, or with a reloaded database that uses party ids again, no profile is
another person's. When the answer to making one is lost, the response (`CUSTOMER_PROFILE_ASKED`, outcome unknown) keeps that id,
and before the party's profiles are next used the gateway is asked for it (`getCustomerProfileRequest` by `merchantCustomerId`,
which Authorize.Net answers for an id that only one profile has). A card stored with it is then found as any other. The profile of an entry
(`PaymentCardEntry.gatewayCustomerId`) is never the party's: no sync reads it, and no card of the customer's goes in it.

## Tests

`test/ext/AuthorizeNetGateway.spec.js` runs the gateway against sanitized provider-shaped answers with the framework's HTTP
fixtures ([Build-Test](../../../../../docs/Build-Test.md#http-fixtures)):

```sh
./moq test mr-mantle --spec AuthorizeNetGateway
```

Sandbox and live calls are deployment exercises, not regression tests.

## Stored-credential renewals (Shop P7)

A merchant-initiated charge of a kept customer payment profile, made under the customer's recorded off-session consent
(Shop's subscription renewals), passes `storedCredential` to `authorize#SinglePayment`: `{kind: "recurring",
originalNetworkTransId, originalAuthAmount}`, the original being the customer-initiated transaction that kept the card
(its `PaymentGatewayResponse.networkTransId`). The adapter then sends, after `transactionSettings` in the schema's order,
`processingOptions` (`isSubsequentAuth`, `isStoredCredentials`), `subsequentAuthInformation` (the original network
transaction id and amount; no `reason`, which is for resubmissions and delayed charges) and `authorizationIndicatorType`
(`pre` for an authorization, `final` for a sale). On an Accept Hosted gateway such a charge is the same profile charge,
not a hosted page. These were checked against the request shape in `test/ext/AuthorizeNetGateway`, not yet against the
sandbox.
