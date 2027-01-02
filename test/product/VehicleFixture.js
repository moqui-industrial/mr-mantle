// A household with vehicles, for the specs of meters, papers and fuel: the people and places of BelongingFixture, with contacts, and
// short ways to ask. prefix and artifact are the spec's own. CC0.
function vehicles({prefix, artifact, call, login}) {
    const fixture = ec.resource
        .script("component://mr-mantle/test/product/BelongingFixture.js")
        .belongings({prefix, artifact, call, login})
    const {id, system, make, people, rows, doing, must, add, HOME, OTHER} = fixture
    const [METER, SETTING, PAPER, ENTRY] = ["AssetMeter", "AssetMeterSetting", "AssetRegistration", "AssetEnergyEntry"].map(
        name => "mantle.product.maintenance." + name
    )
    const ASSIGNMENT = "mantle.product.asset.AssetPartyAssignment"
    // the day so many days from today, as the household has it
    const day = days => {
        const today = ec.l10n.format(ec.user.nowTimestamp, "yyyy-MM-dd", null, "America/Chicago")
        return new Date(Date.parse(today + "T00:00:00Z") + 86400000 * days).toISOString().slice(0, 10)
    }
    const contact = (name, ownerPartyId, more = {}) => {
        const partyId = id(name)
        make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId, ...more})
        make("mantle.party.Organization", {partyId, organizationName: name + " Insurance"})
        return partyId
    }
    // People and places, a contact that the household shares, one of Carol alone, one of the other household and one of Bob's work
    function setUp() {
        people()
        system(() => {
            contact("SHARED", HOME)
            contact("PRIVATE", HOME, {privateOwnerUserId: id("CAROL")})
            contact("FOREIGN", OTHER)
            contact("SUPPLIER", fixture.BUSINESS)
        })
    }
    const car = (assetName, more = {}, name = "BOB", household = HOME) =>
        add(assetName, {classEnumId: "AsClsPassengerVeh", ...more}, name, household)
    const get = (name, assetId, household) => doing(name, "get#Belonging", {assetId}, household).belonging
    const reading = (assetId, meterValue, days = 0, more = {}, name = "BOB") =>
        doing(name, "record#AssetReading", {assetId, meterValue, readingDay: day(days), ...more})
    const readings = assetId => rows(METER, {assetId}, "readingDate").map(row => Number(String(row.meterValue)))
    const fill = (assetId, parameters, name = "BOB", household = HOME) =>
        doing(name, "store#AssetEnergyEntry", {assetId, energyTypeEnumId: "AenGasoline", isFull: "Y", ...parameters}, household)
    const paper = (assetId, parameters, name = "BOB", household = HOME) =>
        doing(name, "store#AssetPaper", {assetId, registrationTypeEnumId: "ArtInsurance", ...parameters}, household)
    return {...fixture, METER, SETTING, PAPER, ENTRY, ASSIGNMENT, day, setUp, car, get, reading, readings, fill, paper, must}
}
;({vehicles})
