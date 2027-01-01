// Outgoing bank files: NACHA (mantle.ext.account.NachaServices) and Positive Pay in each supported format
// (PositivePayServices). New spec, no Groovy original.
const organizationPartyId = "ORG_ZIZI_RETAIL"
const effectiveTime = Date.now()
let payeeId, companyBankId, payeeBankId, achPaymentIds = [], nachaOut, readerId, approverId, cancelledFileId

spec({
    stepwise: true,
    tempSequences: { start: 56500, banks: { "mantle.party.Party": 10, "mantle.account.payment.Payment": 40,
        "mantle.account.method.PaymentMethod": 20, "mantle.account.method.PaymentMethodFile": 10 } },
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() },
})

function errorOf(name, params) {
    try { call(name, params) } catch (e) { ec.message.clearErrors(); return String(e.message) }
    return null
}

/** A person with one name, as Mantle makes of who joins a site or checks out as a guest. */
function oneName(firstName) {
    const { partyId } = call("create#mantle.party.Party", { partyTypeEnumId: "PtyPerson" })
    call("create#mantle.party.Person", { partyId, firstName })
    return partyId
}

feature("set up a company bank account with NACHA settings, a payee and ACH payments", {
    when() {
        payeeId = call("mantle.party.PartyServices.create#Person", { firstName: "Pat", lastName: "Payee" }).partyId
        companyBankId = call("mantle.account.PaymentMethodServices.create#BankAccount", { ownerPartyId: organizationPartyId,
                description: "Company ACH", bankName: "Test Bank", routingNumber: "021000021", accountNumber: "5550001234",
                typeEnumId: "BatChecking", currencyUomId: "USD", companyNameOnAccount: "Biziwork Retail",
                nachaImmedDest: "021000021", nachaImmedOrig: "1234567890", nachaCompanyId: "1234567890",
                nachaEntryDescription: "PAYROLL" }).paymentMethodId
        payeeBankId = call("mantle.account.PaymentMethodServices.create#BankAccount", { ownerPartyId: payeeId, description: "Payee Checking",
                bankName: "Payee Bank", routingNumber: "011000015", accountNumber: "111222333", typeEnumId: "BatChecking",
                firstNameOnAccount: "Pat", lastNameOnAccount: "Payee" }).paymentMethodId
        for (const amount of ["100.25", "2000.00"]) {
            achPaymentIds.push(call("mantle.account.PaymentServices.create#Payment", { fromPartyId: organizationPartyId, toPartyId: payeeId,
                    amount, amountUomId: "USD", paymentMethodId: companyBankId, toPaymentMethodId: payeeBankId,
                    paymentInstrumentEnumId: "PiAch", statusId: "PmntAuthorized", effectiveDate: effectiveTime - 3600000 }).paymentId)
        }
        return { ids: [payeeId, companyBankId, payeeBankId, ...achPaymentIds] }
    },
    then({ ids }) {
        ids.every(id => id != null)
        achPaymentIds.length == 2
    },
})

feature("generate a NACHA file", {
    when() {
        // the file is the same whatever the language of who makes it
        const before = ec.user.locale
        ec.user.setLocale("zh_CN")
        try {
            nachaOut = call("mantle.ext.account.NachaServices.generate#NachaFile", { paymentMethodId: companyBankId, addNewLine: true, addOffsetRecord: true,
                    effectiveEntryDate: "2026-12-15" })
        } finally { ec.user.setLocale(before) }
        const lines = nachaOut.fileText.split("\n").filter(l => l.length)
        const file = ec.entity.find("mantle.account.method.PaymentMethodFile").condition("paymentMethodFileId", nachaOut.paymentMethodFileId).one()
        const payments = achPaymentIds.map(id => ec.entity.find("mantle.account.payment.PaymentLeg").condition("paymentId", id).one())
        return { lines, file, payments }
    },
    then({ lines, file, payments }) {
        // file header, batch header, two credits, one offset debit, batch control, file control, then 9-filled lines to a
        // multiple of ten records
        lines.length == 10
        lines.every(l => l.length == 94)
        lines[0].startsWith("101")
        lines[1].startsWith("5200")
        /^(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC) \d\d$/.test(lines[1].substring(63, 69))
        lines[2].startsWith("622")
        lines[2].includes("011000015")
        lines[3].startsWith("622")
        lines[4].startsWith("627")
        lines[5].startsWith("8200")
        lines[6].startsWith("9")
        lines.slice(7).every(l => l == "9".repeat(94))
        lines[2].substring(29, 39) == "0000010025"
        lines[3].substring(29, 39) == "0000200000"
        file.fileTypeEnumId == "PmftNacha"
        payments.length == 2 && payments.every(p => p.paymentMethodFileId == nachaOut.paymentMethodFileId)
    },
})

feature("a second NACHA run has nothing to send, and bad configuration is refused", {
    when() {
        const again = call("mantle.ext.account.NachaServices.generate#NachaFile", { paymentMethodId: companyBankId })
        const missing = errorOf("mantle.ext.account.NachaServices.generate#NachaFile", { paymentMethodId: "NO_SUCH_METHOD" })
        return { again, missing }
    },
    then({ again, missing }) {
        again.fileText == null
        missing.includes("is not a bank account")
    },
})

