// Staff invitations, mantle.party.IdentityServices (mr-boss plan/design-admin.md §4.1 Invitations, §4 Invitations and
// AcceptInvitation, §16; impl-admin P5). A UserInvitation binds an address, an internal organization (the relationship the
// person will have to it) and a grant proposal (registered bundles the app supplies) to a single-use token, kept only as its
// hash, with an expiry.
//
// Inviting, resending, revoking and reading need ADMIN_IDENTITY_MANAGE (reading ADMIN_IDENTITY_VIEW) and an organization the
// caller administers, as Identity.js's scope() answers it (called by name; impl-admin P5 relies on it, and on the
// organization entity filters of UserInvitation under an app's authz). The proposal is checked as the inviter by the framework's
// check#GrantProposal, and an invitation never carries a privileged group (ADMIN among them), whoever sends it, nor a group
// granting a sealed permission the inviter does not hold (SEC-BOS-84).
//
// The token is mailed (EmailTemplate MANTLE_STAFF_INVITATION, sent with no EmailMessage record) or, when the instance cannot
// send mail (the template's mail server has no SMTP host), shown once to whoever issued it: reveal#InvitationLink makes a new
// token at that moment and records linkShownDate (audited, without the token). A resend makes a new token, so the earlier
// one no longer matches. The token is never stored, listed or logged.
//
// Acceptance runs for the holder of the token, signed in or not (the token route /i/<token>): an account signed in with the
// invited address, or a new account (create#PartyUserAccount, the invited address, the person's own password); an existing
// account with that address must sign in first. It rechecks what the inviter could do now (enabled, ADMIN_IDENTITY_MANAGE,
// the organization theirs, each bundle still registered and delegable by them) from the records, since the framework has no
// way to run a check as another user (impl-admin F-P5-2), then writes the organization relationship and the memberships
// itself, with authorization on so the framework's sealed and privileged EECAs still decide each membership. Nothing in the
// redemption request names the organization or the access. When a bundle's group requires a second factor and the account has
// none, the acceptance makes an authenticator factor that the token holder confirms with its first code
// (confirm#InvitationFactor) within a day, in the session that accepted (or signed in as the account). Every spent token
// (accepted, revoked, expired, superseded or unknown) reads the same.
//
// An invitation that would bring an existing identity into the organization (a person with an account and no internal
// organization, a site identity, or one who works for an organization outside the inviter's) needs ADMIN_IDENTITY_GLOBAL,
// as relating that person directly does (impl-admin P4 R2, F-P5-8): checked as the inviter when it is sent or resent, and
// for the inviter from the records, against the account that redeems it, at acceptance.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const grantIdentity = ec.resource.script("component://framework/service/org/moqui/admin/Identity.js")
const identityLib = ec.resource.script("component://mr-mantle/service/mantle/party/Identity.js")
const {find, one, rows, denied} = lib
const access = lib.access
const INVITATION = "mantle.party.UserInvitation"
const ACCOUNT = "moqui.security.UserAccount"
const RELATIONSHIP = "mantle.party.PartyRelationship"
const MEMBER = "moqui.security.UserGroupMember"
const VIEW = "ADMIN_IDENTITY_VIEW"
const MANAGE = "ADMIN_IDENTITY_MANAGE"
const GLOBAL = "ADMIN_IDENTITY_GLOBAL"
const TEMPLATE = "MANTLE_STAFF_INVITATION"
const staffRelationships = ["PrtEmployee", "PrtAgent", "PrtMember"]
// the most bundles one invitation proposes
const maxBundles = 50
const MINUTE = 60000
const DAY = 86400000
// how long the issuer may see the link of a token made for a link (no mail server), the factor step stays open after
// acceptance, and the done step reads as done
const REVEAL_WINDOW = 15 * MINUTE
const FACTOR_WINDOW = DAY
const DONE_WINDOW = 15 * MINUTE
const NOT_VALID = "This invitation is no longer valid"

const ms = value =>
    value == null || value === ""
        ? null
        : value instanceof Date
          ? value.getTime()
          : /^-?\d+$/.test(String(value))
            ? Number(value)
            : Date.parse(String(value))
const nowMs = () => ms(ec.user.nowTimestamp)
const iso = value => (value == null ? null : new Date(value).toISOString())
const {text, refusal: refused} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const stamp = row => String(ms(row?.lastUpdatedStamp) ?? "")
const openAt = lib.active
const validToken = token => /^[A-Za-z0-9_-]{8,128}$/.test(String(token ?? ""))
const sameAddress = (a, b) => !!text(a) && text(a).toLowerCase() === text(b).toLowerCase()
// a framework or Mantle service with authorization as it is, its error thrown
function callService(name, parameters) {
    const out = ec.service.sync().name(name).parameters(parameters).call() || {}
    if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
    return out
}
function update(entityName, fields) {
    const value = ec.entity.makeValue(entityName)
    value.setFields(fields, true, null, null)
    value.update()
}
function requirePermission(permission) {
    if (!ec.user.userId) denied("SIGN_IN", "Sign in to administer invitations")
    if (!access.has(permission)) denied("PERMISSION_DENIED", permission + " is required")
}
// a party's name, another user's personal contact by its ID (EntityLib partyName)
const partyName = partyId => lib.partyName(partyId)
function userName(userId) {
    const account = userId ? one(ACCOUNT, {userId}) : null
    return account ? account.userFullName || account.username : ""
}
// the account with an address, ignoring case (create#UserAccount refuses a second one)
function accountOfAddress(emailAddress) {
    const factory = ec.entity.conditionFactory
    return Array.from(
        find(ACCOUNT)
            .condition(factory.makeCondition("emailAddress", "equals", text(emailAddress)).ignoreCase())
            .limit(1)
            .list()
    )[0]
}
const isInternal = partyId => !!partyId && !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
// the invitation row read again with a lock, so two requests on one invitation (two accepts, two reveals) run one at a time
const locked = row => (row ? find(INVITATION, {userInvitationId: row.userInvitationId}).forUpdate(true).one() : null)
const internalOrgIds = partyId =>
    partyId ? Array.from(callService("mantle.party.PartyServices.get#PartyInternalOrgIds", {partyId}).userOrgIds || []) : []
// Bringing an existing person into an organization through an invitation: one with an account and no internal organization
// (a site identity), one who works for an organization outside organizationIds or one that none of organizationIds knows
// (Identity.js knownTo) needs ADMIN_IDENTITY_GLOBAL (hasGlobal), as store#OrganizationMembership asks it (impl-admin P4 R2,
// F-P5-8); the memberships an invitation gives are account-wide.
function identityRefusal(partyId, organizationIds, hasGlobal, reason) {
    if (!partyId || hasGlobal) return null
    const owners = internalOrgIds(partyId)
    if (owners.some(id => !organizationIds.includes(id)))
        return refused(
            "IDENTITY_GLOBAL",
            reason || partyName(partyId) + " also works for an organization you do not administer: inviting them needs " + GLOBAL
        )
    if (!owners.length && one(ACCOUNT, {partyId}))
        return refused(
            "IDENTITY_GLOBAL",
            reason || partyName(partyId) + " has an account of no organization: inviting it into an organization needs " + GLOBAL
        )
    if (!owners.length && !identityLib.knownTo(partyId, organizationIds))
        return reason ? refused("IDENTITY_GLOBAL", reason) : identityLib.unknownPerson(partyId)
    return null
}
// The existing person an invitation goes to: the one chosen, else the owner of the account with the address.
const invitedParty = (partyId, emailAddress) => partyId || accountOfAddress(emailAddress)?.partyId || null
const GROUP = "mantle.party.UserInvitationGroup"
// the bundles an invitation proposes (UserInvitationGroup rows, D2), in the order the app gave them
const bundleIds = row =>
    Array.from(find(GROUP, {userInvitationId: row.userInvitationId}).orderBy("sequenceNum").list()).map(
        group => group.userGroupId
    )
