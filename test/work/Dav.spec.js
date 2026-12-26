// CalDAV and CardDAV over Mantle (mantle.work.CalendarDavServices, mantle.party.ContactDavServices): the framework's DAV
// server (org.moqui.resource.DavServices.serve#DavRequest, as a phone sends each request, with an app password) finds the
// user's calendars, tasks and contact books, reads events and tasks as CalDAV objects and contacts as vCards, writes
// what a phone writes (new, changed, deleted, with entity tags), and refuses what the user may not change. New spec.
const hour = 3600000
const day = 24 * hour
const dayStart = Date.UTC(2027, 5, 7, 5, 0, 0)
const DAV = "org.moqui.resource.DavServices.serve#DavRequest"
const s = {}

spec({
    stepwise: true,
    // the real clock: each DAV request runs in a context of its own, as on a server, which has no effective time of the spec
    setupSpec() { login("john.doe") },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    },
})

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
function base64(text) {
    const bytes = Array.from(unescape(encodeURIComponent(text))).map((ch) => ch.charCodeAt(0))
    let out = ""
    for (let i = 0; i < bytes.length; i += 3) {
        const [a, b, c] = [bytes[i], bytes[i + 1], bytes[i + 2]]
        const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0)
        out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (b == null ? "=" : B64[(n >> 6) & 63]) + (c == null ? "=" : B64[n & 63])
    }
    return out
}
// one request as the phone sends it, in a context of its own with authorization on, so the adapters' own grants are what
// lets the user in
const dav = (method, path, body, headers) => call(DAV, { method, path, body: body ?? null,
    headers: Object.assign({ Authorization: `Basic ${base64(`dv.ana:${s.password}`)}` }, headers || {}) })
const report = (path, xml) => dav("REPORT", path, xml, { Depth: "1" })
const etagOf = (response) => response.headers.ETag || response.headers.etag
const between = (text, open, close) => {
    const start = text.indexOf(open)
    if (start < 0) return null
    const end = text.indexOf(close, start + open.length)
    return end < 0 ? null : text.substring(start + open.length, end)
}
const unescapeXml = (text) => String(text).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&")
const QUERY_EVENTS = `<?xml version="1.0"?><C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
    <D:prop><D:getetag/><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT">
    <C:time-range start="20270601T000000Z" end="20270701T000000Z"/></C:comp-filter></C:comp-filter></C:filter></C:calendar-query>`
const QUERY_TODOS = `<?xml version="1.0"?><C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
    <D:prop><D:getetag/><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VTODO"/>
    </C:comp-filter></C:filter></C:calendar-query>`
const PROPFIND_CTAG = `<?xml version="1.0"?><D:propfind xmlns:D="DAV:" xmlns:CS="http://calendarserver.org/ns/"><D:prop>
    <D:resourcetype/><D:displayname/><CS:getctag/></D:prop></D:propfind>`
const ics = (uid, summary, startText, endText, extra) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Spec//EN", "BEGIN:VEVENT",
    `UID:${uid}`, `DTSTAMP:20270601T000000Z`, `DTSTART:${startText}`, `DTEND:${endText}`, `SUMMARY:${summary}`].concat(extra || [],
    ["END:VEVENT", "END:VCALENDAR", ""]).join("\r\n")
const vcard = (uid, given, family, lines) => ["BEGIN:VCARD", "VERSION:3.0", `UID:${uid}`, `FN:${given} ${family}`, `N:${family};${given};;;`]
        .concat(lines || [], ["END:VCARD", ""]).join("\r\n")

feature("a user with an app password, a default calendar with an event, a task and a contact book", {
    when() {
        s.partyId = call("mantle.party.PartyServices.create#Person", { firstName: "Ana", lastName: "Davspec" }).partyId
        s.userId = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId: s.partyId, emailAddress: "dv.ana@example.com",
                username: "dv.ana", newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!", timeZone: "America/Chicago" }).userId
        login("dv.ana", "Lantern-quartz-41!")
        try {
            s.password = call("org.moqui.impl.UserServices.create#UserAppPassword", { name: "Ana's phone", scope: "dav" }).password
            s.calendarId = call("mantle.work.CalendarServices.ensure#UserDefaultCalendar", {}).calendarId
            s.eventId = call("mantle.work.EventServices.create#Event", { workEffortName: "Planning review", calendarId: s.calendarId,
                    statusId: "WeApproved", estimatedStartDate: new Date(dayStart + 10 * hour), estimatedCompletionDate: new Date(dayStart + 11 * hour) }).workEffortId
            s.taskId = call("mantle.work.TaskServices.create#SimpleTask", { workEffortName: "Send the minutes", assignToPartyId: s.partyId,
                    estimatedCompletionDate: new Date(dayStart + 2 * day + 17 * hour) }).workEffortId
            s.bookId = call("mantle.party.ContactBookServices.ensure#UserDefaultContactBook", {}).contactBookId
        } finally { login("john.doe") }
        return {}
    },
    then() {
        s.password.length == 34
        s.calendarId != null
        s.eventId != null
        s.taskId != null
        s.bookId != null
    },
})

