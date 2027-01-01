// Sharing a library, a collection or one item of Media, and who sees it (mr-home plan/design-media.md §8; MediaAccessServices.xml). A library is shared by who
// manages it, a collection by its owner and who manages it, and an item, to be seen alone, by who contributes to its library. With whom: people of the
// household, a guest too, or all of it, also where a service asks with authorization disabled. To share with a guest, or as a guest, takes
// MEDIA_SHARE_OUTSIDE in the household. A share that changes ends and another starts, so that the rows say what was. Of an item each who contributes has
// their own, and who manages the library changes any. Nobody makes one for themselves. CC0 plus patent grant.
const {yes, unique, text, rowsIn, toMillis, nowMillis, enumText} = ec.resource.script(
    "component://framework/service/org/moqui/ScriptLib.js"
)
const {find, one, rows, denied, uncheckedCall, partyName} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
const {closed} = ec.resource.script("component://framework/service/org/moqui/impl/AccountMail.js")
const Access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const householdShares = ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdShares.js")
const media = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
const scope = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScope.js")
const lastDays = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLastDay.js")
const {VIEW, CONTRIBUTE, MANAGE, PERMISSIONS, levelOf, isOwnOf} = media
const SHARE = "mantle.media.MediaShare"
const ACCOUNT = "moqui.security.UserAccount"
const SHARED = "MediaShared"
const L = words => ec.l10n.localize(words)
const says = (words, values) => ec.resource.expand(words, "", values)
const now = () => ec.user.nowTimestamp
const missing = () => denied("RECORD_UNAVAILABLE", L("That is not available"))

// What may be shared: its entity and key, the level that shares it, the grant of a row, and whose it is
const KINDS = {
    library: {
        entity: "mantle.media.MediaLibrary",
        field: "mediaLibraryId",
        least: MANAGE,
        grant: (ask, row) => ask.library(row),
        name: row => row.libraryName,
        organizationOf: row => row.organizationPartyId
    },
    collection: {
        entity: "mantle.media.MediaCollection",
        field: "mediaCollectionId",
        least: MANAGE,
        grant: (ask, row) => ask.collection(row),
        name: row => row.collectionName,
        organizationOf: row => row.organizationPartyId
    },
    item: {
        entity: "mantle.media.MediaItem",
        field: "mediaItemId",
        least: CONTRIBUTE,
        grant: (ask, row) => ask.items([row]).get(row.mediaItemId),
        name: row => row.title,
        organizationOf: row => one("mantle.media.MediaLibrary", {mediaLibraryId: row.mediaLibraryId})?.organizationPartyId
    }
}
const kindOf = values => Object.keys(KINDS).find(kind => values[KINDS[kind].field]) || null
// The one thing that parameters or a share name, for who may share it; anybody else is told what they are told of one that is not there
function shareable(values, ask) {
    const kind = kindOf(values)
    const {entity, field, least, grant} = KINDS[kind] || {}
    const row = kind && ask ? find(entity, {[field]: values[field]}).one() : null
    if (!row || (grant(ask, row)?.level || 0) < least) missing()
    return {kind, row, id: row[field], field}
}

// ----- a guest -----
const kindIn = (organizationPartyId, userId) =>
    households.membershipOf(organizationPartyId, one(ACCOUNT, {userId})?.partyId)?.memberKindEnumId || null
const LIVES_THERE = ["HmkMember", "HmkChild"]
const livesIn = (organizationPartyId, userId) => LIVES_THERE.includes(kindIn(organizationPartyId, userId))
// The rule of a guest (design §8, 3): to share with one or as one, and to put one's own where one has it or as one, takes MEDIA_SHARE_OUTSIDE in the household, but for a
// child who shares at home what is their own (isTheirOwn) with a guest of a household that theirs trusts (MediaAccess.js isTrustedBy). What
// others had put into a collection a guest sees where these may share outside too, which MediaAccess.js says as it is read (hiddenBy), and contentOf says for a page
const mayShareOutside = home => Access.hasIn("MEDIA_SHARE_OUTSIDE", home)
// Whether a thing is the user's own: an album, or their personal library or an item of it
const isTheirOwn = (kind, row) =>
    isOwnOf(ec.user.userId, kind === "item" ? one(KINDS.library.entity, {mediaLibraryId: row.mediaLibraryId}) || {} : row)
