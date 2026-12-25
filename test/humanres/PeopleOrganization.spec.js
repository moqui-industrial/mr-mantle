// People's organization and reporting lines (mantle.humanres.OrganizationServices; IronStone People design §4 OrgStructure and
// OrgChart, PE-03; impl-people P3): a department and a team under an employer, a cycle, a department under a team, a move to
// another employer, a stale date and a stale revision refused, a move dated with the old parent ended and both parents read by
// as-of date; a team membership and its lead changing no employment, the lead before staying a member, a person not employed
// refused, a lead changed since the unit was read refused (its revision); a manager change dated and refused when self, cyclic,
// to a manager the employer does not employ or on a line another employer the caller does not read keeps too, with the people
// with no manager at the top of the tree; and a reporting line per employment: a manager at one employer of a person employed by two is
// that employment's alone, for the team reader, the tree, the directory and Home's due work. A directory reader reads and changes
// nothing; another employer's unit is refused as a missing one. Follow-up 3: a team takes an agent of its employer (a department's
// lead does not), and a team's organization is its rollups', else its internal owner's (UnitEmployers.js, Maintenance's too).
// Standalone: spec-local organizations, people, employments, groups and users, with artifact authorization disabled (the rules are
// the services' own permission and scope checks).
// Run: ./moq test mr-mantle --spec PeopleOrganization
const prefix = "PEOPLE_ORG_SPEC"
const orgA = prefix + "_A",
    orgB = prefix + "_B",
    since = "2000-01-01T00:00:00Z"
const O = "mantle.humanres.OrganizationServices."
const P = "mantle.humanres.PeopleServices."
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
function organization(partyId, name) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
    call("create#mantle.party.Organization", {partyId, organizationName: name})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
function person(kind) {
    const partyId = prefix + "_" + kind
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId, firstName: "Org", lastName: kind})
    return partyId
}
function employ(partyId, organizationPartyId) {
    return call("mantle.humanres.EmploymentServices.create#Employment", {
        fromPartyId: partyId,
        toPartyId: organizationPartyId,
        fromDate: since
    }).partyRelationshipId
}
function manage(managerPartyId, partyId) {
    call("create#mantle.party.PartyRelationship", {
        relationshipTypeEnumId: "PrtManager",
        fromPartyId: managerPartyId,
        fromRoleTypeId: "Manager",
        toPartyId: partyId,
        toRoleTypeId: "Employee",
        fromDate: since
    })
}
// a user of a spec-local group with the permissions, an agent of the organizations, or the person given
function user(kind, permissions, organizationPartyIds, partyId = null) {
    const id = prefix + "_U_" + kind
    call("create#moqui.security.UserGroup", {userGroupId: id, description: "People organization " + kind})
    for (const permission of permissions)
        call("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId: permission, fromDate: since})
    if (!partyId) {
        partyId = person("USER_" + kind)
        for (const organizationPartyId of organizationPartyIds)
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtAgent",
                fromPartyId: partyId,
                toPartyId: organizationPartyId,
                toRoleTypeId: "OrgInternal",
                fromDate: since
            })
    }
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
const unitIds = out => (out.units || []).map(row => row.partyId)

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        state.now = ec.user.timestampMillis(ec.user.nowTimestamp)
        organization(orgA, "People Org Spec A")
        organization(orgB, "People Org Spec B")
        // A: a lead (HEAD) over a manager (MGR) over a report (REPORT), and two more employees; DUAL employed by A and B and
        // managed by MGR, who is employed by A only; B: its own employee (BETA); BOTH and SHARED employed by A and B, BOTH managing
        // SHARED, so their line is at both employers
        for (const kind of ["HEAD", "MGR", "REPORT", "PEER", "OTHER", "DUAL", "BETA", "BOTH", "SHARED"])
            state[kind] = person(kind)
        for (const kind of ["HEAD", "MGR", "REPORT", "PEER", "OTHER", "DUAL", "BOTH", "SHARED"]) employ(state[kind], orgA)
        for (const kind of ["DUAL", "BETA", "BOTH", "SHARED"]) employ(state[kind], orgB)
        manage(state.HEAD, state.MGR)
        manage(state.MGR, state.REPORT)
        manage(state.MGR, state.DUAL)
        manage(state.BOTH, state.SHARED)
        state.hr = user("HR", ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"], [orgA])
        state.hrB = user("HRB", ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"], [orgB])
        state.hrBoth = user("HRBOTH", ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"], [orgA, orgB])
        state.reader = user("READER", ["PEOPLE_DIRECTORY_VIEW"], [orgA])
        state.manager = user("MGR", ["PEOPLE_TEAM_VIEW"], [], state.MGR)
    },
    cleanupSpec() {
        ec.message.clearErrors()
        login("john.doe")
    }
})

