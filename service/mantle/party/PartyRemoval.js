// Whether a party may be removed and its removal, for a contact somebody deletes (ContactBookServices.delete#Contact) and an applicant
// past their period (humanres/RecordRetention.js). The caller has checked who may, and disables authorization or runs in the
// system's scope where the rows are not all the user's to find.
const {find} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
// The rows that refer to a party and are not its own: each foreign key to Party in the data model, and the generic record links.
// Keep this with the data model.
const REFERENCES = {
    "mantle.account.financial.FinancialAccount": ["organizationPartyId", "ownerPartyId"],
    "mantle.account.financial.FinancialAccountTrans": ["fromPartyId", "toPartyId"],
    "mantle.account.invoice.Invoice": ["fromPartyId", "toPartyId", "overrideOrgPartyId"],
    "mantle.account.invoice.InvoiceItemDetail": ["partyId"],
    "mantle.account.invoice.InvoiceItemAssoc": ["fromPartyId", "toPartyId"],
    "mantle.account.invoice.InvoiceParty": ["partyId"],
    "mantle.account.method.PaymentMethod": ["ownerPartyId"],
    "mantle.account.method.BankAccount": ["bankPartyId"],
    "mantle.account.payment.Payment": ["fromPartyId", "toPartyId", "overrideOrgPartyId"],
    "mantle.approval.Approval": ["organizationPartyId", "subjectPartyId", "requestedByPartyId"],
    "mantle.approval.ApprovalDecision": ["decidedByPartyId"],
    "mantle.approval.ApprovalContributor": ["partyId"],
    "mantle.approval.ApprovalPolicy": [
        "organizationPartyId",
        "departmentPartyId",
        "subjectPartyId",
        "approverPartyId",
        "alternatePartyId"
    ],
    "mantle.ledger.account.GlAccountOrganization": ["organizationPartyId"],
    "mantle.ledger.account.GlAccountOrgTimePeriod": ["organizationPartyId"],
    "mantle.ledger.config.AssetTypeGlAccount": ["organizationPartyId"],
    "mantle.ledger.config.CreditCardTypeGlAccount": ["organizationPartyId"],
    "mantle.ledger.config.FinancialAccountTypeGlAccount": ["organizationPartyId"],
    "mantle.ledger.config.FinancialAccountReasonGlAccount": ["organizationPartyId"],
    "mantle.ledger.config.GlAccountTypeDefault": ["organizationPartyId"],
    "mantle.ledger.config.InvoiceTypeTransType": ["organizationPartyId"],
    "mantle.ledger.config.ItemTypeGlAccount": ["organizationPartyId"],
    "mantle.ledger.config.PaymentInstrumentGlAccount": ["organizationPartyId"],
    "mantle.ledger.config.PaymentTypeGlAccount": ["organizationPartyId"],
    "mantle.ledger.config.ProductCategoryGlAccount": ["organizationPartyId"],
    "mantle.ledger.config.ProductGlAccount": ["organizationPartyId"],
    "mantle.ledger.config.TaxAuthorityGlAccount": ["organizationPartyId"],
    "mantle.ledger.config.VarianceReasonGlAccount": ["organizationPartyId"],
    "mantle.ledger.config.PartyAcctgPreference": ["organizationPartyId"],
    "mantle.ledger.config.AccountingPolicy": ["organizationPartyId"],
    "mantle.ledger.config.DocumentPolicy": ["organizationPartyId"],
    "mantle.account.invoice.SettlementTermLine": ["organizationPartyId"],
    "mantle.ledger.transaction.AcctgTrans": ["organizationPartyId", "otherPartyId"],
    "mantle.ledger.transaction.GlJournal": ["organizationPartyId"],
    "mantle.other.budget.BudgetParty": ["partyId"],
    "mantle.other.tax.TaxAuthority": ["taxAuthPartyId"],
    "mantle.other.tax.TaxAuthorityParty": ["partyId"],
    "mantle.facility.Facility": ["ownerPartyId"],
    "mantle.facility.FacilityCertification": ["contactPartyId", "auditorPartyId", "auditorOrgPartyId"],
    "mantle.facility.FacilityGroupParty": ["partyId"],
    "mantle.facility.FacilityParty": ["partyId"],
    "mantle.humanres.ability.PartySkill": ["partyId"],
    "mantle.humanres.employment.Employee": ["partyId"],
    "mantle.humanres.employment.EmploymentApplication": ["applyingPartyId", "referredByPartyId", "approverPartyId"],
    "mantle.humanres.employment.EmploymentLeave": ["approverPartyId"],
    "mantle.humanres.employment.EmploymentPayDetail": ["payeePartyId"],
    "mantle.humanres.employment.PayrollAdjustment": ["organizationPartyId", "payeePartyId"],
    "mantle.humanres.employment.WorkTypeGlOverride": ["organizationPartyId"],
    "mantle.humanres.position.EmplPosition": ["organizationPartyId"],
    "mantle.humanres.position.EmplPositionClassParty": ["partyId"],
    "mantle.humanres.position.EmplPositionParty": ["partyId"],
    "mantle.humanres.rate.RateAmount": ["partyId"],
    "mantle.marketing.campaign.MarketingCampaignParty": ["partyId"],
    "mantle.marketing.contact.ContactList": ["ownerPartyId"],
    "mantle.marketing.contact.ContactListCommStatus": ["partyId"],
    "mantle.marketing.contact.ContactListParty": ["partyId"],
    "mantle.marketing.contact.ContactListToken": ["partyId"],
    "mantle.marketing.segment.MarketSegment": ["ownerPartyId"],
    "mantle.marketing.segment.MarketSegmentParty": ["partyId"],
    "mantle.media.MediaCollection": ["organizationPartyId"],
    "mantle.media.MediaLibrary": ["organizationPartyId"],
    "mantle.media.MediaSourceOffer": ["organizationPartyId"],
    "mantle.order.OrderContent": ["partyId"],
    "mantle.order.OrderEmailMessage": ["partyId"],
    "mantle.order.OrderHeader": ["enteredByPartyId"],
    "mantle.order.OrderItemFormResponse": ["partyId"],
    "mantle.order.OrderItemParty": ["partyId"],
    "mantle.order.OrderPart": ["vendorPartyId", "customerPartyId", "carrierPartyId"],
    "mantle.order.OrderPartParty": ["partyId"],
    "mantle.order.return.ReturnHeader": ["customerPartyId", "vendorPartyId", "carrierPartyId"],
    "mantle.party.MessageDelivery": ["recipientPartyId"],
    "mantle.party.Party": ["ownerPartyId", "mergedToPartyId"],
    "mantle.party.PartyBadge": ["partyId", "organizationPartyId"],
    "mantle.party.PartyConsent": ["partyId"],
    "mantle.party.PartyIdentification": ["issuedByPartyId"],
    "mantle.party.PartyRelationship": ["toPartyId"],
    "mantle.party.agreement.Agreement": ["organizationPartyId", "otherPartyId"],
    "mantle.party.agreement.AgreementParty": ["partyId"],
    "mantle.party.communication.CommunicationEvent": ["fromPartyId", "toPartyId"],
    "mantle.party.communication.CommunicationEventParty": ["partyId"],
    "mantle.party.contact.ContactBook": ["organizationPartyId"],
    "mantle.product.asset.Asset": ["ownerPartyId"],
    "mantle.product.asset.AssetPartyAssignment": ["partyId"],
    "mantle.product.asset.AssetPoolParty": ["partyId"],
    "mantle.product.asset.Lot": ["mfgPartyId"],
    "mantle.product.asset.PhysicalInventory": ["partyId"],
    "mantle.product.asset.InventoryCount": ["assigneePartyId"],
    "mantle.product.issuance.AssetIssuanceParty": ["partyId"],
    "mantle.product.maintenance.AssetRegistration": ["govAgencyPartyId", "providerPartyId"],
    "mantle.product.Product": ["ownerPartyId"],
    "mantle.product.ProductParty": ["partyId"],
    "mantle.product.category.ProductCategory": ["ownerPartyId"],
    "mantle.product.feature.ProductFeature": ["ownerPartyId"],
    "mantle.product.subscription.Subscription": ["subscriberPartyId"],
    "mantle.product.store.ProductStore": ["organizationPartyId"],
    "mantle.product.store.ProductStoreParty": ["partyId"],
    "mantle.product.store.ProductStorePromoCodeParty": ["partyId"],
    "mantle.product.store.ProductStoreShippingGateway": ["carrierPartyId"],
    "mantle.product.store.ProductStoreShipOption": ["carrierPartyId"],
    "mantle.product.store.ProductStoreGroupParty": ["partyId"],
    "mantle.request.Request": ["filedByPartyId"],
    "mantle.request.RequestCategory": ["responsiblePartyId"],
    "mantle.request.RequestEmailMessage": ["partyId"],
    "mantle.request.RequestItem": ["supplierPartyId"],
    "mantle.request.RequestParty": ["partyId"],
    "mantle.request.requirement.RequirementParty": ["partyId"],
    "mantle.sales.opportunity.SalesOpportunity": ["accountPartyId"],
    "mantle.sales.opportunity.SalesOpportunityParty": ["partyId"],
    "mantle.sales.forecast.SalesForecast": ["organizationPartyId", "internalPartyId"],
    "mantle.shipment.Shipment": ["fromPartyId", "toPartyId"],
    "mantle.shipment.ShipmentParty": ["partyId"],
    "mantle.shipment.ShipmentRouteSegment": ["carrierPartyId"],
    "mantle.shipment.carrier.CarrierShipmentMethod": ["carrierPartyId"],
    "mantle.shipment.carrier.CarrierShipmentBoxType": ["carrierPartyId"],
    "mantle.shipment.carrier.ShippingGatewayCarrier": ["carrierPartyId"],
    "mantle.shipment.carrier.ShippingGatewayMethod": ["carrierPartyId"],
    "mantle.work.calendar.Calendar": ["ownerPartyId"],
    "mantle.work.calendar.CalendarShare": ["partyId"],
    "mantle.work.chore.Chore": ["organizationPartyId", "lookPartyId", "createdByPartyId"],
    "mantle.work.chore.ChoreParticipant": ["partyId"],
    "mantle.work.chore.ChoreOccurrence": ["turnPartyId", "doneByPartyId", "closedByPartyId", "lookedByPartyId"],
    "mantle.work.effort.WorkEffort": ["ownerPartyId"],
    "mantle.work.effort.WorkEffortCategory": ["ownerPartyId"],
    "mantle.work.effort.ProjectProfile": ["intakeTriagePartyId"],
    "mantle.work.effort.MilestoneApprovalFact": ["approverPartyId"],
    "mantle.work.effort.WorkEffortParty": ["partyId"],
    "mantle.work.effort.WorkEffortReminder": ["partyId"],
    "mantle.work.effort.WorkEffortSnooze": ["partyId"],
    "mantle.work.effort.WorkHelpRequest": ["organizationPartyId", "askedByPartyId", "askedPartyId", "answeredByPartyId"],
    "mantle.work.time.TimeEntry": ["partyId", "teamPartyId", "clientPartyId"],
    "mantle.work.time.Timesheet": ["partyId", "clientPartyId"]
}
const RECORD_LINKS = [
    "mantle.party.communication.CommunicationEventRecord",
    "mantle.work.effort.WorkEffortRecord",
    "mantle.party.communication.EmailMessageRecord"
]
// A party's own rows.
const OWN = [
    "contact.ContactBookGroupParty",
    "contact.ContactBookParty",
    "contact.PartyContactMech",
    "PartyClassificationAppl",
    "PartyContent",
    "PartyDimension",
    "PartyGeoPoint",
    "PartyIdentification",
    "PartyRole",
    "PartySetting"
].map(name => "mantle.party." + name)

