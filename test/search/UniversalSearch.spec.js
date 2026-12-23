// The universal search's per-user limits (mantle.search.UniversalSearchServices.search#Universal) and lookup by id of a
// request and a communication event (mantle.GeneralServices.lookup#ById). Two employees of ORG_ZIZI_RETAIL search
// with the user organization filter that every IronStone app's authz carries. New spec, no Groovy original.
const effectiveTime = Date.now()
const dayMillis = 86400000
const word = "Zyxwvut"
const searchTypes = "MantleProject,MantleTask,MantleEvent,MantleRequest,MantleCommunicationEvent"
const records = ["MantleTask:USS-T1", "MantleTask:USS-T2", "MantleTask:USS-T3", "MantleTask:USS-T4", "MantleTask:USS-T5", "MantleEvent:USS-E1",
    "MantleProject:USSP1", "MantleRequest:USS-R1", "MantleCommunicationEvent:USS-C1", "MantleCommunicationEvent:USS-C2"]
let partyAId, partyBId
const num = (value) => value == null ? 0 : Number(String(value))

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() },
})

// index the records now rather than wait for the data feed's worker
function indexRecords(documentId, keyField, ids) {
    for (const id of ids) ec.search.indexDocuments(ec.entity.getDataDocuments(documentId, { [keyField]: id }))
}

// search as a user with authz on, as a screen would: its organizations in the user context, then the search; the
// results are "type:id" for the records of this spec
function searchAs(username) {
    login(username, "Lantern-quartz-41!")
    call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
    const orgIds = ec.user.context.filterOrgIds
    ec.artifactExecution.enableAuthz()
    try {
        const out = call("mantle.search.UniversalSearchServices.search#Universal", { q: word, entityType: searchTypes, limit: 50, highlight: false })
        return { orgIds, found: out.results.map((result) => `${result.entityType}:${result.id}`).filter((key) => records.includes(key)).sort() }
    } finally {
        ec.artifactExecution.disableAuthz()
        for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
        login("john.doe")
    }
}

feature("two employees of an organization whose search authz carries the user organization filter", {
    when() {
        const searchAvailable = ec.search.isAvailable()
        call("create#moqui.security.UserGroup", { userGroupId: "USS_SEARCH", description: "Universal search scope test" })
        call("create#moqui.security.ArtifactGroup", { artifactGroupId: "USS_SEARCH", description: "Universal search" })
        for (const artifactName of ["mantle.search.UniversalSearchServices.search#Universal", "mantle.GeneralServices.lookup#ById",
            "mantle.GeneralServices.search#MantleFiltered",
            "mantle.order.OrderInfoServices.get#OrderDisplayInfo"]) {
            call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "USS_SEARCH", artifactTypeEnumId: "AT_SERVICE",
                artifactName, nameIsPattern: "N", inheritAuthz: "Y" })
        }
        call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: "USS_SEARCH", userGroupId: "USS_SEARCH", artifactGroupId: "USS_SEARCH",
                authzTypeEnumId: "AUTHZT_ALLOW", authzActionEnumId: "AUTHZA_ALL" })
        call("create#moqui.security.ArtifactAuthzFilter", { artifactAuthzId: "USS_SEARCH", entityFilterSetId: "MANTLE_USER_ORG" })
        const userIds = []
        for (const [first, username] of [["Avery", "uss.avery"], ["Blake", "uss.blake"]]) {
            const partyId = call("mantle.party.PartyServices.create#Person", { firstName: first, lastName: "Searchscope" }).partyId
            userIds.push(call("mantle.party.PartyServices.create#PartyUserAccount", { partyId, emailAddress: `${username}@example.com`, username,
                    newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" }).userId)
            call("create#mantle.party.PartyRelationship", { relationshipTypeEnumId: "PrtEmployee", fromPartyId: partyId, fromRoleTypeId: "Employee",
                    toPartyId: "ORG_ZIZI_RETAIL", toRoleTypeId: "OrgInternal", fromDate: effectiveTime - dayMillis })
            call("create#moqui.security.UserGroupMember", { userGroupId: "USS_SEARCH", userId: userIds[userIds.length - 1], fromDate: effectiveTime - dayMillis })
            if (first === "Avery") partyAId = partyId
            else partyBId = partyId
        }
        const orgInfo = call("mantle.party.PartyServices.get#PartyOrganizationInfo", { partyId: partyAId })
        return { searchAvailable, userIds, orgInfo }
    },
    then({ searchAvailable, userIds, orgInfo }) {
        searchAvailable
        userIds.length == 2
        partyAId != null
        partyBId != null
        orgInfo.filterOrgIds.includes("ORG_ZIZI_RETAIL")
    },
})

