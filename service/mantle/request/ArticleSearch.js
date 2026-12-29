// How the published help finds articles for a question in a customer's own words (Knowledge.js helpSearch): what a text is indexed as,
// which articles are hits and in which order, and the part of a long article that is about the question. Nothing here reads a record or
// knows who asks: it is given articles that the asker may read, and how rare a word is counts among those alone, so no other can show.
//
// - A word is compared by its stem, in the language of the article's source: refund, refunds, refunded; broke, broken.
// - Words that every sentence has (stop) are left out. Words that any customer writes (common) help an article along and find none alone.
// - A few words that customers use for the same thing (kin) find each other, for less.
// - A hit has an uncommon word in its title or, in a language with lists here, in its text; in any other language a word of its title
//   or two of its text. A question of nothing but common words finds what has all of them, two or more or in the title.
// - An article whose whole title is in the question is a hit too, however common its words: "your opening hours on Sunday", Opening hours.
// - A word of the question that no article has stands for the word of a title that is one slip away (nearWord), for less.
// hemp: mr-mantle:process/ShareKnowledge
const list = text => text.trim().split(/\s+/)
/** Small letters without accents, as words are compared. */
const fold = text =>
    String(text || "")
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/ß/g, "ss")

/** Takes the first of some endings (the longest first) off a word that keeps at least so many letters. */
const without = (word, endings, least) => {
    const ending = endings.find(one => word.endsWith(one) && word.length - one.length >= least)
    return ending ? word.slice(0, -ending.length) : word
}

// ===== the languages =====
const ENGLISH_FORMS = Object.fromEntries(
    list(
        "broke:break broken:break breakage:break sent:send bought:buy paid:pay lost:lose came:come went:go got:get kept:keep took:take taken:take " +
            "gave:give given:give sold:sell tore:tear torn:tear wore:wear worn:wear stole:steal stolen:steal chose:choose chosen:choose shipped:ship"
    ).map(pair => pair.split(":"))
)
function englishStem(word) {
    if (Object.hasOwn(ENGLISH_FORMS, word)) return englishStem(ENGLISH_FORMS[word])
    if (word.length < 4) return word
    let stem = word
    if (stem.length > 4 && stem.endsWith("ies")) stem = stem.slice(0, -3) + "y"
    else if (/(?:s|x|z|ch|sh)es$/.test(stem)) stem = stem.slice(0, -2)
    else if (/[^siu]s$/.test(stem)) stem = stem.slice(0, -1)
    if (!stem.endsWith("eed")) stem = without(stem, ["ation", "able", "ment", "ing", "ed", "ly"], 3)
    stem = without(stem, ["al", "y"], 5)
    if (stem.length > 3 && /([b-df-hj-np-rtvz])\1$/.test(stem)) stem = stem.slice(0, -1)
    return stem.length > 3 && stem.endsWith("e") ? stem.slice(0, -1) : stem
}
const ROMANCE_ENDINGS = list(
    "amientos imientos amiento imiento aciones ements acion iendo ement aison mente adas ados idas idos ando ada ado ida ido ees es ee er ar ir ez as os a e i o s"
)
const GERMAN_ENDINGS = list("ungen ung enden ende ten tes ter tem et en er es em te e n s t")
function germanStem(word) {
    // geliefert, gebrochen
    const bare = /^ge.{4,}(?:t|en)$/.test(word) ? word.slice(2) : word
    return without(bare, GERMAN_ENDINGS, 4)
}

