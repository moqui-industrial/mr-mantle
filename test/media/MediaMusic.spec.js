// Music (service/mantle/media/MediaMusic.js, MediaSongs.js, MediaPlaylists.js, and MediaGrouping.js placeTrack): what the tags of made files say, which songs are one album, who sees
// what, what a person corrects and takes back, playlists by the services of collections, and M3U8. Bob manages HOUSE, the household's, to which Carol adds and which Sam sees; SMITHS is of
// another household. Run: ./moq test mr-mantle --spec MediaMusic
const prefix = "MMU"
const {HOME, OTHER, GROUP, id, system, people, library, share, source, libraryOf, by} = ec.resource
    .script("component://mr-mantle/test/media/MediaFixture.js")
    .fixture({prefix, call, login})
const {flac} = ec.resource.script("component://mr-mantle/test/media/MadeMusic.js")
const DISK = "runtime://tmp/spec-media-music"
const [U, P, C, W] = [
    "MediaMusicServices.",
    "MediaPlaylistServices.",
    "MediaCollectionServices.",
    "mantle.media.MediaWorkServices."
]
const homeOf = who => (who === "ERIN" ? OTHER : HOME)
const ask = (who, service, parameters = {}) => by(who, homeOf(who), service, parameters)
const code = answer => /\b([A-Z]+_[A-Z_]+):/.exec(answer.error || "")?.[1] || answer.error || null
const write = (path, tags, more) => ec.resource.getLocationReference(DISK + "/" + path).putBytes(flac(tags, more))
const read = () => system(() => call(W + "drain#MediaWork", {mostSeconds: 20}))
const scan = () => {
    ask("BOB", "MediaLibraryServices.scan#MediaSource", {mediaSourceId: id("HOUSE")})
    read()
}
const albums = (who, parameters = {}) =>
    Array.from(
        ask(who, U + "find#MusicAlbums", parameters).albumList,
        row => `${row.title}/${row.artistName}/${row.trackCount}`
    ).join()
const songs = (who, parameters = {}) =>
    Array.from(ask(who, U + "find#MusicTracks", parameters).trackList, row => row.title).join()
const albumCalled = title => Array.from(ask("BOB", U + "find#MusicAlbums", {search: title}).albumList)[0]
const songCalled = title => Array.from(ask("BOB", U + "find#MusicTracks", {search: title}).trackList)[0]
const correct = (who, ids, values) => ask(who, U + "update#MusicItems", {mediaItemIdList: ids, ...values})
const inPlaylist = (who, mediaCollectionId) =>
    Array.from(ask(who, P + "get#MediaPlaylist", {mediaCollectionId}).trackList || [], row => row.title).join()
const itemCalled = title => system(() => ec.entity.find("mantle.media.MediaItem").condition({title}).one())
const undo = ({undoList}) => ask("BOB", U + "update#MusicItems", {backList: undoList})
const at = {}

