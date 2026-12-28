// A file of contacts, work items, time entries or calendar events that a person imports is at most 10 MB and 5,000 rows, cards or
// events, and 1,000 columns of a table (party/ImportFiles.js), whoever gives it: an upload, a text (service REST, an agent's tool) or the stored file of a draft.
// Does not prove: how long an import within the limits takes, nor a file sent by CalDAV or CardDAV, one event or card each.
// Run: ./moq test mr-mantle --spec ImportLimits
const contacts = "mantle.party.ContactImportServices."
const time = "mantle.work.TimeServices."
const SIZE = "An import file may be at most 10 MB. Split it and import the parts"
const ROWS = "An import file may have at most 5,000 rows. Split it and import the parts"
const COLUMNS = "An import file may have at most 1,000 columns. Take out the ones you do not need"
const attempt = (name, parameters) => {
    ec.message.pushErrors()
    try {
        const out = call(name, parameters)
        return {out, error: ec.message.getErrorsString()}
    } catch (error) {
        return {error: String(error.message)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
const large = "First Name,Notes\nAnn," + "x".repeat(10485760)
const lines = (header, row, count) => header + "\n" + (row + "\n").repeat(count)
// a header of so many columns, the first ones named, and one row with values for those alone
const wide = (names, values, count) =>
    [...names, ...Array.from({length: count - names.length}, (_, at) => "Extra " + at)].join(",") + "\n" + values + "\n"
const cards = count => "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ann Lee\r\nN:Lee;Ann;;;\r\nEND:VCARD\r\n".repeat(count)
let clientPartyId, calendarId

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        clientPartyId = call("create#mantle.party.Party", {partyTypeEnumId: "PtyOrganization"}).partyId
        calendarId = call("mantle.work.CalendarServices.create#Calendar", {calendarName: "Import limits"}).calendarId
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
    }
})

feature(
    "v5.0.0-5.2.1: an import of contacts, work items, time or a calendar over 10 MB, 5,000 rows or 1,000 columns is refused before it is parsed",
    {
        when() {
            const file = uploadedFile("large.csv", large, "text/csv")
            const day = {clientPartyId}
            const imports = {
                contacts: [contacts + "parse#ContactFile", "contactFile", {}],
                workItems: ["mantle.work.WorkItemImportServices.parse#WorkItemFile", "workItemFile", {}],
                time: [time + "import#TimeEntryCsv", "timeEntryFile", {preview: true}],
                calendar: ["mantle.work.CalendarServices.import#Calendar", "calendarFile", {calendarId}],
                summary: [time + "upload#TimeSummaryFile", "timeFile", day],
                detail: [time + "upload#TimeDetailFile", "timeFile", day]
            }
            const uploads = {}
            const texts = {}
            for (const [key, [name, field, more]] of Object.entries(imports)) {
                uploads[key] = attempt(name, {...more, [field]: file}).error
                texts[key] = attempt(name.replace("upload#", "import#"), {...more, fileText: large}).error
            }
            // a file the server keeps, by its location
            const kept = ec.resource.getLocationReference("dbresource://mr-mantle-test/ImportLimits/large.ics")
            // an earlier, small version of it, with a byte that is not UTF-8
            kept.putBytes(Uint8Array.from("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:import-limits@example.org\r\nDTSTART:20260105T100000Z\r\nSUMMARY:Caf\xe9\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n",
                character => character.charCodeAt(0)))
            const latin = attempt(imports.calendar[0], {calendarId, fileLocation: kept.location})
            const small = kept.location + "#" + kept.getCurrentVersion().versionName
            kept.putText(large)
            const stored = attempt(imports.calendar[0], {calendarId, fileLocation: kept.location}).error
            const earlier = attempt(imports.calendar[0], {calendarId, fileLocation: small})
            const earlierText = attempt(contacts + "read#ContactFileText", {fileLocation: small})
            kept.delete()
            const contact = fileText => attempt(contacts + "parse#ContactFile", {fileText, sampleSize: 1})
            const event = "BEGIN:VEVENT\r\nEND:VEVENT\r\n"
            return {
                // before its bytes are read, which the shared reader of an upload does
            read: attempt(contacts + "read#ContactFileText", {contactFile: file}).error,
            stored,
            latin,
            earlier,
            earlierText,
            uploads: Object.entries(uploads).filter(([, error]) => !error.includes(SIZE)),
                texts: Object.entries(texts).filter(([, error]) => !error.includes(SIZE)),
                rows: [
                    contact(lines("First Name", "Ann", 5001)).error,
                    contact(cards(5001)).error,
                    attempt(imports.workItems[0], {fileText: lines("Title", "A task", 5001)}).error,
                    attempt(imports.time[0], {preview: true, fileText: lines("Date,Hours", "2026-11-02,1", 5001)}).error,
                    attempt(time + "import#TimeSummaryFile", {...day, fileText: lines("X,,1", "X,,1", 5000)}).error,
                    attempt(time + "import#TimeDetailFile", {...day, fileText: lines("X,,1", "X,,1", 5000)}).error,
                    attempt(imports.calendar[0], {
                        calendarId,
                        fileText: "BEGIN:VCALENDAR\r\n" + event.repeat(5001) + "END:VCALENDAR"
                    }).error
                ].filter(error => !error.includes(ROWS)),
                columns: [
                    contact(wide(["First Name"], "Ann", 1001)).error,
                    attempt(imports.workItems[0], {fileText: wide(["Title"], "A task", 1001)}).error,
                    attempt(imports.time[0], {preview: true, fileText: wide(["Date", "Hours"], "2026-11-02,1", 1001)}).error
                ].filter(error => !error.includes(COLUMNS)),
                mostColumns: contact(wide(["First Name"], "Ann", 1000)),
                // the controls: the most rows there may be, with blank lines after them
                most: contact(lines("First Name", "Ann", 5000) + "\n".repeat(200)),
                blank: contact(lines("First Name", "Ann", 1) + "\n".repeat(30000)).error
            }
        },
        then({read, stored, latin, earlier, earlierText, uploads, texts, rows, columns, mostColumns, most, blank}) {
        read.includes(SIZE)
            stored.includes(SIZE)
            latin.error == "" && latin.out.createdCount == 1
            earlier.error == "" && earlier.out.updatedCount == 1
            earlierText.error == "" && earlierText.out.text.includes("SUMMARY:Caf")
            uploads == []
            texts == []
            rows == []
            columns == []
            mostColumns.error == "" && mostColumns.out.columnList.length == 1000 && mostColumns.out.rowCount == 1
            most.error == "" && most.out.rowCount == 5000
            blank.includes(ROWS)
        }
    }
)
