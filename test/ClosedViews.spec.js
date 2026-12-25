// A view whose filter cannot be computed (it has no alias of a field that a filter of a member reads) finds nothing for the users
// the filter is for, with a line in the log and no error. Each view is found once under the filters of a user's organizations, by
// a user of one, and those that a filter closes are the ones OrganizationRuleReasons.js lists. A view that is not there: add the
// alias the message names. The same find shows a view that cannot be read at all, as one that names a field its member does not
// have: only a view that needs parameters (needParameters) may fail. Run: ./moq test mr-mantle --spec ClosedViews
const reasons = ec.resource.script("component://mr-mantle/test/OrganizationRuleReasons.js")
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const org = "CLOSED_ORG",
    user = "CLOSED_USER",
    service = "mantle.party.PartyServices.get#PartyOrganizationInfo"
// their expressions take a date or days of the caller's
const needParameters = [
    "mantle.account.invoice.InvoiceAgingSummary",
    "mantle.account.invoice.InvoiceOrgAgingSummary",
    "mantle.product.asset.AssetOnHandSummary"
]

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#mantle.party.Party", {partyId: org, partyTypeEnumId: "PtyOrganization", ownerPartyId: org})
        call("create#mantle.party.Organization", {partyId: org, organizationName: org})
        call("create#mantle.party.PartyRole", {partyId: org, roleTypeId: "OrgInternal"})
        call("create#mantle.party.Party", {partyId: user, partyTypeEnumId: "PtyPerson", ownerPartyId: org})
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: user,
            toPartyId: org,
            toRoleTypeId: "OrgInternal",
            fromDate: "2000-01-01T00:00:00Z"
        })
        call("create#moqui.security.UserGroup", {userGroupId: user, description: "Closed views"})
        call("create#moqui.security.UserAccount", {
            userId: user,
            username: user,
            partyId: user,
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA"
        })
        call("create#moqui.security.UserGroupMember", {userId: user, userGroupId: user, fromDate: "2000-01-01T00:00:00Z"})
        grants.services(user, [service], ["MANTLE_USER_ORG", "MANTLE_ACTIVE_ORG"])
    },
    cleanupSpec() {
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature("a view finds its records for a user of one organization: no filter fails closed but on the views listed, and each can be read", {
    allowMessageErrors: true,
    when() {
        const views = Array.from(ec.entity.getAllEntityNames()).filter(
            name => /^(mantle|marble|ironstone|pass)\./.test(name) && ec.entity.getEntityDefinition(name).isViewEntity
        )
        login(user)
        ec.user.setPreference("ACTIVE_ORGANIZATION", org)
        const unread = []
        const closed = grants.granted(user, () => {
            // what the service's grant lets a user read, with the filters of that grant
            ec.artifactExecution.push(service, "AT_SERVICE", "AUTHZA_ALL", true)
            try {
                return closedFilters(() => {
                    for (const view of views)
                        try {
                            ec.entity.find(view).limit(1).list()
                        } catch (error) {
                            // its filters are made before, so it is checked for them all the same
                            if (!needParameters.includes(view)) unread.push(view + ": " + (error.message || error))
                            ec.message.clearErrors()
                        }
                })
            } finally {
                ec.artifactExecution.pop()
            }
        })
        const listed = Object.values(reasons.closed)
            .flat()
            .filter(name => views.includes(name))
        return {
            views: views.length,
            unread,
            unlisted: closed.filter(({entityName}) => !listed.includes(entityName)).map(({message}) => message),
            stale: listed.filter(name => !closed.some(({entityName}) => entityName === name))
        }
    },
    then({views, unread, unlisted, stale}) {
        views > 300
        unread.join("\n") == ""
        unlisted.join("\n") == ""
        stale.join("\n") == ""
    }
})
