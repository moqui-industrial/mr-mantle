// A sales order's approval under the seller's approval setting (impl-sales P11, §4 Nov 11 and Nov 13, F11, F12, F52, F60;
// design-sales §1.1, §6 OrderDetail; mantle.order.OrderServices approve#Order and autoApprove#Order,
// mantle.order.SalesOrderServices): with the setting on, ORDER_APPROVE alone is refused a sales part and SALES_ORDER_APPROVE in
// the seller's scope admitted, a purchase part approving as before and a seller with the setting off approved by ORDER_APPROVE or
// SALES_ORDER_APPROVE in a sales scope that covers the seller (the approver by side; another organization's scope refused); with
// it on a store order and a storeless order with a covering authorization both stay placed, their payment authorized, an order
// rule's decision is needed and recorded by approve#SalesOrder, and a pre-approval warning is shown and refuses nothing; with it
// off a store order auto-approves as before; a batch approval credit-holds the order over its customer's limit and approves the
// rest; another organization's hold is not released, nor a Credit hold in Sales; an accepted net-terms quote under the seller's
// option is approved through approve#Order and held by the credit check. Standalone: SalesQuoteIssueFixtures (A with the setting
// on, B and C off) and spec-local users, a store, a supplier and credit policies. Run: ./moq test mr-mantle --spec
// SalesOrderApproval
const fx = ec.resource.script("component://mr-mantle/test/order/SalesQuoteIssueFixtures.js")
const {call, system, as, make, one, revision, status, key} = fx
const orders = "mantle.order.SalesOrderServices."
const capture = ec.factory.getTool("MailCapture")
let f
const users = {}

const user = (kind, organizationPartyIds, permissions) => fx.addUser(f, kind, organizationPartyIds, permissions)
// a direct order of the seller for the account with one line of the product, placed: its id
function placedOrder(organizationPartyId, customerPartyId, quantity = 1) {
    const orderId = as(users.seller, orders + "create#SalesOrder", {organizationPartyId, customerPartyId}).orderId
    as(users.seller, orders + "store#SalesOrderLine", {orderId, orderRevision: revision(orderId), productId: f.product, quantity})
    const placed = as(users.seller, orders + "place#SalesOrder", {orderId, orderRevision: revision(orderId)})
    if (placed.refused) throw new Error(placed.refused)
    return orderId
}
// Follow-up 3 (F210): the placement's confirmation (OrderPlacedSalesConfirmation, a tx-commit rule on a service worker) stores the
// confirmation as an OrderContent, which counts a revision where the seller counts every change (B; A and C count commercial changes only); read before it lands (a
// busy worker pool beside other specs), a revision goes stale and the batch refused the order REVISION_CHANGED. Before reading the
// revision of such an order, wait for this order's own row, not for the shared pool to empty, which other specs keep busy.
function confirmed(orderId) {
    const stored = () =>
        system(() =>
            ec.entity
                .find("mantle.order.OrderContent")
                .condition({orderId, orderContentTypeEnumId: "OctOrderConfirmation"})
                .count()
        )
    const end = Date.now() + 10000
    while (!stored() && Date.now() < end) ec.factory.waitWorkerPoolEmpty(1)
    if (!stored()) throw new Error("Order " + orderId + "'s confirmation was not stored in 10 seconds")
    return orderId
}
// an order of the store (or storeless) with an authorized payment of its total, placed, then autoApprove#Order as the payment's
// authorization calls it
function paidOrder(organizationPartyId, customerPartyId, productStoreId) {
    return system(() => {
        const created = call("mantle.order.OrderServices.create#Order", {
            productStoreId: productStoreId || null,
            vendorPartyId: organizationPartyId,
            customerPartyId,
            currencyUomId: "USD"
        })
        call("mantle.order.OrderServices.create#OrderItem", {
            orderId: created.orderId,
            orderPartSeqId: created.orderPartSeqId,
            productId: f.product,
            itemTypeEnumId: "ItemProduct",
            quantity: 1,
            unitAmount: 100,
            requireInventory: false
        })
        call("mantle.order.OrderServices.place#Order", {orderId: created.orderId, requireInventory: false})
        const order = one("mantle.order.OrderHeader", {orderId: created.orderId})
        make("mantle.account.payment.Payment", {
            paymentTypeEnumId: "PtInvoicePayment",
            orderId: created.orderId,
            orderPartSeqId: created.orderPartSeqId,
            fromPartyId: customerPartyId,
            toPartyId: organizationPartyId,
            statusId: "PmntAuthorized",
            amount: order.grandTotal,
            amountUomId: "USD"
        })
        call("mantle.order.OrderServices.autoApprove#Order", {orderId: created.orderId})
        return created.orderId
    })
}
// a native order service as the user, artifact authorization off (the service's own permission check decides): the refusal or ""
function native(username, name, parameters) {
    login(username)
    const was = ec.artifactExecution.disableAuthz()
    ec.message.pushErrors()
    try {
        ec.service.sync().name(name).parameters(parameters).requireNewTransaction(true).call()
        return ec.message.hasError() ? ec.message.getErrorsString() : ""
    } catch (error) {
        return String(error.message)
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        if (!was) ec.artifactExecution.enableAuthz()
        login("john.doe")
    }
}
const setting = (organizationPartyId, values) =>
    system(() => {
        const policy = ec.entity
            .find("mantle.sales.policy.SalesPolicy")
            .condition("organizationPartyId", organizationPartyId)
            .one()
        call("update#mantle.sales.policy.SalesPolicy", Object.assign({salesPolicyId: policy.salesPolicyId}, values))
    })
