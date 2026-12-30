// Bank statements and their reconciliation (ReconciliationServices) and deposit slips (PaymentServices): statement
// imports keyed by line identity, match rules that apply only exact matches, statement sessions that finish at zero
// difference, and a deposit's one bank line. Spec-local organization, bank account and users.
const settlementFixtures = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const rec = "mantle.account.ReconciliationServices."
let f
function native(name, parameters) {
    return call((name.includes(".") ? "" : rec) + name, parameters)
}
function rejected(name, parameters) {
    return settlementFixtures().rejected((name.includes(".") ? "" : rec) + name, parameters)
}
function lines(bankId) {
    return ec.entity.find("mantle.account.method.PaymentMethodTrans").condition("paymentMethodId", bankId).disableAuthz().count()
}
function line(bankId, fitId) {
    return ec.entity
        .find("mantle.account.method.PaymentMethodTrans")
        .condition({paymentMethodId: bankId, fitId})
        .disableAuthz()
        .one()
}
function payment(paymentId) {
    return ec.entity.find("mantle.account.payment.PaymentLegAndPayment").condition({paymentId, organizationPartyId: f.org}).disableAuthz().one()
}
// A receipt from the customer into the bank account, delivered.
function receipt(amount, extra = {}) {
    return settlementFixtures().payment(f, amount, "receivable", Object.assign({toPaymentMethodId: f.bankId}, extra))
}
// A bank line typed by hand, posted today.
function bankLine(fitId, amount, extra = {}) {
    native(
        "create#PaymentMethodTrans",
        Object.assign(
            {paymentMethodId: f.bankId, fitId, postedDate: f.timestamp, transAmount: amount, transType: "PMTT_CREDIT"},
            extra
        )
    )
    return fitId
}
function csv(rows) {
    return ["Date,Description,Amount,Reference"].concat(rows).join("\n")
}
const bai = (reference, amount = "5000", account = "123456789", currency = "USD") =>
    [
        "01,SENDER,RECEIVER,261020,1200,1,80,,2/",
        "02,111000025,ORIG,1,261020,2359,USD,2/",
        `03,${account},${currency},015,100000,,,045,100000,,/`,
        `16,108,${amount},S,2500,2500,Deposit memo,${reference}`,
        "16,475,2000,0,CHK9,1001,Check memo",
        `49,${100000 + 100000 + Number(amount) + 2000},5/`,
        "98,0,1,7/",
        "99,0,1,9/"
    ].join("\n")

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const h = settlementFixtures()
        f = h.fixtures("ACCT_P9_BANK")
        f.bankId = "ACCT_P9_BANK_OPERATING"
        call("create#mantle.account.method.PaymentMethod", {
            paymentMethodId: f.bankId,
            ownerPartyId: f.org,
            paymentMethodTypeEnumId: "PmtBankAccount",
            currencyUomId: "USD",
            fromDate: 0,
            description: "Operating bank",
            glAccountId: "111100000"
        })
        call("create#mantle.account.method.BankAccount", {
            paymentMethodId: f.bankId,
            bankName: "Fixture bank",
            typeEnumId: "BatChecking",
            accountNumber: "123456789",
            routingNumber: "111000025"
        })
        f.savingsId = "ACCT_P9_BANK_SAVINGS"
        call("create#mantle.account.method.PaymentMethod", {
            paymentMethodId: f.savingsId,
            ownerPartyId: f.org,
            paymentMethodTypeEnumId: "PmtBankAccount",
            currencyUomId: "USD",
            fromDate: 0,
            description: "Savings bank",
            glAccountId: "111100000"
        })
        f.users.banker = h.user(f, "BANKER", ["BANK_RECONCILE", "PAYMENT_VIEW", "PAYMENT_EDIT"])
        f.users.reader = h.user(f, "BANK_READER", ["ACCOUNTING_VIEW"])
        f.users.payer = h.user(f, "PAYER", ["PAYMENT_VIEW", "PAYMENT_EDIT"])
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a statement with a duplicate and a malformed row imports the rest and lists both", {
    when() {
        const first = native("review#StatementImport", {
            paymentMethodId: f.bankId,
            formatEnumId: "SifCsv",
            statementText: csv([`${f.day},Coffee supplies,-12.50,R1`, `${f.day},Customer receipt,"1,200.00",R2`])
        })
        native("commit#StatementImport", {statementImportId: first.statementImportId})
        const before = lines(f.bankId)
        const second = native("review#StatementImport", {
            paymentMethodId: f.bankId,
            formatEnumId: "SifCsv",
            fileName: "october.csv",
            statementText: csv([
                `${f.day},Customer receipt,"1,200.00",R2`,
                `not a day,Broken row,10.00,R3`,
                `${f.day},Bank fee,(4.00),R4`
            ])
        })
        const committed = native("commit#StatementImport", {statementImportId: second.statementImportId})
        const again = native("commit#StatementImport", {statementImportId: second.statementImportId})
        const review = native("get#StatementImport", {statementImportId: second.statementImportId})
        const preview = native("preview#CsvStatement", {
            paymentMethodId: f.bankId,
            statementText: "When;What;Value\n" + f.day + ";Fee;-1.00",
            delimiter: ";",
            dateColumn: "When",
            amountColumn: "Value",
            descriptionColumn: "What"
        })
        // the import as Admin's Imports lists it (find#StatementImportRuns, mr-boss impl-admin P15): a summary, no line of it
        const listed = Array.from(native("find#StatementImportRuns", {targetId: "statementImports"}).runList).find(
            run => run.runId === second.statementImportId
        )
        return {first, before, second, committed, again, review, preview, listed, after: lines(f.bankId)}
    },
    then({first, before, second, committed, again, review, preview, listed, after}) {
        listed.state == "complete" && listed.fileLabel == "october.csv" && listed.appliedCount == 1 && listed.errorCount == 1
        listed.ownerParameters.statementImportId == second.statementImportId && !JSON.stringify(listed).includes("Bank fee")
        first.newCount == 2
        second.newCount == 1 && second.duplicateCount == 1 && second.rejectedCount == 1
        committed.committedCount == 1 && committed.duplicateCount == 1 && committed.rejectedCount == 1
        after == before + 1
        again.alreadyCommitted == true && again.committedCount == 1
        review.statementImport.statusId == "SimCommitted" && review.statementImport.fileName == "october.csv"
        review.importRows.map(row => row.status).join() == "duplicate,rejected,imported"
        review.importRows[1].error.includes("not a date")
        review.importRows[2].transAmount == "-4.00"
        preview.columns.join() == "When,What,Value" && preview.previewRows[0].transAmount == "-1.00"
    }
})
// SEC-BOS-124: a statement text over 10 MB is refused before it is parsed, and an amount of a long run of digits is a rejected
// row, found in linear time, where the old pattern backtracked over every digit
feature("a statement over 10 MB is refused, and a long amount is a rejected row", {
    when() {
        const preview = (statementText) => ({
            paymentMethodId: f.bankId,
            statementText,
            dateColumn: "When",
            amountColumn: "Value",
            descriptionColumn: "What"
        })
        const tooLarge = rejected("preview#CsvStatement", preview("When,What,Value\n" + "x".repeat(10485760)))
        const started = Date.now()
        const longAmount = native("preview#CsvStatement", preview("When,What,Value\n" + f.day + ",Fee," + "1".repeat(20000) + "x\n" + f.day + ",Fee,-1.00"))
        return {tooLarge, longAmount, millis: Date.now() - started}
    },
    then({tooLarge, longAmount, millis}) {
        tooLarge.includes("STATEMENT_TOO_LARGE")
        longAmount.previewRows[0].status == "rejected"
        longAmount.previewRows[1].transAmount == "-1.00"
        millis < 5000
    }
})

