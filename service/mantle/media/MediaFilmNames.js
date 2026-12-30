// What the names of a film's file and of its folders say of it (mr-home plan/design-media.md §4, Grouping): the title and the year, whether it is another version of
// a film, and of an episode its series, its season and its number. Of paths alone: nothing is read here. The file's own tags and then a person correct it
// (MediaDetails.js, MediaVideos.js). CC0 plus patent grant.
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const {clip, folderOf, nameOf, stemOf} = names

// "Show.Name" and "Show_Name" as words; dots stay in a name that has spaces
const words = value => {
    const text = String(value ?? "").replace(/_+/g, " ")
    return clip((/ /.test(text.trim()) ? text : text.replace(/\.+/g, " ")).replace(/^[-. ]+|[-. ]+$/g, ""))
}
const foldersOf = (path, top) =>
    folderOf(path)
        .slice(top ? top.length + 1 : 0)
        .split("/")
        .filter(Boolean)

// ----- a version -----
// What names say of how a film was made, from which on they say nothing of the film
const SIZE = "4320p|2160p|1440p|1080[pi]|720p|576[pi]|480[pi]|8k|4k|uhd"
const RANGE = "hdr10\\+|hdr10|hdr|dolby[ ._-]?vision"
const MADE = "blu-?ray|bdrip|brrip|web-?dl|web-?rip|hdtv|dvd-?rip|remux|x26[45]|h[ .]?26[45]|hevc|xvid|divx"
const EDGE = "(?:^|[ ._\\-[(])"
const QUALITY = new RegExp(EDGE + "(?:" + [SIZE, RANGE, MADE].join("|") + ")(?=$|[ ._\\-\\])])", "i")
const token = part => new RegExp(EDGE + "(" + part + ")(?=$|[ ._\\-\\])])", "i")
const CUTS =
    /\b(director'?s[ ._]cut|final[ ._]cut|extended(?:[ ._](?:cut|edition|version))?|theatrical[ ._](?:cut|version|release)|unrated|special[ ._]edition)\b|\{edition-([^{}]{1,60})\}/i
// "2160p HDR" of a version, by which a person tells it from another; null for a name that says nothing of it
function versionOf(stem) {
    const [size, range, made] = [SIZE, RANGE, MADE].map(part => token(part).exec(stem)?.[1])
    const said = size || range ? [size, range].filter(Boolean) : made ? [made] : []
    return said.length ? said.map(part => (/^\d+[pi]$/i.test(part) ? part.toLowerCase() : part.toUpperCase())).join(" ") : null
}
// The text of a stem before what says how it was made
const beforeQuality = stem => {
    const at = QUALITY.exec(stem)?.index
    return at > 0 ? stem.slice(0, at) : stem
}

// ----- a film -----
// A trailer or a scene beside a film is a video of its own
const EXTRA = /[-._ ](trailer|sample|teaser|featurette|deleted|deletedscene|behindthescenes|interview|scene|short|extra)\d*$/i
const EXTRAS = /^(trailers?|samples?|extras?|featurettes|deleted scenes|behind the scenes|interviews|scenes|shorts|bonus)$/i
const PIECE = /[ ._-]+(?:cd|dis[ck]|part|pt)[ ._-]?(\d{1,2})$/i
// A bare year that ends the name with nothing after it may be of the title, as in "Wonder Woman 1984.mkv": it is the film's where another year comes before it ("Blade Runner 2049
// 2017.mkv"), or where its folder has it too ("Heat (1995)/Heat 1995.mkv")
const ENDS_IN_YEAR = /(?:^|[ ._])(?:19|20)\d\d$/
function bareYear(path, stem, bare) {
    const found = /^(.+)[ ._]((?:19|20)\d\d)(?:[ ._].*)?$/.exec(bare)
    const isLast = !!found && stem.length === found[1].length + 5
    const isSaid = isLast && (ENDS_IN_YEAR.test(found[1]) || nameOf(folderOf(path)).includes(`(${found[2]})`))
    return isLast && !isSaid ? null : found
}
const isYear = year => year >= 1880 && year <= new Date().getUTCFullYear() + 1
// Film (2010).mkv, Film.2010.1080p.mkv: {title, releaseYear, versionName, isVersion}. isVersion: a file of the same title and year is this film too. One that is a part of a film,
// an extra or another cut of it is not that
function filmOf(path) {
    const stem = stemOf(nameOf(path))
    const bare = beforeQuality(stem)
    const found = /^(.+?)[ ._]*[([]((?:18|19|20)\d\d)[)\]]/.exec(stem) || bareYear(path, stem, bare)
    const isFound = !!found && isYear(Number(found[2]))
    const [, cut, edition] = CUTS.exec(stem) || []
    const piece = PIECE.exec(isFound ? stem.slice(found[1].length) : bare)
    const isExtra = EXTRA.test(stem) || EXTRAS.test(nameOf(folderOf(path)))
    const base = words(
        isFound
            ? found[1]
            : isExtra
              ? stem
              : bare
                    .replace(PIECE, "")
                    .replace(CUTS, "")
                    .replace(/[ ._-]*[([]*$/, "")
    )
    const more = [
        edition || (cut && words(cut.replace(/[._]/g, " "))),
        piece && Number(piece[1]),
        isExtra && isFound && words(EXTRA.exec(stem)?.[1] || nameOf(folderOf(path)))
    ].filter(Boolean)
    return {
        title: clip([base || stem, ...more.map(part => `(${part})`)].join(" ")),
        releaseYear: isFound ? Number(found[2]) : null,
        versionName: versionOf(stem),
        isVersion: !piece && !isExtra
    }
}

// ----- an episode -----
const SEASON = /^(?:(.+?)[ ._-]+)?(?:season|series|staffel|saison|temporada|stagione|seizoen|s)[ ._-]*(\d{1,2})(?:[ ._([-].*)?$/i
const SPECIALS = /^(?:specials?|season[ ._-]*0+)$/i
const NUMBERED = /(?:^|[ ._\-[(])s(\d{1,2})[ ._-]?e(\d{1,3})((?:(?:[ ._-]?e|-)\d{1,3}(?![\dpi]))*)/i
const CROSSED = /(?:^|[ ._\-[(])(\d{1,2})x(\d{2,3})((?:-(?:\d{1,2}x)?\d{2,3}(?!\d))?)(?=$|[ ._\-\])])/i
const IN_SEASON = /^(?:(?:e|ep|episode|folge|episodio)[ ._-]*)?(\d{1,3})(?=$|[ ._\-\])])/i
const lastOf = more => Number(/(\d{1,3})$/.exec(more || "")?.[1]) || null
// "Show/Season 1/02 - Title.mkv", "Show.S01E02E03.Title.1080p.mkv", "Show 1x02.avi": {seriesName, season, episode, lastEpisode, title, versionName}, or null for what is no episode.
// The series is that of the folder above its season, else what the file's name begins with, else its folder. Season 0 has the specials. isSure: by a name with both numbers alone
function episodeOf(path, top, {isSure = false} = {}) {
    const stem = stemOf(nameOf(path))
    const folders = foldersOf(path, top)
    const own = folders.at(-1) || ""
    const isSpecials = SPECIALS.test(own)
    const folder = isSpecials ? [own, null, 0] : SEASON.exec(own)
    const numbered = NUMBERED.exec(stem) || CROSSED.exec(stem)
    const plainOne = !numbered && folder && !isSure ? IN_SEASON.exec(stem) : null
    const found = numbered || plainOne
    if (!found) return null
    const start = numbered ? words(stem.slice(0, numbered.index)) : null
    const seriesName = folder ? words(folder[1]) || words(folders.at(-2)) || start : start || words(own)
    if (!seriesName) return null
    const season = Number(numbered ? numbered[1] : folder[2])
    const episode = Number(numbered ? numbered[2] : plainOne[1])
    const last = numbered ? lastOf(numbered[3]) : null
    const rest = stem.slice(found.index + found[0].length)
    const isOnlyMade = QUALITY.exec(rest)?.index === 0
    return {
        seriesName,
        season,
        episode,
        lastEpisode: last > episode ? last : null,
        title: isOnlyMade ? null : words(beforeQuality(rest)),
        versionName: versionOf(rest),
        isVersion: !EXTRA.test(stem)
    }
}
// How an episode without a title is called: "Show 1x02"
const numberText = (episode, lastEpisode) => [episode, lastEpisode].filter(value => value != null).join("-")
const calledAs = ({seriesName, season, episode, lastEpisode}) => {
    const numbers = [episode, lastEpisode].filter(value => value != null).map(value => String(value).padStart(2, "0"))
    return clip(`${seriesName} ${season == null ? "" : season + "x"}${numbers.join("-")}`)
}

;({filmOf, episodeOf, versionOf, numberText, calledAs, words})
