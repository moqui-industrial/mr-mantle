// A party merge moves the dated rows of every party-keyed entity in its table (PartyPeriodMerge.js) and a price list's parties:
// the past two duplicates share stands, a period both hold now is kept once, a real conflict is refused by the preview before
// anything is written, and nothing but a merge changes a row's party.
const duplicates = "mantle.party.DuplicateServices."
const now = Date.now()
const org = "PMRG_ORG",
    product = "PMRG_PRODUCT",
    asset = "PMRG_ASSET"
// entity, the rest of its business match, and the fields that decide whether two periods hold the same thing
const tables = [
    ["mantle.product.ProductParty", {productId: product, roleTypeId: "Supplier"}, {otherPartyItemId: "A-1"}],
    ["mantle.product.store.ProductStoreParty", {productStoreId: "PMRG_STORE", roleTypeId: "StoreStaff"}],
    ["mantle.product.store.ProductStoreGroupParty", {productStoreGroupId: "PMRG_GROUP", roleTypeId: "StoreStaff"}],
    ["mantle.request.requirement.RequirementParty", {requirementId: "PMRG_REQ", roleTypeId: "Supplier"}],
    ["mantle.product.asset.AssetPartyAssignment", {assetId: asset, roleTypeId: "BookingApprover"}],
    ["mantle.product.asset.AssetPoolParty", {assetPoolId: "PMRG_POOL"}, {roleTypeId: "Vendor"}],
    ["mantle.humanres.position.EmplPositionParty", {emplPositionId: "PMRG_SEAT", roleTypeId: "Manager"}],
    ["mantle.humanres.position.EmplPositionClassParty", {emplPositionClassId: "Programmer"}],
    ["mantle.order.return.ReturnParty", {returnId: "PMRG_RETURN", roleTypeId: "Manager"}],
    ["mantle.other.tax.TaxAuthorityParty", {taxAuthorityId: "UsaIrs"}, {partyTaxId: "12-3456789", isExempt: "Y"}]
]
const idOf = entity =>
    entity
        .split(".")
        .pop()
        .replace(/^./, c => c.toLowerCase()) + "Id"
const read = (entity, id) => ec.entity.find(entity).condition(idOf(entity), id).useCache(false).one()
const add = (entity, fields) => call("create#" + entity, fields)[idOf(entity)]
const millis = value => (value == null ? null : Number(value))
function refused(service, params) {
    try {
        call(service, params)
        return ""
    } catch (error) {
        ec.message.clearErrors()
        return String(error.message)
    }
}
// two duplicates, the first merged into the second
function pair(name) {
    const fromPartyId = "PMRG_" + name + "_A",
        toPartyId = "PMRG_" + name + "_B"
    for (const partyId of [fromPartyId, toPartyId]) call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    return {fromPartyId, toPartyId}
}
const preview = parties => call(duplicates + "check#PartyMerge", parties)
const merge = parties => refused(duplicates + "merge#Parties", parties)
function user(userId, permissions) {
    call("create#mantle.party.Party", {partyId: userId, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.PartyRelationship", {
        fromPartyId: userId,
        toPartyId: org,
        relationshipTypeEnumId: "PrtAgent",
        fromDate: 0
    })
    call("create#moqui.security.UserGroup", {userGroupId: userId, description: userId})
    for (const userPermissionId of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: userId, userPermissionId, fromDate: 0})
    call("create#moqui.security.UserAccount", {
        userId,
        username: userId,
        partyId: userId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    call("create#moqui.security.UserGroupMember", {userId, userGroupId: userId, fromDate: 0})
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#mantle.party.Party", {partyId: org, partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.party.Organization", {partyId: org, organizationName: "Merge periods"})
        call("create#mantle.party.PartyRole", {partyId: org, roleTypeId: "OrgInternal"})
        call("create#mantle.product.Product", {productId: product, productName: product, ownerPartyId: org})
        call("create#mantle.product.store.ProductStore", {productStoreId: "PMRG_STORE", organizationPartyId: org})
        call("create#mantle.product.store.ProductStoreGroup", {productStoreGroupId: "PMRG_GROUP", description: "Merge periods"})
        call("create#mantle.request.requirement.Requirement", {requirementId: "PMRG_REQ", requirementTypeEnumId: "RqTpProduct"})
        for (const assetId of [asset, "PMRG_LAPTOP"])
            call("create#mantle.product.asset.Asset", {assetId, assetTypeEnumId: "AstTpEquipment", ownerPartyId: org})
        call("create#mantle.product.asset.AssetPool", {assetPoolId: "PMRG_POOL", ownerPartyId: org})
        for (const emplPositionId of ["PMRG_SEAT", "PMRG_SEAT_2"])
            call("create#mantle.humanres.position.EmplPosition", {
                emplPositionId,
                emplPositionClassId: "Programmer",
                organizationPartyId: org
            })
        for (const returnId of ["PMRG_RETURN", "PMRG_RETURN_2"])
            call("create#mantle.order.return.ReturnHeader", {returnId, statusId: "ReturnCreated", vendorPartyId: org})
    },
    setup() {
        ec.artifactExecution.disableAuthz()
        ec.user.setEffectiveTime(now)
    },
    cleanup() {
        ec.user.setEffectiveTime(null)
        ec.message.clearErrors()
        ec.artifactExecution.enableAuthz()
    }
})

