// Classification periods are independently editable. A party merger must preserve both histories.
const entity = "mantle.party.PartyClassificationAppl"
const setService = "mantle.party.PartyServices.set#PartyClassification"
const removeService = "mantle.party.PartyServices.remove#PartyClassification"
const duplicates = "mantle.party.DuplicateServices."
const row = partyClassificationApplId => ec.entity.find(entity).condition({partyClassificationApplId}).one()
const now = Date.now()
const customer = "CustConsumer"
const distributor = "CustDistributor"
function assign(partyId, partyClassificationId, fromDate) {
    return call(setService, {partyId, partyClassificationId, fromDate}).partyClassificationApplId
}
function refusal(name, values) {
    try {
        call(name, values)
        return null
    } catch (e) {
        ec.message.clearErrors()
        return String(e.message)
    }
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const name of ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"])
            call("create#mantle.party.Party", {partyId: "PCA_TEST_" + name, partyTypeEnumId: "PtyPerson"})
    },
    setup() {
        ec.artifactExecution.disableAuthz()
        ec.user.setEffectiveTime(now)
    },
    cleanup() {
        ec.user.setEffectiveTime(null)
        ec.artifactExecution.enableAuthz()
    }
})

feature("a correction, a gap and a scheduled return retain distinct period IDs and reject stale removals", {
    when() {
        const partyId = "PCA_TEST_A"
        const a = assign(partyId, customer, now - 500)
        const b = assign(partyId, distributor, now - 300)
        const c = assign(partyId, customer, now + 300)
        call("update#" + entity, {partyClassificationApplId: b, fromDate: now - 200})
        const d = assign(partyId, customer, now - 100)
        call(removeService, {partyId, partyClassificationId: customer, partyClassificationApplId: a})
        call(removeService, {partyId, partyClassificationId: customer, fromDate: now - 500})
        return {a: row(a), b: row(b), c: row(c), d: row(d), ids: new Set([a, b, c, d]).size}
    },
    then(r) {
        r.ids === 4
        Number(r.a.thruDate) === now - 300
        Number(r.b.fromDate) === now - 200
        Number(r.b.thruDate) === now - 100
        Number(r.d.thruDate) === now + 300
        r.c.thruDate == null
    }
})
feature("two first writers select one period even before any classification exists", {
    when() {
        const ids = parallel(
            2,
            (i, p) => {
                ec.artifactExecution.disableAuthz()
                return call("mantle.party.PartyServices.set#PartyClassification", p).partyClassificationApplId
            },
            {partyId: "PCA_TEST_B", partyClassificationId: customer, fromDate: now}
        )
        return {ids, count: ec.entity.find(entity).condition("partyId", "PCA_TEST_B").count()}
    },
    then(r) {
        !!r.ids[0] && r.ids[0] === r.ids[1]
        r.count === 1
    }
})
feature("a merge preserves both parties' periods in place, including historical and future links", {
    when() {
        const toPartyId = "PCA_TEST_C"
        const fromPartyId = "PCA_TEST_D"
        const a = assign(toPartyId, customer, now)
        const b = call("create#" + entity, {
            partyId: fromPartyId,
            partyClassificationId: customer,
            fromDate: now - 100,
            thruDate: now
        }).partyClassificationApplId
        const c = assign(toPartyId, distributor, now + 100)
        call(duplicates + "merge#Parties", {toPartyId, fromPartyId})
        return {
            owners: [a, b, c].map(id => row(id).partyId),
            old: row(b),
            still: ec.entity.find(entity).condition({partyId: fromPartyId}).count()
        }
    },
    then(r) {
        r.owners == ["PCA_TEST_C", "PCA_TEST_C", "PCA_TEST_C"]
        Number(r.old.thruDate) === now
        r.still === 0
    }
})
feature("a merge refuses a conflict with a scheduled classification even when the two classes differ", {
    when() {
        const toPartyId = "PCA_TEST_E"
        const fromPartyId = "PCA_TEST_F"
        const a = assign(toPartyId, customer, now + 100)
        const b = assign(fromPartyId, distributor, now)
        const check = call(duplicates + "check#PartyMerge", {toPartyId, fromPartyId})
        const error = refusal(duplicates + "merge#Parties", {toPartyId, fromPartyId})
        return {check, error, owners: [row(a).partyId, row(b).partyId]}
    },
    then(r) {
        r.check.reasonCode === "CLASSIFICATION_OVERLAP"
        r.error.includes("CLASSIFICATION_OVERLAP")
        r.owners == ["PCA_TEST_E", "PCA_TEST_F"]
    }
})
feature("a merge of two duplicates keeps their overlapping past and folds the current classification they share", {
    when() {
        const toPartyId = "PCA_TEST_I"
        const fromPartyId = "PCA_TEST_J"
        const period = (partyId, fromDate, thruDate) =>
            call("create#" + entity, {partyId, partyClassificationId: customer, fromDate, thruDate}).partyClassificationApplId
        // both were consumers through the same past months, and both are consumers now
        const pastTo = period(toPartyId, now - 400, now - 200)
        const pastFrom = period(fromPartyId, now - 300, now - 100)
        const currentTo = period(toPartyId, now - 50, null)
        const currentFrom = period(fromPartyId, now - 20, null)
        const check = call(duplicates + "check#PartyMerge", {toPartyId, fromPartyId})
        call(duplicates + "merge#Parties", {toPartyId, fromPartyId})
        return {check, rows: [pastTo, pastFrom, currentTo, currentFrom].map(row)}
    },
    then(r) {
        r.check.allowed
        r.rows.every(period => period.partyId === "PCA_TEST_I")
        Number(r.rows[1].fromDate) === now - 300 && Number(r.rows[1].thruDate) === now - 100
        r.rows[2].thruDate == null
        Number(r.rows[3].thruDate) === now
    }
})
feature("a correction cannot overlap a successor", {
    when() {
        const partyId = "PCA_TEST_OL"
        call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
        const id = assign(partyId, customer, now - 100)
        assign(partyId, distributor, now)
        return {error: refusal("update#" + entity, {partyClassificationApplId: id, thruDate: now + 1})}
    },
    then(r) {
        r.error.includes("CLASSIFICATION_OVERLAP")
    }
})
feature("a scheduled period can be cancelled by ID without ending the current or next classification", {
    when() {
        const partyId = "PCA_TEST_CANCEL"
        call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
        const first = assign(partyId, customer, now - 100)
        const future = assign(partyId, distributor, now + 100)
        const last = assign(partyId, customer, now + 200)
        call(removeService, {partyClassificationApplId: future})
        const current = row(first)
        const replacement = assign(partyId, distributor, now)
        call(removeService, {partyClassificationApplId: future})
        return {current, cancelled: row(future), replacement: row(replacement), last: row(last)}
    },
    then(r) {
        Number(r.current.thruDate) === now + 100
        Number(r.cancelled.thruDate) === now + 100
        Number(r.replacement.thruDate) === now + 200
        r.last.thruDate == null
    }
})
feature("an applied classification can be renamed but cannot move its history to another type", {
    when() {
        const partyClassificationId = "PCA_TEST_CLASS"
        const id = {partyClassificationId}
        const partyId = "PCA_TEST_TYPE"
        const cls = "mantle.party.PartyClassification"
        call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
        call("create#" + cls, {...id, classificationTypeEnumId: "PcltIndustry"})
        assign(partyId, customer, now)
        assign(partyId, partyClassificationId, now)
        call("update#" + cls, {...id, description: "New name"})
        refusal("update#" + cls, {...id, classificationTypeEnumId: "PcltCustomer"})
        return ec.entity.find(cls).condition(id).useCache(false).one()
    },
    then(r) {
        r.description === "New name"
        r.classificationTypeEnumId === "PcltIndustry"
    }
})
feature("a merge keeps both duplicates' past of one class that began the same day", {
    when() {
        const [fromPartyId, toPartyId] = ["PCA_TEST_SAME_A", "PCA_TEST_SAME_B"]
        const ids = [fromPartyId, toPartyId].map(partyId => {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
            return call("create#" + entity, {
                partyId,
                partyClassificationId: customer,
                fromDate: now - 1000,
                thruDate: now - 500
            }).partyClassificationApplId
        })
        call("mantle.party.DuplicateServices.merge#Parties", {fromPartyId, toPartyId})
        return {rows: ids.map(row)}
    },
    then(r) {
        r.rows.every(found => found.partyId === "PCA_TEST_SAME_B" && Number(found.thruDate) === now - 500)
    }
})
feature("assignment racing a merge either follows the party or rejects its merged source", {
    when() {
        const fromPartyId = "PCA_TEST_G"
        const toPartyId = "PCA_TEST_H"
        const results = parallel(
            2,
            (i, p) => {
                ec.artifactExecution.disableAuthz()
                if (!i) {
                    call("mantle.party.DuplicateServices.merge#Parties", {fromPartyId: p.fromPartyId, toPartyId: p.toPartyId})
                    return "merged"
                }
                try {
                    return call("mantle.party.PartyServices.set#PartyClassification", {
                        partyId: p.fromPartyId,
                        partyClassificationId: "CustConsumer",
                        fromDate: p.now
                    }).partyClassificationApplId
                } catch (e) {
                    ec.message.clearErrors()
                    return String(e.message)
                }
            },
            {fromPartyId, toPartyId, now},
            {transaction: false}
        )
        const ids = partyId =>
            ec.entity
                .find(entity)
                .condition({partyId})
                .list()
                .map(r => r.partyClassificationApplId)
        return {results, old: ids(fromPartyId), moved: ids(toPartyId)}
    },
    then(r) {
        r.results[0] === "merged"
        r.old.length === 0
        r.results[1].includes("PARTY_UNAVAILABLE") ? r.moved.length === 0 : r.moved[0] === r.results[1]
    }
})
