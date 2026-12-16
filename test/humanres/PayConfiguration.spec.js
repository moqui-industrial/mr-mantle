// People's payroll configuration (mantle.humanres.PayrollSetupServices: components, structures and groups; PayrollLocalizationServices;
// IronStone People design §8.1, §8.4, PE-08, PE-09, PE-12; impl-people P22): a component's term checked whole (a formula of the
// framework's decimal evaluator, its currency, rounding and account mapping) and published only with examples giving their
// amounts; overlapping published terms are refused; no currency or annual divisor is assumed (dependencies, structures and groups
// are PayStructures'). Configuration needs PAYROLL_EDIT and PAYROLL_CONFIGURE
// (the P22 review's call of Nov 12, 2026); publishing takes effect on a People approval of kind PakPayrollConfig, decided by a
// payroll approver who did not draft or ask for it, and a changed draft supersedes the request (the P22 review's other call).
// Standalone: spec-local organizations, accounts, groups and users, with artifact authorization disabled (the rules are the
// services' own checks).
// Run: ./moq test mr-mantle --spec PayConfiguration
const prefix = "PAY_CFG_SPEC"
const orgA = prefix + "_A",
    orgB = prefix + "_B",
    since = "2000-01-01T00:00:00Z"
const G = "mantle.humanres.PayrollSetupServices."
const day = 24 * 60 * 60 * 1000
const state = {}

