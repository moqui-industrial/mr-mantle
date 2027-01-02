// Mantle's connection adapters and the organizations a payment gateway is permitted for, mantle.account
// .GatewayConnectionServices (mr-boss plan/design-admin.md §8.1, Connections, ConnectionDetail, §14 "Connection adapter";
// impl-admin P11, F10). The payment, shipping and tax gateway configurations stay the native records their owners read
// (PaymentGatewayConfig with its type's options and its SystemMessageRemote, ShippingGatewayConfig with its remote,
// TaxGatewayConfig); the framework's org.moqui.admin.ConfigurationServices lists, reads, changes and tests them through
// run#GatewayConnectionAdapter, built with the framework's engine (ConfigurationConnections.js lib.engine), so the
// write-only secrets, the endpoint-change rule and the test mark are the same as every other kind's. Mantle adds its own
// validation:
// - a gateway is of a provider type registered here, whose service names are the type's: an administrator never enters
//   an executable name, and a gateway is started only as one of these types;
// - a gateway's address is one of its provider's on a production instance, and its usage code agrees with the address
//   (a sandbox address is test, the live one production);
// - the type's options are typed (a merchant id is digits, a currency is one, the windows are seconds within limits).
//
// store#PaymentGatewayOrganization is the one writer of PaymentGatewayOrganization (F10): which internal organization may
// use a payment gateway, from when, until when and whether it is enabled, at the revision read, with the reason in the
// audit log. A binding is never deleted: one that payment methods or stores of the organization still name is ended from
// now on at the earliest, so what they started keeps its gateway for reconciliation; a later renewal of a
// subscription is a new payment, which goes through it no more (ShopSubscriptions.js). Accounting (PaymentMethods) and
// Commerce (checkout) read the enabled, current rows as before and change no credential.
//
// Reading needs ADMIN_CONNECTION_VIEW, a change ADMIN_CONNECTION_MANAGE, and an organization is one the caller
// administers (Identity.js scope(): the organization filters of the authorization the call runs under): a payment gateway
// another organization uses is not read, changed or tested by anyone but an instance administrator, nor is a shipping or
// tax gateway changed (SEC-PSS-83). Stands without BOSS.
const lib = ec.resource.script("component://framework/service/org/moqui/admin/ConfigurationLib.js")
const connections = ec.resource.script("component://framework/service/org/moqui/admin/ConfigurationConnections.js").lib
const identityLib = () => ec.resource.script("component://mr-mantle/service/mantle/party/Identity.js")
const {find, one, rows, map, ms, iso, stamp, text, refused, plainText} = lib
const {oneWith} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {isEvery} = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const {patternText, numberText, hostOf, VIEW, MANAGE, REMOTE} = connections

const CONFIG = "mantle.account.method.PaymentGatewayConfig"
const BINDING = "mantle.account.method.PaymentGatewayOrganization"
const METHOD = "mantle.account.method.PaymentMethod"
const STORE = "mantle.product.store.ProductStore"
const RENEWAL_CARD = "mantle.product.subscription.StoreRenewalAndCard"
const STORE_GATEWAY = "mantle.product.store.ProductStorePaymentGateway"
const SHIPPING = "mantle.shipment.carrier.ShippingGatewayConfig"
const TAX = "mantle.other.tax.TaxGatewayConfig"
const production = () => text(ec.factory.getConfValue("instance@purpose")) === "production"
const {nowMillis: nowMs} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const current = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").active
const count = (entity, conditions) => Number(find(entity, conditions).count())
const enumName = enumId => (enumId ? one("moqui.basic.Enumeration", {enumId})?.description || enumId : "")
const organizationName = partyId =>
    one("mantle.party.Organization", {partyId})?.organizationName || one("mantle.party.Party", {partyId})?.pseudoId || partyId
const scopeIds = () => identityLib().scope().organizationIds
// An instance administrator (Identity.js scope().all) reads, changes and tests every gateway. Anyone else reads, changes and
// tests a payment gateway only when every organization it is permitted for, and every store that takes payments through it,
// is one they administer (one bound to none, a new one, is theirs to set up), and changes no shipping or tax gateway, which
// serve every organization (SEC-PSS-83).
const instanceAdmin = () => identityLib().scope().all === true
function paymentGatewayHidden(paymentGatewayConfigId) {
    const userScope = identityLib().scope()
    if (userScope.all) return null
    const scope = new Set(userScope.organizationIds)
    const organizations = rows(BINDING, {paymentGatewayConfigId}).map(row => row.organizationPartyId)
    for (const productStoreId of new Set(rows(STORE_GATEWAY, {paymentGatewayConfigId}).map(row => row.productStoreId)))
        organizations.push(one(STORE, {productStoreId})?.organizationPartyId || null)
    return organizations.every(partyId => partyId && scope.has(partyId))
        ? null
        : refused("RECORD_UNAVAILABLE", "This payment gateway is not available: another organization uses it")
}
const sharedGatewayReadOnly = what =>
    instanceAdmin() ? null : "A " + what + " gateway serves every organization: an instance administrator changes it"

