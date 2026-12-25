// Shipping, labels and printers (impl-warehouse P13, design-warehouse §10 Ship and PackageTracking, §12 Carriers and
// Printers, §19 label timeout and retry): a two-package shipment is rated by the local rules and by the Mantle test carrier;
// its labels are bought once each, a retry answers the first; a label timeout asks the carrier before retrying and buys no
// second label; a refused label and an invalid address fail without shipping; a method with no gateway ships with a manual
// tracking code and cost, and its packages' deliveries are recorded by hand; a label refund reverses no shipment; dispatch
// waits for tracking and an open inspection; a print failure leaves the posted result and offers a reprint; a return label
// goes through the same recorded gateway path. The organization, stock, addresses and users (in spec-local groups) are the
// spec's own; the test carrier (TEST_SHIPPING, TEST_CARRIER) is Mantle's seed.
const T = "mantle.shipment.WarehouseTaskServices.",
    P = "mantle.facility.PrintServices.",
    R = "mantle.order.ReturnServices."
const org = "WSH_ORG",
    facility = "WSH_FAC",
    customer = "WSH_CUST",
    gateway = "TEST_SHIPPING",
    carrier = "TEST_CARRIER"
const find = (entity, conditions = {}) => ec.entity.find(entity).condition(conditions).disableAuthz()
const one = (entity, conditions) => find(entity, conditions).one()
const rows = (entity, conditions) => Array.from(find(entity, conditions).list())
const n = value => (value == null ? 0 : Number(String(value)))
const since = "2000-01-01T00:00:00Z"
const state = {}
let keySeq = 0
const key = () => "wsh-op-" + ++keySeq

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
// a call's result with its error text ("" when it succeeds), in its own transaction so a refusal rolls back only itself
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
const run = (username, service, parameters) => as(username, () => invoke(service, parameters))
function user(partyId, permissions, organizationPartyId = org) {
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
        toPartyId: organizationPartyId,
        relationshipTypeEnumId: "PrtAgent",
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
}
function organization(partyId, roleTypeId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    call("create#mantle.party.Organization", {partyId, organizationName: partyId})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
// a postal address of the party (or the facility's shipping origin)
function address(contactMechId, postalCode, owner) {
    call("create#mantle.party.contact.ContactMech", {contactMechId, contactMechTypeEnumId: "CmtPostalAddress"})
    call("create#mantle.party.contact.PostalAddress", {
        contactMechId,
        toName: "WSH " + postalCode,
        address1: "1 Test Way",
        city: "Testville",
        postalCode,
        countryGeoId: "USA"
    })
    if (owner.facilityId)
        call("create#mantle.facility.FacilityContactMech", {
            facilityId: owner.facilityId,
            contactMechId,
            contactMechPurposeId: "PostalShippingOrigin",
            fromDate: since
        })
    else
        call("create#mantle.party.contact.PartyContactMech", {
            partyId: owner.partyId,
            contactMechId,
            contactMechPurposeId: "PostalShippingDest",
            fromDate: since
        })
}
// a packed sales shipment of WSH_A to the address, in packages of the weights given (pounds), its route segment on the
// carrier and method (and gateway) given
function packedShipment(postalContactMechId, weights, route = {}) {
    const created = call("mantle.order.OrderServices.create#Order", {
        vendorPartyId: org,
        customerPartyId: customer,
        currencyUomId: "USD",
        facilityId: facility
    })
    call("mantle.order.OrderServices.add#OrderProductQuantity", {
        orderId: created.orderId,
        orderPartSeqId: created.orderPartSeqId,
        productId: "WSH_A",
        quantity: weights.length,
        unitAmount: 10
    })
    call("mantle.order.OrderServices.set#OrderBillingShippingInfo", {
        orderId: created.orderId,
        orderPartSeqId: created.orderPartSeqId,
        shippingPostalContactMechId: postalContactMechId,
        carrierPartyId: route.carrierPartyId || "_NA_",
        shipmentMethodEnumId: route.shipmentMethodEnumId || "ShMthGround"
    })
    call("mantle.order.OrderServices.place#Order", {orderId: created.orderId})
    call("mantle.order.OrderServices.approve#Order", {orderId: created.orderId})
    const shipmentId = call("mantle.shipment.ShipmentServices.create#OrderPartShipment", {
        orderId: created.orderId,
        orderPartSeqId: created.orderPartSeqId
    }).shipmentId
    for (const weight of weights) {
        const packageSeqId = call("mantle.shipment.ShipmentServices.create#ShipmentPackage", {
            shipmentId,
            weight,
            weightUomId: "WT_lb"
        }).shipmentPackageSeqId
        call("mantle.shipment.ShipmentServices.pack#ShipmentProduct", {
            productId: "WSH_A",
            quantity: 1,
            shipmentId,
            shipmentPackageSeqId: packageSeqId
        })
        call("update#mantle.shipment.ShipmentPackage", {shipmentId, shipmentPackageSeqId: packageSeqId, weight})
    }
    call("mantle.shipment.ShipmentServices.complete#ShipmentPack", {shipmentId, getLabels: false})
    const segment = rows("mantle.shipment.ShipmentRouteSegment", {shipmentId})[0]
    call("update#mantle.shipment.ShipmentRouteSegment", {
        shipmentId,
        shipmentRouteSegmentSeqId: segment.shipmentRouteSegmentSeqId,
        shippingGatewayConfigId: route.shippingGatewayConfigId || null,
        originFacilityId: facility,
        destPostalContactMechId: postalContactMechId
    })
    return {orderId: created.orderId, shipmentId, segmentSeqId: segment.shipmentRouteSegmentSeqId}
}
const shipmentOf = shipmentId => one("mantle.shipment.Shipment", {shipmentId})
const routeSegs = shipmentId =>
    rows("mantle.shipment.ShipmentPackageRouteSeg", {shipmentId}).sort((a, b) =>
        a.shipmentPackageSeqId.localeCompare(b.shipmentPackageSeqId)
    )
const carrierLabels = shipmentId => rows("mantle.shipment.carrier.TestCarrierLabel", {shipmentId})
// Every label issued for a package, by direction, the first issued first
const issuedLabels = (shipmentId, shipmentPackageSeqId, isReturnLabel = "N") =>
    rows("mantle.shipment.ShipmentPackageLabel", {shipmentId, shipmentPackageSeqId, isReturnLabel}).sort((a, b) =>
        a.shipmentPackageLabelId.localeCompare(b.shipmentPackageLabelId)
    )
const shipmentFiles = () => ec.resource.script("component://mr-mantle/service/mantle/shipment/ShipmentLabels.js")
const labelBytes = row =>
    ec.resource.script("component://mr-mantle/service/mantle/shipment/ShipmentLabels.js").bytes(row.shipmentId, row.shipmentPackageLabelId)
const gatewayRequests = shipmentId => rows("mantle.shipment.carrier.ShippingGatewayRequest", {shipmentId})
const issuedTotal = shipmentId =>
    rows("mantle.product.issuance.AssetIssuance", {shipmentId}).reduce((sum, row) => sum + n(row.quantity), 0)
const pdfText = bytes => {
    let text = ""
    for (let index = 0; index < Math.min(bytes?.length || 0, 8); index++) text += String.fromCharCode(bytes[index])
    return text
}
const labelRequest = (shipmentId, extra = {}) =>
    Object.assign({operationKey: key(), shipmentId, carrierPartyId: carrier, shipmentMethodEnumId: "ShMthGround"}, extra)

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(org, "OrgInternal")
        organization("WSH_OTHER", "OrgInternal")
        organization(customer, "Customer")
        call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
            organizationPartyId: org,
            sourcePartyId: "DefaultSettings",
            baseCurrencyUomId: "USD"
        })
        call("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {
            organizationPartyId: org,
            filterDate: ec.user.nowTimestamp
        })
        call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: org, settings: {returnSettlementRequired: "Y"}, changeReason: "Spec switch"})
        user("WSH_SHIPPER", ["SHIPMENT_SHIP"])
        user("WSH_PACKER", ["SHIPMENT_PACK"])
        user("WSH_READER", [])
        user("WSH_ADMIN", ["FACILITY_EDIT"])
        user("WSH_OUTSIDER", ["SHIPMENT_SHIP", "FACILITY_EDIT"], "WSH_OTHER")
        call("create#mantle.facility.Facility", {facilityId: facility, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: org})
        call("create#mantle.facility.FacilityLocation", {
            facilityId: facility,
            locationSeqId: "PICK1",
            locationTypeEnumId: "FltPick"
        })
        address("WSH_ORIGIN", "84101", {facilityId: facility})
        address("WSH_DEST", "89119", {partyId: customer})
        address("WSH_TIMEOUT", "99901", {partyId: customer})
        address("WSH_REFUSED", "99902", {partyId: customer})
        address("WSH_INVALID", "99903", {partyId: customer})
        address("WSH_QUEUED", "99904", {partyId: customer})
        address("WSH_STUCK", "99905", {partyId: customer})
        call("create#mantle.product.Product", {
            productId: "WSH_A",
            productName: "WSH_A",
            productTypeEnumId: "PtAsset",
            assetTypeEnumId: "AstTpInventory",
            amountUomId: "OTH_ea",
            ownerPartyId: org
        })
        call("create#mantle.product.ProductUomDimension", {
            productUomDimensionId: "WSH_A_WT",
            productId: "WSH_A",
            uomDimensionTypeId: "ShippingWeight",
            value: 2,
            uomId: "WT_lb"
        })
        call("mantle.product.AssetServices.receive#Asset", {
            productId: "WSH_A",
            quantity: 60,
            facilityId: facility,
            locationSeqId: "PICK1",
            ownerPartyId: org,
            assetTypeEnumId: "AstTpInventory",
            acquireCost: 4,
            acquireCostUomId: "USD"
        })
        // this organization lets the test carrier buy its labels (off by default, P13 review A2)
        call("create#mantle.party.PartySetting", {
            partyId: org,
            partySettingTypeId: "ShippingTestGatewayAllowed",
            settingValue: "Y"
        })
        // a gateway that cannot be asked what it did after a timeout (no find#ShippingLabels), serving the test carrier
        call("create#mantle.shipment.carrier.ShippingGatewayConfig", {
            shippingGatewayConfigId: "WSH_NOFIND",
            description: "No lookup gateway",
            requestLabelsServiceName: "mantle.shipment.carrier.TestGatewayServices.request#ShippingLabels",
            refundLabelsServiceName: "mantle.shipment.carrier.TestGatewayServices.refund#ShippingLabels"
        })
        call("create#mantle.shipment.carrier.ShippingGatewayCarrier", {
            shippingGatewayConfigId: "WSH_NOFIND",
            carrierPartyId: carrier
        })
        call("create#moqui.basic.print.NetworkPrinter", {
            networkPrinterId: "WSH_PRINTER",
            serverHost: "127.0.0.1",
            serverPort: 9,
            description: "WSH label printer"
        })
        ec.artifactExecution.enableAuthz()
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    },
    cleanupSpec() {
        // the timeout feature's store binds the shared test gateway: left behind, WSH_ORG would be one more organization
        // using TEST_SHIPPING, and a later spec's demo organization would no longer manage it (SEC-BAP-101 gatewayManaged)
        find("mantle.product.store.ProductStoreShippingGateway", {productStoreId: "WSH_STORE"}).deleteAll()
    }
})

