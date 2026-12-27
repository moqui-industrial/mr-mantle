// The employee record (mantle.humanres.PeopleServices find#Employees, get#Employee360, get#EmploymentHistory, store#PersonalInfo,
// check#EmploymentAccess and create#EmploymentContent; IronStone People design §4 Employees and Employee360, §1.1, §13, §15;
// impl-people P2). Every answer is a projection of the caller's People scope (People.js scopeOf and partyAccess), read with
// authorization off after that check, and answered by employment: a reader of one employer sees that employment and the
// person's public work identity, nothing of another employer's (F59).
//
// The projections, by field category:
// - the public work identity (any reader the scope admits): name and preferred name, employer, job title, manager (the reporting
//   line at that employer, People.js linesOf, so a reader of one employer learns nothing of another's), the work email, phone and
//   address (the contact purposes of workPurposes: EmailWork, never EmailPrimary, which may be a personal address) and the
//   employment's state;
// - HR columns (an HR reader, of an employment by an employer in their scope only): the employment's id and dates, ended
//   employments, the termination reason;
// - private person data (the person themselves, or an HR reader of an employer of theirs): the private contacts of
//   privatePurposes, birth date and gender, and for HR the identifications other than tax ones, their values masked. Tax and
//   bank fields are reviewed payroll setup (P23) and are neither read nor written here. The contact paths (a contact record, a
//   list, an export, a search) leave the same contacts and fields out by the same rule (party/PersonPrivacy.js).
// Pay, review, case and leave data is never part of any answer. Missing and unauthorized people are refused alike
// (RECORD_UNAVAILABLE, from partyAccess).
// hemp: mr-mantle:process/HireEmployee
const people = ec.resource.script("component://mr-mantle/service/mantle/humanres/People.js")
// P6: the dated assignments of a hire and an employment change (the employment history's)
const employmentChanges = () => ec.resource.script("component://mr-mantle/service/mantle/humanres/Employment.js")
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const {find, one, denied, uncheckedCall, dateText, hash} = lib
const {call} = ec.resource.script("component://mr-mantle/service/mantle/humanres/PeopleRecords.js")

const EMPLOYMENT = "mantle.humanres.employment.Employment"
// the contact purposes of the public work identity, and of the private contacts
// (the work email is EmailWork, the user's call of Nov 11, 2026: EmailPrimary may be a personal address)
const workPurposes = {workEmail: "EmailWork", workPhone: "PhoneWork", workAddress: "PostalWork"}
const {privatePurposes, contactPrivacy} = ec.resource.script("component://mr-mantle/service/mantle/party/PersonPrivacy.js")
// identifications that are tax fields: payroll's reviewed setup, never shown or written here
const taxIdTypes = ["PtidSsn", "PtidFein", "PtidFuid"]
// what a person may correct themselves; an HR editor of their employer may change these and the rest
const selfFields = ["preferredName", "homePhone", "mobilePhone"]
const hrFields = ["firstName", "middleName", "lastName", "suffix", "birthDate", "gender", "homeAddress"]
const addressFields = ["address1", "address2", "city", "postalCode", "stateProvinceGeoId", "countryGeoId"]
// the most rows a directory export (pageNoLimit) answers
const exportCap = 2000

const {yes: truthy, blank, text} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const given = value => value != null
const nameOf = row => [row?.firstName, row?.lastName].filter(Boolean).join(" ")

