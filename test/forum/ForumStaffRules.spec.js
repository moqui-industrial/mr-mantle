// The forum's staff and member limits (plans/archive/Security-Review-Low.md, the SEC-PFS and SEC-PSF entries named in each feature):
// ending a sanction asks a rank above its member's, as setting one does (ForumModeration.js endSanction); a category's own
// staff read a member's scope, not the member's site-wide state (getMember); a join request is asked once, by a member in
// good standing (Forum.js joinCategory); an owner's membership is changed only after a recent sign-in (setMembership,
// require#RecentAuth), and a member is granted reading so too (ForumIntegration.js setAccessGrant); the author or staff hide
// a post's earlier versions from readers as they edit or later, and show them again (updatePost, setPostHistory); drafts and
// previews are held to the post's limits, a member's draft count and an expiry (storeDraft, previewPost, cleanup#Drafts); a
// member asks one export at a time, a staff member makes a bounded number of report files a day, a site runs one operation
// of a kind at a time, and the dispatcher takes each site's oldest run in turn (ForumOperations.js); a site's owners invite
// a bounded number of addresses a day (ForumLists.js inviteListMembers); a site sends only as a sender of its own host name
// or one the operator names for it, checked again at send time (storeMailSettings, ForumCore.js mailSettings); a list's
// archive is named only in the site's own import directory, with one answer for a missing file and a wrong checksum, read
// once for its size and time and a bounded number of times a day (importMbox); an account without a person joins with one of
// its own (ensureParty); a topic links and shows only what is the site's (linkDiscussion, getTopicLinks); and a member's
// HTML keeps an image only of the site's attachment downloads under its forum mount, in mail none (ForumCore.js memberHtml);
// and a post keeps a random id while its internal rows take sequenced ones (ForumCore.js seqId).
// Spec-local site, categories and accounts, through the PASS authority as a page's call arrives. Regression suite:
// these are rules. Run: ./moq test mr-mantle --spec ForumStaffRules
const lib = ec.resource.script("component://mr-mantle/test/smithy/SmithySpecLib.js")
const SITE = "FSR_SITE"
const HOST = "fsr.example.test"
const ids = {}
const op = (username, operation, input = {}) => lib.op(username, SITE, operation, input)
const kind = out => out.kind || null
const operationId = () => "fsr-" + ec.user.randomString(16)
const list = (entity, fields) => Array.from(ec.entity.find(entity).condition(fields).disableAuthz().list())
const count = (entity, fields) => ec.entity.find(entity).condition(fields).disableAuthz().count()
const revisions = out => (out.revisionList || []).map(row => Number(row.revision))
/* A published public category, made as rows; more adds ForumCategory fields. */
function category(name, mode, more = {}) {
    const contactListId = lib.make("mantle.marketing.contact.ContactList", {
        contactListTypeEnumId: "MAILBOX",
        contactListName: name,
        isPublic: "N",
        postingEnumId: "ClpAnyUser"
    }).contactListId
    lib.make("mantle.forum.ForumCategory", {
        contactListId,
        siteId: SITE,
        slug: contactListId,
        sequenceNum: 0,
        statusId: "FcsPublished",
        visibilityEnumId: "FcvPublic",
        modeEnumId: mode === "list" ? "FcmList" : "FcmDiscussion",
        policyRevision: 1,
        ...more
    })
    return contactListId
}
/* An operation as a user signed in by an internal login, which is no recent sign-in (require#RecentAuth): as the user of
   a session whose sign-in is older than five minutes. */
function internalOp(username, operation, input = {}) {
    ec.user.logoutUser()
    ec.user.internalLoginUser(username)
    try {
        const out = ec.resource
            .script("component://mr-mantle/script/PassAuthority.js")
            .handle({siteId: SITE, operation, input, sessionChecked: true})
        return out.error ? {kind: out.error.code, reason: out.error.reason, message: out.error.message} : out.result
    } finally {
        ec.message.clearErrors()
        ec.user.loginUser(lib.OPERATOR, "moqui")
    }
}
const forum = () => ec.resource.script("component://mr-mantle/service/mantle/forum/Forum.js")
const core = () => ec.resource.script("component://mr-mantle/service/mantle/forum/ForumCore.js")
const membershipRevision = partyId => Number(lib.row("mantle.public.PublicSiteParty", {siteId: SITE, partyId}).revision)

spec({
    setupSpec() {
        login(lib.OPERATOR)
        lib.site(SITE)
        lib.make("mantle.public.PublicSiteHost", {siteId: SITE, hostname: HOST, canonical: "Y"})
        lib.account(SITE, "FSR_OWNER", {member: true, siteRole: "owner", handle: "fsrowner"})
        lib.account(SITE, "FSR_OWNER2", {member: true, siteRole: "owner", handle: "fsrowner2"})
        lib.account(SITE, "FSR_MOD", {member: true, siteRole: "moderator", handle: "fsrmod"})
        lib.account(SITE, "FSR_MOD2", {member: true, siteRole: "moderator", handle: "fsrmod2"})
        lib.account(SITE, "FSR_LMOD", {member: true, handle: "fsrlmod"})
        lib.account(SITE, "FSR_ANN", {member: true, handle: "fsrann"})
        lib.account(SITE, "FSR_BEN", {member: true, handle: "fsrben"})
        lib.account(SITE, "FSR_SUS", {member: true, handle: "fsrsus"})
        // an account of the deployment that is no member of the site
        lib.account(SITE, "FSR_OUT")
        for (const partyId of ["FSR_OWNER", "FSR_OWNER2", "FSR_MOD", "FSR_MOD2", "FSR_LMOD", "FSR_ANN", "FSR_BEN", "FSR_SUS"])
            lib.settled(SITE, partyId)
        ids.general = category("FSR general", "discussion")
        ids.approval = category("FSR approval", "discussion", {joinApprovalRequired: "Y"})
        ids.list = category("FSR list", "list")
        lib.make("mantle.marketing.contact.ContactListParty", {
            contactListId: ids.general,
            partyId: "FSR_LMOD",
            roleTypeId: "ListModerator",
            statusId: "CLPT_ACCEPTED",
            fromDate: ec.user.timestampMillis(ec.user.nowTimestamp) - 1000
        })
        // for the whole spec, and put back after it (setConf)
        setConf("pass@media-root", "runtime://tmp/fsr-media")
    }
})

