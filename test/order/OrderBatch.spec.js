// The generic order batch (OrderServices.apply#OrderBatch, mr-marble plan/MR-Upgrade.md §6.14) and an order line's price
// provenance (update#OrderItem). The batch acts on each order part chosen on its own, with a result for each: a status it
// does not start from, another organization's order (answered as missing), a stale revision and a sales order's Send are
// refused by name while the rest go on; a purchase order's Send emails its supplier (send#PurchaseOrder), and one with no address
// stays Approved; the edit permission of an operation is checked (a holder of SALES_ORDER_EDIT closes, a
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
const capture = ec.factory.getTool("MailCapture")

const call = (name, parameters) => ec.service.sync().name(name).parameters(parameters).disableAuthz().call() || {}
// a call as a user in its own transaction, with the error it gave ("" when none)
// a call as the user, or as the system (a job, an award) with none
function as(username, service, parameters) {
    if (username) login(username)
    else logout()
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
function email(partyId, infoString) {
    const {contactMechId} = call("create#mantle.party.contact.ContactMech", {
        contactMechTypeEnumId: "CmtEmailAddress",
        infoString
    })
    call("create#mantle.party.contact.PartyContactMech", {
        partyId,
        contactMechId,
        contactMechPurposeId: "EmailOrder",
        fromDate: since
    })
}
// an order of one part and one line in the status: a sale of the organization, or a purchase from the supplier
function order(orderId, statusId, {vendor = org, purchase = false, from = supplier, noLine = false} = {}) {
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
        vendorPartyId: purchase ? from : vendor,
        customerPartyId: purchase ? org : customer
    })
    if (!noLine)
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
    poSilent: prefix + "_PO_SILENT",
    close: prefix + "_CLOSE",
    open: prefix + "_OPEN",
    two: prefix + "_TWO",
    poDraft: prefix + "_PO_DRAFT"
}
const statusOf = orderId =>
    ec.entity.find("mantle.order.OrderPart").condition({orderId, orderPartSeqId: "01"}).disableAuthz().one().statusId