feature("tasks, an event, a project, a request and messages, some naming the first employee, indexed", {
    when() {
        // the first employee is assigned to USS-T1, was assigned to USS-T2 until yesterday and is assigned to USS-T5 until
        // tomorrow; USS-T3 is the organization's and USS-T4 its parent's, which the employees are not part of; the creator,
        // john.doe, owns USS-T1, USS-T2 and USS-T5
        call("mantle.work.TaskServices.create#Task", { workEffortId: "USS-T1", workEffortName: `${word} assigned task`, assignToPartyId: partyAId })
        call("mantle.work.TaskServices.create#Task", { workEffortId: "USS-T2", workEffortName: `${word} unassigned task` })
        call("create#mantle.work.effort.WorkEffortParty", { workEffortId: "USS-T2", partyId: partyAId, roleTypeId: "Assignee",
                fromDate: effectiveTime - 3 * dayMillis, thruDate: effectiveTime - dayMillis, statusId: "WeptAssigned" })
        call("mantle.work.TaskServices.create#Task", { workEffortId: "USS-T5", workEffortName: `${word} ending task` })
        call("create#mantle.work.effort.WorkEffortParty", { workEffortId: "USS-T5", partyId: partyAId, roleTypeId: "Assignee",
                fromDate: effectiveTime - 3 * dayMillis, thruDate: effectiveTime + dayMillis, statusId: "WeptAssigned" })
        call("mantle.work.TaskServices.create#Task", { workEffortId: "USS-T3", workEffortName: `${word} organization task`, ownerPartyId: "ORG_ZIZI_RETAIL" })
        call("mantle.work.TaskServices.create#Task", { workEffortId: "USS-T4", workEffortName: `${word} parent organization task`, ownerPartyId: "ORG_ZIZI_CORP" })
        // an event the first employee owns, and a project the organization is the vendor of
        call("create#mantle.work.effort.WorkEffort", { workEffortId: "USS-E1", workEffortTypeEnumId: "WetEvent", workEffortName: `${word} planning event`,
                statusId: "WeInPlanning", ownerPartyId: partyAId, estimatedStartDate: effectiveTime + dayMillis })
        call("mantle.work.ProjectServices.create#Project", { workEffortId: "USSP1", workEffortName: `${word} project`, vendorPartyId: "ORG_ZIZI_RETAIL" })
        // a request the first employee reported
        call("create#mantle.request.Request", { requestId: "USS-R1", requestName: `${word} access request`, requestTypeEnumId: "RqtSupport",
                statusId: "ReqSubmitted", requestDate: effectiveTime })
        call("create#mantle.request.RequestParty", { requestId: "USS-R1", partyId: partyAId, roleTypeId: "Reporter", fromDate: effectiveTime })
        // a message to the first employee, and one the second employee watches
        call("create#mantle.party.communication.CommunicationEvent", { communicationEventId: "USS-C1", communicationEventTypeId: "Message",
                statusId: "CeSent", fromPartyId: "EX_JOHN_DOE", toPartyId: partyAId, subject: `${word} hello`, body: "To the first employee", entryDate: effectiveTime })
        call("create#mantle.party.communication.CommunicationEvent", { communicationEventId: "USS-C2", communicationEventTypeId: "Message",
                statusId: "CeSent", fromPartyId: "EX_JOHN_DOE", toPartyId: "ORG_ZIZI_CORP", subject: `${word} update`, body: "To the parent", entryDate: effectiveTime })
        call("create#mantle.party.communication.CommunicationEventParty", { communicationEventId: "USS-C2", partyId: partyBId, roleTypeId: "Watcher" })

        indexRecords("MantleTask", "workEffortId", ["USS-T1", "USS-T2", "USS-T3", "USS-T4", "USS-T5"])
        indexRecords("MantleEvent", "workEffortId", ["USS-E1"])
        indexRecords("MantleProject", "workEffortId", ["USSP1"])
        indexRecords("MantleRequest", "requestId", ["USS-R1"])
        indexRecords("MantleCommunicationEvent", "communicationEventId", ["USS-C1", "USS-C2"])
        const expired = ec.search.getDocument("MantleTask", "USS-T2")
        const ending = ec.search.getDocument("MantleTask", "USS-T5")
        const request = ec.search.getDocument("MantleRequest", "USS-R1")
        return { expired, ending, request }
    },
    then({ expired, ending, request }) {
        ending.parties.length == 1
        ending.parties[0].partyThruDate != null
        expired.parties.length == 1
        expired.parties[0].partyId == partyAId
        expired.parties[0].partyThruDate != null
        request.parties[0].partyId == partyAId
        request.parties[0].partyThruDate == null
    },
})

