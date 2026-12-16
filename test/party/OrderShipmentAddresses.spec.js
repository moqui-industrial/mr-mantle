// An order's ship-to and a shipment's addresses change through services of their own (mr-moqui plans/Big-Reviews1.md 2.1,
// G:B2-5; the owner's Q6): the party's contact services (store#PartyContactInfo, create#PostalAddress,
// update#PartyPostalAddress) change no order or shipment; set#OrderPartAddress takes the order's organization, the edit
// permission of the part's direction and a part still editable; set#ShipmentAddress a shipment permission, a shipment of a
// facility of the user's organizations and one not yet shipped. Standalone: spec-local organizations, users and records.
const prefix = "OSADDR"
const org = prefix + "_ORG"
const otherOrg = prefix + "_ORG2"
const customer = prefix + "_CUST"
const facility = prefix + "_FAC"
const otherFacility = prefix + "_OFAC"
const SALE = prefix + "_SO"
const DONE = prefix + "_DONE"
const OTHER = prefix + "_OTHER"
const SHIP = prefix + "_SHIP"
const SHIPPED = prefix + "_SHIPPED"
const OTHER_SHIP = prefix + "_OSHIP"
const SIDES = prefix + "_SIDES"
const C = "mantle.party.ContactServices."
const setOrder = "mantle.order.OrderServices.set#OrderPartAddress"
const setShipment = "mantle.shipment.ShipmentServices.set#ShipmentAddress"

const call = (name, parameters) => ec.service.sync().name(name).parameters(parameters).disableAuthz().call() || {}
// a call as a user in its own transaction, with the error it gave ("" when none)
function as(username, service, parameters) {
    login(username)
    ec.artifactExecution.disableAuthz()
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
function party(partyId, roleTypeId, typeId = "PtyOrganization") {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: typeId})
    if (typeId === "PtyOrganization") call("create#mantle.party.Organization", {partyId, organizationName: partyId})
    else call("create#mantle.party.Person", {partyId, firstName: partyId, lastName: "Spec"})
    if (roleTypeId) call("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
// a user of the organization (or of another) holding the permissions
function user(partyId, permissions, ofOrg = org) {
    call("create#moqui.security.UserGroup", {userGroupId: partyId + "_G"})
    for (const userPermissionId of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: partyId + "_G", userPermissionId, fromDate: 0})
    party(partyId, null, "PtyPerson")
    call("create#moqui.security.UserAccount", {
        userId: partyId,
        username: partyId.toLowerCase(),
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    call("create#moqui.security.UserGroupMember", {userId: partyId, userGroupId: partyId + "_G", fromDate: 0})
    call("create#mantle.party.PartyRelationship", {
        fromPartyId: partyId,
        toPartyId: ofOrg,
        relationshipTypeEnumId: "PrtAgent",
        toRoleTypeId: "OrgInternal",
        fromDate: 0
    })
    return partyId.toLowerCase()
}
// an order of the seller to the customer, its parts in the status shipping to the address
function order(orderId, vendorPartyId, statusId, address, partCount = 1) {
    call("create#mantle.order.OrderHeader", {
        orderId,
        statusId,
        currencyUomId: "USD",
        entryDate: ec.user.nowTimestamp,
        orderRevision: 1
    })
    for (let n = 1; n <= partCount; n++)
        call("create#mantle.order.OrderPart", {
            orderId,
            orderPartSeqId: "0" + n,
            statusId,
            vendorPartyId,
            customerPartyId: customer,
            postalContactMechId: address
        })
}
// an outgoing shipment from the facility to the address
function shipment(shipmentId, originFacilityId, statusId, address) {
    call("create#mantle.shipment.Shipment", {shipmentId, shipmentTypeEnumId: "ShpTpSales", statusId, toPartyId: customer})
    call("create#mantle.shipment.ShipmentRouteSegment", {
        shipmentId,
        shipmentRouteSegmentSeqId: "01",
        originFacilityId,
        destPostalContactMechId: address
    })
}
const address = (address1, purpose = "PostalShippingDest") =>
    call(C + "create#PostalAddress", {
        partyId: customer,
        contactMechPurposeId: purpose,
        address1,
        city: "Springfield",
        postalCode: "11111",
        countryGeoId: "USA"
    }).contactMechId
const partOf = (orderId, orderPartSeqId = "01") =>
    ec.entity.find("mantle.order.OrderPart").condition({orderId, orderPartSeqId}).useCache(false).disableAuthz().one()
const segmentOf = (shipmentId, shipmentRouteSegmentSeqId = "01") =>
    ec.entity
        .find("mantle.shipment.ShipmentRouteSegment")
        .condition({shipmentId, shipmentRouteSegmentSeqId})
        .useCache(false)
        .disableAuthz()
        .one()
const ids = {}
let seller, stock, outsider

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        party(org, "OrgInternal")
        party(otherOrg, "OrgInternal")
        party(customer, "Customer")
        call("create#mantle.facility.Facility", {facilityId: facility, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: org})
        call("create#mantle.facility.Facility", {
            facilityId: otherFacility,
            facilityTypeEnumId: "FcTpWarehouse",
            ownerPartyId: otherOrg
        })
        seller = user(prefix + "_SELLER", ["SALES_ORDER_EDIT"])
        // Marble's Stock: the warehouse permissions, no order permission
        stock = user(prefix + "_STOCK", ["SHIPMENT_PICK", "SHIPMENT_PACK", "SHIPMENT_SHIP", "STOCK_RECEIVE"])
        outsider = user(prefix + "_OUTSIDER", ["SALES_ORDER_EDIT", "SHIPMENT_PACK"], otherOrg)
        ids.old = address("1 Old Street")
        order(SALE, org, "OrderPlaced", ids.old, 2)
        order(DONE, org, "OrderCompleted", ids.old)
        order(OTHER, otherOrg, "OrderPlaced", ids.old)
        shipment(SHIP, facility, "ShipPacked", ids.old)
        shipment(SHIPPED, facility, "ShipShipped", ids.old)
        shipment(OTHER_SHIP, otherFacility, "ShipInput", ids.old)
    }
})

