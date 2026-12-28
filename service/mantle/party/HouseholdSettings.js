// A household's own settings, and what each of its people lets the others see of them (mr-home plan/design-core-apps.md §4.2, §4.7;
// HouseholdServices.xml). Its name, picture, address, language, time zone and units are changed with HOUSEHOLD_SETTINGS_MANAGE there; the
// people of the household read them. Its address is the organization's PostalPrimary, and its time zone is Mantle's setting
// OrganizationTimeZone too, which the services that count an organization's days read. CC0 plus patent grant.
const lib = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const access = ec.resource.script("component://mr-mantle/service/mantle/Access.js")
const household = ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const {text, yes: truthy} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
// Once the caller's right is checked, what other services write is the system's work: who runs the server has a household that is not theirs
// to set up, which the filters of their page keep from them
const asSystem = body => ec.artifactExecution.runAsSystem(body)
const {find, one, uncheckedCall, denied} = lib
const PROFILE = "mantle.party.HouseholdProfile"
const MEMBER = "mantle.party.HouseholdMember"
const [VIEW, SETTINGS] = ["HOUSEHOLD_VIEW", "HOUSEHOLD_SETTINGS_MANAGE"]
const ADDRESS = ["address1", "unitNumber", "city", "stateProvinceGeoId", "postalCode", "countryGeoId"]
const PICTURE_BYTES = 5 * 1024 * 1024

const current = (entity, conditions) =>
    find(entity, conditions).conditionDate("fromDate", "thruDate", ec.user.nowTimestamp).useCache(false).orderBy("-fromDate")
// The newest contact of a purpose that is in use, or null
const contactOf = (partyId, contactMechPurposeId) =>
    current("mantle.party.contact.PartyContactMech", {partyId, contactMechPurposeId}).limit(1).list()[0] || null
function addressOf(partyId) {
    const contactMechId = contactOf(partyId, "PostalPrimary")?.contactMechId
    const row = contactMechId ? one("mantle.party.contact.PostalAddress", {contactMechId}) : null
    return row ? lib.pick(row, ADDRESS) : null
}

// Refuses a zone, language or unit system the server does not know; the fields given alone, "" for none
function settingFields(p) {
    const given = name => p[name] !== undefined && p[name] !== null
    const fields = {}
    if (given("timeZone")) {
        const zones = ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js")
        fields.timeZone = text(p.timeZone)
        if (!zones.isZone(fields.timeZone)) denied("TIME_ZONE_REQUIRED", "Choose a time zone")
    }
    if (given("locale")) {
        fields.locale = text(p.locale) || null
        if (fields.locale && !/^[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,8})*$/.test(fields.locale)) denied("LANGUAGE_UNAVAILABLE", "Choose a language")
    }
    if (given("unitSystemEnumId")) {
        fields.unitSystemEnumId = text(p.unitSystemEnumId) || null
        if (fields.unitSystemEnumId && one("moqui.basic.Enumeration", {enumId: fields.unitSystemEnumId})?.enumTypeId !== "HouseholdUnitSystem")
            denied("UNITS_UNAVAILABLE", "Choose metric or US customary")
    }
    return fields
}
// The profile's settings of a household the caller has checked, with the zone where Mantle's services read it. Also as it is made
// (Household.js createHousehold).
function writeSettings(organizationPartyId, p) {
    const fields = settingFields(p)
    if (!Object.keys(fields).length) return
    uncheckedCall("update#" + PROFILE, {organizationPartyId, ...fields})
    if (!fields.timeZone) return
    const setting = {partyId: organizationPartyId, partySettingTypeId: "OrganizationTimeZone", settingValue: fields.timeZone}
    asSystem(() => uncheckedCall("mantle.party.PartyServices.store#PartySetting", setting))
    ec.resource.script("component://mr-mantle/service/mantle/party/TimeZones.js").forget()
}
// The address as given, whole; one given with nothing in it ends the one there is
function writeAddress(partyId, p) {
    const address = Object.fromEntries(ADDRESS.map(name => [name, text(p[name]) || null]))
    const there = ADDRESS.some(name => address[name]) ? null : contactOf(partyId, "PostalPrimary")
    if (there) {
        const {contactMechId, contactMechPurposeId} = there
        asSystem(() => uncheckedCall("mantle.party.ContactServices.delete#PartyContactMech", {partyId, contactMechId, contactMechPurposeId}))
        return
    }
    if (!address.address1 && !address.city) denied("ADDRESS_REQUIRED", "Give the street and the city")
    if (JSON.stringify(address) === JSON.stringify(addressOf(partyId))) return
    const contact = {partyId, ...address, postalContactMechPurposeId: "PostalPrimary", replaceByPurpose: true}
    asSystem(() => uncheckedCall("mantle.party.ContactServices.store#PartyContactInfo", contact))
}
// update#Household: what is given is changed, and the rest stays
function updateHousehold(p) {
    const {organizationPartyId} = household.open(p.organizationPartyId, true)
    requireSettings(organizationPartyId)
    if (p.householdName !== undefined && p.householdName !== null) {
        const organizationName = text(p.householdName)
        if (!organizationName) denied("NAME_REQUIRED", "Name the household")
        uncheckedCall("update#mantle.party.Organization", {partyId: organizationPartyId, organizationName})
    }
    writeSettings(organizationPartyId, p)
    if (ADDRESS.some(name => p[name] !== undefined && p[name] !== null)) writeAddress(organizationPartyId, p)
    return {}
}
// Who organizes it, or who runs the server while nobody was ever in it (Household.js open)
function requireSettings(organizationPartyId) {
    if (!access.serverAdmin() || !household.isNew(organizationPartyId)) household.requireIn(SETTINGS, organizationPartyId)
}