// only a current party row counts (SearchScope.js thru): USS-T2, which the first employee was on until yesterday, is no
// hit; USS-T5, which they are on until tomorrow, is one, as is the request whose party row has no thru date
feature("with the organization filter on, the first employee finds what names them and the organization's records", {
    when() { return searchAs("uss.avery") },
    then({ orgIds, found }) {
        orgIds.includes("ORG_ZIZI_RETAIL")
        found == ["MantleCommunicationEvent:USS-C1", "MantleEvent:USS-E1", "MantleProject:USSP1", "MantleRequest:USS-R1",
            "MantleTask:USS-T1", "MantleTask:USS-T3", "MantleTask:USS-T5"]
    },
})

// Marble's general search has the same scope clauses (SearchScope.js scopeClauses): the task of the ended party row is no
// hit and is not counted, the one of the row that ends tomorrow is
feature("the general search finds a task by a current party row only, as the universal search does", {
    when() {
        login("uss.avery", "Lantern-quartz-41!")
        call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
        ec.artifactExecution.enableAuthz()
        try {
            const out = call("mantle.GeneralServices.search#MantleFiltered",
                { indexName: "mantle", documentType: "MantleTask", queryString: word, pageSize: 100 })
            return { count: num(out.documentListCount), found: (out.documentList || []).map((document) => document._id).sort() }
        } finally {
            ec.artifactExecution.disableAuthz()
            for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
            login("john.doe")
        }
    },
    then({ count, found }) {
        found == ["USS-T1", "USS-T3", "USS-T5"]
        count == 3
    },
})

feature("the second employee finds only the organization's records and the message they are a party to", {
    when() { return searchAs("uss.blake") },
    then({ orgIds, found }) {
        orgIds.includes("ORG_ZIZI_RETAIL")
        found == ["MantleCommunicationEvent:USS-C2", "MantleProject:USSP1", "MantleTask:USS-T3"]
    },
})

feature("without an organization filter every type is searched as before", {
    when() {
        const out = call("mantle.search.UniversalSearchServices.search#Universal", { q: word, entityType: searchTypes, limit: 50, highlight: false })
        return { found: out.results.map((result) => `${result.entityType}:${result.id}`).filter((key) => records.includes(key)).sort() }
    },
    then({ found }) {
        found == records.slice().sort()
    },
})

feature("a task result has its name as the title, its id as the code and the IronStone TaskDetail link", {
    when() {
        const out = call("mantle.search.UniversalSearchServices.search#Universal", { q: word, entityType: "MantleTask,MantleRequest", limit: 50, highlight: false })
        const task = out.results.find((result) => result.entityType === "MantleTask" && result.id === "USS-T1")
        const request = out.results.find((result) => result.entityType === "MantleRequest" && result.id === "USS-R1")
        return { task, request }
    },
    then({ task, request }) {
        task != null
        task.title == `${word} assigned task`
        task.code == "USS-T1"
        task.url == "/apps/Commons/Tasks/TaskDetail?workEffortId=USS-T1"
        task.linkLabel == "Task"
        request.title == `${word} access request`
        request.url == "/apps/Commons/Requests/RequestDetail?requestId=USS-R1"
    },
})

