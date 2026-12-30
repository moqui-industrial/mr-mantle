// The payment gateway of a subscription's renewals (SEC-PSS-214; ShopSubscriptions.js): a renewal is a new payment, so none is made
// through a gateway that is disabled or ended for the organization, a dunning retry among them; it waits for the customer's card or a
// new try, and permitting the gateway again answers how many wait. A payment that was sent goes on. One that was made and not sent is
// taken back, and where a refund cancelled the contract in between, its renewal is closed and never charged. One that was sent and is
// approved after that, or was before it and gave its term after, stands: the store's staff and the customer are told. Standalone: spec-local
// organization, store, gateways, product, contracts and staff; the purchase that makes a contract is ShopSubscriptions'. Run:
// ./moq test mr-mantle --spec ShopRenewalGateways
const R = "mantle.product.ShopSubscriptionServices."
const S = "mantle.product.store."
const SUB = "mantle.product.subscription."
const METHOD = "mantle.account.method."
const prefix = "SHRG"
const ids = {
    org: prefix + "_ORG",
    store: prefix + "_STORE",
    site: prefix + "_SITE",
    hosted: prefix + "_HOSTED",
    decline: prefix + "_DECLINE",
    product: prefix + "_MONTH",
    resource: prefix + "_RES",
    buyer: prefix + "_BUYER",
    operator: prefix + "_OPERATOR",
    // holds what the operator holds, and is limited to another store
    elsewhere: prefix + "_ELSEWHERE",
    otherStore: prefix + "_STORE2"
}
const contractId = prefix + "_C1"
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
// a service as a user in its own transaction: its result, or {error}
function as(username, service, parameters) {
    login(username)
    const was = ec.artifactExecution.disableAuthz()
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
        return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        if (!was) ec.artifactExecution.enableAuthz()
        login("john.doe")
    }
}
const buyer = (name, input) => as(ids.buyer, R + name, {input: {siteId: ids.site, ...input}})
const code = out => (/([A-Z][A-Z0-9_]+):/.exec(out.error || "") || [])[1] || ""
const drained = out => {
    assert(ec.factory.waitWorkerPoolEmpty(50), "Worker pool did not drain")
    return out
}
const contract = id => one(SUB + "StoreRecurringContract", {storeRecurringContractId: id})
const setBinding = (paymentGatewayConfigId, fields) =>
    system(() => call("update#" + METHOD + "PaymentGatewayOrganization", {organizationPartyId: ids.org, paymentGatewayConfigId, ...fields}))
const cardAt = (paymentGatewayConfigId, id = contractId) =>
    system(() => call("update#" + METHOD + "PaymentMethod", {paymentMethodId: contract(id).paymentMethodId, paymentGatewayConfigId}))
// the contract's next renewal due now, as if its paid term had reached its end
const dueNow = id =>
    system(() =>
        call("update#" + SUB + "StoreRecurringContract", {
            storeRecurringContractId: id,
            nextRenewalDate: new Date(Number(ec.user.nowTimestamp) - 60000)
        })
    )
const run = () => drained(system(() => call(R + "run#Renewals", {})))
const stepOf = (id, step, occurrenceId) => system(() => call(R + "run#RenewalStep", {input: {step, occurrenceId, contractId: id}}).result)
// the renewal's payment made, and not sent to its gateway yet
function unsent(id) {
    dueNow(id)
    const {occurrenceId} = stepOf(id, "claim")
    stepOf(id, "prepare", occurrenceId)
    stepOf(id, "pay", occurrenceId)
    return occurrenceId
}
// the contract's latest renewal, with its payments' statuses
function current(id) {
    const row = list(SUB + "StoreRenewalOccurrence", {storeRecurringContractId: id}).sort(
        (a, b) => Number(b.periodStartDate) - Number(a.periodStartDate)
    )[0]
    const payments = list("mantle.account.payment.Payment", {orderId: row.orderId})
    return {
        ...row.getMap(),
        payments: payments.map(payment => payment.statusId).sort(),
        sent: payments.flatMap(({paymentId}) => list(METHOD + "PaymentGatewayResponse", {paymentId, paymentOperationEnumId: "PgoAuthorize"})).length
    }
}
const notices = occurrenceId => list("mantle.party.MessageDelivery", {eventKey: "shopRenewal:action:" + occurrenceId}).length
// what the staff were told of the contract's charges, with who was, and the renewal's mail
const told = id =>
    list("moqui.security.user.NotificationMessage", {topic: "SubscriptionChargedAfterCancel", recordId: id}).map(row => ({
        title: row.titleText,
        sender: row.actorUserId || null,
        users: list("moqui.security.user.NotificationMessageUser", {notificationMessageId: row.notificationMessageId})
            .map(({userId}) => userId)
            .filter(userId => userId.startsWith(prefix))
            .sort()
    }))
