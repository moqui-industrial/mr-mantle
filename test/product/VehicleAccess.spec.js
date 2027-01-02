// Who sees and changes the meters, papers and fuel of a household's things (mantle.product.BelongingServices; mr-home
// plan/design-home-auto.md §10.3, §11): asked in each service, for each kind of person, with their ids and with those of others. And that
// nothing of it is anywhere in a business: not in its equipment, by its number neither, nor in a find of an administrator.
// Run: ./moq test mr-mantle --spec VehicleAccess
const fixture = ec.resource
    .script("component://mr-mantle/test/product/VehicleFixture.js")
    .vehicles({prefix: "HVQ", artifact: "mantle.spec.VehicleAccess", call, login})
const {HOME, OTHER, BUSINESS, AT_WORK, ASSET, METER, SETTING, PAPER, ENTRY, ASSIGNMENT} = fixture
const {id, system, make, rows, doing, must, add, as, session, revision, day, setUp, car} = fixture
const own = {}
const theirs = {}
const stamp = (entity, key) => revision(rows(entity, key)[0])
const entryStamp = ({assetEnergyEntryId, assetMeterOfFuelId}) =>
    [stamp(ENTRY, {assetEnergyEntryId}), stamp(METER, {assetMeterId: assetMeterOfFuelId})].join("-")
const FILE = "mantle.product.maintenance.AssetRegistrationContent"
const RECORDS = [METER, SETTING, PAPER, ENTRY, FILE]
const counts = () => RECORDS.flatMap(entity => [own, theirs].map(({assetId}) => rows(entity, {assetId}).length)).join()
// What each service is asked of a car, by ids that are right
const reads = ({assetId}) => [
    ["find#AssetReadings", {assetId}],
    ["find#AssetEnergyEntries", {assetId}],
    ["find#AssetPapers", {assetId}]
]
const changes = ({assetId, assetMeterId, assetEnergyEntryId, assetMeterOfFuelId, assetRegSeqId}) => [
    ["store#AssetMeterSetting", {assetId, meterUomId: "TF_hr"}],
    ["record#AssetReading", {assetId, meterValue: 5000}],
    // which writes nothing, and is asked by who may write one
    ["check#AssetReading", {assetId, meterValue: 5000}],
    ["check#AssetReading", {assetId, assetMeterId, meterValue: 1001}],
    ["record#AssetReading", {assetId, assetMeterId, expectedRevision: stamp(METER, {assetMeterId}), meterValue: 1001}],
    ["delete#AssetReading", {assetId, assetMeterId, expectedRevision: stamp(METER, {assetMeterId})}],
    ["store#AssetEnergyEntry", {assetId, energyTypeEnumId: "AenGasoline", quantity: 5}],
    [
        "store#AssetEnergyEntry",
        {assetEnergyEntryId, expectedRevision: entryStamp({assetEnergyEntryId, assetMeterOfFuelId}), quantity: 6}
    ],
    ["delete#AssetEnergyEntry", {assetEnergyEntryId, expectedRevision: entryStamp({assetEnergyEntryId, assetMeterOfFuelId})}],
    ["store#AssetPaper", {assetId, registrationTypeEnumId: "ArtInsurance"}],
    [
        "store#AssetPaper",
        {assetId, assetRegSeqId, expectedRevision: stamp(PAPER, {assetId, assetRegSeqId}), registrationNumber: "X"}
    ],
    ["end#AssetPaper", {assetId, assetRegSeqId, expectedRevision: stamp(PAPER, {assetId, assetRegSeqId})}],
    ["delete#AssetPaper", {assetId, assetRegSeqId, expectedRevision: stamp(PAPER, {assetId, assetRegSeqId})}]
]
// The answers of somebody to all of these, each kind once
const answers = (name, household, asked) =>
    session(
        name,
        () =>
            Array.from(
                new Set(asked.map(([service, parameters]) => doing(name, service, parameters, household).error || "done"))
            ).join(),
        household
    )

