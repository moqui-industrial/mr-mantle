// A vehicle of a household (mantle.product.BelongingServices; mr-home plan/design-home-auto.md §7.1): its plate and its vehicle number,
// by which it is found, who drives it and that this ends as they leave, and what its history tells of readings, papers and fuel.
// Who may: VehicleAccess.spec. Run: ./moq test mr-mantle --spec BelongingVehicles
const fixture = ec.resource
    .script("component://mr-mantle/test/product/VehicleFixture.js")
    .vehicles({prefix: "HVB", artifact: "mantle.spec.BelongingVehicles", call, login})
const {HOME, OTHER, ASSET, ASSIGNMENT} = fixture
const {id, system, rows, doing, must, add, thing, revision, day, setUp, car, get, reading, fill, paper, list} = fixture
const store = (assetId, more, name = "BOB") =>
    doing(name, "store#Belonging", {assetId, expectedRevision: revision(thing(assetId)), ...more})
const search = (name, text) =>
    doing(name, "search#Belongings", {text})
        .foundList?.map(row => row.name)
        .join()
const driverOf = assetId => get("SAM", assetId).operatorName
const Leaving = () => ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdLeaving.js")
let family

spec({
    setupSpec() {
        setUp()
        family = car("Family car", {licensePlate: "ABC 1234", vin: "1HGCM82633A004352", operatorPartyId: id("CAROL")})
        car("Their car", {licensePlate: "ABC 9999"}, "FINN", OTHER)
        add("Desk lamp", {shopBarcode: "ABC 1"})
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a vehicle has its plate, its number and who drives it, and is found by the first two", {
    when() {
        const {licensePlate, vin, operatorName, isVehicle} = get("SAM", family)
        const lamp = get("SAM", rows(ASSET, {assetName: "Desk lamp", ownerPartyId: HOME})[0].assetId)
        return {
            has: {licensePlate, vin, operatorName, isVehicle},
            lamp: [lamp.isVehicle, lamp.licensePlate, lamp.operatorName, lamp.meterList.length],
            // each has a page of its kind to open
            kinds: ["Family car", "Desk lamp"].map(text => doing("SAM", "search#Belongings", {text}).foundList[0].isVehicle),
            // the other household's car has a plate like it; a barcode is asked for whole and in the list alone
            words: ["abc 1234", "abc", "2633A", "ABC 9999", "ABC 1"].map(text => search("SAM", text)),
            listed: [{text: "bc 12"}, {code: "1hgcm82633a004352"}, {text: "ABC 1"}, {isVehicle: "Y"}].map(parameters =>
                list("SAM", parameters)
            )
        }
    },
    then({has, lamp, kinds, words, listed}) {
        kinds == [true, false]
        has == {licensePlate: "ABC 1234", vin: "1HGCM82633A004352", operatorName: "CAROL Household mode", isVehicle: true}
        lamp == [false, null, null, 0]
        words == ["Family car", "Family car", "Family car", "", "Family car"]
        listed == ["Family car", "Family car", "Desk lamp,Family car", "Family car"]
    }
})

feature("a change of the plate alone is one of the thing: the log has it, and a form that was open before is refused", {
    when() {
        const assetId = car("Plates", {licensePlate: "OLD"})
        const read = revision(thing(assetId))
        store(assetId, {licensePlate: "<b>NEW</b>"})
        const stale = doing("CAROL", "store#Belonging", {assetId, expectedRevision: read, licensePlate: "OLD"}).error
        const logged = rows("moqui.entity.EntityAuditLog", {
            changedEntityName: ASSET,
            pkPrimaryValue: assetId,
            changedFieldName: "licensePlate"
        })
        const {licensePlate} = get("SAM", assetId)
        const long = store(assetId, {vin: "1".repeat(101)}).error
        store(assetId, {licensePlate: ""})
        return {stale, logged: logged.map(row => row.newValueText), licensePlate, long, none: get("SAM", assetId).licensePlate}
    },
    then({stale, logged, licensePlate, long, none}) {
        stale == "REVISION_CHANGED"
        logged == ["<b>NEW</b>"]
        licensePlate == "<b>NEW</b>"
        long == "TEXT_TOO_LONG"
        none == null
    }
})

feature("who drives is one of the household, one at a time, and no longer once they left or are a guest", {
    when() {
        const assetId = car("Driven", {operatorPartyId: id("SAM"), whosePartyId: id("PAT")})
        const refused = ["DAN", "NED", "FINN", "SHARED"].map(name => store(assetId, {operatorPartyId: id(name)}).error)
        const first = driverOf(assetId)
        store(assetId, {operatorPartyId: id("PAT")})
        const second = driverOf(assetId)
        const ended = rows(ASSIGNMENT, {assetId, partyId: id("SAM")}).filter(row => row.thruDate).length
        const theirs = add("Carol drives there", {classEnumId: "AsClsTruck", operatorPartyId: id("CAROL")}, "CAROL", OTHER)
        system(() => {
            Leaving().endDriving(HOME, id("PAT"))
            Leaving().endDriving(HOME, id("CAROL"))
        })
        const open = rows(ASSIGNMENT, {assetId}).filter(row => !row.thruDate || Number(row.thruDate) > Date.now())
        const there = doing("FINN", "get#Belonging", {assetId: theirs}, OTHER).belonging.operatorName
        store(assetId, {operatorPartyId: id("SAM")})
        system(() => Leaving().handThings(HOME, id("SAM"), id("LEE")))
        return {
            refused,
            first,
            second,
            ended,
            left: open.map(row => [row.partyId, row.roleTypeId].join()),
            there,
            passed: driverOf(assetId)
        }
    },
    then({refused, first, second, ended, left, there, passed}) {
        refused == ["PARTY_UNAVAILABLE", "PARTY_UNAVAILABLE", "PARTY_UNAVAILABLE", "PARTY_UNAVAILABLE"]
        first == "SAM Household mode"
        second == "PAT Household mode"
        ended == 1
        // what was theirs stays so
        left == [id("PAT") + ",Owner"]
        there == "CAROL Household mode"
        passed == "LEE Household mode"
    }
})

feature("who leaves the household drives its vehicles no more", {
    when() {
        const assetId = car("Left behind", {operatorPartyId: id("LEE"), whosePartyId: id("LEE")})
        const before = driverOf(assetId)
        const read = revision(thing(assetId))
        const left = fixture.as("LEE", HOME, () => {
            try {
                ec.service
                    .sync()
                    .name("mantle.party.HouseholdServices.end#Member")
                    .parameters({organizationPartyId: HOME, householdMemberId: id("LEE") + "_" + HOME})
                    .call()
                return ec.message.getErrorsString().trim()
            } catch (error) {
                return String(error.message)
            } finally {
                ec.message.clearErrors()
            }
        })
        const open = rows(ASSIGNMENT, {assetId})
            .filter(row => !row.thruDate)
            .map(row => row.roleTypeId)
            .join()
        const stale = doing("BOB", "store#Belonging", {assetId, expectedRevision: read, operatorPartyId: id("LEE")}).error
        return {before, left, after: driverOf(assetId), open, stale}
    },
    then({before, left, after, open, stale}) {
        stale == "REVISION_CHANGED"
        left == ""
        before == "LEE Household mode"
        after == null
        open == "Owner"
    }
})

feature("its history has its readings, papers and fuel, a reading that was taken with fuel once, page after page", {
    when() {
        const assetId = car("History", {meterUomId: "LEN_mi"})
        must(reading(assetId, 1000, -40))
        must(fill(assetId, {entryDay: day(-30), quantity: "10", meterValue: "1300"}))
        must(fill(assetId, {entryDay: day(-20), quantity: "5", isFull: "N"}))
        must(paper(assetId, {registrationNumber: "P-1", thruDay: day(20), providerPartyId: id("SHARED")}))
        const all = name => {
            const found = []
            let cursor = null
            do {
                const out = must(doing(name, "get#AssetHistory", {assetId, pageSize: 1, cursor}))
                found.push(...out.historyList)
                cursor = out.nextCursor
            } while (cursor)
            return found
        }
        const mine = all("SAM")
        const short = mine.map(row =>
            [row.kind, row.meterValue ?? row.registrationNumber ?? "-", row.meterUomId ?? row.providerName ?? "-"].join(" ")
        )
        const atOnce = must(doing("SAM", "get#AssetHistory", {assetId})).historyList.map(row => row.entryId)
        return {
            short,
            same: atOnce.join() === mine.map(row => row.entryId).join(),
            days: mine.slice(-3).map(row => row.day),
            on: [day(-20), day(-30), day(-40)]
        }
    },
    then({short, same, days, on}) {
        short.slice(-3) == ["fuel - -", "fuel 1300 LEN_mi", "reading 1000 LEN_mi"]
        short.slice(0, -3).sort() == ["added - -", "paper P-1 SHARED Insurance"]
        same == true
        days == on
    }
})

feature(
    "a vehicle that was added by mistake is taken back with its meter and its plate, but not once something was written down of it",
    {
        when() {
            const [plain, read] = [car("Mistake", {licensePlate: "X", operatorPartyId: id("SAM")}), car("Was fueled")]
            must(fill(read, {quantity: "5"}))
            const out = [plain, read].map(assetId => doing("BOB", "delete#Belonging", {assetId}).error)
            // what somebody else did with what is beside it, though there is nothing of it any more
            const key = {registrationTypeEnumId: "ArtInsurance"}
            const byCarol = {
                meter: assetId => must(doing("CAROL", "store#AssetMeterSetting", {assetId, meterUomId: "TF_hr"})),
                reading(assetId, mine) {
                    const {assetMeterId, revision: expectedRevision} = mine.reading
                    must(doing("CAROL", "delete#AssetReading", {assetId, assetMeterId, expectedRevision}))
                },
                fuel(assetId, mine) {
                    const {assetEnergyEntryId, revision: expectedRevision} = mine.fuel
                    must(doing("CAROL", "delete#AssetEnergyEntry", {assetEnergyEntryId, expectedRevision}))
                },
                paper(assetId, mine) {
                    const {assetRegSeqId, revision: expectedRevision} = mine.paper
                    must(doing("CAROL", "delete#AssetPaper", {assetId, assetRegSeqId, expectedRevision}))
                }
            }
            const makes = {
                meter: () => null,
                reading: assetId => must(reading(assetId, 10)),
                fuel: assetId => must(fill(assetId, {quantity: "5"})),
                paper: assetId => must(paper(assetId, key))
            }
            const others = Object.keys(makes).map(name => {
                const assetId = car("Carol's " + name, {operationKey: "HVB-" + name})
                byCarol[name](assetId, {[name]: makes[name](assetId)})
                const again = doing("BOB", "store#Belonging", {assetName: "Again", operationKey: "HVB-" + name})
                return [name, again.isChangedByOthers, doing("BOB", "delete#Belonging", {assetId}).error].join(" ")
            })
            return {
                others,
                out,
                left: [plain, read].map(assetId => rows(ASSET, {assetId}).length),
                meters: rows(fixture.SETTING, {assetId: plain}).length
            }
        },
        then({others, out, left, meters}) {
            others ==
                [
                    "meter true BELONGING_IN_USE",
                    "reading true BELONGING_IN_USE",
                    "fuel true BELONGING_IN_USE",
                    "paper true BELONGING_IN_USE"
                ]
            out == [undefined, "BELONGING_IN_USE"]
            left == [0, 1]
            meters == 0
        }
    }
)