const LANGUAGES = {
    en: {
        stem: englishStem,
        stop:
            "the and for with that this these those from have has had having not are was were been being you your yours our ours his her hers its their theirs " +
            "them they she him who whom whose what when where which why how can could cant cannot does doesn doesnt did didn didnt don dont done isn isnt wasn " +
            "aren won wont wouldn couldn shouldn haven hasn will would shall should may might must into out about after before over under than then there here " +
            "very just also too but because while until some any all both each every few more most much many other such only own same again once ever never " +
            "always still yet already maybe perhaps please thanks thank hello dear hey sorry yes per via off onto upon let lets one two something anything " +
            "nothing everything someone anyone somebody anybody everybody thing things stuff really actually able like want wants wanted need needs needed " +
            "help helps support question questions article articles tell know think say said ask asked asking wonder wondering possible happen happens happened",
        common:
            "order buy shop store product item goods day today tomorrow yesterday week month year hour minute time date long soon late early quick fast send " +
            "back get give take make put go come see look find show use try work keep new old good bad best nice great big small first last next number " +
            "name people person friend family money price cost cheap expensive open close start stop change wrong problem issue email mail phone call " +
            "write read website web site page online company customer service home house place way part piece kind sort lot left right live love hate right " +
            "answer free full high low world country city weather story",
        kin: [
            "damage,break,defective,faulty,crack,smash,shatter",
            "return,send back,give back,bring back",
            "refund,reimburse,money back",
            "deliver,ship,parcel,package,arrive",
            "invoice,receipt,bill",
            "exchange,swap,replace",
            "repair,fix,mend",
            "warranty,guarantee"
        ]
    },
    es: {
        stem: word => without(word, ROMANCE_ENDINGS, 3),
        stop:
            "que como cuando donde cual cuales quien quienes cuanto cuanta cuantos por para con sin sobre entre hasta desde hacia los las del una uno unos unas " +
            "este esta esto estos estas ese esa eso aquel aquella mis tus sus nuestro nuestra ustedes usted ellos ellas nosotros muy mas menos tambien pero " +
            "porque pues entonces aqui alli hay soy eres son estoy estan estamos fue fueron ser estar haber tener tengo tiene tienen puedo puede pueden podria " +
            "poder quiero quiere quisiera necesito necesita hacer hago hace favor gracias hola algo nada todo toda todos todas otro otra siempre nunca ahora " +
            "ayuda pregunta articulo articulos",
        common:
            "pedido pedir pido comprar compra tienda producto dia dias hoy manana ayer semana mes ano hora tiempo tarde pronto enviar mandar dar tomar ver mirar " +
            "usar nuevo viejo bueno malo mejor grande pequeno primero ultimo numero nombre dinero precio problema correo telefono llamar pagina casa parte " +
            "cambiar cambio empresa cliente",
        kin: [
            "danado,roto,romper,rota,defectuoso,averiado,estropeado",
            "reembolso,devolver dinero",
            "devolucion,devolver,devuelvo,devoluciones",
            "envio,entrega,paquete,llegar",
            "factura,recibo",
            "garantia"
        ]
    },
    fr: {
        stem: word => without(word, ROMANCE_ENDINGS, 3),
        stop:
            "que qui quoi quand comment pourquoi combien les des une par pour avec sans sur sous dans entre vers chez est sont suis etes etre avoir avez avons ont " +
            "mon mes ton tes son ses notre nos votre vos leur leurs nous vous ils elles elle cette ces cet tres plus moins aussi mais donc alors car ici " +
            "peux peut pouvez pouvoir pourrais veux voudrais besoin faire fait faut merci bonjour quelque chose rien tout tous toute toutes autre jamais " +
            "toujours maintenant aide question article articles pas",
        common:
            "commande commander acheter achat magasin boutique produit jour jours aujourd hui demain hier semaine mois annee heure temps tard bientot envoyer " +
            "donner prendre voir utiliser nouveau vieux bon mauvais meilleur grand petit premier dernier numero nom argent prix probleme mail telephone " +
            "appeler page maison partie changer entreprise client",
        kin: [
            "casse,endommage,abime,defectueux",
            "retour,retourner,renvoyer",
            "livraison,livrer,colis,arriver",
            "facture,recu",
            "echange,remplacer"
        ]
    },
    de: {
        stem: germanStem,
        stop:
            "der die das den dem des ein eine einen einem einer eines und oder aber nicht kein keine keinen mit von vom zum zur bei beim aus auf fur uber unter nach " +
            "vor seit ohne gegen durch wie was wer wen wem wann warum wieso welche welcher welches ist sind war waren bin sein hat habe haben hatte wird werde " +
            "werden wurde kann kannst konnen konnte muss mussen soll sollen will wollen mochte darf durfen ich mich mir mein meine meinen meiner sie ihr ihre ihren " +
            "ihnen wir uns unser unsere euch man sich auch noch nur schon sehr mehr viel hier dort dann wenn weil dass etwas nichts alles alle immer nie bitte " +
            "danke hallo gibt brauche hilfe frage artikel machen mache tun",
        common:
            "bestellen bestellung kaufen gekauft shop laden produkt ware tag tage heute morgen gestern woche monat jahr stunde zeit spat bald schicken senden geben " +
            "nehmen sehen finden neu alt gut schlecht beste gross klein erste letzte nummer name geld preis problem mail telefon anrufen seite haus teil andern firma " +
            "kunde",
        kin: [
            "beschadigt,kaputt,defekt,zerbrochen",
            "rucksendung,zuruckschicken,zurucksenden,zuruckgeben,retoure,ruckgabe",
            "erstattung,ruckerstattung,geld zuruck",
            "lieferung,versand,paket,ankommen",
            "rechnung,quittung",
            "umtausch,umtauschen,ersatz",
            "reparatur,reparieren",
            "garantie,gewahrleistung"
        ]
    },
    // its words are pairs of signs, between the signs that only join
    zh: {
        stem: word => word,
        stop: "",
        // signs that say enough by themselves too
        alone: "坏破退换修",
        joins: "的了是在我你您他她它们和与或也都就不没有很吗呢吧啊把被给对从到要想能会可请问怎么什哪谁为何多少这那个些一",
        common: "订单 购买 商店 产品 商品 东西 今天 明天 昨天 时间 问题 客服 帮助 文章 网站 电话 公司 客户",
        kin: ["损坏,破损,坏掉", "退货,退回", "退款,退钱", "发货,配送,送货,快递", "发票,收据", "保修,保证"]
    }
}
/** Any other language: the beginning of a word stands for it, and its short words are left out, as most of them only join. */
const OTHER = {stem: word => word.slice(0, 5), least: 5, stop: "", common: "", kin: [], isOther: true}

