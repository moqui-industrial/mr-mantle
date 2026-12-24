// How large a file of contacts, work items, time entries or calendar events may be that a person imports: 10 MB and 5,000 rows, as a
// bank statement's (BankReconciliation.js), and 1,000 columns. Each import asks before it reads, parses or saves: the size of an upload or a stored
// file, the length of a text a caller gives (service REST, an agent's tool), and the count of the rows, cards or events. Each function
// answers whether it refused, the message added.
const MAX_BYTES = 10485760
const MAX_ROWS = 5000
const MAX_COLUMNS = 1000
// a CSV reader stops at this many records, blank ones counted: more is refused, and a file of blank lines does not fill the memory
const MAX_RECORDS = MAX_ROWS * 4

function refused(over, message) {
    if (over) ec.message.addError(ec.l10n.localize(message))
    return over
}
const tooLarge = size =>
    refused(Number(size || 0) > MAX_BYTES, "An import file may be at most 10 MB. Split it and import the parts")
const tooMany = count => refused(count > MAX_ROWS, "An import file may have at most 5,000 rows. Split it and import the parts")
const tooManyColumns = count =>
    refused(count > MAX_COLUMNS, "An import file may have at most 1,000 columns. Take out the ones you do not need")
// the rows of a CSV: its records without the header and the blank ones, or more than the limit when the reader stopped
const tooManyRecords = (records, filled) => tooMany(records.length >= MAX_RECORDS ? MAX_RECORDS : filled.length - 1)
// a vCard's cards, a calendar's events; the lines of a CSV without a header
const BEGINS = {VCARD: /^BEGIN:VCARD\b/gim, VEVENT: /^BEGIN:VEVENT\b/gim}
const tooManyOf = (text, kind) => tooMany((String(text).match(BEGINS[kind]) || []).length)
const tooManyLines = text => tooMany((String(text).match(/^.*\S.*$/gm) || []).length)

;({MAX_BYTES, MAX_ROWS, MAX_RECORDS, tooLarge, tooManyColumns, tooManyRecords, tooManyOf, tooManyLines})
