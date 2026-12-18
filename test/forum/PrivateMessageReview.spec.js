// A private message reaches a site's staff only through a participant's report (plans/archive/Security-Review-Medium.md
// SEC-PFS-83; mr-pass plan/design-forum.md: staff do not browse private messages): a site rule that would flag or hold a
// post files a review item for a topic of a category, never for a private conversation's post or its edit; a
// participant's report still files one; a reply the mail gateway held as spam files none either: it is shown held to its
// sender and the conversation's recipients, delivered to no one, and either of them releases it, which adds nothing to the
// sender's trust (Forum.js releaseHeldMessage). ForumCore.js gate, Forum.js publishPost and updatePost. Spec-local site
// and accounts, through the PASS authority as a page's call arrives. Run: ./moq test mr-mantle --spec PrivateMessageReview
const lib = ec.resource.script("component://mr-mantle/test/smithy/SmithySpecLib.js")
const SITE = "PMR_SITE"
const ids = {}
const operationId = () => "pmr-" + ec.user.randomString(16)
const reviewsOf = postId =>
    Array.from(
        ec.entity.find("mantle.forum.ForumReviewItem").condition({siteId: SITE, targetRecordEntityName: "mantle.party.communication.CommunicationEvent", targetRecordId: postId}).disableAuthz().list()
    )

spec({
    setupSpec() {
        login(lib.OPERATOR)
        lib.site(SITE)
        lib.account(SITE, "PMR_OWNER", {member: true, siteRole: "owner", handle: "pmrowner"})
        lib.account(SITE, "PMR_ANN", {member: true, handle: "pmrann"})
        lib.account(SITE, "PMR_BEN", {member: true, handle: "pmrben"})
        for (const partyId of ["PMR_OWNER", "PMR_ANN", "PMR_BEN"]) lib.settled(SITE, partyId)
        ids.category = lib.make("mantle.marketing.contact.ContactList", {
            contactListTypeEnumId: "MAILBOX",
            contactListName: "PMR general",
            isPublic: "N",
            postingEnumId: "ClpAnyUser"
        }).contactListId
        lib.make("mantle.forum.ForumCategory", {
            contactListId: ids.category,
            siteId: SITE,
            slug: "general",
            sequenceNum: 0,
            statusId: "FcsPublished",
            visibilityEnumId: "FcvPublic",
            modeEnumId: "FcmDiscussion",
            policyRevision: 1
        })
        // the owner's rule that matches every post
        ids.rule = lib.op("PMR_OWNER", SITE, "storeRule", {
            ruleType: "regex",
            pattern: "[\\s\\S]",
            action: "flag",
            operationId: operationId()
        }).ruleId
        // and one that holds a word for approval
        ids.approveRule = lib.op("PMR_OWNER", SITE, "storeRule", {
            ruleType: "word",
            pattern: "pmrhold",
            action: "approve",
            operationId: operationId()
        }).ruleId
    }
})

feature("a rule flags a category's post for review, never a private message or its edit", {
    when() {
        const topic = lib.op("PMR_BEN", SITE, "publishPost", {
            contactListId: ids.category,
            title: "Public hello",
            body: "<p>Hello everyone</p>",
            operationId: operationId()
        })
        lib.settled(SITE, "PMR_ANN")
        const conversation = lib.op("PMR_ANN", SITE, "createConversation", {
            participantHandles: ["pmrben"],
            title: "Between us",
            body: "<p>Our private words</p>",
            operationId: operationId()
        })
        const edited = lib.op("PMR_ANN", SITE, "updatePost", {
            postId: conversation.rootCommEventId,
            body: "<p>Our private words, changed</p>",
            expectedRevision: 1
        })
        ids.privatePost = conversation.rootCommEventId
        return {
            topic,
            conversation,
            edited,
            topicReviews: reviewsOf(topic.rootCommEventId),
            privateReviews: reviewsOf(conversation.rootCommEventId)
        }
    },
    then({topic, conversation, edited, topicReviews, privateReviews}) {
        ids.rule != null
        topic.kind == null
        topicReviews.length == 1
        topicReviews[0].reasonEnumId == "FrrRule"
        conversation.kind == null
        edited.kind == null
        privateReviews.length == 0
    }
})

