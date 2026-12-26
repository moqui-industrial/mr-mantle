// Purchase agreements (impl-purchasing P13; design-purchasing §7 Agreements and AgreementDetail, F10): a buyer's blanket
// agreement with its item's quantity and value caps, tolerance and price, approved through decide#PurchaseApproval with the
// agreement as source (the activation, the approved revision and its PDF as AgreementContent; a template refused); releases at
// the agreement's price within the caps, one over the remaining value refused beyond the tolerance and one within it passing, a
// cancelled line giving its quantity back; a changed cap counted as a revision that takes no release until approved (its
// history and print as of a time are acceptance's PurchaseAgreementWalk); a released line raised past its release, the
// agreement's price changed through store#ProductPrice, an item without the agreement's price and an expired agreement
// refused.
// Standalone: a spec-local organization, supplier, product, buyer and approver, with artifact authorization disabled (the
// rules are the services' own permission checks).
// Run: ./moq test mr-mantle --spec PurchaseAgreements
const prefix = "PUR_AGR_SPEC"
const org = prefix + "_ORG",
    otherOrg = prefix + "_OTHER_ORG",
    supplier = prefix + "_SUPPLIER",
    product = prefix + "_PRODUCT",
    since = "2000-01-01T00:00:00Z"
const A = "mantle.party.AgreementServices.",
    P = "mantle.order.PurchaseServices."
const find = (entity, conditions = {}) => ec.entity.find(entity).condition(conditions).disableAuthz()
const one = (entity, conditions) => find(entity, conditions).one()
// an agreement at the revision an approver is shown, which a decision names
const shown = agreementId => ({
    agreementId,
    agreementRevision: Number(one("mantle.party.agreement.Agreement", {agreementId}).agreementRevision ?? 1)
})
const rows = (entity, conditions) => Array.from(find(entity, conditions).list())
const now = () => Number(ec.user.nowTimestamp)
const state = {}

// a call as a user: its result with its error text ("" when it succeeds), in its own transaction
function run(username, service, parameters) {
    login(username)
    ec.artifactExecution.disableAuthz()
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
function user(kind, permissions, organizationPartyId = org) {
    const id = prefix + "_" + kind
    call("create#moqui.security.UserGroup", {userGroupId: id, description: "Purchase agreement " + kind})
    for (const permission of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId: permission, fromDate: since})
    call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId: id, firstName: "Agreement", lastName: kind})
    call("create#mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtAgent",
        fromPartyId: id,
        toPartyId: organizationPartyId,
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
    call("create#moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA",
        timeZone: ec.user.userAccount?.timeZone || "America/Chicago"
    })
    call("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: since})
    return id
}
function organization(partyId, name, roleTypeId, ownerPartyId) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: ownerPartyId || null})
    call("create#mantle.party.Organization", {partyId, organizationName: name})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
// an approved blanket agreement of 100 units capped at 1,000.00 with a 10% tolerance, at 8.00 a unit
function approvedAgreement(extra = {}, itemExtra = {}) {
    const created = run(
        state.buyer,
        A + "store#PurchaseAgreement",
        Object.assign({organizationPartyId: org, otherPartyId: supplier, currencyUomId: "USD", fromDate: since}, extra)
    )
    const item = run(
        state.buyer,
        A + "store#AgreementItem",
        Object.assign(
            {
                agreementId: created.agreementId,
                productId: product,
                quantity: 100,
                amountCap: 1000,
                releaseTolerancePercent: 10,
                price: 8
            },
            itemExtra
        )
    )
    const decided = run(state.approver, P + "decide#PurchaseApproval", shown(created.agreementId))
    return {agreementId: created.agreementId, agreementItemSeqId: item.agreementItemSeqId, created, item, decided}
}
const agreementOf = agreementId => one("mantle.party.agreement.Agreement", {agreementId})
// wait for the clock to move on, so a change after a time is after it
function tick() {
    const start = now()
    while (now() <= start + 2) {}
    return now()
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(org, "Purchase Agreement Spec Org", "OrgInternal")
        organization(otherOrg, "Purchase Agreement Spec Other Org", "OrgInternal")
        organization(supplier, "Agreement Spec Supplier", "Supplier", org)
        call("create#mantle.product.Product", {
            productId: product,
            productName: product,
            productTypeEnumId: "PtAsset",
            assetTypeEnumId: "AstTpInventory",
            amountUomId: "OTH_ea",
            ownerPartyId: org,
            statusId: "PrdActive"
        })
        // the supplier's own price, which the agreement's price takes over for its releases
        call("create#mantle.product.ProductPrice", {
            productId: product,
            vendorPartyId: supplier,
            pricePurposeEnumId: "PppPurchase",
            priceTypeEnumId: "PptCurrent",
            fromDate: since,
            minQuantity: 1,
            price: 9.5,
            priceUomId: "USD"
        })
        state.buyer = user("BUYER", ["PURCHASE_ORDER_EDIT", "SUPPLIER_PRICE_VIEW"])
        state.approver = user("APPROVER", ["PURCHASE_APPROVE", "PURCHASE_ORDER_APPROVE", "SUPPLIER_PRICE_VIEW"])
        state.reader = user("READER", ["SUPPLIER_PRICE_VIEW"])
        state.other = user("OTHER", ["PURCHASE_ORDER_EDIT", "PURCHASE_APPROVE"], otherOrg)
    },
    cleanupSpec() {
        ec.message.clearErrors()
        login("john.doe")
    }
})

