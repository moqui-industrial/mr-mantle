/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * Shop's prepaid and recurring access (mr-pass impl-shop P7; design-shop §10 Subscriptions, SubscriptionDetail, §10.1,
 * §10.2; SHOP-SUBSCRIPTION, CX-RECURRING, review X5): a store's offers (StoreRecurringOffer), a verified customer's
 * contracts (StoreRecurringContract) and one renewal occurrence per contract and period (StoreRenewalOccurrence), over
 * Mantle's own orders, payments, invoices and Subscription rows.
 *
 * - Buying: begin#SubscriptionPurchase puts the offer's product in the verified account's cart and marks its checkout with
 *   the offer; the checkout (ShopCheckout.js) then needs the buyer's recorded off-session consent for an automatic offer and
 *   keeps the card. The first term is an ordinary order; at its settled fulfillment (ShopFulfillment.js) the contract is
 *   made, its first Subscription activated on the contract's own resource instance, and for an automatic offer the recurring
 *   base cloned from it (RecurringTemplate, copyPayment=false), which never reserves, invoices, emails or counts.
 * - Renewing: create_RecurringOrders hands each Shop base to dispatch#Renewal, and run#Renewals advances occurrences in
 *   flight. The coordinator claims the contract's due period under the contract's lock (unique by contract and period, so
 *   concurrent jobs and retries answer the same occurrence), clones the base with copyPayment=false, and charges only when
 *   the contract records the customer's off-session consent for its method and its organization still takes payments through
 *   the method's gateway (one disabled or ended for it renews nothing): a renewal payment and its attempt (Accounting's
 *   coordinator, purpose shopRenewal), authorize#SinglePayment with the attempt's operation key and the stored-credential
 *   indicators, in a transaction holding only the payment; then place#Order once. Without either there is no charge: the
 *   occurrence waits for the customer (ResolveRenewal). A decline is retried at the offer's days (1, 3 and 7 by default),
 *   one notice per attempt; an unknown outcome is looked up, never charged again under a new key. Access is extended only
 *   by the renewal's settled fulfillment, from the paid boundary when continuous, else from the payment.
 * - Cancelling stops future renewals and keeps the paid term; a renewal in flight must settle first. A refund revokes only
 *   the term it paid for (reconcile#RefundedItem). A merge carries the contract but never its consent.
 * Reads and writes are the authority's own (authorization disabled), after these checks.
 */
// hemp: mr-mantle:process/RenewSubscription
const ownership = ec.resource.script("component://mr-mantle/service/mantle/product/StoreOwnership.js")
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const externalAccess = () => ec.resource.script("component://mr-mantle/service/mantle/party/ExternalAccess.js")
const catalog = () => ec.resource.script("component://mr-mantle/service/mantle/product/ShopCatalog.js")
const carts = () => ec.resource.script("component://mr-mantle/service/mantle/order/ShopCart.js")
const checkouts = () => ec.resource.script("component://mr-mantle/service/mantle/order/ShopCheckout.js")
const attempts = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentAttempts.js")
const paymentScope = () => ec.resource.script("component://mr-mantle/service/mantle/account/PaymentScope.js")
const gatewaySends = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
const settings = () => ec.resource.script("component://mr-mantle/service/mantle/product/StoreCheckout.js")
const admin = () => ec.resource.script("component://mr-mantle/service/mantle/product/StoreAdmin.js")
const publicApps = () => ec.resource.script("component://mr-mantle/service/mantle/public/PublicApps.js")
const cardEntries = () => ec.resource.script("component://mr-mantle/service/mantle/account/CardEntries.js")
const {addressOf} = ec.resource.script("component://mr-mantle/service/mantle/other/WebAddress.js")
const {find, one, oneWith, rows, call, uncheckedCall, ms} = lib
const SUB = "mantle.product.subscription."
const OFFER = SUB + "StoreRecurringOffer"
const CONTRACT = SUB + "StoreRecurringContract"
const OCC = SUB + "StoreRenewalOccurrence"
const SUBSCRIPTION = SUB + "Subscription"
const C = "mantle.order.StoreCheckout"
const P = "mantle.account.payment.Payment"
const ORDER = "mantle.order.OrderHeader"
const SERVICES = "mantle.product.ShopSubscriptionServices."

// ===== tables =====
// Bounds: the default retry days after a failed renewal charge, contracts and history rows a page shows, occurrences a job
// run takes, how often a page may look a pending renewal payment up.
const limits = {retryDays: [1, 3, 7], contracts: 100, history: 36, batch: 100, lookupEveryMs: 60000, steps: 8}
const renewableStates = ["ScsActive", "ScsPastDue"]
const doneStates = ["SrsActivated", "SrsFailed", "SrsCancelled"]
const retryStates = ["SrsRetry", "SrsActionRequired"]
const unitNames = {
    TF_day: ["day", "days"],
    TF_wk: ["week", "weeks"],
    TF_mon: ["month", "months"],
    TF_yr: ["year", "years"],
    TF_hr: ["hour", "hours"]
}
const stateTexts = {
    ScsActive: "Renews automatically",
    ScsPastDue: "Renewal payment due",
    ScsCancelled: "Renewal cancelled",
    ScsEnded: "Ended",
    ScsPrepaid: "Prepaid"
}

// ===== values =====
const {
    text,
    dec,
    enumText,
    statusText,
    nowMillis: nowMs
} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const yes = value => value === true || value === "true" || value === "Y" || value === "on"
function refuse(kind, code, message, field) {
    const error = new Error(code + ": " + message)
    error.moquiErrorKind = kind
    if (field) error.moquiField = field
    throw error
}
const notAvailable = () => refuse("NotFound", "NOT_AVAILABLE", "This subscription is not available")
const invalid = (field, message) => refuse("Unprocessable", "VALUE_INVALID", message, field)
const money = (amount, currencyUomId) => catalog().money(amount, currencyUomId)
const firstLine = value =>
    String(value || "")
        .split("\n")[0]
        .replace(/^(?:Error: )+/, "")
        .slice(0, 255)
const productName = productId => one("mantle.product.Product", {productId})?.productName || productId
// A step in a transaction of its own: {result} or {error}.
function step(name, input) {
    ec.message.pushErrors()
    try {
        const out =
            ec.service
                .sync()
                .name(SERVICES + "run#RenewalStep")
                .parameters({input: Object.assign({step: name}, input)})
                .disableAuthz()
                .requireNewTransaction(true)
                .call() || {}
        if (ec.message.hasError()) return {error: ec.message.getErrorsString()}
        return {result: out.result || {}}
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}

// ===== terms and offers =====
// The product's term (its ProductSubscriptionResource in effect): the resource, the length and unit a purchase grants.
function termOf(productId, subscriptionResourceId) {
    const found = rows(SUB + "ProductSubscriptionResource", {productId})
        .filter(row => lib.active(row) && (!subscriptionResourceId || row.subscriptionResourceId === subscriptionResourceId))
        .sort((a, b) => (ms(b.fromDate) ?? 0) - (ms(a.fromDate) ?? 0))
    return found[0] || null
}
function termText(term) {
    if (!term) return ""
    const count = Number(term.availableTime || 1)
    const names = unitNames[term.availableTimeUomId || "TF_mon"] || [term.availableTimeUomId, term.availableTimeUomId]
    return count === 1 ? names[0] : count + " " + names[1]
}
const currentOffers = productStoreId =>
    rows(OFFER, {productStoreId})
        .filter(row => lib.active(row))
        .sort((a, b) => String(a.storeRecurringOfferId).localeCompare(String(b.storeRecurringOfferId)))
function offerView(offer) {
    const term = termOf(offer.productId, offer.subscriptionResourceId)
    return {
        offerId: offer.storeRecurringOfferId,
        name: offer.offerName || productName(offer.productId),
        productName: productName(offer.productId),
        price: money(offer.priceAmount, offer.currencyUomId),
        termText: termText(term),
        autoRenew: offer.autoRenew === "Y",
        termsVersion: offer.termsVersion || ""
    }
}
const retryDaysOf = offer => {
    const days = text(offer?.retryDays)
        .split(",")
        .map(value => Number(value.trim()))
        .filter(value => Number.isInteger(value) && value > 0)
    return days.length ? days : limits.retryDays
}
// Whether an organization takes new payments through a gateway: not one disabled or ended for it (PaymentScope.js).
const takesPayments = (organizationPartyId, paymentGatewayConfigId) =>
    !!paymentGatewayConfigId && paymentScope().usesGateway(organizationPartyId, paymentGatewayConfigId)
// What a store's gateways allow (StoreCheckout.js gatewayCapabilities): the configs whose capabilities include offSession, of
// those its organization takes payments through.
function offSessionGateways(productStoreId) {
    const out = []
    const organizationPartyId = one("mantle.product.store.ProductStore", {productStoreId})?.organizationPartyId
    for (const row of rows("mantle.product.store.ProductStorePaymentGateway", {productStoreId})) {
        const config = one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: row.paymentGatewayConfigId})
        const of = config ? settings().gatewayCapabilities[config.paymentGatewayTypeEnumId] : null
        if (of && of(config).offSession && takesPayments(organizationPartyId, config.paymentGatewayConfigId))
            out.push(config.paymentGatewayConfigId)
    }
    return out
}
function gatewayOffSession(paymentGatewayConfigId) {
    const config = paymentGatewayConfigId ? one("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId}) : null
    const of = config ? settings().gatewayCapabilities[config.paymentGatewayTypeEnumId] : null
    return !!(of && of(config).offSession)
}

// store#RecurringOffer (COMMERCE_STORE_EDIT, the store's scope; Commerce P12 builds its RecurringPolicy editor): a new
// offer, a changed one (the old row ended and a new one started, so contracts keep what they accepted), or one ended. An
// automatic offer needs a store gateway with off-session charges (OFF_SESSION_UNAVAILABLE). Then each Shop site of the store
// gets its subscription address (subscriptionAddresses). {offerId}.
function storeRecurringOffer(p) {
    const s = admin().scope("edit")
    const store = admin().storeOf(s, text(p.productStoreId))
    let current = null
    if (text(p.offerId)) {
        current = find(OFFER, {storeRecurringOfferId: text(p.offerId)})
            .forUpdate(true)
            .one()
        if (!current || current.productStoreId !== store.productStoreId) notAvailable()
        if (p.expectedRevision != null && text(p.expectedRevision) !== String(current.revision || 1))
            refuse("Conflict", "STALE_REVISION", "The offer changed. Reload it and try again")
    }
    const end = () => {
        if (current && lib.active(current)) call("update#" + OFFER, {storeRecurringOfferId: current.storeRecurringOfferId, thruDate: ec.user.nowTimestamp})
    }
    if (yes(p.ended)) {
        if (!current) notAvailable()
        end()
        subscriptionAddresses(store.productStoreId)
        return {offerId: current.storeRecurringOfferId}
    }
    const productId = text(p.productId) || current?.productId
    const term = productId ? termOf(productId, text(p.subscriptionResourceId) || current?.subscriptionResourceId) : null
    if (!term) invalid("productId", "Choose a product that grants paid access")
    const priceAmount = dec(p.priceAmount ?? current?.priceAmount)
    if (priceAmount.compare(0) <= 0) invalid("priceAmount", "Give the offer's price")
    const autoRenew = p.autoRenew == null ? current?.autoRenew || "Y" : yes(p.autoRenew) ? "Y" : "N"
    if (autoRenew === "Y" && !offSessionGateways(store.productStoreId).length)
        refuse(
            "Unprocessable",
            "OFF_SESSION_UNAVAILABLE",
            "The store's payment gateway cannot charge a kept card for renewals; offer a prepaid term instead"
        )
    const retryDays = text(p.retryDays ?? current?.retryDays) || limits.retryDays.join(",")
    const days = retryDays.split(",").map(value => Number(value.trim()))
    if (days.some(day => !Number.isInteger(day) || day < 1 || day > 60) || days.some((day, i) => i > 0 && day <= days[i - 1]))
        invalid("retryDays", "Retry days are whole days in order, such as 1,3,7")
    end()
    const created = call("create#" + OFFER, {
        productStoreId: store.productStoreId,
        productId,
        subscriptionResourceId: term.subscriptionResourceId,
        offerName: text(p.offerName ?? current?.offerName) || null,
        priceAmount,
        currencyUomId: text(p.currencyUomId) || current?.currencyUomId || store.defaultCurrencyUomId,
        autoRenew,
        termsVersion: text(p.termsVersion ?? current?.termsVersion) || "1",
        retryDays,
        fromDate: p.fromDate || ec.user.nowTimestamp,
        thruDate: p.thruDate || null,
        revision: current ? Number(current.revision || 1) + 1 : 1,
        changedByUserId: ec.user.userId,
        createdDate: ec.user.nowTimestamp
    })
    subscriptionAddresses(store.productStoreId)
    return {offerId: created.storeRecurringOfferId}
}
// PublicSite.subscriptionUrl of each site with an enabled Shop mount of the store (design-shop §4.3): Shop's Subscriptions
// page while the store has a current offer, cleared when none remains; an outside address a site owner entered is never
// replaced or cleared.
function subscriptionAddresses(productStoreId) {
    const offered = currentOffers(productStoreId).length > 0
    for (const mount of admin().shopMounts([productStoreId])[productStoreId] || []) {
        if (mount.disabled === "Y") continue
        try {
            const site = one("mantle.public.PublicSite", {siteId: mount.siteId})
            const ours = publicApps().pageUrl(mount.siteId, "shop", "/Subscriptions")
            if (!site || !ours) continue
            const kept = text(site.subscriptionUrl)
            if (kept && !shopAddress(mount, kept)) continue
            const wanted = offered ? ours : null
            // the store may sell on a site of another organization
            if ((kept || null) !== wanted)
                uncheckedCall("update#mantle.public.PublicSite", {siteId: site.siteId, subscriptionUrl: wanted})
        } catch (error) {
            ec.message.clearErrors()
            ec.logger.error("Subscription address of site " + mount.siteId + " not kept: " + firstLine(error.message))
        }
    }
}
// Whether an address is the Shop mount's own Subscriptions page (absolute on a host of the site, or the mount's path).
function shopAddress(mount, address) {
    const base = mount.pathPrefix === "/" ? "" : mount.pathPrefix
    const path = base + "/Subscriptions"
    if (address === path) return true
    const found = addressOf(address)
    return found?.tail === path && !!oneWith("mantle.public.PublicSiteHost", {hostname: found.authority}, {siteId: mount.siteId})
}
// The readiness of a store that offers subscriptions (StoreAdmin.js's subscriptions check): an automatic offer needs a gateway
// with off-session charges, and each Shop site's subscription address should be Shop's page (an outside one is named). No
// offer: no finding.
function readiness(store) {
    const offers = currentOffers(store.productStoreId)
    if (!offers.length) return null
    const problems = []
    if (offers.some(offer => offer.autoRenew === "Y") && !offSessionGateways(store.productStoreId).length)
        problems.push("no payment gateway charges a kept card for renewals")
    for (const mount of admin().shopMounts([store.productStoreId])[store.productStoreId] || []) {
        if (mount.disabled === "Y") continue
        const site = one("mantle.public.PublicSite", {siteId: mount.siteId})
        const kept = text(site?.subscriptionUrl)
        if (!kept) problems.push(mount.siteId + " has no subscription address")
        else if (!shopAddress(mount, kept)) problems.push(mount.siteId + "'s subscription address is outside Shop")
    }
    return problems.length
        ? {ready: false, message: "Subscriptions: " + problems.join("; ")}
        : {ready: true, message: "Subscriptions renew and are managed in Shop"}
}

// ===== who =====
// A signed-in verified account in the site's store (the self relationship): subscriptions need a stable owner.
function reach(p) {
    const shop = catalog().shopOf(p)
    const partyId = ec.user.userAccount?.partyId || null
    if (!partyId || !externalAccess().selfOf(partyId))
        refuse("AuthenticationRequired", "SIGN_IN_REQUIRED", "Sign in with a verified email address to manage subscriptions")
    return {shop, partyId}
}
function contractReached(reached, contractId, forUpdate = false) {
    const row = text(contractId)
        ? find(CONTRACT, {storeRecurringContractId: text(contractId)})
              .forUpdate(forUpdate)
              .one()
        : null
    if (!ownership.matches(row, reached.shop.store) || row.customerPartyId !== reached.partyId) notAvailable()
    return row
}
function checkRevision(contract, expected) {
    if (expected == null || text(expected) === "")
        refuse("Unprocessable", "VALUE_INVALID", "Reload the subscription and try again", "expectedRevision")
    if (text(expected) !== String(contract.revision || 1))
        refuse("Conflict", "STALE_REVISION", "The subscription changed. Review it and try again")
}

// ===== the views =====
function subscriptionsOf(contractId) {
    const contract = one(CONTRACT, {storeRecurringContractId: contractId})
    if (!contract?.organizationPartyId) return []
    return rows(SUBSCRIPTION, {resourceInstanceId: contractId, organizationPartyId: contract.organizationPartyId}).sort((a, b) => (ms(a.fromDate) ?? 0) - (ms(b.fromDate) ?? 0))
}
const accessActive = sub =>
    !sub.accessRevokedDate && lib.active(sub)
// Billing and access apart (design-shop §10): a cancelled renewal still has access until the paid term ends.
function summary(contract) {
    const subs = subscriptionsOf(contract.storeRecurringContractId)
    const accessUntil = subs
        .filter(sub => !sub.accessRevokedDate)
        .reduce((latest, sub) => Math.max(latest, ms(sub.thruDate) ?? 0), 0)
    const hasAccess = subs.some(accessActive)
    const waiting = rows(OCC, {storeRecurringContractId: contract.storeRecurringContractId, organizationPartyId: contract.organizationPartyId}).find(row => reopenable(contract, row))
    const offer = contract.storeRecurringOfferId ? one(OFFER, {storeRecurringOfferId: contract.storeRecurringOfferId}) : null
    const term = termOf(contract.productId, contract.subscriptionResourceId)
    const renews = contract.autoRenew === "Y" && renewableStates.includes(contract.statusId)
    return {
        contractId: contract.storeRecurringContractId,
        revision: String(contract.revision || 1),
        name: offer?.offerName || productName(contract.productId),
        productName: productName(contract.productId),
        price: money(contract.priceAmount ?? 0, contract.currencyUomId),
        termText: termText(term),
        autoRenew: contract.autoRenew === "Y",
        billingState: contract.statusId,
        billingText: stateTexts[contract.statusId] || statusText(contract.statusId),
        accessText: hasAccess
            ? "Access until " + lib.dateText(accessUntil)
            : accessUntil > nowMs()
              ? "Access from " + lib.dateText(subs.find(sub => !sub.accessRevokedDate && ms(sub.fromDate) > nowMs())?.fromDate)
              : "No access now",
        hasAccess,
        paidThroughText: lib.dateText(contract.paidThroughDate),
        nextRenewalText: renews ? lib.dateText(contract.nextRenewalDate) : "",
        nextAmount: renews ? money(contract.priceAmount ?? 0, contract.currencyUomId) : null,
        cancelAtText: contract.cancelAtDate ? lib.dateText(contract.cancelAtDate) : "",
        actionNeeded: !!waiting || (renews && !!chargeRefusal(contract)),
        // the card is of a gateway the store charges no more: another card is needed, not another try
        cardStopped: renews && chargeRefusal(contract)?.failureCode === GATEWAY_STOPPED,
        canCancel: renews,
        canRenewPrepaid: contract.autoRenew !== "Y" && !!renewOffer(contract)
    }
}
// get#Subscriptions (SubscriptionList): the account's contracts in this store, newest first, and the offers it can buy.
function getSubscriptions(p) {
    const reached = reach(p)
    const contracts = Array.from(
        find(CONTRACT, {customerPartyId: reached.partyId, productStoreId: reached.shop.productStoreId, organizationPartyId: reached.shop.store.organizationPartyId})
            .orderBy("-createdDate")
            .limit(limits.contracts)
            .list()
    )
    return {
        subscriptions: contracts.map(summary),
        offers: currentOffers(reached.shop.productStoreId).map(offerView)
    }
}
// The masked cards an account may renew with in this store: its own, kept at one of the store's off-session gateways, without those
// it gave for one order alone.
function renewalMethods(partyId, productStoreId) {
    const gateways = offSessionGateways(productStoreId)
    if (!gateways.length) return []
    const current = Array.from(
        find("mantle.account.method.PaymentMethod", {ownerPartyId: partyId})
            .condition("thruDate", "is-null", null)
            .condition("paymentGatewayConfigId", "in", gateways)
            .condition("gatewayCimId", "is-not-null", null)
            .orderBy("-fromDate")
            .list()
    )
    return cardEntries()
        .ordinary(current)
        .slice(0, 20)
        .map(method => {
            const card = one("mantle.account.method.CreditCard", {paymentMethodId: method.paymentMethodId})
            return {
                paymentMethodId: method.paymentMethodId,
                brand: card?.creditCardTypeEnumId ? enumText(card.creditCardTypeEnumId) : "",
                last4: lib.lastFour(card?.cardNumber)
            }
        })
}
// get#Subscription (Subscription, RenewalHistory, ChangeMethod, CancelRenewal, ResolveRenewal): the contract with its
// terms, method and history (its first order and each renewal: period, order, amount, state, next retry).
function getSubscription(p) {
    const reached = reach(p)
    const contract = contractReached(reached, p.contractId)
    const method = contract.paymentMethodId ? renewalMethods(reached.partyId, contract.productStoreId) : []
    const current = method.find(row => row.paymentMethodId === contract.paymentMethodId) || null
    const history = [
        {
            kind: "purchase",
            periodText: lib.dateText(subscriptionsOf(contract.storeRecurringContractId)[0]?.fromDate),
            orderId: contract.originOrderId,
            stateText: "Bought",
            amount: money(contract.priceAmount ?? 0, contract.currencyUomId)
        }
    ].concat(
        Array.from(find(OCC, {storeRecurringContractId: contract.storeRecurringContractId, organizationPartyId: contract.organizationPartyId}).orderBy("-periodStartDate").limit(limits.history).list()).map(
            row => ({
                kind: "renewal",
                occurrenceId: row.storeRenewalOccurrenceId,
                periodText: lib.dateText(row.periodStartDate),
                orderId: row.statusId === "SrsActivated" || row.statusId === "SrsPlaced" ? row.orderId : null,
                stateText: statusText(row.statusId),
                amount: money(contract.priceAmount ?? 0, contract.currencyUomId),
                nextRetryText: row.statusId === "SrsRetry" ? lib.dateText(row.nextRetryDate) : "",
                actionNeeded: reopenable(contract, row)
            })
        )
    )
    return {
        subscription: Object.assign(summary(contract), {
            termsVersion: contract.termsVersion || "",
            method: current,
            consentText: !consentHolds(contract)
                ? "Choose a card and agree to renewal charges to keep renewing"
                : chargeRefusal(contract)
                  ? "The card kept for renewals cannot be charged any more: choose another card and agree to renewal charges"
                  : "You agreed on " + lib.dateText(contract.consentDate) + " to renewal charges of this card",
            methods: renewalMethods(reached.partyId, contract.productStoreId),
            history,
            renewOffer: contract.autoRenew !== "Y" && renewOffer(contract) ? offerView(renewOffer(contract)) : null
        })
    }
}

// ===== buying =====
// The current offer a prepaid contract renews by: its own offer while in effect, else the store's current prepaid offer of
// the same product.
function renewOffer(contract) {
    const own = contract.storeRecurringOfferId ? one(OFFER, {storeRecurringOfferId: contract.storeRecurringOfferId}) : null
    if (own && lib.active(own) && own.autoRenew !== "Y") return own
    return (
        currentOffers(contract.productStoreId).find(row => row.productId === contract.productId && row.autoRenew !== "Y") || null
    )
}
// begin#SubscriptionPurchase (RenewPrepaid; ProductDetail's subscribe): the offer (or a prepaid contract's next term) in the
// verified account's cart, its checkout begun and marked with the offer; the page goes on to the checkout. Refused when the
// offer's price is no longer the catalog's (OFFER_CHANGED: never a silent substitution) or the product cannot be bought.
function beginSubscriptionPurchase(p) {
    const reached = reach(p)
    let offer
    let contract = null
    if (text(p.contractId)) {
        contract = contractReached(reached, p.contractId)
        offer = renewOffer(contract)
        if (!offer) refuse("Unprocessable", "OFFER_UNAVAILABLE", "This subscription cannot be renewed now")
    } else {
        offer = text(p.offerId) ? one(OFFER, {storeRecurringOfferId: text(p.offerId)}) : null
        if (!offer || offer.productStoreId !== reached.shop.productStoreId || !lib.active(offer))
            refuse("NotFound", "OFFER_UNAVAILABLE", "This offer is not available")
    }
    const shop = Object.assign({}, reached.shop, {customerPartyId: reached.partyId})
    const priced = catalog().offersOf(shop, [{productId: offer.productId, quantity: 1}])[0]
    if (!priced?.available) refuse("Unprocessable", "ITEM_UNAVAILABLE", productName(offer.productId) + " cannot be bought now")
    if (!priced.unit.eq(dec(offer.priceAmount)))
        refuse("Conflict", "OFFER_CHANGED", "This offer's price changed. Reload the page to see the current offer")
    const cart = carts().cartOf(shop, null)
    const inCart = cart
        ? carts()
              .productLines(cart.row.orderId)
              .find(line => line.productId === offer.productId)
        : null
    if (!inCart) carts().execute("addCartItem", {siteId: shop.siteId, productId: offer.productId, quantity: "1"})
    checkouts().execute("beginCheckout", {siteId: shop.siteId})
    const row = checkoutOfAccount(shop)
    if (!row) notAvailable()
    call("update#" + C, {
        storeCheckoutId: row.storeCheckoutId,
        storeRecurringOfferId: offer.storeRecurringOfferId,
        renewStoreRecurringContractId: contract ? contract.storeRecurringContractId : null,
        recurringConsentDate: null
    })
    return {offer: offerView(offer), checkoutReference: row.returnReference, next: "checkout"}
}
function checkoutOfAccount(shop) {
    const cart = carts().cartOf(shop, null)
    if (!cart) return null
    return Array.from(find(C, {storeCartAccessId: cart.row.storeCartAccessId}).orderBy("-createdDate").limit(1).list())[0] || null
}
// The checkout's subscription (CheckoutView's recurring; ShopCheckout.js view): the offer, its price and term, whether it
// renews and the consent it needs. Null for any other checkout.
function checkoutView(checkout) {
    if (!checkout?.storeRecurringOfferId) return null
    const offer = one(OFFER, {storeRecurringOfferId: checkout.storeRecurringOfferId})
    if (!offer) return null
    const view = offerView(offer)
    return Object.assign(view, {
        consentRequired: view.autoRenew,
        consented: !!checkout.recurringConsentDate,
        statement: view.autoRenew
            ? "I agree that " +
              (one("mantle.product.store.ProductStore", {productStoreId: offer.productStoreId})?.storeName || "the store") +
              " charges the card I pay with now " +
              view.price.display +
              " every " +
              view.termText +
              " until I cancel. I can cancel any time in my account; access lasts to the end of the paid term."
            : "A prepaid term of " + view.termText + ". It does not renew on its own."
    })
}
// What a subscription checkout needs at submit (ShopCheckout.js submitCheckout): a signed-in verified account, and for an
// automatic offer the buyer's consent to the renewal charges.
function submitCheck(checkout, p) {
    if (!checkout?.storeRecurringOfferId) return
    if (checkout.accountCheckout !== "Y" || !externalAccess().selfOf(checkout.customerPartyId))
        refuse("AuthenticationRequired", "SIGN_IN_REQUIRED", "Sign in with a verified email address to subscribe")
    const offer = one(OFFER, {storeRecurringOfferId: checkout.storeRecurringOfferId})
    if (offer?.autoRenew === "Y" && !yes(p.recurringConsent))
        invalid("recurringConsent", "Agree to the renewal charges to subscribe")
}
// At the freeze (ShopCheckout.js freeze, under the order's lock): the offer still in effect at the line's price, one of it,
// and a way to pay that keeps the card for off-session renewals; the consent recorded with what was shown. {changes,
// values} (a change asks for review; values go on the checkout).
function freezeValues(checkout, orderId) {
    if (!checkout?.storeRecurringOfferId) return {changes: [], values: {}}
    const offer = one(OFFER, {storeRecurringOfferId: checkout.storeRecurringOfferId})
    const line = carts()
        .productLines(orderId)
        .find(row => row.productId === offer?.productId)
    const changes = []
    if (!offer || !lib.active(offer) || !line || !dec(line.unitAmount).eq(dec(offer.priceAmount)))
        changes.push({kind: "unavailable", name: offer ? offer.offerName || productName(offer.productId) : "Your subscription"})
    if (line && !dec(line.quantity ?? 1).eq(toDecimal(1))) invalid("quantity", "A subscription is bought one at a time")
    const values = {}
    if (offer?.autoRenew === "Y") {
        if (!gatewayOffSession(checkout.paymentGatewayConfigId))
            invalid("paymentOptionId", "This way to pay cannot renew a subscription; choose a card")
        const term = termOf(offer.productId, offer.subscriptionResourceId)
        Object.assign(values, {
            savePaymentMethod: "Y",
            recurringConsentDate: ec.user.nowTimestamp,
            recurringConsentTerms: offer.termsVersion || "1",
            recurringConsentEvidence: lib.hash({
                offerId: offer.storeRecurringOfferId,
                price: dec(offer.priceAmount).toString(),
                currencyUomId: offer.currencyUomId,
                term: termText(term),
                termsVersion: offer.termsVersion || "1",
                visitId: ec.user.visitId || null,
                at: nowMs()
            })
        })
    }
    return {changes, values}
}

// ===== activation (from Shop's fulfillment) =====
// check#ShopAccessOrder (fulfill#OrderSubscriptions): whether an order's paid access is Shop's (a completed Shop checkout or
// a renewal occurrence's order), so Mantle's own subscription fulfillment leaves it to Shop's settled fulfillment.
function shopManaged(orderId) {
    if (!orderId) return false
    // a checkout being placed counts: the approval runs inside its placement, before the checkout is completed
    return (
        !!one(OCC, {orderId}) ||
        find(C, {orderId}).condition("statusId", "in", ["ScoPlacementPending", "ScoCompleted"]).count() > 0
    )
}
// The fulfillment source of a renewal order (ShopFulfillment.js sourceOf): the contract's store, site, customer and the
// occurrence's payment.
function renewalSourceOf(orderId) {
    const occurrence = orderId ? one(OCC, {orderId}) : null
    if (!occurrence) return null
    const contract = one(CONTRACT, {storeRecurringContractId: occurrence.storeRecurringContractId})
    if (!ownership.owned(contract) || contract.organizationPartyId !== occurrence.organizationPartyId) return null
    return {
        productStoreId: contract.productStoreId,
        siteId: contract.siteId,
        customerPartyId: contract.customerPartyId,
        paymentId: occurrence.paymentId,
        contactEmail: emailOf(contract.customerPartyId),
        accountCheckout: "Y",
        occurrenceId: occurrence.storeRenewalOccurrenceId
    }
}
// activate (ShopFulfillment.js complete step, the line settled): the line's term on its contract's resource instance, once.
// A renewal's line extends its contract from the paid boundary when continuous (fulfill#ProductSubscriptionResource starts
// at the instance's latest end, or now); a first purchase makes the contract (a prepaid one for a paid-access line bought
// without an offer) and, for an automatic offer, its recurring base. {subscriptionIds, contractId}.
function activate(p) {
    const item = one("mantle.order.OrderItem", {orderId: p.orderId, orderItemSeqId: p.orderItemSeqId})
    if (!item) throw new Error("Order line " + p.orderId + ":" + p.orderItemSeqId + " not found")
    const occurrence = one(OCC, {orderId: p.orderId})
    let contract = null
    if (occurrence) contract = find(CONTRACT, {storeRecurringContractId: occurrence.storeRecurringContractId}).forUpdate(true).one()
    else {
        const checkout = one(C, {orderId: p.orderId, statusId: "ScoCompleted"})
        if (!ownership.owned(checkout)) throw new Error("Order " + p.orderId + " is not a Shop order")
        // another prepaid term extends its contract for that contract's product only; any other paid-access line of the
        // checkout is a contract of its own (review R3)
        const renewing = checkout.renewStoreRecurringContractId
            ? find(CONTRACT, {storeRecurringContractId: checkout.renewStoreRecurringContractId}).forUpdate(true).one()
            : null
        if (renewing && !ownership.matches(renewing, checkout)) notAvailable()
        contract =
            renewing && renewing.productId === item.productId && renewing.customerPartyId === checkout.customerPartyId
                ? renewing
                : contractOfLine(checkout, item)
    }
    if (!ownership.owned(contract) || (occurrence && occurrence.organizationPartyId !== contract.organizationPartyId)) notAvailable()
    const placed = one(ORDER, {orderId: item.orderId})?.placedDate ?? ec.user.nowTimestamp
    const terms = rows(SUB + "ProductSubscriptionResource", {productId: item.productId}).filter(row => lib.active(row, placed))
    if (!terms.length) throw new Error("Product " + item.productId + " grants no paid access")
    const subscriptionIds = []
    for (const term of terms) {
        const existing = rows(SUBSCRIPTION, {
            organizationPartyId: contract.organizationPartyId,
            orderId: item.orderId,
            orderItemSeqId: item.orderItemSeqId,
            subscriptionResourceId: term.subscriptionResourceId
        })[0]
        subscriptionIds.push(
            existing
                ? existing.subscriptionId
                : call("mantle.product.SubscriptionServices.fulfill#ProductSubscriptionResource", {
                      orderId: item.orderId,
                      orderItemSeqId: item.orderItemSeqId,
                      productId: item.productId,
                      subscriptionResourceId: term.subscriptionResourceId,
                      productSubscriptionResourceId: term.productSubscriptionResourceId,
                      resourceInstanceId: contract.storeRecurringContractId
                  }).subscriptionId
        )
    }
    const paidThrough = subscriptionIds
        .map(subscriptionId => one(SUBSCRIPTION, {subscriptionId}))
        .reduce((latest, sub) => Math.max(latest, ms(sub?.thruDate) ?? 0), ms(contract.paidThroughDate) ?? 0)
    const cancelled = contract.statusId === "ScsCancelled"
    const renews = contract.autoRenew === "Y" && !cancelled
    call("update#" + CONTRACT, {
        storeRecurringContractId: contract.storeRecurringContractId,
        paidThroughDate: new Date(paidThrough),
        nextRenewalDate: renews ? new Date(paidThrough) : null,
        cancelAtDate: cancelled ? new Date(paidThrough) : contract.cancelAtDate || null,
        statusId: cancelled ? "ScsCancelled" : contract.autoRenew === "Y" ? "ScsActive" : "ScsPrepaid",
        revision: Number(contract.revision || 1) + 1
    })
    if (renews && !contract.baseOrderId) makeBase(one(CONTRACT, {storeRecurringContractId: contract.storeRecurringContractId}))
    if (occurrence)
        call("update#" + OCC, {
            storeRenewalOccurrenceId: occurrence.storeRenewalOccurrenceId,
            statusId: "SrsActivated",
            subscriptionId: subscriptionIds[0] || null,
            activatedDate: ec.user.nowTimestamp,
            failureCode: null,
            failureMessage: null
        })
    return {subscriptionIds, contractId: contract.storeRecurringContractId, occurrenceId: occurrence?.storeRenewalOccurrenceId || null}
}
// The contract a first purchase's line makes (once, by its origin line): the checkout's offer as accepted, with the
// consent and the card kept at the checkout; a paid-access line bought without an offer is a prepaid contract of its own.
function contractOfLine(checkout, item) {
    const existing = one(CONTRACT, {originOrderId: item.orderId, originOrderItemSeqId: item.orderItemSeqId})
    if (existing) return find(CONTRACT, {storeRecurringContractId: existing.storeRecurringContractId}).forUpdate(true).one()
    const offer = checkout.storeRecurringOfferId ? one(OFFER, {storeRecurringOfferId: checkout.storeRecurringOfferId}) : null
    const forOffer = offer && offer.productId === item.productId ? offer : null
    const payment = checkout.paymentId ? one(P, {paymentId: checkout.paymentId}) : null
    const autoRenew = forOffer?.autoRenew === "Y" ? "Y" : "N"
    const consented = autoRenew === "Y" && !!checkout.recurringConsentDate && !!payment?.paymentMethodId
    const term = termOf(item.productId, forOffer?.subscriptionResourceId)
    const created = call("create#" + CONTRACT, {
        productStoreId: checkout.productStoreId,
        siteId: checkout.siteId,
        customerPartyId: checkout.customerPartyId,
        storeRecurringOfferId: forOffer?.storeRecurringOfferId || null,
        productId: item.productId,
        subscriptionResourceId: term?.subscriptionResourceId || null,
        priceAmount: forOffer ? forOffer.priceAmount : item.unitAmount,
        currencyUomId: forOffer?.currencyUomId || checkout.currencyUomId,
        autoRenew,
        termsVersion: forOffer?.termsVersion || null,
        statusId: autoRenew === "Y" ? "ScsActive" : "ScsPrepaid",
        originOrderId: item.orderId,
        originOrderItemSeqId: item.orderItemSeqId,
        paymentMethodId: payment?.paymentMethodId || null,
        consentDate: consented ? checkout.recurringConsentDate : null,
        consentMethodId: consented ? payment.paymentMethodId : null,
        consentTermsVersion: consented ? checkout.recurringConsentTerms : null,
        consentEvidence: consented ? checkout.recurringConsentEvidence : null,
        consentPaymentId: consented ? payment.paymentId : null,
        consentEndedReason: autoRenew === "Y" && !consented ? "NO_KEPT_METHOD" : null,
        revision: 1,
        createdDate: ec.user.nowTimestamp
    })
    return find(CONTRACT, {storeRecurringContractId: created.storeRecurringContractId}).forUpdate(true).one()
}
// The recurring base of an automatic contract (X5): the first order cloned with copyPayment=false into OrderApproved, marked
// RecurringTemplate, holding only the contract's line at its accepted price with promotions off, scheduled nightly so
// create_RecurringOrders hands it to dispatch#Renewal (the contract's own date decides when a period is due). It never
// reserves, invoices, emails or counts (each of those rules reads the marker).
function makeBase(contract) {
    const baseOrderId = call("mantle.order.OrderServices.clone#Order", {
        baseOrderId: contract.originOrderId,
        copyPayment: false,
        statusId: "OrderApproved",
        orderName: productName(contract.productId) + " renewal template"
    }).orderId
    const header = find(ORDER, {orderId: baseOrderId}).forUpdate(true).one()
    header.set("orderPurposeEnumId", "OrpRecurringTemplate")
    header.update()
    // its cadence is its recurrence (OrderRecurrence, Mantle's extension of the order, K5)
    call("store#mantle.order.OrderRecurrence", {orderId: baseOrderId, recurCronExpression: "0 0 2 * * ?", recurAutoInvoice: "N"})
    // the renewals keep the accepted price (no promotion) and are a known customer's
    for (const part of find("mantle.order.OrderPart", {orderId: baseOrderId}).list()) {
        part.set("disablePromotions", "Y")
        part.set("isNewCustomer", "N")
        part.update()
    }
    let kept = false
    for (const item of find("mantle.order.OrderItem", {orderId: baseOrderId}).list()) {
        if (!kept && item.productId === contract.productId) {
            kept = true
            item.set("quantity", toDecimal(1))
            item.set("unitAmount", contract.priceAmount)
            item.update()
        } else item.delete()
    }
    call("update#" + CONTRACT, {storeRecurringContractId: contract.storeRecurringContractId, baseOrderId})
    return baseOrderId
}

// ===== renewals =====
// The renewal's off-session consent holds: given for the contract's own card, still in effect with its provider profile
// (kept at a gateway that charges off-session: the checkout and change#SubscriptionMethod check that).
function consentHolds(contract) {
    if (!contract.consentDate || !contract.paymentMethodId || contract.consentMethodId !== contract.paymentMethodId) return false
    const method = one("mantle.account.method.PaymentMethod", {paymentMethodId: contract.paymentMethodId})
    return !!method && !method.thruDate && method.ownerPartyId === contract.customerPartyId && !!method.gatewayCimId
}
// Why a renewal is not charged to the contract's card now ({failureCode, failureMessage}), or null: no consent of the
// customer's, or a gateway its organization has since disabled or ended. What was begun with the gateway goes on (a payment
// already sent, a capture, a lookup, a refund); a renewal is a new payment.
const GATEWAY_STOPPED = "GATEWAY_NOT_ENABLED"
function chargeRefusal(contract) {
    if (!consentHolds(contract))
        return {
            failureCode: "CONSENT_REQUIRED",
            failureMessage: "No off-session consent is recorded for the subscription's card"
        }
    const method = one("mantle.account.method.PaymentMethod", {paymentMethodId: contract.paymentMethodId})
    return takesPayments(contract.organizationPartyId, method.paymentGatewayConfigId) ? null : gatewayStopped
}
const gatewayStopped = {
    failureCode: GATEWAY_STOPPED,
    failureMessage: "The organization takes no new payments through the gateway that keeps the subscription's card"
}
// An occurrence that is not charged waits for the customer (another card, or the same one once the gateway is back).
function waitForCustomer(contract, occurrence, refusal, more = {}) {
    call("update#" + OCC, {
        storeRenewalOccurrenceId: occurrence.storeRenewalOccurrenceId,
        statusId: "SrsActionRequired",
        ...refusal,
        ...more
    })
    if (contract.statusId !== "ScsPastDue")
        call("update#" + CONTRACT, {storeRecurringContractId: contract.storeRecurringContractId, statusId: "ScsPastDue"})
    return {action: true}
}
const renewable = contract =>
    !!contract &&
    contract.autoRenew === "Y" &&
    renewableStates.includes(contract.statusId) &&
    !contract.cancelDate &&
    !!contract.baseOrderId &&
    !!contract.paidThroughDate
const dueNow = contract => (ms(contract.nextRenewalDate || contract.paidThroughDate) ?? Infinity) <= nowMs()
// A step's contract and occurrence, locked in that order (as claim and cancel#Subscription take them), so a cancellation
// and a renewal step never interleave (review R2).
function lockedOccurrence(occurrenceId) {
    const plain = occurrenceId ? one(OCC, {storeRenewalOccurrenceId: occurrenceId}) : null
    if (!plain) return {contract: null, occurrence: null}
    const contract = find(CONTRACT, {storeRecurringContractId: plain.storeRecurringContractId}).forUpdate(true).one()
    if (!ownership.owned(contract) || plain.organizationPartyId !== contract.organizationPartyId) notAvailable()
    return {contract, occurrence: find(OCC, {storeRenewalOccurrenceId: occurrenceId}).forUpdate(true).one()}
}
// A contract no longer renewing (cancelled): its unstarted occurrence is closed and its open order cancelled, never charged.
const isStopped = contract => !contract || contract.statusId === "ScsCancelled" || !!contract.cancelDate
function closedIfStopped(contract, occurrence) {
    if (!isStopped(contract)) return false
    if (occurrence.orderId && one(ORDER, {orderId: occurrence.orderId})?.statusId === "OrderOpen")
        call("mantle.order.OrderServices.cancel#Order", {orderId: occurrence.orderId})
    if (!doneStates.includes(occurrence.statusId))
        call("update#" + OCC, {storeRenewalOccurrenceId: occurrence.storeRenewalOccurrenceId, statusId: "SrsCancelled", nextRetryDate: null})
    return true
}
// Whether a renewal was charged though its contract had been cancelled meanwhile, and nothing of the charge was given back, by a
// refund or by revoking its term. A refund of the latest term cancelled the contract while the renewal's payment was on its way, or
// was approved and its term not given yet, as with an order that is held (a cancellation by the customer or by staff is refused
// then). The charge and the access stand; the store's staff and the customer are told.
function chargedAfterCancel(contract, {paymentId, statusId, activatedDate, subscriptionId}) {
    if (!paymentId || !isStopped(contract)) return false
    const since = ms(contract.cancelDate) ?? Infinity
    if (statusId !== "SrsPlaced" && !(statusId === "SrsActivated" && ms(activatedDate) > since)) return false
    if (subscriptionId && one(SUBSCRIPTION, {subscriptionId})?.accessRevokedDate) return false
    const {refundTotal} = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentRuns.js")
    return attempts().stateOf(one(P, {paymentId})) === "approved" && refundTotal(paymentId).compare(0) === 0
}
// Whether the customer can have a renewal tried again (resume#Renewal, change#SubscriptionMethod): one waiting for a retry
// or for the customer, or the current period's renewal whose retries ran out, the customer's recovery action after retry
// exhaustion (design-shop §10.2; review R1).
const reopenable = (contract, occurrence) =>
    retryStates.includes(occurrence.statusId) ||
    (occurrence.statusId === "SrsFailed" &&
        !!contract &&
        contract.statusId === "ScsPastDue" &&
        !contract.cancelDate &&
        ms(occurrence.periodStartDate) === ms(contract.paidThroughDate))
// dispatch#Renewal (create_RecurringOrders, for a Shop-linked base): the contract's due period claimed and advanced; a base
// of no contract is not Shop's ({handled: false}, the native path's).
function dispatch(p) {
    const contract = one(CONTRACT, {baseOrderId: p.baseOrderId})
    if (!contract) return {handled: false}
    return Object.assign({handled: true}, claimDue(contract, "dispatch"))
}
// A due contract's period claimed (once: unique by contract and period, under the contract's lock, so the nightly hand-off
// and the hourly job together make one occurrence) and advanced. {occurrenceId}, empty when nothing is due.
function claimDue(contract, mode) {
    if (!renewable(contract) || !dueNow(contract) || !ownership.owned(contract)) return {}
    const claimed = step("claim", {contractId: contract.storeRecurringContractId})
    if (claimed.error) {
        ec.logger.error("Shop renewal of contract " + contract.storeRecurringContractId + " not claimed: " + firstLine(claimed.error))
        return {}
    }
    if (claimed.result.occurrenceId) advance(claimed.result.occurrenceId, mode)
    return {occurrenceId: claimed.result.occurrenceId || null}
}
// claim: under the contract's lock, its due period's occurrence (unique by contract and period start), made once.
function claimStep(p) {
    const contract = find(CONTRACT, {storeRecurringContractId: p.contractId}).forUpdate(true).one()
    if (!renewable(contract) || !dueNow(contract) || !ownership.owned(contract)) return {}
    const periodStartDate = contract.paidThroughDate
    const existing = one(OCC, {storeRecurringContractId: contract.storeRecurringContractId, periodStartDate})
    if (existing) return {occurrenceId: existing.storeRenewalOccurrenceId}
    const created = call("create#" + OCC, {
        storeRecurringContractId: contract.storeRecurringContractId,
        periodStartDate,
        statusId: "SrsClaimed",
        attemptCount: 0,
        createdDate: ec.user.nowTimestamp
    })
    return {occurrenceId: created.storeRenewalOccurrenceId, created: true}
}
// prepare: the renewal order, once: the base cloned with copyPayment=false (OrderOpen; its tax figured by the order's own
// change handling), not a template.
function prepareStep(p) {
    const {contract, occurrence} = lockedOccurrence(p.occurrenceId)
    if (!occurrence || occurrence.orderId || doneStates.includes(occurrence.statusId)) return {}
    if (closedIfStopped(contract, occurrence)) return {}
    const orderId = call("mantle.order.OrderServices.clone#Order", {
        baseOrderId: contract.baseOrderId,
        copyPayment: false,
        orderName: productName(contract.productId) + " renewal " + lib.dateText(occurrence.periodStartDate)
    }).orderId
    const header = find(ORDER, {orderId}).forUpdate(true).one()
    header.set("orderPurposeEnumId", null)
    header.update()
    call("update#" + OCC, {storeRenewalOccurrenceId: occurrence.storeRenewalOccurrenceId, orderId})
    return {orderId}
}
// what a renewal charges: the order's total as it records it, each line rounded to the currency (Big-Reviews1 3.6)
const orderTotal = orderId => dec(call("mantle.order.OrderServices.get#OrderTotals", {orderId}).grandTotal)
// pay: a new renewal payment and its attempt (purpose shopRenewal) when none is in flight, the consent holds and the
// organization takes payments through the card's gateway; without them no charge: the occurrence waits for the customer
// (CONSENT_REQUIRED, GATEWAY_NOT_ENABLED). An attempt whose outcome is pending or unknown is
// kept, never replaced.
function payStep(p) {
    const {contract, occurrence} = lockedOccurrence(p.occurrenceId)
    if (
        !occurrence ||
        !occurrence.orderId ||
        doneStates.includes(occurrence.statusId) ||
        occurrence.statusId === "SrsPlaced"
    )
        return {}
    if (occurrence.paymentId) {
        const state = attempts().stateOf(one(P, {paymentId: occurrence.paymentId}))
        if (["approved", "pending", "unknown"].includes(state)) {
            if (occurrence.statusId !== "SrsCharging")
                call("update#" + OCC, {storeRenewalOccurrenceId: occurrence.storeRenewalOccurrenceId, statusId: "SrsCharging"})
            return {paymentId: occurrence.paymentId}
        }
    }
    // a cancellation that came first: nothing is charged
    if (closedIfStopped(contract, occurrence)) return {}
    const refusal = chargeRefusal(contract)
    if (refusal) return waitForCustomer(contract, occurrence, refusal)
    const method = one("mantle.account.method.PaymentMethod", {paymentMethodId: contract.paymentMethodId})
    const part = Array.from(find("mantle.order.OrderPart", {orderId: occurrence.orderId}).orderBy("orderPartSeqId").list())[0]
    const paymentId = call("mantle.order.OrderServices.add#OrderPartPayment", {
        orderId: occurrence.orderId,
        orderPartSeqId: part.orderPartSeqId,
        paymentMethodId: method.paymentMethodId,
        paymentInstrumentEnumId: "PiCreditCard",
        paymentGatewayConfigId: method.paymentGatewayConfigId,
        amount: orderTotal(occurrence.orderId),
        statusId: "PmntPromised",
        effectiveDate: ec.user.nowTimestamp,
        comments: "Shop renewal " + occurrence.storeRenewalOccurrenceId
    }).paymentId
    attempts().create({
        purpose: "shopRenewal",
        paymentId,
        orderId: occurrence.orderId,
        occurrenceId: occurrence.storeRenewalOccurrenceId,
        productStoreId: contract.productStoreId,
        siteId: contract.siteId,
        contactPartyId: contract.customerPartyId,
        snapshotHash: lib.hash({orderId: occurrence.orderId, total: orderTotal(occurrence.orderId).toString()})
    })
    call("update#" + OCC, {
        storeRenewalOccurrenceId: occurrence.storeRenewalOccurrenceId,
        paymentId,
        statusId: "SrsCharging",
        attemptCount: Number(occurrence.attemptCount || 0) + 1,
        nextRetryDate: null
    })
    return {paymentId, created: true}
}
// The merchant-initiated charge's stored credential: the original customer-initiated transaction that kept the card.
function storedCredential(contract) {
    const credential = {kind: "recurring"}
    if (contract.consentPaymentId) {
        const original = Array.from(
            find("mantle.account.method.PaymentGatewayResponse", {paymentId: contract.consentPaymentId})
                .condition("networkTransId", "is-not-null", null)
                .orderBy("-transactionDate")
                .limit(1)
                .list()
        )[0]
        if (original) {
            credential.originalNetworkTransId = original.networkTransId
            credential.originalAuthAmount = original.amount != null ? String(original.amount) : null
        }
    }
    return credential
}
// Whether an occurrence's payment was never sent to its gateway and is not to be now: its contract was cancelled since (a refund
// of its latest term), its card is no longer the contract's or its consent ended, or the organization takes no new payments
// through the gateway.
function stoppedUnsent(contract, occurrence) {
    const payment = one(P, {paymentId: occurrence.paymentId})
    return (
        !attempts().latestAuthorization(payment.paymentId) &&
        !gatewaySends().unrecorded(payment.paymentId) &&
        (isStopped(contract) ||
            !consentHolds(contract) ||
            payment.paymentMethodId !== contract.paymentMethodId ||
            !takesPayments(occurrence.organizationPartyId, payment.paymentGatewayConfigId))
    )
}
// withdraw: a renewal payment that was not sent (stoppedUnsent) is cancelled. The occurrence of a cancelled contract is closed;
// else no attempt of the customer's card is counted, and the occurrence waits for the customer, or for the job's next run when
// the contract has another card that may be charged.
function withdrawStep(p) {
    const {contract, occurrence} = lockedOccurrence(p.occurrenceId)
    if (!occurrence?.paymentId || occurrence.statusId !== "SrsCharging") return {}
    const payment = find(P, {paymentId: occurrence.paymentId}).forUpdate(true).one()
    if (!stoppedUnsent(contract, occurrence)) return {}
    if (payment.statusId === "PmntPromised") call("update#" + P, {paymentId: payment.paymentId, statusId: "PmntCancelled"})
    attempts().record(payment.paymentId, "failed", "cancelled")
    if (closedIfStopped(contract, occurrence)) return {}
    const attemptCount = Math.max(0, Number(occurrence.attemptCount || 0) - 1)
    const refusal = chargeRefusal(contract)
    if (refusal) return waitForCustomer(contract, occurrence, refusal, {attemptCount})
    call("update#" + OCC, {
        storeRenewalOccurrenceId: occurrence.storeRenewalOccurrenceId,
        statusId: "SrsRetry",
        nextRetryDate: ec.user.nowTimestamp,
        attemptCount
    })
    return {}
}
// authorize: the attempt's payment authorized once, with its operation key (a retry answers the first gateway response)
// and the stored credential; the transaction holds the payment only. {stopped} for a payment not sent yet whose contract was
// cancelled, whose card or consent the customer has changed or ended, or whose gateway the organization has disabled or ended,
// since: nothing is sent, and withdrawStep takes it back.
function authorizeStep(p) {
    const occurrence = one(OCC, {storeRenewalOccurrenceId: p.occurrenceId})
    if (!occurrence?.paymentId || occurrence.statusId !== "SrsCharging") return {}
    const paymentId = occurrence.paymentId
    gatewaySends().organizationsFirst(paymentId, "authorize")
    find(P, {paymentId}).forUpdate(true).one()
    if (attempts().latestAuthorization(paymentId)) return {}
    const contract = one(CONTRACT, {storeRecurringContractId: occurrence.storeRecurringContractId})
    if (stoppedUnsent(contract, occurrence)) return {stopped: true}
    attempts().asAttempt(paymentId, () =>
        call("mantle.account.PaymentServices.authorize#SinglePayment", {
            paymentId,
            operationKey: "shop-renew-" + paymentId,
            storedCredential: storedCredential(contract)
        })
    )
    attempts().record(paymentId, "pending")
    call("update#mantle.account.payment.PortalPaymentAttempt", {paymentId, lastCheckDate: ec.user.nowTimestamp})
    return {}
}
// apply: what the payment's state means, under the occurrence's lock: approved, place#Order once (the renewal order; its
// approval starts the settled fulfillment that extends access); declined, cancelled or failed, the next retry at the
// offer's days from the first failure, or failed once they are used up (the contract past due, access ending with the paid
// term: no grace), and of a contract cancelled since, closed; pending or unknown, nothing.
function applyStep(p) {
    const {contract, occurrence} = lockedOccurrence(p.occurrenceId)
    if (!occurrence?.paymentId || occurrence.statusId !== "SrsCharging") return {state: occurrence?.statusId}
    const payment = one(P, {paymentId: occurrence.paymentId})
    const state = attempts().stateOf(payment)
    if (state === "approved") {
        attempts().record(payment.paymentId, "authorized", "approved")
        const order = one(ORDER, {orderId: occurrence.orderId})
        if (order.statusId === "OrderOpen")
            attempts().asAttempt(payment.paymentId, () =>
                call("mantle.order.OrderServices.place#Order", {orderId: occurrence.orderId, requireInventory: false})
            )
        attempts().record(payment.paymentId, "placed")
        call("update#" + OCC, {storeRenewalOccurrenceId: occurrence.storeRenewalOccurrenceId, statusId: "SrsPlaced", failureCode: null})
        return {state: "SrsPlaced"}
    }
    if (["declined", "cancelled", "failed"].includes(state)) {
        if (payment.statusId === "PmntPromised") call("update#" + P, {paymentId: payment.paymentId, statusId: "PmntCancelled"})
        attempts().record(payment.paymentId, "failed", state)
        // of a contract cancelled since (a refund of its latest term) nothing is tried again
        if (closedIfStopped(contract, occurrence)) return {state: "SrsCancelled"}
        const days = retryDaysOf(contract.storeRecurringOfferId ? one(OFFER, {storeRecurringOfferId: contract.storeRecurringOfferId}) : null)
        const first = ms(occurrence.firstFailureDate) ?? nowMs()
        const failures = Number(occurrence.attemptCount || 1)
        const exhausted = failures > days.length
        call("update#" + OCC, {
            storeRenewalOccurrenceId: occurrence.storeRenewalOccurrenceId,
            statusId: exhausted ? "SrsFailed" : "SrsRetry",
            firstFailureDate: new Date(first),
            nextRetryDate: exhausted ? null : new Date(first + days[failures - 1] * 86400000),
            failureCode: "PAYMENT_" + state.toUpperCase(),
            failureMessage: state === "declined" ? "The renewal payment was declined" : "The renewal payment did not go through"
        })
        call("update#" + CONTRACT, {storeRecurringContractId: contract.storeRecurringContractId, statusId: "ScsPastDue"})
        return {state: exhausted ? "SrsFailed" : "SrsRetry", notice: {kind: "retry", paymentId: payment.paymentId}}
    }
    return {state: "SrsCharging"}
}
// failed: a step that could not run is recorded on the occurrence (its safe failure); the job tries it again.
function failedStep(p) {
    call("update#" + OCC, {
        storeRenewalOccurrenceId: p.occurrenceId,
        failureCode: /^([A-Z][A-Z0-9_]+):/.exec(text(p.message))?.[1] || "RENEWAL_FAILED",
        failureMessage: text(p.message).slice(0, 255)
    })
    return {}
}
// The occurrence's next steps, each in a transaction of its own, until it waits (for the provider, a retry day, the
// customer or its fulfillment) or is done. mode job looks a pending payment up when it is due; page at most every
// limits.lookupEveryMs; resume also charges an occurrence waiting for the customer; only the job resumes a placed renewal's
// fulfillment (dispatch leaves it to the approval's own).
function advance(occurrenceId, mode = "job") {
    const run = (name, input = {}) => {
        const done = step(name, Object.assign({occurrenceId}, input))
        if (done.error) {
            ec.logger.warn("Shop renewal " + occurrenceId + " step " + name + ": " + firstLine(done.error))
            step("failed", {occurrenceId, message: firstLine(done.error)})
            return null
        }
        return done.result
    }
    for (let count = 0; count < limits.steps; count++) {
        const occurrence = one(OCC, {storeRenewalOccurrenceId: occurrenceId})
        const state = occurrence?.statusId
        if (!occurrence || doneStates.includes(state)) break
        if (!occurrence.orderId) {
            if (!run("prepare")) break
            continue
        }
        const retryDue = state === "SrsRetry" && (ms(occurrence.nextRetryDate) ?? Infinity) <= nowMs()
        if (state === "SrsClaimed" || retryDue || (state === "SrsActionRequired" && mode === "resume")) {
            const paid = run("pay")
            if (!paid) break
            if (paid.action) {
                notify("action", occurrenceId, null)
                break
            }
            continue
        }
        if (state === "SrsCharging") {
            if (!attempts().latestAuthorization(occurrence.paymentId)) {
                const asked = run("authorize")
                if (!asked) break
                if (asked.stopped) {
                    if (run("withdraw")?.action) notify("action", occurrenceId, null)
                    break
                }
            } else if (["pending", "unknown"].includes(attempts().stateOf(one(P, {paymentId: occurrence.paymentId})))) {
                const row = attempts().attemptOf(occurrence.paymentId)
                const recently = mode === "page" && row?.lastCheckDate && nowMs() - ms(row.lastCheckDate) < limits.lookupEveryMs
                const due = mode !== "page" || !recently
                if (!due) break
                attempts().lookup(occurrence.paymentId)
                attempts().checked(occurrence.paymentId)
            }
            const applied = run("apply")
            if (!applied || applied.state === "SrsCharging") break
            if (applied.notice) notify(applied.notice.kind, occurrenceId, applied.notice.paymentId)
            if (applied.state === "SrsPlaced") tellStaff(occurrenceId)
            continue
        }
        // a placed renewal's fulfillment runs from its approval; the job resumes one that stopped
        if (state === "SrsPlaced" && mode === "job") ensureFulfilled(occurrence)
        break
    }
    return one(OCC, {storeRenewalOccurrenceId: occurrenceId})
}
// The renewal's notice once its term is activated (ShopFulfillment.js, after the activation commits).
function renewedNotice(orderId) {
    const occurrence = orderId ? one(OCC, {orderId}) : null
    if (occurrence?.statusId !== "SrsActivated") return
    tellStaff(occurrence.storeRenewalOccurrenceId)
    notify("renewed", occurrence.storeRenewalOccurrenceId, null)
}
// A placed renewal whose approval came later (a hold released) or whose fulfillment stopped: Shop's fulfillment resumed.
function ensureFulfilled(occurrence) {
    const order = one(ORDER, {orderId: occurrence.orderId})
    if (!["OrderApproved", "OrderSent", "OrderProcessing", "OrderCompleted"].includes(order?.statusId)) return
    try {
        call("mantle.product.ShopFulfillmentServices.fulfill#ShopOrder", {orderId: occurrence.orderId})
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.error("Shop renewal " + occurrence.storeRenewalOccurrenceId + " fulfillment: " + firstLine(error.message))
    }
}
// run#Renewals (the run_StoreRenewals job, hourly): occurrences in flight (claimed, charging, placed) and retries that are
// due, each on its own, then the contracts whose renewal is due and whose period has no occurrence yet, claimed as the
// nightly create_RecurringOrders hand-off claims them (claimDue), so access does not lapse until the night (Shop F113); one
// that fails is named and the rest go on.
// The due contracts of a run (active: a past-due one already has its period's occurrence), oldest due first: the ones whose
// period already has an occurrence (in flight) are left out before the batch is cut, a page at a time, so many in-flight
// renewals never hold newly due ones back to the nightly hand-off (F148).
function dueContracts(batch) {
    const contracts = []
    for (let offset = 0, pages = 0; contracts.length < batch && pages < 20; pages++, offset += batch) {
        const page = Array.from(
            find(CONTRACT, {autoRenew: "Y", statusId: "ScsActive"})
                .condition("organizationPartyId", "is-not-null", null)
                .condition("cancelDate", "is-null", null)
                .condition("baseOrderId", "is-not-null", null)
                .condition("nextRenewalDate", "less-equals", ec.user.nowTimestamp)
                .orderBy("nextRenewalDate")
                .orderBy("storeRecurringContractId")
                .offset(offset)
                .limit(batch)
                .list()
        )
        for (const row of page)
            if (contracts.length < batch && !one(OCC, {storeRecurringContractId: row.storeRecurringContractId, periodStartDate: row.paidThroughDate}))
                contracts.push(row)
        if (page.length < batch) break
    }
    return contracts
}
function runRenewals(p) {
    const cf = ec.entity.conditionFactory
    const due = Array.from(
        find(OCC)
            .condition("organizationPartyId", "is-not-null", null)
            .condition(
                cf.makeCondition(
                    [
                        cf.makeCondition("statusId", "in", ["SrsClaimed", "SrsCharging", "SrsPlaced"]),
                        cf.makeCondition(
                            [
                                cf.makeCondition("statusId", "equals", "SrsRetry"),
                                cf.makeCondition("nextRetryDate", "less-equals", ec.user.nowTimestamp)
                            ],
                            "and"
                        )
                    ],
                    "or"
                )
            )
            .orderBy("createdDate")
            .limit(Number(p.limit || limits.batch))
            .list()
    )
    let advanced = 0,
        failed = 0
    for (const row of due) {
        try {
            advance(row.storeRenewalOccurrenceId, "job")
            advanced++
        } catch (error) {
            ec.message.clearErrors()
            failed++
            ec.logger.error("Shop renewal " + row.storeRenewalOccurrenceId + " failed: " + firstLine(error.message))
        }
    }
    // the due contracts, each claimed on its own
    const contracts = dueContracts(Number(p.limit || limits.batch))
    let claimed = 0
    for (const contract of contracts) {
        try {
            if (claimDue(contract, "job").occurrenceId) claimed++
        } catch (error) {
            ec.message.clearErrors()
            failed++
            ec.logger.error("Shop renewal of contract " + contract.storeRecurringContractId + " failed: " + firstLine(error.message))
        }
    }
    return {occurrences: due.length + claimed, advanced: advanced + claimed, failed}
}

// ===== the customer's changes =====
// change#SubscriptionMethod (ChangeMethod): another of the account's own cards, kept at one of the store's off-session
// gateways (its hosted setup validated it with the provider), with the customer's consent to renewal charges of it; a
// renewal waiting for the customer is tried again at once.
function changeSubscriptionMethod(p) {
    customerCalls()
    const reached = reach(p)
    const contract = contractReached(reached, p.contractId)
    checkRevision(contract, p.expectedRevision)
    if (contract.autoRenew !== "Y" || !renewableStates.includes(contract.statusId))
        refuse("Unprocessable", "NOT_RENEWING", "This subscription does not renew")
    const method = renewalMethods(reached.partyId, contract.productStoreId).find(
        row => row.paymentMethodId === text(p.paymentMethodId)
    )
    if (!method) invalid("paymentMethodId", "Choose one of your cards")
    if (!yes(p.consent)) invalid("consent", "Agree to renewal charges of this card")
    // which card is charged from now on asks a sign-in in the last five minutes (ASVS 7.5.3)
    ec.resource.script("component://mr-mantle/service/mantle/public/RecentSignIn.js").required()
    // committed in a transaction of its own (at the revision, under the contract's lock) before a waiting renewal's steps,
    // each in its own transaction, read it (review R1)
    const recorded = step("consent", {
        contractId: contract.storeRecurringContractId,
        expectedRevision: text(p.expectedRevision),
        paymentMethodId: method.paymentMethodId,
        visitId: ec.user.visitId || null
    })
    if (recorded.error) stepRefusal(recorded.error)
    // a renewal past its bound of customer resumptions today is not charged now: the job tries it with the new card a day
    // later (SEC-PSS-86), and the customer is told so
    const waiting = resumeWaiting(contract.storeRecurringContractId, null, true, true)
    const out = getSubscription(Object.assign({}, p, {contractId: contract.storeRecurringContractId}))
    if (waiting.limited)
        out.notice = {
            reasonCode: "RENEWAL_LATER",
            message:
                "Your card is saved. This renewal was already tried again today, so it is charged to this card tomorrow."
        }
    return out
}
// consent: the contract's card and the customer's consent to renewal charges of it, at its revision.
function consentStep(p) {
    const contract = find(CONTRACT, {storeRecurringContractId: p.contractId}).forUpdate(true).one()
    if (!ownership.owned(contract)) notAvailable()
    checkRevision(contract, p.expectedRevision)
    call("update#" + CONTRACT, {
        storeRecurringContractId: contract.storeRecurringContractId,
        paymentMethodId: p.paymentMethodId,
        consentDate: ec.user.nowTimestamp,
        consentMethodId: p.paymentMethodId,
        consentTermsVersion: contract.termsVersion || null,
        consentEvidence: lib.hash({
            contractId: contract.storeRecurringContractId,
            paymentMethodId: p.paymentMethodId,
            price: dec(contract.priceAmount).toString(),
            visitId: p.visitId || null,
            at: nowMs()
        }),
        // a card kept outside a purchase has no customer-initiated original of its own
        consentPaymentId: p.paymentMethodId === contract.consentMethodId ? contract.consentPaymentId : null,
        consentEndedReason: null,
        revision: Number(contract.revision || 1) + 1
    })
    return {}
}
// A step's refusal answered as the operation's own (its code and kind).
function stepRefusal(message) {
    if (/STALE_REVISION:/.test(message)) refuse("Conflict", "STALE_REVISION", "The subscription changed. Review it and try again")
    throw new Error(firstLine(message))
}
// The contract's renewals the customer can have tried again, each reopened in a transaction of its own (so the steps that
// follow, each in their own, see it) and advanced at once. Each is an off-session charge of the kept card, so the customer's
// own (customer) reopen a renewal at most mantle@shop-renewal-resumes times a day (SEC-PSS-86; staff retries are their
// own, StoreSubscriptions.js); with later, one past that bound is left to the job a day later (laterStep). {limited}: the
// renewals left waiting by that bound.
function resumeWaiting(contractId, occurrenceId = null, customer = false, later = false) {
    const contract = one(CONTRACT, {storeRecurringContractId: contractId})
    let limited = 0
    if (!ownership.owned(contract)) notAvailable()
    for (const row of rows(OCC, {storeRecurringContractId: contractId, organizationPartyId: contract.organizationPartyId}).filter(
        row => reopenable(contract, row) && (!occurrenceId || row.storeRenewalOccurrenceId === occurrenceId)
    )) {
        if (customer && !customerResumeAllowed(row.storeRenewalOccurrenceId)) {
            limited++
            if (later) {
                const scheduled = step("later", {occurrenceId: row.storeRenewalOccurrenceId})
                if (scheduled.error)
                    ec.logger.error("Shop renewal " + row.storeRenewalOccurrenceId + " not scheduled: " + firstLine(scheduled.error))
            }
            continue
        }
        const reopened = step("reopen", {occurrenceId: row.storeRenewalOccurrenceId})
        if (reopened.error) {
            ec.logger.error("Shop renewal " + row.storeRenewalOccurrenceId + " not reopened: " + firstLine(reopened.error))
            continue
        }
        if (!reopened.result.reopened) continue
        try {
            advance(row.storeRenewalOccurrenceId, "resume")
        } catch (error) {
            ec.message.clearErrors()
            ec.logger.error("Shop renewal " + row.storeRenewalOccurrenceId + " not resumed: " + firstLine(error.message))
        }
    }
    return {limited}
}
// A count limit of Mantle's conf (MoquiConf.xml, other/Limits.js): Infinity for 0, no limit.
const confLimit = name => ec.resource.script("component://mr-mantle/service/mantle/other/Limits.js").limit(name)
// Whether the customer may have a renewal charged again now: its resumptions in the last day are counted
// (mantle@shop-renewal-resumes).
function customerResumeAllowed(occurrenceId) {
    const limit = confLimit("shop-renewal-resumes")
    if (limit === Infinity) return true
    return ec.service
        .sync()
        .throwOnError(true)
        .name("org.moqui.public.AccountServices.record#Attempt")
        .parameters({input: {key: "shop-renewal-resume:" + occurrenceId, limit, windowMillis: 86400000}})
        .requireNewTransaction(true)
        .call().result.allowed
}
// The customer's renewal operations, which charge the kept card or start it, counted against the requester with the
// checkout's payment calls (mantle@shop-payment-calls in ten minutes).
function customerCalls() {
    const limit = confLimit("shop-payment-calls")
    if (limit === Infinity) return
    externalAccess().throttle("shop-payment", limit, "Wait a few minutes before changing your subscription again")
}
// reopen: under the contract's and occurrence's locks, a renewal the customer can have tried again due now (one whose
// retries ran out back to a retry, its next attempt counted as after the last).
function reopenStep(p) {
    const {contract, occurrence} = lockedOccurrence(p.occurrenceId)
    if (!occurrence || !reopenable(contract, occurrence)) return {}
    call("update#" + OCC, {
        storeRenewalOccurrenceId: occurrence.storeRenewalOccurrenceId,
        statusId: occurrence.statusId === "SrsFailed" ? "SrsRetry" : occurrence.statusId,
        nextRetryDate: ec.user.nowTimestamp
    })
    return {reopened: true}
}
// later: under the contract's and occurrence's locks, a renewal the customer can have tried again but not now (past its
// day's bound of resumptions) left to the job: a retry a day from now, with the contract's card then.
function laterStep(p) {
    const {contract, occurrence} = lockedOccurrence(p.occurrenceId)
    if (!occurrence || !reopenable(contract, occurrence)) return {}
    call("update#" + OCC, {
        storeRenewalOccurrenceId: occurrence.storeRenewalOccurrenceId,
        statusId: "SrsRetry",
        nextRetryDate: new Date(nowMs() + 86400000)
    })
    return {scheduled: true}
}
// resume#Renewal (ResolveRenewal): a renewal waiting for the customer or a retry, charged again now with the contract's
// card (a renewal in flight is answered as it is); without consent, or with a card of a gateway that is
// disabled or ended for the organization, it stays waiting (CONSENT_REQUIRED, GATEWAY_NOT_ENABLED).
function resumeRenewal(p) {
    customerCalls()
    const reached = reach(p)
    const contract = contractReached(reached, p.contractId)
    if (!consentHolds(contract))
        refuse("Unprocessable", "CONSENT_REQUIRED", "Choose a card and agree to renewal charges first", "paymentMethodId")
    if (chargeRefusal(contract))
        refuse("Unprocessable", GATEWAY_STOPPED, "This card cannot be charged any more: choose another card", "paymentMethodId")
    if (resumeWaiting(contract.storeRecurringContractId, null, true).limited)
        refuse("Tarpit", "RATE_LIMITED", "This renewal was tried again today. Try it again tomorrow")
    for (const row of rows(OCC, {storeRecurringContractId: contract.storeRecurringContractId, organizationPartyId: contract.organizationPartyId}).filter(row => row.statusId === "SrsCharging"))
        advance(row.storeRenewalOccurrenceId, "page")
    return getSubscription(Object.assign({}, p, {contractId: contract.storeRecurringContractId}))
}
// cancel#Subscription (CancelRenewal): future renewals stopped, access kept to the end of the paid term (no refund or
// immediate end: those are a separate financial action). A renewal whose payment is in flight must settle first
// (RENEWAL_IN_PROGRESS); one waiting for a retry or the customer is closed with no charge.
function cancelSubscription(p) {
    const reached = reach(p)
    const contract = contractReached(reached, p.contractId, true)
    checkRevision(contract, p.expectedRevision)
    if (contract.statusId === "ScsCancelled") return getSubscription(p)
    if (contract.autoRenew !== "Y" || !renewableStates.includes(contract.statusId))
        refuse("Unprocessable", "NOT_RENEWING", "This subscription does not renew")
    stopRenewal(contract, text(p.reason), true)
    return getSubscription(p)
}
// Future renewals of a contract stopped (cancel#Subscription, Commerce's cancel#RecurringContract, a refund of its latest
// term), the contract locked by the caller: its occurrences locked after it, as the renewal steps take them (review R2); one
// whose payment is in flight refused (RENEWAL_IN_PROGRESS: it must settle first) when refuseInFlight, else left to its next
// step, which closes it unless its payment was already asked; one waiting for a retry or the customer closed with no charge
// and its open order cancelled; cancel-at the paid-through date; the base no longer scheduled. Access is kept.
function stopRenewal(contract, reason, refuseInFlight = true) {
    const inFlight = row => row.statusId === "SrsPlaced" || (row.statusId === "SrsCharging" && !!row.paymentId)
    const occurrences = Array.from(find(OCC, {storeRecurringContractId: contract.storeRecurringContractId, organizationPartyId: contract.organizationPartyId}).forUpdate(true).list()).filter(
        row => !doneStates.includes(row.statusId)
    )
    if (refuseInFlight && occurrences.some(inFlight))
        refuse("Conflict", "RENEWAL_IN_PROGRESS", "A renewal payment is being processed. Try again in a few minutes")
    for (const row of occurrences.filter(row => !inFlight(row))) {
        const payment = row.paymentId ? one(P, {paymentId: row.paymentId}) : null
        // one the gateway has not answered stays for its lookup
        if (payment?.statusId === "PmntPromised" && !gatewaySends().unanswered(payment))
            call("update#" + P, {paymentId: payment.paymentId, statusId: "PmntCancelled"})
        if (row.orderId) {
            const order = one(ORDER, {orderId: row.orderId})
            if (order?.statusId === "OrderOpen") call("mantle.order.OrderServices.cancel#Order", {orderId: row.orderId})
        }
        call("update#" + OCC, {storeRenewalOccurrenceId: row.storeRenewalOccurrenceId, statusId: "SrsCancelled", nextRetryDate: null})
    }
    call("update#" + CONTRACT, {
        storeRecurringContractId: contract.storeRecurringContractId,
        statusId: "ScsCancelled",
        cancelDate: ec.user.nowTimestamp,
        cancelAtDate: contract.paidThroughDate,
        cancelReason: text(reason).slice(0, 255) || null,
        nextRenewalDate: null,
        revision: Number(contract.revision || 1) + 1
    })
    // the base is no longer scheduled: the native job never selects it again
    if (contract.baseOrderId) {
        const recurrence = find("mantle.order.OrderRecurrence", {orderId: contract.baseOrderId}).forUpdate(true).one()
        if (recurrence) {
            recurrence.set("recurCronExpression", null)
            recurrence.update()
        }
    }
}

// ===== refunds (from ShopFulfillment.js reconcileRefunded) =====
// The paid-access half of reconcile#RefundedItem: the terms a refunded, returned or charged-back line paid for are revoked
// through their resource's revoke service (the Forum's source-bound grant of that term only), never an independent grant or
// another contract's; the contract's paid-through date drops to what is still paid. {revoked}.
function revokeLine(orderId, orderItemSeqId) {
    let revoked = 0
    const contractIds = new Set()
    for (const sub of rows(SUBSCRIPTION, {orderId, orderItemSeqId})) {
        if (sub.accessRevokedDate) continue
        const resource = one(SUB + "SubscriptionResource", {subscriptionResourceId: sub.subscriptionResourceId})
        if (resource?.revokeAccessServiceName) call(resource.revokeAccessServiceName, {subscriptionId: sub.subscriptionId})
        const ends = ms(sub.thruDate) ?? Infinity
        call("update#" + SUBSCRIPTION, {
            subscriptionId: sub.subscriptionId,
            accessRevokedDate: ec.user.nowTimestamp,
            thruDate: ends > nowMs() ? ec.user.nowTimestamp : sub.thruDate
        })
        if (sub.resourceInstanceId) contractIds.add(sub.resourceInstanceId)
        revoked++
    }
    for (const contractId of contractIds) {
        const contract = find(CONTRACT, {storeRecurringContractId: contractId}).forUpdate(true).one()
        if (!contract) continue
        const paid = subscriptionsOf(contractId)
            .filter(sub => !sub.accessRevokedDate)
            .reduce((latest, sub) => Math.max(latest, ms(sub.thruDate) ?? 0), 0)
        call("update#" + CONTRACT, {
            storeRecurringContractId: contractId,
            paidThroughDate: paid ? new Date(paid) : ec.user.nowTimestamp,
            revision: Number(contract.revision || 1) + 1
        })
        // a refund of an automatic contract's latest term (its paid-through dropped) ends its renewal at the new paid-through
        // date, so a refunded buyer is never charged again; the buyer subscribes again to start over (Shop F112, the lead's
        // decision). A renewal whose payment is already in flight is left to settle.
        // (P12 review R1: every term refunded counts as dropped, also on a past-due contract whose paid-through had passed;
        // its paid-through moving to now must not open a new period to claim)
        const dropped = paid < (ms(contract.paidThroughDate) ?? 0)
        if (dropped && renewable(contract))
            stopRenewal(one(CONTRACT, {storeRecurringContractId: contractId}), "Renewal ended: the latest paid term was refunded", false)
    }
    return {revoked}
}

// ===== notices =====
// A charge though a refund cancelled the contract, told to the staff who look after the store's subscriptions, once for its payment.
// After the renewal's own step, in a transaction of its own: a notice that fails is logged and never stops the renewal. As the
// system: the customer's own request can have run the renewal, and is not the notice's sender, nor is a staff member who ran it
// left out. A contract that goes on, as nearly every one does, is not locked for it.
const CHARGED = "SubscriptionChargedAfterCancel"
function tellStaff(occurrenceId) {
    try {
        const occurrence = one(OCC, {storeRenewalOccurrenceId: occurrenceId})
        if (!isStopped(one(CONTRACT, {storeRecurringContractId: occurrence?.storeRecurringContractId}))) return
        const tell = () => step("tellStaff", {occurrenceId})
        // the fulfillment (renewedNotice) is the system already, where it is not asked for again
        const {error} = ec.user.userId ? ec.artifactExecution.runAsSystem(tell) : tell()
        if (error) throw new Error(error)
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.error("Shop renewal " + occurrenceId + " notice to staff not sent: " + firstLine(error.message))
    }
}
function tellStaffStep(p) {
    const {contract, occurrence} = lockedOccurrence(p.occurrenceId)
    if (!occurrence || !chargedAfterCancel(contract, occurrence)) return {told: false}
    const {paymentId, storeRecurringContractId: contractId} = occurrence
    const told = rows("moqui.security.user.NotificationMessage", {topic: CHARGED, recordEntityName: CONTRACT, recordId: contractId})
    if (told.some(row => lib.json(row.messageJson, {}).paymentId === paymentId)) return {told: false}
    const {amount, amountUomId} = one(P, {paymentId})
    const {notificationMessageId} = ec.resource.script("component://mr-mantle/service/mantle/account/Payables.js").execute("notify", {
        topic: CHARGED,
        permission: ["COMMERCE_SUBSCRIPTION_MANAGE", "COMMERCE_VIEW"],
        organizationPartyId: contract.organizationPartyId,
        among: userIds => admin().staffOf(contract.productStoreId, userIds),
        recordEntityName: CONTRACT,
        recordId: contractId,
        message: {
            contractId,
            paymentId,
            organizationPartyId: contract.organizationPartyId,
            organizationName: lib.partyName(contract.organizationPartyId),
            subscriptionName: productName(contract.productId),
            amountText: ec.l10n.formatCurrency(amount, amountUomId)
        }
    })
    // nothing is kept of a notice whose topic is not there
    if (!notificationMessageId)
        ec.logger.warn("Shop renewal " + p.occurrenceId + " notice to staff not kept: load the NotificationTopic " + CHARGED)
    return {told: !!notificationMessageId}
}
// in the renewal's mail of such a charge
const chargedAfterCancelText =
    "Your payment was sent before your subscription was cancelled, so this term is paid, your access goes on until its end, " +
    "and the subscription will not renew."
// the customer's primary email, else its account's unless disabled (get#PrimaryEmailAddress; Big-Reviews1 3.7)
const emailOf = partyId =>
    partyId ? call("mantle.party.ContactServices.get#PrimaryEmailAddress", {partyId}).emailAddress || null : null
// A renewal notice through the delivery ledger (CX-DELIVERY), once per event: a failed attempt's (PsetPaymentRetry, keyed by
// its payment), a renewal waiting for the customer's (keyed by the occurrence) and a renewal's (PsetSubscriptionRenewal).
// A store with no such email sends none; a failure is logged and never stops the renewal.
function notify(kind, occurrenceId, paymentId) {
    try {
        const occurrence = one(OCC, {storeRenewalOccurrenceId: occurrenceId})
        const contract = one(CONTRACT, {storeRecurringContractId: occurrence.storeRecurringContractId})
        const emailTypeEnumId = kind === "renewed" ? "PsetSubscriptionRenewal" : "PsetPaymentRetry"
        const email = rows("mantle.product.store.ProductStoreEmail", {
            productStoreId: contract.productStoreId,
            emailTypeEnumId
        }).find(row => lib.active(row) && row.emailTemplateId)
        const toAddress = emailOf(contract.customerPartyId)
        if (!email || !toAddress) return
        const store = one("mantle.product.store.ProductStore", {productStoreId: contract.productStoreId})
        const locale = store?.defaultLocale || one("mantle.public.PublicSite", {siteId: contract.siteId})?.locale || ec.user.locale
        // in a transaction of its own: a notice that cannot be queued never touches the renewal's
        lib.probe("mantle.party.MessageServices.queue#Delivery", {
            eventKey: "shopRenewal:" + kind + ":" + (paymentId || occurrenceId),
            sourceEnumId: "MdsrcShopRenewals",
            recipientPartyId: contract.customerPartyId,
            toAddress,
            templateKey: email.emailTemplateId,
            siteId: contract.siteId,
            productStoreId: contract.productStoreId,
            transactional: true,
            sendNow: true,
            bodyParameters: {
                title:
                    kind === "renewed"
                        ? "Your subscription renewed"
                        : kind === "action"
                          ? "Your subscription needs a card"
                          : "Your renewal payment did not go through",
                storeName: store?.storeName || "",
                subscriptionName: productName(contract.productId),
                amount: ec.l10n.formatCurrency(dec(contract.priceAmount), contract.currencyUomId),
                paidThrough: lib.dateText(contract.paidThroughDate),
                nextRetry: occurrence.statusId === "SrsRetry" ? lib.dateText(occurrence.nextRetryDate) : "",
                note:
                    kind === "renewed" && chargedAfterCancel(contract, occurrence)
                        ? ec.l10n.localize(chargedAfterCancelText, String(locale))
                        : "",
                subscriptionUrl: publicApps().pageUrl(contract.siteId, "shop", "/Subscriptions/" + contract.storeRecurringContractId)
            }
        })
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.error("Shop renewal " + occurrenceId + " notice " + kind + " not queued: " + firstLine(error.message))
    }
}

const steps = {
    claim: claimStep,
    prepare: prepareStep,
    pay: payStep,
    authorize: authorizeStep,
    withdraw: withdrawStep,
    apply: applyStep,
    tellStaff: tellStaffStep,
    failed: failedStep,
    consent: consentStep,
    reopen: reopenStep,
    later: laterStep
}
const operations = {
    getSubscriptions,
    getSubscription,
    beginSubscriptionPurchase,
    changeSubscriptionMethod,
    cancelSubscription,
    resumeRenewal,
    storeRecurringOffer,
    dispatch,
    runRenewals,
    shopManaged: p => ({shopManaged: shopManaged(p.orderId)}),
    runStep: p => {
        if (!steps[p.step]) throw new Error("Unknown Shop renewal step " + p.step)
        return steps[p.step](p) || {}
    }
}
;({
    // ShopCheckout.js: the checkout's subscription, its submit check and its freeze
    checkoutView,
    submitCheck,
    freezeValues,
    // ShopFulfillment.js: Shop's paid-access orders, a renewal's source, activation and the refund's half
    shopManaged,
    renewalSourceOf,
    activate,
    renewedNotice,
    revokeLine,
    // StoreAdmin.js: the subscriptions readiness
    readiness,
    advance,
    // run#Renewals' due batch (F148)
    dueContracts,
    // StoreSubscriptions.js (Commerce P12, the staff part): the contract's terms and states, its consent, the renewals that
    // can be tried again, stopping its renewal and the coordinator's resumption
    limits,
    stateTexts,
    renewableStates,
    doneStates,
    termOf,
    termText,
    currentOffers,
    offSessionGateways,
    subscriptionsOf,
    accessActive,
    consentHolds,
    chargeRefusal,
    chargedAfterCancel,
    reopenable,
    stopRenewal,
    resumeWaiting,
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown Shop subscription operation " + op)
        return operations[op](parameters || {})
    }
})
