// Site pages and navigation (impl-commerce P4, X14; mantle.public.ThemeServices' page and navigation part, SitePages.js,
// and SiteServices' get#SitePage, get#SiteNavigation and resolve#SiteRedirect): the Forum's role lookup unchanged and
// out of Commerce's reach; a page bound by mount, route and locale, its text in a store page space with restrictUpdate that
// the designer writes only through store#SitePage; the exact-version rule (a saved version is not live until published) and
// the window (scheduled, withdrawn); the publication job's revalidation as the author (a lost grant leaves the old version
// live, with a readiness finding); navigation validation (a draft product, another scheme, a private BOSS link, a reserved
// path, a loop, a redirect off the site, an old path of Smithy's table) and the live menu and redirect; the generation
// each publication advances.
// Standalone: spec-local organizations, users, store, products and a published site with a Shop mount; artifact
// authorization disabled (the rules are the services' own checks). Run: ./moq test mr-mantle --spec SitePages
const T = "mantle.public.ThemeServices."
const SS = "mantle.public.SiteServices."
const prefix = "STPG"
const orgA = prefix + "_ORG_A",
    orgB = prefix + "_ORG_B"
const ids = {
    store: prefix + "_STORE",
    other: prefix + "_OTHER",
    site: prefix + "_SITE",
    otherSite: prefix + "_OSITE",
    product: prefix + "_PUBLIC",
    draft: prefix + "_DRAFT",
    category: prefix + "_CAT"
}
const users = {}
const state = {}

function system(action) {
    login("john.doe")
    const was = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
const make = (entity, values) => call("create#" + entity, values)
const one = (entity, conditions) =>
    system(() => ec.entity.find(entity).condition(conditions).disableAuthz().one()?.getMap() || null)
function organization(partyId, name) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    make("mantle.party.Organization", {partyId, organizationName: name})
    make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
function user(kind, organizationPartyId, permissions) {
    const id = prefix + "_" + kind.toUpperCase()
    make("mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId: id, firstName: "Pages", lastName: kind})
    make("mantle.party.PartyRelationship", {
        partyRelationshipId: id,
        fromPartyId: id,
        toPartyId: organizationPartyId,
        relationshipTypeEnumId: "PrtAgent",
        fromDate: 0
    })
    make("moqui.security.UserGroup", {userGroupId: id, description: "Site pages " + kind})
    for (const permission of permissions)
        make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId: permission, fromDate: 0})
    make("moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA",
        timeZone: "America/Chicago",
        locale: "en_US"
    })
    make("moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: 0})
    return id
}
// a call as a user (none: anonymous), in its own transaction: its result and its refusal ("" when it succeeds)
function run(username, service, parameters = {}) {
    if (username) login(username)
    else logout()
    const was = ec.artifactExecution.disableAuthz()
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        if (!was) ec.artifactExecution.enableAuthz()
        login("john.doe")
    }
}
const code = out => (/([A-Z][A-Z0-9_]+):/.exec(out.error || "") || [])[1] || (out.error ? "ERROR" : "")
const key = () => prefix + "-" + Math.random().toString(36).slice(2, 12)
const generation = () => Number(one("mantle.public.PublicSite", {siteId: ids.site}).generation || 0)
// the live page as a visitor reads it (SiteServices' input map)
const live = input => run(null, SS + "get#SitePage", {input: Object.assign({siteId: ids.site}, input)})
const page = sitePageId => one("mantle.public.PublicSitePage", {publicSitePageId: sitePageId})
const publish = (username, sitePageId, extra = {}) =>
    run(username, SS + "publish#SitePage", {
        input: Object.assign(
            {sitePageId, expectedRevision: page(sitePageId).publicationRevision || 0, operationKey: key()},
            extra
        )
    })
const nav = (username, parameters) => run(username, T + "store#SiteNavigation", Object.assign({siteId: ids.site}, parameters))