feature("a two-package shipment is rated by the local rules and by the test carrier's weight and zone table", {
    when() {
        const sh = packedShipment("WSH_DEST", [2, 3.5], {shippingGatewayConfigId: gateway})
        state.two = sh
        return {
            rates: run("wsh_shipper", T + "get#ShipmentRates", {shipmentId: sh.shipmentId}),
            reader: run("wsh_reader", T + "get#ShipmentRates", {shipmentId: sh.shipmentId}),
            outsider: run("wsh_outsider", T + "get#ShipmentRates", {shipmentId: sh.shipmentId})
        }
    },
    then({rates, reader, outsider}) {
        rates.error == ""
        rates.packageCount == 2
        rates.totalWeight == "5.5"
        // the test carrier: zone 1 (84101 to 89119); ground 6 + 0.50 a pound, rounded up: 7 + 8
        rates.rateRows.filter(row => row.rateSource == "gateway" && row.carrierPartyId == "TEST_CARRIER").length == 3
        rates.rateRows.find(row => row.rateSource == "gateway" && row.shipmentMethodEnumId == "ShMthGround").shippingTotal == "15"
        // next day: 22 + 2 a pound: 26 + 30
        rates.rateRows.find(row => row.rateSource == "gateway" && row.shipmentMethodEnumId == "ShMthNextDay").shippingTotal ==
            "56"
        rates.rateRows.find(row => row.rateSource == "gateway").canLabel == true
        // the local rules over get#OrderShippingRateLocal, for the methods with no gateway
        rates.rateRows.some(row => row.rateSource == "local" && row.carrierPartyId == "_NA_" && row.shippingTotal != null)
        rates.providerErrors.length == 0
        reader.error.includes("PERMISSION_DENIED")
        outsider.error.includes("RECORD_UNAVAILABLE")
    }
})

feature("a gateway the shipment's lookup does not offer rates and buys nothing for it, though it serves the carrier (SEC-BAP-101)", {
    when() {
        const sh = packedShipment("WSH_DEST", [1], {shippingGatewayConfigId: gateway})
        // the shipper's own preference names the gateway: no user's preference offers one (SEC-BAP-101 review)
        call("store#moqui.security.UserPreference", {userId: "WSH_SHIPPER", preferenceKey: "DefaultShipmentGatewayConfigId",
            preferenceValue: "WSH_NOFIND"})
        return {
            rates: run("wsh_shipper", T + "get#ShipmentRates", {shipmentId: sh.shipmentId, shippingGatewayConfigId: "WSH_NOFIND"}),
            label: run("wsh_shipper", T + "request#PackageLabels", labelRequest(sh.shipmentId, {shippingGatewayConfigId: "WSH_NOFIND"})),
            labels: carrierLabels(sh.shipmentId).length,
            segment: rows("mantle.shipment.ShipmentRouteSegment", {shipmentId: sh.shipmentId})[0].shippingGatewayConfigId,
            ...(() => {
                // WSH_NOFIND is used by no organization: the system administrator's; a gateway the organization alone uses is its own
                call("create#mantle.product.store.ProductStore", {productStoreId: "WSH_BIND_STORE", storeName: "WSH binding store", organizationPartyId: org})
                call("create#mantle.shipment.carrier.ShippingGatewayConfig", {shippingGatewayConfigId: "WSH_OWN_GW", description: "WSH own"})
                call("mantle.party.PartyServices.store#PartySetting", {partyId: org, partySettingTypeId: "DefaultShipmentGatewayConfigId",
                    settingValue: "WSH_OWN_GW"})
                const result = {
                    otherDefault: run("wsh_admin", "mantle.party.PartyServices.store#PartySetting", {partyId: org,
                        partySettingTypeId: "DefaultShipmentGatewayConfigId", settingValue: "WSH_NOFIND"}),
                    otherBinding: run("wsh_admin", "mantle.shipment.carrier.CarrierSetupServices.store#StoreShippingGateway",
                        {productStoreId: "WSH_BIND_STORE", carrierPartyId: carrier, shippingGatewayConfigId: "WSH_NOFIND"}),
                    ownBinding: run("wsh_admin", "mantle.shipment.carrier.CarrierSetupServices.store#StoreShippingGateway",
                        {productStoreId: "WSH_BIND_STORE", carrierPartyId: carrier, shippingGatewayConfigId: "WSH_OWN_GW"})
                }
                call("delete#mantle.party.PartySetting", {partyId: org, partySettingTypeId: "DefaultShipmentGatewayConfigId"})
                return result
            })()
        }
    },
    then({rates, label, labels, segment, otherDefault, otherBinding, ownBinding}) {
        // a default gateway or a store binding only of a gateway the user's organizations configure (review)
        otherDefault.error.includes("GATEWAY_INVALID")
        otherBinding.error.includes("GATEWAY_INVALID")
        ownBinding.error == ""
        rates.error.includes("GATEWAY_INVALID")
        label.error.includes("GATEWAY_INVALID")
        labels == 0
        segment == gateway
    }
})