feature(
    "a buyer stores a blanket agreement; a non-holder and another organization are refused; an approver activates it and its PDF is stored; a template is neither approved nor released",
    {
        when() {
            const refused = run(state.reader, A + "store#PurchaseAgreement", {organizationPartyId: org, otherPartyId: supplier})
            const otherOrganization = run(state.other, A + "store#PurchaseAgreement", {
                organizationPartyId: org,
                otherPartyId: supplier
            })
            const made = approvedAgreement({description: "Blanket for widgets"})
            const otherDecides = run(state.other, P + "decide#PurchaseApproval", shown(made.agreementId))
            const template = run(state.buyer, A + "store#PurchaseAgreement", {
                organizationPartyId: org,
                otherPartyId: supplier,
                currencyUomId: "USD",
                isTemplate: "Y"
            })
            run(state.buyer, A + "store#AgreementItem", {agreementId: template.agreementId, productId: product, price: 7})
            // its signers are the two parties and their people, its products the organization's or shared, its currency a currency
            const change = fields =>
                run(state.buyer, A + "store#PurchaseAgreement", {agreementId: template.agreementId, ...fields}).error
            const otherProduct = product + "_OTHER"
            call("create#mantle.product.Product", {productId: otherProduct, productName: otherProduct, ownerPartyId: otherOrg})
            const choices = {
                signers: [state.approver, supplier, state.other].map(partyId => change({parties: [{partyId}]})),
                currency: change({currencyUomId: "OTH_ea"}),
                product: run(state.buyer, A + "store#AgreementItem", {agreementId: template.agreementId, productId: otherProduct})
                    .error
            }
            const templateDecided = run(state.approver, P + "decide#PurchaseApproval", shown(template.agreementId))
            const templateRelease = run(state.buyer, A + "release#PurchaseAgreement", {
                agreementId: template.agreementId,
                agreementItemSeqId: "01",
                quantity: 1
            })
            call("update#mantle.party.agreement.Agreement", {agreementId: template.agreementId, customFields: {pagIncoterm: "DAP"}})
            const fromTemplate = run(state.buyer, A + "store#PurchaseAgreement", {
                organizationPartyId: org,
                templateAgreementId: template.agreementId,
                fromDate: since
            })
            const balance = run(state.buyer, A + "get#ReleaseBalance", {agreementId: template.agreementId})
            // the approved PDF as the records drive asks for it: a buyer reads the prices it shows
            const contents = rows("mantle.record.RecordContent", {
                recordEntityName: "mantle.party.agreement.Agreement",
                recordId: made.agreementId
            })
            const drive = run(state.buyer, "mantle.party.CommunicationServices.get#RecordLinkInfo", {
                recordEntityName: "mantle.party.agreement.Agreement",
                recordId: made.agreementId,
                checkOnly: true,
                recordFile: "content_" + contents[0]?.recordContentId
            })
            return {
                refused,
                otherOrganization,
                made,
                otherDecides,
                agreement: agreementOf(made.agreementId),
                contents,
                drive,
                templateDecided,
                templateRelease,
                choices,
                copiedItems: rows("mantle.party.agreement.AgreementItem", {agreementId: fromTemplate.agreementId}),
                copiedPrices: rows("mantle.product.ProductPrice", {agreementId: fromTemplate.agreementId}),
                copy: agreementOf(fromTemplate.agreementId),
                balance
            }
        },
        then(r) {
            r.refused.error.includes("PERMISSION_DENIED")
            r.otherOrganization.error.includes("RECORD_UNAVAILABLE")
            r.made.created.error == ""
            r.made.item.error == ""
            r.otherDecides.error.includes("RECORD_UNAVAILABLE")
            r.made.decided.error == ""
            r.made.decided.statusId == "AgmStActive"
            r.agreement.agreementTypeEnumId == "AgrPurchase"
            Number(r.agreement.approvedRevision) == Number(r.agreement.agreementRevision)
            r.contents.length == 1
            r.contents[0].contentTypeEnumId == "AcntApprovedVersion"
            r.contents[0].contentLocation.includes("/agreement/" + r.made.agreementId + "/content_")
            r.drive.fileRule == true
            r.drive.recordVisible == true
            r.templateDecided.error.includes("TEMPLATE_NO_APPROVAL")
            r.templateRelease.error.includes("TEMPLATE_NO_RELEASE")
            r.choices.signers[0] == "" && r.choices.signers[1] == "" && r.choices.signers[2].includes("PARTY_INVALID")
            r.choices.currency.includes("CURRENCY_INVALID")
            r.choices.product.includes("PRODUCT_REQUIRED") && !r.choices.product.includes("_OTHER")
            r.copy.statusId == "AgmStDraft"
            r.copy.isTemplate == "N"
            r.copy.customFields.pagIncoterm == "DAP"
            r.copiedItems.length == 1
            r.copiedPrices.length == 1
            r.balance.balance.template == true
            r.balance.balance.itemBalances.length == 0
        }
    }
)

