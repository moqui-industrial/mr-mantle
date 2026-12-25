// A payment of the user's organization goes on at the gateway it has, also when that is now one of a sister company's alone, which
// the organization filters hide from the user, and one to a sister company is made as the bank account it names (PaymentServices.xml).
// Standalone: spec-local organizations, gateways, users and payments. Run: ./moq test mr-mantle --spec PaymentSisterGateway
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingPaymentLifecycleFixtures.js")
const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
const TESTS = "mantle.account.PaymentTestServices.alwaysApprove#Payment",
    P = "mantle.account.PaymentServices.",
    GATEWAY = "PSG_THEIRS"
let ours, sister
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const h = helper()
        ours = h.fixtures("PSG_A")
        sister = h.fixtures("PSG_B")
        const services = {}
        for (const [name, does] of Object.entries({
            authorize: "Authorization",
            capture: "Capture",
            release: "Release",
            refund: "Refund",
            details: "Details"
        }))
            services[name + "ServiceName"] = TESTS + does
        h.call("create#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: GATEWAY,
            paymentGatewayTypeEnumId: "PgtTest",
            description: "The sister company's gateway",
            ...services
        })
        h.call("create#mantle.account.method.PaymentGatewayOrganization", {
            organizationPartyId: sister.org,
            paymentGatewayConfigId: GATEWAY,
            fromDate: 0,
            disabled: "N"
        })
        const {userId} = ec.entity.find("moqui.security.UserAccount").condition("username", ours.users.treasury).one()
        h.call("create#moqui.security.UserGroup", {userGroupId: "PSG_G", description: "Sister gateway spec"})
        h.call("create#moqui.security.UserGroupMember", {userGroupId: "PSG_G", userId, fromDate: 0})
        grants.services(
            "PSG_G",
            [
                "create#Payment",
                "authorize#SinglePayment",
                "capture#SinglePayment",
                "release#SinglePayment",
                "cancel#PaymentAndInvoices"
            ].map(name => P + name)
        )
    },
    cleanupSpec() {
        login("john.doe")
        for (const fixture of [ours, sister]) if (fixture?.org) helper().settlement.base.cleanupLocks(fixture.org)
        ec.artifactExecution.enableAuthz()
    }
})
feature("a payment whose gateway only a sister company uses is authorized, captured, released and cancelled by its own organization's user", {
    when() {
        const h = helper()
        const asSystem = run => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            return run()
        }
        const make = () =>
            asSystem(
                () =>
                    h.native("create#Payment", {
                        fromPartyId: ours.customer,
                        toPartyId: ours.org,
                        paymentTypeEnumId: "PtInvoicePayment",
                        paymentInstrumentEnumId: "PiAch",
                        paymentMethodId: ours.customerMethodId,
                        toPaymentMethodId: ours.methodId,
                        paymentGatewayConfigId: GATEWAY,
                        amount: "60",
                        amountUomId: "USD",
                        statusId: "PmntPromised",
                        effectiveDate: ours.timestamp
                    }).paymentId
            )
        const authorized = () => {
            const paymentId = make()
            asSystem(() => h.native("authorize#SinglePayment", {paymentId}))
            return paymentId
        }
        const done = (name, paymentId) => {
            const error = grants.granted(ours.users.treasury, () => {
                ec.resource.script("component://mr-mantle/service/mantle/Access.js").organizations()
                try {
                    call(P + name, {paymentId})
                    return String(ec.message.getErrorsString() || "")
                } catch (failed) {
                    return failed.message
                } finally {
                    ec.message.clearErrors()
                }
            })
            return [error, asSystem(() => h.lib.one("mantle.account.payment.Payment", {paymentId}).statusId)]
        }
        return {
            authorize: done("authorize#SinglePayment", make()),
            capture: done("capture#SinglePayment", authorized()),
            release: done("release#SinglePayment", authorized()),
            cancel: done("cancel#PaymentAndInvoices", authorized())
        }
    },
    then(r) {
        r.authorize == ["", "PmntAuthorized"]
        r.capture == ["", "PmntDelivered"]
        r.release[0] == "" && r.release[1] != "PmntAuthorized"
        r.cancel[0] == "" && ["PmntVoid", "PmntCancelled"].includes(r.cancel[1])
    }
})
feature("a payment to a sister company that names its bank account is a bank payment, at a gateway only if it is one of the payer's", {
    when() {
        const {call: write, lib} = helper()
        const {one} = lib
        const pay = () => {
            const paymentId = grants.granted(
                ours.users.treasury,
                () =>
                    call(P + "create#Payment", {
                        fromPartyId: ours.org,
                        toPartyId: sister.org,
                        toPaymentMethodId: sister.methodId,
                        amount: "25",
                        amountUomId: "USD"
                    }).paymentId
            )
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            return one("mantle.account.payment.Payment", {paymentId})
        }
        write("update#mantle.account.method.PaymentMethod", {paymentMethodId: sister.methodId, paymentGatewayConfigId: GATEWAY})
        const payment = pay()
        const binding = {organizationPartyId: ours.org, paymentGatewayConfigId: GATEWAY, fromDate: 0}
        write("create#mantle.account.method.PaymentGatewayOrganization", {...binding, disabled: "N"})
        const shared = pay()
        write("update#mantle.account.method.PaymentGatewayOrganization", {...binding, disabled: "Y"})
        const disabled = pay()
        // one that nobody is bound to, then one that a store of ours takes payments through
        const LOOSE = "PSG_LOOSE"
        write("create#mantle.account.method.PaymentGatewayConfig", {paymentGatewayConfigId: LOOSE, paymentGatewayTypeEnumId: "PgtTest", description: "Nobody's"})
        write("update#mantle.account.method.PaymentMethod", {paymentMethodId: sister.methodId, paymentGatewayConfigId: LOOSE})
        const loose = pay()
        write("create#mantle.product.store.ProductStore", {productStoreId: "PSG_STORE", storeName: "Payer's store", organizationPartyId: ours.org})
        write("create#mantle.product.store.ProductStorePaymentGateway",
            {productStoreId: "PSG_STORE", paymentInstrumentEnumId: "PiCreditCard", paymentGatewayConfigId: LOOSE})
        return {
            payment,
            gateways: [payment, shared, disabled, loose, pay()].map(row => row.paymentGatewayConfigId),
            kind: one("moqui.basic.Enumeration", {enumId: payment.paymentInstrumentEnumId}).relatedEnumId,
            account: one("mantle.account.method.PaymentMethod", {paymentMethodId: sister.methodId}).paymentMethodTypeEnumId
        }
    },
    then({payment, gateways, kind, account}) {
        gateways == [null, GATEWAY, null, null, "PSG_LOOSE"]
        payment.toPartyId == sister.org && payment.toPaymentMethodId == sister.methodId
        kind == account
    }
})