/** The scripts that put no spaces between words, and how many signs stand for one there. */
const RUNS =
    /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]+|[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]+/gu
const isTriple = run => /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u.test(run)

const prepared = new Map()
/** The lists of a language, by stem. */
function languageOf(code) {
    const id = Object.hasOwn(LANGUAGES, code) ? code : ""
    if (!prepared.has(id)) {
        const of = LANGUAGES[id] || OTHER,
            stems = text => new Set(list(fold(text)).map(of.stem))
        prepared.set(id, {
            ...of,
            stop: new Set(list(fold(of.stop))),
            common: stems(of.common),
            joins: new Set(of.joins || ""),
            alone: new Set(of.alone || ""),
            // [[["return"], ["send", "back"]], ...]
            kin: of.kin.map(group => group.split(",").map(one => list(fold(one)).map(of.stem)))
        })
    }
    return prepared.get(id)
}
/** The signs of a script without spaces, by twos or threes, between those that only join. */
function signsOf(run, {joins, alone}) {
    const signs = Array.from(run),
        size = isTriple(run) ? 3 : 2,
        out = signs.filter(one => alone.has(one))
    for (let at = 0; at + size <= signs.length; at++) {
        const some = signs.slice(at, at + size)
        if (!some.some(one => joins.has(one))) out.push(some.join(""))
    }
    return out
}
/** The words of a text in their order, with those that come again: [{stem, word}], word being what was written where a stem was made of it. */
function wordsOf(text, code) {
    const language = languageOf(code),
        out = []
    for (const word of fold(text)
        .normalize("NFC")
        .split(/[^\p{L}\p{N}\p{M}]+/u)) {
        if (!word) continue
        if (word.search(RUNS) >= 0) {
            for (const run of word.match(RUNS)) out.push(...signsOf(run, language).map(stem => ({stem})))
            for (const rest of word.split(RUNS)) if (rest.length >= 3) out.push({stem: rest})
        } else if (/\p{N}/u.test(word)) {
            if (word.length >= 2) out.push({stem: word})
        } else if (word.length >= (language.least || 3) && !language.stop.has(word)) out.push({stem: language.stem(word), word})
    }
    return out
}
const stemsOf = (text, code) => wordsOf(text, code).map(({stem}) => stem)

// ===== a question =====
const WORDS = 12,
    TITLE = 4,
    COMMON = 0.25,
    KIN = 0.6
