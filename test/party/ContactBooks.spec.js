// Contact books and personal contacts (mantle.party.ContactBookServices), contact import and export
// (mantle.party.ContactImportServices), the privacy of a personal contact on every party path (Party.privateOwnerUserId:
// the entity filters, find#Party, search#Party, search#Universal, lookup#ById, search#Person, the duplicate scan), and
// merge#Parties moving the party rows it left behind: the Mantle side of IronStone M4. New spec, no Groovy original.
const effectiveTime = Date.now()
const dayMillis = 86400000
const minute = 60000
// each step at its own minute, to check history across contact and membership changes
const at = (minutes) => ec.user.setEffectiveTime(effectiveTime + minutes * minute)
const PARTY = "mantle.party.Party"
let averyUserId, blakeUserId, caseyUserId, averyPartyId
let defaultBookId, familyBookId, teamBookId, teamShareId, friendsGroupId
let privateId, grandmaId, robinId, directoryQuinnId, directoryAcmeId
let ginaId, oliveId

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    },
})

function errorOf(name, params) {
    try { call(name, params) } catch (e) { ec.message.clearErrors(); return String(e.message) }
    return null
}
// run as one of the spec's users (authz stays disabled, so only the services' own conditions apply)
function as(username, run) {
    login(username, "Lantern-quartz-41!")
    try { return run() } finally { login("john.doe") }
}
// run as a user with authz on, as a screen would: the user's organizations in the user context, the services authorized
// by the CBK_FILTERED authz and its entity filter set
function filteredAs(username, run, activeOrgId) {
    login(username, "Lantern-quartz-41!")
    call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
    if (activeOrgId) ec.user.context.activeOrgId = activeOrgId
    ec.artifactExecution.enableAuthz()
    try { return run() } finally {
        ec.artifactExecution.disableAuthz()
        for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
        login("john.doe")
    }
}
// a party the user's entity finds see: update#PartyDetail finds it with a plain find (no condition of its own on
// privateOwnerUserId) and fails when the find returns nothing (the users are contact administrators for it: asContactAdmins)
function updatesParty(partyId) {
    try {
        call("mantle.party.PartyServices.update#PartyDetail", { partyId, comments: `Updated by ${ec.user.username}` })
        return true
    } catch (e) { ec.message.clearErrors(); return false }
}
// the users as members of a group with CONTACT_ADMIN, who may change a party of the directory, while run runs
function asContactAdmins(userIds, run) {
    const groupId = "CBK_ADMIN"
    if (!ec.entity.find("moqui.security.UserGroup").condition("userGroupId", groupId).one()) {
        call("create#moqui.security.UserGroup", { userGroupId: groupId, description: "Contact books administrators" })
        call("create#moqui.security.UserGroupPermission", { userGroupId: groupId, userPermissionId: "CONTACT_ADMIN", fromDate: 0 })
    }
    const memberIds = userIds.map((userId) =>
        call("create#moqui.security.UserGroupMember", { userGroupId: groupId, userId, fromDate: 0 }).userGroupMemberId)
    try { return run() } finally {
        for (const userGroupMemberId of memberIds) call("delete#moqui.security.UserGroupMember", { userGroupMemberId })
    }
}
// a party the Chatter's record check sees (get#RecordLinkInfo: the entity filters and its own personal contact condition)
function seesParty(partyId) {
    try {
        call("mantle.party.CommunicationServices.get#RecordLinkInfo", { recordEntityName: PARTY, recordId: partyId })
        return true
    } catch (e) { ec.message.clearErrors(); return false }
}
function indexParty(partyId) { ec.search.indexDocuments(ec.entity.getDataDocuments("MantleParty", { partyId })) }
const searchParty = (text) => (call("mantle.party.PartyServices.search#Party", { anyField: text, pageSize: 50 }).documentList || [])
        .map((doc) => doc.partyId || doc._id)
const searchUniversal = (text) => (call("mantle.search.UniversalSearchServices.search#Universal", { q: text, entityType: "MantleParty",
        limit: 50, highlight: false }).results || []).map((result) => result.key.partyId)
const findParty = (params) => call("mantle.party.PartyServices.find#Party", Object.assign({ pageSize: 50 }, params)).partyIdList
const members = (contactBookId, params) => call("mantle.party.ContactBookServices.find#ContactBookParties",
        Object.assign({ contactBookId, pageNoLimit: true }, params || {}))
// a date field's UTC day (dates reach scripts as epoch millis text)
const dayOf = (value) => value == null ? null : new Date(Number(value)).toISOString().substring(0, 10)
// the birthday is Person's: the views of a party's detail have none
const birthDayOf = (partyId) => dayOf(ec.entity.find("mantle.party.Person").condition("partyId", partyId).one()?.birthDate)
const countOf = (entityName, fields) => ec.entity.find(entityName).condition(fields).count()
const currentCount = (entityName, fields) => ec.entity.find(entityName).condition(fields)
        .condition(ec.entity.conditionFactory.makeConditionDate("fromDate", "thruDate", null)).count()

feature("three employees of an organization, a team group and an authz with the user organization filter", {
    when() {
        call("create#moqui.security.UserGroup", { userGroupId: "CBK_FILTERED", description: "Contact books filter test" })
        call("create#moqui.security.UserGroup", { userGroupId: "CBK_TEAM", description: "Contact books team" })
        call("create#moqui.security.ArtifactGroup", { artifactGroupId: "CBK_FILTERED", description: "Contact books filter test" })
        for (const artifactName of ["mantle.party.CommunicationServices.get#RecordLinkInfo", "mantle.GeneralServices.lookup#ById",
            "mantle.party.PartyServices.find#Party", "mantle.party.PartyServices.search#Party", "mantle.party.PartyServices.update#PartyDetail",
            "mantle.search.UniversalSearchServices.search#Universal"]) {
            call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "CBK_FILTERED", artifactTypeEnumId: "AT_SERVICE",
                    artifactName, nameIsPattern: "N", inheritAuthz: "Y" })
        }
        call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: "CBK_FILTERED", userGroupId: "CBK_FILTERED", artifactGroupId: "CBK_FILTERED",
                authzTypeEnumId: "AUTHZT_ALLOW", authzActionEnumId: "AUTHZA_ALL" })
        call("create#moqui.security.ArtifactAuthzFilter", { artifactAuthzId: "CBK_FILTERED", entityFilterSetId: "MANTLE_USER_ORG" })
        const userIds = {}
        for (const [first, username] of [["Avery", "cbk.avery"], ["Blake", "cbk.blake"], ["Casey", "cbk.casey"]]) {
            const partyId = call("mantle.party.PartyServices.create#Person", { firstName: first, lastName: "Bookkeeper" }).partyId
            const userId = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId, emailAddress: `${username}@example.com`, username,
                    newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" }).userId
            call("create#mantle.party.PartyRelationship", { relationshipTypeEnumId: "PrtEmployee", fromPartyId: partyId, fromRoleTypeId: "Employee",
                    toPartyId: "ORG_ZIZI_RETAIL", toRoleTypeId: "OrgInternal", fromDate: effectiveTime - dayMillis })
            call("create#moqui.security.UserGroupMember", { userGroupId: "CBK_FILTERED", userId, fromDate: effectiveTime - dayMillis })
            userIds[first] = userId
            if (first === "Avery") averyPartyId = partyId
        }
        call("create#moqui.security.UserGroupMember", { userGroupId: "CBK_TEAM", userId: userIds.Casey, fromDate: effectiveTime - dayMillis })
        averyUserId = userIds.Avery; blakeUserId = userIds.Blake; caseyUserId = userIds.Casey
        // directory parties the books and the merge use
        directoryAcmeId = call("mantle.party.PartyServices.create#Organization", { organizationName: "Bookkeeper Supply", roleTypeId: "Supplier" }).partyId
        directoryQuinnId = call("mantle.party.PartyServices.create#Person", { firstName: "Quinn", lastName: "Directory", roleTypeId: "Customer" }).partyId
        return { searchAvailable: ec.search.isAvailable() }
    },
    then({ searchAvailable }) {
        searchAvailable
        averyUserId != null
        blakeUserId != null
        caseyUserId != null
    },
})

feature("a user's first personal book is the default, made on first use; another can take the default", {
    when() {
        at(1)
        return as("cbk.avery", () => {
            const first = call("mantle.party.ContactBookServices.ensure#UserDefaultContactBook", {})
            const again = call("mantle.party.ContactBookServices.ensure#UserDefaultContactBook", {})
            defaultBookId = first.contactBookId
            familyBookId = call("mantle.party.ContactBookServices.create#ContactBook", { contactBookName: "Family", color: "#e53935" }).contactBookId
            const family = ec.entity.find("mantle.party.contact.ContactBook").condition("contactBookId", familyBookId).one()
            call("mantle.party.ContactBookServices.update#ContactBook", { contactBookId: familyBookId, isDefault: "Y" })
            const defaultsAfter = Array.from(ec.entity.find("mantle.party.contact.ContactBook").condition("ownerUserId", averyUserId)
                    .condition("isDefault", "Y").list()).map((book) => book.contactBookId)
            call("mantle.party.ContactBookServices.update#ContactBook", { contactBookId: defaultBookId, isDefault: "Y" })
            const deleteDefault = errorOf("mantle.party.ContactBookServices.delete#ContactBook", { contactBookId: defaultBookId })
            return { first, again, family, defaultsAfter, deleteDefault }
        })
    },
    then({ first, again, family, defaultsAfter, deleteDefault }) {
        first.created == true
        again.created == false
        again.contactBookId == first.contactBookId
        family.isDefault == "N"
        family.ownerUserId == averyUserId
        family.visibilityEnumId == "CbvPersonal"
        defaultsAfter == [familyBookId]
        deleteDefault.includes("default book cannot be deleted")
    },
})

feature("another user cannot see a personal book", {
    when() {
        return as("cbk.blake", () => ({
            view: errorOf("mantle.party.ContactBookServices.find#ContactBookParties", { contactBookId: familyBookId }),
            books: call("mantle.party.ContactBookServices.get#UserContactBooks", {}).contactBookList.map((book) => book.contactBookId),
        }))
    },
    then({ view, books }) {
        view.includes(`Contact book ${familyBookId} not found`)
        !books.includes(familyBookId)
        !books.includes(defaultBookId)
    },
})

