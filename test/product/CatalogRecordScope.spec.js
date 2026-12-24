// What a product and a category have (identifications, associations, categories, contents, features) is found as the product or
// category is, under a grant with the organization filters: one of an organization by who works for it, a shared one by all.
// Run: ./moq test mr-mantle --spec CatalogRecordScope
const prefix = "CRS"
const orgA = prefix + "_ORG_A",
    orgB = prefix + "_ORG_B"
const artifact = "mantle.spec.CatalogRecordScope"
const P = "mantle.product."
// a product and a category of each organization and one that all share
const owned = {[orgA]: prefix + "_OF_A", [orgB]: prefix + "_OF_B", _NA_: prefix + "_SHARED"}
// a second product of the other organization, no equipment's model
const another = prefix + "_ANOTHER"
// each entity of their records with the field that names the parent and the fields a row needs beside it
const kept = {
    [P + "ProductAssoc"]: ["productId", {toProductId: owned._NA_, productAssocTypeEnumId: "PatMfgBom", fromDate: 0, quantity: 2}],
    [P + "ProductIdentification"]: ["productId", {productIdTypeEnumId: "PidtUpca", idValue: "099999000016"}],
    [P + "ProductContent"]: ["productId", {productContentTypeEnumId: "PcntDescriptionLong", contentLocation: "dbresource://product/text"}],
    [P + "category.ProductCategoryMember"]: ["productId", {productCategoryId: owned._NA_, fromDate: 0}],
    [P + "category.ProductCategoryIdent"]: ["productCategoryId", {idValue: "1"}],
    [P + "feature.ProductFeatureAppl"]: ["productId", {productFeatureId: prefix, fromDate: 0}]
}

function system(action) {
    login("john.doe")
    const was = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
const make = (entity, values) => call("create#" + entity, values)
// a row as it is stored, without the rules that write others beside it
function put(entity, values) {
    const was = ec.artifactExecution.disableEntityEca()
    try {
        ec.entity.makeValue(entity).setAll(values).create()
    } finally {
        if (!was) ec.artifactExecution.enableEntityEca()
    }
}
function organization(partyId, name) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    make("mantle.party.Organization", {partyId, organizationName: name})
    make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
function user(kind, organizationPartyIds, permissions, grantGroupId) {
    const id = prefix + "_" + kind.toUpperCase()
    make("mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId: id, firstName: "Catalog record scope", lastName: kind})
    for (const toPartyId of organizationPartyIds)
        make("mantle.party.PartyRelationship", {fromPartyId: id, toPartyId, relationshipTypeEnumId: "PrtAgent",
            toRoleTypeId: "OrgInternal", fromDate: 0})
    make("moqui.security.UserGroup", {userGroupId: id, description: "Catalog record scope " + kind})
    for (const userPermissionId of permissions)
        make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: 0})
    make("moqui.security.UserAccount", {userId: id, username: id, partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394", passwordHashType: "SHA"})
    for (const userGroupId of [id, grantGroupId]) make("moqui.security.UserGroupMember", {userId: id, userGroupId, fromDate: 0})
    return id
}
function grant(groupId, authzTypeEnumId, organizationSetId) {
    make("moqui.security.UserGroup", {userGroupId: groupId, description: "Catalog record scope grant"})
    make("moqui.security.ArtifactAuthz", {artifactAuthzId: groupId, userGroupId: groupId, artifactGroupId: prefix + "_ARTIFACT",
        authzTypeEnumId, authzActionEnumId: "AUTHZA_ALL"})
    for (const entityFilterSetId of [organizationSetId, "MANTLE_PRIVATE_CONTACT"])
        make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: groupId, entityFilterSetId})
}
// What the action reads or writes as the user, under the spec's artifact, with their organizations and the one chosen.
function as(username, activeOrganizationPartyId, action) {
    login(username)
    ec.user.setPreference("ACTIVE_ORGANIZATION", activeOrganizationPartyId)
    const was = ec.artifactExecution.disableAuthz()
    call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
    ec.artifactExecution.enableAuthz()
    ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_ALL", true)
    try {
        return action()
    } finally {
        ec.artifactExecution.pop()
        if (was) ec.artifactExecution.disableAuthz()
        ec.user.setPreference("ACTIVE_ORGANIZATION", null)
        for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) ec.user.context.remove(name)
        login("john.doe")
    }
}
const users = {}

