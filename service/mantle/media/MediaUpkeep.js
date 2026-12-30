// The nightly work on the catalog of Media (mr-home plan/design-media.md §4, Jobs; MediaWorkServices.xml): which files of a library have the same content, and
// what was disconnected a month ago. Runs as the system; log lines have ids alone. CC0 plus patent grant.
const catalog = ec.resource.script("component://mr-mantle/service/mantle/media/MediaCatalog.js")
const scans = ec.resource.script("component://mr-mantle/service/mantle/media/MediaScan.js")
const details = ec.resource.script("component://mr-mantle/service/mantle/media/MediaDetails.js")
const {find, one, rows, toMillis} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const {M, SOURCE, FILE, ITEM, apart, join} = catalog
const KEPT_DAYS = 30
const DAY = 24 * 3600000

// hash_MediaFiles_daily. Only files with one quick tag can be the same, so nothing else is read whole
function hash() {
    const until = Date.now() + scans.setting("hash-seconds", 1) * 1000
    const cf = ec.entity.conditionFactory
    const failed = new Set()
    let hashedCount = 0
    let last = null
    for (;;) {
        const query = find(M + "MediaFileSame", {statusId: "MfilPresent", fileRoleEnumId: "MfrContent"})
            .condition("sourceStatusId", "in", ["MsoActive", "MsoPaused"])
            .condition("quickTag", last ? "greater" : "is-not-null", last)
            .havingCondition(cf.makeCondition("fileCount", "greater", 1))
            .selectField("mediaLibraryId,quickTag,fileCount,hashCount")
            .orderBy("quickTag,mediaLibraryId")
        const groups = Array.from(query.limit(500).list())
        if (!groups.length) return {hashedCount, isDone: true}
        for (const {mediaLibraryId, quickTag, fileCount, hashCount} of groups) {
            if (Number(fileCount) === Number(hashCount)) continue
            const sources = rows(SOURCE, {mediaLibraryId}).map(row => row.mediaSourceId)
            const files = rows(FILE, {quickTag, contentHash: null, statusId: "MfilPresent"}).filter(
                file => sources.includes(file.mediaSourceId) && !failed.has(file.mediaFileId)
            )
            for (const file of files) {
                if (Date.now() > until) return {hashedCount, isDone: false}
                if (hashFile(file)) hashedCount++
                else failed.add(file.mediaFileId)
            }
        }
        // the last tag may go on in another library on the next page, which the next night has
        last = groups.at(-1).quickTag
    }
}
function hashFile({mediaFileId, mediaSourceId, path, contentTag}) {
    try {
        const place = catalog.placeOf(one(SOURCE, {mediaSourceId}))
        const location = join(place.root, path)
        const contentHash = ec.resource.digest(location)
        // while it was read it may have been written
        if (!contentHash || catalog.fileAt(location)?.tag !== contentTag) return false
        return apart(() => {
            const row = find(FILE, {mediaFileId}).forUpdate(true).one()
            if (row?.contentTag !== contentTag) return false
            row.setAll({contentHash}).update()
            return true
        })
    } catch (error) {
        ec.logger.warn(`Media file ${mediaFileId} could not be read whole: ${catalog.told(error)}`)
        return false
    }
}

