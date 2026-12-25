// Shop's catalog (mr-pass impl-shop P3; mantle.product.ShopCatalogServices over ShopCatalog.js; design-shop §5, §11): every
// read of a published site's Shop store, as the public reads it, shows only what the publication resolver answers public: a
// product that is not published, a draft, an excluded variant and another store's product are absent from the list, a
// category, search, the sitemap and the product read (Not Found, as an unknown id); a page shows its exact published wiki
// version, not a later draft, and a page that is not live is absent. Prices are the authority's for the store (a store
// organization's row, which get#ProductPrice does not give the public), an unavailable price is told apart from a zero one,
// and no answer holds a trace or cost. Standalone: spec-local organizations, store, site, products, categories and pages.
// Run: ./moq test mr-mantle --spec ShopCatalog
const K = "mantle.product.ShopCatalogServices."
const S = "mantle.product.store."
const prefix = "SHCAT"
const ids = {
    org: prefix + "_ORG",
    otherOrg: prefix + "_ORG2",
    store: prefix + "_STORE",
    otherStore: prefix + "_STORE2",
    site: prefix + "_SITE",
    root: prefix + "_ROOT",
    category: prefix + "_CAT",
    plain: prefix + "_PLAIN",
    draft: prefix + "_DRAFT",
    virtual: prefix + "_VAR",
    red: prefix + "_VAR_RED",
    blue: prefix + "_VAR_BLUE",
    other: prefix + "_OTHER",
    unpublished: prefix + "_UNPUB",
    free: prefix + "_FREE",
    noPrice: prefix + "_NOPRICE",
    storePriced: prefix + "_STOREPRICE",
    otherParty: prefix + "_PERSON2",
    // P4 (F64): a virtual whose variant is priced by it, with a feature extra of the store's organization and another's
    sized: prefix + "_SIZED",
    large: prefix + "_SIZED_L",
    largeFeature: prefix + "_F_LARGE",
    otherFeature: prefix + "_F_OTHER",
    space: "SHCATPG"
}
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
function organization(partyId, name) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    make("mantle.party.Organization", {partyId, organizationName: name})
    make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
function product(productId, fields = {}) {
    make(
        "mantle.product.Product",
        Object.assign(
            {productId, productName: "Catalog " + productId, productTypeEnumId: "PtDigital", ownerPartyId: ids.org},
            fields
        )
    )
}
const price = (productId, amount, fields = {}) =>
    make(
        "mantle.product.ProductPrice",
        Object.assign(
            {
                productId,
                pricePurposeEnumId: "PppPurchase",
                priceTypeEnumId: "PptCurrent",
                fromDate: 0,
                minQuantity: 1,
                price: amount,
                priceUomId: "USD"
            },
            fields
        )
    )
const published = (productStoreId, productId, kind) =>
    make(S + "ProductStoreProduct", {productStoreId, productId, fromDate: 0, publicationKindEnumId: kind || "PspkPublished"})
const wiki = (verb, parameters) => call("org.moqui.resource.WikiServices." + verb, parameters)
// a Shop read as the public reads it (no one signed in), or as a signed-in user: {result} or {error}
function read(service, input, username) {
    if (username) login(username)
    else logout()
    ec.message.pushErrors()
    try {
        const out =
            ec.service
                .sync()
                .name(K + service)
                .parameters({input: Object.assign({siteId: ids.site}, input)})
                .call() || {}
        return ec.message.hasError() ? {error: ec.message.getErrorsString()} : {result: out.result}
    } catch (error) {
        return {error: String(error.message || error), kind: error.moquiErrorKind || null}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
    }
}
const productIdsOf = list => (list || []).map(card => card.id)

