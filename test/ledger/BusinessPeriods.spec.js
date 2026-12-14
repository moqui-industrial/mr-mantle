// The first period must serialize on its owner before any period exists to lock.
const glAccountCategoryId = "SPEC_BUSINESS_PERIOD"
const returnId = "SPEC_RETURN_PERIOD"
const taxAuthorityId = "SPEC_TAX_PERIOD"
const parties = ["SPEC_RETURN_OWNER1", "SPEC_RETURN_OWNER2"]
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of parties) call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
        call("create#mantle.ledger.account.GlAccountCategory", {glAccountCategoryId, description: "Period spec"})
        call("create#mantle.other.tax.TaxAuthority", {taxAuthorityId, description: "Period spec"})
        call("create#mantle.order.return.ReturnHeader", {returnId, statusId: "ReturnCreated"})
    }
})
feature("two concurrent starts share one slot per account category, registration or return assignee", {
    when() {
        const outcomes = []
        for (const [entity, fields] of [
            ["mantle.ledger.account.GlAccountCategoryMember", {glAccountId: "224000000", glAccountCategoryId}],
            ["mantle.other.tax.TaxAuthorityParty", {partyId: parties[0], taxAuthorityId}],
            ["mantle.order.return.ReturnParty", {returnId, roleTypeId: "Assignee"}]
        ]) {
            outcomes.push(parallel(2, (i, p) => {
                ec.artifactExecution.disableAuthz()
                const row = Object.assign({fromDate: 1000 + i}, p.fields)
                if (row.returnId) row.partyId = p.parties[i]
                try {
                    call("create#" + p.entity, row)
                    return "written"
                } catch (error) {
                    ec.message.clearErrors()
                    return String(error.message)
                }
            }, {entity, fields, parties}, {transaction: false}))
        }
        return {outcomes}
    },
    then({outcomes}) {
        outcomes.every(pair => pair.includes("written"))
        outcomes.every(pair => pair.some(message => message.includes("DATED_OVERLAP")))
    }
})
