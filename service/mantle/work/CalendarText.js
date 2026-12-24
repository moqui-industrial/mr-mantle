// The title and the link of a work effort in a calendar (get#FullCalendarData of EventServices and TaskServices), from the
// text the caller gives (titleGString, urlGString). The text is no template: only its places for the work effort's name and
// id, ${workEffort.workEffortName} and ${workEffort.workEffortId}, are filled, each with the other one or a quoted text after
// || for when it is empty. Anything else in it stays as it is written.
//
// Inert: it holds no data of a call.
const PLACE = /\$\{\s*workEffort\.(workEffortName|workEffortId)\s*(?:\|\|\s*(?:workEffort\.(workEffortName|workEffortId)|"([^"]*)"|'([^']*)')\s*)?\}/g
const fill = (text, workEffort, encode) =>
    String(text).replace(PLACE, (place, name, other, quoted, single) => {
        const value = workEffort[name] || (other ? workEffort[other] : quoted ?? single) || ""
        return encode ? encode(String(value)) : value
    })

const purposeText = enumId =>
    enumId
        ? ec.entity.find("moqui.basic.Enumeration").condition("enumId", enumId).useCache(true).disableAuthz().one()?.description
        : null
// With no text: its name, else its purpose, and its id.
const title = (text, workEffort) =>
    text
        ? fill(text, workEffort)
        : `${workEffort.workEffortName || purposeText(workEffort.purposeEnumId) || "Event"} [${workEffort.workEffortId}]`
const link = (text, workEffort) => (text ? fill(text, workEffort, encodeURIComponent) : "")

;({title, link})
