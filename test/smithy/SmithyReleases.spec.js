// Smithy's releases (mr-pass plan/design-smithy.md §13.3, DG7; SmithySite.js): a release is Mantle's release of the
// repository's project linked to a tag; a Maintainer makes it, a draft is Not Found to everyone else, and the notes are
// cleaned; publishing it copies the artifact of the tag's successful pipeline run as an asset with its size and SHA-256;
// an asset downloads for who views the release and is Not Found to a stranger once the repository is private. A spec
// cannot play the runner, so the tag's run is written as the engine keeps one, its artifact's content a stored file whose
// blob id is its SHA-256. Reads SmithyDocs's fixture. Regression suite: these are rules. Run:
// ./moq test mr-mantle --spec SmithyReleases
const lib = ec.resource.script("component://mr-mantle/test/smithy/SmithySpecLib.js")
const ids = {}
const op = (username, operation, input) => lib.op(username, lib.SITE7, operation, {repositoryId: ids.repositoryId, ...input})
// a user's own content-root preference, which moves no file (SEC-PFS-82), and the content root setting
const MOVED = "runtime://tmp/sst-content-root-moved"
const SET_ROOT = "dbresource://spec-smithy-content-root"
const ROOT = String(ec.factory.getConfValue("mantle@content-root") || "dbresource://mantle/content").replace(/\/+$/, "")
// over the 64 KiB a stored file keeps in its row, so its content is a blob
const ARTIFACT_TEXT = "the release's archive, as a runner uploaded it\n".repeat(2000)

spec({
    dependsOn: ["SmithyDocs"],
    requires: ["git"],
    setupSpec() {
        login(lib.OPERATOR)
        Object.assign(ids, lib.siteIds())
        const tag = Array.from(
            lib.run("org.moqui.git.GitServices.get#GitRefs", {repositoryId: ids.repositoryId, refType: "tag"}).refList
        ).find(ref => ref.shortName === "v1.2.0")
        // the tag's run as the engine keeps one, with an artifact whose content is a stored blob
        lib.privileged(() =>
            ec.resource.getLocationReference("dbresource://smithy-spec/sst-artifact.tar.gz").putText(ARTIFACT_TEXT)
        )
        const sha256 = ec.resource.digestText(ARTIFACT_TEXT, "sha256")
        const at = ec.user.nowTimestamp
        lib.make("moqui.resource.GitPipelineRun", {
            pipelineRunId: "SST_RUN",
            repositoryId: ids.repositoryId,
            runNum: 1,
            pipelineName: "release",
            event: "tag",
            refName: "refs/tags/v1.2.0",
            commitId: tag.commitId,
            trusted: "Y",
            statusId: "GciSuccess",
            createdDate: at,
            finishedDate: at
        })
        lib.make("moqui.resource.GitJobRun", {
            gitJobRunId: "SST_JOB",
            pipelineRunId: "SST_RUN",
            repositoryId: ids.repositoryId,
            jobName: "build",
            attempt: 1,
            statusId: "GciSuccess",
            queuedDate: at,
            finishedDate: at
        })
        lib.make("moqui.resource.GitRunArtifact", {
            gitRunArtifactId: "SST_ARTIFACT",
            gitJobRunId: "SST_JOB",
            pipelineRunId: "SST_RUN",
            repositoryId: ids.repositoryId,
            artifactKind: "artifact",
            name: "dist",
            blobId: sha256,
            sizeBytes: ARTIFACT_TEXT.length,
            contentHash: sha256,
            createdDate: at
        })
        ids.sha256 = sha256
    }
})

