// Shop's checkout and payment (mr-pass impl-shop P5; mantle.order.ShopCheckoutServices over ShopCheckout.js; design-shop
// §6 Checkout, §7.2-§7.3, §8): a guest checks out a physical item through the hosted test gateway (contact, address, the
// delivery quote, payment, a submit that freezes and starts one attempt), the provider's return only looks it up, and the
// order is placed once; a second submit answers the first; a changed price is reviewRequired and the resubmit at the new
// revision goes on; an unknown outcome stays unknown and makes no new attempt or key; a placement that fails after the
// provider's success keeps the payment and its attempt, and the job places it later; a promotion past its limit at the
// freeze is reviewRequired; nothing due skips the gateway; the store's opt-ins are offered unchecked and a guest's waits
// for the receipt's link (Commerce P9 follow-up); a frontend's visitor key kept as its digest at the freeze, no part of the
// submit's identity and cleared before the placement once it may no longer be kept (Marketing follow-up 4 review). Standalone: spec-local organization, store, site, gateways and
// products. Run: ./moq test mr-mantle --spec ShopCheckout
const CART = "mantle.order.ShopCartServices."
const CHECKOUT = "mantle.order.ShopCheckoutServices."
const S = "mantle.product.store."
const prefix = "SHCO"
const ids = {
    org: prefix + "_ORG",
    store: prefix + "_STORE",
    site: prefix + "_SITE",
    host: "checkout.shco.example.test",
    hosted: prefix + "_HOSTED",
    unknown: prefix + "_UNKNOWN",
    form: prefix + "_FORM",
    book: prefix + "_BOOK",
    mug: prefix + "_MUG",
    free: prefix + "_FREE",
    pin: prefix + "_PIN",
    promotion: prefix + "_PROMO",
    code: prefix + "_ONCE"
}
const make = (entity, values) => call("create#" + entity, values)
const one = (entity, fields) => ec.entity.find(entity).condition(fields).disableAuthz().one()
const list = (entity, fields) => Array.from(ec.entity.find(entity).condition(fields).disableAuthz().list())
function system(action) {
    login("john.doe")
    const was = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
// an operation as a visitor (no one signed in): {result} or {error}
function op(service, input) {
    logout()
    ec.message.pushErrors()
    try {
        const out =
            ec.service
                .sync()
                .name(service)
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
const checkout = (name, input) => op(CHECKOUT + name, input)
// a guest's cart with a product and its checkout up to a ready payment: {token, view}
function readyCart(productId, quantity, {physical = false, code = null, email = "guest@shco.example.test"} = {}) {
    const added = op(CART + "add#CartItem", {productId, quantity: String(quantity || 1)})
    const token = added.result.token
    if (code) op(CART + "apply#PromoCode", {token, promoCode: code, expectedRevision: added.result.cart.revision})
    checkout("begin#Checkout", {token})
    checkout("set#CheckoutContact", {token, emailAddress: email, name: "Gail Guest"})
    if (physical) {
        const begun = checkout("get#Checkout", {token}).result
        checkout("set#CheckoutAddresses", {
            token,
            expectedRevision: begun.checkout.revision,
            address1: "1 Checkout Way",
            city: "Springfield",
            postalCode: "62701",
            countryGeoId: "USA"
        })
        const options = checkout("get#DeliveryOptions", {token}).result
        checkout("select#Delivery", {
            token,
            expectedRevision: options.revision,
            carrierPartyId: "_NA_",
            shipmentMethodEnumId: "ShMthGround"
        })
    }
    checkout("select#Payment", {token, paymentOptionId: "PiCreditCard"})
    return {token, view: checkout("get#Checkout", {token}).result}
}
const submit = (token, revision, operationId, optIns) =>
    checkout(
        "submit#Checkout",
        Object.assign({token, expectedRevision: revision}, operationId ? {operationId} : {}, optIns ? {optIns} : {})
    )
// Read a pending checkout before another gateway lookup is due, even on a slow worker.
function withinLookupInterval(attempt, action) {
    ec.user.setEffectiveTime(ec.user.timestampMillis(attempt.lastCheckDate))
    try {
        return action()
    } finally {
        ec.user.setEffectiveTime(null)
    }
}
// the provider's return a while after the submit (the first look at the provider waits a moment after it)
function returned(reference, key) {
    system(() => {
        const row = one("mantle.order.StoreCheckout", {returnReference: reference})
        if (row?.paymentId)
            call("update#mantle.account.payment.PortalPaymentAttempt", {paymentId: row.paymentId, lastCheckDate: null})
    })
    return checkout("get#CheckoutPaymentResult", {reference, key})
}
const checkoutRow = token => {
    const digest = ec.resource.script("component://mr-mantle/service/mantle/party/ExternalAccess.js").tokenHash(token)
    const access = one("mantle.order.StoreCartAccess", {capabilityHash: digest})
    return access ? list("mantle.order.StoreCheckout", {storeCartAccessId: access.storeCartAccessId})[0] : null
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
            make("mantle.party.Organization", {partyId: ids.org, organizationName: "Checkout organization"})
            make("mantle.party.PartyRole", {partyId: ids.org, roleTypeId: "OrgInternal"})
            make("mantle.facility.Facility", {
                facilityId: prefix + "_WH",
                facilityTypeEnumId: "FcTpWarehouse",
                ownerPartyId: ids.org,
                facilityName: "Checkout warehouse"
            })
            make(S + "ProductStore", {
                productStoreId: ids.store,
                inventoryFacilityId: prefix + "_WH",
                storeName: "Checkout store",
                organizationPartyId: ids.org,
                defaultCurrencyUomId: "USD",
                defaultLocale: "en_US",
                requireInventory: "N",
                defaultDisableShippingCalc: "Y"
            })
            // the spec store takes no terms (the terms page is SitePages'), and delivers by its local gateway at 5.00
            make(S + "ProductStoreSetting", {
                productStoreId: ids.store,
                settingTypeEnumId: "PsstCheckoutTerms",
                fromDate: 0,
                settingValue: "false"
            })
            make(S + "ProductStoreShippingGateway", {
                productStoreId: ids.store,
                carrierPartyId: "_NA_",
                shippingGatewayConfigId: "NA_LOCAL"
            })
            make(S + "ProductStoreShipOption", {
                productStoreId: ids.store,
                carrierPartyId: "_NA_",
                shipmentMethodEnumId: "ShMthGround",
                sequenceNum: 1
            })
            make(S + "ProductStoreShippingRate", {
                productStoreId: ids.store,
                geoId: "USA",
                carrierPartyId: "_NA_",
                shipmentMethodEnumId: "ShMthGround",
                shippingAmount: "5.00",
                currencyUomId: "USD",
                priority: 1,
                fromDate: 0
            })
            make("mantle.public.PublicSite", {
                siteId: ids.site,
                ownerPartyId: ids.org,
                name: "Checkout site",
                statusId: "PsiPublished",
                locale: "en",
                generation: 1
            })
            make("mantle.public.PublicSiteHost", {hostname: ids.host, siteId: ids.site, canonical: "Y"})
            make("mantle.public.PublicSiteApp", {
                siteId: ids.site,
                appMountId: "shop",
                appCode: "shop",
                pathPrefix: "/shop",
                disabled: "N",
                targetId: ids.store
            })
            // the hosted test gateway (its page returns the payer; its lookup approves), and one whose answer is lost
            const T = "mantle.account.PaymentTestServices."
            make("mantle.account.method.PaymentGatewayConfig", {
                paymentGatewayConfigId: ids.hosted,
                paymentGatewayTypeEnumId: "PgtTest",
                description: "Checkout hosted test gateway",
                authorizeServiceName: T + "hostedPending#PaymentAuthorization",
                captureServiceName: T + "alwaysApprove#PaymentCapture",
                detailsServiceName: T + "alwaysApprove#PaymentDetails"
            })
            make("mantle.account.method.PaymentGatewayConfig", {
                paymentGatewayConfigId: ids.unknown,
                paymentGatewayTypeEnumId: "PgtTest",
                description: "Checkout lost-answer test gateway",
                authorizeServiceName: T + "alwaysUnknown#PaymentAuthorization",
                detailsServiceName: T + "alwaysPending#PaymentDetails"
            })
            // a hosted page that takes a posted form token, as Authorize.Net Accept Hosted (the relay's form)
            make("mantle.account.method.PaymentGatewayConfig", {
                paymentGatewayConfigId: ids.form,
                paymentGatewayTypeEnumId: "PgtTest",
                description: "Checkout form-token test gateway",
                authorizeServiceName: T + "hostedForm#PaymentAuthorization",
                captureServiceName: T + "alwaysApprove#PaymentCapture",
                detailsServiceName: T + "alwaysApprove#PaymentDetails"
            })
            for (const paymentGatewayConfigId of [ids.hosted, ids.unknown, ids.form])
                make("mantle.account.method.PaymentGatewayOrganization", {
                    organizationPartyId: ids.org,
                    paymentGatewayConfigId,
                    fromDate: 0,
                    disabled: "N"
                })
            make(S + "ProductStorePaymentGateway", {
                productStoreId: ids.store,
                paymentInstrumentEnumId: "PiCreditCard",
                paymentGatewayConfigId: ids.hosted
            })
            for (const [productId, amount, type] of [
                [ids.book, "12.00", "PtDigital"],
                [ids.mug, "8.50", "PtAsset"],
                [ids.free, "0.00", "PtDigital"],
                [ids.pin, "0.125", "PtDigital"]
            ]) {
                make("mantle.product.Product", {
                    productId,
                    productName: "Checkout " + productId,
                    productTypeEnumId: type,
                    ownerPartyId: ids.org
                })
                make("mantle.product.ProductPrice", {
                    productId,
                    pricePurposeEnumId: "PppPurchase",
                    priceTypeEnumId: "PptCurrent",
                    fromDate: 0,
                    minQuantity: 1,
                    price: amount,
                    priceUomId: "USD"
                })
                make(S + "ProductStoreProduct", {
                    productStoreId: ids.store,
                    productId,
                    fromDate: 0,
                    publicationKindEnumId: "PspkPublished"
                })
            }
            // 2.00 off a book with a code that one order may use
            make(S + "ProductStorePromotion", {
                storePromotionId: ids.promotion,
                productStoreId: ids.store,
                itemDescription: "Once off",
                serviceRegisterId: "FlatDiscount",
                requireCode: "Y"
            })
            make(S + "ProductStorePromoParameter", {
                storePromotionId: ids.promotion,
                parameterName: "discountAmount",
                parameterValue: "2"
            })
            make(S + "ProductStorePromoProduct", {storePromotionId: ids.promotion, productId: ids.book, excludeProduct: "N"})
            make(S + "ProductStorePromoCode", {
                promoCodeId: ids.code,
                storePromotionId: ids.promotion,
                promoCode: ids.code,
                userEntered: "Y",
                requireParty: "N",
                useLimitPerCode: 1
            })
        })
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a guest checks out a physical item through the hosted page; the return's lookup places the order once", {
    when() {
        const {token, view} = readyCart(ids.mug, 2, {physical: true})
        const submitted = submit(token, view.checkout.revision, "shco-submit-0001")
        const row = checkoutRow(token)
        const payments = list("mantle.account.payment.Payment", {orderId: row.orderId})
        const attempt = one("mantle.account.payment.PortalPaymentAttempt", {paymentId: row.paymentId})
        // the same submit sent again answers its first result; a second submit (another tab) answers the first attempt,
        // never a second payment
        const {replayed, again} = withinLookupInterval(attempt, () => ({
            replayed: submit(token, view.checkout.revision, "shco-submit-0001"),
            again: submit(token, view.checkout.revision, "shco-submit-0002")
        }))
        const reference = submitted.result?.checkout.reference
        const key = submitted.result?.returnKey
        // the provider's return: only the reference and key, which look the payment up (the test gateway's lookup approves)
        const result = returned(reference, key)
        const replayedAfter = submit(token, view.checkout.revision, "shco-submit-0001")
        const badKey = checkout("get#CheckoutPaymentResult", {reference, key: "x".repeat(40)})
        // Shop P6 (F85): the reference and key read the order's state only, and issue no order link; the cart's own session
        // (its placed cart's capability) reads the confirmation and gets the link once
        const byReference = checkout("get#OrderConfirmation", {reference, key})
        const checkoutByReference = checkout("get#Checkout", {reference, key})
        const resumedByReference = checkout("resume#Checkout", {reference, key})
        const confirmation = checkout("get#OrderConfirmation", {reference, key, token})
        const confirmedAgain = checkout("get#OrderConfirmation", {token})
        const byOrderToken = checkout("get#OrderConfirmation", {orderToken: confirmation.result?.orderToken})
        const order = one("mantle.order.OrderHeader", {orderId: row.orderId})
        return {
            view,
            submitted,
            row,
            payments,
            attempt,
            again,
            replayed,
            replayedAfter,
            result,
            badKey,
            byReference,
            checkoutByReference,
            resumedByReference,
            confirmation,
            confirmedAgain,
            byOrderToken,
            order,
            after: one("mantle.order.StoreCheckout", {storeCheckoutId: row.storeCheckoutId}),
            access: one("mantle.order.StoreCartAccess", {storeCartAccessId: row.storeCartAccessId}),
            paymentsAfter: list("mantle.account.payment.Payment", {orderId: row.orderId}),
            authorizations: list("mantle.account.method.PaymentGatewayResponse", {paymentId: row.paymentId}).filter(r =>
                ["PgoAuthorize", "PgoAuthAndCapture"].includes(r.paymentOperationEnumId)
            ),
            cartAfter: op(CART + "add#CartItem", {token, productId: ids.mug, quantity: "1"})
        }
    },
    then(r) {
        // ready: contact, the delivery address, the 5.00 quote, the hosted option; the totals are the order's
        r.view.checkout.state == "ready"
        r.view.checkout.delivery.selected.amount.amount == "5.00"
        r.view.checkout.totals.shipping.amount == "5.00"
        r.view.checkout.totals.total.amount == "22.00"
        r.view.checkout.payment.options.length == 1
        !r.view.checkout.payment.options[0].paymentGatewayConfigId
        // submitted: frozen at its revision, one promised payment and its shopCheckout attempt, sent to the hosted page
        r.submitted.result.checkout.state == "paymentPending"
        r.submitted.result.returnKey.length == 40
        r.submitted.result.checkout.attempt.state == "pending"
        r.submitted.result.checkout.attempt.providerUrl.startsWith("https://" + ids.host + "/shop/Checkout/return?ref=")
        r.row.frozenRevision == Number(r.view.checkout.revision)
        r.row.snapshotHash.length > 10
        r.payments.length == 1
        r.payments[0].statusId == "PmntPromised"
        toDecimal(r.payments[0].amount).eq(22)
        r.attempt.purposeEnumId == "PapShopCheckout"
        r.attempt.storeCheckoutId == r.row.storeCheckoutId
        r.attempt.snapshotHash == r.row.snapshotHash
        // the second submit and the replay answer the first attempt; the key is never replayed
        r.replayed.result.alreadyApplied == true
        !r.replayed.result.returnKey
        r.again.result.alreadySubmitted == true
        r.again.result.checkout.state == "paymentPending"
        !r.again.result.returnKey
        r.replayedAfter.result.alreadyApplied == true
        // the return: looked up, approved and placed once; a wrong key reaches nothing
        r.result.result.checkout.state == "completed"
        r.badKey.error.includes("NOT_AVAILABLE")
        r.order.statusId != "OrderOpen"
        r.after.statusId == "ScoCompleted"
        r.after.placementIntentDate != null
        r.access.revokeReasonEnumId == "ScrPlaced"
        r.paymentsAfter.length == 1
        r.paymentsAfter[0].statusId == "PmntDelivered"
        r.authorizations.length == 1
        // the reference and key: the state and the order's reference, nothing of the buyer, no order link, no cart
        r.byReference.result.confirmation.minimal == true
        !r.byReference.result.confirmation.lines
        !r.byReference.result.orderToken
        r.checkoutByReference.result.checkout.minimal == true
        !r.checkoutByReference.result.checkout.contact
        !r.resumedByReference.result.token
        // the confirmation: the order, a guest's order link once (its SalesOrder OrderView capability reads it)
        r.confirmation.result.confirmation.orderId == r.row.orderId
        r.confirmation.result.confirmation.delivery.address.includes("1 Checkout Way")
        r.confirmation.result.orderToken.length == 48
        !r.confirmedAgain.result.orderToken
        r.byOrderToken.result.confirmation.orderId == r.row.orderId
        !r.confirmation.result.confirmation.orderUrl.includes(r.confirmation.result.orderToken)
        // the placed cart's capability changes nothing (a new add makes a new cart)
        r.cartAfter.result.token != null
    }
})

