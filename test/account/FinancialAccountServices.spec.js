// Financial accounts (mantle.account.FinancialAccountServices): deposits, withdrawals, transfers, authorizations,
// disbursement and replenishment through payments, statements. New spec, no Groovy original.
// The pinned clock: the latest first of a month at 04:30 UTC, the evening of the month's last day in the Americas, so the
// statement month is the organization's calendar month in Chicago and not the UTC one at any time of day.
const effectiveTime = (() => {
    const before = new Date(Date.now() - 4.5 * 3600000)
    return Date.UTC(before.getUTCFullYear(), before.getUTCMonth(), 1, 4, 30)
})()
let orgId, ownerId, finAccountId, otherAccountId, authId

spec({
    stepwise: true,
    tempSequences: { start: 57300, banks: { "mantle.party.Party": 10, "mantle.account.payment.Payment": 20,
        "mantle.account.financial.FinancialAccount": 10, "mantle.account.financial.FinancialAccountTrans": 30,
        "mantle.party.time.TimePeriod": 30, "mantle.ledger.transaction.AcctgTrans": 40 } },
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() },
})

const n = (value) => dec(value).toNumber()
function errorOf(name, params) {
    try { call(name, params) } catch (e) { ec.message.clearErrors(); return String(e.message) }
    return null
}
const account = (id) => ec.entity.find("mantle.account.financial.FinancialAccount").condition("finAccountId", id).one()
const transList = (id) => Array.from(ec.entity.find("mantle.account.financial.FinancialAccountTrans").condition("finAccountId", id).orderBy("finAccountTransId").list())

feature("create financial accounts, and get or create finds the same one", {
    when() {
        orgId = call("mantle.party.PartyServices.create#Organization", { organizationName: "FinAcct Org", roleTypeId: "Supplier" }).partyId
        call("create#mantle.party.PartyRole", { partyId: orgId, roleTypeId: "OrgInternal" })
        // the organization keeps its books in Chicago, where the user is: the statement month is its month there
        call("create#mantle.party.PartySetting", { partyId: orgId, partySettingTypeId: "OrganizationTimeZone", settingValue: "America/Chicago" })
        call("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", { sourcePartyId: "DefaultSettings", organizationPartyId: orgId, startYear: ec.l10n.format(effectiveTime, "yyyy") })
        ownerId = call("mantle.party.PartyServices.create#Person", { firstName: "Fin", lastName: "Owner" }).partyId
        finAccountId = call("mantle.account.FinancialAccountServices.create#FinancialAccount", { finAccountTypeId: "CustomerCredit", finAccountName: "Credit A",
                organizationPartyId: orgId, ownerPartyId: ownerId, currencyUomId: "USD" }).finAccountId
        otherAccountId = call("mantle.account.FinancialAccountServices.create#FinancialAccount", { finAccountTypeId: "DepositAccount", finAccountName: "Deposit B",
                organizationPartyId: orgId, ownerPartyId: ownerId, currencyUomId: "USD" }).finAccountId
        // a person's update posts the revision read (its stale guard)
        call("mantle.account.FinancialAccountServices.update#FinancialAccount", { finAccountId, finAccountName: "Credit A renamed",
                lastUpdatedStamp: account(finAccountId).lastUpdatedStamp })
        const same = call("mantle.account.FinancialAccountServices.getOrCreate#FinancialAccount", { finAccountTypeId: "CustomerCredit", organizationPartyId: orgId, ownerPartyId: ownerId })
        return { same, a: account(finAccountId) }
    },
    then({ same, a }) {
        a.finAccountName == "Credit A renamed"
        a.statusId == "FaActive"
        same.finAccountId == finAccountId
    },
})