feature("discovery: the principal names the calendar and address book homes, the homes list the collections with ctags", {
    when() {
        const principal = dav("PROPFIND", "/dav/principals/dv.ana/", null, { Depth: "0" })
        const calendars = dav("PROPFIND", "/dav/calendars/dv.ana/", PROPFIND_CTAG, { Depth: "1" })
        const books = dav("PROPFIND", "/dav/addressbooks/dv.ana/", PROPFIND_CTAG, { Depth: "1" })
        const wrongPassword = call(DAV, { method: "PROPFIND", path: "/dav/", headers: { Authorization: `Basic ${base64("dv.ana:Lantern-quartz-41!")}` } })
        const other = dav("PROPFIND", "/dav/calendars/john.doe/", null, { Depth: "1" })
        s.calendarCtag = between(calendars.body.substring(calendars.body.indexOf(`/${s.calendarId}/`)), "<CS:getctag>", "</CS:getctag>")
        return { principal, calendars, books, wrongPassword, other }
    },
    then({ principal, calendars, books, wrongPassword, other }) {
        principal.status == 207
        principal.body.includes("<C:calendar-home-set><D:href>/dav/calendars/dv.ana/</D:href>")
        principal.body.includes("<CR:addressbook-home-set><D:href>/dav/addressbooks/dv.ana/</D:href>")
        principal.body.includes("mailto:dv.ana@example.com")
        calendars.status == 207
        calendars.body.includes(`/dav/calendars/dv.ana/${s.calendarId}/`)
        calendars.body.includes("<C:calendar/>")
        calendars.body.includes("/dav/calendars/dv.ana/tasks/")
        s.calendarCtag != null
        books.status == 207
        books.body.includes(`/dav/addressbooks/dv.ana/${s.bookId}/`)
        books.body.includes("<CR:addressbook/>")
        wrongPassword.status == 401
        other.status == 404
    },
})

feature("a calendar query returns the event as a calendar object: no METHOD, the series by its name; an all day event in its days only", {
    when() {
        const found = report(`/dav/calendars/dv.ana/${s.calendarId}/`, QUERY_EVENTS)
        const data = unescapeXml(between(found.body, "<C:calendar-data>", "</C:calendar-data>") || "")
        const outside = report(`/dav/calendars/dv.ana/${s.calendarId}/`, QUERY_EVENTS.replace("20270601T000000Z", "20280101T000000Z")
                .replace("20270701T000000Z", "20280201T000000Z"))
        login("dv.ana", "Lantern-quartz-41!")
        let trip
        try {
            trip = call("mantle.work.EventServices.create#Event", { workEffortName: "Trip", calendarId: s.calendarId, statusId: "WeApproved",
                    allDayStart: "2027-09-10", allDayEnd: "2027-09-12" }).workEffortId
        } finally { login("john.doe") }
        const tripIn = (first, next) => report(`/dav/calendars/dv.ana/${s.calendarId}/`, QUERY_EVENTS.replace("20270601T000000Z", first + "T000000Z")
                .replace("20270701T000000Z", next + "T000000Z")).body.includes(`${trip}.ics`)
        const days = [["20270905", "20270910"], ["20270905", "20270911"], ["20270912", "20270913"], ["20270914", "20270920"]].map(([first, next]) => tripIn(first, next))
        return { found, data, outside, days }
    },
    then({ found, data, outside, days }) {
        found.status == 207
        found.body.includes(`/dav/calendars/dv.ana/${s.calendarId}/${s.eventId}.ics`)
        data.includes("BEGIN:VEVENT")
        data.includes("SUMMARY:Planning review")
        !data.includes("METHOD:")
        !outside.body.includes(`${s.eventId}.ics`)
        days.join() == "false,true,true,false"
    },
})

feature("a phone's new event is stored by its UID under the phone's name, then changed with its tag and deleted", {
    when() {
        const path = `/dav/calendars/dv.ana/${s.calendarId}/phone-event-1.ics`
        const created = dav("PUT", path, ics("phone-event-1@example.com", "Dentist", "20270609T150000Z", "20270609T160000Z"), { "If-None-Match": "*" })
        const row = ec.entity.find("mantle.work.calendar.CalendarWorkEffortDetail").condition("calendarId", s.calendarId)
                .condition("universalId", "phone-event-1@example.com").one()
        const again = dav("PUT", path, ics("phone-event-1@example.com", "Dentist", "20270609T150000Z", "20270609T160000Z"), { "If-None-Match": "*" })
        const stale = dav("PUT", path, ics("phone-event-1@example.com", "Dentist moved", "20270610T150000Z", "20270610T160000Z"), { "If-Match": "\"stale\"" })
        const changed = dav("PUT", path, ics("phone-event-1@example.com", "Dentist moved", "20270610T150000Z", "20270610T160000Z"), { "If-Match": etagOf(created) })
        const moved = ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", row.workEffortId).one()
        const got = dav("GET", path)
        const calendars = dav("PROPFIND", "/dav/calendars/dv.ana/", PROPFIND_CTAG, { Depth: "1" })
        const ctag = between(calendars.body.substring(calendars.body.indexOf(`/${s.calendarId}/`)), "<CS:getctag>", "</CS:getctag>")
        const deleted = dav("DELETE", path, null, { "If-Match": etagOf(changed) })
        const after = ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", row.workEffortId).one()
        const gone = dav("GET", path)
        return { created, row, again, stale, changed, moved, got, ctag, deleted, after, gone }
    },
    then({ created, row, again, stale, changed, moved, got, ctag, deleted, after, gone }) {
        created.status == 201
        etagOf(created) != null
        row.davName == "phone-event-1.ics"
        row.workEffortName == "Dentist"
        row.ownerPartyId == s.partyId
        again.status == 412
        stale.status == 412
        changed.status == 204
        moved.workEffortName == "Dentist moved"
        etagOf(changed) != etagOf(created)
        got.status == 200
        got.body.includes("SUMMARY:Dentist moved")
        ctag != s.calendarCtag
        deleted.status == 204
        after.statusId == "WeCancelled"
        gone.status == 404
    },
})

