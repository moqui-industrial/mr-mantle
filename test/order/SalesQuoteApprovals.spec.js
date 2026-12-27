// Sales defaults, approval rules and approvals (impl-sales P9; design-sales §9 SalesDefaults and ApprovalPolicies, §5 the approval
// binding; mantle.order.SalesApprovalServices over SalesApprovals.js): an organization's defaults publish as a dated successor and
// set a new quote's validity; an entered price over the organization's discount rule waits for an approver, who is not its author
// and decides at the quote's current revision; a line change supersedes the approval and a file does not (the seller's commercial
// revision on); propose#Quote is refused until the approval is current; a free line is the rep's only where a rule will need it
// approved (the user's call of Nov 13); with the seller's approval setting off a Sales order rule stops autoApprove#Order and not a
// person's approve#Order, and an organization with no rule auto-approves as before. Standalone: spec-local organizations, stores,
// teams, users, accounts and products; the users' services run with artifact authorization on under a spec grant of the services.
// Run: ./moq test mr-mantle --spec SalesQuoteApprovals
const prefix = "SQA"
const orgA = prefix + "_ORG_A",
    orgB = prefix + "_ORG_B",
    orgC = prefix + "_ORG_C"
const service = "mantle.order.SalesApprovalServices."
const quoteService = "mantle.order.SalesQuoteServices."
const users = {}
const accounts = {}
const product = prefix + "_PRICED"
const quotes = {}

