// The belongings of a household (mantle.product.BelongingServices; mr-home plan/design-home-auto.md §6, §11): who adds, finds and
// changes them, what one is, that a price is told to and taken from nobody without HOUSEHOLD_VALUE_VIEW, and that a thing is no
// stock. Run: ./moq test mr-mantle --spec Belongings
const fixture = ec.resource
    .script("component://mr-mantle/test/product/BelongingFixture.js")
    .belongings({prefix: "HBL", artifact: "mantle.spec.Belongings", call, login})
const {HOME, OTHER, BUSINESS, AT_WORK, ASSET, FACILITY} = fixture
const {id, system, make, people, rows, session, doing, add, addBox, thing, revision, where, list, as} = fixture
const store = (name, parameters, household) => doing(name, "store#Belonging", parameters, household)
const get = (name, assetId, household) => doing(name, "get#Belonging", {assetId}, household)
const found = (name, parameters) => doing(name, "find#Belongings", parameters)
let drill, bicycle, theirs

spec({
    setupSpec() {
        people()
        system(() => {
            const common = {assetTypeEnumId: "AstTpEquipment", statusId: "AstInUse"}
            make(ASSET, {...common, assetId: id("DESK"), assetName: "Desk", ownerPartyId: BUSINESS})
            // flour that Kitchen keeps
            make(ASSET, {
                ...{assetId: id("FLOUR"), assetTypeEnumId: "AstTpInventory", statusId: "AstAvailable", assetName: "Flour"},
                ...{ownerPartyId: HOME, facilityId: id("GARAGE"), hasQuantity: "Y"}
            })
            make("mantle.facility.FacilityLocation", {facilityId: id("GARAGE"), locationSeqId: "01"})
        })
        theirs = add("Their saw", {facilityId: id("THEIRS")}, "FINN", OTHER)
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a photo and a name are enough, and the record is the household's own equipment with every field that was given", {
    when() {
        const pixel = String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0)
        const photoFile = uploadedFile("drill.png", pixel, "image/png", true)
        const first = store("BOB", {assetName: " Drill ", photoFile})
        drill = first.assetId
        const text = store("BOB", {assetName: "Papers", photoFile: uploadedFile("papers.txt", "no picture")}).error
        const row = thing(drill)
        bicycle = add("Bicycle", {
            classEnumId: "AsClsBicycle",
            facilityId: id("GARAGE"),
            locationSeqId: "01",
            whosePartyId: id("SAM"),
            manufacturerName: "Rad",
            modelName: "Town 7",
            modelYear: "2024",
            itemCount: "1",
            serialNumber: "SN-77",
            shopBarcode: "4006381333931",
            acquiredDate: "2025-05-04",
            acquiredFromName: "The shop on the corner",
            warrantyThruDate: "2027-05-04",
            comments: "Blue"
        })
        return {first, row, text, seen: get("CAROL", bicycle).belonging, listed: found("CAROL", {text: "drill"}).belongingList[0]}
    },
    then({first, row, text, seen, listed}) {
        first.isNew === true
        first.revision === revision(row)
        "Drill,AstTpEquipment,AstInUse," + HOME + ",N" ===
            [row.assetName, row.assetTypeEnumId, row.statusId, row.ownerPartyId, row.hasQuantity].join()
        text === "FILE_KIND_MISMATCH"
        !!listed.photoContentId
        "Bicycle,Bicycle,GARAGE,01,SAM Household mode,Blue" ===
            [seen.assetName, seen.kindText, seen.placeName, seen.locationSeqId, seen.whoseName, seen.comments].join()
        "Rad,Town 7,2024,1,SN-77,4006381333931" ===
            [seen.manufacturerName, seen.modelName, seen.modelYear, seen.itemCount, seen.serialNumber, seen.shopBarcode].join()
        // days as they were written, whatever zone the reader is in
        "2025-05-04,The shop on the corner,2027-05-04" === [seen.acquiredDay, seen.acquiredFromName, seen.warrantyThruDate].join()
    }
})