function bundleSummary(ids) {
    return ids.map(groupId => {
        const bundle = one("moqui.security.CapabilityBundle", {userGroupId: groupId})
        const group = one("moqui.security.UserGroup", {userGroupId: groupId})
        return {appName: bundle?.appName || "", description: bundle?.description || group?.description || groupId}
    })
}
// pending, accepted, revoked or expired (a pending one past its expiry)
function stateOf(row, at = nowMs()) {
    if (row.statusId === "UinvAccepted") return "accepted"
    if (row.statusId === "UinvRevoked") return "revoked"
    return (ms(row.expireDate) ?? 0) <= at ? "expired" : "pending"
}
const stateNames = {pending: "Pending", accepted: "Accepted", revoked: "Revoked", expired: "Expired"}

// ===== the caller's organizations (Identity.js scope(), by name) =====
function scopedInvitation(invitationId) {
    const row = text(invitationId) ? one(INVITATION, {userInvitationId: text(invitationId)}) : null
    if (!row || !identityLib.scope().organizationIds.includes(row.organizationPartyId))
        denied("RECORD_UNAVAILABLE", "Invitation " + text(invitationId) + " is not available")
    return row
}

// ===== the grant proposal of an invitation =====
// What an invitation does not carry: a privileged group (ADMIN among them), whoever sends it, and a group granting a sealed
// permission the inviter (inviterUserId) does not hold, as only a holder gives a membership that carries one (an app
// administrator group with its every-organization permission, SEC-BOS-84: an ADMIN invites into it, an access administrator of
// one organization does not); the reason of the first such bundle, or null. Checked as the inviter when the invitation is made
// or resent, and again from the inviter's records at acceptance.
function invitationRefusal(ids, inviterUserId) {
    const privileged = new Set(Array.from(UserSecurityChecks.privilegedGroups()))
    const sealed = new Set(Array.from(UserSecurityChecks.sealedPermissions()))
    const at = nowMs()
    const groups = inviterUserId ? userGroups(inviterUserId) : null
    for (const groupId of ids) {
        if (groupId === "ADMIN" || privileged.has(groupId))
            return refused("PRIVILEGED_GROUP", groupId + " is a privileged group: an invitation never grants it")
        const grant = rows("moqui.security.UserGroupPermission", {userGroupId: groupId}).find(
            row =>
                (ms(row.thruDate) ?? Infinity) > at &&
                sealed.has(row.userPermissionId) &&
                !(groups && holds(inviterUserId, row.userPermissionId, groups))
        )
        if (grant)
            return refused(
                "SEALED_PERMISSION",
                groupId + " grants the sealed permission " + grant.userPermissionId + ": only a holder of it invites into it"
            )
    }
    return null
}
// A sealed membership belongs to the inviter. The framework checks the grantor again on creation.
function grantsSealed(groupId) {
    const sealed = new Set(Array.from(UserSecurityChecks.sealedPermissions()))
    const at = nowMs()
    return rows("moqui.security.UserGroupPermission", {userGroupId: groupId}).some(
        row => (ms(row.thruDate) ?? Infinity) > at && sealed.has(row.userPermissionId)
    )
}
// Whether userId holds permissionId now through its current groups (ALL_USERS among them), ADMIN holding every one, as the
// framework's hasPermission reads it for the current user.
function userGroups(userId) {
    const at = nowMs()
    return ["ALL_USERS"].concat(
        rows(MEMBER, {userId})
            .filter(row => openAt(row, at))
            .map(row => row.userGroupId)
    )
}
function holds(userId, permissionId, groups = userGroups(userId)) {
    if (groups.includes("ADMIN")) return true
    const at = nowMs()
    return Array.from(
        find("moqui.security.UserGroupPermission")
            .condition("userGroupId", "in", groups)
            .condition("userPermissionId", permissionId)
            .list()
    ).some(row => openAt(row, at))
}
// At acceptance: what the inviter could do now, from the records (the framework runs a check only as the current user):
// their account usable, ADMIN_IDENTITY_MANAGE held, the organization one they work for (any for ADMIN), and each bundle still
// registered, delegable by them, and neither privileged nor carrying a sealed grant. A refusal names what changed.
function inviterRefusal(row, authority = {}) {
    const inviter = row.inviterUserId ? one(ACCOUNT, {userId: row.inviterUserId}) : null
    const at = nowMs()
    if (
        !inviter ||
        (inviter.disabled === "Y" && !inviter.disabledDateTime) ||
        (inviter.terminateDate && ms(inviter.terminateDate) <= at)
    )
        return refused("INVITER_UNAVAILABLE", "The person who invited you can no longer give this access")
    const groups = userGroups(inviter.userId)
    if (!holds(inviter.userId, MANAGE, groups))
        return refused("INVITER_UNAVAILABLE", "The person who invited you can no longer give this access")
    if (!isInternal(row.organizationPartyId)) return refused("ORGANIZATION_UNAVAILABLE", "The organization is not available")
    authority.global = holds(inviter.userId, GLOBAL, groups)
    authority.organizations = []
    if (!groups.includes("ADMIN")) {
        const organizations = internalOrgIds(inviter.partyId)
        if (!organizations.includes(row.organizationPartyId))
            return refused("INVITER_UNAVAILABLE", "The person who invited you no longer administers the organization")
        authority.organizations = organizations
    }
    const ids = bundleIds(row)
    if (!ids.length) return refused("GRANT_CHANGED", "The invitation names no access")
    const blocked = invitationRefusal(ids, inviter.userId)
    if (blocked) return refused("GRANT_CHANGED", blocked.reason)
    for (const groupId of ids) {
        const bundle = one("moqui.security.CapabilityBundle", {userGroupId: groupId})
        if (!bundle || bundle.disabled === "Y" || !one("moqui.security.UserGroup", {userGroupId: groupId}))
            return refused("GRANT_CHANGED", groupId + " is no longer a registered bundle")
        if (bundle.delegablePermissionId && !holds(inviter.userId, bundle.delegablePermissionId, groups))
            return refused("GRANT_CHANGED", groupId + " is no longer the inviter's to give")
    }
    return null
}

// a relationship in effect or still to come, not one cancelled before it began
const goesOn = (row, at) => (ms(row.thruDate) ?? Infinity) > Math.max(at, ms(row.fromDate) ?? at)

