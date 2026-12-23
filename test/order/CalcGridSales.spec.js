// The sales access profile of CalcGrid (data/10-seed/Sales.xml; mr-moqui plans/archive/IronCalc-DB.md, Access and row scope,
// crates/moqui-calc/src/profile.rs), through org.moqui.calc.CalcServices as a screen would call them, with authorization on:
// a holder of the profile reads the orders of the organizations they work in and none of another's, on a data sheet over a
// view; an entity the profile does not offer, and an offered one no organization filter applies to, are refused; a user
// with no organization reads no row; a payroll-origin invoice or payment is on no sheet and in no summary (CALC_NO_PAYROLL);
// a document saved by an author and shared with the group shows each reader their own rows; only an author makes and saves
// one; and without the profile there is no access. New spec, no Groovy original.
const CALC = "org.moqui.calc.CalcServices"
const effectiveTime = Date.now()
const dayMillis = 86400000
const users = {}
const parties = {}
const ORDERS = "mantle.order.OrderHeaderAndPart"

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    },
})

// run as a user with authorization on, the user's organizations in the user context as an app's root screen sets them
function as(username, run) {
    login(username, "Lantern-quartz-41!")
    call("mantle.party.PartyServices.setup#UserOrganizationInfo", {})
    ec.artifactExecution.enableAuthz()
    try { return run() } finally {
        ec.artifactExecution.disableAuthz()
        for (const name of ["userOrgIds", "filterOrgIds", "activeOrgId"]) delete ec.user.context[name]
        login("john.doe")
    }
}
// a CalcServices call: its out-parameters and its error text
function calc(verbNoun, parameters) {
    const out = ec.service.sync().name(`${CALC}.${verbNoun}`).parameters(parameters).call() || {}
    const errors = ec.message.hasError() ? ec.message.getErrorsString() : ""
    ec.message.clearErrors()
    return { out, errors }
}
// the texts of a room's first sheet: rows by columns, from the cells the service answers
function sheetTexts(roomId) {
    const answer = calc("get#CalcCells", { roomId, profileId: "sales", sheet: 0, row: 1, column: 1, width: 40, height: 30 })
    if (answer.errors) return { errors: answer.errors, texts: [] }
    return { errors: "", texts: Array.from(JSON.parse(String(answer.out.blockJson)).texts || []).map((text) => String(text.text)) }
}
// open a new document over an entity under the sales profile, read its texts, and close it
function readEntity(entityName) {
    const opened = calc("open#CalcDocument", { profileId: "sales", source: { type: "entity", entityName } })
    if (opened.errors || !opened.out.roomId) return { errors: opened.errors, texts: [], dataRows: null }
    const read = sheetTexts(opened.out.roomId)
    calc("close#CalcDocument", { roomId: opened.out.roomId })
    return { errors: read.errors, texts: read.texts, dataRows: (opened.out.sheets || [])[0].dataRows }
}

