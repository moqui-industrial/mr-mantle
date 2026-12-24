// New cards that staff add for a customer at the payment gateway (mantle.account.CardEntryServices, CardEntries.js), with the local test
// gateways' vault: whose card it is, what the customer agreed to, a window closed early, a lost answer, and the job. What becomes of a
// card of one order is in CardEntriesOneOrder. The adapters' messages are in ext/AuthorizeNetGateway and ext/PayTraceGateway, the
// order's own service in order/SalesOrderPayments.
// Standalone: CardEntriesFixtures, SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec CardEntries
const fixtures = ec.resource.script("component://mr-mantle/test/account/CardEntriesFixtures.js")
const {lib, ENTRY, VAULT, METHOD} = fixtures
const {find, rows, code} = lib
const f = fixtures.make("CDENT")
const {
    org,
    PAGE,
    FIELDS,
    cards,
    entryOf,
    methodOf,
    cardOf,
    set,
    ago,
    customer,
    order,
    open,
    page,
    choose,
    status,
    cameBack,
    store,
    job,
    as,
    pays,
    lostAnswer,
    inVault,
    gatewayLib,
    sync,
    jobNow,
    D
} = f
let first, second

spec({
    setupSpec() {
        f.setUp()
        first = f.users.first
        second = f.users.second
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature("a card typed at the gateway becomes the customer's method, as the gateway has it and with what they agreed to", {
    when() {
        const partyId = customer()
        // a card another system put in the vault, which nobody agreed to here
        call("create#" + VAULT, {testCardId: "CDENT_OLD", paymentGatewayConfigId: PAGE, partyId, lastFour: "4444"})
        const unsaid = open(first, partyId, {keepCard: null})
        const {paymentCardEntryId, error} = open(first, partyId)
        const early = status(first, paymentCardEntryId)
        const others = [page, status, choose].map(work => code(work(second, paymentCardEntryId)))
        const shown = page(first, paymentCardEntryId)
        const {returnKey} = entryOf(paymentCardEntryId)
        const returns = [
            cameBack(first, paymentCardEntryId, returnKey),
            cameBack(first, paymentCardEntryId, returnKey + "x"),
            cameBack(first, paymentCardEntryId, null),
            cameBack(second, paymentCardEntryId, returnKey)
        ]
        choose(first, paymentCardEntryId)
        // while the window is open only our row is read
        const waiting = status(first, paymentCardEntryId)
        const done = status(first, paymentCardEntryId, "returned")
        const again = status(first, paymentCardEntryId, "closed")
        const over = page(first, paymentCardEntryId)
        const same = open(first, partyId)
        page(first, same.paymentCardEntryId)
        choose(first, same.paymentCardEntryId)
        const duplicate = status(first, same.paymentCardEntryId, "returned")
        return {
            unsaid,
            error,
            early,
            others,
            shown,
            returnKey,
            returns,
            waiting,
            done,
            again,
            over,
            duplicate,
            entry: entryOf(paymentCardEntryId),
            methods: rows(METHOD, {ownerPartyId: partyId}),
            method: methodOf(done.paymentMethodId),
            card: cardOf(done.paymentMethodId)
        }
    },
    then(r) {
        code(r.unsaid) === "CONSENT_REQUIRED"
        !r.error
        r.early.state === "open"
        r.others == ["CARD_ENTRY_UNAVAILABLE", "CARD_ENTRY_UNAVAILABLE", "CARD_ENTRY_UNAVAILABLE"]
        r.shown.kind === "page"
        r.shown.pageFields.returnUrl === "http://localhost/back?returnKey=" + r.returnKey && r.returnKey.length >= 32
        r.returns == ["ok", "CARD_ENTRY_UNAVAILABLE", "CARD_ENTRY_UNAVAILABLE", "CARD_ENTRY_UNAVAILABLE"]
        r.waiting.state === "waiting"
        r.done.state === "done"
        r.again.paymentMethodId === r.done.paymentMethodId
        code(r.over) === "CARD_ENTRY_OVER"
        // each entry has a record of its own at the gateway, so the same card typed again is a second one
        r.duplicate.state === "done" && r.duplicate.paymentMethodId !== r.done.paymentMethodId
        r.methods.length === 2
        r.method.thruDateSetAuto == null
        r.card.cardNumber === "XXXX1111"
        r.card.expireDate === "12/2030"
        r.entry.consentText.includes("Card Customer")
        r.entry.keepCard === "Y"
        r.entry.userId === "CDENT_FIRST"
    }
})

feature("two people and the customer add cards at once: each card has the agreement of the page it was typed in", {
    when() {
        const partyId = customer()
        const [one1, two] = [order(partyId), order(partyId)]
        const given = (username, values) => {
            const {paymentCardEntryId} = open(username, partyId, values)
            const shown = page(username, paymentCardEntryId)
            return shown.error ? shown : paymentCardEntryId
        }
        const only = given(first, {keepCard: "N", ...one1})
        // another person, and the same one with another choice for the same order, wait for nothing
        const keep = given(second, two)
        const changed = given(first, one1)
        const said = status(first, only, "closed")
        inVault(partyId, "CDENT_SHOP", "0009")
        choose(second, keep)
        choose(first, only, "mastercard")
        const own = sync(partyId)
        const kept = status(second, keep, "returned")
        // the window that was closed did save one; and a second card comes from a page whose first is kept already
        const late = status(first, only)
        set(only, {closedDate: ago(3)})
        const looked = job()
        inVault(partyId, "CDENT_SECOND_CARD", "0008", entryOf(keep).entryLabel)
        set(keep, {expiresDate: ago(1430)})
        const early = job()
        set(keep, {expiresDate: ago(1450)})
        const {added} = job()
        const again = job()
        const facts = rows(ENTRY, {partyId, statusId: "PceDone"}).map(row =>
            [cardOf(row.paymentMethodId).cardNumber, row.userId, row.keepCard, row.orderId === one1.orderId ? 1 : 2].join(" ")
        )
        const labels = rows(ENTRY, {partyId}).map(row => row.entryLabel)
        return {
            given: [only, keep, changed],
            said,
            own,
            kept,
            late,
            added: [looked.added, early.added, added, again.added],
            facts: facts.sort(),
            labels,
            changed: entryOf(changed).statusId,
            shopCard: rows(ENTRY, {partyId}).some(
                row => row.paymentMethodId && cardOf(row.paymentMethodId).cardNumber === "XXXX0009"
            )
        }
    },
    then(r) {
        r.given.every(id => typeof id === "string") && new Set(r.given).size === 3
        r.said.state === "ended" && r.said.reasonText === "No card was added"
        // the customer's own record has the Shop's card alone, and no entry takes it
        r.own === 1 && !r.shopCard
        r.kept.state === "done"
        r.added == [1, 0, 1, 0]
        r.facts == ["XXXX0008 CDENT_SECOND Y 2", "XXXX1111 CDENT_SECOND Y 2", "XXXX4444 CDENT_FIRST N 1"]
        r.changed === "PceSent"
        r.labels.every(label => label.length <= 20 && label.startsWith("card-"))
    }
})

feature("the customer record of an entry goes with its one-order cards, and a day after the page's time when no card is in it", {
    when() {
        const partyId = customer()
        const given = values => {
            const {paymentCardEntryId} = open(first, partyId, values)
            page(first, paymentCardEntryId)
            return paymentCardEntryId
        }
        const vault = id => rows(VAULT, {entryLabel: entryOf(id).entryLabel}).length
        const cardsOfOne = given({keepCard: "N", ...order(partyId)})
        for (const choice of ["visa", "mastercard"]) choose(first, cardsOfOne, choice)
        status(first, cardsOfOne, "returned")
        const {entryLabel} = entryOf(cardsOfOne)
        // a third that nobody saw
        inVault(partyId, "CDENT_THIRD", "0003", entryLabel)
        const both = rows(ENTRY, {partyId}).map(row => row.paymentCardEntryId)
        const before = [job().removed, vault(cardsOfOne)]
        find(ENTRY, {entryLabel}).updateAll({finishedDate: ago(1500), lookupDate: null})
        job()
        const all = [both.filter(id => entryOf(id).removedDate).length, vault(cardsOfOne)]
        const none = given()
        set(none, {expiresDate: ago(1430), sentDate: ago(1440)})
        job()
        const waits = entryOf(none).statusId
        set(none, {expiresDate: ago(1450), lookupDate: null})
        // not ended before the gateway says that the record is gone
        const T = "mantle.account.PaymentTestServices."
        const gateway = find("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: PAGE})
        gateway.updateAll({cardRemoveServiceName: T + "noSuch#Service"})
        const {failed} = job()
        const stays = entryOf(none).statusId
        gateway.updateAll({cardRemoveServiceName: T + "remove#TestEnteredCards"})
        set(none, {lookupDate: null})
        job()
        return {both: both.length, before, all, waits, failed, stays, over: entryOf(none).statusId}
    },
    then(r) {
        r.both === 2
        r.before == [0, 3]
        r.all == [2, 0]
        r.waits === "PceSent"
        r.failed === 1 && r.stays === "PceSent"
        r.over === "PceEnded"
    }
})

feature("a payment whose answer was lost keeps the card it stored, and none that was there before", {
    when() {
        const partyId = customer()
        inVault(partyId, "CDENT_OTHERS", "0001")
        const staff = open(first, partyId, {keepCard: "N", ...order(partyId)}).paymentCardEntryId
        page(first, staff)
        const stored = pays(partyId, () => {
            ec.transaction.runRequireNew(60, "Error", () => inVault(partyId, "CDENT_PAID", "0002"))
            lostAnswer()
        })
        const blind = customer()
        const gateway = find("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: PAGE})
        const T = "mantle.account.PaymentTestServices."
        gateway.updateAll({cardFindServiceName: T + "noSuch#Service"})
        pays(blind, () => {
            ec.transaction.runRequireNew(60, "Error", () => inVault(blind, "CDENT_BLIND", "0004"))
            lostAnswer()
        })
        gateway.updateAll({cardFindServiceName: T + "find#TestEnteredCards"})
        const during = status(first, staff, "returned").state
        find(ENTRY, {statusId: "PceUnknown"}).updateAll({sentDate: ago(5), expiresDate: ago(5), closedDate: ago(5)})
        job()
        const of = ownerPartyId => rows(METHOD, {ownerPartyId}).map(row => cardOf(row.paymentMethodId).cardNumber)
        return {stored, during, cards: of(partyId), blind: of(blind), ended: rows(ENTRY, {partyId: blind})[0].statusId}
    },
    then(r) {
        r.stored.error.includes("PROFILE_NOT_STORED")
        // the staff entry has nothing to do with it
        r.during === "ended"
        r.cards == ["XXXX0002"]
        r.blind == [] && r.ended === "PceEnded"
    }
})

feature("with the gateway's fields a refused card may be tried again, a lost answer is looked for, and no card number is taken", {
    when() {
        const partyId = customer()
        const {paymentCardEntryId} = open(first, partyId, {paymentGatewayConfigId: FIELDS})
        // each has a label of its own at the gateway, so another may be open
        const beside = open(second, partyId, {paymentGatewayConfigId: FIELDS})
        const shown = page(first, paymentCardEntryId)
        const number = store(first, paymentCardEntryId, {choice: ["4111", "1111", "1111", "1111"].join(" ")})
        const stranger = store(second, paymentCardEntryId, {choice: "visa"})
        const refused = store(first, paymentCardEntryId, {choice: "refused"})
        const done = store(first, paymentCardEntryId, {choice: "visa"})
        const twice = store(first, paymentCardEntryId, {choice: "visa"})
        const lost = store(second, beside.paymentCardEntryId, {choice: "lost"})
        // what the gateways owe an answer about lists it
        set(beside.paymentCardEntryId, {sentDate: ago(3)})
        const owed = Array.from(
            lib.run("john.doe", "mantle.account.PaymentServices.find#OpenPaymentGatewaySends", {organizationPartyId: org}).rows
        ).filter(row => row.fromPartyId === partyId)
        const pending = entryOf(beside.paymentCardEntryId).statusId
        set(beside.paymentCardEntryId, {sentDate: ago(1)})
        const found = status(second, beside.paymentCardEntryId)
        return {
            shown,
            number,
            stranger,
            refused,
            done,
            twice,
            lost,
            owed: owed.map(row => [row.paymentOperationEnumId, row.outcome, row.referenceNum]),
            label: entryOf(beside.paymentCardEntryId).entryLabel,
            pending,
            found,
            kept: rows(METHOD, {ownerPartyId: partyId}).length,
            vault: rows(VAULT, {partyId}).length,
            told: JSON.stringify(rows(ENTRY, {partyId}).map(row => row.getMap()))
        }
    },
    then(r) {
        r.shown.kind === "fields"
        code(r.number) === "CARD_NUMBER_REFUSED"
        code(r.stranger) === "CARD_ENTRY_UNAVAILABLE"
        r.refused.state === "open"
        r.refused.reasonText === "The card was declined"
        r.done.state === "done"
        code(r.twice) === "CARD_ENTRY_OVER"
        r.lost.state === "unknown"
        r.owed == [["PgoStoreCim", "unknown", r.label]]
        r.pending === "PceUnknown"
        r.found.state === "done"
        r.kept === 2
        r.vault === 2
        r.told.includes("4111") === false
    }
})

feature("the job: a card saved after the window was closed is kept, an entry with none ends, one the gateway cannot tell stays", {
    when() {
        const started = values => {
            const partyId = customer()
            const {paymentCardEntryId} = open(first, partyId, values)
            page(first, paymentCardEntryId)
            return paymentCardEntryId
        }
        const late = started()
        const none = status(first, late, "closed")
        choose(first, late)
        const empty = started()
        const open1 = started()
        const never = open(first, customer()).paymentCardEntryId
        const silent = started()
        call("create#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: "CDENT_SILENT",
            paymentGatewayTypeEnumId: "PgtTest",
            cardEntryServiceName: "mantle.account.PaymentTestServices.prepare#TestCardEntry",
            cardFindServiceName: "mantle.account.PaymentTestServices.noSuch#Service"
        })
        set(silent, {paymentGatewayConfigId: "CDENT_SILENT", expiresDate: ago(5)})
        set(late, {closedDate: ago(3)})
        set(empty, {expiresDate: ago(1450)})
        set(never, {expiresDate: ago(1)})
        const out = job()
        return {
            none,
            out,
            statuses: [late, empty, open1, never, silent].map(id => entryOf(id).statusId),
            asked: entryOf(silent).lookupDate
        }
    },
    then(r) {
        r.none.state === "ended"
        !r.out.error
        r.statuses == ["PceDone", "PceEnded", "PceSent", "PceEnded", "PceSent"]
        r.asked != null
    }
})

feature(
    "a card the customer's page and a payment find at once is one payment method, and stays when the payment is rolled back",
    {
        when() {
            const partyId = customer()
            const card = {gatewayCimId: "TEST-CARD-CDENT_ONCE", gatewayCustomerId: "TEST-" + partyId, lastFour: "0007"}
            const during = []
            const out = pays(partyId, () => {
                ec.transaction.runRequireNew(60, "Error", () => inVault(partyId, "CDENT_ONCE", "0007"))
                // the page comes back before the payment has the card, and after it while the payment is at the gateway
                const stored = gatewayLib().keepCard(partyId, PAGE, card)
                during.push(as(first, () => ({added: sync(partyId)})).added)
                during.push(stored.before)
                return stored
            })
            const again = as("john.doe", () => gatewayLib().keepCard(partyId, PAGE, card))
            const rolledBack = as("john.doe", () => {
                gatewayLib().keepCard(partyId, PAGE, {...card, gatewayCimId: "TEST-CARD-CDENT_BACK"})
                throw new Error("ROLLED_BACK")
            })
            return {out, during, again, rolledBack, methods: rows(METHOD, {ownerPartyId: partyId}).map(row => row.gatewayCimId)}
        },
        then(r) {
            r.during == [0, false]
            r.again.before === true && r.again.paymentMethodId === r.out.paymentMethodId
            r.rolledBack.error.includes("ROLLED_BACK")
            r.methods.sort() == ["TEST-CARD-CDENT_BACK", "TEST-CARD-CDENT_ONCE"]
        }
    }
)

feature("two customers merged while a card is added; a gateway that is silent for long is asked on, and finance is told once", {
    when() {
        const [from, to] = [customer(), customer()]
        const {paymentCardEntryId} = open(first, from, {keepCard: "N", ...order(from)})
        page(first, paymentCardEntryId)
        const merged = lib.run("john.doe", "mantle.party.DuplicateServices.merge#Parties", {fromPartyId: from, toPartyId: to})
        choose(first, paymentCardEntryId)
        const added = status(first, paymentCardEntryId, "returned")
        const T = "mantle.account.PaymentTestServices."
        const gateway = find("mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: PAGE})
        const readable = on => gateway.updateAll({cardFindServiceName: T + (on ? "find#TestEnteredCards" : "noSuch#Service")})
        // a card saved while the gateway cannot be read, and a second one of a page whose first is kept
        const silent = open(first, customer(), {keepCard: "N", ...order(to)}).paymentCardEntryId
        page(first, silent)
        choose(first, silent)
        const partyId = customer()
        const twice = open(first, partyId).paymentCardEntryId
        page(first, twice)
        choose(first, twice)
        status(first, twice, "returned")
        inVault(partyId, "CDENT_LATER", "0006", entryOf(twice).entryLabel)
        const long = ago(60 * D)
        set(silent, {openedDate: long, sentDate: long, expiresDate: long})
        set(twice, {expiresDate: ago(3 * D)})
        const told = () => rows("moqui.security.user.NotificationMessage", {topic: "PaymentFoundLate", recordId: silent}).length
        readable(false)
        const notices = []
        const asked = []
        for (const days of [null, 1, 8]) {
            // when it was last asked
            if (days) set(silent, {lookupDate: ago(days * D)})
            if (days) set(twice, {lookupDate: ago(days * D)})
            job()
            notices.push(told())
            asked.push(Number(entryOf(silent).lookupDate) > Number(ago(1)))
        }
        const waits = [entryOf(silent).statusId, entryOf(twice).pageOverDate]
        readable(true)
        jobNow()
        const last = entryOf(twice).pageOverDate
        jobNow()
        return {
            merged,
            owner: methodOf(added.paymentMethodId)?.ownerPartyId === to,
            notices,
            asked,
            waits,
            found: entryOf(silent).statusId,
            second: rows(METHOD, {ownerPartyId: partyId}).length,
            once: last != null && Number(entryOf(twice).pageOverDate) === Number(last)
        }
    },
    then(r) {
        !r.merged.error && r.owner
        r.notices == [1, 1, 1]
        // a day after the last time it is not asked, a week after it is
        r.asked == [true, false, true]
        r.waits == ["PceSent", null]
        r.found === "PceDone"
        r.second === 2 && r.once
    }
})

feature("the job gives every row its turn, whatever waits or fails before it", {
    when() {
        const partyId = customer()
        const row = values =>
            call("create#" + ENTRY, {
                paymentGatewayConfigId: PAGE,
                partyId,
                keepCard: "N",
                openedDate: ago(60),
                ...values
            }).paymentCardEntryId
        const {orderId} = order(partyId)
        const method = (gatewayCimId, gatewayCustomerId) =>
            call("create#" + METHOD, {
                paymentGatewayConfigId: PAGE,
                gatewayCustomerId,
                paymentMethodTypeEnumId: "PmtCreditCard",
                ownerPartyId: partyId,
                fromDate: ago(60),
                gatewayCimId
            }).paymentMethodId
        // a card that waits for its order, before one that is gone already
        const one1 = {paymentMethodId: method("TEST-CARD-CDENT", "CDENT_WAITS"), gatewayCustomerId: "CDENT_WAITS"}
        const waits = row({statusId: "PceDone", orderId, ...one1, finishedDate: ago(60)})
        const gone = row({
            statusId: "PceDone",
            orderId,
            paymentMethodId: method(null, "CDENT_REMOVED"),
            gatewayCustomerId: "CDENT_REMOVED",
            finishedDate: ago(50),
            openedDate: ago(50)
        })
        // an entry whose gateway is not there any more, before one whose time is over
        const sent = {statusId: "PceSent", sentDate: ago(60), expiresDate: ago(45)}
        const fails = row({...sent, paymentGatewayConfigId: "CDENT_GONE"})
        const over = row({...sent, openedDate: ago(50), knownReferences: "[]"})
        const others = conditions => rows(ENTRY, conditions).length
        const most = Math.max(
            others({statusId: "PceDone", keepCard: "N"}),
            others({statusId: "PceSent"}),
            others({statusId: "PceOpen"})
        )
        const failed = []
        for (let turn = 0; turn < most; turn++) failed.push(job({limit: 1}).failed)
        return {
            failed: failed.reduce((sum, count) => sum + count, 0),
            waits: entryOf(waits),
            gone: entryOf(gone).removedDate,
            fails: entryOf(fails),
            over: entryOf(over).statusId
        }
    },
    then(r) {
        r.failed === 1
        !r.waits.removedDate && r.waits.lookupDate != null
        r.gone != null
        r.fails.statusId === "PceSent" && r.fails.lookupDate != null
        r.over === "PceEnded"
    }
})

feature("a gateway that keeps no card, is not enabled or takes another currency says so before anything is opened", {
    when() {
        const none = "CDENT_NONE"
        call("create#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: none,
            paymentGatewayTypeEnumId: "PgtTest",
            description: "Spec none"
        })
        call("create#mantle.account.method.PaymentGatewayOrganization", {
            organizationPartyId: org,
            paymentGatewayConfigId: FIELDS,
            fromDate: ago(10),
            disabled: "Y"
        })
        const of = paymentGatewayConfigId => cards().availability({paymentGatewayConfigId, organizationPartyId: org})
        return {
            told: [of(null), of(none), of(FIELDS), of(PAGE)].map(out => out.code || out.ready),
            text: of(none).reasonText,
            refused: open(first, customer(), {paymentGatewayConfigId: none}),
            entries: rows(ENTRY, {paymentGatewayConfigId: none}).length
        }
    },
    then(r) {
        r.told == ["NO_GATEWAY", "NO_VAULT", "NOT_SET_UP", true]
        r.text === "Spec none does not keep cards"
        code(r.refused) === "NO_VAULT"
        r.entries === 0
    }
})
