// A sales order's ship-to checked when the order is taken (Big-Reviews1 E:C1-9; mantle.order.SalesOrderServices
// check#SalesOrderAddress): the order's own carrier gateway (here the seller's DefaultShipmentGatewayConfigId, the test
// carrier) checks the part's address through validate#PostalAddress, for one who may change the order; its answer is the
// address's trust and the gateway's message, which the order's view shows. A reader without SALES_ORDER_EDIT and another
// organization's seller are refused with the same request, and a seller with no gateway that checks addresses is told so.
// A correction the gateway answers is a draft: the order keeps its ship-to until the seller confirms it
// (confirm#SalesOrderAddress), which also moves the order's unshipped shipment going there; an approved order, or a part of one,
// keeps its ship-to, on hold too.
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
        f = fx.setup("SAD")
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
        r.checked.refused == "" && r.checked.trustLevelEnumId == "CmtlValid" && r.checked.correction == null
        r.trust == "CmtlValid"
        r.invalid.refused == "" && r.invalid.trustLevelEnumId == "CmtlInvalid" && r.invalid.validateMessage.includes("99903")
        r.after.order.shipTo.text.includes("2 Dock St") && r.after.order.shipTo.trustLevelEnumId == "CmtlValid"
        r.readerView.can.checkAddress == false
        r.noGateway.refused.includes("GATEWAY_UNAVAILABLE")
    }
})

