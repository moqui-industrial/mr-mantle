// The audit source of the records that belong to an internal organization, mantle.party.IdentityServices.find#IdentityChanges
// (mr-boss plan/design-admin.md §12 AuditChanges; impl-admin P17 and §4, the decisions of Nov 7): the framework's
// org.moqui.admin.AuditServices knows no organization, so a change of a user's account, a group membership, an organization
// membership, an invitation or a lifecycle operation is found here, within the caller's organizations, and answered as the
// ids of its audit rows only: the framework reads and masks the rows by its registered projections.
//
// Scope is not computed here. Each kind of record has a view that joins the audit log's rows back to an internal organization
// (entity/party/PartyAndAgreementAndCommunicationViews.xml: an account's rows by the organizations its party works for now, a membership's by its member,
// the others by their own organization), and the find on it runs under the organization entity filters of the authorization
// the call runs under (Identity.js scopedFind: MANTLE_USER_ORG the caller's organizations, MANTLE_ACTIVE_ORG the active one
// or every one; nothing in scope when neither is named, but for an instance administrator). An account that works for no
// internal organization (a site identity, someone whose memberships all ended) is in no organization's scope: only an instance
// administrator with no organization active reads its changes, for whom the audit log's rows of these entities are read as
// they are, with no organization to join (but a party's and a relationship's, which are an organization's and a membership's
// only through their views).
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {denied} = lib
const access = lib.access
const identity = ec.resource.script("component://mr-mantle/service/mantle/party/Identity.js")
const VIEW = "ADMIN_AUDIT_VIEW"
const maxLimit = 2000
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
// the view an entity's audit rows are found through: by what its key values are
const views = {
    "moqui.security.UserAccount": "mantle.party.AuditLogAccountOrganization",
    "moqui.security.UserGroupMember": "mantle.party.AuditLogMemberOrganization",
    "moqui.security.user.NotificationTopicUser": "mantle.party.AuditLogMemberOrganization",
    "mantle.party.PartyRelationship": "mantle.party.AuditLogRelationshipOrganization",
    "mantle.party.UserInvitation": "mantle.party.AuditLogInvitationOrganization",
    "mantle.party.UserLifecycleOperation": "mantle.party.AuditLogLifecycleOrganization",
    "mantle.party.UserLifecycleOperationStep": "mantle.party.AuditLogLifecycleOrganization",
    "mantle.party.Party": "mantle.party.AuditLogOrganization",
    "mantle.account.method.PaymentGatewayOrganization": "mantle.party.AuditLogOrganization",
    // a record that is its maker's own doing (an export, an import): by the organizations of who made the change
    "moqui.server.TransferBatch": "mantle.party.AuditLogActorOrganization"
}
const LOG = "moqui.entity.EntityAuditLog"
// the views that say what a row is (an internal organization, a staff membership), not only whose
const typedViews = ["mantle.party.AuditLogOrganization", "mantle.party.AuditLogRelationshipOrganization"]