feature("SEC-PFS-88: a sanction is ended only by staff of a higher rank than its member, never by the member or a peer", {
    when() {
        const sanction = (target, kind) =>
            op("FSR_OWNER", "setSanction", {targetPartyId: target, kind, reason: "Cool off", operationId: operationId()})
        const end = (username, sanctionId, reason) => op(username, "endSanction", {sanctionId, expectedRevision: 1, reason})
        const silence = sanction("FSR_MOD", "silence")
        // the owner suspends one moderator; another moderator, of the same rank, does not lift it
        const suspension = sanction("FSR_MOD2", "suspend")
        return {
            silence,
            own: end("FSR_MOD", silence.sanctionId, "Mine to end"),
            owner: end("FSR_OWNER", silence.sanctionId, "Done"),
            peer: end("FSR_MOD", suspension.sanctionId, "A peer's"),
            ownerEnds: end("FSR_OWNER", suspension.sanctionId, "Done")
        }
    },
    then({silence, own, owner, peer, ownerEnds}) {
        silence.sanctionId != null
        own.kind == "Unprocessable"
        owner.revision == 2
        peer.kind == "Unauthorized"
        ownerEnds.revision == 2
    }
})

feature("SEC-PFS-89: a category's own moderator reads a member's scope there, not the membership or the site's statistics", {
    when() {
        const ask = username => op(username, "getMember", {contactListId: ids.general, targetPartyId: "FSR_ANN"})
        return {listModerator: ask("FSR_LMOD"), siteModerator: ask("FSR_MOD")}
    },
    then({listModerator, siteModerator}) {
        listModerator.kind == null
        listModerator.membership == null
        listModerator.memberState == null
        listModerator.scopeActivity.postCount == 0
        siteModerator.membership.state == "active"
        siteModerator.memberState.trustLevel == "basic"
    }
})

feature("SEC-PFS-97: a join request is asked once, and a member suspended from the site asks none", {
    when() {
        const join = username => op(username, "joinCategory", {contactListId: ids.approval})
        const first = join("FSR_BEN")
        const second = join("FSR_BEN")
        lib.sanction(SITE, "FSR_SUS", "suspend")
        return {
            first,
            second,
            requests: count("mantle.marketing.contact.ContactListParty", {contactListId: ids.approval, partyId: "FSR_BEN"}),
            suspended: join("FSR_SUS"),
            suspendedRows: count("mantle.marketing.contact.ContactListParty", {contactListId: ids.approval, partyId: "FSR_SUS"})
        }
    },
    then({first, second, requests, suspended, suspendedRows}) {
        first.state == "pending"
        second.state == "pending"
        requests == 1
        suspended.kind == "Unauthorized"
        suspendedRows == 0
    }
})

feature("SEC-PFS-96: an owner's membership is changed only after a recent sign-in, with no password asked", {
    when() {
        const change = (call, state) =>
            call("FSR_OWNER", "setMembership", {
                targetPartyId: "FSR_OWNER2",
                state,
                expectedRevision: membershipRevision("FSR_OWNER2"),
                reason: "Owner review"
            })
        const stale = change(internalOp, "suspended")
        // lib.op signs in with the password: a sign-in a moment ago
        const recent = change(op, "suspended")
        const after = lib.row("mantle.public.PublicSiteParty", {siteId: SITE, partyId: "FSR_OWNER2"}).statusId
        const restored = change(op, "active")
        // a member who is no owner is changed with no sign-in asked
        const member = internalOp("FSR_OWNER", "setMembership", {
            targetPartyId: "FSR_ANN",
            state: "active",
            expectedRevision: membershipRevision("FSR_ANN"),
            reason: "No change"
        })
        // a password is no field of the operation any more
        const password = op("FSR_OWNER", "setMembership", {
            targetPartyId: "FSR_ANN",
            state: "active",
            expectedRevision: membershipRevision("FSR_ANN"),
            reason: "No change",
            password: "moqui"
        })
        return {stale, recent, after, restored, member, password}
    },
    then({stale, recent, after, restored, member, password}) {
        stale.kind == "AuthenticationRequired"
        stale.reason == "reauthRequired"
        recent.kind == null
        after == "PspSuspended"
        restored.kind == null
        member.kind == null
        password.kind == "Unprocessable"
    }
})

feature("SEC-PFS-221: staff grant a member reading after a recent sign-in, and end a grant with none asked", {
    when() {
        const grant = call =>
            call("FSR_MOD", "setAccessGrant", {
                handle: "fsrann",
                targetType: "category",
                contactListId: ids.approval,
                reason: "Sponsor",
                operationId: operationId()
            })
        const grants = () => count("mantle.public.PublicAccessGrant", {siteId: SITE, partyId: "FSR_ANN"})
        const stale = grant(internalOp)
        const none = grants()
        const recent = grant(op)
        const one = grants()
        const ended = internalOp("FSR_MOD", "endAccessGrant", {grantId: recent.grantId, expectedRevision: 1, reason: "Over"})
        return {stale, none, recent, one, ended}
    },
    then({stale, none, recent, one, ended}) {
        stale.kind == "AuthenticationRequired"
        stale.reason == "reauthRequired"
        none == 0
        recent.revision == 1
        one == 1
        ended.revision == 2
    }
})

feature("SEC-PFS-95: a member who left the site is not made active, pending or suspended by staff; only joining brings them back", {
    when() {
        lib.account(SITE, "FSR_LEFT", {member: true, handle: "fsrleft"})
        lib.settled(SITE, "FSR_LEFT")
        const left = op("FSR_LEFT", "leaveSite", {expectedRevision: membershipRevision("FSR_LEFT")})
        const set = state =>
            op("FSR_OWNER", "setMembership", {
                targetPartyId: "FSR_LEFT",
                state,
                expectedRevision: membershipRevision("FSR_LEFT"),
                reason: "Back again"
            })
        const active = set("active")
        const pending = set("pending")
        const suspended = set("suspended")
        return {left, active, pending, suspended, state: lib.row("mantle.public.PublicSiteParty", {siteId: SITE, partyId: "FSR_LEFT"}).statusId}
    },
    then({left, active, pending, suspended, state}) {
        left.state == "ended"
        active.kind == "Conflict"
        pending.kind == "Conflict"
        suspended.kind == "Conflict"
        state == "PspEnded"
    }
})