feature(
    "a department and a team are units under their employer; a cycle, a department under a team, another employer, a stale date or revision are refused; a move is dated and both parents read by as-of date",
    {
        when() {
            const store = (user, parameters) => run(user, O + "store#Unit", parameters)
            const sales = store(state.hr, {unitKind: "department", organizationName: "Sales", parentPartyId: orgA}).partyId
            const east = store(state.hr, {unitKind: "department", organizationName: "East", parentPartyId: sales}).partyId
            const team = store(state.hr, {unitKind: "team", organizationName: "Floor", parentPartyId: east}).partyId
            const service = store(state.hr, {unitKind: "department", organizationName: "Service", parentPartyId: orgA}).partyId
            const unitB = store(state.hrB, {unitKind: "department", organizationName: "B Ops", parentPartyId: orgB}).partyId
            const read = (user, partyId) => run(user, O + "get#Unit", {partyId})
            const revision = partyId => read(state.hr, partyId).unit.revision
            // the refusals, each with parameters a successful call differs from in one value
            const refusals = {
                cycle: code(store(state.hr, {partyId: sales, parentPartyId: east, expectedRevision: revision(sales)})),
                underTeam: code(store(state.hr, {unitKind: "department", organizationName: "X", parentPartyId: team})),
                otherEmployer: code(store(state.hrBoth, {partyId: east, parentPartyId: unitB, expectedRevision: revision(east)})),
                otherEmployerB: code(store(state.hrB, {partyId: east, parentPartyId: unitB, expectedRevision: revision(east)})),
                stale: code(
                    store(state.hr, {
                        partyId: east,
                        parentPartyId: service,
                        fromDate: state.now - 40 * 365 * day,
                        expectedRevision: revision(east)
                    })
                ),
                revision: code(store(state.hr, {partyId: east, parentPartyId: service, expectedRevision: "0"})),
                kind: code(store(state.hr, {unitKind: "division", organizationName: "X", parentPartyId: orgA})),
                reader: code(store(state.reader, {unitKind: "department", organizationName: "X", parentPartyId: orgA})),
                legal: code(store(state.hr, {partyId: orgA, organizationName: "A", expectedRevision: ""}))
            }
            // East moves under Service from next month: the old parent ends then, both rows kept
            const next = state.now + 30 * day
            const moved = store(state.hr, {
                partyId: east,
                parentPartyId: service,
                fromDate: next,
                changeReason: "Reorganized",
                expectedRevision: revision(east)
            })
            const scheduled = code(store(state.hr, {partyId: east, parentPartyId: orgA, expectedRevision: revision(east)}))
            const parentNow = run(state.reader, O + "find#Units", {parentPartyId: sales})
            const parentLater = run(state.reader, O + "find#Units", {parentPartyId: service, asOfDate: next + day})
            const top = run(state.hr, O + "find#Units")
            const level = run(state.hr, O + "find#Units", {parentPartyId: orgA})
            const history = read(state.hr, east).parents
            const searched = run(state.reader, O + "find#Units", {term: "floor"})
            state.sales = sales
            state.team = team
            return {
                created: [sales, east, team, service, unitB].every(Boolean),
                refusals,
                moved: moved.error,
                scheduled,
                parentNow: unitIds(parentNow),
                parentLater: unitIds(parentLater),
                top: unitIds(top),
                level: level.units.map(row => [row.organizationName, row.unitKind, row.childCount, row.canEdit].join(" ")),
                readerEdit: (run(state.reader, O + "find#Units", {parentPartyId: orgA}).units || []).some(row => row.canEdit),
                history: history.map(row => [row.parentPartyId, row.state, row.reason].join(" ")),
                searched: unitIds(searched),
                otherUnit: code(read(state.hr, unitB)),
                otherParent: code(run(state.hr, O + "find#Units", {parentPartyId: orgB})),
                sales,
                east,
                team,
                service
            }
        },
        then({
            created,
            refusals,
            moved,
            scheduled,
            parentNow,
            parentLater,
            top,
            level,
            readerEdit,
            history,
            searched,
            otherUnit,
            otherParent,
            sales,
            east,
            team,
            service
        }) {
            created == true
            refusals ==
                {
                    cycle: "PARENT_CYCLE",
                    underTeam: "PARENT_KIND",
                    otherEmployer: "EMPLOYER_CHANGE",
                    otherEmployerB: "RECORD_UNAVAILABLE",
                    stale: "DATE_STALE",
                    revision: "REVISION_CHANGED",
                    kind: "KIND_INVALID",
                    reader: "PERMISSION_DENIED",
                    legal: "NOT_A_UNIT"
                }
            moved == ""
            scheduled == "PARENT_SCHEDULED"
            parentNow == [east]
            parentLater == [east]
            top == [orgA]
            level == ["Sales department 1 true", "Service department 0 true"]
            readerEdit == false
            history == [service + " future Reorganized", sales + " current "]
            searched == [team]
            otherUnit == "RECORD_UNAVAILABLE"
            otherParent == "RECORD_UNAVAILABLE"
        }
    }
)