// ===== the provider types =====
// Each type a gateway is started as: its services (the type's, never entered), the hosts of its provider with the usage
// code of each (T test, P production), the address it starts with and its options part.
const ext = "mantle.ext.account.gateway."
const paymentTypes = {
    PgtAuthorizeNet: {
        label: "Authorize.Net",
        services: {
            authorizeServiceName: ext + "AuthorizeNetServices.authorize#Payment",
            captureServiceName: ext + "AuthorizeNetServices.capture#Payment",
            releaseServiceName: ext + "AuthorizeNetServices.release#Payment",
            refundServiceName: ext + "AuthorizeNetServices.refund#Payment",
            detailsServiceName: ext + "AuthorizeNetServices.get#PaymentGatewayDetails",
            cardEntryServiceName: ext + "AuthorizeNetServices.prepare#CardEntry",
            cardFindServiceName: ext + "AuthorizeNetServices.find#EnteredCards",
            cardRemoveServiceName: ext + "AuthorizeNetServices.remove#EnteredCards"
        },
        hosts: {"apitest.authorize.net": "T", "api.authorize.net": "P"},
        address: "https://apitest.authorize.net/xml/v1/request.api",
        // the one message type its remote takes at /rest/sm (SEC-RTE-86)
        webhookType: "AuthorizeNetWebhook",
        optionsPart: "authorizeNet",
        options: {validationMode: "none", lookupGraceSeconds: 300},
        needs: "its API endpoint, API login id (the user) and transaction key (the password)",
        complete: remote => !!text(remote.sendUrl) && !!text(remote.username) && !!text(remote.password)
    },
    PgtPayTrace: {
        label: "PayTrace",
        services: {
            authorizeServiceName: ext + "PayTraceServices.authorize#Payment",
            captureServiceName: ext + "PayTraceServices.capture#Payment",
            releaseServiceName: ext + "PayTraceServices.release#Payment",
            refundServiceName: ext + "PayTraceServices.refund#Payment",
            detailsServiceName: ext + "PayTraceServices.get#PaymentGatewayDetails",
            // no cardEntryServiceName: an administrator turns new cards on at the connection (paymentDefinition cardEntry)
            cardStoreServiceName: ext + "PayTraceServices.store#EnteredCard",
            cardFindServiceName: ext + "PayTraceServices.find#EnteredCards"
        },
        hosts: {"api.sandbox.paytrace.com": "T", "api.paytrace.com": "P"},
        address: "https://api.sandbox.paytrace.com",
        optionsPart: "payTrace",
        options: {lookupGraceSeconds: 300, sendEnhancedData: "Y"},
        needs: "its API base address, API user and password",
        complete: remote => !!text(remote.sendUrl) && !!text(remote.username) && !!text(remote.password)
    }
}
const shippingTypes = {
    ShGtwyShippo: {
        label: "Shippo",
        services: Object.fromEntries(
            [
                ["getOrderRateServiceName", "get#OrderShippingRate"],
                ["getShippingRatesBulkName", "get#ShippingRatesBulk"],
                ["getRateServiceName", "get#ShippingRate"],
                ["requestLabelsServiceName", "request#ShippingLabels"],
                ["findLabelServiceName", "find#ShippingLabels"],
                ["refundLabelsServiceName", "refund#ShippingLabels"],
                ["trackLabelsServiceName", "track#ShippingLabels"],
                ["validateAddressServiceName", "validate#ShippingPostalAddress"]
            ].map(([field, name]) => [field, "mantle.ext.shipment.ShippoServices." + name])
        ),
        // one host for test and live: the token decides, and the gateway's own test mode says which it is
        hosts: {"api.goshippo.com": ""},
        // where its label files are (an answer's label_url, a presigned storage link; SEC-BAP-06)
        labelHosts: ["shippo-delivery.s3.amazonaws.com", "shippo-delivery-east.s3.amazonaws.com", "deliver.goshippo.com"],
        address: "https://api.goshippo.com",
        // the one message type its remote takes at /rest/sm (SEC-RTE-86)
        webhookType: "ShippoWebhook",
        needs: "its API base and API token (the password)",
        complete: remote => !!text(remote.sendUrl) && !!text(remote.password)
    }
}
// a gateway's registered type, by its own name only (a type of another name is none of them)
const typeOf = (types, typeEnumId) => (typeEnumId && Object.hasOwn(types, typeEnumId) ? types[typeEnumId] : null)
const typeOptions = types => Object.entries(types).map(([value, type]) => ({value, label: type.label}))

// A gateway's own validation of its connection as it would be saved (after): the provider's address on a production
// instance, and a usage code that agrees with the address.
function addressRefusal(type, remote) {
    if (!type || !remote || !text(remote.sendUrl)) return null
    const host = hostOf(remote.sendUrl)
    const hosts = Object.keys(type.hosts)
    if (!Object.hasOwn(type.hosts, host)) {
        if (production())
            return refused(
                "PROVIDER_ADDRESS",
                "The address of a " + type.label + " gateway is at " + hosts.join(" or ") + ", not " + (host || "there")
            )
        return null
    }
    const usage = type.hosts[host]
    if (usage && text(remote.usageCode) && text(remote.usageCode) !== usage)
        return refused(
            "USAGE_MISMATCH",
            host +
                " is " +
                type.label +
                "'s " +
                (usage === "T" ? "test" : "production") +
                " address: its usage is " +
                usage +
                ", not " +
                text(remote.usageCode)
        )
    return null
}
const usageField = entry =>
    entry.name === "usageCode"
        ? Object.assign({}, entry, {
              validate: value => patternText(value, "The usage", /^[TP]$/, "is T (test) or P (production)", 1),
              help: "T for the provider's test environment, P for production"
          })
        : entry
const newId = (values, what) => {
    const id = text(values.connectionId)
    if (!/^[A-Za-z][A-Za-z0-9_]{2,39}$/.test(id))
        throw new Error(what + " id is 3 to 40 letters, digits or underscores, starting with a letter")
    if (!plainText(values.description, "The name")) throw new Error("Give the gateway a name")
    return id
}

// The connection of a gateway started here: its provider's test address, and a login remote with no receiving account
// (receiveUserId), so /rest/sm takes no post on it (SEC-BAP-96). /rest/sm takes a message of any type from whoever proves a
// remote's secret, so the provider's webhooks wait for an instance administrator to set how they are verified (Tools), and
// the webhook key of a gateway that has one is not entered here.
const newRemote = (id, values, type) => ({
    systemMessageRemoteId: id,
    description: text(values.description),
    sendUrl: type.address,
    usageCode: "T",
    messageAuthEnumId: "SmatLogin",
    // the remote is for its provider's webhook type only (SEC-RTE-86); a provider with none (PayTrace) receives nothing here
    systemMessageTypeId: type.webhookType || null
})

