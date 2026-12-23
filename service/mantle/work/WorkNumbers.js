// The ids of a project's work items and events, made of its key and their number: KEY-1, KEY-2 and on, without gaps (a sequence
// with a bank of 1, which init#ProjectSequence starts). An id may be given by hand too, so a number that is taken is passed over.
//
// Inert: it holds no data of a call.
const taken = workEffortId =>
    ec.entity
        .find("mantle.work.effort.WorkEffort")
        .condition("workEffortId", String(workEffortId))
        .useCache(false)
        .disableAuthz()
        .count() > 0
// The next free id of a project.
function next(projectId) {
    let id
    do id = projectId + "-" + ec.entity.sequencedIdPrimary("Project_" + projectId, null, 1)
    while (taken(id))
    return id
}
// Whether an id given for a new work effort is free; when it is taken an error says so.
function free(workEffortId) {
    if (!taken(workEffortId)) return true
    ec.message.addError(ec.resource.expand("The ID ${workEffortId} is already used; choose another", "", {workEffortId}))
    return false
}

;({next, free})
