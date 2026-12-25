// The bank file of a payment run: it pays only into the accounts the run was approved with, and treasury releases what it left out; one
// that an approver cancelled is written again only as its own action, by who executes and approves runs, with nothing posted twice; the
// bank's return of a payment of a cancelled file, and a payment of one whose supplier changed the account; no file made from the bank
// account takes the payments that the run's new file would hold. Standalone.
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const runs = (name, p) => helper().call("mantle.account.PaymentRunServices." + name, p)
const refused = (name, p) => helper().rejected(name.includes(".") ? name : "mantle.account.PaymentRunServices." + name, p)
const one = (entity, key) => helper().lib.one(entity, key)
const rows = (entity, key) => helper().lib.rows(entity, key)
const num = value => Number(String(value))
const prefix = "NATIVE_RUNF"
let f, users, bankId, gatewayId, today

function supplier(partyId, account) {
    const h = helper()
    h.call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    h.call("create#mantle.party.Organization", {partyId, organizationName: partyId})
    h.call("create#mantle.party.PartyRole", {partyId, roleTypeId: "Supplier"})
    return h.call("mantle.account.PaymentMethodServices.create#BankAccount", {
        ownerPartyId: partyId,
        bankName: "Supplier Bank",
        routingNumber: "011000015",
        accountNumber: account,
        typeEnumId: "BatChecking",
        companyNameOnAccount: partyId
    }).paymentMethodId
}
function bill(fromPartyId, amount, extra = {}) {
    login("john.doe")
    return helper().invoice(f, amount, "payable", Object.assign({fromPartyId}, extra))
}
const stamp = paymentRunId => one("mantle.account.payment.PaymentRun", {paymentRunId}).lastUpdatedStamp
// A run of the organization's bank paying its due bills, approved by the run approver; AP leaves out the bills not named.
function approvedRun(instrument, keep, paymentMethodId = bankId) {
    login(users.ap)
    const made = runs("create#Run", {
        organizationPartyId: f.org,
        paymentMethodId,
        paymentInstrumentEnumId: instrument,
        dueThroughDate: "2099-12-31",
        payDate: today
    })
    for (const item of rows("mantle.account.payment.PaymentRunItem", {paymentRunId: made.paymentRunId}))
        if (item.isSelected === "Y" && !keep.includes(item.invoiceId))
            runs("store#RunItem", {
                paymentRunId: made.paymentRunId,
                paymentRunItemSeqId: item.paymentRunItemSeqId,
                isSelected: "N"
            })
    login(users.runApprover)
    runs("approve#Run", {paymentRunId: made.paymentRunId, lastUpdatedStamp: stamp(made.paymentRunId)})
    return made.paymentRunId
}
const runItem = (paymentRunId, invoiceId) =>
    rows("mantle.account.payment.PaymentRunItem", {paymentRunId}).find(row => row.invoiceId === invoiceId)