feature("a member who left joins again with a membership in effect; one who left while suspended may once staff lift it", {
    when() {
        const membership = partyId => lib.row("mantle.public.PublicSiteParty", {siteId: SITE, partyId})
        const registration = lib.row("mantle.public.PublicSite", {siteId: SITE}).registrationModeEnumId
        lib.set("mantle.public.PublicSite", {siteId: SITE}, {registrationModeEnumId: "PrmOpen"})
        const again = op("FSR_LEFT", "joinSite")
        const back = membership("FSR_LEFT")
        lib.account(SITE, "FSR_HELD", {member: true, handle: "fsrheld"})
        lib.settled(SITE, "FSR_HELD")
        const set = state =>
            op("FSR_OWNER", "setMembership", {
                targetPartyId: "FSR_HELD",
                state,
                expectedRevision: membershipRevision("FSR_HELD"),
                reason: "Review"
            })
        set("suspended")
        const left = op("FSR_HELD", "leaveSite", {expectedRevision: membershipRevision("FSR_HELD")})
        const held = membership("FSR_HELD")
        const lifted = set("active")
        const gone = membership("FSR_HELD")
        const rejoined = op("FSR_HELD", "joinSite")
        lib.set("mantle.public.PublicSite", {siteId: SITE}, {registrationModeEnumId: registration})
        return {again, back, left, held, lifted, gone, rejoined, joined: core().active(membership("FSR_HELD"))}
    },
    then({again, back, left, held, lifted, gone, rejoined, joined}) {
        again.state == "active"
        back.statusId == "PspActive"
        back.thruDate == null
        left.state == "ended"
        held.statusId == "PspSuspended"
        held.stateSetByPartyId == "FSR_OWNER"
        held.thruDate != null
        lifted.kind == null
        gone.statusId == "PspEnded"
        gone.stateSetByPartyId == "FSR_HELD"
        rejoined.state == "active"
        joined == true
    }
})
feature("an account that has no person yet, as the Register page makes it, joins with one of its own; without a verified address it gets neither", {
    when() {
        const registration = lib.row("mantle.public.PublicSite", {siteId: SITE}).registrationModeEnumId
        lib.set("mantle.public.PublicSite", {siteId: SITE}, {registrationModeEnumId: "PrmOpen"})
        const join = (userId, more) => {
            lib.account(SITE, userId, more)
            lib.set("moqui.security.UserAccount", {userId}, {partyId: null})
            const out = op(userId, "joinSite"),
                {partyId} = lib.row("moqui.security.UserAccount", {userId}),
                person = partyId && lib.row("mantle.party.Person", {partyId})
            return {...out, partyId, name: person && [person.firstName, person.lastName]}
        }
        const joined = join("FSR_NEW"),
            open = join("FSR_NEWOPEN", {unconfirmed: true})
        lib.set("mantle.public.PublicSite", {siteId: SITE}, {registrationModeEnumId: registration})
        return {joined, member: lib.row("mantle.public.PublicSiteParty", {siteId: SITE, partyId: joined.partyId})?.statusId, open}
    },
    then({joined, member, open}) {
        joined.state == "active"
        // one name that is nobody's: none that a parcel, the village or a search for duplicates takes for theirs
        assert.deepEqual(joined.name, ["Community member", null])
        member == "PspActive"
        open.kind == "Unauthorized"
        open.partyId == null
    }
})
feature("SEC-PFS-98: GET tags counts at most 50 topics of a tag, and says when there are more", {
    when() {
        const tagId = lib.make("mantle.forum.ForumTag", {
            siteId: SITE,
            name: "fsrcrowded",
            normalizedName: "fsrcrowded",
            revision: 1,
            createdDate: ec.user.nowTimestamp
        }).forumTagId
        for (let i = 0; i < 51; i++) {
            const rootCommEventId = lib.make("mantle.party.communication.CommunicationEvent", {
                communicationEventTypeId: "Message",
                subject: "FSR crowded " + i,
                entryDate: ec.user.nowTimestamp
            }).communicationEventId
            lib.make("mantle.forum.ForumTopic", {rootCommEventId, siteId: SITE, kindCode: "category", contactListId: ids.general, revision: 1, nextOrdinal: 2})
            lib.make("mantle.forum.ForumTopicTag", {rootCommEventId, forumTagId: tagId, siteId: SITE})
        }
        const found = op(null, "findTags", {query: "fsrcrowded"})
        return {tag: (found.tagList || []).find(row => row.tagId == tagId)}
    },
    then({tag}) {
        tag.topicCountMore == true
        tag.topicCount <= 50
    }
})
feature("K3: a tag's key is forumTagId on its row, and the API still takes and answers tagId", {
    when() {
        const stored = op("FSR_OWNER", "storeTag", {name: "fsrkeyed", reason: "K3", operationId: operationId()})
        const name = lib.row("mantle.forum.ForumTag", {forumTagId: stored.tagId})?.name
        const changed = op("FSR_OWNER", "storeTag", {
            tagId: stored.tagId,
            name: "fsrkeyed-two",
            expectedRevision: 1,
            reason: "K3",
            operationId: operationId()
        })
        const listed = (op(null, "findTags", {query: "fsrkeyed"}).tagList || []).map(row => row.tagId)
        // page by page: a cursor while another tag follows
        const other = op("FSR_OWNER", "storeTag", {name: "fsrkeyed-zed", reason: "K3", operationId: operationId()})
        const first = op(null, "findTags", {query: "fsrkeyed", limit: 1})
        const second = op(null, "findTags", {query: "fsrkeyed", limit: 1, cursor: first.nextCursor})
        const pages = [first, second].map(page => page.tagList.map(row => row.tagId))
        return {stored, name, changed, listed, other, pages, last: second.nextCursor}
    },
    then({stored, name, changed, listed, other, pages, last}) {
        stored.tagId != null
        stored.forumTagId == null
        name == "fsrkeyed"
        changed.tagId == stored.tagId
        listed == [stored.tagId]
        pages == [[stored.tagId], [other.tagId]]
        last == null
    }
})
feature("a tag names to a reader the categories they can discover, to the site's staff all of them; a topic shows such tags", {
    when() {
        const hidden = category("FSR hidden", "discussion", {visibilityEnumId: "FcvCategory"})
        const stored = op("FSR_OWNER", "storeTag", {
            name: "fsrlimited",
            allowedCategories: [ids.general, hidden],
            reason: "Two places",
            operationId: operationId()
        })
        const topic = op("FSR_OWNER", "publishPost", {
            contactListId: ids.general,
            title: "FSR tagged",
            body: "<p>FSR tagged topic</p>",
            tags: ["fsrlimited"],
            operationId: operationId()
        })
        const named = username => op(username, "findTags", {query: "fsrlimited"}).tagList[0]?.allowedCategories.slice().sort()
        return {
            stored,
            hidden,
            visitor: named(null),
            moderator: named("FSR_MOD"),
            tags: op(null, "getTopic", {rootCommEventId: topic.rootCommEventId})
        }
    },
    then({stored, hidden, visitor, moderator, tags}) {
        stored.tagId != null
        visitor == [ids.general]
        moderator == [ids.general, hidden].sort()
        JSON.stringify(tags).includes("fsrlimited")
    }
})
feature("a profile shown to members is read by the site's members while their membership lasts", {
    when() {
        lib.account(SITE, "FSR_QUIET", {member: true, handle: "fsrquiet", discoverability: "members"})
        lib.account(SITE, "FSR_PAST", {member: true, handle: "fsrpast"})
        const read = username => {
            const out = op(username, "getProfile", {handle: "fsrquiet"})
            return out.kind || out.profile.handle
        }
        const during = read("FSR_PAST")
        lib.set("mantle.public.PublicSiteParty", {siteId: SITE, partyId: "FSR_PAST"}, {
            fromDate: ec.user.timestampMillis(Date.now() - 7200000),
            thruDate: ec.user.timestampMillis(Date.now() - 3600000)
        })
        return {during, after: read("FSR_PAST"), member: read("FSR_ANN"), own: read("FSR_QUIET"), visitor: read(null)}
    },
    then({during, after, member, own, visitor}) {
        during == "fsrquiet"
        after == "NotFound"
        member == "fsrquiet"
        own == "fsrquiet"
        visitor == "NotFound"
    }
})
feature("SEC-PFS-104: a bulk review decision answers each item's failure as the authority's envelope does", {
    when() {
        const topic = op("FSR_ANN", "publishPost", {
            contactListId: ids.general,
            title: "FSR bulk",
            body: "<p>FSR bulk review</p>",
            operationId: operationId()
        })
        const flagged = op("FSR_BEN", "flagPost", {postId: topic.rootCommEventId, reason: "Spam", operationId: operationId()})
        // a member who is no staff decides it: each item's refusal, with its reason, and the envelope's fixed text
        const out = op("FSR_BEN", "decideReviews", {reviewIds: [flagged.reviewId], decision: "approve", reason: "Bulk"})
        return {flagged, out}
    },
    then({flagged, out}) {
        flagged.reviewId != null
        out.results.length == 1
        out.results[0].ok == false
        out.results[0].error == "Action is not permitted"
    }
})
feature("SEC-PFS-86: the author or staff hide a post's earlier versions from readers, as they edit or later, and show them again", {
    when() {
        lib.settled(SITE, "FSR_ANN")
        const topic = op("FSR_ANN", "publishPost", {
            contactListId: ids.general,
            title: "FSR history",
            body: "<p>Call me at 555-0100</p>",
            operationId: operationId()
        })
        const postId = topic.rootCommEventId
        const edited = op("FSR_ANN", "updatePost", {postId, body: "<p>Call me</p>", expectedRevision: 1, hideHistory: true})
        const reader = revisions(op("FSR_BEN", "getPostHistory", {postId}))
        const compare = kind(op("FSR_BEN", "comparePostRevisions", {postId, fromRevision: 1, toRevision: 2}))
        const author = revisions(op("FSR_ANN", "getPostHistory", {postId}))
        // the author shows them again
        const shown = op("FSR_ANN", "setPostHistory", {postId, history: "shown"})
        const readerAgain = revisions(op("FSR_BEN", "getPostHistory", {postId}))
        // a staff edit of another member's post keeps its history readable unless the editor asks
        lib.settled(SITE, "FSR_BEN")
        const reply = op("FSR_BEN", "publishPost", {rootCommEventId: postId, body: "<p>FSR abuse</p>", operationId: operationId()})
        const moderated = op("FSR_MOD", "updatePost", {
            postId: reply.postId,
            body: "<p>Removed by a moderator</p>",
            expectedRevision: 1,
            reason: "Abuse"
        })
        const keptByDefault = revisions(op("FSR_ANN", "getPostHistory", {postId: reply.postId}))
        const staffHides = op("FSR_MOD", "setPostHistory", {postId: reply.postId, history: "hidden", reason: "Abuse"})
        const hiddenByStaff = revisions(op("FSR_ANN", "getPostHistory", {postId: reply.postId}))
        // a reader who is neither the author nor staff does not
        const stranger = op("FSR_ANN", "setPostHistory", {postId: reply.postId, history: "shown"})
        return {edited, reader, compare, author, shown, readerAgain, moderated, keptByDefault, staffHides, hiddenByStaff, stranger}
    },
    then({edited, reader, compare, author, shown, readerAgain, moderated, keptByDefault, staffHides, hiddenByStaff, stranger}) {
        edited.kind == null
        reader == [2]
        compare == "NotFound"
        author == [2, 1]
        shown.history == "shown"
        readerAgain == [2, 1]
        moderated.kind == null
        keptByDefault == [2, 1]
        staffHides.history == "hidden"
        hiddenByStaff == [2]
        stranger.kind == "Unauthorized"
    }
})

