// A thing that was added by mistake is taken back, and a chore for a thing (mantle.product.BelongingServices delete#Belonging, mantle.work.ChoreServices; mr-home
// plan/design-home-auto.md §6.5 AddBelonging, §4.8). Run: ./moq test mr-mantle --spec BelongingTakenBack
const fixture = ec.resource
    .script("component://mr-mantle/test/product/BelongingFixture.js")
    .belongings({prefix: "HBT", artifact: "mantle.spec.BelongingTakenBack", call, login})
const {HOME, ASSET} = fixture
const {id, system, make, people, rows, session, doing, must, add, addBox, thing, as, allow, codeOf, list} = fixture
// a picture of one dot
const DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
const pixel = Array.from(StringUtilities.base64Decode(DOT), byte => String.fromCharCode(byte & 255)).join("")
const takeBack = (name, assetId, household) => doing(name, "delete#Belonging", {assetId}, household).error || "gone"
const chores = (name, service, parameters) =>
    as(name, HOME, () => {
        try {
            const out =
                ec.service
                    .sync()
                    .name("mantle.work.ChoreServices." + service)
                    .parameters(parameters)
                    .call() || {}
            return ec.message.hasError() ? {error: codeOf(ec.message.getErrorsString().trim())} : out
        } catch (error) {
            return {error: codeOf(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    })

spec({
    setupSpec() {
        people()
        system(() => {
            for (const name of ["BOB", "LEE"]) allow(name, HOME, "CHORE_EDIT")
            const flour = {assetId: id("FLOUR"), assetTypeEnumId: "AstTpInventory", statusId: "AstAvailable", assetName: "Flour"}
            make(ASSET, {...flour, ownerPartyId: HOME, hasQuantity: "Y"})
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("who added a thing by mistake takes it back within a day, with its photo, while nothing is about it; until then it is found by its code and its photo is shown to who sees it", {
    when() {
        const photoFile = uploadedFile("drill.png", pixel, "image/png", true)
        const drill = add("Drill", {whosePartyId: id("SAM"), shopBarcode: "4006381333931", photoFile})
        const [mine, hers] = ["BOB", "CAROL"].map(name => list(name, {isAddedByMe: "Y"}))
        const scanned = ["4006381333931", "400638133393", drill].map(code => list("SAM", {code}))
        const photoOf = (name, more = {}) => {
            const {photoLocation, error} = doing(name, "get#BelongingPhoto", {assetId: drill, ...more})
            return (
                error || (photoLocation ? system(() => ec.resource.getLocationReference(photoLocation).getExists()) : "none")
            )
        }
        const photos = [photoOf("SAM"), photoOf("LEE"), photoOf("SAM", {recordContentId: "NONE"})]
        const listed = Array.from(doing("SAM", "get#Belonging", {assetId: drill}).photoList).length
        const files = () => rows("mantle.record.RecordContent", {recordEntityName: ASSET, recordId: drill})
        const [photo] = files()
        const others = ["CAROL", "SAM", "LEE", "DAN", "FINN"].map(name =>
            takeBack(name, drill, name === "FINN" ? fixture.OTHER : HOME)
        )
        const first = [takeBack("BOB", drill), thing(drill) || null, files().length, takeBack("BOB", drill)]
        const isThere = system(() => ec.resource.getLocationReference(photo.contentLocation).getExists())
        // one that something is about, and one of yesterday but one
        const bench = add("Bench")
        const vice = add("Vice", {parentAssetId: bench})
        const old = add("Ladder")
        // the log is not to be changed but by a statement
        ec.entity.runSqlStatement(
            "transactional",
            `UPDATE entity_audit_log SET changed_date = changed_date - interval '2 days' WHERE pk_primary_value = '${old}'`,
            1
        )
        return {
            mine,
            hers,
            scanned,
            photos,
            listed,
            others,
            first,
            isThere,
            kept: [bench, old].map(assetId => takeBack("BOB", assetId)),
            part: takeBack("BOB", vice)
        }
    },
    then({mine, hers, scanned, photos, listed, others, first, isThere, kept, part}) {
        ;[mine, hers].join("|") === "Drill|"
        scanned.join("|") === "Drill||Drill"
        photos == [true, "PERMISSION_DENIED", "none"]
        listed === 1
        others.join() === "NOT_TAKEN_BACK,PERMISSION_DENIED,PERMISSION_DENIED,RECORD_UNAVAILABLE,RECORD_UNAVAILABLE"
        first == ["gone", null, 0, "RECORD_UNAVAILABLE"]
        isThere === false
        kept.join() === "BELONGING_IN_USE,NOT_TAKEN_BACK"
        part === "gone"
    }
})

feature("a chore is for a thing that the household has, no stock and nothing it gave away, and is found by the thing for who sees it", {
    when() {
        const [mower, sold] = [add("Mower"), add("Sled")]
        const store = (name, parameters) => chores(name, "store#Chore", {scheduleEnumId: "ChsWhenever", ...parameters})
        const made = store("BOB", {choreName: "Sharpen it", assetId: mower})
        const wax = store("BOB", {choreName: "Wax it", assetId: sold})
        doing("BOB", "retire#Belonging", {assetId: sold, endReasonEnumId: "AerSold"})
        const of = name => {
            const {error, choreList} = chores(name, "find#Chores", {assetId: mower})
            return error || Array.from(choreList, row => row.choreName).join()
        }
        return {
            made: made.error || null,
            refused: [id("FLOUR"), sold].map(assetId => store("BOB", {choreName: "Look at it", assetId}).error),
            // one that had it before keeps it
            kept:
                store("BOB", {choreId: wax.choreId, expectedRevision: 1, choreName: "Wax the sled", assetId: sold}).error ||
                null,
            of: ["BOB", "LEE"].map(of),
            inUse: takeBack("BOB", mower),
            left: list("BOB")
        }
    },
    then({made, refused, kept, of, inUse, left}) {
        made === null
        refused.join() === "RECORD_UNAVAILABLE,RECORD_UNAVAILABLE"
        kept === null
        of.join() === "Sharpen it,PERMISSION_DENIED"
        inUse === "BELONGING_IN_USE"
        left === "Bench,Ladder,Mower"
    }
})

feature("what somebody else has changed or added a file to is not taken back, and who adds it once more is told of that; that its box was moved is no change of it", {
    when() {
        const revision = (name, assetId) => doing(name, "get#Belonging", {assetId}).belonging.revision
        const change = (name, assetId, more) => must(doing(name, "store#Belonging", {assetId, expectedRevision: revision(name, assetId), ...more}))
        const made = (operationKey, more = {}) => add(operationKey, {operationKey, ...more})
        const again = operationKey => doing("BOB", "store#Belonging", {assetName: operationKey, operationKey}).isChangedByOthers
        const ends = operationKey => [again(operationKey), takeBack("BOB", thingOf(operationKey))].join()
        const thingOf = operationKey => rows(ASSET, {ownerPartyId: HOME, operationKey})[0].assetId
        // every field that the service writes, each put into a thing that has a name alone: one that the service gets later is asked for here
        const facilityId = id("GARAGE")
        system(() => make("mantle.facility.FacilityLocation", {facilityId, locationSeqId: "01"}))
        const price = {acquireCost: "12.50", acquireCostUomId: "USD"}
        const changes = {
            ...{assetName: {assetName: "Hers"}, classEnumId: {classEnumId: "AsClsTool"}, whosePartyId: {whosePartyId: id("SAM")}},
            ...{operatorPartyId: {operatorPartyId: id("SAM")}, meterUomId: {meterUomId: "LEN_km"}},
            ...{facilityId: {facilityId}, locationSeqId: {facilityId, locationSeqId: "01"}},
            ...{containerId: {containerId: addBox("GARAGE", {boxName: "Chest"})}, parentAssetId: {parentAssetId: add("Whole")}},
            ...{itemCount: {itemCount: 6}, modelYear: {modelYear: 2020}, acquireCost: price, acquireCostUomId: price},
            ...{acquiredDate: {acquiredDate: "2024-03-05"}, warrantyThruDate: {warrantyThruDate: "2099-03-05"}, warrantyForLife: {warrantyForLife: "Y"}},
            ...Object.fromEntries(
                ["manufacturerName", "modelName", "serialNumber", "shopBarcode", "licensePlate", "vin", "acquiredFromName", "comments"].map(name => [name, {[name]: "A1"}])
            )
        }
        const xml = ec.resource.getLocationText("component://mr-mantle/service/mantle/product/BelongingServices.xml", false)
        const taken = /<service verb="store" noun="Belonging">[^]*?<in-parameters>([^]*?)<\/in-parameters>/.exec(xml)[1]
        // which one it is, and what is refused
        const others = ["assetId", "operationKey", "organizationPartyId", "expectedRevision", "photoFile", "assetTypeEnumId", "hasQuantity"]
        const never = ["depreciationTypeEnumId", "taxDepreciationTypeEnumId", "depreciation", "salvageValue"]
        const missing = Array.from(taken.matchAll(/<parameter name="(\w+)"/g), ([, name]) => name).filter(
            name => !changes[name] && !others.includes(name) && !never.includes(name)
        )
        // each person signed in once for all that they do
        const each = (name, action) => session(name, () => Object.keys(changes).map(action))
        each("BOB", field => [made("C" + field), made("B" + field)])
        each("CAROL", field => change("CAROL", thingOf("C" + field), changes[field]))
        each("BOB", field => change("BOB", thingOf("B" + field), changes[field]))
        const [hers, mine] = ["C", "B"].map(key => each("BOB", field => field + "," + ends(key + field)))
        change("CAROL", made("FILE"), {})
        const file = {contentTypeEnumId: "AcntPhoto", contentFile: uploadedFile("hers.png", pixel, "image/png", true)}
        as("CAROL", HOME, () =>
            ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js").create(ASSET, thingOf("FILE"), file)
        )
        const withFile = ends("FILE")
        const files = rows("mantle.record.RecordContent", {recordEntityName: ASSET, recordId: thingOf("FILE")}).length
        const containerId = addBox("GARAGE", {boxName: "Crate"})
        made("BOXED", {containerId})
        must(doing("CAROL", "move#Belongings", {containerIdList: [containerId], facilityId: id("ATTIC")}))
        return {missing, fields: Object.keys(changes).length, hers, mine, withFile, files, boxed: ends("BOXED")}
    },
    then({missing, fields, hers, mine, withFile, files, boxed}) {
        missing == []
        fields === 24
        hers.filter(text => !text.endsWith(",true,BELONGING_IN_USE")) == []
        mine.filter(text => !text.endsWith(",false,gone")) == []
        withFile == "false,BELONGING_IN_USE"
        files == 1
        boxed == "false,gone"
    }
})
