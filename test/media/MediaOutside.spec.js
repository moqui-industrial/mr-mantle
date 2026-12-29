// Somebody who is from outside now (ec.user.isOutsideAccount), with libraries of their own from before: they keep and empty them, and nothing new is stored in their
// files by Media, neither a new library nor what is moved into an old one. Bob's Shelf takes what staff add to it, Carol first.
// Run: ./moq test mr-mantle --spec MediaOutside
const prefix = "MOU"
const {id, system, as, make, people, share, by, M} = ec.resource
    .script("component://mr-mantle/test/media/MediaFixture.js")
    .fixture({prefix, call, login})
const [L, I] = ["MediaLibraryServices.", "MediaItemServices."]
const F = "org.moqui.resource.FileServices."
const code = answer => /\b([A-Z]+_[A-Z_]+):/.exec(answer.error || "")?.[1] || answer.error || null
const rows = (entityName, conditions) =>
    system(() => Array.from(ec.entity.find(entityName).condition(conditions).orderByKey().list()))
const {uncheckedCall} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const at = {}
const sourceOf = name => rows(M + "MediaSource", {mediaSourceId: at[name].mediaSourceId})[0]
// The item of a file that its owner wrote by Files
function add(who, name, path, text) {
    const {driveId, path: top} = sourceOf(name)
    const {rootLocation} = rows("moqui.resource.ResourceDrive", {driveId})[0]
    as(who, null, () => {
        ec.artifactExecution.disableAuthz()
        ec.resource.getLocationReference([rootLocation, top, path].join("/")).putText(text)
        uncheckedCall(F + "index#DriveFiles", {driveId, pathList: [top + "/" + path]})
    })
    const [file] = rows(M + "MediaFile", {driveId, path: top + "/" + path})
    return rows(M + "MediaEdition", {mediaEditionId: file.mediaEditionId})[0].mediaItemId
}
// Mantle gives a group for people from outside to customers' accounts alone, so its row is written without entity rules
function goesOutside(name) {
    system(() => {
        const wasOff = ec.artifactExecution.disableEntityEca()
        try {
            make("moqui.security.UserGroupMember", {userGroupId: id("OUTSIDE"), userId: id(name), fromDate: 0})
        } finally {
            if (!wasOff) ec.artifactExecution.enableEntityEca()
        }
    })
}
const move = (who, item, name) => {
    const out = by(who, null, I + "move#MediaItems", {mediaItemIdList: [item], mediaSourceId: at[name].mediaSourceId, keepOriginals: true})
    return code(out) || Number(out.movedCount)
}

spec({
    setupSpec() {
        system(() => {
            people()
            make("moqui.security.UserGroup", {userGroupId: id("OUTSIDE"), description: "Outside"})
            const wasOff = ec.artifactExecution.disableEntityEca()
            make("moqui.security.UserGroupPermission", {userGroupId: id("OUTSIDE"), userPermissionId: "EXTERNAL_USER", fromDate: 0})
            if (!wasOff) ec.artifactExecution.enableEntityEca()
        })
        for (const [who, name] of [
            ["BOB", "Photos"],
            ["BOB", "Shelf"],
            ["CAROL", "Hers"]
        ])
            at[name] = by(who, null, L + "create#MediaLibrary", {libraryName: name, storage: "folder", mediaKindEnumId: "MlkPhotos"})
        system(() => share({mediaLibraryId: at.Shelf.mediaLibraryId}, "CAROL", "Contribute"))
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("who is from outside now makes no library with files, and puts nothing into an old one of theirs", {
    when() {
        const [first, second] = ["one", "two"].map(name => add("BOB", "Photos", name + ".jpg", name))
        const [hers, more] = ["three", "four"].map(name => add("CAROL", "Hers", name + ".jpg", name))
        const libraries = () => rows(M + "MediaLibrary", {ownerUserId: id("BOB")}).length
        const files = () => rows(M + "MediaFile", {mediaSourceId: at.Shelf.mediaSourceId, statusId: "MfilPresent"}).map(row => row.path.split("/").pop())
        const before = [move("BOB", first, "Shelf"), libraries()]
        goesOutside("BOB")
        const made = by("BOB", null, L + "create#MediaLibrary", {libraryName: "New", storage: "folder"}).error
        const own = [move("BOB", second, "Shelf"), libraries()]
        const staff = move("CAROL", hers, "Shelf")
        goesOutside("CAROL")
        return {
            before, made, own, staff,
            outside: move("CAROL", more, "Shelf"),
            files: files().sort(),
            trashed: by("BOB", null, I + "trash#MediaOriginal", {mediaItemIdList: [second]}).error || null
        }
    },
    then({before, made, own, staff, outside, files, trashed}) {
        before == [1, 2]
        made.includes("Your account cannot keep files on this server.") == true
        own == ["SOURCE_READ_ONLY", 2]
        // staff they share it with add to it as before
        staff == 1
        outside == "SOURCE_READ_ONLY"
        files == ["one.jpg", "three.jpg"]
        trashed == null
    }
})
