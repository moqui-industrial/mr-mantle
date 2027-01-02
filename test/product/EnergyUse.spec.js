// What a vehicle uses, out of its fills (service/mantle/product/EnergyUse.js): a table of cases, each a line, with no database.
// Run: ./moq test mr-mantle --spec EnergyUse
const {usesOf, quantityUnits} = ec.resource.script("component://mr-mantle/service/mantle/product/EnergyUse.js")

// A fill as words: what it is (g gasoline, e electricity), how much, the reading or - for none, then F full, M one was missed; u another unit
const fills = (...lines) =>
    lines.map((line, at) => {
        const [kind, quantity, reading, flags = "", unit] = line.split(" ")
        return {
            ...{id: String(at + 1), at: at + 1, quantity: Number(quantity), reading: reading === "-" ? null : Number(reading)},
            energyTypeEnumId: kind === "e" ? "AenElectric" : "AenGasoline",
            quantityUomId: unit || (kind === "e" ? "EN_kw_h" : "VLIQ_L"),
            ...{isFull: flags.includes("F"), missedPrevious: flags.includes("M")}
        }
    })
const METRIC = {meterUomId: "LEN_km", unitSystemEnumId: "HusMetric"}
const US = {meterUomId: "LEN_mi", unitSystemEnumId: "HusUsCustomary"}
// "3: 500 km, 40, 12.5, 8": the fill, the distance, what was used, the distance for one of it, and how much for 100
const told = (entries, how = METRIC) =>
    Object.entries(usesOf(entries, how).byId)
        .map(
            ([id, use]) =>
                id +
                ": " +
                [use.distance, use.quantity, use.distancePerQuantity, use.quantityPer100].join(" ") +
                (use.isWithOther ? " with" : "")
        )
        .join("; ")
const all = (entries, how = METRIC) =>
    Object.entries(usesOf(entries, how).byKind)
        .map(([kind, use]) => kind + " " + [use.distance, use.quantity, use.quantityPer100].join(" "))
        .join("; ")

feature("between two full fills is used what was put in since the first, and nothing is guessed", {
    expect() {
        told(fills("g 30 1000 F")) == ""
        told(fills("g 30 1000 F", "g 40 1500 F")) == "2: 500 40 12.5 8"
        // the partial ones are added, with a reading or none
        told(fills("g 30 1000 F", "g 10 1200", "g 5 -", "g 25 1500 F")) == "4: 500 40 12.5 8"
        // one that was full and not read waits for the next that was
        told(fills("g 30 1000 F", "g 20 - F", "g 20 1500 F")) == "3: 500 40 12.5 8"
        // it starts at a full one, and what was put in before counts nowhere
        told(fills("g 30 900", "g 30 1000 F", "g 40 1500 F")) == "3: 500 40 12.5 8"
        // one that was missed: from there on again
        told(fills("g 30 1000 F", "g 40 1900 FM", "g 40 2400 F")) == "3: 500 40 12.5 8"
        told(fills("g 30 1000 F", "g 9 1300 M", "g 40 1900 F", "g 40 2400 F")) == "4: 500 40 12.5 8"
        // the meter is new, as its number says, or stands still
        told(fills("g 30 90000 F", "g 40 200 F", "g 40 700 F")) == "3: 500 40 12.5 8"
        told(fills("g 30 1000 F", "g 20 300", "g 20 1500 F", "g 40 2000 F")) == "4: 500 40 12.5 8"
        told(fills("g 30 1000 F", "g 40 1000 F")) == ""
        all(fills("g 30 1000 F", "g 40 1500 F", "g 60 2500 F")) == "AenGasoline 1500 100 6.6667"
        all(fills("g 30 1000 F")) == ""
    }
})

feature("a meter that was set back between two fills starts it again, though it reads more by now", {
    when() {
        const entries = fills("g 30 1000 F", "g 40 1500 F", "g 40 2000 F")
        return {
            before: told(entries, {...METRIC, resets: [2]}),
            at: told(entries, {...METRIC, resets: [1]}),
            between: told(entries, {...METRIC, resets: [2.5]})
        }
    },
    then({before, at, between}) {
        before == "3: 500 40 12.5 8"
        at == "2: 500 40 12.5 8; 3: 500 40 12.5 8"
        between == "2: 500 40 12.5 8"
    }
})

feature(
    "it is told in the household's units, whatever the meter and the pump count in, and not at all in a unit that does not fit",
    {
        expect() {
            told(fills("g 10 1000 F VLIQ_galUS", "g 10 1300 F VLIQ_galUS"), US) == "2: 300 10 30 3.3333"
            told(fills("g 10 1000 F VLIQ_galUS", "g 10 1300 F VLIQ_galUS"), {...US, unitSystemEnumId: "HusMetric"}) ==
                "2: 482.8032 37.8541 12.7543 7.8405"
            // liters of a trip abroad, added to gallons
            told(fills("g 10 1000 F VLIQ_galUS", "g 18.92705892 1150 P", "g 5 1300 F VLIQ_galUS"), US) == "3: 300 10 30 3.3333"
            told(fills("g 10 1000 F", "g 45.4609 1100 F"), {meterUomId: "LEN_mi", unitSystemEnumId: "HusMetric"}) ==
                "2: 160.9344 45.4609 3.5401 28.2481"
            told(fills("g 10 1000 F", "g 10 1100 F VLIQ_galUK"), {...METRIC}) == "2: 100 45.4609 2.1997 45.4609"
            // hours are no distance, and a thing may have no meter
            told(fills("g 30 100 F", "g 40 150 F"), {...METRIC, meterUomId: "TF_hr"}) == ""
            told(fills("g 30 100 F", "g 40 150 F"), {...METRIC, meterUomId: null}) == ""
            told(fills("g 30 1000 F", "g 40 1500 F EN_kw_h", "g 40 2000 F")) == "3: 500 40 12.5 8"
            quantityUnits("AenGasoline", "HusUsCustomary").join() == "VLIQ_galUS,VLIQ_L,VLIQ_galUK"
            quantityUnits("AenElectric", "HusUsCustomary").join() == "EN_kw_h"
        }
    }
)

feature(
    "of a car with a tank and a battery each is told by itself, beside the other, and the order of writing down does not count",
    {
        when() {
            const entries = fills("g 30 1000 F", "e 10 1100 F", "e 8 1200 F", "g 20 1500 F", "e 15 1600 F", "g 20 2000 F")
            const late = [entries[3], entries[0], entries[5], entries[2], entries[4], entries[1]]
            return {both: told(entries), late: told(late), all: all(late), alone: told(fills("e 30 1000 F", "e 90 1500 F"))}
        },
        then({both, late, all, alone}) {
            both == "3: 100 8 12.5 8; 4: 500 20 25 4 with; 5: 400 15 26.6667 3.75 with; 6: 500 20 25 4 with"
            late == both
            all == "AenGasoline 1000 40 4; AenElectric 500 23 4.6"
            alone == "2: 500 90 5.5556 18"
        }
    }
)
