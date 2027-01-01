// Maintenance for a household (mr-home plan/design-home-auto.md §8.1, §11; HA-MEMBER): who belongs to one (MaintenanceAccess.js peopleOf), who is
// told of a problem and of work given to them and in which words (RepairNotices.js), who sees what, that a repair is in no list of tasks,
// and that one that is done books nothing. A business's is as it was. Bob and Carol live in Jones Household and Sam is a child there, Gina
// is its guest and Fred left it; Bob and Erin work at Bob Jones Consulting. The plans of a household are in HouseholdCare.
// Run: ./moq test mr-mantle --spec HouseholdRepairs
const prefix = "HRQ"
const HOME = prefix + "_HOME",
    BUSINESS = prefix + "_BUS"
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdRepairs", call, login})
const BARE = "mantle.spec.HouseholdRepairsBare"
const bare = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: BARE, call, login})
const S = "mantle.work.MaintenanceServices."
const [WORK, REQUEST, THING] = ["mantle.work.effort.WorkEffort", "mantle.request.Request", "mantle.product.asset.Asset"]
const NOTICE = "moqui.security.user.NotificationMessageByUser"
const script = path => ec.resource.script("component://mr-mantle/service/mantle/" + path)
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const short = value => String(value).substring(prefix.length + 1)
const state = {}
// a repair as a row, which Maintenance alone makes
const {own} = script("work/RepairTasks.js")

// what a service answers somebody, or the code it refuses with
function asks(name, household, service, parameters = {}) {
    return as(name, household, () => {
        try {
            return call(service, parameters)
        } catch (error) {
            return /([A-Z][A-Z0-9_]+):/.exec(String(error.message))?.[1] || "ERROR " + error.message
        } finally {
            ec.message.clearErrors()
        }
    })
}
// who was told of a record, "BOB: title", and the topics of it
function told(recordId) {
    assert(ec.factory.waitWorkerPoolEmpty(50), "The notices were not sent")
    const notices = rows(NOTICE, {recordId}).filter(row => String(row.userId).startsWith(prefix))
    return {
        topics: Array.from(new Set(notices.map(row => row.topic))).sort(),
        list: notices.map(row => short(row.userId) + ": " + row.titleText).sort()
    }
}
const order = workEffortId => rows("mantle.work.maintenance.MaintenanceWorkOrder", {workEffortId})[0]
const report = (name, household, target, summary, more = {}) =>
    asks(name, household, S + "report#MaintenanceProblem", {assetId: id(target), summary, ...more})