// SEC-BOS-123: a payee's name with a line break or a letter whose upper case is longer (ß) neither splits nor lengthens a
// record; nor does a person with one name have "null" for a last one (Community member, a checkout's Guest). NACHA's name is upper case printable ASCII cut to its 22 columns, Positive Pay's printable ASCII
feature("a payee's name with a line break stays one field of one record in NACHA and Positive Pay", {
    when() {
        const oddId = call("mantle.party.PartyServices.create#Person", { firstName: "Pat\nEvil", lastName: "Straße" }).partyId
        const oddBankId = call("mantle.account.PaymentMethodServices.create#BankAccount", { ownerPartyId: oddId, description: "Odd Checking",
                bankName: "Payee Bank", routingNumber: "011000015", accountNumber: "444555666", typeEnumId: "BatChecking" }).paymentMethodId
        call("mantle.account.PaymentServices.create#Payment", { fromPartyId: organizationPartyId, toPartyId: oddId, amount: "12.00",
                amountUomId: "USD", paymentMethodId: companyBankId, toPaymentMethodId: oddBankId, paymentInstrumentEnumId: "PiAch",
                statusId: "PmntAuthorized", effectiveDate: effectiveTime - 3600000 })
        // the name of the person, and that on the account
        for (const [accountNumber, onAccount] of [["777888999", {}], ["777888000", { firstNameOnAccount: "Ola" }]]) {
            const toPartyId = oneName("Rosa")
            const toPaymentMethodId = call("mantle.account.PaymentMethodServices.create#BankAccount", { ownerPartyId: toPartyId, bankName: "Payee Bank",
                routingNumber: "011000015", accountNumber, typeEnumId: "BatChecking", ...onAccount }).paymentMethodId
            call("mantle.account.PaymentServices.create#Payment", { fromPartyId: organizationPartyId, toPartyId, amount: "13.00", amountUomId: "USD",
                paymentMethodId: companyBankId, toPaymentMethodId, paymentInstrumentEnumId: "PiAch", statusId: "PmntAuthorized",
                effectiveDate: effectiveTime - 3600000 })
        }
        const nacha = call("mantle.ext.account.NachaServices.generate#NachaFile", { paymentMethodId: companyBankId, addNewLine: true,
                effectiveEntryDate: "2026-12-16" }).fileText.split("\n").filter(l => l.length)
        const checkBankId = call("mantle.account.PaymentMethodServices.create#BankAccount", { ownerPartyId: organizationPartyId,
                description: "PosPay odd payee", bankName: "Test Bank", routingNumber: "021000021", accountNumber: "7770009999",
                typeEnumId: "BatChecking", currencyUomId: "USD", posPayFormatEnumId: "PmftCityBankCnb", posPayBankNumber: "123" }).paymentMethodId
        call("mantle.account.PaymentServices.create#Payment", { fromPartyId: organizationPartyId, toPartyId: oddId, amount: "30.00", amountUomId: "USD",
                paymentMethodId: checkBankId, paymentRefNum: "3001", paymentInstrumentEnumId: "PiCompanyCheck", statusId: "PmntDelivered",
                effectiveDate: effectiveTime - 3600000 })
        const posPay = call("mantle.ext.account.PositivePayServices.generate#PositivePayFile", { paymentMethodId: checkBankId })
                .fileText.split("\n").filter(l => l.length)
        return { nacha, posPay }
    },
    then({ nacha, posPay }) {
        nacha.length == 10
        nacha.every(l => l.length == 94 && !/[^\x20-\x7E]/.test(l))
        nacha[2].includes("PAT EVIL STRASSE")
        assert.deepEqual(nacha.slice(3, 5).map(l => l.substring(54, 76).trim()).sort(), ["OLA", "ROSA"])
        posPay.length == 1
        posPay[0].length == 87 && posPay[0].includes("Pat Evil Straße".normalize("NFKD").replace(/[^\x20-\x7E]/g, " "))
    },
})

feature("a payment whose payee's or payer's account ended, is another party's or no one's, is left out of the file, and given the current one is in the next", {
    when() {
        const NACHA = "mantle.ext.account.NachaServices.generate#NachaFile"
        const account = (ownerPartyId, accountNumber) => call("mantle.account.PaymentMethodServices.create#BankAccount", { ownerPartyId,
                bankName: "Other Bank", routingNumber: "011000015", accountNumber, typeEnumId: "BatChecking" }).paymentMethodId
        // the second pays by debit, the others are paid
        const parties = ["Ended", "Debited", "Moved", "Ending", "Ownerless"].map(lastName =>
                call("mantle.party.PartyServices.create#Person", { firstName: "Pat", lastName }).partyId)
        const [ended, debited, moved, ending, ownerless] = parties.map((partyId, index) => account(partyId, "60000" + index))
        const company = { party: organizationPartyId, method: companyBankId }
        const ids = [ended, debited, moved, ending, ownerless].map((method, index) => {
            const other = { party: parties[index], method }
            const [from, to] = index === 1 ? [other, company] : [company, other]
            return call("mantle.account.PaymentServices.create#Payment", { fromPartyId: from.party, toPartyId: to.party, amount: "21.00",
                    amountUomId: "USD", paymentMethodId: from.method, toPaymentMethodId: to.method, paymentInstrumentEnumId: "PiAch",
                    statusId: "PmntAuthorized", effectiveDate: effectiveTime - 3600000 }).paymentId
        })
        const set = (paymentMethodId, fields) =>
            ec.entity.find("mantle.account.method.PaymentMethod").condition("paymentMethodId", paymentMethodId).updateAll(fields)
        const past = { thruDate: effectiveTime - 60000 }
        for (const id of [ended, debited]) set(id, past)
        set(moved, { ownerPartyId: payeeId })
        set(ownerless, { ownerPartyId: null })
        // this one ends before the day of the file's entries, the next business day
        set(ending, { thruDate: effectiveTime + 3600000 })
        const legs = paymentId => Array.from(ec.entity.find("mantle.account.payment.PaymentLeg").condition("paymentId", paymentId).list())
        const inFile = () => ids.map(paymentId => legs(paymentId).some(row => row.paymentMethodFileId))
        ec.message.clearAll()
        const first = call(NACHA, { paymentMethodId: companyBankId })
        const text = ec.message.messagesString
        ec.message.clearAll()
        const before = inFile()
        set(ending, past)
        ids.forEach((paymentId, index) => call("mantle.account.PaymentServices.update#Payment", { paymentId,
                [index === 1 ? "paymentMethodId" : "toPaymentMethodId"]: account(parties[index], "70000" + index) }))
        const next = call(NACHA, { paymentMethodId: companyBankId })
        return { ids, first, text, before, next, after: inFile() }
    },
    then({ ids, first, text, before, next, after }) {
        first.paymentMethodFileId == null && before.length == 5 && !before.includes(true)
        const reasons = ids.map(id => first.leftOutPayments.find(row => row.paymentId === id)?.reason)
        const expected = ["payee", "payer", "payee", "payee"].map(party => "the " + party + "'s bank account has ended or is no longer theirs")
                .concat("the payee's bank account has no owner on record")
        reasons == expected && ids.every(id => text.includes(id))
        text.includes("Give each the payee's current account") && text.includes("Give each the payer's current account")
        text.includes("Record the owner of the account")
        after.length == 5 && !after.includes(false) && next.leftOutPayments.length == 0
        [0, 1, 2, 3, 4].every(index => next.fileText.includes("70000" + index) && !next.fileText.includes("60000" + index))
    },
})