feature("lookup by id finds a request and a communication event", {
    when() {
        const request = call("mantle.GeneralServices.lookup#ById", { lookupId: "USS-R1" })
        const message = call("mantle.GeneralServices.lookup#ById", { lookupId: "USS-C1" })
        const unknown = call("mantle.GeneralServices.lookup#ById", { lookupId: "NO-SUCH-ID-ANYWHERE" })
        return { request, message, unknown }
    },
    then({ request, message, unknown }) {
        request.requestId == "USS-R1"
        request.request.requestName == `${word} access request`
        request.communicationEventId == null
        message.communicationEventId == "USS-C1"
        message.communicationEvent.toPartyId == partyAId
        message.requestId == null
        unknown.requestId == null
        unknown.communicationEventId == null
    },
})

feature("order lookup and display require a visible part under organization scope", {
    when() {
        for (const [orderId, vendorPartyId] of [["USS-ORDER-LOCAL", "ORG_ZIZI_RETAIL"], ["USS-ORDER-OTHER", "ORG_ZIZI_CORP"]]) {
            call("create#mantle.order.OrderHeader", { orderId, statusId: "OrderOpen", currencyUomId: "USD" })
            call("create#mantle.order.OrderPart", { orderId, orderPartSeqId: "01", vendorPartyId, customerPartyId: "CustJqp" })
        }
        login("uss.avery", "Lantern-quartz-41!")
        call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
        ec.artifactExecution.enableAuthz()
        try {
            const lookup = orderId => call("mantle.GeneralServices.lookup#ById", { lookupId: orderId })
            const local = lookup("USS-ORDER-LOCAL")
            const other = lookup("USS-ORDER-OTHER")
            const localDisplay = call("mantle.order.OrderInfoServices.get#OrderDisplayInfo", { orderId: "USS-ORDER-LOCAL" })
            ec.message.pushErrors()
            let otherDisplay, refusal
            try {
                otherDisplay = ec.service.sync().name("mantle.order.OrderInfoServices.get#OrderDisplayInfo")
                    .parameters({ orderId: "USS-ORDER-OTHER" }).call()
                refusal = ec.message.getErrorsString()
            } catch (error) {
                refusal = String(error.message || error)
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
            }
            return { local, other, localDisplay, otherDisplay, refusal }
        } finally {
            ec.artifactExecution.disableAuthz()
            for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
            login("john.doe")
        }
    },
    then({ local, other, localDisplay, otherDisplay, refusal }) {
        local.orderId == "USS-ORDER-LOCAL"
        local.orderHeader.orderId == "USS-ORDER-LOCAL"
        other.orderId == null
        other.orderHeader == null
        localDisplay.orderHeader.orderId == "USS-ORDER-LOCAL"
        localDisplay.orderItemList.length == 0
        otherDisplay?.orderHeader == null
        refusal.includes("Order not found")
    },
})

// a hit the search leaves out is not counted: a record the index still has but the user may not see (here one gone since
// it was indexed; a confidential case, a hidden applicant or task alike) makes its type's total and facet count the page's,
// so a query's total never tells that such a record matches (SEC-DAT-82)
feature("a hit the search leaves out counts in neither the total nor the type facet", {
    when() {
        call("create#mantle.request.Request", { requestId: "USS-R9", requestName: "Qwplmkn hidden request", requestTypeEnumId: "RqtSupport",
                statusId: "ReqSubmitted", requestDate: effectiveTime })
        indexRecords("MantleRequest", "requestId", ["USS-R9"])
        ec.entity.find("mantle.request.Request").condition("requestId", "USS-R9").disableAuthz().one().delete()
        const out = call("mantle.search.UniversalSearchServices.search#Universal", { q: "qwplmkn", entityType: "MantleRequest", limit: 20,
                highlight: false, facets: ["entityType"] })
        const shown = call("mantle.search.UniversalSearchServices.search#Universal", { q: word, entityType: "MantleRequest", limit: 20,
                highlight: false, facets: ["entityType"] })
        const requestFacets = (out.facetCounts.entityType || []).filter((facet) => facet.value == "MantleRequest" && num(facet.count) > 0)
        return { out, shown, requestFacets }
    },
    then({ out, shown, requestFacets }) {
        out.results.length == 0
        num(out.total) == 0
        requestFacets.length == 0
        // a type with nothing left out keeps the index's count
        num(shown.total) == shown.results.length
        shown.results.some((result) => result.id == "USS-R1")
        shown.totalRelation == "eq"
    },
})