spec({
    setupSpec() {
        system(() => {
            organization(orgA, "Catalog record scope A")
            organization(orgB, "Catalog record scope B")
            make("moqui.security.ArtifactGroup", {artifactGroupId: prefix + "_ARTIFACT", description: "Catalog record scope spec"})
            make("moqui.security.ArtifactGroupMember", {artifactGroupId: prefix + "_ARTIFACT", artifactName: artifact,
                artifactTypeEnumId: "AT_OTHER", nameIsPattern: "N", inheritAuthz: "Y"})
            grant(prefix + "_USER_GRANT", "AUTHZT_ALLOW", "MANTLE_USER_ORG")
            grant(prefix + "_ADMIN_GRANT", "AUTHZT_ALWAYS", "MANTLE_ACTIVE_ORG")
            for (const [kind, orgs] of [["one", [orgA]], ["both", [orgA, orgB]], ["none", []]])
                users[kind] = user(kind, orgs, [], prefix + "_USER_GRANT")
            users.planner = user("planner", [orgA], ["PRODUCTION_PLAN", "MAINTENANCE_RESOURCE_VIEW", "MAINTENANCE_RESOURCE_EDIT"],
                prefix + "_USER_GRANT")
            users.admin = user("admin", [orgA, orgB], [], prefix + "_ADMIN_GRANT")
            put(P + "feature.ProductFeature", {productFeatureId: prefix, ownerPartyId: "_NA_", description: "Catalog record scope"})
            for (const [ownerPartyId, id] of Object.entries(owned)) {
                put(P + "Product", {productId: id, pseudoId: id, productName: id, productTypeEnumId: "PtPickAssembly", ownerPartyId})
                put(P + "category.ProductCategory", {productCategoryId: id, pseudoId: id, categoryName: id, ownerPartyId})
            }
            for (const id of Object.values(owned))
                for (const [entity, [parent, values]] of Object.entries(kept)) {
                    const [key, ...others] = Array.from(ec.entity.getEntityDefinition(entity).pkFieldNames)
                    put(entity, {...values, [parent]: id, ...(others.length || key === parent ? {} : {[key]: id})})
                }
            put("mantle.facility.Facility", {facilityId: prefix, facilityName: prefix, facilityTypeEnumId: "FcTpPlant", ownerPartyId: orgA})
            // equipment of one organization, of a model that the other has, with its meter and maintenance plan
            const productId = owned[orgB]
            put("moqui.basic.Enumeration", {enumId: prefix, enumTypeId: "MaintenanceType", description: "Catalog record scope"})
            put(P + "Product", {productId: another, pseudoId: another, productName: another, productTypeEnumId: "PtAsset", ownerPartyId: orgB})
            for (const [id, modelId] of [[prefix, productId], [another, another]]) {
                put(P + "maintenance.ProductMeter", {productMeterId: id, productId: modelId, meterName: "Hours", meterUomId: "TF_hr"})
                put(P + "maintenance.ProductMaintenance", {productMaintenanceId: id, productId: modelId, maintenanceTypeEnumId: prefix,
                    intervalProductMeterId: id, intervalQuantity: 500})
            }
            put(P + "asset.Asset", {assetId: prefix, assetTypeEnumId: "AstTpEquipment", statusId: "AstInUse", ownerPartyId: orgA,
                facilityId: prefix, productId})
        })
    }
})

feature("a product's and a category's records are found as it is: by who works for its organization, and a shared one's by all", {
    when() {
        const found = []
        for (const [username, active, organizations] of [[users.one, null, [orgA]], [users.both, null, [orgA, orgB]],
            [users.none, null, []], [users.admin, orgB, [orgB]]]) {
            const expected = organizations.concat("_NA_").map(ownerPartyId => owned[ownerPartyId]).join()
            as(username, active, () => {
                for (const [entity, [parent]] of Object.entries(kept)) {
                    const ids = Array.from(ec.entity.find(entity).condition(parent, "in", Object.values(owned)).orderBy(parent).list())
                        .map(row => row[parent]).join()
                    if (ids !== expected) found.push([username, entity, ids, expected].join(" "))
                }
            })
        }
        return {found}
    },
    then({found}) {
        found.join("\n") == ""
    }
})

