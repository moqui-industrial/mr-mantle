// Albums of songs whose files or whose words change (service/mantle/media/MediaAlbums.js and MediaSongs.js): an album stays the one that it was, with its cover and who has it, and
// who may put a song into one that a guest has. Bob manages HOUSE, the household's, to which Carol adds. Run: ./moq test mr-mantle --spec MediaAlbums
const prefix = "MMA"
const made = ec.resource.script("component://mr-mantle/test/media/MediaFixture.js").fixture({prefix, call, login})
const {id, system, people, share, libraryOf} = made
const {flac, musicOf} = ec.resource.script("component://mr-mantle/test/media/MadeMusic.js")
const DISK = "runtime://tmp/spec-media-albums"
const music = musicOf({...made, DISK, call})
const {U, ask, code, write, read, scan, albums, songs, songCalled, correct, itemCalled, undo} = music
const at = {}

spec({
    stepwise: true,
    setupSpec() {
        setConf("resource-facade/disk-root[specmusic]@path", ec.factory.getRuntimePath() + "/tmp/spec-media-albums")
        write("Party/1.flac", {TITLE: "Three", ARTIST: "Bo", ALBUM: "Party", COMPILATION: "1"})
        write("Party/2.flac", {TITLE: "Four", ARTIST: "Cy", ALBUM: "Party", COMPILATION: "1"})
        write("Ed Moe/Old Songs/07 - Lamp.flac", {})
        system(() => {
            people()
            music.house(made)
        })
    },
    cleanup() {
        ec.message.clearErrors()
    },
    cleanupSpec() {
        ec.resource.makeChangeSet("runtime://tmp").delete("spec-media-albums").commit(null)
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

feature(
    "a correction puts a song into an album that a guest has only by who may share with guests, and an undo puts it back where it was",
    {
        when() {
            const [lamp, elm] = ["Lamp", "Elm 2"].map(songCalled)
            const mediaItemId = elm.albumId
            system(() => share({mediaItemId}, "DAN"))
            const refused = code(correct("CAROL", [lamp.mediaItemId], {albumTitle: "North", albumArtistName: "Fay"}))
            const isLeft = songCalled("Lamp").albumId === lamp.albumId
            const kept = who => {
                const {albumList} = ask(who, U + "get#SharedAlbums", {mediaItemIdList: [lamp.mediaItemId]})
                return Array.from(albumList, row => row.title + " " + row.artistName)
            }
            const told = [kept("CAROL").includes("North Fay"), kept("BOB").length]
            // she takes one out and has it back, as the same people have the album
            const back = who => code(ask(who, U + "update#MusicItems", {backList: at.moved.undoList}))
            at.moved = correct("CAROL", [elm.mediaItemId], {albumTitle: "Moss"})
            const undone = [back("CAROL"), songs("DAN", {search: "elm"})]
            // but not once a guest has it who had it not
            at.moved = correct("CAROL", [elm.mediaItemId], {albumTitle: "Moss"})
            system(() => share({mediaItemId}, "ERIN", "View", {fromDate: new Date(Date.now() + 1)}))
            const later = [back("CAROL"), songCalled("Elm 2").albumTitle, back("BOB"), songCalled("Elm 2").albumTitle]
            return {refused, isLeft, told, undone, later}
        },
        then({refused, isLeft, told, undone, later}) {
            refused == "PERMISSION_DENIED"
            isLeft
            told == [true, 0]
            undone == [null, "Elm 1,Elm 2"]
            later == ["PERMISSION_DENIED", "Moss", null, "North"]
        }
    }
)