feature("the same BAI2 file imported twice adds nothing the second time, and a file of another account or currency is refused", {
    when() {
        const text = bai("BAI-REF-1")
        const review = native("review#StatementImport", {paymentMethodId: f.bankId, formatEnumId: "SifBai2", statementText: text})
        native("commit#StatementImport", {statementImportId: review.statementImportId})
        const before = lines(f.bankId)
        const again = native("review#StatementImport", {paymentMethodId: f.bankId, formatEnumId: "SifBai2", statementText: text})
        native("commit#StatementImport", {statementImportId: again.statementImportId})
        call("mantle.ext.account.BaiServices.import#BaiVersion2", {paymentMethodId: f.bankId, baiString: text})
        const other = rejected("review#StatementImport", {
            paymentMethodId: f.bankId,
            formatEnumId: "SifBai2",
            statementText: text.replace("02,111000025", "02,999999999")
        })
        // of the account's record, else of the group's
        const refusedIn = statementText =>
            rejected("review#StatementImport", {paymentMethodId: f.bankId, formatEnumId: "SifBai2", statementText})
        const yen = refusedIn(bai("BAI-REF-1", "5000", "123456789", "JPY"))
        const euro = refusedIn(text.replace("2359,USD", "2359,EUR").replace("123456789,USD", "123456789,"))
        return {review, again, before, after: lines(f.bankId), other, yen, euro}
    },
    then({review, again, before, after, other, yen, euro}) {
        review.newCount == 2
        again.newCount == 0 && again.duplicateCount == 2
        after == before
        other.includes("STATEMENT_FILE_INVALID")
        yen.includes("STATEMENT_FILE_INVALID") && yen.includes("[JPY] does not match the currency USD")
        euro.includes("[EUR] does not match the currency USD")
    }
})
// a BAI2 amount has no decimal point: the account's currency says how many of its digits are decimals
feature("a BAI2 file's yen and dinar amounts have their currency's decimals, and the file imported again adds nothing", {
    when() {
        const read = (currencyUomId, account) => {
            const paymentMethodId = "ACCT_P9_BANK_" + currencyUomId
            call("create#mantle.account.method.PaymentMethod", {
                paymentMethodId,
                ownerPartyId: f.org,
                paymentMethodTypeEnumId: "PmtBankAccount",
                currencyUomId,
                fromDate: 0,
                description: currencyUomId + " bank",
                glAccountId: "111100000"
            })
            call("create#mantle.account.method.BankAccount", {
                paymentMethodId,
                bankName: "Fixture bank",
                typeEnumId: "BatChecking",
                accountNumber: account,
                routingNumber: "111000025"
            })
            const request = {paymentMethodId, formatEnumId: "SifBai2", statementText: bai("BAI-SCALE", "5001", account, currencyUomId)}
            const review = native("review#StatementImport", request)
            native("commit#StatementImport", {statementImportId: review.statementImportId})
            const stored = Array.from(
                ec.entity.find("mantle.account.method.PaymentMethodTrans").condition({paymentMethodId}).orderBy("transCode").disableAuthz().list()
            )
            call("mantle.ext.account.BaiServices.import#BaiVersion2", {paymentMethodId, baiString: request.statementText})
            return {
                warnings: Array.from(review.warnings || []),
                amounts: stored.map(row => String(toDecimal(row.transAmount).toNumber())).join(),
                keys: stored.map(row => row.fitId).join(),
                again: native("review#StatementImport", request),
                lines: lines(paymentMethodId),
                balance: ec.entity.find("mantle.account.method.PaymentMethod").condition({paymentMethodId}).disableAuthz().one().ledgerBalance
            }
        }
        return {yen: read("JPY", "223456781"), dinar: read("KWD", "223456782")}
    },
    then({yen, dinar}) {
        yen.amounts == "5001,-2000" && yen.balance == 100000
        dinar.amounts == "5.001,-2" && dinar.balance == 100
        [yen, dinar].every(read => read.warnings.length == 0 && read.lines == 2 && read.again.duplicateCount == 2 && read.again.newCount == 0)
        // the keys the lines had when every amount was read as cents: a file imported before is still known
        yen.keys == "B271950cd3eca6239f3306a7cffef0d981,B222f588eec1c18232d01cd4fe42d05690" && dinar.keys == yen.keys
    }
})
feature("an OFX line is identified by its FIT id; a day without a time is that day; a wrong account is named masked", {
    when() {
        const ofx = `OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD
<BANKACCTFROM><BANKID>111000025<ACCTID>123456789<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261020120000<TRNAMT>-25.00<FITID>OFX-P9-1<NAME>Supplier</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261020120000<TRNAMT>-25.00<FITID>OFX-P9-1<NAME>Supplier again</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261020<TRNAMT>abc<FITID>OFX-P9-2</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261021<TRNAMT>5.00<FITID>OFX-P9-3</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`
        const review = native("review#StatementImport", {paymentMethodId: f.bankId, formatEnumId: "SifOfx", statementText: ofx})
        const result = native("commit#StatementImport", {statementImportId: review.statementImportId})
        const wrong = rejected("review#StatementImport", {
            paymentMethodId: f.bankId,
            formatEnumId: "SifOfx",
            statementText: ofx.replace("<BANKID>111000025<ACCTID>123456789", "<BANKID>999999999<ACCTID>555")
        })
        return {review, result, created: line(f.bankId, "OFX-P9-1"), dayOnly: line(f.bankId, "OFX-P9-3"), wrong}
    },
    then({review, result, created, dayOnly, wrong}) {
        review.newCount == 2 && review.duplicateCount == 1 && review.rejectedCount == 1
        result.committedCount == 2
        created.transName == "Supplier"
        ec.l10n.format(dayOnly.postedDate, "yyyy-MM-dd") == "2026-10-21"
        wrong.includes("999999999") && wrong.includes("•••• 6789")
        !wrong.includes("111000025") && !wrong.includes("123456789")
    }
})
feature("a rule applies only an exact unambiguous match; an ambiguous rule suggests and does not apply", {
    when() {
        const exactPayment = receipt("310", {paymentRefNum: "INV-310"}),
            twinA = receipt("320"),
            twinB = receipt("320")
        const exactLine = bankLine("RULE-EXACT", "310", {transName: "ACME PAYMENT 310"}),
            twinLine = bankLine("RULE-TWIN", "320", {transName: "ACME PAYMENT 320"})
        const rule = native("store#Rule", {
            organizationPartyId: f.org,
            description: "Acme receipts",
            matchText: "acme payment",
            directionEnumId: "BmdIncoming",
            partyId: f.customer,
            autoApply: "Y"
        })
        const test = native("test#Rule", {organizationPartyId: f.org, bankMatchRuleId: rule.bankMatchRuleId})
        const noParty = rejected("store#Rule", {organizationPartyId: f.org, matchText: "x", autoApply: "Y"})
        const applied = native("apply#Rules", {organizationPartyId: f.org, paymentMethodId: f.bankId})
        const lineRows = native("find#BankLines", {
            paymentMethodId: f.bankId,
            lineState: "open",
            withSuggestions: true,
            pageSize: 100
        }).lineRows
        // true ends it as Y does
        native("store#Rule", {organizationPartyId: f.org, bankMatchRuleId: rule.bankMatchRuleId, ended: true})
        return {
            exactPayment,
            twins: [twinA, twinB],
            test,
            noParty,
            applied,
            exact: line(f.bankId, exactLine),
            twin: line(f.bankId, twinLine),
            twinRow: lineRows.find(row => row.fitId === twinLine),
            ended: native("test#Rule", {organizationPartyId: f.org, matchText: "acme payment"})
        }
    },
    then({exactPayment, twins, test, noParty, applied, exact, twin, twinRow, ended}) {
        test.resultRows.find(row => row.fitId === "RULE-EXACT").wouldApply == true
        test.resultRows.find(row => row.fitId === "RULE-TWIN").ambiguous == true
        test.resultRows.find(row => row.fitId === "RULE-TWIN").candidateCount == 2
        noParty.includes("RULE_PARTY_REQUIRED")
        applied.appliedCount == 1
        exact.paymentId == exactPayment
        payment(exactPayment).reconcileStatusId == "PmtrRec"
        twin.paymentId == null
        twins.every(id => payment(id).reconcileStatusId != "PmtrRec")
        twinRow.ambiguous == true && twinRow.suggestionText == "2 possible matches"
        ended.resultRows.every(row => row.wouldApply == false)
    }
})
feature("statements follow one another: one claims a period, a finished one keeps its lines and days", {
    when() {
        const savings = f.savingsId
        const day = (month, n) => new Date(2026, month - 1, n, 12).getTime()
        const session = (from, thru, extra = {}) =>
            Object.assign({paymentMethodId: savings, statementFromDate: from, statementThruDate: thru, closingBalance: -9}, extra)
        // two sessions started at once for one period: one is refused
        const concurrent = parallel(
            2,
            (thread, args) => {
                login("john.doe")
                ec.artifactExecution.disableAuthz()
                try {
                    return call("mantle.account.ReconciliationServices.create#Reconciliation", args)
                } catch (error) {
                    ec.message.clearErrors()
                    return {error: error.message}
                }
            },
            session("2026-01-01", "2026-01-31", {openingBalance: 0}),
            {transaction: false, timeout: 30}
        )
        const january = concurrent.find(row => row.bankReconciliationId).bankReconciliationId
        const fitId = bankLine("SESSION-LINE", "-9.00", {paymentMethodId: savings, postedDate: day(1, 20), transType: "PMTT_FEE"})
        native("noReconcile#PaymentMethodTrans", {paymentMethodId: savings, fitId, noReconcileReason: "Bank fee booked monthly"})
        native("store#Reconciliation", {bankReconciliationId: january, clearFitIdList: [fitId]})
        const previousOpen = rejected("create#Reconciliation", session("2026-02-01", "2026-02-28"))
        native("finish#Reconciliation", {bankReconciliationId: january})
        return {
            concurrent,
            previousOpen,
            gap: rejected("create#Reconciliation", session("2026-03-01", "2026-03-31")),
            order: rejected("create#Reconciliation", session("2025-12-01", "2025-12-31", {openingBalance: 0})),
            moved: rejected("update#PaymentMethodTrans", {paymentMethodId: savings, fitId, postedDate: day(2, 20)}),
            added: rejected("create#PaymentMethodTrans", {
                paymentMethodId: savings,
                fitId: "LATE",
                postedDate: day(1, 25),
                transAmount: "1"
            }),
            review: native("review#StatementImport", {
                paymentMethodId: savings,
                formatEnumId: "SifCsv",
                statementText: csv(["2026-01-25,Late fee,-1.00,L1", "2026-02-02,February fee,-2.00,L2"])
            }),
            february: native("create#Reconciliation", session("2026-02-01", "2026-02-28"))
        }
    },
    then({concurrent, previousOpen, gap, order, moved, added, review, february}) {
        concurrent.filter(row => row.bankReconciliationId).length == 1
        concurrent.find(row => row.error).error.includes("RECONCILIATION_OVERLAP")
        previousOpen.includes("PREVIOUS_STATEMENT_OPEN")
        gap.includes("STATEMENT_GAP")
        order.includes("STATEMENT_ORDER")
        moved.includes("BANK_LINE_FINISHED")
        added.includes("BANK_PERIOD_FINISHED")
        review.newCount == 1 && review.rejectedCount == 1
        toDecimal(
            ec.entity
                .find("mantle.account.method.BankReconciliation")
                .condition("bankReconciliationId", february.bankReconciliationId)
                .disableAuthz()
                .one().openingBalance
        ).eq(-9)
    }
})
feature("a statement with a difference cannot be finished; at zero difference it finishes and its lines stay reconciled", {
    when() {
        const paid = receipt("75", {effectiveDate: new Date(2026, 2, 9, 12).getTime()})
        const day = n => new Date(2026, 2, n, 12).getTime()
        const income = bankLine("MAR-IN", "75", {postedDate: day(10)}),
            fee = bankLine("MAR-FEE", "-5", {postedDate: day(11), transType: "PMTT_FEE"}),
            open = bankLine("MAR-OPEN", "20", {postedDate: day(12)})
        const session = native("create#Reconciliation", {
            paymentMethodId: f.bankId,
            statementReference: "March",
            statementFromDate: "2026-03-01",
            statementThruDate: "2026-03-31",
            openingBalance: 100,
            closingBalance: 200
        })
        const id = session.bankReconciliationId
        native("reconcile#BankLine", {paymentMethodId: f.bankId, fitId: income, candidate: "payment:" + paid})
        const notOpen = rejected("reconcile#BankLine", {paymentMethodId: f.bankId, fitId: income, candidate: "payment:" + paid})
        const notCandidate = rejected("reconcile#BankLine", {
            paymentMethodId: f.bankId,
            fitId: open,
            candidate: "payment:" + paid
        })
        const noReason = rejected("store#Reconciliation", {bankReconciliationId: id, clearFitIdList: [fee]})
        native("noReconcile#PaymentMethodTrans", {paymentMethodId: f.bankId, fitId: fee, noReconcileReason: "Monthly fee"})
        const unmatched = rejected("store#Reconciliation", {bankReconciliationId: id, clearFitIdList: [open]})
        native("store#Reconciliation", {bankReconciliationId: id, clearFitIdList: [income, fee]})
        const uncleared = rejected("finish#Reconciliation", {bankReconciliationId: id})
        native("noReconcile#PaymentMethodTrans", {paymentMethodId: f.bankId, fitId: open, noReconcileReason: "Returned item"})
        native("store#Reconciliation", {bankReconciliationId: id, clearFitIdList: [open]})
        const difference = rejected("finish#Reconciliation", {bankReconciliationId: id})
        const figures = native("get#Reconciliation", {bankReconciliationId: id}).figures
        native("store#Reconciliation", {bankReconciliationId: id, closingBalance: 190})
        native("finish#Reconciliation", {bankReconciliationId: id})
        const finished = native("get#Reconciliation", {bankReconciliationId: id})
        const reopenLine = rejected("unreconcile#PaymentMethodTrans", {paymentMethodId: f.bankId, fitId: income})
        // the payment stays on its finished line: another line cannot take it, and voiding it cannot clear it
        const other = bankLine("MAY-OTHER", "75", {postedDate: new Date(2026, 4, 2, 12).getTime()})
        const takeover = rejected("reconcile#PaymentMethodTrans", {paymentMethodId: f.bankId, fitId: other, paymentId: paid})
        const voidClear = rejected("clear#PaymentTrans", {paymentId: paid})
        const nextOpening = rejected("create#Reconciliation", {
            paymentMethodId: f.bankId,
            statementFromDate: "2026-04-01",
            statementThruDate: "2026-04-30",
            openingBalance: 150,
            closingBalance: 190
        })
        const next = native("create#Reconciliation", {
            paymentMethodId: f.bankId,
            statementFromDate: "2026-04-01",
            statementThruDate: "2026-04-30",
            closingBalance: 190
        })
        const nextRow = ec.entity
            .find("mantle.account.method.BankReconciliation")
            .condition("bankReconciliationId", next.bankReconciliationId)
            .disableAuthz()
            .one()
        return {
            notOpen,
            notCandidate,
            noReason,
            unmatched,
            uncleared,
            difference,
            figures,
            finished,
            reopenLine,
            takeover,
            voidClear,
            nextOpening,
            nextRow,
            paid
        }
    },
    then({
        notOpen,
        notCandidate,
        noReason,
        unmatched,
        uncleared,
        difference,
        figures,
        finished,
        reopenLine,
        takeover,
        voidClear,
        nextOpening,
        nextRow,
        paid
    }) {
        notOpen.includes("BANK_LINE_NOT_OPEN")
        notCandidate.includes("CANDIDATE_INVALID")
        takeover.includes("BANK_LINE_FINISHED")
        voidClear.includes("BANK_LINE_FINISHED")
        noReason.includes("BANK_LINE_UNMATCHED")
        unmatched.includes("BANK_LINE_UNMATCHED")
        uncleared.includes("BANK_LINES_UNCLEARED")
        difference.includes("STATEMENT_DIFFERENCE")
        toDecimal(figures.difference).eq(10) && toDecimal(figures.computedClosing).eq(190)
        finished.reconciliation.statusId == "BrecFinished"
        finished.reconciliation.clearedCount == 3
        toDecimal(finished.reconciliation.clearedInflow).eq(95) && toDecimal(finished.reconciliation.clearedOutflow).eq(5)
        payment(paid).reconcileStatusId == "PmtrRec"
        reopenLine.includes("BANK_LINE_FINISHED")
        nextOpening.includes("OPENING_BALANCE_MISMATCH")
        toDecimal(nextRow.openingBalance).eq(190)
    }
})
feature("a payroll-origin receipt is offered for a deposit, and deposited, only by a reader of payroll's (SEC-BOS-93)", {
    when() {
        const repaid = receipt("35")
        // an employee's repayment of an overpayment is marked as payroll's (PayrollOrigin.js)
        call("update#mantle.account.payment.Payment", {
            paymentId: repaid,
            lastUpdatedStamp: payment(repaid).lastUpdatedStamp,
            payrollOrigin: "Y"
        })
        const offeredIds = () =>
            Array.from(
                native("mantle.account.PaymentServices.find#DepositReceipts", {paymentMethodId: f.bankId, pageSize: 100}).receiptRows || []
            ).map(row => row.paymentId)
        // a depositor of the organization's receipts who is no reader of payroll's
        const depositor = settlementFixtures().user(f, "DEPOSITOR", ["PAYMENT_EDIT", "PAYMENT_VIEW"])
        login(depositor)
        const treasury = offeredIds()
        const slip = rejected("mantle.account.PaymentServices.create#DepositSlip", {
            paymentMethodId: f.bankId,
            paymentIdList: [repaid],
            operationKey: "p9-deposit-payroll"
        })
        login("john.doe")
        const reader = offeredIds()
        call("update#mantle.account.payment.Payment", {
            paymentId: repaid,
            lastUpdatedStamp: payment(repaid).lastUpdatedStamp,
            payrollOrigin: "N", statusId: "PmntVoid"
        })
        return {repaid, treasury, slip, reader}
    },
    then({repaid, treasury, slip, reader}) {
        !treasury.includes(repaid)
        slip.includes("RECEIPT_INVALID")
        reader.includes(repaid)
    }
})