feature("two organizations with an order each, and users: an author and a viewer of the first, an author of the second, one of no organization, one without the profile", {
    when() {
        const past = effectiveTime - dayMillis
        for (const [orgId, name] of [["CGS_ORG", "CalcGrid Works"], ["CGS_ORG2", "CalcGrid Other"]]) {
            call("create#mantle.party.Party", { partyId: orgId, partyTypeEnumId: "PtyOrganization", ownerPartyId: "_NA_" })
            call("create#mantle.party.Organization", { partyId: orgId, organizationName: name })
            call("create#mantle.party.PartyRole", { partyId: orgId, roleTypeId: "OrgInternal" })
        }
        // the grants an application makes: CalcGrid itself, authoring for the authors, and the sales profile, always for
        // view, with the user organization filters as its row scope
        for (const [groupId, author] of [["CGS_AUTHORS", true], ["CGS_VIEWERS", false]]) {
            call("create#moqui.security.UserGroup", { userGroupId: groupId, description: `CalcGrid sales ${groupId}` })
            call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: `${groupId}_GRID`, userGroupId: groupId, artifactGroupId: "CALC_GRID",
                    authzTypeEnumId: "AUTHZT_ALLOW", authzActionEnumId: "AUTHZA_ALL" })
            if (author) call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: `${groupId}_AUTHOR`, userGroupId: groupId, artifactGroupId: "CALC_GRID_AUTHOR",
                    authzTypeEnumId: "AUTHZT_ALLOW", authzActionEnumId: "AUTHZA_ALL" })
            call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: `${groupId}_SALES`, userGroupId: groupId, artifactGroupId: "CALC_PROFILE_SALES",
                    authzTypeEnumId: "AUTHZT_ALWAYS", authzActionEnumId: "AUTHZA_VIEW" })
            for (const entityFilterSetId of ["MANTLE_USER_ORG", "CALC_NO_PAYROLL"])
                call("create#moqui.security.ArtifactAuthzFilter", { artifactAuthzId: `${groupId}_SALES`, entityFilterSetId })
        }
        // a group that holds CalcGrid and no profile
        call("create#moqui.security.UserGroup", { userGroupId: "CGS_NOPROFILE", description: "CalcGrid with no profile" })
        call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: "CGS_NOPROFILE_GRID", userGroupId: "CGS_NOPROFILE", artifactGroupId: "CALC_GRID",
                authzTypeEnumId: "AUTHZT_ALLOW", authzActionEnumId: "AUTHZA_ALL" })
        // the authors also check who a scheduled export of a document may go to (report delivery's audience check)
        call("create#moqui.security.ArtifactGroup", { artifactGroupId: "CGS_AUDIENCE", description: "CalcGrid sales: report audience" })
        for (const artifactName of ["org.moqui.report.ReportServices.check#ReportAudience", "org.moqui.report.delivery.group"])
            call("create#moqui.security.ArtifactGroupMember", { artifactGroupId: "CGS_AUDIENCE", artifactName, artifactTypeEnumId: "AT_SERVICE" })
        call("create#moqui.security.ArtifactAuthz", { artifactAuthzId: "CGS_AUTHORS_AUDIENCE", userGroupId: "CGS_AUTHORS", artifactGroupId: "CGS_AUDIENCE",
                authzTypeEnumId: "AUTHZT_ALLOW", authzActionEnumId: "AUTHZA_ALL" })
        // a group all of them share a document with
        call("create#moqui.security.UserGroup", { userGroupId: "CGS_SHARED", description: "CalcGrid sales readers" })
        for (const [first, username, groups, orgId] of [["Ann", "cgs.ann", ["CGS_AUTHORS"], "CGS_ORG"], ["Vic", "cgs.vic", ["CGS_VIEWERS"], "CGS_ORG"],
            ["Otto", "cgs.otto", ["CGS_AUTHORS"], "CGS_ORG2"], ["Nell", "cgs.nell", ["CGS_AUTHORS"], null], ["Paul", "cgs.paul", ["CGS_NOPROFILE"], "CGS_ORG"]]) {
            const partyId = call("mantle.party.PartyServices.create#Person", { firstName: first, lastName: "CalcGrid" }).partyId
            users[first] = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId, emailAddress: `${username}@example.com`, username,
                    newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" }).userId
            parties[first] = partyId
            for (const userGroupId of groups.concat(["CGS_SHARED"])) call("create#moqui.security.UserGroupMember", { userGroupId, userId: users[first], fromDate: past })
            if (orgId) call("create#mantle.party.PartyRelationship", { relationshipTypeEnumId: "PrtEmployee", fromPartyId: partyId,
                    fromRoleTypeId: "Employee", toPartyId: orgId, toRoleTypeId: "OrgInternal", fromDate: past })
        }
        // an order sold by each organization
        for (const [orderId, vendorPartyId] of [["CGS-O1", "CGS_ORG"], ["CGS-O2", "CGS_ORG2"]]) {
            call("create#mantle.order.OrderHeader", { orderId, orderName: `Order of ${vendorPartyId}`, statusId: "OrderPlaced", currencyUomId: "USD",
                    placedDate: ec.user.nowTimestamp, grandTotal: orderId === "CGS-O1" ? 110 : 220 })
            call("create#mantle.order.OrderPart", { orderId, orderPartSeqId: "01", vendorPartyId, customerPartyId: parties.Paul, statusId: "OrderPlaced", partTotal: orderId === "CGS-O1" ? 110 : 220 })
        }
        return { users }
    },
    then({ users }) {
        Object.keys(users).length == 5
    },
})

