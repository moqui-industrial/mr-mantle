// The parts of a sales order edited directly (mantle.order.SalesOrderServices, SalesOrderEdits.js): a second part's line and delivery,
// and a part approved, on hold too, that takes no edit and comes back from every hold as it was. Also a new order of the order desk,
// the order record (OrderRecords.js) of an order of two parts, and a proposed change approved and applied in one step
// (OrderChanges.js propose), also of an order with finished parts, which a hold of the whole order leaves alone. Standalone:
// SalesOrderEditFixtures.
// Run: ./moq test mr-mantle --spec SalesOrderParts
const lib = ec.resource.script("component://mr-mantle/test/order/SalesOrderEditFixtures.js")
const {S, O, since, find, one, rows, n, code, run, orderOf, partOf, itemOf, revisionOf, hold, release} = lib
const fx = lib.fixtures("SOT")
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

feature("the second part of an order takes its own line and delivery, to its customer's addresses alone, a part approved none", {
    when() {
        const orderId = salesOrder([[productA, 1, 5]], {part2: [[productB, 1, 6]]})
        const newLine = {productId: productA, quantity: 2, unitAmount: 4, overrideReason: "Agreed"}
        const noPart = edit("store#SalesOrderLine", orderId, newLine)
        const stored = edit("store#SalesOrderLine", orderId, Object.assign({orderPartSeqId: "02"}, newLine))
        const foreign = edit("update#SalesOrderPart", orderId, {orderPartSeqId: "02", postalContactMechId: state.foreignAddress})
        const dates = edit("update#SalesOrderPart", orderId, {
            orderPartSeqId: "02",
            shipAfterDate: "2030-02-02 00:00:00",
            shipBeforeDate: "2030-01-01 00:00:00"
        })
        const moved = edit("update#SalesOrderPart", orderId, {
            orderPartSeqId: "02",
            postalContactMechId: state.address2,
            carrierAndShipmentMethod: "_NA_:ShMthNextDay",
            shipBeforeDate: "2030-01-01 00:00:00",
            isGift: "Y",
            giftMessage: "Enjoy",
            priority: 1
        })
        const priority = edit("update#SalesOrderPart", orderId, {orderPartSeqId: "02", priority: 12})
        const read = revisionOf(orderId)
        const typed = edit("update#SalesOrderPart", orderId, {
            orderPartSeqId: "02",
            address: {address1: "9 New Road", city: "Shelbyville", postalCode: "22222", countryGeoId: "USA"}
        })
        const typedTo = one("mantle.party.contact.PostalAddress", {contactMechId: partOf(orderId, "02").postalContactMechId})
        const phone = edit("update#SalesOrderPart", orderId, {orderPartSeqId: "02", telecomContactMechId: state.foreignPhone})
        const [part1, part2] = [partOf(orderId, "01"), partOf(orderId, "02")]
        // the first part approved on its own, then held on its own, then with the whole order
        call(O + "approve#Order", {orderId, orderPartSeqId: "01"})
        const change = (orderItemSeqId, quantity) => edit("store#SalesOrderLine", orderId, {orderItemSeqId, quantity})
        const tried = (quantity, others = []) => ({
            statusId: orderOf(orderId).statusId,
            refused: [change("01", quantity), edit("cancel#SalesOrderRemainder", orderId), ...others.map(call => call())].map(
                code
            ),
            other: change(stored.orderItemSeqId, quantity).error
        })
        const partApproved = tried(3)
        const partHold = hold(orderId, "01")
        const partHeld = tried(4)
        release(partHold)
        const statuses = () =>
            [orderOf(orderId), partOf(orderId, "01"), partOf(orderId, "02")].map(row => row.statusId.slice(5)).join(" ")
        const partReleased = statuses()
        const wholeHold = hold(orderId)
        const wholeHeld = tried(5, [
            () => edit("update#SalesOrderPart", orderId, {orderPartSeqId: "01", shipBeforeDate: "2030-01-01 00:00:00"}),
            () => edit("add#SalesOrderPayment", orderId, {orderPartSeqId: "01", paymentInstrumentEnumId: "PiPersonalCheck"}),
            () => edit("cancel#SalesOrder", orderId, {reason: "Spec"})
        ])
        // each part back to its own status, in whatever order the holds open together are released
        const releasing = ids =>
            ids.map(id => {
                release(id)
                return statuses()
            })
        const returns = () =>
            [orderOf(orderId), partOf(orderId, "01"), partOf(orderId, "02")].map(row => row.holdReturnStatusId || "").join(" ")
        const kept = returns()
        // no save of the order or a part writes it
        for (const [noun, key] of [["Header"], ["Part", {orderPartSeqId: "01"}]])
            call(O + "update#Order" + noun, Object.assign({orderId, holdReturnStatusId: "OrderProcessing"}, key))
        const saved = returns()
        const wholeReleased = releasing([wholeHold])
        const cleared = returns()
        const stillApproved = tried(5)
        const wholeFirst = releasing([hold(orderId), hold(orderId, "02")])
        const partFirst = releasing([hold(orderId, "01"), hold(orderId)])
        const eachPart = releasing([hold(orderId, "02"), hold(orderId, "01")])
        // a hold of no stored status returns to its reason's, and to Placed when that has none either
        const forget = (returnStatusId, orderHoldReasonId = hold(orderId)) => {
            for (const entity of ["OrderHeader", "OrderPart"])
                find("mantle.order." + entity, {orderId}).updateAll({holdReturnStatusId: null})
            find("mantle.order.OrderHoldReason", {orderHoldReasonId}).updateAll({returnStatusId})
            return releasing([orderHoldReasonId])[0]
        }
        const byReason = forget("OrderProcessing")
        const unknown = forget(null)
        // what a part became on hold stays
        const lastHold = hold(orderId)
        call(O + "cancel#OrderPart", {orderId, orderPartSeqId: "02"})
        const cancelled = releasing([lastHold])
        return {
            returns: [kept, saved, cleared],
            wholeReleased,
            stillApproved,
            wholeFirst,
            partFirst,
            eachPart,
            byReason,
            unknown,
            cancelled,
            phone,
            priority,
            partApproved,
            partHeld,
            partReleased,
            wholeHeld,
            noPart,
            stored,
            item: itemOf(orderId, stored.orderItemSeqId),
            foreign,
            dates,
            moved,
            read,
            typed,
            typedTo,
            part1,
            part2
        }
    },
    then(r) {
        code(r.noPart) === "PART_REQUIRED"
        r.stored.error === ""
        r.item.orderPartSeqId === "02"
        n(r.item.unitAmount) === 4
        n(r.part2.partTotal) === 14
        code(r.foreign) === "ADDRESS_INVALID"
        code(r.dates) === "DATE_INVALID"
        r.moved.error === ""
        r.typed.error === ""
        r.typed.orderRevision > r.read
        r.typedTo.address1 === "9 New Road"
        r.part2.shipmentMethodEnumId === "ShMthNextDay"
        r.part2.giftMessage === "Enjoy"
        r.part1.postalContactMechId === state.address
        r.part1.shipmentMethodEnumId === "ShMthGround"
        code(r.phone) === "PHONE_INVALID"
        n(r.part2.priority) === 1
        code(r.priority) === "PRIORITY_INVALID"
        r.partApproved.statusId === "OrderPlaced"
        r.wholeHeld.statusId === "OrderHold"
        r.partApproved.refused.every(value => value === "PART_NOT_EDITABLE")
        r.partHeld.refused.every(value => value === "PART_NOT_EDITABLE")
        r.wholeHeld.refused.every(value => value === "PART_NOT_EDITABLE")
        r.partApproved.other === ""
        r.partHeld.other === ""
        r.partReleased === "Placed Approved Placed"
        r.wholeHeld.other === ""
        r.returns == ["OrderPlaced OrderApproved OrderPlaced", "OrderPlaced OrderApproved OrderPlaced", "  "]
        r.wholeReleased == ["Placed Approved Placed"]
        r.stillApproved.refused.every(value => value === "PART_NOT_EDITABLE")
        r.stillApproved.other === ""
        r.wholeFirst == ["Placed Approved Hold", "Placed Approved Placed"]
        r.partFirst == ["Hold Hold Hold", "Placed Approved Placed"]
        r.eachPart == ["Placed Hold Placed", "Placed Approved Placed"]
        r.byReason === "Processing Processing Processing"
        r.unknown === "Placed Placed Placed"
        r.cancelled == ["Placed Placed Cancelled"]
    }
})

