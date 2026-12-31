// Films, series and home videos (service/mantle/media/MediaVideos.js, MediaVideoEditing.js, MediaFilmNames.js, MediaGrouping.js; mr-home plan/design-media.md §4 and §6): what
// names say, versions and subtitles of a film, episodes in their order, what a player is told and who is told it, and corrections with their undo. The files are no films: what
// the media helper would say of them is written here. Run: ./moq test mr-mantle --spec MediaVideos
const prefix = "MVD"
const {id, system, people, library, share, source, libraryOf, itemOf, by, HOME, GROUP, M} = ec.resource
    .script("component://mr-mantle/test/media/MediaFixture.js")
    .fixture({prefix, call, login})
const DISK = "runtime://tmp/spec-media-videos"
const V = "MediaVideoServices."
const films = ec.resource.script("component://mr-mantle/service/mantle/media/MediaFilmNames.js")
const names = ec.resource.script("component://mr-mantle/service/mantle/media/MediaNames.js")
const grouping = ec.resource.script("component://mr-mantle/service/mantle/media/MediaGrouping.js")
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const rows = (entityName, conditions) =>
    Array.from(
        ec.entity
            .find(M + entityName)
            .condition(conditions)
            .orderByKey()
            .list()
    )
const ask = (who, service, parameters = {}) => by(who, HOME, V + service, parameters)
const code = answer => /\b([A-Z]+_[A-Z_]+):/.exec(answer.error || "")?.[1] || answer.error || null
const write = path => ec.resource.getLocationReference(DISK + "/" + path).putText(path)
const scan = () => by("BOB", HOME, "MediaLibraryServices.scan#MediaSource", {mediaSourceId: id("FILMS")})
const videos = (who, parameters = {}) => Array.from(ask(who, "find#Videos", parameters).videoList || [])
const called = title => videos("BOB", {search: title})[0]
const titles = list => list.map(row => row.title).join()
const list = value => Array.from(value || [])
// what the helper would say of a file
const said = (path, values, streams) =>
    system(() => {
        const [file] = rows("MediaFile", {mediaSourceId: id("FILMS"), path})
        const [edition] = rows("MediaEdition", {mediaEditionId: file.mediaEditionId})
        file.setAll({streamsSaid: JSON.stringify({container: "mkv", streams})}).update()
        edition.setAll(values).update()
        const [item] = rows("MediaItem", {mediaItemId: edition.mediaItemId})
        return grouping.partVersions(catalog.placeOf(rows("MediaSource", {mediaSourceId: id("FILMS")})[0]), item, edition)
    })

spec({
    stepwise: true,
    setupSpec() {
        setConf("resource-facade/disk-root[specvideos]@path", ec.factory.getRuntimePath() + "/tmp/spec-media-videos")
        for (const path of [
            "Heat (1995)/Heat (1995) 1080p.mkv",
            "Heat (1995)/Heat (1995) 2160p HDR.mkv",
            "Heat (1995)/Heat (1995).en.srt",
            "Heat (1995)/Subs/2_French.srt",
            "Heat (1995)/Subs/3_English.forced.srt",
            "Up (2009).mp4",
            "Up (2009) Director's Cut.mp4",
            "2026-07-04 Lake.mp4",
            "Lost/Season 1/Lost S01E01.mkv",
            "Lost/Season 1/Lost S01E02 Tabula Rasa.mkv",
            "Lost/Season 1/Lost S01E10.mkv",
            "Lost/Season 2/01 - Man of Science.mkv",
            "Lost/Specials/01 - Recap.mkv"
        ])
            write(path)
        system(() => {
            people()
            const drive = {driveId: id("DRIVE"), driveName: "Film disk", driveKindEnumId: "RdkShared", ownerUserId: id("BOB")}
            call("create#moqui.resource.ResourceDrive", {...drive, rootLocation: "disk://specvideos"})
            library("HOUSE", {organizationPartyId: HOME, mediaKindEnumId: "MlkVideos"})
            share(libraryOf("HOUSE"), "BOB", "Manage")
            share(libraryOf("HOUSE"), GROUP)
            source("FILMS", "HOUSE", id("DRIVE"), {connectedByUserId: id("BOB"), scanEveryMinutes: 60, canWrite: "Y"})
        })
        scan()
    },
    cleanup() {
        ec.message.clearErrors()
    },
    cleanupSpec() {
        ec.resource.makeChangeSet("runtime://tmp").delete("spec-media-videos").commit(null)
    }
})

