// An organization's dated switches (plans/archive/Data-Model-Review.md M4, R42; OrganizationPolicies.js): a save publishes a successor from
// now that keeps each switch it is not given and its own reason, a reader takes the row in effect now (the one before for an earlier
// date), a page read before a change is refused, an organization without a row of its own takes its nearest parent's and its first
// save starts from it; the order switches of SalesPolicy and the kit cost of the operation policy are inherited where an
// organization's own row leaves them unset. Spec-local organizations: a parent and its child. The behaviour of each moved switch
// where it is read is in the specs of those readers (AccountingReturns, AccountingReceivables' printed footer, OrderConfirmations,
// WarehousePacking). Run: ./moq test mr-mantle --spec OrganizationPolicies
const PARENT = "SPEC_OPOL_PARENT",
    CHILD = "SPEC_OPOL_CHILD",
    OWN = "SPEC_OPOL_OWN",
    FACILITY = "SPEC_OPOL_WH"
const ACCOUNTING = "mantle.ledger.config.AccountingPolicy"
const make = (entity, values) => ec.entity.makeValue(entity).setAll(values).createOrUpdate()
const service = (name, parameters) => ec.service.sync().name(name).parameters(parameters).call() || {}
const policies = () => ec.resource.script("component://mr-mantle/service/mantle/ledger/OrganizationPolicies.js")
const switches = (organizationPartyId, settings, changeReason = "Spec switch") =>
    service("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId, settings, changeReason})
const own = organizationPartyId =>
    Array.from(ec.entity.find(ACCOUNTING).condition({organizationPartyId}).orderBy("fromDate").disableAuthz().list())
const refusal = test => {
    try {
        test()
        return ec.message.hasError() ? ec.message.getErrorsString() : null
    } catch (error) {
        return String(error.message)
    } finally {
        ec.message.clearErrors()
    }
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of [PARENT, CHILD, OWN]) {
            make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            make("mantle.party.Organization", {partyId, organizationName: partyId})
            make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
        }
        // the parent's books from the default template, with the posting guard on: its first AccountingPolicy
        service("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
            sourcePartyId: "DefaultSettings",
            organizationPartyId: PARENT,
            baseCurrencyUomId: "USD",
            postingGuardEnabled: "Y"
        })
        // two children of the parent: one with no preference of its own, one with its own preference and no policy row
        for (const fromPartyId of [CHILD, OWN])
            if (!ec.entity.find("mantle.party.PartyRelationship").condition({fromPartyId, toPartyId: PARENT}).count())
                service("create#mantle.party.PartyRelationship", {
                    fromPartyId,
                    toPartyId: PARENT,
                    fromRoleTypeId: "OrgInternal",
                    toRoleTypeId: "OrgInternal",
                    relationshipTypeEnumId: "PrtOrgRollup",
                    fromDate: Number(ec.user.nowTimestamp) - 86400000
                })
        make("mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: OWN, baseCurrencyUomId: "USD"})
        make("mantle.facility.Facility", {facilityId: FACILITY, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: CHILD})
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        login("john.doe")
    }
})

feature("a save publishes a successor that keeps what it is not given and its own reason; a reader takes the row in effect now", {
    when() {
        const first = own(PARENT)
        const read = service("mantle.ledger.SetupServices.get#Preferences", {organizationPartyId: PARENT}).settings
        const saved = service("mantle.ledger.SetupServices.store#Preferences", {
            organizationPartyId: PARENT,
            settings: {writeOffToleranceAmount: "5"},
            lastUpdatedStamp: read.lastUpdatedStamp,
            changeReason: "Spec tolerance"
        })
        // the page read before that change is stale; a save that changes nothing publishes nothing
        const stale = refusal(() =>
            service("mantle.ledger.SetupServices.store#Preferences", {
                organizationPartyId: PARENT,
                settings: {projectCostPostingEnabled: "Y"},
                lastUpdatedStamp: read.lastUpdatedStamp,
                changeReason: "Spec stale"
            })
        )
        service("mantle.ledger.SetupServices.store#Preferences", {
            organizationPartyId: PARENT,
            settings: {writeOffToleranceAmount: "5.00", postingGuardEnabled: "Y"},
            lastUpdatedStamp: saved.settings.lastUpdatedStamp,
            changeReason: "Spec nothing"
        })
        const rows = own(PARENT)
        return {
            first,
            rows,
            saved: saved.settings,
            stale,
            now: policies().accounting(PARENT),
            before: policies().accounting(PARENT, new Date(Number(rows[1].fromDate) - 1))
        }
    },
    then({first, rows, saved, stale, now, before}) {
        first.length == 1 && first[0].postingGuardEnabled == "Y" && first[0].changeReason == "Accounting setup"
        rows.length == 2
        // the first ends where its successor starts and keeps why it started
        Number(rows[0].thruDate) == Number(rows[1].fromDate) && rows[0].changeReason == "Accounting setup"
        rows[1].changeReason == "Spec tolerance" && rows[1].createdByUserId == ec.user.userId && rows[1].thruDate == null
        // the switch the save did not give stays
        rows[1].postingGuardEnabled == "Y"
        saved.postingGuardEnabled == "Y" && toDecimal(saved.writeOffToleranceAmount).compare(toDecimal("5")) == 0
        stale.includes("STALE_REVISION")
        now.accountingPolicyId == rows[1].accountingPolicyId &&
            toDecimal(now.writeOffToleranceAmount).compare(toDecimal("5")) == 0
        before.accountingPolicyId == rows[0].accountingPolicyId && before.writeOffToleranceAmount == null
    }
})

