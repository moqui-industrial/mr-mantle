/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * Shared forum authority core: entity and identity primitives, the site/category/topic/conversation access
 * evaluator, idempotent write support, audit and shared policy. Forum.js and ForumModeration.js use one evaluation.
 * Entity access is privileged here; every object projection passes current domain policy first.
 */
// hemp: mr-mantle:process/PostInForum
const F = 'mantle.forum.',
    S = 'mantle.public.',
    E = 'mantle.party.communication.'
const now = () => ec.user.nowTimestamp
const millis = (value) => (value == null ? 0 : ec.user.timestampMillis(value))
/* The day (UTC) that the day's counters of a member are of: yyyy-MM-dd. A timestamp is text of epoch milliseconds, whose
   first ten characters are the second, not the day. */
const dayKey = () => new Date(millis(now())).toISOString().slice(0, 10)
/* A time stamp for an entity condition from epoch milliseconds. */
const stamp = (ms) => new Date(ms)
/* Ids (Practices-App-Dev): id() is random, for a record the public sees by its id (a post, an attachment, a poll, a
   paging cursor, a draft a client may name) or whose id works as a secret (an invitation, an export); seqId(entity) is
   the entity's next sequenced id, for every internal record, which no one reaches by its id without a scope check. The
   list of each record's kind is Big-Reviews1 5.4. */
const id = () => ec.user.randomString(32)
const seqId = (entity) => ec.entity.sequencedIdPrimary(entity, 0, 50)
const hash = (text) => ec.user.singleUseCodeHash(String(text))
const me = () =>
    ec.user.userAccount?.partyId ||
    (ec.user.userId
        ? ec.entity
              .find('moqui.security.UserAccount')
              .condition('userId', ec.user.userId)
              .disableAuthz()
              .one()?.partyId
        : null) ||
    null
/* A find of a site's, a forum's or a Smithy entity never takes the organization filters: who reads and writes one is decided
   here, by role, and a reader is often of another organization than the site's owner, or of none. */
const query = (entity) =>
    /^mantle\.(public|forum|smithy)\./.test(entity)
        ? ec.entity.find(entity).disableAuthz()
        : ec.entity.find(entity)
const find = (entity, fields) => query(entity).condition(fields || {})
/* The row of the fields, every one of them: each is set on its own (condition(field, value)), which one() keeps beside a
   whole key, where it leaves out a map's other fields (a draft's or a category's site and owner, Big-Reviews1 1.3). A
   null or undefined value is IS NULL; every name must be a field. */
const one = (entity, fields, lock) => {
    let f = query(entity)
    for (const [name, value] of Object.entries(fields || {})) f = f.condition(name, value ?? null)
    return (lock ? f.forUpdate(true) : f).one()
}
const rows = (entity, fields, limit = 100) =>
    Array.from(find(entity, fields).limit(limit).list())
const create = (entity, fields) => {
    const v = ec.entity.makeValue(entity)
    for (const [k, x] of Object.entries(fields)) v.set(k, x)
    v.create()
    return v
}
/* The stored ids of the forum's class fields and the words of its API (Data-Model-Review #31, Marketing-Public.md §6):
   a lifecycle is a statusId to a StatusItem, a class a user sees an Enumeration, each id <prefix><Word> of the word
   split on - and _ (mail-held: FrrMailHeld). Service parameters and answers keep the words; idOf stores one, wordOf
   answers one. The last five are the public site's fields that forum code reads. */
const VOCABULARY = {
    categoryStatus: ['Fcs', 'disabled published'],
    categoryVisibility: ['Fcv', 'public members category help'],
    categoryMode: ['Fcm', 'discussion qa list'],
    postStatus: ['Fps', 'pending approved rejected hidden deleted'],
    watchLevel: ['Fwl', 'Muted Normal Tracking Watching WatchingFirstPost'],
    emailMode: ['Fem', 'None Notifications EveryPost Digest'],
    digestPeriod: ['Fdp', 'daily weekly'],
    attachmentScan: ['Fas', 'pending clean quarantined'],
    reviewStatus: ['Fri', 'pending claimed approved rejected dismissed'],
    reviewReason: [
        'Frr',
        'flag rule appeal classifier account first-post mail-verdict mail-held mail-unaddressed',
    ],
    trustLevel: ['Ftl', 'new basic member regular'],
    sanctionType: ['Fst', 'silence suspend'],
    outboxStatus: ['Fob', 'pending classify prepared complete failed'],
    deliveryStatus: [
        'Fdl',
        'pending sending sent retry failed suppressed read uncertain',
    ],
    jobRunStatus: ['Fjr', 'pending running complete failed cancelled'],
    jobItemStatus: ['Fji', 'pending running complete failed'],
    heldMailStatus: ['Fhm', 'held claimed dropped'],
    participantRole: ['Fptr', 'owner member'],
    memberPreference: ['Fmp', 'mute block none'],
    ruleType: ['Frt', 'word regex link'],
    ruleAction: ['Fra', 'block approve flag censor'],
    timerStatus: ['Ftt', 'pending done cancelled failed'],
    exportStatus: ['Fex', 'pending complete failed'],
    dataRequestType: ['Fdk', 'export erasure'],
    dataRequestStatus: ['Fdr', 'requested running complete rejected failed cancelled'],
    importRunStatus: [
        'Fir',
        'registered staging staged importing imported reconciled active cancelled mbox-importing mbox-imported mbox-failed',
    ],
    importMapStatus: [
        'Fim',
        'index staged changed imported failed removed skipped claimed',
    ],
    pollResults: ['Fpol', 'always voted closed'],
    siteStatus: ['Psi', 'disabled published'],
    registrationMode: ['Prm', 'closed invitation open'],
    memberStatus: ['Psp', 'active pending suspended ended'],
    siteRole: ['Psro', 'member moderator owner'],
    discoverability: ['Ppd', 'hidden members public'],
}
const pascalWord = (word) =>
    String(word)
        .split(/[-_]/)
        .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
        .join('')
const WORDS = Object.fromEntries(
    Object.entries(VOCABULARY).map(([kind, [prefix, words]]) => [
        kind,
        Object.fromEntries(
            words.split(' ').map((w) => [prefix + pascalWord(w), w]),
        ),
    ]),
)
function idOf(kind, word) {
    const v = VOCABULARY[kind]
    if (!v) throw new Error('No forum vocabulary ' + kind)
    if (word == null || word === '') return null
    const id = v[0] + pascalWord(word)
    // a word outside the set is refused, naming it, as a caller's own check of the words does
    if (WORDS[kind][id] === undefined) invalid('Unknown ' + kind + ': ' + word)
    return id
}
/* The records the forum's rows name, and the words its services say for them. */
const records = ec.resource.script(
    'component://mr-mantle/service/mantle/forum/ForumRecords.js',
)
const { targetOf, targetKind, grantSource } = records
function wordOf(kind, id) {
    if (!VOCABULARY[kind]) throw new Error('No forum vocabulary ' + kind)
    if (id == null || id === '') return null
    return WORDS[kind][id] ?? id
}
/* A post's word in the API: staff for a shown post of a record whose event is RecInternal (a staff post, its Owners'
   alone: #32), else its lifecycle's. Only a record's conversation has staff posts, so a post of a category or a
   conversation that an older writer left RecInternal is never taken for one. A topic's kind never changes, so it is
   remembered for the run. */
const topicKinds = new Map()
function topicKind(rootCommEventId) {
    if (!topicKinds.has(rootCommEventId))
        topicKinds.set(
            rootCommEventId,
            ec.entity
                .find(F + 'ForumTopic')
                .condition('rootCommEventId', rootCommEventId)
                .disableAuthz()
                .one()?.kindCode || null,
        )
    return topicKinds.get(rootCommEventId)
}
const postVisibility = (state, event) =>
    state?.statusId === 'FpsApproved' &&
    event?.audienceEnumId === 'RecInternal' &&
    !event.contactListId &&
    topicKind(state.rootCommEventId) === 'record'
        ? 'staff'
        : wordOf('postStatus', state?.statusId)
/* A category's class fields in the API's words: {publicationState, visibility, mode}. */
const categoryWords = (c) => ({
    publicationState: wordOf('categoryStatus', c?.statusId),
    visibility: wordOf('categoryVisibility', c?.visibilityEnumId),
    mode: wordOf('categoryMode', c?.modeEnumId),
})
/* A staff post: shown, and its event's audience internal (#32). */
const isStaffPost = (state, event) => postVisibility(state, event) === 'staff'
/* A changed statusId of a forum or public site row moves only along its Default flow (Data-Model-Review #31): a move
   with no StatusFlowTransition is refused. The other entities this module writes (a list membership, an event) keep
   their own services' rules. */
function checkStatusMove(v, fields) {
    if (!('statusId' in fields)) return
    const entity = String(v.getEntityName?.() || '')
    if (!entity.startsWith(F) && !entity.startsWith(S)) return
    const from = v.statusId,
        to = fields.statusId
    if (!from || !to || from === to) return
    if (
        !ec.entity
            .find('moqui.basic.StatusFlowTransition')
            .condition({ statusFlowId: 'Default', statusId: from, toStatusId: to })
            .useCache(true)
            .disableAuthz()
            .one()
    )
        fail(
            'Conflict',
            'STATUS_TRANSITION: ' + from + ' cannot become ' + to,
        )
}
const update = (v, fields) => {
    checkStatusMove(v, fields)
    for (const [k, x] of Object.entries(fields)) v.set(k, x)
    v.update()
    return v
}
/* The named fields of a row as the API's words: 'name' is the field of that name, 'name=field' the API's name for a field
   named otherwise (a key named for its entity, K3, keeps the API's name). */
const pick = (v, names) =>
    Object.fromEntries(
        names.split(' ').map((k) => {
            const [name, field = name] = k.split('=')
            return [name, v?.[field] ?? null]
        }),
    )
function fail(kind, message) {
    const e = new Error(message)
    e.moquiErrorKind = kind
    throw e
}
const missing = () => fail('NotFound', 'Resource not found')
const invalid = (text) => fail('Unprocessable', text)
const requireUser = () => {
    const party = me()
    if (!party) fail('AuthenticationRequired', 'Sign in to continue')
    return party
}
const active = (row) =>
    row && ec.resource.script('component://mr-mantle/service/mantle/ledger/EntityLib.js').active(row, now())
/* A source grant in its effective dates and not revoked. */
const grantActive = (g) => active(g) && !g.revokedDate
const member = (siteId, partyId = me()) =>
    partyId ? one(S + 'PublicSiteParty', { siteId, partyId }) : null
/* Whether the site's staff suspended or ended a membership: a decision that stands until staff change it, so the member
   cannot join again, and Smithy counts it as a suspension. One the member ended, and none at all, are not. */
const heldOut = (m) =>
    !!m &&
    (m.statusId === 'PspSuspended' ||
        (m.statusId === 'PspEnded' &&
            !!m.stateSetByPartyId &&
            m.stateSetByPartyId !== m.partyId))
/* A party's membership of a site while it counts: active, in its dates and not suspended on the site; else null. */
function joinedMember(siteId, partyId = me()) {
    const m = member(siteId, partyId)
    return active(m) && m.statusId === 'PspActive' && !sanctioned(siteId, partyId, null, 'suspend') ? m : null
}
/* A site's Owner: a current, active membership with that role, whatever organization the person is of. It gives nothing on
   another site. */
const isSiteOwner = (siteId, partyId = me()) =>
    joinedMember(siteId, partyId)?.roleEnumId === 'PsroOwner'
const Access = () => ec.resource.script('component://mr-mantle/service/mantle/Access.js')
/* The internal organizations a party works in that the request may know: a household runs no site. */
const organizationsOf = (partyId) =>
    ec.resource.script('component://mr-mantle/service/mantle/party/Households.js').inMode(
        ec.service
            .sync()
            .name('mantle.party.PartyServices.get#PartyInternalOrgIds')
            .parameters({ partyId })
            .disableAuthz()
            .call()?.userOrgIds,
    )
/* The organizations whose sites the user may operate: every one (all) for an administrator not limited to organizations,
   else those they work in, whichever is selected. */