feature("the Tasks collection: the user's task as a VTODO, a new one from the phone, and its completion", {
    when() {
        const found = report("/dav/calendars/dv.ana/tasks/", QUERY_TODOS)
        const path = "/dav/calendars/dv.ana/tasks/phone-todo-1.ics"
        const todo = (status) => ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VTODO", "UID:phone-todo-1", "SUMMARY:Buy stamps",
            "DUE;VALUE=DATE:20270611", `STATUS:${status}`].concat(status === "COMPLETED" ? ["COMPLETED:20270608T120000Z"] : [],
            ["END:VTODO", "END:VCALENDAR", ""]).join("\r\n")
        const created = dav("PUT", path, todo("NEEDS-ACTION"))
        const task = ec.entity.find("mantle.work.effort.WorkEffort").condition("universalId", "phone-todo-1").one()
        const assigned = ec.entity.find("mantle.work.effort.WorkEffortParty").condition("workEffortId", task.workEffortId).condition("partyId", s.partyId).one()
        const done = dav("PUT", path, todo("COMPLETED"))
        const completed = ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", task.workEffortId).one()
        const eventsAsked = report("/dav/calendars/dv.ana/tasks/", QUERY_EVENTS)
        return { found, created, task, assigned, done, completed, eventsAsked }
    },
    then({ found, created, task, assigned, done, completed, eventsAsked }) {
        found.status == 207
        found.body.includes(`/dav/calendars/dv.ana/tasks/${s.taskId}.ics`)
        found.body.includes("BEGIN:VTODO")
        found.body.includes("SUMMARY:Send the minutes")
        created.status == 201
        task.workEffortTypeEnumId == "WetTask"
        task.workEffortName == "Buy stamps"
        assigned != null
        done.status == 204
        completed.statusId == "WeComplete"
        completed.actualCompletionDate != null
        !eventsAsked.body.includes(".ics")
    },
})

feature("a phone's new card is a personal contact in the book; a changed card replaces its email; a deleted card goes", {
    when() {
        const path = `/dav/addressbooks/dv.ana/${s.bookId}/phone-card-1.vcf`
        const created = dav("PUT", path, vcard("phone-card-1", "Pat", "Phonebook", ["EMAIL;TYPE=HOME:pat.old@example.com"]))
        const member = ec.entity.find("mantle.party.contact.ContactBookParty").condition("contactBookId", s.bookId).condition("davName", "phone-card-1.vcf").one()
        const party = ec.entity.find("mantle.party.Party").condition("partyId", member.partyId).one()
        const got = dav("GET", path)
        const multiget = report(`/dav/addressbooks/dv.ana/${s.bookId}/`, `<?xml version="1.0"?><CR:addressbook-multiget xmlns:D="DAV:"
            xmlns:CR="urn:ietf:params:xml:ns:carddav"><D:prop><D:getetag/><CR:address-data/></D:prop>
            <D:href>/dav/addressbooks/dv.ana/${s.bookId}/phone-card-1.vcf</D:href><D:href>/dav/addressbooks/dv.ana/${s.bookId}/none.vcf</D:href></CR:addressbook-multiget>`)
        const changed = dav("PUT", path, vcard("phone-card-1", "Pat", "Phonebook", ["EMAIL;TYPE=HOME:pat.new@example.com", "TEL;TYPE=CELL:+1 312 555 0142"]),
                { "If-Match": etagOf(created) })
        const emails = Array.from(ec.entity.find("mantle.party.contact.PartyContactMechInfo").condition("partyId", member.partyId)
                .condition(ec.entity.conditionFactory.makeConditionDate("fromDate", "thruDate", null)).list())
                .filter((info) => info.contactMechTypeEnumId === "CmtEmailAddress").map((info) => info.infoString)
        const deleted = dav("DELETE", path)
        const left = ec.entity.find("mantle.party.contact.ContactBookParty").condition("contactBookId", s.bookId).condition("partyId", member.partyId)
                .condition(ec.entity.conditionFactory.makeConditionDate("fromDate", "thruDate", null)).one()
        return { created, member, party, got, multiget, changed, emails, deleted, left }
    },
    then({ created, member, party, got, multiget, changed, emails, deleted, left }) {
        created.status == 201
        member.davUid == "phone-card-1"
        party.privateOwnerUserId == s.userId
        got.status == 200
        got.body.includes("UID:phone-card-1")
        got.body.includes("pat.old@example.com")
        got.body.includes("VERSION:3.0")
        multiget.status == 207
        multiget.body.includes("FN:Pat Phonebook")
        multiget.body.includes("none.vcf</D:href><D:status>HTTP/1.1 404")
        changed.status == 204
        emails == ["pat.new@example.com"]
        deleted.status == 204
        left == null
    },
})

