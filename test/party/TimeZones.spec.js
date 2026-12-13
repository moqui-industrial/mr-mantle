// The time zones of organizations, facilities and events (service/mantle/party/TimeZones.js) and the book day counted in
// them (EntityLib.bookDay): an organization's own setting, else its working-hours calendar's, else the zone of the party above
// it, else the instance's default, never the zone of the user who asks; a facility's own or an ancestor's, else its owner
// organization's; an event's organizer counts only for a viewer who works in one of the organizer's organizations. Two users
// in different zones count the same book day for a record. New spec, no Groovy original.
const ZONES = "component://mr-mantle/service/mantle/party/TimeZones.js"
const LIB = "component://mr-mantle/service/mantle/ledger/EntityLib.js"
const zones = () => ec.resource.script(ZONES)
const create = (entity, fields) => ec.entity.makeValue(entity).setAll(fields).create()
let savedZone = null

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        savedZone = ec.user.userAccount?.timeZone || null
        ec.artifactExecution.disableAuthz()
        try {
            // an internal organization, one rolling up to it, and its people
            create("mantle.party.Party", {partyId: "TZS_ORG", partyTypeEnumId: "PtyOrganization"})
            create("mantle.party.Organization", {partyId: "TZS_ORG", organizationName: "Zones Spec Org"})
            create("mantle.party.PartyRole", {partyId: "TZS_ORG", roleTypeId: "OrgInternal"})
            create("mantle.party.Party", {partyId: "TZS_SUB", partyTypeEnumId: "PtyOrganization"})
            create("mantle.party.Organization", {partyId: "TZS_SUB", organizationName: "Zones Spec Sub"})
            create("mantle.party.PartyRole", {partyId: "TZS_SUB", roleTypeId: "OrgInternal"})
            create("mantle.party.PartyRelationship", {partyRelationshipId: "TZS_SUB_ROLLUP", relationshipTypeEnumId: "PrtOrgRollup",
                fromPartyId: "TZS_SUB", fromRoleTypeId: "OrgInternal", toPartyId: "TZS_ORG", toRoleTypeId: "OrgInternal", fromDate: new Date(0)})
            for (const [partyId, zone] of [["TZS_LONDONER", "Europe/London"], ["TZS_COLLEAGUE", null], ["TZS_OUTSIDER", null]]) {
                create("mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
                create("mantle.party.Person", {partyId, firstName: "Zones", lastName: partyId})
                create("moqui.security.UserAccount", {userId: partyId, username: partyId.toLowerCase(), partyId, timeZone: zone})
            }
            for (const partyId of ["TZS_LONDONER", "TZS_COLLEAGUE"])
                create("mantle.party.PartyRelationship", {partyRelationshipId: partyId + "_EMP", relationshipTypeEnumId: "PrtEmployee",
                    fromPartyId: partyId, fromRoleTypeId: "Employee", toPartyId: "TZS_ORG", toRoleTypeId: "OrgEmployer", fromDate: new Date(0)})
            // a site the organization owns, with a room inside
            create("mantle.facility.Facility", {facilityId: "TZS_SITE", facilityName: "Zones Spec Site", ownerPartyId: "TZS_ORG"})
            create("mantle.facility.Facility", {facilityId: "TZS_ROOM", facilityName: "Zones Spec Room", parentFacilityId: "TZS_SITE"})
        } finally { ec.artifactExecution.enableAuthz() }
    },
    cleanupSpec() {
        login("john.doe")
        if (savedZone) ec.user.setTimeZone(savedZone)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() },
})

feature("an organization's zone: its setting, else its working-hours calendar's, else the instance's default, never the user's", {
    when() {
        ec.user.setTimeZone("Asia/Tokyo")
        const none = zones().organizationZone("TZS_ORG")
        create("mantle.work.calendar.Calendar", {calendarId: "TZS_HOURS", ownerPartyId: "TZS_ORG", calendarName: "Zones Spec Hours",
            calendarKindEnumId: "CalkResource", timeZone: "America/Denver"})
        zones().forget()
        const calendar = zones().organizationZone("TZS_ORG")
        call("mantle.party.PartyServices.store#PartySetting", {partyId: "TZS_ORG", partySettingTypeId: "OrganizationTimeZone", settingValue: "America/Chicago"})
        // the zones found are kept for the run, in each module instance: the service forgot its own, the spec forgets its own
        zones().forget()
        const setting = zones().organizationZone("TZS_ORG")
        const sub = zones().organizationZone("TZS_SUB")
        let refused = null
        try {
            call("mantle.party.PartyServices.store#PartySetting", {partyId: "TZS_ORG", partySettingTypeId: "OrganizationTimeZone", settingValue: "Mars/Olympus"})
        } catch (e) { refused = String(e.message) }
        ec.message.clearErrors()
        const kept = ec.entity.find("mantle.party.PartySetting").condition({partyId: "TZS_ORG", partySettingTypeId: "OrganizationTimeZone"}).one()?.settingValue
        return {none, calendar, setting, sub, refused, kept, defaultZone: ec.user.defaultTimeZone || "UTC"}
    },
    then(r) {
        r.none == r.defaultZone
        r.calendar == "America/Denver"
        r.setting == "America/Chicago"
        // a sub-organization with no zone of its own takes the one it rolls up to
        r.sub == "America/Chicago"
        r.refused != null && r.refused.includes("not a time zone")
        r.kept == "America/Chicago"
    },
})

