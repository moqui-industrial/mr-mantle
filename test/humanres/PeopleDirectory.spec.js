// The employee record (mantle.humanres.PeopleServices find#Employees, get#Employee360, get#EmploymentHistory, store#PersonalInfo,
// check#EmploymentAccess, create#EmploymentContent; IronStone People design §4 Employees and Employee360, §1.1, §13; impl-people
// P2): a directory reader's answer holds the public work identity (the work email EmailWork, never the EmailPrimary one) and no
// private contact, identification or pay field, in the list and in Employee360, whose other regions are absent for them; a second
// employer's HR sees its own employment of a person employed by both and nothing of the first's, its manager neither; an HR
// reader's dates and ids are of their own employers' employments only, not of a report's elsewhere; a caller asking checkOnly is
// answered no access for a person outside the scope; the person corrects only the permitted fields and HR the rest, a stale revision
// refused; the history is HR's and the person's; and the employment content host opens to an HR reader of its employer only,
// through get#RecordLinkInfo too. P8: an emergency contact is added by the person, changed by HR of their employer at its revision
// and ended, never deleted; a reader may change none and reads none; its party is found by no one in a party search or a record
// link. Standalone: spec-local organizations, people, employments, groups and users, with artifact
// authorization disabled (the rules are the services' own permission and scope checks).
// Run: ./moq test mr-mantle --spec PeopleDirectory
const prefix = "PEOPLE_DIR_SPEC"
const orgA = prefix + "_A",
    orgB = prefix + "_B",
    since = "2000-01-01T00:00:00Z"
const S = "mantle.humanres.PeopleServices."
const day = 24 * 60 * 60 * 1000
const state = {}
// the fields of a directory row for a reader who is not HR: the public work identity
const publicFields = [
    // the department of the employment's assignment (P6)
    "departmentName",
    "jobTitle",
    "managerName",
    "managerPartyId",
    "organizationName",
    "organizationPartyId",
    "partyId",
    "personName",
    "preferredName",
    "state",
    "stateText",
    "workEmail",
    "workLocation",
    "workPhone"
]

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
const code = out => (out.error ? /[A-Z][A-Z0-9_]+(?=:)/.exec(out.error)?.[0] || out.error : "")
function organization(partyId, name) {
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
    call("create#mantle.party.Organization", {partyId, organizationName: name})
    call("create#mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
function person(kind, nickname = null) {
    const partyId = prefix + "_" + kind
    call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    call("create#mantle.party.Person", {partyId, firstName: "Directory", lastName: kind, nickname})
    return partyId
}
function employ(partyId, organizationPartyId, fromDate = since, thruDate = null) {
    return call("mantle.humanres.EmploymentServices.create#Employment", {
        fromPartyId: partyId,
        toPartyId: organizationPartyId,
        fromDate,
        thruDate
    }).partyRelationshipId
}
function contact(partyId, purposeId, values) {
    call("mantle.party.ContactServices.store#PartyContactInfo", Object.assign({partyId}, values, purposeId))
}
// a user of a spec-local group with the permissions, an agent of the organizations (or the person given)
function user(kind, permissions, organizationPartyIds, partyId = null) {
    const id = prefix + "_U_" + kind
    call("create#moqui.security.UserGroup", {userGroupId: id, description: "People directory " + kind})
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

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const now = ec.user.timestampMillis(ec.user.nowTimestamp)
        organization(orgA, "People Directory Spec A")
        organization(orgB, "People Directory Spec B")
        // A: a manager and their report (with a preferred name, private contacts and identifications), one ended ten days ago;
        // the report is employed by B too; B: its own employee; DUAL, employed by A and B, reports to an HR officer of A who is a
        // manager too
        state.MANAGER = person("MANAGER")
        state.REPORT = person("REPORT", "Rory")
        state.ENDED = person("ENDED")
        state.BETA = person("BETA")
        state.DUAL = person("DUAL")
        employ(state.MANAGER, orgA)
        state.reportA = employ(state.REPORT, orgA)
        state.reportB = employ(state.REPORT, orgB, now - 30 * day)
        state.endedEmployment = employ(state.ENDED, orgA, since, now - 10 * day)
        employ(state.BETA, orgB)
        state.dualA = employ(state.DUAL, orgA)
        state.dualB = employ(state.DUAL, orgB)
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtManager",
            fromPartyId: state.MANAGER,
            fromRoleTypeId: "Manager",
            toPartyId: state.REPORT,
            toRoleTypeId: "Employee",
            fromDate: since
        })
        contact(state.REPORT, {emailContactMechPurposeId: "EmailWork"}, {emailAddress: "rory.work@directory.example"})
        contact(state.REPORT, {emailContactMechPurposeId: "EmailPrimary"}, {emailAddress: "rory@personal.example"})
        contact(state.REPORT, {telecomContactMechPurposeId: "PhoneWork"}, {contactNumber: "555-0100"})
        contact(state.REPORT, {telecomContactMechPurposeId: "PhoneHome"}, {contactNumber: "555-0199"})
        contact(
            state.REPORT,
            {postalContactMechPurposeId: "PostalHome"},
            {address1: "1 Private Lane", city: "Hometown", postalCode: "84000", countryGeoId: "USA"}
        )
        call("create#mantle.party.PartyIdentification", {
            partyId: state.REPORT,
            partyIdTypeEnumId: "PtidPassport",
            idValue: "P12345678"
        })
        call("create#mantle.party.PartyIdentification", {
            partyId: state.REPORT,
            partyIdTypeEnumId: "PtidSsn",
            idValue: "123-45-6789"
        })
        state.reader = user("READER", ["PEOPLE_DIRECTORY_VIEW"], [orgA])
        state.hr = user("HR", ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"], [orgA])
        state.hrView = user("HRVIEW", ["PEOPLE_HR_VIEW"], [orgA])
        state.hrB = user("HRB", ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"], [orgB])
        state.self = user("SELF", ["PEOPLE_SELF_SERVICE"], [], state.REPORT)
        state.hrManager = user("HRMGR", ["PEOPLE_HR_VIEW", "PEOPLE_TEAM_VIEW"], [orgA])
        call("create#mantle.party.PartyRelationship", {
            relationshipTypeEnumId: "PrtManager",
            fromPartyId: prefix + "_USER_HRMGR",
            fromRoleTypeId: "Manager",
            toPartyId: state.DUAL,
            toRoleTypeId: "Employee",
            fromDate: since
        })
    },
    cleanupSpec() {
        ec.message.clearErrors()
        login("john.doe")
    }
})