/** What a question looks for in a language: [{stem, word, isCommon, kin: [stem]}], each word once and the first WORDS of them. */
function wantedOf(question, code) {
    const {common, kin, isOther} = languageOf(code),
        words = new Map()
    for (const {stem, word} of wordsOf(question, code)) if (words.size < WORDS && !words.has(stem)) words.set(stem, word)
    const has = new Set(words.keys()),
        wanted = Array.from(words, ([stem, word]) => ({stem, word, isCommon: common.has(stem), kin: []}))
    for (const group of kin) {
        const said = group.find(words => words.every(one => has.has(one)))
        if (!said) continue
        const others = group.filter(words => words.length === 1 && !has.has(words[0])).map(([one]) => one)
        // what is said in two words ("send back") is a word of its own
        if (said.length > 1) wanted.push({stem: said.join(" "), isCommon: false, kin: others})
        else wanted.find(({stem}) => stem === said[0]).kin.push(...others)
    }
    return {wanted, isOther: !!isOther}
}
/** How often a stem is in a text of stems, from 0 to 4: once counts two, as the first time tells more than the next. */
function oftenIn(text, stem) {
    let often = 0
    for (let at = text.indexOf(` ${stem} `); at >= 0 && often < 4; at = text.indexOf(` ${stem} `, at + stem.length + 1))
        often = often ? often + 1 : 2
    return often
}
/** Whether a title has a stem: the word, or, of four letters or more, the beginning of one. */
const inTitle = (title, stem) => title.includes(stem.length >= 4 ? ` ${stem}` : ` ${stem} `)
const foundIn = ({title, text}, {stem, kin}) => {
    const of = (one, worth) => ({title: inTitle(title, one) ? worth : 0, text: (oftenIn(text, one) / 4) * worth})
    return [of(stem, 1), ...kin.map(one => of(one, KIN))].reduce((best, one) => ({
        title: Math.max(best.title, one.title),
        text: Math.max(best.text, one.text)
    }))
}

/** Whether two words are one slip apart: a letter wrong, missing, doubled or too many, or two of them swapped. The first letter is right, and the
 *  longer has six letters, as short words are often one letter from another word. */
function nearWord(one, other) {
    const [short, long] = one.length <= other.length ? [one, other] : [other, one]
    if (long.length < 6 || long.length - short.length > 1 || short[0] !== long[0]) return false
    let at = 1
    while (at < short.length && short[at] === long[at]) at++
    const [a, b] = [short.slice(at), long.slice(at)]
    return (
        a === b.slice(1) ||
        (a.length === b.length && (a.slice(1) === b.slice(1) || (a[0] === b[1] && a[1] === b[0] && a.slice(2) === b.slice(2))))
    )
}

/** What an article is searched by: the stems of its title and of its text, each between spaces, and the words of its title with their stems. */
const indexOf = (title, text, code) => ({
    title: ` ${stemsOf(title, code).join(" ")} `,
    words: wordsOf(title, code)
        .filter(({word}) => word?.length >= 5)
        .map(({word, stem}) => `${word}:${stem}`)
        .join(" "),
    text: ` ${stemsOf(text, code).join(" ")} `
})

/** The hits among articles ([{title, words, text, language}], each but the language as indexOf gives it), the best first: [{at, score}], at the place in the list.
 *  LEAST is the part of the best one's score that another has to have. */
const isCommonIn = (code, stem) => languageOf(code).common.has(stem)
const isAllIn = (title, stems) =>
    !!title.trim() &&
    title
        .trim()
        .split(" ")
        .every(stem => stems.has(stem))
const LEAST = 0.2,
    MANY = 6
