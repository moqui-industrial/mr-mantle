// Check the selected policy and the full schedule, including changes made during gaps.
const {ms, denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {revision} = ec.resource.script("component://mr-mantle/service/mantle/PeriodGuard.js")

function tokens(schedule, id, current) {
    return {[id]: current?.[id] || null, expectedRevision: ms(current?.lastUpdatedStamp), scheduleRevision: revision(schedule, id)}
}
function check(read, p, id, label) {
    if (read[id] !== (p[id] || null) || read.expectedRevision !== ms(p.expectedRevision) || read.scheduleRevision !== p.scheduleRevision)
        denied("STALE_REVISION", label + " changed, reload before saving")
}
;({tokens, check, revision})
