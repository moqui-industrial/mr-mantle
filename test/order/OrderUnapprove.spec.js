// An approval taken back by a person (ApprovedOrders.js statusRefusal): a sales order approved, held after its approval, or in
// processing with its seller's approval setting on goes back to no earlier status, whole or by part, by the batch's Un-approve
// (Marble's), over REST, by the status services, a bulk change, a hold told where to return, or a write of the entity over REST. A
// purchase order goes back to Placed on both ways. A released hold returns each order to where it was. Standalone:
// SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec OrderUnapprove
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {O, since, find, one, rows, code, run, orderOf, partOf, hold, release} = lib
const fx = lib.fixtures("SUN")
const {org, productA, productB, state, salesOrder} = fx
const supplier = "SUN_SUPPLIER"
const person = (service, parameters) => run("john.doe", O + service, parameters)
const statusesOf = orderId =>
    [orderOf(orderId).statusId].concat(
        rows("mantle.order.OrderPart", {orderId})
            .sort((a, b) => a.orderPartSeqId.localeCompare(b.orderPartSeqId))
            .map(part => part.statusId)
    )
const twoParts = () => salesOrder([[productA, 2, 5]], {part2: [[productB, 1, 6]]})
const approvedOrder = () => {
    const orderId = twoParts()
    call(O + "approve#Order", {orderId})
    return orderId
}
function approvedPurchase() {
    const {orderId, orderPartSeqId} = call(O + "create#Order", {
        vendorPartyId: supplier,
        customerPartyId: org,
        currencyUomId: "USD"
    })
    fx.addLines(orderId, orderPartSeqId, [[productA, 5, 2]])
    for (const entity of ["mantle.order.OrderHeader", "mantle.order.OrderPart"])
        find(entity, {orderId}).updateAll({statusId: "OrderApproved"})
    return orderId
}
// a call over the API as john.doe, with authorization on
function send(method, path, parameters = {}) {
    ec.artifactExecution.enableAuthz()
    try {
        const out = screenTest("rest").render(path, {moquiSessionToken: "TestSessionToken", ...parameters}, method)
        return Array.from(out.errorMessages || []).join(" ") + " " + out.output
    } finally {
        ec.message.clearErrors()
        ec.artifactExecution.disableAuthz()
    }
}
const byProposal = /(ORDER_APPROVED|PART_NOT_EDITABLE|ORDER_NOT_EDITABLE): .*; propose a change of it/

