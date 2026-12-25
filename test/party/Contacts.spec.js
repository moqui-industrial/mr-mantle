// Contacts in the directory and personal contacts, the follow-ups of the IronStone contacts screens: find#Party with one
// text across names, emails, phones and organizations (phones by their digits) and hasRole, with exact counts; the name
// reason of the duplicate scan (find#PartyNameMatches, a score per pair); the "not a duplicate" decision
// (mark#PartyNotDuplicate, unmark#PartyNotDuplicate) that find#PartyDuplicates, find#PartyHasDuplicates, the scan and
// merge#Parties honour; deleting a contact (delete#Contact, delete#Contacts: removed when nothing refers to it, else
// disabled); and match#Contact's plain matched name. Personal contacts (Party.privateOwnerUserId) stay their owner's on
// every one of these paths. New spec, no Groovy original.
const effectiveTime = Date.now()
const dayMillis = 86400000
const minute = 60000
// each step at its own minute, so date-keyed rows (book members, contact mechanisms) do not collide
const at = (minutes) => ec.user.setEffectiveTime(effectiveTime + minutes * minute)
const PARTY = "mantle.party.Party"
let erinUserId, erinPartyId
let wrexlowOrgId, odessaId, bramId, inesId, erinWrexlowId, erinMarloweId, quillOrgId, piaId
let zephA, zephB, zephC, zephD, zoraE, erinZephF, orgWidgetsInc, orgWidgetsLlc, orgGadgets
let halcyon1, halcyon2, halcyon3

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

function errorOf(name, params) {
    try { call(name, params) } catch (e) { ec.message.clearErrors(); return String(e.message) }
    return null
}
// run as the spec's user (authz stays disabled, so only the services' own conditions apply)
function as(username, run) {
    login(username, "Lantern-quartz-41!")
    try { return run() } finally { login("john.doe") }
}
const find = (params) => call("mantle.party.PartyServices.find#Party", Object.assign({ pageSize: 50 }, params))
const ids = (params) => find(params).partyIdList.slice().sort()
const sorted = (list) => list.slice().sort()
const person = (firstName, lastName, extra) => call("mantle.party.PartyServices.create#Person", Object.assign({ firstName, lastName }, extra || {})).partyId
const nameMatches = (params) => call("mantle.party.DuplicateServices.find#PartyNameMatches", params).matchList
const duplicatesOf = (partyId) => call("mantle.party.DuplicateServices.find#PartyDuplicates", { partyId }).matchingInfoByPartyId
const partyOf = (partyId) => ec.entity.find(PARTY).condition("partyId", partyId).one()
const countOf = (entityName, fields) => ec.entity.find(entityName).condition(fields).count()
const currentCount = (entityName, fields) => ec.entity.find(entityName).condition(fields)
        .condition(ec.entity.conditionFactory.makeConditionDate("fromDate", "thruDate", null)).count()

feature("a user without the contact admin permission, and directory parties with names, emails, phones and an organization", {
    when() {
        erinPartyId = person("Erin", "Contacter")
        erinUserId = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId: erinPartyId, emailAddress: "ctc.erin@example.com",
                username: "ctc.erin", newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" }).userId
        wrexlowOrgId = call("mantle.party.PartyServices.create#Organization", { organizationName: "Wrexlow Instruments", roleTypeId: "Customer" }).partyId
        odessaId = person("Odessa", "Wrexlow", { roleTypeId: "Customer" })
        call("mantle.party.ContactServices.create#EmailAddress", { partyId: odessaId, emailAddress: "odessa@wrexlow-mail.example", contactMechPurposeId: "EmailPrimary" })
        call("mantle.party.ContactServices.create#TelecomNumber", { partyId: odessaId, countryCode: "1", areaCode: "417", contactNumber: "863-2951",
                contactMechPurposeId: "PhonePrimary" })
        // Bram is a contact of Wrexlow Instruments; Ines has a number without area or country code, and no role
        bramId = person("Bram", "Halvorsen", { roleTypeId: "Supplier" })
        call("create#mantle.party.PartyRelationship", { relationshipTypeEnumId: "PrtContact", fromPartyId: bramId, toPartyId: wrexlowOrgId,
                fromDate: effectiveTime - dayMillis, relationshipName: "Buyer" })
        inesId = person("Ines", "Marlowe")
        call("mantle.party.ContactServices.create#TelecomNumber", { partyId: inesId, contactNumber: "4178632978", contactMechPurposeId: "PhoneMobile" })
        const ctcAdmin = { john: ec.user.hasPermission("CONTACT_ADMIN"), erin: as("ctc.erin", () => ec.user.hasPermission("CONTACT_ADMIN")) }
        return { ctcAdmin }
    },
    then({ ctcAdmin }) {
        erinUserId != null
        ctcAdmin == { john: true, erin: false }
    },
})

