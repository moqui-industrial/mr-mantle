/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * Smithy's site (mr-pass plan/design-smithy.md §13, §15.8, DG7; plans/Dogfood.md §5.8, §5.9, §7), for any site and any
 * topology: a group's landing page, a repository's Docs, releases and their assets, the component directory and a group's
 * addons.xml, the one search box, and the table of old paths. Smithy.js calls this with its kit; each operation is a
 * method of its map.
 * - Text from a repository (a landing page, a docs page, release notes) is Markdown rendered by ec.resource.markdownHtml
 *   and cleaned (StringUtilities.cleanHtml); a docs page's headings get stable anchors after the clean. Relative links
 *   are left as written: the page makes them links of the repository at the same ref (PASS screen/Smithy/Smithy.js).
 * - A release is Mantle's (a WorkEffort of type WetRelease of the repository's project) linked to a tag by a
 *   WorkEffortGitRef; its notes are its WectReleaseNotes content (mantle.work.ProjectServices); published is its status
 *   (WeComplete or WeClosed), its revision the WorkEffort's revisionNumber. A draft is a Maintainer's. Its assets are
 *   SmithyReleaseAsset rows with their files at contentLocation, under the content root (the mantle@content-root setting).
 * - A component is a repository whose root has a component.xml: read when the default branch moves (readComponent, the
 *   gitECA rule SmithyComponent) and at a release's tag, cached by commit id.
 * - Every list and read keeps each record's own rule: the view rule of a repository (and so of its docs, releases,
 *   components), §8.2 and §8.3 of an issue, the merge request's (a held one is left out), the forum's for topics.
 * - Every path a result gives is from the host's root, the app's mount included.
 * Entity access is privileged here; every operation passes the evaluator first.
 */
