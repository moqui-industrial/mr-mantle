// The word for a status of work, and what a message calls an item, as its reader has it: in a household's request, in HOME with no household and for a household's record the
// words of a home (To do, Working on it, Waiting, Done, Skipped), and otherwise the description of the status. The one place of
// these words: the refusals of a move, the history of a task and the notices of its changes ask here, and mr-home shows its pages by
// them (screen/Shared/MountPolicy.js). A status of a flow of its own has its own description everywhere. CC0 plus patent grant.
const {statusText} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const households = ec.resource.script("component://mr-mantle/service/mantle/party/Households.js")
const HOME_WORDS = {
    WeInPlanning: "To do",
    WeApproved: "To do",
    WeInProgress: "Working on it",
    WeOnHold: "Waiting",
    WeComplete: "Done",
    WeClosed: "Done",
    WeCancelled: "Skipped"
}
// Whether a home reads the words: by the request, or by the organization of the record when it is given
const isHome = organizationPartyId => !!households.mode() || households.isHousehold(organizationPartyId)
const wordOf = (statusId, organizationPartyId) =>
    (isHome(organizationPartyId) && HOME_WORDS[statusId]) || statusText(statusId)
const nameOf = (statusId, organizationPartyId) => ec.l10n.localize(wordOf(statusId, organizationPartyId))
// The same as a key, for a page that shows a state by an icon or a color; one of a flow of its own is to do until it is done
const HOME_STATES = {"Working on it": "working", Waiting: "waiting", Done: "done", Skipped: "skipped"}
const stateOf = statusId => HOME_STATES[HOME_WORDS[statusId]] || "toDo"
// What a message calls an item (a row): in a home its name, elsewhere its id, by which a business finds it
const refOf = row => (isHome(row.organizationPartyId) ? row.workEffortName || ec.l10n.localize("This task") : row.workEffortId)
// An item that is not there, or that the user may not see: the same words for both, with no more than the id the user gave
const missing = workEffortId =>
    households.mode()
        ? ec.l10n.localize("This task is not available to you")
        : ec.resource.expand("Task ${workEffortId} is not available", "", {workEffortId})
;({HOME_WORDS, isHome, wordOf, nameOf, stateOf, refOf, missing})
