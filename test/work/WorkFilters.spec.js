// The organization filters' rule for work, its parts, time and weeks (service/mantle/work/WorkScope.js, in MANTLE_USER_ORG and
// MANTLE_ACTIVE_ORG): what each of six people finds of two organizations' work. A project of another organization is found by who
// is on it, its Restricted items by their own people; work of no project by its own people; work for all users by its
// organization's people, or by everyone when it has none; time by its project or its week, or, on neither, by its own person. Standalone: spec-local organizations,
// people, grants and work. Run: ./moq test mr-mantle --spec WorkFilters
const prefix = "WFS"
const orgA = "WFS_ORG_A",
    orgB = "WFS_ORG_B"
// the artifact a find runs under, authorized by the spec's grants with their filter sets
const artifact = "mantle.spec.WorkFilters"
const WORK = "mantle.work.effort.WorkEffort"
const make = (entity, values) => call("create#" + entity, values)
const {organization} = ec.resource.script("component://mr-mantle/test/work/WorkAccessSpecLib.js")

// a person with an account: of the organizations, in the grant's group and one of their own holding the permissions
function person(id, organizationPartyIds, grantGroupId, permissions = []) {
    make("mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId: id, firstName: "Work filter", lastName: id})
    for (const toPartyId of organizationPartyIds)
        make("mantle.party.PartyRelationship", {
            fromPartyId: id,
            toPartyId,
            relationshipTypeEnumId: "PrtAgent",
            toRoleTypeId: "OrgInternal",
            fromDate: 0
        })
    make("moqui.security.UserGroup", {userGroupId: id, description: "Work filters " + id})
    for (const userPermissionId of permissions)
        make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: 0})
    make("moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId: id,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    for (const userGroupId of [id, grantGroupId]) make("moqui.security.UserGroupMember", {userId: id, userGroupId, fromDate: 0})
}
function grant(groupId, authzTypeEnumId, entityFilterSetId) {
    make("moqui.security.UserGroup", {userGroupId: groupId, description: "Work filters grant"})
    make("moqui.security.ArtifactAuthz", {
        artifactAuthzId: groupId,
        userGroupId: groupId,
        artifactGroupId: "WFS_ARTIFACT",
        authzTypeEnumId,
        authzActionEnumId: "AUTHZA_ALL"
    })
    make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId: groupId, entityFilterSetId})
}
// work, with its people: [partyId, roleTypeId]
function work(workEffortId, workEffortTypeEnumId, fields, people = []) {
    make(WORK, {workEffortId, workEffortTypeEnumId, workEffortName: workEffortId, statusId: "WeInProgress", ...fields})
    for (const [partyId, roleTypeId] of people)
        make("mantle.work.effort.WorkEffortParty", {workEffortId, partyId, roleTypeId, fromDate: 0, statusId: "WeptAssigned"})
}
function week(timesheetId, partyId) {
    make("mantle.work.time.Timesheet", {timesheetId, partyId, statusId: "TmshInProcess", fromDate: "2026-11-02", thruDate: "2026-11-08"})
}
const entry = (timeEntryId, timesheetId, partyId, workEffortId) =>
    make("mantle.work.time.TimeEntry", {timeEntryId, timesheetId, partyId, workEffortId, hours: 1})

// What the user reads or does under the spec's artifact, with authorization on and their organizations in the user context, as an
// application's root puts them there.
function under(username, activeOrganizationPartyId, action) {
    login(username)
    ec.user.setPreference("ACTIVE_ORGANIZATION", activeOrganizationPartyId)
    ec.artifactExecution.disableAuthz()
    call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
    ec.artifactExecution.enableAuthz()
    ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_VIEW", true)
    try {
        return action()
    } finally {
        ec.artifactExecution.pop()
        ec.user.setPreference("ACTIVE_ORGANIZATION", null)
        for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) ec.user.context.remove(name)
        login("john.doe")
    }
}
const idsOf = (entity, field) =>
    Array.from(
        new Set(
            Array.from(
                ec.entity
                    .find(entity)
                    .condition(field, "like", prefix + "%")
                    .orderBy(field)
                    .list()
            ).map(row => row[field].substring(4))
        )
    ).join(" ")