feature(
    "releases make draft purchase order lines at the agreement's price; one over the remaining value is refused, one within the tolerance passes, and what is cancelled of a line is given back",
    {
        when() {
            // the value cap (600.00, 75 units) is the tighter one; with 10% it allows 660.00
            const made = approvedAgreement({}, {amountCap: 600})
            const release = quantity =>
                run(state.buyer, A + "release#PurchaseAgreement", {
                    agreementId: made.agreementId,
                    agreementItemSeqId: made.agreementItemSeqId,
                    quantity
                })
            const first = release(60)
            const second = release(5)
            const over = release(30)
            const withinTolerance = release(15)
            const line = one("mantle.order.OrderItem", {orderId: first.orderId, orderItemSeqId: first.orderItemSeqId})
            // two of the second order's five cancelled: those two are given back
            call("mantle.order.OrderServices.cancel#OrderItem", {
                orderId: second.orderId,
                orderItemSeqId: second.orderItemSeqId,
                cancelQuantity: 2
            })
            const balance = run(state.buyer, A + "get#ReleaseBalance", {agreementId: made.agreementId}).balance
            const reader = run(state.reader, A + "get#ReleaseBalance", {agreementId: made.agreementId})
            return {first, second, over, withinTolerance, line, balance, reader}
        },
        then(r) {
            r.first.error == ""
            r.first.unitAmount == 8
            r.first.amount == 480
            r.line.unitAmount == 8
            r.line.isModifiedPrice == "N"
            one("mantle.order.OrderHeader", {orderId: r.first.orderId}).statusId == "OrderOpen"
            r.second.error == ""
            r.over.error.includes("RELEASE_OVER_VALUE")
            r.withinTolerance.error == ""
            r.withinTolerance.overCap == true
            r.balance.releaseRows.length == 3
            r.balance.itemBalances[0].releasedQuantity == 78
            r.balance.itemBalances[0].remainingQuantity == 22
            r.reader.error.includes("PERMISSION_DENIED")
        }
    }
)

