// For a spec of what is answered of an encrypted value whose key this server does not have, as after a lost key: the stored text
// named as under another key, everything else of it kept. For a user who may run SQL, with authorization disabled. CC0 plus patent grant.
function lose(table, column, keyColumn, id) {
    const sql = text => ec.entity.runSqlStatement("transactional", text, 1)
    const where = ` WHERE ${keyColumn} = '${id}'`
    const stored = String(sql(`SELECT ${column} FROM ${table}${where}`).records[0][0])
    const lost = stored.replace(/^v2:[^:]+:/, "v2:field.900001:")
    if (lost === stored) throw new Error(`${table}.${column} of ${id} is not encrypted`)
    sql(`UPDATE ${table} SET ${column} = '${lost}'${where}`)
    return lost
}
const stored = (table, column, keyColumn, id) =>
    String(ec.entity.runSqlStatement("transactional", `SELECT ${column} FROM ${table} WHERE ${keyColumn} = '${id}'`, 1).records[0][0])
;({lose, stored})
