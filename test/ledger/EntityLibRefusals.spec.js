// EntityLib's refusals are refusals, not faults (mr-moqui MD5-5): denied() throws an error marked moquiRefusal, with no
// moquiErrorKind of its own (so a portal's catch still maps it by its reason code), and call() and probe() throw the errors
// a call left marked the same when they were all refusals and as a plain error, a fault, when one was not. A service whose
// body denies is recorded as a refusal, so a web answer is a 400 a client does not retry.
// Run: ./moq test mr-mantle --spec EntityLibRefusals
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
// a call refused by an added error (no such room) and one that fails (no such service)
const REFUSING = ["org.moqui.chat.ChatServices.send#Message", { chatRoomId: "ENTITY_LIB_NO_ROOM", body: "<p>hi</p>" }]
const FAILING = ["mantle.ledger.NoSuchServices.run#Nothing", {}]

function thrown(run) {
    try {
        run()
        return null
    } catch (error) {
        return {
            kind: error.moquiErrorKind || null,
            refusal: error.moquiRefusal === true,
            fault: ec.message.isFault(error),
            reason: lib.reasonCode(error),
            message: String(error.message)
        }
    }
}

spec({
    setupSpec() { login("john.doe") },
})

feature("denied() throws a refusal with its reason code and no kind of its own", {
    when() { return { denial: thrown(() => lib.denied("PERIOD_CLOSED", "The period is closed")) } },
    then({ denial }) {
        denial.kind == null
        denial.refusal
        !denial.fault
        denial.reason == "PERIOD_CLOSED"
        denial.message.includes("The period is closed")
    },
})

feature("probe() throws a probed refusal as a refusal and a probed failure as a fault, and leaves no errors", {
    allowMessageErrors: true,
    when() {
        const refused = thrown(() => lib.probe(...REFUSING))
        const refusedLeft = ec.message.hasError()
        const failed = thrown(() => lib.probe(...FAILING))
        const failedLeft = ec.message.hasError()
        return { refused, refusedLeft, failed, failedLeft }
    },
    then({ refused, refusedLeft, failed, failedLeft }) {
        refused.refusal && !refused.fault
        refused.message.includes("ENTITY_LIB_NO_ROOM")
        !refusedLeft
        !failed.refusal && failed.fault
        !failedLeft
    },
})

feature("call() throws a refusal for an added error and leaves it a refusal in the messages", {
    allowMessageErrors: true,
    when() {
        const refused = thrown(() => lib.call(...REFUSING))
        const fault = ec.message.hasFault()
        ec.message.clearErrors()
        return { refused, fault }
    },
    then({ refused, fault }) {
        refused.refusal && !refused.fault
        !fault
    },
})

feature("a service whose body denies is recorded as a refusal, not a fault", {
    allowMessageErrors: true,
    when() {
        ec.service.sync().name("mantle.facility.FacilityServices.store#Facility").parameters({ facilityName: "EntityLib refusal" }).disableAuthz().call()
        const errors = ec.message.errorsString
        const fault = ec.message.hasFault()
        ec.message.clearErrors()
        return { errors, fault }
    },
    then({ errors, fault }) {
        /[A-Z_]+_(REQUIRED|DENIED|UNAVAILABLE)/.test(errors)
        !fault
    },
})

feature("a public marketing operation answers an unlisted denied() code as a refusal, a failure as Unavailable", {
    allowMessageErrors: true,
    when() {
        const tracking = ec.resource.script("component://mr-mantle/service/mantle/marketing/MarketingTracking.js")
        let denial = null
        try {
            lib.denied("TEMPLATE_UNAVAILABLE", "No such template")
        } catch (error) {
            denial = error
        }
        const refused = thrown(() => tracking.publicFailure("resolvePublic", denial))
        const failed = thrown(() => tracking.publicFailure("resolvePublic", new Error("deadlock detected")))
        return { refused, failed }
    },
    then({ refused, failed }) {
        refused.kind == "Unprocessable" && !refused.message.includes("No such template")
        failed.kind == "Unavailable"
    },
})