const make = (entity, values) => call("create#" + entity, values)
const one = (entity, values) => ec.entity.find(entity).condition(values).disableAuthz().one()
function system(action) {
    login("john.doe")
    const was = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
function organization(partyId, name) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
    make("mantle.party.Organization", {partyId, organizationName: name})
    make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
    // the commercial revision on (X2): a file or a note does not move a quote's revision
    make("mantle.ledger.config.PartyAcctgPreference", {organizationPartyId: partyId, baseCurrencyUomId: "USD"})
    call("mantle.ledger.LedgerServices.store#OrganizationSwitches", {
        organizationPartyId: partyId,
        settings: {salesCommercialRevisionOnly: "Y"},
        changeReason: "Spec revision"
    })
    // a store whose own approval checks are off, so only the order's payment and the SECAs' warnings decide autoApprove#Order
    make("mantle.product.store.ProductStore", {
        productStoreId: partyId + "_STORE",
        storeName: name + " store",
        organizationPartyId: partyId,
        defaultCurrencyUomId: "USD",
        requireInventory: "N"
    })
    for (const settingTypeEnumId of [
        "PsstOrdApproveNewCust",
        "PsstOrdApproveAddrMissing",
        "PsstOrdApproveAddrNotValid",
        "PsstOrdApproveBillShipAddrDiff",
        "PsstOrdApprovePayMethNameDiff",
        "PsstOrdApprovePayMethBlacklist",
        "PsstOrdApproveContactBlacklist"
    ].filter(enumId => !!one("moqui.basic.Enumeration", {enumId})))
        make("mantle.product.store.ProductStoreSetting", {
            productStoreId: partyId + "_STORE",
            settingTypeEnumId,
            fromDate: 0,
            settingValue: "false"
        })
}
// a user, agent of the organizations, in a spec group holding the permissions and the spec's service grant
function user(kind, organizationPartyIds, permissions) {
    const id = prefix + "_" + kind.toUpperCase()
    make("mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId: id, firstName: "Approvals", lastName: kind})
    for (const organizationPartyId of organizationPartyIds)
        make("mantle.party.PartyRelationship", {
            fromPartyId: id,
            toPartyId: organizationPartyId,
            relationshipTypeEnumId: "PrtAgent",
            toRoleTypeId: "OrgInternal",
            fromDate: 0
        })
    make("moqui.security.UserGroup", {userGroupId: id, description: "Approvals " + kind})
    for (const userPermissionId of permissions)
        make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: 0})
    make("moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    make("moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: 0})
    make("moqui.security.UserGroupMember", {userId: id, userGroupId: prefix + "_GRANT", fromDate: 0})
    return id
}
function account(kind, ownerPartyId) {
    const partyId = prefix + "_ACC_" + kind.toUpperCase()
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId})
    make("mantle.party.Organization", {partyId, organizationName: "Account " + kind})
    make("mantle.party.PartyRole", {partyId, roleTypeId: "Customer"})
    return partyId
}
// A call as the user with artifact authorization on: its result, or the refusal's message (refused), in an error frame of its own.
function as(username, verb, parameters = {}) {
    login(username)
    const was = ec.artifactExecution.authzDisabled()
    ec.artifactExecution.enableAuthz()
    ec.message.pushErrors()
    try {
        const out =
            ec.service
                .sync()
                .name(verb.includes(".") ? verb : service + verb)
                .parameters(parameters)
                .requireNewTransaction(true)
                .call() || {}
        return ec.message.hasError() ? {refused: ec.message.getErrorsString()} : Object.assign({refused: ""}, out)
    } catch (error) {
        return {refused: String(error.message)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        if (was) ec.artifactExecution.disableAuthz()
        login("john.doe")
    }
}
const revision = orderId => Number(one("mantle.order.OrderHeader", {orderId}).orderRevision ?? 1)
const approvalOf = (username, orderId) => as(username, "preview#Quote", {orderId}).approval
const states = approval => Array.from(approval?.requirements || []).map(row => row.ruleTypeEnumId + ":" + row.state)
// a quote of the rep with one line of the product at an entered price
function quoteWithPrice(username, organizationPartyId, customerPartyId, unitAmount) {
    const orderId = as(username, quoteService + "create#Quote", {organizationPartyId, customerPartyId}).orderId
    const line = as(username, quoteService + "store#QuoteLine", {
        orderId,
        orderRevision: revision(orderId),
        productId: product,
        unitAmount,
        overrideReason: "Volume deal"
    })
    return {orderId, orderItemSeqId: line.orderItemSeqId}
}
// a store order of the organization for the account, placed, with an authorized payment of its total, then autoApprove#Order
function paidStoreOrder(organizationPartyId, customerPartyId) {
    return system(() => {
        const created = call("mantle.order.OrderServices.create#Order", {
            productStoreId: organizationPartyId + "_STORE",
            vendorPartyId: organizationPartyId,
            customerPartyId,
            currencyUomId: "USD"
        })
        call("mantle.order.OrderServices.create#OrderItem", {
            orderId: created.orderId,
            orderPartSeqId: created.orderPartSeqId,
            productId: product,
            itemTypeEnumId: "ItemProduct",
            quantity: 1,
            unitAmount: 100,
            requireInventory: false
        })
        call("mantle.order.OrderServices.place#Order", {orderId: created.orderId, requireInventory: false})
        const order = one("mantle.order.OrderHeader", {orderId: created.orderId})
        make("mantle.account.payment.Payment", {
            paymentTypeEnumId: "PtInvoicePayment",
            orderId: created.orderId,
            orderPartSeqId: created.orderPartSeqId,
            fromPartyId: customerPartyId,
            toPartyId: organizationPartyId,
            statusId: "PmntAuthorized",
            amount: order.grandTotal,
            amountUomId: "USD"
        })
        call("mantle.order.OrderServices.autoApprove#Order", {orderId: created.orderId})
        return {
            orderId: created.orderId,
            statusId: one("mantle.order.OrderHeader", {orderId: created.orderId}).statusId,
            warnings: Array.from(
                call("mantle.order.OrderInfoServices.check#OrderPreApprove", {orderId: created.orderId}).approveWarnings || []
            )
        }
    })
}

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            organization(orgA, "Approvals A")
            organization(orgB, "Approvals B")
            organization(orgC, "Approvals C")
            make("moqui.security.UserGroup", {userGroupId: prefix + "_GRANT", description: "Approvals spec grant"})
            make("moqui.security.ArtifactGroup", {artifactGroupId: prefix + "_SERVICES", description: "Approvals spec services"})
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: prefix + "_SERVICES",
                artifactName: "mantle\\.order\\.Sales(Quote|Approval)Services\\..*",
                artifactTypeEnumId: "AT_SERVICE",
                nameIsPattern: "Y",
                inheritAuthz: "Y"
            })
            make("moqui.security.ArtifactAuthz", {
                artifactAuthzId: prefix + "_GRANT",
                userGroupId: prefix + "_GRANT",
                artifactGroupId: prefix + "_SERVICES",
                authzTypeEnumId: "AUTHZT_ALLOW",
                authzActionEnumId: "AUTHZA_ALL"
            })
            const rep = ["SALES_VIEW", "SALES_QUOTE_EDIT"]
            users.rep = user("rep", [orgA], rep)
            users.lead = user("lead", [orgA], rep.concat(["SALES_APPROVE"]))
            users.approver = user("approver", [orgA], ["SALES_VIEW", "SALES_APPROVE"])
            users.approverB = user("approverb", [orgB], ["SALES_VIEW", "SALES_APPROVE"])
            users.repB = user("repb", [orgB], rep)
            users.admin = user("admin", [orgA, orgB], ["SALES_VIEW", "SALES_CONFIGURE"])
            // a Sales approver of every organization on no organization's staff, and one of none
            users.allOrg = user("allorg", [], ["SALES_VIEW", "SALES_APPROVE"])
            ec.resource.script("component://mr-mantle/test/AreaGrants.js").grantArea(users.allOrg, "SALES")
            users.outsider = user("outsider", [], ["SALES_VIEW", "SALES_APPROVE"])
            accounts.a = account("a", orgA)
            accounts.b = account("b", orgB)
            accounts.c = account("c", orgC)
            make("mantle.product.Product", {productId: product, productName: "Priced", productTypeEnumId: "PtService"})
            for (const vendorPartyId of [orgA, orgB])
                make("mantle.product.ProductPrice", {
                    productId: product,
                    vendorPartyId,
                    pricePurposeEnumId: "PppPurchase",
                    priceTypeEnumId: "PptCurrent",
                    fromDate: 0,
                    minQuantity: 1,
                    priceUomId: "USD",
                    price: "100"
                })
        })
    },
    cleanup() {
        login("john.doe")
    }
})