feature("a shared book: view, edit and manage shares for a user and a user group", {
    when() {
        at(2)
        const created = as("cbk.avery", () => call("mantle.party.ContactBookServices.create#ContactBook", { contactBookName: "Team Book",
                visibilityEnumId: "CbvShared", ownerPartyId: "ORG_ZIZI_RETAIL" }))
        teamBookId = created.contactBookId
        teamShareId = created.contactBookShareId
        const out = as("cbk.avery", () => {
            call("mantle.party.ContactBookServices.share#ContactBook", { contactBookId: teamBookId, userId: blakeUserId })
            call("mantle.party.ContactBookServices.share#ContactBook", { contactBookId: teamBookId, userGroupId: "CBK_TEAM", permissionEnumId: "CbpEdit" })
            const lastManager = errorOf("mantle.party.ContactBookServices.unshare#ContactBook", { contactBookId: teamBookId, userId: averyUserId })
            return { lastManager }
        })
        out.blake = as("cbk.blake", () => ({
            access: call("mantle.party.ContactBookServices.check#ContactBookAccess", { contactBookId: teamBookId }).userPermissionEnumId,
            view: members(teamBookId).contactListCount,
            add: errorOf("mantle.party.ContactBookServices.add#ContactBookParties", { contactBookId: teamBookId, partyId: directoryAcmeId }),
            books: call("mantle.party.ContactBookServices.get#UserContactBooks", {}).contactBookList,
        }))
        at(3)
        out.casey = as("cbk.casey", () => ({
            access: call("mantle.party.ContactBookServices.check#ContactBookAccess", { contactBookId: teamBookId }).userPermissionEnumId,
            add: call("mantle.party.ContactBookServices.add#ContactBookParties", { contactBookId: teamBookId,
                    partyIdList: [directoryAcmeId, directoryQuinnId] }),
            share: errorOf("mantle.party.ContactBookServices.share#ContactBook", { contactBookId: teamBookId, userId: caseyUserId,
                    permissionEnumId: "CbpManage" }),
        }))
        out.shares = Array.from(ec.entity.find("mantle.party.contact.ContactBookShare").condition("contactBookId", teamBookId)
                .orderBy("contactBookShareId").list()).map((share) => `${share.userId || share.userGroupId}:${share.permissionEnumId}`)
        return out
    },
    then({ lastManager, blake, casey, shares }) {
        teamShareId != null
        lastManager.includes("at least one manage share")
        shares.length == 3
        shares.includes(`${averyUserId}:CbpManage`)
        shares.includes(`${blakeUserId}:CbpView`)
        shares.includes("CBK_TEAM:CbpEdit")
        blake.access == "CbpView"
        blake.view == 0
        blake.add.includes("You need edit permission")
        blake.books.length == 1
        blake.books[0].contactBookId == teamBookId
        blake.books[0].permissionEnumId == "CbpView"
        blake.books[0].isOwner == false
        casey.access == "CbpEdit"
        casey.add.addedCount == 2
        casey.share.includes("You need manage permission")
    },
})

feature("groups in a book, favorites and the member list with its filters and counts", {
    when() {
        at(4)
        return as("cbk.casey", () => {
            const created = call("mantle.party.ContactBookServices.create#ContactBookGroup", { contactBookId: teamBookId, groupName: "Vendors" })
            const again = call("mantle.party.ContactBookServices.create#ContactBookGroup", { contactBookId: teamBookId, groupName: "vendors" })
            call("mantle.party.ContactBookServices.add#ContactBookGroupParties", { contactBookGroupId: created.contactBookGroupId, partyId: directoryAcmeId })
            call("mantle.party.ContactBookServices.set#ContactFavorite", { contactBookId: teamBookId, partyId: directoryQuinnId })
            const all = members(teamBookId)
            const vendors = members(teamBookId, { contactBookGroupId: created.contactBookGroupId })
            const favorites = members(teamBookId, { favoritesOnly: true })
            const byName = members(teamBookId, { text: "supply" })
            const books = call("mantle.party.ContactBookServices.get#UserContactBooks", {}).contactBookList
            call("mantle.party.ContactBookServices.update#ContactBookGroup", { contactBookGroupId: created.contactBookGroupId, groupName: "Suppliers" })
            const renamed = ec.entity.find("mantle.party.contact.ContactBookGroup").condition("contactBookGroupId", created.contactBookGroupId).one()
            call("mantle.party.ContactBookServices.remove#ContactBookGroupParties", { contactBookGroupId: created.contactBookGroupId, partyId: directoryAcmeId })
            const afterRemove = members(teamBookId, { contactBookGroupId: created.contactBookGroupId }).contactListCount
            return { created, again, all, vendors, favorites, byName, books, renamed, afterRemove }
        })
    },
    then({ created, again, all, vendors, favorites, byName, books, renamed, afterRemove }) {
        created.created == true
        again.created == false
        again.contactBookGroupId == created.contactBookGroupId
        all.contactListCount == 2
        all.contactList.map((contact) => contact.partyId).sort() == [directoryAcmeId, directoryQuinnId].sort()
        vendors.contactList.map((contact) => contact.partyId) == [directoryAcmeId]
        vendors.contactList[0].groupList[0].groupName == "Vendors"
        vendors.contactList[0].organizationName == "Bookkeeper Supply"
        favorites.contactList.map((contact) => contact.partyId) == [directoryQuinnId]
        favorites.contactList[0].isFavorite == true
        byName.contactList.map((contact) => contact.partyId) == [directoryAcmeId]
        books[0].contactBookId == teamBookId
        books[0].partyCount == 2
        books[0].favoriteCount == 1
        books[0].groupCount == 1
        books[0].groupList[0].partyCount == 1
        renamed.groupName == "Suppliers"
        afterRemove == 0
    },
})

feature("a personal contact: in a personal book, owned by its user, never in a shared book", {
    when() {
        at(5)
        return as("cbk.avery", () => {
            const created = call("mantle.party.ContactBookServices.create#PersonalContact", { firstName: "Quinn", lastName: "Privateer",
                    emailAddress: "quinn.privateer@example.com", countryCode: "1", areaCode: "801", contactNumber: "555-8133",
                    organizationPartyId: directoryAcmeId, jobTitle: "Buyer" })
            privateId = created.partyId
            grandmaId = call("mantle.party.ContactBookServices.create#PersonalContact", { contactBookId: familyBookId, firstName: "Grandma",
                    isFavorite: "Y" }).partyId
            robinId = call("mantle.party.ContactBookServices.create#PersonalContact", { firstName: "Robin", lastName: "Linkable",
                    emailAddress: "robin.linkable@example.com" }).partyId
            const intoShared = errorOf("mantle.party.ContactBookServices.create#PersonalContact", { contactBookId: teamBookId, firstName: "Not", lastName: "Shared" })
            const addShared = call("mantle.party.ContactBookServices.add#ContactBookParties", { contactBookId: teamBookId, partyId: privateId })
            const party = ec.entity.find(PARTY).condition("partyId", privateId).one()
            const grandma = ec.entity.find("mantle.party.Person").condition("partyId", grandmaId).one()
            const listed = members(defaultBookId)
            const byPhone = members(defaultBookId, { text: "555-8133" }).contactList.map((contact) => contact.partyId)
            const byEmail = members(defaultBookId, { text: "robin.link" }).contactList.map((contact) => contact.partyId)
            const byBothNames = members(defaultBookId, { text: "linkable, robin" }).contactList.map((contact) => contact.partyId)
            return { created, party, grandma, intoShared, addShared, listed, byPhone, byEmail, byBothNames }
        })
    },
    then({ created, party, grandma, intoShared, addShared, listed, byPhone, byEmail, byBothNames }) {
        created.contactBookId == defaultBookId
        party.privateOwnerUserId == averyUserId
        party.ownerPartyId == "_NA_"
        countOf("mantle.party.PartyRole", { partyId: privateId }) == 0
        grandma.firstName == "Grandma"
        grandma.lastName == null
        intoShared.includes("goes in one of your personal books")
        addShared.addedCount == 0
        addShared.failedPartyIdList == [privateId]
        currentCount("mantle.party.contact.ContactBookParty", { contactBookId: teamBookId, partyId: privateId }) == 0
        listed.contactList.map((contact) => contact.partyId).sort() == [privateId, robinId].sort()
        listed.contactList.find((contact) => contact.partyId === privateId).isPersonal == true
        listed.contactList.find((contact) => contact.partyId === privateId).emailAddress == "quinn.privateer@example.com"
        listed.contactList.find((contact) => contact.partyId === privateId).phone == "+1 801 555-8133"
        listed.contactList.find((contact) => contact.partyId === privateId).organizationName == "Bookkeeper Supply"
        listed.contactList.find((contact) => contact.partyId === privateId).jobTitle == "Buyer"
        byPhone == [privateId]
        byEmail == [robinId]
        byBothNames == [robinId]
    },
})

// mr-moqui plans/archive/Comms-Messaging2.md §4, "A server change within a minute": a change to a book's contact (the MantleContactDav
// feed, ContactDavServices.push#ContactChanges) calls send#WebPush with contactsChanged for the sync devices of the book's users
// alone, a device of a current carddav password made for its key while the key is live; a deleted share, those of its user
// (the entity ECA ContactBookShareDeleteSync, as the feed's delete names no user). The devices are UnifiedPush
// registrations; a test run reaches no push service, so each push send#WebPush tries fails at once and is counted on its
// registration (failedCount). A device of the user's without such a password, and one whose key has ended, are not tried.
// RFC 8291 Appendix A's user agent keys: a valid P-256 point and a 16-byte secret
const PUSH_P256DH = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"
const PUSH_AUTH = "BTBZMqHH6r4Tts7J_aSIgg"
feature("a change to a book's contact pushes contactsChanged to the sync devices of the book's users only", {
    requires: ["web-push"],
    when() {
        const cf = ec.entity.conditionFactory
        const drain = () => call("org.moqui.EntityServices.process#DataFeedPending", {})
        // the earlier features' changes, delivered before there is a device to wake
        drain()
        // name, user, whether it has a carddav password made for it, its key's end
        const devices = [["avery-phone", averyUserId, true, null], ["avery-tablet", averyUserId, false, null],
            ["casey-phone", caseyUserId, true, null], ["blake-phone", blakeUserId, true, Date.now() - dayMillis]]
        for (const [name, userId, syncs, thruDate] of devices) {
            const loginKey = `CBK_SPEC_KEY_${name}`
            ec.entity.makeValue("moqui.security.UserLoginKey").setAll({ loginKey, userId, fromDate: new Date(Date.now() - 2 * dayMillis),
                thruDate: thruDate == null ? null : new Date(thruDate) }).create()
            ec.entity.makeValue("moqui.security.user.WebPushSubscription").setAll({ webPushSubscriptionId: `CBK_SPEC_${name}`, userId,
                pushProviderEnumId: "PushUnified", endpoint: `https://push.cbk-spec.invalid/${name}`, endpointHash: `cbk-spec-${name}`,
                loginKey, p256dhKey: PUSH_P256DH, authSecret: PUSH_AUTH }).create()
            if (syncs) ec.entity.makeValue("moqui.security.UserAppPassword").setAll({ appPasswordId: `CBK_SPEC_${name}`, userId, name,
                passwordHash: `cbk-spec-${name}`, scope: "carddav", deviceLoginKey: loginKey, createdDate: new Date() }).create()
        }
        // the devices tried since the last look, each with its count
        let counts = {}
        const pushed = (change) => {
            change()
            drain()
            const tried = {}
            for (const row of Array.from(ec.entity.find("moqui.security.user.WebPushSubscription").condition(cf.makeCondition("webPushSubscriptionId", "like", "CBK_SPEC_%")).list())) {
                const count = Number(row.failedCount || 0) + Number(row.sentCount || 0)
                if (count !== (counts[row.webPushSubscriptionId] || 0)) tried[row.webPushSubscriptionId.substring(9)] = count - (counts[row.webPushSubscriptionId] || 0)
                counts[row.webPushSubscriptionId] = count
            }
            return tried
        }
        try {
            const out = {
                personal: pushed(() => call("update#mantle.party.Person", { partyId: grandmaId, nickname: "Nana" })),
                shared: pushed(() => call("update#mantle.party.Person", { partyId: directoryQuinnId, nickname: "Q" })),
            }
            // a share deleted (ContactSync.eecas.xml, after the commit on a worker): its user's phone, whose books changed
            pushed(() => call("create#mantle.party.contact.ContactBookShare", { contactBookId: teamBookId, userId: caseyUserId,
                permissionEnumId: "CbpView", fromDate: new Date() }))
            const { contactBookShareId } = ec.entity.find("mantle.party.contact.ContactBookShare").condition("contactBookId", teamBookId)
                .condition("userId", caseyUserId).one()
            out.unshared = pushed(() => {
                call("delete#mantle.party.contact.ContactBookShare", { contactBookShareId })
                ec.factory.waitWorkerPoolEmpty(50)
            })
            // A deleted period's document ID alone names no book. The delete rule sends the original details
            // after commit. A new member at the same instant gets its own document and notification.
            const partyId = call("create#mantle.party.Party", {partyTypeEnumId: "PtyPerson"}).partyId
            const period = {contactBookId: defaultBookId, partyId, fromDate: ec.user.nowTimestamp}
            const create = () => call("create#mantle.party.contact.ContactBookParty", period).contactBookPartyId
            const first = create()
            pushed(() => {})
            out.deleted = pushed(() => {
                call("delete#mantle.party.contact.ContactBookParty", {contactBookPartyId: first})
                ec.factory.waitWorkerPoolEmpty(50)
            })
            let again
            out.readded = pushed(() => { again = create() })
            out.distinct = first !== again
            out.oldKey = pushed(() => call("mantle.party.ContactDavServices.push#ContactDeletes", {
                dataDocumentId: "MantleContactCard", documentId: [defaultBookId, partyId, Number(period.fromDate)].join("::") }))
            call("delete#mantle.party.contact.ContactBookParty", {contactBookPartyId: again})
            ec.factory.waitWorkerPoolEmpty(50)
            return out
        } finally {
            ec.entity.find("moqui.security.UserAppPassword").condition(cf.makeCondition("appPasswordId", "like", "CBK_SPEC_%")).deleteAll()
            ec.entity.find("moqui.security.user.WebPushSubscription").condition(cf.makeCondition("webPushSubscriptionId", "like", "CBK_SPEC_%")).deleteAll()
            ec.entity.find("moqui.security.UserLoginKey").condition(cf.makeCondition("loginKey", "like", "CBK_SPEC_KEY_%")).deleteAll()
        }
    },
    then({ personal, shared, unshared, deleted, readded, distinct, oldKey }) {
        // Avery's own book: Avery's phone
        personal == { "avery-phone": 1 }
        // the shared book: Avery's (a manage share) and Casey's (a group's share) phones; Blake's key has ended
        shared == { "avery-phone": 1, "casey-phone": 1 }
        // Casey's own share of it deleted: Casey's phone alone
        unshared == { "casey-phone": 1 }
        deleted == { "avery-phone": 1 }
        readded == { "avery-phone": 1 }
        distinct == true
        oldKey == {}
    },
})