feature("the account of a bill-to party that pays a customer's order is debited, and the refund goes back to it", {
    when() {
        const NACHA = "mantle.ext.account.NachaServices.generate#NachaFile"
        const [customerPartyId, billToId] = ["Customer", "Parent"].map(lastName =>
                call("mantle.party.PartyServices.create#Person", { firstName: "Bill", lastName }).partyId)
        const paymentMethodId = call("mantle.account.PaymentMethodServices.create#BankAccount", { ownerPartyId: billToId, bankName: "Parent Bank",
                routingNumber: "011000015", accountNumber: "800001", typeEnumId: "BatChecking" }).paymentMethodId
        const { orderId, orderPartSeqId } = call("mantle.order.OrderServices.create#Order", { vendorPartyId: organizationPartyId, customerPartyId })
        call("create#mantle.order.OrderPartParty", { orderId, orderPartSeqId, partyId: billToId, roleTypeId: "CustomerBillTo" })
        const pay = fields => call("mantle.account.PaymentServices.create#Payment", { amount: "33.00", amountUomId: "USD", statusId: "PmntPromised",
                paymentInstrumentEnumId: "PiAch", effectiveDate: effectiveTime - 3600000, ...fields }).paymentId
        const paymentId = pay({ fromPartyId: customerPartyId, toPartyId: organizationPartyId, toPaymentMethodId: companyBankId, orderId, orderPartSeqId })
        call("mantle.order.OrderServices.set#OrderBillingShippingInfo", { orderId, orderPartSeqId, paymentId, paymentMethodId })
        const find = id => ec.entity.find("mantle.account.payment.Payment").condition("paymentId", id)
        const send = id => {
            find(id).updateAll({ statusId: "PmntAuthorized" })
            const { fileText, leftOutPayments } = call(NACHA, { paymentMethodId: companyBankId })
            return { entry: String(fileText || "").split("\n").find(line => line.startsWith("6") && line.includes("800001")), leftOutPayments }
        }
        const debit = send(paymentId)
        const refundId = pay({ fromPartyId: organizationPartyId, toPartyId: customerPartyId, amount: "13.00" })
        call("mantle.account.PaymentServices.set#PaymentRefundFor", { paymentId: refundId, refundForPaymentId: paymentId })
        return { debit, refund: send(refundId), payment: find(paymentId).one(), customerPartyId, refundTo: find(refundId).one().toPaymentMethodId, paymentMethodId }
    },
    then({ debit, refund, payment, customerPartyId, refundTo, paymentMethodId }) {
        payment.fromPartyId == customerPartyId && payment.statusId == "PmntDelivered" && refundTo == paymentMethodId
        // a debit of the account, then a credit to it
        debit.entry.startsWith("627") && debit.entry.includes("0000003300") && debit.leftOutPayments.length == 0
        refund.entry.startsWith("622") && refund.entry.includes("0000001300") && refund.leftOutPayments.length == 0
    },
})

// SEC-BAP-08: a caller whom an app root's grant lets run the bank file services, with no finance authority, is refused by
// the services themselves (check#BankAccess); the holder's runs are the features above, with authorization off as a job's
feature("the bank file services refuse a caller without finance authority in the bank account's organization", {
    when() {
        const since = effectiveTime - 86400000
        call("create#moqui.security.UserGroup", { userGroupId: "BOF_SPEC_NOFIN", description: "Bank files spec: no finance authority" })
        call("create#moqui.security.ArtifactGroup", { artifactGroupId: "BOF_SPEC_FILES", description: "Bank file services" })
        call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "BOF_SPEC_FILES", artifactTypeEnumId: "AT_SERVICE",
                artifactName: "mantle\\.(ext\\.account\\.(NachaServices|OfxServices|PositivePayServices)|account\\.ReconciliationServices)\\..*", nameIsPattern: "Y", inheritAuthz: "Y" })
        call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: "BOF_SPEC_FILES", artifactGroupId: "BOF_SPEC_FILES",
                userGroupId: "BOF_SPEC_NOFIN", authzTypeEnumId: "AUTHZT_ALLOW", authzActionEnumId: "AUTHZA_ALL" })
        const partyId = call("mantle.party.PartyServices.create#Person", { firstName: "No", lastName: "Finance" }).partyId
        call("mantle.party.PartyServices.create#PartyUserAccount", { partyId, username: "bof.nofinance", emailAddress: "bof.nofinance@example.com",
                newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" })
        const userId = ec.entity.find("moqui.security.UserAccount").condition("username", "bof.nofinance").one().userId
        call("create#moqui.security.UserGroupMember", { userGroupId: "BOF_SPEC_NOFIN", userId, fromDate: since })
        login("bof.nofinance", "Lantern-quartz-41!")
        ec.artifactExecution.enableAuthz()
        try {
            return {
                nacha: errorOf("mantle.ext.account.NachaServices.generate#NachaFile", { paymentMethodId: companyBankId }),
                ofx: errorOf("mantle.ext.account.OfxServices.import#OfxVersion1", { paymentMethodId: companyBankId, ofxString: "OFXHEADER:100" }),
                nachaReturn: errorOf("mantle.ext.account.NachaServices.import#NachaReturn", { paymentMethodId: companyBankId, nachaString: "9" }),
            }
        } finally {
            ec.artifactExecution.disableAuthz()
            login("john.doe")
        }
    },
    then({ nacha, ofx, nachaReturn }) {
        nacha != null && nacha.includes("Accounting access is required")
        ofx != null && ofx.includes("Accounting access is required")
        nachaReturn != null && nachaReturn.includes("Accounting access is required")
    },
})

