// Smithy's table of old paths (mr-pass plan/design-smithy.md §13.6, DG7; SmithySite.js): a site's owners keep it and nobody
// else; a target is a path of the site or an https address of one of its hosts, never another site's; an old address of
// another host keeps its host; an old path the Shop's table has is refused; a CSV of a site's move imports line by
// line, twice safely; resolve#Redirect, which PASS's resolver asks before Not Found, finds the target. Reads
// SmithyDocs's fixture. Regression suite: these are rules. Run: ./moq test mr-mantle --spec SmithyRedirects
const lib = ec.resource.script("component://mr-mantle/test/smithy/SmithySpecLib.js")
const op = (username, operation, input) => lib.op(username, lib.SITE7, operation, input)
const resolve = (host, path) =>
    lib.run("mantle.smithy.SmithySiteServices.resolve#Redirect", {siteId: lib.SITE7, host, path}).targetPath || null

spec({
    dependsOn: ["SmithyDocs"],
    setupSpec() {
        login(lib.OPERATOR)
    }
})

feature("a site owner keeps the table; a target off the site is refused", {
    when() {
        const store = (username, input, key) => op(username, "storeRedirect", {operationId: "sst-redirect-" + key, ...input})
        return {
            byMaintainer: store("SST_MAINT", {oldPath: "/m/docs/old", targetPath: "/code/sstgroup/site/-/docs"}, "1"),
            offSite: store("SST_OWNER", {oldPath: "/m/docs/old", targetPath: "https://elsewhere.test/docs"}, "2"),
            relative: store("SST_OWNER", {oldPath: "/m/docs/old", targetPath: "//elsewhere.test/docs"}, "3"),
            stored: store("SST_OWNER", {oldPath: "/m/docs/old/", targetPath: "/code/sstgroup/site/-/docs"}, "4"),
            taken: store("SST_OWNER", {oldPath: "/m/docs/old", targetPath: "/code"}, "5"),
            ownHost: store(
                "SST_OWNER",
                {oldPath: "https://forum.old.test/t/hello/12", targetPath: "https://" + lib.SITE7_HOST + "/forum"},
                "6"
            ),
            // what the site answers before a redirect is looked up is not redirected: a live repository's path, the
            // server's own paths; a site's /.well-known/security.txt may be
            repository: store("SST_OWNER", {oldPath: "/code/sstgroup/site/-/docs/old", targetPath: "/forum"}, "7"),
            runner: store("SST_OWNER", {oldPath: "/ci/runner/old", targetPath: "/forum"}, "8"),
            toServer: store("SST_OWNER", {oldPath: "/m/old-git", targetPath: "/git/sstgroup/site.git"}, "9"),
            securityTxt: store("SST_OWNER", {oldPath: "/.well-known/security.txt", targetPath: "/forum"}, "10"),
            listed: op("SST_OWNER", "findRedirects", {query: "docs"}),
            stranger: op("SST_STRANGER", "findRedirects", {}).reason
        }
    },
    then({byMaintainer, offSite, relative, stored, taken, ownHost, repository, runner, toServer, securityTxt, listed, stranger}) {
        byMaintainer.reason == "accessDenied"
        offSite.reason == "targetInvalid"
        relative.reason == "targetInvalid"
        stored.redirectId != null
        taken.reason == "nameTaken"
        ownHost.redirectId != null
        repository.reason == "nameTaken"
        runner.reason == "nameInvalid"
        toServer.reason == "targetInvalid"
        securityTxt.redirectId != null
        listed.redirectList.map(row => row.oldPath + ">" + row.targetPath + ":" + row.source).join() ==
            "/m/docs/old>/code/sstgroup/site/-/docs:manual"
        stranger == "accessDenied"
    }
})

