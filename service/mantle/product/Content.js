// Typed catalog content uses the resource facade's version store, never a parallel file store.
const helper = () => ec.resource.script("component://mr-mantle/service/mantle/product/MethodPolicy.js")
const find = (n, p = {}) => helper().find(n, p),
    one = (n, p) => helper().one(n, p),
    rows = (n, p = {}) => helper().rows(n, p),
    map = r => helper().map(r),
    call = (n, p = {}) => helper().call(n, p),
    ms = v => helper().ms(v),
    pick = (p, f) => helper().pick(p, f)
const personCall = () => ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js").personCall()
const fileKinds = () => ec.resource.script("component://mr-mantle/service/mantle/record/FileKinds.js")
// what an editor gives of a document, and with it what translations and sized images record of the one they came from
const editable = ["description", "locale", "productStoreId", "productFeatureId", "fromDate", "thruDate", "sequenceNum"]
const metadata = [
    ...editable,
    "sourceProductContentId",
    "sourceProductCategoryContentId",
    "reviewedSourceRevision",
    "reviewedByUserId",
    "reviewedDate"
]
// The kind of record a content call is of (G:B2-3): recordKind decides when it is given, and an id of the other kind is
// refused; without it the ids decide, and ids of both kinds are refused, so a category's content is never changed
// through a product's call or the other way round.
function config(p) {
    if (p.recordKind && !["product", "category"].includes(p.recordKind))
        throw new Error("Choose a product or a category")
    const productIds = !!p.productContentId || !!p.productId,
        categoryIds = !!p.productCategoryContentId || !!p.productCategoryId,
        category = p.recordKind ? p.recordKind === "category" : categoryIds
    if (category ? productIds : categoryIds)
        throw new Error("Catalog content is of a product or of a category: name the one record")
    return category
        ? {
              kind: "category",
              entity: "mantle.product.category.ProductCategoryContent",
              id: "productCategoryContentId",
              owner: "productCategoryId",
              master: "mantle.product.category.ProductCategory",
              type: "categoryContentTypeEnumId",
              enumType: "ProductCategoryContentType",
              source: "sourceProductCategoryContentId",
              folder: "productCategory",
              noun: "ProductCategoryContent"
          }
        : {
              kind: "product",
              entity: "mantle.product.ProductContent",
              id: "productContentId",
              owner: "productId",
              master: "mantle.product.Product",
              type: "productContentTypeEnumId",
              enumType: "ProductContentType",
              source: "sourceProductContentId",
              folder: "product",
              noun: "ProductContent"
          }
}
function access(p, edit = false) {
    const c = config(p),
        permissions = ec.resource.script("component://mr-mantle/service/mantle/product/ProductAccess.js"),
        canEdit = permissions.has("PRODUCT_CATALOG_EDIT"),
        s = call("mantle.product.ProductServices.get#CatalogOwnerScope")
    if ((!permissions.has("PRODUCT_CATALOG_VIEW") && !canEdit) || (edit && !canEdit))
        throw new Error("Catalog content " + (edit ? "edit" : "read") + " authority is required")
    const owner = p[c.owner] ? one(c.master, {[c.owner]: p[c.owner]}) : null
    if (p[c.owner] && (!owner || (!s.systemAdmin && !s.ownerPartyIds.includes(owner.ownerPartyId || "_NA_"))))
        throw new Error("Catalog content owner is not available")
    if (edit && owner && (!owner.ownerPartyId || owner.ownerPartyId === "_NA_") && !s.systemAdmin)
        throw new Error("Shared catalog content requires system administration")
    return Object.assign({}, s, {
        canEdit: canEdit && (!owner || (owner.ownerPartyId && owner.ownerPartyId !== "_NA_") || s.systemAdmin),
        config: c,
        owner
    })
}
const downloadLocationRefused = "A download's file is kept in its product's content folder: upload the file, a location is not taken"
// the text types Shop publishes (a product's name and descriptions): their file too is only in the product's folder (SEC-PSS-82)
const shopTextTypes = ["PcntProductName", "PcntDescription", "PcntDescriptionLong"]
const textLocationRefused = "A product's name or description is kept in its product's content folder: enter the text, a location is not taken"
// The folders the content of a catalog record may be under: the content root first, then the one for large files, the default last
const contentRoots = () =>
    [
        ec.factory.getConfValue("mantle@content-root"),
        ec.factory.getConfValue("mantle@content-large-root"),
        "dbresource://mantle/content"
    ].filter(Boolean)
