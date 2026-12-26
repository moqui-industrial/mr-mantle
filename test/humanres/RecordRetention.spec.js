// How long the records of applicants and former employees are kept (ASVS 14.2.7; mantle.humanres.RecordRetentionServices,
// RecordRetention.js): off as shipped; past the days an application goes with its interview, scorecard, offer, letter, files and
// notes, and the applicant with their address; past theirs, what was kept of a former employee beside their pay. One within the
// days, one held, one hired and one with something open stay whole, counted with why. The days are the job's, and a hold is made by
// HR or a recruiter of an employer of the person's.
// Dates of its own from 2003 and 2012, with a period that ends in 2010, so no other record is past it.
// Run: ./moq test mr-mantle --spec RecordRetention
const prefix = "RETENTION_SPEC"
const orgA = prefix + "_A",
    orgB = prefix + "_B"
const H = "mantle.humanres."
const S = H + "RecordRetentionServices."
const HOLD = "mantle.humanres.employment.PersonnelRecordHold"
const APPLICATION = H + "employment.EmploymentApplication"
const OLD = "2003-05-01T00:00:00Z",
    LATER = "2012-05-01T00:00:00Z",
    SINCE = "2001-01-01T00:00:00Z"
const days = () => Math.floor((Date.now() - Date.parse("2010-01-01T00:00:00Z")) / 86400000)
const files = ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
const state = {}
const count = (entity, conditions) => ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().count()
const read = (entity, conditions) => ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().one()
const make = (entity, values) => call("create#" + entity, values)
function run(username, service, parameters = {}) {
    login(username)
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).disableAuthz().requireNewTransaction(true).call() || {}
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
const code = out => (out.error ? /[A-Z][A-Z0-9_]{3,}(?=:)/.exec(out.error)?.[0] || out.error : "")
function organization(partyId) {
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId})
    make("mantle.party.Organization", {partyId, organizationName: partyId})
    make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
}
function person(kind) {
    const partyId = prefix + "_" + kind
    make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId, firstName: "Retention", lastName: kind})
    return partyId
}
function employ(partyId, thruDate, organizationPartyId = orgA) {
    const partyRelationshipId = partyId + (organizationPartyId === orgA ? "_E" : "_E2")
    make("mantle.party.PartyRelationship", {
        partyRelationshipId,
        relationshipTypeEnumId: "PrtEmployee",
        fromPartyId: partyId,
        fromRoleTypeId: "Employee",
        toPartyId: organizationPartyId,
        toRoleTypeId: "OrgInternal",
        fromDate: SINCE,
        thruDate
    })
    make(H + "employment.Employment", {partyRelationshipId})
    return partyRelationshipId
}
function user(kind, organizationPartyId, permissions) {
    const partyId = person(kind)
    employ(partyId, null, organizationPartyId)
    const id = prefix + "_U_" + kind
    make("moqui.security.UserGroup", {userGroupId: id, description: "Retention " + kind})
    for (const userPermissionId of permissions)
        make("moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId, fromDate: SINCE})
    make("moqui.security.UserAccount", {
        userId: id,
        username: id,
        partyId,
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA"
    })
    make("moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: SINCE})
    return id
}
// a file and a note on a record, and where the file is
function filed(entity, id) {
    files.create(entity, id, {contentText: "About a person", fileName: "about.txt", description: "About"})
    const {contentLocation} = read("mantle.record.RecordContent", {recordEntityName: entity, recordId: id})
    const communicationEventId = id + "_N"
    make("mantle.party.communication.CommunicationEvent", {
        communicationEventId,
        communicationEventTypeId: "Comment",
        isRecordNote: "Y",
        body: "A note about a person",
        entryDate: OLD
    })
    make("mantle.party.communication.CommunicationEventRecord", {communicationEventId, recordEntityName: entity, recordId: id})
    return contentLocation
}
function answered(id, recordEntityName, recordId) {
    make("moqui.screen.form.FormResponse", {formResponseId: id, responseDate: OLD})
    make("moqui.screen.form.FormResponseAnswer", {
        formResponseAnswerId: id,
        formResponseId: id,
        fieldName: "overall",
        valueText: "Poor"
    })
    make("mantle.party.FormInvitation", {
        formInvitationId: id,
        recordEntityName,
        recordId,
        formResponseId: id,
        statusId: "FinResponded"
    })
}
const stored = location => ec.resource.getLocationReference(location).getExists()
// an applicant of their own with an application that ended on the day
function applied(kind, closedDate, statusId = "EaRefused") {
    const applyingPartyId = person(kind)
    make("mantle.party.PartyRole", {partyId: applyingPartyId, roleTypeId: "Applicant"})
    const employmentApplicationId = prefix + "_A_" + kind
    make(APPLICATION, {
        employmentApplicationId,
        applyingPartyId,
        organizationPartyId: orgA,
        statusId,
        applicationDate: OLD,
        closedDate
    })
    return employmentApplicationId
}
function offered(employmentApplicationId, statusId) {
    make(H + "recruitment.EmploymentOffer", {
        employmentOfferId: employmentApplicationId + "_O",
        employmentApplicationId,
        organizationPartyId: orgA,
        statusId
    })
}
function letter(employmentLetterId, values) {
    const contentLocation = "dbresource://mantle/content/peopleLetter/" + employmentLetterId + "/Letter.html"
    ec.resource.getLocationReference(contentLocation).putText("Dear")
    make(
        H + "employment.EmploymentLetter",
        Object.assign({employmentLetterId, contentLocation, organizationPartyId: orgA}, values)
    )
    return contentLocation
}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        organization(orgA)
        organization(orgB)
        state.hr = user("HR", orgA, ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"])
        state.recruiter = user("RECRUITER", orgA, ["PEOPLE_RECRUIT_VIEW", "PEOPLE_RECRUIT_EDIT"])
        state.reader = user("READER", orgA, ["PEOPLE_HR_VIEW"])
        state.otherHr = user("OTHER_HR", orgB, ["PEOPLE_HR_VIEW", "PEOPLE_HR_EDIT"])

        // applicants
        const past = applied("PAST", OLD)
        state.pastFile = filed(APPLICATION, past)
        make("mantle.party.contact.ContactMech", {
            contactMechId: prefix + "_MAIL",
            contactMechTypeEnumId: "CmtEmailAddress",
            infoString: "past@retention.test"
        })
        make("mantle.party.contact.PartyContactMech", {
            partyId: prefix + "_PAST",
            contactMechId: prefix + "_MAIL",
            contactMechPurposeId: "EmailPrimary",
            fromDate: SINCE
        })
        make("mantle.work.effort.WorkEffort", {
            workEffortId: past + "_I",
            workEffortTypeEnumId: "WetEvent",
            workEffortName: "Interview",
            estimatedStartDate: OLD,
            statusId: "WeApproved"
        })
        make("mantle.work.effort.WorkEffortParty", {
            workEffortId: past + "_I",
            partyId: prefix + "_PAST",
            roleTypeId: "Applicant",
            fromDate: OLD
        })
        make(H + "recruitment.ApplicationInterview", {
            workEffortId: past + "_I",
            employmentApplicationId: past,
            organizationPartyId: orgA
        })
        answered(past + "_F", APPLICATION, past)
        offered(past, "OfrDeclined")
        state.pastLetter = letter(past + "_L", {employmentOfferId: past + "_O", partyId: prefix + "_PAST"})
        applied("WITHIN", LATER)
        applied("HELD", OLD)
        applied("UNDATED", null)
        applied("OPEN", OLD)
        offered(prefix + "_A_OPEN", "OfrDraft")
        // hired after a first refusal, and still here
        applied("HIRED", OLD)
        employ(prefix + "_HIRED", null)

        // a hold that ended keeps nobody
        make(HOLD, {
            personnelRecordHoldId: prefix + "_ENDED",
            partyId: prefix + "_PAST",
            organizationPartyId: orgA,
            reason: "A claim that was settled",
            fromDate: OLD,
            thruDate: OLD
        })

        // former employees
        for (const [kind, thruDate] of [
            ["GONE", OLD],
            ["LATE", LATER],
            ["KEPT", OLD],
            ["CLAIM", OLD]
        ]) {
            const partyId = person(kind)
            state[kind] = employ(partyId, thruDate)
            make(H + "ability.PartyQualification", {
                partyQualificationId: partyId + "_Q",
                partyId,
                qualificationTypeEnumId: "QualCertification",
                title: "Work permit",
                referenceNumber: "WP-1"
            })
        }
        make("mantle.account.invoice.Invoice", {
            invoiceId: prefix + "_CLAIM",
            invoiceTypeEnumId: "InvoiceSales",
            fromPartyId: prefix + "_CLAIM",
            toPartyId: orgA,
            statusId: "InvoiceIncoming"
        })
        make(H + "expense.ExpenseClaim", {
            invoiceId: prefix + "_CLAIM",
            partyId: prefix + "_CLAIM",
            partyRelationshipId: state.CLAIM,
            organizationPartyId: orgA,
            statusId: "EcsSubmitted"
        })
        const partyId = prefix + "_GONE",
            organizationPartyId = orgA,
            partyRelationshipId = state.GONE
        state.goneFile = filed(H + "employment.Employment", partyRelationshipId)
        // one who applied there too is an employee to a recruiter, who neither reads nor ends HR's hold
        make(APPLICATION, {
            employmentApplicationId: prefix + "_A_KEPT",
            applyingPartyId: prefix + "_KEPT",
            organizationPartyId: orgA,
            statusId: "EaRefused",
            applicationDate: OLD,
            closedDate: LATER
        })
        const performanceReviewId = partyId + "_R"
        make(H + "ability.PerformanceReview", {performanceReviewId, partyId, organizationPartyId, statusId: "PrvReleased"})
        make(H + "ability.PerformanceReviewStep", {
            performanceReviewStepId: performanceReviewId,
            performanceReviewId,
            statusId: "RssSubmitted"
        })
        make(H + "ability.PerformanceNote", {performanceNoteId: performanceReviewId, performanceReviewId, noteText: "Often late"})
        make("mantle.work.effort.WorkEffort", {
            workEffortId: partyId + "_G",
            workEffortTypeEnumId: "WetTask",
            workEffortName: "Be on time"
        })
        make(H + "ability.PersonGoal", {workEffortId: partyId + "_G", partyId, organizationPartyId, performanceReviewId})
        make(H + "ability.PersonTraining", {
            personTrainingId: partyId + "_T",
            partyId,
            organizationPartyId,
            statusId: "PtsCompleted"
        })
        make(H + "ability.PartyResume", {partyResumeId: partyId + "_C", partyId, description: "A line"})
        state.goneLetter = letter(partyId + "_L", {partyId, partyRelationshipId})
        make(H + "employment.EmploymentChange", {
            employmentChangeId: partyId + "_CH",
            partyId,
            partyRelationshipId,
            organizationPartyId,
            changeKindEnumId: "EckSeparation",
            statusId: "EchApplied",
            effectiveDate: OLD,
            reason: "What was said"
        })
        make(H + "employment.EmploymentSalary", {
            employmentSalaryId: partyId + "_S",
            partyRelationshipId,
            fromDate: SINCE,
            amount: 5000
        })
        // an emergency contact, held by the account People keeps them with (Employees.js)
        if (!read("moqui.security.UserAccount", {userId: "_PEOPLE_PRIVATE_"}))
            make("moqui.security.UserAccount", {userId: "_PEOPLE_PRIVATE_", username: "_people_private_", disabled: "Y"})
        make("mantle.party.Party", {
            partyId: partyId + "_EC",
            partyTypeEnumId: "PtyPerson",
            ownerPartyId: partyId,
            privateOwnerUserId: "_PEOPLE_PRIVATE_"
        })
        make("mantle.party.Person", {partyId: partyId + "_EC", firstName: "Emergency", lastName: "Contact"})
        make("mantle.party.PartyRelationship", {
            partyRelationshipId: partyId + "_ECR",
            relationshipTypeEnumId: "PrtEmergencyContact",
            fromPartyId: partyId,
            fromRoleTypeId: "_NA_",
            toPartyId: partyId + "_EC",
            toRoleTypeId: "_NA_",
            fromDate: SINCE
        })
    },
    cleanupSpec() {
        ec.message.clearErrors()
        login("john.doe")
        ec.artifactExecution.enableAuthz()
    }
})