feature("a CSV of a site's move imports each line on its own; resolve finds the target for the host and the path", {
    when() {
        const csv =
            "old,new,note\n/m/info/License,/code/sstgroup/site/-/docs/main/LICENSE.md,the license\nhttps://forum.old.test/c/general,/forum,\n/bad,https://elsewhere.test/,\n"
        const first = op("SST_OWNER", "importRedirects", {csv, source: "site"})
        const again = op("SST_OWNER", "importRedirects", {csv, source: "site"})
        return {
            first,
            again,
            own: resolve(lib.SITE7_HOST, "/m/info/License/"),
            lower: resolve(lib.SITE7_HOST, "/M/DOCS/OLD"),
            otherHost: resolve("forum.old.test", "/c/general"),
            notThatHost: resolve(lib.SITE7_HOST, "/c/general"),
            none: resolve(lib.SITE7_HOST, "/nothing/here")
        }
    },
    then({first, again, own, lower, otherHost, notThatHost, none}) {
        first.created == 2
        first.failedList.map(row => row.line).join() == "4"
        again.created == 0
        again.updated == 2
        own == "/code/sstgroup/site/-/docs/main/LICENSE.md"
        lower == "/code/sstgroup/site/-/docs"
        otherHost == "/forum"
        notThatHost == null
        none == null
    }
})

feature("a redirect into a repository, by its path or its address, is told to who may view the repository", {
    when() {
        const store = (key, repository) =>
            op("SST_OWNER", "storeRedirect", {
                oldPath: "https://forum.old.test/source/" + key,
                targetPath: "https://" + lib.SITE7_HOST + "/code/sstgroup/" + repository,
                operationId: "sst-view-" + key
            })
        store("site", "Site")
        store("secret", "secret")
        store("none", "no-such-repository")
        const at = (username, key) =>
            lib.service(username, "mantle.smithy.SmithySiteServices.resolve#Redirect", {
                siteId: lib.SITE7,
                host: "forum.old.test",
                path: "/source/" + key
            }).targetPath || null
        return {
            open: at(null, "site"),
            maintainer: at("SST_MAINT", "secret"),
            visitor: at(null, "secret"),
            none: at(null, "none")
        }
    },
    then({open, maintainer, visitor, none}) {
        open == "https://" + lib.SITE7_HOST + "/code/sstgroup/Site"
        maintainer == "https://" + lib.SITE7_HOST + "/code/sstgroup/secret"
        visitor == null
        none == null
    }
})

feature("an old path the site's Shop redirects, now or later, is refused in any case; a withdrawn one is not (R:B2-11)", {
    when() {
        const shop = (key, oldPath, state) =>
            lib.make("mantle.public.PublicSiteRedirect", {
                publicSiteRedirectId: "SST_SHOP_" + key,
                siteId: lib.SITE7,
                oldPath,
                destinationTypeEnumId: "SdtPath",
                destinationValue: "/forum",
                publicationStateEnumId: state
            })
        shop("LIVE", "/m/shop/old", "SpsActive")
        shop("GONE", "/m/shop/gone", "SpsWithdrawn")
        const store = (oldPath, key) =>
            op("SST_OWNER", "storeRedirect", {oldPath, targetPath: "/forum", operationId: "sst-shop-" + key})
        return {taken: store("/M/Shop/Old", "1"), withdrawn: store("/m/shop/gone", "2")}
    },
    then({taken, withdrawn}) {
        taken.reason == "nameTaken"
        withdrawn.redirectId != null
    }
})

feature("a target is kept as the site's path and is refused when it leads back to its own old path", {
    when() {
        const store = (input, key) => op("SST_OWNER", "storeRedirect", {operationId: "sst-loop-" + key, ...input})
        const first = store({oldPath: "/m/loop/a", targetPath: "https://" + lib.SITE7_HOST + "/m/loop/b/"}, "1")
        return {
            first,
            stored: lib.row("mantle.smithy.SmithyRedirect", {smithyRedirectId: first.redirectId}).targetPath,
            self: store({oldPath: "/m/loop/c", targetPath: "/M/Loop/C/"}, "2").reason,
            cycle: store({oldPath: "/m/loop/b", targetPath: "/m/LOOP/a"}, "3").reason,
            chain: store({oldPath: "/m/loop/b", targetPath: "/forum"}, "4").redirectId
        }
    },
    then({first, stored, self, cycle, chain}) {
        first.redirectId != null
        stored == "/m/loop/b"
        self == "targetInvalid"
        cycle == "targetInvalid"
        chain != null
    }
})