feature(
    "an organization's defaults publish as a dated successor and set a new quote's validity; its rules are its configurer's",
    {
        when() {
            const preview = as(users.admin, "store#SalesPolicy", {
                organizationPartyId: orgA,
                quoteValidityDays: "14",
                previewOnly: "Y"
            })
            const before = as(users.admin, "get#SalesPolicy", {organizationPartyId: orgA}).policy
            const first = as(users.admin, "store#SalesPolicy", {
                organizationPartyId: orgA,
                revision: before?.revision,
                quoteValidityDays: "14",
                intakeRetentionDays: "60",
                changeReason: "Two weeks"
            })
            const read = as(users.admin, "get#SalesPolicy", {organizationPartyId: orgA})
            const stale = as(users.admin, "store#SalesPolicy", {
                organizationPartyId: orgA,
                revision: "1",
                quoteValidityDays: "21",
                changeReason: "Three weeks"
            }).refused
            const unnamed = as(users.admin, "store#SalesPolicy", {
                organizationPartyId: orgA,
                quoteValidityDays: "21",
                changeReason: "Three weeks"
            }).refused
            as(users.admin, "store#SalesPolicy", {
                organizationPartyId: orgA,
                revision: read.policy.revision,
                intakeRetentionDays: "90",
                changeReason: "Keep intakes longer"
            })
            const kept = as(users.admin, "get#SalesPolicy", {organizationPartyId: orgA})
            const repRefused = as(users.rep, "store#SalesPolicy", {
                organizationPartyId: orgA,
                quoteValidityDays: "7",
                changeReason: "x"
            }).refused
            // the rules: a discount at or beyond 10 % needs an approver; a rep may not set one
            const rule = as(users.admin, "store#SalesApprovalPolicy", {
                organizationPartyId: orgA,
                purposeEnumId: "SapQuote",
                ruleTypeEnumId: "SarDiscount",
                discountPercent: "10",
                changeReason: "Discount control"
            })
            const badRule = as(users.admin, "store#SalesApprovalPolicy", {
                organizationPartyId: orgA,
                purposeEnumId: "SapQuote",
                ruleTypeEnumId: "SarAmount",
                changeReason: "No amount"
            }).refused
            const repRule = as(users.rep, "store#SalesApprovalPolicy", {
                organizationPartyId: orgA,
                purposeEnumId: "SapQuote",
                ruleTypeEnumId: "SarFreeLine",
                changeReason: "Mine"
            }).refused
            const quote = as(users.rep, quoteService + "create#Quote", {customerPartyId: accounts.a})
            const part = one("mantle.order.OrderPart", {orderId: quote.orderId, orderPartSeqId: "01"})
            const ms = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").ms
            const days = (ms(part.validThruDate) - ms(part.validFromDate)) / 86400000
            return {preview, before, first, read, stale, unnamed, kept, repRefused, rule, badRule, repRule, days}
        },
        then({preview, before, first, read, stale, unnamed, kept, repRefused, rule, badRule, repRule, days}) {
            preview.published == false
            Array.from(preview.changes).some(change => change.field == "quoteValidityDays" && change.afterText == "14")
            // the organization's first defaults are the commercial revision alone (organization()), which a successor keeps
            before.salesCommercialRevisionOnly == "Y" && before.quoteValidityDays == null
            first.published == true
            read.policy.quoteValidityDays == 14
            read.policy.changeReason == "Two weeks"
            read.commercialRevisionOnly == true
            stale.includes("REVISION_CHANGED")
            unnamed.includes("REVISION_REQUIRED")
            // the earlier defaults keep why they started, not why they ended
            kept.policy.changeReason == "Keep intakes longer" && kept.earlier[0].changeReason == "Two weeks"
            kept.policy.changedByName == kept.earlier[0].changedByName && kept.policy.changedByName != ""
            repRefused.includes("PERMISSION_DENIED")
            rule.refused == ""
            badRule.includes("THRESHOLD_REQUIRED")
            repRule.includes("PERMISSION_DENIED")
            Math.round(days) == 14
        }
    }
)

feature("an entered price over the rule waits for an approver who is not its author, at the quote's current revision", {
    when() {
        quotes.discount = quoteWithPrice(users.rep, orgA, accounts.a, "85")
        const orderId = quotes.discount.orderId
        const required = approvalOf(users.rep, orderId)
        const proposeRefused = as(users.rep, quoteService + "propose#Quote", {orderId, orderRevision: revision(orderId)}).refused
        // the approver sees the quote only once its approval is asked
        const unseen = as(users.approver, quoteService + "get#Quote", {orderId}).quoteFound
        const asked = as(users.rep, "request#QuoteApproval", {orderId, orderRevision: revision(orderId)})
        const notice = one("moqui.security.user.NotificationMessage", {
            topic: "SalesQuoteApproval",
            recordEntityName: "mantle.order.OrderHeader",
            recordId: orderId
        })
        const noticeUsers = Array.from(
            ec.entity
                .find("moqui.security.user.NotificationMessageUser")
                .condition("notificationMessageId", notice?.notificationMessageId || "_NONE_")
                .disableAuthz()
                .list()
        ).map(row => row.userId)
        const seen = as(users.approver, quoteService + "get#Quote", {orderId}).quoteFound
        // an approver who also drafts quotes sees this one to decide it, not to change it
        const leadEdit = as(users.lead, quoteService + "store#QuoteLine", {
            orderId,
            orderRevision: revision(orderId),
            orderItemSeqId: quotes.discount.orderItemSeqId,
            quantity: "3"
        }).refused
        const repDecide = as(users.rep, "decide#Quote", {orderId, orderRevision: revision(orderId)}).refused
        const otherOrg = as(users.approverB, "decide#Quote", {orderId, orderRevision: revision(orderId)}).refused
        const staleDecide = as(users.approver, "decide#Quote", {orderId, orderRevision: revision(orderId) - 1}).refused
        // a lead who approves quotes may not approve the one they priced
        quotes.own = quoteWithPrice(users.lead, orgA, accounts.a, "80")
        const selfDecide = as(users.lead, "decide#Quote", {
            orderId: quotes.own.orderId,
            orderRevision: revision(quotes.own.orderId)
        }).refused
        const approved = as(users.approver, "decide#Quote", {
            orderId,
            orderRevision: revision(orderId),
            reason: "Strategic account",
            operationKey: prefix + "-decide-1"
        })
        const again = as(users.approver, "decide#Quote", {
            orderId,
            orderRevision: revision(orderId) - 0,
            reason: "Strategic account",
            operationKey: prefix + "-decide-1"
        })
        const noticeRead = ec.entity
            .find("moqui.security.user.NotificationMessageUser")
            .condition("notificationMessageId", notice?.notificationMessageId || "_NONE_")
            .condition("viewedDate", "is-null", null)
            .disableAuthz()
            .count()
        return {
            required,
            proposeRefused,
            unseen,
            asked,
            notice,
            noticeUsers,
            seen,
            leadEdit,
            repDecide,
            otherOrg,
            staleDecide,
            selfDecide,
            approved,
            again,
            noticeRead,
            after: approvalOf(users.rep, orderId)
        }
    },
    then(r) {
        states(r.required).join() == "SarDiscount:required"
        Array.from(r.required.requirements)[0].inputsText.includes("15")
        r.proposeRefused.includes("APPROVAL_REQUIRED")
        r.unseen == false
        r.asked.notifiedCount >= 1
        r.noticeUsers.includes(users.approver)
        r.noticeUsers.includes(users.lead)
        !r.noticeUsers.includes(users.rep)
        String(r.notice.titleText).includes(quotes.discount.orderId)
        String(r.notice.titleText).includes("discount")
        // the entered price (85) is in neither, as a number of its own: an id with those digits (order 100185) is not it
        !/(^|[^0-9])85([.,]0+)?([^0-9]|$)/.test(String(r.notice.titleText))
        !/(^|[^0-9])85([.,]0+)?([^0-9]|$)/.test(String(r.notice.messageJson))
        r.seen == true
        r.leadEdit.includes("PERMISSION_DENIED")
        r.repDecide.includes("PERMISSION_DENIED")
        r.otherOrg.includes("RECORD_UNAVAILABLE")
        r.staleDecide.includes("REVISION_CHANGED")
        r.selfDecide.includes("SELF_APPROVAL")
        r.approved.approved == true
        r.again.alreadyApplied == true
        r.noticeRead == 0
        states(r.after).join() == "SarDiscount:approved"
        r.after.approved == true
    }
})

