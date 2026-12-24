// Reads what the text of a commit or of a merge request says of work items, as text: nothing in it is run or made into a pattern.
//
// - PROJ-12 as a word names an item, where the part before the dash is the key of a project given.
// - A word before it asks for a status (Fixes PROJ-12): a word of the item's project, which words answers. It holds for the
//   items after it too, with a comma, a semicolon, & or "and" between them (Fixes PROJ-12, PROJ-13), each by its own project's
//   words.
// - @2h after an item is time spent on it, with a unit: @1h30, @1h30m, @90m, @1.5h, @1,5h or @1:30.
const KEYS_READ = 50
const KEY = /[A-Za-z0-9][A-Za-z0-9_-]*/g
const TIME = /\s+@(\d{1,3}:\d{2}|\d{1,3}(?:[.,]\d{1,2})?h(?:\d{1,2}m?)?|\d{1,4}m)(?![A-Za-z0-9_:]|[.,]\d)/y
const BETWEEN = /^\s*(?:[,;&，；、]\s*(?:and\s+)?|and\s+)$/i
// what may stand between a word and the item it is for: Fixes: PROJ-12, Closes [PROJ-12]
const AFTER_WORD = /[\s:：#(["'*_`-]*$/
// a letter or digit of a script that parts its words; one of Han, Kana or Hangul before a word is another word
const PARTED = /(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])[\p{L}\p{N}_]$/u

// The hours of a time as commits have it, null for none.
function hoursOf(text) {
    const value = String(text ?? "")
        .trim()
        .toLowerCase()
    const [, clockHours, clockMinutes] = /^(\d{1,3}):([0-5]\d)$/.exec(value) || []
    if (clockHours) return Number(clockHours) + Number(clockMinutes) / 60
    const [, hours, minutes] = /^(?:(\d{1,3}(?:[.,]\d{1,2})?)h)?(?:(\d{1,4})m?)?$/.exec(value) || []
    if (hours == null && !(minutes != null && value.endsWith("m"))) return null
    return Number((hours ?? "0").replace(",", ".")) + Number(minutes ?? 0) / 60
}
// The word that text ends in, of those given (lower case), the longest when several do; null for none.
function wordBefore(text, words) {
    const lead = text.replace(AFTER_WORD, "").toLowerCase()
    if (lead === text.toLowerCase() && PARTED.test(lead)) return null
    const ends = words.filter(word => lead.endsWith(word) && !(PARTED.test(word.slice(0, 1)) && PARTED.test(lead.slice(0, -word.length))))
    return ends.sort((one, other) => other.length - one.length)[0] ?? null
}
// The items a text names, in order, each once: {id, statusId (what the last word before it asks for, or null), hours (or null)}.
// projectIds are the projects whose items it may name, and words(projectId) a map of their words, in lower case, to statuses.
function read(text, projectIds, words) {
    const source = String(text ?? "")
    const projects = new Set(projectIds ?? [])
    const items = new Map()
    let end = null
    let lead = ""
    let count = 0
    KEY.lastIndex = 0
    for (let match = KEY.exec(source); match && count < KEYS_READ; match = KEY.exec(source)) {
        const id = match[0].replace(/[-_]+$/, "")
        const projectId = id.slice(0, Math.max(0, id.indexOf("-")))
        if (!projects.has(projectId)) continue
        count++
        if (end == null || !BETWEEN.test(source.slice(end, match.index))) lead = source.slice(Math.max(0, match.index - 60), match.index)
        const asked = words(projectId)
        const statusId = asked.get(wordBefore(lead, Array.from(asked.keys()))) ?? null
        end = match.index + id.length
        TIME.lastIndex = end
        const time = TIME.exec(source)
        if (time) end = KEY.lastIndex = TIME.lastIndex
        const item = items.get(id) || {id, statusId: null, hours: null}
        item.statusId = statusId ?? item.statusId
        if (time) item.hours = (item.hours ?? 0) + hoursOf(time[1])
        items.set(id, item)
    }
    return Array.from(items.values())
}

;({read, hoursOf})