spec({
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            for (const group of ["USERS", "PLANNERS"])
                make("moqui.security.UserGroup", {userGroupId: id(group), description: "Household repairs " + group})
            for (const userPermissionId of [
                "MAINTENANCE_PLAN",
                "MAINTENANCE_VIEW",
                "MAINTENANCE_REQUEST",
                "MAINTENANCE_SUPERVISE"
            ])
                make("moqui.security.UserGroupPermission", {userGroupId: id("PLANNERS"), userPermissionId, fromDate: 0})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            grant(prefix + "_ADMIN", "ADMIN", ["MANTLE_ACTIVE_ORG", "MANTLE_PRIVATE_CONTACT"], "AUTHZT_ALWAYS")
            make("moqui.security.ArtifactGroup", {artifactGroupId: id("BARE"), description: "Household repairs with no filter"})
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: id("BARE"),
                artifactName: BARE,
                artifactTypeEnumId: "AT_OTHER",
                inheritAuthz: "Y"
            })
            make("moqui.security.ArtifactAuthz", {
                artifactAuthzId: id("BARE"),
                userGroupId: "ALL_USERS",
                artifactGroupId: id("BARE"),
                authzTypeEnumId: "AUTHZT_ALWAYS",
                authzActionEnumId: "AUTHZA_ALL"
            })
            person("BOB", HOME, [HOME], [id("PLANNERS")])
            person("CAROL", HOME, [HOME])
            person("SAM", HOME, [HOME])
            person("GINA", "_NA_", [])
            person("FRED", "_NA_", [])
            person("ERIN", BUSINESS, [], [id("PLANNERS")])
            // a partner of the business, who does not work there
            person("PAT", BUSINESS, [BUSINESS], [id("PLANNERS")])
            for (const name of ["BOB", "ERIN"])
                make("mantle.party.PartyRelationship", {
                    fromPartyId: id(name),
                    toPartyId: BUSINESS,
                    relationshipTypeEnumId: "PrtEmployee",
                    toRoleTypeId: "OrgInternal",
                    fromDate: 0
                })
            make("mantle.party.PartyRelationship", {
                fromPartyId: id("FRED"),
                toPartyId: HOME,
                relationshipTypeEnumId: "PrtMember",
                toRoleTypeId: "OrgInternal",
                fromDate: 0,
                thruDate: 1000
            })
            member("BOB", HOME, "HmkMember")
            member("CAROL", HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("GINA", HOME, "HmkGuest")
            member("FRED", HOME, "HmkMember")
            // Fred had these as he left
            for (const [name, purposeEnumId] of [
                ["LEFT_TASK", "WepTask"],
                ["LEFT_REPAIR", "WepMaintenance"]
            ]) {
                own(() =>
                    make(WORK, {
                        workEffortId: id(name),
                        workEffortName: name,
                        workEffortTypeEnumId: "WetTask",
                        purposeEnumId,
                        statusId: "WeApproved",
                        ownerPartyId: HOME
                    })
                )
                make(WORK + "Party", {
                    workEffortId: id(name),
                    partyId: id("FRED"),
                    roleTypeId: "Assignee",
                    fromDate: 1,
                    thruDate: 2
                })
            }
            call("update#mantle.party.HouseholdMember", {householdMemberId: id("FRED") + "_" + HOME, thruDate: 1000})
            const mine = ["MAINTENANCE_REQUEST", "MAINTENANCE_REQUEST_VIEW_OWN", "MAINTENANCE_RESOURCE_VIEW"]
            for (const permission of mine) for (const name of ["BOB", "CAROL", "SAM"]) allow(name, HOME, permission)
            for (const permission of ["VIEW", "PLAN", "EXECUTE", "SUPERVISE"])
                for (const name of ["BOB", "CAROL"]) allow(name, HOME, "MAINTENANCE_" + permission)
            // a grant that was left to somebody who is a guest tells them of nothing
            allow("GINA", HOME, "MAINTENANCE_PLAN")
            for (const [place, ownerPartyId, facilityTypeEnumId] of [
                ["KITCHEN", HOME, "FcTpRoom"],
                ["OFFICE", BUSINESS, "FcTpRoom"]
            ])
                make("mantle.facility.Facility", {facilityId: id(place), facilityName: place, facilityTypeEnumId, ownerPartyId})
            for (const [thing, assetName, facilityId, ownerPartyId] of [
                ["OVEN", 'The <b>"old"</b> oven', "KITCHEN", HOME],
                ["PRINTER", "Printer", "OFFICE", BUSINESS]
            ])
                make(THING, {
                    assetId: id(thing),
                    assetName,
                    assetTypeEnumId: "AstTpEquipment",
                    ownerPartyId,
                    facilityId: id(facilityId)
                })
            make("mantle.work.maintenance.MaintenancePolicy", {
                organizationPartyId: HOME,
                fromDate: 0,
                closurePolicyEnumId: "MclOnComplete"
            })
            // names as people write them
            call("update#mantle.party.Person", {partyId: id("SAM"), firstName: "<i>Sam</i>", lastName: 'O"Jones'})
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("the people of a household are its members and children, and those of a business who work there", {
    when() {
        return system(() => {
            const {peopleOf, requireMember} = script("work/MaintenanceAccess.js")
            const names = (organizationPartyId, partyIds) =>
                Array.from(peopleOf(organizationPartyId, partyIds), short).sort().join()
            const refused = (organizationPartyId, name) => {
                try {
                    requireMember(organizationPartyId, id(name))
                    return null
                } catch (error) {
                    return error.message
                }
            }
            return {
                home: names(HOME),
                business: names(BUSINESS),
                some: names(HOME, ["CAROL", "GINA", "FRED", "ERIN"].map(id)),
                none: names(HOME, []),
                guest: refused(HOME, "GINA"),
                left: refused(HOME, "FRED"),
                outside: refused(HOME, "ERIN"),
                child: refused(HOME, "SAM"),
                partner: refused(BUSINESS, "PAT")
            }
        })
    },
    then({home, business, some, none, guest, left, outside, child, partner}) {
        home == "BOB,CAROL,SAM"
        business == "BOB,ERIN"
        some == "CAROL"
        none == ""
        guest == "ASSIGNEE_UNAVAILABLE: Choose somebody who lives in this household"
        left == guest
        outside == guest
        child == null
        partner == "ASSIGNEE_UNAVAILABLE: Person " + id("PAT") + " does not work for the organization"
    }
})

feature("a problem is told to who plans the repairs there, by the words of a home, and never to who reported it", {
    when() {
        const reported = report("SAM", HOME, "OVEN", 'It sparks & "hums"')
        state.requestId = reported.requestId
        const own = report("CAROL", HOME, "OVEN", "The door is loose")
        const work = report("BOB", undefined, "PRINTER", "No toner")
        // one that came by another way than the report, which takes no markup, and of nothing in particular
        const requestId = id("LOADED")
        system(() => {
            make(REQUEST, {
                requestId,
                requestTypeEnumId: "RqtMaintenance",
                statusId: "ReqSubmitted",
                requestName: "<script>x</script>",
                organizationPartyId: HOME,
                filedByPartyId: id("CAROL")
            })
            call("mantle.request.RequestServices.notify#RequestTriage", {requestId, force: true})
        })
        return {
            child: told(reported.requestId),
            own: told(own.requestId),
            work: told(work.requestId),
            workId: work.requestId,
            loaded: told(requestId)
        }
    },
    then({child, own, work, workId, loaded}) {
        const problem = '<i>Sam</i> O"Jones reported a problem with The <b>"old"</b> oven: It sparks & "hums"'
        child.topics == ["HouseholdProblemReported"]
        child.list == ["BOB: " + problem, "CAROL: " + problem]
        own.list == ['BOB: CAROL Household mode reported a problem with The <b>"old"</b> oven: The door is loose']
        loaded.list.includes("BOB: CAROL Household mode reported a problem: <script>x</script>")
        loaded.list.filter(text => text.startsWith("CAROL")).length == 0
        // a business's goes as ever to its planners, and to nobody at home
        work.topics == ["RequestTriage"]
        work.list == ["ERIN: New request " + workId + ": Problem reported on Printer"]
    }
})

feature("each sees the problems of where they are, and a child their own", {
    when() {
        const list = (name, household, parameters = {}) => {
            const out = asks(name, household, S + "find#MaintenanceRequests", {statusId: "all", pageNoLimit: true, ...parameters})
            return typeof out === "string" ? out : Array.from(out.requestList, row => row.requestName).sort()
        }
        // the same under a grant that has no filter of organizations
        const unfiltered = name =>
            bare.as(name, undefined, () => {
                const out = call(S + "find#MaintenanceRequests", {statusId: "all", pageNoLimit: true})
                return Array.from(out.requestList, row => row.requestName).filter(text => /sparks|loose|script/.test(text)).length
            })
        // he may follow his own at work too
        system(() =>
            make("moqui.security.UserGroupPermission", {
                userGroupId: id("USERS"),
                userPermissionId: "MAINTENANCE_REQUEST_VIEW_OWN",
                fromDate: 0
            })
        )
        const mine = list("SAM", HOME)
        return {
            child: mine.join(),
            childAtWork: list("SAM", undefined).join(),
            unfiltered: ["SAM", "BOB", "john.doe"].map(unfiltered),
            member: list("CAROL", HOME).length,
            both: {home: list("BOB", HOME).length, work: list("BOB", undefined).join()},
            admin: list("john.doe", undefined).filter(name => /sparks|loose|script/.test(name)).length,
            adminNamed: list("john.doe", undefined, {organizationPartyId: HOME}).length,
            guest: list("GINA", HOME),
            colleague: list("ERIN", undefined).join(),
            triage: ["SAM", "GINA"].map(name =>
                asks(name, HOME, S + "triage#MaintenanceRequest", {requestId: state.requestId, decision: "create"})
            ),
            outside: [
                ["ERIN", undefined],
                ["BOB", undefined],
                ["john.doe", undefined]
            ].map(([name, household]) =>
                asks(name, household, S + "triage#MaintenanceRequest", {requestId: state.requestId, decision: "create"})
            )
        }
    },
    then({child, childAtWork, unfiltered, member, both, admin, adminNamed, guest, colleague, triage, outside}) {
        child == 'It sparks & "hums"'
        childAtWork == ""
        unfiltered == [0, 0, 0]
        member == 3
        both == {home: 3, work: "No toner"}
        admin == 0
        adminNamed == 0
        guest == []
        colleague == "No toner"
        triage == ["PERMISSION_DENIED", "RECORD_UNAVAILABLE"]
        outside == ["RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE"]
    }
})

feature("a repair goes to who lives there, who is told by whom it was given", {
    when() {
        const made = asks("CAROL", HOME, S + "triage#MaintenanceRequest", {requestId: state.requestId, decision: "create"})
        const workEffortId = (state.workEffortId = made.workEffortId)
        const give = (who, names, isAtWork = false) => {
            const out = asks(who, isAtWork ? undefined : HOME, S + "schedule#MaintenanceWorkOrder", {
                workEffortId,
                assigneePartyIds: names.map(id)
            })
            return typeof out === "string" ? out : Array.from(out.addedPartyIds, short).join()
        }
        const refused = ["GINA", "FRED", "ERIN"].map(name => give("CAROL", [name]))
        const outside = [give("ERIN", ["ERIN"], true), give("BOB", ["BOB"], true), give("SAM", ["SAM"])]
        const given = give("CAROL", ["CAROL", "BOB"])
        return {made, refused, outside, given, notices: told(workEffortId), status: rows(WORK, {workEffortId})[0].statusId}
    },
    then({refused, outside, given, notices, status}) {
        refused == ["ASSIGNEE_UNAVAILABLE", "ASSIGNEE_UNAVAILABLE", "ASSIGNEE_UNAVAILABLE"]
        outside == ["RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE", "PERMISSION_DENIED"]
        given == "CAROL,BOB"
        status == "WeApproved"
        const title = 'CAROL Household mode gave you this to do: It sparks & "hums" (The <b>"old"</b> oven)'
        notices.topics == ["HouseholdRepairGiven"]
        notices.list == ["BOB: " + title]
    }
})

feature("it is in no list of tasks, as an ordinary one of the household is, and no service of tasks changes it", {
    when() {
        const {workEffortId} = state
        const day = offset => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
        system(() => {
            const due = {estimatedCompletionDate: new Date(), estimatedStartDate: new Date()}
            call("update#" + WORK, {workEffortId, ...due})
            make(WORK, {
                workEffortId: id("SHOPPING"),
                workEffortName: "Shopping",
                workEffortTypeEnumId: "WetTask",
                purposeEnumId: "WepTask",
                statusId: "WeInPlanning",
                ownerPartyId: HOME,
                ...due
            })
            // Bob has both, and so has the guest, whom no service gives the repair
            for (const [workId, name] of [
                [id("SHOPPING"), "BOB"],
                [id("SHOPPING"), "GINA"],
                [workEffortId, "GINA"]
            ])
                make(WORK + "Party", {workEffortId: workId, partyId: id(name), roleTypeId: "Assignee", fromDate: 1})
            for (const permission of ["VIEW", "MEMBER_MANAGE", "ACCESS_MANAGE"]) allow("CAROL", HOME, "HOUSEHOLD_" + permission)
        })
        // whether an answer has the task and the repair
        const which = (answer, ...others) =>
            [id("SHOPPING"), workEffortId, ...others].map(each => JSON.stringify(answer ?? "").includes(each)).join()
        const inHome = (name, service, parameters = {}) =>
            as(name, HOME, () => {
                try {
                    const out = ec.service.sync().name(service).parameters(parameters).call()
                    assert(!ec.message.hasError(), ec.message.getErrorsString())
                    return out
                } finally {
                    ec.message.clearErrors()
                }
            })
        const T = "mantle.work.TaskServices."
        const left = JSON.stringify(
            inHome("CAROL", "mantle.party.HouseholdServices.find#UnassignedTasks", {organizationPartyId: HOME}).taskList
        )
        const phone = as("BOB", undefined, () =>
            Array.from(
                ec.service.sync().name("mantle.work.CalendarDavServices.get#TaskObjectTags").disableAuthz().call().objectList
            )
        )
        const changes = as("BOB", HOME, () => {
            const found = call(T + "get#TaskAccess", {workEffortId, need: "check"}).found
            try {
                call(T + "update#Task", {workEffortId, statusId: "WeComplete"})
                return [found, "changed"]
            } catch (error) {
                return [found, error.message]
            } finally {
                ec.message.clearErrors()
            }
        })
        const {isOwnService} = script("work/WorkScope.js")
        return {
            mine: which(inHome("BOB", T + "get#MyTasks").taskList),
            calendar: which(
                inHome("BOB", T + "get#FullCalendarData", {partyId: id("BOB"), start: day(-2), end: day(2)}).eventList
            ),
            today: which(inHome("BOB", "mantle.work.WorkEffortServices.get#UserTodayItems")),
            guest: which(inHome("CAROL", "mantle.party.HouseholdOutsideServices.find#GuestThings", {organizationPartyId: HOME})),
            invited: as("CAROL", HOME, () => {
                const {options, chosen} = script("party/HouseholdInvited.js")
                const keys = Array.from(options(HOME, "")).map(row => row.thingKey)
                const key = keys.find(each => each.includes(id("SHOPPING"))) || ""
                return [which(keys), chosen(HOME, [key, key.replace(id("SHOPPING"), workEffortId)]).length]
            }),
            left: ["LEFT_TASK", "LEFT_REPAIR"].map(name => left.includes(id(name))),
            phone: which(phone),
            changes,
            isBusiness: isOwnService()({purposeEnumId: "WepMaintenance", organizationPartyId: BUSINESS}),
            status: rows(WORK, {workEffortId})[0].statusId
        }
    },
    then({mine, calendar, today, guest, invited, left, phone, changes, isBusiness, status}) {
        mine == "true,false"
        calendar == "true,false"
        today == "true,false"
        guest == "true,false"
        invited == ["true,false", 1]
        left == [true, false]
        phone == "true,false"
        changes[0] == false
        changes[1].includes("This is a repair or care of the household; it is changed on its own page") &&
            !/work order|maintenance/i.test(changes[1])
        isBusiness == false
        status == "WeApproved"
    }
})

feature("done with what a home says of it, a repair is closed, books nothing and has no downtime", {
    when() {
        const {workEffortId} = state
        // what the household and its repair have in the ledger, out of service and as reminders
        const booked = () =>
            [
                ["mantle.ledger.transaction.AcctgTrans", {organizationPartyId: HOME}],
                ["mantle.work.effort.ResourceUnavailability", {assetId: id("OVEN")}],
                [WORK + "Reminder", {workEffortId}]
            ].map(([entity, conditions]) => rows(entity, conditions).length)
        const act = (name, household, action, more = {}) => {
            const out = asks(name, household, S + "transition#MaintenanceWorkOrder", {workEffortId, action, ...more})
            return typeof out === "string" ? out : out.statusId
        }
        const colleague = act("ERIN", undefined, "start")
        const atWork = act("BOB", undefined, "start")
        const child = act("SAM", HOME, "start")
        const started = act("BOB", HOME, "start")
        const held = act("BOB", HOME, "hold", {holdReasonEnumId: "MhrParts"})
        const resumed = act("BOB", HOME, "resume")
        const done = act("BOB", HOME, "complete", {outcomeEnumId: "MoutNotRepaired", dispositionEnumId: "MdispRestricted"})
        return {
            colleague,
            atWork,
            child,
            started,
            held,
            resumed,
            done,
            booked: booked(),
            request: rows(REQUEST, {requestId: state.requestId})[0].statusId
        }
    },
    then({colleague, atWork, child, started, held, resumed, done, booked}) {
        colleague == "RECORD_UNAVAILABLE"
        atWork == "RECORD_UNAVAILABLE"
        child == "PERMISSION_DENIED"
        started == "WeInProgress"
        held == "WeOnHold"
        resumed == "WeInProgress"
        done == "WeClosed"
        booked == [0, 0, 0]
    }
})

feature("a contractor of a business has the work that they are on, and one who comes to a home has nothing by that", {
    when() {
        const has = (ownerPartyId, name, household) => {
            const workEffortId = id("C_" + name)
            system(() => {
                make(WORK, {
                    workEffortId,
                    ownerPartyId,
                    workEffortTypeEnumId: "WetTask",
                    workEffortName: "Roof",
                    statusId: "WeApproved"
                })
                make(WORK + "Party", {workEffortId, partyId: id(name), roleTypeId: "Contractor", fromDate: 0})
            })
            return as(
                name,
                household,
                () => script("work/MaintenanceAccess.js").assignment({partyId: id(name)}, workEffortId).root
            )
        }
        return {business: has(BUSINESS, "ERIN"), home: has(HOME, "SAM", HOME)}
    },
    then({business, home}) {
        business == true
        home == false
    }
})
