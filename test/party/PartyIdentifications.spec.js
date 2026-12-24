// A party's identifications each have an id of their own (plans/archive/Data-Model-Review.md K2, 12 #1): a renewed document is a
// second row of its type, a reader of "the" identifier of a type takes the open or latest expiring one, a change by id
// reads the stored row's party, and a party merge moves every row with its id. A number that could not be decrypted is refused where
// a tax form or statement takes it, and shown as not readable.
const entity = "mantle.party.PartyIdentification"
const duplicates = "mantle.party.DuplicateServices."
const party = partyId => call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
const add = (partyId, partyIdTypeEnumId, idValue, expireDate) =>
    call("create#" + entity, {partyId, partyIdTypeEnumId, idValue, expireDate}).partyIdentificationId
const row = partyIdentificationId => ec.entity.find(entity).condition({partyIdentificationId}).useCache(false).one()
function refused(service, params) {
    try {
        call(service, params)
        return ""
    } catch (error) {
        ec.message.clearErrors()
        return String(error.message)
    }
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of ["PIDN_ONE", "PIDN_OTHER", "PIDN_FROM", "PIDN_TO"]) party(partyId)
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        ec.artifactExecution.enableAuthz()
    }
})

feature("two identifications of one type are two rows, and the tax reader takes the open or latest expiring one", {
    when() {
        const expired = add("PIDN_ONE", "PtidFein", "11-1111111", "2020-01-31")
        const renewed = add("PIDN_ONE", "PtidFein", "22-2222222", "2099-12-31")
        const payer = call("mantle.other.TaxServices.get#PayerTaxInfo", {partyId: "PIDN_ONE"})
        return {
            expired,
            renewed,
            payer,
            count: ec.entity.find(entity).condition({partyId: "PIDN_ONE", partyIdTypeEnumId: "PtidFein"}).count()
        }
    },
    then({expired, renewed, payer, count}) {
        expired != renewed
        count == 2
        payer.ein == "22-2222222"
    }
})

feature("an open identification comes before an expired one of its type (a descending date in SQL puts an empty one last)", {
    when() {
        add("PIDN_ONE", "PtidSsn", "111-11-1111", "2099-12-31")
        add("PIDN_ONE", "PtidSsn", "222-22-2222")
        add("PIDN_ONE", "PtidSsn", "333-33-3333", "2020-01-31")
        const recipient = call("mantle.other.TaxServices.get#RecipientTaxInfo", {partyId: "PIDN_ONE"})
        const current = ec.resource
            .script("component://mr-mantle/service/mantle/party/PartyIdentifications.js")
            .current("PIDN_ONE", "PtidSsn")
        return {recipient, current}
    },
    then({recipient, current}) {
        recipient.ssn == "222-22-2222"
        current.idValue == "222-22-2222"
    }
})

feature("a change or a removal by id reads the stored row's party", {
    when() {
        const passport = add("PIDN_OTHER", "PtidPassport", "P0001111")
        const foreignUpdate = refused("mantle.party.PartyServices.update#PartyIdentification", {
            partyId: "PIDN_ONE",
            partyIdentificationId: passport,
            issuedBy: "Elsewhere"
        })
        const foreignDelete = refused("mantle.party.PartyServices.delete#PartyIdentification", {
            partyId: "PIDN_ONE",
            partyIdentificationId: passport
        })
        const own = refused("mantle.party.PartyServices.update#PartyIdentification", {
            partyId: "PIDN_OTHER",
            partyIdentificationId: passport,
            issuedBy: "Home office"
        })
        return {foreignUpdate, foreignDelete, own, stored: row(passport)}
    },
    then({foreignUpdate, foreignDelete, own, stored}) {
        foreignUpdate.includes("RECORD_UNAVAILABLE")
        foreignDelete.includes("RECORD_UNAVAILABLE")
        own == ""
        stored.partyId == "PIDN_OTHER"
        stored.issuedBy == "Home office"
        stored.idValue == "P0001111"
    }
})