feature(
    "a changed cap counts the revision and takes no release until its approval; a released line takes no more than its release; the agreement's price changes only on the agreement; an item without it and an expired agreement take no release",
    {
        when() {
            const made = approvedAgreement()
            const released = run(state.buyer, A + "release#PurchaseAgreement", {
                agreementId: made.agreementId,
                agreementItemSeqId: made.agreementItemSeqId,
                quantity: 10
            })
            // the released draft line raised past its release, or priced above it (P13 review)
            const raised = run(state.buyer, P + "store#PurchaseOrderItem", {
                orderId: released.orderId,
                orderItemSeqId: released.orderItemSeqId,
                quantity: 500
            })
            const repriced = run(state.buyer, P + "store#PurchaseOrderItem", {
                orderId: released.orderId,
                orderItemSeqId: released.orderItemSeqId,
                unitAmount: 20
            })
            const lowered = run(state.buyer, P + "store#PurchaseOrderItem", {
                orderId: released.orderId,
                orderItemSeqId: released.orderItemSeqId,
                quantity: 8
            })
            // the agreement's price row through the general price service
            const priceRow = rows("mantle.product.ProductPrice", {agreementId: made.agreementId})[0]
            const generalEdit = run("john.doe", "mantle.product.PriceServices.store#ProductPrice", {
                productPriceId: priceRow.productPriceId,
                productId: product,
                price: 1,
                changeReason: "Cheaper"
            })
            const changed = run(state.buyer, A + "store#AgreementItem", {
                agreementId: made.agreementId,
                agreementItemSeqId: made.agreementItemSeqId,
                amountCap: 1500,
                changeReason: "Volume renegotiated"
            })
            const pendingRelease = run(state.buyer, A + "release#PurchaseAgreement", {
                agreementId: made.agreementId,
                agreementItemSeqId: made.agreementItemSeqId,
                quantity: 1
            })
            const notices = rows("moqui.security.user.NotificationMessage", {
                topic: "PurchaseOrderApproval",
                recordId: made.agreementId
            })
            const stale = run(state.approver, P + "decide#PurchaseApproval", {
                agreementId: made.agreementId,
                agreementRevision: made.decided.agreementRevision
            })
            // an item without the agreement's price is not released at the supplier's own price
            const unpriced = approvedAgreement({}, {price: null})
            const unpricedRelease = run(state.buyer, A + "release#PurchaseAgreement", {
                agreementId: unpriced.agreementId,
                agreementItemSeqId: unpriced.agreementItemSeqId,
                quantity: 1
            })
            // ended yesterday: no release; its order stays
            const ended = run(state.buyer, A + "store#PurchaseAgreement", {agreementId: made.agreementId, thruDate: now() - 1000})
            const expiredRelease = run(state.buyer, A + "release#PurchaseAgreement", {
                agreementId: made.agreementId,
                agreementItemSeqId: made.agreementItemSeqId,
                quantity: 1
            })
            return {
                made,
                released,
                raised,
                repriced,
                lowered,
                generalEdit,
                changed,
                pendingRelease,
                notices,
                stale,
                unpriced,
                unpricedRelease,
                ended,
                expiredRelease,
                order: one("mantle.order.OrderHeader", {orderId: released.orderId})
            }
        },
        then(r) {
            r.released.error == ""
            r.raised.error.includes("RELEASE_LINE_OVER")
            r.repriced.error.includes("RELEASE_LINE_OVER")
            r.lowered.error == ""
            r.generalEdit.error.includes("changes on the agreement")
            r.changed.error == ""
            r.changed.revised == true
            r.changed.agreementRevision == r.made.decided.agreementRevision + 1
            r.pendingRelease.error.includes("AGREEMENT_CHANGE_PENDING")
            r.notices.length >= 1
            // the agreement's own wording, taken from the message by name (a title is expanded as a script when sent)
            r.notices.every(notice => String(notice.titleText).startsWith("Approve purchase agreement " + r.made.agreementId))
            r.stale.error.includes("STALE_REVISION")
            r.unpriced.decided.error == ""
            r.unpricedRelease.error.includes("PRICE_UNAVAILABLE")
            r.ended.error == ""
            r.expiredRelease.error.includes("AGREEMENT_EXPIRED")
            r.order.statusId == "OrderOpen"
        }
    }
)