feature("what names say of films, episodes and subtitles", {
    when() {
        const episode = (path, top = "") => {
            const out = films.episodeOf(path, top)
            return out && [out.seriesName, out.season, films.numberText(out.episode, out.lastEpisode), out.title].join("/")
        }
        const film = path => {
            const {title, releaseYear, versionName} = films.filmOf(path)
            return [title, releaseYear, versionName].join("/")
        }
        const subtitle = path => Object.values(names.subtitleOf(path)).join("/")
        return {episode, film, subtitle}
    },
    then({episode, film, subtitle}) {
        film("Blade.Runner.2049.2017.1080p.BluRay.x264.mkv") == "Blade Runner 2049/2017/1080p"
        film("1917 (2019) 2160p HDR.mkv") == "1917/2019/2160p HDR"
        // a bare year at the end is of the title, but after another one
        film("Wonder Woman 1984.mkv") == "Wonder Woman 1984//" && film("Blade Runner 2049 2017.mkv") == "Blade Runner 2049/2017/"
        film("Heat (1995)/Heat 1995.mkv") == "Heat/1995/" && film("Heat 1995 1080p.mkv") == "Heat/1995/1080p"
        film("Brazil (1985) Director's Cut.mkv") == "Brazil (Director's Cut)/1985/"
        !films.filmOf("Heat (1995)-trailer.mp4").isVersion && !films.filmOf("Gone (1939) cd1.avi").isVersion
        episode("Show.Name.S01E02E03.The.Title.720p.mkv") == "Show Name/1/2-3/The Title"
        episode("tv/Show/Season 2/03 - Rain.mkv", "tv") == "Show/2/3/Rain"
        episode("tv/Show/Specials/Folge 7.mkv", "tv") == "Show/0/7/"
        episode("Show 1x02.avi") == "Show/1/2/" && episode("clip 1920x1080.mp4") == null
        subtitle("a/Film.en.forced.srt") == "Film/en/true/false" && subtitle("a/Film.pt-br.sdh.vtt") == "Film/pt-BR/false/true"
        subtitle("a/Subs/2_English.srt") == "/en/false/false" && subtitle("a/Film.dts.srt") == "Film.dts//false/false"
    }
})

feature(
    "a film is one item with its versions and subtitles, another cut is another film, and a series has its episodes in order",
    {
        when() {
            const {kindList} = ask("BOB", "get#VideoChoices")
            const {seriesList} = ask("CAROL", "find#VideoSeries")
            const heat = called("Heat")
            const one = ask("CAROL", "get#Video", itemOfRow(heat))
            const lost = ask("CAROL", "get#VideoSeries", {mediaSeriesId: seriesList[0].mediaSeriesId})
            return {kindList, seriesList, one, lost, kinds: ["film", "home"].map(kind => titles(videos("CAROL", {kind})))}
        },
        then({kindList, seriesList, one, lost, kinds}) {
            kinds[0] == "Heat,Up,Up (Director's Cut)" && kinds[1] == "2026-07-04 Lake"
            list(kindList).join() == "film,home,episode"
            seriesList.length == 1 && seriesList[0].episodeCount == 5 && seriesList[0].seasonCount == 2
            list(one.versionList)
                .map(row => row.editionName)
                .join() == "1080p,2160p HDR"
            list(one.subtitleList)
                .map(row => row.key)
                .sort()
                .join() == "en,en-forced,fr"
            // Carol only watches: she is not told where the files are
            !("path" in one.versionList[0]) && one.video.mayChange == false
            list(lost.seasonList)
                .map(row => row.season + ":" + list(row.episodeList).map(it => it.episodeText))
                .join(" ") == "1:1,2,10 2:1 0:1"
            lost.seasonList[0].episodeList[0].title == "Lost 1x01" && lost.seasonList[0].episodeList[1].title == "Tabula Rasa"
            lost.series.nextItemId == lost.seasonList[0].episodeList[0].mediaItemId
        }
    }
)
function itemOfRow({mediaItemId}) {
    return {mediaItemId}
}