spec({
    setupSpec() {
        system(() => {
            organization(orgA, "Pages organization A")
            organization(orgB, "Pages organization B")
            make("mantle.product.store.ProductStore", {
                productStoreId: ids.store,
                storeName: "Pages store",
                organizationPartyId: orgA
            })
            make("mantle.product.store.ProductStore", {
                productStoreId: ids.other,
                storeName: "Other store",
                organizationPartyId: orgB
            })
            for (const [siteId, storeId] of [
                [ids.site, ids.store],
                [ids.otherSite, ids.other]
            ]) {
                make("mantle.public.PublicSite", {siteId, ownerPartyId: storeId === ids.store ? orgA : orgB, name: "Pages site " + siteId, statusId: "PsiPublished", generation: 0})
                make("mantle.public.PublicSiteApp", {
                    siteId,
                    appMountId: "shop",
                    appCode: "shop",
                    pathPrefix: "/",
                    disabled: "N",
                    targetId: storeId
                })
            }
            make("mantle.public.PublicSiteApp", {
                siteId: ids.site,
                appMountId: "account",
                appCode: "account",
                pathPrefix: "/account",
                disabled: "N"
            })
            for (const productId of [ids.product, ids.draft])
                make("mantle.product.Product", {
                    productId,
                    productName: "Pages " + productId,
                    productTypeEnumId: "PtDigital",
                    ownerPartyId: orgA
                })
            // the one product the store publishes; the draft has no publication
            make("mantle.product.store.ProductStoreProduct", {productStoreId: ids.store, productId: ids.product})
            // a browse root of the store, for a menu's category item
            make("mantle.product.category.ProductCategory", {
                productCategoryId: ids.category,
                categoryName: "Pages shelf",
                ownerPartyId: orgA
            })
            make("mantle.product.store.ProductStoreCategory", {
                productStoreId: ids.store,
                productCategoryId: ids.category,
                storeCategoryTypeEnumId: "PsctBrowseRoot",
                fromDate: 0
            })
            users.designer = user("designer", orgA, ["COMMERCE_VIEW", "COMMERCE_THEME_EDIT"])
            users.publisher = user("publisher", orgA, ["COMMERCE_VIEW", "COMMERCE_PUBLISH"])
            users.merchandiser = user("merchandiser", orgA, ["COMMERCE_VIEW", "COMMERCE_MERCHANDISE"])
            users.lead = user("lead", orgA, ["COMMERCE_VIEW", "COMMERCE_THEME_EDIT", "COMMERCE_PUBLISH"])
            users.outsider = user("outsider", orgB, ["COMMERCE_VIEW", "COMMERCE_THEME_EDIT", "COMMERCE_PUBLISH"])
        })
    },
    cleanup() {
        login("john.doe")
    }
})

feature("the Forum's guidelines page binds and reads by its role as before, and Commerce does not reach it", {
    when() {
        const wiki = (verb, input) => call("org.moqui.resource.WikiServices." + verb, input)
        let wikiPageId, versionName
        system(() => {
            wiki("create#WikiSpace", {wikiSpaceId: "STPGFRM", description: "Forum page fixture"})
            wikiPageId = wiki("update#WikiPage", {
                wikiSpaceId: "STPGFRM",
                pageName: "Guidelines",
                pageText: "Be kind\n"
            }).wikiPageId
            versionName = wiki("get#WikiPageHistory", {wikiPageId}).versionList[0].versionName
            wiki("set#PublishedVersion", {wikiPageId, publishedVersionName: versionName})
        })
        const bound = run("john.doe", SS + "publish#SitePage", {
            input: {siteId: ids.site, pageRole: "guidelines", wikiPageId, versionName, expectedRevision: 0}
        })
        const read = live({pageRole: "guidelines"})
        const row = system(() =>
            ec.entity
                .find("mantle.public.PublicSitePage")
                .condition({siteId: ids.site, pageRoleEnumId: "PsprGuidelines"})
                .disableAuthz()
                .one()
        )
        const listed = run(users.designer, T + "find#SitePages", {siteId: ids.site})
        const edit = run(users.designer, T + "store#SitePage", {sitePageId: row.publicSitePageId, title: "Changed"})
        const role = run(users.designer, T + "store#SitePage", {
            siteId: ids.site,
            title: "About",
            routePath: "about-us",
            pageRole: "about"
        })
        return {bound, read, row, listed, edit, role}
    },
    then({bound, read, row, listed, edit, role}) {
        bound.error == ""
        bound.result.revision == 1
        read.result.page.body.includes("Be kind")
        read.result.page.pageRole == "guidelines"
        !!row.publicSitePageId
        row.appMountId == null
        !listed.pages.some(p => p.sitePageId == row.publicSitePageId)
        code(edit) == "RECORD_UNAVAILABLE"
        code(role) == "ROLE_RESERVED"
    }
})

feature(
    "a designer drafts a returns page on the Shop's route; a publisher publishes it and visitors read it by route, locale and role",
    {
        when() {
            const before = generation()
            const created = run(users.designer, T + "store#SitePage", {
                siteId: ids.site,
                title: "Returns policy",
                routePath: "returns",
                locale: "en",
                pageRole: "returns",
                seoTitle: "Returns",
                pageText: "# Returns\n\nThirty days.\n"
            })
            state.pageId = created.sitePageId
            const draft = live({appMountId: "shop", routePath: "returns", locale: "en"})
            const binding = page(state.pageId)
            const wikiPage = one("moqui.resource.wiki.WikiPage", {wikiPageId: binding.wikiPageId})
            const space = one("moqui.resource.wiki.WikiSpace", {wikiSpaceId: wikiPage.wikiSpaceId})
            const grantLeft = one("moqui.resource.wiki.WikiSpaceUser", {
                wikiSpaceId: wikiPage.wikiSpaceId,
                userId: users.designer
            })
            // written as the system, the save is still the designer's in the wiki's history
            const saved = one("moqui.resource.wiki.WikiPageHistory", {wikiPageId: binding.wikiPageId})
            const taken = run(users.designer, T + "store#SitePage", {
                siteId: ids.site,
                title: "Other",
                routePath: "returns",
                locale: "en"
            })
            const roleTaken = run(users.designer, T + "store#SitePage", {
                siteId: ids.site,
                title: "Other",
                routePath: "returns-two",
                pageRole: "returns"
            })
            const designerPublishes = publish(users.designer, state.pageId, {versionName: created.versionName})
            const outsider = publish(users.outsider, state.pageId, {versionName: created.versionName})
            const outsiderNew = run(users.outsider, T + "store#SitePage", {siteId: ids.site, title: "Mine", routePath: "mine"})
            const published = publish(users.publisher, state.pageId, {versionName: created.versionName, changeReason: "Spec"})
            state.versionOne = created.versionName
            const byRoute = live({appMountId: "shop", routePath: "returns", locale: "en_US"})
            const byRole = live({pageRole: "returns"})
            return {
                before,
                after: generation(),
                created,
                draft,
                space,
                grantLeft,
                wikiPage,
                binding,
                saved,
                taken,
                roleTaken,
                designerPublishes,
                outsider,
                outsiderNew,
                published,
                byRoute,
                byRole
            }
        },
        then(r) {
            r.created.error == ""
            !!r.created.versionName
            code(r.draft) == "NOT_FOUND"
            r.space.restrictUpdate == "Y"
            r.grantLeft == null
            r.wikiPage.createdByUserId == users.designer
            r.binding.createdByUserId == users.designer
            r.saved.userId == users.designer
            code(r.taken) == "ROUTE_TAKEN"
            code(r.roleTaken) == "ROLE_TAKEN"
            code(r.designerPublishes) == "PERMISSION_DENIED"
            code(r.outsider) == "RECORD_UNAVAILABLE"
            code(r.outsiderNew) == "RECORD_UNAVAILABLE"
            r.published.result.state == "published"
            r.after == r.before + 1
            r.byRoute.result.page.body.includes("Thirty days")
            r.byRoute.result.page.url == "/pages/returns"
            r.byRole.result.page.sitePageId == state.pageId
            r.byRole.result.page.version == state.versionOne
        }
    }
)

