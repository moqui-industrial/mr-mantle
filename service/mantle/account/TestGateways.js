// The local test payment gateways (PaymentGatewayConfig of type PgtTest, data/20-install/BankingAndPayments.xml), which approve without a
// charge (SEC-BOS-129): on a production instance (instance@purpose) a gateway operation through one is refused, and none is
// permitted for an organization, unless the operator allows them (mantle@allow-test-gateways, a public demo's conf). Mantle's
// gateway dispatch (PaymentServices.xml *#SinglePayment) and store#PaymentGatewayOrganization ask refusal. The test carrier
// (shipment/carrier/TestCarrier.js) asks held before each of its operations.
// CC0 plus patent grant.
const held = () =>
    String(ec.factory.getConfValue("instance@purpose") || "") === "production" &&
    String(ec.factory.getConfValue("mantle@allow-test-gateways") || "false") !== "true"
function refusal(config) {
    if (!config || config.paymentGatewayTypeEnumId !== "PgtTest" || !held()) return null
    return (
        "TEST_GATEWAY_PRODUCTION: The test payment gateway " +
        config.paymentGatewayConfigId +
        " takes no payment on a production instance"
    )
}
;({held, refusal})