feature("a party merge moves every identification with its id, two of one type included", {
    when() {
        const moved = add("PIDN_FROM", "PtidDriverLicense", "D-FROM-1")
        const kept = add("PIDN_TO", "PtidDriverLicense", "D-TO-1")
        call(duplicates + "merge#Parties", {fromPartyId: "PIDN_FROM", toPartyId: "PIDN_TO"})
        return {
            moved: row(moved),
            kept: row(kept),
            left: ec.entity.find(entity).condition("partyId", "PIDN_FROM").count(),
            count: ec.entity.find(entity).condition({partyId: "PIDN_TO", partyIdTypeEnumId: "PtidDriverLicense"}).count()
        }
    },
    then({moved, kept, left, count}) {
        moved.partyId == "PIDN_TO"
        moved.idValue == "D-FROM-1"
        kept.partyId == "PIDN_TO"
        left == 0
        count == 2
    }
})

feature("a number that could not be decrypted goes into no tax form and is shown as not readable, until it is entered again", {
    when() {
        const keys = ec.resource.script("component://mr-mantle/test/LostKeys.js")
        const at = ["PARTY_IDENTIFICATION", "ID_VALUE", "PARTY_IDENTIFICATION_ID"]
        party("PIDN_LOST")
        const taxId = add("PIDN_LOST", "PtidFein", "44-4444444")
        const passport = add("PIDN_LOST", "PtidPassport", "P0004444")
        keys.lose(...at, taxId)
        const kept = keys.lose(...at, passport)
        const read = partyId => refused("mantle.other.TaxServices.get#PayerTaxInfo", {partyId})
        const lost = read("PIDN_LOST")
        const shown = ec.resource
            .script("component://mr-mantle/service/mantle/account/CustomerFinance.js")
            .execute("identifications", {partyId: "PIDN_LOST"})
            .identifications.map(row => row.valueText)
        // a change of another field leaves the stored number as it is
        const change = refused("mantle.party.PartyServices.update#PartyIdentification", {
            partyId: "PIDN_LOST",
            partyIdentificationId: passport,
            issuedBy: "Home office"
        })
        const after = keys.stored(...at, passport)
        call("mantle.party.PartyServices.update#PartyIdentification", {
            partyId: "PIDN_LOST",
            partyIdentificationId: taxId,
            idValue: "55-5555555"
        })
        return {
            taxId,
            lost,
            shown,
            change,
            kept,
            after,
            issuedBy: row(passport).issuedBy,
            ein: call("mantle.other.TaxServices.get#PayerTaxInfo", {partyId: "PIDN_LOST"}).ein
        }
    },
    then({taxId, lost, shown, change, kept, after, issuedBy, ein}) {
        lost.includes("IDENTIFICATION_UNREADABLE")
        lost.includes(taxId)
        shown == ["•••• not readable"]
        change == ""
        after == kept
        issuedBy == "Home office"
        ein == "55-5555555"
    }
})

feature("a card's or an account's last four are shown as not readable where the number could not be decrypted", {
    when() {
        const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
        const keys = ec.resource.script("component://mr-mantle/test/LostKeys.js")
        const paymentMethodId = call("create#mantle.account.method.PaymentMethod", {
            paymentMethodTypeEnumId: "PmtCreditCard",
            ownerPartyId: "PIDN_ONE"
        }).paymentMethodId
        call("create#mantle.account.method.CreditCard", {paymentMethodId, cardNumber: "4111111111111111"})
        const card = () => ec.entity.find("mantle.account.method.CreditCard").condition({paymentMethodId}).useCache(false).one()
        const texts = () => {
            const number = card().cardNumber
            return [lib.lastFour(number), lib.masked(number), lib.maskedCard(number)]
        }
        const before = texts()
        keys.lose("CREDIT_CARD", "CARD_NUMBER", "PAYMENT_METHOD_ID", paymentMethodId)
        return {before, after: texts(), none: [lib.lastFour(null), lib.masked(null)]}
    },
    then({before, after, none}) {
        before == ["1111", "•••• 1111", "************1111"]
        after == ["not readable", "•••• not readable", "**** not readable"]
        none == ["", ""]
    }
})
