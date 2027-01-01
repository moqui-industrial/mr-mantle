// Shared finance helpers. Use checked reads and calls to carry the caller's artifact authorization and row
// filters. Existing reads without authorization require an independent permission and organization check.
const access = ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js")
const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
const webAddress = () => ec.resource.script("component://mr-mantle/service/mantle/other/WebAddress.js")
const {
    checkedFind,
    checkedOne,
    checkedOneWith,
    checkedRows,
    checkedRowsIn,
    checkedCall,
    checkedProbe,
    find,
    one,
    oneWith,
    rows,
    map,
    pick,
    reasonCode,
    check,
    errorsError,
    call,
    uncheckedCall,
    probe,
    uncheckedProbe,
    json
} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
// a Date's own millis: its text has none, so Date.parse of it would move it to the start of its second
const ms = value =>
    value == null || value === ""
        ? null
        : value instanceof Date
          ? value.getTime()
          : /^-?\d+$/.test(String(value))
            ? Number(value)
            : Date.parse(String(value))
// Whether a dated row is in effect at a time (now by default): [fromDate, thruDate), from always when it has no start and
// with no end when it has none. Use this in place of a copy. Calendar days with an inclusive end (TimePeriod) are not it.
const active = (row, date = ec.user.nowTimestamp) =>
    (ms(row.fromDate) ?? -Infinity) <= ms(date) && (ms(row.thruDate) ?? Infinity) > ms(date)
// The policy row in effect at a time (now by default) among the rows that apply, or null: the most specific, by rank when the
// rows may be of several scopes (a higher one wins), then the one that started last. Leave out the rows that do not apply and
// the drafts first. A policy whose narrower row sets only some values (ProductionPolicy, WarehousePolicy) is read scope by
// scope instead.
const startOf = row => ms(row.fromDate) ?? 0
const rowInEffect = (candidates, date = ec.user.nowTimestamp, rank = () => 0) =>
    candidates.filter(row => active(row, date)).sort((a, b) => rank(b) - rank(a) || startOf(b) - startOf(a))[0] || null
// The end of a dated row (M4, plans/archive/Data-Model-Review.md): its thruDate, with the end's reason on that field's audit row
// (thruDate_changeReason). The row keeps the changeReason it started with; key is its primary key.
function endRow(entity, key, thruDate, reason) {
    const why = reason == null || String(reason).trim() === "" ? null : String(reason)
    return call("update#" + entity, {...key, thruDate, thruDate_changeReason: why})
}
// The row of a primary key, locked until the transaction ends, when its revision is still the one the caller read: a
// save that compares a revision locks the row before it compares, so of two people saving at once the second waits and
// is refused (R:B2-17). Check the caller's right to the row first, so a refused call takes no lock. The revision is the
// row's lastUpdatedStamp in milliseconds unless revisionOf gives another; null for no row; a changed one is
// REVISION_CHANGED.
const stampRevision = row => String(ms(row?.lastUpdatedStamp) ?? 0)
function lockRevision(entity, key, expected, label, revisionOf = stampRevision) {
    const row = find(entity, key).forUpdate(true).one()
    if (!row) return null
    const revision = revisionOf(row)
    if (String(expected ?? "").trim() !== revision)
        denied("REVISION_CHANGED", ec.resource.expand("${label} changed since you read it. Open it again", "", {label}))
    return row
}
// An edit form's save of a row: with the lastUpdatedStamp the form read, the row is locked and one changed since is refused
// as lockRevision's. With none there is no check: a caller that writes one field, a job or a service of Mantle's own.
// Check the caller's right to the row first.
const asRead = (entity, key, stamp, label) =>
    stamp == null || String(stamp).trim() === "" ? null : lockRevision(entity, key, String(ms(stamp)), label)