feature("a version of another length is a film of its own, and one of the same length is not", {
    when() {
        const picture = {index: 0, kind: "video", codec: "h264", codecString: "avc1.640028", width: 1920, height: 1080}
        const sounds = [
            {index: 1, kind: "audio", codec: "ac3", codecString: "ac-3", language: "eng"},
            {index: 2, kind: "audio", codec: "aac", codecString: "mp4a.40.2", language: "fre", title: "Commentary"},
            {index: 3, kind: "subtitle", codec: "subrip", language: "eng"},
            {index: 4, kind: "subtitle", codec: "hdmv_pgs_subtitle", language: "ger"}
        ]
        said("Heat (1995)/Heat (1995) 1080p.mkv", {durationMs: 10200000}, [picture, ...sounds])
        const same = said("Heat (1995)/Heat (1995) 2160p HDR.mkv", {durationMs: 10201000}, [picture])
        const before = videos("BOB", {search: "Heat"}).length
        const source = ask("CAROL", "get#VideoSource", itemOfRow(called("Heat")))
        const other = said("Heat (1995)/Heat (1995) 2160p HDR.mkv", {durationMs: 11000000}, [picture])
        return {before, source, isSame: same.mediaItemId == other.mediaItemId, after: titles(videos("BOB", {search: "Heat"}))}
    },
    then({before, source, isSame, after}) {
        before == 1 && source.versionList.length == 2
        source.versionList[0].video.codec == "avc1.640028" && source.versionList[0].sound.codec == "ac-3"
        list(source.versionList[0].soundList)
            .map(row => row.name)
            .join("/") == "English/French, Commentary"
        // the text in the film counts, a picture of text does not
        list(source.subtitleList).some(row => row.track == 3) && !list(source.subtitleList).some(row => row.track == 4)
        source.placeFile.mediaFileId == source.versionList[0].mediaFileId
        !isSame && after == "Heat,Heat (2160p HDR)"
    }
})

feature("who does not see a video is told nothing of it, and a guest with one episode is told of that one", {
    when() {
        const [first] = videos("BOB", {kind: "episode", orderBy: "added"}).filter(
            row => row.season == "1" && row.episodeText == "2"
        )
        const before = ["get#Video", "get#VideoSource"].map(service => ask("DAN", service, itemOfRow(first)))
        system(() => share({mediaItemId: first.mediaItemId}, "DAN"))
        const source = ask("DAN", "get#VideoSource", itemOfRow(first))
        return {
            before,
            source,
            series: ask("DAN", "find#VideoSeries").seriesList,
            change: code(ask("DAN", "update#Videos", {mediaItemIdList: [first.mediaItemId], title: "Mine"})),
            ofCarol: code(ask("CAROL", "update#Videos", {mediaItemIdList: [first.mediaItemId], title: "Mine"}))
        }
    },
    then({before, source, series, change, ofCarol}) {
        code(before[0]) == "RECORD_UNAVAILABLE" && before[1].reasonCode == "notFound" && !before[1].video
        source.video.title == "Tabula Rasa" && source.versionList.length == 1
        // not of the one after it, nor how many there are
        !source.nextVideo && !source.previousVideo && series[0].episodeCount == 1
        change == "PERMISSION_DENIED" && ofCarol == "PERMISSION_DENIED"
    }
})