feature("a Maintainer makes a tag's release; a draft is the Maintainer's; publishing takes the tag's run artifact", {
    when() {
        // SEC-PFS-82: the notes are written under the mantle@content-root setting, not the Maintainer's own preference
        lib.as("SST_MAINT", () => ec.user.setPreference("mantle.content.root", MOVED))
        let draft
        try {
            draft = op("SST_MAINT", "storeRelease", {
                tag: "v1.2.0",
                name: "Spring",
                notes: "# Notes\n\nFixed the widget.<script>alert(3)</script>",
                published: false,
                operationId: "sst-release-1"
            })
        } finally {
            lib.as("SST_MAINT", () => ec.user.setPreference("mantle.content.root", null))
        }
        const draftRead = {
            stranger: op(null, "getRelease", {tag: "v1.2.0"}).kind,
            maintainer: op("SST_MAINT", "getRelease", {tag: "v1.2.0"})
        }
        const byStranger = op("SST_STRANGER", "storeRelease", {tag: "v1.2.0", published: true, expectedRevision: draft.revision})
        const noTag = op("SST_MAINT", "storeRelease", {tag: "v9.9.9", operationId: "sst-release-2"})
        const published = op("SST_MAINT", "storeRelease", {tag: "v1.2.0", published: true, expectedRevision: draft.revision})
        const stale = op("SST_MAINT", "storeRelease", {tag: "v1.2.0", name: "Again", expectedRevision: draft.revision})
        return {
            draft,
            draftRead,
            byStranger,
            noTag,
            published,
            stale,
            read: op(null, "getRelease", {tag: "v1.2.0"}),
            listed: lib.op(null, lib.SITE7, "findReleases", {groupId: ids.groupId}),
            release: lib.row("mantle.smithy.SmithyReleaseTag", {repositoryId: ids.repositoryId, refName: "refs/tags/v1.2.0"}),
            moved: lib.privileged(() => ec.resource.getLocationReference(MOVED).getExists())
        }
    },
    then({draft, draftRead, byStranger, noTag, published, stale, read, listed, release, moved}) {
        draft.tag == "v1.2.0"
        draft.revision == 1
        draftRead.stranger == "NotFound"
        draftRead.maintainer.release.published == false
        draftRead.maintainer.capabilities.canEdit == true
        byStranger.reason == "accessDenied"
        noTag.kind == "Unprocessable"
        published.revision == 2
        stale.reason == "staleRevision"
        // Mantle's release of the repository's project, named as the tag's version
        release.workEffortTypeEnumId == "WetRelease"
        release.workEffortName == "1.2.0"
        read.release.published == true
        read.release.name == "Spring"
        read.release.notesHtml.includes("Fixed the widget.")
        !read.release.notesHtml.includes("<script")
        read.release.assetList.map(asset => asset.name + ":" + asset.sizeBytes + ":" + asset.sha256).join() ==
            "dist.tar.gz:" + ARTIFACT_TEXT.length + ":" + ids.sha256
        read.release.assetList[0].path != null
        read.archiveList.map(archive => archive.path).join() ==
            "/code/sstgroup/site/-/archive/v1.2.0.zip,/code/sstgroup/site/-/archive/v1.2.0.tar.gz"
        read.component.name == "sst-site"
        listed.releaseList.map(row => row.repositoryPath + "@" + row.tag).join() == "sstgroup/site@v1.2.0"
        lib.privileged(() =>
            Array.from(
                ec.entity
                    .find("mantle.work.effort.WorkEffortContent")
                    .condition("workEffortId", release.workEffortId)
                    .condition("contentTypeEnumId", "WectReleaseNotes")
                    .list()
            ).map(row => row.contentLocation)
        ).join() == ROOT + "/work/" + release.workEffortId + "/release-notes.md"
        !moved
    }
})

feature("an asset downloads for who views the release, and is Not Found to a stranger when the repository is private", {
    when() {
        const asset = lib.row("mantle.smithy.SmithyReleaseAsset", {repositoryId: ids.repositoryId, name: "dist.tar.gz"})
        const image = op("SST_MAINT", "addReleaseAsset", {
            tag: "v1.2.0",
            imageName: "registry.test/sst/site:1.2.0",
            operationId: "sst-asset-1"
        })
        const taken = op("SST_MAINT", "addReleaseAsset", {
            tag: "v1.2.0",
            name: "dist.tar.gz",
            imageName: "registry.test/x:1",
            operationId: "sst-asset-2"
        })
        const open = op(null, "downloadReleaseAsset", {assetId: asset.smithyReleaseAssetId})
        // as the PASS gRPC transport gets it: the run's artifact by its ci-artifact:// location
        const download = lib.as(null, () =>
            ec.resource.script("component://mr-mantle/script/PassAuthority.js").handle({
                siteId: lib.SITE7,
                operation: "downloadReleaseAsset",
                input: {repositoryId: ids.repositoryId, assetId: asset.smithyReleaseAssetId},
                sessionChecked: true
            })
        ).download
        lib.set("mantle.smithy.SmithyRepository", {repositoryId: ids.repositoryId}, {visibilityEnumId: "SmvPrivate"})
        let closed, maintainer
        try {
            closed = op("SST_STRANGER", "downloadReleaseAsset", {assetId: asset.smithyReleaseAssetId})
            maintainer = op("SST_MAINT", "downloadReleaseAsset", {assetId: asset.smithyReleaseAssetId})
        } finally {
            lib.set("mantle.smithy.SmithyRepository", {repositoryId: ids.repositoryId}, {visibilityEnumId: "SmvPublic"})
        }
        return {
            asset,
            image,
            taken,
            open,
            download,
            closed,
            maintainer,
            artifact: lib.row("moqui.resource.GitRunArtifact", {gitRunArtifactId: "SST_ARTIFACT"}),
            imageRow: lib.row("mantle.smithy.SmithyReleaseAsset", {repositoryId: ids.repositoryId, imageName: "registry.test/sst/site:1.2.0"})
        }
    },
    then({asset, image, taken, open, download, closed, maintainer, artifact, imageRow}) {
        // the answer and the download's parameter keep assetId; the row is keyed by smithyReleaseAssetId (K3)
        image.assetId == imageRow?.smithyReleaseAssetId
        // the asset names the run's artifact, not a copy, and the artifact is kept past its expiry while it does
        asset.contentLocation == null
        asset.gitRunArtifactId == "SST_ARTIFACT"
        asset.pipelineRunId == "SST_RUN"
        asset.contentHash == ids.sha256
        artifact.keep == "Y"
        image.assetId != null
        taken.reason == "nameTaken"
        open.file.filename == "dist.tar.gz"
        open.sha256 == ids.sha256
        download.location == "ci-artifact://SST_ARTIFACT/dist.tar.gz"
        download.disposition == "attachment"
        closed.kind == "NotFound"
        maintainer.file.filename == "dist.tar.gz"
    }
})

