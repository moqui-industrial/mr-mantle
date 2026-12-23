// Party contact periods survive immutable contact edits, corrections, a same-tick return and party merges.
const contacts = "mantle.party.ContactServices."
const merge = "mantle.party.DuplicateServices."
const entity = "mantle.party.contact.PartyContactMech"
const now = Date.now()
const party = name => "SPEC_PCM_" + name
const key = (name, contactMechPurposeId = "EmailPrimary") => ({
    partyId: party(name),
    contactMechId: "SPEC_PCM_EMAIL",
    contactMechPurposeId
})
const row = partyContactMechId => ec.entity.find(entity).condition({partyContactMechId}).one()
const add = (name, fromDate, thruDate) => call("create#" + entity, {...key(name), fromDate, thruDate}).partyContactMechId
const store = p => call(contacts + "store#PartyContactMech", p).partyContactMechId
const refusal = (name, p) => {
    try {
        call(name, p)
        return ""
    } catch (e) {
        ec.message.clearErrors()
        return String(e.message)
    }
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const name of ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "RACE", "VERIFY"])
            call("create#mantle.party.Party", {partyId: party(name), partyTypeEnumId: "PtyPerson"})
        call("create#mantle.party.contact.ContactMech", {
            contactMechId: "SPEC_PCM_EMAIL",
            contactMechTypeEnumId: "CmtEmailAddress",
            infoString: "contact@example.org"
        })
        // a person names only a contact the party has or had: those given it by a store below had it before
        for (const name of ["A", "H", "J", "VERIFY"])
            call("create#" + entity, {...key(name, "EmailOther"), fromDate: now - 2000, thruDate: now - 1000})
    },
    setup() {
        ec.artifactExecution.disableAuthz()
        ec.user.setEffectiveTime(now)
    },
    cleanup() {
        ec.user.setEffectiveTime(null)
        ec.message.clearErrors()
        ec.artifactExecution.enableAuthz()
    }
})