feature("a published page's binding changes only with COMMERCE_PUBLISH and its revision, which advance; a draft's as before", {
    when() {
        const before = page(state.pageId)
        const generationBefore = generation()
        const change = (username, extra) =>
            run(username, T + "store#SitePage", Object.assign({sitePageId: state.pageId, seoTitle: "Returns and refunds"}, extra))
        const designer = change(users.designer, {expectedRevision: before.publicationRevision})
        const noRevision = change(users.lead, {})
        const changed = change(users.lead, {expectedRevision: before.publicationRevision})
        const after = page(state.pageId)
        const draft = run(users.designer, T + "store#SitePage", {siteId: ids.site, title: "Help", routePath: "help"})
        const draftChanged = run(users.designer, T + "store#SitePage", {sitePageId: draft.sitePageId, title: "Help centre"})
        return {before, generationBefore, designer, noRevision, changed, after, draftChanged, generation: generation()}
    },
    then(r) {
        code(r.designer) == "PERMISSION_DENIED"
        code(r.noRevision) == "REVISION_STALE"
        r.changed.error == ""
        r.after.seoTitle == "Returns and refunds"
        r.after.publicationRevision == r.before.publicationRevision + 1
        r.generation == r.generationBefore + 1
        r.draftChanged.error == ""
        r.draftChanged.generation == null
    }
})

feature("a saved version is not live until published, a stale or unknown version is refused, and a withdrawal ends the page", {
    when() {
        const binding = page(state.pageId)
        const saved = run(users.designer, T + "store#SitePage", {
            sitePageId: state.pageId,
            pageText: "# Returns\n\nSixty days.\n",
            versionNote: "Longer"
        })
        const stillOld = live({pageRole: "returns"})
        const unknown = publish(users.publisher, state.pageId, {versionName: "nope"})
        const stale = run(users.publisher, SS + "publish#SitePage", {
            input: {sitePageId: state.pageId, versionName: saved.versionName, expectedRevision: 0, operationKey: key()}
        })
        const retryKey = key()
        const second = publish(users.publisher, state.pageId, {versionName: saved.versionName, operationKey: retryKey})
        const retried = run(users.publisher, SS + "publish#SitePage", {
            input: {sitePageId: state.pageId, versionName: saved.versionName, expectedRevision: 1, operationKey: retryKey}
        })
        const newer = live({pageRole: "returns"})
        const withdrawn = publish(users.publisher, state.pageId, {publishAction: "withdraw"})
        const gone = live({pageRole: "returns"})
        state.versionTwo = saved.versionName
        return {binding, saved, stillOld, unknown, stale, second, retried, newer, withdrawn, gone}
    },
    then(r) {
        r.saved.error == ""
        r.saved.versionName != state.versionOne
        r.stillOld.result.page.body.includes("Thirty days")
        code(r.unknown) == "VERSION_UNKNOWN"
        code(r.stale) == "REVISION_STALE"
        r.second.result.state == "published"
        r.retried.result.alreadyApplied == true
        r.newer.result.page.body.includes("Sixty days")
        r.withdrawn.result.state == "withdrawn"
        code(r.gone) == "NOT_FOUND"
    }
})