const authorized = orderId =>
    system(() => ec.entity.find("mantle.account.payment.Payment").condition({orderId, statusId: "PmntAuthorized"}).count())

spec({
    stepwise: true,
    setupSpec() {
        capture.enable()
        f = fx.setup("SOA")
        system(() => {
            users.seller = user(
                "seller",
                [f.orgA, f.orgB, f.orgC],
                ["SALES_VIEW", "SALES_TEAM_VIEW", "SALES_ORDER_EDIT", "SALES_QUOTE_EDIT", "SALES_QUOTE_SEND"]
            )
            users.orderApprover = user("orderapprover", [f.orgA, f.orgB], ["SALES_VIEW", "ORDER_APPROVE"])
            users.salesApprover = user("salesapprover", [f.orgA], ["SALES_VIEW", "SALES_ORDER_APPROVE"])
            // Sales' approver of B, whose sales orders are approved as built: SALES_ORDER_APPROVE in B's sales scope
            users.salesApproverB = user("salesapproverb", [f.orgB], ["SALES_VIEW", "SALES_ORDER_APPROVE"])
            users.approverB = user(
                "approverb",
                [f.orgB],
                ["SALES_VIEW", "SALES_TEAM_VIEW", "SALES_ORDER_APPROVE", "ORDER_APPROVE"]
            )
            users.admin = user("admin", [f.orgA, f.orgB], ["SALES_VIEW", "SALES_CONFIGURE"])
            // A's sales orders wait for a Sales approver; B's and C's are approved as built
            setting(f.orgA, {orderApprovalRequired: "Y"})
            // A's store, whose own approval checks are off, so only the payment and the setting decide autoApprove#Order; B's too
            for (const organizationPartyId of [f.orgA, f.orgB]) {
                const productStoreId = organizationPartyId + "_STORE"
                make("mantle.product.store.ProductStore", {
                    productStoreId,
                    storeName: organizationPartyId + " store",
                    organizationPartyId,
                    defaultCurrencyUomId: "USD",
                    requireInventory: "N"
                })
                for (const settingTypeEnumId of [
                    "PsstOrdApproveNewCust",
                    "PsstOrdApproveAddrMissing",
                    "PsstOrdApproveAddrNotValid",
                    "PsstOrdApproveBillShipAddrDiff",
                    "PsstOrdApprovePayMethNameDiff",
                    "PsstOrdApprovePayMethBlacklist",
                    "PsstOrdApproveContactBlacklist"
                ].filter(enumId => !!one("moqui.basic.Enumeration", {enumId})))
                    make("mantle.product.store.ProductStoreSetting", {
                        productStoreId,
                        settingTypeEnumId,
                        fromDate: 0,
                        settingValue: "false"
                    })
            }
            // a supplier A buys from, and a second account of B for the batch
            f.supplier = f.prefix + "_SUPPLIER"
            make("mantle.party.Party", {partyId: f.supplier, partyTypeEnumId: "PtyOrganization"})
            make("mantle.party.Organization", {partyId: f.supplier, organizationName: "Orders supplier"})
            make("mantle.party.PartyRole", {partyId: f.supplier, roleTypeId: "Supplier"})
            f.accounts.b2 = f.prefix + "_ACC_B2"
            make("mantle.party.Party", {partyId: f.accounts.b2, partyTypeEnumId: "PtyOrganization", ownerPartyId: f.orgB})
            make("mantle.party.Organization", {partyId: f.accounts.b2, organizationName: "Account b2"})
            make("mantle.party.PartyRole", {partyId: f.accounts.b2, roleTypeId: "Customer"})
        })
    },
    cleanupSpec() {
        capture.reset()
        login("john.doe")
    }
})