// mr-moqui plans/archive/Comms-Messaging2.md §4: a card's ORG and TITLE (a phone's company and job title) are the person's PrtContact
// relationship, which the card's own export reads back: a new title (the company named in another case) changes it, another
// company ends it for a new one, no company ends it; each changes the card's tag. An employee relationship to the company is
// never changed: a title it lacks goes on a PrtContact beside it, and its own title ends that one. Only the relationship the card
// carried follows it: a contact of another organization stays when a card changes its phone, and becomes the newest when
// a card names it, with its other relationships kept. A card stored otherwise than sent (its company in the stored case, the
// next organization once it left out its ORG) is answered with no ETag, so the phone fetches it, and a PUT of that changes
// nothing
feature("a card's company and title: a new title, another company ending the old relationship, none ending it; each a new tag", {
    when() {
        const cf = ec.entity.conditionFactory
        const path = `/dav/addressbooks/dv.ana/${s.bookId}/phone-card-org.vcf`
        const put = (previous, lines) => dav("PUT", path, vcard("phone-card-org", "Lee", "Worker", lines),
                previous && etagOf(previous) ? { "If-Match": etagOf(previous) } : {})
        const created = put(null, ["ORG:Dav Spec Widgets", "TITLE:Engineer"])
        const partyId = ec.entity.find("mantle.party.contact.ContactBookParty").condition("contactBookId", s.bookId)
                .condition("davName", "phone-card-org.vcf").one().partyId
        const rels = (current) => Array.from(ec.entity.find("mantle.party.PartyRelationship").condition("fromPartyId", partyId)
                .condition("relationshipTypeEnumId", "PrtContact").orderBy("fromDate").list())
                .filter((rel) => !current || rel.thruDate == null).map((rel) => `${ec.entity.find("mantle.party.Organization").condition("partyId", rel.toPartyId)
                .one().organizationName}:${rel.relationshipName ?? ""}`)
        const first = rels(true)
        const titled = put(created, ["ORG:dav spec widgets", "TITLE:Lead Engineer"])
        const retitled = rels(true)
        const moved = put(titled, ["ORG:Dav Spec Gadgets", "TITLE:Director"])
        const movedRels = rels(true)
        const got = dav("GET", path)
        const dropped = put(moved, [])
        const left = rels(true), all = rels(false)
        // an employee of the company: the card never ends or changes that record; a title it lacks goes on a PrtContact beside it
        const gadgetsId = ec.entity.find("mantle.party.PartyRelationship").condition("fromPartyId", partyId)
                .condition("relationshipTypeEnumId", "PrtContact").orderBy("-fromDate").list()[0].toPartyId
        const employee = ec.entity.makeValue("mantle.party.PartyRelationship").setAll({ relationshipTypeEnumId: "PrtEmployee",
            fromPartyId: partyId, toPartyId: gadgetsId, relationshipName: "Director", fromDate: new Date(Date.now() - hour) })
        employee.setSequencedIdPrimary()
        employee.create()
        put(null, ["ORG:Dav Spec Gadgets", "TITLE:VP"])
        const promoted = rels(true)
        put(null, ["ORG:Dav Spec Gadgets", "TITLE:Director"])
        const demoted = rels(true)
        put(null, [])
        const kept = ec.entity.find("mantle.party.PartyRelationship").condition("partyRelationshipId", employee.partyRelationshipId).one()
        // a contact of another organization too, older: a card changing only its phone keeps both (a card has one ORG)
        const toolsId = call("mantle.party.PartyServices.create#Organization", { organizationName: "Dav Spec Tools" }).partyId
        call("create#mantle.party.PartyRelationship", { relationshipTypeEnumId: "PrtContact", fromPartyId: partyId, toPartyId: toolsId,
            relationshipName: "Advisor", fromDate: new Date(Date.now() - 2 * hour) })
        put(null, ["ORG:Dav Spec Gadgets", "TITLE:Director", "TEL;TYPE=CELL:+1 312 555 0177"])
        const currentRels = () => Array.from(ec.entity.find("mantle.party.PartyRelationship").condition("fromPartyId", partyId)
                .condition(cf.makeCondition("relationshipTypeEnumId", "in", ["PrtContact", "PrtEmployee"]))
                .condition(cf.makeConditionDate("fromDate", "thruDate", null)).list())
                .map((rel) => `${rel.relationshipTypeEnumId}:${rel.relationshipName}`).sort()
        const both = currentRels()
        // the card switched to the older organization: it becomes the newest, so the card reads back as written
        put(null, ["ORG:Dav Spec Tools", "TITLE:Chair"])
        const switched = { rels: currentRels(), card: dav("GET", path).body }
        // a card leaving out its ORG: the one it carried ends and the next shows, so no ETag; the phone's PUT of what it
        // fetched then changes nothing
        const unnamed = put(null, [])
        const refetched = dav("GET", path)
        const again = dav("PUT", path, refetched.body, { "If-Match": etagOf(refetched) })
        const unnamedRels = currentRels()
        return { created, first, titled, retitled, moved, movedRels, got, dropped, left, all, promoted, demoted, kept, both, switched,
            unnamed, refetched, again, unnamedRels }
    },
    then({ created, first, titled, retitled, moved, movedRels, got, dropped, left, all, promoted, demoted, kept, both, switched,
            unnamed, refetched, again, unnamedRels }) {
        created.status == 201
        first == ["Dav Spec Widgets:Engineer"]
        titled.status == 204
        retitled == ["Dav Spec Widgets:Lead Engineer"]
        movedRels == ["Dav Spec Gadgets:Director"]
        got.body.includes("ORG:Dav Spec Gadgets") && got.body.includes("TITLE:Director")
        dropped.status == 204
        left == []
        all == ["Dav Spec Widgets:Lead Engineer", "Dav Spec Gadgets:Director"]
        !etagOf(titled)
        new Set([created, moved, dropped].map(etagOf).filter((tag) => !!tag)).size == 3
        promoted == ["Dav Spec Gadgets:VP"]
        demoted == []
        kept.thruDate == null && kept.relationshipName == "Director"
        both == ["PrtContact:Advisor", "PrtEmployee:Director"]
        switched.rels == ["PrtContact:Advisor", "PrtContact:Chair", "PrtEmployee:Director"]
        switched.card.includes("ORG:Dav Spec Tools") && switched.card.includes("TITLE:Chair")
        unnamed.status == 204 && !etagOf(unnamed)
        refetched.body.includes("ORG:Dav Spec Gadgets") && refetched.body.includes("TITLE:Director")
        again.status == 204 && !!etagOf(again)
        unnamedRels == ["PrtContact:Advisor", "PrtEmployee:Director"]
    },
})

