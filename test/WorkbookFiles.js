// Small xlsx workbooks for the importers' specs, written as a spreadsheet program saves one: each sheet a list of rows,
// each cell text (an inline string) or a number. xlsx(name, sheets) answers the file's bytes as a binary string, each
// character a byte, for the spec's uploadedFile(name, binary, type, true).
const xml = '<?xml version="1.0" encoding="UTF-8"?>'
const escaped = value => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
const column = index => {
    let name = ""
    for (let left = index + 1; left > 0; left = Math.floor((left - 1) / 26))
        name = String.fromCharCode(65 + ((left - 1) % 26)) + name
    return name
}
function cell(value, ref) {
    if (value == null || value === "") return ""
    if (typeof value === "number") return '<c r="' + ref + '"><v>' + value + "</v></c>"
    return '<c r="' + ref + '" t="inlineStr"><is><t>' + escaped(value) + "</t></is></c>"
}
function sheetXml(rows) {
    const body = rows
        .map(
            (row, r) => '<row r="' + (r + 1) + '">' + row.map((value, c) => cell(value, column(c) + (r + 1))).join("") + "</row>"
        )
        .join("")
    return (
        xml +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
        body +
        "</sheetData></worksheet>"
    )
}
// sheets: [{name, rows: [[cell, ...], ...]}, ...]
function xlsx(name, sheets) {
    const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    const parts = {
        "[Content_Types].xml":
            xml +
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
            '<Default Extension="xml" ContentType="application/xml"/>' +
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
            sheets
                .map(
                    (_, index) =>
                        '<Override PartName="/xl/worksheets/sheet' +
                        (index + 1) +
                        '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
                )
                .join("") +
            "</Types>",
        "_rels/.rels":
            xml +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="' +
            rel +
            '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        "xl/workbook.xml":
            xml +
            '<workbook xmlns="' +
            main +
            '" xmlns:r="' +
            rel +
            '"><sheets>' +
            sheets
                .map(
                    (sheet, index) =>
                        '<sheet name="' + escaped(sheet.name) + '" sheetId="' + (index + 1) + '" r:id="rId' + (index + 1) + '"/>'
                )
                .join("") +
            "</sheets></workbook>",
        "xl/_rels/workbook.xml.rels":
            xml +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            sheets
                .map(
                    (_, index) =>
                        '<Relationship Id="rId' +
                        (index + 1) +
                        '" Type="' +
                        rel +
                        '/worksheet" Target="worksheets/sheet' +
                        (index + 1) +
                        '.xml"/>'
                )
                .join("") +
            "</Relationships>"
    }
    sheets.forEach((sheet, index) => (parts["xl/worksheets/sheet" + (index + 1) + ".xml"] = sheetXml(sheet.rows)))
    const dir = "runtime://tmp/spec-workbook/" + ec.user.randomString(12) + "/"
    const entries = Object.entries(parts).map(([path, text]) => {
        ec.resource.getLocationReference(dir + "parts/" + path).putText(text)
        return {path, location: dir + "parts/" + path, stored: false}
    })
    ec.resource.writeZip(dir + name, entries)
    const stream = ec.resource.getLocationReference(dir + name).openStream()
    let bytes
    try {
        bytes = stream.readAllBytes()
    } finally {
        stream.close()
    }
    let binary = ""
    for (let index = 0; index < bytes.length; index++) binary += String.fromCharCode(bytes[index] & 255)
    return binary
}
const xlsxType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

;({xlsx, xlsxType})