feature(
    "with the setting on ORDER_APPROVE alone is refused a sales part and SALES_ORDER_APPROVE admitted; off, either approves it, SALES_ORDER_APPROVE in the seller's scope only; a purchase part as before",
    {
        when() {
            const gated = placedOrder(f.orgA, f.accounts.a)
            f.gated = gated
            const open = placedOrder(f.orgB, f.accounts.b)
            // with the setting off a sales part's approver by side (SALES_ORDER_APPROVE in a sales scope covering its seller)
            // approves it as ORDER_APPROVE does; one of another organization's scope is refused
            const openToo = placedOrder(f.orgB, f.accounts.b)
            const approve = (username, orderId) => native(username, "mantle.order.OrderServices.approve#Order", {orderId})
            const purchase = system(() => {
                const created = call("mantle.order.OrderServices.create#Order", {
                    vendorPartyId: f.supplier,
                    customerPartyId: f.orgA,
                    currencyUomId: "USD"
                })
                call("mantle.order.OrderServices.create#OrderItem", {
                    orderId: created.orderId,
                    orderPartSeqId: created.orderPartSeqId,
                    productId: f.product,
                    itemTypeEnumId: "ItemProduct",
                    quantity: 1,
                    unitAmount: 10,
                    requireInventory: false
                })
                call("mantle.order.OrderServices.place#Order", {orderId: created.orderId, requireInventory: false})
                return created.orderId
            })
            // P12 review (the user's call of Nov 14): approved through Sales with no order rule met, the approval is still
            // recorded as the approver's decision (no rule), so they keep sight of it once approved (checked in the next feature)
            f.viaSales = placedOrder(f.orgA, f.accounts.a)
            const viaSales = as(users.salesApprover, orders + "approve#SalesOrder", {
                orderId: f.viaSales,
                orderRevision: revision(f.viaSales)
            })
            const viaSalesDecisions = system(() => {
                const approvalIds = Array.from(
                    ec.entity
                        .find("mantle.approval.Approval")
                        .condition({
                            recordEntityName: "mantle.order.OrderHeader",
                            recordId: f.viaSales,
                            approvalKindEnumId: "SapOrder"
                        })
                        .list()
                ).map(row => row.approvalId)
                return approvalIds.length
                    ? Array.from(
                          ec.entity.find("mantle.approval.ApprovalDecision").condition("approvalId", "in", approvalIds).list()
                      )
                    : []
            })
            return {
                viaSales,
                viaSalesDecisions,
                viaSalesStatus: status(f.viaSales),
                gatedByOrderApprover: approve(users.orderApprover, gated),
                gatedByOtherScope: approve(users.approverB, gated),
                gatedBySalesApprover: approve(users.salesApprover, gated),
                gatedStatus: status(gated),
                openBySalesApprover: approve(users.salesApprover, open),
                openStillPlaced: status(open),
                openBySalesApproverB: approve(users.salesApproverB, openToo),
                openByOrderApprover: approve(users.orderApprover, open),
                openStatus: status(open),
                openTooStatus: status(openToo),
                purchaseByOrderApprover: approve(users.orderApprover, purchase),
                purchaseStatus: status(purchase)
            }
        },
        then(r) {
            r.viaSales.refused == "" && r.viaSales.decidedCount == 0 && r.viaSalesStatus == "OrderApproved"
            r.viaSalesDecisions.length == 1 && r.viaSalesDecisions[0].approvalPolicyId == null
            r.viaSalesDecisions[0].decisionEnumId == "AdrApproved" &&
                r.viaSalesDecisions[0].decidedByUserId == users.salesApprover
            r.gatedByOrderApprover.includes("PERMISSION_DENIED: SALES_ORDER_APPROVE")
            r.gatedByOtherScope.includes("ORGANIZATION_DENIED")
            r.gatedBySalesApprover == "" && r.gatedStatus == "OrderApproved"
            r.openBySalesApprover.includes("Order Approve permission required") && r.openStillPlaced == "OrderPlaced"
            r.openBySalesApproverB == "" && r.openTooStatus == "OrderApproved"
            r.openByOrderApprover == "" && r.openStatus == "OrderApproved"
            r.purchaseByOrderApprover == "" && r.purchaseStatus == "OrderApproved"
        }
    }
)