feature("who may see them finds them, who may change them changes them, and nobody else either, a guest not by mistake", {
    when() {
        const tried = (name, household) => [
            list(name, {}, household),
            get(name, drill, household).error || "seen",
            store(name, {assetId: drill, expectedRevision: revision(thing(drill)), comments: name}, household).error || "changed",
            store(name, {assetName: "Of " + name}, household).error || "added"
        ]
        return {
            bob: tried("BOB", HOME),
            pat: tried("PAT", HOME).slice(1),
            sam: tried("SAM", HOME),
            // at work nothing of it is there, for who is of the household too
            none: [
                ["LEE", HOME],
                ["DAN", HOME],
                ["BOB", AT_WORK],
                ["NED", AT_WORK],
                ["john.doe", AT_WORK]
            ].flatMap(each => tried(...each)),
            filtered: as("john.doe", undefined, () =>
                Number(ec.entity.find(ASSET).condition("assetId", "in", [drill, bicycle]).count())
            )
        }
    },
    then({bob, pat, sam, none, filtered}) {
        bob.join("|") === "Bicycle,Drill|seen|changed|added"
        pat.join() === "seen,changed,added"
        sam.join("|") === "Bicycle,Drill,Of BOB,Of PAT|seen|PERMISSION_DENIED|PERMISSION_DENIED"
        none.filter(text => !["PERMISSION_DENIED", "RECORD_UNAVAILABLE"].includes(text)).join() === ""
        none.length === 20
        filtered === 0
    }
})

feature(
    "a record of another household, of a business or of Kitchen is not there, also for who is in both households, and no place, box, person or part of theirs is taken",
    {
        when() {
            const theirBox = doing("FINN", "store#Box", {facilityId: id("THEIRS")}, OTHER).containerId
            const mine = revision(thing(drill))
            const change = more => store("CAROL", {assetId: drill, expectedRevision: mine, ...more}).error
            return {
                read: [theirs, id("DESK"), id("FLOUR"), "NONE"].map(assetId => get("CAROL", assetId).error),
                written: [theirs, id("DESK"), id("FLOUR")].map(assetId => store("CAROL", {assetId, assetName: "Mine"}).error),
                there: [get("CAROL", theirs, OTHER).belonging?.assetName, get("CAROL", drill, OTHER).error],
                // a form of the other household, sent while this one is in use
                form: store("CAROL", {organizationPartyId: OTHER, assetName: "Kettle"}).error,
                given: [
                    change({facilityId: id("THEIRS")}),
                    change({facilityId: id("OFFICE")}),
                    change({facilityId: id("SHED")}),
                    change({facilityId: id("GARAGE"), locationSeqId: "77"}),
                    change({containerId: theirBox}),
                    change({parentAssetId: theirs}),
                    change({whosePartyId: id("FINN")}),
                    change({whosePartyId: id("DAN")}),
                    change({classEnumId: "CtBox"})
                ],
                untouched: revision(thing(drill)) === mine,
                list: list("CAROL", {text: "saw"})
            }
        },
        then({read, written, there, form, given, untouched, list}) {
            read.concat(written).every(error => error === "RECORD_UNAVAILABLE")
            there.join() === "Their saw,RECORD_UNAVAILABLE"
            form === "RECORD_UNAVAILABLE"
            given.join() ===
                Array(6).fill("RECORD_UNAVAILABLE").concat("PARTY_UNAVAILABLE", "PARTY_UNAVAILABLE", "CHOICE_UNAVAILABLE").join()
            untouched
            list === ""
        }
    }
)

