// This software is in the public domain under CC0 1.0 Universal plus a
// Grant of Patent License.
//
// To the extent possible under law, the author(s) have dedicated all
// copyright and related and neighboring rights to this software to the
// public domain worldwide. This software is distributed without any
// warranty.
//
// You should have received a copy of the CC0 Public Domain Dedication
// along with this software (see the LICENSE.md file). If not, see
// <http://creativecommons.org/publicdomain/zero/1.0/>.

// A new card a user adds for a customer, typed at the payment gateway and never here.
//
// - The gateway takes the card in a page of its own (kind page) or in its fields in a page of ours (kind fields), as its
//   prepare#CardEntry says. The masked card and the references a payment method keeps come from what the gateway answers this server,
//   never from the browser: a window that says it is done only has the gateway asked.
// - open is for a service that has decided who may add a card for whom (SalesOrderCards.js): it is no service itself.
//   page, store and status are for the user who opened the entry, and for no agent.
// - An entry (PaymentCardEntry) keeps what the customer agreed to. A card that is for its order alone is used for nothing else
//   (requireFor), and is removed here and at the gateway once the order is done with it (doneWith). The agreement is of the entry's
//   record at the gateway, not of a payment method's id: a card edited here is a new payment method of the same record.
// - Each entry has a record of its own at the gateway, under a label nobody else has (entryLabel): a customer record made for it alone,
//   whose page is given out, or the vault customer that its token is stored as. Whatever card is in it is the entry's, with the
//   entry's agreement, whenever it is found and whoever else adds a card. The party's own customer record there is the customer's:
//   the Shop's page and a payment whose payer keeps the card (payerCard) add to it, and staff never do.
// - An answer that is lost, a window closed too early and a card saved at the last moment are found by the job (finishAll), which asks
//   the gateway again.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {blank, rowsIn, textOrNull: text, unique, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const G = ec.resource.script("component://mr-mantle/service/mantle/ext/account/gateway/GatewayLib.js")
const gatewaySends = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
const gatewayCards = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewayCards.js")
const testGateways = () => ec.resource.script("component://mr-mantle/service/mantle/account/TestGateways.js")
const {find, one, rows, call, denied, ms, active} = lib
const L = value => ec.l10n.localize(value)
const ENTRY = "mantle.account.method.PaymentCardEntry"
const CONFIG = "mantle.account.method.PaymentGatewayConfig"
const METHOD = "mantle.account.method.PaymentMethod"
const PAYMENT = "mantle.account.payment.Payment"
const ORDER = "mantle.order.OrderHeader"
const OPEN = "PceOpen",
    SENT = "PceSent",
    UNKNOWN = "PceUnknown",
    DONE = "PceDone",
    ENDED = "PceEnded"
const live = [OPEN, SENT, UNKNOWN]
const MINUTE = 60000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
// the job looks for the card of a page this long after its window was closed or its time was over
const LATE = 2 * MINUTE
// a page can surely save no card any more this long after its time was over; the gateway does not say when
const PAGE_OVER = DAY
// a token on its way to be stored is waited for this long before the gateway is asked about it
const STORING = MINUTE
// a page that waits for an answer that is not known has the gateway asked this often at most
const ASKED = MINUTE / 6
// a card of one order that no payment names is removed after this, one of an order that is not placed after NOT_PLACED, and one of a
// completed order that still owes after COMPLETED
const UNUSED = DAY
const NOT_PLACED = 30 * DAY
const COMPLETED = 60 * DAY
// how long the cards a customer has at the gateway are read for before a payment goes on without
const READ_SECONDS = 5
const unplacedOrders = ["OrderOpen", "OrderRequested", "OrderProposed"]
const waitingPayments = ["PmntProposed", "PmntPromised", "PmntDeclined"]
const voidPayments = ["PmntCancelled", "PmntVoid"]

const now = () => ms(ec.user.nowTimestamp)
const past = (date, wait = 0) => date != null && now() - ms(date) >= wait
const nameOf = config => config.description || config.paymentGatewayConfigId
// A label for an entry's record at the gateway, at most 20 characters: Authorize.Net's limit of a merchantCustomerId. A gateway
// account may be shared, and a reloaded database uses ids again, so the id alone is not enough.
const newLabel = paymentCardEntryId =>
    "card-" + String(paymentCardEntryId).slice(-8) + "-" + ec.user.randomString(6).replace(/[^A-Za-z0-9]/g, "x")
// whether the gateway's fields give a token that is stored under the entry's label
const labelled = config => !!config.cardStoreServiceName
const keeps = config => !!(config?.cardEntryServiceName && config.cardFindServiceName)