// a call as a user: its result with its error text ("" when it succeeds), in its own transaction
function run(username, service, parameters = {}) {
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
// the reason code of a refusal, or "" when the call succeeds
const code = out => (out.error ? /[A-Z][A-Z0-9_]{3,}(?=:)/.exec(out.error)?.[0] || out.error : "")
const parsed = text => {
    try {
        return JSON.parse(String(text || "{}"))
    } catch (_) {
        return {}
    }
}
const dateOf = millis => ec.l10n.format(new Date(millis), "yyyy-MM-dd")
function organization(partyId, name) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
    call("create#mantle.party.Organization", {partyId, organizationName: name})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
function account(glAccountId, glAccountClassEnumId, organizationPartyId) {
    call("create#mantle.ledger.account.GlAccount", {
        glAccountId,
        accountCode: glAccountId,
        accountName: glAccountId,
        glAccountClassEnumId
    })
    call("create#mantle.ledger.account.GlAccountOrganization", {glAccountId, organizationPartyId})
}
// a user of a spec-local group with the permissions, an agent of the organizations
function user(kind, permissions, organizationPartyIds) {
    const id = prefix + "_U_" + kind
    call("create#moqui.security.UserGroup", {userGroupId: id, description: "Pay configuration " + kind})
    for (const permission of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId: permission, fromDate: since})
    const partyId = prefix + "_P_" + kind
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId, firstName: "Pay", lastName: kind})
    for (const organizationPartyId of organizationPartyIds)
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtAgent",
            fromPartyId: partyId,
            toPartyId: organizationPartyId,
            toRoleTypeId: "OrgInternal",
            fromDate: since
        })
    call("create#moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA",
        timeZone: ec.user.userAccount?.timeZone || "America/Chicago"
    })
    call("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: since})
    return id
}
// publishing asked by the configurer and approved by the payroll approver: the publish's refusal code, else the decision's ("" when
// both succeed)
function publishApproved(service, parameters) {
    const asked = run(state.config, G + service, Object.assign({reason: "Spec"}, parameters))
    if (asked.error) return code(asked)
    const key =
        service === "publish#Structure"
            ? {payrollStructureId: parameters.payrollStructureId}
            : {payrollComponentId: parameters.payrollComponentId}
    return code(run(state.approver, G + "decide#Publication", Object.assign({decision: "approve"}, key)))
}
// a component as the configurer: created with its draft term, its examples added, published on approval; answers its id
function component(fields, examples = [], publish = true) {
    const created = run(state.config, G + "store#Component", Object.assign({organizationPartyId: orgA}, fields))
    if (created.error) throw new Error(fields.componentCode + ": " + created.error)
    let revision = created.revision
    for (const example of examples) {
        const added = run(
            state.config,
            G + "store#ComponentExample",
            Object.assign({payrollComponentId: created.payrollComponentId, expectedRevision: revision}, example)
        )
        if (added.error) throw new Error(fields.componentCode + " example: " + added.error)
        revision = added.revision
    }
    if (publish) {
        const published = publishApproved("publish#Component", {
            payrollComponentId: created.payrollComponentId,
            expectedRevision: revision
        })
        if (published) throw new Error(fields.componentCode + " publish: " + published)
    }
    return created.payrollComponentId
}
const revisionOf = payrollComponentId => run(state.config, G + "find#Components", {payrollComponentId}).component?.revision

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        state.now = ec.user.timestampMillis(ec.user.nowTimestamp)
        organization(orgA, "Pay Config Spec A")
        organization(orgB, "Pay Config Spec B")
        account(prefix + "_WAGES", "COMPENSATION", orgA)
        account(prefix + "_WITHHELD", "ACCRUED_EXPENSES", orgA)
        account(prefix + "_WAGES_B", "COMPENSATION", orgB)
        state.config = user("CONFIG", ["PEOPLE_DIRECTORY_VIEW", "PAYROLL_VIEW", "PAYROLL_EDIT", "PAYROLL_CONFIGURE"], [orgA])
        state.config2 = user(
            "CONFIG2",
            ["PEOPLE_DIRECTORY_VIEW", "PAYROLL_VIEW", "PAYROLL_EDIT", "PAYROLL_CONFIGURE", "PAYROLL_APPROVE"],
            [orgA]
        )
        state.configB = user("CONFIGB", ["PEOPLE_DIRECTORY_VIEW", "PAYROLL_VIEW", "PAYROLL_EDIT", "PAYROLL_CONFIGURE"], [orgB])
        state.operator = user("OPERATOR", ["PEOPLE_DIRECTORY_VIEW", "PAYROLL_VIEW", "PAYROLL_EDIT"], [orgA])
        // the People administrator's configuration permission no longer configures pay; an HR approver who reads no payroll
        state.hr = user("HR", ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT", "PEOPLE_CONFIGURE", "PEOPLE_REQUEST_APPROVE"], [orgA])
        state.approver = user("APPROVER", ["PEOPLE_DIRECTORY_VIEW", "PAYROLL_VIEW", "PAYROLL_APPROVE"], [orgA])
        // the salary every later feature reads: a year's salary over the periods a year, both declared inputs
        state.salary = component(
            {
                componentCode: "SALARY",
                componentName: "Salary",
                componentKindEnumId: "PckEarning",
                basisEnumId: "PcbFormula",
                formula: "round(annualSalary / periodsPerYear, 2)",
                inputNames: "annualSalary, periodsPerYear",
                currencyUomId: "USD",
                expenseGlAccountId: prefix + "_WAGES"
            },
            [{exampleName: "Monthly", inputValues: "annualSalary = 60000, periodsPerYear = 12", expectedAmount: "5000.00"}]
        )
    },
    cleanupSpec() {
        ec.message.clearErrors()
        login("john.doe")
    }
})

