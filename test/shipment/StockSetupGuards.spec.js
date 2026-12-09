// The warehouse setup writes of mr-marble's MR Upgrade, round 2 (plan/MR-Upgrade.md §11 Stock and shipping): a picklist's
// status changes through change#ShipmentLoadStatus (SHIPMENT_LOAD_EDIT, the facility scope, the status flow, its revision);
// a location, a box type and a carrier's method are changed at the version the caller read (STALE_REVISION), a box type
// keeps its code, gross weight and capacity. Spec-local organizations, facilities and users.
// Run: ./moq test mr-mantle --spec StockSetupGuards
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
let f, other, loader, plain, otherLoader, editor
const one = (entity, key) => settle().lib.one(entity, key)
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settle().fixtures("SPEC_SSG")
        other = settle().fixtures("SPEC_SSG_B")
        for (const [facilityId, org] of [
            ["SPEC_SSG_WH", f.org],
            ["SPEC_SSG_WH_B", other.org]
        ])
            settle().call("create#mantle.facility.Facility", {facilityId, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: org})
        settle().call("create#mantle.party.Party", {partyId: "SPEC_SSG_CARRIER", partyTypeEnumId: "PtyOrganization"})
        settle().call("create#mantle.party.PartyRole", {partyId: "SPEC_SSG_CARRIER", roleTypeId: "Carrier"})
        loader = settle().user(f, "LOAD", ["SHIPMENT_LOAD_EDIT"])
        plain = settle().user(f, "PLAIN", ["SHIPMENT_PICK"])
        otherLoader = settle().user(other, "LOAD", ["SHIPMENT_LOAD_EDIT"])
        editor = settle().user(f, "EDIT", ["FACILITY_EDIT", "SHIPPING_CARRIER_EDIT"])
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a picklist's status changes along its flow by a load editor of its facility, at its revision", {
    when() {
        const W = "mantle.work.ShipmentWorkServices."
        login(loader)
        const {workEffortId} = settle().call(W + "store#ShipmentLoad", {
            facilityId: "SPEC_SSG_WH",
            workEffortName: "Spec picklist"
        })
        const stamp = () => one("mantle.work.effort.WorkEffort", {workEffortId}).lastUpdatedStamp
        const status = (statusId, extra = {}) => Object.assign({workEffortId, statusId, lastUpdatedStamp: stamp()}, extra)
        const stale = settle().rejected(
            W + "change#ShipmentLoadStatus",
            status("WeApproved", {lastUpdatedStamp: Number(stamp()) - 1000})
        )
        const flow = settle().rejected(W + "change#ShipmentLoadStatus", status("WeClosed"))
        login(plain)
        const plainRefused = settle().rejected(W + "change#ShipmentLoadStatus", status("WeApproved"))
        login(otherLoader)
        const otherOrg = settle().rejected(W + "change#ShipmentLoadStatus", status("WeApproved"))
        login(loader)
        settle().call(W + "change#ShipmentLoadStatus", status("WeApproved"))
        login("john.doe")
        return {stale, flow, plainRefused, otherOrg, load: one("mantle.work.effort.WorkEffort", {workEffortId})}
    },
    then({stale, flow, plainRefused, otherOrg, load}) {
        stale.includes("STALE_REVISION")
        flow.includes("STATUS_FLOW")
        plainRefused.includes("PERMISSION_DENIED")
        otherOrg.includes("RECORD_UNAVAILABLE")
        load.statusId == "WeApproved"
    }
})

feature("a location, a box type and a carrier's method change at the version the caller read", {
    when() {
        login(editor)
        settle().call("mantle.facility.FacilityServices.store#FacilityLocation", {
            facilityId: "SPEC_SSG_WH",
            locationSeqId: "SSG-A1",
            isNew: true,
            description: "Spec bin"
        })
        const location = () => one("mantle.facility.FacilityLocation", {facilityId: "SPEC_SSG_WH", locationSeqId: "SSG-A1"})
        const staleLocation = settle().rejected("mantle.facility.FacilityServices.store#FacilityLocation", {
            facilityId: "SPEC_SSG_WH",
            locationSeqId: "SSG-A1",
            description: "Stale",
            lastUpdatedStamp: Number(location().lastUpdatedStamp) - 1000
        })
        const B = "mantle.shipment.PackagingServices.store#ShipmentBoxType"
        const {shipmentBoxTypeId} = settle().call(B, {
            description: "Spec carton",
            pseudoId: "SPEC-CARTON",
            gatewayBoxId: "spec_box",
            defaultGrossWeight: 2,
            boxCapacity: 10,
            isNew: "Y"
        })
        const box = () => one("mantle.shipment.ShipmentBoxType", {shipmentBoxTypeId})
        const staleBox = settle().rejected(B, {
            shipmentBoxTypeId,
            description: "Stale",
            lastUpdatedStamp: Number(box().lastUpdatedStamp) - 1000
        })
        settle().call(B, {shipmentBoxTypeId, description: "Spec carton large", lastUpdatedStamp: box().lastUpdatedStamp})
        const C = "mantle.shipment.carrier.CarrierSetupServices.store#CarrierShipmentMethod"
        const method = {carrierPartyId: "SPEC_SSG_CARRIER", shipmentMethodEnumId: "ShMthGround"}
        settle().call(C, Object.assign({description: "Spec ground"}, method))
        const row = () => one("mantle.shipment.carrier.CarrierShipmentMethod", method)
        const staleMethod = settle().rejected(
            C,
            Object.assign({description: "Stale", lastUpdatedStamp: Number(row().lastUpdatedStamp) - 1000}, method)
        )
        settle().call(C, Object.assign({remove: "Y"}, method))
        login("john.doe")
        return {staleLocation, staleBox, staleMethod, location: location(), box: box()}
    },
    then({staleLocation, staleBox, staleMethod, location, box}) {
        staleLocation.includes("STALE_REVISION") && location.description == "Spec bin"
        staleBox.includes("STALE_REVISION") && staleMethod.includes("STALE_REVISION")
        box.description == "Spec carton large" && box.pseudoId == "SPEC-CARTON" && box.gatewayBoxId == "spec_box"
        box.defaultGrossWeight == 2 && box.boxCapacity == 10
    }
})
