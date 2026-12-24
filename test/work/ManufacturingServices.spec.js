// Production runs (mantle.work.ManufacturingServices): a run that produces DEMO_1_1 from its BOM components, issuing
// components, producing the assembly, breaking it down, unissuing and cancelling. New spec, no Groovy original.
const effectiveTime = Date.now()
const facilityId = "ZIRET_WH", ownerPartyId = "ORG_ZIZI_RETAIL"
let runId, secondRunId

spec({
    stepwise: true,
    tempSequences: { start: 57800, banks: { "mantle.work.effort.WorkEffort": 20, "mantle.product.asset.Asset": 30, "mantle.product.asset.AssetDetail": 100,
        "mantle.product.issuance.AssetIssuance": 20, "mantle.product.receipt.AssetReceipt": 10, "mantle.ledger.transaction.AcctgTrans": 60 } },
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() },
})

const n = (value) => dec(value).toNumber()
function errorOf(name, params) {
    try { call(name, params) } catch (e) { ec.message.clearErrors(); return String(e.message) }
    return null
}
const we = (id) => ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", id).one()
const wep = (id, type) => Array.from(ec.entity.find("mantle.work.effort.WorkEffortProduct").condition("workEffortId", id).condition("typeEnumId", type).conditionDate("fromDate", "thruDate", null).list())

feature("the BOM of a product", {
    when() {
        const bom = call("mantle.work.ManufacturingServices.get#ProductBomDetail", { productId: "DEMO_1_1", produceQuantity: 2 })
        return { bom }
    },
    then({ bom }) {
        bom.bomDetailList.length >= 1
    },
})

feature("create a production run that consumes the BOM and produces the assembly", {
    when() {
        // components for the run
        for (const component of ["DEMO_SA_1", "DEMO_SA_2", "DEMO_RM_1"]) {
            call("mantle.product.AssetServices.receive#Asset", { productId: component, quantity: 100, facilityId, ownerPartyId, assetTypeEnumId: "AstTpInventory", receivedDate: effectiveTime })
        }
        runId = call("mantle.work.ManufacturingServices.create#ProductionRun", { workEffortName: "Run 1", facilityId, originFacilityId: facilityId,
                produceProductId: "DEMO_1_1", produceEstimatedQuantity: 5, estimatedStartDate: effectiveTime }).workEffortId
        return { consume: wep(runId, "WeptConsume"), produce: wep(runId, "WeptProduce"), run: we(runId) }
    },
    then({ consume, produce, run }) {
        consume.length >= 1
        produce.length == 1
        n(produce[0].estimatedQuantity) == 5
        run.purposeEnumId == "WepProductionRun"
    },
})

feature("change the quantity produced and recreate the consume list", {
    when() {
        call("mantle.work.ManufacturingServices.set#ProducedProductQuantity", { workEffortId: runId, productId: "DEMO_1_1", estimatedQuantity: 8 })
        call("mantle.work.ManufacturingServices.recreate#ConsumeProductsFromProduce", { workEffortId: runId })
        const detail = call("mantle.work.ManufacturingServices.get#ProductionRunProduceConsumeDetail", { workEffortId: runId })
        return { produce: wep(runId, "WeptProduce"), consume: wep(runId, "WeptConsume"), detail }
    },
    then({ produce, consume, detail }) {
        n(produce[0].estimatedQuantity) == 8
        consume.length >= 1
        detail.produceBomDetailList != null
    },
})

feature("display info, pick info and what can still be consumed", {
    when() {
        const display = call("mantle.work.ManufacturingServices.get#ProductionRunDisplayInfo", { workEffortId: runId })
        const pick = call("mantle.work.ManufacturingServices.get#ProductionRunPickInfo", { workEffortId: runId })
        const remaining = call("mantle.work.ManufacturingServices.get#ConsumedAssetRemaining", { workEffortId: runId })
        const complete = call("mantle.work.ManufacturingServices.get#ProducedProductComplete", { workEffortId: runId })
        return { display, pick, remaining, complete }
    },
    then({ display, pick, remaining, complete }) {
        display.workEffort.workEffortId == runId
        pick.workEffort.workEffortId == runId
        remaining != null
        complete.allEstimatedProduced == false
    },
})

