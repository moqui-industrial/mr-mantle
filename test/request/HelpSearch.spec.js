// The published help found by a customer's own words, in titles and in texts (KnowledgeServices' customer-visible suggestions, Knowledge.js
// helpSearch, ArticleSearch.js; the Support app's get#SupportHome): which of ten articles a question finds and which question finds none, the
// languages, the part of a long article; and that nothing but the published text of what the asker may read is found or counts in anything,
// though the words of a text are kept from one search to the next.
// Standalone: a spec-local organization, site, customer and wiki spaces, authorization disabled (the rules are the services' own).
// Run: ./moq test mr-mantle --spec HelpSearch
const org = "HSR_ORG",
    siteId = "HSR_SITE",
    customer = "HSR_CUST",
    since = "2000-01-01T00:00:00Z"
const W = "org.moqui.resource.WikiServices.",
    PAGE = "moqui.resource.wiki.WikiPage",
    SPACE = "moqui.resource.wiki.WikiSpace",
    SOURCE = "mantle.request.support.ServiceKnowledgeSource"
// the password the specs sign in with
const SIGN_IN = {currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394", passwordHashType: "SHA", timeZone: "UTC"}
const knowledge = ec.resource.script("component://mr-mantle/service/mantle/request/Knowledge.js")
const search = ec.resource.script("component://mr-mantle/service/mantle/request/ArticleSearch.js")
const make = (entity, fields) => call("create#" + entity, fields)
const change = (entity, fields) => call("update#" + entity, fields)

// a version of a page, published when asked: its id and version
function page(wikiSpaceId, path, pageText, publish = true) {
    const names = path.split("/"),
        pageName = names.pop(),
        out = call(W + "update#WikiPage", {wikiSpaceId, parentPath: names.join("/"), pageName, pageText})
    if (publish) call(W + "set#PublishedVersion", {wikiPageId: out.wikiPageId, publishedVersionName: out.versionName})
    return {wikiPageId: out.wikiPageId, versionName: out.versionName}
}
const source = (id, wikiSpaceId, pagePathPrefix, audienceEnumId, organizationPartyId = org) =>
    make(SOURCE, {
        serviceKnowledgeSourceId: "HSR_" + id,
        organizationPartyId,
        wikiSpaceId,
        pagePathPrefix,
        audienceEnumId,
        localeLanguage: "en",
        allowSuggestions: "Y",
        fromDate: since
    })
// what an operation of the Support app answers to a visitor (null), or to who is signed in
function asked(name, query, username = null) {
    if (username) login(username)
    else logout()
    ec.artifactExecution.disableAuthz()
    try {
        const {result} = ec.service
            .sync()
            .throwOnError(true)
            .name("mantle.request.SupportCaseServices." + name)
            .parameters({input: {siteId, query}})
            .call()
        return result
    } finally {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
// the titles the Support page finds
const titles = (query, username = null) => asked("get#SupportHome", query, username).articleList.map(({title}) => title)

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const partyId of [org, "HSR_ORG2"]) {
            make("mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization", ownerPartyId: "_NA_"})
            make("mantle.party.Organization", {partyId, organizationName: "Help Search " + partyId})
            make("mantle.party.PartyRole", {partyId, roleTypeId: "OrgInternal"})
        }
        make("mantle.request.support.ServicePolicy", {organizationPartyId: org, fromDate: since})
        make("mantle.party.Party", {partyId: customer, partyTypeEnumId: "PtyPerson", ownerPartyId: org})
        make("mantle.party.Person", {partyId: customer, firstName: "Dee", lastName: "Spec"})
        make("mantle.party.PartyRole", {partyId: customer, roleTypeId: "Customer"})
        const emailAddress = "dee@hsr.example.test"
        make("moqui.security.UserAccount", {userId: customer, username: customer, partyId: customer, emailAddress, ...SIGN_IN})
        make("moqui.security.public.VerifiedAddress", {userId: customer, emailAddress, verifiedDate: ec.user.nowTimestamp})
        make("mantle.public.PublicSite", {
            ...{siteId, ownerPartyId: org, name: "Help search spec", statusId: "PsiPublished"},
            ...{registrationModeEnumId: "PrmInvitation", locale: "en", timeZone: "UTC", policyRevision: 1, generation: 1}
        })
        make("mantle.public.PublicSiteHost", {hostname: "hsr.example.test", siteId, canonical: "Y"})
        make("mantle.public.PublicSiteApp", {
            ...{siteId, appMountId: "support", appCode: "support", pathPrefix: "/support", disabled: "N", targetId: org}
        })
        for (const wikiSpaceId of ["HSRHELP", "HSRMORE"])
            call(W + "create#WikiSpace", {wikiSpaceId, description: "Help search " + wikiSpaceId})
        source("PUBLIC", "HSRHELP", "public", "RecPublic")
        source("CUSTOMERS", "HSRHELP", "customers", "RecExternal")
        source("STAFF", "HSRHELP", "public/staff", "RecInternal")
        source("MORE", "HSRMORE", null, "RecPublic")
        source("OTHER", "HSRHELP", "other", "RecPublic", "HSR_ORG2")
    },
    cleanupSpec() {
        ec.artifactExecution.disableAuthz()
        for (const entity of ["PublicSiteApp", "PublicSiteHost", "PublicSite"])
            ec.entity
                .find("mantle.public." + entity)
                .condition({siteId})
                .deleteAll()
        login("john.doe")
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    }
})

