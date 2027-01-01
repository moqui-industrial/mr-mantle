// What a household's belongings wait for (mantle.product.BelongingServices, BelongingAccess.js): what somebody may there is asked
// again once the household is held, one key sent twice at once makes one thing, and nobody waits for what is another household's.
// Run: ./moq test mr-mantle --spec BelongingLocks
const fixture = ec.resource
    .script("component://mr-mantle/test/product/BelongingFixture.js")
    .belongings({prefix: "HQL", artifact: "mantle.spec.BelongingLocks", call, login})
const {HOME, OTHER, ASSET, BOX, B, EDIT} = fixture
const {id, people, rows, doing, must, add, addBox, where} = fixture

spec({
    setupSpec() {
        people()
    },
    cleanup() {
        ec.message.clearErrors()
    }
})

// Calls, [who, service, parameters], at one moment, each in a transaction of its own, while another has locked rows, [entity,
// condition] each. That one lets go when as many wait as there are calls, or after half a second, and before it does ends the
// permission ended (an id). Answers of each call {out, isHeld}: what it answered or its refusal, and whether the rows were still
// locked as it did
const whileLocked = (locks, calls, ended = null) => {
    const key = JSON.stringify([locks, calls])
    const out = parallel(
        calls.length + 1,
        (threadNum, {locks, calls, ended, HOME, key}) => {
            const until = (test, times) => {
                for (let i = 0; i < times && !test(); i++) sleep(10)
                return test()
            }
            const waiting = () => {
                const sql = "SELECT count(DISTINCT pid) FROM pg_locks WHERE NOT granted"
                return Number(ec.entity.runSqlStatement("transactional", sql, 1).records[0][0])
            }
            const state = ec.cache.getCache("mantle.spec.belongingLocks")
            login(threadNum ? calls[threadNum - 1][0] : "john.doe")
            ec.artifactExecution.disableAuthz()
            try {
                if (!threadNum) {
                    ec.transaction.runRequireNew(30, "Not held", () => {
                        for (const [entity, condition] of locks) ec.entity.find(entity).condition(condition).forUpdate(true).one()
                        state.put(key, "held")
                        until(() => waiting() >= calls.length || Number(state.get(key + "done") || 0) >= calls.length, 50)
                        if (ended)
                            ec.service
                                .sync()
                                .name("update#mantle.party.OrganizationPermission")
                                .parameters({organizationPermissionId: ended, thruDate: new Date(Date.now() - 1000)})
                                .disableAuthz()
                                .call()
                        state.put(key, "free")
                    })
                    return null
                }
                until(() => state.get(key), 300)
                ec.resource.script("component://mr-mantle/service/mantle/Access.js").enterHousehold(HOME)
                const [, service, parameters] = calls[threadNum - 1]
                let out
                try {
                    out = ec.transaction.runRequireNew(30, "Not done", () => {
                        const answer = ec.service.sync().name(service).parameters(parameters).disableAuthz().call() || {}
                        if (ec.message.hasError()) throw new Error(ec.message.getErrorsString())
                        return answer.assetId || answer.containerId || "done"
                    })
                } catch (error) {
                    out = String(error.message).replace(/^[^]*?\b([A-Z]+_[A-Z_]+): [^]*$/, "$1")
                }
                const isHeld = state.get(key) === "held"
                state.put(key + "done", Number(state.get(key + "done") || 0) + 1)
                return {out, isHeld}
            } finally {
                ec.message.clearErrors()
            }
        },
        {locks, calls, ended, HOME, key},
        {timeout: 30, transaction: false}
    )
    return Array.from(out).slice(1)
}
const HOUSEHOLD = [["mantle.party.HouseholdProfile", {organizationPartyId: HOME}]]

feature("who loses the right while they wait for the household changes nothing any more", {
    when() {
        const {organizationPermissionId} = rows("mantle.party.OrganizationPermission", {
            userId: id("PAT"),
            organizationPartyId: HOME,
            userPermissionId: EDIT
        })[0]
        const [late] = whileLocked(
            HOUSEHOLD,
            [[id("PAT"), B + "store#Belonging", {assetName: "Late lamp"}]],
            organizationPermissionId
        )
        return {late, count: rows(ASSET, {assetName: "Late lamp"}).length}
    },
    then({late, count}) {
        late == {out: "PERMISSION_DENIED", isHeld: false}
        count === 0
    }
})

