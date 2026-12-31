// When a chore comes round next and whose turn it is (service/mantle/work/ChoreRule.js): the table of mr-home plan/design-home-auto.md §4.2 and the turns of
// §4.3, as functions of plain values, with no record. January 2, 2027 is a Saturday. What ChoreTimes.js writes of it is in ChoreTimes.spec.js.
// Run: ./moq test mr-mantle --spec ChoreRule
const rule = ec.resource.script("component://mr-mantle/service/mantle/work/ChoreRule.js")
const CHICAGO = "America/Chicago"
const days = (rrule, firstDueDate = "2027-01-02") => ({scheduleEnumId: "ChsDays", rrule, firstDueDate})
const every = (intervalQuantity, intervalUomId) => ({scheduleEnumId: "ChsAfterDone", intervalQuantity, intervalUomId})
const saturdays = days("FREQ=WEEKLY;BYDAY=SA")
const daily = days("FREQ=DAILY")
const threeWeeks = every(3, "TF_wk")
// The next date after a time that was due and closed on these days, by Done unless said, and looked at where that is said: "day", or "day +n" with the dates that it covered
function after(schedule, due, closed, {isDone = true, lookedDay = null, today = closed, ...more} = {}) {
    const last = {scheduledDay: due, closedDay: closed, lookedDay, isDone}
    const {day, coveredCount, isEnded} = rule.next({schedule, last, today, ...more})
    return (isEnded ? "ended" : String(day)) + (coveredCount ? " +" + coveredCount : "")
}
const wall = (day, time, zone = CHICAGO) => ec.l10n.format(rule.dueDate(day, time, zone), "yyyy-MM-dd HH:mm", null, zone)
const moment = text => new Date(text)

feature("the next date after one time of a chore closed", {
    when() {
        const passed = {isDone: false, movesOn: true}
        const byMonth = (rrule, first) => {
            const list = [first]
            while (list.length < 5) list.push(after(days(rrule, first), list[list.length - 1], list[list.length - 1]))
            return list.map(day => day.slice(5)).join()
        }
        return {
            days: {
                doneEarly: after(saturdays, "2027-01-02", "2027-01-01"),
                doneLate: after(saturdays, "2027-01-02", "2027-01-05"),
                fiveDaysLate: after(daily, "2027-01-04", "2027-01-08"),
                sameDay: after(daily, "2027-01-04", "2027-01-04"),
                // moved from Saturday to Monday: where the schedule put it counts
                moved: after(saturdays, "2027-01-02", "2027-01-04"),
                aWeekLate: after(saturdays, "2027-01-02", "2027-01-09"),
                sentLate: after(daily, "2027-01-04", "2027-01-04", {today: "2027-01-05"}),
                skipped: after(saturdays, "2027-01-02", "2027-01-01", {isDone: false}),
                usedDay: after(saturdays, "2027-01-02", "2027-01-02", {usedDays: ["2027-01-02", "2027-01-09"]})
            },
            months: {
                last: byMonth("FREQ=MONTHLY;BYMONTHDAY=-1", "2027-01-31"),
                the31st: byMonth("FREQ=MONTHLY;BYMONTHDAY=31", "2027-01-31"),
                leapYears: after(days("FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29", "2096-02-29"), "2096-02-29", "2096-02-29")
            },
            movesOn: {
                job: after(daily, "2027-01-04", "2027-01-04", {...passed, today: "2027-01-05"}),
                jobStoodStill: after(daily, "2027-01-04", "2027-01-04", {...passed, today: "2027-01-07"}),
                everyTwoDays: after(every(2, "TF_day"), "2027-01-04", "2027-01-04", {...passed, today: "2027-01-09"}),
                stays: after(daily, "2027-01-04", "2027-01-04", {today: "2027-01-07"})
            },
            afterDone: {
                late: after(threeWeeks, "2027-01-02", "2027-01-06"),
                early: after(threeWeeks, "2027-01-22", "2027-01-01"),
                looked: after(threeWeeks, "2027-01-02", "2027-01-06", {lookedDay: "2027-01-09"}),
                lookedLate: after(threeWeeks, "2027-01-02", "2027-01-06", {lookedDay: "2027-02-01"}),
                skippedEarly: after(threeWeeks, "2027-01-22", "2027-01-03", {isDone: false}),
                skippedLate: after(threeWeeks, "2027-01-22", "2027-01-25", {isDone: false}),
                shortMonth: after(every(1, "TF_mon"), "2027-01-31", "2027-01-31"),
                usedDay: after(threeWeeks, "2027-01-02", "2027-01-06", {usedDays: ["2027-01-27"]})
            },
            whenever: after({scheduleEnumId: "ChsWhenever"}, null, "2027-01-06"),
            end: {
                until: after(days("FREQ=WEEKLY;BYDAY=SA;UNTIL=20270109"), "2027-01-02", "2027-01-02"),
                untilOver: after(days("FREQ=WEEKLY;BYDAY=SA;UNTIL=20270109"), "2027-01-09", "2027-01-09"),
                everyTwoWeeks: after(days("FREQ=WEEKLY;INTERVAL=2;BYDAY=TU", "2027-01-07"), "2027-01-12", "2027-01-13"),
                count: after(days("FREQ=DAILY;COUNT=3"), "2027-01-03", "2027-01-03"),
                countOver: after(days("FREQ=DAILY;COUNT=3"), "2027-01-02", "2027-01-08")
            }
        }
    },
    then({days, months, movesOn, afterDone, whenever, end}) {
        days ==
            {
                doneEarly: "2027-01-09",
                doneLate: "2027-01-09",
                fiveDaysLate: "2027-01-09 +4",
                sameDay: "2027-01-05",
                moved: "2027-01-09",
                aWeekLate: "2027-01-16 +1",
                sentLate: "2027-01-05",
                skipped: "2027-01-09",
                usedDay: "2027-01-16"
            }
        months == {last: "01-31,02-28,03-31,04-30,05-31", the31st: "01-31,03-31,05-31,07-31,08-31", leapYears: "2104-02-29"}
        movesOn == {job: "2027-01-05", jobStoodStill: "2027-01-07 +2", everyTwoDays: "2027-01-10 +2", stays: "2027-01-05"}
        afterDone ==
            {
                late: "2027-01-27",
                early: "2027-02-12",
                looked: "2027-01-27",
                lookedLate: "2027-02-01",
                skippedEarly: "2027-02-12",
                skippedLate: "2027-02-15",
                shortMonth: "2027-02-28",
                usedDay: "2027-01-28"
            }
        whenever == "null"
        end == {until: "2027-01-09", untilOver: "ended", everyTwoWeeks: "2027-01-26", count: "2027-01-04", countOver: "ended +2"}
    }
})

