// The records that name their own organization (settings, policies, campaigns, messages, forms, scorecards, budgets and plans)
// and a facility's parts, found under a grant with the organization filters: by who works for the organization, for the
// organization chosen, and the shared ones by all. Run: ./moq test mr-mantle --spec OwnRecordScope
const prefix = "ORS"
const orgA = prefix + "_ORG_A",
    orgB = prefix + "_ORG_B"
const names = (area, list) => list.split(" ").map(name => "mantle." + area + "." + name)
const own = [
    ...names("approval", "ApprovalPolicy"),
    ...names("edi", "EdiDocument"),
    ...names("facility", "CountSchedule WarehousePolicy"),
    ...names("marketing.automation", "AutomationEnrollment AutomationSourceEvent MarketingAutomation"),
    ...names("marketing.campaign", "CampaignContent CampaignCost CampaignExperiment CampaignRecipient CampaignSend MarketingPolicy MarketingVocabulary"),
    ...names("marketing.contact", "AudienceImport SubscriptionRequest"),
    ...names("marketing.content", "MarketingPageSpace"),
    ...names("marketing.lead", "MarketingLeadCapture MarketingLeadRule"),
    ...names("marketing.tracking", "MarketingOutcomeLink MarketingTrackingEvent TrackingCode"),
    ...names("other.budget", "BudgetCommitment BudgetControlPolicy"),
    ...names("party", "ExternalAccessCapability ExternalAccessContact FormInvitation FormPublication FormSubmission MessageDelivery MessageSendingProfile MessageTemplate PartyBadge"),
    ...names("party.supplier", "SupplierRisk SupplierScorecard SupplierScorecardAction SupplierScorecardCriterion SupplierScorecardPolicy"),
    ...names("product", "ProductCatalogOperation ProductCatalogSetting ProductIdentifierPolicy ProductPricingSetting ProductVariantSetting"),
    ...names("product.asset", "AssetBookEvent AssetRevaluationPreview FixedAssetClass"),
    ...names("product.cost", "ProductCostCalculation"),
    ...names("request.requirement", "PlanSchedule PlanningRun"),
    ...names("sales.opportunity", "SalesLeadIntake SalesLeadSourceBinding SalesLeadSourceMap"),
    ...names("sales.policy", "SalesPolicy"),
    ...names("sales.quote", "SalesQuoteIssue SalesQuoteResponse"),
    ...names("work.effort", "ProjectPolicy ResourceBookingPolicy ResourceUnavailability"),
    ...names("work.maintenance", "MaintenancePolicy MaintenanceTeamDefaults")
]
const shared = ["mantle.sales.opportunity.SalesPipeline", "mantle.other.tax.TaxAuthorityRate", "mantle.party.MessageSuppression"]
const facilityParts = names("facility", "FacilityCertification FacilityFeature FacilityGlAppl FacilityGroupMember FacilityLocationType FacilityParty FacilityPrinter ProductFacility ProductFacilityLocation PutawayRule")
    .concat(names("work.production", "WorkCenter WorkCenterAlternate WorkCenterCapacity WorkCenterRate"))
// what always names its organization, and the other fields a record needs
const always = "WarehousePolicy MarketingPageSpace SupplierScorecardCriterion SupplierScorecardPolicy ProductCatalogSetting ProductPricingSetting ProductVariantSetting PlanSchedule SalesLeadSourceBinding MaintenancePolicy".split(" ")
const needed = {
    WarehousePolicy: {policyType: "reservation"},
    TaxAuthorityRate: {taxAuthorityId: prefix},
    SupplierScorecardCriterion: {metricEnumId: "SsmOnTime"},
    SalesLeadSourceBinding: {dataSourceId: prefix},
    MaintenanceTeamDefaults: {teamPartyId: orgA},
    MessageSuppression: {channelEnumId: "MdcEmail", destinationKey: "own.record@scope.example.test"}
}

const {system, make, put, keyOf, organization, user, grants, as, idsOf, differences: compare} =
    ec.resource.script("component://mr-mantle/test/party/RecordScopeFixtures.js")(prefix, "Own record scope")
const ownerOf = entity => (entity.endsWith(".ProductCatalogOperation") ? "ownerPartyId" : "organizationPartyId")
const users = {}
const suffixes = {[orgA]: "_A", [orgB]: "_B"}
// Each reader with the organization chosen and those whose records they find.
const readers = () => [[users.one, null, [orgA]], [users.other, null, [orgB]], [users.both, null, [orgA, orgB]], [users.none, null, []],
    [users.admin, orgB, [orgB]]]
const differences = (entities, expectedOf, cases = readers()) => compare(entities, expectedOf, cases)

spec({
    setupSpec() {
        system(() => {
            organization(orgA, "Own record scope A")
            organization(orgB, "Own record scope B")
            grants()
            for (const [kind, orgs, permissions] of [["one", [orgA], []], ["other", [orgB], []], ["both", [orgA, orgB], []],
                ["none", [], []], ["people", [orgA], ["PEOPLE_RECRUIT_VIEW"]], ["reviewer", [orgA], ["MESSAGE_SUPPRESSION_REVIEW"]]])
                users[kind] = user(kind, orgs, permissions, prefix + "_USER_GRANT")
            users.admin = user("admin", [orgA, orgB], [], prefix + "_ADMIN_GRANT")
        })
    }
})