feature("v5.0.0-14.2.7: nothing is removed as shipped, and nobody purges by other days than the job's", {
    when() {
        const job = (jobName, parameterName) => [
            read("moqui.service.job.ServiceJob", {jobName}).paused,
            read("moqui.service.job.ServiceJobParameter", {jobName, parameterName}).parameterValue
        ]
        return {
            applicants: job("purge_Applicants", "applicantDays"),
            personnel: job("purge_PersonnelRecords", "personnelDays"),
            off: [run("john.doe", S + "purge#Applicants"), run("john.doe", S + "purge#PersonnelRecords")].map(out => [
                out.error,
                out.removedCount
            ]),
            otherDays: code(run("john.doe", S + "purge#Applicants", {applicantDays: days()})),
            otherPersonnelDays: code(run("john.doe", S + "purge#PersonnelRecords", {personnelDays: days()})),
            hr: code(run(state.hr, S + "purge#PersonnelRecords", {personnelDays: days()}))
        }
    },
    then({applicants, personnel, off, otherDays, otherPersonnelDays, hr}) {
        applicants == ["Y", "0"]
        personnel == ["Y", "0"]
        off ==
            [
                ["", 0],
                ["", 0]
            ]
        otherDays == "RETENTION_FIXED"
        otherPersonnelDays == "RETENTION_FIXED"
        hr == "PERMISSION_DENIED"
    }
})

