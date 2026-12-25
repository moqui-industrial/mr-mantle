// A proposed change of an approved sales order against the seller's rules for sales orders (mantle.order.OrderChangeServices over
// OrderChanges.js, SalesOrderChanges.js and SalesApprovals.js): who decides a rule on an order decides the change that meets it, who
// wrote it only where the rule lets an order's author decide; what the change leaves alone is not asked again; applying checks the rules once more. SalesOrderChanges.spec.js has the
// changes without rules. Standalone: the spec's own organization, customer, products and users in spec-local groups.
// Run: ./moq test mr-mantle --spec SalesOrderChangeRules
const S = "mantle.order.OrderChangeServices."
const org = "SOC_RORG",
    customer = "SOC_RCUST",
    facility = "SOC_RFAC",
    since = "2000-01-01T00:00:00Z"
const find = (entity, conditions = {}) => ec.entity.find(entity).condition(conditions).disableAuthz()
const one = (entity, conditions) => find(entity, conditions).one()
const rows = (entity, conditions) => Array.from(find(entity, conditions).list())
const n = value => (value == null ? 0 : Number(String(value)))
const code = out => (/([A-Z][A-Z0-9_]+):/.exec(out.error || "") || [])[1] || (out.error ? "ERROR" : "")
const state = {}
let keySeq = 0

