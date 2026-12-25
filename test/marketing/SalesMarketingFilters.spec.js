// The organization filters' rules for the parts of sales, marketing, message and store records (relationship@filter-through on
// their entities; MANTLE_USER_ORG and MANTLE_ACTIVE_ORG): a part is found by whoever finds the record it belongs to, the parties of a
// group of stores by its internal organization's people, and the members of a mailbox by all, as the mailbox itself. Then what a
// person does on a list they do not find: their own membership ended, and a link's unsubscribe. And a seller who hands over a deal
// that they no longer find afterwards (MANTLE_SALES). Standalone: spec-local
// organizations, people, grants and records. Run: ./moq test mr-mantle --spec SalesMarketingFilters
const orgs = {A: "SMF_ORG_A", B: "SMF_ORG_B"},
    since = "2001-01-01T00:00:00Z"
// the artifact a find runs under, authorized by the spec's grants with their filter sets
const artifact = "mantle.spec.SalesMarketingFilters"
const LISTS = "mantle.marketing.ContactListServices.",
    CONSENT = "mantle.party.ConsentServices.",
    MEMBER = "mantle.marketing.contact.ContactListParty",
    TRANSFER = "mantle.sales.SalesWorkspaceServices.transfer#SalesAssignment"
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const make = (entity, values) => call("create#" + entity, values)

function party(partyId, organization, fields = {}) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: organization ? "PtyOrganization" : "PtyPerson", ...fields})
    if (organization) make("mantle.party.Organization", {partyId, organizationName: partyId})
    else make("mantle.party.Person", {partyId, firstName: "Sales filter", lastName: partyId})
}
function person(id, organizationPartyIds, grantGroupId, permissions = []) {
    party(id, false)
    for (const toPartyId of organizationPartyIds)
        make("mantle.party.PartyRelationship", {
            fromPartyId: id,
            toPartyId,
            toRoleTypeId: "OrgInternal",
            relationshipTypeEnumId: "PrtAgent",
            fromDate: since
        })
    make("moqui.security.UserGroup", {userGroupId: id, description: "Sales filters " + id})
    for (const userPermissionId of permissions)
        make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: since})
    make("moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    for (const userGroupId of [id, grantGroupId]) make("moqui.security.UserGroupMember", {userId: id, userGroupId, fromDate: since})
}
function grant(groupId, authzTypeEnumId, entityFilterSetId) {
    make("moqui.security.UserGroup", {userGroupId: groupId, description: "Sales filters grant"})
    make("moqui.security.ArtifactAuthz", {
        artifactAuthzId: groupId,
        userGroupId: groupId,
        artifactGroupId: "SMF_ARTIFACT",
        authzTypeEnumId,
        authzActionEnumId: "AUTHZA_ALL"
    })
    make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: groupId, entityFilterSetId})
}
// One of each kind for an organization, its id the letter's, with a part of it. A part's name here is the field its row is known by.
const parts = {
    "mantle.marketing.campaign.MarketingCampaignParty": "marketingCampaignId",
    "mantle.marketing.contact.ContactListPolicy": "contactListId",
    [MEMBER]: "contactListId",
    "mantle.marketing.segment.MarketSegmentParty": "marketSegmentId",
    "mantle.sales.opportunity.SalesOpportunityParty": "salesOpportunityId",
    "mantle.sales.opportunity.SalesOpportunityTracking": "salesOpportunityId",
    "mantle.sales.forecast.SalesForecastDetail": "salesForecastId",
    "mantle.sales.policy.SalesPolicyThreshold": "salesPolicyId",
    "mantle.party.MessageDeliveryAttempt": "messageDeliveryId",
    "mantle.party.MessageTemplateContent": "messageTemplateId",
    "mantle.product.store.ProductStorePromoCode": "promoCodeId",
    "mantle.product.store.ProductStorePromoCodeParty": "promoCodeId",
    "mantle.product.store.ProductStoreGroupParty": "productStoreGroupId",
    "mantle.public.PublicTheme": "publicThemeId",
    "mantle.public.PublicThemeRelease": "publicThemeReleaseId"
}
function records(letter, serviceRegisterId) {
    const id = "SMF_" + letter,
        organizationPartyId = orgs[letter]
    make("mantle.marketing.campaign.MarketingCampaign", {marketingCampaignId: id, campaignName: id, organizationPartyId})
    make("mantle.marketing.campaign.MarketingCampaignParty", {
        marketingCampaignId: id,
        partyId: "SMF_CUS",
        roleTypeId: "Customer",
        fromDate: since
    })
    make("mantle.marketing.contact.ContactList", {
        contactListId: id,
        contactListName: id,
        contactListTypeEnumId: "NEWSLETTER",
        contactMechTypeEnumId: "CmtEmailAddress",
        ownerPartyId: organizationPartyId
    })
    make("mantle.marketing.contact.ContactListPolicy", {contactListId: id, fromDate: since})
    make("mantle.marketing.segment.MarketSegment", {marketSegmentId: id, description: id, ownerPartyId: organizationPartyId})
    make("mantle.marketing.segment.MarketSegmentParty", {marketSegmentId: id, partyId: "SMF_CUS", roleTypeId: "Customer", fromDate: since})
    make("mantle.marketing.tracking.TrackingCode", {trackingCodeId: id, organizationPartyId})
    make("mantle.sales.opportunity.SalesOpportunity", {salesOpportunityId: id, opportunityName: id, organizationPartyId})
    make("mantle.sales.opportunity.SalesOpportunityParty", {
        salesOpportunityId: id,
        partyId: "SMF_CUS",
        roleTypeId: "Customer",
        fromDate: since
    })
    make("mantle.sales.opportunity.SalesOpportunityTracking", {salesOpportunityId: id, trackingCodeId: id})
    make("mantle.sales.forecast.SalesForecast", {salesForecastId: id, organizationPartyId})
    make("mantle.sales.forecast.SalesForecastDetail", {salesForecastId: id, salesForecastDetailSeqId: "01"})
    make("mantle.sales.policy.SalesPolicy", {salesPolicyId: id, organizationPartyId})
    make("mantle.sales.policy.SalesPolicyThreshold", {salesPolicyId: id, currencyUomId: "USD"})
    make("mantle.party.MessageDelivery", {messageDeliveryId: id, organizationPartyId})
    make("mantle.party.MessageDeliveryAttempt", {messageDeliveryId: id, attemptSeqId: "01"})
    make("mantle.party.MessageTemplate", {messageTemplateId: id, templateName: id, organizationPartyId})
    make("mantle.party.MessageTemplateContent", {messageTemplateId: id, contentSeqId: "01"})
    make("mantle.product.store.ProductStore", {productStoreId: id, storeName: id, organizationPartyId})
    make("mantle.product.store.ProductStorePromotion", {storePromotionId: id, productStoreId: id, serviceRegisterId})
    make("mantle.product.store.ProductStorePromoCode", {promoCodeId: id, storePromotionId: id})
    make("mantle.product.store.ProductStorePromoCodeParty", {promoCodeId: id, partyId: "SMF_CUS"})
    make("mantle.public.PublicTheme", {publicThemeId: id, productStoreId: id})
    make("mantle.public.PublicThemeRelease", {publicThemeReleaseId: id, publicThemeId: id})
    // a group of stores is the organization's that its party of the internal role names
    make("mantle.product.store.ProductStoreGroup", {productStoreGroupId: id, description: id})
    for (const [partyId, roleTypeId] of [[organizationPartyId, "OrgInternal"], ["SMF_CUS", "Customer"]])
        make("mantle.product.store.ProductStoreGroupParty", {productStoreGroupId: id, partyId, roleTypeId, fromDate: since})
}