spec({
    setupSpec() {
        system(() => {
            organization(ids.org, "Catalog organization")
            organization(ids.otherOrg, "Catalog other organization")
            make(S + "ProductStore", {
                productStoreId: ids.store,
                storeName: "Catalog store",
                organizationPartyId: ids.org,
                defaultCurrencyUomId: "USD",
                defaultLocale: "en_US"
            })
            make(S + "ProductStore", {
                productStoreId: ids.otherStore,
                storeName: "Other store",
                organizationPartyId: ids.otherOrg,
                defaultCurrencyUomId: "USD"
            })
            make("mantle.public.PublicSite", {
                siteId: ids.site,
                ownerPartyId: ids.org,
                name: "Catalog site",
                statusId: "PsiPublished",
                locale: "en",
                generation: 3
            })
            make("mantle.public.PublicSiteApp", {
                siteId: ids.site,
                appMountId: "shop",
                appCode: "shop",
                pathPrefix: "/shop",
                disabled: "N",
                targetId: ids.store
            })
            make("mantle.product.category.ProductCategory", {productCategoryId: ids.root, categoryName: "Catalog root"})
            make("mantle.product.category.ProductCategory", {productCategoryId: ids.category, categoryName: "Catalog things"})
            // a category of the tree with an unpublished product alone
            make("mantle.product.category.ProductCategory", {productCategoryId: ids.root + "_NEW", categoryName: "Not yet"})
            for (const productCategoryId of [ids.category, ids.root + "_NEW"])
                make("mantle.product.category.ProductCategoryRollup", {
                    productCategoryId,
                    parentProductCategoryId: ids.root,
                    fromDate: 0
                })
            make(S + "ProductStoreCategory", {
                productStoreId: ids.store,
                productCategoryId: ids.root,
                storeCategoryTypeEnumId: "PsctBrowseRoot",
                fromDate: 0
            })
            for (const productId of [ids.plain, ids.other, ids.unpublished, ids.free, ids.noPrice, ids.storePriced])
                product(productId)
            product(ids.draft, {statusId: "PrdDraft"})
            product(ids.virtual, {productTypeEnumId: "PtVirtual"})
            for (const variantId of [ids.red, ids.blue]) {
                product(variantId)
                make("mantle.product.ProductAssoc", {
                    productId: ids.virtual,
                    toProductId: variantId,
                    productAssocTypeEnumId: "PatVariant",
                    fromDate: 0
                })
                price(variantId, "12.50")
            }
            price(ids.plain, "10.00")
            price(ids.draft, "5.00")
            price(ids.other, "9.00")
            price(ids.unpublished, "4.00")
            price(ids.free, "0")
            // a row of the store's organization: the authority's price for the store; get#ProductPrice gives the public none
            price(ids.storePriced, "7.00", {vendorPartyId: ids.org})
            // the signed-in customer's own row (john.doe's party) and another party's, both more specific than the store's
            state.customerPartyId = ec.user.userAccount.partyId
            make("mantle.party.Party", {partyId: ids.otherParty, partyTypeEnumId: "PtyPerson"})
            price(ids.storePriced, "6.00", {vendorPartyId: ids.org, customerPartyId: state.customerPartyId})
            price(ids.storePriced, "2.00", {vendorPartyId: ids.org, customerPartyId: ids.otherParty})
            for (const productId of [ids.plain, ids.draft, ids.virtual, ids.free, ids.noPrice, ids.storePriced])
                published(ids.store, productId)
            published(ids.store, ids.blue, "PspkExcluded")
            // P4 (F64): the large variant has no price of its own: its virtual's 20.00 and its distinguishing feature's
            // 3.00 extra (the store organization's feature); another organization's feature extra is never added
            product(ids.sized, {productTypeEnumId: "PtVirtual"})
            product(ids.large)
            make("mantle.product.ProductAssoc", {
                productId: ids.sized,
                toProductId: ids.large,
                productAssocTypeEnumId: "PatVariant",
                fromDate: 0
            })
            price(ids.sized, "20.00")
            make("mantle.product.feature.ProductFeature", {
                productFeatureId: ids.largeFeature,
                productFeatureTypeEnumId: "PftSize",
                description: "Large",
                ownerPartyId: ids.org
            })
            make("mantle.product.feature.ProductFeature", {
                productFeatureId: ids.otherFeature,
                productFeatureTypeEnumId: "PftColor",
                description: "Gold",
                ownerPartyId: ids.otherOrg
            })
            for (const [productFeatureId, amount] of [
                [ids.largeFeature, "3.00"],
                [ids.otherFeature, "100.00"]
            ])
                make("mantle.product.feature.ProductFeatureAppl", {
                    productId: ids.large,
                    productFeatureId,
                    applTypeEnumId: "PfatDistinguishing",
                    fromDate: 0,
                    amount
                })
            published(ids.store, ids.sized)
            // P4 (F61): images of a public product (a png and an svg, which is not served) and of a draft
            for (const [productContentId, productId, location] of [
                [prefix + "_IMG_PNG", ids.plain, "component://mr-mantle/test/none/plain.png"],
                [prefix + "_IMG_SVG", ids.plain, "component://mr-mantle/test/none/plain.svg"],
                [prefix + "_IMG_DRAFT", ids.draft, "component://mr-mantle/test/none/draft.png"],
                // Shop P8 (F75): a location of another scheme is never read
                [prefix + "_IMG_FILE", ids.plain, "file:///etc/plain.png"]
            ])
                make("mantle.product.ProductContent", {
                    productContentId,
                    productId,
                    productContentTypeEnumId: "PcntImageSmall",
                    contentLocation: location,
                    description: "A picture",
                    sequenceNum: 1
                })
            // Big-Reviews1 (Easy-Wins A2-05): a medium size made of the png (its sourceProductContentId), one image with it
            make("mantle.product.ProductContent", {
                productContentId: prefix + "_IMG_PNG_M",
                productId: ids.plain,
                productContentTypeEnumId: "PcntImageMedium",
                contentLocation: "component://mr-mantle/test/none/plain-medium.png",
                description: "A picture",
                sequenceNum: 1,
                sourceProductContentId: prefix + "_IMG_PNG"
            })
            published(ids.otherStore, ids.other)
            make("mantle.product.category.ProductCategoryMember", {
                productCategoryId: ids.root + "_NEW",
                productId: ids.unpublished,
                fromDate: 0
            })
            for (const productId of [ids.plain, ids.draft, ids.virtual, ids.other, ids.unpublished])
                make("mantle.product.category.ProductCategoryMember", {productCategoryId: ids.category, productId, fromDate: 0})
            // a published page (its version 1) whose wiki has a later draft, and a page bound with no published version
            wiki("create#WikiSpace", {wikiSpaceId: ids.space, description: "Catalog pages"})
            const pageId = wiki("update#WikiPage", {
                wikiSpaceId: ids.space,
                pageName: "Shipping",
                pageText: "Published shipping text\n"
            }).wikiPageId
            const version = wiki("get#WikiPageHistory", {wikiPageId: pageId}).versionList[0].versionName
            wiki("set#PublishedVersion", {wikiPageId: pageId, publishedVersionName: version})
            wiki("update#WikiPage", {
                wikiSpaceId: ids.space,
                wikiPageId: pageId,
                pageName: "Shipping",
                pageText: "Draft shipping text\n"
            })
            const draftId = wiki("update#WikiPage", {
                wikiSpaceId: ids.space,
                pageName: "Secret",
                pageText: "Unpublished text\n"
            }).wikiPageId
            make("mantle.public.PublicSitePage", {
                siteId: ids.site,
                appMountId: "shop",
                routePath: "shipping",
                title: "Shipping info",
                wikiPageId: pageId,
                versionName: version,
                fromDate: 0
            })
            make("mantle.public.PublicSitePage", {
                siteId: ids.site,
                appMountId: "shop",
                routePath: "secret",
                title: "Shipping secret",
                wikiPageId: draftId,
                fromDate: 0
            })
        })
    },
    cleanup() {
        login("john.doe")
    }
})

