/* The demo community's content (CommunityDemoServices.xml load#CommunityDemo): the site ZIZI_COMMUNITY, its Forum and its
 * Smithy. Everything but the site's own rows is written through the services PASS calls, as the demo users, each step at a
 * time before the load. CC0 plus patent grant. */
const {one} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const SITE = "ZIZI_COMMUNITY"
const DAY = 86400000
const people = {
    john: {userId: "EX_JOHN_DOE", username: "john.doe", handle: "jdoe", displayName: "John Doe", role: "PsroOwner"},
    joe: {userId: "ORG_ZIZI_JD", username: "joe.developer", handle: "joe", displayName: "Joe Developer", role: "PsroMember"},
    bob: {userId: "ORG_ZIZI_BD", username: "bob.developer", handle: "bob", displayName: "Bob Developer", role: "PsroMember"}
}
const start = Date.now()

function call(name, parameters) {
    const out = ec.service.sync().name(name).parameters(parameters).call()
    if (ec.message.hasError()) throw new Error(name + ": " + ec.message.getErrorsString())
    return out || {}
}
/* An operation of the Forum or Smithy, which takes its input as a map: its result. */
const operation = (name, input) => call(name, {input: {siteId: SITE, ...input}}).result || {}
/* Runs step signed in as one of the people, daysAgo before the load. The steps are not in the order of their dates, so the
 * date of the person's last post, from which the forum counts the wait before the next one, is taken away after each. */
function as(who, daysAgo, step) {
    ec.user.internalLoginUser(people[who].username)
    ec.user.setEffectiveTime(start - Math.round(daysAgo * DAY))
    try {
        const out = step()
        const {partyId} = ec.user.userAccount
        if (one("mantle.forum.ForumMemberState", {siteId: SITE, partyId})?.lastPostedDate)
            call("update#mantle.forum.ForumMemberState", {siteId: SITE, partyId, lastPostedDate: null})
        return out
    } finally {
        ec.user.setEffectiveTime(null)
        ec.user.logoutUser()
    }
}

function loadSite() {
    if (one("mantle.public.PublicSite", {siteId: SITE})) return
    const joined = start - 60 * DAY
    call("create#mantle.public.PublicSite", {
        siteId: SITE,
        ownerPartyId: "ORG_ZIZI_SERVICES",
        name: "Biziwork",
        statusId: "PsiPublished",
        registrationModeEnumId: "PrmClosed",
        approvalRequired: "N",
        locale: "en",
        timeZone: "America/Chicago",
        policyRevision: 1,
        generation: 1
    })
    call("create#mantle.public.PublicSiteHost", {hostname: "community.zizi.localhost", siteId: SITE, canonical: "Y"})
    for (const [app, pathPrefix] of [["smithy", "/"], ["forum", "/forum"], ["account", "/account"], ["members", "/members"]])
        call("create#mantle.public.PublicSiteApp", {siteId: SITE, appMountId: app, appCode: app, pathPrefix})
    for (const {userId, handle, displayName, role} of Object.values(people)) {
        const {partyId, emailAddress} = one("moqui.security.UserAccount", {userId})
        call("create#mantle.public.PublicSiteParty", {
            siteId: SITE,
            partyId,
            statusId: "PspActive",
            roleEnumId: role,
            joinedDate: joined,
            revision: 1
        })
        call("create#mantle.public.PublicSiteProfile", {
            siteId: SITE,
            partyId,
            handle,
            displayName,
            discoverabilityEnumId: "PpdPublic",
            revision: 1
        })
        // past an account's first posts, which the forum holds for a moderator
        call("create#mantle.forum.ForumMemberState", {
            siteId: SITE,
            partyId,
            trustLevelEnumId: "FtlMember",
            approvedContributions: 10,
            dailyTopics: 0,
            dailyReplies: 0,
            revision: 1
        })
        if (!one("moqui.security.public.VerifiedAddress", {userId, emailAddress}))
            call("create#moqui.security.public.VerifiedAddress", {userId, emailAddress, verifiedDate: joined})
    }
}

