// A membership is one visit to a book, including removal and return within a single clock tick.
const entity = "mantle.party.contact.ContactBookParty"
const addService = "mantle.party.ContactBookServices.add#ContactBookParties"
const removeService = "mantle.party.ContactBookServices.remove#ContactBookParties"
const dav = "mantle.party.ContactDavServices."
const now = Date.now()
let book, other
const row = contactBookPartyId => ec.entity.find(entity).condition({contactBookPartyId}).one()
const add = partyId => call(addService, {contactBookId: book, partyId}).contactBookPartyIdList[0]
const refusal = (name, params) => {
    try {
        call(name, params)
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
        const create = contactBookName =>
            call("mantle.party.ContactBookServices.create#ContactBook", {contactBookName}).contactBookId
        book = create("Memberships")
        other = create("Other memberships")
        for (const name of ["ADD", "RETURN", "GAP", "FROM", "TO", "FORMER", "KEPT", "OPEN", "SHORT"])
            call("create#mantle.party.Party", {partyId: "BOOK_" + name, partyTypeEnumId: "PtyPerson"})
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

feature("two concurrent additions return one membership and report one insertion", {
    when() {
        const results = parallel(
            2,
            (i, p) => {
                login("john.doe")
                ec.artifactExecution.disableAuthz()
                return call("mantle.party.ContactBookServices.add#ContactBookParties", p)
            },
            {contactBookId: book, partyId: "BOOK_ADD"}
        )
        return {ids: results.map(r => r.contactBookPartyIdList[0]), added: results.map(r => r.addedCount).sort()}
    },
    then(r) {
        !!r.ids[0] && r.ids[0] === r.ids[1]
        r.added == [0, 1]
    }
})

feature("a return at the same instant is a new card and an old selection cannot remove it", {
    when() {
        const partyId = "BOOK_RETURN"
        const key = {contactBookId: book, partyId}
        const tag = () =>
            call(dav + "get#ContactObjectTags", {contactBookId: book}).objectList.find(card => card.partyId === partyId)
        const first = add(partyId)
        const before = tag()
        call("update#" + entity, {contactBookPartyId: first, davName: "former.vcf", davUid: "former"})
        call(removeService, {contactBookId: book, contactBookPartyId: first})
        const next = add(partyId)
        const after = tag()
        const stale = call(dav + "delete#DavObject", {collectionId: book, objectName: after.name, ifMatch: before.etag})
        const byId = call(removeService, {contactBookId: book, contactBookPartyId: first})
        const wrongBook = call(removeService, {contactBookId: other, contactBookPartyId: next})
        const ambiguous = refusal(removeService, {...key, fromDate: now})
        return {before, after, first: row(first), next: row(next), ambiguous, byId, wrongBook, stale}
    },
    then(r) {
        r.before.contactBookPartyId !== r.after.contactBookPartyId
        r.before.etag !== r.after.etag
        r.stale.status === 412
        r.byId.removedCount === 0
        r.wrongBook.removedCount === 0
        r.ambiguous.includes("BOOK_MEMBERSHIP_AMBIGUOUS")
        r.first.davName === "former.vcf"
        r.first.davUid === "former"
        Number(r.first.thruDate) === now
        Number(r.next.fromDate) === now
        r.next.thruDate == null
        r.next.davUid == null
        r.next.davName == null
    }
})
feature("a scheduled successor bounds the current visit and a correction cannot overlap it", {
    when() {
        const key = {contactBookId: book, partyId: "BOOK_GAP"}
        const future = call("create#" + entity, {...key, fromDate: now + 200}).contactBookPartyId
        const id = add(key.partyId)
        call("update#" + entity, {contactBookPartyId: id, fromDate: now - 500})
        const before = row(id)
        const bad = refusal("update#" + entity, {contactBookPartyId: id, thruDate: now + 201})
        return {before, bad, future: row(future)}
    },
    then(r) {
        Number(r.before.fromDate) === now - 500
        Number(r.before.thruDate) === now + 200
        r.bad.includes("BOOK_MEMBERSHIP_OVERLAP")
        Number(r.future.fromDate) === now + 200
    }
})
feature("a merge moves an ended membership and its card identity through a gap", {
    when() {
        const fromPartyId = "BOOK_FORMER"
        const toPartyId = "BOOK_KEPT"
        const old = call("create#" + entity, {
            contactBookId: book,
            partyId: fromPartyId,
            fromDate: now - 300,
            thruDate: now - 100,
            davName: "old.vcf",
            davUid: "old"
        }).contactBookPartyId
        const kept = add(toPartyId)
        call("mantle.party.DuplicateServices.merge#Parties", {toPartyId, fromPartyId})
        return {old: row(old), kept: row(kept)}
    },
    then(r) {
        r.old.partyId === "BOOK_KEPT"
        r.old.davName === "old.vcf"
        r.old.davUid === "old"
        Number(r.old.thruDate) === now - 100
        Number(r.kept.fromDate) === now
    }
})
feature("a scheduled membership conflict refuses a merge before any rows are moved", {
    when() {
        const fromPartyId = "BOOK_FROM"
        const toPartyId = "BOOK_TO"
        const first = add(fromPartyId)
        const next = call("create#" + entity, {contactBookId: book, partyId: toPartyId, fromDate: now + 200}).contactBookPartyId
        const check = call("mantle.party.DuplicateServices.check#PartyMerge", {toPartyId, fromPartyId})
        const error = refusal("mantle.party.DuplicateServices.merge#Parties", {toPartyId, fromPartyId})
        return {check, error, owners: [row(first).partyId, row(next).partyId]}
    },
    then(r) {
        r.check.reasonCode === "BOOK_MEMBERSHIP_OVERLAP"
        r.error.includes("BOOK_MEMBERSHIP_OVERLAP")
        r.owners == ["BOOK_FROM", "BOOK_TO"]
    }
})

feature("a merge cannot silently shorten an existing membership to the kept party's earlier end", {
    when() {
        const fromPartyId = "BOOK_OPEN"
        const toPartyId = "BOOK_SHORT"
        const first = add(fromPartyId)
        const next = call("create#" + entity, {
            contactBookId: book,
            partyId: toPartyId,
            fromDate: now,
            thruDate: now + 200
        }).contactBookPartyId
        const error = refusal("mantle.party.DuplicateServices.merge#Parties", {toPartyId, fromPartyId})
        return {error, first: row(first), next: row(next)}
    },
    then(r) {
        r.error.includes("BOOK_MEMBERSHIP_OVERLAP")
        r.first.partyId === "BOOK_OPEN"
        r.first.thruDate == null
        Number(r.next.thruDate) === now + 200
    }
})