feature("Erin's personal contacts: one with Odessa's email and phone, one with no role, and a person of a personal organization linked to the directory", {
    when() {
        at(1)
        as("ctc.erin", () => {
            erinWrexlowId = call("mantle.party.ContactBookServices.create#PersonalContact", { firstName: "Wren", lastName: "Wrexlow",
                    emailAddress: "odessa@wrexlow-mail.example", countryCode: "1", areaCode: "417", contactNumber: "863-2951" }).partyId
            erinMarloweId = call("mantle.party.ContactBookServices.create#PersonalContact", { firstName: "Tobin", lastName: "Marlowe" }).partyId
            // a person of an organization Erin's contact data made (personal, as the person was), then the person shared
            piaId = call("mantle.party.ContactBookServices.store#ContactParty", { contact: { firstName: "Pia", lastName: "Linden",
                    organizationName: "Quillfeather Labs", jobTitle: "Founder" }, privateOwnerUserId: erinUserId }).partyId
            call("mantle.party.ContactBookServices.link#PersonalContactToDirectory", { partyId: piaId, roleTypeId: "Customer" })
        })
        quillOrgId = ec.entity.find("mantle.party.PartyRelationship").condition("fromPartyId", piaId).one().toPartyId
        return { pia: partyOf(piaId), quill: partyOf(quillOrgId) }
    },
    then({ pia, quill }) {
        pia.privateOwnerUserId == null
        quill.privateOwnerUserId == erinUserId
    },
})

feature("anyField finds by name in either order, by email, and the people of an organization, with an exact count across the page", {
    when() {
        return {
            byWord: ids({ anyField: "Wrexlow" }),
            page: find({ anyField: "Wrexlow", pageSize: 2 }),
            fullName: ids({ anyField: "Odessa Wrexlow" }),
            reversed: ids({ anyField: "Wrexlow, Odessa" }),
            email: ids({ anyField: "odessa@wrexlow" }),
            emailContains: ids({ anyField: "wrexlow-mail.example", leadingWildcard: true }),
            organization: ids({ anyField: "Wrexlow Instruments" }),
            narrowed: ids({ anyField: "Wrexlow", partyTypeEnumId: "PtyPerson" }),
            combined: ids({ combinedName: "Wrexlow" }),
            erin: as("ctc.erin", () => ids({ anyField: "Wrexlow" })),
            erinEmail: as("ctc.erin", () => ids({ anyField: "odessa@wrexlow" })),
        }
    },
    then({ byWord, page, fullName, reversed, email, emailContains, organization, narrowed, combined, erin, erinEmail }) {
        byWord == sorted([wrexlowOrgId, odessaId, bramId])
        page.partyIdList.length == 2
        page.partyIdListCount == 3
        page.partyIdListPageMaxIndex == 1
        fullName == [odessaId]
        reversed == [odessaId]
        email == [odessaId]
        emailContains == [odessaId]
        organization == sorted([wrexlowOrgId, bramId])
        narrowed == sorted([odessaId, bramId])
        // the existing parameters are as they were
        combined == sorted([wrexlowOrgId, odessaId])
        // Erin's personal contact is hers alone
        erin == sorted([wrexlowOrgId, odessaId, bramId, erinWrexlowId])
        erinEmail == sorted([odessaId, erinWrexlowId])
    },
})

feature("anyField finds a phone by its digits whatever the formatting, with or without a country code, and only the user's own personal contact", {
    when() {
        return {
            international: ids({ anyField: "+1 (417) 863-2951" }),
            dotted: ids({ anyField: "417.863.2951" }),
            local: ids({ anyField: "8632951" }),
            partial: ids({ anyField: "863-29" }),
            inesWithCountry: ids({ anyField: "+1 417 863 2978" }),
            inesPlain: ids({ anyField: "(417) 863-2978" }),
            other: ids({ anyField: "417 863 2999" }),
            erin: as("ctc.erin", () => ids({ anyField: "417-863-2951" })),
            count: find({ anyField: "863-29" }).partyIdListCount,
        }
    },
    then({ international, dotted, local, partial, inesWithCountry, inesPlain, other, erin, count }) {
        international == [odessaId]
        dotted == [odessaId]
        local == [odessaId]
        partial == sorted([odessaId, inesId])
        count == 2
        inesWithCountry == [inesId]
        inesPlain == [inesId]
        other.length == 0
        erin == sorted([odessaId, erinWrexlowId])
    },
})

