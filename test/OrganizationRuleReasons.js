// The entities outside the framework's that no filter set of the user's organizations holds, by itself or through a parent
// (relationship@filter-through), each under the reason; read by OrganizationRules.spec.js. A new entity gets a filter, a
// mark, or a line here. Then the views that may have none of a held record and whose main record no organization filter holds,
// so they find those with none for everybody, each under the reason; those that sum over a held record they may have none of,
// so the sum leaves out what the user does not see; and those with a member view whose records a parent holds, which the
// filters do not reach.
({
    entities: {
        "the same for every organization": [
            "ironstone.admin.LifecycleParticipant", "ironstone.insights.AttentionProvider", "ironstone.insights.DatasetClass",
            "ironstone.insights.FlowTarget", "ironstone.insights.MetricRegistration", "ironstone.insights.ReportCatalogEntry",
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
            "mantle.work.maintenance.MaintenanceLookupApplicability", "mantle.work.measurement.MeasurementType"
        ],
        "its service decides who changes it, and whoever has a page that lists the gateways finds them all": [
            "mantle.account.method.PaymentGatewayConfig"
        ],
        "its service decides, as its area has no rule through a parent yet: accounting": [
            "mantle.account.financial.FinancialAccountAuth", "mantle.account.financial.FinancialAccountTrans",
            "mantle.account.invoice.CollectionActivityInvoice", "mantle.account.invoice.CollectionPromiseInvoice",
            "mantle.account.invoice.DunningNotice", "mantle.account.invoice.DunningNoticeInvoice",
            "mantle.account.method.BankAccount", "mantle.account.method.BankReconciliationLine",
            "mantle.account.method.CreditCard", "mantle.account.method.PaymentGatewayAuthorizeNet",
            "mantle.account.method.PaymentGatewayPayTrace", "mantle.account.method.PaymentGatewaySend",
            "mantle.account.method.PaymentMethod", "mantle.account.method.PaymentMethodFile",
            "mantle.account.method.PaymentMethodFileType", "mantle.approval.ApprovalStep",
            "mantle.approval.ApprovalStepAssignment", "mantle.approval.ApprovalStepContributor", "mantle.edi.EdiConnection",
            "mantle.edi.EdiGroup", "mantle.edi.EdiLocation", "mantle.ledger.config.AccountingSetupBalance",
            "mantle.ledger.transaction.AccountingPeriodRunResult", "mantle.ledger.transaction.AcctgTransEntry",
            "mantle.ledger.transaction.AcctgTransTemplateEntry", "mantle.other.tax.TaxAuthorityParty"
        ],
        "no page or service of a person finds it": [
            "mantle.account.method.PaymentGatewayAccessToken", "mantle.edi.EdiControlSequence",
            "mantle.humanres.attendance.KioskDeviceNotice", "mantle.marketing.tracking.MarketingTrackingToken",
            "mantle.shipment.carrier.TestCarrierLabel"
        ],
        "the row names any kind of record and only the self-approval rule reads it": [
            "mantle.approval.ApprovalContributor"
        ],
        "its service decides, as its area has no rule through a parent yet: its own organization or facility field": [
            "mantle.approval.ApprovalPolicy", "mantle.edi.EdiDocument", "mantle.edi.EdiInterchange",
            "mantle.facility.CountSchedule", "mantle.facility.FacilityCertification", "mantle.facility.FacilityFeature",
            "mantle.facility.FacilityGlAppl", "mantle.facility.FacilityGroupMember", "mantle.facility.FacilityLocationType",
            "mantle.facility.FacilityParty", "mantle.facility.FacilityPrinter", "mantle.facility.ProductFacility",
            "mantle.facility.ProductFacilityLocation", "mantle.facility.PutawayRule", "mantle.facility.WarehousePolicy",
            "mantle.humanres.employment.EmploymentApplication", "mantle.marketing.automation.AutomationEnrollment",
            "mantle.marketing.automation.AutomationSourceEvent", "mantle.marketing.automation.MarketingAutomation",
            "mantle.marketing.campaign.CampaignContent", "mantle.marketing.campaign.CampaignCost",
            "mantle.marketing.campaign.CampaignExperiment", "mantle.marketing.campaign.CampaignRecipient",
            "mantle.marketing.campaign.CampaignSend", "mantle.marketing.campaign.MarketingPolicy",
            "mantle.marketing.campaign.MarketingVocabulary", "mantle.marketing.contact.AudienceImport",
            "mantle.marketing.contact.SubscriptionRequest", "mantle.marketing.content.MarketingPageSpace",
            "mantle.marketing.lead.MarketingLeadCapture", "mantle.marketing.lead.MarketingLeadRule",
            "mantle.marketing.tracking.MarketingOutcomeLink", "mantle.marketing.tracking.MarketingTrackingEvent",
            "mantle.other.budget.BudgetCommitment", "mantle.other.budget.BudgetControlPolicy",
            "mantle.other.tax.TaxAuthorityRate", "mantle.party.ExternalAccessCapability", "mantle.party.ExternalAccessContact",
            "mantle.party.FormInvitation", "mantle.party.FormPublication", "mantle.party.FormSubmission",
            "mantle.party.MessageDelivery", "mantle.party.MessageSendingProfile", "mantle.party.MessageSuppression",
            "mantle.party.MessageTemplate", "mantle.party.PartyBadge", "mantle.party.agreement.AgreementRelease",
            "mantle.party.supplier.SupplierRisk", "mantle.party.supplier.SupplierScorecard",
            "mantle.party.supplier.SupplierScorecardAction", "mantle.party.supplier.SupplierScorecardCriterion",
            "mantle.party.supplier.SupplierScorecardPolicy", "mantle.product.ProductCatalogOperation",
            "mantle.product.ProductCatalogSetting", "mantle.product.ProductIdentifierPolicy",
            "mantle.product.ProductPricingSetting", "mantle.product.ProductVariantSetting",
            "mantle.product.asset.AssetBookEvent", "mantle.product.asset.AssetRevaluationPreview",
            "mantle.product.asset.FixedAssetClass", "mantle.product.cost.ProductCostCalculation",
            "mantle.product.cost.ProductStandardCost", "mantle.product.quality.InspectionTemplate",
            "mantle.product.quality.QualityInspection", "mantle.request.PeopleCase", "mantle.request.requirement.PlanSchedule",
            "mantle.request.requirement.PlanningRun", "mantle.request.support.ArticleFeedback",
            "mantle.request.support.CaseRelation", "mantle.request.support.CaseSlaEpisode",
            "mantle.request.support.FeedbackDeliveryPolicy", "mantle.request.support.FeedbackFollowUp",
            "mantle.request.support.SavedReply", "mantle.request.support.ServiceAssignmentRule",
            "mantle.request.support.ServiceKnowledgeSource", "mantle.request.support.ServicePolicy",
            "mantle.request.support.ServiceRequestType", "mantle.request.support.ServiceRoute",
            "mantle.request.support.SupportAppSetting", "mantle.request.support.WarrantyDecision",
            "mantle.sales.opportunity.SalesLeadIntake", "mantle.sales.opportunity.SalesLeadSourceBinding",
            "mantle.sales.opportunity.SalesLeadSourceMap", "mantle.sales.opportunity.SalesPipeline",
            "mantle.sales.policy.SalesPolicy", "mantle.sales.quote.SalesQuoteIssue", "mantle.sales.quote.SalesQuoteResponse",
            "mantle.work.effort.ProjectPolicy", "mantle.work.effort.ProjectWorkItemTypeIcon",
            "mantle.work.effort.ResourceBookingPolicy", "mantle.work.effort.ResourceUnavailability",
            "mantle.work.maintenance.MaintenancePolicy", "mantle.work.maintenance.MaintenanceSchedule",
            "mantle.work.maintenance.MaintenanceTeamDefaults", "mantle.work.production.WorkCenter",
            "mantle.work.production.WorkCenterAlternate", "mantle.work.production.WorkCenterCapacity",
            "mantle.work.production.WorkCenterRate"
        ],
        "its service decides, as its area has no rule through a parent yet: parties": [
            "mantle.facility.FacilityGroupParty", "mantle.party.Organization", "mantle.party.PartyClassificationAppl",
            "mantle.party.PartyDimension", "mantle.party.PartyGeoPoint", "mantle.party.PartyIdentification",
            "mantle.party.PartyNotDuplicate", "mantle.party.PartyRelationship", "mantle.party.PartyRelationshipSetting",
            "mantle.party.PartyRole", "mantle.party.PartySetting", "mantle.party.Person", "mantle.party.contact.PartyContactMech"
        ],
        "a forum's readers are its members and roles, not an organization's staff": [
            "mantle.forum.ForumAttachment", "mantle.forum.ForumBookmark", "mantle.forum.ForumCategory", "mantle.forum.ForumCursor",
            "mantle.forum.ForumDataRequest", "mantle.forum.ForumDelivery", "mantle.forum.ForumDigestState",
            "mantle.forum.ForumDraft", "mantle.forum.ForumExport", "mantle.forum.ForumHeldMail", "mantle.forum.ForumImportMap",
            "mantle.forum.ForumImportMapping", "mantle.forum.ForumImportRun", "mantle.forum.ForumInboundReceipt",
            "mantle.forum.ForumJobItem", "mantle.forum.ForumJobRun", "mantle.forum.ForumLegacyUrl", "mantle.forum.ForumMailRoute",
            "mantle.forum.ForumMailSettings", "mantle.forum.ForumMemberPreference", "mantle.forum.ForumMemberState",
            "mantle.forum.ForumModerationAction", "mantle.forum.ForumOperationReceipt", "mantle.forum.ForumOptOut",
            "mantle.forum.ForumOutbox", "mantle.forum.ForumParticipant", "mantle.forum.ForumPermalink", "mantle.forum.ForumPolicy",
            "mantle.forum.ForumPoll", "mantle.forum.ForumPollOption", "mantle.forum.ForumPollVote",
            "mantle.forum.ForumPostRevision", "mantle.forum.ForumPostState", "mantle.forum.ForumPreference",
            "mantle.forum.ForumReaction", "mantle.forum.ForumReplyToken", "mantle.forum.ForumRetentionPolicy",
            "mantle.forum.ForumReviewItem", "mantle.forum.ForumReviewNote", "mantle.forum.ForumReviewReport",
            "mantle.forum.ForumRule", "mantle.forum.ForumSanction", "mantle.forum.ForumTag", "mantle.forum.ForumTagAlias",
            "mantle.forum.ForumTagCategory", "mantle.forum.ForumTopic", "mantle.forum.ForumTopicTag",
            "mantle.forum.ForumTopicTimer", "mantle.forum.ForumTopicUser", "mantle.forum.ForumTrackingMode"
        ],
        "the grant to the payroll services decides, and MANTLE_HR_ORG's filter on the employment where the grant has it": [
            "mantle.humanres.employment.EmploymentPayBasis", "mantle.humanres.employment.EmploymentPayDetail",
            "mantle.humanres.employment.EmploymentPayHistory", "mantle.humanres.employment.EmploymentSalary",
            "mantle.humanres.employment.PayrollAdjustmentDetail", "mantle.humanres.employment.PayrollAdjustmentExempt",
            "mantle.humanres.employment.PayrollAdjustmentFedStts", "mantle.humanres.employment.PayrollAdjustmentStateStts"
        ],
        "its service decides, as its area has no rule through a parent yet: people": [
            "mantle.humanres.ability.PartyQualification", "mantle.humanres.ability.PartyResume",
            "mantle.humanres.ability.PartySkill", "mantle.humanres.ability.PartySkillEvaluation",
            "mantle.humanres.ability.PerformanceNote", "mantle.humanres.ability.PerformanceReviewStep",
            "mantle.humanres.ability.PersonTrainingResult", "mantle.humanres.attendance.AttendanceCorrectionInterval",
            "mantle.humanres.attendance.AttendanceImportRow", "mantle.humanres.attendance.KioskAttempt",
            "mantle.humanres.attendance.KioskBadgeState", "mantle.humanres.checklist.ChecklistStep",
            "mantle.humanres.employment.Employee", "mantle.humanres.employment.Employment",
            "mantle.humanres.employment.EmploymentBenefit", "mantle.humanres.employment.EmploymentChangePay",
            "mantle.humanres.employment.EmploymentLeave", "mantle.humanres.expense.EmployeeAdvanceApplication",
            "mantle.humanres.expense.ExpenseClaimItem", "mantle.humanres.expense.ExpenseClaimReceiptEvidence",
            "mantle.humanres.leave.LeaveAccrualRule", "mantle.humanres.leave.LeaveRequestSegment",
            "mantle.humanres.payroll.PayrollAssignmentComponent", "mantle.humanres.payroll.PayrollComponentExample",
            "mantle.humanres.payroll.PayrollComponentTerm", "mantle.humanres.payroll.PayrollExchangeRow",
            "mantle.humanres.payroll.PayrollGroupPeriod", "mantle.humanres.payroll.PayrollInputSource",
            "mantle.humanres.payroll.PayrollRunEmployment", "mantle.humanres.payroll.PayrollRunResult",
            "mantle.humanres.payroll.PayrollStructureComponent", "mantle.humanres.payroll.PayslipItem",
            "mantle.humanres.position.EmplPositionClassParty", "mantle.humanres.position.EmplPositionParty",
            "mantle.humanres.rate.PayGradeSalary", "mantle.humanres.recruitment.JobOpeningPosition",
            "mantle.humanres.schedule.WorkingScheduleLine"
        ],
        "its service decides, as its area has no rule through a parent yet: sales, marketing, purchasing, planning and messages": [
            "mantle.marketing.automation.AutomationStepExecution", "mantle.marketing.automation.MarketingAutomationStep",
            "mantle.marketing.campaign.CampaignAssociation", "mantle.marketing.campaign.CampaignExperimentVariant",
            "mantle.marketing.campaign.CampaignSendAudience", "mantle.marketing.campaign.CampaignSendPost",
            "mantle.marketing.campaign.CampaignSendPreparation", "mantle.marketing.campaign.MarketingCampaignParty",
            "mantle.marketing.campaign.MarketingCampaignSummary", "mantle.marketing.contact.AudienceImportItem",
            "mantle.marketing.contact.ContactListCommStatus", "mantle.marketing.contact.ContactListParty",
            "mantle.marketing.contact.ContactListPolicy", "mantle.marketing.contact.ContactListToken",
            "mantle.marketing.contact.SubscriptionRequestToken", "mantle.marketing.segment.MarketSegmentClassification",
            "mantle.marketing.segment.MarketSegmentDimension", "mantle.marketing.segment.MarketSegmentFilter",
            "mantle.marketing.segment.MarketSegmentGeo", "mantle.marketing.segment.MarketSegmentParty",
            "mantle.marketing.tracking.TrackingCode", "mantle.marketing.tracking.TrackingCodeOrder",
            "mantle.marketing.tracking.TrackingCodeVisit", "mantle.order.OrderChangeRequest",
            "mantle.order.OrderChangeRequestItem", "mantle.order.OrderRecurrence", "mantle.order.purchase.PurchaseApprovalRule",
            "mantle.party.MessageDeliveryAttempt", "mantle.party.MessageDeliveryReceipt", "mantle.party.MessageDeliveryReport",
            "mantle.party.MessageTemplateContent", "mantle.party.PartyBadgeScan", "mantle.party.UserInvitationGroup",
            "mantle.party.UserLifecycleOperationStep", "mantle.party.agreement.AgreementAssoc",
            "mantle.party.agreement.AgreementItem", "mantle.party.agreement.AgreementParty",
            "mantle.party.agreement.AgreementTerm", "mantle.party.supplier.SupplierScorecardEvidence",
            "mantle.party.supplier.SupplierScorecardMeasure", "mantle.product.ProductReviewImage",
            "mantle.product.store.ProductStoreApproveParam", "mantle.product.store.ProductStoreFeedState",
            "mantle.product.store.ProductStoreGroupParty", "mantle.product.store.ProductStorePromoCode",
            "mantle.product.store.ProductStorePromoCodeParty", "mantle.product.store.ProductStorePromoParameter",
            "mantle.product.store.ProductStorePromoProduct", "mantle.public.PublicTheme", "mantle.public.PublicThemeRelease",
            "mantle.public.PublicThemeReleaseFile", "mantle.record.RecordContentVerification",
            "mantle.request.requirement.PlanScheduleFacility", "mantle.request.requirement.PlanScheduleState",
            "mantle.request.requirement.PlanningRunFacility", "mantle.request.requirement.PlanningSuggestion",
            "mantle.request.requirement.RequirementOrderItem", "mantle.request.requirement.RequirementParty",
            "mantle.request.requirement.RequirementRequestItem", "mantle.request.requirement.RequirementSupply",
            "mantle.request.requirement.WorkRequirementFulfillment", "mantle.sales.forecast.SalesForecastDetail",
            "mantle.sales.opportunity.SalesOpportunityCompetitor", "mantle.sales.opportunity.SalesOpportunityOrder",
            "mantle.sales.opportunity.SalesOpportunityParty", "mantle.sales.opportunity.SalesOpportunityStage",
            "mantle.sales.opportunity.SalesOpportunityTracking", "mantle.sales.opportunity.SalesOpportunityWorkEffort",
            "mantle.sales.policy.SalesApprovalRule", "mantle.sales.policy.SalesPolicyThreshold"
        ],
        "CommunicationEvent itself is held only for some kinds of message": [
            "mantle.party.communication.CommunicationEventGitAnchor", "mantle.party.communication.CommunicationEventProduct",
            "mantle.party.communication.CommunicationEventPurpose", "mantle.party.communication.WikiPageCommunicationEvent"
        ],
        "a message is its participants' and the record's it hangs on, not an organization's": [
            "mantle.party.communication.CommunicationEventParty"
        ],
        "its service decides, as its area has no rule through a parent yet: contact books and labels": [
            "mantle.party.communication.CommunicationEventPartyLabel", "mantle.party.contact.ContactBookGroup",
            "mantle.party.contact.ContactBookGroupParty", "mantle.party.contact.ContactBookParty",
            "mantle.party.contact.ContactBookShare", "mantle.record.RecordFollower"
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
        "its service decides, as its area has no rule through a parent yet: the catalog": [
            "mantle.product.ProductAssoc", "mantle.product.ProductCatalogOperationItem", "mantle.product.ProductContent",
            "mantle.product.ProductGlAppl", "mantle.product.ProductIdentification", "mantle.product.ProductParty",
            "mantle.product.ProductPriceListParty", "mantle.product.ProductPriceRule", "mantle.product.ProductUomDimension",
            "mantle.product.ProductVariantIdentity", "mantle.product.bom.ProductBomItem",
            "mantle.product.bom.ProductBomItemFeature", "mantle.product.category.ProductCategoryContent",
            "mantle.product.category.ProductCategoryIdent", "mantle.product.category.ProductCategoryMember",
            "mantle.product.category.ProductCategoryRollup", "mantle.product.feature.ProductCategoryFeatGrpAppl",
            "mantle.product.feature.ProductFeatureAppl", "mantle.product.feature.ProductFeatureGroupAppl",
            "mantle.product.feature.ProductFeatureIactn", "mantle.product.maintenance.ProductMaintenance",
            "mantle.product.maintenance.ProductMeter", "mantle.product.subscription.ProductSubscriptionResource"
        ],
        "its service decides, as its area has no rule through a parent yet: shipments and stock": [
            "mantle.product.asset.AssetDepreciation", "mantle.product.asset.AssetGlAppl",
            "mantle.product.asset.AssetIdentification", "mantle.product.asset.AssetPartyAssignment",
            "mantle.product.asset.AssetPoolParty", "mantle.product.asset.InventoryCount",
            "mantle.product.cost.ProductStandardCostComponent", "mantle.product.issuance.AssetIssuanceParty",
            "mantle.product.issuance.AssetReservation", "mantle.product.maintenance.AssetMaintenance",
            "mantle.product.maintenance.AssetMaintenanceOrderItem", "mantle.product.maintenance.AssetMeter",
            "mantle.product.maintenance.AssetRegistration", "mantle.product.quality.InspectionReading",
            "mantle.product.quality.InspectionTemplateItem", "mantle.product.quality.QualityInspectionDisposition",
            "mantle.shipment.ShipmentContactMech", "mantle.shipment.ShipmentContent", "mantle.shipment.ShipmentEmailMessage",
            "mantle.shipment.ShipmentItem", "mantle.shipment.ShipmentPackage", "mantle.shipment.ShipmentPackageContent",
            "mantle.shipment.ShipmentParty", "mantle.shipment.ShipmentRouteSegment", "mantle.shipment.carrier.Delivery",
            "mantle.shipment.carrier.ShippingGatewayConfig"
        ],
        "one lot may be in the stock of two organizations and has no owner until stock names it": [
            "mantle.product.asset.Lot"
        ],
        "a public site is all visitors', and its roles decide who works it": [
            "mantle.public.PublicAccessGrant", "mantle.public.PublicDiscussionLink", "mantle.public.PublicSite",
            "mantle.public.PublicSiteApp", "mantle.public.PublicSiteHost", "mantle.public.PublicSiteInvitation",
            "mantle.public.PublicSiteNavigation", "mantle.public.PublicSiteNavigationVersion", "mantle.public.PublicSitePage",
            "mantle.public.PublicSiteParty", "mantle.public.PublicSiteProfile", "mantle.public.PublicSiteRedirect",
            "mantle.public.PublicSubscriptionBinding", "mantle.public.PublicThemeBinding", "mantle.public.PublicThemePreview"
        ],
        "its service decides, as its area has no rule through a parent yet: requests": [
            "mantle.request.InventoryRequestAllocation", "mantle.request.RequestCommEvent", "mantle.request.RequestEmailMessage",
            "mantle.request.RequestItem", "mantle.request.RequestItemAssoc", "mantle.request.RequestItemOrder",
            "mantle.request.RequestParty", "mantle.request.RequestRecord", "mantle.request.RequestWorkEffort",
            "mantle.request.WikiPageRequest", "mantle.request.support.CaseProfile", "mantle.request.support.CaseRelationItem",
            "mantle.request.support.CaseSlaEvent", "mantle.request.support.FeedbackDeliveryPolicyQueue",
            "mantle.request.support.SavedReplyAction", "mantle.request.support.ServiceAssignmentCondition",
            "mantle.request.support.ServiceAssignmentCursor", "mantle.request.support.ServiceAssignmentRuleParty",
            "mantle.request.support.ServiceLevelTarget", "mantle.request.support.ServiceQueue",
            "mantle.request.support.ServiceRouteState", "mantle.request.support.ServiceTeamParticipation",
            "mantle.request.support.SupportAppQueue", "mantle.request.support.SupportAppWikiSpace",
            "mantle.request.support.WarrantyClaim"
        ],
        "a repository's roles decide": [
            "mantle.smithy.SmithyAccount", "mantle.smithy.SmithyAgreementSignature", "mantle.smithy.SmithyGithubLink",
            "mantle.smithy.SmithyGroup", "mantle.smithy.SmithyGroupParty", "mantle.smithy.SmithyImportMap",
            "mantle.smithy.SmithyImportRun", "mantle.smithy.SmithyIssue", "mantle.smithy.SmithyLabel",
            "mantle.smithy.SmithyMergeRequest", "mantle.smithy.SmithyMilestone", "mantle.smithy.SmithyPathRedirect",
            "mantle.smithy.SmithyRedirect", "mantle.smithy.SmithyReleaseAsset", "mantle.smithy.SmithyRepository",
            "mantle.smithy.SmithyRepositoryParty", "mantle.smithy.SmithyRunApproval", "mantle.smithy.SmithySite",
            "pass.smithy.ReportEvidence", "pass.smithy.ReportReceipt"
        ],
        "the owner is often a person and the shares decide": [
            "mantle.work.calendar.Calendar"
        ],
        "the calendar's shares decide": [
            "mantle.work.calendar.CalendarShare", "mantle.work.calendar.CalendarSubscription",
            "mantle.work.calendar.CalendarWorkEffort"
        ],
        "its service decides, as its area has no rule through a parent yet: work": [
            "mantle.work.effort.Deliverable", "mantle.work.effort.WikiPageWorkEffort", "mantle.work.effort.WorkEffortAssetNeeded",
            "mantle.work.effort.WorkEffortAssoc", "mantle.work.effort.WorkEffortCategoryAppl",
            "mantle.work.effort.WorkEffortCheck", "mantle.work.effort.WorkEffortCheckEvidence",
            "mantle.work.effort.WorkEffortCommEvent", "mantle.work.effort.WorkEffortContactMech",
            "mantle.work.effort.WorkEffortDeliverableProd", "mantle.work.effort.WorkEffortExecutionAmendment",
            "mantle.work.effort.WorkEffortGitCommit", "mantle.work.effort.WorkEffortGitMergeRequest",
            "mantle.work.effort.WorkEffortGitRef", "mantle.work.effort.WorkEffortGitRepository",
            "mantle.work.effort.WorkEffortProcessPolicy", "mantle.work.effort.WorkEffortProduct",
            "mantle.work.effort.WorkEffortRecord", "mantle.work.effort.WorkEffortRecurrence",
            "mantle.work.effort.WorkEffortRecurrenceInstance", "mantle.work.effort.WorkEffortReminder",
            "mantle.work.effort.WorkEffortSkillStandard", "mantle.work.effort.WorkEffortStepPolicy",
            "mantle.work.effort.WorkEffortWaiver", "mantle.work.maintenance.MaintenanceOccurrence",
            "mantle.work.maintenance.MaintenanceScheduleTerm", "mantle.work.maintenance.MaintenanceWorkOrder",
            "mantle.work.measurement.Measurement", "mantle.work.method.MethodReleaseDecision",
            "mantle.work.method.MethodReleaseItem", "mantle.work.method.RoutingOperationPredecessor",
            "mantle.work.method.RoutingOperationStandard", "mantle.work.method.WorkEffortMethod",
            "mantle.work.method.WorkEffortMethodPredecessor", "mantle.work.production.ProductionOperation",
            "mantle.work.production.ProductionRun", "mantle.work.production.ProductionRunMethod"
        ],
        "held in its area's set, with no rule in the general ones yet": [
            "mantle.facility.FacilityBoxType", "mantle.facility.FacilityContactMech", "mantle.facility.FacilityLocation",
            "mantle.humanres.rate.RateAmount", "mantle.party.PartyContent", "mantle.product.ProductPrice",
            "mantle.work.effort.ProjectProfile", "mantle.work.effort.WorkEffort", "mantle.work.effort.WorkEffortAllocation",
            "mantle.work.effort.WorkEffortAssetAssign", "mantle.work.effort.WorkEffortBilling",
            "mantle.work.effort.WorkEffortContent", "mantle.work.effort.WorkEffortFacility",
            "mantle.work.effort.WorkEffortInvoice", "mantle.work.effort.WorkEffortParty",
            "mantle.work.effort.WorkEffortSetting", "mantle.work.effort.WorkEffortUpdate", "mantle.work.time.TimeEntry",
            "mantle.work.time.Timesheet"
        ],
        "MANTLE_HR_ORG holds it in People": [
            "mantle.humanres.ability.PerformanceReview", "mantle.humanres.ability.PersonGoal",
            "mantle.humanres.ability.PersonTraining", "mantle.humanres.ability.ReviewCycle",
            "mantle.humanres.ability.ReviewTemplate", "mantle.humanres.ability.TrainingClass",
            "mantle.humanres.ability.TrainingSession", "mantle.humanres.attendance.AttendanceCorrection",
            "mantle.humanres.attendance.AttendanceDay", "mantle.humanres.attendance.AttendanceImport",
            "mantle.humanres.attendance.AttendancePunch", "mantle.humanres.attendance.KioskBadge",
            "mantle.humanres.checklist.ChecklistTemplate", "mantle.humanres.checklist.EmploymentChecklist",
            "mantle.humanres.employment.EmploymentAssignment", "mantle.humanres.employment.EmploymentChange",
            "mantle.humanres.employment.EmploymentDraft", "mantle.humanres.employment.EmploymentLetter",
            "mantle.humanres.employment.PayrollAdjCalcService", "mantle.humanres.employment.PayrollAdjustment",
            "mantle.humanres.employment.WorkTypeGlOverride", "mantle.humanres.expense.EmployeeAdvance",
            "mantle.humanres.expense.ExpenseClaim", "mantle.humanres.leave.LeaveAllocation",
            "mantle.humanres.leave.LeaveBlockedInterval", "mantle.humanres.leave.LeaveLedgerEntry",
            "mantle.humanres.leave.LeavePolicy", "mantle.humanres.leave.LeavePolicyAssignment",
            "mantle.humanres.leave.LeaveRequest", "mantle.humanres.payroll.PayrollAssignment",
            "mantle.humanres.payroll.PayrollComponent", "mantle.humanres.payroll.PayrollExchangeBatch",
            "mantle.humanres.payroll.PayrollGroup", "mantle.humanres.payroll.PayrollInput",
            "mantle.humanres.payroll.PayrollObligation", "mantle.humanres.payroll.PayrollRecovery",
            "mantle.humanres.payroll.PayrollRun", "mantle.humanres.payroll.PayrollStructure",
            "mantle.humanres.payroll.PayrollTaxProfile", "mantle.humanres.payroll.Payslip",
            "mantle.humanres.position.EmplPosition", "mantle.humanres.rate.PayGrade",
            "mantle.humanres.recruitment.ApplicationInterview", "mantle.humanres.recruitment.EmploymentOffer",
            "mantle.humanres.recruitment.JobOpening", "mantle.humanres.schedule.ShiftAssignment",
            "mantle.humanres.schedule.WorkingSchedule"
        ],
        "its service decides, and an organization filter holds back some kinds of it": [
            "mantle.party.communication.CommunicationEvent", "mantle.party.contact.ContactBook"
        ]
    },
    views: {
        "one lot may be in the stock of two organizations and has no owner, and a plain read of Lot gives the same rows": [
            "mantle.product.asset.LotAndMfgParty"
        ],
        "a lot has no owner and stays in the list; the stock beside it is held by Asset's rule": ["mantle.product.asset.LotAndAsset"],
        "its main record is stock or a facility, which the active organization's filters do not hold yet": [
            "mantle.facility.FacilityAndOwnerDetail", "mantle.facility.FacilityAndOwnerRoleDetail",
            "mantle.product.asset.AssetGeoPoint", "mantle.product.asset.AssetLocationDetail",
            "mantle.product.asset.AssetLocationOriginDetail", "mantle.product.asset.AssetLocationOriginProductUomDetail",
            "mantle.product.asset.AssetLocationProductUomDetail", "mantle.product.asset.AssetLocationSummary",
            "mantle.product.asset.AssetLotAndMfgParty", "mantle.product.asset.ContainerAndAsset",
            "mantle.product.issuance.AssetAndReservationSummary", "mantle.work.effort.WorkEffortShipmentLoadFind"
        ],
        "its main record is work, which the organization filters do not hold yet": [
            "mantle.work.effort.PartyTaskSummary", "mantle.work.effort.WorkEffortPartyAsset",
            "mantle.work.effort.WorkEffortProductionRunFind",
            "mantle.work.time.TimeEntryAndWorkEffort", "mantle.work.time.TimeEntryAndWorkEffortPartyDetail"
        ]
    },
    // the alias by which a filter reaches a member of a listed view, where the view's reason goes by it
    reached: {"mantle.product.asset.LotAndAsset": {entityName: "mantle.product.asset.Asset", alias: "astOwnerPartyId"}},
    sums: [
        "mantle.account.payment.PaymentAndApplicationSummary", "mantle.account.payment.PaymentOrgAndApplicationSummary",
        "mantle.order.OrderItemShipBillSummary", "mantle.order.OrderPartFindView", "mantle.shipment.ShipmentItemDetail",
        "mantle.shipment.ShipmentMinOrder", "mantle.shipment.ShipmentMinReturn", "mantle.shipment.ShipmentPackageSummary",
        "marble.order.OrderItemDeliveryBilling", "marble.order.OrderItemReceiving"
    ],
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
        "mantle.account.payment.SettlementPaymentBalance", "mantle.order.OrderItemSalesSummary",
        "mantle.order.OrderPartFindView", "mantle.shipment.ShipmentPackageSummary"
    ]
})