// Why the user puts nothing of their own where others have it, in a sentence, or null. guestIds: the accounts of guests there; isOwn: what goes there is the user's own as
// far as it opens (MediaAccess.js hiddenBy), so that a child's word is enough for a guest of a household that theirs trusts; hasAny: whether anybody else has it
function whyNotSend(home, {guestIds, isOwn, hasAny}, ask) {
    const isFromOutside = !livesIn(home, ec.user.userId) && hasAny
    const hasGuest = guestIds.some(userId => !(isOwn && ask.maker(userId).isTrustedBy(ec.user.userId)))
    if ((!hasGuest && !isFromOutside) || mayShareOutside(home)) return null
    return L(
        hasGuest
            ? "A guest sees what is in it. An organizer of the household says who may share with a guest"
            : "You are a guest of the household. An organizer of it says who may share as a guest"
    )
}
// Asked as somebody puts into a collection what they may show others. What is not their own such a guest is not shown there, whoever's the collection is
function maySend(row, ask) {
    const home = row.organizationPartyId || ask.mode?.householdPartyId || null
    const {hasOthers, withHousehold, personList} = readersOf(row, ask)
    const hasAny = withHousehold || hasOthers || personList.length > 0
    const why = whyNotSend(home, {guestIds: guestsOf(row, ask), isOwn: true, hasAny}, ask)
    if (why) denied("PERMISSION_DENIED", why)
}
// The same of songs that come into albums that are shared: by the id of each album that the user may not add to, the sentence, with who may where somebody else who manages the
// library does
function keptAlbums(albumIds, ask) {
    const kept = new Map()
    for (const row of rowsIn(KINDS.item.entity, "mediaItemId", unique(albumIds.filter(Boolean)))) {
        const {mediaItemId, mediaLibraryId} = row
        const library = one(KINDS.library.entity, {mediaLibraryId})
        const {organizationPartyId, ownerUserId} = library
        const home = organizationPartyId || ask.mode?.householdPartyId || null
        const shares = currentShares({mediaItemId}).filter(
            share => ask.contributes(share.createdByUserId, library) && ![ec.user.userId, ownerUserId].includes(share.userId)
        )
        const guestIds = unique(shares.map(share => share.userId)).filter(userId => userId && (!home || !livesIn(home, userId)))
        const why = whyNotSend(home, {guestIds, isOwn: isTheirOwn("item", row), hasAny: shares.length > 0}, ask)
        if (!why) continue
        const managers = organizationPartyId ? managersOf(mediaLibraryId, organizationPartyId) : []
        const others = Access.heldIn(managers, "MEDIA_SHARE_OUTSIDE", home).filter(userId => userId !== ec.user.userId)
        const names = Array.from(namesOf(others).values()).join(", ")
        kept.set(
            mediaItemId,
            names
                ? says(L("A guest has the album, so who may share with guests says whether the song belongs there: ${names}"), {
                      names
                  })
                : why
        )
    }
    return kept
}
// What others see in a collection, of what the user sees of it: viewOf(userId), as that person has it by the collection, or with none as who lives in its household
// does: {itemCount, sharerCount: of how many a share of the user's gives files and places too, as those are of libraries that they contribute to, giverList, the
// others by whom something is there, hiddenList, by whom something stays hidden from the person, the user too, both {userId, name, memberKindEnumId, itemCount} with a child
// first, and hasOtherGivers and hasOtherHidden: somebody whom the user does not know}. filesOf(userId, makerId): sharerCount as the share of another maker gives it
function contentOf(row, ask) {
    // who manages a library sees what is in none of its folders any more, and nobody else does
    const lost = ask.lost(ask.libraryIds(MANAGE))
    const there = lost.length ? {_join: "or", _list: [{mediaSourceId: null}, {mediaSourceId: lost, _comp: "not-in"}]} : {}
    const groups = Array.from(
        find("mantle.media.MediaCollectionCount", {mediaCollectionId: row.mediaCollectionId})
            .condition(scope.condition("MediaItem", ask))
            .condition(households.conditionOf({removedDate: null, _list: [there]}))
            .selectField("mediaLibraryId,putByUserId,givenByUserId,itemCount")
            .list(),
        ({mediaLibraryId, putByUserId: addedByUserId, givenByUserId, itemCount}) => ({
            mediaLibraryId,
            addedByUserId,
            itemCount: Number(itemCount),
            giverId: ask.giverOf({addedByUserId, givenByUserId})
        })
    )
    const libraryIds = unique(groups.map(group => group.mediaLibraryId))
    const libraries = new Map(rowsIn(KINDS.library.entity, "mediaLibraryId", libraryIds).map(row => [row.mediaLibraryId, row]))
    const adds = (userId, {mediaLibraryId}) => ask.contributes(userId, libraries.get(mediaLibraryId))
    const shown = groups.filter(group => !libraries.get(group.mediaLibraryId)?.closedDate && adds(group.addedByUserId, group))
    const count = some => some.reduce((sum, group) => sum + group.itemCount, 0)
    const home = row.organizationPartyId || ask.mode?.householdPartyId || null
    const knows = knownTo(ask)
    const isChild = person => person.memberKindEnumId === "HmkChild"
    function people(byId) {
        const known = Array.from(byId.keys()).filter(userId => knows({userId}))
        const names = namesOf(known)
        const list = known.map(userId => ({
            userId,
            name: names.get(userId) || userId,
            memberKindEnumId: kindIn(home, userId),
            itemCount: count(byId.get(userId))
        }))
        list.sort((a, b) => isChild(b) - isChild(a) || (a.name < b.name ? -1 : 1))
        return {list, hasOthers: known.length < byId.size}
    }
    const keeperOf = userId => {
        const viewer = userId ? ask.maker(userId) : null
        const among = viewer?.apart(row)
        return group => viewer && viewer.hiddenBy(among, group.giverId, libraries.get(group.mediaLibraryId))
    }
    const seenBy = userId => {
        const keeper = keeperOf(userId)
        return shown.filter(group => !keeper(group))
    }
    function viewOf(userId) {
        const seen = seenBy(userId)
        const keeper = keeperOf(userId)
        const others = seen.filter(group => group.giverId !== ec.user.userId)
        const givers = people(Map.groupBy(others, group => group.giverId))
        const hidden = people(Map.groupBy(shown.filter(keeper), keeper))
        return {
            itemCount: count(seen),
            sharerCount: count(seen.filter(group => adds(ec.user.userId, group))),
            giverList: givers.list,
            hasOtherGivers: givers.hasOthers,
            hiddenList: hidden.list,
            hasOtherHidden: hidden.hasOthers
        }
    }
    return {
        viewOf,
        filesOf: (userId, makerId) => {
            const seen = seenBy(userId)
            return {itemCount: count(seen), makerCount: count(seen.filter(group => adds(makerId, group)))}
        }
    }
}

