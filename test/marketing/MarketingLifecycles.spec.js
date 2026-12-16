// The Marketing lifecycles that are status items (mr-moqui plans/archive/Data-Model-Review.md #31, Q9): an audience import, a
// subscription request, an automation's source event and a lead capture each have a statusId of their own status type with its
// Default flow, so an update through the entity service moves only along a transition of the flow (the engine's status check), and
// every status of the types is reached or left by a transition, but a status a row is only made in. A lead capture written
// directly is held to the same flow by MarketingLeads.js moveCapture.
// Standalone: spec-local rows, no organization or list (the checks are of the status alone).
// Run: ./moq test mr-mantle --spec MarketingLifecycles
const lib = ec.resource.script("component://mr-mantle/test/marketing/MarketingSpecLib.js")
const {make, row, rows, run, system} = lib
const prefix = "MKLC"
const lifecycles = [
    // entity, key field, status type, the status made in, a move the flow refuses, a move it allows
    ["mantle.marketing.contact.AudienceImport", "audienceImportId", "AudienceImport", "AisStaged", "AisComplete", "AisApplying"],
    [
        "mantle.marketing.contact.SubscriptionRequest",
        "subscriptionRequestId",
        "SubscriptionRequest",
        "SrsRefused",
        "SrsAccepted",
        null
    ],
    [
        "mantle.marketing.contact.SubscriptionRequest",
        "subscriptionRequestId",
        "SubscriptionRequest",
        "SrsPending",
        "SrsPending",
        "SrsAccepted"
    ],
    [
        "mantle.marketing.automation.AutomationSourceEvent",
        "automationSourceEventId",
        "AutomationSourceEvent",
        "AseAdmitted",
        "AseFiled",
        null
    ],
    [
        "mantle.marketing.automation.AutomationSourceEvent",
        "automationSourceEventId",
        "AutomationSourceEvent",
        "AseFiled",
        "AseBaseline",
        "AseRefused"
    ],
    [
        "mantle.marketing.lead.MarketingLeadCapture",
        "marketingLeadCaptureId",
        "MarketingLeadCapture",
        "MlcHandedOff",
        "MlcPending",
        null
    ],
    [
        "mantle.marketing.lead.MarketingLeadCapture",
        "marketingLeadCaptureId",
        "MarketingLeadCapture",
        "MlcFailed",
        "MlcPending",
        "MlcHandedOff"
    ]
]
// made only: a source event matched when its automation is activated is filed as the baseline and never moves
const madeOnly = ["AseBaseline"]
const attempt = (entity, key, id, statusId) => {
    try {
        run("update#" + entity, {[key]: id, statusId})
        return "moved"
    } catch (error) {
        return String(error.message || error)
    }
}

spec({
    cleanupSpec() {
        system(() => {
            for (const [entity, key] of lifecycles)
                ec.entity
                    .find(entity)
                    .condition(key, "like", prefix + "%")
                    .disableAuthz()
                    .deleteAll()
        })
    }
})

feature("a lifecycle moves only along its flow: the refused move names both statuses, the allowed one is made", {
    when() {
        const results = system(() =>
            lifecycles.map(([entity, key, type, from, refused, allowed], index) => {
                const id = prefix + "_" + index
                make(entity, {[key]: id, statusId: from})
                // a move to the same status is no move; a refusal leaves the row as it was
                const refusal = refused === from ? "moved" : attempt(entity, key, id, refused)
                const after = row(entity, {[key]: id}).statusId
                const moved = allowed ? attempt(entity, key, id, allowed) : null
                return {type, from, refused, refusal, after, moved, final: row(entity, {[key]: id}).statusId, allowed}
            })
        )
        return {results}
    },
    then({results}) {
        results.length == 7
        results
            .filter(r => r.refused !== r.from)
            .every(r => r.refusal.includes("Status change not allowed") && r.after === r.from)
        results.filter(r => r.allowed).every(r => r.moved === "moved" && r.final === r.allowed)
    }
})

feature("every status of the Marketing lifecycles is reached or left by a transition of the Default flow, but one only made", {
    when() {
        const types = system(() =>
            ["AudienceImport", "SubscriptionRequest", "AutomationSourceEvent", "MarketingLeadCapture"].map(statusTypeId => {
                const items = rows("moqui.basic.StatusItem", {statusTypeId}).map(item => item.statusId)
                const moves = rows("moqui.basic.StatusFlowTransition", {statusFlowId: "Default"}).filter(
                    move => items.includes(move.statusId) || items.includes(move.toStatusId)
                )
                const unmoved = items.filter(
                    id => !madeOnly.includes(id) && !moves.some(move => move.statusId === id || move.toStatusId === id)
                )
                return {statusTypeId, count: items.length, unmoved}
            })
        )
        return {types}
    },
    then({types}) {
        types.every(type => type.count >= 3)
        types.map(type => type.statusTypeId + ":" + type.unmoved.join(",")).join(" ") ===
            "AudienceImport: SubscriptionRequest: AutomationSourceEvent: MarketingLeadCapture:"
    }
})
