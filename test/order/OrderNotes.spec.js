// An order's notes and its parts' other parties (OrderServices create#, update#, delete#OrderNote, add# and
// remove#OrderPartParty; mr-marble plan/MR-Upgrade.md §11, round 2): a note is written by anyone of the order's organization
// (another organization's order, and a user of another organization, answered as a missing order), changed and removed by
// its author or a holder of RECORD_NOTE_ADMIN, and an empty one is refused; a party is added to a part once by a holder of
// the edit permission of the part's direction (the other direction's holder refused) and removed while it is there. An order
// is approved by an approver of its organization, and another organization's is answered as missing (approve#Order, which
// Assist's order_approve tool calls; mr-moqui plans/archive/Big-Reviews1.md B-4). A person releases a Credit hold only through its
// owner (release#CreditHold), never release#OrderHold, a Payment hold only of their organization, and release#PersonOrderHold
// (Assist's order_release_hold) only a Manual, Change or Purchase hold.
// Standalone: spec-local organizations, users and orders.
const prefix = "ONOTE"
const org = prefix + "_ORG"
const otherOrg = prefix + "_ORG2"
const customer = prefix + "_CUST"
const supplier = prefix + "_SUPP"
const contact = prefix + "_CONTACT"
const SALE = prefix + "_SO"
const PURCHASE = prefix + "_PO"
const OTHER = prefix + "_OTHER"
const APPROVE = prefix + "_APPROVE"
const HELD = prefix + "_HELD"
const S = "mantle.order.OrderServices."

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
function order(orderId, vendorPartyId, customerPartyId) {
    call("create#mantle.order.OrderHeader", {
        orderId,
        statusId: "OrderPlaced",
        currencyUomId: "USD",
        entryDate: ec.user.nowTimestamp,
        orderRevision: 1
    })
    call("create#mantle.order.OrderPart", {
        orderId,
        orderPartSeqId: "01",
        statusId: "OrderPlaced",
        vendorPartyId,
        customerPartyId
    })
}
const notesOf = orderId =>
    ec.resource.script("component://mr-mantle/service/mantle/order/OrderNotes.js").list(orderId)
const partyRow = orderId =>
    ec.entity
        .find("mantle.order.OrderPartParty")
        .condition({orderId, orderPartSeqId: "01", partyId: contact, roleTypeId: "CustomerPlacing"})
        .disableAuthz()
        .one()
let seller, manager, colleague, buyer, noteAdmin, outsider, approver, releaser

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        party(org, "OrgInternal")
        party(otherOrg, "OrgInternal")
        party(customer, "Customer")
        party(supplier, "Supplier")
        party(contact, null, "PtyPerson")
        seller = user(prefix + "_SELLER", ["SALES_ORDER_EDIT"])
        manager = user(prefix + "_MANAGER", ["SALES_ORDER_EDIT", "SALES_TEAM_VIEW"])
        colleague = user(prefix + "_COLLEAGUE", ["SALES_ORDER_EDIT"])
        buyer = user(prefix + "_BUYER", ["PURCHASE_ORDER_EDIT"])
        noteAdmin = user(prefix + "_NOTEADMIN", ["RECORD_NOTE_ADMIN"])
        outsider = user(prefix + "_OUTSIDER", ["SALES_ORDER_EDIT"], otherOrg)
        approver = user(prefix + "_APPROVER", ["ORDER_APPROVE", "PURCHASE_ORDER_APPROVE"])
        releaser = user(prefix + "_RELEASER", ["ORDER_APPROVE", "CREDIT_HOLD_RELEASE", "PAYMENT_HOLD_RELEASE"])
        order(SALE, org, customer)
        order(PURCHASE, supplier, org)
        order(OTHER, otherOrg, customer)
        order(APPROVE, org, customer)
    }
})