// ===== payment gateways =====
const remoteShared = connections.remoteFields("remote", "Connection: ", true)
const seconds = (what, max) => value => numberText(value, what, 0, max)
const paymentDefinition = {
    adapterKey: "paymentGateway",
    // created in this order: the connection, the gateway that names it, the type's options
    parts: {
        remote: {entity: REMOTE, keyField: "systemMessageRemoteId"},
        main: {entity: CONFIG, keyField: "paymentGatewayConfigId"},
        authorizeNet: {entity: "mantle.account.method.PaymentGatewayAuthorizeNet", keyField: "paymentGatewayConfigId"},
        payTrace: {entity: "mantle.account.method.PaymentGatewayPayTrace", keyField: "paymentGatewayConfigId"}
    },
    statePart: "remote",
    locate: key => {
        const config = one(CONFIG, {paymentGatewayConfigId: key})
        const type = config?.paymentGatewayTypeEnumId
        return {
            main: key,
            remote: config?.systemMessageRemoteId || null,
            authorizeNet: type === "PgtAuthorizeNet" ? key : null,
            payTrace: type === "PgtPayTrace" ? key : null
        }
    },
    fields: [
        {name: "description", label: "Name", kind: "text"},
        {name: "typeName", label: "Provider", kind: "display", read: parts => enumName(parts.main.paymentGatewayTypeEnumId)}
    ]
        .concat(remoteShared.fields.map(usageField))
        .concat([
            {
                name: "publicClientKey",
                part: "authorizeNet",
                label: "Public client key",
                kind: "text",
                validate: value => patternText(value, "The public client key", /^[A-Za-z0-9]{1,255}$/, "is letters and digits"),
                help: "Public: the browser gets it for Accept.js"
            },
            {
                name: "validationMode",
                part: "authorizeNet",
                label: "Card validation",
                kind: "choice",
                options: () => ["none", "testMode", "liveMode"].map(value => ({value, label: value}))
            },
            {
                name: "duplicateWindow",
                part: "authorizeNet",
                label: "Duplicate window (seconds)",
                kind: "number",
                validate: seconds("The duplicate window", 28800)
            },
            {
                name: "anetLookupGraceSeconds",
                column: "lookupGraceSeconds",
                part: "authorizeNet",
                label: "Lookup grace (seconds)",
                kind: "number",
                validate: seconds("The lookup grace", 86400)
            },
            {
                name: "merchantId",
                part: "payTrace",
                label: "Merchant id",
                kind: "text",
                retest: true,
                validate: value => patternText(value, "The merchant id", /^\d{1,20}$/, "is digits", 20)
            },
            {
                name: "integratorId",
                part: "payTrace",
                label: "Integrator id",
                kind: "text",
                validate: value =>
                    patternText(value, "The integrator id", /^[A-Za-z0-9]{1,12}$/, "is up to 12 letters or digits", 12)
            },
            {
                name: "currencyUomId",
                part: "payTrace",
                label: "Account currency",
                kind: "text",
                validate: value => {
                    const found = text(value)
                    if (found && !oneWith("moqui.basic.Uom", {uomId: found}, {uomTypeEnumId: "UT_CURRENCY_MEASURE"}))
                        throw new Error(found + " is not a currency")
                    return found
                }
            },
            {
                name: "payTraceLookupGraceSeconds",
                column: "lookupGraceSeconds",
                part: "payTrace",
                label: "Lookup grace (seconds)",
                kind: "number",
                validate: seconds("The lookup grace", 86400)
            },
            {
                name: "cardEntry",
                column: "cardEntryServiceName",
                label: "Staff add customers' new cards",
                kind: "choice",
                only: parts => parts.main.paymentGatewayTypeEnumId === "PgtPayTrace",
                read: parts => (parts.main.cardEntryServiceName ? "Y" : "N"),
                options: () => [
                    {value: "N", label: ec.l10n.localize("Off")},
                    {value: "Y", label: ec.l10n.localize("On")}
                ],
                // the one service it stands for, never a name that was entered
                validate: value => {
                    if (text(value) !== "Y") return ""
                    if (production())
                        throw new Error(
                            "New cards by PayTrace cannot be turned on for a production instance yet: its script would run at BOSS's own address"
                        )
                    return ext + "PayTraceServices.prepare#CardEntry"
                },
                help:
                    "For tests with a sandbox account only; a production instance refuses it. PayTrace's script runs at BOSS's own " +
                    "address, so it could change what BOSS keeps in the browser and act as the user. Leave it off until PayTrace's " +
                    "fields have a page at an address of their own. It was not checked against PayTrace's live service either"
            },
            {name: "sendEnhancedData", part: "payTrace", label: "Send level 2/3 data", kind: "flag"},
            {
                name: "commodityCode",
                part: "payTrace",
                label: "Default commodity code",
                kind: "text",
                validate: value =>
                    patternText(value, "The commodity code", /^[A-Za-z0-9-]{3,20}$/, "is 3 to 20 letters, digits or dashes", 20)
            },
            {
                name: "defaultUnitOfMeasure",
                part: "payTrace",
                label: "Default unit of measure",
                kind: "text",
                validate: value =>
                    patternText(value, "The unit of measure", /^[A-Za-z0-9]{1,12}$/, "is 1 to 12 letters or digits", 12)
            },
            {
                name: "customerLabelPrefix",
                part: "payTrace",
                label: "Customer label prefix",
                kind: "text",
                validate: value =>
                    patternText(
                        value,
                        "The label prefix",
                        /^[A-Za-z0-9_-]{1,20}$/,
                        "is up to 20 letters, digits, dashes or underscores",
                        20
                    )
            }
        ]),
    secrets: remoteShared.secrets,
    name: parts => parts.main.description || parts.main.paymentGatewayConfigId,
    providerName: parts =>
        typeOf(paymentTypes, parts.main.paymentGatewayTypeEnumId)?.label ||
        enumName(parts.main.paymentGatewayTypeEnumId) ||
        "Payment gateway",
    summary: parts => (parts.remote ? hostOf(parts.remote.sendUrl) : "Local, no connection"),
    hidden: parts => paymentGatewayHidden(parts.main.paymentGatewayConfigId),
    listKeys: p => {
        const keys = Array.from(
            find(CONFIG).selectField("paymentGatewayConfigId").orderBy("paymentGatewayConfigId").limit(500).list()
        ).map(row => String(row.paymentGatewayConfigId))
        const organizationPartyId = text(p.organizationPartyId)
        if (!organizationPartyId) return keys
        if (!scopeIds().includes(organizationPartyId)) return []
        const bound = new Set(rows(BINDING, {organizationPartyId}).map(row => row.paymentGatewayConfigId))
        return keys.filter(key => bound.has(key))
    },
    readOnly: parts => connections.remoteReadOnly(parts.remote),
    incomplete: parts => {
        const type = typeOf(paymentTypes, parts.main.paymentGatewayTypeEnumId)
        if (!parts.remote) return type ? "The gateway has no connection: an instance administrator gives it one in Tools" : null
        if (type && !type.complete(parts.remote)) return "The gateway needs " + type.needs
        if (
            type &&
            parts.payTrace &&
            (!/^\d+$/.test(text(parts.payTrace.merchantId)) ||
                !text(parts.payTrace.integratorId) ||
                !text(parts.payTrace.currencyUomId))
        )
            return "The gateway needs its PayTrace merchant id, integrator id and account currency"
        return type ? null : connections.remoteIncomplete(parts.remote)
    },
    check: after => addressRefusal(typeOf(paymentTypes, after.main.paymentGatewayTypeEnumId), after.remote),
    test: (parts, context) =>
        parts.remote
            ? connections.remoteTest(parts.remote, context)
            : [{check: "Gateway", ok: true, text: "A local gateway with no connection: nothing is reached"}],
    newParts: values => {
        const typeEnumId = text(values.gatewayTypeEnumId)
        if (!Object.hasOwn(paymentTypes, typeEnumId))
            return refused(
                "UNSUPPORTED_TYPE",
                "A payment gateway is started as " +
                    typeOptions(paymentTypes)
                        .map(row => row.label)
                        .join(" or ")
            )
        const type = paymentTypes[typeEnumId]
        const id = newId(values, "A gateway's")
        return {
            connectionKey: id,
            parts: {
                remote: newRemote(id, values, type),
                main: Object.assign(
                    {paymentGatewayConfigId: id, paymentGatewayTypeEnumId: typeEnumId, systemMessageRemoteId: id},
                    type.services
                ),
                authorizeNet:
                    type.optionsPart === "authorizeNet" ? Object.assign({paymentGatewayConfigId: id}, type.options) : null,
                payTrace: type.optionsPart === "payTrace" ? Object.assign({paymentGatewayConfigId: id}, type.options) : null
            }
        }
    },
    listExtra: (parts, key) => {
        const scope = new Set(scopeIds())
        const names = rows(BINDING, {paymentGatewayConfigId: key})
            .filter(row => scope.has(row.organizationPartyId) && row.disabled !== "Y" && current(row))
            .map(row => organizationName(row.organizationPartyId))
            .sort()
        return {organizationText: names.join(", ")}
    },
    extra: (parts, key) => {
        const scope = scopeIds()
        const bindings = rows(BINDING, {paymentGatewayConfigId: key}).map(map)
        const organizationList = bindings
            .filter(row => scope.includes(row.organizationPartyId))
            .map(row => Object.assign(bindingRow(row), usage(row.organizationPartyId, key)))
            .sort((a, b) => a.organizationName.localeCompare(b.organizationName))
        const bound = new Set(bindings.map(row => row.organizationPartyId))
        return {
            typeEnumId: parts.main.paymentGatewayTypeEnumId || "",
            remoteId: parts.remote ? parts.remote.systemMessageRemoteId : "",
            organizationList,
            // the count of the bindings of organizations the caller does not administer, never their names
            otherOrganizationCount: bindings.length - organizationList.length,
            organizationOptions: scope
                .filter(partyId => !bound.has(partyId))
                .map(partyId => ({value: partyId, label: organizationName(partyId)}))
                .sort((a, b) => a.label.localeCompare(b.label))
        }
    },
    consumers: (parts, key) => {
        const found = []
        const scope = new Set(scopeIds())
        for (const row of rows(BINDING, {paymentGatewayConfigId: key}).filter(row => scope.has(row.organizationPartyId))) {
            const used = usage(row.organizationPartyId, key)
            const active = row.disabled !== "Y" && current(row)
            found.push({
                ownerName: "Accounting",
                recordType: "PaymentGatewayOrganization",
                recordId: row.organizationPartyId,
                recordName: organizationName(row.organizationPartyId),
                use:
                    used.paymentMethodCount +
                    (used.paymentMethodCount === 1 ? " payment method" : " payment methods") +
                    " of the organization take payments through it",
                state: active ? "ok" : used.paymentMethodCount ? "attention" : "ended"
            })
        }
        const stores = rows(STORE_GATEWAY, {paymentGatewayConfigId: key})
        for (const storeId of Array.from(new Set(stores.map(row => row.productStoreId)))) {
            const store = one(STORE, {productStoreId: storeId})
            if (!store || !scope.has(store.organizationPartyId)) continue
            found.push({
                ownerName: "Commerce",
                recordType: "ProductStore",
                recordId: storeId,
                recordName: store.storeName || storeId,
                use: "The store's checkout takes payments through it",
                state: "ok"
            })
        }
        return found
    }
}
// How an organization uses a payment gateway now: its payment methods and its stores' checkouts that name it.
function usage(organizationPartyId, paymentGatewayConfigId) {
    const storeIds = new Set(rows(STORE, {organizationPartyId}).map(row => row.productStoreId))
    return {
        paymentMethodCount: count(METHOD, {ownerPartyId: organizationPartyId, paymentGatewayConfigId}),
        storeCount: new Set(
            rows(STORE_GATEWAY, {paymentGatewayConfigId})
                .filter(row => storeIds.has(row.productStoreId))
                .map(row => row.productStoreId)
        ).size
    }
}
const bindingRow = row => ({
    organizationPartyId: row.organizationPartyId,
    organizationName: organizationName(row.organizationPartyId),
    fromDate: iso(row.fromDate),
    thruDate: iso(row.thruDate),
    isEnabled: row.disabled !== "Y",
    active: row.disabled !== "Y" && current(row),
    stateText:
        row.disabled === "Y"
            ? "Not enabled"
            : current(row)
              ? "Permitted"
              : (ms(row.fromDate) ?? 0) > nowMs()
                ? "Permitted from a later date"
                : "Ended",
    revision: stamp(row)
})