// mr-moqui plans/archive/Comms-Messaging2.md §4, PHOTO: a card's PHOTO is the contact's face image, served as its card.png; the photo served
// sent back (as DAVx5 and Apple's Contacts send it with each edit) keeps it with no new row and the same tag, a URI keeps it, other
// bytes replace it, and a card with no PHOTO removes it, but not a photo the card was never served with (no card.png, an original
// over 512 KB or a WebP: here a WebP); each change of the photo changes the card's tag
const RED_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR42mM4oaEBRwzEcQDRQxGBoNNuZAAAAABJRU5ErkJggg=="
const BLUE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEElEQVR42mPQ0DgBRwzEcQC9QxGBOAwIsQAAAABJRU5ErkJggg=="
feature("a card's PHOTO is the contact's photo: served with its id, kept when sent back or named by URI, replaced by other bytes, removed by a card without one", {
    when() {
        const path = `/dav/addressbooks/dv.ana/${s.bookId}/phone-card-2.vcf`
        const card = (lines) => vcard("phone-card-2", "Sam", "Snapshot", lines)
        const photos = (partyId) => Array.from(ec.entity.find("mantle.party.PartyContent").condition("partyId", partyId)
                .condition("partyContentTypeEnumId", "PcntFaceImage").list())
        const created = dav("PUT", path, card([`PHOTO;ENCODING=b;TYPE=PNG:${RED_PNG}`]))
        const partyId = ec.entity.find("mantle.party.contact.ContactBookParty").condition("contactBookId", s.bookId).condition("davName", "phone-card-2.vcf").one().partyId
        const stored = photos(partyId)
        const location = stored.length ? String(stored[0].contentLocation) : ""
        const cardPng = ec.resource.imageAvailable ? ec.resource.getLocationReference(location.replace(/[^/]+$/, "card.png")).getExists() : true
        // the PHOTO as served, unfolded, sent back as it came
        const served = /\r\nPHOTO;([^:\r\n]*):([^\r\n]+)/.exec(dav("GET", path).body.replace(/\r\n[ \t]/g, "")) || []
        const back = dav("PUT", path, card([`PHOTO;${served[1]}:${served[2]}`]), { "If-Match": etagOf(created) })
        const keptBack = photos(partyId).map((row) => row.partyContentId)
        const uri = dav("PUT", path, card([`PHOTO;VALUE=uri:urn:moqui:mantle.party.PartyContent:${stored[0]?.partyContentId}`]), { "If-Match": etagOf(back) })
        const keptUri = photos(partyId).map((row) => row.partyContentId)
        const replaced = dav("PUT", path, card([`PHOTO;ENCODING=b;TYPE=PNG:${BLUE_PNG}`]), { "If-Match": etagOf(uri) })
        const newer = photos(partyId).map((row) => row.partyContentId)
        const removed = dav("PUT", path, card([]), { "If-Match": etagOf(replaced) })
        const left = photos(partyId).length
        const after = dav("GET", path).body
        // a photo no card carries: an edit with no PHOTO keeps it
        const webp = call("create#mantle.party.PartyContent", { partyId, partyContentTypeEnumId: "PcntFaceImage", contentDate: new Date() }).partyContentId
        const webpLocation = location.replace(/content_[^/]+\/photo\.png$/, `content_${webp}/photo.webp`)
        ec.resource.getLocationReference(webpLocation).putText("RIFF\u0000\u0000\u0000\u0000WEBPVP8 not served")
        call("update#mantle.party.PartyContent", { partyContentId: webp, contentLocation: webpLocation })
        const unserved = dav("PUT", path, card(["NOTE:edited on a phone that never had the photo"]))
        const keptUnserved = photos(partyId).map((row) => row.partyContentId)
        return { created, stored, location, cardPng, served, back, keptBack, uri, keptUri, replaced, newer, removed, left, after, webp, webpLocation,
            unserved, keptUnserved }
    },
    then({ created, stored, location, cardPng, served, back, keptBack, uri, keptUri, replaced, newer, removed, left, after, webp, webpLocation,
            unserved, keptUnserved }) {
        created.status == 201
        stored.length == 1
        location.endsWith(`/content_${stored[0].partyContentId}/photo.png`)
        cardPng
        served[1].includes(`X-MOQUI-ID=${stored[0].partyContentId}`)
        served[2].length > 0
        back.status == 204
        keptBack == [stored[0].partyContentId]
        etagOf(back) == etagOf(created)
        uri.status == 204
        keptUri == [stored[0].partyContentId]
        etagOf(uri) == etagOf(created)
        replaced.status == 204
        newer.length == 1
        newer[0] != stored[0].partyContentId
        etagOf(replaced) != etagOf(uri)
        removed.status == 204
        left == 0
        etagOf(removed) != etagOf(replaced)
        !after.includes("PHOTO")
        webpLocation.endsWith(`/content_${webp}/photo.webp`)
        unserved.status == 204
        keptUnserved == [webp]
    },
})

