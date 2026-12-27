/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * The PASS Account hub and email preferences (mr-pass impl-shop P6, F6; design-shop §9 Shared account screens, design-forum
 * §8, design-crosscut §5.1, X6, X15), built here as the PASS Account foundation's.
 *
 * - The hub (get#AccountHub): one card per app the site mounts that registers one (PublicApps' accountCard: Shop's
 *   AccountOverview summary, Billing's invoices, Support's cases and returns), each asked on its own; one that fails is
 *   named and the others still show.
 * - Where the account is signed in (find#/end#AccountSessions): its live sessions here and at remote frontends, each ended after a
 *   recent sign-in.
 * - Email preferences (get#/store#EmailPreferences): list unsubscribe over ConsentServices' tokens (the /u/ link's token, or
 *   the signed-in account's own lists), the topics, and a link to the Forum's opt-out. Among the topics is each store's
 *   "cart reminders" (the site's Shop store), which a signed-in customer turns on with store#PartyConsent (purpose
 *   PcpCartReminder on the store's topic list) and Commerce's cart recovery requires (check#CartReminderConsent; guests never
 *   get recovery). Commerce P9 follow-up (Nov 6): each store's "review requests" too (PcpReviewRequest), which the review
 *   request needs (check#ReviewRequestConsent); the topics and their lists are StoreTopics.js'. A checkout opt-in waiting for
 *   confirmation is confirmed here: by the receipt's link (?confirmToken=, read only; its button confirms) or, for a signed-in
 *   account with its email verified, on opening the page.
 * - Marketing's context (impl-marketing P7, F25; design-marketing §13 EmailPreferences): the sending organization's lists offered on
 *   the site's Marketing mount, with the recipient's state on each (MarketingPortal.js preferencesContext): by a list link's
 *   token its list's organization, signed in the mount's organization. Turning one off unsubscribes it (with the reason given,
 *   kept on the withdrawal's PartyConsent.comments); turning one on files a public request for the recipient's address (a
 *   verified account's own address accepted at once); "no more email from" the organization leaves all its lists and withdraws
 *   its marketing email for it alone (unsubscribe#ContactListParty's organization scope). A legacy token keeps working.
 * Reads and writes are the authority's own (authorization disabled), after these checks.
 */
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const publicApps = () => ec.resource.script("component://mr-mantle/service/mantle/public/PublicApps.js")
const storeTopics = () => ec.resource.script("component://mr-mantle/service/mantle/public/StoreTopics.js")
const marketingPortal = () => ec.resource.script("component://mr-mantle/service/mantle/marketing/MarketingPortal.js")
const {find, one, rows, call, ms} = lib
const {text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
function refuse(kind, code, message) {
    const error = new Error(code + ": " + message)
    error.moquiErrorKind = kind
    throw error
}
const signedIn = () => {
    if (!ec.user.userId || !ec.user.userAccount?.partyId)
        refuse("AuthenticationRequired", "SIGN_IN_REQUIRED", "Sign in to see your account")
    return ec.user.userAccount.partyId
}
function siteOf(siteId) {
    const site = siteId ? one("mantle.public.PublicSite", {siteId}) : null
    if (!site || site.statusId !== "PsiPublished") refuse("NotFound", "NOT_AVAILABLE", "This site is not available")
    return site
}

// ===== the hub =====
// get#AccountHub: the signed-in account's cards from the apps the site mounts (each asked in a transaction of its own; one
// that fails shows that it cannot be read now), and the account's links.
function getAccountHub(p) {
    const site = siteOf(p.siteId)
    signedIn()
    const cards = []
    for (const [app, registration] of Object.entries(publicApps().apps)) {
        if (!registration.accountCard || !publicApps().mount(site.siteId, app)) continue
        ec.message.pushErrors()
        try {
            const out =
                ec.service
                    .sync()
                    .name(registration.accountCard)
                    .parameters({input: {siteId: site.siteId}})
                    .requireNewTransaction(true)
                    .call() || {}
            if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
            if (out.result) cards.push(Object.assign({app}, out.result))
        } catch (error) {
            ec.logger.warn("Account hub card " + app + " of site " + site.siteId + ": " + String(error.message).split("\n")[0])
            cards.push({app, title: app, lines: ["This cannot be shown right now."], url: null, failed: true})
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    }
    const account = ec.user.userAccount
    return {
        account: {name: account.userFullName || account.username || "", emailAddress: account.emailAddress || ""},
        cards,
        links: {
            settings: publicApps().pageUrl(site.siteId, "account", "/Settings"),
            sessions: publicApps().pageUrl(site.siteId, "account", "/Sessions"),
            emailPreferences: publicApps().pageUrl(site.siteId, "account", "/EmailPreferences")
        }
    }
}

// Whether the signed-in account's current email address is verified (a PASS account's VerifiedAddress of it).
const emailVerified = () => ec.resource.script("component://mr-mantle/service/mantle/public/ConfirmedAddress.js").currentVerified()
// ===== a store's topics (StoreTopics.js) =====
const cartReminderList = (productStoreId, create) => storeTopics().topicList("cartReminders", productStoreId, create)
const cartReminderOn = (partyId, productStoreId) => storeTopics().topicOn("cartReminders", partyId, productStoreId)
const topicOrder = ["cartReminders", "reviewRequests"]
const topicIdOf = (topic, store) => topic + ":" + store.productStoreId
// The stores whose topics a site offers: its Shop mount's store.
function siteStores(siteId) {
    const mount = publicApps().mount(siteId, "shop")
    const store = mount?.targetId ? one("mantle.product.store.ProductStore", {productStoreId: mount.targetId}) : null
    return store ? [store] : []
}

// The organizations a site serves: the target of each enabled mount of an organization app (Billing, Support, Sales,
// Marketing, Supplier) and the organization of its Shop mount's store. The site's own preferences page shows and ends the
// account's memberships only of these organizations' lists and of lists of no organization; another organization's lists
// are the business host's page's (SEC-PSF-89).
function siteOrganizations(siteId) {
    const kinds = publicApps().apps
    const organizations = new Set()
    for (const m of rows("mantle.public.PublicSiteApp", {siteId})) {
        if (m.disabled === "Y" || !m.targetId) continue
        const target = kinds[m.appCode]?.target
        if (target === "organization") organizations.add(m.targetId)
        else if (target === "productStore") {
            const store = one("mantle.product.store.ProductStore", {productStoreId: m.targetId})
            if (store?.organizationPartyId) organizations.add(store.organizationPartyId)
        }
    }
    return organizations
}
const siteList = (organizations, list) => !list.ownerPartyId || organizations.has(list.ownerPartyId)

// ===== Marketing's context (impl-marketing P7) =====
// The opt-out reasons the page offers (design-marketing §13 EmailPreferences), kept as the withdrawal's comments.
const optOutReasons = [
    {reasonId: "tooFrequent", label: "Too frequent"},
    {reasonId: "notRelevant", label: "Not relevant to me"},
    {reasonId: "neverSignedUp", label: "I never signed up"},
    {reasonId: "other", label: "Other"}
]
function reasonTextOf(choices) {
    const reason = optOutReasons.find(row => row.reasonId === text(choices.reason))
    const other = text(choices.reasonText).replace(/[\r\n]+/g, " ").slice(0, 200)
    if (!reason) return other || null
    return (reason.reasonId === "other" && other ? "Other: " + other : reason.label).slice(0, 255)
}
const listLinks = () => ec.resource.script("component://mr-mantle/service/mantle/party/ListLinks.js")
// A list link's token row (resolve#UnsubscribeToken has checked it), its list's organization.
function tokenRowOf(token) {
    const row = one("mantle.marketing.contact.ContactListToken", {tokenHash: ec.user.singleUseCodeHash(text(token))})
    const list = row ? one("mantle.marketing.contact.ContactList", {contactListId: row.contactListId}) : null
    return row && list ? {row, organizationPartyId: list.ownerPartyId || null} : null
}
// The site's Marketing context for a party and organization (null when the site offers none of its lists), with the reasons.
function marketingOf(siteId, organizationPartyId, partyId) {
    const context = marketingPortal().preferencesContext(siteId, organizationPartyId, partyId)
    return context ? Object.assign(context, {reasons: optOutReasons}) : null
}
// Whether the signed-in account's address, on its party too, is verified.
const ownAddressVerified = partyId => emailVerified() && !!accountMechOf(partyId)
// The account's own email address on its party (the contact mech of its current address), or null.
function accountMechOf(partyId) {
    const address = text(ec.user.userAccount?.emailAddress).toLowerCase()
    if (!address) return null
    return (
        rows("mantle.party.contact.PartyContactMechInfo", {partyId, contactMechTypeEnumId: "CmtEmailAddress"}).find(
            info => lib.active(info) && text(info.infoString).toLowerCase() === address
        )?.contactMechId || null
    )
}
// Marketing's choices of a store: {topics: {contactListId: on}, reason, reasonText, leaveOrganization}, against the context
// shown. Off unsubscribes (with the reason); on files a request (changeTopics); leaving the organization ends all its lists and
// withdraws its marketing email for it. A topic not offered is left alone.
function storeMarketing(site, marketing, choices, who) {
    if (!marketing || !choices) return
    const on = value => value === true || value === "true" || value === "Y" || value === "on"
    const reasonText = reasonTextOf(choices)
    if (on(choices.leaveOrganization)) {
        call("mantle.party.ConsentServices.unsubscribe#ContactListParty", {
            ...(who.token ? {token: who.token} : {partyId: who.partyId}),
            allMarketing: true,
            organizationPartyId: marketing.organizationPartyId,
            reasonText
        })
        return
    }
    const wanted = choices.topics || {}
    const turnOn = []
    for (const topic of marketing.topics) {
        if (!Object.hasOwn(wanted, topic.contactListId)) continue
        const want = on(wanted[topic.contactListId])
        const isOn = topic.state === "subscribed" || topic.state === "pending"
        if (want === isOn) continue
        if (want) {
            // P22: a text message topic is never turned on from the email page (it needs a phone number's own evidence); a
            // list link turns one on again only as the undo of its own unsubscribe within a day (SEC-PSS-44)
            if (topic.channelEnumId !== "MdcSms" && (!who.token || listLinks().undoable(who.tokenRow, topic.contactListId)))
                turnOn.push(topic.contactListId)
            continue
        }
        call("mantle.party.ConsentServices.unsubscribe#ContactListParty", {
            ...(who.token ? {token: who.token} : {partyId: who.partyId}),
            contactListId: topic.contactListId,
            reasonText
        })
    }
    if (turnOn.length)
        marketingPortal().changeTopics({
            siteId: site.siteId,
            organizationPartyId: marketing.organizationPartyId,
            partyId: who.partyId,
            contactMechId: who.contactMechId,
            contactListIds: turnOn,
            verifiedAccount: !!who.verifiedAccount
        })
}
// The lists the page shows apart from Marketing's topics (each list once).
const apartFrom = (lists, marketing) =>
    marketing ? lists.filter(list => !marketing.topics.some(topic => topic.contactListId === list.contactListId)) : lists

// ===== email preferences =====
// get#EmailPreferences: by a list link's token (its list and the party's other lists of that organization; anonymous),
// or for the signed-in account (its current lists, the site's store topics, and the Forum's opt-out link).
function getEmailPreferences(p) {
    const site = siteOf(p.siteId)
    const forumUrl = publicApps().mount(site.siteId, "account") ? publicApps().pageUrl(site.siteId, "account", "/Settings") : null
    // a receipt's confirmation link: read only (a mail scanner's fetch changes nothing); the page's button confirms
    if (text(p.confirm)) {
        const checkout = storeTopics().checkoutOfCode(site.siteId, p.confirm)
        if (!checkout) refuse("NotFound", "NOT_AVAILABLE", "This confirmation link is not valid or has expired")
        return Object.assign(storeTopics().confirmView(checkout), {lists: [], topics: [], forumUrl})
    }
    if (text(p.token)) {
        const resolved = call("mantle.party.ConsentServices.resolve#UnsubscribeToken", {token: text(p.token)})
        const tokenOf = tokenRowOf(p.token)
        const marketing = tokenOf ? marketingOf(site.siteId, tokenOf.organizationPartyId, tokenOf.row.partyId) : null
        // a link turns a topic on again only as the undo of its own unsubscribe within a day (SEC-PSS-44)
        if (marketing)
            for (const topic of marketing.topics)
                topic.canSubscribe =
                    topic.state === "subscribed" ||
                    topic.state === "pending" ||
                    listLinks().undoable(tokenOf.row, topic.contactListId)
        return {
            mode: "token",
            // anything else the link may not subscribe to needs the page's sign-in
            signInToSubscribe: true,
            organizationName: resolved.organizationName || "",
            maskedAddress: resolved.maskedAddress || "",
            marketingWithdrawn: !!resolved.marketingWithdrawn,
            marketing,
            lists: apartFrom(Array.from(resolved.listList || []), marketing).map(list => ({
                contactListId: list.contactListId,
                name: list.contactListName || "",
                description: list.description || "",
                subscribed: !!list.subscribed,
                pending: !!list.unsubscribePending,
                fromLink: !!list.isTokenList,
                // the link subscribes again only a list it unsubscribed itself, within a day (SEC-PSS-44)
                canSubscribe: !!list.subscribed || !!list.undoable
            })),
            topics: [],
            forumUrl
        }
    }
    const partyId = signedIn()
    const stores = siteStores(site.siteId)
    // a verified account's checkout opt-ins made with this email, waiting for confirmation, are confirmed by signing in
    if (emailVerified())
        for (const store of stores)
            confirmApart(() => storeTopics().confirmVerified(store.productStoreId, partyId, ec.user.userAccount.emailAddress))
    const organizations = siteOrganizations(site.siteId)
    const lists = rows("mantle.marketing.contact.ContactListParty", {partyId})
        .filter(row => lib.active(row))
        .map(row => ({row, list: one("mantle.marketing.contact.ContactList", {contactListId: row.contactListId})}))
        .filter(
            ({list}) =>
                list &&
                siteList(organizations, list) &&
                !storeTopics().topicListTypes().includes(list.contactListTypeEnumId) &&
                list.contactListTypeEnumId !== "MAILBOX" &&
                !list.archivedDate
        )
        .map(({row, list}) => ({
            contactListId: list.contactListId,
            name: list.contactListName || "",
            description: list.description || "",
            subscribed: !["CLPT_UNSUBSCRIBED", "CLPT_UNSUBS_PENDING", "CLPT_PENDING"].includes(row.statusId),
            pending: row.statusId === "CLPT_UNSUBS_PENDING",
            // a checkout's opt-in waiting for its confirmation (StoreTopics.js)
            confirmPending: row.statusId === "CLPT_PENDING",
            fromLink: false
        }))
    const topics = storeTopics().topics
    const marketing = marketingOf(site.siteId, publicApps().mount(site.siteId, "marketing")?.targetId || null, partyId)
    // a list turned on is on at once, with no message to confirm it
    if (marketing) marketing.acceptedAtOnce = ownAddressVerified(partyId)
    return {
        mode: "account",
        emailAddress: ec.user.userAccount.emailAddress || "",
        marketing,
        lists: apartFrom(lists, marketing),
        topics: stores.flatMap(store =>
            topicOrder
                .map(topic => ({
                    topicId: topicIdOf(topic, store),
                    name: topics[topic].name(store.storeName || "this store"),
                    description: topics[topic].description,
                    on: storeTopics().topicOn(topic, partyId, store.productStoreId)
                }))
                .map(row =>
                    Object.assign(row, {
                        confirmPending:
                            !row.on && storeTopics().topicPending(row.topicId.split(":")[0], partyId, store.productStoreId)
                    })
                )
        ),
        forumUrl
    }
}
// store#EmailPreferences: by a list link's token, the lists chosen (apply#UnsubscribePreferences: each list of the
// organization offered, or all marketing email); for the signed-in account, its lists unsubscribed or kept and the site's
// store topics turned on or off (store#PartyConsent on the store's topic list, source PcsForm). The preferences after.
function storeEmailPreferences(p) {
    const site = siteOf(p.siteId)
    const choices = typeof p.choices === "string" ? lib.json(p.choices, {}) : p.choices || {}
    const on = value => value === true || value === "true" || value === "Y" || value === "on"
    if (text(p.confirm)) {
        if (!on(choices.confirm)) return getEmailPreferences({siteId: site.siteId, confirm: p.confirm})
        const checkout = storeTopics().confirmByCode(site.siteId, p.confirm)
        if (!checkout) refuse("NotFound", "NOT_AVAILABLE", "This confirmation link is not valid or has expired")
        return getEmailPreferences({siteId: site.siteId, confirm: p.confirm})
    }
    if (text(p.token)) {
        const lists = Object.entries(choices.lists || {}).map(([contactListId, subscribed]) => ({
            contactListId,
            subscribed: on(subscribed)
        }))
        // P7: the reason chosen from Marketing's list (or the text given)
        const reasonText = reasonTextOf(choices.marketing || {}) || text(choices.reason).slice(0, 255) || null
        call("mantle.party.ConsentServices.apply#UnsubscribePreferences", {
            token: text(p.token),
            listChoices: lists,
            unsubscribeAll: on(choices.unsubscribeAll),
            reasonText
        })
        if (!on(choices.unsubscribeAll) && choices.marketing) {
            const tokenOf = tokenRowOf(p.token)
            const marketing = tokenOf ? marketingOf(site.siteId, tokenOf.organizationPartyId, tokenOf.row.partyId) : null
            storeMarketing(site, marketing, choices.marketing, {
                token: text(p.token),
                tokenRow: tokenOf?.row || null,
                partyId: tokenOf?.row.partyId,
                contactMechId: tokenOf?.row.contactMechId || null
            })
        }
        return getEmailPreferences({siteId: site.siteId, token: p.token})
    }
    const partyId = signedIn()
    // F124: a pending checkout choice declined on the page (its decline box, never an unchecked box: a pending choice shows
    // unchecked) ends that pending membership, so neither the receipt's link nor a verified sign-in confirms it later
    const declined = choices.decline || {}
    const listOf = value => (Array.isArray(value) ? value : value ? [value] : []).map(text).filter(Boolean)
    const organizations = siteOrganizations(site.siteId)
    const ofSite = contactListId => {
        const list = one("mantle.marketing.contact.ContactList", {contactListId})
        return !!list && siteList(organizations, list)
    }
    for (const contactListId of listOf(declined.lists)) if (ofSite(contactListId)) storeTopics().declinePending(contactListId, partyId)
    const declineStores = siteStores(site.siteId)
    for (const topicId of listOf(declined.topics)) {
        const [topic, productStoreId] = topicId.split(":")
        if (topicOrder.includes(topic) && declineStores.some(row => row.productStoreId === productStoreId))
            storeTopics().endTopicPending(topic, partyId, productStoreId)
    }
    for (const [contactListId, subscribed] of Object.entries(choices.lists || {})) {
        const row = rows("mantle.marketing.contact.ContactListParty", {partyId, contactListId: text(contactListId)}).find(item =>
            lib.active(item)
        )
        // a checkout opt-in waiting for its confirmation is not a subscription to end
        if (!row || on(subscribed) || row.statusId === "CLPT_PENDING") continue
        // nor a list of an organization the site does not serve (SEC-PSF-89)
        if (!ofSite(row.contactListId)) continue
        call("mantle.party.ConsentServices.unsubscribe#ContactListParty", {contactListId: row.contactListId, partyId})
    }
    // P7: Marketing's topics of the site's organization
    if (choices.marketing) {
        const marketing = marketingOf(site.siteId, publicApps().mount(site.siteId, "marketing")?.targetId || null, partyId)
        storeMarketing(site, marketing, choices.marketing, {
            partyId,
            contactMechId: accountMechOf(partyId),
            verifiedAccount: ownAddressVerified(partyId)
        })
    }
    const stores = siteStores(site.siteId)
    for (const [topicId, wanted] of Object.entries(choices.topics || {})) {
        const [topic, productStoreId] = text(topicId).split(":")
        const store = topicOrder.includes(topic) ? stores.find(row => row.productStoreId === productStoreId) : null
        if (!store || on(wanted) === storeTopics().topicOn(topic, partyId, store.productStoreId)) continue
        // a topic's email goes to the account's address, so turning one on needs that address verified (Shop P6 review);
        // turning one off never does
        if (on(wanted) && !emailVerified())
            refuse(
                "Unauthorized",
                "VERIFY_REQUIRED",
                "Verify your email address to turn on " + (topic === "cartReminders" ? "cart reminders" : "review requests")
            )
        call("mantle.party.ConsentServices.store#PartyConsent", {
            partyId,
            purposeEnumId: storeTopics().topics[topic].purposeEnumId,
            statusId: on(wanted) ? "PconGranted" : "PconWithdrawn",
            contactListId: storeTopics().topicList(topic, store.productStoreId, true),
            sourceEnumId: "PcsForm",
            evidenceText: "Email preferences of site " + site.siteId
        })
        // turned off here: a checkout's choice still waiting is not confirmed later
        if (!on(wanted)) storeTopics().endTopicPending(topic, partyId, store.productStoreId)
    }
    return getEmailPreferences({siteId: site.siteId})
}
// apply#OneClickUnsubscribe: RFC 8058's one-click POST to a list link: the token's list unsubscribed at once, as
// unsubscribe#ContactListParty confirms a one-click call, even on a list that asks unsubscribe confirmation (SEC-PSS-45)
function oneClick(p) {
    siteOf(p.siteId)
    const resolved = call("mantle.party.ConsentServices.resolve#UnsubscribeToken", {token: text(p.token)})
    call("mantle.party.ConsentServices.unsubscribe#ContactListParty", {
        token: text(p.token),
        contactListId: resolved.contactListId,
        listUnsubscribe: "One-Click"
    })
    return {unsubscribed: true}
}
// check#CartReminderConsent (Commerce's cart recovery, impl-commerce P10): whether a party turned on a store's cart
// reminders; never true for a party with no account (a guest).
function checkCartReminder(p) {
    const hasAccount = !!p.partyId && find("moqui.security.UserAccount", {partyId: p.partyId}).count() > 0
    return {consented: hasAccount && cartReminderOn(p.partyId, p.productStoreId)}
}
// check#ReviewRequestConsent (the review request, Commerce P9 follow-up): whether a party has a store's review requests on;
// a guest's confirmed checkout opt-in counts (the request's page asks them to sign in to write the review).
function checkReviewRequest(p) {
    return {consented: !!p.partyId && storeTopics().topicOn("reviewRequests", p.partyId, p.productStoreId)}
}
// A confirmation apart from the page (each opt-in is granted in a transaction of its own): one that fails is logged and the
// page still shows.
function confirmApart(work) {
    ec.message.pushErrors()
    try {
        work()
    } catch (error) {
        ec.logger.error("Checkout opt-ins not confirmed: " + String(error.message).split("\n")[0])
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}

// ===== where the account is signed in =====
// Both sorts of sign-in a site's visitor has: a web session of this server (the framework's find#Sessions, by its visit) and
// one a remote PASS frontend holds: its credential (DelegatedSession) with the web session here it was issued in, whose
// cookie the frontend keeps, shown as one and ended as one (7.5.2 of mr-pass docs/ASVS-Matrix.md).
const DELEGATED = "moqui.security.public.DelegatedSession"
const VISIT = "moqui.server.Visit"
const MAX_SHOWN = 100
// a web session is written in the background: one this new may have no row yet, only its visit
const UNWRITTEN_MS = 120000
const findSessions = parameters =>
    Array.from(call("org.moqui.admin.IdentityServices.find#Sessions", {...parameters, limit: 500}).sessionList || [])
const liveDelegations = () =>
    Array.from(
        find(DELEGATED, {userId: ec.user.userId, revokedDate: null})
            .condition("expireDate", "greater", ec.user.nowTimestamp)
            .orderBy("-createdDate")
            .list()
    )
// The caller's own sign-in: the delegation its request came with, and the visits that are its own.
function ownSignIn() {
    const delegationId = ec.user.context.passDelegationId || null
    const visitId = delegationId ? one(DELEGATED, {delegatedSessionId: delegationId})?.visitId : null
    return {delegationId, visitIds: [ec.user.sessionKey, visitId].filter(Boolean).map(String)}
}
// The account's live sign-ins, the caller's own first, then the latest: {sessionKey, client, place, startedDate, lastSeenDate,
// current}. Never a token, a cookie or an address of a frontend's server.
function liveSessions() {
    const {delegationId, visitIds} = ownSignIn()
    const delegations = liveDelegations()
    const frontends = new Set(delegations.map(row => row.visitId).filter(Boolean))
    const since = Number(ms(ec.user.nowTimestamp)) - UNWRITTEN_MS
    const web = [
        ...findSessions({activeOnly: true}).filter(row => row.active),
        ...findSessions({sinceDays: 1}).filter(row => !row.active && !row.endedDate && row.startedDate >= since)
    ]
        // a frontend's web session is its delegation's row
        .filter(row => !frontends.has(row.sessionKey) && !(delegationId && visitIds.includes(row.sessionKey)))
        .map(row => ({
            sessionKey: row.sessionKey,
            client: row.clientSummary || "",
            place: row.clientPlace || row.clientAddress || "",
            startedDate: row.startedDate,
            lastSeenDate: row.lastSeenDate,
            current: row.current
        }))
    const delegated = delegations.map(row => ({
        sessionKey: "delegation:" + row.delegatedSessionId,
        client: one("mantle.public.PublicSite", {siteId: row.siteId})?.name || row.siteId,
        place: "",
        startedDate: ms(row.createdDate),
        lastSeenDate: null,
        current: row.delegatedSessionId === delegationId
    }))
    return [...web, ...delegated].sort((a, b) => Number(b.current) - Number(a.current) || b.startedDate - a.startedDate)
}
// The latest hundred, and how many more there are.
function shownSessions() {
    const all = liveSessions()
    return {sessions: all.slice(0, MAX_SHOWN), more: Math.max(0, all.length - MAX_SHOWN)}
}
function findAccountSessions(p) {
    siteOf(p.siteId)
    signedIn()
    return shownSessions()
}
// Ends the visits' web sessions, on every server, whatever they number.
function endVisits(visitIds) {
    const ids = Array.from(new Set(visitIds.filter(Boolean).map(String)))
    for (let i = 0; i < ids.length; i += 500)
        call("org.moqui.admin.IdentityServices.revoke#Sessions", {userId: ec.user.userId, sessionKeyList: ids.slice(i, i + 500)})
}
// Ends the sign-in named, or with allOthers every one but the caller's, listed or not, after a recent sign-in
// (RecentSignIn.js): a frontend's credential and its web session here together. A key that is not one of the account's own
// live sign-ins is NOT_AVAILABLE; the caller's own ends by signing out.
function endAccountSessions(p) {
    siteOf(p.siteId)
    signedIn()
    ec.resource.script("component://mr-mantle/service/mantle/public/RecentSignIn.js").required()
    const {userId} = ec.user
    const all = text(p.allOthers) === "true"
    const {delegationId, visitIds} = ownSignIn()
    const others = liveSessions().filter(row => !row.current)
    const ending = all ? others : others.filter(row => row.sessionKey === text(p.sessionKey))
    if (!ending.length && !all) refuse("NotFound", "NOT_AVAILABLE", "That session has ended")
    const named = all ? null : ending[0].sessionKey
    const delegations = liveDelegations().filter(row => row.delegatedSessionId !== delegationId)
    // the visits to end: the one named, or that of the delegation named; every delegation issued in it ends with it
    const visitOf = named?.startsWith("delegation:")
        ? delegations.find(row => "delegation:" + row.delegatedSessionId === named)?.visitId
        : named
    for (const row of delegations)
        if (all || "delegation:" + row.delegatedSessionId === named || (visitOf && row.visitId === visitOf))
            call("update#" + DELEGATED, {delegatedSessionId: row.delegatedSessionId, revokedDate: ec.user.nowTimestamp})
    if (!all) endVisits([visitOf].filter(id => !visitIds.includes(String(id))))
    else if (!delegationId) call("org.moqui.admin.IdentityServices.revoke#Sessions", {allOthers: true})
    // the caller's own web session here is not this request's: every other one by its visit
    else
        endVisits(
            [VISIT, "moqui.server.HttpSession"].flatMap(entity =>
                Array.from(
                    find(entity, entity === VISIT ? {userId, thruDate: null} : {userId})
                        .condition("visitId", "not-in", visitIds.length ? visitIds : ["_NA_"])
                        .selectField("visitId")
                        .list()
                ).map(row => row.visitId)
            )
        )
    return {ended: ending.length, ...shownSessions()}
}

const operations = {getAccountHub, findAccountSessions, endAccountSessions, getEmailPreferences, storeEmailPreferences, oneClick, checkCartReminder, checkReviewRequest}
;({
    cartReminderOn,
    cartReminderList,
    siteOrganizations,
    execute: (op, parameters) => {
        if (!operations[op]) throw new Error("Unknown account hub operation " + op)
        const wasDisabled = ec.artifactExecution.disableAuthz()
        try {
            return operations[op](parameters || {})
        } finally {
            if (!wasDisabled) ec.artifactExecution.enableAuthz()
        }
    }
})
