// The data classes and input rules of docs/security against the entities and services they describe (ASVS 14.1.1 and 2.1.1 in
// mr-boss's and mr-pass's docs/ASVS-Matrix.md), so that an encrypted field added to an entity, or a format taken off a
// parameter, fails here until its document says so.
// Does not prove: that a field in the table is read by those the table names, or that every sensitive field is in it.
// Run: ./moq test mr-mantle --spec SecurityDocuments
const document = name => ec.resource.getLocationReference("component://mr-mantle/docs/security/" + name).getText()
const withoutComments = text => text.replace(/<!--[\s\S]*?-->/g, "")
function eachFile(root, work) {
    const walk = directory => {
        for (const child of directory.getDirectoryEntries()) {
            if (child.isDirectory()) walk(child)
            else if (child.getFileName().endsWith(".xml")) work(withoutComments(child.getText()))
        }
    }
    walk(ec.resource.getLocationReference("component://mr-mantle/" + root))
}

feature("the data classes name every encrypted field of the model, and only fields it has", {
    when() {
        const page = document("Data-Classes.md")
        const named = new Set(Array.from(page.matchAll(/`([A-Z]\w+\.[a-z]\w+)`/g)).map(([, name]) => name))
        const fields = new Set()
        const encrypted = new Set()
        eachFile("entity", text => {
            let entity = ""
            for (const [tag, name] of text.matchAll(/<(?:extend-)?entity\s[^>]*?entity-name="([^"]+)"|<field\s[^>]*>/g)) {
                if (name) entity = name.split(".").pop()
                else {
                    const field = entity + "." + tag.match(/\sname="([^"]+)"/)[1]
                    fields.add(field)
                    if (tag.includes('encrypt="true"')) encrypted.add(field)
                }
            }
        })
        return {
            encrypted: encrypted.size,
            unnamed: [...encrypted].filter(name => !named.has(name)),
            absent: [...named].filter(name => !fields.has(name)),
            // a field the page says is not encrypted is not
            nowEncrypted: page
                .split("\n")
                .filter(line => /\|\s*(?:\*\*)?Not encrypted/.test(line))
                .flatMap(line => Array.from(line.split("|")[1].matchAll(/`([A-Z]\w+\.[a-z]\w+)`/g)).map(([, name]) => name))
                .filter(name => encrypted.has(name))
        }
    },
    then({encrypted, unnamed, absent, nowEncrypted}) {
        encrypted > 8
        unnamed == []
        absent == []
        nowEncrypted == []
    }
})

feature("the services the input rules name check the format they state", {
    when() {
        const FORMATS = {"text-email": "<text-email", "text-url": "<text-url", "credit-card": "<credit-card"}
        const services = {}
        eachFile("service", text => {
            for (const [, tag, body] of text.matchAll(/<service\s([^>]*?)>([\s\S]*?)<\/service>/g)) {
                const verb = tag.match(/verb="([^"]+)"/)?.[1]
                const noun = tag.match(/noun="([^"]+)"/)?.[1]
                if (noun) services[verb + "#" + noun] = (services[verb + "#" + noun] || "") + body
            }
        })
        const wrong = []
        let checked = 0
        for (const row of document("Input-Rules.md").split("\n").filter(line => line.startsWith("|"))) {
            const [, , rule, by] = row.split("|")
            const format = Object.keys(FORMATS).find(name => rule?.includes("`" + name + "`"))
            if (!format) continue
            for (const [, name] of by.matchAll(/`(\w+#\w+)`/g)) {
                checked++
                if (!services[name]?.includes(FORMATS[format])) wrong.push(name + " has no " + format)
            }
        }
        return {checked, wrong}
    },
    then({checked, wrong}) {
        checked >= 8
        wrong == []
    }
})
