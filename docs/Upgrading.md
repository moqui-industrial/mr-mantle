# Upgrading an existing database

The table check adds new tables and columns on start, but never changes a primary key (mr-moqui
`docs/Run-Deploy.md`, Upgrading). A Mantle entity whose key changed needs its table rebuilt once on a database made
before the change. A new database needs nothing.

## Rooms, saved cards and budget expense reports (January 2027)

No data changes. What works differently:

- A training session or an interview books a room of its employer, of an organization that the user works for, a shared one (`_NA_`)
  or one of no organization. Where several employers share a building, the recruiters and trainers who book its rooms work for its
  organization too, or the room is a shared one. A room booked already stays.
- `expunge#PaymentMethod` has the card removed at its payment gateway first, and is refused when payments name the method or when the
  gateway keeps the card. A component of your own with a gateway that keeps cards has a rule after `delete#PaymentMethod` as before.
- `run#BudgetExpenseReport` and `run#BudgetExpenseDetailReport` need `ACCOUNTING_VIEW` or `ACCOUNTING_ADMIN`: give it to a group of
  your own that runs them.

## Stock, production and quality scopes (January 2027)

No data changes. What works differently:

- A supply plan is read and run by an administrator of Manufacturing, or of Purchasing, for every organization, and no longer by one
  of Warehouse. Each converts the suggestions of their own area: what is made in Manufacturing, the others in Purchasing.
- The disposition of an inspection, its scrap included, is the Manufacturing area's, as its readings and verification are. An
  administrator of Warehouse disposes for the organizations that they work for.
- The place of equipment on the map is kept in the Maintenance area with `MAINTENANCE_RESOURCE_EDIT`; that of a facility stays in the
  Warehouse area with `FACILITY_EDIT`.
- A production loss of more than the output line may still take waits for a supervisor (`PRODUCTION_SUPERVISE`), whatever its reason.
- A person who names an asset for an order line names one in a facility that the order part ships from, or in its store's. Another is
  skipped and the line is reserved as if none were named.

## The invoice line of a payroll payee has no identification number (December 2026)

The line that payroll writes on the invoice of a garnishment or other payee (`PayrollServices.process#TimePeriodPay`) names the
employee and the payee's own reference, and no longer their identification number: give the case or account number that the payee
knows them by as the adjustment's `payeeReference`. The party setting `PayrollEmployeePartyIdType`, which chose the number, is gone.
Lines already written keep their text. A `PayrollPayeeInvoiceItemDescription` of your own must not use `partySsn`, which is no longer
there.

A person who calls the payroll services of a pay period (`PayrollServices`, the approval of its invoices and its payments included) or
the year's wage and tax services (`PayrollDocumentServices`) works for the period's employer in People: they need a People read
permission, such as `PEOPLE_DIRECTORY_VIEW`, beside `PAYROLL_VIEW`, and `PAYROLL_EDIT` too for what changes the pay or its payments. With
`PAYROLL_VIEW` alone the period is not available to them.

## The message of a bank file has no foreign key to it (December 2026)

A `SystemMessage` that carries a bank file is queued in a transaction of its own while the sender holds the `PaymentMethodFile`, so
its relationship to the file is `one-nofk`. The table check never drops a key. A MySQL or MariaDB database made before the change still
has it, and sending a file there waits until the lock times out: drop it once, by hand. Find its name:

```sql
SELECT constraint_name FROM information_schema.key_column_usage
 WHERE table_schema = database() AND lower(table_name) = 'system_message'
   AND lower(referenced_table_name) = 'payment_method_file';
```

Then drop it, with the name found:

```sql
ALTER TABLE system_message DROP FOREIGN KEY <name>;
```

On PostgreSQL the key does no harm and may stay. A new database needs nothing.

## The task and event documents carry their organization and calendars: reindex them (December 2026)

The `MantleTask` and `MantleEvent` data documents (`data/15-seed-initial/InventoryAndWorkDocuments.xml`) have a new field,
`organizationPartyId`, and `MantleEvent` also the calendars that an event is in, by which a search in HOME finds the tasks and events
of a household. The changed shape makes the first start after the upgrade drop and recreate the stores of these two documents empty,
on the default Postgres search as on OpenSearch (`search store shape changed` or `search index shape changed ... must be
reindexed` in the log), and until they are indexed again no search finds a task or an event, at work either. After the first start, index both
once, as an administrator from Tools › Data › Documents › Index (feed `MantleSearch`), or by
`org.moqui.search.SearchServices.index#DataFeedDocuments` with `dataFeedId` `MantleSearch` and each `dataDocumentId`. A new database needs nothing.

## Depreciation years, and the last month of an asset (December 2026)

Some fixed assets post other amounts from the next month on. Months already posted stay as they are. A depreciation year now
runs between the anniversaries of the asset's expected end of life and is counted in months: twelve for each year, on whatever day of
the month a run is dated. These change:

- **The double declining balance**, for a life that ends in January or on one of the first two or the last few days of a month: the
  year's rate never went down, so each month posted the first year's amount and the asset was at its residual value long before its
  end. Each year now takes its own amount.
- **The sum of the years' digits**, for a life that ends on the first of a month (or on the second, in some years): the last month of
  each year took the next year's smaller amount, and the last month of all nothing. Each now takes its own year's.
- **A life given by the last day of its last year**, the day before an anniversary of the day acquired (acquired on Jan 1, ending on
  Dec 31): the last year is whole now. From Jan 1, 2027 to Dec 31, 2031 is five years, where it was four, so each month is smaller and
  the last year is depreciated too. To the last day of another month (Jul 1 to Jun 30) the years stay, and the last month is posted.
- **The sum of the years' digits after the end of life**: nothing is posted any more. An asset with a rest got negative months from a
  year after its end on. Straight line and double declining still go on after the end of life, but only while the asset's
  `yearBeginDepreciation` is below its cost less its residual value.
- **Months posted on another day than the month's last**, for a life that ends on a later day of the month than the runs are dated: a
  year could move a month late, or once more in the month acquired. A run of all assets
  (`calculateAndPost#AllFixedAssetDepreciations`) is dated the day before the month's last for an organization behind UTC. The year now
  moves with its own last month.
- **The last month in dollars, euros and other currencies of two decimals** takes the few cents that the rounding of the months before
  left, as in the other currencies.

**An asset in service whose year never moved** is put right by itself: when it has posted months of an earlier depreciation year
whose last month is not marked as one (`AssetDepreciation.isLastYearPeriod`), the year begins with what was posted before it, and the
next month posted stores that as `Asset.yearBeginDepreciation`. By the double declining balance its months become smaller. What it posted
too much before is not taken back, so it may still end early. An asset without posted months of an earlier year keeps the
`yearBeginDepreciation` it was given: check it for assets that were imported. A year whose last month was not posted moves when that
month is.

**An asset in service whose life ends on such a last day** goes on with the smaller months from the next one on. What it posted too
much before is not taken back, so its last months are smaller or it ends early, as it did before. A rest of up to a month of its
first year may stay, like the rests below.

**A depreciation run calculated before the upgrade** and not yet posted may have other amounts: calculate it again.

**What a person does:**

- *A rest that earlier months left* by the sum of the years' digits (the amounts missing in the years' last months) is not posted by
  itself. Disposing of the asset takes it into the gain or loss, and no longer waits for months that post nothing. If the asset stays in
  use, set its depreciation type to straight line at its end of life: the months after take this rest. A rest of a few cents stays until
  the disposal.
- *A rest from months never posted*, by any method, is mostly not posted after the last month: the years moved by their whole amounts, so
  `yearBeginDepreciation` is the whole cost less the residual value and straight line has nothing to take either. The same is so for an
  asset whose year moved in the month it was acquired, which stops a year early. Dispose of the asset, or correct it after its end of
  life: have an administrator set `yearBeginDepreciation` to the asset's `depreciation`, and the type to straight line
  (`update#Asset`). The months after take the rest in about a year.
- *A negative month already posted* lowered the asset's accumulated depreciation, so the asset has more left than it should. Look for
  rows of `AssetDepreciation` with a `monthlyDepreciation` below zero. A disposal takes that into the gain or loss too. To correct an asset that
  stays, reverse the transaction of each such row (`post#ReverseAcctgTrans`), then have an administrator add what these rows took off
  back to the asset's `depreciation` and set `yearBeginDepreciation` to the same amount (`update#Asset`).

## Shipping quotes include the store's label markup (December 2026)

A store that marks up its orders' shipping (`ProductStore.markupOrderShipLabels`) quoted some delivery options without the markup and then
charged them with it: those of a gateway asked for one method at a time, such as the local rates. The quote is now what the order is
charged, so customers of such a store see higher delivery prices at the checkout. The charges are the same as before. A caller of
`get#OrderShippingRatesBulk` or `get#StoreShippingOptions` that added the markup to these quotes itself stops doing so.

## BAI2 bank files in currencies without two decimals (December 2026)

An amount in a BAI2 file has no decimal point, and the currency of the account's record says how many of its digits are
decimals. Every amount was read as cents. In a bank account in yen or another currency without decimals the lines, balances and control
totals came out a hundredth of what they are (5,000 yen as 50.00), and in Kuwaiti dinars or another of three decimals ten times as much
(5.000 as 50.00). They are read by the currency now. A file whose currency is not the bank account's is refused, as an OFX file is
(`STATEMENT_FILE_INVALID`): if your bank's files are refused so, set the bank account's currency right. The upgrade corrects nothing that is stored:

- **The lines imported before** keep their wrong amounts. They keep their keys too (`fitId`, which begins with `B2`), so importing the file again
  adds no line and corrects none. Correct them before the first import on the new version, when every line of such an account
  (`mantle.account.method.PaymentMethodTrans`) whose `fitId` begins with `B2` is an old one. The right amount is the stored one times 100 without
  decimals and divided by 10 with three: set it once with `update#PaymentMethodTrans` (`transAmount`), and note which lines you have
  corrected. It refuses a line that a finished statement cleared: that one stays, so look through what it was agreed with.
- **Lines imported since the upgrade** have the same kind of key and the right amount already: leave them as they are. After such an import, a line with a
  `statementImportId` is an old one if that `StatementImport` has a `createdDate` before the upgrade. One without (from
  `import#BaiVersion2`) is old if its `lastUpdatedStamp` is before the upgrade; a later stamp may also be of an old line that was reconciled or
  corrected since, so compare its amount with the bank's file.
- **What was made from such a line**, a fee, interest or a receipt recorded from it, has the wrong amount as well and is corrected as any
  payment is.
- **The balances** of the account (`PaymentMethod.ledgerBalance` and `availableBalance`) are right again with the next newer file.
- **A file reviewed and not yet imported** keeps the amounts of its review: review it again instead of importing it.

## Depreciation, markups and tax in currencies without two decimals (December 2026)

In dollars, euros and other currencies of two decimals only a shipping charge marked up from an amount of more than two changes: the whole
charge is rounded now, no longer the percentage alone. (Their depreciation changes too, by the section on depreciation years above.)

**Depreciation.** A month's depreciation of a fixed asset has the digits of its cost's currency: whole yen, three decimals in dinars. The
months posted before stay as they are. The last month of an asset's life also takes what the rounding of its months left, in every
currency, so the asset ends at its residual value; that month may have a fraction of a yen from the months posted with decimals. A
larger rest, from months that were never posted, is not taken, and an asset whose last month is already posted keeps what it had left.

**Shipping markups.** A store's markup of a shipping charge has the digits of the charge's currency. Orders and labels from before keep what
they have. A caller of `get#ShipLabelMarkup` with a `baseAmount` passes its `currencyUomId`; without one `markedUpAmount` has two decimals.

**Tax, garnishments and claims.** The tax base of a line of an order without a store and a garnishment's limit have their currency's digits,
and an expense claim's approval request names its total with them. Orders taxed, pay runs and requests from before keep what they have.

## The Due filter of open items (December 2026)

The **Due** filter of the settlement workbench (`find#OpenItems`, `dueBucket`) goes by the rule of the overdue queues: an invoice is
**Overdue** also by an unpaid earlier instalment, or, with no due date, by its invoice day. Every other one is **Not overdue**, as every credit
is: an old credit was listed as overdue. With more than 5,000 invoices of the counterparty to check, the answer is `incomplete`.

## Ending a rule, a level or a policy with true (December 2026)

`store#Rule` of the bank rules, `store#Level`, and `store#Policy` and `store#Defaults` of customer credit take `ended`, and `store#Promise` takes
`cancel`, as true as well as `Y`. True was taken as not given, so the call was refused or saved a change instead of the end. Where a
service of yours sent it, look at what is still in effect, and end it.

## A shipped order by text, and which number a consent to texts is for (December 2026)

A customer can be told by text that an order shipped, beside the store's email. It is off until the store's organization has a
sending profile for text messages whose purpose is **Transactional**. **An organization that has a ready one already begins with
the upgrade**, and each text costs money: before you upgrade, set the profile's quiet hours and throttle, or its purpose to Promotional. One
with the purpose Promotional, or with none, sends no notices. Use another number than the system's (System, Voice, Fraud), which
sends the sign-in codes. A text goes only to a mobile number whose holder agreed to texts from the organization (a consent for
SMS). mr-moqui `docs/interfaces/SMS.md`, The system's texts, has the rest.

A consent for SMS that was recorded with a number now counts for that number only, for notices and campaigns alike. Until now it
let a text go to any number of the person. One recorded with no number counts for each of them, and a withdrawal for one number
still stops all texts. Where a person's number changed since, record a consent for the new one if they gave it. To find the
consents: in Tools, Data, `mantle.party.PartyConsent` with `purposeEnumId` `PcpSms` and `statusId` `PconGranted`, whose
`contactMechId` is no longer a current `PhoneMobile` of the party in `mantle.party.contact.PartyContactMech`. BOSS put a consent
recorded with no number chosen on the primary phone; it goes on the mobile phone now.

A campaign's text goes to the mobile phone too, before the primary phone, for a person with both whose membership of the list names no
number. It went to the one that was recorded first. So a person whose consent is for the primary phone is left out of campaigns (Needs
evidence) until one for the mobile phone is recorded. A text send that was prepared before the upgrade skips the people whose number
changes: prepare it again.

An email or a text whose sending profile has ended, or is not ready, at its first try is tried five times in about half an hour, and
then fails with the reason. Until now that first try ended in an error, and it was made again at each run until the profile was
ready, perhaps weeks later. This needs a status change that is seed data, and so does the check that a shipment is still
shipped when its text goes out after quiet hours. With the server stopped:

```
moqui load types=seed
```

`queue#NoticeText` of `mantle.party.MessageSmsServices` answers `NO_PROFILE` when the organization has no such profile, and
`SMS_UNAVAILABLE` when it has one that is not ready. It no longer asks for the system's number.

## A page tells a refusal in words (December 2026)

A refused form of BOSS or Marble, in the browser and in the terminal, showed the refusal's code before its words ("Error: STATUS_FLOW_MISSING:
A request does not move from ..."). It shows the words alone. REST, agents and their tools, the log and a script that catches the error have
the code as before.

