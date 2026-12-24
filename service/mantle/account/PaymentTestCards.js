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

// The local test gateway's vault: new cards (CardEntries.js) with no card number anywhere. Its page, and its fields, are buttons that
// choose one of the test cards (choices), so the whole way can be tried and shown without a processor and on http. A gateway with
// cardStoreServiceName shows fields, any other its own page.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, denied} = lib
const CARD = "mantle.account.method.PaymentGatewayTestCard"
const CONFIG = "mantle.account.method.PaymentGatewayConfig"
const cards = {
    visa: {lastFour: "1111", expireDate: "12/2030", creditCardTypeEnumId: "CctVisa"},
    mastercard: {lastFour: "4444", expireDate: "10/2031", creditCardTypeEnumId: "CctMastercard"}
}
// What the fields' buttons send as their token, beside a card's name: what a gateway may do with it.
const refusals = {
    refused: "The card was declined",
    expired: "Time ran out. Enter the card again"
}
const configOf = paymentGatewayConfigId => {
    const config = one(CONFIG, {paymentGatewayConfigId})
    if (config?.paymentGatewayTypeEnumId !== "PgtTest") denied("GATEWAY_NOT_AVAILABLE", "This is not a test gateway")
    return config
}
const cardOf = row => {
    const [creditCardTypeEnumId] = Object.values(cards)
        .filter(card => card.lastFour === row.lastFour)
        .map(card => card.creditCardTypeEnumId)
    return {
        gatewayCimId: "TEST-CARD-" + row.testCardId,
        gatewayCustomerId: "TEST-" + (row.entryLabel || row.partyId),
        lastFour: row.lastFour,
        expireDate: row.expireDate,
        creditCardTypeEnumId
    }
}
function prepare({paymentGatewayConfigId, returnUrl, checkOnly}) {
    const fields = !!configOf(paymentGatewayConfigId).cardStoreServiceName
    const out = {kind: fields ? "fields" : "page", minutes: 15}
    if (checkOnly) return out
    return fields
        ? Object.assign(out, {fieldsName: "test", fieldValues: {}, hosts: []})
        : Object.assign(out, {fieldsName: "test", pageFields: {returnUrl}, hosts: []})
}
// A card chosen on the test gateway's page: kept in the vault, unless the record it goes in has the same one, as a processor does.
function add({paymentGatewayConfigId, partyId, entryLabel, choice}) {
    configOf(paymentGatewayConfigId)
    if (!Object.hasOwn(cards, choice)) denied("TEST_CARD_UNAVAILABLE", "Choose one of the test cards")
    const {lastFour, expireDate} = cards[choice]
    if (rows(CARD, {paymentGatewayConfigId, partyId, entryLabel, lastFour}).length) return null
    const value = ec.entity.makeValue(CARD).setAll({paymentGatewayConfigId, partyId, entryLabel, lastFour, expireDate})
    value.setSequencedIdPrimary().create()
    return value
}
function store({paymentGatewayConfigId, partyId, entryLabel, paymentToken}) {
    const choice = String(paymentToken.choice || "")
    if (Object.hasOwn(refusals, choice)) return {stored: false, reasonText: refusals[choice]}
    // the card is kept and the answer is lost
    const lost = choice === "lost"
    const card = ec.transaction.runRequireNew(null, "Error keeping a test card", () =>
        cardOf(add({paymentGatewayConfigId, partyId, entryLabel, choice: lost ? "visa" : choice}))
    )
    return lost ? {} : {stored: true, card}
}
function findCards({paymentGatewayConfigId, partyId, entryLabel}) {
    configOf(paymentGatewayConfigId)
    // an entry's record is known by its label alone, whoever the customer is by now
    const record = entryLabel ? {entryLabel} : {partyId, entryLabel: null}
    return {known: true, cards: rows(CARD, Object.assign({paymentGatewayConfigId}, record)).map(cardOf)}
}
function removeCards({paymentGatewayConfigId, entryLabel}) {
    configOf(paymentGatewayConfigId)
    if (entryLabel) find(CARD, {paymentGatewayConfigId, entryLabel}).deleteAll()
    return {removed: !!entryLabel}
}
// The card of an ended payment method removed, as each gateway's rule after delete#PaymentMethod does.
function remove({paymentMethodId}) {
    const method = one("mantle.account.method.PaymentMethod", {paymentMethodId})
    const testCardId = String(method?.gatewayCimId || "").replace(/^TEST-CARD-/, "")
    find(CARD, {testCardId}).deleteAll()
    lib.call("update#mantle.account.method.PaymentMethod", {paymentMethodId, gatewayCimId: null})
    return {}
}
const operations = {prepare, add, store, find: findCards, removeCards, remove}
;({
    execute: (op, p) => {
        const was = ec.artifactExecution.disableAuthz()
        try {
            return operations[op](p) || {}
        } finally {
            if (!was) ec.artifactExecution.enableAuthz()
        }
    }
})