const HELP = {
    "Damaged goods":
        "If something arrives damaged, take a photo of it and of the box, and keep both. Open a case at Support within 14 days, with the order " +
        "number and the photos. We answer within two working days. Do not send anything back before we have said so.",
    Refunds:
        "We pay the money to the card or account it came from. It takes up to ten working days after the goods are back with us. A refund covers " +
        "the price of the goods and the first delivery. If you send only part of an order back, the delivery is not refunded.",
    "Returning an order":
        "You can return unused goods within 30 days of delivery. Ask for a return at Support, print the label and put it on the box. Hygiene items " +
        "and goods made to measure cannot be returned.",
    "Delivery times":
        "Orders placed before noon leave the same day. In this country a parcel takes two to four days, abroad up to ten. You get a mail with a " +
        "tracking number when the parcel leaves. Nobody at home? The carrier tries again on the next working day.",
    "Paying by invoice":
        "Companies with an account can pay by invoice within 30 days. Private customers pay by card, by bank transfer or on delivery. Your invoice " +
        "is under Billing. A lost invoice can be printed there again.",
    "Caring for cast iron":
        "Wash the pot by hand with hot water and dry it at once. Never put it into the dishwasher. Rub it with a thin layer of oil. Rust can be " +
        "taken off with steel wool. Then oil the pot and bake it for an hour at 200 degrees.",
    "Changing your password":
        "Open your account, choose Security and then Password. The new one has at least twelve characters. If you forgot it, choose Forgot password " +
        "on the page to sign in, and we mail you a link.",
    Warranty:
        "Our kettles and lamps have a warranty of two years. It covers faults of material and of manufacture, not wear. Send us the serial number " +
        "and a copy of the receipt.",
    "Gift cards":
        "A gift card is valid for three years. You can spend it in several purchases. The balance is on the page Gift cards. Lost cards cannot be replaced.",
    "Opening hours of the shop":
        "The shop in Mill Lane is open from Monday to Saturday, nine to six. On public holidays it is closed. Parking is behind the building."
}
/** The first article of some that a question finds, by their titles and texts in a language, or "". */
function first(question, articles, language = "en") {
    const names = Object.keys(articles),
        [hit] = search.rank(
            question,
            names.map(name => ({...search.indexOf(name, articles[name], language), language}))
        )
    return hit ? names[hit.at] : ""
}