// What the user reads under the spec's artifact, with authorization on and their organizations in the user context, as an
// application's root puts them there: for each part the letters whose rows are found.
function found(username, activeOrganizationPartyId = null) {
    login(username)
    ec.user.setPreference("ACTIVE_ORGANIZATION", activeOrganizationPartyId)
    ec.artifactExecution.disableAuthz()
    call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
    ec.artifactExecution.enableAuthz()
    ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_VIEW", true)
    try {
        return Object.fromEntries(
            Object.entries(parts).map(([entity, field]) => [
                entity,
                Array.from(new Set(Array.from(ec.entity.find(entity).condition(field, "like", "SMF_%").list(), row => row[field].substring(4))))
                    .sort()
                    .join(" ")
            ])
        )
    } finally {
        ec.artifactExecution.pop()
        ec.user.setPreference("ACTIVE_ORGANIZATION", null)
        for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) ec.user.context.remove(name)
        login("john.doe")
    }
}
// the parts of which the user finds other letters than those: "" when none
const otherThan = (letters, result) =>
    Object.entries(result)
        .filter(([entity, value]) => value !== (entity === MEMBER ? (letters + " MBX").trim() : letters))
        .map(([entity, value]) => entity + ": " + value)
        .join("\n")
// a service as a user granted it with the filters, in a transaction of its own
const as = (username, name, parameters) =>
    grants.granted(username, () => {
        const out = ec.service.sync().name(name).parameters(parameters).requireNewTransaction(true).call() || {}
        const problem = ec.message.hasError() ? ec.message.getErrorsString() : null
        ec.message.clearErrors()
        return {...out, problem}
    })