// OWASP ASVS 5.0.0 2.2.3 at checkout (ShopCustomer's feature proves the rule itself, EntityLib.js regionOfCountry).
feature("v5.0.0-2.2.3: a checkout's delivery and billing state is one of the country chosen", {
    when() {
        const {token} = op(CART + "add#CartItem", {productId: ids.mug, quantity: "1"}).result
        checkout("begin#Checkout", {token})
        checkout("set#CheckoutContact", {token, emailAddress: "region@shco.example.test", name: "Regina Region"})
        const street = {address1: "1 Region Way", city: "Springfield", postalCode: "62701"}
        const billing = {billingSame: "N", billingAddress1: "2 Region Way", billingCity: "Toronto", billingPostalCode: "M5H 2N2"}
        const set = input => checkout("set#CheckoutAddresses", {
            token,
            expectedRevision: checkout("get#Checkout", {token}).result.checkout.revision,
            ...street,
            ...input
        })
        return {
            delivery: set({countryGeoId: "USA", stateProvinceGeoId: "CAN_ON"}),
            billing: set({
                countryGeoId: "USA", stateProvinceGeoId: "USA_IL", ...billing,
                billingCountryGeoId: "CAN", billingStateProvinceGeoId: "USA_IL"
            }),
            // the control: each state one of its own country's
            taken: set({
                countryGeoId: "USA", stateProvinceGeoId: "USA_IL", ...billing,
                billingCountryGeoId: "CAN", billingStateProvinceGeoId: "CAN_ON"
            })
        }
    },
    then(r) {
        r.delivery.error.includes("VALUE_INVALID[stateProvinceGeoId]")
        r.billing.error.includes("VALUE_INVALID[billingStateProvinceGeoId]")
        !r.taken.error
        !!r.taken.result.checkout
    }
})