feature(
    "a question in a customer's own words finds the article that answers it first, and one that is on no article's matter finds none",
    {
        when() {
            const asked = {
                "The teapot I bought is broken": "Damaged goods",
                "I want to send something back": "Returning an order",
                "How long until I get my money back?": "Refunds",
                "Do you refund me?": "Refunds",
                "When will my parcel come?": "Delivery times",
                "I need a copy of my bill": "Paying by invoice",
                "there is rust on my pan, how do I get it off": "Caring for cast iron",
                "I can't log in, I forgot my password": "Changing your password",
                "is there a guarantee on lamps": "Warranty",
                "Where can I park?": "Opening hours of the shop",
                // common words alone, of which articles have some
                "Can you help me with my order today?": "",
                "What is the best way to get to the city?": "",
                "Tell me a story about a good friend": "",
                // what no article has
                "Who won the football match yesterday?": "",
                Помогите: "",
                "?!": ""
            }
            return {
                wrong: Object.entries(asked)
                    .filter(([question, title]) => first(question, HELP) !== title)
                    .map(([question]) => [question, first(question, HELP)])
            }
        },
        then({wrong}) {
            assert.deepEqual(wrong, [])
        }
    }
)

feature(
    "an article whose whole title is in the question is found, though its words are common, and a slip in a word finds the title's",
    {
        when() {
            const some = {
                    "Opening hours": "We are here from Monday to Saturday.",
                    Prices: "All are with tax.",
                    Refunds: "Within ten days.",
                    "Changing your password": "Choose Security."
                },
                of = (...questions) => questions.map(question => first(question, some))
            return {
                whole: of("what are your opening hours on Sunday", "prices for bulk", "price of a kettle"),
                part: of("is it open on Sunday", "how many hours of sun are there"),
                slips: of("how do i reset my pasword", "passwrod lost", "refnd", "refuund for me", "refumd"),
                // another word: two slips, another first letter, or too short
                others: of("passport", "defund the club", "prigs"),
                // a word that some article has is no slip
                own: first("the lining", {"Living room": "Sofas.", Coats: "They have a silk lining."})
            }
        },
        then({whole, part, slips, others, own}) {
            assert.deepEqual(whole, ["Opening hours", "Prices", "Prices"])
            assert.deepEqual(part, ["", ""])
            assert.deepEqual(slips, ["Changing your password", "Changing your password", "Refunds", "Refunds", "Refunds"])
            assert.deepEqual(others, ["", "", ""])
            own == "Coats"
        }
    }
)

feature("a title counts more than a text, more words more than fewer and a rare word more than one that most have", {
    when() {
        const order = (question, articles) => {
            const names = Object.keys(articles)
            return search.rank(question, names.map(name => ({...search.indexOf(name, articles[name], "en"), language: "en"}))).map(({at}) => names[at]).join() // prettier-ignore
        }
        const kettles = Object.fromEntries(
            ["A", "B", "C", "D", "E", "F"].map(name => [name, "A kettle." + (name === "E" ? " Lime scale." : "")])
        )
        return {
            title: order("kettle", {Boiling: "Fill the kettle. A kettle whistles. The kettle is hot.", Kettles: "They boil."}),
            words: order("kettle lid whistle", {
                One: "The kettle.",
                Three: "The kettle has a lid and a whistle.",
                Two: "The kettle has a lid."
            }),
            rare: order("lime in the kettle", kettles),
            most: order("is the kettle heavy", kettles)
        }
    },
    then(r) {
        r.title == "Kettles,Boiling"
        r.words == "Three,Two"
        r.rare == "E"
        r.most == ""
    }
})

feature(
    "an article written in another language is found in it; without lists of its words a title's word or two of the text are asked for",
    {
        when() {
            const es = {
                    Reembolsos: "Devolvemos el dinero a la tarjeta en diez días.",
                    "Productos dañados": "Haga una foto y abra un caso."
                },
                de = {"Beschädigte Ware": "Machen Sie ein Foto.", Rücksendung: "Unbenutzte Ware nehmen wir 30 Tage lang an."},
                zh = {退款说明: "我们会在十天内把钱退回到您的银行卡。", 商品损坏: "请拍照并联系客服。"},
                ru = {
                    "Возврат товара": "Вы можете вернуть неиспользованный товар в течение 30 дней.",
                    Доставка: "Посылка идёт от двух до четырёх дней."
                }
            return {
                found: [
                    first("¿Cómo pido un reembolso?", es, "es"),
                    first("Mi tetera llegó rota", es, "es"),
                    first("Meine Kanne ist kaputt", de, "de"),
                    first("Wie kann ich etwas zurückschicken?", de, "de"),
                    first("我想退款", zh, "zh"),
                    first("Как оформить возврат?", ru, "ru"),
                    first("Хочу вернуть неиспользованный чайник", ru, "ru")
                ],
                none: [
                    first("¿Qué tiempo hace mañana?", es, "es"),
                    first("Wie wird das Wetter morgen?", de, "de"),
                    first("Где моя посылка?", ru, "ru")
                ]
            }
        },
        then({found, none}) {
            assert.deepEqual(found, [
                "Reembolsos",
                "Productos dañados",
                "Beschädigte Ware",
                "Rücksendung",
                "退款说明",
                "Возврат товара",
                "Возврат товара"
            ])
            assert.deepEqual(none, ["", "", ""])
        }
    }
)

