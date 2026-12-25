// Short waits for a lock. A transaction that others wait for, and that has another do a part of its work or needs what one of them may
// have, never waits long and never in a ring: the database ends one of a ring, and that may be the one whose money a gateway took.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find} = lib
const SECONDS = 2
const database = entity => ec.entity.getDatabaseConfName(entity)
const sql = (entity, text) => ec.entity.runSqlStatement(ec.entity.getEntityGroupName(entity) || "transactional", text, 1)
// Whether the error, or one the work left, says that a lock was waited for in vain: Postgres's words, and MySQL's.
const timedOut = error => /lock timeout|lock wait timeout/i.test(String(error?.message ?? error) + " " + ec.message.getErrorsString())
// The work in a transaction of its own that waits a few seconds for a lock: what it answers. Postgres has a setting for each of its
// statements. MySQL's is of the session, which outlives the transaction, so there the record it would wait for, given with its entity
// as first, is waited for before; a lock of another is waited for as ever. keep: false rolls the work back.
function apart(entity, first, message, work, keep = true) {
    const postgres = database(entity) === "postgres"
    if (first && !postgres && !free(entity, first)) throw new Error("Lock wait timeout: " + first + " is in use")
    const suspended = ec.transaction.suspend()
    ec.message.pushErrors()
    let began = false
    let done = false
    try {
        began = ec.transaction.begin(null)
        if (postgres) sql(entity, "SET LOCAL lock_timeout = '" + SECONDS + "s'")
        const answer = work()
        if (keep && ec.message.hasError()) throw lib.errorsError()
        done = keep
        return answer
    } finally {
        try {
            if (began && done) ec.transaction.commit()
            else if (began) ec.transaction.rollback(message, null)
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
            if (suspended) ec.transaction.resume()
        }
    }
}
const tried = (entity, first, message, work) => apart(entity, first, message, work, false)
// Whether a record locked for no key update keeps other transactions from adding one that names it: all but Postgres lock for update.
const lockStopsChildren = entity => database(entity) !== "postgres"
const keyOf = entity => Array.from(ec.entity.getEntityDefinition(entity).pkFieldNames)[0]
const locking = (entity, id) => find(entity, {[keyOf(entity)]: id}).useCache(false).forNoKeyUpdate(true).one()
// The record locked for no key update if no other transaction has it now, or null: no wait. One this transaction has is locked again.
function lockNow(entity, id) {
    const name = database(entity)
    // a database without the words waits
    if (["postgres", "mysql8"].includes(name)) {
        const definition = ec.entity.getEntityDefinition(entity)
        const column = definition.getFieldInfo(keyOf(entity)).columnName
        const value = String(id).replace(/'/g, "''").replace(/\\/g, name === "mysql8" ? "\\\\" : "\\")
        const lock = name === "postgres" ? "FOR NO KEY UPDATE" : "FOR UPDATE"
        const text = `SELECT ${column} FROM ${definition.tableName} WHERE ${column} = '${value}' ${lock} SKIP LOCKED`
        if (!sql(entity, text).records.length) return null
    }
    return locking(entity, id)
}
// Whether no other transaction has the record, or gives it back within a few seconds. This one counts as another too.
function free(entity, id) {
    const mysql = database(entity) === "mysql8"
    return tried(entity, null, "Looked whether " + id + " is locked", () => {
        if (mysql) {
            for (const until = Date.now() + SECONDS * 1000; !lockNow(entity, id); sql(entity, "SELECT SLEEP(0.1)"))
                if (Date.now() > until) return false
            return true
        }
        try {
            locking(entity, id)
            return true
        } catch (error) {
            if (!timedOut(error)) throw error
            ec.message.clearErrors()
            return false
        }
    })
}
// The record locked for no key update after a few seconds at most, or null. It is another transaction that waits, so this one is in no
// ring of waits.
const lockSoon = (entity, id) => lockNow(entity, id) || (free(entity, id) ? lockNow(entity, id) : null)
;({timedOut, apart, tried, lockStopsChildren, lockNow, lockSoon, free})