// The same for an address a data load left with a state of another country, which no address service saves (AddressRegions.spec.js);
// and it is held to the store's destinations, as a typed one is.
feature("v5.0.0-2.2.3: a saved address whose state is not in its country is refused at checkout, with what to do", {
    when() {
        login("john.doe")
        const partyId = ec.user.userAccount.partyId
        const address = stateProvinceGeoId => system(() => call("mantle.party.ContactServices.create#PostalAddress", {
            partyId, contactMechPurposeId: "PostalShippingDest", address1: "1 Region Way", city: "Springfield", postalCode: "62701", countryGeoId: "USA", stateProvinceGeoId
        }).contactMechId)
        const wrong = address("USA_UT"), right = address("USA_IL")
        system(() => call("update#mantle.party.contact.PostalAddress", {contactMechId: wrong, stateProvinceGeoId: "CAN_ON"}))
        const own = (name, input) => {
            login("john.doe")
            ec.message.pushErrors()
            try {
                return {result: call(name, {input: {siteId: ids.site, ...input}}).result}
            } catch (error) {
                return {error: String(error.message)}
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
            }
        }
        const mine = own(CART + "add#CartItem", {productId: ids.mug, quantity: "1"}).result.token
        own(CHECKOUT + "begin#Checkout", {token: mine})
        own(CHECKOUT + "set#CheckoutContact", {token: mine, name: "John Doe"})
        const send = address => own(CHECKOUT + "set#CheckoutAddresses", {
            token: mine, ...address,
            expectedRevision: own(CHECKOUT + "get#Checkout", {token: mine}).result.checkout.revision
        })
        const choose = contactMechId => send({contactMechId})
        // the checkout's own copy of its store's policy
        const delivers = destinations => system(() => {
            const row = checkoutRow(mine)
            row.set("policyJson", JSON.stringify({...JSON.parse(row.policyJson || "{}"), destinations}))
            row.update()
        })
        const answers = {wrong: choose(wrong), right: choose(right)}
        delivers("CAN, MEX")
        answers.away = choose(right)
        answers.typedAway = send({address1: "1 Region Way", city: "Springfield", postalCode: "62701", countryGeoId: "USA", stateProvinceGeoId: "USA_IL"})
        delivers("CAN, USA")
        answers.home = choose(right)
        // the account's next cart is a new one
        system(() => call("update#mantle.order.OrderHeader", {orderId: checkoutRow(mine).orderId, statusId: "OrderCancelled"}))
        return answers
    },
    then({wrong, right, away, typedAway, home}) {
        wrong.error.includes("VALUE_INVALID[contactMechId]: The state or province of this address is not in its country")
        // the control: a saved address that fits
        !right.error
        !!right.result.checkout
        // a country the store does not deliver to, and one it does
        away.error.includes("VALUE_INVALID[contactMechId]: This store does not deliver there")
        typedAway.error.includes("VALUE_INVALID[countryGeoId]: This store does not deliver there")
        !home.error
    }
})