feature(
    "a directory reader finds the public work identity only, current employments of their employers; HR gets the HR columns and the ended ones; another employer is refused",
    {
        when() {
            const reader = run(state.reader, S + "find#Employees", {includeEnded: true})
            const search = run(state.reader, S + "find#Employees", {term: "rORy"})
            const managed = run(state.reader, S + "find#Employees", {managerPartyId: state.MANAGER})
            const hr = run(state.hr, S + "find#Employees", {includeEnded: true})
            const other = run(state.reader, S + "find#Employees", {organizationPartyId: orgB})
            const report = (reader.employees || []).find(row => row.partyId == state.REPORT) || {}
            const hrReport = (hr.employees || []).find(row => row.partyId == state.REPORT) || {}
            // B's HR: the report's employment at B, with no manager of A's; an HR officer of A who manages DUAL: the dates of
            // DUAL's employment at A, not of the one at B their team view reaches
            const hrBReport = (run(state.hrB, S + "find#Employees", {term: "REPORT"}).employees || [])[0] || {}
            const dualRows = run(state.hrManager, S + "find#Employees", {term: "DUAL"}).employees || []
            const dualAt = organizationPartyId => dualRows.find(row => row.organizationPartyId == organizationPartyId) || {}
            return {reader, search, managed, hr, other, report, hrReport, hrBReport, dualA: dualAt(orgA), dualB: dualAt(orgB)}
        },
        then({reader, search, managed, hr, other, report, hrReport, hrBReport, dualA, dualB}) {
            reader.error == ""
            reader.hrColumns == false
            reader.employees.map(row => row.partyId).sort() == [state.MANAGER, state.REPORT, state.DUAL].sort()
            Object.keys(report).sort() == publicFields
            report.preferredName == "Rory"
            report.workEmail == "rory.work@directory.example"
            !JSON.stringify(reader).includes("personal.example")
            report.workPhone == "555-0100"
            report.managerName == "Directory MANAGER"
            report.organizationPartyId == orgA
            search.employees.map(row => row.partyId) == [state.REPORT]
            managed.employees.map(row => row.partyId) == [state.REPORT]
            hr.hrColumns == true
            hr.employees.map(row => row.partyId).includes(state.ENDED)
            hr.employees.find(row => row.partyId == state.ENDED).stateText == "Ended"
            hrReport.partyRelationshipId == state.reportA
            hrReport.fromDateText != ""
            !JSON.stringify(hr).includes("555-0199")
            !JSON.stringify(hr).includes("Private Lane")
            code(other) == "ORGANIZATION_DENIED"
            hrBReport.organizationPartyId == orgB
            hrBReport.managerName == ""
            dualA.partyRelationshipId == state.dualA
            dualA.fromDateText != ""
            dualB.partyRelationshipId == null
            dualB.fromDateText == null
            dualB.organizationPartyId == orgB
        }
    }
)

