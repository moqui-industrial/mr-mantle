// The state or province of an address goes with its country, whoever saves the address: the three services every address is saved
// through (create#PostalAddress, update#PartyPostalAddress, update#FacilityPostalAddress; PartyContacts.js checkRegion) refuse one that
// does not, with the field named. The shop's own forms ask for it with a message of their own (ShopCustomer, ShopCheckout).
// Does not prove: that a data load or the entity tools, which write the row itself, are refused.
// Run: ./moq test mr-mantle --spec AddressRegions
const contacts = "mantle.party.ContactServices."
const PARTY = "SPEC_REGION_PERSON"
const address = {address1: "1 Region Way", city: "Springfield", postalCode: "62701"}
const rows = () =>
    ec.entity.find("mantle.party.contact.PartyContactMechPostalAddress").condition({partyId: PARTY}).useCache(false).count()
const save = (name, parameters) => {
    ec.message.pushErrors()
    try {
        const out = call(name, parameters)
        return {contactMechId: out?.contactMechId, error: ec.message.getErrorsString()}
    } catch (error) {
        return {error: String(error.message)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#mantle.party.Party", {partyId: PARTY, partyTypeEnumId: "PtyPerson"})
        call("create#mantle.party.Person", {partyId: PARTY, firstName: "Regina", lastName: "Region"})
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
    }
})

feature(
    "v5.0.0-2.2.3: an address saved for a party or a facility, by a page, REST or a store of its contact information, has a state of its country",
    {
        when() {
            const purpose = {partyId: PARTY, contactMechPurposeId: "PostalPrimary"}
            const create = fields => save(contacts + "create#PostalAddress", {...purpose, ...address, ...fields})
            const wrong = create({stateProvinceGeoId: "CAN_ON", countryGeoId: "USA"})
            const after = rows()
            const right = create({stateProvinceGeoId: "USA_IL", countryGeoId: "USA"})
            const update = fields =>
                save(contacts + "update#PartyPostalAddress", {...purpose, contactMechId: right.contactMechId, ...fields})
            const facilityId = call("create#mantle.facility.Facility", {
                facilityName: "Region yard",
                ownerPartyId: PARTY
            }).facilityId
            const link = {facilityId, contactMechPurposeId: "PostalPrimary"}
            const yard = save(contacts + "create#PostalAddress", {
                ...link,
                ...address,
                stateProvinceGeoId: "USA_IL",
                countryGeoId: "USA"
            })
            const rest = screenTest("rest").render(
                "s1/mantle/parties/" + PARTY + "/contactMechs/postalAddresses/findOrCreate",
                {
                    ...address,
                    address1: "2 Region Way",
                    stateProvinceGeoId: "CAN_ON",
                    countryGeoId: "USA",
                    moquiSessionToken: "TestSessionToken"
                },
                "post"
            )
            const restErrors = Array.from(rest.errorMessages || []).join(" ") + rest.output
            ec.message.clearErrors()
            return {
                wrong,
                after,
                right,
                // the country alone changed, under a state that was right
                country: update({countryGeoId: "CAN"}),
                moved: update({countryGeoId: "CAN", stateProvinceGeoId: "CAN_ON"}),
                facility: save("mantle.facility.ContactServices.update#FacilityPostalAddress", {
                    ...link,
                    contactMechId: yard.contactMechId,
                    stateProvinceGeoId: "CAN_ON"
                }),
                info: save(contacts + "store#PartyContactInfo", {
                    partyId: PARTY,
                    postalContactMechPurposeId: "PostalBilling",
                    ...address,
                    stateProvinceGeoId: "CAN_ON",
                    countryGeoId: "USA"
                }),
                rest: restErrors,
                // without a state, without a country, and a country with no states on file
                open: [{countryGeoId: "USA"}, {stateProvinceGeoId: "USA_IL"}, {countryGeoId: "JPN"}].map(
                    fields => create(fields).error
                )
            }
        },
        then({wrong, after, right, country, moved, facility, info, rest, open}) {
            wrong.error.includes("ADDRESS_STATE_COUNTRY") &&
                wrong.error.includes("State or province: Ontario is not in United States")
            after == 0
            right.error == "" && !!right.contactMechId
            country.error.includes("State or province: Illinois is not in Canada")
            moved.error == "" && moved.contactMechId != right.contactMechId
            facility.error.includes("ADDRESS_STATE_COUNTRY")
            info.error.includes("ADDRESS_STATE_COUNTRY")
            rest.includes("State or province: Ontario is not in United States")
            open == ["", "", ""]
        }
    }
)
