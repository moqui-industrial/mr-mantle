// The contact books the entity filters hold a user to, for MANTLE_USER_ORG, MANTLE_ACTIVE_ORG and the application sets like them:
// the user's personal books, and of the shared books those a current share opens to the user or one of the user's groups, of
// the organizations given or of none. A book's groups, members and shares are held as the book is. As
// ContactBookServices.check#ContactBookAccess, which says what the user may do in a book too. CC0 plus patent grant.
const SHARE = "mantle.party.contact.ContactBookShare"
const either = _list => ({_join: "or", _list})
const own = () => ({ownerUserId: ec.user.userId || []})
const organized = organizationPartyIds => either([{organizationPartyId: ["_NA_"].concat(organizationPartyIds || [])}, {organizationPartyId: null}])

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
    return either([own(), {visibilityEnumId: "CbvShared", _list: [organized(organizationPartyIds), shared]}])
}
// a new shared book has no share yet
const writeMap = organizationPartyIds => either([own(), {visibilityEnumId: "CbvShared", _list: [organized(organizationPartyIds)]}])

;({filterMap, writeMap})