feature("a field an edit leaves out stays; one given empty is cleared where it may be empty, and else refused in words", {
    when() {
        const orderId = salesOrder([[productA, 2, 5]])
        const due = "2030-01-01 00:00:00"
        const part = parameters => edit("update#SalesOrderPart", orderId, Object.assign({orderPartSeqId: "01"}, parameters))
        const line = parameters => edit("store#SalesOrderLine", orderId, Object.assign({orderItemSeqId: "01"}, parameters))
        const now = () => {
            const item = itemOf(orderId, "01")
            const of = partOf(orderId)
            return [of.shipAfterDate, of.shipBeforeDate, of.estimatedShipDate, item.requiredByDate].map(Boolean)
        }
        const set = [
            part({shipAfterDate: due, shipBeforeDate: due, estimatedShipDate: due, giftMessage: "Enjoy"}),
            line({requiredByDate: due, itemDescription: "Blue"})
        ]
        const filled = now()
        const others = [part({priority: 2}), line({quantity: 3})]
        const kept = {dates: now(), method: partOf(orderId).shipmentMethodEnumId, description: itemOf(orderId, "01").itemDescription}
        const cleared = [
            part({shipAfterDate: null, shipBeforeDate: "", estimatedShipDate: null, giftMessage: null, carrierAndShipmentMethod: ""}),
            line({requiredByDate: null, itemDescription: null})
        ]
        const emptied = {dates: now(), part: partOf(orderId), item: itemOf(orderId, "01")}
        const {paymentId} = edit("add#SalesOrderPayment", orderId, {paymentInstrumentEnumId: "PiPersonalCheck", amount: 4})
        const payment = () => one("mantle.account.payment.Payment", {paymentId})
        const pay = parameters =>
            edit(
                "update#SalesOrderPayment",
                orderId,
                Object.assign({paymentId, lastUpdated: payment().lastUpdatedStamp}, parameters)
            )
        return {
            errors: set
                .concat(others, cleared)
                .map(out => out.error)
                .join(""),
            filled,
            kept,
            emptied,
            refused: [
                line({quantity: null}),
                line({quantity: ""}),
                part({postalContactMechId: ""}),
                pay({amount: ""}),
                pay({paymentMethodId: "", paymentInstrumentEnumId: null})
            ].map(code),
            quantity: n(itemOf(orderId, "01").quantity),
            payment: payment()
        }
    },
    then(r) {
        r.errors === ""
        r.filled == [true, true, true, true]
        r.kept.dates == r.filled
        r.kept.method === "ShMthGround"
        r.kept.description === "Blue"
        r.emptied.dates == [false, false, false, false]
        r.emptied.part.giftMessage == null
        r.emptied.part.shipmentMethodEnumId == null
        r.emptied.part.carrierPartyId == null
        r.emptied.item.itemDescription == null
        r.refused == ["QUANTITY_REQUIRED", "QUANTITY_REQUIRED", "ADDRESS_REQUIRED", "AMOUNT_REQUIRED", "INSTRUMENT_INVALID"]
        r.quantity === 3
        n(r.payment.amount) === 4
        r.payment.paymentInstrumentEnumId === "PiPersonalCheck"
    }
})

