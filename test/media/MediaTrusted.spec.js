// What the trust of a household opens in Media (MediaAccess.js takes, isTrustedBy, keptBy): the Jones household trusts Gran's, where Sam, a child with no Media at home, is a
// guest, as Gran is in theirs. Dan is a guest there whose household nobody trusts.
// Run: ./moq test mr-mantle --spec MediaTrusted
const prefix = "MPTR"
const {HOME, id, system, people, organization, person, member, allow, library, item, libraryOf, itemOf, by, M, make, share} =
    ec.resource.script("component://mr-mantle/test/media/MediaFixture.js").fixture({prefix, call, login})
const {rows} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const GRANS = id("GRANS")
const A = "MediaAccessServices."
const code = answer => /\b([A-Z]+_[A-Z_]+):/.exec(answer.error || "")?.[1] || answer.error || null
const sees = (who, name, home = HOME) => by(who, home, A + "get#MediaAccess", itemOf(name)).level
// what a find of theirs has, beside the grant of each
const finds = (who, home = HOME) => by(who, home, "MediaItemServices.get#MediaTimeline").itemCount
const gives = (who, target, whom, home = HOME) => code(by(who, home, A + "share#Media", {...target, userId: id(whom)}))
// a share as it was made before, by whom
function shared(who, target, whom) {
    login(id(who))
    try {
        make(M + "MediaShare", {
            ...target,
            userId: id(whom),
            permissionEnumId: "MshView",
            mayDownload: "N",
            showLocation: "N",
            fromDate: 0
        })
    } finally {
        login("john.doe")
    }
}
const isTrusted = on =>
    system(() => {
        const trust = {relationshipTypeEnumId: "PrtTrustedHousehold", fromPartyId: HOME, toPartyId: GRANS}
        if (on) return make("mantle.party.PartyRelationship", {...trust, fromDate: 0})
        for (const row of rows("mantle.party.PartyRelationship", trust))
            row.setAll({thruDate: new Date(Date.now() - 1000)}).update()
    })

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            people()
            organization(GRANS, "Rose Cottage", true)
            make("mantle.party.HouseholdProfile", {organizationPartyId: GRANS})
            person("GRAN", GRANS, [GRANS])
            member("GRAN", GRANS, "HmkMember")
            member("GRAN", HOME, "HmkGuest")
            member("SAM", GRANS, "HmkGuest")
            member("DAN", GRANS, "HmkGuest")
            for (const name of ["GRAN", "DAN", "SAM"]) library(name + "L", {ownerUserId: id(name)})
            library("COTTAGE", {organizationPartyId: GRANS})
            for (const [name, of] of [
                ["PIE", "GRANL"],
                ["NET", "DANL"],
                ["ATTIC", "COTTAGE"],
                ["CELLAR", "COTTAGE"],
                ["KITE", "SAML"]
            ])
                item(name, of)
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a child with Media off at home has what people of a trusted household share, and nothing of any other guest", {
    when() {
        system(() => {
            shared("GRAN", libraryOf("GRANL"), "SAM")
            shared("DAN", libraryOf("DANL"), "SAM")
            shared("GRAN", libraryOf("COTTAGE"), "GRAN")
        })
        system(() => {
            for (const row of rows(M + "MediaShare", {mediaLibraryId: id("COTTAGE")}))
                row.setAll({permissionEnumId: "MshManage"}).update()
            shared("GRAN", itemOf("ATTIC"), "SAM")
            // of the household's things by who does not live there
            shared("DAN", libraryOf("COTTAGE"), "SAM")
        })
        const has = () =>
            [
                sees("SAM", "PIE"),
                sees("SAM", "NET"),
                finds("SAM"),
                sees("SAM", "ATTIC", GRANS),
                sees("SAM", "CELLAR", GRANS),
                finds("SAM", GRANS)
            ].join(" ")
        const before = has()
        isTrusted(true)
        const during = has()
        isTrusted(false)
        return {before, during, after: has()}
    },
    then({before, during, after}) {
        // a photo of their own, in either request
        before == "0 0 1 0 0 1"
        during == "1 0 2 1 0 3"
        after == before
    }
})

feature("a guest from a trusted household sees a child's photos and is shared with by the child, and another guest is not", {
    when() {
        const album = by("BOB", HOME, "MediaCollectionServices.create#MediaCollection", {
            collectionName: "Kites"
        }).mediaCollectionId
        system(() => {
            shared("SAM", libraryOf("SAML"), "BOB")
            for (const name of ["GRAN", "DAN"]) shared("BOB", {mediaCollectionId: album}, name)
            make(M + "MediaCollectionItem", {
                mediaCollectionId: album,
                itemSeqId: "01",
                mediaItemId: id("KITE"),
                sequenceNum: 1,
                addedByUserId: id("SAM"),
                addedDate: 0
            })
        })
        const has = () => ["GRAN", "DAN"].map(who => sees(who, "KITE") + "" + finds(who)).join(" ")
        const offered = () =>
            Array.from(by("SAM", HOME, A + "get#MediaShareChoices", libraryOf("SAML")).personList, person => person.userId)
                .filter(userId => [id("GRAN"), id("DAN")].includes(userId))
                .map(userId => userId.replace(prefix + "_", ""))
        const out = {before: has(), refused: gives("SAM", libraryOf("SAML"), "GRAN"), none: offered()}
        isTrusted(true)
        return {
            ...out,
            after: has(),
            offered: offered(),
            given: [gives("SAM", itemOf("KITE"), "GRAN"), gives("SAM", itemOf("KITE"), "DAN")]
        }
    },
    then({before, refused, none, after, offered, given}) {
        // each has their own library, and nothing of the child's
        before == "01 01"
        refused == "PERMISSION_DENIED"
        none == []
        after == "12 01"
        offered == ["GRAN"]
        given == [null, "PERMISSION_DENIED"]
    }
})