feature(
    "what a thing cost is told to, and taken from, who may see it alone: no field, no order, no search, no count and no word of it for anybody else",
    {
        when() {
            const [cheap, dear] = [
                add("Lamp", {acquireCost: "12.50", acquireCostUomId: "USD"}),
                add("Lathe", {acquireCost: "7321.00", acquireCostUomId: "EUR"})
            ]
            const fields = name => {
                const out = found(name, {assetIdList: [cheap, dear], orderByField: "assetName"})
                return [
                    out.seesValue,
                    out.belongingList
                        .map(row => ("acquireCost" in row ? Number(String(row.acquireCost)) + row.acquireCostUomId : "none"))
                        .join()
                ]
            }
            const words = ["7321", "EUR", "USD"]
            const change = more => store("PAT", {assetId: dear, expectedRevision: revision(thing(dear)), ...more})
            const sent = [
                change({acquireCost: "1", comments: "Big"}),
                change({acquireCostUomId: "USD"}),
                store("PAT", {assetId: cheap, expectedRevision: revision(thing(cheap)), acquireCost: "12.50"}),
                store("PAT", {assetName: "Sofa", acquireCost: "900"})
            ]
            const comments = thing(dear).comments
            // a form that has the field empty says nothing of a price
            const empty = change({acquireCost: "", acquireCostUomId: "", comments: "Heavy"}).error
            const kept = Number(String(thing(dear).acquireCost))
            // what Chatter shows of the thing's log
            const panel = changedFieldName =>
                session("PAT", () => {
                    const row = rows("moqui.entity.EntityAuditLog", {changedEntityName: ASSET, pkPrimaryValue: dear, changedFieldName})[0]
                    return !!call("mantle.party.CommunicationServices.get#RecordLinkInfo", {
                        ...{recordEntityName: "moqui.entity.EntityAuditLog", recordId: row.auditHistorySeqId, checkOnly: true}
                    }).recordVisible
                })
            store("BOB", {assetId: dear, expectedRevision: revision(thing(dear)), acquireCost: "7000"})
            return {
                bob: fields("BOB"),
                pat: fields("PAT"),
                sam: fields("SAM"),
                detail: ["BOB", "SAM"].map(name => "acquireCost" in get(name, dear).belonging),
                sorted: ["BOB", "PAT"].map(
                    name => found(name, {assetIdList: [cheap, dear], orderByField: "-acquireCost"}).error || "sorted"
                ),
                unknown: ["acquireCost", "nothing"].map(orderByField => found("PAT", {orderByField}).text),
                searched: words.map(text => list("PAT", {text})),
                sent,
                comments,
                empty,
                kept,
                now: Number(String(thing(dear).acquireCost)),
                log: ["acquireCost", "statusId"].map(panel),
                noCurrency: store("BOB", {assetName: "Vase", acquireCost: "3"}).error,
                said: [-1, "much", "1.234"].map(
                    acquireCost => store("BOB", {assetName: "Vase", acquireCost, acquireCostUomId: "USD"}).error
                )
            }
        },
        then({bob, pat, sam, detail, sorted, unknown, searched, sent, comments, empty, kept, now, log, said, noCurrency}) {
            bob.join("|") === "true|12.5USD,7000EUR"
            pat.join("|") === "false|none,none"
            sam.join("|") === "false|none,none"
            detail.join() === "true,false"
            sorted.join() === "sorted,CHOICE_UNAVAILABLE"
            unknown[0] === unknown[1]
            searched.join("") === ""
            // the same words, whether the thing has a price, has that one, or is new
            sent.every(({error, text}) => error === "PERMISSION_DENIED" && text === sent[0].text && !/\d/.test(text))
            comments == null
            !empty
            kept === 7321
            now === 7000
            log.join() === "false,true"
            noCurrency === "CURRENCY_REQUIRED"
            said.join() === "AMOUNT_INVALID,AMOUNT_INVALID,AMOUNT_INVALID"
        }
    }
)