feature("every read shows only the store's public products and live pages, and a page's exact published version", {
    when() {
        return {
            listed: read("find#Products", {}),
            category: read("get#Category", {productCategoryId: ids.category}),
            tree: read("get#Categories", {}),
            search: read("search#Shop", {query: "Catalog"}),
            pageSearch: read("search#Shop", {query: "shipping"}),
            paths: (read("get#Sitemap", {}).result?.entries || []).map(entry => entry.path),
            virtual: read("get#Product", {productId: ids.virtual}),
            draft: read("get#Product", {productId: ids.draft}),
            excluded: read("get#Product", {productId: ids.blue}),
            other: read("get#Product", {productId: ids.other}),
            otherCategory: read("get#Category", {productCategoryId: "PopcAllProducts"}),
            newCategory: ["get#Category", "find#Products"].map(
                name => read(name, {productCategoryId: ids.root + "_NEW"}).error || ""
            ),
            noMatch: read("find#Products", {productCategoryId: ids.category, query: "nothing like it"}),
            page: read("get#Page", {routePath: "shipping"}),
            secret: read("get#Page", {routePath: "secret"}),
            badSort: read("find#Products", {sort: "productName desc"})
        }
    },
    then({
        listed,
        category,
        tree,
        search,
        pageSearch,
        paths,
        virtual,
        draft,
        excluded,
        other,
        otherCategory,
        newCategory,
        noMatch,
        page,
        secret,
        badSort
    }) {
        listed.result.generation == 3
        listed.result.releaseId == null
        productIdsOf(listed.result.products).sort() ==
            [ids.free, ids.noPrice, ids.plain, ids.sized, ids.storePriced, ids.virtual].sort()
        productIdsOf(category.result.products).sort() == [ids.plain, ids.virtual].sort()
        category.result.category.url == "/shop/categories/" + ids.category + "/catalog-things"
        tree.result.categories.map(node => node.id) == [ids.category]
        !productIdsOf(search.result.products).some(id => [ids.draft, ids.blue, ids.other, ids.unpublished].includes(id))
        productIdsOf(search.result.products).includes(ids.plain)
        pageSearch.result.pages.map(link => link.url) == ["/shop/pages/shipping"]
        paths.includes("/shop/products/" + ids.plain + "/catalog-" + ids.plain.toLowerCase().replace(/_/g, "-"))
        paths.includes("/shop/pages/shipping")
        !paths.some(path => [ids.draft, ids.blue, ids.red, ids.other, ids.unpublished].some(id => path.includes("/" + id + "/")))
        !paths.includes("/shop/pages/secret")
        virtual.result.product.variants.map(variant => variant.id) == [ids.red]
        virtual.result.product.price.display.includes("12.50")
        draft.error.includes("NOT_AVAILABLE")
        excluded.error.includes("NOT_AVAILABLE")
        other.error.includes("NOT_AVAILABLE")
        otherCategory.error.includes("NOT_AVAILABLE")
        newCategory.every(error => error.includes("NOT_AVAILABLE"))
        noMatch.result.products.length == 0
        page.result.page.body.$richText.includes("Published shipping text")
        !page.result.page.body.$richText.includes("Draft")
        secret.error.includes("NOT_AVAILABLE")
        badSort.error.includes("VALUE_INVALID")
    }
})