const renewedMails = occurrenceId =>
    list("mantle.party.MessageDelivery", {eventKey: "shopRenewal:renewed:" + occurrenceId}).map(row => JSON.parse(row.parametersJson))
// a charge back of the renewal order's line, which cancels the contract when it paid for its latest term
const refund = orderId =>
    system(() =>
        call("mantle.product.ShopFulfillmentServices.reconcile#RefundedItem", {orderId, orderItemSeqId: "01", reasonEnumId: "SdrChargeback"})
    )

// a contract of the buyer's with its recurring base and a kept card, as the checkout's fulfillment makes one
function makeContract(id) {
    const baseOrderId = id + "_BASE"
    make("mantle.order.OrderHeader", {
        orderId: baseOrderId,
        productStoreId: ids.store,
        orderPurposeEnumId: "OrpRecurringTemplate",
        statusId: "OrderApproved",
        currencyUomId: "USD"
    })
    make("mantle.order.OrderPart", {
        orderId: baseOrderId,
        orderPartSeqId: "01",
        vendorPartyId: ids.org,
        customerPartyId: ids.buyer,
        disablePromotions: "Y",
        isNewCustomer: "N"
    })
    make("mantle.order.OrderItem", {
        orderId: baseOrderId,
        orderItemSeqId: "01",
        orderPartSeqId: "01",
        itemTypeEnumId: "ItemProduct",
        productId: ids.product,
        quantity: 1,
        unitAmount: "12.00"
    })
    const paymentMethodId = id + "_CARD"
    make(METHOD + "PaymentMethod", {
        paymentMethodId,
        paymentMethodTypeEnumId: "PmtCreditCard",
        ownerPartyId: ids.buyer,
        organizationPartyId: ids.org,
        paymentGatewayConfigId: ids.hosted,
        gatewayCimId: id + "_CIM",
        fromDate: 0
    })
    make(METHOD + "CreditCard", {paymentMethodId, creditCardTypeEnumId: "CctVisa", expireDate: "12/2099"})
    make(SUB + "StoreRecurringContract", {
        storeRecurringContractId: id,
        organizationPartyId: ids.org,
        productStoreId: ids.store,
        siteId: ids.site,
        customerPartyId: ids.buyer,
        productId: ids.product,
        subscriptionResourceId: ids.resource,
        priceAmount: "12.00",
        currencyUomId: "USD",
        autoRenew: "Y",
        statusId: "ScsActive",
        baseOrderId,
        paymentMethodId,
        consentDate: ec.user.nowTimestamp,
        consentMethodId: paymentMethodId,
        paidThroughDate: new Date(Number(ec.user.nowTimestamp) - 1000),
        nextRenewalDate: new Date(Number(ec.user.nowTimestamp) + 86400000),
        revision: 1,
        createdDate: ec.user.nowTimestamp
    })
}

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            make("mantle.party.Party", {partyId: ids.org, partyTypeEnumId: "PtyOrganization"})
            make("mantle.party.Organization", {partyId: ids.org, organizationName: "Renewals organization"})
            make("mantle.party.PartyRole", {partyId: ids.org, roleTypeId: "OrgInternal"})
            make(S + "ProductStore", {
                productStoreId: ids.store,
                storeName: "Renewals store",
                organizationPartyId: ids.org,
                defaultCurrencyUomId: "USD",
                requireInventory: "N",
                defaultDisableShippingCalc: "Y"
            })
            make(S + "ProductStore", {
                productStoreId: ids.otherStore,
                storeName: "Another store",
                organizationPartyId: ids.org,
                defaultCurrencyUomId: "USD"
            })
            for (const settingTypeEnumId of [
                "PsstOrdApproveNewCust",
                "PsstOrdApproveAddrMissing",
                "PsstOrdApprovePayMethNameDiff",
                "PsstOrdApproveSimilar"
            ])
                make(S + "ProductStoreSetting", {productStoreId: ids.store, settingTypeEnumId, fromDate: 0, settingValue: "false"})
            make("mantle.public.PublicSite", {
                siteId: ids.site,
                ownerPartyId: ids.org,
                name: "Renewals site",
                statusId: "PsiPublished",
                locale: "en",
                generation: 1
            })
            make("mantle.public.PublicSiteHost", {hostname: "shop.shrg.example.test", siteId: ids.site, canonical: "Y"})
            make("mantle.public.PublicSiteApp", {
                siteId: ids.site,
                appMountId: "shop",
                appCode: "shop",
                pathPrefix: "/shop",
                disabled: "N",
                targetId: ids.store
            })
            const T = "mantle.account.PaymentTestServices."
            make(METHOD + "PaymentGatewayConfig", {
                paymentGatewayConfigId: ids.hosted,
                paymentGatewayTypeEnumId: "PgtTest",
                description: "Renewals gateway",
                authorizeServiceName: T + "hostedPendingOrApprove#PaymentAuthorization",
                captureServiceName: T + "alwaysApprove#PaymentCapture"
            })
            make(METHOD + "PaymentGatewayConfig", {
                paymentGatewayConfigId: ids.decline,
                paymentGatewayTypeEnumId: "PgtTest",
                description: "Renewals declining gateway",
                authorizeServiceName: T + "alwaysDecline#PaymentAuthorization"
            })
            for (const paymentGatewayConfigId of [ids.hosted, ids.decline])
                make(METHOD + "PaymentGatewayOrganization", {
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
            make(SUB + "SubscriptionResource", {subscriptionResourceId: ids.resource, description: "Renewals paid access"})
            make("mantle.product.Product", {
                productId: ids.product,
                productName: "Monthly access",
                productTypeEnumId: "PtDigital",
                ownerPartyId: ids.org
            })
            make(S + "ProductStoreProduct", {
                productStoreId: ids.store,
                productId: ids.product,
                fromDate: 0,
                publicationKindEnumId: "PspkPublished"
            })
            make(SUB + "ProductSubscriptionResource", {
                productId: ids.product,
                subscriptionResourceId: ids.resource,
                fromDate: 0,
                availableTime: 1,
                availableTimeUomId: "TF_mon"
            })
            // the notice that a subscription needs a card, and that it renewed
            make("moqui.basic.email.EmailServer", {emailServerId: prefix + "_SMTP", smtpHost: "127.0.0.1", smtpPort: "9", smtpStartTls: "N"})
            make("moqui.basic.email.EmailTemplate", {
                emailTemplateId: prefix + "_RETRY",
                emailServerId: prefix + "_SMTP",
                fromAddress: "store@shrg.example.test",
                subject: "Your subscription",
                bodyScreenLocation: "component://framework/screen/ScreenRenderEmail.xml"
            })
            for (const emailTypeEnumId of ["PsetPaymentRetry", "PsetSubscriptionRenewal"])
                make(S + "ProductStoreEmail", {
                    productStoreId: ids.store,
                    emailTypeEnumId,
                    fromDate: 0,
                    emailTemplateId: prefix + "_RETRY"
                })
            // the buyer, the store's subscription operator and another store's
            for (const [partyId, roleTypeId] of [
                [ids.buyer, "Customer"],
                [ids.operator, null],
                [ids.elsewhere, null]
            ]) {
                const emailAddress = partyId.toLowerCase() + "@shrg.example.test"
                make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
                make("mantle.party.Person", {partyId, firstName: "Renewal", lastName: partyId})
                if (roleTypeId) make("mantle.party.PartyRole", {partyId, roleTypeId})
                make("moqui.security.UserAccount", {
                    userId: partyId,
                    username: partyId,
                    partyId,
                    emailAddress,
                    currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
                    passwordHashType: "SHA",
                    timeZone: "UTC"
                })
                make("moqui.security.public.VerifiedAddress", {userId: partyId, emailAddress, verifiedDate: ec.user.nowTimestamp})
            }
            make("moqui.security.UserGroup", {userGroupId: ids.operator, description: "Renewals staff"})
            for (const userPermissionId of ["COMMERCE_VIEW", "COMMERCE_ORDER_VIEW", "COMMERCE_SUBSCRIPTION_MANAGE"])
                make("moqui.security.UserGroupPermission", {userGroupId: ids.operator, userPermissionId, fromDate: 0})
            for (const userId of [ids.operator, ids.elsewhere]) {
                make("mantle.party.PartyRelationship", {
                    partyRelationshipId: userId,
                    fromPartyId: userId,
                    toPartyId: ids.org,
                    relationshipTypeEnumId: "PrtAgent",
                    fromDate: 0
                })
                make("moqui.security.UserGroupMember", {userId, userGroupId: ids.operator, fromDate: 0})
            }
            make(S + "ProductStoreParty", {
                productStoreId: ids.otherStore,
                partyId: ids.elsewhere,
                roleTypeId: "StoreStaff",
                fromDate: 0
            })
            ec.resource.script("component://mr-mantle/test/ServiceGrants.js").services(ids.operator, [R + "retry#Renewal"])
            makeContract(contractId)
        })
    }
})

