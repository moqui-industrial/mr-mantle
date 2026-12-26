// The publish links of calendars: a CalendarShare with a publishToken that names nobody, by which anyone reads the calendar
// (CalendarServices.xml share#Calendar with publish, open#PublishedCalendar, get#PublishedCalendarEvents). read says what a token
// opens now, for every service that takes one.
// A person's calendars have their links for as long as the person has an account that is open. A link ends once the account is
// closed: disabled for good, or past its end date (terminateDate). A lock after failed sign-ins is no closing: it has a
// disabledDateTime and ends by itself. A person with another account that is open keeps the links, and so does one with no account
// at all. An organization's calendar is the organization's, whoever made its link.
// accountChanged ends the links as the account is closed (entity/CalendarLinks.eecas.xml), whichever service or screen closed it. An
// end date that comes is no change of the account, and an account may have been closed before links ended with it: read takes such a
// link as ended, and it ends as the account opens again. So an account opened again makes new links.
// The calendars of a person who is merged into another are the kept one's from then on, as the accounts are (merge), and so are those
// that others share with them.
const SHARE = "mantle.work.calendar.CalendarShare"
const CALENDAR = "mantle.work.calendar.Calendar"
const ACCOUNT = "moqui.security.UserAccount"
const find = (entityName, conditions) => ec.entity.find(entityName).condition(conditions).disableAuthz()
const timeOf = value => (value == null || value === "" ? null : ec.user.timestampMillis(value))
const now = () => timeOf(ec.user.nowTimestamp)

const isLink = share => !!share.publishToken && !share.userId && !share.userGroupId && !share.partyId
// field: the value of a field of the account, as it is or was
const closed = field =>
    (field("disabled") === "Y" && !field("disabledDateTime")) || (timeOf(field("terminateDate")) ?? Infinity) <= now()
const isClosed = account => closed(name => account[name])
const accountsOf = partyId =>
    Array.from(find(ACCOUNT, {partyId}).selectFields(["userId", "disabled", "disabledDateTime", "terminateDate"]).list())
const isOrganization = partyId => find("mantle.party.Organization", {partyId}).count() > 0