// ===== names, contacts, managers and titles, each read for a whole list in one query =====
function phoneText(row) {
    return [row.countryCode ? "+" + row.countryCode : null, row.areaCode, row.contactNumber].filter(Boolean).join(" ")
}
function addressText(row) {
    return [row.address1, row.address2, [row.postalCode, row.city].filter(Boolean).join(" "), row.countryGeoId]
        .filter(Boolean)
        .join(", ")
}
// The current contacts of the people for the purposes ({key: purposeId}): {partyId: {key: text}}, and with withValues the
// address fields of a postal one ({key + "Fields": {...}}).
function contactsOf(partyIds, purposes, withValues = false) {
    const found = {}
    if (!partyIds.length) return found
    const keyOf = Object.fromEntries(Object.entries(purposes).map(([key, purposeId]) => [purposeId, key]))
    const links = Array.from(
        people
            .current(
                find("mantle.party.contact.PartyContactMech")
                    .condition("partyId", "in", partyIds)
                    .condition("contactMechPurposeId", "in", Object.values(purposes)),
                null
            )
            .orderBy("-fromDate")
            .list()
    )
    if (!links.length) return found
    const mechIds = people.unique(links.map(row => row.contactMechId))
    const byId = (entity, fields) =>
        new Map(
            Array.from(
                find(entity).condition("contactMechId", "in", mechIds).selectField(["contactMechId"].concat(fields)).list()
            ).map(row => [row.contactMechId, row])
        )
    const mechs = byId("mantle.party.contact.ContactMech", ["contactMechTypeEnumId", "infoString"])
    const phones = byId("mantle.party.contact.TelecomNumber", ["countryCode", "areaCode", "contactNumber"])
    const addresses = byId("mantle.party.contact.PostalAddress", addressFields)
    for (const link of links) {
        const key = keyOf[link.contactMechPurposeId]
        const contacts = found[link.partyId] || (found[link.partyId] = {})
        // the newest of a purpose
        if (contacts[key] != null) continue
        const mech = mechs.get(link.contactMechId)
        if (!mech) continue
        if (mech.contactMechTypeEnumId === "CmtTelecomNumber") {
            const phone = phones.get(link.contactMechId)
            contacts[key] = phone ? phoneText(phone) : ""
        } else if (mech.contactMechTypeEnumId === "CmtPostalAddress") {
            const address = addresses.get(link.contactMechId)
            contacts[key] = address ? addressText(address) : ""
            if (withValues && address)
                contacts[key + "Fields"] = Object.fromEntries(addressFields.map(f => [f, address[f] || null]))
            if (address) contacts[key + "City"] = address.city || ""
        } else contacts[key] = mech.infoString || ""
    }
    return found
}
// The work contacts of the people of a list of employments ({partyId, thruDate}): {partyId: {key: text}}. They are the person's
// now, so of somebody whose listed employments have all ended they are for the reader who keeps the person's record alone
// (party/PersonPrivacy.js): a former employer reads none of another's.
function workContactsOf(employments, purposes = workPurposes) {
    const now = lib.ms(ec.user.nowTimestamp)
    const working = new Set(employments.filter(row => (lib.ms(row.thruDate) ?? Infinity) > now).map(row => row.partyId))
    const partyIds = people.unique(employments.map(row => row.partyId))
    const left = partyIds.filter(partyId => !working.has(partyId))
    const privacy = left.length ? contactPrivacy(left) : null
    return contactsOf(partyIds.filter(partyId => working.has(partyId) || !privacy.limits(partyId)), purposes)
}
// The managers of the people's employments are their reporting lines at each employer (People.js managersByEmployment, P3):
// {"organizationPartyId/partyId": [managerPartyId]}, so a manager at another employer of a person employed by two is that
// employment's, which a reader of this one does not see.
// The job title of each employment: the class title of the position the person holds at its employer on the date (now when
// none; an occupancy row, EmplPositionParty, of a position of that employer: P4), else of the position the employment names
// (Employment.emplPositionId), else that position's description.
function titlesOf(employmentIds, asOf = null) {
    const found = {}
    if (!employmentIds.length) return found
    const employments = Array.from(
        find(EMPLOYMENT)
            .condition("partyRelationshipId", "in", employmentIds)
            .selectField(["partyRelationshipId", "emplPositionId", "terminationReasonEnumId"])
            .list()
    )
    const relationships = new Map(
        Array.from(
            find("mantle.party.PartyRelationship")
                .condition("partyRelationshipId", "in", employmentIds)
                .selectField(["partyRelationshipId", "fromPartyId", "toPartyId"])
                .list()
        ).map(row => [row.partyRelationshipId, row])
    )
    const partyIds = people.unique(Array.from(relationships.values()).map(row => row.fromPartyId))
    const held = partyIds.length
        ? Array.from(
              people
                  .current(
                      find("mantle.humanres.position.EmplPositionParty")
                          .condition("partyId", "in", partyIds)
                          .condition("roleTypeId", "Employee"),
                      asOf
                  )
                  .orderBy("-fromDate")
                  .list()
          )
        : []
    const positionIds = people.unique(
        employments
            .map(row => row.emplPositionId)
            .concat(held.map(row => row.emplPositionId))
            .filter(Boolean)
    )
    const positions = positionIds.length
        ? new Map(
              Array.from(find("mantle.humanres.position.EmplPosition").condition("emplPositionId", "in", positionIds).list()).map(
                  row => [row.emplPositionId, row]
              )
          )
        : new Map()
    const classIds = people.unique(
        Array.from(positions.values())
            .map(row => row.emplPositionClassId)
            .filter(Boolean)
    )
    const classes = classIds.length
        ? new Map(
              Array.from(
                  find("mantle.humanres.position.EmplPositionClass").condition("emplPositionClassId", "in", classIds).list()
              ).map(row => [row.emplPositionClassId, row])
          )
        : new Map()
    for (const row of employments) {
        const relationship = relationships.get(row.partyRelationshipId)
        const occupied = relationship
            ? held.find(
                  holder =>
                      holder.partyId === relationship.fromPartyId &&
                      positions.get(holder.emplPositionId)?.organizationPartyId === relationship.toPartyId
              )
            : null
        const positionId = occupied?.emplPositionId || row.emplPositionId
        const position = positionId ? positions.get(positionId) : null
        const positionClass = position?.emplPositionClassId ? classes.get(position.emplPositionClassId) : null
        found[row.partyRelationshipId] = {
            jobTitle: positionClass?.title || position?.description || "",
            // P18: the job class whose requirements the person is measured against (DevelopmentServices)
            emplPositionClassId: position?.emplPositionClassId || null,
            terminationReasonEnumId: row.terminationReasonEnumId || null
        }
    }
    return found
}
function enumNames(enumIds) {
    const ids = people.unique(enumIds.filter(Boolean))
    if (!ids.length) return {}
    return Object.fromEntries(
        Array.from(find("moqui.basic.Enumeration").condition("enumId", "in", ids).list()).map(row => [
            row.enumId,
            row.description
        ])
    )
}
// The state of an employment on the as-of time: Current, Ended or Starts <day>.
function stateOf(row, asOf) {
    const from = lib.ms(row.fromDate)
    const thru = lib.ms(row.thruDate)
    if (thru != null && thru <= asOf) return {state: "ended", stateText: "Ended"}
    if (from != null && from > asOf) return {state: "future", stateText: "Starts " + dateText(row.fromDate)}
    return {state: "current", stateText: "Current"}
}
// Employments as the answer shows them: the employer's name, the job title, the department (of the assignment in effect on the
// date, P6: part of the public work identity), the state, and the dates and the assignment's state (on leave) for the rows
// withDates names (true, false, or a test of the row: an HR reader's own employers' employments).
function employmentRows(rows, asOf, withDates) {
    const datesOf = typeof withDates === "function" ? withDates : () => !!withDates
    const titles = titlesOf(
        rows.map(row => row.partyRelationshipId),
        asOf
    )
    const organizations = people.organizationNames(people.unique(rows.map(row => row.organizationPartyId)))
    const reasons = rows.some(datesOf) ? enumNames(Object.values(titles).map(row => row.terminationReasonEnumId)) : {}
    const assigned = people.assignmentsAt(people.unique(rows.map(row => row.partyId).filter(Boolean)), asOf)
    const assignmentOf = row => {
        const assignment = assigned[row.organizationPartyId + "/" + row.partyId]
        return assignment && assignment.partyRelationshipId === row.partyRelationshipId ? assignment : null
    }
    const departments = people.organizationNames(
        people.unique(
            rows
                .map(assignmentOf)
                .map(row => row?.departmentPartyId)
                .filter(Boolean)
        )
    )
    return rows.map(row => {
        const title = titles[row.partyRelationshipId] || {}
        const assignment = assignmentOf(row)
        const out = Object.assign(
            {
                partyRelationshipId: row.partyRelationshipId,
                organizationPartyId: row.organizationPartyId,
                organizationName: organizations[row.organizationPartyId] || row.organizationPartyId,
                jobTitle: title.jobTitle || "",
                departmentName: assignment?.departmentPartyId ? departments[assignment.departmentPartyId] || "" : ""
            },
            stateOf(row, asOf)
        )
        if (datesOf(row))
            Object.assign(out, {
                fromDate: row.fromDate,
                thruDate: row.thruDate || null,
                fromDateText: dateText(row.fromDate),
                thruDateText: dateText(row.thruDate),
                terminationReason: reasons[title.terminationReasonEnumId] || "",
                onLeave: assignment?.statusId === "EasLeave"
            })
        return out
    })
}