spec({
    stepwise: true,
    setupSpec() {
        setConf("resource-facade/disk-root[specmusic]@path", ec.factory.getRuntimePath() + "/tmp/spec-media-music")
        // two discs, whose tags name the disc in the album or beside it
        write(
            "Ann/Blue/CD1/1.flac",
            {TITLE: "Rain", ARTIST: "Ann Lee", ALBUM: "Blue (Disc 1)", TRACKNUMBER: "1/9", GENRE: "Folk", DATE: "1999"},
            {picture: "blue"}
        )
        write("Ann/Blue/CD2/1.flac", {TITLE: "Snow", ARTIST: "Ann Lee", ALBUM: "Blue (Disc 2)", TRACKNUMBER: "1"})
        // the same album in another folder, and another one whose title says more
        write("New/x.flac", {TITLE: "Fog", ARTIST: "Ann Lee", ALBUM: "Blue", TRACKNUMBER: "2", DISCNUMBER: "1"})
        write("New/live/y.flac", {TITLE: "Rain live", ARTIST: "Ann Lee", ALBUM: "Blue (Live)", GENRE: ["Folk", "Live"]})
        // several artists in one folder, once with the mark of a compilation
        write("Hits/1.flac", {TITLE: "One", ARTIST: "Bo", ALBUM: "Hits", TRACKNUMBER: "1"})
        write("Hits/2.flac", {TITLE: "Two", ARTIST: ["Cy", "Di"], ALBUM: "Hits", TRACKNUMBER: "2"}, {seconds: 90})
        write("Party/1.flac", {TITLE: "Three", ARTIST: "Bo", ALBUM: "Party", COMPILATION: "1"})
        write("Party/2.flac", {TITLE: "Four", ARTIST: "Cy", ALBUM: "Party", COMPILATION: "1"})
        // no tags at all
        write("Ed Moe/Old Songs/07 - Lamp.flac", {})
        write("smith/1.flac", {TITLE: "Secret", ARTIST: "Ann Lee", ALBUM: "Hidden"})
        system(() => {
            people()
            library("HOUSE", {organizationPartyId: HOME, mediaKindEnumId: "MlkMusic"})
            library("SMITHS", {organizationPartyId: OTHER, mediaKindEnumId: "MlkMusic"})
            share(libraryOf("HOUSE"), "BOB", "Manage")
            share(libraryOf("HOUSE"), "CAROL", "Contribute")
            share(libraryOf("HOUSE"), GROUP)
            share(libraryOf("SMITHS"), "ERIN", "Manage")
            for (const [name, folder, who] of [
                ["HOUSE", "", "BOB"],
                ["SMITHS", "/smith", "ERIN"]
            ]) {
                const drive = {driveId: id(name), driveName: name, driveKindEnumId: "RdkShared"}
                call("create#moqui.resource.ResourceDrive", {
                    ...drive,
                    rootLocation: "disk://specmusic" + folder,
                    ownerUserId: id(who)
                })
                source(name, name, id(name), {connectedByUserId: id(who), excludePatterns: name === "HOUSE" ? "/smith" : null})
            }
        })
        scan()
        system(() => call("mantle.media.MediaWorkServices.run#MediaScan", {mediaSourceId: id("SMITHS")}))
        read()
    },
    cleanup() {
        ec.message.clearErrors()
    },
    cleanupSpec() {
        ec.resource.makeChangeSet("runtime://tmp").delete("spec-media-music").commit(null)
    }
})

feature("songs are albums by their tags whatever their folder, and by folders without", {
    when() {
        const blue = ask("BOB", U + "get#MusicAlbum", {mediaItemId: albumCalled("Blue").mediaItemId})
        const list = Array.from(blue.trackList)
        return {
            all: albums("BOB"),
            blue: list.map(row => [row.discNum, row.trackNum, row.title, row.durationMs].join(" ")),
            about: [blue.album.releaseYear, blue.album.durationMs, Array.from(blue.album.genreList).join()],
            covers: [!!blue.album.coverFile, list.every(row => row.coverFile.mediaFileId === blue.album.coverFile.mediaFileId)],
            two: songCalled("Two").artistName,
            lamp: [songCalled("Lamp")].map(row => [row.trackNum, row.albumTitle, row.artistName].join())[0]
        }
    },
    then({all, blue, about, covers, two, lamp}) {
        all == "Blue/Ann Lee/3,Blue (Live)/Ann Lee/1,Hits/null/2,Old Songs/Ed Moe/1,Party/Various artists/2"
        blue == ["1 1 Rain 60000", "1 2 Fog 60000", "2 1 Snow 60000"]
        about == [1999, 180000, "Folk"]
        covers == [true, true]
        two == "Cy, Di"
        lamp == "7,Old Songs,Ed Moe"
    }
})

