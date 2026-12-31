// Native finance controls use spec-local permissions and organizations; no application component is required.
const libLocation =
    "component://mr-mantle/service/mantle/ledger/AccountingPolicy.js"
const lib = () => ec.resource.script(libLocation)
const native = (name, p = {}) => lib().call("mantle.ledger." + name, p)
const org = "FIN_CONTROL_ORG"
let cash, expense, txId, preview, batchFixture, staleFixture, hardFixture
function rejected(name, p) {
    ec.message.pushErrors()
    let message = ""
    try {
        ec.service
            .sync()
            .name("mantle.ledger." + name)
            .parameters(p)
            .disableAuthz()
            .requireNewTransaction(true)
            .call()
        message = ec.message.getErrorsString() || ""
    } catch (error) {
        message = error.message
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
    return message
}
spec({
    stepwise: true,
    setup() {
        ec.artifactExecution.disableAuthz()
        login("john.doe")
    },
})
feature("native finance fixtures with an adopted posting guard", {
    when() {
        lib().call("create#mantle.party.Party", {
            partyId: org,
            partyTypeEnumId: "PtyOrganization",
        })
        lib().call("create#mantle.party.Organization", {
            partyId: org,
            organizationName: "Native finance control organization",
        })
        lib().call("create#mantle.party.PartyRole", {
            partyId: org,
            roleTypeId: "OrgInternal",
        })
        native("LedgerServices.init#PartyAccountingConfiguration", {
            sourcePartyId: "DefaultSettings",
            organizationPartyId: org,
            baseCurrencyUomId: "USD",
        })
        lib().call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: org, settings: {postingGuardEnabled: "Y"}, changeReason: "Spec switch"})
        const accounts = lib()
            .rows("mantle.ledger.account.GlAccountAndOrganization", {
                organizationPartyId: org,
            })
            .filter((r) => r.disallowPosting !== "Y")
        cash = accounts[0].glAccountId
        expense = accounts[1].glAccountId
        txId = native("JournalServices.store#DraftEntry", {
            organizationPartyId: org,
            description: "Guarded manual journal",
        }).acctgTransId
        native("JournalServices.store#DraftLine", {
            acctgTransId: txId,
            glAccountId: cash,
            debitCreditFlag: "D",
            amount: "100",
        })
        native("JournalServices.store#DraftLine", {
            acctgTransId: txId,
            glAccountId: expense,
            debitCreditFlag: "C",
            amount: "100",
        })
        return { txId }
    },
    then({ txId }) {
        !!txId
    },
})
feature(
    "verification leaves journal, summaries and operation records unchanged",
    {
        when() {
            const before = JSON.stringify(
                lib().map(
                    lib().one("mantle.ledger.transaction.AcctgTrans", {
                        acctgTransId: txId,
                    }),
                ),
            )
            const operations = lib()
                .find("mantle.ledger.transaction.PostingOperation")
                .count()
            const out = native("LedgerServices.post#AcctgTrans", {
                acctgTransId: txId,
                verifyOnly: true,
            })
            const after = JSON.stringify(
                lib().map(
                    lib().one("mantle.ledger.transaction.AcctgTrans", {
                        acctgTransId: txId,
                    }),
                ),
            )
            return {
                before,
                after,
                operations,
                count: lib()
                    .find("mantle.ledger.transaction.PostingOperation")
                    .count(),
                out,
            }
        },
        then({ before, after, operations, count, out }) {
            before == after
            operations == count
            out.valid == true
        },
    },
)
feature("soft locks refuse posting and named expiring exceptions permit it", {
    when() {
        const lock = native("CloseServices.store#Lock", {
            organizationPartyId: org,
            lockScope: "all",
            lockThroughDate: lib().todayOf(org),
            changeReason: "Month review",
        })
        const blocked = native("JournalServices.preview#Entry", {
            acctgTransId: txId,
        })
        native("CloseServices.grant#Exception", {
            organizationPartyId: org,
            accountingLockId: lock.accountingLockId,
            userId: ec.user.userId,
            thruDate: new Date(
                Number(ec.user.nowTimestamp) + 600000,
            ).toISOString(),
            changeReason: "Reviewed correction",
        })
        preview = native("JournalServices.preview#Entry", {
            acctgTransId: txId,
        })
        return { blocked, preview }
    },
    then({ blocked, preview }) {
        blocked.valid == false
        blocked.findings.some((f) => f.code == "SOFT_LOCK")
        preview.valid == true
    },
})
feature(
    "reviewed posting is idempotent and changed operation requests are refused",
    {
        when() {
            const params = Object.assign({}, preview, {
                acctgTransId: txId,
                operationKey: "native-control-post",
                changeReason: "Reviewed entry",
            })
            const first = native("JournalServices.post#Entry", params)
            const again = native("JournalServices.post#Entry", params)
            const receipt = lib().one("moqui.service.OperationReceipt", {operationKey: "@posting:" + params.operationKey})
            return { first, again, receipt: receipt.getMap() }
        },
        then({ first, again, receipt }) {
            receipt.resultRecordId == txId && receipt.completedDate != null && receipt.expireDate == null
            first.acctgTransId == txId
            again.alreadyPosted == true
        },
    },
)
feature(
    "posted lines are immutable and a dated reversal retains the original; its retry answers the first, a changed one is refused",
    {
        when() {
            const refused = rejected("JournalServices.store#DraftLine", {
                acctgTransId: txId,
                glAccountId: cash,
                debitCreditFlag: "D",
                amount: 2,
            })
            const reverse = {
                acctgTransId: txId,
                reversalDate: new Date(
                    Number(ec.user.nowTimestamp) + 86400000,
                ).toISOString(),
                operationKey: "native-control-reversal",
                changeReason: "Reverse reviewed journal",
            }
            const reversal = native("JournalServices.reverse#Entry", reverse)
            // the reversal claims its receipt (M6): a retry answers the first, another request under the key is refused
            const again = native("JournalServices.reverse#Entry", reverse)
            const changed = rejected("JournalServices.reverse#Entry", {
                ...reverse,
                changeReason: "Another reason",
            })
            const receipt = lib().one("moqui.service.OperationReceipt", {
                operationKey: "@posting:native-control-reversal",
            })
            const original = lib().one("mantle.ledger.transaction.AcctgTrans", {
                acctgTransId: txId,
            })
            return { refused, reversal, again, changed, receipt, original }
        },
        then({ refused, reversal, again, changed, receipt, original }) {
            refused.length > 0
            original.isPosted == "Y"
            original.reversedByAcctgTransId == reversal.acctgTransId
            again.alreadyPosted == true
            again.acctgTransId == reversal.acctgTransId
            changed.includes("OPERATION_KEY_CONFLICT")
            receipt.completedDate != null
            receipt.resultRecordId == reversal.acctgTransId
        },
    },
)
feature("changed operation requests and stale previews are refused", {
    when() {
        const changed = rejected(
            "JournalServices.post#Entry",
            Object.assign({}, preview, {
                acctgTransId: txId,
                operationKey: "native-control-post",
                changeReason: "Changed request",
            }),
        )
        const draft = native("JournalServices.store#DraftEntry", {
            organizationPartyId: org,
            description: "Stale preview test",
        }).acctgTransId
        native("JournalServices.store#DraftLine", {
            acctgTransId: draft,
            glAccountId: cash,
            debitCreditFlag: "D",
            amount: 5,
        })
        native("JournalServices.store#DraftLine", {
            acctgTransId: draft,
            glAccountId: expense,
            debitCreditFlag: "C",
            amount: 5,
        })
        const before = native("JournalServices.preview#Entry", {
            acctgTransId: draft,
        })
        const header = lib().one("mantle.ledger.transaction.AcctgTrans", {
            acctgTransId: draft,
        })
        native("JournalServices.store#DraftEntry", {
            organizationPartyId: org,
            acctgTransId: draft,
            lastUpdatedStamp: header.lastUpdatedStamp,
            description: "Changed after review",
        })
        staleFixture = {
            acctgTransId: draft,
            previewId: before.previewId,
            inputHash: before.inputHash,
            operationKey: "native-stale-post",
            changeReason: "Stale request",
        }
        const stale = native("JournalServices.get#Preview", {acctgTransId: draft, previewId: before.previewId})
        const expiry = native("JournalServices.preview#Entry", {acctgTransId: draft})
        lib().call("update#mantle.ledger.transaction.JournalPreview", {
            journalPreviewId: expiry.previewId,
            expireDate: new Date(Number(ec.user.nowTimestamp) - 1000).toISOString(),
        })
        const expired = native("JournalServices.get#Preview", {acctgTransId: draft, previewId: expiry.previewId})
        return { changed, draft, stale, expired }
    },
    then({ changed, draft, stale, expired }) {
        changed.length > 0
        stale.valid == false && stale.findings.some(row => row.code == "PREVIEW_CHANGED")
        expired.valid == false && expired.findings.some(row => row.code == "PREVIEW_EXPIRED")
        lib().one("mantle.ledger.transaction.AcctgTrans", {
            acctgTransId: draft,
        }).isPosted != "Y"
    },
})
feature(
    "a mixed batch finds two balanced entries sharing accounts and one unbalanced entry",
    {
        when() {
            const journal = native("JournalServices.store#Batch", {
                organizationPartyId: org,
                glJournalName: "Mixed native batch",
            }).glJournalId
            const ids = []
            for (const credit of [10, 10, 9]) {
                const id = native("JournalServices.store#DraftEntry", {
                    organizationPartyId: org,
                    glJournalId: journal,
                    description: "Batch item",
                }).acctgTransId
                native("JournalServices.store#DraftLine", {
                    acctgTransId: id,
                    glAccountId: cash,
                    debitCreditFlag: "D",
                    amount: 10,
                })
                native("JournalServices.store#DraftLine", {
                    acctgTransId: id,
                    glAccountId: expense,
                    debitCreditFlag: "C",
                    amount: credit,
                })
                ids.push(id)
            }
            // The soft lock applies to all entries; grant this actor a scope-wide, expiring exception.
            const lock = lib().rows("mantle.ledger.config.AccountingLock", {
                organizationPartyId: org,
            })[0]
            native("CloseServices.grant#Exception", {
                organizationPartyId: org,
                accountingLockId: lock.accountingLockId,
                userId: ec.user.userId,
                thruDate: new Date(
                    Number(ec.user.nowTimestamp) + 600000,
                ).toISOString(),
                changeReason: "Batch review",
            })
            const review = native("JournalServices.validate#Batch", {
                organizationPartyId: org,
                glJournalId: journal,
            })
            batchFixture = { journal, ids, review }
            return { journal, ids, review }
        },
        then({ review }) {
            review.results.map(r => r.valid) == [true, true, false]
        },
    },
)
feature(
    "native configuration writers require explicit permissions without the app",
    {
        when() {
            for (const [suffix, permissions] of [
                ["READ", ["ACCOUNTING_VIEW"]],
                ["GL", ["ACCOUNTING_VIEW", "ACCOUNTING_GL_POST"]],
                ["AR_EDIT", ["RECEIVABLE_EDIT"]],
                ["AR_VIEW", ["RECEIVABLE_VIEW"]],
            ]) {
                const id = "FIN_NATIVE_" + suffix
                lib().call("create#moqui.security.UserGroup", {
                    userGroupId: id,
                    description: "Native finance test " + suffix,
                })
                for (const permission of permissions)
                    lib().call("create#moqui.security.UserGroupPermission", {
                        userGroupId: id,
                        userPermissionId: permission,
                        fromDate: 0,
                    })
                lib().call("create#mantle.party.Party", {
                    partyId: id,
                    partyTypeEnumId: "PtyPerson",
                })
                lib().call("create#moqui.security.UserAccount", {
                    userId: id,
                    username: id,
                    partyId: id,
                    currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
                    passwordHashType: "SHA",
                })
                lib().call("create#moqui.security.UserGroupMember", {
                    userId: id,
                    userGroupId: id,
                    fromDate: 0,
                })
                lib().call("create#mantle.party.PartyRelationship", {
                    partyRelationshipId: id,
                    fromPartyId: id,
                    toPartyId: org,
                    relationshipTypeEnumId: "PrtAgent",
                    fromDate: 0,
                })
            }
            return { complete: true }
        },
        then({ complete }) {
            complete == true
        },
    },
)
feature("native permission checks survive disabled artifact authorization", {
    when() {
        login("FIN_NATIVE_READ")
        const a = native("AccountingServices.get#Access")
        const refused = rejected("JournalServices.store#DraftEntry", {
            organizationPartyId: org,
        })
        const settings = rejected("SetupServices.store#Preferences", {
            organizationPartyId: org,
            settings: { invoiceIdPrefix: "BAD" },
            changeReason: "Denied",
        })
        login("john.doe")
        return { a, refused, settings }
    },
    then({ a, refused, settings }) {
        a.capabilities.reportRead == true
        a.capabilities.glPost == false
        refused.length > 0
        settings.length > 0
    },
})
feature("an edit permission alone opens no finance reads; a view permission reads its kind only", {
    when() {
        const reach = (user) => {
            login(user)
            const capabilities = lib().capabilities()
            const invoices = rejected("AccountingServices.find#Records", {
                kind: "invoices",
                organizationPartyId: org,
            })
            const journals = rejected("AccountingServices.find#Records", {
                kind: "journals",
                organizationPartyId: org,
            })
            login("john.doe")
            return { read: capabilities.read, invoices, journals }
        }
        return { edit: reach("FIN_NATIVE_AR_EDIT"), view: reach("FIN_NATIVE_AR_VIEW") }
    },
    then({ edit, view }) {
        edit.read == false
        edit.invoices.includes("Accounting access is required")
        view.read == true
        view.invoices == ""
        view.journals.includes("Accounting record is not available")
    },
})
feature("a hard lock cannot be relaxed or excepted", {
    when() {
        const lock = native("CloseServices.store#Lock", {
            organizationPartyId: org,
            lockScope: "sales",
            lockThroughDate: "2000-01-01",
            isHard: "Y",
            changeReason: "Hard accounting boundary",
        })
        hardFixture = lock.accountingLockId
        return { lock }
    },
    then({ lock }) {
        lock.accountingLockId != null
    },
})
feature("settings save terms and dated rates and preserve source metadata", {
    when() {
        const term = native("SetupServices.store#SettlementTerm", {
            organizationPartyId: org,
            description: "Native net 37",
            termValue: 37,
            termValueUomId: "TF_day",
            changeReason: "Due term test",
        })
        const rate = native("CurrencyServices.store#Rate", {
            organizationPartyId: org,
            uomId: "USD",
            toUomId: "EUR",
            fromDate: "2026-01-01T00:00:00Z",
            conversionFactor: "0.91",
            rateSource: "Native test",
            changeReason: "Rate test",
        })
        const result = lib().one("moqui.basic.UomConversion", {
            uomConversionId: rate.uomConversionId,
        })
        return { term, result }
    },
    then({ term, result }) {
        term.settlementTermId != null
        result.rateSource == "Native test"
        toDecimal(result.conversionFactor).eq("0.91")
    },
})
feature("currency CSV continues after an independent invalid row", {
    when() {
        const result = native("CurrencyServices.import#Rates", {
            organizationPartyId: org,
            changeReason: "CSV rate test",
            csvText: [
                "uomId,toUomId,fromDate,conversionFactor,rateSource",
                "USD,EUR,2026-02-01T00:00:00Z,0.92,CSV",
                "USD,EUR,2026-03-01T00:00:00Z,-1,CSV",
                "USD,EUR,2026-04-01T00:00:00Z,0.93,CSV",
                "",
            ].join("\n"),
        })
        return { result }
    },
    then({ result }) {
        result.results.map((r) => r.success) == [true, false, true]
        result.complete == false
    },
})