feature("an invoice and a payment of the first organization, and its payroll's: a person's pay is never on a sheet, nor in a summary", {
    when() {
        // a sale to Paul, and Vic's pay: the payroll invoice and its payment, marked payrollOrigin as the pay run marks them
        for (const [invoiceId, toPartyId, invoiceTotal, payrollOrigin] of [["CGS-I1", parties.Paul, 50, null], ["CGS-PAY1", parties.Vic, 999, "Y"]])
            call("create#mantle.account.invoice.Invoice", { invoiceId, invoiceTypeEnumId: "InvoiceSales", fromPartyId: "CGS_ORG", toPartyId,
                    statusId: "InvoiceInProcess", currencyUomId: "USD", invoiceDate: ec.user.nowTimestamp, invoiceTotal, unpaidTotal: invoiceTotal, payrollOrigin })
        for (const [paymentId, toPartyId, amount, payrollOrigin] of [["CGS-PM1", parties.Paul, 20, null], ["CGS-PAYPM1", parties.Vic, 999, "Y"]])
            call("create#mantle.account.payment.Payment", { paymentId, fromPartyId: "CGS_ORG", toPartyId, amount, amountUomId: "USD", payrollOrigin })
        const invoices = as("cgs.ann", () => readEntity("mantle.account.invoice.Invoice"))
        const payments = as("cgs.ann", () => readEntity("mantle.account.payment.Payment"))
        const summary = as("cgs.ann", () => readEntity("mantle.account.invoice.InvoiceSummary"))
        return { invoices, payments, summary }
    },
    then({ invoices, payments, summary }) {
        invoices.errors == ""
        invoices.texts.includes("CGS-I1")
        !invoices.texts.includes("CGS-PAY1")
        payments.errors == ""
        payments.texts.includes("CGS-PM1")
        !payments.texts.includes("CGS-PAYPM1")
        // the summary, which a payroll filter reads through its payrollOrigin alias: Paul's sale, nothing of Vic's pay
        summary.errors == ""
        summary.dataRows == 1
        summary.texts.includes(parties.Paul)
        !summary.texts.includes(parties.Vic)
        summary.texts.includes("50")
        !summary.texts.includes("999")
        !summary.texts.includes("1049")
    },
})

feature("a holder reads the orders of their own organization on a data sheet, and none of another's", {
    when() {
        const ann = as("cgs.ann", () => readEntity(ORDERS))
        const otto = as("cgs.otto", () => readEntity(ORDERS))
        const profiles = as("cgs.ann", () => calc("get#CalcProfiles", {}).out)
        const offered = as("cgs.ann", () => Array.from(calc("find#CalcEntities", { profileId: "sales", term: "mantle.order" }).out.entityNames || []))
        return { ann, otto, profiles, profileIds: Array.from(profiles.profiles || []).map((profile) => profile.profileId), offered }
    },
    then({ ann, otto, profiles, profileIds, offered }) {
        ann.errors == ""
        ann.dataRows == 1
        ann.texts.includes("CGS-O1")
        !ann.texts.includes("CGS-O2")
        otto.errors == ""
        otto.dataRows == 1
        otto.texts.includes("CGS-O2")
        !otto.texts.includes("CGS-O1")
        profiles.tools === false
        profiles.canAuthor === true
        profileIds.join(",") == "sales"
        offered.includes(ORDERS)
        offered.includes("mantle.order.OrderPart")
        !offered.includes("mantle.order.OrderItemBilling")
    },
})