// ----- sharing -----
// Why somebody else's own library, or one item of it, does not go to a person or the household, in a sentence, or null (MediaAccess.js keptBy)
function keptText({kind, row}, {userId}, home, ask) {
    if (kind === "collection") return null
    const library = kind === "library" ? row : one(KINDS.library.entity, {mediaLibraryId: row.mediaLibraryId})
    const mine = {createdByUserId: ec.user.userId}
    const ownerUserId = userId ? ask.maker(userId).keptBy(mine, library) : ask.keptBy(mine, library, [home])
    if (!ownerUserId) return null
    const name = namesOf([ownerUserId]).get(ownerUserId) || ownerUserId
    return says(
        kind === "library"
            ? "It is a library of ${name}, who does not live with them and may not share with them"
            : "It is of a library of ${name}, who does not live with them and may not share with them",
        {name}
    )
}
// Whether the user manages the thing, or the library of an item, and so ends any share of it and is told all
const managesAll = ({kind, row}, ask) =>
    kind !== "item" || ask.library(one(KINDS.library.entity, {mediaLibraryId: row.mediaLibraryId})).level >= MANAGE
// share#Media
function share(parameters) {
    const ask = media.reader()
    const target = shareable(parameters, ask)
    const {kind, row, id, field} = target
    // an album without songs is there for an undo alone
    if (row.emptiedDate) missing()
    const permissionEnumId = text(parameters.permissionEnumId) || PERMISSIONS[VIEW]
    const level = levelOf(permissionEnumId)
    if (!level) denied("PERMISSION_UNKNOWN", L("Say what they may do with it"))
    if (kind === "item" && level > VIEW) denied("ITEM_IS_SEEN", L("One item is shared to be seen; share its library for more"))
    const thruDate = toMillis(parameters.thruDate)
    if (thruDate != null && thruDate <= nowMillis()) denied("DATE_PAST", L("Choose a later end"))

    const mode = households.mode()
    const home = KINDS[kind].organizationOf(row) || mode?.householdPartyId || null
    if (!home) denied("NO_HOUSEHOLD", L("Share it in a household"))
    const whom = personOrGroup(parameters, home)
    if (whom.userId === ec.user.userId) denied("OWN_SHARE", L("Choose somebody else"))
    if (!isOfHousehold(whom, home)) denied("PERSON_UNAVAILABLE", L("Share with somebody of the household, or with all of it"))
    const isGuest = !!whom.userId && !livesIn(home, whom.userId)
    if (isGuest && level > VIEW) denied("GUEST_SEES", L("A guest sees what is shared with them, and changes nothing"))
    const isFromHere = livesIn(home, ec.user.userId)
    const isTrusted = isGuest && isFromHere && isTheirOwn(kind, row) && ask.maker(whom.userId).isTrustedBy(ec.user.userId)
    if ((isGuest || !isFromHere) && !isTrusted && !mayShareOutside(home))
        denied("PERMISSION_DENIED", L("An organizer of the household says who may share with a guest"))
    const kept = keptText(target, whom, home, ask)
    if (kept) denied("OWNER_KEEPS", kept)

    // two that share it at once wait for each other, so that one share is left
    find(KINDS[kind].entity, {[field]: id})
        .forNoKeyUpdate(true)
        .one()
    const isFlag = value => value != null && value !== ""
    const values = {
        permissionEnumId,
        mayDownload: yes(parameters.mayDownload) ? "Y" : "N",
        // that of a library may be left to the library to say
        showLocation: isFlag(parameters.showLocation)
            ? yes(parameters.showLocation)
                ? "Y"
                : "N"
            : kind === "library"
              ? null
              : "N"
    }
    const held = currentShares({[field]: id, userId: whom.userId, userGroupId: whom.userGroupId})
    const mayEnd = managesAll(target, ask)
    const same = held.find(
        row =>
            Object.entries(values).every(([name, value]) => (row[name] || null) === value) &&
            toMillis(row.thruDate) === thruDate &&
            (kind !== "item" || row.createdByUserId === ec.user.userId)
    )
    const ending = held.filter(old => old !== same && (mayEnd || old.createdByUserId === ec.user.userId))
    // one that manages until a day is no more the share that lasts
    if (level < MANAGE || thruDate != null)
        keepManager(
            row,
            ending.filter(old => old.permissionEnumId === PERMISSIONS[MANAGE] && (level < MANAGE || old.thruDate == null))
        )
    for (const old of ending) endRow(old)
    if (same) return {mediaShareId: same.mediaShareId}
    // its createdByUserId, by whom it goes on counting, is the engine's to write
    const made = uncheckedCall("create#" + SHARE, {
        [field]: id,
        ...whom,
        ...values,
        fromDate: now(),
        thruDate
    })
    // who had it already is told of no other date or right
    if (!held.length) tellShared(target, whom, home)
    return {mediaShareId: made.mediaShareId}
}
// To who something was shared with, but for who has it already as its owner or by a share of their own. The notice has ids and names nothing, as it may be read on a
// locked screen, and is one for many: with one of the same person's of the last hour that was not read yet comes no other in the same household, as its page lists all that
// is shared there
const HOUR = 3600000
function tellShared({row, id, field}, {userId, userGroupId}, organizationPartyId) {
    const accounts = () => households.peopleOf(organizationPartyId).flatMap(partyId => rows(ACCOUNT, {partyId}))
    const has = new Set([
        ec.user.userId,
        row.ownerUserId,
        ...(userGroupId ? currentShares({[field]: id}) : []).map(share => share.userId)
    ])
    const userIds = userId
        ? [userId]
        : accounts()
              .filter(account => !closed(account))
              .map(account => account.userId)
    const isWaiting = to =>
        Array.from(
            find("moqui.security.user.NotificationMessageByUser", {
                topic: SHARED,
                userId: to,
                actorUserId: ec.user.userId,
                viewedDate: null
            })
                .condition(ec.entity.conditionFactory.makeCondition("sentDate", "greater", new Date(nowMillis() - HOUR)))
                .list()
        ).some(({messageJson}) => JSON.parse(messageJson || "{}").organizationPartyId === organizationPartyId)
    // nor to a child for whom it does not open, as Media is off for them at home (MediaAccess.js isHeldOff)
    const opensFor = to => {
        const theirs = media.reader({userId: to, everywhere: true})
        const target = row.mediaItemId ? one(KINDS.library.entity, {mediaLibraryId: row.mediaLibraryId}) : row
        return theirs.reaches(target.organizationPartyId) && theirs.takes({createdByUserId: ec.user.userId}, target)
    }
    const told = unique(userIds).filter(to => !has.has(to) && !isWaiting(to) && (userGroupId || opensFor(to)))
    const {tell} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaPeople.js")
    tell(SHARED, told, {
        organizationPartyId,
        mediaLibraryId: null,
        mediaCollectionId: null,
        mediaItemId: null,
        [field]: id
    })
}
// Whether a share names the household as a whole or somebody who has a place in it now, a guest too
const audienceGroupOf = home => one("mantle.party.HouseholdProfile", {organizationPartyId: home})?.audienceUserGroupId || null
const isOfHousehold = ({userId, userGroupId}, home) =>
    userGroupId ? userGroupId === audienceGroupOf(home) : !!kindIn(home, userId)
