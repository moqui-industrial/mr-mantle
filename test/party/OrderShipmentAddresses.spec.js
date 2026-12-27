// An order's ship-to and a shipment's addresses change through services of their own (mr-moqui plans/archive/Big-Reviews1.md 2.1,
// G:B2-5; the owner's Q6): the party's contact services (store#PartyContactInfo, create#PostalAddress,
// update#PartyPostalAddress) change no order or shipment; set#OrderPartAddress takes the order's organization, the edit
// permission of the part's direction and a part still editable; set#ShipmentAddress a shipment permission, a shipment of a
// facility of the user's organizations and one not yet shipped; each an address of the order's or shipment's parties or
// facilities. A person's other writes of the same fields (update#OrderPart, set#OrderBillingShippingInfo,
// update#ShipmentAndRouteSegment) take the same checks; a person's store#PartyContactInfo, create#PostalAddress and
// update#PartyPostalAddress take the right to change the party (PartyNotes.js requirePartyEdit); store#OrderPartAddress and
// store#ShipmentAddress check the order or shipment before they store the address for its party. Standalone: spec-local
// organizations, users and records.
const prefix = "OSADDR"
const org = prefix + "_ORG"
const otherOrg = prefix + "_ORG2"
const customer = prefix + "_CUST"
// a customer of the other organization's (owned by it), whose address is not this order's
const otherCustomer = prefix + "_OCUST"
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
const O = "mantle.order.OrderServices."
const S = "mantle.shipment.ShipmentServices."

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
    call("create#mantle.shipment.Shipment", {
        shipmentId,
        shipmentTypeEnumId: "ShpTpSales",
        statusId,
        fromPartyId: org,
        toPartyId: customer
    })
    call("create#mantle.shipment.ShipmentRouteSegment", {
        shipmentId,
        shipmentRouteSegmentSeqId: "01",
        originFacilityId,
        destPostalContactMechId: address
    })
}
const address = (address1, purpose = "PostalShippingDest", partyId = customer) =>
    call(C + "create#PostalAddress", {
        partyId,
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
const contactOf = (address1, partyId = customer) => ({
    partyId,
    postalContactMechPurposeId: "PostalShippingDest",
    address1,
    city: "Springfield",
    postalCode: "11111",
    countryGeoId: "USA"
})
const email = (partyId, emailAddress) => ({partyId, emailAddress, emailContactMechPurposeId: "EmailPrimary"})
const stored = address1 =>
    ec.entity.find("mantle.party.contact.PostalAddress").condition({address1}).useCache(false).disableAuthz().count()
const lineOf = contactMechId =>
    ec.entity.find("mantle.party.contact.PostalAddress").condition({contactMechId}).useCache(false).disableAuthz().one()?.address1
let seller, stock, outsider, setup, buyer, identity, settings, keeper, shopper, account

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        party(org, "OrgInternal")
        party(otherOrg, "OrgInternal")
        party(customer, "Customer")
        party(otherCustomer, "Customer")
        // the customer is the organization's own; a shared one (no owner) is a contact admin's to change
        call("update#mantle.party.Party", {partyId: customer, ownerPartyId: org})
        party(prefix + "_SHARED", "Customer")
        party(prefix + "_SUPP", "Supplier")
        call("update#mantle.party.Party", {partyId: otherCustomer, ownerPartyId: otherOrg})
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
        // Marble's Setup: the party permissions, no order or shipment permission
        setup = user(prefix + "_SETUP", ["CONTACT_ADMIN", "SALES_ACCOUNT_EDIT"])
        buyer = user(prefix + "_BUYER", ["PURCHASE_ORDER_EDIT"])
        // the account administrator, holding what the seller's account holds
        identity = user(prefix + "_IDENTITY", ["ADMIN_IDENTITY_MANAGE", "SALES_ORDER_EDIT"])
        settings = user(prefix + "_SETTINGS", ["ADMIN_SETTINGS_MANAGE"])
        // an ordinary user, and an administrator (the privileged ADMIN group, which a contact admin is not in)
        user(prefix + "_PLAIN", [])
        user(prefix + "_ADMIN", [])
        call("create#moqui.security.UserGroupMember", {userId: prefix + "_ADMIN", userGroupId: "ADMIN", fromDate: 0})
        // an incoming shipment from the supplier into the facility, unshipped
        call("create#mantle.shipment.Shipment", {
            shipmentId: prefix + "_IN",
            shipmentTypeEnumId: "ShpTpPurchase",
            statusId: "ShipInput",
            fromPartyId: prefix + "_SUPP",
            toPartyId: org
        })
        call("create#mantle.shipment.ShipmentRouteSegment", {
            shipmentId: prefix + "_IN",
            shipmentRouteSegmentSeqId: "01",
            destinationFacilityId: facility
        })
        party(prefix + "_SUPP2", "Supplier")
        call("create#mantle.account.method.PaymentMethod", {
            paymentMethodId: prefix + "_S2BANK",
            ownerPartyId: prefix + "_SUPP2",
            paymentMethodTypeEnumId: "PmtBankAccount",
            fromDate: 0
        })
        call("create#mantle.account.method.BankAccount", {
            paymentMethodId: prefix + "_S2BANK",
            bankName: "Spec Bank",
            routingNumber: "123456780"
        })
        // a facility editor (Marble's Stock holds FACILITY_EDIT)
        keeper = user(prefix + "_KEEPER", ["FACILITY_EDIT"])
        account = user(prefix + "_ACCOUNT", ["SALES_ACCOUNT_EDIT"])
        // a customer of the store with a cart of their own
        shopper = user(prefix + "_SHOPPER", [])
        call("create#mantle.order.OrderHeader", {
            orderId: prefix + "_CART",
            statusId: "OrderOpen",
            currencyUomId: "USD",
            entryDate: ec.user.nowTimestamp,
            orderRevision: 1
        })
        call("create#mantle.order.OrderPart", {
            orderId: prefix + "_CART",
            orderPartSeqId: "01",
            statusId: "OrderOpen",
            vendorPartyId: org,
            customerPartyId: prefix + "_SHOPPER"
        })
        // a purchase order from the supplier, its payment promised; the supplier's bank account, and one of the buyer's own
        call("create#mantle.order.OrderHeader", {
            orderId: prefix + "_PO",
            statusId: "OrderPlaced",
            currencyUomId: "USD",
            entryDate: ec.user.nowTimestamp,
            orderRevision: 1
        })
        call("create#mantle.order.OrderPart", {
            orderId: prefix + "_PO",
            orderPartSeqId: "01",
            statusId: "OrderPlaced",
            vendorPartyId: prefix + "_SUPP",
            customerPartyId: org
        })
        call("create#mantle.account.payment.Payment", {
            paymentId: prefix + "_POPAY",
            orderId: prefix + "_PO",
            orderPartSeqId: "01",
            fromPartyId: org,
            toPartyId: prefix + "_SUPP",
            amount: 10,
            amountUomId: "USD",
            paymentTypeEnumId: "PtInvoicePayment",
            paymentInstrumentEnumId: "PiAch",
            statusId: "PmntPromised"
        })
        for (const [paymentMethodId, ownerPartyId] of [
            [prefix + "_SBANK", prefix + "_SUPP"],
            [prefix + "_BBANK", prefix + "_BUYER"]
        ]) {
            call("create#mantle.account.method.PaymentMethod", {
                paymentMethodId,
                ownerPartyId,
                paymentMethodTypeEnumId: "PmtBankAccount",
                fromDate: 0
            })
            call("create#mantle.account.method.BankAccount", {paymentMethodId, bankName: "Spec Bank", routingNumber: "123456780"})
        }
        call("create#mantle.account.payment.Payment", {
            paymentId: prefix + "_POPAY2",
            orderId: prefix + "_PO",
            orderPartSeqId: "01",
            fromPartyId: org,
            toPartyId: prefix + "_SUPP",
            amount: 5,
            amountUomId: "USD",
            paymentTypeEnumId: "PtInvoicePayment",
            paymentInstrumentEnumId: "PiAch",
            statusId: "PmntDelivered"
        })
        call("create#mantle.account.method.PaymentMethod", {
            paymentMethodId: prefix + "_SCARD",
            ownerPartyId: prefix + "_SUPP",
            paymentMethodTypeEnumId: "PmtCreditCard"
        })
        ids.primary = address("24 Primary Street", "PostalPrimary")
        for (const [paymentMethodId, ownerPartyId] of [
            [prefix + "_PM", customer],
            [prefix + "_OPM", otherCustomer]
        ])
            call("create#mantle.account.method.PaymentMethod", {
                paymentMethodId,
                ownerPartyId,
                paymentMethodTypeEnumId: "PmtCreditCard"
            })
        ids.otherCustomer = address("1 Elsewhere Street", "PostalShippingDest", otherCustomer)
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
        const created = as(setup, C + "store#PartyContactInfo", {
            ...contact,
            address1: "2 Setup Street",
            orderId: SALE,
            orderPartSeqId: "01",
            shipmentId: OTHER_SHIP,
            shipmentRouteSegmentSeqId: "01",
            shipmentSetDest: true
        })
        const updated = as(setup, C + "store#PartyContactInfo", {
            ...contact,
            address1: "3 Setup Street",
            postalContactMechId: ids.old,
            orderId: SALE,
            shipmentId: OTHER_SHIP
        })
        const direct = as(setup, C + "create#PostalAddress", {
            ...contact,
            address1: "4 Setup Street",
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
        closed.error.includes("ORDER_NOT_EDITABLE") && partOf(DONE).postalContactMechId == ids.old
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
        call("create#mantle.shipment.Shipment", {
            shipmentId: SIDES,
            shipmentTypeEnumId: "ShpTpSales",
            statusId: "ShipInput",
            toPartyId: customer
        })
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

feature("a person changes a party's contact information only with the right to that party", {
    when() {
        const store = (username, parameters) => as(username, C + "store#PartyContactInfo", parameters)
        return {
            own: store(stock, email(prefix + "_STOCK", "stock.self@example.com")),
            customerByStock: store(stock, email(customer, "stock.customer@example.com")),
            postalByStock: as(stock, C + "create#PostalAddress", {
                ...contactOf("11 Stock Street"),
                contactMechPurposeId: "PostalShippingDest"
            }),
            updateByStock: as(stock, C + "update#PartyPostalAddress", {
                partyId: customer,
                contactMechId: ids.sale,
                contactMechPurposeId: "PostalShippingDest",
                address1: "12 Stock Street"
            }),
            // another user's account: only its administrator
            accountByStock: store(stock, email(prefix + "_SELLER", "stock.seller@example.com")),
            // a contact admin changes an ordinary user's (the seller's too), not an administrator's (heldBeyond)
            accountBySetup: store(setup, email(prefix + "_SELLER", "setup.seller@example.com")),
            plainBySetup: store(setup, email(prefix + "_PLAIN", "setup.plain@example.com")),
            adminBySetup: store(setup, email(prefix + "_ADMIN", "setup.admin@example.com")),
            accountByIdentity: store(identity, email(prefix + "_SELLER", "identity.seller@example.com")),
            customerBySetup: store(setup, email(customer, "setup.customer@example.com")),
            otherCustomerBySetup: store(setup, email(otherCustomer, "setup.other@example.com")),
            // an internal organization's own: its settings manager who works in it
            orgBySetup: store(setup, email(org, "setup.org@example.com")),
            orgBySettings: store(settings, email(org, "settings.org@example.com")),
            otherOrgBySettings: store(settings, email(otherOrg, "settings.other@example.com"))
        }
    },
    then(r) {
        r.own.error == ""
        r.customerByStock.error.includes("PERMISSION_DENIED")
        r.postalByStock.error.includes("PERMISSION_DENIED") && stored("11 Stock Street") == 0
        r.updateByStock.error.includes("PERMISSION_DENIED") && stored("12 Stock Street") == 0
        r.accountByStock.error.includes("PERMISSION_DENIED")
        r.accountBySetup.error == ""
        r.plainBySetup.error == ""
        r.adminBySetup.error.includes("PERMISSION_DENIED")
        r.accountByIdentity.error == ""
        r.customerBySetup.error == ""
        r.otherCustomerBySetup.error.includes("PARTY_UNAVAILABLE")
        r.orgBySetup.error.includes("PERMISSION_DENIED")
        r.orgBySettings.error == ""
        r.otherOrgBySettings.error.includes("PERMISSION_DENIED")
    }
})

feature(
    "a person's other writes of a part's ship-to take its side's edit permission, an editable part and its parties' address",
    {
        when() {
            ids.part = address("13 Part Street")
            return {
                updateByBuyer: as(buyer, O + "update#OrderPart", {
                    orderId: SALE,
                    orderPartSeqId: "01",
                    postalContactMechId: ids.part
                }),
                infoByBuyer: as(buyer, O + "set#OrderBillingShippingInfo", {
                    orderId: SALE,
                    orderPartSeqId: "01",
                    shippingPostalContactMechId: ids.part
                }),
                closedUpdate: as(seller, O + "update#OrderPart", {
                    orderId: DONE,
                    orderPartSeqId: "01",
                    postalContactMechId: ids.part
                }),
                foreignInfo: as(seller, O + "set#OrderBillingShippingInfo", {
                    orderId: SALE,
                    orderPartSeqId: "01",
                    shippingPostalContactMechId: ids.otherCustomer
                }),
                foreignSet: as(seller, setOrder, {orderId: SALE, orderPartSeqId: "01", postalContactMechId: ids.otherCustomer}),
                afterRefusals: partOf(SALE).postalContactMechId,
                otherField: as(seller, O + "update#OrderPart", {orderId: SALE, orderPartSeqId: "01", disableShippingCalc: "Y"}),
                otherFieldByBuyer: as(buyer, O + "update#OrderPart", {
                    orderId: SALE,
                    orderPartSeqId: "02",
                    disableShippingCalc: "Y"
                }),
                info: as(seller, O + "set#OrderBillingShippingInfo", {
                    orderId: SALE,
                    orderPartSeqId: "01",
                    shippingPostalContactMechId: ids.part
                })
            }
        },
        then(r) {
            r.updateByBuyer.error.includes("PERMISSION_DENIED")
            r.infoByBuyer.error.includes("PERMISSION_DENIED")
            r.closedUpdate.error.includes("ORDER_NOT_EDITABLE") && partOf(DONE).postalContactMechId == ids.old
            r.foreignInfo.error.includes("ADDRESS_UNAVAILABLE")
            r.foreignSet.error.includes("ADDRESS_UNAVAILABLE")
            r.afterRefusals == ids.sale
            r.otherField.error == "" && partOf(SALE).disableShippingCalc == "Y"
            r.otherFieldByBuyer.error.includes("PERMISSION_DENIED") && partOf(SALE, "02").disableShippingCalc != "Y"
            r.info.error == "" && partOf(SALE).postalContactMechId == ids.part
        }
    }
)

feature("a person's update#ShipmentAndRouteSegment takes the shipment's checks, an unshipped one's address and no status", {
    when() {
        const update = (username, parameters) => as(username, S + "update#ShipmentAndRouteSegment", parameters)
        ids.dest = address("14 Dest Street")
        const type = () => update(stock, {shipmentId: SHIP, shipmentTypeEnumId: "ShpTpSalesReturn"}).error
        const untouched = type()
        // a receipt on it, as it is stored
        ec.artifactExecution.disableEntityEca()
        ec.entity.makeValue("mantle.product.receipt.AssetReceipt").setAll({assetReceiptId: SHIP, shipmentId: SHIP, organizationPartyId: org}).create()
        ec.artifactExecution.enableEntityEca()
        return {
            untouched,
            type: update(stock, {shipmentId: SHIP, shipmentTypeEnumId: "ShpTpPurchase"}),
            bySeller: update(seller, {shipmentId: SHIP, destPostalContactMechId: ids.dest}),
            byOutsider: update(outsider, {shipmentId: SHIP, destPostalContactMechId: ids.dest}),
            shipped: update(stock, {shipmentId: SHIPPED, destPostalContactMechId: ids.dest}),
            status: update(stock, {shipmentId: SHIP, statusId: "ShipShipped"}),
            foreign: update(stock, {shipmentId: SHIP, destPostalContactMechId: ids.otherCustomer}),
            other: update(stock, {shipmentId: SHIP, handlingInstructions: "OSADDR fragile"}),
            set: update(stock, {shipmentId: SHIP, destPostalContactMechId: ids.dest})
        }
    },
    then(r) {
        r.bySeller.error.includes("PERMISSION_DENIED")
        r.byOutsider.error.includes("RECORD_UNAVAILABLE")
        r.shipped.error.includes("SHIPMENT_SHIPPED") && segmentOf(SHIPPED).destPostalContactMechId == ids.old
        r.status.error.includes("STATUS_FLOW")
        r.untouched == "" && r.type.error.includes("SHIPMENT_TYPE_FIXED")
        r.foreign.error.includes("ADDRESS_UNAVAILABLE")
        r.other.error == ""
        r.set.error == "" && segmentOf(SHIP).destPostalContactMechId == ids.dest
        ec.entity.find("mantle.shipment.Shipment").condition({shipmentId: SHIP}).useCache(false).disableAuthz().one().statusId ==
            "ShipPacked"
    }
})

feature("Order Detail's and Shipment Detail's address services check the order or shipment before they store the address", {
    when() {
        const storeOrder = (username, parameters) => as(username, O + "store#OrderPartAddress", parameters)
        const storeShipment = (username, parameters) => as(username, S + "store#ShipmentAddress", parameters)
        return {
            // the seller adds a ship-to of the order's customer without the right to change the customer itself
            bySeller: storeOrder(seller, {orderId: SALE, orderPartSeqId: "01", contactInfo: contactOf("15 Seller Street")}),
            byBuyer: storeOrder(buyer, {orderId: SALE, orderPartSeqId: "01", contactInfo: contactOf("16 Buyer Street")}),
            otherParty: storeOrder(seller, {
                orderId: SALE,
                orderPartSeqId: "01",
                contactInfo: contactOf("17 Other Street", otherCustomer)
            }),
            byStock: storeShipment(stock, {
                shipmentId: SHIP,
                shipmentRouteSegmentSeqId: "01",
                setDest: true,
                contactInfo: contactOf("18 Stock Street")
            }),
            shipped: storeShipment(stock, {
                shipmentId: SHIPPED,
                shipmentRouteSegmentSeqId: "01",
                setDest: true,
                contactInfo: contactOf("19 Stock Street")
            })
        }
    },
    then(r) {
        r.bySeller.error == "" && lineOf(partOf(SALE).postalContactMechId) == "15 Seller Street"
        r.byBuyer.error.includes("PERMISSION_DENIED") && stored("16 Buyer Street") == 0
        r.otherParty.error.includes("PARTY_UNAVAILABLE") && stored("17 Other Street") == 0
        r.byStock.error == "" && lineOf(segmentOf(SHIP).destPostalContactMechId) == "18 Stock Street"
        r.shipped.error.includes("SHIPMENT_SHIPPED") && stored("19 Stock Street") == 0
    }
})

// validate#PostalAddress's correction (openOnly): a closed part or a shipped shipment keeps the address it went to, and the
// call goes on; the organization and the permission are still refused
feature("a corrected address goes only to the parts and shipments that can still change", {
    when() {
        ids.corrected = address("20 Corrected Street")
        return {
            closed: as(seller, setOrder, {
                orderId: DONE,
                postalContactMechId: ids.corrected,
                replacesContactMechId: ids.old,
                openOnly: true
            }),
            shipped: as(stock, setShipment, {
                shipmentId: SHIPPED,
                postalContactMechId: ids.corrected,
                replacesContactMechId: ids.old,
                openOnly: true
            }),
            outsider: as(outsider, setOrder, {orderId: SALE, postalContactMechId: ids.corrected, openOnly: true}),
            noPermission: as(seller, setShipment, {shipmentId: SHIPPED, postalContactMechId: ids.corrected, openOnly: true})
        }
    },
    then(r) {
        r.closed.error == "" && partOf(DONE).postalContactMechId == ids.old
        r.shipped.error == "" && segmentOf(SHIPPED).destPostalContactMechId == ids.old
        r.outsider.error.includes("ORDER_UNAVAILABLE")
        r.noPermission.error.includes("PERMISSION_DENIED")
    }
})

// the rest of the party's contact services (Marble's EditParty, EditCustomer and EditSupplier reach them), a facility's
// addresses, and an order's payment method
feature("the other contact services take the right to the party or the facility, and an order the customer's payment method", {
    when() {
        const facilityAddress = facilityId => ({
            facilityId,
            contactMechPurposeId: "PostalPrimary",
            address1: "21 Dock Street",
            city: "Springfield",
            postalCode: "11111",
            countryGeoId: "USA"
        })
        return {
            // another user's email through the direct service
            emailByStock: as(stock, C + "create#EmailAddress", {
                partyId: prefix + "_SELLER",
                emailAddress: "stock.direct@example.com",
                contactMechPurposeId: "EmailPrimary"
            }),
            phoneByStock: as(stock, C + "create#TelecomNumber", {
                partyId: customer,
                contactMechPurposeId: "PhonePrimary",
                areaCode: "801",
                contactNumber: "555-0199"
            }),
            purposeByStock: as(stock, C + "store#PartyContactMech", {
                partyId: customer,
                contactMechId: ids.part,
                contactMechPurposeId: "PostalBilling"
            }),
            removeByStock: as(stock, C + "delete#PartyContactMech", {partyId: customer, contactMechId: ids.part}),
            emailBySetup: as(setup, C + "create#EmailAddress", {
                partyId: customer,
                emailAddress: "setup.direct@example.com",
                contactMechPurposeId: "EmailPrimary"
            }),
            facilityBySeller: as(seller, C + "create#PostalAddress", facilityAddress(facility)),
            facilityByKeeper: as(keeper, C + "create#PostalAddress", facilityAddress(facility)),
            otherFacilityByKeeper: as(keeper, C + "create#PostalAddress", facilityAddress(otherFacility)),
            otherPayment: as(seller, O + "set#OrderBillingShippingInfo", {
                orderId: SALE,
                orderPartSeqId: "01",
                paymentMethodId: prefix + "_OPM"
            }),
            payment: as(seller, O + "set#OrderBillingShippingInfo", {
                orderId: SALE,
                orderPartSeqId: "01",
                paymentMethodId: prefix + "_PM"
            })
        }
    },
    then(r) {
        r.emailByStock.error.includes("PERMISSION_DENIED")
        r.phoneByStock.error.includes("PERMISSION_DENIED")
        r.purposeByStock.error.includes("PERMISSION_DENIED")
        r.removeByStock.error.includes("PERMISSION_DENIED")
        r.emailBySetup.error == ""
        r.facilityBySeller.error.includes("PERMISSION_DENIED")
        r.facilityByKeeper.error == ""
        r.otherFacilityByKeeper.error.includes("FACILITY_UNAVAILABLE")
        r.otherPayment.error.includes("PAYMENT_METHOD_UNAVAILABLE")
        r.payment.error == ""
        ec.entity
            .find("mantle.account.payment.Payment")
            .condition({orderId: SALE, paymentMethodId: prefix + "_OPM"})
            .disableAuthz()
            .count() == 0
    }
})

const lineOfPrimary = () => {
    const pcm = ec.entity
        .find("mantle.party.contact.PartyContactMech")
        .condition({partyId: customer, contactMechPurposeId: "PostalPrimary"})
        .useCache(false)
        .disableAuthz()
        .list()
        .find(row => row.thruDate == null)
    return pcm ? lineOf(pcm.contactMechId) : null
}
const emailOf = (partyId, infoString) =>
    ec.entity
        .find("mantle.party.contact.PartyContactMechInfo")
        .condition({partyId, infoString})
        .useCache(false)
        .disableAuthz()
        .count()

feature("the ship-to services store only a shipping address and phone of the order's or shipment's party", {
    when() {
        const storeOrder = (username, parameters) => as(username, O + "store#OrderPartAddress", parameters)
        const storeShipment = (username, parameters) => as(username, S + "store#ShipmentAddress", parameters)
        const email = {emailAddress: "stock.org@example.com", emailContactMechPurposeId: "EmailPrimary"}
        return {
            // our organization, the shipment's from party: its email is not the warehouse's
            orgEmail: storeShipment(stock, {
                shipmentId: SHIP,
                shipmentRouteSegmentSeqId: "01",
                setOrigin: true,
                contactInfo: {...contactOf("25 Origin Street", org), ...email}
            }),
            customerPhone: storeOrder(seller, {
                orderId: SALE,
                orderPartSeqId: "01",
                contactInfo: {...contactOf("26 Seller Street"), areaCode: "801", contactNumber: "555-0177", countryCode: "1"}
            }),
            customerEmail: storeOrder(seller, {
                orderId: SALE,
                orderPartSeqId: "01",
                contactInfo: {
                    ...contactOf("27 Seller Street"),
                    emailAddress: "seller.cust@example.com",
                    emailContactMechPurposeId: "EmailPrimary"
                }
            }),
            // the customer's primary address, not the part's: a new shipping address, the primary one kept
            primary: storeOrder(seller, {
                orderId: SALE,
                orderPartSeqId: "01",
                contactInfo: {
                    ...contactOf("28 Seller Street"),
                    postalContactMechId: ids.primary,
                    postalContactMechPurposeId: "PostalPrimary"
                }
            })
        }
    },
    then(r) {
        r.orgEmail.error.includes("PERMISSION_DENIED") && emailOf(org, "stock.org@example.com") == 0
        r.customerPhone.error == ""
        r.customerEmail.error.includes("PERMISSION_DENIED") && emailOf(customer, "seller.cust@example.com") == 0
        r.primary.error == "" &&
            lineOf(partOf(SALE).postalContactMechId) == "28 Seller Street" &&
            lineOfPrimary() == "24 Primary Street"
    }
})

feature("a customer sets only the shipping of their own cart, and nobody a part's status by update", {
    when() {
        const update = (username, parameters) =>
            as(username, O + "update#OrderPart", {orderId: prefix + "_CART", orderPartSeqId: "01", ...parameters})
        return {
            flag: update(shopper, {disableTaxCalc: "Y"}),
            facility: update(shopper, {facilityId: facility}),
            status: update(shopper, {statusId: "OrderPlaced"}),
            blank: update(shopper, {disablePromotions: ""}),
            shipping: update(shopper, {shippingInstructions: "OSADDR leave at the door"}),
            staffStatus: as(seller, O + "update#OrderPart", {orderId: SALE, orderPartSeqId: "01", statusId: "OrderCompleted"}),
            // a blank given clears the field (the update writes it as null): a closed part's ship-to stays
            clearClosed: as(seller, O + "update#OrderPart", {orderId: DONE, orderPartSeqId: "01", postalContactMechId: ""})
        }
    },
    then(r) {
        r.flag.error.includes("PERMISSION_DENIED")
        r.facility.error.includes("PERMISSION_DENIED")
        r.status.error.includes("PERMISSION_DENIED")
        r.blank.error.includes("PERMISSION_DENIED")
        r.shipping.error == "" && partOf(prefix + "_CART").shippingInstructions == "OSADDR leave at the door"
        r.staffStatus.error.includes("STATUS_FLOW") && partOf(SALE).statusId == "OrderPlaced"
        r.clearClosed.error.includes("ORDER_NOT_EDITABLE") && partOf(DONE).postalContactMechId == ids.old
    }
})

feature("a purchase order's payment goes only to the supplier's bank account, while it is promised", {
    when() {
        const info = (username, toPaymentMethodId) =>
            as(username, O + "set#OrderBillingShippingInfo", {orderId: prefix + "_PO", orderPartSeqId: "01", toPaymentMethodId})
        const result = {
            own: info(buyer, prefix + "_BBANK"),
            card: info(buyer, prefix + "_SCARD"),
            bank: info(buyer, prefix + "_SBANK")
        }
        // a delivered payment of the order: its methods stay
        result.delivered = as(buyer, O + "set#OrderBillingShippingInfo", {
            orderId: prefix + "_PO",
            orderPartSeqId: "01",
            paymentId: prefix + "_POPAY2",
            toPaymentMethodId: prefix + "_SBANK"
        })
        result.method = ec.entity
            .find("mantle.account.payment.Payment")
            .condition({paymentId: prefix + "_POPAY"})
            .useCache(false)
            .disableAuthz()
            .one().toPaymentMethodId
        return result
    },
    then(r) {
        r.own.error.includes("PAYMENT_METHOD_UNAVAILABLE")
        r.card.error.includes("PAYMENT_METHOD_UNAVAILABLE")
        r.bank.error == ""
        r.method == prefix + "_SBANK"
        r.delivered.error.includes("PAYMENT_NOT_EDITABLE")
    }
})

feature(
    "a person's shipment update changes its parties only unshipped, a blank address counts as a change, a shared customer's contact information is also its account editor's",
    {
        when() {
            const update = (username, parameters) => as(username, S + "update#ShipmentAndRouteSegment", parameters)
            return {
                // an unshipped incoming shipment's supplier changes; another internal organization, or a shipped one's party, not
                supplier: update(stock, {shipmentId: prefix + "_IN", fromPartyId: prefix + "_SUPP2"}),
                otherOrgParty: update(stock, {shipmentId: prefix + "_IN", fromPartyId: otherOrg}),
                toParty: update(stock, {shipmentId: SHIPPED, toPartyId: otherCustomer}),
                clearShipped: update(stock, {shipmentId: SHIPPED, destPostalContactMechId: ""}),
                shared: as(account, C + "store#PartyContactInfo", email(prefix + "_SHARED", "account.shared@example.com")),
                owned: as(account, C + "store#PartyContactInfo", email(customer, "account.owned@example.com")),
                // a person's validation writes the party's address: the right to the party, or the shipment's for its party
                validateOther: as(stock, "mantle.shipment.CarrierServices.validate#PostalAddress", {
                    contactMechId: ids.old,
                    partyId: prefix + "_SELLER"
                }),
                validateShipment: as(stock, "mantle.shipment.CarrierServices.validate#PostalAddress", {
                    contactMechId: ids.old,
                    partyId: customer,
                    shipmentId: SHIP
                })
            }
        },
        then(r) {
            r.supplier.error == "" &&
                ec.entity
                    .find("mantle.shipment.Shipment")
                    .condition({shipmentId: prefix + "_IN"})
                    .useCache(false)
                    .disableAuthz()
                    .one().fromPartyId ==
                    prefix + "_SUPP2"
            r.otherOrgParty.error.includes("PARTY_UNAVAILABLE")
            r.toParty.error.includes("SHIPMENT_PARTY_FIXED")
            r.clearShipped.error.includes("SHIPMENT_SHIPPED") && segmentOf(SHIPPED).destPostalContactMechId == ids.old
            r.shared.error == ""
            r.owned.error == ""
            r.validateOther.error.includes("PERMISSION_DENIED")
            r.validateShipment.error == ""
        }
    }
)

const paymentOf = paymentId =>
    ec.entity.find("mantle.account.payment.Payment").condition({paymentId}).useCache(false).disableAuthz().one()
feature("a person's payment update keeps its parties and status, its amount while promised; a new party is one they read", {
    when() {
        const pay = parameters => as(buyer, "mantle.account.PaymentServices.update#Payment", parameters)
        return {
            // another payee with its own bank account in the same call
            payee: pay({paymentId: prefix + "_POPAY", toPartyId: prefix + "_SUPP2", toPaymentMethodId: prefix + "_S2BANK"}),
            status: pay({paymentId: prefix + "_POPAY", statusId: "PmntDelivered"}),
            deliveredAmount: pay({paymentId: prefix + "_POPAY2", amount: 50}),
            // emptying one is a change of it
            emptied: ["amount", "toPartyId", "statusId"].map(name => pay({paymentId: prefix + "_POPAY2", [name]: ""}).error),
            emptyAsStored: pay({paymentId: prefix + "_POPAY", paymentAuthCode: "", settlementDate: "", comments: ""}),
            promisedAmount: pay({paymentId: prefix + "_POPAY", amount: 12}),
            // a new party of a shipment, an order part or a part's role is one the user reads
            shipmentParty: as(stock, S + "update#ShipmentAndRouteSegment", {
                shipmentId: prefix + "_IN",
                fromPartyId: otherCustomer
            }),
            partCustomer: as(seller, O + "update#OrderPart", {
                orderId: SALE,
                orderPartSeqId: "02",
                customerPartyId: otherCustomer
            }),
            shipTo: as(seller, O + "add#OrderPartParty", {
                orderId: SALE,
                orderPartSeqId: "01",
                partyId: otherCustomer,
                roleTypeId: "CustomerShipTo"
            }),
            // a part's facility is one of the user's organizations'
            facility: as(seller, O + "update#OrderPart", {orderId: SALE, orderPartSeqId: "01", facilityId: otherFacility}),
            // an empty email purpose is not an email: the seller stores the ship-to
            purposeOnly: as(seller, O + "store#OrderPartAddress", {
                orderId: SALE,
                orderPartSeqId: "01",
                contactInfo: {...contactOf("29 Seller Street"), emailContactMechPurposeId: "EmailPrimary", emailAddress: ""}
            })
        }
    },
    then(r) {
        r.payee.error.includes("PAYMENT_PARTY_FIXED") && paymentOf(prefix + "_POPAY").toPartyId == prefix + "_SUPP"
        r.status.error.includes("STATUS_FLOW") && paymentOf(prefix + "_POPAY").statusId == "PmntPromised"
        r.deliveredAmount.error.includes("PAYMENT_NOT_EDITABLE")
        r.emptied.map(error => /[A-Z]+_[A-Z_]+/.exec(error)?.[0]) ==
            ["PAYMENT_NOT_EDITABLE", "PAYMENT_PARTY_FIXED", "STATUS_FLOW"]
        r.emptyAsStored.error == ""
        r.promisedAmount.error == ""
        r.shipmentParty.error.includes("PARTY_UNAVAILABLE")
        r.partCustomer.error.includes("PARTY_UNAVAILABLE") && partOf(SALE, "02").customerPartyId == customer
        r.shipTo.error.includes("PARTY_UNAVAILABLE")
        r.facility.error.includes("FACILITY_UNAVAILABLE")
        r.purposeOnly.error == "" && lineOf(partOf(SALE).postalContactMechId) == "29 Seller Street"
    }
})

feature("an order's editor corrects the due date, type and amount of its promised payment", {
    when() {
        const result = as(buyer, "mantle.account.PaymentServices.update#Payment", {
            paymentId: prefix + "_POPAY",
            orderId: prefix + "_PO",
            dueDate: "2031-03-15",
            paymentTypeEnumId: "PtPrePayment",
            amount: "14.00"
        })
        const payment = paymentOf(prefix + "_POPAY").getMap()
        const policy = ec.resource.script("component://mr-mantle/service/mantle/ledger/AccountingPolicy.js")
        return {result, payment, dueDate: policy.calendarDateText(payment.dueDate)}
    },
    then({result, payment, dueDate}) {
        result.error == ""
        dueDate == "2031-03-15" && payment.paymentTypeEnumId == "PtPrePayment"
        toDecimal(payment.amount).toNumber() == 14
    }
})

// Big-Reviews1 E:C1-9, the rest of NEW-1: a person's validate#PostalAddress naming neither a party nor a facility takes the
// right to an owner of the address, and a gateway named is one their organizations use; refused, the gateway is not asked
// and the address's trust is as it was
feature("a person's address check needs the right to an owner of the address, and a gateway of their organizations", {
    when() {
        const V = "mantle.shipment.CarrierServices.validate#PostalAddress"
        const trust = () =>
            ec.entity
                .find("mantle.party.contact.ContactMech")
                .condition({contactMechId: ids.old})
                .useCache(false)
                .disableAuthz()
                .one().trustLevelEnumId
        const before = trust()
        const unnamed = as(stock, V, {contactMechId: ids.old, shippingGatewayConfigId: "TEST_SHIPPING"})
        const otherGateway = as(account, V, {contactMechId: ids.old, partyId: customer, shippingGatewayConfigId: "TEST_SHIPPING"})
        // a party the contact admin may change, whose address it is not
        const notItsParty = as(setup, V, {contactMechId: ids.old, partyId: prefix + "_SUPP2"})
        const afterRefusals = trust()
        const owner = as(account, V, {contactMechId: ids.old})
        // Warehouse's Ship: the shipment's own destination, for one who works the shipment, with no party named
        const destination = segmentOf(SHIP).destPostalContactMechId
        const shipmentOwn = as(stock, V, {contactMechId: destination, shipmentId: SHIP})
        const otherShipment = as(stock, V, {contactMechId: destination, shipmentId: OTHER_SHIP})
        return {before, unnamed, otherGateway, notItsParty, afterRefusals, owner, shipmentOwn, otherShipment}
    },
    then(r) {
        r.unnamed.error.includes("PERMISSION_DENIED")
        r.otherGateway.error.includes("GATEWAY_INVALID")
        r.notItsParty.error.includes("ADDRESS_UNAVAILABLE")
        r.afterRefusals == r.before
        r.owner.error == ""
        r.shipmentOwn.error == ""
        r.otherShipment.error.includes("RECORD_UNAVAILABLE")
    }
})