// The fields asked for of each entity this source knows, by view: {view: Map(entityName, {fields, except})}; except, when
// set, is a registration of every other field (*): every field of the entity but those names (the fields registered on their
// own and not asked for here).
function wanted(projectionList) {
    const byView = new Map()
    for (const projection of Array.from(projectionList || [])) {
        const entityName = text(projection?.changedEntityName)
        const fieldName = text(projection?.changedFieldName)
        if (!Object.hasOwn(views, entityName) || !fieldName) continue
        const view = views[entityName]
        if (!byView.has(view)) byView.set(view, new Map())
        const entities = byView.get(view)
        if (!entities.has(entityName)) entities.set(entityName, {fields: [], except: null})
        const entry = entities.get(entityName)
        if (fieldName === "*") entry.except = Array.from(projection.exceptFieldNames || []).map(text).filter(Boolean)
        else entry.fields.push(fieldName)
    }
    return byView
}
// A view's audit rows of the entities and fields asked for, narrowed by the caller's filters, under the caller's organization
// filters; null when nothing is in scope.
function scoped(view, entities, p) {
    const found = view === LOG ? ec.entity.find(LOG).disableAuthz() : identity.scopedFind(view)
    if (!found) return null
    const factory = ec.entity.conditionFactory
    found.condition(
        factory.makeCondition(
            Array.from(entities.entries()).map(([entityName, entry]) => {
                const parts = [factory.makeCondition("changedEntityName", "equals", entityName)]
                const except = entry.except ? entry.except.filter(name => !entry.fields.includes(name)) : []
                if (!entry.except) parts.push(factory.makeCondition("changedFieldName", "in", entry.fields))
                else if (except.length) parts.push(factory.makeCondition("changedFieldName", "not-in", except))
                return factory.makeCondition(parts)
            }),
            "or"
        )
    )
    if (text(p.changedByUserId)) found.condition("changedByUserId", text(p.changedByUserId))
    else if (p.actorOnly === true) found.condition("changedByUserId", "not-equals", null)
    if (text(p.visitId)) found.condition("changedInVisitId", text(p.visitId))
    if (text(p.recordKey)) {
        const keys = [
            factory.makeCondition("pkPrimaryValue", "equals", text(p.recordKey)),
            factory.makeCondition("pkSecondaryValue", "equals", text(p.recordKey))
        ]
        // Grant-period projections also index the group for changes whose subject is gone.
        if (entities.has("moqui.security.UserGroupMember"))
            keys.push(factory.makeCondition([
                factory.makeCondition("changedEntityName", "equals", "moqui.security.UserGroupMember"),
                factory.makeCondition("pkRestCombinedValue", "equals", text(p.recordKey))
            ]))
        found.condition(factory.makeCondition(keys, "or"))
    }
    if (p.fromDate != null && p.fromDate !== "") found.condition("changedDate", "greater-equals", new Date(Number(p.fromDate)))
    if (p.thruDate != null && p.thruDate !== "") found.condition("changedDate", "less", new Date(Number(p.thruDate)))
    // an account of two organizations in scope is one audit row: the row's own fields only, distinct
    return found.selectField("auditHistorySeqId").selectField("changedDate").distinct(true)
}
function findIdentityChanges(p) {
    if (!ec.user.userId) denied("SIGN_IN", "Sign in to read the audit log")
    if (!access.has(VIEW)) denied("PERMISSION_DENIED", VIEW + " is required")
    const limit = Math.min(Math.max(Number(p.limit) || 50, 1), maxLimit)
    let found = []
    let changeCount = 0
    let byView = wanted(p.projectionList)
    // an instance administrator with no organization active reads every organization's, and the records of none: the audit
    // log itself, for the entities asked for (Identity.js scope: all)
    // An entity whose rows are an organization's only by its view's own join (a party that is an internal organization, a
    // relationship that is a staff membership) stays on its view, which needs no caller's scope: read from the log itself
    // every party's and every relationship's rows would be answered as an organization's and a membership's.
    if (byView.size && identity.scope().all && !ec.user.context.activeOrgId) {
        const entities = new Map()
        const kept = new Map()
        for (const [view, found] of byView) {
            if (typedViews.includes(view)) kept.set(view, found)
            else for (const [entityName, entry] of found) entities.set(entityName, entry)
        }
        byView = new Map(entities.size ? [[LOG, entities], ...kept] : [...kept])
    }
    for (const [view, entities] of byView) {
        const count = scoped(view, entities, p)
        if (!count) continue
        changeCount += Number(count.count())
        found = found.concat(
            Array.from(scoped(view, entities, p).orderBy("-changedDate,-auditHistorySeqId").limit(limit).list()).map(row => ({
                auditHistorySeqId: String(row.auditHistorySeqId),
                changedDate: row.changedDate == null ? 0 : ec.user.timestampMillis(row.changedDate)
            }))
        )
    }
    found.sort(
        (a, b) =>
            b.changedDate - a.changedDate || b.auditHistorySeqId.localeCompare(a.auditHistorySeqId, undefined, {numeric: true})
    )
    return {auditIdList: found.slice(0, limit).map(row => row.auditHistorySeqId), changeCount}
}

const operations = {findIdentityChanges}
;({
    execute: (op, parameters) => {
        if (!Object.hasOwn(operations, op)) throw new Error("Unknown identity audit operation " + op)
        return operations[op](parameters)
    }
})