feature("a new price with no currency has that of the household's books, or else the user's, and who sees prices is told which", {
    when() {
        const told = name => [found(name), get(name, drill)].map(out => out.newPriceUomId ?? "none").join()
        const bought = assetName => {
            const out = store("BOB", {assetName, acquireCost: "3"})
            return out.error || thing(out.assetId).acquireCostUomId
        }
        const ofUser = currencyUomId =>
            system(() => call("update#moqui.security.UserAccount", {userId: id("BOB"), currencyUomId}))
        const neither = [told("BOB"), bought("Jug")]
        ofUser("GBP")
        const users = [told("BOB"), bought("Jug")]
        system(() => make("mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: HOME, baseCurrencyUomId: "EUR"}))
        const books = [told("BOB"), bought("Jug"), told("CAROL")]
        ofUser(null)
        return {neither, users, books, pat: [found("PAT"), get("PAT", drill)].some(out => "newPriceUomId" in out)}
    },
    then({neither, users, books, pat}) {
        neither.join("|") === "none,none|CURRENCY_REQUIRED"
        users.join("|") === "GBP,GBP|GBP"
        books.join("|") === "EUR,EUR|EUR|EUR,EUR"
        !pat
    }
})

feature(
    "a belonging is no stock and in no books: a quantity on hand, a stock type and depreciation are refused, and a field that is wrong is told",
    {
        when() {
            const tried = more => store("BOB", {assetName: "Chairs", ...more}).error || "stored"
            const chairs = add("Chairs", {itemCount: 6})
            const {itemCount, quantityOnHandTotal, hasQuantity} = thing(chairs)
            return {
                never: [
                    {hasQuantity: "Y"},
                    {assetTypeEnumId: "AstTpInventory"},
                    {assetTypeEnumId: "AstTpSupplies"},
                    {depreciationTypeEnumId: "DtpStraightLine"},
                    {taxDepreciationTypeEnumId: "TxdtMacrsGds5Yr"},
                    {depreciation: 1},
                    {salvageValue: 1}
                ].map(tried),
                wrong: [
                    {assetName: " "},
                    {modelYear: "old"},
                    {itemCount: 0},
                    {warrantyThruDate: "2027-02-30"},
                    {assetName: "x".repeat(256)}
                ].map(tried),
                chairs: [Number(itemCount), quantityOnHandTotal, hasQuantity]
            }
        },
        then({never, wrong, chairs}) {
            never.every(error => error === "TYPE_INVALID")
            wrong.join() === "NAME_REQUIRED,VALUE_INVALID,VALUE_INVALID,DATE_INVALID,TEXT_TOO_LONG"
            chairs == [6, null, "N"]
        }
    }
)

feature("a change keeps what it does not name, one from an older page is refused, and a part is never a part of itself", {
    when() {
        const read = revision(thing(bicycle))
        const change = more => store("BOB", {assetId: bicycle, expectedRevision: revision(thing(bicycle)), ...more})
        sleep(3)
        const bell = add("Bell", {parentAssetId: bicycle})
        const first = change({assetName: "Town bicycle", whosePartyId: id("CAROL")}).error
        const stale = store("PAT", {assetId: bicycle, expectedRevision: read, assetName: "Old bicycle"}).error
        const none = store("PAT", {assetId: bicycle, assetName: "Old bicycle"}).error
        const cycle = change({parentAssetId: bell}).error
        const whose = rows(ASSET + "PartyAssignment", {assetId: bicycle}, "fromDate")
        change({whosePartyId: "", shopBarcode: "", facilityId: "", locationSeqId: ""})
        const seen = get("SAM", bicycle)
        return {
            ...{first, stale, none, cycle, seen, bell: get("SAM", bell)},
            whose: whose.map(row => [row.partyId, row.roleTypeId, !!row.thruDate].join()),
            left: rows(ASSET + "PartyAssignment", {assetId: bicycle, thruDate: null}).length,
            place: where(bicycle)
        }
    },
    then({first, stale, none, cycle, seen, bell, whose, left, place}) {
        !first
        stale === "REVISION_CHANGED"
        none === "REVISION_CHANGED"
        cycle === "PARENT_CYCLE"
        whose.join("|") === [id("SAM") + ",Owner,true", id("CAROL") + ",Owner,false"].join("|")
        left === 0
        place == [null, null]
        "Town bicycle,Town 7,Blue," ===
            [seen.belonging.assetName, seen.belonging.modelName, seen.belonging.comments, seen.belonging.shopBarcode].join()
        seen.partList.map(row => row.assetName).join() === "Bell"
        bell.parent.assetName === "Town bicycle"
    }
})

feature(
    "a whole form is saved as it was read, though its parent was sold, its place closed and its person gone since; only what is new is asked",
    {
        when() {
            system(() => {
                make(FACILITY, {facilityId: id("LOFT"), facilityName: "Loft", facilityTypeEnumId: "FcTpRoom", ownerPartyId: HOME})
                fixture.person("GUS", HOME, [HOME])
                fixture.member("GUS", HOME, "HmkMember")
            })
            const camera = add("Camera")
            const form = {
                facilityId: id("LOFT"),
                containerId: "",
                parentAssetId: camera,
                whosePartyId: id("GUS"),
                classEnumId: "AsClsElectronics"
            }
            const [lens, other] = [add("Lens", form), add("Flash")]
            doing("BOB", "retire#Belonging", {assetId: camera, endReasonEnumId: "AerSold"})
            system(() => {
                call("update#" + FACILITY, {facilityId: id("LOFT"), closedDate: "2001-01-01T00:00:00Z"})
                for (const {householdMemberId} of rows("mantle.party.HouseholdMember", {partyId: id("GUS")}))
                    call("update#mantle.party.HouseholdMember", {householdMemberId, thruDate: ec.user.nowTimestamp})
            })
            const save = (assetId, more) =>
                store("BOB", {assetId, expectedRevision: revision(thing(assetId)), ...more}).error || "saved"
            const saved = save(lens, {...form, assetName: "Wide lens"})
            const [belonging] = found("BOB", {assetIdList: [lens]}).belongingList
            return {
                saved,
                belonging,
                isGusGone: !ec.resource
                    .script("component://mr-mantle/service/mantle/party/Households.js")
                    .peopleOf(HOME)
                    .includes(id("GUS")),
                fresh: [{parentAssetId: camera}, {facilityId: id("LOFT")}, {whosePartyId: id("GUS")}].map(more =>
                    save(other, more)
                )
            }
        },
        then({saved, belonging, isGusGone, fresh}) {
            saved === "saved"
            isGusGone
            "Wide lens,LOFT,GUS" ===
                [belonging.assetName, fixture.short(belonging.facilityId), fixture.short(belonging.whosePartyId)].join()
            belonging.parentAssetId.length > 0
            fresh.join() === "NOT_OURS,RECORD_UNAVAILABLE,PARTY_UNAVAILABLE"
        }
    }
)

feature("a create that is sent again with its key makes no second, and the key of another household says nothing", {
    when() {
        const twice = (verb, parameters, household, name = "BOB") => [1, 2].map(() => doing(name, verb, parameters, household))
        const things = twice("store#Belonging", {
            assetName: "Radio",
            operationKey: "K1",
            acquireCost: "5",
            acquireCostUomId: "USD"
        })
        const boxes = twice("store#Box", {facilityId: id("GARAGE"), operationKey: "K1"})
        const theirs = [
            store("CAROL", {assetName: "Radio of theirs", operationKey: "K1"}, OTHER),
            doing("CAROL", "store#Box", {facilityId: id("THEIRS"), operationKey: "K1"}, OTHER)
        ]
        const pat = store("PAT", {assetName: "Radio", operationKey: "K1"})
        // and one that left meanwhile says so
        const again = [
            ["retire#Belonging", {assetId: things[0].assetId, endReasonEnumId: "AerSold"}, "store#Belonging"],
            ["store#Box", {containerId: boxes[0].containerId, expectedRevision: boxes[0].revision, isEnded: "Y"}, "store#Box"]
        ].map(([ending, parameters, verb]) => {
            fixture.must(doing("BOB", ending, parameters))
            return doing("BOB", verb, {assetName: "Radio", facilityId: id("GARAGE"), operationKey: "K1"})
        })
        return {
            again,
            before: [things[1].isGone, boxes[1].isEnded, things[1].message, boxes[1].message],
            same: [things, boxes].map(([a, b]) =>
                [a.assetId === b.assetId && a.containerId === b.containerId, a.alreadyApplied, b.alreadyApplied].join()
            ),
            apart: theirs.map(out => !out.error && !out.alreadyApplied),
            pat: pat.assetId === things[0].assetId && !("acquireCost" in pat),
            count: rows(ASSET, {assetName: "Radio"}).length,
            // without a key each is one of its own
            none: [1, 2].map(() => store("BOB", {assetName: "Cup"}).assetId)
        }
    },
    then({same, apart, pat, count, none, again, before}) {
        before == [false, false, null, null]
        again.every(({alreadyApplied, message}) => alreadyApplied && !!message)
        again[0].isGone && again[1].isEnded
        same.join("|") === "true,false,true|true,false,true"
        apart.join() === "true,true"
        pat
        count === 1
        none[0] !== none[1]
    }
})

feature("a thing that stands in another household's box is listed without the name of that box or place", {
    when() {
        const theirBox = doing("FINN", "store#Box", {facilityId: id("THEIRS"), boxName: "Secret"}, OTHER).containerId
        system(() =>
            make(ASSET, {
                ...{assetId: id("LENT"), assetTypeEnumId: "AstTpEquipment", statusId: "AstInUse", assetName: "Kayak"},
                ...{ownerPartyId: HOME, facilityId: id("THEIRS"), containerId: theirBox}
            })
        )
        const [row] = found("BOB", {text: "kayak"}).belongingList
        return {names: [row.boxName, row.boxNumber, row.placeName], isBoxed: thing(id("LENT")).containerId === theirBox}
    },
    then({names, isBoxed}) {
        isBoxed
        names == [null, null, null]
    }
})

feature("things are found by what they are, where they are, whose they are and how long their warranty lasts", {
    when() {
        const box = addBox("ATTIC", {boxName: "Camping", boxNumber: "C1"})
        add("Tent", {
            ...{containerId: box, classEnumId: "AsClsSports", whosePartyId: id("SAM"), warrantyThruDate: "2030-01-31"},
            ...{manufacturerName: "Peak", shopBarcode: "40063"}
        })
        add("Stove", {facilityId: id("HOUSE"), classEnumId: "AsClsAppliance", warrantyThruDate: "2030-03-01"})
        const by = parameters => list("SAM", parameters)
        return {
            words: ["tent", "peak", "40063", "4006", "100%"].map(text => by({text})),
            kind: by({classEnumId: "AsClsSports"}),
            whole: by({facilityId: id("HOUSE")}),
            attic: by({facilityId: id("ATTIC")}),
            theirs: by({facilityId: id("THEIRS")}),
            boxed: by({containerId: box}),
            whose: by({whosePartyId: id("SAM")}),
            ends: [
                by({warrantyFromDate: "2030-01-01", warrantyBeforeDate: "2030-03-01"}),
                by({warrantyFromDate: "2030-01-31", warrantyBeforeDate: "2030-03-02", orderByField: "-warrantyThruDate"})
            ],
            row: found("SAM", {text: "tent"}).belongingList[0],
            page: found("SAM", {pageSize: 2, pageIndex: 1})
        }
    },
    then({words, kind, whole, attic, theirs, boxed, whose, ends, row, page}) {
        words.join("|") === "Tent|Tent|Tent||"
        kind === "Tent"
        whole === "Stove,Tent"
        attic === "Tent"
        theirs === ""
        boxed === "Tent"
        whose === "Tent"
        ends.join("|") === "Tent|Stove,Tent"
        "ATTIC,Camping,C1" === [row.placeName, row.boxName, row.boxNumber].join()
        page.belongingList.length === 2
        page.belongingListPageIndex === 1
        page.belongingListCount > 4
    }
})

feature("text is taken as it is written, of a new thing or box and of one that is changed", {
    when() {
        const [name, comments] = ["Cable <2 m> & plug", "a < b, <b>bold</b>"]
        const words = {
            assetName: name,
            comments,
            manufacturerName: "<Maker>",
            modelName: "M<1>",
            serialNumber: "<7>",
            acquiredFromName: "A <b> shop"
        }
        const assetId = add(name, words)
        const first = get("BOB", assetId).belonging
        const changed = store("BOB", {assetId, expectedRevision: first.revision, assetName: name + "!", comments: comments + "!"})
        const {assetName, comments: later} = get("BOB", assetId).belonging
        const box = addBox("GARAGE", {boxName: "Cables <2 m>"})
        return {
            first: Object.keys(words)
                .filter(field => first[field] !== words[field])
                .join(),
            changed: changed.error || "saved",
            later: [assetName, later],
            boxName: rows("mantle.product.asset.Container", {containerId: box})[0].description
        }
    },
    then({first, changed, later, boxName}) {
        first === ""
        changed === "saved"
        later.join("|") === "Cable <2 m> & plug!|a < b, <b>bold</b>!"
        boxName === "Cables <2 m>"
    }
})

feature("a closed household is read and not changed, and who is no longer in it has nothing of it", {
    when() {
        const profile = closedDate =>
            system(() => call("update#mantle.party.HouseholdProfile", {organizationPartyId: HOME, closedDate}))
        profile(ec.user.nowTimestamp)
        const closed = [get("BOB", drill).error || "seen", store("BOB", {assetName: "Late"}).error]
        profile(null)
        // what they held ends while their request goes on
        const left = session("PAT", () => {
            const before = get("PAT", drill).error || "seen"
            const was = ec.artifactExecution.disableAuthz()
            for (const {organizationPermissionId} of rows("mantle.party.OrganizationPermission", {userId: id("PAT")}))
                call("update#mantle.party.OrganizationPermission", {organizationPermissionId, thruDate: ec.user.nowTimestamp})
            if (!was) ec.artifactExecution.enableAuthz()
            return [before, get("PAT", drill).error, store("PAT", {assetName: "Mine"}).error]
        })
        return {closed, left}
    },
    then({closed, left}) {
        closed.join() === "seen,HOUSEHOLD_CLOSED"
        left.join() === "seen,PERMISSION_DENIED,PERMISSION_DENIED"
    }
})
