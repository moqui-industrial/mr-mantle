// A sales order's ship-to checked when the order is taken (Big-Reviews1 E:C1-9; mantle.order.SalesOrderServices
// check#SalesOrderAddress): the order's own carrier gateway (here the seller's DefaultShipmentGatewayConfigId, the test
// carrier) checks the part's address through validate#PostalAddress, for one who may change the order; its answer is the
// address's trust and the gateway's message, which the order's view shows. A reader without SALES_ORDER_EDIT and another
// organization's seller are refused with the same request, and a seller with no gateway that checks addresses is told so.
// Standalone: SalesQuoteIssueFixtures (A and B), spec-local users and addresses.
// Run: ./moq test mr-mantle --spec SalesOrderAddress
const fx = ec.resource.script("component://mr-mantle/test/order/SalesQuoteIssueFixtures.js")
const {call, system, as, make, one} = fx
const orders = "mantle.order.SalesOrderServices."
let f
const users = {}
const addresses = {}

// a ship-to of the account at the postal code (the test carrier finds 99903 invalid)
function address(partyId, postalCode) {
    const mech = make("mantle.party.contact.ContactMech", {contactMechTypeEnumId: "CmtPostalAddress"})
    make("mantle.party.contact.PostalAddress", {
        contactMechId: mech.contactMechId,
        address1: "2 Dock St",
        city: "Salt Lake City",
        postalCode,
        countryGeoId: "USA"
    })
    make("mantle.party.contact.PartyContactMech", {
        partyId,
        contactMechId: mech.contactMechId,
        contactMechPurposeId: "PostalShippingDest",
        fromDate: ec.user.nowTimestamp
    })
    return mech.contactMechId
}
// a direct order of the seller for the account, shipping to the address: its id
function orderTo(username, organizationPartyId, customerPartyId, postalContactMechId) {
    const orderId = as(username, orders + "create#SalesOrder", {organizationPartyId, customerPartyId}).orderId
    system(() => call("update#mantle.order.OrderPart", {orderId, orderPartSeqId: "01", postalContactMechId}))
    return orderId
}
const check = (username, orderId) => as(username, orders + "check#SalesOrderAddress", {orderId})

spec({
    setupSpec() {
        f = fx.setup("SOA")
        system(() => {
            users.seller = fx.addUser(f, "seller", [f.orgA], ["SALES_VIEW", "SALES_TEAM_VIEW", "SALES_ORDER_EDIT"])
            users.reader = fx.addUser(f, "reader", [f.orgA], ["SALES_VIEW", "SALES_TEAM_VIEW"])
            users.sellerB = fx.addUser(f, "sellerb", [f.orgB], ["SALES_VIEW", "SALES_TEAM_VIEW", "SALES_ORDER_EDIT"])
            addresses.good = address(f.accounts.a, "84111")
            addresses.bad = address(f.accounts.a, "99903")
            addresses.b = address(f.accounts.b, "84111")
            call("mantle.party.PartyServices.store#PartySetting", {
                partyId: f.orgA,
                partySettingTypeId: "DefaultShipmentGatewayConfigId",
                settingValue: "TEST_SHIPPING"
            })
        })
    },
    cleanupSpec() {
        // the shared test gateway is used by no spec organization after (SEC-BAP-101 gatewayManaged)
        system(() =>
            ec.entity
                .find("mantle.party.PartySetting")
                .condition({partyId: f.orgA, partySettingTypeId: "DefaultShipmentGatewayConfigId"})
                .deleteAll()
        )
        login("john.doe")
    }
})

feature("the seller checks the order's ship-to with its gateway; a reader and another organization's seller are refused", {
    when() {
        const good = orderTo(users.seller, f.orgA, f.accounts.a, addresses.good)
        const bad = orderTo(users.seller, f.orgA, f.accounts.a, addresses.bad)
        const other = orderTo(users.sellerB, f.orgB, f.accounts.b, addresses.b)
        return {
            reader: check(users.reader, good),
            outsider: check(users.sellerB, good),
            before: as(users.seller, orders + "get#SalesOrder", {orderId: good}),
            checked: check(users.seller, good),
            invalid: check(users.seller, bad),
            after: as(users.seller, orders + "get#SalesOrder", {orderId: good}),
            readerView: as(users.reader, orders + "get#SalesOrder", {orderId: good}),
            noGateway: check(users.sellerB, other),
            trust: one("mantle.party.contact.ContactMech", {contactMechId: addresses.good}).trustLevelEnumId
        }
    },
    then(r) {
        r.reader.refused.includes("PERMISSION_DENIED")
        r.outsider.refused.includes("RECORD_UNAVAILABLE")
        r.before.order.shipTo.trustText == "Not checked" && r.before.can.checkAddress == true
        r.checked.refused == "" && r.checked.trustLevelEnumId == "CmtlValid" && r.checked.corrected == false
        r.trust == "CmtlValid"
        r.invalid.refused == "" && r.invalid.trustLevelEnumId == "CmtlInvalid" && r.invalid.validateMessage.includes("99903")
        r.after.order.shipTo.text.includes("2 Dock St") && r.after.order.shipTo.trustLevelEnumId == "CmtlValid"
        r.readerView.can.checkAddress == false
        r.noGateway.refused.includes("GATEWAY_UNAVAILABLE")
    }
})