// Whether the calendars of the party have no links any more: a person whose every account is closed
function ownerClosed(partyId) {
    const accounts = partyId ? accountsOf(partyId) : []
    return accounts.length > 0 && accounts.every(isClosed) && !isOrganization(partyId)
}
// The link a token opens: {share, calendar, ended}, null for a token that is no link's. ended: over, not begun, or of a calendar that is
// gone or whose person's account is closed. forUpdate holds the share's row.
function read(token, {forUpdate = false} = {}) {
    const share = find(SHARE, {publishToken: String(token)})
        .forUpdate(forUpdate)
        .one()
    if (share == null || !isLink(share)) return null
    const calendar = find(CALENDAR, {calendarId: share.calendarId}).one()
    const over = (timeOf(share.fromDate) ?? 0) > now() || (timeOf(share.thruDate) ?? Infinity) <= now()
    return {share, calendar, ended: over || calendar == null || ownerClosed(calendar.ownerPartyId)}
}
// and the share alone while the link opens the calendar, else null
function openShare(token, options) {
    const link = read(token, options)
    return link && !link.ended ? link.share : null
}
// The links of every calendar the party owns ended now: how many
function endLinksOf(partyId) {
    const calendarIds = Array.from(find(CALENDAR, {ownerPartyId: partyId}).selectField("calendarId").list()).map(
        row => row.calendarId
    )
    if (!calendarIds.length) return 0
    const links = Array.from(
        find(SHARE, {}).condition("calendarId", "in", calendarIds).condition("publishToken", "is-not-null", null).list()
    ).filter(share => isLink(share) && (timeOf(share.thruDate) ?? Infinity) > now())
    for (const link of links) {
        link.set("thruDate", ec.user.nowTimestamp)
        link.update()
    }
    return links.length
}
// Whether a link of the party's calendars opens anything
const opensFor = partyId => !ownerClosed(partyId)
// The calendars of a party that is merged into another, before its accounts go there (DuplicateServices merge#Parties): what a closed
// account of either ended stays ended, whatever accounts the kept party has then, and its own default calendar stays the default. A
// team's working hours are on the first made of its resource calendars (TimeZones.js scheduleCalendarId): with hours of its own the kept
// team keeps those, and a resource calendar of the merged one that was made before them stays where it is.
function merge(toPartyId, fromPartyId) {
    for (const partyId of [toPartyId, fromPartyId]) if (ownerClosed(partyId)) endLinksOf(partyId)
    const hasDefault = find(CALENDAR, {ownerPartyId: toPartyId, isDefault: "Y"}).count() > 0
    const hoursId = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js").scheduleCalendarId(toPartyId)
    const hoursMade = hoursId ? timeOf(find(CALENDAR, {calendarId: hoursId}).one().createdDate) : null
    const calendars = Array.from(find(CALENDAR, {ownerPartyId: fromPartyId}).list()).filter(
        row => row.calendarKindEnumId !== "CalkResource" || hoursMade == null || timeOf(row.createdDate) > hoursMade
    )
    for (const calendar of calendars) {
        calendar.set("ownerPartyId", toPartyId)
        if (hasDefault && calendar.isDefault === "Y") calendar.set("isDefault", "N")
        calendar.update()
    }
    mergeShares(toPartyId, fromPartyId)
    return calendars.length
}
// The calendars shared with the merged party by name are shared with the kept one: of two shares of a calendar the higher permission
// stays, and a person needs none for a calendar of their own. An organization does: it opens its own calendar to its people.
const LEVELS = ["CalpFreeBusy", "CalpView", "CalpEdit", "CalpManage"]
function mergeShares(toPartyId, fromPartyId) {
    const level = share => LEVELS.indexOf(share.permissionEnumId)
    const current = partyId =>
        Array.from(find(SHARE, {partyId}).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).list())
    const end = share => {
        share.set("thruDate", ec.user.nowTimestamp)
        share.update()
    }
    const isPerson = !isOrganization(toPartyId)
    const kept = new Map(current(toPartyId).map(share => [share.calendarId, share]))
    for (const share of current(fromPartyId)) {
        const {calendarId} = share
        const other = kept.get(calendarId)
        const isOwn = isPerson && find(CALENDAR, {calendarId, ownerPartyId: toPartyId}).count() > 0
        if (isOwn || (other && level(other) >= level(share))) {
            end(share)
            continue
        }
        if (other) end(other)
        share.set("partyId", toPartyId)
        share.update()
        kept.set(calendarId, share)
    }
}
// After a UserAccount is made or changed. An error of this script while it ends the links undoes no closing, as they open nothing then
// in any case; a change that the database refuses, of the links as of the account, is refused with the closing as a whole, and whoever
// closes the account is told. An account opens again only with the links of before ended, and so does a new one of a person whose
// others are all closed.
function accountChanged(value, before) {
    const after = name => (value.isFieldGiven(name) ? value.get(name) : before?.[name])
    const partyId = after("partyId")
    if (!partyId || (before && !["disabled", "disabledDateTime", "terminateDate"].some(name => value.isFieldGiven(name)))) return
    const userId = after("userId")
    const is = closed(after)
    if (before && !is && !closed(name => before[name])) return
    const others = accountsOf(partyId).filter(account => account.userId !== userId)
    if ((!before && !others.length) || !others.every(isClosed) || isOrganization(partyId)) return
    const end = () => {
        const count = endLinksOf(partyId)
        if (count) ec.logger.info(count + " calendar link(s) ended with the account " + userId)
    }
    if (!is) return end()
    try {
        end()
    } catch (error) {
        ec.logger.error("The calendar links of the account " + userId + " were not ended: " + (error?.message || error))
    }
}

;({read, openShare, accountChanged, opensFor, merge})
