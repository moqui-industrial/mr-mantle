/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * The words of the public sites' and Smithy's API and the ids they are stored as (Data-Model-Review #31): a site's and a
 * membership's lifecycle are StatusItems, a registration mode, a site role, a profile's discoverability, a site page's role
 * and Smithy's outside run approval are Enumerations. Operations take and answer the words; the rows hold the ids. A word
 * or an id that is not in its table is refused (Unprocessable), naming it: a caller validates its input first. A change of
 * a lifecycle status is checked where the row is written: ForumCore's update (the forum's, Smithy's and the public
 * scripts' writes) and the entity-auto update's status check.
 */
const TABLES = {
    siteStatus: {disabled: "PsiDisabled", published: "PsiPublished"},
    registrationMode: {closed: "PrmClosed", invitation: "PrmInvitation", open: "PrmOpen"},
    memberStatus: {pending: "PspPending", active: "PspActive", suspended: "PspSuspended", ended: "PspEnded"},
    siteRole: {member: "PsroMember", moderator: "PsroModerator", owner: "PsroOwner"},
    discoverability: {hidden: "PpdHidden", members: "PpdMembers", public: "PpdPublic"},
    pageRole: {
        guidelines: "PsprGuidelines",
        about: "PsprAbout",
        delivery: "PsprDelivery",
        returns: "PsprReturns",
        privacy: "PsprPrivacy",
        terms: "PsprTerms"
    },
    outsideRunApproval: {first: "SoraFirst", always: "SoraAlways", never: "SoraNever"}
}
const WORDS = Object.fromEntries(
    Object.entries(TABLES).map(([kind, table]) => [kind, Object.fromEntries(Object.entries(table).map(([w, i]) => [i, w]))])
)
function refuse(message) {
    const error = new Error(message)
    error.moquiErrorKind = "Unprocessable"
    throw error
}
function table(kind, of) {
    const found = of[kind]
    if (!found) refuse("Unknown public word kind " + kind)
    return found
}
/* The stored id of a word, null for none; an unknown word is refused. */
function idOf(kind, word) {
    if (word == null || word === "") return null
    if (!Object.hasOwn(table(kind, TABLES), String(word))) refuse("Unknown " + kind + " word: " + word)
    return table(kind, TABLES)[word]
}
/* The word of a stored id, null for none; an unknown id is refused. */
function wordOf(kind, id) {
    if (id == null || id === "") return null
    if (!Object.hasOwn(table(kind, WORDS), String(id))) refuse("Unknown " + kind + " id: " + id)
    return table(kind, WORDS)[id]
}
;({idOf, wordOf, TABLES})