feature("two duplicates with rows in every table lose none, keep the past they share and hold one current period", {
    when() {
        const parties = pair("KEEP")
        const {fromPartyId, toPartyId} = parties
        const ids = tables.map(([entity, key, values]) => {
            const row = (partyId, fromDate, thruDate) => add(entity, {...key, ...values, partyId, fromDate, thruDate})
            return [
                row(fromPartyId, now - 500, now - 200),
                row(toPartyId, now - 400, now - 300),
                row(toPartyId, now - 100),
                row(fromPartyId, now - 50)
            ]
        })
        const checked = preview(parties)
        const error = merge(parties)
        const merged = tables.map(([entity], i) => {
            const rows = ids[i].map(id => read(entity, id))
            return {
                entity,
                parties: rows.map(row => row?.partyId),
                starts: rows.map(row => millis(row?.fromDate)),
                ends: rows.map(row => millis(row?.thruDate))
            }
        })
        // the period kept can still be ended and opened again beside the one folded into it, but takes no time of another
        const later = tables.map(([entity, key, values], i) => {
            const change = fields => refused("update#" + entity, {[idOf(entity)]: ids[i][2], ...fields})
            const ended = change({thruDate: now + 100})
            const opened = change({thruDate: null})
            return {entity, errors: ended + opened, earlier: change({fromDate: now - 350})}
        })
        return {checked, error, merged, later}
    },
    then(r) {
        r.checked.allowed && r.error === ""
        r.merged.filter(row => !row.parties.every(partyId => partyId === "PMRG_KEEP_B")).map(row => row.entity) == []
        r.merged.every(row => JSON.stringify(row.starts) === JSON.stringify([now - 500, now - 400, now - 100, now - 50]))
        r.merged.every(row => JSON.stringify(row.ends) === JSON.stringify([now - 200, now - 300, null, now]))
        r.later.filter(row => row.errors || !row.earlier.includes("DATED_OVERLAP")) == []
    }
})

feature("the preview refuses a real conflict in any table, and the merge writes nothing", {
    when() {
        const results = tables.map(([entity, key, values], i) => {
            const parties = pair("CLASH" + i)
            // the surviving party's period starts later and does not end, so neither covers the other
            const theirs = add(entity, {...key, ...values, partyId: parties.fromPartyId, fromDate: now - 10})
            const ours = add(entity, {...key, ...values, partyId: parties.toPartyId, fromDate: now + 500})
            const checked = preview(parties)
            const error = merge(parties)
            const rows = [read(entity, theirs), read(entity, ours)]
            return {
                entity,
                refused: checked.reasonCode === "DATED_OVERLAP" && error.includes("DATED_OVERLAP"),
                kept:
                    rows[0].partyId === parties.fromPartyId &&
                    rows[0].thruDate == null &&
                    rows[1].partyId === parties.toPartyId &&
                    ec.entity.find("mantle.party.Party").condition("partyId", parties.fromPartyId).one().mergedToPartyId == null
            }
        })
        return {results}
    },
    then({results}) {
        results.filter(row => !row.refused).map(row => row.entity) == []
        results.filter(row => !row.kept).map(row => row.entity) == []
    }
})

feature("a tax id, an exemption and a supplier's item number the survivor does not have are not folded away", {
    when() {
        const differ = (name, entity, key, theirs, ours) => {
            const parties = pair(name)
            add(entity, {...key, ...theirs, partyId: parties.fromPartyId, fromDate: now - 10})
            add(entity, {...key, ...ours, partyId: parties.toPartyId, fromDate: now - 20})
            return preview(parties).reasonCode
        }
        const tax = tables.find(([entity]) => entity.endsWith("TaxAuthorityParty"))
        const supplier = tables[0]
        const codes = [
            differ("TAXID", tax[0], tax[1], {partyTaxId: "1"}, {partyTaxId: "2"}),
            differ("EXEMPT", tax[0], tax[1], {isExempt: "N"}, {isExempt: "Y"}),
            differ("NOFLAG", tax[0], tax[1], {isExempt: "N"}, {}),
            differ("ITEM", supplier[0], supplier[1], {otherPartyItemId: "A-1"}, {}),
            differ("NOITEM", supplier[0], supplier[1], {}, {otherPartyItemId: "A-1"})
        ]
        return {codes}
    },
    then({codes}) {
        codes == ["DATED_OVERLAP", "DATED_OVERLAP", null, "DATED_OVERLAP", null]
    }
})

