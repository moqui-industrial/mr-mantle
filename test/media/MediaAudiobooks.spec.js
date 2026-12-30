// Audiobooks (service/mantle/media/MediaAudiobooks.js) of made files: parts, their lengths and chapters, who has them, a place in a book that changed since, and albums that may be books, or books
// that are music, with the undo of both. Bob
// manages BOOKS and HOUSE, the household's, which Carol sees; Erin is of another one. What the media helper would say of a file is written here.
// Run: ./moq test mr-mantle --spec MediaAudiobooks
const prefix = "MAB"
const made = ec.resource.script("component://mr-mantle/test/media/MediaFixture.js").fixture({prefix, call, login})
const {HOME, GROUP, id, system, people, library, share, source, libraryOf, M} = made
const {musicOf} = ec.resource.script("component://mr-mantle/test/media/MadeMusic.js")
const {epub} = ec.resource.script("component://mr-mantle/test/media/MadeBooks.js")
const DISK = "runtime://tmp/spec-media-audiobooks"
const music = musicOf({...made, DISK, call})
const {ask, code, write, read, scan, albums, albumCalled, songCalled, itemCalled, inPlaylist} = music
const [A, P, C] = ["MediaAudiobookServices.", "MediaProgressServices.", "MediaCollectionServices."]
const scanBooks = (name = "BOOKS") => {
    system(() => call("mantle.media.MediaWorkServices.run#MediaScan", {mediaSourceId: id(name)}))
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
const turns = (name, mediaItemId, more) => ask("BOB", A + name, {...libraryOf("HOUSE"), mediaItemIdList: [mediaItemId], ...more})
const settle = (title, isBook) => turns("settle#PossibleAudiobooks", albumCalled(title).mediaItemId, {isBook})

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
        write("all/Tide/1.flac", {TITLE: "One", ALBUM: "Tide", ALBUMARTIST: "Fay Moe"})
        epub(DISK + "/all/Read/Tide.epub", {title: "Tide", authors: ["Fay Moe"]})
        write("house/Blue/1.flac", {TITLE: "Rain", ALBUM: "Blue", ARTIST: "Ann Lee", GENRE: "Folk"})
        system(() => {
            people()
            library("BOOKS", {organizationPartyId: HOME, mediaKindEnumId: "MlkBooks"})
            library("HOUSE", {organizationPartyId: HOME, mediaKindEnumId: "MlkMusic"})
            library("ALL", {organizationPartyId: HOME, mediaKindEnumId: "MlkMixed"})
            for (const [name, folder] of [
                ["BOOKS", "/books"],
                ["HOUSE", "/house"],
                ["ALL", "/all"]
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
            // what is known of its length is less than the place, and then more than was known as it was saved
            const lengthIs = durationMs =>
                system(() => {
                    const file = fileAt("Ann Lee/The sea/2.flac")
                    file.setAll({streamsSaid: JSON.stringify({durationMs, contentTag: file.contentTag})}).update()
                })
            const saveAt = (offsetMs, baseRevision) =>
                ask("CAROL", P + "save#MediaProgress", {mediaFileId, offsetMs, fraction: 0.5, deviceKey: "phone", baseRevision})
            const {revision} = saveAt(500000, open("CAROL", "The sea").revision)
            const past = open("CAROL", "The sea").place
            lengthIs(620000)
            const longer = placeNow()
            lengthIs(90000)
            saveAt(30000, revision)
            write("books/Ann Lee/The sea/0.flac", {TITLE: "Before", ALBUM: "The sea", ARTIST: "Ann Lee"}, {seconds: 10})
            scanBooks()
            const more = placeNow()
            system(() =>
                ec.entity
                    .find(M + "MediaFile")
                    .condition({mediaFileId})
                    .deleteAll()
            )
            return {same, past: [past.isChanged, past.isFound, past.offsetMs], longer, more, gone: placeNow(), again: placeNow()}
        },
        then({same, past, longer, more, gone, again}) {
            same == "false,true,91000,Wind,0.5"
            past == [true, true, 500000]
            longer == "false,true,561000,Rain,0.5"
            more == "true,true,101000,Wind,0.5"
            gone == "true,false,,,0.5"
            again == gone
        }
    }
)

feature(
    "an album stays music until who manages the library says that it is a book, and then its songs are the parts, until that is taken back",
    {
        when() {
            const asked = possible("BOB")
            const refused = [
                "find#PossibleAudiobooks",
                "count#AudiobookChanges",
                "settle#PossibleAudiobooks",
                "restore#PossibleAudiobooks"
            ]
                .map(name =>
                    code(
                        ask("CAROL", A + name, {
                            ...libraryOf("HOUSE"),
                            mediaItemIdList: [albumCalled("Sand").mediaItemId],
                            isBook: true
                        })
                    )
                )
                .join()
            settle("Long", false)
            const {mediaItemId} = albumCalled("Sand")
            const [one, two, rain] = ["One", "Two", "Rain"].map(title => songCalled(title).mediaItemId)
            for (const id of [mediaItemId, one])
                ask("CAROL", "MediaItemServices.set#MediaItemUser", {mediaItemIdList: [id], isFavorite: true})
            const playlist = (who, ids) => {
                const {mediaCollectionId} = ask(who, C + "create#MediaCollection", {
                    collectionTypeEnumId: "MctPlaylist",
                    collectionName: "Mine"
                })
                ask(who, "MediaPlaylistServices.add#PlaylistItems", {mediaCollectionId, mediaItemIdList: ids})
                return mediaCollectionId
            }
            const [same, other] = [playlist("CAROL", [one, rain, two]), playlist("BOB", [two, rain])]
            const inBoth = () => [inPlaylist("CAROL", same), inPlaylist("BOB", other)].join("/")
            const counted = turns("count#AudiobookChanges", mediaItemId, {isBook: true})
            const out = settle("Sand", true)
            const during = inBoth()
            read()
            const book = open("CAROL", "Sand")
            // one playlist is another meanwhile
            ask("BOB", "MediaPlaylistServices.add#PlaylistItems", {mediaCollectionId: other, mediaItemIdList: [rain]})
            const left = possible("BOB")
            const lists = [albums("CAROL"), music.songs("CAROL")]
            const back = turns("restore#PossibleAudiobooks", mediaItemId)
            read()
            return {
                asked,
                refused,
                counted: [counted.itemCount, counted.playlistCount],
                settled: [out.settledCount, Array.from(out.settledIdList).join() === mediaItemId],
                during,
                left,
                lists,
                book: [
                    book.audiobook.mediaItemId === mediaItemId,
                    book.audiobook.isFavorite,
                    Array.from(book.audiobook.authorList).join(),
                    partsIn(book),
                    chaptersIn(book)
                ],
                back: [back.restoredCount, back.atEndCount, back.changedPlaylistCount],
                after: inBoth(),
                again: [
                    albums("CAROL"),
                    possible("BOB"),
                    albumCalled("Sand").mediaItemId === mediaItemId,
                    songCalled("One").mediaItemId === one
                ],
                favorites: music.songs("CAROL", {isFavorite: true}),
                twice: turns("restore#PossibleAudiobooks", mediaItemId).leftCount
            }
        },
        then({asked, refused, counted, settled, during, left, lists, book, back, after, again, favorites, twice}) {
            asked == "Long/2/long/Long,Sand/2/genre/Sand/CD1"
            refused == "PERMISSION_DENIED,PERMISSION_DENIED,PERMISSION_DENIED,PERMISSION_DENIED"
            counted == [1, 2]
            settled == [1, true]
            during == "Rain/Rain"
            left == ""
            lists == ["Blue/Ann Lee/1,Long/Di/2", "1,2,Rain"]
            book == [true, true, "Cy", "0+60,60+60", "One 0+60,Two 60+60"]
            back == [1, 1, 1]
            after == "One,Rain,Two/Rain,Rain,Two"
            again == ["Blue/Ann Lee/1,Long/Di/2,Sand/Cy/2", "Sand/2/genre/Sand/CD1", true, true]
            favorites == "One"
            twice == 1
        }
    }
)

feature("a book that was taken for one is music, and with everybody's places and its shelves a book again", {
    when() {
        const {mediaItemId} = itemCalled("The sea")
        const says = (name, more) => ask("BOB", A + name, {...libraryOf("BOOKS"), mediaItemIdList: [mediaItemId], ...more})
        const {mediaCollectionId} = ask("CAROL", C + "create#MediaCollection", {
            collectionTypeEnumId: "MctBookshelf",
            collectionName: "Shelf"
        })
        ask("CAROL", C + "add#CollectionItems", {mediaCollectionId, mediaItemIdList: [mediaItemId]})
        const onShelf = () => ask("CAROL", C + "get#MediaCollection", {mediaCollectionId}).collection.itemCount
        const toContinue = () => Array.from(ask("CAROL", P + "find#MediaToContinue").goingList, row => row.title).join()
        const now = () => [toContinue(), onShelf()].join()
        const [parts, before] = [partsIn(open("CAROL", "The sea")), now()]
        const {mediaFileId} = open("CAROL", "The sea").partList[0]
        const marked = who => {
            const {markedPeopleCount, hasOwnMarks} = ask(who, A + "count#AudiobookChanges", {
                ...libraryOf("BOOKS"),
                mediaItemIdList: [mediaItemId],
                isBook: false
            })
            return [markedPeopleCount, hasOwnMarks].join()
        }
        const notes = [marked("BOB")]
        for (const who of ["CAROL", "BOB"]) {
            ask(who, P + "save#MediaBookmark", {mediaFileId, offsetMs: 1000, clientRef: who, noteText: "Here"})
            notes.push(marked("BOB"))
        }
        const counted = says("count#AudiobookChanges", {isBook: false}).bookshelfCount
        says("settle#PossibleAudiobooks", {isBook: false})
        read()
        const out = [
            albums("CAROL", libraryOf("BOOKS")),
            music.songs("CAROL", libraryOf("BOOKS")),
            now(),
            code(open("CAROL", "The sea"))
        ]
        says("restore#PossibleAudiobooks")
        read()
        const again = open("CAROL", "The sea")
        return {
            before,
            notes,
            counted,
            out,
            after: now(),
            isSame: partsIn(again) === parts,
            authors: Array.from(again.audiobook.authorList).join(),
            music: music.songs("CAROL", libraryOf("BOOKS"))
        }
    },
    then({before, notes, counted, out, after, isSame, authors, music}) {
        before == "The sea,1"
        notes == ["0,false", "1,false", "1,true"]
        counted == 1
        out == ["The sea/Ann Lee/3", "The bay,Before,Home", ",0", "RECORD_UNAVAILABLE"]
        after == before
        isSame == true
        authors == "Ann Lee"
        music == ""
    }
})

feature(
    "the songs of a book are in the order of their tracks, what is added takes its place there, and who thinks again twice has them all",
    {
        when() {
            const add = (name, TRACKNUMBER, ALBUM = "Tale") =>
                write(`house/Tale/${name}.flac`, {TITLE: name, ALBUM, ARTIST: "Eve", TRACKNUMBER})
            for (const [index, name] of ["Opening", "One", "Two", "Three"].entries()) add(name, String(index))
            scan()
            const {mediaCollectionId} = ask("CAROL", C + "create#MediaCollection", {
                collectionTypeEnumId: "MctPlaylist",
                collectionName: "Eve"
            })
            ask("CAROL", "MediaPlaylistServices.add#PlaylistItems", {
                mediaCollectionId,
                mediaItemIdList: [songCalled("Opening").mediaItemId]
            })
            const {mediaItemId} = albumCalled("Tale")
            const order = () => Array.from(open("CAROL", "Tale").chapterList, row => row.title).join()
            settle("Tale", true)
            const first = order()
            read()
            turns("settle#PossibleAudiobooks", mediaItemId, {isBook: false})
            turns("restore#PossibleAudiobooks", mediaItemId)
            const again = order()
            turns("settle#PossibleAudiobooks", mediaItemId, {isBook: false})
            const inList = inPlaylist("CAROL", mediaCollectionId)
            settle("Tale", true)
            add("Before Three", "2")
            add("After", "4")
            add("Other", "1", "Another tale")
            scan()
            return {first, again, inList, more: order(), albums: albums("CAROL", {search: "tale"})}
        },
        then({first, again, inList, more, albums}) {
            first == "Opening,One,Two,Three"
            again == first
            inList == "Opening"
            more == "Opening,One,Before Three,Two,Three,After"
            albums == "Another tale/Eve/1"
        }
    }
)

feature(
    "an audiobook and a book to read of one folder and title are one book, as are discs that their tags name, and a mark in it has its time in all of it",
    {
        when() {
            epub(DISK + "/books/Ann Lee/The sea/The sea.epub", {title: "The sea", authors: ["Ann Lee"]})
            for (const disc of ["1", "2"])
                write(`books/Cy/Dune/CD${disc}/1.flac`, {TITLE: "Part " + disc, ALBUM: "Dune - CD" + disc, ARTIST: "Cy"})
            scanBooks()
            const found = ask("CAROL", "MediaBookServices.find#Books", {kind: "listen", ...libraryOf("BOOKS")})
            const book = open("CAROL", "Dune")
            const {mediaEditionId} = book.audiobook
            const mark = {mediaFileId: book.partList[1].mediaFileId, offsetMs: 5000, clientRef: "one", noteText: "Here"}
            ask("CAROL", P + "save#MediaBookmark", mark)
            return {
                books: Array.from(found.bookList, row => [row.title, ...row.editionTypeList].join("/")),
                marks: Array.from(ask("CAROL", P + "find#MediaBookmarks", {mediaEditionId}).bookmarkList, row =>
                    [row.wholeMs, row.chapterNum, row.chapterTitle, row.noteText].join("/")
                ),
                others: Array.from(ask("BOB", P + "find#MediaBookmarks", {mediaEditionId}).bookmarkList).length
            }
        },
        then({books, marks, others}) {
            books == ["A day/MetAudiobook", "Dune/MetAudiobook", "The sea/MetEpub/MetAudiobook"]
            marks == ["65000/2/Part 2/Here"]
            others == 0
        }
    }
)

feature(
    "an album that is a book by now is asked about with the book of its title; joined with it, or parted from it, it is taken back whole, with its songs in their playlists",
    {
        when() {
            scanBooks("ALL")
            const all = libraryOf("ALL")
            const {mediaItemId} = albumCalled("Tide")
            const {mediaCollectionId} = ask("CAROL", C + "create#MediaCollection", {
                collectionTypeEnumId: "MctPlaylist",
                collectionName: "Sea"
            })
            const [song] = Array.from(ask("CAROL", "MediaMusicServices.find#MusicTracks", all).trackList)
            ask("CAROL", "MediaPlaylistServices.add#PlaylistItems", {mediaCollectionId, mediaItemIdList: [song.mediaItemId]})
            system(() => share({mediaItemId: song.mediaItemId}, "DAN"))
            const turn = (name, more) => ask("BOB", A + name, {...all, mediaItemIdList: [mediaItemId], ...more})
            const {songShareCount} = turn("count#AudiobookChanges", {isBook: true})
            turn("settle#PossibleAudiobooks", {isBook: true})
            const [pair] = Array.from(ask("BOB", "MediaItemServices.get#MediaProblems", all).bookList)
            const pairList = [{mediaItemId: pair.book.mediaItemId, otherItemId: pair.other.mediaItemId}]
            ask("BOB", "MediaBookServices.settle#MediaBooks", {...all, pairList, isSame: true})
            const found = () => Array.from(ask("CAROL", "MediaBookServices.find#Books", all).bookList)
            const [book] = found()
            const music = turn("settle#PossibleAudiobooks", {isBook: false, mediaItemIdList: [book.mediaItemId]})
            const {partList, audiobook} = ask("CAROL", A + "open#MediaAudiobook", {mediaItemId: book.mediaItemId})
            const says = () => {
                const {backCount, nowIdList} = turn("count#AudiobookChanges", {isBook: false, isUndo: true})
                return [backCount, Array.from(nowIdList).join() === mediaItemId].join()
            }
            const lists = () => [inPlaylist("CAROL", mediaCollectionId), albums("CAROL", all), found().length].join("/")
            // taken back with the join
            const joined = [says(), lists()]
            const back = turn("restore#PossibleAudiobooks")
            read()
            joined.push([back.restoredCount, back.leftCount, back.partedCount].join(), lists(), says())
            // joined by hand, the book to read first, and then parted by hand: the audiobook is a book of its own
            turn("settle#PossibleAudiobooks", {isBook: true})
            const [read1] = found().filter(row => row.mediaItemId !== mediaItemId)
            const stays = ask("BOB", "MediaItemServices.join#MediaEditions", {
                mediaItemId: read1.mediaItemId,
                fromMediaItemId: mediaItemId
            }).mediaItemId
            ask("BOB", "MediaItemServices.separate#MediaEdition", {mediaEditionId: audiobook.mediaEditionId})
            const parted = [stays === mediaItemId, says(), lists()]
            const again = turn("restore#PossibleAudiobooks")
            parted.push([again.restoredCount, again.partedCount].join(), lists())
            return {
                asked: [pair.book.title, pair.other.title],
                book: Array.from(book.editionTypeList),
                music: code(music),
                partCount: partList.length,
                songShareCount,
                joined,
                parted
            }
        },
        then({asked, book, music, partCount, songShareCount, joined, parted}) {
            asked == ["Tide", "Tide"]
            book == ["MetEpub", "MetAudiobook"]
            music == "OTHER_EDITIONS"
            partCount == 1
            songShareCount == 1
            joined == ["1,true", "//1", "1,0,1", "One/Tide/Fay Moe/1/1", "0,true"]
            parted == [true, "1,false", "//2", "1,0", "One/Tide/Fay Moe/1/1"]
        }
    }
)

feature("after the day a book that is music is not a book again, and the notes in it are gone", {
    when() {
        const of = {...libraryOf("BOOKS"), mediaItemIdList: [itemCalled("Dune").mediaItemId]}
        ask("BOB", A + "settle#PossibleAudiobooks", {...of, isBook: false})
        const says = () => {
            const {backCount, markedPeopleCount} = ask("BOB", A + "count#AudiobookChanges", {...of, isBook: true, isUndo: true})
            const music = ask("BOB", A + "count#AudiobookChanges", {...of, isBook: false})
            return [backCount, markedPeopleCount, music.markedPeopleCount].join()
        }
        const clean = () => system(() => call("mantle.media.MediaWorkServices.clean#MediaCatalog", {}))
        clean()
        const within = says()
        system(() =>
            ec.entity
                .find(M + "MediaItemFormer")
                .condition({mediaItemId: of.mediaItemIdList[0]})
                .updateAll({turnedDate: new Date(Date.now() - 2 * 86400000)})
        )
        clean()
        return {within, after: says(), left: ask("BOB", A + "restore#PossibleAudiobooks", {...of, isBook: true}).leftCount}
    },
    then({within, after, left}) {
        within == "1,0,1"
        after == "0,0,0"
        left == 1
    }
})