feature(
    "a team's members and lead are dated memberships that change no employment; a new lead's predecessor stays a member; a person not employed is refused",
    {
        when() {
            const employments = () =>
                ec.entity
                    .find("mantle.party.PartyRelationship")
                    .condition("relationshipTypeEnumId", "PrtEmployee")
                    .condition("fromPartyId", "in", [state.REPORT, state.PEER, state.OTHER])
                    .count()
            const before = employments()
            const join = (partyId, memberRole, extra = {}) =>
                run(state.hr, O + "store#Membership", Object.assign({unitPartyId: state.team, partyId, memberRole}, extra))
            const member = join(state.REPORT, "member")
            const lead = join(state.PEER, "lead")
            const again = code(join(state.REPORT, "member"))
            const notEmployed = code(join(state.BETA, "member"))
            // the unit as an editor read it with PEER the lead; a new lead since makes that form's save (its lead) stale
            const readRevision = run(state.hr, O + "get#Unit", {partyId: state.team}).unit.revision
            const newLead = join(state.OTHER, "lead", {changeReason: "Rotation"})
            const staleLead = code(
                run(state.hr, O + "store#Unit", {partyId: state.team, headPartyId: state.PEER, expectedRevision: readRevision})
            )
            const unit = run(state.reader, O + "get#Unit", {partyId: state.team})
            const current = unit.members.filter(row => row.state == "current")
            const reportRow = current.find(row => row.partyId == state.REPORT)
            const stale = code(
                run(state.hr, O + "store#Membership", {
                    unitPartyId: state.team,
                    partyRelationshipId: reportRow.partyRelationshipId,
                    expectedRevision: "x"
                })
            )
            const ended = run(state.hr, O + "store#Membership", {
                unitPartyId: state.team,
                partyRelationshipId: reportRow.partyRelationshipId,
                expectedRevision: reportRow.revision,
                changeReason: "Moved on"
            })
            const roles = Array.from(
                ec.entity
                    .find("mantle.party.PartyRelationship")
                    .condition("relationshipTypeEnumId", "PrtMember")
                    .condition("toPartyId", state.team)
                    .list()
            ).map(row => row.fromPartyId + " " + row.fromRoleTypeId)
            const after = run(state.reader, O + "get#Unit", {partyId: state.team})
            return {
                errors: [member.error, lead.error, newLead.error, ended.error],
                again,
                notEmployed,
                staleLead,
                stale,
                current: current.map(row => row.personName + " " + row.roleText).sort(),
                roles: roles.sort(),
                employmentsUnchanged: employments() == before,
                teamPeople: (after.unit || {}).peopleCount,
                headName: (after.unit || {}).headName,
                readerMembers: unit.error
            }
        },
        then({
            errors,
            again,
            notEmployed,
            staleLead,
            stale,
            current,
            roles,
            employmentsUnchanged,
            teamPeople,
            headName,
            readerMembers
        }) {
            errors == ["", "", "", ""]
            again == "ALREADY_MEMBER"
            notEmployed == "NOT_EMPLOYED"
            staleLead == "REVISION_CHANGED"
            stale == "REVISION_CHANGED"
            current == ["Org OTHER Lead", "Org PEER Member", "Org REPORT Member"]
            roles ==
                [state.OTHER + " Manager", state.PEER + " Assignee", state.PEER + " Manager", state.REPORT + " Assignee"].sort()
            employmentsUnchanged == true
            teamPeople == 2
            headName == "Org OTHER"
            readerMembers == ""
        }
    }
)

