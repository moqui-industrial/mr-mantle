// The contact books the entity filters hold a user to, for MANTLE_USER_ORG, MANTLE_ACTIVE_ORG and the application sets like them:
// the user's personal books, and of the shared books those a current share opens to the user or one of the user's groups, of
// the organizations given or of none. A book's groups, members and shares are held as the book is. As
// ContactBookServices.check#ContactBookAccess, which says what the user may do in a book too. CC0 plus patent grant.
const {find} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const SHARE = "mantle.party.contact.ContactBookShare"
const either = _list => ({_join: "or", _list})
const own = () => ({ownerUserId: ec.user.userId || []})
const organized = organizationPartyIds => either([{organizationPartyId: ["_NA_"].concat(organizationPartyIds || [])}, {organizationPartyId: null}])

// The shares of books with somebody by their name that do not reach them: isApart(share), a row or a map. As calendars and files, a book from a household
// where a child is a guest and which the child's does not trust (HouseholdReach.js apartFrom); it is from its organization, else from who made it, who has
// the first share that manages it. Whose do not is read once, and only where there is a share by name
function apart(userId) {
    let givers = null
    const read = () => {
        const partyId = find("moqui.security.UserAccount", {userId}).one()?.partyId
        return partyId ? ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdReach.js").apartFrom(partyId) : new Set()
    }
    const makerOf = contactBookId =>
        find(SHARE, {contactBookId, permissionEnumId: "CbpManage"}).orderBy("fromDate").limit(1).list()[0]?.userId
    const partyOf = ({contactBookId}) =>
        find("mantle.party.contact.ContactBook", {contactBookId}).one()?.organizationPartyId ||
        find("moqui.security.UserAccount", {userId: makerOf(contactBookId) || []}).list()[0]?.partyId
    return share => {
        if (share.userId !== userId) return false
        givers = givers || read()
        return givers.size > 0 && givers.has(partyOf(share))
    }
}
// The books that a share by their name does not bring to the user
function apartIds() {
    const {userId} = ec.user
    if (!userId) return []
    const isApart = apart(userId)
    const named = Array.from(find(SHARE, {userId}).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).list())
    return named.filter(isApart).map(share => share.contactBookId)
}

function filterMap(organizationPartyIds) {
    const now = ec.user.nowTimestamp
    const shared = {
        _exists: SHARE,
        _on: {contactBookId: "contactBookId"},
        _where: {
            _list: [
                either([{userId: ec.user.userId || []}, {userGroupId: Array.from(ec.user.getUserGroupIdSet() || [])}]),
                either([{fromDate: null}, {fromDate: now, _comp: "<="}]),
                either([{thruDate: null}, {thruDate: now, _comp: ">"}])
            ]
        }
    }
    const left = apartIds()
    const rest = left.length ? [{contactBookId: left, _comp: "not-in"}] : []
    return either([own(), {visibilityEnumId: "CbvShared", _list: [organized(organizationPartyIds), shared, ...rest]}])
}
// a new shared book has no share yet
const writeMap = organizationPartyIds => either([own(), {visibilityEnumId: "CbvShared", _list: [organized(organizationPartyIds)]}])

;({filterMap, writeMap, apart})