feature("issue the components to the run", {
    when() {
        const consume = wep(runId, "WeptConsume")
        const issued = []
        for (const c of consume) {
            const out = call("mantle.product.AssetServices.issue#AnyAssetToWorkEffort", { productId: c.productId, facilityId, workEffortId: runId, quantity: n(c.estimatedQuantity) })
            issued.push(out.assetIdList.length)
        }
        const one = call("mantle.product.AssetServices.issue#AssetToWorkEffort", { assetId: Array.from(ec.entity.find("mantle.product.asset.Asset").condition("productId", consume[0].productId).condition("facilityId", facilityId).list())[0].assetId,
                workEffortId: runId, quantity: 1 })
        const issuances = Array.from(ec.entity.find("mantle.product.issuance.AssetIssuance").condition("workEffortId", runId).list())
        return { issued, issuances: issuances.length }
    },
    then({ issued, issuances }) {
        issuances >= 1
        issued.length >= 1
    },
})

feature("unissue a component and the assembly components, then cancel the run", {
    when() {
        const consume = wep(runId, "WeptConsume")
        call("mantle.work.ManufacturingServices.unissue#Component", { workEffortId: runId, componentProductId: consume[0].productId, componentQuantity: 1 })
        call("mantle.work.ManufacturingServices.unissue#AssemblyComponents", { workEffortId: runId, assemblyProductId: "DEMO_1_1", assemblyQuantity: 1 })
        call("mantle.work.ManufacturingServices.cancel#AssemblyWorkEffort", { workEffortId: runId })
        return { status: we(runId).statusId }
    },
    then({ status }) { status == "WeCancelled" },
})

feature("break down a produced assembly, reducing what the run produced", {
    when() {
        secondRunId = call("mantle.work.ManufacturingServices.create#ProductionRun", { workEffortName: "Run 2", facilityId, originFacilityId: facilityId,
                produceProductId: "DEMO_1_1", produceEstimatedQuantity: 3, estimatedStartDate: effectiveTime }).workEffortId
        const assetId = call("mantle.product.AssetServices.receive#Asset", { productId: "DEMO_1_1", quantity: 3, facilityId, ownerPartyId, assetTypeEnumId: "AstTpInventory",
                workEffortId: secondRunId, receivedDate: effectiveTime }).assetId
        const tooMany = errorOf("mantle.work.ManufacturingServices.breakDown#Assembly", { assetId, workEffortId: secondRunId, quantityToBreakDown: 10 })
        const out = call("mantle.work.ManufacturingServices.breakDown#Assembly", { assetId, workEffortId: secondRunId, quantityToBreakDown: 2 })
        const receipts = Array.from(ec.entity.find("mantle.product.receipt.AssetReceipt").condition("assetId", assetId).condition("workEffortId", secondRunId).list())
        const asset = ec.entity.find("mantle.product.asset.Asset").condition("assetId", assetId).one()
        return { tooMany, out, receipts, asset }
    },
    then({ tooMany, out, receipts, asset }) {
        tooMany.includes("is more than Asset")
        n(out.quantityBrokenDown) == 2
        receipts.length >= 1
        n(receipts.reduce((sum, r) => sum + n(r.quantityAccepted), 0)) == 1
        n(asset.quantityOnHandTotal) == 1
    },
})