// SEC-BAP-08 (the owner's decision of Nov 16, 2026): a NACHA or Positive Pay file tells the bank to pay, so a direct caller needs
// what approving a payment run needs, PAYMENT_RUN_APPROVE in the bank account's organization; a finance reader there is refused.
// Sending a file to the bank (produce#PaymentMethodFileSystemMessage) and cancelling one (cancel#PaymentMethodFile, which puts
// its payments back) need the same (Big-Reviews1 C1-10). Both users are agents of the organization (AccountingSettlementFixtures
// user) and run the services through the spec's ALLOW group. The REST resources that write the files are POST only: a GET is
// not served and writes nothing.
feature("a NACHA or Positive Pay file, and sending or cancelling one, need payment run approval authority: a finance reader is refused, an approver is answered", {
    when() {
        const h = ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
        const f = { org: organizationPartyId }
        const reader = h.user(f, "BOF_READ", ["ACCOUNTING_VIEW", "PAYMENT_VIEW"])
        const approver = h.user(f, "BOF_APPROVE", ["ACCOUNTING_VIEW", "PAYMENT_RUN_APPROVE"])
        for (const userId of [reader, approver])
            call("create#moqui.security.UserGroupMember", { userGroupId: "BOF_SPEC_NOFIN", userId, fromDate: effectiveTime - 86400000 })
        readerId = reader
        approverId = approver
        const as = (userId, run) => {
            login(userId)
            ec.artifactExecution.enableAuthz()
            try { return run() } finally { ec.artifactExecution.disableAuthz(); login("john.doe") }
        }
        // a check account with a Positive Pay format and no checks
        const checkBankId = call("mantle.account.PaymentMethodServices.create#BankAccount", { ownerPartyId: organizationPartyId,
                description: "PosPay approval", bankName: "Test Bank", routingNumber: "021000021", accountNumber: "7770009999",
                typeEnumId: "BatChecking", currencyUomId: "USD", posPayFormatEnumId: "PmftZionsBankCsv", posPayBankNumber: "123" }).paymentMethodId
        const NACHA = "mantle.ext.account.NachaServices.generate#NachaFile", POSPAY = "mantle.ext.account.PositivePayServices.generate#PositivePayFile"
        const SEND = "mantle.account.PaymentMethodServices.produce#PaymentMethodFileSystemMessage"
        const CANCEL = "mantle.account.PaymentMethodServices.cancel#PaymentMethodFile"
        call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "BOF_SPEC_FILES", artifactTypeEnumId: "AT_SERVICE",
                artifactName: "mantle\\.account\\.PaymentMethodServices\\.(produce|cancel)#PaymentMethodFile.*", nameIsPattern: "Y", inheritAuthz: "Y" })
        // a file of the company account with no payments, so cancelling it puts none back
        const fileId = call("create#mantle.account.method.PaymentMethodFile", { paymentMethodId: companyBankId, fileTypeEnumId: "PmftNacha",
                fileDate: effectiveTime, fileText: "FILE" }).paymentMethodFileId
        cancelledFileId = fileId
        const refused = as(reader, () => ({ nacha: errorOf(NACHA, { paymentMethodId: companyBankId }),
                posPay: errorOf(POSPAY, { paymentMethodId: checkBankId }),
                send: errorOf(SEND, { paymentMethodFileId: fileId, systemMessageTypeId: "BOF_NONE", systemMessageRemoteId: "BOF_NONE" }),
                cancel: errorOf(CANCEL, { paymentMethodFileId: fileId }) }))
        const afterRefused = ec.entity.find("mantle.account.method.PaymentMethodFile").condition("paymentMethodFileId", fileId).one().isCancelled
        // nothing is left to send (the features above sent it), so the approver's answer is an empty file, not a refusal; the
        // file has no message type of its own, so sending it is answered with that, and cancelling it cancels it
        const answered = as(approver, () => {
            const nacha = call(NACHA, { paymentMethodId: companyBankId })
            const posPay = call(POSPAY, { paymentMethodId: checkBankId })
            const send = call(SEND, { paymentMethodFileId: fileId })
            call(CANCEL, { paymentMethodFileId: fileId })
            const errors = ec.message.getErrorsString() || ""
            ec.message.clearErrors()
            return { nacha, posPay, send, errors }
        })
        const cancelled = ec.entity.find("mantle.account.method.PaymentMethodFile").condition("paymentMethodFileId", fileId).one().isCancelled
        // the REST resources as an administrator: a GET is not served and writes no file
        const filesBefore = ec.entity.find("mantle.account.method.PaymentMethodFile").count()
        const gets = ["nacha", "positivePay"].map(name =>
            screenTest("rest").render("s1/mantle/parties/paymentMethods/" + (name == "nacha" ? companyBankId : checkBankId) + "/" + name, null, "get"))
        const filesAfter = ec.entity.find("mantle.account.method.PaymentMethodFile").count()
        ec.message.clearErrors()
        return { refused, answered, gets: gets.map(out => ({ status: out.status, errors: String(out.errorMessages || ""), output: String(out.output || "") })),
            filesBefore, filesAfter, afterRefused, cancelled }
    },
    then({ refused, answered, gets, filesBefore, filesAfter, afterRefused, cancelled }) {
        refused.nacha != null && refused.nacha.includes("runApprove authority is required")
        refused.posPay != null && refused.posPay.includes("runApprove authority is required")
        refused.send != null && refused.send.includes("runApprove authority is required")
        refused.cancel != null && refused.cancel.includes("runApprove authority is required")
        afterRefused != "Y"
        answered.errors == ""
        answered.send.systemMessageId == null
        cancelled == "Y"
        answered.nacha.fileText == null
        answered.posPay.paymentCount == 0 && answered.posPay.paymentMethodFileId == null
        gets.every(out => out.status == 405)
        filesAfter == filesBefore
    },
})

