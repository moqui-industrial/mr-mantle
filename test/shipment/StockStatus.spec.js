// Stock status (mantle.shipment.WarehouseTaskServices.change#StockStatus and change#StockStatuses, Marble ERP's Find Asset
// and Asset Detail): a holder of STOCK_ADJUST holds available stock with a reason (kept by the status's audit row), a retry
// answers the first, the same key for another request is refused, and the hold is released; holding needs a reason, a
// stale read is refused, a quarantined asset is released only by an inspection, and a holder of STOCK_MOVE alone is
// refused with nothing changed. The batch changes each asset on its own and names each refusal (another organization's
// asset not available). The assets are written directly: the rule is the status step and its guards.
const T = "mantle.shipment.WarehouseTaskServices."
const org = "WSS_ORG",
    other = "WSS_OTHER"
const since = "2000-01-01T00:00:00Z"
const asset = assetId => ec.entity.find("mantle.product.asset.Asset").condition("assetId", assetId).disableAuthz().one()
const statusOf = assetId => asset(assetId).statusId

function as(username, action) {
    login(username)
    ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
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
const change = (username, parameters) => as(username, () => invoke(T + "change#StockStatus", parameters))
function organization(partyId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    call("create#mantle.party.Organization", {partyId, organizationName: partyId})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    call("create#mantle.facility.Facility", {
        facilityId: partyId + "_FAC",
        facilityTypeEnumId: "FcTpWarehouse",
        ownerPartyId: partyId
    })
}
function user(partyId, permissions) {
    call("create#moqui.security.UserGroup", {userGroupId: partyId + "_G"})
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
        toPartyId: org,
        relationshipTypeEnumId: "PrtAgent",
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
}
function stock(assetId, statusId, owner = org) {
    call("create#mantle.product.asset.Asset", {
        assetId,
        assetTypeEnumId: "AstTpInventory",
        statusId,
        productId: "DEMO_1_1",
        ownerPartyId: owner,
        facilityId: owner + "_FAC",
        hasQuantity: "Y",
        quantityOnHandTotal: 5,
        availableToPromiseTotal: 5
    })
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(org)
        organization(other)
        user("WSS_ADJUSTER", ["STOCK_ADJUST"])
        user("WSS_MOVER", ["STOCK_MOVE"])
        stock("WSS_A1", "AstAvailable")
        stock("WSS_A2", "AstAvailable")
        stock("WSS_A3", "AstAvailable")
        stock("WSS_Q1", "AstQuarantine")
        stock("WSS_OTHERS", "AstAvailable", other)
    }
})

feature("a holder holds stock with a reason, a retry answers the first, and releases the hold", {
    when() {
        const noReason = change("wss_adjuster", {operationKey: "wss-0", assetId: "WSS_A1", statusId: "AstOnHold"})
        const held = change("wss_adjuster", {
            operationKey: "wss-1",
            assetId: "WSS_A1",
            statusId: "AstOnHold",
            reason: "Damaged box"
        })
        const statusHeld = statusOf("WSS_A1")
        const retry = change("wss_adjuster", {
            operationKey: "wss-1",
            assetId: "WSS_A1",
            statusId: "AstOnHold",
            reason: "Damaged box"
        })
        const conflict = change("wss_adjuster", {
            operationKey: "wss-1",
            assetId: "WSS_A1",
            statusId: "AstQuarantine",
            reason: "x"
        })
        const audit = Array.from(
            ec.entity
                .find("moqui.entity.EntityAuditLog")
                .condition({
                    changedEntityName: "mantle.product.asset.Asset",
                    changedFieldName: "statusId",
                    pkPrimaryValue: "WSS_A1"
                })
                .disableAuthz()
                .list()
        ).find(row => row.newValueText === "AstOnHold")
        const stale = change("wss_adjuster", {
            operationKey: "wss-2",
            assetId: "WSS_A1",
            statusId: "AstAvailable",
            expectedLastUpdatedStamp: "2001-01-01T00:00:00Z"
        })
        const released = change("wss_adjuster", {operationKey: "wss-3", assetId: "WSS_A1", statusId: "AstAvailable"})
        return {noReason, held, statusHeld, retry, conflict, audit, stale, released, statusAfter: statusOf("WSS_A1")}
    },
    then(r) {
        r.noReason.error.includes("REASON_REQUIRED")
        r.held.error === ""
        r.held.result.resultCode === "STATUS_CHANGED" && r.held.result.fromStatusId === "AstAvailable"
        r.statusHeld === "AstOnHold"
        r.retry.result.alreadyApplied === true
        r.conflict.error.includes("OPERATION_KEY_CONFLICT")
        r.audit?.changeReason === "Damaged box"
        r.stale.error.includes("RECORD_CHANGED")
        r.released.error === ""
        r.statusAfter === "AstAvailable"
    }
})

