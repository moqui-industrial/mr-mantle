/*
 * This software is in the public domain under CC0 1.0 Universal plus a 
 * Grant of Patent License.
 * 
 * To the extent possible under law, the author(s) have dedicated all
 * copyright and related and neighboring rights to this software to the
 * public domain worldwide. This software is distributed without any
 * warranty.
 * 
 * You should have received a copy of the CC0 Public Domain Dedication
 * along with this software (see the LICENSE.md file). If not, see
 * <http://creativecommons.org/publicdomain/zero/1.0/>.
 */

// NOTE: a find builder is used up by each call, so each call is assigned back to ef
// NOTE: doing a find with a static view-entity because the Entity Facade will only select the fields specified and the
//     join in the associated member-entities
// don't do distinct, SQL quandary with distinct, limited select, and order by with upper needing to be selected; seems to get good results in general without: .distinct(true)
let ef = ec.entity.find("mantle.party.FindPartyView").distinct(true)

ef = ef.selectField("partyId")

const cf = ec.entity.conditionFactory
// the field starts with the value, or has it anywhere with a leadingWildcard, optionally ignoring case
const textIn = (field, value, ignoreCase = true) =>
        cf.makeCondition(field, leadingWildcard ? "contains" : "begins", value, false, ignoreCase)

if (partyId) ef = ef.condition(textIn("partyId", partyId))
if (pseudoId) ef = ef.condition(textIn("pseudoId", pseudoId))
if (partyTypeEnumId) ef = ef.condition("partyTypeEnumId", partyTypeEnumId)
if (disabled) ef = ef.condition("disabled", disabled)
if (customerStatusId) ef = ef.condition("customerStatusId", customerStatusId)
if (hasDuplicates) ef = ef.condition("hasDuplicates", hasDuplicates)
if (roleTypeId) ef = ef.condition("roleTypeId", roleTypeId)
if (username) ef = ef.condition(textIn("username", username))

if (combinedName) {
    // support splitting by just one space for first/last names
    let fnSplit = combinedName
    let lnSplit = combinedName
    if (combinedName.includes(" ")) {
        fnSplit = combinedName.substring(0, combinedName.indexOf(" "))
        lnSplit = combinedName.substring(combinedName.indexOf(" ") + 1)
    }
    const cnCondList = [textIn("organizationName", combinedName), textIn("firstName", fnSplit), textIn("lastName", lnSplit)]
    ef = ef.condition(cf.makeCondition(cnCondList, "or"))
}

if (organizationName) ef = ef.condition(textIn("organizationName", organizationName))
if (firstName) ef = ef.condition(textIn("firstName", firstName))
if (lastName) ef = ef.condition(textIn("lastName", lastName))
if (suffix) ef = ef.condition(textIn("suffix", suffix))

// The address, phone and email criteria. An employee is not found by a private contact the user is not shown
// (PersonPrivacy.js): searchLimits adds the condition, over the same criteria.
const contactPrivacy = ec.resource.script("component://mr-mantle/service/mantle/party/PersonPrivacy.js")
const addContactCriteria = (criteria, purposeField) => {
    if (!criteria.length) return
    const matching = (find) => criteria.reduce((query, criterion) => query.condition(criterion), find)
    ef = matching(ef)
    for (const limit of contactPrivacy.searchLimits(matching, purposeField)) ef = ef.condition(limit)
}
const equal = (field, value) => cf.makeCondition(field, "equals", value)

const postalCriteria = []
if (address1) postalCriteria.push(textIn("address1", address1))
if (address2) postalCriteria.push(textIn("address2", address2))
if (city) postalCriteria.push(textIn("city", city))
if (stateProvinceGeoId) postalCriteria.push(equal("stateProvinceGeoId", stateProvinceGeoId))
if (postalCode) postalCriteria.push(textIn("postalCode", postalCode))
addContactCriteria(postalCriteria, "postalContactMechPurposeId")