feature("of a long article its opening and the parts around the question's words are given, within the length asked for", {
    when() {
        const filler = n => Array.from({length: n}, (_, i) => `Sentence ${i} is on plain matters.`).join(" "),
            text = `This is how we send. ${filler(60)}\n\nA kettle with a cracked spout is replaced at once.\n\n${filler(80)}`
        return {
            text,
            part: search.passage(text, "my kettle has a crack", "en", 1000),
            other: search.passage(text, "zebra", "en", 1000),
            whole: search.passage("Short.", "kettle", "en", 1000)
        }
    },
    then({text, part, other, whole}) {
        part.startsWith("This is how we send.") &&
            part.includes("A kettle with a cracked spout is replaced at once.") &&
            part.includes("\n(...)\n")
        part.length <= 1010 && other.length <= 1010 && part.length > 600
        text.startsWith(other.replace(/\n\(\.\.\.\)$/, "")) && !other.includes("spout")
        whole == "Short."
    }
})

feature(
    "only the published text of what the asker may read is found, at once after a change, though the words of a text are kept",
    {
        when() {
            const of = (path, word, publish) => page("HSRHELP", path, `<p>All about the ${word}.</p>`, publish),
                both = word => [titles(word).join(), titles(word, customer).join()]
            const open = of("public/Alpha", "zebra")
            of("customers/Beta", "yak")
            of("public/staff/Gamma", "walrus")
            of("public/Delta", "vulture", false)
            of("other/Epsilon", "urchin")
            page("HSRHELP", "public/Zeta", '<p title="tapir">Plain words.</p><!-- the squid --><script>let ocelot</script>')
            const more = page("HSRMORE", "Eta", "<p>All about the raven.</p>")
            const before = {
                audiences: ["zebra", "yak", "walrus", "vulture", "urchin", "raven"].map(both),
                unseen: ["tapir", "squid", "ocelot"].map(both)
            }
            // a newer text that nobody published, then published
            const newer = of("public/Alpha", "quokka", false),
                draft = ["zebra", "quokka"].map(both)
            call(W + "set#PublishedVersion", {wikiPageId: open.wikiPageId, publishedVersionName: newer.versionName})
            const published = ["zebra", "quokka"].map(both),
                // each with the words kept from the search before, and back again after it
                during = (entity, key, fields, back, word) => {
                    change(entity, {...key, ...fields})
                    try {
                        return both(word)
                    } finally {
                        change(entity, {...key, ...back})
                    }
                },
                alpha = {wikiPageId: open.wikiPageId},
                openSource = {serviceKnowledgeSourceId: "HSR_PUBLIC"}
            const changed = {
                withdrawn: during(PAGE, alpha, {publishedVersionName: null}, {publishedVersionName: newer.versionName}, "quokka"),
                restricted: during(PAGE, alpha, {restrictView: "Y"}, {restrictView: "N"}, "quokka"),
                space: during(SPACE, {wikiSpaceId: "HSRMORE"}, {restrictView: "Y"}, {restrictView: "N"}, "raven"),
                customersOnly: during(
                    SOURCE,
                    openSource,
                    {audienceEnumId: "RecExternal"},
                    {audienceEnumId: "RecPublic"},
                    "quokka"
                ),
                internal: during(SOURCE, openSource, {audienceEnumId: "RecInternal"}, {audienceEnumId: "RecPublic"}, "quokka"),
                ended: during(SOURCE, openSource, {thruDate: ec.user.nowTimestamp}, {thruDate: null}, "quokka")
            }
            const again = both("quokka")
            // another title of the same version, and another language of the source
            const renamed = [both("alpha")]
            call(W + "move#WikiPage", {
                wikiPageId: open.wikiPageId,

                toParentPath: "public",
                toPageName: "Omega"
            })
            renamed.push(...["alpha", "omega", "quokka"].map(both))
            call(W + "move#WikiPage", {
                wikiPageId: open.wikiPageId,

                toParentPath: "public",
                toPageName: "Alpha"
            })
            of("public/Theta", "perdidas")
            const spoken = [
                both("perdido"),
                during(SOURCE, openSource, {localeLanguage: "es"}, {localeLanguage: "en"}, "perdido")
            ]
            call(W + "move#WikiPage", {wikiPageId: open.wikiPageId, toParentPath: "public/staff"})
            const moved = both("quokka")
            call(W + "delete#WikiPage", {wikiPageId: more.wikiPageId})
            return {before, draft, published, changed, again, renamed, spoken, moved, deleted: both("raven")}
        },
        then({before, draft, published, changed, again, renamed, spoken, moved, deleted}) {
            const none = ["", ""],
                alpha = ["Alpha", "Alpha"]
            assert.deepEqual(before.audiences, [alpha, ["", "Beta"], none, none, none, ["Eta", "Eta"]])
            assert.deepEqual(before.unseen, [none, none, none])
            assert.deepEqual(
                [draft, published],
                [
                    [alpha, none],
                    [none, alpha]
                ]
            )
            assert.deepEqual(changed, {
                withdrawn: none,
                restricted: none,
                space: none,
                customersOnly: ["", "Alpha"],
                internal: none,
                ended: none
            })
            assert.deepEqual([again, moved, deleted], [alpha, none, none])
            assert.deepEqual(renamed, [alpha, none, ["Omega", "Omega"], ["Omega", "Omega"]])
            assert.deepEqual(spoken, [none, ["Theta", "Theta"]])
        }
    }
)