// a call as a user, in its own transaction so a refusal rolls back only itself: its result with its error text
function run(username, service, parameters) {
    login(username)
    ec.artifactExecution.disableAuthz()
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
function party(partyId, name, roleTypeId, typeId = "PtyOrganization") {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: typeId})
    if (typeId === "PtyOrganization") call("create#mantle.party.Organization", {partyId, organizationName: name})
    else call("create#mantle.party.Person", {partyId, firstName: name, lastName: "Spec"})
    if (roleTypeId) call("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
function account(partyId) {
    call("create#moqui.security.UserAccount", {
        userId: partyId,
        username: partyId.toLowerCase(),
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
}
function user(partyId, permissions, organizationPartyId = org) {
    call("create#moqui.security.UserGroup", {userGroupId: partyId + "_G"})
    for (const userPermissionId of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: partyId + "_G", userPermissionId, fromDate: since})
    party(partyId, partyId, null, "PtyPerson")
    account(partyId)
    call("create#moqui.security.UserGroupMember", {userId: partyId, userGroupId: partyId + "_G", fromDate: since})
    call("create#mantle.party.PartyRelationship", {
        fromPartyId: partyId,
        toPartyId: organizationPartyId,
        relationshipTypeEnumId: "PrtAgent",
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
    return partyId.toLowerCase()
}
// an approved order of [productId, quantity, unitAmount] lines
function salesOrder(lines) {
    const {orderId, orderPartSeqId} = call("mantle.order.OrderServices.create#Order", {
        vendorPartyId: org,
        customerPartyId: customer,
        currencyUomId: "USD",
        facilityId: facility
    })
    for (const [productId, quantity, unitAmount] of lines)
        call("mantle.order.OrderServices.add#OrderProductQuantity", {
            ...{orderId, orderPartSeqId, productId, quantity, unitAmount},
            requireInventory: false
        })
    call("mantle.order.OrderServices.place#Order", {orderId})
    call("mantle.order.OrderServices.approve#Order", {orderId})
    return orderId
}
const itemOf = (orderId, orderItemSeqId) => one("mantle.order.OrderItem", {orderId, orderItemSeqId})
const revisionOfOrder = orderId => n(one("mantle.order.OrderHeader", {orderId}).orderRevision || 1)
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        party(org, org, "OrgInternal")
        party(customer, "Change Rules Customer", "Customer")
        call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
            organizationPartyId: org,
            sourcePartyId: "DefaultSettings",
            baseCurrencyUomId: "USD"
        })
        call("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {
            organizationPartyId: org,
            filterDate: ec.user.nowTimestamp
        })
        state.requester = user("SOC_RREQUESTER", ["ORDER_CHANGE_REQUEST"])
        state.sales = user("SOC_RSALES", ["SALES_APPROVE"])
        state.salesChange = user("SOC_RCHANGE", ["SALES_VIEW", "SALES_ORDER_CHANGE", "ORDER_CHANGE_HOLD_RELEASE"])
        // who sets the rules, an approver of orders, one in the group a rule names, and one who may do it all
        state.configurer = user("SOC_RCONFIG", ["SALES_VIEW", "SALES_CONFIGURE"])
        state.orderApprover = user("SOC_RAPPROVER", ["SALES_VIEW", "SALES_ORDER_APPROVE"])
        state.manager = user("SOC_MANAGER", ["SALES_VIEW", "SALES_APPROVE", "SALES_ORDER_APPROVE"])
        state.all = user("SOC_RALL", [
            "SALES_VIEW",
            "SALES_APPROVE",
            "SALES_ORDER_APPROVE",
            "SALES_ORDER_CHANGE",
            "ORDER_CHANGE_HOLD_RELEASE"
        ])
        call("create#mantle.facility.Facility", {facilityId: facility, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: org})
        for (const productId of ["SOC_AR", "SOC_BR"])
            call("create#mantle.product.Product", {
                productId,
                productName: productId,
                productTypeEnumId: "PtAsset",
                assetTypeEnumId: "AstTpInventory",
                amountUomId: "OTH_ea",
                ownerPartyId: org
            })
        state.priceId = call("create#mantle.product.ProductPrice", {
            productId: "SOC_BR",
            vendorPartyId: org,
            pricePurposeEnumId: "PppPurchase",
            priceTypeEnumId: "PptCurrent",
            fromDate: since,
            minQuantity: 1,
            price: 7,
            priceUomId: "USD"
        }).productPriceId
        // who wrote a change may approve it, so that only the rules stand against it
        call("create#mantle.request.support.ServicePolicy", {
            organizationPartyId: org,
            orderChangeSelfApproval: "Y",
            fromDate: since
        })
        ec.artifactExecution.enableAuthz()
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

// The order rules of the seller while a test runs: any order approver from 100 USD, who may approve their own; the managers' group
// from a discount of 20 %. Work gets a function that sets another.
function withOrderRules(work) {
    const ids = []
    const set = values => {
        const made = run(
            state.configurer,
            "mantle.order.SalesApprovalServices.store#SalesApprovalPolicy",
            Object.assign({organizationPartyId: org, purposeEnumId: "SapOrder", changeReason: "Spec"}, values)
        )
        ids.push(made.approvalPolicyId)
    }
    set({ruleTypeEnumId: "SarAmount", thresholdAmount: 100, currencyUomId: "USD", selfApprovalAllowed: "Y"})
    set({ruleTypeEnumId: "SarDiscount", discountPercent: 20, approverUserGroupId: "SOC_MANAGER_G"})
    try {
        return work(set)
    } finally {
        for (const approvalPolicyId of ids)
            call("update#mantle.approval.ApprovalPolicy", {approvalPolicyId, thruDate: ec.user.nowTimestamp})
    }
}
// an approved order of 20 USD: two of SOC_B sold at 5 for 7, a discount it was approved with, and two of SOC_A at their price of 5
function discountedOrder() {
    const orderId = salesOrder([
        ["SOC_BR", 2, 5],
        ["SOC_AR", 2, 5]
    ])
    // the rules of its approval are done with its lines, which are written straight here
    ec.factory.waitWorkerPoolEmpty(100)
    const priced = (orderItemSeqId, calculatedUnitAmount, priceSource) =>
        call("update#mantle.order.OrderItem", {orderId, orderItemSeqId, calculatedUnitAmount, priceSource})
    priced("01", 7, "manual")
    priced("02", 5, "product-price")
    return orderId
}
const propose = (username, orderId, orderChangeKindEnumId, line, applyNow = false) =>
    run(username, S + "propose#OrderChange", {
        orderId,
        orderChangeKindEnumId,
        reason: "Spec",
        expectedOrderRevision: revisionOfOrder(orderId),
        applyNow,
        lines: [line]
    })
const decide = (username, change) =>
    run(username, S + "decide#OrderChange", {requestId: change.requestId, sourceRevision: change.sourceRevision})
const changeRead = (username, change) => run(username, S + "get#OrderChange", {requestId: change.requestId}).change
const applyNow = change => {
    const {preview} = run(state.salesChange, S + "preview#OrderChange", {requestId: change.requestId})
    const request = one("mantle.order.OrderChangeRequest", {requestId: change.requestId})
    return run(state.salesChange, S + "apply#OrderChange", {
        requestId: change.requestId,
        sourceRevision: change.sourceRevision,
        expectedOrderRevision: request.expectedOrderRevision,
        previewVersion: preview.previewVersion,
        confirmed: true,
        operationKey: "scr-" + change.requestId + "-" + ++keySeq
    })
}

feature("a change of an approved order is decided by who decides the order rules it meets, by who wrote it only where the rule says so", {
    when() {
        return withOrderRules(() => {
            const price = {orderItemSeqId: "02", proposedUnitAmount: 3}
            const discounted = discountedOrder()
            const own = propose(state.all, discounted, "OckPrice", price, true)
            const refusals = [state.sales, state.orderApprover, state.all].map(username => code(decide(username, own)))
            const asked = changeRead(state.manager, own)
            const decided = decide(state.manager, own)
            const applied = applyNow(own)
            // the total the change would make passes the amount rule, which lets an author approve their own order
            const large = discountedOrder()
            const more = propose(state.all, large, "OckQuantity", {orderItemSeqId: "02", quantity: 30}, true)
            const moreRead = changeRead(state.orderApprover, more)
            // the service policy's own setting is not asked where a rule is met
            const policy = {organizationPartyId: org, fromDate: since}
            const {servicePolicyId} = one("mantle.request.support.ServicePolicy", policy)
            const allow = orderChangeSelfApproval =>
                call("update#mantle.request.support.ServicePolicy", {servicePolicyId, orderChangeSelfApproval})
            allow("N")
            const moreOwn = decide(state.all, more)
            allow("Y")
            const larger = discountedOrder()
            const other = propose(state.all, larger, "OckQuantity", {orderItemSeqId: "02", quantity: 30})
            const moreDecided = decide(state.orderApprover, other)
            // who decided it still reads it
            const moreAfter = changeRead(state.orderApprover, other)
            // more of a line sold at a discount is more of the discount
            const raised = propose(state.requester, discountedOrder(), "OckQuantity", {orderItemSeqId: "01", quantity: 3})
            // what the change leaves as it was and a cancel ask nobody
            const quiet = discountedOrder()
            const twice = run(state.requester, S + "save#OrderChange", {
                orderId: quiet,
                orderChangeKindEnumId: "OckPrice",
                lines: [6, 4].map(proposedUnitAmount => ({orderItemSeqId: "02", proposedUnitAmount}))
            })
            const cancel = propose(state.requester, quiet, "OckCancel", {orderItemSeqId: "01", quantity: 1})
            const untouched = propose(state.all, quiet, "OckQuantity", {orderItemSeqId: "02", quantity: 3}, true)
            return {
                own,
                refusals,
                asked,
                decided,
                applied,
                more,
                moreOwn,
                moreRead,
                moreDecided,
                moreAfter,
                raisedRules: changeRead(state.requester, raised).rules,
                cancelRules: changeRead(state.requester, cancel).rules,
                untouched,
                twice,
                quantity: n(itemOf(quiet, "02").quantity)
            }
        })
    },
    then(r) {
        r.own.error === "" && r.own.outcome === "waiting"
        r.own.reason === "Discount at or beyond 20 %: SOC_MANAGER_G"
        r.refusals == ["PERMISSION_DENIED", "APPROVER_INVALID", "SELF_APPROVAL"]
        r.asked.rules.length === 1 && r.asked.rules[0].state === "requested" && r.asked.actions.decide.allowed
        r.decided.error === "" && r.decided.complete === true
        r.applied.error === ""
        r.more.outcome === "waiting" && r.more.reason.startsWith("Total at or above")
        r.moreOwn.error === "" && r.moreOwn.complete === true
        r.moreRead.rules[0].inputsText.includes("160.00")
        r.moreDecided.error === "" && r.moreAfter.state === "approved"
        r.raisedRules.length === 1 && r.raisedRules[0].ruleText.startsWith("Discount")
        r.cancelRules.length === 0
        code(r.twice) === "LINE_REPEATED"
        r.untouched.outcome === "applied" && r.quantity === 3
    }
})

feature("a change is checked against the order rules again when it is applied: one set since, a price that moved", {
    when() {
        return withOrderRules(set => {
            const orderId = discountedOrder()
            const change = propose(state.requester, orderId, "OckPrice", {orderItemSeqId: "02", proposedUnitAmount: 4.5})
            const first = decide(state.sales, change)
            set({ruleTypeEnumId: "SarDiscount", discountPercent: 5, approverUserGroupId: "SOC_MANAGER_G"})
            const refused = applyNow(change)
            const waiting = changeRead(state.manager, change)
            const second = decide(state.manager, change)
            const applied = applyNow(change)
            // a new line at the price of the day: approved at one total, it is asked again at another
            const added = propose(state.requester, discountedOrder(), "OckQuantity", {productId: "SOC_BR", quantity: 20})
            const addedDecided = decide(state.orderApprover, added)
            const setPrice = value =>
                call("update#mantle.product.ProductPrice", {productPriceId: state.priceId, price: value})
            setPrice(9)
            try {
                const moved = applyNow(added)
                const movedState = changeRead(state.orderApprover, added).state
                const again = decide(state.orderApprover, added)
                return {
                    ...{first, refused, waiting, second, applied, added, addedDecided, moved, movedState, again},
                    movedApplied: applyNow(added)
                }
            } finally {
                setPrice(7)
            }
        })
    },
    then(r) {
        r.first.error === "" && r.first.complete === true
        code(r.refused) === "NOT_APPROVED" && r.refused.error.includes("Discount at or beyond 5 %: SOC_MANAGER_G")
        r.waiting.state === "requested" && r.waiting.actions.decide.allowed
        r.second.error === "" && r.applied.error === ""
        r.added.error === "" && r.addedDecided.error === ""
        code(r.moved) === "NOT_APPROVED" && r.movedState === "requested"
        r.again.error === "" && r.movedApplied.error === ""
    }
})

feature("a charge is added to an approved order by a proposed change: checked, told, judged by the new total, and a line of the order", {
    when() {
        const orderId = discountedOrder()
        const charge = {itemTypeEnumId: "ItemShipping", itemDescription: "Freight", proposedUnitAmount: 90.004}
        const wrong = [
            {itemTypeEnumId: "ItemDiscount"},
            {proposedUnitAmount: 0},
            {proposedUnitAmount: -5},
            {proposedUnitAmount: "x"},
            {itemDescription: " "}
        ].map(values => code(propose(state.requester, orderId, "OckCharge", Object.assign({}, charge, values))))
        const ruled = withOrderRules(() => {
            const change = propose(state.requester, orderId, "OckCharge", charge)
            const noRight = code(decide(state.sales, change))
            const {preview} = run(state.salesChange, S + "preview#OrderChange", {requestId: change.requestId})
            return {change, noRight, preview, decided: decide(state.orderApprover, change), applied: applyNow(change)}
        })
        const line = rows("mantle.order.OrderItem", {orderId}).find(row => row.itemTypeEnumId === "ItemShipping")
        // a store works out its shipping itself, unless the part has that turned off; a fee is charged there too
        const storeId = discountedOrder()
        call("create#mantle.product.store.ProductStore", {productStoreId: "SOC_RSTORE", organizationPartyId: org})
        call("update#mantle.order.OrderHeader", {orderId: storeId, productStoreId: "SOC_RSTORE"})
        const options = () =>
            run(state.salesChange, S + "get#OrderChangeOptions", {orderId: storeId}).chargeOptions.map(row => row.value)
        const calculated = {
            options: options(),
            shipping: code(propose(state.requester, storeId, "OckCharge", charge)),
            fee: propose(state.requester, storeId, "OckCharge", Object.assign({}, charge, {itemTypeEnumId: "ItemFee"})).error
        }
        call("update#mantle.order.OrderPart", {orderId: storeId, orderPartSeqId: "01", disableShippingCalc: "Y"})
        const entered = {options: options(), shipping: propose(state.requester, storeId, "OckCharge", charge).error}
        // a finished part takes no charge
        const doneId = discountedOrder()
        const late = propose(state.requester, doneId, "OckCharge", charge)
        call("update#mantle.order.OrderPart", {orderId: doneId, orderPartSeqId: "01", statusId: "OrderCompleted"})
        return {
            wrong,
            ruled,
            line,
            total: n(one("mantle.order.OrderHeader", {orderId}).grandTotal),
            calculated,
            entered,
            late: run(state.salesChange, S + "preview#OrderChange", {requestId: late.requestId}).preview.conflicts
        }
    },
    then(r) {
        r.wrong == ["ITEM_TYPE_INVALID", "AMOUNT_INVALID", "AMOUNT_INVALID", "AMOUNT_INVALID", "DESCRIPTION_REQUIRED"]
        r.ruled.change.error === "" && r.ruled.noRight === "PERMISSION_DENIED"
        r.ruled.preview.lines[0].afterText === "New charge: Freight at $90.00"
        r.ruled.preview.lines[0].productText === "Freight"
        r.ruled.preview.rules.length === 1 && r.ruled.preview.rules[0].inputsText.includes("110.00")
        r.ruled.decided.error === "" && r.ruled.applied.error === ""
        r.line.itemDescription === "Freight" && n(r.line.unitAmount) === 90 && n(r.line.quantity) === 1
        r.total === 110
        r.calculated.options == ["ItemFee", "ItemMiscCharge"] && r.entered.options.includes("ItemShipping")
        r.calculated.shipping === "SHIPPING_CALCULATED" && r.calculated.fee === ""
        r.entered.shipping === ""
        r.late.some(row => row.code === "PART_FINISHED")
    }
})