feature("a Sales approver of every organization decides a quote's step without being on its staff, and is not sent it", {
    when() {
        const {orderId} = quoteWithPrice(users.rep, orgA, accounts.a, "85")
        as(users.rep, "request#QuoteApproval", {orderId, orderRevision: revision(orderId)})
        const notice = one("moqui.security.user.NotificationMessage", {
            topic: "SalesQuoteApproval",
            recordEntityName: "mantle.order.OrderHeader",
            recordId: orderId
        })
        const noticeUsers = Array.from(
            ec.entity
                .find("moqui.security.user.NotificationMessageUser")
                .condition("notificationMessageId", notice?.notificationMessageId || "_NONE_")
                .disableAuthz()
                .list()
        ).map(row => row.userId)
        // an approver of no organization is refused; one of every organization decides
        const outsider = as(users.outsider, "decide#Quote", {orderId, orderRevision: revision(orderId)}).refused
        const allOrg = as(users.allOrg, "decide#Quote", {orderId, orderRevision: revision(orderId), reason: "Group pricing"})
        const decision = Array.from(
            ec.entity
                .find("mantle.approval.ApprovalDecision")
                .condition("decidedByUserId", users.allOrg)
                .disableAuthz()
                .list()
        )[0]
        const fact = decision ? one("mantle.sales.policy.SalesApprovalFact", {approvalDecisionId: decision.approvalDecisionId}) : null
        return {noticeUsers, outsider, allOrg, fact, after: approvalOf(users.rep, orderId)}
    },
    then({noticeUsers, outsider, allOrg, fact, after}) {
        noticeUsers.includes(users.approver)
        !noticeUsers.includes(users.allOrg)
        outsider != ""
        allOrg.refused == ""
        allOrg.approved == true
        fact.organizationPartyId == orgA
        states(after).join() == "SarDiscount:approved"
    }
})

feature("a file leaves the approval current, a line change supersedes it, and the quote proposes once approved again", {
    when() {
        const {orderId, orderItemSeqId} = quotes.discount
        const before = revision(orderId)
        system(() =>
            call("mantle.order.OrderServices.create#OrderContent", {
                orderId,
                orderContentTypeEnumId: "OctOther",
                description: "customer's spec sheet"
            })
        )
        const afterFile = {revision: revision(orderId), approval: approvalOf(users.rep, orderId)}
        as(users.rep, quoteService + "store#QuoteLine", {
            orderId,
            orderRevision: revision(orderId),
            orderItemSeqId,
            quantity: "2"
        })
        const afterLine = {revision: revision(orderId), approval: approvalOf(users.rep, orderId)}
        // the approval of the earlier revision is voided, its decision kept as history
        const superseded = ec.entity
            .find("mantle.approval.Approval")
            .condition({recordEntityName: "mantle.order.OrderHeader", recordId: orderId, approvalKindEnumId: "SapQuote"})
            .condition("statusId", "ApvVoided")
            .disableAuthz()
            .count()
        as(users.rep, "request#QuoteApproval", {orderId, orderRevision: revision(orderId)})
        as(users.approver, "decide#Quote", {orderId, orderRevision: revision(orderId)})
        const proposed = as(users.rep, quoteService + "propose#Quote", {orderId, orderRevision: revision(orderId)})
        return {before, afterFile, afterLine, superseded, proposed}
    },
    then({before, afterFile, afterLine, superseded, proposed}) {
        afterFile.revision == before
        afterFile.approval.approved == true
        afterLine.revision > before
        states(afterLine.approval).join() == "SarDiscount:required"
        superseded == 1
        proposed.refused == ""
        proposed.statusId == "OrderProposed"
    }
})