// ===== find#Employees =====
// The directory (design §4 Employees, §15): the employments the caller's scope reaches as of the date, each a row of the public
// work identity, with the HR columns for an HR reader. Reach: an employment by an employer a staff reader sees (current on the
// date, or any for an HR reader asking for ended ones too), a live report's and the caller's own current one. Searched by name or
// id in the query ignoring case; filtered by employer (refused outside the scope) and manager; paged, or for an export every row
// up to exportCap.
function findEmployees(p) {
    const userScope = people.scopeOf()
    const caps = userScope.capabilities
    people.requireOrganization(userScope, p.organizationPartyId)
    const asOf = people.asOfMillis(p.asOfDate)
    const hr = !!caps.hrView
    // the HR columns are of an employment by an employer in the HR reader's scope, not of a report's or their own elsewhere
    const hrRow = row => hr && Array.from(userScope.organizationPartyIds || []).includes(row.organizationPartyId)
    const includeEnded = hr && truthy(p.includeEnded)
    const factory = ec.entity.conditionFactory
    const all = list => factory.makeCondition(list.filter(Boolean), "and")
    const dated = factory.makeConditionDate("fromDate", "thruDate", people.stamp(asOf))
    // of the last 30 days, as Home counts them: the employments that began, or that ended, whatever became of them since
    const change = hr && ["joined", "left"].includes(p.change) ? people.changedCondition(p.change, asOf) : null
    const reach = []
    const employerIds = p.organizationPartyId ? [p.organizationPartyId] : Array.from(userScope.organizationPartyIds || [])
    if (caps.staff && employerIds.length)
        reach.push(all([factory.makeCondition("toPartyId", "in", employerIds), change || (includeEnded ? null : dated)]))
    // the caller's own employments with self-service, and a report's at the employers of the caller's line to them (F86)
    if (!p.organizationPartyId && !change) {
        if (caps.self && userScope.partyId)
            reach.push(all([factory.makeCondition("fromPartyId", "equals", userScope.partyId), dated]))
        for (const [reportPartyId, lineEmployers] of Object.entries(userScope.reportLines || {}))
            reach.push(
                all([
                    factory.makeCondition("fromPartyId", "equals", reportPartyId),
                    factory.makeCondition("toPartyId", "in", lineEmployers),
                    dated
                ])
            )
    }
    if (!reach.length) denied("PERMISSION_DENIED", "The employee directory is not available")

    let query = find("mantle.party.PartyFromAndRelationship")
        .condition("relationshipTypeEnumId", "PrtEmployee")
        .condition(factory.makeCondition(reach, "or"))
    if (p.managerPartyId) {
        // the employments the manager's reporting lines manage, each at its employers (People.js linesOf)
        const managed = people
            .linesOf({managerPartyIds: [p.managerPartyId]}, asOf)
            .map(line =>
                factory.makeCondition(
                    factory.makeCondition("fromPartyId", "equals", line.partyId),
                    "and",
                    factory.makeCondition("toPartyId", "in", line.organizationPartyIds)
                )
            )
        query = query.condition(
            managed.length ? factory.makeCondition(managed, "or") : factory.makeCondition("fromPartyId", "equals", "_NA_")
        )
    }
    const term = String(p.term || "").trim()
    if (term) query = query.condition(lib.nameCondition(["fromPartyId", "firstName", "lastName", "nickname"], term))
    query = query
        .selectField([
            "partyRelationshipId",
            "fromPartyId",
            "toPartyId",
            "fromDate",
            "thruDate",
            "firstName",
            "lastName",
            "nickname"
        ])
        .orderBy(["^firstName", "^lastName", "toPartyId"])
    const paged = lib.page(query, p, "employees", query.count(), {noLimitCap: exportCap})
    const found = paged.rows.map(row => ({
        partyRelationshipId: row.partyRelationshipId,
        partyId: row.fromPartyId,
        organizationPartyId: row.toPartyId,
        fromDate: row.fromDate,
        thruDate: row.thruDate,
        personName: nameOf(row) || row.fromPartyId,
        preferredName: row.nickname || ""
    }))
    const partyIds = people.unique(found.map(row => row.partyId))
    const contacts = workContactsOf(found)
    const managers = people.managersByEmployment(partyIds, asOf)
    const managerNames = people.personNames(people.unique([].concat(...Object.values(managers))))
    const shown = employmentRows(found, asOf, hrRow)
    const employees = found.map((row, index) => {
        const contact = contacts[row.partyId] || {}
        const managerIds = managers[row.organizationPartyId + "/" + row.partyId] || []
        const out = Object.assign({}, shown[index], {
            partyId: row.partyId,
            personName: row.personName,
            preferredName: row.preferredName,
            managerPartyId: managerIds[0] || null,
            managerName: managerIds.map(partyId => managerNames[partyId] || partyId).join(", "),
            workEmail: contact.workEmail || "",
            workPhone: contact.workPhone || "",
            workLocation: contact.workAddressCity || ""
        })
        // the employment's id is an HR host's: a directory reader gets the person only
        if (!hrRow(row)) delete out.partyRelationshipId
        return out
    })
    const out = {employees, hrColumns: hr, asOfDate: asOf}
    for (const key of ["Count", "PageIndex", "PageSize", "PageMaxIndex", "PageRangeLow", "PageRangeHigh"])
        out["employees" + key] = paged["employees" + key]
    return out
}