feature("the first date of a new chore, of one that goes on after a pause and of one with another schedule", {
    when() {
        const first = (schedule, today, last = null, usedDays = []) => {
            const {day, isEnded} = rule.opening({schedule, today, last, usedDays})
            return isEnded ? "ended" : day
        }
        const done = (scheduledDay, closedDay) => ({scheduledDay, closedDay, isDone: true})
        return {
            days: {
                ahead: first(saturdays, "2026-12-28"),
                began: first(saturdays, "2027-01-06"),
                today: first(daily, "2027-01-06"),
                doneToday: first(daily, "2027-01-06", done("2027-01-04", "2027-01-06")),
                doneEarly: first(saturdays, "2027-01-08", done("2027-01-09", "2027-01-08"), ["2027-01-09"]),
                over: first(days("FREQ=DAILY;COUNT=2"), "2027-01-06")
            },
            afterDone: {
                fresh: first({...threeWeeks, firstDueDate: "2027-01-20"}, "2027-01-06"),
                longAgo: first({...threeWeeks, firstDueDate: "2026-11-01"}, "2027-01-06"),
                resumed: first(threeWeeks, "2027-01-06", done("2027-01-02", "2027-01-02")),
                resumedLate: first(threeWeeks, "2027-03-06", done("2027-01-02", "2027-01-02"))
            },
            whenever: first({scheduleEnumId: "ChsWhenever"}, "2027-01-06"),
            // said on Wednesday, January 6
            starts: [
                "FREQ=WEEKLY;BYDAY=TU",
                "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE",
                "FREQ=MONTHLY;BYDAY=-1FR",
                "FREQ=MONTHLY;BYMONTH=3",
                "FREQ=DAILY",
                "FREQ=WEEKLY;BYDAY=TU;UNTIL=20270110",
                "FREQ=MONTHLY;BYMONTH=2;BYMONTHDAY=30"
            ].map(rrule => rule.startOf(days(rrule, "2027-01-06")))
        }
    },
    then({days, afterDone, whenever, starts}) {
        days ==
            {
                ahead: "2027-01-02",
                began: "2027-01-09",
                today: "2027-01-06",
                doneToday: "2027-01-07",
                doneEarly: "2027-01-16",
                over: "ended"
            }
        afterDone == {fresh: "2027-01-20", longAgo: "2027-01-06", resumed: "2027-01-23", resumedLate: "2027-03-06"}
        whenever == null
        starts == ["2027-01-12", "2027-01-06", "2027-01-29", "2027-03-06", "2027-01-06", null, null]
    }
})