const FILE = "mantle.account.method.PaymentMethodFile"
const cancelFile = paymentMethodFileId => helper().call("mantle.account.PaymentMethodServices.cancel#PaymentMethodFile", {paymentMethodFileId})
const isInFile = paymentId => rows("mantle.account.payment.PaymentLeg", {paymentId}).some(row => row.paymentMethodFileId)
// A file made from the bank account as a job makes it, with authorization off: what it says of the payments it left out
function fromBank(service, p) {
    login("john.doe")
    ec.message.clearAll()
    const made = ec.service.sync().name("mantle.ext.account." + service).parameters(p).call()
    const text = String(ec.message.messagesString || "") + String(ec.message.errorsString || "")
    ec.message.clearAll()
    return {fileId: made?.paymentMethodFileId || null, count: Number(made?.paymentCount || 0), text}
}
// The same by an approver of payment runs, in their own call
function byApprover(p) {
    ec.message.clearAll()
    const made = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
        .held(users.runApprover, "mantle.ext.account.NachaServices.generate#NachaFile", {paymentMethodId: bankId, ...p})
    const text = String(ec.message.messagesString || "") + made.error
    ec.message.clearAll()
    return {fileId: made.paymentMethodFileId || null, text}
}
const cashOf = paymentId => rows("mantle.ledger.transaction.AcctgTrans", {paymentId}).filter(row => row.acctgTransTypeEnumId !== "AttOutgoingPaymentAp")

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const h = helper()
        f = h.fixtures(prefix)
        today = ec.l10n.format(ec.user.nowTimestamp, "yyyy-MM-dd")
        users = Object.assign({}, f.users, {
            runApprover: h.user(f, "RUNAPP", ["PAYABLE_VIEW", "PAYMENT_RUN_APPROVE"])
        })
        bankId = h.call("mantle.account.PaymentMethodServices.create#BankAccount", {
            ownerPartyId: f.org,
            bankName: "Test Bank",
            routingNumber: "021000021",
            accountNumber: "5550001111",
            typeEnumId: "BatChecking",
            currencyUomId: "USD",
            companyNameOnAccount: "Run Org",
            nachaImmedDest: "021000021",
            nachaImmedOrig: "1234567890",
            nachaCompanyId: "1234567890",
            nachaEntryDescription: "SUPPLIERS"
        }).paymentMethodId
        const tests = "mantle.account.PaymentTestServices."
        gatewayId = prefix + "_GATEWAY"
        h.call("create#mantle.account.method.PaymentGatewayConfig", {
            paymentGatewayConfigId: gatewayId,
            paymentGatewayTypeEnumId: "PgtTest",
            description: "Gateway that refuses captures",
            authorizeServiceName: tests + "alwaysApprove#PaymentAuthorization",
            captureServiceName: tests + "alwaysDecline#PaymentCapture"
        })
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a run's bank file pays only into the accounts it was approved with; treasury releases what it left out and the run is executed (#kind)", {
    where: [{kind: "suppliers"}, {kind: "payroll"}],
    when({kind}) {
        const payroll = kind === "payroll"
        const h = helper()
        const name = suffix => prefix + "_" + kind.toUpperCase() + "_" + suffix
        const account = (suffix, permissions) => h.user(f, (payroll ? "PR" : "SU") + suffix, permissions)
        const changedBank = supplier(name("CHANGED"), "444200" + Number(payroll))
        supplier(name("KEPT"), "444210" + Number(payroll))
        const misrouted = supplier(name("ROUTED"), "444230" + Number(payroll))
        const extra = payroll ? {invoiceTypeEnumId: "InvoicePayroll", payrollOrigin: "Y"} : {}
        const [changed, kept, routed] = ["CHANGED", "KEPT", "ROUTED"].map(suffix => bill(name(suffix), "60", extra))
        const usual = {...users}
        const treasury = payroll ? account("TREA", ["PAYABLE_VIEW", "PAYMENT_VIEW", "PAYMENT_EDIT", "PAYROLL_VIEW"]) : users.treasury
        if (payroll) {
            users.ap = account("AP", ["PAYABLE_VIEW", "PAYABLE_EDIT", "PAYROLL_VIEW"])
            users.runApprover = account("APP", ["PAYABLE_VIEW", "PAYMENT_RUN_APPROVE", "PAYROLL_VIEW"])
        }
        try {
            const paymentRunId = approvedRun("PiAch", [changed, kept, routed])
            login(treasury)
            const operationKey = prefix + "-LEFT-" + paymentRunId
            runs("claim#RunExecution", {paymentRunId, operationKey})
            for (const suffix of ["CHANGED", "KEPT", "ROUTED"]) runs("pay#RunSupplier", {paymentRunId, supplierPartyId: name(suffix)})
            // the supplier's account changes between the payment and the file
            login("john.doe")
            const newBank = h.call("mantle.account.PaymentMethodServices.update#BankAccount", {
                paymentMethodId: changedBank,
                accountNumber: "444220" + Number(payroll)
            }).paymentMethodId
            h.call("update#mantle.account.method.BankAccount", {paymentMethodId: misrouted, routingNumber: "1100"})
            const direct = () => {
                h.call("mantle.ext.account.NachaServices.generate#NachaFile", {paymentMethodId: bankId})
                return isInFile(runItem(paymentRunId, changed).paymentId)
            }
            const taken = [direct()]
            login(treasury)
            const execute = () => runs("execute#Run", {paymentRunId, operationKey})
            const resumed = execute()
            const before = runs("get#Run", {paymentRunId})
            const messages = [changed, routed].map(invoiceId => runItem(paymentRunId, invoiceId).resultMessage)
            const file = one("mantle.account.method.PaymentMethodFile", {paymentMethodFileId: resumed.paymentMethodFileId})
            login("john.doe")
            taken.push(direct())
            login(users.runApprover)
            const byApprover = refused("release#LeftOutPayments", {paymentRunId})
            login(usual.treasury)
            const byTreasury = payroll ? refused("release#LeftOutPayments", {paymentRunId}) : ""
            login(treasury)
            const released = runs("release#LeftOutPayments", {paymentRunId})
            const twice = refused("release#LeftOutPayments", {paymentRunId})
            // the file is cancelled before the bank had it: nothing writes another but its own action, by one who approves runs too,
            // and what was posted is not posted again
            const keptId = runItem(paymentRunId, kept).paymentId
            const postings = () => rows("mantle.ledger.transaction.AcctgTrans", {paymentId: keptId}).map(row => row.acctgTransId).sort()
            const posted = postings()
            const both = account("BOTH", ["PAYABLE_VIEW", "PAYMENT_VIEW", "PAYMENT_EDIT", "PAYMENT_RUN_APPROVE", "PAYROLL_VIEW"])
            const stopFile = paymentMethodFileId => {
                login(users.runApprover)
                cancelFile(paymentMethodFileId)
                const general = fromBank("NachaServices.generate#NachaFile", {paymentMethodId: bankId})
                login(treasury)
                const files = rows(FILE, {paymentMethodId: bankId}).length
                const asked = [runs("generate#RunFile", {paymentRunId}), runs("get#RunFile", {paymentRunId})]
                const page = runs("get#Run", {paymentRunId})
                return {
                    general: !general.fileId && !isInFile(keptId) && general.text,
                    runId: paymentRunId,
                    texts: asked.map(row => row.fileText),
                    says: asked.map(row => row.cancelledText).concat(page.run.fileCancelledText),
                    unsent: page.run.unsentText,
                    offered: page.capabilities.canWriteNewFile || page.capabilities.canResume,
                    refusals: [refused("write#NewRunFile", {paymentRunId}), refused("write#RunFile", {paymentRunId})],
                    status: one("mantle.account.payment.Payment", {paymentId: keptId}).statusId,
                    made: rows(FILE, {paymentMethodId: bankId}).length - files
                }
            }
            const writeNew = () => {
                login(both)
                const {run, capabilities} = runs("get#Run", {paymentRunId})
                const changed = refused("write#NewRunFile", {paymentRunId, paymentCount: run.newFileCount, paymentTotal: "1"})
                const written = runs("write#NewRunFile", {paymentRunId, paymentCount: run.newFileCount, paymentTotal: run.newFileTotal})
                login(treasury)
                return {changed, canWrite: capabilities.canWriteNewFile, count: run.newFileCount, total: num(run.newFileTotal), written}
            }
            const stops = [stopFile(resumed.paymentMethodFileId)]
            const cancelled = [refused("execute#Run", {paymentRunId, operationKey}), refused("release#LeftOutPayments", {paymentRunId})]
            const writes = [writeNew()]
            const finished = execute()
            // the same once the run is executed
            stops.push(stopFile(finished.paymentMethodFileId))
            writes.push(writeNew())
            login(both)
            const unneeded = refused("write#NewRunFile", {paymentRunId})
            login(treasury)
            const newFile = one(FILE, {paymentMethodFileId: runs("get#RunFile", {paymentRunId}).paymentMethodFileId})
            const reposted = postings()
            const keptPayment = one("mantle.account.payment.Payment", {paymentId: keptId})
            const after = runs("get#Run", {paymentRunId})
            login("john.doe")
            const [ended, sent] = [changed, kept].map(invoiceId => runItem(paymentRunId, invoiceId))
            const payment = one("mantle.account.payment.Payment", {paymentId: ended.paymentId})
            const events = rows("mantle.account.payment.PaymentLifecycleEvent", {paymentId: ended.paymentId})
            const again = approvedRun("PiAch", [changed])
            login(users.ap)
            runs("cancel#Run", {paymentRunId: again})
            return {payroll, taken, resumed, before, messages, posted, cancelled, stops, writes, unneeded, newFile, reposted, keptPayment, byApprover, byTreasury, released, twice, finished, after, ended, sent, payment, events,
                file, again: runItem(again, changed), newBank}
        } finally {
            Object.assign(users, usual)
        }
    },
    then({payroll, taken, resumed, before, messages, posted, cancelled, stops, writes, unneeded, newFile, reposted, keptPayment, byApprover, byTreasury, released, twice, finished, after, ended, sent, payment, events, file, again, newBank}) {
        taken == [false, false]
        resumed.complete == false && resumed.leftOutCount == 2 && resumed.executionMessage.includes("release the payments left out")
        !resumed.executionMessage.includes("not yet applied")
        before.capabilities.canReleaseLeftOut == true && before.run.leftOutCount == 2
        messages[0].includes("Not in the bank file: the supplier's bank account") && messages[1].includes("Not in the bank file: Routing Number")
        messages.every(message => message.includes("Release the payments left out"))
        cancelled[0].includes("BANK_FILE_CANCELLED") && cancelled[0].includes("Write a new bank file") && cancelled[1].includes("NOTHING_LEFT_OUT")
        stops.every(row => row.texts.every(text => text == null) && row.says.every(text => text.includes("was cancelled by ") && text.includes(" on ")))
        stops.every(row => !row.offered && row.status == "PmntAuthorized" && row.made == 0 && row.unsent == "1 payments are in no bank file: " + sent.paymentId)
        stops.every(row => row.general.includes("payment run " + row.runId + " was cancelled: payments " + sent.paymentId + ". Write a new bank file"))
        stops.every(row => row.refusals[0].includes("PAYMENT_RUN_APPROVE") && row.refusals[1].includes("BANK_FILE_CANCELLED"))
        writes.every(row => row.canWrite && row.count == 1 && row.total == 60 && row.changed.includes("RUN_CHANGED") && row.written.paymentCount == 1)
        unneeded.includes("BANK_FILE_NOT_CANCELLED") && after.run.unsentText == null
        newFile.paymentMethodFileId != file.paymentMethodFileId && Number(newFile.entryCount) == 1 && newFile.isCancelled != "Y"
        posted.length > 0 && reposted == posted && keptPayment.statusId == "PmntDelivered"
        Number(file.entryCount) == 1
        byApprover.includes("PERMISSION_DENIED")
        byTreasury.includes(payroll ? "PAYROLL_VIEW_REQUIRED" : "")
        released.releasedPaymentIds.length == 2 && released.releasedPaymentIds.includes(ended.paymentId) && twice.includes("NOTHING_LEFT_OUT")
        payment.statusId == "PmntCancelled" && payment.paymentTypeEnumId == (payroll ? "PtPayrollPayment" : payment.paymentTypeEnumId)
        events.length == 1 && events[0].action == "cancel" && events[0].beforeStatusId == "PmntAuthorized"
        finished.complete == true && finished.statusId == "PrunExecuted" && after.capabilities.canReleaseLeftOut == false
        ended.resultEnumId == "PrrFailed" && sent.resultEnumId == "PrrPaid"
        again.isSelected == "Y" && again.toPaymentMethodId == newBank
    }
})