feature(
    "a scheduled publication waits; the job publishes it as its author, and one whose author lost the grant stays unpublished with a readiness finding",
    {
        when() {
            const later = ec.user.nowTimestamp.getTime ? ec.user.nowTimestamp.getTime() + 3600000 : Date.now() + 3600000
            const scheduled = publish(users.publisher, state.pageId, {versionName: state.versionOne, fromDate: later})
            const waiting = live({pageRole: "returns"})
            const due = () =>
                system(() =>
                    call("update#mantle.public.PublicSitePage", {publicSitePageId: state.pageId, scheduledFromDate: Date.now() - 1000})
                )
            due()
            const before = generation()
            const job = run("john.doe", T + "run#ScheduledSitePublications", {})
            const activated = live({pageRole: "returns"})
            // a second schedule by a publisher who then loses COMMERCE_PUBLISH
            const lost = publish(users.publisher, state.pageId, {versionName: state.versionTwo, fromDate: later})
            const {userGroupPermissionId} = one("moqui.security.UserGroupPermission", {
                userGroupId: users.publisher, userPermissionId: "COMMERCE_PUBLISH", thruDate: null
            })
            system(() =>
                call("update#moqui.security.UserGroupPermission", {
                    userGroupPermissionId,
                    thruDate: Date.now() - 1000
                })
            )
            due()
            const refused = run("john.doe", T + "run#ScheduledSitePublications", {})
            const after = page(state.pageId)
            const stillLive = live({pageRole: "returns"})
            const readiness = run(users.designer, "mantle.product.StoreAdminServices.check#StoreReadiness", {
                productStoreId: ids.store
            })
            system(() =>
                call("update#moqui.security.UserGroupPermission", {
                    userGroupPermissionId,
                    thruDate: null
                })
            )
            return {
                scheduled,
                waiting,
                before,
                job,
                activated,
                lost,
                refused,
                after,
                stillLive,
                readiness,
                generation: generation()
            }
        },
        then(r) {
            r.scheduled.result.state == "scheduled"
            code(r.waiting) == "NOT_FOUND"
            r.job.error == ""
            r.activated.result.page.version == state.versionOne
            r.lost.result.state == "scheduled"
            r.after.failureCode == "PERMISSION_DENIED"
            r.after.versionName == state.versionOne
            r.stillLive.result.page.version == state.versionOne
            r.readiness.findings.find(f => f.key == "sitePublication").ready == false
            r.readiness.findings.find(f => f.key == "sitePublication").message.includes("Returns policy")
            r.generation == r.before + 1
        }
    }
)

feature(
    "navigation refuses a draft product, another scheme, a private link, a reserved path, a loop and a redirect off the site",
    {
        when() {
            const menu = nav(users.merchandiser, {menuKey: "main", name: "Main menu"})
            const navigationId = menu.navigationId
            const item = (label, destinationTypeEnumId, destinationValue, revision) =>
                nav(users.merchandiser, {
                    navigationId,
                    expectedRevision: revision,
                    item: {label, destinationTypeEnumId, destinationValue}
                })
            const draft = item("Draft", "SdtProduct", ids.draft, 0)
            const http = item("Plain", "SdtExternal", "http://example.com/", 0)
            const script = item("Script", "SdtExternal", "javascript:alert(1)", 0)
            const boss = item("Boss", "SdtExternal", "https://example.com/qapps/Commerce", 0)
            const reserved = item("Assets", "SdtPath", "/static/app.js", 0)
            const rest = item("Api", "SdtPath", "/rest/s1/mantle", 0)
            const product = item("Public product", "SdtProduct", ids.product, 0)
            const page = item("Returns", "SdtPage", state.pageId, 1)
            const external = item("Partner", "SdtExternal", "https://partner.example.com/x", 2)
            const category = item("Shelf", "SdtCategory", ids.category, 3)
            const redirect = (oldPath, destinationTypeEnumId, destinationValue) =>
                nav(users.merchandiser, {redirect: {oldPath, destinationTypeEnumId, destinationValue}})
            const toApi = redirect("/old-api", "SdtPath", "/api/v1")
            const fromReserved = redirect("/static/x", "SdtPath", "/pages/returns")
            // a servlet answers on every host, so the framework reserves each declared one's first segment (the default
            // conf's /dashboard proxy)
            const fromServlet = redirect("/dashboard/old", "SdtPath", "/pages/returns")
            const offSite = redirect("/partner", "SdtExternal", "https://partner.example.com/")
            const intoAccount = redirect("/account/old", "SdtPath", "/pages/returns")
            // ci and .well-known are the host's only in the sub-paths it uses: /ci/runner is, /.well-known/security.txt is not
            const intoRunner = redirect("/ci/runner/jobs", "SdtPath", "/pages/returns")
            const securityTxt = redirect("/.well-known/security.txt", "SdtPath", "/pages/returns")
            const first = redirect("/old-a", "SdtPath", "/old-b")
            const loop = redirect("/old-b", "SdtPath", "/old-a")
            const self = redirect("/old-c", "SdtPath", "/old-c")
            state.navigationId = navigationId
            state.redirectId = first.redirectId
            return {
                menu,
                draft,
                http,
                script,
                boss,
                reserved,
                rest,
                product,
                page,
                external,
                category,
                toApi,
                fromReserved,
                fromServlet,
                offSite,
                intoAccount,
                intoRunner,
                securityTxt,
                first,
                loop,
                self
            }
        },
        then(r) {
            r.menu.error == ""
            code(r.draft) == "DESTINATION_NOT_PUBLIC"
            code(r.http) == "SCHEME_REFUSED"
            code(r.script) == "SCHEME_REFUSED"
            code(r.boss) == "PRIVATE_LINK"
            code(r.reserved) == "PATH_RESERVED"
            code(r.rest) == "PRIVATE_LINK"
            r.product.draftRevision == 1
            r.page.draftRevision == 2
            r.external.draftRevision == 3
            r.category.draftRevision == 4
            code(r.toApi) == "PATH_RESERVED"
            code(r.fromReserved) == "PATH_RESERVED"
            code(r.fromServlet) == "PATH_RESERVED"
            code(r.offSite) == "REDIRECT_OFF_SITE"
            code(r.intoAccount) == "PATH_RESERVED"
            code(r.intoRunner) == "PATH_RESERVED"
            r.securityTxt.error == ""
            r.first.error == ""
            code(r.loop) == "REDIRECT_LOOP"
            code(r.self) == "REDIRECT_LOOP"
        }
    }
)