feature("both packages' labels are bought once through the test carrier; a retry answers the first", {
    when() {
        const shipmentId = state.two.shipmentId
        const request = labelRequest(shipmentId)
        const packer = run("wsh_packer", T + "request#PackageLabels", labelRequest(shipmentId))
        // a gateway that does not serve the carrier, and the test gateway for an organization that does not allow it (A2)
        const unbound = run("wsh_shipper", T + "request#PackageLabels", labelRequest(shipmentId, {carrierPartyId: "UPS"}))
        call("update#mantle.party.PartySetting", {
            partyId: org,
            partySettingTypeId: "ShippingTestGatewayAllowed",
            settingValue: "N"
        })
        const notAllowed = run("wsh_shipper", T + "request#PackageLabels", labelRequest(shipmentId))
        call("update#mantle.party.PartySetting", {
            partyId: org,
            partySettingTypeId: "ShippingTestGatewayAllowed",
            settingValue: "Y"
        })
        const first = run("wsh_shipper", T + "request#PackageLabels", request)
        const retry = run("wsh_shipper", T + "request#PackageLabels", request)
        const again = run("wsh_shipper", T + "request#PackageLabels", labelRequest(shipmentId))
        const files = shipmentFiles()
        const items = files.printItems(shipmentId, [first.result])
        const missing = files.printItems(shipmentId, [{shipmentId, packages: [{state: "done", shipmentPackageLabelId: "missing"}]}])
        const repeats = files.printItems(shipmentId, [retry.result, again.result])
        const printable = files.printFile(shipmentId, items[0].shipmentPackageLabelId)
        return {
            items, missing, repeats, printable,
            packer,
            unbound,
            notAllowed,
            first,
            retry,
            again,
            labels: carrierLabels(shipmentId),
            segs: routeSegs(shipmentId),
            requests: gatewayRequests(shipmentId)
        }
    },
    then({items, missing, repeats, printable, packer, unbound, notAllowed, first, retry, again, labels, segs, requests}) {
        items.length == 2
        items.every((item, i) => item.shipmentPackageSeqId == segs[i].shipmentPackageSeqId && item.direction == "outgoing" &&
            item.shipmentPackageLabelId == first.result.packages[i].shipmentPackageLabelId && item.role == "label" && item.copies == 1)
        !repeats.length && !missing.length
        pdfText(printable).startsWith("%PDF-1.")
        packer.error.includes("PERMISSION_DENIED")
        unbound.error.includes("GATEWAY_NOT_FOR_CARRIER")
        notAllowed.error.includes("TEST_GATEWAY")
        first.error == ""
        first.result.resultCode == "LABELED"
        first.result.doneCount == 2
        first.result.packages.every(row => row.state == "done" && row.trackingCode.startsWith("1ZTEST"))
        retry.result.alreadyApplied == true
        again.result.resultCode == "LABELED"
        again.result.packages.every(row => row.state == "skipped" && row.reasonCode == "LABEL_EXISTS")
        // the carrier issued two labels, one a package
        labels.length == 2
        segs.every(row => row.organizationPartyId == org)
        requests.every(row => row.organizationPartyId == org)
        segs.every(row => row.trackingCode && pdfText(row.labelImage).startsWith("%PDF-1."))
        n(segs[0].actualAmount) + n(segs[1].actualAmount) == 15
        requests.length == 2
        requests.every(row => row.statusId == "SgrqSucceeded" && row.requestTypeEnumId == "SgrLabel")
    }
})

feature("a label timeout asks the carrier before retrying and buys no second label", {
    when() {
        // the segment's committed carrier is _NA_ with no gateway; the request chooses the test carrier and the gateway its
        // store binds to it (the only kind of gateway a request names, SEC-BAP-101), which is the gateway recorded, called and
        // asked after the timeout (P13 review A1)
        call("create#mantle.product.store.ProductStore", {productStoreId: "WSH_STORE", storeName: "WSH store", organizationPartyId: org})
        call("create#mantle.product.store.ProductStoreShippingGateway", {productStoreId: "WSH_STORE", carrierPartyId: carrier,
            shippingGatewayConfigId: gateway})
        const sh = packedShipment("WSH_TIMEOUT", [1, 1])
        call("update#mantle.shipment.Shipment", {shipmentId: sh.shipmentId, productStoreId: "WSH_STORE"})
        state.timeout = sh
        const request = labelRequest(sh.shipmentId, {shippingGatewayConfigId: gateway})
        const first = run("wsh_shipper", T + "request#PackageLabels", request)
        const afterFirst = {
            labels: carrierLabels(sh.shipmentId).length,
            requests: gatewayRequests(sh.shipmentId).map(row => row.statusId)
        }
        const tracked = routeSegs(sh.shipmentId).filter(row => row.trackingCode).length
        // the same request again: not stored, so it runs and asks the carrier first (the in-flight window is over, the
        // requests are Unknown)
        const retry = run("wsh_shipper", T + "request#PackageLabels", request)
        return {first, afterFirst, tracked, retry, labels: carrierLabels(sh.shipmentId), requests: gatewayRequests(sh.shipmentId)}
    },
    then({first, afterFirst, tracked, retry, labels, requests}) {
        first.error == ""
        first.result.resultCode == "PENDING"
        first.result.unknownCount == 2
        first.result.packages.every(row => row.reasonCode == "CARRIER_TIMEOUT")
        // the carrier did issue the labels; the answer was lost
        afterFirst.labels == 2
        afterFirst.requests.every(statusId => statusId == "SgrqUnknown")
        tracked == 0
        retry.result.resultCode == "LABELED"
        retry.result.alreadyApplied == false
        retry.result.packages.every(row => row.state == "done" && row.recovered == true)
        // still two labels: nothing bought twice
        labels.length == 2
        requests.length == 2
        requests.every(
            row => row.statusId == "SgrqSucceeded" && n(row.attemptCount) == 2 && row.shippingGatewayConfigId == gateway
        )
        requests.every(row => row.sentDate != null)
    }
})

