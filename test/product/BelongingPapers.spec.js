// The papers of a household's things (mantle.product.BelongingServices, BelongingPapers.js; mr-home plan/design-home-auto.md §7.1, §7.4,
// HA-PAPERS): what each kind needs, one that is renewed, ended or taken back, its files, which ends soon, and who is to hear of it.
// Who may: VehicleAccess.spec. Run: ./moq test mr-mantle --spec BelongingPapers
const fixture = ec.resource
    .script("component://mr-mantle/test/product/VehicleFixture.js")
    .vehicles({prefix: "HVP", artifact: "mantle.spec.BelongingPapers", call, login})
const {HOME, ASSET, PAPER} = fixture
const {id, rows, doing, must, add, thing, revision, day, setUp, car, paper} = fixture
const papersOf = (assetId, name = "SAM") => must(doing(name, "find#AssetPapers", {assetId})).paperList
const one = (assetId, seqId) => papersOf(assetId).find(row => row.assetRegSeqId === seqId)
const change = (assetId, seqId, more, service = "store#AssetPaper") =>
    doing("BOB", service, {assetId, assetRegSeqId: seqId, expectedRevision: one(assetId, seqId)?.revision, ...more})
const soon = (name, more = {}) => must(doing(name, "find#AssetPapers", {endsWithinDays: 30, ...more})).paperList
const file = (name, text) => uploadedFile(name, text, "text/plain")
const filesOf = assetId =>
    rows("mantle.record.RecordContent", {recordEntityName: ASSET, recordId: assetId}).map(row => row.recordContentId)

spec({
    setupSpec: setUp,
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a registration needs its number and no other paper does, and each has its days, its name and with whom it is", {
    when() {
        const assetId = car("Papers")
        const first = must(
            paper(assetId, {
                ...{registrationNumber: "P-<1>", description: "Liability", providerPartyId: id("SHARED")},
                fromDay: "2026-01-01",
                thruDay: "2026-12-31"
            })
        )
        const row = one(assetId, first.assetRegSeqId)
        return {
            row,
            // the whole of its last day, where they live
            thru: new Date(Number(rows(PAPER, {assetId})[0].thruDate)).toISOString(),
            refused: [
                paper(assetId, {registrationTypeEnumId: "ArtRegistration"}),
                paper(assetId, {registrationTypeEnumId: ""}),
                paper(assetId, {registrationTypeEnumId: "AsClsTruck"}),
                paper(assetId, {fromDay: "2026-02-01", thruDay: "2026-01-31"}),
                paper(assetId, {thruDay: "2026-02-30"}),
                paper(assetId, {providerPartyId: id("PRIVATE")}),
                paper(assetId, {registrationTypeEnumId: "ArtInspection"}),
                paper(assetId, {
                    registrationTypeEnumId: "ArtRegistration",
                    registrationNumber: "R-1",
                    thruDay: "2026-01-01",
                    fromDay: "2026-01-01"
                })
            ].map(out => out.error || "")
        }
    },
    then({row, thru, refused}) {
        row.kindText == "Insurance"
        row.registrationNumber == "P-<1>"
        row.description == "Liability"
        row.providerName == "SHARED Insurance"
        row.fromDay == "2026-01-01"
        row.thruDay == "2026-12-31"
        thru == "2027-01-01T05:59:59.999Z"
        refused ==
            [
                "NUMBER_REQUIRED",
                "KIND_REQUIRED",
                "CHOICE_UNAVAILABLE",
                "DATES_INVALID",
                "DATE_INVALID",
                "PROVIDER_UNAVAILABLE",
                "",
                ""
            ]
    }
})

feature("a paper that is renewed stays as it was, once; the new one taken back, the old one is to be renewed again", {
    when() {
        const assetId = car("Renewed")
        const old = must(paper(assetId, {registrationNumber: "OLD", thruDay: day(10)})).assetRegSeqId
        const was = one(assetId, old).revision
        const renewed = must(
            paper(assetId, {registrationNumber: "NEW", fromDay: day(11), thruDay: day(375), renewsAssetRegSeqId: old})
        ).assetRegSeqId
        const twice = paper(assetId, {registrationNumber: "TWICE", renewsAssetRegSeqId: old}).error
        const ends = () =>
            soon("SAM", {assetId})
                .map(row => row.registrationNumber)
                .join()
        const after = {
            order: papersOf(assetId).map(row => [row.registrationNumber, row.isRenewed].join()),
            ends: ends(),
            isSame: one(assetId, old).revision === was
        }
        const inUse = change(assetId, old, {}, "delete#AssetPaper").error
        must(change(assetId, renewed, {}, "delete#AssetPaper"))
        const strange = paper(assetId, {renewsAssetRegSeqId: "77"}).error
        return {twice, after, inUse, strange, again: ends()}
    },
    then({twice, after, inUse, strange, again}) {
        twice == "ALREADY_RENEWED"
        after == {order: ["NEW,false", "OLD,true"], ends: "", isSame: true}
        inUse == "PAPER_IN_USE"
        strange == "RECORD_UNAVAILABLE"
        again == "OLD"
    }
})