feature(
    "Employee360 answers the regions a caller may read: a directory reader the Overview alone, HR and the person the private regions; a second employer's HR sees its own employment only",
    {
        when() {
            const reader = run(state.reader, S + "get#Employee360", {partyId: state.REPORT})
            const hr = run(state.hr, S + "get#Employee360", {partyId: state.REPORT})
            const hrB = run(state.hrB, S + "get#Employee360", {partyId: state.REPORT})
            const self = run(state.self, S + "get#Employee360", {partyId: state.REPORT})
            const forged = run(state.hr, S + "get#Employee360", {partyId: state.REPORT, partyRelationshipId: state.reportB})
            const outside = run(state.reader, S + "get#Employee360", {partyId: state.BETA})
            const outsideChecked = run(state.reader, S + "get#Employee360", {partyId: state.BETA, checkOnly: true})
            const missingChecked = run(state.reader, S + "get#Scope", {partyId: prefix + "_NOBODY", checkOnly: true})
            // an HR officer of A who manages DUAL: the id and dates of DUAL's employment at A, not of the one at B
            const dual = run(state.hrManager, S + "get#Employee360", {partyId: state.DUAL}).overview?.employments || []
            const dualAt = organizationPartyId => dual.find(row => row.organizationPartyId == organizationPartyId) || {}
            return {
                reader,
                hr,
                hrB,
                self,
                forged,
                outside,
                outsideChecked,
                missingChecked,
                dualA: dualAt(orgA),
                dualB: dualAt(orgB)
            }
        },
        then({reader, hr, hrB, self, forged, outside, outsideChecked, missingChecked, dualA, dualB}) {
            reader.error == ""
            reader.regions == ["overview"]
            reader.overview.managers.map(row => row.partyId) == [state.MANAGER]
            reader.capabilities.selfFields == []
            !JSON.stringify(reader).includes("personal.example")
            reader.personalInfo == null
            reader.partyRelationshipId == null
            reader.overview.employments.map(row => row.organizationPartyId) == [orgA]
            !JSON.stringify(reader).includes("555-0199")
            !JSON.stringify(reader).includes("P12345678")
            hr.regions == ["overview", "employmentHistory", "personalInfo", "filesAndActivity"]
            hr.hostEmploymentId == state.reportA
            hr.personalInfo.homePhone == "555-0199"
            hr.personalInfo.homeAddress.includes("1 Private Lane")
            hr.personalInfo.identifications.map(row => row.partyIdTypeEnumId) == ["PtidPassport"]
            hr.personalInfo.identifications[0].valueText == "•••• 5678"
            !JSON.stringify(hr).includes("6789")
            hrB.overview.employments.map(row => row.organizationPartyId) == [orgB]
            hrB.overview.managers == []
            hrB.hostEmploymentId == state.reportB
            self.regions == ["overview", "employmentHistory", "personalInfo"]
            self.personalInfo.identifications == null
            self.capabilities.selfFields == ["preferredName", "homePhone", "mobilePhone"]
            code(forged) == "RECORD_UNAVAILABLE"
            code(outside) == "RECORD_UNAVAILABLE"
            outsideChecked.error == ""
            outsideChecked.regions == []
            outsideChecked.overview == null
            missingChecked.error == ""
            missingChecked.partyAccess == []
            dualA.partyRelationshipId == state.dualA
            dualA.fromDateText != null
            dualB.organizationPartyId == orgB
            dualB.partyRelationshipId == null
            dualB.fromDateText == null
        }
    }
)

