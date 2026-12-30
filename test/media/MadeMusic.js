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
;({flac})
