// Work requirements and the work that meets them (mantle.request.WorkRequirementServices, WorkRequirements.js;
// WorkRequirementFulfillment restored from Data-Model-Review R25): a requirement of a piece of equipment stored by a planner
// and refused to a reader, to another organization's planner, with no subject or two, and with no description; a maintenance
// work order linked to it (Tests, then Fixes on a second link), another organization's work order and an unknown type
// refused; the requirement following its work (Fulfilled when all of it not cancelled is done, Approved again when work is
// reopened or a link removed); a withdrawn requirement taking no work; a project's requirement met by a work item of the
// project and not by another project's; and a product's requirement met by a production run of its organization, refused to a
// production reader. Standalone: spec-local organizations, a facility, equipment, a product, groups and users, work efforts
// written as rows, the services called as each user with the artifact check aside (their own permission and scope checks
// decide).
// Run: ./moq test mr-mantle --spec WorkRequirements
const prefix = "WRQ_SPEC"
const orgA = prefix + "_A",
    orgB = prefix + "_B",
    since = "2000-01-01T00:00:00Z"
const S = "mantle.request.WorkRequirementServices."
const REQUIREMENT = "mantle.request.requirement.Requirement",
    LINK = "mantle.request.requirement.WorkRequirementFulfillment",
    WORK = "mantle.work.effort.WorkEffort"
const state = {}

// the service's answer as a user, or the reason code it refuses with
function as(username, service, parameters = {}) {
    login(username)
    ec.artifactExecution.disableAuthz()
    try {
        return call(service, parameters)
    } catch (error) {
        const match = /([A-Z][A-Z0-9_]+):/.exec(String(error.message))
        return match ? match[1] : "ERROR " + error.message
    } finally {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
function organization(partyId, name) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
    call("create#mantle.party.Organization", {partyId, organizationName: name})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
// a user of a spec-local group with the permissions, an agent of the organization
function user(kind, permissions, organizationPartyId) {
    const id = prefix + "_U_" + kind
    call("create#moqui.security.UserGroup", {userGroupId: id, description: "Work requirements " + kind})
    for (const permission of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId: permission, fromDate: since})
    const partyId = prefix + "_P_" + kind
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId, firstName: "Work requirements", lastName: kind})
    call("create#mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtAgent",
        fromPartyId: partyId,
        toPartyId: organizationPartyId,
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
    call("create#moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    call("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: since})
    return id
}
// a maintenance work order of the organization on the asset, as a row
function workOrder(workEffortId, organizationPartyId, assetId, kind) {
    call("create#" + WORK, {
        workEffortId,
        workEffortTypeEnumId: "WetTask",
        purposeEnumId: "WepMaintenance",
        statusId: "WeApproved",
        organizationPartyId,
        ownerPartyId: organizationPartyId,
        workEffortName: workEffortId
    })
    call("create#mantle.work.maintenance.MaintenanceWorkOrder", {workEffortId, assetId, maintenanceKindEnumId: kind})
}
const requirement = requirementId => ec.entity.find(REQUIREMENT).condition("requirementId", requirementId).disableAuthz().one()
const links = requirementId => Array.from(ec.entity.find(LINK).condition("requirementId", requirementId).disableAuthz().list())
// a work effort's status as its screens write it, the entity's rules running
function moveWork(workEffortId, statusId) {
    login("john.doe")
    ec.artifactExecution.disableAuthz()
    ec.entity.find(WORK).condition("workEffortId", workEffortId).disableAuthz().updateAll({statusId})
    return requirement(state.pumpTest).statusId
}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(orgA, "Work Requirements Spec A")
        organization(orgB, "Work Requirements Spec B")
        call("create#mantle.facility.Facility", {
            facilityId: prefix + "_SITE",
            facilityName: "Work requirements site",
            facilityTypeEnumId: "FcTpBuilding",
            ownerPartyId: orgA
        })
        call("create#mantle.facility.Facility", {
            facilityId: prefix + "_OTHER",
            facilityName: "Work requirements other site",
            facilityTypeEnumId: "FcTpBuilding",
            ownerPartyId: orgB
        })
        for (const [assetId, facilityId, ownerPartyId] of [
            [prefix + "_PUMP", prefix + "_SITE", orgA],
            [prefix + "_OTHER_PUMP", prefix + "_OTHER", orgB]
        ])
            call("create#mantle.product.asset.Asset", {
                assetId,
                assetTypeEnumId: "AstTpEquipment",
                assetName: assetId,
                ownerPartyId,
                facilityId
            })
        state.planner = user("PLANNER", ["MAINTENANCE_VIEW", "MAINTENANCE_PLAN"], orgA)
        state.reader = user("READER", ["MAINTENANCE_VIEW"], orgA)
        state.otherPlanner = user("OTHER", ["MAINTENANCE_VIEW", "MAINTENANCE_PLAN"], orgB)
        state.inspector = user("INSPECTOR", ["QUALITY_INSPECT"], orgA)
        state.productionReader = user("PRODREADER", ["PRODUCTION_VIEW"], orgA)
        workOrder(prefix + "_WO1", orgA, prefix + "_PUMP", "MkPreventive")
        workOrder(prefix + "_WO2", orgA, prefix + "_PUMP", "MkCorrective")
        workOrder(prefix + "_WO_B", orgB, prefix + "_OTHER_PUMP", "MkCorrective")
    },
    cleanupSpec() {
        ec.message.clearErrors()
        login("john.doe")
    }
})

