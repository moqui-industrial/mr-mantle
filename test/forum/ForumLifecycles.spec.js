// The forum's lifecycles and the visibility split (plans/archive/Data-Model-Review.md §4 M9 Q9, §12 #31, #32; Marketing-Public.md
// §6): each lifecycle is a statusId to a StatusItem whose every move is a StatusFlowTransition of the Default flow, and a
// forum write refuses a move outside it (ForumCore.js checkStatusMove); a post's lifecycle is its status and a staff post
// of a record is the one whose event is RecInternal, any other post's event RecPublic; a party's list for a customer
// leaves out the posts of a private conversation. Spec-local site, category and rows. Regression suite: these are rules.
// Run: ./moq test mr-mantle --spec ForumLifecycles
const lib = ec.resource.script("component://mr-mantle/test/smithy/SmithySpecLib.js")
const core = () => ec.resource.script("component://mr-mantle/service/mantle/forum/ForumCore.js")
const SITE = "FLC_SITE"
const ids = {}
const TYPES = [
    "ForumCategory",
    "ForumPost",
    "ForumAttachmentScan",
    "ForumReview",
    "ForumOutbox",
    "ForumDelivery",
    "ForumJobRun",
    "ForumJobItem",
    "ForumHeldMail",
    "ForumTopicTimer",
    "ForumExport",
    "ForumDataRequest",
    "ForumImportRun",
    "ForumImportMap"
]
/* The refusal a move of a row of the entity gets from the forum's write check, or null when it is let through. */
function moveRefusal(entity, from, to) {
    const row = {statusId: from, getEntityName: () => "mantle.forum." + entity}
    try {
        core().checkStatusMove(row, {statusId: to})
        return null
    } catch (e) {
        return e.moquiErrorKind + " " + String(e.message).split(":")[0]
    }
}
/* A communication event, as the forum writes a post's. */
const event = (subject, more = {}) =>
    lib.make("mantle.party.communication.CommunicationEvent", {
        communicationEventTypeId: "Message",
        fromPartyId: "FLC_ANN",
        subject,
        body: "<p>" + subject + "</p>",
        statusId: "CeReceived",
        entryDate: ec.user.nowTimestamp,
        ...more
    }).communicationEventId
/* A one-post topic of a kind, its post approved, its event of an audience; answers the post's state row and event. */
function topic(kindCode, audienceEnumId, contactListId = null) {
    const rootCommEventId = event("FLC " + kindCode + " " + audienceEnumId, {audienceEnumId, contactListId})
    lib.make("mantle.forum.ForumTopic", {rootCommEventId, siteId: SITE, kindCode, contactListId, revision: 1, nextOrdinal: 2})
    lib.make("mantle.forum.ForumPostState", {
        communicationEventId: rootCommEventId,
        rootCommEventId,
        ordinal: 1,
        revision: 1,
        statusId: "FpsApproved"
    })
    return {
        state: lib.row("mantle.forum.ForumPostState", {communicationEventId: rootCommEventId}),
        event: lib.row("mantle.party.communication.CommunicationEvent", {communicationEventId: rootCommEventId})
    }
}

spec({
    setupSpec() {
        login(lib.OPERATOR)
        lib.site(SITE)
        lib.account(SITE, "FLC_ANN", {member: true, handle: "flcann"})
        lib.account(SITE, "FLC_OWNER", {member: true, siteRole: "owner", handle: "flcowner"})
        lib.settled(SITE, "FLC_ANN")
        lib.settled(SITE, "FLC_OWNER")
        ids.category = lib.make("mantle.marketing.contact.ContactList", {
            contactListTypeEnumId: "MAILBOX",
            contactListName: "FLC general",
            isPublic: "N",
            postingEnumId: "ClpAnyUser"
        }).contactListId
        lib.make("mantle.forum.ForumCategory", {
            contactListId: ids.category,
            siteId: SITE,
            slug: "flc-general",
            sequenceNum: 0,
            statusId: "FcsPublished",
            visibilityEnumId: "FcvPublic",
            modeEnumId: "FcmDiscussion",
            policyRevision: 1
        })
    }
})

