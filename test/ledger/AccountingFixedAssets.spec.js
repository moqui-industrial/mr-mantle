// Fixed asset books (AssetBookServices, impl-accounting P12): a finance administrator's class versions; an asset
// capitalized from its class; a month's depreciation run with one asset failing to calculate and one to post and the rest
// posted, each asset-month once and no depreciation row for a posting that failed (F38); a book adjustment; a sale at a
// gain and a scrap at a loss; a disposal reversed in an open period; a closed month refusing depreciation, capitalization
// and an acquire cost repair (F39). Spec-local organization, assets and users.
const fixtures = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const books = "mantle.ledger.AssetBookServices."
let f
function asUser(userId, run) {
    login(userId)
    try {
        return run()
    } finally {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
const rejected = (name, p) => fixtures().rejected(books + name, p)
const one = (entity, conditions) => ec.entity.find(entity).condition(conditions).disableAuthz().one()
const asset = assetId => one("mantle.product.asset.Asset", {assetId})
// A transaction's lines as "D account amount", sorted.
function lines(acctgTransId) {
    return Array.from(
        ec.entity.find("mantle.ledger.transaction.AcctgTransEntry").condition({acctgTransId}).disableAuthz().list()
    )
        .map(r => r.debitCreditFlag + " " + r.glAccountId + " " + toDecimal(r.amount).toNumber())
        .sort()
        .join(", ")
}
function monthOf(day) {
    return ec.entity
        .find("mantle.party.time.TimePeriod")
        .condition({partyId: f.org, timePeriodTypeId: "FiscalMonth"})
        .condition("fromDate", "less-equals", day)
        .condition("thruDate", "greater-equals", day)
        .disableAuthz()
        .one().timePeriodId
}
function newAsset(assetId, values = {}) {
    call(
        "create#mantle.product.asset.Asset",
        Object.assign(
            {assetId, assetTypeEnumId: "AstTpEquipment", ownerPartyId: f.org, statusId: "AstAvailable", assetName: assetId},
            values
        )
    )
}
const yearsLater = (day, years) => String(Number(day.slice(0, 4)) + years) + day.slice(4)
// A date field's calendar day.
const calendar = value => {
    if (/^\d{4}-\d{2}-\d{2}/.test(String(value))) return String(value).slice(0, 10)
    const date = new Date(Number(value))
    const pad = n => String(n).padStart(2, "0")
    return date.getUTCFullYear() + "-" + pad(date.getUTCMonth() + 1) + "-" + pad(date.getUTCDate())
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const h = fixtures()
        f = h.fixtures("ACCT_P12_FA", {allPeriods: false})
        f.users.gl = h.user(f, "GLPOST", ["ACCOUNTING_VIEW", "ACCOUNTING_GL_POST"])
        f.monthId = monthOf(f.day)
        // the last day of last month, in a fiscal month closed after an asset was capitalized in it
        const [year, month] = f.day.split("-").map(Number)
        const lastYear = month === 1 ? year - 1 : year,
            lastMonth = String(month === 1 ? 12 : month - 1).padStart(2, "0")
        f.lastMonthDay = [lastYear, lastMonth, new Date(Date.UTC(year, month - 1, 0)).getUTCDate()].join("-")
        f.lastMonthId = "P12_LAST_MONTH"
        call("create#mantle.party.time.TimePeriod", {
            timePeriodId: f.lastMonthId,
            partyId: f.org,
            timePeriodTypeId: "FiscalMonth",
            periodName: "Last month",
            fromDate: [lastYear, lastMonth, "01"].join("-"),
            thruDate: f.lastMonthDay,
            isClosed: "N"
        })
        for (const id of ["TRUCK", "VAN", "PRESS", "OLD", "RCV", "LAPTOP", "SOLD", "UNPOSTED"]) newAsset("P12_" + id)
        // a receipt of the unposted asset whose transaction has not posted
        call("create#mantle.product.receipt.AssetReceipt", {
            assetReceiptId: "P12_RCPT",
            assetId: "P12_UNPOSTED",
            quantityAccepted: 1,
            receivedDate: f.timestamp
        })
        newAsset("P12_PRINTER", {depreciationTypeEnumId: "DtpStraightLine", assetName: "Printer without a cost"})
        call(books + "capitalize#Asset", {
            assetId: "P12_OLD",
            inServiceDate: f.lastMonthDay,
            acquireCost: "2000",
            usefulLifeYears: 4,
            depreciationTypeEnumId: "DtpStraightLine",
            operationKey: "p12-cap-old"
        })
        // a posting of the not capitalized asset in last month (as its receipt's would be)
        call("create#mantle.ledger.transaction.AcctgTrans", {
            acctgTransId: "P12_RCV_TX",
            organizationPartyId: f.org,
            acctgTransTypeEnumId: "AttAssetReceipt",
            transactionDate: ec.l10n.parseTimestamp(f.lastMonthDay + " 12:00:00", "yyyy-MM-dd HH:mm:ss"),
            accountingDate: f.lastMonthDay,
            assetId: "P12_RCV",
            isPosted: "Y"
        })
        call("update#mantle.party.time.TimePeriod", {timePeriodId: f.lastMonthId, isClosed: "Y"})
        f.twoYearsAgo = ec.l10n.parseTimestamp(yearsLater(f.day, -2) + " 00:00:00", "yyyy-MM-dd HH:mm:ss")
        f.classId = asUser(f.users.financeadmin, () =>
            call(books + "store#Class", {
                organizationPartyId: f.org,
                classEnumId: "AsClsTruck",
                assetTypeEnumId: "AstTpEquipment",
                usefulLifeYears: 5,
                salvagePercent: "10",
                depreciationTypeEnumId: "DtpStraightLine",
                fromDate: f.twoYearsAgo,
                changeReason: "Trucks over five years"
            })
        ).fixedAssetClassId
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
})

feature("a finance administrator starts a class version that ends the one before; GL posting cannot", {
    when() {
        const version = {
            organizationPartyId: f.org,
            fixedAssetClassId: f.classId,
            usefulLifeYears: 6,
            fromDate: ec.l10n.parseTimestamp(yearsLater(f.day, -1) + " 00:00:00", "yyyy-MM-dd HH:mm:ss"),
            changeReason: "Trucks last six years"
        }
        const glRefusal = asUser(f.users.gl, () => rejected("store#Class", version))
        const stored = asUser(f.users.financeadmin, () => call(books + "store#Class", version))
        const overlap = asUser(f.users.financeadmin, () =>
            rejected("store#Class", {
                organizationPartyId: f.org,
                classEnumId: "AsClsTruck",
                usefulLifeYears: 4,
                depreciationTypeEnumId: "DtpStraightLine",
                changeReason: "A second current version"
            })
        )
        const old = one("mantle.product.asset.FixedAssetClass", {fixedAssetClassId: f.classId})
        const audit = Array.from(
            ec.entity
                .find("moqui.entity.EntityAuditLog")
                .condition({changedEntityName: "mantle.product.asset.FixedAssetClass", changedFieldName: "thruDate"})
                .disableAuthz()
                .list()
        ).map(row => row.pkPrimaryValue + " " + row.changeReason)
        f.classId = stored.fixedAssetClassId
        return {glRefusal, old, version, overlap, audit, current: one("mantle.product.asset.FixedAssetClass", stored)}
    },
    then({glRefusal, old, version, overlap, audit, current}) {
        glRefusal.includes("PERMISSION_DENIED")
        Number(old.thruDate) == Number(version.fromDate)
        current.usefulLifeYears == 6 && toDecimal(current.salvagePercent).toNumber() == 10
        overlap.includes("CLASS_OVERLAP")
        audit.includes(old.fixedAssetClassId + " Trucks last six years")
    }
})

feature("an asset is capitalized from its class's version on its in-service day, once per asset", {
    when() {
        const capitalize = {assetId: "P12_TRUCK", classEnumId: "AsClsTruck", acquireCost: "12000", operationKey: "p12-cap-truck"}
        const readRefusal = asUser(f.users.read, () => rejected("capitalize#Asset", capitalize))
        // not yet on the books: no net book value beside "Not capitalized" (ACC-UI-012)
        const before = asUser(f.users.gl, () => call(books + "get#AssetBook", {assetId: "P12_TRUCK"}).asset)
        const first = asUser(f.users.gl, () => call(books + "capitalize#Asset", capitalize))
        const retry = asUser(f.users.gl, () => call(books + "capitalize#Asset", capitalize))
        const again = asUser(f.users.gl, () =>
            rejected("capitalize#Asset", Object.assign({}, capitalize, {operationKey: "p12-cap-truck-2"}))
        )
        asUser(f.users.gl, () => {
            for (const [id, cost, life] of [
                ["VAN", "3600", 3],
                ["PRESS", "5000", 5]
            ])
                call(books + "capitalize#Asset", {
                    assetId: "P12_" + id,
                    acquireCost: cost,
                    usefulLifeYears: life,
                    depreciationTypeEnumId: "DtpStraightLine",
                    operationKey: "p12-cap-" + id
                })
        })
        const event = one("mantle.product.asset.AssetBookEvent", {assetBookEventId: first.assetBookEventId})
        const after = asUser(f.users.gl, () => call(books + "get#AssetBook", {assetId: "P12_TRUCK"}).asset)
        return {readRefusal, before, after, first, retry, again, truck: asset("P12_TRUCK"), event}
    },
    then({readRefusal, before, after, first, retry, again, truck, event}) {
        readRefusal.includes("PERMISSION_DENIED")
        before.capitalized == false && before.netBook == null
        after.capitalized == true && toDecimal(after.netBook).toNumber() == 12000
        lines(first.acctgTransId) == "C 139100000 12000, D 131100000 12000"
        retry.alreadyApplied == true && retry.assetBookEventId == first.assetBookEventId
        again.includes("ALREADY_CAPITALIZED")
        truck.classEnumId == "AsClsTruck" && toDecimal(truck.salvageValue).toNumber() == 1200
        truck.depreciationTypeEnumId == "DtpStraightLine"
        calendar(truck.expectedEndOfLife) == yearsLater(f.day, 6)
        event.eventTypeEnumId == "AbeCapitalize" && event.fixedAssetClassId == f.classId
    }
})

feature("a month's depreciation posts each asset once; one fails to calculate, one to post, and the rest post", {
    when() {
        // the press's expense account takes no postings: its depreciation is refused by the posting guard
        const own = one("mantle.ledger.config.AssetTypeGlAccount", {assetId: "P12_PRESS"})
        call("update#mantle.ledger.config.AssetTypeGlAccount", {
            assetTypeGlAccountId: own.assetTypeGlAccountId,
            depreciationGlAccountId: "131000000"
        })
        return asUser(f.users.gl, () => {
            const preview = call(books + "preview#Depreciation", {organizationPartyId: f.org, timePeriodId: f.monthId})
            const shown = call(books + "get#DepreciationPreview", {periodRunId: preview.periodRunId})
            const posted = call(books + "post#Depreciation", {
                periodRunId: preview.periodRunId,
                calculationVersion: preview.calculationVersion,
                operationKey: "p12-dep-" + preview.periodRunId
            })
            const again = call(books + "preview#Depreciation", {organizationPartyId: f.org, timePeriodId: f.monthId})
            const results = Array.from(
                ec.entity
                    .find("mantle.ledger.transaction.AccountingPeriodRunResult")
                    .condition({accountingPeriodRunId: preview.periodRunId})
                    .disableAuthz()
                    .list()
            )
            const status = Object.fromEntries(results.map(r => [r.recordId, r.statusId]))
            const truckRow = one("mantle.product.asset.AssetDepreciation", {assetId: "P12_TRUCK", timePeriodId: f.monthId})
            return {preview, shown, posted, again, status, results, truckRow}
        })
    },
    then({preview, shown, posted, again, status, results, truckRow}) {
        preview.resultCount == 5 && preview.failedCount == 1
        shown.results.find(r => r.recordId == "P12_TRUCK").endingNetBook.toNumber() == 11850
        // the rows are keyed by accountingPeriodRunId and periodRunResultSeqId; the answers keep periodRunId and resultSeqId
        shown.run.periodRunId == preview.periodRunId && shown.results.every(r => r.periodRunId == preview.periodRunId && r.resultSeqId)
        results.every(r => r.accountingPeriodRunId == preview.periodRunId && r.periodRunResultSeqId)
        posted.statusId == "PrnPartial" && posted.postedCount == 3 && posted.failedCount == 1
        status["P12_TRUCK"] == "PrrPosted" && status["P12_VAN"] == "PrrPosted" && status["P12_OLD"] == "PrrPosted"
        status["P12_PRESS"] == "PrrFailed" && status["P12_PRINTER"] == "PrrFailed"
        results.find(r => r.recordId == "P12_PRESS").failureCode == "ENTRY_INVALID"
        toDecimal(truckRow.monthlyDepreciation).toNumber() == 150 && lines(truckRow.acctgTransId) == "C 182000000 150, D 672000000 150"
        toDecimal(asset("P12_VAN").depreciation).toNumber() == 100
        one("mantle.product.asset.AssetDepreciation", {assetId: "P12_PRESS", timePeriodId: f.monthId}) == null
        asset("P12_PRESS").depreciation == null
        // each asset-month once: only the two that did not post are left
        again.resultCount == 2
    }
})

feature("a depreciation that goes to the error journal leaves no depreciation row or amount (F38)", {
    when() {
        call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: f.org, settings: {postingGuardEnabled: "N"}, changeReason: "Spec switch"})
        try {
            const out = call("mantle.ledger.AssetAutoPostServices.calculateAndPost#FixedAssetDepreciation", {
                assetId: "P12_PRESS",
                timePeriodId: f.monthId
            })
            return {
                out,
                unposted: ec.entity
                    .find("mantle.ledger.transaction.AcctgTrans")
                    .condition({assetId: "P12_PRESS", acctgTransTypeEnumId: "AttDepreciation", isPosted: "N"})
                    .disableAuthz()
                    .count(),
                row: one("mantle.product.asset.AssetDepreciation", {assetId: "P12_PRESS", timePeriodId: f.monthId}),
                press: asset("P12_PRESS")
            }
        } finally {
            call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: f.org, settings: {postingGuardEnabled: "Y"}, changeReason: "Spec switch"})
        }
    },
    then({out, unposted, row, press}) {
        // its unposted transaction is removed too (F260)
        out.acctgTransId == null && unposted == 0
        row == null && press.depreciation == null
    }
})

