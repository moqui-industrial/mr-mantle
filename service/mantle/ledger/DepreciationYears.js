// The depreciation years of a fixed asset (calculate# and post#FixedAssetDepreciation in AssetAutoPostServices). A year runs from
// one anniversary of the expected end of life to the next, whatever the calendar year. Days are yyyy-MM-dd texts: a Timestamp
// (acquiredDate, a transaction's date) is the book day of the organization that owns the asset, whoever asks and wherever the
// server runs.
// hemp: mr-mantle:process/RunPeriodCalculation
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, bookDay, calendarDateText, addDays} = lib

const lastOfMonth = (year, month) => calendarDateText(String(Date.UTC(year, month, 0)))
// A day some months later (or earlier), at most the last of its month: Feb 29 is Feb 28 in a common year.
function plusMonths(day, months) {
    const [year, month, date] = day.split("-").map(Number)
    const last = lastOfMonth(year, month + months)
    return last.slice(0, 8) + String(Math.min(date, Number(last.slice(8)))).padStart(2, "0")
}
// The day the next month is posted on: after the last day of a month the last day of the next one, else the same day.
function nextPostingDay(day) {
    const [year, month] = day.split("-").map(Number)
    return addDays(day, 1).endsWith("-01") ? lastOfMonth(year, month + 1) : plusMonths(day, 1)
}
// The year a posting day is in. yearsRemaining counts it: 1 in the last year, 0 from the end of life on. isLastYearPeriod: the
// next month's posting is in the next year, or after the end of life. The month acquired is posted and that of the end of life is
// not, 12 months for each year.
function yearOf(acquiredDay, endDay, day) {
    const yearIn = text => Number(text.slice(0, 4))
    const calendarYears = yearIn(endDay) - yearIn(day)
    const beforeAnniversary = day < plusMonths(endDay, -12 * calendarYears)
    const yearsRemaining = Math.max(calendarYears + (beforeAnniversary ? 1 : 0), 0)
    return {
        // whole years: a part of a year is not depreciated by itself
        usefulLifeYears: yearIn(endDay) - yearIn(acquiredDay),
        yearsRemaining,
        yearBeginDay: plusMonths(endDay, -12 * yearsRemaining),
        isLastYearPeriod: yearsRemaining > 0 && nextPostingDay(day) >= plusMonths(endDay, -12 * (yearsRemaining - 1))
    }
}

// The depreciation at the begin of the year from the months posted, for an asset with an earlier year that has months and no last
// one (isLastYearPeriod): that year never moved Asset.yearBeginDepreciation, which is then less than what was posted. Null for any
// other asset, whose stored amount stands: it may be given (an asset imported in the middle of a year), and it is more than was
// posted when months were left out. Like a year that moved it, a whole year counts by its annualDepreciation, so that no later
// month differs by the cents of the rounding.
function yearBeginOfMonths(asset, acquiredDay, endDay, yearBeginDay, roundingLimit) {
    const stored = toDecimal(asset.yearBeginDepreciation ?? 0),
        isMore = (amount, than) => amount.subtract(than).compare(roundingLimit) > 0
    let posted = toDecimal(asset.depreciation ?? 0)
    if (!isMore(posted, stored)) return null
    const years = new Map()
    for (const {day, month} of postedMonths(asset)) {
        if (day >= yearBeginDay) {
            posted = posted.subtract(month.monthlyDepreciation ?? 0)
            continue
        }
        const {yearsRemaining} = yearOf(acquiredDay, endDay, day),
            year = years.get(yearsRemaining) || {isMoved: false, lastDay: ""}
        if (month.isLastYearPeriod === "Y") year.isMoved = true
        if (day > year.lastDay) Object.assign(year, {lastDay: day, annual: month.annualDepreciation ?? 0})
        years.set(yearsRemaining, year)
    }
    const notMoved = Array.from(years.values()).filter(year => !year.isMoved)
    if (!notMoved.length || !isMore(posted, stored)) return null
    const byYears = notMoved.reduce((sum, year) => sum.add(year.annual), stored)
    return isMore(byYears, posted) || isMore(posted, byYears) ? posted : byYears
}
// The asset's posted months, each with the day of its transaction (of its period's end when it names none).
function postedMonths(asset) {
    const months = rows("mantle.product.asset.AssetDepreciation", {assetId: asset.assetId})
    const transIds = months.map(month => month.acctgTransId).filter(Boolean)
    const dates = new Map()
    if (transIds.length)
        for (const trans of Array.from(
            find("mantle.ledger.transaction.AcctgTrans").condition("acctgTransId", "in", transIds).list()
        ))
            dates.set(trans.acctgTransId, trans.transactionDate)
    return months.map(month => ({
        month,
        day: dates.has(month.acctgTransId)
            ? bookDay(null, dates.get(month.acctgTransId), asset.ownerPartyId)
            : calendarDateText(one("mantle.party.time.TimePeriod", {timePeriodId: month.timePeriodId})?.thruDate)
    }))
}

// The year of an asset that a transaction's date is in (yearOf), with the currency it is posted in (the asset's or, when it has
// none, its owner's), the most that the rounding of its years and months may leave, half a unit for each, and the depreciation at
// the begin of the year.
function assetYear(asset, transactionDate) {
    const acquiredDay = bookDay(null, asset.acquiredDate, asset.ownerPartyId),
        endDay = calendarDateText(asset.expectedEndOfLife)
    const year = yearOf(acquiredDay, endDay, bookDay(null, transactionDate, asset.ownerPartyId))
    const depreciationUomId =
        asset.acquireCostUomId ||
        ec.resource
            .script("component://mr-mantle/service/mantle/ledger/OrganizationPolicies.js")
            .postingPreference(asset.ownerPartyId)?.baseCurrencyUomId ||
        null
    const digits = ec.resource
        .script("component://mr-mantle/service/mantle/account/InvoiceRounding.js")
        .digitsOf(depreciationUomId)
    const roundingLimit = toDecimal(year.usefulLifeYears)
        .multiply(13)
        .divide(2 * 10 ** digits)
    // after the end of life no year begins, and what is left goes on as it was
    const ofMonths =
        year.yearsRemaining > 0 ? yearBeginOfMonths(asset, acquiredDay, endDay, year.yearBeginDay, roundingLimit) : null
    return {...year, depreciationUomId, roundingLimit, yearBeginDepreciation: ofMonths ?? asset.yearBeginDepreciation ?? null}
}

;({yearOf, assetYear})
