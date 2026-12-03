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

feature("the mark errorsError() throws with keeps a sign-in refusal as one, not a refusal or a fault", {
    allowMessageErrors: true,
    when() {
        ec.message.addError("Sign in first", "authenticationRequired")
        const mark = ec.message.errorMark()
        ec.message.clearErrors()
        return { mark }
    },
    then({ mark }) {
        mark.moquiErrorKind == "AuthenticationRequired" && mark.moquiRefusal == null
    },
})
