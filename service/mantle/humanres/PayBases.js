// The social and medical bases of legacy pay records (EmploymentPayBasis), as PayrollServices and PayrollDocumentServices read
// and write them: the pay each tax was figured on, and its year to date.
const BASIS = "mantle.humanres.employment.EmploymentPayBasis"
const SOCIAL = "PrbsSocial",
    MEDICAL = "PrbsMedical"
// The taxable pay by basis summed over pay records: {social, medical}.
function taxableOf(payHistories) {
    const ids = Array.from(payHistories || []).map(row => row.employmentPayHistoryId)
    const totals = {[SOCIAL]: toDecimal(0), [MEDICAL]: toDecimal(0)}
    if (ids.length)
        for (const row of ec.entity.find(BASIS).condition("employmentPayHistoryId", "in", ids).disableAuthz().list())
            if (totals[row.basisEnumId]) totals[row.basisEnumId] = totals[row.basisEnumId].add(row.taxablePayAmount ?? 0)
    return {social: totals[SOCIAL], medical: totals[MEDICAL]}
}
// The bases of a new pay record, from the payroll calculation's amounts.
function store(employmentPayHistoryId, amounts) {
    for (const [basisEnumId, taxablePayAmount, taxableYtdIncome] of [
        [SOCIAL, amounts.socialTaxablePayAmount, amounts.socialTaxableYtdIncome],
        [MEDICAL, amounts.medicalTaxablePayAmount, amounts.medicalTaxableYtdIncome]
    ])
        ec.service
            .sync()
            .name("create#" + BASIS)
            .parameters({employmentPayHistoryId, basisEnumId, taxablePayAmount, taxableYtdIncome})
            .disableAuthz()
            .call()
}
;({taxableOf, store})