// Big-Reviews1 C1-10: a bank account's files and a file's text (with the payees' account numbers) are read with the same
// authority as making one; a finance reader of the organization is refused both
feature("an approver lists the bank account's files and downloads one; a finance reader is refused both", {
    when() {
        call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "BOF_SPEC_FILES", artifactTypeEnumId: "AT_SERVICE",
                artifactName: "mantle\\.account\\.PaymentMethodServices\\.(find#PaymentMethodFiles|get#PaymentMethodFileText)", nameIsPattern: "Y", inheritAuthz: "Y" })
        const LIST = "mantle.account.PaymentMethodServices.find#PaymentMethodFiles"
        const TEXT = "mantle.account.PaymentMethodServices.get#PaymentMethodFileText"
        const as = (userId, run) => {
            login(userId)
            ec.artifactExecution.enableAuthz()
            try { return run() } finally { ec.artifactExecution.disableAuthz(); login("john.doe") }
        }
        // another bank account of the organization, which the approver may read
        const otherCompanyBankId = call("mantle.account.PaymentMethodServices.create#BankAccount", { ownerPartyId: organizationPartyId,
                description: "Company savings", bankName: "Test Bank", routingNumber: "021000021", accountNumber: "5550009876",
                typeEnumId: "BatChecking", currencyUomId: "USD" }).paymentMethodId
        // the reader is refused before any file is looked up: a missing id is answered as a present one
        const refused = as(readerId, () => ({ list: errorOf(LIST, { paymentMethodId: companyBankId }),
                text: errorOf(TEXT, { paymentMethodId: companyBankId, paymentMethodFileId: nachaOut.paymentMethodFileId }),
                missing: errorOf(TEXT, { paymentMethodId: companyBankId, paymentMethodFileId: "NO_SUCH_FILE" }) }))
        return as(approverId, () => ({ refused, list: call(LIST, { paymentMethodId: companyBankId }),
                text: call(TEXT, { paymentMethodId: companyBankId, paymentMethodFileId: nachaOut.paymentMethodFileId }),
                otherBank: errorOf(TEXT, { paymentMethodId: otherCompanyBankId, paymentMethodFileId: nachaOut.paymentMethodFileId }) }))
    },
    then({ refused, list, text, otherBank }) {
        refused.list != null && refused.list.includes("runApprove authority is required")
        refused.text != null && refused.text.includes("runApprove authority is required")
        refused.missing != null && refused.missing.includes("runApprove authority is required")
        list.positivePay == false
        list.fileRows.length >= 3 && list.fileRows.every(row => row.fileText === undefined)
        list.fileRows.find(row => row.paymentMethodFileId == cancelledFileId).stateText == "Cancelled"
        list.fileRows.find(row => row.paymentMethodFileId == cancelledFileId).canCancel == false
        const sent = list.fileRows.find(row => row.paymentMethodFileId == nachaOut.paymentMethodFileId)
        sent.stateText == "Not sent" && sent.canSend == false && sent.canCancel == true
        sent.entryCount == 3 && toDecimal(sent.creditAmountTotal).eq(2100.25)
        text.fileText == nachaOut.fileText && text.fileName == "PmftNacha-" + nachaOut.paymentMethodFileId + ".txt"
        otherBank != null && otherBank.includes("BANK_FILE_UNAVAILABLE")
    },
})

const formats = ["PmftBankOfAmericaAr", "PmftCityBankCnb", "PmftSunTrustCpr", "PmftWachoviaAr", "PmftWellsFargoArp", "PmftZionsBankCsv"]
feature("generate Positive Pay files #format", {
    where: formats.map(format => ({ format })),
    when(ctx) {
        const format = ctx.format
        const bankId = call("mantle.account.PaymentMethodServices.create#BankAccount", { ownerPartyId: organizationPartyId,
                description: "PosPay " + format, bankName: "Test Bank", routingNumber: "021000021", accountNumber: "7770001234",
                typeEnumId: "BatChecking", currencyUomId: "USD", posPayFormatEnumId: format, posPayBankNumber: "123" }).paymentMethodId
        // the second to a person with one name, as each format takes the payee's name by itself
        const payees = [payeeId, oneName("Rosa")]
        for (const [index, amount] of ["150.00", "75.50"].entries()) {
            call("mantle.account.PaymentServices.create#Payment", { fromPartyId: organizationPartyId, toPartyId: payees[index], amount, amountUomId: "USD",
                    paymentMethodId: bankId, paymentRefNum: String(2001 + index), paymentInstrumentEnumId: "PiCompanyCheck",
                    statusId: "PmntDelivered", effectiveDate: effectiveTime - 3600000 })
        }
        const out = call("mantle.ext.account.PositivePayServices.generate#PositivePayFile", { paymentMethodId: bankId })
        const payments = ec.entity.find("mantle.account.payment.PaymentLeg").condition("paymentMethodId", bankId).list()
        return { out, payments }
    },
    then({ out, payments }) {
        out.paymentCount == 2
        out.fileText.length > 0
        out.fileText.includes("2001")
        out.fileText.includes("2002")
        out.fileText.includes("Rosa") && !out.fileText.includes("null")
        payments.length == 2 && payments.every(p => p.paymentMethodFileId == out.paymentMethodFileId)
    },
})