feature("a role one party holds at a time moves beside another holder's periods, and a folded holding keeps its return task", {
    when() {
        const parties = pair("HOLD")
        const {fromPartyId, toPartyId} = parties
        const other = "PMRG_HOLD_OTHER"
        call("create#mantle.party.Party", {partyId: other, partyTypeEnumId: "PtyPerson"})
        const exclusive = [
            ["mantle.product.asset.AssetPartyAssignment", {assetId: "PMRG_LAPTOP", roleTypeId: "Custodian"}],
            ["mantle.humanres.position.EmplPositionParty", {emplPositionId: "PMRG_SEAT_2", roleTypeId: "Employee"}],
            ["mantle.order.return.ReturnParty", {returnId: "PMRG_RETURN_2", roleTypeId: "Assignee"}]
        ].map(([entity, key]) => {
            const ids = [
                add(entity, {...key, partyId: toPartyId, fromDate: now - 300, thruDate: now - 200}),
                add(entity, {...key, partyId: other, fromDate: now - 200, thruDate: now - 100}),
                add(entity, {...key, partyId: fromPartyId, fromDate: now - 100})
            ]
            return {entity, ids, clash: refused("create#" + entity, {...key, partyId: toPartyId, fromDate: now - 50})}
        })
        // both records hold the laptop as its users, and the merged one has an open return task
        const holding = {assetId: "PMRG_LAPTOP", roleTypeId: "Manager"}
        const folded = add("mantle.product.asset.AssetPartyAssignment", {...holding, partyId: fromPartyId, fromDate: now - 10})
        add("mantle.product.asset.AssetPartyAssignment", {...holding, partyId: toPartyId, fromDate: now - 20})
        const W = "mantle.work.effort."
        const {workEffortId} = call("create#" + W + "WorkEffort", {workEffortTypeEnumId: "WetTask", statusId: "WeInPlanning"})
        call("create#" + W + "WorkEffortAssetAssign", {
            workEffortId,
            assetId: "PMRG_LAPTOP",
            fromDate: now,
            statusId: "WeaaAssigned"
        })
        call("create#" + W + "WorkEffortParty", {workEffortId, partyId: fromPartyId, roleTypeId: "Manager", fromDate: now})
        call("create#mantle.humanres.checklist.ChecklistStep", {workEffortId, sourceLinkEnumId: "ClsEquipmentReturn"})
        const error = merge(parties)
        return {
            error,
            clashes: exclusive.map(row => row.clash),
            holders: exclusive.map(({entity, ids}) => ids.map(id => read(entity, id).partyId)),
            folded: read("mantle.product.asset.AssetPartyAssignment", folded),
            task: ec.entity
                .find(W + "WorkEffort")
                .condition({workEffortId})
                .useCache(false)
                .one().statusId
        }
    },
    then(r) {
        r.error === ""
        r.clashes.every(error => error.includes("DATED_OVERLAP"))
        r.holders.every(row => JSON.stringify(row) === JSON.stringify(["PMRG_HOLD_B", "PMRG_HOLD_OTHER", "PMRG_HOLD_B"]))
        millis(r.folded.thruDate) === now && r.folded.partyId === "PMRG_HOLD_B"
        r.task === "WeInPlanning"
    }
})

feature("a price list keeps its counterparty through a merge, published or not, and no other write changes it", {
    when() {
        const parties = pair("LIST")
        const P = "mantle.product.ProductPriceList"
        for (const state of ["draft", "published"]) {
            const priceListId = "PMRG_" + state
            call("create#" + P, {productPriceListId: priceListId, organizationPartyId: org, direction: "sales", statusId: "PplDraft", fromDate: now})
            call("create#" + P + "Party", {
                productPriceListId: priceListId,
                partyId: parties.fromPartyId,
                roleTypeId: "Customer",
                changeReason: "First customer"
            })
            call("update#" + P, {productPriceListId: priceListId, statusId: state === "draft" ? "PplDraft" : "PplPublished"})
        }
        const key = {productPriceListId: "PMRG_published", partyId: parties.fromPartyId, roleTypeId: "Customer"}
        const removed = refused("delete#" + P + "Party", key)
        const added = refused("create#" + P + "Party", {...key, roleTypeId: "Vendor"})
        const error = merge(parties)
        const rows = Array.from(
            ec.entity
                .find(P + "Party")
                .condition("productPriceListId", "in", ["PMRG_draft", "PMRG_published"])
                .orderBy("productPriceListId")
                .list()
        )
        return {removed, added, error, rows}
    },
    then(r) {
        r.removed.includes("PRICE_LIST_PUBLISHED") && r.added.includes("PRICE_LIST_PUBLISHED")
        r.error === ""
        r.rows.map(row => [row.partyId, row.roleTypeId, row.changeReason]) ==
            [
                ["PMRG_LIST_B", "Customer", "First customer"],
                ["PMRG_LIST_B", "Customer", "First customer"]
            ]
    }
})

feature("outside a merge a row keeps its party, and a merged party takes no new row", {
    when() {
        const parties = pair("STAY")
        const moves = tables.map(([entity, key, values]) => {
            const id = add(entity, {...key, ...values, partyId: parties.fromPartyId, fromDate: now + 5000})
            const error = refused("update#" + entity, {[idOf(entity)]: id, partyId: parties.toPartyId})
            return {entity, ok: error.includes("ASSIGNMENT_MISMATCH") && read(entity, id).partyId === parties.fromPartyId}
        })
        const error = merge(parties)
        const late = tables.map(([entity, key, values]) => ({
            entity,
            ok: refused("create#" + entity, {...key, ...values, partyId: parties.fromPartyId, fromDate: now}).includes(
                "PARTY_UNAVAILABLE"
            )
        }))
        return {moves, error, late}
    },
    then(r) {
        r.moves.filter(row => !row.ok).map(row => row.entity) == []
        r.error === ""
        r.late.filter(row => !row.ok).map(row => row.entity) == []
    }
})

