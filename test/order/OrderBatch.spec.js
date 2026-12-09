// The generic order batch (OrderServices.apply#OrderBatch, mr-marble plan/MR-Upgrade.md §6.14) and an order line's price
// provenance (update#OrderItem). The batch acts on each order part chosen on its own, with a result for each: a status it
// does not start from, another organization's order (answered as missing), a stale revision and a sales order's Send are
// refused by name while the rest go on; the edit permission of an operation is checked (a holder of SALES_ORDER_EDIT closes, a
// user without it is refused); a hold takes its type and comment, a held order is not placed past its hold, a release returns
// it and it is then approved; the operation key answers the first result. A line's entered price takes its reason when the
// caller asks for one, records who entered it, keeps it while the price stays, and goes back to the calculated price with its
// source; a stale order revision is refused.
// Standalone: spec-local organizations, users, product and orders.
const prefix = "OBATCH"
const org = prefix + "_ORG"
const otherOrg = prefix + "_ORG2"
const customer = prefix + "_CUST"
const supplier = prefix + "_SUPP"
const product = prefix + "_PROD"
const since = 0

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
// a user of the organization holding the permissions
function user(partyId, permissions) {
    call("create#moqui.security.UserGroup", {userGroupId: partyId + "_G"})
    for (const userPermissionId of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: partyId + "_G", userPermissionId, fromDate: since})
    party(partyId, null, "PtyPerson")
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
    return partyId.toLowerCase()
}
// an order of one part and one line in the status: a sale of the organization, or a purchase from the supplier
function order(orderId, statusId, {vendor = org, purchase = false} = {}) {
    call("create#mantle.order.OrderHeader", {
        orderId,
        statusId,
        currencyUomId: "USD",
        entryDate: ec.user.nowTimestamp,
        orderRevision: 1
    })
    call("create#mantle.order.OrderPart", {
        orderId,
        orderPartSeqId: "01",
        statusId,
        vendorPartyId: purchase ? supplier : vendor,
        customerPartyId: purchase ? org : customer
    })
    call("create#mantle.order.OrderItem", {
        orderId,
        orderItemSeqId: "01",
        orderPartSeqId: "01",
        itemTypeEnumId: "ItemProduct",
        productId: product,
        quantity: 2,
        unitAmount: 5
    })
}
const ORDERS = {
    placed: prefix + "_PLACED",
    done: prefix + "_DONE",
    other: prefix + "_OTHER",
    held: prefix + "_HELD",
    po: prefix + "_PO",
    close: prefix + "_CLOSE",
    open: prefix + "_OPEN"
}
const statusOf = orderId =>
    ec.entity.find("mantle.order.OrderPart").condition({orderId, orderPartSeqId: "01"}).disableAuthz().one().statusId
const itemOf = orderId => ec.entity.find("mantle.order.OrderItem").condition({orderId, orderItemSeqId: "01"}).disableAuthz().one()
const resultOf = (out, orderId) => Array.from(out.results || []).find(row => row.orderId === orderId) || {}
let holder, reader

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        party(org, "OrgInternal")
        party(otherOrg, "OrgInternal")
        party(customer, "Customer")
        party(supplier, "Supplier")
        call("create#mantle.product.Product", {
            productId: product,
            productName: product,
            productTypeEnumId: "PtService",
            ownerPartyId: org
        })
        call("create#mantle.product.ProductPrice", {
            productId: product,
            priceTypeEnumId: "PptCurrent",
            pricePurposeEnumId: "PppPurchase",
            priceUomId: "USD",
            price: 7,
            minQuantity: 1,
            fromDate: since
        })
        holder = user(prefix + "_HOLDER", ["ORDER_APPROVE", "SALES_ORDER_EDIT", "PURCHASE_ORDER_EDIT"])
        reader = user(prefix + "_READER", ["ORDER_APPROVE"])
        order(ORDERS.placed, "OrderPlaced")
        order(ORDERS.done, "OrderCompleted")
        order(ORDERS.other, "OrderPlaced", {vendor: otherOrg})
        order(ORDERS.held, "OrderPlaced")
        order(ORDERS.po, "OrderApproved", {purchase: true})
        order(ORDERS.close, "OrderApproved")
        order(ORDERS.open, "OrderOpen")
    }
})

feature("each order part has its own result: done, refused by status, by organization, by revision and as not a purchase order", {
    when() {
        const approve = as(holder, "mantle.order.OrderServices.apply#OrderBatch", {
            operation: "approve",
            orderKeys: [ORDERS.placed + ":01@1", ORDERS.done + ":01", ORDERS.other + ":01", ORDERS.held + "@9"],
            operationKey: prefix + "-approve-1"
        })
        const again = as(holder, "mantle.order.OrderServices.apply#OrderBatch", {
            operation: "approve",
            orderKeys: [ORDERS.placed + ":01@1", ORDERS.done + ":01", ORDERS.other + ":01", ORDERS.held + "@9"],
            operationKey: prefix + "-approve-1"
        })
        const send = as(holder, "mantle.order.OrderServices.apply#OrderBatch", {
            operation: "send",
            orderKeys: [ORDERS.po, ORDERS.close],
            operationKey: prefix + "-send-1"
        })
        return {approve, again, send, placed: statusOf(ORDERS.placed), other: statusOf(ORDERS.other), po: statusOf(ORDERS.po)}
    },
    then({approve, again, send, placed, other, po}) {
        approve.error == "" && approve.successCount == 1
        resultOf(approve, ORDERS.placed).ok == true && resultOf(approve, ORDERS.placed).outcome == "approved"
        resultOf(approve, ORDERS.done).reasonCode == "STATUS_INVALID" &&
            resultOf(approve, ORDERS.done).message == "it is Completed"
        resultOf(approve, ORDERS.other).reasonCode == "ORDER_UNAVAILABLE"
        resultOf(approve, ORDERS.held).reasonCode == "REVISION_CHANGED"
        placed == "OrderApproved" && other == "OrderPlaced"
        again.alreadyApplied == true && again.successCount == 1
        resultOf(send, ORDERS.po).ok == true && po == "OrderSent"
        resultOf(send, ORDERS.close).reasonCode == "NOT_PURCHASE"
    }
})

