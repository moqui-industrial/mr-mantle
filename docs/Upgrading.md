# Upgrading an existing database

The table check adds new tables and columns on start, but never changes a primary key (mr-moqui
`docs/Run-Deploy.md`, Upgrading). A Mantle entity whose key changed needs its table rebuilt once on a database made
before the change. A new database needs nothing.

## Posting and operation references

Move the result pair on PostingOperation and the framework OperationReceipt from resultEntityName and
resultId to resultRecordEntityName and resultRecordId. Keep the operation key, fingerprint and replay data
unchanged. Resolve composite results to their owning record using the stored result and the original transaction.
Use the email ID for email deliveries, the order ID for sales decisions and the owning store or promotion ID
for settings. Where the old result lacks a complete key, report it for review and leave both fields empty.
On AccountingPeriodRunResult and BudgetCommitment copy sourceEntityName and sourceId to recordEntityName
and recordId. On commitments move sourceRevision and sourceItemId to recordRevision and recordItemId.

## Party and marketing campaign notes

Give each old note its own communication event ID. Keep its date as `entryDate`, its text as
`body` of type `text/plain` and its author as `noteUserId` and, where known, `fromPartyId`.
Use `Comment`, `CmtWebForm`, `CeSent` and `isRecordNote=Y`. A party note explicitly marked
external keeps `RecExternal`. Use `RecInternal` when the audience is uncertain.

File each party note through `CommunicationEventParty` with the subject party and `_NA_` role,
even if that party wrote it. Link a campaign note through `CommunicationEventRecord` with
`mantle.marketing.campaign.MarketingCampaign` and the campaign ID. Switch callers of the
party note services to `communicationEventId` for edits and removal. Compare row and link counts
before retiring `PartyNote` and `MarketingCampaignNote`.

Rebuild the party and communication event search documents before reopening search. Only a
public note linked exclusively to the party can supply its shared search text. Staff searches
also match restricted notes in the database under the party's access rules. The shared index
never needs their text for suggestions or snippets.

## Request messages and field audiences

Before switching readers, convert each `RequestNote` to a `Comment` linked by `RequestCommEvent` with
`isRecordNote=Y` and `audienceEnumId=RecInternal`. Preserve the entry time and body, the author's user and party
when known, and any legacy item sequence as a line at the start of the body. Use the communication event ID for edits.

Map `CfaInternal` and `SkaInternal` to `RecInternal`, `CfaCustomer` and `SkaCustomer` to `RecExternal`, and
`SkaPublic` to `RecPublic` on form fields, form purposes, knowledge sources and case relation snapshots. Preserve
each snapshot's own audience. Convert `CpServiceInternal` to the event's internal audience before removing that purpose.
An unset audience stays internal. A customer still needs access to the case and the message.

## Payroll and form references

On `PayrollInputSource`, copy `sourceEntityName`, `sourceId`, `sourcePart` and `sourceRevision` to
`recordEntityName`, `recordId`, `recordPartCode` and `recordRevision` respectively. Preserve `sourceKey`
and `activeSourceKey` exactly, including the empty active key on released inputs. Pass
`recordEntityName` and `recordIdList` to `check#SourceUse` and `release#Sources`.

On `FormPublication` and `FormInvitation`, copy `contextEntityName` and `contextId` to
`contextRecordEntityName` and `contextRecordId`. Keep the invitation's subject fields
`recordEntityName` and `recordId` separate. Review incomplete context pairs before loading.
A recipient inherits the publication's context when the recipient omits both context fields.

## Order, work and facility notes

Convert each note to a separate `CommunicationEvent` with type `Comment`, `isRecordNote=Y`,
the original timestamp as `entryDate`, the original text as `body` and the author as
`noteUserId` and, where known, `fromPartyId`. Retain the note's audience. Facility notes
are internal. Review missing or ambiguous audiences as internal until resolved.

Use `OrderCommunicationEvent` for each order note and `WorkEffortCommEvent` for each work note.
For a facility note, use `CommunicationEventRecord` with `mantle.facility.Facility` and the facility ID.
Copy the order's organization and buyer organization to the order link and the corresponding
`noteOrganizationPartyId` and `noteBuyerOrganizationPartyId` on the event, with its `noteOrderId`.
Reload the organization and client filters and remove the old note filters.

The edit and delete actions take `communicationEventId` instead of a timestamp. New order notes
default to internal. An explicit `internalNote=N` shares a note with external parties, including
a drop-ship supplier. Set `WorkEffortUpdate.audienceEnumId` and its status event's audience
to `RecExternal` for `clientVisible=Y` and `RecInternal` otherwise.

## Production and product references

In `ProductionCostEvent` and `ProductStandardCostComponent`, move `sourceEntityName` and `sourceId`
to `sourceRecordEntityName` and `sourceRecordId`. Use the full entity name and its single primary key.
Check that each standard cost's rate ID resolves to the historical `WorkCenterRate` row before dropping
`sourceFromDate`. In production events also move `rateEntityName` and `rateId` to
`rateRecordEntityName` and `rateRecordId`. For subcontract order item rates use the order header
and `orderId`, keeping `orderItemSeqId` on the event.

For production events sourced from `InvoiceMatchLine`, resolve the old
`invoiceMatchId|invoiceMatchLineSeqId` against the match lines. Store `mantle.account.invoice.InvoiceMatch`
and its ID as the source and the line number separately in `invoiceMatchLineSeqId`. Use that same
parent pair for match line rates. Flag unresolved or ambiguous keys for review. Backfill
`invoiceMatchLineSeqId` with `_NA_` for all other sources before rebuilding the unique index.

Rename `ProductCatalogOperationItem.resultEntityName` to `resultRecordEntityName`, preserving
`resultRecordId`. Where only `resultProductId` was recorded, set the pair to `mantle.product.Product`
and that ID. Copy `ContentEditConflict.contentEntityName` and `contentId` to `recordEntityName`
and `recordId` respectively.

## Record types and attachments

Reload registrations and artifact grants after moving `RecordLinkType`, `ConfidentialRecordType`
and `RecordFollower` from `mantle.party.communication` to `mantle.record`. Keep the tables and keys.
Rewrite full entity names in existing links and audit history. A dynamic parent uses
`parentEntityField` for its full registered name and `parentField` for its single key. Both
values must be present. The `siteField` rule requires an active, unsuspended membership of the
published site, in addition to any narrower rule on the registration.

Check the type and ID together when following a `RecordContent` reference. An invoice attachment
uses the invoice's participant scope. Keep its old file location and map the old attachment ID to
the new ID. Keep each relying action's protected use independent of the working file and the trash.
Use `mantle.record.RecordServices.verify#RecordContent` to check bytes after authorizing the record.
A missing digest gives `notRecorded`. Reconcile missing, mismatched and unverified imports before reuse.
An observation during import does not establish what was issued earlier.