// entityName.fieldName of the rows that refer to the party, at most `limit` of them.
function references(partyId, limit = 5) {
    const names = []
    for (const [entityName, fields] of Object.entries(REFERENCES))
        for (const field of fields) {
            if (names.length >= limit) return names
            try {
                if (ec.entity.find(entityName).condition(field, partyId).disableAuthz().count() > 0)
                    names.push(`${entityName}.${field}`)
            } catch (err) {
                // a reference that cannot be checked keeps the party: what it was asked for loses nothing by that
                ec.logger.error(`Party ${partyId}: ${entityName}.${field} not checked: ${err?.message ?? err}`)
                names.push(`${entityName}.${field}`)
            }
        }
    // a household that trusts another, whose own row would go with it
    const trusts = {fromPartyId: partyId, relationshipTypeEnumId: "PrtTrustedHousehold"}
    if (names.length < limit && find("mantle.party.PartyRelationship", trusts).disableAuthz().count() > 0)
        names.push("mantle.party.PartyRelationship.fromPartyId")
    for (const entityName of RECORD_LINKS)
        if (
            names.length < limit &&
            ec.entity
                .find(entityName)
                .condition("recordEntityName", "mantle.party.Party")
                .condition("recordId", partyId)
                .disableAuthz()
                .count() > 0
        )
            names.push(`${entityName}.recordId`)
    return names
}
// The rows of any other entity that has a foreign key to the party, its own aside: what REFERENCES may not name yet.
const foreignRows = party =>
    Array.from(
        party.findRelatedFk([
            ...OWN,
            "mantle.party.Party",
            "mantle.party.Person",
            "mantle.party.Organization",
            "mantle.party.PartyNotDuplicate"
        ])
    )