feature("the bank's return of a payment whose file was cancelled opens its bill, marks the item and reverses the cash once (applied: #applied, gateway: #gateway)", {
    where: [{applied: true, gateway: false}, {applied: false, gateway: false}, {applied: true, gateway: true}],
    when({applied, gateway}) {
        const supplierPartyId = prefix + "_RETURN" + Number(applied) + Number(gateway)
        supplier(supplierPartyId, "44460" + Number(applied) + Number(gateway))
        const invoiceId = bill(supplierPartyId, "75")
        const paymentRunId = approvedRun("PiAch", [invoiceId])
        const operationKey = prefix + "-RETURN-" + paymentRunId
        login(users.treasury)
        if (applied) runs("execute#Run", {paymentRunId, operationKey})
        else {
            runs("claim#RunExecution", {paymentRunId, operationKey})
            runs("pay#RunSupplier", {paymentRunId, supplierPartyId})
            runs("write#RunFile", {paymentRunId})
        }
        login("john.doe")
        const {paymentId, resultEnumId} = runItem(paymentRunId, invoiceId)
        cancelFile(one("mantle.account.payment.PaymentRun", {paymentRunId}).paymentMethodFileId)
        // a gateway that the payment names and that was never asked is none of the return's business
        if (gateway) ec.entity.find("mantle.account.payment.Payment").condition({paymentId}).updateAll({paymentGatewayConfigId: gatewayId})
        const before = {resultEnumId, statusId: one("mantle.account.payment.Payment", {paymentId}).statusId, cash: cashOf(paymentId).length}
        helper().call("mantle.ext.account.NachaServices.import#NachaReturn", {paymentMethodId: bankId, nachaString: helper().returnText(paymentId, 75)})
        const book = one("mantle.account.invoice.InvoiceOrganization", {invoiceId, organizationPartyId: f.org, direction: "payable"})
        return {
            applied,
            before,
            statusId: one("mantle.account.payment.Payment", {paymentId}).statusId,
            item: runItem(paymentRunId, invoiceId),
            open: [book.statusId, num(helper().lib.totals(one("mantle.account.invoice.Invoice", {invoiceId})).unpaidTotal)],
            cash: cashOf(paymentId)
        }
    },
    then({applied, before, statusId, item, open, cash}) {
        before.statusId == "PmntAuthorized" && before.cash == 1 && before.resultEnumId == (applied ? "PrrPaid" : "PrrSent")
        statusId == "PmntDeclined"
        item.resultEnumId == "PrrReturned" && item.resultMessage.startsWith("R02")
        open == ["InvoiceApproved", 75]
        cash.length == 2 && cash.filter(row => row.reverseOfAcctgTransId).length == 1 && cash.filter(row => row.reversedByAcctgTransId).length == 1
    }
})

