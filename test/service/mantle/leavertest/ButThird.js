// The stand-in owner of LeaverTestServices.xml, with another service in its place when it is asked for the third organization of the
// LeaverHandOvers spec, whose operator is lhov.third, and what is done after that one's answer.
const T = "mantle.leavertest.LeaverTestServices."
function find(parameters, forThird, after = () => null) {
    const third = ec.entity.find("moqui.security.UserAccount").condition("username", "lhov.third").disableAuthz().one()
    const ofThird = Array.from(parameters.askUserIds || []).includes(third?.userId)
    const out = ec.service
        .sync()
        .name(T + (ofThird ? forThird : "find#LeaverResources"))
        .parameters(parameters)
        .call()
    if (ofThird) after()
    return out
}
;({find})