feature("a video goes to Assist from one's own library or that of one's household, with the original, and never through a share", {
    when() {
        const [heat] = videos("BOB", {search: "Heat"})
        const forAssist = who => ask(who, "get#VideoForAssist", itemOfRow(heat))
        const bob = forAssist("BOB")
        // Carol sees the library, and may not save its films
        const seen = [forAssist("CAROL"), ask("CAROL", "get#Video", itemOfRow(heat)).video]
        const given = {mayDownload: "Y", showLocation: "Y"}
        system(() => {
            share({mediaItemId: heat.mediaItemId}, "CAROL", "View", given)
            share({mediaItemId: heat.mediaItemId}, "DAN", "View", given)
        })
        const byItem = ["CAROL", "DAN"].map(who => forAssist(who).reasonCode)
        system(() => share(libraryOf("HOUSE"), "CAROL", "View", given))
        const carol = forAssist("CAROL")
        system(() => ec.entity.find(M + "MediaShare").condition(given).deleteAll())
        return {bob, seen, byItem, carol, none: ask("BOB", "get#VideoForAssist", {mediaItemId: "NONE"}).reasonCode}
    },
    then({bob, seen, byItem, carol, none}) {
        bob.location.endsWith("Heat (1995) 1080p.mkv") && bob.title == "Heat"
        bob.subtitleLocation.endsWith("Heat (1995).en.srt")
        seen[0].reasonCode == "notFound" && !seen[0].location && seen[1].title == "Heat" && !seen[1].mayAssist
        // what is shared with them alone they may save, and still show to no model
        byItem.join() == "notFound,notFound"
        carol.location == bob.location
        none == "notFound"
    }
})

feature("what somebody corrects stays, the file has its word again, and an undo puts back what is as it was left", {
    when() {
        const {mediaItemId} = called("Man of Science")
        const mediaItemIdList = [mediaItemId]
        const change = values => ask("BOB", "update#Videos", {mediaItemIdList, ...values})
        const state = () => {
            const {title, season, episodeText, seriesName, releaseYear} = ask("BOB", "get#Video", {mediaItemId}).video
            return [title, releaseYear, seriesName, season, episodeText].join("/")
        }
        const out = change({title: "Science", releaseYear: 2005, season: 3, episodeText: "4-5"})
        const corrected = state()
        change({title: "Faith"})
        const undone = ask("BOB", "update#Videos", {backList: out.undoList})
        const left = state()
        change({fileFieldList: ["title"]})
        const ofFile = state()
        change({seriesName: ""})
        const alone = [state(), called("Man of Science").kind].join()
        const wrong = ["season", "episodeText"].map(name => code(change({seriesName: "Lost", [name]: "x"})))
        return {corrected, undone, left, ofFile, alone, wrong}
    },
    then({corrected, undone, left, ofFile, alone, wrong}) {
        corrected == "Science/2005/Lost/3/4-5"
        left == "Faith//Lost/2/1" && undone.leftCount == 1
        ofFile == "Man of Science//Lost/2/1"
        alone == "Man of Science////,film"
        list(wrong).join() == "NUMBER_UNKNOWN,EPISODE_UNKNOWN"
    }
})

feature("a place is that of the film, and is finished in the last part of it", {
    when() {
        const {placeFile, video} = ask("CAROL", "get#VideoSource", itemOfRow(called("Heat")))
        const save = (offsetMs, baseRevision) =>
            by("CAROL", HOME, "MediaProgressServices.save#MediaProgress", {
                ...placeFile,
                offsetMs,
                baseRevision,
                deviceKey: "one",
                savedAt: offsetMs
            })
        const {revision} = save(5100000, 0)
        const half = videos("CAROL", {search: "Heat"})[0]
        save(9800000, revision)
        const all = videos("CAROL", {search: "Heat"})[0]
        return {video, half, all, ofBob: called("Heat")}
    },
    then({video, half, all, ofBob}) {
        video.fraction == null && half.fraction == 0.5 && !half.isFinished
        all.isFinished == true && ofBob.fraction == null
    }
})