const found = (username, activeOrganizationPartyId = null) =>
    under(username, activeOrganizationPartyId, () => ({
        work: idsOf(WORK, "workEffortId"),
        people: idsOf("mantle.work.effort.WorkEffortParty", "workEffortId"),
        weeks: idsOf("mantle.work.time.Timesheet", "timesheetId"),
        time: idsOf("mantle.work.time.TimeEntry", "timeEntryId")
    }))

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        try {
            organization(orgA, "Work filters A")
            organization(orgB, "Work filters B")
            make("moqui.security.ArtifactGroup", {artifactGroupId: "WFS_ARTIFACT", description: "Work filters spec"})
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: "WFS_ARTIFACT",
                artifactName: artifact,
                artifactTypeEnumId: "AT_OTHER",
                nameIsPattern: "N",
                inheritAuthz: "Y"
            })
            grant("WFS_USER_GRANT", "AUTHZT_ALLOW", "MANTLE_USER_ORG")
            grant("WFS_ACTIVE_GRANT", "AUTHZT_ALWAYS", "MANTLE_ACTIVE_ORG")
            // Ann and Bob of an organization each; a contractor of none and their manager, of A; a technician of B; one of both
            person("WFS_ANN", [orgA], "WFS_USER_GRANT")
            person("WFS_BOB", [orgB], "WFS_USER_GRANT")
            person("WFS_CON", [], "WFS_USER_GRANT")
            person("WFS_LEA", [orgA], "WFS_USER_GRANT")
            person("WFS_TEC", [orgB], "WFS_USER_GRANT")
            person("WFS_DUO", [orgA, orgB], "WFS_ACTIVE_GRANT")
            make("mantle.party.PartyRelationship", {
                fromPartyId: "WFS_LEA",
                fromRoleTypeId: "Manager",
                toPartyId: "WFS_CON",
                relationshipTypeEnumId: "PrtManager",
                fromDate: 0
            })
            const WORK_GROUP = {visibilityEnumId: "WevWorkGroup"}
            for (const [letter, ownerPartyId] of [["A", orgA], ["B", orgB]]) {
                const root = "WFS_P" + letter
                work(root, "WetProject", {ownerPartyId, ...WORK_GROUP}, [["WFS_CON", "Worker"]])
                const item = {rootWorkEffortId: root, parentWorkEffortId: root}
                work(root + "1", "WetTask", {...item, visibilityEnumId: "WevGeneral"})
                work(root + "2", "WetTask", {...item, visibilityEnumId: "WevRestricted"})
                work(root + "3", "WetTask", {...item, visibilityEnumId: "WevRestricted"}, [["WFS_CON", "Assignee"]])
            }
            // of no project and no organization: Bob's, which Ann has a part in; and one for all users
            work("WFS_TASK", "WetTask", {ownerPartyId: "WFS_BOB"}, [["WFS_ANN", "Assignee"]])
            work("WFS_OPEN", "WetEvent", {visibilityEnumId: "WevAllUsers"})
            // A's event for all users, and A's work order with a technician of B on it and a step
            work("WFS_MEET", "WetEvent", {ownerPartyId: orgA, visibilityEnumId: "WevAllUsers"})
            work("WFS_WO", "WetTask", {ownerPartyId: orgA, purposeEnumId: "WepMaintenance"}, [["WFS_TEC", "Assignee"]])
            work("WFS_WO1", "WetTask", {rootWorkEffortId: "WFS_WO", parentWorkEffortId: "WFS_WO", purposeEnumId: "WepMaintenance"})
            week("WFS_WANN", "WFS_ANN")
            week("WFS_WBOB", "WFS_BOB")
            week("WFS_WCON", "WFS_CON")
            entry("WFS_TANN", "WFS_WANN", "WFS_ANN", "WFS_PA1")
            entry("WFS_TBOB", "WFS_WBOB", "WFS_BOB", "WFS_PB1")
            entry("WFS_TCONA", "WFS_WCON", "WFS_CON", "WFS_PA1")
            entry("WFS_TCONB", "WFS_WCON", "WFS_CON", "WFS_PB1")
            // on no week and no work: its person's alone
            entry("WFS_TFREE", null, "WFS_ANN", null)
        } finally {
            ec.artifactExecution.enableAuthz()
        }
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a week and new work name their organization", {
    when() {
        ec.artifactExecution.disableAuthz()
        try {
            const of = (entity, field, id) => ec.entity.find(entity).condition(field, id).one().organizationPartyId
            return {
                ann: of("mantle.work.time.Timesheet", "timesheetId", "WFS_WANN"),
                contractor: of("mantle.work.time.Timesheet", "timesheetId", "WFS_WCON"),
                step: of(WORK, "workEffortId", "WFS_WO1"),
                task: of(WORK, "workEffortId", "WFS_TASK")
            }
        } finally {
            ec.artifactExecution.enableAuthz()
        }
    },
    then({ann, contractor, step, task}) {
        ann == orgA
        contractor == null
        step == orgA
        task == null
    }
})