feature("another user never sees a personal contact: find#Party, lookup#ById, search#Person, search#Party, search#Universal", {
    when() {
        indexParty(privateId)
        indexParty(directoryQuinnId)
        const run = () => ({
            find: findParty({ combinedName: "Privateer" }),
            findOnly: findParty({ lastName: "Privateer", personalContacts: "only" }),
            findExclude: findParty({ lastName: "Privateer", personalContacts: "exclude" }),
            lookup: call("mantle.GeneralServices.lookup#ById", { lookupId: privateId }).partyId ?? null,
            person: call("mantle.party.PartyServices.search#Person", { term: "Privateer" }).outList.map((item) => item.value),
            search: searchParty("Privateer"),
            universal: searchUniversal("Privateer"),
        })
        return { avery: as("cbk.avery", run), blake: as("cbk.blake", run), johnDoe: run() }
    },
    then({ avery, blake, johnDoe }) {
        avery.find.includes(privateId)
        avery.findOnly.includes(privateId)
        !avery.findExclude.includes(privateId)
        avery.lookup == privateId
        avery.person.includes(privateId)
        avery.search.includes(privateId)
        avery.universal.includes(privateId)
        !blake.find.includes(privateId)
        blake.findOnly.length == 0
        blake.lookup == null
        !blake.person.includes(privateId)
        !blake.search.includes(privateId)
        !blake.universal.includes(privateId)
        !johnDoe.find.includes(privateId)
        !johnDoe.search.includes(privateId)
    },
})

feature("under the user organization filter an entity find, lookup#ById and the searches leave out another user's personal contact", {
    when() {
        const run = () => ({ updates: updatesParty(privateId), updatesDirectory: updatesParty(directoryQuinnId),
            sees: seesParty(privateId), seesDirectory: seesParty(directoryQuinnId),
            lookup: call("mantle.GeneralServices.lookup#ById", { lookupId: privateId }).partyId ?? null,
            search: searchParty("Privateer"), universal: searchUniversal("Privateer") })
        const out = asContactAdmins([averyUserId, blakeUserId], () => (
            { avery: filteredAs("cbk.avery", run), blake: filteredAs("cbk.blake", run) }))
        // without the filter get#RecordLinkInfo's own condition still leaves it out
        out.blakeUnfiltered = as("cbk.blake", () => seesParty(privateId))
        out.comments = ec.entity.find(PARTY).condition("partyId", privateId).one().comments
        return out
    },
    then({ avery, blake, blakeUnfiltered, comments }) {
        avery.updates == true
        avery.updatesDirectory == true
        blake.updates == false
        blake.updatesDirectory == true
        comments == "Updated by cbk.avery"
        blakeUnfiltered == false
        avery.sees == true
        avery.seesDirectory == true
        avery.lookup == privateId
        avery.search.includes(privateId)
        avery.universal.includes(privateId)
        blake.sees == false
        blake.seesDirectory == true
        blake.lookup == null
        !blake.search.includes(privateId)
        !blake.universal.includes(privateId)
    },
})

feature("under the active organization filter too, with find#Party on its view", {
    when() {
        const filter = ec.entity.find("moqui.security.ArtifactAuthzFilter").condition("artifactAuthzId", "CBK_FILTERED").one()
        filter.delete()
        call("create#moqui.security.ArtifactAuthzFilter", { artifactAuthzId: "CBK_FILTERED", entityFilterSetId: "MANTLE_ACTIVE_ORG" })
        const run = () => ({ updates: updatesParty(privateId), sees: seesParty(privateId), find: findParty({ combinedName: "Privateer" }) })
        return { avery: filteredAs("cbk.avery", run, "ORG_ZIZI_RETAIL"), blake: filteredAs("cbk.blake", run, "ORG_ZIZI_RETAIL") }
    },
    then({ avery, blake }) {
        avery.updates == true
        avery.sees == true
        avery.find.includes(privateId)
        blake.updates == false
        blake.sees == false
        !blake.find.includes(privateId)
    },
})

feature("as the IronStone apps' authz has it, the private contact set hides a personal contact with no active organization", {
    when() {
        ec.entity.find("moqui.security.ArtifactAuthzFilter").condition("artifactAuthzId", "CBK_FILTERED").deleteAll()
        for (const entityFilterSetId of ["MANTLE_ACTIVE_ORG", "MANTLE_PRIVATE_CONTACT"])
            call("create#moqui.security.ArtifactAuthzFilter", { artifactAuthzId: "CBK_FILTERED", entityFilterSetId })
        // no active organization: MANTLE_ACTIVE_ORG does not apply, MANTLE_PRIVATE_CONTACT does
        const run = () => { delete ec.user.context.activeOrgId; return { updates: updatesParty(privateId), sees: seesParty(privateId) } }
        return { avery: filteredAs("cbk.avery", run), blake: filteredAs("cbk.blake", run) }
    },
    then({ avery, blake }) {
        avery.updates == true
        avery.sees == true
        blake.updates == false
        blake.sees == false
    },
})

// SEC-DAT-86: an authorization's organization set need not be its first; search#Party looks for it among every set, so the
// private contact set read first does not lift the organization limit
feature("search#Party keeps to the user's organizations when the organization set is not the authorization's first", {
    when() {
        ec.entity.find("moqui.security.ArtifactAuthzFilter").condition("artifactAuthzId", "CBK_FILTERED").deleteAll()
        for (const entityFilterSetId of ["MANTLE_PRIVATE_CONTACT", "MANTLE_USER_ORG"])
            call("create#moqui.security.ArtifactAuthzFilter", { artifactAuthzId: "CBK_FILTERED", entityFilterSetId })
        const ownId = call("mantle.party.PartyServices.create#Organization", { organizationName: "Twosets Retail" }).partyId
        const otherId = call("mantle.party.PartyServices.create#Organization", { organizationName: "Twosets Services" }).partyId
        call("update#mantle.party.Party", { partyId: ownId, ownerPartyId: "ORG_ZIZI_RETAIL" })
        call("update#mantle.party.Party", { partyId: otherId, ownerPartyId: "ORG_ZIZI_SERVICES" })
        indexParty(ownId)
        indexParty(otherId)
        const found = filteredAs("cbk.avery", () => ({ search: searchParty("Twosets") }))
        // back to the IronStone apps' sets the next features use
        ec.entity.find("moqui.security.ArtifactAuthzFilter").condition("artifactAuthzId", "CBK_FILTERED").deleteAll()
        for (const entityFilterSetId of ["MANTLE_ACTIVE_ORG", "MANTLE_PRIVATE_CONTACT"])
            call("create#moqui.security.ArtifactAuthzFilter", { artifactAuthzId: "CBK_FILTERED", entityFilterSetId })
        return { found, ownId, otherId }
    },
    then({ found, ownId, otherId }) {
        found.search.includes(ownId)
        !found.search.includes(otherId)
    },
})

feature("the duplicate scan leaves out personal contacts", {
    when() {
        at(6)
        // a directory party with the personal contact's email: neither is the other's duplicate
        call("mantle.party.ContactServices.create#EmailAddress", { partyId: directoryQuinnId, emailAddress: "quinn.privateer@example.com",
                contactMechPurposeId: "EmailPrimary" })
        const directoryDups = call("mantle.party.DuplicateServices.find#PartyDuplicates", { partyId: directoryQuinnId }).matchingInfoByPartyId
        const directoryHas = call("mantle.party.DuplicateServices.find#PartyHasDuplicates", { partyId: directoryQuinnId }).hasDuplicates
        const personalDups = call("mantle.party.DuplicateServices.find#PartyDuplicates", { partyId: privateId }).matchingInfoByPartyId
        const personalHas = call("mantle.party.DuplicateServices.find#PartyHasDuplicates", { partyId: privateId }).hasDuplicates
        call("mantle.party.DuplicateServices.check#AllPartyDuplicates", {})
        const party = ec.entity.find(PARTY).condition("partyId", privateId).one()
        const blakeMerge = as("cbk.blake", () => {
            call("mantle.party.DuplicateServices.merge#Parties", { toPartyId: directoryQuinnId, fromPartyId: privateId })
            return ec.entity.find(PARTY).condition("partyId", privateId).one().mergedToPartyId ?? null
        })
        const intoPersonal = as("cbk.avery", () => errorOf("mantle.party.DuplicateServices.merge#Parties",
                { toPartyId: privateId, fromPartyId: directoryQuinnId }))
        return { directoryDups, directoryHas, personalDups, personalHas, party, blakeMerge, intoPersonal }
    },
    then({ directoryDups, directoryHas, personalDups, personalHas, party, blakeMerge, intoPersonal }) {
        !Object.keys(directoryDups).includes(privateId)
        directoryHas == false
        Object.keys(personalDups).length == 0
        personalHas == false
        party.hasDuplicates == null
        party.lastDupCheckDate == null
        blakeMerge == null
        intoPersonal.includes("cannot be merged into personal contact")
    },
})

