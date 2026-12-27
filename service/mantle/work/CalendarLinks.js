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
const {find} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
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
// Whether the party is a person who can sign in, and so looks after their calendars themselves
const looksAfterOwn = partyId => !!partyId && !isOrganization(partyId) && !accountsOf(partyId).every(isClosed)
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
// party's working hours are on the first made of its resource calendars (TimeZones.js scheduleCalendarId), and the kept one's stay its
// own: a resource calendar of the merged one that was made before is a shared one from then on.
// {count, others}: how many went there, and of these the names of the former default calendars that go to a new owner when the person
// leaves, as a default one does not (CalendarOwners.js).
function merge(toPartyId, fromPartyId) {
    for (const partyId of [toPartyId, fromPartyId]) if (ownerClosed(partyId)) endLinksOf(partyId)
    const hasDefault = find(CALENDAR, {ownerPartyId: toPartyId, isDefault: "Y"}).count() > 0
    const hoursId = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js").scheduleCalendarId(toPartyId)
    const hoursMade = hoursId ? timeOf(find(CALENDAR, {calendarId: hoursId}).one().createdDate) : null
    const calendars = Array.from(find(CALENDAR, {ownerPartyId: fromPartyId}).list())
    const former = hasDefault ? calendars.filter(calendar => calendar.isDefault === "Y") : []
    for (const calendar of calendars) {
        calendar.set("ownerPartyId", toPartyId)
        if (calendar.calendarKindEnumId === "CalkResource" && hoursMade != null && timeOf(calendar.createdDate) <= hoursMade)
            calendar.set("calendarKindEnumId", "CalkShared")
        if (hasDefault && calendar.isDefault === "Y") calendar.set("isDefault", "N")
        calendar.update()
    }
    mergeShares(toPartyId, fromPartyId)
    const {goesOn} = ec.resource.script("component://mr-mantle/service/mantle/work/CalendarOwners.js")
    const others = former.filter(row => goesOn(row)).map(({calendarName, calendarId}) => calendarName || calendarId)
    return {count: calendars.length, others}
}
// The calendars shared with the merged party by name are shared with the kept one. A share that another covers, with the same or a
// higher permission for as long, ends, so two of one calendar may stay (share#Calendar makes them one). A person needs none for a
// calendar of their own. An organization does: it opens its own calendar to its people.
const LEVELS = ["CalpFreeBusy", "CalpView", "CalpEdit", "CalpManage"]
function mergeShares(toPartyId, fromPartyId) {
    const level = share => LEVELS.indexOf(share.permissionEnumId)
    const ends = share => timeOf(share.thruDate) ?? Infinity
    const begins = share => timeOf(share.fromDate) ?? 0
    // those that have not ended, one that begins later too
    const live = partyId => Array.from(find(SHARE, {partyId}).list()).filter(share => ends(share) > Math.max(now(), begins(share)))
    const end = share => {
        share.set("thruDate", ec.user.nowTimestamp)
        share.update()
    }
    // whether a says all that b does, for as long as b
    const covers = (a, b) => level(a) >= level(b) && begins(a) <= Math.max(now(), begins(b)) && ends(a) >= ends(b)
    const isPerson = !isOrganization(toPartyId)
    const kept = live(toPartyId)
    for (const share of live(fromPartyId)) {
        const {calendarId} = share
        const isOwn = isPerson && find(CALENDAR, {calendarId, ownerPartyId: toPartyId}).count() > 0
        const others = kept.filter(other => other.calendarId === calendarId)
        if (isOwn || others.some(other => covers(other, share))) {
            end(share)
            continue
        }
        for (const other of others) if (covers(share, other)) end(other)
        share.set("partyId", toPartyId)
        share.update()
        kept.push(share)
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

;({read, openShare, accountChanged, opensFor, isClosed, isOrganization, looksAfterOwn, merge})