feature("a deposit's one bank line reconciles its receipts once", {
    when() {
        const a = receipt("40"),
            b = receipt("60"),
            elsewhere = settlementFixtures().payment(f, "15", "receivable")
        const offered = native("mantle.account.PaymentServices.find#DepositReceipts", {paymentMethodId: f.bankId, pageSize: 100})
        const slip = native("mantle.account.PaymentServices.create#DepositSlip", {
            paymentMethodId: f.bankId,
            paymentIdList: [a, b],
            referenceNumber: "Slip 7",
            operationKey: "p9-deposit-7"
        })
        const retry = native("mantle.account.PaymentServices.create#DepositSlip", {
            paymentMethodId: f.bankId,
            paymentIdList: [b, a],
            referenceNumber: "Slip 7",
            operationKey: "p9-deposit-7"
        })
        // M6: the key's scoped receipt; the same key for another request is refused
        const changed = rejected("mantle.account.PaymentServices.create#DepositSlip", {
            paymentMethodId: f.bankId,
            paymentIdList: [a, b],
            referenceNumber: "Slip 7 changed",
            operationKey: "p9-deposit-7"
        })
        const slipReceipt = Array.from(
            ec.entity
                .find("moqui.service.OperationReceipt")
                .condition({operationType: "DepositSlipCreate", callerKey: "p9-deposit-7"})
                .disableAuthz()
                .list()
        )
            .map(row => row.resultRecordId)
            .join()
        // a deposit under the key with no receipt of its own (one made before receipts): the retry that claims one completes it
        // with the deposit, so a later retry is answered too, never refused as still running
        ec.entity
            .find("moqui.service.OperationReceipt")
            .condition({operationType: "DepositSlipCreate", callerKey: "p9-deposit-7"})
            .disableAuthz()
            .deleteAll()
        const slipRequest = {paymentMethodId: f.bankId, paymentIdList: [a, b], referenceNumber: "Slip 7", operationKey: "p9-deposit-7"}
        const unreceipted = [1, 2].map(() => {
            const out = native("mantle.account.PaymentServices.create#DepositSlip", slipRequest)
            return [out.alreadyCreated, out.paymentDepositId].join()
        })
        const twice = rejected("mantle.account.PaymentServices.create#DepositSlip", {
            paymentMethodId: f.bankId,
            paymentIdList: [a],
            operationKey: "p9-deposit-8"
        })
        const outside = rejected("mantle.account.PaymentServices.create#DepositSlip", {
            paymentMethodId: f.bankId,
            paymentIdList: [elsewhere],
            operationKey: "p9-deposit-9"
        })
        const one = bankLine("DEPOSIT-1", "100"),
            other = bankLine("DEPOSIT-2", "100")
        const candidates = native("find#BankLineCandidates", {paymentMethodId: f.bankId, fitId: one}).candidateRows
        native("reconcile#BankLine", {paymentMethodId: f.bankId, fitId: one, candidate: "deposit:" + slip.paymentDepositId})
        const second = rejected("reconcile#BankLine", {
            paymentMethodId: f.bankId,
            fitId: other,
            candidate: "deposit:" + slip.paymentDepositId
        })
        // the direct service refuses the deposit's second line too
        const direct = rejected("reconcile#PaymentMethodTrans", {
            paymentMethodId: f.bankId,
            fitId: other,
            paymentDepositId: slip.paymentDepositId
        })
        const entryStatus = () =>
            [a, b]
                .flatMap(id =>
                    Array.from(
                        ec.entity
                            .find("mantle.ledger.transaction.AcctgTransAndEntry")
                            .condition({paymentId: id, glAccountId: "111100000"})
                            .disableAuthz()
                            .list()
                    ).map(row => row.reconcileStatusId)
                )
                .join()
        const reconciledEntries = entryStatus()
        const reconciled = [a, b].map(id => payment(id).reconcileStatusId)
        native("unreconcile#PaymentMethodTrans", {paymentMethodId: f.bankId, fitId: one})
        return {
            offered,
            slip,
            retry,
            changed,
            slipReceipt,
            unreceipted,
            twice,
            outside,
            candidates,
            second,
            reconciled,
            undone: [a, b].map(id => payment(id).reconcileStatusId),
            direct,
            reconciledEntries,
            undoneEntries: entryStatus(),
            receipts: [a, b, elsewhere]
        }
    },
    then({
        offered,
        slip,
        retry,
        changed,
        slipReceipt,
        unreceipted,
        twice,
        outside,
        candidates,
        second,
        reconciled,
        undone,
        receipts,
        direct,
        reconciledEntries,
        undoneEntries
    }) {
        direct.includes("DEPOSIT_RECONCILED")
        reconciledEntries == "AterRec,AterRec"
        undoneEntries == "AterNot,AterNot"
        offered.receiptRows.some(row => row.paymentId === receipts[0])
        offered.receiptRows.every(row => row.paymentId !== receipts[2])
        toDecimal(slip.totalAmount).eq(100) && slip.paymentCount == 2
        retry.alreadyCreated == true && retry.paymentDepositId == slip.paymentDepositId
        changed.includes("OPERATION_KEY_CONFLICT")
        slipReceipt == slip.paymentDepositId
        unreceipted.join(";") == ["true", slip.paymentDepositId].join() + ";" + ["true", slip.paymentDepositId].join()
        payment(receipts[0]).paymentDepositId == slip.paymentDepositId
        twice.includes("RECEIPT_DEPOSITED")
        outside.includes("RECEIPT_INVALID")
        candidates.some(row => row.value === "deposit:" + slip.paymentDepositId)
        candidates.every(row => !row.value.startsWith("payment:" + receipts[0]))
        second.includes("CANDIDATE_INVALID")
        reconciled.join() == "PmtrRec,PmtrRec"
        undone.join() == "PmtrNot,PmtrNot"
    }
})
feature(
    "bank reconciliation needs BANK_RECONCILE and a deposit needs payment edit; the same requests pass for those who hold them",
    {
        when() {
            const request = {
                paymentMethodId: f.bankId,
                formatEnumId: "SifCsv",
                statementText: csv([`${f.day},Access fee,-1.00,A1`])
            }
            const as = (user, action) => {
                login(user)
                // artifact authorization off: the services' own permission checks decide
                ec.artifactExecution.disableAuthz()
                try {
                    return action()
                } finally {
                    login("john.doe")
                    ec.artifactExecution.disableAuthz()
                }
            }
            const deposit = id => ({paymentMethodId: f.bankId, paymentIdList: [id], operationKey: "p9-access-" + id})
            const first = receipt("11"),
                second = receipt("12")
            return {
                reader: as(f.users.reader, () => rejected("review#StatementImport", request)),
                readerLines: as(f.users.reader, () => native("find#BankLines", {paymentMethodId: f.bankId}).recordCount),
                banker: as(f.users.banker, () => native("review#StatementImport", request).newCount),
                payer: as(f.users.payer, () => rejected("review#StatementImport", request)),
                readerDeposit: as(f.users.reader, () =>
                    rejected("mantle.account.PaymentServices.create#DepositSlip", deposit(first))
                ),
                payerDeposit: as(
                    f.users.payer,
                    () => native("mantle.account.PaymentServices.create#DepositSlip", deposit(second)).paymentCount
                )
            }
        },
        then({reader, readerLines, banker, payer, readerDeposit, payerDeposit}) {
            reader.includes("PERMISSION_DENIED")
            readerLines > 0
            banker == 1
            payer.includes("PERMISSION_DENIED")
            readerDeposit.includes("PERMISSION_DENIED")
            payerDeposit == 1
        }
    }
)
feature("an organization without a bank account has no bank lines, and is named in the answer as one that has some", {
    when() {
        const partyId = "ACCT_P9_NO_BANK"
        for (const [entity, fields] of [
            ["mantle.party.Party", {partyTypeEnumId: "PtyOrganization"}],
            ["mantle.party.Organization", {organizationName: "New here"}],
            ["mantle.party.PartyRole", {roleTypeId: "OrgInternal"}]
        ])
            call("create#" + entity, {partyId, ...fields})
        const {organizationPartyId, lineRows, lineRowsCount, hasBankAccount} = native("find#BankLines", {
            organizationPartyId: partyId,
            lineState: "open",
            withSuggestions: true
        })
        const other = native("find#BankLines", {organizationPartyId: f.org, lineState: "open"}).hasBankAccount
        return {has: [hasBankAccount, other], isNamed: organizationPartyId === partyId, count: lineRowsCount, rows: lineRows.length}
    },
    then({has, isNamed, count, rows}) {
        has == [false, true]
        isNamed
        count == 0
        rows == 0
    }
})
feature("a financial account's movements need payment edit authority in its organization", {
    when() {
        const finAccountId = call("mantle.account.FinancialAccountServices.create#FinancialAccount", {
            finAccountTypeId: "CustomerCredit",
            finAccountName: "Store credit",
            organizationPartyId: f.org,
            ownerPartyId: f.customer
        }).finAccountId
        const check = "mantle.account.FinancialAccountServices.check#FinancialAccountAccess"
        const as = (user, action) => {
            login(user)
            ec.artifactExecution.disableAuthz()
            try {
                return action()
            } finally {
                login("john.doe")
                ec.artifactExecution.disableAuthz()
            }
        }
        return {
            payer: as(f.users.payer, () => call(check, {finAccountId, need: "edit"}).canEdit),
            reader: as(f.users.reader, () => call(check, {finAccountId}).organizationPartyId),
            readerEdit: as(f.users.reader, () => rejected(check, {finAccountId, need: "edit"})),
            otherOrganization: rejected(check, {finAccountId, organizationPartyId: "ORG_ZIZI_RETAIL"})
        }
    },
    then({payer, reader, readerEdit, otherOrganization}) {
        payer == true
        reader == f.org
        readerEdit.includes("PERMISSION_DENIED")
        otherOrganization.includes("FINANCIAL_ACCOUNT_UNAVAILABLE")
    }
})
feature("a financial account's statement needs payment view in its organization: another organization's account is refused", {
    when() {
        const fin = "mantle.account.FinancialAccountServices."
        const finAccountId = call(fin + "create#FinancialAccount", {
            finAccountTypeId: "CustomerCredit",
            finAccountName: "Statement credit",
            organizationPartyId: f.org,
            ownerPartyId: f.customer
        }).finAccountId
        call(fin + "deposit#FinancialAccount", {finAccountId, amount: "12"})
        // an account of another organization
        call("create#mantle.account.financial.FinancialAccount", {
            finAccountId: "ACCT_P9_OTHER_FA",
            finAccountTypeId: "CustomerCredit",
            finAccountName: "Other organization credit",
            organizationPartyId: "ORG_ZIZI_RETAIL",
            ownerPartyId: f.customer,
            statusId: "FaActive",
            currencyUomId: "USD"
        })
        const none = settlementFixtures().user(f, "NO_FINANCE", [])
        const statement = id => () => call(fin + "get#StatementPrintInfo", {finAccountId: id})
        const as = (user, action) => {
            login(user)
            ec.artifactExecution.disableAuthz()
            try {
                return action()
            } finally {
                login("john.doe")
                ec.artifactExecution.disableAuthz()
            }
        }
        const refusedAs = (user, id) => as(user, () => rejected(fin + "get#StatementPrintInfo", {finAccountId: id}))
        return {
            payer: as(f.users.payer, statement(finAccountId)),
            reader: as(f.users.reader, statement(finAccountId)),
            none: refusedAs(none, finAccountId),
            otherOrganization: refusedAs(f.users.payer, "ACCT_P9_OTHER_FA")
        }
    },
    then({payer, reader, none, otherOrganization}) {
        payer.financialAccount.finAccountId != null
        payer.financialAccountTransList.length == 1
        reader.financialAccountTransList.length == 1
        // no accounting authority at all, and the authority of another organization (AccountingPolicy.organization)
        none.includes("ACCESS_DENIED")
        otherOrganization.includes("ORGANIZATION_DENIED")
    }
})
feature("a finance user's own movement that cannot post is refused and changes nothing; an order's movement is not", {
    when() {
        const fin = "mantle.account.FinancialAccountServices."
        const finAccountId = call(fin + "create#FinancialAccount", {
            finAccountTypeId: "DepositAccount",
            finAccountName: "Customer deposit",
            organizationPartyId: f.org,
            ownerPartyId: f.customer
        }).finAccountId
        const balance = () =>
            toDecimal(
                ec.entity
                    .find("mantle.account.financial.FinancialAccount")
                    .condition("finAccountId", finAccountId)
                    .disableAuthz()
                    .one().actualBalance ?? 0
            )
        const assignment = glAccountId =>
            ec.entity
                .find("mantle.ledger.account.GlAccountOrganization")
                .condition({glAccountId, organizationPartyId: f.org})
                .disableAuthz()
                .one()
        if (!assignment("258100000"))
            call("create#mantle.ledger.account.GlAccountOrganization", {
                glAccountId: "258100000",
                organizationPartyId: f.org,
                fromDate: 0
            })
        // the deposit liability account is not the organization's, so the posting guard refuses the posting
        if (assignment("251500000"))
            call("delete#mantle.ledger.account.GlAccountOrganization", {glAccountId: "251500000", organizationPartyId: f.org})
        const refused = rejected(fin + "record#FinancialAccountMovement", {finAccountId, movement: "deposit", amount: "30"})
        const afterRefusal = balance()
        // the movement services orders and payments call keep their automatic posting: the error journal
        call(fin + "deposit#FinancialAccount", {finAccountId, amount: "5"})
        const automatic = balance()
        call("create#mantle.ledger.account.GlAccountOrganization", {
            glAccountId: "251500000",
            organizationPartyId: f.org,
            fromDate: 0
        })
        const recorded = call(fin + "record#FinancialAccountMovement", {finAccountId, movement: "deposit", amount: "30"})
        const tooMuch = rejected(fin + "record#FinancialAccountMovement", {finAccountId, movement: "withdraw", amount: "500"})
        return {refused, afterRefusal, automatic, recorded, tooMuch, final: balance()}
    },
    then({refused, afterRefusal, automatic, recorded, tooMuch, final}) {
        refused.includes("ACCOUNT_INACTIVE")
        afterRefusal.isZero()
        automatic.eq(5)
        toDecimal(recorded.postBalance).eq(35)
        tooMuch.includes("BALANCE_INSUFFICIENT")
        final.eq(35)
    }
})
feature("a payment two lines match is applied to neither, by the rules and by match#PaymentMethodTransUnmatched", {
    when() {
        const paymentId = receipt("330")
        bankLine("TWIN-A", "330", {transName: "ZETA PAYMENT A"})
        bankLine("TWIN-B", "330", {transName: "ZETA PAYMENT B"})
        const rule = native("store#Rule", {
            organizationPartyId: f.org,
            matchText: "zeta payment",
            directionEnumId: "BmdIncoming",
            partyId: f.customer,
            autoApply: "Y"
        })
        const test = native("test#Rule", {organizationPartyId: f.org, bankMatchRuleId: rule.bankMatchRuleId})
        // Unmatched's suggestions say why neither is applied, as the test does (ACC-UI-027)
        const suggested = Array.from(
            native("find#BankLines", {paymentMethodId: f.bankId, lineState: "open", withSuggestions: true, pageSize: 100}).lineRows
        ).filter(row => String(row.fitId).startsWith("TWIN-"))
        const applied = native("apply#Rules", {organizationPartyId: f.org, paymentMethodId: f.bankId})
        native("store#Rule", {organizationPartyId: f.org, bankMatchRuleId: rule.bankMatchRuleId, ended: "Y"})
        native("match#PaymentMethodTransUnmatched", {paymentMethodId: f.bankId, lookBackDays: 10})
        return {test, suggested, applied, paymentId, lines: ["TWIN-A", "TWIN-B"].map(fitId => line(f.bankId, fitId).paymentId)}
    },
    then({test, suggested, applied, paymentId, lines}) {
        suggested.length == 2
        suggested.every(row => row.ambiguous && row.suggestionReason.includes("Another line matches the same payment"))
        test.resultRows.filter(row => row.fitId.startsWith("TWIN-")).every(row => row.ambiguous && !row.wouldApply)
        applied.appliedRows.every(row => !row.fitId.startsWith("TWIN-"))
        lines.every(id => id == null)
        payment(paymentId).reconcileStatusId != "PmtrRec"
    }
})
// SEC-BOS-121: match#PaymentMethodTransUnmatched (Match automatically) holds the candidate rules: a reference match needs the
// line's amount and a delivered payment, and a ledger entry is the bank owner's and posted; the matching line still reconciles
feature("Match automatically takes a payment by reference only at its amount and delivered, and only the bank owner's posted entries", {
    when() {
        const big = receipt("9871.01", {paymentRefNum: "SEC121-BIG"})
        const voided = receipt("9871.02", {paymentRefNum: "SEC121-VOID"})
        call("update#mantle.account.payment.Payment", {
            paymentId: voided,
            lastUpdatedStamp: payment(voided).lastUpdatedStamp,
            statusId: "PmntVoid"
        })
        bankLine("SEC121-SMALL", "1.00", {refNumber: "SEC121-BIG"})
        bankLine("SEC121-VOIDED", "9871.02", {refNumber: "SEC121-VOID"})
        // another organization's posted entry and an unposted one of the owner, on the bank's ledger account
        const entry = (organizationPartyId, isPosted, amount) => {
            const acctgTransId = call("create#mantle.ledger.transaction.AcctgTrans", {
                organizationPartyId,
                acctgTransTypeEnumId: "AttInternal",
                transactionDate: f.timestamp,
                isPosted,
                amountUomId: "USD"
            }).acctgTransId
            call("create#mantle.ledger.transaction.AcctgTransEntry", {
                acctgTransId,
                acctgTransEntrySeqId: "01",
                glAccountId: "111100000",
                debitCreditFlag: "D",
                amount,
                reconcileStatusId: "AterNot"
            })
            return acctgTransId
        }
        const otherOrgTx = entry(f.customer, "Y", "6543.21")
        entry(f.org, "N", "6543.22")
        bankLine("SEC121-OTHERORG", "6543.21", {transType: "PMTT_DEP"})
        bankLine("SEC121-UNPOSTED", "6543.22", {transType: "PMTT_DEP"})
        bankLine("SEC121-EXACT", "9871.01", {refNumber: "SEC121-BIG"})
        native("match#PaymentMethodTransUnmatched", {paymentMethodId: f.bankId, lookBackDays: 10})
        const of = fitId => {
            const row = line(f.bankId, fitId)
            return row.paymentId || row.acctgTransId || null
        }
        // a manual reconciliation is held to the same rules: the $1 line to the large receipt, the other organization's entry
        const manualPayment = rejected("reconcile#PaymentMethodTrans", {paymentMethodId: f.bankId, fitId: "SEC121-SMALL", paymentId: big})
        const manualEntry = rejected("reconcile#PaymentMethodTrans", {paymentMethodId: f.bankId, fitId: "SEC121-OTHERORG",
            acctgTransId: otherOrgTx, acctgTransEntrySeqId: "01"})
        return {
            manualPayment,
            manualEntry,
            small: of("SEC121-SMALL"),
            voided: of("SEC121-VOIDED"),
            otherOrg: of("SEC121-OTHERORG"),
            unposted: of("SEC121-UNPOSTED"),
            exact: line(f.bankId, "SEC121-EXACT").paymentId,
            big
        }
    },
    then({manualPayment, manualEntry, small, voided, otherOrg, unposted, exact, big}) {
        manualPayment.includes("PAYMENT_MISMATCH") && manualEntry.includes("ENTRY_MISMATCH")
        small == null && voided == null && otherOrg == null && unposted == null
        exact == big
    }
})