feature("notes keep the site's rules, an artifact of another commit is not a release's, and a private repository's release is not announced to a wider category", {
    when() {
        const revision = () => op("SST_MAINT", "getRelease", {tag: "v1.2.0"}).release.revision
        lib.make("mantle.forum.ForumRule", {
            forumRuleId: "SST_CENSOR",
            siteId: lib.SITE7,
            ruleTypeEnumId: "FrtWord",
            pattern: "frobnicate",
            actionEnumId: "FraCensor",
            disabled: "N",
            priority: 1
        })
        let censored, source, strangersSource
        try {
            op("SST_MAINT", "storeRelease", {tag: "v1.2.0", notes: "We frobnicate less now.", expectedRevision: revision()})
            const read = op(null, "getRelease", {tag: "v1.2.0"})
            censored = read.release.notesHtml
            strangersSource = read.notes
            // the edit form's Markdown, as the rules left it, is a Maintainer's
            source = op("SST_MAINT", "getRelease", {tag: "v1.2.0"}).notes
        } finally {
            lib.set("mantle.forum.ForumRule", {forumRuleId: "SST_CENSOR"}, {disabled: "Y"})
        }
        // a successful run of another commit, with an artifact
        const at = ec.user.nowTimestamp
        lib.make("moqui.resource.GitPipelineRun", {
            pipelineRunId: "SST_RUN_OLD",
            repositoryId: ids.repositoryId,
            runNum: 2,
            pipelineName: "release",
            event: "tag",
            refName: "refs/tags/v1.2.0",
            commitId: "c".repeat(40),
            trusted: "Y",
            statusId: "GciSuccess",
            createdDate: at,
            finishedDate: at
        })
        lib.make("moqui.resource.GitJobRun", {
            gitJobRunId: "SST_JOB_OLD",
            pipelineRunId: "SST_RUN_OLD",
            repositoryId: ids.repositoryId,
            jobName: "build",
            attempt: 1,
            statusId: "GciSuccess"
        })
        lib.make("moqui.resource.GitRunArtifact", {
            gitRunArtifactId: "SST_ARTIFACT_OLD",
            gitJobRunId: "SST_JOB_OLD",
            pipelineRunId: "SST_RUN_OLD",
            repositoryId: ids.repositoryId,
            artifactKind: "artifact",
            name: "old",
            blobId: ids.sha256,
            sizeBytes: ARTIFACT_TEXT.length,
            contentHash: ids.sha256,
            createdDate: at
        })
        const otherCommit = op("SST_MAINT", "addReleaseAsset", {tag: "v1.2.0", artifactId: "SST_ARTIFACT_OLD", operationId: "sst-asset-old"})
        // the group's news is a public category; the repository is private
        lib.set("mantle.smithy.SmithyGroup", {smithyGroupId: ids.groupId}, {newsContactListId: ids.newsId})
        lib.set("mantle.smithy.SmithyRepository", {repositoryId: ids.repositoryId}, {visibilityEnumId: "SmvPrivate"})
        let announced
        try {
            announced = op("SST_MAINT", "storeRelease", {tag: "v1.2.0", announce: true, expectedRevision: revision()})
        } finally {
            lib.set("mantle.smithy.SmithyRepository", {repositoryId: ids.repositoryId}, {visibilityEnumId: "SmvPublic"})
            lib.set("mantle.smithy.SmithyGroup", {smithyGroupId: ids.groupId}, {newsContactListId: null})
        }
        const marked = op("SST_MAINT", "storeRelease", {tag: "v1.2.0", name: "<b>Big</b>", expectedRevision: revision()})
        return {censored, source, strangersSource, marked, otherCommit, announced}
    },
    then({censored, source, strangersSource, marked, otherCommit, announced}) {
        source.includes("less now")
        !source.includes("frobnicate")
        strangersSource == null
        marked.reason == "nameInvalid"
        marked.message.startsWith("A release's name")
        censored.includes("less now")
        !censored.includes("frobnicate")
        otherCommit.kind == "Unprocessable"
        announced.reason == "notAvailable"
        announced.message.includes("more people")
    }
})