function administration() {
    const key = 'administration|' + ec.user.userId
    if (accessMemo?.has(key)) return accessMemo.get(key)
    const partyId = me(),
        all = Access().areaAdmin('ADMIN')
    const out = { all, organizationIds: all || !partyId ? [] : organizationsOf(partyId) }
    accessMemo?.set(key, out)
    return out
}
/* Whether a record's organization (ownerPartyId) is one whose sites the user may operate; of a record with none, only for
   who is limited to no organization. */
function administers(record) {
    const by = administration()
    return by.all || (!!record?.ownerPartyId && by.organizationIds.includes(record.ownerPartyId))
}
// who operates sites at all: PUBLIC_SITE_OPERATE (ADMIN's by seed), as Mantle's has() reads it
const operatesSites = () => Access().has('PUBLIC_SITE_OPERATE')
/* The operator of a site (its id or its row): with the permission, and of the organization that owns the site or limited to
   none. With no site, an operator limited to no organization. */
const isOperator = (site = null) =>
    operatesSites() &&
    administers(typeof site === 'string' ? one(S + 'PublicSite', { siteId: site }) : site)
/* The ids of the sites the user operates. */
function operatedSites(limit = 200) {
    if (!operatesSites()) return []
    const by = administration()
    if (!by.all && !by.organizationIds.length) return []
    let sites = find(S + 'PublicSite')
    if (!by.all) sites = sites.condition('ownerPartyId', 'in', by.organizationIds)
    return Array.from(sites.selectField('siteId').orderBy('siteId').limit(limit).list()).map((s) => s.siteId)
}
/* Whether an unpublished site (its row) is open to a party beside its owner and operators: to a moderator an Owner of it made, to
   internal staff of the organization it is of, to the administrators of every one, and to an internal member of a mailbox of the
   site, who uses it through Comms before the site is published. */
function staffOfSite(v, partyId = me()) {
    if (partyId && joinedMember(v.siteId, partyId)?.roleEnumId === 'PsroModerator') return true
    if (!internalParty(partyId)) return false
    if (v.ownerPartyId && organizationsOf(partyId).includes(v.ownerPartyId)) return true
    if (partyId === me() && administration().all) return true
    const lists = Array.from(
        find('mantle.marketing.contact.ContactListParty', { partyId, statusId: 'CLPT_ACCEPTED' })
            .conditionDate('fromDate', 'thruDate', now())
            .selectField('contactListId')
            .distinct(true)
            .disableAuthz()
            .list(),
    ).map((row) => row.contactListId)
    return (
        lists.length > 0 &&
        find(F + 'ForumCategory', { siteId: v.siteId }).condition('contactListId', 'in', lists).count() > 0
    )
}
/* Whether an internal party (internalParty) holds a role in a Smithy group or repository of a site it is not held out of. While the
   site is not published, before it is or taken offline, it opens the site for them, and in Smithy those groups and repositories
   alone (SmithyCore.js viewable); a role of anyone else opens nothing then. */
function holdsSmithyRole(siteId, partyId = me()) {
    if (!internalParty(partyId) || heldOut(member(siteId, partyId)) || sanctioned(siteId, partyId, null, 'suspend')) return false
    return ['SmithyGroupParty', 'SmithyRepositoryParty'].some(
        (name) =>
            find('mantle.smithy.' + name, { siteId, partyId }).conditionDate('fromDate', 'thruDate', now()).count() > 0,
    )
}
function site(id, staff = false) {
    // read without a lock first: a staff call locks the row only once the caller is found to be its owner or an operator,
    // so a refused call holds no lock on the site (SEC-PFS-105)
    let v = one(S + 'PublicSite', { siteId: id })
    if (!v) missing()
    const administrator = isSiteOwner(id) || isOperator(v)
    // An unpublished site is Not Found, as an id of none is, before anything else is said of it, but for the staff of its
    // organization and an internal person with a role there; category access still decides what they can read there.
    if (v.statusId !== 'PsiPublished' && !administrator && !staffOfSite(v) && !holdsSmithyRole(id)) missing()
    if (staff && !administrator)
        fail('Unauthorized', 'Site owner access required')
    if (staff) {
        v = one(S + 'PublicSite', { siteId: id }, true)
        if (!v) missing()
    }
    return v
}
function revision(row, expected) {
    if (
        expected == null ||
        Number(expected) !== Number(row.revision ?? row.policyRevision)
    )
        fail('Conflict', 'State changed; reload and compare before saving')
}
function bump(siteId) {
    const s = one(S + 'PublicSite', { siteId }, true)
    update(s, { generation: Number(s.generation || 0) + 1 })
}
/* A category and the categories above it, nearest first. */
function categoryChain(contactListId) {
    const chain = []
    let at = contactListId || null
    while (at && chain.length < 8 && !chain.includes(at)) {
        chain.push(at)
        at = one(F + 'ForumCategory', { contactListId: at })?.parentContactListId
    }
    return chain
}
/* A sanction of the whole site, or of the category or one above it: what is said of a group's category holds in the
   categories of its subgroups and repositories. */
function sanctioned(siteId, partyId, contactListId, kind) {
    if (!partyId) return false
    const cf = ec.entity.conditionFactory
    const chain = categoryChain(contactListId)
    return (
        find(F + 'ForumSanction', {
            siteId,
            partyId,
            sanctionTypeEnumId: idOf('sanctionType', kind),
        })
            .conditionDate('fromDate', 'thruDate', now())
            .condition(
                cf.makeCondition(
                    [
                        cf.makeCondition('contactListId', 'equals', null),
                        chain.length > 1
                            ? cf.makeCondition('contactListId', 'in', chain)
                            : cf.makeCondition(
                                  'contactListId',
                                  'equals',
                                  contactListId || null,
                              ),
                    ],
                    'or',
                ),
            )
            .count() > 0
    )
}
/* A category and every category below it in its site (a scope), as a set of ids; at most 2000. */
function categorySubtree(siteId, contactListId) {
    const all = rows(F + 'ForumCategory', { siteId }, 2000)
    const inside = new Set([contactListId])
    for (let added = true; added; ) {
        added = false
        for (const c of all)
            if (
                c.parentContactListId &&
                inside.has(c.parentContactListId) &&
                !inside.has(c.contactListId)
            ) {
                inside.add(c.contactListId)
                added = true
            }
    }
    return inside
}
/* A route address is lower case with no plus tag; its domain must be one the operator registered. */
function routeAddress(address) {
    const value = String(address || '')
        .trim()
        .toLowerCase()
    const m = /^([a-z0-9._-]{1,64})@([a-z0-9.-]{1,190})$/.exec(value)
    if (!m) invalid('A route address is local@domain without a plus tag')
    const domains = String(ec.factory.getConfValue('pass@route-domains') || '')
        .split(',')
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean)
    if (!domains.includes(m[2]))
        invalid('The route domain is not registered for this deployment')
    if (ownedMailAddress(value))
        invalid("That address is a person's or an organization's mail address, not a route")
    return value
}
/* Whether an address is someone's own (SEC-PFS-85): a user account's address, or the address or an identity of a mail account
   a user or an organization owns (a person's hosted mailbox, an organization's shared one), unless the account is one of the
   forum's own inbound accounts (mantle@forum-inbound-accounts, Forum.js forumAccount). A route takes the mail of its address
   into the site's forum, so a site owner may name only an address of such an account. */
function ownedMailAddress(address) {
    const same = (field) =>
        ec.entity.conditionFactory
            .makeCondition(field, 'equals', address)
            .ignoreCase()
    if (find('moqui.security.UserAccount').condition(same('emailAddress')).count() > 0)
        return true
    // the forum's own inbound accounts (mantle@forum-inbound-accounts) hold route addresses whoever made them
    const forumAccounts = String(ec.factory.getConfValue('mantle@forum-inbound-accounts') || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean)
    const owned = (emailAccountId) => {
        if (forumAccounts.includes(String(emailAccountId))) return false
        const account = one('moqui.basic.email.EmailAccount', { emailAccountId })
        return !!account && !!(account.ownerUserId || account.ownerPartyId)
    }
    for (const account of Array.from(
        find('moqui.basic.email.EmailAccount').condition(same('emailAddress')).limit(20).list(),
    ))
        if (owned(account.emailAccountId)) return true
    for (const identity of Array.from(
        find('moqui.basic.email.EmailIdentity').condition(same('emailAddress')).limit(20).list(),
    ))
        if (owned(identity.emailAccountId)) return true
    return false
}

function listMember(contactListId, partyId) {
    if (!partyId) return null
    return (
        Array.from(
            find('mantle.marketing.contact.ContactListParty', {
                contactListId,
                partyId,
                statusId: 'CLPT_ACCEPTED',
            })
                .conditionDate('fromDate', 'thruDate', now())
                .orderBy('-fromDate')
                .limit(1)
                .list(),
        )[0] || null
    )
}
/* Read-heavy loops (topic lists, search, summaries) evaluate the same category for the same actor many times.
   Inside withAccessMemo those answers are kept for the rest of that one call; writes never run inside it. */
let accessMemo = null
function withAccessMemo(work) {
    const outer = accessMemo
    accessMemo = outer || new Map()
    try {
        return work()
    } finally {
        accessMemo = outer
    }
}
function categoryAccess(contactListId, actor = me(), seen = new Set()) {
    if (accessMemo && seen.size === 0) {
        const key = contactListId + '|' + (actor || '')
        if (!accessMemo.has(key))
            accessMemo.set(
                key,
                evaluateCategoryAccess(contactListId, actor, seen),
            )
        return accessMemo.get(key)
    }
    return evaluateCategoryAccess(contactListId, actor, seen)
}
function evaluateCategoryAccess(contactListId, actor, seen) {
    const c = one(F + 'ForumCategory', { contactListId })
    if (!c || seen.has(contactListId)) return null
    seen.add(contactListId)
    const s = one(S + 'PublicSite', { siteId: c.siteId }),
        m = member(c.siteId, actor),
        lm = listMember(contactListId, actor)
    const joined =
        active(m) &&
        m.statusId === 'PspActive' &&
        !sanctioned(c.siteId, actor, contactListId, 'suspend')
    const owner = joined && m.roleEnumId === 'PsroOwner',
        staff = joined && ['PsroOwner', 'PsroModerator'].includes(m.roleEnumId)
    // Internal list members keep their mailbox through Comms whether or not they ever join the public site.
    const internalMember =
        !!lm &&
        internalParty(actor) &&
        !sanctioned(c.siteId, actor, contactListId, 'suspend')
    const participant = joined || internalMember
    const categoryStaff =
        participant &&
        !!lm &&
        ['ListOwner', 'ListModerator'].includes(lm.roleTypeId) &&
        !sanctioned(c.siteId, actor, contactListId, 'suspend')
    const operator = actor === me() && isOperator(s)
    // An Owner of the group or repository a category is bound to moderates the scope they own (the app's scope module).
    const staffModerate =
        staff || categoryStaff || operator
    let moderate =
        staffModerate ||
        (!!actor &&
            !sanctioned(c.siteId, actor, contactListId, 'suspend') &&
            scopeOwner(contactListId, actor))
    // Source grants for this category or the whole site count only from the sources the category qualifies.
    const qualifying = String(c.qualifyingSources || 'manual').split(',')
    const grant = actor
        ? [
              ...rows(S + 'PublicAccessGrant', {
                  siteId: c.siteId,
                  partyId: actor,
                  ...targetOf('category', contactListId),
              }),
              ...rows(S + 'PublicAccessGrant', {
                  siteId: c.siteId,
                  partyId: actor,
                  ...targetOf('site', c.siteId),
              }),
          ].find(
              (g) =>
                  grantActive(g) &&
                  qualifying.includes(grantSource(g)) &&
                  // A grant for the whole site opens only categories that chose their qualifying sources.
                  (targetKind(g) === 'category' || !!c.qualifyingSources),
          )
        : null
    const granted = !!grant
    const published =
        s?.statusId === 'PsiPublished' && c.statusId === 'FcsPublished'
    let read =
        moderate ||
        internalMember ||
        (published &&
            (c.visibilityEnumId === 'FcvPublic' ||
                (joined &&
                    (c.visibilityEnumId === 'FcvMembers' || !!lm || granted))))
    if (c.visibilityEnumId === 'FcvHelp' && !moderate && !lm) read = false
    let own = !read && published && joined && c.visibilityEnumId === 'FcvHelp'
    // A category bound to a group or a repository is no wider than it (the access ceiling): who may not view that
    // scope reads and moderates nothing here, and a private scope's readers and posters are the accounts with a role
    // in it, not the list's members.
    const bound = scopeView(contactListId, actor)
    const scopeMember = !!bound && bound.canView && bound.restricted && bound.member
    if (bound && !bound.canView) read = own = moderate = false
    else if (bound?.restricted) {
        read = moderate || (published && bound.member)
        own = false
    }
    if (c.parentContactListId) {
        const parent = categoryAccess(c.parentContactListId, actor, seen)
        if (!parent || parent.category.siteId !== c.siteId) return null
        read = read && parent.canRead
        own = own && parent.canRead
        moderate = moderate && parent.canRead
    }
    const list = one('mantle.marketing.contact.ContactList', { contactListId })
    const archived =
        list?.archivedDate && millis(list.archivedDate) <= millis(now())
    const post =
        participant &&
        !archived &&
        !sanctioned(c.siteId, actor, contactListId, 'silence') &&
        (read || own) &&
        (list?.postingEnumId === 'ClpAnyUser' ||
            (list?.postingEnumId === 'ClpModerators'
                ? moderate
                : !!lm || granted || scopeMember))
    return {
        category: c,
        site: s,
        isOwner: owner,
        entitlement: grant
            ? {
                  grantId: grant.publicAccessGrantId,
                  ...pick(grant, 'fromDate thruDate'),
                  targetType: targetKind(grant),
                  sourceType: grantSource(grant),
              }
            : null,
        canDiscover: read,
        canRead: read,
        canReadOwn: own,
        canStartTopic: !!post,
        canReply: !!post,
        canEdit: !!post,
        canUpload: !!post,
        canFlag: participant && !!(read || own),
        canReact: !!post,
        canVote: !!post,
        canModerate: moderate,
        // moderates only as an Owner of the scope the category is bound to: not the site's or the category's staff,
        // so what is the site's (a member's activity across it) is not theirs to read
        scopeOwnerOnly: moderate && !staffModerate,
        // moderates as the site's staff (an owner or moderator of the site, or the operator), not only the category's
        siteStaff: moderate && (staff || operator),
        canInvite: owner || categoryStaff,
    }
}
function category(id, siteId) {
    const a = categoryAccess(id)
    if (
        !a ||
        a.category.siteId !== siteId ||
        !(a.canRead || a.canReadOwn || a.canModerate)
    )
        missing()
    return a
}
/* An article is readable when it has a published version and, if a subscription resource is bound to it, the
   party holds a current grant for it. Paid articles arrive with Publishing; the rule is fixed now. */