feature("a person finds the music that they see, and of a song that was shared alone no album is told", {
    when() {
        const {mediaItemId} = songCalled("Rain")
        system(() => share({mediaItemId}, "DAN"))
        const artists = who =>
            Array.from(
                ask(who, U + "find#MusicArtists").artistList,
                row => `${row.artistName} ${row.albumCount}+${row.trackCount}`
            )
        const ann = Array.from(ask("SAM", U + "find#MusicArtists", {search: "lee"}).artistList)[0]
        const [rain] = Array.from(ask("DAN", U + "find#MusicTracks").trackList)
        const seen = ask("BOB", U + "get#MusicAlbum", {mediaItemId: albumCalled("Blue").mediaItemId}).album.mediaItemId
        const secret = ask("ERIN", U + "find#MusicTracks").trackList[0]
        return {
            artists: artists("SAM"),
            ofAnn: [albums("SAM", {artist: ann.artist}), songs("SAM", {artist: ann.artist, orderBy: "album"})],
            found: [
                albums("SAM", {search: "various"}),
                songs("SAM", {genre: "Folk"}),
                albums("SAM", {genre: "Live"}),
                songs("SAM", {search: "cy tw"})
            ],
            paged: ["", 2].map(from => songs("SAM", {from, count: 2})),
            counts: ["SAM", "DAN", "ERIN"].map(who => ask(who, U + "find#MusicTracks").itemCount),
            genres: Array.from(ask("SAM", U + "get#MusicChoices").genreList, row => `${row.genre} ${row.trackCount}`).join(),
            dan: [
                rain.title,
                rain.albumId,
                rain.albumTitle,
                albums("DAN"),
                code(ask("DAN", U + "get#MusicAlbum", {mediaItemId: seen}))
            ],
            queue: [
                ask("DAN", U + "get#MusicQueue", {albumId: seen}).itemCount,
                ask("SAM", U + "get#MusicQueue", {isMixed: true}).entryList.length
            ],
            sources: [
                ask("DAN", U + "get#MusicSource", {mediaItemId: rain.mediaItemId}).isCopy,
                ask("SAM", U + "get#MusicSource", {mediaItemId: secret.mediaItemId}).reasonCode,
                ask("ERIN", U + "get#MusicSource", {mediaItemId: rain.mediaItemId}).reasonCode
            ]
        }
    },
    then({artists, ofAnn, found, paged, counts, genres, dan, queue, sources}) {
        artists == ["Ann Lee 2+4", "Bo 0+2", "Cy 0+2", "Di 0+1", "Ed Moe 1+1", "Various artists 1+0"]
        ofAnn == ["Blue/Ann Lee/3,Blue (Live)/Ann Lee/1", "Rain,Fog,Snow,Rain live"]
        found == ["Party/Various artists/2", "Rain,Rain live", "Blue (Live)/Ann Lee/1", "Two"]
        paged == ["Fog,Four", "Lamp,One"]
        counts == [9, 1, 1]
        genres == "Folk 2,Live 1"
        dan == ["Rain", null, null, "", "RECORD_UNAVAILABLE"]
        queue == [1, 9]
        sources == [false, "notFound", "notFound"]
    }
})

feature("what a person corrects holds over a new scan, and an undo takes back what is still so", {
    when() {
        const [one, two] = ["One", "Two"].map(title => songCalled(title).mediaItemId)
        const hits = albumCalled("Hits").mediaItemId
        const refused = [
            correct("SAM", [one], {title: "Mine"}),
            correct("CAROL", [one], {title: "Mine"}),
            correct("BOB", [one, two], {title: "Both"}),
            correct("BOB", [one, hits], {releaseYear: 2001}),
            correct("BOB", [one], {trackNum: "many"})
        ].map(code)
        const album = correct("BOB", [hits], {title: "Top Hits", artistName: "Many", genre: "Pop; Dance"})
        const moved = correct("BOB", [one, two], {albumTitle: "Party", albumArtistName: "Various artists"})
        const after = albums("BOB")
        // its files change, and say again what they said
        for (const [n, title] of [
            [1, "One"],
            [2, "Two"]
        ])
            write(
                `Hits/${n}.flac`,
                {TITLE: title + " again", ARTIST: "Zed", ALBUM: "Hits", GENRE: "Rock", TRACKNUMBER: String(n)},
                {seconds: 61}
            )
        scan()
        const kept = songCalled("One again")
        const back = ask("BOB", U + "update#MusicItems", {backList: moved.undoList})
        // an undo names an album of the song's own library, or a title there
        const secret = ask("ERIN", U + "find#MusicTracks").trackList[0]
        const now = correct("BOB", [two], {albumTitle: "Party", albumArtistName: "Various artists"}).undoList[0]
        const row = {...now, was: {albumTitle: {...now.was.albumTitle, albumId: secret.albumId}}}
        ask("BOB", U + "update#MusicItems", {backList: [row]})
        const own = [songCalled("Two again").albumTitle, albums("ERIN")]
        const odd = code(ask("BOB", U + "update#MusicItems", {backList: [{mediaItemId: two, was: "x"}]}))
        const again = correct("BOB", [one], {fileFieldList: ["genre"]})
        read()
        const genres = [one, two].map(mediaItemId => {
            const {trackList} = ask("BOB", U + "get#MusicTrackList", {mediaItemIdList: [mediaItemId]})
            return Array.from(trackList[0].genreList).join()
        })
        return {
            refused,
            after,
            kept: [kept.albumTitle, kept.artistName].join(),
            back: [back.changedCount, back.leftCount, songCalled("One again").albumTitle],
            own,
            odd,
            genres,
            count: again.changedCount
        }
    },
    then({refused, after, kept, back, own, odd, genres, count}) {
        refused == ["PERMISSION_DENIED", "PERMISSION_DENIED", "ONE_TITLE", "KIND_DIFFERS", "NUMBER_UNKNOWN"]
        after == "Blue/Ann Lee/3,Blue (Live)/Ann Lee/1,Old Songs/Ed Moe/1,Party/Various artists/4"
        kept == "Party,Zed"
        back == [2, 0, "Top Hits"]
        own == ["Top Hits", "Hidden/Ann Lee/1"]
        odd == "LIST_UNKNOWN"
        genres == ["Rock", "Dance,Pop"]
        count == 1
    }
})

