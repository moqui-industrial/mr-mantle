// The languages that a subtitle or a sound track says it is in (MediaNames.js, MediaVideos.js): by a code of two or three letters, with a region or without one,
// or by a name in a file's name, as "2_English.srt". A page has the names of its own from the browser (Intl.DisplayNames); these are for where there is none.
// CC0 plus patent grant.
// the tag, the name in English, the codes of three letters, and what the language is called by its own speakers, without accents
const LANGUAGES = [
    ["af", "Afrikaans", "afr"],
    ["ar", "Arabic", "ara"],
    ["bg", "Bulgarian", "bul"],
    ["bn", "Bengali", "ben"],
    ["bs", "Bosnian", "bos"],
    ["ca", "Catalan", "cat", "catala"],
    ["cs", "Czech", "ces cze", "cestina"],
    ["cy", "Welsh", "cym wel"],
    ["da", "Danish", "dan", "dansk"],
    ["de", "German", "deu ger", "deutsch"],
    ["el", "Greek", "ell gre"],
    ["en", "English", "eng"],
    ["es", "Spanish", "spa", "espanol castellano"],
    ["et", "Estonian", "est", "eesti"],
    ["eu", "Basque", "eus baq", "euskara"],
    ["fa", "Persian", "fas per"],
    ["fi", "Finnish", "fin", "suomi"],
    ["fr", "French", "fra fre", "francais"],
    ["ga", "Irish", "gle"],
    ["gl", "Galician", "glg", "galego"],
    ["he", "Hebrew", "heb"],
    ["hi", "Hindi", "hin"],
    ["hr", "Croatian", "hrv", "hrvatski"],
    ["hu", "Hungarian", "hun", "magyar"],
    ["hy", "Armenian", "hye arm"],
    ["id", "Indonesian", "ind"],
    ["is", "Icelandic", "isl ice", "islenska"],
    ["it", "Italian", "ita", "italiano"],
    ["ja", "Japanese", "jpn"],
    ["ka", "Georgian", "kat geo"],
    ["kk", "Kazakh", "kaz"],
    ["ko", "Korean", "kor"],
    ["la", "Latin", "lat"],
    ["lt", "Lithuanian", "lit"],
    ["lv", "Latvian", "lav"],
    ["mk", "Macedonian", "mkd mac"],
    ["ml", "Malayalam", "mal"],
    ["ms", "Malay", "msa may"],
    ["nl", "Dutch", "nld dut", "nederlands"],
    ["no", "Norwegian", "nor nob nno", "norsk"],
    ["pl", "Polish", "pol", "polski"],
    ["pt", "Portuguese", "por", "portugues"],
    ["ro", "Romanian", "ron rum", "romana"],
    ["ru", "Russian", "rus"],
    ["sk", "Slovak", "slk slo", "slovencina"],
    ["sl", "Slovenian", "slv"],
    ["sq", "Albanian", "sqi alb"],
    ["sr", "Serbian", "srp", "srpski"],
    ["sv", "Swedish", "swe", "svenska"],
    ["sw", "Swahili", "swa"],
    ["ta", "Tamil", "tam"],
    ["te", "Telugu", "tel"],
    ["th", "Thai", "tha"],
    ["tl", "Filipino", "tgl fil"],
    ["tr", "Turkish", "tur", "turkce"],
    ["uk", "Ukrainian", "ukr"],
    ["ur", "Urdu", "urd"],
    ["vi", "Vietnamese", "vie"],
    ["zh", "Chinese", "zho chi"]
]
const NAMES = new Map(LANGUAGES.map(([tag, name]) => [tag, name]))
const CODES = new Map(
    LANGUAGES.flatMap(([tag, , codes]) => [tag, ...codes.split(" ")].map(code => [code, tag])).concat([
        ["nb", "no"],
        ["nn", "no"]
    ])
)
const WORDS = new Map(
    LANGUAGES.flatMap(([tag, name, , own = ""]) => [name.toLowerCase(), ...own.split(" ")].map(word => [word, tag])).filter(
        ([word]) => word
    )
)
const without = value =>
    String(value ?? "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()

// The tag that a code is, "eng" and "en" as en, "pt-BR" as pt-BR, or null for one that is no language known here
function tagOf(code) {
    const found = /^([a-z]{2,3})(?:[-_]([a-z]{4}|[a-z]{2}|\d{3}))?$/i.exec(String(code ?? "").trim())
    const tag = found && CODES.get(found[1].toLowerCase())
    if (!tag) return null
    const region = found[2]
    return !region
        ? tag
        : tag + "-" + (region.length === 4 ? region[0].toUpperCase() + region.slice(1).toLowerCase() : region.toUpperCase())
}
// The same of a name of the language too
const named = word => WORDS.get(without(word)) || tagOf(word)
// "English", "Portuguese (BR)", in the language of the user where that is known; null for none
function nameOf(languageTag) {
    const tag = tagOf(languageTag)
    if (!tag) return null
    const [language, region] = tag.split("-")
    const name = ec.l10n.localize(NAMES.get(language))
    return region ? `${name} (${region})` : name
}

;({tagOf, named, nameOf})