// Shop P6 (F83, F85): an amount the provider reports that differs is an exception, the order placed and held with its money
// for Accounting; a signed-in buyer who asked keeps the card through the gateway's hosted profile
feature("an amount mismatch holds the placed order; a signed-in buyer's kept card is saved after the approval", {
    when() {
        const {token, view} = readyCart(ids.book, 1)
        const submitted = submit(token, view.checkout.revision)
        const row = checkoutRow(token)
        // the provider reports an approval of another amount
        system(() => {
            call("update#mantle.account.payment.Payment", {
                paymentId: row.paymentId,
                lastUpdatedStamp: one("mantle.account.payment.Payment", {paymentId: row.paymentId}).lastUpdatedStamp,
                statusId: "PmntAuthorized",
                paymentRefNum: "SHCO-MISMATCH"
            })
            call("create#mantle.account.method.PaymentGatewayResponse", {
                paymentGatewayConfigId: ids.hosted,
                paymentOperationEnumId: "PgoTxDetails",
                paymentId: row.paymentId,
                amount: "99.00",
                amountUomId: "USD",
                transactionDate: ec.user.nowTimestamp,
                resultSuccess: "Y",
                resultDeclined: "N"
            })
        })
        const result = returned(submitted.result.checkout.reference, submitted.result.returnKey)
        const holds = list("mantle.order.OrderHoldReason", {orderId: row.orderId})
        // a signed-in buyer asks to keep the card
        login("john.doe")
        const call2 = (name, input) => {
            ec.message.pushErrors()
            try {
                return {
                    result: ec.service
                        .sync()
                        .name(name)
                        .parameters({input: Object.assign({siteId: ids.site}, input)})
                        .call().result
                }
            } catch (error) {
                return {error: String(error.message)}
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
            }
        }
        const added = call2(CART + "add#CartItem", {productId: ids.book, quantity: "1"})
        const own = added.result.token
        call2(CHECKOUT + "begin#Checkout", {token: own})
        call2(CHECKOUT + "set#CheckoutContact", {token: own, name: "John Doe"})
        const chose = call2(CHECKOUT + "select#Payment", {token: own, paymentOptionId: "PiCreditCard", savePaymentMethod: "true"})
        const ready = call2(CHECKOUT + "get#Checkout", {token: own}).result
        const ownSubmitted = call2(CHECKOUT + "submit#Checkout", {token: own, expectedRevision: ready.checkout.revision})
        const ownRow = checkoutRow(own)
        system(() =>
            call("update#mantle.account.payment.PortalPaymentAttempt", {paymentId: ownRow.paymentId, lastCheckDate: null})
        )
        login("john.doe")
        call2(CHECKOUT + "get#CheckoutPaymentResult", {
            reference: ownSubmitted.result?.checkout.reference,
            key: ownSubmitted.result?.returnKey
        })
        return {
            result,
            holds,
            attempt: one("mantle.account.payment.PortalPaymentAttempt", {paymentId: row.paymentId}),
            chose,
            ownPayment: one("mantle.account.payment.Payment", {paymentId: ownRow.paymentId}),
            ownAfter: one("mantle.order.StoreCheckout", {storeCheckoutId: ownRow.storeCheckoutId})
        }
    },
    then({result, holds, attempt, chose, ownPayment, ownAfter}) {
        result.result.checkout.state == "completed"
        holds.some(row => row.holdTypeEnumId == "OhtPayment" && !row.releasedDate)
        attempt.outcome == "exception"
        chose.result.checkout.payment.savePaymentMethod == true
        ownAfter.statusId == "ScoCompleted"
        ownPayment.paymentMethodId != null
        one("mantle.account.method.PaymentMethod", {paymentMethodId: ownPayment.paymentMethodId}).description ==
            "Card ending 1111"
    }
})

feature("a changed price gives reviewRequired with the change; the submit at the new revision goes on", {
    when() {
        const {token, view} = readyCart(ids.book, 1)
        const price = system(() => list("mantle.product.ProductPrice", {productId: ids.book})[0])
        system(() => call("update#mantle.product.ProductPrice", {productPriceId: price.productPriceId, price: "13.00"}))
        const changed = submit(token, view.checkout.revision)
        const reviewed = checkout("get#Checkout", {token})
        const resubmitted = submit(token, reviewed.result.checkout.revision)
        system(() => call("update#mantle.product.ProductPrice", {productPriceId: price.productPriceId, price: "12.00"}))
        const row = checkoutRow(token)
        return {view, changed, reviewed, resubmitted, payment: one("mantle.account.payment.Payment", {paymentId: row.paymentId})}
    },
    then({view, changed, reviewed, resubmitted, payment}) {
        view.checkout.totals.total.amount == "12.00"
        changed.error.includes("REVIEW_REQUIRED")
        changed.error.includes("13.00")
        reviewed.result.checkout.state == "reviewRequired"
        reviewed.result.checkout.review[0].kind == "price"
        reviewed.result.checkout.totals.total.amount == "13.00"
        reviewed.result.checkout.revision != view.checkout.revision
        resubmitted.result.checkout.state == "paymentPending"
        toDecimal(payment.amount).eq(13)
    }
})

// Shop P5 review: the order placed is the one frozen and paid for
feature("an order changed after its submit is not placed; its approved payment is kept for staff", {
    when() {
        const {token, view} = readyCart(ids.book, 1)
        const submitted = submit(token, view.checkout.revision)
        const row = checkoutRow(token)
        const line = system(() => list("mantle.order.OrderItem", {orderId: row.orderId, productId: ids.book})[0])
        system(() =>
            call("mantle.order.OrderServices.update#OrderItem", {
                orderId: row.orderId,
                orderItemSeqId: line.orderItemSeqId,
                quantity: 2
            })
        )
        const result = returned(submitted.result.checkout.reference, submitted.result.returnKey)
        const after = checkoutRow(token)
        return {
            result,
            after,
            order: one("mantle.order.OrderHeader", {orderId: row.orderId}),
            payment: one("mantle.account.payment.Payment", {paymentId: row.paymentId})
        }
    },
    then({result, after, order, payment}) {
        result.result.checkout.state == "placementPending"
        after.failureCode == "ORDER_CHANGED"
        order.statusId == "OrderOpen"
        payment.statusId == "PmntAuthorized" || payment.statusId == "PmntDelivered"
    }
})

feature("an unknown provider outcome stays unknown across lookups; a resubmit makes no new attempt or key", {
    when() {
        const {token, view} = readyCart(ids.book, 1)
        // the provider's answer is lost: the store's gateway for this checkout answers unknown, and its lookup cannot tell
        system(() =>
            call("update#mantle.order.StoreCheckout", {
                storeCheckoutId: checkoutRow(token).storeCheckoutId,
                paymentGatewayConfigId: ids.unknown
            })
        )
        const submitted = submit(token, view.checkout.revision)
        const reference = submitted.result.checkout.reference
        const key = submitted.result.returnKey
        const looked = checkout("get#CheckoutPaymentResult", {reference, key})
        system(() =>
            call("update#mantle.account.payment.PortalPaymentAttempt", {
                paymentId: checkoutRow(token).paymentId,
                lastCheckDate: null
            })
        )
        const lookedAgain = checkout("get#CheckoutPaymentResult", {reference, key})
        const resubmitted = submit(token, view.checkout.revision)
        const resumed = checkout("resume#Checkout", {reference, key})
        const row = checkoutRow(token)
        const responses = list("mantle.account.method.PaymentGatewayResponse", {paymentId: row.paymentId})
        return {
            submitted,
            looked,
            lookedAgain,
            resubmitted,
            resumed,
            row,
            responses,
            payments: list("mantle.account.payment.Payment", {orderId: row.orderId})
        }
    },
    then({submitted, looked, lookedAgain, resubmitted, resumed, row, responses, payments}) {
        submitted.result.checkout.attempt.state == "unknown"
        looked.result.checkout.state == "paymentPending"
        looked.result.checkout.attempt.state == "unknown"
        lookedAgain.result.checkout.attempt.state == "unknown"
        resubmitted.result.alreadySubmitted == true
        resumed.result.checkout.attempt.state == "unknown"
        !resumed.result.token
        payments.length == 1
        payments[0].statusId == "PmntPromised"
        responses.filter(r => r.paymentOperationEnumId == "PgoAuthorize").length == 1
        new Set(responses.filter(r => r.idempotencyKey).map(r => r.idempotencyKey)).size == 1
        responses.filter(r => r.paymentOperationEnumId == "PgoTxDetails").length >= 1
        row.statusId == "ScoPaymentPending"
    }
})