// ===== get#Employee360 =====
function sortEmployments(rows, asOf) {
    const rank = row => ({current: 0, future: 1, ended: 2})[stateOf(row, asOf).state]
    return rows.slice().sort((a, b) => rank(a) - rank(b) || (lib.ms(b.fromDate) || 0) - (lib.ms(a.fromDate) || 0))
}
// What the caller may do with the person: their access kinds, whether HR reads the employment (hr) and changes it (hrEdit), and
// whether it reads and changes the private data (hrPrivate, hrPrivateEdit: not once the person left for another employer,
// People.js keepsPrivateData).
function personAccess(partyId, asOf, checkOnly = false) {
    const userScope = people.scopeOf()
    const admitted = people.checkedAccess(userScope, partyId, asOf, checkOnly)
    const caps = userScope.capabilities
    const self = admitted.kinds.includes("self")
    const hr = admitted.kinds.includes("staff") && !!caps.hrView
    const hrPrivate = hr && people.keepsPrivateData(userScope, partyId)
    return {
        userScope,
        kinds: admitted.kinds,
        employments: admitted.employments,
        self,
        hr,
        hrEdit: hr && !!caps.hrEdit,
        hrPrivate,
        hrPrivateEdit: hrPrivate && !!caps.hrEdit,
        // the employments HR reads (by the employers in scope), for the history and the employment host
        hrEmployments: hr
            ? admitted.employments.filter(row => userScope.organizationPartyIds.includes(row.organizationPartyId))
            : []
    }
}
// The private person data, for the person and an HR reader of an employer that keeps it (hrPrivate); identifications (not tax ones, values
// masked) for HR only. revision is what store#PersonalInfo checks.
function personalOf(partyId, hr) {
    const person = one("mantle.party.Person", {partyId}) || {}
    const contacts = contactsOf([partyId], privatePurposes, true)[partyId] || {}
    const info = {
        firstName: person.firstName || "",
        middleName: person.middleName || "",
        lastName: person.lastName || "",
        suffix: person.suffix || "",
        preferredName: person.nickname || "",
        birthDate: person.birthDate ? lib.calendarDateText(person.birthDate) : "",
        gender: person.gender || "",
        homePhone: contacts.homePhone || "",
        mobilePhone: contacts.mobilePhone || "",
        homeAddress: contacts.homeAddress || "",
        homeAddressFields: contacts.homeAddressFields || Object.fromEntries(addressFields.map(field => [field, null]))
    }
    info.revision = hash(info)
    // P8: the emergency contacts, each with a revision of its own (store#EmergencyContact); not part of the revision above
    info.emergencyContacts = emergencyContactsOf(partyId)
    if (hr) {
        // by type, the open or latest expiring first (PartyIdentifications.js; SQL puts an empty date last)
        const identifications = ec.resource
            .script("component://mr-mantle/service/mantle/party/PartyIdentifications.js")
            .ordered(
                find("mantle.party.PartyIdentification")
                    .condition("partyId", partyId)
                    .condition("partyIdTypeEnumId", "not-in", taxIdTypes)
                    .list()
            )
        const types = enumNames(identifications.map(row => row.partyIdTypeEnumId))
        info.identifications = identifications.map(row => ({
            partyIdentificationId: row.partyIdentificationId,
            partyIdTypeEnumId: row.partyIdTypeEnumId,
            typeText: types[row.partyIdTypeEnumId] || row.partyIdTypeEnumId,
            valueText: lib.masked(row.idValue),
            issuedBy: row.issuedBy || "",
            expireDateText: row.expireDate ? lib.calendarDateText(row.expireDate) : ""
        }))
    }
    return info
}
// The person's record as the caller may read it (design §4 Employee360): the regions the caller's capabilities admit, each
// region they may not read absent from the answer, and the employment the record is opened on (one the scope shows; else the
// current one, then the newest).
function employee360(p) {
    const asOf = people.asOfMillis(p.asOfDate)
    const checkOnly = truthy(p.checkOnly)
    // with checkOnly, a person or employment the caller may not read answers no region, as a missing one, instead of a refusal
    const unavailable = {partyId: p.partyId, access: [], regions: [], overview: null, partyRelationshipId: null, capabilities: {}}
    const access = personAccess(p.partyId, asOf, checkOnly)
    if (!access.kinds.length) return unavailable
    const employments = sortEmployments(access.employments, asOf)
    if (p.partyRelationshipId && !employments.some(row => row.partyRelationshipId === p.partyRelationshipId)) {
        if (checkOnly) return unavailable
        denied("RECORD_UNAVAILABLE", "Employment " + p.partyRelationshipId + " is not available")
    }
    const selectedId = p.partyRelationshipId || employments[0]?.partyRelationshipId || null
    const person = one("mantle.party.Person", {partyId: p.partyId}) || {}
    const contacts = workContactsOf(employments.map(row => ({...row, partyId: p.partyId})))[p.partyId] || {}
    // the managers of the employments shown (their reporting lines at those employers): none of another employer's line
    const managed = people.managersByEmployment([p.partyId], asOf)
    const managerIds = people.unique(
        [].concat(...employments.map(row => managed[row.organizationPartyId + "/" + p.partyId] || []))
    )
    const managerNames = people.personNames(managerIds)
    // HR's dates and ids are of the employments by an employer in their scope; the person sees their own ids; a directory or
    // team reader sees the employment's work identity, not its id
    const hrRow = row => access.hrEmployments.some(held => held.partyRelationshipId === row.partyRelationshipId)
    // P23: a payroll reader of the employment's employer (PAYROLL_VIEW) reads its compensation, so its id too
    const caps = access.userScope.capabilities
    const payRow = row =>
        !!caps.payrollView &&
        access.kinds.includes("staff") &&
        access.userScope.organizationPartyIds.includes(row.organizationPartyId)
    const idShown = row => access.self || hrRow(row) || payRow(row)
    const rows = employmentRows(employments, asOf, hrRow)
    const overview = {
        personName: nameOf(person) || p.partyId,
        preferredName: person.nickname || "",
        employments: rows.map((row, index) => {
            const out = Object.assign({}, row)
            if (!idShown(employments[index])) delete out.partyRelationshipId
            // to its HR the kinds of what waits for a new owner after a fixed term's end, never a thing's name, as beside a separation
            if (hrRow(row) && row.state === "ended")
                out.resourcesWaitText = ec.resource
                    .script("component://mr-mantle/service/mantle/party/Lifecycle.js")
                    .termResourcesWaiting(row.partyRelationshipId)
            return out
        }),
        managers: managerIds.map(partyId => ({partyId, personName: managerNames[partyId] || partyId})),
        workEmail: contacts.workEmail || "",
        workPhone: contacts.workPhone || "",
        workAddress: contacts.workAddress || ""
    }
    const regions = ["overview"]
    const out = {partyId: p.partyId, access: access.kinds, overview}
    if (access.hr || access.self) regions.push("employmentHistory")
    if (access.hrPrivate || access.self) {
        regions.push("personalInfo")
        out.personalInfo = personalOf(p.partyId, access.hrPrivate)
    }
    // the employment host's files and activity: an HR reader of its employer
    const hostId = access.hrEmployments.some(row => row.partyRelationshipId === selectedId) ? selectedId : null
    if (hostId) regions.push("filesAndActivity")
    const selected = employments.find(row => row.partyRelationshipId === selectedId)
    // P23: Compensation, a payroll reader's of the opened employment's employer (get#Compensation answers it); absent otherwise
    if (selected && payRow(selected)) regions.push("compensation")
    out.regions = regions
    out.partyRelationshipId = selected && idShown(selected) ? selectedId : null
    out.hostEmploymentId = hostId
    out.capabilities = {
        editPersonal: access.self || access.hrPrivateEdit,
        editHr: access.hrPrivateEdit,
        selfFields: access.hrPrivateEdit ? selfFields.concat(hrFields) : access.self ? selfFields : [],
        files: !!hostId,
        // P6: an HR editor of the opened employment's employer changes it (apply#EmploymentChange checks again)
        changeEmployment: !!hostId && access.hrEdit,
        // P23: a payroll editor of the opened employment's employer changes its pay (apply#EmploymentChange's pay change)
        changePay: !!selected && payRow(selected) && !!caps.payrollEdit
    }
    return out
}

