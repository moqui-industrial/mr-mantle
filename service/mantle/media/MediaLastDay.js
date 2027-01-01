// The last day of a share of Media and of an offered folder (mr-home plan/design-media.md §8): a day of the household, in its time zone, as that of a guest is
// (party/Household.js lastDayOf), and so the same one for whoever chooses or reads it, wherever they are. What a person has of their own has the days of the household
// where they live. Days are text, yyyy-MM-dd. CC0 plus patent grant.
const {one, denied, addDays, ms} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")

// The time zone of a library's or a collection's household, by its row; of an offer, which has its household, the same
function zoneOf({organizationPartyId, ownerUserId}) {
    const partyId = !organizationPartyId && ownerUserId ? one("moqui.security.UserAccount", {userId: ownerUserId})?.partyId : null
    const home = households.membershipsOf(partyId).find(row => row.memberKindEnumId !== "HmkGuest")
    return zones.organizationZone(organizationPartyId || home?.organizationPartyId || households.mode()?.householdPartyId || null)
}
// The day of an end that a row has, null for none
const lastDayOf = (thruDate, place) => (thruDate ? zones.dayIn(ms(thruDate) - 1, zoneOf(place)) : null)
// The end of what lasts through a day, null for none
function endOf(day, place) {
    if (!day) return null
    const end = /^\d{4}-\d{2}-\d{2}$/.test(day) ? zones.dayStart(addDays(day, 1), zoneOf(place)) : null
    return end || denied("DATE_UNKNOWN", ec.l10n.localize("Choose a day"))
}

;({lastDayOf, endOf})
