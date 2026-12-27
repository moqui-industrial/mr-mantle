// A store's markup of its shipping charges (CarrierServices get#ShipLabelMarkup gives its amount and multiplier), for the quotes of an
// order and of a shipment, an order's shipping line and a label's charge.

// The charge with the markup, base + amount + multiplier × base, rounded half up to the digits of its currency (two when none is known).
function markedUp(baseAmount, markupAmount, markupMultiplier, currencyUomId) {
    const base = toDecimal(baseAmount)
    return ec.l10n.roundCurrency(
        base.add(markupAmount ?? 0).add(toDecimal(markupMultiplier ?? 0).multiply(base)),
        currencyUomId || null
    )
}
;({markedUp})
