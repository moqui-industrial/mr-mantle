// Port of RestApiTests.groovy: the Moqui Tools REST API (service REST) through ScreenTest, order to cash with a pinned id range.
const token = 'TestSessionToken'
let restTest

spec({
    dependsOn: ["WorkPlanToCashBasicFlow"],
    tempSequences: { start: 55800, banks: {
        "mantle.account.method.PaymentGatewayResponse": 10,
        "mantle.ledger.transaction.AcctgTrans": 10,
        "mantle.shipment.Shipment": 10,
        "mantle.shipment.ShipmentItemSource": 10,
        "mantle.product.asset.Asset": 10,
        "mantle.product.asset.AssetDetail": 10,
        "mantle.product.issuance.AssetReservation": 10,
        "mantle.product.issuance.AssetIssuance": 10,
        "mantle.account.invoice.Invoice": 10,
        "mantle.account.payment.Payment": 10,
        "mantle.account.payment.PaymentApplication": 10,
        "mantle.order.OrderHeader": 10,
        "mantle.order.OrderItemBilling": 10 } },
    setupSpec() {
        login("john.doe")
        restTest = screenTest("rest")
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() {
        ec.user.setEffectiveTime(null)
        ec.artifactExecution.enableAuthz()
    },
})

feature("calculate GL Account Org Summaries for Accounting Tests", {
    when() {
        // this is very late in the mantle tests, do this here to get all data
        // recalculate summaries, create GlAccountOrgTimePeriod records
        call("mantle.ledger.LedgerServices.recalculate#GlAccountOrgSummaries", {})
    },
    then() {
        true
    },
})

feature("call Moqui Tools REST API (#requestMethod, #screenPath, #containsTextList)", {
    where: [
        // Order to Cash
        // TODO: better to not require session token in Service REST API calls?
        { requestMethod: "put", screenPath: "s1/mantle/orders/productQuantity", parameters: { productId: 'DEMO_1_1', quantity: 1, customerPartyId: 'CustJqp',
                productStoreId: 'POPC_DEFAULT', moquiSessionToken: token }, containsTextList: ['55800'] },
        { requestMethod: "put", screenPath: "s1/mantle/orders/productQuantity", parameters: { productId: 'DEMO_1_1', quantity: 1, orderId: '55800',
                moquiSessionToken: token }, containsTextList: ['55800', '01'] },
        { requestMethod: "put", screenPath: "s1/mantle/orders/55800/shippingBilling", parameters: { paymentMethodId: 'CustJqpCc',
                shippingPostalContactMechId: 'CustJqpAddr', shippingTelecomContactMechId: 'CustJqpTeln',
                carrierPartyId: '_NA_', shipmentMethodEnumId: 'ShMthGround', moquiSessionToken: token }, containsTextList: ['paymentId', '55800'] },
        { requestMethod: "post", screenPath: "s1/mantle/orders/55800/place", parameters: { moquiSessionToken: token }, containsTextList: ['"statusChanged" : true'] },
        { requestMethod: "post", screenPath: "s1/mantle/orders/55800/approve", parameters: { moquiSessionToken: token }, containsTextList: ['"statusChanged" : true'] },
        { requestMethod: "get", screenPath: "s1/mantle/payments/55800", parameters: null, containsTextList: ['CustJqpCc', 'PiCreditCard', 'PmntAuthorized', 'ORG_ZIZI_RETAIL'] },
        { requestMethod: "get", screenPath: "s1/mantle/orders/55800/items/01/reservations", parameters: null, containsTextList:
                ['"assetReservationId" : "55800"', '"orderId" : "55800"', '"productId" : "DEMO_1_1"'] },

        { requestMethod: "post", screenPath: "s1/mantle/orders/55800/parts/01/shipments", parameters: { moquiSessionToken: token }, containsTextList: ['"shipmentId" : "55800"'] },
        { requestMethod: "get", screenPath: "s1/mantle/orders/55800/items/01/billings", parameters: null, containsTextList: ['"orderItemBillingId" : "55800"', '"orderId" : "55800"',
                '"orderItemSeqId" : "01"', '"invoiceId" : "55800"', '"assetIssuanceId" : "55800"', '"shipmentId" : "55800"'] },
        { requestMethod: "get", screenPath: "s1/mantle/orders/55800/items/01/shipments", parameters: null, containsTextList: ['"shipmentItemSourceId" : "55800"',
                '"shipmentId" : "55800"', '"productId" : "DEMO_1_1"', '"orderId" : "55800"', '"orderItemSeqId" : "01"',
                '"invoiceId" : "55800"'] },
        { requestMethod: "get", screenPath: "s1/mantle/orders/55800/items/01/issuances", parameters: null, containsTextList: ['"assetIssuanceId" : "55800"', '"orderId" : "55800"',
                '"orderItemSeqId" : "01"', '"shipmentId" : "55800"'] },
    ],
    expect({ requestMethod, screenPath, parameters, containsTextList }) {
        const str = restTest.render(screenPath, parameters, requestMethod)
        let containsAll = true
        for (const containsText of containsTextList) {
            const contains = containsText ? str.assertContains(containsText) : true
            if (!contains) {
                log.info(`In ${screenPath} text [${containsText}] not found:\n${str.output}`)
                containsAll = false
            }
        }

        // assertions
        !str.errorMessages
        containsAll
    },
})

// A dated link is listed by its old fields, and read, changed and ended by its period's ID under its parent. An ID of another
// parent and the old key in the path find nothing and change nothing (plans/archive/Data-Model-Review.md R34).
feature("a period is addressed by its ID under its parent: #path", {
    where: [
        {
            path: "parties", link: "contactMechs", entity: "mantle.party.contact.PartyContactMech", parent: "partyId",
            fields: { contactMechId: "REST_PERIOD_EMAIL", contactMechPurposeId: "EmailPrimary" }, oldKey: "contactMechId",
            item: "/other", patch: { infoString: "rest.new@example.org" }, replaces: true
        },
        {
            path: "facilities", link: "contactMechs", entity: "mantle.facility.FacilityContactMech", parent: "facilityId",
            fields: { contactMechId: "REST_PERIOD_EMAIL", contactMechPurposeId: "EmailPrimary" }, oldKey: "contactMechId",
            item: "/other", patch: { infoString: "rest.new@example.org" }, replaces: true
        },
        {
            path: "parties", link: "classifications", entity: "mantle.party.PartyClassificationAppl", parent: "partyId",
            fields: { partyClassificationId: "REST_PERIOD_CLASS" }, oldKey: "partyClassificationId",
            item: "", patch: { fromDate: -5000 }
        },
        {
            path: "workEfforts", link: "parties", entity: "mantle.work.effort.WorkEffortParty", parent: "workEffortId",
            fields: { partyId: "REST_PERIOD_WHO", roleTypeId: "Assignee" }, oldKey: "partyId",
            item: "", patch: { comments: "by REST" }
        },
        {
            path: "requests", link: "parties", entity: "mantle.request.RequestParty", parent: "requestId",
            fields: { partyId: "REST_PERIOD_WHO", roleTypeId: "Reporter" }, oldKey: "partyId",
            item: "", patch: { receiveNotifications: "Y" }
        }
    ],
    expect({ path, link, entity, parent, fields, oldKey, item, patch, replaces }) {
        const now = Date.now()
        ec.user.setEffectiveTime(now)
        const id = entity.split(".").pop().replace(/^./, c => c.toLowerCase()) + "Id"
        const suffix = path + "_" + link
        const [own, other] = ["REST_A_" + suffix, "REST_B_" + suffix]
        const make = (name, values) => {
            const key = Object.entries(values)[0]
            if (ec.entity.find(name).condition(key[0], key[1]).count() === 0) call("create#" + name, values)
        }
        make("mantle.party.contact.ContactMech", { contactMechId: "REST_PERIOD_EMAIL", contactMechTypeEnumId: "CmtEmailAddress",
                infoString: "rest.old@example.org" })
        make("mantle.party.PartyClassification", { partyClassificationId: "REST_PERIOD_CLASS", description: "REST period" })
        make("mantle.party.Party", { partyId: "REST_PERIOD_WHO", partyTypeEnumId: "PtyPerson" })
        for (const key of [own, other]) {
            if (path === "parties") make("mantle.party.Party", { partyId: key, partyTypeEnumId: "PtyPerson" })
            else if (path === "facilities") make("mantle.facility.Facility", { facilityId: key, facilityName: key })
            else if (path === "requests") make("mantle.request.Request", { requestId: key, statusId: "ReqDraft", requestName: key,
                        organizationPartyId: "ORG_ZIZI_SERVICES" })
            else make("mantle.work.effort.WorkEffort", { workEffortId: key, workEffortTypeEnumId: "WetTask", statusId: "WeInPlanning",
                        workEffortName: key })
        }
        const row = (value) => ec.entity.find(entity).condition(id, value).useCache(false).one()
        const thru = (value) => row(value).thruDate == null ? null : Number(row(value).thruDate)
        const ended = call("create#" + entity, { ...fields, [parent]: own, fromDate: now - 9000, thruDate: now - 8000 })[id]
        const current = call("create#" + entity, { ...fields, [parent]: own, fromDate: now - 1000 })[id]
        const others = call("create#" + entity, { ...fields, [parent]: other, fromDate: now - 1000 })[id]
        const rest = (tail, parameters, method) => {
            const out = restTest.render("s1/mantle/" + path + "/" + own + "/" + link + tail, parameters, method).output
            ec.message.clearErrors()
            return out
        }
        const write = (parameters) => ({ ...parameters, moquiSessionToken: token })

        const all = rest("", { ...fields }, "get")
        const one = rest("", { ...fields, fromDate: new Date(now - 1000).toISOString() }, "get")
        // neither another parent's period nor the old key is an address
        rest("/" + others, write({}), "delete")
        rest("/" + fields[oldKey], write({}), "delete")
        const untouched = [thru(others), thru(current)]
        rest("/" + others + item, write(patch), "patch")
        rest("/" + fields[oldKey] + item, write(patch), "patch")
        const unchanged = [row(others), row(current)].every(found => found.thruDate == null && found.comments == null &&
                found.receiveNotifications == null && Number(found.fromDate) === now - 1000)
        const given = patch.fromDate ? { fromDate: now + patch.fromDate } : patch
        rest("/" + current + item, write(given), "patch")
        const patched = row(current)
        const left = Array.from(ec.entity.find(entity).condition({ [parent]: own }).conditionDate("fromDate", "thruDate", now).list())
        const open = left.length === 1 ? left[0][id] : null
        rest("/" + open, write({}), "delete")

        // assertions
        all.includes(ended) && all.includes(current) && !all.includes('"' + others + '"')
        one.includes(current) && !one.includes('"' + ended + '"')
        untouched == [null, null]
        unchanged
        replaces ? open !== current && Number(patched.thruDate) === now : open === current
        replaces || Object.entries(given).every(([name, value]) => String(patched[name]) === String(value))
        thru(open) === now
        thru(ended) === now - 8000
    },
})

feature("a confidential case has no parties through REST, and a scheduled role is cancelled at its start", {
    when() {
        const roles = "mantle.request.RequestParty"
        const now = Date.now()
        const add = (requestId, requestTypeEnumId) => {
            call("create#mantle.request.Request", { requestId, requestTypeEnumId, statusId: "ReqDraft", requestName: requestId })
            return call("create#" + roles, { requestId, partyId: "REST_PERIOD_WHO", roleTypeId: "Reporter", fromDate: now + 60000 }).requestPartyId
        }
        const hidden = add("REST_CASE", "RqtHrCase"), scheduled = add("REST_BUG", "RqtBugFix")
        const read = (requestId) => restTest.render("s1/mantle/requests/" + requestId + "/parties", null, "get").output
        const end = (requestId, id) => restTest.render("s1/mantle/requests/" + requestId + "/parties/" + id, { moquiSessionToken: token }, "delete")
        const lists = [read("REST_CASE"), read("REST_BUG")]
        end("REST_CASE", hidden)
        end("REST_BUG", scheduled)
        ec.message.clearErrors()
        const row = (id) => ec.entity.find(roles).condition("requestPartyId", id).useCache(false).one()
        return { lists, hidden, scheduled, start: now + 60000, rows: [row(hidden), row(scheduled)] }
    },
    then({ lists, hidden, scheduled, start, rows }) {
        !lists[0].includes(hidden) && lists[0].includes("RECORD_UNAVAILABLE")
        lists[1].includes(scheduled)
        rows[0].thruDate == null
        Number(rows[1].thruDate) === start
    },
})
