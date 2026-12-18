/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * What the rows of the forum and of a public site are about. A row names its record by entity and id
 * (targetRecordEntityName, targetRecordId; a member by targetPartyId), so a record's rows are found from the record. The
 * services say the kind as a word, with the id: post, topic, repository. This module maps one to the other.
 */
;(() => {
    const ENTITY_OF = {
        site: "mantle.public.PublicSite",
        category: "mantle.marketing.contact.ContactList",
        article: "moqui.resource.wiki.WikiPage",
        topic: "mantle.forum.ForumTopic",
        post: "mantle.party.communication.CommunicationEvent",
        mail: "mantle.forum.ForumHeldMail",
        review: "mantle.forum.ForumReviewItem",
        route: "mantle.forum.ForumMailRoute",
        rule: "mantle.forum.ForumRule",
        tag: "mantle.forum.ForumTag",
        run: "mantle.forum.ForumJobRun",
        import: "mantle.forum.ForumImportRun",
        delivery: "mantle.party.MessageDelivery",
        grant: "mantle.public.PublicAccessGrant",
        "subscription-resource": "mantle.product.subscription.SubscriptionResource",
        repository: "moqui.resource.GitRepository",
        group: "mantle.smithy.SmithyGroup"
    }
    const KIND_OF = Object.fromEntries(Object.entries(ENTITY_OF).map(([kind, entity]) => [entity, kind]))
    /* The fields that name a record of a kind. A member is a party of the row's site. */
    const targetOf = (kind, id) => {
        if (kind === "member") return {targetPartyId: id}
        if (!Object.hasOwn(ENTITY_OF, kind)) throw new Error("No forum target kind " + kind)
        return {targetRecordEntityName: ENTITY_OF[kind], targetRecordId: id}
    }
    /* The kind and the id a row names; null when it names none. */
    const targetKind = row => (row.targetPartyId ? "member" : KIND_OF[row.targetRecordEntityName] || null)
    const targetIdOf = row => row.targetPartyId || row.targetRecordId || null
    /* What a discussion link's source is, by its kind (sourceKindCode). */
    const LINK_ENTITY = {
        product: "mantle.product.Product",
        article: "moqui.resource.wiki.WikiPage",
        "article-source": "moqui.resource.wiki.WikiPage",
        case: "mantle.request.Request",
        issue: "mantle.work.effort.WorkEffort",
        mergeRequest: "moqui.resource.GitMergeRequest",
        release: "mantle.work.effort.WorkEffort"
    }
    const linkSource = (kind, id) => {
        if (!Object.hasOwn(LINK_ENTITY, kind)) throw new Error("No discussion source kind " + kind)
        return {sourceKindCode: kind, recordEntityName: LINK_ENTITY[kind], recordId: id}
    }
    /* Mail to a route, or a held message, that is a report: it files an issue in the repository it names. */
    const isReport = row => row.targetRecordEntityName === ENTITY_OF.repository
    /* The word the services answer for a route's or a held message's target. */
    const mailKind = row => (isReport(row) ? "issue" : targetKind(row))
    /* The source of a grant as the services say it and as a category qualifies it: an import's grants are staff's. */
    const grantSource = grant => (grant.sourceKindCode === "subscription" ? "subscription" : "manual")
    return {
        targetOf,
        targetKind,
        targetIdOf,
        linkSource,
        isReport,
        mailKind,
        grantSource
    }
})()