feature("a note is written by anyone of the order's organization and changed or removed by its author or a note admin", {
    when() {
        const written = as(seller, S + "create#OrderNote", {orderId: SALE, noteText: "ONOTE call before shipping"})
        const empty = as(seller, S + "create#OrderNote", {orderId: SALE, noteText: " "})
        const otherOrder = as(seller, S + "create#OrderNote", {orderId: OTHER, noteText: "ONOTE other"})
        const outsiderNote = as(outsider, S + "create#OrderNote", {orderId: SALE, noteText: "ONOTE outsider"})
        const stored = notesOf(SALE)[0]
        const communicationEventId = stored?.communicationEventId
        // a colleague of another side writes a note of their own; a note admin changes it
        const buyerNote = as(buyer, S + "create#OrderNote", {orderId: SALE, noteText: "ONOTE buyer"})
        const adminChange = as(noteAdmin, S + "update#OrderNote", {
            orderId: SALE,
            communicationEventId: buyerNote.communicationEventId,
            noteText: "ONOTE buyer, corrected"
        })
        const buyerText = notesOf(SALE).find(row => row.userId === prefix + "_BUYER")?.noteText
        as(noteAdmin, S + "delete#OrderNote", {orderId: SALE, communicationEventId: buyerNote.communicationEventId})
        const notAuthor = as(colleague, S + "update#OrderNote", {orderId: SALE, communicationEventId, noteText: "ONOTE changed by another"})
        const changed = as(seller, S + "update#OrderNote", {orderId: SALE, communicationEventId, noteText: "ONOTE call on Monday"})
        const afterChange = notesOf(SALE).map(row => row.noteText)
        const notAuthorDelete = as(colleague, S + "delete#OrderNote", {orderId: SALE, communicationEventId})
        const deleted = as(seller, S + "delete#OrderNote", {orderId: SALE, communicationEventId})
        return {
            written,
            stored,
            empty,
            otherOrder,
            outsiderNote,
            buyerNote,
            adminChange,
            buyerText,
            notAuthor,
            changed,
            afterChange,
            notAuthorDelete,
            deleted
        }
    },
    then({
        written,
        stored,
        empty,
        otherOrder,
        outsiderNote,
        buyerNote,
        adminChange,
        buyerText,
        notAuthor,
        changed,
        afterChange,
        notAuthorDelete,
        deleted
    }) {
        written.error == "" && written.communicationEventId != null
        stored.audienceEnumId == "RecInternal"
        empty.error.includes("NOTE_REQUIRED")
        otherOrder.error.includes("ORDER_UNAVAILABLE") && notesOf(OTHER).length == 0
        outsiderNote.error.includes("ORDER_UNAVAILABLE")
        buyerNote.error == "" && adminChange.error == "" && buyerText == "ONOTE buyer, corrected"
        notAuthor.error.includes("NOTE_UNAVAILABLE")
        changed.error == "" && afterChange.length == 1 && afterChange[0] == "ONOTE call on Monday"
        notAuthorDelete.error.includes("NOTE_UNAVAILABLE")
        deleted.error == "" && notesOf(SALE).length == 0
    }
})

feature("a party is added to an order part once by a holder of its direction's permission, and removed", {
    when() {
        const key = {orderPartSeqId: "01", partyId: contact, roleTypeId: "CustomerPlacing"}
        const added = as(buyer, S + "add#OrderPartParty", Object.assign({orderId: PURCHASE}, key))
        const again = as(buyer, S + "add#OrderPartParty", Object.assign({orderId: PURCHASE}, key))
        const wrongSide = as(
            seller,
            S + "add#OrderPartParty",
            Object.assign({orderId: PURCHASE}, key, {roleTypeId: "CustomerEndUser"})
        )
        const otherOrder = as(seller, S + "add#OrderPartParty", Object.assign({orderId: OTHER}, key))
        const noRole = as(buyer, S + "add#OrderPartParty", Object.assign({orderId: PURCHASE}, key, {roleTypeId: "NO_SUCH_ROLE"}))
        const present = partyRow(PURCHASE) != null
        const removed = as(buyer, S + "remove#OrderPartParty", Object.assign({orderId: PURCHASE}, key))
        const removedAgain = as(buyer, S + "remove#OrderPartParty", Object.assign({orderId: PURCHASE}, key))
        // who looks after a sale is said by who sees the organization's every sale
        const owner = {orderId: SALE, orderPartSeqId: "01", partyId: contact, roleTypeId: "SalesRepresentative"}
        const assigned = [seller, manager].map(username => as(username, S + "add#OrderPartParty", owner).error)
        return {assigned, added, again, wrongSide, otherOrder, noRole, present, removed, removedAgain, after: partyRow(PURCHASE)}
    },
    then({assigned, added, again, wrongSide, otherOrder, noRole, present, removed, removedAgain, after}) {
        assigned[0].includes("PERMISSION_DENIED") && assigned[1] == ""
        added.error == "" && added.alreadyAdded == false && present
        again.error == "" && again.alreadyAdded == true
        wrongSide.error.includes("PERMISSION_DENIED")
        otherOrder.error.includes("ORDER_UNAVAILABLE") && partyRow(OTHER) == null
        noRole.error.includes("ROLE_INVALID")
        removed.error == "" && after == null
        removedAgain.error.includes("PARTY_ROLE_UNAVAILABLE")
    }
})

