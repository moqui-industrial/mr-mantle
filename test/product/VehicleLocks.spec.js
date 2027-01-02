// Two people at one moment with the meters, papers and fuel of a household's things (mantle.product.BelongingServices): one sent twice
// makes one record with one reading, and of two that change or renew the same the second is told. Run: ./moq test mr-mantle --spec VehicleLocks
const fixture = ec.resource
    .script("component://mr-mantle/test/product/VehicleFixture.js")
    .vehicles({prefix: "HVK", artifact: "mantle.spec.VehicleLocks", call, login})
const {HOME, METER, PAPER, ENTRY, B} = fixture
const {id, rows, doing, must, day, setUp, car, reading, readings, fill, paper} = fixture

spec({
    setupSpec: setUp,
    cleanup() {
        ec.message.clearErrors()
    }
})

// The service asked by Bob and by Carol at one moment, each in a transaction of its own: what each was answered, or the code of the refusal
const together = (service, parameters) =>
    Array.from(
        parallel(
            2,
            (threadNum, {users, HOME, service, parameters, key}) => {
                const state = ec.cache.getCache("mantle.spec.vehicleLocks")
                login(users[threadNum])
                ec.artifactExecution.disableAuthz()
                ec.resource.script("component://mr-mantle/service/mantle/Access.js").enterHousehold(HOME)
                state.put(key + threadNum, "here")
                for (let i = 0; i < 300 && !(state.get(key + "0") && state.get(key + "1")); i++) sleep(5)
                try {
                    return ec.transaction.runRequireNew(30, "Not done", () => {
                        const out = ec.service.sync().name(service).parameters(parameters).disableAuthz().call() || {}
                        if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                        return out.alreadyApplied ? "again" : "done"
                    })
                } catch (error) {
                    return String(error.message).replace(/^[^]*?\b([A-Z]+_[A-Z_]+): [^]*$/, "$1")
                } finally {
                    ec.message.clearErrors()
                }
            },
            {users: [id("BOB"), id("CAROL")], HOME, service: B + service, parameters, key: service + JSON.stringify(parameters)},
            {timeout: 30, transaction: false}
        )
    ).sort()

feature("one that is sent twice at once is written once, by its key or as the same number of the same day", {
    when() {
        const assetId = car("Twice")
        const read = together("record#AssetReading", {assetId, meterValue: 100})
        const fueled = together("store#AssetEnergyEntry", {
            assetId,
            energyTypeEnumId: "AenGasoline",
            quantity: 5,
            meterValue: 200,
            operationKey: "hvk-fuel"
        })
        const papers = together("store#AssetPaper", {assetId, registrationTypeEnumId: "ArtInsurance", operationKey: "hvk-paper"})
        return {
            answers: [read, fueled, papers],
            readings: readings(assetId),
            entries: rows(ENTRY, {assetId}).length,
            papers: rows(PAPER, {assetId}).length
        }
    },
    then({answers, readings, entries, papers}) {
        answers ==
            [
                ["again", "done"],
                ["again", "done"],
                ["again", "done"]
            ]
        readings == [100, 200]
        entries == 1
        papers == 1
    }
})

feature("of two who change, renew or take back the same at once one does, and the other is told", {
    when() {
        const assetId = car("Both")
        const revisionOf = (entity, key) => String(Number(rows(entity, key)[0].lastUpdatedStamp))
        const {assetMeterId} = must(reading(assetId, 100, -9))
        const {assetEnergyEntryId} = must(fill(assetId, {entryDay: day(-5), quantity: 5, meterValue: 200}))
        const {assetRegSeqId} = must(paper(assetId, {thruDay: day(9)}))
        // an entry and its reading are changed as one
        const entry = () => {
            const [{revision}] = must(doing("SAM", "find#AssetEnergyEntries", {assetId})).energyList
            return {assetEnergyEntryId, expectedRevision: revision}
        }
        const out = {
            reading: together("record#AssetReading", {
                assetId,
                assetMeterId,
                meterValue: 120,
                expectedRevision: revisionOf(METER, {assetMeterId})
            }),
            entry: together("store#AssetEnergyEntry", {...entry(), meterValue: 220}),
            renewed: together("store#AssetPaper", {
                assetId,
                registrationTypeEnumId: "ArtInsurance",
                renewsAssetRegSeqId: assetRegSeqId
            }),
            ended: together("end#AssetPaper", {
                assetId,
                assetRegSeqId,
                expectedRevision: revisionOf(PAPER, {assetId, assetRegSeqId})
            }),
            deleted: together("delete#AssetEnergyEntry", entry())
        }
        return {out, readings: readings(assetId), papers: rows(PAPER, {assetId}).length}
    },
    then({out, readings, papers}) {
        out.reading == ["REVISION_CHANGED", "done"]
        out.entry == ["REVISION_CHANGED", "done"]
        out.renewed == ["ALREADY_RENEWED", "done"]
        out.ended == ["REVISION_CHANGED", "done"]
        out.deleted == ["RECORD_UNAVAILABLE", "done"]
        readings == [120]
        papers == 2
    }
})