feature("hasRole leaves out directory parties with no role, keeps the user's personal contacts unless excluded; an organization's people only when the user may see it", {
    when() {
        return {
            all: ids({ anyField: "Marlowe" }),
            withRole: ids({ anyField: "Marlowe", hasRole: true }),
            erinAll: as("ctc.erin", () => ids({ anyField: "Marlowe" })),
            erinWithRole: as("ctc.erin", () => ids({ anyField: "Marlowe", hasRole: true })),
            erinDirectoryWithRole: as("ctc.erin", () => ids({ anyField: "Marlowe", hasRole: true, personalContacts: "exclude" })),
            roleCount: find({ anyField: "Wrexlow", hasRole: true }).partyIdListCount,
            // Pia is in the directory now, her organization is still Erin's personal one
            quill: ids({ anyField: "Quillfeather" }),
            erinQuill: as("ctc.erin", () => ids({ anyField: "Quillfeather" })),
            linden: ids({ anyField: "Linden" }),
        }
    },
    then({ all, withRole, erinAll, erinWithRole, erinDirectoryWithRole, roleCount, quill, erinQuill, linden }) {
        all == [inesId]
        withRole.length == 0
        erinAll == sorted([inesId, erinMarloweId])
        erinWithRole == [erinMarloweId]
        erinDirectoryWithRole.length == 0
        roleCount == 3
        quill.length == 0
        erinQuill == sorted([quillOrgId, piaId])
        linden == [piaId]
    },
})

feature("similar names: a person by last name and first name, initial or start, an organization without its legal suffix; never a personal contact", {
    when() {
        at(2)
        zephA = person("Zephyrine", "Quorvane", { roleTypeId: "Customer" })
        zephB = person("Zephyrine", "Quorvaine")
        zephC = person("Z.", "Quorvane")
        zephD = person("Zeph", "QUORVANE")
        zoraE = person("Zora", "Quorvane")
        erinZephF = as("ctc.erin", () => call("mantle.party.ContactBookServices.create#PersonalContact", { firstName: "Zephyrine", lastName: "Quorvane" }).partyId)
        orgWidgetsInc = call("mantle.party.PartyServices.create#Organization", { organizationName: "Quorvane Widgets Inc." }).partyId
        orgWidgetsLlc = call("mantle.party.PartyServices.create#Organization", { organizationName: "The Quorvane Widgets, LLC" }).partyId
        orgGadgets = call("mantle.party.PartyServices.create#Organization", { organizationName: "Quorvane Gadgets" }).partyId
        const ofA = nameMatches({ partyId: zephA })
        const byNames = nameMatches({ firstName: "Zephyrine", lastName: "Quorvane" })
        return {
            ofA, byNames,
            ofE: nameMatches({ partyId: zoraE }).map((match) => match.partyId),
            ofInc: nameMatches({ partyId: orgWidgetsInc }),
            byOrgName: nameMatches({ organizationName: "quorvane widgets" }).map((match) => match.partyId),
            strict: nameMatches({ partyId: zephA, minScore: 98 }).map((match) => match.partyId),
            personal: as("ctc.erin", () => nameMatches({ partyId: erinZephF })),
            dups: duplicatesOf(zephA),
            has: call("mantle.party.DuplicateServices.find#PartyHasDuplicates", { partyId: zephD }).hasDuplicates,
            gadgetsHas: call("mantle.party.DuplicateServices.find#PartyHasDuplicates", { partyId: orgGadgets }).hasDuplicates,
        }
    },
    then({ ofA, byNames, ofE, ofInc, byOrgName, strict, personal, dups, has, gadgetsHas }) {
        sorted(ofA.map((match) => match.partyId)) == sorted([zephB, zephC, zephD])
        // the start of the first name and an initial each count 0.9 with the same last name
        ofA.find((match) => match.partyId === zephC).score == 96
        ofA.find((match) => match.partyId === zephD).score == 96
        ofA.find((match) => match.partyId === zephB).score == 99
        ofA.find((match) => match.partyId === zephB).name == "Zephyrine Quorvaine"
        ofA[0].partyId == zephB
        // without a party: by names, and Erin's personal contact is never one
        sorted(byNames.map((match) => match.partyId)) == sorted([zephA, zephB, zephC, zephD])
        byNames.find((match) => match.partyId === zephA).score == 100
        // Zora matches only the initial
        ofE == [zephC]
        ofInc.map((match) => `${match.partyId}:${match.score}`) == [`${orgWidgetsLlc}:100`]
        sorted(byOrgName) == sorted([orgWidgetsInc, orgWidgetsLlc])
        strict == [zephB]
        personal.length == 0
        dups[zephB].map((info) => info.matchType) == ["name"]
        dups[zephB][0].nameScore == 99
        !Object.keys(dups).includes(erinZephF)
        !Object.keys(dups).includes(zoraE)
        has == true
        gadgetsHas == false
    },
})