// A person's bank line (typed; an upload has the same check, an import its own) and Auto Match need bank reconciliation in
// the bank account's organization: a party administrator (Marble's Setup: contacts, no bank authority) and another
// organization's banker are refused
feature("a person adds a bank line or matches the lines only with bank reconciliation in the bank's organization", {
    when() {
        const h = settlementFixtures()
        const other = "SPEC_BANK_OTHER_ORG"
        h.call("create#mantle.party.Party", {partyId: other, partyTypeEnumId: "PtyOrganization"})
        h.call("create#mantle.party.Organization", {partyId: other, organizationName: "Spec bank other organization"})
        h.call("create#mantle.party.PartyRole", {partyId: other, roleTypeId: "OrgInternal"})
        const otherBanker = h.user({org: other}, "OBANKER", ["BANK_RECONCILE", "PAYMENT_VIEW", "PAYMENT_EDIT"])
        const contacts = h.user(f, "CONTACTS", ["CONTACT_ADMIN", "PARTY_LOCATION_EDIT"])
        const typed = fitId => ({
            paymentMethodId: f.bankId,
            fitId,
            postedDate: f.timestamp,
            transAmount: "12.00",
            transType: "PMTT_CREDIT"
        })
        const as = (userId, name, p) => {
            login(userId)
            try {
                return rejected(name, p)
            } finally {
                login("john.doe")
            }
        }
        return {
            banker: as(f.users.banker, "create#PaymentMethodTrans", typed("PERSON-BANKER")),
            contacts: as(contacts, "create#PaymentMethodTrans", typed("PERSON-CONTACTS")),
            otherBanker: as(otherBanker, "create#PaymentMethodTrans", typed("PERSON-OTHER")),
            contactsMatch: as(contacts, "match#PaymentMethodTransUnmatched", {paymentMethodId: f.bankId}),
            otherMatch: as(otherBanker, "match#PaymentMethodTransUnmatched", {paymentMethodId: f.bankId}),
            lines: ["PERSON-CONTACTS", "PERSON-OTHER"].filter(fitId => line(f.bankId, fitId)).length
        }
    },
    then({banker, contacts, otherBanker, contactsMatch, otherMatch, lines}) {
        banker == ""
        contacts != "" && otherBanker != ""
        contactsMatch != "" && otherMatch != ""
        lines == 0
    }
})
// Big-Reviews1 C1-3: a bank line that matches nothing is recorded as a fee (to the bank's own party, by default, posted to an
// expense account), interest (posted to an income account) or a receipt (payment edit too), always at the line's amount and
// day, by bank reconciliation in the bank's organization; and once only
feature(
    "a bank line that matches nothing is recorded as a fee, interest or a receipt at its amount and day, by a reconciler of its organization",
    {
        when() {
            const h = settlementFixtures()
            const bankParty = "SPEC_LINE_PAY_BANK"
            h.call("create#mantle.party.Party", {partyId: bankParty, partyTypeEnumId: "PtyOrganization"})
            h.call("create#mantle.party.Organization", {partyId: bankParty, organizationName: "Spec line payment bank"})
            h.call("update#mantle.account.method.BankAccount", {paymentMethodId: f.bankId, bankPartyId: bankParty})
            // the organization keeps bank service charges and interest income (the chart's, not in the default assignments)
            for (const glAccountId of ["712000000", "840000000"])
                h.call("create#mantle.ledger.account.GlAccountOrganization", {
                    glAccountId,
                    organizationPartyId: f.org,
                    fromDate: 0
                })
            const reconciler = h.user(f, "LINE_RECONCILER", ["BANK_RECONCILE"])
            const fee = bankLine("LP-FEE", "-12.50", {transType: "PMTT_DEBIT", transName: "Monthly fee"})
            const interest = bankLine("LP-INT", "3.21", {transName: "Interest"})
            const received = bankLine("LP-RCPT", "250.00", {transName: "Customer wire"})
            const as = (userId, run) => {
                login(userId)
                try {
                    return run()
                } finally {
                    login("john.doe")
                }
            }
            const feeOf = (extra = {}) =>
                Object.assign({paymentMethodId: f.bankId, fitId: fee, kind: "fee", glAccountId: "712000000"}, extra)
            const refused = {
                reader: as(f.users.reader, () => rejected("record#BankLinePayment", feeOf())),
                receiptWithoutEdit: as(reconciler, () =>
                    rejected("record#BankLinePayment", {
                        paymentMethodId: f.bankId,
                        fitId: received,
                        kind: "receipt",
                        partyId: f.customer
                    })
                ),
                direction: as(reconciler, () => rejected("record#BankLinePayment", feeOf({fitId: interest}))),
                revenueAccount: as(reconciler, () => rejected("record#BankLinePayment", feeOf({glAccountId: "412000000"}))),
                ourOrganization: as(f.users.treasury, () =>
                    rejected("record#BankLinePayment", {
                        paymentMethodId: f.bankId,
                        fitId: received,
                        kind: "receipt",
                        partyId: f.org
                    })
                )
            }
            const accounts = as(reconciler, () =>
                native("find#BankLinePaymentAccounts", {paymentMethodId: f.bankId, kind: "fee", text: "bank service"})
            )
            const preview = as(reconciler, () => native("preview#BankLinePayment", feeOf()))
            const recorded = {
                fee: as(reconciler, () => native("record#BankLinePayment", feeOf())),
                interest: as(reconciler, () =>
                    native("record#BankLinePayment", {
                        paymentMethodId: f.bankId,
                        fitId: interest,
                        kind: "interest",
                        glAccountId: "840000000"
                    })
                ),
                receipt: as(f.users.treasury, () =>
                    native("record#BankLinePayment", {
                        paymentMethodId: f.bankId,
                        fitId: received,
                        kind: "receipt",
                        partyId: f.customer
                    })
                )
            }
            const again = as(reconciler, () => rejected("record#BankLinePayment", feeOf()))
            const entries = paymentId =>
                Array.from(
                    ec.entity
                        .find("mantle.ledger.transaction.AcctgTransAndEntry")
                        .condition({paymentId, isPosted: "Y"})
                        .disableAuthz()
                        .list()
                ).map(row => row.glAccountId + ":" + row.debitCreditFlag + ":" + toDecimal(row.amount).toNumber().toFixed(2))
            const payments = Object.fromEntries(
                Object.entries(recorded).map(([kind, out]) => [
                    kind,
                    ec.entity.find("mantle.account.payment.Payment").condition("paymentId", out.paymentId).disableAuthz().one()
                ])
            )
            return {
                refused,
                accounts: accounts.accountRows,
                preview,
                recorded,
                again,
                payments,
                lines: [fee, interest, received].map(fitId => line(f.bankId, fitId)),
                feeEntries: entries(recorded.fee.paymentId).sort(),
                interestEntries: entries(recorded.interest.paymentId).sort(),
                bankParty
            }
        },
        then({refused, accounts, preview, recorded, again, payments, lines, feeEntries, interestEntries, bankParty}) {
            refused.reader.includes("Bank reconciliation authority is required")
            refused.receiptWithoutEdit.includes("Payment edit authority is required for a receipt")
            refused.direction.includes("KIND_DIRECTION")
            refused.revenueAccount.includes("ACCOUNT_INVALID")
            refused.ourOrganization.includes("PARTY_INVALID")
            accounts.length == 1 && accounts[0].glAccountId == "712000000"
            preview.kindText == "Bank fee" && toDecimal(preview.amount).eq(12.5) && preview.partyId == bankParty
            preview.fromPartyId == f.org && preview.toPartyId == bankParty && preview.glAccountId == "712000000"
            payments.fee.statusId == "PmntDelivered" &&
                toDecimal(payments.fee.amount).eq(12.5) &&
                payments.fee.toPartyId == bankParty
            payments.fee.effectiveDate == lines[0].postedDate && payments.fee.paymentTypeEnumId == "PtDisbursement"
            feeEntries.join() == "111100000:C:12.50,712000000:D:12.50"
            payments.interest.fromPartyId == bankParty && toDecimal(payments.interest.amount).eq(3.21)
            interestEntries.join() == "111100000:D:3.21,840000000:C:3.21"
            payments.receipt.fromPartyId == f.customer &&
                payments.receipt.toPartyId == f.org &&
                toDecimal(payments.receipt.amount).eq(250)
            payments.receipt.paymentTypeEnumId == "PtInvoicePayment" && payments.receipt.statusId == "PmntDelivered"
            lines.map(row => row.paymentId).join() ==
                [recorded.fee, recorded.interest, recorded.receipt].map(out => out.paymentId).join()
            again.includes("LINE_NOT_OPEN")
        }
    }
)

