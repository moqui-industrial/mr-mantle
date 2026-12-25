// create#ReturnFromOrder for a person's call (a screen, REST, an app's service; mr-marble plan/impl-r2-val-a.md), by the
// part's side: a customer return needs SUPPORT_CASE_EDIT or RETURN_AUTHORIZE (ReturnPolicies.js's), a supplier return
// SUPPLIER_RETURN_AUTHORIZE (authorize#SupplierReturn's), and the order's organization one of the user's (RECORD_UNAVAILABLE
// otherwise). Mantle's own callers beneath it pass (EntityLib.personCall); the return flows call it as an administrator.
const org = "RFG_ORG",
    other = "RFG_OTHER"
const since = "2000-01-01T00:00:00Z"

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
function user(partyId, organizationPartyId, permissions) {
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

// create#ReturnFromOrder as the user: its errors, "" when it passes
// a legacy status service (request#, approve#, cancel#Return) as the user: its errors, "" when it passes
function legacy(username, verb, returnId) {
    return as(username, () => {
        ec.message.pushErrors()
        try {
            ec.service
                .sync()
                .name("mantle.order.ReturnServices." + verb + "#Return")
                .parameters({returnId})
                .requireNewTransaction(true)
                .call()
            return ec.message.hasError() ? ec.message.getErrorsString() : ""
        } catch (error) {
            return String(error.message || error)
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    })
}
const statusOf = returnId =>
    ec.entity.find("mantle.order.return.ReturnHeader").condition("returnId", returnId).disableAuthz().useCache(false).one()
        .statusId
// returns made by the administrator (as Mantle's flows do), for the legacy status services' features
const legacyReturns = {}
function fromOrder(username, orderId, facilityId = null, more = {}) {
    return as(username, () => {
        ec.message.pushErrors()
        try {
            ec.service
                .sync()
                .name("mantle.order.ReturnServices.create#ReturnFromOrder")
                .parameters(Object.assign({orderId, orderPartSeqId: "01"}, more, facilityId ? {facilityId} : {}))
                .requireNewTransaction(true)
                .call()
            return ec.message.hasError() ? ec.message.getErrorsString() : ""
        } catch (error) {
            return String(error.message || error)
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    })
}
const returnsOf = (vendorPartyId, customerPartyId) =>
    ec.entity
        .find("mantle.order.return.ReturnHeader")
        .condition({vendorPartyId, customerPartyId})
        .disableAuthz()
        .useCache(false)
        .count()
function outsider(partyId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    call("create#mantle.party.Organization", {partyId, organizationName: partyId})
}
function order(orderId, vendorPartyId, customerPartyId, facilityId = null) {
    const statusId = "OrderApproved"
    call("create#mantle.order.OrderHeader", {orderId, statusId, currencyUomId: "USD", entryDate: ec.user.nowTimestamp})
    call("create#mantle.order.OrderPart", {orderId, orderPartSeqId: "01", statusId, vendorPartyId, customerPartyId, facilityId})
}
// a person customer with a sign-in and no permission
function shopper(partyId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId, firstName: partyId})
    call("create#moqui.security.UserAccount", {
        userId: partyId,
        username: partyId.toLowerCase(),
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(org)
        organization(other)
        outsider("RFG_CUST")
        outsider("RFG_SUP")
        // a warehouse outside our organizations, and a payment method of each customer
        call("create#mantle.facility.Facility", {
            facilityId: "RFG_SUP_FAC",
            facilityTypeEnumId: "FcTpWarehouse",
            ownerPartyId: "RFG_SUP"
        })
        user("RFG_RETURNS", org, ["RETURN_AUTHORIZE"])
        user("RFG_BUYER", org, ["SUPPLIER_RETURN_AUTHORIZE"])
        user("RFG_SUPPORT", org, ["SUPPORT_CASE_EDIT"])
        user("RFG_NOBODY", org, ["SALES_VIEW"])
        user("RFG_OTHER_RETURNS", other, ["RETURN_AUTHORIZE"])
        order("RFG_SALE", org, "RFG_CUST")
        user("RFG_RECEIVER", org, ["STOCK_RECEIVE"])
        user("RFG_OTHER_RECEIVER", other, ["STOCK_RECEIVE"])
        order("RFG_SHIPPED", org, "RFG_CUST", org + "_FAC")
        shopper("RFG_SHOPPER")
        shopper("RFG_SHOPPER2")
        order("RFG_MINE", org, "RFG_SHOPPER")
        order("RFG_THEIRS", org, "RFG_SHOPPER2")
        user("RFG_OTHER_BUYER", other, ["SUPPLIER_RETURN_AUTHORIZE"])
        outsider("RFG_CUST2")
        outsider("RFG_SUP2")
        order("RFG_SALE2", org, "RFG_CUST2", org + "_FAC")
        for (const ownerPartyId of ["RFG_CUST", "RFG_CUST2"])
            call("create#mantle.account.method.PaymentMethod", {
                paymentMethodId: ownerPartyId + "_PM",
                paymentMethodTypeEnumId: "PmtOther",
                ownerPartyId
            })
        order("RFG_BUY2", "RFG_SUP2", org)
        const made = orderId =>
            ec.service
                .sync()
                .name("mantle.order.ReturnServices.create#ReturnFromOrder")
                .parameters({orderId, orderPartSeqId: "01"})
                .call().returnId
        for (const key of ["supplierCancel", "supplierApprove", "supplierRequest"]) legacyReturns[key] = made("RFG_BUY2")
        for (const key of ["customerCancel", "customerApprove", "customerRequest"]) legacyReturns[key] = made("RFG_SALE2")
        order("RFG_BUY", "RFG_SUP", org)
    }
})

feature("a customer return from a sale: its return permission in the order's organization, refused without or elsewhere", {
    when() {
        const nobody = fromOrder("rfg_nobody", "RFG_SALE")
        const elsewhere = fromOrder("rfg_other_returns", "RFG_SALE")
        // its facility is the seller's or one outside our organizations, its payment method the customer's
        const facility = fromOrder("rfg_support", "RFG_SALE", other + "_FAC")
        const method = fromOrder("rfg_support", "RFG_SALE", null, {paymentMethodId: "RFG_CUST2_PM"})
        const afterRefusals = returnsOf(org, "RFG_CUST")
        return {
            nobody,
            elsewhere,
            facility,
            method,
            afterRefusals,
            support: fromOrder("rfg_support", "RFG_SALE", "RFG_SUP_FAC", {paymentMethodId: "RFG_CUST_PM"}),
            after: returnsOf(org, "RFG_CUST")
        }
    },
    then({nobody, elsewhere, facility, method, afterRefusals, support, after}) {
        facility.includes("FACILITY_UNAVAILABLE") && method.includes("PAYMENT_METHOD_UNAVAILABLE")
        nobody.includes("PERMISSION_DENIED")
        elsewhere.includes("RECORD_UNAVAILABLE")
        afterRefusals == 0
        support == "" && after == 1
    }
})

feature("a supplier return needs SUPPLIER_RETURN_AUTHORIZE, which a customer return does not take", {
    when() {
        const customerSide = fromOrder("rfg_returns", "RFG_BUY")
        const afterCustomerSide = returnsOf("RFG_SUP", org)
        // the buyer's permission is refused a customer return
        const buyerOnSale = fromOrder("rfg_buyer", "RFG_SALE")
        return {
            customerSide,
            afterCustomerSide,
            buyerOnSale,
            buyer: fromOrder("rfg_buyer", "RFG_BUY"),
            after: returnsOf("RFG_SUP", org)
        }
    },
    then({customerSide, afterCustomerSide, buyerOnSale, buyer, after}) {
        customerSide.includes("SUPPLIER_RETURN_AUTHORIZE") && afterCustomerSide == 0
        buyerOnSale.includes("PERMISSION_DENIED")
        buyer == "" && after == 1
    }
})

feature("the customer returns its own order; another customer's order is refused", {
    when() {
        const theirs = fromOrder("rfg_shopper", "RFG_THEIRS")
        return {
            theirs,
            theirsMade: returnsOf(org, "RFG_SHOPPER2"),
            mine: fromOrder("rfg_shopper", "RFG_MINE"),
            mineMade: returnsOf(org, "RFG_SHOPPER")
        }
    },
    then({theirs, theirsMade, mine, mineMade}) {
        ;(theirs.includes("PERMISSION_DENIED") || theirs.includes("RECORD_UNAVAILABLE")) && theirsMade == 0
        mine == "" && mineMade == 1
    }
})

// BOSS Warehouse's New Return: a receiver (STOCK_RECEIVE) takes back a sale into a facility of its organization the part
// shipped from or its vendor owns; another organization's receiver is refused
feature("a receiver of the order's facility makes the customer return; another organization's receiver is refused", {
    when() {
        const elsewhere = fromOrder("rfg_other_receiver", "RFG_SHIPPED", other + "_FAC")
        const afterElsewhere = returnsOf(org, "RFG_CUST")
        return {
            elsewhere,
            afterElsewhere,
            receiver: fromOrder("rfg_receiver", "RFG_SHIPPED", org + "_FAC"),
            after: returnsOf(org, "RFG_CUST")
        }
    },
    then({elsewhere, afterElsewhere, receiver, after}) {
        elsewhere.includes("RECORD_UNAVAILABLE")
        receiver == "" && after == afterElsewhere + 1
    }
})

// the legacy status services, by the return's side (ReturnHeaders.js requirePersonStatus): a supplier return's
// SUPPLIER_RETURN_AUTHORIZE in its organization; a customer return's cancel is cancel#CustomerReturn's
feature(
    "cancel#Return: a supplier return by its buyer, not by a customer return's authorizer or another organization; a customer return refused",
    {
        when() {
            const r = legacyReturns
            const returns = legacy("rfg_returns", "cancel", r.supplierCancel)
            const elsewhere = legacy("rfg_other_buyer", "cancel", r.supplierCancel)
            const customer = legacy("rfg_returns", "cancel", r.customerCancel)
            const afterRefusals = [statusOf(r.supplierCancel), statusOf(r.customerCancel)]
            return {
                returns,
                elsewhere,
                customer,
                afterRefusals,
                buyer: legacy("rfg_buyer", "cancel", r.supplierCancel),
                after: statusOf(r.supplierCancel)
            }
        },
        then({returns, elsewhere, customer, afterRefusals, buyer, after}) {
            returns.includes("PERMISSION_DENIED")
            elsewhere.includes("RECORD_UNAVAILABLE")
            customer.includes("CUSTOMER_RETURN")
            !afterRefusals.includes("ReturnCancelled")
            buyer == "" && after == "ReturnCancelled"
        }
    }
)

feature("approve#Return by side: a supplier return by its buyer, a customer return by its authorizer, each refused the other", {
    when() {
        const r = legacyReturns
        const buyerOnCustomer = legacy("rfg_buyer", "approve", r.customerApprove)
        const returnsOnSupplier = legacy("rfg_returns", "approve", r.supplierApprove)
        return {
            buyerOnCustomer,
            returnsOnSupplier,
            buyer: legacy("rfg_buyer", "approve", r.supplierApprove),
            returns: legacy("rfg_returns", "approve", r.customerApprove),
            statuses: [statusOf(r.supplierApprove), statusOf(r.customerApprove)]
        }
    },
    then({buyerOnCustomer, returnsOnSupplier, buyer, returns, statuses}) {
        buyerOnCustomer.includes("RETURN_AUTHORIZE") && !buyerOnCustomer.includes("SUPPLIER_RETURN_AUTHORIZE")
        returnsOnSupplier.includes("SUPPLIER_RETURN_AUTHORIZE")
        buyer == "" && returns == ""
        statuses.every(status => status == "ReturnApproved")
    }
})

feature("request#Return: a supplier return by its buyer; a customer return by a receiver of its facility, not by a buyer", {
    when() {
        const r = legacyReturns
        const buyerOnCustomer = legacy("rfg_buyer", "request", r.customerRequest)
        const returnsOnSupplier = legacy("rfg_returns", "request", r.supplierRequest)
        return {
            buyerOnCustomer,
            returnsOnSupplier,
            buyer: legacy("rfg_buyer", "request", r.supplierRequest),
            receiver: legacy("rfg_receiver", "request", r.customerRequest),
            statuses: [statusOf(r.supplierRequest), statusOf(r.customerRequest)]
        }
    },
    then({buyerOnCustomer, returnsOnSupplier, buyer, receiver, statuses}) {
        buyerOnCustomer.includes("PERMISSION_DENIED")
        returnsOnSupplier.includes("PERMISSION_DENIED")
        buyer == "" && receiver == ""
        statuses.every(status => status == "ReturnRequested")
    }
})