feature("deposit, withdraw and adjust move the balance", {
    when() {
        const dep = call("mantle.account.FinancialAccountServices.deposit#FinancialAccount", { finAccountId, amount: 200, comments: "first deposit" })
        const wd = call("mantle.account.FinancialAccountServices.withdraw#FinancialAccount", { finAccountId, amount: 50 })
        const adj = call("mantle.account.FinancialAccountServices.adjust#FinancialAccount", { finAccountId, amount: -10 })
        const over = call("mantle.account.FinancialAccountServices.withdraw#FinancialAccount", { finAccountId, amount: 1000 })
        const totals = call("mantle.account.FinancialAccountServices.calculate#FinancialAccountTotals", { finAccountId })
        return { dep, wd, adj, over, totals, trans: transList(finAccountId) }
    },
    then({ dep, wd, adj, over, totals, trans }) {
        n(dep.postBalance) == 200
        n(wd.postBalance) == 150
        n(adj.postBalance) == 140
        over.responseCode != "success"
        n(totals.actualBalance) == 140
        trans.length == 3
    },
})

feature("transfer between accounts and reverse a transaction", {
    when() {
        const out = call("mantle.account.FinancialAccountServices.transfer#FinancialAccount", { fromFinAccountId: finAccountId, toFinAccountId: otherAccountId, amount: 40, comments: "move" })
        const from = call("mantle.account.FinancialAccountServices.calculate#FinancialAccountTotals", { finAccountId })
        const to = call("mantle.account.FinancialAccountServices.calculate#FinancialAccountTotals", { finAccountId: otherAccountId })
        call("mantle.account.FinancialAccountServices.reverse#FinancialAccountTrans", { finAccountTransId: out.depositFinAccountTransId })
        const toAfter = call("mantle.account.FinancialAccountServices.calculate#FinancialAccountTotals", { finAccountId: otherAccountId })
        return { out, from, to, toAfter }
    },
    then({ out, from, to, toAfter }) {
        out.withdrawFinAccountTransId != null
        n(from.actualBalance) == 100
        n(to.actualBalance) == 40
        n(toAfter.actualBalance) == 0
    },
})

// v5.0.0-15.4.3 (mr-moqui docs/security/proofs/V15-Secure-Coding.md): rows of one kind are locked in the order of their
// ids. A third transaction holds the account with the higher id while the two transfers start, so that locking in the
// caller's order would leave each holding what the other wants every time. It does not prove the order of other services.
feature("two opposite transfers at the same moment wait for each other, and both are done", {
    when() {
        const [low, high] = ["Opposite A", "Opposite B"].map(finAccountName => {
            const { finAccountId } = call("mantle.account.FinancialAccountServices.create#FinancialAccount", { finAccountTypeId: "DepositAccount",
                    finAccountName, organizationPartyId: orgId, ownerPartyId: ownerId, currencyUomId: "USD" })
            call("mantle.account.FinancialAccountServices.deposit#FinancialAccount", { finAccountId, amount: 10 })
            return finAccountId
        }).sort()
        const errors = parallel(3, (threadNum, args) => {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
            const [from, to] = threadNum == 1 ? [args.high, args.low] : [args.low, args.high]
            try {
                if (threadNum) {
                    sleep(threadNum * 100)
                    call("mantle.account.FinancialAccountServices.transfer#FinancialAccount",
                        { fromFinAccountId: from, toFinAccountId: to, amount: threadNum })
                } else ec.transaction.runRequireNew(30, "Not held", () => {
                    ec.entity.find("mantle.account.financial.FinancialAccount").condition("finAccountId", args.high).forUpdate(true).one()
                    sleep(500)
                    return 1
                })
            } catch (e) {
                ec.message.clearErrors()
                return String(e.message)
            } finally { ec.artifactExecution.enableAuthz() }
            return null
        }, { low, high }, { transaction: false })
        return { errors, balances: [low, high].map(id => n(account(id).actualBalance)) }
    },
    then({ errors, balances }) {
        errors.join() == ",,"
        // of 10 each: 1 from the higher to the lower, 2 back
        balances.join() == "9,11"
    },
})