feature("a gateway's refusal to capture a payment that stands in the books reverses nothing", {
    when() {
        const supplierPartyId = prefix + "_REFUSED"
        supplier(supplierPartyId, "4446501")
        const invoiceId = bill(supplierPartyId, "65")
        const paymentRunId = approvedRun("PiAch", [invoiceId])
        login(users.treasury)
        runs("execute#Run", {paymentRunId, operationKey: prefix + "-REFUSED-" + paymentRunId})
        login("john.doe")
        const {paymentId} = runItem(paymentRunId, invoiceId)
        cancelFile(one("mantle.account.payment.PaymentRun", {paymentRunId}).paymentMethodFileId)
        ec.entity.find("mantle.account.payment.Payment").condition({paymentId})
            .updateAll({paymentGatewayConfigId: gatewayId, paymentRefNum: "RUNF-1"})
        helper().call("mantle.account.PaymentServices.capture#SinglePayment", {paymentId})
        return {
            statusId: one("mantle.account.payment.Payment", {paymentId}).statusId,
            cash: cashOf(paymentId),
            applied: rows("mantle.account.payment.PaymentApplication", {paymentId}).map(row => num(row.amountApplied)),
            item: runItem(paymentRunId, invoiceId).resultEnumId
        }
    },
    then({statusId, cash, applied, item}) {
        statusId == "PmntDeclined" && item == "PrrPaid"
        cash.length == 1 && cash[0].reversedByAcctgTransId == null && applied == [65]
    }
})