feature("a user who merges may only give the survivor staff authority they could give a person", {
    when() {
        user("PMRG_MERGER", ["CONTACT_ADMIN"])
        user("PMRG_EDITOR", ["CONTACT_ADMIN", "COMMERCE_VIEW", "COMMERCE_STORE_EDIT", "PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"])
        const check = (userId, parties) => {
            login(userId)
            ec.artifactExecution.disableAuthz()
            try {
                ec.resource
                    .script("component://mr-mantle/service/mantle/party/PartyPeriodMerge.js")
                    .check(parties.toPartyId, parties.fromPartyId, false)
                return "allowed"
            } catch (error) {
                return String(error.message)
            } finally {
                ec.message.clearErrors()
                login("john.doe")
                ec.artifactExecution.disableAuthz()
                ec.user.setEffectiveTime(now)
            }
        }
        const staff = pair("STAFF"),
            seat = pair("SEATED"),
            past = pair("FORMER")
        add("mantle.product.store.ProductStoreParty", {...tables[1][1], partyId: staff.fromPartyId, fromDate: now - 10})
        call("create#mantle.humanres.position.EmplPosition", {
            emplPositionId: "PMRG_SEAT_3",
            emplPositionClassId: "Programmer",
            organizationPartyId: org
        })
        const holder = {emplPositionId: "PMRG_SEAT_3", roleTypeId: "Employee"}
        add("mantle.humanres.position.EmplPositionParty", {...holder, partyId: seat.fromPartyId, fromDate: now - 10})
        add("mantle.humanres.position.EmplPositionParty", {
            ...holder,
            partyId: past.fromPartyId,
            fromDate: now - 30,
            thruDate: now - 10
        })
        // the merged party's login moves too, so it would get what the surviving party may do
        const holding = (name, isDisabled) => {
            const parties = pair(name)
            add("mantle.product.store.ProductStoreParty", {...tables[1][1], partyId: parties.toPartyId, fromDate: now - 10})
            call("create#moqui.security.UserAccount", {
                username: parties.fromPartyId,
                partyId: parties.fromPartyId,
                disabled: isDisabled
            })
            return parties
        }
        const enabled = holding("LOGIN", "N"),
            disabled = holding("CLOSED", "Y")
        return {
            merger: [staff, seat, enabled, past, disabled].map(parties => check("PMRG_MERGER", parties)),
            editor: [staff, seat, enabled].map(parties => check("PMRG_EDITOR", parties))
        }
    },
    then(r) {
        r.merger.slice(0, 3).every(answer => answer.includes("PERMISSION_DENIED"))
        r.merger.slice(3) == ["allowed", "allowed"]
        r.editor == ["allowed", "allowed", "allowed"]
    }
})

// Rows the guard never saw (imported ones) can overlap on the merged party itself.
feature("the preview compares the merged party's own periods too", {
    when() {
        const {mergePeriods} = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")
        const row = (partyId, from, thru) => ({partyId, fromDate: now + from, thruDate: thru == null ? null : now + thru})
        const answer = rows => {
            let refused = false
            const folds = mergePeriods(
                rows,
                "B",
                "A",
                () => "one",
                () => true,
                () => {
                    refused = true
                    throw new Error("refused")
                }
            )
            return refused ? "refused" : folds
        }
        const attempt = rows => {
            try {
                return answer(rows)
            } catch (error) {
                return error.message
            }
        }
        return {
            current: attempt([row("A", -50), row("A", -10)]),
            scheduled: attempt([row("A", 10, 50), row("A", 40)]),
            past: attempt([row("A", -50, -10), row("A", -30, -5)]),
            apart: attempt([row("A", -50, 10), row("A", 10)]),
            folded: attempt([row("B", -100), row("A", -50), row("A", -10)])
        }
    },
    then(r) {
        r.current === "refused" && r.scheduled === "refused"
        r.past === 0 && r.apart === 0
        r.folded === 2
    }
})

// A merge holds the party and then asks for the store, asset, pool or seat. A writer holding one of those must not be waiting for
// the party: each is started while the first thread holds the party, which then takes the parent.
feature("the party who triages a project's requests or approves its work is the survivor after a merge", {
    when() {
        const {fromPartyId, toPartyId} = pair("TRIAGE")
        const workEffortId = "PMRG_PROJECT"
        call("create#mantle.work.effort.WorkEffort", {
            workEffortId,
            rootWorkEffortId: workEffortId,
            workEffortTypeEnumId: "WetProject",
            workEffortName: "Merge project",
            statusId: "WeInProgress"
        })
        call("mantle.work.ProjectServices.store#ProjectProfile", {workEffortId, intakeTriagePartyId: fromPartyId})
        call("create#mantle.work.effort.WorkEffortSetting", {
            workEffortId,
            settingTypeEnumId: "WstApproverParty",
            settingValue: fromPartyId
        })
        const {projectPolicyId} = call("create#mantle.work.effort.ProjectPolicy", {
            organizationPartyId: org,
            intakeTriagePartyId: fromPartyId,
            fromDate: now
        })
        const refusal = merge({fromPartyId, toPartyId})
        const own = entity => ec.entity.find(entity).condition("workEffortId", workEffortId).useCache(false).one()
        return {
            refusal,
            toPartyId,
            profile: own("mantle.work.effort.ProjectProfile").intakeTriagePartyId,
            approver: own("mantle.work.effort.WorkEffortSetting").settingValue,
            policy: ec.entity.find("mantle.work.effort.ProjectPolicy").condition({projectPolicyId}).one().intakeTriagePartyId,
            audit: ec.entity
                .find("moqui.entity.EntityAuditLog")
                .condition({
                    changedEntityName: "mantle.work.effort.ProjectPolicy",
                    changedFieldName: "intakeTriagePartyId",
                    pkPrimaryValue: projectPolicyId
                })
                .list()
                .map(row => row.oldValueText + " " + row.newValueText),
            fromPartyId
        }
    },
    then({refusal, fromPartyId, toPartyId, profile, approver, policy, audit}) {
        refusal == "" && profile == toPartyId && approver == toPartyId && policy == toPartyId
        audit == [fromPartyId + " " + toPartyId]
    }
})

