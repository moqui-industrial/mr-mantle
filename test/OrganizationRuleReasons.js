// The entities outside the framework's that no filter set of the user's organizations holds, by itself or through a parent
// (relationship@filter-through), each under the reason; read by OrganizationRules.spec.js. A new entity gets a filter, a
// mark, or a line here. Then the views that may have none of a held record and whose main record no organization filter holds,
// so they find those with none for everybody, each under the reason; those that sum over a held record they may have none of,
// so the sum leaves out what the user does not see; and those with a member view whose records a parent holds, which the
// filters do not reach.
({
    entities: {
        "a spec's own, with the filter set the spec makes": ["mantle.test.AudienceRecord"],
        "the same for every organization": [
            "ironstone.admin.LifecycleParticipant", "ironstone.insights.AttentionProvider", "ironstone.insights.DatasetClass",
            "ironstone.insights.FlowTarget", "ironstone.insights.MetricRegistration", "ironstone.insights.ReportCatalogEntry",
            "ironstone.three.WorldModSetting", "ironstone.three.WorldModState", "ironstone.three.WorldSign",
            "mantle.account.financial.FinancialAccountType", "mantle.account.invoice.SettlementTerm",
            "mantle.approval.ApprovalKind", "mantle.edi.EdiProfile", "mantle.edi.EdiProfileCode",
            "mantle.edi.EdiProfileDocument", "mantle.facility.FacilityGroup", "mantle.humanres.employment.BenefitType",
            "mantle.humanres.employment.PayrollAdjCalcParameter", "mantle.humanres.employment.PayrollAllowance",
            "mantle.humanres.employment.PayrollGarnishMinWage", "mantle.humanres.employment.PayrollStdDeduction",
            "mantle.humanres.employment.WorkTypeRiskClass", "mantle.humanres.payroll.PayrollLocalization",
            "mantle.humanres.payroll.PayrollLocalizationField", "mantle.humanres.position.EmplPositionClass",
            "mantle.humanres.position.EmplPositionClassSkill", "mantle.humanres.position.EmplPositionClassWorkType",
            "mantle.ledger.account.GlAccount", "mantle.ledger.account.GlAccountCategory",
            "mantle.ledger.account.GlAccountCategoryMember", "mantle.ledger.account.GlAccountEnumAppl",
            "mantle.ledger.account.GlAccountGroup", "mantle.ledger.account.GlAccountGroupMember",
            "mantle.marketing.tracking.MarketingReportWatermark", "mantle.other.tax.TaxAuthority",
            "mantle.other.tax.TaxAuthorityCategory", "mantle.other.tax.TaxGatewayConfig", "mantle.party.FormPurpose",
            "mantle.party.HouseholdBundle", "mantle.party.HouseholdBundleApp", "mantle.party.HouseholdBundlePermission",
            "mantle.party.PartyClassification", "mantle.party.PartySettingType", "mantle.party.PartySettingTypeRole",
            "mantle.party.RoleGroupMember", "mantle.party.RoleType", "mantle.party.communication.CommunicationEventType",
            "mantle.party.contact.ContactMechPurpose", "mantle.party.contact.ContactProjection",
            "mantle.party.time.TimePeriodType", "mantle.product.ProductCatalogImportKind", "mantle.product.ProductPriceModify",
            "mantle.product.ProductPriceModifyParameter", "mantle.product.maintenance.ProductMeterType",
            "mantle.product.store.ProductStoreGroup", "mantle.product.store.StoreChannelConnector",
            "mantle.product.subscription.SubscriptionResource", "mantle.record.ConfidentialRecordType",
            "mantle.record.RecordLinkScreen", "mantle.record.RecordLinkType", "mantle.request.support.CaseStatusMapping",
            "mantle.request.support.CaseTransition", "mantle.shipment.ShipmentBoxType",
            "mantle.shipment.carrier.CarrierShipmentBoxType", "mantle.shipment.carrier.CarrierShipmentMethod",
            "mantle.shipment.carrier.ShippingGatewayBoxType", "mantle.shipment.carrier.ShippingGatewayCarrier",
            "mantle.shipment.carrier.ShippingGatewayMethod", "mantle.shipment.carrier.ShippingGatewayOption",
            "mantle.work.calendar.CalendarProjection", "mantle.work.calendar.EventManager",
            "mantle.work.effort.WorkFlow", "mantle.work.effort.WorkFlowMoveRole", "mantle.work.effort.WorkFieldRule",
            "mantle.work.effort.WorkFieldRuleRole",
            "mantle.work.maintenance.MaintenanceLookupApplicability", "mantle.work.measurement.MeasurementType"
        ],
        "it is what is usual of a count, which only an administrator reads and the count's own service is asked before it is used": [
            "ironstone.three.WorldSourceNormal"
        ],
        "it says where a chat room meets in the village, and its readers are asked for: who may join that room's call": [
            "ironstone.three.WorldRoom"
        ],
        "no page or service of a person finds it": [
            "mantle.request.support.ServiceAssignmentCursor",
            "mantle.account.method.PaymentGatewayAccessToken", "mantle.edi.EdiControlSequence",
            "mantle.humanres.attendance.KioskDeviceNotice", "mantle.marketing.tracking.MarketingTrackingToken",
            "mantle.shipment.carrier.TestCarrierLabel"
        ],
        "only the service that sends a stored message again reads it, for one who may send that message; no generic tool does": [
            "mantle.party.StoredMessageLink"
        ],
        "it is one person's request for work, which the service that runs it reads for them; no generic tool does": [
            "mantle.record.BackgroundRun"
        ],
        "the row names any kind of record and only the self-approval rule reads it": [
            "mantle.approval.ApprovalContributor"
        ],
        ["it says what a party is and whom it works for, by which the filters and services find whose a record is; a relationship also " +
            "has its comment, its settings and the kind of relation (a job title, what an emergency contact is to a person)"]: [
            "mantle.party.PartyRelationship", "mantle.party.PartyRelationshipSetting", "mantle.party.PartyRole"
        ],
        "a forum's readers are its members and roles, not an organization's staff": [
            "mantle.forum.ForumAttachment", "mantle.forum.ForumBookmark", "mantle.forum.ForumCategory", "mantle.forum.ForumCursor",
            "mantle.forum.ForumDelivery", "mantle.forum.ForumDigestState",
            "mantle.forum.ForumDraft", "mantle.forum.ForumHeldMail", "mantle.forum.ForumImportMap",
            "mantle.forum.ForumInboundReceipt",
            "mantle.forum.ForumJobItem", "mantle.forum.ForumJobRun", "mantle.forum.ForumLegacyUrl",
            "mantle.forum.ForumMemberPreference", "mantle.forum.ForumMemberState",
            "mantle.forum.ForumModerationAction", "mantle.forum.ForumOperationReceipt", "mantle.forum.ForumOptOut",
            "mantle.forum.ForumOutbox", "mantle.forum.ForumParticipant", "mantle.forum.ForumPermalink",
            "mantle.forum.ForumPoll", "mantle.forum.ForumPollOption", "mantle.forum.ForumPollVote",
            "mantle.forum.ForumPostRevision", "mantle.forum.ForumPostState", "mantle.forum.ForumPreference",
            "mantle.forum.ForumReaction", "mantle.forum.ForumReplyToken",
            "mantle.forum.ForumReviewItem", "mantle.forum.ForumReviewNote", "mantle.forum.ForumReviewReport",
            "mantle.forum.ForumSanction", "mantle.forum.ForumTag", "mantle.forum.ForumTagAlias",
            "mantle.forum.ForumTagCategory", "mantle.forum.ForumTopic", "mantle.forum.ForumTopicTag",
            "mantle.forum.ForumTopicTimer", "mantle.forum.ForumTopicUser", "mantle.forum.ForumTrackingMode"
        ],
        "CommunicationEvent itself is held only for some kinds of message": [
            "mantle.party.communication.CommunicationEventGitAnchor", "mantle.party.communication.CommunicationEventProduct",
            "mantle.party.communication.CommunicationEventPurpose", "mantle.party.communication.WikiPageCommunicationEvent"
        ],
        "a message is its participants' and the record's it hangs on, not an organization's": [
            "mantle.party.communication.CommunicationEventParty"
        ],
        "the row names any kind of record; RecordLinkType names the service that decides": [
            "mantle.party.communication.CommunicationEventRecord", "mantle.party.communication.EmailMessageRecord"
        ],
        "it names no owner, and the links to it are held": [
            "mantle.party.contact.ContactMech", "mantle.party.contact.GeoPointProvenance", "mantle.party.contact.PostalAddress",
            "mantle.party.contact.TelecomNumber"
        ],
        "it is one person's kept draft of any record": [
            "mantle.product.ContentEditConflict"
        ],
        "its service decides, as its area has no rule through a parent yet: shipments and stock": [
            "mantle.shipment.carrier.ShippingGatewayConfig"
        ],
        "one lot may be in the stock of two organizations and has no owner until stock names it": [
            "mantle.product.asset.Lot"
        ],
        "a public site is all visitors', and its roles decide who reads and gives what a member has there": [
            "mantle.public.PublicAccessGrant", "mantle.public.PublicDiscussionLink", "mantle.public.PublicSiteProfile"
        ],
        "a repository's roles decide": [
            "mantle.smithy.SmithyAccount", "mantle.smithy.SmithyAgreementSignature", "mantle.smithy.SmithyGithubLink",
            "mantle.smithy.SmithyGroup", "mantle.smithy.SmithyGroupParty", "mantle.smithy.SmithyImportMap",
            "mantle.smithy.SmithyImportRun", "mantle.smithy.SmithyIssue", "mantle.smithy.SmithyLabel",
            "mantle.smithy.SmithyMergeRequest", "mantle.smithy.SmithyMilestone", "mantle.smithy.SmithyPathRedirect",
            "mantle.smithy.SmithyRedirect", "mantle.smithy.SmithyReleaseAsset", "mantle.smithy.SmithyRepository",
            "mantle.smithy.SmithyRepositoryParty", "mantle.smithy.SmithyRunApproval",
            "pass.smithy.IncidentFiling", "pass.smithy.ReportEvidence", "pass.smithy.ReportReceipt"
        ],
        "the owner is often a person and the shares decide": [
            "mantle.work.calendar.Calendar"
        ],
        "the calendar's shares decide": [
            "mantle.work.calendar.CalendarShare", "mantle.work.calendar.CalendarSubscription",
            "mantle.work.calendar.CalendarWorkEffort"
        ],
        "a person's own, which its service alone reads, by their party": [
            "mantle.work.effort.WorkEffortSnooze"
        ],
        "it is read only through its link to a work effort, which its work holds, and has no key to that work": [
            "mantle.work.effort.Deliverable"
        ],
        "held in its area's set, with no rule in the general ones yet": [
            "mantle.product.ProductPrice"
        ],
        "only its own service reads it, for an order the user may change, and asks for the cards of all who use the gateway": [
            "mantle.account.method.PaymentCardEntry", "mantle.account.method.PaymentGatewayCustomer",
            "mantle.account.method.PaymentGatewayTestCard"
        ],
        "its service decides, and an organization filter holds back some kinds of it": [
            "mantle.party.communication.CommunicationEvent"
        ]
    },
    views: {
        "a filter on the view itself holds it": ["mantle.party.InternalOrganization"],
        "an account has no organization; CustomerAccounts.js alone reads it, past the filters, to say that somebody is of one": [
            "mantle.party.AccountStanding"
        ],
        "one lot may be in the stock of two organizations and has no owner, and a plain read of Lot gives the same rows": [
            "mantle.product.asset.LotAndMfgParty"
        ],
        "a lot has no owner and stays in the list; the stock beside it is held by Asset's rule": ["mantle.product.asset.LotAndAsset"],
        "its main record is a request or its line, which MANTLE_PRIVATE_CONTACT holds beside the active organization's filters": [
            "mantle.order.RequestItemAndOrderChange", "mantle.request.RequestAndParty",
            "mantle.request.support.CaseRequestClock"
        ]
    },
    // the alias by which a filter reaches a member of a listed view, where the view's reason goes by it
    reached: {"mantle.product.asset.LotAndAsset": {entityName: "mantle.product.asset.Asset", alias: "astOwnerPartyId"}},
    sums: [
        "mantle.account.payment.PaymentAndApplicationSummary", "mantle.account.payment.PaymentOrgAndApplicationSummary",
        "mantle.order.OrderFindView", "mantle.order.OrderItemShipBillSummary", "mantle.order.OrderPartFindView",
        "mantle.shipment.ShipmentItemDetail",
        "mantle.shipment.ShipmentMinOrder", "mantle.shipment.ShipmentMinReturn", "mantle.shipment.ShipmentPackageSummary",
        "marble.order.OrderItemDeliveryBilling", "marble.order.OrderItemReceiving"
    ],
    // OrderFindView is read past the filters by OrderFinds.js alone, whose callers give their own scope: it counts all of a line
    // InvoiceProductSalesSummary totals the invoices of every organization for a product they share: nothing shipped reads it
    nested: [
        "mantle.account.invoice.CollectionOverdueSummary", "mantle.account.invoice.InvoiceDuePortionOpen",
        "mantle.account.invoice.InvoiceFinance", "mantle.account.invoice.InvoiceGlImpactSummary",
        "mantle.account.invoice.InvoiceItemSalesSummary", "mantle.account.invoice.InvoiceOrgGlImpactSummary",
        "mantle.account.invoice.InvoiceOrgItemSalesSummary", "mantle.account.invoice.InvoiceOrgPaymentApplicationSummary",
        "mantle.account.invoice.InvoicePaymentApplicationSummary", "mantle.account.invoice.InvoiceProductSalesSummary",
        "mantle.account.invoice.InvoiceTotalSum", "mantle.account.invoice.WorkEffortInvoiceBook",
        "mantle.account.method.PaymentGatewayResponseFinance", "mantle.account.payment.InvoiceAppliedSum",
        "mantle.account.payment.PaymentApplicationAndInvoice", "mantle.account.payment.PaymentApplicationToInvoice",
        "mantle.account.payment.PaymentFinance", "mantle.account.payment.PaymentGlImpactSummary",
        "mantle.account.payment.PaymentLifecycleBalance", "mantle.account.payment.PaymentOrgAndApplicationSummary",
        "mantle.account.payment.PaymentOrgFindView", "mantle.account.payment.PaymentOrgGlImpactSummary",
        "mantle.account.payment.PaymentOrgSummary", "mantle.account.payment.SettlementInvoiceBalance",
        "mantle.account.payment.SettlementPaymentBalance", "mantle.ledger.transaction.AcctgTransDebitCreditSummary",
        "mantle.order.OrderFindView", "mantle.order.OrderItemSalesSummary",
        "mantle.order.OrderPartFindView", "mantle.shipment.ShipmentPackageSummary",
        "mantle.work.effort.WorkItemFindView", "mantle.work.effort.WorkItemTotalsView"
    ],
    // the views that find nothing for a user under the filters; read by ClosedViews.spec.js
    closed: {
        "OrderFinds.js alone reads it, past the filters, with its callers' own scope": ["mantle.order.OrderFindView"],
        "RecordContent.js alone reads it, past the filters: a user's files count toward the limit in every organization": [
            "mantle.record.RecordContentUserTotal"
        ],
        "EventRegistrationsCalledOff.js alone reads it, past the filters, with the organizations of its caller's marketing scope": [
            "mantle.work.registration.EventRegistrationOfferCount"
        ],
        "ChoreFinds.js and ChoreTimes.js alone read it, past the filters, for the chores that ChoreAccess.js gives their user": [
            "mantle.work.chore.ChoreOccurrenceDetail"
        ],
        "ChoreFinds.js alone reads it, past the filters, for the chores that ChoreAccess.js gives their user": [
            "mantle.work.chore.ChoreOccurrenceOfPerson"
        ],
        "ChoreTimes.js alone reads it, past the filters, for the job that takes the times of chores off who has left": [
            "mantle.work.chore.ChoreOccurrenceOfGone"
        ],
        "MediaCatalog.js alone reads it, past the filters, for the items of a library whose source counts no more": [
            "mantle.media.MediaItemFile"
        ],
        "MediaMap.js alone reads it, past the filters, for the photos that MediaScope.js gives its user": [
            "mantle.media.MediaItemCell", "mantle.media.MediaItemSpot"
        ],
        "MediaMusic.js alone reads it, past the filters, for the songs that MediaScope.js gives its user": [
            "mantle.media.MediaAlbumArtist", "mantle.media.MediaCreatorCount", "mantle.media.MediaTagCount",
            "mantle.media.MediaTrackArtist"
        ],
        "MediaBooks.js alone reads it, past the filters, for the books that MediaScope.js gives its user": [
            "mantle.media.MediaBookOrder"
        ],
        "MediaBooks.js and MediaVideos.js alone read it, past the filters, for the books or videos that MediaScope.js gives their user": [
            "mantle.media.MediaSeriesCount"
        ],
        "MediaVideos.js alone reads it, past the filters, for the videos that MediaScope.js gives its user": [
            "mantle.media.MediaVideoPlace"
        ],
        "MediaPeople.js alone reads it, past the filters, for what is shared of its user's own libraries": [
            "mantle.media.MediaItemShare"
        ]
    }
})