feature("prices are the store authority's: a zero price, an unavailable one, a store row the public price omits; no trace", {
    when() {
        const publicPrice = (() => {
            logout()
            try {
                return ec.service
                    .sync()
                    .name("mantle.product.PriceServices.get#ProductPrice")
                    .parameters({productId: ids.storePriced, productStoreId: ids.store, priceUomId: "USD", explain: true})
                    .call()
            } finally {
                login("john.doe")
            }
        })()
        return {
            free: read("get#Product", {productId: ids.free}),
            none: read("get#Product", {productId: ids.noPrice}),
            store: read("get#Product", {productId: ids.storePriced}),
            quote: read("quote#Selection", {productId: ids.plain, quantity: "3"}),
            variantQuote: read("quote#Selection", {productId: ids.virtual, variantId: ids.blue}),
            publicPrice
        }
    },
    then({free, none, store, quote, variantQuote, publicPrice}) {
        free.result.product.price.available == true
        free.result.product.price.amount == "0.00"
        none.result.product.price.available == false
        none.result.product.price.amount == null
        none.result.product.price.display == "Price unavailable"
        none.result.product.availability.purchasable == false
        store.result.product.price.amount == "7.00"
        publicPrice.priceAvailable == false
        quote.result.total.amount == "30.00"
        quote.result.quantity == 3
        variantQuote.error.includes("VALUE_INVALID")
        !JSON.stringify([free, none, store, quote]).includes("priceTrace")
        !JSON.stringify([free, none, store, quote]).includes("productPriceId")
        !JSON.stringify([free, none, store, quote]).toLowerCase().includes("cost")
    }
})