feature("checks of an executed run whose Positive Pay file was cancelled go in the run's new file alone, other checks in one from the bank account", {
    when() {
        const h = helper()
        const supplierPartyId = prefix + "_CHECKS"
        supplier(supplierPartyId, "4446701")
        const checkBankId = h.call("mantle.account.PaymentMethodServices.create#BankAccount", {
            ownerPartyId: f.org, bankName: "Check Bank", routingNumber: "021000021", accountNumber: "5550002222", typeEnumId: "BatChecking",
            currencyUomId: "USD", posPayFormatEnumId: "PmftCityBankCnb", posPayBankNumber: "123", nextCheckNumber: 501
        }).paymentMethodId
        const invoiceId = bill(supplierPartyId, "55")
        const paymentRunId = approvedRun("PiCompanyCheck", [invoiceId], checkBankId)
        login(users.treasury)
        const executed = runs("execute#Run", {paymentRunId, operationKey: prefix + "-CHECKS-" + paymentRunId})
        login("john.doe")
        const {paymentId} = runItem(paymentRunId, invoiceId)
        cancelFile(executed.paymentMethodFileId)
        const input = {paymentMethodId: checkBankId}
        const job = fromBank("PositivePayServices.send#PositivePayJob", input)
        const taken = [isInFile(paymentId)]
        // dated now, not at the fixtures' noon: a file takes no payment dated later than it is made
        const otherId = h.payment(f, "12", "payable", {
            toPartyId: supplierPartyId, paymentMethodId: checkBankId, paymentRefNum: "900", effectiveDate: ec.user.nowTimestamp
        })
        const general = fromBank("PositivePayServices.generate#PositivePayFile", input)
        taken.push(isInFile(paymentId), isInFile(otherId))
        login(h.user(f, "CHECKBOTH", ["PAYABLE_VIEW", "PAYMENT_VIEW", "PAYMENT_EDIT", "PAYMENT_RUN_APPROVE"]))
        const written = runs("write#NewRunFile", {paymentRunId})
        login("john.doe")
        return {paymentRunId, paymentId, executed, job, general, taken, written, isWritten: isInFile(paymentId)}
    },
    then({paymentRunId, paymentId, executed, job, general, taken, written, isWritten}) {
        executed.statusId == "PrunExecuted" && executed.paymentMethodFileId != null
        const says = "the bank file of payment run " + paymentRunId + " was cancelled: payments " + paymentId + ". Write a new bank file"
        job.text.includes(says) && job.fileId == null
        general.text.includes(says) && general.count == 1
        taken == [false, false, true]
        written.paymentCount == 1 && isWritten && written.paymentMethodFileId != general.fileId
    }
})

