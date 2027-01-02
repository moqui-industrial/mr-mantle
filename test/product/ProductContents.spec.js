const S = "mantle.product.ContentServices.",
    L = "mantle.product.ProductServices."
const one = (n, p) => ec.entity.find(n).condition(p).disableAuthz().one()
function as(user, fn) {
    login(user)
    ec.artifactExecution.disableAuthz()
    try {
        return fn()
    } finally {
        ec.message.clearErrors()
        login("john.doe")
    }
}
function invoke(n, p) {
    try {
        const out = call(n, p) || {},
            error = ec.message.getErrorsString()
        ec.message.clearErrors()
        return Object.assign({}, out, {error})
    } catch (e) {
        ec.message.clearErrors()
        return {error: String(e.message || e)}
    }
}
let textId, categoryId, sourceId, targetId
spec({
    setupSpec() {
        as("john.doe", () => {
            for (const id of ["CND_ORG", "CND_OTHER"]) {
                call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyOrganization"})
                call("create#mantle.party.Organization", {partyId: id, organizationName: id})
                call("create#mantle.party.PartyRole", {partyId: id, roleTypeId: "OrgInternal"})
            }
            for (const [id, owner] of [
                ["CND_PROD", "CND_ORG"],
                ["CND_HIDDEN", "CND_OTHER"]
            ])
                call("create#mantle.product.Product", {
                    productId: id,
                    productName: id,
                    ownerPartyId: owner,
                    productTypeEnumId: "PtAsset",
                    amountUomId: "OTH_ea"
                })
            call("create#mantle.product.category.ProductCategory", {
                productCategoryId: "CND_CAT",
                categoryName: "Documents",
                ownerPartyId: "CND_ORG",
                productCategoryTypeEnumId: "PctCatalog"
            })
            for (const [id, permissions] of [
                ["CND_EDITOR", ["PRODUCT_CATALOG_VIEW", "PRODUCT_CATALOG_EDIT"]],
                ["CND_READER", ["PRODUCT_CATALOG_VIEW"]]
            ]) {
                call("create#moqui.security.UserGroup", {userGroupId: id})
                for (const permission of permissions)
                    call("create#moqui.security.UserGroupPermission", {
                        userGroupId: id,
                        userPermissionId: permission,
                        fromDate: "2000-01-01T00:00:00Z"
                    })
                call("create#mantle.party.Party", {partyId: id, partyTypeEnumId: "PtyPerson"})
                call("create#mantle.party.Person", {partyId: id, firstName: id})
                call("create#moqui.security.UserAccount", {
                    userId: id,
                    username: id.toLowerCase(),
                    partyId: id,
                    currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
                    passwordHashType: "SHA"
                })
                call("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: "2000-01-01T00:00:00Z"})
                call("create#mantle.party.PartyRelationship", {
                    fromPartyId: id,
                    toPartyId: "CND_ORG",
                    relationshipTypeEnumId: "PrtAgent",
                    toRoleTypeId: "OrgInternal",
                    fromDate: "2000-01-01T00:00:00Z"
                })
            }
        })
    },
    cleanup() {
        ec.message.clearErrors()
        ec.artifactExecution.enableAuthz()
    }
})
feature("same-name text documents have independent resources and category references are preserved without fetching", {
    when() {
        return as("john.doe", () => {
            textId = call(L + "create#ProductContent", {
                productId: "CND_PROD",
                productContentTypeEnumId: "PcntDescription",
                locale: "en",
                filename: "description.html",
                contentText: "First"
            }).productContentId
            const second = call(L + "create#ProductContent", {
                productId: "CND_PROD",
                productContentTypeEnumId: "PcntDescription",
                filename: "description.html",
                contentText: "Second"
            }).productContentId
            // a reference made before SEC-BAP-138 (create#ProductCategoryContent now takes no outside location): the row as data
            categoryId = call("create#mantle.product.category.ProductCategoryContent", {
                productCategoryId: "CND_CAT",
                categoryContentTypeEnumId: "PcctDescription",
                contentLocation: "https://example.invalid/do-not-fetch.html"
            }).productCategoryContentId
            return {
                a: one("mantle.product.ProductContent", {productContentId: textId}),
                b: one("mantle.product.ProductContent", {productContentId: second}),
                category: one("mantle.product.category.ProductCategoryContent", {productCategoryContentId: categoryId})
            }
        })
    },
    then({a, b, category}) {
        a.contentLocation != b.contentLocation
        ec.resource.getLocationText(a.contentLocation, false) == "First"
        ec.resource.getLocationText(b.contentLocation, false) == "Second"
        category.contentLocation == "https://example.invalid/do-not-fetch.html"
    }
})
feature("a stale text edit retains its submission without replacing the current version, including empty text writes", {
    when() {
        return as("cnd_editor", () => {
            const before = call(S + "get#CatalogContent", {productContentId: textId})
            const first = call(S + "store#CatalogContent", {
                productContentId: textId,
                expectedRevision: before.expectedRevision,
                contentText: "Winner"
            })
            const second = call(S + "store#CatalogContent", {
                productContentId: textId,
                expectedRevision: before.expectedRevision,
                contentText: "Concurrent draft"
            })
            const after = call(S + "get#CatalogContent", {productContentId: textId})
            const retained = call(S + "get#CatalogContentResource", {
                productContentId: textId,
                contentEditConflictId: second.contentEditConflictId
            })
            const empty = call(S + "store#CatalogContent", {
                productContentId: textId,
                expectedRevision: after.expectedRevision,
                contentText: ""
            })
            return {
                first,
                second,
                after,
                retainedText: ec.resource.getLocationText(retained.contentLocation, false),
                empty,
                final: call(S + "get#CatalogContent", {productContentId: textId})
            }
        })
    },
    then({first, second, after, retainedText, empty, final}) {
        first.conflict == false
        second.conflict == true
        after.contentText == "Winner"
        retainedText == "Concurrent draft"
        after.versionRows.length >= 2
        after.conflictRows.length == 1
        empty.conflict == false
        final.contentText == ""
    }
})
feature("metadata conflicts use the same guard and restoration writes a new version", {
    when() {
        return as("cnd_editor", () => {
            const before = call(S + "get#CatalogContent", {productContentId: textId}),
                first = call(S + "store#CatalogContent", {
                    productContentId: textId,
                    expectedRevision: before.expectedRevision,
                    description: "Reviewed metadata"
                }),
                stale = call(S + "store#CatalogContent", {
                    productContentId: textId,
                    expectedRevision: before.expectedRevision,
                    description: "Stale metadata"
                }),
                current = call(S + "get#CatalogContent", {productContentId: textId}),
                version = current.versionRows.at(-1).versionName,
                restored = call(S + "restore#CatalogContent", {
                    productContentId: textId,
                    expectedRevision: current.expectedRevision,
                    versionName: version
                })
            return {first, stale, current, after: call(S + "get#CatalogContent", {productContentId: textId}), restored}
        })
    },
    then({first, stale, current, after, restored}) {
        first.conflict == false
        stale.conflict == true
        current.document.description == "Reviewed metadata"
        after.contentText == "First"
        after.versionRows.length > current.versionRows.length
        restored.contentId == textId
    }
})
feature("native content permissions and ownership hold without application groups or artifact authorization", {
    when() {
        return {
            read: as("cnd_reader", () => call(S + "find#CatalogContents", {productId: "CND_PROD"})),
            denied: as("cnd_reader", () => invoke(S + "store#CatalogContent", {productId: "CND_PROD", contentText: "Denied"})),
            hidden: as("cnd_editor", () => invoke(S + "find#CatalogContents", {productId: "CND_HIDDEN"})),
            reference: as("cnd_editor", () =>
                invoke(S + "get#CatalogContentResource", {recordKind: "category", productCategoryContentId: categoryId})
            ),
            forged: as("cnd_editor", () =>
                invoke(S + "store#CatalogContent", {productId: "CND_PROD", contentLocation: "file:///etc/passwd"})
            )
        }
    },
    then({read, denied, hidden, reference, forged}) {
        read.contentRows.length >= 2
        read.canEdit == false
        denied.error.includes("authority")
        hidden.error.includes("not available")
        reference.error.includes("not available")
        forged.error.includes("authorized drive")
    }
})
// Big-Reviews1 (Easy-Wins A2-05): an editor makes a product image's medium and small sizes at the widths they pick, each a
// row of its fixed type naming the image, in the product's folder; a reader with the same parameters, a width out of bounds
// and another organization's product's image are refused
feature("an editor makes sized copies of a product image; a reader, a bad width and another organization's image are refused", {
    when() {
        // the framework's icon, copied into the product's own folder as an upload would put it
        const source = productId =>
            as("john.doe", () => {
                const location = "dbresource://mantle/content/product/" + productId + "/spec/pwa-icon-192.png"
                const stream = ec.resource
                    .getLocationReference("component://webroot/screen/webroot/images/pwa-icon-192.png")
                    .openStream()
                try {
                    ec.resource.getLocationReference(location).putStream(stream)
                } finally {
                    stream.close()
                }
                return call(L + "create#ProductContent", {
                    productId,
                    productContentTypeEnumId: "PcntImageOriginal",
                    contentLocation: location
                }).productContentId
            })
        const own = source("CND_PROD"),
            hidden = source("CND_HIDDEN")
        const sizes = {productContentId: own, pixelWidthMedium: 128, pixelWidthSmall: 64}
        const made = as("cnd_editor", () => invoke(S + "create#ProductImageSizes", sizes))
        const rows = (made.productContentIds || []).map(productContentId =>
            one("mantle.product.ProductContent", {productContentId})
        )
        // made again at another width: the same rows, each with its new file, and no more rows
        const again = as("cnd_editor", () =>
            invoke(S + "create#ProductImageSizes", Object.assign({}, sizes, {pixelWidthSmall: 48}))
        )
        const copies = ec.entity
            .find("mantle.product.ProductContent")
            .condition({sourceProductContentId: own})
            .disableAuthz()
            .count()
        return {
            made,
            again,
            copies,
            moved: (again.productContentIds || []).map(
                productContentId => one("mantle.product.ProductContent", {productContentId}).contentLocation
            ),
            first: rows.map(row => row.contentLocation),
            types: rows.map(row => row.productContentTypeEnumId),
            sources: rows.map(row => row.sourceProductContentId),
            folders: rows.map(row =>
                /\/product\/CND_PROD\/sized_[^/]+\/pwa-icon-192-(medium|small)\.png$/.test(row.contentLocation)
            ),
            // the files now: the second run's, the first run's removed
            sizes: (again.productContentIds || []).map(
                productContentId =>
                    ec.resource
                        .getLocationReference(one("mantle.product.ProductContent", {productContentId}).contentLocation)
                        .getSize() > 0
            ),
            firstGone: rows.map(row => ec.resource.getLocationReference(row.contentLocation).getExists()),
            own,
            reader: as("cnd_reader", () => invoke(S + "create#ProductImageSizes", sizes)),
            wide: as("cnd_editor", () => invoke(S + "create#ProductImageSizes", {productContentId: own, pixelWidthLarge: 5000})),
            hidden: as("cnd_editor", () =>
                invoke(S + "create#ProductImageSizes", {productContentId: hidden, pixelWidthSmall: 64})
            )
        }
    },
    then(r) {
        r.made.error == ""
        r.types == ["PcntImageMedium", "PcntImageSmall"]
        r.again.productContentIds == r.made.productContentIds
        r.copies == 2
        r.moved[0] != r.first[0]
        r.firstGone == [false, false]
        r.sources == [r.own, r.own]
        r.folders == [true, true]
        r.sizes == [true, true]
        r.reader.error.includes("authority")
        r.wide.error.includes("4,096")
        r.hidden.error.includes("not available")
    }
})
// Big-Reviews1 (Easy-Wins B-9): a product description drafted by the installation's model (the fake engine's chat bound to the
// generate feature here), saving nothing; with no model set up the action is not ready and refused; a reader is refused
feature("an editor gets a model's draft of a product description, saving nothing; no model and a reader are refused", {
    when() {
        const D = "mantle.product.ContentServices."
        const contentId = as("john.doe", () =>
            call(L + "create#ProductContent", {
                productId: "CND_PROD",
                productContentTypeEnumId: "PcntDescription",
                description: "Shop description"
            })
        ).productContentId
        const bind = on =>
            as("john.doe", () => {
                ec.entity.find("moqui.llm.LlmFeatureBinding").condition("featureId", "generate").deleteAll()
                ec.entity.find("moqui.llm.LlmModel").condition("modelId", "CND_COPY_FAKE").deleteAll()
                if (!on) return
                call("create#moqui.llm.LlmModel", {
                    modelId: "CND_COPY_FAKE",
                    llmEndpointId: "local",
                    providerModel: "fake:chat",
                    tier: "fast"
                })
                call("create#moqui.llm.LlmFeatureBinding", {
                    featureId: "generate",
                    modelId: "CND_COPY_FAKE",
                    reasoningLevel: "none"
                })
            })
        // the description's stored text, which a draft leaves as it was
        const stored = () => {
            const row = one("mantle.product.ProductContent", {productContentId: contentId})
            return [
                row.lastUpdatedStamp,
                row.contentLocation ? ec.resource.getLocationText(row.contentLocation, false) : ""
            ].join("|")
        }
        const before = stored()
        const ready = () => as("cnd_editor", () => invoke(D + "get#ProductCopyDraftReady", {}).ready)
        const draft = user => as(user, () => invoke(D + "draft#ProductCopy", {productContentId: contentId}))
        const unboundReady = ready()
        const unbound = draft("cnd_editor")
        bind(true)
        try {
            return {
                unboundReady,
                unbound,
                boundReady: ready(),
                drafted: draft("cnd_editor"),
                // the bound model disabled: not ready, so the action is hidden, and a call refused
                disabledReady: (() => {
                    as("john.doe", () => call("update#moqui.llm.LlmModel", {modelId: "CND_COPY_FAKE", disabled: "Y"}))
                    return ready()
                })(),
                disabledDraft: draft("cnd_editor"),
                reader: draft("cnd_reader"),
                kept: stored() == before
            }
        } finally {
            bind(false)
        }
    },
    then(r) {
        r.unboundReady == false
        r.unbound.error.includes("No model is set up")
        r.boundReady == true
        r.drafted.error == ""
        r.drafted.draftText.length > 0
        r.disabledReady == false
        r.disabledDraft.error.includes("No model is set up")
        r.reader.error.includes("authority")
        r.kept == true
    }
})
feature("recordKind decides a call's kind and refuses the other kind's id; without it, ids of both kinds are refused (G:B2-3)", {
    when() {
        const get = p => as("cnd_editor", () => invoke(S + "get#CatalogContent", p))
        return {
            // a product's call does not reach a category's content
            productKind: get({recordKind: "product", productCategoryContentId: categoryId}),
            both: get({productContentId: textId, productCategoryContentId: categoryId}),
            ownerBoth: as("cnd_editor", () =>
                invoke(S + "find#CatalogContents", {productId: "CND_PROD", productCategoryId: "CND_CAT"})
            ),
            unknown: get({recordKind: "store", productContentId: textId}),
            category: get({recordKind: "category", productCategoryContentId: categoryId}),
            guessed: get({productContentId: textId})
        }
    },
    then({productKind, both, ownerBoth, unknown, category, guessed}) {
        productKind.error.includes("name the one record")
        both.error.includes("name the one record")
        ownerBoth.error.includes("name the one record")
        unknown.error.includes("Choose a product or a category")
        category.document.contentId == categoryId
        guessed.document.contentId == textId
    }
})
feature("multi-file uploads retain successful independent files, name each failed file and report a conflict", {
    when() {
        return as("cnd_editor", () => {
            const {uploadResults} = call(S + "upload#CatalogContents", {
                productId: "CND_PROD",
                productContentTypeEnumId: "PcntDescription",
                contentFiles: [uploadedFile("ok.txt", "One"), uploadedFile("empty.txt", ""), uploadedFile("also.txt", "Two")]
            })
            // a file over a document that changed since its revision is kept as a draft, not reported uploaded
            const stale = call(S + "upload#CatalogContents", {
                productId: "CND_PROD",
                productContentId: uploadResults[0].contentId,
                expectedRevision: "stale",
                contentFiles: [uploadedFile("ok.txt", "Changed")]
            })
            return {uploadResults, stale}
        })
    },
    then({uploadResults, stale}) {
        uploadResults.length == 3
        uploadResults.filter(r => r.success).length == 2
        uploadResults.find(r => r.filename === "empty.txt").success == false
        uploadResults.filter(r => r.success).every(r => r.contentId != null)
        stale.conflict == true
        stale.uploadResults[0].success == false
        stale.uploadResults[0].conflict == true
    }
})
feature("source changes flag translations for review, preserve target text and refuse stale source approvals", {
    when() {
        return as("cnd_editor", () => {
            sourceId = call(S + "store#CatalogContent", {
                productId: "CND_PROD",
                productContentTypeEnumId: "PcntProductName",
                locale: "en",
                contentText: "Original name"
            }).contentId
            const source = call(S + "get#CatalogContent", {productContentId: sourceId})
            targetId = call(S + "store#CatalogTranslation", {
                sourceContentId: sourceId,
                targetLocale: "es",
                targetText: "Nombre original",
                sourceRevision: source.expectedRevision,
                markReviewed: true
            }).contentId
            const reviewed = call(S + "find#CatalogTranslations", {productId: "CND_PROD", sourceLocale: "en", targetLocale: "es"})
            call(S + "store#CatalogContent", {
                productContentId: sourceId,
                expectedRevision: source.expectedRevision,
                contentText: "Changed name"
            })
            const changed = call(S + "find#CatalogTranslations", {productId: "CND_PROD", sourceLocale: "en", targetLocale: "es"}),
                denied = invoke(S + "store#CatalogTranslation", {
                    sourceContentId: sourceId,
                    targetContentId: targetId,
                    targetLocale: "es",
                    sourceRevision: source.expectedRevision,
                    targetText: "Stale review",
                    markReviewed: true
                })
            return {reviewed, changed, denied}
        })
    },
    then({reviewed, changed, denied}) {
        reviewed.translationRows.find(r => r.contentId == sourceId).reviewState == "Reviewed"
        changed.translationRows.find(r => r.contentId == sourceId).reviewState == "Needs review"
        changed.translationRows.find(r => r.contentId == sourceId).targetText == "Nombre original"
        denied.error.includes("source changed")
    }
})
feature("category text has the same concurrency and translation review behavior", {
    when() {
        return as("cnd_editor", () => {
            const id = call(S + "store#CatalogContent", {
                recordKind: "category",
                productCategoryId: "CND_CAT",
                categoryContentTypeEnumId: "PcctDescription",
                locale: "en",
                contentText: "Category source"
            }).contentId
            const source = call(S + "get#CatalogContent", {recordKind: "category", contentId: id}),
                target = call(S + "store#CatalogTranslation", {
                    recordKind: "category",
                    sourceContentId: id,
                    targetLocale: "es",
                    targetText: "Categoria",
                    sourceRevision: source.expectedRevision,
                    markReviewed: true
                })
            const changed = call(S + "store#CatalogContent", {
                    recordKind: "category",
                    contentId: id,
                    productCategoryContentId: id,
                    expectedRevision: source.expectedRevision,
                    contentText: "Changed category"
                }),
                conflict = call(S + "store#CatalogContent", {
                    recordKind: "category",
                    productCategoryContentId: id,
                    expectedRevision: source.expectedRevision,
                    contentText: "Other editor"
                })
            return {
                target,
                changed,
                conflict,
                rows: call(S + "find#CatalogTranslations", {
                    recordKind: "category",
                    productCategoryId: "CND_CAT",
                    sourceLocale: "en",
                    targetLocale: "es"
                })
            }
        })
    },
    then({target, changed, conflict, rows}) {
        target.contentId != null
        changed.conflict == false
        conflict.conflict == true
        rows.translationRows.some(r => r.reviewState === "Needs review")
    }
})
feature("past versions can be compared and the datasheet escapes typed text", {
    when() {
        return as("cnd_editor", () => {
            const d = call(S + "get#CatalogContent", {productContentId: textId}),
                comparison = call(S + "get#CatalogContent", {
                    productContentId: textId,
                    fromVersion: d.versionRows.at(-1).versionName
                })
            call(S + "store#CatalogContent", {
                productId: "CND_PROD",
                productContentTypeEnumId: "PcntDescription",
                contentText: "<script>unsafe()</script>"
            })
            return {comparison, print: call(S + "get#ProductDatasheet", {productId: "CND_PROD"})}
        })
    },
    then({comparison, print}) {
        comparison.diff != null
        print.printHtml.includes("&lt;script&gt;")
        !print.printHtml.includes("<script>unsafe()")
    }
})
feature("a document whose versions are too large to compare is answered with the reason in place of the difference", {
    when() {
        return as("cnd_editor", () => {
            const line = "A line of a long description.\n",
                made = call(S + "store#CatalogContent", {
                    productId: "CND_PROD",
                    productContentTypeEnumId: "PcntDescription",
                    contentText: line.repeat(80000)
                }),
                d = call(S + "get#CatalogContent", {productContentId: made.contentId})
            return call(S + "get#CatalogContent", {
                productContentId: made.contentId,
                fromVersion: d.versionRows.at(-1).versionName
            })
        })
    },
    then({document, contentText, versionRows, diff, diffMessage}) {
        document.contentId != null && versionRows.length === 1
        contentText.startsWith("A line of a long description.")
        diff == null
        diffMessage.includes("up to 2 MB")
    }
})
feature("an external category reference can be replaced by an uploaded owned resource without fetching its old location", {
    when() {
        return as("cnd_editor", () => {
            const before = call(S + "get#CatalogContent", {recordKind: "category", productCategoryContentId: categoryId})
            const saved = call(S + "store#CatalogContent", {
                recordKind: "category",
                productCategoryContentId: categoryId,
                expectedRevision: before.expectedRevision,
                contentFile: uploadedFile("../../safe.txt", "Owned replacement")
            })
            const after = call(S + "get#CatalogContent", {recordKind: "category", productCategoryContentId: categoryId})
            return {saved, after}
        })
    },
    then({saved, after}) {
        saved.conflict == false
        after.document.managed == true
        after.document.filename == "safe.txt"
        after.contentText == "Owned replacement"
        !after.document.contentLocation.includes("..")
    }
})
feature("translations need a chosen target language; none is assumed", {
    when() {
        return as("john.doe", () => call(S + "find#CatalogTranslations", {productId: "CND_PROD", sourceLocale: "en"}))
    },
    then(found) {
        found.translationRows.length == 0
        found.directLocalizationRows.length == 0
    }
})
// A text is kept as a file under a name the person gives, and no scan of uploaded files sees it (mr-moqui
// docs/security/Attack-Surface-Files.md, "The malware scan"). The scanner's stand-in finds the EICAR test string, written in two
// halves so that no scanner takes the repository for infected.
feature("with a malware scanner set, a text it refuses becomes no document, no edit of one and no file of a record", {
    when() {
        const EICAR = ["X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR", "-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"].join("")
        const files = ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
        const location = productContentId => one("mantle.product.ProductContent", {productContentId})?.contentLocation
        const count = () =>
            ec.entity.find("mantle.product.ProductContent").condition("productId", "CND_PROD").disableAuthz().count() +
            ec.entity.find("mantle.record.RecordContent").condition("recordId", "CND_ORG").disableAuthz().count()
        const recordFile = contentText => {
            try {
                return files.create("mantle.party.Party", "CND_ORG", {fileName: "run.bat", contentText}) && ""
            } catch (e) {
                return String(e.message)
            } finally {
                ec.message.clearErrors()
            }
        }
        const write = contentText => {
            const made = invoke(L + "create#ProductContent", {
                productId: "CND_PROD",
                productContentTypeEnumId: "PcntDescription",
                filename: "run.bat",
                contentText
            })
            return {made: made.productContentId, errors: [made.error, recordFile(contentText)]}
        }
        const scanner = ec.factory.getTool("MalwareScanner")
        return as("john.doe", () =>
            withConf("resource-facade/malware-scan@address", scanner.start(), () => {
                const before = count()
                const bad = write(EICAR)
                const none = count() - before
                const good = write("rem")
                const document = {productContentId: good.made}
                const {expectedRevision} = call(S + "get#CatalogContent", document)
                const edited = invoke(S + "store#CatalogContent", {...document, expectedRevision, contentText: EICAR}).error
                return {
                    bad,
                    none,
                    good,
                    kept: count() - before,
                    edited,
                    text: ec.resource.getLocationText(location(good.made), false)
                }
            })
        )
    },
    then({bad, none, good, kept, edited, text}) {
        const refused = error => error.includes("the check for malware found something in it")
        bad.errors.every(refused)
        none == 0
        good.errors.every(error => error == "")
        kept == 2
        refused(edited)
        text == "rem"
    }
})