// ===== get#EmploymentHistory =====
// The person's employments, newest first, and their dated assignments (P6): an HR reader's of the employers in scope, any dates;
// the person's own, all of them. Refused for anyone else (PERMISSION_DENIED), who reads the Overview only.
function employmentHistory(p) {
    const asOf = people.asOfMillis(null)
    const access = personAccess(p.partyId, asOf)
    if (!access.hr && !access.self) denied("PERMISSION_DENIED", "Employment history is not available")
    let query = find("mantle.party.PartyRelationship")
        .condition("relationshipTypeEnumId", "PrtEmployee")
        .condition("fromPartyId", p.partyId)
    if (!access.self) query = query.condition("toPartyId", "in", access.userScope.organizationPartyIds)
    const found = Array.from(query.orderBy("-fromDate").list()).map(row => ({
        partyRelationshipId: row.partyRelationshipId,
        partyId: row.fromPartyId,
        organizationPartyId: row.toPartyId,
        fromDate: row.fromDate,
        thruDate: row.thruDate
    }))
    const history = employmentRows(found, asOf, true)
    const employers = Object.fromEntries(history.map(row => [row.partyRelationshipId, row.organizationName]))
    const assignments = employmentChanges()
        .assignmentHistory(found.map(row => row.partyRelationshipId))
        .map(row => Object.assign({organizationName: employers[row.partyRelationshipId] || ""}, row))
    return {history, assignments}
}

// ===== store#PersonalInfo =====
// A correction of the person's private data (design §4 PersonalInfo): the person themselves may change their preferred name
// and private phones; an HR editor of an employer that keeps it (hrPrivateEdit) these and their legal names, birth date, gender and home address.
// A field left out (null) is unchanged, an empty one is cleared (a legal name cannot be). Refused: a person outside the scope
// (RECORD_UNAVAILABLE), a caller who may change nothing of them (PERMISSION_DENIED), a field they may not change
// (FIELD_NOT_PERMITTED, naming it), and a revision other than the one read (REVISION_CHANGED). Contacts change by date: the
// one in effect ends and a new one starts (mantle.party.ContactServices store#PartyContactInfo).
function storePersonalInfo(p) {
    const access = personAccess(p.partyId, people.asOfMillis(null))
    if (!access.self && !access.hrPrivateEdit)
        denied("PERMISSION_DENIED", "Personal information of " + p.partyId + " may not be changed")
    const allowed = access.hrPrivateEdit ? selfFields.concat(hrFields) : selfFields
    const current = personalOf(p.partyId, false)
    if (String(p.expectedRevision || "") !== current.revision)
        denied(
            "REVISION_CHANGED",
            "This personal information changed since you read it; open it again (revision " + current.revision + ")"
        )
    const addressGiven = addressFields.some(field => given(p[field]))
    const asked = Object.fromEntries(
        selfFields.concat(hrFields).map(field => [field, field === "homeAddress" ? addressGiven : given(p[field])])
    )
    for (const field of selfFields.concat(hrFields)) {
        if (!asked[field] || allowed.includes(field)) continue
        // a value the caller may not change is refused unless it is what is there already
        const unchanged =
            field === "homeAddress"
                ? addressFields.every(
                      name => !given(p[name]) || String(p[name] || "") === String(current.homeAddressFields[name] || "")
                  )
                : field === "birthDate"
                  ? (blank(p.birthDate) ? "" : lib.calendarDateText(p.birthDate)) === current.birthDate
                  : String(p[field] || "").trim() === String(current[field] || "")
        if (!unchanged) denied("FIELD_NOT_PERMITTED", "You may not change " + field)
    }
    for (const field of ["firstName", "lastName"])
        if (asked[field] && allowed.includes(field) && blank(p[field])) denied("NAME_REQUIRED", "A " + field + " is required")

    const personChanges = {}
    const personFields = {
        firstName: "firstName",
        middleName: "middleName",
        lastName: "lastName",
        suffix: "suffix",
        preferredName: "nickname"
    }
    for (const [field, column] of Object.entries(personFields))
        if (asked[field] && allowed.includes(field)) personChanges[column] = blank(p[field]) ? null : String(p[field]).trim()
    if (asked.birthDate && allowed.includes("birthDate")) personChanges.birthDate = blank(p.birthDate) ? null : p.birthDate
    if (asked.gender && allowed.includes("gender")) personChanges.gender = blank(p.gender) ? null : p.gender
    if (Object.keys(personChanges).length) call("update#mantle.party.Person", Object.assign({partyId: p.partyId}, personChanges))

    const endPurpose = purposeId => {
        for (const row of Array.from(
            people
                .current(
                    find("mantle.party.contact.PartyContactMech").condition({
                        partyId: p.partyId,
                        contactMechPurposeId: purposeId
                    }),
                    null
                )
                .list()
        ))
            call("update#mantle.party.contact.PartyContactMech", {
                partyContactMechId: row.partyContactMechId,
                thruDate: ec.user.nowTimestamp
            })
    }
    for (const field of ["homePhone", "mobilePhone"]) {
        if (!asked[field] || !allowed.includes(field) || String(p[field] || "").trim() === current[field]) continue
        if (blank(p[field])) endPurpose(privatePurposes[field])
        else
            call("mantle.party.ContactServices.store#PartyContactInfo", {
                partyId: p.partyId,
                replaceByPurpose: true,
                telecomContactMechPurposeId: privatePurposes[field],
                contactNumber: String(p[field]).replace(/[()+]/g, "").trim()
            })
    }
    if (asked.homeAddress && allowed.includes("homeAddress")) {
        const address = Object.fromEntries(
            addressFields.map(field => [
                field,
                given(p[field]) ? String(p[field]).trim() || null : current.homeAddressFields[field] || null
            ])
        )
        const changed = addressFields.some(
            field => String(address[field] || "") !== String(current.homeAddressFields[field] || "")
        )
        if (changed) {
            if (!address.address1 && !address.city && !address.postalCode) endPurpose(privatePurposes.homeAddress)
            else
                call(
                    "mantle.party.ContactServices.store#PartyContactInfo",
                    Object.assign(
                        {partyId: p.partyId, replaceByPurpose: true, postalContactMechPurposeId: privatePurposes.homeAddress},
                        address
                    )
                )
        }
    }
    return {revision: personalOf(p.partyId, false).revision}
}