feature("how an approved sales part is handled, and who looks after it, change by hand and its approval stands", {
    when() {
        const before = revision(f.viaSales)
        const key = {orderId: f.viaSales, orderPartSeqId: "01"}
        const partyId = one("moqui.security.UserAccount", {userId: users.seller}).partyId
        const handling = native(
            users.seller,
            "mantle.order.OrderServices.update#OrderPart",
            Object.assign({priority: 2, shippingInstructions: "Leave it at the dock", shipAfterDate: ec.user.nowTimestamp}, key)
        )
        const assignment = native(
            users.seller,
            "mantle.order.OrderServices.add#OrderPartParty",
            Object.assign({partyId, roleTypeId: "SalesRepresentative"}, key)
        )
        const part = one("mantle.order.OrderPart", key)
        return {
            handling,
            assignment,
            priority: Number(part.priority),
            instructions: part.shippingInstructions,
            assigned: one("mantle.order.OrderPartParty", Object.assign({partyId, roleTypeId: "SalesRepresentative"}, key)) != null,
            orderStatus: status(f.viaSales),
            sameRevision: revision(f.viaSales) == before,
            approvals: system(() =>
                Array.from(
                    ec.entity
                        .find("mantle.approval.Approval")
                        .condition({recordId: f.viaSales, approvalKindEnumId: "SapOrder"})
                        .list()
                ).map(row => row.statusId)
            )
        }
    },
    then({handling, assignment, priority, instructions, assigned, orderStatus, sameRevision, approvals}) {
        handling == "" && assignment == ""
        priority == 2 && instructions == "Leave it at the dock"
        assigned
        orderStatus == "OrderApproved" && sameRevision
        approvals.join() == "ApvApproved"
    }
})

feature(
    "a part approved on its own keeps its approval over a hold of the whole order: its lines wait for a proposal, the other part's do not",
    {
        when() {
            const orderServices = "mantle.order.OrderServices."
            const line = (orderId, orderPartSeqId) =>
                call(orderServices + "create#OrderItem", {
                    orderId,
                    orderPartSeqId,
                    productId: f.product,
                    itemTypeEnumId: "ItemProduct",
                    quantity: 1,
                    unitAmount: 100,
                    requireInventory: false
                }).orderItemSeqId
            const order = system(() => {
                const parties = {vendorPartyId: f.orgA, customerPartyId: f.accounts.a}
                const {orderId, orderPartSeqId} = call(orderServices + "create#Order", {...parties, currencyUomId: "USD"})
                const approvedSeqId = line(orderId, orderPartSeqId)
                const second = call(orderServices + "create#OrderPart", {orderId, ...parties}).orderPartSeqId
                const placedSeqId = line(orderId, second)
                call(orderServices + "place#Order", {orderId, requireInventory: false})
                call(orderServices + "update#OrderStatus", {orderId, orderPartSeqId, statusId: "OrderApproved"})
                return {orderId, lines: [approvedSeqId, placedSeqId]}
            })
            const {orderId, lines} = order
            const parts = () =>
                Array.from(
                    system(() => ec.entity.find("mantle.order.OrderPart").condition({orderId}).orderBy("orderPartSeqId").list())
                ).map(row => row.statusId)
            const change = quantity =>
                lines.map(orderItemSeqId =>
                    native(users.seller, orderServices + "update#OrderItem", {orderId, orderItemSeqId, quantity})
                )
            const before = {parts: parts(), change: change(2)}
            const {orderHoldReasonId} = system(() =>
                call(orderServices + "hold#Order", {orderId, holdTypeEnumId: "OhtManual", holdComment: "Spec"})
            )
            const held = parts()
            system(() => call(orderServices + "release#OrderHold", {orderHoldReasonId, releaseComment: "Spec"}))
            return {before, held, after: {parts: parts(), change: change(3)}}
        },
        then({before, held, after}) {
            before.parts == ["OrderApproved", "OrderPlaced"]
            held == ["OrderHold", "OrderHold"]
            after.parts == before.parts
            ;[before, after].every(row => row.change[0].includes("PART_NOT_EDITABLE: ") && row.change[1] === "")
        }
    }
})