feature("the marketing portal's public catch: a denial a refusal, a sign-in or authorization refusal from below with fixed words", {
    allowMessageErrors: true,
    when() {
        const portal = ec.resource.script("component://mr-mantle/service/mantle/marketing/MarketingPortal.js")
        const tracking = ec.resource.script("component://mr-mantle/service/mantle/marketing/MarketingTracking.js")
        const marked = (props) => Object.assign(new Error("internal: the account service said no for party 100042"), props)
        let denial = null
        try {
            lib.denied("TEMPLATE_UNAVAILABLE", "No such template")
        } catch (error) {
            denial = error
        }
        return {
            refused: thrown(() => portal.publicFailure("register", denial)),
            failed: thrown(() => portal.publicFailure("register", new Error("deadlock detected"))),
            below: thrown(() => portal.publicFailure("register", marked({ moquiErrorKind: "Unauthorized" }))),
            signIn: thrown(() => portal.publicFailure("register", marked({ moquiErrorKind: "AuthenticationRequired" }))),
            own: thrown(() => portal.publicFailure("register", marked({ moquiErrorKind: "AuthenticationRequired", portalText: true }))),
            notFound: thrown(() => portal.publicFailure("register", marked({ moquiErrorKind: "NotFound" }))),
            tracked: thrown(() => tracking.publicFailure("resolvePublic", marked({ moquiErrorKind: "Unauthorized" }))),
        }
    },
    then({ refused, failed, below, signIn, own, notFound, tracked }) {
        refused.kind == "Unprocessable" && !refused.message.includes("No such template")
        failed.kind == "Unavailable"
        below.kind == "Unauthorized" && !below.message.includes("party 100042")
        signIn.kind == "AuthenticationRequired" && !signIn.message.includes("party 100042")
        own.kind == "AuthenticationRequired" && own.message.includes("party 100042")
        notFound.kind == "NotFound"
        tracked.kind == "Unauthorized" && !tracked.message.includes("party 100042")
    },
})

feature("PASS's envelope answers a refusal with no kind of its own as a Conflict, not Unavailable", {
    allowMessageErrors: true,
    when() {
        const pass = ec.resource.script("component://mr-mantle/script/PassAuthority.js")
        let denial = null
        try {
            lib.denied("NAME_REQUIRED", "Give it a name")
        } catch (error) {
            denial = error
        }
        return { refused: pass.envelope(denial), failed: pass.envelope(new Error("deadlock detected")) }
    },
    then({ refused, failed }) {
        refused.code == "Conflict" && refused.status == 409
        failed.code == "Unavailable"
    },
})

feature("the mark errorsError() throws with makes a sign-in refusal a refusal that keeps its kind, never the framework's authorization failure", {
    allowMessageErrors: true,
    when() {
        ec.message.addError("Sign in first", "authenticationRequired")
        const mark = ec.message.errorMark()
        ec.message.clearErrors()
        return { mark }
    },
    then({ mark }) {
        // the framework's own denial is told by its denied artifact (mr-moqui MD5-5), which an app's refusal never
        // carries: the sign-in kind is kept, so a caller answers it with a 401
        mark.moquiRefusal === true && mark.moquiErrorKind == "AuthenticationRequired" && mark.moquiDenied == null
    },
})

feature("posting keys are claimed globally before work and retain the durable posting alongside the receipt", {
    when() {
        const request = {operationKey: "M:" + ec.user.randomString(38)}
        const begin = (org, amount) => lib.operation(request, "ReceiptCheck", org, {amount})
        return ec.transaction.runUseOrBegin(10, "checking posting receipts", () => {
            const read = () => lib.one("moqui.service.OperationReceipt", {operationKey: "@posting:" + request.operationKey})
            const disabled = ec.artifactExecution.authzDisabled()
            lib.operation(request, "ReceiptCheck", "O1", {amount: 10}, false)
            const unclaimed = !read()
            const op = begin("O1", 10)
            const pending = read().completedDate == null
            const duplicate = thrown(() => begin("O1", 10))
            // This standalone library test has no writer service above the fixture write.
            const alreadyDisabled = ec.artifactExecution.disableAuthz()
            try {
                lib.complete(op, "TestEntity", "ID", {value: 10})
            } finally {
                if (!alreadyDisabled) ec.artifactExecution.enableAuthz()
            }
            const again = lib.previous(begin("O1", 10))
            const changed = thrown(() => begin("O1", 11))
            const other = thrown(() => begin("O2", 10))
            const row = read()
            const restored = disabled === ec.artifactExecution.authzDisabled()
            const record = lib.one(lib.operationEntity, request).getMap()
            return {unclaimed, restored, pending, duplicate, again, changed, other, receipt: row.getMap(), record}
        })
    },
    then({unclaimed, restored, pending, duplicate, again, changed, other, receipt, record}) {
        unclaimed && restored
        pending && duplicate.reason == "OPERATION_KEY_CONFLICT"
        again.alreadyApplied && again.value == 10
        changed.reason == "OPERATION_KEY_CONFLICT" && other.reason == "OPERATION_KEY_CONFLICT"
        receipt.completedDate != null && receipt.expireDate == null
        receipt.callerKey == record.operationKey && receipt.scopeKey == record.organizationPartyId
        receipt.resultJson == record.resultJson && receipt.requestHash == record.requestHash
        receipt.resultRecordId == record.resultRecordId && receipt.resultRecordEntityName == record.resultRecordEntityName
    }
})