// ===== an employment that ended =====
// An invitation gives access for work at the organization, so it goes with the employment. One made for a hire (Lifecycle.js
// inviteFor) is accepted while the person is employed there, at an address they have still; any other of a person whose
// employment there ended after it was sent, or whose separation was recorded since, is not accepted, unless they are employed there
// again, or will be; so it is with one for other work, as a contractor or a member, that ended since. A separation applied revokes
// the person's open invitations there, whatever its date, and the daily job those of an employment that ended in any other way, a
// fixed term's among them; a new invitation, sent since, is accepted as any.
const lifecycle = () => ec.resource.script("component://mr-mantle/service/mantle/party/Lifecycle.js")
function unfiltered(read) {
    const already = ec.artifactExecution.disableAuthz()
    try {
        return read()
    } finally {
        if (!already) ec.artifactExecution.enableAuthz()
    }
}
// The people an invitation is of: the one it names, or whose account has its address; else those whose address on record it is
function invitedPeople(row) {
    const partyId = invitedParty(row.partyId, row.emailAddress)
    if (partyId) return [partyId]
    const mechIds = Array.from(
        find("mantle.party.contact.ContactMech")
            .condition(ec.entity.conditionFactory.makeCondition("infoString", "equals", row.emailAddress).ignoreCase())
            .list()
    ).map(mech => mech.contactMechId)
    if (!mechIds.length) return []
    return Array.from(find("mantle.party.contact.PartyContactMech").condition("contactMechId", "in", mechIds).list())
        .filter(row => openAt(row, nowMs()))
        .map(row => row.partyId)
}
// Why an open invitation is accepted no more: EMPLOYMENT_ENDED, WORK_ENDED (the work it is for, other than an employment) or
// ADDRESS_CHANGED, null for one that may be. people: whom it is of
function endedReason(row, people = null) {
    return unfiltered(() => {
        const now = nowMs()
        const sent = ms(row.sentDate) ?? 0
        const kind = row.relationshipTypeEnumId || "PrtEmployee"
        const related = (partyId, relationshipTypeEnumId) =>
            rows(RELATIONSHIP, {fromPartyId: partyId, toPartyId: row.organizationPartyId, relationshipTypeEnumId})
        const hire = lifecycle().hireOf(row)
        if (hire && !related(hire.partyId, "PrtEmployee").some(employment => goesOn(employment, now))) return "EMPLOYMENT_ENDED"
        if (hire) return hire.addresses.includes(text(row.emailAddress).toLowerCase()) ? null : "ADDRESS_CHANGED"
        for (const partyId of people || invitedPeople(row)) {
            // other work that goes on keeps its invitation, whatever became of an employment
            const others = kind === "PrtEmployee" ? [] : related(partyId, kind)
            if (others.some(work => goesOn(work, now))) continue
            const employments = related(partyId, "PrtEmployee")
            const ended = employment =>
                ms(employment.thruDate) >= sent || lifecycle().separatedSince(employment.partyRelationshipId, sent)
            if (employments.length && !employments.some(employment => goesOn(employment, now)) && employments.some(ended))
                return "EMPLOYMENT_ENDED"
            if (others.some(work => ms(work.thruDate) >= sent)) return "WORK_ENDED"
        }
        return null
    })
}
// The refusal told to the invited person, and to who resends it
const endedTexts = {
    EMPLOYMENT_ENDED: [
        organization => "This invitation ended with your employment at " + organization + ": ask them for a new invitation",
        organization => "The person is not employed by " + organization + " any more: nothing is given. Hire them again to give them access"
    ],
    WORK_ENDED: [
        organization => "This invitation ended with your work for " + organization + ": ask them for a new invitation",
        organization =>
            "The person's work for " +
            organization +
            " has ended: revoke this invitation, and send a new one if they work there again"
    ],
    ADDRESS_CHANGED: [
        organization => organization + " has another address for you since this invitation was sent: ask them for a new invitation",
        () => "The address this invitation went to is no longer the person's: revoke it, and invite them at their own address"
    ]
}
function endedRefusal(row, people = null, forInviter = false) {
    const code = endedReason(row, people)
    return code && refused(code, endedTexts[code][forInviter ? 1 : 0](partyName(row.organizationPartyId)))
}
// Open invitations revoked, each locked and read again, as its person may accept it meanwhile; the count
function revokeEnded(list, reason, replaced = false) {
    let count = 0
    for (const found of list) {
        const row = locked(found)
        if (!row || row.statusId !== "UinvPending") continue
        ec.context.putAll({statusId_changeReason: reason, revokedDate_changeReason: reason})
        update(INVITATION, {
            userInvitationId: row.userInvitationId,
            statusId: "UinvRevoked",
            revokedDate: ec.user.nowTimestamp,
            revokedByUserId: ec.user.userId || null
        })
        lifecycle().invitationEnded(row, replaced)
        ec.logger.info("Invitation " + row.userInvitationId + " revoked: " + reason)
        count++
    }
    return count
}
// in one order, in which they are locked
const openInvitations = conditions =>
    Array.from(
        find(INVITATION, {...conditions, statusId: "UinvPending"})
            .condition("expireDate", "greater", ec.user.nowTimestamp)
            .orderBy("userInvitationId")
            .list()
    )
// Those of a person at an employer who separates them (Employment.js applyChange, in its transaction)
const endOfSeparated = (partyId, organizationPartyId) =>
    unfiltered(() =>
        revokeEnded(
            openInvitations({organizationPartyId}).filter(row => invitedPeople(row).includes(partyId)),
            "The person was separated"
        )
    )
// Those of the person's earlier hires by the employer, as a later one (its operation) sends its own (Lifecycle.js inviteFor)
const endOfEarlierHires = ({userLifecycleOperationId, partyId, organizationPartyId, requestedDate}) =>
    unfiltered(() =>
        revokeEnded(
            openInvitations({organizationPartyId}).filter(row => {
                const hire = lifecycle().hireOf(row)
                return (
                    hire?.partyId === partyId &&
                    hire.operation.userLifecycleOperationId !== userLifecycleOperationId &&
                    ms(hire.operation.requestedDate) <= ms(requestedDate)
                )
            }),
            "The person was hired again",
            true
        )
    )
// Those of every employment or other work that ended by now (the daily job, Employment.js), or of the people of the employments given
const endOfEmployments = (partyRelationshipIds = []) =>
    unfiltered(() => {
        const only = partyRelationshipIds.map(partyRelationshipId => one(RELATIONSHIP, {partyRelationshipId})).filter(Boolean)
        const asked = row =>
            !only.length ||
            only.some(of => of.toPartyId === row.organizationPartyId && invitedPeople(row).includes(of.fromPartyId))
        return revokeEnded(
            openInvitations({}).filter(row => asked(row) && ["EMPLOYMENT_ENDED", "WORK_ENDED"].includes(endedReason(row))),
            "The employment, or the other work it was for, ended"
        )
    })

// ===== tokens and mail =====
function newToken() {
    // 43 characters of [A-Za-z0-9_-] (the token route's form), 256 bits
    return ec.user.randomString(43)
}
function byToken(token) {
    if (!validToken(token)) return null
    return one(INVITATION, {tokenHash: ec.user.singleUseCodeHash(String(token))})
}
// The template's mail server can send: it has an SMTP host (Admin's first setup check reads the same).
function canSendMail() {
    const template = one("moqui.basic.email.EmailTemplate", {emailTemplateId: TEMPLATE})
    const server = template?.emailServerId ? one("moqui.basic.email.EmailServer", {emailServerId: template.emailServerId}) : null
    return !!text(server?.smtpHost)
}
// The site an invitation's link goes to: the one given, the mail template's or its server's, else the webapp's own: a link to
// pass on by hand is a whole address too.
function siteRoot(baseUrl) {
    let root = text(baseUrl)
    if (!root) {
        const template = one("moqui.basic.email.EmailTemplate", {emailTemplateId: TEMPLATE})
        if (template?.webHostName) root = "https://" + template.webHostName
        else if (template?.emailServerId)
            root = text(one("moqui.basic.email.EmailServer", {emailServerId: template.emailServerId})?.webBaseUrl)
    }
    if (!root && ec.web) root = text(ec.web.getWebappRootUrl(true, null))
    return root.replace(/\/+$/, "")
}
const acceptUrl = (token, baseUrl) => siteRoot(baseUrl) + "/i/" + token
// The invitation's mail through the outbound ledger (plans/archive/Data-Model-Review.md M7, 12 #41): one delivery a send (its event key the
// invitation and its send number), queued in the issuing transaction and attempted once it commits; the ledger tries it again and
// keeps its outcome. The link's token is made by the build at each attempt and only its hash kept, and no stored message keeps it.
const SOURCE = "MdsrcUserInvitation"
const eventOf = (invitationId, sendCount) => "UserInvitation:" + invitationId + ":" + sendCount
function queueMail(row, baseUrl) {
    const queued = lib.call("mantle.party.MessageServices.queue#Delivery", {
        eventKey: eventOf(row.userInvitationId, row.sendCount),
        sourceEnumId: SOURCE,
        recipientPartyId: row.partyId || "_NA_",
        toAddress: row.emailAddress,
        templateKey: TEMPLATE,
        organizationPartyId: row.organizationPartyId,
        transactional: true,
        recordEntityName: INVITATION,
        recordId: row.userInvitationId,
        inTransaction: true,
        bodyParameters: {invitationId: row.userInvitationId, sendCount: Number(row.sendCount), baseUrl: siteRoot(baseUrl) || null}
    })
    ec.service
        .special()
        .name("mantle.party.MessageServices.attempt#Delivery")
        .parameters({deliveryId: queued.deliveryId})
        .registerOnCommit()
    return queued.deliveryId
}
// build#InvitationMessage (the ledger's MdsrcUserInvitation, each attempt): suppressed once the invitation is no longer pending
// or a later send replaced this one; else a new token, its hash kept on the invitation (the link of an earlier attempt that did
// not go out no longer works), and the message with the link, kept out of the stored messages.
function buildMessage(p) {
    const delivery = one("mantle.party.MessageDelivery", {messageDeliveryId: p.deliveryId})
    const queued = lib.json(delivery?.parametersJson, {}) || {}
    const row = queued.invitationId ? locked(one(INVITATION, {userInvitationId: queued.invitationId})) : null
    if (!row) return {suppress: "The invitation is gone"}
    if (stateOf(row) !== "pending") return {suppress: "The invitation is " + stateNames[stateOf(row)].toLowerCase()}
    if (Number(row.sendCount || 0) !== Number(queued.sendCount))
        return {suppress: "A later send of the invitation replaced this one"}
    const token = newToken()
    update(INVITATION, {userInvitationId: row.userInvitationId, tokenHash: ec.user.singleUseCodeHash(token)})
    return {
        toAddress: row.emailAddress,
        storeMessage: false,
        bodyParameters: {
            organizationName: partyName(row.organizationPartyId),
            inviterName: userName(row.inviterUserId),
            bundleSummary: bundleSummary(bundleIds(row))
                .map(bundle => bundle.description)
                .join(", "),
            message: row.message || null,
            expiresText: new Date(ms(row.expireDate)).toISOString().slice(0, 10),
            acceptUrl: acceptUrl(token, queued.baseUrl)
        }
    }
}
// The ledger's state of the invitation's current send: queued, sent, waiting, failed or uncertain.
function mailStateOf(row) {
    const delivery = Array.from(
        find("mantle.party.MessageDelivery", {eventKey: eventOf(row.userInvitationId, row.sendCount), sourceEnumId: SOURCE})
            .limit(1)
            .list()
    )[0]
    return delivery?.statusId || null
}
// A new token for the invitation, its mail queued when the instance can send mail; else the issuer reveals its link once
// (reveal#InvitationLink). Its expiry from now, expireDays (7 by default, 1 to 30). mailSent: the current send goes by mail
// (queued on the ledger, which keeps its outcome).
function issue(row, p) {
    const now = nowMs()
    const days = Math.min(Math.max(Number(p.expireDays || 7), 1), 30)
    const token = newToken()
    const mail = canSendMail()
    const fields = {
        userInvitationId: row.userInvitationId,
        tokenHash: ec.user.singleUseCodeHash(token),
        expireDate: iso(now + days * DAY),
        sentDate: iso(now),
        sendCount: Number(row.sendCount || 0) + 1,
        mailSent: mail ? "Y" : "N",
        linkShownDate: null,
        inviterUserId: ec.user.userId
    }
    update(INVITATION, fields)
    const current = Object.assign({}, row, fields)
    const deliveryId = mail ? queueMail(current, p.baseUrl) : null
    return {mailSent: mail, deliveryId, linkPending: !mail, expireDate: ms(fields.expireDate)}
}

