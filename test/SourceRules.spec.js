// OWASP ASVS 5.0.0: rules of Mantle's scripts that no client can see, read from the source of every script and service of the
// components that are here (mr-mantle, and mr-boss and mr-pass where they are loaded), each feature filed under the
// requirement its name starts with (mr-boss and mr-pass docs/ASVS-Matrix.md).
// Run: ./moq test mr-mantle --spec SourceRules
const ROOTS = ["mr-mantle/script", "mr-mantle/service", "mr-boss/service", "mr-boss/screen", "mr-boss/template", "mr-pass/script", "mr-pass/service", "mr-pass/screen"]
// Each script and service in turn, one text held at a time (together they are past a script's memory); answers how many.
function eachSource(work) {
    let count = 0
    const walk = (directory, path) => {
        for (const child of directory.getDirectoryEntries()) {
            const name = child.getFileName()
            if (child.isDirectory()) walk(child, path + "/" + name)
            else if (/\.(?:js|xml)$/.test(name)) {
                count++
                work(path + "/" + name, child.getText())
            }
        }
    }
    for (const root of ROOTS) {
        const directory = ec.resource.getLocationReference("component://" + root)
        if (directory?.getExists()) walk(directory, root)
    }
    return count
}
const lineOf = (text, at) => text.slice(0, at).split("\n").length

// A link's, a code's or a return key's digest is compared with System.secretEquals, whose time does not tell how much of it
// was right; === stops at the first character that differs. The fields that hold such a digest are named here.
// The control: the reader finds a comparison written with ===, and takes one written with secretEquals.
// Does not prove: a digest kept under another name; a row found by its digest is an index lookup, which this does not read.
const SECRET_FIELDS = "(?:tokenHash|returnKeyHash|credentialHash|optInCodeHash|codeHash|passwordHash|secretHash|clientSecret)"
const FIELD = new RegExp("\\b" + SECRET_FIELDS + "\\b", "g")
// The comparisons of a text that have such a field right before or right after ===, !==, == or !=, but against nothing.
const loose = text => Array.from(text.matchAll(FIELD)).filter(({0: name, index}) => {
    const before = text.slice(Math.max(0, index - 60), index).replace(/[\w.?]*$/, "")
    const after = text.slice(index + name.length, index + name.length + 40)
    const nothing = /^\s*(?:null|undefined|""|'')/
    return (/^\s*[!=]==?/.test(after) && !nothing.test(after.replace(/^\s*[!=]==?/, ""))) || (/[!=]==?\s*$/.test(before) && !/(?:null|undefined)\s*[!=]==?\s*$/.test(before))
})
feature("v5.0.0-11.2.4: a presented token, code or key is compared with its stored digest in constant time", {
    when() {
        const found = []
        let compared = 0
        const files = eachSource((path, text) => {
            if (text.includes("System.secretEquals(")) compared++
            for (const match of loose(text)) {
                const near = text.slice(Math.max(0, match.index - 40), match.index + 40)
                // two rows' stored digests, one of them locked: neither was presented
                if (/locked\.tokenHash !== open\.tokenHash/.test(near)) continue
                found.push(path + ":" + lineOf(text, match.index) + " " + near.trim())
            }
        })
        return {
            files,
            compared,
            found,
            plain: loose("if (row.tokenHash !== digest(value)) return null").length + loose("digest(value) === row.tokenHash").length,
            constant: loose("if (!System.secretEquals(digest(value), row.tokenHash)) return null").length
        }
    },
    then({files, compared, found, plain, constant}) {
        found.join("\n") == ""
        files > 300 && compared >= 7
        // the control
        plain == 2
        constant == 0
    }
})

// A CSV a person downloads opens in a spreadsheet, which runs a cell starting =, +, -, @, a tab or a carriage return. Every
// script that writes one (it doubles the quotes in a cell) guards such a cell, by product/CatalogCsv.js cell or quote or by
// the same rule beside it. The one left out writes a bank's Positive Pay file, whose bytes the bank defines.
// Does not prove: the framework's own CSV (a form's export, its data transfer), which has its tests, nor what a person's
// spreadsheet does with the apostrophe.
const QUOTING = /\.replace\(\/"\/g, ?(?:'""'|`""`|"\\"\\"")\)/
const GUARD = /\^\[=[+@\\\-tr]+\]/
const BANK_FORMAT = ["mr-mantle/service/mantle/ext/account/PositivePayServices.xml"]
feature("v5.0.0-1.2.10: a cell of an exported CSV cannot start a formula", {
    when() {
        const csv = ec.resource.script("component://mr-mantle/service/mantle/product/CatalogCsv.js")
        const unguarded = []
        let writers = 0
        eachSource((path, text) => {
            if (!QUOTING.test(text)) return
            writers++
            if (!GUARD.test(text) && !BANK_FORMAT.includes(path)) unguarded.push(path)
        })
        return {
            writers,
            unguarded,
            cells: ['=HYPERLINK("http://x.example","a")', "+cmd|' /C calc'!A0", "-2+3", "@SUM(A1)", "\t=1", "\r=1"].map(csv.cell),
            plain: ["-12.50", "+1 (801) 555-8123", "Acme, Inc.", "a \"b\"", "a-b", null].map(csv.cell),
            quoted: [csv.quote("=1"), csv.quote("-3")]
        }
    },
    then({writers, unguarded, cells, plain, quoted}) {
        unguarded.join("\n") == ""
        writers >= 9
        cells.every(cell => cell.replace(/^"/, "").startsWith("'"))
        // the control: a number, a telephone number and other text are as they were
        plain == ["-12.50", "+1 (801) 555-8123", '"Acme, Inc."', '"a ""b"""', "a-b", ""]
        quoted == ['"\'=1"', '"-3"']
    }
})