feature("same-tick return and a stale selector never change another period or purpose", {
    when() {
        const p = key("A")
        const first = store(p)
        const retry = store(p)
        const extra = store({...key("A", "EmailBilling"), partyContactMechId: first, oldContactMechPurposeId: "EmailPrimary"})
        const second = store({...p, partyContactMechId: first, oldContactMechPurposeId: "EmailPrimary", expireOld: true})
        const del = contacts + "delete#PartyContactMech"
        call(del, {...p, partyContactMechId: first})
        const ambiguous = refusal(del, {...p, fromDate: now})
        const wrongParty = refusal(del, {...key("B"), partyContactMechId: second})
        const wrongPurpose = refusal(del, {...key("A", "EmailBilling"), partyContactMechId: second})
        const stale = refusal(contacts + "update#PartyContactOther", {
            ...p,
            partyContactMechId: first,
            infoString: "new@example.org"
        })
        const undo = refusal(contacts + "undelete#PartyContactMech", {...p, partyContactMechId: first})
        return {
            first,
            retry,
            second,
            extra,
            rows: [first, second, extra].map(row),
            ambiguous,
            wrongParty,
            wrongPurpose,
            stale,
            undo
        }
    },
    then(r) {
        r.first === r.retry
        new Set([r.first, r.second, r.extra]).size === 3
        Number(r.rows[0].thruDate) === now
        r.rows[1].thruDate == null
        r.rows[2].thruDate == null
        r.ambiguous.includes("PARTY_CONTACT_AMBIGUOUS")
        r.wrongParty.includes("PARTY_CONTACT_CHANGED")
        r.wrongPurpose.includes("PARTY_CONTACT_CHANGED")
        r.stale.includes("PARTY_CONTACT_CHANGED")
        r.undo.includes("PARTY_CONTACT_OVERLAP")
    }
})
feature("a corrected boundary, future return, cancellation and undelete each affect only their own ID", {
    when() {
        const p = key("B")
        const past = add("B", now - 300, now - 200)
        const future = add("B", now + 100)
        const current = store(p)
        const end = Number(row(current).thruDate)
        call("update#" + entity, {partyContactMechId: current, fromDate: now - 200})
        const overlap = refusal("update#" + entity, {partyContactMechId: current, fromDate: now - 201})
        const direct = refusal("update#" + entity, {partyContactMechId: current, partyId: party("A")})
        call(contacts + "delete#PartyContactMech", {...p, partyContactMechId: future})
        call(contacts + "delete#PartyContactMech", p)
        const restored = call(contacts + "undelete#PartyContactMech", {...p, partyContactMechId: current})
        return {end, overlap, direct, restored, current, rows: [past, current, future].map(row)}
    },
    then(r) {
        r.end === now + 100
        r.overlap.includes("PARTY_CONTACT_OVERLAP")
        r.direct.includes("PARTY_CONTACT_TRANSFER")
        r.restored.partyContactMechId === r.current
        Number(r.rows[0].thruDate) === now - 200
        Number(r.rows[1].fromDate) === now - 200
        r.rows[1].thruDate == null
        Number(r.rows[2].thruDate) === now + 100
    }
})
feature("restoring a period that ended earlier keeps the gap and starts a new period now", {
    when() {
        const p = key("K")
        const ended = add("K", now - 300, now - 200)
        const restored = call(contacts + "undelete#PartyContactMech", {...p, partyContactMechId: ended}).partyContactMechId
        return {ended, restored, rows: [ended, restored].map(row)}
    },
    then(r) {
        r.restored !== r.ended
        Number(r.rows[0].fromDate) === now - 300 && Number(r.rows[0].thruDate) === now - 200
        Number(r.rows[1].fromDate) === now && r.rows[1].thruDate == null
    }
})
feature("a replacement binds to the selected purpose and carries a scheduled expiry without changing billing", {
    when() {
        const original = add("C", now - 10, now + 100)
        store({...key("C"), partyContactMechId: original, allowSolicitation: "Y"})
        const billing = store({...key("C", "EmailBilling"), allowSolicitation: "N"})
        const updated = call(contacts + "store#PartyContactInfo", {
            partyId: party("C"),
            emailPartyContactMechId: original,
            emailContactMechId: "SPEC_PCM_EMAIL",
            emailContactMechPurposeId: "EmailPrimary",
            emailAllowSolicitation: "Y",
            emailAddress: "new@example.org"
        })
        const found = call(contacts + "findOrCreate#PartyEmailAddress", {
            partyId: party("C"),
            emailAddress: "new@example.org",
            contactMechPurposeId: "EmailPrimary"
        })
        const created = call(contacts + "store#PartyContactInfo", {
            partyId: party("C"),
            postalContactMechPurposeId: "PostalPrimary",
            address1: "1 Main St",
            city: "Lehi"
        })
        const info = call(contacts + "get#PartyContactInfoList", {
            partyId: party("C"),
            postalContactMechPurposeId: "PostalPrimary"
        })
        return {
            updated,
            found,
            created,
            postal: info.postalAddressList[0].postalPartyContactMech,
            rows: [original, billing, updated.emailPartyContactMechId].map(row)
        }
    },
    then(r) {
        r.updated.emailPartyContactMechId === r.found.partyContactMechId
        r.created.postalPartyContactMechId === r.postal.partyContactMechId
        Number(r.rows[0].thruDate) === now
        r.rows[1].thruDate == null
        // one address's flag on each of its rows is its consent's (12 #26): the later N, a withdrawal of the address
        r.rows[0].allowSolicitation === "N"
        r.rows[1].allowSolicitation === "N"
        // the replaced address's refusal applies to the new one: a withdrawal recorded for it
        r.rows[2].allowSolicitation === "N"
        r.rows[2].contactMechId === r.updated.emailContactMechId
        Number(r.rows[2].thruDate) === now + 100
    }
})
feature("competing stores of a first purpose return the same period ID", {
    when() {
        const p = key("RACE")
        const results = parallel(
            2,
            (i, p) => {
                ec.artifactExecution.disableAuthz()
                return call("mantle.party.ContactServices.store#PartyContactMech", p).partyContactMechId
            },
            p,
            {transaction: false}
        )
        return {results, count: ec.entity.find(entity).condition(p).count()}
    },
    then(r) {
        r.results[0] != null
        r.results[0] === r.results[1]
        r.count === 1
    }
})
feature("a party merge moves history and scheduled use, closing only a duplicate purpose", {
    when() {
        const past = add("D", now - 300, now - 200)
        const current = add("D", now - 100, now + 10)
        const next = add("D", now + 100)
        const other = store(key("D", "EmailBilling"))
        const kept = add("E", now - 50, now + 100)
        call(merge + "merge#Parties", {fromPartyId: party("D"), toPartyId: party("E")})
        return {rows: [past, current, next, other, kept].map(row)}
    },
    then(r) {
        r.rows.every(row => row.partyId === "SPEC_PCM_E")
        Number(r.rows[0].thruDate) === now - 200
        Number(r.rows[1].thruDate) === now
        Number(r.rows[2].fromDate) === now + 100
        r.rows[3].thruDate == null
        Number(r.rows[4].thruDate) === now + 100
    }
})
feature("a collision blocks preview and transfer, and a guest claim skips all contact rows", {
    when() {
        const p = {fromPartyId: party("F"), toPartyId: party("G")}
        const first = add("F", now - 100)
        add("G", now + 100)
        const check = call(merge + "check#PartyMerge", p)
        const error = refusal(merge + "merge#Parties", p)
        const guest = store(key("H"))
        call(merge + "merge#Parties", {fromPartyId: party("H"), toPartyId: party("I"), skipContactMechs: true})
        return {check, error, first: row(first), guest: row(guest)}
    },
    then(r) {
        r.check.reasonCode === "PARTY_CONTACT_OVERLAP"
        r.error.includes("PARTY_CONTACT_OVERLAP")
        r.first.partyId === "SPEC_PCM_F"
        r.guest.partyId === "SPEC_PCM_H"
    }
})