feature(
    "a manager change is dated, the line before ended; self, cyclic and outside managers and a stale revision are refused; people with no manager stay at the top",
    {
        when() {
            const tree = (parameters = {}) =>
                run(state.hr, O + "get#ReportingTree", Object.assign({organizationPartyId: orgA}, parameters))
            const nodeOf = (parameters, partyId) => (tree(parameters).nodes || []).find(row => row.partyId == partyId)
            const peer = nodeOf({partyId: state.PEER}, state.PEER)
            const change = parameters =>
                run(state.hr, O + "change#Manager", Object.assign({organizationPartyId: orgA}, parameters))
            const report = nodeOf({partyId: state.REPORT}, state.REPORT)
            const refusals = {
                self: code(change({partyId: state.PEER, managerPartyId: state.PEER, expectedRevision: peer.lineRevision})),
                cycle: code(change({partyId: state.HEAD, managerPartyId: state.REPORT, expectedRevision: ""})),
                outside: code(change({partyId: state.PEER, managerPartyId: state.BETA, expectedRevision: peer.lineRevision})),
                stale: code(change({partyId: state.REPORT, managerPartyId: state.PEER, expectedRevision: ""})),
                unchanged: code(
                    change({partyId: state.REPORT, managerPartyId: state.MGR, expectedRevision: report.lineRevision})
                ),
                reader: code(
                    run(state.reader, O + "change#Manager", {
                        organizationPartyId: orgA,
                        partyId: state.PEER,
                        managerPartyId: state.MGR
                    })
                ),
                otherEmployer: code(run(state.hr, O + "change#Manager", {partyId: state.BETA, managerPartyId: state.DUAL}))
            }
            // REPORT moves from MGR to PEER from next month
            const next = state.now + 30 * day
            const changed = change({
                partyId: state.REPORT,
                managerPartyId: state.PEER,
                fromDate: next,
                changeReason: "Team change",
                expectedRevision: report.lineRevision
            })
            const lines = Array.from(
                ec.entity
                    .find("mantle.party.PartyRelationship")
                    .condition("relationshipTypeEnumId", "PrtManager")
                    .condition("toPartyId", state.REPORT)
                    .orderBy("fromDate")
                    .list()
            ).map(row => [row.fromPartyId, row.thruDate ? ec.user.timestampMillis(row.thruDate) == next : "open"].join(" "))
            const top = tree()
                .nodes.map(row => row.partyId)
                .sort()
            const mgrNow = tree({managerPartyId: state.MGR})
                .nodes.map(row => row.partyId)
                .sort()
            const peerLater = tree({parentNodeId: orgA + "/" + state.PEER, asOfDate: next + day}).nodes.map(row => row.partyId)
            const readerTop = run(state.reader, O + "get#ReportingTree").nodes
            return {refusals, changed: changed.error, lines, top, mgrNow, peerLater, readerTop}
        },
        then({refusals, changed, lines, top, mgrNow, peerLater, readerTop}) {
            refusals ==
                {
                    self: "SELF_REPORTING",
                    cycle: "REPORTING_CYCLE",
                    outside: "MANAGER_NOT_EMPLOYED",
                    stale: "REVISION_CHANGED",
                    unchanged: "MANAGER_UNCHANGED",
                    reader: "PERMISSION_DENIED",
                    otherEmployer: "RECORD_UNAVAILABLE"
                }
            changed == ""
            lines == [state.MGR + " true", state.PEER + " open"]
            // HEAD and BOTH lead; PEER and OTHER have no manager, listed at the top rather than lost
            top == [state.HEAD, state.OTHER, state.PEER, state.BOTH].sort()
            mgrNow == [state.DUAL, state.REPORT].sort()
            peerLater == [state.REPORT]
            readerTop.every(row => row.lineRevision == null && row.workEmail != null)
            readerTop.some(row => row.partyId == state.HEAD && row.reportCount == 1 && row.noManager)
        }
    }
)