feature("Big-Reviews1 5.4: a post keeps its random id, and its outbox row and a member's bookmark of it take sequenced ones", {
    when() {
        lib.settled(SITE, "FSR_ANN")
        const topic = op("FSR_ANN", "publishPost", {
            contactListId: ids.general,
            title: "FSR ids",
            body: "<p>Which ids are random</p>",
            operationId: operationId()
        })
        const postId = topic.rootCommEventId
        const outboxIds = list("mantle.forum.ForumOutbox", {communicationEventId: postId}).map(row => row.forumOutboxId)
        return {postId, outboxIds, bookmark: op("FSR_BEN", "storeBookmark", {postId})}
    },
    then({postId, outboxIds, bookmark}) {
        /^[A-Za-z0-9_-]{32}$/.test(postId)
        outboxIds.length == 1
        /^[0-9]+$/.test(outboxIds[0])
        /^[0-9]+$/.test(bookmark.bookmarkId)
    }
})

feature("SEC-PFS-92: a draft is a member's, within the post's length and the member's count, and an untouched one expires", {
    when() {
        const draft = (username, body, title = "FSR draft") =>
            kind(op(username, "storeDraft", {contactListId: ids.general, title, body, expectedRevision: 0}))
        const tooLong = "x".repeat(100001)
        const out = withConf("mantle@forum-drafts-per-member", "2", () => ({
            outsider: draft("FSR_OUT", "Not a member"),
            long: draft("FSR_BEN", tooLong),
            longTitle: draft("FSR_BEN", "Text", "t".repeat(251)),
            preview: kind(op("FSR_BEN", "previewPost", {body: tooLong})),
            made: [1, 2, 3].map(n => draft("FSR_BEN", "Draft " + n))
        }))
        // one draft untouched for two days, past forum-draft-days
        const old = Array.from(
            ec.entity.find("mantle.forum.ForumDraft").condition({siteId: SITE, partyId: "FSR_BEN"}).disableAuthz().list()
        )[0]
        lib.set("mantle.forum.ForumDraft", {forumDraftId: old.forumDraftId}, {
            updatedDate: new Date(ec.user.timestampMillis(ec.user.nowTimestamp) - 2 * 86400000)
        })
        // 0 keeps every draft; 1 removes the one untouched for two days
        withConf("mantle@forum-draft-days", "0", () => lib.run("mantle.forum.OperationServices.cleanup#Drafts", {}))
        out.kept = count("mantle.forum.ForumDraft", {siteId: SITE, partyId: "FSR_BEN"})
        withConf("mantle@forum-draft-days", "1", () => lib.run("mantle.forum.OperationServices.cleanup#Drafts", {}))
        out.left = count("mantle.forum.ForumDraft", {siteId: SITE, partyId: "FSR_BEN"})
        return out
    },
    then({outsider, long, longTitle, preview, made, kept, left}) {
        outsider == "Unauthorized"
        long == "Unprocessable"
        longTitle == "Unprocessable"
        preview == "Unprocessable"
        made == [null, null, "Unprocessable"]
        kept == 2
        left == 1
    }
})

