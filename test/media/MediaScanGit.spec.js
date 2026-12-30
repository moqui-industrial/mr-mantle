// A scan of a source on a drive in git (service/mantle/media/MediaScan.js, MediaCatalog.js rootHas): that goes on after a break, while the repository is not there. Run:
// ./moq test mr-mantle --spec MediaScanGit
const {id, system, people, library, source, by, M} = ec.resource
    .script("component://mr-mantle/test/media/MediaFixture.js")
    .fixture({prefix: "MGS", call, login})
const S = "MediaLibraryServices."
const rows = (entityName, conditions) =>
    Array.from(
        ec.entity
            .find(M + entityName)
            .condition(conditions)
            .orderByKey()
            .list()
    )

spec({
    requires: ["git"],
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a scan that goes on after a break marks nothing missing in a repository that reads as one without files", {
    when() {
        const [full, empty] = ["mgs-photos", "mgs-empty"]
        const mediaSourceId = id("GIT")
        const rootOf = repositoryId => "git://" + repositoryId
        const goTo = repositoryId =>
            system(() =>
                call("update#moqui.resource.ResourceDrive", {driveId: id("GITDRIVE"), rootLocation: rootOf(repositoryId)})
            )
        system(() => {
            people()
            library("PHOTOS", {ownerUserId: id("BOB")})
            for (const repositoryId of [full, empty])
                call("create#moqui.resource.GitRepository", {repositoryId, repositoryKind: "db", description: "Photos"})
            const fileMap = {"photos/IMG_1.jpg": "one", "photos/IMG_2.jpg": "two", "photos/b/IMG_3.jpg": "three"}
            call("org.moqui.git.GitServices.commit#GitFiles", {repositoryId: full, message: "Photos", fileMap})
            const drive = {driveId: id("GITDRIVE"), driveName: "Photos in git", driveKindEnumId: "RdkShared"}
            call("create#moqui.resource.ResourceDrive", {...drive, rootLocation: rootOf(full), ownerUserId: id("BOB")})
            source("GIT", "PHOTOS", id("GITDRIVE"), {path: "photos", connectedByUserId: id("BOB"), scanEveryMinutes: 60})
        })
        const look = () => by("BOB", null, S + "scan#MediaSource", {mediaSourceId})
        const present = () => system(() => rows("MediaFile", {mediaSourceId, statusId: "MfilPresent"})).length
        const breakOff = () => {
            const {after} = ec.resource.walkChanges(rootOf(full) + "/photos", {limit: 1})
            const [row] = system(() => rows("MediaSource", {mediaSourceId}))
            system(() => row.setAll({scanCursor: after, scanSeenCount: 1, scannedVersionName: null}).update())
        }
        const first = look()
        breakOff()
        goTo(empty)
        const away = look()
        const kept = present()
        goTo(full)
        breakOff()
        const back = look()
        return {seen: first.seenCount, reason: away.reasonCode, kept, isDone: back.isDone, present: present()}
    },
    then({seen, reason, kept, isDone, present}) {
        seen == 3 && reason == "unavailable" && kept == 3
        isDone == true && present == 3
    }
})