feature(
    "a stale preview cannot post, and a mixed batch commits only independent successes",
    {
        when() {
            const stale = rejected("JournalServices.post#Entry", staleFixture)
            const currentReview = native("JournalServices.validate#Batch", {
                organizationPartyId: org,
                glJournalId: batchFixture.journal,
            })
            const result = native("JournalServices.post#Batch", {
                organizationPartyId: org,
                glJournalId: batchFixture.journal,
                previewId: currentReview.previewId,
                operationKey: "native-mixed-batch",
                changeReason: "Reviewed batch",
            })
            const states = batchFixture.ids.map(
                (id) =>
                    lib().one("mantle.ledger.transaction.AcctgTrans", {
                        acctgTransId: id,
                    }).isPosted,
            )
            return { stale, result, states }
        },
        then({ stale, result, states }) {
            stale.length > 0
            result.results.map((r) => r.success) == [true, true, false]
            states == ["Y", "Y", "N"]
            result.complete == false
        },
    },
)
feature("a hard lock rejects an exception and refuses backward movement", {
    when() {
        const lock = lib().one("mantle.ledger.config.AccountingLock", {
            accountingLockId: hardFixture,
        })
        const exception = rejected("CloseServices.grant#Exception", {
            organizationPartyId: org,
            accountingLockId: hardFixture,
            userId: ec.user.userId,
            thruDate: new Date(
                Number(ec.user.nowTimestamp) + 600000,
            ).toISOString(),
            changeReason: "Forbidden exception",
        })
        const backwards = rejected("CloseServices.store#Lock", {
            organizationPartyId: org,
            accountingLockId: hardFixture,
            lastUpdatedStamp: lock.lastUpdatedStamp,
            lockScope: "sales",
            lockThroughDate: "1999-01-01",
            isHard: "Y",
            changeReason: "Forbidden relaxation",
        })
        return { exception, backwards }
    },
    then({ exception, backwards }) {
        exception.length > 0
        backwards.length > 0
    },
})
feature("concurrent retries post exactly one reviewed journal", {
    when() {
        const id = native("JournalServices.store#DraftEntry", {
            organizationPartyId: org,
            description: "Concurrent reviewed posting",
        }).acctgTransId
        for (const side of ["D", "C"])
            native("JournalServices.store#DraftLine", {
                acctgTransId: id,
                glAccountId: cash,
                debitCreditFlag: side,
                amount: 3,
            })
        const view = native("JournalServices.preview#Entry", {
            acctgTransId: id,
        })
        const parameters = {
            acctgTransId: id,
            organizationPartyId: org,
            previewId: view.previewId,
            inputHash: view.inputHash,
            operationKey: "native-concurrent-post",
            changeReason: "Concurrent retry",
        }
        const results = parallel(
            2,
            (thread, args) => {
                login("john.doe")
                ec.artifactExecution.disableAuthz()
                return call("mantle.ledger.JournalServices.post#Entry", args)
            },
            parameters,
            { transaction: false },
        )
        return {
            results,
            count: lib()
                .find("mantle.ledger.transaction.PostingOperation", {
                    operationKey: parameters.operationKey,
                })
                .count(),
        }
    },
    then({ results, count }) {
        results.length == 2
        results.filter((r) => r.alreadyPosted).length == 1
        count == 1
    },
})
feature("configured fiscal years generate anchored months and quarters", {
    when() {
        const id = "FIN_JULY_ORG"
        lib().call("create#mantle.party.Party", {
            partyId: id,
            partyTypeEnumId: "PtyOrganization",
        })
        lib().call("create#mantle.party.Organization", {
            partyId: id,
            organizationName: "July fiscal organization",
        })
        lib().call("create#mantle.party.PartyRole", {
            partyId: id,
            roleTypeId: "OrgInternal",
        })
        lib().call("create#mantle.ledger.config.PartyAcctgPreference", {
            organizationPartyId: id,
            baseCurrencyUomId: "USD",
            fiscalYearStartMonth: 7,
            fiscalYearStartDay: 1,
        })
        native("LedgerServices.check#NextFiscalTimePeriods", {
            organizationPartyId: id,
            basisDate: "2026-10-29",
        })
        const year = lib().rows("mantle.party.time.TimePeriod", {
            partyId: id,
            timePeriodTypeId: "FiscalYear",
        })
        const months = lib().rows("mantle.party.time.TimePeriod", {
            partyId: id,
            timePeriodTypeId: "FiscalMonth",
        })
        return { year, months }
    },
    then({ year, months }) {
        year.length == 2
        months.length == 24
        new Date(lib().ms(year[0].fromDate)).getUTCMonth() == 6
    },
})
feature(
    "journal attachments are native scoped files and readers cannot add them",
    {
        when() {
            const file = native("JournalContentServices.create#Content", {
                acctgTransId: txId,
                contentTypeEnumId: "AtctEvidence",
                description: "Native supporting evidence",
                contentFile: uploadedFile(
                    "evidence.txt",
                    "Journal supporting evidence",
                ),
            })
            const content = lib().one(
                "mantle.record.RecordContent",
                {
                    recordContentId: file.acctgTransContentId,
                },
            )
            login("FIN_NATIVE_READ")
            const blocked = rejected("JournalContentServices.create#Content", {
                acctgTransId: txId,
                description: "Forbidden attachment",
            })
            login("john.doe")
            return { content, blocked }
        },
        then({ content, blocked }) {
            content.contentLocation.includes("/journal/")
            blocked.length > 0
        },
    },
)
feature(
    "published template versions retain the original and instantiate independent drafts",
    {
        when() {
            const first = native("JournalServices.store#Template", {
                organizationPartyId: org,
                templateName: "Native allocation",
                amountUomId: "USD",
                acctgTransTypeEnumId: "AttInternal",
            }).acctgTransTemplateId
            for (const side of ["D", "C"])
                native("JournalServices.store#TemplateLine", {
                    organizationPartyId: org,
                    acctgTransTemplateId: first,
                    glAccountId: cash,
                    debitCreditFlag: side,
                    amount: 5,
                })
            native("JournalServices.publish#Template", {
                organizationPartyId: org,
                acctgTransTemplateId: first,
                lastUpdatedStamp: lib().one(
                    "mantle.ledger.transaction.AcctgTransTemplate",
                    { acctgTransTemplateId: first },
                ).lastUpdatedStamp,
            })
            const header = lib().one(
                "mantle.ledger.transaction.AcctgTransTemplate",
                {
                    acctgTransTemplateId: first,
                },
            )
            const draft = native("JournalServices.create#FromTemplate", {
                organizationPartyId: org,
                acctgTransTemplateId: first,
            }).acctgTransId
            const second = native("JournalServices.store#Template", {
                organizationPartyId: org,
                acctgTransTemplateId: first,
                lastUpdatedStamp: header.lastUpdatedStamp,
                templateName: "Native allocation v2",
            }).acctgTransTemplateId
            const original = lib().one(
                "mantle.ledger.transaction.AcctgTransTemplate",
                { acctgTransTemplateId: first },
            )
            const copy = lib().rows(
                "mantle.ledger.transaction.AcctgTransTemplateEntry",
                { acctgTransTemplateId: second },
            )
            const entry = lib().one("mantle.ledger.transaction.AcctgTrans", {
                acctgTransId: draft,
            })
            return { first, second, original, copy, entry }
        },
        then({ first, second, original, copy, entry }) {
            first != second
            original.isPublished == "Y"
            copy.length == 2
            entry.isPosted == "N"
            entry.acctgTransTemplateId == first
            entry.templateVersion == 1
        },
    },
)
function balanced(description, extra = {}) {
    const id = native(
        "JournalServices.store#DraftEntry",
        Object.assign({ organizationPartyId: org, description }, extra),
    ).acctgTransId
    for (const side of ["D", "C"])
        native("JournalServices.store#DraftLine", {
            acctgTransId: id,
            glAccountId: cash,
            debitCreditFlag: side,
            amount: 7,
        })
    return id
}
feature(
    "source scopes, transaction-specific exceptions and expiry cannot cross locks",
    {
        when() {
            const sales = balanced("Sales lock source"),
                purchase = balanced("Purchase lock source"),
                plain = balanced("All-only journal")
            for (const [id, fromPartyId, toPartyId] of [
                ["FIN_SALES", org, "ORG_ZIZI_CORP"],
                ["FIN_PURCHASE", "ORG_ZIZI_CORP", org],
            ])
                lib().call("create#mantle.account.invoice.Invoice", {
                    invoiceId: id,
                    invoiceTypeEnumId: "InvoiceSales",
                    statusId: "InvoiceInProcess",
                    fromPartyId,
                    toPartyId,
                    currencyUomId: "USD",
                })
            lib().call("update#mantle.ledger.transaction.AcctgTrans", {
                acctgTransId: sales,
                invoiceId: "FIN_SALES",
            })
            lib().call("update#mantle.ledger.transaction.AcctgTrans", {
                acctgTransId: purchase,
                invoiceId: "FIN_PURCHASE",
            })
            const lock = native("CloseServices.store#Lock", {
                organizationPartyId: org,
                lockScope: "sales",
                lockThroughDate: lib().todayOf(org),
                changeReason: "Sales source review",
            }).accountingLockId
            const before = native("JournalServices.preview#Entry", {
                acctgTransId: sales,
            })
            const other = native("JournalServices.preview#Entry", {
                acctgTransId: purchase,
            })
            const noSource = native("JournalServices.preview#Entry", {
                acctgTransId: plain,
            })
            const exception = native("CloseServices.grant#Exception", {
                organizationPartyId: org,
                accountingLockId: lock,
                userId: ec.user.userId,
                acctgTransId: sales,
                thruDate: new Date(
                    Number(ec.user.nowTimestamp) + 600000,
                ).toISOString(),
                changeReason: "Named sales correction",
            })
            const allowed = native("JournalServices.preview#Entry", {
                acctgTransId: sales,
            })
            lib().call("update#mantle.ledger.config.AccountingLockException", {
                accountingLockExceptionId: exception.accountingLockExceptionId,
                thruDate: new Date(
                    Number(ec.user.nowTimestamp) - 1000,
                ).toISOString(),
            })
            const expired = native("JournalServices.preview#Entry", {
                acctgTransId: sales,
            })
            const purchaseLock = native("CloseServices.store#Lock", {
                organizationPartyId: org,
                lockScope: "purchases",
                lockThroughDate: lib().todayOf(org),
                changeReason: "Purchase review",
            })
            const purchaseBlocked = native("JournalServices.preview#Entry", {
                acctgTransId: purchase,
            })
            const taxAccount = lib()
                .rows("mantle.ledger.account.GlAccountAndOrganization", {
                    organizationPartyId: org,
                    glAccountTypeEnumId: "GatTax",
                })
                .find((r) => r.disallowPosting !== "Y")
            const tax = balanced("Tax lock source")
            if (taxAccount)
                lib().call("update#mantle.ledger.transaction.AcctgTransEntry", {
                    acctgTransId: tax,
                    acctgTransEntrySeqId: lib().rows(
                        "mantle.ledger.transaction.AcctgTransEntry",
                        { acctgTransId: tax },
                    )[0].acctgTransEntrySeqId,
                    glAccountId: taxAccount.glAccountId,
                })
            else
                lib().call("update#mantle.ledger.transaction.AcctgTrans", {
                    acctgTransId: tax,
                    acctgTransTypeEnumId: "AttTaxDue",
                })
            native("CloseServices.store#Lock", {
                organizationPartyId: org,
                lockScope: "tax",
                lockThroughDate: lib().todayOf(org),
                changeReason: "Tax review",
            })
            const taxBlocked = native("JournalServices.preview#Entry", {
                acctgTransId: tax,
            })
            return {
                before,
                other,
                noSource,
                allowed,
                expired,
                purchaseBlocked,
                taxBlocked,
            }
        },
        then({
            before,
            other,
            noSource,
            allowed,
            expired,
            purchaseBlocked,
            taxBlocked,
        }) {
            before.valid == false
            other.valid == true
            noSource.valid == true
            allowed.valid == true
            expired.valid == false
            purchaseBlocked.findings.some((r) => r.code == "SOFT_LOCK")
            taxBlocked.findings.some((r) => r.code == "SOFT_LOCK")
        },
    },
)
feature(
    "required dimensions and supplied cross-organization dimensions are refused",
    {
        when() {
            const id = balanced("Required dimensions")
            lib().call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: org, settings: {requiredLedgerDimensionsEnabled: "Y"}, changeReason: "Spec switch"})
            lib().call("update#mantle.ledger.account.GlAccountOrganization", {
                organizationPartyId: org,
                glAccountId: cash,
                facilityRequired: "Y",
                costCenterRequired: "Y",
            })
            const missing = native("JournalServices.preview#Entry", {
                acctgTransId: id,
            })
            const outside = rejected("JournalServices.store#DraftLine", {
                acctgTransId: id,
                glAccountId: cash,
                debitCreditFlag: "D",
                amount: 7,
                costCenterId: "FIN_JULY_ORG",
            })
            lib().call("update#mantle.ledger.account.GlAccountOrganization", {
                organizationPartyId: org,
                glAccountId: cash,
                facilityRequired: "N",
                costCenterRequired: "N",
            })
            return { missing, outside }
        },
        then({ missing, outside }) {
            missing.findings.filter((r) => r.code == "DIMENSION_REQUIRED")
                .length == 4
            outside.includes("DIMENSION_SCOPE")
        },
    },
)
feature(
    "clone preview detects conflicts and rejects stale source configuration",
    {
        when() {
            const p = {
                organizationPartyId: "FIN_JULY_ORG",
                sourceOrganizationPartyId: org,
                mappingKinds: ["type"],
            }
            const view = native("SetupServices.clone#Preferences", p)
            lib().call("update#mantle.ledger.config.PartyAcctgPreference", {
                organizationPartyId: org,
                invoiceIdPrefix: "NATIVE-CHANGED-",
            })
            const refused = rejected(
                "SetupServices.clone#Preferences",
                Object.assign({}, p, {
                    apply: true,
                    inputHash: view.inputHash,
                    changeReason: "Stale clone",
                }),
            )
            // the page's revision (the preference's and the organization's dated switches', R42)
            const pref = native("SetupServices.get#Preferences", { organizationPartyId: org }).settings
            const currency = rejected("SetupServices.store#Preferences", {
                organizationPartyId: org,
                lastUpdatedStamp: pref.lastUpdatedStamp,
                settings: { baseCurrencyUomId: "EUR" },
                changeReason: "Forbidden migration",
            })
            return { view, refused, currency }
        },
        then({ view, refused, currency }) {
            view.conflicts.some((c) => c.kind == "preferences")
            refused.includes("preview again")
            currency.includes("migration")
        },
    },
)
feature(
    "mapping repair is validated and payment method responses omit secrets",
    {
        when() {
            const key = {
                organizationPartyId: org,
                glAccountTypeEnumId: "GatInventoryRevaluation",
            }
            const existing = lib().one(
                "mantle.ledger.config.GlAccountTypeDefault",
                key,
            )
            if (existing)
                lib().call(
                    "delete#mantle.ledger.config.GlAccountTypeDefault",
                    key,
                )
            native("SetupServices.store#PostingDefault", {
                organizationPartyId: org,
                mappingKind: "type",
                mapping: {
                    glAccountTypeEnumId: "GatInventoryRevaluation",
                    glAccountId: cash,
                },
                changeReason: "Repair revaluation mapping",
            })
            const found = native(
                "LedgerServices.get#DefaultGlAccountByType",
                key,
            )
            const bad = rejected("SetupServices.store#PostingDefault", {
                organizationPartyId: org,
                mappingKind: "assignment",
                mapping: { glAccountId: "NO_FIN_ACCOUNT" },
                changeReason: "Bad mapping",
            })
            // the party defaults are retired: no posting read them (plans/archive/Data-Model-Review.md R25, fault B2)
            const kinds = native("SetupServices.get#PostingDefaults", {
                organizationPartyId: org,
            }).mappingKindOptions
            const partyDefault = rejected("SetupServices.store#PostingDefault", {
                organizationPartyId: org,
                mappingKind: "account",
                mapping: { glAccountId: cash },
                changeReason: "Retired kind",
            })
            const id = lib().call(
                "create#mantle.account.method.PaymentMethod",
                {
                    ownerPartyId: org,
                    paymentMethodTypeEnumId: "PmtBankAccount",
                    description: "Masked native bank",
                },
            ).paymentMethodId
            lib().call("create#mantle.account.method.BankAccount", {
                paymentMethodId: id,
                accountNumber: "123456789123",
                routingNumber: "012345678",
            })
            const response = native("SetupServices.get#PaymentMethods", {
                organizationPartyId: org,
            })
            return { found, bad, kinds, partyDefault, response, id }
        },
        then({ found, bad, kinds, partyDefault, response, id }) {
            found.glAccountId == cash
            bad.length > 0
            kinds.length > 0 && !kinds.some((kind) => kind.key == "account")
            partyDefault.length > 0
            response.methods.find((m) => m.paymentMethodId == id)
                .maskedIdentifier == "•••• 9123"
            !JSON.stringify(response).includes("123456789123")
            !JSON.stringify(response).includes("routingNumber")
        },
    },
)
// Marble's Org Settings › Asset Types (MR-Upgrade §6.11 C): an asset mapping's receipt and issuance transaction types are its
// own fields, kept by store#PostingDefault, and one that is not an accounting transaction type is refused; a type with no
// mapping of the organization, so its inventory mapping stays as it is
feature(
    "an asset mapping keeps its receipt and issuance transaction types and refuses another kind of value or a second row of its type",
    {
        when() {
            const mapping = (receiptTransTypeEnumId) => ({
                organizationPartyId: org,
                mappingKind: "asset",
                mapping: {
                    assetTypeEnumId: "AstTpIntangible",
                    assetGlAccountId: cash,
                    receiptTransTypeEnumId,
                    issuanceTransTypeEnumId: "AttInventoryIssuance",
                },
                changeReason: "Asset transaction types",
            })
            native("SetupServices.store#PostingDefault", mapping("AttInventoryReceipt"))
            const stored = lib()
                .rows("mantle.ledger.config.AssetTypeGlAccount", {
                    organizationPartyId: org,
                    assetTypeEnumId: "AstTpIntangible",
                })
                .find((row) => row.receiptTransTypeEnumId)
            const invalid = rejected(
                "SetupServices.store#PostingDefault",
                mapping("GatInventoryRevaluation"),
            )
            // one row per asset type, class and asset (K2): a new one of the same is refused, not added beside it
            const second = rejected(
                "SetupServices.store#PostingDefault",
                mapping("AttInventoryReceipt"),
            )
            return { stored, invalid, second }
        },
        then({ stored, invalid, second }) {
            stored.receiptTransTypeEnumId == "AttInventoryReceipt"
            stored.issuanceTransTypeEnumId == "AttInventoryIssuance"
            invalid.includes("PREFERENCE_VALUE_INVALID")
            second.includes("MAPPING_EXISTS")
        },
    },
)
// The match tables have an id of their own (plans/archive/Data-Model-Review.md K2): store#PostingDefault finds a row by its dimensions,
// so a save edits the one row of a combination, and the chart template's copy and a clone make rows of their own ids
feature(
    "a match table keeps one row per combination, and a template copy and a clone give new ids",
    {
        when() {
            const target = "FIN_K2_ORG",
                ITEM = "mantle.ledger.config.ItemTypeGlAccount",
                VARIANCE = "mantle.ledger.config.VarianceReasonGlAccount"
            lib().call("create#mantle.party.Party", { partyId: target, partyTypeEnumId: "PtyOrganization" })
            lib().call("create#mantle.party.Organization", { partyId: target, organizationName: "K2 organization" })
            lib().call("create#mantle.party.PartyRole", { partyId: target, roleTypeId: "OrgInternal" })
            native("LedgerServices.init#PartyAccountingConfiguration", {
                sourcePartyId: "DefaultSettings",
                organizationPartyId: target,
                baseCurrencyUomId: "USD",
            })
            const ids = (entity, organizationPartyId) =>
                lib().rows(entity, { organizationPartyId }).map((row) => row.itemTypeGlAccountId || row.varianceReasonGlAccountId)
            const template = ids(ITEM, "DefaultSettings"),
                copied = ids(ITEM, target)
            const store = (glAccountId, lastUpdatedStamp) => ({
                organizationPartyId: org,
                mappingKind: "variance",
                mapping: { varianceReasonEnumId: "InVrLost", glAccountId },
                changeReason: "Lost stock account",
                lastUpdatedStamp,
            })
            const lost = () => lib().rows(VARIANCE, { organizationPartyId: org, varianceReasonEnumId: "InVrLost" })
            native("SetupServices.store#PostingDefault", store(cash))
            const first = lost()
            const stale = rejected("SetupServices.store#PostingDefault", store(expense))
            native("SetupServices.store#PostingDefault", store(expense, first[0].lastUpdatedStamp))
            const saved = lost()
            const p = { organizationPartyId: target, sourceOrganizationPartyId: org, mappingKinds: ["variance"] }
            const view = native("SetupServices.clone#Preferences", p)
            native(
                "SetupServices.clone#Preferences",
                Object.assign({}, p, { apply: true, inputHash: view.inputHash, changeReason: "K2 clone" }),
            )
            const cloned = lib().rows(VARIANCE, { organizationPartyId: target, varianceReasonEnumId: "InVrLost" })
            return { template, copied, first, stale, saved, cloned }
        },
        then({ template, copied, first, stale, saved, cloned }) {
            copied.length == template.length && copied.length > 0
            !copied.some((id) => template.includes(id))
            first.length == 1 && first[0].glAccountId == cash
            stale.includes("STALE_REVISION")
            saved.length == 1 && saved[0].varianceReasonGlAccountId == first[0].varianceReasonGlAccountId
            saved[0].glAccountId == expense
            cloned.length == 1 && cloned[0].glAccountId == expense
            cloned[0].varianceReasonGlAccountId != saved[0].varianceReasonGlAccountId
        },
    },
)
// The six match tables have one writer (LedgerConfigStore.js), which refuses a second row of a combination or, asked to keep,
// answers the one there is; a category mapping that would map a product of two categories differently is refused at save
feature("a match table's one writer keeps one row per combination, and a conflicting category mapping is refused at save", {
    when() {
        const configStore = ec.resource.script("component://mr-mantle/service/mantle/ledger/LedgerConfigStore.js")
        // each write in a transaction of its own, as a service runs it (the writer locks the organization)
        const store = {
            create: (entity, values, options) => {
                let out
                ec.transaction.runRequireNew(null, "Spec mapping", () => {
                    out = configStore.create(entity, values, options)
                })
                return out
            },
        }
        const VARIANCE = "mantle.ledger.config.VarianceReasonGlAccount"
        const values = { organizationPartyId: org, varianceReasonEnumId: "InVrDamaged", glAccountId: expense }
        const first = store.create(VARIANCE, values, { keep: true })
        const kept = store.create(VARIANCE, values, { keep: true })
        const second = (() => {
            try {
                store.create(VARIANCE, values)
                return ""
            } catch (error) {
                return String(error.message)
            }
        })()
        const count = lib().rows(VARIANCE, { organizationPartyId: org, varianceReasonEnumId: "InVrDamaged" }).length
        for (const productCategoryId of ["FIN_CAT_A", "FIN_CAT_B"]) {
            lib().call("create#mantle.product.category.ProductCategory", {
                productCategoryId,
                categoryName: productCategoryId,
                ownerPartyId: org,
            })
            lib().call("create#mantle.product.category.ProductCategoryMember", {
                productCategoryId,
                productId: "DEMO_1_1",
                fromDate: Number(ec.user.nowTimestamp) - 86400000,
            })
        }
        const category = (productCategoryId, glAccountId) => ({
            organizationPartyId: org,
            mappingKind: "category",
            mapping: { productCategoryId, glAccountTypeEnumId: "GatSales", glAccountId },
            changeReason: "Spec category account",
        })
        native("SetupServices.store#PostingDefault", category("FIN_CAT_A", cash))
        const conflict = rejected("SetupServices.store#PostingDefault", category("FIN_CAT_B", expense))
        const same = native("SetupServices.store#PostingDefault", category("FIN_CAT_B", cash))
        return { first, kept, second, count, conflict, same }
    },
    then({ first, kept, second, count, conflict, same }) {
        first.created == true && kept.created == false
        kept.varianceReasonGlAccountId == first.varianceReasonGlAccountId
        second.includes("MAPPING_EXISTS") && second.includes(first.varianceReasonGlAccountId)
        count == 1
        conflict.includes("CATEGORY_MAPPING_CONFLICT") && conflict.includes("DEMO_1_1")
        same.complete == true
    },
})
// A clone copies a maintenance expense row with its own dates (an ended one stays ended) and the clone's reason; only the dated
// switch rows (AccountingPolicy, DocumentPolicy) start at the clone
feature("a clone keeps the dates of the maintenance expense rows it copies", {
    when() {
        const target = "FIN_MCP_ORG",
            POLICY = "mantle.ledger.config.MaintenanceCostPolicy"
        lib().call("create#mantle.party.Party", { partyId: target, partyTypeEnumId: "PtyOrganization" })
        lib().call("create#mantle.party.Organization", { partyId: target, organizationName: "Maintenance clone organization" })
        lib().call("create#mantle.party.PartyRole", { partyId: target, roleTypeId: "OrgInternal" })
        native("LedgerServices.init#PartyAccountingConfiguration", {
            sourcePartyId: "DefaultSettings",
            organizationPartyId: target,
            baseCurrencyUomId: "USD",
        })
        const day = 86400000,
            now = Number(ec.user.nowTimestamp)
        for (const row of Array.from(lib().rows(POLICY, { organizationPartyId: org })))
            lib().call("delete#" + POLICY, { maintenanceCostPolicyId: row.maintenanceCostPolicyId })
        lib().call("create#" + POLICY, {
            organizationPartyId: org,
            glAccountId: expense,
            fromDate: now - 30 * day,
            thruDate: now - 10 * day,
            changeReason: "Old routing",
        })
        lib().call("create#" + POLICY, {
            organizationPartyId: org,
            glAccountId: expense,
            fromDate: now - 10 * day,
            changeReason: "Current routing",
        })
        const p = { organizationPartyId: target, sourceOrganizationPartyId: org, mappingKinds: ["maintenance"] }
        const view = native("SetupServices.clone#Preferences", p)
        native(
            "SetupServices.clone#Preferences",
            Object.assign({}, p, { apply: true, inputHash: view.inputHash, changeReason: "Maintenance clone" }),
        )
        const dates = (organizationPartyId) =>
            lib()
                .rows(POLICY, { organizationPartyId })
                .map((row) => [Number(row.fromDate), row.thruDate == null ? null : Number(row.thruDate)])
                .sort((a, b) => a[0] - b[0])
        return {
            source: dates(org),
            cloned: dates(target),
            reasons: lib().rows(POLICY, { organizationPartyId: target }).map((row) => row.changeReason),
        }
    },
    then({ source, cloned, reasons }) {
        source.length == 2
        JSON.stringify(cloned) == JSON.stringify(source)
        reasons.every((reason) => reason == "Maintenance clone")
    },
})
feature(
    "a closed fiscal parent refuses a reversal atomically despite a soft exception",
    {
        when() {
            const original = batchFixture.ids[0],
                before = lib()
                    .find("mantle.ledger.transaction.AcctgTrans")
                    .count()
            const periods = lib().rows("mantle.party.time.TimePeriod", {
                partyId: org,
                timePeriodTypeId: "FiscalYear",
            })
            // a period's thruDate is its last day, which is in it
            const today = lib().lib.todayOf(org),
                day = lib().lib.calendarDateText
            const year = periods.find(
                (p) => day(p.fromDate) <= today && day(p.thruDate) >= today,
            )
            lib().call("update#mantle.party.time.TimePeriod", {
                timePeriodId: year.timePeriodId,
                isClosed: "Y",
            })
            const refused = rejected("JournalServices.reverse#Entry", {
                acctgTransId: original,
                reversalDate: ec.user.nowTimestamp,
                operationKey: "native-closed-reversal",
                changeReason: "Refused closed parent",
            })
            const after = lib()
                    .find("mantle.ledger.transaction.AcctgTrans")
                    .count(),
                tx = lib().one("mantle.ledger.transaction.AcctgTrans", {
                    acctgTransId: original,
                })
            lib().call("update#mantle.party.time.TimePeriod", {
                timePeriodId: year.timePeriodId,
                isClosed: "N",
            })
            return { refused, before, after, tx }
        },
        then({ refused, before, after, tx }) {
            refused.includes("PERIOD_CLOSED")
            before == after
            !tx.reversedByAcctgTransId
        },
    },
)
feature("opt-in issuance adjustments preserve posted history and retry once", {
    when() {
        for (const type of ["GatInventory", "GatCogs"]) {
            const key = { organizationPartyId: org, glAccountTypeEnumId: type },
                old = lib().one(
                    "mantle.ledger.config.GlAccountTypeDefault",
                    key,
                )
            native("SetupServices.store#PostingDefault", {
                organizationPartyId: org,
                mappingKind: "type",
                mapping: Object.assign({}, key, {
                    glAccountId: type === "GatInventory" ? cash : expense,
                }),
                lastUpdatedStamp: old?.lastUpdatedStamp,
                changeReason: "Issuance test mapping",
            })
        }
        for (const row of lib().rows(
            "mantle.ledger.account.GlAccountOrganization",
            { organizationPartyId: org },
        ))
            lib().call("update#mantle.ledger.account.GlAccountOrganization", {
                organizationPartyId: org,
                glAccountId: row.glAccountId,
                fromDate: 0,
            })
        for (const glAccountId of ["141000000", "512000000"]) {
            const row = lib().one(
                "mantle.ledger.account.GlAccountOrganization",
                {
                    organizationPartyId: org,
                    glAccountId,
                },
            )
            native("AccountServices.store#Assignment", {
                organizationPartyId: org,
                glAccountId,
                lastUpdatedStamp: row?.lastUpdatedStamp,
                fromDate: 0,
                changeReason: "Historical issuance account fixture",
            })
        }
        const assetId = "FIN_DELTA_ASSET",
            assetIssuanceId = "FIN_DELTA_ISSUE",
            yesterday = new Date(
                Number(ec.user.nowTimestamp) - 86400000,
            ).toISOString()
        // on January 1 that is a day of the year before the first one of the organization
        native("LedgerServices.check#NextFiscalTimePeriods", {
            organizationPartyId: org,
            basisDate: lib().bookDay(null, yesterday, org),
        })
        lib().call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {organizationPartyId: org, settings: {forwardIssuanceRepostEnabled: "Y"}, changeReason: "Spec switch"})
        lib().call("create#mantle.product.asset.Asset", {
            assetId,
            ownerPartyId: org,
            assetTypeEnumId: "AstTpInventory",
            productId: "DEMO_1_1",
            acquireCost: 10,
            acquireCostUomId: "USD",
        })
        lib().call("create#mantle.product.issuance.AssetIssuance", {
            assetIssuanceId,
            assetId,
            quantity: 1,
            issuedDate: yesterday,
        })
        native("AssetAutoPostServices.post#AssetIssuance", { assetIssuanceId })
        const first = lib().rows("mantle.ledger.transaction.AcctgTrans", {
            assetIssuanceId,
            isPosted: "Y",
        })
        if (!first.length)
            throw new Error(
                "Issuance fixture did not post: " +
                    JSON.stringify(
                        lib()
                            .rows("mantle.ledger.transaction.AcctgTrans", {
                                assetIssuanceId,
                            })
                            .map(lib().map),
                    ) +
                    " source=" +
                    JSON.stringify(
                        lib().map(
                            lib().one("mantle.product.issuance.AssetIssuance", {
                                assetIssuanceId,
                            }),
                        ),
                    ),
            )
        native("CloseServices.store#Lock", {
            organizationPartyId: org,
            lockScope: "all",
            lockThroughDate: lib().bookDay(null, new Date(Number(ec.user.nowTimestamp) - 86400000), org),
            isHard: "Y",
            changeReason: "Protect issuance history",
        })
        lib().call("update#mantle.product.issuance.AssetIssuance", {
            assetIssuanceId,
            quantity: 2,
        })
        native("AssetAutoPostServices.repost#AssetIssuance", {
            assetIssuanceId,
        })
        native("AssetAutoPostServices.repost#AssetIssuance", {
            assetIssuanceId,
        })
        const all = lib().rows("mantle.ledger.transaction.AcctgTrans", {
            assetIssuanceId,
            isPosted: "Y",
        })
        return { first, all }
    },
    then({ first, all }) {
        first.length == 1
        all.length == 2
        all.some(
            (r) =>
                r.acctgTransId == first[0].acctgTransId &&
                lib().ms(r.transactionDate) ==
                    lib().ms(first[0].transactionDate),
        )
    },
})
feature(
    "an operational lock failure retains an unposted error journal and never reports success",
    {
        when() {
            const assetIssuanceId = "FIN_BLOCKED_ISSUE"
            lib().call("create#mantle.product.issuance.AssetIssuance", {
                assetIssuanceId,
                assetId: "FIN_DELTA_ASSET",
                quantity: 1,
                issuedDate: new Date(
                    Number(ec.user.nowTimestamp) - 86400000,
                ).toISOString(),
            })
            native("AssetAutoPostServices.post#AssetIssuance", {
                assetIssuanceId,
            })
            const tx = lib().rows("mantle.ledger.transaction.AcctgTrans", {
                assetIssuanceId,
            })[0]
            const source = lib().one("mantle.product.issuance.AssetIssuance", {
                assetIssuanceId,
            })
            return { tx, source }
        },
        then({ tx, source }) {
            tx.isPosted == "N"
            tx.postingFailureCode == "HARD_LOCK"
            tx.glJournalId == lib().preference(org).errorGlJournalId
            source.acctgTransResultEnumId == "AtrPostingFailed"
        },
    },
)
feature(
    "an adopted financial post with missing mappings is refused atomically",
    {
        when() {
            const invoiceId = "FIN_UNMAPPED_INVOICE",
                itemTypeEnumId = "FIN_UNMAPPED_ITEM"
            lib().call("create#moqui.basic.Enumeration", {
                enumId: itemTypeEnumId,
                enumTypeId: "ItemType",
                description: "Unmapped finance test item",
            })
            lib().call("create#mantle.account.invoice.Invoice", {
                invoiceId,
                invoiceTypeEnumId: "InvoiceSales",
                statusId: "InvoiceFinalized",
                fromPartyId: org,
                toPartyId: "ORG_ACME",
                currencyUomId: "USD",
                invoiceDate: ec.user.nowTimestamp,
            })
            lib().call("create#mantle.account.invoice.InvoiceItem", {
                invoiceId,
                invoiceItemSeqId: "01",
                itemTypeEnumId,
                amount: 7,
                quantity: 1,
            })
            const refused = rejected("InvoiceAutoPostServices.post#Invoice", {
                invoiceId,
            })
            const rows = lib().rows("mantle.ledger.transaction.AcctgTrans", {
                invoiceId,
            })
            lib().call("update#mantle.account.invoice.Invoice", {
                invoiceId,
                lastUpdatedStamp: ec.entity.fastFindOne("mantle.account.invoice.Invoice", false, false, invoiceId).lastUpdatedStamp,
                statusId: "InvoiceInProcess",
            })
            return { refused, rows }
        },
        then({ refused, rows }) {
            refused.includes("MAPPING_MISSING")
            rows.length == 0
        },
    },
)
feature(
    "payment methods can bind only an active organization-approved gateway",
    {
        when() {
            lib().call(
                "create#mantle.account.method.PaymentGatewayOrganization",
                {
                    organizationPartyId: org,
                    paymentGatewayConfigId: "TEST_APPROVE",
                    fromDate: 0,
                    disabled: "N",
                },
            )
            const saved = native("SetupServices.store#PaymentMethod", {
                organizationPartyId: org,
                description: "Approved organization gateway",
                paymentGatewayConfigId: "TEST_APPROVE",
                changeReason: "Permitted gateway test",
            })
            const denied = rejected("SetupServices.store#PaymentMethod", {
                organizationPartyId: org,
                description: "Unapproved gateway",
                paymentGatewayConfigId: "TEST_DECLINE",
                changeReason: "Refused binding",
            })
            const response = native("SetupServices.get#PaymentMethods", {
                organizationPartyId: org,
            })
            return { saved, denied, response }
        },
        then({ saved, denied, response }) {
            saved.complete == true
            denied.includes("permitted")
            response.gateways.map((row) => row.paymentGatewayConfigId) ==
                ["TEST_APPROVE"]
            !JSON.stringify(response).includes("authorizeServiceName")
        },
    },
)
feature(
    "the missing-mapping queue identifies and clears an invoice item default",
    {
        when() {
            const itemTypeEnumId = "FIN_SETUP_ITEM"
            lib().call("create#moqui.basic.Enumeration", {
                enumId: itemTypeEnumId,
                enumTypeId: "ItemType",
                description: "Native setup repair item",
            })
            const before = native("SetupServices.get#PostingDefaults", {
                organizationPartyId: org,
            })
            native("SetupServices.store#PostingDefault", {
                organizationPartyId: org,
                mappingKind: "item",
                mapping: { itemTypeEnumId, direction: "O", glAccountId: cash },
                changeReason: "Repair missing item default",
            })
            const after = native("SetupServices.get#PostingDefaults", {
                organizationPartyId: org,
            })
            return { before, after, itemTypeEnumId }
        },
        then({ before, after, itemTypeEnumId }) {
            before.missingMappings.some(
                (row) =>
                    row.mappingKind == "item" &&
                    row.itemTypeEnumId == itemTypeEnumId &&
                    row.direction == "O",
            )
            !after.missingMappings.some(
                (row) =>
                    row.mappingKind == "item" &&
                    row.itemTypeEnumId == itemTypeEnumId &&
                    row.direction == "O",
            )
        },
    },
)