// The party and its own rows, once nothing else refers to it. contacts: its addresses, phones and mail addresses too, those no other
// record has.
function remove(party, {contacts = false} = {}) {
    const {partyId} = party
    const contactMechIds = contacts
        ? new Set(
              Array.from(find("mantle.party.contact.PartyContactMech", {partyId}).disableAuthz().list()).map(
                  row => row.contactMechId
              )
          )
        : []
    // all of them, a slot the user does not read included: the checks above are what deleting asks
    for (const entityName of OWN) ec.entity.find(entityName).condition("partyId", partyId).disableAuthz().deleteAll()
    ec.entity.find("mantle.party.PartyRelationship").condition("fromPartyId", partyId).deleteAll()
    for (const field of ["partyId", "otherPartyId"])
        ec.entity.find("mantle.party.PartyNotDuplicate").condition(field, partyId).disableAuthz().deleteAll()
    ec.entity
        .find("mantle.record.RecordFollower")
        .condition("recordEntityName", "mantle.party.Party")
        .condition("recordId", partyId)
        .disableAuthz()
        .deleteAll()
    ec.entity.find("mantle.party.Person").condition("partyId", partyId).deleteAll()
    ec.entity.find("mantle.party.Organization").condition("partyId", partyId).deleteAll()
    party.delete()
    for (const contactMechId of contactMechIds) removeContactMech(contactMechId)
}
const KINDS = ["mantle.party.contact.PostalAddress", "mantle.party.contact.TelecomNumber"]
function removeContactMech(contactMechId) {
    const byId = entityName => ec.entity.find(entityName).condition("contactMechId", contactMechId).disableAuthz()
    const mech = byId("mantle.party.contact.ContactMech").one()
    if (!mech) return
    const kinds = KINDS.map(entityName => byId(entityName).one()).filter(Boolean)
    if (mech.findRelatedFk(KINDS).length || kinds.some(row => row.findRelatedFk(["mantle.party.contact.ContactMech"]).length))
        return
    for (const row of kinds) row.delete()
    mech.delete()
}
;({references, foreignRows, remove})