feature("a component's term is checked whole and published only with examples giving their amounts and its mapping", {
    when() {
        const store = (fields, username = state.config) =>
            code(
                run(
                    username,
                    G + "store#Component",
                    Object.assign({organizationPartyId: orgA, componentKindEnumId: "PckEarning", componentName: "X"}, fields)
                )
            )
        const formula = {basisEnumId: "PcbFormula", currencyUomId: "USD"}
        state.refusals = {
            noCurrency: store({componentCode: "NOCUR", basisEnumId: "PcbAmount", amount: "10"}),
            reserved: store({componentCode: "if"}),
            taken: store({componentCode: "SALARY"}),
            script: store(Object.assign({componentCode: "SCRIPT", formula: "ec.user.userId"}, formula)),
            statement: store(Object.assign({componentCode: "STMT", formula: "a = 1; b"}, formula)),
            evalCall: store(Object.assign({componentCode: "EVAL", formula: "eval(1)"}, formula)),
            itself: store(Object.assign({componentCode: "SELF", formula: "SELF + 1"}, formula)),
            statisticalPosts: store({
                componentCode: "STATPOST",
                componentKindEnumId: "PckStatistical",
                basisEnumId: "PcbFormula",
                formula: "hours",
                inputNames: "hours",
                quantityUomId: "TF_hr",
                expenseGlAccountId: prefix + "_WAGES"
            }),
            otherEmployersAccount: store(
                Object.assign({componentCode: "ACCT", formula: "1", expenseGlAccountId: prefix + "_WAGES_B"}, formula)
            ),
            rounding: store(Object.assign({componentCode: "RND", formula: "1", roundingPlaces: "2"}, formula)),
            operator: store(
                {componentCode: "OPER", basisEnumId: "PcbAmount", amount: "10", currencyUomId: "USD"},
                state.operator
            ),
            hr: store({componentCode: "HRX", basisEnumId: "PcbAmount", amount: "10", currencyUomId: "USD"}, state.hr)
        }
        // hours at a rate, rounded to cents: no example, then a wrong one, then its mapping missing, then published
        const hourly = run(state.config, G + "store#Component", {
            organizationPartyId: orgA,
            componentCode: "HOURLY",
            componentName: "Hourly pay",
            componentKindEnumId: "PckEarning",
            basisEnumId: "PcbFormula",
            formula: "hours * hourlyRate",
            inputNames: "hours,hourlyRate",
            currencyUomId: "USD",
            roundingPlaces: "2",
            roundingEnumId: "PrdNearest"
        })
        state.hourly = hourly.payrollComponentId
        const publish = (extra = {}) =>
            code(
                run(
                    state.config,
                    G + "publish#Component",
                    Object.assign(
                        {payrollComponentId: state.hourly, expectedRevision: revisionOf(state.hourly), reason: "Spec"},
                        extra
                    )
                )
            )
        const example = fields =>
            run(
                state.config,
                G + "store#ComponentExample",
                Object.assign({payrollComponentId: state.hourly, expectedRevision: revisionOf(state.hourly)}, fields)
            )
        state.noReason = publish({reason: ""})
        state.noExample = publish()
        const wrong = example({
            exampleName: "Ten hours",
            inputValues: "hours = 10, hourlyRate = 20.555",
            expectedAmount: "205.00"
        })
        state.wrongExample = publish()
        example({payrollComponentExampleId: wrong.payrollComponentExampleId, expectedAmount: "205.55"})
        state.noMapping = publish()
        run(state.config, G + "store#Component", {
            payrollComponentId: state.hourly,
            expectedRevision: revisionOf(state.hourly),
            expenseGlAccountId: prefix + "_WAGES"
        })
        state.otherEmployer = code(
            run(state.configB, G + "publish#Component", {
                payrollComponentId: state.hourly,
                expectedRevision: revisionOf(state.hourly),
                reason: "Spec"
            })
        )
        state.operatorPublish = code(
            run(state.operator, G + "publish#Component", {
                payrollComponentId: state.hourly,
                expectedRevision: revisionOf(state.hourly),
                reason: "Spec"
            })
        )
        state.preview = run(state.operator, G + "preview#Component", {
            payrollComponentId: state.hourly,
            inputValues: "hours = 7.5"
        })
        state.published = publishApproved("publish#Component", {
            payrollComponentId: state.hourly,
            expectedRevision: revisionOf(state.hourly)
        })
        state.changePublished = code(
            run(state.config, G + "store#Component", {
                payrollComponentId: state.hourly,
                expectedRevision: revisionOf(state.hourly),
                payrollComponentTermId: state.preview.payrollComponentTermId,
                formula: "hours * hourlyRate * 2"
            })
        )
        state.stale = code(
            run(state.config, G + "store#Component", {
                payrollComponentId: state.hourly,
                expectedRevision: "1",
                componentName: "Hourly"
            })
        )
        // the salary without its divisor: nothing is assumed
        state.noDivisor = run(state.config, G + "preview#Component", {
            payrollComponentId: state.salary,
            inputValues: "annualSalary = 60000"
        }).sample
        state.found = run(state.operator, G + "find#Components", {payrollComponentId: state.hourly})
        state.hrFind = code(run(state.hr, G + "find#Components", {}))
    },
    then() {
        state.refusals.noCurrency === "CURRENCY_REQUIRED"
        state.refusals.reserved === "CODE_INVALID"
        state.refusals.taken === "CODE_TAKEN"
        state.refusals.script === "FORMULA_INVALID"
        state.refusals.statement === "FORMULA_INVALID"
        state.refusals.evalCall === "FORMULA_INVALID"
        state.refusals.itself === "CYCLIC_DEPENDENCY"
        state.refusals.statisticalPosts === "STATISTICAL_NO_POSTING"
        state.refusals.otherEmployersAccount === "ACCOUNT_INVALID"
        state.refusals.rounding === "ROUNDING_INVALID"
        state.refusals.operator === "PERMISSION_DENIED"
        state.refusals.hr === "PERMISSION_DENIED"
        state.noReason === "REASON_REQUIRED"
        state.noExample === "EXAMPLES_REQUIRED"
        state.wrongExample === "EXAMPLE_FAILED"
        state.noMapping === "MAPPING_REQUIRED"
        state.otherEmployer === "RECORD_UNAVAILABLE"
        state.operatorPublish === "PERMISSION_DENIED"
        // a payroll reader previews: the example's 10 * 20.555 = 205.550, rounded to the nearest cent
        state.preview.allPassed === true
        String(state.preview.examples[0].actualAmount) === "205.55"
        state.preview.sample.ok === false && state.preview.sample.errorCode === "MISSING_INPUT"
        state.preview.sample.missingNames.includes("hourlyRate")
        state.published === ""
        state.changePublished === "TERM_PUBLISHED"
        state.stale === "REVISION_CHANGED"
        state.noDivisor.errorCode === "MISSING_INPUT" && state.noDivisor.missingNames.join() === "periodsPerYear"
        state.found.terms[0].state === "current" && state.found.terms[0].roundingText === "Rounded nearest to 2 places"
        state.found.canEdit === false
        state.hrFind === "PERMISSION_DENIED"
    }
})