feature(
    "the person corrects their preferred name and not their legal name; HR corrects a home address by date; a stale revision and a reader are refused; the history is HR's and the person's",
    {
        when() {
            const revision = () => run(state.hr, S + "get#Employee360", {partyId: state.REPORT}).personalInfo.revision
            const first = revision()
            const selfName = run(state.self, S + "store#PersonalInfo", {
                partyId: state.REPORT,
                expectedRevision: first,
                preferredName: "Ror"
            })
            const stale = run(state.self, S + "store#PersonalInfo", {
                partyId: state.REPORT,
                expectedRevision: first,
                preferredName: "R"
            })
            const selfLegal = run(state.self, S + "store#PersonalInfo", {
                partyId: state.REPORT,
                expectedRevision: revision(),
                firstName: "Changed"
            })
            const reader = run(state.reader, S + "store#PersonalInfo", {
                partyId: state.REPORT,
                expectedRevision: revision(),
                preferredName: "X"
            })
            const hrAddress = run(state.hr, S + "store#PersonalInfo", {
                partyId: state.REPORT,
                expectedRevision: revision(),
                address1: "2 New Road",
                city: "Newtown"
            })
            const after = run(state.hr, S + "get#Employee360", {partyId: state.REPORT}).personalInfo
            const homeRows = ec.entity
                .find("mantle.party.contact.PartyContactMech")
                .condition({partyId: state.REPORT, contactMechPurposeId: "PostalHome"})
                .disableAuthz()
                .count()
            const history = run(state.hr, S + "get#EmploymentHistory", {partyId: state.ENDED})
            const selfHistory = run(state.self, S + "get#EmploymentHistory", {partyId: state.REPORT})
            const readerHistory = run(state.reader, S + "get#EmploymentHistory", {partyId: state.REPORT})
            return {selfName, stale, selfLegal, reader, hrAddress, after, homeRows, history, selfHistory, readerHistory}
        },
        then({selfName, stale, selfLegal, reader, hrAddress, after, homeRows, history, selfHistory, readerHistory}) {
            selfName.error == ""
            code(stale) == "REVISION_CHANGED"
            code(selfLegal) == "FIELD_NOT_PERMITTED"
            code(reader) == "PERMISSION_DENIED"
            hrAddress.error == ""
            after.preferredName == "Ror"
            after.firstName == "Directory"
            after.homeAddress.startsWith("2 New Road")
            after.homeAddress.includes("84000")
            homeRows == 2
            history.history.map(row => row.partyRelationshipId) == [state.endedEmployment]
            history.history[0].stateText == "Ended"
            selfHistory.history.map(row => row.organizationPartyId).sort() == [orgA, orgB].sort()
            code(readerHistory) == "PERMISSION_DENIED"
        }
    }
)

// The private data is one record a person: the employer that has them now keeps it, a former employer the employment it had
// (People.js keepsPerson); a leaver nobody else employs stays the last employer's to read and correct
feature(
    "a person who moved to another employer: its HR reads and corrects the personal information, the former one's the employment it had; a leaver's record stays with the last employer",
    {
        when() {
            const now = ec.user.timestampMillis(ec.user.nowTimestamp)
            const movedId = person("MOVED")
            const formerId = employ(movedId, orgA, since, now - 20 * day)
            const presentId = employ(movedId, orgB, now - 10 * day)
            contact(movedId, {telecomContactMechPurposeId: "PhoneHome"}, {contactNumber: "555-0177"})
            contact(movedId, {emailContactMechPurposeId: "EmailWork"}, {emailAddress: "moved.now@example.com"})
            const listed = Array.from(run(state.hr, S + "find#Employees", {includeEnded: true}).employees).find(row => row.partyId === movedId)
            const read = (user, partyId) => run(user, S + "get#Employee360", {partyId})
            const present = read(state.hrB, movedId)
            const corrected = run(state.hrB, S + "store#PersonalInfo", {
                partyId: movedId,
                expectedRevision: present.personalInfo?.revision,
                homePhone: "555-0178"
            })
            const leaver = read(state.hr, state.ENDED)
            return {
                formerId,
                presentId,
                listed,
                present,
                corrected,
                after: read(state.hrB, movedId).personalInfo?.homePhone,
                former: read(state.hr, movedId),
                history: run(state.hr, S + "get#EmploymentHistory", {partyId: movedId}).history,
                leaver,
                leaverCorrected: run(state.hr, S + "store#PersonalInfo", {
                    partyId: state.ENDED,
                    expectedRevision: leaver.personalInfo?.revision,
                    homePhone: "555-0179"
                })
            }
        },
        then({formerId, presentId, listed, present, corrected, after, former, history, leaver, leaverCorrected}) {
            // the work contact is the present employer's
            present.overview.workEmail == "moved.now@example.com"
            former.overview.workEmail == "" && listed.state == "ended" && listed.workEmail == ""
            present.regions == ["overview", "employmentHistory", "personalInfo", "filesAndActivity"]
            present.hostEmploymentId == presentId
            present.personalInfo.homePhone == "555-0177"
            corrected.error == ""
            after == "555-0178"
            former.regions == ["overview", "employmentHistory", "filesAndActivity"]
            former.hostEmploymentId == formerId
            history.map(row => row.partyRelationshipId) == [formerId]
            leaver.regions == ["overview", "employmentHistory", "personalInfo", "filesAndActivity"]
            leaverCorrected.error == ""
        }
    }
)