For each registered attachment host with a `contentPath`, move plain attachment rows to
`mantle.record.RecordContent`. Map each source table and complete key to a distinct
`recordContentId`, even when two parent types share the same ID. Keep the parent type, ID,
audience, author and effective dates. Remap stored links and trash entries to the new key.
Store only `PcntInternal` and `PcntUserDefined` party uploads here. Keep logos, identity
documents and other named party slots on `PartyContent`. Preserve application panel sharing
as `RecExternal` only when `panelShared` was Y. Only recruiters can read the whole application
record. Panel members use the interview service for the specific files shared with them.

Keep working copies under the configured content root in the registered parent folder,
then `<parentId>/content_<recordContentId>/<filename>`. Copy a verified legacy working file
to this location or read the verified protected import by its use ID. Unlinking an obsolete
reference leaves bytes outside the registered location untouched. A party merge copies active
uploads under the surviving party and retains the original protected uses on the retired party.

For each claim line, map `ExpenseClaimItem.receiptContentId` to the new attachment ID.
A submitted claim keeps one `ExpenseClaimReceiptEvidence` per line and file, with the
submission ID in `ExpenseClaim.receiptRevisionId` and the approval revision. Keep earlier
sets when a claimant withdraws, edits or resubmits. Do not reconstruct an old approval's
evidence from today's draft files. Treat missing or unverified files as unresolved.

Keep claim drafts under `dbresource://mantle/expense-claim/`, outside the generic
invoice drive. Access both drafts and submitted receipts through the claim service.
If submission reports `STALE_RECEIPT`, review the changed file, attach that reviewed copy
again on the claim line, save and resubmit. Each submitted version remains available through
`get#ClaimReceipt` with the claim, attachment and receipt revision IDs. Retain invoice and
claim uses indefinitely unless an applicable retention date has been established.

## Seller orders and shipments

Keep parts for the same internal seller on one order. Keep independently entered orders separate.
Use the payment recipient's order as lead. Without a shared payment, use the first part's seller.
Only that order keeps the customer number. Link each sibling directly with `leadOrderId`.
Keep the existing part and line keys under their new orders and remap dependents by both keys.
Check that all order totals still add to the original amount. Use the currency's smallest unit
and distribute any rounding remainder to the largest fractional shares first.

Before enabling the filters, stamp header, part, item and scoped children with the seller
(or internal purchaser) and any distinct internal buyer. Match each shipment source to one part,
its vendor, stock owner and dispatch and receipt organizations. Resolve conflicting evidence
before loading it. Keep the shipment and package records shared. Load the new filter definitions.

## Payments collected for another seller

Mark a payment as shared only when its order is the lead, the recipient owns that order
and the orders have a common customer and currency. Leave ordinary payments unmarked.
Use invoice billing to identify each shared application's `sellerOrderId` and
`sellerOrganizationPartyId`. The invoicing seller gets a `PaymentOrganization`, with
no bank leg unless it actually moved money. Match each incremental cash posting to its
successful capture by `AcctgTrans.paymentGatewayResponseId`. Keep one bank leg per
movement role for the total captured. Resolve missing or ambiguous links before posting.

Enable the due-from and due-to accounts for each participating organization's chart and
map `GatDueFromOrg` and `GatDueToOrg`. The default chart uses 127000000 and 217000000.
Reconcile the two balances at the application's exchange rates. Reverse an application
in both books before refunding that seller's share from the collecting bank.

Set `supportsMultipleCaptures` only for gateways that accept partial captures on one authorization.
Otherwise the first shipment captures the balance and later invoices use the credit. Keep successful
capture responses with their invoice and authorization expiry. Resolve unknown outcomes before a retry.
When the last seller cancels after a partial capture, review captured cash before releasing the authorization.

## Payment books and bank accounts

Keep one payment and one row per application. Move GL overrides, the posting result and
exchange-rate evidence to the relevant `PaymentOrganization`. Keep the payment method
references on the shared transaction for the gateway. Match each internal account to
its own `PaymentLeg`, by payment, organization and physical role. An internal transfer
can have two legs in the same organization. A refund reverses the movement and keeps
the original book direction.

Load the existing postings and original amounts before attaching the legs. Match each
statement entry by account, payment, leg and posting. Preserve the bank file, deposit
and reconciliation status on the leg. Set the statement owner from the account. Resolve
ambiguous private state before allowing any postings or statement matching.

Stamp applications, content and gateway responses with the payment parties and override
in `scopeFromPartyId`, `scopeToPartyId` and `scopeOverrideOrgPartyId`. Use the source
invoice for credit applications. Reconcile both standard and customized grants, including
filters on finance and settlement views. A grant on the header alone does not cover books,
legs or nested views. Use the book for reports and aggregate applications by the original
document ID before joining the book.

## Bank statements and payment postings

Stamp each `PaymentMethodTrans.organizationPartyId` from its bank account owner. A payment
match also needs the matching `paymentLegId`. Resolve it by payment, organization, account and
incoming or outgoing role. Review ambiguous entries before enabling the statement filters.
Preserve each bank's match and closed statements separately, including the two sides of a transfer.

Link each leg to its cash transaction, keeping reversals and the rate of its book. Resolve a
partial posting by the missing book and purpose before undoing the application. The posting
services complete missing sides under lock. Reversing an incomplete pair fails, so an operator
can investigate its missing history before either book changes.

## Invoice books

Keep one invoice and one set of items and applications. Load the original commercial
parties, issue dates, totals and shared status on the header. Create an
`InvoiceOrganization` for each participating book, keyed by invoice, organization
and direction (`receivable` or `payable`). Use the original direction on credits.
Resolve any conflicting override or ledger information before allowing access.

The header of a received bill is finalized. Copy the buyer's receipt, approval, outgoing
payment and bill-through states only to its payable row. Copy the seller's receipt of
payment or write-off only to its receivable row. A later buyer approval leaves the
seller's sent or acknowledged status intact. Keep approval stamps, contributors and
posting results with the book they came from. Never infer approval from an issue or a
payment. Verify the existing postings by organization and invoice without reissuing.

For direct reads, copy the header's `fromPartyId`, `toPartyId` and `overrideOrgPartyId`
to `invoiceFromPartyId`, `invoiceToPartyId` and `invoiceOverrideOrgPartyId` on
items, parties and attachments. Reconcile customized initial grants against
`OrganizationFilters.xml`, reload `15-seed-initial/Documents.xml` and rebuild invoice
and payment search documents. Keep header filters and private book filters together.
Use `InvoiceAndOrganization` for a book's status and `sharedStatusId` for delivery.
Apply the direction and organization predicates before aggregating totals. For
a Java snapshot see the framework's `plans/data-model-review/import/README.md`.