feature("SEC-PSS-214: a renewal is not charged through a gateway disabled or ended for the organization; it waits, and goes on once the gateway is back", {
    when() {
        const subscription = () => as(ids.operator, R + "get#StoreSubscription", {contractId}).subscription
        const resume = () => drained(buyer("resume#Renewal", {contractId}))
        // disabled before the period is due
        setBinding(ids.hosted, {disabled: "Y"})
        dueNow(contractId)
        run()
        const disabled = {
            occurrence: current(contractId),
            contract: contract(contractId),
            buyer: buyer("get#Subscription", {contractId}).result.subscription,
            resumed: resume(),
            staff: subscription(),
            retried: as(ids.operator, R + "retry#Renewal", {contractId, operationKey: prefix + "-G1"})
        }
        // its use ended in place of disabled: the same
        setBinding(ids.hosted, {disabled: "N", thruDate: new Date(Number(ec.user.nowTimestamp) - 1000)})
        const ended = resume()
        setBinding(ids.hosted, {thruDate: null})
        const back = {resumed: resume(), occurrence: current(contractId)}
        // the next period's payment is made and not sent yet when the gateway is disabled
        unsent(contractId)
        const made = current(contractId)
        setBinding(ids.hosted, {disabled: "Y"})
        run()
        const withdrawn = current(contractId)
        setBinding(ids.hosted, {disabled: "N"})
        return {disabled, ended, back, made, withdrawn, again: resume(), last: current(contractId), after: contract(contractId)}
    },
    then(r) {
        r.disabled.occurrence.statusId == "SrsActionRequired"
        r.disabled.occurrence.failureCode == "GATEWAY_NOT_ENABLED"
        r.disabled.occurrence.payments == []
        r.disabled.contract.statusId == "ScsPastDue"
        // the buyer is told that another card is needed, and the stopped gateway's is not offered
        r.disabled.buyer.cardStopped == true && r.disabled.buyer.actionNeeded == true
        r.disabled.buyer.consentText.includes("choose another card")
        r.disabled.buyer.methods == []
        code(r.disabled.resumed) == "GATEWAY_NOT_ENABLED"
        r.disabled.staff.canRetry == false && r.disabled.staff.canCancel == true
        r.disabled.staff.consentText.includes("the card's gateway")
        code(r.disabled.retried) == "GATEWAY_NOT_ENABLED"
        code(r.ended) == "GATEWAY_NOT_ENABLED"
        r.back.resumed.error == null && r.back.resumed.result.subscription.cardStopped == false
        r.back.occurrence.statusId == "SrsActivated" && r.back.occurrence.payments.length == 1
        r.made.statusId == "SrsCharging" && r.made.payments == ["PmntPromised"]
        r.withdrawn.statusId == "SrsActionRequired" && r.withdrawn.failureCode == "GATEWAY_NOT_ENABLED"
        r.withdrawn.payments == ["PmntCancelled"] && r.withdrawn.attemptCount == 0
        r.again.error == null
        r.last.statusId == "SrsActivated" && r.last.payments.length == 2
        r.after.statusId == "ScsActive"
    }
})

