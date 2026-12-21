// The demo community (data/30-demo/50Community.xml, service/mantle/public/CommunityDemo.js), as the demo data load left it
const SITE = "ZIZI_COMMUNITY"
const rows = (entity, fields) => Array.from(ec.entity.find(entity).condition(fields).disableAuthz().list())
const as = (service, input) => call(service, {input: {siteId: SITE, ...input}}).result
// what a visitor with no account reads
const counts = () => ({
    topics: rows("mantle.forum.ForumTopic", {siteId: SITE}).length,
    repositories: rows("mantle.smithy.SmithyRepository", {siteId: SITE}).length,
    profiles: rows("mantle.public.PublicSiteProfile", {siteId: SITE}).length
})
feature("a visitor reads the demo community's forum", {
    when() {
        const categories = as("mantle.forum.ForumServices.find#Categories", {}).categoryList
        const help = rows("mantle.forum.ForumCategory", {siteId: SITE, slug: "help"})[0]
        const topics = as("mantle.forum.ForumServices.find#Topics", {scopeContactListId: help.contactListId, limit: 30}).topicList
        const stuck = topics.find(topic => topic.title.startsWith("Capsule stuck"))
        return {
            slugs: categories.map(category => category.slug),
            titles: topics.map(topic => topic.title),
            posts: as("mantle.forum.ForumServices.get#Posts", {rootCommEventId: stuck.rootCommEventId}),
            topic: rows("mantle.forum.ForumTopic", {rootCommEventId: stuck.rootCommEventId})[0]
        }
    },
    then({slugs, titles, posts, topic}) {
        slugs.includes("announcements") && slugs.includes("help") && slugs.includes("break-room")
        titles.length === 2
        posts.postList.length === 4
        !!topic.acceptedAnswerId
    }
})
feature("and its repository, with an issue, a release and a merge request under review", {
    requires: ["git"],
    when() {
        const repository = rows("mantle.smithy.SmithyRepository", {siteId: SITE, repositoryPath: "biziwork/memo-express"})[0]
        const {repositoryId} = repository
        return {
            repository,
            issues: as("mantle.smithy.SmithyIssueServices.find#Issues", {repositoryId}).issueList,
            release: as("mantle.smithy.SmithySiteServices.get#Release", {repositoryId, tag: "v1.0"}),
            changes: JSON.stringify(as("mantle.smithy.SmithyReviewServices.get#MergeRequestChanges", {repositoryId, mergeRequestNum: 1, withDiffs: true}))
        }
    },
    then({repository, issues, release, changes}) {
        repository.visibilityEnumId === "SmvPublic"
        issues.length === 2
        JSON.stringify(release).includes("Memo Express 1.0")
        changes.includes("src/notice.js")
        changes.includes("What if I walk it over myself?")
    }
})
feature("loading it again adds nothing", {
    when() {
        const before = counts()
        call("mantle.public.CommunityDemoServices.load#CommunityDemo", {})
        return {before, after: counts()}
    },
    then({before, after}) {
        before.topics >= 4
        JSON.stringify(after) === JSON.stringify(before)
    }
})