feature("a run whose only failure is at calculation is posted with failures (F259)", {
    when() {
        const own = one("mantle.ledger.config.AssetTypeGlAccount", {assetId: "P12_PRESS"})
        call("update#mantle.ledger.config.AssetTypeGlAccount", {
            assetTypeGlAccountId: own.assetTypeGlAccountId,
            depreciationGlAccountId: "672000000"
        })
        return asUser(f.users.gl, () => {
            const preview = call(books + "preview#Depreciation", {
                organizationPartyId: f.org,
                timePeriodId: f.monthId,
                assetIdList: ["P12_PRESS", "P12_PRINTER"]
            })
            const posted = call(books + "post#Depreciation", {
                periodRunId: preview.periodRunId,
                calculationVersion: preview.calculationVersion,
                operationKey: "p12-dep2-" + preview.periodRunId
            })
            const run = one("mantle.ledger.transaction.AccountingPeriodRun", {accountingPeriodRunId: preview.periodRunId})
            return {preview, posted, run}
        })
    },
    then({preview, posted, run}) {
        preview.resultCount == 2 && preview.failedCount == 1
        posted.statusId == "PrnPartial" && posted.postedCount == 1 && posted.failedCount == 0
        run.failedCount == 1
        toDecimal(asset("P12_PRESS").depreciation).toNumber() == 83.33
    }
})