feature("a placement that fails after the provider's success keeps the payment and attempt; the job places it later", {
    when() {
        const {token, view} = readyCart(ids.mug, 1, {physical: true})
        const submitted = submit(token, view.checkout.revision)
        // stock is lost after the payment (the store now requires inventory it has none of): placement fails
        system(() => call("update#mantle.product.store.ProductStore", {productStoreId: ids.store, requireInventory: "Y"}))
        const result = returned(submitted.result.checkout.reference, submitted.result.returnKey)
        const row = checkoutRow(token)
        const failed = {
            checkout: one("mantle.order.StoreCheckout", {storeCheckoutId: row.storeCheckoutId}),
            order: one("mantle.order.OrderHeader", {orderId: row.orderId}),
            payment: one("mantle.account.payment.Payment", {paymentId: row.paymentId}),
            attempt: one("mantle.account.payment.PortalPaymentAttempt", {paymentId: row.paymentId})
        }
        system(() => call("update#mantle.product.store.ProductStore", {productStoreId: ids.store, requireInventory: "N"}))
        const job = system(() => call(CHECKOUT + "reconcile#Checkouts", {limit: 50}))
        return {
            result,
            failed,
            job,
            after: one("mantle.order.StoreCheckout", {storeCheckoutId: row.storeCheckoutId}),
            order: one("mantle.order.OrderHeader", {orderId: row.orderId})
        }
    },
    then({result, failed, job, after, order}) {
        result.result.checkout.state == "placementPending"
        failed.checkout.statusId == "ScoPlacementPending"
        failed.checkout.failureCode != null
        failed.checkout.placementTries == 1
        failed.order.statusId == "OrderOpen"
        failed.payment.statusId == "PmntDelivered"
        failed.attempt.outcome == "approved"
        job.failed == 0
        after.statusId == "ScoCompleted"
        order.statusId != "OrderOpen"
    }
})

feature("a promotion past its limit at the freeze is reviewRequired; nothing due skips the gateway", {
    when() {
        // two carts with the one-order code; the first is placed, the second's freeze finds the limit used
        const first = readyCart(ids.book, 1, {code: ids.code})
        const second = readyCart(ids.book, 1, {code: ids.code})
        const placed = submit(first.token, first.view.checkout.revision)
        returned(placed.result.checkout.reference, placed.result.returnKey)
        const limited = submit(second.token, second.view.checkout.revision)
        const reviewed = checkout("get#Checkout", {token: second.token})
        // a free item: no payment option to choose, no gateway, placed by the submit
        const added = op(CART + "add#CartItem", {productId: ids.free, quantity: "1"})
        const token = added.result.token
        checkout("begin#Checkout", {token})
        checkout("set#CheckoutContact", {token, emailAddress: "free@shco.example.test", name: "Fran Free"})
        const free = checkout("get#Checkout", {token}).result
        const freeSubmitted = submit(token, free.checkout.revision)
        const freeRow = checkoutRow(token)
        return {
            first: first.view,
            limited,
            reviewed,
            free,
            freeSubmitted,
            freePayments: list("mantle.account.payment.Payment", {orderId: freeRow.orderId}),
            freeOrder: one("mantle.order.OrderHeader", {orderId: freeRow.orderId})
        }
    },
    then({first, limited, reviewed, free, freeSubmitted, freePayments, freeOrder}) {
        first.checkout.totals.total.amount == "10.00"
        limited.error.includes("REVIEW_REQUIRED")
        reviewed.result.checkout.state == "reviewRequired"
        reviewed.result.checkout.review.some(change => change.kind == "promotionLimit")
        free.checkout.payment.needed == false
        free.checkout.state == "ready"
        freeSubmitted.result.checkout.state == "completed"
        !freeSubmitted.result.checkout.attempt
        freePayments.length == 0
        freeOrder.statusId != "OrderOpen"
    }
})

// SEC-PSS-06: a guest's order with nothing due mails a typed, unverified address with no payment behind it, so an address
// takes five of them on a site in an hour; the sixth is refused as a rate limit and places nothing. A requester makes twenty
// in ten minutes, whatever the addresses
feature("an address takes a few guest orders with nothing due on a site in an hour (SEC-PSS-06)", {
    when() {
        const email = "flood@shco.example.test"
        // the address's hour already holds five such orders
        system(() => {
            for (let i = 0; i < 5; i++)
                call("org.moqui.public.AccountServices.record#Attempt", {
                    input: {key: "shop-free-order:" + ids.site + ":" + email, limit: 5, windowMillis: 3600000}
                })
        })
        const token = op(CART + "add#CartItem", {productId: ids.free, quantity: "1"}).result.token
        checkout("begin#Checkout", {token})
        checkout("set#CheckoutContact", {token, emailAddress: email, name: "Flo Flood"})
        const view = checkout("get#Checkout", {token}).result
        const refused = submit(token, view.checkout.revision)
        const after = checkoutRow(token)
        // another address, from a requester with twenty already
        checkout("set#CheckoutContact", {token, emailAddress: "other-" + email, name: "Flo Flood"})
        const requester = ec.resource.script("component://framework/service/org/moqui/public/Account.js").requesterKey()
        const window = Math.floor(ec.user.timestampMillis(ec.user.nowTimestamp) / 600000)
        const counter = () => ec.entity.find("moqui.server.BucketCounter")
            .condition({bucketId: ec.user.singleUseCodeHash("shop-free-orders:" + requester + ":" + window)}).disableAuthz()
        system(() => {
            const row = counter().one()
            row.set("countValue", 20)
            row.update()
        })
        const byRequester = submit(token, checkout("get#Checkout", {token}).result.checkout.revision)
        // a registered client that names no visitor's address: its visitors are not counted as one
        ec.user.context.passRequesterShared = true
        const shared = submit(token, checkout("get#Checkout", {token}).result.checkout.revision)
        ec.user.context.passRequesterShared = false
        system(() => counter().deleteAll())
        return {refused, after, byRequester, shared}
    },
    then({refused, after, byRequester, shared}) {
        !shared.error
        refused.error.includes("RATE_LIMITED")
        byRequester.error.includes("RATE_LIMITED") && byRequester.error.includes("placing another order")
        after.statusId != "ScoCompleted" && after.statusId != "ScoPlacementPending"
    }
})

// SEC-PSS-93: a receipt's opt-in confirmation code is looked up only after the lookup counts against the requester, 100 in
// ten minutes, as a list link's token is
feature("a requester's opt-in confirmation lookups are counted (SEC-PSS-93)", {
    when() {
        const H = "mantle.public.AccountHubServices."
        const requester = ec.resource.script("component://framework/service/org/moqui/public/Account.js").requesterKey()
        const window = Math.floor(ec.user.timestampMillis(ec.user.nowTimestamp) / 600000)
        const bucketId = ec.user.singleUseCodeHash("optin-code:" + requester + ":" + window)
        const lookup = () => op(H + "get#EmailPreferences", {confirm: "SHCO_NONE." + "x".repeat(32)})
        const room = lookup()
        system(() => {
            const row = ec.entity.find("moqui.server.BucketCounter").condition({bucketId}).disableAuthz().one()
            row.set("countValue", 100)
            row.update()
        })
        const full = lookup()
        system(() => ec.entity.find("moqui.server.BucketCounter").condition({bucketId}).disableAuthz().deleteAll())
        return {room, full}
    },
    then({room, full}) {
        room.error.includes("NOT_AVAILABLE")
        full.error.includes("RATE_LIMITED")
    }
})

