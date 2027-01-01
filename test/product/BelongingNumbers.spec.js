// The numbers on a household's boxes and things are its own (mantle/facility/HouseholdResources.js beside and scanned): they take
// none from a business's containers, and a scan at work finds the business's. Run: ./moq test mr-mantle --spec BelongingNumbers
const fixture = ec.resource
    .script("component://mr-mantle/test/product/BelongingFixture.js")
    .belongings({prefix: "HBN", artifact: "mantle.spec.BelongingNumbers", call, login})
const {HOME, BUSINESS, ASSET, BOX} = fixture
const {id, system, make, people, as, must, doing, add, addBox, codeOf} = fixture
const RECORDS = "mantle.product.AssetRecordServices."
const OFFICE = id("OFFICE")
// Bob at work, where he moves stock; isPast: as in a service that reads past the filters
const atWork = (service, parameters, isPast = false) =>
    as("BOB", undefined, () => {
        try {
            const call = ec.service.sync().name(service).parameters(parameters)
            const out = (isPast ? call.disableAuthz() : call).call() || {}
            return ec.message.hasError() ? {error: codeOf(ec.message.getErrorsString().trim())} : out
        } catch (error) {
            return {error: codeOf(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    })
let boxes, lamp

spec({
    setupSpec() {
        people()
        // the household's come first, so that a find which takes the first of a number takes them
        boxes = ["78", "79", "PLATE"].map(boxNumber => addBox("GARAGE", {boxNumber}))
        lamp = add("Lamp", {serialNumber: "SN-5"})
        system(() => {
            make("moqui.security.UserGroup", {userGroupId: id("STOCK"), description: "Who moves stock"})
            for (const userPermissionId of ["STOCK_MOVE", "PRODUCT_CATALOG_VIEW"])
                make("moqui.security.UserGroupPermission", {userGroupId: id("STOCK"), userPermissionId, fromDate: 0})
            make("moqui.security.UserGroupMember", {userGroupId: id("STOCK"), userId: id("BOB"), fromDate: 0})
            make("mantle.facility.FacilityLocation", {facilityId: OFFICE, locationSeqId: "A"})
            make("mantle.facility.FacilityLocation", {facilityId: OFFICE, locationSeqId: "B"})
            for (const [key, serialNumber] of [
                ["C78", null],
                ["C80", "80"]
            ])
                make(BOX, {containerId: id(key), facilityId: OFFICE, locationSeqId: "A", serialNumber: serialNumber || id(key)})
            make(ASSET, {
                ...{assetId: id("PRESS"), assetTypeEnumId: "AstTpEquipment", statusId: "AstInUse", assetName: "Press"},
                ...{ownerPartyId: BUSINESS, facilityId: OFFICE, serialNumber: "SN-5"}
            })
            make("mantle.product.Product", {productId: id("PART"), productName: "Part", productTypeEnumId: "PtAsset"})
            make(ASSET, {
                ...{assetId: id("STOCK"), assetTypeEnumId: "AstTpInventory", statusId: "AstAvailable", productId: id("PART")},
                ...{ownerPartyId: BUSINESS, facilityId: OFFICE, locationSeqId: "A", hasQuantity: "Y"},
                ...{quantityOnHandTotal: 5, availableToPromiseTotal: 5}
            })
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a business numbers a container as a household has numbered a box, and as another of its own it does not", {
    when() {
        const number = serialNumber =>
            atWork(RECORDS + "update#Container", {containerId: id("C78"), serialNumber}).error ||
            fixture.box(id("C78")).serialNumber
        const numbers = ["80", "78"].map(number)
        const moved = atWork("mantle.shipment.WarehouseTaskServices.move#ProductStock", {
            ...{operationKey: id("MOVE"), facilityId: OFFICE, productId: id("PART"), quantity: 2},
            ...{fromLocationSeqId: "A", toLocationSeqId: "B", newContainerSerialNumber: "PLATE"}
        })
        const made = fixture.rows(BOX, {serialNumber: "PLATE", facilityId: OFFICE})
        // and the household takes a number that the business has, but none of its own
        const ours = ["80", "79"].map(
            boxNumber => doing("BOB", "store#Box", {facilityId: id("ATTIC"), boxNumber}).error || "made"
        )
        return {numbers, moved: moved.error || "moved", made: made.length, ours}
    },
    then({numbers, moved, made, ours}) {
        numbers.join() === "SERIAL_DUPLICATE,78"
        moved === "moved"
        made === 1
        ours.join() === "made,NUMBER_TAKEN"
    }
})

feature("a number that is scanned at work is the business's container or thing, also where a service reads past the filters", {
    when() {
        const both = (service, parameters, field) =>
            [false, true].map(isPast => {
                const out = atWork(service, parameters, isPast)
                return out.error || out[field] || null
            })
        const scan = scanLocation =>
            both("mantle.product.AssetServices.check#ScanLocation", {facilityId: OFFICE, scanLocation}, "containerId")
        system(() => call("update#" + BOX, {containerId: id("C78"), serialNumber: "78"}))
        return {
            place: scan("78"),
            general: both("mantle.facility.FacilityServices.get#ScannedIdGeneral", {scanId: "78"}, "containerId"),
            lookup: both("mantle.GeneralServices.lookup#ById", {lookupId: "78"}, "containerId"),
            thing: both("mantle.GeneralServices.lookup#ById", {lookupId: "SN-5"}, "assetId"),
            // one that the household has alone
            none: both("mantle.GeneralServices.lookup#ById", {lookupId: "79"}, "containerId")
        }
    },
    then({place, general, lookup, thing, none}) {
        place == [id("C78"), id("C78")]
        general == place
        lookup == place
        thing.join() === id("PRESS") + "," + id("PRESS")
        none == [null, null]
    }
})