feature("an adjustment changes the book from its day; a read user cannot", {
    when() {
        const adjust = {
            assetId: "P12_PRESS",
            costChange: "500",
            usefulLifeChange: 1,
            changeReason: "Rebuilt motor",
            operationKey: "p12-adj-press"
        }
        const before = asset("P12_PRESS")
        const readRefusal = asUser(f.users.read, () => rejected("adjust#AssetBook", adjust))
        const adjusted = asUser(f.users.gl, () => call(books + "adjust#AssetBook", adjust))
        return {readRefusal, adjusted, before, after: asset("P12_PRESS")}
    },
    then({readRefusal, adjusted, before, after}) {
        readRefusal.includes("PERMISSION_DENIED")
        lines(adjusted.acctgTransId) == "C 139100000 500, D 131100000 500"
        adjusted.netBookBefore.toNumber() == 4916.67 && adjusted.netBookAfter.toNumber() == 5416.67
        calendar(after.expectedEndOfLife) ==
            yearsLater(calendar(before.expectedEndOfLife), 1)
    }
})

feature("a sale disposes at a gain, a scrap at a loss, and the sale is reversed in an open period", {
    when() {
        return asUser(f.users.gl, () => {
            const sale = call(books + "dispose#Asset", {
                assetId: "P12_VAN",
                disposalTypeEnumId: "AdtSale",
                proceedsAmount: "4000",
                buyerPartyId: f.customer,
                changeReason: "Sold to a customer",
                operationKey: "p12-sell-van"
            })
            const scrap = call(books + "dispose#Asset", {
                assetId: "P12_PRESS",
                disposalTypeEnumId: "AdtScrap",
                changeReason: "Scrapped",
                operationKey: "p12-scrap-press"
            })
            const twice = rejected("dispose#Asset", {
                assetId: "P12_PRESS",
                disposalTypeEnumId: "AdtScrap",
                changeReason: "Scrapped again",
                operationKey: "p12-scrap-press-2"
            })
            const disposedVan = call(books + "get#AssetBook", {assetId: "P12_VAN"}).asset
            const reversal = call(books + "reverse#AssetBookEvent", {
                assetBookEventId: sale.assetBookEventId,
                changeReason: "The buyer withdrew",
                operationKey: "p12-rev-van"
            })
            const reversedTwice = rejected("reverse#AssetBookEvent", {
                assetBookEventId: sale.assetBookEventId,
                changeReason: "Again",
                operationKey: "p12-rev-van-2"
            })
            const truckEvent = ec.entity
                .find("mantle.product.asset.AssetBookEvent")
                .condition({assetId: "P12_TRUCK", eventTypeEnumId: "AbeCapitalize"})
                .disableAuthz()
                .one()
            const depreciated = rejected("reverse#AssetBookEvent", {
                assetBookEventId: truckEvent.assetBookEventId,
                changeReason: "Undo",
                operationKey: "p12-rev-truck"
            })
            const restoredVan = call(books + "get#AssetBook", {assetId: "P12_VAN"}).asset
            // a list's page of assets gets the same values in one call (ACC-UI-043)
            const page = call(books + "get#AssetBookValues", {
                assetList: ["P12_VAN", "P12_PRESS", "P12_LAPTOP"].map(asset)
            }).bookValues
            return {sale, scrap, twice, disposedVan, restoredVan, page, reversal, reversedTwice, depreciated}
        })
    },
    then({sale, scrap, twice, disposedVan, restoredVan, page, reversal, reversedTwice, depreciated}) {
        sale.gainLossAmount.toNumber() == 500
        lines(sale.acctgTransId) == "C 131100000 3600, C 814100000 500, D 182000000 100, D 253100000 4000"
        scrap.gainLossAmount.toNumber() == -5416.67
        lines(scrap.acctgTransId) == "C 131100000 5500, D 182000000 83.33, D 793100000 5416.67"
        twice.includes("ALREADY_DISPOSED")
        disposedVan.disposed && disposedVan.netBook.eq(0)
        !restoredVan.disposed && restoredVan.netBook.eq(3500)
        page.P12_VAN.netBook.eq(3500) && page.P12_VAN.stateText == restoredVan.stateText && page.P12_VAN.stateText == "In service"
        page.P12_PRESS.disposed && page.P12_PRESS.netBook.eq(0) && page.P12_PRESS.stateText == "Disposed"
        page.P12_LAPTOP.capitalized == false && page.P12_LAPTOP.netBook == null && page.P12_LAPTOP.stateText == "Not capitalized"
        lines(reversal.acctgTransId) == "C 182000000 100, C 253100000 4000, D 131100000 3600, D 814100000 500"
        one("mantle.ledger.transaction.AcctgTrans", {acctgTransId: reversal.acctgTransId}).reverseOfAcctgTransId ==
            sale.acctgTransId
        reversedTwice.includes("EVENT_REVERSED")
        depreciated.includes("EVENT_DEPRECIATED")
    }
})