// ===== the employment host =====
// Whether the caller reads an employment's files and activity (an HR reader of its employer in scope) and may change them (with
// PEOPLE_HR_EDIT). Never refuses: an employment that is not one, or not the caller's to read, answers recordVisible false.
function employmentAccess(p) {
    const no = {recordVisible: false, canEdit: false, partyId: null, organizationPartyId: null}
    if (!ec.user.userId || !p.partyRelationshipId) return no
    const row = one("mantle.party.PartyRelationship", {partyRelationshipId: p.partyRelationshipId})
    if (!row || row.relationshipTypeEnumId !== "PrtEmployee") return no
    const userScope = people.scopeOf()
    const caps = userScope.capabilities
    if (!caps.hrView || !userScope.organizationPartyIds.includes(row.toPartyId)) return no
    return {recordVisible: true, canEdit: !!caps.hrEdit, partyId: row.fromPartyId, organizationPartyId: row.toPartyId}
}
// A file of an employment (EmploymentContent): an HR editor of its employer only.
function contentAccess(p) {
    const access = employmentAccess(p)
    if (!access.recordVisible) denied("RECORD_UNAVAILABLE", "Employment " + p.partyRelationshipId + " is not available")
    if (!access.canEdit) denied("PERMISSION_DENIED", "Adding an employment's files needs PEOPLE_HR_EDIT")
    return access
}