feature("a signed-in customer gets its own price row, never another party's; get#ProductPrice takes no storeAuthority", {
    when() {
        const forged = (() => {
            logout()
            try {
                // an undeclared parameter is dropped, so no caller of get#ProductPrice can ask for the store's authority
                return ec.service
                    .sync()
                    .name("mantle.product.PriceServices.get#ProductPrice")
                    .parameters({productId: ids.storePriced, productStoreId: ids.store, priceUomId: "USD", storeAuthority: true})
                    .call()
            } finally {
                login("john.doe")
            }
        })()
        return {mine: read("get#Product", {productId: ids.storePriced}, "john.doe"), forged}
    },
    then({mine, forged}) {
        mine.result.product.price.amount == "6.00"
        forged.priceAvailable == false
    }
})

feature("a variant priced by its virtual gets the store's feature extras as the authority's price, not the public's (F64)", {
    when() {
        const publicPrice = (() => {
            logout()
            try {
                return ec.service
                    .sync()
                    .name("mantle.product.PriceServices.get#ProductPrice")
                    .parameters({productId: ids.large, productStoreId: ids.store, priceUomId: "USD"})
                    .call()
            } finally {
                login("john.doe")
            }
        })()
        return {quote: read("quote#Selection", {productId: ids.sized, variantId: ids.large}), publicPrice}
    },
    then({quote, publicPrice}) {
        quote.result.unitPrice.amount == "23.00"
        String(publicPrice.price) == "20"
    }
})

feature(
    "a public product's image is served by its content id, a draft's and an unserved type's not (F61); search text is words (F67)",
    {
        when() {
            return {
                plain: read("get#Product", {productId: ids.plain}),
                png: read("get#ProductImage", {productContentId: prefix + "_IMG_PNG"}),
                svg: read("get#ProductImage", {productContentId: prefix + "_IMG_SVG"}),
                draft: read("get#ProductImage", {productContentId: prefix + "_IMG_DRAFT"}),
                // Shop P8 (F75): the link's generation; only the current one's answer may be kept by a shared cache
                generation: String(ec.entity.find("mantle.public.PublicSite").condition("siteId", ids.site).disableAuthz().one().generation),
                fileScheme: read("get#ProductImage", {productContentId: prefix + "_IMG_FILE"})
            }
        },
        then({plain, png, svg, draft, generation, fileScheme}) {
            // F67: the visitor's search text reaches the index as words, its query syntax escaped
            ec.resource
                .script("component://mr-mantle/service/mantle/product/ShopCatalog.js")
                .simpleQuery('name:mug* AND (red OR "x")') == 'name\\:mug\\* and \\(red or \\"x\\"\\)'
            ec.resource.script("component://mr-mantle/service/mantle/product/ShopCatalog.js").simpleQuery(">10 <a") == " 10  a"

            plain.result.product.image.url == "/shop/media?productContentId=" + prefix + "_IMG_PNG&v=" + generation
            plain.result.product.image.alt == "A picture"
            // the card's is the small; the page shows the png once, in its largest size made (A2-05)
            plain.result.product.images.length == 1
            plain.result.product.images[0].url.includes("productContentId=" + prefix + "_IMG_PNG_M&")
            png.result.file.mimeType == "image/png"
            png.result.location == "component://mr-mantle/test/none/plain.png"
            png.result.file.cacheControl == "no-store"
            read("get#ProductImage", {productContentId: prefix + "_IMG_PNG", v: generation}).result.file.cacheControl ==
                "public, max-age=60"
            read("get#ProductImage", {productContentId: prefix + "_IMG_PNG", v: "1"}).result.file.cacheControl == "no-store"
            fileScheme.error.includes("NOT_AVAILABLE")
            svg.error.includes("NOT_AVAILABLE")
            draft.error.includes("NOT_AVAILABLE")
        }
    }
)

