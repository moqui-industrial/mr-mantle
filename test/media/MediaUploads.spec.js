// Photos that people add to a library from a page (service/mantle/media/MediaUploads.js), by start#Upload of the framework with Media's two services. Bob has a library of
// his own and manages the household's, to which Carol adds and which Sam sees. Run: ./moq test mr-mantle --spec MediaUploads
const prefix = "MPUP"
const {HOME, GROUP, id, system, as, people, share, libraryOf, by, M} = ec.resource
    .script("component://mr-mantle/test/media/MediaFixture.js")
    .fixture({prefix, call, login})
const {one, rows} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const [L, I, U] = ["MediaLibraryServices.", "MediaItemServices.", "org.moqui.resource.UploadServices."]
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
const code = answer => /\b([A-Z]+_[A-Z_]+):/.exec(answer.error || "")?.[1] || answer.error || null
const at = {}
let count = 0
// a small picture that is one of its own by its tail
const bytesOf = tail => {
    const bytes = Array.from(StringUtilities.base64Decode(PNG))
    return Uint8Array.from(bytes.concat(Array.from(tail, character => character.charCodeAt(0))))
}
function upload(who, name, fileName, tail, more = {}) {
    const uploadId = `${prefix}-upload-${++count}`
    const bytes = bytesOf(tail)
    // the page begins it in its household, and the parts come to an address of no household
    const inTurn = (home, action) =>
        as(who, home, () => {
            try {
                return action()
            } catch (error) {
                return {error: String(error.message)}
            } finally {
                ec.message.clearErrors()
            }
        })
    const run = (service, parameters) => {
        const out = ec.service
            .sync()
            .name(U + service)
            .parameters({uploadId, ...parameters})
            .disableAuthz()
            .call()
        if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
        return out
    }
    const begun = inTurn(HOME, () =>
        run("start#Upload", {
            fileName,
            totalSize: bytes.length,
            contentType: "image/png",
            targetServiceName: M + I + "target#MediaUpload",
            writtenServiceName: M + I + "written#MediaUpload",
            target: {mediaLibraryId: at[name]},
            ...more
        })
    )
    if (begun?.error) return begun
    return inTurn(undefined, () => {
        run("send#UploadPart", {offset: 0, part: bytes})
        const {result} = run("finish#Upload", {})
        return {path: result.path, outcome: result.outcome, ...result.more}
    })
}
const itemsOf = (who, name) =>
    Array.from(by(who, HOME, I + "get#MediaTimeline", {mediaLibraryId: at[name]}).groupList).reduce(
        (sum, row) => sum + row.itemCount,
        0
    )

