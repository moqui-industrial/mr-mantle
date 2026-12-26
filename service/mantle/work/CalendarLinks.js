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
// After a UserAccount is made or changed. A closing stands whatever comes of the links, which open nothing then in any case; an
// account opens again only with those of before ended, and so does a new one of a person whose others are all closed.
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

;({read, openShare, accountChanged})
