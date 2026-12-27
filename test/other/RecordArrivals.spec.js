// What comes to a record is told to those who have it open (service/mantle/record/RecordArrivals.js): a work item new in a project
// or moved to it, a file new on a record or put back from the trash, a file new on an order. No page is open here: what the rules
// say goes to a stand-in (RecordArrivalsSpecScreen.xml). That an open page then shows it is mr-boss's acceptance walk EntityWatchWalk.
// Run: ./moq test mr-mantle --spec RecordArrivals
const SCREEN = "component://mr-mantle/test/other/RecordArrivalsSpecScreen.xml"
const WORK = "mantle.work.effort.WorkEffort"
const REQUEST = "mantle.request.Request"
const CONTENT = "mantle.record.RecordContent"
const ORDER = "mantle.order.OrderHeader"

/** The records said to have changed while the service ran, what it answered, and its errors. */
const toldBy = (service, values, fails) =>
    JSON.parse(ec.screen.makeTest().rootScreen(SCREEN).render("call", {service, values: JSON.stringify(values), ...(fails ? {fails: "Y"} : {})}, "post").output)
const project = workEffortId => toldBy("mantle.work.ProjectServices.create#Project", {workEffortId, workEffortName: "Arrivals " + workEffortId})

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanupSpec() { ec.artifactExecution.enableAuthz() }
})

feature("a work item new in a project or moved to it is told to the project; another change of it, and a new project, are not", {
    when() {
        const projects = ["RCAA", "RCAB"].map(project)
        const made = toldBy("mantle.work.TaskServices.create#Task", {rootWorkEffortId: "RCAA", workEffortName: "Arrives"})
        const {workEffortId} = made.out
        return {
            projects,
            made,
            named: toldBy("update#" + WORK, {workEffortId, workEffortName: "Renamed", rootWorkEffortId: "RCAA"}),
            moved: toldBy("update#" + WORK, {workEffortId, rootWorkEffortId: "RCAB"})
        }
    },
    then({projects, made, named, moved}) {
        projects.flatMap(one => one.told) == []
        made.told == [`${WORK} RCAA`]
        named.told == []
        moved.told == [`${WORK} RCAB`]
        ;[...projects, made, named, moved].map(one => one.errors).join("") == ""
    }
})

feature("a file new on a record is told, and one put back; one changed or removed is a change of its own row", {
    when() {
        const {requestId} = call("mantle.request.RequestServices.create#Request", {requestName: "Arrivals", requestTypeEnumId: "RqtSupport"})
        const made = toldBy("create#" + CONTENT, {recordEntityName: REQUEST, recordId: requestId, description: "One"})
        const {recordContentId} = made.out
        const change = values => toldBy("update#" + CONTENT, {recordContentId, ...values})
        return {requestId, made, changes: [change({description: "The first"}), change({thruDate: Date.now()}), change({thruDate: null})]}
    },
    then({requestId, made, changes}) {
        made.told == [`${REQUEST} ${requestId}`]
        changes.map(one => one.told) == [[], [], [`${REQUEST} ${requestId}`]]
        changes.map(one => one.errors).join("") == ""
    }
})

feature("a file new on an order is told, and is there also when nobody can be told", {
    when() {
        call("create#" + ORDER, {orderId: "RCA_ORDER", statusId: "OrderOpen"})
        const add = fails => toldBy("create#mantle.order.OrderContent", {orderId: "RCA_ORDER", description: "A note"}, fails)
        const [made, failed] = [add(), add(true)]
        return {made, failed, kept: ec.entity.find("mantle.order.OrderContent").condition("orderContentId", failed.out.orderContentId).count()}
    },
    then({made, failed, kept}) {
        made.told == [`${ORDER} RCA_ORDER`]
        failed.told == made.told
        failed.errors == ""
        kept == 1
    }
})