feature("a playlist is in a person's own order, and who has it hears what its songs' givers may share", {
    when() {
        const ids = ["Rain", "Fog", "Lamp"].map(title => songCalled(title).mediaItemId)
        const make = (who, collectionName) =>
            ask(who, C + "create#MediaCollection", {collectionTypeEnumId: "MctPlaylist", collectionName})
        const {mediaCollectionId} = make("BOB", "Drive")
        const list = parameters => ({mediaCollectionId, ...parameters})
        const put = (who, mediaItemIdList) => ask(who, P + "add#PlaylistItems", list({mediaItemIdList}))
        at.playlist = mediaCollectionId
        // one song twice at once, and an album as its songs
        const added = [put("BOB", [ids[0], ids[1], ids[0]]), put("BOB", [albumCalled("Party").mediaItemId])]
        const first = inPlaylist("BOB", mediaCollectionId)
        const entries = () => Array.from(ask("BOB", P + "get#MediaPlaylist", list()).trackList)
        const move = parameters => ask("BOB", C + "move#CollectionItems", list(parameters))
        const moved = move({itemSeqIdList: [entries()[3].itemSeqId], beforeItemSeqId: entries()[0].itemSeqId})
        const second = inPlaylist("BOB", mediaCollectionId)
        move({backList: moved.undoList, sortEnumId: moved.sortEnumId})
        const out = ask("BOB", C + "remove#CollectionItems", list({entryList: entries().slice(0, 2)}))
        const third = inPlaylist("BOB", mediaCollectionId)
        const back = ask("BOB", C + "restore#CollectionItems", list({removalId: out.removalId}))
        const before = code(ask("DAN", P + "get#MediaPlaylist", list()))
        system(() => {
            share({mediaCollectionId}, "SAM", "Contribute")
            share({mediaCollectionId}, "DAN")
        })
        // Sam sees the song and may not show it: it is there for who sees it anyway
        const sams = put("SAM", [ids[2]])
        const withSams = [inPlaylist("BOB", mediaCollectionId), inPlaylist("DAN", mediaCollectionId)]
        ask("SAM", C + "remove#CollectionItems", list({entryList: sams.undoList}))
        const readers = ask("BOB", P + "get#MediaPlaylist", list()).playlist.readers
        // what somebody else put there stays, and is counted
        const {leftCount} = ask("SAM", C + "remove#CollectionItems", list({entryList: entries().slice(0, 1)}))
        const others = [
            ask("SAM", C + "update#MediaCollection", list({collectionName: "Ours"})),
            ask("ERIN", P + "get#MediaPlaylist", list()),
            make("DAN", "Kept")
        ].map(code)
        ask("BOB", C + "delete#MediaCollection", list())
        const deleted = ["BOB", "DAN"].map(who => code(ask(who, P + "get#PlaylistQueue", list())))
        ask("BOB", C + "restore#MediaCollection", list())
        return {
            first,
            second,
            third,
            fourth: inPlaylist("BOB", mediaCollectionId),
            restored: back.restoredCount,
            before,
            dan: inPlaylist("DAN", mediaCollectionId),
            sams: [sams.addedCount, sams.unsharedCount, ...withSams],
            readers: [readers.personList.length, readers.hasGuest],
            others: [leftCount, ...others],
            deleted,
            queue: ask("BOB", P + "get#PlaylistQueue", list()).entryList.length,
            added: added.map(row => row.addedCount)
        }
    },
    then({first, second, third, fourth, restored, before, dan, sams, readers, others, deleted, queue, added}) {
        first == "Rain,Fog,Rain,Four,Three"
        second == "Four,Rain,Fog,Rain,Three"
        third == "Rain,Four,Three"
        fourth == first
        restored == 2
        before == "RECORD_UNAVAILABLE"
        dan == first
        sams == [1, 1, first + ",Lamp", first]
        readers == [2, true]
        others == [1, "PERMISSION_DENIED", "RECORD_UNAVAILABLE", "PERMISSION_DENIED"]
        deleted == ["RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE"]
        queue == 5
        added == [3, 2]
    }
})