feature("people find the work of their organization, what they have a part in, and what is for all users", {
    when() {
        return {ann: found("WFS_ANN"), bob: found("WFS_BOB")}
    },
    then({ann, bob}) {
        ann.work == "MEET OPEN PA PA1 PA2 PA3 TASK WO WO1"
        ann.people == "PA PA3 TASK WO"
        ann.weeks == "WANN"
        ann.time == "TANN TCONA TFREE"
        bob.work == "OPEN PB PB1 PB2 PB3 TASK"
        bob.people == "PB PB3 TASK"
        bob.weeks == "WBOB"
        bob.time == "TBOB TCONB"
    }
})

feature("a contractor finds the projects of both organizations they are on, their own Restricted items and all of their own time", {
    when() {
        return found("WFS_CON")
    },
    then({work, people, weeks, time}) {
        work == "OPEN PA PA1 PA3 PB PB1 PB3"
        people == "PA PA3 PB PB3"
        weeks == "WCON"
        time == "TANN TBOB TCONA TCONB"
    }
})

feature("a line manager finds the week of who reports to them, whole", {
    when() {
        return found("WFS_LEA")
    },
    then({weeks, time}) {
        weeks == "WANN WCON"
        time == "TANN TCONA TCONB"
    }
})

feature("a technician of another organization finds the work order they are on and its steps", {
    when() {
        return found("WFS_TEC")
    },
    then({work}) {
        work == "OPEN PB PB1 PB2 PB3 WO WO1"
    }
})

feature("with an organization selected the work is that organization's", {
    when() {
        return {a: found("WFS_DUO", orgA), b: found("WFS_DUO", orgB)}
    },
    then({a, b}) {
        a.work == "MEET OPEN PA PA1 PA2 PA3 WO WO1"
        a.weeks == "WANN"
        b.work == "OPEN PB PB1 PB2 PB3"
        b.weeks == "WBOB"
    }
})

feature("a member stores the work of their organization and its people", {
    when() {
        const problem = under("WFS_ANN", null, () => {
            ec.service.sync().name("update#" + WORK).parameters({workEffortId: "WFS_PA1", priority: 2}).call()
            ec.service
                .sync()
                .name("create#mantle.work.effort.WorkEffortParty")
                .parameters({workEffortId: "WFS_PA1", partyId: "WFS_ANN", roleTypeId: "Assignee", fromDate: ec.user.nowTimestamp})
                .call()
            const text = ec.message.hasError() ? ec.message.getErrorsString() : null
            ec.message.clearErrors()
            return text
        })
        const after = under("WFS_ANN", null, () => ec.entity.find(WORK).condition("workEffortId", "WFS_PA1").one().priority)
        return {problem, after}
    },
    then({problem, after}) {
        problem == null
        after == 2
    }
})

