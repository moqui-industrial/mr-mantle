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

// Adds the store's markup to an order's shipping quote (its carrierPartyId, shipmentMethodEnumId, shippingTotal and, when the
// gateway names one, currency), when the store marks up its orders' shipping: the quote is then what the order is charged.
function markUpQuote(quote, productStore, orderCurrencyUomId) {
    if (productStore?.markupOrderShipLabels !== "Y" && ec.user.getPreference("AllStoresMarkupLabelOrder") !== "true") return quote
    if (quote.shippingTotal == null || toDecimal(quote.shippingTotal).isZero()) return quote
    const markup = ec.service.sync().name("mantle.shipment.CarrierServices.get#ShipLabelMarkup").parameters({
        productStoreId: productStore.productStoreId,
        carrierPartyId: quote.carrierPartyId,
        shipmentMethodEnumId: quote.shipmentMethodEnumId
    }).call()
    const amount = toDecimal(markup?.markupAmount ?? 0),
        multiplier = toDecimal(markup?.markupMultiplier ?? 0)
    if (!amount.isZero() || !multiplier.isZero())
        quote.shippingTotal = markedUp(quote.shippingTotal, amount, multiplier, quote.currency || orderCurrencyUomId)
    return quote
}
;({markedUp, markUpQuote})