// Commerce P9 follow-up: the store's opt-ins (StoreTopics.js) are offered unchecked; a guest's choice waits as a pending
// membership until the receipt's link confirms it; nothing checked records nothing; an order without a checkout gets no link
feature("the store's opt-ins are offered unchecked; a guest's choice waits until the receipt's link confirms it", {
    when() {
        const H = "mantle.public.AccountHubServices."
        system(() =>
            make("mantle.public.PublicSiteApp", {
                siteId: ids.site,
                appMountId: "account",
                appCode: "account",
                pathPrefix: "/account",
                disabled: "N"
            })
        )
        const placeFree = (email, optIns) => {
            const token = op(CART + "add#CartItem", {productId: ids.free, quantity: "1"}).result.token
            checkout("begin#Checkout", {token})
            checkout("set#CheckoutContact", {token, emailAddress: email, name: "Olga Optin"})
            const offered = checkout("get#Checkout", {token}).result
            const placed = submit(token, offered.checkout.revision, null, optIns)
            return {offered, placed, row: checkoutRow(token)}
        }
        const chose = placeFree("optin@shco.example.test", "reviewRequests,cartReminders,unknown")
        const partyId = chose.row.customerPartyId
        const listId = one(S + "ProductStoreSetting", {
            productStoreId: ids.store,
            settingTypeEnumId: "PsstReviewRequestList"
        })?.settingValue
        const consent = () => system(() => call(H + "check#ReviewRequestConsent", {partyId, productStoreId: ids.store}).consented)
        const before = consent()
        const pending = list("mantle.marketing.contact.ContactListParty", {contactListId: listId, partyId})
        const link = system(() => call(H + "make#OptInConfirmLink", {orderId: chose.row.orderId}))
        const code = decodeURIComponent(String(link.confirmUrl).split("confirmToken=")[1] || "")
        const shown = op(H + "get#EmailPreferences", {confirm: code})
        const wrong = op(H + "get#EmailPreferences", {confirm: code.slice(0, -2) + "zz"})
        const confirmed = op(H + "store#EmailPreferences", {confirm: code, choices: JSON.stringify({confirm: true})})
        const none = placeFree("nothing@shco.example.test", null)
        return {
            chose,
            pending,
            before,
            link,
            shown,
            wrong,
            confirmed,
            after: consent(),
            ended: list("mantle.marketing.contact.ContactListParty", {contactListId: listId, partyId}),
            none,
            noneLink: system(() => call(H + "make#OptInConfirmLink", {orderId: none.row.orderId})),
            otherLink: system(() => call(H + "make#OptInConfirmLink", {orderId: prefix + "_NO_ORDER"}))
        }
    },
    then({chose, pending, before, link, shown, wrong, confirmed, after, ended, none, noneLink, otherLink}) {
        // a guest is offered review requests only (cart reminders need an account; the store names no news list), unchecked
        chose.offered.checkout.optIns.map(optIn => optIn.optInId).join(",") == "reviewRequests"
        chose.offered.checkout.optIns.every(optIn => !optIn.chosen)
        chose.offered.checkout.optIns[0].statement.includes("no offers")
        chose.placed.result.checkout.state == "completed"
        JSON.parse(chose.row.optInsJson).chosen.join(",") == "reviewRequests"
        JSON.parse(chose.row.optInsJson).outcome.reviewRequests == "pending"
        chose.row.optInPending == "Y"
        pending.length == 1
        pending[0].statusId == "CLPT_PENDING"
        pending[0].thruDate == null
        before == false
        link.confirmUrl.startsWith("https://" + ids.host + "/account/EmailPreferences?confirmToken=")
        shown.result.mode == "confirm"
        shown.result.confirmed == false
        shown.result.choices[0].optInId == "reviewRequests"
        shown.result.maskedAddress == "o***@shco.example.test"
        wrong.error.includes("NOT_AVAILABLE")
        confirmed.result.confirmed == true
        after == true
        ended.every(row => row.thruDate != null)
        none.placed.result.checkout.state == "completed"
        JSON.parse(none.row.optInsJson).chosen.length == 0
        none.row.optInPending != "Y"
        !noneLink.confirmUrl
        !otherLink.confirmUrl
    }
})