const itemOf = orderId => ec.entity.find("mantle.order.OrderItem").condition({orderId, orderItemSeqId: "01"}).disableAuthz().one()
const resultOf = (out, orderId) => Array.from(out.results || []).find(row => row.orderId === orderId) || {}
let holder, reader, salesOnly, purchasingOnly

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        party(org, "OrgInternal")
        party(otherOrg, "OrgInternal")
        party(customer, "Customer")
        party(supplier, "Supplier")
        // a supplier with no address beside the one the purchase order is emailed to
        party(prefix + "_SILENT", "Supplier")
        email(org, "buying@order-batch.example.com")
        email(supplier, "orders@order-batch.example.com")
        capture.enable()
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
        salesOnly = user(prefix + "_SALES", ["SALES_ORDER_EDIT"])
        purchasingOnly = user(prefix + "_PURCH", ["PURCHASE_ORDER_EDIT"])
        order(ORDERS.placed, "OrderPlaced")
        order(ORDERS.done, "OrderCompleted")
        order(ORDERS.other, "OrderPlaced", {vendor: otherOrg})
        order(ORDERS.held, "OrderPlaced")
        order(ORDERS.po, "OrderApproved", {purchase: true})
        order(ORDERS.poSilent, "OrderApproved", {purchase: true, from: prefix + "_SILENT"})
        order(ORDERS.close, "OrderApproved")
        order(ORDERS.open, "OrderOpen")
        order(ORDERS.poDraft, "OrderOpen", {purchase: true, noLine: true})
        // an order of two held parts: a Manual reason on each, and a Credit reason on the first
        order(ORDERS.two, "OrderHold")
        call("create#mantle.order.OrderPart", {
            orderId: ORDERS.two,
            orderPartSeqId: "02",
            statusId: "OrderHold",
            vendorPartyId: org,
            customerPartyId: customer
        })
        for (const [id, part, type] of [
            ["M1", "01", "OhtManual"],
            ["M2", "02", "OhtManual"],
            ["C1", "01", "OhtCredit"]
        ])
            call("create#mantle.order.OrderHoldReason", {
                orderHoldReasonId: prefix + "_" + id,
                orderId: ORDERS.two,
                orderPartSeqId: part,
                holdTypeEnumId: type,
                holdComment: "spec " + id,
                returnStatusId: "OrderPlaced",
                placedDate: ec.user.nowTimestamp
            })
    },
    cleanupSpec() {
        capture.reset()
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
        capture.clear()
        const send = as(holder, "mantle.order.OrderServices.apply#OrderBatch", {
            operation: "send",
            orderKeys: [ORDERS.po, ORDERS.close, ORDERS.poSilent],
            operationKey: prefix + "-send-1"
        })
        // the same on the order itself, its reason said once
        const direct = as(holder, "mantle.order.OrderServices.apply#OrderBatchItem", {
            operation: "send",
            orderId: ORDERS.poSilent,
            operationKey: prefix + "-send-2"
        })
        return {
            direct,
            mails: capture.count(),
            mail: capture.last(),
            poSilent: statusOf(ORDERS.poSilent),
            approve,
            again,
            send,
            placed: statusOf(ORDERS.placed),
            other: statusOf(ORDERS.other),
            po: statusOf(ORDERS.po)
        }
    },
    then({direct, mails, mail, poSilent, approve, again, send, placed, other, po}) {
        approve.error == "" && approve.successCount == 1
        resultOf(approve, ORDERS.placed).ok == true && resultOf(approve, ORDERS.placed).outcome == "approved"
        resultOf(approve, ORDERS.done).reasonCode == "STATUS_INVALID" &&
            resultOf(approve, ORDERS.done).message == "it is Completed"
        resultOf(approve, ORDERS.other).reasonCode == "ORDER_UNAVAILABLE"
        resultOf(approve, ORDERS.held).reasonCode == "REVISION_CHANGED"
        placed == "OrderApproved" && other == "OrderPlaced"
        again.alreadyApplied == true && again.successCount == 1
        // Send is the order emailed, its PDF attached, then Sent; with no address to send to it stays Approved
        resultOf(send, ORDERS.po).ok == true && po == "OrderSent"
        resultOf(send, ORDERS.po).message == "to orders@order-batch.example.com"
        mails == 1 && JSON.stringify(mail).includes("orders@order-batch.example.com")
        resultOf(send, ORDERS.poSilent).reasonCode == "RECIPIENT_REQUIRED" && poSilent == "OrderApproved"
        direct.error.split("RECIPIENT_REQUIRED").length == 2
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

feature(
    "a Credit hold is no person's; a part's release leaves the other holds, and a hold of the whole order keeps a part from its place",
    {
        when() {
            const batch = as(reader, "mantle.order.OrderServices.apply#OrderBatch", {
                operation: "hold",
                orderKeys: [ORDERS.placed],
                holdTypeEnumId: "OhtCredit",
                holdComment: "spec credit",
                operationKey: prefix + "-credit-batch"
            })
            const direct = as(reader, "mantle.order.OrderServices.apply#OrderBatchItem", {
                operation: "hold",
                orderId: ORDERS.placed,
                holdTypeEnumId: "OhtPayment",
                holdComment: "spec payment"
            })
            const creditReasons = ec.entity
                .find("mantle.order.OrderHoldReason")
                .condition({orderId: ORDERS.placed})
                .disableAuthz()
                .count()
            const release = as(holder, "mantle.order.OrderServices.apply#OrderBatch", {
                operation: "release",
                orderKeys: [ORDERS.two + ":01"],
                releaseComment: "spec release of part 01",
                operationKey: prefix + "-release-part"
            })
            const released = id =>
                !!ec.entity
                    .find("mantle.order.OrderHoldReason")
                    .condition({orderHoldReasonId: prefix + "_" + id})
                    .disableAuthz()
                    .one().releasedDate
            const place = as(holder, "mantle.order.OrderServices.apply#OrderBatch", {
                operation: "place",
                orderKeys: [ORDERS.poDraft],
                operationKey: prefix + "-place-po"
            })
            const reasons = {m1: released("M1"), m2: released("M2"), c1: released("C1")}
            // part 02 with no hold of its own left, but one of the whole order
            ec.entity
                .find("mantle.order.OrderHoldReason")
                .condition({orderHoldReasonId: prefix + "_M2"})
                .updateAll({releasedDate: ec.user.nowTimestamp})
            call("create#mantle.order.OrderHoldReason", {
                orderId: ORDERS.two,
                holdTypeEnumId: "OhtChange",
                returnStatusId: "OrderApproved",
                placedDate: ec.user.nowTimestamp
            })
            const placePart = as(holder, "mantle.order.OrderServices.apply#OrderBatch", {
                operation: "place",
                orderKeys: [ORDERS.two + ":02"],
                operationKey: prefix + "-place-held-part"
            })
            return Object.assign({batch, direct, creditReasons, release, place, placePart}, reasons)
        },
        then({batch, direct, creditReasons, release, m1, m2, c1, place, placePart}) {
            batch.error.includes("HOLD_TYPE_INVALID") && direct.error.includes("HOLD_TYPE_INVALID") && creditReasons == 0
            resultOf(release, ORDERS.two).ok == true && resultOf(release, ORDERS.two).message.includes("Credit")
            m1 && !m2 && !c1
            // a draft purchase order is placed through place#PurchaseOrder, which refuses one with no line
            resultOf(place, ORDERS.poDraft).reasonCode == "ORDER_EMPTY"
            resultOf(placePart, ORDERS.two).reasonCode == "ORDER_HOLD_OPEN"
        }
    }
)

feature("a price the system gives with its own source keeps that source and names no person", {
    when() {
        const out = as(null, "mantle.order.OrderServices.update#OrderItem", {
            orderId: ORDERS.open,
            orderItemSeqId: "01",
            unitAmount: 6,
            priceSource: "award",
            requireInventory: false
        })
        return {out, item: itemOf(ORDERS.open)}
    },
    then({out, item}) {
        out.error == "" && toDecimal(item.unitAmount).toNumber() == 6
        item.priceSource == "award" && item.isModifiedPrice == "Y" && item.priceOverrideUserId == null
    }
})

feature("a person's edit is manual whatever source it posts, and needs its reason", {
    when() {
        const update = parameters =>
            as(
                holder,
                "mantle.order.OrderServices.update#OrderItem",
                Object.assign(
                    {orderId: ORDERS.open, orderItemSeqId: "01", requireInventory: false, requirePriceReason: true},
                    parameters
                )
            )
        const noReason = update({unitAmount: 8, priceSource: "store-price"})
        const posted = update({unitAmount: 8, priceSource: "store-price", priceOverrideReason: "spec posted source"})
        return {noReason, posted, item: itemOf(ORDERS.open)}
    },
    then({noReason, posted, item}) {
        noReason.error.includes("PRICE_REASON_REQUIRED")
        posted.error == "" && item.priceSource == "manual" && item.priceOverrideUserId == prefix + "_HOLDER"
        item.priceOverrideReason == "spec posted source"
    }
})

feature("an intercompany edit needs the permission of the organization the caller represents", {
    when() {
        const orderId = prefix + "_INTER"
        call("create#mantle.order.OrderHeader", {orderId, statusId: "OrderOpen", currencyUomId: "USD"})
        call("create#mantle.order.OrderPart", {
            orderId, orderPartSeqId: "01", statusId: "OrderOpen", vendorPartyId: otherOrg, customerPartyId: org
        })
        const part = ec.entity.find("mantle.order.OrderPart").condition({orderId, orderPartSeqId: "01"}).one()
        const close = name => as(name, "mantle.order.OrderServices.apply#OrderBatchItem", {orderId, operation: "close"})
        const wrong = close(salesOnly)
        const right = close(purchasingOnly)
        return {part, wrong, right}
    },
    then({part, wrong, right}) {
        part.organizationPartyId == otherOrg && part.buyerOrganizationPartyId == org
        wrong.error.includes("PERMISSION_DENIED")
        right.error == "" && right.statusId == "OrderCancelled"
    }
})

feature("the base of a recurring order is kept by its own verbs, and the batch releases a hold of one", {
    when() {
        const orderId = prefix + "_BASE"
        ec.artifactExecution.disableAuthz()
        order(orderId, "OrderApproved")
        call("update#mantle.order.OrderHeader", {orderId, orderPurposeEnumId: "OrpRecurringTemplate"})
        ec.artifactExecution.enableAuthz()
        const closed = as(holder, "mantle.order.OrderServices.apply#OrderBatch", {
            operation: "close",
            orderKeys: [orderId],
            operationKey: prefix + "-base-close"
        })
        const release = as(holder, "mantle.order.OrderServices.apply#OrderBatch", {
            operation: "release",
            releaseComment: "spec",
            orderKeys: [orderId],
            operationKey: prefix + "-base-release"
        })
        return {closed: resultOf(closed, orderId), release: resultOf(release, orderId), status: statusOf(orderId)}
    },
    then({closed, release, status}) {
        closed.reasonCode == "RECURRING_BASE" && closed.message.includes("Schedule, Pause or End")
        status == "OrderApproved"
        // it is on no hold
        release.reasonCode == "STATUS_INVALID"
    }
})