feature(
    "a reporting line is per employment: a manager at one employer of a person employed by two manages that employment alone",
    {
        when() {
            // MGR (employed by A) manages DUAL (employed by A and B): A's line, not B's
            const managerScope = run(state.manager, P + "get#Scope", {partyId: state.DUAL})
            const managerList = run(state.manager, P + "find#Employees")
            const dueB = run(state.hrB, P + "get#Home", {organizationPartyId: orgB})
            const treeB = run(state.hrB, O + "get#ReportingTree")
            const directoryB = run(state.hrB, P + "find#Employees", {term: "DUAL"})
            const filteredB = run(state.hrB, P + "find#Employees", {managerPartyId: state.MGR})
            return {
                employments: managerScope.partyEmployments.map(row => row.organizationPartyId),
                listed: managerList.employees.filter(row => row.partyId == state.DUAL).map(row => row.organizationPartyId),
                dueB: dueB.dueWork.map(row => row.partyId).sort(),
                treeB: treeB.nodes
                    .filter(row => row.partyId == state.DUAL)
                    .map(row => [row.organizationPartyId, row.noManager].join(" ")),
                directoryB: directoryB.employees.map(row => row.managerName),
                filteredB: filteredB.employees.length
            }
        },
        then({employments, listed, dueB, treeB, directoryB, filteredB}) {
            employments == [orgA]
            listed == [orgA]
            // SHARED is managed at B (BOTH's line is at both employers), DUAL is not
            dueB == [state.BETA, state.BOTH, state.DUAL].sort()
            treeB == [orgB + " true"]
            directoryB == [""]
            filteredB == 0
        }
    }
)

feature(
    "a manager change at one employer of a person employed by two is that employment's (P6: its assignment's): the line at the other employer is not changed",
    {
        when() {
            const nodeOf = partyId =>
                (run(state.hr, O + "get#ReportingTree", {organizationPartyId: orgA, partyId}).nodes || []).find(
                    row => row.partyId == partyId
                )
            const change = (partyId, managerPartyId) =>
                run(state.hr, O + "change#Manager", {
                    organizationPartyId: orgA,
                    partyId,
                    managerPartyId,
                    expectedRevision: nodeOf(partyId).lineRevision
                }).error
            // A's HR gives DUAL a manager employed by A and B (BOTH), and moves SHARED from BOTH (a line at A and B) to MGR, at A
            const errors = [change(state.DUAL, state.BOTH), change(state.SHARED, state.MGR)]
            const managers = (organizationPartyId, partyId) =>
                ec.resource
                    .script("component://mr-mantle/service/mantle/humanres/People.js")
                    .linesOf({reportPartyIds: [partyId]}, null)
                    .filter(line => line.organizationPartyIds.includes(organizationPartyId))
                    .map(line => line.managerPartyId)
                    .join()
            return {
                errors,
                dual: [managers(orgA, state.DUAL), managers(orgB, state.DUAL)],
                shared: [managers(orgA, state.SHARED), managers(orgB, state.SHARED)]
            }
        },
        then({errors, dual, shared}) {
            errors == ["", ""]
            dual == [state.BOTH, ""]
            shared == [state.MGR, state.BOTH]
        }
    }
)