// A person's decision of a record is of what they read, so it names the revision that the page or the notice showed: with none it
// is REVISION_REQUIRED, with another than the record has now (locked, in the decision's transaction) REVISION_CHANGED.
// changedText names the record ("This week changed since it was read; open it again"). Check the caller's right to it first.
function requireRevision(changedText, read, revision) {
    requireRevisionNamed(read)
    if (String(read).trim() !== revision) denied("REVISION_CHANGED", ec.l10n.localize(changedText))
}
// With none nothing is said of a change: nobody knows what was read, as in a notice from before the notices named the revision.
function requireRevisionNamed(read) {
    if (!String(read ?? "").trim()) denied("REVISION_REQUIRED", ec.l10n.localize("Open it to decide"))
}
// Whether a caller sent a parameter, empty or not: a change keeps the field of one left out and clears that of one sent empty. The
// context a service hands on answers null for a name nothing set, so `p[field] !== undefined` alone takes each as sent.
const given = (p, field) => Object.keys(p).includes(field) && p[field] !== undefined
// The parameters of a save that replaces or changes a row, those the caller did not send taken from the row: a setting a form
// does not show stays as it is, and only one sent empty is cleared. A create (no row) takes them as they are.
function keepUnsent(p, row, fields) {
    const values = Object.assign({}, p)
    if (row) for (const field of fields) if (values[field] === undefined) values[field] = row[field]
    return values
}
// A drop-down's options ({value, label}) for its term: a term that is an option's value answers that option alone. A caption
// asks for a value's label with the value as the term and takes the first option; a search that types an exact value gets
// that option alone too.
const selectedOption = (options, term) => {
    const value = term == null ? "" : String(term).trim()
    const exact = value ? options.filter(row => row.value === value) : []
    return exact.length ? exact : options
}
const hash = value => ec.user.singleUseCodeHash(JSON.stringify(value))
// The services running, the innermost first
const serviceFrames = () =>
    Array.from(ec.artifactExecution.getStackArray() || []).filter(frame => frame.typeEnumId === "AT_SERVICE")