feature("a disposal waits for the months before it; disposed and capitalized assets refuse repair and runs (F257, F258)", {
    when() {
        return {
            due: asUser(f.users.gl, () =>
                rejected("dispose#Asset", {
                    assetId: "P12_OLD",
                    disposalTypeEnumId: "AdtScrap",
                    changeReason: "Scrapped",
                    operationKey: "p12-scrap-old"
                })
            ),
            disposedRun: asUser(f.users.gl, () =>
                call(books + "preview#Depreciation", {
                    organizationPartyId: f.org,
                    timePeriodId: f.monthId,
                    assetIdList: ["P12_PRESS"]
                })
            ),
            disposedRepair: asUser(f.users.financeadmin, () =>
                rejected("repair#AcquireCost", {
                    assetId: "P12_PRESS",
                    acquireCost: "6000",
                    changeReason: "Wrong cost",
                    operationKey: "p12-fix-press"
                })
            ),
            capitalizedRepair: asUser(f.users.financeadmin, () =>
                rejected("repair#AcquireCost", {
                    assetId: "P12_TRUCK",
                    acquireCost: "13000",
                    changeReason: "Wrong cost",
                    operationKey: "p12-fix-truck"
                })
            ),
            unpostedReceipt: asUser(f.users.gl, () =>
                rejected("capitalize#Asset", {
                    assetId: "P12_UNPOSTED",
                    acquireCost: "700",
                    usefulLifeYears: 3,
                    depreciationTypeEnumId: "DtpStraightLine",
                    operationKey: "p12-cap-unposted"
                })
            )
        }
    },
    then({due, disposedRun, disposedRepair, capitalizedRepair, unpostedReceipt}) {
        due.includes("DEPRECIATION_DUE") && due.includes("Last month")
        disposedRun.resultCount == 0
        disposedRepair.includes("ASSET_DISPOSED")
        capitalizedRepair.includes("ASSET_CAPITALIZED")
        unpostedReceipt.includes("RECEIPT_NOT_POSTED")
    }
})