feature("a redirect's old path is refused when Smithy's table of old paths has it, in any case (R:B2-11)", {
    when() {
        system(() =>
            make("mantle.smithy.SmithyRedirect", {
                smithyRedirectId: prefix + "_CODE_OLD",
                siteId: ids.site,
                oldPath: "/old-code",
                targetPath: "/pages/returns",
                sourceEnumId: "SrsManual"
            })
        )
        const redirect = oldPath =>
            nav(users.merchandiser, {
                redirect: {oldPath, destinationTypeEnumId: "SdtPath", destinationValue: "/pages/returns"}
            })
        return {taken: redirect("/OLD-code"), free: redirect("/old-code-2")}
    },
    then({taken, free}) {
        code(taken) == "REDIRECT_TAKEN"
        free.error == ""
    }
})

feature(
    "a published menu and redirect are live, a page a menu links to needs confirming to withdraw, and each publication advances the generation",
    {
        when() {
            const before = generation()
            const merchandiserPublishes = run(users.merchandiser, T + "publish#SiteNavigation", {
                siteId: ids.site,
                navigationId: state.navigationId,
                expectedRevision: 4,
                operationKey: key()
            })
            const notLive = run(null, SS + "get#SiteNavigation", {input: {siteId: ids.site}})
            // the page the menu links to is published again (it was withdrawn above)
            const republished = publish(users.publisher, state.pageId, {versionName: state.versionTwo})
            const menu = run(users.publisher, T + "publish#SiteNavigation", {
                siteId: ids.site,
                navigationId: state.navigationId,
                expectedRevision: 4,
                operationKey: key()
            })
            const stale = run(users.publisher, T + "publish#SiteNavigation", {
                siteId: ids.site,
                navigationId: state.navigationId,
                expectedRevision: 4,
                publicationRevision: "0",
                publishAction: "withdraw",
                operationKey: key()
            })
            const navigation = run(null, SS + "get#SiteNavigation", {input: {siteId: ids.site, locale: "en-US"}})
            const redirect = run(users.publisher, T + "publish#SiteNavigation", {
                siteId: ids.site,
                redirectId: state.redirectId,
                expectedRevision: 1,
                operationKey: key()
            })
            const resolved = run(null, SS + "resolve#SiteRedirect", {input: {siteId: ids.site, path: "/old-a/"}})
            const unconfirmed = publish(users.publisher, state.pageId, {publishAction: "withdraw"})
            const confirmed = publish(users.publisher, state.pageId, {publishAction: "withdraw", confirmReferences: true})
            const without = run(null, SS + "get#SiteNavigation", {input: {siteId: ids.site}})
            return {
                before,
                merchandiserPublishes,
                notLive,
                republished,
                menu,
                stale,
                navigation,
                redirect,
                resolved,
                unconfirmed,
                confirmed,
                without,
                after: generation()
            }
        },
        then(r) {
            code(r.merchandiserPublishes) == "PERMISSION_DENIED"
            r.notLive.result.navigation == []
            r.menu.state == "published"
            !!r.menu.publicSiteNavigationVersionId
            code(r.stale) == "REVISION_STALE"
            r.navigation.result.navigation.map(i => i.label) == ["Public product", "Returns", "Partner", "Shelf"]
            r.navigation.result.navigation[0].url.startsWith("/products/" + ids.product + "/")
            r.navigation.result.navigation[1].url == "/pages/returns"
            r.navigation.result.navigation[3].url == "/categories/" + ids.category + "/pages-shelf"
            r.redirect.state == "published"
            r.resolved.result.url == "/old-b"
            r.resolved.result.status == 301
            code(r.unconfirmed) == "PAGE_REFERENCED"
            r.confirmed.result.state == "withdrawn"
            r.without.result.navigation.map(i => i.label) == ["Public product", "Partner", "Shelf"]
            r.after == r.before + 4
        }
    }
)