feature(
    "with the setting on a store and a storeless order with a covering authorization stay placed; an order rule is decided by its approver",
    {
        when() {
            as(users.admin, "mantle.order.SalesApprovalServices.store#SalesApprovalPolicy", {
                organizationPartyId: f.orgA,
                purposeEnumId: "SapOrder",
                ruleTypeEnumId: "SarAmount",
                thresholdAmount: "50",
                currencyUomId: "USD",
                changeReason: "Orders over 50 are approved by a person"
            })
            const store = paidOrder(f.orgA, f.accounts.a, f.orgA + "_STORE")
            const storeless = paidOrder(f.orgA, f.accounts.a, null)
            const before = {
                store: status(store),
                storeless: status(storeless),
                authorized: authorized(store) + authorized(storeless)
            }
            const detail = as(users.salesApprover, orders + "get#SalesOrder", {orderId: store})
            // the native approval asks the rule's decision first; approve#SalesOrder records it, then approves
            const nativeRefusal = native(users.salesApprover, "mantle.order.OrderServices.approve#Order", {orderId: storeless})
            const approveKey = key("approve")
            const approved = as(users.salesApprover, orders + "approve#SalesOrder", {
                orderId: store,
                orderRevision: revision(store),
                operationKey: approveKey
            })
            const again = as(users.salesApprover, orders + "approve#SalesOrder", {
                orderId: store,
                orderRevision: revision(store),
                operationKey: approveKey
            })
            const stale = as(users.salesApprover, orders + "approve#SalesOrder", {orderId: storeless, orderRevision: 999}).refused
            const second = as(users.salesApprover, orders + "approve#SalesOrder", {
                orderId: storeless,
                orderRevision: revision(storeless)
            })
            // no self-approval (Sales P11 review): an approver who owns, entered and placed the order may not decide its rule
            const ownerApprover = system(() =>
                user("ownerapprover", [f.orgA], ["SALES_VIEW", "SALES_TEAM_VIEW", "SALES_ORDER_EDIT", "SALES_ORDER_APPROVE"])
            )
            const own = as(ownerApprover, orders + "create#SalesOrder", {
                organizationPartyId: f.orgA,
                customerPartyId: f.accounts.a
            }).orderId
            as(ownerApprover, orders + "store#SalesOrderLine", {
                orderId: own,
                orderRevision: revision(own),
                productId: f.product,
                quantity: 1
            })
            as(ownerApprover, orders + "place#SalesOrder", {orderId: own, orderRevision: revision(own)})
            const self = as(ownerApprover, orders + "approve#SalesOrder", {orderId: own, orderRevision: revision(own)}).refused
            const selfStatus = status(own)
            // nor one who took a line off an order another person placed: the change is kept with the order, for every rule
            const changed = placedOrder(f.orgA, f.accounts.a)
            as(users.seller, orders + "store#SalesOrderLine", {
                orderId: changed,
                orderRevision: revision(changed),
                productId: f.product,
                quantity: 2,
                itemDescription: "Spare"
            })
            const edited = as(ownerApprover, orders + "delete#SalesOrderLine", {
                orderId: changed,
                orderRevision: revision(changed),
                orderItemSeqId: "02"
            })
            const changers = system(() =>
                Array.from(ec.entity.find("mantle.approval.ApprovalContributor").condition("recordId", changed).list())
            ).map(row => row.userId)
            const changer = as(ownerApprover, orders + "approve#SalesOrder", {
                orderId: changed,
                orderRevision: revision(changed)
            }).refused
            const notChanger = as(users.salesApprover, orders + "approve#SalesOrder", {
                orderId: changed,
                orderRevision: revision(changed)
            })
            // nor one who changed where it ships from or to, or cancelled what was left of a line
            const {warehouse, correction} = system(() => {
                const address = (address1, replacesContactMechId = null) => {
                    const {contactMechId} = make("mantle.party.contact.ContactMech", {
                        contactMechTypeEnumId: "CmtPostalAddress",
                        replacesContactMechId
                    })
                    make("mantle.party.contact.PostalAddress", {contactMechId, address1, city: "Reno", countryGeoId: "USA"})
                    make("mantle.party.contact.PartyContactMech", {
                        partyId: f.accounts.a,
                        contactMechId,
                        contactMechPurposeId: "PostalShippingDest",
                        fromDate: 0
                    })
                    return contactMechId
                }
                const old = address("1 Dock St")
                return {
                    warehouse: make("mantle.facility.Facility", {
                        facilityId: f.prefix + "_WH",
                        facilityTypeEnumId: "FcTpWarehouse",
                        ownerPartyId: f.orgA
                    }).facilityId,
                    correction: {old, contactMechId: address("1 Dock Street", old)}
                }
            })
            const changes = [
                ["update#SalesOrderFacility", () => ({facilityId: warehouse})],
                [
                    "confirm#SalesOrderAddress",
                    orderId => {
                        call("update#mantle.order.OrderPart", {
                            orderId,
                            orderPartSeqId: "01",
                            postalContactMechId: correction.old
                        })
                        return {contactMechId: correction.contactMechId}
                    }
                ],
                [
                    "cancel#SalesOrderRemainder",
                    orderId => {
                        const {assetId} = make("mantle.product.asset.Asset", {
                            assetTypeEnumId: "AstTpInventory",
                            hasQuantity: "Y",
                            productId: f.product,
                            ownerPartyId: f.orgA
                        })
                        make("mantle.product.issuance.AssetIssuance", {
                            orderId,
                            orderItemSeqId: "01",
                            assetId,
                            productId: f.product,
                            quantity: 1
                        })
                        return {}
                    }
                ]
            ].map(([service, given]) => {
                const orderId = placedOrder(f.orgA, f.accounts.a, 3)
                const parameters = system(() => given(orderId))
                const done = as(
                    ownerApprover,
                    orders + service,
                    Object.assign({orderId, orderRevision: revision(orderId)}, parameters)
                )
                const contributor = {recordId: orderId, userId: ownerApprover}
                const kept = !!system(() => ec.entity.find("mantle.approval.ApprovalContributor").condition(contributor).one())
                const approved = as(ownerApprover, orders + "approve#SalesOrder", {orderId, orderRevision: revision(orderId)})
                return [done.refused, kept, approved.refused.includes("SELF_APPROVAL"), status(orderId)].join(" ")
            })
            // Sales P12 (the user's call of Nov 14): the approver keeps read-only sight of the order they decided once approved, not
            // of the organization's other approved orders (the first feature's, approved with no decision of theirs)
            const decided = as(users.salesApprover, orders + "get#SalesOrder", {orderId: store})
            const undecided = as(users.salesApprover, orders + "get#SalesOrder", {orderId: f.gated})
            const approvedNoRule = as(users.salesApprover, orders + "get#SalesOrder", {orderId: f.viaSales})
            const listed = as(users.salesApprover, "mantle.sales.SalesWorkspaceServices.find#SalesOrders", {
                list: "recent"
            }).orderList.map(row => row.orderId)
            // with it off a store order auto-approves as before
            const offStore = paidOrder(f.orgB, f.accounts.b2, f.orgB + "_STORE")
            const offWarnings = system(() =>
                Array.from(
                    call("mantle.order.OrderInfoServices.check#OrderPreApprove", {orderId: offStore}).approveWarnings || []
                )
            )
            return {
                before,
                detail,
                nativeRefusal,
                approved,
                again,
                stale,
                second,
                offStatus: status(offStore),
                offWarnings,
                storeStatus: status(store),
                self,
                selfStatus,
                edited,
                byOwner: changers.includes(ownerApprover),
                changer,
                notChanger,
                changes,
                decided,
                undecided,
                listed,
                store,
                gatedStatus: status(f.gated),
                approvedNoRule
            }
        },
        then({
            before,
            detail,
            nativeRefusal,
            approved,
            again,
            stale,
            second,
            offStatus,
            offWarnings,
            storeStatus,
            self,
            selfStatus,
            edited,
            byOwner,
            changer,
            notChanger,
            changes,
            decided,
            undecided,
            listed,
            store,
            gatedStatus,
            approvedNoRule
        }) {
            before.store == "OrderPlaced" && before.storeless == "OrderPlaced" && before.authorized == 2
            detail.orderFound && detail.order.approverOnly == true && detail.can.approve == true
            detail.approval.gateOn == true && detail.approval.requirements[0].ruleTypeEnumId == "SarAmount"
            detail.approval.requirements[0].state == "required"
            detail.warnings.some(warning => warning.startsWith("Sales order approval needed"))
            nativeRefusal.includes("SALES_APPROVAL_REQUIRED")
            approved.refused == "" &&
                approved.outcome == "approved" &&
                approved.decidedCount == 1 &&
                storeStatus == "OrderApproved"
            again.alreadyApplied == true && again.outcome == "approved"
            stale.includes("REVISION_CHANGED")
            second.refused == "" && second.outcome == "approved"
            offWarnings.length == 0 && offStatus == "OrderApproved"
            self.includes("SELF_APPROVAL") && selfStatus == "OrderPlaced"
            edited.refused == "" && byOwner && changer.includes("SELF_APPROVAL")
            notChanger.refused == "" && notChanger.outcome == "approved"
            changes.every(row => row == " true true OrderPlaced")
            decided.orderFound && decided.order.approverOnly == true && decided.can.cancelRemainder == false
            gatedStatus == "OrderApproved" && undecided.orderFound == false
            listed.includes(store) && !listed.includes(f.gated)
            approvedNoRule.orderFound && approvedNoRule.order.approverOnly == true && listed.includes(f.viaSales)
        }
    }
)