feature("the order desk takes a new order for its own organization, and none for another", {
    when() {
        const create = parameters => run(state.desk, S + "create#SalesOrder", Object.assign({currencyUomId: "USD"}, parameters))
        const foreign = create({customerPartyId: customer, organizationPartyId: otherOrg})
        const created = create({customerPartyId: customer, organizationPartyId: org})
        const {orderId} = created
        const line = edit("store#SalesOrderLine", orderId, {productId: productA, quantity: 2})
        const delivered = edit("update#SalesOrderPart", orderId, {postalContactMechId: state.address})
        const placed = edit("place#SalesOrder", orderId)
        const held = edit("hold#SalesOrder", orderId, {holdTypeEnumId: "OhtChange", holdComment: "Asked to wait"})
        const released = run(state.desk, S + "release#SalesOrderHold", {
            orderHoldReasonId: held.orderHoldReasonId,
            releaseComment: "Go on"
        })
        return {foreign, created, line, delivered, placed, held, released, order: orderOf(orderId)}
    },
    then(r) {
        code(r.foreign) === "ORGANIZATION_DENIED"
        r.created.error === ""
        r.line.error === ""
        r.delivered.error === ""
        r.placed.error === ""
        r.placed.outcome === "placed"
        r.held.error === ""
        r.held.outcome === "held"
        r.released.error === ""
        r.order.statusId === "OrderPlaced"
        n(r.order.grandTotal) === 14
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
    "a part is late the day after it was due in the seller's time zone, with what holds it back, first what the reader can act on",
    {
        when() {
            const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
            const zone = "Pacific/Pago_Pago"
            const setting = {partyId: org, partySettingTypeId: "OrganizationTimeZone", settingValue: zone}
            call("create#mantle.party.PartySetting", setting)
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
            const nothing = lateIn(orderId)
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
            call(O + "cancel#Order", {orderId})
            const cancelled = lateIn(orderId)
            call("delete#mantle.party.PartySetting", setting)
            return {
                undated,
                onTheDay,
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
            r.nothing.length === 1
            r.nothing[0].text === "Part 01: Late, due " + r.dueText + ": nothing holds it back"
            // who may not see the payments is not told that nothing holds it back
            r.reader.length === 1
            r.reader[0].text === "Part 01: Late, due " + r.dueText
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
            for (const id of [first, orderId, other]) reference(id, "SOT-PO-7")
            email(buyer, "orders@sot.example.com", "EmailBilling")
            const placed = record(orderId)
            const contact = "SOT_CONTACT"
            lib.party(contact, "Contact", null, "PtyPerson")
            email(contact, "contact@sot.example.com", "EmailPrimary")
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
            return {
                orderId,
                first,
                firstRecord: record(first),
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
            r.placed.order.emailAddress === "orders@sot.example.com"
            r.placed.order.emailName === ""
            r.approved.order.emailAddress === "contact@sot.example.com"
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
            code(r.foreign) === "RECORD_UNAVAILABLE"
            code(r.draft) === "ORDER_NOT_PLACED"
        }
    }
)

feature(
    "a proposed change is approved and applied in one step only where the service policy and the user's permissions allow it",
    {
        when() {
            const orderId = salesOrder([[productA, 4, 5]])
            call(O + "approve#Order", {orderId})
            const propose = (username, unitAmount, extra) =>
                run(
                    username,
                    "mantle.order.OrderChangeServices.propose#OrderChange",
                    Object.assign(
                        {
                            orderId,
                            orderChangeKindEnumId: "OckPrice",
                            reason: "Agreed",
                            lines: [{orderItemSeqId: "01", proposedUnitAmount: unitAmount}],
                            expectedOrderRevision: revisionOf(orderId),
                            applyNow: true
                        },
                        extra
                    )
                )
            const priceNow = () => n(itemOf(orderId, "01").unitAmount)
            const noPolicy = propose(state.sales, 4)
            const afterNoPolicy = priceNow()
            call("create#mantle.request.support.ServicePolicy", {
                organizationPartyId: org,
                orderChangeSelfApproval: "Y",
                fromDate: since
            })
            const agent = propose(state.agent, 4)
            const outsider = propose(state.outsider, 4)
            const missing = propose(state.outsider, 4, {orderId: "SOT_MISSING", expectedOrderRevision: 1})
            const keyed = kind =>
                Object.assign({operationKey: "sot-propose-key", orderChangeKindEnumId: kind, lines: [], orderPartSeqId: "01"})
            const asked = propose(state.agent, 4, Object.assign(keyed("OckShipMethod"), {shipmentMethodEnumId: "ShMthNextDay"}))
            const askedAgain = propose(
                state.agent,
                4,
                Object.assign(keyed("OckShipMethod"), {shipmentMethodEnumId: "ShMthSecondDay"})
            )
            const options = username => run(username, "mantle.order.OrderChangeServices.get#OrderChangeOptions", {orderId})
            const noRevision = propose(state.sales, 4, {expectedOrderRevision: null})
            const stale = propose(state.sales, 4, {expectedOrderRevision: 1})
            const beforeApplied = priceNow()
            const applied = propose(state.sales, 4)
            return {
                noPolicy,
                afterNoPolicy,
                agent,
                outsider,
                missing,
                orderId,
                asked,
                askedAgain,
                noRevision,
                stale,
                beforeApplied,
                applied,
                agentOptions: options(state.agent),
                outsiderOptions: options(state.outsider),
                price: priceNow(),
                request: one("mantle.request.Request", {requestId: applied.requestId}),
                waiting: one("mantle.request.Request", {requestId: agent.requestId})
            }
        },
        then(r) {
            r.noPolicy.error === ""
            r.noPolicy.outcome === "waiting"
            r.noPolicy.reason !== ""
            r.afterNoPolicy === 5
            r.agent.error === ""
            r.agent.outcome === "waiting"
            r.agent.reason.includes("SALES_APPROVE")
            r.waiting.statusId === "ReqSubmitted"
            // an order that is not there for the user reads as one that does not exist
            code(r.outsider) === "RECORD_UNAVAILABLE"
            r.outsider.error.split(r.orderId).join("SOT_MISSING") === r.missing.error
            // the same key with another method is another request
            r.asked.error === ""
            code(r.askedAgain) === "OPERATION_KEY_CONFLICT"
            code(r.noRevision) === "REVISION_REQUIRED"
            code(r.stale) === "STALE_ORDER"
            r.beforeApplied === 5
            r.applied.error === ""
            r.applied.outcome === "applied"
            r.price === 4
            r.request.statusId === "ReqCompleted"
            r.agentOptions.kinds.length > 0 && r.agentOptions.addressOptions.length > 0 && r.agentOptions.methodOptions.length > 0
            r.agentOptions.kinds.every(row => row.oneStep === false)
            code(r.outsiderOptions) === "RECORD_UNAVAILABLE"
            r.outsiderOptions.addressOptions == null
        }
    }
)

feature(
    "a hold of the whole order leaves its finished parts alone, a part still open comes back placed, and a change is applied",
    {
        when() {
            const statuses = orderId =>
                [orderOf(orderId).statusId].concat(
                    rows("mantle.order.OrderPart", {orderId})
                        .sort((a, b) => a.orderPartSeqId.localeCompare(b.orderPartSeqId))
                        .map(row => row.statusId)
                )
            const addPart = orderId =>
                call(O + "create#OrderPart", {orderId, vendorPartyId: org, customerPartyId: customer}).orderPartSeqId
            const orderId = salesOrder([[productA, 4, 5]], {part2: [[productB, 2, 6]]})
            const cancelledPart = addPart(orderId)
            call(O + "cancel#OrderPart", {orderId, orderPartSeqId: cancelledPart})
            call(O + "approve#Order", {orderId})
            const approved = statuses(orderId)
            call(O + "complete#OrderPart", {orderId, orderPartSeqId: "02"})
            const orderHoldReasonId = hold(orderId)
            const held = statuses(orderId)
            release(orderHoldReasonId)
            const released = statuses(orderId)
            const propose = (orderItemSeqId, unitAmount) =>
                run(state.sales, "mantle.order.OrderChangeServices.propose#OrderChange", {
                    orderId,
                    orderChangeKindEnumId: "OckPrice",
                    reason: "Agreed",
                    lines: [{orderItemSeqId, proposedUnitAmount: unitAmount}],
                    expectedOrderRevision: revisionOf(orderId),
                    applyNow: true
                })
            const finished = propose("02", 5)
            const applied = propose("01", 4)
            const changed = statuses(orderId)
            for (const orderPartSeqId of ["01"]) call(O + "complete#OrderPart", {orderId, orderPartSeqId})
            const nothingLeft = run("john.doe", O + "hold#Order", {orderId, holdTypeEnumId: "OhtManual", holdComment: "Spec"})
            const withOpen = salesOrder([[productA, 1, 5]])
            addPart(withOpen)
            release(hold(withOpen))
            return {
                approved,
                held,
                released,
                finished,
                applied,
                changed,
                nothingLeft,
                price: n(itemOf(orderId, "01").unitAmount),
                withOpen: statuses(withOpen)
            }
        },
        then(r) {
            r.approved == ["OrderApproved", "OrderApproved", "OrderApproved", "OrderCancelled"]
            r.held == ["OrderHold", "OrderHold", "OrderCompleted", "OrderCancelled"]
            r.released == ["OrderApproved", "OrderApproved", "OrderCompleted", "OrderCancelled"]
            r.finished.error === ""
            r.finished.outcome === "waiting"
            r.finished.reason.includes("Part 02")
            r.applied.outcome === "applied"
            r.price === 4
            r.changed == r.released
            code(r.nothingLeft) === "ORDER_HOLD_STATE"
            r.withOpen == ["OrderPlaced", "OrderPlaced", "OrderPlaced"]
        }
    }
)