feature("authorize an amount, which lowers the available balance, then expire the authorization", {
    when() {
        const auth = call("mantle.account.FinancialAccountServices.authorize#FinancialAccount", { finAccountId, amount: 30 })
        authId = auth.finAccountAuthId
        const during = call("mantle.account.FinancialAccountServices.calculate#FinancialAccountTotals", { finAccountId })
        call("mantle.account.FinancialAccountServices.expire#FinancialAccountAuth", { finAccountAuthId: authId })
        const after = call("mantle.account.FinancialAccountServices.calculate#FinancialAccountTotals", { finAccountId })
        const tooMuch = call("mantle.account.FinancialAccountServices.authorize#FinancialAccount", { finAccountId, amount: 100000 })
        return { auth, during, after, tooMuch }
    },
    then({ auth, during, after, tooMuch }) {
        auth.finAccountAuthId != null
        n(during.availableBalance) == 70
        n(after.availableBalance) == 100
        tooMuch.responseCode != "success"
    },
})

feature("disburse and replenish through payments", {
    when() {
        const disb = call("mantle.account.FinancialAccountServices.disburse#FinancialAccount", { finAccountId, amount: 25 })
        const disbPayment = ec.entity.find("mantle.account.payment.Payment").condition("paymentId", disb.paymentId).one()
        const repl = call("mantle.account.FinancialAccountServices.replenish#FinancialAccount", { finAccountId, amount: 60, paymentInstrumentEnumId: "PiCompanyCheck" })
        const replPayment = ec.entity.find("mantle.account.payment.Payment").condition("paymentId", repl.paymentId).one()
        const totals = call("mantle.account.FinancialAccountServices.calculate#FinancialAccountTotals", { finAccountId })
        return { disb, disbPayment, repl, replPayment, totals }
    },
    then({ disb, disbPayment, repl, replPayment, totals }) {
        disb.finAccountTransId != null
        disbPayment.paymentTypeEnumId == "PtFinancialAccount"
        disbPayment.fromPartyId == orgId
        disbPayment.toPartyId == ownerId
        repl.paymentId != null
        replPayment.fromPartyId == ownerId
        n(totals.actualBalance) == 135
    },
})

feature("statement print info", {
    when() {
        // the month the user picks (today's in the user's zone), which starts at midnight in the zone of the account's
        // organization: a statement is the organization's document (TimeZones.js)
        const year = ec.l10n.format(effectiveTime, "yyyy"), month = String(Number(ec.l10n.format(effectiveTime, "MM")))
        const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
        const firstOfMonth = zones.dayStart(year + "-" + month.padStart(2, "0") + "-01", zones.organizationZone(orgId))
        return { info: call("mantle.account.FinancialAccountServices.get#StatementPrintInfo", { finAccountId, year, month }), firstOfMonth }
    },
    then({ info, firstOfMonth }) {
        info.financialAccount.finAccountId == finAccountId
        String(info.fromDate) == String(firstOfMonth)
        info.financialAccountTransList.length >= 1
    },
})