feature("a forum lifecycle moves only along its flow: a move outside it is refused, one in it is let through", {
    when() {
        return {
            refused: [
                // a category's two states move both ways; a status of another type is outside its flow
                ["ForumCategory", "FcsDisabled", "FpsApproved"],
                ["ForumPostState", "FpsApproved", "FpsPending"],
                ["ForumAttachment", "FasClean", "FasPending"],
                ["ForumReviewItem", "FriApproved", "FriPending"],
                ["ForumOutbox", "FobComplete", "FobPending"],
                ["ForumDelivery", "FdlRead", "FdlSent"],
                ["ForumJobRun", "FjrComplete", "FjrRunning"],
                ["ForumJobItem", "FjiComplete", "FjiPending"],
                ["ForumHeldMail", "FhmDropped", "FhmHeld"],
                ["ForumTopicTimer", "FttDone", "FttPending"],
                ["ForumExport", "FexComplete", "FexPending"],
                ["ForumDataRequest", "FdrRejected", "FdrRunning"],
                ["ForumImportRun", "FirActive", "FirStaging"],
                ["ForumImportMap", "FimIndex", "FimImported"]
            ].map(([entity, from, to]) => entity + " " + moveRefusal(entity, from, to)),
            allowed: [
                moveRefusal("ForumCategory", "FcsDisabled", "FcsPublished"),
                moveRefusal("ForumPostState", "FpsPending", "FpsApproved"),
                moveRefusal("ForumHeldMail", "FhmHeld", "FhmDropped"),
                // the same status, and a row with none yet, are no move
                moveRefusal("ForumJobRun", "FjrPending", "FjrPending"),
                moveRefusal("ForumJobRun", null, "FjrComplete")
            ],
            // another entity's status keeps its own services' rules
            otherEntity: (() => {
                try {
                    core().checkStatusMove(
                        {statusId: "CLPT_ACCEPTED", getEntityName: () => "mantle.marketing.contact.ContactListParty"},
                        {statusId: "CLPT_PENDING"}
                    )
                    return null
                } catch (e) {
                    return e.message
                }
            })()
        }
    },
    then({refused, allowed, otherEntity}) {
        refused.every(line => line.endsWith(" Conflict STATUS_TRANSITION")) == true
        refused.length == 14
        allowed == [null, null, null, null, null]
        otherEntity == null
    }
})

feature("a forum write of a real row refuses a move outside the flow and keeps the row as it was", {
    when() {
        const heldId = lib.make("mantle.forum.ForumHeldMail", {
            siteId: SITE,
            targetRecordEntityName: "mantle.marketing.contact.ContactList",
            targetRecordId: ids.category,
            senderAddress: "flc@held.test",
            statusId: "FhmDropped",
            createdDate: ec.user.nowTimestamp
        }).forumHeldMailId
        let refusal = null
        try {
            lib.privileged(() => core().update(lib.row("mantle.forum.ForumHeldMail", {forumHeldMailId: heldId}), {statusId: "FhmHeld"}))
        } catch (e) {
            refusal = e.moquiErrorKind
        }
        return {refusal, after: lib.row("mantle.forum.ForumHeldMail", {forumHeldMailId: heldId}).statusId}
    },
    then({refusal, after}) {
        refusal == "Conflict"
        after == "FhmDropped"
    }
})

feature("every status of the forum's lifecycles has a move in or out of it, and the API words map to the stored ids", {
    when() {
        const items = Array.from(
            ec.entity.find("moqui.basic.StatusItem").condition("statusTypeId", "in", TYPES).disableAuthz().list()
        )
        const moved = new Set()
        for (const t of Array.from(
            ec.entity.find("moqui.basic.StatusFlowTransition").condition("statusFlowId", "Default").disableAuthz().list()
        )) {
            moved.add(t.statusId)
            moved.add(t.toStatusId)
        }
        return {
            types: new Set(items.map(item => item.statusTypeId)).size,
            unmoved: items.filter(item => !moved.has(item.statusId)).map(item => item.statusId),
            words: [
                core().idOf("reviewReason", "mail-held"),
                core().wordOf("reviewReason", "FrrMailHeld"),
                core().idOf("watchLevel", "WatchingFirstPost"),
                core().wordOf("postStatus", "FpsApproved"),
                core().idOf("postStatus", null)
            ],
            // a word outside the set is refused, named
            unknown: (() => {
                try {
                    return core().idOf("postStatus", "staff")
                } catch (e) {
                    return e.moquiErrorKind + " " + e.message
                }
            })()
        }
    },
    then({types, unmoved, words, unknown}) {
        types == 14
        unmoved == []
        words == ["FrrMailHeld", "mail-held", "FwlWatchingFirstPost", "approved", null]
        unknown == "Unprocessable Unknown postStatus: staff"
    }
})

feature("#32: a staff post is a shown post of a record whose event is RecInternal; any other post reads as its status", {
    when() {
        const staffPost = topic("record", "RecInternal")
        const recordPost = topic("record", "RecPublic")
        // a category post an older writer left RecInternal is no staff post
        const olderPost = topic("category", "RecInternal", ids.category)
        const words = [staffPost, recordPost, olderPost].map(({state, event}) => core().postVisibility(state, event))
        // a post published now: its event is RecPublic
        const published = lib.op("FLC_ANN", SITE, "publishPost", {
            contactListId: ids.category,
            title: "FLC published",
            body: "A post in the open",
            operationId: "flc-" + ec.user.randomString(16)
        })
        const posted = lib.row("mantle.party.communication.CommunicationEvent", {communicationEventId: published.postId})
        const postState = lib.row("mantle.forum.ForumPostState", {communicationEventId: published.postId})
        return {words, published, audience: posted?.audienceEnumId, status: postState?.statusId}
    },
    then({words, published, audience, status}) {
        words == ["staff", "approved", "approved"]
        published.postId != null
        audience == "RecPublic"
        status == "FpsApproved"
    }
})