feature("a playlist file goes out and comes back, and what is not found is told as the file says it", {
    when() {
        const {m3uText, fileName} = ask("BOB", P + "export#MediaPlaylist", {mediaCollectionId: at.playlist})
        const lines = m3uText.trim().split("\n")
        const back = ask("BOB", P + "import#MediaPlaylist", {m3uText, collectionName: "Back"})
        // a guest is told no path, and finds the song again by what they are told
        const guests = ask("DAN", P + "export#MediaPlaylist", {mediaCollectionId: at.playlist}).m3uText.split("\n")
        const foreign = [
            "\ufeff#EXTM3U",
            "C:\\Music\\Ann\\Blue\\CD2\\1.flac",
            "file:///home/bob/New/x.flac",
            "#EXTINF:60,Bo - Three",
            "somewhere/else.mp3",
            "#EXTINF:60,Ann Lee - Secret",
            "smith/Hidden.flac",
            "#EXTINF:60,Rain live - Ann Lee",
            "D:/Music/New/live/y.flac",
            "../../etc/passwd",
            "http://example.com/song.mp3"
        ].join("\r\n")
        const other = ask("SAM", P + "import#MediaPlaylist", {m3uText: foreign, fileName: "Old phone.m3u"})
        const none = ask("SAM", P + "import#MediaPlaylist", {m3uText: "nothing.mp3"})
        // the name of a file is no proof, and what it says of the song is
        const doubtful = ["y.flac", "#EXTINF:60,Cy - Other", "Phone/CD1/1.flac", "#EXTINF:200,Rain", "a.mp3"].join("\n")
        const perhaps = ask("SAM", P + "import#MediaPlaylist", {m3uText: doubtful, collectionName: "Maybe"})
        return {
            fileName,
            lines: [lines.length, lines[1], lines[2], lines[3]],
            back: [back.addedCount, inPlaylist("BOB", back.mediaCollectionId)],
            guests: guests[3],
            other: [inPlaylist("SAM", other.mediaCollectionId), Array.from(other.notFoundList).join("|")],
            named: Array.from(
                ask("SAM", P + "get#MediaPlaylists", {onlyToAdd: true}).playlistList,
                row => row.collectionName
            ).join(),
            none: [none.mediaCollectionId, Array.from(none.notFoundList).join()],
            perhaps: [
                perhaps.mediaCollectionId,
                perhaps.collectionName,
                ...Array.from(perhaps.perhapsList, row => `${row.said}=${row.title}`)
            ],
            empty: code(ask("SAM", P + "import#MediaPlaylist", {m3uText: "#EXTM3U"})),
            // an album beside a song that is there twice, and an order that a playlist has not
            twice: ask("BOB", P + "add#PlaylistItems", {
                mediaCollectionId: back.mediaCollectionId,
                mediaItemIdList: [songCalled("Rain"), albumCalled("Party"), songCalled("Rain")].map(row => row.mediaItemId)
            }).addedCount,
            sorted: code(
                ask("BOB", C + "update#MediaCollection", {mediaCollectionId: back.mediaCollectionId, sortEnumId: "MctsTaken"})
            )
        }
    },
    then({fileName, lines, back, guests, other, named, none, perhaps, empty, twice, sorted}) {
        fileName == "Drive.m3u8"
        lines == [12, "#PLAYLIST:Drive", "#EXTINF:60,Ann Lee - Rain", "Ann/Blue/CD1/1.flac"]
        back == [5, "Rain,Fog,Rain,Four,Three"]
        guests == "Ann Lee/1-01 Rain.flac"
        other == ["Snow,Fog,Three,Rain live", "Ann Lee - Secret|../../etc/passwd|http://example.com/song.mp3"]
        named == "Drive,Old phone"
        none == [null, "nothing.mp3"]
        perhaps == [null, "Maybe", "y.flac=Rain live", "Cy - Other=Rain", "Rain=Rain"]
        empty == "NO_SONGS"
        twice == 4
        sorted == "SORT_UNKNOWN"
    }
})