// ===== shipping and tax gateways =====
const shippingRemote = connections.remoteFields("remote", "Connection: ", true)
const shippingDefinition = {
    adapterKey: "shippingGateway",
    parts: {
        remote: {entity: REMOTE, keyField: "systemMessageRemoteId"},
        main: {entity: SHIPPING, keyField: "shippingGatewayConfigId"}
    },
    statePart: "remote",
    locate: key => ({main: key, remote: one(SHIPPING, {shippingGatewayConfigId: key})?.systemMessageRemoteId || null}),
    fields: [
        {name: "description", label: "Name", kind: "text"},
        {name: "typeName", label: "Provider", kind: "display", read: parts => enumName(parts.main.shippingGatewayTypeEnumId)},
        {name: "testMode", label: "Test mode", kind: "flag", retest: true, help: "A test gateway's labels are not bought"}
    ].concat(shippingRemote.fields.map(usageField)),
    secrets: shippingRemote.secrets,
    name: parts => parts.main.description || parts.main.shippingGatewayConfigId,
    providerName: parts =>
        typeOf(shippingTypes, parts.main.shippingGatewayTypeEnumId)?.label ||
        enumName(parts.main.shippingGatewayTypeEnumId) ||
        "Shipping gateway",
    summary: parts => (parts.remote ? hostOf(parts.remote.sendUrl) : "Local, no connection"),
    listKeys: p =>
        text(p.organizationPartyId)
            ? []
            : Array.from(
                  find(SHIPPING).selectField("shippingGatewayConfigId").orderBy("shippingGatewayConfigId").limit(500).list()
              ).map(row => String(row.shippingGatewayConfigId)),
    readOnly: parts => sharedGatewayReadOnly("shipping") || connections.remoteReadOnly(parts.remote),
    incomplete: parts => {
        const type = typeOf(shippingTypes, parts.main.shippingGatewayTypeEnumId)
        if (!parts.remote) return type ? "The gateway has no connection: an instance administrator gives it one in Tools" : null
        if (type && !type.complete(parts.remote)) return "The gateway needs " + type.needs
        return type ? null : connections.remoteIncomplete(parts.remote)
    },
    check: after => {
        const refusal = addressRefusal(typeOf(shippingTypes, after.main.shippingGatewayTypeEnumId), after.remote)
        if (refusal) return refusal
        // a test gateway and a production usage code disagree, as a live gateway and a test one do
        const usageCode = text(after.remote?.usageCode)
        if (usageCode && (after.main.testMode === "Y") !== (usageCode === "T"))
            return refused("USAGE_MISMATCH", "Test mode and the usage disagree: a test gateway's usage is T, a live one's P")
        return null
    },
    test: (parts, context) =>
        parts.remote
            ? connections.remoteTest(parts.remote, context)
            : [{check: "Gateway", ok: true, text: "A local gateway with no connection: nothing is reached"}],
    newParts: values => {
        if (!instanceAdmin()) return refused("READ_ONLY", sharedGatewayReadOnly("shipping"))
        const typeEnumId = text(values.gatewayTypeEnumId)
        if (!Object.hasOwn(shippingTypes, typeEnumId))
            return refused(
                "UNSUPPORTED_TYPE",
                "A shipping gateway is started as " +
                    typeOptions(shippingTypes)
                        .map(row => row.label)
                        .join(" or ")
            )
        const type = shippingTypes[typeEnumId]
        const id = newId(values, "A gateway's")
        return {
            connectionKey: id,
            parts: {
                remote: newRemote(id, values, type),
                main: Object.assign(
                    {
                        shippingGatewayConfigId: id,
                        shippingGatewayTypeEnumId: typeEnumId,
                        systemMessageRemoteId: id,
                        testMode: "Y"
                    },
                    type.services
                )
            }
        }
    },
    extra: parts => ({
        typeEnumId: parts.main.shippingGatewayTypeEnumId || "",
        remoteId: parts.remote ? parts.remote.systemMessageRemoteId : ""
    }),
    consumers: (parts, key) => {
        const scope = new Set(scopeIds())
        const found = []
        const storeIds = Array.from(
            new Set(
                rows("mantle.product.store.ProductStoreShippingGateway", {shippingGatewayConfigId: key}).map(
                    row => row.productStoreId
                )
            )
        )
        for (const storeId of storeIds) {
            const store = one(STORE, {productStoreId: storeId})
            if (!store || !scope.has(store.organizationPartyId)) continue
            found.push({
                ownerName: "Commerce",
                recordType: "ProductStore",
                recordId: storeId,
                recordName: store.storeName || storeId,
                use: "The store's carriers are rated and labeled through it",
                state: "ok"
            })
        }
        const carriers = count("mantle.shipment.carrier.ShippingGatewayCarrier", {shippingGatewayConfigId: key})
        found.push({
            ownerName: "Warehouse",
            recordType: "ShippingGatewayCarrier",
            recordId: null,
            recordName: carriers + (carriers === 1 ? " carrier" : " carriers"),
            use: "Carriers bound to this gateway",
            state: "ok"
        })
        return found
    }
}
const taxDefinition = {
    adapterKey: "taxGateway",
    parts: {main: {entity: TAX, keyField: "taxGatewayConfigId"}},
    // a tax gateway has no connection of its own here: the local one calculates in place
    statePart: null,
    fields: [
        {name: "description", label: "Name", kind: "text"},
        {name: "typeName", label: "Provider", kind: "display", read: parts => enumName(parts.main.taxGatewayTypeEnumId)}
    ],
    secrets: [],
    name: parts => parts.main.description || parts.main.taxGatewayConfigId,
    providerName: parts => enumName(parts.main.taxGatewayTypeEnumId) || "Tax gateway",
    summary: () => "Local, no connection",
    listKeys: p =>
        text(p.organizationPartyId)
            ? []
            : Array.from(find(TAX).selectField("taxGatewayConfigId").orderBy("taxGatewayConfigId").limit(500).list()).map(row =>
                  String(row.taxGatewayConfigId)
              ),
    readOnly: () => sharedGatewayReadOnly("tax"),
    incomplete: parts =>
        text(parts.main.calculateServiceName)
            ? null
            : "The gateway has no calculation: an instance administrator sets it in Tools",
    test: () => [{check: "Gateway", ok: true, text: "A gateway with no connection: nothing is reached"}],
    extra: parts => ({typeEnumId: parts.main.taxGatewayTypeEnumId || "", remoteId: ""}),
    consumers: (parts, key) => {
        const scope = new Set(scopeIds())
        const found = rows(STORE, {taxGatewayConfigId: key})
            .filter(store => scope.has(store.organizationPartyId))
            .map(store => ({
                ownerName: "Commerce",
                recordType: "ProductStore",
                recordId: store.productStoreId,
                recordName: store.storeName || store.productStoreId,
                use: "The store's sales tax is calculated through it",
                state: "ok"
            }))
        // the organizations whose accounting policy in effect names it (AccountingPolicy, R42)
        for (const row of rows("mantle.ledger.config.AccountingPolicy", {taxGatewayConfigId: key}).filter(
            row => scope.has(row.organizationPartyId) && current(row)
        ))
            found.push({
                ownerName: "Accounting",
                recordType: "AccountingPolicy",
                recordId: row.organizationPartyId,
                recordName: organizationName(row.organizationPartyId),
                use: "The organization's invoices without a store are taxed through it",
                state: "ok"
            })
        return found
    }
}
const engines = {
    paymentGateway: connections.engine(paymentDefinition),
    shippingGateway: connections.engine(shippingDefinition),
    taxGateway: connections.engine(taxDefinition)
}
const kindOptions = {paymentGateway: paymentTypes, shippingGateway: shippingTypes, taxGateway: {}}