feature("a closed month refuses depreciation, capitalization and an acquire cost repair of its postings", {
    when() {
        return {
            run: asUser(f.users.gl, () =>
                rejected("preview#Depreciation", {organizationPartyId: f.org, timePeriodId: f.lastMonthId})
            ),
            capitalize: asUser(f.users.gl, () =>
                rejected("capitalize#Asset", {
                    assetId: "P12_PRINTER",
                    inServiceDate: f.lastMonthDay,
                    acquireCost: "800",
                    usefulLifeYears: 3,
                    depreciationTypeEnumId: "DtpStraightLine",
                    operationKey: "p12-cap-printer"
                })
            ),
            glRepair: asUser(f.users.gl, () =>
                rejected("repair#AcquireCost", {
                    assetId: "P12_PRINTER",
                    acquireCost: "800",
                    changeReason: "Cost found",
                    operationKey: "p12-fix-printer"
                })
            ),
            closedRepair: asUser(f.users.financeadmin, () =>
                rejected("repair#AcquireCost", {
                    assetId: "P12_RCV",
                    acquireCost: "2100",
                    changeReason: "Freight left out",
                    operationKey: "p12-fix-old"
                })
            ),
            repaired: asUser(f.users.financeadmin, () =>
                call(books + "repair#AcquireCost", {
                    assetId: "P12_PRINTER",
                    acquireCost: "800",
                    changeReason: "Cost found",
                    operationKey: "p12-fix-printer"
                })
            )
        }
    },
    then({run, capitalize, glRepair, closedRepair, repaired}) {
        run.includes("PERIOD_CLOSED")
        capitalize.includes("PERIOD_CLOSED")
        glRepair.includes("PERMISSION_DENIED")
        closedRepair.includes("PERIOD_CLOSED")
        toDecimal(asset("P12_PRINTER").acquireCost).toNumber() == 800
        one("mantle.product.asset.AssetBookEvent", {assetBookEventId: repaired.assetBookEventId}).eventTypeEnumId ==
            "AbeCostRepair"
    }
})

feature("a class added today applies to an asset in service today (F261)", {
    when() {
        asUser(f.users.financeadmin, () =>
            call(books + "store#Class", {
                organizationPartyId: f.org,
                classEnumId: "AsClsLaptop",
                usefulLifeYears: 3,
                depreciationTypeEnumId: "DtpStraightLine",
                changeReason: "Laptops over three years"
            })
        )
        const capitalized = asUser(f.users.gl, () =>
            call(books + "capitalize#Asset", {
                assetId: "P12_LAPTOP",
                classEnumId: "AsClsLaptop",
                acquireCost: "1500",
                operationKey: "p12-cap-laptop"
            })
        )
        return {capitalized, laptop: asset("P12_LAPTOP")}
    },
    then({capitalized, laptop}) {
        capitalized.assetBookEventId != null
        calendar(laptop.expectedEndOfLife) == yearsLater(f.day, 3)
    }
})

feature("an asset sold on a posted invoice line ends its life and is not depreciated again (F262)", {
    when() {
        asUser(f.users.gl, () =>
            call(books + "capitalize#Asset", {
                assetId: "P12_SOLD",
                acquireCost: "1000",
                usefulLifeYears: 2,
                depreciationTypeEnumId: "DtpStraightLine",
                operationKey: "p12-cap-sold"
            })
        )
        const made = call("create#mantle.account.invoice.Invoice", {
            invoiceTypeEnumId: "InvoiceSales",
            fromPartyId: f.org,
            toPartyId: f.customer,
            statusId: "InvoiceInProcess",
            invoiceDate: f.timestamp,
            accountingDate: f.day,
            currencyUomId: "USD"
        })
        call("mantle.account.InvoiceServices.create#InvoiceItem", {
            invoiceId: made.invoiceId,
            itemTypeEnumId: "ItemAsset",
            assetId: "P12_SOLD",
            quantity: "1",
            amount: "900",
            description: "Sold asset"
        })
        call("update#mantle.account.invoice.Invoice", {
            invoiceId: made.invoiceId,
            lastUpdatedStamp: one("mantle.account.invoice.Invoice", {invoiceId: made.invoiceId}).lastUpdatedStamp,
            statusId: "InvoiceFinalized"
        })
        const run = asUser(f.users.gl, () =>
            call(books + "preview#Depreciation", {
                organizationPartyId: f.org,
                timePeriodId: f.monthId,
                assetIdList: ["P12_SOLD"]
            })
        )
        return {sold: asset("P12_SOLD"), run}
    },
    then({sold, run}) {
        calendar(sold.actualEndOfLife) == f.day
        run.resultCount == 0
    }
})