// ===== invite#User =====
// One staff invitation: an address (an existing person's, or a new person's with a name), an internal organization the caller
// administers, the relationship (employee by default) and the grant proposal (registered bundles, checked as the caller, never
// privileged or sealed). A pending invitation of the same address to the organization is refused (resend it). A retry with
// the same operationKey answers the invitation it made.
function inviteUser(p) {
    requirePermission(MANAGE)
    const operationKey = text(p.operationKey).slice(0, 255) || null
    if (operationKey) {
        const earlier = one(INVITATION, {operationKey})
        if (earlier) {
            if (
                earlier.inviterUserId !== ec.user.userId &&
                !identityLib.scope().organizationIds.includes(earlier.organizationPartyId)
            )
                denied("RECORD_UNAVAILABLE", "The operation key is in use")
            return {
                applied: true,
                retried: true,
                invitationId: earlier.userInvitationId,
                state: stateOf(earlier),
                mailSent: earlier.mailSent === "Y",
                linkPending: false,
                expireDate: ms(earlier.expireDate)
            }
        }
    }
    const proposed = invitationProposal(p)
    if (proposed.refusal) return proposed.refusal
    const {emailAddress, partyId, organizationPartyId, relationshipTypeEnumId, ids} = proposed
    // access given later, when it is accepted: whoever gives it confirms who they are now, as at any grant (mr-moqui
    // docs/security/Recent-Auth.md); accepting it asks nobody
    UserSecurityChecks.assertRecentAuth()
    const value = ec.entity.makeValue(INVITATION)
    value.setSequencedIdPrimary()
    value.setFields(
        {
            emailAddress,
            firstName: text(p.firstName) || null,
            lastName: text(p.lastName) || null,
            partyId,
            organizationPartyId,
            relationshipTypeEnumId,
            message: text(p.message).slice(0, 2000) || null,
            statusId: "UinvPending",
            // a placeholder, replaced at once by issue()
            tokenHash: ec.user.singleUseCodeHash(newToken()),
            inviterUserId: ec.user.userId,
            sendCount: 0,
            operationKey
        },
        true,
        null,
        null
    )
    value.create()
    const invitationId = value.get("userInvitationId")
    ids.forEach((userGroupId, index) => {
        const group = ec.entity.makeValue(GROUP)
        group.setFields({userInvitationId: invitationId, userGroupId, sequenceNum: index + 1}, true, null, null)
        group.create()
    })
    const sent = issue(one(INVITATION, {userInvitationId: invitationId}), p)
    ec.logger.info(
        "Invitation " +
            invitationId +
            " to " +
            partyName(organizationPartyId) +
            " sent by " +
            ec.user.username +
            (sent.mailSent ? " by mail" : sent.linkPending ? ", the link to be shown" : ", mail failed")
    )
    return Object.assign({applied: true, reasonCode: null, reason: null, invitationId, state: "pending"}, sent)
}
// What invite#User checks before it writes, as the caller and changing nothing: the organization in the caller's scope, the
// relationship, the address, the person, no pending invitation of the address there, the identity's other organizations and
// the proposal (never a privileged group or a sealed-granting one; each bundle delegable by the caller). {refusal} for what a
// person can act on, an Error for the rest, else what the invitation will hold. The import of invitations validates a row
// with it, so a row's preview and its apply decide alike.
function invitationProposal(p) {
    requirePermission(MANAGE)
    const userScope = identityLib.scope()
    const organizationPartyId = text(p.organizationPartyId)
    if (!organizationPartyId || !isInternal(organizationPartyId) || !userScope.organizationIds.includes(organizationPartyId))
        denied("RECORD_UNAVAILABLE", "Organization " + organizationPartyId + " is not available")
    const relationshipTypeEnumId = text(p.relationshipTypeEnumId) || "PrtEmployee"
    if (!staffRelationships.includes(relationshipTypeEnumId))
        throw new Error("An invitation is for an employee, agent or member relationship")
    const emailAddress = text(p.emailAddress).toLowerCase()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(emailAddress)) throw new Error("Enter the address to invite")
    const ids = Array.from(
        new Set(
            Array.from(p.bundleGroupIdList || [])
                .map(text)
                .filter(Boolean)
        )
    )
    if (!ids.length) throw new Error("Choose the access the invitation proposes")
    // the proposal's rows (UserInvitationGroup) are bounded as the comma list once was
    if (ids.length > maxBundles) denied("BUNDLES_TOO_MANY", "An invitation proposes at most " + maxBundles + " access bundles")
    let partyId = text(p.partyId) || null
    if (partyId) {
        // another user's personal contact is not the caller's to invite: the invitation would name it to any address
        if (!lib.partyVisible(partyId)) denied("RECORD_UNAVAILABLE", "Party " + partyId + " is not available")
        if (!one("mantle.party.Person", {partyId})) throw new Error("Party " + partyId + " is not a person")
        const account = one(ACCOUNT, {partyId})
        if (account && !sameAddress(account.emailAddress, emailAddress))
            return {
                refusal: refused("ADDRESS_MISMATCH", partyName(partyId) + "'s account has another address: invite that address")
            }
        const holder = accountOfAddress(emailAddress)
        if (holder && holder.partyId !== partyId)
            return {
                refusal: refused(
                    "ADDRESS_IN_USE",
                    "Another person's account has " + emailAddress + ": invite that person instead"
                )
            }
    } else if (!text(p.firstName) && !text(p.lastName) && !accountOfAddress(emailAddress))
        throw new Error("Give the person's name, or choose a person")
    const pending = Array.from(
        find(INVITATION).condition({organizationPartyId, statusId: "UinvPending"}).condition("emailAddress", emailAddress).list()
    ).find(row => stateOf(row) === "pending")
    if (pending) return {refusal: refused("INVITATION_EXISTS", emailAddress + " already has a pending invitation: resend it")}
    const outside = identityRefusal(invitedParty(partyId, emailAddress), userScope.organizationIds, ec.user.hasPermission(GLOBAL))
    if (outside) return {refusal: outside}
    const blocked = invitationRefusal(ids, ec.user.userId)
    if (blocked) return {refusal: blocked}
    const proposal = callService("org.moqui.admin.AccessServices.check#GrantProposal", {bundleGroupIdList: ids})
    if (!proposal.allowed) return {refusal: refused(proposal.reasonCode, proposal.reason)}
    return {emailAddress, partyId, organizationPartyId, relationshipTypeEnumId, ids}
}

