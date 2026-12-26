// Long work a person asks for, run in the background as them (BackgroundRunServices; mr-boss docs/security/Controls.md, Heavy
// work), over the cost repair, which is done whole or not at all: the answer comes at once, the run keeps how it ended and tells
// who asked, the work needs their own grant, one runs at a time for its record, and one whose server stopped is ended.
const RUN = "mantle.record.BackgroundRun"
const S = "mantle.record.BackgroundRunServices."
const REPAIR = "mantle.ledger.AssetBookServices.repair#ProductAcquireCost"
const fixtures = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
let f
function asUser(userId, run) {
    login(userId)
    try {
        return run()
    } finally {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
const rejected = (name, p) => fixtures().rejected(name, p)
const runOf = backgroundRunId => ec.entity.find(RUN).condition({backgroundRunId}).useCache(false).disableAuthz().one()
const costOf = productId =>
    Array.from(ec.entity.find("mantle.product.asset.Asset").condition({productId}).disableAuthz().list(), row =>
        row.acquireCost.toNumber()
    )
function stock(productId) {
    call("create#mantle.product.Product", {
        productId,
        productName: productId,
        productTypeEnumId: "PtAsset",
        assetTypeEnumId: "AstTpInventory",
        ownerPartyId: f.org,
        amountUomId: "OTH_ea"
    })
    const out = call("mantle.product.AssetServices.receive#Asset", {
        productId,
        facilityId: f.facilityId,
        quantity: 5,
        ownerPartyId: f.org,
        acquireCost: 2
    })
    call("update#mantle.product.asset.Asset", {assetId: out.assetId, acquireCostUomId: "USD"})
}
const wanted = (productId, operationKey, acquireCost = 3) => ({
    runKind: "CostRepair",
    parameters: {organizationPartyId: f.org, productId, acquireCost, changeReason: "Supplier invoice", operationKey}
})
// A run as another server, or this one before it started again, left it
const left = (runKind, recordKey, userId, extra = {}) =>
    call("create#" + RUN, {
        runKind,
        recordKey,
        userId,
        statusId: "BgrRequested",
        requestedDate: ec.user.nowTimestamp,
        requestJson: "{}",
        ...extra
    }).backgroundRunId
function told(work) {
    const capture = ec.factory.getTool("NotificationCapture")
    capture.enable()
    capture.clear()
    try {
        const out = work()
        return Object.assign(out, {
            told: Array.from(capture.getMessages("BackgroundRun"), row => [
                Array.from(row.userIds),
                row.message.progressKey,
                row.message.failed,
                row.message.title
            ])
        })
    } finally {
        capture.disable()
        capture.clear()
    }
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const h = fixtures()
        f = h.fixtures("BGR")
        const permissions = ["ACCOUNTING_VIEW", "ACCOUNTING_ADMIN"]
        f.asker = h.user(f, "ASKER", permissions)
        f.second = h.user(f, "SECOND", permissions)
        f.ungranted = h.user(f, "UNGRANTED", permissions)
        f.reader = h.user(f, "READER", ["ACCOUNTING_VIEW"])
        ec.resource.script("component://mr-mantle/test/ServiceGrants.js").services(f.asker, [REPAIR])
        f.facilityId = "BGR_WH"
        call("create#mantle.facility.Facility", {
            facilityId: f.facilityId,
            facilityTypeEnumId: "FcTpWarehouse",
            ownerPartyId: f.org,
            facilityName: "Run warehouse"
        })
        for (const productId of ["BGR_DONE", "BGR_HELD", "BGR_LOST"]) stock(productId)
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
})

feature("work asked for is done after the answer, keeps what it did, and tells who asked; what can be refused at once is", {
    when() {
        return told(() => {
            const refused = asUser(f.reader, () => rejected(S + "start#Run", wanted("BGR_DONE", "BGR-1")))
            const asked = asUser(f.asker, () => call(S + "start#Run", wanted("BGR_DONE", "BGR-1")))
            ec.factory.waitWorkerPoolEmpty(600)
            const shown = asUser(
                f.asker,
                () => call(S + "get#LatestRun", {runKind: "CostRepair", recordKey: f.org}).backgroundRun
            )
            const others = asUser(
                f.second,
                () => call(S + "get#LatestRun", {runKind: "CostRepair", recordKey: f.org}).backgroundRun
            )
            const state = asUser(f.asker, () => call(S + "get#RunState", {backgroundRunId: asked.backgroundRunId}))
            return {
                refused,
                asked,
                shown,
                others: others || null,
                state,
                run: runOf(asked.backgroundRunId),
                costs: costOf("BGR_DONE")
            }
        })
    },
    then({refused, asked, shown, others, state, run, costs, told}) {
        refused.includes("PERMISSION_DENIED")
        !asked.alreadyApplied
        costs == [3]
        run.statusId == "BgrDone" && run.userId == f.asker && run.requestJson == null && run.endedDate != null
        !shown.running && !shown.failed && shown.resultMessage.includes("1 assets")
        // how it ended is for who asked
        others == null
        state.finished && !state.failed
        told == [[[f.asker], asked.backgroundRunId, false, "Cost repair"]]
    }
})

feature("the work needs the asker's own grant of its service, and a refusal is kept in the run", {
    when() {
        return told(() => {
            const asked = asUser(f.ungranted, () => call(S + "start#Run", wanted("BGR_HELD", "BGR-2")))
            ec.factory.waitWorkerPoolEmpty(600)
            return {
                run: runOf(asked.backgroundRunId),
                runs: ec.entity.find(RUN).condition({recordKey: f.org}).disableAuthz().count(),
                costs: costOf("BGR_HELD")
            }
        })
    },
    then({run, runs, costs, told}) {
        run.statusId == "BgrFailed" && run.failureMessage.includes("not authorized")
        costs == [2]
        // the record keeps its latest run alone
        runs == 1
        told.length == 1 && told[0][2]
    }
})

feature(
    "one runs at a time for its record: the same request answers the one that runs, another is refused, and only its asker runs it",
    {
        when() {
            const p = wanted("BGR_HELD", "BGR-3")
            const waiting = left("CostRepair", f.org, f.asker, {requestJson: JSON.stringify(p.parameters)})
            try {
                return {
                    waiting,
                    again: asUser(f.asker, () => call(S + "start#Run", p)),
                    other: asUser(f.asker, () => rejected(S + "start#Run", wanted("BGR_HELD", "BGR-4", 4))),
                    second: asUser(f.second, () => rejected(S + "start#Run", p)),
                    runs: asUser(f.second, () => rejected(S + "run#Requested", {backgroundRunId: waiting})),
                    state: asUser(f.second, () => rejected(S + "get#RunState", {backgroundRunId: waiting})),
                    seen: asUser(
                        f.second,
                        () => call(S + "get#LatestRun", {runKind: "CostRepair", recordKey: f.org}).backgroundRun
                    ),
                    costs: costOf("BGR_HELD")
                }
            } finally {
                call("delete#" + RUN, {backgroundRunId: waiting})
            }
        },
        then({waiting, again, other, second, runs, state, seen, costs}) {
            again.backgroundRunId == waiting && again.alreadyApplied
            other.includes("RUN_UNDER_WAY")
            second.includes("RUN_UNDER_WAY")
            runs.includes("RUN_UNAVAILABLE")
            state.includes("RUN_UNAVAILABLE")
            seen.running && !seen.isMine && seen.userName.length > 0 && !("resultMessage" in seen)
            costs == [2]
        }
    }
)

feature("a run whose server started again is ended, its asker told, and the work may be asked for again", {
    when() {
        const before = Number(ec.factory.getStatusMap(false).Runtime.Start) - 1000
        const lost = {serverInstanceId: ec.factory.getInstanceId(), startedDate: before}
        const repair = left("CostRepair", f.org, f.asker, {...lost, requestJson: "{}"})
        // a channel's batch that its commit had claimed is given back
        const systemMessageId = call("create#moqui.service.message.SystemMessage", {
            statusId: "SmsgConsuming",
            isOutgoing: "N"
        }).systemMessageId
        const channel = left("ChannelImport", systemMessageId, f.asker, lost)
        const here = left("CostRepair", "BGR_HERE", f.asker, {
            serverInstanceId: ec.factory.getInstanceId(),
            startedDate: ec.user.nowTimestamp
        })
        const shown = told(() => {
            const state = asUser(f.asker, () => call(S + "get#RunState", {backgroundRunId: repair}))
            // as the job runs it, with no user
            logout()
            const {endedCount} = call(S + "end#LostRuns")
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            const [one, other] = [repair, here].map(id => runOf(id).statusId)
            const why = runOf(repair).failureMessage
            const kept = [runOf(repair).requestJson, runOf(repair).endedDate != null]
            const batch = ec.entity
                .find("moqui.service.message.SystemMessage")
                .condition({systemMessageId})
                .disableAuthz()
                .one().statusId
            const again = asUser(f.asker, () => call(S + "start#Run", wanted("BGR_LOST", "BGR-5")))
            ec.factory.waitWorkerPoolEmpty(600)
            return {
                state,
                endedCount,
                one,
                other,
                why,
                kept,
                batch,
                after: runOf(again.backgroundRunId).statusId,
                costs: costOf("BGR_LOST")
            }
        })
        call("delete#" + RUN, {backgroundRunId: here})
        return Object.assign(shown, {repair, channel})
    },
    then({state, endedCount, one, other, why, kept, batch, after, costs, told, repair, channel}) {
        state.finished && state.failed
        endedCount == 2
        one == "BgrFailed" && why.includes("server stopped")
        kept == [null, true]
        other == "BgrRequested"
        batch == "SmsgStaged"
        told
            .slice(0, 2)
            .map(row => row[1])
            .sort() == [repair, channel].sort() && told.every(row => row[0][0] == f.asker)
        after == "BgrDone" && costs == [3]
    }
})