feature("a merged person's calendars are the survivor's: their links end with the account that came with them", {
    when() {
        const CALENDAR = "mantle.work.calendar.Calendar",
            SHARE = "mantle.work.calendar.CalendarShare",
            ACCOUNT = "moqui.security.UserAccount"
        const links = ec.resource.script("component://mr-mantle/service/mantle/work/CalendarLinks.js")
        // a default calendar of the party's own with a link, and an account
        const calendar = (partyId, account = {}) => {
            call("create#" + CALENDAR, {
                calendarId: partyId,
                calendarName: "Calendar",
                calendarKindEnumId: "CalkPersonal",
                ownerPartyId: partyId,
                isDefault: "Y"
            })
            call("create#" + ACCOUNT, {userId: partyId, username: partyId, partyId, ...account})
            call("create#" + SHARE, {
                calendarId: partyId,
                permissionEnumId: "CalpView",
                publishToken: "token-" + partyId,
                fromDate: 0
            })
        }
        const link = partyId => {
            const {share, ended} = links.read("token-" + partyId)
            return [ended ? "ended" : "open", share.thruDate != null].join()
        }
        // the merged one's account is open in the first pair, and past its end date in the second
        const open = pair("CAL"),
            over = pair("CALOVER")
        for (const {fromPartyId, toPartyId} of [open, over]) {
            calendar(fromPartyId, fromPartyId === over.fromPartyId ? {terminateDate: now - 86400000} : {})
            calendar(toPartyId)
        }
        // the merged one's of the first pair is shared, and is no default one any more
        call("create#" + SHARE, {calendarId: open.fromPartyId, userGroupId: "ADMIN", permissionEnumId: "CalpFreeBusy", fromDate: 0})
        const refusal = merge(open)
        const told = () => Array.from(ec.message.getMessages()).filter(text => text.includes("no longer a default")).length
        const first = told()
        const second = merge(over)
        const calendars = [open, over].map(({toPartyId}) =>
            Array.from(ec.entity.find(CALENDAR).condition({ownerPartyId: toPartyId}).orderBy("calendarId").useCache(false).list())
                .map(row => row.calendarId.slice(-1) + row.isDefault)
                .join()
        )
        const merged = [open.fromPartyId, open.toPartyId, over.fromPartyId, over.toPartyId].map(link)
        for (const userId of [open.fromPartyId, open.toPartyId]) call("update#" + ACCOUNT, {userId, disabled: "Y"})
        return {refusal: refusal + second, told: [first, told()], calendars, merged, closed: [link(open.fromPartyId), link(open.toPartyId)]}
    },
    then({refusal, told, calendars, merged, closed}) {
        refusal == "" && told == [1, 1]
        calendars == ["AN,BY", "AN,BY"]
        merged == ["open,false", "open,false", "ended,true", "open,false"]
        closed == ["ended,true", "ended,true"]
    }
})