const mantleFrame = frame => String(frame.name).startsWith("mantle.")
// Whether a Mantle service (mantle.*) is beneath the running service's own frame on the artifact stack: the call is that
// service's own work, which it checks itself. Mantle's one reader of the call stack; ask it (and personCall) from the
// service's own actions, never from a service it calls, whose frame would be the one beneath. The rule trusts the name's
// prefix: a service another component defines under its own service/mantle/ directory counts as Mantle's too.
function mantleBeneath() {
    return serviceFrames().slice(1).some(mantleFrame)
}
// The same asked by a rule of an entity (EECA), which runs in no service of its own: any Mantle service on the stack.
const mantleInStack = () => serviceFrames().some(mantleFrame)
// Whether the running service is a person's call (a screen, REST, a script, an app's service): a user, and no Mantle
// service beneath (mantleBeneath). A Mantle service calling it checks its own, and a call with no user (a data load, a
// job) is the system's (InvoiceWorkflow.js legacyEdit, WorkAccess.js). PostingGuard.requirePostedEdit asks mantleBeneath
// alone: a call with no user holds no ACCOUNTING_POSTED_EDIT.
function personCall() {
    return !!ec.user.userId && !mantleBeneath()
}
// Whether a rule (SECA) of a Mantle entity's own service (update#mantle.order.OrderHeader and the like) called the running
// service. A rule run after the commit has that service alone beneath it and the user who made the change, so personCall
// alone takes it for a person's call.
function ruleBeneath() {
    return serviceFrames()
        .slice(1)
        .some(frame => /^[a-z]+#mantle\./.test(String(frame.name)))
}
// body() in a scope of a user's login (ec.artifactExecution.runAsLogin): for work on another user's behalf in a person's
// request or a job, whose own sign-in is not touched. refused() is what it answers when there is no such user or they cannot
// sign in now (disabled, terminated, a password change owed); an error of body is thrown as it is. Authorization is on there
// and nothing is inherited from the caller: body turns it off (until the scope ends) where the caller's checks cover it.
// body is under no service there: a service it calls may begin a system scope (runAsSystem), body itself may not, and the
// first Mantle service body calls has no Mantle service beneath, so it counts as a person's call (personCall).
function inLogin(userId, body, refused) {
    const account = userId ? one("moqui.security.UserAccount", {userId}) : null
    let signedIn = false
    if (account)
        try {
            return ec.artifactExecution.runAsLogin(account.username, () => {
                signedIn = true
                return body()
            })
        } catch (error) {
            if (signedIn || error.moquiErrorKind !== "AuthenticationRequired") throw error
        }
    return refused()
}
// A refusal a caller tests by its code: the message starts with the code (callers read "CODE: message" from a service's
// errors) and error.reason holds it. It is marked a refusal (moquiRefusal), not a fault, so a web answer with it is a 4xx
// a client does not retry (mr-moqui MD5-5), and it has no moquiErrorKind of its own: a catch that maps a refusal without
// a kind to the kind of its reason code (the portals' NotFound, Unprocessable, Conflict) still does.
function denied(reason, message) {
    const error = new Error(reason + ": " + message)
    error.reason = reason
    error.moquiRefusal = true
    throw error
}
// An organization, locked as its books change: a posting and each finance operation of it wait for each other. Not where the work is a
// trial, in a transaction of its own, for a caller whose suspended transaction has it locked (withCallersLocks): that lock holds off
// the others for the trial too, which would wait for its own caller.
const CALLERS_LOCKS = "OrganizationsLockedByCaller"
const lockedByCaller = partyId =>
    String(ec.context.sharedMap[CALLERS_LOCKS] || "")
        .split(" ")
        .includes(partyId)
const lockOrganization = partyId =>
    lockedByCaller(partyId) ? null : find("mantle.party.Party", {partyId}).forNoKeyUpdate(true).one()
function withCallersLocks(partyIds, action) {
    const context = ec.context.sharedMap,
        before = context[CALLERS_LOCKS]
    context[CALLERS_LOCKS] = Array.from(partyIds).join(" ")
    try {
        return action()
    } finally {
        context[CALLERS_LOCKS] = before
    }
}
// What the work answers. When the database ends its transaction for another one at the same moment (a deadlock or a serialization
// failure, in the words of the entity layer's is_transaction_conflict), nothing of it is kept and the caller is told to try again
// (message, localized: what was not done), never in the database's words.
const conflictText = /deadlock detected|could not serialize access|Deadlock found when trying to get lock/
function refuseConflict(work, message = "Another change was saved at the same moment; reload the page and try again") {
    try {
        return work()
    } catch (error) {
        if (!conflictText.test(String(error?.message))) throw error
        ec.message.clearErrors()
        return denied("REVISION_CHANGED", message)
    }
}
// An amount rounded to its currency, as a decimal.
function money(value, currencyUomId) {
    return ec.l10n.roundCurrency(toDecimal(value ?? 0), currencyUomId)
}
// A positive amount entered for a currency, refused when not a number, not positive (AMOUNT_INVALID) or finer than the
// currency's precision (CURRENCY_PRECISION).
function amount(value, currencyUomId) {
    let decimal
    try {
        decimal = toDecimal(value)
    } catch (_) {
        denied("AMOUNT_INVALID", "Enter a positive amount")
    }
    if (!decimal || decimal.compare(0) <= 0) denied("AMOUNT_INVALID", "Enter a positive amount")
    if (!decimal.eq(ec.l10n.roundCurrency(decimal, currencyUomId)))
        denied("CURRENCY_PRECISION", "The amount exceeds the currency's precision")
    return decimal
}
// How many or how much is given of a record's line, by these names: none is below zero (QUANTITY_INVALID), since a line lowers a
// total only by its price, as a discount does, which the approval rules judge, stock is moved the other way by its own service, and
// time is corrected on its own entry. One not given is the service's own to default. requirePersonQuantity asks it of a person's
// call alone; Mantle's own services may write a reversal.
const quantityLabels = {
    quantity: "The quantity",
    selectedAmount: "The selected amount",
    returnQuantity: "The return quantity",
    maximumAmount: "The maximum amount",
    rateAmount: "The rate",
    hours: "The hours",
    breakHours: "The break's hours",
    pieceCount: "The number of pieces"
}
function requireQuantity(p) {
    for (const [name, label] of Object.entries(quantityLabels)) {
        const value = p[name]
        if (value != null && value !== "" && toDecimal(value).compare(0) < 0)
            denied("QUANTITY_INVALID", label + " cannot be below zero")
    }
}
function requirePersonQuantity(p) {
    if (personCall()) requireQuantity(p)
}
// A date or stamp as display text in the user's time zone: the day alone at midnight, else with the time.
function dateText(value) {
    if (value == null || value === "") return ""
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return String(value)
    const text = ec.l10n.format(new Date(ms(value)), "yyyy-MM-dd HH:mm")
    return text.endsWith(" 00:00") ? text.slice(0, 10) : text
}
// A SQL DATE is a calendar value, not a timestamp in the viewing user's zone.
function calendarDateText(value) {
    if (value == null || value === "") return ""
    const text = String(value)
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
    const date = new Date(ms(value))
    if (!Number.isFinite(date.getTime())) throw new Error("A calendar date is required")
    return [
        date.getUTCFullYear(),
        String(date.getUTCMonth() + 1).padStart(2, "0"),
        String(date.getUTCDate()).padStart(2, "0")
    ].join("-")
}
// The book day of a record: its calendar day when it has one, else the day of its timestamp in its organization's zone
// (TimeZones.js; the instance's default when no organization is given, never the user's, so every user counts the same
// day), the rule create#Invoice and the apply services date a document and an application by.
function bookDay(day, stamp, organizationPartyId) {
    if (day != null && day !== "") return calendarDateText(day)
    if (stamp == null || stamp === "") return ""
    return zones.dayIn(ms(stamp), zones.organizationZone(organizationPartyId))
}
// The start of a book day (yyyy-MM-dd) in an organization's zone, for postings dated by a timestamp alone.
function dayStartOf(day, organizationPartyId) {
    return zones.dayStart(calendarDateText(day), zones.organizationZone(organizationPartyId))
}
// The moment of a date a user chose for an organization's record: a day (yyyy-MM-dd) is that day in the organization's zone, from
// its start, whatever the user's zone; a time, or a text with one, stays as it is. A service takes such a date as type="Object":
// a Timestamp parameter would read the day in the user's zone, the day before for an organization west of it.
function momentOf(value, organizationPartyId) {
    if (value == null || value === "") return null
    const text = String(value)
    const isDay = /^\d{4}-\d{2}-\d{2}$/.test(text)
    const moment = isDay
        ? dayStartOf(text, organizationPartyId)
        : value instanceof Date || /^-?\d+$/.test(text)
          ? new Date(ms(value))
          : ec.l10n.parseTimestamp(text)
    if (!moment || Number.isNaN(Number(moment)) || (isDay && bookDay(null, moment, organizationPartyId) !== text))
        denied("DATE_INVALID", "Choose a valid date")
    return moment
}
// The day a moment of a date range (a find's from or thru date, the start of a day in the user's zone) stands for, to compare
// with a calendar day field; a day text stays as it is.
function rangeDay(value) {
    if (value == null || value === "") return null
    return /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? String(value) : ec.l10n.format(new Date(ms(value)), "yyyy-MM-dd")
}
// A calendar day some days later (or earlier).
function addDays(dayText, days) {
    const [year, month, date] = calendarDateText(dayText).split("-").map(Number)
    return calendarDateText(String(Date.UTC(year, month - 1, date + days)))
}
// The calendar day some days before an organization's today.
function daysAgo(days, organizationPartyId) {
    return addDays(todayOf(organizationPartyId), -Number(days || 0))
}
// Today in an organization's zone (bookDay of now).
function todayOf(organizationPartyId) {
    return bookDay(null, ec.user.nowTimestamp, organizationPartyId)
}
// Whether a party is an internal organization (OrgInternal), remembered for the run (an aging reads thousands of invoices).
const internalParties = new Map()
function isInternalParty(partyId) {
    if (!partyId) return false
    if (!internalParties.has(partyId))
        internalParties.set(partyId, !!one("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"}))
    return internalParties.get(partyId)
}
// The internal organization whose books a finance record is in: its organizationPartyId, else the internal organization
// (OrgInternal) among its from and to parties (an invoice's or a payment's), the from party first; for a record with
// neither (a payment application), its payment's, else its invoice's; null when none is.
function internalOrganizationOf(record) {
    if (!record) return null
    if (record.organizationPartyId) return record.organizationPartyId
    for (const partyId of [record.fromPartyId, record.toPartyId]) if (isInternalParty(partyId)) return partyId
    if (record.fromPartyId || record.toPartyId) return null
    if (record.paymentId) {
        const found = internalOrganizationOf(one("mantle.account.payment.Payment", {paymentId: record.paymentId}))
        if (found) return found
    }
    if (record.invoiceId) return internalOrganizationOf(one("mantle.account.invoice.Invoice", {invoiceId: record.invoiceId}))
    return null
}
// What is shown of a number that most readers may not have (a bank account, an identification, a card): its last four characters,
// and of a short one, of which they would be half or more, only how long it is. maskedCard has a star for each hidden character.
// An encrypted number that could not be decrypted reads as a placeholder that begins so (EntityValue isUnreadable, for a caller that
// has the row): it is shown as not readable, never by the placeholder's own characters.
const isPlaceholder = value => String(value ?? "").startsWith("_DECRYPT_FAILED_")
const notReadable = () => ec.l10n.localize("not readable")
// The same of a value that is shown whole
const readableText = value => (isPlaceholder(value) ? notReadable() : value)
const isShort = text => text.length < 8
function masked(value) {
    if (isPlaceholder(value)) return "•••• " + notReadable()
    const text = String(value ?? "")
    return isShort(text) ? "•".repeat(text.length) : "•••• " + text.slice(-4)
}
function maskedCard(value) {
    if (isPlaceholder(value)) return "**** " + notReadable()
    const text = String(value ?? "")
    return isShort(text) ? "*".repeat(text.length) : "*".repeat(text.length - 4) + text.slice(-4)
}
// Whether the user may ask for an owner's whole card, bank account and financial account number: the owner's own user, or a
// holder of PAYMENT_NUMBER_VIEW. With no user, as in a job, nobody does. Every read answers the number masked, to them too:
// the whole one comes only from a service of its own, which asks for a recent sign-in and by whose name the framework's
// SecretAccessLog says who saw which record's number (ASVS 14.2.6): PaymentMethodServices.get#PaymentMethodNumber and
// FinancialAccountServices.get#FinancialAccountNumber.
function readsNumbers(ownerPartyId) {
    const partyId = ec.user.userAccount?.partyId
    return (!!partyId && partyId === ownerPartyId) || ec.user.hasPermission("PAYMENT_NUMBER_VIEW")
}
// The same of a financial account: its owner's own user is the one it was made for, not one it was given to later
// (ownerChangedDate).
const readsAccountCode = account => readsNumbers(account.ownerChangedDate ? null : account.ownerPartyId)
// What a page or a print shows as a financial account's number: its code, masked, whoever asks; null when the account has none.
// The account is its whole record, or its id where only an answer without the code is at hand (withoutAccountCode).
const accountOf = account =>
    typeof account === "string" ? one("mantle.account.financial.FinancialAccount", {finAccountId: account}) : account
