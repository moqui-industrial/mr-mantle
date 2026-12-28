// A household on the server is no other company (service/mantle/party/Households.js; mr-home plan/design-core-apps.md §3.2): who
// works for every business is still who changes what every business shares, and finds a payment method that has no owner.
// Run: ./moq test mr-mantle --spec OneCompanyUnchanged
const HOME = "OCU_HOME"
const script = name => ec.resource.script("component://mr-mantle/service/mantle/" + name)

// the assertions compare whole answers: by their JSON
const same = (found, wanted) => JSON.stringify(found) === JSON.stringify(wanted)

spec({
    setupSpec() {
        login("john.doe")
        const was = ec.artifactExecution.disableAuthz()
        call("create#mantle.party.Party", {partyId: HOME, partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.party.Organization", {partyId: HOME, organizationName: "Jones Household"})
        for (const roleTypeId of ["OrgInternal", "OrgHousehold"])
            call("create#mantle.party.PartyRole", {partyId: HOME, roleTypeId})
        if (!was) ec.artifactExecution.enableAuthz()
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
    }
})

feature("who works for every business works for every organization, a household beside them or not", {
    expect() {
        const businesses = Array.from(script("party/Households.js").businessIds())
        !businesses.includes(HOME)
        businesses.length > 1
        same(script("Access.js").isEvery(businesses), true)
        same(script("Access.js").isEvery(businesses.slice(1)), false)
        !Array.from(script("ledger/AccountingPolicy.js").access("read").organizationPartyIds).includes(HOME)
    }
})
feature("a payment method with no owner is found by who works for every business, and a household's by none of them", {
    expect() {
        const businesses = Array.from(script("party/Households.js").businessIds())
        call("create#mantle.account.method.PaymentMethod", {
            paymentMethodId: "OCU_NOBODY",
            paymentMethodTypeEnumId: "PmtBankAccount"
        })
        call("create#mantle.account.method.PaymentMethod", {
            paymentMethodId: "OCU_HOME",
            paymentMethodTypeEnumId: "PmtBankAccount",
            ownerPartyId: HOME
        })
        const found = organizationIds => {
            const {conditionFactory} = ec.entity
            const map = script("OrganizationScope.js").notOthers("ownerPartyId", organizationIds)
            const part = m =>
                "_list" in m
                    ? conditionFactory.makeCondition(Array.from(m._list).map(part), "or")
                    : Object.entries(m)
                          .filter(([name]) => name !== "_comp")
                          .map(([name, value]) =>
                              value === null
                                  ? conditionFactory.makeCondition(name, "is-null", null)
                                  : conditionFactory.makeCondition(name, "not-in", value)
                          )[0]
            return Array.from(
                ec.entity
                    .find("mantle.account.method.PaymentMethod")
                    .condition("paymentMethodId", "in", ["OCU_NOBODY", "OCU_HOME"])
                    .condition(part(map))
                    .orderBy("paymentMethodId")
                    .list(),
                row => row.paymentMethodId
            )
        }
        same(found(businesses), ["OCU_NOBODY"])
        same(found(businesses.slice(1)), [])
    }
})