feature("SEC-PFS-93: one open export per member, a day's report files per staff member, one pending operation per site", {
    when() {
        return withConf("mantle@forum-report-exports-per-day", "1", () => ({
            firstExport: op("FSR_BEN", "requestPersonalDataAction", {kind: "export"}),
            secondExport: op("FSR_BEN", "requestPersonalDataAction", {kind: "export"}),
            firstReport: op("FSR_MOD", "exportReport", {report: "activity"}),
            secondReport: op("FSR_MOD", "exportReport", {report: "activity"}),
            firstRun: op("FSR_OWNER", "startOperation", {operation: "rebuild-counters", reason: "Check"}),
            secondRun: op("FSR_OWNER", "startOperation", {operation: "rebuild-counters", reason: "Again"})
        }))
    },
    then({firstExport, secondExport, firstReport, secondReport, firstRun, secondRun}) {
        firstExport.state == "running"
        secondExport.kind == "Conflict"
        firstReport.exportId != null
        secondReport.kind == "Tarpit"
        firstRun.runId != null
        secondRun.kind == "Conflict"
    }
})

feature("SEC-PFS-93: the dispatcher takes each site's oldest pending run in turn, whatever another site has waiting", {
    when() {
        // a busy site with 60 runs waiting since an hour ago, and a quiet one with one run made now
        const at = ec.user.timestampMillis(ec.user.nowTimestamp)
        const run = (siteId, n, createdDate) =>
            lib.make("mantle.forum.ForumJobRun", {
                forumJobRunId: siteId + "_" + n,
                siteId,
                jobTypeCode: "op-rebuild-counters",
                statusId: "FjrPending",
                checkpoint: "{}",
                createdDate,
                successCount: 0,
                failedCount: 0
            })
        lib.site("FSR_BUSY")
        lib.site("FSR_QUIET")
        for (let n = 0; n < 60; n++) run("FSR_BUSY", n, new Date(at - 3600000 + n))
        run("FSR_QUIET", 0, new Date(at))
        const taken = lib.privileged(() => forum().fairRuns(50)).map(row => row.siteId)
        for (const row of Array.from(
            ec.entity.find("mantle.forum.ForumJobRun").condition("forumJobRunId", "like", "FSR_%").disableAuthz().list()
        ))
            lib.set("mantle.forum.ForumJobRun", {forumJobRunId: row.forumJobRunId}, {statusId: "FjrComplete"})
        return {taken}
    },
    then({taken}) {
        taken.length == 50
        taken.includes("FSR_QUIET")
        taken.filter(siteId => siteId === "FSR_BUSY").length >= 25
    }
})

