// Mantle's gateway connection adapters and the organizations a payment gateway is permitted for, mantle.account
// .GatewayConnectionServices through the framework's org.moqui.admin.ConfigurationServices (mr-boss plan/impl-admin.md P11,
// F10; design-admin §8.1, ConnectionDetail): a gateway is started only as a registered provider type, with that type's
// service names; its usage agrees with its provider's address and its options are typed; its connection keeps the
// framework's rules (a write-only secret, an endpoint change clears it and disables the connection); and
// PaymentGatewayOrganization is written by one service, dated, at the revision read, a binding in use ended from now on and
// never deleted. No request leaves the machine (the HTTP fixtures are on and count none).
// Run: ./moq test mr-mantle --spec GatewayConnections
const C = "org.moqui.admin.ConfigurationServices."
const G = "mantle.account.GatewayConnectionServices."
const CONFIG = "mantle.account.method.PaymentGatewayConfig"
const BINDING = "mantle.account.method.PaymentGatewayOrganization"
const REMOTE = "moqui.service.message.SystemMessageRemote"
const METHOD_ENTITY = "mantle.account.method.PaymentMethod"
const ids = {
    anet: "SPEC_GWC_ANET",
    trace: "SPEC_GWC_TRACE",
    shippo: "SPEC_GWC_SHIPPO",
    local: "SPEC_GWC_LOCAL",
    other: "SPEC_GWC_OTHER"
}
const org = "SPEC_GWC_ORG"
const method = "SPEC_GWC_METHOD"
const users = {manage: "SPEC_GWC_MANAGE", none: "SPEC_GWC_NONE"}
const group = "SPEC_GWC_MANAGERS"
const secret = "spec-gwc-key-8h3w"
const password = "Spec-gwc-manage-5!"