const telecomCriteria = []
if (countryCode) telecomCriteria.push(equal("countryCode", countryCode))
if (areaCode) telecomCriteria.push(equal("areaCode", areaCode))
if (contactNumber) telecomCriteria.push(textIn("contactNumber", contactNumber, false))
addContactCriteria(telecomCriteria, "telecomContactMechPurposeId")

if (emailAddress) addContactCriteria([textIn("emailAddress", emailAddress)], "emailContactMechPurposeId")

if (assetSerialNumber) ef = ef.condition(textIn("assetSerialNumber", assetSerialNumber))

// The telecom numbers that hold more of the digits than their last four: the last seven in the contact number (or all, of fewer),
// or as many as are in a shorter one, with the digits before them in its area code or, where it has none, its country code.
// Digits may have separators between them, and a country code before them that the number does not have.
const moreDigitsIn = (digits) => {
    const spaced = (text) => "%" + text.split("").join("%") + "%"
    const most = Math.min(digits.length, 7)
    const branches = [cf.makeCondition("contactNumber", "like", spaced(digits.slice(-most)))]
    for (let count = 4; count < most; count++) {
        const before = digits.slice(0, -count)
        const ends = Array.from(before, (digit, index) => before.slice(index))
        const codeIn = (field) => cf.makeCondition([cf.makeCondition(field, "in", ends), cf.makeCondition(field, "like", spaced(before))], "or")
        const noArea = cf.makeCondition([cf.makeCondition("areaCode", "equals", null), cf.makeCondition("areaCode", "equals", "")], "or")
        branches.push(cf.makeCondition([cf.makeCondition("contactNumber", "like", spaced(digits.slice(-count))),
            cf.makeCondition([codeIn("areaCode"), cf.makeCondition([noArea, codeIn("countryCode")], "and")], "or")], "and"))
    }
    return cf.makeCondition(branches, "or")
}

const userId = ec.user.userId || null

