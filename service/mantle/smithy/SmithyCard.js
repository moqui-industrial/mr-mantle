// CC0 plus patent grant. Read a bounded subset of README front matter as inert labels.
// Never resolve YAML tags, anchors, aliases or URLs. Preserve unsupported content in the README.
const labels = {
    pipeline_tag: "Task",
    library_name: "Library",
    license: "License",
    language: "Language",
    base_model: "Base model",
    datasets: "Datasets",
    tags: "Tags"
}
function card(source) {
    const fallback = {body: source, metadata: []}
    const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(source.slice(0, 8193))
    if (!match || match[0].length > 8192) return fallback
    const metadata = []
    const seen = new Set()
    let values
    for (const line of match[1].split(/\r?\n/)) {
        if (!line.trim() || /^\s*#/.test(line)) continue
        const pair = /^([a-z_]+):(?:\s+(.*))?$/.exec(line)
        if (pair) {
            const key = pair[1]
            if (!Object.prototype.hasOwnProperty.call(labels, key) || seen.has(key)) return fallback
            seen.add(key)
            const value = (pair[2] || "").trim()
            values = !value ? [] : /^\[.*\]$/.test(value) ? value.slice(1, -1).split(",") : [value]
            metadata.push({label: labels[key], values})
        } else {
            const item = /^\s*-\s+(.+)$/.exec(line)
            if (!item || !values || values.length >= 16) return fallback
            values.push(item[1])
        }
    }
    for (const row of metadata) {
        if (!row.values.length || row.values.length > 16) return fallback
        row.values = row.values.map(v => v.trim().replace(/^(['"])(.*)\1$/, "$2"))
        if (row.values.some(v => !/^[a-zA-Z0-9][a-zA-Z0-9._+ /-]{0,119}$/.test(v))) return fallback
    }
    return metadata.length ? {body: source.slice(match[0].length), metadata} : fallback
}
;({card})