feature(
    "an employment's files and activity open to an HR reader of its employer, edited with PEOPLE_HR_EDIT; another employer's HR, a directory reader and the person are refused, through get#RecordLinkInfo too",
    {
        when() {
            const access = (user, partyRelationshipId) => {
                const out = run(user, S + "check#EmploymentAccess", {partyRelationshipId})
                return [out.recordVisible, out.canEdit].join(",")
            }
            const linked = (user, partyRelationshipId) =>
                run(user, "mantle.party.CommunicationServices.get#RecordLinkInfo", {
                    recordEntityName: "mantle.humanres.employment.Employment",
                    recordId: partyRelationshipId,
                    checkOnly: true
                }).recordVisible
            const created = run(state.hr, S + "create#EmploymentContent", {
                partyRelationshipId: state.reportA,
                contentTypeEnumId: "EmcntContract",
                description: "Signed contract"
            })
            const viewOnly = run(state.hrView, S + "create#EmploymentContent", {
                partyRelationshipId: state.reportA,
                description: "Not added"
            })
            const otherEmployer = run(state.hrB, S + "create#EmploymentContent", {
                partyRelationshipId: state.reportA,
                description: "Not added"
            })
            const info = run(state.hr, "mantle.party.CommunicationServices.get#RecordLinkInfo", {
                recordEntityName: "mantle.humanres.employment.Employment",
                recordId: state.reportA,
                checkOnly: true
            })
            return {
                hr: access(state.hr, state.reportA),
                hrView: access(state.hrView, state.reportA),
                hrB: access(state.hrB, state.reportA),
                reader: access(state.reader, state.reportA),
                self: access(state.self, state.reportA),
                linkHr: linked(state.hr, state.reportA),
                linkReader: linked(state.reader, state.reportA),
                linkSelf: linked(state.self, state.reportA),
                created,
                viewOnly,
                otherEmployer,
                info
            }
        },
        then({hr, hrView, hrB, reader, self, linkHr, linkReader, linkSelf, created, viewOnly, otherEmployer, info}) {
            hr == "true,true"
            hrView == "true,false"
            hrB == "false,false"
            reader == "false,false"
            self == "false,false"
            linkHr == true
            linkReader == false
            linkSelf == false
            created.error == ""
            created.employmentContentId != null
            code(viewOnly) == "PERMISSION_DENIED"
            code(otherEmployer) == "RECORD_UNAVAILABLE"
            info.contentEntity.recordEntityName == "mantle.humanres.employment.Employment"
            info.contentEntity.parentKeyField == "partyRelationshipId"
            info.contentEntity.keyField == "recordId"
        }
    }
)