// The account or the group that parameters name; the household as a whole is its audience group
function personOrGroup({userId, partyId, userGroupId, withHousehold}, home) {
    const group = yes(withHousehold) ? audienceGroupOf(home) : text(userGroupId)
    if (group) return {userId: null, userGroupId: group}
    const account = text(userId) || (text(partyId) && rows(ACCOUNT, {partyId: text(partyId)})[0]?.userId)
    if (!account) denied("PERSON_UNAVAILABLE", L("Choose somebody who can sign in"))
    return {userId: account, userGroupId: null}
}
const currentShares = conditions =>
    Array.from(find(SHARE, conditions).conditionDate("fromDate", "thruDate", now()).orderByKey().list())
function endRow({mediaShareId}) {
    uncheckedCall("update#" + SHARE, {mediaShareId, thruDate: now()})
}
// end#MediaShare: by who manages the thing, or the library of an item, whose the album is, of whatever household it is, who made the share, and the person it names
function end({mediaShareId}) {
    const row = currentShares({mediaShareId})[0]
    if (!row || !ec.user.userId) missing()
    const {mediaCollectionId} = row
    const ownerUserId = mediaCollectionId ? one(KINDS.collection.entity, {mediaCollectionId})?.ownerUserId : null
    if (![row.userId, row.createdByUserId, ownerUserId].includes(ec.user.userId)) {
        const ask = media.reader()
        if (!managesAll(shareable(row, ask), ask)) missing()
    }
    if (row.mediaLibraryId && row.permissionEnumId === PERMISSIONS[MANAGE])
        keepManager(find(KINDS.library.entity, {mediaLibraryId: row.mediaLibraryId}).forNoKeyUpdate(true).one(), [row])
    endRow(row)
}
// The accounts of members of the household that manage a library of it, by a share of their own or of all of it, without these shares. A child may manage one
// beside them, and is not who answers for it. lasting: only shares with no end
function managersOf(mediaLibraryId, organizationPartyId, withoutIds = [], {lasting = false} = {}) {
    const group = audienceGroupOf(organizationPartyId)
    const accountsOf = ({userId, userGroupId}) => {
        if (userId) return rows(ACCOUNT, {userId})
        const people = userGroupId === group ? households.peopleOf(organizationPartyId) : []
        return people.flatMap(partyId => rows(ACCOUNT, {partyId}))
    }
    const isMember = ({partyId}) => households.membershipOf(organizationPartyId, partyId)?.memberKindEnumId === "HmkMember"
    const shares = currentShares({mediaLibraryId, permissionEnumId: PERMISSIONS[MANAGE]})
    const accounts = shares
        .filter(share => !withoutIds.includes(share.mediaShareId) && !(lasting && share.thruDate))
        .flatMap(accountsOf)
    return unique(accounts.filter(account => !closed(account) && isMember(account)).map(account => account.userId))
}
// A library of a household keeps a member who manages it, so the last share that says so with no end neither ends nor gives less. The library is held, so that two that end at
// once wait for each other
function keepManager({mediaLibraryId, organizationPartyId}, ending) {
    if (!mediaLibraryId || !organizationPartyId || !ending.length) return
    const withoutIds = ending.map(share => share.mediaShareId)
    if (!managersOf(mediaLibraryId, organizationPartyId, withoutIds, {lasting: true}).length)
        denied("LAST_MANAGER", L("Nobody else manages this library. Let somebody of the household manage it first, or close it"))
}