feature("close needs the order's edit permission: a holder closes, a user without it is refused", {
    when() {
        const refused = as(reader, "mantle.order.OrderServices.apply#OrderBatch", {
            operation: "close",
            orderKeys: [ORDERS.close],
            operationKey: prefix + "-close-reader"
        })
        const statusAfterRefusal = statusOf(ORDERS.close)
        const closed = as(holder, "mantle.order.OrderServices.apply#OrderBatch", {
            operation: "close",
            orderKeys: [ORDERS.close],
            operationKey: prefix + "-close-holder"
        })
        return {refused, statusAfterRefusal, closed, status: statusOf(ORDERS.close)}
    },
    then({refused, statusAfterRefusal, closed, status}) {
        resultOf(refused, ORDERS.close).reasonCode == "PERMISSION_DENIED" && statusAfterRefusal == "OrderApproved"
        resultOf(closed, ORDERS.close).ok == true && status == "OrderCancelled"
    }
})

feature("a hold takes its type and comment, a held order is not placed past it, a release returns it and it is then approved", {
    when() {
        const batch = (operation, extra) =>
            as(
                holder,
                "mantle.order.OrderServices.apply#OrderBatch",
                Object.assign({operation, orderKeys: [ORDERS.held], operationKey: prefix + "-" + operation}, extra)
            )
        const noComment = as(holder, "mantle.order.OrderServices.apply#OrderBatch", {
            operation: "hold",
            orderKeys: [ORDERS.held],
            holdTypeEnumId: "OhtManual",
            operationKey: prefix + "-hold-0"
        })
        const hold = batch("hold", {holdTypeEnumId: "OhtManual", holdComment: "Customer asked to wait"})
        const reason = ec.entity.find("mantle.order.OrderHoldReason").condition({orderId: ORDERS.held}).disableAuthz().one()
        const heldStatus = statusOf(ORDERS.held)
        const place = batch("place", {})
        const release = batch("release", {releaseComment: "Customer is ready"})
        const released = ec.entity.find("mantle.order.OrderHoldReason").condition({orderId: ORDERS.held}).disableAuthz().one()
        const releasedStatus = statusOf(ORDERS.held)
        const approve = batch("approve", {})
        return {
            noComment,
            hold,
            reason,
            heldStatus,
            place,
            release,
            released,
            releasedStatus,
            approve,
            status: statusOf(ORDERS.held)
        }
    },
    then({noComment, hold, reason, heldStatus, place, release, released, releasedStatus, approve, status}) {
        noComment.error.includes("COMMENT_REQUIRED")
        resultOf(hold, ORDERS.held).ok == true && heldStatus == "OrderHold"
        reason.holdTypeEnumId == "OhtManual" &&
            reason.holdComment == "Customer asked to wait" &&
            reason.placedByUserId == prefix + "_HOLDER"
        resultOf(place, ORDERS.held).reasonCode == "ORDER_HOLD_OPEN"
        resultOf(release, ORDERS.held).ok == true &&
            released.releaseComment == "Customer is ready" &&
            releasedStatus == "OrderPlaced"
        resultOf(approve, ORDERS.held).ok == true && status == "OrderApproved"
    }
})

feature(
    "an entered price takes its reason and keeps it; back to the calculated price records its source; a stale revision is refused",
    {
        when() {
            const update = parameters =>
                as(
                    holder,
                    "mantle.order.OrderServices.update#OrderItem",
                    Object.assign({orderId: ORDERS.open, orderItemSeqId: "01", requireInventory: false}, parameters)
                )
            const noReason = update({unitAmount: 4, requirePriceReason: true})
            const afterRefusal = itemOf(ORDERS.open).unitAmount
            const entered = update({unitAmount: 4, requirePriceReason: true, priceOverrideReason: "Price match"})
            const manual = itemOf(ORDERS.open)
            const same = update({unitAmount: 4, requirePriceReason: true, priceOverrideReason: "", itemDescription: "renamed"})
            const kept = itemOf(ORDERS.open)
            const stale = update({itemDescription: "stale", expectedOrderRevision: 99})
            const calculated = update({useCalculatedPrice: true, unitAmount: 4})
            const back = itemOf(ORDERS.open)
            return {noReason, afterRefusal, entered, manual, same, kept, stale, calculated, back}
        },
        then({noReason, afterRefusal, entered, manual, same, kept, stale, calculated, back}) {
            noReason.error.includes("PRICE_REASON_REQUIRED") && toDecimal(afterRefusal).toNumber() == 5
            entered.error == "" &&
                toDecimal(manual.unitAmount).toNumber() == 4 &&
                manual.isModifiedPrice == "Y" &&
                manual.priceSource == "manual"
            manual.priceOverrideReason == "Price match" && manual.priceOverrideUserId == prefix + "_HOLDER"
            same.error == "" && kept.priceOverrideReason == "Price match" && kept.itemDescription == "renamed"
            stale.error.includes("REVISION_CHANGED")
            calculated.error == "" &&
                toDecimal(back.unitAmount).toNumber() == 7 &&
                back.isModifiedPrice == "N" &&
                back.priceOverrideReason == null
            back.priceSource != "manual" && back.priceSource != null && toDecimal(back.calculatedUnitAmount ?? 0).toNumber() == 7
        }
    }
)