A program of yours that posts to a page's transition and reads its JSON answer finds the codes in a new field, `reasonCodes` (a list), no longer in
`errors`, `validationErrors` and `messageInfos`. A screen of yours that looks for a code in `ec.web.savedErrors` tests it in the transition instead (mr-moqui
`docs/logic/Services.md`, A refusal's code in an answer).

## A work order runs where its routing's release says (December 2026)

An operation of a released work order may be scheduled at the work center of its routing's release, at an alternate of it, or
where it already is. Where the release named none, the work center in the routing's draft was taken, though nobody had
released it. Now the draft says nothing of an order. An operation without a work center is not on the schedule until a scheduler chooses
one, any of the organization's: **Reschedule** on the work order's Operations, or `schedule#ProductionOperation` with a `facilityId`
(`CENTER_REQUIRED` without one). One that was put on the draft's work center before the upgrade stays there.

- **The orders:** in Tools, Data, find `mantle.work.production.WorkEffortAndProduction` with `workCenterFacilityId` empty,
  `routingOperationWorkEffortId` not empty and `statusId` `WeApproved`. The Operations of each order say it too.
- **The routings:** a routing is released only when each of its operations has a work center or the new mark **Needs no work
  center** (`workCenterNotNeeded`), which is right for work a supplier does, or waiting. One with neither is refused at its next
  release, and the refusal names the operations. To find them before, find `mantle.work.method.WorkEffortAndMethod` with
  `purposeEnumId` `WepRoutingTask` and `workCenterFacilityId` empty, once with `workCenterNotNeeded` empty and once with `N` (an
  operation saved or imported since the upgrade). `parentWorkEffortId` is the routing. A row without it is an operation template, whose copies have neither. Give each the one or the other in its form in BOSS, or with
  `store#RoutingOperation` and `store#OperationTemplate` (`methodWorkCenterId` or `methodWorkCenterNotNeeded`), and release the routing. New
  orders take it from there, a released one with an amendment.
- **What is released stays:** no release and no order changes with the upgrade. A release from before says of an operation without a
  work center neither that it needs one nor that it needs none, and its orders still name the operation.
- **A release that waits for approval** is refused when it is approved, where an operation has neither. The request goes on
  waiting. The approver tells the engineer, who gives the operation a work center or the mark in its form (**Edit standards**; the lanes
  do not move while a release waits). That ends the request, and the engineer asks for the release again.
- **An amendment** to a release that has the mark, from one that had not, takes away the work center that the order's operation had, and
  its preview says so. Any other leaves the work center that a scheduler chose. Work that is started or done keeps its own.
- **An import** (`import#RoutingCsv`) takes the mark in a new column, `workCenterNotNeeded` (`Y` or `N`).

## The tenant subscription services are gone (December 2026)

`mantle.product.TenantSubscriptionServices` called tenant services that MR Moqui does not have. A `SubscriptionResource` of yours that
names one of them (`initServiceName`, `revokeAccessServiceName`, `restoreAccessServiceName`, `destroyServiceName`) needs a
service of your own, or none.

## Refunds of cancelled registrations (December 2026)

Once an event, or a date of a series, is called off before it began, a buyer may cancel online at any time and gets all of it back,
whatever the terms say. `cancel#Registration` and `change#Registrations` do the same when no `refundPercent` is named; an integration
that relies on the terms there has to name the percentage. A full refund is now what was paid less what was refunded of the payment
before: until now it was refused as more than is left, and waited for Accounting.

A refund that its provider declined for certain, or that was never sent, can be sent again (`send#RefundsAgain`), for a holder of
`MARKETING_EVENT_MANAGE`. `EventRegistration.refundTry` and `PaymentGatewayResponse.notSent` are new, and empty for what was before.
So a refund that failed before the upgrade can be sent again only if the provider's answer says that it was declined; the others stay
with Accounting, until Accounting refunds them by hand. Load the seed data for the new action `EraRefundAgain` and the new words of
`ErfFailed` ("Refund not confirmed").

A date of a series is called off for certain also when it was cancelled in the calendar with "this and following". The calendar keeps that
now (`WorkEffortRecurrence.cancelledRule` and `ruleBeforeCancel`, both new), until the rule of the series is changed again. A series that
was ended before the upgrade has none, so its later dates stay as they were: the terms count, and `cancel#EventRegistrations` takes such
a date only when it is named. Where they were cancelled, name each date there, or enter 100 as the refund.

An answer kept from a send that was not recorded (`PaymentGatewaySend`) is now the answer to a refund of a part of a payment only when it
has the same operation key. An integration that asks `refund#SinglePayment` again for such a refund has to use its first key. Without one
it goes by the amount, as before. Authorize.Net's HTTP 408 is now an answer that is not known, and is looked up.

A place that is cancelled while the capture of its payment was declined now asks for its refund: the approval is released with the last
place, or the place is refunded once the payment is captured. If the approval has expired, the place waits until Accounting has authorized
and captured the payment again or released it, or the last place is cancelled. One cancelled so before the upgrade stays as it is, with no
refund or "Nothing to refund": where its payment was captured since, refund it by hand.

## The registrations of a cancelled event (December 2026)

`cancel#EventOccurrence` still changes no registration. In a cancelled event, or a cancelled date of a recurring one,
`complete#Registration`, `start#RegistrationPayment` and `confirm#Registration` are now refused, its waitlist waits, and no ticket or
reminder goes out. A payment already under way, or an order Sales approves later, still confirms its place, which then counts as open.
`cancel#EventRegistrations` cancels what is open and refunds it in full, for a holder of `MARKETING_EVENT_MANAGE`. It takes a date that had
begun when it was cancelled only when that date is named, and leaves who was checked in to it. After the upgrade, Marketing's Home and Today show the
events cancelled before they began that still have open registrations. `EventRegistration.eventCancelled` is new, and empty for those
cancelled before.

`WorkEffortRecurrence.exdates` and `rrule` now have an audit log, which says when a date was cancelled. Of a date cancelled before the upgrade
the last change of its series stands in: one whose series was changed after the date began is taken only when it is named.

## Who confirms for a mailing list, and its two notices (December 2026)

Three settings of a list's subscription policy (`ContactListPolicy`) did nothing for the people whom staff add. Now they do:

- `confirmationRequired`, where no value and a list with no policy count as on: staff accept nobody. `request#Subscriptions`, `preview#AudienceImport`,
  `apply#AudienceImport`, `merge#Lists`, `subscribe#ContactListParty` and `add#ContactListParty` are refused with `CONFIRMATION_REQUIRED` for another person.
  Set it to N on each list for which staff, or an integration of yours, accept with evidence. Who is accepted already stays so.
- `confirmEmailTemplateId`: the people whom staff add to such a list get this message, with a link that works for seven days. Without it, or without a
  ready sending profile for transactional email or a published site with the Marketing app, they wait and get nothing, and the list says why. Who waited
  before the upgrade is not asked by it: a marketer asks one with `ask#Subscription`, or adds them again.
- `noticeEmailTemplateId` and `unsubscribeNoticeEmailTemplateId`: a template chosen before the upgrade is sent from now on, to who joins and to who
  leaves. Clear it where that is not wanted.

`end#ContactListParty`, and with it `leave#ContactList` and `remove#ContactListParty`, now records the withdrawal from a Marketing list
(`PartyConsent`), as an unsubscribe does, so nobody asks who left that way. `join#ContactList` by the person themselves takes it back,
also as a request to join a private list.

The messages of an import, a merge or any request for more than one person wait for the job `run_MessageDeliveries`: 200 messages a run, every two
minutes, within the hourly limit and quiet hours of the sending profile. Load the seed data for the new source
`MdsrcSubscriptionNotice`. `SubscriptionRequest.askCode` is new, and empty for the requests before.

## A work item's status goes along its own flow (December 2026)

A status of a work item (a task of a project or of none, not a production run's, a work order's or a shipment's) changes only by a move that
its own status flow has: its `statusFlowId`, else that of its type in its project (`WorkTypeFlow`), else its project's, else Default. Before, `update#Task`, `update#WorkEffort`, REST and a
write of the entity took a move that any flow had, so an item of the Development flow could go from In Planning to Complete.

- A write by a user is refused with `STATUS_FLOW` and the message `set#TaskStatus` gives. A data load with no user passes.
- `get#TaskStatusFlow` answers only the moves the user may make: one kept for a permission is left out for who does not hold it. From a status
  that the flow does not have, or an open one that no move leaves, it answers the open statuses of the flow, but those that a kept move
  leads to, where it answered none; `update#Task` and `set#TaskStatus` make each of them.
- An integration that sends a status an item may not go to gets a 400. Move the item step by step, or give the project a flow with the move.
- A flow with a `WorkFlow` row is the projects' own (WorkEffortDevelopment is). Other work (a project itself, a run, a work order) does not make a
  move that only such flows have, unless its record names the flow. A flow of a component of yours opens its moves to it as before once its
  `StatusFlow` row has the component's name in `managedBy`; one with none is the instance's own, and opens them only to work that names it.
- A move with rows in `WorkFlowMoveRole` is made by a holder of one of the roles on the project or the item, by the project's managers and by an
  administrator of Projects. The commit keyword and merge requests have the rights of who pushed, merged or opened.
- A word in a commit (`Fixes PROJ-12`) completes an item only for who pushed it and may change the item: a member of one project
  of a shared repository no longer completes another project's. `WstKeywordComplete` N, on the project or its organization, now turns the words off, in
  merge requests too. A commit acts once on an item, also after a rebase, and a revert not at all. Who pushed is told of what was not done on
  the topic `CommitCommandRefused`, and of the time that a push logged on `CommitTimeLogged`. `move#TaskFromCommit` takes the place of `complete#TaskFromCommit`, and only git events call it.
- `Fixes PROJ-12, PROJ-13` completes both items; only the first was. A word counts right before the item, not across a full stop. An organization
  may have words and statuses of its own (`WorkCommitWord`); without them the nine forms of Fix, Close and Resolve complete an item as before.
- A person gives a project (`statusFlowId`), a type of it (`store#ProjectTypeFlows`) or an item a flow that projects take: Default or one with
  a `WorkFlow` row that has not ended; an item's is given by a manager of its project. Marble shows a project's own status along Default, and
  its flow as that of its tasks.
- A person makes a task (`create#Task`, `create#SimpleTask`) in one of the first statuses of its flow (`StatusFlowItem.isInitial`), or in any open
  one when none is marked: a task is not made Complete by REST or a form any more. One given no status gets the flow's first.
- A flow with a `WorkFlow` row may have rules of fields (`WorkFieldRule`, but for the roles of `WorkFieldRuleRole`; `WorkFieldRules.js`): a field, a custom
  one too, is required or read only in a status and for a type. No flow has any until one is added in Projects › Settings › Workflows. A write by a user
  that they refuse gets a 400 with the field's name from `update#Task`, `set#TaskStatus`, `create#Task`, `clone#WorkEffort`, the services of a task's
  people, labels and plan items, and `FIELD_RULE` from the entity. A service of your own that writes a value it works out runs the write in `settled`.
- Where the flow an item has, or would get, keeps a move for a role or has rules of fields, only a manager of the project changes its type, its project or its own
  flow once work on it has begun (`STATUS_FLOW`), and only a manager makes someone its reporter or owner when that is the role, or one that a rule leaves out. An
  import leaves such a row and names it.
- `clone#WorkEffort` starts a task's copy in the first status of its flow when none is given, and a person gives it a first one.
- A task made from a request or an email has no flow of its own any more: it follows its type's or its project's.
- Who makes a restricted or confidential task of a project (`create#Task`), or one whose flow keeps a move for the reporter, is its
  reporter.

## Organization filters: people, pay and rates (December 2026)

A user held to their organizations finds, in lists, reports, searches and by REST, people's records (employment and its pay, leave,
time clock, checklists, reviews, learning, recruiting, payroll) only with a right to read them (`PEOPLE_HR_VIEW`, `PAYROLL_VIEW`,
`PEOPLE_RECRUIT_VIEW` or `PEOPLE_DEVELOP_VIEW`) or to edit them, and only of the employers they work for. An administrator with an organization
chosen finds that employer's. The People pages already showed them so, and what a person, a line manager, an approver or an
interviewer does there is as before: those pages decide by name who may see and change what.

- What is known of a person (their skills, qualifications, resumes and position classes) is found by their employers, also after the
  employment has ended. That of a person nobody employs is found by a user held to no organization only.
- An advance, a published shift, an issued payslip, and a person's skills, qualifications and resume are found by the person they
  are of too. An expense claim is found as its bill is.
- A confidential case (`PeopleCase`) is found by who handles them (`PEOPLE_CASE_HANDLE`), in their organizations. The People grants
  (`MANTLE_HR_ORG`) hold employments, skills and cases to the employers now, as they did the rest.
- A pay grade or a payroll calculation with no organization is every employer's, as before. So is a payroll adjustment
  (`PayrollAdjustment`, a statutory tax for one) of no organization and no employment: all find it, and a user held to their
  organizations does not change it. The older pay calculation (`PayrollServices`) reads what it needs past the filters for an
  employment the user finds, so no adjustment is left out.
- A rate (`RateAmount`) is found in its organization, or that of its project; one of neither is found by all. What a person is paid
  (`RaprVendor` with a person) is found with `PAYROLL_VIEW` at their employer when they are or were an employee, and with
  `TIME_ENTRY_RATE` when they never were. Rates shows a leaver's the same way but for one thing: a rate that begins after the
  employment, as a contractor, is of `TIME_ENTRY_RATE` there. One that was in effect during it stays payroll's, so end it and add
  another for the contractor. Time is priced and billed with the rate that
  applies, whoever enters or bills it. Asked by a person or by REST, `get#TimeEntryAmount` answers what the worker is paid
  (`RaprVendor`, its default) and `find#RateAmount` and `find#TimeEntryRateAmount` a person's worker rate, also one named by their
  employment, only for who reads that person's pay (an employee's `PAYROLL_VIEW` at their employer, a contractor's
  `TIME_ENTRY_RATE`), and what a client pays only for who manages money (`TIME_ENTRY_RATE`). `get#TimeEntryRate` leaves the worker's rates out of its answer otherwise.
  `get#TimeEntryAmount` reads the stored entry then, not one
  given as `timeEntry`.
- A job application is found by who sees the recruiting alone (`PEOPLE_RECRUIT_VIEW`).
- A page, report or integration of your own that reads these records as a user with none of these rights finds none. Give its
  group the right, or read them in a service that checks the user first.

Load the same two files as for the next section, once for both.

## Organization filters: settings, marketing, messages, plans and facilities (December 2026)

A user held to their organizations finds, in lists, reports, searches and by REST, only their organizations' records of these
kinds, as the pages already showed them: approval, booking, maintenance, warehouse, project, product and sales settings;
campaigns, automations, lead captures and tracking; forms, their invitations and submissions; message templates, sending
profiles and deliveries; supplier scorecards; budget commitments; planning runs; and asset book events. An administrator with an
organization chosen finds that one's. A facility's settings, people, printers, products, putaway rules and work centers are
found as the facility is (`filter-through`), with nothing to load for that.

- **A record with no organization is nobody's**: only a user held to no organization finds it. Look for such rows of your own first: a
  badge (`PartyBadge`), a tracking code (`TrackingCode`) or a message template made without one is no longer found by its users. A
  scan of a badge of another organization, or of none, answers that there is no such badge.
- A sales pipeline and a tax rate with no organization are every organization's, as before: all find them, and only a user held to
  no organization changes them. So is a block of an address (`MessageSuppression`), which `MESSAGE_SUPPRESSION_REVIEW` changes.
- A message sent for no organization, such as a forum's, is found in Message Deliveries by a user held to no organization only.
- Job applications are found by who sees the recruiting (`PEOPLE_RECRUIT_VIEW`), in their organizations.

The filters are initial data (`data/15-seed-initial/OrganizationFilters.xml`), which a seed load leaves out; those of the People set
are seed data. On a database made before, load both with the server stopped:

```
moqui load types=seed
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/OrganizationFilters.xml
```

The second writes the rows of the filter sets as shipped, so redo a deployment's own changes to those sets afterwards. Until it is
loaded these records are found as before. With MR BOSS load its Projects file too (mr-boss `docs/Upgrading.md`).

## Organization filters: the parts of agreements, plans and requirements (December 2026)

A user held to their organizations finds these parts of a record as they find the record, and changes them so, in lists, reports,
searches and by REST: the items, parties and terms of an agreement; the measures and evidence of a supplier's evaluation; the
limits of a purchase approval policy; the facilities, times and suggestions of supply plans; the parties, lines, supply and work of
a requirement; an order's recurrence; the groups an invitation proposes; the steps of an account's lifecycle operation; and who
verified an imported file. The entity says by which record (`filter-through`), so nothing has to be loaded for that.

- A link of two agreements (`AgreementAssoc`) is found by who finds both.
- A scan of a badge (`PartyBadgeScan`) is found with the badge, or with the facility it was scanned at.
- An agreement's term with no agreement, a suggestion with no planning run and a supply line with no requirement are nobody's:
  only a user held to no organization finds them. Mantle writes none.
- A component's own service that writes one of these for a record its user does not find is refused. Check the user, then write it
  with authorization off for that one call.

## Organization filters: the parts of money, shipments and stock (December 2026)

A user held to their organizations finds the parts of a record as they find the record, and changes them so: the entries of a
transaction, the bank account or card of a payment method, the steps of an approval, the items and packages of a shipment, the
locations of a facility, the serial numbers and maintenance of an asset, and the like. The entity says by which record
(`filter-through` on the relationship), so nothing has to be loaded for that. New filters in
`data/15-seed-initial/OrganizationFilters.xml`, initial data, which a seed load leaves out:

- `PaymentMethod`: another internal organization's own bank accounts and cards are not found. Those of customers, suppliers and
  employees are, as the party is.
- `PaymentGateway`: a payment gateway only other organizations use is not found. One in no use yet is.
- `EdiInterchange`, `ProductStandardCost`, `InspectionTemplate` and `QualityInspection`: by their organization, an inspection by
  its facility too.
- `Shipment`: one sent to or from a facility of the user's organizations is found too, so a warehouse receives and ships for
  another organization, with its items and packages. The orders, returns and invoices behind it stay their organization's: the
  shipment's services read them for the work (the stock received is its buyer's, at the order's cost; the order is completed and
  billed) and show no amounts. Who packed or received is the drafter of the invoices this makes, so an organization that does
  not allow self-approval asks another approver, and is named in the change reason of the order's, the invoice's and the
  shipment's status.
- `MANTLE_ACTIVE_ORG_F`, `_AST` and `_CNTR`: with an organization chosen, an administrator finds that organization's facilities,
  stock and containers, and third parties' facilities. With none chosen they find every organization's, as before.

On a database made before, load the file with the server stopped:

```
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/OrganizationFilters.xml
```

It writes the rows of the filter sets as shipped, so redo a deployment's own changes to those sets afterwards. Until it is
loaded, the records these filters are on, and their parts, are found as before. With MR Marble load its groups' file as well
(mr-marble `docs/Upgrading.md`).

## A line sold or bought in another unit is billed in that unit (December 2026)

An order line whose unit is not the product's stock unit (a box of four of a product stocked by the piece) is shipped,
reserved and received in stock units, and now billed, matched, credited and costed in the line's unit: two boxes at 5.00 are
billed 10.00, where the shipment's invoice billed eight at 5.00. A line in the stock unit, or in a unit with no
`UomConversion` to it, changes nothing.

Records made before are not changed. A database may have such records when it has lines with `OrderItem.quantityUomId` set,
not the product's `amountUomId`, and a conversion between them. The examples are of two boxes of four at 5.00, with 8 as the
quantity of the old billing link. Do the steps for a line in the order given here, an invoice before the credit of its
return. The services are run by an administrator (Tools, Service Run).

**An invoice made from a shipment** has the stock quantity at the line's price: 40.00, not 10.00. Its order line counts as
billed beyond what was ordered, so a later shipment of the line bills nothing.

- In an open period, in this order:
  1. Cancel all of the line's old invoices with `mantle.account.InvoiceServices.cancel#Invoice`. While one of them stands,
     the line counts as billed: a shipment that is billed too early bills nothing or too little, with no error.
  2. Bill each shipment of the line, also one that billed nothing, with `create#SalesShipmentInvoices` (a supplier's:
     `create#PurchaseShipmentInvoices`) and its `shipmentId`. Two boxes in one shipment make an invoice of 10.00.
  3. Check that the order's invoices come to the order's total, or, of an order shipped in part, to that part's. If they come
     to less, do step 2 again for each shipment.

  A change that a person made on an invoice (a price, a discount, a line) is lost when it is cancelled: note it first, and make
  it again on the new one. A payment that was applied is unapplied by the cancel: apply it to the new invoice, and refund or
  keep on account what is left of it.
- In a closed period do not cancel: the invoice is cancelled, but its reversal stays unposted, also when the period is opened
  again. The same goes for an invoice that must stand as it was sent. Credit the difference, 30.00, with
  `create#InvoiceCreditMemo` (`linkToOriginal`, `allocateToLines`). Do not bill the shipment again after a credit: nothing is
  made, as the line still counts as billed. For the same reason a later shipment of the line needs an invoice written by
  hand, put on the shipment with `apply#InvoiceToShipment`.

**A credit of a return** has the stock quantity at the line's price: 20.00 for one box, not 5.00.

- Where the organization settles its returns (`returnSettlementRequired`), cancel it (in an open period) and settle the return
  again: 5.00.
- Where returns are responded to on receipt, no step makes it again. Cancel it (in an open period) and credit 5.00 with
  `create#InvoiceCreditMemo` on the invoice that stands.
- If it was used or refunded, or its period is closed, a person decides whether to invoice the customer for the difference,
  15.00, by hand.
- A return made after the upgrade credits 5.00 for a box, whatever the old invoice says.

**An asset received on a purchase line** has the price of a box as the cost of each piece.

- `mantle.product.AssetServices.update#AssetAcquireCost` with the `assetId` and the cost of one piece, to four decimals,
  posts its receipt, issues and count variances again. It keeps no reason.
- `mantle.ledger.AssetBookServices.repair#ProductAcquireCost` (`ACCOUNTING_ADMIN`) does the same and keeps the reason, but it
  gives all of the organization's stock of the product, or of a facility, one cost. Use it only when all of that stock was
  bought at that cost.
- Both refuse an asset with a posting in a closed period, and change nothing. What is left of its stock is brought to the right
  cost in the open period with a revaluation: `preview#Revaluation` and `post#Revaluation` of `AssetBookServices`, from an
  approved standard cost of one piece. The organization needs its `inventoryRevaluationEnabled` switch on and an account of
  the type `GatInventoryRevaluation`. It revalues all of the organization's stock of the product (or of a facility), and what
  was issued stays posted at the old cost: a person posts that difference by hand, or leaves it.
- `mantle.ledger.AssetBookServices.repair#AcquireCost` is for fixed assets and refuses stock.

**A reservation of an open order** is for the line's quantity, two pieces for two boxes.
`mantle.product.AssetServices.reserve#AssetForOrderItem` with `resetReservations` reserves all eight, less what is packed
already, and says what is not available. It does nothing for a completed order, which needs nothing.

## A case workflow is one that this component keeps (December 2026)

`save#ServiceDefaults`, `save#ServiceRequestType`, `save#CaseWorkflow` and `save#CaseStatusMapping` take only a case workflow: a `StatusFlow` of type
Request whose `managedBy` is mr-mantle, as `save#CaseWorkflow` makes it. Any other flow gets `WORKFLOW_UNKNOWN`. No data has to change:

- A workflow made before `managedBy` was there is known by its moves or labels (`CaseTransition`, `CaseStatusMapping`), and gets its `managedBy` with
  its next move.
- A policy or a request type that names any other flow of requests keeps it, and may be saved with it. Its cases go on as before: the default
  workflow's labels and moves, of which the engine allows those that the flow has. Customer Service's Status categories says so, and does not
  change the flow.

## A support case's internal notes (December 2026)

The internal notes and messages of a support case (a request with a `CaseProfile`) are read only by the people who may open the case
and those who handle it, wherever else its request shows (the owner's decisions of December 2026): its timeline
(`get#RecordTimeline`), a message's page and link (`get#RecordLinkInfo`), a party's messages, a project's activity
(`get#ProjectActivity`), the search, the notices of a mention and to followers, and answering, linking, changing or deleting one.
Everybody still reads their own notes, the messages they take part in and the posts of a mailbox they read
(`mantle/request/CaseNotes.js`).

- **Who may open a case** is the rule of the app that has its page, registered as a `ServiceRegister` row of the new type
  `SupportCaseAccess`, a service of the interface `mantle.request.SupportCaseServices.check#CaseAccess`. MR BOSS registers Customer
  Service's. With none registered it is who holds a support permission (`SUPPORT_CASE_EDIT`, `SUPPORT_CASE_MANAGE` or
  `SUPPORT_POLICY_EDIT`) and may work the case by its organization, queue and assignee. A component with a case page of its own registers
  its rule the same way.
- **Who handles a case** reads its notes without a support permission: a current member of the service team of its queue, and the person
  it is assigned to now. In a restricted queue (`SqvRestricted`) the assignment is not enough, only the team reads them. Once the case is
  moved to another queue or assigned to somebody else, or the membership ends, it is as for any colleague. This is for reading the
  notes, and for the notices of them; opening, changing and answering the case need what they needed. Look at who is in your service
  teams: each member reads the internal notes of the team's cases in every app that shows the request.
- **The search** (`MantleRequest`, `MantleTask`) no longer has the text of these notes, for anyone: a case is found by its name,
  description, parties and what was said with the customer, and a task that such a note is also filed on by its other text. Index the
  requests and the tasks again once after the start, to take the earlier text out:
  `org.moqui.search.SearchServices.index#DataFeedDocuments` with `dataFeedId` `MantleSearch` and `dataDocumentId` `MantleRequest`,
  then with `dataDocumentId` `MantleTask`.
  Until that has run, a search can still find them by the text of the earlier notes.
- **Received mail** on a case from an address of no known party counts as said with the customer, so a colleague reads it too.
- **A queue that has ended** keeps its cases: its organization's service managers (`SUPPORT_CASE_MANAGE` or `SUPPORT_POLICY_EDIT`) open
  them, find them and move them to another queue, and their assignees as before. The cases of a restricted queue stay closed to
  everyone but their assignee, in every list, search, store and count, until the queue is current again.

The type is seed data: `moqui load types=seed`, with the server stopped. The task's search document is initial data, which a seed load
leaves out:

```sh
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/InventoryAndWorkDocuments.xml
```

## A second person for a payment above an amount (December 2026)

An organization may set an amount above which a single outgoing payment is delivered only once another person approved it (the owner's
decision of December 2026): `AccountingPolicy.paymentApprovalAmount`, in its base currency, set with a reason beside the write-off
tolerance (`store#OrganizationSwitches`; Marble's Accounting Preference, BOSS's Accounting Preferences) by who may change those.
Raising or removing an amount that is set also needs `ACCOUNTING_SELF_APPROVAL` (`APPROVAL_AMOUNT_PERMISSION`), which `ADMIN` holds
and no BOSS bundle does; a first or a lower amount does not. Several payments to one payee on a day are not added up in 0.1.0. **It is
off until an amount is set**, so nothing changes with the upgrade; 0 asks it of every payment. The table check adds the field. The
approval's kind is seed data and its notification topic and BOSS's grants are initial data, so before an amount is set on a database
made before, load them with the server stopped:

```
moqui load types=seed
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/Accounting.xml
```

and with MR BOSS its `data/BossAccountingSetupData.xml` and `data/BossSetupOperationGrantsData.xml` the same way.

Once it is set, whatever delivers such a payment without its approval is refused (`APPROVAL_REQUIRED`), a system administrator and a
REST client too: keep it promised, ask with `request#PaymentApproval` and have a holder of `PAYMENT_RUN_APPROVE` who neither made nor
changed it call `approve#Payment`. A refund above the amount stays promised, asked for, and is delivered by `deliver#RefundPayment`. What
the amount does not cover is in [AccountingImplementation](AccountingImplementation.md) (Payment approval).

## A customer's invoice is sent for approval (December 2026)