// ===== the import of staff invitations (mr-boss impl-admin P15; design-admin §4 Invitations' bulk invite, §11.1) =====
// The row services of the import target staffInvitations (the framework's moqui.server.TransferTarget, seeded in
// data/10-seed/PartyAndIdentity.xml), called by org.moqui.admin.DataTransferServices for each row of a staged file, as the
// importer. A row is an address, an optional existing person, a display name, and the access as registered bundles; the batch
// is for one organization (its scope), and its expiry, relationship and note are the batch's options. A row is validated by
// what invite#User checks (invitationProposal) and applied by invite#User itself, under the row's operation key, so a bulk
// invitation is the single one made many times: the same authority, scope and proposal rules, never a password, a factor, a
// token, a group that is not a registered bundle, or another organization.
const rowText = value => String(value ?? "").trim()
function invitationRow(p) {
    const values = p.rowValues?.getMap ? p.rowValues.getMap() : Object.assign({}, p.rowValues || {})
    const options = p.batchOptions?.getMap ? p.batchOptions.getMap() : Object.assign({}, p.batchOptions || {})
    const fixed = p.fixedValues?.getMap ? p.fixedValues.getMap() : Object.assign({}, p.fixedValues || {})
    const organizationPartyId = rowText(p.scopeKey)
    if (!organizationPartyId) throw new Error("Choose the organization the invitations are for")
    const rowOrganization = rowText(values.organizationPartyId)
    if (rowOrganization && rowOrganization !== organizationPartyId)
        throw new Error(
            "This import is for " + partyName(organizationPartyId) + ": import another organization's invitations apart"
        )
    const displayName = rowText(values.displayName)
    if (
        displayName.length > 100 ||
        /[\u0000-\u001f\u007f]/.test(displayName) ||
        displayName.includes("${") ||
        /[<>]/.test(displayName)
    )
        throw new Error("A name is at most 100 characters of plain text")
    const cut = displayName.lastIndexOf(" ")
    const split = value =>
        rowText(value)
            .split(/[;|,\s]+/)
            .map(rowText)
            .filter(Boolean)
    // the bundles the registration always includes (an app's own root group) come first; the row's follow
    const ids = Array.from(new Set(split(fixed.alwaysBundleGroupIds).concat(split(values.bundleGroupIds))))
    if (ids.some(id => !/^[A-Za-z0-9_]{1,40}$/.test(id))) throw new Error("Name the access by its bundles' ids")
    if (ids.length > 20) throw new Error("At most 20 bundles for one invitation")
    return {
        emailAddress: rowText(values.emailAddress).toLowerCase(),
        partyId: rowText(values.partyId) || null,
        firstName: (cut > 0 ? displayName.slice(0, cut) : displayName).trim() || null,
        lastName: (cut > 0 ? displayName.slice(cut + 1) : "").trim() || null,
        displayName,
        organizationPartyId,
        relationshipTypeEnumId: rowText(options.relationshipTypeEnumId) || "PrtEmployee",
        bundleGroupIdList: ids,
        rowBundleIds: split(values.bundleGroupIds),
        expireDays: rowText(options.expireDays) ? Number(options.expireDays) : null,
        message: rowText(options.message) || null
    }
}
const plainReason = error => String(error?.message ?? error).replace(/^[A-Z_]+: /, "")
function validateInvitationImportRow(p) {
    requirePermission(MANAGE)
    let row
    try {
        row = invitationRow(p)
        // at an apply: the invitation this row's own key already made (an apply that stopped before its result was kept) is
        // not a pending invitation in the row's way; invite#User answers it under the key
        const made = rowText(p.operationKey) ? one(INVITATION, {operationKey: rowText(p.operationKey)}) : null
        const proposed = made && made.inviterUserId === ec.user.userId ? {} : invitationProposal(row)
        if (proposed.refusal) return {valid: false, errors: [proposed.refusal.reason], normalizedValues: {}}
    } catch (error) {
        ec.message.clearErrors()
        return {valid: false, errors: [plainReason(error)], normalizedValues: {}}
    }
    return {
        valid: true,
        errors: [],
        warnings: accountOfAddress(row.emailAddress) ? ["The address has an account: its owner signs in to accept"] : [],
        normalizedValues: {
            emailAddress: row.emailAddress,
            partyId: row.partyId,
            displayName: row.displayName || null,
            organizationPartyId: row.organizationPartyId,
            bundleGroupIds: row.rowBundleIds.join(";")
        },
        displayText:
            row.emailAddress +
            ": " +
            bundleSummary(row.bundleGroupIdList)
                .map(bundle => bundle.description || bundle.userGroupId)
                .join(", ")
    }
}
function applyInvitationImportRow(p) {
    requirePermission(MANAGE)
    const row = invitationRow(p)
    let baseUrl = null
    try {
        baseUrl = ec.web.getWebappRootUrl() || null
    } catch (error) {
        baseUrl = null
    }
    const invited = callService("mantle.party.IdentityServices.invite#User", {
        emailAddress: row.emailAddress,
        partyId: row.partyId,
        firstName: row.firstName,
        lastName: row.lastName,
        organizationPartyId: row.organizationPartyId,
        relationshipTypeEnumId: row.relationshipTypeEnumId,
        bundleGroupIdList: row.bundleGroupIdList,
        expireDays: row.expireDays,
        message: row.message,
        operationKey: rowText(p.operationKey),
        baseUrl
    })
    if (!invited.applied) return {applied: false, reasonCode: invited.reasonCode, reason: invited.reason, resultRef: null}
    return {
        applied: true,
        resultRef: invited.invitationId,
        resultText: invited.mailSent
            ? "Invitation sent"
            : invited.retried
              ? "Invitation already made"
              : "Invitation made; its email was not sent: resend it from Invitations"
    }
}
// The organizations the caller may import invitations into and read the imports of: those they administer.
function findInvitationImportScopes() {
    if (!ec.user.userId || (!access.has(MANAGE) && !access.has(VIEW))) return {scopeList: []}
    return {
        scopeList: identityLib
            .scope()
            .organizationIds.filter(isInternal)
            .map(partyId => ({scopeKey: partyId, title: partyName(partyId)}))
            .sort((a, b) => a.title.localeCompare(b.title))
    }
}