feature("an HR editor's own manager is changed by another HR editor, on the chart, as an employment change and as a relationship", {
    when() {
        const editor = person("EDITOR")
        const partyRelationshipId = employ(editor, orgA)
        const hr = user("EDITOR", ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"], [], editor)
        const node = (username, partyId) =>
            run(username, O + "get#ReportingTree", {organizationPartyId: orgA, partyId}).nodes?.find(row => row.partyId == partyId)
        const chart = username =>
            run(username, O + "change#Manager", {
                organizationPartyId: orgA,
                partyId: editor,
                managerPartyId: state.HEAD,
                expectedRevision: node(username, editor).lineRevision
            })
        const change = {partyRelationshipId, changeKind: "manager", managerPartyId: state.HEAD}
        const preview = run(hr, P + "preview#EmploymentChange", change)
        // one who works for the employer with no employment yet, hired by themselves: with no manager, whom another editor names
        const contractor = person("CONTRACTOR")
        call("create#mantle.party.PartyRelationship", {relationshipTypeEnumId: "PrtAgent", fromPartyId: contractor, toPartyId: orgA,
            toRoleTypeId: "OrgInternal", fromDate: since})
        const contracted = user("CONTRACTOR", ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"], [orgA], contractor)
        const hire = managerPartyId =>
            run(contracted, P + "preview#Hire", {organizationPartyId: orgA, partyId: contractor, managerPartyId, fromDate: since})
        return {
            hired: [hire(state.HEAD), hire(null)].map(row => (row.findings || []).some(finding => finding.code === "SELF_APPROVAL")),
            offered: [editor, state.OTHER].map(partyId => node(hr, partyId).canChangeManager),
            chart: code(chart(hr)),
            preview: (preview.findings || []).map(row => row.code),
            applied: code(run(hr, P + "apply#EmploymentChange", {...change, expectedRevision: preview.revision})),
            line: code(
                run(hr, "mantle.party.PartyServices.create#PartyRelationship", {
                    relationshipTypeEnumId: "PrtManager",
                    fromPartyId: state.HEAD,
                    toPartyId: editor
                })
            ),
            byAnother: chart(state.hr).error,
            manager: node(hr, editor).managerPartyId
        }
    },
    then({hired, offered, chart, preview, applied, line, byAnother, manager}) {
        hired == [true, false]
        offered == [false, true]
        chart == "SELF_APPROVAL"
        preview == ["SELF_APPROVAL"]
        applied == "SELF_APPROVAL"
        line == "SELF_APPROVAL"
        byAnother == ""
        manager == state.HEAD
    }
})

feature(
    "follow-up 3: a team takes an agent of its employer, a department's lead does not; a team made outside People with no rollup is its internal owner's, for People and Maintenance alike, a rollup first",
    {
        when() {
            const store = parameters => run(state.hr, O + "store#Unit", parameters)
            const team = store({unitKind: "team", organizationName: "Contract crew", parentPartyId: orgA}).partyId
            const department = store({unitKind: "department", organizationName: "Contract office", parentPartyId: orgA}).partyId
            // an agent of A (a contractor) and an agent of B only
            const agent = person("AGENT")
            const agentB = person("AGENT_B")
            for (const [partyId, organizationPartyId] of [
                [agent, orgA],
                [agentB, orgB]
            ])
                call("create#mantle.party.PartyRelationship", {
                    relationshipTypeEnumId: "PrtAgent",
                    fromPartyId: partyId,
                    toPartyId: organizationPartyId,
                    toRoleTypeId: "OrgInternal",
                    fromDate: since
                })
            const join = (unitPartyId, partyId, memberRole) =>
                code(run(state.hr, O + "store#Membership", {unitPartyId, partyId, memberRole}))
            const revision = partyId => run(state.hr, O + "get#Unit", {partyId}).unit.revision
            // a team made outside People (as Maintenance's demo made one): owned by A, no rollup; a department alike; a team owned
            // by A but under B's unit
            const outside = (kind, roleTypeId, ownerPartyId) => {
                const partyId = prefix + "_OUT_" + kind
                call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId})
                call("create#mantle.party.Organization", {partyId, organizationName: "Outside " + kind})
                call("create#mantle.party.PartyRole", {partyId, roleTypeId})
                return partyId
            }
            const outsideTeam = outside("TEAM", "OrgTeam", orgA)
            const outsideDepartment = outside("DEPT", "OrgDepartment", orgA)
            const movedTeam = outside("MOVED", "OrgTeam", orgA)
            const unitB = run(state.hrB, O + "store#Unit", {
                unitKind: "department",
                organizationName: "B crew",
                parentPartyId: orgB
            }).partyId
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtOrgRollup",
                fromPartyId: movedTeam,
                fromRoleTypeId: "OrgTeam",
                toPartyId: unitB,
                toRoleTypeId: "OrgDepartment",
                fromDate: since
            })
            const units = ec.resource.script("component://mr-mantle/service/mantle/humanres/UnitEmployers.js")
            return {
                agentMember: join(team, agent, "member"),
                agentLead: join(team, agent, "lead"),
                agentOfB: join(team, agentB, "member"),
                departmentLead: code(store({partyId: department, headPartyId: agent, expectedRevision: revision(department)})),
                outsideMember: join(outsideTeam, agent, "member"),
                // read here, kept by the application that made it (a Customer Service service team): no rename, lead or member
                outsideRename: code(
                    store({partyId: outsideTeam, organizationName: "Renamed by HR", expectedRevision: revision(outsideTeam)})
                ),
                outsideName: ec.entity.find("mantle.party.Organization").condition("partyId", outsideTeam).disableAuthz().one()
                    .organizationName,
                outsideUnit: run(state.hr, O + "get#Unit", {partyId: outsideTeam}).unit,
                outsideRead: run(state.hr, O + "get#Unit", {partyId: outsideTeam}).error,
                outsideReadB: code(run(state.hrB, O + "get#Unit", {partyId: outsideTeam})),
                outsideDepartment: code(run(state.hr, O + "get#Unit", {partyId: outsideDepartment})),
                organizations: units.teamOrganizations([team, outsideTeam, movedTeam, outsideDepartment, orgA]),
                teamsOfA: units.teamsOf([orgA]).map(row => row.partyId),
                teamsOfB: units.teamsOf([orgB]).map(row => row.partyId),
                state: {team, outsideTeam, movedTeam}
            }
        },
        then({
            agentMember,
            agentLead,
            agentOfB,
            departmentLead,
            outsideMember,
            outsideRename,
            outsideName,
            outsideUnit,
            outsideRead,
            outsideReadB,
            outsideDepartment,
            organizations,
            teamsOfA,
            teamsOfB,
            state: units
        }) {
            agentMember == ""
            agentLead == ""
            agentOfB == "NOT_EMPLOYED"
            departmentLead == "NOT_EMPLOYED"
            outsideMember == "NOT_A_UNIT"
            outsideRename == "NOT_A_UNIT" && outsideName == "Outside TEAM"
            outsideUnit.canEdit == false && outsideUnit.membersEditable == false
            outsideRead == ""
            outsideReadB == "RECORD_UNAVAILABLE"
            outsideDepartment == "RECORD_UNAVAILABLE"
            organizations == {[units.team]: orgA, [units.outsideTeam]: orgA, [units.movedTeam]: orgB}
            teamsOfA.includes(units.team) && teamsOfA.includes(units.outsideTeam) && !teamsOfA.includes(units.movedTeam)
            teamsOfB.includes(units.movedTeam) && !teamsOfB.includes(units.outsideTeam)
        }
    }
)

