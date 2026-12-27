const helper = () => ec.resource.script("component://mr-mantle/test/account/AccountingPaymentLifecycleFixtures.js")
let f
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = helper().fixtures("ACCT_P5_LIFE")
    },
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    },
    cleanupSpec() {
        login("john.doe")
        if (f?.org) helper().settlement.base.cleanupLocks(f.org)
    }
})
feature("treasury creates and edits a reviewed proposed payment with canonical day and exact replay", {
    when() {
        const h = helper()
        login(f.users.treasury)
        const request = h.request(f),
            created = h.native("create#PaymentDraft", request),
            replay = h.native("create#PaymentDraft", request),
            edited = h.native(
                "store#PaymentDraft",
                h.request(f, {
                    paymentId: created.paymentId,
                    sourceVersion: created.sourceVersion,
                    amount: "75",
                    operationKey: "life-edit-reviewed"
                })
            ),
            view = h.detail(f, created.paymentId)
        return {created, replay, edited, view}
    },
    then({created, replay, edited, view}) {
        created.statusId == "PmntProposed"
        replay.paymentId == created.paymentId
        replay.alreadyApplied == true
        edited.statusId == "PmntProposed"
        toDecimal(view.payment.amount).eq(75)
        view.payment.accountingDateText == f.day
        view.payment.cashDirection == "incoming"
        view.payment.financeDirection == "receivable"
        view.maskedMethodRows[0].maskedNumber == "•••• 6789"
        view.maskedMethodRows.every(row => row.accountNumber == null && row.routingNumber == null && row.glAccountId == null)
    }
})
feature("payment edit authority alone cannot browse or create and side readers cannot create the same request", {
    when() {
        const h = helper(),
            request = h.request(f)
        login(f.users.paymentEditOnly)
        const listDenied = h.rejected("find#Payments", {organizationPartyId: f.org}),
            editDenied = h.rejected("create#PaymentDraft", request)
        login(f.users.ar)
        const arDenied = h.rejected("create#PaymentDraft", request)
        login(f.users.treasury)
        return {listDenied, editDenied, arDenied, positive: h.native("create#PaymentDraft", request)}
    },
    then({listDenied, editDenied, arDenied, positive}) {
        listDenied.includes("PERMISSION_DENIED")
        editDenied.includes("PERMISSION_DENIED")
        arDenied.includes("PERMISSION_DENIED")
        positive.paymentId != null
    }
})
feature("AR and PAYMENT_VIEW readers receive narrow money and masked methods without gateway or ledger evidence", {
    when() {
        const h = helper(),
            paymentId = h.delivered(f)
        h.call("create#mantle.account.method.PaymentGatewayResponse", {
            paymentId,
            paymentOperationEnumId: "PgoCapture",
            resultSuccess: "Y",
            amount: "60",
            amountUomId: "USD",
            transactionDate: f.timestamp,
            referenceNum: "SAFE_REFERENCE",
            reasonMessage: "Provider raw text must not leave native projection"
        })
        login(f.users.ar)
        const ar = h.detail(f, paymentId)
        login(f.users.paymentView)
        const read = h.detail(f, paymentId)
        login(f.users.treasury)
        const treasury = h.detail(f, paymentId)
        return {ar, read, treasury}
    },
    then({ar, read, treasury}) {
        ar.ledgerRows == null
        ar.gatewayRows == null
        read.ledgerRows == null
        read.gatewayRows == null
        read.capabilities.canReadGateway == false
        read.capabilities.canDeliver == false
        treasury.gatewayRows.length == 1
        treasury.gatewayRows[0].reasonMessage == null
        treasury.gatewayRows[0].paymentGatewayConfigId == null
        treasury.ledgerRows.length == 1
    }
})
feature("validate, deliver without scanned files and confirm produce one exact posted receipt", {
    when() {
        const h = helper()
        login(f.users.treasury)
        const paymentId = h.draft(f),
            validated = h.confirm(h.preview(f, paymentId, "validate")),
            delivery = h.preview(f, paymentId, "deliver"),
            first = h.confirm(delivery, "life-delivery-replay"),
            again = h.confirm(delivery, "life-delivery-replay"),
            confirmed = h.confirm(h.preview(f, paymentId, "confirm")),
            transactions = h.lib.rows("mantle.ledger.transaction.AcctgTrans", {paymentId}),
            entries = h.lib.rows("mantle.ledger.transaction.AcctgTransEntry", {acctgTransId: transactions[0].acctgTransId})
        return {validated, first, again, confirmed, transactions, entries, view: h.detail(f, paymentId)}
    },
    then({validated, first, again, confirmed, transactions, entries, view}) {
        validated.statusId == "PmntPromised"
        first.statusId == "PmntDelivered"
        again.statusId == first.statusId
        again.alreadyApplied == true
        confirmed.statusId == "PmntConfirmed"
        transactions.length == 1
        transactions[0].isPosted == "Y"
        transactions[0].glFiscalTypeEnumId == "GLFT_ACTUAL"
        entries.some(row => row.glAccountId === "111100000" && row.debitCreditFlag === "D" && toDecimal(row.amount).eq(60))
        entries
            .filter(row => row.debitCreditFlag === "C")
            .reduce((sum, row) => sum.add(row.amount), toDecimal(0))
            .eq(60)
        view.payment.settlementDateText == f.day
        view.historyRows.filter(row => row.action === "deliver").length == 1
    }
})
feature("outgoing manual delivery credits the owned cash account and remains an unapplied payable payment", {
    when() {
        const h = helper(),
            paymentId = h.delivered(f, {cashDirection: "outgoing", amount: "25"}),
            transactions = h.lib.rows("mantle.ledger.transaction.AcctgTrans", {paymentId})
        return {
            view: h.detail(f, paymentId),
            transactions,
            entries: h.lib.rows("mantle.ledger.transaction.AcctgTransEntry", {acctgTransId: transactions[0].acctgTransId})
        }
    },
    then({view, transactions, entries}) {
        view.payment.financeDirection == "payable"
        view.payment.cashDirection == "outgoing"
        toDecimal(view.totals.unappliedTotal).eq(25)
        transactions.length == 1
        transactions[0].acctgTransTypeEnumId == "AttOutgoingPayment"
        entries.some(row => row.glAccountId === "111100000" && row.debitCreditFlag === "C" && toDecimal(row.amount).eq(25))
    }
})
feature("draft cancellation is reviewed, idempotent and creates no cash posting", {
    when() {
        const h = helper(),
            paymentId = h.draft(f),
            review = h.preview(f, paymentId, "cancel"),
            result = h.confirm(review, "life-cancel-replay"),
            again = h.confirm(review, "life-cancel-replay")
        return {result, again, count: h.count("mantle.ledger.transaction.AcctgTrans", {paymentId})}
    },
    then({result, again, count}) {
        result.statusId == "PmntCancelled"
        again.alreadyApplied == true
        count == 0
    }
})
feature("human reference and reason are required while optional evidence is not invented as policy", {
    when() {
        const h = helper(),
            paymentId = h.draft(f),
            base = {organizationPartyId: f.org, paymentId, sourceVersion: h.detail(f, paymentId).sourceVersion, action: "deliver"}
        return {
            reference: h.rejected("preview#PaymentState", Object.assign({}, base, {reason: "Verified"})),
            reason: h.rejected("preview#PaymentState", Object.assign({}, base, {referenceNumber: "MANUAL-1"})),
            positive: h.native("preview#PaymentState", Object.assign({}, base, {reason: "Verified", referenceNumber: "MANUAL-1"}))
        }
    },
    then({reference, reason, positive}) {
        reference.includes("PAYMENT_EVIDENCE_REQUIRED")
        reason.includes("PAYMENT_EVIDENCE_REQUIRED")
        positive.evidenceRows.length == 0
        positive.canApply == true
    }
})
feature("reviewed delivery refuses changed financial header and changed payment method without durable effects", {
    when() {
        const h = helper(),
            a = h.draft(f),
            review = h.preview(f, a, "deliver"),
            before = h.detail(f, a)
        h.native("store#PaymentDraft", h.request(f, {paymentId: a, sourceVersion: before.sourceVersion, amount: "65"}))
        const staleHeader = h.rejected("change#PaymentState", {
                previewId: review.previewId,
                inputHash: review.inputHash,
                operationKey: "life-stale-header"
            }),
            b = h.draft(f),
            methodReview = h.preview(f, b, "deliver"),
            method = h.lib.one("mantle.account.method.PaymentMethod", {paymentMethodId: f.methodId}),
            oldThru = method.thruDate
        h.call("update#mantle.account.method.PaymentMethod", {
            paymentMethodId: f.methodId,
            thruDate: Number(f.timestamp) + 86400000
        })
        let staleMethod
        try {
            staleMethod = h.rejected("change#PaymentState", {
                previewId: methodReview.previewId,
                inputHash: methodReview.inputHash,
                operationKey: "life-stale-method"
            })
        } finally {
            h.call("update#mantle.account.method.PaymentMethod", {paymentMethodId: f.methodId, thruDate: oldThru})
        }
        return {
            staleHeader,
            staleMethod,
            count:
                h.count("mantle.ledger.transaction.AcctgTrans", {paymentId: a}) +
                h.count("mantle.ledger.transaction.AcctgTrans", {paymentId: b})
        }
    },
    then({staleHeader, staleMethod, count}) {
        staleHeader.includes("STALE_REVISION")
        staleMethod.includes("STALE_PREVIEW")
        count == 0
    }
})
feature("search happens before paging and selected rows outside text retain their current authorized revision", {
    when() {
        const h = helper(),
            a = h.draft(f, {referenceNumber: "ALPHA-SEARCH"}),
            b = h.draft(f, {referenceNumber: "OMEGA-SEARCH"})
        login(f.users.ar)
        return {
            a,
            b,
            value: h.native("find#Payments", {
                organizationPartyId: f.org,
                text: "omega-search",
                pageSize: 1,
                selectedPaymentIdList: [a]
            })
        }
    },
    then({a, b, value}) {
        value.complete == true
        value.recordCount == 1
        value.rows[0].paymentId == b
        value.selectedRows[0].paymentId == a
        value.selectedRows[0].sourceVersion != null
    }
})
feature("foreign owner methods, currency precision and an overlong reference refuse the same authorized draft request", {
    when() {
        const h = helper(),
            request = h.request(f),
            method = h.lib.one("mantle.account.method.PaymentMethod", {paymentMethodId: f.customerMethodId}),
            workflow = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentWorkflow.js")
        const owner = h.rejected(
                "create#PaymentDraft",
                Object.assign({}, request, {
                    organizationPaymentMethodId: method.paymentMethodId,
                    organizationMethodVersion: workflow.methodVersion(method)
                })
            ),
            precision = h.rejected("create#PaymentDraft", Object.assign({}, request, {amount: "1.001"})),
            reference = h.rejected("create#PaymentDraft", Object.assign({}, request, {referenceNumber: "R".repeat(61)})),
            // an enumeration, but of another type
            instrument = h.rejected(
                "create#PaymentDraft",
                Object.assign({}, request, {paymentInstrumentEnumId: "PtInvoicePayment"})
            )
        return {owner, precision, reference, instrument, positive: h.native("create#PaymentDraft", request)}
    },
    then({owner, precision, reference, instrument, positive}) {
        instrument.includes("PAYMENT_INSTRUMENT_INVALID")
        owner.includes("PAYMENT_METHOD_UNAVAILABLE")
        precision.includes("CURRENCY_PRECISION")
        reference.includes("PAYMENT_REFERENCE_TOO_LONG")
        positive.paymentId != null
    }
})
feature("a confirmed payment cannot be confirmed again by the status flow and a posted one cannot be validated", {
    when() {
        const h = helper(),
            paymentId = h.delivered(f),
            validate = h.rejected("preview#PaymentState", {
                organizationPartyId: f.org,
                paymentId,
                action: "validate",
                sourceVersion: h.detail(f, paymentId).sourceVersion,
                reason: "Validate again"
            })
        h.confirm(h.preview(f, paymentId, "confirm"))
        const confirmAgain = h.rejected("preview#PaymentState", {
            organizationPartyId: f.org,
            paymentId,
            action: "confirm",
            sourceVersion: h.detail(f, paymentId).sourceVersion,
            referenceNumber: "Human reference",
            reason: "Confirm again",
            settlementDate: f.timestamp
        })
        return {validate, confirmAgain, payment: h.lib.one("mantle.account.payment.Payment", {paymentId})}
    },
    then({validate, confirmAgain, payment}) {
        validate.includes("PAYMENT_ALREADY_FINANCIAL")
        confirmAgain.includes("PAYMENT_STATE_INVALID")
        payment.statusId == "PmntConfirmed"
    }
})
feature("simultaneous exact delivery confirmations retain one cash transaction and one completed operation", {
    when() {
        const h = helper()
        login(f.users.treasury)
        const paymentId = h.draft(f),
            preview = h.preview(f, paymentId, "deliver"),
            args = {
                username: f.users.treasury,
                request: {
                    previewId: preview.previewId,
                    inputHash: preview.inputHash,
                    operationKey: "life-concurrent-exact"
                }
            }
        const results = parallel(
            2,
            (thread, args) => {
                login(args.username)
                ec.artifactExecution.disableAuthz()
                return call("mantle.account.PaymentServices.change#PaymentState", args.request)
            },
            args,
            {transaction: false, timeout: 30}
        )
        return {
            results,
            transactions: h.lib.rows("mantle.ledger.transaction.AcctgTrans", {paymentId}),
            operations: h.count("mantle.account.payment.PaymentReview", {operationKey: args.request.operationKey})
        }
    },
    then({results, transactions, operations}) {
        results.length == 2
        results.filter(row => row.alreadyApplied).length == 1
        transactions.length == 1
        transactions[0].isPosted == "Y"
        operations == 1
    }
})
feature("manual delivery refuses gateway instruments and legacy for-invoice auto application", {
    when() {
        const h = helper(),
            gateway = h.draft(f, {paymentInstrumentEnumId: "PiCreditCard"}),
            paymentId = h.draft(f),
            invoiceId = h.settlement.invoice(f)
        // This is an unmanaged legacy row; managed native payments forbid raw linkage changes.
        const legacy = h.call("create#mantle.account.payment.Payment", {
            fromPartyId: f.customer,
            toPartyId: f.org,
            statusId: "PmntPromised",
            paymentTypeEnumId: "PtInvoicePayment",
            amount: "10",
            amountUomId: "USD",
            effectiveDate: f.timestamp,
            paymentInstrumentEnumId: "PiOther",
            toPaymentMethodId: f.methodId,
            forInvoiceId: invoiceId
        }).paymentId
        return {
            gateway: h.rejected("preview#PaymentState", {
                organizationPartyId: f.org,
                paymentId: gateway,
                sourceVersion: h.detail(f, gateway).sourceVersion,
                action: "deliver",
                referenceNumber: "R",
                reason: "Manual"
            }),
            linked: h.rejected("preview#PaymentState", {
                organizationPartyId: f.org,
                paymentId: legacy,
                sourceVersion: h.detail(f, legacy).sourceVersion,
                action: "deliver",
                referenceNumber: "R",
                reason: "Manual"
            }),
            view: h.detail(f, gateway),
            unused: paymentId
        }
    },
    then({gateway, linked, view}) {
        gateway.includes("GATEWAY_PAYMENT_MANAGED")
        linked.includes("INVOICE_APPLICATION_REVIEW_REQUIRED")
        view.capabilities.canDeliver == false
    }
})
// An ordinary promised payment made for a bill goes out in three steps: off its bill, delivered, applied to it. The bill's approval
// comes first where it is still to be given.
feature("a promised payment made for a bill is taken off it by its editor, delivered and applied to the bill", {
    when() {
        const h = helper()
        const promised = invoiceId =>
            h.native("create#Payment", {
                fromPartyId: f.org,
                toPartyId: f.customer,
                forInvoiceId: invoiceId,
                statusId: "PmntPromised",
                paymentTypeEnumId: "PtInvoicePayment",
                paymentInstrumentEnumId: "PiOther",
                paymentMethodId: f.methodId,
                toPaymentMethodId: f.customerMethodId,
                amount: "40",
                amountUomId: "USD",
                effectiveDate: f.timestamp
            }).paymentId
        const billId = h.settlement.invoice(f, "40", "payable"),
            waitingId = h.settlement.invoice(f, "40", "payable")
        ec.resource
            .script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
            .set({invoiceId: waitingId, organizationPartyId: f.org, direction: "payable", statusId: "InvoiceReceived"})
        const paymentId = promised(billId),
            waitingPaymentId = promised(waitingId)
        login(f.users.treasury)
        const waits = h.rejected("update#Payment", {paymentId: waitingPaymentId, forInvoiceId: ""})
        const before = h.detail(f, paymentId).capabilities.canDeliver
        h.native("update#Payment", {paymentId, forInvoiceId: ""})
        const after = h.detail(f, paymentId).capabilities.canDeliver
        h.confirm(h.preview(f, paymentId, "deliver"))
        const applied = h.native("apply#InvoicePayment", {paymentId, invoiceId: billId})
        login("john.doe")
        const row = id => h.lib.one("mantle.account.payment.Payment", {paymentId: id})
        return {waits, before, after, applied, payment: row(paymentId), waiting: row(waitingPaymentId), waitingId,
            bill: h.lib.one("mantle.account.invoice.Invoice", {invoiceId: billId})}
    },
    then({waits, before, after, applied, payment, waiting, waitingId, bill}) {
        waits.includes("APPROVAL_REQUIRED") && waiting.forInvoiceId == waitingId
        before == false && after == true
        payment.statusId == "PmntDelivered" && payment.forInvoiceId == null
        toDecimal(applied.amountApplied).eq(40)
        toDecimal(bill.unpaidTotal).isZero()
    }
})
feature("payment method choices search ignoring case before paging, keep selected rows and stay masked", {
    when() {
        const h = helper()
        login(f.users.paymentView)
        const search = h.native("find#PaymentMethods", {organizationPartyId: f.org, text: "OPERATING", pageSize: 1}),
            empty = h.native("find#PaymentMethods", {
                organizationPartyId: f.org,
                text: "no such method",
                selectedPaymentMethodIdList: [f.methodId]
            }),
            counterparty = h.native("find#PaymentMethods", {
                organizationPartyId: f.org,
                methodRole: "counterparty",
                partyId: f.customer
            })
        login(f.users.paymentEditOnly)
        const editOnly = h.rejected("find#PaymentMethods", {organizationPartyId: f.org})
        login("john.doe")
        // an account added now is there for a payment dated today, which starts before it, and not for one of the day before
        const addedId = f.org.slice(0, 24) + "_ADDED_NOW"
        call("create#mantle.account.method.PaymentMethod", {
            paymentMethodId: addedId,
            ownerPartyId: f.org,
            paymentMethodTypeEnumId: "PmtBankAccount",
            currencyUomId: "USD",
            fromDate: ec.user.nowTimestamp,
            description: "Added now",
            glAccountId: "111100000"
        })
        call("create#mantle.account.method.BankAccount", {paymentMethodId: addedId, bankName: "Added now", accountNumber: "00000034"})
        login(f.users.treasury)
        const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js"),
            today = lib.todayOf(f.org),
            offered = day =>
                h.native("find#PaymentMethods", {
                    organizationPartyId: f.org,
                    text: "Added now",
                    effectiveDate: lib.dayStartOf(day, f.org)
                }).rows,
            added = offered(today),
            dayBefore = offered(lib.addDays(today, -1)),
            drafted = h.native(
                "create#PaymentDraft",
                h.request(f, {
                    organizationPaymentMethodId: addedId,
                    organizationMethodVersion: added[0]?.version,
                    effectiveDate: lib.dayStartOf(today, f.org),
                    operationKey: "life-added-now"
                })
            )
        // one that was added and replaced during the payment's day serves it through its later steps, which come on later days, and
        // one of today that was sent before the account was replaced
        login("john.doe")
        const yesterday = Number(lib.ms(lib.dayStartOf(lib.addDays(today, -1), f.org))),
            hour = 60 * 60 * 1000
        call("update#mantle.account.method.PaymentMethod", {
            paymentMethodId: addedId,
            fromDate: new Date(yesterday + 9 * hour),
            thruDate: new Date(yesterday + 11 * hour)
        })
        login(f.users.treasury)
        const ofDay = offered(lib.addDays(today, -1)),
            laterId = h.native(
                "create#PaymentDraft",
                h.request(f, {
                    organizationPaymentMethodId: addedId,
                    organizationMethodVersion: ofDay[0]?.version,
                    effectiveDate: new Date(yesterday),
                    operationKey: "life-added-then"
                })
            ).paymentId,
            later = ["validate", "deliver", "confirm"].map(action => h.confirm(h.preview(f, laterId, action)).statusId),
            {methodSpan, methodActive} = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentWorkflow.js"),
            replaced = {fromDate: new Date(yesterday), thruDate: new Date(Number(ec.user.nowTimestamp) - 1)},
            dated = lib.dayStartOf(today, f.org),
            replacedToday = [false, true].map(sent => methodActive(replaced, methodSpan(dated, f.org, sent)))
        login("john.doe")
        return {search, empty, counterparty, editOnly, addedId, added, dayBefore, drafted, later, replacedToday}
    },
    then({search, empty, counterparty, editOnly, addedId, added, dayBefore, drafted, later, replacedToday}) {
        later == ["PmntPromised", "PmntDelivered", "PmntConfirmed"]
        replacedToday == [false, true]
        added.map(row => row.paymentMethodId).join(",") == addedId && dayBefore.length == 0
        !!drafted.paymentId
        search.recordCount == 1
        search.rows[0].paymentMethodId == f.methodId
        search.rows[0].label.includes("6789")
        JSON.stringify(search.rows).includes("123456789") == false
        !!search.rows[0].version
        empty.rows.length == 0
        empty.selectedRows.map(row => row.paymentMethodId).join(",") == f.methodId
        counterparty.rows.map(row => row.paymentMethodId).join(",") == f.customerMethodId
        editOnly.includes("PERMISSION_DENIED") || editOnly.includes("view authority")
    }
})
// create#Payment on a person's call (Marble's createPayment after PAYMENT_EDIT, REST): an outgoing payment starts proposed
// or promised, as PaymentLifecycle makes one, an incoming one may be recorded delivered, and an outgoing payment's receiving
// method is the payee's current bank account (PaymentRuns.js requirePersonPayment); a system administrator keeps the legacy
// create at any status
feature("a person's create#Payment starts proposed or promised and pays only the payee's own current bank", {
    when() {
        const h = helper(),
            other = f.org.slice(0, 20) + "_OTHER_PAYEE"
        call("create#mantle.party.Party", {partyId: other, partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.account.method.PaymentMethod", {
            paymentMethodId: other + "_BANK",
            ownerPartyId: other,
            paymentMethodTypeEnumId: "PmtBankAccount",
            currencyUomId: "USD",
            fromDate: 0,
            description: "Another party's account"
        })
        call("create#mantle.account.method.BankAccount", {
            paymentMethodId: other + "_BANK",
            bankName: "Other fixture bank",
            typeEnumId: "BatChecking",
            accountNumber: "555444333",
            routingNumber: "111000025"
        })
        const outgoing = extra =>
            Object.assign(
                {
                    fromPartyId: f.org,
                    toPartyId: f.customer,
                    amount: "20",
                    amountUomId: "USD",
                    paymentMethodId: f.methodId,
                    toPaymentMethodId: f.customerMethodId,
                    statusId: "PmntPromised"
                },
                extra
            )
        login(f.users.paymentEditOnly)
        const foreignBank = h.rejected("create#Payment", outgoing({toPaymentMethodId: other + "_BANK"})),
            delivered = h.rejected("create#Payment", outgoing({statusId: "PmntDelivered", effectiveDate: f.timestamp})),
            promised = h.native("create#Payment", outgoing()).paymentId
        login("john.doe")
        // a system administrator's legacy create, delivered
        const legacy = h.native("create#Payment", outgoing({statusId: "PmntDelivered", effectiveDate: f.timestamp})).paymentId
        return {
            foreignBank,
            delivered,
            promised: ec.entity.find("mantle.account.payment.Payment").condition({paymentId: promised}).disableAuthz().one(),
            legacy
        }
    },
    then({foreignBank, delivered, promised, legacy}) {
        delivered.includes("STATUS_FLOW")
        foreignBank.includes("PAYMENT_METHOD_UNAVAILABLE")
        promised.statusId == "PmntPromised" && promised.toPaymentMethodId == f.customerMethodId
        ec.entity.find("mantle.account.payment.Payment").condition({paymentId: legacy}).disableAuthz().one().statusId ==
            "PmntDelivered"
    }
})
// the services that make a payment beneath them on a person's call (Marble's createRefundPayment and recordPayment,
// REST's add#OrderPartPayment) hold it to the same rule: an outgoing payment starts proposed or promised, an incoming one
// may be recorded delivered, and the methods are the payer's and the payee's (PaymentRuns.js requirePersonPayment)
feature("a person's refund, invoice payment and order payment take the payment rule of create#Payment", {
    when() {
        const h = helper(),
            other = f.org.slice(0, 20) + "_OTHER_PAYEE"
        login(f.users.treasury)
        const original = h.delivered(f)
        login("john.doe")
        const invoiceId = h.settlement.invoice(f, "40")
        const order = call("mantle.order.OrderServices.create#Order", {vendorPartyId: f.org, customerPartyId: f.customer})
        login(f.users.paymentEditOnly)
        const refund = extra => Object.assign({paymentId: original, amount: "5", statusId: "PmntPromised"}, extra)
        const foreignRefund = h.rejected("create#RefundPayment", refund({toPaymentMethodId: other + "_BANK"})),
            deliveredRefund = h.rejected("create#RefundPayment", refund({statusId: "PmntDelivered"})),
            promisedRefund = h.native("create#RefundPayment", refund({toPaymentMethodId: f.customerMethodId})).paymentId,
            orderForeign = h.rejected("mantle.order.OrderServices.add#OrderPartPayment", {
                orderId: order.orderId,
                orderPartSeqId: order.orderPartSeqId,
                amount: "10",
                toPaymentMethodId: other + "_BANK"
            }),
            recorded = h.native("create#InvoicePayment", {
                invoiceId,
                statusId: "PmntDelivered",
                effectiveDate: f.timestamp,
                organizationPartyId: f.org,
                direction: "receivable"
            }).paymentId
        login("john.doe")
        const status = paymentId =>
            ec.entity.find("mantle.account.payment.Payment").condition({paymentId}).disableAuthz().one()?.statusId
        return {
            foreignRefund,
            deliveredRefund,
            promisedRefund: status(promisedRefund),
            orderForeign,
            recorded: status(recorded)
        }
    },
    then({foreignRefund, deliveredRefund, promisedRefund, orderForeign, recorded}) {
        foreignRefund.includes("PAYMENT_METHOD_UNAVAILABLE")
        deliveredRefund.includes("STATUS_FLOW")
        promisedRefund == "PmntPromised"
        orderForeign.includes("PAYMENT_METHOD_UNAVAILABLE")
        recorded == "PmntDelivered"
    }
})
// the rule's organization: money from one of the organizations to another of them starts proposed or promised too, and a
// person pays only from an organization they work for; an order part's bill-to pays as its customer does; a bank line's
// payment (create#TransPayment) names only the payee's receiving method
feature("a person's payment between two organizations starts promised, from their own organization, to the payee's method", {
    when() {
        const h = helper(),
            other = f.org.slice(0, 20) + "_OTHER_PAYEE",
            second = f.org.slice(0, 20) + "_SECOND_ORG",
            billTo = f.org.slice(0, 20) + "_BILL_TO"
        call("create#mantle.party.Party", {partyId: second, partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.party.PartyRole", {partyId: second, roleTypeId: "OrgInternal"})
        call("create#mantle.party.Party", {partyId: billTo, partyTypeEnumId: "PtyOrganization"})
        call("create#mantle.account.method.PaymentMethod", {
            paymentMethodId: billTo + "_CARD",
            ownerPartyId: billTo,
            paymentMethodTypeEnumId: "PmtOther",
            fromDate: 0,
            description: "Bill-to party's method"
        })
        const order = call("mantle.order.OrderServices.create#Order", {vendorPartyId: f.org, customerPartyId: f.customer})
        call("create#mantle.order.OrderPartParty", {
            orderId: order.orderId,
            orderPartSeqId: order.orderPartSeqId,
            partyId: billTo,
            roleTypeId: "CustomerBillTo"
        })
        call("mantle.account.ReconciliationServices.create#PaymentMethodTrans", {
            paymentMethodId: f.methodId,
            fitId: "LIFE_OUT1",
            transType: "PMTT_DEBIT",
            postedDate: f.timestamp,
            transAmount: -12,
            transName: "Withdrawal"
        })
        call("mantle.account.ReconciliationServices.create#PaymentMethodTrans", {
            paymentMethodId: f.methodId,
            fitId: "LIFE_IN1",
            transType: "PMTT_CREDIT",
            postedDate: f.timestamp,
            transAmount: 9,
            transName: "Sister deposit"
        })
        const pay = extra =>
            Object.assign(
                {fromPartyId: f.org, toPartyId: second, amount: "15", amountUomId: "USD", statusId: "PmntPromised"},
                extra
            )
        login(f.users.paymentEditOnly)
        const between = h.rejected("create#Payment", pay({statusId: "PmntDelivered", effectiveDate: f.timestamp})),
            promised = h.native("create#Payment", pay()).paymentId,
            notMine = h.rejected("create#Payment", pay({fromPartyId: second, toPartyId: f.customer})),
            orderPayment = call("mantle.order.OrderServices.add#OrderPartPayment", {
                orderId: order.orderId,
                orderPartSeqId: order.orderPartSeqId,
                amount: "10",
                paymentMethodId: f.customerMethodId
            }).paymentId
        login(f.users.treasury)
        const bankLine = h.rejected("mantle.account.ReconciliationServices.create#TransPayment", {
            paymentMethodId: f.methodId,
            fitId: "LIFE_OUT1",
            fromPartyId: f.org,
            toPartyId: f.customer,
            amount: "12",
            amountUomId: "USD",
            toPaymentMethodId: other + "_BANK",
            effectiveDate: f.timestamp,
            paymentInstrumentEnumId: "PiCompanyCheck",
            statusId: "PmntDelivered"
        })
        // a deposit from the sister organization the treasurer does not work for: the money has moved into their bank, and the
        // sister's book says it has no ledger to post it in, by a grant whose filters hold the treasurer to their organization
        const grants = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
        const transPayment = "mantle.account.ReconciliationServices.create#TransPayment"
        login("john.doe")
        grants.services(f.users.treasury, [transPayment])
        const deposit = grants.granted(f.users.treasury, () =>
            call(transPayment, {
                paymentMethodId: f.methodId,
                fitId: "LIFE_IN1",
                fromPartyId: second,
                toPartyId: f.org,
                amount: "9",
                amountUomId: "USD",
                toPaymentMethodId: f.methodId,
                effectiveDate: f.timestamp,
                paymentInstrumentEnumId: "PiCompanyCheck",
                statusId: "PmntDelivered"
            })
        ).paymentId
        login("john.doe")
        const outcomes = Object.fromEntries(
            h.settlement.lib
                .rows("mantle.account.payment.PaymentOrganization", {paymentId: deposit})
                .map(row => [row.organizationPartyId, row.acctgTransResultEnumId])
        )
        return {between, promised, notMine, orderPayment, bankLine, deposit, own: outcomes[f.org], sister: outcomes[second]}
    },
    then({between, promised, notMine, orderPayment, bankLine, deposit, own, sister}) {
        deposit != null
        own == "AtrSuccess"
        sister == "AtrNoAcctgPreference"
        between.includes("STATUS_FLOW")
        promised != null
        notMine.includes("ORGANIZATION_DENIED")
        orderPayment != null
        bankLine.includes("PAYMENT_METHOD_UNAVAILABLE")
    }
})