function articleReadable(siteId, wikiPageId, partyId) {
    const page = one('moqui.resource.wiki.WikiPage', { wikiPageId })
    if (!page?.publishedVersionName) return false
    // an article of the site's own publishing space; a page of any other space is no reader's here
    if (
        page.wikiSpaceId !==
        one(S + 'PublicSite', { siteId })?.publishingWikiSpaceId
    )
        return false
    if (
        !one(S + 'PublicSubscriptionBinding', {
            siteId,
            ...targetOf('article', wikiPageId),
        })
    )
        return true
    return rows(S + 'PublicAccessGrant', {
        siteId,
        partyId,
        ...targetOf('article', wikiPageId),
    }).some(grantActive)
}
/* A discussion linked with a narrowing gate is readable only while its source is: an article's comments close
   when the article is withdrawn. Every reader path (topic reads, lists, search, feeds, email) applies this. */
function sourceGate(rootCommEventId, partyId = me()) {
    for (const link of rows(S + 'PublicDiscussionLink', {
        rootCommEventId,
        sourceKindCode: 'article',
        detachedDate: null,
    }))
        // A paid article's discussion is always gated by the article, whatever gate the link was given.
        if (
            (link.gateCode === 'narrow' ||
                one(S + 'PublicSubscriptionBinding', {
                    siteId: link.siteId,
                    ...targetOf('article', link.recordId),
                })) &&
            !articleReadable(link.siteId, link.recordId, partyId)
        )
            return false
    return true
}
/* Whether the caller wrote a post. A visitor never did, and a post with no known author (a system's or an old message) is
   nobody's own. */
const isAuthor = (event) => !!me() && event?.fromPartyId === me()
/* records: the caller handles the conversation of a record (an issue), whose access is its app's (recordAccess).
   Every other caller refuses one, after the same Not Found for a reader who may not see it. */
function topic(root, siteId, lock = false, records = false) {
    const t = one(F + 'ForumTopic', { rootCommEventId: root }, lock)
    if (!t || t.siteId !== siteId) missing()
    if (t.kindCode === 'private') return privateTopic(t)
    if (t.kindCode === 'record') {
        const out = recordTopic(t)
        if (!records) notForRecord()
        return out
    }
    if (t.kindCode !== 'category') missing()
    const event = one(E + 'CommunicationEvent', { communicationEventId: root })
    if (!event) missing()
    const a = category(event.contactListId, siteId)
    // Help access follows authored participation, never a stale recipient row.
    if (
        !a.canRead &&
        !a.canModerate &&
        !isAuthor(event) &&
        !(
            me() &&
            find(E + 'CommunicationEvent', {
                rootCommEventId: root,
                fromPartyId: me(),
            }).count()
        )
    )
        missing()
    if (!a.canModerate && !sourceGate(root)) missing()
    const state = one(F + 'ForumPostState', { communicationEventId: root })
    if (
        state &&
        state.statusId !== 'FpsApproved' &&
        !isAuthor(event) &&
        !a.canModerate
    )
        missing()
    return { t, event, a }
}
function postVisible(state, event, a) {
    // A staff post of a record is its Owners' alone, checked for each reader.
    if (isStaffPost(state, event)) return !!a.canReadStaff
    return (
        state.statusId === 'FpsApproved' ||
        isAuthor(event) ||
        a.canModerate ||
        // a private conversation's message held as spam is its participants' to see and release (Forum.js)
        (state.statusId === 'FpsPending' &&
            a.category?.private === true &&
            !!a.canRead)
    )
}
const trustLevel = (siteId, partyId = me()) =>
    (partyId &&
        wordOf(
            'trustLevel',
            one(F + 'ForumMemberState', { siteId, partyId })?.trustLevelEnumId,
        )) ||
    'new'
const json = (text, fallback) => {
    try {
        return text ? JSON.parse(text) : fallback
    } catch (e) {
        return fallback
    }
}
function page(p, scope) {
    const limit = p.limit == null ? 30 : Number(p.limit)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
        invalid('limit must be from 1 through 100')
    const actorKey = ec.user.userId || '_ANONYMOUS_',
        scopeHash = hash(scope)
    let offset = 0
    if (p.cursor) {
        if (
            typeof p.cursor !== 'string' ||
            !/^[A-Za-z0-9_-]{32}$/.test(p.cursor)
        )
            invalid('Invalid cursor')
        const cursor = one(F + 'ForumCursor', { forumCursorId: p.cursor })
        if (
            !cursor ||
            cursor.actorKey !== actorKey ||
            cursor.scopeHash !== scopeHash ||
            millis(cursor.expireDate) <= millis(now())
        )
            invalid('Invalid cursor')
        offset = Number(cursor.position)
    }
    return {
        limit,
        offset,
        next: (position) => {
            const prior = Array.from(
                find(F + 'ForumCursor', { actorKey, scopeHash, position })
                    .orderBy('-expireDate,forumCursorId')
                    .limit(1)
                    .list(),
            )[0]
            if (prior && millis(prior.expireDate) > millis(now()))
                return prior.forumCursorId
            if (prior) prior.delete()
            const cursorId = id()
            create(F + 'ForumCursor', {
                forumCursorId: cursorId,
                actorKey,
                scopeHash,
                position,
                expireDate: millis(now()) + 15 * 60000,
            })
            return cursorId
        },
    }
}
/* The actor's own account row serializes that actor's retries and first inserts (receipts, reading markers)
   without making every other member on the site or topic wait. */
function lockActor() {
    if (ec.user.userId)
        ec.entity
            .find('moqui.security.UserAccount')
            .condition('userId', ec.user.userId)
            .forUpdate(true)
            .one()
}
/* The receipt of an operation (M6, #45): an OperationReceipt of kind forum, its type the action, its caller key the
   operationId and its scope the site and the actor, so one member never meets or probes another's operationId; the same
   key with another payload is refused, and a retry answers the stored result. ForumOperationReceipt keeps the site and
   the actor beside it. */
const receipts = ec.resource.script(
    'component://framework/service/org/moqui/OperationReceipt.js',
)
function receiptRequest(siteId, actorPartyId, operationId, action, payload) {
    const asked = { ...payload }
    delete asked.operationId
    return {
        receiptKind: 'forum',
        operationType: action,
        callerKey: operationId,
        scopeKey: JSON.stringify([siteId || null, actorPartyId]),
        requestHash: hash(
            JSON.stringify(
                Object.fromEntries(
                    Object.entries(asked).sort(([a], [b]) => a.localeCompare(b)),
                ),
            ),
        ),
    }
}
/* The receipt's answer, or null when none is kept; another payload under the key is a Conflict. claim inserts the
   receipt before the work, so a racing first call waits on it. */
function receiptAnswer(request, claim) {
    try {
        if (!claim) {
            const row = receipts.previous(request)
            return row?.completedDate ? { row, answer: JSON.parse(row.resultJson) } : null
        }
        const { row, duplicate } = receipts.claim(request)
        if (!duplicate) return { row }
        if (!row.completedDate) fail('Conflict', 'The operation is still running')
        return { row, answer: JSON.parse(row.resultJson) }
    } catch (e) {
        if (!e.receiptConflict) throw e
        fail('Conflict', 'Operation ID was used with different input')
    }
}
function keepReceipt(row, siteId, actorPartyId, result, kept = (r) => r) {
    create(F + 'ForumOperationReceipt', {
        operationKey: row.operationKey,
        siteId,
        actorPartyId,
    })
    receipts.complete(row, JSON.stringify(kept(result)))
}
/* lock: what serializes the actor's retries, the actor's account row unless the work writes, in a transaction of its
   own, a row that refers to it (a login key), which would wait for that lock. */
function receipt(p, action, work, lock = lockActor) {
    const actorPartyId = requireUser()
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(p.operationId || ''))
        invalid(
            'operationId must contain 8–64 letters, numbers, underscores or hyphens',
        )
    lock()
    const claimed = receiptAnswer(
        receiptRequest(p.siteId, actorPartyId, p.operationId, action, p),
        true,
    )
    if ('answer' in claimed) return claimed.answer
    const result = work()
    keepReceipt(claimed.row, p.siteId, actorPartyId, result, (r) =>
        Object.fromEntries(
            Object.entries(r).filter(
                ([key]) => key !== 'token' && key !== 'credential',
            ),
        ),
    )
    return result
}
function protectOwner(siteId, partyId) {
    const replacements = rows(
        S + 'PublicSiteParty',
        { siteId, roleEnumId: 'PsroOwner', statusId: 'PspActive' },
        1000,
    ).some(
        (owner) =>
            owner.partyId !== partyId &&
            active(owner) &&
            !sanctioned(siteId, owner.partyId, null, 'suspend'),
    )
    if (!replacements) invalid('Assign another active owner first')
}
function review(
    siteId,
    contactListId,
    targetType,
    targetId,
    targetRevision,
    reasonFamily,
) {
    let r = find(F + 'ForumReviewItem', {
        siteId,
        ...targetOf(targetType, targetId),
        reasonEnumId: idOf('reviewReason', reasonFamily),
    })
        .condition('statusId', 'in', ['FriPending', 'FriClaimed'])
        .forUpdate(true)
        .one()
    if (r && Number(r.targetRevision) !== Number(targetRevision))
        update(r, {
            targetRevision,
            revision: Number(r.revision) + 1,
            statusId: 'FriPending',
            claimedByPartyId: null,
            claimExpireDate: null,
        })
    if (!r)
        r = create(F + 'ForumReviewItem', {
            forumReviewItemId: seqId(F + 'ForumReviewItem'),
            siteId,
            contactListId,
            ...targetOf(targetType, targetId),
            targetRevision,
            reasonEnumId: idOf('reviewReason', reasonFamily),
            statusId: 'FriPending',
            revision: 1,
            createdDate: now(),
        })
    return r
}
function audit(
    siteId,
    contactListId,
    targetType,
    targetId,
    action,
    reason,
    before,
    after,
) {
    create(F + 'ForumModerationAction', {
        forumModerationActionId: seqId(F + 'ForumModerationAction'),
        siteId,
        contactListId,
        staffPartyId: requireUser(),
        ...targetOf(targetType, targetId),
        actionCode: action,
        reason: reason || '',
        beforeRevision: before,
        afterRevision: after,
        createdDate: now(),
    })
}
/* An audit entry for automatic work, such as entitlement and trust changes, with no acting staff member. */
function systemAudit(
    siteId,
    contactListId,
    targetType,
    targetId,
    action,
    reason,
    staffPartyId,
) {
    create(F + 'ForumModerationAction', {
        forumModerationActionId: seqId(F + 'ForumModerationAction'),
        siteId,
        contactListId,
        staffPartyId: staffPartyId || null,
        ...targetOf(targetType, targetId),
        actionCode: action,
        reason: reason || '',
        createdDate: now(),
    })
}
function refreshReviews(siteId, postId, targetRevision) {
    for (const r of find(F + 'ForumReviewItem', {
        siteId,
        ...targetOf('post', postId),
    })
        .condition('statusId', 'in', ['FriPending', 'FriClaimed'])
        .forUpdate(true)
        .list())
        if (Number(r.targetRevision) !== Number(targetRevision))
            update(r, {
                targetRevision,
                revision: Number(r.revision) + 1,
                statusId: 'FriPending',
                claimedByPartyId: null,
                claimExpireDate: null,
            })
}
/* Whether the caller is staff of the whole site: an owner, a moderator or the operator. */
const isSiteStaff = (siteId) =>
    isOperator(siteId) || ['PsroOwner', 'PsroModerator'].includes(joinedMember(siteId)?.roleEnumId)
