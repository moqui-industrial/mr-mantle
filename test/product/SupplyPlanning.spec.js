// The shared supply plan (impl-manufacturing P13, design-crosscut CX-PLANNING and §3.20, design-manufacturing §10.3's
// shortage to finished stock): a sales demand for a made product yields a make suggestion dated by its BOM's lead and
// preparation days, a make suggestion for its non-phantom sub-assembly netted against its own stock, and buy suggestions for
// the components, a phantom's blown through; a kit's sales demand counts as its components' and a kit assembly run is shown
// and not netted; held stock is a pending-release line, netted only by the schedule's option within the lead time; an
// obsolete product and one with no source are exceptions; converting the make suggestion creates a draft run with its lines,
// its RequirementSupply link (and no WorkRequirementFulfillment, which is for work requirements, R25 revised), a second conversion answers that run, a buy
// suggestion is the buyer's (Replenishment.spec), and a
// superseded plan is refused; a run nets the draft run on its line; a second facility's surplus is a transfer; and the
// permissions and the organization are checked. The users are in spec-local groups.
// a method is released by another METHOD_APPROVE holder than who wrote its draft (WakBomRelease, WakRoutingRelease)
const methods = () => ec.resource.script("component://mr-mantle/test/work/MethodReleaseLib.js")
const S = "mantle.product.SupplyPlanningServices.",
    B = "mantle.product.BomServices.",
    R = "mantle.work.RoutingServices."
const org = "SPL_ORG",
    other = "SPL_OTHER",
    warehouse = "SPL_WH",
    line = "SPL_LINE",
    second = "SPL_WH2",
    supplier = "SPL_SUPPLIER",
    customer = "SPL_CUSTOMER"
const find = (entity, conditions = {}) => ec.entity.find(entity).condition(conditions).disableAuthz()
const one = (entity, conditions) => find(entity, conditions).one()
const rows = (entity, conditions) => Array.from(find(entity, conditions).list())
const n = value => (value == null ? 0 : Number(String(value)))
const since = "2000-01-01T00:00:00Z"
const dayMs = 86400000
const msOf = value => (/^-?\d+$/.test(String(value)) ? Number(value) : Date.parse(String(value)))
const state = {}
let keySeq = 0
const key = () => "spl-op-" + ++keySeq

