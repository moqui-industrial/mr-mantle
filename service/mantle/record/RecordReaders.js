// Whether a user may open a record, asked as that user: under a screen their own groups hold, with their own organizations
// and filters, never under the grants of the one who changed or wrote, nor under those of the screen or service that asks
// (filter#RecordVisibleUsers in CommunicationServices.xml, WorkNotices.js, WorkItems.js).
//
// Not inert: it signs users in, in scopes of their own.

// The first of the screens the signed-in user's groups allow for all actions, by their rows decided as the framework decides
// them (authz.rs decide: an always-allow over a deny over an allow), and only one the framework counts for the user
// (isPermittedOwn: not a group they turned off for agents), whose grant holds for what it calls too. It is chosen from the rows
// alone, so a screen they do not hold records no authorization failure. A deny of any of the screens (an app root around an allowed inner screen) that no
// always-allow of that screen overrides leaves none: it fails closed.
function heldScreen(screens) {
    const groupIds = Array.from(ec.user.getUserGroupIdSet() || [])
    if (!groupIds.length) return null
    const rows = Array.from(
        ec.entity
            .find("moqui.security.ArtifactAuthzCheckView")
            .condition("userGroupId", "in", groupIds)
            .condition("artifactTypeEnumId", "AT_XML_SCREEN")
            .condition("authzActionEnumId", "in", ["AUTHZA_ALL", "AUTHZA_VIEW"])
            .disableAuthz()
            .list()
    )
    // a pattern that does not compile: a deny of it applies (fails closed), another is skipped
    const names = (row, location) => {
        if (row.nameIsPattern !== "Y") return row.artifactName === location
        try {
            return new RegExp(`^(?:${row.artifactName})$`).test(location)
        } catch (error) {
            return row.authzTypeEnumId === "AUTHZT_DENY"
        }
    }
    const typed = (location, authzTypeEnumId, all) =>
        rows.some(
            row =>
                names(row, location) &&
                row.authzTypeEnumId === authzTypeEnumId &&
                (!all || (row.authzActionEnumId === "AUTHZA_ALL" && row.inheritAuthz === "Y"))
        )
    if (screens.some(location => typed(location, "AUTHZT_DENY") && !typed(location, "AUTHZT_ALWAYS"))) return null
    return (
        screens.find(
            location =>
                (typed(location, "AUTHZT_ALWAYS", true) || typed(location, "AUTHZT_ALLOW", true)) &&
                !!ec.artifactExecution.isPermittedOwn(location, "AT_XML_SCREEN", "AUTHZA_VIEW")
        ) || null
    )
}
// The screens on the caller's artifact stack, innermost first.
const stackScreens = () =>
    Array.from(ec.artifactExecution.getStackArray() || [])
        .filter(frame => frame.typeEnumId === "AT_XML_SCREEN")
        .map(frame => String(frame.name))
const screenList = text =>
    String(text || "")
        .split(",")
        .map(location => location.trim())
        .filter(location => location)
// The apps that open records of an entity (mantle.record.RecordLinkScreen), each as eachReader takes it: a list of its screens.
const appsOf = recordEntityName =>
    Array.from(
        ec.entity
            .find("mantle.record.RecordLinkScreen")
            .condition("recordEntityName", recordEntityName)
            .orderBy("sequenceNum,screenLocation")
            .useCache(true)
            .disableAuthz()
            .list(),
        row => [row.screenLocation]
    )
// Runs body(account, app) as each of the users in turn, under the first screen that user holds of the first of the apps where
// they hold one, with what they see set up as their app does. An app is a list of screens, one inside the other. A user who
// cannot sign in now or holds none of the screens is left out, and one whose body fails is logged and left out; what names the
// check in the log. Answers whether they were all asked: false, logged, when the whole failed.
//
// Only a service's own code may call it (runAsSystem).
function eachReader(userIds, apps, what, body) {
    const wanted = Array.from(new Set(Array.from(userIds || [], id => String(id)).filter(id => id)))
    if (!wanted.length || !apps.some(screens => screens.length)) return true
    const accounts = Array.from(
        ec.entity
            .find("moqui.security.UserAccount")
            .condition("userId", "in", wanted)
            .selectField("userId,username")
            .disableAuthz()
            .list()
    )
    const run = account => {
        if (ec.user.internalLoginUser(account.username) !== true || ec.user.userId !== account.userId) return
        let location = null
        const app = apps.find(screens => screens.length && (location = heldScreen(screens)))
        if (!app) return
        // An internal login does not render a screen's pre-actions. Populate this reader's organization filter before the
        // first entity lookup, exactly as their app does when they open the record.
        ec.service.sync().name("mantle.party.PartyServices.setup#UserOrganizationInfo").call()
        if (ec.message.hasError()) return
        ec.artifactExecution.runAsUser(location, () => body(account, app))
    }
    try {
        ec.artifactExecution.runAsSystem(() => {
            for (const account of accounts) {
                try {
                    run(account)
                } catch (error) {
                    ec.logger.warn(`Whether user ${account.userId} may open ${what} was not found: ${error}`)
                } finally {
                    // a refused sign-in or check is not the caller's error
                    ec.message.clearErrors()
                }
            }
            if (ec.user.userId) ec.user.logoutLocal()
        })
        return true
    } catch (error) {
        ec.logger.error(`Who may open ${what} was not found, so no one is told of it: ${error}`)
        return false
    }
}

;({stackScreens, screenList, appsOf, eachReader})