// the carrier's correction is the customer's address replacing the ship-to, as a gateway's validate writes it (the test carrier
// corrects nothing, so the spec writes the correction): shown on the order and kept off it until the seller confirms it, which
// moves the part of the order under way and its unshipped shipment, and not one already shipped; an approved order's part, or one
// approved before its hold, takes its address by an order change
feature("a carrier's correction waits for the seller's confirmation, which moves the order and its unshipped shipment", {
    when() {
        const orderId = orderTo(users.seller, f.orgA, f.accounts.a, addresses.good)
        const approved = orderTo(users.seller, f.orgA, f.accounts.a, addresses.good)
        // on hold: the order was placed before it, and its second part approved
        const held = orderTo(users.seller, f.orgA, f.accounts.a, addresses.good)
        const corrected = system(() => {
            const id = make("mantle.party.contact.ContactMech", {
                contactMechTypeEnumId: "CmtPostalAddress",
                replacesContactMechId: addresses.good
            }).contactMechId
            make("mantle.party.contact.PostalAddress", {
                contactMechId: id,
                address1: "2 Dock Street",
                city: "Salt Lake City",
                postalCode: "84111",
                countryGeoId: "USA"
            })
            make("mantle.party.contact.PartyContactMech", {
                partyId: f.accounts.a,
                contactMechId: id,
                contactMechPurposeId: "PostalShippingDest",
                fromDate: ec.user.nowTimestamp
            })
            // processing (its shipment under way) and approved, written directly: the rule is the confirmation, not how the
            // order got there
            for (const [id, statusId] of [
                [orderId, "OrderProcessing"],
                [approved, "OrderApproved"]
            ])
                for (const [entity, key] of [
                    ["mantle.order.OrderHeader", {orderId: id}],
                    ["mantle.order.OrderPart", {orderId: id, orderPartSeqId: "01"}]
                ])
                    ec.entity.find(entity).condition(key).one().set("statusId", statusId).update()
            const onHold = holdReturnStatusId => ({statusId: "OrderHold", holdReturnStatusId})
            ec.entity.find("mantle.order.OrderPart").condition({orderId: held}).updateAll(onHold("OrderPlaced"))
            const part = one("mantle.order.OrderPart", {orderId: held, orderPartSeqId: "01"})
            ec.entity
                .makeValue("mantle.order.OrderPart")
                .setAll(part.getMap())
                .setAll({orderPartSeqId: "02", ...onHold("OrderApproved")})
                .create()
            ec.entity.find("mantle.order.OrderHeader").condition({orderId: held}).updateAll(onHold("OrderPlaced"))
            for (const [shipmentId, statusId, ofOrder, orderPartSeqId] of [
                ["SAD_SHIP_OPEN", "ShipInput", orderId, "01"],
                ["SAD_SHIP_GONE", "ShipShipped", orderId, "01"],
                ["SAD_SHIP_HELD", "ShipInput", held, "02"]
            ]) {
                make("mantle.shipment.Shipment", {
                    shipmentId,
                    shipmentTypeEnumId: "ShpTpSales",
                    statusId,
                    fromPartyId: f.orgA,
                    toPartyId: f.accounts.a
                })
                make("mantle.shipment.ShipmentRouteSegment", {
                    shipmentId,
                    shipmentRouteSegmentSeqId: "01",
                    destPostalContactMechId: addresses.good
                })
                make("mantle.shipment.ShipmentItem", {shipmentId, productId: f.product, quantity: 1})
                make("mantle.shipment.ShipmentItemSource", {
                    shipmentItemSourceId: shipmentId + "_SIS",
                    shipmentId,
                    orderId: ofOrder,
                    orderPartSeqId,
                    productId: f.product,
                    quantity: 1
                })
            }
            return id
        })
        const destination = shipmentId =>
            one("mantle.shipment.ShipmentRouteSegment", {shipmentId, shipmentRouteSegmentSeqId: "01"}).destPostalContactMechId
        const view = as(users.seller, orders + "get#SalesOrder", {orderId})
        const checked = check(users.seller, orderId)
        const shipToBefore = one("mantle.order.OrderPart", {orderId, orderPartSeqId: "01"}).postalContactMechId
        const confirm = (username, contactMechId) => as(username, orders + "confirm#SalesOrderAddress", {orderId, contactMechId})
        const reader = confirm(users.reader, corrected)
        const notCorrection = confirm(users.seller, addresses.bad)
        const confirmed = confirm(users.seller, corrected)
        const confirmOf = id => as(users.seller, orders + "confirm#SalesOrderAddress", {orderId: id, contactMechId: corrected})
        const approvedConfirm = confirmOf(approved)
        const canOf = id =>
            as(users.seller, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId: id}).parts.map(
                row => row.can.confirmAddress
            )
        const heldCan = canOf(held)
        const heldConfirm = confirmOf(held)
        // approved before the hold as a whole
        system(() =>
            ec.entity
                .find("mantle.order.OrderPart")
                .condition({orderId: held})
                .updateAll({postalContactMechId: addresses.good, holdReturnStatusId: "OrderApproved"})
        )
        system(() =>
            ec.entity.find("mantle.order.OrderHeader").condition({orderId: held}).updateAll({holdReturnStatusId: "OrderApproved"})
        )
        const wholeConfirm = confirmOf(held)
        return {
            heldCan,
            heldConfirm,
            wholeConfirm,
            approvedCan: canOf(approved)[0],
            approvedView: as(users.seller, orders + "get#SalesOrder", {orderId: approved}),
            heldShipment: destination("SAD_SHIP_HELD"),
            heldShipTo: one("mantle.order.OrderPart", {orderId: held, orderPartSeqId: "01"}).postalContactMechId,
            corrected,
            view,
            checked,
            shipToBefore,
            reader,
            notCorrection,
            confirmed,
            approvedConfirm,
            approvedShipTo: one("mantle.order.OrderPart", {orderId: approved, orderPartSeqId: "01"}).postalContactMechId,
            shipTo: one("mantle.order.OrderPart", {orderId, orderPartSeqId: "01"}).postalContactMechId,
            open: destination("SAD_SHIP_OPEN"),
            gone: destination("SAD_SHIP_GONE")
        }
    },
    then(r) {
        r.view.order.shipTo.correction.contactMechId == r.corrected &&
            r.view.order.shipTo.correction.text.includes("2 Dock Street")
        r.view.can.confirmAddress == true
        r.checked.correction.contactMechId == r.corrected
        r.shipToBefore == addresses.good
        r.reader.refused.includes("PERMISSION_DENIED")
        r.notCorrection.refused.includes("ADDRESS_UNAVAILABLE")
        r.confirmed.refused == "" && r.confirmed.shipmentIds == ["SAD_SHIP_OPEN"]
        r.shipTo == r.corrected
        r.open == r.corrected
        r.gone == addresses.good
        // an approved order's address changes by an order change
        r.approvedConfirm.refused.includes("ORDER_APPROVED") && r.approvedShipTo == addresses.good
        r.approvedCan.shown == true && r.approvedCan.allowed == false && r.approvedCan.reason.includes("propose a change")
        r.approvedView.can.confirmAddress == false
        r.heldCan.map(row => row.allowed) == [true, false]
        r.heldConfirm.refused == "" && r.heldConfirm.orderPartSeqIds == ["01"] && r.heldConfirm.shipmentIds == []
        r.heldShipment == addresses.good
        r.wholeConfirm.refused.includes("ORDER_APPROVED") && r.heldShipTo == addresses.good
    }
})
