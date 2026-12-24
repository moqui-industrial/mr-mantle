// What the specs of the portals' pages share: a site that serves an organization, its payment gateways and the operations as
// PASS calls them.
const settlement = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const tests = "mantle.account.PaymentTestServices."
// A portal operation as PASS calls it: its result, or the error kind a page shows.
function portal(name, input) {
    try {
        return ec.service
            .sync()
            .throwOnError(true)
            .name("mantle.account.PortalServices." + name)
            .parameters({input})
            .call().result
    } catch (error) {
        ec.message.clearErrors()
        return {errorKind: error.moquiErrorKind || "Error", errorMessage: String(error.message)}
    }
}
const access = (name, p) => settlement().call("mantle.party.ExternalAccessServices." + name, p)
// A gateway of the organization, its services those of PaymentTestServices.
function gateway(organizationPartyId, id, authorize, details, services = {}) {
    settlement().call("create#mantle.account.method.PaymentGatewayConfig", {
        paymentGatewayConfigId: id,
        paymentGatewayTypeEnumId: "PgtTest",
        description: "Portal gateway " + id,
        authorizeServiceName: tests + authorize + "#PaymentAuthorization",
        captureServiceName: tests + "alwaysApprove#PaymentCapture",
        detailsServiceName: tests + details + "#PaymentDetails",
        ...services
    })
    settlement().call("create#mantle.account.method.PaymentGatewayOrganization", {
        organizationPartyId,
        paymentGatewayConfigId: id,
        fromDate: 0,
        disabled: "N"
    })
}
const payThrough = (organizationPartyId, paymentGatewayConfigId) =>
    settlement().call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId, settings: {invoicePayGatewayConfigId: paymentGatewayConfigId}, changeReason: "Spec switch"})
function publicSite(siteId, org, hostname) {
    const c = settlement().call
    c("create#mantle.public.PublicSite", {
        siteId,
        ownerPartyId: org,
        name: siteId,
        statusId: "PsiPublished",
        registrationModeEnumId: "PrmInvitation",
        locale: "en",
        timeZone: "UTC",
        policyRevision: 1,
        generation: 1
    })
    c("create#mantle.public.PublicSiteParty", {siteId, partyId: ec.user.userAccount.partyId, statusId: "PspActive", roleEnumId: "PsroOwner", revision: 1})
    c("mantle.public.SiteServices.store#Mounts", {
        input: {
            siteId,
            expectedRevision: 1,
            mounts: [
                {app: "forum", pathPrefix: "/forum"},
                {app: "account", pathPrefix: "/account"},
                {app: "billing", pathPrefix: "/billing", targetId: org},
                {app: "supplier", pathPrefix: "/supplier", targetId: org}
            ],
            hosts: [{hostname, canonical: true}]
        }
    })
    return siteId
}

;({portal, access, gateway, payThrough, publicSite})