feature("SEC-PSS-214: a dunning retry waits when its gateway stopped; permitting the gateway again says how many wait, and staff retry it", {
    when() {
        const permit = parameters => {
            const {lastUpdatedStamp} = one(METHOD + "PaymentGatewayOrganization", {organizationPartyId: ids.org, paymentGatewayConfigId: ids.decline})
            return as("john.doe", "mantle.account.GatewayConnectionServices.store#PaymentGatewayOrganization", {
                organizationPartyId: ids.org,
                paymentGatewayConfigId: ids.decline,
                expectedRevision: String(Number(lastUpdatedStamp)),
                ...parameters
            })
        }
        cardAt(ids.decline)
        dueNow(contractId)
        run()
        const declined = current(contractId)
        const ended = permit({isEnabled: false})
        // its day of the next try has come
        system(() =>
            call("update#" + SUB + "StoreRenewalOccurrence", {
                storeRenewalOccurrenceId: declined.storeRenewalOccurrenceId,
                nextRetryDate: new Date(Number(ec.user.nowTimestamp) - 1000)
            })
        )
        run()
        const waiting = {...current(contractId), notices: notices(declined.storeRenewalOccurrenceId)}
        const permitted = permit({isEnabled: true})
        run()
        const left = current(contractId)
        cardAt(ids.hosted)
        const retried = drained(as(ids.operator, R + "retry#Renewal", {contractId, operationKey: prefix + "-G2"}))
        return {declined, ended, waiting, permitted, left, retried, last: current(contractId)}
    },
    then({declined, ended, waiting, permitted, left, retried, last}) {
        declined.statusId == "SrsRetry" && declined.sent == 1
        ended.applied == true && ended.waitingRenewalCount == null
        waiting.statusId == "SrsActionRequired" && waiting.failureCode == "GATEWAY_NOT_ENABLED"
        waiting.sent == 1 && waiting.attemptCount == 1 && waiting.notices == 1
        permitted.active == true && permitted.waitingRenewalCount == 1
        // nothing is charged by itself
        left.statusId == "SrsActionRequired" && left.sent == 1
        retried.error == null
        last.statusId == "SrsActivated" && last.sent == 2
    }
})

