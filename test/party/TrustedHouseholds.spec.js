// The households that a household trusts (service/mantle/party/TrustedHouseholds.js, Households.js trust): Bob and Carol organize the Jones household, with the child Sam
// and the guest Gran, who lives in one of her own; Sam is a guest where Jim lives. Nobody here knows the household of Zed.
// Run: ./moq test mr-mantle --spec TrustedHouseholds
const prefix = "THH"
const {id, system, make, organization, person, member, allow, as, grant} = ec.resource
    .script("component://mr-mantle/test/party/HouseholdFixture.js")
    .fixture({prefix, artifact: "mantle.spec.TrustedHouseholds", call, login})
const {rows} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const Households = () => ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const [HOME, GRANS, JIMS, ZEDS] = ["HOME", "GRANS", "JIMS", "ZEDS"].map(id)
const TYPE = "PrtTrustedHousehold"
const by = (name, service, more = {}, home = HOME, minutes = 0) =>
    as(name, home, () => {
        try {
            signedInAgo(minutes)
            const out = call("mantle.party.HouseholdServices." + service, {organizationPartyId: HOME, ...more}) || {}
            return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
        } catch (error) {
            return {error: String(error.message)}
        } finally {
            ec.message.clearErrors()
        }
    })
const code = answer => /\b([A-Z]+_[A-Z_]+):/.exec(answer.error || "")?.[1] || answer.error || null
const names = list => Array.from(list, row => row.name)
const found = (name, home) =>
    as(
        name,
        home,
        () => Array.from(ec.entity.find("mantle.party.PartyRelationship").condition({relationshipTypeEnumId: TYPE}).list()).length
    )
const trust = () => system(() => Households().trust())
const told = name =>
    system(
        () => rows("moqui.security.user.NotificationMessageByUser", {topic: "HouseholdAccessChanged", userId: id(name)}).length
    )

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            make("moqui.security.UserGroup", {userGroupId: prefix + "_USERS", description: "Trust spec users"})
            grant(prefix, prefix + "_USERS", ["MANTLE_USER_ORG", "MANTLE_PRIVATE_CONTACT"])
            for (const [home, name] of [
                [HOME, "Jones Household"],
                [GRANS, "Rose Cottage"],
                [JIMS, "Jim's Place"],
                [ZEDS, "Zed's Place"]
            ]) {
                organization(home, name, true)
                make("mantle.party.HouseholdProfile", {organizationPartyId: home})
            }
            for (const [name, home, kind] of [
                ["BOB", HOME, "HmkMember"],
                ["CAROL", HOME, "HmkMember"],
                ["SAM", HOME, "HmkChild"],
                ["GRAN", GRANS, "HmkMember"],
                ["JIM", JIMS, "HmkMember"],
                ["ZED", ZEDS, "HmkMember"]
            ]) {
                person(name, home, [home])
                member(name, home, kind)
                allow(name, home, "HOUSEHOLD_VIEW")
            }
            member("GRAN", HOME, "HmkGuest")
            member("SAM", JIMS, "HmkGuest")
            for (const name of ["BOB", "CAROL"]) allow(name, HOME, "HOUSEHOLD_ACCESS_MANAGE")
            allow("GRAN", GRANS, "HOUSEHOLD_ACCESS_MANAGE")
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("an organizer is offered the households of the guests and those where somebody is a guest, and no other", {
    when() {
        const {offerList, trustedList, canChange} = by("BOB", "get#TrustedHouseholds")
        return {
            offers: names(offerList),
            canChange,
            none: trustedList.length,
            child: by("SAM", "get#TrustedHouseholds"),
            guest: code(by("GRAN", "get#TrustedHouseholds")),
            refused: ["ZEDS", "NOBODY", "HOME"].map(name => by("BOB", "add#TrustedHousehold", {trustedPartyId: id(name)}).error),
            notAsked: code(by("SAM", "add#TrustedHousehold", {trustedPartyId: GRANS})),
            // signed in an hour ago: asked who they are, and nothing is added
            asksAgain: !!by("BOB", "add#TrustedHousehold", {trustedPartyId: GRANS}, HOME, 60).error,
            added: by("BOB", "get#TrustedHouseholds").trustedList.length
        }
    },
    then({offers, canChange, none, child, guest, refused, notAsked, asksAgain, added}) {
        // Sam was at Jim's, so that its name is known, and nobody was at Gran's
        offers == ["GRAN Household mode's household", "Jim's Place"]
        canChange && none == 0
        child.offerList.length == 0 && child.canChange == false
        guest == "PERMISSION_DENIED"
        refused[0].includes("RECORD_UNAVAILABLE") && refused[1] == refused[0] && refused[2] == refused[0]
        notAsked == "PERMISSION_DENIED"
        asksAgain && added == 0
    }
})