feature("a merged person's events, the calendars shared with them and their changes of employment are the survivor's", {
    when() {
        const CALENDAR = "mantle.work.calendar.Calendar",
            SHARE = "mantle.work.calendar.CalendarShare",
            WORK = "mantle.work.effort.WorkEffort",
            CHANGE = "mantle.humanres.employment.EmploymentChange"
        const {fromPartyId, toPartyId} = pair("WORK")
        const calendar = (calendarId, ownerPartyId, ...shares) => {
            call("create#" + CALENDAR, {calendarId, calendarName: calendarId, calendarKindEnumId: "CalkShared", ownerPartyId})
            for (const [partyId, permissionEnumId, dates] of shares)
                call("create#" + SHARE, {calendarId, partyId, permissionEnumId, fromDate: 0, ...dates})
        }
        calendar("PMRG_C1", org, [fromPartyId, "CalpManage"])
        calendar("PMRG_C2", org, [fromPartyId, "CalpEdit"], [toPartyId, "CalpView"])
        calendar("PMRG_C3", org, [fromPartyId, "CalpView"], [toPartyId, "CalpManage"])
        calendar("PMRG_C4", toPartyId, [fromPartyId, "CalpEdit"])
        // the higher one ends tomorrow, and one begins then
        const tomorrow = now + 86400000
        calendar("PMRG_C5", org, [org, "CalpManage"], [fromPartyId, "CalpManage", {thruDate: tomorrow}], [toPartyId, "CalpView"])
        calendar("PMRG_C6", org, [fromPartyId, "CalpView", {fromDate: tomorrow}])
        call("create#mantle.work.effort.WorkEffortCategory", {workEffortCategoryId: "PMRG_LABEL", ownerPartyId: fromPartyId})
        const work = (workEffortId, ownerPartyId, workEffortTypeEnumId) =>
            call("create#" + WORK, {
                workEffortId,
                workEffortName: workEffortId,
                ownerPartyId,
                workEffortTypeEnumId,
                statusId: "WeApproved",
                estimatedStartDate: now,
                estimatedCompletionDate: now + 3600000
            })
        // an event in no calendar and a task of their own; of the working hours of both the survivor's count
        work("PMRG_EVENT", fromPartyId, "WetEvent")
        work("PMRG_TASK", fromPartyId, "WetTask")
        work("PMRG_HOURS_A", fromPartyId, "WetAvailable")
        work("PMRG_HOURS_B", toPartyId, "WetAvailable")
        call("create#" + CHANGE, {employmentChangeId: "PMRG_CHANGE", partyId: fromPartyId, organizationPartyId: org})
        call("create#moqui.security.UserAccount", {
            userId: fromPartyId,
            username: fromPartyId,
            partyId: fromPartyId,
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA"
        })
        const refusal = merge({fromPartyId, toPartyId})
        // the account that came with the merged one organizes the event as before
        login(fromPartyId)
        ec.artifactExecution.disableAuthz()
        const {canEdit, isOrganizer} = call("mantle.work.EventServices.check#EventAccess", {workEffortId: "PMRG_EVENT"})
        // both shares of the one stay, and are one again once somebody changes it
        const ofC5 = () =>
            Array.from(ec.entity.find(SHARE).condition({calendarId: "PMRG_C5", partyId: toPartyId}).conditionDate("fromDate", "thruDate", null).list())
                .map(row => row.permissionEnumId)
                .sort()
                .join()
        const two = ofC5()
        call("mantle.work.CalendarServices.share#Calendar", {
            calendarId: "PMRG_C5",
            partyId: toPartyId,
            permissionEnumId: "CalpFreeBusy"
        })
        const one = ofC5()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        ec.user.setEffectiveTime(now)
        const shares = Array.from(ec.entity.find(SHARE).condition({partyId: toPartyId, thruDate: null}).orderBy("calendarId").list())
        return {
            refusal,
            shares: shares.map(row => row.calendarId.slice(-2) + row.permissionEnumId).join(),
            left: ec.entity.find(SHARE).condition({partyId: fromPartyId, thruDate: null}).useCache(false).count(),
            two,
            one,
            label: ec.entity
                .find("mantle.work.effort.WorkEffortCategory")
                .condition({workEffortCategoryId: "PMRG_LABEL"})
                .useCache(false)
                .one().ownerPartyId,
            access: [canEdit, isOrganizer].join(),
            work: Array.from(ec.entity.find(WORK).condition({ownerPartyId: toPartyId}).orderBy("workEffortId").useCache(false).list())
                .map(row => row.workEffortId.slice(5) + ":" + row.statusId)
                .join(),
            change: ec.entity.find(CHANGE).condition({employmentChangeId: "PMRG_CHANGE"}).useCache(false).one().partyId,
            toPartyId
        }
    },
    then({refusal, shares, left, two, one, label, access, work, change, toPartyId}) {
        refusal == ""
        shares == "C1CalpManage,C2CalpEdit,C3CalpManage,C5CalpFreeBusy,C6CalpView"
        left == 0
        two == "CalpManage,CalpView" && one == "CalpFreeBusy"
        label == toPartyId
        access == "true,true"
        work == "EVENT:WeApproved,HOURS_A:WeCancelled,HOURS_B:WeApproved,TASK:WeApproved"
        change == toPartyId
    }
})

feature("a merged organization's share of its own calendar stays with its people, and the survivor's working hours stay its own", {
    when() {
        const CALENDAR = "mantle.work.calendar.Calendar",
            SHARE = "mantle.work.calendar.CalendarShare",
            WORK = "mantle.work.effort.WorkEffort"
        const [fromPartyId, toPartyId] = ["A", "B"].map(side => {
            const partyId = "PMRG_TEAM_" + side
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            call("create#mantle.party.Organization", {partyId, organizationName: partyId})
            for (const [name, calendarKindEnumId] of [
                ["hours", "CalkResource"],
                ["team", "CalkShared"]
            ])
                call("create#" + CALENDAR, {
                    calendarId: partyId + name,
                    calendarName: name,
                    calendarKindEnumId,
                    ownerPartyId: partyId
                })
            call("create#" + SHARE, {calendarId: partyId + "team", partyId, permissionEnumId: "CalpView", fromDate: 0})
            const workEffortId = partyId + "hours"
            call("create#" + WORK, {workEffortId, ownerPartyId: partyId, workEffortTypeEnumId: "WetAvailable", statusId: "WeApproved"})
            call("create#mantle.work.calendar.CalendarWorkEffort", {calendarId: workEffortId, workEffortId, fromDate: 0})
            return partyId
        })
        const refusal = merge({fromPartyId, toPartyId})
        const shares = Array.from(ec.entity.find(SHARE).condition({partyId: toPartyId, thruDate: null}).orderBy("calendarId").list())
        const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
        const calendars = Array.from(ec.entity.find(CALENDAR).condition({ownerPartyId: toPartyId}).orderBy("calendarId").list())
        const work = Array.from(ec.entity.find(WORK).condition({ownerPartyId: toPartyId}).useCache(false).list())
        // the merged one's hours were made first
        return {
            refusal,
            shares: shares.map(row => row.calendarId.slice(10)).join(),
            hours: zones.scheduleCalendarId(toPartyId),
            calendars: calendars.map(row => row.calendarId.slice(10) + ":" + row.calendarKindEnumId).join(),
            work: work.map(row => row.workEffortId.slice(10)).join()
        }
    },
    then({refusal, shares, hours, calendars, work}) {
        refusal == ""
        shares == "Ateam,Bteam"
        hours == "PMRG_TEAM_Bhours"
        // each is open to the survivor, and free/busy reads the hours of the work it owns
        calendars == "Ahours:CalkShared,Ateam:CalkShared,Bhours:CalkResource,Bteam:CalkShared"
        work == "Bhours"
    }
})