// With a malware scanner set (mr-moqui docs/security/Attack-Surface-Files.md, "The malware scan"): the card's photo is Base64 in
// its text, which the scan of a DAV file does not decode. The EICAR test string is in two halves, so that no scanner takes the
// repository for infected.
feature("a card's photo that the malware scan refuses is left out, and the card is stored", {
    when() {
        const EICAR = ["X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR", "-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"].join("")
        const scanner = ec.factory.getTool("MalwareScanner")
        const bytes = StringUtilities.base64Decode(RED_PNG)
        const photo = (tail) => `PHOTO;ENCODING=b;TYPE=PNG:${StringUtilities.base64Encode(
            Uint8Array.from([...bytes, ...Array.from(tail, (c) => c.charCodeAt(0))]))}`
        const put = (name, tail) => {
            const res = dav("PUT", `/dav/addressbooks/dv.ana/${s.bookId}/${name}.vcf`, vcard(name, "Sam", name, [photo(tail)]))
            const row = ec.entity.find("mantle.party.contact.ContactBookParty").condition("contactBookId", s.bookId).condition("davName", `${name}.vcf`).one()
            const photos = row == null ? [] : Array.from(ec.entity.find("mantle.party.PartyContent").condition("partyId", row.partyId)
                .condition("partyContentTypeEnumId", "PcntFaceImage").list())
            const size = photos.length ? Number(ec.resource.getLocationReference(photos[0].contentLocation).getSize()) : -1
            return { status: res.status, photos: photos.length, size }
        }
        const [bad, good] = withConf("resource-facade/malware-scan@address", scanner.start(), () => [put("scan-bad", EICAR), put("scan-good", "1")])
        // the deployer's rule for a picture that arrives (resource-facade/uploads): the photo is kept without what follows its end
        const bare = withConf("resource-facade/uploads@remove-image-metadata", "true", () => put("scan-bare", "Pat"))
        return { bad, good, off: put("scan-off", EICAR), bare, size: bytes.length }
    },
    then({ bad, good, off, bare, size }) {
        bare.photos == 1 && bare.size == size
        off.size > size
        bad.status == 201
        bad.photos == 0
        good.status == 201
        good.photos == 1
        // with no scanner the same photo is kept: the scan is what left it out
        off.photos == 1
    },
})

