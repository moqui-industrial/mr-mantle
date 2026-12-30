// Whom the people of households write to first (service/mantle/party/HouseholdReach.js; mr-home
// plan/design-core-apps.md §4.8, T3, T6 and T9). Bob and the child Sam live in the Jones household; its guests are Gran, whose child at home is Gina, the
// tutor Tess, who lives in none here, and Kim, a child of the Smiths. Sam is a guest where Jim and the child Jo live.
// Run: ./moq test mr-mantle --spec HouseholdReach
const prefix = "HHRE"
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.HouseholdReach", call, login})
const {rows} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const Reach = () => ec.resource.script("component://mr-mantle/service/mantle/party/HouseholdReach.js")
const [HOME, GRANS, JIMS, SMITHS] = ["HOME", "GRANS", "JIMS", "SMITHS"].map(id)
const [CALENDARS, BOOKS] = ["mantle.work.CalendarServices.", "mantle.party.ContactBookServices."]
const MAPS = "org.moqui.maps.LocationServices."
const by = (name, home, service, parameters, minutes = 0) =>
    as(name, home, () => {
        try {
            signedInAgo(minutes)
            const out = call(service, parameters) || {}
            return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
        } catch (error) {
            return {error: String(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    })
const short = ids =>
    Array.from(ids, each => String(each).replace(prefix + "_", ""))
        .sort()
        .join()
const reached = name => system(() => short(Array.from(Reach().reachOf(id(name))).filter(each => each !== id(name))))
const trust = (home, trustedPartyId, verb = "add") =>
    by(
        home === HOME ? "BOB" : home === GRANS ? "GRAN" : "ERIN",
        home,
        `mantle.party.HouseholdServices.${verb}#TrustedHousehold`,
        {
            organizationPartyId: home,
            trustedPartyId
        }
    ).error || ""
const writing = (name, trustedOnly, minutes) =>
    by(name, HOME, "mantle.party.HouseholdServices.store#ChildWriting", {organizationPartyId: HOME, trustedOnly}, minutes)
        .error || ""

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Household reach users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG"])
            for (const [home, name] of [
                [HOME, "Jones Household"],
                [GRANS, "Rose Cottage"],
                [JIMS, "Jim's Place"],
                [SMITHS, "Smith Household"]
            ]) {
                organization(home, name, true)
                make("mantle.party.HouseholdProfile", {organizationPartyId: home})
            }
            for (const [name, home, kind] of [
                ["BOB", HOME, "Member"],
                ["SAM", HOME, "Child"],
                ["GRAN", GRANS, "Member"],
                ["GINA", GRANS, "Child"],
                ["JIM", JIMS, "Member"],
                ["JO", JIMS, "Child"],
                ["ERIN", SMITHS, "Member"],
                ["KIM", SMITHS, "Child"]
            ]) {
                person(name, home, [home])
                member(name, home, "Hmk" + kind)
                if (kind === "Member") allow(name, home, "HOUSEHOLD_ACCESS_MANAGE")
            }
            person("TESS", null, [])
            for (const name of ["GRAN", "TESS", "KIM"]) member(name, HOME, "HmkGuest")
            member("SAM", JIMS, "HmkGuest")
        })
    }
})

feature("with no trust a guest is reached at home, but no child from elsewhere, nor Sam where they are a guest", {
    expect() {
        reached("BOB") == "GRAN,SAM,TESS"
        reached("SAM") == "BOB,GRAN,TESS"
        reached("JIM") == "JO"
        reached("GRAN") == "GINA"
        reached("TESS") == ""
    }
})

feature("two households that trust each other find all who live there, children too, and one that trusts alone finds nobody", {
    when() {
        const names = ["BOB", "SAM", "GINA"]
        trust(HOME, GRANS)
        const oneWay = names.map(reached)
        const error = trust(GRANS, HOME)
        return {error, oneWay, both: names.map(reached)}
    },
    then(it) {
        it.oneWay == ["GRAN,SAM,TESS", "BOB,GRAN,TESS", "GRAN"]
        it.error == ""
        it.both == ["GINA,GRAN,SAM,TESS", "BOB,GINA,GRAN,TESS", "BOB,GRAN,SAM"]
    }
})

feature(
    "a household keeps its children to the guests it trusts, where an organizer says so, and to every guest after a recent sign-in",
    {
        when() {
            // Kim's household lets the Joneses write to Kim
            trust(SMITHS, HOME)
            const before = reached("SAM")
            const refused = writing("SAM", true)
            const set = writing("BOB", true, 60)
            const kept = ["SAM", "BOB"].map(reached)
            const asks = !!writing("BOB", false, 60)
            const off = writing("BOB", false)
            return {before, refused, set, kept, asks, off, after: reached("SAM")}
        },
        then(it) {
            it.before == "BOB,GINA,GRAN,KIM,TESS"
            it.refused.includes("PERMISSION_DENIED")
            it.set == ""
            it.kept == ["BOB,GINA,GRAN", "GINA,GRAN,KIM,SAM,TESS"]
            it.asks && it.off == ""
            it.after == it.before
        }
    }
)