feature("a free line is the rep's where a rule will need it approved, a sales approver's elsewhere", {
    when() {
        // B's only rule is an amount, which does not meet a free line
        as(users.admin, "store#SalesApprovalPolicy", {
            organizationPartyId: orgB,
            purposeEnumId: "SapQuote",
            ruleTypeEnumId: "SarAmount",
            thresholdAmount: "10000",
            currencyUomId: "USD",
            changeReason: "Large quotes"
        })
        const orderId = as(users.repB, quoteService + "create#Quote", {
            organizationPartyId: orgB,
            customerPartyId: accounts.b
        }).orderId
        quotes.freeB = orderId
        const free = {orderId, productId: product, freeLine: "Y", overrideReason: "Sample"}
        const uncovered = as(
            users.repB,
            quoteService + "store#QuoteLine",
            Object.assign({orderRevision: revision(orderId)}, free)
        ).refused
        as(users.admin, "store#SalesApprovalPolicy", {
            organizationPartyId: orgB,
            purposeEnumId: "SapQuote",
            ruleTypeEnumId: "SarFreeLine",
            changeReason: "Samples need approval"
        })
        const covered = as(users.repB, quoteService + "store#QuoteLine", Object.assign({orderRevision: revision(orderId)}, free))
        // A's discount rule meets a free line of a priced product (100 % under its calculated price)
        const orderA = as(users.rep, quoteService + "create#Quote", {customerPartyId: accounts.a}).orderId
        const coveredA = as(
            users.rep,
            quoteService + "store#QuoteLine",
            Object.assign({}, free, {orderId: orderA, orderRevision: revision(orderA)})
        )
        return {uncovered, covered, approval: approvalOf(users.repB, orderId), coveredA, approvalA: approvalOf(users.rep, orderA)}
    },
    then({uncovered, covered, approval, coveredA, approvalA}) {
        uncovered.includes("FREE_LINE_DENIED")
        covered.refused == ""
        states(approval).join() == "SarFreeLine:required"
        coveredA.refused == ""
        states(approvalA).join() == "SarDiscount:required"
    }
})

feature("deciding the notice decides the steps it asked for, never one set after it was sent, which is asked for next", {
    when() {
        const orderId = quotes.freeB
        as(users.repB, "request#QuoteApproval", {orderId, orderRevision: revision(orderId)})
        const notice = one("moqui.security.user.NotificationMessage", {
            topic: "SalesQuoteApproval",
            recordEntityName: "mantle.order.OrderHeader",
            recordId: orderId
        })
        // a discount rule set after the notice was sent meets the free line too (100 % under its calculated price)
        as(users.admin, "store#SalesApprovalPolicy", {
            organizationPartyId: orgB,
            purposeEnumId: "SapQuote",
            ruleTypeEnumId: "SarDiscount",
            discountPercent: "10",
            changeReason: "Discount control"
        })
        // the rule is asked for on the waiting approval at the same revision (R14), and its notice goes out
        const beforeDecide = states(approvalOf(users.repB, orderId))
        const decided = as(users.approverB, "approve#QuoteMessage", {
            recordEntityName: "mantle.order.OrderHeader",
            recordId: orderId,
            message: JSON.parse(notice.messageJson)
        })
        const afterDecide = approvalOf(users.repB, orderId)
        // the rep has nothing more to ask; the newest notice names the discount's step alone, which deciding it decides
        const askedAgain = as(users.repB, "request#QuoteApproval", {orderId, orderRevision: revision(orderId)}).refused
        const latest = Array.from(
            ec.entity
                .find("moqui.security.user.NotificationMessage")
                .condition({topic: "SalesQuoteApproval", recordEntityName: "mantle.order.OrderHeader", recordId: orderId})
                .orderBy(["-sentDate", "-notificationMessageId"])
                .disableAuthz()
                .list()
        )[0]
        const latestMessage = JSON.parse(latest.messageJson)
        const discountStep = Array.from(afterDecide.requirements).find(row => row.ruleTypeEnumId == "SarDiscount").approvalStepId
        const second = as(users.approverB, "approve#QuoteMessage", {
            recordEntityName: "mantle.order.OrderHeader",
            recordId: orderId,
            message: latestMessage
        })
        const after = approvalOf(users.repB, orderId)
        // a next version of the discount rule that changes its percent alone is another rule (its meaning is the rule's own
        // facts too): the approval of the earlier one does not stand for it
        const discountRule = Array.from(after.requirements).find(row => row.ruleTypeEnumId == "SarDiscount").approvalPolicyId
        const ruleRow = one("mantle.approval.ApprovalPolicy", {approvalPolicyId: discountRule})
        as(users.admin, "store#SalesApprovalPolicy", {
            approvalPolicyId: discountRule,
            revision: String(ec.user.timestampMillis(ruleRow.lastUpdatedStamp)),
            discountPercent: "5",
            changeReason: "Tighter discount control"
        })
        const changedRule = approvalOf(users.repB, orderId)
        return {
            beforeDecide,
            decided,
            afterDecide,
            askedAgain,
            latestSteps: Array.from(latestMessage.approvalStepIds || []),
            discountStep,
            second,
            after,
            changedRule
        }
    },
    then({beforeDecide, decided, afterDecide, askedAgain, latestSteps, discountStep, second, after, changedRule}) {
        beforeDecide.join() == "SarFreeLine:requested,SarDiscount:requested"
        decided.refused == ""
        states(afterDecide).join() == "SarFreeLine:approved,SarDiscount:requested"
        afterDecide.approved == false
        afterDecide.canRequest == false
        askedAgain.includes("APPROVAL_REQUESTED")
        latestSteps.length == 1 && latestSteps[0] == discountStep
        second.refused == ""
        states(after).join() == "SarFreeLine:approved,SarDiscount:approved"
        after.approved == true
        !states(changedRule).includes("SarDiscount:approved")
        states(changedRule).includes("SarFreeLine:approved")
        changedRule.approved == false
    }
})