function owned(row, c, location = row.contentLocation) {
    const value = String(location || ""),
        roots = contentRoots()
    // no step out of the folder: a .. segment, a backslash or an encoded dot, slash or backslash (as ShopCatalog's image rule)
    return (
        !/(?:^|[\/\\])\.\.(?:[\/\\]|$)|\\|%2e|%2f|%5c/i.test(value) &&
        roots.some(root => value.startsWith(String(root).replace(/\/+$/, "") + "/" + c.folder + "/" + row[c.owner] + "/"))
    )
}
// every other type, a category's included (SEC-BAP-138): a location a caller gives is only the record's own content folder
const locationRefused = "A catalog document's file is kept in its record's content folder: upload the file or enter the text, a location is not taken"
// Why a caller-given location of a content type is refused, or null when it is the record's own folder (create#, update)
function locationRefusal(row, c, location) {
    if (!location || owned(row, c, location)) return null
    const type = row[c.type]
    return c.kind === "product" && type === "PcntDownload"
        ? downloadLocationRefused
        : c.kind === "product" && shopTextTypes.includes(type)
          ? textLocationRefused
          : locationRefused
}
// Whether a staff screen may stream or show a row's file (mr-marble's Catalog downloads and views, BOSS's record files and
// product copy): its record's own folder, or an image file in a component (the demo's images) or under a content root (another
// record's folder: a copy's or a shared image), never another location (a conf file, runtime://, file:, http, or a
// dbresource:// path outside the content roots) a row was written with before SEC-BAP-138.
function served(row, c) {
    if (owned(row, c)) return true
    const location = String(row.contentLocation || "")
    const roots = contentRoots()
        .map(root => String(root).replace(/\/+$/, "") + "/")
    return (
        (location.startsWith("component://") || roots.some(root => location.startsWith(root))) &&
        !/(?:^|[\/\\])\.\.(?:[\/\\]|$)|\\|%2e|%2f|%5c/i.test(location) &&
        /\.(?:png|jpe?g|gif|webp)$/i.test(location)
    )
}
function reference(row, c) {
    if (!owned(row, c)) throw new Error("Copy this resource through an authorized drive before opening or editing it")
    return ec.resource.getLocationReference(row.contentLocation)
}
function revision(row, c) {
    let resourceVersion = null
    if (owned(row, c)) {
        const ref = ec.resource.getLocationReference(row.contentLocation)
        resourceVersion = ref.exists && ref.supportsVersion() ? ref.getCurrentVersion()?.versionName : null
    }
    return helper().fingerprint({metadata: map(row), resourceVersion})
}
function get(p, edit = false, lock = false) {
    const c = config(p),
        id = p[c.id] || p.contentId,
        row = id
            ? lock
                ? find(c.entity, {[c.id]: id})
                      .forUpdate(true)
                      .one()
                : one(c.entity, {[c.id]: id})
            : null
    if (!row) throw new Error("Catalog document is not available")
    if (p[c.owner] && p[c.owner] !== row[c.owner]) throw new Error("Document belongs to another catalog record")
    const a = access(Object.assign({}, p, {[c.owner]: row[c.owner]}), edit)
    return {row: map(row), c, a}
}
// A file's name as one name in its folder (RecordContent.js fileName), without the path an upload may give with it
function safeName(name) {
    const last = String(name || "")
        .split(/[\\/]/)
        .at(-1)
    return ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js").fileName(last || "document.txt")
}
// The file of a product's document (location) copied for another product's row: into that product's own folder, content_<the row's
// id>, where its text is edited and Shop reads it, under the root the file is under (images are under the large one). Answers the
// copy's place, or null when the file is not there.
function copyFile(location, productId, productContentId) {
    const source = ec.resource.getLocationReference(location)
    if (!source.exists) return null
    const bare = value => String(value).replace(/\/+$/, "")
    const root = contentRoots().map(bare).find(value => String(location).startsWith(value + "/product/")) || bare(contentRoots()[0])
    const target = root + "/product/" + productId + "/content_" + productContentId + "/" + safeName(String(location).split("/").pop())
    if (!owned({productId}, config({}), target)) throw new Error(ec.l10n.localize("A copied file's place is not its product's folder"))
    const stream = source.openStream()
    try {
        ec.resource.getLocationReference(target).putStream(stream)
    } finally {
        if (stream) stream.close()
    }
    return target
}
// The feature and store a document is limited to are ones the editor reads (a: access's answer).
function requireLinks(p, a) {
    if (p.productFeatureId) {
        const feature = one("mantle.product.feature.ProductFeature", {productFeatureId: p.productFeatureId})
        if (!feature || (!a.systemAdmin && !a.ownerPartyIds.includes(feature.ownerPartyId || "_NA_")))
            throw new Error("Content feature is not available")
    }
    if (p.productStoreId) {
        const store = one("mantle.product.store.ProductStore", {productStoreId: p.productStoreId})
        if (!store || (!a.systemAdmin && !a.organizationPartyIds.includes(store.organizationPartyId)))
            throw new Error("Content store is not available")
    }
}
// A person's own call (EntityLib.personCall) of ProductServices' create#, update# and save#...File of a kind of record (config)
// asks this first, from the service's actions: the document is of a record whose content they edit, as store#CatalogContent
// asks, and the feature and store it is limited to are ones they read.
function requireEdit(p, kind) {
    if (!personCall()) return
    const named = Object.assign({}, p, {recordKind: kind})
    const a = named[config(named).id] ? get(named, true).a : access(named, true)
    if (!a.owner) throw new Error("Choose a catalog record")
    requireLinks(named, a)
}
// What a new document takes from the call: on a person's what an editor gives, its author being the caller; a service's all.
function given(p, kind) {
    if (!personCall()) return p
    const c = config({recordKind: kind})
    return pick(p, [...editable, c.type, c.owner, "contentLocation"])
}
// A document's text, by the malware scan as a file: its name may be the person's. An uploaded one was scanned as it arrived.
function checkText(p) {
    if (p.contentFile?.size > 0 || !p.contentText) return
    ec.resource
        .script("component://framework/service/org/moqui/resource/MalwareScan.js")
        .check([{content: String(p.contentText), fileName: safeName(p.filename || "content.html")}], "a product's document")
}
function retainConflict(row, c, p, currentRevision) {
    const id = ec.entity.sequencedIdPrimary("mantle.product.ContentEditConflict", 0, 50),
        file = p.contentFile,
        hasFile = file && file.size > 0,
        hasText = p.contentText != null,
        filename = hasFile ? safeName(file.getName()) : "submitted.txt",
        location =
            (ec.factory.getConfValue("mantle@content-root") || "dbresource://mantle/content") +
            "/" +
            c.folder +
            "/" +
            row[c.owner] +
            "/conflicts/" +
            id +
            "/" +
            filename
    if (hasFile) {
        fileKinds().check(filename, file)
        const stream = file.getInputStream()
        try {
            ec.resource.getLocationReference(location).putStream(stream)
        } finally {
            stream.close()
        }
    } else if (hasText) ec.resource.getLocationReference(location).putText(String(p.contentText))
    call("create#mantle.product.ContentEditConflict", {
        contentEditConflictId: id,
        recordEntityName: c.entity,
        recordId: row[c.id],
        expectedRevision: p.expectedRevision,
        currentRevision,
        draftLocation: hasFile || hasText ? location : null,
        submittedMetadataJson: JSON.stringify(pick(p, [...metadata, c.type, "contentLocation", "filename"])),
        submittedByUserId: ec.user.userId,
        submittedDate: ec.user.nowTimestamp
    })
    return {conflict: true, contentEditConflictId: id, currentRevision, [c.id]: row[c.id], contentId: row[c.id]}
}
// Shared by both legacy update services. Legacy callers may omit the token; all new editors require it.
function update(p, category = false) {
    checkText(p)
    const c = config(Object.assign({}, p, {recordKind: category ? "category" : "product"})),
        row = map(
            find(c.entity, {[c.id]: p[c.id]})
                .forUpdate(true)
                .one()
        )
    if (!row[c.id]) throw new Error("Catalog document is not available")
    if (p[c.owner] && p[c.owner] !== row[c.owner]) throw new Error("A content record cannot move to another catalog record")
    const currentRevision = revision(row, c)
    if (p.requireRevision && !p.expectedRevision) throw new Error("Review the current document revision before saving")
    if (p.expectedRevision && p.expectedRevision !== currentRevision) return retainConflict(row, c, p, currentRevision)
    const dated = Object.assign({}, row, pick(p, ["fromDate", "thruDate"]))
    if (dated.fromDate && dated.thruDate && ms(dated.thruDate) <= ms(dated.fromDate))
        throw new Error("Content end must follow its start")
    const fields = personCall() ? editable : metadata
    const data = Object.assign(pick(p, [...fields, c.type, "contentLocation"]), {[c.id]: row[c.id]}),
        file = p.contentFile,
        hasFile = file && file.size > 0
    if (hasFile && !owned(row, c)) {
        const uploaded = call("mantle.product.ProductServices.save#" + c.noun + "File", {
            [c.id]: row[c.id],
            [c.owner]: row[c.owner],
            contentFile: file,
            saveContentLocation: false
        })
        data.contentLocation = uploaded.contentLocation
    } else if (hasFile || p.contentText != null) {
        const ref = reference(row, c)
        if (hasFile) {
            const name = safeName(file.getName()),
                old = String(row.contentLocation).split("/").at(-1)
            if (name.split(".").at(-1).toLowerCase() !== old.split(".").at(-1).toLowerCase())
                throw new Error("Add a new document when changing its file format")
            fileKinds().check(name, file)
            const stream = file.getInputStream()
            try {
                ref.putStream(stream)
            } finally {
                stream.close()
            }
        } else ref.putText(String(p.contentText))
        delete data.contentLocation
    }
    // a download's file, and a name's or description's, stays in the product's own content folder (ShopFulfillment and
    // ShopCatalog read no other location); and a location given for any type, a category's included, is the record's own
    // folder (SEC-BAP-138)
    const merged = Object.assign({}, row, data)
    if (c.kind === "product" && merged[c.type] === "PcntDownload" && merged.contentLocation && !owned(merged, c))
        throw new Error(downloadLocationRefused)
    if (c.kind === "product" && shopTextTypes.includes(merged[c.type]) && merged.contentLocation && !owned(merged, c))
        throw new Error(textLocationRefused)
    if (data.contentLocation && data.contentLocation !== row.contentLocation) {
        const refusal = locationRefusal(merged, c, data.contentLocation)
        if (refusal) throw new Error(refusal)
    }
    call("update#" + c.entity, data)
    return {
        [c.id]: row[c.id],
        contentId: row[c.id],
        conflict: false,
        currentRevision: revision(one(c.entity, {[c.id]: row[c.id]}), c)
    }
}
function decorate(row, c, a) {
    const out = Object.assign(map(row), {
            recordKind: c.kind,
            contentId: row[c.id],
            recordId: row[c.owner],
            contentType: row[c.type],
            filename:
                String(row.contentLocation || "")
                    .split("/")
                    .at(-1) || "",
            managed: owned(row, c),
            expectedRevision: revision(row, c)
        }),
        type = one("moqui.basic.Enumeration", {enumId: row[c.type]})
    out.contentTypeText = type?.description || row[c.type]
    out.isText = out.managed && ec.resource.isTextFilename(out.filename)
    out.mimeType = ec.resource.contentTypeOf(out.filename)
    out.inlineAllowed = /\.(png|jpe?g|gif|webp|pdf)$/i.test(out.filename)
    out.canEdit = a.canEdit
    return out
}
function list(p) {
    const a = access(p),
        c = a.config,
        at = p.asOfDate || ec.user.nowTimestamp,
        out = []
    for (const row of rows(c.entity, p[c.owner] ? {[c.owner]: p[c.owner]} : {}))
        try {
            const scope = access(Object.assign({}, p, {[c.owner]: row[c.owner]}))
            if (
                (p.contentType && row[c.type] !== p.contentType) ||
                (p.locale && row.locale !== p.locale) ||
                (p.productStoreId && row.productStoreId !== p.productStoreId) ||
                (p.productFeatureId && row.productFeatureId !== p.productFeatureId) ||
                (!p.includeHistory && !helper().active(row, at))
            )
                continue
            const data = decorate(row, c, scope)
            if (p.filename && !data.filename.toLowerCase().includes(String(p.filename).toLowerCase())) continue
            data.inherited = false
            out.push(data)
        } catch (e) {
            ec.logger.error("Catalog content " + row[c.id] + " omitted: " + e)
        }
    if (c.kind === "product" && p.productId && p.includeInherited !== false)
        for (const link of rows("mantle.product.ProductAssoc", {
            toProductId: p.productId,
            productAssocTypeEnumId: "PatVariant"
        }).filter(r => helper().active(r, at)))
            try {
                const base = list(Object.assign({}, p, {productId: link.productId, includeInherited: false}))
                for (const row of base.contentRows)
                    if (
                        !out.some(
                            r =>
                                r.contentType === row.contentType &&
                                (r.locale || "") === (row.locale || "") &&
                                (r.productStoreId || "") === (row.productStoreId || "") &&
                                (r.productFeatureId || "") === (row.productFeatureId || "")
                        )
                    )
                        out.push(Object.assign({}, row, {inherited: true, canEdit: false}))
            } catch (e) {
                ec.logger.error("Inherited content " + link.productId + ": " + e)
            }
    return {
        contentRows: out.sort(
            (x, y) => Number(x.sequenceNum || 0) - Number(y.sequenceNum || 0) || x.contentId.localeCompare(y.contentId)
        ),
        canEdit: a.canEdit
    }
}
function detail(p) {
    const {row, c, a} = get(p),
        document = decorate(row, c, a),
        ref = document.managed ? reference(row, c) : null,
        versionRows =
            ref?.exists && ref.supportsVersion()
                ? Array.from(ref.getVersionHistory()).map(v => ({
                      versionName: v.versionName,
                      previousVersionName: v.previousVersionName,
                      versionDate: v.versionDate,
                      userId: v.userId,
                      note: v.note
                  }))
                : [],
        conflictRows = rows("mantle.product.ContentEditConflict", {recordEntityName: c.entity, recordId: row[c.id]}).map(map)
    const result = {
        document,
        contentText: document.isText ? ec.resource.getLocationText(row.contentLocation, false) : null,
        expectedRevision: document.expectedRevision,
        versionRows,
        conflictRows,
        canEdit: a.canEdit,
        diff: null,
        diffMessage: null
    }
    if (p.fromVersion && document.isText) {
        if (
            !versionRows.some(v => v.versionName === p.fromVersion) ||
            (p.toVersion && !versionRows.some(v => v.versionName === p.toVersion))
        )
            throw new Error("Content version is not available")
        // versions that cannot be compared here leave the rest of the answer as it is
        try {
            result.diff = ref.getVersionDiff(p.fromVersion, p.toVersion || "")
        } catch (e) {
            result.diffMessage = ec.resource.expand("The versions could not be compared: ${error}", "", {error: String(e.message || e)})
        }
    }
    return result
}
function store(p, translation = false) {
    const c = config(p),
        old = p[c.id] ? get(p, true) : null,
        a = old?.a || access(p, true)
    if (!a.owner) throw new Error("Choose a catalog record")
    const allowed = translation ? metadata : editable,
        data = Object.assign(
            pick(p, [
                ...allowed,
                c.id,
                c.owner,
                c.type,
                "contentText",
                "contentFile",
                "contentLocation",
                "filename",
                "expectedRevision"
            ]),
            {requireRevision: !!old}
        )
    if (typeof p.contentText === "string") data.contentText = p.contentText
    if (p.contentLocation && !owned(Object.assign({}, p, {[c.owner]: a.owner[c.owner]}), c))
        throw new Error("Copy external content through an authorized drive")
    if (!old && !data[c.type]) throw new Error("Choose a valid catalog content type")
    if (data[c.type]) {
        const type = one("moqui.basic.Enumeration", {enumId: data[c.type]})
        if (type?.enumTypeId !== c.enumType) throw new Error("Choose a valid catalog content type")
    }
    if (p.sourceDriveId || p.sourcePath) {
        const source = call("org.moqui.resource.FileServices.get#ResourceInfo", {
            driveId: p.sourceDriveId,
            path: p.sourcePath
        }).resource
        if (!source || source.isDirectory) throw new Error("Source file is not available")
        fileKinds().check(safeName(source.name), ec.resource.getLocationReference(source.location))
        const location =
                (ec.factory.getConfValue("mantle@content-root") || "dbresource://mantle/content") +
                "/" +
                c.folder +
                "/" +
                a.owner[c.owner] +
                "/linked_" +
                ec.user.randomString(20) +
                "/" +
                safeName(source.name),
            stream = ec.resource.getLocationReference(source.location).openStream()
        try {
            ec.resource.getLocationReference(location).putStream(stream)
        } finally {
            if (stream) stream.close()
        }
        data.contentLocation = location
    }
    requireLinks(p, a)
    if (p.fromDate && p.thruDate && ms(p.thruDate) <= ms(p.fromDate)) throw new Error("Content end must follow its start")
    const out = call("mantle.product.ProductServices." + (old ? "update" : "create") + "#" + c.noun, data)
    return Object.assign({}, out, {contentId: out[c.id] || p[c.id]})
}
function upload(p) {
    access(p, true)
    const results = [],
        raw = p.contentFiles,
        files = raw == null ? [] : raw.getName ? [raw] : Array.from(raw)
    for (const file of files) {
        let name = "unnamed file"
        try {
            name = safeName(file?.getName())
            if (!file || file.size <= 0) throw new Error("File is empty")
            const out =
                ec.service
                    .sync()
                    .name("mantle.product.ContentServices.store#CatalogContent")
                    .parameters(Object.assign({}, p, {contentFiles: null, contentFile: file, contentText: null}))
                    .disableAuthz()
                    .requireNewTransaction(true)
                    .call() || {}
            if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
            const contentId = out.contentId || out.productContentId || out.productCategoryContentId
            // a document that changed since the given revision keeps the file as a draft beside it: not uploaded
            if (out.conflict)
                results.push({
                    filename: name,
                    success: false,
                    conflict: true,
                    contentEditConflictId: out.contentEditConflictId,
                    contentId,
                    error: ec.l10n.localize("This document changed; the file is kept as a separate draft")
                })
            else results.push({filename: name, success: true, contentId})
        } catch (e) {
            ec.logger.error("Catalog upload " + name + ": " + e)
            results.push({filename: name, success: false, error: String(e.message || e)})
            ec.message.clearErrors()
        }
    }
    const conflicts = results.filter(row => row.conflict)
    return {
        uploadResults: results,
        conflict: conflicts.length > 0,
        contentEditConflictId: conflicts.length === 1 ? conflicts[0].contentEditConflictId : null
    }
}
function resource(p) {
    const {row, c} = get(p)
    let location = row.contentLocation
    if (p.contentEditConflictId) {
        const conflict = one("mantle.product.ContentEditConflict", {contentEditConflictId: p.contentEditConflictId})
        if (!conflict || conflict.recordEntityName !== c.entity || conflict.recordId !== row[c.id] || !conflict.draftLocation)
            throw new Error("Submitted draft is not available")
        location = conflict.draftLocation
    }
    if (!owned(row, c, location)) throw new Error("Resource is not available")
    const ref = ec.resource.getLocationReference(location)
    if (p.versionName) {
        const versions = Array.from(ref.getVersionHistory())
        if (!versions.some(v => v.versionName === p.versionName)) throw new Error("Content version is not available")
        location += "#" + p.versionName
    }
    const filename = String(location).split("#")[0].split("/").at(-1),
        mime = ec.resource.contentTypeOf(filename)
    return {contentLocation: location, filename, inlineAllowed: /\.(png|jpe?g|gif|webp|pdf)$/i.test(filename)}
}
function restore(p) {
    const {row, c} = get(p, true, true)
    if (!p.expectedRevision || revision(row, c) !== p.expectedRevision)
        throw new Error("Content changed; review its current revision before restoring")
    const ref = reference(row, c)
    if (!ref.supportsVersion() || !Array.from(ref.getVersionHistory()).some(v => v.versionName === p.versionName))
        throw new Error("Content version is not available")
    ec.resource.restoreVersion(row.contentLocation, p.versionName, "Restored catalog content version " + p.versionName)
    return {contentId: row[c.id], [c.id]: row[c.id]}
}
function translations(p) {
    // with no target language there is nothing to compare
    if (!p.targetLocale) return {translationRows: [], directLocalizationRows: []}
    const c = config(p),
        sources = list(Object.assign({}, p, {locale: p.sourceLocale || "en", includeInherited: false})).contentRows,
        result = []
    for (const source of sources) {
        const candidates = rows(c.entity, {[c.owner]: source.recordId, locale: p.targetLocale}).filter(
                r =>
                    r[c.source] === source.contentId ||
                    (!r[c.source] &&
                        r[c.type] === source.contentType &&
                        (r.productStoreId || "") === (source.productStoreId || "") &&
                        (r.productFeatureId || "") === (source.productFeatureId || ""))
            ),
            target = candidates.filter(r => helper().active(r, p.asOfDate || ec.user.nowTimestamp))[0],
            state = !target ? "Missing" : target.reviewedSourceRevision === source.expectedRevision ? "Reviewed" : "Needs review"
        if (p.missingOnly && state !== "Missing") continue
        result.push({
            recordKind: c.kind,
            recordId: source.recordId,
            contentId: source.contentId,
            contentType: source.contentType,
            contentTypeText: source.contentTypeText,
            sourceText: source.isText ? ec.resource.getLocationText(source.contentLocation, false) : "",
            sourceRevision: source.expectedRevision,
            targetContentId: target?.[c.id] || null,
            targetText:
                target && owned(target, c) && ec.resource.isTextFilename(target.contentLocation)
                    ? ec.resource.getLocationText(target.contentLocation, false)
                    : "",
            targetRevision: target ? revision(target, c) : null,
            reviewState: state,
            storageSource: c.entity
        })
    }
    const direct = []
    for (const r of rows("moqui.basic.LocalizedEntityField", {locale: p.targetLocale}))
        try {
            const allowed = {
                    "mantle.product.Product": "productId",
                    "mantle.product.category.ProductCategory": "productCategoryId",
                    "mantle.product.feature.ProductFeature": "productFeatureId"
                },
                key = allowed[r.entityName]
            if (!key) continue
            const master = one(r.entityName, {[key]: r.pkValue}),
                a = access(p)
            if (
                !master ||
                (!a.systemAdmin && !a.ownerPartyIds.includes(master.ownerPartyId || "_NA_")) ||
                (p[c.owner] && r.pkValue !== p[c.owner])
            )
                continue
            direct.push(Object.assign(map(r), {storageSource: "moqui.basic.LocalizedEntityField"}))
        } catch (e) {
            ec.logger.error("Localized field " + r.entityName + ":" + r.pkValue + ": " + e)
        }
    return {translationRows: result, directLocalizationRows: direct}
}
function translate(p) {
    const c = config(p),
        source = get(Object.assign({}, p, {[c.id]: p.sourceContentId}), true).row,
        current = revision(source, c)
    if (!p.sourceRevision || p.sourceRevision !== current) throw new Error("Translation source changed; review it again")
    if (!/^[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/.test(p.targetLocale || "") || p.targetLocale === source.locale)
        throw new Error("Choose a different valid target locale")
    const target = p.targetContentId ? get(Object.assign({}, p, {[c.id]: p.targetContentId}), true).row : null
    if (
        target &&
        (target[c.owner] !== source[c.owner] ||
            target.locale !== p.targetLocale ||
            target[c.type] !== source[c.type] ||
            (target[c.source] && target[c.source] !== source[c.id]))
    )
        throw new Error("Translation target does not match this source")
    if (
        !target &&
        rows(c.entity, {[c.owner]: source[c.owner], locale: p.targetLocale, [c.type]: source[c.type]}).some(
            r => r[c.source] === source[c.id] && helper().active(r, ec.user.nowTimestamp)
        )
    )
        throw new Error("A target translation already exists; reload it before editing")
    const data = Object.assign(pick(source, [c.owner, c.type, "productStoreId", "productFeatureId"]), {
        recordKind: c.kind,
        [c.id]: target?.[c.id],
        locale: p.targetLocale,
        contentText: p.targetText ?? "",
        expectedRevision: p.targetRevision,
        [c.source]: source[c.id]
    })
    if (p.markReviewed)
        Object.assign(data, {
            reviewedSourceRevision: current,
            reviewedByUserId: ec.user.userId,
            reviewedDate: ec.user.nowTimestamp
        })
    return store(data, true)
}
function datasheet(p) {
    const a = access(p),
        product = a.owner
    if (!product || a.config.kind !== "product") throw new Error("Choose a product")
    const esc = v =>
        String(v ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c])
    const contents = list(Object.assign({}, p, {includeHistory: false})).contentRows
    return {
        printHtml:
            '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' +
            esc(product.productName) +
            "</title><style>body{font:14px sans-serif;margin:36px}pre{white-space:pre-wrap}</style></head><body><h1>" +
            esc(product.productName) +
            "</h1><p>" +
            esc(product.productId) +
            "</p><p>" +
            esc(product.description) +
            "</p>" +
            contents
                .map(
                    r =>
                        "<h2>" +
                        esc(r.contentTypeText) +
                        " · " +
                        esc(r.locale || "") +
                        "</h2>" +
                        (r.isText
                            ? "<pre>" + esc(ec.resource.getLocationText(r.contentLocation, false)) + "</pre>"
                            : "<p>" + esc(r.filename) + "</p>")
                )
                .join("") +
            "</body></html>"
    }
}
// ===== Big-Reviews1 (Easy-Wins A2-05): sized product images =====
// A product image's sized copies for where they show, each made by the framework's convert#Image (the image crate) from the
// image's own file at the width the staff member picks (16 to 4,096 pixels, the aspect kept): one ProductContent row for
// each of Large, Medium and Small asked for (a size made before of the image replaced in place), in the product's content folder, with the image's store, feature, locale,
// dates, sequence and description, and sourceProductContentId naming the image. Checked as every content write: a catalog
// editor (PRODUCT_CATALOG_EDIT) of a product their organizations own (access). A category's content, a file that is not an
// image a staff screen serves, and a width outside the bounds are refused. The public shop serves these rows by their type,
// a fixed set of sizes, and never a width a request names.
const sizeTypes = {Large: "PcntImageLarge", Medium: "PcntImageMedium", Small: "PcntImageSmall"}
const imageFile = /\.(png|jpe?g|gif|webp)$/i
function sizeImages(p) {
    const {row, c, a} = get(p, true)
    if (c.kind !== "product") throw new Error("Choose an image of a product")
    if (!a.canEdit) throw new Error("Catalog content edit authority is required")
    if (!served(row, c) || !imageFile.test(String(row.contentLocation || ""))) throw new Error("Choose an image of the product")
    const asked = Object.keys(sizeTypes).filter(size => p["pixelWidth" + size] != null && p["pixelWidth" + size] !== "")
    if (!asked.length) throw new Error("Choose at least one size")
    for (const size of asked) {
        const width = Number(p["pixelWidth" + size])
        if (!Number.isInteger(width) || width < 16 || width > 4096) throw new Error("A width is from 16 to 4,096 pixels")
    }
    const format = imageFile.exec(row.contentLocation)[1].toLowerCase().replace("jpeg", "jpg")
    const folder =
        (ec.factory.getConfValue("mantle@content-root") || "dbresource://mantle/content") +
        "/product/" +
        row.productId +
        "/sized_" +
        ec.user.randomString(12) +
        "/"
    const base = safeName(String(row.contentLocation).split("/").at(-1)).replace(/\.[^.]*$/, "")
    const productContentIds = []
    for (const size of asked) {
        const location = folder + base + "-" + size.toLowerCase() + "." + format
        call("org.moqui.impl.ImageServices.convert#Image", {
            inputLocation: row.contentLocation,
            outputImageFormat: format,
            ["outputResourceReference" + size]: location,
            ["pixelWidth" + size]: Number(p["pixelWidth" + size])
        })
        // a size made before of this image is replaced in place (its row keeps its id, so a link to it holds), its old file
        // removed when it was one of these copies
        const earlier = rows("mantle.product.ProductContent", {sourceProductContentId: row.productContentId}).find(
            other => other.productContentTypeEnumId === sizeTypes[size]
        )
        if (earlier) {
            call("mantle.product.ProductServices.update#ProductContent", {
                productContentId: earlier.productContentId,
                contentLocation: location
            })
            if (owned(earlier, c) && /\/sized_[^/]+\//.test(String(earlier.contentLocation)))
                ec.resource.getLocationReference(earlier.contentLocation).delete()
            productContentIds.push(earlier.productContentId)
            continue
        }
        const created = call("mantle.product.ProductServices.create#ProductContent", {
            productId: row.productId,
            contentLocation: location,
            productContentTypeEnumId: sizeTypes[size],
            description: row.description,
            locale: row.locale,
            productStoreId: row.productStoreId,
            productFeatureId: row.productFeatureId,
            fromDate: row.fromDate,
            thruDate: row.thruDate,
            sequenceNum: row.sequenceNum,
            sourceProductContentId: row.productContentId
        })
        productContentIds.push(created.productContentId)
    }
    return {productContentIds}
}
// ===== Big-Reviews1 (Easy-Wins B-9): a draft of a product's copy by a model =====
// A product's name or description (the copy the shop publishes) drafted by the installation's model from the product's own
// record, which the caller edits: its name, its other copy, its features in effect and its categories. Nothing is saved: the
// draft goes back to the caller, who checks it and saves it through store#CatalogContent like any edit. Only a catalog editor
// (PRODUCT_CATALOG_EDIT) of a product their organizations own (access), and only where the installation has a model set up
// for writing (the generate feature's model, else assist's, named: copyDraftReady); with none it is refused, and
// copyDraftReady says so for a screen to leave the action out. The text goes to that model as the user, counted against their quota, wrapped by
// run#Generate as untrusted.
const copyKinds = {
    PcntProductName: "a short product name",
    PcntDescription: "a short product description of one or two sentences",
    PcntDescriptionLong: "a product description of two or three short paragraphs"
}
// Whether the installation has a model set up for writing: the model of the generate feature's binding, else assist's (a
// binding row, else the conf's bind, its model or the conf's default-model), or the binding's fallback model, ready to take a
// call (modelReady), with model calls enabled. The configuration in effect is the model administrator's
// (AgentAdmin) to read; this reads only the binding and the model's name, which say nothing of a key or an endpoint.
function boundModel(feature) {
    const row = ec.entity.find("moqui.llm.LlmFeatureBinding").condition({featureId: feature}).disableAuthz().one()
    if (row) return row.modelId || ec.factory.getConfValue("llm-facade@default-model") || null
    if (!ec.factory.getConfValue("llm-facade/bind[" + feature + "]@feature")) return null
    return (
        ec.factory.getConfValue("llm-facade/bind[" + feature + "]@model") ||
        ec.factory.getConfValue("llm-facade@default-model") ||
        null
    )
}
// Whether a model can take a call, as far as its rows and the conf say, failing closed: it has a provider's model name, it and
// its endpoint are not disabled (a row's disabled, else the conf's), and its endpoint is local (the built-in engine, or the
// fake of the tests) or has a URL. A model or endpoint that is named nowhere is not ready.
const conf = selector => ec.factory.getConfValue(selector)
const confFlag = selector => String(conf(selector) ?? "").trim() === "true"
function modelReady(modelId) {
    if (!modelId) return false
    const model = ec.entity.find("moqui.llm.LlmModel").condition({modelId}).disableAuthz().one()
    const at = "llm-facade/model[" + modelId + "]"
    if (!model && !conf(at + "@id")) return false
    if (model ? model.disabled === "Y" : confFlag(at + "@disabled")) return false
    if (!(model?.providerModel || conf(at + "@name"))) return false
    const endpointId = model?.llmEndpointId || conf(at + "@endpoint")
    if (!endpointId) return false
    const endpoint = ec.entity.find("moqui.llm.LlmEndpoint").condition({llmEndpointId: endpointId}).disableAuthz().one()
    const on = "llm-facade/endpoint[" + endpointId + "]"
    if (!endpoint && !conf(on + "@id")) return false
    if (endpoint ? endpoint.disabled === "Y" : confFlag(on + "@disabled")) return false
    const protocol = endpoint?.protocol || conf(on + "@protocol") || ""
    const local = endpoint ? endpoint.isLocal === "Y" : confFlag(on + "@local")
    return local || ["local", "fake"].includes(protocol) || !!(endpoint?.baseUrl || conf(on + "@url"))
}
// The binding's model, else its fallback model, when one is ready; null for none
function featureReady(feature) {
    const row = ec.entity.find("moqui.llm.LlmFeatureBinding").condition({featureId: feature}).disableAuthz().one()
    const bound = row || conf("llm-facade/bind[" + feature + "]@feature")
    if (!bound) return null
    const fallback = row ? row.fallbackModelId : conf("llm-facade/bind[" + feature + "]@fallback")
    return modelReady(boundModel(feature)) || modelReady(fallback)
}
function copyDraftReady() {
    if (!ec.factory.hasFeature("llm") || !ec.llm || !ec.llm.isEnabled()) return false
    // the generate feature's binding decides when there is one; assist's only when generate is bound nowhere
    const generate = featureReady("generate")
    return generate == null ? featureReady("assist") === true : generate
}
function draftCopy(p) {
    const {row, c, a} = get(p, true)
    if (c.kind !== "product" || !a.canEdit) throw new Error("Catalog content edit authority is required")
    const kind = copyKinds[row.productContentTypeEnumId]
    if (!kind) throw new Error("Choose a product's name or description")
    if (!copyDraftReady()) throw new Error("No model is set up to draft product copy")
    const product = one("mantle.product.Product", {productId: row.productId})
    const {active} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
    const features = rows("mantle.product.feature.ProductFeatureAppl", {productId: row.productId})
        .filter(row => active(row))
        .slice(0, 30)
        .map(appl => one("mantle.product.feature.ProductFeature", {productFeatureId: appl.productFeatureId}))
        .filter(Boolean)
        .map(feature => feature.description || feature.productFeatureId)
    const categories = rows("mantle.product.category.ProductCategoryMember", {productId: row.productId})
        .filter(row => active(row))
        .slice(0, 30)
        .map(member => one("mantle.product.category.ProductCategory", {productCategoryId: member.productCategoryId}))
        // only the catalog categories of the product's own organization, never another's or a store's own groupings
        .filter(
            category =>
                category && category.productCategoryTypeEnumId === "PctCatalog" && category.ownerPartyId === product.ownerPartyId
        )
        .map(category => category.categoryName || category.productCategoryId)
    const facts = [
        "Product: " + (product.productName || product.productId),
        product.description ? "Description: " + product.description : "",
        features.length ? "Features: " + features.join(", ") : "",
        categories.length ? "Categories: " + categories.join(", ") : "",
        row.locale ? "Language: " + row.locale : ""
    ]
        .filter(Boolean)
        .join("\n")
    const out = call("org.moqui.agent.AiTaskServices.run#Generate", {
        instructions:
            "Write " +
            kind +
            " for this product's store page, from the facts given and nothing else: no claim, price, size, rating or " +
            "comparison they do not state. Plain text with no markup" +
            (row.locale ? ", in the language " + row.locale : "") +
            ".",
        text: facts
    })
    return {draftText: String(out.generatedText || "").trim()}
}
function execute(op, p) {
    p = Object.assign({}, p)
    if (op === "copyDraftReady") return {ready: copyDraftReady()}
    const c = config(p)
    if (!p[c.id] && p.contentId) p[c.id] = p.contentId
    return {list, detail, store, upload, resource, restore, translations, translate, datasheet, sizeImages, draftCopy}[op](p)
}
;({
    execute,
    update,
    revision,
    config,
    owned,
    served,
    locationRefusal,
    safeName,
    copyFile,
    requireEdit,
    checkText,
    given,
    get,
    downloadLocationRefused,
    shopTextTypes,
    textLocationRefused
})
