// Books made for specs: a small EPUB with what it says of itself, and a PDF of one page. Names and titles are made up. CC0.
const xml = text => String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;")
const PICTURE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
const page = (title, body) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${xml(title)}</title></head><body>${body}</body></html>`
// about: {title, authors, language, isbn, publisher, year, series, place, subjects, description, hasCover, chapters: {name: body}, more: {path: text}, files beside those of the book}
function epub(location, about) {
    const {title, authors = [], language = "en", isbn, publisher, year, series, place, subjects = [], description, hasCover} = about
    const chapters = Object.entries(about.chapters || {One: "<h1>One</h1><p>It rained on the lane.</p>"})
    const tag = (name, value) => (value ? `<dc:${name}>${xml(value)}</dc:${name}>` : "")
    const meta =
        `<dc:identifier id="id">${isbn ? "urn:isbn:" + isbn : "made-" + xml(title)}</dc:identifier>` +
        [tag("title", title), tag("language", language), tag("publisher", publisher), tag("date", year)].join("") +
        [...authors.map(name => tag("creator", name)), ...subjects.map(name => tag("subject", name))].join("") +
        tag("description", description) +
        (series
            ? `<meta property="belongs-to-collection" id="s">${xml(series)}</meta><meta refines="#s" property="collection-type">series</meta><meta refines="#s" property="group-position">${place}</meta>`
            : "")
    const items = chapters.map((none, n) => `<item id="c${n}" href="c${n}.xhtml" media-type="application/xhtml+xml"/>`).join("")
    const contents = chapters.map(([name], n) => `<li><a href="c${n}.xhtml">${xml(name)}</a></li>`).join("")
    const files = {
        mimetype: "application/epub+zip",
        "META-INF/container.xml":
            '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        "book.opf":
            `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${meta}</metadata>` +
            `<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${items}` +
            `${hasCover ? '<item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/>' : ""}</manifest>` +
            `<spine>${chapters.map((none, n) => `<itemref idref="c${n}"/>`).join("")}</spine></package>`,
        "nav.xhtml": page("Contents", `<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc"><ol>${contents}</ol></nav>`),
        ...Object.fromEntries(chapters.map(([name, body], n) => [`c${n}.xhtml`, page(name, body)])),
        ...about.more
    }
    const parts = location + "-parts"
    const entries = Object.entries(files).map(([path, text], n) => {
        ec.resource.getLocationReference(`${parts}/${n}`).putText(text)
        return {path, location: `${parts}/${n}`, stored: path === "mimetype"}
    })
    if (hasCover) {
        ec.resource.getLocationReference(parts + "/cover").putBytes(StringUtilities.base64Decode(PICTURE))
        entries.push({path: "cover.png", location: parts + "/cover", stored: true})
    }
    ec.resource.writeZip(location, entries)
    for (const entry of entries) ec.resource.getLocationReference(entry.location).delete()
    ec.resource.getLocationReference(parts).delete()
}
// One page with one line, plain ASCII
function pdf(location, {title, author, words = "The lane"}) {
    const content = `BT /F1 20 Tf 70 700 Td (${words}) Tj ET`
    const objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
        `<< ${title ? `/Title (${title})` : ""} ${author ? `/Author (${author})` : ""} >>`
    ]
    let out = "%PDF-1.7\n"
    const places = objects.map((body, n) => {
        const at = out.length
        out += `${n + 1} 0 obj\n${body}\nendobj\n`
        return `${String(at).padStart(10, "0")} 00000 n \n`
    })
    const start = out.length
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.join("")}`
    out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${start}\n%%EOF\n`
    ec.resource.getLocationReference(location).putText(out)
}
;({epub, pdf})