// ===== find#Invitations =====
// The invitations of the organizations the caller administers (one of them with organizationPartyId), narrowed by text
// (address or name) and state, newest first, paged; never a token or its hash.
function findInvitations(p) {
    requirePermission(VIEW)
    let organizationIds = identityLib.scope().organizationIds
    if (text(p.organizationPartyId)) {
        if (!organizationIds.includes(text(p.organizationPartyId)))
            denied("RECORD_UNAVAILABLE", "Organization " + text(p.organizationPartyId) + " is not available")
        organizationIds = [text(p.organizationPartyId)]
    }
    // with authorization as the caller has it, so an app's organization filters on UserInvitation apply too
    let found = ec.entity
        .find(INVITATION)
        .condition("organizationPartyId", "in", organizationIds.length ? organizationIds : ["_NA_"])
    const term = text(p.text)
    if (term) {
        const factory = ec.entity.conditionFactory
        found = found.condition(
            factory.makeCondition(
                ["emailAddress", "firstName", "lastName"].map(field =>
                    factory.makeCondition(field, "contains", term).ignoreCase()
                ),
                "or"
            )
        )
    }
    const state = text(p.state)
    const at = nowMs()
    const canManage = access.has(MANAGE)
    const all = Array.from(found.orderBy("-sentDate").limit(1000).list())
        .map(row => ({row, state: stateOf(row, at)}))
        .filter(item => !state || item.state === state)
    const limit = Math.max(1, Math.min(200, Number(p.pageSize || 50)))
    const offset = Math.max(0, Number(p.pageIndex || 0)) * limit
    const invitationList = all.slice(offset, offset + limit).map(({row, state}) => {
        const person = row.partyId ? partyName(row.partyId) : [row.firstName, row.lastName].filter(Boolean).join(" ")
        return {
            invitationId: row.userInvitationId,
            emailAddress: row.emailAddress,
            personName: person || row.emailAddress,
            partyId: row.partyId || null,
            userId: row.userId || null,
            organizationPartyId: row.organizationPartyId,
            organizationName: partyName(row.organizationPartyId),
            bundleSummary: bundleSummary(bundleIds(row))
                .map(bundle => bundle.description)
                .join(", "),
            state,
            stateText: stateNames[state],
            expireDate: ms(row.expireDate),
            sentDate: ms(row.sentDate),
            sendCount: Number(row.sendCount || 0),
            mailSent: row.mailSent === "Y",
            // the ledger's state of the current send's mail (queued, sent, waiting, failed, uncertain), when it went by mail
            mailStatusId: row.mailSent === "Y" ? mailStateOf(row) : null,
            linkShown: !!row.linkShownDate,
            acceptedDate: ms(row.acceptedDate),
            revokedDate: ms(row.revokedDate),
            inviterName: userName(row.inviterUserId),
            revision: stamp(row),
            canResend: canManage && (state === "pending" || state === "expired"),
            canRevoke: canManage && (state === "pending" || state === "expired")
        }
    })
    return {invitationList, invitationListCount: all.length, pageIndex: offset / limit, pageSize: limit}
}

// ===== resend#Invitation, revoke#Invitation, reveal#InvitationLink =====
// A new token for a pending or expired invitation, at its revision: the earlier token no longer matches.
function resendInvitation(p) {
    requirePermission(MANAGE)
    const row = scopedInvitation(p.invitationId)
    if (text(p.expectedRevision) !== stamp(row))
        return refused("REVISION_CHANGED", "The invitation changed since you read it; reload it", {revision: stamp(row)})
    const state = stateOf(row)
    if (state !== "pending" && state !== "expired")
        return refused("INVITATION_CLOSED", "The invitation is " + stateNames[state].toLowerCase() + ": it cannot be resent")
    // the grant proposal and the identity it reaches are checked again as the one who resends it, the person among them
    if (row.partyId && !lib.partyVisible(row.partyId)) denied("RECORD_UNAVAILABLE", "The invitation is not available")
    const outside = identityRefusal(
        invitedParty(row.partyId, row.emailAddress),
        identityLib.scope().organizationIds,
        ec.user.hasPermission(GLOBAL)
    )
    if (outside) return outside
    const ended = endedRefusal(row, null, true)
    if (ended) return ended
    const ids = bundleIds(row)
    const blocked = invitationRefusal(ids, ec.user.userId)
    if (blocked) return blocked
    const proposal = callService("org.moqui.admin.AccessServices.check#GrantProposal", {bundleGroupIdList: ids})
    if (!proposal.allowed) return refused(proposal.reasonCode, proposal.reason)
    const sent = issue(row, p)
    ec.logger.info("Invitation " + row.userInvitationId + " resent by " + ec.user.username)
    return Object.assign(
        {
            applied: true,
            reasonCode: null,
            reason: null,
            invitationId: row.userInvitationId,
            revision: stamp(one(INVITATION, {userInvitationId: row.userInvitationId}))
        },
        sent
    )
}
function revokeInvitation(p) {
    requirePermission(MANAGE)
    const row = scopedInvitation(p.invitationId)
    if (text(p.expectedRevision) !== stamp(row))
        return refused("REVISION_CHANGED", "The invitation changed since you read it; reload it", {revision: stamp(row)})
    const state = stateOf(row)
    if (state !== "pending" && state !== "expired")
        return refused("INVITATION_CLOSED", "The invitation is " + stateNames[state].toLowerCase() + ": it cannot be revoked")
    const reason = text(p.reason).slice(0, 255)
    if (reason) ec.context.putAll({statusId_changeReason: reason, revokedDate_changeReason: reason})
    update(INVITATION, {
        userInvitationId: row.userInvitationId,
        statusId: "UinvRevoked",
        revokedDate: ec.user.nowTimestamp,
        revokedByUserId: ec.user.userId
    })
    ec.logger.info("Invitation " + row.userInvitationId + " revoked by " + ec.user.username)
    return {
        applied: true,
        reasonCode: null,
        reason: null,
        revision: stamp(one(INVITATION, {userInvitationId: row.userInvitationId}))
    }
}
// The open invitations to an account (by its address, or the person it is of): staff ones are revoked, a site's ended. For the
// change of the account that its rule or service made (framework end#IssuedAccess), so no permission is asked here; whoever
// still wants the person invites again. Whether all were ended: one that could not be is logged and keeps no other, nor what
// else the service ended. Those of everybody at once end by other/GivenLinks.js.
function endInvitationsOf(p) {
    const account = p.userId ? one(ACCOUNT, {userId: p.userId}) : null
    const address = text(p.emailAddress) || text(account?.emailAddress)
    if (!address && !account?.partyId) return true
    let all = true
    const ending = (what, end) => {
        try {
            end()
        } catch (error) {
            all = false
            ec.logger.error(what + " not ended: " + (error?.message || error))
        }
    }
    const factory = ec.entity.conditionFactory
    const open = find(INVITATION, {statusId: "UinvPending"}).condition("expireDate", "greater", ec.user.nowTimestamp)
    open.condition(
        factory.makeCondition(
            [
                address ? factory.makeCondition("emailAddress", "equals", address).ignoreCase() : null,
                account?.partyId ? factory.makeCondition("partyId", "equals", account.partyId) : null
            ].filter(Boolean),
            "or"
        )
    )
    for (const row of Array.from(open.list()))
        ending("Invitation " + row.userInvitationId + " was", () => {
            update(INVITATION, {
                userInvitationId: row.userInvitationId,
                statusId: "UinvRevoked",
                revokedDate: ec.user.nowTimestamp,
                revokedByUserId: text(p.endedByUserId) || ec.user.userId
            })
            ec.logger.info("Invitation " + row.userInvitationId + " revoked: its account was closed, revoked or given another address")
        })
    if (address)
        ending("The invitations to sites were", () => {
            find("mantle.public.PublicSiteInvitation", {emailHash: ec.user.singleUseCodeHash(address.toLowerCase())})
                .condition("redeemedDate", null)
                .condition("revokedDate", null)
                .updateAll({revokedDate: ec.user.nowTimestamp})
        })
    return all
}
// The acceptance link of an invitation whose token could not be mailed (no mail server), once, to whoever issued it, within
// fifteen minutes: a new token is made now and only its hash kept, and linkShownDate (audited) records the showing.
function revealInvitationLink(p) {
    requirePermission(MANAGE)
    const row = locked(scopedInvitation(p.invitationId))
    if (row.inviterUserId !== ec.user.userId)
        denied("RECORD_UNAVAILABLE", "The link is shown only to whoever sent the invitation")
    if (
        stateOf(row) !== "pending" ||
        row.mailSent === "Y" ||
        row.linkShownDate ||
        nowMs() - (ms(row.sentDate) ?? 0) > REVEAL_WINDOW
    )
        return refused("LINK_SHOWN", "The link is shown only once, when the invitation is sent: resend it for a new link")
    const token = newToken()
    update(INVITATION, {
        userInvitationId: row.userInvitationId,
        tokenHash: ec.user.singleUseCodeHash(token),
        linkShownDate: ec.user.nowTimestamp
    })
    ec.logger.info("Invitation " + row.userInvitationId + " link shown to " + ec.user.username)
    return {applied: true, reasonCode: null, reason: null, acceptUrl: acceptUrl(token, p.baseUrl), emailAddress: row.emailAddress}
}