feature("#32: a party's list for a customer leaves out a post of a private conversation; staff still see it", {
    when() {
        const root = event("FLC private message", {audienceEnumId: "RecPublic"})
        lib.make("mantle.forum.ForumTopic", {
            rootCommEventId: root,
            siteId: SITE,
            kindCode: "private",
            revision: 1,
            nextOrdinal: 2
        })
        lib.make("mantle.forum.ForumPostState", {
            communicationEventId: root,
            rootCommEventId: root,
            ordinal: 1,
            revision: 1,
            statusId: "FpsApproved"
        })
        const listed = audience =>
            Array.from(
                lib.run("mantle.party.CommunicationServices.find#PartyCommunicationEvents", {
                    partyId: "FLC_ANN",
                    communicationEventTypeId: "Message",
                    ...(audience ? {audience} : {})
                }).commEventList
            ).some(row => row.communicationEventId === root)
        return {customer: listed("customer"), staff: listed(null)}
    },
    then({customer, staff}) {
        customer == false
        staff == true
    }
})

feature("#32: a mailbox post filed on a customer, its event RecPublic, is not in the customer's list; staff still see it", {
    when() {
        lib.make("mantle.party.Party", {partyId: "FLC_CUSTOMER", partyTypeEnumId: "PtyOrganization"})
        // a staff member's post to the internal mailbox, filed on the customer as a party's own message is
        const root = event("FLC mailbox post", {audienceEnumId: "RecPublic", contactListId: ids.category})
        lib.make("mantle.forum.ForumTopic", {
            rootCommEventId: root,
            siteId: SITE,
            kindCode: "category",
            contactListId: ids.category,
            revision: 1,
            nextOrdinal: 2
        })
        lib.make("mantle.forum.ForumPostState", {
            communicationEventId: root,
            rootCommEventId: root,
            ordinal: 1,
            revision: 1,
            statusId: "FpsApproved"
        })
        lib.make("mantle.party.communication.CommunicationEventParty", {
            communicationEventId: root,
            partyId: "FLC_CUSTOMER",
            roleTypeId: "_NA_"
        })
        const listed = audience =>
            Array.from(
                lib.run("mantle.party.CommunicationServices.find#PartyCommunicationEvents", {
                    partyId: "FLC_CUSTOMER",
                    communicationEventTypeId: "Message",
                    ...(audience ? {audience} : {})
                }).commEventList
            ).some(row => row.communicationEventId === root)
        return {customer: listed("customer"), staff: listed(null)}
    },
    then({customer, staff}) {
        customer == false
        staff == true
    }
})

feature("a moderator restores a rejected post, and the moves a deleted post takes are in the flow", {
    when() {
        const operationId = () => "flc-" + ec.user.randomString(16)
        lib.settled(SITE, "FLC_ANN")
        const topicOut = lib.op("FLC_ANN", SITE, "publishPost", {
            contactListId: ids.category,
            title: "FLC restore",
            body: "The question",
            operationId: operationId()
        })
        lib.settled(SITE, "FLC_ANN")
        const reply = lib.op("FLC_ANN", SITE, "publishPost", {
            rootCommEventId: topicOut.rootCommEventId,
            body: "A reply staff rejected",
            operationId: operationId()
        })
        lib.set("mantle.forum.ForumPostState", {communicationEventId: reply.postId}, {statusId: "FpsRejected"})
        const restored = lib.op("FLC_OWNER", SITE, "applyTopicAction", {
            rootCommEventId: topicOut.rootCommEventId,
            postId: reply.postId,
            action: "restore",
            reason: "Rejected by mistake",
            expectedRevision: Number(lib.row("mantle.forum.ForumTopic", {rootCommEventId: topicOut.rootCommEventId}).revision)
        })
        return {
            restored,
            status: lib.row("mantle.forum.ForumPostState", {communicationEventId: reply.postId}).statusId,
            // a pending review rejected on a deleted root, and a delta import that hides a deleted post
            deletedMoves: [
                moveRefusal("ForumPostState", "FpsDeleted", "FpsRejected"),
                moveRefusal("ForumPostState", "FpsDeleted", "FpsHidden")
            ]
        }
    },
    then({restored, status, deletedMoves}) {
        restored.kind == null
        status == "FpsApproved"
        deletedMoves == [null, null]
    }
})