feature("another method asked for after a lost answer: the label already bought is found, and the shipment keeps its method", {
    when() {
        const sh = packedShipment("WSH_TIMEOUT", [1], {shippingGatewayConfigId: gateway})
        run("wsh_shipper", T + "request#PackageLabels", labelRequest(sh.shipmentId))
        const nextDay = run(
            "wsh_shipper",
            T + "request#PackageLabels",
            labelRequest(sh.shipmentId, {shipmentMethodEnumId: "ShMthNextDay"})
        )
        return {
            nextDay,
            labels: carrierLabels(sh.shipmentId).length,
            segment: rows("mantle.shipment.ShipmentRouteSegment", {shipmentId: sh.shipmentId})[0],
            display: call("mantle.shipment.ShipmentInfoServices.get#ShipmentDisplayInfo", {shipmentId: sh.shipmentId})
        }
    },
    then({nextDay, labels, segment, display}) {
        nextDay.error == ""
        nextDay.result.packages[0].recovered == true
        labels == 1
        segment.shipmentMethodEnumId == "ShMthGround"
        display.hasAllLabels == true
    }
})

feature("a refused label and an invalid address fail without shipping", {
    when() {
        const refused = packedShipment("WSH_REFUSED", [1], {shippingGatewayConfigId: gateway})
        const invalid = packedShipment("WSH_INVALID", [1], {shippingGatewayConfigId: gateway})
        const validation = call("mantle.shipment.CarrierServices.validate#PostalAddress", {
            contactMechId: "WSH_INVALID",
            partyId: customer,
            shippingGatewayConfigId: gateway
        })
        const checked = one("mantle.party.contact.ContactMech", {contactMechId: "WSH_INVALID"})
        // a level that somebody set stays, with the carrier's message
        const kept = ["CmtlVerified", "CmtlGreylisted", "CmtlBlacklisted"].map(trustLevelEnumId => {
            call("update#mantle.party.contact.ContactMech", {contactMechId: "WSH_INVALID", trustLevelEnumId, validateMessage: null})
            call("mantle.shipment.CarrierServices.validate#PostalAddress", {
                contactMechId: "WSH_INVALID",
                partyId: customer,
                shippingGatewayConfigId: gateway
            })
            const mech = one("mantle.party.contact.ContactMech", {contactMechId: "WSH_INVALID"})
            return mech.trustLevelEnumId === trustLevelEnumId && mech.validateMessage.includes("ADDRESS_INVALID")
        })
        return {
            kept,
            refused: run("wsh_shipper", T + "request#PackageLabels", labelRequest(refused.shipmentId)),
            refusedRequests: gatewayRequests(refused.shipmentId),
            invalid: run("wsh_shipper", T + "request#PackageLabels", labelRequest(invalid.shipmentId)),
            validation,
            trust: checked,
            ship: run("wsh_shipper", T + "ship#OutgoingShipment", {operationKey: key(), shipmentId: refused.shipmentId}),
            readiness: run("wsh_shipper", T + "get#ShipReadiness", {shipmentId: refused.shipmentId}),
            nothing: run("wsh_shipper", T + "refund#PackageLabels", {operationKey: key(), shipmentId: refused.shipmentId}),
            status: shipmentOf(refused.shipmentId).statusId
        }
    },
    then({kept, refused, refusedRequests, invalid, trust, ship, readiness, nothing, status}) {
        kept.join() == "true,true,true"
        nothing.result.resultCode == "NOTHING_TO_REFUND"
        refused.result.resultCode == "FAILED"
        refused.result.packages[0].reasonCode == "LABEL_REFUSED"
        refusedRequests[0].statusId == "SgrqFailed"
        invalid.result.packages[0].reasonCode == "ADDRESS_INVALID"
        trust.trustLevelEnumId == "CmtlInvalid"
        ship.error.includes("TRACKING_REQUIRED")
        readiness.canShip == false
        readiness.blockers.some(row => row.code == "TRACKING_REQUIRED")
        status == "ShipPacked"
    }
})

feature("a method with no gateway ships with a manual tracking code and cost, and its deliveries are recorded by hand", {
    when() {
        const sh = packedShipment("WSH_DEST", [2, 2])
        state.manual = sh
        const noGateway = run("wsh_shipper", T + "request#PackageLabels", {operationKey: key(), shipmentId: sh.shipmentId})
        const shipEarly = run("wsh_shipper", T + "ship#OutgoingShipment", {operationKey: key(), shipmentId: sh.shipmentId})
        const tracked = run("wsh_shipper", T + "record#ManualTracking", {
            operationKey: key(),
            shipmentId: sh.shipmentId,
            trackingCode: "LOCAL-COURIER-7",
            actualCost: 12.5
        })
        const viaGateway = run("wsh_shipper", T + "record#ManualTracking", {
            operationKey: key(),
            shipmentId: state.two.shipmentId,
            trackingCode: "X"
        })
        const shipKey = key()
        const shipped = run("wsh_shipper", T + "ship#OutgoingShipment", {operationKey: shipKey, shipmentId: sh.shipmentId})
        const shipRetry = run("wsh_shipper", T + "ship#OutgoingShipment", {operationKey: shipKey, shipmentId: sh.shipmentId})
        const segment = one("mantle.shipment.ShipmentRouteSegment", {
            shipmentId: sh.shipmentId,
            shipmentRouteSegmentSeqId: sh.segmentSeqId
        })
        const noEvidence = run("wsh_shipper", T + "record#PackageDelivery", {
            operationKey: key(),
            shipmentId: sh.shipmentId,
            shipmentPackageSeqId: "01"
        })
        const firstBox = run("wsh_shipper", T + "record#PackageDelivery", {
            operationKey: key(),
            shipmentId: sh.shipmentId,
            shipmentPackageSeqId: routeSegs(sh.shipmentId)[0].shipmentPackageSeqId,
            recipientName: "Front desk"
        })
        const afterFirst = shipmentOf(sh.shipmentId).statusId
        // every package: the one not delivered yet, the first keeping its own evidence
        const secondBox = run("wsh_shipper", T + "record#PackageDelivery", {
            operationKey: key(),
            shipmentId: sh.shipmentId,
            note: "Left at the loading dock, photo on file"
        })
        return {
            noGateway,
            shipEarly,
            tracked,
            viaGateway,
            shipped,
            shipRetry,
            segment,
            noEvidence,
            firstBox,
            afterFirst,
            secondBox,
            segs: routeSegs(sh.shipmentId),
            status: shipmentOf(sh.shipmentId).statusId
        }
    },
    then({
        noGateway,
        shipEarly,
        tracked,
        viaGateway,
        shipped,
        shipRetry,
        segment,
        noEvidence,
        firstBox,
        afterFirst,
        secondBox,
        segs,
        status
    }) {
        noGateway.error.includes("NO_GATEWAY")
        shipEarly.error.includes("TRACKING_REQUIRED")
        tracked.error == ""
        tracked.result.resultCode == "TRACKING_RECORDED"
        tracked.result.costUomId == "USD"
        // the test carrier's labels are on that shipment: refund them before recording tracking by hand (B5)
        viaGateway.error.includes("LABEL_EXISTS")
        shipped.error == ""
        shipped.result.resultCode == "SHIPPED"
        shipped.result.trackingCodes.length == 2
        shipRetry.result.alreadyApplied == true
        n(segment.actualCost) == 12.5
        noEvidence.error.includes("EVIDENCE_REQUIRED")
        firstBox.result.shipmentDelivered == false
        afterFirst == "ShipShipped"
        secondBox.result.shipmentDelivered == true
        segs.every(row => row.trackingStatusEnumId == "ShTsDelivered" && row.deliveryRecordedByUserId == "WSH_SHIPPER")
        secondBox.result.packages.length == 1
        segs[0].deliveryRecipientName == "Front desk" && segs[0].deliveryNote == null
        segs[1].deliveryNote == "Left at the loading dock, photo on file"
        status == "ShipDelivered"
    }
})