feature(
    "v5.0.0-2.3.1: an organization with no agreement rule approves an agreement by its purchase order rules; an agreement rule takes over, and each approval names its revision",
    {
        when() {
            const POLICY = "mantle.approval.ApprovalPolicy"
            const named = user("BAND", ["PURCHASE_APPROVE", "PURCHASE_ORDER_APPROVE", "SUPPLIER_PRICE_VIEW"])
            // the organization's purchase order rule: one band, decided by the user it names
            const orderRule = call("create#" + POLICY, {
                organizationPartyId: org,
                approvalKindEnumId: "PasOrder",
                fromAmount: 0,
                currencyUomId: "USD",
                sequenceNum: 1,
                approverRoleEnumId: "AprUser",
                approverUserId: named,
                fromDate: since
            }).approvalPolicyId
            const draft = () => {
                const created = run(state.buyer, A + "store#PurchaseAgreement", {
                    organizationPartyId: org,
                    otherPartyId: supplier,
                    currencyUomId: "USD",
                    fromDate: since
                })
                run(state.buyer, A + "store#AgreementItem", {
                    agreementId: created.agreementId,
                    productId: product,
                    quantity: 10,
                    amountCap: 100,
                    price: 8
                })
                return created.agreementId
            }
            const byOrderRule = draft()
            const previewed = run(state.approver, P + "preview#PurchaseApproval", {agreementId: byOrderRule}).preview
            const notNamed = run(state.approver, P + "decide#PurchaseApproval", shown(byOrderRule))
            const byNamed = run(named, P + "decide#PurchaseApproval", shown(byOrderRule))
            // an agreement rule of the organization: agreements are its alone now, any purchase approver deciding
            const agreementRule = call("create#" + POLICY, {
                organizationPartyId: org,
                approvalKindEnumId: "PasAgreement",
                sequenceNum: 1,
                approverRoleEnumId: "AprPermission",
                fromDate: since
            }).approvalPolicyId
            const byAgreementRule = draft()
            // v5.0.0-2.3.1: an approval that names no revision decides nothing
            const blind = run(state.approver, P + "decide#PurchaseApproval", {agreementId: byAgreementRule})
            const taken = run(state.approver, P + "decide#PurchaseApproval", shown(byAgreementRule))
            const decision = rows("mantle.approval.ApprovalDecision", {decidedByUserId: state.approver}).find(
                row => one("mantle.approval.Approval", {approvalId: row.approvalId}).recordId === byAgreementRule
            )
            for (const approvalPolicyId of [orderRule, agreementRule])
                call("update#" + POLICY, {approvalPolicyId, thruDate: ec.user.nowTimestamp})
            return {previewed, notNamed, byNamed, blind, taken, decision, orderRule, agreementRule}
        },
        then(r) {
            r.previewed.stepRows.length == 1
            r.previewed.stepRows[0].approvalPolicyId == r.orderRule
            r.notNamed.error != ""
            r.byNamed.error == ""
            r.byNamed.statusId == "AgmStActive"
            r.blind.error.includes("REVISION_REQUIRED")
            r.taken.error == ""
            r.taken.statusId == "AgmStActive"
            r.decision.approvalPolicyId == r.agreementRule
        }
    }
)

