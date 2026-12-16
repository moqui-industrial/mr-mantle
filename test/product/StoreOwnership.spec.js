// Ownership follows the transaction even through generic services and anonymous storefront entry points.
const ownerA = "STOWN_A"
const ownerB = "STOWN_B"
const store = "mantle.product.store.ProductStore"
const cart = "mantle.order.StoreCartAccess"
const checkout = "mantle.order.StoreCheckout"
const fulfillment = "mantle.product.store.StoreItemFulfillment"
const grant = "mantle.product.store.StoreDownloadGrant"
const contract = "mantle.product.subscription.StoreRecurringContract"
const occurrence = "mantle.product.subscription.StoreRenewalOccurrence"
const subscription = "mantle.product.subscription.Subscription"
const review = "mantle.product.ProductReview"
const make = (name, fields) => call("create#" + name, fields)
const one = (name, fields) => ec.entity.find(name).condition(fields).disableAuthz().one()
function refused(name, fields) {
    ec.message.pushErrors()
    try {
        ec.service.sync().name(name).parameters(fields).requireNewTransaction(true).call()
        return ec.message.getErrorsString() || ""
    } catch (e) {
        return String(e.message)
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
spec({
    setupSpec() {
        login("john.doe")
        const was = ec.artifactExecution.disableAuthz()
        try {
            for (const partyId of [ownerA, ownerB]) {
                make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
                make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
                make(store, {productStoreId: partyId, organizationPartyId: partyId})
            }
            make("mantle.order.OrderHeader", {orderId: ownerA, productStoreId: ownerA, statusId: "OrderOpen"})
            make(cart, {storeCartAccessId: ownerA, productStoreId: ownerA})
            make(fulfillment, {storeItemFulfillmentId: ownerA, productStoreId: ownerA})
            make(contract, {storeRecurringContractId: ownerA, productStoreId: ownerA})
        } finally {
            if (!was) ec.artifactExecution.enableAuthz()
        }
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
    }
})

feature("The store owns carts, checkout, reviews, delivery and recurring access through their source records", {
    when() {
        make(checkout, {storeCheckoutId: ownerA, productStoreId: ownerA, storeCartAccessId: ownerA})
        make(grant, {storeDownloadGrantId: ownerA, productStoreId: ownerA, storeItemFulfillmentId: ownerA})
        make(occurrence, {storeRenewalOccurrenceId: ownerA, storeRecurringContractId: ownerA})
        make(subscription, {subscriptionId: ownerA, resourceInstanceId: ownerA})
        make(review, {productReviewId: ownerA, productStoreId: ownerA})
        const owners = [
            [cart, "storeCartAccessId"], [checkout, "storeCheckoutId"], [fulfillment, "storeItemFulfillmentId"], [grant, "storeDownloadGrantId"],
            [contract, "storeRecurringContractId"], [occurrence, "storeRenewalOccurrenceId"], [subscription, "subscriptionId"], [review, "productReviewId"]
        ].map(([name, id]) => one(name, {[id]: ownerA}).organizationPartyId)
        return {owners}
    },
    then(result) {
        result.owners == Array(8).fill(ownerA)
    }
})

feature("Cross-store sources, forged owners and store transfers cannot change transaction scope", {
    when() {
        return {
            order: refused("create#" + cart, {productStoreId: ownerB, orderId: ownerA}),
            cart: refused("create#" + cart, {productStoreId: ownerA, organizationPartyId: ownerB}),
            checkout: refused("create#" + checkout, {productStoreId: ownerB, storeCartAccessId: ownerA}),
            grant: refused("create#" + grant, {productStoreId: ownerB, storeItemFulfillmentId: ownerA}),
            renewal: refused("create#" + occurrence, {storeRecurringContractId: ownerA, organizationPartyId: ownerB}),
            edit: refused("update#" + contract, {storeRecurringContractId: ownerA, organizationPartyId: ownerB}),
            transfer: refused("update#" + store, {productStoreId: ownerA, organizationPartyId: ownerB})
        }
    },
    then(errors) {
        errors.order.includes("ORGANIZATION_MISMATCH")
        errors.cart.includes("ORGANIZATION_MISMATCH")
        errors.checkout.includes("ORGANIZATION_MISMATCH")
        errors.grant.includes("ORGANIZATION_MISMATCH")
        errors.renewal.includes("ORGANIZATION_MISMATCH")
        errors.edit.includes("create-only")
        errors.transfer.includes("STORE_HAS_ORDERS")
        one(store, {productStoreId: ownerA}).organizationPartyId == ownerA
        one(contract, {storeRecurringContractId: ownerA}).organizationPartyId == ownerA
    }
})

feature("A subscription without a trading source retains unknown ownership and cannot match a store", {
    when() {
        make(subscription, {subscriptionId: ownerB})
        const row = one(subscription, {subscriptionId: ownerB})
        const ownership = ec.resource.script("component://mr-mantle/service/mantle/product/StoreOwnership.js")
        return {owner: row.organizationPartyId, granted: ownership.matches(row, one(store, {productStoreId: ownerB}))}
    },
    then(result) {
        !result.owner
        result.granted == false
    }
})
