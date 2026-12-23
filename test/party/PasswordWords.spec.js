// The internal organizations' names a new password may not contain (service/mantle/party/PartyServices.xml
// find#PasswordRefuseWords, the framework's user-facade/password@refuse-words-service): the first word and the whole
// name of an internal organization, not another party's.
// Run: ./moq test mr-mantle --spec PasswordWords
const run = Date.now().toString(36)

function organization(name, roleTypeId) {
    const partyId = ec.service.sync().name("mantle.party.PartyServices.create#Organization")
        .parameters({organizationName: name, roleTypeId}).disableAuthz().call().partyId
    if (!partyId) throw new Error(ec.message.errorsString)
    return partyId
}
// what create#UserAccount says to the password, or "" when it made the account
function said(suffix, password) {
    ec.message.clearAll()
    const username = `pww.${run}.${suffix}`
    ec.service.sync().name("org.moqui.impl.UserServices.create#UserAccount").parameters({username, newPassword: password, newPasswordVerify: password, userFullName: "Ida Ng"})
        .disableAuthz().call()
    const refused = ec.message.hasError()
    const text = [ec.message.getErrorsString(), ...ec.message.getPublicMessages().map(String)].join(" ")
    ec.message.clearAll()
    return refused ? text : ""
}

feature("v5.0.0-6.2.11: a new password with an internal organization's name in it is refused", {
    when() {
        login("john.doe")
        organization("Brontoplex Instruments", "OrgInternal")
        organization("Vexillaria Traders", "Customer")
        return {first: said("a", "my-BRONTOPLEX-lantern"), joined: said("b", "brontoplexinstruments77"),
            customer: said("c", "my-vexillaria-lantern")}
    },
    then({first, joined, customer}) {
        first.includes("name of this system or its organization")
        joined.includes("name of this system or its organization")
        customer == ""
    }
})