feature("an assignment rule's named parties and fallback are the survivor after a merge, each at its place, a rule naming both kept once", {
    when() {
        const {fromPartyId, toPartyId} = pair("RULE")
        const other = "PMRG_RULE_OTHER"
        call("create#mantle.party.Party", {partyId: other, partyTypeEnumId: "PtyPerson"})
        const RULE = "mantle.request.support.ServiceAssignmentRule",
            NAMED = "mantle.request.support.ServiceAssignmentRuleParty",
            QUEUE = "mantle.request.support.ServiceQueue",
            CATEGORY = "mantle.request.RequestCategory",
            FEEDBACK = "mantle.request.support.FeedbackDeliveryPolicy",
            DEFAULTS = "mantle.work.maintenance.MaintenanceTeamDefaults"
        for (const assignmentRuleId of ["PMRG_RULE_1", "PMRG_RULE_2"])
            call("create#" + RULE, {assignmentRuleId, organizationPartyId: org, ruleName: assignmentRuleId, fromDate: now})
        call("update#" + RULE, {assignmentRuleId: "PMRG_RULE_1", fallbackPartyId: fromPartyId, eligibleTeamPartyId: fromPartyId})
        // and the other settings that name a person or a team
        const queue = {requestCategoryId: "PMRG_QUEUE"}
        call("create#" + CATEGORY, {
            ...queue,
            description: "Merge queue",
            ownerPartyId: org,
            responsiblePartyId: fromPartyId
        })
        call("create#" + QUEUE, {
            ...queue,
            serviceQueueId: "PMRG_QUEUE",
            fallbackAssigneePartyId: fromPartyId,
            responsibleTeamPartyId: fromPartyId,
            fromDate: now
        })
        const feedback = {feedbackDeliveryPolicyId: "PMRG_FEEDBACK"}
        call("create#" + FEEDBACK, {...feedback, organizationPartyId: org, followUpTeamPartyId: fromPartyId, fromDate: now})
        for (const [maintenanceTeamDefaultsId, fromDate, thruDate] of [
            ["PMRG_DEFAULTS_1", now - 7200000, now - 3600000],
            ["PMRG_DEFAULTS_2", now - 3600000, null]
        ])
            call("create#" + DEFAULTS, {
                maintenanceTeamDefaultsId,
                teamPartyId: other,
                organizationPartyId: org,
                defaultAssigneePartyId: fromPartyId,
                fromDate,
                thruDate
            })
        for (const [assignmentRuleId, partyId, sequenceNum] of [
            ["PMRG_RULE_1", other, 1],
            ["PMRG_RULE_1", fromPartyId, 2],
            ["PMRG_RULE_2", toPartyId, 1],
            ["PMRG_RULE_2", fromPartyId, 2]
        ])
            call("create#" + NAMED, {assignmentRuleId, partyId, sequenceNum})
        const refusal = merge({fromPartyId, toPartyId})
        const named = assignmentRuleId =>
            Array.from(ec.entity.find(NAMED).condition({assignmentRuleId}).orderBy("sequenceNum").useCache(false).list())
                .map(row => row.partyId + ":" + row.sequenceNum)
                .join()
        const stored = (entity, key) => ec.entity.find(entity).condition(key).useCache(false).one()
        return {
            refusal,
            fromPartyId,
            toPartyId,
            other,
            settings: [
                stored(RULE, {assignmentRuleId: "PMRG_RULE_1"}).eligibleTeamPartyId,
                stored(QUEUE, queue).responsibleTeamPartyId,
                stored(CATEGORY, queue).responsiblePartyId,
                stored(FEEDBACK, feedback).followUpTeamPartyId,
                stored(DEFAULTS, {maintenanceTeamDefaultsId: "PMRG_DEFAULTS_1"}).defaultAssigneePartyId,
                stored(DEFAULTS, {maintenanceTeamDefaultsId: "PMRG_DEFAULTS_2"}).defaultAssigneePartyId
            ],
            first: named("PMRG_RULE_1"),
            second: named("PMRG_RULE_2"),
            fallback: ec.entity.find(RULE).condition({assignmentRuleId: "PMRG_RULE_1"}).useCache(false).one().fallbackPartyId,
            queueFallback: ec.entity.find(QUEUE).condition(queue).useCache(false).one().fallbackAssigneePartyId,
            left: ec.entity.find(NAMED).condition({partyId: fromPartyId}).useCache(false).count()
        }
    },
    then({refusal, toPartyId, other, first, second, fallback, queueFallback, settings, left}) {
        refusal == ""
        first == [other + ":1", toPartyId + ":2"].join()
        second == toPartyId + ":1"
        fallback == toPartyId
        queueFallback == toPartyId
        settings.length == 6 && settings.every(partyId => partyId === toPartyId)
        left == 0
    }
})

