// Lookup and report services: lookup by id, filtered search, feature interactions, measurement units, projected
// inventory, price history and budget item details. New spec, no Groovy original.
const effectiveTime = Date.now()
let featureAId, featureBId, featureCId

spec({
    stepwise: true,
    tempSequences: { start: 59300, banks: { "mantle.product.feature.ProductFeature": 10 } },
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

feature("lookup by an id finds the record of each kind", {
    when() {
        const none = call("mantle.GeneralServices.lookup#ById", {})
        const party = call("mantle.GeneralServices.lookup#ById", { lookupId: "ORG_ZIZI_RETAIL" })
        const product = call("mantle.GeneralServices.lookup#ById", { lookupId: "DEMO_1_1" })
        const facility = call("mantle.GeneralServices.lookup#ById", { lookupId: "ZIRET_WH" })
        const unknown = call("mantle.GeneralServices.lookup#ById", { lookupId: "NO-SUCH-ID-ANYWHERE" })
        // SEC-BAP-115: an identification number names no party
        call("create#mantle.party.PartyIdentification", { partyId: "ORG_ZIZI_RETAIL", partyIdTypeEnumId: "PtidPassport", idValue: "LOOKUP-PASS-98-7654321" })
        const identification = call("mantle.GeneralServices.lookup#ById", { lookupId: "LOOKUP-PASS-98-7654321" })
        ec.entity.find("mantle.party.PartyIdentification").condition({ partyId: "ORG_ZIZI_RETAIL", partyIdTypeEnumId: "PtidPassport" }).deleteAll()
        return { none, party, product, facility, unknown, identification }
    },
    then({ none, party, product, facility, unknown, identification }) {
        identification.partyId == null
        none.partyId == null
        party.partyId == "ORG_ZIZI_RETAIL"
        party.party.partyId == "ORG_ZIZI_RETAIL"
        product.productId == "DEMO_1_1"
        facility.facilityId == "ZIRET_WH"
        unknown.partyId == null
        unknown.productId == null
        unknown.facilityId == null
    },
})

feature('v5.0.0-15.3.1: the REST lookup answers the fields that name a record, never its whole row', {
    when() {
        const badge = { partyId: 'ORG_ZIZI_RETAIL', serialNumber: 'LOOKUP-BADGE-98', storedValue: 'LOOKUP-STORED-98' }
        const { partyBadgeId } = call('create#mantle.party.PartyBadge', badge)
        const kinds = [
            'asset',
            'communicationEvent',
            'container',
            'facility',
            'invoice',
            'orderHeader',
            'returnHeader',
            'party',
            'partyBadge',
            'payment',
            'product',
            'request',
            'shipment',
            'workEffort',
            'acctgTrans',
        ]
        const read = (service, lookupId) => {
            const out = call('mantle.GeneralServices.' + service, { lookupId })
            const rows = kinds.filter((kind) => out[kind] != null)
            return {
                ids: Object.keys(out)
                    .filter((name) => /Id$/.test(name) && out[name])
                    .sort()
                    .join(','),
                rows: rows.join(','),
                fields: rows.map((kind) => Object.keys(out[kind].getMap?.() ?? out[kind]).length),
                out,
            }
        }
        try {
            return {
                names: ['ORG_ZIZI_RETAIL', 'DEMO_1_1', 'ZIRET_WH', partyBadgeId].map((id) => ({
                    named: read('lookup#RecordNames', id),
                    whole: read('lookup#ById', id),
                })),
            }
        } finally {
            ec.entity.find('mantle.party.PartyBadge').condition({ partyBadgeId }).deleteAll()
        }
    },
    then({ names }) {
        const [party, product, facility, badge] = names.map((one) => one.named.out)
        party.party.organizationName == 'Biziwork Retail & Wholesale'
        product.product.productName != null && product.productList[0].productId == 'DEMO_1_1'
        facility.facility.facilityName != null
        badge.partyBadge == { partyBadgeId: badge.partyBadgeId, partyId: 'ORG_ZIZI_RETAIL' }
        // the control: the screens' lookup finds the same records, and answers more of each
        names.every(({ named, whole }) => named.ids == whole.ids && named.rows == whole.rows && named.rows != '')
        names.every(({ named, whole }) => named.fields.every((count, index) => count < whole.fields[index]))
    },
})

feature("filtered search over the mantle index", {
    when() {
        const out = call("mantle.GeneralServices.search#MantleFiltered", { indexName: "mantle", queryString: "Biziwork", documentType: "MantleParty" })
        const general = call("mantle.GeneralServices.search#MantleFiltered", { indexName: "mantle", queryString: "DEMO" })
        return { out, general }
    },
    then({ out, general }) {
        out != null
        general != null
    },
})

feature("compatible product features, found by the interaction or all of a type", {
    when() {
        const type = "PftColor"
        featureAId = call("create#mantle.product.feature.ProductFeature", { productFeatureTypeEnumId: type, description: "Interact Red" }).productFeatureId
        featureBId = call("create#mantle.product.feature.ProductFeature", { productFeatureTypeEnumId: "PftSize", description: "Interact Large" }).productFeatureId
        featureCId = call("create#mantle.product.feature.ProductFeature", { productFeatureTypeEnumId: "PftSize", description: "Interact Small" }).productFeatureId
        call("create#mantle.product.feature.ProductFeatureIactn", { productFeatureId: featureAId, toProductFeatureId: featureBId, iactnTypeEnumId: "PfitCompatible" })
        const forward = call("mantle.product.ProductServices.get#FeatureByIactnOrAll", { productFeatureId: featureAId, productFeatureTypeEnumId: "PftSize" })
        const reverse = call("mantle.product.ProductServices.get#FeatureByIactnOrAll", { productFeatureId: featureBId, findByTo: true, productFeatureTypeEnumId: "PftColor" })
        const wrongType = call("mantle.product.ProductServices.get#FeatureByIactnOrAll", { productFeatureId: featureAId, productFeatureTypeEnumId: "PftColor" })
        return { forward, reverse, wrongType }
    },
    then({ forward, reverse, wrongType }) {
        forward.resultList.length == 1
        forward.resultList[0].productFeatureId == featureBId
        reverse.resultList.length == 1
        reverse.resultList[0].productFeatureId == featureAId
        // none of the color type is compatible with it, so all the colors come back
        wrongType.resultList.some(f => f.productFeatureId == featureAId)
    },
})

feature("measurement units for a measurement type", {
    when() {
        const types = Array.from(ec.entity.find("mantle.work.measurement.MeasurementType").list())
        const out = call("mantle.work.MeasurementServices.get#MeasurementUomsByMeasurementType", { measurementTypeId: types.length ? types[0].measurementTypeId : "NONE" })
        return { count: types.length, out }
    },
    then({ out }) {
        out.resultList.length >= 1
        out.resultList[0].value != null
        out.resultList[0].label != null
    },
})

feature("projected inventory and price history", {
    when() {
        const projected = call("mantle.product.InventoryReportServices.get#InventoryProjectedInfo", { productIdList: ["DEMO_1_1", "DEMO_2_1"], facilityId: "ZIRET_WH" })
        const history = call("mantle.product.InventoryReportServices.get#PriceHistoryInfo", { productIdList: ["DEMO_1_1"], fromDate: effectiveTime - 365 * 86400000 })
        return { projected, history }
    },
    then({ projected, history }) {
        projected.infoByProductId != null
        history.infoByProductId != null
    },
})