const forumService = name => "mantle.forum.ForumServices." + name
const categories = {
    news: {name: "Announcements", slug: "announcements", rules: "<p>News of Biziwork and its software.</p>"},
    help: {name: "Help", slug: "help", mode: "qa", rules: "<p>Ask about Biziwork's products. Say which model you have.</p>"},
    talk: {name: "Break room", slug: "break-room", rules: "<p>Anything else. Be kind, and return the stapler.</p>"}
}
/* The topics: [who, days ago, text], the first the topic's own; a reply may be the answer, and like names who liked it. */
const topics = [
    {
        category: "news",
        title: "Memo Express 1.0 is out",
        posts: [
            ["john", 20, "The first release of **Memo Express** is tagged, and the tubes are open from the loading dock to the front office.\n\n" +
                "- The code is at [biziwork/memo-express](/biziwork/memo-express).\n- Found a problem? File an issue there.\n\nThank you to everyone who stood clear of the receiving tray.",
            {like: ["joe", "bob"]}],
            ["bob", 19.8, "Received this by capsule before I read it here. It works."]
        ]
    },
    {
        category: "help",
        title: "Capsule stuck between floors 2 and 3",
        posts: [
            ["bob", 12, "My MX76 sent a capsule up an hour ago and it has not arrived. I can hear it. What should I do?"],
            ["joe", 11.9, "Is the third floor's receiving tray open? The pressure drops when it is, and the capsule waits for it."],
            ["john", 11.8, "Joe has it. Close the tray on the third floor, then press **Send** once more on the second:\n\n" +
                "1. Close the receiving tray.\n2. Wait for the green light.\n3. Press Send, with no new capsule in the tube.",
            {answer: true, like: ["bob"]}],
            ["bob", 11.7, "That was it. The tray was holding someone's lunch."]
        ]
    },
    {
        category: "help",
        title: "Which capsules fit the Pneumatic Memo Express (MX76)?",
        posts: [
            ["joe", 6, "We have a box of the older capsules. Do they fit the MX76, or do we need new ones?"],
            ["john", 5.8, "The older ones fit if the felt ring is still thick. If a capsule rattles in the tube, it is time to replace it.", {like: ["joe"]}]
        ]
    },
    {
        category: "talk",
        title: "Longest memo ever sent?",
        posts: [
            ["bob", 3, "Mine was four pages, about the length of memos. Can anyone beat it?"],
            ["joe", 2.5, "Eleven pages, in three capsules. The second one arrived first.", {like: ["bob", "john"]}],
            ["john", 2, "So that is what that was."]
        ]
    }
]
function loadForum() {
    if (one("mantle.forum.ForumCategory", {siteId: SITE, slug: categories.news.slug})) return
    const listIds = {}
    for (const [key, category] of Object.entries(categories)) {
        listIds[key] = as("john", 50, () => {
            const {contactListId} = operation(forumService("store#Category"), {...category, operationId: "community-demo-" + category.slug})
            operation(forumService("set#CategoryAccess"), {
                contactListId,
                visibility: "public",
                publicationState: "published",
                expectedRevision: Number(one("mantle.forum.ForumCategory", {contactListId}).policyRevision),
                confirm: true
            })
            return contactListId
        })
        for (const who of ["joe", "bob"]) as(who, 49, () => operation(forumService("join#Category"), {contactListId: listIds[key]}))
    }
    topics.forEach((topic, t) => {
        let rootCommEventId = null
        topic.posts.forEach(([who, daysAgo, body, more], p) => {
            const made = as(who, daysAgo, () =>
                operation(forumService("publish#Post"), {
                    contactListId: listIds[topic.category],
                    ...(rootCommEventId ? {rootCommEventId} : {title: topic.title}),
                    body,
                    sourceFormat: "markdown",
                    operationId: "community-demo-" + t + "-" + p
                })
            )
            rootCommEventId ??= made.rootCommEventId
            const postId = made.communicationEventId || made.postId || rootCommEventId
            for (const fan of more?.like || [])
                as(fan, daysAgo - 0.05, () => operation(forumService("set#Reaction"), {postId, reactionKey: "like", active: true}))
            if (more?.answer)
                as(topic.posts[0][0], daysAgo - 0.06, () =>
                    operation(forumService("accept#Answer"), {
                        rootCommEventId,
                        postId,
                        expectedRevision: Number(one("mantle.forum.ForumTopic", {rootCommEventId}).revision)
                    })
                )
        })
    })
}

const notice = 'export function notice(order) {\n    return "Order " + order.id + " shipped."\n}\n'
const noticeTracked =
    'export function notice(order) {\n    const message = "Order " + order.id + " shipped."\n    if (!order.trackingNumber) return message\n' +
    '    return message + " Tracking number: " + order.trackingNumber\n}\n'
const route = 'export function route(memo) {\n    return memo.priority ? "bob" : memo.destination\n}\n'
const firstFiles = {
    "README.md":
        "# Memo Express\n\nBiziwork’s pneumatic mail service carries dispatch notices from the loading dock to the front office.\n\n" +
        "## Sending a memo\n\n1. Select a destination.\n2. Insert the capsule.\n3. Stand clear of the receiving tray.\n",
    "LICENSE.md": "CC0 1.0 Universal\n",
    "component.xml": '<component name="memo-express" version="1.0.0"/>\n',
    "src/notice.js": notice,
    "src/route.js": "export function route(memo) {\n    return memo.destination\n}\n"
}
const dockGuide =
    "# At the loading dock\n\nCapsules wait in the rack, felt ring up.\n\n- One memo to a capsule, rolled, not folded.\n" +
    "- Nothing liquid.\n- The tray on the third floor must be closed before you send.\n"

