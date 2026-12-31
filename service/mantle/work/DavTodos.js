// The to-do of a task as CalDAV has it (CalendarDavServices.xml), and its entity tag. An alarm is neither read nor written: a person's reminders of a
// task are sent by the server, and what a phone sets for itself stays there.
//
// Not inert: a day is one in the user's time zone. CC0 plus patent grant.
const {toMillis: millis} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const STATUS = {WeInProgress: "IN-PROCESS", WeComplete: "COMPLETED", WeClosed: "COMPLETED", WeCancelled: "CANCELLED"}
const number = value => (value == null ? null : Number(String(value)))
function hash(text) {
    let a = 0x811c9dc5
    let b = 0x9747b28c
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i)
        a = Math.imul(a ^ c, 16777619)
        b = Math.imul(b ^ c, 2246822519)
    }
    return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0")
}
// The tag of a task (a row) for who has it by a row of theirs (WorkEffortParty), null for none
const tagOf = (task, assigned) =>
    hash(
        [
            task.workEffortId,
            task.workEffortName,
            task.description,
            task.statusId,
            task.priority,
            task.percentComplete,
            millis(task.estimatedStartDate),
            millis(task.estimatedCompletionDate),
            millis(task.actualCompletionDate),
            millis(task.lastUpdatedStamp),
            millis(assigned?.lastUpdatedStamp)
        ]
            .map(part => String(part ?? ""))
            .join("|")
    )
// The tag as a client sends it in a precondition, without its marks
const bare = tag =>
    String(tag || "")
        .trim()
        .replace(/^W\//, "")
        .replace(/"/g, "")
// The map of the ICalendar tool for a task (a row). A due time of midnight is a due day
function todoOf(task, uid) {
    const due = millis(task.estimatedCompletionDate)
    const isDay = due != null && ec.l10n.format(String(due), "HH:mm:ss") === "00:00:00"
    const dueDate = isDay ? ec.l10n.format(String(due), "yyyy-MM-dd") : null
    return {
        uid,
        sequence: number(task.revisionNumber) ?? 0,
        summary: task.workEffortName ?? null,
        description: task.description ?? null,
        status: STATUS[task.statusId] || "NEEDS-ACTION",
        priority: number(task.priority),
        percentComplete: number(task.percentComplete),
        start: millis(task.estimatedStartDate),
        due: dueDate ? null : due,
        dueDate,
        completed: millis(task.actualCompletionDate),
        timeZone: ec.user.timeZone || null,
        lastModified: millis(task.lastUpdatedStamp)
    }
}
// When a to-do that a client wrote is due: a day from its start
const dueOf = ({dueDate, due}) =>
    dueDate
        ? ec.l10n.parseTimestamp(dueDate + " 00:00:00.000", "yyyy-MM-dd HH:mm:ss.SSS")
        : due == null
          ? null
          : new Date(Number(due))
;({hash, tagOf, bare, todoOf, dueOf})
