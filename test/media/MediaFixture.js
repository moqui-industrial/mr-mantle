// Two households with their people and libraries, for the specs of Media: Bob and Carol Jones and the child Sam live in Jones Household, Dan is a guest there, and
// Erin and Frank are of Smith Household. Made for one spec by its prefix and the spec's own call and login. CC0.
function fixture({prefix, call, login}) {
    const base = ec.resource
        .script("component://mr-mantle/test/party/HouseholdFixture.js")
        .fixture({prefix, artifact: "mantle.spec." + prefix, call, login})
    const {id, make, organization, person, member, allow, grant} = base
    const [HOME, OTHER] = [prefix + "_HOME", prefix + "_HOME2"]
    const [GROUP, OTHER_GROUP] = [HOME, OTHER].map(home => home + "_ALL")
    const M = "mantle.media."
    const digest = text => ec.resource.digestText(text)

    function people() {
        make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Media spec users"})
        grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
        for (const [home, group, name] of [
            [HOME, GROUP, "Jones Household"],
            [OTHER, OTHER_GROUP, "Smith Household"]
        ]) {
            organization(home, name, true)
            make("moqui.security.UserGroup", {userGroupId: group, groupTypeEnumId: "UgtHousehold"})
            make("mantle.party.HouseholdProfile", {organizationPartyId: home, audienceUserGroupId: group})
        }
        for (const [name, home, kind] of [
            ["BOB", HOME, "HmkMember"],
            ["CAROL", HOME, "HmkMember"],
            ["SAM", HOME, "HmkChild"],
            ["ERIN", OTHER, "HmkMember"],
            ["FRANK", OTHER, "HmkMember"]
        ]) {
            person(name, home, [home], [home + "_ALL"])
            member(name, home, kind)
        }
        person("DAN", "_NA_", [])
        member("DAN", HOME, "HmkGuest")
        allow("BOB", HOME, "MEDIA_LIBRARY_ADD")
        allow("BOB", HOME, "MEDIA_SHARE_OUTSIDE")
    }
    const library = (name, values) =>
        make(M + "MediaLibrary", {mediaLibraryId: id(name), libraryName: name, mediaKindEnumId: "MlkPhotos", ...values})
    // Made by Bob. to: a person's name, or a group's id
    function share(target, to, permission = "View", more = {}) {
        login(id("BOB"))
        try {
            const whom = to.includes("_") ? {userGroupId: to} : {userId: id(to)}
            return make(M + "MediaShare", {...target, ...whom, permissionEnumId: "Msh" + permission, fromDate: 0, ...more})
                .mediaShareId
        } finally {
            login("john.doe")
        }
    }
    const item = (name, libraryName, values = {}) =>
        make(M + "MediaItem", {
            mediaItemId: id(name),
            mediaLibraryId: id(libraryName),
            itemTypeEnumId: "MitPhoto",
            title: name,
            ...values
        })
    const source = (name, libraryName, driveId, values = {}) =>
        make(M + "MediaSource", {
            mediaSourceId: id(name),
            mediaLibraryId: id(libraryName),
            driveId,
            statusId: "MsoActive",
            ...values
        })
    // an edition of an item with its one file, which has the item's name
    function file(name, sourceName, driveId, path, values = {}) {
        make(M + "MediaEdition", {mediaEditionId: id(name), mediaItemId: id(name), editionTypeEnumId: "MetOriginal"})
        make(M + "MediaFile", {
            mediaFileId: id(name),
            mediaEditionId: id(name),
            mediaSourceId: id(sourceName),
            driveId,
            path,
            pathHash: digest(path),
            folderHash: digest(path.split("/").slice(0, -1).join("/")),
            fileRoleEnumId: "MfrContent",
            statusId: "MfilPresent",
            contentType: "image/jpeg",
            ...values
        })
    }
    const libraryOf = name => ({mediaLibraryId: id(name)})
    const itemOf = name => ({mediaItemId: id(name)})
    const collectionOf = name => ({mediaCollectionId: id(name)})
    // A service as the user in a household's request (undefined: a business's): its answer, or {error}
    const by = (name, home, service, parameters = {}) =>
        base.as(name, home, () => {
            try {
                const out = call("mantle.media." + service, parameters) || {}
                return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
            } catch (error) {
                return {error: String(error.message)}
            } finally {
                ec.message.clearErrors()
            }
        })
    return {...base, HOME, OTHER, GROUP, people, library, share, item, source, file, libraryOf, itemOf, collectionOf, by, M}
}
;({fixture})
