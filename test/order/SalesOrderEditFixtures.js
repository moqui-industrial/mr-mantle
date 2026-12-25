// The fixtures of the specs of a sales order's edits and record (SalesOrderEdits, SalesOrderPayments, SalesOrderParts,
// SalesOrderRecords), under the prefix each gives: an organization that keeps its books, with a warehouse and two products at 7.00,
// 100 of each in stock (the first also priced in another unit); two customers with addresses and a card; and the users who edit,
// propose, approve and read its orders, or belong to another organization.
const S = "mantle.order.SalesOrderServices.",
    O = "mantle.order.OrderServices."
const since = "2000-01-01T00:00:00Z"
const find = (entity, conditions = {}) => ec.entity.find(entity).condition(conditions).disableAuthz()
const one = (entity, conditions) => find(entity, conditions).one()
const rows = (entity, conditions) => Array.from(find(entity, conditions).list())
const n = value => (value == null ? 0 : Number(String(value)))
const code = out => (/([A-Z][A-Z0-9_]+):/.exec(out.error || "") || [])[1] || (out.error ? "ERROR" : "")

// signed in without a password, as just now: login() checks its hash twice a call here, and the specs make a hundred calls
function signIn(username) {
    if (ec.user.username === username) return
    if (!ec.user.internalLoginUser(username)) throw new Error("No sign-in of " + username + ": " + ec.message.getErrorsString())
    signedInAgo(0)
}
// a call as a user, in its own transaction so a refusal rolls back only itself: its result with its error text
function run(username, service, parameters) {
    signIn(username)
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
        signIn("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
function party(partyId, name, roleTypeId, typeId = "PtyOrganization") {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: typeId})
    if (typeId === "PtyOrganization") call("create#mantle.party.Organization", {partyId, organizationName: name})
    else call("create#mantle.party.Person", {partyId, firstName: name, lastName: "Spec"})
    if (roleTypeId) call("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
function user(partyId, permissions, organizationPartyId) {
    call("create#moqui.security.UserGroup", {userGroupId: partyId + "_G"})
    for (const userPermissionId of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: partyId + "_G", userPermissionId, fromDate: since})
    party(partyId, partyId, null, "PtyPerson")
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
    return partyId.toLowerCase()
}
const orderOf = orderId => one("mantle.order.OrderHeader", {orderId})
const partOf = (orderId, orderPartSeqId = "01") => one("mantle.order.OrderPart", {orderId, orderPartSeqId})
const itemOf = (orderId, orderItemSeqId) => one("mantle.order.OrderItem", {orderId, orderItemSeqId})
const revisionOf = orderId => n(orderOf(orderId).orderRevision || 1)
const reserved = (orderId, orderItemSeqId) =>
    rows("mantle.product.issuance.AssetReservation", {orderId, orderItemSeqId}).reduce((sum, row) => sum + n(row.quantity), 0)
const hold = (orderId, orderPartSeqId = null) =>
    call(O + "hold#Order", {orderId, orderPartSeqId, holdTypeEnumId: "OhtManual", holdComment: "Spec"}).orderHoldReasonId
const release = orderHoldReasonId => call(O + "release#OrderHold", {orderHoldReasonId, releaseComment: "Spec"})

// Two calls at the same moment, each {username, service, parameters} in a transaction of its own: their error texts, "" for none. A
// third thread holds the order's row until both wait, the second begun once the first does, so who holds what when the row is let
// go is the same in every run. Each marks its connection by an advisory lock, as other work on the order may wait for the row too.
const race = (orderId, calls) =>
    parallel(
        3,
        (index, {orderId, calls}) => {
            const mark = 20711
            const count = text => Number(ec.entity.runSqlStatement("transactional", text, 1).records[0][0])
            const marked = (thread, extra = "") =>
                count(
                    "SELECT count(*) FROM pg_locks m JOIN pg_database d ON d.oid = m.database WHERE m.locktype = 'advisory' AND " +
                        `m.classid = ${mark} AND m.objid = ${thread} AND m.granted AND d.datname = current_database() ${extra}`
                ) > 0
            const waits = thread => marked(thread, "AND EXISTS (SELECT 1 FROM pg_locks w WHERE w.pid = m.pid AND NOT w.granted)")
            const until = test => {
                for (let waited = 0; !test(); waited += 10) {
                    if (waited > 10000) throw new Error("The other calls did not come to wait")
                    sleep(10)
                }
            }
            const holding = 2
            const {username, service, parameters} = calls[index] || {username: "john.doe"}
            login(username)
            ec.artifactExecution.disableAuthz()
            if (index < holding) until(() => marked(holding) && (index === 0 || waits(0)))
            let told = ""
            try {
                ec.transaction.runRequireNew(60, "Error in a race", () => {
                    if (index === holding) ec.entity.find("mantle.order.OrderHeader").condition({orderId}).forUpdate(true).one()
                    count(`SELECT 1 FROM (SELECT pg_advisory_xact_lock(${mark}, ${index})) l`)
                    if (index === holding) until(() => waits(0) && waits(1))
                    else ec.service.sync().name(service).parameters(parameters).call()
                    if (ec.message.hasError()) told = ec.message.getErrorsString()
                })
            } catch (error) {
                told = told || String(error.message || error)
            } finally {
                ec.message.clearErrors()
            }
            return told
        },
        {orderId, calls},
        {transaction: false}
    )

function fixtures(prefix) {
    const org = prefix + "_ORG",
        otherOrg = prefix + "_OTHER",
        customer = prefix + "_CUST",
        otherCustomer = prefix + "_CUST2",
        facility = prefix + "_FAC",
        productA = prefix + "_A",
        productB = prefix + "_B"
    // what setup makes: the users' names (desk, outsider, agent, sales, reader, approver, storeDesk), the customer's addresses and
    // card (address, address2, method) and the other customer's (foreignAddress, foreignPhone, foreignMethod)
    const state = {}
    const address = (address1, purpose = "PostalShippingDest", partyId = customer) =>
        call("mantle.party.ContactServices.create#PostalAddress", {
            partyId,
            address1,
            city: "Springfield",
            postalCode: "11111",
            countryGeoId: "USA",
            contactMechPurposeId: purpose
        }).contactMechId
    const paymentMethod = (ownerPartyId, paymentGatewayConfigId) => {
        const {paymentMethodId} = call("mantle.account.PaymentMethodServices.store#PaymentMethodInfo", {
            partyId: ownerPartyId,
            paymentMethodTypeEnumId: "PmtCreditCard",
            firstNameOnAccount: "Order",
            lastNameOnAccount: "Edits",
            cardNumber: "4111111111111111",
            expireMonth: "12",
            expireYear: "2030"
        })
        call("update#mantle.account.method.PaymentMethod", {paymentMethodId, paymentGatewayConfigId})
        return paymentMethodId
    }
    const addLines = (orderId, orderPartSeqId, lines) => {
        for (const [productId, quantity, unitAmount] of lines)
            call(O + "add#OrderProductQuantity", {
                orderId,
                orderPartSeqId,
                productId,
                quantity,
                unitAmount,
                requireInventory: false
            })
    }
    const shipTo = (orderId, orderPartSeqId, shippingPostalContactMechId = state.address) =>
        call(O + "set#OrderBillingShippingInfo", {
            orderId,
            orderPartSeqId,
            shippingPostalContactMechId,
            carrierPartyId: "_NA_",
            shipmentMethodEnumId: "ShMthGround"
        })
    // a sales order of the organization ([productId, quantity, unitAmount] lines) placed, with a second part when it has lines
    function salesOrder(lines, {vendor = org, buyer = customer, part2} = {}) {
        const {orderId, orderPartSeqId} = call(O + "create#Order", {
            vendorPartyId: vendor,
            customerPartyId: buyer,
            currencyUomId: "USD",
            facilityId: vendor === org ? facility : null
        })
        addLines(orderId, orderPartSeqId, lines)
        shipTo(orderId, orderPartSeqId, buyer === customer ? state.address : state.foreignAddress)
        if (part2) {
            const part = call(O + "create#OrderPart", {
                orderId,
                vendorPartyId: vendor,
                customerPartyId: customer,
                facilityId: facility
            })
            addLines(orderId, part.orderPartSeqId, part2)
            shipTo(orderId, part.orderPartSeqId)
        }
        call(O + "place#Order", {orderId})
        return orderId
    }
    // an edit as the order desk, at the order's own revision unless one is given
    const edit = (service, orderId, parameters = {}, username = state.desk) =>
        run(username, S + service, Object.assign({orderId, orderRevision: revisionOf(orderId)}, parameters))
    function setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of [org, otherOrg]) party(partyId, partyId, "OrgInternal")
        call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
            organizationPartyId: org,
            sourcePartyId: "DefaultSettings",
            baseCurrencyUomId: "USD"
        })
        call("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {
            organizationPartyId: org,
            filterDate: ec.user.nowTimestamp
        })
        party(customer, "Order Edits Customer", "Customer")
        party(otherCustomer, "Another Customer", "Customer")
        state.address = address("1 Edit Street")
        state.address2 = address("2 Edit Street")
        state.foreignAddress = address("3 Edit Street", "PostalShippingDest", otherCustomer)
        state.foreignPhone = call("mantle.party.ContactServices.create#TelecomNumber", {
            partyId: otherCustomer,
            contactNumber: "555-0100",
            contactMechPurposeId: "PhoneShippingDest"
        }).contactMechId
        state.method = paymentMethod(customer, "TEST_APPROVE")
        state.foreignMethod = paymentMethod(otherCustomer, "TEST_APPROVE")
        const deskPermissions = ["SALES_ORDER_EDIT", "ORDER_CHANGE_APPLY", "ORDER_CHANGE_HOLD_RELEASE", "PRICE_VIEW"]
        state.desk = user(prefix + "_DESK", deskPermissions, org)
        state.outsider = user(prefix + "_OUTSIDER", deskPermissions, otherOrg)
        state.agent = user(prefix + "_AGENT", ["ORDER_CHANGE_REQUEST", "PRICE_VIEW"], org)
        // a Sales user of the organization's orders, who also proposes, approves and applies changes
        state.sales = user(
            prefix + "_SALES",
            [
                "SALES_TEAM_VIEW",
                "SALES_ORDER_EDIT",
                "SALES_ORDER_CHANGE",
                "SALES_APPROVE",
                "ORDER_CHANGE_REQUEST",
                "ORDER_CHANGE_HOLD_RELEASE"
            ],
            org
        )
        state.reader = user(prefix + "_READER", ["SALES_TEAM_VIEW"], org)
        state.approver = user(prefix + "_APPROVER", ["SALES_TEAM_VIEW", "ORDER_APPROVE"], org)
        state.storeDesk = user(prefix + "_STORE", deskPermissions, "ORG_ZIZI_RETAIL")
        call("create#mantle.facility.Facility", {facilityId: facility, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: org})
        call("create#mantle.facility.FacilityLocation", {
            facilityId: facility,
            locationSeqId: "PICK1",
            locationTypeEnumId: "FltPick"
        })
        for (const productId of [productA, productB]) {
            call("create#mantle.product.Product", {
                productId,
                productName: productId,
                productTypeEnumId: "PtAsset",
                assetTypeEnumId: "AstTpInventory",
                amountUomId: "OTH_ea",
                ownerPartyId: org
            })
            call("create#mantle.product.ProductPrice", {
                productId,
                vendorPartyId: org,
                pricePurposeEnumId: "PppPurchase",
                priceTypeEnumId: "PptCurrent",
                fromDate: since,
                minQuantity: 1,
                price: 7,
                priceUomId: "USD"
            })
            call("mantle.product.AssetServices.receive#Asset", {
                productId,
                quantity: 100,
                facilityId: facility,
                locationSeqId: "PICK1",
                ownerPartyId: org,
                assetTypeEnumId: "AstTpInventory",
                statusId: "AstAvailable",
                acquireCost: 2,
                acquireCostUomId: "USD"
            })
        }
        // a price in another unit
        call("create#mantle.product.ProductPrice", {
            productId: productA,
            vendorPartyId: org,
            pricePurposeEnumId: "PppPurchase",
            priceTypeEnumId: "PptCurrent",
            fromDate: since,
            minQuantity: 1,
            price: 70,
            priceUomId: "USD",
            quantityUomId: "OTH_A"
        })
        ec.artifactExecution.enableAuthz()
    }
    return {
        org,
        otherOrg,
        customer,
        otherCustomer,
        productA,
        productB,
        state,
        setup,
        addLines,
        shipTo,
        salesOrder,
        edit
    }
}

;({
    S,
    O,
    since,
    find,
    one,
    rows,
    n,
    code,
    party,
    user,
    run,
    orderOf,
    partOf,
    itemOf,
    revisionOf,
    reserved,
    hold,
    release,
    race,
    fixtures
})