function loadSmithy() {
    if (one("mantle.smithy.SmithyRepository", {siteId: SITE, repositoryPath: "biziwork/memo-express"})) return
    const smithy = name => "mantle.smithy." + name
    const git = (name, parameters) => call("org.moqui.git.GitServices." + name, parameters)
    const groupId = as("john", 45, () =>
        call(smithy("SmithyServices.create#Group"), {
            siteId: SITE,
            pathSegment: "biziwork",
            name: "Biziwork",
            description: "Software for the modern office.",
            visibility: "public"
        }).groupId
    )
    for (const who of ["joe", "bob"])
        call("create#mantle.smithy.SmithyGroupParty", {
            smithyGroupId: groupId,
            partyId: one("moqui.security.UserAccount", {userId: people[who].userId}).partyId,
            siteId: SITE,
            roleEnumId: "SmrDeveloper",
            fromDate: start - 44 * DAY,
            revision: 1
        })
    const repositoryId = as("john", 40, () =>
        call(smithy("SmithyServices.create#Repository"), {
            siteId: SITE,
            groupId,
            slug: "memo-express",
            description: "Pneumatic dispatch for interoffice correspondence.",
            visibility: "public",
            repositoryKind: "db"
        }).repositoryId
    )
    const commit = (message, fileMap, branch) => git("commit#GitFiles", {repositoryId, message, fileMap, ...(branch ? {branch} : {})})
    as("john", 40, () => commit("First commit", firstFiles))
    as("john", 39, () => {
        const {revision} = one("mantle.smithy.SmithyRepository", {repositoryId})
        operation(smithy("SmithyServices.update#Repository"), {repositoryId, issuesEnabled: true, docsEnabled: true, expectedRevision: Number(revision)})
    })
    as("joe", 30, () => commit("Document capsule handling at the loading dock", {"docs/README.md": dockGuide}))
    as("john", 20.1, () => {
        git("create#GitRef", {repositoryId, refName: "v1.0", refType: "tag", message: "Memo Express 1.0"})
        operation(smithy("SmithySiteServices.store#Release"), {
            repositoryId,
            tag: "v1.0",
            name: "Memo Express 1.0",
            notes: "The first release: memos from the loading dock to the front office, and a notice when an order ships.",
            sourceFormat: "markdown",
            published: true,
            operationId: "community-demo-release"
        })
    })
    const label = (name, color, description) =>
        as("john", 38, () =>
            operation(smithy("SmithyIssueServices.store#Label"), {repositoryId, name, color, description, operationId: "community-demo-label-" + name})
        ).labelId
    const bug = label("bug", "red", "Something does not work")
    const idea = label("idea", "teal", "Something it could do")
    const issue = (who, daysAgo, key, title, body, labelIds) =>
        as(who, daysAgo, () => {
            const {issueNumber} = operation(smithy("SmithyIssueServices.create#Issue"), {
                repositoryId, title, body, sourceFormat: "markdown", operationId: "community-demo-issue-" + key
            })
            return {issueNumber, labelIds}
        })
    const issues = [
        issue("bob", 18, "tracking", "Put the tracking number in the shipping notice", "The front office asks for it every time. The order has it already.", [idea]),
        issue("joe", 9, "lunch", "Detect lunch in the receiving tray", "A sandwich holds the tray open and the capsule waits between floors.\n\n- [ ] Weigh the tray\n- [ ] Tell its owner", [bug])
    ]
    for (const {issueNumber, labelIds} of issues)
        as("john", 8, () => {
            const revision = operation(smithy("SmithyIssueServices.get#Issue"), {repositoryId, issueNumber}).issue?.revision
            operation(smithy("SmithyIssueServices.set#IssueLabels"), {repositoryId, issueNumber, labelIds, expectedRevision: Number(revision)})
        })
    as("john", 7.5, () => commit("Route priority memos straight to Bob", {"src/route.js": route}))
    as("john", 7, () => git("create#GitRef", {repositoryId, refName: "shipping-notice", refType: "branch"}))
    as("john", 7, () => commit("Add tracking numbers to shipping notices", {"src/notice.js": noticeTracked}, "shipping-notice"))
    // a merge request's creation stamp is the clock's, so it and its review are the day of the load's
    const {mergeRequestNum} = as("john", 0, () =>
        operation(smithy("SmithyReviewServices.create#MergeRequest"), {
            repositoryId,
            sourceRef: "shipping-notice",
            targetRef: "main",
            title: "Add tracking numbers to shipping notices",
            body: "The notice names the tracking number when the order has one. An order with none reads as before.\n\nCloses #" + issues[0].issueNumber,
            sourceFormat: "markdown",
            operationId: "community-demo-merge-request"
        })
    )
    const {headCommitId} = one("moqui.resource.GitMergeRequest", {repositoryId, mergeRequestNum})
    as("bob", 0, () =>
        operation(smithy("SmithyReviewServices.create#ReviewComment"), {
            repositoryId,
            mergeRequestNum,
            commitId: headCommitId,
            path: "src/notice.js",
            newLine: 3,
            body: "What if I walk it over myself?",
            sourceFormat: "markdown",
            operationId: "community-demo-review"
        })
    )
}

function load(part) {
    if (Object.values(people).some(({userId}) => !one("moqui.security.UserAccount", {userId}))) {
        ec.logger.warn("The community demo needs the demo users (20Organizations.xml); nothing loaded")
        return
    }
    const wasDisabled = ec.artifactExecution.disableAuthz()
    try {
        ;({site: loadSite, forum: loadForum, smithy: loadSmithy})[part]()
    } finally {
        if (!wasDisabled) ec.artifactExecution.enableAuthz()
    }
}
;({load})