feature("v5.0.0-14.2.7: HR and recruiters of the person's employer hold their records, nobody else", {
    when() {
        const hold = (who, values) => run(who, S + "hold#PersonnelRecords", Object.assign({reason: "A claim"}, values))
        const held = prefix + "_KEPT",
            employmentApplicationId = prefix + "_A_HELD"
        const refused = [
            hold(state.reader, {partyId: held}),
            hold(state.otherHr, {partyId: held}),
            hold(state.recruiter, {partyId: held}),
            hold(state.hr, {employmentApplicationId}),
            hold(state.hr, {partyId: held, reason: " "}),
            hold(state.hr, {partyId: prefix + "_HR"})
        ].map(code)
        state.hold = hold(state.hr, {partyId: held})
        state.applicantHold = hold(state.recruiter, {employmentApplicationId})
        return {
            refused,
            made: [state.hold.error, state.applicantHold.error],
            again: code(hold(state.hr, {partyId: held})),
            seen: [state.hr, state.reader, state.otherHr, state.recruiter].map(who => {
                const {mayHold, hold: found} = run(who, S + "get#PersonnelRecordHold", {partyId: held})
                return [mayHold, found?.reason ?? null]
            }),
            otherEnds: [state.otherHr, state.recruiter].map(who =>
                code(run(who, S + "end#PersonnelRecordHold", {personnelRecordHoldId: state.hold.personnelRecordHoldId}))
            )
        }
    },
    then({refused, made, again, seen, otherEnds}) {
        refused ==
            [
                "PERMISSION_DENIED",
                "RECORD_UNAVAILABLE",
                "RECORD_UNAVAILABLE",
                "RECORD_UNAVAILABLE",
                "REASON_REQUIRED",
                "OWN_RECORDS"
            ]
        made == ["", ""]
        again == "ALREADY_HELD"
        seen ==
            [
                [true, "A claim"],
                [false, null],
                [false, null],
                [false, null]
            ]
        otherEnds == ["RECORD_UNAVAILABLE", "RECORD_UNAVAILABLE"]
    }
})