feature("the party's contact services change no order's or shipment's address", {
    when() {
        const contact = {
            partyId: customer,
            postalContactMechPurposeId: "PostalShippingDest",
            city: "Springfield",
            postalCode: "11111"
        }
        const created = as(stock, C + "store#PartyContactInfo", {
            ...contact,
            address1: "2 Stock Street",
            orderId: SALE,
            orderPartSeqId: "01",
            shipmentId: OTHER_SHIP,
            shipmentRouteSegmentSeqId: "01",
            shipmentSetDest: true
        })
        const updated = as(stock, C + "store#PartyContactInfo", {
            ...contact,
            address1: "3 Stock Street",
            postalContactMechId: ids.old,
            orderId: SALE,
            shipmentId: OTHER_SHIP
        })
        const direct = as(stock, C + "create#PostalAddress", {
            ...contact,
            address1: "4 Stock Street",
            contactMechPurposeId: "PostalShippingDest",
            orderId: OTHER,
            orderPartSeqId: "01"
        })
        return {created, updated, direct, sale: partOf(SALE), other: partOf(OTHER), otherShip: segmentOf(OTHER_SHIP)}
    },
    then({created, updated, direct, sale, other, otherShip}) {
        created.error == "" && created.postalContactMechId != null
        updated.error == "" && updated.postalContactMechId != ids.old
        direct.error == ""
        sale.postalContactMechId == ids.old
        other.postalContactMechId == ids.old
        otherShip.destPostalContactMechId == ids.old
    }
})

feature("an order's ship-to is set by an editor of its organization while its part is editable", {
    when() {
        ids.sale = address("5 Sale Street")
        const byStock = as(stock, setOrder, {orderId: SALE, orderPartSeqId: "01", postalContactMechId: ids.sale})
        const byOutsider = as(outsider, setOrder, {orderId: SALE, orderPartSeqId: "01", postalContactMechId: ids.sale})
        const unchanged = partOf(SALE).postalContactMechId
        // the part named, and each part that had the replaced address
        const set = as(seller, setOrder, {orderId: SALE, postalContactMechId: ids.sale, replacesContactMechId: ids.old})
        const closed = as(seller, setOrder, {orderId: DONE, orderPartSeqId: "01", postalContactMechId: ids.sale})
        const otherOrder = as(seller, setOrder, {orderId: OTHER, orderPartSeqId: "01", postalContactMechId: ids.sale})
        return {byStock, byOutsider, unchanged, set, closed, otherOrder}
    },
    then({byStock, byOutsider, unchanged, set, closed, otherOrder}) {
        byStock.error.includes("PERMISSION_DENIED")
        byOutsider.error.includes("ORDER_UNAVAILABLE")
        unchanged == ids.old
        set.error == ""
        partOf(SALE, "01").postalContactMechId == ids.sale && partOf(SALE, "02").postalContactMechId == ids.sale
        closed.error.includes("PART_NOT_EDITABLE") && partOf(DONE).postalContactMechId == ids.old
        otherOrder.error.includes("ORDER_UNAVAILABLE") && partOf(OTHER).postalContactMechId == ids.old
    }
})