feature("an article that the asker may not read counts in nothing: neither in how rare a word is, nor in how many are listed", {
    when() {
        const say = (part, names, text) => names.forEach(name => page("HSRHELP", `${part}/${name}`, `<p>${text}</p>`))
        // six for everybody, a third of them with the word, and more for customers that all have it, in the title too
        say("public", ["Lids 1", "Lids 2"], "A samovar has a lid.")
        say("public", ["Tea 1", "Tea 2", "Tea 3", "Tea 4"], "Tea is a plant.")
        const alone = titles("the samovar leaks")
        say(
            "customers",
            Array.from({length: 12}, (_, i) => `Samovar trade ${i}`),
            "A samovar for a trader."
        )
        return {alone, visitor: titles("the samovar leaks"), customers: titles("the samovar leaks", customer)}
    },
    then({alone, visitor, customers}) {
        assert.deepEqual(alone, ["Lids 1", "Lids 2"])
        assert.deepEqual(visitor, alone)
        customers.length == 0
    }
})

feature(
    "a text is read once for all who search at the same time, within the time a search has, and only at the version its page names",
    {
        when() {
            page("HSRMORE", "Lamp", "<p>All about the wick.</p>")
            const {wikiPageId} = ec.entity.find(PAGE).condition({wikiSpaceId: "HSRMORE", pagePath: "Lamp"}).one(),
                row = ec.entity.find(PAGE).condition({wikiPageId}).one(),
                article = {page: row, source: {localeLanguage: "en"}},
                key = ["HSRMORE", wikiPageId, row.publishedVersionName, "en", "Lamp"].join(" "),
                cache = ec.cache.getCache("mantle.request.articleWords"),
                isRead = readingMs => knowledge.articleWords([article], readingMs)[0].text.includes(" wick "),
                hasText = version =>
                    knowledge.publishedBody({wikiSpaceId: "HSRMORE", pagePath: "Lamp", publishedVersionName: version}) != null
            // a text that came by the storage and not by the wiki, which cleans what it is given: a customer gets nothing that a browser would run
            const written = () => {
                const {pageReference} = call(W + "get#PublishedWikiPageText", {wikiSpaceId: "HSRMORE", pagePath: "Lamp"})
                pageReference.putText('<p onclick="light()">All about the wick.</p><script>let ocelot</script>')
                change(PAGE, {wikiPageId, publishedVersionName: pageReference.currentVersion.versionName})
                return knowledge.publishedBody(ec.entity.find(PAGE).condition({wikiPageId}).one())
            }
            cache.remove(key)
            const late = isRead(0)
            // another search reads it now, or began to and was cut off
            cache.put("reading " + key, Date.now())
            const besides = isRead()
            cache.put("reading " + key, Date.now() - 60000)
            const after = isRead()
            return {
                read: [late, besides, after],
                claimed: cache.containsKey("reading " + key),
                versions: [hasText(row.publishedVersionName), hasText("no-such")],
                body: written()
            }
        },
        then({read, claimed, versions, body}) {
            body.includes("wick") && !/script|onclick/.test(body)
            assert.deepEqual(read, [false, false, true])
            !claimed
            assert.deepEqual(versions, [true, false])
        }
    }
)

