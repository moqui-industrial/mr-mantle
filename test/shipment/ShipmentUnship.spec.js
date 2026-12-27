// Un-Ship (mantle.shipment.WarehouseTaskServices.unship#Shipment, Marble ERP's ShipmentDetail): a shipped shipment goes back
// to Packed and a delivered one back to Shipped, each with a reason, only for a holder of SHIPMENT_UNSHIP; a holder of
// SHIPMENT_SHIP alone is refused, another organization's shipment is not available, a packed one is not shipped, and a
// retry answers the first. The shipments are written directly at their status: the rule is the status step and its
// guards, not how the shipment got there. What the customer hears of it is here too: the store's emails, and the text of an
// organization with a sending profile for them, which waits in the delivery ledger (no text is sent).
const T = "mantle.shipment.WarehouseTaskServices."
const org = "WUS_ORG",
    other = "WUS_OTHER"
const since = "2000-01-01T00:00:00Z"
const statusOf = shipmentId =>
    ec.entity.find("mantle.shipment.Shipment").condition("shipmentId", shipmentId).disableAuthz().one().statusId

function as(username, action) {
    login(username)
    ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
function invoke(service, parameters) {
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
const unship = (username, parameters) => as(username, () => invoke(T + "unship#Shipment", parameters))
const capture = ec.factory.getTool("MailCapture")
const drain = () => assert(ec.factory.waitWorkerPoolEmpty(50), "Shipment email worker pool did not drain")
// a store order's shipment to a customer with an email, whose store sends the Shipped and Delivered emails
function emailedShipment(shipmentId, statusId) {
    const orderId = shipmentId + "_SO"
    call("create#mantle.order.OrderHeader", {
        orderId,
        statusId: "OrderApproved",
        currencyUomId: "USD",
        productStoreId: "WUS_STORE"
    })
    call("create#mantle.order.OrderPart", {
        orderId,
        orderPartSeqId: "01",
        vendorPartyId: org,
        customerPartyId: "WUS_CUST",
        statusId: "OrderApproved"
    })
    shipment(shipmentId, statusId)
    call("update#mantle.shipment.Shipment", {shipmentId, toPartyId: "WUS_CUST"})
    call("create#mantle.shipment.ShipmentItem", {shipmentId, productId: "DEMO_1_1", quantity: 1})
    call("create#mantle.shipment.ShipmentItemSource", {
        shipmentItemSourceId: shipmentId + "_SIS",
        shipmentId,
        productId: "DEMO_1_1",
        quantity: 1,
        orderId
    })
}
function storeEmails() {
    call("create#mantle.party.Party", {partyId: "WUS_CUST", partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId: "WUS_CUST", firstName: "Unship", lastName: "Customer"})
    const contactMechId = call("create#mantle.party.contact.ContactMech", {
        contactMechTypeEnumId: "CmtEmailAddress",
        infoString: "customer@unship.example"
    }).contactMechId
    call("create#mantle.party.contact.PartyContactMech", {
        partyId: "WUS_CUST",
        contactMechId,
        contactMechPurposeId: "EmailPrimary",
        fromDate: since
    })
    call("create#moqui.basic.email.EmailServer", {
        emailServerId: "WUS_SMTP",
        smtpHost: "127.0.0.1",
        smtpPort: 9,
        smtpStartTls: "N",
        smtpSsl: "N"
    })
    call("create#moqui.basic.email.EmailTemplate", {
        emailTemplateId: "WUS_SHIPMENT",
        emailServerId: "WUS_SMTP",
        fromAddress: "store@unship.example",
        subject: "WUS shipment",
        bodyScreenLocation: "component://framework/screen/ScreenRenderEmail.xml"
    })
    call("create#mantle.product.store.ProductStore", {
        productStoreId: "WUS_STORE",
        storeName: "Unship store",
        organizationPartyId: org
    })
    for (const emailTypeEnumId of ["PsetShipmentShipped", "PsetShipmentDelivered"])
        call("create#mantle.product.store.ProductStoreEmail", {
            productStoreId: "WUS_STORE",
            emailTypeEnumId,
            fromDate: 0,
            emailTemplateId: "WUS_SHIPMENT"
        })
}
// the organization's number, on a bridge at a closed loopback port, its profile for transactional texts, and the customer's mobile
// number with the consent to them
function storeTexts() {
    const phone = (partyId, contactNumber, contactMechPurposeId) => {
        const contactMechId = partyId + "_TN"
        call("create#mantle.party.contact.ContactMech", {contactMechId, contactMechTypeEnumId: "CmtTelecomNumber"})
        call("create#mantle.party.contact.TelecomNumber", {contactMechId, countryCode: "1", areaCode: "555", contactNumber})
        call("create#mantle.party.contact.PartyContactMech", {partyId, contactMechId, contactMechPurposeId, fromDate: since})
    }
    call("create#moqui.chat.ChatBridge", {
        chatBridgeId: "WUS_BRIDGE",
        typeEnumId: "CbtSms",
        adapterName: "sms",
        name: "Unship spec",
        statusId: "CbsConnected",
        configJson: JSON.stringify({apiKey: "spec-key", apiBaseUrl: "http://127.0.0.1:9", allowInternalAddresses: true})
    })
    call("create#moqui.call.PhoneNumber", {phoneNumber: "+15550008300", messagingBridgeId: "WUS_BRIDGE"})
    phone(org, "000-8300", "PhonePrimary")
    phone("WUS_CUST", "010-8301", "PhoneMobile")
    call("create#mantle.party.PartyConsent", {
        partyId: "WUS_CUST",
        contactMechId: "WUS_CUST_TN",
        purposeEnumId: "PcpSms",
        organizationPartyId: org,
        statusId: "PconGranted",
        consentDate: since,
        sourceEnumId: "PcsForm"
    })
    call("create#mantle.party.MessageSendingProfile", {
        messageSendingProfileId: "WUS_TEXTS",
        organizationPartyId: org,
        profileName: "Unship spec",
        channelEnumId: "MdcSms",
        fromPhoneNumber: "+15550008300",
        purposeEnumId: "MtpTransactional",
        fromDate: since
    })
}
const textsOf = shipmentId =>
    Array.from(
        ec.entity
            .find("mantle.party.MessageDelivery")
            .condition({recordEntityName: "mantle.shipment.Shipment", recordId: shipmentId, channelEnumId: "MdcSms"})
            .disableAuthz()
            .list()
    )
function organization(partyId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    call("create#mantle.party.Organization", {partyId, organizationName: partyId})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    call("create#mantle.facility.Facility", {
        facilityId: partyId + "_FAC",
        facilityTypeEnumId: "FcTpWarehouse",
        ownerPartyId: partyId
    })
}
function user(partyId, permissions) {
    call("create#moqui.security.UserGroup", {userGroupId: partyId + "_G"})
    for (const userPermissionId of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: partyId + "_G", userPermissionId, fromDate: since})
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId, firstName: partyId})
    call("create#moqui.security.UserAccount", {
        userId: partyId,
        username: partyId.toLowerCase(),
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    call("create#moqui.security.UserGroupMember", {userId: partyId, userGroupId: partyId + "_G", fromDate: since})
    call("create#mantle.party.PartyRelationship", {
        fromPartyId: partyId,
        toPartyId: org,
        relationshipTypeEnumId: "PrtAgent",
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
}
// a sales shipment from the owner's facility, or an incoming one (a purchase receipt) to it
function shipment(shipmentId, statusId, owner = org, shipmentTypeEnumId = "ShpTpSales") {
    const incoming = shipmentTypeEnumId === "ShpTpPurchase"
    call("create#mantle.shipment.Shipment", {
        shipmentId,
        shipmentTypeEnumId,
        statusId,
        [incoming ? "toPartyId" : "fromPartyId"]: owner
    })
    call(
        "create#mantle.shipment.ShipmentRouteSegment",
        Object.assign(
            {shipmentId, shipmentRouteSegmentSeqId: "01"},
            incoming ? {destinationFacilityId: owner + "_FAC"} : {originFacilityId: owner + "_FAC"}
        )
    )
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(org)
        organization(other)
        user("WUS_SUPERVISOR", ["SHIPMENT_UNSHIP"])
        user("WUS_SHIPPER", ["SHIPMENT_SHIP"])
        shipment("WUS_SHIPPED", "ShipShipped")
        shipment("WUS_DELIVERED", "ShipDelivered")
        shipment("WUS_PACKED", "ShipPacked")
        shipment("WUS_OTHERS", "ShipShipped", other)
        shipment("WUS_IN_SHIPPED", "ShipShipped", org, "ShpTpPurchase")
        shipment("WUS_IN_DELIVERED", "ShipDelivered", org, "ShpTpPurchase")
        shipment("WUS_IN_OTHERS", "ShipShipped", other, "ShpTpPurchase")
        // Big-Reviews1 E:C1-6: a delivered and a packed shipment of a store that sends the Shipped and Delivered emails
        capture.enable()
        storeEmails()
        storeTexts()
        emailedShipment("WUS_MAIL_DELIVERED", "ShipDelivered")
        emailedShipment("WUS_MAIL_PACKED", "ShipPacked")
        // the shipped sales shipment's invoice, which an un-ship leaves as it is
        call("create#mantle.account.invoice.Invoice", {
            invoiceId: "WUS_INV",
            invoiceTypeEnumId: "InvoiceSales",
            fromPartyId: org,
            toPartyId: other,
            statusId: "InvoiceFinalized",
            invoiceDate: ec.user.nowTimestamp
        })
        call("create#mantle.shipment.ShipmentItem", {shipmentId: "WUS_SHIPPED", productId: "DEMO_1_1", quantity: 1})
        call("create#mantle.shipment.ShipmentItemSource", {
            shipmentItemSourceId: "WUS_SIS",
            shipmentId: "WUS_SHIPPED",
            productId: "DEMO_1_1",
            quantity: 1,
            invoiceId: "WUS_INV"
        })
    },
    cleanupSpec() {
        capture.reset()
        ec.entity.find("moqui.call.PhoneNumber").condition("phoneNumber", "+15550008300").disableAuthz().deleteAll()
    }
})

feature("a holder takes a shipped shipment back to packed with a reason, its invoice untouched; it ships again", {
    when() {
        const noReason = unship("wus_supervisor", {operationKey: "wus-1", shipmentId: "WUS_SHIPPED"})
        const first = unship("wus_supervisor", {operationKey: "wus-2", shipmentId: "WUS_SHIPPED", reason: "Truck missed"})
        const again = unship("wus_supervisor", {operationKey: "wus-2", shipmentId: "WUS_SHIPPED", reason: "Truck missed"})
        const status = statusOf("WUS_SHIPPED")
        const invoice = ec.entity.find("mantle.account.invoice.Invoice").condition("invoiceId", "WUS_INV").disableAuthz().one()
        const source = ec.entity
            .find("mantle.shipment.ShipmentItemSource")
            .condition("shipmentItemSourceId", "WUS_SIS")
            .disableAuthz()
            .one()
        // shipped again by the status flow, as Mantle's ship#Shipment does
        call("update#mantle.shipment.Shipment", {shipmentId: "WUS_SHIPPED", statusId: "ShipShipped"})
        return {
            noReason,
            first,
            again,
            status,
            invoiceStatus: invoice.statusId,
            sourceInvoice: source.invoiceId,
            reshipped: statusOf("WUS_SHIPPED")
        }
    },
    then({noReason, first, again, status, invoiceStatus, sourceInvoice, reshipped}) {
        noReason.error.includes("REASON_REQUIRED")
        first.error == ""
        first.result.resultCode == "UNSHIPPED"
        first.result.reason == "Truck missed"
        again.result.alreadyApplied == true
        status == "ShipPacked"
        invoiceStatus == "InvoiceFinalized"
        sourceInvoice == "WUS_INV"
        reshipped == "ShipShipped"
    }
})

feature("an incoming shipment un-ships at its destination; its delivery, and another organization's, are refused", {
    when() {
        const shipped = unship("wus_supervisor", {operationKey: "wus-7", shipmentId: "WUS_IN_SHIPPED", reason: "Not dispatched"})
        const delivered = unship("wus_supervisor", {operationKey: "wus-8", shipmentId: "WUS_IN_DELIVERED", reason: "x"})
        const others = unship("wus_supervisor", {operationKey: "wus-9", shipmentId: "WUS_IN_OTHERS", reason: "x"})
        return {shipped, delivered, others, inStatus: statusOf("WUS_IN_SHIPPED"), deliveredStatus: statusOf("WUS_IN_DELIVERED")}
    },
    then({shipped, delivered, others, inStatus, deliveredStatus}) {
        shipped.error == ""
        inStatus == "ShipPacked"
        delivered.error.includes("DELIVERY_FINAL")
        deliveredStatus == "ShipDelivered"
        others.error.includes("RECORD_UNAVAILABLE")
    }
})

feature("a delivered shipment goes back to shipped; a packed one is not shipped", {
    when() {
        const undeliver = unship("wus_supervisor", {operationKey: "wus-3", shipmentId: "WUS_DELIVERED", reason: "Not received"})
        const packed = unship("wus_supervisor", {operationKey: "wus-4", shipmentId: "WUS_PACKED", reason: "x"})
        return {undeliver, packed, status: statusOf("WUS_DELIVERED")}
    },
    then({undeliver, packed, status}) {
        undeliver.result.resultCode == "UNDELIVERED"
        status == "ShipShipped"
        packed.error.includes("NOT_SHIPPED")
    }
})

feature("a shipper without SHIPMENT_UNSHIP is refused, and another organization's shipment is not available", {
    when() {
        const shipper = unship("wus_shipper", {operationKey: "wus-5", shipmentId: "WUS_OTHERS", reason: "x"})
        const others = unship("wus_supervisor", {operationKey: "wus-6", shipmentId: "WUS_OTHERS", reason: "x"})
        return {shipper, others, status: statusOf("WUS_OTHERS")}
    },
    then({shipper, others, status}) {
        shipper.error.includes("PERMISSION_DENIED")
        others.error.includes("RECORD_UNAVAILABLE")
        status == "ShipShipped"
    }
})

// Big-Reviews1 E:C1-6: Un-deliver takes the shipment back to shipped without the Shipped rules (the store's email, the EDI
// 856: EdiX12), and its delivery after that without the Delivered ones (the email, the review requests); the same store's
// first shipping of another shipment sends its email, so the setup does send
feature("an un-delivered shipment sends no Shipped email, nor a Delivered one when it is delivered again", {
    when() {
        capture.clear()
        const undelivered = unship("wus_supervisor", {
            operationKey: "wus-10",
            shipmentId: "WUS_MAIL_DELIVERED",
            reason: "Not received"
        })
        drain()
        const afterUndeliver = capture.count()
        call("update#mantle.shipment.Shipment", {shipmentId: "WUS_MAIL_DELIVERED", statusId: "ShipDelivered"})
        drain()
        const afterRedeliver = capture.count()
        call("update#mantle.shipment.Shipment", {shipmentId: "WUS_MAIL_PACKED", statusId: "ShipShipped"})
        drain()
        return {undelivered, afterUndeliver, afterRedeliver, firstShipped: capture.count()}
    },
    then(r) {
        r.undelivered.result.resultCode == "UNDELIVERED"
        r.afterUndeliver == 0
        r.afterRedeliver == 0
        r.firstShipped == 1
    }
})

// Big-Reviews1 D-11: beside the Shipped email, on the same rule
feature("the customer who agreed to texts gets one a shipment, not while it is back at packed, and none after an Un-deliver", {
    when() {
        const shipmentId = "WUS_MAIL_PACKED"
        const shipped = textsOf(shipmentId)
        unship("wus_supervisor", {operationKey: "wus-11", shipmentId, reason: "Truck missed"})
        const packed = statusOf(shipmentId)
        // as after quiet hours, in which the shipment was taken back
        const attempt = () => {
            invoke("mantle.party.MessageServices.attempt#Delivery", {deliveryId: shipped[0].messageDeliveryId})
            return textsOf(shipmentId)[0]
        }
        const held = attempt()
        call("update#mantle.shipment.Shipment", {shipmentId, statusId: "ShipShipped"})
        drain()
        const again = textsOf(shipmentId)
        return {shipped, packed, held, again, tried: attempt(), undelivered: textsOf("WUS_MAIL_DELIVERED")}
    },
    then({shipped, packed, held, again, tried, undelivered}) {
        shipped.length == 1
        shipped[0].toAddress == "+15550108301"
        shipped[0].messageSendingProfileId == "WUS_TEXTS"
        JSON.parse(shipped[0].parametersJson).smsText == "Unship store: your order WUS_MAIL_PACKED_SO has shipped\nReply STOP to opt out"
        packed == "ShipPacked"
        held.statusId == "MdsSuppressed" && held.lastError == "The shipment is not shipped"
        again.length == 1 && again[0].statusId == "MdsQueued"
        // handed off, to the closed port
        tried.statusId == "MdsRetry" && Number(tried.attemptCount) == 2
        undelivered.length == 0
    }
})