// ----- lists of shares -----
// The names of accounts as others are told them, by id
function namesOf(userIds) {
    const accounts = rowsIn(ACCOUNT, "userId", unique(userIds))
    return new Map(
        accounts.map(({userId, partyId, userFullName, username}) => [
            userId,
            (partyId && partyName(partyId, {stored: true})) || userFullName || username || userId
        ])
    )
}
const groupName = userGroupId =>
    householdShares.groupName(userGroupId) || one("moqui.security.UserGroup", {userGroupId})?.description || userGroupId
// Shares with what a page says of each
function described(shareRows, {withTarget = false} = {}) {
    const names = namesOf(shareRows.flatMap(row => [row.userId, row.createdByUserId]))
    return shareRows.map(row => {
        const kind = kindOf(row)
        const {entity, field, name} = KINDS[kind]
        const target = withTarget ? one(entity, {[field]: row[field]}) : null
        const isHousehold = !!row.userGroupId && !!householdShares.householdOf(row.userGroupId)
        return {
            mediaShareId: row.mediaShareId,
            targetKind: kind,
            [field]: row[field],
            ...(target ? {targetName: name(target) || null} : {}),
            withKind: row.userId ? "person" : isHousehold ? "household" : "group",
            withName: row.userId ? names.get(row.userId) || row.userId : groupName(row.userGroupId),
            userId: row.userId || null,
            userGroupId: row.userGroupId || null,
            permissionEnumId: row.permissionEnumId,
            permissionText: enumText(row.permissionEnumId),
            mayDownload: row.mayDownload === "Y",
            showLocation: row.showLocation ? row.showLocation === "Y" : null,
            fromDate: toMillis(row.fromDate),
            thruDate: toMillis(row.thruDate),
            untilDay: row.thruDate ? lastDays.lastDayOf(row.thruDate, placeOfTarget(row)) : null,
            createdByUserId: row.createdByUserId || null,
            byName: names.get(row.createdByUserId) || null
        }
    })
}
// What the rule of a share asks of what it is of: the library or the collection, by its row
function placeOfTarget(share) {
    const kind = kindOf(share)
    const {entity, field} = KINDS[kind]
    const row = one(entity, {[field]: share[field]})
    return (kind === "item" && row ? one(KINDS.library.entity, {mediaLibraryId: row.mediaLibraryId}) : row) || {}
}
// The end of a share of one thing that lasts through a day (yyyy-MM-dd)
const endOf = (values, day) => lastDays.endOf(day, placeOfTarget(values))
// get#MediaShares: those of one thing, for who may share it, of an item those with people whom they know of (knownTo) but for who manages its library; with none named those that the user was given, and those they made
function list(parameters) {
    const ask = media.reader()
    if (!ask) return {shareList: [], incomingList: [], outgoingList: []}
    if (kindOf(parameters)) {
        const target = shareable(parameters, ask)
        const found = currentShares({[target.field]: target.id})
        return {
            shareList: described(managesAll(target, ask) ? found : found.filter(knownTo(ask))),
            incomingList: [],
            outgoingList: []
        }
    }
    const {ofLibrary, ofCollection, ofItem} = ask.shares()
    const items = ask.itemsById(Array.from(ofItem.keys()))
    const given = [
        ...Array.from(ofLibrary, ([id, found]) => (ask.libraries().has(id) ? found : [])),
        ...Array.from(ofCollection, ([id, found]) => (ask.collections().has(id) ? found : [])),
        ...Array.from(ofItem, ([id, found]) => (items.get(id)?.level ? found : []))
    ]
        .flat()
        .filter(row => ask.takes(row, placeOfTarget(row)))
    const newest = (a, b) => toMillis(b.fromDate) - toMillis(a.fromDate) || (a.mediaShareId < b.mediaShareId ? 1 : -1)
    const isEmptied = ({mediaItemId}) => !!mediaItemId && !!one(KINDS.item.entity, {mediaItemId})?.emptiedDate
    const isHere = row => {
        const {entity, field, organizationOf} = KINDS[kindOf(row)]
        const target = one(entity, {[field]: row[field]})
        return !!target && !target.deletedDate && !target.emptiedDate && ask.reaches(organizationOf(target))
    }
    return {
        shareList: [],
        incomingList: described(given.filter(row => row.createdByUserId !== ec.user.userId && !isEmptied(row)).sort(newest), {
            withTarget: true
        }),
        outgoingList: described(currentShares({createdByUserId: ec.user.userId}).filter(isHere).sort(newest), {withTarget: true})
    }
}