feature("a trust counts at once and one way, for a child alone, is told to the other organizers, and is found by nobody else", {
    when() {
        const before = [told("CAROL"), told("GRAN")]
        const {trusted} = by("BOB", "add#TrustedHousehold", {trustedPartyId: GRANS})
        by("BOB", "add#TrustedHousehold", {trustedPartyId: GRANS})
        const asked = trust()
        const kept = system(() => rows("mantle.party.PartyRelationship", {relationshipTypeEnumId: TYPE, fromPartyId: HOME}))
        return {
            trusted: [trusted.name, Array.from(trusted.guestNameList).join()],
            rows: kept.map(row => [row.fromRoleTypeId, row.toRoleTypeId, row.toPartyId === GRANS].join(" ")),
            by: system(() =>
                rows("moqui.entity.EntityAuditLog", {
                    changedEntityName: "mantle.party.PartyRelationship",
                    pkPrimaryValue: kept[0].partyRelationshipId
                }).map(row => row.changedByUserId)
            ),
            holds: [asked.trustedBy(HOME).has(GRANS), asked.trustedBy(GRANS).has(HOME), asked.forChild(id("SAM"), GRANS)],
            comes: [
                ["SAM", "GRAN"],
                ["SAM", "JIM"],
                ["BOB", "GRAN"]
            ].map(([child, other]) => asked.comesTo(id(child), id(other))),
            told: [told("CAROL") - before[0], told("GRAN") - before[1]],
            found: [found("BOB", HOME), found("GRAN", GRANS), found("BOB", undefined)],
            read: names(by("SAM", "get#TrustedHouseholds").trustedList),
            theirs: by("GRAN", "get#TrustedHouseholds", {organizationPartyId: GRANS}, GRANS).trustedList.length
        }
    },
    then(it) {
        it.trusted == ["GRAN Household mode's household", "GRAN Household mode"]
        it.rows == ["OrgHousehold OrgHousehold true"]
        it.by == [id("BOB")]
        it.holds == [true, false, true]
        it.comes == [true, false, false]
        it.told == [1, 0]
        it.found == [0, 0, 0]
        it.read == ["GRAN Household mode's household"]
        it.theirs == 0
    }
})

feature("it is made in the settings alone, keeps its household from being removed, and ends at once", {
    when() {
        const removal = ec.resource.script("component://mr-mantle/service/mantle/party/PartyRemoval.js")
        const isWithheld = as("BOB", HOME, () =>
            ec.resource.script("component://mr-mantle/service/mantle/party/Relationships.js").withheldKinds().includes(TYPE)
        )
        const refers = system(() =>
            [HOME, GRANS].map(partyId => removal.references(partyId, 100).filter(name => name.includes("PartyRelationship")))
        )
        const other = code(by("BOB", "end#TrustedHousehold", {trustedPartyId: JIMS}))
        const {error} = by("CAROL", "end#TrustedHousehold", {trustedPartyId: GRANS}, HOME, 60)
        const asked = trust()
        return {
            isWithheld,
            refers,
            other,
            error,
            holds: asked.comesTo(id("SAM"), id("GRAN")),
            offers: by("BOB", "get#TrustedHouseholds").offerList.length
        }
    },
    then({isWithheld, refers, other, error, holds, offers}) {
        isWithheld
        refers[0].includes("mantle.party.PartyRelationship.fromPartyId")
        refers[1].includes("mantle.party.PartyRelationship.toPartyId")
        other == "RECORD_UNAVAILABLE"
        error == undefined
        holds == false
        offers == 2
    }
})