feature("a paper is corrected and ended as it was read, and nobody hears of one that was ended", {
    when() {
        const assetId = car("Corrected")
        const {assetRegSeqId, revision: read} = must(
            paper(assetId, {registrationNumber: "C-1", description: "Kept", fromDay: day(-90), thruDay: day(200)})
        )
        must(change(assetId, assetRegSeqId, {registrationNumber: "C-2"}))
        const stale = ["store", "end", "delete"].map(
            verb =>
                change(assetId, assetRegSeqId, {expectedRevision: read, registrationNumber: "C-3"}, verb + "#AssetPaper").error
        )
        const early = change(assetId, assetRegSeqId, {endedDay: day(-100)}, "end#AssetPaper").error
        must(change(assetId, assetRegSeqId, {}, "end#AssetPaper"))
        const row = one(assetId, assetRegSeqId)
        const told = soon("BOB", {assetId}).length
        // one that goes on after all
        must(change(assetId, assetRegSeqId, {thruDay: day(5)}))
        return {
            stale,
            early,
            row: [row.registrationNumber, row.description, row.isEnded, row.daysLeft],
            told,
            goesOn: soon("BOB", {assetId}).map(each => each.daysLeft)
        }
    },
    then({stale, early, row, told, goesOn}) {
        stale == ["REVISION_CHANGED", "REVISION_CHANGED", "REVISION_CHANGED"]
        early == "DATES_INVALID"
        row == ["C-2", "Kept", true, 0]
        told == 0
        goesOn == [5]
    }
})

feature("a file of a paper is one of the thing, is taken off it alone, and goes with a paper that was a mistake", {
    when() {
        const [assetId, otherId] = [car("With files"), car("Other files")]
        const {assetRegSeqId} = must(paper(assetId, {paperFile: file("front.txt", "front")}))
        must(change(assetId, assetRegSeqId, {paperFile: file("back.txt", "back")}))
        must(paper(otherId, {paperFile: file("other.txt", "other")}))
        const {fileList} = one(assetId, assetRegSeqId)
        const names = fileList.map(row => row.fileName)
        const [other] = filesOf(otherId)
        const foreign = change(assetId, assetRegSeqId, {removeContentId: other}).error
        must(
            change(assetId, assetRegSeqId, {removeContentId: fileList.find(row => row.fileName === "front.txt").recordContentId})
        )
        const left = one(assetId, assetRegSeqId).fileList.map(row => row.fileName)
        must(change(assetId, assetRegSeqId, {}, "delete#AssetPaper"))
        return {names: names.sort(), foreign, left, gone: filesOf(assetId).length, others: filesOf(otherId).length}
    },
    then({names, foreign, left, gone, others}) {
        names == ["back.txt", "front.txt"]
        foreign == "RECORD_UNAVAILABLE"
        left == ["back.txt"]
        gone == 0
        others == 1
    }
})

feature("what ends within so many days, or ended lately, is told to who drives it where they see it, else to who may change it", {
    when() {
        // those of the features before have ends of their own
        const before = soon("BOB").map(row => row.assetId)
        const [sams, lees, nobodys] = [["Sam's", "SAM"], ["Lee's", "LEE"], ["Nobody's"]].map(([name, driver]) =>
            add(name, {classEnumId: "AsClsMotorcycle", ...(driver ? {operatorPartyId: id(driver)} : {})})
        )
        for (const assetId of [sams, lees, nobodys]) must(paper(assetId, {thruDay: day(30)}))
        must(paper(sams, {thruDay: day(31)}))
        must(paper(sams, {}))
        must(paper(nobodys, {thruDay: day(-3)}))
        const sold = car("Sold")
        must(paper(sold, {thruDay: day(3)}))
        must(doing("BOB", "retire#Belonging", {assetId: sold, endReasonEnumId: "AerSold"}))
        const fresh = name => rowsFor => soon(name, rowsFor).filter(row => !before.includes(row.assetId))
        const all = fresh("PAT")({}).map(row => [row.assetName, row.daysLeft, row.isOver].join(" "))
        const hears = Object.fromEntries(
            fresh("PAT")({}).map(row => [row.assetName, Array.from(row.hearerPartyIds).sort().join()])
        )
        const mine = name =>
            fresh(name)({isForMe: "Y"})
                .map(row => row.assetName)
                .join()
        const wrong = [{endsWithinDays: "x"}, {endsWithinDays: 401}, {}].map(
            parameters => doing("BOB", "find#AssetPapers", parameters).error
        )
        return {all, hears, sam: mine("SAM"), bob: mine("BOB"), wrong, editors: [id("BOB"), id("CAROL"), id("PAT")].join()}
    },
    then({all, hears, sam, bob, wrong, editors}) {
        all.slice(0, 1) == ["Nobody's -3 true"]
        all.slice(1).sort() == ["Lee's 30 false", "Nobody's 30 false", "Sam's 30 false"]
        hears == {"Nobody's": editors, "Sam's": id("SAM"), "Lee's": editors}
        sam == "Sam's"
        bob.split(",").sort() == ["Lee's", "Nobody's", "Nobody's"]
        wrong == ["VALUE_INVALID", "VALUE_INVALID", "RECORD_REQUIRED"]
    }
})
