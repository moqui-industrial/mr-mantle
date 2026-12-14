// The times of a subscription's end (SubscriptionServices): its revoke and destroy steps come a time after its thruDate,
// exact below a day and on the calendar from a day up (a month after January 31 is February 28) in the zone of the
// product's owner organization (TimeZones.js, ec.l10n.addPeriod). An unknown time unit counts in days, as it always did.
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const UNITS = ["TF_ms", "TF_s", "TF_min", "TF_hr", "TF_day", "TF_wk", "TF_mon", "TF_yr"]

// The zone a product's subscriptions count their days in.
function productZone(productId) {
    const product = productId
        ? ec.entity.find("mantle.product.Product").condition("productId", productId).useCache(true).disableAuthz().one()
        : null
    return zones.organizationZone(product?.ownerPartyId || null)
}
// The epoch millis a time (an amount of uomId, days when none or unknown) after a subscription's thruDate.
function after(sub, time, uomId) {
    const unit = UNITS.includes(uomId) ? uomId : "TF_day"
    const amount = Number(time || 0)
    const thru = ec.user.timestampMillis(sub.thruDate)
    if (!amount) return thru
    return ec.user.timestampMillis(zones.plusPeriod(String(thru), amount, unit, productZone(sub.productId)))
}

;({after, productZone})