feature("a payment that the new file of an executed run leaves out goes, given the current account, in a file from the bank account", {
    when() {
        const [keptParty, movedParty] = ["KEEP", "MOVE"].map(suffix => prefix + "_LATER_" + suffix)
        supplier(keptParty, "4446801")
        const paymentMethodId = supplier(movedParty, "4446802")
        const [kept, moved] = [keptParty, movedParty].map(partyId => bill(partyId, "45"))
        const paymentRunId = approvedRun("PiAch", [kept, moved])
        login(users.treasury)
        const executed = runs("execute#Run", {paymentRunId, operationKey: prefix + "-LATER-" + paymentRunId})
        login("john.doe")
        const [keptId, movedId] = [kept, moved].map(invoiceId => runItem(paymentRunId, invoiceId).paymentId)
        cancelFile(executed.paymentMethodFileId)
        const input = {paymentMethodId: bankId}
        const none = fromBank("NachaServices.generate#NachaFile", input)
        const changed = {paymentMethodId, accountNumber: "4446803"}
        const toPaymentMethodId = helper().call("mantle.account.PaymentMethodServices.update#BankAccount", changed).paymentMethodId
        login(helper().user(f, "LATERBOTH", ["PAYABLE_VIEW", "PAYMENT_VIEW", "PAYMENT_EDIT", "PAYMENT_RUN_APPROVE"]))
        const written = runs("write#NewRunFile", {paymentRunId})
        login(users.treasury)
        const inRunFile = [isInFile(keptId), isInFile(movedId)]
        helper().call("mantle.account.PaymentServices.update#Payment", {paymentId: movedId, toPaymentMethodId})
        const general = byApprover()
        return {executed, none, ids: [keptId, movedId], written, inRunFile, general, isSent: isInFile(movedId)}
    },
    then({executed, none, ids, written, inRunFile, general, isSent}) {
        executed.statusId == "PrunExecuted"
        none.fileId == null && ids.every(paymentId => none.text.includes(paymentId))
        written.paymentCount == 1 && inRunFile == [true, false]
        general.fileId != null && isSent && !general.text.includes("Left out")
    }
})

