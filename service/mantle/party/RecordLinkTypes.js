/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * The record type registrations (mantle.record.RecordLinkType, SEC-BOS-87): which types get#RecordLinkInfo
 * rules in its own code, so a registration of one may say codeRule Y, and what is wrong with a registration as loaded.
 */
// the types get#RecordLinkInfo's joins and rules cover (Mantle's seed rows in entity/record/RecordEntities.xml): only these may claim
// codeRule; any other registration names its own rule
const codeRuled = new Set([
    "mantle.order.OrderHeader",
    "mantle.request.Request",
    "mantle.work.effort.WorkEffort",
    "moqui.resource.wiki.WikiPage",
    "mantle.sales.opportunity.SalesOpportunity",
    "mantle.party.Party",
    "mantle.facility.Facility",
    "mantle.ledger.transaction.AcctgTrans",
    "mantle.product.bom.ProductBom",
    "mantle.party.agreement.Agreement",
    "mantle.product.maintenance.AssetMaintenance",
    "mantle.party.communication.CommunicationEvent",
    "mantle.account.invoice.Invoice",
    "mantle.account.payment.Payment",
    "mantle.account.method.PaymentMethod",
    "mantle.product.Product",
    "mantle.product.category.ProductCategory",
    "mantle.shipment.Shipment",
    "mantle.product.asset.Asset",
    "mantle.product.quality.QualityInspection",
    "mantle.order.return.ReturnHeader",
    "mantle.humanres.employment.Employment",
    "mantle.humanres.employment.EmploymentApplication",
    "mantle.humanres.ability.PartyQualification",
    "mantle.humanres.ability.PerformanceReview",
    "mantle.humanres.payroll.Payslip",
    "mantle.marketing.campaign.MarketingCampaign",
    "mantle.marketing.campaign.CampaignSend",
    "mantle.work.registration.EventRegistration",
    "moqui.resource.GitMergeRequest",
    "moqui.resource.GitRepository",
    "mantle.work.time.Timesheet",
    "moqui.security.UserAccount",
    "moqui.security.UserGroup",
    "moqui.entity.EntityAuditLog",
    "mantle.order.OrderContent",
    "mantle.product.feature.ProductFeature",
    "mantle.product.feature.ProductFeatureGroup",
    "mantle.product.ProductIdentifierPolicy",
    "mantle.product.ProductIdentification",
    "mantle.product.ProductCatalogOperation",
    "mantle.product.ProductContent",
    "mantle.product.category.ProductCategoryContent",
    "mantle.product.ContentEditConflict",
    "mantle.product.receipt.AssetReceipt",
    "mantle.product.issuance.AssetIssuance",
    "mantle.product.asset.AssetDetail",
    "mantle.product.asset.AssetBookEvent",
    "mantle.product.asset.AssetRevaluationPreview",
    "mantle.ledger.transaction.PostingOperation",
    "mantle.product.cost.ProductStandardCost",
    "mantle.product.cost.ProductStandardCostComponent",
    "mantle.product.cost.ProductCostCalculation",
    "mantle.product.bom.ProductBomItem",
    "mantle.work.method.MethodReleaseDecision",
    "mantle.work.production.WorkCenter",
    "mantle.work.production.WorkCenterRate"
])
const ruled = row => !!row.visibleService || !!((row.parentEntityName || row.parentEntityField) && row.parentField)
        || !!row.siteField || !!row.organizationField

// A membership is scoped to a site and effective now. The public site being published alone grants no
// access to records, and a site's membership cannot replace a narrower forum or application rule.
function siteMember(siteId) {
    if (!siteId || !ec.user.userId) return false
    const core = ec.resource.script("component://mr-mantle/service/mantle/forum/ForumCore.js")
    const membership = core.member(siteId)
    return !!membership && membership.statusId === "PspActive" && core.active(membership)
        && !core.sanctioned(siteId, membership.partyId, null, "suspend")
        && core.one("mantle.public.PublicSite", {siteId})?.statusId === "PsiPublished"
}
// Whether a registration's codeRule stands: Y on a type of the fixed list only.
const codeRuleHolds = row => row.codeRule === "Y" && codeRuled.has(String(row.recordEntityName))
// What is wrong with a registration as loaded (the RecordLinkTypeRuleless EECA logs it), or null.
// Whether a registration names a rule (visibleService, a parent, an organization field) for a type get#RecordLinkInfo rules itself:
// that rule is never used there, so another component cannot replace Mantle's own (an order's, a message's).
const overridesCode = row => codeRuled.has(String(row.recordEntityName)) && ruled(row)
function problemOf(row) {
    if (row.disabled === "Y") return null
    if (overridesCode(row))
        return "names a visibility rule for a type get#RecordLinkInfo rules itself; the rule is ignored and Mantle's own applies"
    if (row.codeRule === "Y" && !codeRuled.has(String(row.recordEntityName)))
        return "claims codeRule, but get#RecordLinkInfo has no rule of its own for it; only a system administrator sees its records until it names its rule"
    if (ruled(row) || codeRuleHolds(row) || row.publicRead === "Y") return null
    return "has no visibility rule: only a system administrator sees its records until it names visibleService, a parent, siteField or organizationField, or says publicRead"
}
;({codeRuled, codeRuleHolds, overridesCode, problemOf, siteMember})