function staff(siteId, contactListId) {
    if (contactListId) {
        const a = category(contactListId, siteId)
        if (a.canModerate) return a
        fail('Unauthorized', 'Scoped moderator access required')
    }
    if (!isSiteStaff(siteId))
        fail('Unauthorized', 'Scoped moderator access required')
    return null
}
// Internal helpers are never routed by the public API.
function allocateInternal(postId, contactListId, author) {
    for (const partyId of internalMemberIds(contactListId)) {
        if (partyId === author) continue
        const a = categoryAccess(contactListId, partyId)
        if (a && !a.canRead) continue
        create(E + 'CommunicationEventParty', {
            communicationEventId: postId,
            partyId,
            roleTypeId: 'MessageMailbox',
            statusId: 'CepReceived',
        })
    }
}
/* The users among these who hold EXTERNAL_USER through a group they are in now: a client's or another outside person's
   account, which its user group makes no staff. */
function outsideUsers(userIds) {
    const ids = [...new Set(userIds)]
    const groupIds = ids.length
        ? Array.from(
              find('moqui.security.UserGroupPermission', { userPermissionId: 'EXTERNAL_USER' })
                  .useCache(true)
                  .disableAuthz()
                  .list(),
          )
              .filter(active)
              .map((v) => v.userGroupId)
        : []
    if (!groupIds.length) return new Set()
    return new Set(
        Array.from(
            find('moqui.security.UserGroupMember')
                .condition('userGroupId', 'in', groupIds)
                .condition('userId', 'in', ids)
                .conditionDate('fromDate', 'thruDate', now())
                .disableAuthz()
                .list(),
        ).map((v) => v.userId),
    )
}
/* Whether a party has an internal account: one in effect, in a user group besides ALL_USERS, that holds no EXTERNAL_USER. */
function internalParty(partyId) {
    if (!partyId) return false
    const cf = ec.entity.conditionFactory
    const userIds = Array.from(
        find(F + 'ForumInternalAccount', { partyId })
            .conditionDate('fromDate', 'thruDate', now())
            .condition(
                cf.makeCondition(
                    [
                        cf.makeCondition('disabled', 'equals', null),
                        cf.makeCondition('disabled', 'not-equals', 'Y'),
                    ],
                    'or',
                ),
            )
            .condition(
                cf.makeCondition(
                    [
                        cf.makeCondition('terminateDate', 'equals', null),
                        cf.makeCondition('terminateDate', 'greater', now()),
                    ],
                    'or',
                ),
            )
            .selectField('userId')
            .distinct(true)
            .list(),
    ).map((v) => v.userId)
    if (!userIds.length) return false
    const outside = outsideUsers(userIds)
    return userIds.some((userId) => !outside.has(userId))
}
function internalMemberIds(contactListId) {
    // A view joins only internal accounts/groups; no public membership scan at posting time.
    const members = Array.from(
        find(F + 'InternalMailboxMember', {
            contactListId,
            statusId: 'CLPT_ACCEPTED',
        })
            .conditionDate('fromDate', 'thruDate', now())
            .conditionDate('groupFromDate', 'groupThruDate', now())
            .condition(
                ec.entity.conditionFactory.makeCondition(
                    'disabled',
                    'not-equals',
                    'Y',
                    true,
                ),
            )
            .list(),
    )
        .filter(
            (v) =>
                v.disabled !== 'Y' &&
                (!v.terminateDate ||
                    millis(v.terminateDate) > millis(now())) &&
                (!v.groupFromDate ||
                    millis(v.groupFromDate) <= millis(now())) &&
                (!v.groupThruDate ||
                    millis(v.groupThruDate) > millis(now())),
        )
    const outside = outsideUsers(members.map((v) => v.userId))
    return new Set(members.filter((v) => !outside.has(v.userId)).map((v) => v.partyId))
}
/* A member's HTML (a post, a bio) cleaned, with an image kept only when it is one of the site's own attachment downloads:
   a relative path under one of the site's forum mounts (its pathPrefix), of plain segments (no empty, '.' or '..' one, so
   no '//host' and no step out of the mount), ending in /download?attachmentId=<id>. A reader's browser then loads no
   other image, so no same-site route (a write transition, reached with the reader's cookie) and no outside tracker is
   fetched by showing it (SEC-PSF-81). Any other image is a link to its outside address, or its alt text for a relative
   one. In mail (mail true) every image is a link or its text: there no page policy applies, and a mail client that loads
   images tells the sender who read when. With no site every image goes. */
const ATTACHMENT_PATH =
    /^((?:\/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*)\/download\?attachmentId=[A-Za-z0-9_-]{1,64}(?:&amp;variant=thumbnail)?$/
const forumMounts = new Map()
function forumPrefixes(siteId) {
    if (!forumMounts.has(siteId))
        forumMounts.set(
            siteId,
            rows(S + 'PublicSiteApp', { siteId, appCode: 'forum' }, 20)
                .filter((row) => row.disabled !== 'Y')
                .map((row) => String(row.pathPrefix || '').replace(/\/+$/, '')),
        )
    return forumMounts.get(siteId)
}
function siteAttachment(src, siteId) {
    const path = ATTACHMENT_PATH.exec(src)
    if (!siteId || !path) return false
    return forumPrefixes(siteId).some(
        (prefix) => path[1] === prefix || path[1].startsWith(prefix + '/'),
    )
}
function memberHtml(html, siteId, mail = false) {
    const cleaned = StringUtilities.cleanHtml(html || '')
    if (!/<img\b/i.test(cleaned)) return cleaned
    const attribute = (tag, name) =>
        (new RegExp('\\s' + name + '="([^"]*)"', 'i').exec(tag) || [])[1] || ''
    return StringUtilities.cleanHtml(
        cleaned.replace(/<img\b[^>]*>/gi, (tag) => {
            const src = attribute(tag, 'src'),
                alt = WebUtilities.encodeHtml(
                    attribute(tag, 'alt')
                        .replace(/&quot;/g, '"')
                        .replace(/&amp;/g, '&'),
                )
            if (!mail && siteAttachment(src, siteId)) return tag
            if (/^https?:\/\//i.test(src))
                return '<a href="' + src + '">' + (alt || 'image') + '</a>'
            return alt
        }),
    )
}
/* Whether a registered sender serves a site (SEC-PFS-99): its domain is exactly one of the site's host names, or the
   operator names the site for it in mantle@forum-sender-sites ("address=SITE_A;SITE_B, ..."). The registered senders
   (pass@sender-addresses) are the deployment's, so a site's mail never goes out as another site's. */
function senderServes(siteId, address) {
    const sender = String(address || '').trim().toLowerCase()
    const domain = sender.includes('@') ? sender.split('@').pop() : ''
    if (!domain) return false
    if (
        rows(S + 'PublicSiteHost', { siteId }, 100).some(
            (h) => String(h.hostname || '').toLowerCase() === domain,
        )
    )
        return true
    return String(ec.factory.getConfValue('mantle@forum-sender-sites') || '')
        .split(',')
        .map((entry) => entry.trim().split('='))
        .some(
            ([named, sites]) =>
                String(named || '').trim().toLowerCase() === sender &&
                String(sites || '')
                    .split(';')
                    .map((s) => s.trim())
                    .includes(siteId),
        )
}
/* Why the operator's registration refuses a sender and template for a site, or null: the sender of pass@sender-addresses
   that serves the site, and a template of pass@mail-template-ids from that sender. */
function mailSettingsRefusal(siteId, senderAddress, templateId) {
    const listed = (selector) =>
        String(ec.factory.getConfValue(selector) || '')
            .split(',')
            .map((x) => x.trim())
    if (!listed('pass@sender-addresses').includes(senderAddress))
        return 'Sender must be registered by the operator'
    if (!senderServes(siteId, senderAddress))
        return "That sender is not this site's: its domain is none of the site's host names; ask the operator to register it for this site"
    const template = one('moqui.basic.email.EmailTemplate', {
        emailTemplateId: templateId,
    })
    if (
        !template ||
        template.fromAddress !== senderAddress ||
        !listed('pass@mail-template-ids').includes(templateId)
    )
        return 'Template and sender must be registered together'
    return null
}
/* A site's mail settings to send with, checked again against the registration at send time; null when the operator's
   registration no longer holds them. The refusal is logged once for the site (a ForumImportMap row keeps the last one, in
   a transaction of its own), not once for each delivery, and again only when it changes or after it held again. */
function mailSettings(siteId) {
    const settings = one(F + 'ForumMailSettings', { siteId })
    if (!settings) return null
    const refusal = mailSettingsRefusal(siteId, settings.senderAddress, settings.templateId)
    const key = { siteId, sourceTypeCode: 'mail-refusal', sourceId: siteId.slice(0, 40) }
    const logged = one(F + 'ForumImportMap', key)
    if (!refusal) {
        if (logged)
            ec.transaction.runRequireNew(null, 'Error clearing a mail refusal', () =>
                find(F + 'ForumImportMap', key).deleteAll(),
            )
        return settings
    }
    if (logged?.payload !== refusal) {
        ec.logger.error('Forum mail of site ' + siteId + ' is not sent: ' + refusal)
        ec.transaction.runRequireNew(null, 'Error keeping a mail refusal', () => {
            const row = one(F + 'ForumImportMap', key, true)
            row
                ? update(row, { payload: refusal })
                : create(F + 'ForumImportMap', { ...key, statusId: 'FimIndex', payload: refusal })
        })
    }
    return null
}
/* Sanitized HTML as plain text; templates escape it once. */
function plainText(html) {
    return StringUtilities.stripTags(StringUtilities.cleanHtml(html || ''), ' ')
        .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) =>
            String.fromCodePoint(parseInt(n, 16)),
        )
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .trim()
}
/* Mail From and Sender fields (SEC-PFS-81). A field is `name <address>`, `"name" <address>`, `address (comment)` or an
   address alone; the address of its mailbox is the angle-bracketed address that ends it, or the bare address before a
   trailing comment, never an address written in the name. Quoted strings and comments are text, so only an address
   outside them is one of the field's (fieldAddressCount). */