feature("quarantined stock is released only by an inspection, and a mover without STOCK_ADJUST changes nothing", {
    when() {
        return {
            quarantined: change("wss_adjuster", {operationKey: "wss-4", assetId: "WSS_Q1", statusId: "AstAvailable"}),
            mover: change("wss_mover", {operationKey: "wss-5", assetId: "WSS_A2", statusId: "AstOnHold", reason: "Hold"}),
            moverStatus: statusOf("WSS_A2"),
            others: change("wss_adjuster", {operationKey: "wss-6", assetId: "WSS_OTHERS", statusId: "AstOnHold", reason: "Hold"}),
            othersStatus: statusOf("WSS_OTHERS"),
            invalid: change("wss_adjuster", {operationKey: "wss-7", assetId: "WSS_A2", statusId: "AstDefective", reason: "x"})
        }
    },
    then(r) {
        r.quarantined.error.includes("HELD_STOCK")
        statusOf("WSS_Q1") === "AstQuarantine"
        r.mover.error.includes("PERMISSION_DENIED")
        r.moverStatus === "AstAvailable"
        r.others.error.includes("RECORD_UNAVAILABLE")
        r.othersStatus === "AstAvailable"
        r.invalid.error.includes("STATUS_INVALID")
    }
})

feature("the batch quarantines each asset on its own and names each refusal", {
    when() {
        return as("wss_adjuster", () =>
            invoke(T + "change#StockStatuses", {
                operationKey: "wss-batch",
                assetIds: ["WSS_A3", "WSS_OTHERS", "WSS_Q1"],
                statusId: "AstQuarantine",
                reason: "Supplier recall"
            })
        )
    },
    then(r) {
        r.error === ""
        r.changedCount === 1 && r.failedCount === 2
        r.results.find(row => row.key === "WSS_A3").ok === true
        r.results.find(row => row.key === "WSS_OTHERS").reasonCode === "RECORD_UNAVAILABLE"
        r.results.find(row => row.key === "WSS_Q1").reasonCode === "SAME_STATUS"
        statusOf("WSS_A3") === "AstQuarantine"
    }
})

// Big-Reviews1 E:C1-1: a hold of reserved stock answers each order item reserved on it: reserved again on other available
// stock, or backordered when there is none
feature("a hold answers the order items reserved on the asset: reserved again elsewhere, or backordered", {
    when() {
        const productId = "WSS_PRD"
        call("create#mantle.product.Product", {
            productId,
            productName: "Stock status reservation fixture",
            productTypeEnumId: "PtAsset",
            assetTypeEnumId: "AstTpInventory",
            amountUomId: "OTH_ea"
        })
        const reserved = (assetId, receivedDate) =>
            call("create#mantle.product.asset.Asset", {
                assetId,
                assetTypeEnumId: "AstTpInventory",
                statusId: "AstAvailable",
                productId,
                ownerPartyId: org,
                facilityId: org + "_FAC",
                hasQuantity: "Y",
                quantityOnHandTotal: 3,
                availableToPromiseTotal: 3,
                receivedDate
            })
        reserved("WSS_R1", "2026-01-01 00:00:00")
        call("create#mantle.order.OrderHeader", {orderId: "WSS_SO", statusId: "OrderApproved", currencyUomId: "USD"})
        call("create#mantle.order.OrderPart", {
            orderId: "WSS_SO",
            orderPartSeqId: "01",
            vendorPartyId: org,
            facilityId: org + "_FAC",
            statusId: "OrderApproved"
        })
        call("create#mantle.order.OrderItem", {
            orderId: "WSS_SO",
            orderItemSeqId: "01",
            orderPartSeqId: "01",
            productId,
            itemTypeEnumId: "ItemProduct",
            quantity: 2,
            unitAmount: 1
        })
        call("mantle.product.AssetServices.reserve#AssetForOrderItem", {orderId: "WSS_SO", orderItemSeqId: "01"})
        reserved("WSS_R2", "2026-02-01 00:00:00")
        const moved = change("wss_adjuster", {operationKey: "wss-r1", assetId: "WSS_R1", statusId: "AstOnHold", reason: "Wet"})
        const short = change("wss_adjuster", {operationKey: "wss-r2", assetId: "WSS_R2", statusId: "AstOnHold", reason: "Wet"})
        return {moved: moved.result?.reservations, short: short.result?.reservations, error: moved.error + short.error}
    },
    then(r) {
        r.error == ""
        r.moved == [{orderId: "WSS_SO", orderItemSeqId: "01", outcome: "reserved"}]
        r.short == [{orderId: "WSS_SO", orderItemSeqId: "01", outcome: "backordered"}]
    }
})