// one text against the names, emails, phones and organizations, as one or-condition so the count stays exact
const anyText = anyField == null ? "" : String(anyField).trim()
if (anyText) {
    const branches = [textIn("organizationName", anyText), textIn("firstName", anyText), textIn("lastName", anyText)]
    // first and last name in either order, split at each space ("Mary Ann Lee": "Mary" + "Ann Lee", "Mary Ann" + "Lee")
    const words = anyText.replace(/,/g, " ").split(/\s+/).filter((word) => word)
    for (let split = 1; split < words.length; split++) {
        const head = words.slice(0, split).join(" ")
        const rest = words.slice(split).join(" ")
        branches.push(cf.makeCondition([textIn("firstName", head), textIn("lastName", rest)], "and"))
        branches.push(cf.makeCondition([textIn("lastName", head), textIn("firstName", rest)], "and"))
    }
    if (!/\s/.test(anyText)) {
        branches.push(cf.makeCondition([textIn("emailAddress", anyText), cf.makeCondition("emailContactMechTypeEnumId", "equals", "CmtEmailAddress"),
            cf.makeConditionDate("emailFromDate", "emailThruDate", null)].concat(contactPrivacy.searchLimits((find) =>
                find.condition(textIn("emailAddress", anyText)).condition("contactMechTypeEnumId", "CmtEmailAddress"),
                "emailContactMechPurposeId")), "and"))
    }
    // the parties found apart and added by id (an organization's people, phones by their digits), up to maxIds each, a
    // limit a text matching that many is past being a search; the finds run under the user's entity filters
    const maxIds = 5000
    const addIds = (branch, idSet) => {
        if (!idSet.size) return
        if (idSet.size >= maxIds) ec.logger.warn(`find#Party anyField ${anyText}: the ${branch} matches stop at ${maxIds}, the count may be short`)
        branches.push(cf.makeCondition("partyId", "in", Array.from(idSet)))
    }
    // the people whose current contact or employee relationship is to an organization of that name the user may see
    const orgIds = Array.from(ec.entity.find("mantle.party.PartyDetail").condition("partyTypeEnumId", "PtyOrganization")
            .condition(textIn("organizationName", anyText)).condition(cf.makeCondition("disabled", "not-equals", "Y", true))
            .condition(cf.makeCondition([cf.makeCondition("privateOwnerUserId", "equals", null),
                cf.makeCondition("privateOwnerUserId", "equals", userId ?? "_NA_")], "or"))
            .selectField("partyId").limit(maxIds).list()).map((org) => org.partyId)
    if (orgIds.length) {
        const memberIds = new Set()
        for (let start = 0; start < orgIds.length && memberIds.size < maxIds; start += 500) {
            for (const rel of ec.entity.find("mantle.party.PartyRelationship").condition(cf.makeCondition("toPartyId", "in", orgIds.slice(start, start + 500)))
                    .condition(cf.makeCondition("relationshipTypeEnumId", "in", ["PrtContact", "PrtEmployee"]))
                    .condition(cf.makeConditionDate("fromDate", "thruDate", null)).selectField("fromPartyId").limit(maxIds).list()) {
                if (memberIds.size < maxIds) memberIds.add(rel.fromPartyId)
            }
        }
        addIds("organization", memberIds)
    }
    // a phone by its digits: the numbers whose last digits are in the contact number, checked digit for digit here
    const digits = anyText.replace(/\D/g, "")
    if (digits.length >= 3 && /^[\d\s()+\-.\/]+$/.test(anyText)) {
        const tail = digits.slice(-4)
        // four digits may have a separator between them ("555-12" against 555-1234), fewer are taken as they are
        const pattern = "%" + (tail.length === 4 ? tail.split("").join("%") : tail) + "%"
        const phoneRows = []
        const numbersLike = condition => Array.from(ec.entity.find("mantle.party.contact.PartyContactMechTelecomNumber")
                .condition(condition).condition(cf.makeConditionDate("fromDate", "thruDate", null))
                .selectField("partyId,contactMechPurposeId,countryCode,areaCode,contactNumber").limit(maxIds).list())
        let numbers = numbersLike(cf.makeCondition("contactNumber", "like", pattern))
        // more of them than are read, and more digits given: those with more of the digits too, so that a whole number is found
        // however many end as it does
        let short = numbers.length >= maxIds
        if (short && digits.length > 4) {
            const closer = numbersLike(moreDigitsIn(digits))
            short = closer.length >= maxIds
            numbers = closer.concat(numbers)
        }
        if (short) ec.logger.warn(`find#Party anyField ${anyText}: only the first ${maxIds} numbers like it are read, the result may be short`)
        for (const tn of numbers) {
            const local = `${tn.areaCode || ""}${tn.contactNumber || ""}`.replace(/\D/g, "")
            const full = `${tn.countryCode || ""}`.replace(/\D/g, "") + local
            // the digits in the number, with or without its country code; or the number with a country code (or an
            // international prefix) before it that it does not have
            const matches = full.includes(digits) || local.includes(digits) ||
                    (local.length >= 7 && digits.length > local.length && digits.length - local.length <= 5 && digits.endsWith(local))
            if (matches) phoneRows.push({partyId: tn.partyId, contactMechPurposeId: tn.contactMechPurposeId})
        }
        const phonePartyIds = new Set()
        for (const row of contactPrivacy.contactPrivacy(phoneRows.map((row) => row.partyId)).shown(phoneRows)) {
            if (phonePartyIds.size < maxIds) phonePartyIds.add(row.partyId)
        }
        addIds("phone", phonePartyIds)
    }
    ef = ef.condition(cf.makeCondition(branches, "or"))
}