A customer's draft that another person approves is sent to who may approve it (`request#InvoiceApproval`). The topic of that notice,
`InvoiceApproval`, is initial data. On a database made before it, the notice has no title and opens nothing until the topic is loaded, with
the server stopped:

```
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/Accounting.xml
```

and with MR BOSS its `data/BossAccountingSetupData.xml` after it, which has the notice's link. Mantle's file writes its accounting
topics, its accounting jobs and the payment reminder's email as shipped, so redo a deployment's own changes to them afterwards.

## Who asked for a quote's approval hears the decision (December 2026)

A refused quote, and one with nothing left to approve, is told to who asked and to the quote's owner. The topic of that notice,
`SalesQuoteDecision`, is initial data. On a database made before it, load it with the server stopped:

```
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/Notifications.xml
```

and with MR BOSS its `data/BossSetupSalesData.xml` after it, which has the notice's link. Mantle's file writes its topics, its email
templates (calendar, project, invoice and statement) and the job end_LostRuns as shipped, so redo a deployment's own changes to them
afterwards.

## A person's orders by REST follow the discount rule (December 2026)

An order that a person writes with `PUT /rest/s1/mantle/orders` (`OrderBulkServices.store#Order`), new or revised, is judged by the
seller's approval rules as one typed on the screens (the owner's decision of December 2026): the unit prices it gives are entered
prices, so one below the discount limit makes the order wait for an approval. A price that is the calculated one, and a revised line
that keeps its price, are judged as they were. A product at a price of zero is a free line: the call is refused
(`FREE_LINE_DENIED`) unless the person is a sales approver (`SALES_APPROVE`) or, with the seller's approval of sales orders on, one of
its rules judges the line.

**Which calls count as a person's:** every call of the service by a signed-in user, with a password, a login key or another credential,
whatever the client. Not a person's are the call of an account that is the `receiveUserId` of a message connection
(`SystemMessageRemote`), which is a partner's own integration account, and an order that a Mantle service reads out of a message (EDI):
their prices stay the external order's and go on as before. So before upgrading look which accounts your integrations use for it: an
account of their own that no connection names yet is named as the `receiveUserId` of its partner's connection. Name one account for
each partner, and never the account of a person who also enters orders.

## A sales order is placed once its products are priced (December 2026)

A product with no price set goes on a sales order as before, at no price, and its price may be entered after it. A person's placing
or approval of the order (Sales, the order desk, Marble, or `place#Order`, `approve#Order` and `change#OrderPartsStatus` by REST)
then asks for it: with a product line that nobody priced it is refused (`FREE_LINE_DENIED: Line 02 (PRODUCT) has no price; ...`),
unless the user is a sales approver (`SALES_APPROVE`) or an approval rule of the seller judges the line (a free line or price floor
rule; a discount rule has no price to hold such a line against). Orders placed by a Mantle
service (the store's checkout, a sales channel, EDI, a return's replacement) go on as before. The lines of a channel's and an EDI
order now say `external` as their `priceSource`, and a return's replacement `replacement`.

## A part of a case goes to another team's queue (December 2026)

An agent who may split a case (`split#Case`), or follow one up (`create#FollowUpCase`, which takes a `requestCategoryId` now), may put
the new case in any current service queue of the case's organization, also one whose team they are not in, a restricted one too (the
owner's decision of December 2026). Who may split or follow up the first case, and who may move or assign a whole case, is as before.
The queue's team is told by the queue's rules. The agent sees the new case only if the queue's rule lets them: both services answer
`canOpen` and `queueName`, and a page opens the new case only with `canOpen`. In `get#CaseLineage` a relation has `canOpen` as well, and
`otherName` and `otherStatusText` are empty for a case the user does not see; `otherQueueName` names its queue.

A follow-up into a queue that does not take the earlier case's type needs one of the queue's types: `create#FollowUpCase` takes
`requestTypeEnumId`, and refuses with `TYPE_REQUIRED` (no type), `TYPE_NOT_OFFERED` or `TYPE_UNAVAILABLE`. It took the queue's first
type before. A follow-up made for a customer's reply still takes a type of the queue by itself, but never a warranty claim's or a
people case's. `split#Case` takes no `assigneePartyId` for a queue the user does not work (`ASSIGNEE_UNAVAILABLE`): its rules assign
the case.

## A purchase request's assignee (December 2026)

An organization's purchase request is given its assignee, and its other parties, by its requester (who filed it, or is one of its
parties) or a holder of `PURCHASE_ORDER_EDIT` everywhere (the owner's decision of December 2026). Marble asked this before; now
`RequestServices.replace#RequestParty`, `update#Request` (`assignToPartyId`, `customerPartyId`), and by REST `update#` and
`end#RequestPartyPeriod` (`requests/{requestId}/parties/{requestPartyId}`) do too, in place of the project team's or
`PROJECT_MANAGE`'s right. The assignee may change until the request is closed, another party until it is approved. A request of
another type is as before. A page of a component offers the assignee by `PurchaseRequests.js` `mayAssign`, and asks `requirePeople`
(now `RequestPartyPeriods.js` `requireChange`, for every type) before it ends one itself.

## An order's issued files are kept, and more changes are audited (December 2026)

An order's confirmation, issued quote and purchase order, applied change, a supplier's quote, acknowledgement and delivery report and
accepted service work are files its own services store (`order/OrderFiles.js` names their types). A person no longer adds a file as one
of these types (`CONTENT_TYPE_RESERVED`) nor replaces, retypes or removes one (`CONTENT_KEPT`), in `create#`, `update#` and
`save#OrderContent...`, on the entity and in BOSS's files of a record; its description may change. A file of the type that a person added
before stays, and is kept too. The order's confirmation that the customer, staff and a resend get is the newest one generated for the
order that is still as it was stored; one that is not is left out, with a warning in the log, and a confirmation is made again. A copy
of an order (`clone#Order`) has none of these files.

These changes now write audit rows: an own bank account's routing and account number and bank-assigned identifiers changed in place (the
account number encrypted, also in the audit log), a `RateAmount`'s amount, currency, unit and dates, and the person of a user account
(`UserAccount.partyId`). Nothing is to do.

## A public site belongs to an organization (December 2026)

`PublicSite` has a new field, `ownerPartyId`, which the table check adds: the internal organization that answers for the site.
A holder of `PUBLIC_SITE_OPERATE` who is limited to some organizations operates only the sites those own; one who is limited to
none (a system administrator) operates every site, as before. The Owners named in a site's members keep that one site, whatever
organization they are of, and nothing changes for its members and visitors. **A site without an owner organization is
administered only by its Owners and by an operator limited to none**, so give each existing site its organization before the
operators of one organization work in it: in PASS, Sites, the site, Owner organization, or with
`mantle.public.SiteServices.update#Site` (`input: {siteId, ownerOrganizationId, expectedRevision}`), as an operator limited
to none.

`create#Site` takes `ownerOrganizationId`; without it the site is the caller's active organization's, and with neither it is
refused. A mount's new target has to be of an organization the operator is of, a mailbox is bound by who operates its
organization's sites, and a support channel's forum route takes a site of the queue's organization, or of an organization above
it (`PrtOrgRollup`) for a user who operates that one's sites (a route that has another keeps it). When a site gets another owner
organization, the routes of its forum into the queues of organizations that are neither the new owner nor under it end, and the
answer (`endedRouteCount`) and the site's page say how many; make new ones for its queues in Customer Service, Channels. The cases
filed before stay the former organization's, open ones too: its agents go on with them, and answer in the forum only where they
moderate it. In the same way the agents of a queue that takes in the forum of a site above their organization work its cases there,
and answer in the forum only as its moderators. Who moderates a topic and does not find its case sees that there is one, without its
name and status.

A site that is not published is Not Found to everyone but its Owners and moderators, its operators, the internal staff of its
organization and the internal members of its mailboxes, who work in them through Comms before the site is published. An
internal person with a role in one of its Smithy groups or repositories opens the site, and in Smithy what the role is on. A site
taken offline is the same: people from outside do not reach it, on its pages or in git, whatever their role. The staff of
another internal organization no longer open it, so give each site its organization before its staff prepare it.

The organization filters find a site and its settings the same way (`MANTLE_USER_ORG_PublicSite`, `MANTLE_ACTIVE_ORG_PublicSite`
and those for `PublicSiteApp`, which also find a mount by the organization it serves). Load them before the new version starts:

```
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/OrganizationFilters.xml
```

## Organization filters: what a product and a category have is found as they are (December 2026)

Under the organization filters a user finds the identifications, associations, contents, parties, features, categories, dimensions,
meters, maintenance, subscription resources and ledger accounts of a product, the identifications, contents, feature groups and place in
the tree of a category, the items of a bill of materials and the rules and parties of a price list when they find the product, category,
bill or list: one of their own organizations' or a shared one. Before, a find of these records by itself was not limited, so a list,
look-up or REST call of them no longer has those of a product only another organization has, and writes to such rows are refused. An
interaction of features without a product is everybody's.

What a production run makes keeps its parts, an ordered product the other party's item id, an invoice item and an asset the ledger
accounts of their product, and equipment the maintenance plans and meters of its model, whichever organization has the product. A kit on
an order or a shipment is opened for a user who finds the kit. A production run is made for, and work gets, products the user finds.

The marks of the entities need nothing loaded. A find they limit is not read from the entity cache: a deployment's own page that reads
these records with `cache="true"` for many products, each found under the user's filters before, can read them with `disable-authz="true"`.

## Organization filters: contact books, labels and followers are their user's (December 2026)

Under the organization filters a user finds their own personal contact books, and of the shared books those that a current share opens
to them or to one of their groups, of their organizations or of none. The groups, members and shares of a book are found with it. The
labels put on an internal message are found by who put them on, and a row that says who follows a record (`RecordFollower`) by that
user. Before, a find of these records by itself was limited to shared books of the user's organizations or not at all.

The Contacts pages, CardDAV, the inbox, and the followers of a record's page work as before: their services check, then read. A list,
look-up, report or screen of a deployment's own that reads these entities with the user's authorization shows less, also to an
administrator held to an organization: a book must be shared with them.