function rank(question, articles) {
    const byLanguage = new Map()
    articles.forEach((article, at) => {
        const code = article.language || ""
        if (!byLanguage.has(code)) byLanguage.set(code, [])
        byLanguage.get(code).push({...article, at})
    })
    const hits = []
    for (const [code, some] of byLanguage) {
        const {wanted, isOther} = wantedOf(question, code)
        if (!wanted.length) continue
        const found = some.map(article => wanted.map(one => foundIn(article, one))),
            has = new Set(wanted.map(({stem}) => stem))
        let titled = null
        wanted.forEach(({word}, w) => {
            if (!(word?.length >= 5) || found.some(row => row[w].title || row[w].text)) return
            titled ||= [...new Set(some.flatMap(({words}) => (words ? words.split(" ") : [])))].map(one => one.split(":"))
            const [, stem] = titled.find(forms => forms.some(one => nearWord(word, one))) || []
            if (!stem) return
            wanted[w] = {stem, isCommon: isCommonIn(code, stem), kin: []}
            some.forEach((article, a) => {
                const {title, text} = foundIn(article, wanted[w])
                found[a][w] = {title: title * KIN, text: text * KIN}
            })
        })
        const worth = wanted.map((one, w) => {
            const having = found.filter(row => row[w].title || row[w].text).length,
                // in more than half of the articles a word tells nothing of one
                isCommon = one.isCommon || (some.length >= MANY && having > some.length / 2)
            return {isCommon, weight: Math.log(1 + some.length / Math.max(1, having)) * (isCommon ? COMMON : 1)}
        })
        some.forEach(({at}, a) => {
            const row = found[a],
                is = row.map(one => one.title > 0 || one.text > 0),
                isTitled = row.some((one, w) => one.title && !worth[w].isCommon),
                told = row.filter((one, w) => one.text && !worth[w].isCommon).length,
                count = is.filter(Boolean).length,
                isHit =
                    isTitled ||
                    told >= (isOther ? 2 : 1) ||
                    (count === wanted.length && (count > 1 || row.some(one => one.title))) ||
                    isAllIn(some[a].title, has)
            if (!isHit) return
            const sum = row.reduce((all, one, w) => all + (one.title * TITLE + one.text) * worth[w].weight, 0)
            hits.push({at, score: sum * (1 + count / wanted.length)})
        })
    }
    hits.sort((one, other) => other.score - one.score || one.at - other.at)
    return hits.filter(({score}) => score >= hits[0].score * LEAST)
}

// ===== the part of a long article =====
const GAP = "\n(...)\n",
    OPENING = 300,
    CHUNK = 250
/** A text in pieces of some sentences or lines, each with its own white space, that together are the text. */
function piecesOf(text) {
    const out = []
    for (const part of text.match(/[^\n.!?。！？]*(?:[\n.!?。！？]+\s*|$)/gu) || []) {
        if (!part) continue
        const last = out.length - 1
        if (last >= 0 && !/\n\s*$/.test(out[last]) && out[last].length + part.length <= CHUNK) out[last] += part
        else for (let at = 0; at < part.length; at += CHUNK) out.push(part.slice(at, at + CHUNK))
    }
    return out
}
/** Of a text that is longer than so many letters: its opening and what is around the words of the question, in their order, with GAP where something
 *  is left out. A text without one of the words is given from its beginning. */
function passage(text, question, code, longest) {
    if (text.length <= longest) return text
    const {wanted} = wantedOf(question, code),
        pieces = piecesOf(text),
        worth = pieces.map(piece => {
            const index = {title: "", text: ` ${stemsOf(piece, code).join(" ")} `}
            return wanted.reduce((sum, one) => sum + (foundIn(index, one).text ? (one.isCommon ? COMMON : 1) : 0), 0)
        }),
        taken = new Set()
    let left = longest - GAP.length
    const take = at => {
        if (at < 0 || at >= pieces.length || taken.has(at)) return true
        if (pieces[at].length + GAP.length > left) return false
        left -= pieces[at].length + GAP.length
        return !!taken.add(at)
    }
    for (let at = 0, length = 0; at < pieces.length && length < OPENING; length += pieces[at++].length) take(at)
    for (const [at] of worth
        .map((one, at) => [at, one])
        .filter(([, one]) => one)
        .sort((a, b) => b[1] - a[1] || a[0] - b[0]))
        for (const near of [at, at + 1, at - 1]) take(near)
    // what room is left is for what follows the opening
    for (let at = 0; at < pieces.length && take(at);) at++
    let out = "",
        before = -1
    for (const at of [...taken].sort((a, b) => a - b)) {
        out = at === before + 1 ? out + pieces[at] : out.trimEnd() + GAP + pieces[at]
        before = at
    }
    return before < pieces.length - 1 ? out.trimEnd() + GAP.trimEnd() : out
}

;({indexOf, rank, passage})
