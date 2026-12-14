// A return to the same location keeps its own identity even after a party merge.
const entity = "mantle.party.PartyGeoPoint"
const duplicates = "mantle.party.DuplicateServices."
const party = (partyId, extra = {}) => call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson", ...extra})
const point = (partyId, fromDate, thruDate) =>
    call("create#" + entity, {partyId, geoPointId: "PGP_POINT", fromDate, thruDate}).partyGeoPointId
const row = partyGeoPointId => ec.entity.find(entity).condition({partyGeoPointId}).one()
const now = Date.now()

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#moqui.basic.GeoPoint", {
            geoPointId: "PGP_POINT",
            geoPointTypeEnumId: "GPT_RECORD_LOCATION",
            latitude: 1,
            longitude: 2
        })
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        ec.artifactExecution.enableAuthz()
    }
})

feature("merging the parties keeps both visits to a point and a corrected start", {
    when() {
        const fromPartyId = "PGP_FIRST"
        const toPartyId = "PGP_AGAIN"
        party(fromPartyId)
        party(toPartyId)
        const first = point(fromPartyId, now - 300, now - 100)
        const again = point(toPartyId, now + 100)
        call("update#" + entity, {partyGeoPointId: first, fromDate: now - 200})
        call(duplicates + "merge#Parties", {fromPartyId, toPartyId})
        return {first: row(first), again: row(again), count: ec.entity.find(entity).condition("partyId", toPartyId).count()}
    },
    then(r) {
        r.count === 2
        r.first.partyId === "PGP_AGAIN"
        Number(r.first.fromDate) === now - 200
        Number(r.first.thruDate) === now - 100
        Number(r.again.fromDate) === now + 100
    }
})
feature("a conflicting former key refuses preview and merge before either location is lost", {
    when() {
        const fromPartyId = "PGP_FROM"
        const toPartyId = "PGP_TO"
        party(fromPartyId)
        party(toPartyId)
        const a = point(fromPartyId, now)
        const b = point(toPartyId, now)
        const check = call(duplicates + "check#PartyMerge", {fromPartyId, toPartyId})
        let error = ""
        try {
            call(duplicates + "merge#Parties", {fromPartyId, toPartyId})
        } catch (e) {
            error = String(e.message)
            ec.message.clearErrors()
        }
        return {check, error, owners: [row(a).partyId, row(b).partyId]}
    },
    then(r) {
        r.check.reasonCode === "LOCATION_CONFLICT"
        r.error.includes("LOCATION_CONFLICT")
        r.owners == ["PGP_FROM", "PGP_TO"]
    }
})
feature("merging a personal contact into a directory cannot publish its location", {
    when() {
        const fromPartyId = "PGP_PERSONAL"
        const toPartyId = "PGP_DIRECTORY"
        party(fromPartyId, {privateOwnerUserId: ec.user.userId})
        party(toPartyId)
        point(fromPartyId, now)
        return call(duplicates + "check#PartyMerge", {fromPartyId, toPartyId})
    },
    then(r) {
        r.reasonCode === "LOCATION_PRIVATE"
    }
})