feature(
    "a batch approval credit-holds the order over its limit and approves the rest; another organization's hold is not released",
    {
        when() {
            const within = confirmed(placedOrder(f.orgB, f.accounts.b))
            const over = confirmed(placedOrder(f.orgB, f.accounts.b2, 3))
            system(() =>
                call("mantle.account.CreditServices.store#Policy", {
                    organizationPartyId: f.orgB,
                    customerPartyId: f.accounts.b2,
                    creditLimit: 20,
                    actionEnumId: "CpaHold",
                    changeReason: "Credit review"
                })
            )
            const batch = as(users.approverB, orders + "apply#SalesOrderBatch", {
                operation: "approve",
                orderKeys: [within + "@" + revision(within), over + "@" + revision(over)],
                operationKey: key("batch")
            })
            const results = Object.fromEntries(Array.from(batch.results || []).map(row => [row.orderId, row]))
            // a Manual hold of B's approver on the approved order; A's order approver (not of B) cannot release it, natively or in Sales
            const held = as(users.approverB, orders + "hold#SalesOrder", {
                orderId: within,
                holdTypeEnumId: "OhtManual",
                holdComment: "Check the address"
            })
            const outsider = system(() => user("outsider", [f.orgA], ["SALES_VIEW", "ORDER_APPROVE"]))
            const nativeRelease = native(outsider, "mantle.order.OrderServices.release#OrderHold", {
                orderHoldReasonId: held.orderHoldReasonId,
                releaseComment: "Not mine"
            })
            const salesRelease = as(outsider, orders + "release#SalesOrderHold", {
                orderHoldReasonId: held.orderHoldReasonId,
                releaseComment: "Not mine"
            }).refused
            const creditHold = system(() =>
                ec.entity.find("mantle.order.OrderHoldReason").condition({orderId: over, holdTypeEnumId: "OhtCredit"}).one()
            )
            const creditRelease = as(users.approverB, orders + "release#SalesOrderHold", {
                orderHoldReasonId: creditHold?.orderHoldReasonId,
                releaseComment: "Released"
            }).refused
            const released = as(users.approverB, orders + "release#SalesOrderHold", {
                orderHoldReasonId: held.orderHoldReasonId,
                releaseComment: "Address confirmed"
            })
            return {within, over, results, batch, held, nativeRelease, salesRelease, creditRelease, released}
        },
        then({within, over, results, batch, held, nativeRelease, salesRelease, creditRelease, released}) {
            Array.from(batch.results || [])
                .filter(row => !row.ok)
                .map(row => row.reasonCode + " " + row.message)
                .join("; ") == ""
            batch.successCount == 2
            results[within].outcome == "approved"
            results[over].outcome == "held"
            held.statusId == "OrderHold"
            nativeRelease.includes("HOLD_UNAVAILABLE")
            salesRelease.includes("HOLD_UNAVAILABLE")
            creditRelease.includes("HOLD_TYPE_DENIED")
            released.refused == "" && released.statusId == "OrderApproved"
        }
    }
)