feature("a scheduled redirect whose author can no longer sign in fails at its date with a finding, and is published again", {
    when() {
        const later = Date.now() + 3600000
        const saved = nav(users.merchandiser, {
            redirect: {oldPath: "/old-d", destinationTypeEnumId: "SdtPath", destinationValue: "/old-b"}
        })
        const scheduled = run(users.publisher, T + "publish#SiteNavigation", {
            siteId: ids.site,
            redirectId: saved.redirectId,
            fromDate: later,
            expectedRevision: saved.revision,
            operationKey: key()
        })
        const account = disabled => system(() => call("update#moqui.security.UserAccount", {userId: users.publisher, disabled}))
        system(() => call("update#mantle.public.PublicSiteRedirect", {publicSiteRedirectId: saved.redirectId, fromDate: Date.now() - 1000}))
        account("Y")
        const job = run("john.doe", T + "run#ScheduledSitePublications", {})
        account("N")
        const failed = one("mantle.public.PublicSiteRedirect", {publicSiteRedirectId: saved.redirectId})
        // its from date has passed: published again it is live from now
        const again = run(users.publisher, T + "publish#SiteNavigation", {
            siteId: ids.site,
            redirectId: saved.redirectId,
            expectedRevision: failed.revision,
            operationKey: key()
        })
        const resolved = run(null, SS + "resolve#SiteRedirect", {input: {siteId: ids.site, path: "/old-d"}})
        return {saved, scheduled, job, failed, again, resolved}
    },
    then(r) {
        // the parameter and the answer keep redirectId; the row is keyed by publicSiteRedirectId (K3)
        r.failed.publicSiteRedirectId == r.saved.redirectId
        r.again.redirectId == r.saved.redirectId
        r.scheduled.state == "scheduled"
        r.job.error == ""
        r.failed.publicationStateEnumId == "SpsFailed"
        r.failed.failureCode == "AUTHOR_UNAVAILABLE"
        r.again.state == "published"
        r.resolved.result.url == "/old-b"
    }
})

feature(
    "a scheduled menu version or redirect whose window ended before the job reached it fails, WINDOW_PASSED; one due is live",
    {
        when() {
            const past = Date.now() - 60000
            const version = (fromDate, thruDate, publicationStateEnumId = "SpsScheduled") =>
                system(() =>
                    make("mantle.public.PublicSiteNavigationVersion", {
                        publicSiteNavigationId: state.navigationId,
                        fromDate,
                        thruDate,
                        draftRevision: 4,
                        snapshotText: "[]",
                        publicationStateEnumId,
                        publishedByUserId: users.publisher,
                        publishedDate: past
                    })
                )
            const expired = version(past, past + 1000)
            const at = Date.now()
            const replaced = version(at, null, "SpsWithdrawn")
            const pending = version(at, null)
            const retry = run("john.doe", T + "run#ScheduledSitePublication", {
                kind: "menu", id: state.navigationId, publicSiteNavigationVersionId: replaced.publicSiteNavigationVersionId, fromDate: at
            })
            const ambiguous = run("john.doe", T + "run#ScheduledSitePublication", {
                kind: "menu", id: state.navigationId, fromDate: at
            })
            const saved = nav(users.merchandiser, {
                redirect: {oldPath: "/old-e", destinationTypeEnumId: "SdtPath", destinationValue: "/old-b"}
            })
            run(users.publisher, T + "publish#SiteNavigation", {
                siteId: ids.site,
                redirectId: saved.redirectId,
                fromDate: Date.now() + 3600000,
                expectedRevision: saved.revision,
                operationKey: key()
            })
            system(() =>
                call("update#mantle.public.PublicSiteRedirect", {
                    publicSiteRedirectId: saved.redirectId,
                    fromDate: past,
                    thruDate: past + 1000
                })
            )
            const job = run("john.doe", T + "run#ScheduledSitePublications", {})
            const savedVersion = row => one("mantle.public.PublicSiteNavigationVersion",
                {publicSiteNavigationVersionId: row.publicSiteNavigationVersionId})
            const redirect = one("mantle.public.PublicSiteRedirect", {publicSiteRedirectId: saved.redirectId})
            return {job, passed: savedVersion(expired), due: savedVersion(pending), old: savedVersion(replaced), retry, ambiguous, redirect}
        },
        then(r) {
            r.job.error == ""
            r.retry.result.skipped
            r.ambiguous.result.skipped
            r.old.publicationStateEnumId == "SpsWithdrawn"
            r.passed.publicationStateEnumId == "SpsFailed"
            r.passed.failureCode == "WINDOW_PASSED"
            r.due.publicationStateEnumId == "SpsActive"
            r.redirect.publicationStateEnumId == "SpsFailed"
            r.redirect.failureCode == "WINDOW_PASSED"
        }
    }
)