// Big-Reviews1 3.6: a month's depreciation has its currency's digits
feature("a yen asset depreciates in whole yen and a dinar asset to three decimals; what months at two digits left ends at zero", {
    when() {
        const month = (id, acquireCostUomId, acquireCost, extra = {}) => {
            newAsset("P12_" + id, {
                acquireCost,
                acquireCostUomId,
                acquiredDate: f.twoYearsAgo,
                expectedEndOfLife: yearsLater(f.day, 1),
                depreciationTypeEnumId: "DtpStraightLine",
                ...extra
            })
            const out = call("mantle.ledger.AssetAutoPostServices.calculate#FixedAssetDepreciation", {assetId: "P12_" + id, transactionDate: f.timestamp})
            return [out.annualDepreciation, out.monthlyDepreciation].map(value => toDecimal(value).toNumber()).join()
        }
        return {
            yen: month("YEN", "JPY", "100000"),
            dinar: month("DINAR", "KWD", "100"),
            dollar: month("DOLLAR", "USD", "100"),
            // no currency of its own: its owner's, dollars
            unnamed: month("UNNAMED", null, "100"),
            // 99,999.66 taken by months at two digits: the last month takes the 0.34 left
            last: month("YEN_LAST", "JPY", "100000", {depreciation: "99999.66"})
        }
    },
    then({yen, dinar, dollar, unnamed, last}) {
        yen == "33333,2778"
        dinar == "33.333,2.778"
        dollar == "33.33,2.78" && unnamed == dollar
        last == "33333,0.34"
    }
})

feature("an asset's last month takes what rounding left of the months before, not of months never posted", {
    when() {
        // acquired in June 2026 and ending in June: May of its last year is its last month, the months before are posted
        const last = (id, acquireCostUomId, acquireCost, years, method, yearBeginDepreciation, depreciation, year = 2026 + years) => {
            newAsset("P12_" + id, {
                acquireCost,
                acquireCostUomId,
                acquiredDate: ec.l10n.parseTimestamp("2026-06-15 12:00:00", "yyyy-MM-dd HH:mm:ss"),
                expectedEndOfLife: 2026 + years + "-06-15",
                depreciationTypeEnumId: method,
                yearBeginDepreciation,
                depreciation
            })
            const out = call("mantle.ledger.AssetAutoPostServices.calculate#FixedAssetDepreciation", {
                assetId: "P12_" + id,
                transactionDate: ec.l10n.parseTimestamp(year + "-05-31 12:00:00", "yyyy-MM-dd HH:mm:ss")
            })
            return [out.isLastYearPeriod, toDecimal(out.monthlyDepreciation).toNumber(), toDecimal(out.netBookValue).toNumber()].join()
        }
        return {
            straight: last("YEN_SL", "JPY", "1000000", 9, "DtpStraightLine", "888888", "990713"),
            declining: last("YEN_DDB", "JPY", "100000", 5, "DtpDoubleDeclining", "87040", "98916"),
            digits: last("YEN_SYD", "JPY", "1000000", 10, "DtpSumYearsDigits", "981818", "998481"),
            // declining over two years takes the whole cost in the first
            twoYears: last("YEN_DDB2", "JPY", "100000", 2, "DtpDoubleDeclining", "0", "91663", 2027),
            // two months of the last year were not posted
            missed: last("YEN_MISSED", "JPY", "1000000", 9, "DtpStraightLine", "888888", "972195"),
            dollar: last("DOLLAR_SL", "USD", "1000000", 7, "DtpStraightLine", "857142.84", "988095.08")
        }
    },
    then({straight, declining, digits, twoYears, missed, dollar}) {
        straight == "true,9287,9287"
        declining == "true,1084,1084"
        digits == "true,1519,1519"
        twoYears == "true,8337,8337"
        missed == "true,9259,27805"
        dollar == "true,11904.92,11904.92"
    }
})

feature("a depreciation year runs between the anniversaries of the end of life, wherever it is in the month and the year", {
    when() {
        const {yearOf} = ec.resource.script("component://mr-mantle/service/mantle/ledger/DepreciationYears.js")
        // the months posted on their last day, or another, with each number of years remaining, and the last months of the years
        const life = (acquiredDay, endDay, postingDate) => {
            const [year, month] = acquiredDay.split("-").map(Number)
            const months = {},
                lastMonths = []
            for (let i = 0; i < 40; i++) {
                const lastDay = new Date(Date.UTC(year, month + i, 0)).toISOString().slice(0, 10)
                const day = postingDate ? lastDay.slice(0, 8) + postingDate : lastDay
                const {yearsRemaining, isLastYearPeriod} = yearOf(acquiredDay, endDay, day)
                months[yearsRemaining] = (months[yearsRemaining] || 0) + 1
                if (isLastYearPeriod) lastMonths.push(day.slice(2, 7))
            }
            return [months[3], months[2], months[1], months[0]].join() + " " + lastMonths.join()
        }
        return {
            middle: life("2026-06-15", "2029-06-15"),
            january: life("2026-01-15", "2029-01-15"),
            first: life("2026-07-01", "2029-07-01"),
            last: life("2026-12-31", "2029-12-31"),
            leapDay: life("2029-02-28", "2032-02-29"),
            // ends given as the last day of the last year, not its anniversary
            calendar: life("2026-01-01", "2028-12-31"),
            lastOfJune: life("2026-07-01", "2029-06-30"),
            years: [
                ["2027-01-01", "2031-12-31"],
                ["2027-01-01", "2032-01-01"],
                ["2027-01-01", "2031-12-30"],
                ["2027-01-01", "2027-12-31"]
            ].map(([acquiredDay, endDay]) => yearOf(acquiredDay, endDay, "2027-01-31").usefulLifeYears).join(),
            // posted before the day of the month that the asset was acquired on
            fifteenth: life("2026-06-16", "2029-06-16", "15")
        }
    },
    then({middle, january, first, last, leapDay, calendar, lastOfJune, years, fifteenth}) {
        middle == "12,12,12,4 27-05,28-05,29-05"
        january == "12,12,12,4 26-12,27-12,28-12"
        first == "12,12,12,4 27-06,28-06,29-06"
        last == "12,12,12,4 27-11,28-11,29-11"
        leapDay == "12,12,12,4 30-01,31-01,32-01"
        calendar == "12,12,12,4 26-12,27-12,28-12"
        lastOfJune == first
        years == "5,5,4,1"
        fifteenth == middle
    }
})