// SEC-PFS-82: a release file is written under the mantle@content-root setting; the Maintainer's own preference of the old
// key moves it nowhere
feature("a release file is kept under the content root setting, whatever the Maintainer's content-root preference says", {
    when() {
        const location = "runtime://tmp/sst-upload-" + ec.user.randomString(8)
        lib.privileged(() => ec.resource.getLocationReference(location).putText("Uploaded\n"))
        lib.make("mantle.forum.ForumAttachment", {
            forumAttachmentId: "SST_UP_FILE",
            siteId: lib.SITE7,
            purposeCode: "repositoryFile",
            ownerPartyId: "SST_MAINT",
            location,
            filename: "notes.txt",
            mimeType: "text/plain",
            byteSize: 9,
            statusId: "FasClean"
        })
        lib.as("SST_MAINT", () => ec.user.setPreference("mantle.content.root", MOVED))
        let added
        try {
            // the root set apart from its default, so the setting is seen to be read
            added = withConf("mantle@content-root", SET_ROOT, () =>
                op("SST_MAINT", "addReleaseAsset", {tag: "v1.2.0", attachmentId: "SST_UP_FILE", name: "notes-file.txt", operationId: "sst-asset-root"})
            )
        } finally {
            lib.as("SST_MAINT", () => ec.user.setPreference("mantle.content.root", null))
        }
        const asset = lib.row("mantle.smithy.SmithyReleaseAsset", {repositoryId: ids.repositoryId, name: "notes-file.txt"})
        return {added, asset, moved: lib.privileged(() => ec.resource.getLocationReference(MOVED).getExists())}
    },
    then({added, asset, moved}) {
        added.assetId != null
        asset.contentLocation == SET_ROOT + "/smithy/" + lib.SITE7 + "/release-assets/" + asset.smithyReleaseAssetId + "/notes-file.txt"
        lib.privileged(() => ec.resource.getLocationReference(asset.contentLocation).getText()) == "Uploaded\n"
        !moved
    }
})