// Marketing follow-up 4 review: a frontend's visitor key is kept as its digest at the freeze where the seller's policy keeps keys,
// is no part of the submit's identity (a retry with another key is the same submit), and is cleared before place#Order when it
// may no longer be kept (the policy ended between the submit and the provider's return); a malformed key is dropped, never refused
feature("a checkout's visitor key: its digest kept at the freeze, not the submit's identity, read again before the placement", {
    when() {
        const policyId = prefix + "_MKT_POLICY"
        const key = "ShcoVisitorKey_0123456789ab"
        system(() =>
            make("mantle.marketing.campaign.MarketingPolicy", {
                marketingPolicyId: policyId,
                organizationPartyId: ids.org,
                fromDate: new Date(Date.now() - 60000),
                visitorKeys: "Y"
            })
        )
        try {
            const {token, view} = readyCart(ids.mug, 1, {physical: true})
            const send = visitorKey =>
                checkout("submit#Checkout", {
                    token,
                    expectedRevision: view.checkout.revision,
                    operationId: "shco-visitor-0001",
                    visitorKey
                })
            const submitted = send(key)
            const row = checkoutRow(token)
            const frozen = one("mantle.order.OrderHeader", {orderId: row.orderId}).marketingVisitorKeyHash
            const retried = send("ShcoAnotherVisitor_0123456789")
            const afterRetry = one("mantle.order.OrderHeader", {orderId: row.orderId}).marketingVisitorKeyHash
            // the policy ends before the provider's return: the placement keeps no digest
            system(() => call("update#mantle.marketing.campaign.MarketingPolicy", {marketingPolicyId: policyId, thruDate: new Date()}))
            const result = returned(submitted.result?.checkout.reference, submitted.result?.returnKey)
            const placed = one("mantle.order.OrderHeader", {orderId: row.orderId})
            // a malformed key on a free item's submit (placed by the submit): no refusal, no digest
            const added = op(CART + "add#CartItem", {productId: ids.free, quantity: "1"})
            checkout("begin#Checkout", {token: added.result.token})
            checkout("set#CheckoutContact", {token: added.result.token, emailAddress: "vk@shco.example.test", name: "Vic Key"})
            const free = checkout("get#Checkout", {token: added.result.token}).result
            const malformed = checkout("submit#Checkout", {
                token: added.result.token,
                expectedRevision: free.checkout.revision,
                visitorKey: "not a key; drop"
            })
            const freeOrder = one("mantle.order.OrderHeader", {orderId: checkoutRow(added.result.token).orderId})
            return {key, submitted, frozen, retried, afterRetry, result, placed, malformed, freeOrder}
        } finally {
            system(() => ec.entity.find("mantle.marketing.campaign.MarketingPolicy").condition({marketingPolicyId: policyId}).deleteAll())
        }
    },
    then(r) {
        r.submitted.result.checkout.state == "paymentPending"
        r.frozen == String(ec.resource.digestText("mkt-visitor:" + r.key, "sha256"))
        r.frozen != r.key
        // the retry with another key is the same submit, answered again, and changes nothing kept
        r.retried.result.alreadyApplied == true
        r.afterRetry == r.frozen
        // placed, with the digest cleared once the policy no longer keeps keys
        r.result.result.checkout.state == "completed"
        r.placed.placedDate != null
        r.placed.marketingVisitorKeyHash == null
        r.malformed.result.checkout.state == "completed"
        r.freeOrder.marketingVisitorKeyHash == null
    }
})
feature("only the cart's holder is given the payment form; the reference and key read the state, and forms are bounded", {
    when() {
        const {token, view} = readyCart(ids.book, 1)
        // SEC-PSS-84, SEC-PSF-82: the store's page takes a posted form token for this checkout
        system(() =>
            call("update#mantle.order.StoreCheckout", {storeCheckoutId: checkoutRow(token).storeCheckoutId, paymentGatewayConfigId: ids.form})
        )
        const submitted = submit(token, view.checkout.revision)
        const reference = submitted.result.checkout.reference
        const key = submitted.result.returnKey
        const attempt = one("mantle.account.payment.PortalPaymentAttempt", {paymentId: checkoutRow(token).paymentId})
        return withinLookupInterval(attempt, () => {
            // a visitor with another shopper's reference and key (a link): the state, never the payment page
            const byReference = checkout("get#CheckoutPaymentResult", {reference, key})
            const formByReference = checkout("get#CheckoutPaymentForm", {reference, key})
            const byCart = checkout("get#CheckoutPaymentResult", {reference, key, token})
            const formByCart = checkout("get#CheckoutPaymentForm", {reference, key, token})
            // a bounded number of forms for one attempt (the conf's limit, two here, the call above the first)
            const bounded = withConf("mantle@shop-payment-forms", "2", () => [
                checkout("get#CheckoutPaymentForm", {reference, key, token}),
                checkout("get#CheckoutPaymentForm", {reference, key, token})
            ])
            return {submitted, byReference, formByReference, byCart, formByCart, bounded}
        })
    },
    then({submitted, byReference, formByReference, byCart, formByCart, bounded}) {
        submitted.result.checkout.state == "paymentPending"
        byReference.result.checkout.minimal == true
        byReference.result.checkout.attempt.state == "pending"
        byReference.result.checkout.attempt.providerForm == false
        byReference.result.checkout.attempt.providerUrl == null
        formByReference.error.includes("NOT_AVAILABLE")
        byCart.result.checkout.attempt.providerForm == true
        formByCart.result.formUrl == "https://test.authorize.net/payment/payment"
        !!formByCart.result.fields.token == true
        !!bounded[0].result?.formUrl == true
        bounded[1].error.includes("RATE_LIMITED")
    }
})
// SEC-PSS-84: a signed-in buyer's own account checkout, named by its reference and key, is the account's: its form is given;
// and a resume by the reference and key, which may ask the provider, counts with the payment calls
feature("a signed-in buyer's own checkout gets its payment form by reference and key; a resume counts with the payment calls", {
    when() {
        const asBuyer = (name, input) => {
            login("john.doe")
            ec.message.pushErrors()
            try {
                return {
                    result: ec.service
                        .sync()
                        .name(name)
                        .parameters({input: Object.assign({siteId: ids.site}, input)})
                        .call().result
                }
            } catch (error) {
                return {error: String(error.message)}
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
            }
        }
        const own = asBuyer(CART + "add#CartItem", {productId: ids.book, quantity: "1"}).result.token
        // the name of their person is there to begin with, but not that of one which was made for an account that joined a site
        const person = name => system(() => call("update#mantle.party.Person", {partyId: "EX_JOHN_DOE", ...name})),
            contactOf = () => asBuyer(CHECKOUT + "begin#Checkout", {token: own}).result.checkout.contact,
            [{firstName, lastName}] = system(() => list("mantle.party.Person", {partyId: "EX_JOHN_DOE"}))
        person({firstName: "Community member", lastName: null})
        const nobodys = contactOf(),
            unnamed = asBuyer(CHECKOUT + "set#CheckoutContact", {token: own}).result,
            nameOf = () => system(() => list("mantle.party.Person", {partyId: "EX_JOHN_DOE"})).map(row => [row.firstName, row.lastName].join("|")).join()
        // the name they type is their person's, as a guest's is; a person who has a name of their own keeps it, whatever is typed after
        const typed = ["Rosa Maria Newbuyer", "Another Name"].map(name => {
            asBuyer(CHECKOUT + "set#CheckoutContact", {token: own, name})
            return nameOf()
        })
        person({firstName: "Rosa", lastName: null})
        asBuyer(CHECKOUT + "set#CheckoutContact", {token: own, name: "Another Name"})
        const kept = nameOf()
        person({firstName, lastName})
        system(() => ec.entity.find("mantle.order.StoreCheckout").condition("storeCheckoutId", checkoutRow(own).storeCheckoutId).deleteAll())
        const named = contactOf()
        asBuyer(CHECKOUT + "set#CheckoutContact", {token: own, name: "John Doe"})
        asBuyer(CHECKOUT + "select#Payment", {token: own, paymentOptionId: "PiCreditCard"})
        system(() =>
            call("update#mantle.order.StoreCheckout", {storeCheckoutId: checkoutRow(own).storeCheckoutId, paymentGatewayConfigId: ids.form})
        )
        const ready = asBuyer(CHECKOUT + "get#Checkout", {token: own}).result
        const submitted = asBuyer(CHECKOUT + "submit#Checkout", {token: own, expectedRevision: ready.checkout.revision})
        const reference = submitted.result?.checkout.reference
        const key = submitted.result?.returnKey
        const account = asBuyer(CHECKOUT + "get#CheckoutPaymentForm", {reference, key})
        const visitor = checkout("get#CheckoutPaymentForm", {reference, key})
        // with this requester's payment calls used up, a resume asks the provider no more
        const resumed = withConf("mantle@shop-payment-calls", "1", () => checkout("resume#Checkout", {reference, key}))
        login("john.doe")
        return {submitted, account, visitor, resumed, nobodys, unnamed, named, typed, kept}
    },
    then({submitted, account, visitor, resumed, nobodys, unnamed, named, typed, kept}) {
        nobodys.name == "" && nobodys.done == false
        // they are asked for one
        unnamed == null
        assert.deepEqual(typed, ["Rosa|Maria Newbuyer", "Rosa|Maria Newbuyer"])
        kept == "Rosa|"
        named.name == "John Doe" && named.done == true
        submitted.result.checkout.state == "paymentPending"
        account.result.formUrl == "https://test.authorize.net/payment/payment"
        visitor.error.includes("NOT_AVAILABLE")
        resumed.error.includes("RATE_LIMITED")
    }
})
feature("a guest's once-per-customer code is counted by the checkout's email: used again with that email it is refused", {
    when() {
        // SEC-PSS-85: a code each customer may use once, 1.00 off a book; a guest's checkout makes a new guest party each
        // time, so the guest's uses are counted by the checkout's contact email (lower case, trimmed)
        system(() => {
            make(S + "ProductStorePromotion", {
                storePromotionId: prefix + "_PERCODE",
                productStoreId: ids.store,
                itemDescription: "Once a customer",
                serviceRegisterId: "FlatDiscount",
                requireCode: "Y",
                fromDate: new Date(Date.now() - 60000)
            })
            make(S + "ProductStorePromoParameter", {storePromotionId: prefix + "_PERCODE", parameterName: "discountAmount", parameterValue: "1"})
            make(S + "ProductStorePromoProduct", {storePromotionId: prefix + "_PERCODE", productId: ids.book, excludeProduct: "N"})
            make(S + "ProductStorePromoCode", {
                promoCodeId: prefix + "_FIRST",
                storePromotionId: prefix + "_PERCODE",
                promoCode: prefix + "_FIRST",
                userEntered: "Y",
                requireParty: "N",
                useLimitPerCustomer: 1
            })
        })
        const code = prefix + "_FIRST"
        const first = readyCart(ids.book, 1, {code, email: "once@shco.example.test"})
        const placed = submit(first.token, first.view.checkout.revision)
        returned(placed.result.checkout.reference, placed.result.returnKey)
        // the same address again, written otherwise
        const second = readyCart(ids.book, 1, {code, email: " Once@SHCO.example.test "})
        const refused = submit(second.token, second.view.checkout.revision)
        const reviewed = checkout("get#Checkout", {token: second.token})
        // another address takes the code
        const other = readyCart(ids.book, 1, {code, email: "other@shco.example.test"})
        return {first: first.view, refused, reviewed: reviewed.result, other: other.view}
    },
    then({first, refused, reviewed, other}) {
        first.checkout.totals.total.amount == "11.00"
        refused.error.includes("REVIEW_REQUIRED")
        reviewed.checkout.state == "reviewRequired"
        reviewed.checkout.review.some(change => change.kind == "promotionEmail" && change.text.includes("already used with this email address"))
        other.checkout.state == "ready"
        other.checkout.totals.total.amount == "11.00"
    }
})

