// Books (service/mantle/media/MediaBooks.js, MediaBookDetails.js, MediaBookEdits.js, MediaBookParts.js): what the files say, which are one book, who sees what, what a person corrects and takes back,
// and a book by its parts. Bob manages HOUSE, the household's, to which Carol adds and which Sam sees; SMITHS is of another household. Run: ./moq test mr-mantle --spec MediaBooks
const prefix = "MBK"
const made = ec.resource.script("component://mr-mantle/test/media/MediaFixture.js").fixture({prefix, call, login})
const {HOME, OTHER, GROUP, as, by, id, system, people, library, share, source, libraryOf} = made
const {epub, pdf} = ec.resource.script("component://mr-mantle/test/media/MadeBooks.js")
const DISK = "runtime://tmp/spec-media-books"
const S = "MediaBookServices."
const homeOf = who => (["ERIN", "FRANK"].includes(who) ? OTHER : HOME)
const ask = (who, service, parameters = {}) => by(who, homeOf(who), service, parameters)
const code = answer => /\b([A-Z]+_[A-Z_]+):/.exec(answer.error || "")?.[1] || answer.error || null
const books = (who, parameters = {}) => Array.from(ask(who, S + "find#Books", parameters).bookList || [])
const titles = (who, parameters) => books(who, parameters).map(row => row.title).join()
const called = title => books("BOB").find(row => row.title === title)
const get = (who, title) => ask(who, S + "get#Book", {mediaItemId: at[title]})
const at = {}
const read = () => system(() => call("mantle.media.MediaWorkServices.drain#MediaWork", {mostSeconds: 20}))
const scan = () => {
    ask("BOB", "MediaLibraryServices.scan#MediaSource", {mediaSourceId: id("HOUSE")})
    read()
}
function connect(name, folder, who) {
    call("create#moqui.resource.ResourceDrive", {
        driveId: id(name),
        driveName: name,
        driveKindEnumId: "RdkShared",
        rootLocation: "disk://specbooks" + folder,
        ownerUserId: id(who)
    })
    source(name, name, id(name), {connectedByUserId: id(who)})
}

spec({
    stepwise: true,
    setupSpec() {
        setConf("resource-facade/disk-root[specbooks]@path", ec.factory.getRuntimePath() + "/tmp/spec-media-books")
        epub(DISK + "/jones/Ann Lee/The Lane.epub", {
            title: "The Lane",
            authors: ["Lee, Ann", "Bo Moe"],
            isbn: "9780306406157",
            publisher: "Gate Press",
            year: "1999-05-01",
            series: "Lanes",
            place: 1,
            subjects: ["Walks"],
            description: "<p>Of <b>rain</b></p>",
            hasCover: true
        })
        pdf(DISK + "/jones/Ann Lee/The Lane.pdf", {title: "Microsoft Word - lane.doc", author: "admin"})
        epub(DISK + "/jones/Ann Lee/two.epub", {title: "The Water", authors: ["Ann Lee"], language: "de-CH", series: "Lanes", place: 2})
        pdf(DISK + "/jones/scans/Ann Lee - The Water.pdf", {})
        // the same title by somebody else in the same folder
        epub(DISK + "/jones/mix/Cy Poe - Gate.epub", {title: "Gate", authors: ["Cy Poe"]})
        pdf(DISK + "/jones/mix/Di Roe - Gate.pdf", {})
        epub(DISK + "/smith/Ann Lee/Hidden.epub", {title: "Hidden", authors: ["Ann Lee"], series: "Lanes", place: 3})
        system(() => {
            people()
            library("HOUSE", {organizationPartyId: HOME, mediaKindEnumId: "MlkBooks"})
            share(libraryOf("HOUSE"), "BOB", "Manage")
            share(libraryOf("HOUSE"), "CAROL", "Contribute")
            share(libraryOf("HOUSE"), GROUP)
            connect("HOUSE", "/jones", "BOB")
            library("SMITHS", {organizationPartyId: OTHER, mediaKindEnumId: "MlkBooks"})
            share(libraryOf("SMITHS"), "ERIN", "Manage")
            connect("SMITHS", "/smith", "ERIN")
        })
        scan()
        system(() => call("mantle.media.MediaWorkServices.run#MediaScan", {mediaSourceId: id("SMITHS")}))
        read()
        for (const row of books("BOB")) at[row.title] ??= row.mediaItemId
    },
    cleanup() {
        ec.message.clearErrors()
    },
    cleanupSpec() {
        ec.resource.makeChangeSet("runtime://tmp").delete("spec-media-books").commit(null)
    }
})