feature("an open inspection holds dispatch; a label refund before ship reverses nothing, and after ship is refused", {
    when() {
        const shipmentId = state.two.shipmentId
        const issuedBefore = issuedTotal(shipmentId)
        // a refund before ship voids the labels and leaves the shipment, its stock and packages as they are
        const changeCarrier = run(
            "wsh_shipper",
            T + "request#PackageLabels",
            labelRequest(shipmentId, {shipmentMethodEnumId: "ShMthNextDay"})
        )
        const returnLabels = run("wsh_shipper", T + "request#PackageLabels", labelRequest(shipmentId, {returnLabels: "Y"}))
        const outgoing = shipmentFiles().printItems(shipmentId)
        const beforeRefund = routeSegs(shipmentId)
        const refund = run("wsh_shipper", T + "refund#PackageLabels", {operationKey: key(), shipmentId})
        const refusedFile = (shipmentId, id) => {
            try { shipmentFiles().printFile(shipmentId, id); return false }
            catch (e) { return e.reason === "NO_LABEL" }
        }
        const afterRefund = {
            current: shipmentFiles().printItems(shipmentId),
            oldRefused: refusedFile(shipmentId, outgoing[0].shipmentPackageLabelId),
            otherRefused: refusedFile("OTHER", outgoing[1].shipmentPackageLabelId),
            status: shipmentOf(shipmentId).statusId,
            issued: issuedTotal(shipmentId),
            segs: routeSegs(shipmentId),
            display: call("mantle.shipment.ShipmentInfoServices.get#ShipmentDisplayInfo", {shipmentId})
        }
        const again = run("wsh_shipper", T + "refund#PackageLabels", {operationKey: key(), shipmentId})
        const shipUnlabelled = run("wsh_shipper", T + "ship#OutgoingShipment", {operationKey: key(), shipmentId})
        const relabel = run("wsh_shipper", T + "request#PackageLabels", labelRequest(shipmentId))
        const afterRelabel = call("mantle.shipment.ShipmentInfoServices.get#ShipmentDisplayInfo", {shipmentId})
        const relabelledSegments = routeSegs(shipmentId)
        // the same replacement through the direct service, which the shipment screens' Get Labels calls for other shipments
        const refundDirect = run("wsh_shipper", T + "refund#PackageLabels", {operationKey: key(), shipmentId})
        const direct = run("wsh_shipper", "mantle.shipment.CarrierServices.request#ShipmentLabels", {shipmentId})
        const directSegments = routeSegs(shipmentId)
        const inspection = call("create#mantle.product.quality.QualityInspection", {
            organizationPartyId: org,
            facilityId: facility,
            shipmentId,
            productId: "WSH_A",
            statusId: "QiDraft",
            quantity: 1
        })
        const held = run("wsh_shipper", T + "ship#OutgoingShipment", {operationKey: key(), shipmentId})
        call("update#mantle.product.quality.QualityInspection", {
            qualityInspectionId: inspection.qualityInspectionId,
            statusId: "QiCancelled"
        })
        const shipped = run("wsh_shipper", T + "ship#OutgoingShipment", {operationKey: key(), shipmentId})
        const tracked = run("wsh_shipper", T + "track#PackageLabels", {shipmentIds: [shipmentId, state.manual.shipmentId]})
        const refundShipped = run("wsh_shipper", T + "refund#PackageLabels", {operationKey: key(), shipmentId})
        const history = issuedLabels(shipmentId, beforeRefund[0].shipmentPackageSeqId)
        const refused = values => {
            try {
                call(values.service, {shipmentPackageLabelId: history[0].shipmentPackageLabelId, ...values.fields})
                return ""
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message)
            }
        }
        const kept = {
            history,
            returned: issuedLabels(shipmentId, beforeRefund[0].shipmentPackageSeqId, "Y"),
            firstText: String.fromCharCode(...Array.from(labelBytes(history[0]), byte => byte & 0xff)),
            moved: refused({service: "update#mantle.shipment.ShipmentPackageLabel", fields: {trackingCode: "OTHER"}}),
            deleted: refused({service: "delete#mantle.shipment.ShipmentPackageLabel"}),
            requests: gatewayRequests(shipmentId)
        }
        return {
            kept,
            changeCarrier,
            returnLabels,
            beforeRefund,
            refund,
            afterRefund,
            again,
            shipUnlabelled,
            relabel,
            afterRelabel,
            relabelledSegments,
            refundDirect,
            direct,
            directSegments,
            held,
            issuedBefore,
            shipped,
            tracked,
            refundShipped,
            labels: carrierLabels(shipmentId)
        }
    },
    then({
        changeCarrier,
        returnLabels,
        beforeRefund,
        refund,
        afterRefund,
        again,
        shipUnlabelled,
        relabel,
        afterRelabel,
        relabelledSegments,
        refundDirect,
        direct,
        directSegments,
        held,
        issuedBefore,
        shipped,
        tracked,
        refundShipped,
        labels,
        kept
    }) {
        // another method while labels are on the packages: refund first (B5)
        changeCarrier.error.includes("LABEL_EXISTS")
        returnLabels.result.resultCode == "LABELED"
        afterRefund.current.length == 2 && afterRefund.current.every(item => item.direction == "return")
        afterRefund.oldRefused && afterRefund.otherRefused
        beforeRefund.every(row => row.returnGatewayLabelId && row.returnTrackingCode && row.returnLabelImage != null)
        refund.result.resultCode == "REFUNDED"
        refund.result.statusId == "ShipPacked"
        afterRefund.status == "ShipPacked"
        afterRefund.issued == issuedBefore
        afterRefund.segs.every(row => row.gatewayRefundStatus == "refunded")
        afterRefund.display.hasAnyLabels == false
        afterRefund.display.hasAllLabels == false
        afterRefund.display.hasAllTrackingCodes == false
        again.result.packages.every(row => row.reasonCode == "ALREADY_REFUNDED")
        shipUnlabelled.error.includes("TRACKING_REQUIRED")
        relabel.result.resultCode == "LABELED"
        afterRelabel.hasAnyLabels == true
        afterRelabel.hasAllLabels == true
        afterRelabel.hasAllTrackingCodes == true
        // the return labels, bought apart, stay with the new ones
        relabelledSegments.every(
            (row, index) =>
                row.returnGatewayLabelId === beforeRefund[index].returnGatewayLabelId &&
                row.returnTrackingCode === beforeRefund[index].returnTrackingCode &&
                row.returnLabelImage != null
        )
        refundDirect.result.resultCode == "REFUNDED"
        direct.error == ""
        directSegments.every(row => row.organizationPartyId == org)
        relabelledSegments.every(row => row.organizationPartyId == org)
        directSegments.every(
            (row, index) =>
                row.gatewayRefundStatus == null &&
                row.trackingCode &&
                row.trackingCode !== relabelledSegments[index].trackingCode &&
                row.returnTrackingCode === beforeRefund[index].returnTrackingCode
        )
        held.error.includes("INSPECTION_HOLD")
        shipped.result.resultCode == "SHIPPED"
        // tracking: the test carrier's shipment refreshes; the manual one has no gateway and is named
        tracked.okCount == 1
        tracked.results.find(row => row.shipmentId == state.manual.shipmentId).reasonCode == "NO_GATEWAY"
        // a used label is not refunded (B6)
        refundShipped.error.includes("SHIPMENT_SHIPPED")
        labels.length == 8
        labels.filter(row => row.refundedDate != null).length == 4
        // each label bought for a package keeps its own row: its gateway request, charge, file and what replaced it
        kept.history.map(row => row.statusId).join() == "SplRefunded,SplRefunded,SplIssued"
        kept.history.map(row => row.trackingCode).join() ==
            [beforeRefund, relabelledSegments, directSegments].map(segs => segs[0].trackingCode).join()
        kept.history[0].replacedByLabelId == kept.history[1].shipmentPackageLabelId
        kept.history[1].replacedByLabelId == kept.history[2].shipmentPackageLabelId && kept.history[2].replacedByLabelId == null
        kept.history[0].removedDate && kept.history[0].refundedDate && !kept.history[2].removedDate
        kept.history.every(row => row.organizationPartyId == org && row.recordContentId && n(row.labelAmount) > 0 && row.carrierPartyId == carrier)
        kept.requests.find(row => row.shippingGatewayRequestId == kept.history[0].shippingGatewayRequestId).gatewayLabelId ==
            kept.history[0].gatewayLabelId
        // asked of the gateway's service directly, with no recorded request
        kept.history[2].shippingGatewayRequestId == null
        kept.returned.length == 1 && kept.returned[0].statusId == "SplIssued" && kept.returned[0].shippingGatewayRequestId
        kept.firstText.includes(kept.history[0].trackingCode)
        kept.moved.includes("LABEL_KEPT") && kept.deleted.includes("LABEL_KEPT")
    }
})

