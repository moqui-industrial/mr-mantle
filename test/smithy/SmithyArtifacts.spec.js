// Classification filters must run before paging and preserve the repository view rule.
const lib = ec.resource.script("component://mr-mantle/test/smithy/SmithySpecLib.js")
const site = "SHUB_SITE"
const owner = "SHUB_OWNER"
const other = "SHUB_OTHER"
const op = (user, operation, input) => lib.op(user, site, operation, input)
const find = (user, artifactKind, more = {}) => op(user, "findRepositories", {artifactKind, ...more})
const kinds = result => result.repositoryList.map(r => r.artifactKind).join(",")
spec({
    requires: ["git"],
    setupSpec() {
        login(lib.OPERATOR)
        lib.site(site)
        lib.site("SHUB_ELSE")
        lib.account(site, owner, {handle: "hubowner", member: true, siteRole: "owner"})
        lib.account(site, other, {handle: "hubother"})
        lib.settled(site, owner)
        lib.set("mantle.forum.ForumMemberState", {siteId: site, partyId: owner}, {trustLevelEnumId: "FtlMember"})
        lib.settings(site, {repositoryCreateEnumId: "ScpVerified", defaultMaxRepositories: 10})
        const create = (slug, more) => op(owner, "createRepository", {slug, visibility: "public", operationId: "hub-" + slug, ...more})
        create("alpha", {})
        create("bravo", {artifactKind: "dataset"})
        create("charlie", {artifactKind: "model", visibility: "private"})
        create("delta", {artifactKind: "model", withReadme: true})
        create("echo", {artifactKind: "model"})
        const hidden = create("hidden", {artifactKind: "dataset"})
        lib.set("mantle.smithy.SmithyRepository", {repositoryId: hidden.repositoryId}, {hiddenDate: ec.user.nowTimestamp})
    }
})
feature("a directory filter respects private repositories, paging, and code without a kind", {
    when() {
        const first = find(other, "model", {limit: 1})
        return {
            first,
            second: find(other, "model", {limit: 1, cursor: first.nextCursor}),
            code: find(other, "code"),
            datasets: find(other, "dataset", {query: "bravo"}),
            own: find(owner, "model"),
            anonymous: find(null, "dataset"),
            crossSite: lib.op(null, "SHUB_ELSE", "findRepositories", {artifactKind: "model"}),
            invalid: find(owner, "other")
        }
    },
    then({first, second, code, datasets, own, anonymous, crossSite, invalid}) {
        first.repositoryList[0].slug == "delta"
        second.repositoryList[0].slug == "echo"
        kinds(anonymous) == "dataset"
        kinds(crossSite) == ""
        kinds(code) == "code"
        kinds(datasets) == "dataset"
        kinds(own) == "model,model,model"
        invalid.kind == "Unprocessable"
    }
})
feature("only maintainers can change directory classification and the path stays fixed", {
    when() {
        const row = find(owner, "dataset", {query: "bravo"}).repositoryList[0]
        const update = (user, artifactKind) => op(user, "updateRepository", {
            repositoryId: row.repositoryId, expectedRevision: row.revision, artifactKind
        })
        const refused = update(other, "model")
        const invalid = update(owner, "unknown")
        const saved = update(owner, "code")
        const after = op(owner, "getRepository", {repositoryId: row.repositoryId}).repository
        return {row, refused, invalid, saved, after}
    },
    then({row, refused, invalid, saved, after}) {
        !!refused.kind
        invalid.kind == "Unprocessable"
        saved.revision == row.revision + 1
        after.artifactKind == "code"
        after.repositoryPath == row.repositoryPath
    }
})