feature(
    "an organization with no preference of its own takes its parent's switches, and its first own preference starts from them",
    {
        when() {
            switches(PARENT, {returnSettlementRequired: "Y"})
            const inherited = policies().accounting(CHILD)
            const read = service("mantle.ledger.SetupServices.get#Preferences", {organizationPartyId: CHILD}).settings
            service("mantle.ledger.SetupServices.store#Preferences", {
                organizationPartyId: CHILD,
                settings: {projectCostPostingEnabled: "Y"},
                lastUpdatedStamp: read.lastUpdatedStamp,
                changeReason: "Spec child"
            })
            const childRows = own(CHILD)
            return {inherited, childRows, child: policies().accounting(CHILD), parent: policies().accounting(PARENT)}
        },
        then({inherited, childRows, child, parent}) {
            inherited.policyOrganizationPartyId == PARENT && inherited.returnSettlementRequired == "Y"
            inherited.postingGuardEnabled == "Y"
            childRows.length == 1 && childRows[0].changeReason == "Spec child"
            child.policyOrganizationPartyId == CHILD
            child.projectCostPostingEnabled == "Y" && child.returnSettlementRequired == "Y" && child.postingGuardEnabled == "Y"
            parent.projectCostPostingEnabled == "N"
        }
    }
)

// the trigger of the preference it came from: an organization with a preference of its own reads only its own policy rows
feature("an organization with its own preference and no policy row reads every switch off, whatever its parent's", {
    when() {
        switches(PARENT, {postingGuardEnabled: "Y"})
        return {own: policies().accounting(OWN), parent: policies().accounting(PARENT)}
    },
    then({own, parent}) {
        parent.postingGuardEnabled == "Y"
        own.postingGuardEnabled == "N" && own.policyOrganizationPartyId == OWN && own.accountingPolicyId == null
    }
})

feature("an order switch of SalesPolicy is the parent's where the organization's own defaults leave it unset", {
    when() {
        const sales = ec.resource.script("component://mr-mantle/service/mantle/order/SalesApprovals.js")
        switches(PARENT, {salesInvoiceFinalizedAtShip: "Y"})
        // the child's own defaults, which say nothing of the switch
        sales.publishPolicy(CHILD, {quoteValidityDays: "20", changeReason: "Spec child defaults"})
        const inherited = sales.switchOn(CHILD, "salesInvoiceFinalizedAtShip")
        switches(CHILD, {salesInvoiceFinalizedAtShip: "N"})
        return {
            inherited,
            own: sales.switchOn(CHILD, "salesInvoiceFinalizedAtShip"),
            parent: sales.switchOn(PARENT, "salesInvoiceFinalizedAtShip"),
            childPolicy: sales.policyOf(CHILD)
        }
    },
    then({inherited, own, parent, childPolicy}) {
        inherited == true
        own == false && parent == true
        // the successor kept the defaults it was not given
        childPolicy.quoteValidityDays == 20 && childPolicy.salesInvoiceFinalizedAtShip == "N"
        childPolicy.changeReason == "Spec switch"
    }
})

feature("the kit cost is the facility's operation policy, else the organization's, else its parent's", {
    when() {
        const kitCost = ec.resource.script("component://mr-mantle/service/mantle/work/KitCost.js")
        switches(PARENT, {kitCostFromComponents: "Y"})
        const inherited = kitCost.enabled(CHILD, FACILITY)
        make("mantle.facility.WarehousePolicy", {
            warehousePolicyId: "SPEC_OPOL_WH_OP",
            organizationPartyId: CHILD,
            policyType: "operation",
            facilityId: FACILITY,
            productId: "_NA_",
            fromDate: Number(ec.user.nowTimestamp) - 60000,
            kitCostFromComponents: "N",
            changeReason: "Spec facility"
        })
        return {
            inherited,
            facility: kitCost.enabled(CHILD, FACILITY),
            organization: kitCost.enabled(CHILD),
            none: kitCost.enabled("SPEC_OPOL_NONE")
        }
    },
    then({inherited, facility, organization, none}) {
        inherited == true
        facility == false && organization == true
        none == false
    }
})