feature("whose turn it is", {
    when() {
        const on = (...names) =>
            names.map(name => {
                const [partyId, awayThruDay = null] = name.split(":")
                return {partyId, awayThruDay: awayThruDay === "left" ? null : awayThruDay, hasLeft: awayThruDay === "left"}
            })
        const turn = (order, lastTurns, more = {}) => rule.turn({order: on(...order), lastTurns, day: "2027-01-09", ...more})
        const three = ["ann", "ben", "cat"]
        return {
            first: turn(three, []),
            next: turn(three, ["ben", "ann"]),
            round: turn(three, ["cat", "ben"]),
            // ben is on it no more: after ann, who had it before him
            goneFromIt: turn(["ann", "cat"], ["ben", "ann"]),
            away: turn(["ann", "ben:2027-01-09", "cat"], ["ann"]),
            backBefore: turn(["ann", "ben:2027-01-08", "cat"], ["ann"]),
            keepsPlace: turn(["ann", "ben", "cat"], ["cat", "ann"]),
            left: turn(["ann", "ben:left", "cat"], ["ann"]),
            everybodyAway: turn(["ann:2027-01-10", "ben:2027-02-01", "cat:left"], ["ann"]),
            one: [turn(["ann"], ["ann"]), turn(["ann:2027-01-10"], ["ann"])],
            nobody: turn([], ["ann"]),
            openKept: turn(three, ["ann"], {currentId: "cat"}),
            openAway: turn(["ann", "ben:2027-01-10", "cat"], ["ann"], {currentId: "ben"}),
            openAwayLast: turn(["ann", "ben", "cat:2027-01-10"], ["ben"], {currentId: "cat"})
        }
    },
    then(it) {
        it ==
            {
                first: "ann",
                next: "cat",
                round: "ann",
                goneFromIt: "cat",
                away: "cat",
                backBefore: "ben",
                keepsPlace: "ann",
                left: "cat",
                everybodyAway: null,
                one: ["ann", null],
                nobody: null,
                openKept: "cat",
                openAway: "cat",
                openAwayLast: "ann"
            }
    }
})

feature("a day and a time of day in a zone", {
    when: () => ({
        // the clocks go forward on March 14, 2027 and back on November 7
        clocks: [
            wall("2027-03-13", "02:30"),
            wall("2027-03-14", "02:30"),
            wall("2027-03-15", "02:30"),
            wall("2027-11-06", "08:00"),
            wall("2027-11-08", "08:00")
        ],
        nextNight: after(daily, "2027-03-14", "2027-03-14"),
        dayAlone: [wall("2027-03-14", null), rule.dueDate(null, "08:00", CHICAGO)],
        endOfDay: ec.l10n.format(rule.endOf("2027-03-14", CHICAGO), "yyyy-MM-dd HH:mm:ss", null, CHICAGO),
        over: [["2027-01-05"], ["2027-01-06"], [null]].map(([dueDay]) => rule.isOver({dueDay, today: "2027-01-06"})),
        pressed: ["2027-01-05T10:00:00Z", "2027-01-01T10:00:00Z", "2027-01-09T10:00:00Z", null].map(text =>
            rule
                .pressedAt({
                    pressedDate: text && moment(text),
                    madeDate: moment("2027-01-04T00:00:00Z"),
                    now: moment("2027-01-06T00:00:00Z")
                })
                .toISOString()
                .slice(0, 13)
        ),
        moved: [
            {day: "2027-01-11", time: "08:00"},
            {day: "2027-01-09", time: "08:00"},
            {day: "2027-01-09", time: "10:00"},
            {day: "2027-01-11", time: null},
            {day: null, time: null}
        ].map(to => {
            const {movedDate, movedTime} = rule.movedTo({...to, scheduledDay: "2027-01-09", dueTime: "08:00"})
            return [movedDate, movedTime]
        })
    }),
    then({clocks, nextNight, dayAlone, endOfDay, over, pressed, moved}) {
        clocks == ["2027-03-13 02:30", "2027-03-14 03:30", "2027-03-15 02:30", "2027-11-06 08:00", "2027-11-08 08:00"]
        nextNight == "2027-03-15"
        dayAlone == ["2027-03-14 00:00", null]
        endOfDay == "2027-03-14 23:59:59"
        over == [true, false, false]
        pressed == ["2027-01-05T10", "2027-01-04T00", "2027-01-06T00", "2027-01-06T00"]
        moved ==
            [
                ["2027-01-11", null],
                [null, null],
                ["2027-01-09", "10:00"],
                ["2027-01-11", null],
                [null, null]
            ]
    }
})
