// Budgets (AC-14; mantle.other.BudgetServices): a draft approved by another user as revision 0 with its PDF, a revision that
// keeps the old numbers, control policies as dated rows, a purchase order commitment reserved and converted to actual
// by the bill's approval without counting twice, a Stop that refuses an over-budget bill until an overrider gives a
// reason, and the variance report checked against the organization. Standalone: spec-local organizations and users.
const helper = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const svc = (name, p) => helper().call(name, p)
const budgets = (name, p) => helper().call("mantle.other.BudgetServices." + name, p)
const refused = (name, p) => helper().rejected(name, p)
const one = (entity, key) => helper().lib.one(entity, key)
const rows = (entity, key) => helper().lib.rows(entity, key)
const n = value => (value == null ? null : toDecimal(value).toNumber())
const prefix = "NATIVE_BUDGET"
const org = prefix + "_ORG",
    otherOrg = prefix + "_OTHER",
    supplier = prefix + "_SUPPLIER"
const users = {}
let firstMonthAmount,
    yearId,
    otherYearId,
    controlAccount,
    spreadAccount,
    budgetId,
    otherBudgetId,
    firstMonthId,
    orderId,
    overBillId

function party(partyId, name, roleTypeId) {
    svc("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
    svc("create#mantle.party.Organization", {partyId, organizationName: name})
    svc("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
function organization(partyId, name) {
    party(partyId, name, "OrgInternal")
    svc("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
        organizationPartyId: partyId,
        sourcePartyId: "DefaultSettings",
        baseCurrencyUomId: "USD"
    })
    return svc("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {
        organizationPartyId: partyId,
        filterDate: ec.user.nowTimestamp,
        timePeriodTypeId: "FiscalYear"
    }).timePeriodList[0].timePeriodId
}
// a user in a group of their own holding the permissions; working for the organization unless outside is true (an
// all-organizations holder needs no relation to it)
function user(kind, permissions, outside = false) {
    const id = prefix + "_" + kind.toUpperCase()
    users[kind] = id
    svc("create#moqui.security.UserGroup", {userGroupId: id, description: "Budgets " + kind})
    for (const permission of permissions)
        svc("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId: permission, fromDate: 0})
    svc("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    svc("create#moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA",
        timeZone: ec.user.userAccount?.timeZone || "America/Chicago"
    })
    svc("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: 0})
    if (outside) return
    svc("create#mantle.party.PartyRelationship", {
        partyRelationshipId: id,
        fromPartyId: id,
        toPartyId: org,
        relationshipTypeEnumId: "PrtAgent",
        fromDate: 0
    })
}
// approved by the user at the revision they read
function approveBudget(id) {
    const {recordRevision} = budgets("get#BudgetAmounts", {budgetId: id})
    return budgets("change#BudgetState", {budgetId: id, action: "approve", recordRevision})
}
function report(p) {
    return helper().call("mantle.other.BudgetReportServices.run#BudgetVariance", Object.assign({organizationPartyId: org}, p))
}
function row(result, glAccountId) {
    return result.varianceRows.find(r => r.glAccountId === glAccountId)
}
function approveBill(invoiceId, extra = {}) {
    const invoice = one("mantle.account.invoice.Invoice", {invoiceId})
    return refused(
        "mantle.account.InvoiceServices.approve#Payable",
        Object.assign({invoiceId, lastUpdatedStamp: invoice.lastUpdatedStamp}, extra)
    )
}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        yearId = organization(org, "Budget organization")
        otherYearId = organization(otherOrg, "Other budget organization")
        party(supplier, "Budget supplier", "Supplier")
        user("gl", ["BUDGET_EDIT", "ACCOUNTING_VIEW"])
        // the approver also drafts, for the self-approval refusal
        user("approver", ["BUDGET_APPROVE", "BUDGET_EDIT", "ACCOUNTING_VIEW", "INVOICE_APPROVE"])
        user("overrider", ["INVOICE_APPROVE", "BUDGET_OVERRIDE", "ACCOUNTING_VIEW"])
        user("admin", ["ACCOUNTING_ADMIN", "ACCOUNTING_VIEW"])
        user("ap", ["PAYABLE_EDIT", "PAYABLE_VIEW", "PAYABLE_IMPORT"])
        user("read", ["ACCOUNTING_VIEW"])
        // the account a bill's expense line posts to, and another expense account of the organization
        controlAccount =
            svc("mantle.ledger.InvoiceAutoPostServices.get#InvoiceItemGlAccount", {
                organizationPartyId: org,
                itemTypeEnumId: "ItemExpense",
                direction: "I"
            }).glAccountId || "789000000"
        const classes = svc("org.moqui.impl.BasicServices.find#EnumerationByParent", {
            parentEnumId: "EXPENSE",
            includeNested: true
        })
        spreadAccount = Array.from(
            ec.entity
                .find("mantle.ledger.account.GlAccountAndOrganization")
                .condition("organizationPartyId", org)
                .condition("glAccountClassEnumId", "in", Array.from(classes.enumIdSet))
                .condition("glAccountId", "not-equals", controlAccount)
                .orderBy("accountCode")
                .list()
        )[0].glAccountId
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a budget editor drafts a budget that another user approves as revision 0 with its PDF", {
    when() {
        login(users.gl)
        budgetId = budgets("create#Budget", {
            timePeriodId: yearId,
            subTimePeriodTypeId: "FiscalMonth",
            budgetTypeEnumId: "BudgetOperating",
            description: "Operating budget",
            statusId: "BudgetApproved"
        }).budgetId
        budgets("store#BudgetItem", {budgetId, glAccountId: controlAccount, amount: 1000})
        budgets("store#BudgetItemsSubPeriods", {budgetId, glAccountId: spreadAccount, amountMain: 1200})
        const party = budgets("store#BudgetParty", {budgetId, partyId: supplier, roleTypeId: "Supplier"})
        // one another organization keeps for itself
        const partyId = prefix + "_FAR"
        svc("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: otherOrg})
        const otherParty = refused("mantle.other.BudgetServices.store#BudgetParty", {budgetId, partyId, roleTypeId: "Supplier"})
        const editorApproves = refused("mantle.other.BudgetServices.change#BudgetState", {budgetId, action: "approve"})
        // an approver's own draft needs another approver
        login(users.approver)
        const ownId = budgets("create#Budget", {timePeriodId: yearId, description: "Own draft"}).budgetId
        budgets("store#BudgetItem", {budgetId: ownId, glAccountId: controlAccount, amount: 10})
        const selfApproval = refused("mantle.other.BudgetServices.change#BudgetState", {budgetId: ownId, action: "approve"})
        // nor another's draft whose amounts they wrote (plans/archive/Data-Model-Review.md, fault S3)
        login(users.gl)
        const editedId = budgets("create#Budget", {timePeriodId: yearId, description: "Draft the approver edits"}).budgetId
        budgets("store#BudgetItem", {budgetId: editedId, glAccountId: controlAccount, amount: 20})
        login(users.approver)
        budgets("store#BudgetItem", {budgetId: editedId, glAccountId: spreadAccount, amount: 25})
        const changerApproval = refused("mantle.other.BudgetServices.change#BudgetState", {budgetId: editedId, action: "approve"})
        const approved = approveBudget(budgetId)
        login(users.gl)
        const draftEdit = refused("mantle.other.BudgetServices.store#BudgetItemsSubPeriods", {
            budgetId,
            glAccountId: spreadAccount,
            amountMain: 2000
        })
        return {
            party,
            editorApproves,
            otherParty,
            selfApproval,
            changerApproval,
            approved,
            draftEdit,
            budget: one("mantle.other.budget.Budget", {budgetId}),
            contents: rows("mantle.record.RecordContent", {recordEntityName:"mantle.other.budget.Budget",recordId:budgetId}),
            // the approval model's (kind AakBudget): one approval of the budget, decided by the approver
            approvals: rows("mantle.approval.Approval", {recordEntityName: "mantle.other.budget.Budget", recordId: budgetId}),
            decisions: rows("mantle.approval.ApprovalDecision", {approvalId: approved.approvalId}),
            // every writer of a draft is its contributor, not its creator alone (fault S3)
            writers: rows("mantle.approval.ApprovalContributor", {recordEntityName: "mantle.other.budget.Budget", recordId: editedId})
                .map(row => row.userId)
                .sort()
        }
    },
    then({party, otherParty, editorApproves, selfApproval, changerApproval, approved, draftEdit, budget, contents, approvals, decisions, writers}) {
        party.changed == true
        otherParty.includes("PARTY_UNAVAILABLE")
        editorApproves.includes("PERMISSION_DENIED")
        selfApproval.includes("SELF_APPROVAL_DENIED")
        changerApproval.includes("SELF_APPROVAL_DENIED")
        changerApproval.includes("You changed")
        approved.statusId == "BudgetApproved"
        approved.revisionSeqId == "000"
        budget.statusId == "BudgetApproved"
        budget.createdByUserId == users.gl
        draftEdit.includes("BUDGET_NOT_DRAFT")
        approvals.length == 1
        approvals[0].approvalKindEnumId == "AakBudget" && approvals[0].statusId == "ApvApproved"
        approvals[0].organizationPartyId == org && approvals[0].requestedByUserId == null
        decisions.length == 1
        decisions[0].decisionEnumId == "AdrApproved" && decisions[0].decidedByUserId == users.approver
        decisions[0].isSelfApproved == null
        writers == [users.approver, users.gl].sort()
        contents.length == 1
        contents[0].recordRevision == "000"
        contents[0].isImmutable == "Y" && !!contents[0].contentUseId
        contents[0].contentLocation.endsWith(".pdf")
    }
})

feature("update#Budget changes the header with the revision it was read at; an approved budget keeps its period", {
    when() {
        login(users.gl)
        const shown = one("mantle.other.budget.Budget", {budgetId})
        budgets("update#Budget", {budgetId, description: "Operating budget, renamed", lastUpdatedStamp: shown.lastUpdatedStamp})
        const stale = refused("mantle.other.BudgetServices.update#Budget", {
            budgetId,
            description: "From a stale page",
            lastUpdatedStamp: shown.lastUpdatedStamp
        })
        const current = one("mantle.other.budget.Budget", {budgetId})
        const moved = refused("mantle.other.BudgetServices.update#Budget", {
            budgetId,
            timePeriodId: otherYearId,
            lastUpdatedStamp: current.lastUpdatedStamp
        })
        login(users.read)
        const reader = refused("mantle.other.BudgetServices.update#Budget", {
            budgetId,
            description: "A reader's name",
            lastUpdatedStamp: current.lastUpdatedStamp
        })
        // a draft moves to another period of the organization, unless it has amounts on its period's months
        login(users.gl)
        const quarterId = rows("mantle.party.time.TimePeriod", {partyId: org, timePeriodTypeId: "FiscalQuarter"})[0].timePeriodId
        const plainId = budgets("create#Budget", {timePeriodId: yearId, description: "Movable draft"}).budgetId
        budgets("update#Budget", {
            budgetId: plainId,
            timePeriodId: quarterId,
            lastUpdatedStamp: one("mantle.other.budget.Budget", {budgetId: plainId}).lastUpdatedStamp
        })
        const spreadId = budgets("create#Budget", {timePeriodId: yearId, subTimePeriodTypeId: "FiscalMonth"}).budgetId
        budgets("store#BudgetItemsSubPeriods", {budgetId: spreadId, glAccountId: controlAccount, amountMain: 120})
        const spreadMove = refused("mantle.other.BudgetServices.update#Budget", {
            budgetId: spreadId,
            timePeriodId: quarterId,
            lastUpdatedStamp: one("mantle.other.budget.Budget", {budgetId: spreadId}).lastUpdatedStamp
        })
        const badType = refused("mantle.other.BudgetServices.update#Budget", {
            budgetId: plainId,
            budgetTypeEnumId: "PtyOrganization",
            lastUpdatedStamp: one("mantle.other.budget.Budget", {budgetId: plainId}).lastUpdatedStamp
        })
        return {
            stale,
            moved,
            reader,
            spreadMove,
            badType,
            budget: one("mantle.other.budget.Budget", {budgetId}),
            plain: one("mantle.other.budget.Budget", {budgetId: plainId}),
            quarterId
        }
    },
    then({stale, moved, reader, spreadMove, badType, budget, plain, quarterId}) {
        stale.includes("STALE_REVISION")
        moved.includes("STATE_TRANSITION_INVALID")
        reader.includes("PERMISSION_DENIED")
        budget.description == "Operating budget, renamed"
        budget.timePeriodId == yearId
        plain.timePeriodId == quarterId
        spreadMove.includes("SUB_PERIOD_ITEMS")
        badType.includes("BUDGET_TYPE_INVALID")
    }
})

feature("a revision keeps the approved numbers: the budget reads as of either revision", {
    when() {
        login(users.read)
        const approvedAmounts = budgets("get#BudgetAmounts", {budgetId})
        firstMonthId = approvedAmounts.subTimePeriodList[0].timePeriodId
        // the first month's share of the spread total, raised by 300 with the total
        firstMonthAmount = n(
            approvedAmounts.itemList.find(item => item.glAccountId === spreadAccount && item.subTimePeriodId === firstMonthId)
                .amount
        )
        const reader = refused("mantle.other.BudgetServices.revise#Budget", {
            budgetId,
            lines: [{glAccountId: spreadAccount, amount: 1500}],
            changeReason: "More"
        })
        login(users.gl)
        const unbalanced = refused("mantle.other.BudgetServices.revise#Budget", {
            budgetId,
            lines: [{glAccountId: spreadAccount, amount: 1500}],
            changeReason: "More"
        })
        const noReason = refused("mantle.other.BudgetServices.revise#Budget", {
            budgetId,
            glAccountId: spreadAccount,
            amountMain: 1500,
            amountPer1: firstMonthAmount + 300
        })
        // the total and its first month, in the matrix form: more than was approved, so another person approves it
        const asked = budgets("revise#Budget", {
            budgetId,
            glAccountId: spreadAccount,
            amountMain: 1500,
            amountPer1: firstMonthAmount + 300,
            changeReason: "Mid-year increase",
            lastRevisionSeqId: "000"
        })
        const waiting = budgets("get#BudgetAmounts", {budgetId})
        login(users.approver)
        const revised = budgets("decide#BudgetRevision", {budgetId, approvalId: asked.approvalId, decision: "approve"})
        login(users.gl)
        const stale = refused("mantle.other.BudgetServices.revise#Budget", {
            budgetId,
            lines: [{glAccountId: controlAccount, amount: 1100}],
            changeReason: "Again",
            lastRevisionSeqId: "000"
        })
        login(users.read)
        const amount = (read, sub) =>
            n(read.itemList.find(item => item.glAccountId === spreadAccount && (item.subTimePeriodId || null) === sub).amount)
        const original = budgets("get#BudgetAmounts", {budgetId, revisionSeqId: "000"})
        const latest = budgets("get#BudgetAmounts", {budgetId})
        const audit = rows("moqui.entity.EntityAuditLog", {
            changedEntityName: "mantle.other.budget.BudgetItem",
            changedFieldName: "amount",
            pkPrimaryValue: budgetId,
            changeReason: "Mid-year increase"
        })
        return {
            reader,
            unbalanced,
            noReason,
            asked,
            waiting: waiting.revisionRequest,
            waitingAmount: amount(waiting, null),
            revised,
            revision: one("mantle.other.budget.BudgetRevision", {budgetId, revisionSeqId: "001"}),
            stale,
            before: [amount(original, null), amount(original, firstMonthId)],
            after: [amount(latest, null), amount(latest, firstMonthId)],
            audit,
            asApproved: row(report({budgetId, revisionSeqId: "000"}), spreadAccount),
            asRevised: row(report({budgetId}), spreadAccount),
            contents: rows("mantle.record.RecordContent", {recordEntityName:"mantle.other.budget.Budget",recordId:budgetId}).length,
            // the history's When (ACC-UI-016)
            revisedTexts: Array.from(latest.revisionList || []).map(row => row.dateRevisedText)
        }
    },
    then({reader, unbalanced, noReason, asked, waiting, waitingAmount, revised, revision, stale, before, after, audit, asApproved, asRevised, contents, revisedTexts}) {
        revisedTexts.length == 2
        revisedTexts.every(text => /\d{4}-\d{2}-\d{2}/.test(text))
        reader.includes("PERMISSION_DENIED")
        unbalanced.includes("BUDGET_DISTRIBUTION")
        noReason.includes("CHANGE_REASON_REQUIRED")
        asked.waiting == true && asked.revisionSeqId == null
        waiting.waiting == true && waiting.canDecide == false && waiting.canWithdraw == true
        n(waiting.currentTotal) == 2200 && n(waiting.requestedTotal) == 2500
        waitingAmount == 1200
        revised.revisionSeqId == "001"
        revised.changedCount == 2
        revision.revisedByUserId == users.gl && revision.approvalId == asked.approvalId
        stale.includes("STALE_REVISION")
        before == [1200, firstMonthAmount]
        after == [1500, firstMonthAmount + 300]
        audit.length == 2
        audit.some(row => row.oldValueText == "1200" && row.newValueText == "1500")
        n(asApproved.approvedAmount) == 1200
        n(asRevised.approvedAmount) == 1500
        contents == 2
    }
})

feature("control policies are dated rows: a finance administrator starts a version that ends the one in effect", {
    when() {
        const request = {
            organizationPartyId: org,
            glAccountId: controlAccount,
            stageEnumId: "BcsExpense",
            actionEnumId: "BcaWarn",
            fromDate: new Date(Number(ec.user.nowTimestamp) - 86400000),
            changeReason: "Warn first"
        }
        login(users.gl)
        const editor = refused("mantle.other.BudgetServices.store#Policy", request)
        login(users.admin)
        const first = budgets("store#Policy", request).budgetControlPolicyId
        const overlap = refused("mantle.other.BudgetServices.store#Policy", Object.assign({}, request, {actionEnumId: "BcaStop"}))
        const second = budgets("store#Policy", {
            organizationPartyId: org,
            budgetControlPolicyId: first,
            actionEnumId: "BcaStop",
            thresholdPercent: 100,
            changeReason: "Stop over budget"
        }).budgetControlPolicyId
        // every stage of the organization is warned
        budgets("store#Policy", {organizationPartyId: org, actionEnumId: "BcaWarn", changeReason: "Warn on all"})
        return {
            editor,
            overlap,
            ended: one("mantle.other.budget.BudgetControlPolicy", {budgetControlPolicyId: first}),
            current: one("mantle.other.budget.BudgetControlPolicy", {budgetControlPolicyId: second}),
            audit: rows("moqui.entity.EntityAuditLog", {
                changedEntityName: "mantle.other.budget.BudgetControlPolicy",
                changedFieldName: "thruDate",
                pkPrimaryValue: first
            })
        }
    },
    then({editor, overlap, ended, current, audit}) {
        editor.includes("PERMISSION_DENIED")
        overlap.includes("POLICY_OVERLAP")
        ended.thruDate != null
        current.actionEnumId == "BcaStop"
        current.thruDate == null
        audit.length == 1
        audit[0].changeReason == "Stop over budget"
    }
})

feature("a purchase order's commitment converts to actual when its bill is approved, and is not counted again", {
    when() {
        const order = svc("mantle.order.OrderServices.create#Order", {
            customerPartyId: org,
            vendorPartyId: supplier,
            currencyUomId: "USD"
        })
        orderId = order.orderId
        const line = svc("mantle.order.OrderServices.create#OrderItem", {
            orderId,
            orderPartSeqId: order.orderPartSeqId,
            itemTypeEnumId: "ItemExpense",
            quantity: 1,
            unitAmount: 300,
            itemDescription: "Repairs"
        })
        svc("mantle.order.OrderServices.place#Order", {orderId})
        svc("mantle.order.OrderServices.approve#Order", {orderId})
        const reserve = {
            organizationPartyId: org,
            glAccountId: controlAccount,
            amount: 300,
            currencyUomId: "USD",
            stageEnumId: "BcsOrder",
            sourceEntityName: "mantle.order.OrderHeader",
            sourceId: orderId,
            sourceItemId: line.orderItemSeqId,
            sourceRevision: "1"
        }
        login(users.read)
        const reader = refused("mantle.other.BudgetServices.reserve#Commitment", reserve)
        // a bill editor converts at approval but neither reserves nor releases
        login(users.ap)
        const editor = refused("mantle.other.BudgetServices.reserve#Commitment", reserve)
        login(users.approver)
        const reserved = budgets("reserve#Commitment", reserve)
        const again = budgets("reserve#Commitment", reserve)
        const changed = refused("mantle.other.BudgetServices.reserve#Commitment", Object.assign({}, reserve, {amount: 310}))
        login(users.read)
        const committed = row(report({budgetId}), controlAccount)
        login(users.ap)
        const billId = svc("mantle.account.InvoiceServices.create#InvoiceFromSource", {
            orderId,
            organizationPartyId: org
        }).invoiceId
        login(users.approver)
        const approval = approveBill(billId)
        login(users.read)
        const actual = row(report({budgetId}), controlAccount)
        // a second commitment of an open order: released only with override or administration, once
        login(users.approver)
        budgets("reserve#Commitment", Object.assign({}, reserve, {sourceId: orderId, sourceItemId: "B", amount: 50}))
        const stillOpen = refused("mantle.other.BudgetServices.release#Commitment", {
            organizationPartyId: org,
            sourceEntityName: reserve.sourceEntityName,
            sourceId: orderId,
            sourceItemId: "B"
        })
        login(users.admin)
        const released = budgets("release#Commitment", {
            organizationPartyId: org,
            sourceEntityName: reserve.sourceEntityName,
            sourceId: orderId,
            sourceItemId: "B"
        })
        const releasedAgain = budgets("release#Commitment", {
            organizationPartyId: org,
            sourceEntityName: reserve.sourceEntityName,
            sourceId: orderId,
            sourceItemId: "B"
        })
        login(users.read)
        const afterRelease = row(report({budgetId}), controlAccount)
        return {
            reader,
            editor,
            stillOpen,
            reserved,
            again,
            changed,
            committed,
            approval,
            actual,
            released,
            releasedAgain,
            order: one("mantle.other.budget.BudgetCommitment", {budgetCommitmentId: reserved.budgetCommitmentId}),
            actuals: rows("mantle.other.budget.BudgetCommitment", {recordId: billId, statusId: "BcActual"}),
            afterRelease
        }
    },
    then({
        reader,
        editor,
        stillOpen,
        reserved,
        again,
        changed,
        committed,
        approval,
        actual,
        released,
        releasedAgain,
        order,
        actuals,
        afterRelease
    }) {
        reader.includes("PERMISSION_DENIED")
        editor.includes("PERMISSION_DENIED")
        stillOpen.includes("SOURCE_OPEN")
        reserved.statusId == "BcReserved"
        reserved.decisionEnumId == "BcdWithin"
        again.existing == true
        again.budgetCommitmentId == reserved.budgetCommitmentId
        changed.includes("SOURCE_REVISION_REUSED")
        n(committed.committedAmount) == 300
        n(committed.actualAmount) == 0
        approval == ""
        order.statusId == "BcConverted"
        actuals.length == 1
        actuals[0].convertedFromId == reserved.budgetCommitmentId
        n(actuals[0].amount) == 300
        n(actual.committedAmount) == 0
        n(actual.actualAmount) == 300
        n(actual.remainingAmount) == 700
        released.releasedCount == 1
        releasedAgain.releasedCount == 0
        n(afterRelease.committedAmount) == 0
    }
})

feature("an over-budget bill under Stop is refused; only an overrider's reason passes it", {
    when() {
        login(users.ap)
        overBillId = svc("mantle.account.InvoiceServices.import#Bill", {
            organizationPartyId: org,
            supplierPartyId: supplier,
            referenceNumber: "BUDGET-800",
            amount: "800"
        }).invoiceId
        login(users.read)
        const preview = budgets("check#Budget", {organizationPartyId: org, glAccountId: controlAccount, amount: 800})
        login(users.approver)
        const stopped = approveBill(overBillId)
        const notOverrider = approveBill(overBillId, {budgetOverrideReason: "Needed"})
        const blocked = rows("mantle.other.budget.BudgetCommitment", {recordId: overBillId, statusId: "BcBlocked"})
        const notices = rows("moqui.security.user.NotificationMessage", {
            topic: "BudgetOverride",
            recordId: blocked[0]?.budgetCommitmentId
        })
        const recipients = notices.length
            ? rows("moqui.security.user.NotificationMessageUser", {notificationMessageId: notices[0].notificationMessageId})
            : []
        login(users.overrider)
        const noReason = approveBill(overBillId)
        const overridden = approveBill(overBillId, {budgetOverrideReason: "Emergency repair"})
        const unread = recipients.length
            ? rows("moqui.security.user.NotificationMessageUser", {
                  notificationMessageId: notices[0].notificationMessageId
              }).filter(row => !row.viewedDate).length
            : -1
        return {
            preview: preview.checkList[0],
            stopped,
            notOverrider,
            noReason,
            overridden,
            blocked,
            recipients: recipients.map(row => row.userId),
            unread,
            bill: one("mantle.account.invoice.InvoiceAndOrganization", {direction: "payable", invoiceId: overBillId}),
            actual: rows("mantle.other.budget.BudgetCommitment", {recordId: overBillId, statusId: "BcActual"})
        }
    },
    then({preview, stopped, notOverrider, noReason, overridden, blocked, recipients, unread, bill, actual}) {
        preview.blocked == true
        preview.canOverride == false
        n(preview.availableAmount) == 700
        stopped.includes("BUDGET_EXCEEDED")
        notOverrider.includes("PERMISSION_DENIED")
        noReason.includes("BUDGET_EXCEEDED")
        overridden == ""
        blocked.length == 1
        blocked[0].decisionEnumId == "BcdBlocked"
        recipients == [users.overrider]
        unread == 0
        bill.statusId == "InvoiceApproved"
        actual.length == 1
        actual[0].decisionEnumId == "BcdOverridden"
        actual[0].overrideReason == "Emergency repair"
        actual[0].overrideByUserId == users.overrider
    }
})

feature("the variance report and a bill's budget details stay in the reader's organization", {
    when() {
        login("john.doe")
        otherBudgetId = budgets("create#Budget", {timePeriodId: otherYearId, description: "Other organization budget"}).budgetId
        login(users.read)
        const foreign = refused("mantle.other.BudgetReportServices.run#BudgetVariance", {
            organizationPartyId: otherOrg,
            budgetId: otherBudgetId
        })
        const crossed = refused("mantle.other.BudgetReportServices.run#BudgetVariance", {
            organizationPartyId: org,
            budgetId: otherBudgetId
        })
        const wrongPeriod = refused("mantle.other.BudgetReportServices.run#BudgetVariance", {
            organizationPartyId: org,
            budgetId,
            timePeriodId: otherYearId
        })
        const month = report({budgetId, timePeriodId: firstMonthId})
        login(users.approver)
        const detail = svc("mantle.account.InvoiceServices.get#InvoiceFinanceDetail", {
            invoiceId: overBillId,
            organizationPartyId: org
        })
        return {foreign, crossed, wrongPeriod, month, detail}
    },
    then({foreign, crossed, wrongPeriod, month, detail}) {
        foreign.includes("ORGANIZATION_DENIED")
        crossed.length > 0
        wrongPeriod.includes("PERIOD_UNAVAILABLE")
        n(row(month, spreadAccount).approvedAmount) == firstMonthAmount + 300
        // the control account has no month amounts: no budget for the month, and no percent
        row(month, controlAccount).approvedAmount == null
        row(month, controlAccount).variancePercent == null
        detail.budgetAvailable == true
        detail.budgetRows.length == 1
        detail.budgetRows[0].decisionText == "Over budget, overridden"
        n(detail.budgetRows[0].amount) == 800
    }
})

// An approved purchase order of one expense line, quantity × price, as the spec's administrator.
function orderLine(quantity, unitAmount) {
    login("john.doe")
    const order = svc("mantle.order.OrderServices.create#Order", {
        customerPartyId: org,
        vendorPartyId: supplier,
        currencyUomId: "USD"
    })
    const line = svc("mantle.order.OrderServices.create#OrderItem", {
        orderId: order.orderId,
        orderPartSeqId: order.orderPartSeqId,
        itemTypeEnumId: "ItemExpense",
        quantity,
        unitAmount,
        itemDescription: "Budget spec repairs"
    })
    svc("mantle.order.OrderServices.place#Order", {orderId: order.orderId})
    svc("mantle.order.OrderServices.approve#Order", {orderId: order.orderId})
    return {orderId: order.orderId, orderItemSeqId: line.orderItemSeqId}
}
function reserveLine(line, amount, glAccountId = controlAccount, sourceRevision = "1") {
    login(users.approver)
    return budgets("reserve#Commitment", {
        organizationPartyId: org,
        glAccountId,
        amount,
        currencyUomId: "USD",
        stageEnumId: "BcsOrder",
        sourceEntityName: "mantle.order.OrderHeader",
        sourceId: line.orderId,
        sourceItemId: line.orderItemSeqId,
        sourceRevision
    })
}
// What a commitment has left: its amount less what later stages hold (not blocked or reversed).
function openOf(budgetCommitmentId) {
    const parent = one("mantle.other.budget.BudgetCommitment", {budgetCommitmentId})
    const used = rows("mantle.other.budget.BudgetCommitment", {convertedFromId: budgetCommitmentId})
        .filter(row => !["BcBlocked", "BcReversed"].includes(row.statusId))
        .reduce((sum, row) => sum + n(row.amount), 0)
    return {open: n(parent.amount) - used, statusId: parent.statusId}
}
const actualSum = invoiceId =>
    rows("mantle.other.budget.BudgetCommitment", {recordId: invoiceId, statusId: "BcActual"}).reduce(
        (sum, row) => sum + n(row.amount),
        0
    )

feature("a bill whose approval is undone reverses its actuals; approved again it holds 600 of the order's 1000", {
    when() {
        const line = orderLine(10, 100)
        const reserved = reserveLine(line, 1000)
        login(users.ap)
        const billId = svc("mantle.account.InvoiceServices.create#InvoiceFromSource", {
            orderId: line.orderId,
            organizationPartyId: org
        }).invoiceId
        login("john.doe")
        const item = rows("mantle.account.invoice.InvoiceItem", {invoiceId: billId})[0]
        svc("update#mantle.account.invoice.InvoiceItem", {
            invoiceId: billId,
            invoiceItemSeqId: item.invoiceItemSeqId,
            quantity: 6
        })
        login(users.approver)
        const first = approveBill(billId)
        const afterFirst = {actual: actualSum(billId), order: openOf(reserved.budgetCommitmentId)}
        // Resume Changes: the approval undone, its posting reverted
        login("john.doe")
        ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js").set({invoiceId: billId, direction: "payable", statusId: "InvoiceReceived"})
        const resumed = {actual: actualSum(billId), order: openOf(reserved.budgetCommitmentId)}
        login(users.approver)
        const second = approveBill(billId)
        return {first, afterFirst, resumed, second, actual: actualSum(billId), order: openOf(reserved.budgetCommitmentId)}
    },
    then({first, afterFirst, resumed, second, actual, order}) {
        first == ""
        afterFirst.actual == 600
        afterFirst.order.open == 400
        resumed.actual == 0
        resumed.order.open == 1000
        resumed.order.statusId == "BcReserved"
        second == ""
        actual == 600
        order.open == 400
    }
})

feature("two bill lines against one order line use its 1000 once, and the excess 200 meets the Stop", {
    when() {
        const line = orderLine(10, 100)
        const reserved = reserveLine(line, 1000)
        login(users.ap)
        const billId = svc("mantle.account.InvoiceServices.import#Bill", {
            organizationPartyId: org,
            supplierPartyId: supplier,
            referenceNumber: "BUDGET-TWO-LINES"
        }).invoiceId
        login("john.doe")
        for (const seq of ["01", "02"]) {
            svc("mantle.account.InvoiceServices.create#InvoiceItem", {
                invoiceId: billId,
                invoiceItemSeqId: seq,
                itemTypeEnumId: "ItemExpense",
                quantity: 6,
                amount: 100,
                description: "Repairs " + seq
            })
            svc("create#mantle.order.OrderItemBilling", {
                orderId: line.orderId,
                orderItemSeqId: line.orderItemSeqId,
                invoiceId: billId,
                invoiceItemSeqId: seq,
                quantity: 6,
                amount: 100
            })
        }
        login(users.approver)
        const stopped = approveBill(billId)
        login(users.overrider)
        const overridden = approveBill(billId, {budgetOverrideReason: "Second repair crew"})
        const actuals = rows("mantle.other.budget.BudgetCommitment", {recordId: billId, statusId: "BcActual"})
        return {
            stopped,
            overridden,
            converted: actuals
                .filter(row => row.convertedFromId == reserved.budgetCommitmentId)
                .reduce((sum, row) => sum + n(row.amount), 0),
            own: actuals.filter(row => !row.convertedFromId).reduce((sum, row) => sum + n(row.amount), 0),
            order: openOf(reserved.budgetCommitmentId)
        }
    },
    then({stopped, overridden, converted, own, order}) {
        stopped.includes("BUDGET_EXCEEDED")
        overridden == ""
        converted == 1000
        own == 200
        order.open == 0
        order.statusId == "BcConverted"
    }
})

feature("a revised order line reserves its new amount less what it already passed on", {
    when() {
        const line = {orderId: "BUDGET-REVISED-ORDER", orderItemSeqId: "01"}
        const first = reserveLine(line, 1000, spreadAccount, "1")
        login(users.approver)
        const converted = budgets("convert#Commitment", {
            organizationPartyId: org,
            fromCommitmentId: first.budgetCommitmentId,
            sourceEntityName: "mantle.account.invoice.Invoice",
            sourceId: "BUDGET-REVISED-BILL",
            sourceItemId: "01",
            sourceRevision: "1",
            stageEnumId: "BcsExpense",
            amount: 400
        })
        const second = reserveLine(line, 1200, spreadAccount, "2")
        const retry = reserveLine(line, 1200, spreadAccount, "2")
        const open = rows("mantle.other.budget.BudgetCommitment", {recordId: line.orderId, statusId: "BcReserved"})
        const actualBefore = actualSum("BUDGET-REVISED-BILL")
        // the bill reversed: its 400 goes back to the line's current revision
        login("john.doe")
        svc("mantle.other.BudgetServices.reverse#InvoiceActuals", {invoiceId: "BUDGET-REVISED-BILL"})
        const afterReversal = n(
            one("mantle.other.budget.BudgetCommitment", {budgetCommitmentId: second.budgetCommitmentId}).amount
        )
        return {
            converted,
            second,
            retry,
            committed: open.reduce((sum, row) => sum + n(row.amount), 0),
            actual: actualBefore,
            afterReversal,
            firstStatus: one("mantle.other.budget.BudgetCommitment", {budgetCommitmentId: first.budgetCommitmentId}).statusId
        }
    },
    then({converted, second, retry, committed, actual, afterReversal, firstStatus}) {
        afterReversal == 1200
        converted.statusId == "BcActual"
        // before the reversal: 1200 less the 400 the first revision passed on
        retry.existing == true
        retry.budgetCommitmentId == second.budgetCommitmentId
        committed == 800
        actual == 400
        firstStatus == "BcReleased"
    }
})

feature("an order commitment on another account gives up its share; the bill line counts in full on its own account", {
    when() {
        const line = orderLine(1, 100)
        const reserved = reserveLine(line, 100, spreadAccount)
        login(users.ap)
        const billId = svc("mantle.account.InvoiceServices.create#InvoiceFromSource", {
            orderId: line.orderId,
            organizationPartyId: org
        }).invoiceId
        login(users.approver)
        const stopped = approveBill(billId)
        login(users.overrider)
        const overridden = approveBill(billId, {budgetOverrideReason: "Repair billed to the other account"})
        return {
            stopped,
            overridden,
            actuals: rows("mantle.other.budget.BudgetCommitment", {recordId: billId, statusId: "BcActual"}),
            share: rows("mantle.other.budget.BudgetCommitment", {convertedFromId: reserved.budgetCommitmentId}),
            order: openOf(reserved.budgetCommitmentId)
        }
    },
    then({stopped, overridden, actuals, share, order}) {
        stopped.includes("BUDGET_EXCEEDED")
        overridden == ""
        actuals.length == 1
        actuals[0].glAccountId == controlAccount
        actuals[0].convertedFromId == null
        n(actuals[0].amount) == 100
        share.length == 1
        share[0].statusId == "BcReleased"
        share[0].glAccountId == spreadAccount
        order.open == 0
        order.statusId == "BcConverted"
    }
})

feature("budget writers need BUDGET_EDIT in the budget's organization, and the control reads only revised numbers", {
    when() {
        login(users.read)
        const readerCreate = refused("mantle.other.BudgetServices.create#Budget", {timePeriodId: yearId, description: "Reader"})
        login(users.gl)
        const foreignItem = refused("mantle.other.BudgetServices.store#BudgetItem", {
            budgetId: otherBudgetId,
            glAccountId: controlAccount,
            amount: 5
        })
        const foreignHeader = refused("mantle.other.BudgetServices.update#Budget", {
            budgetId: otherBudgetId,
            description: "Another organization's",
            lastUpdatedStamp: one("mantle.other.budget.Budget", {budgetId: otherBudgetId}).lastUpdatedStamp
        })
        // an item written around revise#Budget (as an entity write) does not reach the control
        login("john.doe")
        const item = rows("mantle.other.budget.BudgetItem", {budgetId, glAccountId: controlAccount})[0]
        svc("update#mantle.other.budget.BudgetItem", {budgetId, budgetItemSeqId: item.budgetItemSeqId, amount: 999999})
        login(users.read)
        const preview = budgets("check#Budget", {organizationPartyId: org, glAccountId: controlAccount, amount: 1}).checkList[0]
        login("john.doe")
        svc("update#mantle.other.budget.BudgetItem", {budgetId, budgetItemSeqId: item.budgetItemSeqId, amount: item.amount})
        return {readerCreate, foreignItem, foreignHeader, preview}
    },
    then({readerCreate, foreignItem, foreignHeader, preview}) {
        readerCreate.includes("PERMISSION_DENIED")
        foreignItem.includes("ORGANIZATION_DENIED")
        foreignHeader.includes("ORGANIZATION_DENIED")
        n(preview.budgetAmount) == 1000
    }
})

feature("a payment that approves its bill records the budget actual, and a Stop refuses the payment", {
    when() {
        user("cashier", ["PAYMENT_EDIT"])
        const received = invoiceId => {
            login("john.doe")
            const books = ec.resource.script("component://mr-mantle/service/mantle/account/InvoiceOrganizations.js")
            if (books.side(invoiceId, org, "payable").statusId !== "InvoiceReceived")
                books.set({invoiceId, organizationPartyId: org, direction: "payable", statusId: "InvoiceReceived"})
            return invoiceId
        }
        // the delivered payment that approves its bill is a system administrator's: a person's payment from the organization
        // starts promised (Mantle's payment rule, PaymentRuns.js requirePersonPayment), and a bill's payment by a person is
        // delivered by a payment run or a reviewed settlement; who may approve a bill by paying it is PaymentBillApproval's
        const pay = (invoiceId, amount, payer = "john.doe") => {
            login(payer)
            return refused("mantle.account.PaymentServices.create#InvoicePayment", {invoiceId, amount, effectiveDate: ec.user.nowTimestamp})
        }
        const state = invoiceId => ({
            statusId: one("mantle.account.invoice.InvoiceAndOrganization", {direction: "payable", invoiceId}).statusId,
            payments: rows("mantle.account.payment.Payment", {forInvoiceId: invoiceId}).length,
            actual: actualSum(invoiceId)
        })
        login(users.ap)
        const overId = received(svc("mantle.account.InvoiceServices.import#Bill", {organizationPartyId: org,
            supplierPartyId: supplier, referenceNumber: "BUDGET-PAID-OVER", amount: "900000"}).invoiceId)
        const over = pay(overId, "900000")
        // the bill of an order whose commitment is reserved
        const line = orderLine(1, 5)
        const reserved = reserveLine(line, 5)
        login(users.ap)
        const withinId = received(svc("mantle.account.InvoiceServices.create#InvoiceFromSource", {
            orderId: line.orderId, organizationPartyId: org
        }).invoiceId)
        const cashier = pay(withinId, "5", users.cashier)
        const within = pay(withinId, "5")
        return {cashier, over, overBill: state(overId), within, withinBill: state(withinId), order: openOf(reserved.budgetCommitmentId)}
    },
    then({cashier, over, overBill, within, withinBill, order}) {
        // a cashier's delivered payment is refused by the payment rule before the bill or its budget is touched
        cashier.includes("STATUS_FLOW")
        over.includes("BUDGET_EXCEEDED")
        overBill.statusId == "InvoiceReceived" && overBill.payments == 0 && overBill.actual == 0
        within == ""
        withinBill.statusId == "InvoicePmtSent" && withinBill.payments == 1 && withinBill.actual == 5
        order.open == 0 && order.statusId == "BcConverted"
    }
})

feature("an editor moves amounts within the approved total; a raise waits for a person who wrote none of it", {
    when() {
        const decide = p => budgets("decide#BudgetRevision", Object.assign({budgetId: id}, p))
        const refusedDecision = p =>
            refused("mantle.other.BudgetServices.decide#BudgetRevision", Object.assign({budgetId: id, decision: "approve"}, p))
        const revise = (lines, changeReason) => budgets("revise#Budget", {budgetId: id, lines, changeReason})
        const amounts = () =>
            Object.fromEntries(rows("mantle.other.budget.BudgetItem", {budgetId: id}).map(row => [row.glAccountId, n(row.amount)]))
        const revenue = "412000000"
        login(users.gl)
        const id = budgets("create#Budget", {timePeriodId: yearId, description: "Moved and raised"}).budgetId
        budgets("store#BudgetItem", {budgetId: id, glAccountId: controlAccount, amount: 100})
        budgets("store#BudgetItem", {budgetId: id, glAccountId: spreadAccount, amount: 50})
        budgets("store#BudgetItem", {budgetId: id, glAccountId: revenue, amount: 500})
        user("reviser", ["BUDGET_APPROVE", "BUDGET_EDIT", "ACCOUNTING_VIEW"])
        user("raiseApprover", ["BUDGET_APPROVE", "ACCOUNTING_VIEW"])
        login(users.raiseApprover)
        approveBudget(id)
        // within the total: lowered and raised in two revisions
        login(users.gl)
        const lowered = revise([{glAccountId: spreadAccount, amount: 20}], "Less travel")
        const moved = revise([{glAccountId: controlAccount, amount: 130}], "More supplies")
        const afterMove = amounts()
        // the same total with more to spend and less income is a raise
        const income = revise([{glAccountId: controlAccount, amount: 140}, {glAccountId: revenue, amount: 490}], "Less income")
        decide({decision: "withdraw", changeReason: "Not needed"})
        const first = revise([{glAccountId: controlAccount, amount: 200}], "A larger project")
        // a second change joins it, and its writer does not approve it, nor does the first approval stand for the new amounts
        login(users.reviser)
        const joined = revise([{glAccountId: spreadAccount, amount: 60}], "With travel")
        const own = refusedDecision({approvalId: joined.approvalId})
        login(users.raiseApprover)
        const older = refusedDecision({approvalId: first.approvalId})
        const shown = budgets("get#BudgetAmounts", {budgetId: id}).revisionRequest
        const refusedRaise = decide({approvalId: joined.approvalId, decision: "refuse", changeReason: "Too much"})
        const afterRefusal = budgets("get#BudgetAmounts", {budgetId: id}).revisionRequest
        login(users.gl)
        const overtaken = revise([{glAccountId: controlAccount, amount: 180}], "Overtaken")
        // a move within the total takes effect at once meanwhile and ends the raise, and who asked for that is told
        login(users.reviser)
        const within = revise([{glAccountId: controlAccount, amount: 120}, {glAccountId: spreadAccount, amount: 30}], "Moved meanwhile")
        const afterWithin = {
            amounts: amounts(),
            request: budgets("get#BudgetAmounts", {budgetId: id}).revisionRequest,
            told: rows("moqui.security.user.NotificationMessageUser", {userId: users.gl}).filter(
                row => one("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId}).topic === "BudgetRevisionEnded"
            ).length
        }
        login(users.gl)
        // a raise taken back in part: what is left of it fits the total and takes effect with everyone's reasons
        revise([{glAccountId: controlAccount, amount: 300}, {glAccountId: spreadAccount, amount: 20}], "A joined project")
        login(users.reviser)
        const left = revise([{glAccountId: controlAccount, amount: 130}], "Only a part")
        const leftRevision = one("mantle.other.budget.BudgetRevision", {budgetId: id, revisionSeqId: left.revisionSeqId})
        const notice = rows("moqui.security.user.NotificationMessage", {topic: "BudgetRevisionEnded", recordId: id})
            .map(row => row.titleText)
        const afterLeft = amounts()
        login(users.gl)
        const again = revise([{glAccountId: controlAccount, amount: 150}], "A smaller project")
        login(users.raiseApprover)
        const approved = decide({approvalId: again.approvalId, decision: "approve"})
        const afterApproval = amounts()
        // where the organization allows it, one who may approve budgets revises at once
        login("john.doe")
        const selfApproval = value =>
            svc("update#mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: org, allowAccountingSelfApproval: value})
        selfApproval("Y")
        login(users.reviser)
        const alone = revise([{glAccountId: controlAccount, amount: 170}], "Allowed alone")
        login("john.doe")
        selfApproval("N")
        const decision = rows("mantle.approval.ApprovalDecision", {approvalId: alone.approvalId})[0]
        return {left, leftRevision, notice, afterLeft, overtaken, within, afterWithin, alone, decision, lowered, moved, afterMove, income, joined, own, older, shown, refusedRaise, afterRefusal, approved, afterApproval, revenue}
    },
    then({left, leftRevision, notice, afterLeft, overtaken, within, afterWithin, alone, decision, lowered, moved, afterMove, income, joined, own, older, shown, refusedRaise, afterRefusal, approved, afterApproval, revenue}) {
        lowered.revisionSeqId == "001" && moved.revisionSeqId == "002" && moved.waiting == false
        afterMove[controlAccount] == 130 && afterMove[spreadAccount] == 20
        income.waiting == true
        joined.waiting == true
        own.includes("SELF_APPROVAL")
        older.includes("NOT_PENDING")
        shown.canDecide == true && shown.lines.length == 2
        shown.reasons.map(row => row.changeReason).join() == "A larger project,With travel"
        overtaken.waiting == true && within.waiting == false && within.endedWaiting == true
        afterWithin.amounts[controlAccount] == 120 && afterWithin.amounts[spreadAccount] == 30
        afterWithin.request == null && afterWithin.told == 1
        left.waiting == false && left.joinedWaiting == true && left.endedWaiting == true && within.joinedWaiting == false
        leftRevision.description == "A joined project; Only a part"
        afterLeft[controlAccount] == 130 && afterLeft[spreadAccount] == 20
        notice.filter(text => text.includes("took effect with what is left of yours")).length == 1
        n(shown.requestedTotal) == 760
        refusedRaise.waiting == false
        afterRefusal.waiting == false && afterRefusal.refusedReason == "Too much"
        approved.revisionSeqId == "005"
        afterApproval[controlAccount] == 150 && afterApproval[spreadAccount] == 20 && afterApproval[revenue] == 500
        alone.waiting == false && alone.revisionSeqId == "006"
        decision.isSelfApproved == "Y"
    }
})

feature("a budget with two lines of an account counts both; one approved by data has the amounts it had as approved", {
    when() {
        const ITEM = "mantle.other.budget.BudgetItem"
        const amounts = budgetId => rows(ITEM, {budgetId}).map(row => row.glAccountId + ":" + n(row.amount)).sort()
        login(users.gl)
        const id = budgets("create#Budget", {timePeriodId: yearId, description: "Doubled"}).budgetId
        const line = {budgetId: id, glAccountId: controlAccount, amount: 100}
        const first = budgets("store#BudgetItem", line).budgetItemSeqId
        const second = refused("mantle.other.BudgetServices.store#BudgetItem", line)
        const moved = budgets("store#BudgetItem", {budgetId: id, glAccountId: spreadAccount, amount: 40}).budgetItemSeqId
        const onto = refused("mantle.other.BudgetServices.store#BudgetItem", {...line, budgetItemSeqId: moved})
        // a second line of the account from data, still changed by its own id
        login("john.doe")
        const doubled = svc("create#" + ITEM, line).budgetItemSeqId
        login(users.gl)
        budgets("store#BudgetItem", {...line, budgetItemSeqId: doubled, amount: 60})
        login(users.approver)
        approveBudget(id)
        login(users.gl)
        const revise = (budgetId, line, changeReason) => budgets("revise#Budget", {budgetId, lines: [line], changeReason})
        const raised = revise(id, {budgetItemSeqId: first, amount: 130}, "The first line only")
        const {currentTotal, requestedTotal} = budgets("get#BudgetAmounts", {budgetId: id}).revisionRequest
        // the account's amount is its whole amount
        const whole = revise(id, {glAccountId: controlAccount, amount: 150}, "One line")
        // approved by data, with no revision
        login("john.doe")
        const imported = svc("create#mantle.other.budget.Budget", {
            organizationPartyId: org,
            timePeriodId: yearId,
            currencyUomId: "USD",
            statusId: "BudgetApproved"
        }).budgetId
        for (const [glAccountId, amount] of [[controlAccount, 500], [spreadAccount, 300]])
            svc("create#" + ITEM, {budgetId: imported, glAccountId, amount})
        login(users.gl)
        const within = revise(imported, {glAccountId: controlAccount, amount: 450}, "Less")
        const shown = budgets("get#BudgetAmounts", {budgetId: imported})
        const above = revise(imported, {glAccountId: spreadAccount, amount: 360}, "More than it had last")
        login("john.doe")
        svc("update#mantle.other.budget.Budget", {budgetId: imported, statusId: "BudgetClosed"})
        budgets("change#BudgetState", {budgetId: id, action: "close", changeReason: "Done"})
        return {second, onto, raised, currentTotal, requestedTotal, whole, after: amounts(id), within, shown: Array.from(shown.itemList), above}
    },
    then({second, onto, raised, currentTotal, requestedTotal, whole, after, within, shown, above}) {
        second.includes("BUDGET_LINE_EXISTS") && onto.includes("BUDGET_LINE_EXISTS")
        raised.waiting == true && n(currentTotal) == 200 && n(requestedTotal) == 230
        whole.waiting == false && whole.changedCount == 2
        after.join() == [controlAccount + ":0", controlAccount + ":150", spreadAccount + ":40"].sort().join()
        within.waiting == false && within.revisionSeqId == "000"
        shown.map(row => n(row.amount)).sort().join() == "300,450"
        above.waiting == true
    }
})

feature("an organization's rule asking two budget approvers keeps the draft waiting until a second one decides", {
    when() {
        login("john.doe")
        user("second", ["BUDGET_APPROVE", "ACCOUNTING_VIEW"])
        const rule = svc("create#mantle.approval.ApprovalPolicy", {
            organizationPartyId: org,
            approvalKindEnumId: "AakBudget",
            sequenceNum: 1,
            approverRoleEnumId: "AprPermission",
            quorum: 2,
            fromDate: ec.user.nowTimestamp
        }).approvalPolicyId
        try {
            login(users.gl)
            const id = budgets("create#Budget", {timePeriodId: yearId, description: "Two approvers"}).budgetId
            budgets("store#BudgetItem", {budgetId: id, glAccountId: controlAccount, amount: 30})
            login(users.approver)
            const first = approveBudget(id)
            const waiting = one("mantle.other.budget.Budget", {budgetId: id}).statusId
            login(users.second)
            const second = approveBudget(id)
            return {first, waiting, second, approvalSame: first.approvalId === second.approvalId}
        } finally {
            login("john.doe")
            svc("update#mantle.approval.ApprovalPolicy", {approvalPolicyId: rule, thruDate: ec.user.nowTimestamp})
        }
    },
    then({first, waiting, second, approvalSame}) {
        first.statusId == "BudgetDraft" && first.approvalStatusId == "ApvPending"
        waiting == "BudgetDraft"
        second.statusId == "BudgetApproved" && second.approvalStatusId == "ApvApproved" && second.revisionSeqId == "000"
        approvalSame
    }
})

feature("an item deleted between two votes makes a new revision: the first vote does not count on what its voter never saw", {
    when() {
        login("john.doe")
        const rule = svc("create#mantle.approval.ApprovalPolicy", {
            organizationPartyId: org,
            approvalKindEnumId: "AakBudget",
            sequenceNum: 1,
            approverRoleEnumId: "AprPermission",
            quorum: 2,
            fromDate: ec.user.nowTimestamp
        }).approvalPolicyId
        try {
            login(users.gl)
            const id = budgets("create#Budget", {timePeriodId: yearId, description: "Deleted line"}).budgetId
            budgets("store#BudgetItem", {budgetId: id, glAccountId: controlAccount, amount: 40})
            const extra = budgets("store#BudgetItem", {budgetId: id, glAccountId: spreadAccount, amount: 60}).budgetItemSeqId
            login(users.approver)
            const first = approveBudget(id)
            // the second line goes; the newest stamp of what is left is the one the first vote saw
            login(users.gl)
            budgets("store#BudgetItem", {budgetId: id, budgetItemSeqId: extra})
            login(users.second)
            const second = approveBudget(id)
            const firstStatus = one("mantle.approval.Approval", {approvalId: first.approvalId}).statusId
            login(users.approver)
            const again = approveBudget(id)
            return {first, second, firstStatus, again}
        } finally {
            login("john.doe")
            svc("update#mantle.approval.ApprovalPolicy", {approvalPolicyId: rule, thruDate: ec.user.nowTimestamp})
        }
    },
    then({first, second, firstStatus, again}) {
        first.statusId == "BudgetDraft" && first.approvalStatusId == "ApvPending"
        // the first approval is superseded and the budget asked again: its step needs two votes on the new revision
        firstStatus == "ApvSuperseded"
        second.approvalId != first.approvalId
        second.statusId == "BudgetDraft" && second.approvalStatusId == "ApvPending"
        again.approvalId == second.approvalId
        again.statusId == "BudgetApproved" && again.approvalStatusId == "ApvApproved"
    }
})

feature("a draft is approved at the revision that the approver read: one changed since is refused", {
    when() {
        login(users.gl)
        const id = budgets("create#Budget", {timePeriodId: yearId, description: "Changed since"}).budgetId
        const line = {budgetId: id, glAccountId: controlAccount, amount: 40}
        const {budgetItemSeqId} = budgets("store#BudgetItem", line)
        login(users.approver)
        const {recordRevision} = budgets("get#BudgetAmounts", {budgetId: id})
        login(users.gl)
        budgets("store#BudgetItem", {...line, budgetItemSeqId, amount: 9000})
        login(users.approver)
        const approve = revision => refused("mantle.other.BudgetServices.change#BudgetState", {budgetId: id, action: "approve", recordRevision: revision})
        const answers = [approve(recordRevision), approve(null)]
        const status = () => one("mantle.other.budget.Budget", {budgetId: id}).statusId
        const waiting = status()
        // looked at again, it is approved as it is now
        const again = approve(budgets("get#BudgetAmounts", {budgetId: id}).recordRevision)
        return {answers, waiting, again, last: status()}
    },
    then({answers, waiting, again, last}) {
        answers[0].includes("REVISION_CHANGED") && answers[1].includes("REVISION_REQUIRED")
        waiting == "BudgetDraft"
        !again
        last == "BudgetApproved"
    }
})

feature("a header editor of a draft is its writer and does not approve it (S3)", {
    when() {
        login("john.doe")
        user("headerEditor", ["BUDGET_APPROVE", "BUDGET_EDIT", "ACCOUNTING_VIEW"])
        login(users.gl)
        const id = budgets("create#Budget", {timePeriodId: yearId, description: "Header edit"}).budgetId
        budgets("store#BudgetItem", {budgetId: id, glAccountId: controlAccount, amount: 25})
        login(users.headerEditor)
        const shown = one("mantle.other.budget.Budget", {budgetId: id})
        budgets("update#Budget", {budgetId: id, description: "Header edit, renamed", lastUpdatedStamp: shown.lastUpdatedStamp})
        const own = refused("mantle.other.BudgetServices.change#BudgetState", {budgetId: id, action: "approve"})
        login("john.doe")
        const writers = rows("mantle.approval.ApprovalContributor", {recordEntityName: "mantle.other.budget.Budget", recordId: id})
            .map(row => row.userId)
            .sort()
        return {own, writers}
    },
    then({own, writers}) {
        own.includes("SELF_APPROVAL_DENIED")
        writers == [users.gl, users.headerEditor].sort()
    }
})

feature("an all-organizations holder who is not on the organization's staff decides a budget; one without the permission does not", {
    when() {
        login("john.doe")
        user("allOrgs", ["BUDGET_APPROVE", "ACCOUNTING_VIEW"], true)
        ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea(users.allOrgs, "ACCOUNTING")
        user("allOrgsReader", ["ACCOUNTING_VIEW"], true)
        ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea(users.allOrgsReader, "ACCOUNTING")
        user("outsider", ["BUDGET_APPROVE", "ACCOUNTING_VIEW"], true)
        login(users.gl)
        const id = budgets("create#Budget", {timePeriodId: yearId, description: "All organizations"}).budgetId
        budgets("store#BudgetItem", {budgetId: id, glAccountId: controlAccount, amount: 35})
        login(users.allOrgsReader)
        const reader = refused("mantle.other.BudgetServices.change#BudgetState", {budgetId: id, action: "approve"})
        login(users.outsider)
        const outsider = refused("mantle.other.BudgetServices.change#BudgetState", {budgetId: id, action: "approve"})
        login(users.allOrgs)
        const approved = approveBudget(id)
        login("john.doe")
        const decision = rows("mantle.approval.ApprovalDecision", {approvalId: approved.approvalId})[0]
        return {reader, outsider, approved, decision}
    },
    then({reader, outsider, approved, decision}) {
        reader.includes("PERMISSION_DENIED")
        outsider.includes("ORGANIZATION_DENIED")
        approved.statusId == "BudgetApproved"
        decision.decidedByUserId == users.allOrgs && decision.organizationPartyId == org
    }
})
