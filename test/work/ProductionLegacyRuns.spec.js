// Legacy production runs (MR-Upgrade D6; mr-marble plan/impl-r2-stock.md): a run made by ManufacturingServices
// create#ProductionRun, with no BOM and no run lines and no owner. The work order lifecycle refuses it (transition#ProductionOrder
// LEGACY_RUN, and batch#ProductionAction names it failed with the code), its status unchanged; its equipment and people are
// Mantle's (store#ProductionEquipment, store#ProductionParty, get#ProductionResources) in its facility's organization: a planner
// there assigns its equipment and a person, another organization's planner is refused as not available. update#LegacyRun changes
// its name in its facility's organization, never its facility or BOM (FIELD_FIXED), and refuses another organization's planner.
const P = "mantle.work.ProductionServices."
const org = "PLR_ORG",
    other = "PLR_OTHER"
const since = "2000-01-01T00:00:00Z"
const run = workEffortId =>
    ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", workEffortId).disableAuthz().one()
const state = {}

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
function organization(partyId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    call("create#mantle.party.Organization", {partyId, organizationName: partyId})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    call("create#mantle.facility.Facility", {
        facilityId: partyId + "_LINE",
        facilityTypeEnumId: "FcTpLine",
        ownerPartyId: partyId
    })
}
function user(partyId, organizationPartyId) {
    call("create#moqui.security.UserGroup", {userGroupId: partyId + "_G"})
    for (const userPermissionId of ["PRODUCTION_VIEW", "PRODUCTION_PLAN", "PRODUCTION_SUPERVISE"])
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
        relationshipTypeEnumId: "PrtEmployee",
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(org)
        organization(other)
        user("PLR_PLANNER", org)
        user("PLR_OTHER_PLANNER", other)
        call("create#mantle.product.asset.Asset", {
            assetId: "PLR_PRESS",
            assetTypeEnumId: "AstTpEquipment",
            statusId: "AstAvailable",
            assetName: "Legacy spec press",
            ownerPartyId: org,
            facilityId: org + "_LINE"
        })
        // a legacy run: no owner, no BOM, no lines, approved by the legacy screens
        state.runId = call("mantle.work.ManufacturingServices.create#ProductionRun", {
            facilityId: org + "_LINE",
            workEffortName: "Legacy spec run",
            statusId: "WeApproved"
        }).workEffortId
    }
})

feature("the work order lifecycle refuses a legacy run, directly and in a batch, and leaves its status", {
    when() {
        return as("plr_planner", () => ({
            started: invoke(P + "transition#ProductionOrder", {
                operationKey: "plr-start",
                workEffortId: state.runId,
                action: "start",
                expectedRevision: 0
            }),
            batch: invoke(P + "batch#ProductionAction", {
                operationKey: "plr-batch",
                action: "complete",
                workEffortIds: [state.runId]
            }),
            statusId: run(state.runId).statusId
        }))
    },
    then({started, batch, statusId}) {
        started.error.includes("LEGACY_RUN")
        batch.error == "" && batch.failedCount == 1 && Array.from(batch.results)[0].reasonCode == "LEGACY_RUN"
        statusId == "WeApproved"
    }
})

feature("a legacy run's equipment and people are its facility organization's planner's, refused to another organization's", {
    when() {
        const own = as("plr_planner", () => ({
            equipment: invoke(P + "store#ProductionEquipment", {
                operationKey: "plr-eq",
                workEffortId: state.runId,
                expectedRevision: 0,
                assetId: "PLR_PRESS"
            }),
            person: invoke(P + "store#ProductionParty", {
                operationKey: "plr-pp",
                workEffortId: state.runId,
                expectedRevision: 1,
                partyId: "PLR_PLANNER",
                roleTypeId: "Manager"
            }),
            resources: invoke(P + "get#ProductionResources", {workEffortId: state.runId})
        }))
        const others = as("plr_other_planner", () => ({
            equipment: invoke(P + "store#ProductionEquipment", {
                operationKey: "plr-eq-other",
                workEffortId: state.runId,
                expectedRevision: 2,
                assetId: "PLR_PRESS",
                end: true
            }),
            resources: invoke(P + "get#ProductionResources", {workEffortId: state.runId})
        }))
        return {own, others, owner: run(state.runId).ownerPartyId}
    },
    then({own, others, owner}) {
        own.equipment.error == "" && own.equipment.result.resultCode == "ASSIGNED"
        own.person.error == "" && own.person.result.resultCode == "ASSIGNED"
        Array.from(own.resources.equipmentRows).some(row => row.assetId == "PLR_PRESS" && row.current)
        Array.from(own.resources.peopleRows).some(row => row.partyId == "PLR_PLANNER")
        others.equipment.error.includes("RECORD_UNAVAILABLE")
        others.resources.error.includes("RECORD_UNAVAILABLE")
        owner == null
    }
})

feature("update#LegacyRun renames a legacy run; its facility and BOM are fixed; another organization's planner is refused", {
    when() {
        const update = (username, fields) =>
            as(username, () => invoke(P + "update#LegacyRun", Object.assign({workEffortId: state.runId}, fields)))
        return {
            renamed: update("plr_planner", {workEffortName: "Legacy spec run renamed"}),
            moved: update("plr_planner", {facilityId: other + "_LINE"}),
            bom: update("plr_planner", {productBomId: "PLR_ANY_BOM"}),
            outsider: update("plr_other_planner", {workEffortName: "Renamed elsewhere"}),
            after: run(state.runId)
        }
    },
    then({renamed, moved, bom, outsider, after}) {
        renamed.error == ""
        moved.error.includes("FIELD_FIXED") && bom.error.includes("FIELD_FIXED")
        outsider.error.includes("RECORD_UNAVAILABLE")
        after.workEffortName == "Legacy spec run renamed" && after.facilityId == org + "_LINE" && after.productBomId == null
    }
})

feature(
    "an administrator of Manufacturing makes a legacy run in another organization's facility and sees it; one of Warehouse does neither",
    {
        when() {
            const service = "mantle.work.ManufacturingServices.create#ProductionRun"
            const administrator = (partyId, area) => {
                user(partyId, other)
                ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea(partyId + "_G", area)
                return partyId.toLowerCase()
            }
            const manufacturing = administrator("PLR_MFG_ADMIN", "MANUFACTURING")
            const warehouse = administrator("PLR_WH_ADMIN", "WAREHOUSE")
            const make = username =>
                ec.resource
                    .script("component://mr-mantle/test/ServiceGrants.js")
                    .held(username, service, {facilityId: org + "_LINE", workEffortName: "Administrator's run"}, [
                        "MANTLE_ACTIVE_ORG"
                    ])
            const sees = username =>
                as(username, () =>
                    ec.resource
                        .script("component://mr-mantle/service/mantle/work/WorkAccess.js")
                        .seenByUser([state.runId])
                        .has(state.runId)
                )
            return {
                made: make(manufacturing),
                refused: make(warehouse),
                seen: sees(manufacturing),
                seenByWarehouse: sees(warehouse),
                seenByPlanner: sees("plr_planner")
            }
        },
        then({made, refused, seen, seenByWarehouse, seenByPlanner}) {
            made.error == ""
            run(made.workEffortId).facilityId == org + "_LINE"
            refused.error.includes("RECORD_UNAVAILABLE")
            seen == true
            seenByWarehouse == false
            seenByPlanner == true
        }
    }
)