feature("an entity the profile does not offer, SQL and a file are refused, an order header reads only the reader's orders, and no organization reads no row", {
    when() {
        const ledger = as("cgs.ann", () => readEntity("mantle.ledger.transaction.AcctgTrans"))
        const header = as("cgs.ann", () => readEntity("mantle.order.OrderHeader"))
        const sql = as("cgs.ann", () => calc("open#CalcDocument", { profileId: "sales", source: { type: "sql", sql: "select * from order_header" } }))
        const file = as("cgs.ann", () => calc("open#CalcDocument", { profileId: "sales", workbookLocation: "dbresource://moqui/etl/any.xlsx" }))
        const nell = as("cgs.nell", () => readEntity(ORDERS))
        return { ledger, header, sql, file, nell }
    },
    then({ ledger, header, sql, file, nell }) {
        ledger.errors.includes("Not available")
        ledger.texts.length == 0
        // the order header has an organization filter of its own (D1), so it reads as the reader's orders only
        header.errors == ""
        !header.texts.includes("CGS-O2")
        sql.errors.includes("Not available")
        !sql.out.roomId
        file.errors.includes("Not available")
        !file.out.roomId
        nell.errors == ""
        nell.dataRows == 0
        !nell.texts.includes("CGS-O1")
        !nell.texts.includes("CGS-O2")
    },
})

feature("without the profile, with no profile named, and for a viewer making a document, there is no access", {
    when() {
        const paul = as("cgs.paul", () => readEntity(ORDERS))
        const paulProfiles = as("cgs.paul", () => calc("get#CalcProfiles", {}).out)
        const noProfile = as("cgs.ann", () => calc("open#CalcDocument", { source: { type: "entity", entityName: ORDERS } }))
        const unknown = as("cgs.ann", () => calc("open#CalcDocument", { profileId: "nosuch", source: { type: "entity", entityName: ORDERS } }))
        const viewerNew = as("cgs.vic", () => calc("open#CalcDocument", { profileId: "sales", source: { type: "entity", entityName: ORDERS } }))
        return { paul, paulProfileCount: Array.from(paulProfiles.profiles || []).length, noProfile, unknown, viewerNew }
    },
    then({ paul, paulProfileCount, noProfile, unknown, viewerNew }) {
        paul.errors.includes("Not available")
        paul.texts.length == 0
        paulProfileCount == 0
        noProfile.errors.includes("Not authorized for the Tools app")
        !noProfile.out.roomId
        unknown.errors.includes("Not available")
        viewerNew.errors.includes("Not available")
        !viewerNew.out.roomId
    },
})