feature("a thing that is put in a box while the box is moved ends up where the box is", {
    when() {
        const thing = name => add(name, {facilityId: id("GARAGE")})
        const containerId = addBox("GARAGE", {boxName: "Moving"})
        const [lamp, rug] = [thing("Lamp to box"), thing("Rug to box")]
        must(doing("BOB", "move#Belongings", {assetIdList: [rug], containerId}))
        const answers = whileLocked(HOUSEHOLD, [
            [id("BOB"), B + "move#Belongings", {assetIdList: [lamp], containerId}],
            [id("CAROL"), B + "move#Belongings", {containerIdList: [containerId], facilityId: id("ATTIC")}]
        ]).map(({out}) => out)
        const placed = [lamp, rug].map(assetId => rows(ASSET, {assetId})[0]).map(row => [row.facilityId, row.containerId].join())
        return {answers, placed, there: [id("ATTIC"), containerId].join()}
    },
    then({answers, placed, there}) {
        answers == ["done", "done"]
        placed == [there, there]
    }
})

feature("one create that is sent twice at the same moment makes one thing and one box", {
    when() {
        const twice = (verb, parameters) => {
            const call = [id("BOB"), B + verb, parameters]
            return whileLocked(HOUSEHOLD, [call, call]).map(({out}) => out)
        }
        return {
            things: twice("store#Belonging", {assetName: "Twin", operationKey: "TWIN"}),
            boxes: twice("store#Box", {facilityId: id("GARAGE"), boxName: "Twin", operationKey: "TWIN"}),
            count: [rows(ASSET, {assetName: "Twin"}).length, rows(BOX, {description: "Twin"}).length]
        }
    },
    then({things, boxes, count}) {
        things[0] === things[1]
        boxes[0] === boxes[1]
        count == [1, 1]
    }
})

feature(
    "what is another household's is refused at once, also while somebody there holds it, as a wait would tell that it is there",
    {
        when() {
            const assetId = add("Their saw", {facilityId: id("THEIRS")}, "FINN", OTHER)
            const {containerId} = must(doing("FINN", "store#Box", {facilityId: id("THEIRS")}, OTHER))
            const [lamp, crate] = [add("Lamp"), addBox("GARAGE")]
            const locks = [
                [ASSET, {assetId}],
                [BOX, {containerId}]
            ]
            const call = (verb, parameters) => [id("BOB"), B + verb, parameters]
            const answers = [
                call("move#Belongings", {assetIdList: [assetId], facilityId: id("ATTIC")}),
                call("move#Belongings", {assetIdList: [lamp, assetId], containerId: crate}),
                call("move#Belongings", {containerIdList: [containerId], facilityId: id("ATTIC")}),
                call("move#Belongings", {assetIdList: [lamp], containerId}),
                call("store#Belonging", {assetName: "Cup", containerId}),
                call("store#Box", {containerId, expectedRevision: "1", boxName: "Mine"}),
                call("retire#Belonging", {assetId, endReasonEnumId: "AerLost"})
            ].map(each => whileLocked(locks, [each])[0])
            return {answers, lamp: where(lamp)}
        },
        then({answers, lamp}) {
            answers.map(({out}) => out).join() === Array(7).fill("RECORD_UNAVAILABLE").join()
            answers.every(({isHeld}) => isHeld)
            lamp == [null, null]
        }
    }
)

feature("a box in which somebody put a thing of another household's is refused without a wait for that thing", {
    when() {
        const crate = addBox("GARAGE")
        const assetId = add("Their drill", {facilityId: id("THEIRS")}, "FINN", OTHER)
        fixture.system(() => call("update#" + ASSET, {assetId, containerId: crate}))
        const move = [id("BOB"), B + "move#Belongings", {containerIdList: [crate], facilityId: id("ATTIC")}]
        return whileLocked([[ASSET, {assetId}]], [move])[0]
    },
    then({out, isHeld}) {
        out === "BOX_HAS_STOCK"
        isHeld
    }
})
