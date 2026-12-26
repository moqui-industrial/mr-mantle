// OWASP ASVS 5.0.0: rules of Mantle's scripts that no client can see, read from the source of every script and service of the
// components that are here (mr-mantle, and mr-boss and mr-pass where they are loaded), each feature filed under the
// requirement its name starts with (mr-boss and mr-pass docs/ASVS-Matrix.md).
// Run: ./moq test mr-mantle --spec SourceRules
const ROOTS = ["mr-mantle/script", "mr-mantle/service", "mr-boss/service", "mr-boss/screen", "mr-boss/template", "mr-pass/script", "mr-pass/service", "mr-pass/screen"]
// Each script and service in turn, one text held at a time (together they are past a script's memory); answers how many.
function eachSource(work, roots = ROOTS, files = /\.(?:js|xml)$/) {
    let count = 0
    const walk = (directory, path) => {
        for (const child of directory.getDirectoryEntries()) {
            const name = child.getFileName()
            if (child.isDirectory()) walk(child, path + "/" + name)
            else if (files.test(name)) {
                count++
                work(path + "/" + name, child.getText())
            }
        }
    }
    for (const root of roots) {
        const directory = ec.resource.getLocationReference("component://" + root)
        if (directory?.getExists()) walk(directory, root)
    }
    return count
}
const lineOf = (text, at) => text.slice(0, at).split("\n").length

// A link's, a code's or a return key's digest is compared with System.secretEquals, whose time does not tell how much of it
// was right; === stops at the first character that differs. The fields that hold such a digest are named here.
// The control: the reader finds a comparison written with ===, and takes one written with secretEquals.
// Does not prove: a digest kept in a field of another name; a row found by its digest is an index lookup, which this does
// not read.
const SECRET_FIELDS = "(?:tokenHash|returnKeyHash|credentialHash|optInCodeHash|codeHash|passwordHash|secretHash|clientSecret)"
const FIELD = new RegExp("\\b" + SECRET_FIELDS + "\\b", "g")
// The names a text gives such a field's value: const kept = row.tokenHash, {tokenHash: kept} = row.
const COPIED = new RegExp("(?:const|let|var)\\s+(\\w+)\\s*=\\s*[\\w.?()]*\\." + SECRET_FIELDS + "\\b(?!\\s*[!=(])|\\b" + SECRET_FIELDS + ":\\s*(\\w+)\\s*(?:,[^{}]*)?\\}\\s*=(?!=)", "g")
const namesOf = text => Array.from(text.matchAll(COPIED)).map(([, one, other]) => one || other)
// The comparisons of a text that have such a field, or a name for its value, right before or right after ===, !==, == or !=,
// but against nothing.
const loose = text => [FIELD, ...namesOf(text).map(name => new RegExp("(?<![\\w.])" + name + "\\b(?!\\s*[.(:])", "g"))].flatMap(names => Array.from(text.matchAll(names))).filter(({0: name, index}) => {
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
            plain: [
                "if (row.tokenHash !== digest(value)) return null", "digest(value) === row.tokenHash",
                "const kept = row?.tokenHash\nif (kept !== digest(value)) return null", "const {tokenHash: kept} = row\nreturn digest(value) === kept",
                "const given = digest(value), row = one(T, {id})\nconst held = row.returnKeyHash\nif (given == held) return row"
            ].filter(text => !loose(text).length),
            constant: loose("if (!System.secretEquals(digest(value), row.tokenHash)) return null").length + loose("const kept = row.tokenHash\nif (kept == null || !System.secretEquals(digest(value), kept)) return null").length
        }
    },
    then({files, compared, found, plain, constant}) {
        found.join("\n") == ""
        files > 300 && compared >= 7
        // the control
        plain.join("\n") == ""
        constant == 0
    }
})