feature("a book has what its EPUB says, a PDF beside it is another edition, and one elsewhere is a question", {
    when() {
        const {book, editionList} = get("BOB", "The Lane")
        const [first, second] = Array.from(editionList)
        return {
            all: titles("BOB"),
            said: [book.authorName, book.seriesName, book.seriesText, book.releaseYear, Array.from(book.genreList).join(), book.description],
            of: [first.editionTypeEnumId, first.languageTag, first.publisher, first.identifier, first.isFixed, !!first.structureTag],
            types: [Array.from(editionList).length, second.editionTypeEnumId],
            // the cover is the EPUB's
            isCover: book.coverFile.mediaFileId === first.file.mediaFileId,
            next: book.nextBook.title,
            doubts: Array.from(ask("BOB", "MediaItemServices.get#MediaProblems", {...libraryOf("HOUSE"), problemKind: "unclear"}).bookList, row =>
                [row.book.title, row.other.title, row.book.path !== row.other.path].join()
            )
        }
    },
    then({all, said, of, types, isCover, next, doubts}) {
        all == "Gate,Gate,The Lane,The Water,The Water"
        said == ["Ann Lee, Bo Moe", "Lanes", "1", 1999, "Walks", "Of rain"]
        of == ["MetEpub", "en", "Gate Press", "9780306406157", false, true]
        types == [2, "MetPdf"]
        isCover
        next == "The Water"
        doubts == ["The Water,The Water,true"]
    }
})

feature("who manages the library says that two are one book, and nobody else is asked", {
    when() {
        const {bookList} = ask("BOB", "MediaItemServices.get#MediaProblems", {...libraryOf("HOUSE"), problemKind: "unclear"})
        const pairList = Array.from(bookList, row => ({mediaItemId: row.book.mediaItemId, otherItemId: row.other.mediaItemId}))
        const settle = who => ask(who, S + "settle#MediaBooks", {...libraryOf("HOUSE"), pairList, isSame: true})
        const refused = code(settle("CAROL"))
        const settled = settle("BOB")
        at["The Water"] = called("The Water").mediaItemId
        return {
            refused,
            settled: [settled.settledCount, settled.changedCount],
            again: settle("BOB").changedCount,
            all: titles("BOB"),
            types: Array.from(called("The Water").editionTypeList).join()
        }
    },
    then({refused, settled, again, all, types}) {
        refused == "PERMISSION_DENIED"
        settled == [1, 0]
        again == 1
        all == "Gate,Gate,The Lane,The Water"
        types == "MetEpub,MetPdf"
    }
})

feature("books are found by author, series, language, kind and words, and those of another household by nobody else", {
    when() {
        const lane = called("The Lane")
        const authors = Array.from(ask("BOB", S + "find#BookAuthors").authorList, row => row.authorName + " " + row.bookCount)
        const choices = ask("BOB", S + "get#BookChoices", {series: lane.series})
        const smiths = books("ERIN")[0]
        return {
            author: titles("BOB", {author: Array.from(lane.authorList)[0].author}),
            series: titles("BOB", {series: lane.series, orderBy: "series"}),
            language: titles("BOB", {language: "de"}),
            words: [titles("SAM", {search: "lee wat"}), titles("SAM", {search: "978-0-306-40615-7"})],
            authors: authors.join(),
            choices: [Array.from(choices.languageList).join(), Array.from(choices.kindList).join(), choices.seriesName],
            erin: titles("ERIN"),
            // the same name in her library leads to nothing of hers
            others: [
                titles("BOB", {author: Array.from(smiths.authorList)[0].author}),
                code(ask("BOB", S + "get#Book", {mediaItemId: smiths.mediaItemId})),
                titles("BOB", {mediaLibraryId: id("SMITHS")}),
                ask("BOB", S + "find#BookSeries").itemCount,
                titles("DAN")
            ]
        }
    },
    then({author, series, language, words, authors, choices, erin, others}) {
        author == "The Lane,The Water"
        series == "The Lane,The Water"
        language == "The Water"
        words == ["The Water", "The Lane"]
        authors == "Ann Lee 2,Bo Moe 1,Cy Poe 1,Di Roe 1"
        choices == ["de,en", "read", "Lanes"]
        erin == "Hidden"
        others == ["The Lane,The Water", "RECORD_UNAVAILABLE", "", 1, ""]
    }
})