// ----- with whom -----
// get#MediaShareChoices: the people of the household that a thing may be shared with, for who may share it, and whether a guest is among those; of a collection
// also what a share of it gives (contentOf)
function choices(parameters) {
    const ask = media.reader()
    const {kind, row} = shareable(parameters, ask)
    const home = KINDS[kind].organizationOf(row) || households.mode()?.householdPartyId || null
    if (!home) denied("NO_HOUSEHOLD", L("Share it in a household"))
    const withGuests = mayShareOutside(home)
    const isResident = livesIn(home, ec.user.userId)
    const isOwn = isTheirOwn(kind, row)
    // a guest whom a child shares with by trust alone
    const isByTrust = ({memberKindEnumId, userId}) =>
        !withGuests && isResident && isOwn && memberKindEnumId === "HmkGuest" && ask.maker(userId).isTrustedBy(ec.user.userId)
    const kindOfPerson = partyId => households.membershipOf(home, partyId)?.memberKindEnumId
    const people = households.peopleOf(home, true).flatMap(partyId => {
        const [account] = rows(ACCOUNT, {partyId}).filter(row => !closed(row))
        if (!account || account.userId === ec.user.userId || account.userId === row.ownerUserId) return []
        const memberKindEnumId = kindOfPerson(partyId)
        // whether it is a child in whose household the user does not live, or who is a guest here: their own household has a say in what they open, and what it
        // says is not told
        const isChildElsewhere =
            (memberKindEnumId === "HmkGuest" || !isResident) &&
            households.membershipsOf(partyId).some(place => place.memberKindEnumId === "HmkChild")
        return [
            {
                isChildElsewhere,
                userId: account.userId,
                partyId,
                name: namesOf([account.userId]).get(account.userId),
                memberKindEnumId,
                isByTrust: isByTrust({memberKindEnumId, userId: account.userId}),
                keptText: keptText({kind, row}, {userId: account.userId}, home, ask)
            }
        ]
    })
    // a guest is there for who may share with them
    const isOffered = person => withGuests || LIVES_THERE.includes(person.memberKindEnumId) || person.isByTrust
    const content = kind === "collection" ? contentOf(row, ask) : null
    // for a guest what they would have of it is another
    const withContent = person =>
        content && ask.maker(person.userId).apart(row)?.length !== 0
            ? {...person, content: content.viewOf(person.userId)}
            : person
    return {
        organizationPartyId: home,
        householdName: partyName(home, {stored: true}),
        isOwn,
        personList: isResident || withGuests ? people.filter(isOffered).map(withContent) : [],
        // that there are guests is for who may share with them to know
        mayShareOutside: withGuests,
        // whether a share takes the place of those that others made (share)
        endsOthers: managesAll({kind, row}, ask),
        withHousehold: isResident && !!audienceGroupOf(home) && !keptText({kind, row}, {}, home, ask),
        content: content ? content.viewOf(null) : null
    }
}
// Who has a collection, for who may add to it, by name where the user knows of them: {withHousehold, personList: {userId, name, isGuest}, hasOthers, hasGuest}. A guest
// here is anybody who lives in no household with who asks
const readersOf = (row, ask) => readersOfAll([row], ask).get(row.mediaCollectionId)
// The accounts of such guests, whoever knows of them
function guestsOf(row, ask) {
    const home = row.organizationPartyId || ask.mode?.householdPartyId || null
    const named = currentShares({mediaCollectionId: row.mediaCollectionId}).map(share => share.userId)
    const others = unique(named.concat(row.ownerUserId)).filter(userId => userId !== ec.user.userId)
    return others.filter(userId => !home || !livesIn(home, userId))
}
// Of many at once, by their ids
function readersOfAll(collectionRows, ask) {
    const ids = collectionRows.map(row => row.mediaCollectionId)
    const all = Array.from(
        ids.length
            ? find(SHARE)
                  .condition("mediaCollectionId", "in", ids)
                  .conditionDate("fromDate", "thruDate", now())
                  .orderByKey()
                  .list()
            : []
    )
    const kept = new Map()
    const once = (key, read) => {
        if (!kept.has(key)) kept.set(key, read())
        return kept.get(key)
    }
    const knownNow = knownTo(ask)
    const knows = share => once([share.userId, share.createdByUserId].join(" "), () => knownNow(share))
    const isGuest = (home, userId) => !home || !once(home + " in " + userId, () => livesIn(home, userId))
    const found = collectionRows.map(row => {
        const shares = all.filter(share => share.mediaCollectionId === row.mediaCollectionId)
        const owner = row.ownerUserId === ec.user.userId ? [] : [{userId: row.ownerUserId}]
        const named = owner.concat(
            shares.filter(share => share.userId && ![ec.user.userId, row.ownerUserId].includes(share.userId))
        )
        const home = row.organizationPartyId || ask.mode?.householdPartyId || null
        return {id: row.mediaCollectionId, home, shares, named, known: named.filter(knows)}
    })
    const names = namesOf(found.flatMap(({known}) => known.map(share => share.userId)))
    return new Map(
        found.map(({id, home, shares, named, known}) => {
            const userIds = unique(known.map(share => share.userId))
            const personList = userIds.map(userId => ({
                userId,
                name: names.get(userId) || userId,
                isGuest: isGuest(home, userId)
            }))
            return [
                id,
                {
                    withHousehold: shares.some(share => share.userGroupId),
                    personList,
                    hasOthers: known.length < named.length,
                    hasGuest: named.some(share => isGuest(home, share.userId))
                }
            ]
        })
    )
}

