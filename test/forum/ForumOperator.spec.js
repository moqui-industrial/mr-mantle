// Who operates a public site (its forum and Smithy): its named Owners, whatever organization they are of, and a holder of
// PUBLIC_SITE_OPERATE (never the ADMIN group as such) of the organization that owns the site, or limited to none (ForumCore.js
// isOperator, isSiteOwner). The organization filters find a site and what it is set up with the same way, and a mount also by
// the organization it serves (SiteOwnership.js). Two organizations, each with a site, and a site of none; spec-local records.
// Run: ./moq test mr-mantle --spec ForumOperator
const {granted} = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const F = "mantle.forum.ForumServices.",
    S = "mantle.public.SiteServices."
const make = (entity, fields) => call("create#" + entity, fields)
const since = Date.now() - 86400000
const sites = ["SPEC_FOP_SITE_A", "SPEC_FOP_SITE_B", "SPEC_FOP_SITE_0"]

// A call of the service as the user with the services' own authorization off, as a page's call arrives: the operator rule still
// holds. The result, or {refused: its message}.
function as(username, name, input) {
    login(username)
    ec.artifactExecution.disableAuthz()
    try {
        const out = ec.service.sync().name(name).parameters(/Bootstrap|SupportCase/.test(name) ? input : {input}).call()
        return ec.message.hasError() ? {refused: ec.message.getErrorsString()} : out?.result || out || {}
    } catch (e) {
        return {refused: String(e.message || e)}
    } finally {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
const core = () => ec.resource.script("component://mr-mantle/service/mantle/forum/ForumCore.js")
const operated = username => {
    login(username)
    ec.artifactExecution.disableAuthz()
    try {
        return sites.filter(siteId => core().isOperator(siteId)).map(siteId => siteId.slice(-1)).join("")
    } finally {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
const managed = username =>
    sites
        .filter(siteId => as(username, S + "get#SiteInfo", {siteId}).capabilities?.canManageSite)
        .map(siteId => siteId.slice(-1))
        .join("")

function organization(partyId) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
    make("mantle.party.Organization", {partyId, organizationName: partyId})
    make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
function user(name, organizationPartyId, groupId) {
    const id = "SPEC_FOP_" + name.toUpperCase()
    make("mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId: id, firstName: name, lastName: "Spec"})
    make("moqui.security.UserAccount", {
        userId: id,
        username: "spec.fop." + name,
        userFullName: "Spec " + name,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    if (organizationPartyId)
        make("mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtEmployee",
            fromPartyId: id,
            fromRoleTypeId: "Employee",
            toPartyId: organizationPartyId,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
    if (groupId) make("moqui.security.UserGroupMember", {userGroupId: groupId, userId: id, fromDate: since})
}
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization("SPEC_FOP_ORG_A")
        organization("SPEC_FOP_ORG_B")
        make("moqui.security.UserGroup", {userGroupId: "SPEC_FOP_GROUP", description: "Spec site operators"})
        make("moqui.security.UserGroupPermission", {
            userGroupId: "SPEC_FOP_GROUP",
            userPermissionId: "PUBLIC_SITE_OPERATE",
            fromDate: since
        })
        // what the filters of a member of an organization find, read as an application's page does
        make("moqui.security.UserGroup", {userGroupId: "SPEC_FOP_STAFF", description: "Spec site staff"})
        make("moqui.security.ArtifactGroup", {artifactGroupId: "SPEC_FOP_READ", description: "Spec sites"})
        for (const artifactName of ["PublicSite", "PublicSiteApp", "PublicSiteHost", "PublicSitePage", "PublicSiteParty"])
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: "SPEC_FOP_READ",
                artifactTypeEnumId: "AT_ENTITY",
                artifactName: "mantle.public." + artifactName,
                nameIsPattern: "N",
                inheritAuthz: "Y"
            })
        make("moqui.security.ArtifactAuthz", {
            artifactAuthzId: "SPEC_FOP_READ",
            userGroupId: "SPEC_FOP_STAFF",
            artifactGroupId: "SPEC_FOP_READ",
            authzTypeEnumId: "AUTHZT_ALLOW",
            authzActionEnumId: "AUTHZA_ALL"
        })
        make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: "SPEC_FOP_READ", entityFilterSetId: "MANTLE_USER_ORG"})
        user("operator", "SPEC_FOP_ORG_A", "SPEC_FOP_GROUP")
        make("moqui.security.UserGroup", {userGroupId: "SPEC_FOP_ROUTES", description: "Spec route editors"})
        make("moqui.security.UserGroupPermission", {userGroupId: "SPEC_FOP_ROUTES", userPermissionId: "SUPPORT_POLICY_EDIT", fromDate: since})
        user("plain", "SPEC_FOP_ORG_A", "SPEC_FOP_STAFF")
        user("staffb", "SPEC_FOP_ORG_B", "SPEC_FOP_STAFF")
        user("outside", null, "SPEC_FOP_STAFF")
        user("operatorb", "SPEC_FOP_ORG_B", "SPEC_FOP_GROUP")
        make("moqui.security.UserGroupMember", {userGroupId: "SPEC_FOP_ROUTES", userId: "SPEC_FOP_OPERATORB", fromDate: since})
        // an organization under B
        organization("SPEC_FOP_UNIT")
        make("mantle.party.PartyRelationship", {fromPartyId: "SPEC_FOP_UNIT", fromRoleTypeId: "OrgInternal", toPartyId: "SPEC_FOP_ORG_B",
            toRoleTypeId: "OrgInternal", relationshipTypeEnumId: "PrtOrgRollup", fromDate: since})
        for (const [productStoreId, organizationPartyId] of [
            ["SPEC_FOP_STORE_A", "SPEC_FOP_ORG_A"],
            ["SPEC_FOP_STORE_B", "SPEC_FOP_ORG_B"]
        ])
            make("mantle.product.store.ProductStore", {productStoreId, storeName: productStoreId, organizationPartyId})
        for (const [siteId, ownerPartyId] of [
            [sites[0], "SPEC_FOP_ORG_A"],
            [sites[1], "SPEC_FOP_ORG_B"],
            [sites[2], null]
        ]) {
            make("mantle.public.PublicSite", {
                siteId,
                ownerPartyId,
                name: siteId,
                statusId: "PsiPublished",
                registrationModeEnumId: "PrmOpen",
                locale: "en",
                timeZone: "UTC",
                policyRevision: 1,
                generation: 1
            })
            make("mantle.public.PublicSiteHost", {siteId, hostname: siteId.toLowerCase().replace(/_/g, "-") + ".example", canonical: "Y"})
            make("mantle.public.PublicSiteApp", {siteId, appMountId: "forum", appCode: "forum", pathPrefix: "/forum"})
            make("mantle.public.PublicSitePage", {publicSitePageId: siteId, siteId, appMountId: "forum", title: siteId})
        }
        // organization B's store sells on A's site
        make("mantle.public.PublicSiteApp", {
            siteId: sites[0],
            appMountId: "shop",
            appCode: "shop",
            pathPrefix: "/shop",
            targetId: "SPEC_FOP_STORE_B"
        })
        make("mantle.public.PublicSitePage", {publicSitePageId: "SPEC_FOP_SHOP_PAGE", siteId: sites[0], appMountId: "shop", title: "Shop"})
        make("mantle.public.PublicSiteParty", {
            siteId: sites[1],
            partyId: "SPEC_FOP_OUTSIDE",
            statusId: "PspActive",
            roleEnumId: "PsroOwner",
            joinedDate: since,
            revision: 1
        })
    }
})

feature("a site is operated for its organization, by its named Owners, and by who is limited to no organization", {
    when() {
        const start = username =>
            as(username, "mantle.forum.BootstrapServices.start#Mailbox", {contactListId: "SPEC_FOP_NO_LIST"}).refused || ""
        return {
            operators: ["operator", "plain", "outside"].map(name => operated("spec.fop." + name)),
            managers: ["operator", "plain", "outside"].map(name => managed("spec.fop." + name)),
            admin: [operated("john.doe"), managed("john.doe")],
            read: as("spec.fop.plain", S + "get#SiteInfo", {siteId: sites[1]}),
            starts: ["spec.fop.operator", "spec.fop.plain"].map(start),
            listed: Array.from(as("spec.fop.operator", S + "find#Sites", {}).siteList || []),
            owned: Array.from(as("spec.fop.outside", S + "find#Sites", {}).siteList || []),
            none: Array.from(as("spec.fop.plain", S + "find#Sites", {}).siteList || []),
            // the organizations a new site, or one there is, may be given to
            choices: [["spec.fop.operator", {}], ["spec.fop.operator", {siteId: sites[0]}], ["spec.fop.outside", {siteId: sites[1]}],
                ["john.doe", {siteId: sites[0]}]].map(([username, input]) => Array.from(as(username, S + "find#Sites", input).organizationList)
                    .map(row => row.organizationId).filter(partyId => partyId.startsWith("SPEC_FOP")).join()),
            every: ec.entity.find("mantle.party.PartyRole").condition({roleTypeId: "OrgInternal"}).count()
        }
    },
    then({operators, managers, admin, read, starts, listed, owned, none, choices, every}) {
        operators == ["A", "", ""]
        managers == ["A", "", "B"]
        admin == ["AB0", "AB0"]
        // everyone reads a published site, and only who manages it is told whose it is
        read.site.name == sites[1]
        !("ownerOrganizationId" in read.site)
        starts[0].includes("Mailbox not found")
        starts[1].includes("Operator access required")
        listed.map(site => site.siteId) == [sites[0]]
        listed[0].ownerOrganizationName == "SPEC_FOP_ORG_A"
        owned.map(site => site.siteId) == [sites[1]]
        none.length == 0
        choices.slice(0, 3) == ["SPEC_FOP_ORG_A", "SPEC_FOP_ORG_A", "SPEC_FOP_ORG_B"]
        // the 200 first by name, with the site's own whatever its place, as other specs leave organizations too
        choices[3] == "SPEC_FOP_ORG_A,SPEC_FOP_ORG_B,SPEC_FOP_UNIT" || (every >= 200 && choices[3] == "SPEC_FOP_ORG_A")
    }
})

feature("a new site is the operator's organization's, and who is limited to none gives a site to another", {
    when() {
        const input = {name: "Spec new site", ownerPartyId: "SPEC_FOP_OPERATOR"}
        const made = as("spec.fop.operator", S + "create#Site", {...input, ownerOrganizationId: "SPEC_FOP_ORG_A"})
        const other = as("spec.fop.operator", S + "create#Site", {...input, ownerOrganizationId: "SPEC_FOP_ORG_B"})
        const change = (username, ownerOrganizationId, expectedRevision) =>
            as(username, S + "update#Site", {siteId: made.siteId, name: "Spec new site", ownerOrganizationId, expectedRevision})
        const held = change("spec.fop.operator", "SPEC_FOP_ORG_B", 1)
        const kept = change("spec.fop.operator", "SPEC_FOP_ORG_A", 1)
        // before it is published: the staff of its organization, and a member of one of its mailboxes
        const seen = username => !as(username, S + "get#SiteInfo", {siteId: made.siteId}).refused
        const open = [seen("spec.fop.plain"), seen("spec.fop.staffb")]
        make("mantle.marketing.contact.ContactList", {contactListId: "SPEC_FOP_BOX", contactListName: "Spec mailbox", contactListTypeEnumId: "MAILBOX"})
        make("mantle.forum.ForumCategory", {contactListId: "SPEC_FOP_BOX", siteId: made.siteId, statusId: "FcsPublished", visibilityEnumId: "FcvMembers"})
        make("mantle.marketing.contact.ContactListParty", {contactListId: "SPEC_FOP_BOX", partyId: "SPEC_FOP_STAFFB", statusId: "CLPT_ACCEPTED", fromDate: since})
        open.push(seen("spec.fop.staffb"))
        // its forum's routes into support queues: of its organization, and of one under the organization it is given to
        const route = (organizationPartyId, fromDate) => {
            const requestCategoryId = make("mantle.request.RequestCategory", {description: "Spec queue", ownerPartyId: organizationPartyId}).requestCategoryId
            return make("mantle.request.support.ServiceRoute", {organizationPartyId, requestCategoryId, channelEnumId: "SrcForum",
                siteId: made.siteId, fromDate}).serviceRouteId
        }
        const routes = [route("SPEC_FOP_ORG_A", since), route("SPEC_FOP_UNIT", since)]
        const given = change("john.doe", "SPEC_FOP_ORG_B", 2)
        const {ownerPartyId} = ec.entity.find("mantle.public.PublicSite").condition("siteId", made.siteId).one()
        const ended = routes.map(serviceRouteId => ec.entity.find("mantle.request.support.ServiceRoute").condition({serviceRouteId}).one().thruDate != null)
        return {made, other, held, kept, open, ended, given, ownerPartyId}
    },
    then({made, other, held, kept, open, ended, given, ownerPartyId}) {
        made.state == "disabled"
        open == [true, false, true]
        ended == [true, false]
        other.refused.includes("You do not operate the sites of that organization")
        held.refused.includes("An operator of every organization")
        kept.policyRevision == 2
        given.policyRevision == 3
        ownerPartyId == "SPEC_FOP_ORG_B"
    }
})

feature("a queue takes in the forum of a site of its organization, and of one above it for who operates that one's sites", {
    when() {
        const of = (username, organizationPartyId) => {
            login(username)
            ec.artifactExecution.disableAuthz()
            try {
                return Array.from(ec.resource.script("component://mr-mantle/service/mantle/request/Channels.js").siteOrganizations(organizationPartyId)).join()
            } finally {
                login("john.doe")
                ec.artifactExecution.disableAuthz()
            }
        }
        // the unit's queue takes in a site of the organization above it, and keeps the route for as long as it is in effect
        const requestCategoryId = make("mantle.request.RequestCategory", {description: "Spec unit queue", ownerPartyId: "SPEC_FOP_UNIT"}).requestCategoryId
        make("mantle.request.support.ServiceQueue", {requestCategoryId, visibilityEnumId: "SqvOrganization", fromDate: since})
        const {siteId} = as("spec.fop.operatorb", S + "create#Site", {name: "Spec routed site", ownerPartyId: "SPEC_FOP_OPERATORB",
            ownerOrganizationId: "SPEC_FOP_ORG_B"})
        const save = input => as("spec.fop.operatorb", "mantle.request.SupportCaseServices.save#ServiceRoute",
            {requestCategoryId, channelEnumId: "SrcForum", ...input})
        const saved = save({siteId})
        const changed = save({serviceRouteId: saved.serviceRouteId, defaultPriority: 3})
        const moved = as("john.doe", S + "update#Site", {siteId, name: "Spec routed site", ownerOrganizationId: "SPEC_FOP_ORG_A", expectedRevision: 1})
        const again = [{serviceRouteId: changed.serviceRouteId}, {siteId}].map(input => save(input).refused || "")
        return {
            saved, changed, moved, again,
            parent: of("spec.fop.operatorb", "SPEC_FOP_UNIT"),
            other: of("spec.fop.operator", "SPEC_FOP_UNIT"),
            unit: of("spec.fop.operatorb", "SPEC_FOP_ORG_B")
        }
    },
    then({parent, other, unit, saved, changed, moved, again}) {
        !!saved.serviceRouteId && !!changed.serviceRouteId
        moved.policyRevision == 2 && moved.endedRouteCount == 1
        again.every(refusal => refusal.includes("Choose a site of the organization"))
        parent == "SPEC_FOP_UNIT,SPEC_FOP_ORG_B"
        other == "SPEC_FOP_UNIT"
        unit == "SPEC_FOP_ORG_B"
    }
})

feature("an operator gives a site a store of their organization, and a mount another organization has there stays", {
    when() {
        const mounts = targetId => [
            {app: "forum", pathPrefix: "/forum"},
            {app: "shop", pathPrefix: "/shop", targetId}
        ]
        const store = (username, siteId, targetId, expectedRevision) =>
            as(username, S + "store#Mounts", {siteId, expectedRevision, mounts: mounts(targetId)})
        return {
            kept: store("spec.fop.operator", sites[0], "SPEC_FOP_STORE_B", 1),
            own: store("spec.fop.operator", sites[0], "SPEC_FOP_STORE_A", 2),
            another: store("spec.fop.operator", sites[0], "SPEC_FOP_STORE_B", 3),
            back: store("john.doe", sites[0], "SPEC_FOP_STORE_B", 3)
        }
    },
    then({kept, own, another, back}) {
        !kept.refused
        !own.refused
        another.refused.includes("serves another organization")
        !back.refused
    }
})

feature("the filters find the sites of the user's organizations and those they are an Owner of, and the mounts that serve them", {
    when() {
        const found = username =>
            granted(username, () => {
                const ids = (entity, field) =>
                    Array.from(
                        ec.entity.find("mantle.public." + entity).condition("siteId", "in", sites).useCache(false).list(),
                        row => row[field].slice(-1)
                    ).sort().join("")
                const mounts = Array.from(
                    ec.entity.find("mantle.public.PublicSiteApp").condition("siteId", "in", sites).useCache(false).list(),
                    row => row.siteId.slice(-1) + " " + row.appCode
                ).sort()
                return {sites: ids("PublicSite", "siteId"), hosts: ids("PublicSiteHost", "siteId"), mounts, pages: ids("PublicSitePage", "publicSitePageId")}
            })
        const change = siteId => granted("spec.fop.staffb", () => {
            try {
                const page = ec.entity.find("mantle.public.PublicSitePage").condition("publicSitePageId", siteId).disableAuthz().one()
                page.set("title", "Changed").update()
                return "changed"
            } catch (error) {
                ec.message.clearErrors()
                return "refused"
            }
        })
        return {
            a: found("spec.fop.plain"),
            b: found("spec.fop.staffb"),
            outside: found("spec.fop.outside"),
            changed: ["SPEC_FOP_SHOP_PAGE", sites[0], sites[1]].map(change)
        }
    },
    then({a, b, outside, changed}) {
        a.sites == "A" && a.hosts == "A"
        a.mounts == ["A forum", "A shop"]
        b.sites == "B" && b.hosts == "B"
        b.mounts == ["A shop", "B forum"]
        // the store's page on A's site, whose id ends in E
        b.pages == "BE"
        outside.sites == "B" && outside.pages == "B"
        changed == ["changed", "refused", "changed"]
    }
})