spec({
    stepwise: true,
    setupSpec() {
        system(() => people())
        const make = (name, home, values) =>
            by("BOB", home, L + "create#MediaLibrary", {
                libraryName: name,
                mediaKindEnumId: "MlkPhotos",
                storage: "folder",
                ...values
            }).mediaLibraryId
        at.Own = make("Own", null, {})
        at.Family = make("Family", HOME, {organizationPartyId: HOME})
        system(() => {
            share({mediaLibraryId: at.Family}, "CAROL", "Contribute")
            share({mediaLibraryId: at.Family}, GROUP)
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("a photo goes to its year and month, for who adds to the library, and a file that is none is refused", {
    when() {
        const lake = upload("CAROL", "Family", "IMG_20260704_183005.png", "lake")
        // by the time of the person's own file, where the name says no day
        const old = upload("BOB", "Own", "old picture.png", "old", {modifiedDate: Date.UTC(2019, 4, 6, 12)})
        const get = (who, {mediaItemId}) => by(who, HOME, I + "get#MediaItem", {mediaItemId}).item
        const [its, was] = [get("CAROL", lake), get("BOB", old)]
        return {
            path: lake.path,
            day: its.takenDay,
            mayChange: its.mayChange,
            oldPath: old.path.slice(-24),
            oldDay: was.takenDay,
            refused: [
                upload("SAM", "Family", "boat.png", "boat"),
                upload("CAROL", "Own", "boat.png", "boat"),
                upload("CAROL", "Family", "letter.txt", "text")
            ].map(code),
            libraries: ["BOB", "CAROL", "SAM"].map(who =>
                Array.from(by(who, HOME, I + "get#MediaUploadLibraries").libraryList, row => row.libraryName).join()
            )
        }
    },
    then({path, day, mayChange, oldPath, oldDay, refused, libraries}) {
        path == "2026/07/IMG_20260704_183005.png"
        day == "2026-07-04"
        mayChange == true
        oldPath == "/2019/05/old picture.png"
        oldDay == "2019-05-06"
        refused == ["PERMISSION_DENIED", "RECORD_UNAVAILABLE", "NOT_A_PHOTO"]
        libraries == ["Family,Own", "Family", ""]
    }
})

feature("a photo that the library has is told, and stays until the person says that one goes", {
    when() {
        const [first] = Array.from(
            by("CAROL", HOME, I + "get#MediaTimelineItems", {groupId: "2026-07", mediaLibraryId: at.Family}).itemList
        )
        const again = upload("CAROL", "Family", "lake.png", "lake", {modifiedDate: Date.UTC(2026, 6, 4, 12)})
        const both = itemsOf("CAROL", "Family")
        const settle = copy =>
            by("CAROL", HOME, I + "settle#MediaCopies", {
                copyList: [{mediaItemId: copy.mediaItemId, sameItemId: copy.same?.mediaItemId}]
            })
        const settled = settle(again).settledCount
        const one = itemsOf("CAROL", "Family")
        // removed, and added again: it is offered back
        by("CAROL", HOME, I + "remove#MediaItem", {mediaItemIdList: [first.mediaItemId]})
        const back = upload("CAROL", "Family", "lake.png", "lake", {modifiedDate: Date.UTC(2026, 6, 4, 12)})
        const restored = settle(back).settledCount
        const left = by("CAROL", HOME, I + "get#MediaItemList", {mediaItemIdList: [first.mediaItemId, back.mediaItemId]}).itemList
        // to who may not put it back nobody says it was there
        by("BOB", HOME, I + "remove#MediaItem", {mediaItemIdList: [upload("BOB", "Family", "bobs.png", "bobs").mediaItemId]})
        const silent = upload("CAROL", "Family", "mine.png", "bobs").same
        return {
            same: again.same?.mediaItemId === first.mediaItemId && !again.same.isRemoved,
            both,
            settled,
            one,
            wasRemoved: back.same?.mediaItemId === first.mediaItemId && back.same.isRemoved,
            restored,
            left: Array.from(left, row => row.mediaItemId === first.mediaItemId),
            silent
        }
    },
    then({same, both, settled, one, wasRemoved, restored, left, silent}) {
        same == true
        both == 2
        settled == 1
        one == 1
        wasRemoved == true
        restored == 1
        left == [true]
        silent == null
    }
})

feature("a photo with no day of its own has that of its person's clock, and the file read again says the same", {
    when() {
        const zoneOf = zone =>
            system(() =>
                one("moqui.security.UserAccount", {userId: id("BOB")})
                    .setAll({timeZone: zone})
                    .update()
            )
        zoneOf("Pacific/Kiritimati")
        const {mediaItemId} = upload("BOB", "Own", "island.png", "island", {modifiedDate: Date.UTC(2019, 4, 6, 12)})
        const day = () => by("BOB", HOME, I + "get#MediaItem", {mediaItemId}).item.takenDay
        const first = day()
        zoneOf(null)
        const editionIds = rows(M + "MediaEdition", {mediaItemId}).map(row => row.mediaEditionId)
        const [file] = rows(M + "MediaFile", {mediaEditionId: editionIds[0]})
        const read = system(() => {
            one(M + "MediaFile", {mediaFileId: file.mediaFileId})
                .setAll({workStepEnumId: "MwsDetails", nextWorkDate: ec.user.nowTimestamp})
                .update()
            return call(M + "MediaWorkServices.read#MediaDetails", {mediaFileIdList: [file.mediaFileId]})
        })
        return {
            first,
            isRead: !read?.error && one(M + "MediaFile", {mediaFileId: file.mediaFileId}).workStepEnumId !== "MwsDetails",
            again: day()
        }
    },
    then({first, isRead, again}) {
        first == "2019-05-07"
        isRead == true
        again == "2019-05-07"
    }
})

feature("a copy that is not the person's is answered as one that is not there", {
    when() {
        const mine = upload("CAROL", "Family", "own.png", "own").mediaItemId
        const bobs = upload("BOB", "Own", "secret.png", "secret").mediaItemId
        const settle = (mediaItemId, sameItemId) =>
            by("CAROL", HOME, I + "settle#MediaCopies", {copyList: [{mediaItemId, sameItemId}]}).failedList[0].message
        return {isAlike: [settle(mine, bobs) === settle(mine, "MPUP_NONE"), settle(bobs, mine) === settle("MPUP_NONE", mine)]}
    },
    then({isAlike}) {
        isAlike == [true, true]
    }
})
