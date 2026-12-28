// The time zones of organizations, facilities and days: one resolver for the work an organization or a facility does, so
// two people in different zones count the same day and the same hours for it.
//
// - An organization's zone: its OrganizationTimeZone setting (an organization default, Admin › Organizations), else its
//   working-hours calendar's (a resource calendar it owns, as BusinessTime counts business time on), else the zone of the
//   party above it (its owner, Party.ownerPartyId, or the organization it rolls up to, PrtOrgRollup), else the instance's
//   default (instance@default-time-zone). The zone of the user who asks never counts.
// - A facility's zone: its own, else its nearest ancestor's (facilityChainZone, the maintenance rule: no zone is assumed
//   there), else its owner organization's (facilityZone).
//
// The module imports no other: EntityLib and BusinessTime load it. Settings, parties and facilities are read through the
// entity cache, which every write clears; a working-hours calendar's zone (Calendar is never cached) and the organizations a
// person works in are kept for the rest of the run (the request, job or call), and forget() drops them.
const FACILITY = "mantle.facility.Facility"
const CALENDAR = "mantle.work.calendar.Calendar"
const SETTING_TYPE = "OrganizationTimeZone"
const facilityDepth = 12
const ownerDepth = 8
const known = new Map()

const {blank} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
// reads without artifact authorization (a zone is needed whoever asks, and says nothing about the record), through the
// entity cache
const one = (entity, conditions) => ec.entity.find(entity).condition(conditions).useCache(true).disableAuthz().one()
const remembered = (key, make) => {
    if (known.has(key)) return known.get(key)
    const value = make()
    known.set(key, value)
    return value
}