feature("a planner stores a requirement of equipment; a reader, another organization and a bad request are refused", {
    when() {
        const stored = as(state.planner, S + "store#WorkRequirement", {
            assetId: prefix + "_PUMP",
            description: "Annual insulation resistance test",
            reason: "IEC 60204-1"
        })
        state.pumpTest = stored.requirementId
        return {
            stored,
            row: requirement(stored.requirementId),
            reader: as(state.reader, S + "store#WorkRequirement", {assetId: prefix + "_PUMP", description: "A test"}),
            other: as(state.otherPlanner, S + "store#WorkRequirement", {assetId: prefix + "_PUMP", description: "A test"}),
            none: as(state.planner, S + "store#WorkRequirement", {description: "A test"}),
            two: as(state.planner, S + "store#WorkRequirement", {
                assetId: prefix + "_PUMP",
                productId: "WRQ",
                description: "A test"
            }),
            undescribed: as(state.planner, S + "store#WorkRequirement", {assetId: prefix + "_PUMP"})
        }
    },
    then({stored, row, reader, other, none, two, undescribed}) {
        stored.statusId == "RqmtStApproved"
        row.requirementTypeEnumId == "RqTpWork"
        row.organizationPartyId == orgA
        row.facilityId == prefix + "_SITE"
        row.reason == "IEC 60204-1"
        reader == "PERMISSION_DENIED"
        other == "RECORD_UNAVAILABLE"
        none == "SUBJECT_REQUIRED"
        two == "SUBJECT_REQUIRED"
        undescribed == "DESCRIPTION_REQUIRED"
    }
})

feature("a work order is linked as the work that tests it; a second link changes the type; other work and types are refused", {
    when() {
        const choices = as(state.planner, S + "find#WorkRequirements", {workEffortId: prefix + "_WO1"})
        const linked = as(state.planner, S + "link#WorkRequirementFulfillment", {
            requirementId: state.pumpTest,
            workEffortId: prefix + "_WO1",
            fulfillmentTypeEnumId: "WrfTests"
        })
        const first = links(state.pumpTest)
            .map(row => row.fulfillmentTypeEnumId)
            .join(",")
        as(state.planner, S + "link#WorkRequirementFulfillment", {
            requirementId: state.pumpTest,
            workEffortId: prefix + "_WO1",
            fulfillmentTypeEnumId: "WrfFixes"
        })
        const relinked = links(state.pumpTest)
        as(state.planner, S + "link#WorkRequirementFulfillment", {
            requirementId: state.pumpTest,
            workEffortId: prefix + "_WO1",
            fulfillmentTypeEnumId: "WrfTests"
        })
        const after = as(state.planner, S + "find#WorkRequirements", {workEffortId: prefix + "_WO1"})
        return {
            choices,
            linked,
            first,
            relinked,
            after,
            byAsset: as(state.reader, S + "find#WorkRequirements", {assetId: prefix + "_PUMP"}),
            otherWork: as(state.planner, S + "link#WorkRequirementFulfillment", {
                requirementId: state.pumpTest,
                workEffortId: prefix + "_WO_B",
                fulfillmentTypeEnumId: "WrfTests"
            }),
            badType: as(state.planner, S + "link#WorkRequirementFulfillment", {
                requirementId: state.pumpTest,
                workEffortId: prefix + "_WO2",
                fulfillmentTypeEnumId: "WrfSomething"
            }),
            byReader: as(state.reader, S + "link#WorkRequirementFulfillment", {
                requirementId: state.pumpTest,
                workEffortId: prefix + "_WO2",
                fulfillmentTypeEnumId: "WrfFixes"
            })
        }
    },
    then({choices, linked, first, relinked, after, byAsset, otherWork, badType, byReader}) {
        choices.subjectKind == "equipment"
        choices.defaultTypeEnumId == "WrfTests"
        choices.mayLink == true
        choices.candidateList.some(row => row.requirementId == state.pumpTest)
        linked.statusId == "RqmtStApproved"
        first == "WrfTests"
        relinked.length == 1
        relinked[0].fulfillmentTypeEnumId == "WrfFixes"
        relinked[0].linkedByUserId == state.planner
        after.requirementList.length == 1
        after.requirementList[0].fulfillmentTypeEnumId == "WrfTests"
        !after.candidateList.some(row => row.requirementId == state.pumpTest)
        byAsset.maySave == false
        byAsset.requirementList[0].linkList[0].workEffortId == prefix + "_WO1"
        otherWork == "RECORD_UNAVAILABLE"
        badType == "TYPE_INVALID"
        byReader == "PERMISSION_DENIED"
    }
})

