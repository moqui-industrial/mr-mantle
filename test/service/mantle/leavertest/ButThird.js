// The stand-in owner of LeaverTestServices.xml, with another service in its place when it is asked for the third organization of the
// EmploymentLeaverThings spec, whose operator is elth.third.
const T = "mantle.leavertest.LeaverTestServices."
function find(parameters, forThird) {
    const third = ec.entity.find("moqui.security.UserAccount").condition("username", "elth.third").disableAuthz().one()
    const service = Array.from(parameters.askUserIds || []).includes(third?.userId) ? forThird : "find#LeaverResources"
    return ec.service
        .sync()
        .name(T + service)
        .parameters(parameters)
        .call()
}
;({find})
