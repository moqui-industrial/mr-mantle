// EntityLib's refusals are refusals, not faults (mr-moqui MD5-5): denied() throws a Conflict, and call() and probe() throw
// the errors a call left as a Conflict when they were all refusals and as a plain error, a fault, when one was not, so a
// web answer is a 400 a client does not retry or a 500 it does. Run: ./moq test mr-mantle --spec EntityLibRefusals
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
// a call refused by an added error (no such room) and one that fails (no such service)
const REFUSING = ["org.moqui.chat.ChatServices.send#Message", { chatRoomId: "ENTITY_LIB_NO_ROOM", body: "<p>hi</p>" }]
const FAILING = ["mantle.ledger.NoSuchServices.run#Nothing", {}]

function thrown(run) {
    try {
        run()
        return null
    } catch (error) {
        return { kind: error.moquiErrorKind || null, reason: lib.reasonCode(error), message: String(error.message) }
    }
}

spec({
    setupSpec() { login("john.doe") },
})

feature("denied() throws a refusal with its reason code", {
    when() { return { denial: thrown(() => lib.denied("PERIOD_CLOSED", "The period is closed")) } },
    then({ denial }) {
        denial.kind == "Conflict"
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
        refused.kind == "Conflict"
        refused.message.includes("ENTITY_LIB_NO_ROOM")
        !refusedLeft
        failed.kind == null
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
        refused.kind == "Conflict"
        !fault
    },
})
