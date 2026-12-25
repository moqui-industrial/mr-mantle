// A bank account's payment files (NACHA, Positive Pay), for mantle.account.PaymentMethodServices find#PaymentMethodFiles
// and get#PaymentMethodFileText. A file holds the payees' account numbers and tells the bank to pay, so reading one, as
// making, sending and cancelling one, needs payment run approval (PAYMENT_RUN_APPROVE) in the bank account's
// organization (BankReconciliation.js bank, need runApprove), checked here before any read. A file that pays payroll is read
// and sent only with PAYROLL_VIEW too (PayrollOrigin.js requireFile): the list shows another that it is there, with no totals.
const {one, rows, rowsIn, enumText, statusText, page} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const reconciliation = ec.resource.script("component://mr-mantle/service/mantle/account/BankReconciliation.js")
const {denied} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const payrollOrigin = ec.resource.script("component://mr-mantle/service/mantle/account/PayrollOrigin.js")
const FILE = "mantle.account.method.PaymentMethodFile"
// a message in one of these is over: the file may be sent again (produce#PaymentMethodFileSystemMessage's own rule)
const ENDED = ["SmsgRejected", "SmsgCancelled", "SmsgError"]
// a message in one of these is with the bank or on its way: the file may no longer be cancelled (cancel#PaymentMethodFile's)
const SENT = ["SmsgSending", "SmsgSent", "SmsgConfirmed"]

// What shows that the bank has a file that pays (NACHA; a Positive Pay file pays nothing): a payment in it that is confirmed or
// declined, or that the bank answered (a return, a notification of change). Its text, or null. A file sent by hand and not answered yet
// shows nothing here.
function bankHas(file) {
    if (one("moqui.basic.Enumeration", {enumId: file.fileTypeEnumId})?.optionIndicator !== "Y") return null
    const ids = rows("mantle.account.payment.PaymentLeg", {paymentMethodFileId: file.paymentMethodFileId}).map(row => row.paymentId)
    if (!ids.length) return null
    const settled = rowsIn("mantle.account.payment.Payment", "paymentId", ids).find(row =>
        ["PmntConfirmed", "PmntDeclined"].includes(row.statusId)
    )
    if (settled) return "payment " + settled.paymentId + " is " + statusText(settled.statusId)
    const answered = rowsIn("mantle.account.method.PaymentGatewayResponse", "paymentId", ids).find(row => !row.paymentOperationEnumId)
    return answered ? "the bank answered for payment " + answered.paymentId : null
}
function requireNotWithBank(file) {
    const why = bankHas(file)
    if (why) denied("BANK_HAS_FILE", "The bank has file " + file.paymentMethodFileId + ", so it is not cancelled: " + why)
}
const approver = paymentMethodId => reconciliation.execute("bank", {paymentMethodId, need: "runApprove"})

// The bank account's files, newest first, one page, without their text: each with its type, day, entries and totals, the
// state of its message to the bank, and whether it may be sent (its type names a message to the bank and none is under
// way) and cancelled (not cancelled and not with the bank). positivePay: the account has a Positive Pay format.
function list(p) {
    const scope = approver(p.paymentMethodId)
    const query = () => ec.entity.find(FILE).condition("paymentMethodId", p.paymentMethodId).disableAuthz()
    const fields = [
        "paymentMethodFileId",
        "fileTypeEnumId",
        "fileDate",
        "entryCount",
        "debitAmountTotal",
        "creditAmountTotal",
        "isCancelled",
        "payrollOrigin"
    ]
    const found = page(query().selectFields(fields).orderBy("-fileDate,-paymentMethodFileId"), p, "fileRows", query().count(), {
        pageSize: 20
    })
    const files = Array.from(found.fileRows)
    const configured = new Set(
        rows("mantle.account.method.PaymentMethodFileType", {paymentMethodId: p.paymentMethodId})
            .filter(type => type.systemMessageTypeId && type.systemMessageRemoteId)
            .map(type => type.fileTypeEnumId)
    )
    const messages = rowsIn(
        "moqui.service.message.SystemMessage",
        "paymentMethodFileId",
        files.map(file => file.paymentMethodFileId)
    )
    const bank = one("mantle.account.method.BankAccount", {paymentMethodId: p.paymentMethodId})
    const method = scope.method
    const payroll = new Set(payrollOrigin.hiddenFileIds(files))
    found.fileRows = files.map(file => {
        const live = messages.filter(m => m.paymentMethodFileId === file.paymentMethodFileId && !ENDED.includes(m.statusId))
        const cancelled = file.isCancelled === "Y"
        const sent = live.some(m => SENT.includes(m.statusId))
        const masked = payroll.has(file.paymentMethodFileId)
        return {
            paymentMethodFileId: file.paymentMethodFileId,
            fileTypeText: enumText(file.fileTypeEnumId),
            fileDateText: file.fileDate == null ? "" : ec.l10n.format(file.fileDate, "yyyy-MM-dd HH:mm"),
            entryCount: masked ? null : file.entryCount,
            debitAmountTotal: masked ? null : file.debitAmountTotal,
            creditAmountTotal: masked ? null : file.creditAmountTotal,
            currencyUomId: method?.currencyUomId || null,
            stateText: cancelled ? "Cancelled" : live.length ? statusText(live[live.length - 1].statusId) : "Not sent",
            stateColor: cancelled ? "grey" : sent ? "positive" : live.length ? "info" : "warning",
            canRead: !masked,
            canSend: !masked && !cancelled && !live.length && configured.has(file.fileTypeEnumId),
            canCancel: !cancelled && !sent && !bankHas(file)
        }
    })
    found.positivePay = !!bank?.posPayFormatEnumId
    return found
}

// One file's text to download, with a file name of its type and id. The bank account given is checked first, so a file id is
// answered, found or not, only to an approver of that account's organization; a file of another bank account is not available.
function text(p) {
    approver(p.paymentMethodId)
    const file = p.paymentMethodFileId ? one(FILE, {paymentMethodFileId: p.paymentMethodFileId}) : null
    if (!file || file.paymentMethodId !== p.paymentMethodId) denied("BANK_FILE_UNAVAILABLE", "The payment file is not available")
    payrollOrigin.requireFile(file)
    return {fileText: file.fileText || "", fileName: `${file.fileTypeEnumId || "PaymentFile"}-${file.paymentMethodFileId}.txt`}
}

const operations = {list, text}
;({
    requireNotWithBank,
    execute: (op, p) => {
        if (!operations[op]) throw new Error("Unknown bank file operation " + op)
        return operations[op](p)
    }
})