const http = ec.factory.getTool("HttpFixtures")
const find = (entityName, conditions = {}) => ec.entity.find(entityName).condition(conditions).disableAuthz()
const one = (entityName, conditions) => find(entityName, conditions).one()
const make = (entityName, fields) => {
    const row = ec.entity.makeValue(entityName)
    row.setFields(fields, true, null, null)
    row.create()
}
function as(userId, action) {
    ec.user.internalLoginUser(userId.toLowerCase().replace(/_/g, "."))
    // a repoint asks a recent sign-in of the connection manager (SEC-ADM-87)
    if (userId === users.manage) {
        ec.service.sync().name("org.moqui.sso.RecentAuthServices.reauthenticate#User").parameters({password}).disableAuthz().call()
        ec.message.clearErrors()
    }
    ec.artifactExecution.enableAuthz()
    try {
        return action()
    } finally {
        ec.message.clearErrors()
        ec.user.internalLoginUser("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
function invoke(name, parameters = {}) {
    try {
        const result = ec.service.sync().name(name).parameters(parameters).call() || {}
        const error = ec.message.hasError() ? ec.message.getErrorsString() : ""
        ec.message.clearErrors()
        return Object.assign({}, result, {error})
    } catch (e) {
        ec.message.clearErrors()
        return {error: String(e.message || e)}
    }
}
const get = (adapterKey, connectionKey) => invoke(C + "get#Connection", {adapterKey, connectionKey}).connection
const store = (adapterKey, connectionKey, values, extra = {}) =>
    invoke(
        C + "store#Connection",
        Object.assign({adapterKey, connectionKey, values, expectedRevision: get(adapterKey, connectionKey)?.revision}, extra)
    )
const start = (adapterKey, values) => invoke(C + "store#Connection", {adapterKey, values})
const binding = paymentGatewayConfigId => one(BINDING, {organizationPartyId: org, paymentGatewayConfigId})
const revision = paymentGatewayConfigId => {
    const row = binding(paymentGatewayConfigId)
    return row ? String(Number(row.lastUpdatedStamp)) : ""
}
// as john.doe, an instance administrator, with authorization on: every organization is in scope
function admin(action) {
    ec.artifactExecution.enableAuthz()
    try {
        return action()
    } finally {
        ec.message.clearErrors()
        ec.artifactExecution.disableAuthz()
    }
}
const bind = (paymentGatewayConfigId, parameters = {}) =>
    invoke(
        G + "store#PaymentGatewayOrganization",
        Object.assign(
            {organizationPartyId: org, paymentGatewayConfigId, expectedRevision: revision(paymentGatewayConfigId)},
            parameters
        )
    )

// the spec's rows, removed after it and before it (a run stopped part way leaves them)
function removeSpecRows() {
    const keys = Object.values(ids)
    ec.entity.find("mantle.facility.FacilityPrinter").condition("facilityId", "SPEC_GWC_FAC").deleteAll()
    ec.entity.find("mantle.facility.Facility").condition("facilityId", "SPEC_GWC_FAC").deleteAll()
    ec.entity.find("moqui.basic.print.NetworkPrinter").condition("networkPrinterId", "SPEC_GWC_PRINTER").deleteAll()
    ec.entity.find(METHOD_ENTITY).condition("paymentMethodId", method).deleteAll()
    ec.entity.find(BINDING).condition("organizationPartyId", org).deleteAll()
    ec.entity.find("moqui.server.ConnectionCheck").condition("connectionKey", "in", keys).deleteAll()
    for (const entityName of [
        "mantle.account.method.PaymentGatewayAuthorizeNet",
        "mantle.account.method.PaymentGatewayPayTrace",
        CONFIG
    ])
        ec.entity.find(entityName).condition("paymentGatewayConfigId", "in", keys).deleteAll()
    ec.entity
        .find("mantle.shipment.carrier.ShippingGatewayConfig")
        .condition("shippingGatewayConfigId", "in", keys)
        .deleteAll()
    ec.entity.find(REMOTE).condition("systemMessageRemoteId", "in", keys).deleteAll()
    // the payments a test gateway feature made (SEC-BOS-129), with their gateway answers
    const paymentIds = Array.from(ec.entity.find("mantle.account.payment.Payment").condition("fromPartyId", org).list()).map(row => row.paymentId)
    if (paymentIds.length) {
        ec.entity.find("mantle.account.method.PaymentGatewayResponse").condition("paymentId", "in", paymentIds).deleteAll()
        ec.entity.find("mantle.account.payment.Payment").condition("paymentId", "in", paymentIds).deleteAll()
    }
    ec.entity.find("mantle.party.PartyRole").condition("partyId", org).deleteAll()
    ec.entity.find("mantle.party.Organization").condition("partyId", org).deleteAll()
    ec.entity.find("mantle.party.Party").condition("partyId", org).deleteAll()
    ec.entity.find("moqui.security.UserGroupPermission").condition("userGroupId", group).deleteAll()
    ec.entity.find("moqui.security.UserGroupMember").condition("userId", "in", Object.values(users)).deleteAll()
    ec.entity.find("moqui.security.UserGroup").condition("userGroupId", group).deleteAll()
    ec.entity.find("moqui.security.UserAccount").condition("userId", "in", Object.values(users)).deleteAll()
}

spec({
    setupSpec() {
        http.enable()
        ec.user.internalLoginUser("john.doe")
        ec.artifactExecution.disableAuthz()
        removeSpecRows()
        for (const [key, userId] of Object.entries(users))
            make("moqui.security.UserAccount", Object.assign({
                userId,
                username: userId.toLowerCase().replace(/_/g, "."),
                userFullName: "Spec gateways " + key
            }, userId === users.manage ? {currentPassword: ec.user.hashPassword(password), passwordHashType: "argon2"} : {}))
        make("moqui.security.UserGroup", {userGroupId: group, description: "Spec gateway managers"})
        for (const userPermissionId of ["ADMIN_CONNECTION_VIEW", "ADMIN_CONNECTION_MANAGE"])
            make("moqui.security.UserGroupPermission", {userGroupId: group, userPermissionId, fromDate: 0})
        make("moqui.security.UserGroupMember", {userGroupId: group, userId: users.manage, fromDate: 0})
        make("mantle.party.Party", {partyId: org, partyTypeEnumId: "PtyOrganization"})
        make("mantle.party.Organization", {partyId: org, organizationName: "Spec gateway organization"})
        make("mantle.party.PartyRole", {partyId: org, roleTypeId: "OrgInternal"})
        // local test gateways, as Mantle's own: no connection
        for (const paymentGatewayConfigId of [ids.local, ids.other])
            make(CONFIG, {
                paymentGatewayConfigId,
                paymentGatewayTypeEnumId: "PgtTest",
                description: "Spec local gateway",
                authorizeServiceName: "mantle.account.PaymentTestServices.alwaysApprove#PaymentAuthorization"
            })
        ec.artifactExecution.enableAuthz()
    },
    cleanupSpec() {
        http.reset()
        ec.message.clearErrors()
        ec.artifactExecution.disableAuthz()
        removeSpecRows()
        ec.artifactExecution.enableAuthz()
    }
})
feature("a gateway is a registered provider type with that type's services, and its address, usage and options are validated", {
    when() {
        const out = {}
        as(users.manage, () => {
            out.kinds = invoke(C + "find#Connections", {adapterGroup: "integration", text: "Spec local"})
            out.testType = start("paymentGateway", {
                connectionId: ids.anet,
                description: "Spec test",
                gatewayTypeEnumId: "PgtTest"
            })
            out.anet = start("paymentGateway", {
                connectionId: ids.anet,
                description: "Spec Authorize.Net",
                gatewayTypeEnumId: "PgtAuthorizeNet",
                authorizeServiceName: "spec.Evil#Service"
            })
            out.credentials = store("paymentGateway", ids.anet, {
                username: "spec-login",
                password: secret,
                authorizeServiceName: "spec.Evil#Service"
            })
            out.read = get("paymentGateway", ids.anet)
            out.usage = store("paymentGateway", ids.anet, {usageCode: "P"})
            // the live address without the key: the stored key is cleared and the connection stays disabled
            out.live = store("paymentGateway", ids.anet, {
                sendUrl: "https://api.authorize.net/xml/v1/request.api",
                usageCode: "P"
            })
            out.unsent = invoke(C + "test#Connection", {adapterKey: "paymentGateway", connectionKey: ids.anet})
            out.requests = http.count()
            out.trace = start("paymentGateway", {
                connectionId: ids.trace,
                description: "Spec PayTrace",
                gatewayTypeEnumId: "PgtPayTrace"
            })
            out.merchant = store("paymentGateway", ids.trace, {merchantId: "not-a-number"})
            out.currency = store("paymentGateway", ids.trace, {currencyUomId: "SPEC_NO_CURRENCY"})
            out.options = store("paymentGateway", ids.trace, {merchantId: "123456", integratorId: "SPEC1", currencyUomId: "USD"})
            // new cards on orders are off until an administrator turns them on, by a choice and never by a service name
            const entryService = () => one(CONFIG, {paymentGatewayConfigId: ids.trace}).cardEntryServiceName || ""
            const field = key => get("paymentGateway", key).fieldList.find(row => row.name === "cardEntry")
            out.cardEntry = [entryService(), field(ids.trace).value]
            store("paymentGateway", ids.trace, {cardEntry: "spec.Evil#Service"})
            out.cardEntry.push(entryService())
            out.cardEntryLive = withConf("instance@purpose", "production", () =>
                store("paymentGateway", ids.trace, {cardEntry: "Y"})
            )
            out.cardEntry.push(entryService())
            store("paymentGateway", ids.trace, {cardEntry: "Y"})
            out.cardEntry.push(entryService(), field(ids.trace).value)
            store("paymentGateway", ids.trace, {cardEntry: "N"})
            out.cardEntry.push(entryService())
            out.cardEntryOther = [field(ids.anet), store("paymentGateway", ids.anet, {cardEntry: "N"}).error]
            // a shipping gateway serves every organization: only an instance administrator starts or changes one (SEC-PSS-83)
            out.shippoByManager = start("shippingGateway", {
                connectionId: ids.shippo,
                description: "Spec Shippo",
                gatewayTypeEnumId: "ShGtwyShippo"
            })
            out.local = get("paymentGateway", ids.local)
            out.localTest = invoke(C + "test#Connection", {adapterKey: "paymentGateway", connectionKey: ids.local})
            out.tax = get("taxGateway", "LOCAL")
            out.taxNew = start("taxGateway", {connectionId: "SPEC_GWC_TAX", description: "Spec tax"})
            out.remoteUse = invoke(C + "find#ConnectionConsumers", {adapterKey: "remote", connectionKey: ids.anet})
            // the gateway's connection is not repointed as a plain remote, past the gateway's own validation
            out.asRemote = get("remote", ids.anet)
            out.asRemoteStore = store("remote", ids.anet, {sendUrl: "https://elsewhere.example.com/api"})
            out.asRemoteTest = invoke(C + "test#Connection", {adapterKey: "remote", connectionKey: ids.anet})
            out.asRemoteRequests = http.count()
            // the adapter itself is no service a user calls
            out.direct = invoke(G + "run#GatewayConnectionAdapter", {
                operation: "get",
                adapterKey: "paymentGateway",
                connectionKey: ids.anet
            })
        })
        admin(() => {
            out.shippo = start("shippingGateway", {
                connectionId: ids.shippo,
                description: "Spec Shippo",
                gatewayTypeEnumId: "ShGtwyShippo"
            })
            out.mode = store("shippingGateway", ids.shippo, {testMode: "N"})
        })
        out.modeByManager = as(users.manage, () => store("shippingGateway", ids.shippo, {testMode: "N"}))
        out.config = one(CONFIG, {paymentGatewayConfigId: ids.anet}).getMap()
        out.remote = one(REMOTE, {systemMessageRemoteId: ids.anet}).getMap()
        out.shippoRemote = one(REMOTE, {systemMessageRemoteId: ids.shippo})?.getMap()
        out.traceRemote = one(REMOTE, {systemMessageRemoteId: ids.trace})?.getMap()
        out.anetOptions = one("mantle.account.method.PaymentGatewayAuthorizeNet", {paymentGatewayConfigId: ids.anet})?.getMap()
        out.traceOptions = one("mantle.account.method.PaymentGatewayPayTrace", {paymentGatewayConfigId: ids.trace}).getMap()
        out.shipping = one("mantle.shipment.carrier.ShippingGatewayConfig", {shippingGatewayConfigId: ids.shippo}).getMap()
        out.none = as(users.none, () => get("paymentGateway", ids.local))
        context.out = out
    },
    then() {
        const out = context.out
        // Mantle's kinds are registered, each started only as one of its provider types
        const payment = out.kinds.adapterList.find(row => row.adapterKey === "paymentGateway")
        payment.creatable === true && payment.organizationBinding === true
        JSON.stringify(payment.typeOptions.map(row => row.value)) === JSON.stringify(["PgtAuthorizeNet", "PgtPayTrace"])
        out.kinds.connectionList.some(row => row.connectionKey === ids.local && row.adapterKey === "paymentGateway")
        out.testType.reasonCode === "UNSUPPORTED_TYPE"
        // the type's service names, never one that was entered; its connection saved disabled at the provider's address
        out.anet.applied === true
        out.config.authorizeServiceName === "mantle.ext.account.gateway.AuthorizeNetServices.authorize#Payment"
        out.config.systemMessageRemoteId === ids.anet
        // each connection is for its provider's webhook type only, PayTrace's for none (SEC-RTE-86)
        out.remote.systemMessageTypeId === "AuthorizeNetWebhook"
        out.shippoRemote.systemMessageTypeId === "ShippoWebhook"
        out.traceRemote.systemMessageTypeId == null
        out.anetOptions.validationMode === "none"
        out.credentials.applied === true
        out.read.secretList.find(row => row.name === "password").secretSet === true
        !JSON.stringify(out.read).includes(secret)
        out.read.state === "needsTest"
        out.read.fieldList.some(row => row.name === "publicClientKey")
        !out.read.fieldList.some(row => row.name === "merchantId" || row.name === "authorizeServiceName")
        // the test address is not production's; the live address without the key clears the key
        out.usage.reasonCode === "USAGE_MISMATCH"
        out.live.applied === true && out.live.secretCleared === true && out.live.enabled === false
        out.remote.sendUrl === "https://api.authorize.net/xml/v1/request.api"
        out.remote.password == null
        out.remote.disabled === "Y"
        out.unsent.passed === false
        !out.unsent.checkList.some(row => row.check === "Address")
        out.requests === 0
        // a gateway started here receives nothing by a secret: its connection takes a signed-in, authorized sender only
        out.remote.messageAuthEnumId === "SmatLogin"
        // typed options
        out.merchant.error.includes("digits")
        out.currency.error.includes("not a currency")
        out.options.applied === true
        out.traceOptions.merchantId === "123456" && out.traceOptions.currencyUomId === "USD"
        out.cardEntry.join() === ",N,,,mantle.ext.account.gateway.PayTraceServices.prepare#CardEntry,Y,"
        out.cardEntryLive.error.includes("cannot be turned on for a production instance yet")
        out.cardEntryOther[0] == null && out.cardEntryOther[1].includes("cannot be set")
        out.shippo.applied === true
        out.shipping.requestLabelsServiceName === "mantle.ext.shipment.ShippoServices.request#ShippingLabels"
        out.shipping.testMode === "Y"
        out.mode.reasonCode === "USAGE_MISMATCH"
        out.shippoByManager.reasonCode === "READ_ONLY"
        out.modeByManager.reasonCode === "READ_ONLY"
        // a local gateway has no connection: nothing to enter, nothing reached
        out.local.secretList.length === 0
        out.local.state === "ready"
        out.localTest.passed === true
        out.tax.connectionKey === "LOCAL"
        out.taxNew.reasonCode === "NOT_CREATABLE"
        out.remoteUse.consumerList.some(row => row.recordType === "PaymentGatewayConfig" && row.recordId === ids.anet)
        out.asRemote.state === "readOnly" && out.asRemote.readOnlyReason.includes("Spec Authorize.Net")
        out.asRemoteStore.reasonCode === "READ_ONLY" && out.asRemoteTest.reasonCode === "READ_ONLY"
        out.asRemoteRequests === 0
        !!out.direct.error
        out.none == null
    }
})

feature("a payment gateway is permitted for an organization by one dated service, and a binding in use is ended from now on", {
    when() {
        const out = {}
        const before = Date.now()
        admin(() => {
            out.stale = invoke(G + "store#PaymentGatewayOrganization", {
                organizationPartyId: org,
                paymentGatewayConfigId: ids.local,
                expectedRevision: "1"
            })
            out.permitted = bind(ids.local, {reason: "Spec: the organization takes cards"})
            out.detail = get("paymentGateway", ids.local)
            out.listed = invoke(C + "find#Connections", {adapterKey: "paymentGateway", organizationPartyId: org})
        })
        out.row = binding(ids.local).getMap()
        // a payment method of the organization takes payments through it
        ec.artifactExecution.disableAuthz()
        make(METHOD_ENTITY, {
            paymentMethodId: method,
            ownerPartyId: org,
            paymentMethodTypeEnumId: "PmtCreditCard",
            paymentGatewayConfigId: ids.local
        })
        admin(() => {
            out.past = bind(ids.local, {thruDate: before - 10 * 86400000})
            out.again = bind(ids.local, {isEnabled: true})
            out.later = bind(ids.local, {fromDate: before + 10 * 86400000})
            out.removed = bind(ids.local, {remove: true, reason: "Spec: the contract ended"})
            out.consumers = invoke(C + "find#ConnectionConsumers", {adapterKey: "paymentGateway", connectionKey: ids.local})
            // one not in use may end at any date after its start, and never before it
            out.other = bind(ids.other, {fromDate: before - 20 * 86400000, thruDate: before - 10 * 86400000})
            out.dates = bind(ids.other, {thruDate: before - 30 * 86400000})
            out.unbound = invoke(G + "store#PaymentGatewayOrganization", {
                organizationPartyId: org,
                paymentGatewayConfigId: ids.anet,
                remove: true
            })
        })
        out.removedRow = binding(ids.local)?.getMap()
        out.audit = Array.from(
            find("moqui.entity.EntityAuditLog", {
                changedEntityName: BINDING,
                pkPrimaryValue: org,
                pkSecondaryValue: ids.local
            }).list()
        ).map(row => row.getMap())
        // without the organization in scope, or without the permission, nothing is written
        out.outside = as(users.manage, () => bind(ids.other, {isEnabled: true}))
        out.none = as(users.none, () => bind(ids.other, {isEnabled: true}))
        out.otherRow = binding(ids.other).getMap()
        out.before = before
        context.out = out
    },
    then() {
        const out = context.out
        out.stale.reasonCode === "STALE_REVISION"
        out.permitted.applied === true && out.permitted.active === true
        out.row.disabled === "N" && Number(out.row.fromDate) >= out.before - 1000 && out.row.thruDate == null
        out.detail.organizationList.some(row => row.organizationPartyId === org && row.active === true)
        out.listed.connectionList.map(row => row.connectionKey).join() === ids.local
        // in use: an end in the past is an end now; enabled again it starts a new period; it cannot start later
        out.past.applied === true && out.past.endedProspectively === true
        Date.parse(out.past.thruDate) >= out.before - 1000
        out.again.applied === true && out.again.active === true && out.again.thruDate == null
        out.later.reasonCode === "IN_USE"
        out.removed.applied === true && out.removed.endedProspectively === true && out.removed.active === false
        out.removed.reason.includes("1 payment method")
        out.removedRow != null && Number(out.removedRow.thruDate) >= out.before - 1000
        out.consumers.consumerList.some(row => row.recordId === org && row.state === "attention")
        out.audit.some(row => row.changeReason === "Spec: the organization takes cards")
        out.audit.some(row => row.changedFieldName === "thruDate" && row.changeReason === "Spec: the contract ended")
        out.other.applied === true && out.other.active === false
        out.dates.reasonCode === "DATES_INVALID"
        out.unbound.reasonCode === "NOT_BOUND"
        out.outside.error.includes("is not available")
        out.none.error.includes("ADMIN_CONNECTION_MANAGE")
        out.otherRow.disabled === "N" && Number(out.otherRow.thruDate) < out.before
    }
})

feature("a payment gateway another organization uses is read, changed and tested only by an instance administrator (SEC-PSS-83)", {
    when() {
        const out = {}
        // the manager administers no organization; the local gateways are now permitted for the spec's organization, the
        // Authorize.Net one for none
        as(users.manage, () => {
            out.read = get("paymentGateway", ids.local)
            out.changed = store("paymentGateway", ids.local, {description: "Spec taken over"}, {expectedRevision: "x"})
            out.tested = invoke(C + "test#Connection", {adapterKey: "paymentGateway", connectionKey: ids.local})
            out.listed = invoke(C + "find#Connections", {adapterKey: "paymentGateway"}).connectionList.map(row => row.connectionKey)
            out.unbound = get("paymentGateway", ids.anet)
        })
        admin(() => {
            out.adminRead = get("paymentGateway", ids.local)
            out.adminListed = invoke(C + "find#Connections", {
                adapterKey: "paymentGateway",
                text: "Spec local gateway"
            }).connectionList.map(row => row.connectionKey)
        })
        out.description = one(CONFIG, {paymentGatewayConfigId: ids.local}).description
        context.out = out
    },
    then() {
        const out = context.out
        out.read == null
        out.changed.reasonCode === "RECORD_UNAVAILABLE"
        out.tested.reasonCode === "RECORD_UNAVAILABLE" && out.tested.passed === false
        !out.listed.includes(ids.local) && !out.listed.includes(ids.other)
        out.listed.includes(ids.anet)
        out.unbound.connectionKey === ids.anet
        out.description === "Spec local gateway"
        out.adminRead.connectionKey === ids.local
        out.adminListed.includes(ids.local)
    }
})

feature("a network printer is one organization's or shared, as an administrator of the organization says", {
    when() {
        const out = {}
        const printer = {networkPrinterId: "SPEC_GWC_PRINTER"}
        const set = parameters => invoke(G + "store#PrinterOrganization", Object.assign(
            {expectedRevision: String(Number(one("moqui.basic.print.NetworkPrinter", printer).lastUpdatedStamp))}, printer, parameters))
        ec.artifactExecution.disableAuthz()
        make("moqui.basic.print.NetworkPrinter", Object.assign({serverHost: "127.0.0.1", serverPort: 1}, printer))
        make("mantle.facility.Facility", {facilityId: "SPEC_GWC_FAC", facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: null})
        make("mantle.facility.FacilityPrinter", Object.assign({facilityId: "SPEC_GWC_FAC", printerPurposeEnumId: "PtpPackageLabel"}, printer))
        admin(() => { out.inUse = set({organizationPartyId: org}) })
        find("mantle.facility.FacilityPrinter", {facilityId: "SPEC_GWC_FAC"}).deleteAll()
        admin(() => {
            out.given = set({organizationPartyId: org, reason: "Spec: the shipping desk's"})
            out.stale = set({organizationPartyId: null, expectedRevision: "1"})
        })
        // the manager administers no organization
        as(users.manage, () => {
            out.taken = set({organizationPartyId: null})
            out.read = invoke(G + "get#PrinterOrganization", printer)
            out.stored = store("printer", printer.networkPrinterId, {description: "Spec moved"})
            out.tested = invoke(C + "test#Connection", {adapterKey: "printer", connectionKey: printer.networkPrinterId})
        })
        admin(() => {
            out.shared = set({organizationPartyId: null})
            out.adminStored = store("printer", printer.networkPrinterId, {description: "Spec desk"})
        })
        as(users.manage, () => {
            out.sharedRead = invoke(G + "get#PrinterOrganization", printer)
            out.sharedStored = store("printer", printer.networkPrinterId, {description: "Spec moved"})
            out.sharedTested = invoke(C + "test#Connection", {adapterKey: "printer", connectionKey: printer.networkPrinterId})
        })
        out.description = one("moqui.basic.print.NetworkPrinter", printer).description
        return out
    },
    then(out) {
        out.inUse.reasonCode === "IN_USE"
        out.given.applied === true && out.given.organizationName === "Spec gateway organization"
        out.stale.reasonCode === "STALE_REVISION"
        out.taken.error.includes("is not available")
        out.read.error.includes("is not available")
        out.shared.applied === true && out.shared.organizationPartyId == null
        out.sharedRead.networkPrinterId === "SPEC_GWC_PRINTER" && out.sharedRead.canChange === false
        out.stored.reasonCode === "READ_ONLY" && out.stored.reason.includes("administrator of the organization")
        out.tested.reasonCode === "READ_ONLY"
        // a shared one is every organization's: changed and tested by an administrator of all of them
        out.adminStored.applied === true
        out.sharedStored.reasonCode === "READ_ONLY" && out.sharedStored.reason.includes("administrator of all organizations")
        out.sharedTested.reasonCode === "READ_ONLY" && out.sharedTested.passed === false
        out.description === "Spec desk"
    }
})

// SEC-BOS-129: on a production instance the always-approve test gateway is permitted for no organization and Mantle's gateway
// dispatch sends it no operation, whatever binds it, unless mantle@allow-test-gateways is true; on this test instance both are
// answered
feature("a test payment gateway is bound to no organization and takes no payment on a production instance unless allowed", {
    when() {
        let paymentCount = 0
        const payment = () => {
            const paymentId = "SPEC_GWC_TEST_PAY_" + ++paymentCount
            make("mantle.account.payment.Payment", {
                paymentId,
                fromPartyId: "SPEC_GWC_ORG",
                toPartyId: "SPEC_GWC_ORG",
                paymentTypeEnumId: "PtInvoicePayment",
                paymentInstrumentEnumId: "PiCreditCard",
                paymentGatewayConfigId: "TEST_APPROVE",
                statusId: "PmntPromised",
                amount: "5",
                amountUomId: "USD"
            })
            return paymentId
        }
        const authorize = () => {
            const paymentId = payment()
            const out = invoke("mantle.account.PaymentServices.authorize#SinglePayment", {paymentId})
            return {error: out.error, statusId: one("mantle.account.payment.Payment", {paymentId}).statusId}
        }
        // the setting named false here, as Mantle's default: a component's test conf may allow test gateways for its walks
        const production = withConf("mantle@allow-test-gateways", "false", () =>
            withConf("instance@purpose", "production", () => ({
                bound: admin(() => bind("TEST_APPROVE", {reason: "Spec"})).error,
                authorize: authorize(),
                allowed: withConf("mantle@allow-test-gateways", "true", () => authorize())
            }))
        )
        const test = admin(() => bind("TEST_APPROVE", {reason: "Spec"}))
        return {production, test}
    },
    then({production, test}) {
        production.bound.includes("TEST_GATEWAY_PRODUCTION")
        production.authorize.error.includes("TEST_GATEWAY_PRODUCTION") && production.authorize.statusId == "PmntPromised"
        production.allowed.error == "" && production.allowed.statusId == "PmntAuthorized"
        test.error == "" && test.applied === true
    }
})

// SEC-BOS-129: Shop's hosted form, profile and setup services of a test gateway are offered on a production instance only
// when test gateways are allowed (StoreCheckout.js gatewayCapabilities asks TestGateways.js refusal)
feature("a test gateway's hosted form and profile services are offered to no checkout on a production instance unless allowed", {
    when() {
        const checkout = ec.resource.script("component://mr-mantle/service/mantle/product/StoreCheckout.js")
        const config = {paymentGatewayConfigId: "SPEC_GWC_HOSTED", paymentGatewayTypeEnumId: "PgtTest",
            authorizeServiceName: "mantle.account.PaymentTestServices.hostedPending#Payment"}
        const formConfig = Object.assign({}, config, {authorizeServiceName: "mantle.account.PaymentTestServices.hostedForm#Payment"})
        const offered = () => {
            const hosted = checkout.gatewayCapabilities.PgtTest(config)
            const form = checkout.gatewayCapabilities.PgtTest(formConfig)
            return {profile: hosted.hostedProfileService || null, setup: hosted.hostedSetupService || null,
                checkout: hosted.hostedCheckout, form: form.hostedFormService || null}
        }
        const production = withConf("mantle@allow-test-gateways", "false", () => withConf("instance@purpose", "production", () => ({
            refused: offered(),
            allowed: withConf("mantle@allow-test-gateways", "true", () => offered())
        })))
        return {production, test: offered()}
    },
    then({production, test}) {
        production.refused.profile == null && production.refused.setup == null && production.refused.form == null
        production.refused.checkout == false
        production.allowed.profile != null && production.allowed.form != null
        test.profile != null && test.setup != null && test.form != null && test.checkout == true
    }
})