feature("pay from a financial account through the local gateway: authorize, release, authorize again, capture and refund", {
    when() {
        call("mantle.account.FinancialAccountServices.deposit#FinancialAccount", { finAccountId, amount: 500 })
        const before = account(finAccountId)
        const newPayment = (amount) => call("mantle.account.PaymentServices.create#Payment", { fromPartyId: ownerId, toPartyId: orgId, amount, amountUomId: "USD",
                paymentInstrumentEnumId: "PiFinancialAccount", finAccountId, statusId: "PmntPromised", effectiveDate: effectiveTime - 3600000 }).paymentId
        const paymentId = newPayment(40)
        const authorized = call("mantle.account.PaymentServices.authorize#SinglePayment", { paymentId })
        const afterAuth = ec.entity.find("mantle.account.payment.Payment").condition("paymentId", paymentId).one()
        const released = call("mantle.account.PaymentServices.release#SinglePayment", { paymentId })
        const afterRelease = ec.entity.find("mantle.account.payment.Payment").condition("paymentId", paymentId).one()
        call("mantle.account.PaymentServices.authorize#SinglePayment", { paymentId })
        const captured = call("mantle.account.PaymentServices.capture#SinglePayment", { paymentId })
        const afterCapture = ec.entity.find("mantle.account.payment.Payment").condition("paymentId", paymentId).one()
        const balanceAfterCapture = call("mantle.account.FinancialAccountServices.calculate#FinancialAccountTotals", { finAccountId })
        const refund = call("mantle.account.PaymentServices.refund#SinglePayment", { paymentId, amount: 15 })
        const noAccount = (() => {
            const loose = call("mantle.account.PaymentServices.create#Payment", { fromPartyId: ownerId, toPartyId: orgId, amount: 5, amountUomId: "USD",
                    paymentInstrumentEnumId: "PiFinancialAccount", statusId: "PmntPromised", effectiveDate: effectiveTime - 3600000 }).paymentId
            return errorOf("mantle.account.FinancialAccountServices.authorize#FinancialAccountPayment", { paymentId: loose, paymentGatewayConfigId: "FinancialAccountLocal" })
        })()
        const notAuthorized = errorOf("mantle.account.FinancialAccountServices.release#FinancialAccountPayment", { paymentId: newPayment(3), paymentGatewayConfigId: "FinancialAccountLocal" })
        return { before, authorized, afterAuth, released, afterRelease, captured, afterCapture, balanceAfterCapture, refund, noAccount, notAuthorized }
    },
    then({ before, authorized, afterAuth, released, afterRelease, captured, afterCapture, refund, noAccount, notAuthorized }) {
        authorized.paymentGatewayResponse.resultSuccess == "Y"
        afterAuth.statusId == "PmntAuthorized"
        afterAuth.finAccountAuthId != null
        released.paymentGatewayResponse == null || released.paymentGatewayResponseId != null
        afterRelease.statusId == "PmntPromised"
        afterRelease.finAccountAuthId == null
        captured.paymentGatewayResponse.resultSuccess == "Y"
        afterCapture.statusId == "PmntDelivered"
        afterCapture.finAccountTransId != null
        refund.refundPaymentId != null
        noAccount.includes("No Financial Account associated")
        notAuthorized.includes("No authorization associated")
    },
})

feature("an invoice item for a financial account makes its deposit or withdrawal once", {
    when() {
        const invoiceId = call("mantle.account.InvoiceServices.create#Invoice", { fromPartyId: orgId, toPartyId: ownerId, invoiceTypeEnumId: "InvoiceSales",
                invoiceDate: effectiveTime - 3600000, currencyUomId: "USD" }).invoiceId
        const itemSeqId = call("mantle.account.InvoiceServices.create#InvoiceItem", { invoiceId, itemTypeEnumId: "ItemProduct", finAccountId, quantity: 1, amount: 30,
                description: "credit purchase" }).invoiceItemSeqId
        const before = account(finAccountId)
        const first = call("mantle.account.FinancialAccountServices.checkCreate#InvoiceItemTrans", { invoiceId, invoiceItemSeqId: itemSeqId })
        const item = ec.entity.find("mantle.account.invoice.InvoiceItem").condition("invoiceId", invoiceId).condition("invoiceItemSeqId", itemSeqId).one()
        const second = call("mantle.account.FinancialAccountServices.checkCreate#InvoiceItemTrans", { invoiceId, invoiceItemSeqId: itemSeqId })
        const wrongParty = call("mantle.account.InvoiceServices.create#Invoice", { fromPartyId: "ORG_ZIZI_RETAIL", toPartyId: "JoeDist", invoiceTypeEnumId: "InvoiceSales", invoiceDate: effectiveTime - 3600000, currencyUomId: "USD" }).invoiceId
        const wrongSeq = call("mantle.account.InvoiceServices.create#InvoiceItem", { invoiceId: wrongParty, itemTypeEnumId: "ItemProduct", finAccountId, quantity: 1, amount: 5, description: "wrong" }).invoiceItemSeqId
        const refused = errorOf("mantle.account.FinancialAccountServices.checkCreate#InvoiceItemTrans", { invoiceId: wrongParty, invoiceItemSeqId: wrongSeq })
        return { before, first, item, second, refused }
    },
    then({ first, item, second, refused }) {
        first.finAccountTransId != null
        item.finAccountTransId == first.finAccountTransId
        second.finAccountTransId == first.finAccountTransId
        refused.includes("is not a party to invoice")
    },
})