feature("an accepted net-terms quote under the seller's option is approved through approve#Order and held by the credit check", {
    when() {
        setting(f.orgC, {approveNetTermsOrders: "Y"})
        system(() => {
            fx.email(f.accounts.c, "buyer@account-c.example.test")
            call("mantle.account.CreditServices.store#Policy", {
                organizationPartyId: f.orgC,
                customerPartyId: f.accounts.c,
                creditLimit: 20,
                actionEnumId: "CpaHold",
                changeReason: "Credit review"
            })
        })
        const {orderId} = fx.proposedQuote(f, users.seller, f.orgC, f.accounts.c, null)
        const sent = as(users.seller, "send#Quote", {orderId, orderRevision: revision(orderId), operationKey: key("send")})
        const accepted = as(users.seller, "respond#Quote", {
            orderId,
            responseType: "accept",
            contactPartyId: f.accounts.c,
            operationKey: key("accept")
        })
        const holds = system(() =>
            ec.entity.find("mantle.order.OrderHoldReason").condition({orderId, holdTypeEnumId: "OhtCredit"}).count()
        )
        // the system claim is the one order's, cleared once its approval returns (Sales P11 review)
        const claimLeft = "SalesSystemApproval" in ec.context.sharedMap
        return {sent, accepted, holds, statusId: status(orderId), claimLeft}
    },
    then({sent, accepted, holds, statusId, claimLeft}) {
        sent.refused == ""
        accepted.refused == "" && accepted.outcome == "held"
        holds == 1 && statusId == "OrderHold"
        claimLeft == false
    }
})