feature("what a person corrects stays when the files are read again, and is taken back whole", {
    when() {
        const lane = {mediaItemIdList: [at["The Lane"]]}
        const update = (who, values) => ask(who, S + "update#BookItems", {...lane, ...values})
        const said = () => {
            const {book} = get("BOB", "The Lane")
            return [book.title, book.authorName, book.seriesName, book.seriesText, book.releaseYear, Array.from(book.heldFieldList).sort().join(" ")].join("/")
        }
        const refused = [code(update("SAM", {title: "Mine"})), code(update("BOB", {releaseYear: "soon"}))]
        const out = update("BOB", {title: "Lane One", authorName: "Ann Lee", seriesText: "1.5", releaseYear: "2001"})
        // read again
        system(() => {
            const files = ec.entity.find("mantle.media.MediaFile").condition({mediaFileId: Array.from(get("BOB", "The Lane").editionList)[0].file.mediaFileId})
            files.updateAll({workStepEnumId: "MwsDetails", nextWorkDate: 0})
        })
        read()
        const held = said()
        ask("BOB", S + "update#BookItems", {backList: out.undoList})
        const back = said()
        update("BOB", {title: "Lane Two"})
        update("BOB", {fileFieldList: ["title"]})
        read()
        return {refused, held, back, file: said()}
    },
    then({refused, held, back, file}) {
        refused == ["PERMISSION_DENIED", "NUMBER_UNKNOWN"]
        held == "Lane One/Ann Lee/Lanes/1.5/2001/creators releaseYear series title"
        back == "The Lane/Ann Lee, Bo Moe/Lanes/1/1999/"
        file == "The Lane/Ann Lee, Bo Moe/Lanes/1/1999/"
    }
})

feature("two books of one series, 1 and 2.5, are corrected at once, and taken back", {
    when() {
        const [lane, water] = [at["The Lane"], at["The Water"]]
        const update = (ids, values) => ask("BOB", S + "update#BookItems", {mediaItemIdList: ids, ...values})
        const said = () =>
            ["The Lane", "The Water"].map(title => {
                const {book} = get("BOB", title)
                return [book.seriesName, book.seriesText, Array.from(book.genreList).join()].join("/")
            })
        const placed = update([water], {seriesText: "2.5"})
        const before = said()
        const out = update([lane, water], {genre: "Rain", seriesName: "Roads"})
        const both = said()
        ask("BOB", S + "update#BookItems", {backList: out.undoList})
        const after = said()
        ask("BOB", S + "update#BookItems", {backList: placed.undoList})
        return {error: out.error || null, before, both, after}
    },
    then({error, before, both, after}) {
        error == null
        before == ["Lanes/1/Walks", "Lanes/2.5/"]
        both == ["Roads/1/Rain", "Roads/2.5/Rain"]
        after == before
    }
})

feature("a book is read by its parts by who sees it, and saved whole by who may save it", {
    when() {
        const editions = Array.from(get("BOB", "The Lane").editionList)
        const [text, pages] = editions.map(row => ({mediaFileId: row.file.mediaFileId, revision: row.file.revision}))
        system(() => share({mediaItemId: at["The Lane"]}, "DAN"))
        const open = (who, of = text) => ask(who, S + "read#BookPackage", of)
        const {bookPackage} = open("DAN")
        const member = who => ask(who, S + "get#BookMember", {...text, memberPath: "c0.xhtml", structureTag: bookPackage.structureTag})
        const whole = (who, of, more = {}) => {
            const out = ask(who, "MediaItemServices.open#MediaFile", {...of, ...more})
            return out.location ? "sent" : out.reasonCode
        }
        return {
            dan: [titles("DAN"), member("DAN").member.text.includes("It rained"), ask("DAN", S + "search#Book", {...text, query: "rained"}).found.matchList.length],
            erin: [open("ERIN").reasonCode, member("ERIN").reasonCode],
            old: open("BOB", {...text, revision: "0"}).reasonCode,
            pdf: open("BOB", pages).reasonCode,
            bob: [whole("BOB", text), whole("BOB", pages), whole("BOB", text, {size: 320})],
            saved: [whole("DAN", text), whole("DAN", pages), whole("DAN", text, {download: true})],
            parts: [
                whole("DAN", pages, {range: "bytes=0-65535"}),
                whole("DAN", pages, {range: "bytes=0-"}),
                whole("DAN", pages, {range: "bytes=9-5"}),
                whole("DAN", pages, {range: "bytes=0-9, bytes=0-9"}),
                whole("DAN", pages, {range: "bytes=0-9,20-29"}),
                whole("DAN", pages, {range: "bytes=0-99999999"}),
                whole("DAN", text, {range: "bytes=0-65535"})
            ]
        }
    },
    then({dan, erin, old, pdf, bob, saved, parts}) {
        dan == ["The Lane", true, 1]
        erin == ["notFound", "notFound"]
        old == "changed"
        pdf == "notFound"
        bob == ["sent", "sent", "sent"]
        saved == ["notFound", "notFound", "notFound"]
        parts == ["sent", "notFound", "notFound", "notFound", "notFound", "notFound", "notFound"]
    }
})