feature("service REST lists contact periods and ends one selected purpose under its party", {
    when() {
        const first = store({...key("J"), allowSolicitation: "N"})
        const other = store(key("J", "EmailBilling"))
        const rest = screenTest("rest")
        const path = "s1/mantle/parties/SPEC_PCM_J/contactMechs"
        const list = rest.render(path, null, "get")
        const remove = rest.render(path + "/" + other, {moquiSessionToken: "TestSessionToken"}, "delete")
        const replaced = call(contacts + "update#PartyContactOther", {
            ...key("J"),
            partyContactMechId: first,
            infoString: "j@example.org"
        })
        return {
            listed: list.output.includes(first) && list.output.includes(other),
            removed: remove.output.includes(other),
            rows: [first, other, replaced.partyContactMechId].map(row)
        }
    },
    then(r) {
        r.listed
        r.removed
        Number(r.rows[1].thruDate) === now
        r.rows[2].allowSolicitation === "N"
    }
})
feature("purpose-only replacement requires a single contact unless the form selects a period", {
    when() {
        const partyId = party("A")
        const first = store(key("A"))
        const second = call(contacts + "create#EmailAddress", {
            partyId,
            contactMechPurposeId: "EmailPrimary",
            emailAddress: "extra@example.org"
        })
        const p = {partyId, replaceByPurpose: true, emailContactMechPurposeId: "EmailPrimary", emailAddress: "change@example.org"}
        const ambiguous = refusal(contacts + "store#PartyContactInfo", p)
        const out = call(contacts + "store#PartyContactInfo", {...p, emailPartyContactMechId: second.partyContactMechId})
        return {ambiguous, rows: [first, second.partyContactMechId, out.emailPartyContactMechId].map(row)}
    },
    then(r) {
        r.ambiguous.includes("PARTY_CONTACT_AMBIGUOUS")
        r.rows[0].thruDate == null
        Number(r.rows[1].thruDate) === now
        r.rows[2].thruDate == null
    }
})
feature("merging parties retains a different recipient and closes an exact duplicate address", {
    when() {
        const fromPartyId = call("mantle.party.PartyServices.create#Person", {firstName: "Alex", lastName: "Contact"}).partyId
        const toPartyId = call("mantle.party.PartyServices.create#Person", {firstName: "Pat", lastName: "Contact"}).partyId
        const create = (partyId, toName) =>
            call(contacts + "create#PostalAddress", {
                partyId,
                toName,
                contactMechPurposeId: "PostalPrimary",
                address1: "1 Main Street",
                city: "Lehi",
                postalCode: "84043"
            }).partyContactMechId
        const different = create(fromPartyId, "Alex")
        const duplicate = create(fromPartyId, "Pat")
        const kept = create(toPartyId, "Pat")
        call(merge + "merge#Parties", {fromPartyId, toPartyId})
        return {toPartyId, rows: [different, duplicate, kept].map(row)}
    },
    then(r) {
        r.rows.every(row => row.partyId === r.toPartyId)
        r.rows[0].thruDate == null
        Number(r.rows[1].thruDate) === now
        r.rows[2].thruDate == null
    }
})

feature("a verify code is kept on the contact and never written to the audit log", {
    when() {
        const code = "SPEC-VERIFY-" + now
        const id = store({...key("VERIFY"), verifyCode: code, verifyCodeDate: now, verifyCodeAttempts: 0})
        call("update#" + entity, {partyContactMechId: id, verifyCode: code + "-2", verifyCodeAttempts: 1})
        const audits = Array.from(ec.entity.find("moqui.entity.EntityAuditLog").condition({changedEntityName: entity}).list())
        return {code, contact: row(id), audits, ownAudits: audits.filter(log => log.pkPrimaryValue == id)}
    },
    then({code, contact, audits, ownAudits}) {
        contact.verifyCode == code + "-2"
        // the contact's own fields are audited, and no row holds the code or names its field
        ownAudits.length > 0
        !audits.some(log => log.changedFieldName == "verifyCode")
        !audits.some(log => String(log.newValueText || "").includes(code) || String(log.oldValueText || "").includes(code))
    }
})