// The longest From or Sender field read: a longer one names no mailbox.
const MAIL_FIELD_MAX = 2000
const ADDRESS_TOKEN = /[^\s<>()\[\],;:"'@]+@[^\s<>()\[\],;:"'@]+/g
const QUOTED = /"(?:[^"\\]|\\.)*"/g
const COMMENT = /\((?:[^()\\]|\\.)*\)/g
/* An addr-spec as the store keeps it: a quoted local part unquoted ("john.doe"@x is john.doe@x). */
function plainAddress(local, domain) {
    const unquoted = /^"([\s\S]*)"$/.exec(local)
    return (unquoted ? unquoted[1].replace(/\\(.)/g, '$1') : local) + '@' + domain
}
const LOCAL = '("(?:[^"\\\\]|\\\\.)*"|[^<>"\\s(),;:@]+)'
const DOMAIN = '([^<>"\\s(),;:@]+)'
const TRAILING_COMMENTS = /\s*((?:\((?:[^()\\]|\\.)*\)\s*)*)$/
function fieldMailbox(text) {
    const value = String(text || '').trim()
    if (value.length > MAIL_FIELD_MAX) return { address: '', name: value.slice(0, MAIL_FIELD_MAX) }
    // a comment after an angle-bracketed address is no part of it: Bob <bob@x> (work)
    const comments = TRAILING_COMMENTS.exec(value)
    const body = value.slice(0, comments.index).trim()
    const commentText = comments[1].replace(/^\(|\)\s*$/g, '').replace(/\)\s*\(/g, ' ').trim()
    const bracketed = new RegExp('<' + LOCAL + '@' + DOMAIN + '>$').exec(body)
    if (bracketed)
        return {
            address: plainAddress(bracketed[1], bracketed[2]),
            name: body
                .slice(0, bracketed.index)
                .trim()
                .replace(/^"([\s\S]*)"$/, '$1')
                .replace(/\\(.)/g, '$1')
                .trim(),
        }
    const bare = new RegExp('^' + LOCAL + '@' + DOMAIN + '$').exec(body)
    if (bare) return { address: plainAddress(bare[1], bare[2]), name: commentText }
    return { address: '', name: value }
}
/* How many addresses a raw header field names outside its quoted strings and comments (an encoded word holds no @); a
   field too long to read counts as more than one. */
function fieldAddressCount(text) {
    if (String(text || '').length > MAIL_FIELD_MAX) return 2
    let rest = String(text || '').replace(QUOTED, ' ')
    for (let depth = 0, before = null; depth < 5 && before !== rest; depth++) {
        before = rest
        rest = rest.replace(COMMENT, ' ')
    }
    return (rest.match(ADDRESS_TOKEN) || []).length
}
/* The message ids of a text, `<left@right>` each, the first `max` of them, in one pass. */
function messageIds(text, max = Infinity) {
    const found = []
    for (const [id, words] of String(text || '').matchAll(/<([^<>\s]+)>/g)) {
        if (found.length >= max) break
        const at = words.indexOf('@')
        if (at > 0 && at < words.length - 1) found.push(id)
    }
    return found
}
/* Whether a display name shows an address other than the mailbox's own (in any width of @: NFKC), or is too long to say. */
function nameShowsOtherAddress(name, address) {
    if (String(name || '').length > MAIL_FIELD_MAX) return true
    const own = String(address || '').trim().toLowerCase()
    return (String(name || '').normalize('NFKC').match(ADDRESS_TOKEN) || []).some(
        (token) => token.replace(/^[.]+|[.]+$/g, '').toLowerCase() !== own,
    )
}
/* The authserv-id the mail listener writes its Authentication-Results under, or keeps the gateway's under
   (crates/moqui-mail/src/delivery.rs listener_options): smtp-server@authserv-id, else, on a listener that verifies mail
   itself (smtp-server@internet, or an edge node), its hostname (smtp-server@hostname, else the webroot's http-host, else
   localhost, as crates/moqui-mail/src/mx.rs hostname). A listener behind a gateway with no id keeps every field as it came,
   so none is trusted. Lower case; empty for none. */
function listenerAuthservIds() {
    const conf = (selector) => String(ec.factory.getConfValue(selector) ?? '').trim()
    const named = conf('smtp-server@authserv-id').toLowerCase()
    if (named) return [named]
    const verifies =
        conf('smtp-server@internet').toLowerCase() === 'true' ||
        ['front', 'front_edge', 'edge'].includes(conf('instance@node-role').toLowerCase())
    if (!verifies) return []
    return [(conf('smtp-server@hostname') || conf('webapp-list/webapp[webroot]@http-host') || 'localhost').toLowerCase()]
}
/* The authserv-ids of the providers a synced (IMAP or POP) mailbox's mail comes from, whose topmost Authentication-Results
   field is trusted for that mail (mantle@mail-provider-authserv-ids, comma separated; SEC-BAP-84). */
const providerAuthservIds = () =>
    String(ec.factory.getConfValue('mantle@mail-provider-authserv-ids') || '')
        .split(',')
        .map((value) => value.trim().toLowerCase())
        .filter(Boolean)
const trustedAuthservIds = listenerAuthservIds
/* Whether the mail gateway authenticated a sender's domain: the framework's verdict on the Authentication-Results fields
   (ec.mail.authVerdict over moqui-mail's reader, topmost first) is a pass, under a trusted authserv-id (the listener's own by
   default; trusted, a list, for a synced mailbox's provider): in the topmost field, which the receiving server wrote last,
   DMARC passed for the From domain, or a DKIM signature passed for that very domain (strict alignment), and no field's DMARC
   failed. A lower field of a trusted id is no proof: a sender can write one (SEC-BAP-84). A parent's signature is not the
   subdomain's (d=host.example for team.host.example, SEC-PFS-64). Another domain's pass, another server's field and a later
   result of a method count for nothing; a quoted value is read as one token (R:B2-8). Every path that trusts "authenticated
   by the gateway" asks this: a post by mail, a held message's sender, a report filed as an account, a service queue's mail. */
function gatewayAuthenticated(values, sender, trusted = trustedAuthservIds()) {
    const domain = String(sender || '')
        .split('@')
        .pop()
        .toLowerCase()
    if (!trusted.length || !domain || !String(sender || '').includes('@'))
        return false
    return (
        ec.mail.authVerdict(
            Array.from(values || []),
            String(sender),
            trusted,
        ) === 'pass'
    )
}
function clearAnswer(t, a, postId, reason) {
    if (!postId || t.acceptedAnswerId !== postId) return
    update(t, { acceptedAnswerId: null, revision: Number(t.revision) + 1 })
    audit(
        t.siteId,
        a.category.contactListId,
        'topic',
        t.rootCommEventId,
        'answer-cleared',
        reason,
        Number(t.revision) - 1,
        Number(t.revision),
    )
}
/* Who removes a post (ForumPostState.removedByCode), from the remover's access: what staff removed stays staff's. */
const removedBy = (st, a) =>
    st.removedByCode === 'staff' || (a?.canModerate && !a.scopeOwnerOnly)
        ? 'staff'
        : a?.canModerate
          ? 'scope'
          : 'author'
/* Soft delete keeps the post row and its ordinal; replies that depend on it keep the author from removing it. */
function softDelete(st, event, t, a, reason) {
    if (st.communicationEventId === t.rootCommEventId)
        invalid('Delete a whole topic through moderation')
    const wasVisible = st.statusId === 'FpsApproved'
    update(st, {
        statusId: 'FpsDeleted',
        deletedDate: now(),
        deletedByPartyId: me(),
        deleteReason: reason || '',
        removedByCode: removedBy(st, a),
        revision: Number(st.revision) + 1,
        approvedRevision: null,
    })
    update(t, {
        visiblePostCount: wasVisible
            ? Math.max(0, Number(t.visiblePostCount) - 1)
            : Number(t.visiblePostCount),
        reactionCount: Math.max(
            0,
            Number(t.reactionCount || 0) - Number(st.reactionCount || 0),
        ),
        revision: Number(t.revision) + 1,
    })
    clearAnswer(t, a, st.communicationEventId, reason || 'Answer deleted')
    refreshReviews(t.siteId, st.communicationEventId, Number(st.revision))
}
/* Numeric settings are [default, minimum, maximum]. Owners may be stricter than a default, never laxer. */
const POLICY_NUMBERS = {
    firstContributionCount: [2, 2, 20],
    postIntervalSeconds: [10, 10, 86400],
    editWindowHours: [24, 0, 24],
    maxPostLength: [100000, 1000, 100000],
    slowModeSeconds: [0, 0, 86400],
    basicTopicsEntered: [5, 5, 10000],
    basicPostsRead: [20, 20, 100000],
    basicReadingMinutes: [10, 10, 100000],
    basicVisitDays: [2, 2, 1000],
    memberVisitDays: [15, 15, 1000],
    memberTopicsEntered: [20, 20, 10000],
    memberPostsRead: [100, 100, 100000],
    memberReadingMinutes: [60, 60, 100000],
    regularVisitDays: [50, 50, 1000],
    regularTopicsEntered: [100, 100, 10000],
    regularPostsRead: [500, 500, 100000],
    regularApprovedContributions: [10, 10, 10000],
    abuseFreeDays: [30, 30, 365],
    flagHideCount: [3, 2, 10],
    privateRecipientLimit: [10, 1, 10],
    mediaMaxBytes: [10485760, 1024, 10485760],
    mediaFilesPerPost: [10, 0, 10],
}
const POLICY_FLAGS = {
    classifierEnabled: false,
    privateEnabled: true,
    privateExistingReplies: true,
    privateFullBodyEmail: false,
}
const POLICY_CHOICES = {
    privateMinTrust: ['basic', ['new', 'basic', 'member', 'regular']],
}
const TRUST_ORDER = ['new', 'basic', 'member', 'regular']
const trustRank = (level) => Math.max(0, TRUST_ORDER.indexOf(level))
function policy(siteId) {
    const v = Array.from(
        find(F + 'ForumPolicy', { siteId })
            .orderBy('-policyRevision')
            .limit(1)
            .list(),
    )[0]
    const out = {
        ...Object.fromEntries(
            Object.entries(POLICY_NUMBERS).map(([k, [d]]) => [k, d]),
        ),
        ...POLICY_FLAGS,
        ...Object.fromEntries(
            Object.entries(POLICY_CHOICES).map(([k, [d]]) => [k, d]),
        ),
    }
    return Object.assign(out, json(v?.config, {}))
}
/* ---- Content rules ---- */
const escapeRegex = (text) =>
    String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/* A rule's matcher: its pattern matched, ignoring case, in time linear in the text by the framework
   (StringUtilities.regexTest and regexMask, the Rust regex syntax: no back-references or look-around), so a site owner's
   pattern cannot hold a worker until the deadline on every post of the site (SEC-PFS-90). A pattern the matcher does not
   take throws here, as a RegExp did. */
