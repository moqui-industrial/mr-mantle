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
//   (requireFor), and is removed here and at the gateway once the order's payments are done (removeDone).
// - A gateway's own page does not say which card came from it, and it goes on taking one until its time is over, whatever this server
//   knows of its window. So only a card that was not at the gateway when the entry was opened counts, and once the page of an entry is
//   given out no other entry begins there for the customer, in BOSS or the Shop (customerPage), until its card is found or its time
//   is over (endOthers). One's own entry for the same order goes on in place of a new one (goOn). A card that could still be of two
//   entries is for this order only when one of them is. With fields each entry has its own label at the gateway.
// - An answer that is lost, a window closed too early and a card saved just before the time was over are found by the job
//   (finishAll), which asks the gateway again.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {blank, rowsIn, textOrNull: text, yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const G = ec.resource.script("component://mr-mantle/service/mantle/ext/account/gateway/GatewayLib.js")
const gatewaySends = () => ec.resource.script("component://mr-mantle/service/mantle/account/GatewaySends.js")
const testGateways = () => ec.resource.script("component://mr-mantle/service/mantle/account/TestGateways.js")
const {find, one, rows, call, denied, ms, active} = lib
const L = value => ec.l10n.localize(value)
const ENTRY = "mantle.account.method.PaymentCardEntry"
const CONFIG = "mantle.account.method.PaymentGatewayConfig"
const METHOD = "mantle.account.method.PaymentMethod"
const PAYMENT = "mantle.account.payment.Payment"
const OPEN = "PceOpen",
    SENT = "PceSent",
    UNKNOWN = "PceUnknown",
    DONE = "PceDone",
    ENDED = "PceEnded"
const live = [OPEN, SENT, UNKNOWN]
const MINUTE = 60000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
// a card may still be on its way at the gateway for this long after the page's time was over
const LATE = 2 * MINUTE
// a token on its way to be stored is waited for this long before the gateway is asked about it
const STORING = MINUTE
// a page that waits for an answer that is not known has the gateway asked this often at most
const ASKED = MINUTE / 6
// a card of one order that no payment names is removed after this
const UNUSED = DAY
// and one of an order that is not placed after this
const NOT_PLACED = 30 * DAY
const unplacedOrders = ["OrderOpen", "OrderRequested", "OrderProposed"]
const waitingPayments = ["PmntProposed", "PmntPromised", "PmntDeclined"]
const activePayments = ["PmntProposed", "PmntPromised", "PmntAuthorized", "PmntDeclined"]
const finishedOrders = ["OrderCompleted", "OrderCancelled", "OrderRejected"]

const now = () => ms(ec.user.nowTimestamp)
const past = (date, wait = 0) => date != null && now() - ms(date) >= wait
const nameOf = config => config.description || config.paymentGatewayConfigId
const labelOf = entry => "card-entry-" + entry.paymentCardEntryId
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
    order: L("Use it for this order only. It is removed once the order is paid.")
})

// ===== the gateway's cards =====
// {known, cards} of the customer, or of the entry's label; known false when the gateway could not say.
function cardsOf(config, entry) {
    try {
        const out = call(config.cardFindServiceName, {
            paymentGatewayConfigId: config.paymentGatewayConfigId,
            partyId: entry.partyId,
            entryLabel: labelled(config) ? labelOf(entry) : null,
            sentDate: entry.sentDate
        })
        return {known: out.known === true, cards: Array.from(out.cards || [])}
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.warn(
            "Card entry " + entry.paymentCardEntryId + ": the gateway could not be asked: " + G.clip(error.message, 200)
        )
        return {known: false, cards: []}
    }
}
const isKept = (config, card) =>
    find(METHOD, {
        paymentGatewayConfigId: config.paymentGatewayConfigId,
        gatewayCustomerId: card.gatewayCustomerId,
        gatewayCimId: card.gatewayCimId
    }).count() > 0