feature("a facility's zone: its own or an ancestor's, else its owner organization's; maintenance's chain assumes none", {
    when() {
        const chainBefore = zones().facilityChainZone("TZS_ROOM")
        const roomBefore = zones().facilityZone("TZS_ROOM")
        ec.entity.find("mantle.facility.Facility").condition("facilityId", "TZS_SITE").one().set("timeZone", "Europe/Paris").update()
        zones().forget()
        const chainAfter = zones().facilityChainZone("TZS_ROOM")
        const roomAfter = zones().facilityZone("TZS_ROOM")
        return {chainBefore, roomBefore, chainAfter, roomAfter}
    },
    then(r) {
        r.chainBefore == null
        r.roomBefore == "America/Chicago"
        r.chainAfter.timeZone == "Europe/Paris" && r.chainAfter.inherited && r.chainAfter.fromFacilityId == "TZS_SITE"
        r.roomAfter == "Europe/Paris"
    },
})

feature("users in different zones count the same book day for a record of an organization", {
    when() {
        const lib = ec.resource.script(LIB)
        // 03:30 UTC on March 10 is 22:30 on March 9 in Chicago (CDT), 12:30 on March 10 in Tokyo
        const stamp = new Date(Date.UTC(2026, 2, 10, 3, 30))
        ec.user.setTimeZone("Asia/Tokyo")
        const inTokyo = lib.bookDay(null, stamp, "TZS_ORG")
        const tokyoToday = lib.todayOf("TZS_ORG")
        ec.user.setTimeZone("America/Chicago")
        const inChicago = lib.bookDay(null, stamp, "TZS_ORG")
        const chicagoToday = lib.todayOf("TZS_ORG")
        const dated = lib.bookDay("2026-03-12", stamp, "TZS_ORG")
        const noOrganization = lib.bookDay(null, stamp, null)
        const expectedDefault = zones().dayIn(stamp.getTime(), ec.user.defaultTimeZone || "UTC")
        const start = lib.dayStartOf("2026-03-09", "TZS_ORG")
        const invoiceOrg = lib.internalOrganizationOf({fromPartyId: "TZS_ORG", toPartyId: "TZS_OUTSIDER"})
        const billOrg = lib.internalOrganizationOf({fromPartyId: "TZS_OUTSIDER", toPartyId: "TZS_SUB"})
        return {inTokyo, inChicago, tokyoToday, chicagoToday, dated, noOrganization, expectedDefault, start, invoiceOrg, billOrg}
    },
    then(r) {
        r.inTokyo == "2026-03-09" && r.inChicago == "2026-03-09"
        r.tokyoToday == r.chicagoToday
        r.dated == "2026-03-12"
        r.noOrganization == r.expectedDefault
        // midnight in Chicago (CDT) is 05:00 UTC
        new Date(Number(r.start)).toISOString() == "2026-03-09T05:00:00.000Z"
        r.invoiceOrg == "TZS_ORG" && r.billOrg == "TZS_SUB"
    },
})

feature("an event's home zone: its recurrence's, its room's, its calendar's, else its organizer's for a colleague only", {
    when() {
        const z = zones()
        const of = fields => z.eventHomeZone(Object.assign({ownerPartyId: "TZS_LONDONER", viewerPartyId: "TZS_COLLEAGUE"}, fields))
        return {
            recurrence: of({recurrenceZone: "Asia/Kolkata", facilityId: "TZS_ROOM", calendarZone: "America/Denver"}),
            room: of({facilityId: "TZS_ROOM", calendarZone: "America/Denver"}),
            calendar: of({calendarZone: "America/Denver"}),
            colleague: of({}),
            outsider: of({viewerPartyId: "TZS_OUTSIDER"}),
            nobody: z.eventHomeZone({ownerPartyId: "TZS_OUTSIDER", viewerPartyId: "TZS_COLLEAGUE"})
        }
    },
    then(r) {
        r.recurrence == "Asia/Kolkata"
        r.room == "Europe/Paris"
        r.calendar == "America/Denver"
        // a colleague in the organizer's organization sees the organizer's own zone; anyone else the organization's
        r.colleague == "Europe/London"
        r.outsider == "America/Chicago"
        // an organizer with no organization gives no zone
        r.nobody == null
    },
})

feature("calendar periods: a subscription step a month after January 31 is February 28, and a day keeps the wall time", {
    when() {
        const timing = ec.resource.script("component://mr-mantle/service/mantle/product/SubscriptionTiming.js")
        const z = zones()
        // a subscription of no product counts in the instance's default zone
        const thru = Date.UTC(2026, 0, 31, 10)
        const revoke = timing.after({thruDate: String(thru), productId: null}, 1, "TF_mon")
        const unknownUnit = timing.after({thruDate: String(thru), productId: null}, 2, "TF_fortnight")
        // a day across Chicago's spring change keeps 09:00 there: 23 hours
        const before = Number(String(ec.l10n.parseTimestamp("2026-03-07 09:00", "yyyy-MM-dd HH:mm", null, "America/Chicago")))
        const after = Number(String(z.plusPeriod(String(before), 1, "TF_day", "America/Chicago")))
        return {revoke, unknownUnit, thru, before, after, dayText: z.plusPeriod("2026-12-13", 12, "TF_day")}
    },
    then(r) {
        new Date(r.revoke).toISOString() == "2026-02-28T10:00:00.000Z"
        // an unknown unit counts in days, as it always did
        r.unknownUnit - r.thru == 2 * 86400000
        r.after - r.before == 23 * 3600000
        r.dayText == "2026-12-25"
    },
})