## Document organizations and filters

Before restarting writers, fill the new scope fields and reconcile missing and conflicting
evidence. For Java sources supply the snapshot time as UTC epoch milliseconds with
`--set java-owners --owner-as-of MILLIS`. Keep the same cutoff on resume. Reload
`data/15-seed-initial/OrganizationFilters.xml` explicitly on an existing system. An
ordinary seed reload skips these initial grants. Verify both the user's organizations and
the active organization with direct and joined reads before reopening access.

Use the internal organization of the original period for a budget or tax statement.
Keep the statement's filing party separate. Copy the budget organization to items,
details, revisions, impacts, scenario applications, reviews, parties and content.
For returns record the internal vendor or customer at creation. For two internal
participants set `intercompany=Y` and leave the single owner empty. Otherwise set
`intercompany=N`. Copy only the original internal participants to the return lines,
billing, contacts, parties, content and system messages in `returnVendorPartyId` and
`returnCustomerPartyId`. Keep each authorization decision private to its own
organization. Later membership changes never grant access retroactively.

## Request and work organizations

Pause intake and scheduling while assigning the new `organizationPartyId` fields.
For existing MR requests and requirements use the original internal organization from
the dated `OrgInternal` assignment. Confirm it against the serving queue, project,
facility and store when those links identify a service organization. Use the owning
ancestor for a room without an owner. Keep the dated rows as evidence. New requests,
requirements, visibility checks and reports use the field. Resolve disagreements before
enabling access. An unassigned request may acquire its organization once, including
when Customer Service opens a case. A confidential `RqtHrCase` always keeps it empty
on the request. Its organization stays on `PeopleCase`.

For a work root use its original internal owner. A project held for an external client
takes the internal vendor at creation. Maintenance and legacy production may use
their facility. An event offered for registration takes its `RegistrationEvent`
organization. Leave personal tasks and calendar events unassigned. Copy each root's
organization to its work tree and the production run lines, gates, quantity events and
cost allocations. Copy the offer's organization to its tickets, terms, communications,
reservations, registrations and their actions and content. Preserve the original
`ownerPartyId` and business assignments. Later changes in these roles have no effect on
the organization.

For a Java snapshot use `--set java-owners` for the headers. Review ambiguous source
links and unknown owners before enabling scoped reads. Reconcile request, requirement
and project counts by organization, rebuild the search indexes and verify confidential
cases remain absent from ordinary request results.

## Stock movement and count organizations

Before resuming writes, populate the required, immutable `organizationPartyId` on each
`AssetReceipt`, `AssetIssuance` and `AssetDetail`. Use the internal asset owner at the
movement, falling back to the owner of its facility at that time. Recover pre-sale
ownership from the transfer or audit history for serialized stock. A correction or
cancellation takes the original movement's organization. For a fully rejected delivery
with no asset, use the final shipment destination facility's owner.

For `PhysicalInventory` use the facility owner when the count started. Copy it to each
`PhysicalInventoryCount` line. Keep the counter's `partyId` separate. Resolve missing
owners, inconsistent source links and mismatched line facilities before loading.
Reconcile quantities and postings by organization. Later moves and changes of owner
leave existing movements and counts in their original organization.

## Store transaction ownership

Before enabling scoped reads or resuming jobs, populate each existing MR transaction's
`organizationPartyId` in its original organization. Use the store's organization
at the time of sale for `StoreCartAccess`, `StoreCheckout`, `StoreRecurringContract`,
`StoreItemFulfillment`, `StoreDownloadGrant` and `ProductReview`. Verify that the
checkout's cart and the grant's fulfillment identify the same store and order.
Copy the contract's organization to each `StoreRenewalOccurrence`.

For a `Subscription`, verify its contract if the resource instance identifies one.
Otherwise use the order's store or, on a storeless order, the vendor of the
order item's part. Without a specific part, require a single internal vendor.
Reconcile counts by organization and record type. Keep missing ownership empty,
report ambiguous or conflicting sources for review, and withhold access until
resolved. A store with transactions keeps its organization. Start a separate
store for trade under another organization.

## Product and store settings

Rebuild the five settings tables and retain a full key map. Give each row a new
sequenced ID, including expired, future and withdrawn periods. Preserve each start,
end, value, change reason and known author. Leave unknown authors empty. Review
overlaps within a scope before resuming writes.

| Entity | Former key | New key |
| --- | --- | --- |
| ProductCatalogSetting | organizationPartyId, fromDate | productCatalogSettingId |
| ProductVariantSetting | organizationPartyId, fromDate | productVariantSettingId |
| ProductPricingSetting | organizationPartyId, fromDate | productPricingSettingId |
| ProductStoreSetting | productStoreId, settingTypeEnumId, fromDate | productStoreSettingId |
| ProductStoreEmail | productStoreId, emailTypeEnumId, fromDate | productStoreEmailId |

For Java stores, load stores, templates and enumeration values first. Use
`import-snapshot --set java-store-policies` to convert their settings and mail.
Compare values and mail configuration across gaps and at each start and end.
For existing MR data, remap audit keys using the full former key so that store
history follows each setting through its new ID. Check row counts by organization
or store and type. In a clone, the destination must have its own period IDs.

Reload open editors. Product settings saves take the active ID, the original
`lastUpdatedStamp` in milliseconds as `expectedRevision`, and the complete
`scheduleRevision` read with the settings. Store setting and email corrections
and withdrawals select the specific row and its timestamp. Every store save
includes the revision of its tab or grouped policy, even for an empty schedule.

## Process policies and preventive maintenance

Pause process changes, maintenance planning and generation. Save a mapping from each full
old key to the key below. Retain dates, end points, gaps, audit history and withdrawn rows.
Resolve overlaps within each scope before resuming writes.

| Table | Old key | New key |
| --- | --- | --- |
| WorkEffortProcessPolicy | workEffortId, fromDate | workEffortId |
| WorkEffortStepPolicy | workEffortId, fromDate | workEffortStepPolicyId |
| MaintenancePolicy | organizationPartyId, fromDate | maintenancePolicyId |
| MaintenanceTeamDefaults | teamPartyId, fromDate | maintenanceTeamDefaultsId |
| MaintenanceScheduleTerm | maintenanceScheduleId, fromDate | maintenanceScheduleTermId |

The process policy is one extension per root. Reconcile any root with multiple source rows
before rebuilding. Preserve its original dates, operation key and publication evidence. For
each other table, assign a fresh ID per row. For maintenance policy and team defaults move
`comments` to `changeReason`. Preserve the last editor in `changedByUserId`. Populate
`createdByUserId` only where the original creator is known.