feature("not a duplicate: one row for the pair either way round, left out of the duplicates, the flags and the scan", {
    when() {
        at(3)
        halcyon1 = person("Halcyon", "Brightwater", { roleTypeId: "Customer" })
        halcyon2 = person("Halcyon", "Brightwater", { roleTypeId: "Customer" })
        for (const partyId of [halcyon1, halcyon2])
            call("mantle.party.ContactServices.create#EmailAddress", { partyId, emailAddress: "halcyon@brightwater.example", contactMechPurposeId: "EmailPrimary" })
        const before = duplicatesOf(halcyon1)
        call("mantle.party.DuplicateServices.mark#PartyNotDuplicate", { partyId: halcyon2, otherPartyId: halcyon1, comments: "Twins" })
        const [lowId, highId] = halcyon1 < halcyon2 ? [halcyon1, halcyon2] : [halcyon2, halcyon1]
        const row = ec.entity.find("mantle.party.PartyNotDuplicate").condition({ partyId: lowId, otherPartyId: highId }).one()
        const rows = countOf("mantle.party.PartyNotDuplicate", { partyId: highId })
        const after = duplicatesOf(halcyon1)
        const has = call("mantle.party.DuplicateServices.find#PartyHasDuplicates", { partyId: halcyon2 }).hasDuplicates
        const names = nameMatches({ partyId: halcyon1 }).map((match) => match.partyId)
        const flags = [partyOf(halcyon1).hasDuplicates, partyOf(halcyon2).hasDuplicates]
        const listed = call("mantle.party.DuplicateServices.get#PartyNotDuplicates", { partyId: halcyon2 })
        // the scan of the parties not checked in the last day leaves the pair out too
        for (const partyId of [halcyon1, halcyon2]) call("update#mantle.party.Party", { partyId, hasDuplicates: "N", lastDupCheckDate: effectiveTime - 2 * dayMillis })
        call("mantle.party.DuplicateServices.check#AllPartyDuplicates", {})
        const scanned = [partyOf(halcyon1), partyOf(halcyon2)].map((party) => `${party.hasDuplicates}:${party.lastDupCheckDate > effectiveTime - dayMillis}`)
        // again: the same row, decided anew
        call("mantle.party.DuplicateServices.mark#PartyNotDuplicate", { partyId: halcyon1, otherPartyId: halcyon2 })
        return { before, row, rows, after, has, names, flags, listed, scanned, total: countOf("mantle.party.PartyNotDuplicate", { partyId: lowId, otherPartyId: highId }) }
    },
    then({ before, row, rows, after, has, names, flags, listed, scanned, total }) {
        before[halcyon2].map((info) => info.matchType).sort() == ["email", "name"]
        row.decidedByUserId == "EX_JOHN_DOE"
        row.comments == "Twins"
        rows == 0
        !Object.keys(after).includes(halcyon2)
        has == false
        !names.includes(halcyon2)
        flags == ["N", "N"]
        listed.otherPartyIdList == [halcyon1]
        listed.notDuplicateList[0].comments == "Twins"
        scanned == ["N:true", "N:true"]
        total == 1
    },
})

feature("not a duplicate: never another user's personal contact, nor one party with itself; unmarked it is a duplicate again; a merge carries the decision", {
    when() {
        at(4)
        const personal = errorOf("mantle.party.DuplicateServices.mark#PartyNotDuplicate", { partyId: halcyon1, otherPartyId: erinWrexlowId })
        const same = errorOf("mantle.party.DuplicateServices.mark#PartyNotDuplicate", { partyId: halcyon1, otherPartyId: halcyon1 })
        const unmarked = call("mantle.party.DuplicateServices.unmark#PartyNotDuplicate", { partyId: halcyon1, otherPartyId: halcyon2 }).removed
        const again = Object.keys(duplicatesOf(halcyon1)).includes(halcyon2)
        const flag = partyOf(halcyon2).hasDuplicates
        // a third Halcyon, not a duplicate of the first, merged into the second: the first and second are not duplicates now
        halcyon3 = person("Halcyon", "Brightwater")
        call("mantle.party.DuplicateServices.mark#PartyNotDuplicate", { partyId: halcyon3, otherPartyId: halcyon1 })
        call("mantle.party.DuplicateServices.merge#Parties", { toPartyId: halcyon2, fromPartyId: halcyon3 })
        const carried = call("mantle.party.DuplicateServices.get#PartyNotDuplicates", { partyId: halcyon1 }).otherPartyIdList
        const merged = duplicatesOf(halcyon1)
        return { personal, same, unmarked, again, flag, carried, merged,
            leftOn3: call("mantle.party.DuplicateServices.get#PartyNotDuplicates", { partyId: halcyon3 }).otherPartyIdList }
    },
    then({ personal, same, unmarked, again, flag, carried, merged, leftOn3 }) {
        personal.includes(`Party ${erinWrexlowId} not found`)
        same.includes("two different parties")
        unmarked == true
        again == true
        flag == "Y"
        carried == [halcyon2]
        !Object.keys(merged).includes(halcyon2)
        !Object.keys(merged).includes(halcyon3)
        leftOn3.length == 0
    },
})