feature("a document an author saves and shares shows each reader their own organization's rows, and stores none", {
    when() {
        const saved = as("cgs.ann", () => {
            const opened = calc("open#CalcDocument", { profileId: "sales", source: { type: "entity", entityName: ORDERS }, title: "Sales orders" })
            const save = calc("save#CalcDocument", { roomId: opened.out.roomId, profileId: "sales", definitionId: "cgs-sales-orders", userGroupId: "CGS_SHARED" })
            // a room is read only under the profile it was opened under
            const otherWay = calc("get#CalcCells", { roomId: opened.out.roomId, sheet: 0, row: 1, column: 1, width: 5, height: 5 })
            calc("close#CalcDocument", { roomId: opened.out.roomId })
            return { errors: opened.errors + save.errors, definitionId: save.out.definitionId, otherWay: otherWay.errors }
        })
        const stored = JSON.stringify(ec.entity.find("moqui.report.ReportDefinition").condition("definitionId", "cgs-sales-orders").one().getMap())
        const readAs = (username) => as(username, () => {
            const opened = calc("open#CalcDocument", { profileId: "sales", definitionId: "cgs-sales-orders" })
            if (opened.errors) return { errors: opened.errors, texts: [] }
            const read = sheetTexts(opened.out.roomId)
            const refreshed = calc("refresh#CalcDocument", { roomId: opened.out.roomId, profileId: "sales" })
            const exported = calc("export#CalcDocument", { roomId: opened.out.roomId, profileId: "sales" })
            const viewerSave = calc("save#CalcDocument", { roomId: opened.out.roomId, profileId: "sales", title: "Mine now" })
            calc("close#CalcDocument", { roomId: opened.out.roomId })
            return { errors: read.errors + refreshed.errors + exported.errors, texts: read.texts, exported: !!exported.out.contentBytes, viewerSave: viewerSave.errors }
        })
        const vic = readAs("cgs.vic")
        const otto = readAs("cgs.otto")
        const paul = as("cgs.paul", () => calc("open#CalcDocument", { profileId: "sales", definitionId: "cgs-sales-orders" }))
        // the scope of each reader: the same organization is the same scope, another is not; a scheduled export of the
        // document may go to a reader of the author's scope only
        const scope = (username) => as(username, () => calc("get#CalcScope", { definitionId: "cgs-sales-orders" }).out.scope)
        const scopes = { ann: scope("cgs.ann"), vic: scope("cgs.vic"), otto: scope("cgs.otto") }
        const audience = as("cgs.ann", () => {
            const out = ec.service.sync().name("org.moqui.report.ReportServices.check#ReportAudience")
                .parameters({ definitionId: "cgs-sales-orders", recipientUserIds: [users.Vic, users.Otto] }).call() || {}
            const errors = ec.message.hasError() ? ec.message.getErrorsString() : ""
            ec.message.clearErrors()
            const reasons = {}
            for (const recipient of Array.from(out.recipients || [])) reasons[recipient.userId] = recipient.reasonCode || "eligible"
            return { errors, vic: reasons[users.Vic], otto: reasons[users.Otto] }
        })
        // the document is its author's to delete; the spec takes its rows away
        for (const entityName of ["moqui.report.ReportDefinitionVersion", "moqui.report.ReportDefinition"])
            ec.entity.find(entityName).condition("definitionId", "cgs-sales-orders").deleteAll()
        return { saved, stored, vic, otto, paul, scopes, audience }
    },
    then({ saved, stored, vic, otto, paul, scopes, audience }) {
        !!scopes.ann
        scopes.ann == scopes.vic
        scopes.ann != scopes.otto
        audience.errors == ""
        audience.vic == "eligible"
        audience.otto == "scope-differs"
        saved.errors == ""
        saved.definitionId == "cgs-sales-orders"
        saved.otherWay.includes("Not authorized for the Tools app")
        stored.includes("OrderHeaderAndPart")
        !stored.includes("CGS-O1")
        vic.errors == ""
        vic.texts.includes("CGS-O1")
        !vic.texts.includes("CGS-O2")
        vic.exported === true
        vic.viewerSave.includes("Not available")
        otto.errors == ""
        otto.texts.includes("CGS-O2")
        !otto.texts.includes("CGS-O1")
        paul.errors.includes("Not available")
        !paul.out.roomId
    },
})