// The instance's default zone (instance@default-time-zone, UTC when the conf names none).
function defaultZone() {
    return ec.user.defaultTimeZone || "UTC"
}
// Whether text names a time zone the server knows (an IANA name such as America/Chicago).
function isZone(text) {
    if (blank(text)) return false
    const zones = remembered("zones", () => new Set(Array.from(ec.l10n.getAvailableTimeZones() || []).map(String)))
    return zones.has(String(text).trim())
}
// A zone's place for a label: the city of its IANA name (America/New_York is New York), else the name.
function zoneLabel(zone) {
    if (blank(zone)) return ""
    const parts = String(zone).split("/")
    return parts[parts.length - 1].replace(/_/g, " ")
}
// The resource calendar a party's working hours are kept on (BusinessTime's schedule calendar): the oldest it owns.
function scheduleCalendarId(partyId) {
    if (!partyId) return null
    const calendar = Array.from(
        ec.entity
            .find(CALENDAR)
            .condition({ownerPartyId: partyId, calendarKindEnumId: "CalkResource"})
            .disableAuthz()
            .orderBy("createdDate")
            .limit(1)
            .list()
    )[0]
    return calendar?.calendarId || null
}
// The zone an organization's OrganizationTimeZone setting names, only when set (for a choice that otherwise falls to each
// viewer, as Insights' display zone); null when it has none.
function settingZone(partyId) {
    if (blank(partyId)) return null
    const setting = one("mantle.party.PartySetting", {partyId, partySettingTypeId: SETTING_TYPE})
    return setting && isZone(setting.settingValue) ? String(setting.settingValue).trim() : null
}
// A party's own zone: its setting, else its working-hours calendar's (kept for the run); null when it has neither.
function ownZone(partyId) {
    const setting = settingZone(partyId)
    if (setting) return setting
    return remembered("calendar:" + partyId, () => {
        const calendarId = scheduleCalendarId(partyId)
        const zone = calendarId
            ? ec.entity.find(CALENDAR).condition({calendarId}).disableAuthz().one()?.timeZone
            : null
        return isZone(zone) ? String(zone).trim() : null
    })
}
// The party above one: its owner (Party.ownerPartyId, when another), else the organization it rolls up to now (PrtOrgRollup).
function partyAbove(partyId) {
    const owner = one("mantle.party.Party", {partyId})?.ownerPartyId
    if (owner && owner !== partyId && owner !== "_NA_") return owner
    const now = Number(ec.user.nowTimestamp)
    const rollup = Array.from(
        ec.entity
            .find("mantle.party.PartyRelationship")
            .condition({fromPartyId: partyId, relationshipTypeEnumId: "PrtOrgRollup"})
            .useCache(true)
            .disableAuthz()
            .list()
    ).find(row => (row.fromDate == null || Number(row.fromDate) <= now) && (row.thruDate == null || Number(row.thruDate) > now))
    return rollup?.toPartyId || null
}
// An organization's zone someone set: its own, else that of the party above it (its owner, or the organization it rolls up
// to); null when none of them has one (for what is shown beside the user's own times, where the instance's default is noise).
function knownOrganizationZone(partyId) {
    if (blank(partyId)) return null
    const seen = new Set()
    let id = String(partyId)
    for (let depth = 0; id && id !== "_NA_" && !seen.has(id) && depth < ownerDepth; depth++) {
        seen.add(id)
        const zone = ownZone(id)
        if (zone) return zone
        id = partyAbove(id)
    }
    return null
}
// An organization's zone (knownOrganizationZone), else the instance's default: the zone its days are counted in.
function organizationZone(partyId) {
    return knownOrganizationZone(partyId) || defaultZone()
}
// Whether a party is an organization (a party of type PtyOrganization).
function isOrganization(partyId) {
    if (blank(partyId)) return false
    return one("mantle.party.Party", {partyId})?.partyTypeEnumId === "PtyOrganization"
}
// A facility's own zone or its nearest ancestor's, with where it came from ({timeZone, inherited, fromFacilityId}); null
// when none in its ancestry has one (impl-maintenance P2, F16: maintenance assumes no zone).
function facilityChainZone(facilityId) {
    if (blank(facilityId)) return null
    const seen = new Set()
    let id = facilityId
    for (let depth = 0; id && !seen.has(id) && depth < facilityDepth; depth++) {
        seen.add(id)
        const facility = one(FACILITY, {facilityId: id})
        if (!facility) return null
        if (facility.timeZone) return {timeZone: facility.timeZone, inherited: id !== facilityId, fromFacilityId: id}
        id = facility.parentFacilityId
    }
    return null
}
// A facility's zone someone set: its own or an ancestor's, else that of the organization that owns it (or its nearest
// owning ancestor); null when none is set.
function knownFacilityZone(facilityId) {
    if (blank(facilityId)) return null
    const chain = facilityChainZone(facilityId)
    if (chain) return chain.timeZone
    const seen = new Set()
    let id = facilityId
    for (let depth = 0; id && !seen.has(id) && depth < facilityDepth; depth++) {
        seen.add(id)
        const facility = one(FACILITY, {facilityId: id})
        if (!facility) break
        if (facility.ownerPartyId) return knownOrganizationZone(facility.ownerPartyId)
        id = facility.parentFacilityId
    }
    return null
}
// A facility's zone (knownFacilityZone), else the instance's default: the zone its days are counted in.
function facilityZone(facilityId) {
    return knownFacilityZone(facilityId) || defaultZone()
}
// The internal organizations a party works in (PartyServices.get#PartyInternalOrgIds) that the request may know: the businesses, or
// the household in use. Remembered for the run, by the household in use as a run may enter one after another.
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const inUse = () => (households.mode() ? "home:" + (households.mode().householdPartyId || "") + "|" : "")
function internalOrganizationsOf(partyId) {
    if (blank(partyId)) return []
    return remembered("orgsOf:" + inUse() + partyId, () =>
        households
            .inMode(
                ec.service
                    .sync()
                    .name("mantle.party.PartyServices.get#PartyInternalOrgIds")
                    .parameters({partyId})
                    .disableAuthz()
                    .call()?.userOrgIds
            )
            .map(String)
    )
}
// An organizer's zone as a viewer sees it: the organizer's own (their account's) when the viewer works in one of the
// organizer's internal organizations, else the zone set for the organizer's first organization; null when none is.
function organizerZone(ownerPartyId, viewerPartyId) {
    if (blank(ownerPartyId)) return null
    return remembered("organizer:" + inUse() + ownerPartyId + "|" + (viewerPartyId || ""), () => {
        const theirs = internalOrganizationsOf(ownerPartyId)
        const shared = !blank(viewerPartyId) && internalOrganizationsOf(viewerPartyId).some(id => theirs.includes(id))
        if (shared) {
            const own = Array.from(
                ec.entity.find("moqui.security.UserAccount").condition({partyId: ownerPartyId}).disableAuthz().list()
            )
                .map(row => row.timeZone)
                .find(zone => isZone(zone))
            if (own) return String(own).trim()
        }
        return theirs.length ? knownOrganizationZone(theirs[0]) : null
    })
}
// An event's home zone, where its times are local: its recurrence's, else its room's (knownFacilityZone), else its
// calendar's, else its organizer's as the viewer sees it (organizerZone); null when none was set anywhere.
function eventHomeZone({recurrenceZone, facilityId, calendarZone, ownerPartyId, viewerPartyId}) {
    if (isZone(recurrenceZone)) return String(recurrenceZone).trim()
    const room = blank(facilityId) ? null : knownFacilityZone(facilityId)
    if (room) return room
    if (isZone(calendarZone)) return String(calendarZone).trim()
    return organizerZone(ownerPartyId, viewerPartyId)
}
// The epoch millis of an instant: a number, epoch millis text (a timestamp in a script), a Date or date text.
function millisOf(instant) {
    if (typeof instant === "number") return instant
    const text = String(instant).trim()
    return /^-?\d+$/.test(text) ? Number(text) : new Date(instant).getTime()
}
// The day (yyyy-MM-dd) of an instant (millis, a Date or a Timestamp) in a zone (none: the instance's default).
function dayIn(instant, zone) {
    if (instant == null || instant === "") return ""
    const millis = millisOf(instant)
    if (!Number.isFinite(millis)) return ""
    return ec.l10n.format(new Date(millis), "yyyy-MM-dd", null, zone || defaultZone())
}
// Wall-clock text (yyyy-MM-dd HH:mm) of an instant in a zone (none: the instance's default).
function wallIn(instant, zone) {
    if (instant == null || instant === "") return ""
    const millis = millisOf(instant)
    if (!Number.isFinite(millis)) return ""
    return ec.l10n.format(new Date(millis), "yyyy-MM-dd HH:mm", null, zone || defaultZone())
}
// The start of a day (yyyy-MM-dd) in a zone (none: the instance's default), a Timestamp.
function dayStart(day, zone) {
    if (blank(day)) return null
    return ec.l10n.parseTimestamp(String(day).substring(0, 10) + " 00:00:00", "yyyy-MM-dd HH:mm:ss", null, zone || defaultZone())
}
// A timestamp (or a yyyy-MM-dd day, given back as day text) moved by an amount of a time unit (TF_day, TF_mon, day, month):
// exact below a day, on the calendar from a day up in a zone (none: the instance's default, never the user's) -
// ec.l10n.addPeriod, for the dates of an organization's or a facility's work.
function plusPeriod(value, amount, uomId, zone) {
    return ec.l10n.addPeriod(value, amount, uomId, zone || defaultZone())
}
// Forget the zones found in this run, after a zone changes.
function forget() {
    for (const key of Array.from(known.keys())) if (key !== "zones") known.delete(key)
}

;({
    SETTING_TYPE,
    defaultZone,
    isZone,
    zoneLabel,
    scheduleCalendarId,
    settingZone,
    knownOrganizationZone,
    organizationZone,
    isOrganization,
    facilityChainZone,
    knownFacilityZone,
    facilityZone,
    internalOrganizationsOf,
    organizerZone,
    eventHomeZone,
    dayIn,
    wallIn,
    dayStart,
    plusPeriod,
    forget
})
