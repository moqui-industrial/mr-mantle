// The semaphore of a service that may run for longer than its lease (semaphore-ignore). The framework takes the lease when the
// service starts and gives it back at its end, and takes one that has run out for free: so a long service renews its own as it
// goes, and its lease can be short, which soon frees the semaphore of a server that stopped. Only for a service without a
// semaphore-parameter: its key ends in _NA_ (moqui-core service/semaphore.rs).
const LOCK = "moqui.server.NamedLock"
const lockOf = serviceName =>
    ec.entity
        .find(LOCK)
        .condition({lockScope: "ServiceSemaphore", lockKey: "s" + serviceName.length + ":" + serviceName + "_NA_"})
        .disableAuthz()
// the lock while a run of the service holds it, else null
const held = serviceName => lockOf(serviceName).condition("leaseExpireDate", "greater", ec.user.nowTimestamp).one()

// A function to call as the work goes on: it makes the lease of the run that holds the semaphore now last leaseSeconds from the
// call, at its first call and then once a minute at most, in a transaction of its own. The lease of a later run is another one,
// which it leaves alone.
function renewer(serviceName, leaseSeconds) {
    const leaseToken = serviceName ? held(serviceName)?.leaseToken : null
    let renewed = 0
    return () => {
        if (!leaseToken || Date.now() - renewed < 60000) return
        renewed = Date.now()
        ec.transaction.runRequireNew(null, "Error renewing the semaphore of " + serviceName, () =>
            lockOf(serviceName)
                .condition("leaseToken", leaseToken)
                .updateAll({leaseExpireDate: new Date(Date.now() + leaseSeconds * 1000)})
        )
    }
}

;({held, renewer})