feature("what was sent or approved is what is printed: its text, item text and signers count a revision; who wrote since the approval does not decide", {
    when() {
        const both = user("BOTH", ["PURCHASE_ORDER_EDIT", "PURCHASE_APPROVE", "PURCHASE_ORDER_APPROVE", "SUPPLIER_PRICE_VIEW"])
        const created = run(state.buyer, A + "store#PurchaseAgreement", {
            organizationPartyId: org,
            otherPartyId: supplier,
            currencyUomId: "USD",
            fromDate: since
        })
        const agreementId = created.agreementId
        const change = (fields, by = state.buyer) => run(by, A + "store#PurchaseAgreement", {agreementId, ...fields})
        const changeItem = (fields, by = state.buyer) =>
            run(by, A + "store#AgreementItem", {agreementId, agreementItemSeqId: "01", ...fields})
        const decide = by => run(by, P + "decide#PurchaseApproval", shown(agreementId))
        run(state.buyer, A + "store#AgreementItem", {agreementId, productId: product, quantity: 10, amountCap: 100, price: 8})
        const out = {
            // drafted freely: no revision before it is sent
            drafted: [
                change({textData: "Delivered at place"}, both),
                changeItem({itemText: "Blue"}),
                change({parties: [{partyId: supplier}]})
            ].map(row => row.error || row.revised)
        }
        out.sent = run(state.buyer, A + "submit#PurchaseAgreement", {agreementId})
        out.byDraftWriter = decide(both).error
        out.betweenSteps = change({textData: "Delivered at place, unloaded"})
        out.approved = decide(state.approver)
        out.unchanged = change({textData: "Delivered at place, unloaded", description: "Widgets 2027"})
        const at = tick()
        out.counted = [
            change({textData: "Ex works"}, both),
            changeItem({itemText: "Green"}),
            change({parties: [{partyId: state.approver}]}),
            change({parties: [{partyId: state.approver}]})
        ].map(row => row.error || row.revised)
        out.pending = agreementOf(agreementId)
        out.byEarlierWriter = decide(both).error
        out.printed = run(state.buyer, A + "get#PurchaseAgreementPrint", {agreementId, asOfDate: new Date(at)}).printHtml
        out.reapproved = decide(state.approver)
        // the history keeps the first 4000 characters of a text
        const long = "Long ".repeat(1000)
        change({textData: long})
        const longRevision = decide(state.approver).agreementRevision
        const whileLong = tick()
        change({textData: "Ex works"})
        decide(state.approver)
        const printedAt = asOfDate => run(state.buyer, A + "get#PurchaseAgreementPrint", {agreementId, asOfDate}).printHtml
        out.partly = printedAt(new Date(whileLong))
        out.wholePdf = "Agreement-" + agreementId + "-r" + longRevision + ".pdf"
        out.whole = printedAt(null)
        // what they wrote before the last approval was approved with it
        change({textData: "Ex works, packed"})
        out.byWriterOfApproved = decide(both)
        return out
    },
    then(r) {
        r.drafted == [false, false, false]
        r.sent.error == "" && r.byDraftWriter.includes("SELF_APPROVAL")
        r.betweenSteps.revised && r.betweenSteps.agreementRevision == r.sent.agreementRevision + 1
        r.approved.error == "" && r.approved.agreementRevision == r.betweenSteps.agreementRevision
        r.unchanged.error == "" && !r.unchanged.revised
        r.counted == [true, true, true, false]
        Number(r.pending.agreementRevision) == Number(r.pending.approvedRevision) + 3
        r.byEarlierWriter.includes("SELF_APPROVAL")
        r.printed.includes("unloaded") && r.printed.includes("Blue") && !r.printed.includes("Ex works")
        r.reapproved.error == ""
        r.partly.includes("not whole in this print") && r.partly.includes(r.wholePdf)
        !r.printed.includes("not whole in this print") && !r.whole.includes("not whole in this print")
        r.byWriterOfApproved.error == "" && r.byWriterOfApproved.statusId == "AgmStActive"
    }
})

feature("an agreement with an item of no limit takes the steps of the highest amounts, named in its approval; a release tolerance counts", {
    when() {
        const POLICY = "mantle.approval.ApprovalPolicy"
        const top = user("TOP", ["PURCHASE_APPROVE", "PURCHASE_ORDER_APPROVE", "SUPPLIER_PRICE_VIEW"])
        const band = (fromAmount, thruAmount, currencyUomId, approverUserId) =>
            call("create#" + POLICY, {
                organizationPartyId: org,
                approvalKindEnumId: "PasOrder",
                fromAmount,
                thruAmount,
                currencyUomId,
                sequenceNum: 1,
                approverRoleEnumId: "AprUser",
                approverUserId,
                fromDate: since
            }).approvalPolicyId
        const policyIds = [band(0, 1000, "USD", state.approver), band(1000, 5000, null, top)]
        const draft = item => {
            const agreementId = run(state.buyer, A + "store#PurchaseAgreement", {
                organizationPartyId: org,
                otherPartyId: supplier,
                currencyUomId: "USD",
                fromDate: since
            }).agreementId
            run(state.buyer, A + "store#AgreementItem", {agreementId, productId: product, price: 8, ...item})
            const {preview} = run(state.buyer, P + "preview#PurchaseApproval", {agreementId})
            return {agreementId, steps: preview.stepRows.map(row => row.approvalPolicyId), amountText: preview.amountText}
        }
        const unlimited = draft({})
        const out = {
            policyIds,
            capped: draft({amountCap: 950}),
            withTolerance: draft({amountCap: 950, releaseTolerancePercent: 10}),
            byQuantity: draft({quantity: 10}),
            unlimited,
            low: run(state.approver, P + "decide#PurchaseApproval", shown(unlimited.agreementId)).error,
            byTop: run(top, P + "decide#PurchaseApproval", shown(unlimited.agreementId))
        }
        for (const approvalPolicyId of policyIds) call("update#" + POLICY, {approvalPolicyId, thruDate: ec.user.nowTimestamp})
        return out
    },
    then(r) {
        r.capped.steps == [r.policyIds[0]] && r.byQuantity.steps == [r.policyIds[0]]
        r.withTolerance.steps == [r.policyIds[1]]
        r.unlimited.steps == [r.policyIds[1]] && r.unlimited.amountText == "no limit on item 01"
        r.low.includes("NOT_ELIGIBLE")
        r.byTop.error == "" && r.byTop.statusId == "AgmStActive"
    }
})