// Another organization's project that A bills: a clerk of A, on none of it, finds neither the project nor its items.
feature("a biller of the project's vendor bills all its approved time, and an order item waits for work the user does not find", {
    when() {
        ec.artifactExecution.disableAuthz()
        try {
            person("WFS_CLK", [orgA], "WFS_USER_GRANT", ["RECEIVABLE_VIEW", "RECEIVABLE_EDIT"])
            work("WFB_P", "WetProject", {ownerPartyId: orgB, visibilityEnumId: "WevWorkGroup"}, [
                [orgA, "Vendor"],
                [orgB, "Customer"]
            ])
            const item = {rootWorkEffortId: "WFB_P", parentWorkEffortId: "WFB_P"}
            work("WFB_P1", "WetTask", {...item, visibilityEnumId: "WevGeneral"})
            work("WFB_P2", "WetTask", {...item, visibilityEnumId: "WevRestricted"})
            make("mantle.work.time.Timesheet", {
                timesheetId: "WFB_W",
                partyId: "WFS_BOB",
                statusId: "TmshApproved",
                fromDate: "2026-11-09",
                thruDate: "2026-11-15"
            })
            for (const [timeEntryId, workEffortId] of [["WFB_T1", "WFB_P1"], ["WFB_T2", "WFB_P2"]])
                make("mantle.work.time.TimeEntry", {
                    timeEntryId,
                    timesheetId: "WFB_W",
                    partyId: "WFS_BOB",
                    workEffortId,
                    hours: 2,
                    fromDate: "2026-11-10 09:00:00",
                    thruDate: "2026-11-10 11:00:00",
                    clientHourRate: 50,
                    rateTypeEnumId: "RatpStandard",
                    hasModifiedRates: "Y"
                })
            make("mantle.product.Product", {productId: "WFB_SVC", productTypeEnumId: "PtService", productName: "Work filters service"})
            make("mantle.order.OrderHeader", {orderId: "WFB_O", statusId: "OrderApproved", currencyUomId: "USD"})
            make("mantle.order.OrderPart", {
                orderId: "WFB_O",
                orderPartSeqId: "01",
                statusId: "OrderApproved",
                vendorPartyId: orgA,
                customerPartyId: orgB
            })
            make("mantle.order.OrderItem", {
                orderId: "WFB_O",
                orderItemSeqId: "01",
                orderPartSeqId: "01",
                productId: "WFB_SVC",
                itemTypeEnumId: "ItemProduct",
                quantity: 1,
                unitAmount: 100
            })
            make("mantle.order.OrderItemWorkEffort", {
                orderId: "WFB_O",
                orderItemSeqId: "01",
                workEffortId: "WFB_P2",
                requiredWork: "Y"
            })
        } finally {
            ec.artifactExecution.enableAuthz()
        }
        const fulfilled = () =>
            call("mantle.order.OrderServices.isFulfilled#OrderItem", {orderId: "WFB_O", orderItemSeqId: "01"}).isFulfilled
        const clerk = under("WFS_CLK", null, () => ({
            finds: Array.from(ec.entity.find(WORK).condition("workEffortId", "like", "WFB_P%").orderBy("workEffortId").list()).map(
                row => row.workEffortId
            ),
            billed: call("mantle.account.InvoiceServices.create#ProjectInvoiceItems", {
                workEffortId: "WFB_P",
                approvedOnly: true,
                timeEntryIdList: ["WFB_T1", "WFB_T2"]
            }),
            open: fulfilled()
        }))
        const detail = under("WFS_CLK", null, () =>
            call("mantle.account.InvoiceServices.get#InvoiceTimeDetail", {invoiceId: clerk.billed.invoiceId}))
        // the same for a colleague on the project, who issues it: on the page, and whole as it is printed
        ec.artifactExecution.disableAuthz()
        person("WFS_ISS", [orgA], "WFS_USER_GRANT", ["RECEIVABLE_VIEW", "RECEIVABLE_EDIT"])
        make("mantle.work.effort.WorkEffortParty", {workEffortId: "WFB_P", partyId: "WFS_ISS", roleTypeId: "Worker", fromDate: 0, statusId: "WeptAssigned"})
        // and for one of the client, which is a company of ours too, who pays it
        person("WFS_PAY", [orgB], "WFS_USER_GRANT", ["PAYABLE_VIEW", "PAYABLE_EDIT"])
        make("mantle.work.effort.WorkEffortParty", {workEffortId: "WFB_P", partyId: "WFS_PAY", roleTypeId: "Worker", fromDate: 0, statusId: "WeptAssigned"})
        ec.artifactExecution.enableAuthz()
        const timeOf = (username, wholeWork) =>
            under(username, null, () => {
                try {
                    return call("mantle.account.InvoiceServices.get#InvoiceTimeDetail", {invoiceId: clerk.billed.invoiceId, wholeWork})
                        .entryList.map(row => row.workEffortName + " " + row.rootWorkEffortId)
                } catch (e) {
                    ec.message.clearErrors()
                    return /RECORD_UNAVAILABLE|PERMISSION_DENIED/.exec(e.message)?.[0]
                }
            })
        const issuer = [timeOf("WFS_ISS", false), timeOf("WFS_ISS", true)]
        const refused = [timeOf("WFS_CLK", true), timeOf("WFS_PAY", true), timeOf("WFS_CON", false)]
        const payer = timeOf("WFS_PAY", false)
        ec.artifactExecution.disableAuthz()
        const links = Array.from(
            ec.entity.find("mantle.work.time.TimeEntry").condition("timesheetId", "WFB_W").list(),
            row => row.invoiceId
        )
        call("update#" + WORK, {workEffortId: "WFB_P2", statusId: "WeComplete"})
        ec.artifactExecution.enableAuthz()
        return {...clerk, detail, issuer, payer, refused, links, done: under("WFS_CLK", null, fulfilled)}
    },
    then({finds, billed, detail, issuer, payer, refused, open, links, done}) {
        finds == []
        billed.invoiceItemCreatedCount == 2
        // the invoice's time is whole, its work by name only to who sees it
        String(detail.hours) == "4" && Number(String(detail.amount)) == 200
        detail.entryList.map(row => [row.workEffortId, row.workEffortName]) == [[null, "Other work"], [null, "Other work"]]
        detail.entryList.every(row => row.rootWorkEffortId == null && row.workTypeEnumId == null) && detail.projectIdList == []
        issuer == [["WFB_P1 WFB_P", "Other work null"], ["WFB_P1 WFB_P", "WFB_P2 WFB_P"]]
        payer == ["WFB_P1 WFB_P", "Other work null"]
        refused == ["PERMISSION_DENIED", "PERMISSION_DENIED", "RECORD_UNAVAILABLE"]
        links == [billed.invoiceId, billed.invoiceId]
        open == false
        done == true
    }
})
