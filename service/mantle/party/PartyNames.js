// A person's display name from the stored parts. In Chinese (a locale whose language is zh) the surname comes first and
// joins the given name with nothing between them; a middle name, when it has text, is joined with an interpunct. Other
// languages, and a name written in Latin letters alone, keep given name, middle name, surname, separated by spaces. The stored
// parts are not changed.
function personName(firstName, middleName, lastName) {
    const part = value => String(value ?? "").trim()
    const first = part(firstName)
    const middle = part(middleName)
    const last = part(lastName)
    const locale = String(ec.user.locale || "").toLowerCase()
    const latin = !/[^\u0000-\u024f\u1e00-\u1eff\u2010-\u2019]/.test(first + middle + last)
    if (!latin && (locale === "zh" || locale.startsWith("zh_") || locale.startsWith("zh-"))) {
        if (middle) return [last, middle, first].filter(Boolean).join("·")
        return [last, first].filter(Boolean).join("")
    }
    return [first, middle, last].filter(Boolean).join(" ")
}
// The one name of a person who was made for an account before its owner said theirs (ensureParty of Forum.js): nobody's name.
const NOBODYS_NAME = "Community member"
const isUnnamed = person => !!person && person.firstName === NOBODYS_NAME && !person.lastName
// Format only parts already available to the reader. No lookup, visibility decision or fallback to a hidden name.
function displayName(row, middle = false) {
    return row?.organizationName || personName(row?.firstName, middle ? row?.middleName : null, row?.lastName)
}
// The condition of a name typed to find someone: every word of it in one of the fields (firstName and lastName among them), so
// that a first and a last name typed together find who has one in each, in either order. A Chinese name, typed as it is shown
// (张伟), has no space: it is tried as a surname and a given name too.
function nameCondition(fields, name) {
    const factory = ec.entity.conditionFactory
    const has = (field, value) => factory.makeCondition(field, "contains", value).ignoreCase()
    const given = String(name ?? "")
    const words = given
        .split(/[\s,]+/)
        .filter(Boolean)
        .slice(0, 10)
    if (!words.length) words.push(given)
    const inFields = word => {
        const conditions = fields.map(field => has(field, word))
        if (/^\p{Script=Han}{2,6}$/u.test(word)) {
            const characters = Array.from(word)
            for (let at = 1; at < characters.length; at++)
                conditions.push(
                    factory.makeCondition(
                        [has("lastName", characters.slice(0, at).join("")), has("firstName", characters.slice(at).join(""))],
                        "and"
                    )
                )
        }
        return factory.makeCondition(conditions, "or")
    }
    return factory.makeCondition(words.map(inFields), "and")
}
;({personName, displayName, nameCondition, NOBODYS_NAME, isUnnamed})