feature("a refunded label gives way to another gateway's label, which the first one's return label does not follow, and to a code by hand", {
    when() {
        const {shipmentId, segmentSeqId} = packedShipment("WSH_DEST", [1], {shippingGatewayConfigId: gateway})
        const segment = values =>
            call("update#mantle.shipment.ShipmentRouteSegment", {
                shipmentId,
                shipmentRouteSegmentSeqId: segmentSeqId,
                ...values
            })
        const refund = () => run("wsh_shipper", T + "refund#PackageLabels", {operationKey: key(), shipmentId})
        run("wsh_shipper", T + "request#PackageLabels", labelRequest(shipmentId))
        run("wsh_shipper", T + "request#PackageLabels", labelRequest(shipmentId, {returnLabels: "Y"}))
        const returnTrackingCode = routeSegs(shipmentId)[0].returnTrackingCode
        refund()
        // the segment is put on the other gateway first (Edit Shipment), then its label is asked for with no carrier named
        segment({shippingGatewayConfigId: "WSH_NOFIND"})
        ec.message.clearAll()
        const moved = run("wsh_shipper", T + "request#PackageLabels", {operationKey: key(), shipmentId})
        const messages = Array.from(ec.message.messages || []).join(" | ")
        const afterMove = routeSegs(shipmentId)[0]
        const movedRefund = refund()
        segment({shippingGatewayConfigId: null, carrierPartyId: "_NA_"})
        const tracked = run("wsh_shipper", T + "record#ManualTracking", {
            operationKey: key(),
            shipmentId,
            trackingCode: "BY-HAND-1"
        })
        return {
            returnTrackingCode,
            moved,
            messages,
            afterMove,
            movedRefund,
            tracked,
            byHand: routeSegs(shipmentId)[0],
            outgoing: issuedLabels(shipmentId, afterMove.shipmentPackageSeqId),
            returned: issuedLabels(shipmentId, afterMove.shipmentPackageSeqId, "Y"),
            ready: run("wsh_shipper", T + "get#ShipReadiness", {shipmentId})
        }
    },
    then({returnTrackingCode, moved, messages, afterMove, movedRefund, tracked, byHand, outgoing, returned, ready}) {
        !!returnTrackingCode
        moved.result.resultCode == "LABELED"
        afterMove.trackingCode && afterMove.returnTrackingCode == null
        messages.includes(returnTrackingCode) && messages.includes("not refunded")
        movedRefund.result.resultCode == "REFUNDED"
        tracked.error == ""
        byHand.trackingCode == "BY-HAND-1" && byHand.gatewayRefundStatus == null
        ready.canShip == true
        // the return label that left with its carrier is kept, not refunded; a code by hand is no label
        returned.length == 1 && returned[0].trackingCode == returnTrackingCode
        returned[0].statusId == "SplSuperseded" && returned[0].removedDate && returned[0].recordContentId
        outgoing.map(row => row.statusId + ":" + row.shippingGatewayConfigId).join() == "SplRefunded:" + gateway + ",SplRefunded:WSH_NOFIND"
        outgoing[1].replacedByLabelId == null
    }
})

feature("a label that could not be bought leaves the refunded one before it as it was", {
    when() {
        const {shipmentId} = packedShipment("WSH_DEST", [1], {shippingGatewayConfigId: gateway})
        run("wsh_shipper", T + "request#PackageLabels", labelRequest(shipmentId))
        const {shipmentPackageSeqId, shipmentRouteSegmentSeqId} = routeSegs(shipmentId)[0]
        run("wsh_shipper", T + "refund#PackageLabels", {operationKey: key(), shipmentId})
        call("update#mantle.shipment.ShipmentRouteSegment", {shipmentId, shipmentRouteSegmentSeqId, destPostalContactMechId: "WSH_INVALID"})
        ec.message.clearAll()
        const failed = run("wsh_shipper", T + "request#PackageLabels", labelRequest(shipmentId))
        return {failed, segment: routeSegs(shipmentId)[0], history: issuedLabels(shipmentId, shipmentPackageSeqId)}
    },
    then({failed, segment, history}) {
        failed.result.resultCode == "FAILED"
        segment.trackingCode == null && segment.labelImage == null
        history.length == 1 && history[0].statusId == "SplRefunded" && history[0].recordContentId && history[0].replacedByLabelId == null
    }
})