feature("a document is edited together: readers of one organization share a room, another's follows the same edits over its own rows", {
    when() {
        const open = (username) => as(username, () => calc("open#CalcDocument", { profileId: "sales", definitionId: "cgs-together" }).out)
        const total = (username, roomId) => as(username, () => {
            const answer = calc("get#CalcCells", { roomId, profileId: "sales", sheet: 1, row: 1, column: 1, width: 1, height: 2 })
            const texts = answer.errors ? [] : Array.from(JSON.parse(String(answer.out.blockJson)).texts || [])
            return { errors: answer.errors, cells: texts.map((cell) => `${cell.row}:${cell.text}`) }
        })
        const edit = (username, roomId, ops) => as(username, () => calc("edit#CalcDocument", { roomId, profileId: "sales", ops }))
        // Ann makes and shares a document with a sheet of her own over the orders
        const annRoom = as("cgs.ann", () => {
            const opened = calc("open#CalcDocument", { profileId: "sales", source: { type: "entity", entityName: ORDERS }, columns: ["orderId", "grandTotal"], title: "Together" })
            calc("edit#CalcDocument", { roomId: opened.out.roomId, profileId: "sales", ops: [{ op: "addSheet" }, { op: "renameSheet", sheet: 1, name: "Sum" }] })
            return calc("save#CalcDocument", { roomId: opened.out.roomId, profileId: "sales", definitionId: "cgs-together", userGroupId: "CGS_SHARED" }).out.roomId
        })
        const vicRoom = open("cgs.vic").roomId
        const ottoRoom = open("cgs.otto").roomId
        // Ann types a total over the table and a label; Vic, in her room, and Otto, in his, see them over their rows
        const typed = edit("cgs.ann", annRoom, [{ op: "input", sheet: 1, row: 1, column: 1, value: "=SUM(OrderHeaderAndPart[grandTotal])" },
            { op: "input", sheet: 1, row: 2, column: 1, value: "Sales" }])
        const vic = total("cgs.vic", vicRoom)
        const otto = total("cgs.otto", ottoRoom)
        // a viewer does not edit; Otto, an author, has nothing of his own to undo; Ann's undo reaches Otto's room too
        const vicEdit = edit("cgs.vic", vicRoom, [{ op: "input", sheet: 1, row: 3, column: 1, value: "mine" }])
        const ottoUndo = edit("cgs.otto", ottoRoom, [{ op: "undo" }])
        edit("cgs.ann", annRoom, [{ op: "undo" }])
        const ottoAfter = total("cgs.otto", ottoRoom)
        for (const entityName of ["moqui.calc.CalcDocumentEdit", "moqui.calc.CalcDocumentHead", "moqui.report.ReportDefinitionVersion", "moqui.report.ReportDefinition"])
            ec.entity.find(entityName).condition("definitionId", "cgs-together").deleteAll()
        return { annRoom, vicRoom, ottoRoom, typed, vic, otto, vicEdit, ottoUndo, ottoAfter }
    },
    then({ annRoom, vicRoom, ottoRoom, typed, vic, otto, vicEdit, ottoUndo, ottoAfter }) {
        String(annRoom).startsWith("d")
        vicRoom == annRoom
        ottoRoom != annRoom
        typed.errors == ""
        typed.out.seq == 1
        vic.errors == ""
        vic.cells.join(",") == "1:110,2:Sales"
        otto.errors == ""
        otto.cells.join(",") == "1:220,2:Sales"
        vicEdit.errors.includes("Not available")
        ottoUndo.errors.includes("Nothing of yours to undo")
        // her last edit typed both cells: both are gone from Otto's room too
        ottoAfter.errors == ""
        ottoAfter.cells.length == 0
    },
})

feature("a range of a document read as a report's table is the caller's own rows, under the access they chose or the first profile they hold", {
    when() {
        as("cgs.ann", () => {
            const opened = calc("open#CalcDocument", { profileId: "sales", source: { type: "entity", entityName: ORDERS }, columns: ["orderId", "vendorPartyId"], title: "Frame orders" })
            calc("save#CalcDocument", { roomId: opened.out.roomId, profileId: "sales", definitionId: "cgs-frame-orders", userGroupId: "CGS_SHARED" })
            calc("close#CalcDocument", { roomId: opened.out.roomId })
        })
        // the first column of the range, below its header, as each reader gets it with no profile named
        const firstColumn = (username, parameters) => as(username, () => {
            const answer = calc("get#CalcFrame", Object.assign({ definitionId: "cgs-frame-orders", range: "OrderHeaderAndPart!A1:A20" }, parameters || {}))
            const field = Array.from((answer.out.frame || {}).fields || [])[0] || {}
            return { errors: answer.errors, name: field.name, values: Array.from(field.values || []).filter((value) => value != null) }
        })
        const vic = firstColumn("cgs.vic")
        const otto = firstColumn("cgs.otto")
        const paul = firstColumn("cgs.paul")
        const named = firstColumn("cgs.otto", { profileId: "sales" })
        const notHeld = firstColumn("cgs.paul", { profileId: "sales" })
        // a choice is kept only for a profile the user holds
        const choice = as("cgs.vic", () => calc("set#CalcProfile", { profileId: "sales" }).errors)
        const badChoice = as("cgs.paul", () => calc("set#CalcProfile", { profileId: "sales" }).errors)
        for (const entityName of ["moqui.report.ReportDefinitionVersion", "moqui.report.ReportDefinition"])
            ec.entity.find(entityName).condition("definitionId", "cgs-frame-orders").deleteAll()
        return { vic, otto, paul, named, notHeld, choice, badChoice }
    },
    then({ vic, otto, paul, named, notHeld, choice, badChoice }) {
        vic.errors == ""
        vic.name == "orderId"
        vic.values.join(",") == "CGS-O1"
        otto.errors == ""
        otto.values.join(",") == "CGS-O2"
        named.values.join(",") == "CGS-O2"
        paul.errors.includes("Not available")
        paul.values.length == 0
        notHeld.errors.includes("Not available")
        choice == ""
        badChoice.includes("Not available")
    },
})