// The order the accounts are locked in is that of the transactions: two at once are "two opposite transfers", which take them in
// the same order.
feature("an invoice posts to its accounts and reverses there in the order of their ids, whatever the order of its items", {
    when() {
        const ids = [finAccountId, otherAccountId].sort()
        const invoiceId = call("mantle.account.InvoiceServices.create#Invoice", { fromPartyId: orgId, toPartyId: account(otherAccountId).ownerPartyId,
                invoiceTypeEnumId: "InvoiceSales", invoiceDate: effectiveTime - 3600000, currencyUomId: "USD" }).invoiceId
        for (const id of ids.slice().reverse())
            call("mantle.account.InvoiceServices.create#InvoiceItem", { invoiceId, itemTypeEnumId: "ItemProduct", finAccountId: id, quantity: 1, amount: 5,
                    description: "credit purchase" })
        const last = () => ids.map((id) => Math.max(...transList(id).map((row) => Number(row.finAccountTransId))))
        const before = last()
        call("mantle.account.FinancialAccountServices.checkCreate#InvoiceTransactions", { invoiceId })
        const posted = last()
        call("mantle.account.FinancialAccountServices.reverse#InvoiceTransactions", { invoiceId })
        return { before, posted, reversed: last() }
    },
    then({ before, posted, reversed }) {
        Math.max(...before) < posted[0] && posted[0] < posted[1]
        posted[1] < reversed[0] && reversed[0] < reversed[1]
    },
})

// Big-Reviews1 3.6: an account keeps its currency's digits, as the invoice line that fills it does
feature("an account in dinars keeps three decimals, in its own transactions and in an invoice line's", {
    when() {
        // an organization without books, so that nothing is converted
        const sellerId = call("mantle.party.PartyServices.create#Organization", { organizationName: "FinAcct Dinar Org", roleTypeId: "Supplier" }).partyId
        call("create#mantle.party.PartyRole", { partyId: sellerId, roleTypeId: "OrgInternal" })
        const id = call("mantle.account.FinancialAccountServices.create#FinancialAccount", { finAccountTypeId: "CustomerCredit", finAccountName: "Dinars",
                organizationPartyId: sellerId, ownerPartyId: ownerId, currencyUomId: "KWD" }).finAccountId
        const deposit = call("mantle.account.FinancialAccountServices.deposit#FinancialAccount", { finAccountId: id, amount: "1.2344" })
        const withdrawal = call("mantle.account.FinancialAccountServices.withdraw#FinancialAccount", { finAccountId: id, amount: "0.234" })
        const adjusted = call("mantle.account.FinancialAccountServices.adjust#FinancialAccount", { finAccountId: id, amount: "-0.005" })
        const over = call("mantle.account.FinancialAccountServices.withdraw#FinancialAccount", { finAccountId: id, amount: "5.125" })
        const invoiceId = call("mantle.account.InvoiceServices.create#Invoice", { fromPartyId: sellerId, toPartyId: ownerId, invoiceTypeEnumId: "InvoiceSales",
                invoiceDate: effectiveTime - 3600000, currencyUomId: "KWD" }).invoiceId
        const invoiceItemSeqId = call("mantle.account.InvoiceServices.create#InvoiceItem", { invoiceId, itemTypeEnumId: "ItemProduct", finAccountId: id,
                quantity: 3, amount: "0.1255", description: "credit purchase" }).invoiceItemSeqId
        const { finAccountTransId } = call("mantle.account.FinancialAccountServices.checkCreate#InvoiceItemTrans", { invoiceId, invoiceItemSeqId })
        return { deposit, withdrawal, adjusted, over, total: call("mantle.account.InvoiceServices.get#InvoiceTotal", { invoiceId }).invoiceTotal,
            line: ec.entity.find("mantle.account.financial.FinancialAccountTrans").condition("finAccountTransId", finAccountTransId).one(), balance: account(id).actualBalance }
    },
    then({ deposit, withdrawal, adjusted, over, total, line, balance }) {
        n(deposit.amount) == 1.234 && n(deposit.postBalance) == 1.234
        n(withdrawal.postBalance) == 1
        n(adjusted.postBalance) == 0.995
        over.responseCode == "nsf" && over.responseMessage.includes("0.995") && over.responseMessage.includes("5.125")
        n(total) == 0.377 && n(line.amount) == 0.377
        n(balance) == 1.372
    },
})