// P22 review (the user's call of Nov 12, 2026): publishing asks a People approval and takes effect when it is approved
feature(
    "publishing takes effect on approval by a payroll approver who did not draft it, and a changed draft supersedes the request",
    {
        when() {
            const created = run(state.config, G + "store#Component", {
                organizationPartyId: orgA,
                componentCode: "APPR",
                componentName: "Approved allowance",
                componentKindEnumId: "PckEarning",
                basisEnumId: "PcbAmount",
                amount: "12.34",
                currencyUomId: "USD",
                expenseGlAccountId: prefix + "_WAGES"
            })
            const id = created.payrollComponentId
            // a second configurer, who also approves pay, drafts its example: a drafter decides nothing of it
            const example = run(state.config2, G + "store#ComponentExample", {
                payrollComponentId: id,
                expectedRevision: revisionOf(id),
                exampleName: "Fixed",
                inputValues: "",
                expectedAmount: "12.34"
            })
            const ask = () =>
                run(state.config, G + "publish#Component", {
                    payrollComponentId: id,
                    expectedRevision: revisionOf(id),
                    reason: "Spec"
                })
            const decide = (username, decision = "approve", reason = null) =>
                code(run(username, G + "decide#Publication", {payrollComponentId: id, decision, reason}))
            const out = {}
            const asked = ask()
            out.asked = [code(asked), asked.published, asked.approvalStatusId].join()
            out.again = code(ask())
            const found = run(state.operator, G + "find#Components", {payrollComponentId: id})
            out.waiting = [found.component.state, found.component.waitingApproval, found.terms[0].statusId].join()
            out.route = found.component.approval?.steps?.[0]?.approverNames || ""
            const notices = username =>
                Array.from(
                    ec.entity
                        .find("moqui.security.user.NotificationMessageByUser")
                        .condition({userId: username, topic: "PeoplePayrollConfigApproval"})
                        .list()
                ).filter(row => parsed(row.messageJson).payrollComponentId === id)
            const approverNotices = notices(state.approver)
            out.noticed = [approverNotices.length, notices(state.config2).length, notices(state.hr).length].join()
            out.noticeText = approverNotices.map(row => String(row.titleText || "") + " " + String(row.messageJson || "")).join()
            out.drafter = decide(state.config2)
            out.requester = decide(state.config)
            out.hr = decide(state.hr)
            // the draft changed: the request is superseded and decides nothing
            run(state.config, G + "store#ComponentExample", {
                payrollComponentId: id,
                expectedRevision: revisionOf(id),
                payrollComponentExampleId: example.payrollComponentExampleId,
                exampleName: "Fixed amount"
            })
            out.superseded = decide(state.approver)
            out.afterChange = run(state.operator, G + "find#Components", {payrollComponentId: id}).component.state
            // asked again: a refusal needs a reason and leaves the draft
            ask()
            out.noReason = decide(state.approver, "refuse")
            out.refused = decide(state.approver, "refuse", "Not this month")
            out.afterRefusal = run(state.operator, G + "find#Components", {payrollComponentId: id}).terms[0].statusId
            // asked again and approved: published from its date, by who asked
            ask()
            // another draft decided with this request's approval publishes nothing and leaves the request waiting (SEC-BOS-91)
            const waitingApproval = Array.from(
                ec.entity
                    .find("mantle.approval.Approval")
                    .condition({approvalKindEnumId: "PakPayrollConfig", statusId: "ApvPending"})
                    .orderBy("-requestedDate")
                    .limit(1)
                    .list()
            )[0]
            const crossedStructure = run(state.config, G + "store#Structure", {
                organizationPartyId: orgA,
                structureName: "Crossed",
                currencyUomId: "USD",
                payBasisEnumId: "PpbSalaried"
            }).payrollStructureId
            out.crossed = code(
                run(state.approver, G + "decide#Publication", {
                    payrollStructureId: crossedStructure,
                    approvalId: waitingApproval?.approvalId,
                    decision: "approve"
                })
            )
            out.crossedState = run(state.operator, G + "find#Structures", {payrollStructureId: crossedStructure}).structure.state
            out.approved = decide(state.approver)
            const term = run(state.operator, G + "find#Components", {payrollComponentId: id}).terms[0]
            out.published = [term.statusId, term.state].join()
            out.publishedBy = ec.entity
                .find("mantle.humanres.payroll.PayrollComponentTerm")
                .condition({payrollComponentTermId: term.payrollComponentTermId})
                .one().publishedByUserId
            // a structure's lines through the topic's approve service, at the notice's revision
            const structure = run(state.config, G + "store#Structure", {
                organizationPartyId: orgA,
                structureName: "Approved",
                currencyUomId: "USD",
                payBasisEnumId: "PpbSalaried"
            }).payrollStructureId
            const structureRevision = () =>
                run(state.config, G + "find#Structures", {payrollStructureId: structure}).structure.revision
            run(state.config, G + "store#StructureComponent", {
                payrollStructureId: structure,
                payrollComponentId: id,
                expectedRevision: structureRevision()
            })
            run(state.config, G + "publish#Structure", {
                payrollStructureId: structure,
                expectedRevision: structureRevision(),
                reason: "Spec"
            })
            const notice = Array.from(
                ec.entity
                    .find("moqui.security.user.NotificationMessageByUser")
                    .condition({userId: state.approver, topic: "PeoplePayrollConfigApproval"})
                    .list()
            ).find(row => parsed(row.messageJson).payrollStructureId === structure)
            out.structureNotice = !!notice
            out.structureApproved = code(
                run(state.approver, G + "approve#Publication", {
                    recordEntityName: "mantle.humanres.payroll.PayrollStructure",
                    recordId: structure,
                    message: parsed(notice?.messageJson)
                })
            )
            out.structureState = run(state.operator, G + "find#Structures", {payrollStructureId: structure}).structure.state
            return out
        },
        then(out) {
            out.asked === ",false,ApvPending"
            out.again === "APPROVAL_PENDING"
            out.waiting === "waiting,true,PtsDraft"
            out.route.includes("APPROVER") && !out.route.includes("CONFIG2") && !out.route.includes("HR")
            out.noticed === "1,0,0"
            !out.noticeText.includes("12.34")
            out.drafter === "SELF_APPROVAL"
            out.requester === "PERMISSION_DENIED"
            out.hr === "PERMISSION_DENIED"
            out.superseded === "NOT_PENDING"
            out.afterChange === "draft"
            out.noReason === "REASON_REQUIRED"
            out.refused === ""
            out.afterRefusal === "PtsDraft"
            out.crossed === "RECORD_UNAVAILABLE"
            out.crossedState === "draft"
            out.approved === ""
            out.published === "PtsPublished,current"
            out.publishedBy === state.config
            out.structureNotice === true
            out.structureApproved === ""
            out.structureState === "current"
        }
    }
)

