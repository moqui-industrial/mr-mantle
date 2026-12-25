// The number a party is registered under with a tax authority (TaxAuthorityParty.partyTaxId, encrypted): what of it is answered, and what
// is taken when it is saved. Every service that reads or saves one goes through here; the whole number leaves the server only by
// mantle.other.TaxServices.get#TaxRegistrationNumber.
const {denied, masked, isPlaceholder} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")

// Registrations as a list answers them, the number masked
const listed = rows => Array.from(rows).map(row => Object.assign({}, row.getMap(), {partyTaxId: masked(row.partyTaxId)}))

// The number to store for what a form sent: a form shows the stored one masked, so its masked form sent back is the stored one and
// any other masked text is refused; empty clears it. A new number has the authority's format. One that stays though it could not be
// decrypted comes back as it was read (isPlaceholder): a change of the row leaves it out, and a new row is refused (carried).
function given(value, stored, taxAuthority) {
    const number = String(value ?? "").trim()
    if (!number) return null
    if (stored && (number === masked(stored) || number === stored)) return stored
    if (number.includes("•")) denied("TAX_ID_MASKED", "Enter the whole tax ID, not its masked form")
    checkFormat(number, taxAuthority)
    return number
}

// The number a new row takes, given or from the row before it
function carried(number) {
    if (isPlaceholder(number)) denied("TAX_ID_UNREADABLE", "The stored tax ID could not be decrypted: enter the whole tax ID again")
    return number || null
}

const wholePattern = pattern => "^(?:" + pattern + ")$"
// The authority's format (taxIdFormatPattern), matched in linear time against the whole number. A pattern that cannot be read is a
// fault of the authority's record, not of the number: it is logged and refuses none.
function checkFormat(number, taxAuthority) {
    const pattern = taxAuthority?.taxIdFormatPattern
    if (!pattern) return
    let fits
    try {
        fits = StringUtilities.regexTest(wholePattern(pattern), number)
    } catch (error) {
        ec.logger.warn(
            "Tax authority " +
                taxAuthority.taxAuthorityId +
                ": its tax ID format cannot be read, so no tax ID is checked: " +
                error.message
        )
        return
    }
    if (!fits)
        denied(
            "TAX_ID_FORMAT",
            "The tax ID is not in the format of " + (taxAuthority.description || taxAuthority.taxAuthorityId) + ": " + pattern
        )
}
// A format an administrator saves has to be one that can be read
function checkPattern(pattern) {
    if (!pattern) return
    try {
        StringUtilities.regexTest(wholePattern(pattern), "")
    } catch (error) {
        denied("TAX_ID_PATTERN_INVALID", "The registration format is not a regular expression that can be read")
    }
}
;({masked, listed, given, carried, isPlaceholder, checkPattern})