// the purge as its job runs it, with no user
function purge(noun, parameters) {
    ec.user.logoutUser()
    try {
        return Object.assign(
            {},
            ec.service
                .sync()
                .name(S + "purge#" + noun)
                .parameters(parameters)
                .call()
        )
    } finally {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}

feature(
    "v5.0.0-14.2.7: an application past its days goes with all that is its own; one within, held, hired, open or undated stays",
    {
        when() {
            const out = purge("Applicants", {applicantDays: days()})
            const past = prefix + "_A_PAST",
                partyId = prefix + "_PAST"
            return {
                counts: [out.removedCount, out.personsRemovedCount, out.failedCount],
                reasons: out.keptReasons,
                left: {
                    application: count(APPLICATION, {employmentApplicationId: past}),
                    interview: count("mantle.work.effort.WorkEffort", {workEffortId: past + "_I"}),
                    answers: count("moqui.screen.form.FormResponseAnswer", {formResponseId: past + "_F"}),
                    offer: count(H + "recruitment.EmploymentOffer", {employmentApplicationId: past}),
                    note: count("mantle.party.communication.CommunicationEvent", {communicationEventId: past + "_N"}),
                    files: count("mantle.record.RecordContent", {recordId: past}),
                    stored: [state.pastFile, state.pastLetter].filter(stored).length,
                    person: count("mantle.party.Person", {partyId}),
                    mail: count("mantle.party.contact.ContactMech", {contactMechId: prefix + "_MAIL"})
                },
                stay: ["WITHIN", "HELD", "UNDATED", "OPEN", "HIRED"].map(kind =>
                    [APPLICATION, "mantle.party.Person"].map((entity, index) =>
                        count(entity, index ? {partyId: prefix + "_" + kind} : {employmentApplicationId: prefix + "_A_" + kind})
                    )
                )
            }
        },
        then({counts, reasons, left, stay}) {
            counts == [1, 1, 0]
            reasons["a hold"] == 1
            reasons["an employee"] == 1
            reasons["an offer is open"] == 1
            reasons["no date of its end"] >= 1
            !reasons["changed meanwhile"]
            Object.entries(left)
                .filter(([, number]) => number)
                .map(([name]) => name) == []
            stay ==
                [
                    [1, 1],
                    [1, 1],
                    [1, 1],
                    [1, 1],
                    [1, 1]
                ]
        }
    }
)

feature(
    "v5.0.0-14.2.7: a former employee's records past their days go, and their pay stays; one within, held or with a claim stays",
    {
        when() {
            const out = purge("PersonnelRecords", {personnelDays: days()})
            const partyId = prefix + "_GONE",
                partyRelationshipId = state.GONE
            const own = name => count(H + "ability." + name, {partyId})
            const change = read(H + "employment.EmploymentChange", {employmentChangeId: partyId + "_CH"})
            return {
                counts: [out.removedCount, out.failedCount],
                reasons: out.keptReasons,
                left: {
                    reviews: own("PerformanceReview"),
                    notes: count(H + "ability.PerformanceNote", {performanceNoteId: partyId + "_R"}),
                    goals: own("PersonGoal") + count("mantle.work.effort.WorkEffort", {workEffortId: partyId + "_G"}),
                    training: own("PersonTraining"),
                    qualifications: own("PartyQualification"),
                    resume: own("PartyResume"),
                    letters: count(H + "employment.EmploymentLetter", {partyId}),
                    files: count("mantle.record.RecordContent", {recordId: partyRelationshipId}),
                    stored: [state.goneFile, state.goneLetter].filter(stored).length,
                    note: count("mantle.party.communication.CommunicationEvent", {
                        communicationEventId: partyRelationshipId + "_N"
                    }),
                    reason: change?.reason ? 1 : 0,
                    emergencyContact: count("mantle.party.Person", {partyId: partyId + "_EC"})
                },
                pay: [
                    count(H + "employment.Employment", {partyRelationshipId}),
                    count(H + "employment.EmploymentSalary", {partyRelationshipId}),
                    change ? 1 : 0,
                    count("mantle.party.Person", {partyId})
                ],
                stay: ["LATE", "KEPT", "CLAIM"].map(kind =>
                    count(H + "ability.PartyQualification", {partyId: prefix + "_" + kind})
                ),
                // the hold ended, the next run removes them; who went before is not looked at again
                ended: run(state.hr, S + "end#PersonnelRecordHold", {personnelRecordHoldId: state.hold.personnelRecordHoldId})
                    .error,
                next: purge("PersonnelRecords", {personnelDays: days()}).removedCount,
                keptLeft: count(H + "ability.PartyQualification", {partyId: prefix + "_KEPT"})
            }
        },
        then({counts, reasons, left, pay, stay, ended, next, keptLeft}) {
            counts == [1, 0]
            // other specs may leave people who are kept too
            reasons["a hold"] >= 1
            reasons["an open expense claim"] >= 1
            Object.entries(left)
                .filter(([, number]) => number)
                .map(([name]) => name) == []
            pay == [1, 1, 1, 1]
            stay == [1, 1, 1]
            ended == ""
            next == 1
            keptLeft == 0
        }
    }
)