feature("a personal contact linked to the directory: by clearing its owner, or merged into a directory party", {
    when() {
        at(7)
        const out = as("cbk.avery", () => {
            const cleared = call("mantle.party.ContactBookServices.link#PersonalContactToDirectory", { partyId: robinId, roleTypeId: "Customer" })
            const merged = call("mantle.party.ContactBookServices.link#PersonalContactToDirectory", { partyId: privateId, targetPartyId: directoryQuinnId })
            return { cleared, merged, listed: members(defaultBookId).contactList.map((contact) => contact.partyId).sort() }
        })
        out.blakeFinds = as("cbk.blake", () => findParty({ lastName: "Linkable" }))
        out.robin = ec.entity.find(PARTY).condition("partyId", robinId).one()
        out.quinn = ec.entity.find(PARTY).condition("partyId", privateId).one()
        return out
    },
    then({ cleared, merged, listed, blakeFinds, robin, quinn }) {
        cleared.directoryPartyId == robinId
        cleared.merged == false
        robin.privateOwnerUserId == null
        countOf("mantle.party.PartyRole", { partyId: robinId, roleTypeId: "Customer" }) == 1
        blakeFinds.includes(robinId)
        merged.directoryPartyId == directoryQuinnId
        merged.merged == true
        quinn.disabled == "Y"
        quinn.mergedToPartyId == directoryQuinnId
        // the personal contact's book membership moved to the directory party
        listed == [directoryQuinnId, robinId].sort()
        currentCount("mantle.party.contact.ContactBookParty", { contactBookId: defaultBookId, partyId: privateId }) == 0
    },
})

const googleCsv = [
    "First Name,Middle Name,Last Name,Nickname,Organization Name,Organization Title,Birthday,Notes,Labels,E-mail 1 - Label,E-mail 1 - Value,"
        + "E-mail 2 - Label,E-mail 2 - Value,Phone 1 - Label,Phone 1 - Value,Address 1 - Label,Address 1 - Street,Address 1 - City,"
        + "Address 1 - Region,Address 1 - Postal Code,Address 1 - Country",
    "Gina,,Googler,,Googler Widgets,Buyer,1985-04-12,\"Met at the fair, 2024\",* myContacts ::: Friends ::: * starred,* Home,"
        + "gina.googler@example.com,Work,gina@widgets.example.com,Mobile,+1 801-555-8142,Home,12 Elm St,Provo,UT,84601,United States",
    "Hank,,Googler,,,,--06-01,,* myContacts ::: Family,* Other,hank.googler@example.com,,,Home,(801) 555-8199,,,,,,",
    "Quinn,,Privateer,,,,,,* myContacts,* Home,quinn.privateer@example.com,,,,,,,,,,",
].join("\r\n") + "\r\n"

feature("a Google Contacts CSV: the columns mapped by the preset, a preview, and an import as personal contacts", {
    when() {
        at(8)
        return as("cbk.avery", () => {
            const parsed = call("mantle.party.ContactImportServices.parse#ContactFile", { contactFile: uploadedFile("contacts.csv", googleCsv, "text/csv") })
            const preview = call("mantle.party.ContactImportServices.preview#Contacts", { fileText: googleCsv, fileName: "contacts.csv" })
            const imported = call("mantle.party.ContactImportServices.import#Contacts", { fileText: googleCsv, fileName: "contacts.csv" })
            ginaId = imported.resultList.find((row) => row.rowNumber === 1).partyId
            const hankId = imported.resultList.find((row) => row.rowNumber === 2).partyId
            const gina = ec.entity.find("mantle.party.PartyDetail").condition("partyId", ginaId).one()
            const ginaEmails = Array.from(ec.entity.find("mantle.party.contact.PartyContactMechInfo").condition("partyId", ginaId)
                    .condition("contactMechTypeEnumId", "CmtEmailAddress").orderBy("infoString").list()).map((row) => `${row.infoString}:${row.contactMechPurposeId}`)
            const ginaPhone = ec.entity.find("mantle.party.contact.PartyContactMechTelecomNumber").condition("partyId", ginaId).one()
            const ginaAddress = ec.entity.find("mantle.party.contact.PartyContactMechPostalAddress").condition("partyId", ginaId).one()
            const ginaOrg = ec.entity.find("mantle.party.PartyRelationship").condition("fromPartyId", ginaId).condition("relationshipTypeEnumId", "PrtContact").one()
            const org = ec.entity.find("mantle.party.PartyDetail").condition("partyId", ginaOrg?.toPartyId).one()
            const listed = members(defaultBookId, { text: "googler" }).contactList
            const groups = Array.from(ec.entity.find("mantle.party.contact.ContactBookGroup").condition("contactBookId", defaultBookId)
                    .orderBy("groupName").list()).map((group) => group.groupName)
            friendsGroupId = ec.entity.find("mantle.party.contact.ContactBookGroup").condition("contactBookId", defaultBookId)
                    .condition("groupName", "Friends").one()?.contactBookGroupId
            const hank = ec.entity.find("mantle.party.Person").condition("partyId", hankId).one()
            return { parsed, preview, imported, gina, ginaEmails, ginaPhone, ginaAddress, ginaOrg, org, listed, groups, hank }
        })
    },
    then({ parsed, preview, imported, gina, ginaEmails, ginaPhone, ginaAddress, ginaOrg, org, listed, groups, hank }) {
        parsed.fileKind == "csv"
        parsed.presetId == "google"
        parsed.rowCount == 3
        parsed.columnMapping["E-mail 1 - Value"] == "email1"
        parsed.columnMapping["E-mail 1 - Label"] == "email1.label"
        parsed.columnMapping["Labels"] == "groups"
        parsed.columnMapping["Address 1 - Postal Code"] == "address1.postalCode"
        parsed.sampleRowList[0]["First Name"] == "Gina"
        parsed.sampleRowList[0]["Notes"] == "Met at the fair, 2024"
        parsed.targetFieldList.some((field) => field.fieldName === "phone1.label")
        preview.rowList.map((row) => row.action) == ["create", "create", "skip"]
        preview.rowList[2].matchedPartyId == directoryQuinnId
        preview.rowList[2].matchReason == "email"
        preview.rowList[1].problems.some((problem) => problem.includes("has no year"))
        preview.createCount == 2
        preview.skipCount == 1
        imported.contactBookId == defaultBookId
        imported.createdCount == 2
        imported.skippedCount == 1
        imported.failedCount == 0
        gina.privateOwnerUserId == averyUserId
        birthDayOf(gina.partyId) == "1985-04-12"
        gina.comments == "Met at the fair, 2024"
        ginaEmails == ["gina.googler@example.com:EmailPrimary", "gina@widgets.example.com:EmailOther"]
        ginaPhone.countryCode == "1"
        ginaPhone.areaCode == "801"
        ginaPhone.contactNumber == "555-8142"
        ginaPhone.contactMechPurposeId == "PhoneMobile"
        ginaAddress.city == "Provo"
        ginaAddress.stateProvinceGeoId == "USA_UT"
        ginaAddress.countryGeoId == "USA"
        ginaAddress.contactMechPurposeId == "PostalHome"
        ginaOrg.relationshipName == "Buyer"
        org.organizationName == "Googler Widgets"
        org.privateOwnerUserId == averyUserId
        listed.length == 2
        listed.find((contact) => contact.partyId === ginaId).isFavorite == true
        listed.find((contact) => contact.partyId === ginaId).groupList.map((group) => group.groupName) == ["Friends"]
        groups == ["Family", "Friends"]
        hank.birthDate == null
    },
})

const outlookCsv = [
    "First Name,Middle Name,Last Name,Title,Suffix,E-mail Address,E-mail 2 Address,Mobile Phone,Business Phone,Company,Job Title,"
        + "Business Street,Business City,Business State,Business Postal Code,Business Country/Region,Birthday,Notes,Categories",
    "Olive,,Outlooker,Dr.,,olive.outlooker@example.com,,801-555-8177,,Contoso Labs,Engineer,1 Main St,Salt Lake City,UT,84101,"
        + "United States,5/17/1980,,Work;Friends",
    "Bad,,Row,,,not-an-email,,,,,,,,,,,,,",
    "Gina,,Googler,,,gina.googler@example.com,,,(801) 555-8123,,,,,,,,,Updated from Outlook,Friends",
].join("\r\n")

feature("an Outlook CSV: a bad row is reported and the rest imported, a match updated", {
    when() {
        at(9)
        return as("cbk.avery", () => {
            const parsed = call("mantle.party.ContactImportServices.parse#ContactFile", { fileText: outlookCsv })
            const preview = call("mantle.party.ContactImportServices.preview#Contacts", { fileText: outlookCsv, duplicatePolicy: "update" })
            const imported = call("mantle.party.ContactImportServices.import#Contacts", { fileText: outlookCsv, duplicatePolicy: "update",
                    groupNames: "Imported" })
            oliveId = imported.resultList.find((row) => row.rowNumber === 1).partyId
            const olive = ec.entity.find("mantle.party.PartyDetail").condition("partyId", oliveId).one()
            const olivePhone = ec.entity.find("mantle.party.contact.PartyContactMechTelecomNumber").condition("partyId", oliveId).one()
            const oliveAddress = ec.entity.find("mantle.party.contact.PartyContactMechPostalAddress").condition("partyId", oliveId).one()
            const ginaPhones = Array.from(ec.entity.find("mantle.party.contact.PartyContactMechTelecomNumber").condition("partyId", ginaId)
                    .orderBy("contactNumber").list()).map((tn) => `${tn.contactNumber}:${tn.contactMechPurposeId}`)
            const gina = ec.entity.find(PARTY).condition("partyId", ginaId).one()
            const badRows = ec.entity.find("mantle.party.PartyDetail").condition("firstName", "Bad").condition("lastName", "Row").count()
            const oliveGroups = members(defaultBookId, { text: "outlooker" }).contactList[0].groupList.map((group) => group.groupName).sort()
            return { parsed, preview, imported, olive, olivePhone, oliveAddress, ginaPhones, gina, badRows, oliveGroups }
        })
    },
    then({ parsed, preview, imported, olive, olivePhone, oliveAddress, ginaPhones, gina, badRows, oliveGroups }) {
        parsed.presetId == "outlook"
        parsed.columnMapping["E-mail Address"] == "email1:EmailPrimary"
        parsed.columnMapping["Business City"] == "address1.city:PostalWork"
        parsed.columnMapping["Title"] == "prefix"
        preview.rowList.map((row) => row.action) == ["create", "create", "update"]
        preview.rowList[1].problems.some((problem) => problem.includes("not-an-email"))
        preview.rowList[2].matchedPartyId == ginaId
        imported.createdCount == 1
        imported.updatedCount == 1
        imported.failedCount == 1
        imported.failureList[0].rowNumber == 2
        imported.failureList[0].values["First Name"] == "Bad"
        imported.failureList[0].error != ""
        badRows == 0
        olive.privateOwnerUserId == averyUserId
        olive.personalTitle == "Dr."
        birthDayOf(olive.partyId) == "1980-05-17"
        olivePhone.contactMechPurposeId == "PhoneMobile"
        olivePhone.areaCode == "801"
        oliveAddress.contactMechPurposeId == "PostalWork"
        oliveAddress.stateProvinceGeoId == "USA_UT"
        oliveGroups == ["Friends", "Imported", "Work"]
        ginaPhones == ["555-8123:PhoneWork", "555-8142:PhoneMobile"]
        // a filled field is not overwritten
        gina.comments == "Met at the fair, 2024"
    },
})

