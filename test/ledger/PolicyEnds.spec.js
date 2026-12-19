// The end of a dated row (M4, plans/archive/Data-Model-Review.md): EntityLib.endRow, which the older writers use (price lists, price
// rules and prices, BOM lines, standard costs, inspection items, store feeds, work center rates, capacities and alternates),
// writes thruDate with the end's reason on that field's audit row and leaves the row's changeReason, the reason it started for.
// Run: ./moq test mr-mantle --spec PolicyEnds
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const LIST = "mantle.product.ProductPriceList"
const audit = (priceListId, changedFieldName) =>
    Array.from(
        ec.entity
            .find("moqui.entity.EntityAuditLog")
            .condition({changedEntityName: LIST, changedFieldName, pkPrimaryValue: priceListId})
            .orderBy("changedDate")
            .disableAuthz()
            .list()
    )
function listEnded(priceListId, reason) {
    ec.service
        .sync()
        .name("create#" + LIST)
        .parameters({
            productPriceListId: priceListId,
            listName: "Policy end " + priceListId,
            fromDate: 0,
            changeReason: "Started for the spring prices"
        })
        .disableAuthz()
        .call()
    // This standalone library test has no writer service above the fixture write.
    const alreadyDisabled = ec.artifactExecution.disableAuthz()
    try {
        lib.endRow(LIST, {productPriceListId: priceListId}, ec.user.nowTimestamp, reason)
    } finally {
        if (!alreadyDisabled) ec.artifactExecution.enableAuthz()
    }
    const row = ec.entity.find(LIST).condition({productPriceListId: priceListId}).useCache(false).disableAuthz().one()
    return {
        changeReason: row.changeReason,
        ended: row.thruDate != null,
        endReasons: audit(priceListId, "thruDate").map(r => r.changeReason)
    }
}

spec({
    setupSpec() {
        login("john.doe")
    }
})

feature("an ended row keeps its starting reason and the end's reason is its thruDate's audit row", {
    when() {
        return {given: listEnded("PEND_GIVEN", "Replaced by the summer list"), blank: listEnded("PEND_BLANK", "  ")}
    },
    then({given, blank}) {
        given.ended && given.changeReason == "Started for the spring prices"
        given.endReasons == ["Replaced by the summer list"]
        // a blank reason records none, and still leaves the starting reason
        blank.ended && blank.changeReason == "Started for the spring prices"
        blank.endReasons == [null]
    }
})
