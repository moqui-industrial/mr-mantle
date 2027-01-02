// The shared supply plan (design-crosscut CX-PLANNING, §3.20 and §4.2; design-manufacturing §7 SupplyPlanning;
// impl-manufacturing P13): mantle.product.SupplyPlanningServices' run#SupplyPlan, get#SupplyPlan, store#PlanSchedule,
// convert#PlanningSuggestions and the scheduled run.
//
// A run plans an organization's facility set: each facility of the set (a warehouse or plant) is netted with the facilities
// under it (its lines), so a run on a line and a run on the warehouse itself both count (F16). Netting reads the sources
// get#InventoryProjectedInfo sums (available stock, open sales demand less its reservations, the WeptConsume and WeptProduce
// rows of every run not completed, drafts included) from the entities in the run's own transaction, adds open purchase
// order supply and the minimum stock, and tells kit assemblies apart: a pick-assembly kit's sales demand is its kit
// components' demand, and a kit assembly run's rows are shown and not netted (it was made for an order already counted).
// get#InventoryProjectedInfo itself is not called: it reads the search index, which lags the commit (a run just converted
// would be suggested again), its run documents carry no purpose (kits cannot be told apart), and it files a run under its
// facility's parent, so a run on the warehouse is missed (impl-manufacturing F-P13-1).
//
// Make demand is exploded level by level through get#BomExplosion's requirements, which stop at a non-phantom
// sub-assembly (whose own stock and supply net before its shortage is exploded) and blow phantoms through (§4, Q8; F24):
// every product's level is one more than its deepest parent, and a product is netted once, after all its parents. A make
// suggestion's release date is its required date less the BOM's lead and preparation days (or, with the production
// policy's routing basis, its routing's standard hours as days; R-MFG-31). Held quantity (quarantined stock, with its
// inspection's due date) is a pending-release line, left out of netting unless the organization's plan schedule nets what
// is due within the lead time (§4). check#ProductUsable is called for each suggestion, so an obsolete product is an
// exception, never a silent zero. Each suggestion stands on a Requirement of the organization
// (Requirement.organizationPartyId), in the stock unit (Requirement.quantityUomId).
//
// Each facility is in one current plan (PlanningRunFacility): a new run ends the unconverted suggestions for what it plans,
// whichever run made them, and reuses their requirements; what an earlier plan keeps of a facility netted with one the run
// took is netted again there. Which schedule plans a facility is fixed by who names it (schedulesOf), never by which runs.
//
// Conversion turns make suggestions into draft runs through mantle.work.ProductionServices.create#ProductionOrder (never a
// release), each suggestion on its own: the requirement locked, its covered quantity read, the run created with the method
// as of the plan date (or the date given), then the RequirementSupply link to the run. A second
// conversion of a covered requirement answers its existing run. A stale run (superseded, or older than the policy's
// freshness limit) is refused. A buy suggestion (impl-purchasing P14a) is converted by a buyer into a line of a draft
// purchase order of its supplier for its facility (convertBuy: one order per supplier and facility in the call, never placed
// or approved); a requirement another conversion already covered is refused DEMAND_ALREADY_COVERED, naming its supply, while
// a retry of the same operation answers it. Transfer suggestions are shown with their source; their conversion is
// Warehouse's (impl-manufacturing §7). The reorder rule of a product at a facility of the set (ProductFacility, R-PUR-19)
// orders up to its maximum stock (RdmUpToMaximum) or at least its reorder quantity (RdmFixedQuantity) once the projection
// falls below the minimum; a snoozed rule still shows its shortage, and only an automatic conversion skips it
// (SUGGESTION_SNOOZED). An outside-processing requirement (request#SubcontractService's
// RqTpProduct requirement of a service, with its RstOperationDemand link to the operation; impl-manufacturing P14) is a
// PsmOutside suggestion of the run that plans its facility, never netted; a buyer converts it into a line of a
// draft purchase order of its supplier, with OrderItemWorkEffort to the operation (convertOutside). A buy suggestion's other
// routes (impl-purchasing P14b, SupplyPlanningRoutes.js): where the buying policy sends plan buys to purchase requests
// (planBuyToRequest), a purchase request of the organization's facility sent to its approval; for customer-order demand on
// the buyer's choice, P7's drop-ship route (the sales line moved to the supplier's drop-ship facility). The lines of the
// organization's approved purchase requests not yet ordered (and of a submitted one a conversion made) are supply.
// hemp: mr-mantle:process/PlanSupply
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const facilityScope = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const {find, one, oneWith, rows, ms, denied, call, probe, dateText, access} = lib

// the identity of a run's facility set: its sorted ids, however many, as one hash
const setHash = setKey => ec.resource.digestText(setKey, "sha256")
const RUN = "mantle.request.requirement.PlanningRun",
    RUN_FACILITY = "mantle.request.requirement.PlanningRunFacility",
    SUGGESTION = "mantle.request.requirement.PlanningSuggestion",
    SUPPLY = "mantle.request.requirement.RequirementSupply",
    SCHEDULE = "mantle.request.requirement.PlanSchedule",
    SCHEDULE_STATE = "mantle.request.requirement.PlanScheduleState",
    SCHEDULE_FACILITY = "mantle.request.requirement.PlanScheduleFacility",
    REQUIREMENT = "mantle.request.requirement.Requirement",
    REQUIREMENT_PARTY = "mantle.request.requirement.RequirementParty",
    FACILITY = "mantle.facility.Facility",
    PRODUCT = "mantle.product.Product",
    ASSET = "mantle.product.asset.Asset",
    WORK = "mantle.work.effort.WorkEffort",
    WEP = "mantle.work.effort.WorkEffortProduct",
    BOM = "mantle.product.bom.ProductBom",
    DECISION = "mantle.work.method.MethodReleaseDecision"
// An instant (millis) moved by days (a fraction is exact time after the whole days) on the calendar of a zone, so a lead
// time or a fence keeps its wall time across a DST change (TimeZones.plusPeriod).
const daysFrom = (millis, days, zone) => ms(zones.plusPeriod(String(millis), Number(days), "TF_day", zone))
// the order part statuses of firm demand and supply (quotes, carts and wish lists are not)
const firmOrderStatuses = ["OrderPlaced", "OrderHold", "OrderProcessing", "OrderApproved", "OrderSent"]
const closedRunStatuses = ["WeComplete", "WeClosed", "WeCancelled"]
const openSuggestionStates = ["PssProposed", "PssPartial", "PssException"]
// who reads a plan (any planner mount: the production reader, a planner; Purchasing and Warehouse add their view
// permissions when they mount it; the buyer of outside processing reads the plan to convert) and who converts each method
// (Purchasing adds buy, Warehouse transfer; P14 the outside-processing buy)
// (Purchasing's reader holds SUPPLY_PLAN_VIEW, impl-purchasing P14a)
const readPermissions = ["SUPPLY_PLAN_RUN", "SUPPLY_PLAN_VIEW", "PRODUCTION_PLAN", "PRODUCTION_VIEW", "PURCHASE_ORDER_EDIT"]
const convertPermissions = {PsmMake: "PRODUCTION_PLAN", PsmOutside: "PURCHASE_ORDER_EDIT", PsmBuy: "PURCHASE_ORDER_EDIT"}
// the requirement statuses an outside-processing suggestion is planned from, and its demand link (which covers nothing)
const outsideStatuses = ["RqmtStProposed", "RqmtStApproved"]
const demandSupplyType = "RstOperationDemand"
const productLimit = 500
const facilityDepth = 4

