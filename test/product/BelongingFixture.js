// A household with places and things, for Belongings.spec, BelongingMoves.spec and BelongingHistory.spec: made for one spec by
// its prefix and the spec's own functions. people() makes it. Bob, who works at Bob Jones Consulting, and Carol, who is in the
// Smith Household too, see and change the household's things and what they cost; Pat does both and is not told what they cost;
// Sam, a child, looks things up; Lee has Chores alone; Dan is a guest; Ned works with Bob and is not of the household; Finn is of
// the other one. CC0.
function belongings({prefix, artifact, call, login}) {
    const [HOME, OTHER, BUSINESS] = [prefix + "_HOME", prefix + "_HOME2", prefix + "_BUS"]
    const base = ec.resource
        .script("component://mr-mantle/test/party/HouseholdFixture.js")
        .fixture({prefix, artifact, call, login})
    const {id, system, make, organization, person, member, allow, as, grant} = base
    const B = "mantle.product.BelongingServices."
    const [ASSET, BOX, FACILITY] = ["mantle.product.asset.Asset", "mantle.product.asset.Container", "mantle.facility.Facility"]
    const [VIEW, EDIT, VALUE] = ["MAINTENANCE_RESOURCE_VIEW", "MAINTENANCE_RESOURCE_EDIT", "HOUSEHOLD_VALUE_VIEW"]
    const AT_WORK = "at work"
    const rows = (entity, conditions, orderBy = null) =>
        Array.from(ec.entity.find(entity).condition(conditions).orderBy(orderBy).useCache(false).disableAuthz().list())
    const codeOf = error => String(error || "").replace(/^(?:Error: )*([A-Z_]+): [^]*$/, "$1")
    // The action as a person in a household, signed in once for all that is done in it
    let current = null
    const scopeOf = household => (household === AT_WORK ? undefined : household)
    function session(name, action, household = HOME) {
        current = name + "|" + household
        try {
            return as(name, scopeOf(household), action)
        } finally {
            current = null
        }
    }
    function doing(name, service, parameters = {}, household = HOME) {
        const run = () => {
            try {
                const out =
                    ec.service
                        .sync()
                        .name(B + service)
                        .parameters(parameters)
                        .call() || {}
                if (!ec.message.hasError()) return out
                const text = ec.message.getErrorsString().trim()
                return {error: codeOf(text), text}
            } catch (error) {
                return {error: codeOf(error.message), text: String(error.message)}
            } finally {
                ec.message.clearErrors()
            }
        }
        return current === name + "|" + household ? run() : as(name, scopeOf(household), run)
    }
    const must = out => {
        if (out.error) throw new Error(out.text)
        return out
    }
    const add = (assetName, more = {}, name = "BOB", household = HOME) =>
        must(doing(name, "store#Belonging", {assetName, ...more}, household)).assetId
    const addBox = (place, more = {}, name = "BOB") =>
        must(doing(name, "store#Box", {facilityId: id(place), ...more})).containerId
    const thing = assetId => rows(ASSET, {assetId})[0]
    const box = containerId => rows(BOX, {containerId})[0]
    const revision = row => String(Number(row.lastUpdatedStamp))
    const short = key => (key ? String(key).substring(prefix.length + 1) : null)
    // where a thing is: its place, and its box
    const where = assetId => {
        const {facilityId, containerId} = thing(assetId)
        return [short(facilityId), containerId || null]
    }
    const list = (name, parameters = {}, household = HOME) => {
        const out = doing(name, "find#Belongings", parameters, household)
        return out.error || out.belongingList.map(row => row.assetName).join()
    }
    function people() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER, "Smith Household", true)
            organization(BUSINESS, "Bob Jones Consulting", false)
            for (const partyId of [HOME, OTHER]) {
                make("mantle.party.PartySetting", {
                    partyId,
                    partySettingTypeId: "OrganizationTimeZone",
                    settingValue: "America/Chicago"
                })
                make("mantle.party.HouseholdProfile", {organizationPartyId: partyId})
            }
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Belongings users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            grant(prefix + "_ADMIN", "ADMIN", ["MANTLE_ACTIVE_ORG", "MANTLE_PRIVATE_CONTACT"], "AUTHZT_ALWAYS")
            person("BOB", BUSINESS, [BUSINESS, HOME])
            person("CAROL", HOME, [HOME, OTHER])
            for (const name of ["PAT", "SAM", "LEE"]) person(name, HOME, [HOME])
            person("DAN", "_NA_", [])
            person("NED", BUSINESS, [BUSINESS])
            person("FINN", OTHER, [OTHER])
            for (const name of ["BOB", "CAROL", "PAT", "LEE"]) member(name, HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            for (const name of ["CAROL", "FINN"]) member(name, OTHER, "HmkMember")
            for (const [name, organizationPartyId, permissions] of [
                ["BOB", HOME, [VIEW, EDIT, VALUE, "CHORE_VIEW"]],
                ["CAROL", HOME, [VIEW, EDIT, VALUE]],
                ["CAROL", OTHER, [VIEW, EDIT, VALUE]],
                ["FINN", OTHER, [VIEW, EDIT, VALUE]],
                ["PAT", HOME, [VIEW, EDIT]],
                ["SAM", HOME, [VIEW]],
                ["LEE", HOME, ["CHORE_VIEW"]],
                // by mistake: a guest has none of it
                ["DAN", HOME, [VIEW, EDIT]]
            ])
                for (const permission of permissions) allow(name, organizationPartyId, permission)
            for (const [name, ownerPartyId, parent, more] of [
                ["HOUSE", HOME],
                ["GARAGE", HOME, "HOUSE"],
                ["ATTIC", HOME, "HOUSE"],
                ["SHED", HOME, null, {closedDate: "2001-01-01T00:00:00Z"}],
                ["THEIRS", OTHER],
                ["OFFICE", BUSINESS]
            ])
                make(FACILITY, {
                    facilityId: id(name),
                    facilityName: name,
                    facilityTypeEnumId: "FcTpRoom",
                    parentFacilityId: parent ? id(parent) : null,
                    ownerPartyId,
                    ...more
                })
        })
    }
    return {
        ...base,
        ...{HOME, OTHER, BUSINESS, AT_WORK, ASSET, BOX, FACILITY, VIEW, EDIT, VALUE, B},
        ...{people, rows, codeOf, session, doing, must, add, addBox, thing, box, revision, short, where, list}
    }
}
;({belongings})