// ===== emergency contacts (P8; the user's call on F80, Nov 11) =====
// An emergency contact is a Person party of its own (its names and its own phone), linked from the employee by a dated
// PrtEmergencyContact relationship (the kind of relation, such as spouse or parent, in relationshipName). It is private contact
// data: read with the personal information (the person and HR of their employer), changed by the person and an HR editor, ended
// and never deleted. The contact party is held by the _PEOPLE_PRIVATE_ account (Party.privateOwnerUserId) and owned by the
// employee (ownerPartyId), so every reader of parties that hides a personal contact from everyone but its owner (the entity
// filters, the party finds, contact books, Commons' contacts, the palette, search, record links) shows it to no one.
const EMERGENCY = "PrtEmergencyContact"
const privateHolder = "_PEOPLE_PRIVATE_"
const contactPurposes = {phone: "PhonePrimary"}
// the most current emergency contacts a person keeps
const emergencyContactCap = 5
// The person's current emergency contact links. Only a contact party this service made is one (held by privateHolder and owned
// by the person): a PrtEmergencyContact row another writer made (Commons' relationships take any type) to a directory party or
// someone's personal contact names no party this service shows or changes.
function emergencyLinks(partyId) {
    const links = Array.from(
        people
            .current(
                find("mantle.party.PartyRelationship").condition({relationshipTypeEnumId: EMERGENCY, fromPartyId: partyId}),
                null
            )
            .orderBy("fromDate")
            .list()
    )
    if (!links.length) return []
    const held = new Set(
        Array.from(
            find("mantle.party.Party", {privateOwnerUserId: privateHolder, ownerPartyId: partyId})
                .condition("partyId", "in", people.unique(links.map(row => row.toPartyId)))
                .selectField("partyId")
                .list()
        ).map(row => row.partyId)
    )
    return links.filter(row => held.has(row.toPartyId))
}
// The account that holds every emergency contact party (Party.privateOwnerUserId): disabled, with no password and no group, so
// no one signs in as it. Made with the first contact, in its own transaction, rather than seeded: a fresh install offers its
// first administrator only while no account but the framework's own exists (UserServices.create#InitialAdminAccount).
function privateHolderId() {
    if (one("moqui.security.UserAccount", {userId: privateHolder})) return privateHolder
    try {
        lib.probe("create#moqui.security.UserAccount", {
            userId: privateHolder,
            username: "_people_private_",
            userFullName: "People private contacts",
            disabled: "Y"
        })
    } catch (error) {
        // made meanwhile by another first contact: read again below
        ec.logger.warn("People private contacts account not made here: " + error.message)
    }
    if (!one("moqui.security.UserAccount", {userId: privateHolder}))
        throw new Error("The account that holds emergency contacts could not be made")
    return privateHolder
}
// The person's current emergency contacts: contactPartyId, the names, the relation, the phone, since when, and the revision a
// change names.
function emergencyContactsOf(partyId) {
    const links = emergencyLinks(partyId)
    if (!links.length) return []
    const contactIds = people.unique(links.map(row => row.toPartyId))
    const persons = new Map(
        Array.from(find("mantle.party.Person").condition("partyId", "in", contactIds).list()).map(row => [row.partyId, row])
    )
    const phones = contactsOf(contactIds, contactPurposes)
    return links.map(link => {
        const person = persons.get(link.toPartyId) || {}
        const row = {
            contactPartyId: link.toPartyId,
            firstName: person.firstName || "",
            lastName: person.lastName || "",
            name: nameOf(person) || link.toPartyId,
            relationshipName: link.relationshipName || "",
            phone: phones[link.toPartyId]?.phone || "",
            fromDateText: dateText(link.fromDate)
        }
        row.revision = hash([row.firstName, row.lastName, row.relationshipName, row.phone, lib.ms(link.lastUpdatedStamp)])
        return row
    })
}
// The emergency contact's phone in place of the current one, written row by row: a service beneath store#PartyContactInfo checks
// the user again, whom the filters refuse this party. The user stays in the rows' history.
function replaceContactPhone(partyId, phone, now) {
    const LINK = "mantle.party.contact.PartyContactMech"
    const contactMechPurposeId = contactPurposes.phone
    const {contactNumber} = call("mantle.party.ContactServices.clean#TelecomNumber", {contactNumber: phone})
    const current = Array.from(find(LINK, {partyId, contactMechPurposeId}).list()).filter(row => lib.active(row, now))
    for (const {partyContactMechId} of current) uncheckedCall("update#" + LINK, {partyContactMechId, thruDate: now})
    const {contactMechId} = uncheckedCall("create#mantle.party.contact.ContactMech", {
        contactMechTypeEnumId: "CmtTelecomNumber",
        trustLevelEnumId: "CmtlNew",
        replacesContactMechId: current[0]?.contactMechId || null
    })
    uncheckedCall("create#mantle.party.contact.TelecomNumber", {contactMechId, contactNumber})
    uncheckedCall("create#" + LINK, {partyId, contactMechId, contactMechPurposeId, fromDate: now})
}
// Add, change or end one of the person's emergency contacts: the person themselves (PEOPLE_SELF_SERVICE) or an HR editor, as
// store#PersonalInfo. A change or an end names the contact's revision read (REVISION_CHANGED); a contact
// needs a name (NAME_REQUIRED) and a phone (PHONE_REQUIRED); a contact that is not one of the person's is refused as missing
// (RECORD_UNAVAILABLE); more than emergencyContactCap is CONTACT_LIMIT.
function storeEmergencyContact(p) {
    const access = personAccess(p.partyId, people.asOfMillis(null))
    if (!access.self && !access.hrPrivateEdit) denied("PERMISSION_DENIED", "Emergency contacts of " + p.partyId + " may not be changed")
    const contactPartyId = text(p.contactPartyId)
    const now = ec.user.nowTimestamp
    let link = null
    if (contactPartyId) {
        link = emergencyLinks(p.partyId).find(row => row.toPartyId === contactPartyId) || null
        if (!link) denied("RECORD_UNAVAILABLE", "Emergency contact " + contactPartyId + " is not available")
        const shown = emergencyContactsOf(p.partyId).find(row => row.contactPartyId === contactPartyId)
        if (text(p.expectedRevision) !== shown.revision)
            denied(
                "REVISION_CHANGED",
                "This emergency contact changed since you read it; open it again (revision " + shown.revision + ")"
            )
        if (truthy(p.end)) {
            call("update#mantle.party.PartyRelationship", {partyRelationshipId: link.partyRelationshipId, thruDate: now})
            return {contactPartyId, ended: true}
        }
    }
    const firstName = text(p.firstName)
    const lastName = text(p.lastName)
    const phone = text(p.phone).replace(/[()+]/g, "").trim()
    if (!firstName && !lastName) denied("NAME_REQUIRED", "An emergency contact needs a name")
    if (!phone) denied("PHONE_REQUIRED", "An emergency contact needs a phone number")
    const relationshipName = text(p.relationshipName) || null
    let partyId = contactPartyId
    if (!link) {
        if (emergencyLinks(p.partyId).length >= emergencyContactCap)
            denied("CONTACT_LIMIT", "A person keeps at most " + emergencyContactCap + " emergency contacts; end one first")
        // The contact is private to a holder no user is, so the entity filters of whoever stores it would refuse the party, and
        // its name and phone, which are held as it is: personAccess above has admitted the person themselves or HR, and
        // emergencyLinks a contact that is there already.
        partyId = uncheckedCall("create#mantle.party.Party", {
            partyTypeEnumId: "PtyPerson",
            privateOwnerUserId: privateHolderId(),
            ownerPartyId: p.partyId
        }).partyId
        uncheckedCall("create#mantle.party.Person", {partyId, firstName: firstName || null, lastName: lastName || null})
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: EMERGENCY,
            fromPartyId: p.partyId,
            fromRoleTypeId: "_NA_",
            toPartyId: partyId,
            toRoleTypeId: "_NA_",
            fromDate: now,
            relationshipName
        })
    } else {
        uncheckedCall("update#mantle.party.Person", {partyId, firstName: firstName || null, lastName: lastName || null})
        if ((link.relationshipName || null) !== relationshipName)
            call("update#mantle.party.PartyRelationship", {partyRelationshipId: link.partyRelationshipId, relationshipName})
    }
    const shownPhone = contactsOf([partyId], contactPurposes)[partyId]?.phone || ""
    // the same number in another layout ("555 0101", "555-0101") is no change
    if (shownPhone.replace(/\D/g, "") !== phone.replace(/\D/g, "")) replaceContactPhone(partyId, phone, now)
    return {contactPartyId: partyId, ended: false}
}