// run#GatewayConnectionAdapter: one operation of a gateway kind, for org.moqui.admin.ConfigurationServices.
function runGatewayConnectionAdapter(p) {
    lib.requireView(VIEW, MANAGE)
    const adapterKey = text(p.adapterKey)
    if (!Object.hasOwn(engines, adapterKey)) throw new Error("No gateway kind " + adapterKey)
    const result = engines[adapterKey].run(text(p.operation), p)
    // the provider types a gateway of the kind is started as, for the form that starts one
    if (text(p.operation) === "list") result.typeOptions = typeOptions(kindOptions[adapterKey])
    return {result}
}

// ===== store#PaymentGatewayOrganization =====
function dateMs(value, what) {
    if (value === undefined || value === null || value === "") return null
    const found = ms(value)
    if (found === null || Number.isNaN(found)) throw new Error(what + " is not a date")
    return found
}
function storePaymentGatewayOrganization(p) {
    lib.requireManage(MANAGE)
    const reason = lib.reasonText(p)
    const organizationPartyId = text(p.organizationPartyId)
    const paymentGatewayConfigId = text(p.paymentGatewayConfigId)
    // an organization the caller does not administer and one that is not internal are refused alike
    if (
        !organizationPartyId ||
        !scopeIds().includes(organizationPartyId) ||
        !one("mantle.party.PartyRole", {partyId: organizationPartyId, roleTypeId: "OrgInternal"})
    )
        throw new Error("Organization " + organizationPartyId + " is not available")
    // held until the end, so of two administrators who permit a gateway nobody uses yet, the second finds it used
    const config = paymentGatewayConfigId ? find(CONFIG, {paymentGatewayConfigId}).forNoKeyUpdate(true).one() : null
    if (!config) throw new Error("Payment gateway " + paymentGatewayConfigId + " is not available")
    // SEC-BOS-129: a test gateway (PgtTest, which approves without a charge) is permitted for no organization on a production
    // instance unless the operator allows them (TestGateways.js); its operations are refused there too, whatever binds it
    const testRefusal = ec.resource.script("component://mr-mantle/service/mantle/account/TestGateways.js").refusal(config)
    if (testRefusal && !(p.remove === true || p.remove === "true" || p.remove === "Y")) throw new Error(testRefusal)
    const key = {organizationPartyId, paymentGatewayConfigId}
    const storedRow = find(BINDING, key).forUpdate(true).one()
    const stored = storedRow ? map(storedRow) : null
    const revision = stamp(stored)
    const used = usage(organizationPartyId, paymentGatewayConfigId)
    const out = extra => Object.assign({organizationPartyId, paymentGatewayConfigId}, used, extra)
    if (text(p.expectedRevision) !== revision)
        return refused(
            "STALE_REVISION",
            stored
                ? "The binding was changed since it was read; read it again and repeat the change"
                : "The binding was removed since it was read",
            out({revision})
        )
    const now = nowMs()
    const given = name => p[name] !== undefined && p[name] !== null && p[name] !== ""
    const {yes} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
    const ended = !!stored && ms(stored.thruDate) !== null && ms(stored.thruDate) <= now
    const disabled = given("isEnabled") ? (yes(p.isEnabled) ? "N" : "Y") : stored?.disabled === "Y" ? "Y" : "N"
    // a binding that had ended and is enabled again starts a new period now: its earlier one is in the audit log
    const reopened = ended && disabled === "N" && yes(p.isEnabled) && !yes(p.remove) && !given("thruDate")
    let fromDate = given("fromDate") ? dateMs(p.fromDate, "The from date") : stored && !reopened ? ms(stored.fromDate) : now
    let thruDate = given("thruDate") ? dateMs(p.thruDate, "The thru date") : stored && !reopened ? ms(stored.thruDate) : null
    const inUse = used.paymentMethodCount > 0 || used.storeCount > 0
    let endedProspectively = false
    if (yes(p.remove)) {
        if (!stored) return refused("NOT_BOUND", "The gateway is not permitted for this organization", out({revision}))
        // never deleted: ended from now on, so a payment started through it keeps its gateway for reconciliation
        thruDate = Math.min(thruDate ?? Infinity, now)
        if (ms(stored.thruDate) !== null && ms(stored.thruDate) <= now) thruDate = ms(stored.thruDate)
        endedProspectively = inUse
    }
    // a binding in use is not ended in the past: methods and stores that name it used it until now
    const wasActive = !!stored && stored.disabled !== "Y" && current(stored, now)
    if (inUse && wasActive && thruDate !== null && thruDate < now) {
        thruDate = now
        endedProspectively = true
    }
    if (inUse && wasActive && fromDate !== null && fromDate > now && !yes(p.remove))
        return refused(
            "IN_USE",
            "Payment methods or stores of the organization use the gateway now: it cannot start at a later date",
            out({revision})
        )
    if (thruDate !== null && fromDate !== null && thruDate < fromDate) {
        if (yes(p.remove)) fromDate = thruDate
        else return refused("DATES_INVALID", "The binding ends before it starts", out({revision}))
    }
    // a permission that opens the gateway to the organization (a new one, or one that ended or was off) is for a gateway the
    // caller may read and change (paymentGatewayHidden); one in use is ended, turned off or dated by its own organization
    if (!wasActive && disabled !== "Y" && (thruDate === null || thruDate > now)) {
        const hidden = paymentGatewayHidden(paymentGatewayConfigId)
        if (hidden) return Object.assign(out({revision}), hidden)
    }
    const fields = {fromDate, thruDate, disabled}
    const changed =
        !stored ||
        ["fromDate", "thruDate"].some(name => ms(stored[name]) !== fields[name]) ||
        (stored.disabled === "Y" ? "Y" : "N") !== disabled
    if (changed) {
        lib.auditReason(reason, ["fromDate", "thruDate", "disabled", "organizationPartyId", "paymentGatewayConfigId"])
        lib.write(BINDING, Object.assign({}, key, fields), !stored)
        // the entity audit-logs a change of a value, not the first row nor a value where there was none (an end date
        // set): those are recorded here
        if (!stored)
            lib.auditRow(
                BINDING,
                "disabled",
                organizationPartyId,
                paymentGatewayConfigId,
                null,
                disabled + " from " + iso(fromDate) + (thruDate ? " until " + iso(thruDate) : ""),
                reason
            )
        else
            for (const name of ["fromDate", "thruDate", "disabled"])
                if (
                    (stored[name] === null || stored[name] === undefined) &&
                    fields[name] !== null &&
                    (name !== "disabled" || disabled === "Y")
                )
                    lib.auditRow(
                        BINDING,
                        name,
                        organizationPartyId,
                        paymentGatewayConfigId,
                        null,
                        name === "disabled" ? disabled : iso(fields[name]),
                        reason
                    )
    }
    const after = map(one(BINDING, key))
    const active = after.disabled !== "Y" && current(after, now + 1)
    const stillNamed = inUse && !active
    return out({
        applied: true,
        reasonCode: null,
        reason: stillNamed
            ? used.paymentMethodCount +
              (used.paymentMethodCount === 1 ? " payment method and " : " payment methods and ") +
              used.storeCount +
              (used.storeCount === 1 ? " store" : " stores") +
              " of the organization still name this gateway: they keep it for what they started and take nothing new through it, a subscription's renewal among that, until Accounting and Commerce choose another"
            : null,
        revision: stamp(after),
        fromDate: iso(after.fromDate),
        thruDate: iso(after.thruDate),
        isEnabled: after.disabled !== "Y",
        active,
        endedProspectively,
        // no job charges these: the customer tries again, or staff retry each (ShopSubscriptions.js waitForCustomer)
        waitingRenewalCount:
            active && !wasActive
                ? count(RENEWAL_CARD, {organizationPartyId, statusId: "SrsActionRequired", paymentGatewayConfigId})
                : null
    })
}

