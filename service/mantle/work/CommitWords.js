// The words that ask for a status of a work item in a commit or a merge request (Fixes PROJ-12), each organization's
// (WorkCommitWord); one that has none of its own has the nine that complete an item. Statuses are those of the flows that projects
// may take (WorkRules.js); an item whose own flow has no such move from where it is stays, and who pushed is told.
//
// Reads and writes past the user's grants and filters: the callers have checked who may (mr-boss Settings › Code).
const {find, blank, statusText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const rules = ec.resource.script("component://mr-mantle/service/mantle/work/WorkRules.js")
const WORD = "mantle.work.effort.WorkCommitWord"
const OWN = ["fix", "fixes", "fixed", "close", "closes", "closed", "resolve", "resolves", "resolved"]
const MOST = 100
const L = (text, values) => ec.resource.expand(text, "", values || {})
const own = organizationPartyId => Array.from(find(WORD, {organizationPartyId}).useCache(true).orderBy("word").list())
// An organization's words, {word, statusId}, in the order of the letters.
function wordsOf(organizationPartyId) {
    const rows = blank(organizationPartyId) ? [] : own(organizationPartyId)
    return rows.length ? rows.map(({word, statusId}) => ({word, statusId})) : OWN.map(word => ({word, statusId: "WeComplete"}))
}
// The statuses a word may ask for, in the order of the flows.
const statuses = () => Array.from(new Set(rules.choices().flatMap(({statusFlowId}) => rules.statusesOf(statusFlowId))))
function write(action, organizationPartyId, fields) {
    ec.service
        .sync()
        .name(action + "#" + WORD)
        .parameters({organizationPartyId, ...fields})
        .disableAuthz()
        .call()
}
// Gives a word its status, or takes the word away (no status); an error for what is no word or no status. The words an
// organization has from the start become its own with its first change.
function save(organizationPartyId, text, statusId) {
    const refuse = (message, values) => ec.message.addError(L(message, values))
    const word = String(text ?? "")
        .normalize("NFC")
        .trim()
        .toLowerCase()
    if (!/^[\p{L}\p{M}]{2,30}$/u.test(word) || word === "and") return refuse("${word} is not a word for commits: 2 to 30 letters", {word})
    if (statusId && !statuses().includes(statusId)) return refuse("${status} is not a status of a work item", {status: statusText(statusId) || statusId})
    // one change of an organization's words at a time
    find("mantle.party.Party", {partyId: organizationPartyId}).forUpdate(true).one()
    const now = wordsOf(organizationPartyId)
    const has = now.some(row => row.word === word)
    if (!statusId && now.length === 1 && has) return refuse("This is the last word: turn the words off instead")
    if (statusId && !has && now.length >= MOST) return refuse("${count} words are the most", {count: MOST})
    if (!own(organizationPartyId).length) for (const row of now) write("create", organizationPartyId, row)
    if (statusId) write("store", organizationPartyId, {word, statusId})
    else if (has) write("delete", organizationPartyId, {word})
}

;({wordsOf, statuses, save})