feature("Positive Pay is refused without a format, and with a format service that is not one", {
    when() {
        const noFormat = errorOf("mantle.ext.account.PositivePayServices.generate#PositivePayFile", { paymentMethodId: companyBankId })
        // SEC-BOS-125: a named format service implements generate#PositivePayInterface; another service is not run
        const bankId = call("mantle.account.PaymentMethodServices.create#BankAccount", { ownerPartyId: organizationPartyId,
                description: "PosPay named format", bankName: "Test Bank", routingNumber: "021000021", accountNumber: "7770005555",
                typeEnumId: "BatChecking", currencyUomId: "USD", posPayFormatEnumId: "PmftCityBankCnb", posPayBankNumber: "123" }).paymentMethodId
        call("mantle.account.PaymentServices.create#Payment", { fromPartyId: organizationPartyId, toPartyId: payeeId, amount: "40.00", amountUomId: "USD",
                paymentMethodId: bankId, paymentRefNum: "4001", paymentInstrumentEnumId: "PiCompanyCheck", statusId: "PmntDelivered",
                effectiveDate: effectiveTime - 3600000 })
        const notFormat = errorOf("mantle.ext.account.PositivePayServices.generate#PositivePayFile", { paymentMethodId: bankId,
                formatServiceName: "mantle.party.PartyServices.create#Person" })
        const named = call("mantle.ext.account.PositivePayServices.generate#PositivePayFile", { paymentMethodId: bankId,
                formatServiceName: "mantle.ext.account.PositivePayServices.generate#PmftCityBankCnb" })
        return { noFormat, notFormat, named }
    },
    then({ noFormat, notFormat, named }) {
        noFormat.includes("No Pos. Pay File Format")
        notFormat.includes("FORMAT_INVALID")
        named.paymentCount == 1
    },
})

// SEC-BOS-81: the bank's channel (a system message's consume, authorization off) names payments by id too, so an entry is held
// to the bank account's ACH payments, and a return to the entry's amount: one of another bank account, a return at another
// amount, an X id two payments end with, and any entry when an empty list of payments is given are skipped. A notification of
// change (98, a zero amount) is recorded once and changes no payment. An id longer than 15 is written and read as "X" and its
// rightmost 14 characters.
feature("import a NACHA return: returns decline their payments, the others are skipped, a change is recorded, a bad line is an error", {
    when() {
        const pad = (text, n) => String(text).padEnd(n, " ").slice(0, n)
        const entry = (paymentId, amountCents) => "6" + "26" + "01100001" + "5" + pad("111222333", 17) + String(amountCents).padStart(10, "0") + pad(paymentId, 15) +
                pad("Pat Payee", 22) + "  " + "1" + "011000010000001"
        const returnAddenda = (reason, info) => "7" + "99" + reason + "011000010000001" + "      " + "01100001" + pad(info, 44) + "011000010000009"
        const changeAddenda = (changeCode, corrected) => "7" + "98" + changeCode + "011000010000001" + "      " + "01100001" + pad(corrected, 29) +
                " ".repeat(15) + "011000010000008"
        const file = lines => lines.concat(["9" + " ".repeat(93)]).join("\n")
        const importReturn = (nachaString, extra = {}) =>
            call("mantle.ext.account.NachaServices.import#NachaReturn", Object.assign({ paymentMethodId: companyBankId, nachaString }, extra))
        const payment = paymentId => ec.entity.find("mantle.account.payment.Payment").condition("paymentId", paymentId).one()
        const responsesOf = paymentId => Array.from(ec.entity.find("mantle.account.method.PaymentGatewayResponse").condition("paymentId", paymentId).list())
        const ach = (paymentId, amount, statusId = "PmntDelivered") => call("create#mantle.account.payment.Payment", { paymentId, fromPartyId: organizationPartyId,
                toPartyId: payeeId, amount, amountUomId: "USD", paymentMethodId: companyBankId, toPaymentMethodId: payeeBankId,
                paymentInstrumentEnumId: "PiAch", paymentTypeEnumId: "PtInvoicePayment", statusId, effectiveDate: effectiveTime - 3600000 }).paymentId
        // a payee's own ACH payment from its bank account, of the same amount: not this bank account's
        const foreignId = call("create#mantle.account.payment.Payment", { fromPartyId: payeeId, toPartyId: organizationPartyId, amount: "100.25",
                amountUomId: "USD", paymentMethodId: payeeBankId, paymentInstrumentEnumId: "PiAch", statusId: "PmntDelivered",
                effectiveDate: effectiveTime - 3600000 }).paymentId
        // a long id sent in a NACHA file and returned by its X id; two long ids with the same rightmost 14 characters
        const longId = ach("BOF_LONG_A_00000000000001", "12.34", "PmntAuthorized")
        const sent = call("mantle.ext.account.NachaServices.generate#NachaFile", { paymentMethodId: companyBankId, paymentIdList: [longId] })
        const twinIds = [ach("BOF_LONG_B_77700000000002", "5.00"), ach("BOF_LONG_C_77700000000002", "5.00")]
        const nocId = ach(null, "50.00")
        importReturn(file([entry(foreignId, 10025), returnAddenda("R01", "Insufficient funds"),
                entry(achPaymentIds[1], 200001), returnAddenda("R01", "Insufficient funds"),
                entry("X" + twinIds[0].slice(-14), 500), returnAddenda("R03", "No account"),
                entry("X" + longId.slice(-14), 1234), returnAddenda("R03", "No account"),
                entry(achPaymentIds[0], 10025), returnAddenda("R01", "Insufficient funds")]))
        // an empty list of payments admits none
        importReturn(file([entry(nocId, 5000), returnAddenda("R01", "Insufficient funds")]), { paymentIdList: [] })
        const afterEmptyList = payment(nocId).statusId
        // a notification of change has a zero amount; imported twice it is recorded once and the payment stays delivered
        const noc = file([entry(nocId, 0), changeAddenda("C01", "998877665544")])
        importReturn(noc)
        importReturn(noc)
        // the service adds its errors to the message facade without stopping, so read them from there
        const errorsOf = (nachaString) => {
            ec.service.sync().name("mantle.ext.account.NachaServices.import#NachaReturn").parameters({ paymentMethodId: companyBankId, nachaString }).call()
            const text = ec.message.getErrorsString()
            ec.message.clearErrors()
            return text
        }
        const short = errorsOf("6short")
        return { returned: payment(achPaymentIds[0]), responses: responsesOf(achPaymentIds[0]), short, foreign: payment(foreignId),
            wrongAmount: payment(achPaymentIds[1]), sentText: sent.fileText || "", long: payment(longId), twins: twinIds.map(payment),
            afterEmptyList, noc: payment(nocId), nocResponses: responsesOf(nocId), longId }
    },
    then({ returned, responses, short, foreign, wrongAmount, sentText, long, twins, afterEmptyList, noc, nocResponses, longId }) {
        returned.statusId == "PmntDeclined"
        responses.length == 1
        responses.some(r => r.reasonCode == "R01")
        foreign.statusId == "PmntDelivered"
        wrongAmount.statusId == "PmntDelivered"
        sentText.includes("X" + longId.slice(-14))
        long.statusId == "PmntDeclined"
        twins.every(row => row.statusId == "PmntDelivered")
        afterEmptyList == "PmntDelivered"
        noc.statusId == "PmntDelivered"
        nocResponses.length == 1
        nocResponses[0].reasonCode == "C01"
        nocResponses[0].reasonMessage.includes("998877665544")
        short.includes("Length of the line is incorrect")
    },
})