feature("asked again after one rule's refusal, the other rule's approval at the same revision stands and only the refused one waits", {
    when() {
        // B's free-line and discount rules both meet a free line
        const orderId = as(users.repB, quoteService + "create#Quote", {organizationPartyId: orgB, customerPartyId: accounts.b})
            .orderId
        as(users.repB, quoteService + "store#QuoteLine", {
            orderId,
            orderRevision: revision(orderId),
            productId: product,
            freeLine: "Y",
            overrideReason: "Sample"
        })
        as(users.repB, "request#QuoteApproval", {orderId, orderRevision: revision(orderId)})
        const asked = approvalOf(users.repB, orderId)
        const ruleOf = type => Array.from(asked.requirements).find(row => row.ruleTypeEnumId == type).approvalPolicyId
        const approvedFree = as(users.approverB, "decide#Quote", {
            orderId,
            orderRevision: revision(orderId),
            approvalPolicyId: ruleOf("SarFreeLine")
        }).refused
        const refusedDiscount = as(users.approverB, "decide#Quote", {
            orderId,
            orderRevision: revision(orderId),
            approvalPolicyId: ruleOf("SarDiscount"),
            decision: "refuse",
            reason: "Too deep a discount"
        }).refused
        const refused = approvalOf(users.repB, orderId)
        // the approver who refused does not undo it by approving: only the requester asks again
        const undo = as(users.approverB, "decide#Quote", {
            orderId,
            orderRevision: revision(orderId),
            approvalPolicyId: ruleOf("SarDiscount")
        }).refused
        const reasked = as(users.repB, "request#QuoteApproval", {orderId, orderRevision: revision(orderId)}).refused
        const again = approvalOf(users.repB, orderId)
        const approvedDiscount = as(users.approverB, "decide#Quote", {
            orderId,
            orderRevision: revision(orderId),
            approvalPolicyId: ruleOf("SarDiscount")
        }).refused
        // who asked hears of the refusal and why, and of the approval that leaves nothing open, not of the first of two
        const told = system(() =>
            Array.from(
                ec.entity
                    .find("moqui.security.user.NotificationMessage")
                    .condition({topic: "SalesQuoteDecision", recordId: orderId})
                    .orderBy(["sentDate", "notificationMessageId"])
                    .list()
            ).map(row => ({
                title: String(row.titleText),
                userIds: Array.from(
                    ec.entity
                        .find("moqui.security.user.NotificationMessageUser")
                        .condition("notificationMessageId", row.notificationMessageId)
                        .list()
                ).map(user => user.userId)
            }))
        )
        const after = approvalOf(users.repB, orderId)
        return {approvedFree, refusedDiscount, refused, undo, reasked, again, approvedDiscount, told, after}
    },
    then({approvedFree, refusedDiscount, refused, undo, reasked, again, approvedDiscount, told, after}) {
        told.length == 2 && told.every(notice => notice.userIds.join() == users.repB)
        told[0].title.includes("refused by") && told[0].title.endsWith(": Too deep a discount")
        told[1].title.includes("approved by")
        undo.includes("REFUSED")
        approvedFree == ""
        refusedDiscount == ""
        states(refused).includes("SarDiscount:refused")
        reasked == ""
        states(again).join() == "SarFreeLine:approved,SarDiscount:requested"
        approvedDiscount == ""
        states(after).join() == "SarFreeLine:approved,SarDiscount:approved"
        after.approved == true
    }
})

feature("with the approval setting off a Sales order rule stops autoApprove#Order and not a person's approve#Order", {
    when() {
        as(users.admin, "store#SalesApprovalPolicy", {
            organizationPartyId: orgA,
            purposeEnumId: "SapOrder",
            ruleTypeEnumId: "SarAmount",
            thresholdAmount: "50",
            currencyUomId: "USD",
            changeReason: "Orders over 50 are approved by a person"
        })
        const ruled = paidStoreOrder(orgA, accounts.a)
        system(() => call("mantle.order.OrderServices.approve#Order", {orderId: ruled.orderId}))
        const approvedByPerson = one("mantle.order.OrderHeader", {orderId: ruled.orderId}).statusId
        // an organization with no Sales rule approves as before
        const plain = paidStoreOrder(orgC, accounts.c)
        return {ruled, approvedByPerson, plain}
    },
    then({ruled, approvedByPerson, plain}) {
        ruled.statusId == "OrderPlaced"
        ruled.warnings.some(warning => warning.startsWith("Sales order approval needed"))
        // the warning names the rule, never its threshold or the order's amounts
        !ruled.warnings.some(warning => warning.startsWith("Sales") && warning.includes("$"))
        approvedByPerson == "OrderApproved"
        plain.statusId == "OrderApproved"
        !plain.warnings.some(warning => warning.startsWith("Sales"))
    }
})