feature("a product's name and description are read only from its own content folder; another location is not published (SEC-PSS-82)", {
    when() {
        const owned = "dbresource://mantle/content/product/" + ids.free + "/content_" + prefix + "_DESC_OWN/description.html"
        const created = system(() => {
            ec.resource.getLocationReference(owned).putText("<p>The product's own description</p>")
            // rows of the store (ranked first) naming files of the server, and one of any store in the product's folder
            make("mantle.product.ProductContent", {
                productContentId: prefix + "_NAME_CONF",
                productId: ids.free,
                productStoreId: ids.store,
                productContentTypeEnumId: "PcntProductName",
                contentLocation: "component://mr-mantle/MoquiConf.xml"
            })
            make("mantle.product.ProductContent", {
                productContentId: prefix + "_DESC_CONF",
                productId: ids.free,
                productStoreId: ids.store,
                productContentTypeEnumId: "PcntDescriptionLong",
                contentLocation: "component://mr-mantle/MoquiConf.xml"
            })
            make("mantle.product.ProductContent", {
                productContentId: prefix + "_DESC_OWN",
                productId: ids.free,
                productContentTypeEnumId: "PcntDescriptionLong",
                contentLocation: owned
            })
            // the product service makes no name or description row of another location
            try {
                call("mantle.product.ProductServices.create#ProductContent", {
                    productId: ids.free,
                    productContentTypeEnumId: "PcntDescription",
                    contentLocation: "component://mr-mantle/MoquiConf.xml"
                })
                return "created"
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message || error)
            }
        })
        const refusal = work =>
            system(() => {
                try {
                    work()
                    return "done"
                } catch (error) {
                    ec.message.clearErrors()
                    return String(error.message || error)
                }
            })
        // nor moves a row there by an update, nor takes an encoded step out of the product's folder
        const updated = refusal(() =>
            call("mantle.product.ProductServices.update#ProductContent", {
                productContentId: prefix + "_DESC_OWN",
                contentLocation: "component://mr-mantle/MoquiConf.xml"
            })
        )
        const encoded = refusal(() =>
            call("mantle.product.ProductServices.create#ProductContent", {
                productId: ids.free,
                productContentTypeEnumId: "PcntDescription",
                contentLocation: "dbresource://mantle/content/product/" + ids.free + "/%2e%2e/" + ids.plain + "/x.html"
            })
        )
        const location = system(() =>
            ec.entity.find("mantle.product.ProductContent").condition("productContentId", prefix + "_DESC_OWN").one().contentLocation
        )
        return {created, updated, encoded, location, owned, free: read("get#Product", {productId: ids.free})}
    },
    then({created, updated, encoded, location, owned, free}) {
        created.includes("a location is not taken")
        updated.includes("a location is not taken")
        encoded.includes("a location is not taken")
        location == owned
        free.result.product.name == "Catalog " + ids.free
        free.result.product.description.$richText.includes("The product's own description")
        !JSON.stringify(free.result).includes("mantle")
    }
})

