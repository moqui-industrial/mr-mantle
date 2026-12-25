// Short waits for a lock. A transaction that others wait for, and that has another do a part of its work or needs what one of them may
// have, never waits long and never in a ring: the database ends one of a ring, and that may be the one whose money a gateway took.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find} = lib
const SECONDS = 2
const database = entity => ec.entity.getDatabaseConfName(entity)
const sql = (entity, text) => ec.entity.runSqlStatement(ec.entity.getEntityGroupName(entity) || "transactional", text, 1)
// Whether the error, or one the work left, says that a lock was waited for in vain: Postgres's words, and MySQL's.
const timedOut = error => /lock timeout|lock wait timeout/i.test(String(error?.message ?? error) + " " + ec.message.getErrorsString())
// The work in this transaction, which ends with it, each of its statements waiting a few seconds for a lock. entity: one of its database.
// MySQL has the setting for its session, which goes back to the pool, so it is set back. Elsewhere it waits as ever.
function shortly(entity, work) {
    const name = database(entity)
    if (name === "postgres") sql(entity, "SET LOCAL lock_timeout = '" + SECONDS + "s'")
    if (!/^mysql/.test(name)) return work()
    const setting = "innodb_lock_wait_timeout"
    const before = Number(sql(entity, "SELECT @@SESSION." + setting).records[0][0])
    sql(entity, "SET SESSION " + setting + " = " + SECONDS)
    try {
        return work()
    } finally {
        sql(entity, "SET SESSION " + setting + " = " + before)
    }
}
// The work in a transaction of its own with short waits: what it answers. keep: false rolls it back.
function apart(entity, message, work, keep = true) {
    const suspended = ec.transaction.suspend()
    ec.message.pushErrors()
    let began = false
    let done = false
    try {
        began = ec.transaction.begin(null)
        const answer = shortly(entity, work)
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
const tried = (entity, message, work) => apart(entity, message, work, false)
const locking = (entity, id) =>
    find(entity, {[Array.from(ec.entity.getEntityDefinition(entity).pkFieldNames)[0]]: id}).useCache(false).forNoKeyUpdate(true).one()
// The record locked for no key update if no other transaction has it now, or null: no wait. One this transaction has is locked again.
function lockNow(entity, id) {
    const definition = ec.entity.getEntityDefinition(entity)
    const [key] = Array.from(definition.pkFieldNames)
    const name = database(entity)
    // a database without the words waits
    if (["postgres", "mysql8"].includes(name)) {
        const column = definition.getFieldInfo(key).columnName
        const value = String(id).replace(/'/g, "''").replace(/\\/g, name === "mysql8" ? "\\\\" : "\\")
        const lock = name === "postgres" ? "FOR NO KEY UPDATE" : "FOR UPDATE"
        const text = `SELECT ${column} FROM ${definition.tableName} WHERE ${column} = '${value}' ${lock} SKIP LOCKED`
        if (!sql(entity, text).records.length) return null
    }
    return locking(entity, id)
}
// Whether no other transaction has the record, or gives it back within a few seconds. This one counts as another too.
function free(entity, id) {
    return tried(entity, "Looked whether " + id + " is locked", () => {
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
;({timedOut, apart, tried, lockNow, lockSoon, free})