feature("a writer of a party's role waits for the party before it locks the parent, so it cannot deadlock with a merge", {
    when() {
        const A = "mantle.product.asset.",
            S = "mantle.product.store."
        const writers = [
            [A + "Asset", {assetId: "PMRG_LAPTOP"}, "replace#AssetPartyAssignment"],
            [S + "ProductStore", {productStoreId: "PMRG_STORE"}, "store"],
            [A + "AssetPool", {assetPoolId: "PMRG_POOL"}, "pool"],
            ["mantle.humanres.position.EmplPosition", {emplPositionId: "PMRG_SEAT_4"}, "seat"],
            ["mantle.work.effort.WorkEffort", {workEffortId: "PMRG_LOCK_TASK"}, "added"],
            ["mantle.work.effort.WorkEffort", {workEffortId: "PMRG_LOCK_TASK_2"}, "taken"],
            ["mantle.request.Request", {requestId: "PMRG_LOCK_REQUEST"}, "request"],
            // a merge that keeps the later id, against one who locks the two in the order of their ids
            ["mantle.party.Party", {partyId: "PMRG_LOCK_merged"}, "merge"]
        ].map(([parent, key, writer]) => ({parent, key, writer, partyId: "PMRG_LOCK_" + writer.slice(0, 5)}))
        for (const {partyId} of writers) {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
            call("create#mantle.party.Person", {partyId, firstName: "Lock", lastName: partyId})
        }
        call("create#mantle.humanres.position.EmplPosition", {
            emplPositionId: "PMRG_SEAT_4",
            emplPositionClassId: "Programmer",
            organizationPartyId: org,
            fromDate: now - 1000
        })
        call("create#mantle.party.PartyRelationship", {
            fromPartyId: writers[3].partyId,
            toPartyId: org,
            relationshipTypeEnumId: "PrtEmployee",
            fromDate: now - 1000
        })
        call("create#mantle.party.Party", {partyId: "PMRG_LOCK_merged", partyTypeEnumId: "PtyPerson"})
        for (const workEffortId of ["PMRG_LOCK_TASK", "PMRG_LOCK_TASK_2"])
            call("create#mantle.work.effort.WorkEffort", {
                workEffortId,
                workEffortTypeEnumId: "WetTask",
                statusId: "WeInPlanning"
            })
        call("create#mantle.request.Request", {requestId: "PMRG_LOCK_REQUEST", statusId: "ReqSubmitted"})
        const results = parallel(
            writers.length * 2,
            (i, p) => {
                ec.artifactExecution.disableAuthz()
                const {parent, key, writer, partyId} = p.writers[i >> 1]
                try {
                    if (i % 2 === 0) {
                        ec.entity.find("mantle.party.Party").condition({partyId}).forUpdate(true).one()
                        // long enough for every writer to be at its locks
                        sleep(900)
                        ec.entity.find(parent).condition(key).forUpdate(true).one()
                        return "merged"
                    }
                    login("john.doe")
                    ec.artifactExecution.disableAuthz()
                    sleep(100)
                    if (writer === "replace#AssetPartyAssignment")
                        call("mantle.product.AssetServices." + writer, {...key, roleTypeId: "Manager", newPartyId: partyId})
                    else if (writer === "store")
                        ec.resource
                            .script("component://mr-mantle/service/mantle/product/StorePeriods.js")
                            .save("mantle.product.store.ProductStoreParty", {...key, partyId, roleTypeId: "Manager"}, {}, {})
                    else if (writer === "pool")
                        call("mantle.product.AssetPoolServices.store#AssetPoolParty", {
                            ...key,
                            partyId,
                            changeReason: "Lock order"
                        })
                    else if (writer === "seat") call("mantle.humanres.PositionServices.store#PositionHolder", {...key, partyId})
                    else if (writer === "added")
                        call("mantle.work.WorkEffortServices.add#WorkEffortParty", {...key, partyId, roleTypeId: "Assignee"})
                    else if (writer === "taken")
                        call("mantle.work.WorkEffortServices.replace#WorkEffortParty", {
                            ...key,
                            newPartyId: partyId,
                            roleTypeId: "Assignee"
                        })
                    else if (writer === "request")
                        call("mantle.request.RequestServices.replace#RequestParty", {
                            ...key,
                            newPartyId: partyId,
                            roleTypeId: "Assignee"
                        })
                    else call("mantle.party.DuplicateServices.merge#Parties", {toPartyId: key.partyId, fromPartyId: partyId})
                    return "written"
                } catch (error) {
                    ec.message.clearErrors()
                    return writer + ": " + error.message
                }
            },
            {writers}
        )
        return {results, wanted: writers.flatMap(() => ["merged", "written"])}
    },
    then({results, wanted}) {
        results == wanted
    }
})