feature(
    "the user's call of Nov 12: an agency's end ends the contractor's team memberships and leads at the employer, on its date, unless they still work there",
    {
        when() {
            const store = parameters => run(state.hr, O + "store#Unit", parameters)
            const crew = store({unitKind: "team", organizationName: "Agency crew", parentPartyId: orgA}).partyId
            const agency = partyId =>
                call("create#mantle.party.PartyRelationship", {
                    relationshipTypeEnumId: "PrtAgent",
                    fromPartyId: partyId,
                    toPartyId: orgA,
                    toRoleTypeId: "OrgInternal",
                    fromDate: since
                }).partyRelationshipId
            // a contractor (a member, then the crew's lead), a contractor also employed by A (a member)
            const temp = person("TEMP")
            const both = person("TEMP_EMPLOYED")
            const tempAgency = agency(temp)
            const bothAgency = agency(both)
            employ(both, orgA)
            const join = (partyId, memberRole, fromDate = null) =>
                code(run(state.hr, O + "store#Membership", {unitPartyId: crew, partyId, memberRole, fromDate}))
            const joined = [join(temp, "member"), join(temp, "lead"), join(both, "member")]
            const memberships = partyId =>
                Array.from(
                    ec.entity
                        .find("mantle.party.PartyRelationship")
                        .condition({relationshipTypeEnumId: "PrtMember", fromPartyId: partyId, toPartyId: crew})
                        .disableAuthz()
                        .list()
                )
            const millis = value => (value == null ? null : Number(String(value)))
            const open = partyId => memberships(partyId).filter(row => row.thruDate == null).length
            const before = {temp: open(temp), both: open(both)}
            // the agencies end in a week, as Admin's store#OrganizationMembership ends them (thruDate set)
            const end = new Date(state.now + 7 * day)
            for (const partyRelationshipId of [tempAgency, bothAgency])
                call("update#mantle.party.PartyRelationship", {partyRelationshipId, thruDate: end})
            const rows = memberships(temp)
            return {
                joined,
                before,
                tempOpen: open(temp),
                tempEnds: rows.every(row => millis(row.thruDate) != null && millis(row.thruDate) <= end.getTime()),
                tempLeadEnd: rows
                    .filter(row => row.fromRoleTypeId === "Manager")
                    .map(row => millis(row.thruDate) === end.getTime()),
                bothOpen: open(both)
            }
        },
        then({joined, before, tempOpen, tempEnds, tempLeadEnd, bothOpen}) {
            joined == ["", "", ""]
            before.temp == 1 && before.both == 1
            // the contractor's member and lead rows end by the agency's date; one still employed by A stays on
            tempOpen == 0 && tempEnds == true && tempLeadEnd == [true]
            bothOpen == 1
        }
    }
)