feature("system messages carry the files: a return is consumed, a file is queued, and the positive pay job sends its file", {
    when() {
        call("create#moqui.service.message.SystemMessageType", { systemMessageTypeId: "TestAchReturn", description: "Test ACH return",
                consumeServiceName: "mantle.ext.account.NachaServices.consume#NachaReturnSystemMessage" })
        call("create#moqui.service.message.SystemMessageType", { systemMessageTypeId: "TestBankOut", description: "Test outgoing bank file" })
        call("create#moqui.service.message.SystemMessageRemote", { systemMessageRemoteId: "TEST_BANK", description: "Test bank", systemMessageTypeId: "TestBankOut" })
        call("create#mantle.account.method.PaymentMethodFileType", { paymentMethodId: companyBankId, fileTypeEnumId: "PmftNacha",
                systemMessageTypeId: "TestAchReturn", systemMessageRemoteId: "TEST_BANK" })
        const pad = (text, n) => String(text).padEnd(n, " ").slice(0, n)
        const entry = "6" + "26" + "01100001" + "5" + pad("111222333", 17) + "0000200000" + pad(achPaymentIds[1], 15) + pad("Pat Payee", 22) + "  " + "1" + "011000010000002"
        const addenda = "7" + "99" + "R02" + "011000010000002" + "      " + "01100001" + pad("Account closed", 44) + "011000010000009"
        const messageId = call("create#moqui.service.message.SystemMessage", { systemMessageTypeId: "TestAchReturn", systemMessageRemoteId: "TEST_BANK", isOutgoing: "N",
                statusId: "SmsgReceived", messageText: [entry, addenda, "9" + " ".repeat(93)].join("\n"), initDate: effectiveTime }).systemMessageId
        call("mantle.ext.account.NachaServices.consume#NachaReturnSystemMessage", { systemMessageId: messageId })
        const declined = ec.entity.find("mantle.account.payment.Payment").condition("paymentId", achPaymentIds[1]).one()
        // queue the NACHA file that was generated earlier as an outgoing message, once
        const notFound = call("mantle.account.PaymentMethodServices.produce#PaymentMethodFileSystemMessage", { paymentMethodFileId: "NO_SUCH_FILE" })
        const noConfig = call("mantle.account.PaymentMethodServices.produce#PaymentMethodFileSystemMessage", { paymentMethodFileId: nachaOut.paymentMethodFileId })
        const queued = call("mantle.account.PaymentMethodServices.produce#PaymentMethodFileSystemMessage", { paymentMethodFileId: nachaOut.paymentMethodFileId,
                systemMessageTypeId: "TestBankOut", systemMessageRemoteId: "TEST_BANK" })
        const again = call("mantle.account.PaymentMethodServices.produce#PaymentMethodFileSystemMessage", { paymentMethodFileId: nachaOut.paymentMethodFileId,
                systemMessageTypeId: "TestBankOut", systemMessageRemoteId: "TEST_BANK" })
        const message = ec.entity.find("moqui.service.message.SystemMessage").condition("systemMessageId", queued.systemMessageId).one()
        return { declined, notFound, noConfig, queued, again, message }
    },
    then({ declined, queued, again, message }) {
        declined.statusId == "PmntDeclined"
        queued.systemMessageId != null
        again.systemMessageId == null
        message.isOutgoing == "Y"
        message.paymentMethodFileId == nachaOut.paymentMethodFileId
    },
})

feature("an approver sends a file to the bank; a cancelled one is not sent", {
    when() {
        const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
        const fileId = call("create#mantle.account.method.PaymentMethodFile", { paymentMethodId: companyBankId, fileTypeEnumId: "PmftNacha",
                fileDate: effectiveTime, fileText: "FILE" }).paymentMethodFileId
        const send = paymentMethodFileId => {
            ec.message.clearAll()
            const out = grants.held(approverId, "mantle.account.PaymentMethodServices.produce#PaymentMethodFileSystemMessage",
                { paymentMethodFileId, systemMessageTypeId: "TestBankOut", systemMessageRemoteId: "TEST_BANK" })
            const text = String(ec.message.getMessagesString() || "")
            ec.message.clearAll()
            const messages = ec.entity.find("moqui.service.message.SystemMessage").condition({ paymentMethodFileId }).disableAuthz().count()
            return { error: out.error, systemMessageId: out.systemMessageId, text, messages }
        }
        return { sent: send(fileId), cancelled: send(cancelledFileId) }
    },
    then({ sent, cancelled }) {
        sent.error == ""
        sent.systemMessageId != null && sent.messages == 1
        cancelled.error == ""
        cancelled.text.includes("File " + cancelledFileId + " is cancelled, so it is not sent")
        cancelled.systemMessageId == null && cancelled.messages == 0
    },
})

