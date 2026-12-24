// The order record of a sales order (mantle.order.OrderRecordServices, OrderRecords.js, OrderDelays.js): every part with its lines,
// totals, holds, payments and what may be done; a late part and what holds it back; a first order, a possible duplicate, the
// confirmation's address, one line alone and the copy to print; the approval's warnings (OrderPreApproval.js). SalesOrderParts has the
// edits of an order's parts. Standalone: SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec SalesOrderRecords
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, O, since, find, one, rows, code, run, revisionOf, hold, release} = lib
const fx = lib.fixtures("SOR")
const {org, otherOrg, customer, productA, productB, state, salesOrder, edit} = fx

spec({
    setupSpec() {
        fx.setup()
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature("the order record has every part with its lines, totals, holds, payments and what may be done, and why not", {
    when() {
        const orderId = salesOrder([[productA, 4, 5]], {part2: [[productB, 2, 6]]})
        edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", unitAmount: 4.5, overrideReason: "Agreed on the phone"})
        edit("add#SalesOrderPayment", orderId, {orderPartSeqId: "01", paymentMethodId: state.method, amount: 10})
        const record = (username, parameters = {}) =>
            run(username, "mantle.order.OrderRecordServices.get#OrderRecord", Object.assign({orderId}, parameters))
        const sales = record(state.sales)
        const totals = call(O + "get#OrderTotals", {orderId})
        hold(orderId)
        call(O + "hold#Order", {orderId, holdTypeEnumId: "OhtChange", holdComment: "Asked to wait"})
        const held = record(state.sales)
        for (const row of rows("mantle.order.OrderHoldReason", {orderId}))
            call("mantle.order.OrderServices.release#OrderHold", {
                orderHoldReasonId: row.orderHoldReasonId,
                releaseComment: "Spec"
            })
        call(O + "approve#Order", {orderId})
        const approved = record(state.sales)
        return {
            sales,
            totals,
            held,
            approved,
            reader: record(state.reader),
            desk: record(state.desk),
            agent: record(state.agent),
            commerce: record(state.sales, {appRoot: "Commerce"})
        }
    },
    then(r) {
        r.sales.error === ""
        r.sales.orderFound === true
        r.sales.parts.length === 2
        r.sales.parts[1].lines[0].productId === productB
        r.sales.parts[1].shipTo.text.includes("1 Edit Street")
        r.sales.parts[0].methodText === "Ground Parcel"
        r.sales.totals.grandText === ec.l10n.formatCurrency(r.totals.orderTotal ?? r.totals.grandTotal, "USD")
        r.sales.totals.productText === ec.l10n.formatCurrency(r.totals.productTotal, "USD")
        // the line's price with its source and its change, and its stock
        r.sales.parts[0].lines[0].priceSourceText === "Entered price"
        r.sales.parts[0].lines[0].calculatedText.includes("7.00")
        r.sales.parts[0].lines[0].priceReason === "Agreed on the phone"
        r.sales.parts[0].lines[0].priceHistory[0].fromText.includes("5.00")
        r.sales.parts[0].lines[0].reservedText === "4"
        r.sales.parts[0].lines[0].reservations[0].locationSeqId === "PICK1"
        r.sales.payments[0].methodText.endsWith("1111")
        r.sales.payments[0].can.authorize.allowed === true
        r.sales.alerts.some(row => row.key === "paymentDifference" && row.under && row.differenceText.includes("20.00"))
        r.sales.can.edit.allowed === true
        r.sales.parts[0].lines[0].can.delete.reason.includes("cancel what is left of it instead")

        r.sales.parts[0].can.createShipment.shown === false
        // two holds open: each in the alerts, a Manual one for its approver
        r.held.holds.length === 2
        r.held.alerts.filter(row => row.key === "hold").length === 2
        r.held.can.edit.allowed === true
        r.approved.can.edit.shown === true
        r.approved.can.edit.allowed === false
        r.approved.can.edit.reason.includes("propose a change")
        r.approved.parts[0].lines[0].can.edit.allowed === false
        r.approved.can.proposeChange.allowed === true
        // a reader sees the order without its payments and changes nothing; the desk's reach is no read of Sales
        r.reader.orderFound === true
        r.reader.payments.length === 0
        r.reader.can.edit.shown === false
        r.desk.orderFound === false
        r.agent.orderFound === false
        code(r.commerce) === "PERMISSION_DENIED"
    }
})

feature(
    "one alert an address names its parts, only what ships is offered to ship, and a remainder cancelled says nothing of the tax",
    {
        when() {
            const service = "SOR_SERVICE"
            call("create#mantle.product.Product", {productId: service, productName: "Setup", productTypeEnumId: "PtService"})
            const orderId = salesOrder([[productA, 3, 5]], {part2: [[service, 1, 50]]})
            const {orderPartSeqId: third} = call(O + "create#OrderPart", {
                orderId,
                vendorPartyId: org,
                customerPartyId: customer,
                facilityId: "SOR_FAC"
            })
            const setThird = values => find("mantle.order.OrderPart", {orderId, orderPartSeqId: third}).updateAll(values)
            setThird({statusId: "OrderPlaced", postalContactMechId: state.address2})
            const reads = username => run(username, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId})
            const addresses = record => record.alerts.filter(row => row.key === "address")
            const said = (contactMechId, validateMessage) =>
                find("mantle.party.contact.ContactMech", {contactMechId}).updateAll({validateMessage})
            for (const id of [state.address, state.address2]) said(id, "Unknown street")
            const invalid = addresses(reads(state.sales))
            for (const id of [state.address, state.address2]) said(id, null)
            // one approved part of two that share an address: the other's confirmation is offered
            const {contactMechId: corrected} = call("mantle.party.ContactServices.create#PostalAddress", {
                partyId: customer,
                address1: "1 Edit St",
                city: "Springfield",
                postalCode: "11111",
                countryGeoId: "USA",
                contactMechPurposeId: "PostalShippingDest"
            })
            const replaces = replacesContactMechId =>
                find("mantle.party.contact.ContactMech", {contactMechId: corrected}).updateAll({replacesContactMechId})
            replaces(state.address)
            call(O + "approve#Order", {orderId, orderPartSeqId: "01"})
            const correction = addresses(reads(state.sales))
            replaces(null)
            setThird({postalContactMechId: null})
            call(O + "approve#Order", {orderId})
            const shipper = lib.user("SOR_SHIPS", ["SALES_TEAM_VIEW", "SALES_ORDER_EDIT", "SHIPMENT_LOAD_EDIT"], org)
            const offers = () => reads(shipper).parts.map(({can}) => [can.createShipment.allowed, can.createShipment.reason])
            const offered = offers()
            const {assetId} = rows("mantle.product.asset.Asset", {productId: productA, ownerPartyId: org})[0]
            call("create#mantle.product.issuance.AssetIssuance", {
                orderId,
                orderItemSeqId: "01",
                assetId,
                productId: productA,
                quantity: 1
            })
            // a store's order, whose promotions, shipping and tax are worked out by its rules until it is approved
            find("mantle.order.OrderHeader", {orderId}).updateAll({productStoreId: "POPC_DEFAULT"})
            ec.message.clearAll()
            const cancelled = edit("cancel#SalesOrderRemainder", orderId, {}, state.sales)
            const messages = Array.from(ec.message.messages || [])
            return {invalid, correction, offered, third, cancelled, messages}
        },
        then(r) {
            r.invalid.map(row => row.text) ==
                ["Parts 01, 02: Address: Unknown street", "Part " + r.third + ": Address: Unknown street"]
            r.correction.map(row => [row.orderPartSeqId, row.orderPartSeqIds, row.action]) ==
                [["02", ["01", "02"], "confirmAddress"]]
            r.correction[0].text.startsWith("Parts 01, 02: The carrier corrected the address to") &&
                r.correction[0].text.includes("1 Edit St")
            r.offered[0] == [true, ""]
            r.offered[1] == [false, "Nothing is left to ship"]
            r.cancelled.error === ""
            r.messages.filter(message => message.includes("Not updating")) == []
        }
    }
)

feature(
    "a part is late the day after it was due in the reader's time zone, with what holds it back, first what the reader can act on",
    {
        when() {
            const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
            // the reader's day; the seller's own setting is another one, and changes nothing
            const [zone, sellerZone] = ["Pacific/Kiritimati", "Pacific/Pago_Pago"]
            const setting = {partyId: org, partySettingTypeId: "OrganizationTimeZone", settingValue: sellerZone}
            call("create#mantle.party.PartySetting", setting)
            for (const username of [state.sales, state.reader])
                find("moqui.security.UserAccount", {username}).updateAll({timeZone: zone})
            const today = Number(zones.dayStart(zones.dayIn(Number(ec.user.nowTimestamp), zone), zone))
            const lateIn = (orderId, username = state.sales) =>
                (run(username, "mantle.order.OrderRecordServices.get#OrderRecord", {orderId}).alerts || []).filter(
                    row => row.key === "late"
                )
            const due = (orderId, shipBeforeDate) =>
                call("update#mantle.order.OrderPart", {orderId, orderPartSeqId: "01", shipBeforeDate})
            const orderId = salesOrder([[productA, 1, 5]], {part2: [[productB, 150, 6]]})
            const undated = lateIn(orderId)
            due(orderId, today)
            const onTheDay = lateIn(orderId)
            due(orderId, today - 1000)
            const unapproved = lateIn(orderId)
            const reader = lateIn(orderId, state.reader)
            const manual = hold(orderId)
            const change = call(O + "hold#Order", {orderId, holdTypeEnumId: "OhtChange", holdComment: "Spec"}).orderHoldReasonId
            const held = lateIn(orderId)
            release(manual)
            release(change)
            // a line's own date, on the part that waits for stock
            due(orderId, null)
            call("update#mantle.order.OrderItem", {orderId, orderItemSeqId: "02", requiredByDate: today - 1000})
            const short = lateIn(orderId)
            due(orderId, today - 1000)
            call(O + "approve#Order", {orderId, orderPartSeqId: "01"})
            const nothing = lateIn(orderId).filter(row => row.orderPartSeqId === "01")
            call(O + "cancel#Order", {orderId})
            const cancelled = lateIn(orderId)
            call("delete#mantle.party.PartySetting", setting)
            for (const username of [state.sales, state.reader])
                find("moqui.security.UserAccount", {username}).updateAll({timeZone: null})
            return {
                undated,
                onTheDay,
                unapproved,
                nothing,
                reader,
                held,
                short,
                cancelled,
                dueText: ec.l10n.format(new Date(today - 1000), "d MMM yyyy", null, zone)
            }
        },
        then(r) {
            r.undated.length === 0
            r.onTheDay.length === 0
            // nobody has approved it yet
            r.unapproved.length === 1
            r.unapproved[0].text === "Part 01: Late, due " + r.dueText + ": waiting for approval"
            r.reader.length === 1
            r.reader[0].text === r.unapproved[0].text
            r.reader[0].action === null
            r.nothing.length === 1
            r.nothing[0].text === "Part 01: Late, due " + r.dueText + ": nothing holds it back"
            r.held[0].causes.length === 2
            r.held[0].action === "release"
            r.held[0].causes[0].text.includes("Change")
            r.held[0].causes[1].action === null
            r.short.length === 1
            r.short[0].orderPartSeqId === "02"
            r.short[0].text.includes("stock is short: ")
            r.short[0].text.endsWith(" " + productB)

            r.cancelled.length === 0
        }
    }
)

feature(
    "the order record tells a first order, a possible duplicate and the confirmation's address, answers one line, and prints",
    {
        when() {
            const buyer = fx.otherCustomer
            const reference = (orderId, otherPartyOrderId) =>
                call("update#mantle.order.OrderPart", {orderId, orderPartSeqId: "01", otherPartyOrderId})
            const record = (orderId, parameters = {}, username = state.sales) =>
                run(username, "mantle.order.OrderRecordServices.get#OrderRecord", Object.assign({orderId}, parameters))
            const print = (orderId, username = state.sales) =>
                run(username, "mantle.order.OrderRecordServices.get#OrderPrint", {orderId})
            const email = (partyId, emailAddress, contactMechPurposeId) =>
                call("mantle.party.ContactServices.create#EmailAddress", {partyId, emailAddress, contactMechPurposeId})
            const first = salesOrder([[productA, 1, 5]], {buyer})
            const orderId = salesOrder(
                [
                    [productA, 2, 5],
                    [productB, 3, 6]
                ],
                {buyer}
            )
            const other = salesOrder([[productA, 1, 5]])
            for (const id of [first, orderId, other]) reference(id, "SOR-PO-7")
            // another seller's orders of the same reference are none of this one's, however many
            for (let row = 1; row <= 25; row++) {
                const id = "SOR_FOREIGN" + row
                call("create#mantle.order.OrderHeader", {
                    orderId: id,
                    statusId: "OrderPlaced",
                    entryDate: "2039-01-01 00:00:00"
                })
                call("create#mantle.order.OrderPart", {
                    orderId: id,
                    orderPartSeqId: "01",
                    vendorPartyId: fx.otherOrg,
                    customerPartyId: buyer,
                    otherPartyOrderId: "SOR-PO-7"
                })
            }
            email(buyer, "orders@sor.example.com", "EmailBilling")
            const placed = record(orderId)
            const contact = "SOR_CONTACT"
            lib.party(contact, "Contact", null, "PtyPerson")
            email(contact, "contact@sor.example.com", "EmailPrimary")
            call("create#mantle.order.OrderPartParty", {
                orderId,
                orderPartSeqId: "01",
                partyId: contact,
                roleTypeId: "Contact"
            })
            edit("store#SalesOrderLine", orderId, {orderItemSeqId: "01", quantity: 4})
            const printed = print(orderId)
            const revision = revisionOf(orderId)
            const contents = rows("mantle.order.OrderContent", {orderId}).length
            const line = record(orderId, {orderItemSeqId: "02"})
            call(O + "approve#Order", {orderId})
            const approved = record(orderId)
            const firstRecord = record(first)
            // the second line in a part of its own, delivered later and with another reference
            const part = rows("mantle.order.OrderPart", {orderId, orderPartSeqId: "01"})[0]
            call("create#mantle.order.OrderPart", {
                orderId,
                orderPartSeqId: "02",
                vendorPartyId: part.vendorPartyId,
                customerPartyId: part.customerPartyId,
                statusId: part.statusId,
                shipBeforeDate: "2039-04-02 12:00:00",
                otherPartyOrderId: "SOR-PO-8"
            })
            call("update#mantle.order.OrderPart", {orderId, orderPartSeqId: "01", shipBeforeDate: "2039-03-01 12:00:00"})
            call("update#mantle.order.OrderItem", {orderId, orderItemSeqId: "02", orderPartSeqId: "02"})
            // held, with an address its carrier does not know, and then cancelled
            const {postalContactMechId} = call("mantle.party.ContactServices.create#PostalAddress", {
                partyId: buyer,
                contactMechPurposeId: "PostalShippingDest",
                address1: "1 Nowhere",
                city: "Reno"
            })
            const contactMechId = postalContactMechId || rows("mantle.party.contact.PostalAddress", {address1: "1 Nowhere"})[0].contactMechId
            call("update#mantle.party.contact.ContactMech", {contactMechId, validateMessage: "No such street"})
            call("update#mantle.order.OrderPart", {orderId: first, orderPartSeqId: "01", postalContactMechId: contactMechId})
            call(O + "hold#Order", {orderId: first, holdTypeEnumId: "OhtManual", holdComment: "Spec"})
            const alertKeys = () => record(first).alerts.map(row => row.key).join()
            const heldAlerts = alertKeys()
            const cancelled = edit("cancel#SalesOrder", first, {reason: "Spec"}).error
            return {
                ended: {heldAlerts, cancelled, alerts: alertKeys()},
                inParts: print(orderId),
                orderId,
                first,
                firstRecord,
                placed,
                printed,
                contents,
                revision,
                line,
                noLine: record(orderId, {orderItemSeqId: "77"}),
                approved,
                foreign: print(orderId, state.desk),
                draft: print(
                    run(state.sales, S + "create#SalesOrder", {organizationPartyId: org, customerPartyId: buyer}).orderId
                )
            }
        },
        then(r) {
            r.firstRecord.order.firstOrder === true
            r.placed.order.firstOrder === false
            r.placed.duplicates.map(row => row.orderId) == [r.first]
            r.placed.alerts.some(row => row.key === "duplicate" && row.text.includes(r.first))
            r.approved.duplicates.length === 1
            r.approved.alerts.some(row => row.key === "duplicate") === false
            r.placed.order.emailAddress === "orders@sor.example.com"
            r.placed.order.emailName === ""
            r.approved.order.emailAddress === "contact@sor.example.com"
            r.approved.order.emailName !== ""
            r.line.parts.length === 1
            r.line.parts[0].lines.map(row => row.orderItemSeqId) == ["02"]
            r.line.parts[0].lines[0].can.edit.allowed === true
            r.line.order.orderRevision === r.revision
            r.line.payments == null
            r.noLine.orderFound === false
            // the order as it is now, and nothing stored
            r.printed.error === ""
            r.printed.printHtml.includes("<h1>Order " + r.orderId)
            r.printed.printHtml.includes("$38.00")
            r.contents === 0
            r.ended.heldAlerts.includes("hold") && r.ended.heldAlerts.includes("address")
            r.ended.cancelled === ""
            r.ended.alerts === ""
            // in several parts, each with its own delivery and reference over its own lines
            const [head, one, two] = r.inParts.printHtml.split(/<b>Part \d of 2<\/b>/)
            !head.includes("Ship to") && !head.includes("SOR-PO")
            one.includes("2039-03-01") && one.includes("SOR-PO-7") && !one.includes("2039-04-02") && !one.includes("SOR-PO-8")
            two.includes("2039-04-02") && two.includes("SOR-PO-8") && !two.includes("SOR-PO-7")
            one.includes("<td>01</td>") && !one.includes("<td>02</td>") && two.includes("<td>02</td>")
            code(r.foreign) === "RECORD_UNAVAILABLE"
            code(r.draft) === "ORDER_NOT_PLACED"
        }
    }
)

feature("the approval's warnings compare an order with the customer's other ones: their totals, each product's quantities and the like", {
    when() {
        const buyer = "SOR_PAST"
        lib.party(buyer, "Past Orders", "Customer")
        call("create#mantle.party.contact.PartyContactMech", {
            partyId: buyer,
            contactMechId: state.foreignAddress,
            contactMechPurposeId: "PostalShippingDest",
            fromDate: since
        })
        const similar = []
        const warnings = (quantity, parameters = {}) => {
            const orderId = salesOrder([[productA, quantity, 5]], {buyer})
            const {approval} = run(
                state.sales,
                "mantle.order.OrderRecordServices.get#OrderRecord",
                Object.assign({orderId}, parameters)
            )
            similar.push(approval.warnings.filter(text => text.includes("other orders")))
            return approval.warnings.filter(text => text.includes("standard deviations"))
        }
        for (const quantity of [2, 3]) warnings(quantity)
        return {
            tooFew: warnings(4),
            more: warnings(7),
            usual: warnings(6),
            notAsked: warnings(90, {approvalWarnings: false}),
            similar
        }
    },
    then(r) {
        // the like orders of a day in one warning, however many they are
        r.similar[0] == []
        r.similar[4].length === 1 && r.similar[4][0].split(",").length === 4
        r.tooFew == []
        r.more.length === 2
        r.more[0].startsWith("Part 01 total 35.00 is greater than 30.00,")
        r.more[1].startsWith("Item 01 product " + productA + " quantity 7 is greater than 6,")
        r.usual == []
        r.notAsked == []
    }
})