feature(
    "the requirement follows its work: Fulfilled when all of it is done, a cancelled one counting as neither, Approved when reopened",
    {
        when() {
            as(state.planner, S + "link#WorkRequirementFulfillment", {
                requirementId: state.pumpTest,
                workEffortId: prefix + "_WO2",
                fulfillmentTypeEnumId: "WrfFixes"
            })
            const oneDone = moveWork(prefix + "_WO1", "WeComplete")
            const otherCancelled = moveWork(prefix + "_WO2", "WeCancelled")
            const reopened = moveWork(prefix + "_WO1", "WeInProgress")
            const closed = moveWork(prefix + "_WO1", "WeClosed")
            const unlinked = as(state.planner, S + "unlink#WorkRequirementFulfillment", {
                requirementId: state.pumpTest,
                workEffortId: prefix + "_WO1"
            })
            return {oneDone, otherCancelled, reopened, closed, unlinked, left: links(state.pumpTest).length}
        },
        then({oneDone, otherCancelled, reopened, closed, unlinked, left}) {
            oneDone == "RqmtStApproved"
            otherCancelled == "RqmtStFulfilled"
            reopened == "RqmtStApproved"
            closed == "RqmtStFulfilled"
            // only the cancelled work order is left: nothing done meets it
            unlinked.statusId == "RqmtStApproved"
            left == 1
        }
    }
)

feature("a withdrawn requirement takes no work, and its work alone decides any other status", {
    when() {
        const withdrawn = as(state.planner, S + "store#WorkRequirement", {
            requirementId: state.pumpTest,
            statusId: "RqmtStRejected"
        })
        return {
            withdrawn,
            link: as(state.planner, S + "link#WorkRequirementFulfillment", {
                requirementId: state.pumpTest,
                workEffortId: prefix + "_WO1",
                fulfillmentTypeEnumId: "WrfTests"
            }),
            fulfil: as(state.planner, S + "store#WorkRequirement", {requirementId: state.pumpTest, statusId: "RqmtStFulfilled"})
        }
    },
    then({withdrawn, link, fulfil}) {
        withdrawn.statusId == "RqmtStRejected"
        link == "REQUIREMENT_REJECTED"
        fulfil == "STATUS_INVALID"
    }
})

feature("a project's requirement is met by a work item of the project, not by another project's", {
    when() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const id of ["WRQP", "WRQQ"])
            call("mantle.work.ProjectServices.create#Project", {
                workEffortId: id,
                workEffortName: id,
                visibilityEnumId: "WevWorkGroup",
                assignToPartyId: "EX_JOHN_DOE",
                assignRoleTypeId: "ProjectManager"
            })
        for (const [workEffortId, rootWorkEffortId, purposeEnumId] of [
            ["WRQP-1", "WRQP", "WepFeatureTest"],
            ["WRQQ-1", "WRQQ", "WepNewFeature"]
        ])
            call("create#" + WORK, {
                workEffortId,
                rootWorkEffortId,
                parentWorkEffortId: rootWorkEffortId,
                workEffortTypeEnumId: "WetTask",
                purposeEnumId,
                statusId: "WeInProgress",
                ownerPartyId: "EX_JOHN_DOE",
                workEffortName: workEffortId
            })
        const stored = as("john.doe", S + "store#WorkRequirement", {rootWorkEffortId: "WRQP", description: "Export to CSV"})
        return {
            stored,
            choices: as("john.doe", S + "find#WorkRequirements", {workEffortId: "WRQP-1"}),
            linked: as("john.doe", S + "link#WorkRequirementFulfillment", {
                requirementId: stored.requirementId,
                workEffortId: "WRQP-1",
                fulfillmentTypeEnumId: "WrfTests"
            }),
            otherProject: as("john.doe", S + "link#WorkRequirementFulfillment", {
                requirementId: stored.requirementId,
                workEffortId: "WRQQ-1",
                fulfillmentTypeEnumId: "WrfImplements"
            }),
            outsider: as(state.planner, S + "store#WorkRequirement", {rootWorkEffortId: "WRQP", description: "A need"}),
            byProject: as("john.doe", S + "find#WorkRequirements", {rootWorkEffortId: "WRQP"})
        }
    },
    then({stored, choices, linked, otherProject, outsider, byProject}) {
        stored.statusId == "RqmtStApproved"
        choices.subjectKind == "project"
        choices.defaultTypeEnumId == "WrfTests"
        choices.candidateList.some(row => row.requirementId == stored.requirementId)
        linked.statusId == "RqmtStApproved"
        otherProject == "WORK_OTHER_ORGANIZATION"
        outsider == "RECORD_UNAVAILABLE"
        byProject.maySave == true
        byProject.requirementList[0].linkList[0].fulfillmentTypeText == "Tests"
    }
})