feature("one product consumed and produced at the same instant keeps both planning totals and its ended inputs", {
    when() {
        const id = call("mantle.work.ManufacturingServices.create#ProductionRun", {workEffortName: "Rework", facilityId}).workEffortId
        const {writeProducts} = ec.resource.script("component://mr-mantle/service/mantle/work/Production.js")
        const productId = "DEMO_1_1"
        const output = {productId, lineRoleEnumId: "PrlrOutput", stockQuantity: 4}
        const input = {productId, lineRoleEnumId: "PrlrMaterial", stockQuantity: 2}
        writeProducts(id, [input, output, input])
        const first = wep(id, "WeptConsume")[0]
        const result = wep(id, "WeptProduce")[0]
        writeProducts(id, [output])
        const added = call("mantle.work.WorkEffortServices.add#WorkEffortProduct", {
            workEffortId: id, productId, typeEnumId: "WeptConsume", estimatedQuantity: 3
        })
        const raised = call("mantle.work.WorkEffortServices.add#WorkEffortProduct", {
            workEffortId: id, productId, typeEnumId: "WeptConsume", estimatedQuantity: 1
        })
        const history = ec.entity.find("mantle.work.effort.WorkEffortProduct").condition("workEffortId", id).list()
        const next = wep(id, "WeptConsume")[0]
        const {workEffortProductId} = next
        call("mantle.work.WorkEffortServices.update#WorkEffortProduct", {workEffortProductId, estimatedQuantity: 7})
        const planned = wep(id, "WeptConsume")[0]
        call("mantle.work.WorkEffortServices.update#WorkEffortProduct", {workEffortProductId, endNow: true})
        const ended = ec.entity.find("mantle.work.effort.WorkEffortProduct").condition({workEffortProductId}).one()
        return {first, result, added, raised, history, next, planned, ended, current: wep(id, "WeptProduce")[0]}
    },
    then({first, result, added, raised, history, next, planned, ended, current}) {
        n(planned.estimatedQuantity) == 7 && planned.thruDate == null
        n(ended.estimatedQuantity) == 7 && ended.thruDate != null
        n(first.estimatedQuantity) == 4
        n(result.estimatedQuantity) == 4
        n(next.estimatedQuantity) == 4
        history.length == 3
        history.find(row => row.workEffortProductId === first.workEffortProductId).thruDate != null
        first.workEffortProductId != added.workEffortProductId
        next.workEffortProductId == added.workEffortProductId
        raised.workEffortProductId == next.workEffortProductId
        current.workEffortProductId == result.workEffortProductId
    },
})

// The parts are read in no given order: with each set of them short in turn, a short one is read first, last and between.
feature("a product can be made only as often as its scarcest part allows, whichever parts are short and in whatever order", {
    when() {
        const parts = { MFG_SCARCE_A: 1, MFG_SCARCE_B: 2, MFG_SCARCE_C: 3, MFG_SCARCE_D: 5 }
        const ids = Object.keys(parts)
        for (const productId of ["MFG_SCARCE", ...ids])
            call("create#mantle.product.Product", { productId, productName: productId, productTypeEnumId: "PtAsset" })
        for (const toProductId of ids)
            call("create#mantle.product.ProductAssoc", { productId: "MFG_SCARCE", toProductId, productAssocTypeEnumId: "PatMfgBom", quantity: parts[toProductId], fromDate: 0 })
        for (const productId of ids)
            call("mantle.product.AssetServices.receive#Asset", { productId, quantity: 1000, facilityId, ownerPartyId, assetTypeEnumId: "AstTpInventory", receivedDate: effectiveTime })
        // what can be made for issued quantities by part; a part issued none has no issuance
        const canMake = (issued) => {
            const { workEffortId } = call("create#mantle.work.effort.WorkEffort", { workEffortTypeEnumId: "WetTask", workEffortName: "Scarce", statusId: "WeInProgress", facilityId, ownerPartyId })
            call("create#mantle.work.effort.WorkEffortProduct", { workEffortId, productId: "MFG_SCARCE", fromDate: 0, typeEnumId: "WeptProduce", estimatedQuantity: 3 })
            for (const [productId, quantity] of Object.entries(issued)) {
                call("create#mantle.work.effort.WorkEffortProduct", { workEffortId, productId, fromDate: 0, typeEnumId: "WeptConsume", estimatedQuantity: parts[productId] * 3 })
                if (quantity) call("mantle.product.AssetServices.issue#AnyAssetToWorkEffort", { workEffortId, productId, facilityId, quantity })
            }
            const made = call("mantle.work.ManufacturingServices.get#ConsumedAssetRemaining", { workEffortId }).assemblyCanProduceQty
            return made.MFG_SCARCE == null ? 0 : n(made.MFG_SCARCE)
        }
        const enough = Object.fromEntries(ids.map((id) => [id, parts[id] * 3]))
        const found = {}
        for (let set = 0; set < 1 << ids.length; set++) {
            const short = ids.filter((id, at) => set & (1 << at))
            const issue = (kits) => canMake({ ...enough, ...Object.fromEntries(short.map((id) => [id, parts[id] * kits + parts[id] - 1])) })
            // parts for no whole kit, for one and a rest, and none of the first short one
            const made = [issue(0), issue(1), short.length ? canMake({ ...enough, [short[0]]: 0 }) : 3].join()
            ;(found[made] = found[made] || []).push(short.length)
        }
        return { found }
    },
    then({ found }) {
        Object.keys(found).sort() == ["0,1,0", "3,3,3"]
        found["3,3,3"] == [0]
        found["0,1,0"].length == 15
    },
})