function ruleRegex(r) {
    // a rule row (ruleTypeEnumId) or a proposed rule in the API's words (ruleType)
    const type = r.ruleTypeEnumId ? wordOf('ruleType', r.ruleTypeEnumId) : r.ruleType
    const source =
        type === 'regex'
            ? String(r.pattern || '')
            : type === 'link'
              ? '(?:https?://|www\\.)(?:[^\\s/"\'<>]*\\.)?' + escapeRegex(r.pattern)
              : '\\b' + escapeRegex(r.pattern) + '\\b'
    StringUtilities.regexTest(source, '', true)
    return {
        source,
        test: (text) => StringUtilities.regexTest(source, String(text ?? ''), true),
        mask: (text) => StringUtilities.regexMask(source, String(text ?? ''), '■', true),
    }
}
/* Censoring masks matched text outside tags; the author's original stays in the revision source for staff. */
function censor(html, re) {
    return String(html)
        .split(/(<[^>]*>)/)
        // a tag, or a piece with nothing to match (empty, white space), is kept as it is without a call
        .map((part) => (part.startsWith('<') || !part.trim() ? part : re.mask(part)))
        .join('')
}
/* ---- Trust ---- */
function memberStateFor(siteId, partyId) {
    const key = { siteId, partyId }
    return (
        one(F + 'ForumMemberState', key, true) ||
        create(F + 'ForumMemberState', {
            ...key,
            trustLevelEnumId: 'FtlNew',
            approvedContributions: 0,
            dailyTopics: 0,
            dailyReplies: 0,
            revision: 1,
        })
    )
}
/* Classification is queued with the post and runs after commit; an unavailable classifier only delays review. */
function queueClassification(siteId, postId) {
    if (!policy(siteId).classifierEnabled) return
    // Private messages reach staff only through a member's report, never through a classifier.
    const st = one(F + 'ForumPostState', { communicationEventId: postId })
    if (
        st &&
        one(F + 'ForumTopic', { rootCommEventId: st.rootCommEventId })
            ?.kindCode === 'private'
    )
        return
    // The text of a confidential record, and of a staff post, never goes to the classifier.
    if (
        st &&
        (isStaffPost(
            st,
            one(E + 'CommunicationEvent', { communicationEventId: postId }),
        ) ||
            !classifiable(st.rootCommEventId))
    )
        return
    create(F + 'ForumOutbox', {
        forumOutboxId: seqId(F + 'ForumOutbox'),
        siteId,
        communicationEventId: postId,
        eventTypeCode: 'classify',
        statusId: 'FobClassify',
        cursor: '0',
        createdDate: now(),
    })
}
/* A member's own mute or block of another member on one site. */
function memberBlocks(siteId, partyId, targetPartyId) {
    const v =
        partyId && targetPartyId
            ? one(F + 'ForumMemberPreference', {
                  siteId,
                  partyId,
                  targetPartyId,
              })
            : null
    return (
        v?.preferenceEnumId === 'FmpBlock' &&
        (!v.expireDate || millis(v.expireDate) > millis(now()))
    )
}
/* ---- Stage 2 private conversations: explicit participants, no category, no staff browsing ---- */
/* Access to a private topic comes only from an active participant row and current site membership. */
function conversationAccess(t, actor = me()) {
    const s = one(S + 'PublicSite', { siteId: t.siteId }),
        m = member(t.siteId, actor),
        joined =
            active(m) &&
            m.statusId === 'PspActive' &&
            !sanctioned(t.siteId, actor, null, 'suspend'),
        part = actor
            ? one(F + 'ForumParticipant', {
                  rootCommEventId: t.rootCommEventId,
                  partyId: actor,
              })
            : null,
        participant = !!(joined && part && !part.endedDate),
        pol = policy(t.siteId),
        write =
            participant &&
            !sanctioned(t.siteId, actor, null, 'silence') &&
            (pol.privateEnabled || pol.privateExistingReplies)
    return {
        category: {
            // a conversation has no category: this stands for one in the access answer
            contactListId: null,
            siteId: t.siteId,
            private: true,
            visibilityEnumId: null,
            modeEnumId: 'FcmDiscussion',
            policyRevision: 0,
        },
        site: s,
        isOwner: participant && part.roleEnumId === 'FptrOwner',
        canDiscover: participant,
        canRead: participant,
        canReadOwn: false,
        canStartTopic: false,
        canReply: write,
        canEdit: write,
        canUpload: write,
        canFlag: participant,
        canReact: write,
        canVote: write,
        canModerate: false,
        canInvite: participant && part.roleEnumId === 'FptrOwner',
    }
}
/* ---- Record conversations: the topic kind 'record' (an issue), whose access its app's scope module answers ---- */
const publicApps = () =>
    ec.resource.script(
        'component://mr-mantle/service/mantle/public/PublicApps.js',
    )
/* The apps that keep records register a scope module (PublicApps.apps.<app>.scope) and the entities whose
   contactListId binds a category to a group or repository (scopeEntities). A module is loaded on first need. */
let scopeModules = null
function scopes() {
    if (!scopeModules)
        scopeModules = Object.values(publicApps().apps)
            .filter((app) => app.scope)
            .map((app) => ec.resource.script(app.scope))
    return scopeModules
}
/* What a party may do in the conversation of a record: the evaluator's shape, or null when no app knows the topic. */
function recordAccess(rootCommEventId, actor = me()) {
    for (const scope of scopes()) {
        const a = scope.recordAccess(rootCommEventId, actor)
        if (a) return a
    }
    return null
}
/* Whether a party may read one post of a record (a staff post: its Owners; a held one: its author and moderators). */
function postAccess(postId, actor = me()) {
    return scopes().some((scope) => scope.postAccess(postId, actor))
}
/* Whether a party owns the group or repository a category is bound to. The module is asked only for a bound one. */
const scopeBound = new Map()
function scopeOwner(contactListId, actor) {
    // whether the category is bound at all is asked once for the life of this module's value (one call's work)
    if (!scopeBound.has(contactListId))
        scopeBound.set(
            contactListId,
            Object.values(publicApps().apps).some((app) =>
                (app.scopeEntities || []).some(
                    (entity) => find(entity, { contactListId }).count() > 0,
                ),
            ),
        )
    if (!scopeBound.get(contactListId) || !actor) return false
    const key = contactListId + '|' + actor
    if (!scopeBound.has(key))
        scopeBound.set(
            key,
            scopes().some((scope) => scope.categoryOwner(contactListId, actor)),
        )
    return scopeBound.get(key)
}
/* A category was bound to a group or a repository, or its binding ended: what was kept of it is asked again. */
function scopeChanged(contactListId) {
    for (const key of Array.from(scopeBound.keys()))
        if (key === contactListId || String(key).startsWith(contactListId + '|'))
            scopeBound.delete(key)
    if (accessMemo) accessMemo.clear()
}
/* How the group or repository a category is bound to is viewed by a party (null: no user): {canView, restricted (a
   private scope), member (a role in it)}, or null for a category that is bound to none. */
function scopeView(contactListId, actor) {
    scopeOwner(contactListId, null)
    if (!scopeBound.get(contactListId)) return null
    for (const scope of scopes()) {
        const view = scope.categoryView
            ? scope.categoryView(contactListId, actor || null)
            : null
        if (view) return view
    }
    return null
}
/* Who reads a category, as a fact of the category and the categories above it, not of one party: {anonymous (a visitor
   who is signed out), members (any active member of the site with no role, list membership or grant of its own)}. A
   category bound to a group or a repository is read by no more than view that scope (scopeView with no user for the
   anonymous; its visibility for the members). Linking a category to a scope and making a topic an issue compare these. */
function audience(contactListId, seen = new Set()) {
    const none = { anonymous: false, members: false }
    const c = contactListId ? one(F + 'ForumCategory', { contactListId }) : null
    if (!c || seen.has(contactListId)) return none
    seen.add(contactListId)
    const s = one(S + 'PublicSite', { siteId: c.siteId })
    const published =
        s?.statusId === 'PsiPublished' && c.statusId === 'FcsPublished'
    let anonymous = published && c.visibilityEnumId === 'FcvPublic'
    let members =
        published && ['FcvPublic', 'FcvMembers'].includes(c.visibilityEnumId)
    const bound = scopeView(contactListId, null)
    if (bound) {
        anonymous = anonymous && bound.canView
        members = members && Number(bound.visibility || 3) <= 2 && !bound.hidden
    }
    if (c.parentContactListId) {
        const up = audience(c.parentContactListId, seen)
        anonymous = anonymous && up.anonymous
        members = members && up.members
    }
    return { anonymous, members }
}
/* The path of the forum pages a category is read on, from the site's host: the forum of the nearest group or repository
   above it (or itself) that an app binds it to, else the site's forum mount; null for neither. So a list of a group on a
   site with no forum mount still has its archive, its posts' links and its held-mail page. */
function forumPath(siteId, contactListId) {
    if (contactListId)
        for (const id of categoryChain(contactListId)) {
            const base = scopeAnswer('forumBase', id)
            if (base != null) return base
        }
    return publicApps().mount(siteId, 'forum')?.base ?? null
}
/* forumPath as an absolute address on the site's canonical host; null without one (a preview host is never one). */
function forumUrl(siteId, contactListId) {
    const host = one(S + 'PublicSiteHost', { siteId, canonical: 'Y' })
    const path = forumPath(siteId, contactListId)
    return !host || host.hostKindEnumId === 'PshkPreview' || path == null
        ? null
        : 'https://' + host.hostname + path
}
/* work() signed in as an account (by username), in a scope of that login (EntityLib.js inLogin) with authorization as the
   caller has it: the request's or job's own sign-in is not touched. Unauthorized when the account cannot sign in now (no
   such account, or disabled). */
function asUser(username, work) {
    const unchecked = ec.artifactExecution.authzDisabled()
    const account = username
        ? one('moqui.security.UserAccount', { username })
        : null
    return ec.resource.script('component://mr-mantle/service/mantle/ledger/EntityLib.js').inLogin(
        account?.userId,
        () => {
            // until the scope ends
            if (unchecked) ec.artifactExecution.disableAuthz()
            return work()
        },
        () => fail('Unauthorized', 'accessDenied: That account cannot sign in now'),
    )
}
/* Takes up to wanted of a party's day's allowance of a counter (a key of TRUST_EFFECTS and of dailyCounts) at its trust
   level in the site, and counts what it took: how many it may have now (0 when the day's allowance is spent). The
   member's row is locked. */
function takeDaily(siteId, partyId, counter, wanted) {
    const m = memberStateFor(siteId, partyId)
    const effects =
        TRUST_EFFECTS[wordOf('trustLevel', m.trustLevelEnumId)] ||
        TRUST_EFFECTS.new
    const day = dayKey(),
        same = m.dayKey === day,
        counts = same ? json(m.dailyCounts, {}) : {}
    const taken = Math.max(
        0,
        Math.min(
            Number(wanted) || 0,
            Number(effects[counter] || 0) - Number(counts[counter] || 0),
        ),
    )
    if (!taken) return 0
    counts[counter] = Number(counts[counter] || 0) + taken
    update(m, {
        dayKey: day,
        dailyTopics: same ? Number(m.dailyTopics || 0) : 0,
        dailyReplies: same ? Number(m.dailyReplies || 0) : 0,
        dailyCounts: JSON.stringify(counts),
        revision: Number(m.revision) + 1,
    })
    return taken
}
/* What the apps that keep records answer for a review item that is theirs: a target of their own type (a repository, a
   group) or a held message. Each asks every scope module and takes the first answer that is not null. */
const TARGET_TYPES = ['repository', 'group']
function scopeAnswer(name, ...args) {
    for (const scope of scopes()) {
        const out = scope[name] ? scope[name](...args) : null
        if (out != null) return out
    }
    return null
}
const heldMail = (r) =>
    targetKind(r) === 'mail'
        ? one(F + 'ForumHeldMail', { forumHeldMailId: r.targetRecordId })
        : null
/* Whether the caller reads and decides a review item of an app's target or of a held message: true or false; null for an
   item that is the forum's own, whose staff decide it. A report on a repository or a group is its scope's Owners' above
   it and the site's staff's; a held report is the Owners' of its repository alone. */
function reviewScoped(r) {
    if (TARGET_TYPES.includes(targetKind(r)))
        return !!scopeAnswer(
            'targetModerator',
            targetKind(r),
            r.targetRecordId,
            me(),
        )
    const held = heldMail(r)
    if (held && targetKind(held) !== 'category')
        return !!scopeAnswer('heldReadable', held, me())
    return null
}
/* The scope categories of the records a party owns without being staff of them as categories (a personal repository's,
   a repository whose Owner is not its group's): where its own review queue is. */
const recordScopes = (siteId, actor = me()) => [
    ...new Set(scopes().flatMap((scope) => scope.ownedScopes(siteId, actor))),
]
/* Whether a record's posts may be sent to the classifier: never a confidential one's. */
const classifiable = (rootCommEventId) =>
    one(F + 'ForumTopic', { rootCommEventId })?.kindCode !== 'record' ||
    !scopes().some((scope) => scope.confidential(rootCommEventId))
/* The Owners of a confidential record, who are told of each of its posts whatever they watch. */
const recordOwners = (rootCommEventId) =>
    scopes().flatMap((scope) => scope.recordOwners(rootCommEventId))
/* The page of a record (its path under the app's mount, its title and its mail's list id), for mail and notices. */
function recordPage(rootCommEventId, actor) {
    for (const scope of scopes()) {
        const page = scope.recordPage(rootCommEventId, actor)
        if (page) return page
    }
    return null
}
/* A record post's text as one reader sees it: its references linked where the reader may see their target. */
function recordText(html, rootCommEventId) {
    for (const scope of scopes()) {
        const out = scope.linkText(html, rootCommEventId)
        if (out != null) return out
    }
    return html
}
/* Whether a party may stage a file for a page's commit to a repository an app keeps, and how large: {maxBytes}, or
   {refusal} for one who views it and may not write; null when no app keeps the repository for that party to view. */
function recordUpload(siteId, repositoryId, actor = me()) {
    for (const scope of scopes()) {
        const out = scope.fileUpload ? scope.fileUpload(siteId, repositoryId, actor) : null
        if (out) return out
    }
    return null
}
/* Whether a party may stage a file for a new record's first post in a repository an app keeps (a new issue's): {} or
   {refusal}; null when no app keeps the repository for that party to view. */