feature("statement documents mask bank data and never import or apply returns", {
    when() {
        const before = lines(f.bankId)
        const read = (formatEnumId, statementText) =>
            native("read#StatementDocument", {paymentMethodId: f.bankId, formatEnumId, statementText}).text
        const ofx = read("SifOfx", `OFXHEADER:100
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD
<BANKACCTFROM><BANKID>111000025<ACCTID>123456789<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST><STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261020<TRNAMT>35.55<FITID>PrivateText<NAME>Supplier</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`)
        const bai2 = read("SifBai2", bai("PrivateText"))
        const nacha = read("NachaReturn", "621111000025123456789".padEnd(29) + "0000005000PrivateText".padEnd(65)
            + "\n" + "799R01".padEnd(94) + "\n" + "9".repeat(94))
        const after = lines(f.bankId)
        login(f.users.reader)
        const refused = rejected("read#StatementDocument", {paymentMethodId: f.bankId, formatEnumId: "SifBai2", statementText: bai("PrivateText")})
        return {ofx, bai2, nacha, before, after, refused}
    },
    then({ofx, bai2, nacha, before, after, refused}) {
        ofx.includes("35.55\tUSD\tCREDIT")
        bai2.includes("-20.00\tUSD\t475")
        nacha.includes("50.00\tUSD\tR01")
        !/PrivateText|123456789|111000025|Supplier|memo/.test(ofx + bai2 + nacha)
        after == before
        refused.includes("PERMISSION_DENIED")
    }
})