feature("an approve rule holds a category's post, never a private reply; a reply held as spam is its conversation's to release", {
    when() {
        lib.settled(SITE, "PMR_BEN")
        const held = lib.op("PMR_BEN", SITE, "publishPost", {
            contactListId: ids.category,
            title: "Held hello",
            body: "<p>pmrhold in public</p>",
            operationId: operationId()
        })
        lib.settled(SITE, "PMR_BEN")
        const reply = lib.op("PMR_BEN", SITE, "publishPost", {
            rootCommEventId: ids.privatePost,
            body: "<p>pmrhold between us</p>",
            operationId: operationId()
        })
        lib.settled(SITE, "PMR_BEN")
        // a mailed reply the gateway marked as spam
        const spam = lib.privileged(() =>
            lib.run("mantle.forum.DeliveryServices.post#Inbound", {
                input: {
                    siteId: SITE,
                    username: "PMR_BEN",
                    rootCommEventId: ids.privatePost,
                    body: "<p>Buy now</p>",
                    mailVerdict: {spam: true, reason: "X-Spam-Flag: YES"},
                    operationId: operationId()
                }
            }).result
        )
        const state = postId => lib.row("mantle.forum.ForumPostState", {communicationEventId: postId})
        const contributions = () =>
            Number(lib.row("mantle.forum.ForumMemberState", {siteId: SITE, partyId: "PMR_BEN"}).approvedContributions)
        const outbox = () =>
            Array.from(
                ec.entity.find("mantle.forum.ForumOutbox").condition({communicationEventId: spam.postId}).disableAuthz().list()
            ).length
        // what each sees of the held reply: shown held with its release to the sender and the recipient
        const seen = (username, more = {}) => {
            const post = (lib.op(username, SITE, "getPosts", {rootCommEventId: ids.privatePost, ...more}).postList || []).find(
                row => row.postId === spam.postId
            )
            return post ? [post.visibility, post.capabilities.canRelease, post.collapsed, post.body.includes("Buy now")] : null
        }
        const spamState = state(spam.postId)
        // the recipient sees it collapsed until they ask to see its text; its sender sees their own text
        const before = {
            sender: seen("PMR_BEN"),
            recipient: seen("PMR_ANN"),
            shown: seen("PMR_ANN", {showHeld: spam.postId}),
            outbox: outbox(),
            contributions: contributions()
        }
        // a participant who may not reply (silenced) does not release it
        lib.sanction(SITE, "PMR_ANN", "silence")
        const silenced = lib.op("PMR_ANN", SITE, "releaseHeldMessage", {postId: spam.postId, expectedRevision: 1})
        lib.set("mantle.forum.ForumSanction", {forumSanctionId: SITE + "_PMR_ANN_silence"}, {
            thruDate: ec.user.timestampMillis(ec.user.nowTimestamp) - 1
        })
        // the site's owner is no participant: staff do not release, nor read, a private message without a report
        const staff = lib.op("PMR_OWNER", SITE, "releaseHeldMessage", {postId: spam.postId, expectedRevision: 1})
        const released = lib.op("PMR_ANN", SITE, "releaseHeldMessage", {postId: spam.postId, expectedRevision: 1})
        const again = lib.op("PMR_BEN", SITE, "releaseHeldMessage", {postId: spam.postId, expectedRevision: 1})
        return {
            held,
            heldReviews: reviewsOf(held.rootCommEventId),
            reply,
            replyReviews: reviewsOf(reply.postId),
            spam,
            spamState,
            spamReviews: reviewsOf(spam.postId),
            before,
            silenced,
            staff,
            released,
            again,
            after: state(spam.postId),
            outbox: outbox(),
            contributions: contributions()
        }
    },
    then({held, heldReviews, reply, replyReviews, spam, spamState, spamReviews, before, silenced, staff, released, again, after, outbox, contributions}) {
        held.kind == null
        heldReviews.map(review => review.reasonEnumId).includes("FrrRule")
        reply.kind == null
        replyReviews.length == 0
        spam.postId != null
        spamState.statusId == "FpsPending"
        spamReviews.length == 0
        before.sender == ["pending", true, false, true]
        before.recipient == ["pending", true, true, false]
        before.shown == ["pending", true, false, true]
        silenced.kind == "Unauthorized"
        before.outbox == 0
        staff.kind == "NotFound"
        released.visibility == "approved"
        again.kind == "Conflict"
        after.statusId == "FpsApproved"
        outbox == 1
        contributions == before.contributions
    }
})

feature("a participant's report still files a private message's review", {
    when() {
        const reported = lib.op("PMR_BEN", SITE, "flagPost", {
            postId: ids.privatePost,
            reason: "Harassment",
            operationId: operationId()
        })
        return {reported, reviews: reviewsOf(ids.privatePost)}
    },
    then({reported, reviews}) {
        reported.reviewId != null
        reviews.map(review => review.reasonEnumId) == ["FrrFlag"]
    }
})

// SEC-PFS-90: a site owner's regex rule is matched in time linear in the text, so a pattern that would backtrack answers at
// once; look-around, which the linear matcher does not take, is no pattern
feature("a site owner's regex rule matches in linear time, and look-around is no pattern (SEC-PFS-90)", {
    when() {
        const test = (pattern, body) => lib.op("PMR_OWNER", SITE, "testRule", {ruleType: "regex", pattern, body})
        const started = Date.now()
        const backtracking = test("(a|aa)*c", "a".repeat(9000) + "b")
        const took = Date.now() - started
        const censored = test("sp[a@]m", "no spam, no sp@m here")
        const lookAround = test("foo(?=bar)", "foobar")
        // a rule stored before the linear matcher with look-around is listed as invalid (and skipped on posts, logged)
        lib.make("mantle.forum.ForumRule", {
            forumRuleId: "PMR_OLD_RULE",
            siteId: SITE,
            ruleTypeEnumId: "FrtRegex",
            pattern: "pmrold(?=x)",
            actionEnumId: "FraFlag",
            disabled: "Y",
            priority: 900,
            revision: 1
        })
        const listed = (lib.op("PMR_OWNER", SITE, "findRules", {}).ruleList || []).find(rule => rule.ruleId == "PMR_OLD_RULE")
        return {backtracking, took, censored, lookAround, listed}
    },
    then({backtracking, took, censored, lookAround, listed}) {
        listed.invalid == true
        backtracking.matched == false
        took < 2000
        censored.matched == true && censored.censored == "no ■■■■, no ■■■■ here"
        lookAround.kind == "Unprocessable"
    }
})