feature("Stock sets a shipment's address until it ships, of its own organization's facilities only", {
    when() {
        ids.ship = address("6 Ship Street")
        const bySeller = as(seller, setShipment, {
            shipmentId: SHIP,
            postalContactMechId: ids.ship,
            replacesContactMechId: ids.old
        })
        const set = as(stock, setShipment, {shipmentId: SHIP, postalContactMechId: ids.ship, replacesContactMechId: ids.old})
        const shipped = as(stock, setShipment, {
            shipmentId: SHIPPED,
            postalContactMechId: ids.ship,
            replacesContactMechId: ids.old
        })
        const otherShipment = as(stock, setShipment, {
            shipmentId: OTHER_SHIP,
            postalContactMechId: ids.ship,
            replacesContactMechId: ids.old
        })
        const byOutsider = as(outsider, setShipment, {
            shipmentId: SHIP,
            postalContactMechId: ids.old,
            replacesContactMechId: ids.ship
        })
        return {bySeller, set, shipped, otherShipment, byOutsider}
    },
    then({bySeller, set, shipped, otherShipment, byOutsider}) {
        bySeller.error.includes("PERMISSION_DENIED")
        set.error == "" && segmentOf(SHIP).destPostalContactMechId == ids.ship
        shipped.error.includes("SHIPMENT_SHIPPED") && segmentOf(SHIPPED).destPostalContactMechId == ids.old
        otherShipment.error.includes("RECORD_UNAVAILABLE") && segmentOf(OTHER_SHIP).destPostalContactMechId == ids.old
        byOutsider.error.includes("RECORD_UNAVAILABLE") && segmentOf(SHIP).destPostalContactMechId == ids.ship
    }
})

// a new address on the side asked: the segment named and those with no address on that side; the other side unchanged
feature("a new shipment address changes only the requested side of its route segments", {
    when() {
        call("create#mantle.shipment.Shipment", {shipmentId: SIDES, shipmentTypeEnumId: "ShpTpSales", statusId: "ShipInput"})
        call("create#mantle.shipment.ShipmentRouteSegment", {
            shipmentId: SIDES,
            shipmentRouteSegmentSeqId: "01",
            originFacilityId: facility,
            destPostalContactMechId: ids.old
        })
        call("create#mantle.shipment.ShipmentRouteSegment", {
            shipmentId: SIDES,
            shipmentRouteSegmentSeqId: "02",
            originPostalContactMechId: ids.old,
            destPostalContactMechId: ids.old
        })
        const origin = address("10 Origin Lane")
        call(setShipment, {shipmentId: SIDES, shipmentRouteSegmentSeqId: "01", setOrigin: true, postalContactMechId: origin})
        const afterOrigin = segmentOf(SIDES, "01")
        const destination = address("20 Destination Lane")
        call(setShipment, {shipmentId: SIDES, shipmentRouteSegmentSeqId: "01", setDest: true, postalContactMechId: destination})
        return {origin, destination, afterOrigin, afterDestination: segmentOf(SIDES, "01"), otherSegment: segmentOf(SIDES, "02")}
    },
    then({origin, destination, afterOrigin, afterDestination, otherSegment}) {
        afterOrigin.originPostalContactMechId == origin
        afterOrigin.destPostalContactMechId == ids.old
        afterDestination.originPostalContactMechId == origin
        afterDestination.destPostalContactMechId == destination
        otherSegment.originPostalContactMechId == ids.old
        otherSegment.destPostalContactMechId == ids.old
    }
})