feature("SEC-PSS-214: a renewal payment that was sent goes on after its gateway is disabled", {
    when() {
        const occurrenceId = unsent(contractId)
        stepOf(contractId, "authorize", occurrenceId)
        const sent = current(contractId)
        setBinding(ids.hosted, {disabled: "Y"})
        run()
        const settled = current(contractId)
        setBinding(ids.hosted, {disabled: "N"})
        return {sent, settled, after: contract(contractId)}
    },
    then({sent, settled, after}) {
        sent.statusId == "SrsCharging" && sent.sent == 1
        settled.statusId == "SrsActivated" && settled.sent == 1 && settled.payments == ["PmntDelivered"]
        after.statusId == "ScsActive"
    }
})

feature("a renewal payment made and not sent when a refund cancels the contract is taken back and its renewal closed, whatever its gateway", {
    when() {
        const refunded = (id, isDisabled) => {
            system(() => makeContract(id))
            dueNow(id)
            run()
            const paid = current(id)
            unsent(id)
            const made = current(id)
            refund(paid.orderId)
            if (isDisabled) setBinding(ids.hosted, {disabled: "Y"})
            run()
            if (isDisabled) setBinding(ids.hosted, {disabled: "N"})
            const closed = current(id)
            return {
                paid: paid.statusId,
                made: made.statusId,
                closed: closed.statusId,
                payments: closed.payments,
                sent: closed.sent,
                order: one("mantle.order.OrderHeader", {orderId: closed.orderId}).statusId,
                contract: contract(id).statusId,
                notices: notices(closed.storeRenewalOccurrenceId)
            }
        }
        return {enabled: refunded(prefix + "_C2", false), disabled: refunded(prefix + "_C3", true)}
    },
    then({enabled, disabled}) {
        enabled ==
            {
                paid: "SrsActivated",
                made: "SrsCharging",
                closed: "SrsCancelled",
                payments: ["PmntCancelled"],
                sent: 0,
                order: "OrderCancelled",
                contract: "ScsCancelled",
                notices: 0
            }
        disabled == enabled
    }
})