feature("the duplicate policies on a generic CSV: skip and create", {
    when() {
        at(10)
        const csv = "Full Name,E-mail,Cell\nGina Googler,GINA.GOOGLER@example.com,\nNew Person,new.person@example.com,8015558188\n"
            + "O. Outlooker,,(801) 555-8177\nOther Person,,801.555.8177\n"
        return as("cbk.avery", () => {
            const parsed = call("mantle.party.ContactImportServices.parse#ContactFile", { fileText: csv })
            const preview = call("mantle.party.ContactImportServices.preview#Contacts", { fileText: csv })
            const skipped = call("mantle.party.ContactImportServices.import#Contacts", { fileText: csv, duplicatePolicy: "skip" })
            at(11)
            const created = call("mantle.party.ContactImportServices.import#Contacts", { fileText: csv, duplicatePolicy: "create" })
            const ginas = ec.entity.find("mantle.party.PartyDetail").condition("firstName", "Gina").condition("lastName", "Googler")
                    .condition("privateOwnerUserId", averyUserId).count()
            return { parsed, preview, skipped, created, ginas }
        })
    },
    then({ parsed, preview, skipped, created, ginas }) {
        parsed.presetId == "generic"
        preview.rowList.map((row) => `${row.action}:${row.matchReason}`) == ["skip:email", "create:null", "skip:phone", "create:null"]
        preview.rowList[2].matchedPartyId == oliveId
        parsed.columnMapping["Full Name"] == "fullName"
        parsed.columnMapping["E-mail"] == "email1"
        parsed.columnMapping["Cell"] == "phone2:PhoneMobile"
        skipped.skippedCount == 2
        skipped.createdCount == 2
        skipped.resultList[0].matchedPartyId == ginaId
        skipped.resultList[2].matchedPartyId == oliveId
        created.createdCount == 4
        created.skippedCount == 0
        ginas == 2
    },
})

// a contact file's bytes in a character set: Windows-1252 (as Outlook writes), UTF-16 with either byte order mark, UTF-16
// chosen for a file without one (little-endian, as Windows writes), and UTF-8 with its byte order mark
const charsetText = "Full Name,E-mail\r\nZoë “Zed” Ångström,zoe.charset@example.com\r\n"
const cp1252Bytes = (text) => Array.from(text).map((ch) => ({ "“": 0x93, "”": 0x94, "€": 0x80, "–": 0x96 })[ch] ?? ch.charCodeAt(0))
const utf16Bytes = (text, little) => Array.from(text).flatMap((ch) => {
    const code = ch.charCodeAt(0)
    return little ? [code & 0xFF, code >> 8] : [code >> 8, code & 0xFF]
})
const utf8Bytes = (text) => Array.from(unescape(encodeURIComponent(text))).map((ch) => ch.charCodeAt(0))

feature("a contact file in its character set: Windows-1252, UTF-16 by its byte order mark whatever was chosen, UTF-16 without one little-endian", {
    when() {
        const files = { cp1252: [cp1252Bytes(charsetText), "WINDOWS-1252"], utf16le: [[0xFF, 0xFE].concat(utf16Bytes(charsetText, true)), "UTF-8"],
            utf16be: [[0xFE, 0xFF].concat(utf16Bytes(charsetText, false)), "WINDOWS-1252"], utf16plain: [utf16Bytes(charsetText, true), "UTF-16"],
            utf8bom: [[0xEF, 0xBB, 0xBF].concat(utf8Bytes(charsetText)), "UTF-8"] }
        const out = {}
        for (const [name, [bytes, characterSet]] of Object.entries(files)) {
            const fileLocation = `dbresource://mr-mantle-test/ContactBooks/${name}.csv`
            ec.resource.getLocationReference(fileLocation).putBytes(new Uint8Array(bytes))
            const read = call("mantle.party.ContactImportServices.read#ContactFileText", { fileLocation, characterSet })
            const parsed = call("mantle.party.ContactImportServices.parse#ContactFile", { fileLocation, fileName: `${name}.csv`, characterSet })
            out[name] = { text: read.text, used: read.characterSetUsed, name: parsed.sampleRowList[0]["Full Name"], rowCount: parsed.rowCount }
        }
        out.missing = call("mantle.party.ContactImportServices.read#ContactFileText", { fileLocation: "dbresource://mr-mantle-test/ContactBooks/none.csv" })
        out.upload = call("mantle.party.ContactImportServices.read#ContactFileText", { contactFile: uploadedFile("upload.csv", charsetText, "text/csv") })
        return out
    },
    then({ cp1252, utf16le, utf16be, utf16plain, utf8bom, missing, upload }) {
        cp1252.text == charsetText
        cp1252.used == "WINDOWS-1252"
        cp1252.name == "Zoë “Zed” Ångström"
        cp1252.rowCount == 1
        utf16le.text == charsetText
        utf16le.used == "UTF-16"
        utf16le.name == "Zoë “Zed” Ångström"
        utf16be.text == charsetText
        utf16be.used == "UTF-16"
        utf16plain.text == charsetText
        utf16plain.used == "UTF-16LE"
        utf8bom.text == charsetText
        utf8bom.name == "Zoë “Zed” Ångström"
        missing.text == null
        upload.text == charsetText
        upload.characterSetUsed == "UTF-8"
    },
})

// a vCard 3.0 card with TYPE parameters, a PREF type and a folded NOTE; a 4.0 card with PREF values and Apple's item
// labels (a standard one and a custom one); and a 4.0 card of a contact already there (Olive, by email)
const vcf = [
    "BEGIN:VCARD", "VERSION:3.0", "N:Cardholder;Vera;Q.;Ms.;", "FN:Ms. Vera Q. Cardholder", "ORG:Cardholder Studio;Design", "TITLE:Art Director",
    "EMAIL;TYPE=INTERNET,WORK:vera@cardholder-studio.example.com", "EMAIL;TYPE=INTERNET,HOME,PREF:vera.cardholder@example.com",
    "TEL;TYPE=CELL,VOICE:+1 801 555 8201", "TEL;TYPE=WORK,FAX:(801) 555-8202", "ADR;TYPE=HOME:;;42 Juniper Lane;Ogden;UT;84401;United States",
    "BDAY:1990-02-03", "NOTE:Met at the print expo\\, prefers email over phone calls on weekday", " s and evenings",
    "CATEGORIES:Clients,Designers", "END:VCARD",
    "BEGIN:VCARD", "VERSION:4.0", "UID:urn:uuid:5f0c2b1e-8d3a-4e6f-9b7c-1a2d3e4f5a6b", "FN:Wade Cardholder", "N:Cardholder;Wade;;;",
    "EMAIL;TYPE=work;PREF=2:wade@cardholder-studio.example.com", "EMAIL;TYPE=home;PREF=1:wade.cardholder@example.com",
    "item1.TEL:+1-801-555-8203", "item1.X-ABLabel:_$!<Mobile>!$_", "item2.TEL;VALUE=uri:tel:+1-801-555-8204", "item2.X-ABLabel:Studio",
    "item3.ADR:;;9 Canyon Rd;Park City;UT;84060;USA", "item3.X-ABLabel:_$!<Work>!$_", "CATEGORIES:Designers", "END:VCARD",
    "BEGIN:VCARD", "VERSION:4.0", "FN:Olive Outlooker", "N:Outlooker;Olive;;;", "EMAIL;PREF=1:olive.outlooker@example.com",
    "EMAIL;TYPE=work:olive@contoso-labs.example.com", "END:VCARD",
].join("\r\n") + "\r\n"
let cardsBookId

