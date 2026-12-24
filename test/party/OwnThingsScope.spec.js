// What is a user's own under a grant with the organization filters: their contact books and the shared books open to them, with
// the groups, members and shares of those, the labels they put on internal messages, and the records they follow.
// Run: ./moq test mr-mantle --spec OwnThingsScope
const prefix = "OTS"
const orgA = prefix + "_ORG_A",
    orgB = prefix + "_ORG_B"
const artifact = "mantle.spec.OwnThingsScope"
const BOOKS = "mantle.party.ContactBookServices."
const RECORDS = "mantle.party.CommunicationServices."
const CONTACT = "mantle.party.contact."
const FOLLOWER = "mantle.record.RecordFollower"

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
function organization(partyId, name) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    make("mantle.party.Organization", {partyId, organizationName: name})
    make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
function user(kind, organizationPartyIds, permissions, grantGroupId) {
    const id = prefix + "_" + kind.toUpperCase()
    make("mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId: id, firstName: "Own things scope", lastName: kind})
    for (const toPartyId of organizationPartyIds)
        make("mantle.party.PartyRelationship", {fromPartyId: id, toPartyId, relationshipTypeEnumId: "PrtAgent",
            toRoleTypeId: "OrgInternal", fromDate: 0})
    make("moqui.security.UserGroup", {userGroupId: id, description: "Own things scope " + kind})
    for (const userPermissionId of permissions)
        make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: 0})
    make("moqui.security.UserAccount", {userId: id, username: id, partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394", passwordHashType: "SHA"})
    for (const userGroupId of [id, grantGroupId]) make("moqui.security.UserGroupMember", {userId: id, userGroupId, fromDate: 0})
    return id
}
function grant(groupId, authzTypeEnumId, organizationSetId) {
    make("moqui.security.UserGroup", {userGroupId: groupId, description: "Own things scope grant"})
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
const books = {}
// the books of the spec the user finds, by each entity a book is made of
function booksFound() {
    const bookIds = Object.values(books)
    const idsOf = (entity, field = "contactBookId", among = bookIds) =>
        Array.from(ec.entity.find(CONTACT + entity).condition(field, "in", among).selectField(field).distinct(true).orderBy(field).list())
            .map(row => row[field]).join()
    return [idsOf("ContactBook"), idsOf("ContactBookParty"), idsOf("ContactBookGroup"), idsOf("ContactBookShare"),
        idsOf("ContactBookGroupParty", "contactBookGroupId")]
}

spec({
    setupSpec() {
        system(() => {
            organization(orgA, "Own things scope A")
            organization(orgB, "Own things scope B")
            make("moqui.security.ArtifactGroup", {artifactGroupId: prefix + "_ARTIFACT", description: "Own things scope spec"})
            make("moqui.security.ArtifactGroupMember", {artifactGroupId: prefix + "_ARTIFACT", artifactName: artifact,
                artifactTypeEnumId: "AT_OTHER", nameIsPattern: "N", inheritAuthz: "Y"})
            grant(prefix + "_USER_GRANT", "AUTHZT_ALLOW", "MANTLE_USER_ORG")
            for (const [kind, orgs] of [["owner", [orgA]], ["shared", [orgA]], ["group", [orgA]], ["past", [orgA]], ["other", [orgB]]])
                users[kind] = user(kind, orgs, [], prefix + "_USER_GRANT")
            const now = Number(ec.user.nowTimestamp)
            const book = (key, values, shares) => {
                const contactBookId = prefix + "_" + key
                books[key] = contactBookId
                make(CONTACT + "ContactBook", {contactBookId, contactBookName: key, ...values})
                make(CONTACT + "ContactBookGroup", {contactBookGroupId: contactBookId, contactBookId, groupName: "Friends"})
                make(CONTACT + "ContactBookParty", {contactBookId, partyId: users.other, fromDate: 0})
                make(CONTACT + "ContactBookGroupParty", {contactBookGroupId: contactBookId, partyId: users.other})
                for (const share of shares) make(CONTACT + "ContactBookShare", {contactBookId, permissionEnumId: "CbpView", fromDate: 0, ...share})
            }
            book("B_SHARED", {visibilityEnumId: "CbvShared", organizationPartyId: orgA}, [
                {userId: users.shared}, {userGroupId: users.group}, {userId: users.past, thruDate: now - 60000}, {userId: users.other}
            ])
            book("A_OWN", {visibilityEnumId: "CbvPersonal", ownerUserId: users.owner, isDefault: "Y"}, [])
        })
    }
})

feature("a personal book is found by its user, a shared one by whom a current share opens it to in its organization", {
    when() {
        return Object.fromEntries(Object.keys(users).map(kind => [kind, as(users[kind], null, booksFound)]))
    },
    then({owner, shared, group, past, other}) {
        owner.every((ids, index) => ids == (index === 3 ? "" : "OTS_A_OWN"))
        shared.every(ids => ids == "OTS_B_SHARED")
        group.every(ids => ids == "OTS_B_SHARED")
        past.every(ids => ids == "")
        other.every(ids => ids == "")
    }
})

feature("a user makes a shared book, opens it to a colleague, leaves it to them, and they delete it", {
    when() {
        const made = as(users.owner, null, () => {
            const {contactBookId} = call(BOOKS + "create#ContactBook", {contactBookName: "Fair", visibilityEnumId: "CbvShared", ownerPartyId: orgA})
            const {addedCount} = call(BOOKS + "add#ContactBookParties", {contactBookId, partyId: users.shared})
            call(BOOKS + "share#ContactBook", {contactBookId, userId: users.shared, permissionEnumId: "CbpManage"})
            const {unsharedCount} = call(BOOKS + "unshare#ContactBook", {contactBookId, userId: users.owner})
            return {contactBookId, addedCount, unsharedCount, left: ec.entity.find(CONTACT + "ContactBook").condition({contactBookId}).count()}
        })
        const {contactBookId} = made
        const opened = as(users.shared, null, () => {
            const book = Array.from(call(BOOKS + "get#UserContactBooks", {}).contactBookList).find(row => row.contactBookId === contactBookId)
            call(BOOKS + "delete#ContactBook", {contactBookId})
            return {permission: book?.permissionEnumId, partyCount: book?.partyCount}
        })
        const kept = system(() => ["ContactBook", "ContactBookParty", "ContactBookShare"].map(name =>
            Number(ec.entity.find(CONTACT + name).condition({contactBookId}).count())).join())
        return {made, opened, kept}
    },
    then({made, opened, kept}) {
        made.addedCount == 1 && made.unsharedCount == 1 && made.left == 0
        opened.permission == "CbpManage" && opened.partyCount == 1
        kept == "0,0,0"
    }
})

feature("a follower's row is their own; the services add a colleague, list all followers and take one off", {
    when() {
        const record = {recordEntityName: "mantle.party.Party", recordId: orgA}
        return as(users.owner, null, () => {
            call(RECORDS + "follow#Record", record)
            call(RECORDS + "follow#Record", {...record, userId: users.shared})
            const own = Array.from(ec.entity.find(FOLLOWER).condition(record).list()).map(row => row.userId).join()
            const all = Array.from(call(RECORDS + "get#RecordFollowers", record).followerList).map(row => row.userId).sort().join()
            call(RECORDS + "unfollow#Record", {...record, userId: users.shared})
            return {own, all, left: Array.from(call(RECORDS + "get#RecordFollowers", record).followerList).map(row => row.userId).join()}
        })
    },
    then({own, all, left}) {
        own == users.owner
        all == [users.owner, users.shared].sort().join()
        left == users.owner
    }
})

feature("the labels of an internal message are found by who put them on", {
    when() {
        const communicationEventId = prefix + "_EVENT",
            entity = "mantle.party.communication.CommunicationEventPartyLabel"
        system(() => {
            make("mantle.party.communication.CommunicationEvent", {communicationEventId, fromPartyId: users.owner, subject: "Own things scope"})
            for (const kind of ["owner", "shared"]) {
                const id = prefix + "_LABEL_" + kind
                make("moqui.basic.email.EmailLabel", {emailLabelId: id, labelName: kind})
                make(entity, {communicationEventId, partyId: users[kind], emailLabelId: id})
            }
        })
        const found = kind => as(users[kind], null, () =>
            Array.from(ec.entity.find(entity).condition({communicationEventId}).list()).map(row => row.partyId).join())
        return {owner: found("owner"), shared: found("shared"), past: found("past")}
    },
    then({owner, shared, past}) {
        owner == users.owner
        shared == users.shared
        past == ""
    }
})