feature("SEC-PFS-99: a site sends only as a sender of its own host name or one the operator names for it, checked at send time", {
    when() {
        for (const [emailTemplateId, fromAddress] of [
            ["FSR_OWN", "forum@" + HOST],
            ["FSR_PARENT", "forum@example.test"],
            ["FSR_OTHER", "forum@other.test"]
        ])
            lib.make("moqui.basic.email.EmailTemplate", {
                emailTemplateId,
                description: emailTemplateId,
                fromAddress,
                subject: "${title}",
                bodyScreenLocation: "component://mr-mantle/screen/NoScreen.xml"
            })
        const store = (username, senderAddress, templateId, expectedRevision) =>
            op(username, "storeMailSettings", {senderAddress, senderName: "FSR", templateId, expectedRevision})
        const senders = "forum@" + HOST + ",forum@example.test,forum@other.test"
        return withConf("pass@sender-addresses", senders, () =>
            withConf("pass@mail-template-ids", "FSR_OWN,FSR_PARENT,FSR_OTHER", () => {
                // a parent domain is a sibling site's too (another.example.test), and another domain is another site's
                const parent = store("FSR_OWNER", "forum@example.test", "FSR_PARENT", 0)
                const other = store(lib.OPERATOR, "forum@other.test", "FSR_OTHER", 0)
                const own = store("FSR_OWNER", "forum@" + HOST, "FSR_OWN", 0)
                // the operator names the site for a sender of a custom domain
                const named = withConf("mantle@forum-sender-sites", "forum@other.test=" + SITE + ";FSR_ELSEWHERE", () =>
                    store("FSR_OWNER", "forum@other.test", "FSR_OTHER", 1)
                )
                // sent with what is stored only while the operator's registration still holds it
                const atSend = lib.privileged(() => core().mailSettings(SITE))
                // the refusal is kept once for the site (logged once), not once per delivery, and cleared when it holds
                lib.privileged(() => core().mailSettings(SITE))
                const refusals = () =>
                    list("mantle.forum.ForumImportMap", {siteId: SITE, sourceTypeCode: "mail-refusal"}).map(row => row.payload)
                const kept = refusals()
                const back = store("FSR_OWNER", "forum@" + HOST, "FSR_OWN", 2)
                const holds = !!lib.privileged(() => core().mailSettings(SITE))
                return {parent, other, own, named, atSend, kept, back, holds, cleared: refusals()}
            })
        )
    },
    then({parent, other, own, named, atSend, kept, back, holds, cleared}) {
        parent.kind == "Unprocessable"
        parent.message.includes("ask the operator")
        other.kind == "Unprocessable"
        own.revision == 1
        named.revision == 2
        atSend == null
        kept.length == 1
        kept[0].includes("not this site's")
        back.revision == 3
        holds == true
        cleared == []
    }
})

feature("SEC-PFS-94: a site's owners invite at most a day's count of addresses, all lists together", {
    when() {
        // outbound mail through a template the deployment does not have: the invitation is made and its mail not sent
        const settings = {senderAddress: "forum@" + HOST, senderName: "FSR", templateId: "FSR_NO_TEMPLATE"}
        if (lib.row("mantle.forum.ForumMailSettings", {siteId: SITE})) lib.set("mantle.forum.ForumMailSettings", {siteId: SITE}, settings)
        else lib.make("mantle.forum.ForumMailSettings", {siteId: SITE, revision: 1, ...settings})
        const invite = (username, addresses) =>
            op(username, "inviteListMembers", {contactListId: ids.list, addresses, operationId: operationId()})
        return withConf("mantle@forum-owner-invitations-per-day", "2", () => ({
            first: invite("FSR_OWNER", ["fsr1@invite.test", "fsr2@invite.test", "fsr3@invite.test"]),
            second: invite("FSR_OWNER2", ["fsr4@invite.test"])
        }))
    },
    then({first, second}) {
        first.invited + first.unsent == 2
        first.limitedCount == 1
        second.limitedCount == 1
    }
})

feature("SEC-PFS-100: a list's archive is named in the site's own import directory, read once and a bounded number of times a day", {
    when() {
        const put = (location, text) => {
            ec.resource.getLocationReference(location).putText(text)
            return ec.resource.digest(location, "sha256")
        }
        const mbox = "From a@fsr.test Mon Jan  1 00:00:00 2024\nFrom: a@fsr.test\nSubject: FSR\n\nText\n"
        return withConf("pass@import-dir", "runtime://tmp/fsr-import", () => {
            // another site's archive at the top of the shared directory, and two of this site's
            const otherSum = put("runtime://tmp/fsr-import/fsr-other.mbox", mbox + "other\n")
            const ownSum = put("runtime://tmp/fsr-import/" + SITE + "/fsr-own.mbox", mbox)
            put("runtime://tmp/fsr-import/" + SITE + "/fsr-second.mbox", mbox + "second\n")
            const start = (archiveName, checksum) => op("FSR_OWNER", "importMbox", {contactListId: ids.list, archiveName, checksum})
            const reads = () =>
                JSON.parse(
                    lib.row("mantle.forum.ForumImportMap", {
                        siteId: SITE,
                        sourceTypeCode: "mbox-read-day",
                        sourceId: (SITE + "|" + core().dayKey()).slice(0, 40)
                    })?.payload || "{}"
                ).count || 0
            return withConf("mantle@forum-archive-reads-per-day", "2", () => {
                const other = start("fsr-other.mbox", otherSum)
                const missing = start("fsr-none.mbox", otherSum)
                const wrong = start("fsr-own.mbox", otherSum)
                // the same file of the same size and time is not read again for another wrong checksum
                const wrongAgain = start("fsr-own.mbox", "0".repeat(64))
                const afterWrong = reads()
                const own = start("fsr-own.mbox", ownSum)
                // a second file is a second read; a third read in the day is refused
                const second = start("fsr-second.mbox", "0".repeat(64))
                put("runtime://tmp/fsr-import/" + SITE + "/fsr-own.mbox", mbox + "changed\n")
                const third = start("fsr-own.mbox", "0".repeat(64))
                return {
                    other: [other.kind, other.message],
                    missing: [missing.kind, missing.message],
                    wrong: [wrong.kind, wrong.message],
                    wrongAgain: [wrongAgain.kind, wrongAgain.message],
                    afterWrong,
                    own,
                    second: second.kind,
                    third: [third.kind, third.reason]
                }
            })
        })
    },
    then({other, missing, wrong, wrongAgain, afterWrong, own, second, third}) {
        other[0] == "Conflict"
        missing == wrong
        other == wrong
        wrongAgain == wrong
        afterWrong == 1
        own.runId != null
        second == "Conflict"
        third == ["Tarpit", "limitReached"]
    }
})