feature("a version is kept only by who manages the library, and only when there is one", {
    expect() {
        const film = itemOfRow(called("Heat"))
        code(ask("CAROL", "keep#VideoVersion", film)) == "PERMISSION_DENIED"
        code(ask("BOB", "keep#VideoVersion", film)) == "NO_COPY"
    }
})

const versions = title =>
    list(ask("BOB", "get#Video", itemOfRow(called(title))).versionList)
        .map(row => row.editionName)
        .join()
const rename = (from, to) => ec.resource.getLocationReference(DISK + "/" + from).move(DISK + "/" + to)
feature("a file that was renamed is called as it says now, and what comes in its old place is another film", {
    when() {
        const [from, to] = ["Up (2009).mp4", "Upside Down (2012).mp4"]
        rename(from, to)
        // as Files tells of it
        const change = {kind: "move", fromPath: from, toPath: to}
        system(() => call("mantle.media.MediaWorkServices.follow#DriveChange", {driveId: id("DRIVE"), change}))
        const {title, releaseYear} = called("Upside")
        rename("Lost/Season 1/Lost S01E10.mkv", "Lost/Season 1/Lost S01E11.mkv")
        scan()
        write("Lost/Season 1/Lost S01E10.MKV")
        rename("Lost", "Lost (2004)")
        scan()
        const {seriesList} = ask("BOB", "find#VideoSeries")
        const {seasonList} = ask("BOB", "get#VideoSeries", {mediaSeriesId: seriesList[0].mediaSeriesId})
        const [{episodeList}] = seasonList
        return {
            film: [title, releaseYear].join("/"),
            series: list(seriesList)
                .map(row => row.seriesName)
                .join(),
            episodes: list(episodeList)
                .map(row => row.episodeText + ":" + row.title)
                .join(),
            versions: versions("Lost (2004) 1x10")
        }
    },
    then({film, series, episodes, versions}) {
        film == "Upside Down/2012"
        series == "Lost (2004)"
        episodes == "1:Lost (2004) 1x01,2:Tabula Rasa,10:Lost (2004) 1x10,11:Lost (2004) 1x11"
        versions == ""
    }
})

feature("a version is parted from its film and joined again, and none joins a film that somebody corrected", {
    when() {
        const part = (service, parameters) => by("BOB", HOME, "MediaItemServices." + service, parameters)
        const film = name => "Rain/Rain (2012) " + name + ".mkv"
        for (const name of ["1080p", "720p"]) write(film(name))
        write("Rain/Rain (2012).en.srt")
        scan()
        const {mediaItemId} = called("Rain")
        const [, other] = list(ask("BOB", "get#Video", {mediaItemId}).versionList)
        const refused = code(by("CAROL", HOME, "MediaItemServices.separate#MediaEdition", {mediaEditionId: other.mediaEditionId}))
        const parted = part("separate#MediaEdition", {mediaEditionId: other.mediaEditionId})
        const apart = titles(videos("BOB", {search: "Rain"}))
        part("join#MediaEditions", {mediaItemId, fromMediaItemId: parted.mediaItemId, holds: parted.wasHeld})
        write(film("576p"))
        scan()
        const together = versions("Rain")
        // the main one goes for good, and the subtitles stay with the film
        system(() => catalog.dropFiles(rows("MediaFile", {mediaSourceId: id("FILMS"), path: film("1080p")})))
        ec.resource.makeChangeSet(DISK).delete(film("1080p")).commit(null)
        const {subtitleList, versionList} = ask("BOB", "get#Video", {mediaItemId})
        ask("BOB", "update#Videos", {mediaItemIdList: [mediaItemId], title: "Rain at Sea"})
        write(film("480p"))
        scan()
        return {
            refused,
            apart,
            together,
            left: [versionList.length, subtitleList.length].join(),
            corrected: titles(videos("BOB", {search: "Rain"}))
        }
    },
    then({refused, apart, together, left, corrected}) {
        refused == "PERMISSION_DENIED"
        apart == "Rain,Rain (720p)"
        together == "1080p,720p,576p"
        left == "2,1"
        corrected == "Rain,Rain at Sea"
    }
})