kit => {
    const {core, methods, flag, text, writer} = kit
    const {M, forum, RANK, VISIBILITY_CODES, VISIBILITY_IDS} = core
    const {S, F, now, millis, me, find, one, create, update, fail, missing, invalid, page, receipt} = forum
    const WORK = "mantle.work.effort."
    const CI = "org.moqui.git.GitCiServices."
    const GMR = "moqui.resource.GitMergeRequest"
    const publicApps = () => ec.resource.script("component://mr-mantle/service/mantle/public/PublicApps.js")
    const forumOps = () => ec.resource.script("component://mr-mantle/service/mantle/forum/Forum.js")
    const {addressOf, WEB} = ec.resource.script("component://mr-mantle/service/mantle/other/WebAddress.js")
    const cf = () => ec.entity.conditionFactory
    const any = conditions => cf().makeCondition(conditions, "or")
    const equals = (field, value) => cf().makeCondition(field, "equals", value)
    const given = value => value !== undefined && value !== null && value !== ""
    const archived = () => fail("Conflict", "repositoryArchived: This repository is archived")
    const stale = () => fail("Conflict", "staleRevision: This changed since you read it; reload and try again")
    /* The limits of the site's reads, the same for every caller. */
    const RENDER_LIMIT = 524288
    const DOCS_FILES = 500
    const DOCS_DEPTH = 5
    const DOCS_DIRECTORIES = 100
    const DOCS_SEARCH_FILES = 50
    const DOCS_SEARCH_BYTES = 262144
    const DOCS_SEARCH_QUERY_BYTES = 1048576
    const DOCS_SEARCH_REPOSITORIES = 5
    /* A rendering larger than this is not kept in the cache (smithy.docs.rendered holds a count of entries, so their
       size is bounded here). */
    const RENDER_CACHE_LIMIT = 65536
    const COMPONENT_BYTES = 65536
    const ASSET_LIMIT = 268435456
    const ASSETS_PER_RELEASE = 50
    const GROUP_REPOSITORIES = 200
    const ADDONS_LIMIT = 500
    const IMPORT_LINES = 5000
    const PUBLISHED = ["WeComplete", "WeClosed"]

    // ===== shared =====
    /* A path from the host's root to a page of the site's Smithy. */
    const mountBase = siteId => publicApps().mount(siteId, "smithy")?.base ?? ""
    const encodePath = path =>
        String(path || "")
            .split("/")
            .map(encodeURIComponent)
            .join("/")
    const repoPath = (repo, rest = "") => mountBase(repo.siteId) + "/" + repo.repositoryPath + rest
    const slugOf = value =>
        text(value)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 80) || "topic"
    /* A forum topic's page: the forum of its category's scope, else the site's forum mount; null with neither. */
    function topicPath(siteId, rootCommEventId, title, contactListId) {
        const base = forum.forumPath(siteId, contactListId || null)
        return base == null ? null : base + "/t/" + encodeURIComponent(rootCommEventId) + "/" + slugOf(title)
    }
    /* A framework git read that answers {} for what is not there, never a refusal: a landing file that is gone does not
       fail the group's page. */
    function quietGit(name, parameters) {
        ec.message.pushErrors()
        try {
            const out = ec.service
                .sync()
                .name(core.GIT + name)
                .parameters(parameters)
                .call()
            return ec.message.hasError() ? {} : out || {}
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    }
    /* A framework git read that tells a failure from what is not there: {out} ({} when there is nothing), or {failed}
       with the error logged. */
    function gitRead(name, parameters) {
        ec.message.pushErrors()
        try {
            const out = ec.service
                .sync()
                .name(core.GIT + name)
                .parameters(parameters)
                .call()
            if (!ec.message.hasError()) return {out: out || {}, failed: false}
            ec.logger.warn("Smithy read " + name + " of " + parameters.repositoryId + " failed: " + ec.message.getErrorsString())
            return {out: {}, failed: true}
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    }
    /* A service of Mantle or the engine after Smithy's own check: its answer, or the refusal with its first line. */
    function call(name, parameters) {
        const out = ec.service.sync().name(name).parameters(parameters).call()
        if (!ec.message.hasError()) return out || {}
        const problem = text(ec.message.getErrorsString()).split("\n")[0]
        ec.message.clearErrors()
        return invalid(problem)
    }
    /* An engine read, a probe in its own transaction: its answer, or null when it refuses (an upload whose content is
       gone), which leaves the caller's transaction as it was. */
    function engine(name, parameters) {
        ec.message.pushErrors()
        try {
            const out = ec.service
                .sync()
                .name(CI + name)
                .parameters(parameters)
                .requireNewTransaction(true)
                .call()
            return ec.message.hasError() ? null : out || {}
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    }
    /* A repository's head at its default branch: {branch, commitId}, commitId null for an empty one. */
    function headOf(repositoryId) {
        const refs = quietGit("get#GitRefs", {repositoryId, refType: "branch"})
        const branch = refs.defaultBranch || "main"
        const head = Array.from(refs.refList || []).find(ref => ref.shortName === branch)
        return {branch, commitId: head?.commitId || null, refs}
    }
    /* The entry of a path in its directory at a commit, or null. */
    function entryAt(repositoryId, commitId, path) {
        const cut = path.lastIndexOf("/")
        const tree = quietGit("get#GitTree", {
            repositoryId,
            revision: commitId,
            path: cut < 0 ? "" : path.slice(0, cut),
            withLastCommit: false
        })
        return Array.from(tree.entryList || []).find(entry => entry.path === path) || null
    }
    /* README.md of a directory at a commit (in any case), or null. */
    function readmeIn(repositoryId, commitId, directory) {
        const tree = quietGit("get#GitTree", {repositoryId, revision: commitId, path: directory, withLastCommit: false})
        return (
            Array.from(tree.entryList || []).find(
                entry => entry.type === "file" && /^readme\.(md|markdown)$/i.test(entry.name)
            ) || null
        )
    }
    const isMarkdownEntry = entry =>
        !!entry &&
        entry.type === "file" &&
        !entry.lfs &&
        /\.(md|markdown)$/i.test(entry.name) &&
        Number(entry.size || 0) <= RENDER_LIMIT
    /* A heading's anchor: h- and its text lower-cased, letters, digits, _ and -, spaces joined with - (the prefix keeps it
       off the page's own ids). */
    const anchorOf = label =>
        "h-" +
        text(label)
            .toLowerCase()
            .trim()
            .replace(/[^a-z0-9\s_-]/g, "")
            .replace(/\s+/g, "-")
            .replace(/-+/g, "-")
    const unescape = html =>
        html
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/&#0?39;/g, "'")
            .replace(/&amp;/g, "&")
    /* Markdown as cleaned HTML whose headings carry stable ids, and the headings: {html, headingList}. The id is set after
       the clean and holds only letters, digits, _ and -. */
    function rendered(source) {
        const used = new Map()
        const headingList = []
        const html = StringUtilities.cleanHtml(ec.resource.markdownHtml(String(source || ""))).replace(
            /<h([1-6])>([\s\S]*?)<\/h\1>/g,
            (whole, level, inner) => {
                const label = unescape(StringUtilities.stripTags(inner)).trim()
                const first = anchorOf(label).replace(/^h-$/, "") || "h-section"
                const count = used.get(first) || 0
                used.set(first, count + 1)
                const anchor = count ? first + "-" + count : first
                headingList.push({level: Number(level), text: label, anchor})
                return "<h" + level + ' id="' + anchor + '">' + inner + "</h" + level + ">"
            }
        )
        return {html, headingList}
    }
    /* The rendering of a blob, kept by its id (a blob id names its content). */
    function renderedBlob(repositoryId, commitId, entry) {
        const cache = ec.cache.getCache("smithy.docs.rendered")
        const key = entry.objectId ? String(entry.objectId) : null
        const kept = key ? cache.get(key) : null
        if (kept) return JSON.parse(kept)
        const blob = quietGit("get#GitBlob", {repositoryId, revision: commitId, path: entry.path})
        if (blob.text == null) return null
        const out = rendered(blob.text)
        const keptText = JSON.stringify(out)
        if (key && keptText.length <= RENDER_CACHE_LIMIT) cache.put(key, keptText)
        return out
    }
    /* A file name as a title: without its extension, - and _ as spaces. */
    const titleOf = name =>
        text(name)
            .replace(/\.(md|markdown)$/i, "")
            .replace(/[-_]+/g, " ")
            .trim() || text(name)
    /* The repositories of a group and those below it that the caller views, by path (at most 200): narrowed by the
       caller's access in the query (kit.narrowed), then each by the evaluator. */
    function groupRepositories(g, a) {
        const query = find(M + "SmithyRepository", {siteId: g.group.siteId}).condition(
            "repositoryPath",
            "like",
            g.group.groupPath + "/%"
        )
        return Array.from(
            kit
                .narrowed(query, kit.scopeOf(g.group.siteId, a), "repository")
                .orderBy("repositoryPath")
                .limit(GROUP_REPOSITORIES)
                .list()
        )
            .filter(repo => text(repo.repositoryPath).startsWith(g.group.groupPath + "/"))
            .map(repo => core.repositoryRights(repo, a))
            .filter(r => r.canView)
    }

    // ===== the landing page (§13.1) =====
    methods.getGroupLanding = p => {
        const g = core.group(p.groupId, p.siteId)
        const a = core.actor()
        const group = g.group
        // sourceRef: the branch the text was read at, for the page's links of the repository
        const out = {html: null, sourceRepositoryPath: null, sourcePath: null, sourceRef: null, editPath: null}
        const landing = group.landingRepositoryId ? one(M + "SmithyRepository", {repositoryId: group.landingRepositoryId}) : null
        if (landing && landing.siteId === p.siteId && group.landingPath && core.repositoryRights(landing, a).canView) {
            const head = headOf(landing.repositoryId)
            const entry = head.commitId ? entryAt(landing.repositoryId, head.commitId, group.landingPath) : null
            const shown = isMarkdownEntry(entry) ? renderedBlob(landing.repositoryId, head.commitId, entry) : null
            if (shown) {
                out.html = shown.html
                out.sourceRepositoryPath = landing.repositoryPath
                out.sourcePath = group.landingPath
                out.sourceRef = head.branch
                out.editPath = repoPath(landing, "/-/edit/" + encodePath(head.branch + "/" + group.landingPath))
            }
        }
        const repositories = groupRepositories(g, a)
        const latest = latestReleases(repositories, 1)[0] || null
        return {
            ...out,
            pinnedList: methods.findRepositories({siteId: p.siteId, groupId: group.smithyGroupId, pinned: true, limit: 12})
                .repositoryList,
            latestRelease: latest
                ? {repositoryPath: latest.r.repo.repositoryPath, release: releaseView(latest.r, latest.release)}
                : null,
            newsList: newsOf(p.siteId, group),
            activityList: activityOf(repositories, a)
        }
    }
    /* The latest topics of a group's news category, as the caller may read them. */
    function newsOf(siteId, group) {
        const contactListId = group.newsContactListId
        if (!contactListId) return []
        let topics = []
        try {
            topics = Array.from(forumOps().execute("findTopics", {siteId, contactListId, limit: 5}).topicList || [])
        } catch (error) {
            if (error?.moquiErrorKind !== "NotFound") throw error
        }
        return topics.map(topic => ({
            rootCommEventId: topic.rootCommEventId,
            title: topic.title,
            date: topic.lastActivity || null,
            path: topicPath(siteId, topic.rootCommEventId, topic.title, contactListId)
        }))
    }
    /* What happened in the repositories the caller views: pushes, merged merge requests and published releases, newest
       first, at most 10. */
    function activityOf(repositories, a) {
        if (!repositories.length) return []
        const byId = new Map(repositories.map(r => [r.repo.repositoryId, r]))
        const ids = [...byId.keys()]
        const handle = (siteId, userId) => kit.reviews.profileView(siteId, kit.reviews.partyOfUser(userId))?.handle || null
        const items = []
        for (const update of Array.from(
            find("moqui.resource.GitUpdate")
                .condition("repositoryId", "in", ids)
                .condition("source", "push")
                // a push for review is a merge request's, not the repository's
                .condition(any([equals("reviewPush", null), equals("reviewPush", "N")]))
                .orderBy("-updateDate")
                .limit(10)
                .list()
        )) {
            const r = byId.get(update.repositoryId)
            items.push({
                kind: "push",
                repositoryPath: r.repo.repositoryPath,
                title: "Pushed to " + r.repo.repositoryPath,
                actorHandle: handle(r.repo.siteId, update.userId),
                date: update.updateDate,
                path: repoPath(r.repo, "/-/commits")
            })
        }
        for (const mr of Array.from(
            find(GMR)
                .condition("repositoryId", "in", ids)
                .condition("statusId", "GmrMerged")
                .orderBy("-mergedDate")
                .limit(10)
                .list()
        )) {
            const r = byId.get(mr.repositoryId)
            const held = r.repo.mergeRequestsEnabled === "N" ? null : kit.reviews.heldRequest(r, mr, a)
            if (!held || held.pending) continue
            items.push({
                kind: "merge",
                repositoryPath: r.repo.repositoryPath,
                title: mr.title || "Merge request !" + Number(mr.mergeRequestNum),
                actorHandle: handle(r.repo.siteId, mr.mergedByUserId),
                date: mr.mergedDate,
                path: repoPath(r.repo, "/-/merge-requests/" + Number(mr.mergeRequestNum))
            })
        }
        for (const {r, release, tag} of latestReleases(repositories, 10))
            items.push({
                kind: "release",
                repositoryPath: r.repo.repositoryPath,
                title: release.description || tag,
                actorHandle: null,
                date: release.actualCompletionDate,
                path: repoPath(r.repo, "/-/releases/" + encodePath(tag))
            })
        return items.sort((x, y) => millis(y.date || 0) - millis(x.date || 0)).slice(0, 10)
    }
    methods.setGroupLanding = p => {
        const g = core.group(p.groupId, p.siteId)
        writer(p.siteId)
        core.requireRole(g, "SmrOwner")
        const group = one(M + "SmithyGroup", {smithyGroupId: g.group.smithyGroupId}, true)
        if (Number(p.expectedRevision) !== Number(group.revision || 1)) stale()
        const fields = {}
        if (p.landingRepositoryPath !== undefined || p.landingPath !== undefined) {
            if (!given(p.landingRepositoryPath) && !given(p.landingPath)) {
                fields.landingRepositoryId = null
                fields.landingPath = null
            } else {
                const repo = one(M + "SmithyRepository", {repositoryPath: text(p.landingRepositoryPath).toLowerCase()})
                const rights = repo && repo.siteId === p.siteId ? core.repositoryRights(repo, core.actor()) : null
                if (!rights || !rights.canView) invalid("landingRepositoryPath: No repository of this site has that path")
                // the landing text is read by who views the group: its repository is no narrower, and not hidden
                if (rights.visibility > g.visibility || rights.hidden)
                    invalid("landingRepositoryPath: The repository is not visible to everyone who views the group")
                const path = text(p.landingPath).replace(/^\/+/, "")
                const head = headOf(repo.repositoryId)
                const entry =
                    head.commitId && path && !path.split("/").includes("..")
                        ? entryAt(repo.repositoryId, head.commitId, path)
                        : null
                if (!isMarkdownEntry(entry)) invalid("landingPath: The default branch has no Markdown file at that path")
                fields.landingRepositoryId = repo.repositoryId
                fields.landingPath = path
            }
        }
        if (p.newsContactListId !== undefined) {
            if (!given(p.newsContactListId)) fields.newsContactListId = null
            else {
                const category = one(F + "ForumCategory", {contactListId: text(p.newsContactListId)})
                if (!category || category.siteId !== p.siteId) invalid("newsContactListId: No category of this site has that id")
                // read by who views the group: a public group's news is a published public category
                const open =
                    g.visibility === 3 ||
                    (category.statusId === "FcsPublished" &&
                        (category.visibilityEnumId === "FcvPublic" ||
                            (g.visibility === 2 && category.visibilityEnumId === "FcvMembers")))
                if (!open) invalid("newsContactListId: The category is not readable by everyone who views the group")
                fields.newsContactListId = category.contactListId
            }
        }
        const revision = Number(group.revision || 1) + 1
        update(group, {...fields, revision})
        return {revision}
    }

    // ===== Docs (§13.2) =====
    const docsRoot = repo =>
        text(repo.docsPath || "docs")
            .replace(/^\/+|\/+$/g, "")
            .split("/")
            .filter(segment => segment && segment !== "." && segment !== "..")
            .join("/") || "docs"
    function docsRepository(p) {
        const r = core.repository(p.repositoryId, p.siteId)
        if (r.repo.docsEnabled !== "Y") missing()
        return r
    }
    /* The Markdown files under the docs directory at a commit, breadth first: {path (in the directory), name, objectId,
       size}, at most DOCS_FILES files, DOCS_DIRECTORIES directories read and DOCS_DEPTH levels. Kept by repository,
       commit and root (smithy.docs.files): a commit's tree does not change. */
    function docsFiles(repositoryId, commitId, root) {
        const cache = ec.cache.getCache("smithy.docs.files")
        const key = repositoryId + "|" + commitId + "|" + root
        const kept = cache.get(key)
        if (kept) return JSON.parse(kept)
        const files = []
        const queue = [{path: root, depth: 0}]
        let directories = 0
        while (queue.length && files.length < DOCS_FILES && directories++ < DOCS_DIRECTORIES) {
            const {path, depth} = queue.shift()
            const tree = quietGit("get#GitTree", {repositoryId, revision: commitId, path, withLastCommit: false})
            if (tree.isFile) continue
            for (const entry of Array.from(tree.entryList || [])) {
                if (entry.type === "dir") {
                    if (depth + 1 < DOCS_DEPTH) queue.push({path: entry.path, depth: depth + 1})
                } else if (isMarkdownEntry(entry) && files.length < DOCS_FILES)
                    files.push({
                        path: entry.path.slice(root.length + 1),
                        name: entry.name,
                        objectId: entry.objectId,
                        entry: {
                            path: entry.path,
                            name: entry.name,
                            type: entry.type,
                            objectId: entry.objectId || null,
                            size: Number(entry.size || 0),
                            lfs: !!entry.lfs
                        }
                    })
            }
        }
        cache.put(key, JSON.stringify(files))
        return files
    }
    /* The table of contents: each directory's README.md first (its index, titled by the directory), its other files, then
       its directories as sections; a section with no index has no path. */
    function tocOf(files) {
        const parentOf = path => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "")
        const byDirectory = new Map()
        const directories = new Set([""])
        for (const file of files) {
            const directory = parentOf(file.path)
            if (!byDirectory.has(directory)) byDirectory.set(directory, [])
            byDirectory.get(directory).push(file)
            for (let d = directory; d; d = parentOf(d)) directories.add(d)
        }
        const isIndex = file => /^readme\.(md|markdown)$/i.test(file.name)
        const out = []
        const visit = (directory, depth) => {
            const list = (byDirectory.get(directory) || [])
                .slice()
                .sort((x, y) => (isIndex(y) ? 1 : 0) - (isIndex(x) ? 1 : 0) || x.name.localeCompare(y.name))
            const index = list.find(isIndex)
            const sectionTitle = directory ? titleOf(directory.slice(directory.lastIndexOf("/") + 1)) : "Overview"
            if (directory && !index) out.push({path: null, title: sectionTitle, depth})
            for (const file of list)
                out.push({
                    path: file.path,
                    title: isIndex(file) ? sectionTitle : titleOf(file.name),
                    depth: isIndex(file) ? depth : depth + (directory ? 1 : 0)
                })
            for (const child of [...directories].filter(d => d && parentOf(d) === directory).sort()) visit(child, depth + 1)
        }
        visit("", 0)
        return out
    }
    methods.getDocsPage = p => {
        const r = docsRepository(p)
        const repositoryId = r.repo.repositoryId
        const refs = core.git("get#GitRefs", {repositoryId})
        const ref = core.splitRefPath(repositoryId, p.refPath, refs)
        if (ref.empty) missing()
        const root = docsRoot(r.repo)
        const wanted = ref.path.replace(/\/+$/, "")
        let entry = wanted ? entryAt(repositoryId, ref.commitId, root + "/" + wanted) : null
        if (!wanted || entry?.type === "dir") entry = readmeIn(repositoryId, ref.commitId, wanted ? root + "/" + wanted : root)
        if (!isMarkdownEntry(entry) || !entry.path.startsWith(root + "/")) missing()
        const shown = renderedBlob(repositoryId, ref.commitId, entry)
        if (!shown) missing()
        const first = shown.headingList.find(heading => heading.level === 1)
        return {
            ref: {kind: ref.kind, name: ref.name, fullName: ref.fullName, commitId: ref.commitId},
            path: entry.path.slice(root.length + 1),
            title: first ? first.text : titleOf(entry.name),
            html: shown.html,
            headingList: shown.headingList,
            tocList: tocOf(docsFiles(repositoryId, ref.commitId, root)),
            editPath: ref.kind === "branch" ? repoPath(r.repo, "/-/edit/" + encodePath(ref.name + "/" + entry.path)) : null,
            refList: Array.from(refs.refList || [])
                .filter(row => row.refType === "branch" || row.refType === "tag")
                .slice(0, 100)
                .map(row => ({kind: row.refType, name: row.shortName, fullName: row.refName, commitId: row.commitId}))
        }
    }
    /* The docs pages of a repository at its default branch that match a query, in their titles first, then in their
       text (at most DOCS_SEARCH_FILES files and DOCS_SEARCH_BYTES read, and what is left of the query's budget):
       {title, snippet, path, date}. */
    function searchDocs(r, query, limit, budget = {bytes: DOCS_SEARCH_QUERY_BYTES}) {
        const repositoryId = r.repo.repositoryId
        const head = headOf(repositoryId)
        if (!head.commitId) return []
        const root = docsRoot(r.repo)
        const files = docsFiles(repositoryId, head.commitId, root)
        const wanted = query.toLowerCase()
        const result = file => ({
            type: "docs",
            title: titleOf(file.name),
            snippet: "",
            path: repoPath(r.repo, "/-/docs/" + encodePath(head.branch + "/" + file.path)),
            repositoryPath: r.repo.repositoryPath,
            date: null
        })
        const out = files
            .filter(file => file.path.toLowerCase().includes(wanted))
            .slice(0, limit)
            .map(result)
        let read = 0
        for (const file of files.slice(0, DOCS_SEARCH_FILES)) {
            if (out.length >= limit || read >= DOCS_SEARCH_BYTES || budget.bytes <= 0) break
            if (file.path.toLowerCase().includes(wanted)) continue
            if (file.entry.size > DOCS_SEARCH_BYTES - read || file.entry.size > budget.bytes) continue
            const blob = quietGit("get#GitBlob", {repositoryId, revision: head.commitId, path: file.entry.path})
            if (blob.text == null) continue
            read += blob.text.length
            budget.bytes -= blob.text.length
            const at = blob.text.toLowerCase().indexOf(wanted)
            if (at < 0) continue
            const heading = /^#\s+(.+)$/m.exec(blob.text)
            out.push({
                ...result(file),
                title: heading ? heading[1].trim() : titleOf(file.name),
                snippet: blob.text
                    .slice(Math.max(0, at - 80), at + wanted.length + 120)
                    .replace(/[#*_`>\[\]]+/g, "")
                    .replace(/\s+/g, " ")
                    .trim()
            })
        }
        return out
    }

    // ===== releases (§13.3) =====
    const tagRefName = tag => "refs/tags/" + tag
    const isPublished = release => PUBLISHED.includes(release.statusId)
    /* The release of a tag: the open WetRelease linked to it, or null. */
    function releaseOf(repositoryId, tag) {
        const link = Array.from(
            find(M + "SmithyReleaseTag", {
                repositoryId,
                refName: tagRefName(tag),
                workEffortTypeEnumId: "WetRelease"
            }).conditionDate("linkedDate", "thruDate", null)
                .condition("statusId", "not-equals", "WeCancelled")
                .orderBy("workEffortId")
                .limit(1)
                .list()
        )[0]
        return link ? one(WORK + "WorkEffort", {workEffortId: link.workEffortId}) : null
    }
    const tagOfLink = link => text(link.refName).replace(/^refs\/tags\//, "")
    /* A release as the caller reads it, or Not Found: a draft is a Maintainer's. */
    function readRelease(r, tag) {
        const release = given(tag) ? releaseOf(r.repo.repositoryId, text(tag)) : null
        if (!release || (!isPublished(release) && r.rank < RANK.SmrMaintainer)) missing()
        return release
    }
    /* The published releases of repositories, newest first: [{r, release, tag}], at most limit. */
    function latestReleases(repositories, limit) {
        if (!repositories.length) return []
        const byId = new Map(repositories.map(r => [r.repo.repositoryId, r]))
        return Array.from(
            find(M + "SmithyReleaseTag", {workEffortTypeEnumId: "WetRelease", refType: "tag"}).conditionDate("linkedDate", "thruDate", null)
                .condition("repositoryId", "in", [...byId.keys()])
                .condition("statusId", "in", PUBLISHED)
                .orderBy("-actualCompletionDate,workEffortId")
                .limit(limit)
                .list()
        ).map(link => ({
            r: byId.get(link.repositoryId),
            release: one(WORK + "WorkEffort", {workEffortId: link.workEffortId}),
            tag: tagOfLink(link)
        }))
    }
    function assetView(asset, repo) {
        return {
            assetId: asset.smithyReleaseAssetId,
            name: asset.name,
            assetKind: asset.assetKindEnumId === "SakImage" ? "image" : "file",
            imageName: asset.imageName || null,
            sizeBytes: asset.sizeBytes == null ? null : Number(asset.sizeBytes),
            sha256: asset.contentHash || null,
            path:
                asset.contentLocation || asset.gitRunArtifactId
                ? repoPath(repo, "/-/release-assets/" + encodeURIComponent(asset.smithyReleaseAssetId) + "/" + encodeURIComponent(asset.name))
                : null
        }
    }
    const assetsOf = (repositoryId, workEffortId) =>
        Array.from(
            find(M + "SmithyReleaseAsset", {repositoryId, workEffortId})
                .orderBy("name")
                .limit(ASSETS_PER_RELEASE)
                .list()
        )
    const announcementOf = (siteId, workEffortId) =>
        Array.from(
            find(S + "PublicDiscussionLink", {siteId, sourceKindCode: "release", recordId: workEffortId, detachedDate: null})
                .orderBy("createdDate")
                .limit(1)
                .list()
        )[0]?.rootCommEventId || null
    function notesOf(workEffortId) {
        return text(call("mantle.work.ProjectServices.get#ReleaseNotes", {workEffortId}).notesText)
    }
    /* The release projection (§15.1). */
    function releaseView(r, release) {
        const link = Array.from(
            find(WORK + "WorkEffortGitRef", {
                workEffortId: release.workEffortId,
                repositoryId: r.repo.repositoryId,
                refType: "tag"
            }).conditionDate("linkedDate", "thruDate", null)
                .limit(1)
                .list()
        )[0]
        const tag = link ? tagOfLink(link) : null
        const notes = notesOf(release.workEffortId)
        return {
            tag,
            name: release.description || tag,
            notesHtml: notes.trim() ? StringUtilities.cleanHtml(ec.resource.markdownHtml(notes)) : "",
            published: isPublished(release),
            publishedAt: isPublished(release) ? release.actualCompletionDate || null : null,
            commitId: link?.objectId || null,
            assetList: assetsOf(r.repo.repositoryId, release.workEffortId).map(asset => assetView(asset, r.repo)),
            announcementTopicId: announcementOf(r.repo.siteId, release.workEffortId),
            path: tag ? repoPath(r.repo, "/-/releases/" + encodePath(tag)) : null,
            revision: Number(release.revisionNumber || 1)
        }
    }
    methods.findReleases = p => {
        core.site(p.siteId)
        const a = core.actor()
        let repositories
        if (given(p.repositoryId)) repositories = [core.repository(p.repositoryId, p.siteId)]
        else if (given(p.groupId)) repositories = groupRepositories(core.group(p.groupId, p.siteId), a)
        else invalid("repositoryId or groupId is required")
        const pg = page(p, "smithyReleases:" + JSON.stringify([p.siteId, p.repositoryId || null, p.groupId || null]))
        if (!repositories.length) return {releaseList: [], nextCursor: null}
        const byId = new Map(repositories.map(r => [r.repo.repositoryId, r]))
        const drafts = repositories.filter(r => r.rank >= RANK.SmrMaintainer).map(r => r.repo.repositoryId)
        const others = repositories.filter(r => r.rank < RANK.SmrMaintainer).map(r => r.repo.repositoryId)
        const shown = []
        if (drafts.length) shown.push(cf().makeCondition("repositoryId", "in", drafts))
        if (others.length)
            shown.push(
                cf().makeCondition(
                    [cf().makeCondition("repositoryId", "in", others), cf().makeCondition("statusId", "in", PUBLISHED)],
                    "and"
                )
            )
        const found = Array.from(
            find(M + "SmithyReleaseTag", {workEffortTypeEnumId: "WetRelease", refType: "tag"}).conditionDate("linkedDate", "thruDate", null)
                .condition("statusId", "not-equals", "WeCancelled")
                .condition(any(shown))
                .orderBy("-actualStartDate,-workEffortId")
                .offset(pg.offset)
                .limit(pg.limit + 1)
                .list()
        )
        return {
            releaseList: found.slice(0, pg.limit).map(link => {
                const r = byId.get(link.repositoryId)
                return {
                    ...releaseView(r, one(WORK + "WorkEffort", {workEffortId: link.workEffortId})),
                    repositoryPath: r.repo.repositoryPath
                }
            }),
            nextCursor: found.length > pg.limit ? pg.next(pg.offset + pg.limit) : null
        }
    }
    function canEdit(r) {
        return !!me() && core.confirmedNow() && !r.access.suspended && !r.git?.archivedDate && r.rank >= RANK.SmrMaintainer
    }
    methods.getRelease = p => {
        const r = core.repository(p.repositoryId, p.siteId)
        const release = readRelease(r, p.tag)
        const view = releaseView(r, release)
        const archive = format => ({format, path: repoPath(r.repo, "/-/archive/" + encodePath(view.tag) + "." + format)})
        const editable = canEdit(r)
        return {
            release: view,
            // the notes as stored (Markdown, as the site's rules left them), for a Maintainer's edit form only
            notes: editable ? notesOf(release.workEffortId) : null,
            archiveList: [archive("zip"), archive("tar.gz")],
            component: view.commitId ? componentAt(r.repo.repositoryId, view.commitId) : null,
            capabilities: {canEdit: editable}
        }
    }
    /* A Maintainer's write on a repository that is not archived: {r, partyId}. */
    function maintainer(p) {
        const r = core.repository(p.repositoryId, p.siteId)
        const {partyId} = writer(p.siteId)
        core.requireRole(r, "SmrMaintainer")
        if (r.git.archivedDate) archived()
        return {r, partyId}
    }
    /* The tag's ref of a repository, or Unprocessable. */
    function tagRef(repositoryId, tag) {
        const name = text(tag).trim()
        const ref = name
            ? Array.from(core.git("get#GitRefs", {repositoryId, refType: "tag"}).refList || []).find(
                  row => row.shortName === name
              )
            : null
        if (!ref) invalid("tag: The repository has no tag " + name)
        return ref
    }
    /* Notes through the gate as the caller's text in the repository's scope: refused or held text is not kept, the
       trust level's limits on links, images and mentions hold unless the caller moderates the scope (an Owner, the
       site's staff), and what is kept is the notes as the site's rules leave them (a censor rule's words replaced).
       Gives the notes to store. */
    function gateNotes(r, notes, sourceFormat) {
        const format = forum.sourceFormatOf(sourceFormat || "markdown")
        const contactListId = core.scopeCategory(r.repo)
        const gated = forum.gateRefuse(
            forum.gate({
                siteId: r.repo.siteId,
                contactListId,
                kind: "release",
                body: forum.renderSource(format, notes),
                source: notes,
                sourceFormat: format,
                canModerate: r.rank >= RANK.SmrOwner || !!r.access.staff,
                confirmed: true,
                edit: true
            })
        )
        if (gated.decision === "hold") invalid("reviewRequired: These notes need a moderator's review; change them and try again")
        return text(forum.applyRules(r.repo.siteId, contactListId || null, notes).body)
    }
    /* A new release of a tag: a WetRelease of the repository's project named as the tag's version (or the tag, when the
       project has a release of that version from another of its repositories), linked to the tag. A release of the tag
       that was withdrawn is made again. */
    function makeRelease(r, ref, name) {
        const locked = one(M + "SmithyRepository", {repositoryId: r.repo.repositoryId}, true)
        // a release is of the repository's project: with issues off, only one the repository or its group has already;
        // no Projects project is made for it
        const groupProject = locked.smithyGroupId ? one(M + "SmithyGroup", {smithyGroupId: locked.smithyGroupId})?.workEffortId : null
        if (locked.issuesEnabled !== "Y" && !locked.workEffortId && !groupProject)
            invalid("notAvailable: A release belongs to the repository's project; turn its issues on first")
        const projectId = kit.issues.issueProject(locked)
        const version = ref.shortName.replace(/^[vV](?=\d)/, "")
        const withdrawn = Array.from(
            find(M + "SmithyReleaseTag", {
                repositoryId: r.repo.repositoryId,
                refName: ref.refName,
                workEffortTypeEnumId: "WetRelease"
            })
                .condition("statusId", "WeCancelled")
                .limit(1)
                .list()
        )[0]
        let release = withdrawn ? one(WORK + "WorkEffort", {workEffortId: withdrawn.workEffortId}) : null
        if (release)
            update(release, {
                statusId: "WeInPlanning",
                actualCompletionDate: null,
                revisionNumber: Number(release.revisionNumber || 1) + 1
            })
        else {
            const taken = candidate =>
                find(WORK + "WorkEffort", {
                    rootWorkEffortId: projectId,
                    workEffortTypeEnumId: "WetRelease",
                    workEffortName: candidate
                }).count() > 0
            const releaseName = [version, ref.shortName, r.repo.slug + " " + ref.shortName].find(candidate => !taken(candidate))
            if (!releaseName) invalid("tag: The project has a release of that name already")
            const workEffortId = call("mantle.work.ProjectServices.create#Release", {
                rootWorkEffortId: projectId,
                workEffortName: releaseName,
                description: name || null
            }).workEffortId
            release = one(WORK + "WorkEffort", {workEffortId})
            update(release, {actualStartDate: now(), revisionNumber: 1})
        }
        call("mantle.work.GitServices.store#WorkEffortRef", {
            workEffortId: release.workEffortId,
            repositoryId: r.repo.repositoryId,
            refName: ref.refName,
            objectId: ref.commitId || ref.objectId,
            linkSourceEnumId: "WglsReleaseVersion"
        })
        return release
    }
    methods.storeRelease = p => {
        const {r, partyId} = maintainer(p)
        // a release's name is plain text that a page escapes; the task service's own refusal of '<' is not the field's
        if (given(p.name) && /[<>]/.test(text(p.name))) invalid("nameInvalid[name]: A release's name has no '<' or '>'")
        const ref = tagRef(r.repo.repositoryId, p.tag)
        const notes = given(p.notes) ? gateNotes(r, text(p.notes), p.sourceFormat) : null
        const existing = releaseOf(r.repo.repositoryId, ref.shortName)
        const work = () => {
            const release = existing
                ? one(WORK + "WorkEffort", {workEffortId: existing.workEffortId}, true)
                : makeRelease(r, ref, text(p.name).trim())
            const fields = {}
            if (given(p.name)) fields.description = text(p.name).trim().slice(0, 4000)
            const wasPublished = isPublished(release)
            const publish = p.published === undefined || p.published === null ? wasPublished : flag(p.published)
            if (publish && !wasPublished) Object.assign(fields, {statusId: "WeComplete", actualCompletionDate: now()})
            if (!publish && wasPublished) Object.assign(fields, {statusId: "WeInPlanning", actualCompletionDate: null})
            if (existing) fields.revisionNumber = Number(release.revisionNumber || 1) + 1
            if (Object.keys(fields).length) update(release, fields)
            if (notes != null)
                call("mantle.work.ProjectServices.store#ReleaseNotes", {
                    workEffortId: release.workEffortId,
                    notesText: notes
                })
            // what a pipeline uploaded for the tag becomes the release's when it is published
            if (publish && !wasPublished) attachRunArtifacts(r, release, ref, partyId)
            let announcementTopicId = announcementOf(r.repo.siteId, release.workEffortId)
            if (publish && flag(p.announce) && !announcementTopicId) announcementTopicId = announce(r, release, ref, partyId)
            return {
                tag: ref.shortName,
                announcementTopicId,
                revision: Number(one(WORK + "WorkEffort", {workEffortId: release.workEffortId}).revisionNumber || 1)
            }
        }
        if (existing) {
            if (Number(p.expectedRevision) !== Number(existing.revisionNumber || 1)) stale()
            return work()
        }
        return receipt(p, "smithy.storeRelease", work)
    }
    /* A topic in the news category of the nearest group that has one, linked to the release (PublicDiscussionLink of
       source type release): the caller's post, so the forum's rules hold. */
    function announce(r, release, ref, partyId) {
        const contactListId = r.chain.map(g => g.newsContactListId).find(id => !!id)
        if (!contactListId) invalid("notAvailable: No group above this repository has a news category")
        // the topic is read by the category's readers: none of them may learn of a repository they may not view
        const category = one(F + "ForumCategory", {contactListId})
        const audience =
            category?.statusId === "FcsPublished"
                ? category.visibilityEnumId === "FcvPublic"
                    ? 1
                    : category.visibilityEnumId === "FcvMembers"
                      ? 2
                      : 3
                : 3
        if (r.hidden || r.visibility > audience)
            invalid("notAvailable: The news category is read by more people than may view this repository; publish without announcing")
        const notes = notesOf(release.workEffortId)
        const posted = forumOps().execute("publishPost", {
            siteId: r.repo.siteId,
            contactListId,
            title: (release.description || r.repo.name || r.repo.repositoryPath) + " " + ref.shortName,
            body: notes.trim() || "Released " + r.repo.repositoryPath + " " + ref.shortName + ".",
            sourceFormat: "markdown",
            operationId: "release-" + ec.user.randomString(24).replace(/[^A-Za-z0-9_-]/g, "x")
        })
        create(S + "PublicDiscussionLink", {
            publicDiscussionLinkId: forum.seqId(S + "PublicDiscussionLink"),
            siteId: r.repo.siteId,
            ...forum.linkSource("release", release.workEffortId),
            rootCommEventId: posted.rootCommEventId,
            gateCode: "none",
            createdByPartyId: partyId,
            createdDate: now(),
            revision: 1
        })
        return posted.rootCommEventId
    }
    methods.deleteRelease = p => {
        const {r} = maintainer(p)
        const release = readRelease(r, p.tag)
        const locked = one(WORK + "WorkEffort", {workEffortId: release.workEffortId}, true)
        if (Number(p.expectedRevision) !== Number(locked.revisionNumber || 1)) stale()
        dropAssets(assetsOf(r.repo.repositoryId, release.workEffortId))
        update(locked, {statusId: "WeCancelled", revisionNumber: Number(locked.revisionNumber || 1) + 1})
        for (const link of Array.from(
            find(WORK + "WorkEffortGitRef", {
                workEffortId: release.workEffortId,
                repositoryId: r.repo.repositoryId
            }).conditionDate("linkedDate", "thruDate", null).list()
        ))
            update(link, {thruDate: now()})
        return {deleted: true}
    }

    // ===== assets =====
    const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._+ -]{0,119}$/
    const assetRoot = siteId =>
        String(ec.factory.getConfValue("mantle@content-root") || "dbresource://mantle/content").replace(/\/+$/, "") +
        "/smithy/" +
        siteId +
        "/release-assets"
    const fileNameOf = name =>
        text(name)
            .replace(/[^A-Za-z0-9._+-]/g, "_")
            .slice(0, 120) || "asset"
    /* Refuses an asset that would take the release files of its namespace's repositories past the namespace's Git LFS
       limit, counted over the repositories that limit counts. */
    function roomFor(repo, bytes) {
        const quota = kit.quota.repositoryQuota(repo)
        const limit = Number(quota.lfsBytes || 0)
        const ids = quota.lfsRepositoryIds()
        const used = kit.quota.releaseBytesOf(ids.includes(repo.repositoryId) ? ids : ids.concat([repo.repositoryId]))
        if (used + bytes > limit)
            invalid(
                "quotaExceeded: The release files of all repositories of this " +
                    (repo.ownerPartyId ? "account" : "group") +
                    " would pass its limit of " +
                    limit +
                    " bytes"
            )
    }
    function nameFree(repositoryId, workEffortId, name) {
        if (!ASSET_NAME.test(name)) invalid("nameInvalid[name]: A file name of letters, digits, '.', '_', '+', '-' and spaces")
        if (find(M + "SmithyReleaseAsset", {repositoryId, workEffortId, name}).count() > 0)
            invalid("nameTaken[name]: The release has a file of that name")
        if (find(M + "SmithyReleaseAsset", {repositoryId, workEffortId}).count() >= ASSETS_PER_RELEASE)
            invalid("limitReached: A release has at most " + ASSETS_PER_RELEASE + " files")
    }
    function makeAsset(r, release, ref, fields) {
        const assetId = ec.entity.sequencedIdPrimary(M + "SmithyReleaseAsset", 0, 50)
        create(M + "SmithyReleaseAsset", {
            smithyReleaseAssetId: assetId,
            siteId: r.repo.siteId,
            repositoryId: r.repo.repositoryId,
            workEffortId: release.workEffortId,
            tagName: ref.shortName,
            createdDate: now(),
            ...fields
        })
        return one(M + "SmithyReleaseAsset", {smithyReleaseAssetId: assetId})
    }
    /* The commit a tag names now. */
    const tagCommit = ref => ref.commitId || ref.objectId || null
    /* Whether a run's uploads may become a release's: a successful, trusted run of the repository, not of a merge
       request, at the commit the tag names now. */
    const releasable = (r, ref, run) =>
        !!run &&
        run.repositoryId === r.repo.repositoryId &&
        !run.mergeRequestId &&
        run.statusId === "GciSuccess" &&
        flag(run.trusted) &&
        !!run.commitId &&
        run.commitId === tagCommit(ref)
    /* An artifact of a run of the release's tag (releasable), with the run; null for one of another run, commit or
       repository. */
    function tagArtifact(r, ref, artifactId) {
        const artifact = one("moqui.resource.GitRunArtifact", {gitRunArtifactId: artifactId})
        if (!artifact || artifact.artifactKind !== "artifact" || artifact.repositoryId !== r.repo.repositoryId) return null
        const run = artifact.pipelineRunId ? one("moqui.resource.GitPipelineRun", {pipelineRunId: artifact.pipelineRunId}) : null
        if (!releasable(r, ref, run)) return null
        return {artifact: {...artifact, artifactId: artifact.gitRunArtifactId, fileName: text(artifact.name) + ".tar.gz"}, run}
    }
    /* A run's artifact as a release's file. The file is not copied: the asset names the artifact, which is kept past its
       expiry while an asset names it (GitRunArtifact.keep), and is sent from the engine's content when downloaded
       (send#RunArtifact). */
    function addArtifact(r, release, ref, artifact, run, name, partyId) {
        const size = Number(artifact.sizeBytes || 0)
        if (size > ASSET_LIMIT) invalid("notAvailable: A file over " + ASSET_LIMIT + " bytes is not a release's")
        nameFree(r.repo.repositoryId, release.workEffortId, name)
        roomFor(r.repo, size)
        const row = one("moqui.resource.GitRunArtifact", {gitRunArtifactId: artifact.artifactId}, true)
        if (!row || !row.blobId) invalid("notAvailable: The run's file is no longer there")
        if (row.keep !== "Y") update(row, {keep: "Y"})
        return makeAsset(r, release, ref, {
            name,
            assetKindEnumId: "SakFile",
            pipelineRunId: run.pipelineRunId,
            gitRunArtifactId: artifact.artifactId,
            uploadedByPartyId: partyId,
            sizeBytes: size,
            contentHash: row.contentHash || null
        })
    }
    /* The artifacts of the tag's latest successful run that the release lacks by name, each on its own: one that cannot
       be copied is logged, and the rest go on. */
    function attachRunArtifacts(r, release, ref, partyId) {
        const runs = engine("find#PipelineRuns", {
            repositoryId: r.repo.repositoryId,
            refName: ref.refName,
            statusCode: "success",
            pageIndex: 0,
            pageSize: 5,
            includeHidden: true
        })
        // the latest successful trusted run at the commit the tag names now: a run of the tag before it was moved is not
        const run = Array.from(runs?.runList || []).find(row => releasable(r, ref, row))
        if (!run) return
        const jobs = Array.from(engine("get#PipelineRun", {pipelineRunId: run.pipelineRunId, includeHidden: true})?.jobList || [])
        for (const job of jobs.slice(0, 50)) {
            const artifacts = Array.from(engine("get#JobRun", {jobRunId: job.jobRunId, includeHidden: true})?.artifactList || [])
            for (const artifact of artifacts) {
                if (artifact.artifactKind !== "artifact") continue
                const name = text(artifact.fileName || artifact.name)
                if (
                    find(M + "SmithyReleaseAsset", {
                        repositoryId: r.repo.repositoryId,
                        workEffortId: release.workEffortId,
                        name
                    }).count() > 0
                )
                    continue
                ec.message.pushErrors()
                try {
                    addArtifact(r, release, ref, artifact, run, name, partyId)
                } catch (error) {
                    ec.logger.error(
                        "Release " +
                            release.workEffortId +
                            ": the run's file " +
                            name +
                            " was not attached: " +
                            (error?.message || error)
                    )
                } finally {
                    ec.message.clearErrors()
                    ec.message.popErrors()
                }
            }
        }
    }
    methods.addReleaseAsset = p => {
        const {r, partyId} = maintainer(p)
        const ref = tagRef(r.repo.repositoryId, p.tag)
        const release = readRelease(r, ref.shortName)
        const sources = [p.attachmentId, p.artifactId, p.imageName].filter(given).length
        if (sources !== 1) invalid("One of attachmentId, artifactId and imageName is required")
        return receipt(p, "smithy.addReleaseAsset", () => {
            let asset
            if (given(p.imageName)) {
                const imageName = text(p.imageName).trim()
                if (!/^[a-z0-9][a-z0-9._\/:@-]{0,254}$/.test(imageName))
                    invalid("imageName: A container image's name, as registry/name:tag")
                const name = given(p.name)
                    ? text(p.name).trim()
                    : imageName.slice(imageName.lastIndexOf("/") + 1).replace(/[:@]/g, "-")
                nameFree(r.repo.repositoryId, release.workEffortId, name)
                asset = makeAsset(r, release, ref, {name, assetKindEnumId: "SakImage", imageName, uploadedByPartyId: partyId})
            } else if (given(p.artifactId)) {
                const found = tagArtifact(r, ref, text(p.artifactId))
                if (!found) invalid("artifactId: No file of a pipeline run of this tag has that id")
                const name = given(p.name) ? text(p.name).trim() : text(found.artifact.fileName || found.artifact.name)
                asset = addArtifact(r, release, ref, found.artifact, found.run, name, partyId)
            } else {
                // a staged upload of the caller's that passed scanning (the forum's stageAttachment, purpose repositoryFile)
                const attachment = one(F + "ForumAttachment", {forumAttachmentId: text(p.attachmentId)}, true)
                const usable =
                    attachment &&
                    attachment.siteId === p.siteId &&
                    attachment.ownerPartyId === partyId &&
                    attachment.purposeCode === "repositoryFile" &&
                    !attachment.communicationEventId &&
                    attachment.statusId === "FasClean" &&
                    !(attachment.expireDate && millis(attachment.expireDate) <= millis(now()))
                if (!usable) invalid("Attachment is unavailable or has not passed scanning")
                const size = Number(attachment.byteSize || 0)
                const name = given(p.name) ? text(p.name).trim() : text(attachment.filename)
                nameFree(r.repo.repositoryId, release.workEffortId, name)
                roomFor(r.repo, size)
                asset = makeAsset(r, release, ref, {name, assetKindEnumId: "SakFile", uploadedByPartyId: partyId})
                const location = assetRoot(p.siteId) + "/" + asset.smithyReleaseAssetId + "/" + fileNameOf(name)
                ec.resource.getLocationReference(location).copyFrom(attachment.location)
                update(asset, {contentLocation: location, sizeBytes: size, contentHash: ec.resource.digest(location, "sha256")})
                try {
                    ec.resource.getLocationReference(attachment.location).delete()
                } catch (error) {
                    ec.logger.warn("The staged upload " + attachment.forumAttachmentId + " was not removed: " + error)
                }
                attachment.delete()
            }
            return {
                assetId: asset.smithyReleaseAssetId,
                sha256: asset.contentHash || null,
                sizeBytes: asset.sizeBytes == null ? null : Number(asset.sizeBytes)
            }
        })
    }
    /* Takes assets out: of one release, or of a repository that is deleted (SmithyManage.js). Their files go once that is
       committed (removeAssetFiles), since a rollback does not bring a file back. */
    function dropAssets(assets) {
        const fileList = []
        for (const asset of assets) {
            // an artifact no other asset names is left to the engine's retention again
            if (asset.gitRunArtifactId && !asset.contentLocation) {
                const others = find(M + "SmithyReleaseAsset", {gitRunArtifactId: asset.gitRunArtifactId})
                    .condition("smithyReleaseAssetId", "not-equals", asset.smithyReleaseAssetId)
                    .count()
                const artifact = others ? null : one("moqui.resource.GitRunArtifact", {gitRunArtifactId: asset.gitRunArtifactId})
                if (artifact && artifact.keep === "Y") update(artifact, {keep: "N"})
            }
            if (asset.contentLocation) fileList.push({siteId: asset.siteId, contentLocation: asset.contentLocation})
            asset.delete()
        }
        if (fileList.length)
            ec.service
                .special()
                .name("mantle.smithy.SmithySiteServices.remove#ReleaseAssetFiles")
                .parameters({fileList})
                .runOnCommit()
    }
    kit.dropAssets = dropAssets
    /* remove#ReleaseAssetFiles: the files of assets that are gone, each in a transaction of its own. One that is not removed is
       logged, and the others go. */
    function removeAssetFiles(fileList) {
        for (const {siteId, contentLocation} of Array.from(fileList || [])) {
            const location = text(contentLocation)
            const root = assetRoot(siteId) + "/"
            // its asset's id and its name (addReleaseAsset)
            const assetId = location.startsWith(root) ? /^(?!\.)([^\/]+)\/[^\/.][^\/]*$/.exec(location.slice(root.length))?.[1] : null
            try {
                // only a file this site keeps under the content root is removed, never another stored location (SEC-PFS-82)
                if (!assetId) throw new Error("it is not a file of the site's folder of release files")
                ec.transaction.runRequireNew(null, "A release file was not removed", () => {
                    if (one(M + "SmithyReleaseAsset", {smithyReleaseAssetId: assetId})) throw new Error("a release has it")
                    ec.resource.getLocationReference(location).delete()
                })
            } catch (error) {
                ec.message.clearErrors()
                ec.logger.warn("The release file " + location + " was not removed: " + (error?.message || error))
            }
        }
    }
    /* An asset of a repository whose release the caller reads, or Not Found. */
    function assetOf(r, assetId) {
        const asset = given(assetId) ? one(M + "SmithyReleaseAsset", {smithyReleaseAssetId: text(assetId)}) : null
        if (!asset || asset.repositoryId !== r.repo.repositoryId) missing()
        const release = one(WORK + "WorkEffort", {workEffortId: asset.workEffortId})
        if (!release || release.statusId === "WeCancelled" || (!isPublished(release) && r.rank < RANK.SmrMaintainer)) missing()
        return asset
    }
    methods.removeReleaseAsset = p => {
        const {r} = maintainer(p)
        dropAssets([assetOf(r, p.assetId)])
        return {deleted: true}
    }
    methods.downloadReleaseAsset = p => {
        const r = core.repository(p.repositoryId, p.siteId)
        const asset = assetOf(r, p.assetId)
        const file = {
            filename: asset.name,
            mimeType: ec.resource.getContentType(asset.name) || "application/octet-stream",
            size: Number(asset.sizeBytes || 0),
            inline: false
        }
        // a run's artifact: sent from the engine's content as this request's response (send#RunArtifact) under the REST
        // servlet; over the PASS gRPC path (no response here) its read-only ci-artifact:// location, which the transport
        // opens as the authority. Never inline.
        if (!asset.contentLocation && asset.gitRunArtifactId) {
            if (ec.web?.response) {
                const sent = engine("send#RunArtifact", {artifactId: asset.gitRunArtifactId, inline: false, includeHidden: true})
                if (!sent) missing()
                return {sent: true, file, sha256: asset.contentHash || null}
            }
            const location = kit.artifactLocation(asset.gitRunArtifactId, engine)
            if (!location) missing()
            return {file, sha256: asset.contentHash || null, location}
        }
        if (!asset.contentLocation) missing()
        return {
            file: {
                filename: asset.name,
                mimeType: ec.resource.getContentType(asset.name) || "application/octet-stream",
                size: Number(asset.sizeBytes || 0),
                inline: false
            },
            sha256: asset.contentHash || null,
            location: asset.contentLocation
        }
    }

    // ===== the component directory (§13.4) =====
    const attributeOf = (attributes, name) =>
        (new RegExp("\\s" + name + '\\s*=\\s*"([^"]*)"').exec(" " + attributes) || [])[1] ?? null
    /* What a component.xml names: {name, version, dependsOn}, or null for text that names no component. */
    function parseComponent(xml) {
        const plain = String(xml || "").replace(/<!--[\s\S]*?-->/g, "")
        const head = /<component\b([^>]*)>/.exec(plain)
        const name = head ? attributeOf(head[1], "name") : null
        if (!name || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name)) return null
        const version = attributeOf(head[1], "version")
        const dependsOn = Array.from(plain.matchAll(/<depends-on\b([^>]*?)\/?>/g))
            .map(match => attributeOf(match[1], "name"))
            .filter(depends => !!depends && /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(depends))
            .slice(0, 50)
        return {name, version: version ? version.slice(0, 60) : null, dependsOn}
    }
    /* The component at a commit of a repository: {component} (null for a commit with none), or {failed} when the
       commit could not be read (logged; nothing is kept). Kept by the commit's id. */
    function componentRead(repositoryId, commitId) {
        const cache = ec.cache.getCache("smithy.component")
        const key = repositoryId + ":" + commitId
        const kept = cache.get(key)
        if (kept != null) return {component: JSON.parse(kept), failed: false}
        const tree = gitRead("get#GitTree", {repositoryId, revision: commitId, path: "", withLastCommit: false})
        if (tree.failed) return {component: null, failed: true}
        const entry = Array.from(tree.out.entryList || []).find(row => row.path === "component.xml") || null
        let component = null
        if (entry && entry.type === "file" && !entry.lfs && Number(entry.size || 0) <= COMPONENT_BYTES) {
            const blob = gitRead("get#GitBlob", {repositoryId, revision: commitId, path: "component.xml"})
            if (blob.failed) return {component: null, failed: true}
            component = blob.out.text == null ? null : parseComponent(blob.out.text)
        }
        cache.put(key, JSON.stringify(component))
        return {component, failed: false}
    }
    /* The component at a commit, or null (also for a commit that could not be read now). */
    const componentAt = (repositoryId, commitId) => componentRead(repositoryId, commitId).component
    /* The gitECA rule's: the component at the default branch's new commit, kept on the repository's row. A commit that
       cannot be read leaves the row as it was (the next move reads again). */
    function readComponent(p) {
        const repo = p.repositoryId ? one(M + "SmithyRepository", {repositoryId: p.repositoryId}) : null
        if (!repo || !p.newId || p.changeType === "delete" || repo.componentCommitId === p.newId) return
        const read = componentRead(repo.repositoryId, p.newId)
        if (read.failed) {
            ec.logger.error("Smithy: the component of " + repo.repositoryId + " at " + p.newId + " was not read; its row is left as it was")
            return
        }
        const component = read.component
        update(one(M + "SmithyRepository", {repositoryId: repo.repositoryId}, true), {
            componentName: component?.name || null,
            componentVersion: component?.version || null,
            componentDependsOn: component ? component.dependsOn.join(",") || null : null,
            componentCommitId: p.newId
        })
    }
    const dependsOf = repo =>
        text(repo.componentDependsOn)
            .split(",")
            .map(name => name.trim())
            .filter(name => !!name)
    /* The tag of a repository's latest published release, or null. */
    function latestTag(repositoryId) {
        const link = Array.from(
            find(M + "SmithyReleaseTag", {repositoryId, workEffortTypeEnumId: "WetRelease", refType: "tag"}).conditionDate("linkedDate", "thruDate", null)
                .condition("statusId", "in", PUBLISHED)
                .orderBy("-actualCompletionDate,workEffortId")
                .limit(1)
                .list()
        )[0]
        return link ? tagOfLink(link) : null
    }
    methods.findComponents = p => {
        core.site(p.siteId)
        const a = core.actor()
        const scope = kit.scopeOf(p.siteId, a)
        const group = given(p.groupId) ? core.group(p.groupId, p.siteId).group : null
        const under = group ? group.groupPath + "/" : ""
        const pg = page(p, "smithyComponents:" + JSON.stringify([p.siteId, p.groupId || null, p.query || null]))
        const build = () => {
            let query = find(M + "SmithyRepository", {siteId: p.siteId}).condition("componentName", "not-equals", null)
            if (under) query = query.condition("repositoryPath", "like", under + "%")
            if (given(p.query))
                query = query.condition(kit.contains(p.query, "componentName", "repositoryPath"))
            return kit.narrowed(query, scope, "repository").orderBy("componentName,repositoryPath")
        }
        const found = kit.scan(build, pg, row => {
            if (!text(row.repositoryPath).startsWith(under)) return null
            return core.repositoryViewable(row, a) ? row : null
        })
        return {
            componentList: found.list.map(repo => ({
                name: repo.componentName,
                version: repo.componentVersion || null,
                dependsOn: dependsOf(repo),
                repositoryPath: repo.repositoryPath,
                description: one(kit.GIT_REPOSITORY, {repositoryId: repo.repositoryId})?.description || "",
                latestTag: latestTag(repo.repositoryId)
            })),
            nextCursor: found.nextCursor
        }
    }
    const xmlText = value => text(value).replace(/[&<>"]/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"})[c])
    methods.getAddons = p => {
        const g = core.group(p.groupId, p.siteId)
        const repositories = Array.from(
            find(M + "SmithyRepository", {siteId: p.siteId})
                .condition("repositoryPath", "like", g.group.groupPath + "/%")
                .condition("componentName", "not-equals", null)
                .orderBy("repositoryPath")
                .limit(ADDONS_LIMIT)
                .list()
        ).filter(repo => {
            if (!text(repo.repositoryPath).startsWith(g.group.groupPath + "/")) return false
            // only public components that are not hidden: the file is for ./moq component-get, which fetches anonymously
            const anyone = core.repositoryRights(repo, core.actor(null))
            return anyone.canView && anyone.visibility === 1 && !anyone.hidden
        })
        // the addresses: the site's canonical host, where the page's address clones only under a mount at /; else the
        // framework's own clone addresses, without archives
        const smithyBase = mountBase(p.siteId)
        const pageRoot = publicApps().pageUrl(p.siteId, "smithy", "")
        const hostRoot = pageRoot == null ? null : pageRoot.slice(0, pageRoot.length - smithyBase.length)
        const repositoryName = hostRoot ? hostRoot.replace(/^https:\/\//, "") : "smithy-" + p.siteId
        const locations = []
        if (hostRoot) {
            locations.push(["git", (smithyBase === "" ? hostRoot : hostRoot + "/git") + "/${group}/${name}.git"])
            locations.push(["current", hostRoot + smithyBase + "/${group}/${name}/-/archive/${branch}.zip"])
            locations.push(["release", hostRoot + smithyBase + "/${group}/${name}/-/archive/${version}.zip"])
        } else if (repositories.length) {
            const first = repositories[0]
            const https = text(quietGit("get#GitCloneUrls", {repositoryId: first.repositoryId}).httpsUrl)
            const tail = first.repositoryPath + ".git"
            if (https.endsWith(tail)) locations.push(["git", https.slice(0, https.length - tail.length) + "${group}/${name}.git"])
        }
        const lines = [
            '<?xml version="1.0" encoding="UTF-8"?>',
            "<!-- The components of " +
                xmlText(g.group.groupPath) +
                " on " +
                xmlText(repositoryName) +
                ", for ./moq component-get: use this file as myaddons.xml, or copy its repository and component elements into one. -->",
            "<addons>",
            '    <repository name="' + xmlText(repositoryName) + '">',
            ...locations.map(([type, url]) => '        <location type="' + type + '" url="' + xmlText(url) + '"/>'),
            "    </repository>"
        ]
        for (const repo of repositories) {
            const hosted = one(kit.GIT_REPOSITORY, {repositoryId: repo.repositoryId})
            const groupPath = repo.repositoryPath.slice(0, repo.repositoryPath.lastIndexOf("/"))
            const attributes = [
                ["name", repo.slug],
                ["group", groupPath],
                ["version", latestTag(repo.repositoryId) || ""],
                ["branch", hosted?.branch || "main"],
                ["repository", repositoryName]
            ]
            if (repo.componentName !== repo.slug) attributes.push(["component-name", repo.componentName])
            lines.push("    <component " + attributes.map(([name, value]) => name + '="' + xmlText(value) + '"').join(" ") + "/>")
        }
        lines.push("</addons>")
        return {xml: lines.join("\n") + "\n"}
    }

    // ===== search (§13.5) =====
    const SEARCH_TYPES = ["repository", "group", "component", "issue", "mergeRequest", "docs", "topic"]
    methods.searchSite = p => {
        core.site(p.siteId)
        const query = text(p.query).trim()
        if (query.length < 2 || query.length > 200) invalid("query: Search needs 2 to 200 characters")
        const types = given(p.types)
            ? text(p.types)
                  .split(",")
                  .map(type => type.trim())
                  .filter(type => !!type)
            : SEARCH_TYPES
        if (!types.length || types.some(type => !SEARCH_TYPES.includes(type)))
            invalid("types: Kinds of " + SEARCH_TYPES.join(", "))
        const a = core.actor()
        const repository = given(p.repositoryId) ? core.repository(p.repositoryId, p.siteId) : null
        const group = !repository && given(p.groupId) ? core.group(p.groupId, p.siteId) : null
        const single = types.length === 1
        const pg = single
            ? page(p, "smithySearch:" + JSON.stringify([p.siteId, query, types, p.groupId || null, p.repositoryId || null]))
            : null
        const limit = single ? pg.limit : Math.min(p.limit == null ? 10 : Number(p.limit), 10)
        if (!Number.isInteger(limit) || limit < 1) invalid("limit must be from 1 through 100")
        const offset = single ? pg.offset : 0
        const place = {repository, group, a, query, limit: limit + (single ? 1 : 0), offset, siteId: p.siteId}
        const resultList = []
        let more = false
        for (const type of SEARCH_TYPES.filter(type => types.includes(type))) {
            const found = SEARCHES[type](place)
            if (found.length > limit) more = true
            resultList.push(...found.slice(0, limit))
        }
        return {resultList, nextCursor: single && more ? pg.next(offset + limit) : null}
    }
    /* The repositories of the search's place that the caller views: the one asked, those below the group, or the site's
       (by the list's query, at most limit + offset). */
    function placeRepositories(place, extra = () => true) {
        if (place.repository) return [place.repository].filter(r => extra(r.repo))
        const scope = kit.scopeOf(place.siteId, place.a)
        let query = find(M + "SmithyRepository", {siteId: place.siteId})
        if (place.group) query = query.condition("repositoryPath", "like", place.group.group.groupPath + "/%")
        const under = place.group ? place.group.group.groupPath + "/" : ""
        return Array.from(kit.narrowed(query, scope, "repository").orderBy("repositoryPath").limit(GROUP_REPOSITORIES).list())
            .filter(repo => text(repo.repositoryPath).startsWith(under) && extra(repo))
            .map(repo => core.repositoryRights(repo, place.a))
            .filter(r => r.canView)
    }
    const SEARCHES = {
        repository: place => {
            if (place.repository) return []
            const out = methods.findRepositories({
                siteId: place.siteId,
                query: place.query,
                ...(place.group ? {groupId: place.group.group.smithyGroupId, includeSubgroups: true} : {}),
                limit: Math.min(place.offset + place.limit, 100)
            }).repositoryList
            return out.slice(place.offset).map(repo => ({
                type: "repository",
                title: repo.name || repo.repositoryPath,
                snippet: repo.description || "",
                path: mountBase(place.siteId) + "/" + repo.repositoryPath,
                repositoryPath: repo.repositoryPath,
                date: repo.lastPushAt || null
            }))
        },
        group: place => {
            if (place.repository) return []
            const under = place.group ? place.group.group.groupPath + "/" : ""
            const out = methods.findGroups({siteId: place.siteId, query: place.query, limit: 100}).groupList
            return out
                .filter(g => g.groupPath.startsWith(under))
                .slice(place.offset, place.offset + place.limit)
                .map(g => ({
                    type: "group",
                    title: g.name || g.groupPath,
                    snippet: g.description || "",
                    path: mountBase(place.siteId) + "/" + g.groupPath,
                    repositoryPath: null,
                    date: null
                }))
        },
        component: place => {
            if (place.repository) return []
            const out = methods.findComponents({
                siteId: place.siteId,
                query: place.query,
                ...(place.group ? {groupId: place.group.group.smithyGroupId} : {}),
                limit: Math.min(place.offset + place.limit, 100)
            }).componentList
            return out.slice(place.offset).map(c => ({
                type: "component",
                title: c.name + (c.version ? " " + c.version : ""),
                snippet: c.description || "",
                path: mountBase(place.siteId) + "/" + c.repositoryPath,
                repositoryPath: c.repositoryPath,
                date: null
            }))
        },
        issue: place => {
            const trackers = placeRepositories(place, repo => repo.issuesEnabled === "Y")
            if (!trackers.length) return []
            const byId = new Map(trackers.map(r => [r.repo.repositoryId, r]))
            const out = []
            let seen = 0
            const rows = Array.from(
                find(M + "SmithyIssueTask", {siteId: place.siteId, rootStatusId: "FpsApproved"})
                    .condition("repositoryId", "in", [...byId.keys()])
                    .condition(kit.contains(place.query, "workEffortName"))
                    .orderBy("-createdDate,-issueNumber")
                    .limit(500)
                    .list()
            )
            for (const row of rows) {
                if (out.length >= place.limit) break
                const r = byId.get(row.repositoryId)
                const access = core.issueAccess(r, row, place.a, null)
                if (!access.canRead || seen++ < place.offset) continue
                out.push({
                    type: "issue",
                    title: (access.task?.workEffortName || "Issue") + " (#" + Number(row.issueNumber) + ")",
                    snippet: "",
                    path: repoPath(r.repo, "/-/issues/" + Number(row.issueNumber)),
                    repositoryPath: r.repo.repositoryPath,
                    date: row.createdDate || null
                })
            }
            return out
        },
        mergeRequest: place => {
            const targets = placeRepositories(place, repo => repo.mergeRequestsEnabled !== "N")
            if (!targets.length) return []
            const byId = new Map(targets.map(r => [r.repo.repositoryId, r]))
            const out = []
            let seen = 0
            for (const mr of Array.from(
                find(GMR)
                    .condition("repositoryId", "in", [...byId.keys()])
                    .condition("hiddenDate", null)
                    .condition(kit.contains(place.query, "title"))
                    .orderBy("-createdDate")
                    .limit(500)
                    .list()
            )) {
                if (out.length >= place.limit) break
                const r = byId.get(mr.repositoryId)
                const held = kit.reviews.heldRequest(r, mr, place.a)
                if (!held || held.pending || seen++ < place.offset) continue
                out.push({
                    type: "mergeRequest",
                    title: (mr.title || "Merge request") + " (!" + Number(mr.mergeRequestNum) + ")",
                    snippet: "",
                    path: repoPath(r.repo, "/-/merge-requests/" + Number(mr.mergeRequestNum)),
                    repositoryPath: r.repo.repositoryPath,
                    date: mr.createdDate || null
                })
            }
            return out
        },
        docs: place => {
            const out = []
            const budget = {bytes: DOCS_SEARCH_QUERY_BYTES}
            for (const r of placeRepositories(place, repo => repo.docsEnabled === "Y").slice(0, DOCS_SEARCH_REPOSITORIES)) {
                out.push(...searchDocs(r, place.query, place.offset + place.limit - out.length, budget))
                if (out.length >= place.offset + place.limit) break
            }
            return out.slice(place.offset)
        },
        topic: place => {
            const scope = place.repository
                ? place.repository.repo.contactListId
                : place.group
                  ? place.group.group.contactListId
                  : null
            if ((place.repository || place.group) && !scope) return []
            let topics = []
            try {
                topics = Array.from(
                    forumOps().execute("searchForum", {
                        siteId: place.siteId,
                        query: place.query,
                        limit: Math.min(place.offset + place.limit, 100),
                        ...(scope ? {scopeContactListId: scope} : {})
                    }).topicList || []
                )
            } catch (error) {
                if (error?.moquiErrorKind !== "NotFound") throw error
            }
            return topics.slice(place.offset).map(topic => ({
                type: "topic",
                title: topic.title,
                snippet: topic.snippet || "",
                path: topicPath(
                    place.siteId,
                    topic.rootCommEventId,
                    topic.title,
                    one(F + "ForumTopic", {rootCommEventId: topic.rootCommEventId})?.contactListId
                ),
                repositoryPath: null,
                date: topic.entryDate || null
            }))
        }
    }

    // ===== redirects (§13.6) =====
    const SOURCES = {site: "SrsSite", forum: "SrsForum", github: "SrsGithub", manual: "SrsManual"}
    const SOURCE_CODES = Object.fromEntries(Object.entries(SOURCES).map(([code, enumId]) => [enumId, code]))
    /* A site owner or operator: who manages the table. */
    function siteOwner(siteId, write) {
        core.site(siteId)
        const access = write ? writer(siteId).access : core.siteAccess(siteId, core.actor())
        if (!write && !me()) fail("AuthenticationRequired", "Sign in to continue")
        if (!access.owner) fail("Unauthorized", "accessDenied: Only the site's owners manage its redirects")
        return access
    }
    const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/
    const PLAIN = /^\/[^\s\\<>"'`]*$/
    /* An old address as {oldHost, oldPath}: a path, or a whole http(s) address whose host becomes oldHost; the query and
       the fragment are not part of it, nor a trailing slash. */
    function oldAddress(hostValue, pathValue) {
        let host = text(hostValue).trim().toLowerCase()
        let path = text(pathValue).trim()
        if (/^https?:/i.test(path)) {
            const whole = addressOf(path, WEB)
            if (!whole) invalid("oldPath: An http or https address with no user name")
            host = whole.authority
            path = whole.tail.startsWith("/") ? whole.tail : "/"
        }
        path = path.replace(/[?#].*$/, "")
        if (path.length > 1) path = path.replace(/\/+$/, "")
        if (host && !HOST.test(host)) invalid("oldHost: A host name")
        if (!PLAIN.test(path) || path.length > 1000) invalid("oldPath: A path starting with /")
        return {oldHost: host || null, oldPath: path}
    }
    /* The site's own host names (not a preview host's). */
    const siteHosts = siteId =>
        Array.from(
            find(S + "PublicSiteHost", {siteId})
                .limit(100)
                .list()
        )
            .filter(host => !publicApps().isPreviewHost(host))
            .map(host => text(host.hostname).toLowerCase())
    /* A target: a path of this site, or an https address of one of its hosts; never another site's. */
    function siteTarget(siteId, value) {
        const target = text(value).trim()
        const pathOf = whole => whole.replace(/[?#].*$/, "")
        const local = PLAIN.test(target) && !target.startsWith("//") && target.length <= 1000
        const whole = local || target.includes("'") ? null : addressOf(target)
        const ownHost = !!whole && /^(\/|$)/.test(whole.tail) && siteHosts(siteId).includes(whole.authority)
        const path = local ? pathOf(target) : ownHost ? pathOf(whole.tail || "/") : null
        // a browser reads %2e as the dot
        if (path == null || path.split("/").some(segment => /^(?:\.|%2e){1,2}$/i.test(segment)))
            invalid("targetInvalid[targetPath]: A redirect leads to a path of this site or an https address of one of its hosts")
        // not to the host's own paths (the framework's screens, git, /ci/runner...), which are no page of the site
        if (publicApps().pagePathReserved(path))
            invalid("targetInvalid[targetPath]: A redirect leads to a page of the site, not to the server's own paths")
        return target
    }
    function redirectView(row) {
        return {
            redirectId: row.smithyRedirectId,
            oldHost: row.oldHost || null,
            oldPath: row.oldPath,
            targetPath: row.targetPath,
            source: SOURCE_CODES[row.sourceEnumId] || "manual",
            note: row.comments || null
        }
    }
    const redirectAt = (siteId, oldHost, oldPath) =>
        Array.from(
            find(M + "SmithyRedirect", {siteId, oldPath})
                .limit(20)
                .list()
        ).find(row => (row.oldHost || null) === (oldHost || null)) || null
    methods.findRedirects = p => {
        siteOwner(p.siteId, false)
        if (given(p.source) && !SOURCES[p.source]) invalid("source: One of " + Object.keys(SOURCES).join(", "))
        const pg = page(p, "smithyRedirects:" + JSON.stringify([p.siteId, p.query || null, p.source || null]))
        let query = find(M + "SmithyRedirect", {siteId: p.siteId})
        if (given(p.source)) query = query.condition("sourceEnumId", SOURCES[p.source])
        if (given(p.query))
            query = query.condition(kit.contains(p.query, "oldHost", "oldPath", "targetPath"))
        const found = Array.from(
            query
                .orderBy("oldHost,oldPath")
                .offset(pg.offset)
                .limit(pg.limit + 1)
                .list()
        )
        return {
            redirectList: found.slice(0, pg.limit).map(redirectView),
            nextCursor: found.length > pg.limit ? pg.next(pg.offset + pg.limit) : null
        }
    }
    /* Why an old path cannot be redirected, or null: the host's own paths (PublicApps.pagePathReserved, so
       /.well-known/security.txt may be, /ci/runner may not), the root of an app the site mounts, and a path under the
       Smithy mount whose first name a live group or account holds (its repositories with it). Such a path is answered
       before a redirect is looked up, so a row there would only shadow it later. */
    function oldPathTaken(siteId, oldHost, oldPath) {
        // the root of a host the site replaces may lead somewhere; the site's own home is its home
        if (oldPath === "/") return oldHost ? null : "nameTaken[oldPath]: The site's home is not redirected"
        if (publicApps().pagePathReserved(oldPath)) return "nameInvalid[oldPath]: That path is the server's own"
        const lower = oldPath.toLowerCase()
        for (const row of Array.from(
            find(S + "PublicSiteApp", {siteId})
                .condition(ec.entity.conditionFactory.makeCondition("disabled", "not-equals", "Y", true))
                .limit(50)
                .list()
        ))
            if (row.pathPrefix && row.pathPrefix !== "/" && text(row.pathPrefix).toLowerCase() === lower)
                return "nameTaken[oldPath]: An app of the site is mounted at that path"
        const smithy = publicApps().mount(siteId, "smithy")
        if (smithy && (smithy.base === "" || lower.startsWith(smithy.base.toLowerCase() + "/"))) {
            // the names before a /-/ part: a group's or an account's page is its exact path, a repository's is all below it
            const all = lower.slice(smithy.base.length).split("/").filter(Boolean)
            const names = all.indexOf("-") >= 0 ? all.slice(0, all.indexOf("-")) : all
            const whole = names.join("/")
            const takenBy = "nameTaken[oldPath]: A group, a repository or an account of the site has that path"
            if (names.length === 1 && core.nameHeld(siteId, names[0], true)) return takenBy
            if (
                names.length > 1 &&
                find(M + "SmithyGroup", {siteId, groupPath: whole})
                    .condition("statusId", "not-equals", "SmgRefused")
                    .count() > 0
            )
                return takenBy
            for (let length = Math.min(names.length, 9); length > 1; length--)
                if (one(M + "SmithyRepository", {siteId, repositoryPath: names.slice(0, length).join("/")})) return takenBy
        }
        return null
    }
    /* A target as the site's hosts are asked for it: an https address of one of the site's own hosts as its path, without
       a query or a trailing slash; another host's address (a host the site replaces) as it is. */
    function normalTarget(siteId, target) {
        const whole = addressOf(target)
        if (whole && !siteHosts(siteId).includes(whole.authority)) return target
        let path = (whole ? whole.tail || "/" : target).replace(/[?#].*$/, "")
        if (path.length > 1) path = path.replace(/\/+$/, "")
        return path || "/"
    }
    /* Whether a redirect of an old path (on the site's own hosts) to a target leads back to it: the target is the old path,
       or the redirects the target is the old path of lead there within a few steps. Paths compare as resolveRedirect
       matches them, without case. exceptId: the redirect being changed. */
    function loops(siteId, oldPath, target, exceptId) {
        const own = new Set(siteHosts(siteId))
        const key = path => text(path).toLowerCase()
        const start = key(oldPath)
        let current = key(target)
        for (let step = 0; step < 8; step++) {
            if (current === start) return true
            if (!current.startsWith("/")) return false
            const next = Array.from(
                find(M + "SmithyRedirect", {siteId})
                    .condition(cf().makeCondition("oldPath", "equals", current).ignoreCase())
                    .limit(20)
                    .list()
            ).find(
                row =>
                    row.smithyRedirectId !== exceptId &&
                    key(row.oldPath) === current &&
                    (!row.oldHost || own.has(key(row.oldHost)))
            )
            if (!next) return false
            current = key(normalTarget(siteId, next.targetPath))
        }
        return true
    }
    /* Writes one redirect: a new one, or the one at the same old address (replace) or of redirectId (an edit). */
    function putRedirect(siteId, partyId, fields, existing, replace) {
        const {oldHost, oldPath} = oldAddress(fields.oldHost, fields.oldPath)
        const taken = oldPathTaken(siteId, oldHost, oldPath)
        if (taken) invalid(taken)
        const ownOld = !oldHost || siteHosts(siteId).includes(oldHost)
        // a target on the site's own hosts is kept as its path; from a host the site replaces it keeps its host
        const checked = siteTarget(siteId, fields.targetPath)
        const targetPath = ownOld ? normalTarget(siteId, checked) : checked
        if (ownOld && loops(siteId, oldPath, targetPath, existing?.smithyRedirectId || null))
            invalid("targetInvalid[targetPath]: A redirect does not lead back to its own old path")
        // an old path of the site's own hosts is in one of the two redirect tables at most, so neither shadows the
        // other (R:B2-11)
        const sitePages = ec.resource.script("component://mr-mantle/service/mantle/public/SitePages.js")
        if (ownOld && sitePages.shopRedirectHolds(siteId, oldPath))
            invalid("nameTaken[oldPath]: The site's Shop redirects that old path")
        const holder = redirectAt(siteId, oldHost, oldPath)
        if (holder && holder.smithyRedirectId !== existing?.smithyRedirectId) {
            if (!replace) invalid("nameTaken[oldPath]: The table has that old path")
            existing = holder
        }
        const values = {
            oldHost,
            oldPath,
            targetPath,
            comments: given(fields.note) ? text(fields.note).slice(0, 255) : existing?.comments || null
        }
        if (fields.sourceEnumId) values.sourceEnumId = fields.sourceEnumId
        if (existing) {
            update(existing, values)
            return {redirectId: existing.smithyRedirectId, created: false}
        }
        const redirectId = ec.entity.sequencedIdPrimary(M + "SmithyRedirect", 0, 50)
        create(M + "SmithyRedirect", {
            sourceEnumId: "SrsManual",
            ...values,
            smithyRedirectId: redirectId,
            siteId,
            createdByPartyId: partyId,
            createdDate: now()
        })
        return {redirectId, created: true}
    }
    // the GitHub import's old path (SmithyImport.js finish) is written by the same rules
    kit.putRedirect = putRedirect
    methods.storeRedirect = p => {
        siteOwner(p.siteId, true)
        const partyId = me()
        // one writer of the table at a time, so an old path is not taken twice
        one(S + "PublicSite", {siteId: p.siteId}, true)
        if (given(p.redirectId)) {
            const existing = one(M + "SmithyRedirect", {smithyRedirectId: text(p.redirectId)})
            if (!existing || existing.siteId !== p.siteId) missing()
            return {
                redirectId: putRedirect(p.siteId, partyId, {...redirectView(existing), ...definedOf(p)}, existing, false)
                    .redirectId
            }
        }
        return receipt(p, "smithy.storeRedirect", () => ({redirectId: putRedirect(p.siteId, partyId, p, null, false).redirectId}))
    }
    const definedOf = p =>
        Object.fromEntries(
            ["oldHost", "oldPath", "targetPath", "note"].filter(name => p[name] !== undefined).map(name => [name, p[name]])
        )
    methods.deleteRedirect = p => {
        siteOwner(p.siteId, true)
        const existing = given(p.redirectId) ? one(M + "SmithyRedirect", {smithyRedirectId: text(p.redirectId)}) : null
        if (!existing || existing.siteId !== p.siteId) missing()
        existing.delete()
        return {deleted: true}
    }
    /* One line of CSV: its fields, quoted ones with "" for a quote. */
    function csvFields(line) {
        const fields = []
        let field = ""
        let quoted = false
        for (let at = 0; at < line.length; at++) {
            const c = line[at]
            if (quoted) {
                if (c === '"' && line[at + 1] === '"') {
                    field += '"'
                    at++
                } else if (c === '"') quoted = false
                else field += c
            } else if (c === '"') quoted = true
            else if (c === ",") {
                fields.push(field)
                field = ""
            } else field += c
        }
        fields.push(field)
        return fields.map(value => value.trim())
    }
    methods.importRedirects = p => {
        siteOwner(p.siteId, true)
        const partyId = me()
        if (given(p.source) && !SOURCES[p.source]) invalid("source: One of " + Object.keys(SOURCES).join(", "))
        const sourceEnumId = SOURCES[p.source || "manual"]
        const lines = text(p.csv)
            .split(/\r?\n/)
            .map(line => line.trim())
        if (lines.length > IMPORT_LINES) invalid("csv: At most " + IMPORT_LINES + " lines")
        one(S + "PublicSite", {siteId: p.siteId}, true)
        let created = 0
        let updated = 0
        const failedList = []
        lines.forEach((line, index) => {
            if (!line || line.startsWith("#")) return
            const [old, targetPath, note] = csvFields(line)
            // a first line that names no path or address is a header
            if (index === 0 && !/^(\/|https?:\/\/)/i.test(old)) return
            ec.message.pushErrors()
            try {
                const out = putRedirect(p.siteId, partyId, {oldPath: old, targetPath, note, sourceEnumId}, null, true)
                if (out.created) created++
                else updated++
            } catch (error) {
                failedList.push({line: index + 1, message: text(error?.message || error).slice(0, 200)})
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
            }
        })
        return {created, updated, failedList: failedList.slice(0, 200)}
    }
    /* resolve#Redirect: the target of an old path for the request's host, then for the site's own hosts; the path as it
       came, then without a trailing slash, then in lower case. */
    function resolveRedirect(p) {
        if (!p.siteId || !p.path) return null
        const host = text(p.host).trim().toLowerCase().replace(/:\d+$/, "") || null
        const raw = text(p.path).replace(/[?#].*$/, "")
        const paths = [
            ...new Set([
                raw,
                raw.length > 1 ? raw.replace(/\/+$/, "") : raw,
                raw.toLowerCase(),
                raw.replace(/\/+$/, "").toLowerCase()
            ])
        ]
        for (const path of paths) {
            if (!path) continue
            const rows = Array.from(
                find(M + "SmithyRedirect", {siteId: p.siteId, oldPath: path})
                    .limit(20)
                    .list()
            )
            const found = (host && rows.find(row => row.oldHost === host)) || rows.find(row => !row.oldHost)
            if (found) return targetViewable(p.siteId, found.targetPath) ? {targetPath: found.targetPath, status: 301} : null
        }
        return githubRedirect(p.siteId, raw)
    }
    /* Whether a redirect's target is there for the caller: one into a repository or a group under the Smithy mount (the
       names before its /-/ part, or all of them), by its path or by an address of one of the site's own hosts, only for
       who may view it, so a redirect tells no private or hidden repository's or group's path; any other target is. */
    function targetViewable(siteId, targetPath) {
        const target = normalTarget(siteId, text(targetPath)).toLowerCase()
        const smithy = target.startsWith("/") ? publicApps().mount(siteId, "smithy") : null
        if (!smithy) return true
        const base = text(smithy.base).toLowerCase()
        if (base && !target.startsWith(base + "/")) return true
        const all = target.slice(base.length).split("/").filter(Boolean)
        const names = all.indexOf("-") >= 0 ? all.slice(0, all.indexOf("-")) : all
        if (names.length > 1) names.push(names.pop().replace(/\.git$/, ""))
        const a = core.actor()
        const ofSite = row => (row && row.siteId === siteId ? row : null)
        // the longest path that names something: a repository (two names or more), else a group, where it is now or was
        // before a rename (a renamed private or hidden one is not told either)
        for (let length = Math.min(names.length, 9); length >= 1; length--) {
            const path = names.slice(0, length).join("/")
            if (length > 1) {
                const moved = one("moqui.resource.GitRepositoryPathRedirect", {oldPathKey: path})
                const repo =
                    one(M + "SmithyRepository", {siteId, repositoryPath: path}) ||
                    ofSite(moved && one(M + "SmithyRepository", {repositoryId: moved.repositoryId}))
                if (repo) return core.repositoryViewable(repo, a)
            }
            const renamed = one(M + "SmithyPathRedirect", {siteId, oldPath: path})
            const group =
                one(M + "SmithyGroup", {siteId, groupPath: path}) ||
                ofSite(renamed?.smithyGroupId && one(M + "SmithyGroup", {smithyGroupId: renamed.smithyGroupId}))
            // a group's page is its whole path: a further name is a repository that is not there
            if (group) return length === names.length && core.groupRights(group, a).canView
        }
        // two names or more that name nothing are no page of Smithy's; with Smithy at the root they may be another app's
        return !base || names.length < 2
    }
    /* A GitHub address of an imported repository whose owner/name is not its path here (the import's row of source
       github for /owner/name, whose target is the repository's page): its GitHub forms as the repository's sections. */
    function githubRedirect(siteId, raw) {
        const given = raw.split("/").filter(segment => segment !== "")
        if (given.length < 3) return null
        const oldPath = ("/" + given[0] + "/" + given[1]).toLowerCase()
        const row = Array.from(
            find(M + "SmithyRedirect", {siteId, oldPath, sourceEnumId: "SrsGithub"})
                .condition("oldHost", null)
                .limit(1)
                .list()
        )[0]
        const base = mountBase(siteId)
        const repositoryPath = row && text(row.targetPath).startsWith(base + "/") ? row.targetPath.slice(base.length + 1) : null
        const repo = repositoryPath ? one(M + "SmithyRepository", {siteId, repositoryPath}) : null
        // a repository the caller may not view is not there: no issue or merge request number of it is told
        if (!repo || !core.repositoryViewable(repo, core.actor())) return null
        const section = core.githubSection(repo, given.slice(2))
        return section ? {targetPath: base + "/" + repo.repositoryPath + "/-/" + section, status: 301} : null
    }
    methods.resolveRedirect = p => {
        core.site(p.siteId)
        if (!text(p.path).startsWith("/") || text(p.path).length > 2000) invalid("path: A path starting with /")
        const found = resolveRedirect(p)
        return {targetPath: found?.targetPath || null, status: found ? found.status : null}
    }

    // ===== a forum topic linked to a release (SmithyScope.linkCard) =====
    function releaseCard(link) {
        const release = one(WORK + "WorkEffort", {workEffortId: link.recordId})
        const ref = release
            ? Array.from(
                  find(WORK + "WorkEffortGitRef", {workEffortId: release.workEffortId, refType: "tag"}).conditionDate("linkedDate", "thruDate", null)
                      .limit(1)
                      .list()
              )[0]
            : null
        const repo = ref ? one(M + "SmithyRepository", {repositoryId: ref.repositoryId}) : null
        if (!repo || !isPublished(release) || !core.repositoryViewable(repo, core.actor())) return null
        const tag = tagOfLink(ref)
        return {
            title: repo.repositoryPath + " " + (release.description || tag),
            path: repoPath(repo, "/-/releases/" + encodePath(tag))
        }
    }

    return {readComponent, resolveRedirect, releaseCard, removeAssetFiles, componentAt, parseComponent}
}