// The payment methods of the cards, each with the entry's agreement: the first on the entry itself, any other, typed in the same
// window, on an entry of its own.
function keepCards(config, entry, cards) {
    cards.forEach((card, index) => {
        const paymentMethodId = G.createCardMethod(
            entry.partyId,
            {
                paymentGatewayConfigId: config.paymentGatewayConfigId,
                gatewayCimId: card.gatewayCimId,
                gatewayCustomerId: card.gatewayCustomerId,
                firstNameOnAccount: card.firstNameOnAccount,
                lastNameOnAccount: card.lastNameOnAccount,
                companyNameOnAccount: card.companyNameOnAccount,
                postalContactMechId: entry.postalContactMechId,
                thruDateSetAuto: entry.keepCard === "Y" ? null : "Y"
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
        if (index === 0) change(entry, values)
        else
            ec.entity
                .makeValue(ENTRY)
                .setAll(Object.assign(lib.map(entry), values, {paymentCardEntryId: null, lastUpdatedStamp: null}))
                .setSequencedIdPrimary()
                .create()
    })
    return entry
}
const liveEntries = (paymentGatewayConfigId, partyId) => rowsIn(ENTRY, "statusId", live, {paymentGatewayConfigId, partyId})
// Whether a new card at the gateway is left for another live entry of the customer that it could be of. A payer's own entry
// (payerCard), which has no list of the cards there were before, leaves it to a page's entry; one that keeps its card leaves it to one
// for this order only; and both wait while a payment is storing its card, whose answer says which it is.
function leftToAnother(entry) {
    const others = liveEntries(entry.paymentGatewayConfigId, entry.partyId).filter(
        row => row.paymentCardEntryId !== entry.paymentCardEntryId && row.statusId !== OPEN
    )
    if (entry.knownReferences == null) return others.some(row => row.knownReferences != null)
    return others.some(row =>
        row.knownReferences == null
            ? row.statusId === SENT && !past(row.sentDate, LATE)
            : entry.keepCard === "Y" && row.keepCard === "N"
    )
}
// What became of a live entry, asked of its gateway: a new card is kept, and an entry that can have none any more ends. last ends one
// whose page was never given out, for another to begin.
function settle(paymentCardEntryId, last = false) {
    const entry = locked(paymentCardEntryId)
    if (!live.includes(entry.statusId)) return entry
    const timeOver = past(entry.expiresDate)
    if (entry.statusId === OPEN)
        return last || timeOver || entry.closedDate ? ended(entry, timeOver ? L("Time ran out") : L("No card was added")) : entry
    const config = configOf(entry.paymentGatewayConfigId)
    if (labelled(config) && entry.statusId === SENT && !past(entry.sentDate, STORING)) return entry
    if (!labelled(config) && leftToAnother(entry)) return entry
    const found = cardsOf(config, entry)
    const before = new Set(lib.json(entry.knownReferences, []))
    const added = found.cards.filter(card => !before.has(card.gatewayCimId) && !isKept(config, card))
    if (added.length) return keepCards(config, entry, added)
    // a closed window is no end of a page: it may be open elsewhere
    const over = labelled(config) || past(entry.expiresDate, LATE)
    if (found.known && over)
        return ended(entry, L(labelled(config) ? "No card was added" : "No new card was added. It may be on file already"))
    return labelled(config) && entry.statusId === SENT ? change(entry, {statusId: UNKNOWN}) : entry
}

// ===== an entry =====
// The caller's own entry, for no agent.
function own(paymentCardEntryId, lock = false) {
    if (ec.llm.inAgentRun()) denied("AGENT_REFUSED", "A card is added by a person")
    const key = {paymentCardEntryId: String(paymentCardEntryId || "")}
    const entry = lock ? locked(key.paymentCardEntryId) : one(ENTRY, key)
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
    const config = configOf(p.paymentGatewayConfigId)
    const values = {
        partyId,
        organizationPartyId: p.organizationPartyId,
        userId,
        orderId: p.orderId,
        orderPartSeqId: p.orderPartSeqId,
        postalContactMechId: can.kind === "fields" ? p.postalContactMechId : null,
        keepCard,
        consentText: consentTexts(partyId)[keepCard === "Y" ? "keep" : "order"]
    }
    const paymentCardEntryId = goOn(config, values, can.minutes) || begin(config, values, can.minutes)
    return {paymentCardEntryId, gatewayName: can.gatewayName, minutes: can.minutes}
}
// One's own entry for the same order whose page may still take a card goes on, so a card of either window has the one agreement. It
// becomes one for this order only when that is asked now, and never the other way round. Its id, or null when there is none.
function goOn(config, values, minutes) {
    if (labelled(config)) return null
    const {keepCard, consentText} = values
    const found = liveEntries(config.paymentGatewayConfigId, values.partyId).find(
        row =>
            row.statusId === SENT &&
            row.knownReferences != null &&
            ["userId", "orderId", "orderPartSeqId"].every(name => (row[name] || null) === (values[name] || null)) &&
            (keepCard === "N" || row.keepCard === "Y")
    )
    if (!found) return null
    return apart(() => {
        const entry = settle(found.paymentCardEntryId)
        if (!live.includes(entry.statusId)) return null
        change(entry, {keepCard, consentText, closedDate: null, expiresDate: new Date(now() + minutes * MINUTE)})
        return entry.paymentCardEntryId
    })
}
// A new entry, once no other can have a card of the customer there: its id.
function begin(config, values, minutes) {
    const {partyId} = values
    const start = now()
    const paymentCardEntryId = apart(() => {
        const value = ec.entity.makeValue(ENTRY).setAll(
            Object.assign(
                {
                    statusId: OPEN,
                    paymentGatewayConfigId: config.paymentGatewayConfigId,
                    openedDate: new Date(start),
                    expiresDate: new Date(start + minutes * MINUTE)
                },
                values
            )
        )
        value.setSequencedIdPrimary().create()
        return value.paymentCardEntryId
    })
    // the new entry is there for others from here on, so of two opened at the same moment one at least sees the other
    try {
        endOthers(config, partyId, paymentCardEntryId)
        if (!labelled(config)) {
            const found = cardsOf(config, {paymentCardEntryId, partyId})
            if (!found.known) denied("GATEWAY_UNAVAILABLE", nameOf(config) + " could not be reached; try again in a moment")
            const knownReferences = JSON.stringify(found.cards.map(card => card.gatewayCimId))
            apart(() => change(locked(paymentCardEntryId), {knownReferences}))
        }
    } catch (error) {
        apart(() => ended(locked(paymentCardEntryId), String(error.message).replace(/^[A-Z_]+: /, "")))
        throw error
    }
    return paymentCardEntryId
}
// The other live entries of the customer at the gateway, each asked about: with labels only one's own matter. At a gateway's page one
// that may still take a card is waited for, whoever's it is; one's own whose page was never given out ends.
function endOthers(config, partyId, paymentCardEntryId) {
    const others = liveEntries(config.paymentGatewayConfigId, partyId).filter(
        row => row.paymentCardEntryId !== paymentCardEntryId
    )
    for (const row of others) {
        const mine = row.userId === ec.user.userId
        if (!mine && labelled(config)) continue
        const entry = apart(() => settle(row.paymentCardEntryId, mine))
        if (!live.includes(entry.statusId)) continue
        const until = ms(entry.expiresDate) + (entry.statusId === OPEN ? 0 : LATE)
        if (!labelled(config) && until > now()) denied("CARD_ENTRY_BUSY", busyText(entry, until))
        // what was sent and not answered is not sent a second time, and a page that is not read yet may have a card
        denied(
            "CARD_ENTRY_PENDING",
            nameOf(config) + " has not said yet what became of the card before this one. Try again in a few minutes"
        )
    }
}
// Whose page is waited for, and until when: to the minute after it.
function busyText(entry, until) {
    const partyOf = userId => (userId ? one("moqui.security.UserAccount", {userId})?.partyId : null)
    const time = ec.l10n.format(new Date(until + MINUTE - 1), "HH:mm")
    if (partyOf(ec.user.userId) === entry.partyId)
        return "A card is being added for you at the payment provider. Try again after " + time
    const onOrder = entry.orderId ? " on order " + entry.orderId : ""
    const others =
        partyOf(entry.userId) === entry.partyId
            ? "The customer is adding a card themselves"
            : userName(entry.userId) + " is adding a card for this customer"
    const what =
        entry.userId === ec.user.userId
            ? "The card page you opened for this customer" + onOrder + " may still save a card"
            : others
    return what + ". Try again when that is done, or after " + time + ". Until then use another way to pay"
}
function userName(userId) {
    const user = one("moqui.security.UserAccount", {userId})
    return user?.userFullName || user?.username || "Another user"
}
// page#CardEntry: what the user's window shows to take the card. Asked again (the window was loaded again) it is given anew.
function page(p) {
    const entry = own(p.paymentCardEntryId, true)
    if (![OPEN, SENT].includes(entry.statusId) || past(entry.expiresDate) || entry.closedDate)
        denied("CARD_ENTRY_OVER", "Time ran out, or the card was added already. Press New card again")
    const config = configOf(entry.paymentGatewayConfigId)
    if (labelled(config) && entry.statusId === SENT) denied("CARD_ENTRY_PENDING", "The card is being saved")
    const returnKey = entry.returnKey || ec.user.randomString(32)
    const returnUrl = text(p.returnUrl)
    const out = call(config.cardEntryServiceName, {
        paymentGatewayConfigId: config.paymentGatewayConfigId,
        partyId: entry.partyId,
        checkOnly: false,
        siteUrl: siteUrlOf(p),
        returnUrl: returnUrl && returnUrl + (returnUrl.includes("?") ? "&" : "?") + "returnKey=" + encodeURIComponent(returnKey)
    })
    if (out.reasonCode) {
        ec.logger.warn("Card entry " + entry.paymentCardEntryId + ": " + G.clip(out.reasonText, 200))
        denied("GATEWAY_UNAVAILABLE", nameOf(config) + " could not show its card page. Close this window and try again")
    }
    change(
        entry,
        Object.assign(
            {returnKey, expiresDate: new Date(now() + (Number(out.minutes) || 15) * MINUTE)},
            labelled(config) ? {} : {statusId: SENT, sentDate: ec.user.nowTimestamp}
        )
    )
    return {
        gatewayName: nameOf(config),
        cardOwnerName: lib.partyName(entry.partyId),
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
            entryLabel: labelOf(entry),
            paymentToken,
            postalContactMechId: entry.postalContactMechId
        })
    } catch (error) {
        ec.message.clearErrors()
        ec.logger.warn("Card entry " + paymentCardEntryId + ": storing the card failed: " + G.clip(error.message, 200))
        out = {}
    }
    if (out.stored === true && out.card) keepCards(config, locked(paymentCardEntryId), [out.card])
    else if (out.stored === false)
        apart(() =>
            change(locked(paymentCardEntryId), {
                statusId: OPEN,
                sentDate: null,
                reasonText: G.clip(out.reasonText || L("The card was not accepted"))
            })
        )
    else apart(() => change(locked(paymentCardEntryId), {statusId: UNKNOWN}))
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
            reasonText: L(p.windowState === "returned" ? "No new card was added. It may be on file already" : "No card was added")
        })
    return out
}