feature("cancelling a file goes by its messages of any type and remote: a waiting one is cancelled with it, a sent one keeps it", {
    when() {
        const cancel = (statusId) => {
            const { paymentMethodFileId } = call("create#mantle.account.method.PaymentMethodFile", { paymentMethodId: companyBankId,
                    fileTypeEnumId: "PmftNacha", fileDate: effectiveTime, fileText: "FILE" })
            // not the type that the file's own type names
            const { systemMessageId } = call("create#moqui.service.message.SystemMessage", { systemMessageTypeId: "TestBankOut",
                    systemMessageRemoteId: "TEST_BANK", isOutgoing: "Y", statusId, paymentMethodFileId, initDate: effectiveTime })
            ec.message.clearAll()
            call("mantle.account.PaymentMethodServices.cancel#PaymentMethodFile", { paymentMethodFileId })
            const text = String(ec.message.getMessagesString() || "")
            ec.message.clearAll()
            return { text, message: ec.entity.find("moqui.service.message.SystemMessage").condition({ systemMessageId }).one().statusId,
                    isCancelled: ec.entity.find("mantle.account.method.PaymentMethodFile").condition({ paymentMethodFileId }).one().isCancelled }
        }
        return { waiting: cancel("SmsgError"), sent: cancel("SmsgSent") }
    },
    then({ waiting, sent }) {
        waiting.message == "SmsgCancelled" && waiting.isCancelled == "Y"
        sent.message == "SmsgSent" && sent.isCancelled != "Y"
        sent.text.includes("already sent in SystemMessage")
    },
})

feature("the positive pay job generates the file and queues it, and does nothing when there are no checks", {
    when() {
        const bankId = call("mantle.account.PaymentMethodServices.create#BankAccount", { ownerPartyId: organizationPartyId, description: "PosPay Job",
                bankName: "Test Bank", routingNumber: "021000021", accountNumber: "8880001234", typeEnumId: "BatChecking", currencyUomId: "USD",
                posPayFormatEnumId: "PmftWachoviaAr", posPayBankNumber: "123" }).paymentMethodId
        call("create#mantle.account.method.PaymentMethodFileType", { paymentMethodId: bankId, fileTypeEnumId: "PmftWachoviaAr",
                systemMessageTypeId: "TestBankOut", systemMessageRemoteId: "TEST_BANK" })
        const empty = call("mantle.ext.account.PositivePayServices.send#PositivePayJob", { paymentMethodId: bankId })
        call("mantle.account.PaymentServices.create#Payment", { fromPartyId: organizationPartyId, toPartyId: payeeId, amount: "99.00", amountUomId: "USD",
                paymentMethodId: bankId, paymentRefNum: "3001", paymentInstrumentEnumId: "PiCompanyCheck", statusId: "PmntDelivered", effectiveDate: effectiveTime - 3600000 })
        const sent = call("mantle.ext.account.PositivePayServices.send#PositivePayJob", { paymentMethodId: bankId, lookBackDays: 5 })
        return { empty, sent }
    },
    then({ empty, sent }) {
        empty.paymentMethodFileId == null
        sent.paymentMethodFileId != null
        sent.systemMessageId != null
    },
})

// A file that pays payroll is made, listed with its totals and downloaded by an approver of payment runs who reads payroll
// (PayrollOrigin.js requireFile)
feature("an approver who reads payroll makes, lists and downloads the file that pays payroll", {
    when() {
        const h = ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
        const userId = h.user({ org: organizationPartyId }, "BOF_PAYROLL", ["ACCOUNTING_VIEW", "PAYMENT_RUN_APPROVE", "PAYROLL_VIEW"])
        call("create#moqui.security.UserGroupMember", { userGroupId: "BOF_SPEC_NOFIN", userId, fromDate: effectiveTime - 86400000 })
        const paymentMethodId = call("mantle.account.PaymentMethodServices.create#BankAccount", { ownerPartyId: organizationPartyId,
                description: "Company payroll", bankName: "Test Bank", routingNumber: "021000021", accountNumber: "5550007777",
                typeEnumId: "BatChecking", currencyUomId: "USD", companyNameOnAccount: "Biziwork Retail",
                nachaImmedDest: "021000021", nachaImmedOrig: "1234567890", nachaCompanyId: "1234567890",
                nachaEntryDescription: "PAYROLL" }).paymentMethodId
        call("mantle.account.PaymentServices.create#Payment", { fromPartyId: organizationPartyId, toPartyId: payeeId,
                amount: "1234.56", amountUomId: "USD", paymentMethodId, toPaymentMethodId: payeeBankId, payrollOrigin: "Y",
                paymentInstrumentEnumId: "PiAch", statusId: "PmntAuthorized", effectiveDate: effectiveTime - 3600000 })
        login(userId)
        ec.artifactExecution.enableAuthz()
        try {
            const made = call("mantle.ext.account.NachaServices.generate#NachaFile", { paymentMethodId, effectiveEntryDate: "2026-12-15" })
            const { fileRows } = call("mantle.account.PaymentMethodServices.find#PaymentMethodFiles", { paymentMethodId })
            const text = call("mantle.account.PaymentMethodServices.get#PaymentMethodFileText",
                    { paymentMethodId, paymentMethodFileId: made.paymentMethodFileId })
            return { made, row: Array.from(fileRows).find(row => row.paymentMethodFileId == made.paymentMethodFileId), text }
        } finally {
            ec.artifactExecution.disableAuthz()
            login("john.doe")
        }
    },
    then({ made, row, text }) {
        made.paymentMethodFileId != null
        row.canRead == true
        toDecimal(row.creditAmountTotal).eq(1234.56)
        text.fileText.includes("0000123456")
    },
})