spec({
    setupSpec() {
        fx.setup()
        ec.artifactExecution.disableAuthz()
        call("create#mantle.party.Party", {partyId: supplier, partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.party.Organization", {partyId: supplier, organizationName: "Unapprove spec supplier"})
        call("create#mantle.party.PartyRole", {partyId: supplier, roleTypeId: "Supplier"})
        // the order entities over REST, which no group of the seed data may write, and the status flow a status write reads
        call("create#moqui.security.ArtifactGroup", {artifactGroupId: "SUN_ENTITIES", description: "Unapprove spec"})
        for (const artifactName of ["mantle.order.OrderHeader", "mantle.order.OrderPart", "moqui.basic.StatusFlowTransition"])
            call("create#moqui.security.ArtifactGroupMember", {
                artifactGroupId: "SUN_ENTITIES",
                artifactTypeEnumId: "AT_ENTITY",
                artifactName,
                nameIsPattern: "N",
                inheritAuthz: "Y"
            })
        call("create#moqui.security.ArtifactAuthz", {
            artifactAuthzId: "SUN_ENTITIES",
            userGroupId: "ADMIN",
            artifactGroupId: "SUN_ENTITIES",
            authzTypeEnumId: "AUTHZT_ALWAYS",
            authzActionEnumId: "AUTHZA_ALL"
        })
        ec.artifactExecution.enableAuthz()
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

feature("nobody takes the approval of a sales order back, whole or a part of it, on hold after its approval too", {
    when() {
        const orderId = approvedOrder()
        const part = {orderId, orderPartSeqId: "02"}
        const rest = "s1/mantle/orders/" + orderId
        const bulk = toStatusId =>
            run("john.doe", "mantle.order.OrderBulkServices.change#OrderPartsStatus", {toStatusId, inputFieldsMap: {orderId}})
                .error
        const tried = {
            batch: person("apply#OrderBatchItem", {orderId, operation: "unapprove"}).error,
            batchPart: person("apply#OrderBatchItem", {...part, operation: "unapprove"}).error,
            rest: send("post", rest + "/place"),
            restPart: send("post", rest + "/place", {orderPartSeqId: "02"}),
            place: person("place#Order", {orderId}).error,
            propose: person("propose#Order", {orderId}).error,
            placed: person("update#OrderStatus", {orderId, statusId: "OrderPlaced"}).error,
            processing: person("update#OrderStatus", {orderId, statusId: "OrderProcessing"}).error,
            processingPart: person("update#OrderStatus", {...part, statusId: "OrderProcessing"}).error,
            bulkPlaced: bulk("OrderPlaced"),
            bulkProcessing: bulk("OrderProcessing"),
            holdReturn: person("hold#Order", {
                orderId,
                holdTypeEnumId: "OhtManual",
                holdComment: "Spec",
                returnStatusId: "OrderPlaced"
            }).error,
            statusReturn: person("update#OrderStatus", {orderId, statusId: "OrderHold", holdReturnStatusId: "OrderPlaced"}).error,
            entity: send("patch", "e1/mantle.order.OrderHeader/" + orderId, {statusId: "OrderPlaced"}),
            entityPart: send("patch", "e1/mantle.order.OrderPart/" + orderId + "/02", {statusId: "OrderProcessing"}),
            entityHold: send("patch", "e1/mantle.order.OrderHeader/" + orderId, {statusId: "OrderHold"})
        }
        const named = send("patch", "e1/mantle.order.OrderHeader/" + orderId, {orderName: "Spec"})
        const agent = run(state.agent, O + "update#OrderStatus", {orderId, statusId: "OrderPlaced"})
        const kept = statusesOf(orderId)
        const reason = hold(orderId)
        const held = {
            place: send("post", rest + "/place"),
            status: person("update#OrderStatus", {orderId, statusId: "OrderPlaced"}).error,
            entity: send("patch", "e1/mantle.order.OrderPart/" + orderId + "/02", {holdReturnStatusId: "OrderPlaced"})
        }
        release(reason)
        // a part approved before the other goes back no more than the whole does, and the other is placed as it was
        const mixed = twoParts()
        call(O + "approve#Order", {orderId: mixed, orderPartSeqId: "01"})
        const first = person("place#Order", {orderId: mixed, orderPartSeqId: "01"}).error
        const whole = person("place#Order", {orderId: mixed}).error
        const second = person("place#Order", {orderId: mixed, orderPartSeqId: "02"}).error
        return {
            tried,
            named,
            orderName: orderOf(orderId).orderName,
            agent,
            kept,
            held,
            released: statusesOf(orderId),
            mixed: {first, whole, second, statuses: statusesOf(mixed)}
        }
    },
    then({tried, named, orderName, agent, kept, held, released, mixed}) {
        Object.keys(tried).filter(name => !byProposal.test(tried[name])) == []
        !named.includes("rror") && orderName === "Spec"
        code(agent) === "PERMISSION_DENIED"
        kept == ["OrderApproved", "OrderApproved", "OrderApproved"]
        Object.keys(held).filter(name => !byProposal.test(held[name])) == []
        released == ["OrderApproved", "OrderApproved", "OrderApproved"]
        byProposal.test(mixed.first) && byProposal.test(mixed.whole) && mixed.second === ""
        mixed.statuses == ["OrderPlaced", "OrderApproved", "OrderPlaced"]
    }
})

// The approval's checks (approve#Order) stand on every way to its status: the desk edits the order and does not approve it.
feature("no person approves an order but by its approval: not by a status, a bulk change, a hold told where to return or a write", {
    when() {
        const setting = () => call("create#mantle.sales.policy.SalesPolicy", {salesPolicyId: "SUN_POLICY2", organizationPartyId: org, fromDate: since, orderApprovalRequired: "Y"})
        const held = orderId => ({orderId, holdTypeEnumId: "OhtManual", holdComment: "Spec", returnStatusId: "OrderApproved"})
        const tryAll = () => {
            const orderId = twoParts()
            const desk = (service, parameters) => run(state.desk, O + service, {orderId, ...parameters}).error
            const header = "e1/mantle.order.OrderHeader/" + orderId, part = "e1/mantle.order.OrderPart/" + orderId + "/01"
            const tried = {
                status: desk("update#OrderStatus", {statusId: "OrderApproved"}),
                part: desk("update#OrderStatus", {orderPartSeqId: "01", statusId: "OrderApproved"}),
                hold: desk("update#OrderStatus", {statusId: "OrderHold", holdReturnStatusId: "OrderApproved"}),
                bulk: run(state.desk, "mantle.order.OrderBulkServices.change#OrderPartsStatus", {toStatusId: "OrderApproved", inputFieldsMap: {orderId}}).error,
                // who may approve it holds it for where it was
                holdReturn: person("hold#Order", held(orderId)).error,
                entity: send("patch", header, {statusId: "OrderApproved"}),
                entityPart: send("patch", part, {statusId: "OrderApproved"}),
                entityHold: send("patch", header, {statusId: "OrderHold", holdReturnStatusId: "OrderApproved"}),
                created: send("post", "e1/mantle.order.OrderHeader", {orderId: orderId + "X", statusId: "OrderApproved"})
            }
            return {tried, processing: desk("update#OrderStatus", {statusId: "OrderProcessing"}), statuses: statusesOf(orderId)}
        }
        const off = tryAll()
        const ways = {status: orderId => person("update#OrderStatus", {orderId, statusId: "OrderApproved"}).error}
        const approver = twoParts(), onHold = twoParts()
        hold(onHold)
        const done = {approved: ways.status(approver), statuses: statusesOf(approver), held: ways.status(onHold)}
        setting()
        const on = tryAll()
        find("mantle.sales.policy.SalesPolicy", {salesPolicyId: "SUN_POLICY2"}).deleteAll()
        return {off, on, done}
    },
    then({off, on, done}) {
        const refused = /APPROVAL_REQUIRED|PERMISSION_DENIED|Order Approve permission required/
        Object.keys(off.tried).filter(name => !refused.test(off.tried[name])) == []
        Object.keys(on.tried).filter(name => !refused.test(on.tried[name])) == []
        // in processing is approved only where the seller's setting is on
        off.processing === "" && off.statuses == Array(3).fill("OrderProcessing")
        on.processing.includes("APPROVAL_REQUIRED") && on.statuses == Array(3).fill("OrderPlaced")
        // who may approve does so by the status, with the approval's own checks
        done.approved === "" && done.statuses == Array(3).fill("OrderApproved")
        done.held.includes("ORDER_HOLD_OPEN")
    }
})

feature(
    "an order in processing goes back while the approval setting is off, and one held before its approval returns to Placed",
    {
        when() {
            const processing = () => {
                const orderId = twoParts()
                // as the system: with the setting on a person does not (above)
                logout()
                ec.artifactExecution.disableAuthz()
                call(O + "update#OrderStatus", {orderId, statusId: "OrderProcessing"})
                login("john.doe")
                hold(orderId)
                return orderId
            }
            const returned = orderId => person("update#OrderStatus", {orderId, statusId: "OrderPlaced"}).error
            const ungated = returned(processing())
            const placed = twoParts()
            release(hold(placed))
            call("create#mantle.sales.policy.SalesPolicy", {
                salesPolicyId: "SUN_POLICY",
                organizationPartyId: org,
                fromDate: since,
                orderApprovalRequired: "Y"
            })
            const gated = returned(processing())
            find("mantle.sales.policy.SalesPolicy", {salesPolicyId: "SUN_POLICY"}).deleteAll()
            return {ungated, gated, placed: statusesOf(placed)}
        },
        then({ungated, gated, placed}) {
            ungated === ""
            gated.includes("ORDER_NOT_EDITABLE") && byProposal.test(gated)
            placed == ["OrderPlaced", "OrderPlaced", "OrderPlaced"]
        }
    }
)

feature("an approved purchase order goes back to Placed by the batch and over REST, with the same checks", {
    when() {
        const ways = {
            batch: (username, orderId) => run(username, O + "apply#OrderBatchItem", {orderId, operation: "unapprove"}).error,
            place: (username, orderId) => run(username, O + "place#Order", {orderId}).error
        }
        const each = Object.values(ways).map(way => {
            const orderId = approvedPurchase()
            const refused = way(state.agent, orderId)
            const heldId = approvedPurchase()
            // the whole order approved and one hold of its part open
            call(O + "hold#Order", {orderId: heldId, orderPartSeqId: "01", holdTypeEnumId: "OhtManual", holdComment: "Spec"})
            find("mantle.order.OrderHeader", {orderId: heldId}).updateAll({statusId: "OrderApproved"})
            find("mantle.order.OrderPart", {orderId: heldId}).updateAll({statusId: "OrderApproved"})
            const held = way("john.doe", heldId)
            const error = way("john.doe", orderId)
            return {refused: refused.split(":").slice(0, 2).join(":"), held, error, statuses: statusesOf(orderId)}
        })
        const orderId = approvedPurchase()
        const rest = send("post", "s1/mantle/orders/" + orderId + "/place")
        return {each, rest, restStatuses: statusesOf(orderId)}
    },
    then({each, rest, restStatuses}) {
        each.every(way => way.refused.length > 0)
        each.every(way => way.held.includes("ORDER_HOLD_OPEN"))
        each.map(way => way.error) == ["", ""]
        each.map(way => way.statuses) == Array(2).fill(["OrderPlaced", "OrderPlaced"])
        !rest.includes("rror") && restStatuses == ["OrderPlaced", "OrderPlaced"]
    }
})