feature("a life that ends on the last day of a year takes the whole of it, and a year the month before moved is not moved twice", {
    when() {
        const {addDays} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
        const values = (acquiredDay, expectedEndOfLife) => ({
            acquireCostUomId: "USD",
            acquiredDate: ec.l10n.parseTimestamp(acquiredDay + " 12:00:00", "yyyy-MM-dd HH:mm:ss"),
            expectedEndOfLife,
            depreciationTypeEnumId: "DtpStraightLine"
        })
        newAsset("P12_CALENDAR", {...values("2027-01-01", "2031-12-31"), acquireCost: "18500", salvageValue: "1500"})
        const out = call("mantle.ledger.AssetAutoPostServices.calculate#FixedAssetDepreciation", {
            assetId: "P12_CALENDAR",
            transactionDate: ec.l10n.parseTimestamp("2027-01-31 12:00:00", "yyyy-MM-dd HH:mm:ss")
        })
        // three years whose second ends with this month, and was moved by the month before when the end was a day earlier
        const nextMonth = addDays(f.day.slice(0, 8) + "28", 4).slice(0, 8) + "01"
        newAsset("P12_MOVED_EARLY", {
            ...values(yearsLater(nextMonth, -2), addDays(yearsLater(nextMonth, 1), -1)),
            acquireCost: "36000",
            yearBeginDepreciation: "24000",
            depreciation: "23000"
        })
        call("create#mantle.product.asset.AssetDepreciation", {
            assetId: "P12_MOVED_EARLY",
            timePeriodId: f.lastMonthId,
            monthlyDepreciation: "1000",
            annualDepreciation: "12000",
            isLastYearPeriod: "Y"
        })
        call("mantle.ledger.AssetAutoPostServices.calculateAndPost#FixedAssetDepreciation", {
            assetId: "P12_MOVED_EARLY",
            timePeriodId: f.monthId
        })
        const row = one("mantle.product.asset.AssetDepreciation", {assetId: "P12_MOVED_EARLY", timePeriodId: f.monthId})
        return {
            calendar: [out.usefulLifeYears, toDecimal(out.annualDepreciation), toDecimal(out.monthlyDepreciation)].join(),
            row,
            moved: asset("P12_MOVED_EARLY")
        }
    },
    then({calendar, row, moved}) {
        calendar == "5,3400,283.33"
        row.isLastYearPeriod == "Y" && toDecimal(row.monthlyDepreciation).toNumber() == 1000
        toDecimal(moved.depreciation).toNumber() == 24000
        toDecimal(moved.yearBeginDepreciation).toNumber() == 24000
    }
})

feature("a year's last month keeps its year's digits, and by them nothing is posted after the end of life", {
    when() {
        newAsset("P12_DIGITS", {
            acquireCost: "60000",
            acquireCostUomId: "USD",
            acquiredDate: ec.l10n.parseTimestamp("2026-07-01 12:00:00", "yyyy-MM-dd HH:mm:ss"),
            expectedEndOfLife: "2029-07-01",
            depreciationTypeEnumId: "DtpSumYearsDigits",
            yearBeginDepreciation: "50000",
            depreciation: "58000"
        })
        const month = day => {
            const out = call("mantle.ledger.AssetAutoPostServices.calculate#FixedAssetDepreciation", {
                assetId: "P12_DIGITS",
                transactionDate: ec.l10n.parseTimestamp(day + " 12:00:00", "yyyy-MM-dd HH:mm:ss")
            })
            return [out.yearsRemaining, out.isLastYearPeriod, toDecimal(out.monthlyDepreciation).toNumber()].join()
        }
        return {last: month("2029-06-30"), after: month("2029-07-31"), yearsAfter: month("2031-07-31")}
    },
    then({last, after, yearsAfter}) {
        last == "1,true,833.33"
        after == "0,false,0"
        yearsAfter == "0,false,0"
    }
})

