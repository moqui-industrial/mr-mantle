/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * Every label issued for a package (ShipmentPackageLabel). The package's route segment holds the current outgoing and return
 * label, whichever gateway or service wrote it, and is cleared when a label is refunded and replaced or leaves with its
 * carrier; the label's own row stays, with its file, and says what became of it.
 */
const {find, one, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const files = () => ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
const LABEL = "mantle.shipment.ShipmentPackageLabel",
    SEGMENT = "mantle.shipment.ShipmentRouteSegment",
    PURPOSE = "shipping-label"
const blank = value => value == null || value === ""
const fieldOf = isReturn => name => (isReturn ? "return" + name.charAt(0).toUpperCase() + name.slice(1) : name)
const keyOf = row => ({
    shipmentId: row.shipmentId,
    shipmentPackageSeqId: row.shipmentPackageSeqId,
    shipmentRouteSegmentSeqId: row.shipmentRouteSegmentSeqId
})
const history = (key, isReturn) =>
    Array.from(
        find(LABEL, {...key, isReturnLabel: isReturn ? "Y" : "N"})
            .orderBy("issuedDate,shipmentPackageLabelId")
            .useCache(false)
            .forUpdate(true)
            .list()
    )
// The label a segment holds for one direction, or null: a tracking code recorded by hand is no label.
function held(segment, isReturn) {
    const value = name => segment?.[fieldOf(isReturn)(name)] ?? null
    if (blank(value("gatewayLabelId")) && blank(value("labelUrl")) && value("labelImage") == null) return null
    const amount = isReturn
        ? (segment.returnActualAmount ?? segment.returnEstimatedAmount)
        : (segment.baseAmount ?? segment.actualAmount ?? segment.estimatedAmount)
    return {
        fields: {
            trackingCode: value("trackingCode"),
            trackingUrl: value("trackingUrl"),
            labelUrl: value("labelUrl"),
            labelFileType: value("labelFileType"),
            gatewayLabelId: value("gatewayLabelId"),
            gatewayRateId: value("gatewayRateId"),
            gatewayShipmentId: value("gatewayShipmentId"),
            labelAmount: amount ?? null,
            labelAmountUomId: value("gatewayAmountUomId")
        },
        refundId: isReturn ? null : segment.gatewayRefundId || null,
        refunded: !blank(value("gatewayRefundStatus")),
        issuedDate: value("labelDate") || ec.user.nowTimestamp,
        image: value("labelImage")
    }
}
// By the gateway's id of it, else its tracking code, else where its file is; with nothing to compare, the one held already
function same(row, label) {
    const name = ["gatewayLabelId", "trackingCode", "labelUrl"].find(name => !blank(row[name]) && !blank(label.fields[name]))
    return !name || row[name] === label.fields[name]
}
// The label's file as evidence. A file that cannot be kept is logged: the label was bought and its row stays.
function keepFile(row, image) {
    if (image == null || row.recordContentId) return
    const pdf = !row.labelFileType || /^pdf/i.test(row.labelFileType)
    try {
        row.set(
            "recordContentId",
            files().retain(
                LABEL,
                row.shipmentPackageLabelId,
                {
                    contentTypeEnumId: "SplcntLabel",
                    description: (row.isReturnLabel === "Y" ? "Return label " : "Label ") + (row.trackingCode || row.gatewayLabelId || ""),
                    fileName: "label-" + row.shipmentPackageLabelId + (pdf ? ".pdf" : ".bin")
                },
                image,
                PURPOSE
            )
        ).update()
    } catch (error) {
        ec.logger.error("The file of shipping label " + row.shipmentPackageLabelId + " was not kept: " + error.message)
    }
}
function leave(row) {
    row.set("removedDate", ec.user.nowTimestamp)
    if (row.statusId === "SplIssued") row.set("statusId", "SplSuperseded")
    row.update()
}
// Runs after each write of a package's route segment, under its lock. A label keeps what it was issued with: later writes
// fill in what was missing (a file downloaded later) and its refund.
function track(segment, original, removed = false) {
    for (const isReturn of [false, true]) {
        const label = removed ? null : held(segment, isReturn)
        if (!label && !held(original, isReturn)) continue
        const rows = history(keyOf(segment), isReturn)
        let current = rows.find(row => !row.removedDate)
        if (current && (!label || !same(current, label))) {
            leave(current)
            current = null
        }
        if (!label) continue
        if (!current) {
            const route = one(SEGMENT, {
                shipmentId: segment.shipmentId,
                shipmentRouteSegmentSeqId: segment.shipmentRouteSegmentSeqId
            })
            current = ec.entity.makeValue(LABEL).setAll({
                shipmentPackageLabelId: ec.entity.sequencedIdPrimary(LABEL, 0, 50),
                ...keyOf(segment),
                isReturnLabel: isReturn ? "Y" : "N",
                statusId: "SplIssued",
                issuedDate: label.issuedDate,
                issuedByUserId: ec.user.userId,
                carrierPartyId: route?.carrierPartyId || null,
                shipmentMethodEnumId: route?.shipmentMethodEnumId || null,
                shippingGatewayConfigId: route?.shippingGatewayConfigId || null,
                ...label.fields
            })
            current.create()
            const last = rows[rows.length - 1]
            if (last && !last.replacedByLabelId) last.set("replacedByLabelId", current.shipmentPackageLabelId).update()
        }
        const missing = Object.entries(label.fields).filter(([name, value]) => !blank(value) && blank(current[name]))
        if (label.refundId && label.refundId !== current.gatewayRefundId) missing.push(["gatewayRefundId", label.refundId])
        if (label.refunded && current.statusId === "SplIssued")
            missing.push(["statusId", "SplRefunded"], ["refundedDate", ec.user.nowTimestamp])
        if (missing.length) current.setAll(Object.fromEntries(missing)).update()
        keepFile(current, label.image)
    }
}
// The gateway request that bought the package's current label, as its answer is recorded
function requested(segment, isReturn, shippingGatewayRequestId) {
    const current = history(keyOf(segment), isReturn).find(row => !row.removedDate)
    if (!current || current.shippingGatewayRequestId === shippingGatewayRequestId) return
    const request = one("mantle.shipment.carrier.ShippingGatewayRequest", {shippingGatewayRequestId})
    current
        .setAll({
            shippingGatewayRequestId,
            carrierPartyId: request.carrierPartyId,
            shipmentMethodEnumId: request.shipmentMethodEnumId,
            shippingGatewayConfigId: request.shippingGatewayConfigId
        })
        .update()
}
// Labels are never deleted or given to another package, and a refund or replacement is not undone.
function guard(row, original, deleted) {
    if (deleted) denied("LABEL_KEPT", "An issued shipping label is kept")
    if (!original) return
    const fixed = ["shipmentId", "shipmentPackageSeqId", "shipmentRouteSegmentSeqId", "isReturnLabel", "gatewayLabelId", "trackingCode"]
    if (
        fixed.some(name => !blank(original[name]) && original[name] !== row[name]) ||
        (original.recordContentId && original.recordContentId !== row.recordContentId)
    )
        denied("LABEL_KEPT", "An issued shipping label is not changed")
}
// The labels of a shipment, the latest first, for a caller that has checked the shipment
function labels(shipmentId, shipmentPackageSeqId = null) {
    const query = find(LABEL, {shipmentId, ...(shipmentPackageSeqId ? {shipmentPackageSeqId} : {})})
    return Array.from(query.orderBy("shipmentPackageSeqId,isReturnLabel,-issuedDate,-shipmentPackageLabelId").list())
}
function bytes(shipmentId, shipmentPackageLabelId) {
    const row = one(LABEL, {shipmentPackageLabelId})
    if (!row || row.shipmentId !== shipmentId || !row.recordContentId) denied("NO_LABEL", "The label's file is not available")
    return files().bytes(LABEL, shipmentPackageLabelId, row.recordContentId, PURPOSE)
}
;({track, requested, guard, labels, bytes})