feature("a catalog batch is the caller's receipt: another user with the same caller key gets a batch of their own", {
    when() {
        const callerKey = "B" + ec.user.randomString(30)
        const claim = () => lib.claimBatch("labels", callerKey, "ORG_ZIZI_RETAIL", {labels: 1})
        try {
            return ec.transaction.runUseOrBegin(10, "checking catalog batch receipts", () => {
                const first = claim()
                const again = claim()
                login("joe.developer")
                const other = claim()
                const otherAgain = claim()
                login("john.doe")
                const receipts = lib.rows("moqui.service.OperationReceipt", {receiptKind: "catalog", callerKey}).map(row => row.userId)
                return {first, again, other, otherAgain, receipts}
            })
        } finally {
            login("john.doe")
        }
    },
    then({first, again, other, otherAgain, receipts}) {
        !first.duplicate && again.duplicate && again.operationKey == first.operationKey
        !other.duplicate && other.operationKey != first.operationKey
        otherAgain.duplicate && otherAgain.operationKey == other.operationKey
        receipts.sort().join() == ["EX_JOHN_DOE", "ORG_ZIZI_JD"].sort().join()
    }
})

feature("a row is found only with the owner asked for: another owner, or none given, finds nothing", {
    when() {
        const disabled = ec.artifactExecution.disableAuthz()
        try {
            lib.call("create#mantle.work.effort.WorkEffort", {workEffortId: "ELR_NO_OWNER", workEffortTypeEnumId: "WetTask"})
        } finally {
            if (!disabled) ec.artifactExecution.enableAuthz()
        }
        const found = match => !!lib.oneWith("mantle.work.effort.WorkEffort", {workEffortId: "ELR_NO_OWNER"}, match)
        return {
            its: found({workEffortTypeEnumId: "WetTask"}),
            other: found({workEffortTypeEnumId: "WetProject"}),
            // the row's own value is empty too, which is no match
            missing: found({ownerPartyId: undefined}),
            empty: found({ownerPartyId: null})
        }
    },
    then({its, other, missing, empty}) {
        its && !other
        !missing && !empty
    }
})

feature("the policy row in effect: started and not ended, the most specific first, then the latest; none is null", {
    when() {
        const at = 1000
        const rows = [
            {id: "ended", fromDate: 0, thruDate: at},
            {id: "wide", fromDate: 0},
            {id: "wideLater", fromDate: 500},
            {id: "narrow", fromDate: 100, store: "S"},
            {id: "narrowNext", fromDate: at + 1, store: "S"}
        ]
        const rank = row => (row.store ? 1 : 0)
        const id = (...parameters) => lib.rowInEffect(...parameters)?.id ?? null
        return {
            newest: id(rows, at),
            ranked: id(rows, at, rank),
            rankedNext: id(rows, at + 1, rank),
            // the end is not in the row, its start is
            atStart: id([rows[0]], 0),
            atEnd: id([rows[0]], at),
            order: rows.map(row => row.id).join()
        }
    },
    then({newest, ranked, rankedNext, atStart, atEnd, order}) {
        newest == "wideLater" && ranked == "narrow" && rankedNext == "narrowNext"
        atStart == "ended" && atEnd == null
        // the caller's list keeps its order
        order == "ended,wide,wideLater,narrow,narrowNext"
    }
})

feature("a save keeps what it is not given, an undefined value too, and clears what is given empty", {
    when() {
        const row = {a: "A", b: "B", c: "C", d: "D"}
        const given = {a: "new", b: "", c: null, d: undefined}
        return {kept: lib.keepUnsent(given, row, ["a", "b", "c", "d"]), none: lib.keepUnsent({}, row, ["a"]), made: lib.keepUnsent(given, null, ["a"]), given}
    },
    then({kept, none, made, given}) {
        kept.a == "new" && kept.b == "" && kept.c == null && kept.d == "D"
        none.a == "A" && made.a == "new" && given.d === undefined
    }
})
