// What comes to a record with no owning relationship from its own row to the record: those who have the record open are told
// (mr-moqui docs/logic/Entity-Watch.md, What is watched). Nothing here stops the write.

/** Something came to the record: its open pages look again. */
function cameTo(entityName, id) {
    if (!entityName || !id) return
    try {
        ec.entity.noteChanged(entityName, String(id))
    } catch (err) {
        ec.logger.warn(`${entityName} ${id}: those who have it open are not told what came to it: ${err?.message || err}`)
    }
}

;({cameTo})