feature("a child's word opens to such a guest what is the child's own alone, and while the trust lasts", {
    when() {
        const album = by("SAM", HOME, "MediaCollectionServices.create#MediaCollection", {
            collectionName: "Mine"
        }).mediaCollectionId
        system(() => {
            library("FAMILY", {organizationPartyId: HOME})
            library("BOBL", {ownerUserId: id("BOB")})
            share(libraryOf("FAMILY"), "SAM", "Manage")
            share(libraryOf("BOBL"), "SAM", "Contribute")
            for (const [name, of] of [
                ["TENT", "FAMILY"],
                ["LAMP", "BOBL"],
                ["BIKE", "SAML"]
            ])
                item(name, of)
        })
        const mediaItemIdList = ["TENT", "LAMP", "BIKE"].map(id)
        const put = by("SAM", HOME, "MediaCollectionServices.add#CollectionItems", {mediaCollectionId: album, mediaItemIdList})
        const has = () => [sees("GRAN", "KITE"), sees("GRAN", "BIKE"), finds("GRAN")].join(" ")
        const given = [{mediaCollectionId: album}, libraryOf("FAMILY"), itemOf("LAMP")].map(target =>
            gives("SAM", target, "GRAN")
        )
        const seen = ["TENT", "LAMP", "BIKE"].map(name => sees("GRAN", name))
        const during = has()
        isTrusted(false)
        const ended = has()
        isTrusted(true)
        return {put: put.error, given, seen, during, ended, again: has()}
    },
    then({put, given, seen, during, ended, again}) {
        put == undefined
        given == [null, "PERMISSION_DENIED", "PERMISSION_DENIED"]
        seen == [0, 0, 1]
        // with a photo of her own
        during == "1 1 3"
        ended == "0 0 1"
        again == during
    }
})

feature(
    "a child's own playlist gives a guest of a trusted household the songs of the child's own library alone, and takes no other guest",
    {
        when() {
            system(() => {
                library("SONGS", {ownerUserId: id("SAM"), mediaKindEnumId: "MlkMusic"})
                library("RECORDS", {organizationPartyId: HOME, mediaKindEnumId: "MlkMusic"})
                share(libraryOf("RECORDS"), "SAM", "Contribute")
                for (const [name, of] of [
                    ["TUNE", "SONGS"],
                    ["WALTZ", "RECORDS"]
                ])
                    item(name, of, {itemTypeEnumId: "MitTrack"})
            })
            const {mediaCollectionId} = by("SAM", HOME, "MediaCollectionServices.create#MediaCollection", {
                collectionTypeEnumId: "MctPlaylist",
                collectionName: "Tunes"
            })
            const given = ["GRAN", "DAN"].map(whom => gives("SAM", {mediaCollectionId}, whom))
            const mediaItemIdList = ["TUNE", "WALTZ"].map(id)
            const put = by("SAM", HOME, "MediaPlaylistServices.add#PlaylistItems", {mediaCollectionId, mediaItemIdList})
            const {trackList} = by("GRAN", HOME, "MediaPlaylistServices.get#MediaPlaylist", {mediaCollectionId})
            const heard = Array.from(trackList, row => row.title)
            isTrusted(false)
            const more = code(by("SAM", HOME, "MediaPlaylistServices.add#PlaylistItems", {mediaCollectionId, mediaItemIdList}))
            isTrusted(true)
            return {given, added: put.addedCount, heard, more}
        },
        then({given, added, heard, more}) {
            given == [null, "PERMISSION_DENIED"]
            added == 2
            heard == ["TUNE"]
            more == "PERMISSION_DENIED"
        }
    }
)

feature(
    "the whole library of a child goes to a guest by who manages it only while the child may share outside, or trusts their household",
    {
        when() {
            system(() => {
                for (const row of rows(M + "MediaShare", {mediaLibraryId: id("SAML"), userId: id("BOB")}))
                    row.setAll({permissionEnumId: "MshManage"}).update()
                item("SWING", "SAML")
            })
            const refused = gives("BOB", libraryOf("SAML"), "DAN")
            const trusted = [gives("BOB", libraryOf("SAML"), "GRAN"), sees("GRAN", "SWING")]
            system(() => shared("BOB", libraryOf("SAML"), "DAN"))
            const closed = [sees("DAN", "SWING"), finds("DAN")]
            system(() => allow("SAM", HOME, "MEDIA_SHARE_OUTSIDE"))
            const open = [sees("DAN", "SWING"), finds("DAN")]
            return {refused, trusted, closed, open}
        },
        then({refused, trusted, closed, open}) {
            refused == "OWNER_KEEPS"
            trusted == [null, 1]
            closed == [0, 1]
            open == [1, 4]
        }
    }
)