// mr-moqui plans/archive/IronCalc-DB2.md CG4.4: an author's workbook is the overlay of a new document over an entity
// the profile offers; its formulas over the data read the rows her organizations give, and a sheet of the data sheet's
// name, whose rows would stand below the data, is refused
feature("a workbook an author uploads over the orders reads her organization's rows only; one holding a sheet of the orders, or a viewer's, is refused", {
    when() {
        // workbooks made elsewhere (here an administrator's Tools room, written as an xlsx): one whose Summary names the orders
        // before it has them, and one that also holds a sheet of every organization's orders under the data sheet's name
        const workbook = (entityName) => {
            const room = calc("open#CalcDocument", { source: { type: "entity", entityName } }).out.roomId
            calc("edit#CalcDocument", { roomId: room, ops: [{ op: "addSheet" }, { op: "renameSheet", sheet: 1, name: "Summary" },
                { op: "input", sheet: 1, row: 1, column: 1, value: "=SUM(OrderHeaderAndPart[grandTotal])" },
                { op: "input", sheet: 1, row: 2, column: 1, value: "=COUNTA(OrderHeaderAndPart!A:A)-1" }] })
            const bytes = calc("export#CalcDocument", { roomId: room }).out.contentBytes
            calc("close#CalcDocument", { roomId: room })
            return bytes
        }
        const own = workbook("moqui.basic.Enumeration")
        const planted = workbook(ORDERS)
        const upload = (username, workbookBytes) => as(username, () => {
            const opened = calc("open#CalcDocument", { profileId: "sales", source: { type: "entity", entityName: ORDERS }, workbookBytes, workbookName: "sales.xlsx" })
            if (!opened.out.roomId) return { errors: opened.errors, sums: [] }
            const summary = Array.from(opened.out.sheets || []).find((sheet) => sheet.name == "Summary") || { index: -1 }
            const block = calc("get#CalcCells", { roomId: opened.out.roomId, profileId: "sales", sheet: summary.index, row: 1, column: 1, width: 1, height: 2 })
            const texts = block.errors ? [] : Array.from(JSON.parse(String(block.out.blockJson)).texts || [])
            const data = Array.from(opened.out.sheets || []).find((sheet) => sheet.data) || {}
            calc("close#CalcDocument", { roomId: opened.out.roomId })
            return { errors: opened.errors + block.errors, sums: [1, 2].map((row) => (texts.find((text) => text.row === row) || {}).text || ""), dataRows: data.dataRows }
        })
        return { ann: upload("cgs.ann", own), otto: upload("cgs.otto", own), planted: upload("cgs.ann", planted), vic: upload("cgs.vic", own) }
    },
    then({ ann, otto, planted, vic }) {
        ann.errors == ""
        ann.dataRows == 1
        ann.sums.join(",") == "110,1"
        otto.errors == ""
        otto.sums.join(",") == "220,1"
        planted.errors.includes("sheet named OrderHeaderAndPart")
        planted.sums.length == 0
        vic.errors.includes("Not available")
        vic.sums.length == 0
    },
})