Before retiring `MaintenanceOccurrence.termFromDate`, match it together with
`maintenanceScheduleId` to the exact old term and set `maintenanceScheduleTermId`.
Retain missing references as unknown. Resolve every nonempty unmatched reference before
resuming the job. A later schedule change or reopened obligation retains the original term.

Reopen settings forms to load the period ID, its original `expectedRevision` in milliseconds
and `scheduleRevision`. Plan edits keep the plan revision in `expectedRevision` and carry the
term stamp in `termRevision`.

## Warehouse and purchasing policies

Pause policy and purchase approval changes while rebuilding these two tables. Map each full
old key to a distinct sequenced ID. Keep ended and future periods, original timestamps,
change reasons and audit history. Preserve the last editor in `changedByUserId` where
recorded. Set `createdByUserId` only for a known original creator.

| Table | Old key | New ID |
| --- | --- | --- |
| PurchasePolicy | organizationPartyId, fromDate | purchasePolicyId |
| WarehousePolicy | organizationPartyId, policyType, facilityId, productId, fromDate | warehousePolicyId |

Resolve overlaps within each scope without filling gaps. Consecutive periods can share
a boundary. Keep the warehouse `policyType` and the `_NA_` markers for any facility or
product until the separate K2 scope migration. Match `PurchaseApprovalDecision.policyFromDate`
and the decision's organization to exactly one old purchase policy and store its
`purchasePolicyId`. Leave built-in defaults unlinked. Resolve missing or ambiguous
references before dropping the old date column.

Reload open forms. Replace `expectedFromDate` with the period ID, `expectedRevision`
(the original `lastUpdatedStamp` in milliseconds) and `scheduleRevision` from the read
service. Include the schedule even when no period currently applies. Only the first
create in an empty scope can omit it. Use `correct=true` to amend a selected period
under its own ID. A scheduled change creates a new ID and ends the previous period
at the new start when it was in effect then.

## Scorecards and production settings

Rebuild the four tables with one sequenced ID per old key. Keep the organization, start
and end times, change reasons, audit identities and gaps. For scorecards copy the original
`changedByUserId` to `createdByUserId` when it identifies the author. Leave unknown authors empty.

| Table | Old key after organizationPartyId | New ID |
| --- | --- | --- |
| SupplierScorecardPolicy | fromDate | supplierScorecardPolicyId |
| SupplierScorecardCriterion | metricEnumId, fromDate | supplierScorecardCriterionId |
| ProductionPolicy | facilityId, fromDate | productionPolicyId |
| ProductionReason | reasonCode, fromDate | productionReasonId |

Link each scorecard to the policy at its recorded `policyFromDate` in its own organization
and each measure to the criterion at its `criterionFromDate` for that organization and metric.
Keep the dates as snapshots. Built-in defaults have no FK. Resolve missing or ambiguous matches
before restarting evaluation. Convert the organization-wide production facility marker `_NA_`
to null, and check effective policies at historical run release times.

Reload open forms. Send the selected ID, `expectedRevision` (the original stamp in milliseconds)
and `scheduleRevision` from the read service. A new effective period receives its own ID.
For a correction to a scorecard or production policy period use `correct=true` with that
period's ID and original stamp. Check adjacent periods separately. Production events retain
the code and the classification recorded at the event.

## Segment membership, filters, landing pages and menus

Pause audience edits and publication jobs. Rebuild each table below with a distinct ID for
every old row. Save the old key to ID mapping for audit lookups and scheduled work. Copy original
timestamps, change attribution, end dates, publication states and snapshots without filling gaps.

| Table | Old key | New key |
| --- | --- | --- |
| MarketSegmentParty | marketSegmentId, partyId, roleTypeId | marketSegmentPartyId |
| MarketSegmentFilter | marketSegmentId, fromDate | marketSegmentFilterId |
| MarketingPageSpace | organizationPartyId, fromDate | marketingPageSpaceId |
| PublicSiteNavigationVersion | navigationId, fromDate | publicSiteNavigationVersionId |

Run `import-snapshot --set java-marketing` for Java segment memberships after loading segments,
parties and roles. Preserve a missing start as unbounded. Reconcile overlapping periods within
each membership role, segment filter, organization page space or active menu before resuming writes.
Retain the current menu while its successor is scheduled. Requeue each pending menu activation with
the version ID. A date alone cannot identify a replacement scheduled for the same instant.

Each rejoin and each new filter gets a fresh ID. Earlier audience previews use the membership and
filter effective at the requested time. They cannot recover overwritten legacy values, historical
party status, undated roles or suppressions. Sends check consent again at dispatch.

## List memberships and campaign roles

Use `import-snapshot --set java-marketing` after loading parties, role types, lists and campaigns.
Rebuild the two tables on existing MR databases. Map each old key including its exact start to one
new ID, retaining the dates, status, revision, role, delivery and confirmation settings.

- `ContactListParty` uses `contactListPartyId`. A list and party can have one membership in effect.
  Changing subscription status keeps its ID and an active membership can end and later restart with
  another ID. Keep the consent history and unsubscribe tokens. Resolve overlapping source periods
  before enabling mail. Rebuild the `BossMarketingMembership` search documents under the new IDs.
- `MarketingCampaignParty` uses `marketingCampaignPartyId`. Check for overlapping assignments per
  campaign, party and role. For `MarketingOrganization`, check all parties together and verify the
  effective organization agrees with the campaign. Preserve prior organizations for dated plan prints.
  Offboarding's `campaignResourceId` now names the assignment. Refresh outstanding lists of
  responsibilities instead of reusing the former role and campaign pair.

Starts are inclusive and ends exclusive. Use the new IDs in updates, mailbox actions and campaign
role forms. Current-only service callers without an ID must identify a single effective membership or
role. A stale ID cannot end a later return. Party merges retain IDs and reject incompatible mailbox
roles and conflicting schedules. When two current memberships coincide, the stronger restriction
applies from their first shared instant.

## Contact list policies and mail templates

Run `import-snapshot --set java-marketing` for Java bindings after loading lists, email
templates and wiki categories. For an existing MR database, retain both the old
`ContactListPolicy` and `ContactListEmail` tables as sources while rebuilding the policy
table. Pause list edits and sends until the new periods have been reconciled.

1. For each list sort every start and end across both sources. Give each interval in
   which a policy or a binding applies its own `contactListPolicyId`. Include starts,
   exclude ends, preserve open ends and leave gaps empty. Keep a mapping from every
   contributing old key to the resulting IDs, including all parts of a split period.
2. Copy the active policy's offer, site and opening dates, subscription confirmation,
   purpose, wording, confirmation and notice templates and change attribution. In a
   binding-only interval keep the list unoffered with subscription confirmation required.