// a phone's change of a task goes through the task services (update#Task, set#TaskStatus along its status flow): a completion
// the flow has not is refused (409) and the task is as it was; one it has sets the resolution and the completion date; a reopen
// goes to the first open status the flow allows
feature("a phone's task status follows the task's flow: a refused completion leaves it as it was, an allowed one completes it, a reopen resumes it", {
    when() {
        login("dv.ana", "Lantern-quartz-41!")
        try {
            s.flowTaskId = call("mantle.work.TaskServices.create#SimpleTask", { workEffortName: "Review the spec", assignToPartyId: s.partyId,
                    statusFlowId: "WorkEffortDevelopment" }).workEffortId
        } finally { login("john.doe") }
        const path = `/dav/calendars/dv.ana/tasks/${s.flowTaskId}.ics`
        const todo = (status, summary) => ["BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VTODO", `UID:mantle-task-${s.flowTaskId}`, `SUMMARY:${summary}`,
            `STATUS:${status}`].concat(status === "COMPLETED" ? ["COMPLETED:20270608T120000Z"] : [], ["END:VTODO", "END:VCALENDAR", ""]).join("\r\n")
        const task = () => ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", s.flowTaskId).one()
        // In Planning to Complete: the development flow goes through In Progress
        const refused = dav("PUT", path, todo("COMPLETED", "Review the spec (phone)"))
        const unchanged = task()
        const begun = dav("PUT", path, todo("IN-PROCESS", "Review the spec (phone)"))
        const inProgress = task()
        const done = dav("PUT", path, todo("COMPLETED", "Review the spec (phone)"))
        const completed = task()
        // COMPLETED again, as a phone sends a completed task back with a new title: no move
        const renamed = dav("PUT", path, todo("COMPLETED", "Review the spec (done)"))
        const stillDone = task()
        const reopened = dav("PUT", path, todo("NEEDS-ACTION", "Review the spec (done)"))
        const resumed = task()
        return { refused, unchanged, begun, inProgress, done, completed, renamed, stillDone, reopened, resumed }
    },
    then({ refused, unchanged, begun, inProgress, done, completed, renamed, stillDone, reopened, resumed }) {
        refused.status == 409
        unchanged.statusId == "WeInPlanning"
        unchanged.workEffortName == "Review the spec"
        unchanged.actualCompletionDate == null
        begun.status == 204
        inProgress.statusId == "WeInProgress"
        inProgress.workEffortName == "Review the spec (phone)"
        done.status == 204
        completed.statusId == "WeComplete"
        completed.resolutionEnumId == "WerCompleted"
        completed.actualCompletionDate != null
        renamed.status == 204
        stillDone.statusId == "WeComplete"
        stillDone.workEffortName == "Review the spec (done)"
        reopened.status == 204
        resumed.statusId == "WeInProgress"
        resumed.resolutionEnumId == "WerUnresolved"
        resumed.actualCompletionDate == null
    },
})

// a phone's new time for an event that holds a meeting room is checked as a move on the screens is (check#ResourceBookings): a
// clash with another booking of the room is refused (409) and the event stays; a free time is taken with the booking
feature("a phone moves a booked event: into a clash with the room's other booking it is refused (409), to a free time it moves", {
    when() {
        const path = `/dav/calendars/dv.ana/${s.calendarId}/phone-event-2.ics`
        const created = dav("PUT", path, ics("phone-event-2@example.com", "Standup", "20270614T150000Z", "20270614T160000Z"), { "If-None-Match": "*" })
        const row = ec.entity.find("mantle.work.calendar.CalendarWorkEffortDetail").condition("calendarId", s.calendarId)
                .condition("universalId", "phone-event-2@example.com").one()
        call("create#mantle.facility.Facility", { facilityId: "DV_ROOM", facilityTypeEnumId: "FcTpRoom", facilityName: "Dav Room" })
        login("dv.ana", "Lantern-quartz-41!")
        let otherId
        try {
            otherId = call("mantle.work.EventServices.create#Event", { workEffortName: "Room hog", calendarId: s.calendarId, statusId: "WeApproved",
                    estimatedStartDate: new Date(Date.UTC(2027, 5, 14, 17, 0, 0)), estimatedCompletionDate: new Date(Date.UTC(2027, 5, 14, 18, 0, 0)) }).workEffortId
            call("mantle.work.EventServices.book#Resource", { workEffortId: otherId, facilityId: "DV_ROOM" })
            call("mantle.work.EventServices.book#Resource", { workEffortId: row.workEffortId, facilityId: "DV_ROOM" })
        } finally { login("john.doe") }
        const event = () => ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", row.workEffortId).one()
        const clash = dav("PUT", path, ics("phone-event-2@example.com", "Standup moved", "20270614T173000Z", "20270614T183000Z"), { "If-Match": etagOf(created) })
        const stayed = event()
        const free = dav("PUT", path, ics("phone-event-2@example.com", "Standup moved", "20270614T190000Z", "20270614T200000Z"), { "If-Match": etagOf(created) })
        const moved = event()
        const booking = ec.entity.find("mantle.work.effort.WorkEffortFacility").condition("workEffortId", row.workEffortId).condition("facilityId", "DV_ROOM").one()
        return { created, clash, stayed, free, moved, booking }
    },
    then({ created, clash, stayed, free, moved, booking }) {
        created.status == 201
        clash.status == 409
        stayed.workEffortName == "Standup"
        Number(String(stayed.estimatedStartDate)) == Date.UTC(2027, 5, 14, 15, 0, 0)
        free.status == 204
        moved.workEffortName == "Standup moved"
        Number(String(moved.estimatedStartDate)) == Date.UTC(2027, 5, 14, 19, 0, 0)
        booking.statusId == "WefAssigned"
    },
})