// clean_MediaCatalog_daily
function clean() {
    const cf = ec.entity.conditionFactory
    const before = new Date(Date.now() - KEPT_DAYS * DAY)
    let droppedCount = 0
    const old = Array.from(
        find(SOURCE, {statusId: "MsoDisconnected"})
            .condition(cf.makeCondition("disconnectedDate", "less", before))
            .orderByKey()
            .list()
    )
    for (const {mediaSourceId} of old)
        try {
            droppedCount += dropSource(mediaSourceId, before)
        } catch (error) {
            ec.logger.error(
                `Media source ${mediaSourceId}, disconnected a month ago, is still in the catalog: ${catalog.told(error)}`
            )
        }
    followHouseholds()
    try {
        apart(() => ec.resource.script("component://mr-mantle/service/mantle/media/MediaCollections.js").clean())
    } catch (error) {
        ec.logger.error(`Deleted albums are still in the catalog: ${catalog.told(error)}`)
    }
    try {
        apart(() => ec.resource.script("component://mr-mantle/service/mantle/media/MediaDrives.js").renameLibraryDrives())
    } catch (error) {
        ec.logger.error(`Drives of media libraries have the names they had: ${catalog.told(error)}`)
    }
    try {
        ec.resource.script("component://mr-mantle/service/mantle/media/MediaAudiobookTurns.js").clean()
    } catch (error) {
        ec.logger.error(`What albums and books were before is still in the catalog: ${catalog.told(error)}`)
    }
    try {
        const emptied = find(ITEM).condition("emptiedDate", "less", new Date(Date.now() - DAY))
        const ids = Array.from(emptied.selectField("mediaItemId").list(), row => row.mediaItemId)
        for (const part of catalog.slices(ids)) apart(() => dropEmptied(part))
    } catch (error) {
        ec.logger.error(`Albums and songs that nothing is of any more are still in the catalog: ${catalog.told(error)}`)
    }
    try {
        apart(() => ec.resource.script("component://mr-mantle/service/mantle/media/MediaBookmarks.js").clean())
    } catch (error) {
        ec.logger.error(`Bookmarks that were taken away, and places kept for a year, are still there: ${catalog.told(error)}`)
    }
    return {droppedCount, queuedCount: details.requeueWaiting()}
}
// Albums that a correction left without songs, and songs that are the parts of a book, which no undo had back
function dropEmptied(ids) {
    const items = Array.from(find(ITEM).condition("mediaItemId", "in", ids).orderByKey().forUpdate(true).list())
    const empty = items.filter(({mediaItemId, emptiedDate}) => emptiedDate && !rows(ITEM, {parentItemId: mediaItemId}).length)
    catalog.dropItems(empty.map(item => item.mediaItemId))
}
// With start#MediaScans, each minute: an offer that counts no more, as somebody has a drive in or around its folder since, is told of once, to who made it and to who
// manages a library with a folder by it. No notice says that there is a drive but the one to who runs the server, and none whose
function followOffers() {
    const {offerCounts} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaAccess.js")
    const {currentOffers} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaLibraries.js")
    const isChanged = offer => offerCounts(offer) === !!offer.stoppedDate
    for (const row of currentOffers({})) {
        const {mediaSourceOfferId} = row
        try {
            if (!isChanged(row)) continue
            apart(() => {
                const offer = find(M + "MediaSourceOffer", {mediaSourceOfferId})
                    .forUpdate(true)
                    .one()
                if (!offer || !isChanged(offer)) return
                const isStopped = !offer.stoppedDate
                offer.setAll({stoppedDate: isStopped ? catalog.now() : null}).update()
                if (isStopped) tellStopped(offer)
            })
        } catch (error) {
            ec.logger.error(`Media offer ${mediaSourceOfferId} was not looked at: ${catalog.told(error)}`)
        }
    }
}
function tellStopped({mediaSourceOfferId, organizationPartyId, offeredByUserId}) {
    const {tell} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaPeople.js")
    const {managersOf} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaShares.js")
    tell("MediaOfferStopped", offeredByUserId ? [offeredByUserId] : [], {mediaSourceOfferId})
    const used = rows(SOURCE, {mediaSourceOfferId}).filter(source => source.statusId !== "MsoDisconnected")
    for (const mediaLibraryId of new Set(used.map(source => source.mediaLibraryId)))
        tell("MediaFolderStopped", managersOf(mediaLibraryId, organizationPartyId), {organizationPartyId, mediaLibraryId})
}
// A library whose managers' shares ran out, or their accounts closed, has one again, as when somebody leaves (MediaPeople.js)
function followHouseholds() {
    const {settle} = ec.resource.script("component://mr-mantle/service/mantle/media/MediaPeople.js")
    const query = find(catalog.LIBRARY).condition("organizationPartyId", "is-not-null", null)
    const ids = Array.from(query.selectField("organizationPartyId").distinct(true).list(), row => row.organizationPartyId)
    for (const organizationPartyId of ids)
        try {
            apart(() => settle(organizationPartyId))
        } catch (error) {
            ec.logger.error(`The media libraries of household ${organizationPartyId} were not looked at: ${catalog.told(error)}`)
        }
}
function dropSource(mediaSourceId, before) {
    let count = 0
    const [row] = rows(SOURCE, {mediaSourceId})
    if (row) catalog.rehome(row.mediaLibraryId)
    for (;;) {
        const isMore = apart(() => {
            const source = find(SOURCE, {mediaSourceId}).forUpdate(true).one()
            // connected again meanwhile
            if (source?.statusId !== "MsoDisconnected" || !(toMillis(source.disconnectedDate) < before.getTime())) return false
            const files = Array.from(find(FILE, {mediaSourceId}).orderByKey().limit(200).list())
            catalog.dropFiles(files)
            count += files.length
            return files.length > 0
        })
        if (!isMore) break
    }
    // albums and others with no file of their own
    const isEmpty = ({mediaItemId}) =>
        !rows(M + "MediaEdition", {mediaItemId}).length && !rows(ITEM, {parentItemId: mediaItemId}).length
    const left = rows(ITEM, {mediaSourceId}).filter(isEmpty)
    if (left.length) apart(() => catalog.dropItems(left.map(item => item.mediaItemId)))
    return count
}

;({hash, hashFile, clean, followOffers})