// ===== the picture =====
// store#HouseholdPicture: an image file takes the place of the one before; none takes it away
function storePicture(p) {
    const {organizationPartyId} = household.open(p.organizationPartyId)
    household.requireIn(SETTINGS, organizationPartyId)
    const {contentFile} = p
    const size = Number(contentFile?.size ?? contentFile?.getSize?.() ?? 0)
    let kept = null
    if (contentFile && size > 0) {
        const name = String(contentFile.getName ? contentFile.getName() : contentFile.name || "").replace(/^.*[/\\]/, "")
        const type = String(contentFile.contentType || contentFile.getContentType?.() || "")
        // the file is served by its name's type
        if (!/\.(png|jpe?g|gif|webp)$/i.test(name) || (type && !/^image\/(png|jpe?g|pjpeg|gif|webp)$/i.test(type)))
            denied("IMAGE_REQUIRED", "Choose an image file: PNG, JPEG, GIF or WebP")
        if (size > PICTURE_BYTES) denied("IMAGE_TOO_LARGE", "The picture may be at most 5 MB")
        const picture = {partyContentTypeEnumId: "PcntFaceImage", contentFile, contentDate: ec.user.nowTimestamp, description: name}
        asSystem(() => {
            const out = uncheckedCall("mantle.party.PartyServices.create#PartyContent", {partyId: organizationPartyId, ...picture})
            kept = out.partyContentId
        })
    } else if (!truthy(p.remove)) denied("IMAGE_REQUIRED", "Choose an image file: PNG, JPEG, GIF or WebP")
    asSystem(() =>
        uncheckedCall("mantle.party.ContactDavServices.remove#FaceImages", {partyId: organizationPartyId, keepPartyContentId: kept})
    )
    const pictureLocation = kept ? one("mantle.party.PartyContent", {partyContentId: kept})?.contentLocation || null : null
    uncheckedCall("update#" + PROFILE, {organizationPartyId, pictureLocation})
    return {}
}

// ===== reading =====
// get#Household: for its people who see it, HOUSEHOLD_VIEW
function getHousehold(p) {
    const {id} = household.reading(p.organizationPartyId)
    household.requireIn(VIEW, id)
    const profile = one(PROFILE, {organizationPartyId: id})
    return {
        household: {
            ...lib.pick(profile, ["organizationPartyId", "timeZone", "locale", "unitSystemEnumId"]),
            householdName: lib.partyName(id, {stored: true}),
            hasPicture: !!profile.pictureLocation,
            address: addressOf(id),
            isClosed: !!profile.closedDate,
            canChange: access.hasIn(SETTINGS, id) && !profile.closedDate
        },
        thingList: access.hasIn("HOUSEHOLD_ACCESS_MANAGE", id)
            ? ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdThings.js").stateOf(profile)
            : []
    }
}

// ===== what others see of a person =====
// The birthday, as a month and a day and never the year, and the first email address and phone number. The others of the household read
// what the person lets them; the person reads all of it, with what they let. Mantle's contact services answer the others no more than
// this (PersonPrivacy.js peopleAtHome).
function aboutOf(member, isSelf) {
    const {partyId} = member
    const showsBirthday = member.showsBirthday === "Y"
    const showsContact = member.showsContact === "Y"
    const out = isSelf ? {showsBirthday, showsContact} : {}
    if (isSelf || showsBirthday) {
        const birthDate = one("mantle.party.Person", {partyId})?.birthDate
        out.birthday = birthDate ? ec.l10n.format(birthDate, "MM-dd") : null
    }
    if (isSelf || showsContact) {
        const email = contactOf(partyId, "EmailPrimary")
        const phone = contactOf(partyId, "PhonePrimary") || contactOf(partyId, "PhoneMobile")
        const number = phone ? one("mantle.party.contact.TelecomNumber", {contactMechId: phone.contactMechId}) : null
        out.emailAddress = email ? one("mantle.party.contact.ContactMech", {contactMechId: email.contactMechId})?.infoString || null : null
        out.phoneNumber = number ? [number.countryCode, number.areaCode, number.contactNumber].filter(Boolean).join(" ") : null
    }
    return out
}
// store#MemberSharing: one's own choice, in one household
function storeSharing(p) {
    const {organizationPartyId} = household.open(p.organizationPartyId)
    const {householdMemberId} = household.ownRow(organizationPartyId)
    const fields = {}
    for (const name of ["showsBirthday", "showsContact"]) if (p[name] !== undefined && p[name] !== null) fields[name] = truthy(p[name]) ? "Y" : "N"
    if (Object.keys(fields).length) uncheckedCall("update#" + MEMBER, {householdMemberId, ...fields})
    return {}
}

;({updateHousehold, writeSettings, storePicture, getHousehold, aboutOf, storeSharing})