feature("a gateway that cannot be asked after a timeout is sent again only when a person says so", {
    when() {
        const sh = packedShipment("WSH_TIMEOUT", [1], {shippingGatewayConfigId: "WSH_NOFIND"})
        const request = labelRequest(sh.shipmentId, {shippingGatewayConfigId: "WSH_NOFIND"})
        const first = run("wsh_shipper", T + "request#PackageLabels", request)
        const retry = run("wsh_shipper", T + "request#PackageLabels", request)
        const afterRetry = carrierLabels(sh.shipmentId).length
        const sendAgain = run(
            "wsh_shipper",
            T + "request#PackageLabels",
            Object.assign({}, request, {operationKey: key(), sendAgain: "Y"})
        )
        // the same, the shipment then put on a gateway that can be asked: that one is not asked about a request it never got, and
        // sells its label only when the person goes on
        const other = packedShipment("WSH_TIMEOUT", [1], {shippingGatewayConfigId: "WSH_NOFIND"})
        run("wsh_shipper", T + "request#PackageLabels", labelRequest(other.shipmentId))
        call("update#mantle.shipment.ShipmentRouteSegment", {
            shipmentId: other.shipmentId,
            shipmentRouteSegmentSeqId: other.segmentSeqId,
            shippingGatewayConfigId: gateway,
            destPostalContactMechId: "WSH_DEST"
        })
        call("update#mantle.party.contact.PostalAddress", {contactMechId: "WSH_TIMEOUT", postalCode: "89119"})
        const shipping = ec.resource.script("component://mr-mantle/service/mantle/shipment/Shipping.js")
        const offered = shipping.sendAgainPackages(other.shipmentId)
        const held = run("wsh_shipper", T + "request#PackageLabels", labelRequest(other.shipmentId))
        const heldLabels = carrierLabels(other.shipmentId).length
        const goOn = run("wsh_shipper", T + "request#PackageLabels", labelRequest(other.shipmentId, {sendAgain: "Y"}))
        call("update#mantle.party.contact.PostalAddress", {contactMechId: "WSH_TIMEOUT", postalCode: "99901"})
        return {
            offered,
            held,
            heldLabels,
            goOn,
            otherRequests: gatewayRequests(other.shipmentId),
            notOffered: shipping.sendAgainPackages(other.shipmentId),
            first,
            retry,
            afterRetry,
            sendAgain,
            labels: carrierLabels(sh.shipmentId),
            requests: gatewayRequests(sh.shipmentId)
        }
    },
    then({offered, held, heldLabels, goOn, otherRequests, notOffered, first, retry, afterRetry, sendAgain, labels, requests}) {
        offered.join() == "01" && notOffered.length == 0
        held.result.packages[0].reasonCode == "SEND_AGAIN_REQUIRED" && heldLabels == 1
        goOn.result.resultCode == "LABELED"
        otherRequests.find(row => row.shippingGatewayConfigId == "WSH_NOFIND").reasonCode == "SENT_ELSEWHERE"
        otherRequests.find(row => row.shippingGatewayConfigId == gateway).statusId == "SgrqSucceeded"
        first.result.resultCode == "PENDING"
        retry.result.packages[0].reasonCode == "SEND_AGAIN_REQUIRED"
        afterRetry == 1
        // the same reference sent again: the test carrier answers the label it issued, so still one label
        sendAgain.result.resultCode == "LABELED"
        labels.length == 1
        requests.length == 1
        requests[0].statusId == "SgrqSucceeded"
    }
})

feature("a queued label is pending; the next request asks the carrier and completes it, buying no second label", {
    when() {
        const sh = packedShipment("WSH_QUEUED", [1], {shippingGatewayConfigId: gateway})
        const request = labelRequest(sh.shipmentId, {shippingGatewayConfigId: gateway})
        const first = run("wsh_shipper", T + "request#PackageLabels", request)
        const afterFirst = {
            labels: carrierLabels(sh.shipmentId).length,
            tracked: routeSegs(sh.shipmentId).filter(row => row.trackingCode).length,
            requests: gatewayRequests(sh.shipmentId).map(row => row.statusId + ":" + row.reasonCode)
        }
        const retry = run("wsh_shipper", T + "request#PackageLabels", request)
        // a label the carrier keeps queued stays pending when asked, and is not bought again
        const stuck = packedShipment("WSH_STUCK", [1], {shippingGatewayConfigId: gateway})
        const stuckRequest = labelRequest(stuck.shipmentId, {shippingGatewayConfigId: gateway})
        run("wsh_shipper", T + "request#PackageLabels", stuckRequest)
        const stuckRetry = run("wsh_shipper", T + "request#PackageLabels", stuckRequest)
        return {
            first,
            afterFirst,
            retry,
            labels: carrierLabels(sh.shipmentId),
            requests: gatewayRequests(sh.shipmentId),
            tracked: routeSegs(sh.shipmentId).filter(row => row.trackingCode).length,
            stuckRetry,
            stuckLabels: carrierLabels(stuck.shipmentId).length
        }
    },
    then({first, afterFirst, retry, labels, requests, tracked, stuckRetry, stuckLabels}) {
        first.error == ""
        first.result.resultCode == "PENDING"
        first.result.packages[0].state == "pending"
        first.result.packages[0].reasonCode == "LABEL_PENDING"
        afterFirst.labels == 1
        afterFirst.tracked == 0
        afterFirst.requests.join() == "SgrqUnknown:LABEL_PENDING"
        retry.result.resultCode == "LABELED"
        retry.result.packages[0].recovered == true
        labels.length == 1
        requests.length == 1
        requests[0].statusId == "SgrqSucceeded" && n(requests[0].attemptCount) == 2
        tracked == 1
        stuckRetry.result.resultCode == "PENDING"
        stuckRetry.result.packages[0].reasonCode == "LABEL_PENDING"
        stuckLabels == 1
    }
})

feature("a print failure leaves the posted result and offers a reprint; the printer bindings need the facility admin", {
    when() {
        const shipmentId = state.timeout.shipmentId
        const binding = {
            facilityId: facility,
            printerPurposeEnumId: "PtpPackageLabel",
            networkPrinterId: "WSH_PRINTER",
            copies: 2
        }
        const packer = run("wsh_packer", P + "store#FacilityPrinter", binding)
        const outsider = run("wsh_outsider", P + "store#FacilityPrinter", binding)
        const bound = run("wsh_admin", P + "store#FacilityPrinter", binding)
        const unbound = run("wsh_shipper", P + "dispatch#Document", {
            facilityId: facility,
            printerPurposeEnumId: "PtpLotLabel",
            documentType: "shipmentLabel",
            shipmentId
        })
        const printed = run("wsh_shipper", P + "dispatch#Document", {
            facilityId: facility,
            printerPurposeEnumId: "PtpPackageLabel",
            documentType: "shipmentLabel",
            shipmentId
        })
        const reprint = run("wsh_shipper", P + "dispatch#Document", {facilityId: facility, printJobId: printed.printJobIds?.[0]})
        const capabilities = run("wsh_shipper", P + "get#PrinterCapabilities", {facilityId: facility})
        return {
            packer,
            outsider,
            bound,
            unbound,
            printed,
            reprint,
            capabilities,
            row: one("mantle.facility.FacilityPrinter", {facilityId: facility, printerPurposeEnumId: "PtpPackageLabel"}),
            status: shipmentOf(shipmentId).statusId,
            segs: routeSegs(shipmentId)
        }
    },
    then({packer, outsider, bound, unbound, printed, reprint, capabilities, row, status, segs}) {
        packer.error.includes("PERMISSION_DENIED")
        outsider.error.includes("RECORD_UNAVAILABLE")
        bound.error == ""
        n(row.copies) == 2
        row.fromDate != null
        unbound.printed == false
        unbound.reasonCode == "PRINTER_NOT_BOUND"
        printed.error == ""
        printed.printed == false
        printed.reasonCode == "PRINTING_UNAVAILABLE" || printed.reasonCode == "PRINT_FAILED"
        printed.reprintable == true
        printed.printJobIds.length >= 1
        // each package's label tried and named, not stopped at the first failure (B3)
        printed.results.length == 2
        printed.results.every(row => !row.printed && row.printJobId)
        reprint.printed == false
        reprint.printJobIds[0] == printed.printJobIds[0]
        capabilities.printers[0].pdf == true
        capabilities.printers[0].zpl == false
        capabilities.printers[0].availability == "unavailable" || capabilities.printers[0].availability == "failing"
        // what was posted stays: the labels and the shipment
        status == "ShipPacked"
        segs.every(row => row.trackingCode)
    }
})