feature("an order is approved by an approver of its organization, and another organization's is answered as missing", {
    when() {
        const otherOrder = as(approver, S + "approve#Order", {orderId: OTHER})
        const own = as(approver, S + "approve#Order", {orderId: APPROVE})
        const ownStatus = ec.entity.find("mantle.order.OrderHeader").condition("orderId", APPROVE).disableAuthz().one().statusId
        return {otherOrder, own, ownStatus}
    },
    then({otherOrder, own, ownStatus}) {
        otherOrder.error.includes("ORDER_UNAVAILABLE")
        ec.entity.find("mantle.order.OrderHeader").condition("orderId", OTHER).disableAuthz().one().statusId == "OrderPlaced"
        own.error == "" && ownStatus == "OrderApproved"
    }
})

// a held order of the organization (or of the other) with one open reason of each type given: the reasons' ids by type
function heldOrder(orderId, vendorPartyId, types) {
    order(orderId, vendorPartyId, customer)
    call("update#mantle.order.OrderHeader", {orderId, statusId: "OrderHold"})
    call("update#mantle.order.OrderPart", {orderId, orderPartSeqId: "01", statusId: "OrderHold"})
    const ids = {}
    for (const holdTypeEnumId of types)
        ids[holdTypeEnumId] = call("create#mantle.order.OrderHoldReason", {
            orderId,
            holdTypeEnumId,
            holdComment: "spec",
            returnStatusId: "OrderPlaced",
            placedDate: ec.user.nowTimestamp
        }).orderHoldReasonId
    return ids
}

feature("a person releases a Credit hold through its owner only, a Payment hold of their organization, and Assist's release a person's hold", {
    when() {
        const held = heldOrder(HELD, org, ["OhtCredit", "OhtPayment", "OhtManual"])
        const other = heldOrder(HELD + "2", otherOrg, ["OhtPayment"])
        const release = (service, orderHoldReasonId) => as(releaser, S + service, {orderHoldReasonId, releaseComment: "spec release"})
        const open = orderHoldReasonId =>
            ec.entity.find("mantle.order.OrderHoldReason").condition("orderHoldReasonId", orderHoldReasonId).disableAuthz().one()
                .releasedDate == null
        return {
            creditDirect: release("release#OrderHold", held.OhtCredit),
            creditPerson: release("release#PersonOrderHold", held.OhtCredit),
            creditOpen: open(held.OhtCredit),
            paymentPerson: release("release#PersonOrderHold", held.OhtPayment),
            otherPayment: release("release#OrderHold", other.OhtPayment),
            otherOpen: open(other.OhtPayment),
            manual: release("release#PersonOrderHold", held.OhtManual),
            manualOpen: open(held.OhtManual),
            payment: release("release#OrderHold", held.OhtPayment)
        }
    },
    then(r) {
        r.creditDirect.error.includes("HOLD_TYPE_DENIED") && r.creditPerson.error.includes("HOLD_TYPE_DENIED") && r.creditOpen
        r.paymentPerson.error.includes("HOLD_TYPE_DENIED")
        r.otherPayment.error.includes("HOLD_UNAVAILABLE") && r.otherOpen
        r.manual.error == "" && !r.manualOpen && r.manual.stillHeld == true
        r.payment.error == ""
    }
})