feature("a payment dated after the run's pay date once the file was cancelled is not in the run's new file, but in one from the bank account (executed: #isExecuted)", {
    where: [{isExecuted: true}, {isExecuted: false}],
    when({isExecuted}) {
        const parties = ["STAY", "DATE"].map(suffix => prefix + "_DATED_" + suffix + Number(isExecuted))
        parties.forEach((partyId, index) => supplier(partyId, "44469" + Number(isExecuted) + index))
        const [stay, dated] = parties.map(partyId => bill(partyId, "35"))
        const paymentRunId = approvedRun("PiAch", [stay, dated])
        const operationKey = prefix + "-DATED-" + paymentRunId
        const execute = () => runs("execute#Run", {paymentRunId, operationKey})
        login(users.treasury)
        if (isExecuted) execute()
        else {
            runs("claim#RunExecution", {paymentRunId, operationKey})
            for (const supplierPartyId of parties) runs("pay#RunSupplier", {paymentRunId, supplierPartyId})
            runs("write#RunFile", {paymentRunId})
        }
        login("john.doe")
        const [stayId, datedId] = [stay, dated].map(invoiceId => runItem(paymentRunId, invoiceId).paymentId)
        cancelFile(one("mantle.account.payment.PaymentRun", {paymentRunId}).paymentMethodFileId)
        login(users.treasury)
        const later = Number(ec.user.nowTimestamp) + 2 * 86400000
        helper().call("mantle.account.PaymentServices.update#Payment", {paymentId: datedId, effectiveDate: later})
        login(helper().user(f, "DATEBOTH" + Number(isExecuted), ["PAYABLE_VIEW", "PAYMENT_VIEW", "PAYMENT_EDIT", "PAYMENT_RUN_APPROVE"]))
        const {run} = runs("get#Run", {paymentRunId})
        const written = runs("write#NewRunFile", {paymentRunId, paymentCount: run.newFileCount, paymentTotal: run.newFileTotal})
        login(users.treasury)
        const inRunFile = [stayId, datedId].map(isInFile)
        const waiting = isExecuted ? null : execute()
        const message = runItem(paymentRunId, dated).resultMessage
        const thruDate = later + 1000
        const job = {...fromBank("NachaServices.generate#NachaFile", {paymentMethodId: bankId, thruDate}), sent: isInFile(datedId)}
        const general = byApprover({thruDate})
        const sent = isInFile(datedId)
        login(users.treasury)
        const finished = isExecuted ? null : execute()
        login("john.doe")
        return {isExecuted, datedId, run, written, inRunFile, waiting, message, job, general, sent, finished,
            paymentRunId, item: runItem(paymentRunId, dated),
            cash: cashOf(datedId).length}
    },
    then({isExecuted, datedId, run, written, inRunFile, waiting, message, job, general, sent, finished, paymentRunId, item, cash}) {
        run.newFileCount == 1 && num(run.newFileTotal) == 35 && written.paymentCount == 1 && num(written.paymentTotal) == 35
        inRunFile == [true, false]
        message.includes("its date is after the run's pay date")
        message.includes("Put payment " + datedId + " in a file from the bank account once its date has come")
        !job.fileId && !job.sent && job.text.includes("payment run " + paymentRunId + " was cancelled: payments " + datedId + ". Someone who approves")
        general.fileId != null && sent && !general.text.includes("Left out")
        isExecuted || (waiting.complete == false && finished.complete == true)
        item.resultEnumId == "PrrPaid" && cash == 1
    }
})

feature("a payment of a cancelled file whose supplier changed the account goes in a file from the bank account, and its run then finishes", {
    when() {
        const supplierPartyId = prefix + "_REDIRECT"
        const paymentMethodId = supplier(supplierPartyId, "4447001")
        const invoiceId = bill(supplierPartyId, "85")
        const paymentRunId = approvedRun("PiAch", [invoiceId])
        const operationKey = prefix + "-REDIRECT-" + paymentRunId
        login(users.treasury)
        runs("claim#RunExecution", {paymentRunId, operationKey})
        runs("pay#RunSupplier", {paymentRunId, supplierPartyId})
        runs("write#RunFile", {paymentRunId})
        login("john.doe")
        const {paymentId} = runItem(paymentRunId, invoiceId)
        cancelFile(one("mantle.account.payment.PaymentRun", {paymentRunId}).paymentMethodFileId)
        const newBank = helper().call("mantle.account.PaymentMethodServices.update#BankAccount", {paymentMethodId, accountNumber: "4447002"}).paymentMethodId
        const isTaken = () => {
            byApprover()
            login(users.treasury)
            return isInFile(paymentId)
        }
        login(users.treasury)
        const waiting = runs("execute#Run", {paymentRunId, operationKey})
        const message = runItem(paymentRunId, invoiceId).resultMessage
        const taken = [isTaken()]
        helper().call("mantle.account.PaymentServices.update#Payment", {paymentId, toPaymentMethodId: newBank})
        taken.push(isTaken())
        const finished = runs("execute#Run", {paymentRunId, operationKey})
        login("john.doe")
        return {waiting, paymentId, message, taken, finished, item: runItem(paymentRunId, invoiceId), cash: cashOf(paymentId).length}
    },
    then({waiting, paymentId, message, taken, finished, item, cash}) {
        waiting.complete == false && waiting.unsentText == "1 payments are in no bank file: " + paymentId
        message.includes("Give payment " + paymentId + " the supplier's current account")
        taken == [false, true]
        finished.complete == true && finished.unsentText == null
        item.resultEnumId == "PrrPaid" && item.resultMessage == null && cash == 1
    }
})