const dealFinders = () =>
    ["SMT_SUE", "SMT_SID"].filter(username =>
        grants.granted(username, () => {
            ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_VIEW", true)
            try {
                return ec.entity.find("mantle.sales.opportunity.SalesOpportunity").condition("salesOpportunityId", "SMT_DEAL").count() > 0
            } finally {
                ec.artifactExecution.pop()
            }
        })
    )
const memberships = (contactListId, partyId) =>
    Array.from(ec.entity.find(MEMBER).condition({contactListId, partyId}).conditionDate("fromDate", "thruDate", null).disableAuthz().list())

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        try {
            for (const id of Object.values(orgs)) {
                party(id, true, {ownerPartyId: id})
                make("mantle.party.PartyRole", {partyId: id, roleTypeId: "OrgInternal"})
            }
            party("SMF_CUS", false)
            make("mantle.party.PartyRole", {partyId: "SMF_CUS", roleTypeId: "Customer"})
            make("moqui.security.ArtifactGroup", {artifactGroupId: "SMF_ARTIFACT", description: "Sales filters spec"})
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: "SMF_ARTIFACT",
                artifactName: artifact,
                artifactTypeEnumId: "AT_OTHER",
                nameIsPattern: "N",
                inheritAuthz: "Y"
            })
            grant("SMF_USER_GRANT", "AUTHZT_ALLOW", "MANTLE_USER_ORG")
            grant("SMF_ACTIVE_GRANT", "AUTHZT_ALWAYS", "MANTLE_ACTIVE_ORG")
            // Ann of A, Bob of B, Duo of both
            person("SMF_ANN", [orgs.A], "SMF_USER_GRANT")
            person("SMF_BOB", [orgs.B], "SMF_USER_GRANT")
            person("SMF_DUO", [orgs.A, orgs.B], "SMF_ACTIVE_GRANT")
            const serviceRegisterId = ec.entity.find("moqui.service.ServiceRegister").limit(1).list()[0].serviceRegisterId
            for (const letter of ["A", "B"]) records(letter, serviceRegisterId)
            make("mantle.marketing.contact.ContactList", {
                contactListId: "SMF_MBX",
                contactListName: "Sales filters mailbox",
                contactListTypeEnumId: "MAILBOX"
            })
            // Bob is on his own organization's list, on A's and in the mailbox; Ann on A's
            for (const [contactListId, partyId] of [["SMF_A", "SMF_ANN"], ["SMF_A", "SMF_BOB"], ["SMF_B", "SMF_BOB"], ["SMF_MBX", "SMF_BOB"]])
                make(MEMBER, {contactListId, partyId, fromDate: since, statusId: "CLPT_ACCEPTED"})
            // two sellers of A, each of whom finds their own deals alone, and a deal of the one
            grant("SMT_SALES_GRANT", "AUTHZT_ALLOW", "MANTLE_USER_ORG")
            make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: "SMT_SALES_GRANT", entityFilterSetId: "MANTLE_SALES"})
            person("SMT_SUE", [orgs.A], "SMT_SALES_GRANT", ["SALES_VIEW", "SALES_OWNER_CHANGE"])
            person("SMT_SID", [orgs.A], "SMT_SALES_GRANT", ["SALES_VIEW"])
            make("mantle.sales.opportunity.SalesOpportunity", {
                salesOpportunityId: "SMT_DEAL",
                opportunityName: "Handed over",
                organizationPartyId: orgs.A
            })
            make("mantle.sales.opportunity.SalesOpportunityParty", {
                salesOpportunityId: "SMT_DEAL",
                partyId: "SMT_SUE",
                roleTypeId: "SalesRepresentative",
                fromDate: since
            })
            grants.services("SMT_SUE", [TRANSFER], ["MANTLE_USER_ORG", "MANTLE_SALES"])
            grants.services("SMF_BOB", [LISTS + "leave#ContactList", CONSENT + "unsubscribe#ContactListParty"])
            grants.services("SMF_ANN", [CONSENT + "create#UnsubscribeToken", LISTS + "send#ContactListEmail"])
        } finally {
            ec.artifactExecution.enableAuthz()
        }
    },
    cleanup() {
        login("john.doe")
    }
})

feature("the parts of a sales, marketing, message or store record are found by the people of its organization", {
    when() {
        return {ann: found("SMF_ANN"), bob: found("SMF_BOB")}
    },
    then({ann, bob}) {
        otherThan("A", ann) == ""
        otherThan("B", bob) == ""
    }
})