feature("not a duplicate is a contact administrator's decision (or a Sales merger's of the pair): Erin, neither, may not mark a pair nor undo one, and nothing changes", {
    when() {
        const fresh = person("Halcyon", "Quillfeather")
        const [lowId, highId] = halcyon1 < halcyon2 ? [halcyon1, halcyon2] : [halcyon2, halcyon1]
        const erin = as("ctc.erin", () => ({
            mark: errorOf("mantle.party.DuplicateServices.mark#PartyNotDuplicate", { partyId: halcyon1, otherPartyId: fresh, comments: "Not mine to say" }),
            unmark: errorOf("mantle.party.DuplicateServices.unmark#PartyNotDuplicate", { partyId: halcyon1, otherPartyId: halcyon2 }),
            allowed: call("mantle.party.DuplicateServices.check#PartyMerge", { toPartyId: halcyon1, fromPartyId: fresh }).notDuplicateAllowed,
        }))
        const john = call("mantle.party.DuplicateServices.check#PartyMerge", { toPartyId: halcyon1, fromPartyId: fresh }).notDuplicateAllowed
        return { erin, john, kept: countOf("mantle.party.PartyNotDuplicate", { partyId: lowId, otherPartyId: highId }),
            fresh: countOf("mantle.party.PartyNotDuplicate", { partyId: fresh }) + countOf("mantle.party.PartyNotDuplicate", { otherPartyId: fresh }) }
    },
    then({ erin, john, kept, fresh }) {
        erin.mark.includes("PERMISSION_DENIED")
        erin.unmark.includes("PERMISSION_DENIED")
        erin.allowed == false
        john == true
        kept == 1
        fresh == 0
    },
})