feature("an asset whose earlier years never moved its year's begin declines from what was posted; others keep theirs", {
    when() {
        // five years by the double declining balance, whose third year begins with this month
        const begin = f.day.slice(0, 8) + "01"
        const declining = (id, yearBeginDepreciation, depreciation, months) => {
            const assetId = "P12_" + id
            newAsset(assetId, {
                acquireCost: "10000",
                acquireCostUomId: "USD",
                acquiredDate: ec.l10n.parseTimestamp(yearsLater(begin, -2) + " 12:00:00", "yyyy-MM-dd HH:mm:ss"),
                expectedEndOfLife: yearsLater(begin, 3),
                depreciationTypeEnumId: "DtpDoubleDeclining",
                yearBeginDepreciation,
                depreciation
            })
            for (const [timePeriodId, isLastYearPeriod] of months)
                call("create#mantle.product.asset.AssetDepreciation", {
                    assetId,
                    timePeriodId,
                    monthlyDepreciation: "333.33",
                    annualDepreciation: "4000",
                    isLastYearPeriod
                })
            const out = call("mantle.ledger.AssetAutoPostServices.calculate#FixedAssetDepreciation", {
                assetId,
                transactionDate: f.timestamp
            })
            return [
                out.yearsRemaining,
                toDecimal(out.annualDepreciation).toNumber(),
                toDecimal(out.monthlyDepreciation).toNumber()
            ].join()
        }
        const notMoved = declining("NOT_MOVED", "0", "8000", [[f.lastMonthId, "N"]])
        const inYear = declining("IN_YEAR", "0", "8333.33", [
            [f.lastMonthId, "N"],
            [f.monthId, "N"]
        ])
        const moved = declining("MOVED", "6400", "7000", [[f.lastMonthId, "Y"]])
        const given = declining("GIVEN", "6400", "7000", [])
        call("mantle.ledger.AssetAutoPostServices.calculateAndPost#FixedAssetDepreciation", {
            assetId: "P12_NOT_MOVED",
            timePeriodId: f.monthId
        })
        const row = one("mantle.product.asset.AssetDepreciation", {assetId: "P12_NOT_MOVED", timePeriodId: f.monthId})
        return {notMoved, inYear, moved, given, posted: asset("P12_NOT_MOVED"), row}
    },
    then({notMoved, inYear, moved, given, posted, row}) {
        notMoved == "3,800,66.67"
        inYear == notMoved
        moved == "3,1440,120" && given == moved
        toDecimal(posted.yearBeginDepreciation).toNumber() == 8000 && toDecimal(posted.depreciation).toNumber() == 8066.67
        toDecimal(row.yearBeginDepreciation).toNumber() == 8000
    }
})

feature("the month acquired and a year's last month posted late move no year twice, on the posting day of a run of all assets", {
    when() {
        const org = "P12_MONTHS_ORG"
        call("create#mantle.party.Party", {partyId: org, partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.party.Organization", {partyId: org, organizationName: "P12 depreciation months"})
        call("create#mantle.party.PartyRole", {partyId: org, roleTypeId: "OrgInternal"})
        // behind UTC the run of all assets is dated the day before the month's last
        call("create#mantle.party.PartySetting", {
            partyId: org,
            partySettingTypeId: "OrganizationTimeZone",
            settingValue: "America/Chicago"
        })
        call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
            organizationPartyId: org,
            sourcePartyId: "DefaultSettings",
            baseCurrencyUomId: "USD"
        })
        const add = (assetId, acquiredDay, expectedEndOfLife, depreciationTypeEnumId, depreciation) =>
            newAsset(assetId, {
                ownerPartyId: org,
                acquireCost: "36000",
                acquireCostUomId: "USD",
                acquiredDate: ec.l10n.parseTimestamp(acquiredDay + " 12:00:00", "yyyy-MM-dd HH:mm:ss"),
                expectedEndOfLife,
                depreciationTypeEnumId,
                depreciation
            })
        // May is the last month of the first year of one asset, whose ten months before April are posted, and the other is
        // acquired on the last day of April
        add("P12_LATE", "2021-06-15", "2024-06-15", "DtpDoubleDeclining", "20000")
        add("P12_LAST_DAY", "2022-04-30", "2025-04-30", "DtpStraightLine", "0")
        const posted = {P12_LATE: [], P12_LAST_DAY: []}
        for (const thruDate of ["2022-04-30", "2022-06-30", "2022-05-31", "2022-07-31"]) {
            const timePeriodId = "P12_" + thruDate.slice(0, 7)
            call("create#mantle.party.time.TimePeriod", {
                timePeriodId,
                partyId: org,
                timePeriodTypeId: "FiscalMonth",
                periodName: timePeriodId,
                fromDate: thruDate.slice(0, 8) + "01",
                thruDate,
                isClosed: "N"
            })
            call("mantle.ledger.AssetAutoPostServices.calculateAndPost#AllFixedAssetDepreciations", {timePeriodId})
            for (const assetId in posted) {
                const row = one("mantle.product.asset.AssetDepreciation", {assetId, timePeriodId})
                posted[assetId].push([row.yearsRemaining, row.isLastYearPeriod, toDecimal(row.monthlyDepreciation).toNumber()].join(" "))
            }
        }
        return {late: posted.P12_LATE.join(), lastDay: posted.P12_LAST_DAY.join()}
    },
    then({late, lastDay}) {
        late == "3 N 2000,2 N 2000,3 Y 2000,2 N 666.67"
        lastDay == "3 N 1000,3 N 1000,3 N 1000,3 N 1000"
    }
})

feature("a disposal does not wait for months that post nothing: it takes what the asset had left at its end of life", {
    when() {
        call("update#mantle.product.asset.Asset", {
            assetId: "P12_OLD",
            // the middle of the month, so that its life is never two full years, as on the first of a month
            acquiredDate: ec.l10n.parseTimestamp(yearsLater(f.day, -2).slice(0, 8) + "15 00:00:00", "yyyy-MM-dd HH:mm:ss"),
            expectedEndOfLife: f.lastMonthDay,
            depreciationTypeEnumId: "DtpSumYearsDigits",
            depreciation: "1900"
        })
        return asUser(f.users.gl, () =>
            call(books + "dispose#Asset", {
                assetId: "P12_OLD",
                disposalTypeEnumId: "AdtScrap",
                changeReason: "Scrapped",
                operationKey: "p12-scrap-old-ended"
            })
        )
    },
    then(scrap) {
        scrap.gainLossAmount.toNumber() == -100
    }
})