feature("a product's requirement is met by a production run of its organization; a production reader changes nothing", {
    when() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#mantle.product.Product", {
            productId: prefix + "_PROD",
            productName: "Work requirements heater",
            productTypeEnumId: "PtAsset",
            ownerPartyId: orgA
        })
        for (const [workEffortId, organizationPartyId, facilityId] of [
            [prefix + "_RUN", orgA, prefix + "_SITE"],
            [prefix + "_RUN_B", orgB, prefix + "_OTHER"]
        ])
            call("create#" + WORK, {
                workEffortId,
                workEffortTypeEnumId: "WetTask",
                purposeEnumId: "WepProductionRun",
                statusId: "WeInProgress",
                organizationPartyId,
                ownerPartyId: organizationPartyId,
                facilityId,
                workEffortName: workEffortId
            })
        const stored = as(state.inspector, S + "store#WorkRequirement", {
            productId: prefix + "_PROD",
            description: "Hi-pot test",
            reason: "UL 60335-1"
        })
        return {
            stored,
            row: requirement(stored.requirementId),
            linked: as(state.inspector, S + "link#WorkRequirementFulfillment", {
                requirementId: stored.requirementId,
                workEffortId: prefix + "_RUN",
                fulfillmentTypeEnumId: "WrfTests"
            }),
            otherRun: as(state.inspector, S + "link#WorkRequirementFulfillment", {
                requirementId: stored.requirementId,
                workEffortId: prefix + "_RUN_B",
                fulfillmentTypeEnumId: "WrfTests"
            }),
            reader: as(state.productionReader, S + "store#WorkRequirement", {productId: prefix + "_PROD", description: "A test"}),
            read: as(state.productionReader, S + "find#WorkRequirements", {workEffortId: prefix + "_RUN"})
        }
    },
    then({stored, row, linked, otherRun, reader, read}) {
        row.organizationPartyId == orgA
        row.productId == prefix + "_PROD"
        linked.statusId == "RqmtStApproved"
        otherRun == "RECORD_UNAVAILABLE"
        reader == "PERMISSION_DENIED"
        read.subjectKind == "product"
        read.mayLink == false
        read.requirementList[0].requirementId == stored.requirementId
    }
})

feature(
    "an administrator of Manufacturing reads and stores a product's requirement for another organization's run; one of Warehouse does not",
    {
        when() {
            const permissions = ["PRODUCTION_VIEW", "QUALITY_INSPECT"]
            const {grantArea} = ec.resource.script("component://mr-mantle/test/AreaGrants.js")
            const {held} = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
            const manufacturing = user("MFGADMIN", permissions, orgB)
            const warehouse = user("WHADMIN", permissions, orgB)
            grantArea(manufacturing, "MANUFACTURING")
            grantArea(warehouse, "WAREHOUSE")
            const ask = (username, service, parameters) => held(username, S + service, parameters, ["MANTLE_ACTIVE_ORG"])
            const run = {workEffortId: prefix + "_RUN"}
            const before = ask(manufacturing, "find#WorkRequirements", run)
            const stored = ask(manufacturing, "store#WorkRequirement", {
                productId: prefix + "_PROD",
                description: "Burn-in test",
                reason: "The buyer's order"
            })
            const linked = ask(manufacturing, "link#WorkRequirementFulfillment", {
                requirementId: stored.requirementId,
                workEffortId: prefix + "_RUN",
                fulfillmentTypeEnumId: "WrfTests"
            })
            return {
                before,
                stored,
                row: requirement(stored.requirementId),
                linked,
                after: ask(manufacturing, "find#WorkRequirements", run),
                byProduct: ask(manufacturing, "find#WorkRequirements", {productId: prefix + "_PROD"}),
                byWarehouse: ask(warehouse, "find#WorkRequirements", run)
            }
        },
        then({before, stored, row, linked, after, byProduct, byWarehouse}) {
            before.error == ""
            before.mayLink == true
            before.requirementList.length == 1
            stored.error == ""
            row.organizationPartyId == orgA
            linked.error == ""
            after.requirementList.length == 2
            byProduct.requirementList.length == 2
            byWarehouse.error.includes("RECORD_UNAVAILABLE")
        }
    }
)