feature("an album whose files get another title is that album still, and its cover stays with its songs", {
    when() {
        const tags = (title, album, artist = "Kay") => ({TITLE: title, ARTIST: artist, ALBUM: album})
        write("Kay/Nets/1.flac", tags("Tide", "Nets"))
        write("Kay/Nets/2.flac", tags("Shoal", "Nets"))
        ec.resource.getLocationReference(DISK + "/Kay/Nets/cover.jpg").putBytes(flac({}))
        // of the same artist with somebody beside, in another folder
        write("Kay/More/3.flac", tags("Buoy", "Nets", "Kay feat. Bo"))
        scan()
        const row = title => system(() => ec.entity.find("mantle.media.MediaItem").condition({title}).one())
        const coverOf = title => {
            const {coverFileId: mediaFileId} = row(title)
            return system(() => ec.entity.find("mantle.media.MediaFile").condition({mediaFileId}).one())?.path
        }
        const {mediaItemId} = row("Nets")
        const before = albums("BOB", {search: "nets"})
        ask("BOB", "MediaItemServices.set#MediaItemUser", {mediaItemIdList: [mediaItemId], isFavorite: true})
        system(() => share({mediaItemId}, "DAN"))
        write("Kay/Nets/1.flac", tags("Tide", "Casting"), {seconds: 61})
        write("Kay/Nets/2.flac", tags("Shoal", "Casting"), {seconds: 61})
        write("Kay/More/3.flac", tags("Buoy", "Casting", "Kay feat. Bo"), {seconds: 61})
        scan()
        const after = [albums("BOB", {search: "kay"}), row("Casting").mediaItemId === mediaItemId, coverOf("Casting")]
        const kept = [albums("BOB", {isFavorite: true}), albums("DAN")]
        const moved = correct(
            "BOB",
            ["Tide", "Shoal", "Buoy"].map(title => songCalled(title).mediaItemId),
            {albumTitle: "Harbor"}
        )
        const named = [albums("BOB", {search: "kay"}), coverOf("Harbor")]
        undo(moved)
        return {before, after, kept, named, back: [albums("DAN", {search: "kay"}), coverOf("Casting")]}
    },
    then({before, after, kept, named, back}) {
        before == "Nets/Kay/3"
        after == ["Casting/Kay/3", true, "Kay/Nets/cover.jpg"]
        kept == ["Casting/Kay/3", "Casting/Kay/3"]
        named == ["Harbor/Kay/3", "Kay/Nets/cover.jpg"]
        back == ["Casting/Kay/3", "Kay/Nets/cover.jpg"]
    }
})

feature("an undo has an album back with who has it, its cover and what people marked, whatever its songs were given to", {
    when() {
        for (const n of [1, 2])
            write(`Gil/${n}.flac`, {TITLE: "Gil " + n, ARTIST: "Gil", ALBUM: "Fins"}, {picture: n === 1 ? "fins" : null})
        scan()
        const {mediaItemId} = itemCalled("Fins")
        ask("BOB", "MediaItemServices.set#MediaItemUser", {mediaItemIdList: [mediaItemId], isFavorite: true})
        system(() => share({mediaItemId}, "DAN"))
        const ids = ["Gil 1", "Gil 2"].map(title => songCalled(title).mediaItemId)
        const cover = itemCalled("Fins").coverFileId
        const stateOf = () => {
            const row = itemCalled("Fins")
            return [row.mediaItemId === mediaItemId, row.coverFileId === cover, albums("DAN", {search: "fins"})].join()
        }
        const hidden = []
        const given = [{albumTitle: "Party", albumArtistName: "Various artists"}, {albumTitle: "Scales"}].map(values => {
            const moved = correct("BOB", ids, values)
            const without = [albums("BOB", {search: "fins"}), albums("DAN", {search: "fins"})].join()
            // nor is it in a list of shares, or to be shared anew
            const {outgoingList} = ask("BOB", "MediaAccessServices.get#MediaShares")
            hidden.push(
                Array.from(outgoingList).some(row => row.mediaItemId === mediaItemId),
                code(ask("BOB", "MediaAccessServices.share#Media", {mediaItemId, userId: id("CAROL")}))
            )
            undo(moved)
            return [without, stateOf()].join("|")
        })
        return {
            given,
            hidden,
            marked: albums("BOB", {isFavorite: true, search: "fins"}),
            scales: albums("BOB", {search: "scales"})
        }
    },
    then({given, hidden, marked, scales}) {
        given == [",|true,true,Fins/Gil/2", ",|true,true,Fins/Gil/2"]
        hidden == [false, "RECORD_UNAVAILABLE", false, "RECORD_UNAVAILABLE"]
        marked == "Fins/Gil/2"
        scales == ""
    }
})