feature("every product and category content type takes a location only in its record's own folder; a staff screen streams no other file (SEC-BAP-138)", {
    when() {
        const refusal = work =>
            system(() => {
                try {
                    work()
                    return "done"
                } catch (error) {
                    ec.message.clearErrors()
                    return String(error.message || error)
                }
            })
        const P = "mantle.product.ProductServices."
        const category = prefix + "_LOC_CAT"
        system(() => {
            make("mantle.product.category.ProductCategory", {productCategoryId: category, categoryName: "Location spec"})
            // an image row as the demo data makes one: a component's image
            make("mantle.product.ProductContent", {
                productContentId: prefix + "_IMG_DEMO",
                productId: ids.free,
                productContentTypeEnumId: "PcntImageSmall",
                contentLocation: "component://mr-marble/screen/ssstatic/images/Sales.png"
            })
        })
        const content = ec.resource.script("component://mr-mantle/service/mantle/product/Content.js")
        const served = location =>
            content.served({productId: ids.free, contentLocation: location}, content.config({recordKind: "product"}))
        return {
            image: refusal(() =>
                call(P + "create#ProductContent", {
                    productId: ids.free,
                    productContentTypeEnumId: "PcntImageSmall",
                    contentLocation: "runtime://conf/MoquiDevConf.xml"
                })
            ),
            categoryRow: refusal(() =>
                call(P + "create#ProductCategoryContent", {
                    productCategoryId: category,
                    categoryContentTypeEnumId: "PcctDescription",
                    contentLocation: "file:///etc/passwd"
                })
            ),
            moved: refusal(() =>
                call(P + "update#ProductContent", {productContentId: prefix + "_IMG_DEMO", contentLocation: "https://elsewhere.test/x.png"})
            ),
            // the demo image's other fields still change
            described: refusal(() => call(P + "update#ProductContent", {productContentId: prefix + "_IMG_DEMO", description: "Demo"})),
            demoServed: served("component://mr-marble/screen/ssstatic/images/Sales.png"),
            confServed: served("component://mr-mantle/MoquiConf.xml"),
            runtimeServed: served("runtime://conf/MoquiDevConf.png"),
            // an image of the content store only under a content root (SEC-BAP-138 review)
            storeServed: served("dbresource://mantle/content/product/OTHER/content_1/photo.png"),
            outsideServed: served("dbresource://ironstone/secrets/photo.png")
        }
    },
    then(r) {
        r.image.includes("a location is not taken") && r.categoryRow.includes("a location is not taken")
        r.moved.includes("a location is not taken")
        r.described == "done"
        r.demoServed == true && r.confServed == false && r.runtimeServed == false
        r.storeServed == true && r.outsideServed == false
    }
})

// SEC-PSS-08: a shop search, and a product list by text, is counted against its requester, 120 in ten minutes; past that it
// is refused as a rate limit, and the list without text still answers
feature("shop searches are counted against the requester (SEC-PSS-08)", {
    when() {
        const requester = ec.resource.script("component://framework/service/org/moqui/public/Account.js").requesterKey()
        const window = Math.floor(ec.user.timestampMillis(ec.user.nowTimestamp) / 600000)
        const bucketId = ec.user.singleUseCodeHash("shop-search:" + requester + ":" + window)
        const bucket = () =>
            ec.entity.find("moqui.server.BucketCounter").condition({bucketId}).disableAuthz()
        const before = read("search#Shop", {query: "Catalog"})
        // the requester's window already holds 120 searches
        system(() => {
            const row = bucket().one()
            row.set("countValue", 120)
            row.update()
        })
        const past = read("search#Shop", {query: "Catalog"})
        const listPast = read("find#Products", {query: "Catalog"})
        const browsed = read("find#Products", {})
        system(() => bucket().deleteAll())
        const listed = read("find#Products", {query: "Catalog"})
        const counted = system(() => Number(bucket().one().countValue))
        system(() => bucket().deleteAll())
        return {before, past, listPast, browsed, listed, counted}
    },
    then({before, past, listPast, browsed, listed, counted}) {
        !before.error
        past.error.includes("RATE_LIMITED")
        listPast.error.includes("RATE_LIMITED")
        browsed.result.products.length > 0
        listed.result.products.length > 0
        counted == 1
    }
})
