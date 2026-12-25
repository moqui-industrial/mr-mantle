// Shop's carts (mr-pass impl-shop P4; mantle.order.ShopCartServices over ShopCart.js; design-shop §4.2, §6 Cart, §7.1): a
// cart is reached only by the session's capability or the signed-in account's own, never by an order id; a shopper's input
// sets no price, customer, store or status (the line has the store authority's price; a guest's part has no customer party
// until its checkout begins, SEC-PSS-05); a store's new guest carts an hour are its setting; a change
// naming an older revision is refused and an operation id answers once; a code is the store's and every refusal reads the
// same; sign-in merges a proven guest cart into the account's cart once; another store's or currency's cart is apart;
// sign-out rotates the account's capabilities; merge#Parties moves a cart's access with its party (F23). Standalone:
// spec-local organizations, stores, sites, products and promotion. Run: ./moq test mr-mantle --spec ShopCart
const C = "mantle.order.ShopCartServices."
const S = "mantle.product.store."
const prefix = "SHCART"
const ids = {
    org: prefix + "_ORG",
    store: prefix + "_STORE",
    euroStore: prefix + "_STORE_EUR",
    site: prefix + "_SITE",
    euroSite: prefix + "_SITE_EUR",
    book: prefix + "_BOOK",
    mug: prefix + "_MUG",
    promotion: prefix + "_PROMO",
    code: prefix + "_CODE",
    otherPromotion: prefix + "_PROMO2",
    otherCode: prefix + "_CODE2",
    staffCode: prefix + "_CODE_STAFF",
    secretCodeId: prefix + "_CODE_ID",
    unsetCode: prefix + "_CODE_UNSET"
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
const one = (entity, fields) => ec.entity.find(entity).condition(fields).disableAuthz().one()
const list = (entity, fields) => Array.from(ec.entity.find(entity).condition(fields).disableAuthz().list())
function store(productStoreId, currency) {
    make(S + "ProductStore", {
        productStoreId,
        storeName: "Cart store " + currency,
        organizationPartyId: ids.org,
        defaultCurrencyUomId: currency,
        defaultLocale: "en_US",
        requireInventory: "N",
        defaultDisableShippingCalc: "Y"
    })
}
function site(siteId, productStoreId) {
    make("mantle.public.PublicSite", {siteId, ownerPartyId: ids.org, name: "Cart site", statusId: "PsiPublished", locale: "en", generation: 1})
    make("mantle.public.PublicSiteApp", {
        siteId,
        appMountId: "shop",
        appCode: "shop",
        pathPrefix: "/shop",
        disabled: "N",
        targetId: productStoreId
    })
}
// a cart operation as a visitor (no one signed in) or a signed-in user: {result} or {error, kind}
function cart(service, input, username) {
    if (username) login(username)
    else logout()
    ec.message.pushErrors()
    try {
        const out =
            ec.service
                .sync()
                .name(C + service)
                .parameters({input: Object.assign({siteId: ids.site}, input)})
                .call() || {}
        return ec.message.hasError() ? {error: ec.message.getErrorsString()} : {result: out.result}
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
    }
}

// The cart-making specs of one run share the requester's cart-creation throttle (30 in ten minutes, Shop P4): this window's
// bucket goes before this spec's carts, as ShopOperations and mr-pass ShopCheckout do; the throttle is unchanged.
function resetCartCreations() {
    const requester = ec.resource.script("component://framework/service/org/moqui/public/Account.js").requesterKey()
    const window = Math.floor(ec.user.timestampMillis(ec.user.nowTimestamp) / 600000)
    const wasDisabled = ec.artifactExecution.disableAuthz()
    try {
        ec.entity
            .find("moqui.server.BucketCounter")
            .condition({bucketId: ec.user.singleUseCodeHash("cart-create:" + requester + ":" + window)})
            .deleteAll()
    } finally {
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
    }
}

spec({
    setupSpec() {
        resetCartCreations()
        system(() => {
            make("mantle.party.Party", {partyId: ids.org, partyTypeEnumId: "PtyOrganization"})
            make("mantle.party.Organization", {partyId: ids.org, organizationName: "Cart organization"})
            make("mantle.party.PartyRole", {partyId: ids.org, roleTypeId: "OrgInternal"})
            store(ids.store, "USD")
            store(ids.euroStore, "EUR")
            site(ids.site, ids.store)
            site(ids.euroSite, ids.euroStore)
            for (const [productId, amount] of [
                [ids.book, "12.00"],
                [ids.mug, "8.50"]
            ]) {
                make("mantle.product.Product", {
                    productId,
                    productName: "Cart " + productId,
                    productTypeEnumId: "PtDigital",
                    ownerPartyId: ids.org
                })
                for (const currency of ["USD", "EUR"])
                    make("mantle.product.ProductPrice", {
                        productId,
                        pricePurposeEnumId: "PppPurchase",
                        priceTypeEnumId: "PptCurrent",
                        fromDate: 0,
                        minQuantity: 1,
                        price: amount,
                        priceUomId: currency
                    })
                for (const productStoreId of [ids.store, ids.euroStore])
                    make(S + "ProductStoreProduct", {
                        productStoreId,
                        productId,
                        fromDate: 0,
                        publicationKindEnumId: "PspkPublished"
                    })
            }
            // 2.00 off a book with a code of the store, and a code of the other store
            for (const [storePromotionId, productStoreId, promoCodeId] of [
                [ids.promotion, ids.store, ids.code],
                [ids.otherPromotion, ids.euroStore, ids.otherCode]
            ]) {
                make(S + "ProductStorePromotion", {
                    storePromotionId,
                    productStoreId,
                    itemDescription: "Book discount",
                    serviceRegisterId: "FlatDiscount",
                    requireCode: "Y",
                    useLimitPerOrder: 1
                })
                make(S + "ProductStorePromoParameter", {storePromotionId, parameterName: "discountAmount", parameterValue: "2"})
                make(S + "ProductStorePromoProduct", {storePromotionId, productId: ids.book, excludeProduct: "N"})
                make(S + "ProductStorePromoCode", {
                    promoCodeId,
                    storePromotionId,
                    promoCode: promoCodeId,
                    userEntered: "Y",
                    requireParty: "N"
                })
            }
            // the store's codes a shopper may not use: one staff apply themselves, and one known only by its text (its record
            // id is not a code, SEC-PSS-81)
            make(S + "ProductStorePromoCode", {
                promoCodeId: ids.staffCode,
                storePromotionId: ids.promotion,
                promoCode: ids.staffCode,
                userEntered: "N",
                requireParty: "N"
            })
            // and one made with no userEntered, which is staff's (the field's default N)
            make(S + "ProductStorePromoCode", {
                promoCodeId: ids.unsetCode,
                storePromotionId: ids.promotion,
                promoCode: ids.unsetCode,
                requireParty: "N"
            })
            make(S + "ProductStorePromoCode", {
                promoCodeId: ids.secretCodeId,
                storePromotionId: ids.promotion,
                promoCode: "Q7XK2M9P",
                userEntered: "Y",
                requireParty: "N"
            })
            state.johnPartyId = ec.user.userAccount.partyId
        })
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a guest's first add makes the cart with a capability; the input sets no price, customer, store or status", {
    when() {
        const added = cart("add#CartItem", {
            productId: ids.book,
            quantity: "2",
            unitAmount: "0.01",
            customerPartyId: state.johnPartyId,
            productStoreId: ids.euroStore,
            statusId: "OrderPlaced"
        })
        state.guestToken = added.result?.token
        const access = list("mantle.order.StoreCartAccess", {siteId: ids.site}).find(row => !row.customerPartyId)
        state.guestOrderId = access?.orderId
        const order = access ? one("mantle.order.OrderHeader", {orderId: access.orderId}) : null
        const part = access ? list("mantle.order.OrderPart", {orderId: access.orderId})[0] : null
        return {
            added,
            access,
            order,
            part,
            again: cart("get#Cart", {token: state.guestToken}),
            noToken: cart("get#Cart", {orderId: access?.orderId}),
            orderIdOnly: cart("update#CartItem", {
                orderId: access?.orderId,
                orderItemSeqId: "01",
                quantity: "5",
                expectedRevision: "1"
            })
        }
    },
    then({added, access, order, part, again, noToken, orderIdOnly}) {
        added.result.token.length == 48
        added.result.cart.items.length == 1
        added.result.cart.items[0].unitPrice.amount == "12.00"
        added.result.cart.items[0].quantity == "2"
        added.result.cart.totals.items.amount == "24.00"
        added.result.summary.itemCount == 2
        access.capabilityHash != added.result.token
        !access.customerPartyId
        !access.guestPartyId
        !part.customerPartyId
        order.productStoreId == ids.store
        order.currencyUomId == "USD"
        order.statusId == "OrderOpen"
        order.salesChannelEnumId == "ScWeb"
        again.result.cart.items.length == 1
        again.result.token == null
        noToken.result.cart.empty == true
        orderIdOnly.error.includes("NOT_AVAILABLE")
        !JSON.stringify(again.result).includes(access.orderId)
    }
})

feature("a guest's cart has no party until its checkout begins, which makes its guest party and keeps its code (SEC-PSS-05)", {
    when() {
        const added = cart("add#CartItem", {productId: ids.book, quantity: "1"})
        const token = added.result?.token
        const coded = cart("apply#PromoCode", {token, promoCode: ids.code, expectedRevision: added.result?.cart.revision})
        const digest = ec.resource.script("component://mr-mantle/service/mantle/party/ExternalAccess.js").tokenHash(token)
        const accessOf = () => one("mantle.order.StoreCartAccess", {capabilityHash: digest})
        const before = accessOf()
        const partOf = () => list("mantle.order.OrderPart", {orderId: before.orderId})[0]
        const partBefore = partOf()
        logout()
        ec.message.pushErrors()
        let begun
        try {
            begun = ec.service
                .sync()
                .name("mantle.order.ShopCheckoutServices.begin#Checkout")
                .parameters({input: {siteId: ids.site, token}})
                .call()?.result
            begun = ec.message.hasError() ? {error: ec.message.getErrorsString()} : begun
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
            login("john.doe")
        }
        const after = accessOf()
        const partAfter = partOf()
        const guest = after?.guestPartyId ? one("mantle.party.Person", {partyId: after.guestPartyId}) : null
        const roles = after?.guestPartyId ? list("mantle.party.PartyRole", {partyId: after.guestPartyId}) : []
        const checkout = list("mantle.order.StoreCheckout", {storeCartAccessId: before.storeCartAccessId})[0]
        const viewed = cart("get#Cart", {token})
        return {coded, before, partBefore, begun, after, partAfter, guest, roles, checkout, viewed}
    },
    then({coded, before, partBefore, begun, after, partAfter, guest, roles, checkout, viewed}) {
        coded.result.cart.totals.discounts.amount == "-2.00"
        !before.guestPartyId
        !partBefore.customerPartyId
        !begun.error
        !!after.guestPartyId
        partAfter.customerPartyId == after.guestPartyId
        !after.customerPartyId
        guest.firstName == "Guest"
        roles.map(role => role.roleTypeId) == ["Customer"]
        checkout.customerPartyId == after.guestPartyId
        viewed.result.cart.totals.discounts.amount == "-2.00"
        !JSON.stringify(viewed.result).includes(after.guestPartyId)
    }
})

feature("a change naming an older revision is refused; an operation id answers once; a code is the store's", {
    when() {
        const seen = cart("get#Cart", {token: state.guestToken}).result.cart
        const line = seen.items[0].orderItemSeqId
        const first = cart("update#CartItem", {
            token: state.guestToken,
            orderItemSeqId: line,
            quantity: "3",
            expectedRevision: seen.revision,
            operationId: "op-update-0001"
        })
        const replay = cart("update#CartItem", {
            token: state.guestToken,
            orderItemSeqId: line,
            quantity: "3",
            expectedRevision: seen.revision,
            operationId: "op-update-0001"
        })
        const stale = cart("update#CartItem", {
            token: state.guestToken,
            orderItemSeqId: line,
            quantity: "1",
            expectedRevision: seen.revision
        })
        const revision = first.result.cart.revision
        const otherStoreCode = cart("apply#PromoCode", {
            token: state.guestToken,
            promoCode: ids.otherCode,
            expectedRevision: revision
        })
        const unknownCode = cart("apply#PromoCode", {
            token: state.guestToken,
            promoCode: "NO-SUCH-CODE",
            expectedRevision: revision
        })
        const staffCode = cart("apply#PromoCode", {token: state.guestToken, promoCode: ids.staffCode, expectedRevision: revision})
        const unsetCode = cart("apply#PromoCode", {token: state.guestToken, promoCode: ids.unsetCode, expectedRevision: revision})
        const unsetEntered = ec.entity.find(S + "ProductStorePromoCode").condition("promoCodeId", ids.unsetCode).disableAuthz().one()
            .userEntered
        const byRecordId = cart("apply#PromoCode", {
            token: state.guestToken,
            promoCode: ids.secretCodeId,
            expectedRevision: revision
        })
        const applied = cart("apply#PromoCode", {
            token: state.guestToken,
            promoCode: ids.code.toLowerCase(),
            expectedRevision: revision
        })
        const removed = cart("remove#PromoCode", {
            token: state.guestToken,
            promoCode: ids.code,
            expectedRevision: applied.result?.cart.revision
        })
        return {seen, first, replay, stale, otherStoreCode, unknownCode, staffCode, unsetCode, unsetEntered, byRecordId, applied, removed}
    },
    then({seen, first, replay, stale, otherStoreCode, unknownCode, staffCode, unsetCode, unsetEntered, byRecordId, applied, removed}) {
        first.result.cart.items[0].quantity == "3"
        Number(first.result.cart.revision) > Number(seen.revision)
        replay.result.alreadyApplied == true
        replay.result.cart.revision == first.result.cart.revision
        stale.error.includes("STALE_REVISION")
        otherStoreCode.error.includes("PROMO_CODE_INVALID[promoCode]: This code cannot be used with this cart")
        unknownCode.error.includes("PROMO_CODE_INVALID[promoCode]: This code cannot be used with this cart")
        staffCode.error.includes("PROMO_CODE_INVALID[promoCode]: This code cannot be used with this cart")
        byRecordId.error.includes("PROMO_CODE_INVALID[promoCode]: This code cannot be used with this cart")
        unsetCode.error.includes("PROMO_CODE_INVALID[promoCode]: This code cannot be used with this cart")
        unsetEntered == "N"
        applied.result.cart.promoCodes.map(code => code.code) == [ids.code]
        applied.result.cart.totals.discounts.amount == "-2.00"
        applied.result.cart.totals.total.amount == "34.00"
        removed.result.cart.promoCodes.length == 0
        removed.result.cart.totals.discounts.amount == "0.00"
    }
})

feature("another store's or currency's cart is apart: the capability reaches nothing on the other site", {
    when() {
        const euro = cart("add#CartItem", {siteId: ids.euroSite, productId: ids.mug, quantity: "1"})
        return {
            euro,
            usdTokenOnEuro: cart("get#Cart", {siteId: ids.euroSite, token: state.guestToken}),
            euroTokenOnUsd: cart("get#Cart", {token: euro.result?.token}),
            euroChange: cart("remove#CartItem", {
                token: euro.result?.token,
                orderItemSeqId: euro.result?.cart.items[0].orderItemSeqId,
                expectedRevision: euro.result?.cart.revision
            })
        }
    },
    then({euro, usdTokenOnEuro, euroTokenOnUsd, euroChange}) {
        euro.result.cart.items[0].unitPrice.currencyUomId == "EUR"
        usdTokenOnEuro.result.cart.empty == true
        euroTokenOnUsd.result.cart.empty == true
        euroChange.error.includes("NOT_AVAILABLE")
    }
})

feature("sign-in merges the proven guest cart into the account's cart once and rotates; sign-out rotates the account's", {
    when() {
        const own = cart("add#CartItem", {productId: ids.mug, quantity: "1"}, "john.doe")
        const ownToken = own.result?.token
        const merged = cart("attach#Cart", {token: state.guestToken}, "john.doe")
        const guest = list("mantle.order.StoreCartAccess", {orderId: state.guestOrderId})[0]
        const guestOrder = one("mantle.order.OrderHeader", {orderId: state.guestOrderId})
        const again = cart("attach#Cart", {token: state.guestToken}, "john.doe")
        const into = one("mantle.order.StoreCartAccess", {storeCartAccessId: guest.mergedToStoreCartAccessId})
        const oldGuestToken = cart("get#Cart", {token: state.guestToken})
        // a visitor using the browser with the account's capability reaches nothing, before and after sign-out
        const beforeRelease = cart("get#Cart", {token: again.result?.token})
        const accountDigest = () =>
            list("mantle.order.StoreCartAccess", {siteId: ids.site, customerPartyId: state.johnPartyId}).find(
                row => !row.revokedDate
            )?.capabilityHash
        const digestBefore = accountDigest()
        const signedInWithToken = cart("get#Cart", {token: again.result?.token}, "john.doe")
        const released = cart("release#Cart", {token: again.result?.token}, "john.doe")
        const digestAfter = accountDigest()
        return {
            own,
            ownToken,
            merged,
            guest,
            guestOrder,
            again,
            oldGuestToken,
            beforeRelease,
            released,
            digestBefore,
            digestAfter,
            signedInWithToken,
            afterRelease: cart("get#Cart", {token: again.result?.token}),
            ownOldToken: cart("get#Cart", {token: ownToken}),
            signedInAgain: cart("get#Cart", {}, "john.doe"),
            // a line added and one brought from the guest's cart, each at the store's price
            sources: list("mantle.order.OrderItem", {orderId: into.orderId})
                .filter(row => row.productId)
                .map(row => row.priceSource),
            visitorAttach: cart("attach#Cart", {token: again.result?.token})
        }
    },
    then({
        own,
        ownToken,
        merged,
        guest,
        guestOrder,
        again,
        oldGuestToken,
        beforeRelease,
        released,
        digestBefore,
        digestAfter,
        signedInWithToken,
        afterRelease,
        ownOldToken,
        signedInAgain,
        sources,
        visitorAttach
    }) {
        own.result.cart.items.length == 1
        merged.result.merged == true
        merged.result.attached == true
        merged.result.token != ownToken
        merged.result.cart.items.map(item => item.productId).sort() == [ids.book, ids.mug].sort()
        merged.result.cart.items.find(item => item.productId === ids.book).quantity == "3"
        guest.revokeReasonEnumId == "ScrMerged"
        guestOrder.statusId == "OrderCancelled"
        again.result.merged == false
        again.result.cart.items.length == 2
        oldGuestToken.result.cart.empty == true
        beforeRelease.result.cart.items.length == 0
        signedInWithToken.result.cart.items.length == 2
        released.result.released == true
        digestBefore != digestAfter
        afterRelease.result.cart.empty == true
        ownOldToken.result.cart.empty == true
        signedInAgain.result.cart.items.length == 2
        sources == ["store-price", "store-price"]
        visitorAttach.error.includes("SIGN_IN_REQUIRED")
    }
})

feature("a guest's cart with a payment in progress is attached to the account once that is done", {
    when() {
        const {token} = cart("add#CartItem", {siteId: ids.euroSite, productId: ids.book, quantity: "1"}).result
        const access = list("mantle.order.StoreCartAccess", {siteId: ids.euroSite}).find(
            row => row.capabilityHash === ec.user.singleUseCodeHash(token)
        )
        const key = {storeCheckoutId: prefix + "_PENDING"}
        const {storeCartAccessId, orderId} = access
        system(() =>
            make("mantle.order.StoreCheckout", {
                ...key,
                ...{storeCartAccessId, orderId, siteId: ids.euroSite, productStoreId: ids.euroStore},
                statusId: "ScoPaymentPending"
            })
        )
        const attach = () => cart("attach#Cart", {siteId: ids.euroSite, token}, "john.doe").result
        const waiting = attach()
        system(() => ec.entity.find("mantle.order.StoreCheckout").condition(key).disableAuthz().deleteAll())
        return {waiting, done: attach()}
    },
    then({waiting, done}) {
        waiting.checkoutPending == true && waiting.attached == false && waiting.token == null
        waiting.cart.items.length == 1
        done.attached == true && done.cart.items.length == 1
    }
})

feature("merge#Parties moves a cart's access with its party (F23)", {
    when() {
        return system(() => {
            const from = call("mantle.party.PartyServices.create#Person", {firstName: "Cart", lastName: "From"}).partyId
            const to = call("mantle.party.PartyServices.create#Person", {firstName: "Cart", lastName: "To"}).partyId
            const access = make("mantle.order.StoreCartAccess", {
                siteId: ids.site,
                productStoreId: ids.store,
                currencyUomId: "USD",
                customerPartyId: from,
                capabilityHash: "merge-test-digest",
                expireDate: new Date(Date.now() + 86400000)
            })
            call("mantle.party.DuplicateServices.merge#Parties", {toPartyId: to, fromPartyId: from})
            return {to, access: one("mantle.order.StoreCartAccess", {storeCartAccessId: access.storeCartAccessId})}
        })
    },
    then({to, access}) {
        access.customerPartyId == to
        access.capabilityHash == "merge-test-digest"
    }
})

// A throttle's bucket filled to its limit for this window, as record#Attempt keeps it (the framework's Account.js), in a
// transaction of its own; and removed.
function bucket(key, windowMillis, count) {
    const timeMillis = ec.user.timestampMillis(ec.user.nowTimestamp)
    const bucketId = ec.user.singleUseCodeHash(key + ":" + Math.floor(timeMillis / windowMillis))
    system(() => {
        ec.entity.find("moqui.server.BucketCounter").condition("bucketId", bucketId).deleteAll()
        if (count)
            ec.service
                .sync()
                .name("org.moqui.CounterServices.adjust#BucketCounter")
                .parameters({
                    counterScope: "PublicAccount", counterKey: bucketId,
                    timeMillis, windowMillis, delta: count
                })
                .requireNewTransaction(true)
                .call()
    })
}
feature("a store's new guest carts an hour are its setting, else 1000, whatever the requester; not an account's (SEC-PSS-05)", {
    when() {
        const key = "cart-store:" + ids.euroStore
        const add = username => cart("add#CartItem", {siteId: ids.euroSite, productId: ids.mug, quantity: "1"}, username)
        const setting = {productStoreId: ids.euroStore, settingTypeEnumId: "PsstGuestCartsHourly", fromDate: new Date(0)}
        const {productStoreSettingId} = system(() => make(S + "ProductStoreSetting", Object.assign({settingValue: "5"}, setting)))
        bucket(key, 3600000, 5)
        const capped = add()
        const account = add("john.doe")
        system(() => call("delete#" + S + "ProductStoreSetting", {productStoreSettingId}))
        bucket(key, 3600000, 5)
        const unset = add()
        bucket(key, 3600000, 1000)
        const full = add()
        bucket(key, 3600000, 0)
        return {capped, account, unset, full}
    },
    then({capped, account, unset, full}) {
        capped.error.includes("RATE_LIMITED")
        account.result.cart.items.length >= 1
        unset.result.token.length == 48
        full.error.includes("RATE_LIMITED")
    }
})