feature(
    "an emergency contact is the person's and HR's: added, changed at its revision and ended; a reader reads and changes none, and no one finds its party",
    {
        when() {
            const store = (user, parameters) =>
                run(user, S + "store#EmergencyContact", Object.assign({partyId: state.REPORT}, parameters))
            const contactsAs = user => run(user, S + "get#Employee360", {partyId: state.REPORT}).personalInfo?.emergencyContacts
            // a PrtEmergencyContact row another writer made (Commons' relationships take any type) to a directory person is no
            // emergency contact: not listed, and the person may not change that party through it
            const foreignPartyId = person("EMERGENCY_FOREIGN")
            call("create#mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtEmergencyContact",
                fromPartyId: state.REPORT,
                toPartyId: foreignPartyId,
                fromDate: since
            })
            const foreign = store(state.self, {
                contactPartyId: foreignPartyId,
                firstName: "Taken",
                lastName: "Over",
                phone: "555 0111"
            })
            const foreignName = ec.entity.find("mantle.party.Person").condition("partyId", foreignPartyId).one().lastName
            const added = store(state.self, {firstName: "Sam", lastName: "Rivera", relationshipName: "Spouse", phone: "555 0101"})
            // the account that holds the contact parties, made with the first contact: disabled, no password, no group
            const holder = ec.entity.find("moqui.security.UserAccount").condition("userId", "_PEOPLE_PRIVATE_").one()
            const holderGroups = ec.entity.find("moqui.security.UserGroupMember").condition("userId", "_PEOPLE_PRIVATE_").count()
            const noPhone = store(state.self, {firstName: "Ann", lastName: "Other"})
            const first = (contactsAs(state.hr) || [])[0] || {}
            // HR of A changes the phone at the revision read; the same revision again is stale
            const changed = store(state.hr, {
                contactPartyId: added.contactPartyId,
                expectedRevision: first.revision,
                firstName: "Sam",
                lastName: "Rivera",
                relationshipName: "Spouse",
                phone: "555 0199"
            })
            const stale = store(state.hr, {
                contactPartyId: added.contactPartyId,
                expectedRevision: first.revision,
                firstName: "Sam",
                lastName: "Rivera",
                phone: "555 0100"
            })
            const reader = store(state.reader, {firstName: "Not", lastName: "Added", phone: "555 0102"})
            const readerSees = contactsAs(state.reader)
            const afterChange = contactsAs(state.self) || []
            // the contact's party: found by no one in a party search, and no one's record link
            const searched = run(state.hr, "mantle.party.PartyServices.find#Party", {lastName: "Rivera"}).partyIdList || []
            const linked = run(state.hr, "mantle.party.CommunicationServices.get#RecordLinkInfo", {
                recordEntityName: "mantle.party.Party",
                recordId: added.contactPartyId,
                checkOnly: true
            }).recordVisible
            const party = ec.entity.find("mantle.party.Party").condition("partyId", added.contactPartyId).disableAuthz().one()
            const ended = store(state.self, {
                contactPartyId: added.contactPartyId,
                expectedRevision: afterChange[0]?.revision,
                end: true
            })
            const afterEnd = contactsAs(state.self) || []
            const kept = ec.entity
                .find("mantle.party.PartyRelationship")
                .condition({relationshipTypeEnumId: "PrtEmergencyContact", toPartyId: added.contactPartyId})
                .disableAuthz()
                .list()
            const shown = afterChange.map(row => [row.name, row.relationshipName, row.phone].join(" | "))
            return {
                foreign,
                foreignName,
                holder,
                holderGroups,
                added,
                noPhone,
                changed,
                stale,
                reader,
                readerSees,
                shown,
                afterChange,
                searched,
                linked,
                party,
                ended,
                afterEnd,
                kept
            }
        },
        then({
            foreign,
            foreignName,
            holder,
            holderGroups,
            added,
            noPhone,
            changed,
            stale,
            reader,
            readerSees,
            shown,
            searched,
            linked,
            party,
            ended,
            afterEnd,
            kept
        }) {
            code(foreign) == "RECORD_UNAVAILABLE"
            foreignName == "EMERGENCY_FOREIGN"
            added.error == ""
            holder.disabled == "Y"
            holder.currentPassword == null
            holderGroups == 0
            code(noPhone) == "PHONE_REQUIRED"
            changed.error == ""
            code(stale) == "REVISION_CHANGED"
            code(reader) == "PERMISSION_DENIED"
            readerSees == null
            shown == ["Sam Rivera | Spouse | 555-0199"]
            !searched.includes(added.contactPartyId)
            linked == false
            party.privateOwnerUserId == "_PEOPLE_PRIVATE_"
            ended.error == ""
            ended.ended == true
            afterEnd == []
            kept.size() == 1
            kept[0].thruDate != null
        }
    }
)
