// The depreciation years of a fixed asset (calculate# and post#FixedAssetDepreciation in AssetAutoPostServices). A year runs from
// one anniversary of the expected end of life to the next, whatever the calendar year, and is counted in months: a month's
// posting is in the same year on any day of it (a run may be dated on another day than the month's last). Days are yyyy-MM-dd
// texts: a Timestamp (acquiredDate, a transaction's date) is the book day of the organization that owns the asset, whoever asks
// and wherever the server runs.
// hemp: mr-mantle:process/RunPeriodCalculation
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, rows, bookDay, calendarDateText, addDays} = lib

// The day a life ends. One given as the last day of its last year, the day before an anniversary of the day acquired (Jan 1 to
// Dec 31), ends on that anniversary: the year is whole, and its last month is posted.
function endOfLife(acquiredDay, endDay) {
    const next = addDays(endDay, 1)
    return next > acquiredDay && next.slice(5) === acquiredDay.slice(5) ? next : endDay
}

// The year a posting day is in. yearsRemaining counts it: 1 in the last year, 0 from the month of the end of life (endOfLife) on.
// isLastYearPeriod: the month is the last of its year. The month acquired is posted and that of the end of life is not, 12 months
// for each year.
function yearOf(acquiredDay, lastDay, day) {
    const endDay = endOfLife(acquiredDay, lastDay)
    const yearIn = text => Number(text.slice(0, 4)),
        monthIn = text => yearIn(text) * 12 + Number(text.slice(5, 7))
    const monthsToEnd = monthIn(endDay) - monthIn(day)
    return {
        // whole years: a part of a year is not depreciated by itself
        usefulLifeYears: yearIn(endDay) - yearIn(acquiredDay),
        yearsRemaining: Math.max(Math.ceil(monthsToEnd / 12), 0),
        isLastYearPeriod: monthsToEnd > 0 && (monthsToEnd - 1) % 12 === 0
    }
}

// The years (by yearsRemaining) that months posted have moved Asset.yearBeginDepreciation for. A year is that of the month before
// the one that moved it: months posted before years were counted in months may have moved a year in the first month after it.
function movedYears(months, acquiredDay, endDay) {
    return new Set(
        months
            .filter(({month}) => month.isLastYearPeriod === "Y")
            .map(({day}) => yearOf(acquiredDay, endDay, addDays(day.slice(0, 8) + "01", -1)).yearsRemaining)
    )
}

// The depreciation at the begin of the year from the months posted, for an asset with an earlier year whose last month is posted
// and did not move Asset.yearBeginDepreciation (no isLastYearPeriod): the stored amount is then less than what was posted. Null for
// any other asset, whose stored amount stands: it may be given (an asset imported in the middle of a year), it is more than was
// posted when months were left out, and a year whose last month is not posted moves it when that month is. Like a year that moved
// it, a whole year counts by its annualDepreciation, so that no later month differs by the cents of the rounding.
function yearBeginOfMonths(asset, months, acquiredDay, endDay, yearsRemaining, roundingLimit) {
    const stored = toDecimal(asset.yearBeginDepreciation ?? 0),
        isMore = (amount, than) => amount.subtract(than).compare(roundingLimit) > 0
    let posted = toDecimal(asset.depreciation ?? 0)
    if (!isMore(posted, stored)) return null
    const years = new Map(),
        moved = movedYears(months, acquiredDay, endDay)
    for (const {day, month} of months) {
        const {yearsRemaining: inYear, isLastYearPeriod} = yearOf(acquiredDay, endDay, day)
        const year = years.get(inYear) || {posted: toDecimal(0), annual: null}
        year.posted = year.posted.add(month.monthlyDepreciation ?? 0)
        if (isLastYearPeriod) year.annual = month.annualDepreciation ?? 0
        years.set(inYear, year)
    }
    let byYears = stored,
        isPutRight = false
    for (const [inYear, year] of years) {
        if (inYear > yearsRemaining && moved.has(inYear)) continue
        if (inYear > yearsRemaining && year.annual != null) {
            byYears = byYears.add(year.annual)
            isPutRight = true
        } else posted = posted.subtract(year.posted)
    }
    if (!isPutRight || !isMore(posted, stored)) return null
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
// none, its owner's), the most that the rounding of its years and months may leave, half a unit for each, the depreciation at
// the begin of the year, and whether a month posted has moved the year already (isYearMoved), as where its last month was the one
// before by an end of life given since as the last day of a year, or by the rule for such a day before Dec 31, 2026.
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
    const months = postedMonths(asset)
    const ofMonths =
        year.yearsRemaining > 0 ? yearBeginOfMonths(asset, months, acquiredDay, endDay, year.yearsRemaining, roundingLimit) : null
    return {
        ...year,
        depreciationUomId,
        roundingLimit,
        yearBeginDepreciation: ofMonths ?? asset.yearBeginDepreciation ?? null,
        isYearMoved: movedYears(months, acquiredDay, endDay).has(year.yearsRemaining)
    }
}

;({yearOf, assetYear})
