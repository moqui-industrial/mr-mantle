// What the forum finds by a whole key stays in its site and its member's scope (plans/archive/Big-Reviews1.md 1.3, G:B1-2 of
// plans/archive/big-reviews1/Access.md; ForumCore.js one): a member's erasure on one site ends only that site's category
// memberships, and the site's personal data export lists only its categories; another member's draft is Not Found by
// its id, to read and to discard. Spec-local sites, categories and accounts, through the PASS authority as a page's call
// arrives; the operations run by the dispatcher under a spec-local storage. Regression suite: these are rules.
// Run: ./moq test mr-mantle --spec ForumSiteScope
const lib = ec.resource.script("component://mr-mantle/test/smithy/SmithySpecLib.js")
const SITE = "FSS_SITE"
const OTHER = "FSS_OTHER"
const STORAGE = "dbresource://spec-fss-media"
const O = "mantle.forum.OperationServices."
const ids = {}
const sys = work => lib.privileged(work)
const dispatch = () => sys(() => lib.run(O + "dispatch#Jobs", {}))
/* A published public category of a site, made as rows. */
function category(siteId, name) {
    const contactListId = lib.make("mantle.marketing.contact.ContactList", {
        contactListTypeEnumId: "MAILBOX",
        contactListName: name,
        isPublic: "N",
        postingEnumId: "ClpAnyUser"
    }).contactListId
    lib.make("mantle.forum.ForumCategory", {
        contactListId,
        siteId,
        slug: contactListId,
        sequenceNum: 0,
        statusId: "FcsPublished",
        visibilityEnumId: "FcvPublic",
        modeEnumId: "FcmDiscussion",
        policyRevision: 1
    })
    return contactListId
}
/* An accepted member of a category, as joinCategory leaves the row. */
const join = (contactListId, partyId) =>
    lib.make("mantle.marketing.contact.ContactListParty", {
        contactListId,
        partyId,
        statusId: "CLPT_ACCEPTED",
        fromDate: ec.user.timestampMillis(ec.user.nowTimestamp) - 1000
    })
const ended = (contactListId, partyId) =>
    lib.row("mantle.marketing.contact.ContactListParty", {contactListId, partyId})?.thruDate != null

spec({
    setupSpec() {
        login(lib.OPERATOR)
        setConf("pass@media-root", STORAGE)
        lib.site(SITE)
        lib.site(OTHER)
        lib.account(SITE, "FSS_OWNER", {member: true, siteRole: "owner", handle: "fssowner"})
        lib.account(SITE, "FSS_ANN", {member: true, handle: "fssann"})
        lib.account(SITE, "FSS_BEN", {member: true, handle: "fssben"})
        lib.account(SITE, "FSS_CAL", {member: true, handle: "fsscal"})
        for (const partyId of ["FSS_OWNER", "FSS_ANN", "FSS_BEN", "FSS_CAL"]) lib.settled(SITE, partyId)
        ids.here = category(SITE, "FSS here")
        ids.there = category(OTHER, "FSS there")
        // Ann and Cal are members of a category of each site
        for (const partyId of ["FSS_ANN", "FSS_CAL"]) {
            join(ids.here, partyId)
            join(ids.there, partyId)
        }
    }
})

feature("a member's personal data export lists the categories of its site, not another site's", {
    when() {
        const asked = lib.op("FSS_ANN", SITE, "requestPersonalDataAction", {kind: "export"})
        dispatch()
        const request = lib.row("mantle.forum.ForumDataRequest", {forumDataRequestId: asked.requestId})
        const text = sys(() =>
            ec.resource.getLocationText(STORAGE + "/exports/" + request.forumExportId + "/memberships.json", false)
        )
        return {asked, categories: (JSON.parse(String(text || "{}")).categories || []).map(lp => lp.contactListId)}
    },
    then({asked, categories}) {
        asked.kind == null
        categories.includes(ids.here)
        !categories.includes(ids.there)
    }
})

feature("a member's erasure on a site ends their category memberships there and leaves another site's", {
    when() {
        const asked = lib.op("FSS_CAL", SITE, "requestPersonalDataAction", {kind: "erasure", confirm: true, reason: "Forget me"})
        const decided = lib.op("FSS_OWNER", SITE, "decideDataRequest", {
            requestId: asked.requestId,
            decision: "approved",
            reason: "As asked",
            expectedRevision: 1
        })
        dispatch()
        return {
            asked,
            decided,
            request: lib.row("mantle.forum.ForumDataRequest", {forumDataRequestId: asked.requestId}),
            here: ended(ids.here, "FSS_CAL"),
            there: ended(ids.there, "FSS_CAL")
        }
    },
    then({asked, decided, request, here, there}) {
        asked.kind == null
        decided.kind == null
        request.statusId == "FdrComplete"
        here == true
        there == false
    }
})

feature("another member's draft is Not Found by its id, to read and to discard", {
    when() {
        const stored = lib.op("FSS_ANN", SITE, "storeDraft", {
            contactListId: ids.here,
            title: "Ann's thoughts",
            body: "<p>Not yet</p>",
            expectedRevision: 0
        })
        const draftId = stored.draftId
        return {
            stored,
            read: lib.op("FSS_BEN", SITE, "getDraft", {draftId}),
            discarded: lib.op("FSS_BEN", SITE, "discardDraft", {draftId, expectedRevision: 1}),
            own: lib.op("FSS_ANN", SITE, "getDraft", {draftId}),
            kept: lib.row("mantle.forum.ForumDraft", {forumDraftId: draftId}) != null
        }
    },
    then({stored, read, discarded, own, kept}) {
        stored.draftId != null
        read.kind == "NotFound"
        discarded.kind == "NotFound"
        own.draft.title == "Ann's thoughts"
        kept == true
    }
})