3. Map `CONT_SUB_NOT` to `noticeEmailTemplateId`, `CONT_UNSUB_NOT` to
   `unsubscribeNoticeEmailTemplateId`, `CONT_EMAIL_TEMPLATE` to `outgoingEmailTemplateId`
   and `CONT_UNSUB_VER` to `unsubscribeVerifyEmailTemplateId`. Set
   `unsubscribeConfirmationRequired` to Y whenever the verification binding applies,
   even without a template. Otherwise use N. Carry the effective `wikiPageCategoryId`.
4. Resolve overlapping policies or bindings of one type, conflicting notice templates,
   different wiki categories in effect together and unknown types before enabling mail.
   Check each boundary against both source tables, including unsubscribes that use the
   default message. Retire the old tables after reconciling the source keys and dates.

Policy and template edits now take the schedule revision returned by `get#List`, even
in a gap. Include the active policy ID and its last-update timestamp when one exists.
Only the policy editor changes the unsubscribe confirmation rule or newsletter category.

## Tracking visits

Give each `TrackingCodeVisit` its own `trackingCodeVisitId`. Preserve the original tracking
code, visit, source and observation time and retain a full key map for earlier references.
`import-snapshot --set java-marketing` uses the exact Java key, including timestamp
precision, after the referenced visits and tracking codes exist. Compare counts by tracking
code and visit. Multiple observations at the same instant must remain distinct.

## Account categories, tax registrations and return assignments

Use `import-snapshot --set java-business-roles` after accounts, categories, parties and tax
authorities are loaded. Retain each original key and start date in the ID mapping for audit
lookups. When rebuilding an existing MR database, assign one ID per period.

- Give each account and category membership a `glAccountCategoryMemberId`. Preserve its
  percentage, start and end. Resolve overlaps for each account and category.
- Give each registration a `taxAuthorityPartyId`. Preserve the tax ID, exemption, nexus and
  dates for each party and authority. Resolve overlaps before recalculating historical tax.
  Customer and supplier edits use the period ID and the revision read. Older callers may
  still select a single registration by its exact start.
- For MR returns or custom source extensions, give each party and role on a return a
  `returnPartyId`. A return has only one assignee at a time. Keep past assignments when
  someone takes over and give the original assignee a new ID if they return.

## Request and requirement assignments

Use `import-snapshot --set java-business-roles` after loading requests, requirements,
parties and role types. When rebuilding an MR database, give each `RequestParty` row a
`requestPartyId` and each `RequirementParty` row a `requirementPartyId`. Retain the former
keys including the original start for audit lookups. Resolve overlaps within a request
or requirement for the same party and role. Preserve gaps, future assignments and
notification settings. A party returning to a role receives a new ID.

Use that ID for corrections. Pass the request, party and role with the ID to
`mantle.request.RequestServices.update#RequestParty`. Omitting the end preserves it.
Use `endNow` for a current assignment or `clearThruDate` to remove its scheduled end.
A party merge preserves the IDs and refuses overlapping roles or a transfer of
confidential case access. Compare case assignment counts by start in each reporting
period, including reassignments to an earlier holder.

## Record tags

Give each organization a separate `mantle.record.RecordTagDefinition` for every case tag.
The five former defaults appear in the tag choices and are created on first use. Use
`mantle.request.SupportCaseServices.save#CaseTagDefinition` to add or relabel a tag.
Use the organization's `recordTagDefinitionId` in saved reply actions, assignment conditions and case filters.
Pass `recordTagDefinitionIds` to `set#CaseTags`. A saved reply with tag actions must have the same owner.

Map each old assignment to one `mantle.record.RecordTag` with its original ID as
`recordTagId`, the request type and ID as `recordEntityName` and `recordId`, the request's
organization, the matching definition ID, the author and both dates. Reconcile rows, rules
or replies without a clear owner before use. Keep ended periods, including a removal and
reapplication at one timestamp. Reload organization filters in Mantle, Marble and BOSS.

## Historical leave and payroll tables

Use `import-snapshot --set java-people` with the employments, geographies, payroll period
types and adjustment services present. For an existing MR installation keep a map from the
full old keys, including dates, to `employmentLeaveId`, `payrollAdjCalcParameterId` and
`payrollGarnishMinWageId`. Preserve each historical absence even when dates coincide.
Reconcile wage rows with installed US periods only when dates, minimum wage and both
limits agree. Resolve other overlaps before cutover. Payroll selects the parameter by
service and name and the wage by geography and period type on the pay date.

## Salaries, grade bands and benefits

Use `import-snapshot --set java-people` after loading employments, grades and benefit types.
On an existing MR database keep a mapping from each original key to its new ID for audit lookups.
Assign one `employmentSalaryId` per salary, one `payGradeSalaryId` per grade band and one
`employmentBenefitId` per benefit period. Resolve overlaps within each employment, grade or
employment and benefit type before cutover. Preserve cancellations with equal start and end dates.

For every applied `EckPayChange`, set `EmploymentChange.employmentSalaryId` from the salary
started by that change. Match the employment and exact effective timestamp and verify the
amount, currency and frequency against the approved terms. Review missing or ambiguous matches
and later repairs. Leave pending requests unlinked. End a benefit by its ID. The former
`benefitFromDate` input works only when it identifies a single period for that employment and type.

## Sales opportunities and lead sources

Use `import-snapshot --set java-business-roles` after the referenced parties, roles and deals
exist. For each deal, party, role and original start retain the map to `salesOpportunityPartyId`.
Check the selling organization, representative and team separately. A deal can have only one
party at a time in each of these roles. Different contacts may serve together. Reconcile
historical forecasts and pipeline totals at a handover date, and preserve ended roles.

For each existing MR lead source offer map the source, organization and original start to
`salesLeadSourceBindingId`. Keep all dates, including an offer cancelled at its start.
End a role or offer by its selected ID. A returning party or source receives a new ID.
Resolve overlapping periods for the same assignment or offer before switching writers.

## Employment pay history

Use `import-snapshot --set java-people` after the employments and referenced payroll,
invoice and period records exist. Keep its journal so details can resolve their original
employment and pay date to the same `employmentPayHistoryId` on a restart.

For an existing MR database assign one ID per `EmploymentPayHistory` row. Save the former
key and ID mapping. Use it to populate `EmploymentPayDetail.employmentPayHistoryId` and to
translate historical payroll exchange result references. Keep the original detail IDs.
Reconcile detail counts and totals per payment before dropping the copied employment and
pay date from each detail. Investigate missing or ambiguous parent records before cutover.