feature("a price of three decimals: what the checkout asks is the order's total, to the cent (Big-Reviews1 3.6)", {
    when() {
        // three at 0.125 is 0.375, a line of 0.38 in the order's part; the freeze and the payment ask the same
        const {token, view} = readyCart(ids.pin, 3)
        submit(token, view.checkout.revision)
        const row = checkoutRow(token)
        const order = system(() => one("mantle.order.OrderHeader", {orderId: row.orderId}))
        const payment = system(() => one("mantle.account.payment.Payment", {paymentId: row.paymentId}))
        return {view, row, order, payment}
    },
    then({view, row, order, payment}) {
        view.checkout.totals.total.amount == "0.38"
        dec(order.grandTotal).eq(dec("0.38"))
        dec(row.dueAmount).eq(dec(order.grandTotal))
        dec(payment.amount).eq(dec(order.grandTotal))
    }
})

feature("the delivery steps count against the requester; what the checkout already holds is answered without another question", {
    when() {
        const {token, view} = readyCart(ids.mug, 1, {physical: true, email: "steps@shco.example.test"})
        const send = (revision, address) =>
            checkout("set#CheckoutAddresses", Object.assign({token, expectedRevision: revision, city: "Springfield", countryGeoId: "USA"}, address))
        const home = {address1: "1 Checkout Way", postalCode: "62701"}
        const choose = revision =>
            checkout("select#Delivery", {token, expectedRevision: revision, carrierPartyId: "_NA_", shipmentMethodEnumId: "ShMthGround"})
        const first = checkoutRow(token)
        // the choice it holds, with no more questions allowed: it asks none
        const chosenAgain = withConf("mantle@shop-delivery-calls", "1", () => choose(view.checkout.revision))
        // the same address again keeps its record; another makes its own, and its delivery is chosen anew
        const same = send(chosenAgain.result.checkout.revision, home)
        const kept = checkoutRow(token)
        const moved = send(same.result.checkout.revision, {address1: "2 Other Way", postalCode: "62702"})
        const other = checkoutRow(token)
        const chosen = choose(moved.result.checkout.revision)
        const past = withConf("mantle@shop-delivery-calls", "1", () => ({
            options: checkout("get#DeliveryOptions", {token}),
            address: send(chosen.result.checkout.revision, home)
        }))
        const unlimited = withConf("mantle@shop-delivery-calls", "0", () => checkout("get#DeliveryOptions", {token}))
        return {view, first, chosenAgain, same, kept, moved, other, chosen, past, unlimited}
    },
    then({view, first, chosenAgain, same, kept, moved, other, chosen, past, unlimited}) {
        chosenAgain.result.checkout.delivery.selected.current == true
        chosenAgain.result.checkout.totals.total.amount == view.checkout.totals.total.amount
        !same.error
        kept.shippingContactMechId == first.shippingContactMechId
        other.shippingContactMechId != first.shippingContactMechId
        moved.result.checkout.addresses.shipping.address1 == "2 Other Way"
        chosen.result.checkout.state == "ready"
        past.options.error.includes("RATE_LIMITED")
        past.address.error.includes("RATE_LIMITED")
        unlimited.result.options.length == 1
    }
})

feature("a promotion that ends is taken off at the submit and named; a checkout submitted before keeps it", {
    when() {
        const codeId = prefix + "_WEEK"
        system(() => {
            make(S + "ProductStorePromotion", {
                storePromotionId: codeId,
                productStoreId: ids.store,
                itemDescription: "This week",
                serviceRegisterId: "FlatDiscount",
                requireCode: "Y"
            })
            make(S + "ProductStorePromoParameter", {
                storePromotionId: codeId,
                parameterName: "discountAmount",
                parameterValue: "3"
            })
            make(S + "ProductStorePromoProduct", {storePromotionId: codeId, productId: ids.book, excludeProduct: "N"})
            make(S + "ProductStorePromoCode", {
                promoCodeId: codeId,
                storePromotionId: codeId,
                promoCode: codeId,
                userEntered: "Y",
                requireParty: "N"
            })
        })
        const before = readyCart(ids.book, 1, {code: codeId})
        const after = readyCart(ids.book, 1, {code: codeId})
        const submitted = submit(before.token, before.view.checkout.revision)
        system(() => call("update#" + S + "ProductStorePromoCode", {promoCodeId: codeId, thruDate: ec.user.nowTimestamp}))
        const kept = returned(submitted.result.checkout.reference, submitted.result.returnKey)
        const asked = submit(after.token, after.view.checkout.revision)
        const reviewed = checkout("get#Checkout", {token: after.token}).result
        const accepted = submit(after.token, reviewed.checkout.revision)
        return {before: before.view, kept, asked, reviewed, accepted}
    },
    then({before, kept, asked, reviewed, accepted}) {
        before.checkout.totals.total.amount == "9.00"
        kept.result.checkout.state == "completed"
        asked.error.includes("REVIEW_REQUIRED")
        reviewed.checkout.review.some(change => change.kind == "promotionEnded" && change.text.includes("has ended"))
        reviewed.checkout.totals.total.amount == "12.00"
        accepted.result.checkout.state == "paymentPending"
    }
})

feature("a guest who signs in after starting to check out goes on with a checkout of the account", {
    when() {
        const {token, view} = readyCart(ids.mug, 1, {physical: true})
        const guest = checkoutRow(token)
        const userId = prefix + "_SIGNIN"
        system(() => {
            make("mantle.party.Party", {partyId: userId, partyTypeEnumId: "PtyPerson"})
            make("mantle.party.Person", {partyId: userId, firstName: "Sam", lastName: "Signin"})
            make("mantle.party.PartyRole", {partyId: userId, roleTypeId: "Customer"})
            make("moqui.security.UserAccount", {
                userId,
                username: userId,
                partyId: userId,
                emailAddress: "sam@shco.example.test",
                currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
                passwordHashType: "SHA"
            })
        })
        const signedIn = (service, input) => {
            login(userId)
            return ec.service
                .sync()
                .name(service)
                .parameters({input: Object.assign({siteId: ids.site}, input)})
                .call().result
        }
        const attached = signedIn(CART + "attach#Cart", {token})
        const begun = signedIn(CHECKOUT + "begin#Checkout", {token: attached.token})
        const rows = list("mantle.order.StoreCheckout", {orderId: guest.orderId})
        return {view, attached, begun, rows, guestId: guest.storeCheckoutId}
    },
    then({view, attached, begun, rows, guestId}) {
        view.checkout.state == "ready"
        attached.attached == true && attached.cart.items.length == 1
        begun.checkout.state == "editing"
        rows.length == 2
        rows.find(row => row.storeCheckoutId == guestId).statusId == "ScoExpired"
        rows.find(row => row.storeCheckoutId != guestId).accountCheckout == "Y"
    }
})