feature("a renewal payment sent before a refund cancels the contract, and declined, closes its renewal: the contract stays cancelled and no mail goes", {
    when() {
        const id = prefix + "_C4"
        system(() => makeContract(id))
        dueNow(id)
        run()
        const paid = current(id)
        cardAt(ids.decline, id)
        const occurrenceId = unsent(id)
        stepOf(id, "authorize", occurrenceId)
        const sent = current(id)
        refund(paid.orderId)
        const cancelled = contract(id).statusId
        run()
        const closed = current(id)
        return {
            paid,
            sent,
            cancelled,
            closed,
            order: one("mantle.order.OrderHeader", {orderId: closed.orderId}).statusId,
            after: contract(id).statusId,
            mails: notices(occurrenceId) + list("mantle.party.MessageDelivery", {eventKey: "shopRenewal:retry:" + closed.paymentId}).length
        }
    },
    then({paid, sent, cancelled, closed, order, after, mails}) {
        paid.statusId == "SrsActivated"
        sent.statusId == "SrsCharging" && sent.sent == 1
        cancelled == "ScsCancelled"
        closed.statusId == "SrsCancelled" && closed.sent == 1 && closed.nextRetryDate == null
        order == "OrderCancelled"
        after == "ScsCancelled"
        mails == 0
    }
})