Historical payslip links now carry the ID in `legacyKey`. A bookmark with the old
`partyRelationshipId|payDate` key opens only when it matches exactly one record the reader
may see. The payroll history CSV accepts an optional `externalRecordId`. For several payments
on one day supply an ID for every payment. Keep each ID stable across files from that
source system for that employment. A changed date, currency or amount for an existing ID
needs review. If a day already has unnumbered payments, reconcile their source IDs before
importing numbered payments for it.

## Position holders, class membership and skill requirements

Use `import-snapshot --set java-people` after loading the positions, job classes, parties, roles
and skill types. For an existing MR database, keep the mapping from every former key to its
new ID for audit lookups. Keep all periods and their terms, including cancelled periods with
equal start and end dates. Resolve overlaps before cutover. Adjacent periods may meet.

- Assign an `emplPositionPartyId` to each position role. Only one employee can hold a seat
  at a time. Other roles permit different parties to serve together. Reconcile employee
  holdings with employment assignments. To end a holding, pass its ID from `get#Position`
  to `store#PositionHolder` with the position and party. A legacy `holderFromDate` must
  identify exactly one employee holding for that position and party.
- Assign an `emplPositionClassPartyId` per class, party and period. A party can belong
  to several classes at once.
- Assign an `emplPositionClassSkillId` per requirement period for a class and skill. Keep
  the start empty for undated Java requirements, which apply from the beginning.
  Changes and removals through `store#JobRequirement` take the latest open period's ID
  and revision from `get#JobClass`. Removal ends the current requirement for that class and
  skill and cancels its scheduled changes.

## Asset assignments, pool memberships and readings

Use `import-snapshot --set java-asset-links` after the assets, pools, parties, stores and
meter definitions are present. For an existing MR database, allocate and retain a distinct ID
for each original row. Preserve the dates, including unbounded starts on pool memberships.

- Give each assignment of a party in an asset role an `assetPartyAssignmentId`. A returning
  custodian or booking approver gets a new assignment. Resolve overlapping periods for the
  same party in a role, and overlapping custodians of one asset, before cutover.
- Give each membership an `assetPoolPartyId` or `assetPoolStoreId`. Qualifying dates may meet
  at a boundary. Rejoining after a gap creates another membership. Supply the ID to change
  or close it. A party's role is part of its pool terms.
- Give each reading an `assetMeterId` and use that ID for corrections and audit lookups.
  Keep the old asset and timestamp to ID mapping for earlier audit records. Different meters
  can be read at the same instant. For one asset and meter, each timestamp accepts one reading.
  For equipment without a model meter, the meter type distinguishes readings. A caller still
  passing `correctReadingDate` must identify the asset and meter unambiguously.

## Work products and equipment

Use `import-snapshot --set java-work-assignments` after the work efforts, products and
assets exist. For an existing MR database retain a map from the original work effort,
product or asset and start date to each new ID. Preserve dates, status, quantities, costs,
comments and earlier audit keys. A clone or a new assignment receives a fresh ID.

- Give each product line a `workEffortProductId`. Check for overlaps within the same work
  effort, product and role. A product can be both input and output at once. Preserve untyped
  lines separately. Rebuild the `MantleInventoryRunConsume` and `MantleInventoryRunProduce`
  documents with their new keys.
- Give each equipment assignment a `workEffortAssetAssignId`. Check assignment dates on the
  same work effort and asset. Also check overlapping equipment holds across open production
  runs and, separately, across active shipments. Denied requests and empty periods hold nothing.
  Meetings reserve their event time. Review `exclusive-asset-booking` conflicts and resolve
  `review-event-schedule` rows against the event times and recurrence before enabling bookings.
- Pass the selected assignment ID for equipment edits, cancellations and decisions. Refresh
  booking requests before deciding them. An old notice without an assignment ID cannot
  approve a new booking of the same equipment for the same meeting.

## Work effort assignments

Run `import-snapshot --set java-work-assignments` after loading work efforts, parties and roles.
Keep one `workEffortPartyId` for each source work effort, party, role and original start. Keep the
source key for audit translation. Preserve the status, invitation details, snooze dates, work type
and position class of that period. Resolve overlapping assignments of one person in one role on one
work effort before import or party merge. A cancelled assignment may end at its own start.

Assignment edits use the ID and the owning work effort, party and role. Refresh old team, event,
work order and picklist forms. Shipment assignment services can still accept an exact original
start when it identifies a single row. Check backdated time entries across a role change, including
the worker's class and work type, customer, vendor and rates in effect at the start of the entry.

## Work contacts and Git links

Map each work effort, address, purpose and original start to a `workEffortContactMechId`.
A cloned work effort gets fresh contact and association IDs. Use `java-work-assignments` for
Java contact links after loading the work efforts, addresses and purposes.

For a project repository allocate one `workEffortGitRepositoryId` per link and original start.
For a branch or tag allocate a `workEffortGitRefId` per work effort, repository, full ref name and
original `linkedDate`. Review missing start times. Preserve the object, actor and end of each link.
Unlink actions require the selected ID. Recreating a deleted ref starts a new link. Past links that
were previously overwritten require a backup or other evidence to recover.

## Work links and sprint history

Separate routing and recurrence first. For each remaining work link keep a map from both work
efforts, association type and original start to a new `workEffortAssocId`. Carry the dates, sequence
and dependency lag. Preserve a membership ended at its start even if the same task rejoined then.
Check for overlapping plan items of one kind on a task and for dependency cycles during any period.
Use `import-snapshot --set java-work-links` once the work efforts exist. Its two outputs each count
the rows belonging to the other as excluded. Review failures before enabling writes.

Sprint scope reports use the association ID and the field change ID. Keep old positional audit keys
with their source records. Map only verified changes to a named membership key and retain the
original actor, change ID and date. Leave an ambiguous actor unknown. Validate a sprint with
repeated membership changes against its pre-upgrade history.

## Released routing operations

Before rebuilding `WorkEffortAssoc`, separate rows of type `WeatRoutingComp`. For each approved
period create one `mantle.work.method.RoutingOperationStandard` with a new `routingOperationStandardId`.
Map `workEffortId` to `routingWorkEffortId` and `toWorkEffortId` to `routingOperationWorkEffortId`.
Keep the dates, sequence, times, batch quantity, units, work center and original release decision.
Split `predecessorWorkEffortIds` in order into `RoutingOperationPredecessor` rows under the new ID,
numbered from one. Verify each predecessor belongs to the same release.

Rebuild the routing `MethodReleaseItem` rows with `lineEntityName` set to
`mantle.work.method.RoutingOperationStandard` and `lineId` set to the standard ID. Match by routing,
old operation ID and original start, using `fromDate` for starts and `previousFromDate` for ends.
Keep the original actions, decision IDs and effective dates. Retain an old-key to ID mapping with
the audit history. Check that each release has exactly one start stamp per approved operation and
that successive periods meet without overlap. Hold missing or ambiguous approvals for review.
Java routing associations lack this evidence and require an explicit review and release.