feature("a vCard file: 3.0 and 4.0 cards previewed and imported into a book as personal contacts, a known one updated, and the book's vCard export reads back", {
    when() {
        at(11.5)
        return as("cbk.avery", () => {
            cardsBookId = call("mantle.party.ContactBookServices.create#ContactBook", { contactBookName: "Cards" }).contactBookId
            // as an upload, as a screen sends it (the Apple labels have a < that a text parameter refuses)
            const file = () => uploadedFile("cards.vcf", vcf, "text/vcard")
            const parsed = call("mantle.party.ContactImportServices.parse#ContactFile", { contactFile: file() })
            const preview = call("mantle.party.ContactImportServices.preview#Contacts", { contactFile: file(), duplicatePolicy: "update" })
            const imported = call("mantle.party.ContactImportServices.import#Contacts", { contactFile: file(), contactBookId: cardsBookId,
                    duplicatePolicy: "update" })
            const idOf = (rowNumber) => imported.resultList.find((row) => row.rowNumber === rowNumber).partyId
            const [veraId, wadeId] = [idOf(1), idOf(2)]
            const person = (partyId) => ec.entity.find("mantle.party.PartyDetail").condition("partyId", partyId).one()
            const emails = (partyId) => Array.from(ec.entity.find("mantle.party.contact.PartyContactMechInfo").condition("partyId", partyId)
                    .condition("contactMechTypeEnumId", "CmtEmailAddress").list()).map((row) => `${row.infoString}:${row.contactMechPurposeId}`).sort()
            const phones = (partyId) => Array.from(ec.entity.find("mantle.party.contact.PartyContactMechTelecomNumber").condition("partyId", partyId)
                    .list()).map((tn) => `${tn.countryCode}-${tn.areaCode}-${tn.contactNumber}:${tn.contactMechPurposeId}`).sort()
            const address = (partyId) => ec.entity.find("mantle.party.contact.PartyContactMechPostalAddress").condition("partyId", partyId).one()
            const veraOrg = ec.entity.find("mantle.party.PartyRelationship").condition("fromPartyId", veraId).condition("relationshipTypeEnumId", "PrtContact").one()
            const listed = members(cardsBookId).contactList
            const groups = Array.from(ec.entity.find("mantle.party.contact.ContactBookGroup").condition("contactBookId", cardsBookId)
                    .orderBy("groupName").list()).map((group) => group.groupName)
            const result = { parsed, preview, imported, veraId, wadeId, vera: person(veraId), wade: person(wadeId), veraEmails: emails(veraId),
                wadeEmails: emails(wadeId), oliveEmails: emails(oliveId), veraPhones: phones(veraId), wadePhones: phones(wadeId),
                veraAddress: address(veraId), wadeAddress: address(wadeId), veraOrg, veraOrgName: person(veraOrg?.toPartyId)?.organizationName,
                listed, groups }
            // the book as vCard 4.0, read back by the tool, and an import preview of it finds every contact again
            result.exported = call("mantle.party.ContactImportServices.export#Contacts", { contactBookId: cardsBookId, format: "vcard" })
            result.cards = Array.from(ec.factory.getTool("VCard").parse(result.exported.fileText))
            result.again = call("mantle.party.ContactImportServices.preview#Contacts", { contactFile: uploadedFile("Cards.vcf", result.exported.fileText,
                    "text/vcard") })
            return result
        })
    },
    then({ parsed, preview, imported, veraId, wadeId, vera, wade, veraEmails, wadeEmails, oliveEmails, veraPhones, wadePhones, veraAddress,
            wadeAddress, veraOrg, veraOrgName, listed, groups, exported, cards, again }) {
        parsed.fileKind == "vcard"
        parsed.presetId == "vcard"
        parsed.rowCount == 3
        parsed.columnMapping["email1.label"] == "email1.label"
        parsed.columnMapping["address1.city"] == "address1.city"
        parsed.sampleRowList[0]["email2.label"] == "* Home"
        parsed.sampleRowList[1]["phone1.label"] == "Mobile"
        parsed.sampleRowList[1]["phone2.label"] == "Studio"
        preview.rowList.map((row) => `${row.action}:${row.matchReason}`) == ["create:null", "create:null", "update:email"]
        preview.rowList[2].matchedPartyId == oliveId
        imported.contactBookId == cardsBookId
        imported.createdCount == 2
        imported.updatedCount == 1
        imported.failedCount == 0
        imported.resultList[2].partyId == oliveId
        // names, with the folded NOTE joined
        ;[vera.firstName, vera.middleName, vera.lastName, vera.personalTitle] == ["Vera", "Q.", "Cardholder", "Ms."]
        vera.privateOwnerUserId == averyUserId
        birthDayOf(veraId) == "1990-02-03"
        vera.comments == "Met at the print expo, prefers email over phone calls on weekdays and evenings"
        ;[wade.firstName, wade.lastName, wade.privateOwnerUserId] == ["Wade", "Cardholder", averyUserId]
        // the preferred email is the primary one: TYPE=PREF in 3.0, PREF=1 in 4.0
        veraEmails == ["vera.cardholder@example.com:EmailPrimary", "vera@cardholder-studio.example.com:EmailOther"]
        wadeEmails == ["wade.cardholder@example.com:EmailPrimary", "wade@cardholder-studio.example.com:EmailOther"]
        // the duplicate policy update adds Olive's new work address
        oliveEmails == ["olive.outlooker@example.com:EmailPrimary", "olive@contoso-labs.example.com:EmailOther"]
        veraPhones == ["1-801-555-8201:PhoneMobile", "1-801-555-8202:PhoneFax"]
        // Apple's _$!<Mobile>!$_ is Mobile; its custom label Studio is another phone
        wadePhones == ["1-801-555-8203:PhoneMobile", "1-801-555-8204:Other"]
        veraAddress.address1 == "42 Juniper Lane"
        veraAddress.city == "Ogden"
        veraAddress.postalCode == "84401"
        veraAddress.stateProvinceGeoId == "USA_UT"
        veraAddress.countryGeoId == "USA"
        veraAddress.contactMechPurposeId == "PostalHome"
        wadeAddress.city == "Park City"
        wadeAddress.contactMechPurposeId == "PostalWork"
        veraOrgName == "Cardholder Studio"
        veraOrg.relationshipName == "Art Director, Design"
        // the cards' CATEGORIES are groups of the book
        groups == ["Clients", "Designers"]
        listed.length == 3
        listed.find((contact) => contact.partyId === veraId).groupList.map((group) => group.groupName).sort() == ["Clients", "Designers"]
        listed.find((contact) => contact.partyId === wadeId).groupList.map((group) => group.groupName) == ["Designers"]
        listed.find((contact) => contact.partyId === oliveId).groupList.length == 0
        exported.contentType == "text/vcard"
        exported.fileName == "Cards.vcf"
        exported.exportedCount == 3
        exported.fileText.startsWith("BEGIN:VCARD\r\nVERSION:4.0\r\n")
        cards.length == 3
        cards.find((card) => card.firstName === "Vera").lastName == "Cardholder"
        cards.find((card) => card.firstName === "Vera").email1 == "vera.cardholder@example.com"
        cards.find((card) => card.firstName === "Vera").email2 == "vera@cardholder-studio.example.com"
        cards.find((card) => card.firstName === "Vera")["address1.city"] == "Ogden"
        cards.find((card) => card.firstName === "Vera").birthday == "1990-02-03"
        cards.find((card) => card.firstName === "Vera").notes == "Met at the print expo, prefers email over phone calls on weekdays and evenings"
        cards.find((card) => card.firstName === "Vera").groups.split(", ").sort() == ["Clients", "Designers"]
        cards.find((card) => card.firstName === "Wade").email1 == "wade.cardholder@example.com"
        again.rowList.map((row) => `${row.action}:${row.matchReason}`) == ["skip:email", "skip:email", "skip:email"]
        again.rowList.map((row) => row.matchedPartyId).sort() == [veraId, wadeId, oliveId].sort()
    },
})

feature("export a book as Google Contacts CSV and as vCard 4.0; another user cannot", {
    when() {
        return as("cbk.avery", () => {
            const csv = call("mantle.party.ContactImportServices.export#Contacts", { contactBookId: defaultBookId })
            const friends = call("mantle.party.ContactImportServices.export#Contacts", { contactBookId: defaultBookId, contactBookGroupId: friendsGroupId })
            const vcard = call("mantle.party.ContactImportServices.export#Contacts", { partyIdList: [ginaId], format: "vcard" })
            const blake = as("cbk.blake", () => errorOf("mantle.party.ContactImportServices.export#Contacts", { contactBookId: defaultBookId }))
            const blakeParties = as("cbk.blake", () => call("mantle.party.ContactImportServices.export#Contacts", { partyIdList: [ginaId] }).exportedCount)
            // the export reads back with the Google preset
            const reread = call("mantle.party.ContactImportServices.parse#ContactFile", { fileText: csv.fileText, sampleSize: 50 })
            return { csv, friends, vcard, blake, blakeParties, reread }
        })
    },
    then({ csv, friends, vcard, blake, blakeParties, reread }) {
        csv.contentType == "text/csv"
        csv.fileName == "My-Contacts.csv"
        csv.fileText.startsWith("First Name,Middle Name,Last Name,Name Prefix,Name Suffix,Nickname,Organization Name,Organization Title,Birthday,Notes,Labels,E-mail 1 - Label,E-mail 1 - Value")
        csv.fileText.includes("gina.googler@example.com")
        csv.fileText.includes("* myContacts ::: * starred ::: Friends")
        csv.fileText.includes("\"Met at the fair, 2024\"")
        csv.exportedCount >= 5
        friends.exportedCount == 2
        reread.presetId == "google"
        reread.rowCount == csv.exportedCount
        vcard.contentType == "text/vcard"
        vcard.exportedCount == 1
        vcard.fileText.startsWith("BEGIN:VCARD\r\nVERSION:4.0\r\n")
        vcard.fileText.includes("FN:Gina Googler")
        vcard.fileText.includes("N:Googler;Gina;;;")
        vcard.fileText.includes("EMAIL;TYPE=home;PREF=1:gina.googler@example.com")
        vcard.fileText.includes("BDAY:19850412")
        vcard.fileText.includes("NOTE:Met at the fair\\, 2024")
        vcard.fileText.includes("ORG:Googler Widgets")
        blake.includes("not found")
        blakeParties == 0
    },
})

// the export target contactBookVCard (org.moqui.admin.DataTransferServices; mr-boss impl-admin P16): its services check the
// caller's own permission on the book, whatever grant the dispatch runs under
feature("the export target of a book: the caller's own books, the field groups asked for and no other; another user's book refused", {
    when() {
        const X = "mantle.party.ContactImportServices."
        const out = as("cbk.avery", () => ({
            scopes: call(X + "find#ContactExportScopes", { targetId: "contactBookVCard" }).scopeList,
            count: call(X + "export#ContactBookTransfer", { targetId: "contactBookVCard", scopeKey: defaultBookId, fieldList: ["name"], countOnly: true }),
            names: call(X + "export#ContactBookTransfer", { targetId: "contactBookVCard", scopeKey: defaultBookId, fieldList: ["name", "emails"] }),
            all: call(X + "export#ContactBookTransfer", { targetId: "contactBookVCard", scopeKey: defaultBookId,
                fieldList: ["name", "organization", "emails", "phones", "addresses", "websites", "groups", "birthday", "notes"] }),
            favorites: call(X + "export#ContactBookTransfer", { targetId: "contactBookVCard", scopeKey: defaultBookId, fieldList: ["name"],
                selection: { favoritesOnly: "Y" }, countOnly: true }),
            past: call(X + "export#ContactBookTransfer", { targetId: "contactBookVCard", scopeKey: defaultBookId, fieldList: ["name"], maxRows: 1 }),
        }))
        out.blakeScopes = as("cbk.blake", () => call(X + "find#ContactExportScopes", { targetId: "contactBookVCard" }).scopeList)
        out.blake = as("cbk.blake", () => errorOf(X + "export#ContactBookTransfer", { targetId: "contactBookVCard", scopeKey: defaultBookId, fieldList: ["name"] }))
        out.registered = ec.entity.find("moqui.server.TransferTarget").condition("transferTargetId", "contactBookVCard").one()?.exportService
        return out
    },
    then({ scopes, count, names, all, favorites, past, blakeScopes, blake, registered }) {
        registered == "mantle.party.ContactImportServices.export#ContactBookTransfer"
        scopes.some((scope) => scope.scopeKey === defaultBookId && scope.title === "My Contacts (personal)")
        !blakeScopes.some((scope) => scope.scopeKey === defaultBookId)
        blake.includes("not found")
        count.rowCount >= 5
        count.fileText == null
        favorites.rowCount < count.rowCount
        // past the bound the count alone: the caller refuses it whole
        past.rowCount == count.rowCount
        past.fileText == null
        // only the groups asked for are written beside the name
        names.contentType == "text/vcard"
        names.rowCount == count.rowCount
        names.fileText.includes("FN:Gina Googler")
        names.fileText.includes("gina.googler@example.com")
        !names.fileText.includes("BDAY:")
        !names.fileText.includes("NOTE:")
        !names.fileText.includes("ORG:")
        !names.fileText.includes("TEL")
        all.fileText.includes("BDAY:19850412")
        all.fileText.includes("NOTE:Met at the fair\\, 2024")
        all.fileText.includes("ORG:Googler Widgets")
    },
})

feature("deleting a personal book moves its only-here personal contacts to the default book", {
    when() {
        at(12)
        return as("cbk.avery", () => {
            const out = call("mantle.party.ContactBookServices.delete#ContactBook", { contactBookId: familyBookId })
            return { out, book: ec.entity.find("mantle.party.contact.ContactBook").condition("contactBookId", familyBookId).one(),
                inDefault: currentCount("mantle.party.contact.ContactBookParty", { contactBookId: defaultBookId, partyId: grandmaId }),
                rows: countOf("mantle.party.contact.ContactBookParty", { contactBookId: familyBookId }) }
        })
    },
    then({ out, book, inDefault, rows }) {
        out.movedPartyIdList == [grandmaId]
        book == null
        inDefault == 1
        rows == 0
    },
})

