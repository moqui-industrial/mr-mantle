// What the text of a commit says of work items (service/mantle/work/CommitText.js): the words before them, the items after one
// word, and the time spent. No database.
// Run: ./moq test mr-mantle --spec CommitText
spec({ database: false })

const { read, hoursOf } = ec.resource.script("component://mr-mantle/service/mantle/work/CommitText.js")
// A words "fixes", "tests" and a Chinese one, B "ends" alone
const words = (projectId) => new Map(projectId === "A" ? [["fixes", "WeComplete"], ["tests", "WeInTesting"], ["修复", "WeComplete"]] : [["ends", "WeComplete"]])
const said = (text) => read(text, ["A", "B"], words).map(({ id, statusId, hours }) => [id, statusId, hours].filter((part) => part != null).join(" ")).join("; ")

feature("a word asks for a status of the items after it, by the words of each item's project", {
    expect() {
        said("Fixes A-1: the token. UTF-8, C-3 and a-1 are none") == "A-1 WeComplete"
        said("fixes A-1, A-2 & A-3 and A-4\\nSee A-5") == "A-1 WeComplete; A-2 WeComplete; A-3 WeComplete; A-4 WeComplete; A-5"
        said("Fixes: A-1; tests [A-2]") == "A-1 WeComplete; A-2 WeInTesting"
        said("prefixes A-1, this fixes. A-2 is next") == "A-1; A-2"
        // a word of one project is none of another's, in a list too
        said("Fixes A-1, B-1") == "A-1 WeComplete; B-1"
        said("Fixes B-1. Ends A-1. Ends B-2") == "B-1; A-1; B-2 WeComplete"
        said("已修复A-1、A-2。参见 A-3") == "A-1 WeComplete; A-2 WeComplete; A-3"
        said("See A-1. Fixes A-1") == "A-1 WeComplete"
        said("") == ""
    },
})

feature("the time after an item, with its unit, is spent on it", {
    expect() {
        said("Fixes A-1 @2h, A-2 @30m") == "A-1 WeComplete 2; A-2 WeComplete 0.5"
        said("A-1 @1h30 and more, A-1 @1h30m") == "A-1 3"
        said("A-1 @1.5h. A-2 @1,5h A-3 @1:30") == "A-1 1.5; A-2 1.5; A-3 1.5"
        said("A-1 @2 A-2 @home A-3 2h, mail ann@2h.example A-4 @2hours") == "A-1; A-2; A-3; A-4"
        ["2h", "1h30", "90m", "1:30", "0.5h"].map(hoursOf) == [2, 1.5, 1.5, 1.5, 0.5]
        ["2", "", "h", "1h30x", "1:75", "1h75", null].map(hoursOf) == [null, null, null, null, null, null, null]
        // none at all is not said; what is no time is told apart
        read("A-1 @0h A-2 @1:75, A-2 @2h", ["A"], words).map(({ hours, badTimes }) => [hours, badTimes]) == [[null, []], [2, ["1:75"]]]
    },
})

feature("a word that is denied asks for nothing", {
    expect() {
        said("Don't fix: fixes A-1") == "A-1 WeComplete"
        const denied = ["doesn't fixes", "this is not fixes", "Never fixes", "won’t yet be fixes", "not yet fixes", "No fixes", "sin fixes"]
        denied.map((text) => said(text + " A-1, A-2")).every((text) => text === "A-1; A-2")
        said("It tests nothing. Not tests A-1") == "A-1"
        ["未修复A-1", "没有修复 A-1", "无法修复A-1"].map(said) == ["A-1", "A-1", "A-1"]
        // in another part of the sentence, or far before
        said("It was not me, fixes A-1") == "A-1 WeComplete"
        said("I do not know why this at last fixes A-1") == "A-1 WeComplete"
    },
})

feature("a text made to be slow to read is read in one pass", {
    expect() {
        const long = 300000
        const texts = ["A-1" + "-".repeat(long) + "b", "a" + "-_".repeat(long) + "a", " ".repeat(long) + "A-1" + " ".repeat(long) + "@", "fixes" + " ".repeat(long) + "A-1",
            "A-".repeat(long), "\n".repeat(long) + "x", "not ".repeat(long) + "fixes A-1", "A-1 @" + "1".repeat(long)]
        const started = Date.now()
        texts.forEach(said)
        Date.now() - started < 5000
        said("A-" + "1".repeat(100)) == ""
    },
})