feature("stars and a place are of one person alone, and a shelf is of books", {
    when() {
        const rate = (who, rating, title = "The Lane") => ask(who, S + "rate#Book", {mediaItemId: at[title], rating})
        const first = rate("BOB", 4).wasRating
        const again = rate("BOB", null).wasRating
        rate("BOB", 5)
        const [edition] = Array.from(get("BOB", "The Lane").editionList)
        ask("BOB", "MediaProgressServices.save#MediaProgress", {
            mediaEditionId: edition.mediaEditionId,
            deviceKey: "d1",
            locator: {cfi: "epubcfi(/6/2!/4/2)", memberPath: "c0.xhtml"},
            fraction: 0.4
        })
        const mine = who => books(who, {search: "lane"}).map(row => [row.rating, row.stateEnumId, row.fraction].join())[0]
        const {mediaCollectionId} = ask("CAROL", "MediaCollectionServices.create#MediaCollection", {
            collectionTypeEnumId: "MctBookshelf",
            collectionName: "To read",
            mediaItemIdList: [at["The Water"]]
        })
        at.toRead = mediaCollectionId
        return {
            rated: [first, again, code(rate("BOB", 6)), code(rate("ERIN", 3))],
            mine: [mine("BOB"), mine("CAROL")],
            state: [titles("BOB", {state: "reading"}), titles("BOB", {state: "new"}), titles("CAROL", {state: "reading"})],
            shelf: [titles("CAROL", {mediaCollectionId}), titles("BOB", {mediaCollectionId})]
        }
    },
    then({rated, mine, state, shelf}) {
        rated == [null, 4, "RATING_UNKNOWN", "RECORD_UNAVAILABLE"]
        mine == ["5,MpsInProgress,0.4", ",,"]
        state == ["The Lane", "Gate,Gate,The Water", ""]
        shelf == ["The Water", ""]
    }
})

feature("two books that are joined are one book with one series and one author, and an Undo gives both back", {
    when() {
        const [gate] = books("BOB", {search: "roe"})
        const water = at["The Water"]
        ask("BOB", S + "update#BookItems", {mediaItemIdList: [water], description: "Of water", releaseYear: "2003"})
        const said = (search = "gate") =>
            books("BOB", {search}).map(row =>
                [row.title, row.authorName, row.seriesName, row.seriesText, row.releaseYear, Array.from(row.editionTypeList).join("+")].join("/")
            )
        const before = [said("roe"), said("water")]
        const {joinedEditionId} = ask("BOB", "MediaItemServices.join#MediaEditions", {mediaItemId: gate.mediaItemId, fromMediaItemId: water})
        read()
        const {description} = ask("BOB", S + "get#Book", {mediaItemId: gate.mediaItemId}).book
        const joined = {all: titles("BOB"), one: said("roe"), other: said("water"), description}
        const {mediaItemId} = ask("BOB", "MediaItemServices.separate#MediaEdition", {mediaEditionId: joinedEditionId, isUndo: true})
        read()
        at["The Water"] = mediaItemId
        return {before, joined, after: [said("roe"), said("water")], shelf: titles("CAROL", {mediaCollectionId: at.toRead})}
    },
    then({before, joined, after, shelf}) {
        joined.all == "Gate,Gate,The Lane"
        joined.one == ["Gate/Di Roe/Lanes/2/2003/MetEpub+MetPdf"] && joined.other == []
        joined.description == "Of water"
        before == [["Gate/Di Roe////MetPdf"], ["The Water/Ann Lee/Lanes/2/2003/MetEpub+MetPdf"]]
        after == before
        shelf == "The Water"
    }
})