feature(
    "new journal and template writers round amounts to the selected currency",
    {
        when() {
            const amounts = []
            for (const [currency, value] of [
                ["USD", "12.346"],
                ["JPY", "12.6"],
            ]) {
                const draft = native("JournalServices.store#DraftEntry", {
                    organizationPartyId: org,
                    amountUomId: currency,
                    description: "Currency rounding",
                })
                native("JournalServices.store#DraftLine", {
                    acctgTransId: draft.acctgTransId,
                    glAccountId: cash,
                    debitCreditFlag: "D",
                    amount: value,
                })
                amounts.push(
                    String(
                        lib().rows(
                            "mantle.ledger.transaction.AcctgTransEntry",
                            {
                                acctgTransId: draft.acctgTransId,
                            },
                        )[0].amount,
                    ),
                )
            }
            const template = native("JournalServices.store#Template", {
                organizationPartyId: org,
                amountUomId: "JPY",
                templateName: "Rounded yen",
            })
            native("JournalServices.store#TemplateLines", {
                organizationPartyId: org,
                acctgTransTemplateId: template.acctgTransTemplateId,
                lastUpdatedStamp: lib().one(
                    "mantle.ledger.transaction.AcctgTransTemplate",
                    { acctgTransTemplateId: template.acctgTransTemplateId },
                ).lastUpdatedStamp,
                lines: [
                    { glAccountId: cash, debitCreditFlag: "D", amount: "12.6" },
                    {
                        glAccountId: expense,
                        debitCreditFlag: "C",
                        amount: "12.6",
                    },
                ],
            })
            const lines = lib().rows(
                "mantle.ledger.transaction.AcctgTransTemplateEntry",
                { acctgTransTemplateId: template.acctgTransTemplateId },
            )
            return { amounts, lines }
        },
        then({ amounts, lines }) {
            toDecimal(amounts[0]).eq("12.35")
            toDecimal(amounts[1]).eq("13")
            lines.every((line) => line.amount.eq("13"))
        },
    },
)
feature("record reads give screens date text and the audit of header and lines", {
    when() {
        const read = native("AccountingServices.get#Record", {
            kind: "journals",
            recordId: txId,
            organizationPartyId: org,
        })
        return { read, expected: lib().display({ day: "2026-10-29", stampDate: ec.user.nowTimestamp }) }
    },
    then({ read, expected }) {
        read.record.lastUpdatedStampText.length >= 10
        read.lines.length == 2
        read.lines.every((line) => line.lastUpdatedStampText.length >= 10)
        read.auditRows.length > 0
        read.auditRows.every((row) => row.changedByName.length > 0 && row.changedDateText.length >= 10)
        read.auditRows.every((row) => row.lineText == "Entry" || row.lineText.startsWith("Line "))
        expected.dayText == undefined
        expected.stampDateText == ec.l10n.format(ec.user.nowTimestamp, "yyyy-MM-dd HH:mm").replace(/ 00:00$/, "")
    },
})
feature("chart accounts, assignments, classifications and periods are kept through the ledger services", {
    when() {
        const like = lib().one("mantle.ledger.account.GlAccount", { glAccountId: cash })
        // as the account form does, a change sends every field: one left out is cleared
        const fields = {
            organizationPartyId: org,
            accountCode: "199901",
            glAccountClassEnumId: like.glAccountClassEnumId,
            glAccountTypeEnumId: like.glAccountTypeEnumId,
        }
        const created = native("AccountServices.store#Account", {
            ...fields,
            accountName: "Native spec account",
            changeReason: "Spec account",
        }).glAccountId
        const stamp = () => lib().one("mantle.ledger.account.GlAccount", { glAccountId: created }).lastUpdatedStamp
        const renamed = native("AccountServices.store#Account", {
            ...fields,
            glAccountId: created,
            accountName: "Native spec account renamed",
            lastUpdatedStamp: stamp(),
            changeReason: "Spec rename",
        })
        const cycle = rejected("AccountServices.store#Account", {
            ...fields,
            glAccountId: created,
            accountName: "Native spec account renamed",
            parentGlAccountId: created,
            lastUpdatedStamp: stamp(),
            changeReason: "Spec cycle",
        })
        const badCode = rejected("AccountServices.store#Account", {
            organizationPartyId: org,
            accountCode: "19A",
            accountName: "Letters in code",
            changeReason: "Spec code",
        })
        // a new account with a code in use is refused by name, not left to the duplicate key (ACC-UI-034)
        const usedCode = rejected("AccountServices.store#Account", {
            ...fields,
            accountName: "Same code again",
            changeReason: "Spec duplicate",
        })
        const assignmentKey = { glAccountId: created, organizationPartyId: org }
        const assigned = native("AccountServices.store#Assignment", {
            organizationPartyId: org,
            glAccountId: created,
            facilityRequired: "N",
            costCenterRequired: "Y",
            lastUpdatedStamp: lib().one("mantle.ledger.account.GlAccountOrganization", assignmentKey).lastUpdatedStamp,
            changeReason: "Spec dimensions",
        })
        const backwards = rejected("AccountServices.store#Assignment", {
            organizationPartyId: org,
            glAccountId: created,
            fromDate: ec.user.nowTimestamp,
            thruDate: new Date(Number(ec.user.nowTimestamp) - 86400000),
            lastUpdatedStamp: lib().one("mantle.ledger.account.GlAccountOrganization", assignmentKey).lastUpdatedStamp,
            changeReason: "Spec backwards",
        })
        lib().call("create#mantle.ledger.account.GlAccountCategory", {
            glAccountCategoryId: "FIN_SPEC_CATEGORY",
            description: "Native spec category",
        })
        lib().call("create#moqui.basic.EnumerationType", {
            enumTypeId: "FinSpecGroupType",
            description: "Native spec report group type",
        })
        lib().call("create#moqui.basic.Enumeration", {
            enumId: "FIN_SPEC_GROUP_TYPE",
            enumTypeId: "FinSpecGroupType",
            description: "Native spec group type",
        })
        lib().call("create#mantle.ledger.account.GlAccountGroup", {
            glAccountGroupId: "FIN_SPEC_GROUP",
            groupTypeEnumId: "FIN_SPEC_GROUP_TYPE",
            description: "Native spec group",
        })
        const categoryStart = new Date(Number(ec.user.nowTimestamp) - 86400000)
        native("AccountServices.store#Classification", {
            organizationPartyId: org,
            glAccountId: created,
            glAccountCategoryId: "FIN_SPEC_CATEGORY",
            fromDate: categoryStart,
            changeReason: "Spec category",
        })
        native("AccountServices.store#Classification", {
            organizationPartyId: org,
            glAccountId: created,
            glAccountCategoryId: "FIN_SPEC_CATEGORY",
            changeReason: "Spec category again",
        })
        native("AccountServices.store#Classification", {
            organizationPartyId: org,
            glAccountId: created,
            glAccountGroupId: "FIN_SPEC_GROUP",
            changeReason: "Spec group",
        })
        const neither = rejected("AccountServices.store#Classification", {
            organizationPartyId: org,
            glAccountId: created,
            changeReason: "Spec neither",
        })
        const classes = native("AccountServices.get#Classifications", { organizationPartyId: org, glAccountId: created })
        const periods = native("AccountServices.ensure#Periods", { organizationPartyId: org })
        // nothing more to make, and a day long before the earliest period: none made, each with its reason (MNY-UI-006)
        const again = native("AccountServices.ensure#Periods", { organizationPartyId: org })
        const early = native("AccountServices.ensure#Periods", { organizationPartyId: org, basisDate: "2015-06-15" })
        const read = native("AccountingServices.get#Record", { kind: "accounts", recordId: created, organizationPartyId: org })
        return { created, renamed, cycle, badCode, usedCode, assigned, backwards, neither, classes, periods, again, early, read }
    },
    then({ created, renamed, cycle, badCode, usedCode, assigned, backwards, neither, classes, periods, again, early, read }) {
        usedCode.includes("ACCOUNT_CODE_IN_USE") && usedCode.includes("199901")
        renamed.glAccountId == created
        assigned.glAccountId == created
        cycle.includes("cycle")
        badCode.includes("digits-only")
        backwards.includes("end must follow start")
        neither.includes("Choose a category or group")
        classes.categoryRows.length == 2
        classes.categoryRows.every(row => !!row.glAccountCategoryMemberId)
        classes.categoryRows[0].glAccountCategoryMemberId != classes.categoryRows[1].glAccountCategoryMemberId
        classes.categoryRows.filter((row) => !row.thruDate).length == 1
        classes.groupRows.map((row) => row.glAccountGroupId) == ["FIN_SPEC_GROUP"]
        periods.complete == true
        again.createdCount == 0 && String(again.noneReason).includes("there already")
        early.createdCount == 0 && String(early.noneReason).includes("earliest period starts")
        read.record.accountName == "Native spec account renamed"
        read.record.costCenterRequired == "Y"
        read.record.assignmentOrganizationPartyId == org
    },
})
feature("currencies, rate imports and finance settings are read and kept through the ledger services", {
    when() {
        const currency = native("CurrencyServices.store#Currency", {
            organizationPartyId: org,
            uomId: "XQZ",
            description: "Native spec currency",
            fractionDigits: 3,
            changeReason: "Spec currency",
        })
        const precision = native("CurrencyServices.store#Currency", {
            organizationPartyId: org,
            uomId: "XQZ",
            description: "Native spec currency",
            fractionDigits: 2,
            lastUpdatedStamp: lib().one("moqui.basic.Uom", { uomId: "XQZ" }).lastUpdatedStamp,
            changeReason: "Spec precision",
        })
        const badCode = rejected("CurrencyServices.store#Currency", {
            organizationPartyId: org,
            uomId: "xq",
            description: "Lower case",
            fractionDigits: 2,
            changeReason: "Spec code",
        })
        const imported = native("CurrencyServices.import#Rates", {
            organizationPartyId: org,
            changeReason: "Spec import",
            csvText: "uomId,toUomId,fromDate,conversionFactor,rateSource\nXQZ,USD,2026-01-01,1.5,Spec\n",
        })
        const result = native("CurrencyServices.get#ImportResult", { organizationPartyId: org, importId: imported.importId })
        const preferences = native("SetupServices.get#Preferences", { organizationPartyId: org })
        const stored = native("SetupServices.store#Preferences", {
            organizationPartyId: org,
            settings: { invoiceIdPrefix: "NFC" },
            lastUpdatedStamp: preferences.settings.lastUpdatedStamp,
            changeReason: "Spec prefix",
        })
        // the prefix applies to the organization's next invoice, on the standard sequence; an enforced one is refused,
        // not kept unapplied (ACC-UI-035)
        const prefixed = lib().call("mantle.account.InvoiceServices.create#Invoice", {
            fromPartyId: org,
            toPartyId: "ORG_ACME",
            description: "Spec prefixed invoice",
        }).invoiceId
        const enforced = rejected("SetupServices.store#Preferences", {
            organizationPartyId: org,
            settings: { invoiceSequenceEnumId: "InvSqEnforced" },
            lastUpdatedStamp: stored.settings.lastUpdatedStamp,
            changeReason: "Spec sequence",
        })
        const badFlag = rejected("SetupServices.store#Preferences", {
            organizationPartyId: org,
            // a dated switch of AccountingPolicy is one of the flags (R42)
            settings: { returnSettlementRequired: "X" },
            lastUpdatedStamp: stored.settings.lastUpdatedStamp,
            changeReason: "Spec flag",
        })
        // the prefix cleared again, so the specs after this one number as before
        native("SetupServices.store#Preferences", {
            organizationPartyId: org,
            settings: { invoiceIdPrefix: "" },
            lastUpdatedStamp: native("SetupServices.get#Preferences", { organizationPartyId: org }).settings.lastUpdatedStamp,
            changeReason: "Spec prefix cleared",
        })
        const setup = native("SetupServices.get#Context", { organizationPartyId: org })
        const term = native("SetupServices.store#SettlementTerm", {
            organizationPartyId: org,
            description: "Native spec 45 days",
            termValue: 45,
            termValueUomId: "TF_day",
            changeReason: "Spec term",
        })
        return { currency, precision, badCode, imported, result, preferences, stored, prefixed, enforced, badFlag, setup, term }
    },
    then({ currency, precision, badCode, imported, result, preferences, stored, prefixed, enforced, badFlag, setup, term }) {
        prefixed.startsWith("NFC") && /^NFC\d+$/.test(prefixed)
        enforced.includes("SEQUENCE_UNAVAILABLE")
        currency.complete == true
        precision.complete == true
        lib().one("moqui.basic.Uom", { uomId: "XQZ" }).fractionDigits == 2
        badCode.includes("three-letter")
        result.importId == imported.importId
        result.complete == true
        result.results.length == 1
        preferences.organizationPartyId == org
        preferences.inherited == false
        preferences.settings.baseCurrencyUomId == "USD"
        stored.settings.invoiceIdPrefix == "NFC"
        stored.settings.returnSettlementRequired == "N"
        badFlag.includes("Enabled or Disabled")
        setup.currenciesCount > 0
        setup.currencies.length == Math.min(25, setup.currenciesCount)
        setup.currenciesPageMaxIndex == Math.ceil(setup.currenciesCount / 25) - 1
        setup.rates.some((row) => row.uomId == "XQZ" && row.rateSource == "Spec")
        !!term.settlementTermId
    },
})
feature("draft documents, journal previews, corrections and deletes go through the ledger services", {
    when() {
        lib().call("create#mantle.party.Party", { partyId: "FIN_CONTROL_CUSTOMER", partyTypeEnumId: "PtyOrganization" })
        lib().call("create#mantle.party.Organization", { partyId: "FIN_CONTROL_CUSTOMER", organizationName: "Spec customer" })
        const access = native("AccountingServices.get#Access")
        const invoiceId = native("AccountingServices.create#DraftDocument", {
            kind: "invoices",
            organizationPartyId: org,
            otherPartyId: "FIN_CONTROL_CUSTOMER",
            description: "Spec draft invoice",
        }).recordId
        const paymentId = native("AccountingServices.create#DraftDocument", {
            kind: "payments",
            organizationPartyId: org,
            otherPartyId: "FIN_CONTROL_CUSTOMER",
            amount: "10.005",
            description: "Spec proposed payment",
        }).recordId
        const unknownParty = rejected("AccountingServices.create#DraftDocument", {
            kind: "invoices",
            organizationPartyId: org,
            otherPartyId: "FIN_NO_SUCH_PARTY",
        })
        const read = (kind, recordId) => native("AccountingServices.get#Record", { kind, recordId, organizationPartyId: org })
        const invoice = read("invoices", invoiceId)
        const payment = read("payments", paymentId)

        const draftId = native("JournalServices.store#DraftEntry", { organizationPartyId: org, description: "Spec deletes" })
            .acctgTransId
        for (const side of ["D", "C"])
            native("JournalServices.store#DraftLine", {
                acctgTransId: draftId,
                glAccountId: side == "D" ? cash : expense,
                debitCreditFlag: side,
                amount: "7",
            })
        const reviewed = native("JournalServices.preview#Entry", { organizationPartyId: org, acctgTransId: draftId })
        const preview = native("JournalServices.get#Preview", {
            organizationPartyId: org,
            acctgTransId: draftId,
            previewId: reviewed.previewId,
        })
        const batch = native("JournalServices.validate#Batch", { organizationPartyId: org, acctgTransIds: [draftId] })
        const batchPreview = native("JournalServices.get#BatchPreview", { organizationPartyId: org, previewId: batch.previewId })
        const line = lib().rows("mantle.ledger.transaction.AcctgTransEntry", { acctgTransId: draftId })[0]
        native("JournalServices.delete#DraftLine", {
            organizationPartyId: org,
            acctgTransId: draftId,
            acctgTransEntrySeqId: line.acctgTransEntrySeqId,
            lastUpdatedStamp: line.lastUpdatedStamp,
        })
        const linesLeft = lib().rows("mantle.ledger.transaction.AcctgTransEntry", { acctgTransId: draftId }).length
        native("JournalServices.delete#DraftEntry", {
            organizationPartyId: org,
            acctgTransId: draftId,
            lastUpdatedStamp: lib().one("mantle.ledger.transaction.AcctgTrans", { acctgTransId: draftId }).lastUpdatedStamp,
        })
        const posted = lib().one("mantle.ledger.transaction.AcctgTrans", { acctgTransId: txId })
        const corrected = native("JournalServices.update#PostedMetadata", {
            organizationPartyId: org,
            acctgTransId: txId,
            description: "Guarded manual journal, corrected",
            lastUpdatedStamp: posted.lastUpdatedStamp,
            changeReason: "Spec description",
        })

        const templateId = native("JournalServices.store#Template", { organizationPartyId: org, templateName: "Spec deletes" })
            .acctgTransTemplateId
        native("JournalServices.store#TemplateLine", {
            organizationPartyId: org,
            acctgTransTemplateId: templateId,
            glAccountId: cash,
            debitCreditFlag: "D",
            amount: 3,
        })
        const templateLine = lib().rows("mantle.ledger.transaction.AcctgTransTemplateEntry", {
            acctgTransTemplateId: templateId,
        })[0]
        native("JournalServices.delete#TemplateLine", {
            organizationPartyId: org,
            acctgTransTemplateId: templateId,
            entrySeqId: templateLine.templateEntrySeqId,
            lastUpdatedStamp: templateLine.lastUpdatedStamp,
        })
        const templateLinesLeft = lib().rows("mantle.ledger.transaction.AcctgTransTemplateEntry", {
            acctgTransTemplateId: templateId,
        }).length
        return {
            access,
            invoice,
            payment,
            unknownParty,
            preview,
            batchPreview,
            linesLeft,
            draftId,
            corrected,
            templateLinesLeft,
        }
    },
    then({ access, invoice, payment, unknownParty, preview, batchPreview, linesLeft, draftId, corrected, templateLinesLeft }) {
        access.capabilities.read == true
        access.organizationPartyIds.includes(org)
        invoice.record.statusId == "InvoiceInProcess"
        invoice.record.toPartyId == "FIN_CONTROL_CUSTOMER"
        invoice.record.counterpartyName == "Spec customer"
        payment.record.statusId == "PmntProposed"
        payment.record.documentAmount.eq("10.01")
        unknownParty.includes("counterparty")
        preview.valid == true
        preview.debitTotal.eq("7")
        batchPreview.results.map((row) => row.acctgTransId) == [draftId]
        linesLeft == 1
        lib().one("mantle.ledger.transaction.AcctgTrans", { acctgTransId: draftId }) == null
        corrected.acctgTransId == txId
        lib().one("mantle.ledger.transaction.AcctgTrans", { acctgTransId: txId }).description ==
            "Guarded manual journal, corrected"
        templateLinesLeft == 0
    },
})
// SEC-BOS-122: a posting lock holds with the organization's posting guard off: post#AcctgTrans of a locked date is refused, the
// same transaction posts once the lock is gone, and unpost#AcctgTrans of it is refused once a lock covers its date again
feature("a posting lock holds while the posting guard is off", {
    when() {
        const off = "FIN_CONTROL_OFF_ORG"
        lib().call("create#mantle.party.Party", {partyId: off, partyTypeEnumId: "PtyOrganization"})
        lib().call("create#mantle.party.Organization", {partyId: off, organizationName: "Guard off organization"})
        lib().call("create#mantle.party.PartyRole", {partyId: off, roleTypeId: "OrgInternal"})
        native("LedgerServices.init#PartyAccountingConfiguration", {
            sourcePartyId: "DefaultSettings",
            organizationPartyId: off,
            baseCurrencyUomId: "USD",
        })
        const guard = lib().accountingPolicy(off).postingGuardEnabled
        const accounts = lib()
            .rows("mantle.ledger.account.GlAccountAndOrganization", {organizationPartyId: off})
            .filter((r) => r.disallowPosting !== "Y")
        const tx = lib().call("create#mantle.ledger.transaction.AcctgTrans", {
            organizationPartyId: off,
            acctgTransTypeEnumId: "AttInternal",
            transactionDate: ec.user.nowTimestamp,
            amountUomId: "USD",
            isPosted: "N",
        }).acctgTransId
        for (const [seq, glAccountId, debitCreditFlag] of [["01", accounts[0].glAccountId, "D"], ["02", accounts[1].glAccountId, "C"]])
            lib().call("create#mantle.ledger.transaction.AcctgTransEntry", {acctgTransId: tx, acctgTransEntrySeqId: seq, glAccountId, debitCreditFlag, amount: "40"})
        const lock = native("CloseServices.store#Lock", {
            organizationPartyId: off,
            lockScope: "all",
            lockThroughDate: lib().todayOf(off),
            changeReason: "Year end",
        })
        const refused = rejected("LedgerServices.post#AcctgTrans", {acctgTransId: tx})
        const posted = () => lib().one("mantle.ledger.transaction.AcctgTrans", {acctgTransId: tx}).isPosted
        const after = posted()
        lib().call("delete#mantle.ledger.config.AccountingLock", {accountingLockId: lock.accountingLockId})
        const postedUnlocked = rejected("LedgerServices.post#AcctgTrans", {acctgTransId: tx})
        const afterUnlock = posted()
        native("CloseServices.store#Lock", {
            organizationPartyId: off,
            lockScope: "all",
            lockThroughDate: lib().todayOf(off),
            changeReason: "Year end again",
        })
        const unpost = rejected("LedgerServices.unpost#AcctgTrans", {acctgTransId: tx})
        return {guard, lock: lock.accountingLockId, refused, after, postedUnlocked, afterUnlock, unpost, afterUnpost: posted()}
    },
    then({guard, lock, refused, after, postedUnlocked, afterUnlock, unpost, afterUnpost}) {
        guard != "Y"
        !!lock
        refused.includes("SOFT_LOCK")
        after != "Y"
        postedUnlocked == "" && afterUnlock == "Y"
        unpost.includes("SOFT_LOCK") && afterUnpost == "Y"
    },
})

