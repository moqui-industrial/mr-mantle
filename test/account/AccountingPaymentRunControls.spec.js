// Payment run and term controls: a supplier paid once whatever runs it twice, an execution answered from its operation
// record, a run whose bank file fails stays approved and holds its bills until the same key resumes it, a pay date in
// the past and a bank account without NACHA settings are refused, a due schedule rewritten after Resume Changes and kept
// in calendar days, bank accounts added or ended void approvals, a return file returns only the run's payments at their
// amounts and imported twice changes nothing, and a payable
// discount within its terms is issued without approval while a write-off needs an approver. Standalone.
const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const runs = (name, p) => helper().call("mantle.account.PaymentRunServices." + name, p)
const refused = (name, p) => helper().rejected(name.includes(".") ? name : "mantle.account.PaymentRunServices." + name, p)
const one = (entity, key) => helper().lib.one(entity, key)
const rows = (entity, key) => helper().lib.rows(entity, key)
const num = value => Number(String(value))
const prefix = "NATIVE_RUNC"
const supplierA = prefix + "_SUP_A",
    supplierB = prefix + "_SUP_B"
let f, users, bankId, today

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
function approvedRun(instrument, keep) {
    login(users.ap)
    const made = runs("create#Run", {
        organizationPartyId: f.org,
        paymentMethodId: bankId,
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

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const h = helper()
        f = h.fixtures(prefix)
        today = ec.l10n.format(ec.user.nowTimestamp, "yyyy-MM-dd")
        users = Object.assign({}, f.users, {
            runApprover: h.user(f, "RUNAPP", ["PAYABLE_VIEW", "PAYMENT_RUN_APPROVE"]),
            far: h.user(f, "FAR", ["PAYABLE_VIEW"])
        })
        bankId = h.call("mantle.account.PaymentMethodServices.create#BankAccount", {
            ownerPartyId: f.org,
            bankName: "Test Bank",
            routingNumber: "021000021",
            accountNumber: "5550001111",
            typeEnumId: "BatChecking",
            currencyUomId: "USD",
            companyNameOnAccount: "Run Org",
            lastCheckNumber: 7000,
            nachaImmedDest: "021000021",
            nachaImmedOrig: "1234567890",
            nachaCompanyId: "1234567890",
            nachaEntryDescription: "SUPPLIERS"
        }).paymentMethodId
        supplier(supplierA, "4441001")
        supplier(supplierB, "4441002")
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a supplier is paid once when its payment runs twice, and the completed execution answers from its record", {
    when() {
        const billA = bill(supplierA, "100")
        const paymentRunId = approvedRun("PiCompanyCheck", [billA])
        login(users.treasury)
        const operationKey = prefix + "-CHK-" + paymentRunId
        runs("claim#RunExecution", {paymentRunId, operationKey})
        runs("pay#RunSupplier", {paymentRunId, supplierPartyId: supplierA})
        runs("pay#RunSupplier", {paymentRunId, supplierPartyId: supplierA})
        const executed = runs("execute#Run", {paymentRunId, operationKey})
        const again = runs("execute#Run", {paymentRunId, operationKey})
        login("john.doe")
        const payments = rows("mantle.account.payment.Payment", {toPartyId: supplierA, fromPartyId: f.org})
        return {executed, again, payments, record: one("mantle.ledger.transaction.PostingOperation", {operationKey})}
    },
    then({executed, again, payments, record}) {
        payments.length == 1
        executed.complete == true
        executed.statusId == "PrunExecuted"
        again.alreadyExecuted == true
        record.operationType == "PaymentRunExecute"
    }
})

feature("an ACH run whose bank file fails stays approved, holds its bills from other runs, and its key resumes it", {
    when() {
        const billB = bill(supplierB, "200")
        const paymentRunId = approvedRun("PiAch", [billB])
        // the bank's entry description is now too long for a NACHA file: the file fails after the payment is made
        helper().call("update#mantle.account.method.BankAccount", {
            paymentMethodId: bankId,
            nachaEntryDescription: "SUPPLIERS-LONG"
        })
        login(users.treasury)
        const operationKey = prefix + "-ACH-" + paymentRunId
        const stuck = runs("execute#Run", {paymentRunId, operationKey})
        const held = runs("get#Run", {paymentRunId})
        login(users.ap)
        const other = runs("create#Run", {
            organizationPartyId: f.org,
            paymentMethodId: bankId,
            paymentInstrumentEnumId: "PiCompanyCheck",
            dueThroughDate: "2099-12-31",
            payDate: today
        })
        const otherItem = runItem(other.paymentRunId, billB)
        runs("cancel#Run", {paymentRunId: other.paymentRunId})
        login("john.doe")
        helper().call("update#mantle.account.method.BankAccount", {paymentMethodId: bankId, nachaEntryDescription: "SUPPLIERS"})
        login(users.treasury)
        const resumed = runs("execute#Run", {paymentRunId, operationKey})
        login("john.doe")
        return {stuck, held, otherItem, resumed, bill: one("mantle.account.invoice.InvoiceAndOrganization", {direction: "payable", invoiceId: billB}), paymentRunId}
    },
    then({stuck, held, otherItem, resumed, bill}) {
        stuck.complete == false
        stuck.statusId == "PrunApproved"
        stuck.executionMessage.includes("bank file")
        held.capabilities.canResume == true
        held.capabilities.canExecute == false
        held.run.executeOperationKey != null
        otherItem.excludeReasonEnumId == "PrxInOtherRun"
        otherItem.excludeComment.includes("not applied yet")
        resumed.complete == true
        resumed.statusId == "PrunExecuted"
        bill.statusId == "InvoicePmtSent"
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
                return rows("mantle.account.payment.PaymentLeg", {paymentId: runItem(paymentRunId, changed).paymentId})
                    .some(row => row.paymentMethodFileId)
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
            // the file is cancelled before the bank had it: the run writes another, and what was posted is not posted again
            const keptId = runItem(paymentRunId, kept).paymentId
            const postings = () => rows("mantle.ledger.transaction.AcctgTrans", {paymentId: keptId}).map(row => row.acctgTransId).sort()
            const posted = postings()
            login(users.runApprover)
            h.call("mantle.account.PaymentMethodServices.cancel#PaymentMethodFile", {paymentMethodFileId: resumed.paymentMethodFileId})
            login(treasury)
            const cancelled = [runs("get#RunFile", {paymentRunId}).paymentMethodFileId, refused("release#LeftOutPayments", {paymentRunId})]
            const finished = execute()
            const newFile = one("mantle.account.method.PaymentMethodFile", {paymentMethodFileId: finished.paymentMethodFileId})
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
            return {payroll, taken, resumed, before, messages, posted, cancelled, newFile, reposted, keptPayment, byApprover, byTreasury, released, twice, finished, after, ended, sent, payment, events,
                file, again: runItem(again, changed), newBank}
        } finally {
            Object.assign(users, usual)
        }
    },
    then({payroll, taken, resumed, before, messages, posted, cancelled, newFile, reposted, keptPayment, byApprover, byTreasury, released, twice, finished, after, ended, sent, payment, events, file, again, newBank}) {
        taken == [false, false]
        resumed.complete == false && resumed.leftOutCount == 2 && resumed.executionMessage.includes("release the payments left out")
        !resumed.executionMessage.includes("not yet applied")
        before.capabilities.canReleaseLeftOut == true && before.run.leftOutCount == 2
        messages[0].includes("Not in the bank file: the supplier's bank account") && messages[1].includes("Not in the bank file: Routing Number")
        messages.every(message => message.includes("Release the payments left out"))
        cancelled[0] == null && cancelled[1].includes("NOTHING_LEFT_OUT")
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

feature("a sister company whose books would refuse the payment is not paid by a run, which pays the others and says whose books refused", {
    when() {
        const {fixtures, invoice, call} = helper()
        const sister = fixtures(prefix + "_SISTER")
        call("mantle.account.PaymentMethodServices.create#BankAccount", {
            ownerPartyId: sister.org,
            bankName: "Sister Bank",
            routingNumber: "011000015",
            accountNumber: "4441003",
            typeEnumId: "BatChecking",
            companyNameOnAccount: sister.org
        })
        const refusedBill = invoice(sister, "60", "receivable", {toPartyId: f.org})
        const books = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
        books.set({invoiceId: refusedBill, organizationPartyId: f.org, direction: "payable", statusId: "InvoiceApproved"})
        const setClosed = isClosed => {
            for (const {timePeriodId} of rows("mantle.party.time.TimePeriod", {partyId: sister.org}))
                call("update#mantle.party.time.TimePeriod", {timePeriodId, isClosed})
        }
        setClosed("Y")
        const run = (instrument, supplierPartyId, amount) => {
            const bills = [refusedBill, bill(supplierPartyId, amount)]
            const paymentRunId = approvedRun(instrument, bills)
            login(users.treasury)
            const {complete} = runs("execute#Run", {paymentRunId, operationKey: prefix + "-SIS-" + instrument + amount})
            login("john.doe")
            return {complete, items: bills.map(invoiceId => runItem(paymentRunId, invoiceId))}
        }
        const results = [run("PiAch", supplierB, "70"), run("PiCompanyCheck", supplierA, "80")]
        // its periods open, and no account for what it is paid
        setClosed("N")
        for (const {paymentTypeGlAccountId} of rows("mantle.ledger.config.PaymentTypeGlAccount",
            {organizationPartyId: sister.org, paymentTypeEnumId: "PtInvoicePayment"}))
            call("update#mantle.ledger.config.PaymentTypeGlAccount", {paymentTypeGlAccountId, glAccountId: null})
        results.push(run("PiAch", supplierB, "71"))
        return {results}
    },
    then({results}) {
        results.every(({complete, items: [refusal, paid]}, index) => complete && refusal.resultEnumId === "PrrFailed" &&
            refusal.resultMessage.includes(["PERIOD_CLOSED", "PERIOD_CLOSED", "MAPPING_MISSING"][index]) && refusal.resultMessage.includes("in the books of ") && paid.resultEnumId === "PrrPaid")
    }
})

// SEC-BOS-81: a return file names its payments by id; the run's import returns only the payments of the organization's executed
// runs on the bank account, at the entry's amount, so an entry naming another organization's payment or a payment of the bank
// account no run made is skipped while the run's proper entry is returned, and a file naming the run's payment at another
// amount alone returns nothing. A payment editor needs bank reconciliation or payment run approval (payroll's) to import
feature("a return file declines only the bank account's run payments at their amounts, and imported again changes nothing", {
    when() {
        login("john.doe")
        const run = rows("mantle.account.payment.PaymentRun", {organizationPartyId: f.org}).find(
            row => row.paymentInstrumentEnumId === "PiAch" && row.statusId === "PrunExecuted"
        )
        const item = rows("mantle.account.payment.PaymentRunItem", {paymentRunId: run.paymentRunId}).find(row => row.paymentId)
        const otherOrg = prefix + "_OTHER_ORG"
        const otherBankId = supplier(otherOrg, "4441009")
        const delivered = (fromPartyId, paymentMethodId) =>
            helper().call("create#mantle.account.payment.Payment", {
                fromPartyId,
                toPartyId: supplierB,
                paymentMethodId,
                paymentInstrumentEnumId: "PiAch",
                paymentTypeEnumId: "PtInvoicePayment",
                statusId: "PmntDelivered",
                amount: "200",
                amountUomId: "USD",
                effectiveDate: ec.user.nowTimestamp
            }).paymentId
        const foreignId = delivered(otherOrg, otherBankId)
        const outsideId = delivered(f.org, bankId)
        const pad = (text, n) => String(text).padEnd(n, " ").slice(0, n)
        const entry = (paymentId, cents) =>
            "6" +
            "22" +
            "01100001" +
            "5" +
            pad("4441002", 17) +
            String(cents).padStart(10, "0") +
            pad(paymentId, 15) +
            pad("B", 22) +
            "  1011000010000001"
        const returned =
            "7" + "99" + "R01" + "011000010000001" + "      " + "01100001" + pad("Insufficient funds", 44) + "011000010000009"
        const end = "9" + " ".repeat(93)
        const text = [
            entry(foreignId, 20000),
            returned,
            entry(outsideId, 20000),
            returned,
            entry(item.paymentId, 20000),
            returned,
            end
        ]
        const payOnly = helper().user(f, "PAYONLY", ["PAYABLE_VIEW", "PAYMENT_EDIT"])
        const payrollRunner = helper().user(f, "PAYRUN", ["PAYABLE_VIEW", "PAYMENT_EDIT", "PAYMENT_RUN_APPROVE"])
        const request = {paymentRunId: run.paymentRunId, nachaString: text.join("\n")}
        login(users.treasury)
        const wrongAmount = runs("import#RunReturn", {
            paymentRunId: run.paymentRunId,
            nachaString: [entry(item.paymentId, 19999), returned, end].join("\n")
        })
        const afterWrong = one("mantle.account.payment.Payment", {paymentId: item.paymentId}).statusId
        login(payOnly)
        const notImporter = refused("import#RunReturn", request)
        login(payrollRunner)
        const first = runs("import#RunReturn", request)
        login(users.treasury)
        const second = runs("import#RunReturn", request)
        login("john.doe")
        return {
            wrongAmount,
            afterWrong,
            notImporter,
            first,
            second,
            responses: rows("mantle.account.method.PaymentGatewayResponse", {paymentId: item.paymentId}).length,
            returned: runItem(run.paymentRunId, item.invoiceId),
            payment: one("mantle.account.payment.Payment", {paymentId: item.paymentId}),
            foreign: one("mantle.account.payment.Payment", {paymentId: foreignId}),
            outside: one("mantle.account.payment.Payment", {paymentId: outsideId}),
            otherResponses:
                rows("mantle.account.method.PaymentGatewayResponse", {paymentId: foreignId}).length +
                rows("mantle.account.method.PaymentGatewayResponse", {paymentId: outsideId}).length
        }
    },
    then({wrongAmount, afterWrong, notImporter, first, second, responses, returned, payment, foreign, outside, otherResponses}) {
        wrongAmount.returnedPaymentIds.length == 0
        afterWrong == "PmntDelivered"
        notImporter.includes("PERMISSION_DENIED")
        first.returnedPaymentIds.length == 1
        second.returnedPaymentIds.length == 0
        responses == 1
        returned.resultEnumId == "PrrReturned"
        payment.statusId == "PmntDeclined"
        foreign.statusId == "PmntDelivered"
        outside.statusId == "PmntDelivered"
        otherResponses == 0
    }
})

feature("a pay date in the past and a bank account without NACHA settings are refused", {
    when() {
        const billC = bill(supplierA, "30")
        const paymentRunId = approvedRun("PiCompanyCheck", [billC])
        login("john.doe")
        helper().call("update#mantle.account.payment.PaymentRun", {paymentRunId, payDate: "2000-01-03"})
        login(users.treasury)
        const late = refused("execute#Run", {paymentRunId, operationKey: prefix + "-LATE"})
        login(users.ap)
        runs("cancel#Run", {paymentRunId})
        login("john.doe")
        const plainBank = helper().call("mantle.account.PaymentMethodServices.create#BankAccount", {
            ownerPartyId: f.org,
            bankName: "Plain Bank",
            routingNumber: "021000021",
            accountNumber: "5550002222",
            typeEnumId: "BatChecking"
        }).paymentMethodId
        login(users.ap)
        const noNacha = refused("create#Run", {
            organizationPartyId: f.org,
            paymentMethodId: plainBank,
            paymentInstrumentEnumId: "PiAch",
            dueThroughDate: today,
            payDate: today
        })
        return {late, noNacha}
    },
    then({late, noNacha}) {
        late.includes("PAY_DATE_PAST")
        noNacha.includes("BANK_ACCOUNT_NACHA_MISSING")
    }
})

feature("a supplier's bank account added, ended or given an end date voids an approved run that pays it; the run says whose account changed since they were last paid", {
    when() {
        const billD = bill(supplierA, "40")
        const paymentRunId = approvedRun("PiAch", [billD])
        login("john.doe")
        const newBank = helper().call("mantle.account.PaymentMethodServices.create#BankAccount", {
            ownerPartyId: supplierA,
            bankName: "New Bank",
            routingNumber: "011000015",
            accountNumber: "4449999",
            typeEnumId: "BatChecking",
            companyNameOnAccount: supplierA
        }).paymentMethodId
        const afterAdd = one("mantle.account.payment.PaymentRun", {paymentRunId})
        const takesNew = runItem(paymentRunId, billD).toPaymentMethodId
        const approveAgain = () => {
            login(users.runApprover)
            runs("approve#Run", {paymentRunId, lastUpdatedStamp: stamp(paymentRunId)})
            const {run, runItems} = runs("get#Run", {paymentRunId})
            login("john.doe")
            return [run.changedBankCount, runItems.find(row => row.invoiceId === billD).bankChanged]
        }
        const state = () => one("mantle.account.payment.PaymentRun", {paymentRunId}).statusId
        const warnedNew = approveAgain()
        const mutable = parameters =>
            helper().call("mantle.account.PaymentMethodServices.update#PaymentMethodMutable", {paymentMethodId: newBank, ...parameters})
        mutable({description: "New account"})
        const described = state()
        mutable({thruDate: ec.user.nowTimestamp})
        const endDated = state()
        const takesOld = runItem(paymentRunId, billD).toPaymentMethodId
        // paid into the account since
        ec.entity
            .makeValue("mantle.account.payment.Payment")
            .setAll({paymentTypeEnumId: "PtInvoicePayment", paymentInstrumentEnumId: "PiAch", statusId: "PmntDelivered", fromPartyId: f.org,
                toPartyId: supplierA, toPaymentMethodId: takesOld, amount: 1, amountUomId: "USD", effectiveDate: ec.user.nowTimestamp})
            .setSequencedIdPrimary()
            .create()
        // a later payment that named no account leaves the last one that did
        ec.entity
            .makeValue("mantle.account.payment.Payment")
            .setAll({paymentTypeEnumId: "PtInvoicePayment", paymentInstrumentEnumId: "PiCompanyCheck", statusId: "PmntDelivered",
                fromPartyId: f.org, toPartyId: supplierA, amount: 1, amountUomId: "USD", effectiveDate: ec.user.nowTimestamp})
            .setSequencedIdPrimary()
            .create()
        const warnedOld = approveAgain()
        // another account's end, already past, and its corrected date change nothing; an end of the account the run pays into does
        // once it falls on the pay date or before, though it is still to come
        helper().call("mantle.account.PaymentMethodServices.delete#PaymentMethod", {paymentMethodId: newBank})
        const card = helper().call("create#mantle.account.method.PaymentMethod", {ownerPartyId: supplierA, paymentMethodTypeEnumId: "PmtCreditCard",
            fromDate: 0}).paymentMethodId
        helper().call("mantle.account.PaymentMethodServices.update#PaymentMethodMutable", {paymentMethodId: card, thruDate: ec.user.nowTimestamp})
        const afterOther = state()
        const endAt = days => {
            helper().call("mantle.account.PaymentMethodServices.update#PaymentMethodMutable", {paymentMethodId: takesOld,
                thruDate: new Date(Number(ec.user.nowTimestamp) + days * 86400000)})
            return state()
        }
        const endLater = endAt(5)
        const endToday = (() => {
            const endOfDay = ec.l10n.parseTimestamp(today + " 23:59:59", "yyyy-MM-dd HH:mm:ss")
            helper().call("mantle.account.PaymentMethodServices.update#PaymentMethodMutable", {paymentMethodId: takesOld, thruDate: endOfDay})
            return state()
        })()
        const noBank = runItem(paymentRunId, billD).toPaymentMethodId
        helper().call("update#mantle.account.method.PaymentMethod", {paymentMethodId: takesOld, thruDate: null})
        login(users.ap)
        runs("cancel#Run", {paymentRunId})
        return {newBank, afterAdd, takesNew, warnedNew, described, endDated, takesOld, warnedOld, afterOther, endLater, endToday, noBank}
    },
    then({newBank, afterAdd, takesNew, warnedNew, described, endDated, takesOld, warnedOld, afterOther, endLater, endToday, noBank}) {
        warnedNew == [1, true]
        described == "PrunApproved"
        endDated == "PrunDraft"
        takesOld != null && takesOld != newBank
        warnedOld == [0, false]
        afterAdd.statusId == "PrunDraft"
        takesNew == newBank
        afterOther == "PrunApproved" && endLater == "PrunApproved"
        endToday == "PrunDraft" && noBank == null
    }
})

feature("a due schedule is rewritten when an approved bill is changed and approved again", {
    when() {
        const billE = bill(supplierA, "1000", {settlementTermId: "Net30Disc2Pct10"})
        const first = rows("mantle.account.invoice.InvoiceDueSchedule", {invoiceId: billE})
        ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js").set({invoiceId: billE, direction: "payable", statusId: "InvoiceReceived"})
        const cleared = rows("mantle.account.invoice.InvoiceDueSchedule", {invoiceId: billE})
        const item = rows("mantle.account.invoice.InvoiceItem", {invoiceId: billE})[0]
        helper().call("update#mantle.account.invoice.InvoiceItem", {
            invoiceId: billE,
            invoiceItemSeqId: item.invoiceItemSeqId,
            amount: "800"
        })
        ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js").set({invoiceId: billE, direction: "payable", statusId: "InvoiceApproved"})
        const second = rows("mantle.account.invoice.InvoiceDueSchedule", {invoiceId: billE})
        // read by a user far ahead of the server's zone: the dates are the bill's book day and its days
        helper().call("update#moqui.security.UserAccount", {userId: users.far, timeZone: "Pacific/Kiritimati"})
        login(users.far)
        const far = helper().call("mantle.account.InvoiceServices.get#InvoiceDueSchedule", {invoiceId: billE})
        login("john.doe")
        const bookDay = helper().lib.policy.calendarDateText(
            one("mantle.account.invoice.InvoiceAndOrganization", {direction: "payable", invoiceId: billE}).accountingDate
        )
        const terms = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentTerms.js")
        return {first, cleared, second, far, expected: terms.addDays(bookDay, 10)}
    },
    then({first, cleared, second, far, expected}) {
        num(first[0].discountAmount) == 20
        cleared.length == 0
        num(second[0].amount) == 800
        num(second[0].discountAmount) == 16
        far.scheduleRows[0].discountDateText == expected
    }
})

feature("a payable discount within its terms is issued without approval; AP's write-off is refused for approval", {
    when() {
        const h = helper()
        const billF = bill(supplierA, "500", {settlementTermId: "Net30Disc2Pct10"})
        const scope = {organizationPartyId: f.org, partyId: supplierA, direction: "payable", currencyUomId: "USD"}
        const review = adjustments => {
            const keys = adjustments.map(row => h.key("invoice", row.invoiceId))
            const selected = h.native("find#OpenItems", Object.assign({selectedKeyList: keys}, scope)).selectedRows
            return h.native(
                "preview#Settlement",
                Object.assign({}, scope, {
                    effectiveDate: f.timestamp,
                    adjustments,
                    sourceVersions: Object.fromEntries(selected.map(row => [row.sourceKey, row.version]))
                })
            )
        }
        login(users.ap)
        let writeOff = ""
        try {
            review([{invoiceId: billF, itemTypeEnumId: "ItemWriteOff", amount: "5", glAccountId: "550000000", reason: "Small"}])
        } catch (error) {
            ec.message.clearErrors()
            writeOff = String(error.message)
        }
        const preview = review([{invoiceId: billF, itemTypeEnumId: "ItemPromptDiscount", amount: "10", reason: "Early"}])
        const applied = h.confirm(preview)
        login("john.doe")
        const credit = one("mantle.account.invoice.InvoiceAndOrganization", {direction: "payable", invoiceId: applied.adjustmentInvoiceIds[0]})
        const issued = ["InvoiceFinalized", "InvoicePmtRecvd", "InvoicePmtSent"].includes(credit.statusId)
        return {writeOff, applied, credit, issued}
    },
    then({writeOff, applied, credit, issued}) {
        writeOff.includes("ADJUSTMENT_APPROVAL_REQUIRED")
        applied.adjustmentInvoiceIds.length == 1
        credit.creditForInvoiceId != null
        credit.financeDirection == "payable"
        issued == true
    }
})

feature("a bill another run took is not put back nor paid twice, and a failed supplier's bills are free again", {
    when() {
        const billX = bill(supplierA, "70"),
            billW = bill(supplierB, "35")
        // run A selects X, then AP leaves it out
        login(users.ap)
        const runA = runs("create#Run", {
            organizationPartyId: f.org,
            paymentMethodId: bankId,
            paymentInstrumentEnumId: "PiCompanyCheck",
            dueThroughDate: "2099-12-31",
            payDate: today
        }).paymentRunId
        const itemA = runItem(runA, billX)
        for (const item of rows("mantle.account.payment.PaymentRunItem", {paymentRunId: runA}))
            if (item.isSelected === "Y")
                runs("store#RunItem", {paymentRunId: runA, paymentRunItemSeqId: item.paymentRunItemSeqId, isSelected: "N"})
        // run B pays X and W; W is held after approval and its supplier fails; B's bank file fails, so X's payment waits
        const runB = approvedRun("PiAch", [billX, billW])
        login("john.doe")
        helper().call("mantle.account.InvoiceServices.hold#Invoice", {invoiceId: billW, holdReasonEnumId: "IhrApReview"})
        login("john.doe")
        helper().call("update#mantle.account.method.BankAccount", {
            paymentMethodId: bankId,
            nachaEntryDescription: "SUPPLIERS-LONG"
        })
        login(users.treasury)
        const keyB = prefix + "-B-" + runB
        const stuck = runs("execute#Run", {paymentRunId: runB, operationKey: keyB})
        const failedW = runItem(runB, billW)
        // X cannot go back into A
        login(users.ap)
        const putBack = refused("store#RunItem", {
            paymentRunId: runA,
            paymentRunItemSeqId: itemA.paymentRunItemSeqId,
            isSelected: "Y"
        })
        // forced back (a race): paying it in A is refused while B's payment for it is not applied
        login("john.doe")
        helper().call("update#mantle.account.payment.PaymentRunItem", {
            paymentRunId: runA,
            paymentRunItemSeqId: itemA.paymentRunItemSeqId,
            isSelected: "Y",
            excludeReasonEnumId: null
        })
        login(users.runApprover)
        runs("approve#Run", {paymentRunId: runA, lastUpdatedStamp: stamp(runA)})
        login(users.treasury)
        runs("claim#RunExecution", {paymentRunId: runA, operationKey: prefix + "-A-" + runA})
        const payTwice = refused("pay#RunSupplier", {paymentRunId: runA, supplierPartyId: supplierA})
        // W, which failed in the unfinished run B, is selected by a new run once its hold is released
        login("john.doe")
        const hold = rows("mantle.account.invoice.InvoiceHold", {invoiceId: billW})[0]
        helper().call("update#mantle.account.invoice.InvoiceHold", {
            invoiceHoldId: hold.invoiceHoldId,
            releasedDate: ec.user.nowTimestamp
        })
        login(users.ap)
        const runE = runs("create#Run", {
            organizationPartyId: f.org,
            paymentMethodId: bankId,
            paymentInstrumentEnumId: "PiCompanyCheck",
            dueThroughDate: "2099-12-31",
            payDate: today
        }).paymentRunId
        const itemW = runItem(runE, billW)
        runs("cancel#Run", {paymentRunId: runE})
        // B finishes once its file is written
        login("john.doe")
        helper().call("update#mantle.account.method.BankAccount", {paymentMethodId: bankId, nachaEntryDescription: "SUPPLIERS"})
        login(users.treasury)
        const resumed = runs("execute#Run", {paymentRunId: runB, operationKey: keyB})
        login("john.doe")
        return {stuck, putBack, payTwice, itemW, resumed, failedW}
    },
    then({stuck, putBack, payTwice, itemW, resumed, failedW}) {
        stuck.complete == false
        failedW.resultEnumId == "PrrFailed"
        putBack.includes("RUN_ITEM_IN_OTHER_RUN")
        payTwice.includes("RUN_ITEM_IN_OTHER_RUN")
        itemW.isSelected == "Y"
        resumed.complete == true
    }
})

feature("a run payment declined by a NACHA return imported outside the run shows Returned", {
    when() {
        login("john.doe")
        const run = rows("mantle.account.payment.PaymentRun", {organizationPartyId: f.org})
            .filter(row => row.paymentInstrumentEnumId === "PiAch" && row.statusId === "PrunExecuted")
            .sort((a, b) => b.paymentRunId.localeCompare(a.paymentRunId))[0]
        const item = rows("mantle.account.payment.PaymentRunItem", {paymentRunId: run.paymentRunId}).find(
            row => row.paymentId && row.resultEnumId === "PrrPaid"
        )
        const payment = one("mantle.account.payment.Payment", {paymentId: item.paymentId})
        const pad = (text, n) => String(text).padEnd(n, " ").slice(0, n)
        const cents = String(Math.round(num(payment.amount) * 100)).padStart(10, "0")
        const text = [
            "6" +
                "22" +
                "01100001" +
                "5" +
                pad("4441001", 17) +
                cents +
                pad(item.paymentId, 15) +
                pad("A", 22) +
                "  1011000010000001",
            "7" + "99" + "R02" + "011000010000001" + "      " + "01100001" + pad("Account closed", 44) + "011000010000009",
            "9" + " ".repeat(93)
        ].join("\n")
        helper().call("mantle.ext.account.NachaServices.import#NachaReturn", {paymentMethodId: bankId, nachaString: text})
        return {item: runItem(run.paymentRunId, item.invoiceId)}
    },
    then({item}) {
        item.resultEnumId == "PrrReturned"
        item.resultMessage.startsWith("R02")
    }
})

feature("a lapsed discount is not taken by dating the settlement back, nor on another account without approval", {
    when() {
        const h = helper()
        const back = n => ec.l10n.format(new Date(Number(ec.user.nowTimestamp) - n * 86400000), "yyyy-MM-dd")
        const oldDay = back(20)
        const billG = bill(supplierA, "300", {
            settlementTermId: "Net30Disc2Pct10",
            invoiceDate: ec.l10n.parseTimestamp(oldDay + " 12:00:00", "yyyy-MM-dd HH:mm:ss"),
            accountingDate: oldDay
        })
        const billH = bill(supplierA, "400", {settlementTermId: "Net30Disc2Pct10"})
        const scope = {organizationPartyId: f.org, partyId: supplierA, direction: "payable", currencyUomId: "USD"}
        const review = (adjustments, effectiveDate) => {
            const keys = adjustments.map(row => h.key("invoice", row.invoiceId))
            const selected = h.native("find#OpenItems", Object.assign({selectedKeyList: keys}, scope)).selectedRows
            return h.native(
                "preview#Settlement",
                Object.assign({}, scope, {
                    effectiveDate,
                    adjustments,
                    sourceVersions: Object.fromEntries(selected.map(row => [row.sourceKey, row.version]))
                })
            )
        }
        const refusal = run => {
            try {
                run()
                return ""
            } catch (error) {
                ec.message.clearErrors()
                return String(error.message)
            }
        }
        login(users.ap)
        const backdated = refusal(() =>
            review([{invoiceId: billG, itemTypeEnumId: "ItemPromptDiscount", amount: "6", reason: "Early"}], back(15))
        )
        const otherAccount = refusal(() =>
            review(
                [
                    {
                        invoiceId: billH,
                        itemTypeEnumId: "ItemPromptDiscount",
                        amount: "8",
                        glAccountId: "550000000",
                        reason: "Early"
                    }
                ],
                f.timestamp
            )
        )
        const direct = h.rejected("mantle.account.InvoiceServices.create#InvoiceCreditMemo", {
            originalInvoiceId: billH,
            organizationPartyId: f.org,
            linkToOriginal: true,
            promptDiscount: true,
            amount: "8",
            overrideGlAccountId: "550000000"
        })
        return {backdated, otherAccount, direct}
    },
    then({backdated, otherAccount, direct}) {
        backdated.includes("DISCOUNT_NOT_AVAILABLE")
        otherAccount.includes("ADJUSTMENT_APPROVAL_REQUIRED")
        direct.includes("DISCOUNT_ACCOUNT_FIXED")
    }
})

// AccountingPolicy.paymentApprovalAmount (PaymentApprovals.js): the run's approval is the second person's for what it was given for
feature("above the amount a run's payment goes by the run's approval; one changed after its file was cancelled is approved itself", {
    when() {
        const h = helper(),
            supplierC = prefix + "_SUP_C"
        supplier(supplierC, "4441003")
        const billC = bill(supplierC, "300")
        h.call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {
            organizationPartyId: f.org,
            settings: {paymentApprovalAmount: "50"},
            changeReason: "Spec amount"
        })
        const approver = h.user(f, "PAYAPP", ["ACCOUNTING_VIEW", "PAYMENT_RUN_APPROVE"])
        const paymentRunId = approvedRun("PiAch", [billC])
        login(users.treasury)
        const executed = runs("execute#Run", {paymentRunId, operationKey: prefix + "-AMT-" + paymentRunId})
        login("john.doe")
        const {paymentId} = runItem(paymentRunId, billC)
        const payment = () => one("mantle.account.payment.Payment", {paymentId})
        const approvals = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentApprovals.js")
        const delivered = payment().statusId
        h.call("mantle.account.PaymentMethodServices.cancel#PaymentMethodFile", {
            paymentMethodFileId: rows("mantle.account.payment.PaymentLeg", {paymentId})[0].paymentMethodFileId
        })
        const open = {statusId: payment().statusId, approval: approvals.summary(paymentId, f.org)}
        const otherBank = h.call("mantle.account.PaymentMethodServices.create#BankAccount", {
            ownerPartyId: supplierC,
            bankName: "Supplier Bank",
            routingNumber: "011000015",
            accountNumber: "4441004",
            typeEnumId: "BatChecking",
            companyNameOnAccount: supplierC
        }).paymentMethodId
        h.call("update#mantle.account.payment.Payment", {paymentId, toPaymentMethodId: otherBank})
        login(approver)
        const approved = h.call("mantle.account.PaymentServices.approve#Payment", {
            organizationPartyId: f.org,
            paymentId,
            approvalVersion: approvals.summary(paymentId, f.org).approvalVersion
        })
        login(users.treasury)
        h.call("update#mantle.account.payment.Payment", {paymentId, statusId: "PmntDelivered"})
        login("john.doe")
        const after = payment().statusId
        // one raised above what the run was approved for waits for its own approval, and its bill says so
        const supplierD = prefix + "_SUP_RAISED"
        supplier(supplierD, "4441005")
        const billD = bill(supplierD, "90")
        const raisedRun = approvedRun("PiAch", [billD])
        const operationKey = prefix + "-RAISED-" + raisedRun
        login(users.treasury)
        runs("claim#RunExecution", {paymentRunId: raisedRun, operationKey})
        runs("pay#RunSupplier", {paymentRunId: raisedRun, supplierPartyId: supplierD})
        login("john.doe")
        h.call("update#mantle.account.payment.Payment", {paymentId: runItem(raisedRun, billD).paymentId, amount: "95"})
        login(users.treasury)
        const raised = runs("execute#Run", {paymentRunId: raisedRun, operationKey})
        const waits = runItem(raisedRun, billD).resultMessage
        const released = runs("release#LeftOutPayments", {paymentRunId: raisedRun}).releasedPaymentIds.length
        const done = runs("execute#Run", {paymentRunId: raisedRun, operationKey})
        login("john.doe")
        return {executed, delivered, open, approved, after, raised, waits, released, done}
    },
    then({executed, delivered, open, approved, after, raised, waits, released, done}) {
        raised.complete == false && raised.leftOutCount == 1 && waits.includes("waits for another person's approval")
        released == 1 && done.complete == true
        executed.complete == true && delivered == "PmntDelivered"
        open.statusId == "PmntAuthorized" && open.approval == null
        approved.complete == true && approved.isSelfApproved == "N"
        after == "PmntDelivered"
    }
})

// A person's execution that takes longer than their sign-in is recent for: it starts 1.5 seconds before the five minutes are
// over and waits for the run, which another transaction has for 3 seconds, before it pays anybody.
function agedExecution(username, parameters) {
    return parallel(2, (threadNum, args) => {
        if (threadNum) {
            sleep(100)
            return ec.resource.script("component://mr-mantle/test/RecentAuthCalls.js")
                .as(args.username, 298.5 / 60, "mantle.account.PaymentRunServices.execute#Run", args.parameters)
        }
        ec.transaction.runRequireNew(30, "The run was not held", () => {
            ec.entity.find("mantle.account.payment.PaymentRun").condition("paymentRunId", args.parameters.paymentRunId).forUpdate(true).disableAuthz().one()
            sleep(3000)
        })
        return null
    }, {username, parameters}, {timeout: 60, transaction: false})[1]
}

// RecentAuthCalls.js: a person's own calls, with authorization on
feature("approving a run, executing it and each step of that ask for a recent sign-in; making, sending and reading one do not", {
    when() {
        const {as, asked} = ec.resource.script("component://mr-mantle/test/RecentAuthCalls.js")
        const S = "mantle.account.PaymentRunServices."
        helper().call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {
            organizationPartyId: f.org,
            settings: {paymentApprovalAmount: null},
            changeReason: "Spec amount"
        })
        const supplierD = prefix + "_SUP_D"
        supplier(supplierD, "4441005")
        const billD = bill(supplierD, "400")
        const made = as(users.ap, 6, S + "create#Run", {
            organizationPartyId: f.org,
            paymentMethodId: bankId,
            paymentInstrumentEnumId: "PiCompanyCheck",
            dueThroughDate: "2099-12-31",
            payDate: today
        })
        const {paymentRunId} = made
        const sent = as(users.ap, 6, S + "request#RunApproval", {paymentRunId})
        const status = () => one("mantle.account.payment.PaymentRun", {paymentRunId}).statusId
        // who may not approve is told so, not asked
        const byMaker = as(users.ap, 6, S + "approve#Run", {paymentRunId, lastUpdatedStamp: stamp(paymentRunId)})
        const approveStale = as(users.runApprover, 6, S + "approve#Run", {paymentRunId, lastUpdatedStamp: stamp(paymentRunId)})
        const unapproved = status()
        const approved = as(users.runApprover, 1, S + "approve#Run", {paymentRunId, lastUpdatedStamp: stamp(paymentRunId)})
        const operationKey = prefix + "-RA-" + paymentRunId
        const executeStale = as(users.treasury, 6, S + "execute#Run", {paymentRunId, operationKey})
        const claimStale = as(users.treasury, 6, S + "claim#RunExecution", {paymentRunId, operationKey})
        const unclaimed = one("mantle.account.payment.PaymentRun", {paymentRunId}).executeOperationKey
        const claimed = as(users.treasury, 1, S + "claim#RunExecution", {paymentRunId, operationKey})
        const payStale = as(users.treasury, 6, S + "pay#RunSupplier", {paymentRunId, supplierPartyId: supplierD})
        const unpaid = runItem(paymentRunId, billD).paymentId
        const executed = agedExecution(users.treasury, {paymentRunId, operationKey})
        // what is done already is only read
        const again = as(users.treasury, 6, S + "execute#Run", {paymentRunId, operationKey})
        const read = as(users.treasury, 6, S + "get#Run", {paymentRunId})
        // its bank file, which this run of checks has none of yet
        const [writeStale, written] = [6, 1].map(minutes => as(users.treasury, minutes, S + "write#RunFile", {paymentRunId}))
        return {
            asked: [approveStale, executeStale, claimStale, payStale, writeStale].map(asked),
            errors: [made, sent, approved, claimed, executed, again, read, written].map(out => out.error),
            byMaker: [asked(byMaker), byMaker.error !== ""],
            unapproved,
            unclaimed,
            unpaid,
            executed,
            again,
            paid: runItem(paymentRunId, billD).paymentId
        }
    },
    then(result) {
        result.asked == [true, true, true, true, true]
        result.errors == ["", "", "", "", "", "", "", ""]
        result.byMaker == [false, true]
        result.unapproved == "PrunDraft"
        result.unclaimed == null && result.unpaid == null
        result.executed.complete == true && result.executed.statusId == "PrunExecuted"
        result.again.alreadyExecuted == true
        result.paid != null
    }
})