// ===== a card of one order =====
// The payment methods of a customer that are theirs for anything, without those of one order.
function ordinary(methods) {
    const only = orderOnly(methods.map(row => row.paymentMethodId))
    return methods.filter(row => !only.has(row.paymentMethodId))
}
// The payment methods among these that are for one order alone: a map of the method to its order.
function orderOnly(paymentMethodIds) {
    const ids = Array.from(paymentMethodIds || []).filter(Boolean)
    return new Map(
        (ids.length ? rowsIn(ENTRY, "paymentMethodId", ids, {keepCard: "N"}) : []).map(row => [row.paymentMethodId, row.orderId])
    )
}
const removedText = "The card the customer gave for this order only was removed. Add a card again"
const isRemoved = paymentMethodId => {
    const method = one(METHOD, {paymentMethodId})
    return !!method && (!active(method) || !method.gatewayCimId)
}
// The order's payments that wait for a card of it that was removed, for its placing: each is said, and not sent. One that the others
// leave no room for, as when another card took its place, needs none.
function removedCards(orderId) {
    const waiting = rows(PAYMENT, {orderId}).filter(row => row.paymentMethodId && waitingPayments.includes(row.statusId))
    const only = orderOnly(waiting.map(row => row.paymentMethodId))
    if (!only.size) return []
    const {exceedsOrder} = ec.resource.script("component://mr-mantle/service/mantle/order/OrderFacts.js")
    const {displayPayments} = ec.resource.script("component://mr-mantle/service/mantle/order/OrderGroups.js")
    const order = one("mantle.order.OrderHeader", {orderId})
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
// A card of one order whose payments are done, that no payment names a day after it was added, or whose order was not placed in 30
// days, removed here and at the gateway. One that is not placed keeps it while a payment is authorized with it, or may be at the
// gateway; a payment only promised with it waits for another card (requireFor, removedCards).
// Its payment method keeps the gateway's reference until the gateway confirmed it is gone (each gateway's rule after
// delete#PaymentMethod), and is asked again until then. True once it is gone.
function removeDone(paymentCardEntryId) {
    const entry = locked(paymentCardEntryId)
    if (entry.removedDate) return true
    const {paymentMethodId} = entry
    const method = () => one(METHOD, {paymentMethodId})
    const kept = method()
    if (kept?.gatewayCimId) {
        const waiting = rows(PAYMENT, {paymentMethodId}).filter(row => activePayments.includes(row.statusId))
        const {statusId} = one("mantle.order.OrderHeader", {orderId: entry.orderId}) || {}
        const authorized = waiting.some(row => row.statusId === "PmntAuthorized")
        const orderDone = finishedOrders.includes(statusId) && !authorized
        const neverPlaced =
            unplacedOrders.includes(statusId) &&
            past(entry.openedDate, NOT_PLACED) &&
            !authorized &&
            !waiting.some(row => gatewaySends().standing(row) || gatewaySends().unanswered(row))
        if (waiting.length ? !orderDone && !neverPlaced : active(kept) && !past(entry.finishedDate, UNUSED)) return false
        // delete#PaymentMethod waits for every payment that is not done, which a declined one of such an order never is: the
        // method is ended before it, and the gateway's rule after it removes the card of an ended method
        if (waiting.length) call("update#" + METHOD, {paymentMethodId, thruDate: ec.user.nowTimestamp})
        call("mantle.account.PaymentMethodServices.delete#PaymentMethod", {paymentMethodId})
    }
    if (method()?.gatewayCimId) {
        if (past(entry.finishedDate, 2 * DAY))
            ec.logger.error(
                "The card of payment method " +
                    paymentMethodId +
                    " (customer " +
                    entry.partyId +
                    ", card entry " +
                    paymentCardEntryId +
                    ") is not removed at gateway " +
                    entry.paymentGatewayConfigId
            )
        return false
    }
    change(entry, {removedDate: ec.user.nowTimestamp})
    return true
}

// ===== the job =====
// Looked at again after a quarter of the time since it began, most at the most.
const turn = (row, since, most) => row.lookupDate == null || past(row.lookupDate, Math.min((now() - ms(row[since])) / 4, most))
const due = row =>
    row.statusId === OPEN
        ? past(row.expiresDate) || row.closedDate != null
        : turn(row, "sentDate", DAY) &&
          (row.statusId === UNKNOWN ||
              past(row.expiresDate, LATE) ||
              past(row.closedDate, LATE) ||
              (past(row.sentDate, STORING) && labelled(configOf(row.paymentGatewayConfigId) || {})))
// An entry whose gateway cannot say goes on for GIVE_UP; an administrator reads of it after a day.
const GIVE_UP = 30 * DAY
function settleLate(paymentCardEntryId) {
    const entry = settle(paymentCardEntryId)
    if (!live.includes(entry.statusId)) return entry.statusId === DONE
    if (past(entry.openedDate, DAY))
        ec.logger.error(
            "Card entry " +
                paymentCardEntryId +
                " of customer " +
                entry.partyId +
                ": gateway " +
                entry.paymentGatewayConfigId +
                " has not said whether it keeps a card of it" +
                (labelled(configOf(entry.paymentGatewayConfigId)) ? ", label " + labelOf(entry) : "")
        )
    if (past(entry.openedDate, GIVE_UP)) ended(entry, "The gateway never said whether it keeps the card")
    return false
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
    each(
        list({statusId: DONE, keepCard: "N", removedDate: null}).filter(row => turn(row, "finishedDate", HOUR)),
        "removed",
        removeDone
    )
    return out
}

// ===== the customer's own page =====
// The page of a gateway where a customer keeps a card themselves (AuthorizeNet.js hostedProfileForm), with an entry as staff's have:
// work() makes the page.
function customerPage({paymentGatewayConfigId, partyId, minutes}, work) {
    const config = configOf(paymentGatewayConfigId)
    if (!config.cardFindServiceName) denied("NO_VAULT", nameOf(config) + " does not keep cards")
    const values = {partyId, userId: ec.user.userId, keepCard: "Y", consentText: L("The customer keeps the card for later.")}
    const going = goOn(config, values, minutes)
    const paymentCardEntryId = going || begin(config, values, minutes)
    const given = () =>
        apart(() =>
            change(locked(paymentCardEntryId), {
                statusId: SENT,
                sentDate: ec.user.nowTimestamp,
                expiresDate: new Date(now() + minutes * MINUTE)
            })
        )
    // before the page is asked for, as nothing here says so when the rest of the call fails
    given()
    try {
        const out = work()
        given()
        return out
    } catch (error) {
        if (!going) apart(() => ended(locked(paymentCardEntryId), String(error.message).replace(/^[A-Z_]+: /, "")))
        throw error
    }
}
// The customer came back from it: their new card is kept, unless it could be of another entry. {added}, the entries that have a card.
function customerReturned({paymentGatewayConfigId, partyId}) {
    const mine = liveEntries(paymentGatewayConfigId, partyId).filter(
        row => row.userId === ec.user.userId && !row.orderId && row.knownReferences != null && row.statusId === SENT
    )
    const settled = mine.map(({paymentCardEntryId}) =>
        apart(() => {
            change(locked(paymentCardEntryId), {closedDate: ec.user.nowTimestamp})
            return settle(paymentCardEntryId)
        })
    )
    return {added: settled.filter(entry => entry.statusId === DONE).length}
}

// ===== a card the payer keeps while they pay =====
// The payment method of a card the payer keeps at a gateway by their own agreement (GatewayLib.js submitBrowserToken): work(entryLabel)
// stores it and answers {paymentMethodId}. Its entry is there before, so when the answer is lost, or the payment method is rolled back
// with the rest of the payment, the job finds the card at the gateway. A gateway that lists no cards has no entry.
function payerCard(payment, paymentGatewayConfigId, work) {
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
            closedDate: at
        })
        value.setSequencedIdPrimary().create()
        return lib.map(value)
    })
    const {paymentCardEntryId} = entry
    let stored
    try {
        stored = work(labelOf(entry))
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
// The customer keeps a card themselves that staff added for one order: it is an ordinary one from here on.
function keptByCustomer(paymentMethodId) {
    const entries = rows(ENTRY, {paymentMethodId, keepCard: "N"})
    if (!entries.length) return
    for (const {paymentCardEntryId} of entries)
        change(locked(paymentCardEntryId), {keepCard: "Y", consentText: L("The customer keeps the card for later.")})
    call("update#" + METHOD, {paymentMethodId, thruDateSetAuto: null})
}

// The entries of an organization's customers whose card the gateway may have and has not said, sent before a time: for the list of
// what its gateways owe an answer about (GatewaySends.js openOf).
function unanswered({organizationPartyId, before, limit}) {
    const query = find(ENTRY, {organizationPartyId, statusId: UNKNOWN}).condition("sentDate", "less-than", before)
    return Array.from(query.orderBy("sentDate").limit(limit).list()).map(row => ({
        fromPartyId: row.partyId,
        paymentGatewayConfigId: row.paymentGatewayConfigId,
        sentDate: row.sentDate,
        referenceNum: labelOf(row)
    }))
}

// add#EnteredTestCard: a card chosen on the page of the local test gateway, for the caller's own entry there.
function addTestCard(p) {
    const entry = own(p.paymentCardEntryId)
    if (entry.statusId !== SENT) denied("CARD_ENTRY_OVER", "Time ran out, or the card was added already")
    const {paymentGatewayConfigId, partyId} = entry
    ec.resource
        .script("component://mr-mantle/service/mantle/account/PaymentTestCards.js")
        .execute("add", {paymentGatewayConfigId, partyId, choice: p.choice})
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
    customerPage,
    customerReturned,
    payerCard,
    keptByCustomer,
    unanswered,
    execute: (op, p) => {
        if (!operations[op]) throw new Error("Unknown card entry operation " + op)
        return trusted(operations[op])(p)
    }
})