// any role; a personal contact has none, so the user's own still come unless personalContacts leaves them out
if (hasRole === true || hasRole === "true" || hasRole === "Y") {
    // the role of an applicant alone puts a person in the directory of who recruits, not of others (withoutApplicants below)
    const withRole = ec.resource.script("component://mr-mantle/service/mantle/Access.js").holds("PEOPLE_RECRUIT_VIEW")
        ? cf.makeCondition("anyRoleTypeId", "is-not-null", null)
        : cf.makeCondition("anyRoleTypeId", "not-equals", "Applicant")
    if (userId && personalContacts !== "exclude") {
        ef = ef.condition(cf.makeCondition([withRole, cf.makeCondition("privateOwnerUserId", "equals", userId)], "or"))
    } else {
        ef = ef.condition(withRole)
    }
}

// a personal contact (privateOwnerUserId) is found only by its owner, whether or not an entity filter applies
if (personalContacts === "only") {
    ef = ef.condition(cf.makeCondition("privateOwnerUserId", "equals", userId ?? "_NA_"))
} else if (personalContacts === "exclude" || !userId) {
    ef = ef.condition(cf.makeCondition("privateOwnerUserId", "equals", null))
} else {
    ef = ef.condition(cf.makeCondition([cf.makeCondition("privateOwnerUserId", "equals", null),
        cf.makeCondition("privateOwnerUserId", "equals", userId)], "or"))
}

if (orderByField) {
    if (orderByField.includes("combinedName")) {
        if (orderByField.includes("-")) ef = ef.orderBy("-organizationName,-firstName,-lastName")
        else ef = ef.orderBy("organizationName,firstName,lastName")
    } else {
        // by the party's own names and codes only: the order by a birth date or a contact would tell of those not shown
        const sorts = ["partyId", "pseudoId", "partyTypeEnumId", "disabled", "hasDuplicates", "roleTypeId", "username",
            "organizationName", "firstName", "middleName", "lastName"]
        for (const field of orderByField.split(",")) {
            if (sorts.includes(field.replace(/[^A-Za-z]/g, ""))) ef = ef.orderBy(field.trim())
        }
    }
}

// a find runs once, so count with a copy made before the limit and offset are set
const countFind = ef.copy()

const pageIndexInt = Math.trunc(Number(pageIndex))
const pageSizeInt = Math.trunc(Number(pageSize))
if (!pageNoLimit) ef = ef.offset(pageIndexInt * pageSizeInt).limit(pageSizeInt)

// a person who is only an applicant is found by who recruits them alone (PartyReach.js), and is not counted for another, nor is
// who is here by a household alone for a find that leaves them out
const partyReach = ec.resource.script("component://mr-mantle/service/mantle/party/PartyReach.js")
const shownOf = withoutHousehold ? partyReach.reached : partyReach.withoutApplicants
const idsOf = find => Array.from(find.list()).map(ev => ev.partyId)
const foundIds = idsOf(ef)
partyIdList = shownOf(foundIds)

if (pageNoLimit || (pageIndexInt === 0 && foundIds.length < pageSizeInt)) partyIdListCount = partyIdList.length
else {
    // of more than one page: less those left out on any of them
    const leftOut = partyReach.mayBeLeftOut(!!withoutHousehold)
    const checkedIds = leftOut ? idsOf(countFind.copy().condition(leftOut)) : []
    partyIdListCount = countFind.count() - (checkedIds.length - shownOf(checkedIds).length)
}
// as the find reports them: page 0 of the default size 20 when there is no limit
partyIdListPageIndex = pageNoLimit ? 0 : pageIndexInt
partyIdListPageSize = pageNoLimit ? 20 : pageSizeInt
partyIdListPageMaxIndex = Math.trunc((partyIdListCount - 1) / partyIdListPageSize) + 0
partyIdListPageRangeLow = partyIdListPageIndex * partyIdListPageSize + 1
partyIdListPageRangeHigh = (partyIdListPageIndex * partyIdListPageSize) + partyIdListPageSize
if (partyIdListPageRangeHigh > partyIdListCount) partyIdListPageRangeHigh = partyIdListCount