feature("not a duplicate by a Sales manager: of two accounts of their organization they mark the pair and undo it (authorization disabled, as this spec runs); another organization's Sales manager is refused both", {
    when() {
        const orgA = "CTC_SALES_ORG_A", orgB = "CTC_SALES_ORG_B"
        for (const [partyId, organizationName] of [[orgA, "Contacts Sales A"], [orgB, "Contacts Sales B"]]) {
            call("create#mantle.party.Party", { partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: partyId })
            call("create#mantle.party.Organization", { partyId, organizationName })
            call("create#mantle.party.PartyRole", { partyId, roleTypeId: "OrgInternal" })
        }
        // a Sales manager (SALES_ACCOUNT_EDIT with SALES_TEAM_MANAGE), agent of the organization
        const manager = (username, organizationPartyId) => {
            const partyId = person("Sales", username)
            const userId = call("mantle.party.PartyServices.create#PartyUserAccount", { partyId, emailAddress: username + "@example.com",
                    username, newPassword: "Lantern-quartz-41!", newPasswordVerify: "Lantern-quartz-41!" }).userId
            call("create#mantle.party.PartyRelationship", { relationshipTypeEnumId: "PrtAgent", fromPartyId: partyId, toPartyId: organizationPartyId,
                    toRoleTypeId: "OrgInternal", fromDate: 0 })
            const userGroupId = username.toUpperCase().replace(/\./g, "_")
            call("create#moqui.security.UserGroup", { userGroupId, description: "Contacts spec " + username })
            for (const userPermissionId of ["SALES_VIEW", "SALES_TEAM_VIEW", "SALES_ACCOUNT_EDIT", "SALES_TEAM_MANAGE"])
                call("create#moqui.security.UserGroupPermission", { userGroupId, userPermissionId, fromDate: 0 })
            call("create#moqui.security.UserGroupMember", { userGroupId, userId, fromDate: 0 })
            return userId
        }
        const managerA = manager("ctc.sales.a", orgA)
        manager("ctc.sales.b", orgB)
        // two accounts of the first organization
        const accountOf = (partyId, organizationName) => {
            call("create#mantle.party.Party", { partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: orgA })
            call("create#mantle.party.Organization", { partyId, organizationName })
            for (const roleTypeId of ["Account", "Customer"]) call("create#mantle.party.PartyRole", { partyId, roleTypeId })
            return partyId
        }
        const keep = accountOf("CTC_SALES_ACC_1", "Brightmere Holdings")
        const other = accountOf("CTC_SALES_ACC_2", "Brightmere Holdings Inc")
        // their tax ids and classes differ, so a merge would be refused: a sign that they are not duplicates, not a bar to saying so
        for (const [partyId, partyTaxId, partyClassificationId] of [[keep, "11-1", "CustConsumer"], [other, "22-2", "CustDistributor"]]) {
            call("create#mantle.other.tax.TaxAuthorityParty", { partyId, taxAuthorityId: "UsaIrs", partyTaxId, fromDate: 0 })
            call("create#mantle.party.PartyClassificationAppl", { partyId, partyClassificationId, fromDate: 0 })
        }
        const pair = { partyId: keep, otherPartyId: other }
        const decided = () => ec.entity.find("mantle.party.PartyNotDuplicate").condition({ partyId: keep, otherPartyId: other }).useCache(false).one()
        const checkOf = () => call("mantle.party.DuplicateServices.check#PartyMerge", { toPartyId: keep, fromPartyId: other })
        const b = { allowed: as("ctc.sales.b", () => checkOf().notDuplicateAllowed) }
        const a = as("ctc.sales.a", () => {
            const checked = checkOf()
            return { allowed: checked.notDuplicateAllowed, mergeable: checked.allowed, mark: errorOf("mantle.party.DuplicateServices.mark#PartyNotDuplicate",
                    Object.assign({ comments: "Two companies of one family" }, pair)) }
        })
        const marked = decided()
        // the other organization's manager may not undo it, nor decide it anew
        b.unmark = as("ctc.sales.b", () => errorOf("mantle.party.DuplicateServices.unmark#PartyNotDuplicate", pair))
        b.mark = as("ctc.sales.b", () => errorOf("mantle.party.DuplicateServices.mark#PartyNotDuplicate", Object.assign({ comments: "Mine now" }, pair)))
        const kept = decided()
        a.unmark = as("ctc.sales.a", () => errorOf("mantle.party.DuplicateServices.unmark#PartyNotDuplicate", pair))
        return { managerA, a, b, marked, kept, after: decided() }
    },
    then({ managerA, a, b, marked, kept, after }) {
        a.allowed == true
        a.mergeable == false
        a.mark == null
        marked.decidedByUserId == managerA
        marked.comments == "Two companies of one family"
        b.allowed == false
        b.unmark.includes("PERMISSION_DENIED")
        b.mark.includes("PERMISSION_DENIED")
        kept.decidedByUserId == managerA
        kept.comments == "Two companies of one family"
        a.unmark == null
        after == null
    },
})

feature("delete#Contact: Erin removes her personal contact with nothing referring to it, and one with a message is disabled and leaves her book", {
    when() {
        at(5)
        return as("ctc.erin", () => {
            const plain = call("mantle.party.ContactBookServices.create#PersonalContact", { firstName: "Gone", lastName: "Soonest",
                    emailAddress: "gone.soonest@example.com", contactNumber: "555-7301" })
            const messaged = call("mantle.party.ContactBookServices.create#PersonalContact", { firstName: "Kept", lastName: "Writer" })
            call("create#mantle.party.communication.CommunicationEvent", { communicationEventTypeId: "Message", statusId: "CeSent",
                    fromPartyId: erinPartyId, toPartyId: messaged.partyId, subject: "Hello", entryDate: ec.user.nowTimestamp })
            // an identity document, which human resources reads, goes with the contact too
            const was = ec.artifactExecution.disableAuthz()
            try {
                call("create#mantle.party.PartyContent", { partyId: plain.partyId, partyContentTypeEnumId: "PcntIdentityDocument" })
            } finally {
                if (!was) ec.artifactExecution.enableAuthz()
            }
            at(6)
            const removed = call("mantle.party.ContactBookServices.delete#Contact", { partyId: plain.partyId })
            const disabled = call("mantle.party.ContactBookServices.delete#Contact", { partyId: messaged.partyId })
            return {
                plainId: plain.partyId, messagedId: messaged.partyId, removed, disabled,
                plainLeft: [PARTY, "mantle.party.Person", "mantle.party.contact.PartyContactMech", "mantle.party.contact.ContactBookParty",
                        "mantle.party.PartyContent"].map((entityName) => countOf(entityName, { partyId: plain.partyId })),
                messagedParty: partyOf(messaged.partyId),
                messagedInBook: currentCount("mantle.party.contact.ContactBookParty", { partyId: messaged.partyId }),
                messagedRows: countOf("mantle.party.contact.ContactBookParty", { partyId: messaged.partyId }),
            }
        })
    },
    then({ removed, disabled, plainLeft, messagedParty, messagedInBook, messagedRows }) {
        removed.removed == true
        removed.disabled == false
        plainLeft == [0, 0, 0, 0, 0]
        disabled.removed == false
        disabled.disabled == true
        disabled.referencedByList == ["mantle.party.communication.CommunicationEvent.toPartyId"]
        messagedParty.disabled == "Y"
        messagedInBook == 0
        messagedRows == 1
    },
})

