// The least time between a project's public request form (/r/<token>) being shown and being sent (ASVS 2.4.2),
// mantle@request-form-min-seconds, 0 (off) as shipped: a form filled in by a script comes back at once. The form's page belongs to no
// session, so the time it was shown goes with it and comes back with the post, signed by a key the server derives from its own
// secret and no script reads (ec.user.serverGrant), for the form's own token: a time of the sender's making is none.
// It holds for twelve hours; a page open longer, or a post with none, is given a new one with its refusal (again) and is sent then.
const PURPOSE = "mantle-request-form-shown"
const HOLDS_SECONDS = 43200
const MOST = 60
// The setting: a whole number of seconds, at most 60.
function least() {
    const seconds = Math.floor(Number(ec.factory.getConfValue("mantle@request-form-min-seconds")) || 0)
    return Math.min(Math.max(seconds, 0), MOST)
}
// The time now, signed for the form of a token; null when no time is asked.
function shown(token) {
    if (!least()) return null
    const at = String(Date.now())
    return at + "." + ec.user.serverGrant(PURPOSE, token + ":" + at, HOLDS_SECONDS)
}
// When the form was shown, by what the page sent back; null for one that is not the server's, for another form, or too old.
function shownAt(token, given) {
    const text = String(given ?? "")
    const end = text.indexOf(".")
    const at = text.slice(0, end)
    return end > 0 && /^\d{10,16}$/.test(at) && ec.user.checkServerGrant(PURPOSE, token + ":" + at, text.slice(end + 1))
        ? Number(at)
        : null
}
// How many seconds are left before the form may be sent; 0 when it may, or when no time is asked.
function left(token, given) {
    const seconds = least()
    if (!seconds) return 0
    const at = shownAt(token, given)
    return at === null ? seconds : Math.max(0, Math.ceil(seconds - (Date.now() - at) / 1000))
}
// The time a refused page sends next: its own while it holds, else a new one.
const again = (token, given) => (shownAt(token, given) === null ? shown(token) : String(given))
;({shown, left, again})