// SEC-BOS-140: with the posting guard on, a finance administrator of another organization (ACCOUNTING_ADMIN alone) does not
// post to this one; Accounting administration does
feature("the posting guard holds a finance administrator to their own organizations", {
    when() {
        const fixtures = ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
        const elsewhere = fixtures.user({org: "ORG_ZIZI_RETAIL"}, "FCADMIN", ["ACCOUNTING_ADMIN", "ACCOUNTING_GL_POST"])
        const everywhere = fixtures.user({org: "ORG_ZIZI_RETAIL"}, "FCALL", [
            "ACCOUNTING_ADMIN",
            "ACCOUNTING_GL_POST"
        ])
        ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea(everywhere, "ACCOUNTING")
        const draft = native("JournalServices.store#DraftEntry", {
            organizationPartyId: org,
            description: "Other administrator"
        }).acctgTransId
        native("JournalServices.store#DraftLine", {acctgTransId: draft, glAccountId: cash, debitCreditFlag: "D", amount: "5"})
        native("JournalServices.store#DraftLine", {acctgTransId: draft, glAccountId: expense, debitCreditFlag: "C", amount: "5"})
        const verify = user => {
            login(user)
            ec.message.pushErrors()
            try {
                const out =
                    ec.service
                        .sync()
                        .name("mantle.ledger.LedgerServices.post#AcctgTrans")
                        .parameters({acctgTransId: draft, verifyOnly: true})
                        .disableAuthz()
                        .requireNewTransaction(true)
                        .call() || {}
                return ec.message.hasError() ? ec.message.getErrorsString() : JSON.stringify(out)
            } catch (error) {
                return String(error.message)
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
                login("john.doe")
            }
        }
        return {refused: verify(elsewhere), allowed: verify(everywhere)}
    },
    then({refused, allowed}) {
        refused.includes("Posting organization is not available")
        !allowed.includes("Posting organization is not available")
        // its other findings (an earlier feature's soft lock) are no business of this check
        allowed.includes("findings")
    }
})