feature("published terms do not overlap: a later term ends the one in effect, an earlier one is refused", {
    when() {
        const base = run(state.config, G + "store#Component", {
            organizationPartyId: orgA,
            componentCode: "BONUS",
            componentName: "Bonus",
            componentKindEnumId: "PckEarning",
            basisEnumId: "PcbAmount",
            amount: "100.00",
            currencyUomId: "USD",
            expenseGlAccountId: prefix + "_WAGES"
        })
        const id = base.payrollComponentId
        const term = (fields, expected) => {
            const stored = run(
                state.config,
                G + "store#Component",
                Object.assign({payrollComponentId: id, expectedRevision: revisionOf(id)}, fields)
            )
            run(state.config, G + "store#ComponentExample", {
                payrollComponentId: id,
                expectedRevision: revisionOf(id),
                exampleName: "Fixed",
                inputValues: "",
                expectedAmount: expected
            })
            return stored
        }
        const publish = () => publishApproved("publish#Component", {payrollComponentId: id, expectedRevision: revisionOf(id)})
        run(state.config, G + "store#ComponentExample", {
            payrollComponentId: id,
            expectedRevision: revisionOf(id),
            exampleName: "Fixed",
            inputValues: "",
            expectedAmount: "100"
        })
        state.first = publish()
        term({basisEnumId: "PcbAmount", amount: "150.00", fromDate: new Date(state.now + 31 * day)}, "150")
        state.raise = publish()
        term({basisEnumId: "PcbAmount", amount: "120.00", fromDate: new Date(state.now + 15 * day)}, "120")
        state.between = publish()
        state.terms = run(state.config, G + "find#Components", {payrollComponentId: id}).terms
        // a published line and a new draft line of the same component at once
        state.bonus = id
    },
    then() {
        state.first === ""
        state.raise === ""
        state.between === "TERMS_OVERLAP"
        const published = state.terms.filter(row => row.statusId === "PtsPublished")
        published.length === 2
        published.find(row => row.state === "current").thruDateText === published.find(row => row.state === "future").fromDateText
    }
})