feature("a renewal payment sent before a refund cancels the contract, and approved, stands: the staff of the store are told once, the renewal's mail says so, and the contract stays cancelled", {
    when() {
        const id = prefix + "_C5"
        const shown = () => as(ids.operator, R + "get#StoreSubscription", {contractId: id}).renewals[0]
        system(() => makeContract(id))
        dueNow(id)
        run()
        const paid = current(id)
        const ordinary = {told: told(id), mails: renewedMails(paid.storeRenewalOccurrenceId), shown: shown()}
        const occurrenceId = unsent(id)
        stepOf(id, "authorize", occurrenceId)
        refund(paid.orderId)
        const cancelled = contract(id)
        run()
        const settled = {occurrence: current(id), told: told(id), mails: renewedMails(occurrenceId), shown: shown(), contract: contract(id)}
        // once, also when the step and the job run again
        const again = stepOf(id, "tellStaff", occurrenceId).told
        run()
        const toldLater = told(id).length
        refund(settled.occurrence.orderId)
        return {paid, ordinary, cancelled, settled, again, toldLater, refunded: shown()}
    },
    then({paid, ordinary, cancelled, settled, again, toldLater, refunded}) {
        paid.statusId == "SrsActivated"
        ordinary.told == [] && ordinary.shown.chargedAfterCancel == false
        ordinary.mails.length == 1 && ordinary.mails[0].note == ""
        cancelled.statusId == "ScsCancelled"
        settled.occurrence.statusId == "SrsActivated" && settled.occurrence.sent == 1
        settled.contract.statusId == "ScsCancelled" && settled.contract.nextRenewalDate == null
        settled.contract.paidThroughDate > cancelled.paidThroughDate
        settled.told.length == 1
        settled.told[0].users == [ids.operator]
        settled.told[0].title.startsWith("Monthly access, subscription " + prefix + "_C5 of Renewals organization, was charged $12.00 although a refund cancelled it")
        settled.mails.length == 1
        settled.mails[0].title == "Your subscription renewed"
        settled.mails[0].note.startsWith("Your payment was sent before your subscription was cancelled")
        settled.shown.chargedAfterCancel == true && settled.shown.paidText == "$12.00"
        again == false && toldLater == 1
        refunded.chargedAfterCancel == false
    }
})

feature("the staff are told of a renewal placed before the refund too, once its term is given; one that the customer's own request ran names no person as its sender", {
    when() {
        const shown = id => as(ids.operator, R + "get#StoreSubscription", {contractId: id}).renewals[0]
        const refunded = (id, settle) => {
            system(() => makeContract(id))
            dueNow(id)
            run()
            const paid = current(id)
            const occurrenceId = unsent(id)
            stepOf(id, "authorize", occurrenceId)
            settle(id)
            const sent = current(id).statusId
            refund(paid.orderId)
            return {occurrenceId, sent}
        }
        const policy = "mantle.sales.policy.SalesPolicy"
        // the seller's orders wait for an approver, so the renewal is placed and its term not given
        const placedId = prefix + "_C6"
        const placed = refunded(placedId, () => {
            system(() => make(policy, {salesPolicyId: ids.org, organizationPartyId: ids.org, fromDate: 0, orderApprovalRequired: "Y"}))
            run()
        })
        placed.waiting = {...shown(placedId), told: told(placedId).length}
        system(() => {
            call("update#" + policy, {salesPolicyId: ids.org, orderApprovalRequired: "N"})
            call("mantle.order.OrderServices.autoApprove#Order", {orderId: current(placedId).orderId})
        })
        run()
        placed.given = {...shown(placedId), told: told(placedId), note: renewedMails(placed.occurrenceId)[0]?.note}
        // the paid term over, there is nothing left to look at
        system(() =>
            call("update#" + SUB + "Subscription", {
                subscriptionId: current(placedId).subscriptionId,
                thruDate: new Date(Number(ec.user.nowTimestamp) - 1000)
            })
        )
        placed.over = shown(placedId)
        const askedId = prefix + "_C7"
        const asked = refunded(askedId, () => {})
        asked.answer = drained(buyer("resume#Renewal", {contractId: askedId}))
        return {placed, asked, after: current(askedId).statusId, told: told(askedId)}
    },
    then({placed, asked, after, told}) {
        placed.sent == "SrsPlaced"
        placed.waiting.chargedAfterCancel == true && placed.waiting.termGiven == false && placed.waiting.told == 0
        placed.given.statusId == "SrsActivated"
        placed.given.chargedAfterCancel == true && placed.given.termGiven == true
        placed.given.told.length == 1 && placed.given.told[0].users == [ids.operator]
        placed.given.note.startsWith("Your payment was sent before your subscription was cancelled")
        placed.over.chargedAfterCancel == false
        asked.sent == "SrsCharging"
        asked.answer.error == null
        after == "SrsActivated"
        told.length == 1
        told[0].users == [ids.operator]
        told[0].sender == null
    }
})
