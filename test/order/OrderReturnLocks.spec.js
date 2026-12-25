// Two services that take the returns of one order at the same moment, as OrderLocks.spec.js has it for the order's other
// records: the second waits for the first and then does its own, or is refused in plain words. Run: ./moq test mr-mantle --spec OrderReturnLocks
const lib = ec.resource.script("component://mr-mantle/test/order/ReturnFixtures.js")
const {R, I, ITEM, num, sum, queued} = lib
const fx = lib.fixtures("ORLK")
const {svc, rows} = fx
const PARTY = "mantle.party.Party"

spec({
    setupSpec() { fx.setup() },
    setup() { fx.signIn() },
    cleanup() { fx.signIn() }
})

// The first call [service, parameters] keeps its transaction open while the second starts.
const during = calls => parallel(2, (threadNum, args) => {
    login("john.doe")
    try {
        ec.transaction.runRequireNew(30, "Not done", () => {
            ec.artifactExecution.disableAuthz()
            sleep(threadNum * 150)
            call(...args.calls[threadNum])
            if (!threadNum) sleep(500)
            return 1
        })
    } catch (e) { ec.message.clearErrors(); return String(e.message) }
    return ""
}, {calls}, {timeout: 30, transaction: false})
const books = () => [PARTY, {partyId: fx.state.org}]

feature("a return is settled while its invoice, or an earlier credit of the line, is cancelled: the invoice of a settled one is not", {
    when() {
        const returned = () => {
            const o = fx.order([[0, 4, 10]])
            fx.ship(o, {"01": 4})
            const returnId = fx.drafted(o, {"01": 2})
            svc(R + "approve#Return", {returnId})
            fx.arrive(returnId, {"01": 2})
            const settle = () => fx.as("ar", () => [R + "settle#Return", fx.request(returnId), fx.state.users.ar])
            return {o, settle}
        }
        const [first, second] = [returned(), returned()]
        const earlier = fx.back(second.o, {"01": 1})
        const memoId = fx.credits(second.o).find(row => row.statusId !== "InvoiceCancelled").invoiceId
        const cancel = invoiceId => [I + "cancel#Invoice", {invoiceId}]
        return {
            earlier,
            errors: [queued(books(), [first.settle(), cancel(fx.invoiceIds(first.o)[0])]), queued(books(), [second.settle(), cancel(memoId)])],
            credited: [first.o, second.o].map(o => num(sum(fx.credits(o), row => row.invoiceTotal)))
        }
    },
    then({earlier, errors, credited}) {
        earlier == 10
        errors[0][0] == "" && errors[0][1].includes("INVOICE_CREDITED")
        errors[1] == ["", ""]
        credited == [20, 20]
    }
})
feature("two returns of a line raised at the same moment stay within what was billed", {
    when() {
        const o = fx.order([[0, 4, 10]])
        fx.ship(o, {"01": 4})
        const raise = [1, 1].map(quantity => fx.drafted(o, {"01": quantity})).map(returnId =>
            [R + "update#ReturnItem", {returnId, returnItemSeqId: fx.itemOf(returnId, "01"), returnQuantity: 3}])
        return {errors: during(raise),
            returned: num(sum(rows(ITEM, {orderId: o.orderId}), row => row.returnQuantity))}
    },
    then({errors, returned}) {
        errors[0] == ""
        errors[1].includes("more than is returnable")
        returned == 4
    }
})
