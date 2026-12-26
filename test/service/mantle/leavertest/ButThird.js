// The stand-in owner of LeaverTestServices.xml, with another service in its place when it is asked for the third organization of the
// LeaverHandOvers spec, whose operator is lhov.third.
const T = "mantle.leavertest.LeaverTestServices."
function find(parameters, forThird) {
    const third = ec.entity.find("moqui.security.UserAccount").condition("username", "lhov.third").disableAuthz().one()
    const service = Array.from(parameters.askUserIds || []).includes(third?.userId) ? forThird : "find#LeaverResources"
    return ec.service
        .sync()
        .name(T + service)
        .parameters(parameters)
        .call()
}
;({find})