feature(
    "albums whose files change titles with each other are the albums that they were, and a new song waits to come into a shared one",
    {
        when() {
            const tags = (title, album, artist = "Eve") => ({TITLE: title, ARTIST: artist, ALBUM: album})
            const both = (first, second, seconds) => {
                for (const n of [1, 2]) write(`Eve/a/${n}.flac`, tags("Oak " + n, first), {seconds})
                for (const n of [1, 2]) write(`Eve/b/${n}.flac`, tags("Elm " + n, second), {seconds})
            }
            both("North", "South", 60)
            scan()
            const north = itemCalled("North").mediaItemId
            at.northShare = system(() => share({mediaItemId: north}, "DAN"))
            both("South", "North", 61)
            // a new one of the album that has the title now
            write("Eve/c/3.flac", tags("Oak 3", "South"))
            scan()
            const dans = () => songs("DAN", {search: "eve"})
            const swapped = [itemCalled("South").mediaItemId === north, dans()]
            const mediaLibraryId = libraryOf("HOUSE").mediaLibraryId
            const problems = () =>
                Array.from(
                    ask("BOB", "MediaItemServices.get#MediaProblems", {mediaLibraryId, problemKind: "unclear"}).problemList
                )
            const say = isSame => ask("BOB", "MediaItemServices.settle#MediaFile", {shownList: problems(), isSame})
            const asked = problems().map(row => `${row.title}: ${row.message}`)
            const settled = say(true).settledCount
            const after = dans()
            write("Eve/c/4.flac", tags("Oak 4", "South"))
            scan()
            const waits = [problems().length, dans()]
            say(false)
            const own = [albums("BOB", {search: "eve"}), dans()]
            // each of them says the same again
            write("Eve/c/4.flac", tags("Oak 4", "South"), {seconds: 62})
            scan()
            const again = [problems().length, dans()]
            // who performs it is another for all songs of an album that says no artist of its own
            for (const n of [1, 2]) write(`Eve/b/${n}.flac`, tags("Elm " + n, "North", "Fay"), {seconds: 63})
            scan()
            return {swapped, asked, settled, after, waits, own, again, artist: albums("BOB", {search: "north"})}
        },
        then({swapped, asked, settled, after, waits, own, again, artist}) {
            swapped == [true, "Oak 1,Oak 2"]
            asked == ["Oak 3: By its tags it is on South, which others are shown"]
            settled == 1
            after == "Oak 1,Oak 2,Oak 3"
            waits == [1, after]
            own == ["North/Eve/2,South/Eve/3,South/Eve/1", after]
            again == [0, after]
            artist == "North/Fay/2"
        }
    }
)

feature("who may not share with guests says of no song that a guest is to have it, and with the share the question ends", {
    when() {
        write("Eve/a/5.flac", {TITLE: "Oak 5", ARTIST: "Eve", ALBUM: "South"})
        scan()
        system(() => share(libraryOf("HOUSE"), "CAROL", "Manage"))
        const listed = who =>
            Array.from(
                ask(who, "MediaItemServices.get#MediaProblems", {...libraryOf("HOUSE"), problemKind: "unclear"}).problemList
            )
        const texts = ["CAROL", "BOB"].map(who => listed(who)[0].keptText)
        const refused = code(ask("CAROL", "MediaItemServices.settle#MediaFile", {shownList: listed("CAROL"), isSame: true}))
        const before = songs("DAN", {search: "eve"})
        const ended = ask("BOB", "MediaAccessServices.end#MediaShare", {mediaShareId: at.northShare})
        read()
        return {texts, refused, before, ended: ended.error, left: listed("BOB").length, own: albums("BOB", {search: "south"})}
    },
    then({texts, refused, before, ended, left, own}) {
        texts[0].startsWith("A guest has the album") && texts[0].includes("BOB") && texts[1] == null
        refused == "PERMISSION_DENIED"
        before == "Oak 1,Oak 2,Oak 3"
        !ended && left == 0
        own == "South/Eve/4,South/Eve/1"
    }
})