feature("a record of one organization is found by who works for it", {
    when() {
        system(() => {
            put("mantle.other.tax.TaxAuthority", {taxAuthorityId: prefix})
            put("moqui.basic.DataSource", {dataSourceId: prefix, description: "Own record scope"})
            for (const entity of own.concat(shared))
                for (const organizationPartyId of always.includes(entity.split(".").pop()) ? [orgA, orgB] : [orgA, orgB, null]) {
                    const dated = Array.from(ec.entity.getEntityDefinition(entity).allFieldNames).includes("fromDate") ? {fromDate: 0} : {}
                    put(entity, {...dated, ...needed[entity.split(".").pop()], [keyOf(entity)]: prefix + (suffixes[organizationPartyId] || "_N"),
                        [ownerOf(entity)]: organizationPartyId})
                }
        })
        return {
            own: differences(own, (entity, organizations) => organizations.map(partyId => prefix + suffixes[partyId])),
            shared: differences(shared, (entity, organizations) =>
                organizations.map(partyId => prefix + suffixes[partyId]).concat(prefix + "_N").sort()),
            all: differences(own.slice(0, 5), () => [prefix + "_A", prefix + "_B", prefix + "_N"], [[users.admin, null, []]])
                .filter(line => !line.includes(".WarehousePolicy"))
        }
    },
    then({own, shared, all}) {
        own.join("\n") == ""
        shared.join("\n") == ""
        all.join("\n") == ""
    }
})

feature("a facility's settings, people and work centers are found as the facility is", {
    when() {
        const parts = {
            FacilityCertification: {}, FacilityFeature: {featureEnumId: "RfDisplay", fromDate: 0},
            FacilityGroupMember: {facilityGroupId: prefix, fromDate: 0}, FacilityLocationType: {locationTypeEnumId: "FltPick"},
            FacilityGlAppl: {glAccountId: prefix}, FacilityParty: {partyId: orgA, roleTypeId: "OrgInternal", fromDate: 0},
            FacilityPrinter: {printerPurposeEnumId: "PtpLocationLabel"}, ProductFacility: {productId: prefix},
            ProductFacilityLocation: {productId: prefix, locationSeqId: "01"}, PutawayRule: {fromDate: 0}
        }
        system(() => {
            put("mantle.facility.FacilityGroup", {facilityGroupId: prefix, description: "Own record scope"})
            put("mantle.ledger.account.GlAccount", {glAccountId: prefix, accountName: "Own record scope", isDebit: "Y"})
            put("mantle.product.Product", {productId: prefix, productName: "Own record scope", ownerPartyId: "_NA_"})
            for (const [suffix, ownerPartyId] of [["_A", orgA], ["_B", orgB]]) {
                // the room has no owner of its own and is its building's
                make("mantle.facility.Facility", {facilityId: prefix + suffix, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId})
                make("mantle.facility.Facility", {facilityId: prefix + suffix + "_ROOM", facilityTypeEnumId: "FcTpRoom",
                    parentFacilityId: prefix + suffix})
                for (const facilityId of [prefix + suffix, prefix + suffix + "_ROOM"]) {
                    put("mantle.facility.FacilityLocation", {facilityId, locationSeqId: "01"})
                    put("mantle.work.production.WorkCenter", {facilityId})
                    for (const entity of facilityParts.filter(name => !name.endsWith(".WorkCenter"))) {
                        const name = entity.split(".").pop()
                        const key = Array.from(ec.entity.getEntityDefinition(entity).pkFieldNames)
                        put(entity, {...parts[name], facilityId, ...(key.length === 1 && key[0] !== "facilityId" ? {[key[0]]: facilityId} : {})})
                    }
                }
            }
        })
        const found = []
        for (const [username, , organizations] of readers().slice(0, 4))
            as(username, null, () => {
                const expected = organizations.flatMap(partyId => [prefix + suffixes[partyId], prefix + suffixes[partyId] + "_ROOM"]).join()
                for (const entity of facilityParts) {
                    const ids = idsOf(entity, "facilityId").join()
                    if (ids !== expected) found.push([username, entity, ids, expected].join(" "))
                }
            })
        return {found}
    },
    then({found}) {
        found.join("\n") == ""
    }
})

feature("a job application is found by the recruiters of its organization", {
    when() {
        const APPLICATION = "mantle.humanres.employment.EmploymentApplication"
        system(() => {
            for (const organizationPartyId of [orgA, orgB])
                put(APPLICATION, {employmentApplicationId: prefix + suffixes[organizationPartyId], organizationPartyId})
        })
        const read = username => as(username, null, () => idsOf(APPLICATION).join())
        return {recruiter: read(users.people), other: read(users.one)}
    },
    then({recruiter, other}) {
        recruiter == "ORS_A"
        other == ""
    }
})

feature("a user's change queues a message of no organization, and a reviewer ends a block every organization shares", {
    when() {
        const DELIVERY = "mantle.party.MessageDelivery",
            BLOCK = "mantle.party.MessageSuppression"
        // a user's change queues a message of no organization, which they do not find
        const queued = as(users.one, null, () => {
            make(DELIVERY, {messageDeliveryId: prefix + "_QUEUED", channelEnumId: "MdcEmail", statusId: "MdsQueued"})
            return idsOf(DELIVERY).join()
        })
        // a reviewer ends a block of an address for every organization
        const reviewed = as(users.reviewer, null, () => {
            call("mantle.party.MessageServices.store#Suppression", {action: "end", suppressionId: prefix + "_N", evidenceText: "The address works again"})
            return idsOf(BLOCK).join()
        })
        return system(() => ({
            reviewed,
            queued,
            kept: ec.entity.find(DELIVERY).condition("messageDeliveryId", prefix + "_QUEUED").count(),
            ended: ec.entity.find(BLOCK).condition("messageSuppressionId", prefix + "_N").one().thruDate != null
        }))
    },
    then({reviewed, queued, kept, ended}) {
        reviewed == "ORS_A,ORS_N"
        queued == "ORS_A"
        kept == 1
        ended == true
    }
})