// ===== the token holder: check#InvitationToken, get#InvitationSummary, accept#Invitation, confirm#InvitationFactor =====
// The session that accepted: the one the acceptance ran in (its visit, or its own key where the server keeps no visits), or
// the account itself signed in. Only it sees the factor step and its key (impl-admin F-P5-9), so a forwarded or later-read
// email does not give out the account's authenticator key.
function currentSession() {
    try {
        return ec.user.sessionKey || null
    } catch (error) {
        return null
    }
}
function acceptingSession(row) {
    if (ec.user.userId && ec.user.userId === row.userId) return true
    return !!row.acceptVisitId && currentSession() === row.acceptVisitId
}
// The step a token is at: invitation (pending and in date), factor (accepted, its new factor not yet confirmed, within a
// day, for the accepting session), done (accepted in the last fifteen minutes) or spent (every other token, an unknown one
// too).
function stepOf(row, at = nowMs()) {
    if (!row) return "spent"
    const state = stateOf(row, at)
    if (state === "pending") return "invitation"
    if (state !== "accepted") return "spent"
    const accepted = ms(row.acceptedDate) ?? 0
    if (row.factorId && at - accepted <= FACTOR_WINDOW && acceptingSession(row)) {
        const factor = one("moqui.security.UserAuthcFactor", {factorId: row.factorId})
        if (factor && factor.needsValidation === "Y" && (ms(factor.thruDate) ?? Infinity) > at) return "factor"
    }
    return at - accepted <= DONE_WINDOW ? "done" : "spent"
}
// The token route's check (/i/<token>): every well-formed token is let through, so the page says "This invitation is no
// longer valid" for a spent one and an unknown one alike (the route's own page would tell them apart); routeContext says only
// whether it is open. Read only.
function checkInvitationToken(p) {
    if (!validToken(p.token)) return {valid: false, routeContext: null}
    return {valid: true, routeContext: {open: stepOf(byToken(p.token)) !== "spent"}}
}
function factorRequired(ids, userId) {
    const required = ids.some(groupId => one("moqui.security.UserGroup", {userGroupId: groupId})?.requireAuthcFactor === "Y")
    if (!required || !userId) return required
    const at = nowMs()
    return !rows("moqui.security.UserAuthcFactor", {userId}).some(
        row => openAt(row, at) && row.factorTypeEnumId !== "UafSingleUse" && row.factorTypeEnumId !== "UafEmail"
    )
}
// What the token holder may see (design §4 AcceptInvitation InvitationSummary): who invited them to which organization, the
// invited address, the access proposed by name (no group ids), the expiry, and how they accept: as the account signed in
// with that address, by signing in first, or with a new account; a wrong account signed in is told to sign out. On the factor
// step, the authenticator's setup. A spent token answers step spent and nothing else.
// An invitation of another user's personal contact by someone other than its owner, made before invitationProposal refused one:
// it neither names the person nor binds an account to them.
function invitedByOther(row) {
    const owner = row?.partyId ? one("mantle.party.Party", {partyId: row.partyId})?.privateOwnerUserId : null
    return !!owner && owner !== row.inviterUserId
}
function getInvitationSummary(p) {
    const row = byToken(p.token)
    const step = stepOf(row)
    if (step === "spent" || invitedByOther(row)) return {open: false, step: "spent", message: NOT_VALID}
    // a document to the invited person: its own names, a person who is someone's personal contact too
    const own = partyId => lib.partyName(partyId, {own: true})
    const out = {open: true, step, organizationName: own(row.organizationPartyId)}
    if (step === "done") return Object.assign(out, {signedInAsInvited: !!ec.user.userId && ec.user.userId === row.userId})
    if (step === "factor") {
        const factor = one("moqui.security.UserAuthcFactor", {factorId: row.factorId})
        const account = one(ACCOUNT, {userId: row.userId})
        const issuer = "IronStone " + out.organizationName
        return Object.assign(out, {
            factor: {
                qrLabel: account?.username || "",
                qrIssuer: issuer,
                qrSecret: factor.factorOption,
                qrUri: ec.user.totpUri(account?.username || "", issuer, factor.factorOption)
            }
        })
    }
    const ended = endedRefusal(row)
    if (ended) return {open: false, step: "spent", message: ended.reason}
    const ids = bundleIds(row)
    const current = ec.user.userId ? one(ACCOUNT, {userId: ec.user.userId}) : null
    const holder = accountOfAddress(row.emailAddress)
    const partyAccount = row.partyId ? one(ACCOUNT, {partyId: row.partyId}) : null
    const accountMode = current
        ? sameAddress(current.emailAddress, row.emailAddress)
            ? "signedIn"
            : "wrongAccount"
        : holder || partyAccount
          ? "signIn"
          : "create"
    return Object.assign(out, {
        inviterName: userName(row.inviterUserId),
        emailAddress: row.emailAddress,
        personName: row.partyId ? own(row.partyId) : [row.firstName, row.lastName].filter(Boolean).join(" "),
        bundleList: bundleSummary(ids),
        expireDate: ms(row.expireDate),
        accountMode,
        signedInName: current ? current.userFullName || current.username : null,
        factorRequired: factorRequired(ids, accountMode === "signedIn" ? current.userId : null)
    })
}
// Staff now: no one's personal contact, so colleagues see them by name, and their account and email are written as a colleague's
function staffNow(partyId) {
    if (one("mantle.party.Party", {partyId})?.privateOwnerUserId)
        find("mantle.party.Party", {partyId}).updateAll({privateOwnerUserId: null})
}
// Accept an open invitation as its token's holder: the account signed in with the invited address, or a new account
// (username, display name, password, verify; the invited address) when no account has the address. The inviter's authority
// and the proposal are checked again; then the organization relationship, the memberships (authorization on, so the
// framework's EECAs decide each) and, when a bundle's group requires a factor the account lacks, an authenticator factor to
// confirm; all or nothing. A second accept by the same account answers the first.
function acceptInvitation(p) {
    const found = byToken(p.token)
    // the employments before the invitation, in the order a separation takes them
    if (found)
        unfiltered(() => {
            const own = ec.user.userId ? one(ACCOUNT, {userId: ec.user.userId})?.partyId : null
            for (const partyId of Array.from(new Set(invitedPeople(found).concat(own || []))).sort())
                lifecycle().lockedEmployments(partyId, found.organizationPartyId)
        })
    const row = locked(found)
    const step = stepOf(row)
    if (row && step !== "invitation" && ec.user.userId && row.userId === ec.user.userId)
        return {applied: true, reasonCode: null, reason: null, userId: row.userId, step, retried: true}
    if (step !== "invitation" || invitedByOther(row)) return refused("INVITATION_SPENT", NOT_VALID)
    const authority = {}
    const blocked = inviterRefusal(row, authority)
    if (blocked) return blocked
    // asked again here, whatever ended the invitations of a person who left: on the row as it is locked
    const over = endedRefusal(row)
    if (over) return over
    const notTheirs =
        "The person who invited you cannot add this account to the organization: ask them to have it invited by an administrator of all organizations"
    const outside = partyId => identityRefusal(partyId, authority.organizations, authority.global, notTheirs)
    const now = nowMs()
    let account
    let created = false
    if (ec.user.userId) {
        account = one(ACCOUNT, {userId: ec.user.userId})
        if (!sameAddress(account?.emailAddress, row.emailAddress))
            return refused(
                "WRONG_ACCOUNT",
                "You are signed in as " +
                    (account?.username || ec.user.username) +
                    ", whose address is not the one invited: sign out first"
            )
        if (row.partyId && account.partyId !== row.partyId)
            return refused("WRONG_ACCOUNT", "This invitation is for another person's account")
        const held = outside(account.partyId)
        if (held) return held
    } else {
        if (accountOfAddress(row.emailAddress) || (row.partyId && one(ACCOUNT, {partyId: row.partyId})))
            return refused("ACCOUNT_EXISTS", "An account already has this address: sign in to it, then open the link again")
        const username = text(p.username)
        if (!username) throw new Error("Choose a username")
        if (!text(p.newPassword) || text(p.newPassword) !== text(p.newPasswordVerify))
            throw new Error("Enter the password twice, the same both times")
        let partyId = row.partyId
        const held = outside(partyId)
        if (held) return held
        const displayName = text(p.userFullName)
        if (!partyId) {
            let firstName = row.firstName
            let lastName = row.lastName
            if (!firstName && !lastName) {
                const parts = displayName.split(/\s+/).filter(Boolean)
                firstName = parts.length > 1 ? parts.slice(0, -1).join(" ") : parts[0] || row.emailAddress
                lastName = parts.length > 1 ? parts[parts.length - 1] : ""
            }
            partyId = callService("mantle.party.PartyServices.create#Person", {firstName, lastName: lastName || null}).partyId
        }
        staffNow(partyId)
        const userId = callService("mantle.party.PartyServices.create#PartyUserAccount", {
            partyId,
            username,
            emailAddress: row.emailAddress,
            userFullName: displayName || [row.firstName, row.lastName].filter(Boolean).join(" ") || null,
            newPassword: String(p.newPassword),
            newPasswordVerify: String(p.newPasswordVerify)
        }).userId
        account = one(ACCOUNT, {userId})
        created = true
    }
    if (!account.partyId) return refused("NO_PERSON", "This account has no person record: ask the person who invited you")
    // the account's own person, who may have worked there under another address than the one invited
    const left = row.partyId === account.partyId || created ? null : endedRefusal(row, [account.partyId])
    if (left) return left
    staffNow(account.partyId)
    const reason = ("Invitation " + row.userInvitationId).slice(0, 255)
    // the organization relationship, unless one of that kind is open, or an employment that starts later; a hire's invitation makes
    // none, its employment is it
    const relationshipTypeEnumId = row.relationshipTypeEnumId || "PrtEmployee"
    const openRelationship =
        !!unfiltered(() => lifecycle().hireOf(row)) ||
        rows(RELATIONSHIP, {
            fromPartyId: account.partyId,
            toPartyId: row.organizationPartyId,
            relationshipTypeEnumId
        }).some(rel => (relationshipTypeEnumId === "PrtEmployee" ? goesOn(rel, now) : openAt(rel, now)))
    if (!openRelationship) {
        const value = ec.entity.makeValue(RELATIONSHIP)
        value.setSequencedIdPrimary()
        value.setFields(
            {
                relationshipTypeEnumId,
                fromPartyId: account.partyId,
                toPartyId: row.organizationPartyId,
                toRoleTypeId: "OrgInternal",
                fromDate: iso(now)
            },
            true,
            null,
            null
        )
        value.create()
    }
    // the memberships of the proposal, with authorization on so the sealed and privileged EECAs decide each
    const ids = bundleIds(row)
    const needsFactor = factorRequired(ids, account.userId)
    ec.context.putAll({fromDate_changeReason: reason, thruDate_changeReason: reason})
    const wasDisabled = ec.artifactExecution.authzDisabled()
    if (wasDisabled) ec.artifactExecution.enableAuthz()
    const added = []
    try {
        for (const groupId of ids) {
            const principal = {userGroupId: groupId, userId: account.userId}
            const period = grantIdentity.grantWindow(rows(MEMBER, principal), now)
            if (!period) continue
            const create = () => {
                const value = ec.entity.makeValue(MEMBER)
                value.setFields({...principal, fromDate: iso(now), thruDate: iso(period.thruDate)}, true, null, null)
                // who invited confirmed who they are then (inviteUser); the person accepting gives nothing
                UserSecurityChecks.recentAuthAnswered(() => value.create())
            }
            if (grantsSealed(groupId)) {
                // A fresh context keeps the invitee's session intact. Only the stored proposal's
                // membership is created here, in this transaction, after inviterRefusal above.
                const inviterId = row.inviterUserId
                ec.artifactExecution.runAsSystem(() => {
                    const inviter = one(ACCOUNT, {userId: inviterId})
                    if (!inviter?.username || !ec.user.internalLoginUser(inviter.username) || ec.user.userId !== inviterId)
                        throw new Error("The invitation's grantor is no longer available")
                    ec.context.putAll({fromDate_changeReason: reason, thruDate_changeReason: reason})
                    create()
                })
            } else create()
            added.push(groupId)
        }
    } finally {
        if (wasDisabled) ec.artifactExecution.disableAuthz()
    }
    let factorId = null
    if (needsFactor)
        factorId = callService("org.moqui.impl.UserServices.create#UserAuthcFactorTotp", {
            userId: account.userId
        }).factorId
    ec.context.putAll({statusId_changeReason: created ? "Accepted with a new account" : "Accepted by " + account.username})
    // The invitation is the inviting organization's, which the entity filters of who accepts it do not reach: the token and
    // the account are checked above, so this one write is made with authorization off.
    const authzOff = ec.artifactExecution.disableAuthz()
    try {
        update(INVITATION, {
            userInvitationId: row.userInvitationId,
            statusId: "UinvAccepted",
            acceptedDate: iso(now),
            userId: account.userId,
            partyId: account.partyId,
            factorId,
            acceptVisitId: factorId ? currentSession() : null
        })
    } finally {
        if (!authzOff) ec.artifactExecution.enableAuthz()
    }
    // an end of the employment that is set already, by a separation or a fixed term, ends the new account's access as well
    lifecycle().endsToCome(account.partyId, row.organizationPartyId)
    // and one that came while this ran gives no account: all of it is rolled back
    const passed = endedRefusal(row, [account.partyId])
    if (passed) throw new Error(passed.reason)
    ec.logger.info("Invitation " + row.userInvitationId + " accepted by " + account.username + (created ? " (new account)" : ""))
    return {
        applied: true,
        reasonCode: null,
        reason: null,
        userId: account.userId,
        accountCreated: created,
        addedGroupIds: added,
        step: factorId ? "factor" : "done"
    }
}
// The first code of the authenticator factor the acceptance made, from the token's holder, within a day of the acceptance;
// a wrong code counts as a failed sign-in of the account.
function confirmInvitationFactor(p) {
    const row = locked(byToken(p.token))
    if (stepOf(row) !== "factor") return refused("INVITATION_SPENT", NOT_VALID)
    const out = callService("org.moqui.impl.UserServices.validate#UserAuthcFactorCode", {
        userId: row.userId,
        code: text(p.code),
        countFailure: true
    })
    if (!out.verified || out.factorId !== row.factorId)
        return refused("CODE_INVALID", "That code is not right: try the current one")
    return {applied: true, reasonCode: null, reason: null, step: "done"}
}

const operations = {
    inviteUser,
    validateInvitationImportRow,
    applyInvitationImportRow,
    findInvitationImportScopes,
    findInvitations,
    resendInvitation,
    revokeInvitation,
    endInvitationsOf,
    revealInvitationLink,
    buildMessage,
    checkInvitationToken,
    getInvitationSummary,
    acceptInvitation,
    confirmInvitationFactor
}
;({
    // for a separation applied and the daily job (Employment.js)
    endOfSeparated,
    endOfEmployments,
    // for the invitation of a hire (Lifecycle.js)
    endOfEarlierHires,
    execute: (op, parameters) => {
        if (!Object.hasOwn(operations, op)) throw new Error("Unknown invitation operation " + op)
        return operations[op](parameters)
    }
})