feature("a user adds an identification to a shared product, and finds it", {
    when() {
        return as(users.one, null, () => {
            const {productIdentificationId} = make(P + "ProductIdentification", {productId: owned._NA_, productIdTypeEnumId: "PidtSku", idValue: "CRS-1"})
            return {row: ec.entity.find(P + "ProductIdentification").condition({productIdentificationId}).one()}
        })
    },
    then({row}) {
        row.idValue == "CRS-1"
        row.productId == owned._NA_
    }
})

feature("a planner makes a run for a product of their organization and for a shared one, each with its parts", {
    when() {
        const products = [owned[orgA], owned._NA_]
        const runs = as(users.planner, null, () => products.map(productId => {
            const {workEffortId} = call("mantle.work.ManufacturingServices.create#ProductionRun", {facilityId: prefix, ownerPartyId: orgA,
                workEffortName: prefix, produceProductId: productId, produceEstimatedQuantity: 3})
            const {bomDetailList} = call("mantle.work.ManufacturingServices.get#ProductBomDetail", {productId})
            call("mantle.work.WorkEffortServices.add#WorkEffortProduct", {workEffortId, productId, typeEnumId: "WeptProduce", estimatedQuantity: 1})
            return {workEffortId, productId, parts: Array.from(bomDetailList).map(({bomQuantity, productIdSet}) => [productIdSet[0], bomQuantity.toNumber()].join())}
        }))
        // a run under another run: one of their organization, not another's
        system(() => put("mantle.work.effort.WorkEffort", {workEffortId: prefix + "_THEIRS", workEffortTypeEnumId: "WetEvent",
            purposeEnumId: "WepProductionRun", ownerPartyId: orgB, organizationPartyId: orgB}))
        const [under, theirs] = [runs[0].workEffortId, prefix + "_THEIRS"].map(parentWorkEffortId => as(users.planner, null, () => {
            ec.message.pushErrors()
            try {
                return call("mantle.work.ManufacturingServices.create#ProductionRun", {facilityId: prefix, ownerPartyId: orgA, parentWorkEffortId})
                    ?.workEffortId || null
            } catch (error) {
                return null
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
            }
        }))
        return {runs, under, theirs}
    },
    then({runs, under, theirs}) {
        !!under && theirs == null
        const lines = ({workEffortId}) => system(() => Array.from(ec.entity.find("mantle.work.effort.WorkEffortProduct")
            .condition({workEffortId}).orderBy("typeEnumId").list()).map(row => [row.typeEnumId, row.productId, row.estimatedQuantity.toNumber()].join()))
        runs.every(run => run.parts.join(" ") === owned._NA_ + ",2")
        runs.every(run => lines(run).join(" ") === "WeptConsume," + owned._NA_ + ",6 WeptProduce," + run.productId + ",4")
    }
})

feature("equipment keeps the maintenance plan and the meter of its model, whichever organization has the model", {
    when() {
        const E = "mantle.product.EquipmentServices."
        return as(users.planner, null, () => {
            const {nextMaintenanceInterval} = call(E + "get#AssetMaintenanceNeeded", {assetId: prefix, productMaintenanceId: prefix})
            const {modelRow} = ec.resource.script("component://mr-mantle/service/mantle/product/MaintenanceResources.js")
            const asset = ec.entity.find(P + "asset.Asset").condition({assetId: prefix}).one()
            const found = [prefix, another].map(id => ["ProductMaintenance", "ProductMeter"].map(name =>
                modelRow(P + "maintenance." + name, {[name.charAt(0).toLowerCase() + name.slice(1) + "Id"]: id}, asset)?.productId ?? "none").join()).join(" ")
            return {found, nextMaintenanceInterval, ...call(E + "create#AssetMaintenance", {assetId: prefix, productMaintenanceId: prefix, statusId: "AsMntCreated"})}
        })
    },
    then({found, nextMaintenanceInterval, assetMaintenanceId}) {
        const row = system(() => ec.entity.find(P + "maintenance.AssetMaintenance").condition({assetMaintenanceId}).one())
        // its own model's, and not those of another product that the user does not find
        found == [owned[orgB], owned[orgB]].join() + " none,none"
        nextMaintenanceInterval.toNumber() == 500
        row.maintenanceTypeEnumId == prefix
        row.intervalProductMeterId == prefix
        row.intervalUomId == "TF_hr"
    }
})
