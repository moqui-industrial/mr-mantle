// An order's notes and its parts' other parties (OrderServices create#, update#, delete#OrderNote, add# and
// remove#OrderPartParty; mr-marble plan/MR-Upgrade.md §11, round 2), checked as the order verbs are: a holder of the edit
// permission of the order's direction writes them, a user without it is refused, and another organization's order answers
// as a missing one; a note is changed and removed by its author only, and an empty one is refused; a party is added to a
// part once and removed while it is there.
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
// a user of the organization holding the permissions
function user(partyId, permissions) {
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
        toPartyId: org,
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
    Array.from(ec.entity.find("mantle.order.OrderNote").condition("orderId", orderId).disableAuthz().list())
const partyRow = orderId =>
    ec.entity
        .find("mantle.order.OrderPartParty")
        .condition({orderId, orderPartSeqId: "01", partyId: contact, roleTypeId: "CustomerPlacing"})
        .disableAuthz()
        .one()
let seller, colleague, buyer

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
        colleague = user(prefix + "_COLLEAGUE", ["SALES_ORDER_EDIT"])
        buyer = user(prefix + "_BUYER", ["PURCHASE_ORDER_EDIT"])
        order(SALE, org, customer)
        order(PURCHASE, supplier, org)
        order(OTHER, otherOrg, customer)
    }
})

feature("a note is written by a holder of the order's edit permission and changed or removed by its author only", {
    when() {
        const written = as(seller, S + "create#OrderNote", {orderId: SALE, noteText: "ONOTE call before shipping"})
        const empty = as(seller, S + "create#OrderNote", {orderId: SALE, noteText: " "})
        const noPermission = as(buyer, S + "create#OrderNote", {orderId: SALE, noteText: "ONOTE buyer"})
        const otherOrder = as(seller, S + "create#OrderNote", {orderId: OTHER, noteText: "ONOTE other"})
        const noteDate = notesOf(SALE)[0]?.noteDate
        const notAuthor = as(colleague, S + "update#OrderNote", {orderId: SALE, noteDate, noteText: "ONOTE changed by another"})
        const changed = as(seller, S + "update#OrderNote", {orderId: SALE, noteDate, noteText: "ONOTE call on Monday"})
        const afterChange = notesOf(SALE).map(row => row.noteText)
        const notAuthorDelete = as(colleague, S + "delete#OrderNote", {orderId: SALE, noteDate})
        const deleted = as(seller, S + "delete#OrderNote", {orderId: SALE, noteDate})
        return {written, empty, noPermission, otherOrder, notAuthor, changed, afterChange, notAuthorDelete, deleted}
    },
    then({written, empty, noPermission, otherOrder, notAuthor, changed, afterChange, notAuthorDelete, deleted}) {
        written.error == "" && written.noteDate != null
        empty.error.includes("NOTE_REQUIRED")
        noPermission.error.includes("PERMISSION_DENIED")
        otherOrder.error.includes("ORDER_UNAVAILABLE") && notesOf(OTHER).length == 0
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
        return {added, again, wrongSide, otherOrder, noRole, present, removed, removedAgain, after: partyRow(PURCHASE)}
    },
    then({added, again, wrongSide, otherOrder, noRole, present, removed, removedAgain, after}) {
        added.error == "" && added.alreadyAdded == false && present
        again.error == "" && again.alreadyAdded == true
        wrongSide.error.includes("PERMISSION_DENIED")
        otherOrder.error.includes("ORDER_UNAVAILABLE") && partyRow(OTHER) == null
        noRole.error.includes("ROLE_INVALID")
        removed.error == "" && after == null
        removedAgain.error.includes("PARTY_ROLE_UNAVAILABLE")
    }
})