// a later page, or a page that does not hold the whole match, cannot tell whether the matches it does not hold are hidden
// ones: a type with a per-hit rule is counted from the page, never the index's count (SEC-DAT-82, a second page)
feature("no page of a partly hidden match counts the hidden record", {
    when() {
        for (const [requestId, name] of [["USS-R10", "Vbnrtyq first request"], ["USS-R11", "Vbnrtyq second request"],
                ["USS-R12", "Vbnrtyq hidden request"]])
            call("create#mantle.request.Request", { requestId, requestName: name, requestTypeEnumId: "RqtSupport",
                    statusId: "ReqSubmitted", requestDate: effectiveTime })
        indexRecords("MantleRequest", "requestId", ["USS-R10", "USS-R11", "USS-R12"])
        ec.entity.find("mantle.request.Request").condition("requestId", "USS-R12").disableAuthz().one().delete()
        const pages = [0, 1, 2].map((offset) => call("mantle.search.UniversalSearchServices.search#Universal", { q: "vbnrtyq",
                entityType: "MantleRequest", limit: 1, offset, highlight: false, facets: ["entityType"] }))
        return {
            totals: pages.map((page) => num(page.total)),
            relations: pages.map((page) => page.totalRelation),
            facetCounts: pages.map((page) => (page.facetCounts.entityType || []).filter((facet) => facet.value == "MantleRequest")
                .reduce((acc, facet) => acc + num(facet.count), 0)),
            shown: pages.reduce((acc, page) => acc + page.results.length, 0)
        }
    },
    then({ totals, relations, facetCounts, shown }) {
        shown == 2
        totals.every((total) => total <= 2)
        relations.every((relation) => relation == "gte")
        facetCounts.every((count) => count <= 2)
    },
})

// a task the user may not name (get#TaskAccess, as IronStone's Commons Search asks it for each hit) is no hit, and is counted
// in neither the total nor the type facet, on any page: here a confidential task of the organization's project, which only
// its own parties and the project's managers see (Big-Reviews1 small faults 2)
feature("a task the user may not name is no hit and no count", {
    when() {
        call("mantle.work.ProjectServices.create#Project", { workEffortId: "USSP2", workEffortName: "Rtyuiop project", vendorPartyId: "ORG_ZIZI_RETAIL",
                visibilityEnumId: "WevGeneral" })
        call("mantle.work.TaskServices.create#Task", { workEffortId: "USS-T6", rootWorkEffortId: "USSP2", workEffortName: "Rtyuiop confidential task",
                ownerPartyId: "ORG_ZIZI_RETAIL", visibilityEnumId: "WevConfidential" })
        indexRecords("MantleTask", "workEffortId", ["USS-T6"])
        login("uss.blake", "Lantern-quartz-41!")
        call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
        ec.artifactExecution.enableAuthz()
        try {
            const out = call("mantle.search.UniversalSearchServices.search#Universal", { q: "rtyuiop", entityType: "MantleTask", limit: 20,
                    highlight: false, facets: ["entityType"] })
            return { ids: out.results.map((result) => result.id), total: num(out.total),
                facet: (out.facetCounts.entityType || []).reduce((acc, facet) => acc + num(facet.count), 0) }
        } finally {
            ec.artifactExecution.disableAuthz()
            for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
            login("john.doe")
        }
    },
    then({ ids, total, facet }) {
        ids == []
        total == 0
        facet == 0
    },
})