feature("with an organization selected they are that organization's", {
    when() {
        return {a: found("SMF_DUO", orgs.A), b: found("SMF_DUO", orgs.B)}
    },
    then({a, b}) {
        otherThan("A", a) == ""
        otherThan("B", b) == ""
    }
})

feature("the parties of a group of stores are found by the organization that has the group now", {
    when() {
        const clear = action => {
            ec.artifactExecution.disableAuthz()
            try {
                return action()
            } finally {
                ec.artifactExecution.enableAuthz()
            }
        }
        const GROUP = "mantle.product.store.ProductStoreGroupParty"
        clear(() => {
            make("mantle.product.store.ProductStoreGroup", {productStoreGroupId: "SMF_MOVED", description: "Moved"})
            for (const fields of [
                {partyId: orgs.A, roleTypeId: "OrgInternal", fromDate: since, thruDate: "2020-01-01T00:00:00Z"},
                {partyId: orgs.B, roleTypeId: "OrgInternal", fromDate: "2020-01-01T00:00:00Z"},
                {partyId: "SMF_CUS", roleTypeId: "Customer", fromDate: since}
            ])
                make(GROUP, {productStoreGroupId: "SMF_MOVED", ...fields})
        })
        const finds = username =>
            grants.granted(username, () => {
                ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_VIEW", true)
                try {
                    return ec.entity.find(GROUP).condition({productStoreGroupId: "SMF_MOVED", partyId: "SMF_CUS"}).count()
                } finally {
                    ec.artifactExecution.pop()
                }
            })
        // and with an organization selected
        const selected = organizationPartyId => {
            login("SMF_DUO")
            ec.user.setPreference("ACTIVE_ORGANIZATION", organizationPartyId)
            try {
                return finds("SMF_DUO")
            } finally {
                login("SMF_DUO")
                ec.user.setPreference("ACTIVE_ORGANIZATION", null)
                login("john.doe")
            }
        }
        return {former: finds("SMF_ANN"), present: finds("SMF_BOB"), selected: [selected(orgs.A), selected(orgs.B)]}
    },
    then({former, present, selected}) {
        former == 0
        present == 1
        selected == [0, 1]
    }
})

feature("a list is sent to by the people of its organization", {
    when() {
        return {
            own: as("SMF_ANN", LISTS + "send#ContactListEmail", {contactListId: "SMF_A"}).problem,
            other: as("SMF_ANN", LISTS + "send#ContactListEmail", {contactListId: "SMF_B"}).problem
        }
    },
    then({own, other}) {
        own.includes("has no email template")
        other.includes("SMF_B is not available")
    }
})

feature("a person leaves a list of an organization they do not work for by its link, and by their own act", {
    when() {
        const link = as("SMF_ANN", CONSENT + "create#UnsubscribeToken", {contactListId: "SMF_A", partyId: "SMF_BOB"})
        const byLink = as("SMF_BOB", CONSENT + "unsubscribe#ContactListParty", {token: link.token, listUnsubscribe: "One-Click"})
        const statusId = memberships("SMF_A", "SMF_BOB")[0]?.statusId
        const left = as("SMF_BOB", LISTS + "leave#ContactList", {contactListId: "SMF_A"})
        return {link: link.problem, byLink: byLink.problem, statusId, left, after: memberships("SMF_A", "SMF_BOB").length}
    },
    then({link, byLink, statusId, left, after}) {
        link == null
        byLink == null
        statusId == "CLPT_UNSUBSCRIBED"
        left.problem == null
        left.left == true
        after == 0
    }
})

feature("a seller hands their deal to a colleague, who finds it from then on in their place", {
    when() {
        const before = dealFinders()
        const moved = as("SMT_SUE", TRANSFER, {fromUserId: "SMT_SUE", toUserId: "SMT_SID", salesResourceId: "deal:SMT_DEAL"})
        const owners = Array.from(
            ec.entity
                .find("mantle.sales.opportunity.SalesOpportunityParty")
                .condition({salesOpportunityId: "SMT_DEAL", roleTypeId: "SalesRepresentative"})
                .conditionDate("fromDate", "thruDate", null)
                .disableAuthz()
                .list(),
            row => row.partyId
        )
        return {before, moved, owners, after: dealFinders()}
    },
    then({before, moved, owners, after}) {
        before.join(" ") == "SMT_SUE"
        moved.problem == null
        moved.transferred == true
        owners.join(" ") == "SMT_SID"
        after.join(" ") == "SMT_SID"
    }
})