// the dated switches and the payment term lines name their organization (R42): a party they name is kept, as any reference is
feature("delete#Contact: a party a dated switch or payment term line names is disabled, not removed", {
    when() {
        at(7)
        return as("ctc.erin", () => {
            const named = call("mantle.party.ContactBookServices.create#PersonalContact", { firstName: "Policy", lastName: "Named" })
            const was = ec.artifactExecution.disableAuthz()
            try {
                call("create#mantle.ledger.config.DocumentPolicy", { organizationPartyId: named.partyId, fromDate: 0,
                        documentFooter: "Spec footer", changeReason: "Spec reference" })
            } finally {
                if (!was) ec.artifactExecution.enableAuthz()
            }
            return call("mantle.party.ContactBookServices.delete#Contact", { partyId: named.partyId })
        })
    },
    then(out) {
        out.removed == false && out.disabled == true
        out.referencedByList == ["mantle.ledger.config.DocumentPolicy.organizationPartyId"]
    },
})

// a delivery names its recipient with no foreign key, as it commits apart from its caller, so the delete looks for it itself
feature("delete#Contact: a party a message was sent to is disabled, not removed", {
    when() {
        at(7)
        return as("ctc.erin", () => {
            const written = call("mantle.party.ContactBookServices.create#PersonalContact", { firstName: "Written", lastName: "To" })
            const was = ec.artifactExecution.disableAuthz()
            try {
                call("create#mantle.party.MessageDelivery", { eventKey: "CtcSpec:1", recipientPartyId: written.partyId, templateKey: "CTC_SPEC",
                        channelEnumId: "MdcEmail", toAddress: "written.to@example.com", statusId: "MdsSent" })
            } finally {
                if (!was) ec.artifactExecution.enableAuthz()
            }
            return call("mantle.party.ContactBookServices.delete#Contact", { partyId: written.partyId })
        })
    },
    then(out) {
        out.removed == false && out.disabled == true
        out.referencedByList == ["mantle.party.MessageDelivery.recipientPartyId"]
    },
})

feature("delete#Contact: a directory party needs the contact admin permission, never a user's or an internal organization", {
    when() {
        at(7)
        const loner = person("Lonely", "Deletable", { roleTypeId: "Customer" })
        call("mantle.party.ContactServices.create#EmailAddress", { partyId: loner, emailAddress: "lonely.deletable@example.com", contactMechPurposeId: "EmailPrimary" })
        call("mantle.party.DuplicateServices.mark#PartyNotDuplicate", { partyId: loner, otherPartyId: odessaId })
        const target = call("mantle.party.PartyServices.create#Organization", { organizationName: "Deletable Target", roleTypeId: "Customer" }).partyId
        const pointer = person("Pointer", "Deletable")
        call("create#mantle.party.PartyRelationship", { relationshipTypeEnumId: "PrtContact", fromPartyId: pointer, toPartyId: target, fromDate: ec.user.nowTimestamp })
        const erinTries = as("ctc.erin", () => errorOf("mantle.party.ContactBookServices.delete#Contact", { partyId: loner }))
        const user = errorOf("mantle.party.ContactBookServices.delete#Contact", { partyId: erinPartyId })
        const internal = errorOf("mantle.party.ContactBookServices.delete#Contact", { partyId: "ORG_ZIZI_RETAIL" })
        const removed = call("mantle.party.ContactBookServices.delete#Contact", { partyId: loner })
        const kept = call("mantle.party.ContactBookServices.delete#Contact", { partyId: target })
        return { loner, erinTries, user, internal, removed, kept,
            lonerLeft: [PARTY, "mantle.party.PartyRole", "mantle.party.contact.PartyContactMech"].map((entityName) => countOf(entityName, { partyId: loner })),
            notDupLeft: countOf("mantle.party.PartyNotDuplicate", { partyId: loner }) + countOf("mantle.party.PartyNotDuplicate", { otherPartyId: loner }),
            target: partyOf(target), targetRoles: countOf("mantle.party.PartyRole", { partyId: target }), erinMarlowe: partyOf(erinMarloweId) }
    },
    then({ erinTries, user, internal, removed, kept, lonerLeft, notDupLeft, target, targetRoles, erinMarlowe }) {
        erinTries.includes("You may not delete contact")
        erinMarlowe.disabled == "N"
        user.includes("has a user account")
        internal.includes("internal organization")
        removed.removed == true
        lonerLeft == [0, 0, 0]
        notDupLeft == 0
        kept.disabled == true
        kept.referencedByList == ["mantle.party.PartyRelationship.toPartyId"]
        target.disabled == "Y"
        targetRoles == 1
    },
})

