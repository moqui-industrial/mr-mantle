// Audiobooks (service/mantle/media/MediaAudiobooks.js) of made files: parts, their lengths and chapters, who has them, a place in a book that changed since, and albums that may be books. Bob
// manages BOOKS and HOUSE, the household's, which Carol sees; Erin is of another one. What the media helper would say of a file is written here.
// Run: ./moq test mr-mantle --spec MediaAudiobooks
const prefix = "MAB"
const made = ec.resource.script("component://mr-mantle/test/media/MediaFixture.js").fixture({prefix, call, login})
const {HOME, GROUP, id, system, people, library, share, source, libraryOf, M} = made
const {musicOf} = ec.resource.script("component://mr-mantle/test/media/MadeMusic.js")
const DISK = "runtime://tmp/spec-media-audiobooks"
const music = musicOf({...made, DISK, call})
const {ask, code, write, read, scan, albums, albumCalled, itemCalled} = music
const [A, P] = ["MediaAudiobookServices.", "MediaProgressServices."]
const scanBooks = () => {
    system(() => call("mantle.media.MediaWorkServices.run#MediaScan", {mediaSourceId: id("BOOKS")}))
    read()
}
const books = (who, parameters = {}) =>
    Array.from(
        ask(who, A + "find#MediaAudiobooks", parameters).audiobookList,
        row => `${row.title}/${Array.from(row.authorList)}/${row.durationMs / 1000}`
    ).join()
const open = (who, title) => ask(who, A + "open#MediaAudiobook", {mediaItemId: itemCalled(title).mediaItemId})
const partsIn = book => Array.from(book.partList, part => `${part.offsetMs / 1000}+${part.durationMs / 1000}`).join()
const chaptersIn = book =>
    Array.from(book.chapterList, row => `${row.title} ${row.wholeMs / 1000}+${row.durationMs / 1000}`).join()
const fileAt = path =>
    ec.entity
        .find(M + "MediaFile")
        .condition({path})
        .one()
const possible = who =>
    Array.from(ask(who, A + "find#PossibleAudiobooks", libraryOf("HOUSE")).albumList || [], row =>
        [row.title, row.trackCount, row.reasonCode, row.path].join("/")
    ).join()
const settle = (title, isBook) =>
    ask("BOB", A + "settle#PossibleAudiobooks", {
        ...libraryOf("HOUSE"),
        mediaItemIdList: [albumCalled(title).mediaItemId],
        isBook
    })

spec({
    stepwise: true,
    setupSpec() {
        setConf("resource-facade/disk-root[specmusic]@path", ec.factory.getRuntimePath() + "/tmp/spec-media-audiobooks")
        for (const [name, seconds, TITLE] of [
            ["1", 60, "The bay"],
            ["2", 90, "The storm"],
            ["10", 30, "Home"]
        ])
            write(`books/Ann Lee/The sea/${name}.flac`, {TITLE, ALBUM: "The sea", ARTIST: "Ann Lee"}, {seconds})
        write("books/A day.flac", {TITLE: "A day", ARTIST: "Bo"})
        write("house/Sand/CD1/1.flac", {TITLE: "One", ALBUM: "Sand (Disc 1)", ARTIST: "Cy", GENRE: "Hörbuch"})
        write("house/Sand/CD2/1.flac", {TITLE: "Two", ALBUM: "Sand (Disc 2)", ARTIST: "Cy", GENRE: "Hörbuch"})
        for (const name of ["1", "2"])
            write(`house/Long/${name}.flac`, {TITLE: name, ALBUM: "Long", ARTIST: "Di"}, {seconds: 1500})
        write("house/Blue/1.flac", {TITLE: "Rain", ALBUM: "Blue", ARTIST: "Ann Lee", GENRE: "Folk"})
        system(() => {
            people()
            library("BOOKS", {organizationPartyId: HOME, mediaKindEnumId: "MlkBooks"})
            library("HOUSE", {organizationPartyId: HOME, mediaKindEnumId: "MlkMusic"})
            for (const [name, folder] of [
                ["BOOKS", "/books"],
                ["HOUSE", "/house"]
            ]) {
                share(libraryOf(name), "BOB", "Manage")
                share(libraryOf(name), GROUP)
                music.connect(source, name, folder, "BOB")
            }
        })
        scanBooks()
        scan()
    },
    cleanup() {
        ec.message.clearErrors()
    },
    cleanupSpec() {
        ec.resource.makeChangeSet("runtime://tmp").delete("spec-media-audiobooks").commit(null)
    }
})