## Store category roles

Assign a `productStoreCategoryId` to each store, category, role and original start. Keep sequence
numbers and both dates. With a Java source use `import-snapshot --set java-merchandising` after
the stores, products and categories are present. In roles limited to one category, such as the
browse root, resolve concurrent assignments across all categories before cutover. Switching roots
at a boundary ends the old role when its replacement starts. Correct or cancel by ID.

## Store publications

Give every store, product and original start a `productStoreProductId`, retaining all prior
periods, template overrides, exclusions and signature requirements. Java had one undated row
per store and product. After loading the stores and products, use
`import-snapshot --set java-merchandising` with empty link tables. The Java row's
`lastUpdatedStamp` sets its start. A missing stamp needs review. The publication kind stays
empty, which continues to mean published.

Pass the ID and revision from the assortment or preview to change or withdraw a publication.
For a batch send `productStoreProductIds` keyed by product. A successor gets a fresh ID. Removing
a scheduled publication before it starts is still allowed. Withdrawing a live one preserves its history.

## Store assignments

Use `import-snapshot --set java-store-links` with empty link tables after loading their parent
records. Assign one ID per complete old key, including the original start. Store facilities use
`productStoreFacilityId`, store roles `productStorePartyId`, group memberships
`productStoreGroupMemberId` and group roles `productStoreGroupPartyId`. Keep distinct roles separate.
Resolve overlapping periods for the same assignment before switching over.

Pass that ID to correct or end a specific row. A new start without an ID schedules a successor.
A cancelled future assignment remains as an empty interval. To restore an earlier end shortened by a
successor, correct that earlier period by ID after cancellation. A staff member without any current
store limitation has access across their authorized organizations, so verify staff scope at cutover.

## Product parties and subscription terms

Give each product, party, role and original start a `productPartyId`. For each product, subscription
resource and original start assign a `productSubscriptionResourceId`. Load the products, parties, roles,
resources and time units before importing Java rows into empty link tables with
`import-snapshot --set java-store-links`. Keep the item codes, priorities, purchase windows and usage
limits. Resolve overlaps within each role or resource. A period may start when its predecessor ends.

Use the period IDs to change or end assignments. The REST item path is now
`products/{productId}/subscriptionResources/{productSubscriptionResourceId}`. Writes require the same
Commerce permissions and store scope as Paid access. A scheduled term can be corrected in place.
Changing a current term begins a successor immediately. Approval and settlement select the term
effective when the order was placed, falling back to the current time for orders without a placement
date. A subscription's own start remains independent.

## Category parent periods

Give each child, parent and original start a `productCategoryRollupId`. After loading the categories use
`import-snapshot --set java-catalog-links` for Java rows. Retain every period, both endpoints and its
sequence number. Import into empty link tables. The importer checks the source graph only. Resolve overlaps
within a child and parent pair and cycles among simultaneously effective
edges before cutover. Multiple parents and touching intervals are valid.

Use the period ID for corrections, moves, ordering and expiry. A move keeps the other parents and creates a
fresh ID for the new placement. A future placement may still be withdrawn. Reopen saved category trees in
BOSS and Marble to use paths made of category and period IDs. The former child, parent and exact start still
identify a period when unambiguous.

## Work effort recurrence instances

After loading the work efforts, use `import-snapshot --set java-work-links` for the source work effort links.
For every former `WeatRecurrenceInstance` association, write one `WorkEffortRecurrenceInstance` keyed by
the changed event or generated task (`toWorkEffortId`). The old `workEffortId` becomes `seriesWorkEffortId`
and `fromDate` becomes `recurrenceDate`, the start generated by the series or the task's due date.
Resolve duplicate instance IDs and duplicate series and date pairs before cutover. A move or a split
updates that same row. Remove the obsolete association type after moving the rows.

## Product associations

Keep each original source product, target product, association type and start as one `productAssocId`.
Use `import-snapshot --set java-merchandising` after loading products and any referenced routings.
Resolve overlapping periods before cutover. A package can have only one base at any given instant.
An incoming package stays with its original base when cloning a product. Marble's generic association
editor now shows packages and variants as read-only. Use Product packaging and the variant builder
for those changes.

Use the ID and both endpoints to edit an association or a kit component. An old service request can
identify one period by its complete former key. Packaging changes still schedule a successor with
the reviewed revision. The packaging result and scan path identify the association periods used.
Legacy BOM imports now keep the source association ID in `ProductBomItem.legacyAssocKey`. Convert
existing tuple values to their matching IDs before correcting the source dates so a retry recognizes
each imported line. A kit remains a set of dated components.

## Product category memberships

Give each former category, product and start combination a `productCategoryMemberId`. With the Java
snapshot use `import-snapshot --set java-catalog-links` after loading the products and categories.
Preserve all periods because prices and tax may use a past document date. Resolve overlaps before
cutover. Adjacent memberships are valid. Use the ID to correct a start without changing identity.

Update stored REST links to `/products/{productId}/categories/{productCategoryMemberId}`. The list
accepts the former category and date fields as filters. The old category and start path is removed.
DELETE ends the selected period or cancels a future one at its start. Historical periods are retained.

## Product feature applications

For each product, feature and original start assign a distinct `productFeatureApplId`. Load products
and features before running `import-snapshot --set java-store-links`. Preserve application types,
amounts, optional products and dates. Resolve overlaps on the same product and feature before cutover.
Adjacent periods can have different amounts. Price traces reference the period supplying the amount.

Use the period ID to correct dates or end an application. A former product, feature and start must
match exactly one period to edit it. Catalog CSV imports accept optional `productFeatureApplId` and
`productCategoryMemberId` columns for corrections. A cloned product receives new application IDs.

## Feature group links

Load features and groups before running the same `java-catalog-links` set. Keep one
`productCategoryFeatGrpApplId` per category, group and former start, and one
`productFeatureGroupApplId` per group, feature and former start. Keep their application types,
ordering and end dates. Resolve overlapping links before cutover so that a price at a past date
still uses the same feature selection. Pass the returned ID with both endpoints when correcting a link.

## Party contact periods

Give each existing combination of party, contact mechanism, purpose and original start a
`partyContactMechId`. Correct dates by that ID. A return, even at the instant of removal, starts a
separate period. Periods for the same party, mechanism and purpose may touch but may not overlap.