// Work of its own: what it stores stays, whatever becomes of the call.
function apart(work) {
    const was = ec.artifactExecution.disableAuthz()
    try {
        return ec.transaction.runRequireNew(null, "Error keeping a card entry", work)
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
const configOf = paymentGatewayConfigId => (paymentGatewayConfigId ? one(CONFIG, {paymentGatewayConfigId}) : null)
const locked = paymentCardEntryId => find(ENTRY, {paymentCardEntryId}).forUpdate(true).one()
function change(entry, values) {
    entry.setAll(values)
    entry.update()
    return entry
}
const ended = (entry, reasonText) =>
    change(entry, {statusId: ENDED, finishedDate: ec.user.nowTimestamp, reasonText: G.clip(reasonText)})

// ===== whether a gateway takes a new card =====
const siteUrlOf = p => text(p.siteUrl) || (ec.web ? ec.web.getWebappRootUrl(true, null) : null)
const no = (code, reasonText, adminText = "") => ({ready: false, code, reasonText, adminText})
// {ready, gatewayName, minutes, kind}, or ready false with the reason to read (reasonText), its code and what an administrator
// reads (adminText). It asks nothing of the gateway.
function availability(p) {
    const config = configOf(p.paymentGatewayConfigId)
    if (!config) return no("NO_GATEWAY", L("There is no payment gateway for cards"))
    const name = nameOf(config)
    const testRefusal = testGateways().refusal(config)
    const setUp = adminText => no("NOT_SET_UP", name + " " + L("is not fully set up. Ask an administrator"), adminText)
    if (testRefusal) return setUp(testRefusal.replace(/^[A-Z_]+: /, ""))
    if (!keeps(config)) return no("NO_VAULT", name + " " + L("does not keep cards"))
    const binding = one("mantle.account.method.PaymentGatewayOrganization", {
        organizationPartyId: p.organizationPartyId,
        paymentGatewayConfigId: config.paymentGatewayConfigId
    })
    if (binding && (binding.disabled === "Y" || !active(binding)))
        return setUp(name + " is not enabled for " + lib.partyName(p.organizationPartyId))
    const told = call(config.cardEntryServiceName, {
        paymentGatewayConfigId: config.paymentGatewayConfigId,
        checkOnly: true,
        siteUrl: siteUrlOf(p)
    })
    if (told.reasonCode === "NOT_HTTPS") return no("NOT_HTTPS", L("Open BOSS at its https address"), told.reasonText)
    if (told.reasonCode) return setUp(told.reasonText)
    if (told.currencyUomId && p.currencyUomId && told.currencyUomId !== p.currencyUomId)
        return no(
            "OTHER_CURRENCY",
            name + " " + L("takes") + " " + told.currencyUomId + ", " + L("this order is in") + " " + p.currencyUomId
        )
    return {ready: true, gatewayName: name, kind: told.kind, minutes: Number(told.minutes) || 15}
}
// The two things a customer may agree to, in the words staff read and the entry keeps.
const consentTexts = partyId => ({
    keep: L("Keep it for later orders.") + " " + lib.partyName(partyId) + " " + L("agreed."),
    order: L(
        "Use it for this order only. It is removed when the order is paid in full or cancelled, after a day if no payment uses it, " +
            "after 30 days if the order is not placed, and at the latest 60 days after the order is completed."
    )
})

// ===== the gateway's cards =====
// {known, cards} of the entry's own record there, or of the customer's when it has none; known false when the gateway could not say.
function cardsOf(config, {partyId, entryLabel, gatewayCustomerId, sentDate}, withinSeconds = null) {
    try {
        const out = call(config.cardFindServiceName, {
            paymentGatewayConfigId: config.paymentGatewayConfigId,
            partyId,
            entryLabel,
            gatewayCustomerId,
            sentDate,
            withinSeconds
        })
        return {known: out.known === true, cards: Array.from(out.cards || [])}
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.warn("The cards of customer " + partyId + " could not be asked of the gateway: " + G.clip(error.message, 200))
        return {known: false, cards: []}
    }
}
// Removes the entry's own customer record at the gateway with whatever is in it: true once it is gone, or where a card is all there
// is of it.
function removeRecord(config, {partyId, entryLabel, gatewayCustomerId}) {
    if (!entryLabel || !config?.cardRemoveServiceName) return true
    const {paymentGatewayConfigId, cardRemoveServiceName} = config
    return call(cardRemoveServiceName, {paymentGatewayConfigId, partyId, entryLabel, gatewayCustomerId}).removed === true
}
// The payment methods of the cards that have none yet, each with the entry's agreement: the first on the entry itself, any other, from
// the same page, on a copy of it. How many.
function keepCards(config, entry, cards) {
    // in the customer's own record, their page may be keeping the same card now
    if (!entry.entryLabel && cards.length) G.lockCustomer(entry.partyId, config.paymentGatewayConfigId)
    const added = cards.filter(card => !G.isKept(config.paymentGatewayConfigId, card))
    for (const card of added) {
        const paymentMethodId = G.createCardMethod(
            entry.partyId,
            {
                paymentGatewayConfigId: config.paymentGatewayConfigId,
                gatewayCimId: card.gatewayCimId,
                gatewayCustomerId: card.gatewayCustomerId,
                firstNameOnAccount: card.firstNameOnAccount,
                lastNameOnAccount: card.lastNameOnAccount,
                companyNameOnAccount: card.companyNameOnAccount,
                postalContactMechId: entry.postalContactMechId
            },
            lib.lastFour(card.lastFour),
            card.creditCardTypeEnumId,
            card.expireDate
        )
        G.record(
            {gw: {id: config.paymentGatewayConfigId}, operationEnumId: "PgoStoreCim", paymentMethodId},
            {resultSuccess: "Y", reasonMessage: "Card added by " + entry.userId, referenceNum: card.gatewayCimId}
        )
        const values = {statusId: DONE, paymentMethodId, finishedDate: ec.user.nowTimestamp, reasonText: null}
        if (entry.entryLabel) values.gatewayCustomerId = card.gatewayCustomerId
        // the vault customer of a token has one card, so nothing more is looked for
        if (labelled(config)) values.pageOverDate = values.finishedDate
        if (entry.statusId !== DONE) change(entry, values)
        else
            ec.entity
                .makeValue(ENTRY)
                .setAll(
                    Object.assign(lib.map(entry), values, {
                        paymentCardEntryId: null,
                        lastUpdatedStamp: null,
                        pageOverDate: values.finishedDate
                    })
                )
                .setSequencedIdPrimary()
                .create()
    }
    return added.length
}
// What became of a live entry, asked of its gateway: a new card is kept, and an entry that can have none any more ends.
function settle(paymentCardEntryId) {
    const entry = locked(paymentCardEntryId)
    if (!live.includes(entry.statusId)) return entry
    if (entry.statusId === OPEN) {
        const timeOver = past(entry.expiresDate)
        return timeOver || entry.closedDate ? ended(entry, L(timeOver ? "Time ran out" : "No card was added")) : entry
    }
    const config = configOf(entry.paymentGatewayConfigId)
    if (labelled(config) && entry.statusId === SENT && !past(entry.sentDate, STORING)) return entry
    const found = cardsOf(config, entry)
    if (keepCards(config, entry, newCards(entry, found.cards))) return entry
    if (!found.known) return labelled(config) && entry.statusId === SENT ? change(entry, {statusId: UNKNOWN}) : entry
    // a closed window is no end of a page: it may be open elsewhere
    const isPage = entry.entryLabel && !labelled(config)
    if (isPage && !(past(entry.expiresDate, PAGE_OVER) && removeRecord(config, entry))) return entry
    return ended(entry, L("No card was added"))
}
// Of the cards at the gateway those of the entry: all in a record of its own. In the customer's record only one that was not there
// before is of a payment, and none when that is not known.
function newCards({entryLabel, knownReferences}, cards) {
    if (entryLabel) return cards
    const known = lib.json(knownReferences, null)
    return known ? cards.filter(card => !known.includes(card.gatewayCimId)) : []
}

// ===== an entry =====
// The caller's own entry, for no agent.
function own(paymentCardEntryId) {
    if (ec.llm.inAgentRun()) denied("AGENT_REFUSED", "A card is added by a person")
    const entry = one(ENTRY, {paymentCardEntryId: String(paymentCardEntryId || "")})
    if (!entry || !ec.user.userId || entry.userId !== ec.user.userId)
        denied("CARD_ENTRY_UNAVAILABLE", "This card entry is not available; press New card again")
    return entry
}
// A new entry for a customer at a gateway, by a service that has checked that the user may add the card: {paymentCardEntryId}.
// p: paymentGatewayConfigId, partyId, organizationPartyId, orderId, orderPartSeqId, keepCard, postalContactMechId, currencyUomId
// and siteUrl. An entry of one order needs the order.
function open(p) {
    if (ec.llm.inAgentRun()) denied("AGENT_REFUSED", "A card is added by a person")
    const {userId} = ec.user
    if (!userId) denied("PERMISSION_DENIED", "Sign in to add a card")
    const {partyId} = p
    const can = availability(p)
    if (!can.ready) denied(can.code, can.reasonText)
    const keepCard = yes(p.keepCard) ? "Y" : "N"
    if (blank(p.keepCard) || (keepCard === "N" && !p.orderId)) denied("CONSENT_REQUIRED", "Choose what the customer agreed to")
    const start = now()
    const paymentCardEntryId = apart(() => {
        const value = ec.entity.makeValue(ENTRY).setAll({
            statusId: OPEN,
            paymentGatewayConfigId: p.paymentGatewayConfigId,
            partyId,
            organizationPartyId: p.organizationPartyId,
            userId,
            orderId: p.orderId,
            orderPartSeqId: p.orderPartSeqId,
            postalContactMechId: can.kind === "fields" ? p.postalContactMechId : null,
            keepCard,
            consentText: consentTexts(partyId)[keepCard === "Y" ? "keep" : "order"],
            openedDate: new Date(start),
            expiresDate: new Date(start + can.minutes * MINUTE)
        })
        value.setSequencedIdPrimary()
        value.set("entryLabel", newLabel(value.paymentCardEntryId))
        value.create()
        return value.paymentCardEntryId
    })
    return {paymentCardEntryId, gatewayName: can.gatewayName, minutes: can.minutes}
}
// page#CardEntry: what the user's window shows to take the card. Asked again (the window was loaded again) it is given anew, for the
// same record at the gateway.
function page(p) {
    const {paymentCardEntryId} = own(p.paymentCardEntryId)
    // a page counts as given out before it is asked for: when the answer is lost, or this call fails, its record is still looked at
    // and removed
    const {entry, config} = apart(() => {
        const entry = locked(paymentCardEntryId)
        const config = configOf(entry.paymentGatewayConfigId)
        if (![OPEN, SENT].includes(entry.statusId) || past(entry.expiresDate) || entry.closedDate)
            denied("CARD_ENTRY_OVER", "Time ran out, or the card was added already. Press New card again")
        if (labelled(config) && entry.statusId === SENT) denied("CARD_ENTRY_PENDING", "The card is being saved")
        change(
            entry,
            Object.assign(
                {returnKey: entry.returnKey || ec.user.randomString(32)},
                labelled(config) ? {} : {statusId: SENT, sentDate: ec.user.nowTimestamp}
            )
        )
        return {entry: lib.map(entry), config}
    })
    const returnUrl = text(p.returnUrl)
    const {partyId, entryLabel, gatewayCustomerId, returnKey} = entry
    const out = call(config.cardEntryServiceName, {
        paymentGatewayConfigId: config.paymentGatewayConfigId,
        partyId,
        entryLabel,
        gatewayCustomerId,
        checkOnly: false,
        siteUrl: siteUrlOf(p),
        returnUrl: returnUrl && returnUrl + (returnUrl.includes("?") ? "&" : "?") + "returnKey=" + encodeURIComponent(returnKey)
    })
    if (out.reasonCode) {
        ec.logger.warn("Card entry " + paymentCardEntryId + ": " + G.clip(out.reasonText, 200))
        denied("GATEWAY_UNAVAILABLE", nameOf(config) + " could not show its card page. Close this window and try again")
    }
    change(
        locked(paymentCardEntryId),
        Object.assign(
            {expiresDate: new Date(now() + (Number(out.minutes) || 15) * MINUTE)},
            out.gatewayCustomerId ? {gatewayCustomerId: out.gatewayCustomerId} : {}
        )
    )
    return {
        gatewayName: nameOf(config),
        cardOwnerName: lib.partyName(partyId),
        kind: out.kind,
        pageUrl: out.pageUrl,
        pageFields: out.pageFields,
        fieldsName: out.fieldsName,
        fieldValues: out.fieldValues,
        hosts: out.hosts
    }
}
// check#CardEntryReturn: refuses a return that is not from the page this server gave out for the entry.
function cameBack(p) {
    const {returnKey} = own(p.paymentCardEntryId)
    if (!returnKey || returnKey !== text(p.returnKey))
        denied("CARD_ENTRY_UNAVAILABLE", "This card entry is not available; press New card again")
    return {}
}
// Whether the text is a card number: 13 to 19 digits, spaced or not, that pass the card check.
function isCardNumber(value) {
    const digits = String(value).replace(/[ -]/g, "")
    if (!/^\d{13,19}$/.test(digits)) return false
    const sum = Array.from(digits)
        .reverse()
        .map((digit, index) => Number(digit) * (index % 2 ? 2 : 1))
        .reduce((total, digit) => total + (digit > 9 ? digit - 9 : digit), 0)
    return sum % 10 === 0
}
// The token of a gateway's fields: a few short texts, none of them a card number.
function tokenOf(paymentToken) {
    const values = Object.entries(paymentToken || {}).filter(([, value]) => value != null && value !== "")
    if (!values.length || values.length > 6 || values.some(([, value]) => typeof value !== "string" || value.length > 8000))
        denied("TOKEN_REQUIRED", "The card was not taken. Enter it again")
    if (values.some(([, value]) => isCardNumber(value)))
        denied("CARD_NUMBER_REFUSED", "A card number is given to the payment gateway only, never to this server")
    return Object.fromEntries(values)
}
// store#CardEntry: the token of the gateway's fields stored under the entry's label. The entry says it was sent before it is, so an
// answer that is lost is looked for by the label and nothing is sent twice. A refused card leaves the entry open for another try.
function store(p) {
    const {paymentCardEntryId} = own(p.paymentCardEntryId)
    const paymentToken = tokenOf(p.paymentToken)
    const {entry, config} = apart(() => {
        const entry = locked(paymentCardEntryId)
        const config = configOf(entry.paymentGatewayConfigId)
        if (entry.statusId !== OPEN || !labelled(config))
            denied("CARD_ENTRY_OVER", "Time ran out, or the card was sent already. Close this window")
        change(entry, {statusId: SENT, sentDate: ec.user.nowTimestamp})
        return {entry: lib.map(entry), config}
    })
    let out
    try {
        out = call(config.cardStoreServiceName, {
            paymentGatewayConfigId: config.paymentGatewayConfigId,
            partyId: entry.partyId,
            entryLabel: entry.entryLabel,
            paymentToken,
            postalContactMechId: entry.postalContactMechId
        })
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.warn("Card entry " + paymentCardEntryId + ": storing the card failed: " + G.clip(error.message, 200))
        out = {}
    }
    // after a slow answer the job, or a status, may have looked for the card already
    const waiting = values =>
        apart(() => {
            const entry = locked(paymentCardEntryId)
            if (entry.statusId === SENT) change(entry, values)
        })
    if (out.stored === true && out.card) keepCards(config, locked(paymentCardEntryId), [out.card])
    else if (out.stored === false)
        waiting({statusId: OPEN, sentDate: null, reasonText: G.clip(out.reasonText || L("The card was not accepted"))})
    else waiting({statusId: UNKNOWN})
    return stateOf(one(ENTRY, {paymentCardEntryId}))
}
// What a page shows of an entry: state open, waiting (at the gateway), unknown, done or ended.
const states = {[OPEN]: "open", [SENT]: "waiting", [UNKNOWN]: "unknown", [DONE]: "done", [ENDED]: "ended"}
const stateOf = entry => ({
    state: states[entry.statusId],
    paymentMethodId: entry.paymentMethodId || "",
    reasonText: entry.statusId === DONE ? "" : entry.reasonText || ""
})
// status#CardEntry: what became of the entry. windowState returned or closed, from the window, has the gateway asked: the card is
// kept, or there is none, which a later look may still find.
function status(p) {
    const {paymentCardEntryId} = own(p.paymentCardEntryId)
    if (!["returned", "closed"].includes(p.windowState)) {
        let entry = one(ENTRY, {paymentCardEntryId})
        if (entry.statusId === UNKNOWN && past(entry.lookupDate ?? entry.sentDate, ASKED)) {
            entry = settle(paymentCardEntryId)
            if (entry.statusId === UNKNOWN) change(entry, {lookupDate: ec.user.nowTimestamp})
        }
        return stateOf(entry)
    }
    let entry = locked(paymentCardEntryId)
    if (live.includes(entry.statusId) && !entry.closedDate) change(entry, {closedDate: ec.user.nowTimestamp})
    entry = settle(paymentCardEntryId)
    const out = stateOf(entry)
    if (entry.statusId === SENT && !labelled(configOf(entry.paymentGatewayConfigId)))
        return Object.assign(out, {
            state: "ended",
            reasonText: L("No card was added")
        })
    return out
}

// ===== a card of one order =====
// The payment methods of a customer that are theirs for anything, without those of one order.
function ordinary(methods) {
    const only = orderOnly(methods.map(row => row.paymentMethodId))
    return methods.filter(row => !only.has(row.paymentMethodId))
}
// The payment methods among these that are for one order alone, by the record at the gateway they are of: a map of the method to its
// order.
function orderOnly(paymentMethodIds) {
    const methods = rowsIn(METHOD, "paymentMethodId", unique(paymentMethodIds)).filter(row => row.gatewayCustomerId)
    const entries = rowsIn(ENTRY, "gatewayCustomerId", unique(methods.map(row => row.gatewayCustomerId)), {keepCard: "N"})
    return new Map(
        methods.flatMap(method => {
            const entry = entries.find(row =>
                ["gatewayCustomerId", "paymentGatewayConfigId"].every(name => row[name] === method[name])
            )
            return entry ? [[method.paymentMethodId, entry.orderId]] : []
        })
    )
}
const removedText = "The card the customer gave for this order only was removed. Add a card again"
// Whether a card is gone: an ended method whose card has a newer one here, as after an edit, is not.
function isRemoved(paymentMethodId) {
    const method = one(METHOD, {paymentMethodId})
    if (!method || (active(method) && method.gatewayCimId)) return false
    const {paymentGatewayConfigId, gatewayCustomerId, gatewayCimId} = method
    return !gatewayCimId || !rows(METHOD, {paymentGatewayConfigId, gatewayCustomerId, gatewayCimId}).some(row => active(row))
}
// The order's payments that wait for a card of it that was removed, for its placing: each is said, and not sent. One that the others
// leave no room for, as when another card took its place, needs none.
function removedCards(orderId) {
    const waiting = rows(PAYMENT, {orderId}).filter(row => row.paymentMethodId && waitingPayments.includes(row.statusId))
    const only = orderOnly(waiting.map(row => row.paymentMethodId))
    if (!only.size) return []
    const {exceedsOrder} = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
    const {displayPayments} = ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js")
    const order = one(ORDER, {orderId})
    const payments = displayPayments(orderId)
    const removed = waiting.filter(
        row => only.has(row.paymentMethodId) && isRemoved(row.paymentMethodId) && !exceedsOrder(order, payments, row.paymentId)
    )
    for (const {paymentId} of removed) ec.message.addMessage("Payment " + paymentId + ": " + L(removedText), "warning")
    return removed.map(row => row.paymentId)
}
// Refuses a method whose card the customer gave for another order, or for this one and that was removed since.
function requireFor(paymentMethodId, orderId) {
    const only = paymentMethodId ? orderOnly([paymentMethodId]) : new Map()
    if (only.size && only.get(paymentMethodId) !== orderId)
        denied("CARD_OF_ONE_ORDER", "The customer gave this card for order " + only.get(paymentMethodId) + " only")
    if (only.size && isRemoved(paymentMethodId)) denied("CARD_REMOVED", removedText)
}
// Whether the cards of a one-order entry are done with: its order is cancelled or rejected; it is paid in full, and no payment of it
// is promised, authorized or without its gateway's answer; it was completed COMPLETED ago, whatever it still owes; it is not placed
// NOT_PLACED after the entry, and none of the cards' payments is at the gateway; or no payment names them after UNUSED. A deposit ends
// nothing, as the rest may be taken with the card.
function doneWith(entry, paymentMethodIds) {
    const {orderId} = entry
    const order = one(ORDER, {orderId})
    if (!order || ["OrderCancelled", "OrderRejected"].includes(order.statusId)) return true
    if (order.statusId === "OrderCompleted" && past(order.completedDate ?? order.lastUpdatedStamp, COMPLETED)) return true
    const atGateway = row =>
        row.statusId === "PmntAuthorized" || !!gatewaySends().standing(row) || !!gatewaySends().unanswered(row)
    const uses = rowsIn(PAYMENT, "paymentMethodId", paymentMethodIds).filter(row => !voidPayments.includes(row.statusId))
    if (unplacedOrders.includes(order.statusId) && past(entry.openedDate, NOT_PLACED) && !uses.some(atGateway)) return true
    const {paymentTotals} = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
    const {displayPayments} = ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js")
    const payments = displayPayments(orderId)
    const {captured} = paymentTotals(payments)
    const paid = captured.compare(0) > 0 && captured.compare(order.grandTotal ?? 0) >= 0
    const open = payments.some(row => ["PmntProposed", "PmntPromised", "PmntAuthorized"].includes(row.statusId))
    if (paid && !open && !rows(PAYMENT, {orderId}).some(atGateway)) return true
    return !uses.length && past(entry.finishedDate, UNUSED)
}
// The payment methods of a one-order entry's record at the gateway: its cards, and what became of them by an edit.
const methodsOf = ({paymentGatewayConfigId, gatewayCustomerId}) =>
    gatewayCustomerId ? rows(METHOD, {paymentGatewayConfigId, gatewayCustomerId}) : []
// The cards of a one-order entry removed here and at the gateway once they are done with. A payment method keeps the gateway's
// reference until the gateway confirmed that the card is gone (GatewayCards.js), and is asked again until
// then; then the entry's own record there goes, with any card in it that nobody saw. True once all is gone.
function removeDone(paymentCardEntryId) {
    const entry = locked(paymentCardEntryId)
    if (entry.removedDate) return true
    const {paymentGatewayConfigId, gatewayCustomerId} = entry
    const kept = methodsOf(entry)
    if (
        kept.some(row => row.gatewayCimId && active(row)) &&
        !doneWith(
            entry,
            kept.map(row => row.paymentMethodId)
        )
    )
        return false
    // delete#PaymentMethod leaves the card for every payment that is not done, which one of such an order may never be: each
    // method is ended here, and its card removed whatever payments name it
    const going = kept.filter(row => row.gatewayCimId)
    for (const {paymentMethodId, thruDate} of going)
        call("update#" + METHOD, {paymentMethodId, thruDate: thruDate || ec.user.nowTimestamp})
    for (const {paymentMethodId} of going) gatewayCards().remove(paymentMethodId)
    if (methodsOf(entry).some(row => row.gatewayCimId) || !removeRecord(configOf(paymentGatewayConfigId), entry)) {
        if (past(entry.finishedDate, COMPLETED))
            ec.logger.error(
                "The card of customer " +
                    entry.partyId +
                    " for order " +
                    entry.orderId +
                    " (card entry " +
                    paymentCardEntryId +
                    ") is not removed at gateway " +
                    paymentGatewayConfigId
            )
        return false
    }
    change(entry, {removedDate: ec.user.nowTimestamp})
    // the entries of the other cards of its record
    if (gatewayCustomerId)
        find(ENTRY, {paymentGatewayConfigId, gatewayCustomerId, removedDate: null}).updateAll({removedDate: ec.user.nowTimestamp})
    return true
}

// ===== the job =====
// Looked at again after a quarter of the time since it began, at most a day, and a week once the gateway was silent for SILENT.
const SILENT = 30 * DAY
const turn = (row, since, most = past(row[since], SILENT) ? 7 * DAY : DAY) =>
    row.lookupDate == null || past(row.lookupDate, Math.min((now() - ms(row[since])) / 4, most))
const due = row =>
    row.statusId === OPEN
        ? past(row.expiresDate) || row.closedDate != null
        : turn(row, "sentDate") &&
          (row.statusId === UNKNOWN ||
              past(row.expiresDate, LATE) ||
              past(row.closedDate, LATE) ||
              (past(row.sentDate, STORING) && labelled(configOf(row.paymentGatewayConfigId) || {})))
// An entry whose gateway cannot say goes on until it does: an administrator reads of it after two days, and those who handle the
// organization's payments are told once, after SILENT.
function settleLate(paymentCardEntryId) {
    const entry = settle(paymentCardEntryId)
    if (!live.includes(entry.statusId)) return entry.statusId === DONE
    if (past(entry.expiresDate, 2 * DAY))
        ec.logger.error(
            "Card entry " +
                paymentCardEntryId +
                " of customer " +
                entry.partyId +
                ": gateway " +
                entry.paymentGatewayConfigId +
                " has not said whether it keeps a card of it" +
                (entry.entryLabel ? ", label " + entry.entryLabel : "")
        )
    if (past(entry.openedDate, SILENT) && (entry.lookupDate == null || ms(entry.lookupDate) < ms(entry.openedDate) + SILENT))
        tellFinance(entry)
    return false
}
function tellFinance({paymentCardEntryId, organizationPartyId, paymentGatewayConfigId, partyId, entryLabel}) {
    if (!organizationPartyId) return
    const said = L("The gateway has not said for 30 days whether it keeps a new card; look for it there")
    ec.resource.script("component://mr-mantle/service/mantle/account/Payables.js").execute("notify", {
        topic: "PaymentFoundLate",
        permission: ["PAYMENT_VIEW", "PAYMENT_EDIT"],
        organizationPartyId,
        recordEntityName: ENTRY,
        recordId: paymentCardEntryId,
        message: {
            organizationPartyId,
            // it opens the gateway's transactions, as there is no payment
            unsaved: true,
            paymentId: "",
            text:
                said +
                ": " +
                [nameOf(configOf(paymentGatewayConfigId) || {paymentGatewayConfigId}), lib.partyName(partyId), entryLabel]
                    .filter(Boolean)
                    .join(" · ")
        }
    })
}
// A card typed in a page whose first card is kept already: looked for when the page can save no more, until the gateway has said. A card
// of one order needs no look, as its record is removed as a whole.
const pagesOver = () =>
    Array.from(
        find(ENTRY, {statusId: DONE, keepCard: "Y", pageOverDate: null})
            .condition("gatewayCustomerId", "is-not-null", null)
            .condition("expiresDate", "less-than", new Date(now() - PAGE_OVER))
            .orderBy("lookupDate NULLS FIRST")
            .list()
    ).filter(row => turn(row, "expiresDate"))
function lookOnceMore(paymentCardEntryId) {
    const entry = locked(paymentCardEntryId)
    const config = configOf(entry.paymentGatewayConfigId)
    const found = cardsOf(config, entry)
    const added = keepCards(config, entry, found.cards)
    if (found.known) change(entry, {pageOverDate: ec.user.nowTimestamp})
    return added > 0
}
// finish#CardEntries: the entries nobody waits for any more, and the cards of one order whose order is done, each in a transaction of
// its own: {added, removed, failed}. Each row looked at goes to the end, one that failed or still waits too, so every row has its turn.
function finishAll(p) {
    const limit = Number(p.limit) || 100
    const out = {added: 0, removed: 0, failed: 0}
    const each = (found, name, work) => {
        for (const {paymentCardEntryId} of found.slice(0, limit)) {
            let failed = null
            const tried = step => {
                try {
                    return apart(step)
                } catch (error) {
                    failed = error
                    ec.message.clearErrors()
                    ec.logger.error("Card entry " + paymentCardEntryId + " was not finished: " + G.clip(error.message, 300))
                }
            }
            if (tried(() => work(paymentCardEntryId))) out[name]++
            tried(() => change(locked(paymentCardEntryId), {lookupDate: ec.user.nowTimestamp}))
            if (failed) out.failed++
        }
    }
    const list = conditions => Array.from(find(ENTRY, conditions).orderBy("lookupDate NULLS FIRST").orderBy("openedDate").list())
    each(live.flatMap(statusId => list({statusId})).filter(due), "added", settleLate)
    each(pagesOver(), "added", lookOnceMore)
    each(
        list({statusId: DONE, keepCard: "N", removedDate: null}).filter(row => turn(row, "finishedDate", HOUR)),
        "removed",
        removeDone
    )
    return out
}

// ===== a card the payer keeps while they pay =====
// The payment method of a card the payer keeps at a gateway by their own agreement (GatewayLib.js submitBrowserToken): work(entryLabel)
// stores it and answers {paymentMethodId}. Its entry is there before, so when the answer is lost, or the payment method is rolled back
// with the rest of the payment, the job finds the card at the gateway: by its label, or as one that was not in the customer's record
// before (knownReferences, read before the payment was locked). A gateway that lists no cards has no entry.
function payerCard(payment, paymentGatewayConfigId, knownReferences, work) {
    const config = configOf(paymentGatewayConfigId)
    if (!config.cardFindServiceName) return work(null)
    const at = ec.user.nowTimestamp
    const entry = apart(() => {
        const value = ec.entity.makeValue(ENTRY).setAll({
            statusId: SENT,
            paymentGatewayConfigId,
            partyId: payment.fromPartyId,
            organizationPartyId: payment.toPartyId,
            userId: ec.user.userId,
            orderId: payment.orderId,
            orderPartSeqId: payment.orderPartSeqId,
            keepCard: "Y",
            consentText: L("The customer keeps the card for later."),
            openedDate: at,
            expiresDate: at,
            sentDate: at,
            closedDate: at,
            knownReferences
        })
        value.setSequencedIdPrimary()
        if (labelled(config)) value.set("entryLabel", newLabel(value.paymentCardEntryId))
        value.create()
        return lib.map(value)
    })
    const {paymentCardEntryId} = entry
    let stored
    try {
        stored = work(entry.entryLabel)
    } catch (error) {
        const reasonText = G.clip(String(error.message).replace(/^[A-Z_]+: /, ""))
        apart(() => {
            if (error.lost === false) ended(locked(paymentCardEntryId), reasonText)
            else change(locked(paymentCardEntryId), {statusId: UNKNOWN, reasonText})
        })
        throw error
    }
    change(locked(paymentCardEntryId), {
        statusId: DONE,
        paymentMethodId: stored.paymentMethodId,
        finishedDate: ec.user.nowTimestamp
    })
    return stored
}
// The references of the cards a customer has in their own record at a gateway, for payerCard: a JSON list, or null when they were not
// read in time or have no part in it, as at a gateway with a label for each card.
function knownReferences(paymentGatewayConfigId, partyId) {
    const config = configOf(paymentGatewayConfigId)
    if (!config?.cardFindServiceName || labelled(config)) return null
    const {known, cards} = cardsOf(config, {partyId}, READ_SECONDS)
    return known ? JSON.stringify(cards.map(card => card.gatewayCimId)) : null
}
// The entries of an organization's customers whose card the gateway may have and has not said, sent before a time: for the list of
// what its gateways owe an answer about (GatewaySends.js openOf).
function unanswered({organizationPartyId, before, limit}) {
    const query = find(ENTRY, {organizationPartyId, statusId: UNKNOWN}).condition("sentDate", "less-than", before)
    return Array.from(query.orderBy("sentDate").limit(limit).list()).map(row => ({
        fromPartyId: row.partyId,
        paymentGatewayConfigId: row.paymentGatewayConfigId,
        sentDate: row.sentDate,
        referenceNum: row.entryLabel
    }))
}

// add#EnteredTestCard: a card chosen on the page of the local test gateway, for the caller's own entry there.
function addTestCard(p) {
    const entry = own(p.paymentCardEntryId)
    if (entry.statusId !== SENT) denied("CARD_ENTRY_OVER", "Time ran out, or the card was added already")
    const {paymentGatewayConfigId, partyId, entryLabel} = entry
    ec.resource
        .script("component://mr-mantle/service/mantle/account/PaymentTestCards.js")
        .execute("add", {paymentGatewayConfigId, partyId, entryLabel, choice: p.choice})
    return {}
}

// The rows and the methods here are the module's own to write, once it has checked whose entry it is.
const trusted = work => p => {
    const was = ec.artifactExecution.disableAuthz()
    try {
        return work(p || {})
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
const operations = {page, cameBack, store, status, finishAll, addTestCard}
;({
    availability: trusted(availability),
    consentTexts,
    open: trusted(open),
    orderOnly,
    ordinary,
    requireFor,
    removedCards,
    knownReferences: trusted(({paymentGatewayConfigId, partyId}) => knownReferences(paymentGatewayConfigId, partyId)),
    payerCard,
    unanswered,
    execute: (op, p) => {
        if (!operations[op]) throw new Error("Unknown card entry operation " + op)
        return trusted(operations[op])(p)
    }
})
