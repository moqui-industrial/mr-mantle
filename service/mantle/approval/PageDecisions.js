// A decision (approve, refuse, return) that a page posts, of the record as the page showed it: the service that decides takes the
// revision shown and refuses a record changed since (EntityLib.js requireRevision). Each decision has a transaction of its own.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const changedCodes = ["REVISION_CHANGED", "REVISION_REQUIRED", "SOURCE_CHANGED"]
// What a refusal says, in one line and without its code: {code, words, changed}. The errors' text has a line for each service that
// passed the refusal on; the line of a changed record counts first, then the first with a code, then the first.
function refusalOf(said) {
    const lines = said
        .split("\n")
        .map(line => {
            const [, code, words] = /^(?:Error: )*(?:([A-Z][A-Z0-9_]+): )?(.*)$/.exec(line.trim())
            return {code: code || null, words, changed: changedCodes.includes(code)}
        })
        .filter(line => line.words)
    return lines.find(line => line.changed) || lines.find(line => line.code) || lines[0] || {code: null, words: said, changed: false}
}
// One decision: {out}, what the service answers; or {words}, when the record changed since, which is then no error; or null for any
// other refusal, which stays the error it is, and the page as it was.
function attempt(call) {
    let said
    try {
        const out = call.requireNewTransaction(true).call() || {}
        if (!ec.message.hasError()) return {out}
        said = refusalOf(ec.message.getErrorsString())
    } catch (error) {
        said = refusalOf(String(error?.message || error))
        if (!said.changed) throw error
    }
    if (!said.changed) return null
    ec.message.clearErrors()
    return {words: said.words}
}
// The one decision of a transition: call is the service call, its name and parameters set. Answers what the service answers, or null
// when it was refused. Of a record changed since, the words are a message, so the transition answers with its page, drawn again with
// the record as it is now.
function decide(call) {
    const made = attempt(call)
    if (made?.words) ec.message.addMessage(made.words, "warning")
    return made?.out || null
}
// The same for a page that reads its own data: the answer in JSON is answerOf(out) with the service's message, or {changed: true} and
// the words, for which the page reads again.
function answer(call, answerOf) {
    const made = attempt(call)
    const say = (type, message) => ({messageInfos: [{type, message}]})
    ec.web.sendJsonResponse(
        !made
            ? {}
            : made.words
              ? Object.assign({changed: true}, say("warning", made.words))
              : Object.assign(answerOf(made.out), say("success", made.out.message))
    )
}
// One decision of several: {out} when it was made, else its refusal {code, words, changed}; nothing stays in ec.message, so the others
// go on.
function decideOne(call) {
    ec.message.pushErrors()
    try {
        const out = call.requireNewTransaction(true).call() || {}
        return ec.message.hasError() ? refusalOf(ec.message.getErrorsString()) : {out}
    } catch (error) {
        return refusalOf(String(error?.message || error))
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
// What was selected in a list, each a record's id with the revision listed (id@revision): [{id, recordRevision}], each record once.
function selected(selectedIds) {
    const byId = new Map()
    for (const key of String(selectedIds || "").split(",")) {
        const [id, recordRevision] = key.trim().split("@")
        if (id && !byId.has(id)) byId.set(id, {id, recordRevision: recordRevision || null})
    }
    return Array.from(byId.values())
}
const names = partyIds => Array.from(new Set(partyIds.map(partyId => lib.partyName(partyId, {pseudoId: true}))))
;({decide, answer, decideOne, selected, names})