// ===== where a framework connection is used by Mantle's records =====
// find#RemoteConsumers: the gateways whose connection a remote is (each owns it: the framework's remote kind then reads it
// only, and it is changed as the gateway's connection) and the store integration it binds.
function findRemoteConsumers(p) {
    lib.requireView(VIEW, MANAGE)
    const systemMessageRemoteId = text(p.connectionKey)
    const found = []
    for (const row of rows(CONFIG, {systemMessageRemoteId})) {
        // one that the gateway's own page keeps from the caller is said with no id and no name of its own
        const hidden = !!paymentGatewayHidden(row.paymentGatewayConfigId)
        found.push({
            ownerName: "Payment gateways",
            recordType: "PaymentGatewayConfig",
            recordId: hidden ? null : row.paymentGatewayConfigId,
            recordName: hidden
                ? ec.l10n.localize("A gateway of an organization you do not administer")
                : row.description || row.paymentGatewayConfigId,
            use: "The gateway's connection",
            state: "ok",
            // the remote is changed through the gateway, so the gateway's rules (its provider's addresses) hold on every path
            ownsConnection: true
        })
    }
    for (const row of rows(SHIPPING, {systemMessageRemoteId}))
        found.push({
            ownerName: "Shipping gateways",
            recordType: "ShippingGatewayConfig",
            recordId: row.shippingGatewayConfigId,
            recordName: row.description || row.shippingGatewayConfigId,
            use: "The gateway's connection",
            state: "ok",
            // the remote is changed through the gateway, so the gateway's rules (its provider's addresses) hold on every path
            ownsConnection: true
        })
    const remote = one(REMOTE, {systemMessageRemoteId})
    const store = remote?.productStoreId ? one(STORE, {productStoreId: remote.productStoreId}) : null
    if (store && scopeIds().includes(store.organizationPartyId))
        found.push({
            ownerName: "Commerce",
            recordType: "ProductStore",
            recordId: store.productStoreId,
            recordName: store.storeName || store.productStoreId,
            use: "The store's integration",
            state: "ok"
        })
    return {consumerList: found}
}
// check#LabelUrl (SEC-BAP-06): why the server does not fetch the label or document file at `url` (a route segment's
// labelUrl, returnLabelUrl or invoice URL, which a carrier's answer or a screen's user wrote), or null: an https URL only,
// and on a production instance one of a registered carrier's label hosts only, so the URL never reaches another server.
function checkLabelUrl(p) {
    const url = text(p.url)
    if (!/^https:\/\//i.test(url)) return {refusal: "the label URL is not an https URL"}
    // SEC-BAP-118: no user info, backslash or escape in the authority, where this host reading and the client's URL
    // parser could differ (a client ends an https authority at a backslash, so a.example, not the carrier after the "@")
    if (/[\\@%]/.test(url.slice(8).split(/[\/?#]/)[0]))
        return {refusal: "the label URL's host part holds user info, a backslash or an escape"}
    if (!production()) return {refusal: null}
    const host = hostOf(url)
    const hosts = Object.values(shippingTypes).flatMap(type => type.labelHosts || [])
    return {
        refusal: hosts.includes(host)
            ? null
            : "a label is fetched only from a carrier's label host (" + hosts.join(", ") + "), not " + (host || "there")
    }
}

// find#PrinterConsumers: the facilities that print a kind of document on a printer, those of the caller's organizations; and, when
// the printer is not the caller's to change or test, who does that (ownsConnection).
function findPrinterConsumers(p) {
    lib.requireView(VIEW, MANAGE)
    const networkPrinterId = text(p.connectionKey)
    const scope = new Set(scopeIds())
    const found = []
    let others = 0
    for (const row of rows("mantle.facility.FacilityPrinter", {networkPrinterId})) {
        const facility = one("mantle.facility.Facility", {facilityId: row.facilityId})
        if (!facility || !scope.has(facility.ownerPartyId)) {
            others += 1
            continue
        }
        found.push({
            ownerName: "Warehouse",
            recordType: "Facility",
            recordId: row.facilityId,
            recordName: facility.facilityName || row.facilityId,
            use: "Prints " + (enumName(row.printerPurposeEnumId) || "documents").toLowerCase(),
            state: row.thruDate && ms(row.thruDate) <= nowMs() ? "ended" : "ok"
        })
    }
    // whose the printer's connection is, when it is not the caller's to change or test (the framework's printer connection reads it)
    const printer = one(PRINTER, {networkPrinterId})
    const keeper = !printer
        ? null
        : ownerOf(printer)
          ? scope.has(ownerOf(printer)) || instanceAdmin()
              ? null
              : "An administrator of the organization that has it"
          : administersAll()
            ? null
            : "An administrator of all organizations"
    if (keeper)
        found.push({
            ownerName: "Admin",
            recordType: "Organization",
            recordId: null,
            recordName: keeper,
            use: ownerOf(printer) ? "Changes and tests this printer" : "Changes and tests this printer, which all organizations share",
            state: "ok",
            ownsConnection: true
        })
    if (others)
        found.push({
            ownerName: "Warehouse",
            recordType: "Facility",
            recordId: null,
            recordName: others + (others === 1 ? " other facility binding" : " other facility bindings"),
            use: "Of organizations you do not administer",
            state: "ok"
        })
    return {consumerList: found}
}

// ===== the organization of a network printer =====
// get#PrinterOrganization and store#PrinterOrganization (NetworkPrinter.ownerPartyId): the organization a printer is for, one the
// caller administers, or none, shared by all of them. A printer of an organization the caller does not administer is theirs
// neither to read nor to take, and one that facilities of another organization print on now stays shared until those
// bindings end (IN_USE). A shared printer is given to an organization, changed and tested by an administrator who is limited to
// none of several (administersAll); one that a limited administrator adds is their organization's from the start (newPrinterOwner).
const PRINTER = "moqui.basic.print.NetworkPrinter"
const ownerOf = printer => (printer?.ownerPartyId && printer.ownerPartyId !== "_NA_" ? printer.ownerPartyId : null)
const administersAll = () => instanceAdmin() || isEvery(scopeIds())
// The owner of a printer added now (PrinterOwner.eecas.xml): as given; none, shared, for an administrator of all organizations;
// else the adding administrator's organization: the one chosen in the app, or the first they work for, or of those they administer.
function newPrinterOwner(printer) {
    if (printer.ownerPartyId || !ec.user.userId) return printer.ownerPartyId || null
    const ids = scopeIds()
    if (!ids.length || administersAll()) return null
    const {activeOrgId, userOrgIds} = ec.user.context
    return [activeOrgId, ...Array.from(userOrgIds || []), ...ids.slice().sort()].find(partyId => ids.includes(partyId))
}
function printerOf(p) {
    const networkPrinterId = text(p.networkPrinterId)
    const row = networkPrinterId ? one(PRINTER, {networkPrinterId}) : null
    if (!row || (ownerOf(row) && !scopeIds().includes(ownerOf(row))))
        throw new Error("Printer " + networkPrinterId + " is not available: another organization has it, or it is not configured")
    return map(row)
}
const printerOut = row => ({
    networkPrinterId: row.networkPrinterId,
    organizationPartyId: ownerOf(row),
    organizationName: ownerOf(row) ? organizationName(ownerOf(row)) : null,
    revision: stamp(row)
})
function getPrinterOrganization(p) {
    lib.requireView(VIEW, MANAGE)
    const printer = printerOf(p)
    return Object.assign(printerOut(printer), {
        canChange: !!ownerOf(printer) || administersAll(),
        organizationOptions: scopeIds()
            .map(partyId => ({value: partyId, label: organizationName(partyId)}))
            .sort((a, b) => a.label.localeCompare(b.label))
    })
}
function storePrinterOrganization(p) {
    lib.requireManage(MANAGE)
    const reason = lib.reasonText(p)
    const organizationPartyId = text(p.organizationPartyId) || null
    if (organizationPartyId && !scopeIds().includes(organizationPartyId))
        throw new Error("Organization " + organizationPartyId + " is not available")
    find(PRINTER, {networkPrinterId: text(p.networkPrinterId)}).forUpdate(true).one()
    const stored = printerOf(p)
    if (text(p.expectedRevision) !== stamp(stored))
        return refused(
            "STALE_REVISION",
            "The printer was changed since it was read; read it again and repeat the change",
            printerOut(stored)
        )
    if (ownerOf(stored) === organizationPartyId) return Object.assign(printerOut(stored), {applied: true})
    if (!ownerOf(stored) && !administersAll())
        return refused(
            "PRINTER_SHARED",
            "All organizations share this printer: ask an administrator of all of them, who gives it to one with all organizations chosen",
            printerOut(stored)
        )
    const {facilityOrganization} = ec.resource.script("component://mr-mantle/service/mantle/facility/FacilityScope.js")
    const others = organizationPartyId
        ? rows("mantle.facility.FacilityPrinter", {networkPrinterId: stored.networkPrinterId}).filter(
              row =>
                  (ms(row.thruDate) === null || ms(row.thruDate) > nowMs()) &&
                  facilityOrganization(row.facilityId) !== organizationPartyId
          ).length
        : 0
    if (others)
        return refused(
            "IN_USE",
            others +
                (others === 1 ? " binding" : " bindings") +
                " of other organizations' facilities print on it: end them in Warehouse first, or leave the printer shared",
            printerOut(stored)
        )
    lib.auditReason(reason, ["ownerPartyId"])
    lib.write(PRINTER, {networkPrinterId: stored.networkPrinterId, ownerPartyId: organizationPartyId}, false)
    // the entity audit-logs a change of a value, not a value where there was none
    if (!stored.ownerPartyId)
        lib.auditRow(PRINTER, "ownerPartyId", stored.networkPrinterId, null, null, organizationPartyId, reason)
    return Object.assign(printerOut(map(one(PRINTER, {networkPrinterId: stored.networkPrinterId}))), {applied: true})
}

const operations = {
    getPrinterOrganization,
    storePrinterOrganization,
    runGatewayConnectionAdapter,
    storePaymentGatewayOrganization,
    findRemoteConsumers,
    findPrinterConsumers,
    checkLabelUrl
}
;({
    // a payment's own gateway named by a person (PaymentRuns.js requirePersonUpdate)
    paymentGatewayHidden,
    newPrinterOwner,
    execute: (op, parameters) => {
        if (!Object.hasOwn(operations, op)) throw new Error("Unknown gateway connection operation " + op)
        return operations[op](parameters)
    }
})