The filters are initial data. On a database made before, load their file with the server stopped, and redo a deployment's own changes to
those sets afterwards (MR Marble's set includes these):

```
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/OrganizationFilters.xml
```

## Organization filters: what a party has is found as the party is (December 2026)

Under the organization filters a user finds the name, contact links, classifications, content, dimensions, map points, settings,
identifications and facility group links of a party when they find the party: one of their own organizations', a shared one or the
user's own, whichever organization has it. The
decision that two parties are no duplicates is found when both are. The parts of another person's personal contact are found by nobody
but who has it. Before, a find of these records by itself was not limited. What changes for people:

- A list, look-up or REST call of one of these entities no longer has the rows of a party that belongs only to an organization the user
  does not work for, and writes to such rows are refused.
- Tax and government numbers of a party (`PartyIdentification`: every type but GLN, D-U-N-S and D-U-N-S+4, customer and vendor numbers,
  a deployment's own types too) are found and written by the party itself and by who has `ACCOUNTING_VIEW`, `ACCOUNTING_ADMIN`,
  `TAX_STATEMENT_EDIT`, `PAYROLL_VIEW`, `PAYROLL_EDIT`, `PEOPLE_HR_VIEW` or `PEOPLE_HR_EDIT`.
- Orders brought in in bulk with a customer's number match a customer the user finds; for a number only another organization's customer has
  they make a new customer.
- `create#PeriodWageAndTaxRecords`, which chooses each employee's wage form by whether they have a tax number, needs one of the same
  permissions.

A document keeps the name and address of its party (orders, shipments, invoices, facilities, transactions, comments), whichever
organization has the party; so does the customer's classification in Marble's order, shipment and picklist lists. `PartyRole`,
`PartyRelationship` and `PartyRelationshipSetting` have no filter: whose a record is gets decided by them. A relationship's row also has its comment and the kind of relation (`relationshipName`), so give direct access to these entities
(REST, a list of an entity) only to who may read them for every organization.

The marks of the entities need nothing loaded. The filters of the numbers and of the user's own party are initial data; on a
database made before, load their file with the server stopped, and redo a deployment's own changes to those sets afterwards (MR Marble's set includes these):

```
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/OrganizationFilters.xml
```

A deployment's own view that joins `Person` or `Organization` to a document as an optional member shows an empty name where the user does
not find the party. To keep the name, mark the member `filter-through` with the document's member. For a user whose own party is of
an organization they do not work for, the filters on `Party` read `partyId` beside `ownerPartyId`: a deployment's own view with a `Party`
member aliases both (`<alias entity-alias="PTY" name="ptyPartyId" field="partyId" default-select="false" is-pk="false"/>`), or that user
finds nothing in it; the log names the missing alias. `is-pk="false"` keeps the alias out of the view's key, which a find of one row
and a display of a record by its key go by.

## Organization filters: which ones hold some records only, and a party's files (December 2026)

`EntityFilter` has a new field, `someRecordsOnly`, which the table check adds. It is `Y` on the filters that limit some kinds of an
entity's records only (`NoteWriter`, `NoteOrder` and `9P` of `MANTLE_USER_ORG` and `MANTLE_ACTIVE_ORG`), so that a data
document is not taken as limited to the user's organizations because of one of them. `MANTLE_PRIVATE_CONTACT` also has a new filter,
`MANTLE_PRIVATE_PCNT`, by which a party's payment signatures and employment papers are listed for who may read them.

A seed load brings the `NoteWriter` rows only; the others are initial data. On a database made before, load their file too, with
the server stopped:

```
moqui load types=seed
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/OrganizationFilters.xml
```

Until then reports that list messages, contacts or parties are offered as before to a user limited to their organizations, and the lists of
a party's files are not filtered. The file writes the rows of the filter sets as shipped, so redo a deployment's own changes to those
sets afterwards. With MR Marble load its groups' file as well (mr-marble `docs/Upgrading.md`).

## Who sees, changes and brings in people (December 2026)

Rules that change what some people can do from the day of the upgrade. No data has to change.

- HR of a former employer no longer reads the private data of a person whom another internal organization employs now; the
  record of the ended employment stays with it.
- A person known only by a job application (no other role, no relationship, no account) is found by the recruiters and the
  interview panel of the application alone, in every look-up and in Contacts.
- A party's classifications and identifications are changed by who may change the party.
- Where there are several internal organizations, making a member or a staff account of a person none of the operator's
  organizations knows (by a relationship, an application or an owner) needs `ADMIN_IDENTITY_GLOBAL`. A staff invitation sent
  before for such a person is refused when it is accepted, and says so: the permission's holder adds the person.
- A member whom staff suspended or ended on a site loses its Smithy projects too, until staff reinstate them.
- Who drafted or changed an offer of employment, or planned or changed a position, does not decide its approval. With two HR
  officers only, give the approval rule `selfApprovalAllowed` or assign the step to somebody else. An approved purchase
  request line whose description, maximum amount or an emptied field changes is asked again.
- A contact whose relationship to a customer or supplier ends loses their access to its records on the public sites, and gets
  it again by an invitation.

## Accounts, invitations, approvals and generic writes (December 2026)

- On their own account a person changes their name, locale, time zone, currency, username and email address
  (`update#PartyUserAccount`). The account's person (`partyId`), its end date and the rest take `ADMIN_IDENTITY_MANAGE`.
- When an administrator disables an account, revokes its access or gives it another email address, the open staff and site
  invitations to it end. Whoever still wants the person sends a new one. A person who changes their own address keeps them.
- A separation tells whoever may act on the leaver's account, the members of `ADMIN` too when it is an administrator's or the
  organization has no identity operator. An operator who may not act on that account is no longer told. The HR officer reads
  beside the separation that access is still open and whom it waits for.
- A separation lists what the person owns as steps of its operation that wait for a new owner, as a disable does, once the app
  names its lookup in `mantle@leaver-resources-service` (BOSS does; empty, nothing is listed). A separation of the last 90 days
  recorded before the upgrade is looked up by the next run of the daily job `apply_EmploymentDueAssignments`, and its
  operation goes back to Needs attention when something waits, which its operators are told. Schedules and alerts of the
  person pause then too, once their access is ended.
- A new kind of lifecycle operation, the hand-over (`UlkHandOver`), lists one organization's own things of a person and changes
  nothing of the account. The daily job makes one for a fixed term that ended while the person works on for another internal
  organization, and one for a third organization that owns something of a person who left all of them; that organization's
  identity operators are told once. The first run after the upgrade looks at the terms and separations of the last 90 days, and
  makes an operation and a notice only where something waits; of older ones nothing is made. `Employment.resourcesReadDate`
  (new) says when a term was looked at. The employee's HR reads the kinds of what waits beside the employment
  (`resourcesWaitText` of `get#Employee360`). An app's own `mantle@leaver-resources-service` answers the new
  `otherOrganizationIdList`; without it no third organization is told of what the one asked may not hand on.
- A calendar handed to a new owner (`transfer#CalendarOwner`) loses its publish link. The new owner makes a new one.
- What waits for a new owner when a person leaves (`find#OwnedCalendars`, `service/mantle/work/CalendarOwners.js`) has their
  personal calendars too that are shared with somebody else who can sign in, but for the default one; a calendar of the kind
  `CalkShared` that nobody else has a share of waits no more. The new owner reads all of the events, also those private to the
  people on them. A calendar handed on is a shared one from then on (`CalkShared`), so it never
  becomes the new owner's main calendar or working hours. The calendar of the leaver's own working hours waits for nobody any more
  unless it is shared, and a colleague's own calendar that the leaver managed stays the colleague's. The operation of a
  separation of the last 90 days gets such a calendar with the next run of the daily job. For a person who left before, or whose
  account was disabled in Admin, set `Calendar.ownerPartyId` to the new owner's party and `calendarKindEnumId` to `CalkShared`.
- A disable asked for in Admin is looked at again by the daily job: one with a date on it, and each one while something waits in it,
  up to 90 days after its date. What is not theirs to hand on any more ends as skipped (`NOT_THEIRS`), which it does too when its
  hand-over fails; before, such a step stayed failed. The first run after the upgrade looks at the dated disables of the last 90
  days, and may add steps and tell the identity operators. A restore ends what waits in the account's disables as skipped
  (`RESTORED`).
- A lookup of the owned-resource contract (`org.moqui.admin.IdentityServices.define#OwnedResourceLookup`) answers `ofPerson: true`
  for what belongs to the person and not to the account. When one of a person's two accounts is disabled that stays with them. An
  app's own lookup without it has its things wait, as before.
- `CalendarLinks.merge` answers `{count, others}`, no number.
- The publish links of a person's calendars end when the person's account is closed for good: disabled, or past its end date
  (`service/mantle/work/CalendarLinks.js`). Those of accounts closed before the upgrade open nothing from then on. A lock after
  failed sign-ins ends none, and neither does the closing of one of two accounts. The link of an organization's calendar goes
  on. For a link that people outside still need, make one on a calendar that an organization owns. An app that reads
  `CalendarShare.publishToken` itself asks `CalendarLinks.js` `read` instead.
- A merge of two parties (`merge#Parties`) gives the kept one what the merged one's accounts need to go on: its calendars and
  those shared with it by party, the work it owns (`WorkEffort.ownerPartyId`: the events it organizes, its tasks) with its labels,
  and its changes of employment. A queue's fallback and team, an assignment rule's team, the team that follows up on feedback, a maintenance
  team's default assignee and who is responsible for a request category follow too. Where both have working hours of their own,
  the kept one's count. A merge done before the upgrade left all of these where they were:
  - The calendars are those whose owner party has a `mergedToPartyId`, which names the party to set as `Calendar.ownerPartyId`.
    Set it: until then a publish link of such a calendar does not end with the person's account, whatever the rule above says.
    Where such a calendar is a `CalkResource` one and the kept party has one of its own that was made later, set
    `calendarKindEnumId` to `CalkShared` with it, or it becomes the kept party's working hours.
  - An event that a merged person organized has them as `WorkEffort.ownerPartyId` still, and nobody can change it as its
    organizer. Set that field in the same way, of their tasks too, and `WorkEffortCategory.ownerPartyId`,
    `CalendarShare.partyId` and `EmploymentChange.partyId`. Leave the working hours (`WetAvailable`) of a party whose kept one has
    its own.
  - Choose the fallback and the team of a queue, and the other settings named here, again on their pages.
- A merge of two people also gives the kept one what the merged one has as an employee, a manager, an approver or a payee
  (`service/mantle/humanres/PeopleMerge.js`), and `check#PartyMerge` refuses two who cannot be one, with a code of its own:
  `EMPLOYMENT_OVERLAP`, `PAY_RUN_OPEN`, `PAYSLIP_PERIOD`, `RATE_CONFLICT`, `TAX_DETAILS_CONFLICT`, `PAY_ACCOUNT_CONFLICT`,
  `TIMESHEET_CONFLICT`, `PEOPLE_LINE_CONFLICT`, `APPROVAL_RULE_CONFLICT` and `TRAINING_CONFLICT`. Of any two parties it now
  refuses `PAYMENT_RUN_OPEN` (an approved payment run pays the one to be merged), `DEPARTMENT_PARTY` and `PAYEE_INVALID` (an
  employer would be its own payee). An app that merges parties itself shows the text of the refusal.
- Who may merge people changes. A party that is or was an employee is merged into another by HR of each of its employers
  (`PEOPLE_HR_VIEW` and `PEOPLE_HR_EDIT`), and a payee of what is held back from pay by payroll of each employer that pays it
  (`PAYROLL_CONFIGURE`), neither with a need for `CONTACT_ADMIN`. Anyone else, a contact administrator and a Sales manager too,
  is refused with `PEOPLE_RIGHTS`; they go on merging everybody else, a mere contact into an employee too, where a conflict of the
  two people's records is told to HR alone and to them as `PEOPLE_RIGHTS`. `check#PartyMerge` answers `admittedBy` `people` for HR and
  payroll. Where a user account is one of the two, an account administrator is needed as before. The system's own merges and those
  of an app that turns authorization off are not asked. Give a contact administrator who merged employees until now the
  permissions of HR, or leave those merges to HR.
- `TimeEntry` has two new fields that a merge alone writes, on the hours of days on which the other person was employed, so that
  each hour is paid as it was before: `partyRelationshipId`, the employment that an hour is of, and `isOutsideEmployment`, `Y` for
  what somebody did in no employment (it is on a worker's bill, or for an employer that does not employ the kept person). Payroll
  reads both, and the time services take neither. Another person on the entry clears them, and a day on which that employment is
  not open clears the first, whatever writes the entry.
- `create#RateAmount` refuses the pay rate of an employee with several employers in its time that names none
  (`ORGANIZATION_REQUIRED`), where the user sets the pay of more than one of them; of only one it takes that one. Pass
  `organizationPartyId`. The rate of somebody with one employer is every organization's, as before.
- What a step of a request remembers of an approval rule for one person (`ApprovalPolicy.subjectPartyId`) no longer says for whom, so that it holds after
  a merge. A request that waits at the upgrade and was asked under such a rule before asks that rule's approver again, also where they
  had approved it. Decide these requests before the upgrade, or tell their approvers.
- With a cutoff, `prepare#Inputs` goes by when a week was approved (the audit log of its status) and by when a day of attendance
  was corrected or last recorded, no longer by when the row changed last. A row with none of these still goes by its last change.
- A merge done before the upgrade moved the employments of a person and left the rest. To find it:
  - The merged people are the parties with a `mergedToPartyId`. The entities and fields to look in are the table `MOVED` of
    `PeopleMerge.js`; look in `PartySkill`, `WorkEffortReminder`, `Employee` and `TimeEntry` by `partyId` too, and in
    `TimeEntry` by `clientPartyId` and `vendorPartyId`, in `Timesheet` by `clientPartyId`, and in
    `FormInvitation` by `partyId` and `contactPartyId`, there only in the rows with no `formPublicationId`: the link mailed for
    one that has it opens only for the party it was mailed to. One of them in SQL:
    `select a.* from employment_assignment a join party p on p.party_id = a.party_id where p.merged_to_party_id is not null`.
  - Where the kept person was employed too, first write whose employment the hours and the pay rates are of, while their `partyId`
    still tells the two people apart; payroll cannot tell it afterwards. The employments of the merged person are the
    `partyRelationshipId` of the `EmploymentAssignment` rows that still name them.
    - Time entries of the days on which both were employed: set `partyRelationshipId`, on those of the merged person to their
      employment and on those of the kept person to theirs. Entries of a day on which their person had no employment and the other
      had one: set `isOutsideEmployment` to `Y` where they are on a worker's bill or for an employer that does not employ the
      other. Write it with the new `partyId` in one write, or in SQL, as a change of the person alone clears both.
    - Pay rates (`RateAmount` with `ratePurposeEnumId` `RaprVendor`) with no `workEffortId` and no `organizationPartyId`: set the
      employer as `organizationPartyId`, where the two worked for different ones.
  - Set the field to the `mergedToPartyId`, and follow it further where that party was merged too. Change no amount and no date.
    Begin with `EmploymentAssignment` (`partyId` and `managerPartyId`), which most People pages read, and
    `PersonnelRecordHold`: until it is set, the purges do not see the hold for the kept person.
  - The tables with the party in their key (`PartySkill`, `WorkEffortReminder`, `Employee`) take a new row for the kept party and
    lose the old one. Where the kept party has a row, first fill its empty fields from the old one. Ask the person about a tax
    field of `Employee` that differs. Of a skill keep the level that was evaluated before one that was declared, then the later
    one.
  - Of two timesheets of one week that are both open, move the entries of one to the other and delete the empty one. Where one is
    submitted or approved and the other is open with time on it, submit the open one or return the other first: an entry counts as
    approved by its week, so never move one to a week that is submitted or approved. Two that are submitted or approved stay two.
  - A pay input keeps the person and the week of each time entry it took. For the entries you change, change both in
    `PayrollInputSource.recordRevision` too (`recordEntityName` `mantle.work.time.TimeEntry`, `recordId` the entry), which ends
    with `|<party>|<timesheet>`. Otherwise a paid hour looks changed since it was paid.
  - Choose who takes confidential cases (`PeopleCaseIntake`) again in People's preferences where a merged person was named.
  - Do it while no pay run of theirs is approved or being paid. Calculate a run in preparation again afterwards, and prepare
    the inputs of its time again. A request that waits for approval has to be asked for again when the `lastUpdatedStamp` of its
    record changes, as it does unless you write it in SQL.
- `run#Vendor1099Statements` makes one statement a year for a party, and none for the rest once there is one. It now names among
  its `failures` a party that was paid more than its statement reports (`STATEMENT_INCOMPLETE`), as after a merge or a later
  payment; until now it was among those skipped. Where one of two duplicates has the year's statement and the other was paid too, delete the statement
  if it was not exported and run the year again after the merge: one statement then has the payments of both. If it was exported,
  run the year for the other before the merge, with a threshold (`amountThreshold`) no higher than what they were paid.
- An approval of a merge request names the commit its reviewer read: `expectedHeadCommitId` of the code and Smithy services,
  `commit_id` of Smithy's Forgejo API (422 without it).
- Tools › Data › Load, an entity sync, the generic REST, the entity tools and an ETL no longer write the tables that carry a
  right (`generic-access` on the entity: invitations, approvals, calendar and contact book shares, badges and the like): their
  services do. `moqui load` and a component's own data are not concerned.

## Searches and amounts (December 2026)

`search#Universal` (Mantle's REST `search`, BOSS's Commons Search) and `search#MantleFiltered` (Marble's search) follow the user's
reads of amounts:

- An order's `grandTotal` and `currencyUomId` are in a result for a reader of that side's amounts (`PRICE_VIEW`,
  `RECEIVABLE_VIEW` or `ACCOUNTING_VIEW` for a sale; a purchaser, an approver of purchases, `SUPPLIER_PRICE_VIEW` or
  `ACCOUNTING_VIEW` for a purchase), and for one Sales or Commerce opens the order to.
- A search by an amount that names its field (`grandTotal:`, `invoiceTotal:`, `unpaidTotal:`) finds an order or an invoice of a
  side whose amounts the user reads; `prices.price:` finds a product for a reader of both sales and supplier prices. A plain
  number among the words finds a record by its amount only for a reader of both sides: a reader of one side, such as Marble's
  Sell group or a receivables clerk, names the field (`grandTotal:24000`). Other searches find what they found before.
- `search#Party`, the product lookups and the sales and stock reports read the shipped documents (`MantleParty`,
  `MantleProduct` and the reports' own). A site that set another in a screen (`searchPartyDocType`, `searchProductDocType`) or
  passed one to them now gets the shipped one, with no message.

An integration that reads totals from the search signs in as a user with these permissions. The index is not changed.

## Imports of contacts, time and work items: at most 1,000 columns (December 2026)

A file of contacts, time entries or work items is refused with more than 1,000 columns, beside the limits it had on its size and rows. A
contact file's groups keep the first 255 characters of a name. No data has to change.

## The test carrier answers nothing on a production instance (December 2026)

On an instance whose `instance@purpose` is `production` the test carrier (`TEST_SHIPPING`,
`mantle.shipment.carrier.TestGatewayServices`) is refused, as the test payment gateways are: a store whose delivery rates
come from it shows "Delivery options cannot be read now" at checkout, and the warehouse gets no rate, label or tracking from
it (the log says `TEST_GATEWAY_PRODUCTION`). Connect the store to a real carrier's gateway. A public demo sets
`mantle@allow-test-gateways` to `true` (`MoquiConf.xml`), which allows the test payment gateways too: they approve without a
charge, so never on a store that sells.

## Entity filters hold writes: what a user may create (December 2026)

The filters of a user's grant now hold their writes as they hold their lists, as the conf's `write-filters` says (mr-moqui
`docs/dev/Practices-App-Dev.md`, Entity filters hold writes too). `EntityFilter` has a new field, `writeMap`, which the table
check adds: the rows a user may create that a filter which lists their rows by id cannot name yet. It is on these filters, all
of them initial data, which a seed load leaves out:

- `data/15-seed-initial/AreaFilters.xml`: maintenance procedures (`MA_MAINTENANCE_WorkEffort`), project work
  (`MA_PROJECT_STAFF_WorkEffort`), and sales opportunities and orders (`MA_SALES_SalesOpportunity`, `MA_SALES_OrderHeader`,
  `MA_SALES_OrderPart`, `MA_SALES_OrderItem`, `MA_SALES_OrderPartParty`);
- `data/15-seed-initial/OrganizationFilters.xml`: requests (`MANTLE_USER_ORG_Request`), posting operations
  (`MANTLE_USER_ORG_PostingOperation`, `MANTLE_ACTIVE_ORG_PostingOperation`) and facilities (`MANTLE_USER_ORG_F`,
  `MANTLE_STOCK_FACILITY_F`).

On a database made before, load both files with the server stopped:

```
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/AreaFilters.xml
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/OrganizationFilters.xml
```

They write the rows of the filter sets as shipped, so redo a deployment's own changes to those sets afterwards. Without them
each such record a user of a filtered grant makes is refused, as `write-filters` is `refuse` by default: load them before the
new version starts. This holds for MR BOSS's and MR Marble's users alike, since both apps' grants carry these filters.

What a person sees when a write is refused, the line the log has for it, and how to let such writes go on
(`write-filters="log"`, or `off`, and a restart) are in mr-moqui `docs/Run-Deploy.md`, Upgrading. A filter of the installation's
own that lists records by their ids needs a `writeMap` too, or no user under it can make such a record.

An accepted staff invitation and an author's change to a maintenance procedure that an earlier version left unstored for
such a user are not made good: the invitation still shows as open, and the procedure is changed again.

## Mail to a list that does not name it waits for a moderator (December 2026)

A message to a mailing list whose To and Cc name no address of the list is held for the list's moderators, with a new
review reason, `FrrMailUnaddressed` (`entity/forum/ForumEntities.xml`), and `ForumHeldMail` has a new field,
`notAddressed`, which the table check adds. On a site that takes list mail load the seed data once, or such a message fails
and stays to be retried (Mail settings):

```
moqui load types=seed
```

Save each other address a list is written to (an old one, an alias the gateway forwards) as an address of the list. To
post such mail as before, set `mantle@forum-inbound-addressed-only` to `false` (mr-pass `docs/Deployment.md`, Mailing
lists).

## The sales invoice document carries payrollOrigin: reindex it (Big-Reviews1 D-1, December 2026)

The `MantleSalesInvoice` data document (`data/15-seed-initial/SalesDocumentsAndReports.xml`) has a new field,
`payrollOrigin`, which the invoice datasets `mantle-sales-invoices` and `mantle-sales-invoices-due` filter on. The
changed shape makes the first start after the upgrade drop and recreate that document's store empty, on the default
Postgres search as on OpenSearch (`search store shape changed` or `search index shape changed ... must be reindexed` in
the log), and until it is indexed again the sales summaries (`SalesReportServices`), the sales invoice search and the
invoice datasets find no invoice. After the first start, index the document once, as an administrator from Tools ›
Data › Documents › Index (feed `MantleSales`, document `MantleSalesInvoice`), or by
`org.moqui.search.SearchServices.index#DataFeedDocuments` with `dataFeedId` `MantleSales` and `dataDocumentId`
`MantleSalesInvoice`. A new database needs nothing.

## A calendar names the People holidays it follows (Big-Reviews1 3.8, December 2026)

`mantle.work.calendar.Calendar` has a new field, `holidayCategoryId`: the People holiday calendar (a `WcatHoliday`
`WorkEffortCategory`) whose holidays business time on the calendar stops on, beside the organization's own. The table
check adds the column on start, empty in every row, and an empty one runs as before: a support team's case clocks and a
work center's production calendar stop on the organization's holidays only. Nothing is to do. To have a calendar follow
People's holidays, name its holiday calendar in Customer Service's Agent teams (a team's Holidays) or Manufacturing's
Work calendars settings, or through `mantle.work.CalendarServices.store#CalendarHolidays`.

## One lookup of a unit conversion (Big-Reviews1 3.9, December 2026)

Exchange rates (`Currencies.js`), prices, costs, methods, segment dimensions and an order line's stock factor now find the
`UomConversion` in effect through the framework's `get#UomConversionFactor`. Nothing is to do, and nothing changes where a
pair of units has one row in effect. Three cases answer differently:

- **A tie goes to the greater id.** Of two rows of a pair that start at the same moment, the one with the greater
  `uomConversionId` is read everywhere; before, some readers took whichever the database returned first.
- **A direct exchange rate with no factor no longer falls through.** A row from one currency to another in effect with
  an empty `conversionFactor` now means no rate (`RATE_MISSING`), where the inverse pair's rate was taken before.
- **An order line's unit with an offset no longer falls back.** When the row in effect from the line's unit to the
  product's stock unit has an offset, the stock factor is 1 (not converted), where the opposite pair's row was tried
  before. A zero offset now counts as none.

## Lines round to their currency's digits (Big-Reviews1 3.6, December 2026)

An order's and an invoice's lines, an invoice's GL item entries, the order lines an invoice bills, return amounts and
promotion discounts now round half up to the digits of their currency (`ec.l10n.roundCurrency`: its `Uom`'s
`fractionDigits`, else ISO 4217's), where they rounded to two in every currency. In USD, EUR and every other currency of
two digits nothing changes, and nothing is to do.

In a currency of three digits (KWD, BHD, JOD, OMR, TND) or none (JPY, KRW), records made before differ:

- **A posted invoice keeps its total.** Its lines were rounded and posted at two digits; an invoice whose posted
  receivable or payable (the posting's control entries, in the invoice's currency even when the posting was converted to
  the organization's base currency) is the two-digit sum of its lines, and not the currency's, keeps rounding its lines to two
  (`service/mantle/account/InvoiceRounding.js`), so a payment applied later still settles its posted receivable or
  payable. An invoice imported from Moqui Java is such an invoice: Java's `get#InvoiceTotal` rounded its lines and total to
  two digits, and the import copies its total (`java-invoices`) and its posting (`java-payments`, the settlement transactions) as they are. An invoice reverted and posted again
  rounds by its currency from then on; run `mantle.account.InvoiceServices.calculate#MissingInvoiceTotals` with
  `calculateAll` after that.
- **An unposted invoice moves.** An invoice not yet posted totals its lines by the currency at its next change; one with a
  payment already applied at its two-digit total is then left a few fils or yen unpaid. An organization with no accounting
  preference never posts, so all of its invoices are such, and the review below does not list them.
- **An order is not posted, so it moves.** Its stored part totals and grand total are of two-digit lines; the next change
  of one of its lines totals them by the currency, and its payments, made for the old total, may then be a few fils or
  yen off. `java-orders` imports Java's orders at two-digit lines too.

`mantle.ledger.CurrencyServices.find#PrecisionReviewRecords` (finance administration of every organization) lists, in
each currency whose digits are not two, the invoices with a posting (stored, recomputed and posted totals, the digits their
lines keep) and the orders whose stored total is not their lines' total. Run it after the upgrade; review an order it
names before changing its lines, and settle a difference against its payment by hand.

## Adjustments, time in one line and project billing round as the invoice does (Big-Reviews1 3.6, December 2026)

These amounts now round as the lines of the invoice do. Nothing stored is changed. In every currency, USD too:

- **An adjustment is posted at the amount the invoice's total counts.** Its quantity times its amount was posted unrounded, so 3 at 0.335
  put 1.005 in the receivable and 1.01 in the invoice's total. An adjustment of quantity 0 is posted nowhere; it was posted as one of
  quantity 1, while the total counted nothing. An adjustment posted before keeps its entries until
  `mantle.ledger.InvoiceAutoPostServices.repost#InvoiceAdjustment` is run for it.
- **Time billed in one line, for all or for each worker, adds rounded entries.** Each entry is rounded and then added, as the unbilled list of
  projects and the invoice's time detail add them; the unrounded amounts were added before, so a new invoice can differ by a cent or more
  from what one of the same time came to. The approved time to bill by project and worker (`find#ApprovedTimeBilling`, Accounting's billing
  queue) adds them so too.
- **The two payments of a 50/50 split are halves in the order's currency.** An amount given as `101` was split into 51 and 50, not 50.50 twice.
- **A project's order line counts its selected amount**, in its estimate and its milestones' shares, as the order does.
- **A milestone's share already billed counts at what its invoice line says**, also after that line is edited, so a share billed before keeps
  its amount and the rest of its order line can still be shared.

In a currency of three digits or none, milestone shares, the project estimate, unbilled time, an invoice's time detail and the deposits,
withdrawals and adjustments of a financial account round to its digits, where they rounded to two. The movements a financial account
has keep their amounts.

## Data model review changes (December 2026)

The data model review's December changes (mr-moqui `plans/archive/Data-Model-Review.md`, Steps 4 to 6) give dated associations
a period ID, keep each organization's book of a shared invoice or payment, split orders by seller, and move record
files and notes to `RecordContent` and communication events. They change keys and move facts between tables. A
development, test or demo database made before them is cleaned and loaded again (decision R28); there are no
in-place steps. A Java Moqui database is converted by the offline import sets, in the order and with the review
reasons of [The Java import sets](https://github.com/moqui/mr-moqui/blob/master/docs/tools/Database.md#the-java-import-sets).

## ProductStoreProduct: dated store publication (Commerce P3, November 2026)

`mantle.product.store.ProductStoreProduct` is now effective dated: `fromDate` joined its key (store, product,
fromDate). An older database keeps the old key (store, product) and gains a nullable `fromDate`. Reads still work, since a
row with no date counts as open. But a second row for the same product in a store fails on the old key: a withdrawal
followed by a new publication, a scheduled publication, or a change to the storefront details. That second row is
refused with the database's duplicate-key error.

Check the key first. A table with no rows, or one already on the new key, needs nothing:

```sql
SELECT kcu.column_name FROM information_schema.table_constraints tc
  JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name
   AND kcu.table_schema = tc.table_schema AND kcu.table_name = tc.table_name
 WHERE tc.constraint_type = 'PRIMARY KEY' AND lower(tc.table_name) = 'product_store_product';
```

To rebuild, stop the server and take a backup ([Upgrading](https://github.com/moqui/mr-moqui/blob/master/docs/Run-Deploy.md#upgrading)
step 1). Then start the new build once, so the table check adds the new columns, and stop it again. Each row gets a
start date. Rows from before the change were published all along, so any date before the first order will do; the one below
is January 1, 2000. Then put the key on the three fields:

PostgreSQL (names in lower case; the constraint name is the one the query above found, usually
`product_store_product_pkey`):

```sql
BEGIN;
UPDATE product_store_product SET from_date = TIMESTAMP '2000-01-01 00:00:00' WHERE from_date IS NULL;
ALTER TABLE product_store_product DROP CONSTRAINT product_store_product_pkey;
ALTER TABLE product_store_product ADD PRIMARY KEY (product_store_id, product_id, from_date);
COMMIT;
```

MySQL (names as the database has them; the table changes are not transactional, so the backup is the rollback):

```sql
UPDATE PRODUCT_STORE_PRODUCT SET FROM_DATE = '2000-01-01 00:00:00' WHERE FROM_DATE IS NULL;
ALTER TABLE PRODUCT_STORE_PRODUCT DROP PRIMARY KEY, ADD PRIMARY KEY (PRODUCT_STORE_ID, PRODUCT_ID, FROM_DATE);
```

Start the server. The query above should list the three columns. Publishing, withdrawing and publishing a product again
in Commerce's Assortment should now work.

## PublicSitePage: pages by mount and route (Commerce P4, November 2026)

`mantle.public.PublicSitePage` is now keyed by a sequenced `sitePageId`, so a site has pages beyond its Forum roles: a
page of a Shop mount by route and locale, with its role (the Forum's guidelines and about, or a policy role) optional and
unique within the site when set (the `PASS_PAGE_ROLE` index). An older database keeps the old key (site, role) and gains a
nullable `site_page_id`. The Forum's guidelines and about pages still read, but a new binding fails: the Forum's first
publication of a page needs the new key, and Commerce's pages, which have no role, cannot be stored at all.

Check the key first. A table with no rows still needs the key changed, so check it on any database made before November
2026:

```sql
SELECT kcu.column_name FROM information_schema.table_constraints tc
  JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name
   AND kcu.table_schema = tc.table_schema AND kcu.table_name = tc.table_name
 WHERE tc.constraint_type = 'PRIMARY KEY' AND lower(tc.table_name) = 'public_site_page';
```

When it lists `site_id` and `page_role`, stop the server and take a backup, start the new build once so the table check
adds the new columns, and stop it again. Each row gets a key made of its site and role (an id of at most 40 characters;
the sequence gives new pages numeric ids, so these never collide), and the key moves to it. The role becomes optional and
unique within its site:

The table check may have made the `PASS_PAGE_ROLE` index already (the old key kept site and role unique), so each step
below makes it only when it is missing.

PostgreSQL (the constraint name is the one the query above found, usually `public_site_page_pkey`; `IF NOT EXISTS` skips
an index the table check made):

```sql
BEGIN;
UPDATE public_site_page SET site_page_id = left(site_id || '_' || page_role, 40) WHERE site_page_id IS NULL;
ALTER TABLE public_site_page DROP CONSTRAINT public_site_page_pkey;
ALTER TABLE public_site_page ALTER COLUMN page_role DROP NOT NULL;
ALTER TABLE public_site_page ADD PRIMARY KEY (site_page_id);
CREATE UNIQUE INDEX IF NOT EXISTS pass_page_role ON public_site_page (site_id, page_role);
COMMIT;
```

MySQL (names as the database has them; the table changes are not transactional, so the backup is the rollback):

```sql
UPDATE PUBLIC_SITE_PAGE SET SITE_PAGE_ID = LEFT(CONCAT(SITE_ID, '_', PAGE_ROLE), 40) WHERE SITE_PAGE_ID IS NULL;
ALTER TABLE PUBLIC_SITE_PAGE DROP PRIMARY KEY, MODIFY PAGE_ROLE VARCHAR(40) NULL, ADD PRIMARY KEY (SITE_PAGE_ID);
SELECT INDEX_NAME FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE() AND UPPER(TABLE_NAME) = 'PUBLIC_SITE_PAGE' AND UPPER(INDEX_NAME) = 'PASS_PAGE_ROLE';
```

MySQL has no `IF NOT EXISTS` for an index: only when that last query lists nothing, make it:

```sql
CREATE UNIQUE INDEX PASS_PAGE_ROLE ON PUBLIC_SITE_PAGE (SITE_ID, PAGE_ROLE);
```

Start the server. The query above should list `site_page_id` alone, and the Forum's guidelines and about pages read as
before. No shipped data file has PublicSitePage rows; a data file of your own that names one by site and role still loads
once its rows carry a `sitePageId`.

## ZZW_RETAIL's public page address (Shop P3, November 2026; demo data only)

The demo wiki space `ZZW_RETAIL` (`data/30-demo/30Store.xml`) no longer points at PopRestStore's `/popc` pages: its
`publicPageUrl` is the demo Shop site's article page (`https://shop.zizi.localhost/support/CustomerArticle?wikiPageId=...`),
its `publicAttachmentUrl` is empty (PASS serves no wiki file), and the `/pcontact` screen path alias is gone. Data files
load only into a new database, so a demo database made before keeps the old values. Nothing breaks: Knowledge.js links an
article to the organization's Support mount when a published site has one, whatever the space says. To match a new
database, stop the server (screen path aliases are cached), update the space and end the alias, and start it again:

```sql
UPDATE wiki_space SET public_page_url = 'https://shop.zizi.localhost/support/CustomerArticle?wikiPageId=${wikiPageId}',
       public_attachment_url = NULL WHERE wiki_space_id = 'ZZW_RETAIL';
UPDATE screen_path_alias SET thru_date = CURRENT_TIMESTAMP WHERE alias_path = '/pcontact' AND thru_date IS NULL;
```

(MySQL: the same statements with the table and column names in upper case.)

## ProductStoreProduct's changeReason: the reason is on the audit rows (framework follow-up, November 2026)

The framework now records a `<field>_changeReason` passed to an entity-auto `create#` on that field's audit row, as it
did for `update#` (Commerce F63). Store publication writes its reason only there: a new or ended `ProductStoreProduct`
row no longer fills its own `changeReason` field. The column stays, with the reasons of rows written before, and nothing
reads it; no data change is needed.

## Maintenance (November 2026)

The Maintenance app (mr-boss `plan/impl-maintenance.md`) adds tables, which the table check makes, and seed rows, which a
database made before or during its build lacks. Without them its screens fail in ways that look like bugs: an
equipment-fault stop is refused (`REASON_INVALID`, no `RurEquipmentFault`), and so is Manufacturing's offline change of a
work center (no `RurOffline`). A new database needs nothing.

Stop the server and take a backup ([Upgrading](https://github.com/moqui/mr-moqui/blob/master/docs/Run-Deploy.md#upgrading)
step 1). Load the maintenance seed data (`data/10-seed/Maintenance.xml`): the lookups and
status flow, the outage and blackout reasons, the mail intake action, the procedure flow, the equipment import target, the
projected calendars, and the topic and Admin registrations of the generation job.

```sh
moqui load types=seed
```

Then the initial files, in this order: the permissions, the generation job (seeded paused, so a resumed job is not paused
again by a later seed load), BOSS's groups, grants, bundles and registrations, and the three report datasets with their
feed:

```sh
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/Operations.xml
moqui load location=runtime/components/addon/mr-boss/data/BossSetupMaintenanceData.xml
moqui load location=runtime/components/addon/mr-boss/data/BossMaintenanceReportData.xml
```

These three files contain initial data: loading one again puts back its rows as shipped, over what the deployment has changed since
(a resumed job paused again, a group's changed grant). On a database made during the build, load only the files it lacks,
or the rows it lacks by hand. The last phases, dispatch (P8) and customer repair (P12), added rows to
`10-seed/Maintenance.xml` (loaded again by `types=seed`) and to `BossSetupMaintenanceData` (Teams' grant to planners and
supervisors among them), so a database made before them takes those rows too. mr-boss `BossSetupData02Projects.xml` also gained
`maintenance` in the client deny patterns of `BOSS_PROJECTS_INTERNAL` (Maintenance P1), and the `RequestTriage` topic's
link opens Maintenance's RequestDetail for a maintenance request (Maintenance P4; before it the planners' triage notice
opens Projects'); a deployment that keeps that file's rows as shipped loads it again, others add the package to the
pattern rows and change the topic's `linkTemplate` as the file has it.

Start the server and refresh the three Maintenance datasets (`boss-maintenance-work-status`, `boss-maintenance-pm-compliance`
and `boss-maintenance-outages`) from Admin's data readiness, so the work orders, obligations and outages already written are
indexed; the feed indexes new ones as they are written. The generation job stays paused until an operations manager resumes
it in Admin's Jobs.

Insights' internal flow map template is now version 2, with Maintenance's step counted and linked. An organization's copy
of version 1 keeps its information-only Maintenance step until it copies the template again.

## Sales' report datasets (Sales P20, November 2026)

Sales P20 (mr-boss `plan/impl-sales.md`) adds the quote dataset (`mantle-sales-quotes`, document `MantleSalesQuote`, read by
the quote-expiring alert template) and types the pipeline document's derived owner, team and stage label as keywords, so a
split by owner or team (the stalled-deal alert, the pipeline dashboard's owner panel) finds its rows. A new database needs
nothing. On a database made before it, with the server stopped, load the seed row of the quote dataset's scope policy
(`MantleSalesQuoteScope` in `10-seed/Sales.xml`, `moqui load types=seed`) and the two initial files again, the document
file first:

```sh
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/SalesDocumentsAndReports.xml
moqui load location=runtime/components/addon/mr-boss/data/BossSetupSalesData.xml
```

`BossSetupSalesData` is initial data: loading it again puts back Sales' groups, grants and registrations as shipped; a
deployment that changed them loads only the P20 block's rows (the end of the file). Then start the server and refresh
`mantle-sales-pipeline` and `mantle-sales-quotes` from Admin's data readiness, so the index takes the new mapping and the
quotes already written.

The same phase's review adds the request for quote acknowledgement (two SalesPolicy columns, which the table check adds on
start, off until an organization turns it on in Sales' defaults) and its delivery source and mail template, seed rows in
`10-seed/Sales.xml` that the `moqui load types=seed` above loads too.

## An employee's private contacts leave the party index (December 2026)

The party document (`MantleParty`) no longer holds an employee's home and mobile phone and home address, nor their primary
email while they have a work one (`service/mantle/party/PersonPrivacy.js`). A new database needs nothing. On a database
made before it, index the parties again once after the start: `org.moqui.search.SearchServices.index#DataFeedDocuments`
with `dataFeedId` `MantleSearch` and `dataDocumentId` `MantleParty`; until then a party search still answers what was
indexed.

The view `mantle.party.PartyDetail` no longer has `birthDate` and `gender`: a component that read them there reads them from
`mantle.party.Person`. A saved spreadsheet over the view opens without those two columns. The other views that join a party's
detail (an order part's customer, a request's or task's party, an asset's or facility's owner, a relationship's sides, a user
account's person) have none either; the employment views People reads keep them.

A person's call of the contact services names a contact by its id only for a party that has or had it
(`service/mantle/party/PartyContacts.js`): `get#PartyContactInfo` and `get#PartyContactInfoList` leave another's empty, and a
change refuses it with `PARTY_CONTACT_UNAVAILABLE`. A component's page that shows the address of an order or shipment by
its id passes `orderId` or `shipmentId` with it, and one that made a payment method with a contact its party does not have
stores that contact for the party first. An order part, a shipment's route segment and a new return take an address and a
phone of their own party or facility only (`ADDRESS_UNAVAILABLE`, `CONTACT_UNAVAILABLE` for a return), or the phone their
address names, and a facility's address names a phone or email address of the facility (`FACILITY_CONTACT_UNAVAILABLE`). A
service of the component that is not beneath a Mantle one is a person's call too.

A person's call of `PaymentMethodServices` needs the right to change the method (`service/mantle/account/PaymentMethodAccess.js`,
[Accounting](AccountingImplementation.md)): a customer's or supplier's bank account `PAYMENT_EDIT` and `BANK_RECONCILE`, a
card one of the sales or finance permissions. Give them to the groups of people who keep bank accounts through a screen of
the component. `update#BankAccount` takes no `ownerPartyId`. `store#PaymentMethodInfo` keeps the billing contact with that
right, and for another contact purpose needs the right to change the party; `get#PartyPaymentMethodInfo` answers for a party
the user reads.

A person's call of `ProductServices`' content, category member, feature, clone and delete services and of `StoreServices`'
URL slugs needs `PRODUCT_CATALOG_EDIT` over the owner of the product or category, as the catalog's other services do
(`service/mantle/product/CatalogPolicy.js`, `Content.js`): one of an organization of theirs, a shared product or the content of
a shared category by a system administrator, and another change of a shared category with `PRODUCT_CATALOG_ADMIN`. A clone of a
shared product is of the user's organization, and `clone#Product` leaves out, with a message, the categories, features,
associations and prices the user could not add. A price with neither a vendor nor a customer, as a list price often is, is
among them for all but a system administrator, `PRICE_EDIT` or not: give the clone a price with their organization as vendor.
A new document takes only an editor's fields from the call.
`delete#Product` and `delete#VariantProducts` take a `callOutServiceName` only from another Mantle service: do the work before
the delete in the component's own service. `StoreServices.clone#ProductStore` needs `COMMERCE_STORE_EDIT`, stays in the base
store's organization and takes only `storeName` from the call.

A person's call of `RateServices.create#RateAmount` and `update#RateAmount` is of a project or task they see or of an
organization of theirs (`service/mantle/humanres/RateAccess.js`). A client or worker rate of no project keeps the
organization given, or the user's only one; a user of several names one (`ORGANIZATION_REQUIRED`), and a rate shared by every
organization is made and changed by one who works in every internal organization or administers every project.
`EmploymentServices.get#PayRateAccess` hides and locks the pay rate of an employee whose employer is another internal
organization, also from a holder of `PAYROLL_VIEW` and `PAYROLL_EDIT`; a people administrator reaches every employer. It
answers no `canViewPay` or `canEditPay`: a page goes by `hiddenPartyIds` and `lockedPartyIds`, or for a time entry by
`hiddenKeys` and `lockedKeys`, which are the employer's on the entry's date.

A bank file with a payroll-origin payment is downloaded and sent with `PAYROLL_VIEW` beside `PAYMENT_RUN_APPROVE`
(`PAYROLL_VIEW_REQUIRED`), and one a user without it makes from a bank account leaves payroll's payments for payroll's file.
`PaymentMethodFile.payrollOrigin` keeps the mark on a cancelled file; one cancelled before this version has none.

A person's call of `LedgerServices` `recalculate#GlAccountOrgTimePeriodAmounts` and `close#FinancialTimePeriod` needs
`FISCAL_CLOSE` in the period's organization, `reopen#FinancialTimePeriod` `FISCAL_REOPEN` there, and
`recalculate#GlAccountOrgSummaries` `FISCAL_CLOSE`: with no organization given it recalculates the active one, else each of
the user's; the hourly job still recalculates every one. `post#GlJournal` with `closeJournal` leaves a journal open that has
a transaction not posted. A transaction and its entries are entered, changed and deleted by `LedgerServices` in an organization the
user works for, and a posted transaction stays in its organization's books.

A person's call of `OrderServices`, `OrderBulkServices.store#Order` and `PromotionServices`' code services needs the edit
permission of the order's direction in an organization of theirs (`service/mantle/order/OrderNotes.js`): `SALES_ORDER_EDIT` where
it sells, `PURCHASE_ORDER_EDIT` where it buys. Stock reserved for a line and a part's shipment go with a warehouse permission
too. A customer's own call changes the shipping and payment of their cart only; a shop changes its lines through `ShopCart.js`. An
approved sales order, or an approved part of one, changes by a proposed change; an approved purchase order's lines, parties and
terms wait for its revision where its buyer has orders approved (`ApprovedOrders.js`). Once a part of a sales order is approved, the
order's currency, store, billing account, purpose, organizations and who entered it stay too. A line under another line
(`parentItemSeqId`) is in that line's part. A person invoices no cancelled or rejected sale by `create#EntireOrderPartInvoice`, and
one not approved only where its seller's approval setting is off. A line's `calculatedUnitAmount` and
`priceSource` are the server's. So the user of a REST client that enters or changes orders needs that permission and an
organization of theirs as the seller or buyer; the status and totals it
sends are dropped, and a new order starts open.

Where a sales approval rule on a discount is in effect, a line with an entered price of a product that has no calculated price waits
for the approver, whatever the rule's percent; so do an entered discount line and a product entered under another line that meet the
rule. This holds for the quotes and orders open at the upgrade too: an organization that prices products by hand gives them a list
price, or expects these approvals.

The rules judge a line by what it adds to the order: its price, selected amount and quantity. The quantity and the selected amount
a person gives a line, and the quantity a person gives an invoice line or its part, the older stock, shipment and packing services,
a client or worker rate and a request's line, are not below zero (`QUANTITY_INVALID`), also in `store#Order`: a REST client that lowers
an order or an invoice writes a line with a price below zero, and one that corrects stock uses its adjustment or its count. A time
entry's hours, break and pieces are not below zero either, whoever stores it: a wrong entry is changed, on a week reopened when it was
approved. A return takes a quantity above zero, and a price or an amount below zero
only for a line billed below zero; `update#ReturnItem` no longer takes `receivedQuantity`, which is the receipt's.

The older `ShipmentServices` and `CarrierServices` ask the step's permission (`SHIPMENT_PACK`, `SHIPMENT_SHIP`, for an incoming
shipment `STOCK_RECEIVE`) and a shipment of the user's organizations. A cost given with `receive#ShipmentProduct` needs
`ACCOUNTING_VIEW` too (`COST_NOT_PERMITTED`), as `receive#Asset` asks; a receipt with none takes the order's.
`create#ProductionRun` needs `PRODUCTION_PLAN`, and `issue#AssetToWorkEffort` and `issue#AnyAssetToWorkEffort` `STOCK_ISSUE`. A
planned product of a run is changed or ended by `WorkEffortServices.update#WorkEffortProduct`, which asks what `add#WorkEffortProduct` does.

`create#ShipmentItem` and `update#ShipmentItem` no longer take `returnId` and `returnItemSeqId`: a return's items go on a shipment by
`add#ReturnToShipment`, which needs the return's edit permission or `STOCK_RECEIVE`, and the shipment's step. Nor do they take
`invoiceId` and `invoiceItemSeqId`: the services that make an invoice of a shipment or an order set them. `receive#ReturnItem`
records what the receipts of the item's shipment have and no more than the return authorizes; without a shipment it is for who may
change the return. A delivery that receives another organization's return records up to what was authorized; what came beyond that
stays in the receipt.

An invoice made from an order or a shipment part, and one made or changed by `create#Invoice` and `update#Invoice`, needs
`RECEIVABLE_EDIT` or `PAYABLE_EDIT` in its organization, so Order Detail's Invoice button is accounting's. A customer credit memo
that names no invoice is finalized or applied with `INVOICE_APPROVE`; give it to who issues such credits. `update#Payment` needs
`PAYMENT_EDIT`, or the order's edit permission for its payment not yet authorized. Who adds or changes a line of a draft by the
older services counts as its author, so another user approves it, unless the organization allows self-approval. A return item's
price is at most what was billed for its order line; the price of an item of no order line is not changed. A payment term another
organization uses is changed by the finance administration of every organization. A payment or shipping gateway is made and renamed in
Marble with `ADMIN_CONNECTION_MANAGE`, which `MarbleErpFull` does not have.

The split of an invoice line by facility, asset or party is changed as the draft's lines are, by that permission: `create#`,
`update#`, `delete#` and `distribute#InvoiceItemDetail` of `InvoiceServices` need an invoice in a status in which its lines change,
with no posting. A client that changed a part by the entity's own operations calls `update#` and `delete#InvoiceItemDetail` with
its `invoiceItemDetailId`.

`reverse#Invoice` needs the permission of the side the invoice is on.

`capture#` and `release#SinglePayment`, and `get#SinglePaymentGatewayDetails`, whose answer may change the payment, need `PAYMENT_EDIT`
in the payment's organization, or for an order's payment the order's edit permission, as `authorize#SinglePayment` does. A refund by hand, recorded with `create#RefundPayment` or made through the gateway
with `refund#SinglePayment`, needs `PAYMENT_EDIT`, whoever may edit the order (the owner's decision of December 2026): give it to
who refunds customers from an order. A return, an order change and a ticket are refunded by their own services' permissions.

The amount a person gives a payment is not below zero (`AMOUNT_INVALID`), in `create#Payment`, `create#InvoicePayment`,
`create#RefundPayment`, `add#OrderPartPayment` and `update#Payment`. A proposed or promised refund's amount is changed within what its
original payment has left to refund (`REFUND_AMOUNT_INVALID`), and a refund with no amount above zero does not count against it.

A person's or a REST client's own call of these older services needs a permission too:

- `apply#InvoicePayment`, `apply#PaymentToPayment`, `apply#OrderPaymentsToInvoice`, `unapply#PaymentApplication`,
  `set#PaymentRefundFor`, `assign#BankAccountCheckNumber`, `send#PromisedPayment` and `void#Payment`: `PAYMENT_EDIT` in the
  payment's organization (an order's payment not yet authorized: the order's edit permission). `apply#InvoicePayment` takes the
  edit permission of the invoice's side too, as a settlement does. A posted payment is voided with `ACCOUNTING_POSTED_EDIT` too.
  One whose money a gateway took is refunded, not voided, by any of the services that end a payment (`GATEWAY_MONEY_TAKEN`).
  A payroll payment or invoice is not available there, nor changed by `update#Payment`, without `PAYROLL_VIEW`.
- `send#PromisedPayment` delivers a receipt; for a payment from the organization it is a system administrator's. Others deliver
  one by `change#PaymentState` and apply it then (`apply#Settlement`, `apply#InvoicePayment`). One made for a bill
  (`forInvoiceId`) is taken off the bill before that, by `update#Payment` with an empty `forInvoiceId` (Marble's Edit Payment,
  Take off invoice), and no sooner than the bill is approved where it needs an approval the user does not give by paying it. A
  payment run makes the payments of approved bills itself.
- `post#Payment` and `post#Invoice` (Marble's Post Payment and Post Invoice): the edit permission of the payment or of the
  invoice's side, `ACCOUNTING_GL_POST` or `ACCOUNTING_ADMIN`, in its organization.
- the movements and holds of a stored-value account (`FinancialAccountServices` `adjust#`, `deposit#`, `withdraw#`, `transfer#`,
  `disburse#`, `replenish#`, `authorize#`, `reverse#FinancialAccountTrans`, `expire#FinancialAccountAuth`): `PAYMENT_EDIT` and
  `PAYMENT_VIEW` in the account's organization.
- `apply#` and `unapply#` of an invoice or its lines to an order or a shipment: the edit permission of the invoice's side.
  `send#CustomerPastDueEmail`: `RECEIVABLE_EDIT`, to an address of the customer or of its contacts.
- `calculateAndPost#FixedAssetDepreciation` and `calculateAndPost#AllFixedAssetDepreciations`: `ACCOUNTING_GL_POST` in the
  period's organization.
- Marble's request pages change the lines of an organization's purchase request by `store#` and `delete#PurchaseRequestItem`, and
  its parties by the same rule: its requester or a holder of `PURCHASE_ORDER_EDIT`, until it is approved. A buyer still chooses an
  approved line's supplier, and an approved request's assignee may change until it is closed. `RequestServices.update#Request` (those
  pages, REST) changes or clears such a request's currency, facility and project by the same rule, keeps its type while it has lines
  (`REQUEST_TYPE_FIXED`), and cancels an approved one as `cancel#PurchaseRequest` does, with its demand and budget released; give
  the reason as `changeReason`.
- `FacilityServices.update#FacilityLocation` (new), which `PATCH /rest/s1/mantle/facilities/{facilityId}/locations/{locationSeqId}`
  calls: `FACILITY_EDIT` in the facility's organization, the location's `lastUpdatedStamp` as it was read, and a location that is
  there (`LOCATION_UNAVAILABLE`); a new one is made with `POST`.
- `EquipmentServices.create#AssetMaintenance` and `update#AssetMaintenance` (new, in place of the entity's own update):
  `MAINTENANCE_RESOURCE_EDIT`, and an asset of the user's maintenance scope.

## Moving a task needs the project's team (December 2026)

A task moves into a project, or under a task of it, only for someone who may add a task there: a member of the project or one
who manages it, and never while it is closed (`mantle.work.TaskServices.update#Task` and the other services that change a
work effort). Before, seeing the project was enough. Someone who moves tasks between projects joins both teams.

## A week on another organization's project goes to the line manager (December 2026)

Under the project approval policy, a week of time that nobody of the person's own projects approves, with time on a project
of an organization they do not work for, is now approved by the person's line manager
(`mantle.work.TimesheetServices.get#TimesheetApprovers`). Before, only an administrator could approve it. Weeks already
submitted are approved by the new rule. It needs the line in People (the employment's manager): a person with none still
waits for an administrator.

## A store's case without its internal notes (December 2026)

`mantle.order.StoreOperationsServices.get#StoreRequest`, which Commerce's case page shows, answers the messages exchanged with
the customer, no internal note or message of the case; its entries have no `note` any more.
`add#StoreRequestNote` still writes an internal note, which Customer Service reads.

## A separation closes the account (December 2026)

A People separation closes the person's account on its date, unless HR unticks it: the account is disabled, and its sessions,
keys, app passwords, SSH keys and phones end. `EmploymentChange` has a new field, `closeAccount`, which the table check
adds; a caller of `mantle.humanres.PeopleServices.apply#EmploymentChange` who does not give it closes the account, so
send `N` to keep it open. Load the seed data for the step's new state, `UlstScheduled`
(`data/10-seed/PartyAndIdentity.xml`). For a later date the job `apply_EmploymentDueAssignments` finishes it: keep it
running. Somebody who works for another internal organization on the date keeps the account. A group membership that ended with
the separation goes on only when the hire there gives that group; the identity operators there are told of the others. Of two
employers' separations the last to take effect closes the account. The end of a fixed term that HR gives with the hire, kept as
`Employment.termEndDate`, closes it too, after a notice to HR and the identity operators; an end given before the upgrade is
none, so such an employment needs a separation. An account closed already for another reason stays closed, and the operators
where the person works are told. An account restored before the date is not closed on it by itself: an identity operator is
told, and decides. So are they of a step that fails on the date. Separations made before the upgrade, those waiting for
approval too, end the group memberships only, as they did; disable such an account in Admin. A person hired again after their account closed needs it restored by an identity operator:
the hire's account request waits for that and says so.

## A draft of release notes leaves out Restricted items (December 2026)

`generate#ReleaseNotes` names no Restricted or Confidential item, nor a merge request of such items alone, whoever makes the
draft: published notes have more readers than the release. `restrictedCount` answers how many done ones that the user sees were
left out; a line about one is added by hand. Notes that are already kept stay as they are.

## A project's managers make its owner's labels (December 2026)

`create#Label` takes the project the label is for (`rootWorkEffortId`). For one who manages it the label is the project owner's,
whichever organization that is, by hand and by the work item import; they also find that owner's labels and put them on the
project's items (`service/mantle/work/WorkLabels.js`). Anyone else makes labels of their own organizations, as before.

## An asset named to pack is stock the order may take (December 2026)

A pack, or the move of a reservation, that names or scans an asset of another internal organization is refused (`OTHER_OWNER`)
unless the asset's facility has "Asset Allow Other Owner", the owner is a parent company of the seller, or the asset is reserved
for the line: turn the setting on for a facility whose stock the companies share. `issue#AssetToWorkEffort` with a quantity of
zero issues nothing; leave the quantity out for all that is available.

## The text of a calendar's titles and links (December 2026)

`get#FullCalendarData` of EventServices and TaskServices fills two places in `titleGString` and `urlGString`,
`${workEffort.workEffortName}` and `${workEffort.workEffortId}`, each with the other one or a quoted text after `||` for when it is
empty. A caller that gave another expression there puts its titles together from the answer instead.

## A change of an approved order passes the order rules (December 2026)

A seller with approval rules for sales orders (purpose "Sales order approval") has a proposed change of an approved order decided
by them: a new line, a new price or a higher quantity that meets the discount, floor or free line rule, and a higher total at or
above an amount rule's. The rule's approver decides (`SALES_ORDER_APPROVE` or `ORDER_APPROVE`, in the rule's group), and who
wrote the change only where the rule allows self-approval; `SALES_APPROVE` alone no longer does. `propose#OrderChange` with
`applyNow` answers `waiting` with the rules it meets. When the shipping and tax worked out at the apply take the total over an
amount rule, `apply#OrderChange` refuses it (`NOT_APPROVED`), changes nothing and has the rule's approver asked. The apply runs in
a transaction of its own: a caller commits the proposal and its approval before it applies. The table check adds
`OrderChangeRequest.foundTotal` and `OrderChangeRequestItem.orderItemSeqId`. A change that meets none, and a seller without such rules, are as before. A change approved before the upgrade and not
applied yet is approved again when it meets a rule.

## A charge is added to an approved order by a change (December 2026)

An order change has a kind more, `OckCharge` with the line action `OclCharge`: shipping, a fee or another charge above zero. Load
the seed data for the two (`entity/request/SupportEntities.xml`); the table check adds `OrderChangeRequestItem.itemTypeEnumId`.

## An order's payment pays all of its parts (December 2026)

When an invoice of a part of a sales order takes the order's payments (`apply#OrderPaymentsToInvoice`), what the payments of its
other parts have left over beyond those parts' own need pays it too, after its own; an authorized one is captured once, whole. The
limit of uses in one order of a store's promotion (`useLimitPerOrder`) is of all its parts together.

## Weeks and tasks name their organization (December 2026)

`Timesheet` has a new field, `organizationPartyId`, which the table check adds: the organization the person works for, set when
the week is made. The daily job `fill_TimesheetOrganizations` (`data/15-seed-initial/ServicesAndJobs.xml`; it runs
`mantle.work.TimesheetServices.fill#TimesheetOrganizations`) gives weeks made before theirs, so load that file, or run the
service once. A contractor of no organization has weeks without one. The job takes at most five minutes a night (`maxSeconds`) and goes on the
next night. A data load keeps the organization a week names, whatever is loaded first.

A task of no project that is made for a request, an order, a sales opportunity or a collection case takes the record's organization,
and an article's task its case's or its owner's, never for an HR case. When the record has none, the task has none.
Tasks made before stay as they are.

What some people notice:

- Work of no project and no organization, such as a colleague's own task, is changed by its owner, its people and administrators who
  are not limited to an organization. A project manager who used to change it by `PROJECT_MANAGE` is put on the task instead, or
  the task is given a project or an organization.
- A request's or an opportunity's task that has an organization does not move into another organization's project.
- An event or a task of no project marked for all users is shown to the people of its organization, and to everyone only when it
  has none, as the holidays are. An event has an organization when an organization is its organizer. In a household's request everyone's
  are only those with no owner either, as the holidays: what somebody at work marks for all users is on no household's calendar.
- A calendar shows the bookings of another organization's rooms and equipment, and another organization's bookings of one's own, as
  busy times, without their title and people. A Busy event has no type, status or answer in `get#FullCalendarData` either, and
  parties the user does not reach are left out of it.
- `store#TimeEntryWorkEffort` (REST too) asks a person's call for the right to change the work, or for new work to make it; the
  organizer of new work is the user when none is given.
- `delete#TimeEntry` of an entry the user may not change answers an error; before it did nothing.
- A time entry that names no person is stored, changed and deleted by one who approves its week or manages its project. A user with
  no person of their own names one (`PARTY_REQUIRED`). `delete#TimeEntries` is gone: delete each entry with `delete#TimeEntry`.
- `store#WorkEffortPartyTime` has no `moveToTeam` any more: a person joins or leaves a team in People.
- `create#ProjectExpenseInvoice` without `expenseClaim` is for one's own invoice, or needs `PAYABLE_EDIT` in the organization it is to,
  and the worker works on the project.
- Labels with no owner, work statuses and status flows, which all organizations use, are made, changed and removed (labels, and in BOSS
  Projects' settings) only by a Projects administrator limited to no organization, or by one whose organizations are all there are.
  Others make a label of their own organization: `create#Label` without `ownerPartyId`, or a project's, is refused to them.
- `create#ProjectInvoiceItems`, `create#WorkerInvoiceItems` and `create#TimeEntryInvoiceItems` bill all of the time asked for,
  whether or not the user finds each item. A time entry named in `timeEntryIdList` that cannot be billed (on an invoice already, not
  approved, of another vendor, with no hours or no rate in a line of several) is refused with its reason (`TIME_NOT_BILLED`); before, it
  was left out.
- `get#InvoiceTimeDetail` answers all of an invoice's time, so its totals are the invoice's; an entry of a work item the user does
  not see is "Other work", without its item, project, type of work and comment. A person who calls it has to find the invoice.
  `wholeWork` answers every entry with its work, for the invoice as it is printed or sent, to who issues it: BOSS's printed and mailed
  project invoice is the same whoever makes it. `get#UnbilledSummary` counts time that names another vendor than the project's in
  `otherVendorHours`, not in `waitingHours`.
- Called by a person, `process#TimePeriodPay`, `process#EmploymentPay` and `reopen#PayrollPeriod` ask for `PAYROLL_VIEW` and
  `PAYROLL_EDIT` with the employer in the user's People scope, and `get#EmploymentPayAmount`, `get#EmploymentPayDetail` and
  `get#TimePeriodTotalPayAmount` for `PAYROLL_VIEW` there. The scope takes a permission that reads People
  (`PEOPLE_DIRECTORY_VIEW` is enough), as in the rest of payroll; Marble's payroll groups hold none, and Marble has no page for these.
- `delete#WorkEffort` has no `deleteTimeEntries` any more: work with time on it stays until each entry is deleted.
- `set#TaskDates` and `complete#Sprint` name the items the user sees and count the others (`otherMovedCount`, `otherFailedCount`,
  `otherCarriedCount`).

## The organization filters cover work, time and weeks (December 2026)

`MANTLE_USER_ORG` and `MANTLE_ACTIVE_ORG` have rules for `WorkEffort`, `Timesheet` and `MaintenanceSchedule`
(`service/mantle/work/WorkScope.js`), and 47 entities of their parts (people, links, settings, updates, allocations, billing, code,
checks, methods, production, time entries and more) are found as the work is (`relationship@filter-through`). Load
`data/15-seed-initial/OrganizationFilters.xml` and `AreaFilters.xml`. A user under these sets finds and stores:

- the work of their organizations: projects and all in them, production runs, work orders, events, routings;
- projects of other organizations that they or one of their organizations are on, and the items of them they see there;
- work they own or have a current part in, and the steps of a work order or run they are on;
- work of no project marked for all users: of their organizations, or of none;
- weeks of their organizations' people, their own, and those of who reports to them; a time entry by its work or its week, and one
  with neither when it is their own (`MUO_TimeEntry`, `MAO_TimeEntry`).

What an application shows of these is still its services' to narrow. A report, a data document or a screen of your own that reads work
directly finds less for a user limited to an organization. Read past the filters only after a check of the record
(`WorkAccess.js`, `get#ProjectAccess`, `check#EventAccess`, `get#TimesheetAccess`), above all where a sum decides something: hours,
capacity, a budget, what is billed.

## The organization filters cover the parts of a request and customer service's settings (December 2026)

A user under `MANTLE_USER_ORG`, `MANTLE_ACTIVE_ORG` or `MANTLE_PRIVATE_CONTACT` finds and stores the parts of a request as they do the
request (`relationship@filter-through`; `service/mantle/request/RequestScope.js`): its lines, people, messages, mail, work, records,
pages, order lines and stock, its case profile, clocks and their events, warranty claim and decision, and the follow-up of its feedback.
So a case in a restricted queue stays with its team in every list, and a confidential case with its people. A relation of two cases
is found by who finds both. `get#OrderDisplayInfo` (`requestItemOrderList` and `requestIdSet`; by REST
`orders/{orderId}/displayInfo`) names the requests an order's lines came from only to who finds them: not a purchase request of a
project the user is not on.

`MANTLE_USER_ORG` and `MANTLE_ACTIVE_ORG` have a rule of their own for `ServicePolicy`, `ServiceRequestType`, `ServiceRoute`,
`ServiceAssignmentRule`, `ServiceKnowledgeSource`, `FeedbackDeliveryPolicy`, `ArticleFeedback`, `SupportAppSetting` and `SavedReply`: each is
its organization's, and a saved reply of no organization is its owner's and the group's that its text is shared with. What
belongs to one of them (a rule's conditions, a reply's actions, a policy's queues) is found as it is.

On a database made before, load `data/15-seed-initial/OrganizationFilters.xml` with the server stopped (Organization filters, above);
until then the settings are found as before, and the parts of a request are held at once.

What an application shows of these is its services' as before. A report, a data document or a screen of your own that reads
them directly finds less for a user limited to an organization. A policy, type, route, rule, source or setting that names no
organization is found by no such user; the services use none.

## The organization filters cover the parts of sales, marketing, message and store records (December 2026)

A user under `MANTLE_USER_ORG` or `MANTLE_ACTIVE_ORG`, or an application's set that rules the record, finds and stores the parts of these
as they do the record itself (`relationship@filter-through`): a campaign's people, sends and experiments, a tracking code's visits and
orders, a contact list's members, policy and links, an audience import, a segment, an automation's steps, a message delivery's attempts,
receipts and reports, a message template's content, a deal's people, orders, work and competitors, a pipeline's stages, a forecast's
lines, a sales policy's thresholds and approval rules, a store's promotions, feeds, approvals and themes, a review's images, and a
proposed change of an order, which is found as its order is. The members of a mailbox are found by all, as the mailbox. The parties of a
group of stores are its internal organization's, the one its current `OrgInternal` row names; a group without such a row is found by no
user limited to an organization, and one that went to another organization no longer by the former one's.

On a database made before, load `data/15-seed-initial/OrganizationFilters.xml` with the server stopped (Organization filters, above); until
then the parties of a store group are found as before, and the other parts are held at once.

The overview of consents (`find#Consents`) names the memberships of the user's organizations' lists only; one party's own consents
(`get#PartyConsentState`) still have every list. Mantle's other services answer as before. A report, a data document or a screen of your own that reads these
entities directly finds less for a user limited to an organization, and nothing of a list, segment, campaign, deal or delivery that names
no organization. A person's own membership of a list is still theirs to end, and an unsubscribe link still works, whatever the
list's organization.

## A return's discounts and charges are worked out as they are billed (December 2026)

- **The order's own discount** comes back in shares with the order's lines (`service/mantle/order/ReturnAdjustments.js`); before, a
  return of all that was billed was refused (`CREDIT_EXCEEDS_INVOICE`). An invoice that billed more of a discount than goes with
  its goods is credited for no more than its total: the rest of a credit is on another invoice of the order, as two lines of
  the credit memo that name the invoices and come to nothing together.
- **A supplier return** is credited with its line's discount, charge and tax, and has them as items of the return
  (`add#ReceiptToReturn`, `settle#Return`), so a caller that adds them itself counts them twice.
- **An amount given for freight** (`add#OrderItemToReturn` with `responseAmount`, a line that is no product) is the return item's
  `returnPrice`, for a quantity of 1; `responseAmount` is empty until it is credited. Before, the credit memo was made for all of it.
- **A piece that is replaced** has no share of the discounts and charges; before, it took one, and the pieces credited from other
  returns were credited too much or too little.
- **The shares are worked out again** at an item's first credit by `settle#Return`. `delete#ReturnItem` of a discount, charge or
  tax that was worked out sets it to Cancelled, so that it does not come again; before, it was deleted.
- `ReturnItem.proratedPrice` is new: what an adjustment's price was worked out as. A return made before has none, and its
  adjustments are credited as they are.

## One order of locks for an order's records (December 2026)

`service/mantle/order/OrderLocks.js` has the order in which a transaction locks shipments, orders, returns, organizations, invoices and
payments, and the functions that take them. A component's service that locks more than one of them in another order can deadlock with
Mantle's: call `OrderLocks.js` `order(orderId)` or `shipment(shipmentId)` first. One that locks a payment and then
captures, refunds or delivers it calls `GatewaySends.js` `organizationsFirst(paymentId, "capture")` before the lock.
`OrderChanges.js` no longer has `lockShipmentsOf`.
`ship#OrderPart` with nothing left to ship is refused as `NOTHING_TO_SHIP`, and `receive#ShipmentProduct` on a cancelled shipment as
`SHIPMENT_CANCELLED`.

## What was added to an order after its invoice is billed (December 2026)

- `create#InvoiceFromSource` bills what was added to an order part after an invoice made from it; before, it was refused
  (`SOURCE_ALREADY_INVOICED`), which now says that nothing is left to bill.
- A shipment of a sale whose goods were all billed before makes an invoice (`create#SalesShipmentInvoices`) when charges were added
  to the part since.
- `create#PurchaseShipmentInvoices` bills nothing of a receipt matched to the supplier's bill.

## An order is approved by its approval alone (December 2026)

A person's call that gives an order the status Approved runs `approve#Order`, whose checks (the approver's permission, the decisions the
rules ask for, open holds, the customer's credit) stand on every way there: `update#OrderStatus` calls it; a hold told to
return to Approved before the approval, and a write or a new row of `OrderHeader` or `OrderPart` over the entity REST API with an approved
status, are refused (`APPROVAL_REQUIRED`). Where the seller's or the buyer's approval setting is on, so is a move of an order not approved
yet to Processing, which counts as approved there. Mantle's own services, the system and scripts with authorization off are not held to it.

## Rejecting the last line rejects the part (December 2026)

`reject#OrderItem` now reads its `checkRejectedPart` (true by default): once nothing is left open on a part, the part becomes Rejected, or
Completed where lines of it were shipped, and the order with its last part. It left the part as it was before. A part that is
Approved, Sent or on Hold with nothing shipped cannot become Rejected, as with `reject#OrderPart`: the call is refused, and
`cancel#OrderItem` is the one to use.

## Exchange rates of a pasted file are marked (December 2026)

A rate proposed from a pasted file says so (`CurrencyRateProposal.isPasted`) and who pasted it, and the provider's own rate takes its
place while it is proposed. Proposals pasted before have no mark and look like the provider's: look at the open ones in Currencies,
and reject those whose source you do not know before you accept the rest.

## An organization's bank account posts to one of its accounts (December 2026)

The ledger account a user gives to a payment method of an internal organization is an active posting account assigned to it
(`ACCOUNT_UNAVAILABLE`), as a posting default's is. One stored before stays until it is changed.

## What waits for another person now (December 2026)

- A payment made by a person is posted once it is delivered or confirmed (`post#Payment`), no longer while it is promised or
  authorized.
- A revision that raises an approved budget's total waits as a `BudgetRevisionRequest` until a holder of `BUDGET_APPROVE` who wrote
  none of it approves it (`decide#BudgetRevision`); `revise#Budget` answers `waiting`. Amounts move within the total as before. A
  budget has one line of an account and period; several made before count as their sum.
- Who changed a submitted purchase request does not approve it.
- An approval names the revision its approver read, and one that names none is refused (`REVISION_REQUIRED`), where it decided the
  current one before: `orderRevision` for a purchase order and `agreementRevision` for an agreement in `decide#PurchaseApproval`,
  `sourceRevision` in `decide#SupplierApproval` and `decide#ReturnException`. The pages of BOSS and Marble send it; a screen, a script
  or an agent of your own has to.
- One's own manager is set by another HR editor, and one's own pay rate, the bank account one's own pay goes to and the worker rate
  of one's own time by another payroll editor. In a company with one such editor an administrator does it, or a second person is given the permission for a day.
- A recurring invoice schedule whose template invoice was pointed to another customer or supplier makes no more drafts: each period
  fails and its billers are told (`RecurringInvoiceFailed`). End the schedule and add a new one from an invoice of the other party. A
  schedule keeps its side (`InvoiceSchedule.isPayable`) from when it is made; one made before has its template's.
- A payment run's bank file leaves out a payment whose supplier's account is no more the one approved, and the run stays open.
  `release#LeftOutPayments` (BOSS: Release the payments left out) cancels such payments and frees their bills; resume the run then.
  Where the run's bank file was cancelled, only `write#NewRunFile` (BOSS: Write a new bank file) writes another, by who may both execute
  and approve runs.
  `generate#NachaFile` called for a bank account leaves out the payments of a run that is not finished, and both it and
  `generate#PositivePayFile` (with `send#PositivePayJob`) those of a run whose bank file was cancelled, until the run's new file is written.
  `generate#NachaFile` also leaves out a payment whose payee's bank account (the payer's for a debit) has ended or is another party's:
  give the payment the current one, and it goes in the next file. An imported `PaymentMethod` with no `ownerPartyId` is no party's, so
  record its owner. The account of an order part's bill-to party stays good for the order's payments and their refunds.
- `cancel#PaymentMethodFile` refuses a file that the bank has: one with a payment that is confirmed, declined or answered by the bank.
- A changed text or signer of a purchase agreement in force is a revision that waits for approval, as a changed amount is: the
  agreement takes no release until it is approved.
- An agreement with an item that has neither a quantity nor a value cap goes to the approvers of the highest band, and an item's
  tolerance counts in the value approved.
- A recruiter does not decide on their own application or their own offer: another recruiter does.
- Who wrote any part of a campaign, an automation or an experiment does not release or activate it, not only its last writer. The
  rule of a team of one stays.
- In `update#Payment` a value sent empty is a change of it, refused where another value would be: leave out what you do not change.
- `Budget`, `BudgetItem`, `BudgetItemDetail`, `BudgetParty`, `BudgetControlPolicy`, `BudgetRevision` and `BudgetRevisionImpact` are
  written by their services only (`generic-access="read"`): the generic REST, Tools › Data › Load, an ETL and an entity sync leave
  them out. `moqui load` takes them.

Load `data/15-seed-initial/Accounting.xml` with the server stopped for the notices `BudgetRevisionApproval` and
`BudgetRevisionEnded`; it writes its jobs and topics as shipped.

## A holder of EXTERNAL_USER is no internal reader of a forum (December 2026)

An account that holds `EXTERNAL_USER`, a project client's for example, reads a forum as the public or its membership does, also when it
is in other groups. Its read marks correct themselves: the forum's job of each minute turns the account's message receipts into a mark for
each topic, 100 people at a time, and there is nothing to run.

## The service clock datasets go by the case's queue (December 2026)

BOSS's datasets of cases' clocks (`boss-service-clocks`, `boss-service-breaches`) take their rows from `get#ClockRowFilter`: the viewer's
organizations without a restricted queue whose team the viewer is not on. A new database needs nothing. On a database made before, with
the server stopped, load the initial file with their scope policy (`MantleCaseClocks`) again:

```sh
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/SalesDocumentsAndReports.xml
```

Until then both datasets, and the panels and alerts that read them, answer that the dataset is not admitted. The index stays as it is.

## Who hands over an approval rule of People (December 2026)

A holder of `PEOPLE_APPROVAL_OWNER_CHANGE` hands over the approval rules and the job openings, and assigns the waiting steps, of the
employers they work for; an administrator limited to no organization those of every one. `find#OwnedApprovals` lists another employer's
rule or opening as not transferable, for an operator of that employer. The permission's description says so; to have it on a database made before, load
`data/15-seed-initial/Access.xml` as for a new permission.

## Pay records ask for the payroll right by entity too (December 2026)

A user held to their organizations finds, in lists, reports, searches and by REST, these only with `PAYROLL_VIEW`, as the People pages
show them: payroll's own records (`mantle.humanres.payroll.*`), payroll adjustments and their calculations, salaries, pay history, an
employment's benefits with their cost, the salary of a pay change, the bands of a pay grade, and an employee's tax settings
(`Employee`), which the person still finds of their own. `PEOPLE_HR_VIEW`, `PEOPLE_RECRUIT_VIEW`, `PEOPLE_DEVELOP_VIEW` and the edit rights find the other people's records as before. A job
offer with pay terms, or an issued letter that holds them, is found by who reads payroll, one without by who reads people's records. An
administrator with an organization chosen needs `PAYROLL_VIEW` too, and `PAYROLL_EDIT` alone finds none. A tax statement, the year's wage
and tax records and their file (`PayrollDocumentServices`) are refused without `PAYROLL_VIEW`.

The People and Payroll pages, an own payslip and a payroll run are as before. A report, a data document or an integration of your own
that reads pay needs a user with `PAYROLL_VIEW`. On a database made before, with the server stopped, load
`data/15-seed-initial/OrganizationFilters.xml` (Organization filters, above); until then these are found as before.

## The taxpayer numbers of a W-2 and a 1099 (December 2026)

The taxpayer numbers of both parties on a wage statement (W-2) and on a 1099 are stored encrypted, by a mark on the fields of the two
forms (`DbFormField.isRestricted`). The forms are install data, which an upgrade does not load on its own:

```sh
./moqui load location=components/mr-mantle/data/20-install/TaxForms.xml
```

It writes the fields of the forms as shipped. A statement made before the load keeps its numbers unencrypted. One that was not
exported can be deleted and made again after it; an exported one is kept as it is.

## Whole card, account and identity numbers are asked for one at a time (December 2026)

Every read answers these numbers masked, also to a user who may see them: `get#PartyPaymentMethodInfo` and its list, the REST resource
`paymentMethods/info` among them, have `mayShowNumber` in place of `fullNumbers`, and no `cardNumber` or `accountNumber`. The whole number of one
record is asked for by itself: `get#PaymentMethodNumber` (REST `paymentMethods/number`), `get#FinancialAccountNumber` or
`get#QualificationNumber`. Each takes a sign-in of the last five minutes, which a login key or an API key never is (mr-moqui
`docs/security/Recent-Auth.md`), so an integration that reads whole numbers with a key gets none.

`GET /rest/s1/mantle/lookup` answers the id of each record found and the few fields that name and place it (name or subject, type,
status, date), no longer the whole row. Read an amount, a note or the like from the record's own services. `lookup#ById`, for
screens and scripts, is as before.

## Who works for an organization and for its child (December 2026)

A user finds the records of the organizations they work for and of those one level below them. Somebody who works for an organization and
also for its child now has the child's own children too; before, that depended on the order in which the relationships were read. To see
whom it concerns, look for a person with a current `PrtEmployee`, `PrtAgent` or `PrtMember` relationship to both.

## A held message is decided by who may work in its queue (December 2026)

`review#HeldRequest` asks for the queue, as every change of a case does: what is held for review in a restricted queue is accepted or
dismissed by its team alone. A service manager or an administrator who is not on the team no longer has Accept and Dismiss for it in
BOSS's Channel routing, and sees there only that it waits and for which team. Look that each restricted queue has someone on its team who
can sign in and holds `SUPPORT_CASE_EDIT`. `heldRequests` of `request/Channels.js` takes the ids of the queues, not of organizations.

## An administrator's REST calls keep private records private (December 2026)

The grant of the Mantle REST API to `ADMIN` (`MANTLE_API_ADMIN`) now has the filter set `MANTLE_PRIVATE_CONTACT`, as the
administrators of the IronStone apps have. A call no longer finds another user's personal contacts, the private notes of work items,
the confidential HR cases and tax or government numbers its user has no part in or right to, and a request that has neither an
organization nor a type which the user's areas take in. Give such a request its `organizationPartyId` when an integration makes it.
The set also keeps the records of households out (`service/mantle/party/Households.js`). A grant of your own with an organization
filter set needs this set beside it.

These are seed data, which a seed load brings to an existing database. The grant itself is seed data now too (it was initial
data): a seed load gives `ADMIN` the REST API again on a server that had taken it away or narrowed it. Take it away once more after
the load. Two rows are initial data, which it leaves out: the set on the
simple warehouse screens' grant of mr-marble (`SimpleHhWh_ADMIN`), and on the village's bundle of mr-three. A server with those
components loads them once (a grant of these two files that was changed gets its shipped values again):

```
moqui load location=runtime/components/addon/mr-marble/data/SimpleScreensSetupData.xml
moqui load location=runtime/components/addon/mr-three/data/ThreeSetupInitialData.xml
```

## The end of somebody's work leaves what their household gives (December 2026)

A household is no employer. When the last work of a person ends, by a separation, a fixed term's end or a removal from the
organization, their groups end as for anybody, also when they are in a household on the server. Their account stays open then, whatever
`closeAccount` says, and what the household gave stays. No step or notice names the household. An operator's disable still closes
the account. A server with no household answers as before.

`UserGroupMember` has a new field, `byHousehold`, which the table check adds: Y for a membership that an account has by being in a
household. The end of somebody's work leaves such a one, in a household's audience group and in the groups that
`mantle@household-account-groups` names, and ends every other.

`mantle@household-staff-groups` (`ADMIN` as it ships) names the groups whose members are of the staff also with no relationship to a
business. Who lives in a household and is neither in one nor works for a business is here only at home: they have no public rooms and no
mailboxes, and their mail goes on no record by itself. An installation that gives access by other groups adds them.

`merge#Parties` moves the merged party's places in households, with their apps, permissions and what it was chosen to read. It refuses
two parties with a place in the same one (`HOUSEHOLD_PLACE_CONFLICT`). A person whom a household owns is not available to a
contact administrator of a business (`check#PartyMerge`, `merge#Parties`).

A permission in a household keeps whose account it was, in `OrganizationPermission.partyId`, which the table check adds empty. What a
person has there is read by it, so a database that has a household already needs it filled. Without it a person's next account, or
those of two parties that are merged, get what their bundle starts with: also what an organizer had taken from them, and not what one
had given beside it. Run this once the new version has started, before an account is made or moved or parties are merged. It changes
nothing when it is run again (Postgres):

```sql
UPDATE organization_permission p SET party_id = u.party_id
  FROM user_account u WHERE u.user_id = p.user_id AND p.party_id IS NULL;
```

MySQL (names as the database has them):

```sql
UPDATE ORGANIZATION_PERMISSION p JOIN USER_ACCOUNT u ON u.USER_ID = p.USER_ID
   SET p.PARTY_ID = u.PARTY_ID WHERE p.PARTY_ID IS NULL;
```

## The day a deal is expected to close (December 2026)

`SalesOpportunity.estimatedCloseDate` is a day now and was a time: midnight of that day where the user was. The table check never
changes a column's type, so a database made before keeps the time. A deal of a user behind UTC that closes on the last day of a
period is then missing from that period in the forecast and in Opportunities, and one of a user ahead of UTC shows the day before.
Look whether it is so (Postgres and MySQL):

```sql
SELECT data_type FROM information_schema.columns
 WHERE lower(table_name) = 'sales_opportunity' AND lower(column_name) = 'estimated_close_date';
```

`date` needs nothing. For `timestamp with time zone` (`datetime` in MySQL), stop the server, take a backup
([Upgrading](https://github.com/moqui/mr-moqui/blob/master/docs/Run-Deploy.md#upgrading) in mr-moqui) and change the column before the
new version starts: a deal that is saved by it meanwhile is a day in UTC already. Name the zone in which the deals were entered in
place of `America/Chicago`. A plain change to a date takes the day in UTC, the wrong one for a zone ahead of it.

PostgreSQL:

```sql
ALTER TABLE sales_opportunity ALTER COLUMN estimated_close_date TYPE DATE
  USING (estimated_close_date AT TIME ZONE 'America/Chicago')::date;
```

Where users of several zones entered deals, take the day twelve hours later in UTC, which is the right one for each zone from eleven
hours behind UTC to twelve ahead:

```sql
ALTER TABLE sales_opportunity ALTER COLUMN estimated_close_date TYPE DATE
  USING ((estimated_close_date + INTERVAL '12 hours') AT TIME ZONE 'UTC')::date;
```

MySQL keeps the times in UTC (names as the database has them; run the first statement once only, as a second time would move the days
again, and restore the backup if anything fails between the two). `CONVERT_TZ` answers null without the server's time zone tables
(`mysql_tzinfo_to_sql`) and would empty the column, so look first that this gives `2026-12-31 00:00:00`:

```sql
SELECT CONVERT_TZ('2026-12-31 06:00:00', '+00:00', 'America/Chicago');
```

```sql
UPDATE SALES_OPPORTUNITY SET ESTIMATED_CLOSE_DATE = DATE(CONVERT_TZ(ESTIMATED_CLOSE_DATE, '+00:00', 'America/Chicago'))
 WHERE ESTIMATED_CLOSE_DATE IS NOT NULL;
ALTER TABLE SALES_OPPORTUNITY MODIFY ESTIMATED_CLOSE_DATE DATE;
```

For several zones, `DATE(ESTIMATED_CLOSE_DATE + INTERVAL 12 HOUR)` in place of the `DATE(CONVERT_TZ(...))`.

The audit log keeps the times of before, by which the pipeline report as of an earlier day may show such a deal's close a day early.

## A page's review is approved where its change is shown (December 2026)

A landing page's review (`MarketingPageReview`) and a wiki page's (`WikiPageReview`) are approved on the page, beside what the
version changes, and no longer from a list of notifications (`NotificationTopic.approveAtLink`). The mark is seed data: until
`moqui load types=seed` has run, the lists still offer Approve, and a landing page is approved there without its change being shown.
A wiki page's review is refused there.

With MR BOSS, the notice of a landing page's review opens the change by itself once this initial-data file is loaded too, which gives
its changed rows their shipped values again. Without it the notice opens the page, which has the button See the change:

```
moqui load location=runtime/components/addon/mr-boss/data/BossSetupMarketingData.xml
```

## Invitations to a household (December 2026)

`HouseholdInvitation` and `HouseholdInvitationShare` are new, and the table check makes their tables. Their statuses, mail source, mail
template (`MANTLE_HOME_INVITATION`) and row filters are seed data: load it (`moqui load types=seed`) before a household invites
somebody. The filters of `MANTLE_PRIVATE_CONTACT` now also keep the outbound mail of a household (`MessageDelivery`) out of a business's lists.
The mail goes by the server's system mail server; without one an invitation is handed over as a link.

## What a household shares, and its settings (December 2026)

`HouseholdMember` has four new fields, which the table check adds: `signInOfferedDate` and `signInOfferedByUserId` (the help for a child to
sign in, offered to their other household), `showsBirthday` and `showsContact`. The notification topics `HouseholdJoined` and
`HouseholdInvitation` are seed data: load it (`moqui load types=seed`), or nobody is told that somebody joined or that an answer is waited for.

A household has a drive, a calendar, a contact book, a chat room and a space for pages, made as its first organizer comes in. One that
has an organizer already gets them from Household, Settings, Set up what is missing (mr-home), or by
`mantle.party.HouseholdServices.make#SharedThings` as an organizer. From then on they follow who is in the household.

The own record of a household, its address and its place on a map are changed by who has `HOUSEHOLD_SETTINGS_MANAGE` in it.
`ADMIN_SETTINGS_MANAGE` counts for a business's record, as before, and no longer for a household's. A household's time zone is
kept in the setting `OrganizationTimeZone` too.

In a request of a household its people read no more of each other's contacts than each lets the others see there
(`party/PersonPrivacy.js`): the contact services, the party search and the duplicates check leave out the rest, and birth date and
gender always. The party document (`MantleParty`) has no contact of a person whom a household owns. On a database that has a household
already, index the parties again as [above](#an-employees-private-contacts-leave-the-party-index-december-2026).

`get#UserCalendars` says of a calendar whether an organization owns it that the request is not of (`isElsewhere`). BOSS's calendar has a
household's off until its person turns it on there.

## What a guest is invited to (December 2026)

An invitation of a guest names chat rooms, drives, folders, files, calendars, events and tasks (`invite#Person` `thingList`, by the keys of
`find#InvitationThings`; `party/HouseholdInvited.js`), and may have a last day (`untilDay`). The table check adds `HouseholdInvitationShare.path` and
`givenDate`, and `untilDate` of `HouseholdInvitation` and `HouseholdMember`. The job `end_PastHouseholdGuests`, which ends the place of a guest after
their last day, is seed data: load it (`moqui load types=seed`), or no such place ends by itself.

As a guest's place ends, the rooms the household's people took them into, their part in its events and the location shares between them and
its people end too, but between two who also work for one business or are in another household together. A room, a drive, a
calendar, a contact book or an event of no organization that somebody is on who never was of the household stays: it may be of work. A folder or file of the household's own drive ends for
everybody. Whoever leaves sees no more
where its people are. `org.moqui.chat.ChatServices.keep#RoomMember` with no role takes somebody out of an archived room too.

`mantle.party.HouseholdOutsideServices` answers, in a household's own request, what its people share outside (`find#OutsideShares`, `end#OutsideShare`) and
what each guest reaches there (`find#GuestThings`, `end#GuestThing`), and sets a guest's last day (`store#GuestLastDay`). It adds no entity.

Who organizes a household gives others what they hold there or what their own starting bundle lists. So a permission that a bundle starts with later on,
in a household that is there already, keeps nobody from inviting. The extra bundles (the money) keep their rule.

## Households that a household trusts (December 2026)

A household's organizers name others that it trusts (`mantle.party.HouseholdServices.get#TrustedHouseholds`, `add#TrustedHousehold`, `end#TrustedHousehold`). It is
a `PartyRelationship` of the new type `PrtTrustedHousehold`, from the household that trusts to the one it trusts, `OrgHousehold` on both sides. `add#` asks for a recent sign-in. The type
is seed data: load it (`moqui load types=seed`) before anybody names one. With none named, the rules around a child below hold.

- No find of a user has such a row, in a business's request nor in a household's (`limitRelationship` of `party/Households.js`), and `create#` and `update#PartyRelationship` refuse
  the type. A service of your own that reads `PartyRelationship` with authorization disabled, for whatever type, leaves it out.
- A rule of your own that asks whether a household trusts another asks `trust()` of `party/Households.js`: `trustedBy(householdPartyId)`, a Set of ids; `forChild(childPartyId,
  householdPartyId)`; and `comesTo(childPartyId, partyId)`, whether somebody lives in a household that the child's trusts. Make one for a piece of work, as it keeps what it read.
- `HouseholdProfile` has a new field, `childWritesTrustedOnly` (`HouseholdServices.store#ChildWriting`), empty for the households there are: their children write first to every guest.
- **What a child loses at the upgrade, with no trust named.** All of it is asked as it is read, nothing is ended or deleted, and it is there again once a household of the child's trusts the other one:
  - A child who lives in one household and is a guest in another: files, folders, drives, calendars, events, tasks, contact books, saved views of the map and live locations that the people there gave them by name, also by an invitation, and those that the child gave them.
    A chat whose only people are the two, a direct one or a private room that the others have left, stays to be read, and nobody writes or calls in it. Rooms with others in them go on, and open no other room or call.
  - What a child shared by name with a guest of their own household does not open for that guest any more, unless the guest lives in a trusted household or the child holds `HOUSEHOLD_GUEST_INVITE`: a tutor
    who lives in no household here loses the child's files, folders, calendars, events, contact books and live location. An adult of the household shares the same thing with the tutor, or puts them on the event, and that stands. So look before the upgrade
    at what children share with guests.
  - A guest with a child's account (`GUARDED_ACCOUNT`) who lives in no household here is such a child, whom no trust covers.
- `party/HouseholdReach.js` has the rules: `reachOf(partyId)`, the parties that somebody may write to first by the households they are in, which an application's `chat-target` asks; `keptApart(partyId)`, those with whom a room counts for itself alone; `apartFrom(partyId)`,
  whose things by name do not reach a person; and `mayGive(partyId)`, whether the user, as a child, may give that person something. A share of your own kind with a person by name asks the last as it is made and `apartFrom` as it is read, and sends its notice to `reachedUsers(userIds)`.
- Who gave a thing is kept from now on, as somebody else may own it: `WorkEffortParty.addedByUserId`, `CalendarShare.sharedByUserId`, `ContactBookShare.sharedByUserId` and `moqui.resource.ResourceDriveMember.addedByUserId`. They are empty in rows of before, which count as given by the owner.
- `org.moqui.chat.ChatServices.get#RoomAccess` may answer `canPost` false for a member who may read: `send#Message` refuses there too.
- `HouseholdInvitation.trustedPartyId`, `HouseholdMember.trustedPartyId` and `HouseholdInvitationShare.thruDate` are new: an invitation that a child made by sharing something of their own with somebody of a household that theirs trusts (`party/TrustedGuests.js`,
  `find#OwnInvitations` and `answer#OwnInvitation`). It has no link. A page of your own that lists invitations offers no new link for one with `isByTrust`.

## Suites of apps (December 2026)

An app root says which suite it is of (`<shell-providers suite="...">`, mr-moqui `docs/ui/Qvt-Client.md`, "Suites"); BOSS's say `business`. Nothing changes for apps that say
none, or on a server with one suite. For code of your own:

- What a shell provider, a nested render or a screen run as an agent's tool sets in `ec.user.context` ends with it. Code that relied on finding it afterwards sets it itself.
- Whom `chat-target` and `call-target` refuse is `refusedUserIdList` of `org.moqui.ui.ShellServices.call#Providers`. Adding up `results` refuses too many where there are two suites.
- `count#UserNotifications` leaves out the topics found only in another suite's shell, as `get#UserNotifications` of the framework does.
- On a page of a suite `sri.getShellData()` and `sri.getShellProviders(kind)` have that suite's apps and those of none. A screen that lets a user choose among all of
  their apps asks `sri.getShellProviders(kind, true)`.

## Links by app (December 2026)

A record of a household opens in a page of the household's suite, by the framework's `moqui.maps.MapRoute` rows with `routeApp` `home`
(mr-home seeds them: `moqui load types=seed`). `mantle.record.RecordRouteServices.get#RecordRoute` says where, for the person and the household in use, and
`open#Record` where a stored link of a household's record leads. Neither says whether a record is there. A business's links are as they were. For code of your own:

- The addresses of Commons' and Comms' pages in BOSS's services are in `mr-boss/service/ironstone/shared/AppPaths.js`. A service that a household's app calls too takes them
  from there: `path` for a page to go to now, which may be null, and `stored` for the link of a mail or a notice.
- A notice of a record that people of a household get too is sent with `noticeLinks` of `mantle/record/RecordRoutes.js`: the business's link and HOME's, of which
  each recipient gets the first they may open (`link` of `ec.makeNotificationMessage()` takes an array).
- `ironstone.commons.PaletteServices.get#RecordLink`, and the `url` that BOSS's services answer, may be null in a household's request. Show the name as plain text.
- `ironstone.shared.ChatterServices.check#RecordUrl` needs `recordEntityName` and `recordId`.
- `Access.js` has `inBusiness(body)`, the other way of `inHousehold`.

## Tasks of a household, and a change of status taken back (December 2026)

A task of no project that a household owns is for the household's people, in a request of the household: a member or child makes, takes, gives, changes and
finishes it, and a guest one that is given to them. To everybody else, an administrator and the person's own business request among them, `get#TaskAccess`
answers that it is not available. Nothing changes for a business's tasks, or on a server with no household. For code of your own:

- `get#TaskAccess` answers `canDelete` (the owner and who manages the project, as before; of a household's task who made it and an organizer) and
  `householdPartyId`. Ask these in place of comparing the owner. `delete#WorkEffort` asks for the first.
- Who sees a task is chosen as it is made: another owner, or a parent of the other audience, is refused with `AUDIENCE_FIXED`, whatever writes the row. A
  household's task has the household as its owner, also when a service names another. Make a sub-task with its parent (`create#SimpleTask`), and not beside it to move it there.
- Only somebody of the household is put on its task, with an account or without (`PARTY_UNAVAILABLE`), also by a write of `WorkEffortParty`.
- `mantle.work.TaskServices.undo#TaskStatus` takes back the user's own last change of a task's status within ten minutes, a business's too. For it the audit log
  has the changes of a work item's `percentComplete`, which no history shows.
- A task that a phone adds by CalDAV has the person as its owner, as one made on the screens has, so they may delete it.
- In a household's request a copy of a household's task (`clone#WorkEffort`) is allowed to who may make one there, and nobody but its owner is put on a private task.
- `WorkItemChanged` tells nobody of a change of status of a household's work, and of its other changes those who follow it with changes on.
- The feed of all changes (`mantle.party.PartyServices.send#DataDocumentNotifications`, topic `MantleTask`) tells nobody of a household's task any more, nor
  subscribers of the topic. Notices it has sent already stay. For your own notice of such a task follow it with changes on, or ask `get#UserTodayItems`.
- `nameHere` of `HouseholdTasks.js` and the history of a task name who left the household too, to its members and children. A guest reads "Someone".
- The words of a status for a person come from `mantle/work/StatusWords.js`: a home's (To do, Working on it, Waiting, Done, Skipped) in a household's request or for
  its record, and the description of the status otherwise.

## Today of a household (December 2026)

In a household's request `mantle.work.WorkEffortServices.get#UserTodayItems` answers the day of a home: its service description has the scope and the fields. A business's
answer has the fields it had, and nothing changes on a server with no household. With one, for a business:

- An event of no organization that is in a household's calendar is the household's. It is not on the business's Today or in its badge, also for who is on it, unless
  it is in a calendar of the business or of the person's own too.
- Tasks of the purposes in the enumeration group `EngTaskOwnService` are left out of Today everywhere, and `undo#TaskStatus` takes back none. The group is seed data and empty. If
  your component works tasks of a purpose by its own service and shows them by its own today-source, add an `EnumGroupMember` for it.

For code of your own:

- A today-source is given `householdPartyId` in a household's request alone. Answer the household's items then, with `itemKey` (`<entity>:<id>`), `group` and `actions`. Your version
  of a thing takes the place of Mantle's by its `itemKey`, with all of its occurrences when it is an event (`instanceStart`). Whoever calls the service for a home gives with each
  source the `appKey` of its app, which the shell data has on the app.
- `mantle/work/WorkScope.js` has the condition of what is on Today (`onToday`, `eventsElsewhere`). Use it in a count of your own, as a count with authorization off has no filters.
- Which calendars a person has turned off is read by `mantle/work/CalendarRail.js`, which was in `mr-boss/service/ironstone/commons`.
- `snooze#UserTodayItem` puts off for a person, in a home's request, also what they have no part in: a private task of theirs that nobody is on, an event of the household's
  calendar, a task that anyone can do. It is kept in the new entity `mantle.work.effort.WorkEffortSnooze`, whose table is made at the next start, and not as a row of `WorkEffortParty`.
  A query of your own that leaves out what is snoozed reads both, this one only for work the person has no part in.
- With `wholeHousehold` the service gives a member or child the household's tasks that others have too, and each item says `inHousehold`.
- `get#ShellCounts` takes `withToday` false, for a counts service of your own that counts the day of the household its page is in. Of who is in several households a push cannot
  know it: name the counts in a list `byPage` in place of a number, and the page asks. A count that is null is one that could not be counted.
- A private task that is made or changed with nobody on it publishes the counts of its owner.
- The photo of a user is at `/apps/userPhoto?userId=` for every app, and the address under Commons' settings is gone. An existing database needs the row `STRT_AVATAR_URL` of
  mr-boss's `BossSetupData03CommonsAndPermissions.xml` loaded, or avatars show initials. Who is shown whose photo is `Photos.js` of `ironstone.commons`: a client of a project sees their own alone.

## Tasks, pages and contacts in a household's request (December 2026)

HOME mounts BOSS's Tasks, Notes, Knowledge and Contacts. Load the seed data (`moqui load types=seed`): it has a changed row filter of `MANTLE_PRIVATE_CONTACT`, and mr-home's link pages and
grants. The table check adds `RecordLinkScreen.forHouseholds`. Nothing changes for a business's request or on a server with no household. For code of your own:

- **Relationships.** In a household's request a person finds the relationships of the types Contact, Friend, Spouse and Child between people and contacts they see there, and gives no other type
  (`limitRelationship` of `party/Households.js`). A view of your own with `PartyRelationship` in it needs aliases for `fromPartyId`, `toPartyId` and `relationshipTypeEnumId`, or its
  find is refused; `OrganizationRules.spec.js` names the views that lack one.
- **Contacts.** `party/HouseholdContacts.js` says what a contact is to who asks: their own (`mine`), one the household shares (`household`), or somebody of the household. A shared one is a party
  that the household owns, in its contact book until it is deleted, and is changed, merged and deleted by `HOUSEHOLD_CONTACTS_EDIT`; `CONTACT_ADMIN` counts for nothing there. `share` puts a copy of one's own among them,
  or answers the one that is there; one's own is not merged into a shared one.
- **What is kept with a contact.** Notes, messages, history and files are on the page of the household's contacts and of one's own, and on nobody's page who is of the household (`keepsRecords`). Pass `withRecords` to
  `get#RecordLinkInfo` where your code reads or writes what is kept with a record. Of messages each person has those they take part in, of whatever type. `get#FullCalendarData` leaves out an event that is there only
  by somebody else's calendar and that the user may not open; a business has it as Busy.
- **Pages.** A request of a household knows the household's space and the person's own notes, whatever other space they may read at work (`party/HouseholdPages.js`, by service ECAs on the framework's
  `get#WikiPageAccess` and `get#WikiViewScope`, so for every service that asks them). Reviews, publishing and spaces of one's own are refused there.
- **Tasks.** `HouseholdTasks.js` has whom a task may be given to (`choices`) and who sees it in words (`seenByText`). A refusal in a household's request names a task and has no id: take the words of
  `StatusWords.js` (`refOf`, `missing`). A guest reads the comments of a task they are on.
- **Who is told of a change.** An app of households has its row of `RecordLinkScreen` with `forHouseholds` Y. It is asked about a household's records alone, so it makes nobody a reader of a business's.
- `HouseholdServices.rename#Member` changes the name of a person of the household who has no account.
- Ask `Access.js` (`holds`, `projectClient`) and not `ec.user.hasPermission` in a service or a screen that a household's app may call: a permission from work counts for nothing there.

## Calendars and files where households are (December 2026)

HOME mounts BOSS's Calendar, Files and their settings. Load the seed data (`moqui load types=seed`) for the links to them. Nothing changes on a server with no household. With one, for a business:

- What a household owns (its calendar, its drive, its contact book) is shared with somebody of that household alone, whichever suite asks (`party/HouseholdShares.js`). The members of its drive are its
  people: `add#DriveMember` and `remove#DriveMember` are refused there. A business shares its own things with no household's group: the framework's services that list the groups to share a report with
  or to send one to leave it out, and those that save a definition or a schedule refuse it (`service/ReportHousehold.secas.xml`).
- Who leaves a household loses what its people shared with them by name (drives, files, calendars, contact books), but between two who also work for one business or are in another household together, and
  on the drives of a business (`party/HouseholdThings.js`).
- A link of a household's file or calendar is given by who has `HOUSEHOLD_LINK_SHARE` in it, after a [recent sign-in](https://github.com/moqui/mr-moqui/blob/master/docs/security/Recent-Auth.md#a-household). A child gives none of
  their own things either, unless a household of theirs lets them. The same is asked for a link into a call (`create#CallLink`) or a chat room (`create#InviteLink`) and to a live location (`create#Share`, `update#Share`), in a
  household's request and of a household's room in any (`service/LinkHousehold.secas.xml`). A guest from outside makes none. So is a later end of a live location's link, and
  `find#InviteLinks` leaves out the address of a room's link (`pathWaits` where `get#InviteQr` gives it after a recent sign-in). For a child with a guarded account the account's policy (`allowLinks`) counts in every household.
- The upcoming events of Commons' home page and the meetings of Comms' leave out what is in a household's calendar alone, also for who is on it, as Today does.

For code of your own:

- **Files in a household's request.** The framework's `get#DriveAccess`, `get#Shares`, `create#Drive` and `share#Resource` ask `party/HouseholdFiles.js` by service ECAs (`service/FileHousehold.secas.xml`), so every service that asks them
  does. A request of a household knows its drive, the person's own files, a shared drive that only its people are on, and what they shared. A drive of the person's own stays there when somebody on it left the household. The drive of the records, mirrors, drives kept in git and
  a business's drives are not there. A read of drives past these services has to ask `limitAccess` itself. A new drive is a plain folder, or a directory of the server for a holder of `DATABASE_ADMIN`.
- **Whom something may be shared with.** Ask `mayShareWith` before a share of your own is written, `offered()` for a list of user groups to choose from, `groupName` for the name of a household's
  group, whose description says none, and `givesLink` before a link is made or its address is shown. `checkLink` is for a service that its pages call with authorization disabled, which `givesLink` lets through.
- **Events.** `get#FullCalendarData` answers `organizationPartyId` with each event. `WorkScope.js` `eventsHere(events, partyId)` keeps those that belong on a page of the request. `book#Resource` is refused in a household's request.
- `Households.groupIds()` has the groups of all households.
- **Searches of people at work.** `PartyReach.js` `reached(rows or ids)` leaves out who is here by a household alone and who is only an applicant; `search#Person` asks it. Ask it in a search or
  a page of your own that names people. On a server with no household it leaves out only the applicants, as `withoutApplicants` does.

## A new time of an event checks its rooms and equipment everywhere (December 2026)

`update#WorkEffort`, so a PATCH of `/workEfforts/{workEffortId}` by REST too, is refused (`... is booked then: ...`) for an event whose new time clashes with another booking of its room or equipment, and
`restore#EventOccurrence` or a status that sets a cancelled event back is refused where one was taken meanwhile. A client that moves events shows the text or tries another time;
`update#EventOccurrence` with `allowConflicts` keeps both bookings. Mantle's own calls, tasks and production runs are as before.

## Libraries of photos, music, videos and books (December 2026)

The package `mantle.media` is new: libraries, their sources, items, editions and files, collections, shares, and what a person did with an item. The table check makes the tables. Their
enumerations, statuses and the permissions `MEDIA_LIBRARY_ADD`, `MEDIA_SOURCE_USE` and `MEDIA_SHARE_OUTSIDE` are seed data, and so are the row filters (`data/10-seed/MediaFilters.xml`): load them
(`moqui load types=seed`) before anybody makes a library, or a grant with an organization filter set finds everybody's. Nothing changes on a server with no library.
A server that has Media from an earlier build of this release loads them again too: the filters of a kept place (`MediaProgressKept`), the notices, the jobs and the map adapter `homePhotos` came later. The services of that adapter are allowed by
`data/15-seed-initial/Access.xml`, which a seed load leaves out: load it once by its location, or no photo is on a map for who has no wider grant.

- **Who has what** is one rule, `media/MediaAccess.js`: a person's own library, and what a `MediaShare` gives them or a group of theirs; of a household's, in its own request alone. Ask
  `MediaAccessServices.get#MediaAccess` for one thing or a list of items, and in a service's own find take `condition` of `media/MediaScope.js`. Where a photo was taken is `MediaItemPlace`,
  which no find of a user has: `MediaItemServices.get#MediaPlaces` answers it. `MediaFile` and `MediaSource`, with their paths and messages, are found by who contributes to the library, and a creator, a series or
  a tag by who sees an item with it.
- **A source counts while who connected it may** (`MediaSource.connectedByUserId`): they own its drive, or may edit in the drive or in the source's folder; or while its `MediaSourceOffer` is in effect. For a household's library they live there too. Otherwise
  its files are there for nobody, and its items (`MediaItem.mediaSourceId`) for who manages the library. A service that makes a source or an item writes these fields.
- **`get#DriveAccess` answers more.** Where it gives a user nothing at a path, and a file of a library is there that is shared with them with the right to download and with its place, it gives level 1, in a
  business's request too (`settleAccess` of `party/HouseholdFiles.js`, by the service ECA `DriveAccessAtHome`). It gives nothing for the drive or a folder. A service ECA of your own on that
  service runs before or after this one, so let it take away and not add.
- **A drive with no owner and no members** is one of a household's library (`MediaLibraryServices.create#LibraryDrive`). `get#DriveAccess` gives every user level 0 there, also with authorization disabled; a service that has
  checked its caller works in it with `ec.artifactExecution.runAsSystem`.
- **Scans and jobs** ([Media](Media.md)). `data/10-seed/MediaJobs.xml` has four new jobs, which start with the seed data: `scan_MediaSources_frequent` and `drain_MediaWork_frequent` each minute,
  `hash_MediaFiles_daily` and `clean_MediaCatalog_daily` at night. With no library each costs a find. Their limits are the new element `media-library` within `mantle` in `MoquiConf.xml`.
- **Files on a disk open after the first scan.** The tag of a file on a `disk://` drive has another form now, and what is sent is compared with it. After the upgrade such a file opens for nobody it is shared with, nor in the
  library, until its folder was scanned. That starts by itself within a minute of the server's start (`after-startup` calls `ask#DiskScans`), `scans-at-once` folders at a time, and reads the first and last 64 KiB of each file. A server that runs no
  jobs scans nothing: there who manages the library asks for one (`scan#MediaSource`). Items, shares and pictures stay.
- **Rules on Files.** `index#DriveFiles`, `move#DriveMetadata`, `remove#DriveMetadata`, `trash#Resource` and `trash#Location` have a service ECA each (`service/Media.secas.xml`), and a push to a drive's repository a git ECA. On a server with no
  library they cost one look into the cache. Code of your own that writes into a drive past `FileServices` calls `index#DriveFiles` after it, or its files wait for the daily scan.
- **The data tools** (Tools › Data, REST, exports that are not whole) have no entity of the package. An administrator can still read the names of files there, in `DbResource`, as of any file that is kept in the database. The drive of a
  library is named by the library's id and not by its name; `clean_MediaCatalog_daily` renames those there are.
- **People who leave** take what is theirs out of the household's Media ([Media](Media.md#people-who-come-and-go)). `data/10-seed/MediaNotices.xml` has two notification topics, whose links an application adds. An application's own leaving calls `copy#LeavingFolder` in no transaction.
- **New fields.** `MediaItem` has `takenLocal`, `placeholder`, `groupKey`, `fromItemId` and `missingDate`, `MediaFile` has `nameHash`, `trashId`, `insteadOfFileId` and `keptDate`, and `MediaSource` has the scan's claim and problems, and `emptyPaths`. The index
  `MEDIA_ITEM_TAKEN` is on `takenLocal` in place of `takenDate`, and `MEDIA_FILE_WORK` on the step and the file's date: on a database with the earlier ones drop both, and the table check makes them again.
  `MediaItemFormer` is new, and `MediaFile.trackOrder`: what an album or a book was before somebody said that it is the other, and the order of an audiobook's parts. `MediaProgress` has `savedMillis` and `priorMillis` for `savedAt` and `priorAt`,
  and the index `MEDIA_PROGRESS_KEPT_DATE` for `MEDIA_PROGRESS_KEPT`, which had the name of its table; a database with these of an earlier build of this release may drop them.

## Renewals stop where a gateway may not be used (December 2026)

A renewal of a shop subscription is no longer charged through a payment gateway that is disabled for the organization or whose
binding (`PaymentGatewayOrganization`) has ended, nor through one that the organization has no binding for and none of its stores
names. The subscription is then Renewal payment due and the customer is asked for another card. Before the upgrade, look for contracts
in effect whose card (`PaymentMethod.paymentGatewayConfigId`) is kept at such a gateway, and permit it again in Admin, Connections, if
their renewals are to go on. Once a gateway is permitted again, staff retry each waiting renewal in Commerce.

A renewal that was charged although a refund cancelled the subscription, its payment being sent before, is told to the staff who look
after the store's subscriptions. The topic of that notice, `SubscriptionChargedAfterCancel`, is initial data. On a database made
before it, nothing is kept of the notice, and the log says so, until the topic is loaded, with the server stopped:

```
moqui load location=runtime/components/addon/mr-mantle/data/15-seed-initial/CommerceAndShipping.xml
```

and with MR BOSS its `data/BossSetupData06CommerceAndAdmin.xml` after it, which has the notice's link. Mantle's file writes its jobs,
topics and permissions as shipped, so redo a deployment's own changes to them afterwards. The parameters of the subscription
renewal email have a new one, `note`, which says so to the customer and is empty for any other renewal.

## The limit on release files is the namespace's (December 2026)

The files of releases count over all the repositories of an account or a group, against its Git LFS limit; they counted for each
repository alone. Nothing stored is removed: a namespace that is over the limit adds no release file until some are removed or its limit
is raised. Its usage page shows what they take. A deleted repository now takes the files of its releases with it. Where the
database has the foreign key from `SmithyReleaseAsset` to `SmithyRepository`, such a deletion was refused before, so nothing was left;
where it does not, the files of repositories deleted earlier stay stored, and count nowhere.

## A decision names what was read, also from a notice (December 2026)

An approval, a refusal or a return of a timesheet, an allocation, an attendance correction, a pay adjustment or a budget's draft names
the revision that the person read (`recordRevision`), and is refused when the record changed since: with `REVISION_CHANGED`, or with
`REVISION_REQUIRED` when it names none. The pages of BOSS and Marble send it.

The notices Timesheet to Approve (`TimesheetApproval`) and Allocation to Approve (`AllocationRequest`) that were sent before the upgrade
do not have it. Approve and Refuse on such a notice answer "Open it to decide", and nothing is decided: the approver opens the notice's
link and decides on the page, which marks the notice read. Nothing is to be loaded or changed, and no request is lost. The notices of
the other kinds had the revision already.

A program of yours that calls these services as a person (`approve#Timesheet`, `return#Timesheet`, `approve#`, `reject#` and
`staff#Allocation`, `decide#Correction`, `decide#Adjustment`, `change#BudgetState` to approve) reads the record first and sends its
`recordRevision`: `get#TimesheetAccess` or `find#Timesheets`, `find#Allocations` or `get#TeamPlan`, `find#Attendance` or `get#Day`,
`find#Adjustments` (its `revision`), `get#BudgetAmounts`.

## Order, promotion and message limits (January 2027)

Nothing is to be loaded. What may be refused now that was not:

- `update#OrderRecur` called by a person for a sale needs `SALES_RECURRENCE_MANAGE`, and `RECEIVABLE_EDIT` to turn automatic
  invoicing on. Look whether a group of your own that changes the schedule of recurring sales has them. The status operations of an
  order (`apply#OrderBatchItem`, Marble's Hold, Close and Complete) leave the base of a recurring order to its Schedule, Pause and End.
- A store order priced with a promotion or code that has ended since is not placed until it is repriced. A checkout that was submitted,
  a registration whose payment was begun and a quote that was issued before the end keep it, and so does a part whose promotions staff
  turned off (`disablePromotions`), which keeps the discounts it has.
- A message of store orders holds at most 2 MiB, and an order in one at most 200 lines, as an import file does. An X12 receipt holds at
  most 2,000 transaction sets. Ask a partner who sends more to send it in parts.
- An award whose budget could not be checked is stopped. Before, it went on as if the budget were decided at the order's approval.

## Mail routes, tracking links and names (January 2027)

Nothing is to be loaded. What may be refused or answered otherwise now:

- A mail route of a service queue (Customer Service, Settings, Channel routing) takes a mail account that the queue's organization
  owns (`EmailAccount.ownerPartyId`), one that the editor owns or is a member of, or one on the organization's routes already, and an
  identity of such an account. A shared account with no owner organization is offered only to its members: set its organization. The
  routes in effect go on as they are.
- A tracking link goes to a host only while that is a host of the organization's sites or on its list of allowed domains. When a host
  was taken off the list or a site's host was changed, the links to it go to their safe destination, or to the page that says that the
  link is not available. Set the destination of those that are still in use.
- A name or a description of a Smithy group, repository or fork with a word that the site's rules censor is refused, as with a word
  that they block. What is stored stays until its next change.
- `send#ContactListEmail` leaves out who withdrew marketing email for the list's organization or for every one, whatever consent the
  person gave another organization since.

## Requests, transfers, calendars and checks (January 2027)

Nothing is to be loaded. What may be refused now that was not:

- The parties of a request are changed in Marble (Edit Request, Assignments, a party's Requests) by who may change them by REST: in
  its project one who may work there, with no project `ADMIN` or a holder of `PROJECT_MANAGE` in its organization, a support case by
  its own rule, and an organization's purchase request as before. Give `PROJECT_MANAGE` to those who hand out requests of no project
  in Marble. A page of your own that adds a party asks `RequestPartyPeriods.js` `requireChange(requestId, roleTypeId, newPartyId)`.
- A shipment of the transfer type is between facilities of one owner, also when it is made or changed by hand, packed or shipped
  (`OWNER_MISMATCH`). One that is open between two of your organizations is cancelled and made as a sale. What has shipped is received.
- `create#ShipmentLoadsForOrders` with no operation key needs `SHIPMENT_LOAD_EDIT` and a facility of the user's organizations.
- `TaskServices.get#FullCalendarData` answers a range of at most 400 days, as the calendar of events does. Of either only a service of
  Mantle's own asks for more: with `maxRangeDays` 0 or over 400 a screen, a REST call or a service of your own has 400 days a call.
- An optional step of a checklist is skipped once the steps that it waits for are done. An operation key that is used again with another
  time, reason or file of a check, or with other people for the roles of a work order, is refused (`OPERATION_KEY_CONFLICT`).
- A technician who reads a procedure only for the work given to them reads its published instructions, not a draft.
- A team member's own calendar is given to their participation when it has working hours or the user may see it. The one it has stays.