feature(
    "a manager who raised a team quote's quantities past an amount rule does not approve it; another approver does (SEC-BAP-113)",
    {
        when() {
            const manager = system(() =>
                user("managerb", [orgB], ["SALES_VIEW", "SALES_QUOTE_EDIT", "SALES_TEAM_VIEW", "SALES_APPROVE"])
            )
            const orderId = as(users.repB, quoteService + "create#Quote", {
                organizationPartyId: orgB,
                customerPartyId: accounts.b
            }).orderId
            const line = as(users.repB, quoteService + "store#QuoteLine", {
                orderId,
                orderRevision: revision(orderId),
                productId: product,
                quantity: "1"
            })
            const raised = as(manager, quoteService + "store#QuoteLine", {
                orderId,
                orderRevision: revision(orderId),
                orderItemSeqId: line.orderItemSeqId,
                quantity: "200"
            })
            const asked = as(users.repB, "request#QuoteApproval", {orderId, orderRevision: revision(orderId)})
            const editorDecides = as(manager, "decide#Quote", {orderId, orderRevision: revision(orderId)}).refused
            // a refusal between does not make the editor an approver (SEC-BAP-113 review)
            const refusedFirst = as(users.approverB, "decide#Quote", {
                orderId,
                orderRevision: revision(orderId),
                decision: "refuse",
                reason: "Too large"
            })
            as(users.repB, "request#QuoteApproval", {orderId, orderRevision: revision(orderId)})
            const editorAfterRefusal = as(manager, "decide#Quote", {orderId, orderRevision: revision(orderId)}).refused
            const approved = as(users.approverB, "decide#Quote", {orderId, orderRevision: revision(orderId)})
            return {line, raised, asked, editorDecides, refusedFirst, editorAfterRefusal, approved}
        },
        then({line, raised, asked, editorDecides, refusedFirst, editorAfterRefusal, approved}) {
            refusedFirst.refused == ""
            editorAfterRefusal.includes("SELF_APPROVAL")
            line.refused == ""
            raised.refused == ""
            asked.refused == ""
            editorDecides.includes("SELF_APPROVAL")
            approved.refused == ""
        }
    }
)

feature(
    "at the proposal a rule set after the approval is unmet; only it is asked for, its authors kept from it, the decision made kept",
    {
        when() {
            const {orderId} = quoteWithPrice(users.rep, orgA, accounts.a, "85")
            as(users.rep, "request#QuoteApproval", {orderId, orderRevision: revision(orderId)})
            // the lead approves the discount: not an author of this quote
            const byLead = as(users.lead, "decide#Quote", {orderId, orderRevision: revision(orderId)})
            // a floor rule set since: the product's cost is not known, so the line needs it too
            const floor = as(users.admin, "store#SalesApprovalPolicy", {
                organizationPartyId: orgA,
                purposeEnumId: "SapQuote",
                ruleTypeEnumId: "SarPriceFloor",
                changeReason: "Price floors"
            })
            const proposeRefused = as(users.rep, quoteService + "propose#Quote", {
                orderId,
                orderRevision: revision(orderId)
            }).refused
            const atAction = states(approvalOf(users.rep, orderId))
            const asked = as(users.rep, "request#QuoteApproval", {orderId, orderRevision: revision(orderId)})
            const approval = one("mantle.approval.Approval", {
                recordEntityName: "mantle.order.OrderHeader",
                recordId: orderId,
                approvalKindEnumId: "SapQuote"
            })
            const steps = Array.from(
                ec.entity.find("mantle.approval.ApprovalStep").condition("approvalId", approval.approvalId).disableAuthz().list()
            )
            // each step keeps who wrote what it covers: the rep, who priced the line and owns the quote
            const contributors = steps.map(step =>
                Array.from(
                    ec.entity
                        .find("mantle.approval.ApprovalStepContributor")
                        .condition("approvalStepId", step.approvalStepId)
                        .disableAuthz()
                        .list()
                ).map(row => row.userId)
            )
            const repDecides = as(users.rep, "decide#Quote", {orderId, orderRevision: revision(orderId)}).refused
            const byApprover = as(users.approver, "decide#Quote", {orderId, orderRevision: revision(orderId)})
            const decisions = ec.entity
                .find("mantle.approval.ApprovalDecision")
                .condition("approvalId", approval.approvalId)
                .disableAuthz()
                .count()
            const proposed = as(users.rep, quoteService + "propose#Quote", {orderId, orderRevision: revision(orderId)})
            as(users.admin, "store#SalesApprovalPolicy", {
                approvalPolicyId: floor.approvalPolicyId,
                revision: String(
                    Number(one("mantle.approval.ApprovalPolicy", {approvalPolicyId: floor.approvalPolicyId}).lastUpdatedStamp)
                ),
                endPolicy: "Y",
                changeReason: "Spec done"
            })
            return {
                byLead,
                proposeRefused,
                atAction,
                asked,
                steps: steps.length,
                contributors,
                repDecides,
                byApprover,
                decisions,
                proposed
            }
        },
        then({byLead, proposeRefused, atAction, asked, steps, contributors, repDecides, byApprover, decisions, proposed}) {
            byLead.refused == "" && byLead.approved == true
            proposeRefused.includes("APPROVAL_REQUIRED")
            atAction.join() == "SarDiscount:approved,SarPriceFloor:required"
            asked.refused == ""
            steps == 2
            contributors.every(userIds => userIds.includes(users.rep) && !userIds.includes(users.lead))
            repDecides.includes("PERMISSION_DENIED")
            byApprover.refused == "" && byApprover.decidedCount == 1 && byApprover.approved == true
            decisions == 2
            proposed.refused == "" && proposed.statusId == "OrderProposed"
        }
    }
)