// A CSV a person downloads opens in a spreadsheet, which runs a cell starting =, +, -, @, a tab or a carriage return. Every
// script that writes one (it would double the quotes in a cell) writes its cells by product/CatalogCsv.js cell or quote, the
// one place that guards such a cell. The one left out writes a bank's Positive Pay file, whose bytes the bank defines. An
// importer takes the apostrophe off, so what was exported comes back as it was.
// Does not prove: the framework's own CSV (a form's export, its data transfer), which has its tests, nor what a person's
// spreadsheet does with the apostrophe.
const QUOTING = /\.replace\(\/"\/g, ?(?:'""'|`""`|"\\"\\"")\)/
// a script that reads CSV by itself, and those whose files are not such exports: a bank's statement, a site's redirects (paths)
const READING = /\bquoted = true|\bparseDelimited\(/
const FOREIGN = ["mr-mantle/service/mantle/account/BankReconciliation.js", "mr-mantle/service/mantle/smithy/SmithySite.js"]
const WRITERS = ["mr-mantle/service/mantle/product/CatalogCsv.js", "mr-mantle/service/mantle/ext/account/PositivePayServices.xml"]
feature("v5.0.0-1.2.10: a cell of an exported CSV cannot start a formula", {
    when() {
        const csv = ec.resource.script("component://mr-mantle/service/mantle/product/CatalogCsv.js")
        const own = []
        let users = 0
        let readers = 0
        eachSource((path, text) => {
            if (text.includes("CatalogCsv.js")) users++
            if (QUOTING.test(text) && !WRITERS.includes(path)) own.push(path)
            if (READING.test(text) && !FOREIGN.includes(path)) {
                readers++
                if (!text.includes("unguarded(")) own.push(path + " reads a cell with its apostrophe")
            }
        })
        const back = value => csv.parse("a,b\n" + csv.cell(value) + ",1").rows[0].sourceValues.a
        const texts = ["=1+1", "+cmd|' /C calc'!A0", "-2+3", "@x", "\t=1", "'=1", "''-x", "'plain", "-5%", "-12.50", "it's", "plain"]
        return {
            users,
            readers,
            own,
            texts,
            back: texts.map(back),
            cells: ['=HYPERLINK("http://x.example","a")', "+cmd|' /C calc'!A0", "-2+3", "@SUM(A1)", "\t=1", "\r=1"].map(csv.cell),
            numbers: ["-1,234.50", "-1.234,50", "-5%", "+2.5 %", "+1 (801) 555-8123 x204", "+1 801 555 8123 ext. 7"].filter(value => csv.cell(value).replace(/"/g, "") !== value),
            plain: ["-12.50", "+1 (801) 555-8123", "Acme, Inc.", "a \"b\"", "a-b", null].map(csv.cell),
            quoted: [csv.quote("=1"), csv.quote("-3")]
        }
    },
    then({users, readers, own, texts, back, cells, numbers, plain, quoted}) {
        own.join("\n") == ""
        users >= 20 && readers >= 7
        cells.every(cell => cell.replace(/^"/, "").startsWith("'"))
        // the control: a number, a percentage, a telephone number and other text are as they were
        numbers.join("; ") == ""
        plain == ["-12.50", "+1 (801) 555-8123", '"Acme, Inc."', '"a ""b"""', "a-b", ""]
        quoted == ['"\'=1"', '"-3"']
        // and an importer reads back the text that was exported
        back == texts
    }
})

// A user or instance preference is stored as it is written and a page can be answered it, so no key, token or password is one: a
// secret is in an encrypted field (a connection's, SystemMessageRemote) or the conf. A site key, which every visitor's browser
// gets, and the keymap are none.
// The control: the reader finds the reads it looks for.
// Does not prove: that a deployment sets no secret as a preference of its own, nor the framework's own scripts.
const PREFERENCE = /(?:get|set)Preference\(\s*["'`]([^"'`]*(?:key|token|secret|passw|credential)[^"'`]*)["'`]/gi
const secretPreferences = text => Array.from(text.matchAll(PREFERENCE)).map(match => match[1]).filter(name => !/site.key$|^KEYMAP$/i.test(name))
feature("v5.0.0-13.3.1: no script or service of the applications keeps a secret as a preference", {
    when() {
        const found = []
        let readers = 0
        eachSource((path, text) => {
            if (/[gs]etPreference\(/.test(text)) readers++
            for (const name of secretPreferences(text)) found.push(path + " " + name)
        })
        return {found, readers, control: secretPreferences("ec.user.getPreference('google.cloud.api.key'); setPreference(\"gateway.token\", x); getPreference('KEYMAP')")}
    },
    then({found, readers, control}) {
        found.join("\n") == ""
        readers > 5
        control == ["google.cloud.api.key", "gateway.token"]
    }
})

// A page of BOSS or PASS loads its scripts, styles, frames, fonts and images from its own server: a load from another host
// would tell that host who reads which page. This reads every screen, template, island and style of the two for one. The one
// there is, Google's reCAPTCHA on BOSS's public request form, is loaded only when the deployment set its keys and the form
// asks for it (RequestIntake.qvue renderCaptcha).
// The control: the reader finds each way to write such a load.
// Does not prove: what a theme package or a post brings (the theme's and the forum's own cleaning, ForumStaffRules
// "SEC-PSF-81: ..."), nor the page policy that refuses such a load in the browser (the framework's V3 rows).
const LOADS = [
    /<(?:script|iframe|img|link|source|video|audio|embed|q-img)\b[^>]{0,200}?\b(?:src|href)\s*=\s*["'](?:https?:)?\/\/[\w.-]+/gi,
    /\.src\s*=\s*["'`]https?:\/\/[\w.-]+/g,
    // a style's url(), not a script's buildUrl("//App/Screen")
    /(?<![A-Za-z.])url\(\s*["']?(?:https?:)?\/\/[\w.-]+/g,
    /@import\s+["'](?:https?:)?\/\/[\w.-]+/gi,
    /\b(?:import\(|importScripts\(|from )\s*["']https?:\/\/[\w.-]+/g,
    /\b(?:fetch|sendBeacon)\(\s*["'`]https?:\/\/[\w.-]+/g
]
const loadsOf = text => LOADS.flatMap(load => Array.from(text.matchAll(load)).map(([found]) => found))
feature("v5.0.0-14.2.3: a BOSS or PASS page loads nothing from another host, but the CAPTCHA a request form asks for", {
    when() {
        const found = []
        const pages = eachSource((path, text) => {
            if (!/https?:|url\(|\/\//.test(text)) return
            for (const load of loadsOf(text)) found.push(path + " " + load)
        }, ["mr-boss/screen", "mr-boss/template", "mr-pass/screen", "mr-pass/theme"], /\.(?:js|xml|fancy|qvue|css|html)$/)
        return {
            pages,
            found: found.filter(line => !(line.startsWith("mr-boss/screen/RequestIntake.qvue") && line.endsWith("https://www.google.com"))),
            control: [
                '<script src="https://cdn.example/x.js">', '<link rel="stylesheet" href="//cdn.example/x.css">', "s.src = 'https://t.example/p.js'",
                "background: url(https://t.example/p.png)", '@import "https://t.example/x.css"', "await import('https://t.example/x.js')", "fetch('https://t.example/hit')"
            ].map(text => loadsOf(text).length),
            own: loadsOf('<script src="/assets/pass/x.js"></script> <a href="https://moqui.org">x</a>').length
        }
    },
    then({pages, found, control, own}) {
        found.join("\n") == ""
        // the control: both components' pages were read when they are loaded, and each way is found
        pages == 0 || pages > 200
        control.every(count => count == 1)
        own == 0
    }
})

// JavaScript's == and != convert their operands before they compare ("0" == 0, ["Y"] == "Y"); the scripts, the client
// pages, the XML actions, the expressions of screens and the templates of BOSS and Mantle compare with === and !== only, but
// against null, where == null also takes undefined, by intent. PASS's own are in mr-pass SourceRules.
const looseComparisons = text => {
    const found = []
    for (const operator of ["==", "!="])
        for (let at = text.indexOf(operator); at >= 0; at = text.indexOf(operator, at + 2)) {
            const before = text[at - 1] || " "
            // === and !== are strict; <=, >= and => are no equality
            if ("=!<>".includes(before) || text[at + 2] === "=") continue
            // an entity condition's operator, written as a string
            if (`"'`.includes(before) && text[at + 2] === before) continue
            if (/\bnull\s*$/.test(text.slice(Math.max(0, at - 12), at)) || /^\s*null\b/.test(text.slice(at + 2, at + 14))) continue
            found.push(at)
        }
    return found
}
// A comment of an XML file or a template, its lines kept. What a page says of a formula's own operators is no comparison.
const uncommented = text => text.replace(/<!--[^]*?-->|<#--[^]*?-->/g, comment => comment.replace(/[^\n]/g, " ")).replace("&gt;= == != with and", "")
feature("v5.0.0-15.3.5: what BOSS and Mantle run compares strictly: no loose == or != but against null", {
    when() {
        const found = []
        const counts = {js: 0, qvue: 0, xml: 0, fancy: 0}
        eachSource(
            (path, text) => {
                const kind = path.slice(path.lastIndexOf(".") + 1)
                counts[kind]++
                if (!text.includes("==") && !text.includes("!=")) return
                for (const at of looseComparisons(kind === "xml" || kind === "fancy" ? uncommented(text) : text))
                    found.push(path + ":" + lineOf(text, at) + " " + text.slice(Math.max(0, at - 30), at + 30).trim())
            },
            ["mr-mantle/script", "mr-mantle/service", "mr-mantle/entity", "mr-mantle/data", "mr-mantle/template", "mr-mantle/screen",
                "mr-boss/service", "mr-boss/screen", "mr-boss/template", "mr-boss/entity", "mr-boss/data"],
            /\.(?:js|qvue|xml|fancy)$/
        )
        return {
            counts,
            found,
            control: ["a == b", "a != 'x'", "n == 0", '<if condition="a &amp;&amp; b == \'x\'"/>'].map(text => looseComparisons(uncommented(text)).length),
            strict: ["a === b", "a !== b", "a == null", "null != a", "a >= b", 'condition("x", "!=", y)', "<!-- a == b -->"].map(text => looseComparisons(uncommented(text)).length)
        }
    },
    then({counts, found, control, strict}) {
        found.join("\n") == ""
        // the control: the files were read, and a loose comparison is found where there is one
        counts.js + counts.qvue > 300 && counts.xml > 1000 && counts.fancy > 10
        control.every(count => count == 1)
        strict.every(count => count == 0)
    }
})

// A host or an origin is read out of an address by the parser that an outbound call uses (WebUtilities.urlParts, by
// other/WebAddress.js and mr-pass service/pass/WebAddress.js), not by a pattern, which reads user@host, a backslash, an IPv6
// address or upper case another way than the call or the browser that goes there. A pattern that reads one goes on after
// scheme:// into the host: with a class that stops at the /, a class of a host's own characters, or the host written out. One
// that asks for the scheme only, or for an address with no space or quote in it, decides nothing by the host.
// The control: the reader finds each such pattern, and takes those that read no host.
// Does not prove: a host taken by split or indexOf; the browser's own scripts, which have new URL.
const HOST_READ = /(?:https?\??|webcal|grpcs?\??|\*|\+)\)*:\\\/\\\/(?:\((?:\?[:=!])?)*(?:\[\^[^\]]*\/|\[(?!\^)|\\\[|\w)/g
const hostReads = text => Array.from(text.matchAll(HOST_READ))
const HOST_READ_ALLOWED = {
    // the reader itself, which asks for scheme://
    "mr-mantle/service/mantle/other/WebAddress.js": /^const SCHEME = /,
    "mr-pass/service/pass/WebAddress.js": /^const SCHEME = /,
    // finds the tracking links in a message; whose each is addressOf decides
    "mr-mantle/service/mantle/marketing/MarketingTracking.js": /linkPattern = /,
    // what takes a credential out of a text or masks an address that is shown
    "mr-mantle/service/mantle/smithy/SmithyGit.js": /const found = \/\^\(\[A-Za-z\]/,
    "mr-mantle/service/mantle/smithy/SmithyImport.js": /\.replace\(\/\(https\?:/,
    // the first line of a Git LFS pointer file, which looks like an address
    "mr-mantle/service/mantle/smithy/Smithy.js": /version https:/,
    // a search box where a whole github.com address may be pasted
    "mr-pass/screen/Smithy/GitHubSync.js": /const q = term/
}
const addressReader = () => ec.resource.script("component://mr-mantle/service/mantle/other/WebAddress.js")
feature("v5.0.0-1.5.3: no script of the applications reads the host of an address by a pattern of its own", {
    when() {
        const found = []
        const allowed = new Set()
        const files = eachSource(
            (path, text) => {
                for (const {index} of hostReads(text)) {
                    const line = text.slice(text.lastIndexOf("\n", index) + 1, (text + "\n").indexOf("\n", index)).trim()
                    if (HOST_READ_ALLOWED[path]?.test(line)) allowed.add(path)
                    else found.push(path + ":" + lineOf(text, index) + " " + line.slice(0, 120))
                }
            },
            [...ROOTS, "mr-mantle/template", "mr-marble/service", "mr-marble/screen"]
        )
        return {
            files,
            found,
            allowed: allowed.size,
            control: [
                "/^https?:\\/\\/([^/:]+)/.exec(url)",
                "/^https:\\/\\/[A-Za-z0-9.-]+(?::\\d+)?/.test(url)",
                "/^(https|webcal):\\/\\/([^\\/?#:@]+)/i",
                "/^https:\\/\\/(accept|test)\\.pay\\.example\\//",
                "/^(https?|grpcs?):\\/\\/(\\[[^\\]]+\\]|[^/:?#]+)/",
                "/^https?:\\/\\/(localhost|127\\.0\\.0\\.1)/"
            ].filter(text => !hostReads(text).length),
            plain: [
                "/^https?:\\/\\//i.test(url)",
                "/^https:\\/\\/[^\\s\"'<>]+$/",
                "/^component:\\/\\/[\\w.-]+\\//",
                "/^(https:\\/\\/|\\/(?!\\/))/"
            ].filter(text => hostReads(text).length)
        }
    },
    then({files, found, allowed, control, plain}) {
        found.join("\n") == ""
        files > 300 && allowed >= 5
        // the control
        control.join("\n") == ""
        plain.join("\n") == ""
    }
})
feature("v5.0.0-1.5.3: a hostile address is read as the call that goes there reads it, or refused", {
    when() {
        const {addressOf, hostOf, policyOrigin, noReplyAt, hasUserInfo, WEB} = addressReader()
        // PASS has the same reader in its own component, since a frontend has no Mantle
        const own = "component://mr-pass/service/pass/WebAddress.js"
        const pass = ec.resource.getLocationReference(own).getExists() ? ec.resource.script(own) : null
        const apart = []
        const read = (value, schemes) => {
            const address = addressOf(value, schemes)
            if (pass && JSON.stringify(pass.addressOf(value, schemes)) !== JSON.stringify(address)) apart.push(value)
            return address
        }
        return {
            apart,
            refused: [
                "https://shop.example@evil.example/",
                "https://user:pw@shop.example/",
                "https://@shop.example/",
                "https://evil.example\\@shop.example/",
                "https://shop.example\\.evil.example/",
                "https:\\\\evil.example/",
                "https:evil.example",
                "//evil.example/",
                "/path",
                "javascript:alert(1)",
                "http://shop.example/",
                "https://shop.example/a b",
                'https://shop.example/"x',
                "https://shop.example/<x>",
                "https://ev\til.example/",
                "https:///shop.example",
                "https://",
                "",
                null
            ].filter(value => read(value) !== null),
            hosts: [
                "HTTPS://Shop.EXAMPLE/A",
                "https://[::1]:8443/x",
                "http://0x7f.1/",
                "https://shop%2eexample/",
                "https://shop.example?@x",
                "https://shop.example#@evil.example"
            ].map(value => hostOf(value)),
            origins: [
                "https://shop.example:443/x",
                "https://shop.example:8443",
                "http://shop.example:80",
                "https://[::1]:443/"
            ].map(value => read(value, WEB).origin),
            raw: (({tail, path}) => ({tail, path}))(read("https://shop.example/a/../qapps/É?q=É#x")),
            policy: [
                policyOrigin("https://cdn.example/x.png"),
                policyOrigin("https://cdn.example;sandbox/x.png"),
                policyOrigin("https://[::1]/x")
            ],
            mail: [noReplyAt("https://Shop.example:8443/x"), noReplyAt("https://[::1]/"), noReplyAt(null)],
            named: [
                "https://git@host.example/x",
                "https:\\\\user:pw@host.example/x",
                "ssh://git@host.example/x",
                "https://host .example@x"
            ].map(value => hasUserInfo(value)),
            unnamed: ["https://host.example/@scope/x", "https://host.example?a=@b"].map(value => hasUserInfo(value))
        }
    },
    then({apart, refused, hosts, origins, raw, policy, mail, named, unnamed}) {
        refused == []
        // the controls: plain addresses are read, each as the parser of a call reads it
        hosts == ["shop.example", "::1", "127.0.0.1", "shop.example", "shop.example", "shop.example"]
        origins == ["https://shop.example", "https://shop.example:8443", "http://shop.example", "https://[::1]"]
        raw.tail == "/a/../qapps/É?q=É#x"
        raw.path == "/qapps/%C3%89"
        policy == ["https://cdn.example", null, null]
        mail == ["no-reply@shop.example", null, null]
        named.every(Boolean)
        !unnamed.some(Boolean)
        apart == []
    }
})