feature("SEC-PFS-91: a topic links and shows an article only of the site's publishing space, to staff too", {
    when() {
        const wiki = (verb, input) => lib.run("org.moqui.resource.WikiServices." + verb, input)
        wiki("create#WikiSpace", {wikiSpaceId: "FSRSPACE", description: "Another space"})
        const wikiPageId = wiki("update#WikiPage", {wikiSpaceId: "FSRSPACE", pageName: "FSR note", pageText: "Internal\n"}).wikiPageId
        const versionName = wiki("get#WikiPageHistory", {wikiPageId}).versionList[0].versionName
        wiki("set#PublishedVersion", {wikiPageId, publishedVersionName: versionName})
        lib.settled(SITE, "FSR_ANN")
        const rootCommEventId = op("FSR_ANN", "publishPost", {
            contactListId: ids.general,
            title: "FSR article talk",
            body: "<p>About the note</p>",
            operationId: operationId()
        }).rootCommEventId
        const link = () =>
            op("FSR_OWNER", "linkDiscussion", {rootCommEventId, sourceType: "article", sourceId: wikiPageId, operationId: operationId()})
        const refused = link()
        // a link made while the space was the site's shows nothing once it is not
        lib.set("mantle.public.PublicSite", {siteId: SITE}, {publishingWikiSpaceId: "FSRSPACE"})
        const linked = link()
        const whileSite = (op("FSR_MOD", "getTopicLinks", {rootCommEventId}).linkList || []).length
        lib.set("mantle.public.PublicSite", {siteId: SITE}, {publishingWikiSpaceId: null})
        return {
            refused,
            linked,
            whileSite,
            staff: (op("FSR_MOD", "getTopicLinks", {rootCommEventId}).linkList || []).length,
            reader: (op("FSR_BEN", "getTopicLinks", {rootCommEventId}).linkList || []).length
        }
    },
    then({refused, linked, whileSite, staff, reader}) {
        refused.kind == "NotFound"
        linked.linkId != null
        whileSite == 1
        staff == 0
        reader == 0
    }
})

feature("SEC-PSF-81: a member's HTML keeps an image only of the site's attachment downloads under its forum mount, in mail none", {
    when() {
        lib.settled(SITE, "FSR_BEN")
        const html =
            '<p>FSR images<img src="/shop/Checkout/begin" alt="a cart"><img src="https://tracker.example/p.gif" alt="pixel">' +
            '<img src="/forum/t/1/a/download?attachmentId=FSRATT1" alt="photo">' +
            '<img src="//tracker.example/forum/download?attachmentId=FSRATT2" alt="host">' +
            '<img src="/forum/../shop/download?attachmentId=FSRATT3" alt="up">' +
            '<img src="/forum/./download?attachmentId=FSRATT4" alt="dot">' +
            '<img src="/shop/download?attachmentId=FSRATT5" alt="elsewhere"></p>'
        const topic = op("FSR_BEN", "publishPost", {contactListId: ids.general, title: "FSR images", body: html, operationId: operationId()})
        const revision = Number(lib.row("mantle.public.PublicSiteProfile", {siteId: SITE, partyId: "FSR_BEN"}).revision)
        const profile = op("FSR_BEN", "storeProfile", {
            handle: "fsrben",
            displayName: "Ben",
            bio: '<p>Hi<img src="/shop/Checkout/begin"></p>',
            expectedRevision: revision
        })
        // former- starts an erased member's handle, which nobody chooses (Big-Reviews1 5.4)
        const former = op("FSR_BEN", "storeProfile", {
            handle: "former-100001",
            displayName: "Ben",
            expectedRevision: revision + 1
        })
        // a bio stored before the rule is cleaned when it is read
        lib.set("mantle.public.PublicSiteProfile", {siteId: SITE, partyId: "FSR_BEN"}, {bio: '<p>Old<img src="/shop/Checkout/begin"></p>'})
        return {
            body: lib.row("mantle.party.communication.CommunicationEvent", {communicationEventId: topic.rootCommEventId}).body,
            bio: lib.row("mantle.public.PublicSiteProfile", {siteId: SITE, partyId: "FSR_BEN"}).bio,
            readBio: op("FSR_ANN", "getProfile", {handle: "fsrben"}).profile.bio,
            profile,
            former,
            mail: core().memberHtml(html, SITE, true)
        }
    },
    then({body, bio, readBio, profile, former, mail}) {
        profile.kind == null
        former.kind == "Unprocessable"
        !body.includes('src="/shop')
        body.includes("a cart")
        !body.includes('src="https://tracker.example')
        body.includes('href="https://tracker.example/p.gif"')
        body.includes('src="/forum/t/1/a/download?attachmentId=FSRATT1"')
        !body.includes("FSRATT2")
        !body.includes("FSRATT3")
        !body.includes("FSRATT4")
        !body.includes("FSRATT5")
        bio.includes("<img")
        !readBio.includes("<img")
        readBio.includes("Old")
        !mail.includes("<img")
        mail.includes("photo")
    }
})

feature("SEC-PSF-81: an attachment download under another app's mount of the site is no image of the forum's", {
    when() {
        // a site with a shop mount beside its forum: only the forum's prefix (PublicSiteApp.appCode forum) keeps an image
        lib.site("FSR_MOUNTS")
        lib.make("mantle.public.PublicSiteApp", {
            siteId: "FSR_MOUNTS",
            appMountId: "FSR_MOUNTS_SHOP",
            appCode: "shop",
            pathPrefix: "/shop",
            disabled: "N"
        })
        return {
            html: lib.privileged(() =>
                core().memberHtml(
                    '<p><img src="/shop/download?attachmentId=FSRSHOP1" alt="shop">' +
                        '<img src="/forum/download?attachmentId=FSRFORUM1" alt="forum"></p>',
                    "FSR_MOUNTS"
                )
            )
        }
    },
    then({html}) {
        !html.includes("FSRSHOP1")
        html.includes("shop")
        html.includes('src="/forum/download?attachmentId=FSRFORUM1"')
    }
})