feature("a printer serves one organization's facilities, and a reprint sends only a job printed at its facility since the binding (SEC-BAP-103)", {
    when() {
        const job = Array.from(
            find("moqui.basic.print.PrintJob", {networkPrinterId: "WSH_PRINTER"}).orderBy("-createdDate").limit(1).list()
        )[0]
        call("create#mantle.facility.Facility", {facilityId: "WSH_FAC2", facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: org})
        call("create#mantle.facility.Facility", {facilityId: "WSH_OTHER_FAC", facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: "WSH_OTHER"})
        const binding = facilityId => ({facilityId, printerPurposeEnumId: "PtpPackageLabel", networkPrinterId: "WSH_PRINTER"})
        // a sister organization of the same rollup (PrtOrgRollup to one parent) may share it (review)
        organization("WSH_PARENT", "OrgInternal")
        organization("WSH_SISTER", "OrgInternal")
        for (const fromPartyId of [org, "WSH_SISTER"])
            call("create#mantle.party.PartyRelationship", {relationshipTypeEnumId: "PrtOrgRollup", fromPartyId, fromRoleTypeId: "OrgInternal",
                toPartyId: "WSH_PARENT", toRoleTypeId: "OrgInternal", fromDate: since})
        call("create#mantle.facility.Facility", {facilityId: "WSH_SISTER_FAC", facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: "WSH_SISTER"})
        user("WSH_SISTER_ADMIN", ["FACILITY_EDIT"], "WSH_SISTER")
        // a printer given to one organization is bound at its own facilities only
        call("create#moqui.basic.print.NetworkPrinter", {networkPrinterId: "WSH_OWNED_PRINTER", serverHost: "127.0.0.1", serverPort: 1,
            ownerPartyId: "WSH_OTHER"})
        const owned = facilityId => Object.assign(binding(facilityId), {networkPrinterId: "WSH_OWNED_PRINTER"})
        return {
            // the older pack and print services likewise
            pack: run("wsh_shipper", "mantle.shipment.ShipmentServices.complete#ShipmentPack",
                {shipmentId: "WSH_NO_SHIPMENT", networkPrinterId: "WSH_OWNED_PRINTER"}),
            notItsOwner: run("wsh_admin", P + "store#FacilityPrinter", owned("WSH_FAC2")),
            itsOwner: run("wsh_outsider", P + "store#FacilityPrinter", owned("WSH_OTHER_FAC")),
            sister: run("wsh_sister_admin", P + "store#FacilityPrinter", binding("WSH_SISTER_FAC")),
            sameOrganization: run("wsh_admin", P + "store#FacilityPrinter", binding("WSH_FAC2")),
            otherOrganization: run("wsh_outsider", P + "store#FacilityPrinter", binding("WSH_OTHER_FAC")),
            // the first facility's job, asked again at the second facility that bound the printer after it
            elsewhere: run("wsh_shipper", P + "dispatch#Document", {facilityId: "WSH_FAC2", printJobId: job.printJobId}),
            here: run("wsh_shipper", P + "dispatch#Document", {facilityId: facility, printJobId: job.printJobId})
        }
    },
    then({pack, notItsOwner, itsOwner, sister, sameOrganization, otherOrganization, elsewhere, here}) {
        sister.error == ""
        sameOrganization.error == ""
        otherOrganization.error.includes("PRINTER_UNAVAILABLE")
        notItsOwner.error.includes("PRINTER_UNAVAILABLE")
        pack.error.includes("PRINTER_UNAVAILABLE")
        itsOwner.error == ""
        elsewhere.error.includes("RECORD_UNAVAILABLE")
        here.error == ""
    }
})

feature("a return label is requested on the same recorded gateway path", {
    when() {
        // a shipped sale to return
        const sale = call("mantle.order.OrderServices.create#Order", {
            vendorPartyId: org,
            customerPartyId: customer,
            currencyUomId: "USD",
            facilityId: facility
        })
        call("mantle.order.OrderServices.add#OrderProductQuantity", {
            orderId: sale.orderId,
            orderPartSeqId: sale.orderPartSeqId,
            productId: "WSH_A",
            quantity: 1,
            unitAmount: 10
        })
        call("mantle.order.OrderServices.set#OrderBillingShippingInfo", {
            orderId: sale.orderId,
            orderPartSeqId: sale.orderPartSeqId,
            shippingPostalContactMechId: "WSH_DEST",
            carrierPartyId: "_NA_",
            shipmentMethodEnumId: "ShMthGround"
        })
        call("mantle.order.OrderServices.place#Order", {orderId: sale.orderId})
        call("mantle.order.OrderServices.approve#Order", {orderId: sale.orderId})
        call("mantle.shipment.ShipmentServices.ship#OrderPart", {orderId: sale.orderId, orderPartSeqId: sale.orderPartSeqId})
        const returnId = call(R + "create#ReturnFromOrder", {orderId: sale.orderId, orderPartSeqId: sale.orderPartSeqId}).returnId
        const orderItemSeqId = rows("mantle.order.OrderItem", {orderId: sale.orderId}).find(
            row => row.productId === "WSH_A"
        ).orderItemSeqId
        call(R + "add#OrderItemToReturn", {
            returnId,
            orderId: sale.orderId,
            orderItemSeqId,
            returnQuantity: 1,
            returnReasonEnumId: "RrsnDefective",
            returnResponseEnumId: "RrspCredit"
        })
        call(R + "approve#Return", {returnId})
        const notConfigured = run("wsh_shipper", T + "request#ReturnLabel", {operationKey: key(), returnId})
        const shipmentId = notConfigured.result?.shipmentId
        call("update#mantle.shipment.ShipmentRouteSegment", {
            shipmentId,
            shipmentRouteSegmentSeqId: notConfigured.result?.shipmentRouteSegmentSeqId,
            shippingGatewayConfigId: gateway,
            carrierPartyId: carrier,
            shipmentMethodEnumId: "ShMthGround",
            originPostalContactMechId: "WSH_DEST",
            destPostalContactMechId: "WSH_ORIGIN",
            destinationFacilityId: facility
        })
        const labelKey = key()
        const label = run("wsh_shipper", T + "request#ReturnLabel", {
            operationKey: labelKey,
            returnId,
            weight: 2,
            weightUomId: "WT_lb"
        })
        const retry = run("wsh_shipper", T + "request#ReturnLabel", {
            operationKey: labelKey,
            returnId,
            weight: 2,
            weightUomId: "WT_lb"
        })
        const exists = run("wsh_shipper", T + "request#ReturnLabel", {operationKey: key(), returnId})
        return {notConfigured, label, retry, exists, requests: gatewayRequests(shipmentId), labels: carrierLabels(shipmentId)}
    },
    then({notConfigured, label, retry, exists, requests, labels}) {
        notConfigured.result.resultCode == "LABEL_NOT_CONFIGURED"
        label.error == ""
        label.result.resultCode == "LABEL_REQUESTED"
        label.result.trackingCode.startsWith("1ZTEST")
        retry.result.alreadyApplied == true
        exists.result.resultCode == "LABEL_EXISTS"
        requests.length == 1
        requests[0].statusId == "SgrqSucceeded"
        labels.length == 1
    }
})