feature("merge#Parties moves the work, request, message, list, book and link rows, keeping the to party's on a key collision", {
    when() {
        at(13)
        const toId = call("mantle.party.PartyServices.create#Person", { firstName: "Mergeto", lastName: "Bookkeeper" }).partyId
        const fromId = call("mantle.party.PartyServices.create#Person", { firstName: "Mergefrom", lastName: "Bookkeeper" }).partyId
        const now = ec.user.nowTimestamp
        call("mantle.work.TaskServices.create#Task", { workEffortId: "CBK-T1", workEffortName: "Merge task", assignToPartyId: fromId })
        call("create#mantle.request.Request", { requestId: "CBK-R1", requestName: "Merge request", requestTypeEnumId: "RqtSupport", statusId: "ReqSubmitted", requestDate: now })
        call("create#mantle.request.RequestParty", { requestId: "CBK-R1", partyId: fromId, roleTypeId: "Reporter", fromDate: now })
        call("create#mantle.party.communication.CommunicationEvent", { communicationEventId: "CBK-C1", communicationEventTypeId: "Message",
                statusId: "CeSent", fromPartyId: "EX_JOHN_DOE", toPartyId: "ORG_ZIZI_RETAIL", subject: "Merge message", entryDate: now })
        // the same message row on both parties: the to party's stays
        call("create#mantle.party.communication.CommunicationEventParty", { communicationEventId: "CBK-C1", partyId: fromId, roleTypeId: "Watcher", statusId: "CepClosed" })
        call("create#mantle.party.communication.CommunicationEventParty", { communicationEventId: "CBK-C1", partyId: toId, roleTypeId: "Watcher" })
        call("create#mantle.marketing.contact.ContactList", { contactListId: "CBK_LIST", contactListName: "Merge list" })
        call("create#mantle.marketing.contact.ContactListParty", { contactListId: "CBK_LIST", partyId: fromId, fromDate: now })
        // both in the team book (the from party a favorite), only the from party in its group
        call("create#mantle.party.contact.ContactBookParty", { contactBookId: teamBookId, partyId: toId, fromDate: now })
        const movedMember = call("create#mantle.party.contact.ContactBookParty", { contactBookId: teamBookId, partyId: fromId,
            fromDate: now, isFavorite: "Y", davUid: "former-card" }).contactBookPartyId
        const groupId = call("create#mantle.party.contact.ContactBookGroup", { contactBookId: teamBookId, groupName: "Merge group" }).contactBookGroupId
        call("create#mantle.party.contact.ContactBookGroupParty", { contactBookGroupId: groupId, partyId: fromId, fromDate: now })
        // the generic links and a follower of the from party's record
        call("create#mantle.party.communication.CommunicationEventRecord", { communicationEventId: "CBK-C1", recordEntityName: PARTY, recordId: fromId })
        call("create#mantle.work.effort.WorkEffortRecord", { workEffortId: "CBK-T1", recordEntityName: PARTY, recordId: fromId })
        call("create#mantle.record.RecordFollower", { recordEntityName: PARTY, recordId: fromId, userId: averyUserId })
        call("create#mantle.record.RecordFollower", { recordEntityName: PARTY, recordId: toId, userId: averyUserId, notifyChanges: "Y" })

        call("mantle.party.DuplicateServices.merge#Parties", { toPartyId: toId, fromPartyId: fromId })
        const left = {}
        for (const [entityName, fields] of [["mantle.work.effort.WorkEffortParty", { partyId: fromId }], ["mantle.request.RequestParty", { partyId: fromId }],
            ["mantle.party.communication.CommunicationEventParty", { partyId: fromId }], ["mantle.marketing.contact.ContactListParty", { partyId: fromId }],
            ["mantle.party.contact.ContactBookParty", { partyId: fromId }], ["mantle.party.contact.ContactBookGroupParty", { partyId: fromId }],
            ["mantle.party.communication.CommunicationEventRecord", { recordEntityName: PARTY, recordId: fromId }],
            ["mantle.work.effort.WorkEffortRecord", { recordEntityName: PARTY, recordId: fromId }],
            ["mantle.record.RecordFollower", { recordEntityName: PARTY, recordId: fromId }]]) {
            left[entityName.substring(entityName.lastIndexOf(".") + 1)] = countOf(entityName, fields)
        }
        const moved = {
            work: countOf("mantle.work.effort.WorkEffortParty", { workEffortId: "CBK-T1", partyId: toId }),
            request: countOf("mantle.request.RequestParty", { requestId: "CBK-R1", partyId: toId }),
            message: Array.from(ec.entity.find("mantle.party.communication.CommunicationEventParty").condition("communicationEventId", "CBK-C1")
                    .condition("partyId", toId).list()).map((row) => row.statusId ?? null),
            list: countOf("mantle.marketing.contact.ContactListParty", { contactListId: "CBK_LIST", partyId: toId }),
            book: Array.from(ec.entity.find("mantle.party.contact.ContactBookParty").condition("contactBookId", teamBookId)
                    .condition("partyId", toId).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).list()).map((row) => row.isFavorite ?? null),
            former: ec.entity.find("mantle.party.contact.ContactBookParty").condition("contactBookPartyId", movedMember).one(),
            group: countOf("mantle.party.contact.ContactBookGroupParty", { contactBookGroupId: groupId, partyId: toId }),
            commRecord: countOf("mantle.party.communication.CommunicationEventRecord", { recordEntityName: PARTY, recordId: toId }),
            workRecord: countOf("mantle.work.effort.WorkEffortRecord", { recordEntityName: PARTY, recordId: toId }),
            follower: Array.from(ec.entity.find("mantle.record.RecordFollower").condition("recordEntityName", PARTY)
                    .condition("recordId", toId).list()).map((row) => row.notifyChanges),
        }
        return { left, moved }
    },
    then({ left, moved }) {
        left == { WorkEffortParty: 0, RequestParty: 0, CommunicationEventParty: 0, ContactListParty: 0, ContactBookParty: 0,
            ContactBookGroupParty: 0, CommunicationEventRecord: 0, WorkEffortRecord: 0, RecordFollower: 0 }
        moved.work == 1
        moved.request == 1
        moved.message == [null]
        moved.list == 1
        moved.book == ["Y"]
        moved.former.thruDate != null
        moved.former.davUid == "former-card"
        moved.group == 1
        moved.commRecord == 1
        moved.workRecord == 1
        moved.follower == ["Y"]
    },
})

feature("the shared book its only manager owns is listed and handed to a colleague of its organization; a personal book stays (impl-admin P6)", {
    when() {
        at(30)
        const C = "mantle.party.ContactBookServices."
        const out = as("cbk.avery", () => ({
            owned: call(C + "find#OwnedContactBooks", { userId: averyUserId }).resourceList.map((row) => row.resourceId),
            personal: errorOf(C + "transfer#ContactBookOwner", { contactBookId: defaultBookId, fromUserId: averyUserId, toUserId: blakeUserId }),
        }))
        out.peek = as("cbk.blake", () => errorOf(C + "find#OwnedContactBooks", { userId: averyUserId }))
        out.take = as("cbk.blake", () => errorOf(C + "transfer#ContactBookOwner", { contactBookId: teamBookId, fromUserId: averyUserId, toUserId: blakeUserId }))
        // two operators who hand over contact books, one of the book's organization and one of another
        call("create#moqui.security.UserGroup", { userGroupId: "CBK_OPERATORS", description: "Contact books operators" })
        call("create#moqui.security.UserGroupPermission", { userGroupId: "CBK_OPERATORS", userPermissionId: "CONTACT_BOOK_OWNER_CHANGE", fromDate: 0 })
        const elsewhere = call("mantle.party.PartyServices.create#Organization", { organizationName: "Bookkeeper Sister", roleTypeId: "OrgInternal" }).partyId
        const devon = call("mantle.party.PartyServices.create#Person", { firstName: "Devon", lastName: "Bookkeeper" }).partyId
        const devonUserId = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId: devon, emailAddress: "cbk.devon@example.com",
                username: "cbk.devon", newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" }).userId
        call("create#mantle.party.PartyRelationship", { relationshipTypeEnumId: "PrtEmployee", fromPartyId: devon, fromRoleTypeId: "Employee",
                toPartyId: elsewhere, toRoleTypeId: "OrgInternal", fromDate: effectiveTime - dayMillis })
        for (const userId of [caseyUserId, devonUserId])
            call("create#moqui.security.UserGroupMember", { userGroupId: "CBK_OPERATORS", userId, fromDate: effectiveTime - dayMillis })
        const listed = () => call(C + "find#OwnedContactBooks", { userId: averyUserId }).resourceList
                .map((row) => [row.resourceId, row.transferable, row.resourceName])
        // a department of the book's organization has a book too
        const department = call("mantle.party.PartyServices.create#Organization", { organizationName: "Bookkeeper Department", roleTypeId: "OrgDepartment" }).partyId
        const { partyRelationshipId } = call("create#mantle.party.PartyRelationship", { relationshipTypeEnumId: "PrtOrgRollup", fromPartyId: department,
                toPartyId: "ORG_ZIZI_RETAIL", fromDate: effectiveTime - dayMillis })
        const { contactBookId } = call("create#mantle.party.contact.ContactBook", { contactBookName: "Department Book", visibilityEnumId: "CbvShared",
                ownerPartyId: department, organizationPartyId: department })
        const { contactBookShareId } = call("create#mantle.party.contact.ContactBookShare", { contactBookId, userId: averyUserId,
                permissionEnumId: "CbpManage", fromDate: effectiveTime - dayMillis })
        try {
            out.colleague = as("cbk.casey", listed)
            out.outside = as("cbk.devon", () => ({ list: listed(), refused: errorOf(C + "transfer#ContactBookOwner",
                    { contactBookId: teamBookId, fromUserId: averyUserId, toUserId: blakeUserId }) }))
        } finally {
            // no department of the organization in the specs after this one
            call("delete#mantle.party.PartyRelationship", { partyRelationshipId })
        }
        call("update#mantle.party.contact.ContactBookShare", { contactBookShareId, thruDate: effectiveTime - dayMillis })
        out.handed = as("cbk.avery", () => call(C + "transfer#ContactBookOwner", { contactBookId: teamBookId, fromUserId: averyUserId,
                toUserId: blakeUserId, reason: "Leaving" }))
        out.shares = Array.from(ec.entity.find("mantle.party.contact.ContactBookShare").condition("contactBookId", teamBookId)
                .condition(ec.entity.conditionFactory.makeConditionDate("fromDate", "thruDate", null)).list())
                .map((share) => `${share.userId || share.userGroupId}:${share.permissionEnumId}`)
        return out
    },
    then({ owned, personal, peek, take, colleague, outside, handed, shares }) {
        owned == [teamBookId]
        colleague.map(([, transferable, name]) => [name, transferable]).sort() == [["Department Book", true], ["Team Book", true]]
        outside.list.length == 2 && outside.list.every(([, transferable, name]) => !transferable && name == "Contact book of another organization")
        outside.refused.includes("ORGANIZATION_DENIED")
        personal.includes("is personal")
        peek.includes("CONTACT_BOOK_OWNER_CHANGE") && take.includes("CONTACT_BOOK_OWNER_CHANGE")
        handed.transferred == true
        shares.includes(`${blakeUserId}:CbpManage`) && !shares.some((share) => share.startsWith(averyUserId + ":"))
    },
})