feature("an audiobook has its parts in order with their lengths, and chapters of its files, or its parts as chapters, or none", {
    when() {
        const [sea, day] = [open("CAROL", "The sea"), open("CAROL", "A day")]
        // the helper says that the first part is longer, and the second has chapters
        system(() => {
            const first = fileAt("Ann Lee/The sea/1.flac")
            first.setAll({streamsSaid: JSON.stringify({durationMs: 61000, contentTag: first.contentTag})}).update()
            const {mediaFileId, mediaEditionId} = fileAt("Ann Lee/The sea/2.flac")
            const [row] = Array.from(
                ec.entity
                    .find(M + "MediaChapter")
                    .condition({mediaFileId})
                    .list()
            )
            row.setAll({startMs: 20000, title: "Wind"}).update()
            const more = {chapterSeqId: mediaFileId + "_0002", title: "Rain", mediaFileId, startMs: 40000, endMs: 90000}
            call("create#mantle.media.MediaChapter", {mediaEditionId, ...more})
        })
        const again = open("CAROL", "The sea")
        return {
            all: books("CAROL"),
            byReader: books("CAROL", {search: "ann l"}),
            others: books("ERIN") + code(open("ERIN", "The sea")),
            sea: partsIn(sea),
            chapters: [sea.audiobook.chapterSourceCode, chaptersIn(sea)],
            day: [day.audiobook.chapterSourceCode, day.chapterList.length],
            again: partsIn(again),
            ofFiles: [again.audiobook.chapterSourceCode, chaptersIn(again)],
            // the others only where the tests have a helper
            isMeasured: again.partList[0].isMeasured
        }
    },
    then({all, byReader, others, sea, chapters, day, again, ofFiles, isMeasured}) {
        all == "A day/Bo/60,The sea/Ann Lee/181"
        byReader == "The sea/Ann Lee/181"
        others == "RECORD_UNAVAILABLE"
        sea == "0+60,60+90,150+30"
        chapters == ["parts", "The bay 0+60,The storm 60+90,Home 150+30"]
        day == ["none", 0]
        again == "0+61,61+90,151+30"
        // the first goes on in the second part
        ofFiles == ["file", "The bay 0+81,Wind 81+20,Rain 101+50,Home 151+30"]
        isMeasured == true
    }
})

feature(
    "a place in a book that changed since is that in the same part, or how far it was where the part is gone, and stays until the person moves",
    {
        when() {
            const {mediaFileId} = system(() => fileAt("Ann Lee/The sea/2.flac"))
            ask("CAROL", P + "save#MediaProgress", {
                mediaFileId,
                offsetMs: 30000,
                fraction: 0.5,
                deviceKey: "phone",
                baseRevision: 0
            })
            const placeNow = () => {
                const {place} = open("CAROL", "The sea")
                return [place.isChanged, place.isFound, place.wholeMs, place.chapterTitle, place.fraction].join()
            }
            const same = placeNow()
            write("books/Ann Lee/The sea/0.flac", {TITLE: "Before", ALBUM: "The sea", ARTIST: "Ann Lee"}, {seconds: 10})
            scanBooks()
            const more = placeNow()
            system(() =>
                ec.entity
                    .find(M + "MediaFile")
                    .condition({mediaFileId})
                    .deleteAll()
            )
            return {same, more, gone: placeNow(), again: placeNow()}
        },
        then({same, more, gone, again}) {
            same == "false,true,91000,Wind,0.5"
            more == "true,true,101000,Wind,0.5"
            gone == "true,false,,,0.5"
            again == gone
        }
    }
)

feature("an album stays music until who manages the library says that it is a book, and then its songs are the parts", {
    when() {
        const asked = possible("BOB")
        const refused = code(ask("CAROL", A + "find#PossibleAudiobooks", libraryOf("HOUSE")))
        settle("Long", false)
        const {mediaItemId} = albumCalled("Sand")
        ask("CAROL", "MediaItemServices.set#MediaItemUser", {mediaItemIdList: [mediaItemId], isFavorite: true})
        const out = settle("Sand", true)
        read()
        const book = open("CAROL", "Sand")
        return {
            asked,
            refused,
            settled: out.settledCount,
            left: possible("BOB"),
            music: albums("CAROL"),
            songs: music.songs("CAROL"),
            isSame: book.audiobook.mediaItemId === mediaItemId,
            isFavorite: book.audiobook.isFavorite,
            book: [Array.from(book.audiobook.authorList).join(), partsIn(book), chaptersIn(book)]
        }
    },
    then({asked, refused, settled, left, music, songs, isSame, isFavorite, book}) {
        asked == "Long/2/long/Long,Sand/2/genre/Sand/CD1"
        refused == "PERMISSION_DENIED"
        settled == 1
        left == ""
        music == "Blue/Ann Lee/1,Long/Di/2"
        songs == "1,2,Rain"
        isSame == true
        isFavorite == true
        book == ["Cy", "0+60,60+60", "One 0+60,Two 60+60"]
    }
})