feature("delete#Contacts: each contact on its own, a failure named and the rest deleted", {
    when() {
        at(8)
        const free = person("Free", "Bulkdelete")
        const held = person("Held", "Bulkdelete")
        call("create#mantle.party.PartyRelationship", { relationshipTypeEnumId: "PrtContact", fromPartyId: free, toPartyId: held, fromDate: ec.user.nowTimestamp })
        // held is referred to by free's relationship, so it is disabled; that relationship is free's own row, so free is removed
        const out = call("mantle.party.ContactBookServices.delete#Contacts", { partyIdList: [held, erinMarloweId, free, free] })
        return { free, held, out, heldParty: partyOf(held), freeParty: partyOf(free) }
    },
    then({ free, held, out, heldParty, freeParty }) {
        out.disabledPartyIdList == [held]
        out.removedPartyIdList == [free]
        out.removedCount == 1
        out.disabledCount == 1
        out.failedPartyIdList == [erinMarloweId]
        out.failureList[0].error.includes("not found")
        heldParty.disabled == "Y"
        freeParty == null
    },
})

feature("match#Contact gives the matched party's plain name and its id apart, and the import preview shows them", {
    when() {
        const match = call("mantle.party.ContactImportServices.match#Contact", { contact: { emails: [{ emailAddress: "ODESSA@wrexlow-mail.example" }] } })
        const preview = call("mantle.party.ContactImportServices.preview#Contacts", { fileText: "Full Name,E-mail\nOdessa Wrexlow,odessa@wrexlow-mail.example\n" })
        return { match, row: preview.rowList[0] }
    },
    then({ match, row }) {
        match.matchedPartyId == odessaId
        match.matchedPseudoId == partyOf(odessaId).pseudoId
        match.matchedName == "Odessa Wrexlow"
        match.matchReason == "email"
        row.matchedPartyId == odessaId
        row.matchedName == "Odessa Wrexlow"
        row.matchedPseudoId == match.matchedPseudoId
    },
})

feature("the duplicate scan, run as the job runs it (no user), checks a party flagged Y again and clears the flag when its duplicate is gone", {
    when() {
        at(9)
        const vesper1 = person("Vesper", "Quorrindale", { roleTypeId: "Customer" })
        const vesper2 = person("Vesper", "Quorrindale", { roleTypeId: "Customer" })
        for (const partyId of [vesper1, vesper2])
            call("mantle.party.ContactServices.create#EmailAddress", { partyId, emailAddress: "vesper@quorrindale.example", contactMechPurposeId: "EmailPrimary" })
        duplicatesOf(vesper1)
        const flagged = partyOf(vesper1).hasDuplicates
        // the duplicate is gone (disabled, as a merge or delete leaves it); the flag stays Y, last checked two days ago
        call("update#mantle.party.Party", { partyId: vesper2, disabled: "Y" })
        call("update#mantle.party.Party", { partyId: vesper1, hasDuplicates: "Y", lastDupCheckDate: effectiveTime - 2 * dayMillis })
        // as the job runs: no user, artifact authorization on (the scan's checks run async, find#PartyDuplicates calling the
        // read-only find#PartyDuplicateMatches, anonymous-view)
        ec.user.logoutUser()
        const userDuringScan = ec.user.userId ?? null
        ec.artifactExecution.enableAuthz()
        try {
            call("mantle.party.DuplicateServices.check#AllPartyDuplicates", {})
        } finally {
            ec.artifactExecution.disableAuthz()
            login("john.doe")
        }
        const scanned = partyOf(vesper1)
        return { flagged, userDuringScan, has: scanned.hasDuplicates, rechecked: scanned.lastDupCheckDate > effectiveTime - dayMillis }
    },
    then({ flagged, userDuringScan, has, rechecked }) {
        flagged == "Y"
        userDuringScan == null
        has == "N"
        rechecked == true
    },
})
