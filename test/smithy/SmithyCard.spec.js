const card = text => ec.resource.script("component://mr-mantle/service/mantle/smithy/SmithyCard.js").card(text)
feature("card labels accept bounded plain text, lists and quoted names", {
    when() {
        return card("---\r\nlicense: 'apache-2.0'\r\nlanguage:\r\n- en\r\n- zh\r\ntags: [text, small]\r\n---\r\n# Readme")
    },
    then({metadata, body}) {
        body == "# Readme"
        metadata[0].values[0] == "apache-2.0"
        metadata[1].values.join() == "en,zh"
        metadata[2].values.join() == "text,small"
    }
})
feature("unsafe, ambiguous, oversized and unsupported headers stay ordinary Markdown", {
    when() {
        const headers = ["license: !tag x", "license: a\nlicense: b", "constructor: q", "tags: &alias", "tags: *alias",
            "language: <img>", "license: " + "x".repeat(9000), "extra: value"]
        return {unchanged: headers.every(header => {
            const text = "---\n" + header + "\n---\nBody"
            return card(text).body === text && card(text).metadata.length === 0
        })}
    },
    then({unchanged}) {
        unchanged === true
    }
})
