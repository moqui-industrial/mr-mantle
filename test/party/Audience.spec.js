// Who reads a household's record (service/mantle/party/Audience.js; mr-home plan/design-core-apps.md §3.6): the owner, the people
// chosen, the household; by the filter of a find, the condition of a service's own find and for one row, which agree. Carol owns
// the records of Jones Household; Bob and the child Sam are in it, Dan is a guest and Frank is in the Smith Household. The
// record is a test entity (test/entity/TestEntities.xml).
// Run: ./moq test mr-mantle --spec Audience
const prefix = "HAU"
const HOME = prefix + "_HOME",
    OTHER = prefix + "_HOME2"
const RECORD = "mantle.test.AudienceRecord"
const shape = {key: "audienceRecordId"}
const {id, system, make, organization, person, member, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.Audience", call, login})
const Audience = () => ec.resource.script("component://mr-mantle/service/mantle/party/Audience.js")
const Household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const same = (found, wanted) => JSON.stringify(found) === JSON.stringify(wanted)

const records = {PRIVATE: "HhaPrivate", CHOSEN: "HhaChosen", HOUSEHOLD: "HhaHousehold", UNSAID: null}
const name = row => row.audienceRecordId.substring(prefix.length + 1)
const mine = query => query.orderBy("audienceRecordId")
const rowOf = key => ec.entity.find(RECORD).condition("audienceRecordId", id(key)).useCache(false).disableAuthz().one()
// what the user reads: one answer when the three ways agree, else each
function reads() {
    const filtered = Array.from(mine(ec.entity.find(RECORD)).list())
        .map(name)
        .join()
    const asked = Array.from(
        mine(ec.entity.find(RECORD).condition(Audience().condition(RECORD, shape)))
            .disableAuthz()
            .list()
    )
        .map(name)
        .join()
    const single = Object.keys(records)
        .filter(key => Audience().sees(RECORD, rowOf(key), shape))
        .sort()
        .join()
    return filtered === asked && asked === single ? filtered : {filtered, asked, single}
}
const choose = people =>
    Audience().choose(
        RECORD,
        rowOf("CHOSEN"),
        shape,
        people.map(([who, permissionEnumId]) => ({partyId: id(who), permissionEnumId}))
    )
const refusal = action => {
    try {
        action()
        return ""
    } catch (error) {
        return error.message
    }
}

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            organization(HOME, "Jones Household", true)
            organization(OTHER, "Smith Household", true)
            for (const organizationPartyId of [HOME, OTHER]) make("mantle.party.HouseholdProfile", {organizationPartyId})
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Audience users"})
            make("moqui.security.EntityFilterSet", {entityFilterSetId: prefix, description: "Audience spec"})
            make("moqui.security.EntityFilter", {
                entityFilterId: prefix,
                entityFilterSetId: prefix,
                entityName: RECORD,
                filterMap: `ec.resource.script('component://mr-mantle/service/mantle/party/Audience.js').filterMap('${RECORD}', {key: 'audienceRecordId'})`
            })
            grant(prefix, prefix + "_USERS", [prefix])
            for (const who of ["BOB", "CAROL", "SAM"]) person(who, HOME, [HOME])
            person("DAN", "_NA_", [])
            person("FRANK", OTHER, [OTHER])
            for (const who of ["BOB", "CAROL"]) member(who, HOME, "HmkMember")
            member("SAM", HOME, "HmkChild")
            member("DAN", HOME, "HmkGuest")
            member("FRANK", OTHER, "HmkMember")
            for (const [key, audienceEnumId] of Object.entries(records))
                make(RECORD, {
                    audienceRecordId: id(key),
                    organizationPartyId: HOME,
                    ownerPartyId: id("CAROL"),
                    ownerUserId: id("CAROL"),
                    audienceEnumId
                })
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("the owner reads their records, the household what is for it, and nobody else anything", {
    when() {
        return {
            carol: as("CAROL", HOME, reads),
            bob: as("BOB", HOME, reads),
            sam: as("SAM", HOME, reads),
            dan: as("DAN", HOME, reads),
            frank: as("FRANK", OTHER, reads),
            business: as("CAROL", undefined, reads),
            byAccount: as("CAROL", HOME, () =>
                Audience().permissionOf(RECORD, rowOf("PRIVATE"), {...shape, ownerField: "ownerUserId"})
            )
        }
    },
    then({carol, bob, sam, dan, frank, business, byAccount}) {
        carol === "CHOSEN,HOUSEHOLD,PRIVATE,UNSAID"
        bob === "HOUSEHOLD"
        sam === "HOUSEHOLD"
        dan === ""
        frank === ""
        business === ""
        byAccount === "own"
    }
})

feature("the owner chooses people of the household, a guest too, to read or also to change", {
    when() {
        const others = as("BOB", HOME, () => refusal(() => choose([["SAM", "AupView"]])))
        const outside = as("CAROL", HOME, () => refusal(() => choose([["FRANK", "AupView"]])))
        as("CAROL", HOME, () =>
            choose([
                ["SAM", "AupEdit"],
                ["DAN", "AupView"]
            ])
        )
        const permission = who => as(who, HOME, () => Audience().permissionOf(RECORD, rowOf("CHOSEN"), shape))
        return {
            others,
            outside,
            permissions: ["CAROL", "SAM", "DAN", "BOB"].map(permission),
            sam: as("SAM", HOME, reads),
            dan: as("DAN", HOME, reads),
            bob: as("BOB", HOME, reads)
        }
    },
    then({others, outside, permissions, sam, dan, bob}) {
        others.startsWith("RECORD_UNAVAILABLE")
        outside.startsWith("PERSON_UNAVAILABLE")
        same(permissions, ["own", "AupEdit", "AupView", null])
        sam === "CHOSEN,HOUSEHOLD"
        dan === "CHOSEN"
        bob === "HOUSEHOLD"
    }
})

feature("who has left keeps their own record and shares it there no more", {
    when() {
        const row = system(() =>
            ec.entity
                .find("mantle.party.HouseholdMember")
                .condition("householdMemberId", id("CAROL") + "_" + HOME)
                .one()
        )
        const set = thruDate =>
            system(() => call("update#mantle.party.HouseholdMember", {householdMemberId: row.householdMemberId, thruDate}))
        set(1)
        const out = as("CAROL", null, () => ({
            own: Audience().sees(RECORD, rowOf("PRIVATE"), shape),
            refused: refusal(() => choose([["BOB", "AupView"]]))
        }))
        set(null)
        return out
    },
    then({own, refused}) {
        own
        refused.startsWith("RECORD_UNAVAILABLE")
    }
})

feature("who is chosen no more, or has left the household, reads it no more", {
    when() {
        as("CAROL", HOME, () => choose([["SAM", "AupView"]]))
        const dan = as("DAN", HOME, reads)
        system(() => Audience().endChosen(HOME, id("SAM")))
        return {dan, sam: as("SAM", HOME, reads)}
    },
    then({dan, sam}) {
        dan === ""
        sam === "HOUSEHOLD"
    }
})