// a phone's new rule for a series that books a managed room, with no new time, is checked over its range (impl-maintenance P15): an
// unbounded one runs past the room's horizon, the change is refused and the event keeps no rule
feature("a phone makes a booked event of a managed room repeat without end: refused, the event as it was", {
    when() {
        const path = `/dav/calendars/dv.ana/${s.calendarId}/phone-event-2.ics`
        const row = ec.entity.find("mantle.work.calendar.CalendarWorkEffortDetail").condition("calendarId", s.calendarId)
                .condition("universalId", "phone-event-2@example.com").one()
        call("create#mantle.work.effort.ResourceBookingPolicy", { facilityId: "DV_ROOM", fromDate: new Date(Date.now() - hour), bookable: "Y",
                approvalModeEnumId: "RbamAutomatic", bookingHorizonDays: 400, revision: 1 })
        // in a transaction of its own: check#ResourceBookings refuses ("… booked at most 400 days ahead", which the server answers 409)
        // and the change rolls back
        let refusal = ""
        ec.message.pushErrors()
        try {
            ec.service.sync().name(DAV).parameters({ method: "PUT", path, body: ics("phone-event-2@example.com", "Standup moved", "20270614T190000Z",
                "20270614T200000Z", ["RRULE:FREQ=DAILY"]), headers: { Authorization: `Basic ${base64(`dv.ana:${s.password}`)}` } })
                .requireNewTransaction(true).call()
            refusal = ec.message.getErrorsString()
        } catch (error) {
            refusal = String(error.message)
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
        const rule = ec.entity.find("mantle.work.effort.WorkEffortRecurrence").condition("workEffortId", row.workEffortId).one()
        return { refusal, rule }
    },
    then({ refusal, rule }) {
        refusal.includes("check#ResourceBookings")
        rule == null
    },
})

// Commons calendar editors (Nov 12, 2026): an invitation an attendee puts in a calendar of their own is there to be seen. The
// attendee's phone reads it and is refused (403) a change, under its name or another with its UID; its delete takes it out of
// the attendee's calendar and leaves the event as it was (the review's fix: it was refused); the organizer's delete still
// cancels it
feature("an attendee's phone reads an invitation put in their own calendar, is refused its change and deletes it from that calendar only; the organizer's delete cancels it", {
    when() {
        const benPartyId = call("mantle.party.PartyServices.create#Person", { firstName: "Ben", lastName: "Davspec" }).partyId
        call("mantle.party.PartyServices.create#PartyUserAccount", { partyId: benPartyId, emailAddress: "dv.ben@example.com",
                username: "dv.ben", newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!", timeZone: "America/Chicago" })
        const anaPath = `/dav/calendars/dv.ana/${s.calendarId}/phone-event-3.ics`
        const created = dav("PUT", anaPath, ics("phone-event-3@example.com", "Budget review", "20270616T150000Z", "20270616T160000Z"), { "If-None-Match": "*" })
        const eventId = ec.entity.find("mantle.work.calendar.CalendarWorkEffortDetail").condition("calendarId", s.calendarId)
                .condition("universalId", "phone-event-3@example.com").one().workEffortId
        call("mantle.work.WorkEffortServices.add#WorkEffortParty", { workEffortId: eventId, partyId: benPartyId, roleTypeId: "Assignee", statusId: "WeptOffered" })
        login("dv.ben", "Lantern-quartz-41!")
        let benPassword, benCalendarId, added
        try {
            benPassword = call("org.moqui.impl.UserServices.create#UserAppPassword", { name: "Ben's phone", scope: "dav" }).password
            benCalendarId = call("mantle.work.CalendarServices.ensure#UserDefaultCalendar", {}).calendarId
            added = call("mantle.work.CalendarServices.add#CalendarEvent", { calendarId: benCalendarId, workEffortId: eventId }).added
        } finally { login("john.doe") }
        const benDav = (method, path, body, headers) => call(DAV, { method, path, body: body ?? null,
            headers: Object.assign({ Authorization: `Basic ${base64(`dv.ben:${benPassword}`)}` }, headers || {}) })
        const benPath = `/dav/calendars/dv.ben/${benCalendarId}/${eventId}.ics`
        const event = () => ec.entity.find("mantle.work.effort.WorkEffort").condition("workEffortId", eventId).one()
        const got = benDav("GET", benPath)
        const moved = benDav("PUT", benPath, ics("phone-event-3@example.com", "Budget review moved", "20270617T150000Z", "20270617T160000Z"))
        const otherName = benDav("PUT", `/dav/calendars/dv.ben/${benCalendarId}/ben-copy.ics`,
                ics("phone-event-3@example.com", "Budget review moved", "20270617T150000Z", "20270617T160000Z"))
        const deleted = benDav("DELETE", benPath)
        const afterBen = event()
        const benEvents = ec.entity.find("mantle.work.calendar.CalendarWorkEffort").condition("calendarId", benCalendarId).count()
        const organizerDeleted = dav("DELETE", anaPath)
        const afterAna = event()
        return { created, added, got, moved, otherName, deleted, afterBen, benEvents, organizerDeleted, afterAna }
    },
    then({ created, added, got, moved, otherName, deleted, afterBen, benEvents, organizerDeleted, afterAna }) {
        created.status == 201
        added == true
        got.status == 200
        got.body.includes("SUMMARY:Budget review")
        moved.status == 403
        otherName.status == 403
        deleted.status == 204
        afterBen.workEffortName == "Budget review"
        Number(String(afterBen.estimatedStartDate)) == Date.UTC(2027, 5, 16, 15, 0, 0)
        afterBen.statusId != "WeCancelled"
        benEvents == 0
        organizerDeleted.status == 204
        afterAna.statusId == "WeCancelled"
    },
})