// ===== get#SelfService (P8; design §3 SelfService) =====
// The caller's own self-service summary: their party alone (no supplied party is read; the service takes none), with
// PEOPLE_SELF_SERVICE. Their current and coming employments (the employer, job title, department, manager and work location, the
// dates), their emergency contacts, and how many of their own People requests are open and People tasks are theirs to do (each
// projection's own rule: find#MyRequests, find#DueWork's myTask). The cards of later phases (balances, clock, payslips) join here.
function selfService(p) {
    const userScope = people.scopeOf()
    if (!userScope.capabilities.self || !userScope.partyId) {
        if (truthy(p.checkOnly)) return {available: false}
        denied("PERMISSION_DENIED", "Self-service is not available")
    }
    const partyId = userScope.partyId
    const asOf = people.asOfMillis(null)
    const found = Array.from(
        people
            .employmentFind()
            .condition("fromPartyId", partyId)
            .condition(
                ec.entity.conditionFactory.makeCondition(
                    ec.entity.conditionFactory.makeCondition("thruDate", "is-null", null),
                    "or",
                    ec.entity.conditionFactory.makeCondition("thruDate", ">", people.stamp(asOf))
                )
            )
            .orderBy("fromDate")
            .list()
    ).map(row => ({
        partyRelationshipId: row.partyRelationshipId,
        partyId: row.fromPartyId,
        organizationPartyId: row.toPartyId,
        fromDate: row.fromDate,
        thruDate: row.thruDate
    }))
    const shown = employmentRows(found, asOf, true)
    const managed = people.managersByEmployment([partyId], asOf)
    const managerNames = people.personNames(people.unique([].concat(...Object.values(managed))))
    const locations = workLocationsOf(found, asOf)
    const employments = found.map((row, index) =>
        Object.assign({}, shown[index], {
            managerName: (managed[row.organizationPartyId + "/" + partyId] || []).map(id => managerNames[id] || id).join(", "),
            workLocation: locations[row.partyRelationshipId] || ""
        })
    )
    const person = one("mantle.party.Person", {partyId}) || {}
    const approvals = ec.resource.script("component://mr-mantle/service/mantle/humanres/Approvals.js")
    return {
        available: true,
        partyId,
        personName: nameOf(person) || partyId,
        preferredName: person.nickname || "",
        employments,
        emergencyContacts: emergencyContactsOf(partyId),
        openRequestCount: approvals.openRequestCount(),
        openTaskCount: people.myTaskCount(),
        weeksToSubmit: weeksToSubmit()
    }
}
// P10: the caller's own weeks to submit (TimesheetServices.find#WeeksToSubmit, the rule of Projects' Today), for the missing-week
// card; a failure is logged and the card left out.
function weeksToSubmit() {
    try {
        return Array.from(lib.probe("mantle.work.TimesheetServices.find#WeeksToSubmit", {}).weekList || [])
    } catch (error) {
        ec.logger.error("Self-service of " + ec.user.userId + ": the weeks to submit were not read: " + error.message)
        return []
    }
}
// The work location of each employment on the date: its assignment's facility (P6), else the person's PostalWork city.
function workLocationsOf(employments, asOf) {
    const found = {}
    if (!employments.length) return found
    const assigned = people.assignmentsAt(people.unique(employments.map(row => row.partyId)), asOf)
    const facilityIds = people.unique(
        Object.values(assigned)
            .map(row => row.facilityId)
            .filter(Boolean)
    )
    const facilities = facilityIds.length
        ? new Map(
              Array.from(find("mantle.facility.Facility").condition("facilityId", "in", facilityIds).list()).map(row => [
                  row.facilityId,
                  row.facilityName || row.facilityId
              ])
          )
        : new Map()
    const cities = workContactsOf(employments, {workAddress: workPurposes.workAddress})
    for (const row of employments) {
        const assignment = assigned[row.organizationPartyId + "/" + row.partyId]
        const facilityId = assignment && assignment.partyRelationshipId === row.partyRelationshipId ? assignment.facilityId : null
        found[row.partyRelationshipId] = (facilityId && facilities.get(facilityId)) || cities[row.partyId]?.workAddressCity || ""
    }
    return found
}

// ===== get#Team (P8; design §3 MyTeam) =====
// The caller's current reports (PEOPLE_TEAM_VIEW): the people of their live reporting lines, each employment at the employers a
// line is at (People.js linesOf: never a report's employment at another employer), as the public work identity with the
// department, work location and whether they work or are on a leave of absence now, and the working schedule they follow now (P9).
// No supplied manager or party is read (the service takes none). Who is out and missing time join with their phases (P12, P10).
function team(p) {
    const userScope = people.scopeOf()
    if (!userScope.capabilities.team) denied("PERMISSION_DENIED", "Your team is not available")
    const asOf = people.asOfMillis(null)
    const lines = userScope.reportLines || {}
    const reportIds = Object.keys(lines)
    if (!reportIds.length) return {team: []}
    const found = Array.from(people.current(people.employmentFind().condition("fromPartyId", "in", reportIds), asOf).list())
        .filter(row => (lines[row.fromPartyId] || []).includes(row.toPartyId))
        .map(row => ({
            partyRelationshipId: row.partyRelationshipId,
            partyId: row.fromPartyId,
            organizationPartyId: row.toPartyId,
            fromDate: row.fromDate,
            thruDate: row.thruDate
        }))
    const shown = employmentRows(found, asOf, false)
    const persons = new Map(
        Array.from(find("mantle.party.Person").condition("partyId", "in", reportIds).list()).map(row => [row.partyId, row])
    )
    const contacts = contactsOf(reportIds, workPurposes)
    const locations = workLocationsOf(found, asOf)
    const assigned = people.assignmentsAt(reportIds, asOf)
    const schedules = ec.resource
        .script("component://mr-mantle/service/mantle/humanres/Schedules.js")
        .scheduleNames(Object.values(assigned).map(row => row.workingScheduleId))
    const rows = found.map((row, index) => {
        const person = persons.get(row.partyId) || {}
        const inEffect = assigned[row.organizationPartyId + "/" + row.partyId]
        const assignment = inEffect && inEffect.partyRelationshipId === row.partyRelationshipId ? inEffect : null
        const onLeave = !!assignment && assignment.statusId === "EasLeave"
        const out = Object.assign({}, shown[index], {
            partyId: row.partyId,
            personName: nameOf(person) || row.partyId,
            preferredName: person.nickname || "",
            workEmail: contacts[row.partyId]?.workEmail || "",
            workPhone: contacts[row.partyId]?.workPhone || "",
            workLocation: locations[row.partyRelationshipId] || "",
            availability: onLeave ? "leave" : "working",
            availabilityText: onLeave ? "On leave" : "Working",
            scheduleName: assignment?.workingScheduleId ? schedules[assignment.workingScheduleId] || "" : ""
        })
        // a team reader gets the work identity, not the employment's id (an HR host's)
        delete out.partyRelationshipId
        return out
    })
    rows.sort((a, b) => a.personName.localeCompare(b.personName) || a.organizationName.localeCompare(b.organizationName))
    return {team: rows}
}

const operations = {
    findEmployees,
    employee360,
    employmentHistory,
    storePersonalInfo,
    employmentAccess,
    contentAccess,
    storeEmergencyContact,
    selfService,
    team
}
function run(op, p) {
    if (!Object.hasOwn(operations, op)) throw new Error("Unknown employee operation " + op)
    return operations[op](p || {})
}
;({
    execute: run,
    // for Organization.js's reporting tree: the public work identity of a list of people and employments
    workContactsOf,
    titlesOf
})