feature("a search by title finds a category's topics for a visitor, page after page", {
    when() {
        const place = category("FSR titles", "discussion")
        for (const title of ["FSR lantern one", "FSR kettle", "FSR lantern two", "FSR Lantern three"]) {
            lib.settled(SITE, "FSR_ANN")
            op("FSR_ANN", "publishPost", {contactListId: place, title, body: "<p>" + title + "</p>", operationId: operationId()})
        }
        const find = (username, more) => op(username, "findTopics", {contactListId: place, query: "lantern", ...more})
        const titles = out => out.topicList.map(row => row.title)
        const first = find(null, {limit: 2})
        const second = find(null, {limit: 2, cursor: first.nextCursor})
        return {
            pages: [titles(first).length, titles(second).length],
            all: titles(first).concat(titles(second)).sort(),
            end: second.nextCursor ?? null,
            member: titles(find("FSR_BEN", {})).length
        }
    },
    then({pages, all, end, member}) {
        pages == [2, 1]
        all == ["FSR Lantern three", "FSR lantern one", "FSR lantern two"]
        end == null
        member == 3
    }
})

feature("a site that is not published is Not Found to everyone but its owner, by its settings operations too", {
    when() {
        const HELD = "FSR_HELD"
        lib.site(HELD)
        lib.make("mantle.public.PublicSiteParty", {
            siteId: HELD,
            partyId: "FSR_OWNER",
            statusId: "PspActive",
            roleEnumId: "PsroOwner",
            joinedDate: ec.user.nowTimestamp,
            fromDate: ec.user.nowTimestamp,
            revision: 1
        })
        const asked = (username, siteId) => ["findCategories", "findMembers"].map(name => kind(lib.op(username, siteId, name)))
        const published = asked("FSR_BEN", HELD)
        lib.set("mantle.public.PublicSite", {siteId: HELD}, {statusId: "PsiDisabled"})
        return {
            published,
            visitor: asked(null, HELD),
            member: asked("FSR_BEN", HELD),
            unknown: asked(null, "FSR_NO_SITE"),
            owner: kind(lib.op("FSR_OWNER", HELD, "findCategories"))
        }
    },
    then({published, visitor, member, unknown, owner}) {
        published[0] == null
        unknown == ["NotFound", "NotFound"]
        visitor == unknown
        member == unknown
        owner == null
    }
})

feature("a category tells its settings' revision and sources to a signed-in reader, not to a visitor", {
    when() {
        const read = username => op(username, "getCategory", {contactListId: ids.general}).category
        return {visitor: read(null), member: read("FSR_ANN")}
    },
    then({visitor, member}) {
        visitor.contactListId == ids.general
        visitor.name == member.name
        !("policyRevision" in visitor)
        !("qualifyingSources" in visitor)
        Number(member.policyRevision) >= 1
    }
})

feature("a review is claimed and decided by the site's staff, and a member who is none is refused", {
    when() {
        lib.settled(SITE, "FSR_ANN")
        const topic = op("FSR_ANN", "publishPost", {
            contactListId: ids.general,
            title: "FSR to review",
            body: "<p>FSR to review</p>",
            operationId: operationId()
        })
        const {reviewId} = op("FSR_BEN", "flagPost", {postId: topic.rootCommEventId, reason: "Spam", operationId: operationId()})
        const revision = () => Number(lib.row("mantle.forum.ForumReviewItem", {forumReviewItemId: reviewId}).revision)
        const decide = username =>
            op(username, "decideReview", {reviewId, decision: "dismissed", reason: "It is fine", expectedRevision: revision()})
        return {
            memberClaims: kind(op("FSR_BEN", "claimReview", {reviewId, expectedRevision: revision()})),
            memberDecides: kind(decide("FSR_BEN")),
            claimed: kind(op("FSR_MOD", "claimReview", {reviewId, expectedRevision: revision()})),
            decided: kind(decide("FSR_MOD")),
            state: lib.row("mantle.forum.ForumReviewItem", {forumReviewItemId: reviewId}).statusId
        }
    },
    then({memberClaims, memberDecides, claimed, decided, state}) {
        memberClaims == "Unauthorized"
        memberDecides == "Unauthorized"
        claimed == null
        decided == null
        state != "FriClaimed"
    }
})

feature("a moderator releases their own post that the mail gateway marked, and nothing of it while a report on it waits", {
    when() {
        const held = title => {
            lib.settled(SITE, "FSR_LMOD")
            const {rootCommEventId} = op("FSR_LMOD", "publishPost", {
                contactListId: ids.general,
                title,
                body: "<p>By mail</p>",
                operationId: operationId()
            })
            lib.set("mantle.forum.ForumPostState", {communicationEventId: rootCommEventId}, {statusId: "FpsPending"})
            const item = family =>
                lib.make("mantle.forum.ForumReviewItem", {
                    siteId: SITE,
                    contactListId: ids.general,
                    ...core().targetOf("post", rootCommEventId),
                    targetRevision: lib.row("mantle.forum.ForumPostState", {communicationEventId: rootCommEventId}).revision,
                    reasonEnumId: core().idOf("reviewReason", family),
                    statusId: "FriPending",
                    revision: 1,
                    createdDate: ec.user.nowTimestamp
                }).forumReviewItemId
            return {rootCommEventId, item}
        }
        const decide = (username, reviewId) =>
            kind(op(username, "decideReview", {reviewId, decision: "approved", reason: "Mine, by mail",
                expectedRevision: Number(lib.row("mantle.forum.ForumReviewItem", {forumReviewItemId: reviewId}).revision)}))
        const marked = held("FSR marked by mail")
        const released = decide("FSR_LMOD", marked.item("mail-verdict"))
        const reported = held("FSR marked and reported")
        const verdict = reported.item("mail-verdict")
        const flag = reported.item("flag")
        return {
            released,
            state: lib.row("mantle.forum.ForumPostState", {communicationEventId: marked.rootCommEventId}).statusId,
            ownVerdict: decide("FSR_LMOD", verdict),
            refusal: op("FSR_LMOD", "claimReview", {reviewId: verdict, expectedRevision: 1}).message,
            ownFlag: decide("FSR_LMOD", flag),
            theirs: decide("FSR_MOD", flag)
        }
    },
    then({released, state, ownVerdict, refusal, ownFlag, theirs}) {
        refusal.includes("another moderator")
        released == null
        state == "FpsApproved"
        ownVerdict == "Conflict"
        ownFlag == "Conflict"
        theirs == null
    }
})