// a form sent twice (mr-marble SHL-UI-004): the operation key of create#SalesOrder
feature("a direct order's create repeated with its operation key answers the first order; another request under it is refused", {
    when() {
        const create = values =>
            as(
                users.seller,
                orders + "create#SalesOrder",
                Object.assign({organizationPartyId: f.orgB, customerPartyId: f.accounts.b, orderName: "SOA repeated"}, values)
            )
        const made = () => system(() => ec.entity.find("mantle.order.OrderHeader").condition("orderName", "SOA repeated").count())
        const operationKey = key("create")
        const shipBeforeDate = "2030-01-31 00:00:00"
        // a refused create leaves its key free
        const failed = create({operationKey, shipBeforeDate, currencyUomId: "OTH_ea"})
        const first = create({operationKey, shipBeforeDate})
        const again = create({operationKey, shipBeforeDate})
        const madeOnce = made()
        const changed = create({operationKey, shipBeforeDate: "2030-02-28 00:00:00"})
        const noKey = [create({}), create({})]
        return {failed, first, again, madeOnce, changed, noKey, madeAll: made()}
    },
    then({failed, first, again, madeOnce, changed, noKey, madeAll}) {
        failed.refused.includes("CURRENCY_INVALID")
        first.refused == "" && first.alreadyApplied == false
        again.refused == "" && again.alreadyApplied == true && madeOnce == 1
        again.orderId == first.orderId && again.orderPartSeqId == "01" && again.orderRevision == first.orderRevision
        changed.refused.includes("OPERATION_KEY_CONFLICT")
        noKey.every(order => order.refused == "" && order.alreadyApplied == false) && madeAll == 3
    }
})