feature("an order line keeps its calculated price, and an entered one who entered it, whichever service adds the line", {
    when() {
        login("john.doe")
        const O = "mantle.order.OrderServices."
        const run = (verb, parameters) => system(() => call(O + verb, parameters))
        const {orderId, orderPartSeqId} = run("create#Order", {
            vendorPartyId: orgA,
            customerPartyId: accounts.a,
            currencyUomId: "USD"
        })
        const add = unitAmount =>
            run("create#OrderItem", {
                orderId,
                orderPartSeqId,
                productId: product,
                itemTypeEnumId: "ItemProduct",
                quantity: 1,
                unitAmount
            })
        const itemOf = out => one("mantle.order.OrderItem", {orderId, orderItemSeqId: out.orderItemSeqId})
        const calculated = itemOf(add(null)),
            entered = itemOf(add("90"))
        run("update#OrderItem", {
            orderId,
            orderItemSeqId: calculated.orderItemSeqId,
            itemDescription: "Renamed"
        })
        return {calculated, entered, renamed: itemOf(calculated), userId: ec.user.userId}
    },
    then({calculated, entered, renamed, userId}) {
        toDecimal(calculated.unitAmount).toNumber() == 100 && toDecimal(calculated.calculatedUnitAmount).toNumber() == 100
        !["manual", "free"].includes(calculated.priceSource)
        renamed.itemDescription == "Renamed" && renamed.priceSource == calculated.priceSource
        toDecimal(entered.unitAmount).toNumber() == 90 && toDecimal(entered.calculatedUnitAmount).toNumber() == 100
        entered.priceSource == "manual" && entered.priceOverrideUserId == userId
    }
})

feature("an order rule on discounts reads a line's price, selected amount and quantity: list price passes, a discount line waits", {
    when() {
        const measured = prefix + "_MEASURED"
        return system(() => {
            make("mantle.product.Product", {
                productId: measured,
                productName: "Sold by the metre",
                productTypeEnumId: "PtService",
                amountRequire: "Y"
            })
            make("mantle.product.ProductPrice", {
                productId: measured,
                vendorPartyId: orgA,
                pricePurposeEnumId: "PppPurchase",
                priceTypeEnumId: "PptCurrent",
                fromDate: 0,
                minQuantity: 1,
                priceUomId: "USD",
                price: "10"
            })
            call(service + "store#SalesApprovalPolicy", {
                organizationPartyId: orgA,
                purposeEnumId: "SapOrder",
                ruleTypeEnumId: "SarDiscount",
                discountPercent: "10",
                changeReason: "Order discounts"
            })
            const O = "mantle.order.OrderServices."
            const {orderId, orderPartSeqId} = call(O + "create#Order", {
                vendorPartyId: orgA,
                customerPartyId: accounts.a,
                currencyUomId: "USD"
            })
            const line = {orderId, orderPartSeqId, quantity: 2}
            call(O + "create#OrderItem", Object.assign({productId: measured, itemTypeEnumId: "ItemProduct", selectedAmount: 3}, line))
            const discountsOf = () => {
                const order = one("mantle.order.OrderHeader", {orderId})
                const part = one("mantle.order.OrderPart", {orderId, orderPartSeqId})
                return ec.resource
                    .script("component://mr-mantle/service/mantle/order/SalesApprovals.js")
                    .orderRequirements(order, part)
                    .filter(row => row.ruleTypeEnumId === "SarDiscount")
            }
            const total = one("mantle.order.OrderHeader", {orderId}).grandTotal
            const atList = discountsOf().length
            call(
                O + "create#OrderItem",
                Object.assign({itemTypeEnumId: "ItemDiscount", itemDescription: "Agreed discount", unitAmount: -5}, line)
            )
            return {
                total,
                atList,
                discounted: one("mantle.order.OrderHeader", {orderId}).grandTotal,
                waiting: discountsOf().map(row => row.state)
            }
        })
    },
    then({total, atList, discounted, waiting}) {
        toDecimal(total).toNumber() == 60 && atList == 0
        toDecimal(discounted).toNumber() == 50 && waiting.join() == "required"
    }
})

// a piece costs 12, so a box of four costs 48: sold at 40 it is under its floor, at 50 it is not
feature("a price floor holds the price of a box against the cost of its pieces", {
    when() {
        const box = prefix + "_BOX4"
        const [price, floor] = [quoteWithPrice(users.rep, orgA, accounts.a, "40"), as(users.admin, "store#SalesApprovalPolicy", {
            organizationPartyId: orgA,
            purposeEnumId: "SapQuote",
            ruleTypeEnumId: "SarPriceFloor",
            changeReason: "Price floors"
        })]
        const line = {orderId: price.orderId, orderItemSeqId: price.orderItemSeqId}
        const floorAt = unitAmount => {
            system(() => call("update#mantle.order.OrderItem", {...line, productId: box, quantityUomId: box, unitAmount}))
            return states(approvalOf(users.rep, price.orderId)).filter(state => state.startsWith("SarPriceFloor"))
        }
        system(() => {
            call("create#moqui.basic.Uom", {uomId: box, abbreviation: "bx4", uomTypeEnumId: "UT_OTHER_MEASURE"})
            call("create#moqui.basic.UomConversion", {uomId: box, toUomId: "OTH_ea", conversionFactor: 4})
            call("create#mantle.product.Product", {productId: box, productName: "Sold by the box", productTypeEnumId: "PtAsset",
                assetTypeEnumId: "AstTpInventory", amountUomId: "OTH_ea"})
            call("create#mantle.product.cost.ProductStandardCost", {productId: box, organizationPartyId: orgA, statusId: "PscApproved",
                unitCost: 12, priceUomId: "USD", fromDate: new Date(Date.now() - 86400000)})
        })
        const [under, over] = [floorAt(40), floorAt(50)]
        as(users.admin, "store#SalesApprovalPolicy", {
            approvalPolicyId: floor.approvalPolicyId,
            revision: String(Number(one("mantle.approval.ApprovalPolicy", {approvalPolicyId: floor.approvalPolicyId}).lastUpdatedStamp)),
            endPolicy: "Y",
            changeReason: "Spec done"
        })
        return {floor, under, over}
    },
    then({floor, under, over}) {
        floor.refused == ""
        under == ["SarPriceFloor:required"]
        over == []
    }
})
