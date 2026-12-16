// The public sites' and Smithy's class fields (Data-Model-Review #31; service/mantle/public/PublicWords.js): a site's and a
// membership's lifecycle are StatusItems with a Default flow, so a move outside the flow is refused (the entity-auto update's
// status check, as ForumCore's update checks the scripts' writes); every status of the two types has a move; the words the
// API takes and answers map to the stored ids and back, every table's ids are seeded, and an unknown word or id is refused;
// and Smithy's outside run approval is an Enumeration that the settings answer as its word. Regression suite: these are rules. Run: ./moq test mr-mantle --spec PublicSmithyLifecycles
const lib = ec.resource.script("component://mr-mantle/test/smithy/SmithySpecLib.js")
const words = ec.resource.script("component://mr-mantle/service/mantle/public/PublicWords.js")
const SITE = "PSL_SITE"
const MEMBER = "PSL_MEMBER"
/* An entity-auto update as the operator: null when it is done, else its error text. */
function refusal(entity, fields) {
    const was = ec.artifactExecution.disableAuthz()
    try {
        ec.service
            .sync()
            .name("update#" + entity)
            .parameters(fields)
            .call()
        const text = ec.message.hasError() ? ec.message.getErrorsString() : null
        ec.message.clearErrors()
        return text
    } catch (error) {
        ec.message.clearErrors()
        return String(error.message || error)
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
const statusOf = (entity, key) => ec.entity.find(entity).condition(key).disableAuthz().one()?.statusId
/* The statuses of a type that no Default flow transition leads into or out of. */
function stranded(statusTypeId) {
    const ids = Array.from(
        ec.entity.find("moqui.basic.StatusItem").condition({statusTypeId}).disableAuthz().list(),
        item => item.statusId
    )
    const moves = Array.from(
        ec.entity.find("moqui.basic.StatusFlowTransition").condition({statusFlowId: "Default"}).disableAuthz().list()
    )
    return ids.filter(id => !moves.some(move => move.statusId === id || move.toStatusId === id))
}

spec({
    setupSpec() {
        login(lib.OPERATOR)
        lib.site(SITE)
        lib.account(SITE, MEMBER, {member: true, handle: "pslmember"})
    }
})

feature("a site and a membership move only along their flows; another type's status is refused", {
    when() {
        const site = {siteId: SITE}
        const member = {siteId: SITE, partyId: MEMBER}
        return {
            disabled: refusal("mantle.public.PublicSite", {...site, statusId: "PsiDisabled"}),
            siteAfter: statusOf("mantle.public.PublicSite", site),
            republished: refusal("mantle.public.PublicSite", {...site, statusId: "PsiPublished"}),
            siteOutside: refusal("mantle.public.PublicSite", {...site, statusId: "PspActive"}),
            siteKept: statusOf("mantle.public.PublicSite", site),
            suspended: refusal("mantle.public.PublicSiteParty", {...member, statusId: "PspSuspended"}),
            ended: refusal("mantle.public.PublicSiteParty", {...member, statusId: "PspEnded"}),
            memberOutside: refusal("mantle.public.PublicSiteParty", {...member, statusId: "PsiPublished"}),
            memberKept: statusOf("mantle.public.PublicSiteParty", member),
            stranded: stranded("PublicSite").concat(stranded("PublicSiteParty"))
        }
    },
    then({disabled, siteAfter, republished, siteOutside, siteKept, suspended, ended, memberOutside, memberKept, stranded}) {
        disabled == null
        siteAfter == "PsiDisabled"
        republished == null
        siteOutside != null
        siteOutside.includes("Status change not allowed") == true
        siteKept == "PsiPublished"
        suspended == null
        ended == null
        memberOutside != null
        memberKept == "PspEnded"
        stranded == []
    }
})

feature("the API's words map to the stored ids and back, and Smithy's settings answer the approval's word", {
    when() {
        const pairs = Object.entries(words.TABLES).flatMap(([kind, table]) =>
            Object.entries(table).map(([word, id]) => [kind, word, words.idOf(kind, word), words.wordOf(kind, id)])
        )
        lib.settings(SITE, {outsideRunApprovalEnumId: "SoraAlways", repositoryKindCode: "local"})
        const core = ec.resource.script("component://mr-mantle/service/mantle/smithy/SmithyCore.js")
        const settings = lib.privileged(() => core.settings(SITE))
        const refused = work => {
            try {
                work()
                return null
            } catch (error) {
                return String(error.message || error)
            }
        }
        const seeded = id =>
            ec.entity.find("moqui.basic.StatusItem").condition({statusId: id}).disableAuthz().count() +
            ec.entity.find("moqui.basic.Enumeration").condition({enumId: id}).disableAuthz().count()
        return {
            unmapped: pairs.filter(([, word, , back]) => back !== word).map(([kind, word]) => kind + " " + word),
            prefixed: pairs.filter(([kind, , id]) => !/^(Psi|Prm|Psp|Psro|Ppd|Pspr|Sora)[A-Z]/.test(id)).length,
            unseeded: pairs.filter(([, , id]) => seeded(id) !== 1).map(([, , id]) => id),
            unknown: [refused(() => words.idOf("pageRole", "faq")), refused(() => words.wordOf("siteStatus", "PspActive"))],
            none: [words.idOf("siteRole", null), words.idOf("siteRole", ""), words.wordOf("siteRole", null)],
            settings: [settings.outsideRunApproval, settings.repositoryKind],
            enumerated: ec.entity
                .find("moqui.basic.Enumeration")
                .condition({enumTypeId: "SmithyOutsideRunApproval"})
                .disableAuthz()
                .count()
        }
    },
    then({unmapped, prefixed, unseeded, unknown, none, settings, enumerated}) {
        unmapped == []
        prefixed == 0
        unseeded == []
        unknown == ["Unknown pageRole word: faq", "Unknown siteStatus id: PspActive"]
        none == [null, null, null]
        settings == ["always", "local"]
        enumerated == 3
    }
})
