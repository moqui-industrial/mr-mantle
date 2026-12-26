// Work that a person asks for and that runs on in the background as them, since it may take longer than a request is let to: a
// row says that it was requested and by whom, a server takes it and does it, and the row and a notification say how it ended.
// One entity's rows are of a kind (of): a period's close (ledger/PeriodClose.js) and every other run (BackgroundRuns.js).
//
// kind: entity, id (its key's field), userField, askedField (when it was asked for), requested and failed (its statuses), label
// (for the log), and functions of its own: unavailable() refuses a run that is not there to work for, lostText(run) says what
// became of one whose server stopped, release(run), where there is one, lets the work of such a run be asked for again, and
// tell(run, ended) tells who asked how it ended.
// hemp: mr-mantle:process/RunLongWork
const {find, map, call, rows, ms, denied, uncheckedCall, one} = ec.resource.script(
    "component://mr-mantle/service/mantle/ledger/EntityLib.js"
)
// What one member of a cluster cannot see is that another one started again (that one does see it, and ends the run); a run that
// has said nothing for an hour is lost in any case: the longest takes 30 minutes, and may have waited for a worker before that.
const LOST_MILLIS = 60 * 60000
const plain = message => String(message).replace(/^Error: /, "")

// A run's row says how the work is, and is written once it is known to be the user's own (or lost): not by a grant of its entity.
function of(kind) {
    const {entity, id, userField, askedField, requested, failed, label} = kind
    // Whether the server that has a run is gone, by the rule the framework takes a job's lock over with: this server started
    // again after the run did, or another member of the cluster is not live. That is the framework's own answer (three times
    // service-facade@scheduled-job-check-time without a heartbeat, by the database's clock): get#LocalCluster has it from the
    // function the job lock asks, for the members of this server's own cluster, on any server.
    function serverGone(run) {
        const instanceId = run.serverInstanceId
        if (!instanceId) return false
        if (instanceId === ec.factory.getInstanceId())
            return ms(run.startedDate || run[askedField]) < ms(ec.factory.getStatusMap(false).Runtime.Start)
        const members = Array.from(call("org.moqui.edge.EdgeServices.get#LocalCluster").memberList || [])
        const member = members.find(row => row.instanceId === instanceId)
        // the list may leave a member out (when it could not be read): gone is only one without a row
        return member ? !member.live : !one("moqui.server.ClusterMember", {instanceId})
    }
    const isRunning = run => run.statusId === requested && ms(run.lastUpdatedStamp) > Date.now() - LOST_MILLIS && !serverGone(run)
    const isAsked = run => run?.statusId === requested && run[userField] === ec.user.userId
    // The run while it is still this server's to work for: requested, by this user, and not ended as lost (endLost) nor taken
    // over by another server meanwhile. Its row stays locked to the end of the caller's transaction, so what that transaction
    // does is done before the run can end.
    const isOurs = run => isAsked(run) && run.serverInstanceId === ec.factory.getInstanceId()
    const locked = runId =>
        find(entity, {[id]: runId})
            .forUpdate(true)
            .one()
    function held(runId) {
        const run = locked(runId)
        if (!isOurs(run)) kind.unavailable()
        return run
    }
    // The run taken by the server that does it, which may be another one, or the same one started again, than the one it was
    // asked of
    function take(runId) {
        return ec.transaction.runRequireNew(null, "Error beginning " + label, () => {
            const found = locked(runId)
            if (!isAsked(found)) kind.unavailable()
            uncheckedCall("update#" + entity, {
                [id]: runId,
                serverInstanceId: ec.factory.getInstanceId(),
                startedDate: ec.user.nowTimestamp
            })
            return map(found)
        })
    }
    // Does the work: {out} is what it answers, or {failure} says why not, a refusal's message or an error's; nothing is thrown.
    function attempt(work) {
        ec.message.pushErrors()
        try {
            const out = work()
            return ec.message.hasError() ? {failure: plain(ec.message.errors.join(" "))} : {out}
        } catch (error) {
            return {failure: plain(error?.message ?? error)}
        } finally {
            ec.message.clearErrors()
            ec.message.popErrors()
        }
    }
    // Keeps how the run ended in its row: false when it had ended as lost meanwhile, which its user was told then
    function end(runId, fields) {
        const kept = ec.transaction.runRequireNew(null, "Error keeping how " + label + " ended", () => {
            if (!isOurs(locked(runId))) return false
            uncheckedCall("update#" + entity, {[id]: runId, ...fields})
            return true
        })
        if (!kept)
            ec.logger.warn(
                "Run " + runId + " of " + label + " stopped here, as it had ended: " + (fields.failureMessage || "done")
            )
        return kept
    }
    const fail = (runId, failure, fields = {}) =>
        end(runId, {statusId: failed, failureMessage: failure.slice(0, 4000), ...fields})
    // A requested run whose server is gone (isRunning), ended as failed, and who asked for it told; one that still runs, or has
    // ended, is left as it is. The server's own work for whichever organization the run is of.
    function endLost(runId) {
        const run = ec.transaction.runRequireNew(null, "Error ending a lost run", () => {
            const found = locked(runId)
            if (found?.statusId !== requested || isRunning(found)) return null
            kind.release?.(found)
            uncheckedCall("update#" + entity, {[id]: runId, statusId: failed, failureMessage: kind.lostText(found), ...kind.ended?.()})
            return map(found)
        })
        if (run) kind.tell(run, false)
        return !!run
    }
    // Every such run, each on its own: one that fails to end is logged and the others go on
    function endAllLost() {
        let endedCount = 0
        for (const run of rows(entity, {statusId: requested})) {
            if (isRunning(run)) continue
            ec.message.pushErrors()
            try {
                if (endLost(run[id])) endedCount++
            } catch (error) {
                ec.logger.error("Lost run " + run[id] + " of " + label + " could not be ended: " + error.message)
                ec.message.clearErrors()
            } finally {
                ec.message.popErrors()
            }
        }
        return {endedCount}
    }
    return {isRunning, held, take, attempt, end, fail, endLost, endAllLost}
}
;({of})