const {blank, dec, enumText, statusText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const str = value => (blank(value) ? null : String(value))
const zero = () => toDecimal(0)
const text = value => (value == null ? null : dec(value).compare(0) === 0 ? "0" : String(dec(value).toNumber()))
const listOf = value =>
    value == null || value === ""
        ? []
        : Array.isArray(value) || typeof value !== "string"
          ? Array.from(value).map(String).filter(Boolean)
          : String(value)
                .split(",")
                .map(each => each.trim())
                .filter(Boolean)
const facilityName = facility => (facility ? facility.facilityName || facility.facilityId : "")
const productionPolicy = () => ec.resource.script("component://mr-mantle/service/mantle/work/ProductionPolicy.js")
const methodPolicy = () => ec.resource.script("component://mr-mantle/service/mantle/product/MethodPolicy.js")
const boms = () => ec.resource.script("component://mr-mantle/service/mantle/product/Boms.js")
const routings = () => ec.resource.script("component://mr-mantle/service/mantle/work/Routings.js")
const workCalendar = () => ec.resource.script("component://mr-mantle/service/mantle/work/ProductionCalendar.js")
const routes = () => ec.resource.script("component://mr-mantle/service/mantle/product/SupplyPlanningRoutes.js")

// ===== scope =====
// Whose plans the user reaches: every organization's for an administrator of Manufacturing or of Purchasing, the two areas whose
// permissions a plan asks (readPermissions); anyone else those they work for.
function planScope() {
    const making = facilityScope.scope("MANUFACTURING")
    return making.allOrganizations ? making : facilityScope.scope("PURCHASING")
}
// A conversion is its own area's: a production run Manufacturing's, a purchase made from a plan Purchasing's
const convertScope = methodEnumId => facilityScope.scope(methodEnumId === "PsmMake" ? "MANUFACTURING" : "PURCHASING")
function requireAny(permissions) {
    if (!ec.user.userId) denied("PERMISSION_DENIED", "A signed-in user is required")
    if (!permissions.some(access.has)) denied("PERMISSION_DENIED", permissions.join(" or ") + " is required")
}
// A facility closed by now (its closedDate reached) is planned no more: not as a top warehouse or plant, a line under one, or
// a facility a schedule names or a run is given.
const open = facility => !facility.closedDate || ms(facility.closedDate) > ms(ec.user.nowTimestamp)
// The organization's open warehouses and plants that are under no other open one.
const planned = facility => ["FcTpWarehouse", "FcTpPlant"].includes(facility.facilityTypeEnumId) && open(facility)
function topFacilities(organizationPartyId) {
    return rows(FACILITY, {ownerPartyId: organizationPartyId})
        .filter(planned)
        .filter(facility => !ancestorsOf(facility.facilityId).some(planned))
}
// The facilities a facility is under, the nearest first, as long as their owner is the same.
function ancestorsOf(facilityId) {
    const out = []
    let facility = one(FACILITY, {facilityId})
    while (facility?.parentFacilityId && out.length < 20) {
        const parent = one(FACILITY, {facilityId: facility.parentFacilityId})
        if (!parent || parent.ownerPartyId !== facility.ownerPartyId || out.some(row => row.facilityId === parent.facilityId)) break
        out.push(parent)
        facility = parent
    }
    return out
}
const inOrder = (a, b) => String(a).localeCompare(String(b))
// The facilities given as the nodes of a plan: each with those under it that are planned with it, down to one that
// namedElsewhere(facilityId, the node's) says another schedule names (without). One under another node is part of it.
function nodesOf(facilityIds, namedElsewhere) {
    const nodes = facilityIds
        .map(facilityId => one(FACILITY, {facilityId}))
        .filter(facility => facility && open(facility))
        .map(facility => {
            const without = []
            const ids = facilityTree(facility, id => {
                const elsewhere = namedElsewhere(id, facility.facilityId)
                if (elsewhere) without.push(id)
                return elsewhere
            })
            return {facilityId: facility.facilityId, facilityName: facilityName(facility), facilityIds: ids, without}
        })
    return nodes.filter(node => !nodes.some(other => other !== node && other.facilityIds.includes(node.facilityId)))
}
// The organization's plan schedules with the facilities each names, its set (facilityIds) and its nodes. A facility is the
// schedule's that names it, else of the one that names its nearest parent, else of the one that names none (the rest); it is
// named by one at most, so no facility is ever in two, whatever is moved, paused or run first.
function schedulesOf(organizationPartyId) {
    const schedules = rows(SCHEDULE, {organizationPartyId})
        .sort((a, b) => inOrder(a.planScheduleId, b.planScheduleId))
        .map(row => ({
            row,
            named: rows(SCHEDULE_FACILITY, {planScheduleId: row.planScheduleId})
                .map(each => each.facilityId)
                .sort(inOrder)
        }))
    const own = (schedule, facilityIds) => {
        schedule.facilityIds = facilityIds
        schedule.nodes = nodesOf(facilityIds, id => namesOf(schedules, id, schedule))
        schedule.owned = new Set(schedule.nodes.flatMap(node => node.facilityIds))
    }
    const naming = schedules.filter(schedule => schedule.named.length)
    for (const schedule of naming) own(schedule, schedule.named)
    for (const schedule of schedules.filter(each => !each.named.length))
        own(schedule, restOf(organizationPartyId, naming))
    return schedules
}
// Whether a schedule other than the one given names a facility.
const namesOf = (schedules, facilityId, schedule) => schedules.some(each => each !== schedule && each.named.includes(facilityId))
// The set of a schedule that names no facility: the top warehouses and plants that are not another schedule's.
const restOf = (organizationPartyId, naming) =>
    topFacilities(organizationPartyId)
        .map(facility => facility.facilityId)
        .filter(facilityId => !naming.some(schedule => schedule.owned.has(facilityId)))
        .sort(inOrder)
// The one schedule every facility given is of, or null: what a run of them takes its horizon and options from.
const scheduleFor = (schedules, facilityIds) =>
    (facilityIds.length && schedules.find(schedule => facilityIds.every(id => schedule.owned.has(id)))) || null
// The schedules that have facilities another gave up run now.
function runNow(schedules, facilityIds) {
    for (const schedule of schedules)
        if (facilityIds.some(id => schedule.owned.has(id)))
            call("store#" + SCHEDULE_STATE, {planScheduleId: schedule.row.planScheduleId, nextRunDate: ec.user.nowTimestamp})
}
// A plan schedule of one of the user's organizations.
function requireSchedule(planScheduleId) {
    const row = one(SCHEDULE, {planScheduleId})
    if (!row || !facilityScope.owns(planScope(), row.organizationPartyId))
        denied("RECORD_UNAVAILABLE", "Plan schedule " + planScheduleId + " is not available")
    return row
}
// The organization and facility set of a request, in the user's organizations: the organization given, else the schedule's,
// else the first facility's owner, else the active organization, else the user's first; the facilities given (each the
// organization's), else those of the schedule given or of the organization's only one, else its top warehouses and plants.
// With mayBeEmpty a schedule with nothing left to plan has an empty set; otherwise an empty set is refused.
function scopeOf(p, mayBeEmpty = false) {
    const userScope = planScope()
    const given = str(p.planScheduleId) ? requireSchedule(str(p.planScheduleId)) : null
    const facilityIds = listOf(p.facilityIds)
        .concat(listOf(p.facilityId))
        .filter((id, index, all) => all.indexOf(id) === index)
    const first = facilityIds.length ? one(FACILITY, {facilityId: facilityIds[0]}) : null
    const organizationPartyId =
        str(p.organizationPartyId) ||
        given?.organizationPartyId ||
        first?.ownerPartyId ||
        userScope.activeOrganizationPartyId ||
        userScope.memberPartyIds[0] ||
        null
    if (
        !organizationPartyId ||
        !one("mantle.party.PartyRole", {partyId: organizationPartyId, roleTypeId: "OrgInternal"}) ||
        !facilityScope.owns(userScope, organizationPartyId)
    )
        denied("RECORD_UNAVAILABLE", "Organization " + (organizationPartyId || "") + " is not available")
    if (given && given.organizationPartyId !== organizationPartyId)
        denied("RECORD_UNAVAILABLE", "Plan schedule " + given.planScheduleId + " is not available")
    let ids = facilityIds
    if (!ids.length) {
        const schedules = schedulesOf(organizationPartyId)
        const schedule = given
            ? schedules.find(each => each.row.planScheduleId === given.planScheduleId)
            : schedules.length === 1
              ? schedules[0]
              : null
        ids = schedule ? schedule.facilityIds : topFacilities(organizationPartyId).map(row => row.facilityId)
    }
    const facilities = ids.map(facilityId => {
        const facility = one(FACILITY, {facilityId})
        if (!facility || facility.ownerPartyId !== organizationPartyId || !facilityScope.owns(userScope, facility.ownerPartyId))
            denied("RECORD_UNAVAILABLE", "Facility " + facilityId + " is not available")
        return facility
    })
    if (!facilities.length && !(mayBeEmpty && given)) denied("FACILITY_REQUIRED", "Choose the facilities to plan")
    facilities.sort((a, b) => String(a.facilityId).localeCompare(String(b.facilityId)))
    return {userScope, organizationPartyId, facilities, setKey: facilities.map(row => row.facilityId).join(",")}
}
// A facility and those under it of the same owner (its lines), at most a few levels down; one left out is left out with what
// is under it.
function facilityTree(facility, leaveOut) {
    const ids = [facility.facilityId]
    let level = [facility.facilityId]
    for (let depth = 0; depth < facilityDepth && level.length; depth++) {
        const children = Array.from(
            find(FACILITY, {ownerPartyId: facility.ownerPartyId}).condition("parentFacilityId", "in", level).list()
        )
            .filter(open)
            .map(row => row.facilityId)
            .filter(id => !ids.includes(id) && !leaveOut(id))
        ids.push(...children)
        level = children
    }
    return ids
}

// ===== demand and supply =====
// A recurring base (OrpRecurringTemplate, impl-sales P16) or a quote template (OrpSalesQuoteTemplate) is no demand: only the orders
// generated from a base are.
const templatePurposes = ["OrpRecurringTemplate", "OrpSalesQuoteTemplate"]
function templateOrder(orderId) {
    return templatePurposes.includes(one("mantle.order.OrderHeader", {orderId})?.orderPurposeEnumId)
}
// The open sales demand of the organization at a facility set, by product: what is ordered less what was issued and
// reserved (the reserved quantity is out of the available stock already, its unavailable part as a negative available
// to promise). A kit's line is its kit components' demand.
function salesDemand(ctx, node) {
    const parts = Array.from(
        find("mantle.order.OrderPart", {vendorPartyId: ctx.organizationPartyId})
            .condition("facilityId", "in", node.facilityIds)
            .condition("statusId", "in", firmOrderStatuses)
            .list()
    ).filter(part => !templateOrder(part.orderId))
    const byProduct = new Map()
    const add = (productId, line) => {
        if (!byProduct.has(productId)) byProduct.set(productId, [])
        byProduct.get(productId).push(line)
    }
    for (const part of parts) {
        const items = rows("mantle.order.OrderItem", {orderId: part.orderId, orderPartSeqId: part.orderPartSeqId}).filter(
            item => item.productId
        )
        for (const item of items) {
            // in the product's stock unit, as what is issued, reserved and planned is
            const units = ec.resource.script("component://mr-mantle/service/mantle/order/LineUnits.js").of(item)
            const ordered = units.converted ? units.stockQuantity : dec(item.quantity)
            const keyOf = {orderId: item.orderId, orderItemSeqId: item.orderItemSeqId}
            // issued and reserved by product: a kit's line is issued as the kit and reserved as its components
            const sums = (entity, quantityOf) => {
                const byId = new Map()
                for (const row of rows(entity, keyOf)) {
                    const quantity = quantityOf(row)
                    if (quantity.compare(0) > 0) byId.set(row.productId, (byId.get(row.productId) || zero()).add(quantity))
                }
                return byId
            }
            const issued = sums("mantle.product.issuance.AssetIssuance", row => dec(row.quantity))
            // the whole reservation not issued: its unavailable part is a negative available to promise already
            // (reserve#AssetForOrderItem), as get#InventoryProjectedInfo's orderNotReserved has it
            const reserved = sums("mantle.product.issuance.AssetReservation", row => dec(row.quantityNotIssued ?? row.quantity))
            const sumOf = map => Array.from(map.values()).reduce((total, quantity) => total.add(quantity), zero())
            const date = item.requiredByDate || part.shipBeforeDate || null
            const line = {
                kind: "sales",
                label: "Sales order " + item.orderId + " line " + item.orderItemSeqId,
                orderId: item.orderId,
                orderItemSeqId: item.orderItemSeqId,
                date
            }
            const product = one(PRODUCT, {productId: item.productId})
            if (product?.productTypeEnumId === "PtPickAssembly") {
                const notIssued = ordered.subtract(issued.get(item.productId) || zero())
                if (notIssued.compare(0) <= 0) continue
                for (const component of kitComponents(item.productId, notIssued, ctx.planDate)) {
                    // a component's reservation counts once, also when nested kits name it twice
                    const held = reserved.get(component.productId) || zero()
                    const taken = held.compare(component.quantity) < 0 ? held : component.quantity
                    reserved.set(component.productId, held.subtract(taken))
                    const open = component.quantity.subtract(taken)
                    if (open.compare(0) > 0)
                        add(
                            component.productId,
                            Object.assign({}, line, {
                                kind: "kitSales",
                                label: line.label + ", kit " + item.productId,
                                quantity: open
                            })
                        )
                }
                continue
            }
            const open = ordered.subtract(sumOf(issued)).subtract(sumOf(reserved))
            if (open.compare(0) > 0) add(item.productId, Object.assign({}, line, {quantity: open}))
            // what its reservations hold without stock is netted as the negative available to promise; shown and pegged
            // here, so a shortage it makes keeps the sales line (its RequirementOrderItem, R-PUR-37; impl-purchasing P14b)
            const waiting = rows("mantle.product.issuance.AssetReservation", keyOf)
                .filter(row => row.productId === item.productId)
                .reduce((total, row) => total.add(dec(row.quantityNotAvailable)), zero())
            if (waiting.compare(0) > 0)
                add(
                    item.productId,
                    Object.assign({}, line, {
                        kind: "salesWaiting",
                        label: line.label + ", reserved without stock",
                        quantity: waiting,
                        netted: false,
                        pegged: true
                    })
                )
        }
    }
    return byProduct
}
// The components of a pick-assembly kit for a quantity, nested kits through their components (Products' kit
// components: ProductAssoc PatMfgBom in effect at the date).
function kitComponents(productId, quantity, date, depth = 0) {
    if (depth > 16) return []
    const out = []
    for (const edge of rows("mantle.product.ProductAssoc", {productId, productAssocTypeEnumId: "PatMfgBom"}).filter(row =>
        lib.active(row, date)
    )) {
        const needed = quantity.multiply(dec(edge.quantity || 1))
        const child = one(PRODUCT, {productId: edge.toProductId})
        if (child?.productTypeEnumId === "PtPickAssembly") out.push(...kitComponents(edge.toProductId, needed, date, depth + 1))
        else out.push({productId: edge.toProductId, quantity: needed})
    }
    return out
}
// The WeptConsume and WeptProduce rows of the organization's runs not completed at a facility set, by product: a production
// run's remaining consumption is demand and its remaining output supply; a kit assembly's are shown, not netted.
function runRows(ctx, node) {
    const runs = Array.from(
        find(WORK, {ownerPartyId: ctx.organizationPartyId})
            .condition("facilityId", "in", node.facilityIds)
            .condition("statusId", "not-in", closedRunStatuses)
            .condition("purposeEnumId", "in", ["WepProductionRun", "WepPickAssembly"])
            .list()
    )
    const byProduct = new Map()
    if (!runs.length) return byProduct
    const runById = new Map(runs.map(run => [run.workEffortId, run]))
    const products = Array.from(
        find(WEP)
            .condition("workEffortId", "in", Array.from(runById.keys()))
            .condition("typeEnumId", "in", ["WeptConsume", "WeptProduce"])
            .list()
    ).filter(row => lib.active(row, ctx.planDate))
    for (const row of products) {
        const run = runById.get(row.workEffortId)
        const produce = row.typeEnumId === "WeptProduce"
        const done = produce
            ? rows("mantle.product.receipt.AssetReceipt", {workEffortId: row.workEffortId, productId: row.productId}).reduce(
                  (total, receipt) => total.add(dec(receipt.quantityAccepted)),
                  zero()
              )
            : rows("mantle.product.issuance.AssetIssuance", {workEffortId: row.workEffortId, productId: row.productId}).reduce(
                  (total, issuance) => total.add(dec(issuance.quantity)),
                  zero()
              )
        const remaining = dec(row.estimatedQuantity).subtract(done)
        if (remaining.compare(0) <= 0) continue
        const kit = run.purposeEnumId !== "WepProductionRun"
        const line = {
            kind: kit ? (produce ? "kitOutput" : "kitMaterial") : produce ? "runOutput" : "runMaterial",
            label:
                (kit ? "Kit assembly " : "Work order ") + run.workEffortId + (run.statusId === "WeInPlanning" ? " (draft)" : ""),
            workEffortId: run.workEffortId,
            date: produce ? run.estimatedCompletionDate || null : run.estimatedStartDate || null,
            quantity: remaining,
            supply: produce,
            netted: !kit
        }
        if (!byProduct.has(row.productId)) byProduct.set(row.productId, [])
        byProduct.get(row.productId).push(line)
    }
    return byProduct
}
// The minimum stock of products at the facilities of the set (ProductFacility), as demand, with the reorder rule a shortage
// reads (reorderOf, R-PUR-19): its method, maximum stock, reorder quantity and snooze. A rule ordering up to its maximum
// counts with no minimum too (its reorder point is then zero).
function minimumStock(ctx, node) {
    const byProduct = new Map()
    for (const row of rows("mantle.facility.ProductFacility", {facilityId: node.facilityId})) {
        const minimum = dec(row.minimumStock)
        const upToMaximum = row.reorderMethodEnumId === "RdmUpToMaximum" && dec(row.maximumStock).compare(0) > 0
        if (minimum.compare(0) <= 0 && !upToMaximum) continue
        byProduct.set(row.productId, [
            {
                kind: "minimum",
                label: "Minimum stock at " + node.facilityName,
                date: null,
                quantity: minimum.compare(0) > 0 ? minimum : zero(),
                rule: {
                    facilityId: node.facilityId,
                    minimumStock: minimum,
                    maximumStock: row.maximumStock == null ? null : dec(row.maximumStock),
                    reorderQuantity: row.reorderQuantity == null ? null : dec(row.reorderQuantity),
                    reorderMethodEnumId: row.reorderMethodEnumId || null,
                    snoozeThruDate: row.snoozeThruDate || null
                }
            }
        ])
    }
    return byProduct
}
// What a shortage orders beyond its net quantity by the reorder rule of its facility: up to the maximum stock, or at least
// the reorder quantity; the line that explains it, else none.
function reorderOf(row) {
    const rule = row.lines.find(line => line.kind === "minimum" && line.rule)?.rule
    if (!rule) return {extra: zero(), line: null, rule: null}
    let extra = zero(),
        label = null
    if (rule.reorderMethodEnumId === "RdmUpToMaximum" && rule.maximumStock && rule.maximumStock.compare(rule.minimumStock) > 0) {
        extra = rule.maximumStock.subtract(rule.minimumStock)
        label = "Up to the maximum stock of " + text(rule.maximumStock)
    } else if (
        rule.reorderMethodEnumId === "RdmFixedQuantity" &&
        rule.reorderQuantity &&
        rule.reorderQuantity.compare(row.net) > 0
    ) {
        extra = rule.reorderQuantity.subtract(row.net)
        label = "At least the reorder quantity of " + text(rule.reorderQuantity)
    }
    if (extra.compare(0) <= 0) return {extra: zero(), line: null, rule}
    return {extra, rule, line: {kind: "reorder", label, date: null, quantity: extra, netted: true}}
}
// Whether a reorder rule (or a product's ProductFacility row) is snoozed at a date.
const snoozedAt = (rule, date) => !!rule?.snoozeThruDate && ms(rule.snoozeThruDate) > ms(date || ec.user.nowTimestamp)
// The organization's transfers in transit to a node, by product: each transfer line's issuances less what its receipts
// accepted and rejected (Transfers.js sums the two apart, F37). The origin's stock is out of its available to promise once
// issued, so it is supply at the destination until received (get#InventoryProjectedInfo counts no transfer).
function transferRows(ctx, node) {
    const byProduct = new Map()
    const shipments = Array.from(
        find("mantle.shipment.Shipment", {shipmentTypeEnumId: "ShpTpTransfer", fromPartyId: ctx.organizationPartyId})
            .condition("statusId", "not-in", ["ShipDelivered", "ShipRejected", "ShipCancelled"])
            .list()
    )
    for (const shipment of shipments) {
        const segments = rows("mantle.shipment.ShipmentRouteSegment", {shipmentId: shipment.shipmentId}).sort((a, b) =>
            String(a.shipmentRouteSegmentSeqId).localeCompare(String(b.shipmentRouteSegmentSeqId))
        )
        const destinationId = [...segments].reverse().find(row => row.destinationFacilityId)?.destinationFacilityId || null
        if (!destinationId || !node.facilityIds.includes(destinationId)) continue
        for (const source of rows("mantle.shipment.ShipmentItemSource", {shipmentId: shipment.shipmentId})) {
            if (source.statusId === "SisCancelled" || !source.productId) continue
            const issued = rows("mantle.product.issuance.AssetIssuance", {
                shipmentItemSourceId: source.shipmentItemSourceId
            }).reduce((total, row) => total.add(dec(row.quantity)), zero())
            const received = rows("mantle.product.receipt.AssetReceipt", {
                shipmentItemSourceId: source.shipmentItemSourceId
            }).reduce((total, row) => total.add(dec(row.quantityAccepted)).add(dec(row.quantityRejected)), zero())
            const inTransit = issued.subtract(received)
            if (inTransit.compare(0) <= 0) continue
            if (!byProduct.has(source.productId)) byProduct.set(source.productId, [])
            byProduct.get(source.productId).push({
                kind: "transfer",
                label: "Transfer " + shipment.shipmentId + " in transit",
                shipmentId: shipment.shipmentId,
                date: shipment.estimatedArrivalDate || null,
                quantity: inTransit,
                supply: true
            })
        }
    }
    return byProduct
}
// The stock and open supply of a product at a node: available stock, held stock with its inspection's due date (pending
// release), transfers in transit to it, and open purchase order lines less what they received.
function stockLines(ctx, node, productId) {
    const lines = (node.transfers?.get(productId) || []).map(line => Object.assign({}, line))
    const assets = Array.from(
        find(ASSET, {productId, ownerPartyId: ctx.organizationPartyId, assetTypeEnumId: "AstTpInventory"})
            .condition("facilityId", "in", node.facilityIds)
            .condition("statusId", "in", ["AstAvailable", "AstQuarantine"])
            .list()
    )
    const available = assets
        .filter(asset => asset.statusId === "AstAvailable")
        .reduce((total, asset) => total.add(dec(asset.availableToPromiseTotal)), zero())
    if (available.compare(0) !== 0)
        lines.push({kind: "stock", label: "Available at " + node.facilityName, date: null, quantity: available, supply: true})
    for (const asset of assets.filter(row => row.statusId === "AstQuarantine")) {
        const quantity = dec(asset.quantityOnHandTotal)
        if (quantity.compare(0) <= 0) continue
        const inspections = rows("mantle.product.quality.QualityInspection", {assetId: asset.assetId}).filter(
            row => !["QiDisposed", "QiCancelled"].includes(row.statusId) && dec(row.heldQuantity ?? row.quantity).compare(0) > 0
        )
        const due = inspections
            .map(row => row.dueDate)
            .filter(Boolean)
            .sort((a, b) => ms(a) - ms(b))[0]
        lines.push({
            kind: "held",
            label: "Held for inspection" + (inspections.length ? " " + inspections[0].qualityInspectionId : ""),
            assetId: asset.assetId,
            qualityInspectionId: inspections[0]?.qualityInspectionId || null,
            date: due || null,
            quantity,
            supply: true,
            netted: false
        })
    }
    // open purchase lines, and the lines of a draft order a conversion made (a RequirementSupply of the line), so a converted
    // buy suggestion is supply to the next run (impl-purchasing P14a)
    const parts = Array.from(
        find("mantle.order.OrderPart", {customerPartyId: ctx.organizationPartyId})
            .condition("facilityId", "in", node.facilityIds)
            .condition("statusId", "in", firmOrderStatuses.concat(["OrderOpen"]))
            .list()
    ).filter(part => part.vendorPartyId !== ctx.organizationPartyId)
    for (const part of parts)
        for (const item of rows("mantle.order.OrderItem", {
            orderId: part.orderId,
            orderPartSeqId: part.orderPartSeqId,
            productId
        })) {
            if (
                part.statusId === "OrderOpen" &&
                !rows(SUPPLY, {orderId: item.orderId, orderItemSeqId: item.orderItemSeqId}).some(row => !row.thruDate)
            )
                continue
            const received = rows("mantle.product.receipt.AssetReceipt", {
                orderId: item.orderId,
                orderItemSeqId: item.orderItemSeqId
            }).reduce((total, row) => total.add(dec(row.quantityAccepted)), zero())
            const open = dec(item.quantity).subtract(received)
            if (open.compare(0) > 0)
                lines.push({
                    kind: "purchase",
                    label:
                        (part.statusId === "OrderOpen" ? "Draft purchase order " : "Purchase order ") +
                        item.orderId +
                        " line " +
                        item.orderItemSeqId,
                    orderId: item.orderId,
                    orderItemSeqId: item.orderItemSeqId,
                    date: item.requiredByDate || part.estimatedDeliveryDate || null,
                    quantity: open,
                    supply: true
                })
        }
    // the lines of the organization's purchase requests still to order (impl-purchasing P14b)
    lines.push(...routes().requestSupply(ctx.organizationPartyId, node.facilityIds, productId))
    return lines
}

// ===== methods =====
// The product's released BOM of the organization at the date: its MAIN method, else its only one (as Production.js chooses
// for create#ProductionOrder); null with none; several is an exception.
function bomOf(productId, organizationPartyId, date) {
    const released = rows(BOM, {productId, organizationPartyId}).filter(bom =>
        rows(DECISION, {methodEntityName: BOM, methodId: bom.productBomId}).some(row => ms(row.fromDate) <= ms(date))
    )
    const main = released.filter(bom => bom.methodCode === "MAIN")
    if (main.length === 1) return main[0]
    if (released.length === 1) return released[0]
    if (released.length) return {ambiguous: true}
    return null
}
// A product's structure at the plan date, once per run: its released BOM, the lead and preparation days, its routing and the
// requirements of one stock unit (stopping at non-phantom sub-assemblies, phantoms blown through), or the error that
// stops its explosion.
function structureOf(ctx, productId) {
    if (ctx.structures.has(productId)) return ctx.structures.get(productId)
    const product = one(PRODUCT, {productId})
    const structure = {product, stockUomId: product?.amountUomId || null, bom: null, requirements: [], error: null}
    ctx.structures.set(productId, structure)
    if (!product || product.productTypeEnumId === "PtPickAssembly") return structure
    const bom = bomOf(productId, ctx.organizationPartyId, ctx.planDate)
    if (bom?.ambiguous) {
        structure.error = {code: "METHOD_AMBIGUOUS", message: "Several released BOMs make " + productId + "; one must be MAIN"}
        return structure
    }
    if (!bom) return structure
    structure.bom = bom
    // the plan reads the released methods it nets as its own (Boms.js planningExplosion), whatever the runner's method
    // permissions: a run by a user without METHOD_VIEW plans what is made, its own plan's and those it nets again, as any run
    // does (it named each made product an exception before, impl-purchasing F-P14a-2, which turned another plan's make
    // suggestions into exceptions until that plan ran)
    try {
        const exploded = boms().planningExplosion(
            {
                productBomId: bom.productBomId,
                asOfDate: ctx.planDate,
                quantity: 1,
                quantityUomId: structure.stockUomId || null
            },
            ctx.organizationPartyId
        )
        const findings = Array.from(exploded.findings || [])
        if (findings.length) {
            const cycle = findings.some(row => String(row.message).includes("cycle"))
            structure.error = {
                code: cycle ? "BOM_CYCLE" : "METHOD_INVALID",
                message: findings.map(row => (row.recordId ? row.recordId + ": " : "") + row.message).join("; ")
            }
            return structure
        }
        const header = exploded.productBom || {}
        structure.header = header
        structure.routingWorkEffortId = header.routingWorkEffortId || null
        structure.leadTimeDays = header.leadTimeDays == null ? null : dec(header.leadTimeDays)
        structure.prepareDays = header.prepareDays == null ? null : dec(header.prepareDays)
        structure.requirements = Array.from(exploded.requirements || []).map(row => ({
            productId: row.productId,
            perUnit: dec(row.quantity),
            quantityUomId: row.quantityUomId || null
        }))
    } catch (error) {
        const message = String(error.message || error).replace(/^(Error: )+/, "")
        structure.error = {code: /cycle/i.test(message) ? "BOM_CYCLE" : "METHOD_INVALID", message}
    }
    return structure
}
// The lead days of a make suggestion: the BOM's lead and preparation days, or with the routing basis (PltRouting) its
// routing's standard hours for the quantity, each operation's in work days of its work center (the center's average work
// hours a day over the week from the plan date, by its calendar less holidays; days of 24 hours for a center without a
// calendar, impl-manufacturing P12 and F82), rounded up, and the BOM's preparation days.
function leadDaysOf(ctx, structure, quantity) {
    const prepare = structure.prepareDays || zero()
    if (ctx.policy.leadTimeBasisEnumId === "PltRouting" && structure.routingWorkEffortId) {
        try {
            const released = routings().plannedRouting(structure.routingWorkEffortId, ctx.planDate, ctx.organizationPartyId)
            if (!ctx.calendar) ctx.calendar = {time: workCalendar(), context: workCalendar().forCall(), dayHours: new Map()}
            const dayHoursOf = facilityId => {
                if (!facilityId) return 24
                if (!ctx.calendar.dayHours.has(facilityId)) {
                    const center = ctx.calendar.time.centerOf(ctx.calendar.context, facilityId, ctx.planDate)
                    const perDay = center ? ctx.calendar.time.workHoursPerDay(ctx.calendar.context, center, ms(ctx.planDate)) : 24
                    ctx.calendar.dayHours.set(facilityId, perDay > 0 ? perDay : 24)
                }
                return ctx.calendar.dayHours.get(facilityId)
            }
            let days = 0
            for (const op of Array.from(released.operations || [])) {
                const batch = dec(op.batchQuantity).compare(0) > 0 ? quantity.divide(dec(op.batchQuantity)) : quantity
                const machine = dec(op.machineSetupTime).add(dec(op.machineRunTime).multiply(batch))
                const labor = dec(op.setupTime).add(dec(op.runTime).multiply(batch))
                const time = machine.compare(0) > 0 ? machine : labor
                const hours = methodPolicy()
                    .convert(time, op.timeUomId || "TF_min", "TF_hr", ctx.planDate)
                    .quantity.toNumber()
                days += hours / dayHoursOf(op.workCenterFacilityId)
            }
            return {lead: toDecimal(Math.max(0, Math.ceil(days - 1e-9))), prepare, basis: "routing"}
        } catch (error) {
            ec.logger.warn("Supply plan: routing lead time of " + structure.routingWorkEffortId + ": " + error.message)
        }
    }
    return {lead: structure.leadTimeDays || zero(), prepare, basis: "entered"}
}
// The organization's current purchase price of a product from another party: the supplier of a buy suggestion.
function supplierOf(ctx, productId) {
    const prices = rows("mantle.product.ProductPrice", {
        productId,
        pricePurposeEnumId: "PppPurchase",
        priceTypeEnumId: "PptCurrent"
    })
        .filter(row => row.vendorPartyId && row.vendorPartyId !== ctx.organizationPartyId && lib.active(row, ctx.planDate))
        .sort((a, b) => dec(a.minQuantity).compare(dec(b.minQuantity)))
    return prices[0]?.vendorPartyId || null
}
// A bought product's lead time: the standard lead time of the supplier price supplierOf chooses, else null.
function supplierLeadOf(ctx, productId) {
    const supplierPartyId = supplierOf(ctx, productId)
    if (!supplierPartyId) return null
    const price = rows("mantle.product.ProductPrice", {
        productId,
        vendorPartyId: supplierPartyId,
        pricePurposeEnumId: "PppPurchase",
        priceTypeEnumId: "PptCurrent"
    }).find(row => row.standardLeadTimeDays != null && lib.active(row, ctx.planDate))
    return price ? {lead: dec(price.standardLeadTimeDays), prepare: zero(), basis: "supplier"} : null
}
function usable(productId, usage, quantity, facilityId) {
    try {
        const check = call("mantle.product.ProductServices.check#ProductUsable", {productId, usage, quantity, facilityId})
        return check.usable ? null : check.reason || check.statusId || "not usable"
    } catch (error) {
        return String(error.message || error)
    }
}

// ===== levels =====
// Each product's level: 0 with no parent, else one more than its deepest parent's, through the products' structures. A
// product met again on its own path is a cycle (an exception of that product; its components are not walked again).
function assignLevels(ctx, productIds) {
    const visit = (productId, level, path) => {
        if (path.includes(productId)) {
            ctx.cycles.add(productId)
            return
        }
        if ((ctx.levels.get(productId) ?? -1) >= level && path.length) return
        ctx.levels.set(productId, Math.max(ctx.levels.get(productId) ?? 0, level))
        if (ctx.levels.size > productLimit) throw new Error("PRODUCT_LIMIT")
        const structure = structureOf(ctx, productId)
        if (structure.error) return
        for (const requirement of structure.requirements)
            visit(requirement.productId, ctx.levels.get(productId) + 1, path.concat(productId))
    }
    for (const productId of productIds) if (!ctx.levels.has(productId)) visit(productId, 0, [])
}

// ===== run#SupplyPlan =====
// A run plans the facilities of its schedule, or those given, each with what is under it that is the same schedule's. A
// facility is in one current plan at a time: the run takes those it plans over from the plans they were in, whoever made them.
function runPlan(p) {
    requireAny(["SUPPLY_PLAN_RUN"])
    const scope = scopeOf(p, true)
    const organizationPartyId = scope.organizationPartyId
    // one run at a time per organization (which plan a facility is in is decided under it)
    find("mantle.party.Party", {partyId: organizationPartyId}).forNoKeyUpdate(true).one()
    const now = ec.user.nowTimestamp
    const planDate = p.planDate || now
    // the schedule given, else the one the facilities are of; a run is a schedule's own when it plans its whole set
    const schedules = schedulesOf(organizationPartyId)
    const facilityIds = scope.facilities.map(row => row.facilityId)
    const schedule = str(p.planScheduleId)
        ? schedules.find(each => each.row.planScheduleId === str(p.planScheduleId))
        : scheduleFor(schedules, facilityIds)
    const productScope = listOf(p.productIds).concat(listOf(p.productId))
    // the schedule of the rest when there is none
    if (!facilityIds.length) return {planningRunId: null, suggestionCount: 0, exceptionCount: 0, findings: []}
    const ownRun = !!schedule && schedule.facilityIds.join(",") === scope.setKey
    const all = ownRun
        ? schedule.nodes
        : nodesOf(facilityIds, (id, nodeId) => namesOf(schedules, id, scheduleFor(schedules, [nodeId])))
    if (p.horizonDays != null) checkHorizon(Number(p.horizonDays))
    // some products only: netted again in the plans their facilities are in, so the other products keep their proposals
    const options = {
        horizonDays: p.horizonDays ?? schedule?.row.horizonDays,
        netHeldQuantity: schedule ? schedule.row.netHeldQuantity || "N" : null
    }
    const done = productScope.length ? recalculate(organizationPartyId, all, productScope, planDate, options) : null
    const nodes = done ? done.unplanned : all
    // nothing open to plan (every facility closed) answers no run
    if (!nodes.length) return done?.result || {planningRunId: null, suggestionCount: 0, exceptionCount: 0, findings: []}
    const setKey = nodes.length === all.length ? scope.setKey : nodes.map(node => node.facilityId).join(",")
    const policy = policyFor(organizationPartyId, facilityIds, planDate)
    const horizonDays = Number(p.horizonDays ?? schedule?.row.horizonDays ?? policy.planningHorizonDays ?? 90)
    checkHorizon(horizonDays)
    const ctx = contextOf({
        organizationPartyId,
        planDate,
        horizonMs: daysFrom(ms(planDate), horizonDays, zones.organizationZone(organizationPartyId)),
        timeFenceDays: Number(policy.timeFenceDays || 0),
        policy,
        netHeld: schedule?.row.netHeldQuantity === "Y"
    })
    const revision = find(RUN, {organizationPartyId, facilitySetHash: setHash(setKey)}).count() + 1
    const planningRunId = call("create#" + RUN, {
        organizationPartyId,
        facilitySetHash: setHash(setKey),
        productScope: productScope.length ? productScope.join(",") : null,
        planDate,
        horizonDate: new Date(ctx.horizonMs),
        horizonDays,
        timeFenceDays: ctx.timeFenceDays,
        freshnessLimitHours: Number(policy.freshnessLimitHours ?? 24),
        netHeldQuantity: ctx.netHeld ? "Y" : "N",
        isCurrent: "Y",
        revision,
        scheduled: p.scheduled ? "Y" : "N",
        startedByUserId: ec.user.userId,
        startedDate: now
    }).planningRunId
    // the requirements of the suggestions ended, for the new ones of the same facility and product
    const reusable = new Map()
    const left = takeOver(organizationPartyId, planningRunId, nodes, now, reusable)
    for (const node of nodes)
        for (const facilityId of node.facilityIds)
            call("create#" + RUN_FACILITY, {planningRunId, facilityId, nodeFacilityId: node.facilityId})
    const {suggestionCount, exceptionCount} = netNodes(ctx, planningRunId, nodes, productScope, reusable)
    for (const {run, nodes: rest} of left) netAgain(run, rest, planDate, schedules, reusable)
    rejectLeft(reusable, planningRunId)
    call("update#" + RUN, {
        planningRunId,
        completedDate: ec.user.nowTimestamp,
        suggestionCount,
        exceptionCount,
        findingsJson: ctx.findings.length ? JSON.stringify(ctx.findings) : null
    })
    // the last run of a schedule is one of its own facility set
    if (ownRun)
        call("store#" + SCHEDULE_STATE, {
            planScheduleId: schedule.row.planScheduleId,
            lastRunDate: now,
            lastPlanningRunId: planningRunId,
            lastRunMessage: null
        })
    return {planningRunId, suggestionCount, exceptionCount, findings: ctx.findings}
}
function checkHorizon(days) {
    if (!Number.isFinite(days) || days < 1 || days > 730) denied("PLAN_INVALID", "The horizon is from 1 to 730 days")
}
// The requirements of ended suggestions that no new one took: no longer required.
function rejectLeft(reusable, planningRunId) {
    for (const requirement of reusable.values())
        call("update#" + REQUIREMENT, {
            requirementId: requirement.requirementId,
            statusId: "RqmtStRejected",
            reason: "No longer required by supply plan " + planningRunId
        })
}
// Nets some products, with their components, again in the current plans of the nodes' facilities, each at the whole of the
// node it is netted at there; a facility no plan has yet joins the one its node is in. Answers the nodes that no plan has
// (unplanned) and the result of the first plan: what was netted, not the plan's other suggestions.
function recalculate(organizationPartyId, nodes, productScope, planDate, options) {
    const plans = new Map()
    const unplanned = []
    for (const node of nodes) {
        const found = node.facilityIds.map(facilityId => ({facilityId, at: runPlanning(organizationPartyId, facilityId)}))
        const first = found.find(each => each.at)?.at
        if (!first) {
            unplanned.push(node)
            continue
        }
        for (const {facilityId, at} of found) {
            const {run, nodeFacilityId} = at || first
            if (!at)
                call((one(RUN_FACILITY, {planningRunId: run.planningRunId, facilityId}) ? "update#" : "create#") + RUN_FACILITY, {
                    planningRunId: run.planningRunId,
                    facilityId,
                    nodeFacilityId,
                    supersededByRunId: null
                })
            if (!plans.has(run.planningRunId)) plans.set(run.planningRunId, {run, nodeIds: new Set()})
            plans.get(run.planningRunId).nodeIds.add(nodeFacilityId)
        }
    }
    let result = null
    for (const {run, nodeIds} of plans.values()) {
        const {planningRunId} = run
        const live = liveFacilities(planningRunId)
        const planNodes = Array.from(nodeIds).map(facilityId => ({
            facilityId,
            facilityName: facilityName(one(FACILITY, {facilityId})),
            facilityIds: live.filter(row => row.nodeFacilityId === facilityId).map(row => row.facilityId)
        }))
        const ctx = contextFor(run, planNodes, planDate, options)
        levelsOf(ctx, productScope)
        const nodeOf = new Map(live.map(row => [row.facilityId, row.nodeFacilityId]))
        const inNodes = row => nodeIds.has(nodeOf.get(row.facilityId))
        const reusable = new Map()
        endSuggestions(
            planningRunId,
            row => inNodes(row) && ctx.levels.has(row.productId) && row.methodEnumId !== "PsmOutside",
            reusable
        )
        // the components the plan's other makes still need
        for (const make of openSuggestions(planningRunId)) {
            if (!inNodes(make) || make.methodEnumId !== "PsmMake" || make.exceptionCode) continue
            const left = dec(make.quantity).subtract(coveredOf(make.requirementId))
            for (const requirement of structureOf(ctx, make.productId).requirements)
                if (ctx.levels.has(requirement.productId) && left.compare(0) > 0)
                    addTo(ctx.dependent, make.facilityId + "|" + requirement.productId, {
                        kind: "planned",
                        label: "Planned make of " + make.productId,
                        parent: make,
                        date: make.releaseDate,
                        quantity: requirement.perUnit.multiply(left),
                        netted: true
                    })
        }
        const counts = netNodes(ctx, planningRunId, planNodes, productScope, reusable)
        rejectLeft(reusable, planningRunId)
        const scoped = listOf(run.productScope)
        refreshRun(run, ctx, {
            productScope: scoped.length ? Array.from(new Set(scoped.concat(productScope))).join(",") : null
        })
        if (!result) result = {planningRunId, ...counts, findings: ctx.findings}
    }
    return {unplanned, result}
}
const addTo = (map, key, value) => map.set(key, (map.get(key) || []).concat(value))
// What an earlier plan's nodes are netted with again: the horizon, from now, and held stock option given, else its own.
function contextFor(run, nodes, planDate, {horizonDays, netHeldQuantity} = {}) {
    const {organizationPartyId} = run
    return contextOf({
        organizationPartyId,
        planDate,
        horizonMs: daysFrom(ms(planDate), Number(horizonDays ?? run.horizonDays), zones.organizationZone(organizationPartyId)),
        timeFenceDays: Number(run.timeFenceDays || 0),
        policy: policyFor(organizationPartyId, nodes.map(node => node.facilityId), planDate),
        netHeld: (netHeldQuantity ?? run.netHeldQuantity) === "Y"
    })
}
// A plan's counts and findings after a part of it was netted again.
function refreshRun({planningRunId, findingsJson}, ctx, fields = {}) {
    const suggestions = rows(SUGGESTION, {planningRunId}).filter(row => row.statusId !== "PssSuperseded")
    const findings = Array.from(new Set(lib.json(findingsJson, []).concat(ctx.findings).map(each => JSON.stringify(each))))
    call("update#" + RUN, {
        planningRunId,
        suggestionCount: suggestions.length,
        exceptionCount: suggestions.filter(row => row.exceptionCode).length,
        findingsJson: findings.length ? "[" + findings.join(",") + "]" : null,
        ...fields
    })
}
const policyFor = (organizationPartyId, facilityIds, planDate) =>
    productionPolicy().effective(organizationPartyId, facilityIds.length === 1 ? facilityIds[0] : null, planDate).policy
const contextOf = options =>
    Object.assign({structures: new Map(), levels: new Map(), cycles: new Set(), dependent: new Map(), findings: []}, options)
// Takes the facilities of a run's nodes over from the plans they were in. A node of an earlier plan that loses one has its
// open suggestions ended, as they were for all of it; what it keeps is answered ({run, nodes}) to be netted again in that
// plan, so no demand is left without its proposal. A plan that keeps no facility is superseded.
function takeOver(organizationPartyId, planningRunId, nodes, now, reusable) {
    const taken = new Map()
    for (const row of Array.from(
        find(RUN_FACILITY)
            .condition("facilityId", "in", nodes.flatMap(node => node.facilityIds))
            .condition("supersededByRunId", "is-null", null)
            .list()
    ))
        taken.set(row.planningRunId, (taken.get(row.planningRunId) || []).concat(row))
    const left = []
    for (const [oldRunId, rowsTaken] of Array.from(taken).sort((a, b) => inOrder(a[0], b[0]))) {
        const run = find(RUN, {planningRunId: oldRunId}).forUpdate(true).one()
        if (run?.organizationPartyId !== organizationPartyId || run.isCurrent !== "Y") continue
        const nodeOf = new Map(rows(RUN_FACILITY, {planningRunId: oldRunId}).map(row => [row.facilityId, row.nodeFacilityId]))
        const kept = new Set(liveFacilities(oldRunId).map(row => row.facilityId))
        for (const {facilityId} of rowsTaken) {
            kept.delete(facilityId)
            call("update#" + RUN_FACILITY, {planningRunId: oldRunId, facilityId, supersededByRunId: planningRunId})
        }
        const changed = new Set(rowsTaken.map(row => row.nodeFacilityId))
        endSuggestions(oldRunId, suggestion => changed.has(nodeOf.get(suggestion.facilityId)), reusable)
        if (!kept.size) {
            call("update#" + RUN, {
                planningRunId: oldRunId,
                isCurrent: "N",
                supersededByRunId: planningRunId,
                supersededDate: now
            })
            continue
        }
        left.push({run, nodes: regroup(Array.from(kept).filter(facilityId => changed.has(nodeOf.get(facilityId))))})
    }
    return left
}
// The facilities a plan is still the current one of.
const liveFacilities = planningRunId =>
    rows(RUN_FACILITY, {planningRunId}).filter(row => !row.supersededByRunId)
// Facilities as nodes: each under the highest of them it is below.
function regroup(facilityIds) {
    const nodes = new Map()
    for (const facilityId of facilityIds) {
        const above = ancestorsOf(facilityId).filter(row => facilityIds.includes(row.facilityId))
        const nodeId = above.length ? above[above.length - 1].facilityId : facilityId
        if (!nodes.has(nodeId))
            nodes.set(nodeId, {facilityId: nodeId, facilityName: facilityName(one(FACILITY, {facilityId: nodeId})), facilityIds: []})
        nodes.get(nodeId).facilityIds.push(facilityId)
    }
    return Array.from(nodes.values())
}
// The open suggestions of a plan's nodes ended; the requirements only they stand on are kept in reusable for the new ones.
const openSuggestions = planningRunId =>
    Array.from(find(SUGGESTION, {planningRunId}).condition("statusId", "in", openSuggestionStates).list())
function endSuggestions(planningRunId, matches, reusable) {
    for (const suggestion of openSuggestions(planningRunId).filter(matches)) {
        call("update#" + SUGGESTION, {planningSuggestionId: suggestion.planningSuggestionId, statusId: "PssSuperseded"})
        const requirement = suggestion.requirementId ? one(REQUIREMENT, {requirementId: suggestion.requirementId}) : null
        // an outside-processing requirement is the planner's request, not the plan's: planned again, never rejected
        if (suggestion.methodEnumId === "PsmOutside") continue
        if (requirement?.statusId !== "RqmtStProposed" || coveredOf(requirement.requirementId).compare(0) !== 0) continue
        // a second one of a facility and product has a key of its own, so it is rejected, not lost
        const key = suggestion.facilityId + "|" + suggestion.productId
        reusable.set(reusable.has(key) ? key + "|" + requirement.requirementId : key, requirement)
    }
}
// What an earlier plan keeps of a node that lost a facility, netted again in that plan with its own horizon and options.
function netAgain(run, nodes, planDate, schedules, reusable) {
    const {planningRunId} = run
    for (const node of nodes)
        for (const facilityId of node.facilityIds)
            call("update#" + RUN_FACILITY, {planningRunId, facilityId, nodeFacilityId: node.facilityId})
    const ctx = contextFor(run, nodes, planDate)
    netNodes(ctx, planningRunId, nodes, listOf(run.productScope), reusable)
    refreshRun(run, ctx)
}
// The levels of the products given and their components, as far as the limit.
function levelsOf(ctx, productIds) {
    try {
        assignLevels(ctx, productIds.filter(productId => !!one(PRODUCT, {productId})).sort())
    } catch (error) {
        if (String(error.message) !== "PRODUCT_LIMIT") throw error
        ctx.findings.push({code: "PRODUCT_LIMIT", message: "The plan reads at most " + productLimit + " products; narrow it"})
    }
}
// Nets the nodes of a plan and writes their suggestions, with the open outside-processing requests under them.
function netNodes(ctx, planningRunId, nodes, productScope, reusable) {
    for (const node of nodes) {
        node.sales = salesDemand(ctx, node)
        node.runs = runRows(ctx, node)
        node.minimum = minimumStock(ctx, node)
        node.transfers = transferRows(ctx, node)
    }
    // the products with demand (or the scope given), and every component below them
    const productIds = (
        productScope.length
            ? productScope
            : Array.from(
                  new Set(
                      nodes.flatMap(node => [
                          ...node.sales.keys(),
                          ...Array.from(node.runs.entries())
                              .filter(([, lines]) => lines.some(line => line.netted && !line.supply))
                              .map(([productId]) => productId),
                          ...node.minimum.keys()
                      ])
                  )
              )
    )
    if (!ctx.levels.size) levelsOf(ctx, productIds)
    // net each product once, after all its parents, at each facility of the set
    const suggestions = plan(ctx, nodes)
    let exceptionCount = 0
    for (const suggestion of suggestions) {
        try {
            writeSuggestion(ctx, planningRunId, suggestion, reusable)
            if (suggestion.exceptionCode) exceptionCount++
        } catch (error) {
            ec.logger.error("Supply plan " + planningRunId + ": suggestion for " + suggestion.productId + " failed: " + error)
            ctx.findings.push({
                code: "SUGGESTION_FAILED",
                productId: suggestion.productId,
                message: String(error.message || error)
            })
        }
    }
    // the open outside-processing requests under the set, each its own suggestion (P14)
    let outsideCount = 0
    for (const node of nodes)
        for (const requirement of outsideRequirements(ctx.organizationPartyId, node.facilityIds))
            try {
                if (writeOutsideSuggestion(planningRunId, requirement, node.facilityId)) outsideCount++
            } catch (error) {
                ec.logger.error(
                    "Supply plan " + planningRunId + ": outside processing " + requirement.requirementId + ": " + error
                )
                ctx.findings.push({
                    code: "SUGGESTION_FAILED",
                    productId: requirement.productId,
                    message: String(error.message || error)
                })
            }
    return {suggestionCount: suggestions.length + outsideCount, exceptionCount}
}
// The netting, level by level: for each product and facility its demand over the horizon (sales, a run's material, the
// minimum stock, and the planned makes of its parents) less its stock and open supply; a shortage is first met by a
// transfer from another facility of the set with a surplus, then made or bought.
function plan(ctx, nodes) {
    const out = []
    const {dependent} = ctx
    const maxLevel = Math.max(-1, ...ctx.levels.values())
    for (let level = 0; level <= maxLevel; level++) {
        const products = Array.from(ctx.levels.entries())
            .filter(([, productLevel]) => productLevel === level)
            .map(([productId]) => productId)
            .sort()
        for (const productId of products) {
            const structure = structureOf(ctx, productId)
            // a made product's lead time, else a bought one's: its supplier price's standard lead time (P14b), so held
            // quantity due within it is netted where the schedule says so
            const lead =
                structure.bom && !structure.error ? leadDaysOf(ctx, structure, toDecimal(1)) : supplierLeadOf(ctx, productId)
            const nets = nodes.map(node => {
                const lines = []
                for (const line of node.sales.get(productId) || []) lines.push(Object.assign({netted: true}, line))
                for (const line of node.runs.get(productId) || []) lines.push(line)
                for (const line of node.minimum.get(productId) || []) lines.push(Object.assign({netted: true}, line))
                for (const line of dependent.get(node.facilityId + "|" + productId) || []) lines.push(line)
                const heldWithin =
                    ctx.planDate && lead
                        ? daysFrom(ms(ctx.planDate), dec(lead.lead).toNumber(), zones.facilityZone(node.facilityId))
                        : ms(ctx.planDate)
                for (const line of stockLines(ctx, node, productId)) {
                    if (line.kind === "held") line.netted = ctx.netHeld && line.date != null && ms(line.date) <= heldWithin
                    else line.netted = !line.notNetted
                    lines.push(line)
                }
                // demand beyond the horizon waits for a later run
                for (const line of lines)
                    if (!line.supply && line.date != null && ms(line.date) > ctx.horizonMs) {
                        line.netted = false
                        line.beyondHorizon = true
                    }
                const gross = lines
                    .filter(line => line.netted && !line.supply)
                    .reduce((total, line) => total.add(line.quantity), zero())
                const available = lines
                    .filter(line => line.netted && line.supply)
                    .reduce((total, line) => total.add(line.quantity), zero())
                const held = lines.filter(line => line.kind === "held" && !line.netted)
                const dates = lines
                    .filter(line => line.netted && !line.supply && line.date != null)
                    .map(line => ms(line.date))
                    .sort((a, b) => a - b)
                return {
                    node,
                    lines,
                    gross,
                    available,
                    net: gross.subtract(available),
                    requiredMs: dates.length ? dates[0] : ms(ctx.planDate),
                    pending: held.reduce((total, line) => total.add(line.quantity), zero()),
                    pendingDate:
                        held
                            .map(line => line.date)
                            .filter(Boolean)
                            .sort((a, b) => ms(a) - ms(b))[0] || null
                }
            })
            // transfers: a shortage met from the surplus of another facility of the set
            const surplus = nets.filter(row => row.net.compare(0) < 0).map(row => ({row, left: row.net.negate()}))
            for (const row of nets.filter(each => each.net.compare(0) > 0)) {
                for (const source of surplus) {
                    if (row.net.compare(0) <= 0) break
                    if (source.left.compare(0) <= 0) continue
                    const moved = row.net.compare(source.left) < 0 ? row.net : source.left
                    source.left = source.left.subtract(moved)
                    row.net = row.net.subtract(moved)
                    out.push(
                        suggestionOf(ctx, row, productId, level, structure, {
                            methodEnumId: "PsmTransfer",
                            quantity: moved,
                            sourceFacilityId: source.row.node.facilityId
                        })
                    )
                }
            }
            for (const row of nets.filter(each => each.net.compare(0) > 0)) {
                const reorder = reorderOf(row)
                if (reorder.line) row.lines.push(reorder.line)
                const suggestion = suggestionOf(ctx, row, productId, level, structure, {quantity: row.net.add(reorder.extra)})
                // a snoozed rule still shows its shortage; an automatic conversion leaves it (convertOne)
                if (snoozedAt(reorder.rule, ctx.planDate) && !suggestion.exceptionCode) suggestion.warnings.push("SNOOZED")
                out.push(suggestion)
                // a make suggestion's components are demand of their level, due at its release
                if (suggestion.methodEnumId === "PsmMake" && !suggestion.exceptionCode)
                    for (const requirement of structure.requirements) {
                        const key = row.node.facilityId + "|" + requirement.productId
                        if (!dependent.has(key)) dependent.set(key, [])
                        dependent.get(key).push({
                            kind: "planned",
                            label: "Planned make of " + productId,
                            parent: suggestion,
                            date: suggestion.releaseMs,
                            quantity: requirement.perUnit.multiply(suggestion.quantity),
                            netted: true
                        })
                    }
            }
        }
    }
    return out
}
// A suggestion of a product at a facility: a transfer as given; otherwise make with a released BOM, else buy from a
// supplier with a purchase price, else no source; each checked usable, with its dates and warnings.
function suggestionOf(ctx, row, productId, level, structure, given) {
    const quantity = given.quantity
    const requiredMs = row.requiredMs
    const suggestion = {
        productId,
        facilityId: row.node.facilityId,
        planningLevel: level,
        quantity,
        quantityUomId: structure.stockUomId,
        grossQuantity: row.gross,
        availableQuantity: row.available,
        pendingReleaseQuantity: row.pending,
        pendingReleaseDate: row.pendingDate,
        requiredMs,
        releaseMs: requiredMs,
        lines: row.lines,
        warnings: [],
        parent: row.lines.find(line => line.parent)?.parent || null
    }
    const exception = (code, message) => Object.assign(suggestion, {exceptionCode: code, exceptionMessage: message})
    if (given.methodEnumId === "PsmTransfer") {
        Object.assign(suggestion, {methodEnumId: "PsmTransfer", sourceFacilityId: given.sourceFacilityId})
        const reason = usable(productId, "Replenish", quantity, row.node.facilityId)
        if (reason) exception("PRODUCT_NOT_USABLE", productId + ": " + reason)
        return suggestion
    }
    if (ctx.cycles.has(productId)) {
        suggestion.methodEnumId = structure.bom ? "PsmMake" : null
        return exception("BOM_CYCLE", "The methods of " + productId + " lead back to it")
    }
    if (structure.error) {
        suggestion.methodEnumId = "PsmMake"
        return exception(structure.error.code, structure.error.message)
    }
    if (structure.bom) {
        const lead = leadDaysOf(ctx, structure, quantity)
        const releaseMs = daysFrom(requiredMs, -lead.lead.add(lead.prepare).toNumber(), zones.facilityZone(row.node.facilityId))
        Object.assign(suggestion, {
            methodEnumId: "PsmMake",
            productBomId: structure.bom.productBomId,
            routingWorkEffortId: structure.routingWorkEffortId,
            leadTimeDays: lead.lead,
            prepareDays: lead.prepare,
            releaseMs
        })
        const reason = usable(productId, "Produce", quantity, row.node.facilityId)
        if (reason) return exception("PRODUCT_NOT_USABLE", productId + " cannot be produced: " + reason)
    } else {
        const supplierPartyId = supplierOf(ctx, productId)
        if (!supplierPartyId) {
            suggestion.methodEnumId = null
            return exception("NO_SOURCE", productId + " has no released BOM and no supplier price")
        }
        Object.assign(suggestion, {methodEnumId: "PsmBuy", supplierPartyId})
        const reason = usable(productId, "Purchase", quantity, row.node.facilityId)
        if (reason) return exception("PRODUCT_NOT_USABLE", productId + " cannot be bought: " + reason)
    }
    const releaseMs = suggestion.releaseMs
    if (releaseMs < ms(ctx.planDate)) suggestion.warnings.push("LATE_RELEASE")
    else if (releaseMs < daysFrom(ms(ctx.planDate), ctx.timeFenceDays, zones.facilityZone(row.node.facilityId)))
        suggestion.warnings.push("INSIDE_TIME_FENCE")
    return suggestion
}
// The suggestion's records: its requirement (the last run's for the same facility and product when it is still only
// proposed, else a new one of the organization in the stock unit, with the sales order lines it covers), and the
// suggestion with its provenance.
function writeSuggestion(ctx, planningRunId, suggestion, reusable) {
    const key = suggestion.facilityId + "|" + suggestion.productId
    const fields = {
        requirementTypeEnumId: "RqTpInventory",
        facilityId: suggestion.facilityId,
        productId: suggestion.productId,
        quantity: suggestion.quantity,
        quantityUomId: suggestion.quantityUomId,
        requiredByDate: new Date(suggestion.requiredMs),
        requirementStartDate: new Date(suggestion.releaseMs),
        description:
            enumText(suggestion.methodEnumId || "PsmMake") + " " + text(suggestion.quantity) + " of " + suggestion.productId
    }
    let requirementId
    const kept = suggestion.methodEnumId !== "PsmTransfer" ? reusable.get(key) : null
    if (kept) {
        reusable.delete(key)
        requirementId = kept.requirementId
        call("update#" + REQUIREMENT, Object.assign({requirementId}, fields))
    } else {
        requirementId = call("create#" + REQUIREMENT, {
            organizationPartyId: ctx.organizationPartyId, statusId: "RqmtStProposed", ...fields
        }).requirementId
    }
    for (const line of suggestion.lines.filter(each => (each.netted || each.pegged) && each.orderId && !each.supply))
        if (
            !one("mantle.request.requirement.RequirementOrderItem", {
                requirementId,
                orderId: line.orderId,
                orderItemSeqId: line.orderItemSeqId
            })
        )
            call("create#mantle.request.requirement.RequirementOrderItem", {
                requirementId,
                orderId: line.orderId,
                orderItemSeqId: line.orderItemSeqId,
                quantity: line.quantity
            })
    const provenance = suggestion.lines.map(line => ({
        kind: line.kind,
        label: line.label,
        supply: !!line.supply,
        netted: !!line.netted,
        beyondHorizon: !!line.beyondHorizon,
        date: line.date == null ? null : ms(line.date),
        quantity: text(line.quantity),
        orderId: line.orderId || null,
        orderItemSeqId: line.orderItemSeqId || null,
        workEffortId: line.workEffortId || null,
        assetId: line.assetId || null,
        qualityInspectionId: line.qualityInspectionId || null,
        parentProductId: line.parent?.productId || null
    }))
    suggestion.planningSuggestionId = call("create#" + SUGGESTION, {
        planningRunId,
        requirementId,
        productId: suggestion.productId,
        facilityId: suggestion.facilityId,
        methodEnumId: suggestion.methodEnumId || null,
        statusId: suggestion.exceptionCode ? "PssException" : "PssProposed",
        quantity: suggestion.quantity,
        quantityUomId: suggestion.quantityUomId,
        grossQuantity: suggestion.grossQuantity,
        availableQuantity: suggestion.availableQuantity,
        pendingReleaseQuantity: suggestion.pendingReleaseQuantity,
        pendingReleaseDate: suggestion.pendingReleaseDate,
        requiredByDate: new Date(suggestion.requiredMs),
        releaseDate: new Date(suggestion.releaseMs),
        leadTimeDays: suggestion.leadTimeDays ?? null,
        prepareDays: suggestion.prepareDays ?? null,
        planningLevel: suggestion.planningLevel,
        parentSuggestionId: suggestion.parent?.planningSuggestionId || null,
        productBomId: suggestion.productBomId || null,
        routingWorkEffortId: suggestion.routingWorkEffortId || null,
        supplierPartyId: suggestion.supplierPartyId || null,
        sourceFacilityId: suggestion.sourceFacilityId || null,
        exceptionCode: suggestion.exceptionCode || null,
        exceptionMessage: suggestion.exceptionMessage || null,
        warningCodes: suggestion.warnings.length ? suggestion.warnings.join(",") : null,
        calculatedDate: ec.user.nowTimestamp,
        provenanceJson: JSON.stringify(provenance)
    }).planningSuggestionId
    suggestion.requirementId = requirementId
}

// ===== reads =====
// The quantity of a requirement its active supply links cover.
function coveredOf(requirementId) {
    return rows(SUPPLY, {requirementId})
        .filter(row => row.supplyTypeEnumId !== demandSupplyType)
        .filter(row => !row.thruDate || ms(row.thruDate) > ms(ec.user.nowTimestamp))
        .reduce((total, row) => total.add(dec(row.quantity)), zero())
}
// Whether a run, or a suggestion of it given, is stale: superseded, or calculated longer ago than the freshness limit.
function staleOf(run, suggestion = null) {
    if (run.isCurrent !== "Y") return {stale: true, reason: "A later plan replaced this one"}
    const limit = Number(run.freshnessLimitHours ?? 24)
    const calculated = Math.max(ms(run.completedDate || run.startedDate), ms(suggestion?.calculatedDate) ?? 0)
    if (ms(ec.user.nowTimestamp) - calculated > limit * 3600000)
        return {stale: true, reason: "The plan is older than " + limit + (limit === 1 ? " hour" : " hours")}
    return {stale: false, reason: null}
}
function ageText(run) {
    const minutes = Math.max(0, Math.round((ms(ec.user.nowTimestamp) - ms(run.completedDate || run.startedDate)) / 60000))
    if (minutes < 60) return minutes + (minutes === 1 ? " minute" : " minutes") + " ago"
    const hours = Math.round(minutes / 60)
    if (hours < 48) return hours + (hours === 1 ? " hour" : " hours") + " ago"
    return Math.round(hours / 24) + " days ago"
}
const kindLabels = {
    stock: "On hand",
    held: "Held for inspection",
    purchase: "Purchase order",
    sales: "Sales order",
    salesWaiting: "Sales order waiting for stock",
    kitSales: "Kit on sales order",
    runMaterial: "Work order material",
    runOutput: "Work order output",
    kitMaterial: "Kit assembly material",
    kitOutput: "Kit assembly output",
    transfer: "Transfer in transit",
    minimum: "Minimum stock",
    planned: "Planned make",
    operation: "Outside operation",
    reorder: "Reorder rule",
    request: "Purchase request",
    requestNotNetted: "Purchase request, not netted"
}
const warningLabels = {
    LATE_RELEASE: "Release date has passed",
    INSIDE_TIME_FENCE: "Inside the time fence",
    SNOOZED: "Reorder rule snoozed"
}
// The snooze of a product's reorder rule at a facility now, as a suggestion shows it: until when and why, else null.
function snoozeOf(productId, facilityId) {
    const policy = one("mantle.facility.ProductFacility", {productId, facilityId})
    if (!snoozedAt(policy)) return null
    return {thruText: dateText(policy.snoozeThruDate), reason: policy.snoozeReason || ""}
}
// A suggestion for a screen: names, texts, its covered quantity and links, and whether the user may convert it now.
function suggestionRow(row, run, stale, names, converts) {
    const covered = row.requirementId ? coveredOf(row.requirementId) : zero()
    const remaining = dec(row.quantity).subtract(covered)
    const product = names.product(row.productId)
    const links = row.requirementId ? rows(SUPPLY, {requirementId: row.requirementId}) : []
    const demand = links.find(supply => supply.supplyTypeEnumId === demandSupplyType) || null
    const supplies = row.requirementId
        ? links
              .filter(supply => supply.supplyTypeEnumId !== demandSupplyType)
              .map(supply => ({
                  requirementSupplyId: supply.requirementSupplyId,
                  supplyTypeText: enumText(supply.supplyTypeEnumId),
                  workEffortId: supply.workEffortId || null,
                  orderId: supply.orderId || null,
                  orderItemSeqId: supply.orderItemSeqId || null,
                  requestId: supply.requestId || null,
                  requestItemSeqId: supply.requestItemSeqId || null,
                  quantity: text(supply.quantity),
                  ended: !!supply.thruDate
              }))
        : []
    const warnings = listOf(row.warningCodes)
    const snooze = warnings.includes("SNOOZED") ? snoozeOf(row.productId, row.facilityId) : null
    return {
        planningSuggestionId: row.planningSuggestionId,
        planningRunId: row.planningRunId,
        requirementId: row.requirementId,
        productId: row.productId,
        pseudoId: product?.pseudoId || row.productId,
        productName: product?.productName || row.productId,
        facilityId: row.facilityId,
        facilityName: names.facility(row.facilityId),
        methodEnumId: row.methodEnumId || null,
        methodText: row.methodEnumId ? enumText(row.methodEnumId) : "No source",
        statusId: row.statusId,
        stateText: statusText(row.statusId),
        quantity: text(row.quantity),
        quantityUomId: row.quantityUomId || null,
        uomText: row.quantityUomId ? one("moqui.basic.Uom", {uomId: row.quantityUomId})?.abbreviation || row.quantityUomId : "",
        coveredQuantity: text(covered),
        remainingQuantity: text(remaining.compare(0) > 0 ? remaining : zero()),
        grossQuantity: text(row.grossQuantity),
        availableQuantity: text(row.availableQuantity),
        pendingReleaseQuantity: dec(row.pendingReleaseQuantity).compare(0) > 0 ? text(row.pendingReleaseQuantity) : null,
        pendingReleaseDateText: dateText(row.pendingReleaseDate),
        requiredByDate: row.requiredByDate,
        requiredByText: dateText(row.requiredByDate),
        releaseDate: row.releaseDate,
        releaseText: dateText(row.releaseDate),
        leadTimeDays: text(row.leadTimeDays),
        prepareDays: text(row.prepareDays),
        planningLevel: row.planningLevel,
        productBomId: row.productBomId || null,
        supplierPartyId: row.supplierPartyId || null,
        supplierName: row.supplierPartyId ? names.party(row.supplierPartyId) : null,
        sourceFacilityId: row.sourceFacilityId || null,
        sourceFacilityName: row.sourceFacilityId ? names.facility(row.sourceFacilityId) : null,
        operationWorkEffortId: demand?.workEffortId || null,
        sourceText: row.supplierPartyId
            ? names.party(row.supplierPartyId)
            : row.sourceFacilityId
              ? "From " + names.facility(row.sourceFacilityId)
              : row.productBomId
                ? "BOM " + row.productBomId
                : "",
        exceptionCode: row.exceptionCode || null,
        exceptionMessage: row.exceptionMessage || null,
        warningText: warnings
            .filter(code => code !== "SNOOZED" || snooze)
            .map(code =>
                code === "SNOOZED"
                    ? "Reorder rule snoozed until " + snooze.thruText + (snooze.reason ? ": " + snooze.reason : "")
                    : warningLabels[code] || code
            )
            .join(", "),
        snoozed: !!snooze,
        // customer-order demand (a sales line in its requirement), which a buyer may send by the drop-ship route (P14b)
        customerDemand:
            row.methodEnumId === "PsmBuy" && !!row.requirementId && routes().customerLines(row.requirementId).length > 0,
        stateColor: row.exceptionCode
            ? "negative"
            : row.statusId === "PssConverted"
              ? "positive"
              : row.statusId === "PssSuperseded"
                ? "grey"
                : warnings.length
                  ? "warning"
                  : "primary",
        supplies,
        canConvert:
            !stale &&
            !!converts[row.methodEnumId] &&
            !row.exceptionCode &&
            row.statusId !== "PssSuperseded" &&
            remaining.compare(0) > 0
    }
}
// Display names read once per call.
function nameCache() {
    const products = new Map(),
        facilities = new Map(),
        parties = new Map()
    return {
        product: productId => {
            if (!products.has(productId)) products.set(productId, one(PRODUCT, {productId}))
            return products.get(productId)
        },
        facility: facilityId => {
            if (!facilities.has(facilityId)) facilities.set(facilityId, facilityName(one(FACILITY, {facilityId})))
            return facilities.get(facilityId)
        },
        party: partyId => {
            if (!parties.has(partyId)) parties.set(partyId, lib.partyNames([partyId])[partyId] || partyId)
            return parties.get(partyId)
        }
    }
}
// The run of a request: the one given (of the user's organizations), else the current run that plans every facility of the
// scope, else the current run of the scope's facility set.
function runOf(p) {
    if (!blank(p.planningRunId)) {
        const run = one(RUN, {planningRunId: p.planningRunId})
        const userScope = planScope()
        if (!run || !facilityScope.owns(userScope, run.organizationPartyId))
            denied("RECORD_UNAVAILABLE", "Supply plan " + p.planningRunId + " is not available")
        return run
    }
    const {organizationPartyId, facilities, setKey} = scopeOf(p, true)
    if (!facilities.length) return null
    const runs = facilities.map(({facilityId}) => runPlanning(organizationPartyId, facilityId)?.run)
    if (runs[0] && runs.every(run => run?.planningRunId === runs[0].planningRunId)) return runs[0]
    return (
        Array.from(
            find(RUN, {organizationPartyId, facilitySetHash: setHash(setKey), isCurrent: "Y"}).orderBy("-startedDate").limit(1).list()
        )[0] || null
    )
}
// The current run of the organization that plans a facility, and the facility it is netted at there; or null.
function runPlanning(organizationPartyId, facilityId) {
    for (const row of Array.from(
        find(RUN_FACILITY, {facilityId}).condition("supersededByRunId", "is-null", null).orderBy("-planningRunId").list()
    )) {
        const run = one(RUN, {planningRunId: row.planningRunId})
        if (run?.isCurrent === "Y" && run.organizationPartyId === organizationPartyId)
            return {run, nodeFacilityId: row.nodeFacilityId}
    }
    return null
}
// The facilities of a run's set: those it is still the plan of, or all it had once superseded.
const setOf = run =>
    Array.from(
        new Set(
            (run.isCurrent === "Y" ? liveFacilities(run.planningRunId) : rows(RUN_FACILITY, {planningRunId: run.planningRunId}))
                .map(row => row.nodeFacilityId)
        )
    ).sort(inOrder)
function scheduleRow(organizationPartyId, schedule, names = nameCache()) {
    if (!schedule)
        return {organizationPartyId, exists: false, active: "N", netHeldQuantity: "N", facilityIds: [], intervalHours: 24}
    const row = schedule.row
    const state = one(SCHEDULE_STATE, {planScheduleId: row.planScheduleId}) || {}
    return {
        planScheduleId: row.planScheduleId,
        organizationPartyId,
        exists: true,
        facilityIds: schedule.facilityIds,
        facilityNames: schedule.facilityIds.map(names.facility).join(", "),
        namedFacilityIds: schedule.named,
        // under its facilities, but another schedule's, which names them
        withoutFacilityNames: schedule.nodes
            .flatMap(node => node.without)
            .map(names.facility)
            .join(", "),
        // names no facility: it plans what the organization's other schedules do not
        plansRest: !schedule.named.length,
        intervalHours: row.intervalHours,
        nextRunDate: state.nextRunDate,
        nextRunText: dateText(state.nextRunDate),
        horizonDays: row.horizonDays,
        active: row.disabled === "Y" ? "N" : "Y",
        netHeldQuantity: row.netHeldQuantity || "N",
        lastRunText: dateText(state.lastRunDate),
        lastPlanningRunId: state.lastPlanningRunId || null,
        lastRunMessage: state.lastRunMessage || null,
        changeReason: row.changeReason || null
    }
}
// get#SupplyPlan: the run (the given or current one) with its freshness, its suggestions filtered by method, product or
// state, the held lines pending release, a product's demand and supply, the schedule given (else the one the facilities are
// of) and all the organization's schedules.
function getPlan(p) {
    requireAny(readPermissions)
    const run = runOf(p)
    const scope = blank(p.planningRunId) ? scopeOf(p, true) : null
    const organizationPartyId = scope?.organizationPartyId || run.organizationPartyId
    const names = nameCache()
    // the facilities asked for; those of the run may be more (run.facilityNames), until each is planned by its own schedule
    const facilityIds = scope ? scope.facilities.map(row => row.facilityId) : setOf(run)
    const schedules = schedulesOf(organizationPartyId)
    const schedule = str(p.planScheduleId)
        ? schedules.find(each => each.row.planScheduleId === str(p.planScheduleId))
        : scheduleFor(schedules, facilityIds)
    // what the user may convert for the organization, by method
    const converts = Object.fromEntries(
        Object.entries(convertPermissions).map(([method, permission]) => [
            method,
            access.has(permission) && facilityScope.owns(convertScope(method), organizationPartyId)
        ])
    )
    const answer = {
        organizationPartyId,
        organizationName: names.party(organizationPartyId),
        facilityIds,
        facilityNames: facilityIds.map(names.facility).join(", "),
        run: null,
        suggestions: [],
        pendingRelease: [],
        demandSupply: [],
        schedule: scheduleRow(organizationPartyId, schedule, names),
        schedules: schedules.map(each => scheduleRow(organizationPartyId, each, names)),
        canRun: access.has("SUPPLY_PLAN_RUN"),
        canSchedule: access.has("SUPPLY_PLAN_RUN"),
        canConvertMake: converts.PsmMake,
        canConvertOutside: converts.PsmOutside,
        canConvertBuy: converts.PsmBuy,
        // the route the buying policy gives a buy conversion: order (a draft purchase order) or request (P14b)
        buyRoute: routes().policyRoute(organizationPartyId)
    }
    if (!run) return answer
    const stale = staleOf(run)
    answer.run = {
        planningRunId: run.planningRunId,
        facilityNames: setOf(run).map(names.facility).join(", "),
        revision: run.revision,
        planDateText: dateText(run.planDate),
        horizonText: dateText(run.horizonDate),
        horizonDays: run.horizonDays,
        timeFenceDays: run.timeFenceDays,
        netHeldQuantity: run.netHeldQuantity,
        completedText: dateText(run.completedDate),
        ageText: ageText(run),
        startedByName: run.startedByUserId
            ? one("moqui.security.UserAccount", {userId: run.startedByUserId})?.userFullName || run.startedByUserId
            : "",
        scheduled: run.scheduled === "Y",
        isCurrent: run.isCurrent === "Y",
        stale: stale.stale,
        staleReason: stale.reason,
        suggestionCount: run.suggestionCount,
        exceptionCount: run.exceptionCount,
        findings: lib.json(run.findingsJson, [])
    }
    let query = find(SUGGESTION, {planningRunId: run.planningRunId})
    // a current run's ended suggestions are of facilities another run plans now, or were netted again
    if (run.isCurrent === "Y") query = query.condition("statusId", "not-equal", "PssSuperseded")
    if (!blank(p.methodEnumId)) query = query.condition("methodEnumId", p.methodEnumId)
    if (!blank(p.productId)) query = query.condition("productId", p.productId)
    if (p.exceptionsOnly === true || p.exceptionsOnly === "true" || p.exceptionsOnly === "Y")
        query = query.condition("exceptionCode", "is-not-null", null)
    const suggestionRows = Array.from(
        query.orderBy("planningLevel").orderBy("releaseDate").orderBy("productId").limit(1000).list()
    )
    answer.suggestions = suggestionRows.map(row => suggestionRow(row, run, staleOf(run, row).stale, names, converts))
    for (const row of suggestionRows)
        for (const line of lib.json(row.provenanceJson, []).filter(each => each.kind === "held"))
            answer.pendingRelease.push({
                productId: row.productId,
                productName: names.product(row.productId)?.productName || row.productId,
                facilityName: names.facility(row.facilityId),
                quantity: line.quantity,
                dueText: line.date == null ? "No inspection due date" : dateText(line.date),
                qualityInspectionId: line.qualityInspectionId,
                assetId: line.assetId,
                nettedText: line.netted ? "Netted" : "Not netted"
            })
    const selected = blank(p.planningSuggestionId)
        ? null
        : suggestionRows.find(row => row.planningSuggestionId === p.planningSuggestionId) ||
          oneWith(SUGGESTION, {planningSuggestionId: p.planningSuggestionId}, {planningRunId: run.planningRunId})
    if (selected) {
        answer.selected = suggestionRow(selected, run, staleOf(run, selected).stale, names, converts)
        answer.demandSupply = lib.json(selected.provenanceJson, []).map(line => ({
            kindText: kindLabels[line.kind] || line.kind,
            label: line.label,
            directionText: line.supply ? "Supply" : "Demand",
            dateText: line.date == null ? "" : dateText(line.date),
            quantity: line.quantity,
            nettedText: line.netted
                ? "Netted"
                : line.kind === "salesWaiting"
                  ? "In the available stock"
                  : line.beyondHorizon
                    ? "Beyond the horizon"
                    : "Not netted",
            orderId: line.orderId,
            workEffortId: line.workEffortId,
            qualityInspectionId: line.qualityInspectionId
        }))
    }
    return answer
}

// ===== store#PlanSchedule =====
// A new schedule, or a change of the one named by planScheduleId, with the facilities given (none: the rest). A change that
// gives no facilities keeps its own; an empty list makes it the one of the rest. Only the facilities a save adds are checked,
// so a schedule can always be paused or edited, whatever became of its own.
function storeSchedule(p) {
    requireAny(["SUPPLY_PLAN_RUN"])
    const kept = str(p.planScheduleId) ? requireSchedule(str(p.planScheduleId)) : null
    if (kept && !blank(p.organizationPartyId) && str(p.organizationPartyId) !== kept.organizationPartyId)
        denied("RECORD_UNAVAILABLE", "Plan schedule " + kept.planScheduleId + " is not available")
    const given = p.facilityIds != null || !blank(p.facilityId)
    const givenIds = Array.from(new Set(listOf(p.facilityIds).concat(listOf(p.facilityId)))).sort(inOrder)
    const organizationPartyId =
        kept?.organizationPartyId || scopeOf({organizationPartyId: p.organizationPartyId, facilityIds: givenIds}).organizationPartyId
    // one change of an organization's schedules at a time, so two never take the same facility
    find("mantle.party.Party", {partyId: organizationPartyId}).forNoKeyUpdate(true).one()
    const all = schedulesOf(organizationPartyId)
    const before = str(p.planScheduleId) ? all.find(each => each.row.planScheduleId === str(p.planScheduleId)) : null
    const existing = before?.row || null
    const others = all.filter(each => each !== before)
    const named = given ? givenIds : before?.named || []
    const added = named.filter(facilityId => !before?.named.includes(facilityId))
    if (kept && added.length) scopeOf({organizationPartyId, facilityIds: added})
    if (named.length) {
        for (const facilityId of added) {
            const taken = others.find(each => each.named.includes(facilityId))
            if (taken)
                denied(
                    "FACILITY_SCHEDULED",
                    facilityName(one(FACILITY, {facilityId})) +
                        " is in the plan schedule of " +
                        taken.named.map(id => facilityName(one(FACILITY, {facilityId: id}))).join(", ") +
                        "; change that one"
                )
        }
    } else if (!before || before.named.length) {
        if (others.some(each => !each.named.length))
            denied("FACILITY_SCHEDULED", "Another schedule plans every facility no schedule names; choose this one's facilities")
        if (!restOf(organizationPartyId, others).length)
            denied("FACILITY_REQUIRED", "Other schedules plan every warehouse and plant; choose the facilities to plan")
    }
    const intervalHours = Number(p.intervalHours ?? existing?.intervalHours ?? 24)
    if (!Number.isInteger(intervalHours) || intervalHours < 1 || intervalHours > 24 * 31)
        denied("SCHEDULE_INVALID", "Run the plan every 1 to 744 hours")
    // not given keeps the schedule's, empty clears it
    const horizonValue = Object.hasOwn(p, "horizonDays") ? p.horizonDays : existing?.horizonDays
    const horizonDays = blank(horizonValue) ? null : Number(horizonValue)
    if (horizonDays != null && (!Number.isInteger(horizonDays) || horizonDays < 1 || horizonDays > 730))
        denied("SCHEDULE_INVALID", "The horizon is from 1 to 730 days")
    const indicator = (value, fallback) =>
        value == null || value === "" ? fallback : value === true || value === "Y" ? "Y" : "N"
    const fields = {
        intervalHours,
        horizonDays,
        disabled: indicator(p.active, existing && existing.disabled !== "Y" ? "Y" : "N") === "Y" ? "N" : "Y",
        netHeldQuantity: indicator(p.netHeldQuantity, existing?.netHeldQuantity || "N"),
        runAsUserId: ec.user.userId,
        changeReason: str(p.changeReason)
    }
    const planScheduleId = existing?.planScheduleId || call("create#" + SCHEDULE, {...fields, organizationPartyId}).planScheduleId
    if (existing) call("update#" + SCHEDULE, {...fields, planScheduleId})
    // when it runs next: the time given, else the one it has, else now
    const state = existing ? one(SCHEDULE_STATE, {planScheduleId}) : null
    call("store#" + SCHEDULE_STATE, {
        planScheduleId,
        nextRunDate: p.nextRunDate || state?.nextRunDate || ec.user.nowTimestamp
    })
    for (const facilityId of before?.named || [])
        if (!named.includes(facilityId)) call("delete#" + SCHEDULE_FACILITY, {planScheduleId, facilityId})
    for (const facilityId of named)
        if (!before?.named.includes(facilityId)) call("create#" + SCHEDULE_FACILITY, {planScheduleId, facilityId})
    const after = schedulesOf(organizationPartyId)
    const stored = after.find(each => each.row.planScheduleId === planScheduleId)
    runNow(
        after.filter(each => each !== stored),
        Array.from(before?.owned || [])
    )
    return {planScheduleId, schedule: scheduleRow(organizationPartyId, stored)}
}
// delete#PlanSchedule: the schedule goes; the plans it made stay until its facilities are planned again, which the schedules
// they are of now (their nearest parent's, else the rest's) do at once.
function deleteSchedule(p) {
    requireAny(["SUPPLY_PLAN_RUN"])
    const {planScheduleId, organizationPartyId} = requireSchedule(str(p.planScheduleId))
    find("mantle.party.Party", {partyId: organizationPartyId}).forNoKeyUpdate(true).one()
    const {owned} = schedulesOf(organizationPartyId).find(each => each.row.planScheduleId === planScheduleId)
    for (const {facilityId} of rows(SCHEDULE_FACILITY, {planScheduleId}))
        call("delete#" + SCHEDULE_FACILITY, {planScheduleId, facilityId})
    if (one(SCHEDULE_STATE, {planScheduleId})) call("delete#" + SCHEDULE_STATE, {planScheduleId})
    call("delete#" + SCHEDULE, {planScheduleId})
    runNow(schedulesOf(organizationPartyId), Array.from(owned))
    return {organizationPartyId}
}
// The scheduled run (the run_ScheduledSupplyPlans job): each active schedule that is due runs as the user who last saved it, with
// that user's permissions and organizations; one that fails is logged and named on its schedule and the others go on. Each run
// and each schedule's result is a transaction of its own: a result kept open here would hold its row from the later runs, which
// may write it (runNow), and from a person saving it.
function runScheduled() {
    const now = ec.user.nowTimestamp
    const due = Array.from(find(SCHEDULE_STATE).condition("nextRunDate", "less-equals", now).orderBy("nextRunDate").list())
        .map(state => one(SCHEDULE, {planScheduleId: state.planScheduleId}))
        .filter(row => row && row.disabled !== "Y")
    const results = []
    for (const schedule of due) {
        let message = null
        try {
            // in a scope of that user's login. The plan checks their permission and organizations itself; a job has no app's
            // grant for them to inherit, so authorization is off there
            const out = lib.inLogin(
                schedule.runAsUserId,
                () => {
                    ec.artifactExecution.disableAuthz()
                    return probe("mantle.product.SupplyPlanningServices.run#SupplyPlan", {
                        planScheduleId: schedule.planScheduleId,
                        scheduled: true
                    })
                },
                () => denied("SCHEDULE_USER_UNAVAILABLE", "the user who saved the schedule cannot sign in")
            )
            results.push({
                planScheduleId: schedule.planScheduleId,
                organizationPartyId: schedule.organizationPartyId,
                planningRunId: out.planningRunId || null
            })
        } catch (error) {
            message = String(error.message || error).replace(/^(Error: )+/, "")
            ec.logger.error(
                "Scheduled supply plan " + schedule.planScheduleId + " of " + schedule.organizationPartyId + " failed: " + message
            )
            results.push({
                planScheduleId: schedule.planScheduleId,
                organizationPartyId: schedule.organizationPartyId,
                error: message
            })
        }
        try {
            // The scheduler records its own due row even when the planner lost access or could not sign in.
            ec.artifactExecution.runAsSystem(() => probe("store#" + SCHEDULE_STATE, {
                planScheduleId: schedule.planScheduleId,
                nextRunDate: new Date(ms(now) + Number(schedule.intervalHours || 24) * 3600000),
                lastRunMessage: message
            }))
        } catch (error) {
            ec.logger.error("Scheduled supply plan " + schedule.planScheduleId + ": its result was not kept: " + error.message)
        }
    }
    return {results}
}

// ===== convert#PlanningSuggestions =====
// Each suggestion is a group on its own, in its own transaction (convert#PlanningSuggestion), so one that fails is named
// and the others go on; a retry with the same operation key answers each group's first result.
function convert(p) {
    requireAny(Object.values(convertPermissions))
    const ids = listOf(p.planningSuggestionIds).concat(listOf(p.planningSuggestionId))
    if (!ids.length) denied("SUGGESTION_REQUIRED", "Choose the suggestions to convert")
    const operationKey = str(p.operationKey)
    if (!operationKey) denied("OPERATION_KEY_REQUIRED", "An operation key is required")
    const results = []
    // one draft order per supplier group in this call, the first line's order taken by the next: outside processing by
    // supplier (P14), a buy by supplier and facility (P14a)
    const supplierOrders = new Map()
    // a buy's route (P14b): the policy's order or request, or the drop-ship route asked for; one purchase request per
    // organization and facility in this call, each sent to its approval once its lines are in
    const supplierRequests = new Map()
    const route = str(p.route)
    const automatic = p.automatic === true || p.automatic === "true" || p.automatic === "Y"
    for (const planningSuggestionId of ids) {
        try {
            const suggestion = one(SUGGESTION, {planningSuggestionId})
            const run = suggestion ? one(RUN, {planningRunId: suggestion.planningRunId}) : null
            const buyRoute =
                suggestion?.methodEnumId === "PsmBuy" && run ? routes().routeOf(run.organizationPartyId, route) : null
            const groupKey = !suggestion?.supplierPartyId
                ? null
                : buyRoute === "request"
                  ? "request|" + suggestion.facilityId
                  : buyRoute === "dropShip"
                    ? null
                    : suggestion.methodEnumId === "PsmBuy"
                      ? "buy|" + suggestion.supplierPartyId + "|" + suggestion.facilityId
                      : suggestion.supplierPartyId
            const out = probe("mantle.product.SupplyPlanningServices.convert#PlanningSuggestion", {
                planningSuggestionId,
                operationKey: operationKey + "/" + planningSuggestionId,
                methodDate: p.methodDate || null,
                facilityId: str(p.facilityId),
                orderId: (buyRoute !== "request" && groupKey && supplierOrders.get(groupKey)) || null,
                requestId: (buyRoute === "request" && supplierRequests.get(groupKey)) || null,
                route: buyRoute,
                supplierPartyId: str(p.supplierPartyId),
                automatic
            })
            if (out.result?.orderId && out.result.resultCode === "CREATED" && groupKey && buyRoute !== "request")
                supplierOrders.set(groupKey, out.result.orderId)
            if (out.result?.requestId && out.result.resultCode === "CREATED" && groupKey && buyRoute === "request")
                supplierRequests.set(groupKey, out.result.requestId)
            results.push(Object.assign({planningSuggestionId, ok: true}, out.result))
        } catch (error) {
            const message = String(error.message || error).replace(/^(Error: )+/, "")
            ec.logger.warn("Supply plan conversion of " + planningSuggestionId + " failed: " + message)
            results.push({planningSuggestionId, ok: false, reasonCode: lib.reasonCode({message}) || reasonIn(message), message})
        }
    }
    // each purchase request this call made, sent to its approval (a failure is named; the request stays a draft)
    const requests = routes().submitRequests(Array.from(new Set(supplierRequests.values())), results)
    return {
        results,
        requests,
        createdCount: results.filter(row => row.ok && row.resultCode === "CREATED").length,
        existingCount: results.filter(row => row.ok && row.resultCode === "EXISTING").length,
        failedCount: results.filter(row => !row.ok).length
    }
}
function reasonIn(message) {
    const match = /(?:^|[\s:])([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+):/.exec(message)
    return match ? match[1] : "FAILED"
}
// One make suggestion: the run current and fresh, the suggestion convertible, its requirement locked; covered already, the
// existing run is the answer; otherwise a draft run for the remaining quantity, with its supply links.
function convertOne(p) {
    const suggestion = one(SUGGESTION, {planningSuggestionId: p.planningSuggestionId})
    const run = suggestion ? one(RUN, {planningRunId: suggestion.planningRunId}) : null
    if (!suggestion || !run || !facilityScope.owns(convertScope(suggestion.methodEnumId), run.organizationPartyId))
        denied("RECORD_UNAVAILABLE", "Suggestion " + (p.planningSuggestionId || "") + " is not available")
    const permission = convertPermissions[suggestion.methodEnumId]
    if (!permission)
        denied(
            "METHOD_NOT_CONVERTED",
            enumText(suggestion.methodEnumId || "PsmBuy") + " suggestions are converted where their supply is kept"
        )
    if (!access.has(permission)) denied("PERMISSION_DENIED", permission + " is required")
    const requirement = find(REQUIREMENT, {requirementId: suggestion.requirementId}).forUpdate(true).one()
    if (!requirement) denied("RECORD_UNAVAILABLE", "The suggestion's requirement is not available")
    // a covered requirement answers its supply, whichever plan or user covered it
    const covered = coveredOf(requirement.requirementId)
    const remaining = dec(requirement.quantity).subtract(covered)
    const links = rows(SUPPLY, {requirementId: requirement.requirementId}).filter(
        row => !row.thruDate && row.supplyTypeEnumId !== demandSupplyType
    )
    // a buy another conversion covered is a named failure, so a competing buyer makes no second order; a retry of this
    // operation answers its first result (design-purchasing §8 SupplyPlanning, DemandAlreadyCovered)
    if (
        remaining.compare(0) <= 0 &&
        links.length &&
        suggestion.methodEnumId === "PsmBuy" &&
        !links.some(row => row.operationKey === p.operationKey)
    )
        denied(
            "DEMAND_ALREADY_COVERED",
            "Requirement " +
                requirement.requirementId +
                " of " +
                suggestion.productId +
                " is already covered by " +
                links.map(supplyText).join(", ")
        )
    if (remaining.compare(0) <= 0 && links.length)
        return {
            resultCode: "EXISTING",
            requirementId: requirement.requirementId,
            workEffortId: links[0].workEffortId || null,
            workEffortIds: links.map(row => row.workEffortId).filter(Boolean),
            orderId: links[0].orderId || null,
            orderItemSeqId: links[0].orderItemSeqId || null,
            requestId: links[0].requestId || null,
            requestItemSeqId: links[0].requestItemSeqId || null
        }
    // an automatic conversion (a schedule's or a policy's) leaves a snoozed rule's shortage; a person may still convert it
    if (
        (p.automatic === true || p.automatic === "true") &&
        snoozedAt(one("mantle.facility.ProductFacility", {productId: suggestion.productId, facilityId: suggestion.facilityId}))
    )
        denied(
            "SUGGESTION_SNOOZED",
            "The reorder rule of " + suggestion.productId + " at " + suggestion.facilityId + " is snoozed"
        )
    if (suggestion.methodEnumId === "PsmOutside") return convertOutside(p, suggestion, run, requirement, remaining)
    if (suggestion.methodEnumId === "PsmBuy") {
        // the route asked for checked against the buying policy here too, so a direct call cannot take the order route
        // the policy refuses (ROUTE_NOT_ALLOWED; review R3)
        const buyRoute = routes().routeOf(run.organizationPartyId, str(p.route))
        if (buyRoute === "request" || buyRoute === "dropShip")
            return routes().convert(buyRoute, p, {suggestion, run, requirement, remaining, buyChecks, coveredOf})
        return convertBuy(p, suggestion, run, requirement, remaining)
    }
    const stale = staleOf(run, suggestion)
    if (stale.stale) denied("PLAN_STALE", stale.reason + "; recalculate the plan")
    if (suggestion.exceptionCode) denied("SUGGESTION_EXCEPTION", suggestion.exceptionMessage || "The suggestion has an exception")
    if (!["PssProposed", "PssPartial"].includes(suggestion.statusId))
        denied("SUGGESTION_CLOSED", "The suggestion is " + statusText(suggestion.statusId))
    const reason = usable(suggestion.productId, "Produce", remaining, suggestion.facilityId)
    if (reason) denied("PRODUCT_NOT_USABLE", suggestion.productId + " cannot be produced: " + reason)
    const facilityId = str(p.facilityId) || runFacilityOf(suggestion, run)
    const created = call("mantle.work.ProductionServices.create#ProductionOrder", {
        operationKey: p.operationKey,
        organizationPartyId: run.organizationPartyId,
        productId: suggestion.productId,
        quantity: remaining,
        quantityUomId: suggestion.quantityUomId || null,
        facilityId,
        productBomId: suggestion.productBomId || null,
        // as of when it was netted: later than the plan where the product was recalculated
        methodDate:
            p.methodDate ||
            (ms(suggestion.calculatedDate) > ms(run.completedDate) ? suggestion.calculatedDate : run.planDate),
        estimatedStartDate: suggestion.releaseDate,
        estimatedCompletionDate: suggestion.requiredByDate,
        planningSuggestionId: suggestion.planningSuggestionId,
        requirementId: requirement.requirementId,
        ...singleOrderOf(requirement.requirementId)
    })
    const workEffortId = created.workEffortId
    if (!rows(SUPPLY, {requirementId: requirement.requirementId, workEffortId}).length)
        call("create#" + SUPPLY, {
            requirementId: requirement.requirementId,
            supplyTypeEnumId: "RstProductionRun",
            workEffortId,
            quantity: remaining,
            quantityUomId: suggestion.quantityUomId || null,
            planningSuggestionId: suggestion.planningSuggestionId,
            operationKey: p.operationKey,
            fromDate: ec.user.nowTimestamp,
            createdByUserId: ec.user.userId
        })
    // the requirement accepted, and ordered once it is covered
    if (["RqmtStProposed", "RqmtStCreated"].includes(requirement.statusId))
        call("update#" + REQUIREMENT, {requirementId: requirement.requirementId, statusId: "RqmtStApproved"})
    call("update#" + REQUIREMENT, {requirementId: requirement.requirementId, statusId: "RqmtStOrdered"})
    call("update#" + SUGGESTION, {planningSuggestionId: suggestion.planningSuggestionId, statusId: "PssConverted"})
    return {
        resultCode: created.existing ? "EXISTING" : "CREATED",
        requirementId: requirement.requirementId,
        workEffortId,
        workEffortIds: [workEffortId],
        quantity: text(remaining),
        facilityId
    }
}
// The facility a make suggestion's run goes on: its routing's last work center when it is under the suggestion's facility,
// else the only work center under it, else the facility itself (a run on a line nets against its warehouse, F16).
function runFacilityOf(suggestion, run) {
    // those the suggestion was netted over, so the order's output counts where its demand does
    const tree = liveFacilities(run.planningRunId)
        .filter(row => row.nodeFacilityId === suggestion.facilityId)
        .map(row => row.facilityId)
    if (suggestion.routingWorkEffortId)
        try {
            const operations = Array.from(routings().released(suggestion.routingWorkEffortId, run.planDate).operations || [])
                .sort((a, b) => Number(a.sequenceNum || 0) - Number(b.sequenceNum || 0))
                .map(op => op.workCenterFacilityId)
                .filter(Boolean)
            const last = operations[operations.length - 1]
            if (last && tree.includes(last)) return last
        } catch (error) {
            ec.logger.warn("Supply plan: routing of " + suggestion.planningSuggestionId + ": " + error.message)
        }
    const centers = Array.from(
        find("mantle.work.production.WorkCenter").condition("facilityId", "in", tree).selectField("facilityId").list()
    ).map(row => row.facilityId)
    if (centers.length === 1) return centers[0]
    return suggestion.facilityId
}
// ===== outside processing (impl-manufacturing P14) =====
// The open outside-processing requirements of an organization at the facilities given: RqTpProduct, proposed or approved,
// with an operation demand link (request#SubcontractService's), at most a few hundred.
function outsideRequirements(organizationPartyId, facilityIds) {
    if (!facilityIds.length) return []
    const requirements = Array.from(
        find(REQUIREMENT, {organizationPartyId})
            .condition("requirementTypeEnumId", "RqTpProduct")
            .condition("statusId", "in", outsideStatuses)
            .condition("facilityId", "in", facilityIds)
            .orderBy("requiredByDate")
            .limit(productLimit)
            .list()
    )
    return requirements.filter(row => rows(SUPPLY, {requirementId: row.requirementId, supplyTypeEnumId: demandSupplyType}).length)
}
// The supplier a requirement names (its RequirementParty in the Supplier role), else null.
function requirementSupplierOf(requirementId) {
    return rows(REQUIREMENT_PARTY, {requirementId, roleTypeId: "Supplier"}).find(row => lib.active(row))?.partyId || null
}
// An outside-processing requirement as a suggestion of a run: its remaining quantity and unit, its dates, its supplier and
// its operation as the provenance; no supplier is an exception the planner resolves on the subcontract. Once per run: an
// open suggestion of it there is brought up to date, none is written when it was converted or nothing is left to cover.
function writeOutsideSuggestion(planningRunId, requirement, facilityId) {
    const kept = rows(SUGGESTION, {planningRunId, requirementId: requirement.requirementId})
    if (kept.some(row => row.statusId === "PssConverted")) return false
    const open = kept.find(row => openSuggestionStates.includes(row.statusId)) || null
    const remaining = dec(requirement.quantity).subtract(coveredOf(requirement.requirementId))
    if (remaining.compare(0) <= 0) {
        if (open) call("update#" + SUGGESTION, {planningSuggestionId: open.planningSuggestionId, statusId: "PssSuperseded"})
        return false
    }
    const demand = rows(SUPPLY, {requirementId: requirement.requirementId, supplyTypeEnumId: demandSupplyType})[0]
    const operation = demand?.workEffortId ? one(WORK, {workEffortId: demand.workEffortId}) : null
    const supplierPartyId = requirementSupplierOf(requirement.requirementId)
    const requiredBy = requirement.requiredByDate || ec.user.nowTimestamp
    const provenance = [
        {
            kind: "operation",
            label:
                "Operation " +
                (operation?.workEffortName || demand?.workEffortId || "") +
                (operation?.parentWorkEffortId ? " of work order " + operation.parentWorkEffortId : ""),
            supply: false,
            netted: false,
            date: ms(requiredBy),
            quantity: text(remaining),
            workEffortId: demand?.workEffortId || null
        }
    ]
    const fields = {
        planningRunId,
        requirementId: requirement.requirementId,
        productId: requirement.productId,
        facilityId: requirement.facilityId || facilityId,
        methodEnumId: "PsmOutside",
        statusId: supplierPartyId ? "PssProposed" : "PssException",
        quantity: remaining,
        quantityUomId: requirement.quantityUomId || null,
        grossQuantity: remaining,
        availableQuantity: zero(),
        requiredByDate: requiredBy,
        releaseDate: requirement.requirementStartDate || requiredBy,
        planningLevel: 0,
        supplierPartyId,
        exceptionCode: supplierPartyId ? null : "NO_SOURCE",
        exceptionMessage: supplierPartyId ? null : "Choose the supplier of the outside processing",
        provenanceJson: JSON.stringify(provenance)
    }
    if (open) call("update#" + SUGGESTION, Object.assign({planningSuggestionId: open.planningSuggestionId}, fields))
    else call("create#" + SUGGESTION, fields)
    return true
}
// A new or changed outside-processing request in the current run of its organization that plans its facility, so a buyer can
// convert it before the next calculation (request#SubcontractService, store#ProductionSubcontract). The runs it is in now.
function planOutside(requirementId) {
    const requirement = one(REQUIREMENT, {requirementId})
    const planning = requirement?.organizationPartyId
        ? runPlanning(requirement.organizationPartyId, requirement.facilityId)
        : null
    if (!planning || !writeOutsideSuggestion(planning.run.planningRunId, requirement, planning.nodeFacilityId)) return []
    return [planning.run.planningRunId]
}

// One outside-processing suggestion converted: a line of a draft purchase order of its supplier (the order an earlier group
// of the call made, else a new one) for the requirement's remaining quantity and unit, at the supplier's price from the
// shared resolver with the organization as buyer; its OrderItemWorkEffort to the operation (requiredWork Y), the
// RequirementSupply of the line, the requirement Ordered and the subcontract given the line. The order is never placed or
// approved: that is Purchasing's.
function convertOutside(p, suggestion, run, requirement, remaining) {
    if (suggestion.exceptionCode || !suggestion.supplierPartyId)
        denied("SUGGESTION_EXCEPTION", suggestion.exceptionMessage || "Choose the supplier of the outside processing")
    if (!["PssProposed", "PssPartial"].includes(suggestion.statusId))
        denied("SUGGESTION_CLOSED", "The suggestion is " + statusText(suggestion.statusId))
    const demand = rows(SUPPLY, {requirementId: requirement.requirementId, supplyTypeEnumId: demandSupplyType})[0]
    const operation = demand?.workEffortId ? one(WORK, {workEffortId: demand.workEffortId}) : null
    if (!operation)
        denied("RECORD_UNAVAILABLE", "The operation of requirement " + requirement.requirementId + " is not available")
    const organizationPartyId = run.organizationPartyId
    const supplierPartyId = suggestion.supplierPartyId
    const productId = requirement.productId
    const reason = usable(productId, "Purchase", remaining, suggestion.facilityId)
    if (reason) denied("PRODUCT_NOT_USABLE", productId + " cannot be bought: " + reason)
    const quantityUomId = requirement.quantityUomId || one(PRODUCT, {productId})?.amountUomId || null
    const {orderId, orderItemSeqId} = draftOrderLine(p, {
        organizationPartyId,
        supplierPartyId,
        productId,
        quantity: remaining,
        quantityUomId,
        orderName: "Outside processing from supply plan " + run.planningRunId,
        itemDescription:
            (one(PRODUCT, {productId})?.productName || productId) +
            " for " +
            (operation.workEffortName || operation.workEffortId),
        requiredByDate: requirement.requiredByDate || null
    })
    call("create#mantle.order.OrderItemWorkEffort", {
        orderId,
        orderItemSeqId,
        workEffortId: operation.workEffortId,
        requiredWork: "Y"
    })
    call("create#" + SUPPLY, {
        requirementId: requirement.requirementId,
        supplyTypeEnumId: "RstPurchaseOrder",
        orderId,
        orderItemSeqId,
        quantity: remaining,
        quantityUomId,
        planningSuggestionId: suggestion.planningSuggestionId,
        operationKey: p.operationKey,
        fromDate: ec.user.nowTimestamp,
        createdByUserId: ec.user.userId
    })
    if (["RqmtStProposed", "RqmtStCreated"].includes(requirement.statusId))
        call("update#" + REQUIREMENT, {requirementId: requirement.requirementId, statusId: "RqmtStApproved"})
    call("update#" + REQUIREMENT, {requirementId: requirement.requirementId, statusId: "RqmtStOrdered"})
    call("update#" + SUGGESTION, {planningSuggestionId: suggestion.planningSuggestionId, statusId: "PssConverted"})
    for (const subcontract of rows("mantle.work.production.ProductionSubcontract", {requirementId: requirement.requirementId}))
        call("update#mantle.work.production.ProductionSubcontract", {
            productionSubcontractId: subcontract.productionSubcontractId,
            orderId,
            orderItemSeqId,
            statusId: "PscOrdered",
            revision: Number(subcontract.revision || 0) + 1,
            lastChangedByUserId: ec.user.userId
        })
    return {
        resultCode: "CREATED",
        requirementId: requirement.requirementId,
        orderId,
        orderItemSeqId,
        supplierPartyId,
        operationWorkEffortId: operation.workEffortId,
        quantity: text(remaining)
    }
}

// A line of a draft purchase order of the supplier: the order an earlier group of the call made (p.orderId) while it is
// still a draft of the same parties, currency and facility, else a new one with one purchase part; priced by the shared
// resolver with the organization as buyer, in the organization's accounting currency (its own preference, else an
// ancestor's). The order is never placed or approved (Purchasing's).
function draftOrderLine(p, line) {
    const {organizationPartyId, supplierPartyId, productId} = line
    // The checked buying organization may inherit its currency from a parent outside the planner's scope.
    const owner = ec.resource.script("component://mr-mantle/service/mantle/ledger/OrganizationPolicies.js").ownerOf(organizationPartyId)
    const currencyUomId = find("mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: owner})
        .selectField("baseCurrencyUomId").one()?.baseCurrencyUomId
    if (!currencyUomId) denied("CURRENCY_REQUIRED", "Organization " + organizationPartyId + " has no accounting currency")
    const price = call("mantle.product.PriceServices.get#ProductPrice", {
        productId,
        quantity: line.quantity,
        quantityUomId: line.quantityUomId,
        vendorPartyId: supplierPartyId,
        customerPartyId: organizationPartyId,
        organizationPartyId,
        pricePurposeEnumId: "PppPurchase",
        priceUomId: currencyUomId,
        direction: "purchase",
        validDate: ec.user.nowTimestamp
    })
    // the resolver reads a supplier's price only for a supplier-price reader (Products' borrowed group of a buyer)
    if (!price.priceAvailable && !["SUPPLIER_PRICE_VIEW", "SUPPLIER_PRICE_EDIT"].some(access.has))
        denied("PERMISSION_DENIED", "SUPPLIER_PRICE_VIEW is required to price the line of " + productId)
    if (!price.priceAvailable)
        denied(
            "PRICE_UNAVAILABLE",
            productId + " has no purchase price from " + lib.partyNames([supplierPartyId])[supplierPartyId]
        )
    let orderId = null,
        orderPartSeqId = null
    if (!blank(p.orderId)) {
        const header = one("mantle.order.OrderHeader", {orderId: p.orderId})
        const part = rows("mantle.order.OrderPart", {orderId: p.orderId}).find(
            row =>
                row.vendorPartyId === supplierPartyId &&
                row.customerPartyId === organizationPartyId &&
                (row.facilityId || null) === (line.facilityId || null)
        )
        if (header?.statusId === "OrderOpen" && header.currencyUomId === currencyUomId && part) {
            orderId = header.orderId
            orderPartSeqId = part.orderPartSeqId
        }
    }
    if (!orderId) {
        const created = call("mantle.order.OrderServices.create#Order", {
            customerPartyId: organizationPartyId,
            vendorPartyId: supplierPartyId,
            currencyUomId,
            statusId: "OrderOpen",
            facilityId: line.facilityId || null,
            orderName: line.orderName
        })
        orderId = created.orderId
        orderPartSeqId = created.orderPartSeqId
    }
    const item = call("mantle.order.OrderServices.create#OrderItem", {
        orderId,
        orderPartSeqId,
        productId,
        quantity: line.quantity,
        quantityUomId: line.quantityUomId,
        unitAmount: price.price,
        productPriceId: price.productPriceId || null,
        itemDescription: line.itemDescription,
        requiredByDate: line.requiredByDate
    })
    return {orderId, orderItemSeqId: item.orderItemSeqId}
}

// ===== buy (impl-purchasing P14a) =====
// One buy suggestion converted: its plan current and fresh, the suggestion open with its supplier, the product usable for
// purchase; a line of a draft purchase order of its supplier for its facility (the order an earlier group of the call made,
// else a new one) for the requirement's remaining quantity in the stock unit, at the supplier's price; a RequirementSupply
// of the line, the requirement Ordered and the suggestion converted. A customer order's demand keeps its sales line: the
// requirement's RequirementOrderItem stays, and the line's provenance with it.
function convertBuy(p, suggestion, run, requirement, remaining) {
    buyChecks(suggestion, run, remaining)
    const productId = suggestion.productId
    const product = one(PRODUCT, {productId})
    const quantityUomId = suggestion.quantityUomId || requirement.quantityUomId || product?.amountUomId || null
    const {orderId, orderItemSeqId} = draftOrderLine(p, {
        organizationPartyId: run.organizationPartyId,
        supplierPartyId: suggestion.supplierPartyId,
        productId,
        quantity: remaining,
        quantityUomId,
        facilityId: suggestion.facilityId,
        orderName: "Replenishment from supply plan " + run.planningRunId,
        itemDescription: product?.productName || productId,
        requiredByDate: suggestion.requiredByDate || requirement.requiredByDate || null
    })
    call("create#" + SUPPLY, {
        requirementId: requirement.requirementId,
        supplyTypeEnumId: "RstPurchaseOrder",
        orderId,
        orderItemSeqId,
        quantity: remaining,
        quantityUomId,
        planningSuggestionId: suggestion.planningSuggestionId,
        operationKey: p.operationKey,
        fromDate: ec.user.nowTimestamp,
        createdByUserId: ec.user.userId
    })
    if (["RqmtStProposed", "RqmtStCreated"].includes(requirement.statusId))
        call("update#" + REQUIREMENT, {requirementId: requirement.requirementId, statusId: "RqmtStApproved"})
    call("update#" + REQUIREMENT, {requirementId: requirement.requirementId, statusId: "RqmtStOrdered"})
    call("update#" + SUGGESTION, {planningSuggestionId: suggestion.planningSuggestionId, statusId: "PssConverted"})
    return {
        resultCode: "CREATED",
        requirementId: requirement.requirementId,
        orderId,
        orderItemSeqId,
        supplierPartyId: suggestion.supplierPartyId,
        facilityId: suggestion.facilityId,
        quantity: text(remaining)
    }
}
// A buy suggestion's checks before any route converts it: its plan current and fresh, the suggestion open with its supplier,
// the product usable for purchase.
function buyChecks(suggestion, run, remaining) {
    const stale = staleOf(run, suggestion)
    if (stale.stale) denied("PLAN_STALE", stale.reason + "; recalculate the plan")
    if (suggestion.exceptionCode || !suggestion.supplierPartyId)
        denied("SUGGESTION_EXCEPTION", suggestion.exceptionMessage || "The buy suggestion has no supplier")
    if (!["PssProposed", "PssPartial"].includes(suggestion.statusId))
        denied("SUGGESTION_CLOSED", "The suggestion is " + statusText(suggestion.statusId))
    const reason = usable(suggestion.productId, "Purchase", remaining, suggestion.facilityId)
    if (reason) denied("PRODUCT_NOT_USABLE", suggestion.productId + " cannot be bought: " + reason)
}
// A supply link as a refusal names it: its order line, run, request or transfer.
function supplyText(link) {
    if (link.orderId) return "purchase order " + link.orderId + " line " + link.orderItemSeqId
    if (link.requestId) return "purchase request " + link.requestId + " line " + link.requestItemSeqId
    if (link.workEffortId) return "work order " + link.workEffortId
    return enumText(link.supplyTypeEnumId) + " " + (link.requirementSupplyId || "")
}

// The sales order line a requirement covers, when it covers just one (the run's demand link).
function singleOrderOf(requirementId) {
    const items = rows("mantle.request.requirement.RequirementOrderItem", {requirementId})
    return items.length === 1 ? {sourceOrderId: items[0].orderId, orderItemSeqId: items[0].orderItemSeqId} : {}
}

const operations = {runPlan, getPlan, storeSchedule, deleteSchedule, runScheduled, convert, convertOne}
;({
    readPermissions,
    convertPermissions,
    coveredOf,
    setOf,
    planOutside,
    staleOf,
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown supply planning operation " + op)
        return operations[op](parameters || {})
    }
})
