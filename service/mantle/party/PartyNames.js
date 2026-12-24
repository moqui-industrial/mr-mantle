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
// Format only parts already available to the reader. No lookup, visibility decision or fallback to a hidden name.
function displayName(row, middle = false) {
    return row?.organizationName || personName(row?.firstName, middle ? row?.middleName : null, row?.lastName)
}
;({personName, displayName})
