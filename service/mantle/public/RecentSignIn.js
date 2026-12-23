/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * The recent sign-in of a PASS operation (mr-moqui docs/security/Recent-Auth.md): whether the visitor signed in within the
 * last five minutes, as the framework's require#RecentAuth has it: a password, a second factor's code or a provider sign-in
 * with its auth_time; never a login key. It asks check#RecentAuth, since the PASS authority runs an operation with
 * authorization disabled (PassAuthority.js), which require#RecentAuth lets through. Through a remote frontend it is the
 * visitor's own sign-in that its delegation carries (passSignedInAt, SEC-PFS-63), never another session's.
 */
const WINDOW_SECONDS = 300
function recent() {
    const signedInAt = ec.user.context.passSignedInAt
    if (signedInAt != null) return ec.user.timestampMillis(ec.user.nowTimestamp) - Number(signedInAt) <= WINDOW_SECONDS * 1000
    return (
        ec.service
            .sync()
            .name("org.moqui.sso.RecentAuthServices.check#RecentAuth")
            .parameters({maxAgeSeconds: WINDOW_SECONDS})
            .call()?.recent === true
    )
}
// Refused with the reason reauthRequired and require#RecentAuth's header.
function required() {
    if (recent()) return
    ec.web?.response?.setHeader("X-Moqui-Reauth", "required")
    const error = new Error("reauthRequired: Confirm it is you: sign in again to do this")
    error.moquiErrorKind = "AuthenticationRequired"
    throw error
}
;({recent, required})