function accountCodeText(account) {
    const row = accountOf(account)
    return row?.finAccountCode ? masked(row.finAccountCode) : null
}
// A financial account's record as a service answers it: without its code and PIN.
const withoutAccountCode = account =>
    account
        ? Object.fromEntries(
              Object.entries(account.getMap()).filter(([name]) => name !== "finAccountCode" && name !== "finAccountPin")
          )
        : null
// The last four digits of a card's number as stored (whole, or masked by its gateway), "" with no number
function lastFour(value) {
    return isPlaceholder(value)
        ? notReadable()
        : String(value ?? "")
              .replace(/\D/g, "")
              .slice(-4)
}
// A row for a screen: a plain map with <field>Text for each date and stamp, since JSON drops their types. Not for
// fingerprints, which use map.
function display(row) {
    const out = map(row)
    for (const field of Object.keys(out)) {
        if (!/(Date|Stamp)$/.test(field) || out[field] == null) continue
        try {
            out[field + "Text"] = ["accountingDate", "dueDate"].includes(field)
                ? calendarDateText(out[field])
                : dateText(out[field])
        } catch (error) {
            ec.logger.error("Accounting date " + field + ": " + error.message)
            out[field + "Text"] = ""
        }
    }
    if (out.accountingDate && out.transactionDate) out.transactionDateText = calendarDateText(out.accountingDate)
    return out
}
// Whether a party (a PartyDetail row) is another user's personal contact, whose name the user may not see
// (MANTLE_PRIVATE_CONTACT's rule, for reads with authorization off).
const privateToOther = row => !!row.privateOwnerUserId && row.privateOwnerUserId !== ec.user.userId && !access.systemAdmin()
// Whether the user may name a party and act on it: a party that is not another user's personal contact; a missing one is not.
function partyVisible(partyId) {
    const row = partyId ? one("mantle.party.Party", {partyId}) : null
    return !!row && !privateToOther(row)
}
const {personName, displayName, nameCondition} = ec.resource.script("component://mr-mantle/service/mantle/party/PartyNames.js")
// Names of the parties the user may see, by party ID, read in one query; a party another user keeps private is left out.
function partyNames(ids) {
    const unique = [...new Set(ids.filter(Boolean))]
    if (!unique.length) return {}
    const names = {}
    for (const row of find("mantle.party.PartyDetail").condition("partyId", "in", unique).list()) {
        if (privateToOther(row)) continue
        names[row.partyId] = displayName(row, true) || row.partyId
    }
    return names
}
// Whether a party's names are hidden by options (partyName's): own never, stored for every personal contact, else for
// another user's.
const namesHidden = (row, options) => (options.stored ? !!row.privateOwnerUserId : !options.own && privateToOther(row))
// A party's PartyDetail row when its names may show (options as partyName's), else null: for a reader that needs a name's parts.
function namedParty(partyId, options = {}) {
    const row = partyId ? one("mantle.party.PartyDetail", {partyId}) : null
    return row && !namesHidden(row, options) ? row : null
}
// One party's name where a record names it: the organization's name, else the person's first and last (with options.middle,
// the middle too), else its ID (with options.pseudoId, its pseudo ID); "" for none. Another user's personal contact shows
// its ID. options.own names it anyway, only for a document or page to that party (an EDI document, a supplier's own portal
// page, an invitation to the person, a reply mailed to them). options.stored, for text kept or sent for others to read (a
// notification, a history reason): every personal contact shows its ID, whoever writes it.
function partyName(partyId, options = {}) {
    if (!partyId) return ""
    const row = one("mantle.party.PartyDetail", {partyId})
    const id = (options.pseudoId && row?.pseudoId) || partyId
    if (!row || namesHidden(row, options)) return id
    return displayName(row, options.middle) || id
}
// One page of a query, with the page fields a form-list reads, both plain and prefixed by field. With options.noLimitCap, a
// request with pageNoLimit (a form-list's export) gets every row on one page, up to that cap.
function page(query, p, field = "records", recordCount, options = {}) {
    const noLimit = options.noLimitCap && (p.pageNoLimit === true || p.pageNoLimit === "true")
    const pageSize = noLimit
        ? Math.max(1, Math.min(recordCount, options.noLimitCap))
        : Math.min(100, Math.max(1, Number(p.pageSize) || 20))
    const pageMaxIndex = Math.max(0, Math.ceil(recordCount / pageSize) - 1)
    const pageIndex = Math.min(pageMaxIndex, Math.max(0, Number(p.pageIndex) || 0))
    const result = {
        recordCount,
        pageSize,
        pageIndex,
        pageMaxIndex,
        pageRangeLow: recordCount ? pageIndex * pageSize + 1 : 0,
        pageRangeHigh: Math.min(recordCount, (pageIndex + 1) * pageSize)
    }
    result.rows = Array.from(
        query
            .offset(pageIndex * pageSize)
            .limit(pageSize)
            .list()
    )
    result[field] = result.rows
    result[field + "Count"] = recordCount
    for (const key of ["PageSize", "PageIndex", "PageMaxIndex", "PageRangeLow", "PageRangeHigh"])
        result[field + key] = result[key[0].toLowerCase() + key.slice(1)]
    return result
}
// One page of a list built in memory, with the same page fields as page; with options.noLimitCap, a request with
// pageNoLimit (an export) gets every row on one page, up to that cap. options.pageIndex names another page parameter.
function pageList(list, p, field, options = {}) {
    const noLimit = options.noLimitCap && (p.pageNoLimit === true || p.pageNoLimit === "true")
    const pageSize = noLimit
        ? Math.max(1, Math.min(list.length, options.noLimitCap))
        : Math.min(100, Math.max(1, Number(p.pageSize) || 20))
    const pageMaxIndex = Math.max(0, Math.ceil(list.length / pageSize) - 1)
    const requested = options.pageIndex != null ? options.pageIndex : p.pageIndex
    const pageIndex = Math.min(pageMaxIndex, Math.max(0, Number(requested) || 0))
    return {
        [field]: list.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize),
        [field + "Count"]: list.length,
        [field + "PageIndex"]: pageIndex,
        [field + "PageSize"]: pageSize,
        [field + "PageMaxIndex"]: pageMaxIndex,
        [field + "PageRangeLow"]: list.length ? pageIndex * pageSize + 1 : 0,
        [field + "PageRangeHigh"]: Math.min(list.length, (pageIndex + 1) * pageSize)
    }
}
// Operation keys (PostingOperation): begin checks the key is the caller's for the same request, finish records the
// result, and previous answers a retry with the first result.
const operationEntity = "mantle.ledger.transaction.PostingOperation"
const receipts = ec.resource.script("component://framework/service/org/moqui/OperationReceipt.js")
// Posting keys are global within Mantle. StockPosting first derives its key from the user, type and
// client key. It learns the owning organization only after locking the stock, and records it on the posting.
function postingRequest(op) {
    return {
        receiptKind: "posting",
        globalKey: "@posting:" + op.operationKey,
        operationType: op.operationType,
        callerKey: op.clientKey || op.operationKey,
        scopeKey: op.clientKey ? null : op.organizationPartyId,
        requestHash: op.requestHash
    }
}
// Authorization and the historical posting lookup precede this call. Keep each preview, its domain
// locks, its first-use checks and its result shape. A committed projection still serves older readers. The preview's id
// is op.previewId: each preview entity names its key for itself (K3).
function confirmPosting(op, preview, recalculate, post, errors) {
    const outcome = receipts.confirm(
        {...postingRequest(op), previewId: op.previewId, fingerprint: op.fingerprint},
        {
            authorized: () => preview.userId === ec.user.userId && preview.organizationPartyId === op.organizationPartyId,
            lockPreview: () => ({
                expireDate: preview.expireDate,
                fingerprint: preview.inputHash,
                inclusiveEnd: errors.inclusiveEnd
            }),
            recalculate,
            apply() {
                const answer = post()
                return {
                    applied: true,
                    resultEntityName: "mantle.ledger.transaction.AcctgTrans",
                    resultId: answer.acctgTransId,
                    answer
                }
            }
        }
    )
    if (!outcome.applied) throw new Error(outcome.reasonCode === "PREVIEW_EXPIRED" ? errors.expired : errors.changed)
    return outcome.repeated ? {...outcome.answer, alreadyPosted: true} : outcome.answer
}
// Bearer links have a verified capability instead of a user account. Keep their existing posting
// and its request hash (including the capability) until a named capability is a receipt principal.
// The caller has already checked the capability and the subject before any operation lookup.
// PurchaseOrderSend with no user is the system's send of a drop-ship order once its approval commits (DropShip.js), which the
// order's lock and the posting's own key keep to one.
function capabilityPosting(op) {
    return (
        !ec.user.userId &&
        [
            "SalesQuotePortalRespond",
            "SupportCaseIntake",
            "SupportCaseCreate",
            "SupportCaseReply",
            "SupportCaseReopen",
            "CustomerReturnSubmit",
            "SupportReturnEvidence",
            "OrderChangeSave",
            "InvoicePayStart",
            "PurchaseOrderSend"
        ].includes(op.operationType)
    )
}
function beginPosting(op) {
    if (capabilityPosting(op)) return op
    const request = postingRequest(op)
    try {
        // Before conversion a completed posting had no separate receipt. Never redo one of those.
        if (op.old) receipts.previous(request)
        else {
            const {row, duplicate} = receipts.claim(request)
            // A payment run can commit supplier payments and resume the same request later. Its own
            // executeOperationKey and supplier locks protect those independent transactions.
            if (duplicate && (row.completedDate || op.operationType !== "PaymentRunExecute"))
                denied("OPERATION_KEY_CONFLICT", "The operation was already claimed")
        }
        return op
    } catch (error) {
        if (!error.receiptConflict) throw error
        denied("OPERATION_KEY_CONFLICT", "Operation key was used for another request")
    }
}
// A preflight that can return without doing work only checks a prior key. Call beginPosting before
// writing a new result. This keeps skipped imports and already-pending payment attempts unclaimed.
function operation(p, type, organizationPartyId, request, reserve = true) {
    const operationKey = String(p.operationKey || "")
    if (!operationKey || operationKey.length > 40)
        denied("OPERATION_KEY_REQUIRED", "An operation key of at most 40 characters is required")
    const requestHash = hash(request)
    const old = one(operationEntity, {operationKey})
    if (
        old &&
        (old.operationType !== type ||
            old.organizationPartyId !== organizationPartyId ||
            old.userId !== ec.user.userId ||
            old.requestHash !== requestHash)
    )
        denied("OPERATION_KEY_CONFLICT", "Operation key was used for another request")
    const op = {operationKey, requestHash, old, operationType: type, organizationPartyId}
    return old || reserve ? beginPosting(op) : op
}
function complete(op, resultEntityName, resultId, result) {
    // A batch with no representative record publishes only its replay result.
    if (!resultId) resultEntityName = resultId = null
    if (resultId && !resultEntityName) denied("RECORD_REQUIRED", "Name the type of the operation result")
    // Some callers build their own operation after checking a domain-specific key and locking the
    // source. They still claim before publishing the durable audit record and the replay answer together.
    const receipt = capabilityPosting(op) ? null : receipts.claim(postingRequest(op)).row
    if (receipt?.completedDate) denied("OPERATION_KEY_CONFLICT", "Operation was already completed")
    const resultJson = JSON.stringify(result)
    call("create#" + operationEntity, {
        operationKey: op.operationKey,
        operationType: op.operationType,
        organizationPartyId: op.organizationPartyId,
        userId: ec.user.userId,
        submittedDate: ec.user.nowTimestamp,
        completedDate: ec.user.nowTimestamp,
        requestHash: op.requestHash,
        status: "complete",
        resultRecordEntityName: resultEntityName,
        resultRecordId: resultId,
        resultJson
    })
    if (receipt) receipts.complete(receipt, resultJson, resultEntityName, resultId)
}
// A catalog batch (ProductCatalogOperation and its items) extends the OperationReceipt that made it (M6, #45): the
// batch's operationKey is the receipt's scoped key (kind catalog, the batch's operationType, the caller's key and an
// optional scope), the handle every later step names. The receipt is completed with the batch's creation, so a retry of
// the same request answers the same batch (duplicate) and another request under the caller's key is refused.
function claimBatch(operationType, callerKey, scopeKey, request) {
    const asked = {receiptKind: "catalog", operationType, callerKey, scopeKey: scopeKey || null, requestHash: hash(request)}
    try {
        const {row, duplicate} = receipts.claim(asked)
        if (duplicate && !row.completedDate) denied("OPERATION_KEY_CONFLICT", "The operation was already claimed")
        if (!duplicate) receipts.complete(row, JSON.stringify({operationKey: row.operationKey}))
        return {operationKey: row.operationKey, duplicate}
    } catch (error) {
        if (!error.receiptConflict) throw error
        denied("OPERATION_KEY_CONFLICT", "Operation key was used for another request")
    }
}
// A batch's handle as a path segment (a stored file's location): the receipt key without its namespace.
const batchPath = operationKey => String(operationKey).replace(/^@scoped:/, "")
// A link a customer's page writes to an href (a tracking link, an event's join link): an https address with no quote, space
// or angle bracket and no user name, else null (SEC-PSF-84).
const httpsUrl = value => (!String(value || "").includes("'") && webAddress().addressOf(value) ? String(value) : null)
// Whether a state or province a customer entered for an address goes with its country: one of the country's own (its GAT_REGIONS
// rows). A country with none on file takes any that is not another country's; a US territory entered as the country (PRI) takes
// its own US state (USA_PR, the same two-letter code). Leave it out for an address without a state.
function regionOfCountry(geoId, countryGeoId) {
    const region = one("moqui.basic.Geo", {geoId})
    if (!region || region.geoTypeEnumId === "GEOT_COUNTRY") return false
    const some = match => rows("moqui.basic.GeoAssoc", {geoAssocTypeEnumId: "GAT_REGIONS", ...match}).length > 0
    if (some({geoId: countryGeoId, toGeoId: geoId})) return true
    if (some({geoAssocTypeEnumId: "GAT_GROUP_MEMBER", geoId: "USTR", toGeoId: geoId}))
        return region.geoCodeAlpha2 === one("moqui.basic.Geo", {geoId: countryGeoId})?.geoCodeAlpha2
    return !some({geoId: countryGeoId}) && !some({toGeoId: geoId})
}
// For a module whose operations check the caller themselves and run with artifact authorization off. operation(run) runs one so.
// asCaller(read) is a read within it with the caller's own rights, filters among them, when the caller had them: so a list that a page
// shows is made, as only such a one is followed for its new rows (mr-moqui docs/logic/Entity-Watch.md, Lists). The find must be
// both made and run (list, count) within read.
function withoutAuthz() {
    let given = false
    return {
        operation(run) {
            const before = given
            const wasDisabled = ec.artifactExecution.disableAuthz()
            given = !wasDisabled
            try {
                return run()
            } finally {
                given = before
                if (!wasDisabled) ec.artifactExecution.enableAuthz()
            }
        },
        asCaller(read) {
            if (!given) return read()
            given = false
            ec.artifactExecution.enableAuthz()
            try {
                return read()
            } finally {
                ec.artifactExecution.disableAuthz()
                given = true
            }
        }
    }
}
function previous(op) {
    return op.old ? Object.assign(json(op.old.resultJson, {}), {alreadyApplied: true}) : null
}
;({
    withoutAuthz,
    access,
    checkedFind,
    checkedOne,
    checkedOneWith,
    checkedRows,
    checkedRowsIn,
    checkedCall,
    checkedProbe,
    find,
    one,
    oneWith,
    rows,
    map,
    ms,
    active,
    rowInEffect,
    endRow,
    lockRevision,
    requireRevision,
    requireRevisionNamed,
    asRead,
    given,
    keepUnsent,
    pick,
    selectedOption,
    hash,
    mantleBeneath,
    mantleInStack,
    personCall,
    isInternalParty,
    ruleBeneath,
    inLogin,
    denied,
    lockOrganization,
    lockedByCaller,
    withCallersLocks,
    refuseConflict,
    reasonCode,
    check,
    errorsError,
    call,
    uncheckedCall,
    probe,
    uncheckedProbe,
    json,
    money,
    amount,
    requireQuantity,
    requirePersonQuantity,
    dateText,
    calendarDateText,
    bookDay,
    dayStartOf,
    momentOf,
    todayOf,
    rangeDay,
    addDays,
    daysAgo,
    internalOrganizationOf,
    isPlaceholder,
    notReadable,
    readableText,
    masked,
    maskedCard,
    readsNumbers,
    readsAccountCode,
    accountCodeText,
    withoutAccountCode,
    lastFour,
    display,
    personName,
    nameCondition,
    partyNames,
    partyName,
    partyVisible,
    namedParty,
    page,
    pageList,
    operationEntity,
    beginPosting,
    confirmPosting,
    operation,
    complete,
    previous,
    claimBatch,
    batchPath,
    httpsUrl,
    regionOfCountry
})