// signed in without a password: login() checks its hash, some 17 ms a time, and this spec signs in hundreds of times
function signIn(username) {
    if (!ec.user.internalLoginUser(username)) throw new Error("No sign-in of " + username + ": " + ec.message.getErrorsString())
    ec.artifactExecution.disableAuthz()
}
function as(username, action) {
    signIn(username)
    try {
        return action()
    } finally {
        ec.message.clearErrors()
        signIn("john.doe")
    }
}
// a call's result with its error text ("" when it succeeds), in its own transaction so a refusal rolls back only itself
function invoke(service, parameters) {
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
const run = (username, service, parameters) => as(username, () => invoke(service, parameters))
function user(partyId, permissions, organizationPartyId = org) {
    call("create#moqui.security.UserGroup", {userGroupId: partyId + "_G"})
    if (permissions.includes("SUPPLY_PLAN_RUN"))
        ec.resource.script("component://mr-mantle/test/ServiceGrants.js").services(partyId + "_G", [S + "run#SupplyPlan"],
            ["MANTLE_USER_ORG", "MANTLE_STOCK_FACILITY"])
    for (const userPermissionId of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: partyId + "_G", userPermissionId, fromDate: since})
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId, firstName: partyId})
    call("create#moqui.security.UserAccount", {
        userId: partyId,
        username: partyId.toLowerCase(),
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    call("create#moqui.security.UserGroupMember", {userId: partyId, userGroupId: partyId + "_G", fromDate: since})
    call("create#mantle.party.PartyRelationship", {
        fromPartyId: partyId,
        toPartyId: organizationPartyId,
        relationshipTypeEnumId: "PrtAgent",
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
}
function receive(productId, quantity, facilityId = warehouse, statusId = "AstAvailable") {
    return call("create#mantle.product.asset.Asset", {
        productId,
        facilityId,
        ownerPartyId: org,
        assetTypeEnumId: "AstTpInventory",
        statusId,
        hasQuantity: "Y",
        quantityOnHandTotal: quantity,
        availableToPromiseTotal: statusId === "AstAvailable" ? quantity : 0
    }).assetId
}
// a BOM of the product with its lines, released
function bom(productId, items, header = {}) {
    const created = call(
        B + "store#Bom",
        Object.assign({productId, organizationPartyId: org, changeReason: "Spec method"}, header)
    )
    const productBomId = created.productBom.productBomId
    for (const item of items) call(B + "store#BomItem", Object.assign({productBomId, changeReason: "Spec line"}, item))
    const detail = call(B + "get#BomDetail", {productBomId})
    methods().release(B + "release#BomDraft", {productBomId, expectedRevision: detail.expectedRevision, changeReason: "Spec release"})
    return productBomId
}
function salesOrder(orderId, productId, quantity, requiredByDate, vendorPartyId = org, facilityId = warehouse) {
    call("create#mantle.order.OrderHeader", {orderId, statusId: "OrderApproved", currencyUomId: "USD"})
    call("create#mantle.order.OrderPart", {
        orderId,
        orderPartSeqId: "01",
        vendorPartyId,
        customerPartyId: customer,
        facilityId,
        statusId: "OrderApproved"
    })
    call("create#mantle.order.OrderItem", {
        orderId,
        orderPartSeqId: "01",
        orderItemSeqId: "01",
        productId,
        quantity,
        unitAmount: 10,
        requiredByDate
    })
}
const plan = (username, parameters = {}) =>
    run(username, S + "run#SupplyPlan", Object.assign({organizationPartyId: org, facilityIds: [warehouse]}, parameters))
const read = (username, parameters = {}) =>
    run(username, S + "get#SupplyPlan", Object.assign({organizationPartyId: org, facilityIds: [warehouse]}, parameters))
const byProduct = (answer, productId, methodEnumId) =>
    (answer.suggestions || []).find(row => row.productId === productId && (!methodEnumId || row.methodEnumId === methodEnumId)) ||
    {}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of [org, other]) {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            call("create#mantle.party.Organization", {partyId, organizationName: partyId})
            call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
        }
        for (const [partyId, roleTypeId] of [
            [supplier, "Supplier"],
            [customer, "Customer"]
        ]) {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            call("create#mantle.party.Organization", {partyId, organizationName: partyId})
            call("create#mantle.party.PartyRole", {partyId, roleTypeId})
        }
        user("SPL_METHOD", ["METHOD_VIEW", "METHOD_EDIT", "METHOD_APPROVE", "METHOD_RESOURCES"])
        user("SPL_PLANNER", ["SUPPLY_PLAN_RUN", "PRODUCTION_PLAN", "PRODUCTION_VIEW", "METHOD_VIEW"])
        user("SPL_RUNNER", ["SUPPLY_PLAN_RUN", "METHOD_VIEW"])
        user("SPL_NOMETHOD", ["SUPPLY_PLAN_RUN"])
        user("SPL_READER", ["PRODUCTION_VIEW"])
        user("SPL_NONE", ["STOCK_ISSUE"])
        // each works for the other organization; an area's administration reaches every organization
        for (const area of ["MANUFACTURING", "PURCHASING", "WAREHOUSE"]) {
            user("SPL_" + area, ["SUPPLY_PLAN_VIEW", "PRODUCTION_PLAN", "PURCHASE_ORDER_EDIT"], other)
            ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea("SPL_" + area + "_G", area)
        }
        user("SPL_OUTSIDER", ["SUPPLY_PLAN_RUN", "PRODUCTION_PLAN", "PRODUCTION_VIEW", "METHOD_VIEW"], other)
        for (const facilityId of [warehouse, second])
            call("create#mantle.facility.Facility", {facilityId, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: org})
        call("create#mantle.facility.Facility", {
            facilityId: line,
            facilityTypeEnumId: "FcTpLine",
            ownerPartyId: org,
            parentFacilityId: warehouse
        })
        for (const productId of ["SPL_FIN", "SPL_SUB", "SPL_PH", "SPL_RM_A", "SPL_RM_C", "SPL_RM_D", "SPL_OBS", "SPL_NOSRC"])
            call("create#mantle.product.Product", {
                productId,
                productName: productId,
                productTypeEnumId: "PtAsset",
                assetTypeEnumId: "AstTpInventory",
                amountUomId: "OTH_ea",
                ownerPartyId: org,
                statusId: productId === "SPL_OBS" ? "PrdObsolete" : "PrdActive"
            })
        call("create#mantle.product.Product", {
            productId: "SPL_KIT",
            productName: "Spec kit",
            productTypeEnumId: "PtPickAssembly",
            ownerPartyId: org
        })
        call("create#mantle.product.ProductAssoc", {
            productId: "SPL_KIT",
            toProductId: "SPL_RM_A",
            productAssocTypeEnumId: "PatMfgBom",
            fromDate: since,
            quantity: 1
        })
        for (const productId of ["SPL_RM_A", "SPL_RM_C", "SPL_RM_D", "SPL_OBS"])
            call("create#mantle.product.ProductPrice", {
                productId,
                vendorPartyId: supplier,
                pricePurposeEnumId: "PppPurchase",
                priceTypeEnumId: "PptCurrent",
                fromDate: since,
                price: 1,
                priceUomId: "USD"
            })
        ec.artifactExecution.enableAuthz()
        // the methods: SPL_FIN of a raw material, a phantom and a sub-assembly that has its own BOM, on a routing at the line
        as("spl_method", () => {
            call(R + "store#WorkCenter", {
                organizationPartyId: org,
                facilityId: line,
                efficiencyPercent: 100,
                changeReason: "Spec"
            })
            const route = call(R + "store#Routing", {
                organizationPartyId: org,
                workEffortName: "Spec finish",
                changeReason: "Spec"
            })
            const routeId = route.routing.workEffortId
            call(R + "store#RoutingOperation", {
                workEffortId: routeId,
                workEffortName: "Assemble",
                sequenceNum: 10,
                estimatedWorkTime: 6,
                timeUomId: "TF_min",
                methodBatchQuantity: 1,
                methodQuantityUomId: "OTH_ea",
                methodWorkCenterId: line,
                changeReason: "Spec operation"
            })
            const detail = call(R + "get#RoutingDetail", {workEffortId: routeId})
            methods().release(R + "release#RoutingDraft", {
                workEffortId: routeId,
                expectedRevision: detail.expectedRevision,
                changeReason: "Spec"
            })
            bom("SPL_SUB", [{productId: "SPL_RM_D", quantity: 2}], {leadTimeDays: 2})
            bom("SPL_PH", [{productId: "SPL_RM_C", quantity: 3}], {isPhantom: "Y"})
            state.finBom = bom(
                "SPL_FIN",
                [
                    {productId: "SPL_RM_A", quantity: 2},
                    {productId: "SPL_PH", quantity: 1},
                    {productId: "SPL_SUB", quantity: 1}
                ],
                {routingWorkEffortId: routeId, leadTimeDays: 3, prepareDays: 1}
            )
        })
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        state.requiredMs = Date.now() + 10 * dayMs
        // one box of five, planned by the piece
        call("create#moqui.basic.Uom", {uomId: "SPL_bx5", abbreviation: "bx5", uomTypeEnumId: "UT_OTHER_MEASURE"})
        call("create#moqui.basic.UomConversion", {uomId: "SPL_bx5", toUomId: "OTH_ea", conversionFactor: 5})
        salesOrder("SPL_SO_FIN", "SPL_FIN", 1, new Date(state.requiredMs))
        call("update#mantle.order.OrderItem", {orderId: "SPL_SO_FIN", orderItemSeqId: "01", quantityUomId: "SPL_bx5"})
        salesOrder("SPL_SO_KIT", "SPL_KIT", 2, new Date(state.requiredMs))
        salesOrder("SPL_SO_OBS", "SPL_OBS", 1, new Date(state.requiredMs))
        salesOrder("SPL_SO_NOSRC", "SPL_NOSRC", 1, new Date(state.requiredMs))
        receive("SPL_SUB", 1)
        receive("SPL_RM_A", 3)
        receive("SPL_RM_C", 20, second)
        // two of the sub-assembly held for an inspection due tomorrow
        const held = receive("SPL_SUB", 2, warehouse, "AstQuarantine")
        call("create#mantle.product.quality.QualityInspection", {
            organizationPartyId: org,
            facilityId: warehouse,
            statusId: "QiDraft",
            productId: "SPL_SUB",
            assetId: held,
            quantity: 2,
            heldQuantity: 2,
            dueDate: new Date(Date.now() + dayMs)
        })
        // a kit assembly run consuming the raw material: shown, not netted
        call("create#mantle.work.effort.WorkEffort", {
            workEffortId: "SPL_KIT_RUN",
            workEffortTypeEnumId: "WetTask",
            purposeEnumId: "WepPickAssembly",
            statusId: "WeInProgress",
            facilityId: warehouse,
            ownerPartyId: org
        })
        call("create#mantle.work.effort.WorkEffortProduct", {
            workEffortId: "SPL_KIT_RUN",
            productId: "SPL_RM_A",
            typeEnumId: "WeptConsume",
            fromDate: since,
            estimatedQuantity: 50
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

feature("a sales demand yields a make suggestion, the sub-assembly netted against its stock, and buys for the components", {
    when() {
        const ran = plan("spl_planner")
        const answer = read("spl_planner")
        state.firstRunId = ran.planningRunId
        state.answer = answer
        const fin = byProduct(answer, "SPL_FIN")
        state.finSuggestionId = fin.planningSuggestionId
        state.subSuggestionId = byProduct(answer, "SPL_SUB").planningSuggestionId
        state.buySuggestionId = byProduct(answer, "SPL_RM_A").planningSuggestionId
        const requirement = one("mantle.request.requirement.Requirement", {requirementId: fin.requirementId})
        const party = rows("mantle.request.requirement.RequirementParty", {requirementId: fin.requirementId})
        const orderItems = rows("mantle.request.requirement.RequirementOrderItem", {requirementId: fin.requirementId})
        return {ran, answer, fin, requirement, party, orderItems}
    },
    then({ran, answer, fin, requirement, party, orderItems}) {
        ran.error == ""
        answer.run.isCurrent == true
        answer.run.stale == false
        fin.methodEnumId == "PsmMake"
        fin.quantity == "5"
        fin.planningLevel == 0
        fin.productBomId == state.finBom
        // the required date less 3 lead and 1 preparation days
        Math.round((state.requiredMs - msOf(fin.releaseDate)) / dayMs) == 4
        byProduct(answer, "SPL_SUB").methodEnumId == "PsmMake"
        byProduct(answer, "SPL_SUB").quantity == "4"
        byProduct(answer, "SPL_SUB").planningLevel == 1
        byProduct(answer, "SPL_SUB").pendingReleaseQuantity == "2"
        // 5 × 2 for the make and 2 for the kit, less 3 on hand; the kit assembly run's 50 is not netted
        byProduct(answer, "SPL_RM_A").methodEnumId == "PsmBuy"
        byProduct(answer, "SPL_RM_A").quantity == "9"
        byProduct(answer, "SPL_RM_A").supplierPartyId == supplier
        // the phantom blown through: 5 × 3
        byProduct(answer, "SPL_RM_C").quantity == "15"
        byProduct(answer, "SPL_PH").productId == null
        // the sub-assembly's shortage exploded at its own level: 4 × 2
        byProduct(answer, "SPL_RM_D").quantity == "8"
        byProduct(answer, "SPL_RM_D").planningLevel == 2
        requirement.statusId == "RqmtStProposed"
        requirement.quantityUomId == "OTH_ea"
        requirement.organizationPartyId == org
        !party.some(row => row.roleTypeId == "OrgInternal")
        orderItems.map(row => row.orderId) == ["SPL_SO_FIN"]
        answer.pendingRelease.some(row => row.productId == "SPL_SUB" && row.quantity == "2" && row.nettedText == "Not netted")
    }
})

feature("an obsolete product and a product with no source are exceptions, never a silent zero", {
    when() {
        return {obsolete: byProduct(state.answer, "SPL_OBS"), noSource: byProduct(state.answer, "SPL_NOSRC")}
    },
    then({obsolete, noSource}) {
        obsolete.exceptionCode == "PRODUCT_NOT_USABLE"
        obsolete.canConvert == false
        obsolete.statusId == "PssException"
        noSource.exceptionCode == "NO_SOURCE"
        noSource.quantity == "1"
    }
})

feature("a suggestion of another organization's plan is not shown through this one's", {
    when() {
        const E = "mantle.request.requirement."
        call("create#" + E + "PlanningRun", {planningRunId: "SPL_FOREIGN_RUN", organizationPartyId: other})
        call("create#" + E + "PlanningSuggestion", {
            planningSuggestionId: "SPL_FOREIGN",
            planningRunId: "SPL_FOREIGN_RUN",
            productId: "SPL_RM_A",
            quantity: 7,
            provenanceJson: JSON.stringify([{kind: "salesOrder", label: "Theirs", quantity: 7, orderId: "SPL_THEIR_ORDER"}])
        })
        const answer = read("spl_reader", {planningSuggestionId: "SPL_FOREIGN"})
        return {error: answer.error, selected: answer.selected ?? null, lines: answer.demandSupply || [], text: JSON.stringify(answer)}
    },
    then({error, selected, lines, text}) {
        error == "" && selected == null && lines.length == 0
        !text.includes("SPL_THEIR_ORDER")
    }
})

feature("the demand and supply of a suggestion explain it, the kit assembly run shown and not netted", {
    when() {
        const answer = read("spl_reader", {planningSuggestionId: state.buySuggestionId})
        return {answer, kinds: answer.demandSupply.map(row => row.kindText + ":" + row.quantity + ":" + row.nettedText)}
    },
    then({answer, kinds}) {
        answer.error == ""
        answer.selected.productId == "SPL_RM_A"
        kinds.includes("Planned make:10:Netted")
        kinds.includes("Kit on sales order:2:Netted")
        kinds.includes("On hand:3:Netted")
        kinds.includes("Kit assembly material:50:Not netted")
        answer.canRun == false
        answer.suggestions.every(row => row.canConvert == false)
    }
})

feature("converting the make suggestion creates a draft run with its supply links; a second conversion answers that run", {
    when() {
        const converted = run("spl_planner", S + "convert#PlanningSuggestions", {
            operationKey: key(),
            planningSuggestionIds: [state.finSuggestionId, state.buySuggestionId]
        })
        const again = run("spl_planner", S + "convert#PlanningSuggestions", {
            operationKey: key(),
            planningSuggestionIds: [state.finSuggestionId]
        })
        const made = (converted.results || []).find(row => row.planningSuggestionId === state.finSuggestionId) || {}
        const buy = (converted.results || []).find(row => row.planningSuggestionId === state.buySuggestionId) || {}
        const runRow = one("mantle.work.production.WorkEffortAndProduction", {workEffortId: made.workEffortId})
        const lines = rows("mantle.work.production.ProductionRunLine", {workEffortId: made.workEffortId})
        const supply = rows("mantle.request.requirement.RequirementSupply", {requirementId: made.requirementId})
        const requirement = one("mantle.request.requirement.Requirement", {requirementId: made.requirementId})
        const fulfillment = rows("mantle.request.requirement.WorkRequirementFulfillment", {requirementId: made.requirementId})
        state.workEffortId = made.workEffortId
        return {converted, again, made, buy, runRow, lines, supply, requirement, fulfillment}
    },
    then({converted, again, made, buy, runRow, lines, supply, requirement, fulfillment}) {
        converted.error == ""
        converted.createdCount == 1
        converted.failedCount == 1
        made.resultCode == "CREATED"
        // a buy is converted by a buyer (PURCHASE_ORDER_EDIT; impl-purchasing P14a, Replenishment.spec)
        buy.ok == false
        buy.reasonCode == "PERMISSION_DENIED"
        runRow.purposeEnumId == "WepProductionRun"
        runRow.statusId == "WeInPlanning"
        runRow.facilityId == line
        runRow.ownerPartyId == org
        runRow.demandRequirementId == made.requirementId
        runRow.demandOrderId == "SPL_SO_FIN"
        lines.some(row => row.lineRoleEnumId == "PrlrOutput" && n(row.quantity) == 5)
        lines.some(row => row.productId == "SPL_SUB" && n(row.quantity) == 5)
        supply.length == 1
        // the run covers the requirement's quantity: its RequirementSupply link alone (R25 revised)
        fulfillment.length == 0
        supply[0].workEffortId == made.workEffortId
        supply[0].supplyTypeEnumId == "RstProductionRun"
        n(supply[0].quantity) == 5
        requirement.statusId == "RqmtStOrdered"
        again.existingCount == 1
        again.results[0].workEffortId == made.workEffortId
    }
})

feature("conversion needs PRODUCTION_PLAN, a run needs SUPPLY_PLAN_RUN, and another organization's plan is unavailable", {
    when() {
        return {
            runner: run("spl_runner", S + "convert#PlanningSuggestions", {
                operationKey: key(),
                planningSuggestionIds: [state.subSuggestionId]
            }),
            reader: plan("spl_reader"),
            none: read("spl_none"),
            outsider: read("spl_outsider"),
            outsiderRun: run("spl_outsider", S + "get#SupplyPlan", {planningRunId: state.firstRunId}),
            outsiderConvert: run("spl_outsider", S + "convert#PlanningSuggestions", {
                operationKey: key(),
                planningSuggestionIds: [state.subSuggestionId]
            })
        }
    },
    then({runner, reader, none, outsider, outsiderRun, outsiderConvert}) {
        runner.error.includes("PERMISSION_DENIED")
        reader.error.includes("PERMISSION_DENIED")
        none.error.includes("PERMISSION_DENIED")
        outsider.error.includes("RECORD_UNAVAILABLE")
        outsiderRun.error.includes("RECORD_UNAVAILABLE")
        outsiderConvert.results[0].reasonCode == "RECORD_UNAVAILABLE"
    }
})

feature("an administrator of Manufacturing or of Purchasing reads every organization's plan, and converts what is their area's", {
    when() {
        const readAs = username => read(username, {planningSuggestionId: state.subSuggestionId})
        const convert = (username, planningSuggestionId) =>
            run(username, S + "convert#PlanningSuggestions", {operationKey: key(), planningSuggestionIds: [planningSuggestionId]})
        return {
            making: readAs("spl_manufacturing"),
            buying: readAs("spl_purchasing"),
            keeping: readAs("spl_warehouse"),
            makerBuys: convert("spl_manufacturing", state.buySuggestionId),
            buyerMakes: convert("spl_purchasing", state.subSuggestionId)
        }
    },
    then({making, buying, keeping, makerBuys, buyerMakes}) {
        making.error == ""
        making.canConvertMake == true && making.canConvertBuy == false
        buying.error == ""
        buying.canConvertBuy == true && buying.canConvertMake == false
        keeping.error.includes("RECORD_UNAVAILABLE")
        makerBuys.results[0].reasonCode == "RECORD_UNAVAILABLE"
        buyerMakes.results[0].reasonCode == "RECORD_UNAVAILABLE"
    }
})

feature("a new run nets the draft run on the line and supersedes the last, whose suggestions are refused as stale", {
    when() {
        const ran = plan("spl_planner")
        const answer = read("spl_planner")
        const stale = run("spl_planner", S + "convert#PlanningSuggestions", {
            operationKey: key(),
            planningSuggestionIds: [state.subSuggestionId]
        })
        const firstRun = one("mantle.request.requirement.PlanningRun", {planningRunId: state.firstRunId})
        const oldSub = one("mantle.request.requirement.PlanningSuggestion", {planningSuggestionId: state.subSuggestionId})
        state.secondSub = byProduct(answer, "SPL_SUB")
        return {ran, answer, stale, firstRun, oldSub}
    },
    then({ran, answer, stale, firstRun, oldSub}) {
        ran.error == ""
        answer.run.revision == 2
        byProduct(answer, "SPL_FIN").productId == null
        // the draft run's material is the sub-assembly's demand now: 5, less 1 on hand
        byProduct(answer, "SPL_SUB").quantity == "4"
        byProduct(answer, "SPL_SUB").requirementId == oldSub.requirementId
        byProduct(answer, "SPL_RM_A").quantity == "9"
        stale.results[0].reasonCode == "PLAN_STALE"
        firstRun.isCurrent == "N"
        firstRun.supersededByRunId == ran.planningRunId
        oldSub.statusId == "PssSuperseded"
    }
})

feature("the schedule's option nets held quantity whose inspection is due within the lead time; off, it is not netted", {
    when() {
        const reader = run("spl_reader", S + "store#PlanSchedule", {organizationPartyId: org, netHeldQuantity: "Y"})
        const stored = run("spl_planner", S + "store#PlanSchedule", {
            organizationPartyId: org,
            facilityIds: [warehouse],
            intervalHours: 24,
            netHeldQuantity: "Y",
            changeReason: "Net held stock due within the lead time"
        })
        plan("spl_planner")
        const netted = read("spl_planner")
        state.planScheduleId = stored.planScheduleId
        run("spl_planner", S + "store#PlanSchedule", {planScheduleId: stored.planScheduleId, netHeldQuantity: "N"})
        plan("spl_planner")
        const plain = read("spl_planner")
        return {reader, stored, netted, plain}
    },
    then({reader, stored, netted, plain}) {
        reader.error.includes("PERMISSION_DENIED")
        stored.error == ""
        stored.schedule.netHeldQuantity == "Y"
        stored.schedule.active == "N"
        netted.run.netHeldQuantity == "Y"
        // 5 less 1 on hand and the 2 held, due tomorrow within the two lead days
        byProduct(netted, "SPL_SUB").quantity == "2"
        byProduct(plain, "SPL_SUB").quantity == "4"
        plain.schedule.netHeldQuantity == "N"
    }
})

feature("a second facility's surplus is a transfer suggestion, shown and not converted here", {
    when() {
        const ran = plan("spl_planner", {facilityIds: [warehouse, second]})
        const answer = read("spl_planner", {facilityIds: [warehouse, second]})
        const transfer = byProduct(answer, "SPL_RM_C", "PsmTransfer")
        const converted = run("spl_planner", S + "convert#PlanningSuggestions", {
            operationKey: key(),
            planningSuggestionIds: [transfer.planningSuggestionId]
        })
        return {ran, transfer, converted, buys: answer.suggestions.filter(row => row.productId === "SPL_RM_C").length}
    },
    then({ran, transfer, converted, buys}) {
        ran.error == ""
        transfer.facilityId == warehouse
        transfer.sourceFacilityId == second
        transfer.quantity == "15"
        buys == 1
        converted.results[0].reasonCode == "METHOD_NOT_CONVERTED"
    }
})

feature("an active schedule that is due runs as the user who kept it, and its next run moves on by its interval", {
    when() {
        const stored = run("spl_planner", S + "store#PlanSchedule", {
            planScheduleId: state.planScheduleId,
            intervalHours: 12,
            active: "Y",
            nextRunDate: new Date(Date.now() - 60000)
        })
        const ran = invoke(S + "run#ScheduledSupplyPlans", {})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const mine = (ran.results || []).find(row => row.organizationPartyId === org) || {}
        const planningRun = one("mantle.request.requirement.PlanningRun", {planningRunId: mine.planningRunId || "_NA_"})
        const schedule = scheduleRowOf(state.planScheduleId)
        run("spl_planner", S + "store#PlanSchedule", {planScheduleId: state.planScheduleId, active: "N"})
        return {stored, ran, mine, planningRun, schedule}
    },
    then({stored, ran, mine, planningRun, schedule}) {
        stored.error == ""
        ran.error == ""
        mine.error == null
        planningRun.scheduled == "Y"
        planningRun.startedByUserId == "SPL_PLANNER"
        schedule.lastPlanningRunId == mine.planningRunId
        msOf(schedule.nextRunDate) > Date.now() + 11 * 3600000
    }
})

feature("a reservation's unavailable part and a transfer in transit are each counted once", {
    when() {
        for (const productId of ["SPL_RES", "SPL_TR"]) {
            call("create#mantle.product.Product", {
                productId,
                productName: productId,
                productTypeEnumId: "PtAsset",
                assetTypeEnumId: "AstTpInventory",
                amountUomId: "OTH_ea",
                ownerPartyId: org,
                statusId: "PrdActive"
            })
            call("create#mantle.product.ProductPrice", {
                productId,
                vendorPartyId: supplier,
                pricePurposeEnumId: "PppPurchase",
                priceTypeEnumId: "PptCurrent",
                fromDate: since,
                price: 1,
                priceUomId: "USD"
            })
        }
        // 10 ordered and reserved against 6 on hand: 4 not available, the asset's available to promise -4 (as
        // reserve#AssetForOrderItem leaves it)
        salesOrder("SPL_SO_RES", "SPL_RES", 10, new Date(state.requiredMs))
        const reservedAsset = call("create#mantle.product.asset.Asset", {
            productId: "SPL_RES",
            facilityId: warehouse,
            ownerPartyId: org,
            assetTypeEnumId: "AstTpInventory",
            statusId: "AstAvailable",
            hasQuantity: "Y",
            quantityOnHandTotal: 6,
            availableToPromiseTotal: -4
        }).assetId
        call("create#mantle.product.issuance.AssetReservation", {
            assetId: reservedAsset,
            productId: "SPL_RES",
            orderId: "SPL_SO_RES",
            orderItemSeqId: "01",
            quantity: 10,
            quantityNotAvailable: 4,
            quantityNotIssued: 10,
            reservedDate: new Date()
        })
        // 5 left of the 6 ordered; 3 issued at the second warehouse on a transfer to this one (2 more were put back) and 1
        // received: 2 in transit
        salesOrder("SPL_SO_TR", "SPL_TR", 5, new Date(state.requiredMs))
        call("update#mantle.order.OrderItem", {orderId: "SPL_SO_TR", orderItemSeqId: "01", quantityCancelled: 1})
        call("create#mantle.shipment.Shipment", {
            shipmentId: "SPL_TRANSFER",
            shipmentTypeEnumId: "ShpTpTransfer",
            statusId: "ShipShipped",
            fromPartyId: org,
            toPartyId: org
        })
        call("create#mantle.shipment.ShipmentRouteSegment", {
            shipmentId: "SPL_TRANSFER",
            shipmentRouteSegmentSeqId: "01",
            originFacilityId: second,
            destinationFacilityId: warehouse
        })
        call("create#mantle.shipment.ShipmentItem", {shipmentId: "SPL_TRANSFER", productId: "SPL_TR", quantity: 3})
        call("create#mantle.shipment.ShipmentItemSource", {
            shipmentItemSourceId: "SPL_TRANSFER_01",
            shipmentId: "SPL_TRANSFER",
            productId: "SPL_TR",
            quantity: 3,
            statusId: "SisPending"
        })
        call("create#mantle.product.issuance.AssetIssuance", {
            assetId: receive("SPL_TR", 0, second),
            productId: "SPL_TR",
            shipmentId: "SPL_TRANSFER",
            shipmentItemSourceId: "SPL_TRANSFER_01",
            quantity: 3,
            quantityCancelled: 2,
            issuedDate: new Date()
        })
        call("create#mantle.product.receipt.AssetReceipt", {
            assetId: receive("SPL_TR", 1),
            productId: "SPL_TR",
            shipmentId: "SPL_TRANSFER",
            shipmentItemSourceId: "SPL_TRANSFER_01",
            quantityAccepted: 1,
            receivedDate: new Date()
        })
        const ran = plan("spl_planner", {productIds: ["SPL_RES", "SPL_TR"]})
        const answer = read("spl_planner")
        const transfer = byProduct(answer, "SPL_TR")
        const explained = read("spl_planner", {planningSuggestionId: transfer.planningSuggestionId})
        return {ran, answer, explained}
    },
    then({ran, answer, explained}) {
        ran.error == ""
        // 10 less the 6 on hand: the 4 not available is the negative available to promise, not open demand as well
        byProduct(answer, "SPL_RES").quantity == "4"
        // 5 less the 1 received and the 2 in transit
        byProduct(answer, "SPL_TR").quantity == "2"
        explained.demandSupply.some(
            row => row.kindText == "Transfer in transit" && row.quantity == "2" && row.nettedText == "Netted"
        )
    }
})

feature("a schedule whose user can no longer sign in is named on it, the other schedules still run, and a runner without METHOD_VIEW plans what is made", {
    when() {
        call("create#mantle.facility.Facility", {
            facilityId: "SPL_OTHER_WH",
            facilityTypeEnumId: "FcTpWarehouse",
            ownerPartyId: other
        })
        const outsider = run("spl_outsider", S + "store#PlanSchedule", {
            organizationPartyId: other,
            intervalHours: 6,
            active: "Y",
            nextRunDate: new Date(Date.now() - 60000)
        })
        const mine = run("spl_planner", S + "store#PlanSchedule", {
            planScheduleId: state.planScheduleId,
            intervalHours: 12,
            active: "Y",
            nextRunDate: new Date(Date.now() - 60000)
        })
        call("update#moqui.security.UserAccount", {userId: "SPL_OUTSIDER", disabled: "Y"})
        const ran = invoke(S + "run#ScheduledSupplyPlans", {})
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("update#moqui.security.UserAccount", {userId: "SPL_OUTSIDER", disabled: "N"})
        const results = ran.results || []
        const otherSchedule = scheduleRowOf(outsider.planScheduleId)
        run("spl_planner", S + "store#PlanSchedule", {planScheduleId: state.planScheduleId, active: "N"})
        call("update#mantle.request.requirement.PlanSchedule", {planScheduleId: outsider.planScheduleId, disabled: "Y"})
        // the run reads the sub-assembly's released BOM as the plan's own, so a runner without METHOD_VIEW plans its make as
        // anyone's run does (no METHOD_INVALID exception, which another plan's makes netted again would have had too)
        const noMethod = plan("spl_nomethod", {productIds: ["SPL_SUB"]})
        const noMethodSub = byProduct(read("spl_planner"), "SPL_SUB")
        return {outsider, mine, ran, results, otherSchedule, noMethod, noMethodSub}
    },
    then({outsider, mine, ran, results, otherSchedule, noMethod, noMethodSub}) {
        noMethod.error == ""
        !noMethodSub.exceptionCode && noMethodSub.methodEnumId == "PsmMake"
        outsider.error == ""
        mine.error == ""
        ran.error == ""
        results.find(row => row.organizationPartyId == other).error.includes("SCHEDULE_USER_UNAVAILABLE")
        !!results.find(row => row.organizationPartyId == org).planningRunId
        otherSchedule.lastRunMessage.includes("SCHEDULE_USER_UNAVAILABLE")
        msOf(otherSchedule.nextRunDate) > Date.now() + 5 * 3600000
    }
})

feature("a plan reads an explicit component BOM and a released routing as its own, without METHOD_VIEW, and none of another organization", {
    when() {
        const subBomId = rows("mantle.product.bom.ProductBom", {productId: "SPL_SUB", organizationPartyId: org})[0].productBomId
        const routeId = one("mantle.product.bom.ProductBom", {productBomId: state.finBom}).routingWorkEffortId
        // a made product whose line names the sub-assembly's BOM (componentProductBomId)
        if (!one("mantle.product.Product", {productId: "SPL_EXPLICIT"}))
            call("create#mantle.product.Product", {
                productId: "SPL_EXPLICIT",
                productName: "SPL_EXPLICIT",
                productTypeEnumId: "PtAsset",
                assetTypeEnumId: "AstTpInventory",
                amountUomId: "OTH_ea",
                ownerPartyId: org,
                statusId: "PrdActive"
            })
        const explicitBomId = as("spl_method", () =>
            bom("SPL_EXPLICIT", [{productId: "SPL_SUB", quantity: 2, componentProductBomId: subBomId}])
        )
        const boms = ec.resource.script("component://mr-mantle/service/mantle/product/Boms.js")
        const routings = ec.resource.script("component://mr-mantle/service/mantle/work/Routings.js")
        const tried = action => {
            try {
                return action()
            } catch (error) {
                return {error: String(error.message)}
            }
        }
        return as("spl_nomethod", () => ({
            exploded: tried(() => boms.planningExplosion({productBomId: explicitBomId, asOfDate: ec.user.nowTimestamp, quantity: 1}, org)),
            routing: tried(() => routings.plannedRouting(routeId, ec.user.nowTimestamp, org)),
            routingRead: tried(() => routings.released(routeId, ec.user.nowTimestamp)),
            otherRouting: tried(() => routings.plannedRouting(routeId, ec.user.nowTimestamp, other)),
            otherBom: tried(() => boms.planningExplosion({productBomId: explicitBomId, asOfDate: ec.user.nowTimestamp, quantity: 1}, other))
        }))
    },
    then({exploded, routing, routingRead, otherRouting, otherBom}) {
        !exploded.error && Array.from(exploded.findings).length == 0
        Array.from(exploded.requirements).map(row => row.productId + ":" + Number(row.quantity)).join() == "SPL_SUB:2"
        !routing.error && Array.from(routing.operations).length == 1
        // the method screens' own read still needs a method permission
        routingRead.error.includes("authority")
        otherRouting.error.includes("not available") && otherBom.error.includes("not available")
    }
})

feature("a facility is named by one plan schedule of an organization; one under another's leaves it, and one that names none plans the rest", {
    when() {
        const store = (parameters, username = "spl_planner") =>
            run(username, S + "store#PlanSchedule", Object.assign({organizationPartyId: org}, parameters))
        const facilities = out => Array.from(out.schedule?.facilityIds || []).join(",")
        const taken = store({facilityIds: [warehouse]})
        // a line under a planned warehouse may have a schedule of its own: the warehouse is planned without it
        const under = store({facilityIds: [line]})
        const without = read("spl_planner").schedule
        run("spl_planner", S + "delete#PlanSchedule", {planScheduleId: under.planScheduleId})
        const rest = store({netHeldQuantity: "Y", horizonDays: 45})
        const secondRest = store({})
        const ownRest = store({planScheduleId: state.planScheduleId, facilityIds: []})
        // a plan of a facility takes the options of the schedule that covers it, and one of both takes none
        plan("spl_planner", {facilityIds: [second]})
        const ofRest = read("spl_planner", {facilityIds: [second]})
        plan("spl_planner", {facilityIds: [warehouse, second]})
        const ofBoth = read("spl_planner", {facilityIds: [warehouse, second]})
        // named by another schedule, the facility leaves the rest
        const named = store({facilityIds: [second], netHeldQuantity: "N"})
        const restAfter = read("spl_planner", {facilityIds: [second]}).schedules.find(row => row.plansRest)
        const moved = store({planScheduleId: named.planScheduleId, facilityIds: [warehouse, second]})
        const foreign = run("spl_outsider", S + "delete#PlanSchedule", {planScheduleId: named.planScheduleId})
        const deleted = run("spl_planner", S + "delete#PlanSchedule", {planScheduleId: named.planScheduleId})
        const runs = scheduleRowOf(rest.planScheduleId)
        run("spl_planner", S + "delete#PlanSchedule", {planScheduleId: rest.planScheduleId})
        const left = rows("mantle.request.requirement.PlanScheduleFacility", {planScheduleId: named.planScheduleId})
        return {taken, under, without, rest, restIds: facilities(rest), secondRest, ownRest, ofRest, ofBoth, named, restAfter, moved,
            foreign, deleted, left, runs}
    },
    then({taken, under, without, rest, restIds, secondRest, ownRest, ofRest, ofBoth, named, restAfter, moved, foreign, deleted, left, runs}) {
        taken.error.includes("FACILITY_SCHEDULED") && under.error == "" && Array.from(under.schedule.facilityIds) == [line]
        without.planScheduleId == state.planScheduleId && without.withoutFacilityNames == line
        rest.error == "" && rest.schedule.plansRest == true && restIds.split(",").includes(second)
        !restIds.split(",").includes(warehouse)
        secondRest.error.includes("FACILITY_SCHEDULED") && ownRest.error.includes("FACILITY_SCHEDULED")
        ofRest.schedule.planScheduleId == rest.planScheduleId && ofRest.run.netHeldQuantity == "Y" && ofRest.run.horizonDays == 45
        ofBoth.schedule.exists == false && ofBoth.run.netHeldQuantity == "N" && ofBoth.schedules.length == 2
        named.error == "" && named.schedule.netHeldQuantity == "N"
        !Array.from(restAfter.facilityIds).includes(second)
        moved.error.includes("FACILITY_SCHEDULED")
        foreign.error.includes("RECORD_UNAVAILABLE") && deleted.error == "" && left == []
        // only a run of the schedule's own set is its last run
        runs.lastPlanningRunId == (restIds == second ? ofRest.run.planningRunId : null)
    }
})

// ===== who plans a facility =====
// An organization with the demand given, by its warehouses, and a planner of its own.
function planOrganization(name, demand) {
    const organizationPartyId = "SPL_" + name
    const facility = key => organizationPartyId + "_" + key
    call("create#mantle.party.Party", {partyId: organizationPartyId, partyTypeEnumId: "PtyOrganization"})
    call("create#mantle.party.Organization", {partyId: organizationPartyId, organizationName: organizationPartyId})
    call("create#mantle.party.PartyRole", {partyId: organizationPartyId, roleTypeId: "OrgInternal"})
    user(organizationPartyId + "_U", ["SUPPLY_PLAN_RUN", "PRODUCTION_VIEW", "METHOD_VIEW"], organizationPartyId)
    for (const [key, quantity] of Object.entries(demand)) {
        call("create#mantle.facility.Facility", {
            facilityId: facility(key),
            facilityName: key,
            facilityTypeEnumId: "FcTpWarehouse",
            ownerPartyId: organizationPartyId
        })
        const orderId = "SO_" + facility(key)
        call("create#mantle.order.OrderHeader", {orderId, statusId: "OrderApproved", currencyUomId: "USD"})
        call("create#mantle.order.OrderPart", {
            orderId,
            orderPartSeqId: "01",
            vendorPartyId: organizationPartyId,
            customerPartyId: customer,
            facilityId: facility(key),
            statusId: "OrderApproved"
        })
        call("create#mantle.order.OrderItem", {
            orderId,
            orderPartSeqId: "01",
            orderItemSeqId: "01",
            productId: "SPL_RM_D",
            quantity,
            unitAmount: 10,
            requiredByDate: new Date(Date.now() + 10 * dayMs)
        })
    }
    const username = organizationPartyId.toLowerCase() + "_u"
    const requirements = () =>
        rows("mantle.request.requirement.Requirement", {organizationPartyId, statusId: "RqmtStProposed"}).sort((a, b) =>
            a.facilityId.localeCompare(b.facilityId)
        )
    // the quantity proposed for each facility, two proposals for one shown as two
    const proposed = () =>
        requirements()
            .map(row => row.facilityId.slice(organizationPartyId.length + 1) + ":" + n(row.quantity))
            .join(" ")
    const save = (keys, parameters = {}) =>
        run(username, S + "store#PlanSchedule", {
            organizationPartyId,
            ...(keys ? {facilityIds: keys.map(facility)} : {}),
            ...parameters
        })
    const runOf = planScheduleId => run(username, S + "run#SupplyPlan", {planScheduleId})
    return {
        organizationPartyId,
        username,
        facility,
        proposed,
        save,
        runOf,
        requirementOf: key => requirements().find(row => row.facilityId === facility(key))?.requirementId,
        move: (key, under) =>
            call("update#mantle.facility.Facility", {
                facilityId: facility(key),
                parentFacilityId: under ? facility(under) : null
            }),
        // a made product, its BOM released, with a demand at a warehouse: a make suggestion
        make(key, quantity, productId = organizationPartyId + "_FIN") {
            const part = organizationPartyId + "_RM"
            if (!one("mantle.product.Product", {productId})) {
                const first = !one("mantle.product.Product", {productId: part})
                for (const id of first ? [productId, part] : [productId])
                    call("create#mantle.product.Product", {
                        productId: id,
                        productName: id,
                        productTypeEnumId: "PtAsset",
                        assetTypeEnumId: "AstTpInventory",
                        amountUomId: "OTH_ea",
                        ownerPartyId: organizationPartyId,
                        statusId: "PrdActive"
                    })
                if (first) call("create#mantle.product.ProductPrice", {
                    productId: part,
                    vendorPartyId: supplier,
                    pricePurposeEnumId: "PppPurchase",
                    priceTypeEnumId: "PptCurrent",
                    fromDate: since,
                    price: 1,
                    priceUomId: "USD"
                })
                if (first) user(organizationPartyId + "_M", ["METHOD_VIEW", "METHOD_EDIT", "METHOD_APPROVE"], organizationPartyId)
                as(organizationPartyId.toLowerCase() + "_m", () =>
                    bom(productId, [{productId: part, quantity: 2}], {organizationPartyId})
                )
            }
            const orderId = "SO_" + facility(key) + "_" + productId
            salesOrder(orderId, productId, quantity, new Date(Date.now() + 10 * dayMs), organizationPartyId, facility(key))
            return {error: "", productId}
        },
        // a planner of the organization who cannot read a method
        plainUser() {
            const id = organizationPartyId + "_P"
            if (!one("moqui.security.UserAccount", {userId: id})) user(id, ["SUPPLY_PLAN_RUN"], organizationPartyId)
            return id
        },
        remove: planScheduleId => run(username, S + "delete#PlanSchedule", {planScheduleId}),
        // runs of the schedules in turn, with what is proposed after each
        after: (...planScheduleIds) =>
            planScheduleIds.map(planScheduleId => {
                const ran = runOf(planScheduleId)
                return ran.error || proposed()
            })
    }
}
const past = () => new Date(Date.now() - 60000)
// a schedule with what its runs wrote
const scheduleRowOf = planScheduleId => ({
    ...one("mantle.request.requirement.PlanSchedule", {planScheduleId}).getMap(),
    ...(one("mantle.request.requirement.PlanScheduleState", {planScheduleId})?.getMap() || {})
})
const dueNow = planScheduleId => msOf(scheduleRowOf(planScheduleId).nextRunDate) <= Date.now()
// the scheduled job's results of an organization, by schedule
function runDue(organizationPartyId) {
    const ran = invoke(S + "run#ScheduledSupplyPlans", {})
    login("john.doe")
    ec.artifactExecution.disableAuthz()
    return Object.fromEntries(
        (ran.results || []).filter(row => row.organizationPartyId === organizationPartyId).map(row => [row.planScheduleId, row])
    )
}
const later = () => new Date(Date.now() + 10 * dayMs)

feature("a facility with a schedule of its own, moved under another's, is planned by its own; neither ends the other's proposal", {
    when() {
        const outcome = name => {
            const at = planOrganization(name, {WH: 7, WH2: 10})
            const b = at.save(["WH2"], {nextRunDate: later()}).planScheduleId
            const a = at.save(["WH"], {nextRunDate: later()}).planScheduleId
            at.after(a, b)
            at.move("WH2", "WH")
            const kept = at.requirementOf("WH")
            return {at, a, b, kept}
        }
        const first = outcome("OWN1")
        // the moved one's schedule alone, again and again, then the other, and then the other way round
        const moved = first.at.after(first.b, first.b)
        const untouched = first.at.requirementOf("WH") === first.kept
        const then = first.at.after(first.a, first.b, first.a)
        const second = outcome("OWN2")
        const other = second.at.after(second.a, second.a, second.b)
        const shown = run(second.at.username, S + "get#SupplyPlan", {planScheduleId: second.a})
        const paused = second.at.save(null, {planScheduleId: second.b, active: "N"})
        const whilePaused = second.at.after(second.a)
        return {moved, untouched, then, other, shown, paused, whilePaused, horizon: second.at.save(null, {planScheduleId: second.b, horizonDays: ""})}
    },
    then({moved, untouched, then, other, shown, paused, whilePaused, horizon}) {
        moved == ["WH:7 WH2:10", "WH:7 WH2:10"] && untouched == true
        then == ["WH:7 WH2:10", "WH:7 WH2:10", "WH:7 WH2:10"]
        other == ["WH:7 WH2:10", "WH:7 WH2:10", "WH:7 WH2:10"]
        shown.schedule.facilityNames == "WH" && shown.schedule.withoutFacilityNames == "WH2" && shown.run.facilityNames == "WH"
        // paused, it keeps its facility: no other schedule plans it, and what was proposed stays
        paused.error == "" && paused.schedule.active == "N" && whilePaused == ["WH:7 WH2:10"]
        horizon.error == "" && horizon.schedule.horizonDays == null
    }
})

feature("a facility moved under one whose schedule is not due, or cannot run, is still planned by its own", {
    when() {
        const at = planOrganization("DUE", {WH: 7, WH2: 10})
        const a = at.save(["WH"], {active: "Y", nextRunDate: later(), horizonDays: 30}).planScheduleId
        const b = at.save(["WH2"], {active: "Y", nextRunDate: past(), horizonDays: 45}).planScheduleId
        at.move("WH2", "WH")
        const alone = runDue(at.organizationPartyId)
        const onlyOwn = at.proposed()
        const run45 = one("mantle.request.requirement.PlanningRun", {planningRunId: alone[b].planningRunId})
        at.save(null, {planScheduleId: a, nextRunDate: past()})
        const both = runDue(at.organizationPartyId)
        const proposedBoth = at.proposed()
        // the first's user cannot sign in: the second goes on
        call("update#mantle.request.requirement.PlanSchedule", {planScheduleId: a, runAsUserId: null})
        call("store#mantle.request.requirement.PlanScheduleState", {planScheduleId: a, nextRunDate: past()})
        at.save(null, {planScheduleId: b, nextRunDate: past()})
        const failed = runDue(at.organizationPartyId)
        for (const planScheduleId of [a, b])
            call("update#mantle.request.requirement.PlanSchedule", {planScheduleId, disabled: "Y"})
        return {a, b, alone, onlyOwn, run45, both, proposedBoth, failed, afterFailed: at.proposed()}
    },
    then({a, b, alone, onlyOwn, run45, both, proposedBoth, failed, afterFailed}) {
        alone[a] == null && alone[b].error == null && onlyOwn == "WH2:10" && run45.horizonDays == 45
        both[a].error == null && proposedBoth == "WH:7 WH2:10"
        failed[a].error.includes("SCHEDULE_USER_UNAVAILABLE") && failed[b].error == null && afterFailed == "WH:7 WH2:10"
    }
})

feature("a facility planned with the one above it and then given its own schedule has one proposal, whichever runs first", {
    when() {
        const outcome = (name, order) => {
            const at = planOrganization(name, {WH: 7, WH2: 10})
            at.move("WH2", "WH")
            const a = at.save(["WH"], {nextRunDate: later()}).planScheduleId
            const together = at.after(a)[0]
            const b = at.save(["WH2"], {nextRunDate: later()}).planScheduleId
            const ids = {a, b}
            const seen = at.after(...order.map(key => ids[key]))
            // deleted: its facility is the one's above again, whose schedule runs now
            const before = dueNow(a)
            at.remove(b)
            return {together, seen, before, due: dueNow(a), deleted: at.proposed(), back: at.after(a, a)}
        }
        return {results: [outcome("SUB1", ["b", "b", "a", "b"]), outcome("SUB2", ["a", "a", "b", "a"])]}
    },
    then({results}) {
        results.every(row => row.together == "WH:17")
        results.every(row => row.seen.every(text => text == "WH:7 WH2:10"))
        results.every(row => !row.before && row.due && row.deleted == "WH:7 WH2:10")
        results.every(row => row.back.every(text => text == "WH:17"))
    }
})

feature("a facility taken from the schedule of the rest, or moved between two schedules, has one proposal, whichever runs first", {
    when() {
        const rest = (name, order) => {
            const at = planOrganization(name, {WH: 7, WH2: 10})
            const r = at.save([], {nextRunDate: later()}).planScheduleId
            const all = at.after(r)[0]
            const b = at.save(["WH2"], {nextRunDate: later()}).planScheduleId
            const ids = {r, b}
            const seen = at.after(...order.map(key => ids[key]))
            // nothing of the rest is left, and then all of it again
            const none = at.save(["WH", "WH2"], {planScheduleId: b})
            const empty = at.runOf(r)
            const kept = at.proposed()
            const read = run(at.username, S + "get#SupplyPlan", {planScheduleId: r})
            const paused = at.save(null, {planScheduleId: r, active: "N"})
            at.remove(b)
            return {all, seen, none, empty, kept, read, paused, due: dueNow(r), back: at.after(r)[0], gone: at.remove(r)}
        }
        const moved = (name, order) => {
            const at = planOrganization(name, {WH: 7, WH2: 10, WH3: 5})
            const a = at.save(["WH", "WH2"], {nextRunDate: later()}).planScheduleId
            const c = at.save(["WH3"], {nextRunDate: later()}).planScheduleId
            at.after(a, c)
            const taken = at.save(["WH2", "WH3"], {planScheduleId: c})
            at.save(["WH"], {planScheduleId: a})
            at.save(["WH2", "WH3"], {planScheduleId: c})
            const ids = {a, c}
            return {taken, seen: at.after(...order.map(key => ids[key]))}
        }
        // a warehouse in a building is of the rest too
        const building = planOrganization("BUILD", {WH: 7, SITE: 1})
        call("update#mantle.facility.Facility", {facilityId: building.facility("SITE"), facilityTypeEnumId: "FcTpBuilding"})
        building.move("WH", "SITE")
        const inBuilding = building.after(building.save([]).planScheduleId)
        return {
            inBuilding,
            rests: [rest("REST1", ["b", "b", "r", "b"]), rest("REST2", ["r", "r", "b", "r"])],
            moves: [moved("MOVE1", ["c", "c", "a", "c"]), moved("MOVE2", ["a", "a", "c", "a"])]
        }
    },
    then({inBuilding, rests, moves}) {
        inBuilding == ["WH:7"]
        rests.every(row => row.all == "WH:7 WH2:10" && row.seen.every(text => text == "WH:7 WH2:10"))
        // with no facility left it makes no run and ends nothing, and is read, paused and deleted as any
        rests.every(row => row.none.error == "" && row.empty.error == "" && row.empty.planningRunId == null)
        rests.every(row => row.kept == "WH:7 WH2:10")
        rests.every(row => row.read.schedule.plansRest == true && Array.from(row.read.facilityIds).length == 0 && row.read.run == null)
        rests.every(row => row.paused.error == "" && row.paused.schedule.active == "N")
        rests.every(row => row.due && row.back == "WH:7 WH2:10" && row.gone.error == "")
        moves.every(row => row.taken.error.includes("FACILITY_SCHEDULED"))
        moves.every(row => row.seen.every(text => text == "WH:7 WH2:10 WH3:5"))
    }
})

feature("what a run leaves of another plan's facility is netted again with its makes, though its runner cannot read a method, and an approved requirement stays", {
    when() {
        const own = run("spl_nomethod", S + "store#PlanSchedule", {organizationPartyId: org, facilityIds: [line]})
        plan("spl_planner")
        call("store#mantle.request.requirement.PlanScheduleState", {planScheduleId: state.planScheduleId, nextRunDate: later()})
        run("spl_planner", S + "delete#PlanSchedule", {planScheduleId: own.planScheduleId})
        call("store#mantle.request.requirement.PlanScheduleState", {planScheduleId: state.planScheduleId, nextRunDate: later()})
        plan("spl_planner")
        // an approved requirement of the plan is not the plan's to end
        const approvedId = byProduct(read("spl_planner"), "SPL_RM_C").requirementId
        if (approvedId) call("update#mantle.request.requirement.Requirement", {requirementId: approvedId, statusId: "RqmtStApproved"})
        // a schedule of the line, whose planner cannot read a method, takes the line from the warehouse's plan
        const again = run("spl_nomethod", S + "store#PlanSchedule", {organizationPartyId: org, facilityIds: [line]})
        const before = dueNow(state.planScheduleId)
        const ran = run("spl_nomethod", S + "run#SupplyPlan", {planScheduleId: again.planScheduleId})
        const left = byProduct(read("spl_planner"), "SPL_FIN")
        const due = dueNow(state.planScheduleId)
        const solved = (plan("spl_planner"), byProduct(read("spl_planner"), "SPL_FIN"))
        run("spl_planner", S + "delete#PlanSchedule", {planScheduleId: again.planScheduleId})
        return {before, ran, left, due, solved, approvedId,
            approved: approvedId ? one("mantle.request.requirement.Requirement", {requirementId: approvedId}).statusId : null}
    },
    then({before, ran, left, due, solved, approvedId, approved}) {
        ran.error == "" && !before
        // the warehouse's plan keeps its make, netted as any run nets it (the run reads the plan's methods itself), so its
        // own schedule need not run again to solve an exception
        !!left.productId && !left.exceptionCode && n(left.quantity) == 5 && !due
        !!solved.productId && !solved.exceptionCode && n(solved.quantity) == 5
        !!approvedId && approved == "RqmtStApproved"
    }
})

feature("the scheduled job holds no schedule's row between runs: one that fails first neither blocks nor undoes another's plan", {
    when() {
        const at = planOrganization("JOB", {WH: 7, WH2: 10})
        at.move("WH2", "WH")
        const a = at.save(["WH"], {active: "Y", nextRunDate: later()}).planScheduleId
        at.runOf(a)
        const makes = at.make("WH", 3)
        at.runOf(a)
        const b = at.save(["WH2"], {active: "Y", nextRunDate: later()}).planScheduleId
        // the first's user cannot sign in; the second's cannot read a method, and its run nets the first's plan again
        call("update#mantle.request.requirement.PlanSchedule", {planScheduleId: a, runAsUserId: null})
        call("store#mantle.request.requirement.PlanScheduleState", {planScheduleId: a, nextRunDate: past()})
        call("update#mantle.request.requirement.PlanSchedule", {
            planScheduleId: b,
            runAsUserId: at.plainUser()
        })
        call("store#mantle.request.requirement.PlanScheduleState", {planScheduleId: b, nextRunDate: past()})
        const started = Date.now()
        const ran = runDue(at.organizationPartyId)
        const seconds = (Date.now() - started) / 1000
        const rowA = scheduleRowOf(a)
        const rowB = scheduleRowOf(b)
        for (const planScheduleId of [a, b])
            call("update#mantle.request.requirement.PlanSchedule", {planScheduleId, disabled: "Y"})
        // the first plan's make, netted again by the run of a user without METHOD_VIEW: a make, not a METHOD_INVALID exception
        const firstMakes = rows("mantle.request.requirement.PlanningSuggestion", {planningRunId: rowA.lastPlanningRunId})
            .filter(row => row.productId === makes.productId && ["PssProposed", "PssPartial", "PssException"].includes(row.statusId))
            .map(row => row.methodEnumId + ":" + (row.exceptionCode || ""))
        return {a, b, makes, ran, seconds, rowA, rowB, firstMakes,
            run: one("mantle.request.requirement.PlanningRun", {planningRunId: rowB.lastPlanningRunId})}
    },
    then({a, b, makes, ran, seconds, rowA, rowB, run, firstMakes}) {
        makes.error == ""
        firstMakes == ["PsmMake:"]
        ran[a]?.error.includes("SCHEDULE_USER_UNAVAILABLE") && ran[b]?.error == null && seconds < 10
        rowA.lastRunMessage.includes("SCHEDULE_USER_UNAVAILABLE")
        run.isCurrent == "Y" && run.planningRunId == ran[b].planningRunId && msOf(rowB.nextRunDate) > Date.now()
    }
})

feature("a closed warehouse is planned no more, as the rest or named; an open one beside it is", {
    when() {
        const at = planOrganization("SHUT", {WH: 7, WH2: 10})
        call("update#mantle.facility.Facility", {facilityId: at.facility("WH2"), closedDate: new Date(Date.now() - dayMs)})
        const rest = at.save(null, {nextRunDate: later()}).planScheduleId
        const restRun = at.runOf(rest)
        const planned = rows("mantle.request.requirement.PlanningRunFacility", {planningRunId: restRun.planningRunId}).map(
            row => row.facilityId
        )
        const proposedRest = at.proposed()
        // named by a schedule of its own, the closed warehouse is still not planned
        const named = at.save(["WH2"], {nextRunDate: later()}).planScheduleId
        const namedRun = at.runOf(named)
        return {planned, proposedRest, namedRun, proposedNamed: at.proposed(), open: at.facility("WH")}
    },
    then({planned, proposedRest, namedRun, proposedNamed, open}) {
        planned == [open]
        proposedRest == "WH:7"
        namedRun.error == "" && !namedRun.planningRunId
        proposedNamed == "WH:7"
    }
})

feature("a make suggestion's order goes on no line another schedule's plan has taken over", {
    when() {
        const at = planOrganization("LINE", {WH: 7, L1: 1})
        call("update#mantle.facility.Facility", {facilityId: at.facility("L1"), facilityTypeEnumId: "FcTpLine"})
        at.move("L1", "WH")
        const {productId} = at.make("WH", 3)
        call("create#mantle.work.production.WorkCenter", {facilityId: at.facility("L1")})
        const a = at.save(["WH"], {nextRunDate: later()}).planScheduleId
        at.runOf(a)
        const b = at.save(["L1"], {nextRunDate: later()}).planScheduleId
        at.runOf(b)
        const suggestion = byProduct(run(at.username, S + "get#SupplyPlan", {planScheduleId: a}), productId)
        call("create#moqui.security.UserGroupPermission", {
            userGroupId: at.username.toUpperCase() + "_G",
            userPermissionId: "PRODUCTION_PLAN",
            fromDate: since
        })
        const converted = run(at.username, S + "convert#PlanningSuggestions", {
            operationKey: key(),
            planningSuggestionIds: [suggestion.planningSuggestionId]
        })
        at.runOf(a)
        const again = byProduct(run(at.username, S + "get#SupplyPlan", {planScheduleId: a}), productId)
        return {warehouseId: at.facility("WH"), result: converted.results?.[0] || converted, again}
    },
    then({warehouseId, result, again}) {
        result.ok == true && result.facilityId == warehouseId
        // the order's output counts where the demand is, so it is not proposed again
        again.productId == null
    }
})

feature("a product recalculated alone is netted again in the facility's plan, and the others keep their proposals", {
    when() {
        const at = planOrganization("ONE", {WH: 7, WH2: 10})
        const a = at.save(["WH"], {nextRunDate: later()}).planScheduleId
        const b = at.save(["WH2"], {nextRunDate: later()}).planScheduleId
        const {productId} = at.make("WH", 3)
        at.make("WH", 2, "SPL_ONE_FIN2")
        at.after(a, b)
        const view = () =>
            Array.from(run(at.username, S + "get#SupplyPlan", {planScheduleId: a}).suggestions)
                .map(row => row.productId.replace("SPL_ONE_", "") + ":" + n(row.quantity))
                .sort()
        const before = view()
        // more of one product: it and its component follow, the component still with what the other make needs
        salesOrder("SO_SPL_ONE_MORE", productId, 4, new Date(Date.now() + 10 * dayMs), at.organizationPartyId, at.facility("WH"))
        const ids = {planScheduleId: a}
        const planId = run(at.username, S + "get#SupplyPlan", ids).run.planningRunId
        const old = new Date(Date.now() - 2 * dayMs)
        call("update#mantle.request.requirement.PlanningRun", {planningRunId: planId, startedDate: old, completedDate: old})
        for (const row of rows("mantle.request.requirement.PlanningSuggestion", {planningRunId: planId}))
            call("update#mantle.request.requirement.PlanningSuggestion", {
                planningSuggestionId: row.planningSuggestionId,
                calculatedDate: old
            })
        call("create#moqui.security.UserGroupPermission", {
            userGroupId: at.username.toUpperCase() + "_G",
            userPermissionId: "PRODUCTION_PLAN",
            fromDate: since
        })
        const ran = run(at.username, S + "run#SupplyPlan", {facilityIds: [at.facility("WH")], productIds: [productId]})
        const answer = run(at.username, S + "get#SupplyPlan", ids)
        return {before, planId, ran, after: view(), count: answer.run.suggestionCount, proposed: at.proposed(),
            made: byProduct(answer, productId), other: byProduct(answer, "SPL_ONE_FIN2")}
    },
    then({before, planId, ran, after, count, proposed, made, other}) {
        before == ["FIN2:2", "FIN:3", "RM:10", "SPL_RM_D:7"]
        ran.error == "" && ran.planningRunId == planId && ran.suggestionCount == 2
        after == ["FIN2:2", "FIN:7", "RM:18", "SPL_RM_D:7"] && count == 4
        proposed.includes("WH2:10")
        // the plan is old: what was recalculated can be converted, the rest not
        made.canConvert == true && other.canConvert == false
    }
})