// IronStone Marketing P14 (impl-marketing F23): the storeless marketing mount. A landing page is a page of the site's marketing
// mount, worked through the mount's organization with MARKETING_CONTENT_EDIT, its text in the organization's page space; a page
// of another organization's mount is refused, a Commerce designer cannot edit it and a Marketing author cannot edit a Shop's page.
feature(
    "a Marketing author drafts and publishes a storeless landing page on the site's marketing mount; the two apps' pages stay apart",
    {
        when() {
            const marketer = (kind, organizationPartyId) =>
                system(() => {
                    const id = user(kind, organizationPartyId, ["MARKETING_VIEW", "MARKETING_CONTENT_EDIT"])
                    call("update#mantle.party.PartyRelationship", {partyRelationshipId: id, toRoleTypeId: "OrgInternal"})
                    return id
                })
            const author = marketer("mktauthor", orgA)
            const otherAuthor = marketer("mktother", orgB)
            system(() => {
                for (const [siteId, target] of [
                    [ids.site, orgA],
                    [ids.otherSite, orgB]
                ])
                    make("mantle.public.PublicSiteApp", {
                        siteId,
                        appMountId: "marketing",
                        appCode: "marketing",
                        pathPrefix: "/marketing",
                        disabled: "N",
                        targetId: target
                    })
            })
            const created = run(author, T + "store#SitePage", {
                app: "marketing",
                siteId: ids.site,
                title: "Spring sale",
                routePath: "spring",
                pageText: "# Spring\n\nTwenty percent off.\n"
            })
            const binding = page(created.sitePageId)
            // P15's review feature works this landing page
            state.landingPageId = created.sitePageId
            state.mktAuthor = author
            const wikiPage = one("moqui.resource.wiki.WikiPage", {wikiPageId: binding.wikiPageId})
            const orgSpace = one("mantle.marketing.content.MarketingPageSpace", {organizationPartyId: orgA})
            const space = one("moqui.resource.wiki.WikiSpace", {wikiSpaceId: wikiPage.wikiSpaceId})
            const template = run(author, T + "store#SitePage", {sitePageId: created.sitePageId, templateKey: "page.landing"})
            const otherMount = run(otherAuthor, T + "store#SitePage", {
                app: "marketing",
                siteId: ids.site,
                title: "Mine",
                routePath: "mine"
            })
            const otherEdit = run(otherAuthor, T + "store#SitePage", {sitePageId: created.sitePageId, title: "Changed"})
            const designerEdit = run(users.lead, T + "store#SitePage", {sitePageId: created.sitePageId, title: "Changed"})
            const authorShop = run(author, T + "store#SitePage", {sitePageId: state.pageId, title: "Changed"})
            const draft = live({appMountId: "marketing", routePath: "spring"})
            const published = publish(author, created.sitePageId, {versionName: created.versionName})
            const designerPublish = publish(users.lead, created.sitePageId, {versionName: created.versionName})
            const read = live({appMountId: "marketing", routePath: "spring"})
            const authorList = run(author, T + "find#SitePages", {app: "marketing"})
            const designerList = run(users.lead, T + "find#SitePages", {siteId: ids.site})
            return {
                created,
                binding,
                orgSpace,
                space,
                template,
                otherMount,
                otherEdit,
                designerEdit,
                authorShop,
                draft,
                published,
                designerPublish,
                read,
                authorList,
                designerList
            }
        },
        then(r) {
            r.created.error == ""
            r.binding.appMountId == "marketing"
            r.orgSpace.wikiSpaceId == r.space.wikiSpaceId
            !!r.orgSpace.marketingPageSpaceId && r.orgSpace.createdByUserId == state.mktAuthor
            !!r.orgSpace.changeReason
            r.space.restrictUpdate == "Y"
            code(r.template) == "TEMPLATE_UNKNOWN"
            code(r.otherMount) == "RECORD_UNAVAILABLE"
            code(r.otherEdit) == "RECORD_UNAVAILABLE"
            code(r.designerEdit) == "RECORD_UNAVAILABLE"
            code(r.authorShop) == "RECORD_UNAVAILABLE"
            code(r.draft) == "NOT_FOUND"
            r.published.result.state == "published"
            code(r.designerPublish) == "RECORD_UNAVAILABLE"
            r.read.result.page.body.includes("Twenty percent off")
            r.read.result.page.url == "/marketing/pages/spring"
            r.authorList.pages.map(p => p.sitePageId).join() == r.created.sitePageId
            r.authorList.pages[0].canPublish == true
            !r.designerList.pages.some(p => p.sitePageId == r.created.sitePageId)
            r.designerList.pages.some(p => p.sitePageId == state.pageId)
        }
    }
)

