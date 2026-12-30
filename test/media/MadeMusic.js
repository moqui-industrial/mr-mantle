// Sound files made for specs: the header of a FLAC with its tags and a cover, and no sound. Titles and names are made up. CC0.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
const utf8 = text =>
    Array.from(encodeURIComponent(text).matchAll(/%([0-9A-F]{2})|(.)/g), ([, hex, one]) =>
        hex ? parseInt(hex, 16) : one.charCodeAt(0)
    )
const big = (value, size) => Array.from({length: size}, (none, index) => Math.floor(value / 256 ** (size - 1 - index)) % 256)
const little = value => big(value, 4).reverse()
const RATE = 8000
// tags: {TITLE: "Rain", ARTIST: ["Bob", "Carol"]}
function flac(tags, {seconds = 60, picture = null} = {}) {
    const block = (kind, body) => [kind, ...big(body.length, 3), ...body]
    // 8000 a second, one channel of 16 bits
    const info = [...big(0, 10), RATE >> 12, (RATE >> 4) & 255, (RATE & 15) << 4, 0xf0, ...big(seconds * RATE, 4), ...big(0, 16)]
    const comments = Object.entries(tags).flatMap(([name, values]) => [values].flat().map(value => utf8(name + "=" + value)))
    const sized = bytes => [...little(bytes.length), ...bytes]
    const words = [...sized(utf8("made")), ...little(comments.length), ...comments.flatMap(sized)]
    const image = picture ? Array.from(StringUtilities.base64Decode(PNG)).concat(utf8(picture)) : []
    const cover = [...big(3, 4), ...big(9, 4), ...utf8("image/png"), ...big(0, 20), ...big(image.length, 4), ...image]
    return Uint8Array.from([...utf8("fLaC"), ...block(0, info), ...(picture ? block(6, cover) : []), ...block(0x84, words)])
}
// What the specs of music ask and do, on the household's library HOUSE of a fixture (MediaFixture.js) whose files are in a folder, DISK: write a song, scan it, and read who has what
function musicOf({by, id, system, HOME, OTHER, DISK, call}) {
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
    // HOUSE and its disk, which Bob manages, Carol adds to and all of the household has
    function house({library, share, source, libraryOf, GROUP}, excludePatterns = null) {
        library("HOUSE", {organizationPartyId: HOME, mediaKindEnumId: "MlkMusic"})
        share(libraryOf("HOUSE"), "BOB", "Manage")
        share(libraryOf("HOUSE"), "CAROL", "Contribute")
        share(libraryOf("HOUSE"), GROUP)
        connect(source, "HOUSE", "", "BOB", {excludePatterns})
    }
    function connect(source, name, folder, who, more = {}) {
        call("create#moqui.resource.ResourceDrive", {
            driveId: id(name),
            driveName: name,
            driveKindEnumId: "RdkShared",
            rootLocation: "disk://specmusic" + folder,
            ownerUserId: id(who)
        })
        source(name, name, id(name), {connectedByUserId: id(who), ...more})
    }
    return {
        U,
        P,
        C,
        W,
        ask,
        code,
        write,
        read,
        scan,
        albums,
        songs,
        albumCalled,
        songCalled,
        correct,
        inPlaylist,
        itemCalled,
        undo,
        house,
        connect
    }
}
;({flac, musicOf})