feature("a join that is taken back gives each book to who added it, with what was corrected since, and a book that was joined before stays so", {
    when() {
        const [gate, other] = books("BOB", {search: "gate"}).filter(row => row.title === "Gate")
        const water = at["The Water"]
        const row = mediaItemId => ec.entity.find("mantle.media.MediaItem").condition({mediaItemId}).one()
        const added = new Date(Date.UTC(2020, 0, 2))
        system(() => {
            row(gate.mediaItemId).setAll({addedByUserId: id("CAROL")}).update()
            row(water).setAll({addedByUserId: id("SAM"), addedDate: added}).update()
        })
        const correct = title => ask("BOB", S + "update#BookItems", {mediaItemIdList: [gate.mediaItemId], title})
        const join = (mediaItemId, fromMediaItemId) =>
            ask("BOB", "MediaItemServices.join#MediaEditions", {mediaItemId, fromMediaItemId}).joinedEditionId
        const part = mediaEditionId =>
            ask("BOB", "MediaItemServices.separate#MediaEdition", {mediaEditionId, isUndo: true}).mediaItemId
        const said = mediaItemId => {
            const {title, addedByUserId, addedDate} = system(() => row(mediaItemId))
            const {editionTypeList} = books("BOB").find(one => one.mediaItemId === mediaItemId)
            const isThen = Number(addedDate) === added.getTime()
            return [title, ["SAM", "CAROL"].find(who => id(who) === addedByUserId) || addedByUserId, isThen, Array.from(editionTypeList).length].join()
        }
        correct("Gate One")
        // the other Gate comes to The Water, and both to the first
        const inner = join(water, other.mediaItemId)
        const outer = join(gate.mediaItemId, water)
        correct("Gate Two")
        const joined = said(gate.mediaItemId)
        at["The Water"] = part(outer)
        const between = [said(gate.mediaItemId), said(at["The Water"])]
        const last = part(inner)
        const parted = [said(at["The Water"]), said(last)]
        correct("Gate")
        return {joined, between, parted}
    },
    then({joined, between, parted}) {
        joined.startsWith("Gate Two,CAROL,false,")
        between == ["Gate Two,CAROL,false,1", "The Water,SAM,true,2"]
        parted == ["The Water,SAM,true,2", "Gate,,false,1"]
    }
})

feature("an agent that works for somebody is not told what they read, marked or like", {
    when() {
        ask("BOB", "MediaItemServices.set#MediaItemUser", {mediaItemIdList: [at["The Lane"]], isFavorite: true})
        const asked = parameters => call("mantle.media." + S + "find#Books", parameters).bookList
        const told = narrowed =>
            as("BOB", HOME, () => {
                const find = parameters => Array.from(narrowed ? withWithheld({tools: ["spec"]}, () => asked(parameters)) : asked(parameters))
                const titled = parameters => find(parameters).map(row => row.title).join()
                const lane = find({search: "moe lane"}).map(row => [row.title, row.rating, row.isFavorite, row.stateEnumId, row.fraction].join())
                return [titled({state: "reading"}), titled({state: "new"}) !== "", titled({isFavorite: true}), lane.join()]
            })
        return {own: told(false), agent: told(true)}
    },
    then({own, agent}) {
        own == ["The Lane", true, "The Lane", "The Lane,5,true,MpsInProgress,0.4"]
        agent == ["", false, "", "The Lane,,false,,"]
    }
})

feature("a manager who may not share with guests joins no other book to the one that a guest has", {
    when() {
        system(() => share(libraryOf("HOUSE"), "CAROL", "Manage"))
        const join = who =>
            ask(who, "MediaItemServices.join#MediaEditions", {mediaItemId: at["The Lane"], fromMediaItemId: at["The Water"]})
        return {carol: code(join("CAROL")), bob: code(join("BOB")), all: titles("BOB")}
    },
    then({carol, bob, all}) {
        carol == "PERMISSION_DENIED"
        bob == null
        all == "Gate,Gate,The Lane"
    }
})

feature("a PDF joins a book by its name only while the book's own file has it and nobody corrected which book it is", {
    when() {
        const file = name => DISK + "/jones/Ann Lee/" + name
        for (const title of ["Sky", "Hill", "Sun"]) epub(file(title + ".epub"), {title, authors: ["Ann Lee"]})
        scan()
        const {mediaItemId} = called("Hill")
        ask("BOB", S + "update#BookItems", {mediaItemIdList: [mediaItemId], releaseYear: "2001"})
        ec.resource.getLocationReference(file("Sun.epub")).move(file("Moon.epub"))
        scan()
        for (const title of ["Sky", "Hill", "Sun"]) pdf(file(title + ".pdf"), {title})
        scan()
        const later = books("BOB").filter(row => ["Sky", "Hill", "Sun"].includes(row.title))
        return {kinds: later.map(row => row.title + " " + Array.from(row.editionTypeList).join("+")).sort()}
    },
    then({kinds}) {
        kinds == ["Hill MetEpub", "Hill MetPdf", "Sky MetEpub+MetPdf", "Sun MetEpub", "Sun MetPdf"]
    }
})