// IronStone Marketing P15 (impl-marketing §4 Nov 14): a landing page's optional review. An editor asks at the text version, an approver
// of the organization is told and approves it (not whoever saved it or asked); a later save leaves the approval at its version and
// ends a request that waits, with its notice; a reader cannot ask; publishing never waits for a review.
feature(
    "a landing page's review: an author asks, an approver approves the version, a new save is not reviewed, publishing never waits",
    {
        when() {
            const C = "mantle.marketing.CampaignServices."
            const R = "mantle.marketing.MarketingContentServices.get#PageReview"
            const author = state.mktAuthor
            const sitePageId = state.landingPageId
            const approver = system(() => {
                const id = user("mktapprover", orgA, ["MARKETING_VIEW", "MARKETING_APPROVE"])
                call("update#mantle.party.PartyRelationship", {partyRelationshipId: id, toRoleTypeId: "OrgInternal"})
                return id
            })
            // an editor who also approves: asking makes the request theirs, so they do not decide it
            const editor = system(() => {
                const id = user("mkteditor", orgA, ["MARKETING_VIEW", "MARKETING_CONTENT_EDIT", "MARKETING_APPROVE"])
                call("update#mantle.party.PartyRelationship", {partyRelationshipId: id, toRoleTypeId: "OrgInternal"})
                return id
            })
            const reader = system(() => {
                const id = user("mktreader", orgA, ["MARKETING_VIEW"])
                call("update#mantle.party.PartyRelationship", {partyRelationshipId: id, toRoleTypeId: "OrgInternal"})
                return id
            })
            const before = run(author, R, {sitePageId})
            const revision = before.review.revision
            const readerAsks = run(reader, C + "request#MarketingApproval", {
                targetKind: "page",
                targetId: sitePageId,
                targetRevision: revision
            })
            const asked = run(editor, C + "request#MarketingApproval", {
                targetKind: "page",
                targetId: sitePageId,
                targetRevision: revision,
                reason: "Ready for the sale"
            })
            const notices = one("moqui.security.user.NotificationMessage", {topic: "MarketingPageReview", recordId: sitePageId})
            const own = run(editor, C + "decide#MarketingApproval", {
                targetKind: "page",
                targetId: sitePageId,
                targetRevision: revision,
                decision: "approve"
            })
            // the notice approves nothing: its page does, beside what the version changes
            const fromNotice = run(approver, "org.moqui.ui.NotificationServices.approve#NotificationMessage", {
                notificationMessageId: notices.notificationMessageId
            })
            const forApprover = run(approver, R, {sitePageId})
            const approved = run(approver, C + "decide#MarketingApproval", {
                targetKind: "page",
                targetId: sitePageId,
                targetRevision: revision,
                decision: "approve"
            })
            const after = run(author, R, {sitePageId})
            const decision = Object.assign(
                {},
                one("mantle.approval.ApprovalDecision", {approvalDecisionId: approved.approvalDecisionId}),
                {approval: one("mantle.approval.Approval", {approvalId: approved.approvalId})}
            )
            const saved = run(author, T + "store#SitePage", {sitePageId, pageText: "# Spring\n\nThirty percent off.\n"})
            const changed = run(author, R, {sitePageId})
            const stale = run(approver, C + "decide#MarketingApproval", {
                targetKind: "page",
                targetId: sitePageId,
                targetRevision: revision,
                decision: "refuse",
                reason: "Old"
            })
            // a request that waits when the text is saved again ends with its notice: no list shows a review nobody can give
            const waiting = () =>
                Array.from(
                    run(approver, "org.moqui.ui.NotificationServices.get#UserNotifications", {approvals: true, topic: "MarketingPageReview"})
                        .notificationList || []
                ).map(row => row.recordId)
            const ask = () =>
                run(editor, C + "request#MarketingApproval", {
                    targetKind: "page",
                    targetId: sitePageId,
                    targetRevision: run(author, R, {sitePageId}).review.revision
                })
            const askedAgain = ask()
            const listed = waiting()
            const renamed = run(author, T + "store#SitePage", {sitePageId, title: "Spring sale"})
            const listedRenamed = waiting()
            const savedAgain = run(author, T + "store#SitePage", {sitePageId, pageText: "# Spring\n\nForty percent off.\n"})
            const ended = {
                listed: waiting(),
                approval: one("mantle.approval.Approval", {approvalId: askedAgain.approvalId}),
                first: one("mantle.approval.Approval", {approvalId: approved.approvalId}),
                review: run(author, R, {sitePageId}),
                askedAnew: ask(),
                listedAnew: waiting()
            }
            const published = publish(author, sitePageId, {versionName: savedAgain.versionName})
            return {
                askedAgain,
                listed,
                renamed,
                listedRenamed,
                savedAgain,
                ended,
                sitePageId,
                before,
                readerAsks,
                asked,
                notices,
                own,
                fromNotice,
                forApprover,
                approved,
                after,
                decision,
                saved,
                changed,
                stale,
                published,
                revision
            }
        },
        then(r) {
            r.before.error == "" &&
                r.before.review.stateText.startsWith("Not reviewed at version") &&
                r.before.capabilities.canRequest == true
            code(r.readerAsks) == "PERMISSION_DENIED"
            r.asked.error == "" && r.asked.notifiedCount == 1 && r.notices != null
            code(r.own) == "SELF_APPROVAL"
            r.fromNotice.error.includes("Open the page to approve it")
            r.forApprover.capabilities.canDecide == true && r.forApprover.review.pending == true
            r.approved.error == "" &&
                r.after.review.approved == true &&
                r.after.review.stateText.startsWith("Approved at version")
            r.decision.decisionEnumId == "AdrApproved" && r.decision.approval.approvalKindEnumId == "MakPage"
            Number(r.decision.approval.recordRevision) == r.revision && r.decision.approval.statusId == "ApvApproved"
            r.saved.error == "" && r.changed.review.revision == r.revision + 1 && r.changed.review.approved == false
            r.changed.review.stateText.startsWith("Not reviewed at version") && r.changed.capabilities.canRequest == true
            code(r.stale) == "STALE_REVISION"
            r.askedAgain.error == "" && r.listed.includes(r.sitePageId)
            r.renamed.error == "" && r.listedRenamed.includes(r.sitePageId)
            r.savedAgain.error == "" && !r.ended.listed.includes(r.sitePageId)
            r.ended.approval.statusId == "ApvSuperseded" && r.ended.first.statusId == "ApvApproved"
            r.ended.review.review.pending == false && r.ended.review.capabilities.canRequest == true
            r.ended.askedAnew.error == "" && r.ended.listedAnew.includes(r.sitePageId)
            r.published.error == "" && r.published.result.state == "published"
        }
    }
)