For Java data run `import-snapshot --set java-party-contacts` on a clean target after loading parties,
mechanisms and purposes. Review invalid or overlapping dates. The import preserves `allowSolicitation=N`
and holds an unverified `Y` for review. Check purpose, scope and evidence before recording consent for
that destination. Replacing an address or number does not transfer a grant.

`store#PartyContactMech` changes current use. Schedule a future link with
`create#mantle.party.contact.PartyContactMech`. Use the ID returned by a contact service for edits,
removal and restoration. Removal without a period selector ends only current links. An explicit future
period is cancelled at its start. The former key still selects a period when it identifies exactly one row.
A party merge retains ended and scheduled links on the surviving party, except for guest claims that
explicitly skip contact information. Resolve conflicting schedules and withdrawals before merging.

## Price list parties

The price list version supplies the dates of all its parties. There is no Java table. For existing MR data,
check that each list has at most one party per role. Resolve independent changes in a role by creating
successive list versions before copying the list, party and role triples. An earlier list retirement or
successor can leave an obsolete end date on the old role. Use the list interval for pricing and reporting.

## Facility features

Each room feature now has a `facilityFeatureId`. Give existing MR data one ID for each facility, feature
and original start. This association has no Java source. Preserve prior dates and comments. The room screen
ends only the selected period. Pass its ID to `store#FacilityFeature` to correct a date. A second period
can be scheduled while one is current if their dates do not overlap.

## Facility groups and contacts

Each group membership has a `facilityGroupMemberId`. Each use of a contact mechanism for a purpose has
a `facilityContactMechId`. Correct dates by ID. A return after a gap gets a new ID. Periods for the same
facility and group or for the same facility, contact and purpose may touch but may not overlap.

Use `import-snapshot --set java-facility-links` on a clean target after loading facilities, groups, contact
mechanisms, purposes, parties and roles. The mapping keeps the exact start in each former key, along with the
end and any sequence, extension and comments. Review reversed dates and overlaps before cutover.

Facility contact updates and deletes accept a period ID or the former key. Both operate on current periods.
An edit of a contact without a purpose or period ID affects every current purpose of that contact. Replacements
retain scheduled end dates and return `facilityContactMechIdList` and, for a single link, `facilityContactMechId`.

## Facility roles and booking approval

`mantle.facility.FacilityParty` assigns one `facilityPartyId` per facility, party, role and start. After loading
facilities, parties and roles, import existing Java assignments through `import-snapshot --set java-facility-links`.
Resolve overlaps on that business match. Different roles and parties may serve at once. The views
`FacilityGlApplAccountOrg` and `FacilityAndPartyDetail` keep their previous `facilityPartyId` alias for the
party and expose the assignment as `facilityPartyPeriodId`.

`store#ResourceApprover` returns the selected facility period ID. Pass it to correct a start or end just that
assignment, including a scheduled one. An older caller can end a period by exact start or select the current
period by facility and party. A party merge checks for conflicting periods before transferring any roles.
For an active or scheduled booking approver, the caller needs the same policy access as a handover.

## Badge scans and party measurements

Use `partyBadgeScanId` from `scan#PartyBadge` to identify a scan. Two scans can share a badge and timestamp.
For a measurement, update by `partyDimensionId`. The combination of party, dimension type and measurement
time stays unique. Load parties, badges, facilities, time entries, units, dimension types and the scan purpose
and result enumerations before importing the Java rows with
`import-snapshot --set java-party-facts`. Each former key maps to a stable ID, including the exact timestamp.

## Contact book memberships and CardDAV

Each `mantle.party.contact.ContactBookParty` period has a sequenced `contactBookPartyId`. There is no Java
source table. Recreate disposable pre-release databases and reload the seed-initial `MantleContactCard`
document. If preserving a pre-release export, keep one ID per original book, party and exact start, its end,
favorite, `davName` and `davUid`. Drain the old feed first. The sync projection is rebuilt from the members
at each request. The next sync refreshes each card because its tag includes the new ID.

- `add#ContactBookParties` returns the selected IDs in `contactBookPartyIdList`. A retry while current
  returns the same ID. A removal and return even in one millisecond create distinct memberships.
- `remove#ContactBookParties` checks access to the supplied book and accepts a membership ID, a former
  key or the parties whose current memberships should end. Ambiguous former keys require an ID.
- Merging parties moves both histories in place. In a shared current membership the kept party's card
  wins, either favorite survives and the other period ends at the merge. Resolve conflicting schedules
  before merging, including a kept membership that ends earlier than the one it would replace.

## Party location periods

`mantle.party.PartyGeoPoint` has a sequenced `partyGeoPointId`. Recreate disposable pre-release databases.
Map saves allocate fresh points, but an old database may have multiple visits to the same point. Preserve each
period and correct its dates by ID. A save ends all current rows at the new period's start and stops at the
next scheduled point. Open map dialogs again after migrating, as the version includes the period ID.

For an offline Java PostgreSQL snapshot, use `import-snapshot --set java-party-points` after loading parties and
geographic points. The `JAVA_GP_` ID derives from the complete party, point and start key. Resolve reversed dates
before cutover. Simultaneous legacy points are retained. The map uses the latest effective start, breaking ties
by point ID. Merges retain both histories unless the former keys collide or the move would publish a private
contact's location.

## Party classification periods

`mantle.party.PartyClassificationAppl` uses a sequenced `partyClassificationApplId`. Recreate disposable
pre-release databases and reload their data after this change. Give each period in shipped data a stable ID.

- `mantle.party.PartyServices.set#PartyClassification` returns the selected period ID. It starts at
  `fromDate` or now, ends the previous classification of that type and respects a scheduled successor.
  Repeating a set already in effect returns the existing ID. A return after a gap gets a new ID.
- Correct dates by ID. The start is inclusive and the end exclusive. An empty end leaves the period open.
  Pass the ID to `remove#PartyClassification` to end the selected period. An older caller can identify it by
  party, class and exact start. A future selection ends at its own start and an expired selection leaves its
  successor alone. With just party and class the service only ends a current period.
- Set the classification type on creation. To use another type, create a new classification so the existing
  periods stay in their original schedule.
- A party merge keeps existing period IDs and dates. Resolve conflicting periods of one type before merging.

For an offline Java PostgreSQL snapshot, use `import-snapshot --set java-classifications` after loading
the parties and matching classification catalog on a clean target. This mapping reads `party_classification`
and `party_classification_appl`. It keeps a separate journal key for each original party, class and exact start.
Imported IDs are derived from the source key (`JAVA_PD_`), whatever the source order. Preserve the journal across retries and fresh targets.
The importer retains both dates and the source update stamp. Resolve missing classifications, reversed dates and
overlaps of one type before cutover. See the [offline import guide](https://github.com/moqui/mr-moqui/blob/master/docs/tools/Database.md#offline-snapshot-import).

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
