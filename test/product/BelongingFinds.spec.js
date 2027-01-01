// A household with two thousand things (mantle.product.BelongingServices find#Belongings; mr-home plan/design-home-auto.md §6.5):
// each way of finding them finds those alone, and a page says of each its place, box, person and photo. The log has the time of
// each. Run: ./moq test mr-mantle --spec BelongingFinds
const prefix = "HBF"
const fixture = ec.resource
    .script("component://mr-mantle/test/product/BelongingFixture.js")
    .belongings({prefix, artifact: "mantle.spec.BelongingFinds", call, login})
const {HOME} = fixture
const {id, system, people, session, doing, must, addBox} = fixture

// How many of the two thousand each way finds: 100 are no longer the household's
const expected = {
    ...{all: 1900, last: 1900, name: 95, kind: 200, place: 500, whole: 1900, box: 250, notInIt: 1649, whose: 400, both: 1, warranty: 29},
    ...{gone: 100, price: 1900, dearest: 1999, file: 1900, rows: 1900}
}

spec({
    setupSpec() {
        people()
        const box = addBox("ATTIC", {boxName: "Crate"})
        // written by a statement for each kind of row, as they are what is looked through and not what is checked
        system(() => {
            const run = statement => ec.entity.runSqlStatement("transactional", statement, 1)
            run(`INSERT INTO asset (asset_id, asset_type_enum_id, status_id, asset_name, owner_party_id, has_quantity, class_enum_id,
                    facility_id, container_id, serial_number, warranty_thru_date, received_date, acquire_cost, acquire_cost_uom_id, last_updated_stamp)
                SELECT '${prefix}_T' || i, 'AstTpEquipment', CASE WHEN i % 20 = 0 THEN 'AstDelivered' ELSE 'AstInUse' END,
                    'Thing ' || lpad(i::text, 4, '0'), '${HOME}', 'N', CASE WHEN i % 10 = 1 THEN 'AsClsKeepsake' ELSE 'AsClsFurniture' END,
                    CASE WHEN i % 4 = 1 THEN '${id("ATTIC")}' ELSE '${id("GARAGE")}' END, CASE WHEN i % 8 = 1 THEN '${box}' END,
                    'SN' || i, date '2030-01-01' + i, now(), i, 'USD', now()
                FROM generate_series(1, 2000) i`)
            run(`INSERT INTO asset_party_assignment (asset_party_assignment_id, asset_id, party_id, role_type_id, from_date, last_updated_stamp)
                SELECT '${prefix}_A' || i, '${prefix}_T' || i, '${id("SAM")}', 'Owner', timestamp '2025-01-01', now()
                FROM generate_series(1, 2000, 5) i`)
            run(`INSERT INTO record_content (record_content_id, record_entity_name, record_id, content_type_enum_id, content_location,
                    content_date, last_updated_stamp)
                SELECT '${prefix}_P' || i, 'mantle.product.asset.Asset', '${prefix}_T' || i, 'AcntPhoto', 'dbresource://none/' || i, now(), now()
                FROM generate_series(1, 2000) i`)
        })
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

feature("each way of finding things finds those alone, and a page of them has their places, boxes, people and photos", {
    when() {
        const asked = {
            all: {},
            last: {pageIndex: 18},
            name: {text: "thing 19"},
            kind: {classEnumId: "AsClsKeepsake"},
            place: {facilityId: id("ATTIC")},
            whole: {facilityId: id("HOUSE")},
            box: {text: "thing", containerId: null},
            whose: {whosePartyId: id("SAM")},
            both: {whosePartyId: id("SAM"), assetIdList: [prefix + "_T1", prefix + "_T2"]},
            warranty: {warrantyBeforeDate: "2030-02-01"},
            gone: {isGone: "Y"},
            price: {orderByField: "-acquireCost"},
            file: {pageNoLimit: "true"}
        }
        asked.box = {containerId: must(doing("BOB", "find#Boxes")).boxList[0].containerId}
        asked.notInIt = {exceptContainerId: asked.box.containerId, exceptAssetId: prefix + "_T2"}
        return session("BOB", () => {
            doing("BOB", "find#Belongings", {})
            const [counts, times] = [{}, {}]
            let page = null
            for (const [name, parameters] of Object.entries(asked)) {
                const began = Date.now()
                const out = must(doing("BOB", "find#Belongings", {pageSize: 100, ...parameters}))
                times[name] = Date.now() - began
                counts[name] = out.belongingListCount
                if (name === "all") page = out.belongingList
                if (name === "price") counts.dearest = Number(String(out.belongingList[0].acquireCost))
                if (name === "file") counts.rows = out.belongingList.length
            }
            const began = Date.now()
            const boxes = must(doing("BOB", "find#Boxes")).boxList
            times.boxes = Date.now() - began
            log.warn("find#Belongings among 2000 things, ms: " + JSON.stringify(times))
            return {
                counts,
                first: page[0],
                photos: page.filter(row => row.photoContentId).length,
                size: page.length,
                inBox: boxes[0].thingCount
            }
        })
    },
    then({counts, first, photos, size, inBox}) {
        counts == expected
        "Thing 0001,Keepsake,ATTIC,Crate,SAM Household mode" ===
            [first.assetName, first.kindText, first.placeName, first.boxName, first.whoseName].join()
        size === 100
        photos === 100
        inBox === 250
    }
})

feature(
    "the history of a place reads the log of the household's own things and boxes, and not of what moved anywhere on the server",
    {
        when() {
            const began = ec.transaction.begin(null)
            try {
                const run = statement => system(() => ec.entity.runSqlStatement("transactional", statement, 1).records)
                run(`INSERT INTO entity_audit_log (audit_history_seq_id, change_id, changed_entity_name, changed_field_name, pk_primary_value,
                        change_operation, old_value_text, new_value_text, changed_date, last_updated_stamp)
                    SELECT '${prefix}_L' || i, '${prefix}_L' || i, 'mantle.product.asset.Asset', 'facilityId', 'ELSEWHERE' || i, 'update',
                        'A', CASE WHEN i % 2 = 0 THEN '${id("GARAGE")}' ELSE 'B' END, now(), now()
                    FROM generate_series(1, 20000) i`)
                run("ANALYZE entity_audit_log")
                const readRows = () =>
                    Number(
                        run(`SELECT coalesce(seq_tup_read, 0) + coalesce(idx_tup_fetch, 0) FROM pg_stat_xact_user_tables
                            WHERE relname = 'entity_audit_log'`)[0][0]
                    )
                const before = readRows()
                const at = Date.now()
                const out = must(doing("BOB", "get#FacilityHistory", {facilityId: id("HOUSE")}))
                log.warn("get#FacilityHistory with 20000 changes elsewhere, ms: " + (Date.now() - at))
                return {read: readRows() - before, count: out.historyList.length}
            } finally {
                ec.transaction.rollback(began, "The changes elsewhere", null)
            }
        },
        then({read, count}) {
            read < 2000
            count === 1
        }
    }
)