feature("merge#Parties keeps either party's withdrawals and refuses an active enrollment, registration or waiting recipient (impl-marketing P19, F82)", {
    when() {
        at(40)
        const P = "mantle.party.PartyServices."
        const toId = call(P + "create#Person", { firstName: "Keptmkt", lastName: "Merge" }).partyId
        const fromId = call(P + "create#Person", { firstName: "Gonemkt", lastName: "Merge" }).partyId
        // one address on both parties, as two contact mechanisms (the merge attaches no duplicate, so the kept party's is the one)
        const email = (partyId) => {
            const contactMechId = call("create#mantle.party.contact.ContactMech", { contactMechTypeEnumId: "CmtEmailAddress",
                    infoString: partyId === toId ? "kept.merge@example.com" : "Kept.Merge@example.com" }).contactMechId
            call("create#mantle.party.contact.PartyContactMech", { partyId, contactMechId, contactMechPurposeId: "EmailPrimary", fromDate: ec.user.nowTimestamp })
            return contactMechId
        }
        const toMech = email(toId)
        const fromMech = email(fromId)
        const consent = (partyId, statusId, values) => call("mantle.party.ConsentServices.record#PartyConsent", Object.assign({ partyId,
                purposeEnumId: "PcpMarketingEmail", statusId, sourceEnumId: "PcsStaff" }, values))
        // the list: the merged party unsubscribed, the kept party accepted later; a second list the kept party is not on
        call("create#mantle.marketing.contact.ContactList", { contactListId: "CBK_MKT_LIST", contactListName: "Merge newsletter" })
        call("create#mantle.marketing.contact.ContactList", { contactListId: "CBK_MKT_LIST2", contactListName: "Merge offers" })
        at(41)
        call("create#mantle.marketing.contact.ContactListParty", { contactListId: "CBK_MKT_LIST", partyId: fromId, fromDate: ec.user.nowTimestamp,
                statusId: "CLPT_UNSUBSCRIBED" })
        call("create#mantle.marketing.contact.ContactListParty", { contactListId: "CBK_MKT_LIST2", partyId: fromId, fromDate: ec.user.nowTimestamp,
                statusId: "CLPT_ACCEPTED" })
        call("create#mantle.marketing.contact.ContactList", { contactListId: "CBK_MKT_LIST4", contactListName: "Later withdrawal" })
        call("create#mantle.marketing.contact.ContactListParty", { contactListId: "CBK_MKT_LIST4", partyId: toId, fromDate: ec.user.nowTimestamp,
                contactListPartyId: "CBK_MKT_KEPT", statusId: "CLPT_ACCEPTED" })
        // the merged party withdrew the address for Retail and tracking everywhere; the kept party granted both later
        consent(fromId, "PconWithdrawn", { contactMechId: fromMech, organizationPartyId: "ORG_ZIZI_RETAIL" })
        consent(fromId, "PconWithdrawn", { purposeEnumId: "PcpTracking" })
        // P19 review: the kept party withdrew SMS, the merged party granted it later (the kept party's withdrawal wins too)
        consent(toId, "PconWithdrawn", { purposeEnumId: "PcpSms" })
        // P19 review: both parties on a third list at one timestamp, the kept party's row since ended (the merged row is not dropped)
        call("create#mantle.marketing.contact.ContactList", { contactListId: "CBK_MKT_LIST3", contactListName: "Merge events" })
        call("create#mantle.marketing.contact.ContactListParty", { contactListId: "CBK_MKT_LIST3", partyId: fromId, fromDate: ec.user.nowTimestamp,
                statusId: "CLPT_UNSUBSCRIBED" })
        call("create#mantle.marketing.contact.ContactListParty", { contactListId: "CBK_MKT_LIST3", partyId: toId, fromDate: ec.user.nowTimestamp,
                thruDate: new Date(effectiveTime + 41 * minute + 1000), statusId: "CLPT_ACCEPTED" })
        call("create#mantle.marketing.segment.MarketSegment", { marketSegmentId: "CBK_MKT_SEG", description: "Merge segment" })
        call("create#mantle.marketing.segment.MarketSegmentParty", { marketSegmentId: "CBK_MKT_SEG", partyId: fromId, roleTypeId: "_NA_",
                marketSegmentPartyId: "CBK_MKT_EXCLUDE", fromDate: ec.user.nowTimestamp, thruDate: effectiveTime + 50 * minute, memberKindEnumId: "MspExclude" })
        call("create#mantle.marketing.segment.MarketSegmentParty", { marketSegmentId: "CBK_MKT_SEG", partyId: toId, roleTypeId: "_NA_",
                marketSegmentPartyId: "CBK_MKT_INCLUDE", fromDate: effectiveTime + 35 * minute, memberKindEnumId: "MspInclude" })
        at(42)
        call("create#mantle.marketing.contact.ContactListParty", { contactListId: "CBK_MKT_LIST4", partyId: fromId, fromDate: ec.user.nowTimestamp,
                contactListPartyId: "CBK_MKT_MOVED", statusId: "CLPT_UNSUBSCRIBED" })
        call("create#mantle.marketing.contact.ContactListParty", { contactListId: "CBK_MKT_LIST", partyId: toId, fromDate: ec.user.nowTimestamp,
                statusId: "CLPT_ACCEPTED" })
        consent(toId, "PconGranted", { contactMechId: toMech, organizationPartyId: "ORG_ZIZI_RETAIL" })
        consent(toId, "PconGranted", { purposeEnumId: "PcpTracking" })
        consent(fromId, "PconGranted", { purposeEnumId: "PcpSms" })
        // P19 review: a recipient waiting in a scheduled send
        call("create#mantle.marketing.campaign.CampaignSend", { campaignSendId: "CBK_MKT_SEND", statusId: "CsScheduled" })
        call("create#mantle.marketing.campaign.CampaignRecipient", { campaignRecipientId: "CBK_MKT_RCPT", campaignSendId: "CBK_MKT_SEND",
                partyId: fromId, statusId: "CrsSelected" })
        // an active enrollment, then a confirmed place on an occurrence still to come
        call("create#mantle.marketing.automation.MarketingAutomation", { marketingAutomationId: "CBK_MKT_AUTO", automationName: "Merge drip" })
        call("create#mantle.marketing.automation.AutomationEnrollment", { automationEnrollmentId: "CBK_MKT_ENR", marketingAutomationId: "CBK_MKT_AUTO",
                partyId: fromId, sourceKey: "staff:1", statusId: "AenActive" })
        call("create#mantle.work.registration.EventRegistrationOffer", { eventRegistrationOfferId: "CBK_MKT_OFFER",
                occurrenceStart: new Date(effectiveTime + dayMillis), occurrenceEnd: new Date(effectiveTime + dayMillis + 3600000) })
        call("create#mantle.work.registration.EventRegistration", { eventRegistrationId: "CBK_MKT_REG", eventRegistrationOfferId: "CBK_MKT_OFFER",
                attendeePartyId: fromId, statusId: "EvrConfirmed" })
        at(43)
        const merge = () => errorOf("mantle.party.DuplicateServices.merge#Parties", { toPartyId: toId, fromPartyId: fromId })
        const enrolled = merge()
        call("update#mantle.marketing.automation.AutomationEnrollment", { automationEnrollmentId: "CBK_MKT_ENR", statusId: "AenCompleted" })
        const registered = merge()
        // the occurrence is over: the place is history and moves
        call("update#mantle.work.registration.EventRegistrationOffer", { eventRegistrationOfferId: "CBK_MKT_OFFER",
                occurrenceStart: new Date(effectiveTime - dayMillis), occurrenceEnd: new Date(effectiveTime - dayMillis + 3600000) })
        const waiting = merge()
        call("update#mantle.marketing.campaign.CampaignSend", { campaignSendId: "CBK_MKT_SEND", statusId: "CsCancelled" })
        const merged = merge()
        const membershipRows = Array.from(ec.entity.find("mantle.marketing.contact.ContactListParty").condition("partyId", toId)
                .orderBy("contactListId").orderBy("fromDate").orderBy("thruDate").list())
        const atBoundary = membershipRows.filter(row => row.contactListId === "CBK_MKT_LIST4").map(row =>
                [row.contactListPartyId, (Number(row.fromDate) - effectiveTime) / minute, row.thruDate ? (Number(row.thruDate) - effectiveTime) / minute : null])
        const memberships = membershipRows.map((row) => `${row.contactListId}:${row.statusId}:${row.thruDate ? "ended" : "current"}`)
        const consents = Array.from(ec.entity.find("mantle.party.PartyConsent").condition("partyId", toId).orderBy("-consentDate")
                .orderBy("-partyConsentId").list())
        const states = ec.resource.script("component://mr-mantle/service/mantle/marketing/MarketingEligibility.js")
        return {
            enrolled, registered, waiting, merged, memberships, atBoundary,
            left: countOf("mantle.marketing.contact.ContactListParty", { partyId: fromId }) + countOf("mantle.party.PartyConsent", { partyId: fromId })
                + countOf("mantle.marketing.segment.MarketSegmentParty", { partyId: fromId }),
            kept: Array.from(ec.entity.find("mantle.party.PartyConsent").condition("partyId", toId).condition("sourceEnumId", "PcsMerge")
                    .orderBy("purposeEnumId").list()).map((row) => `${row.purposeEnumId}:${row.contactMechId === toMech ? "kept address" : row.contactMechId || "party"}`),
            emailWithdrawn: states.purposeState(consents, "PcpMarketingEmail", toMech, "ORG_ZIZI_RETAIL").withdrawn,
            trackingWithdrawn: states.purposeState(consents, "PcpTracking", toMech, "ORG_ZIZI_RETAIL").withdrawn,
            smsWithdrawn: states.purposeState(consents, "PcpSms", null, "ORG_ZIZI_RETAIL").withdrawn,
            segment: Array.from(ec.entity.find("mantle.marketing.segment.MarketSegmentParty").condition("marketSegmentId", "CBK_MKT_SEG")
                    .condition("partyId", toId).orderBy("fromDate").list()).map(row => [row.memberKindEnumId, row.marketSegmentPartyId,
                        (Number(row.fromDate) - effectiveTime) / minute, row.thruDate ? (Number(row.thruDate) - effectiveTime) / minute : null]),
            enrollment: ec.entity.find("mantle.marketing.automation.AutomationEnrollment").condition("automationEnrollmentId", "CBK_MKT_ENR").one().partyId == toId,
            registration: ec.entity.find("mantle.work.registration.EventRegistration").condition("eventRegistrationId", "CBK_MKT_REG").one().attendeePartyId == toId,
        }
    },
    then({ enrolled, registered, waiting, merged, memberships, atBoundary, left, kept, emailWithdrawn, trackingWithdrawn, smsWithdrawn, segment, enrollment,
            registration }) {
        enrolled.includes("ENROLLMENT_ACTIVE") && enrolled.includes("CBK_MKT_ENR")
        registered.includes("REGISTRATION_ACTIVE") && registered.includes("CBK_MKT_REG")
        waiting.includes("RECIPIENT_PENDING") && waiting.includes("CBK_MKT_SEND")
        merged == null
        // the kept party's newer acceptance takes the merged party's unsubscription; the merged row moves ended, as history; on the
        // third list the merged party's current unsubscription moves beside the kept party's ended row of the same timestamp
        memberships == ["CBK_MKT_LIST:CLPT_UNSUBSCRIBED:ended", "CBK_MKT_LIST:CLPT_UNSUBSCRIBED:current", "CBK_MKT_LIST2:CLPT_ACCEPTED:current",
                "CBK_MKT_LIST3:CLPT_ACCEPTED:ended", "CBK_MKT_LIST3:CLPT_UNSUBSCRIBED:current",
                "CBK_MKT_LIST4:CLPT_ACCEPTED:ended", "CBK_MKT_LIST4:CLPT_UNSUBSCRIBED:current"]
        atBoundary == [["CBK_MKT_KEPT", 41, 42], ["CBK_MKT_MOVED", 42, null]]
        left == 0
        kept == ["PcpMarketingEmail:kept address", "PcpSms:party", "PcpTracking:party"]
        emailWithdrawn && trackingWithdrawn && smsWithdrawn
        segment.length == 3
        segment[0] == ["MspInclude", "CBK_MKT_INCLUDE", 35, 41]
        segment[1] == ["MspExclude", "CBK_MKT_EXCLUDE", 41, 50]
        segment[2][1] != "CBK_MKT_INCLUDE"
        segment[2] == ["MspInclude", segment[2][1], 50, null]
        enrollment && registration
    },
})