function recordFiling(siteId, repositoryId, actor = me()) {
    for (const scope of scopes()) {
        const out = scope.issueUpload ? scope.issueUpload(siteId, repositoryId, actor) : null
        if (out) return out
    }
    return null
}
/* The first post of a record changed: its app keeps what it copies of the text. */
function recordChanged(rootCommEventId) {
    for (const scope of scopes()) scope.postChanged(rootCommEventId)
}
const notForRecord = () =>
    invalid(
        'This is not available for the conversation of an issue or a merge request',
    )
function recordTopic(t) {
    const event = one(E + 'CommunicationEvent', {
        communicationEventId: t.rootCommEventId,
    })
    const a = recordAccess(t.rootCommEventId)
    if (!event || !a || !a.canRead) missing()
    const state = one(F + 'ForumPostState', {
        communicationEventId: t.rootCommEventId,
    })
    // A held first post is its author's and the record's moderators' until it is approved.
    if (
        state &&
        state.statusId !== 'FpsApproved' &&
        !isAuthor(event) &&
        !a.canModerate
    )
        missing()
    return { t, event, a }
}
/* Who decides a review item: for a post of a record its moderators by recordAccess (the Owners alone for a confidential
   one), never the category's or the site's staff by that alone; for anything else staff(). */
function reviewRecord(r) {
    if (targetKind(r) !== 'post') return null
    const st = one(F + 'ForumPostState', { communicationEventId: r.targetRecordId })
    const t = st
        ? one(F + 'ForumTopic', { rootCommEventId: st.rootCommEventId })
        : null
    return t?.kindCode === 'record' ? t : null
}
function reviewStaff(siteId, r) {
    const scoped = reviewScoped(r)
    if (scoped != null) {
        if (!scoped) fail('Unauthorized', 'Scoped moderator access required')
        return null
    }
    const t = reviewRecord(r)
    if (!t) return staff(siteId, r.contactListId)
    if (!reviewReadable(r, t))
        fail('Unauthorized', 'Scoped moderator access required')
    return null
}
const confidentialRecord = (r) => {
    const t = reviewRecord(r)
    return !!t && scopes().some((scope) => scope.confidential(t.rootCommEventId))
}
/* Whether someone beside the caller decides the review items of a post, the site's operator aside: an Owner of what its
   record or its category is of, a moderator of the category, or the site's staff. */
function othersModerate(r) {
    const t = reviewRecord(r)
    const may = (partyId) =>
        partyId !== me() &&
        (t
            ? !!recordAccess(t.rootCommEventId, partyId)?.canModerate &&
              postAccess(r.targetRecordId, partyId)
            : !r.contactListId || !!categoryAccess(r.contactListId, partyId)?.canModerate)
    const siteStaff = Array.from(
        find(S + 'PublicSiteParty', { siteId: r.siteId, statusId: 'PspActive' })
            .condition('roleEnumId', 'in', ['PsroOwner', 'PsroModerator'])
            .limit(200)
            .list(),
    ).filter((row) => active(row) && !sanctioned(r.siteId, row.partyId, null, 'suspend'))
    const listStaff = r.contactListId
        ? Array.from(
              find('mantle.marketing.contact.ContactListParty', {
                  contactListId: r.contactListId,
              })
                  .condition('roleTypeId', 'in', ['ListOwner', 'ListModerator'])
                  .limit(200)
                  .list(),
          ).filter(active)
        : []
    return [
        ...siteStaff.map((row) => row.partyId),
        ...listStaff.map((row) => row.partyId),
        ...scopes().flatMap((scope) =>
            scope.scopeOwners(t?.rootCommEventId || null, r.contactListId || null),
        ),
    ].some(may)
}
/* A review item on a post of a record is its moderators' who may also read that post: a staff post's item, with its
   text and its reports' evidence, is its Owners' alone. */
const reviewReadable = (r, t) =>
    !!recordAccess(t.rootCommEventId)?.canModerate && postAccess(r.targetRecordId)
/* ---- The post gate (mr-pass plan/design-smithy.md §12.2): who writes, the scope, the kind, the text -> allow, hold
   for review, or refuse. publishPost, updatePost, mail in (through publishPost) and every Smithy write of public text
   call it, and gateCommit after the write. ---- */
const TRUST_EFFECTS = {
    new: {
        topics: 3,
        replies: 10,
        links: 2,
        images: 1,
        mentions: 2,
        issue: 3,
        mergeRequest: 2,
        fork: 2,
        repository: 1,
        pipelineRun: 5,
        invitation: 20,
        listInvitation: 50,
        uploads: 10,
    },
    basic: {
        topics: 10,
        replies: 50,
        links: 10,
        images: 10,
        mentions: 5,
        issue: 10,
        mergeRequest: 10,
        fork: 5,
        repository: 3,
        pipelineRun: 20,
        invitation: 100,
        listInvitation: 200,
        uploads: 50,
    },
    member: {
        topics: 20,
        replies: 100,
        links: 20,
        images: 20,
        mentions: 10,
        issue: 20,
        mergeRequest: 20,
        fork: 20,
        repository: 10,
        pipelineRun: 50,
        invitation: 300,
        listInvitation: 500,
        uploads: 200,
    },
    regular: {
        topics: 20,
        replies: 100,
        links: 20,
        images: 20,
        mentions: 10,
        issue: 20,
        mergeRequest: 20,
        fork: 20,
        repository: 10,
        pipelineRun: 50,
        invitation: 500,
        listInvitation: 1000,
        uploads: 400,
    },
}
/* The day's counter of a kind. A name kind (a fork, a repository, a group, a pipeline run) is counted only when the
   gate is asked for a new one (create), never for an edit of a name or a description. */
const GATE_COUNTERS = {
    topic: 'topics',
    reply: 'replies',
    comment: 'replies',
    review: 'replies',
    reviewComment: 'replies',
    issue: 'issue',
    mergeRequest: 'mergeRequest',
    fork: 'fork',
    repository: 'repository',
    group: 'repository',
    pipelineRun: 'pipelineRun',
}
/* A name's text (a group's or repository's name and description, a label, a milestone) is not kept pending: it passes
   the address, the sanctions, the length and the rules, and a rule that would hold it refuses it. */
const NAME_KINDS = ['repository', 'group', 'fork', 'pipelineRun']
const mentionHandles = (html) => [
    ...new Set(
        Array.from(
            plainText(html).matchAll(/(?:^|[^\w@.])@([A-Za-z0-9_.-]{2,40})/g),
        ).map((m) => m[1].toLowerCase()),
    ),
]
function applyRules(siteId, contactListId, html) {
    const text = plainText(html) + ' ' + String(html),
        out = { block: null, approve: false, flag: false, body: html }
    for (const r of Array.from(
        find(F + 'ForumRule', { siteId })
            .condition(ec.entity.conditionFactory.makeCondition('disabled', 'not-equals', 'Y', true))
            .orderBy('priority,forumRuleId')
            .limit(200)
            .list(),
    )) {
        if (r.contactListId && r.contactListId !== contactListId) continue
        let re
        try {
            re = ruleRegex(r)
        } catch (e) {
            // a rule stored before the linear matcher (SEC-PFS-90) may hold look-around or back references, which it does
            // not take: named here, and answered as invalid in the rule list (findRules), until its owner edits it
            ec.logger.error(
                'Forum rule ' + r.forumRuleId + ' of site ' + siteId + ' is not a pattern the rule matcher takes (look-around ' +
                    'and back references are not), so it is skipped: ' + String(e?.message || e).split('\n')[0],
            )
            continue
        }
        const action = r.actionEnumId
        if (!re.test(action === 'FraCensor' ? plainText(out.body) : text))
            continue
        if (action === 'FraBlock') out.block = r
        else if (action === 'FraApprove') out.approve = true
        else if (action === 'FraFlag') out.flag = true
        else if (action === 'FraCensor') out.body = censor(out.body, re)
    }
    return out
}
const SOURCE_FORMATS = ['html', 'markdown']
/* The authoring format of a revision: rich text (html) unless Markdown is named. */
function sourceFormatOf(value) {
    if (value == null || value === '') return 'html'
    if (!SOURCE_FORMATS.includes(value))
        invalid('sourceFormat must be html or markdown')
    return value
}
/* A revision's source as the cleaned HTML that is stored and shown: Markdown is rendered (CommonMark, fenced code as
   code) and then cleaned exactly as rich text is. */
const renderSource = (format, text, siteId) =>
    memberHtml(
        format === 'markdown'
            ? ec.resource.markdownHtml(String(text || ''))
            : text,
        siteId,
    )
function confirmedParty(partyId) {
    const confirmed = ec.resource.script(
        'component://mr-mantle/service/mantle/public/ConfirmedAddress.js',
    )
    if (partyId && partyId === me()) return confirmed.currentConfirmed()
    return rows('moqui.security.UserAccount', { partyId }, 20).some(
        (account) =>
            account.disabled !== 'Y' && confirmed.confirmed(account.userId),
    )
}
/* g: siteId, actorPartyId, contactListId (the scope category), kind ('topic' | 'reply' | 'issue' | 'comment' |
   'mergeRequest' | 'review' | 'reviewComment' | 'fork' | 'repository' | 'group' | 'pipelineRun'), title and body (the
   cleaned text of the revision; either may be absent), source (the text as typed, for the length), sourceFormat,
   canModerate (the caller moderates the scope: limits and holds do not apply), isPrivate (no first-post hold; rules only
   block or censor, never hold or flag),
   confirmed (true: the caller has checked the address),
   slowIntervalSeconds and rootCommEventId (a reply in a topic in slow mode), mailVerdict ({spam, reason,
   unaddressed: a message to a list that does not name it, held whoever wrote it}), edit (a new revision of a post that
   is there: no interval, limit or first-post hold).
   Answers decision ('allow' | 'hold' | 'refuse'), reasonFamily (a hold's), refusal ({kind, reason, message}), body and
   title after censor rules, flag (a review item is due on an allowed post) and memberState (the locked row). */