feature("SEC-PFS-223: the release files of all the repositories of a group count against its one limit", {
    when() {
        const upload = (id, byteSize) => {
            const location = "runtime://tmp/sst-upload-" + ec.user.randomString(8)
            lib.privileged(() => ec.resource.getLocationReference(location).putText("u".repeat(byteSize)))
            lib.make("mantle.forum.ForumAttachment", {
                forumAttachmentId: id,
                siteId: lib.SITE7,
                purposeCode: "repositoryFile",
                ownerPartyId: "SST_MAINT",
                location,
                filename: id + ".txt",
                mimeType: "text/plain",
                byteSize,
                statusId: "FasClean"
            })
            return op("SST_MAINT", "addReleaseAsset", {tag: "v1.2.0", attachmentId: id, operationId: id})
        }
        const usage = () => lib.op(lib.OPERATOR, lib.SITE7, "getQuotaUsage", {groupId: ids.groupId})
        const before = usage().usage.releaseBytes
        // another repository of the group, with a release file of 1000 bytes
        const group = lib.row("mantle.smithy.SmithyGroup", {smithyGroupId: ids.groupId})
        lib.make("mantle.smithy.SmithyRepository", {
            repositoryId: "sst_other",
            siteId: lib.SITE7,
            smithyGroupId: ids.groupId,
            slug: "sst-other",
            repositoryPath: group.groupPath + "/sst-other",
            visibilityEnumId: "SmvPublic",
            revision: 1
        })
        lib.make("mantle.smithy.SmithyReleaseAsset", {
            smithyReleaseAssetId: "SST_OTHER_FILE",
            siteId: lib.SITE7,
            repositoryId: "sst_other",
            name: "other.bin",
            assetKindEnumId: "SakFile",
            sizeBytes: 1000
        })
        lib.set("mantle.smithy.SmithyGroup", {smithyGroupId: ids.groupId}, {maxLfsBytes: before + 1010})
        let fits, over, during
        try {
            fits = upload("SST_UP_FITS", 10)
            over = upload("SST_UP_OVER", 1)
            during = usage()
        } finally {
            lib.set("mantle.smithy.SmithyGroup", {smithyGroupId: ids.groupId}, {maxLfsBytes: group.maxLfsBytes})
            lib.privileged(() => {
                lib.row("mantle.smithy.SmithyReleaseAsset", {smithyReleaseAssetId: "SST_OTHER_FILE"}).delete()
                lib.row("mantle.smithy.SmithyRepository", {repositoryId: "sst_other"}).delete()
            })
        }
        return {before, fits, over, during}
    },
    then({before, fits, over, during}) {
        before > 0
        fits.sizeBytes == 10
        over.reason == "quotaExceeded"
        over.message.includes("all repositories of this group")
        during.usage.releaseBytes == before + 1010
        during.limits.releaseBytes == before + 1010
    }
})

feature("SEC-PFS-226: a deleted repository's release files go with it once the deletion stands, and a refused deletion keeps them", {
    when() {
        const {repositoryId} = lib.createRepository(lib.OPERATOR, {siteId: lib.SITE7, groupId: ids.groupId, slug: "sst-gone", visibility: "public"})
        lib.issuesOn(lib.SITE7, repositoryId)
        lib.commit(repositoryId, "Start", {"README.md": "# Gone\n"})
        lib.run("org.moqui.git.GitServices.create#GitRef", {repositoryId, refName: "v1", refType: "tag"})
        lib.settle(repositoryId)
        const location = "runtime://tmp/sst-upload-" + ec.user.randomString(8)
        lib.privileged(() => ec.resource.getLocationReference(location).putText("A file of the release"))
        lib.make("mantle.forum.ForumAttachment", {
            forumAttachmentId: "SST_UP_GONE",
            siteId: lib.SITE7,
            purposeCode: "repositoryFile",
            ownerPartyId: "SST_MAINT",
            location,
            filename: "gone.txt",
            mimeType: "text/plain",
            byteSize: 21,
            statusId: "FasClean"
        })
        op("SST_MAINT", "storeRelease", {repositoryId, tag: "v1", name: "First", published: true, operationId: "sst-gone-release"})
        const {assetId} = op("SST_MAINT", "addReleaseAsset", {repositoryId, tag: "v1", attachmentId: "SST_UP_GONE", operationId: "sst-gone-file"})
        const file = lib.row("mantle.smithy.SmithyReleaseAsset", {smithyReleaseAssetId: assetId}).contentLocation
        const kept = () => ({
            row: !!lib.row("mantle.smithy.SmithyReleaseAsset", {smithyReleaseAssetId: assetId}),
            file: lib.privileged(() => ec.resource.getLocationReference(file).getExists()),
            used: lib.op(lib.OPERATOR, lib.SITE7, "getQuotaUsage", {groupId: ids.groupId}).usage.releaseBytes
        })
        const remove = () =>
            lib.op(lib.OPERATOR, lib.SITE7, "deleteRepository", {
                repositoryId,
                confirmPath: "sstgroup/sst-gone",
                expectedRevision: Number(lib.row("mantle.smithy.SmithyRepository", {repositoryId}).revision)
            })
        const before = kept()
        // the git host refuses a repository that holds a drive, after Smithy's rows were taken out: they come back
        lib.make("moqui.resource.ResourceDrive", {driveId: "SST_DRIVE", driveName: "Held", repositoryId, rootLocation: "git://" + repositoryId + "/"})
        const refused = remove()
        const after = kept()
        lib.run("delete#moqui.resource.ResourceDrive", {driveId: "SST_DRIVE"})
        return {before, refused, after, deleted: remove(), gone: kept()}
    },
    then({before, refused, after, deleted, gone}) {
        before.row && before.file
        refused.kind == "Unprocessable" && refused.message.includes("drive")
        after == before
        deleted.deleted == true
        gone == {row: false, file: false, used: before.used - 21}
    }
})