feature("a search lists the published pages of the asker's sources alone, so no other takes a place of the most it reads", {
    when() {
        const at = (pagePathPrefix, audience) => ({wikiSpaceId: "HSRLIST", pagePathPrefix, audienceEnumId: audience}),
            whole = at(null, "RecPublic"),
            staff = at("staff", "RecInternal"),
            faq = at("staff/faq", "RecPublic"),
            sources = [whole, staff, faq],
            within = (all, offered) =>
                Array.from(
                    ec.entity
                        .find(PAGE)
                        .condition({wikiSpaceId: "HSRLIST"})
                        .condition(knowledge.offeredPart(all, offered))
                        .orderBy("pagePath")
                        .list(),
                    row => row.pagePath
                ).sort()
        call(W + "create#WikiSpace", {wikiSpaceId: "HSRLIST", description: "Help search list"})
        for (const path of ["One", "staff/Two", "staff/faq/Three", "staffing/Four"]) page("HSRLIST", path, "<p>Text</p>")
        page("HSRLIST", "Five", "<p>Text</p>", false)
        const {wikiPageId} = page("HSRLIST", "Six", "<p>Text</p>")
        change(PAGE, {wikiPageId, restrictView: "Y"})
        return {
            lists: [within(sources, [whole, faq]), within(sources, [faq]), within([whole], [whole])],
            // an internal source of the same place has it
            none: knowledge.offeredPart([whole, at(null, "RecInternal")], [whole])
        }
    },
    then({lists, none}) {
        assert.deepEqual(lists, [
            ["One", "staff/faq/Three", "staffing/Four"],
            ["staff/faq/Three"],
            ["One", "staff/Two", "staff/faq/Three", "staffing/Four"]
        ])
        none == null
    }
})

feature("who has searched the Support page a lot waits, while the page stands and nobody else's search is held up", {
    when() {
        page("HSRMORE", "Kite", "<p>All about the spar.</p>")
        const fill = key => {
                for (let at = 0; at < 120; at++)
                    call("org.moqui.public.AccountServices.record#Attempt", {
                        input: {key: "support-search:" + key, limit: 1000, windowMillis: 600000}
                    })
            },
            of = (name, query, username) => {
                const {articleList, searchLimited} = asked(name, query, username)
                return [articleList.map(({title}) => title).includes("Kite"), !!searchLimited]
            },
            HOME = "get#SupportHome",
            before = of(HOME, "spar")
        fill(ec.resource.script("component://framework/service/org/moqui/public/Account.js").requesterKey())
        const anonymous = {
            searched: of(HOME, "spar"),
            listed: asked(HOME, "").articleList.length > 0,
            signedIn: of(HOME, "spar", customer),
            // the questions to Grok have limits of their own
            byServer: of("find#HelpArticles", "spar")
        }
        fill("user:" + customer)
        return {
            before,
            anonymous,
            account: [
                of(HOME, "spar", customer),
                of("get#CaseIntake", "spar", customer),
                of("find#HelpArticles", "spar", customer)
            ]
        }
    },
    then({before, anonymous, account}) {
        assert.deepEqual(before, [true, false])
        assert.deepEqual(anonymous, {searched: [false, true], listed: true, signedIn: [true, false], byServer: [true, false]})
        assert.deepEqual(account, [
            [false, true],
            [false, true],
            [true, false]
        ])
    }
})