spec({
    setupSpec() {
        setUp()
        const fill = (to, name, household, providerPartyId) => {
            const ask = (service, parameters) => must(doing(name, service, parameters, household))
            to.assetId = car(name + "'s car", {licensePlate: "HVQ-PLATE", operatorPartyId: id(name)}, name, household)
            to.assetMeterId = ask("record#AssetReading", {
                assetId: to.assetId,
                meterValue: 1000,
                readingDay: day(-9)
            }).assetMeterId
            const fuel = {assetId: to.assetId, energyTypeEnumId: "AenGasoline", quantity: 9, isFull: "Y", meterValue: 2000}
            const filled = ask("store#AssetEnergyEntry", fuel)
            Object.assign(to, {assetEnergyEntryId: filled.assetEnergyEntryId, assetMeterOfFuelId: filled.assetMeterId})
            to.assetRegSeqId = ask("store#AssetPaper", {
                assetId: to.assetId,
                registrationTypeEnumId: "ArtRegistration",
                registrationNumber: "HVQ-NUMBER",
                thruDay: day(5),
                paperFile: uploadedFile("paper.txt", "HVQ", "text/plain"),
                providerPartyId
            }).assetRegSeqId
        }
        fill(own, "BOB", HOME, id("SHARED"))
        fill(theirs, "FINN", OTHER, id("FOREIGN"))
        system(() => {
            // more papers of homes with one number than a business's search looks through
            for (let i = 0; i < 101; i++)
                make(PAPER, {assetId: theirs.assetId, registrationNumber: "HVQ-NUMBER", registrationTypeEnumId: "ArtOther"})
            const desk = {assetTypeEnumId: "AstTpEquipment", statusId: "AstInUse", ownerPartyId: BUSINESS}
            make(ASSET, {...desk, assetId: id("TRUCK"), assetName: "Truck", facilityId: id("OFFICE")})
            make(PAPER, {assetId: id("TRUCK"), registrationNumber: "HVQ-NUMBER"})
            // somebody who lived here, and kept what they could do
            make("mantle.party.OrganizationPermission", {
                organizationPartyId: HOME,
                userId: id("NED"),
                userPermissionId: "MAINTENANCE_RESOURCE_VIEW",
                fromDate: 0
            })
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature(
    "who looks things up sees all of it and changes none, and who has no right there, a guest and who is at work see nothing",
    {
        when() {
            const before = counts()
            const who = [
                ["CAROL", HOME],
                ["SAM", HOME],
                ["LEE", HOME],
                ["DAN", HOME],
                ["BOB", AT_WORK],
                ["NED", AT_WORK],
                ["john.doe", AT_WORK]
            ]
            const out = who.map(([name, household]) =>
                [name, answers(name, household, reads(own)), name === "CAROL" ? "" : answers(name, household, changes(own))].join(
                    " "
                )
            )
            // a household that they are not in is none that they enter
            const entered = ["NED", "FINN"].map(name => {
                try {
                    return answers(name, HOME, reads(own))
                } catch (error) {
                    return String(error.message).replace(id(name), name).replace(HOME, "HOME")
                }
            })
            return {out, entered, same: before === counts()}
        },
        then({out, entered, same}) {
            out[0] == "CAROL done "
            out[1] == "SAM done PERMISSION_DENIED"
            out[2] == "LEE PERMISSION_DENIED PERMISSION_DENIED"
            out[3] == "DAN RECORD_UNAVAILABLE RECORD_UNAVAILABLE"
            out[4] == "BOB RECORD_UNAVAILABLE RECORD_UNAVAILABLE"
            out[5] == "NED RECORD_UNAVAILABLE RECORD_UNAVAILABLE"
            out[6] == "john.doe RECORD_UNAVAILABLE RECORD_UNAVAILABLE"
            entered == ["NED is not in HOME", "FINN is not in HOME"]
            same == true
        }
    }
)

feature("the ids of another household, of a business and of another thing are as if they were not there, in every parameter", {
    when() {
        const before = counts()
        const second = add("Second car", {classEnumId: "AsClsTruck"})
        const mixed = [
            // right, but of another of their own things
            [
                "record#AssetReading",
                {
                    assetId: second,
                    assetMeterId: own.assetMeterId,
                    expectedRevision: stamp(METER, {assetMeterId: own.assetMeterId}),
                    meterValue: 1
                }
            ],
            [
                "delete#AssetReading",
                {
                    assetId: second,
                    assetMeterId: own.assetMeterId,
                    expectedRevision: stamp(METER, {assetMeterId: own.assetMeterId})
                }
            ],
            [
                "store#AssetEnergyEntry",
                {assetId: second, assetEnergyEntryId: own.assetEnergyEntryId, expectedRevision: "1", quantity: 1}
            ],
            [
                "store#AssetPaper",
                {assetId: second, assetRegSeqId: own.assetRegSeqId, expectedRevision: "1", registrationNumber: "Y"}
            ],
            [
                "store#AssetPaper",
                {assetId: second, registrationTypeEnumId: "ArtInsurance", renewsAssetRegSeqId: own.assetRegSeqId}
            ],
            [
                "record#AssetReading",
                {assetId: own.assetId, assetMeterId: theirs.assetMeterId, expectedRevision: "1", meterValue: 1}
            ],
            ["check#AssetReading", {assetId: second, assetMeterId: own.assetMeterId, meterValue: 1}],
            ["check#AssetReading", {assetId: own.assetId, assetMeterId: theirs.assetMeterId, meterValue: 1}],
            ["store#AssetPaper", {assetId: id("TRUCK"), registrationTypeEnumId: "ArtInsurance"}],
            ["find#AssetReadings", {assetId: id("TRUCK")}]
        ]
        const provider = name =>
            doing("BOB", "store#AssetPaper", {
                assetId: own.assetId,
                registrationTypeEnumId: "ArtInsurance",
                providerPartyId: id(name)
            }).error
        // Carol is in both: in the one in use alone
        const carol = [answers("CAROL", HOME, [...reads(theirs), ...changes(theirs)]), answers("CAROL", OTHER, reads(theirs))]
        const opened = ["find#AssetReadings", "find#AssetPapers", "record#AssetReading", "store#AssetEnergyEntry"].map(
            service => doing("CAROL", service, {assetId: theirs.assetId, organizationPartyId: HOME, meterValue: 1}, OTHER).error
        )
        const service = doing("BOB", "record#AssetReading", {
            assetId: own.assetId,
            productMeterTypeId: "PdMtrThermometer",
            meterValue: 1
        }).error
        return {
            bob: answers("BOB", HOME, [...reads(theirs), ...changes(theirs)]),
            mixed: answers("BOB", HOME, mixed),
            providers: ["PRIVATE", "FOREIGN", "SUPPLIER", "SAM", "NED"].map(provider),
            ...{carol, opened, service, same: before === counts()}
        }
    },
    then({bob, mixed, providers, carol, opened, service, same}) {
        bob == "RECORD_UNAVAILABLE"
        mixed == "RECORD_UNAVAILABLE"
        providers ==
            [
                "PROVIDER_UNAVAILABLE",
                "PROVIDER_UNAVAILABLE",
                "PROVIDER_UNAVAILABLE",
                "PROVIDER_UNAVAILABLE",
                "PROVIDER_UNAVAILABLE"
            ]
        carol == ["RECORD_UNAVAILABLE", "done"]
        opened == ["RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE"]
        service == "METER_UNAVAILABLE"
        same == true
    }
})

feature("what ends soon is of the household in use, and a contact that is shared no more is not named", {
    when() {
        const soon = (name, household) =>
            doing(name, "find#AssetPapers", {endsWithinDays: 30}, household)
                .paperList?.map(row => row.assetName)
                .join()
        const providerOf = () => {
            const [{providerPartyId, providerName}] = must(doing("SAM", "find#AssetPapers", {assetId: own.assetId})).paperList
            return [providerPartyId, providerName]
        }
        const before = providerOf()
        system(() => call("update#mantle.party.Party", {partyId: id("SHARED"), privateOwnerUserId: id("CAROL")}))
        const after = providerOf()
        // it stays as it is, in a form that is sent with it
        const kept = doing("BOB", "store#AssetPaper", {
            assetId: own.assetId,
            assetRegSeqId: own.assetRegSeqId,
            expectedRevision: stamp(PAPER, {assetId: own.assetId}),
            providerPartyId: id("SHARED")
        }).error
        system(() => call("update#mantle.party.Party", {partyId: id("SHARED"), privateOwnerUserId: null}))
        return {lists: [soon("CAROL", HOME), soon("CAROL", OTHER), soon("FINN", OTHER)], before, after, kept}
    },
    then({lists, before, after, kept}) {
        lists == ["BOB's car", "FINN's car", "FINN's car"]
        before == [id("SHARED"), "SHARED Insurance"]
        after == [null, null]
        kept == undefined
    }
})

feature(
    "nobody finds them at work, by the filters of their grants nor in the equipment, and a number finds the business's own alone",
    {
        when() {
            const assetIds = [own.assetId, theirs.assetId, id("TRUCK")]
            const found = (name, household) =>
                as(name, household, () =>
                    RECORDS.concat(ASSIGNMENT, "mantle.product.asset.AssetIdentification")
                        .map(
                            entity =>
                                new Set(
                                    Array.from(
                                        ec.entity.find(entity).condition("assetId", "in", assetIds).useCache(false).list(),
                                        row => row.assetId
                                    )
                                )
                        )
                        .map(ids => assetIds.map(assetId => (ids.has(assetId) ? "x" : "-")).join(""))
                        .join(" ")
                )
            const equipment = name =>
                as(name, undefined, () => {
                    const out = ec.service
                        .sync()
                        .name("mantle.product.MaintenanceResourceServices.find#MaintenanceEquipment")
                        .parameters({text: "HVQ-NUMBER"})
                        .call()
                    return Array.from(out?.equipmentList || [], row => row.assetName).join()
                })
            return {
                home: found("SAM", HOME),
                bob: found("BOB", undefined),
                ned: found("NED", undefined),
                admin: found("john.doe", undefined),
                byNumber: equipment("john.doe")
            }
        },
        then({home, bob, ned, admin, byNumber}) {
            home == "x-- x-- x-- x-- x-- x-- x--"
            bob == "--- --- --x --- --- --- ---"
            ned == bob
            admin == bob
            byNumber == "Truck"
        }
    }
)

feature("who sees the car sees its fuel as a record that others name, in that household alone", {
    when() {
        const sees = (name, household, recordId) =>
            as(
                name,
                household,
                () =>
                    call("mantle.party.CommunicationServices.get#RecordLinkInfo", {
                        recordEntityName: ENTRY,
                        recordId,
                        checkOnly: true
                    }).recordVisible
            )
        const seen = [
            sees("SAM", HOME, own.assetEnergyEntryId),
            sees("LEE", HOME, own.assetEnergyEntryId),
            sees("DAN", HOME, own.assetEnergyEntryId),
            sees("SAM", HOME, theirs.assetEnergyEntryId),
            sees("BOB", undefined, own.assetEnergyEntryId),
            sees("NED", undefined, own.assetEnergyEntryId),
            sees("john.doe", undefined, own.assetEnergyEntryId)
        ].join()
        return {seen}
    },
    then({seen}) {
        seen == "true,false,false,false,false,false,false"
    }
})