feature("a change of the purchase order rule an agreement is approved by reroutes the agreement's waiting approval", {
    when() {
        const POLICY = "mantle.approval.ApprovalPolicy"
        const first = user("REROUTE_A", ["PURCHASE_APPROVE", "PURCHASE_ORDER_APPROVE", "SUPPLIER_PRICE_VIEW"])
        const second = user("REROUTE_B", ["PURCHASE_APPROVE", "PURCHASE_ORDER_APPROVE", "SUPPLIER_PRICE_VIEW"])
        const orderRule = call("create#" + POLICY, {
            organizationPartyId: org,
            approvalKindEnumId: "PasOrder",
            fromAmount: 0,
            currencyUomId: "USD",
            sequenceNum: 1,
            approverRoleEnumId: "AprUser",
            approverUserId: first,
            fromDate: since
        }).approvalPolicyId
        const agreementId = run(state.buyer, A + "store#PurchaseAgreement", {
            organizationPartyId: org,
            otherPartyId: supplier,
            currencyUomId: "USD",
            fromDate: since
        }).agreementId
        run(state.buyer, A + "store#AgreementItem", {agreementId, productId: product, quantity: 10, amountCap: 100, price: 8})
        const engine = () => ec.resource.script("component://mr-mantle/service/mantle/approval/Approvals.js")
        login(state.buyer)
        ec.artifactExecution.disableAuthz()
        const asked = ec.transaction.runRequireNew(null, "The spec's agreement approval request failed", () =>
            engine().request({approvalKindEnumId: "PasAgreement", recordId: agreementId, organizationPartyId: org,
                amount: 80, currencyUomId: "USD"}))
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const approverOf = () =>
            engine().summaryOf(one("mantle.approval.Approval", {approvalId: asked.approvalId})).steps.flatMap(step =>
                step.approverPartyIds)
        const before = approverOf()
        // the order rule handed to another approver: the agreement's waiting step goes to them
        const changed = run("john.doe", P + "store#PurchaseApprovalPolicy", {
            approvalPolicyId: orderRule,
            approverUserId: second,
            changeReason: "Handed over"
        })
        const after = approverOf()
        // the reroute sent the step's notice to the new approver (a summary alone reads the rules as they are now)
        const noticeIds = rows("moqui.security.user.NotificationMessage", {recordId: agreementId}).map(row => row.notificationMessageId)
        const notified = noticeIds.length
            ? Array.from(find("moqui.security.user.NotificationMessageUser").condition("notificationMessageId", "in", noticeIds).list())
                  .map(row => row.userId)
            : []
        for (const approvalPolicyId of [orderRule, changed.approvalPolicyId].filter(Boolean))
            call("update#" + POLICY, {approvalPolicyId, thruDate: ec.user.nowTimestamp})
        return {before, changed, after, first, second, notified}
    },
    then({before, changed, after, first, second, notified}) {
        before == [first]
        changed.error == ""
        after == [second]
        notified.includes(first) && notified.includes(second)
    }
})