function gate(g) {
    const actor = g.actorPartyId || me(),
        refuse = (kind, message, reason) => ({
            decision: 'refuse',
            refusal: { kind, reason: reason || null, message },
        }),
        forumKind = g.kind === 'topic' || g.kind === 'reply',
        nameKind = NAME_KINDS.includes(g.kind),
        mod = !!g.canModerate && !nameKind
    // 1. Every post needs an account with a confirmed email address (D17); confirmed: the caller has checked it. The
    // forum's own topics and replies are a member's, and the forum asks for the address when an account joins.
    if (!forumKind && g.confirmed !== true && !confirmedParty(actor))
        return refuse(
            'Unauthorized',
            'addressUnconfirmed: Confirm your email address to continue',
            'addressUnconfirmed',
        )
    // 2. A suspension in the site, or a silence in the site or the scope.
    if (sanctioned(g.siteId, actor, null, 'suspend'))
        return refuse(
            'Unauthorized',
            'accessDenied: Your account is suspended on this site',
            'accessDenied',
        )
    if (
        g.contactListId &&
        sanctioned(g.siteId, actor, g.contactListId, 'suspend')
    )
        return refuse(
            'Unauthorized',
            'accessDenied: Your account is suspended here',
            'accessDenied',
        )
    if (sanctioned(g.siteId, actor, g.contactListId || null, 'silence'))
        return refuse(
            'Unauthorized',
            'accessDenied: Your account may not post on this site',
            'accessDenied',
        )
    const pol = policy(g.siteId)
    // 5 (its first half comes first, as publishPost had it): the length of the text and of a title.
    if (g.body !== undefined) {
        const source = g.source !== undefined ? g.source : g.body
        if (
            !String(source || '').trim() ||
            String(source).length > pol.maxPostLength
        )
            return refuse(
                'Unprocessable',
                'Body must contain 1–' + pol.maxPostLength + ' characters',
            )
    }
    if (g.title !== undefined && (!g.title || String(g.title).length > 250))
        return refuse(
            'Unprocessable',
            'A title of at most 250 characters is required',
        )
    const counter = GATE_COUNTERS[g.kind] || null
    const limited = !nameKind && !g.edit
    // a new fork, repository, group or pipeline run: the day's limit of its kind, and nothing else of a post's
    const created = nameKind && g.create === true && !g.canModerate
    const memberState =
        limited || created ? memberStateFor(g.siteId, actor) : null
    const effects =
        TRUST_EFFECTS[
            wordOf('trustLevel', memberState?.trustLevelEnumId) ||
                trustLevel(g.siteId, actor)
        ] ||
        TRUST_EFFECTS.new
    if (limited) {
        // 3. The interval between posts, which the forum asks of its moderators too, and a topic's slow mode.
        if (
            (forumKind || !mod) &&
            memberState.lastPostedDate &&
            millis(now()) - millis(memberState.lastPostedDate) <
                pol.postIntervalSeconds * 1000
        )
            return refuse(
                'Tarpit',
                'Wait ' + pol.postIntervalSeconds + ' seconds between posts',
            )
        const slow = Number(g.slowIntervalSeconds || 0)
        if (slow > 0 && !mod && g.rootCommEventId) {
            const last = Array.from(
                find(F + 'ForumPostSearch', {
                    rootCommEventId: g.rootCommEventId,
                    fromPartyId: actor,
                })
                    .orderBy('-entryDate')
                    .limit(1)
                    .list(),
            )[0]
            if (last && millis(now()) - millis(last.entryDate) < slow * 1000)
                return refuse(
                    'Tarpit',
                    'This topic is in slow mode; wait ' +
                        slow +
                        ' seconds between replies',
                )
        }
        // 4. The day's limit for the kind at the actor's trust level.
        if (counter && !mod) {
            const day = dayKey(),
                same = memberState.dayKey === day,
                daily = !same
                    ? 0
                    : counter === 'topics'
                      ? Number(memberState.dailyTopics)
                      : counter === 'replies'
                        ? Number(memberState.dailyReplies)
                        : Number(json(memberState.dailyCounts, {})[counter] || 0)
            if (daily >= effects[counter])
                return refuse(
                    'Tarpit',
                    forumKind
                        ? 'Daily contribution limit reached'
                        : 'limitReached: Daily contribution limit reached',
                    forumKind ? null : 'limitReached',
                )
        }
    }
    if (created) {
        const daily =
            memberState.dayKey === dayKey()
                ? Number(json(memberState.dailyCounts, {})[counter] || 0)
                : 0
        if (daily >= effects[counter])
            return refuse(
                'Tarpit',
                'limitReached: Daily limit reached; try again tomorrow',
                'limitReached',
            )
    }
    // 5. The links, images and mentions the trust level allows.
    // An edit is counted as a new post is, so a post is not approved first and filled with links after.
    let body = g.body
    if (!nameKind && !mod && body != null) {
        const count = (pattern) => (body.match(pattern) || []).length
        if (
            count(/<a\b/gi) > effects.links ||
            count(/<img\b/gi) > effects.images ||
            mentionHandles(body).length > effects.mentions
        )
            return refuse(
                'Unprocessable',
                'Your trust level allows ' +
                    effects.links +
                    ' links, ' +
                    effects.images +
                    ' images and ' +
                    effects.mentions +
                    ' mentions per post',
            )
    }
    // 6. The rules, on the body and (but for the forum's own topics, whose titles they never read) on the title.
    let title = g.title,
        approve = false,
        flag = false
    const blocked = nameKind
        ? "The site's rules do not allow that text"
        : 'This post contains content the community does not allow'
    if (body != null) {
        const ruled = applyRules(g.siteId, g.contactListId || null, body)
        if (ruled.block && (!mod || nameKind))
            return refuse('Unprocessable', blocked)
        body = ruled.body
        approve = ruled.approve
        flag = ruled.flag
    }
    if (title != null && title !== '' && !forumKind) {
        const ruled = applyRules(g.siteId, g.contactListId || null, title)
        if (ruled.block && (!mod || nameKind))
            return refuse('Unprocessable', blocked)
        title = ruled.body
        approve = approve || ruled.approve
        flag = flag || ruled.flag
    }
    // A private message reaches staff only through a participant's report (SEC-PFS-83): on it a rule blocks or censors,
    // and one that would hold or flag it files no review item.
    if (g.isPrivate) {
        approve = false
        flag = false
    }
    if (nameKind) {
        if (approve)
            return refuse(
                'Unprocessable',
                "The site's rules do not allow that text",
            )
        return {
            decision: 'allow',
            body,
            title,
            flag: false,
            ...(created ? { memberState, counter, countOnly: true } : {}),
        }
    }
    // A new revision keeps the post's visibility. In the forum a rule that would hold or flag it files a review item,
    // as updatePost always did; anywhere else a rule that would hold the text refuses the edit, so nothing a rule holds
    // replaces what is published.
    if (g.edit && approve && !mod && !forumKind)
        return refuse(
            'Unprocessable',
            "The site's rules hold this text for review; it cannot replace what is published",
        )
    if (g.edit)
        return {
            decision: 'allow',
            body,
            title,
            flag: (approve || flag) && !mod,
        }
    // 7, 8. A rule's hold, the mail gateway's verdict, and the first contributions of an account in the site.
    const firstPost =
            !g.isPrivate &&
            !mod &&
            Number(memberState.approvedContributions || 0) <
                pol.firstContributionCount,
        ruleHold = !g.isPrivate && approve && !mod,
        // a private post is held for spam too, with no review item (publishPost, SEC-PFS-83)
        spam = !!g.mailVerdict?.spam && !mod,
        // a moderator's too: that they wrote it does not say they sent it to this list
        unaddressed = !!g.mailVerdict?.unaddressed
    if (firstPost || ruleHold || spam || unaddressed)
        return {
            decision: 'hold',
            // what mail the gateway marked as spam is held as that, whatever else would hold it
            reasonFamily: spam
                ? 'mail-verdict'
                : unaddressed
                  ? 'mail-unaddressed'
                  : firstPost
                    ? 'first-post'
                    : 'rule',
            body,
            title,
            flag: false,
            memberState,
            counter,
        }
    return {
        decision: 'allow',
        body,
        title,
        flag,
        memberState,
        counter,
    }
}
/* After the write a gate allowed or held: the time of the post, the day's counter of its kind and, for one that is
   not pending, the approved contributions that trust and the first-post hold read. */
function gateCommit(result, { pending } = {}) {
    const m = result?.memberState
    if (!m) return
    const day = dayKey(),
        same = m.dayKey === day,
        counter = result.counter,
        counts = same ? json(m.dailyCounts, {}) : {}
    if (counter && !['topics', 'replies'].includes(counter))
        counts[counter] = Number(counts[counter] || 0) + 1
    // a new fork, repository or run is no post: its day's counter alone
    if (result.countOnly) {
        update(m, {
            dayKey: day,
            dailyTopics: same ? Number(m.dailyTopics || 0) : 0,
            dailyReplies: same ? Number(m.dailyReplies || 0) : 0,
            dailyCounts: JSON.stringify(counts),
            revision: Number(m.revision) + 1,
        })
        return
    }
    update(m, {
        lastPostedDate: now(),
        approvedContributions:
            Number(m.approvedContributions || 0) + (pending ? 0 : 1),
        dayKey: day,
        dailyTopics:
            (same ? Number(m.dailyTopics || 0) : 0) +
            (counter === 'topics' ? 1 : 0),
        dailyReplies:
            (same ? Number(m.dailyReplies || 0) : 0) +
            (counter === 'replies' ? 1 : 0),
        dailyCounts: Object.keys(counts).length ? JSON.stringify(counts) : null,
        revision: Number(m.revision) + 1,
    })
}
/* Refuses as a gate's refusal says. */
function gateRefuse(result) {
    if (result.decision === 'refuse')
        fail(result.refusal.kind, result.refusal.message)
    return result
}
/* As gateRefuse, for names and descriptions whose caller stores them as they were typed (written: the text given to the
   gate): one that a rule censors is refused like one that a rule blocks. */
function gateRefuseChanged(result, written) {
    gateRefuse(result)
    if (written && result.body !== written)
        fail('Unprocessable', "The site's rules do not allow that text")
    return result
}
/* The types a post's file may have, all inert (no script or style a page could load), and the name it is kept by: an
   upload's (stageAttachment) and an imported one's (ForumImport) alike, so no file is served as anything else. */
const ATTACHMENT_TYPES = [
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
    'application/pdf',
    'text/plain',
]
// The extensions a text file keeps: text and source code that a double click opens in an editor. Any other (.xml and .js, which a
// browser runs, .bat, .vbs, .docx) gets .txt.
const TEXT_NAMES =
    /\.(?:txt|md|csv|tsv|log|sql|json|ya?ml|toml|ini|conf|patch|diff|css|sh|rs|tsx?|java|py|rb|go|c|h|cpp|hpp|cs|kt|swift)$/i
const attachmentName = (name, type = null) => {
    // Windows drops trailing dots and spaces, so they do not hide an extension
    const kept =
        String(name || '')
            .replace(/[^a-zA-Z0-9._ -]/g, '_')
            .slice(0, 100)
            .replace(/[. ]+$/, '') || 'attachment'
    if (!type) return kept
    // a text file with no extension keeps its name too (Dockerfile)
    if (
        type === 'text/plain'
            ? TEXT_NAMES.test(kept) || !kept.includes('.')
            : ec.resource.contentTypeOf(kept) === type
    )
        return kept
    // a name that says another type gets its own type's extension: a saved copy opens as what its bytes are
    const { media } = ec.resource.script(
        'component://mr-mantle/service/mantle/party/PortalMedia.js',
    )
    return kept.slice(0, 95) + '.' + media[type].extension
}
function privateTopic(t) {
    const event = one(E + 'CommunicationEvent', {
        communicationEventId: t.rootCommEventId,
    })
    const a = conversationAccess(t)
    if (!event || !a.canRead) missing()
    return { t, event, a }
}
;({
    F,
    S,
    E,
    VOCABULARY,
    idOf,
    wordOf,
    postVisibility,
    isStaffPost,
    categoryWords,
    checkStatusMove,
    fieldMailbox,
    fieldAddressCount,
    messageIds,
    nameShowsOtherAddress,
    gatewayAuthenticated,
    listenerAuthservIds,
    providerAuthservIds,
    now,
    millis,
    dayKey,
    stamp,
    id,
    seqId,
    hash,
    me,
    find,
    one,
    rows,
    create,
    update,
    pick,
    fail,
    missing,
    invalid,
    requireUser,
    active,
    grantActive,
    member,
    joinedMember,
    heldOut,
    isSiteOwner,
    administers,
    administration,
    operatesSites,
    isOperator,
    operatedSites,
    isSiteStaff,
    site,
    revision,
    bump,
    sanctioned,
    memberHtml,
    categoryChain,
    categorySubtree,
    routeAddress,
    scopeView,
    audience,
    forumPath,
    forumUrl,
    asUser,
    takeDaily,
    scopeChanged,
    scopeAnswer,
    heldMail,
    ATTACHMENT_TYPES,
    attachmentName,
    mailSettings,
    mailSettingsRefusal,
    reviewScoped,
    TARGET_TYPES,
    ...records,
    listMember,
    accessMemo,
    withAccessMemo,
    categoryAccess,
    evaluateCategoryAccess,
    category,
    articleReadable,
    sourceGate,
    topic,
    postVisible,
    isAuthor,
    trustLevel,
    json,
    page,
    lockActor,
    receipt,
    receiptRequest,
    receiptAnswer,
    keepReceipt,
    protectOwner,
    review,
    audit,
    systemAudit,
    refreshReviews,
    staff,
    allocateInternal,
    internalParty,
    staffOfSite,
    holdsSmithyRole,
    internalMemberIds,
    plainText,
    clearAnswer,
    softDelete,
    POLICY_NUMBERS,
    POLICY_FLAGS,
    POLICY_CHOICES,
    TRUST_ORDER,
    trustRank,
    policy,
    escapeRegex,
    ruleRegex,
    censor,
    memberStateFor,
    queueClassification,
    memberBlocks,
    conversationAccess,
    privateTopic,
    recordAccess,
    postAccess,
    scopeOwner,
    classifiable,
    recordPage,
    recordOwners,
    recordText,
    recordUpload,
    recordFiling,
    recordTopic,
    recordChanged,
    notForRecord,
    reviewRecord,
    reviewStaff,
    confidentialRecord,
    othersModerate,
    removedBy,
    reviewReadable,
    recordScopes,
    TRUST_EFFECTS,
    mentionHandles,
    applyRules,
    sourceFormatOf,
    renderSource,
    gate,
    gateCommit,
    gateRefuse,
    gateRefuseChanged,
})