// ----- who sees it -----
// get#MediaAudience: everybody who sees a thing, for who may share it: its shares, and of an item those of its library, of the album it is a track of and of the
// collections that either is in; the people of the drives its files are in, who open them there whatever the library says; and the shares made of them
// in Files. Who manages the library is told all of it. Anybody else is told of the people of the household and the collections that are there for
// them, and that there are others (hasOthers)
function audience(parameters) {
    const ask = media.reader()
    const target = shareable(parameters, ask)
    const {kind, row, id, field} = target
    const libraryRow =
        kind === "library" ? row : kind === "item" ? one(KINDS.library.entity, {mediaLibraryId: row.mediaLibraryId}) : null
    const all = currentShares({[field]: id}).map(row => ({row, via: kind}))
    if (kind === "item") {
        all.push(...currentShares({mediaLibraryId: row.mediaLibraryId}).map(row => ({row, via: "library"})))
        const album = row.parentItemId ? one(KINDS.item.entity, {mediaItemId: row.parentItemId}) : null
        const albumId = album && !album.removedDate ? album.mediaItemId : null
        const ofAlbum = albumId ? currentShares({mediaItemId: albumId}) : []
        all.push(...ofAlbum.filter(share => ask.contributes(share.createdByUserId, libraryRow)).map(row => ({row, via: "album"})))
        all.push(...collectionShares([id, albumId].filter(Boolean), libraryRow, ask))
    }
    const tellsAll = managesAll(target, ask)
    const knows = tellsAll ? () => true : knownTo(ask)
    const own = all.filter(
        ({row, via}) => knows(row) && (via !== "collection" || tellsAll || ask.collections().has(row.mediaCollectionId))
    )
    const content = kind === "collection" ? contentOf(row, ask) : null
    const ofWhat = ({row: share, via}) =>
        via === "collection"
            ? one(KINDS.collection.entity, {mediaCollectionId: share.mediaCollectionId}) || {}
            : libraryRow || row
    // of a collection a share gives files and places for what who made it may add to the library of
    const givesFiles = ({row, via}) =>
        via !== "collection" || kind === "collection" || ask.contributes(row.createdByUserId, libraryRow)
    const shareList = described(own.map(({row}) => row)).map((share, index) => ({
        ...share,
        via: own[index].via,
        showsPlace: share.showLocation ?? (own[index].via === "library" && libraryRow?.showLocation === "Y"),
        // a child's, with a guest whose household theirs trusts no more, or where they may not share outside any more
        isShut: !!share.userId && !ask.maker(share.userId).childGives(share.createdByUserId, ofWhat(own[index])),
        ...(givesFiles(own[index]) ? {} : {mayDownload: false, showLocation: false, showsPlace: false}),
        ...(content ? content.filesOf(share.userId, share.createdByUserId) : {})
    }))
    const places = libraryRow ? placesOf(kind, row, ask) : []
    const ownerUserId = (libraryRow || row).ownerUserId || null
    const drives = drivesOf(places, ownerUserId, knows)
    const driveList = drives.map(({hasOthers, ...drive}) => drive)
    const fileShares = fileSharesOf(places)
    const fileShareList = fileShares.filter(({share}) => share.isLink === "Y" || knows(share)).map(({row}) => row)
    const hasOthers = own.length < all.length || fileShareList.length < fileShares.length || drives.some(drive => drive.hasOthers)
    const home = shareList.find(share => share.withKind === "household")
    // who made a library of the household has it by a share of their own
    const isWithMe = shareList.some(share => share.userId === ec.user.userId)
    const isChosen =
        hasOthers || shareList.some(share => share.userId !== ec.user.userId) || driveList.length > 0 || fileShareList.length > 0
    return {
        audienceEnumId: home ? "HhaHousehold" : isChosen ? "HhaChosen" : "HhaPrivate",
        audienceText: home
            ? says("Everyone in ${householdName}", {householdName: home.withName})
            : isChosen
              ? L("People who were chosen")
              : isWithMe || ownerUserId === ec.user.userId
                ? L("Only you")
                : L("Nobody yet"),
        ownerUserId,
        ownerName: ownerUserId ? namesOf([ownerUserId]).get(ownerUserId) || null : null,
        shareList,
        driveList,
        fileShareList,
        hasOthers
    }
}
// Whether a share or a member of a drive, by the user or group that it names, is somebody the user knows of: themselves, whom they shared it with, and in a
// household's request its people and the household as a whole
function knownTo(ask) {
    const home = ask.mode && households.inside(ask.mode) ? ask.mode.householdPartyId : null
    const parties = new Set(home ? households.peopleOf(home, true) : [])
    const group = home ? audienceGroupOf(home) : null
    return ({userId, userGroupId, createdByUserId}) => {
        if (createdByUserId === ec.user.userId || userId === ec.user.userId) return true
        if (userGroupId) return userGroupId === group
        return !!userId && parties.has(one(ACCOUNT, {userId})?.partyId)
    }
}
// The shares of the collections that an item or its album is in, by who put it there while they may, and the owner of one that is somebody else's than the item: of
// those whom the collection opens it for, as a guest may not have it
function collectionShares(itemIds, libraryRow, ask) {
    const links = rowsIn("mantle.media.MediaCollectionItem", "mediaItemId", itemIds).filter(link =>
        ask.contributes(link.addedByUserId, libraryRow)
    )
    const there = rowsIn(KINDS.collection.entity, "mediaCollectionId", unique(links.map(link => link.mediaCollectionId))).filter(
        row => !row.deletedDate
    )
    const ids = there.map(row => row.mediaCollectionId)
    if (!ids.length) return []
    const owners = there
        .filter(({ownerUserId}) => ownerUserId !== libraryRow.ownerUserId && ownerUserId !== ec.user.userId)
        .map(({mediaCollectionId, ownerUserId}) => ({
            mediaCollectionId,
            userId: ownerUserId,
            permissionEnumId: PERMISSIONS[VIEW]
        }))
    const given = ids.flatMap(mediaCollectionId => currentShares({mediaCollectionId}))
    const opensFor = ({mediaCollectionId, userId}) => {
        const row = there.find(row => row.mediaCollectionId === mediaCollectionId)
        const its = links.filter(link => link.mediaCollectionId === mediaCollectionId)
        return !userId || its.some(link => ask.maker(userId).opens(row, link, libraryRow))
    }
    return owners
        .concat(given)
        .filter(opensFor)
        .map(row => ({row, via: "collection"}))
}
// Where the files are: of a library the folders of its sources, of an item its files; {driveId, path, isFolder}. Of a source that does not count nobody
// has them by the library
function placesOf(kind, row, ask) {
    const place =
        isFolder =>
        ({driveId, path}) => ({driveId, path: path || "", isFolder})
    if (kind === "library")
        return rows("mantle.media.MediaSource", {mediaLibraryId: row.mediaLibraryId}).filter(ask.connected).map(place(true))
    const editions = rows("mantle.media.MediaEdition", {mediaItemId: row.mediaItemId})
    return rowsIn(
        "mantle.media.MediaFile",
        "mediaEditionId",
        editions.map(edition => edition.mediaEditionId)
    )
        .filter(file => file.statusId === "MfilPresent")
        .map(place(false))
}
// The drives with people beside the library's owner: {driveId, driveName, text, nameList, hasOthers}, with the names of those who are known
function drivesOf(places, libraryOwnerId, knows) {
    return unique(places.map(place => place.driveId)).flatMap(driveId => {
        const drive = one("moqui.resource.ResourceDrive", {driveId})
        if (!drive) return []
        const members = Array.from(
            find("moqui.resource.ResourceDriveMember", {driveId}).conditionDate("fromDate", "thruDate", now()).orderByKey().list()
        )
        const userIds = unique([drive.ownerUserId, ...members.map(member => member.userId)]).filter(id => id !== libraryOwnerId)
        const groups = unique(members.map(member => member.userGroupId))
        if (!userIds.length && !groups.length) return []
        const names = namesOf(userIds)
        const [knownGroups, knownIds] = [
            groups.filter(userGroupId => knows({userGroupId})),
            userIds.filter(userId => knows({userId}))
        ]
        return [
            {
                driveId,
                driveName: drive.driveName,
                text: says("Also open to people of the drive ${driveName}", {driveName: drive.driveName}),
                nameList: [...knownGroups.map(groupName), ...knownIds.map(id => names.get(id) || id)],
                hasOthers: knownGroups.length < groups.length || knownIds.length < userIds.length
            }
        ]
    })
}
// The shares and links made in Files that open one of the files, {share, row: {resourceShareId, path, isLink, withName}}
function fileSharesOf(places) {
    const {covers, sharesOf} = ec.resource.script("component://framework/service/org/moqui/resource/Shares.js")
    return unique(places.map(place => place.driveId)).flatMap(driveId => {
        const drive = one("moqui.resource.ResourceDrive", {driveId})
        const shares = drive ? rows("moqui.resource.ResourceShare", {driveId, revokedDate: null}) : []
        if (!shares.length) return []
        const here = places.filter(place => place.driveId === driveId)
        const opens = share =>
            here.some(
                ({path, isFolder}) => covers(share, path) || (isFolder && (!path || String(share.path).startsWith(path + "/")))
            )
        const {state} = sharesOf(drive)
        const open = shares.filter(share => share.permissionEnumId !== "RspUpload" && opens(share) && state(share) === "works")
        const names = namesOf(open.map(share => share.userId))
        const rowOf = share => ({
            resourceShareId: share.resourceShareId,
            path: share.path,
            isLink: share.isLink === "Y",
            withName:
                share.isLink === "Y"
                    ? L("Anyone who has the link")
                    : names.get(share.userId) ||
                      (share.userGroupId && groupName(share.userGroupId)) ||
                      (share.partyId && partyName(share.partyId, {stored: true})) ||
                      share.emailAddress ||
                      null
        })
        return open.map(share => ({share, row: rowOf(share)}))
    })
}

;({
    share,
    endOf,
    end,
    list,
    audience,
    choices,
    readersOfAll,
    guestsOf,
    maySend,
    keptAlbums,
    tellShared,
    KINDS,
    kindOf,
    currentShares,
    endRow,
    managersOf,
    isTheirOwn
})
