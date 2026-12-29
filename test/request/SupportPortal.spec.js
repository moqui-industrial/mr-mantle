// The Support app's customer services (impl-customer-service P15, CS-PORTAL; SupportPortal.js, CustomerReturns.js,
// CustomerOrders.js; ExternalAccess.js's self relationship and contact rule): a contact invited for a customer sees and files
// its own cases, a customer administrator the customer's, the customer's own account (a person with a verified email) its own
// with no invitation; an unverified own account, an uninvited account and another customer's case get nothing; a case shows
// outward messages and customer-shared files only, takes the customer's reply and is cancelled at its revision; a queue's form
// token files a request that reads no case, a forged token nothing; a return of a shipped order's eligible lines is requested
// with the server's facility and policy, read through its RMA link and withdrawn before receipt; a cancel request of an
// approved order is filed as a proposal ("Cancellation requested"), read and withdrawn by its filer. P15 review: MyCases' opaque
// cursor, a changed email ending the self relationship, a stale change naming the current revision, a retried return request
// answering the first and the authorization's notice to the customer with the return's link. Standalone: spec-local
// organization, customers, accounts, stock and site, artifact authorization disabled (the rules are the services' own checks).
// Run: ./moq test mr-mantle --spec SupportPortal
const helper = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const svc = (name, p) => helper().call(name, p)
const find = (entity, conditions = {}) => ec.entity.find(entity).condition(conditions).disableAuthz()
const one = (entity, conditions) => find(entity, conditions).one()
const rows = (entity, conditions) => Array.from(find(entity, conditions).list())
const prefix = "SPP"
const org = prefix + "_ORG",
    customer = prefix + "_CUST",
    otherCustomer = prefix + "_CUST2",
    facility = prefix + "_WH",
    siteId = prefix + "_SITE",
    product = "DEMO_1_1",
    since = "2000-01-01T00:00:00Z"
const S = "mantle.request.SupportCaseServices.",
    R = "mantle.order.ReturnPolicyServices.",
    O = "mantle.order.OrderChangeServices."
const state = {}
let keySeq = 0
const opId = () => prefix + "op" + ++keySeq + "x" + Date.now()

function run(username, service, parameters) {
    login(username)
    ec.artifactExecution.disableAuthz()
    ec.message.pushErrors()
    try {
        const out = ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call() || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
// a PASS operation as an account (null: a visitor), as pass.Facade calls it: its result, or the error's kind
function page(username, service, input) {
    if (username) login(username)
    else logout()
    ec.artifactExecution.disableAuthz()
    ec.message.pushErrors()
    try {
        return ec.service
            .sync()
            .throwOnError(true)
            .name(service)
            .parameters({input: Object.assign({siteId}, input)})
            .requireNewTransaction(true)
            .call().result
    } catch (error) {
        return {kind: error.moquiErrorKind || "Error", error: String(error.message)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    }
}
function party(partyId, name, roleTypeId, typeId = "PtyOrganization", ownerPartyId = org) {
    svc("create#mantle.party.Party", {partyId, partyTypeEnumId: typeId, ownerPartyId})
    if (typeId === "PtyOrganization") svc("create#mantle.party.Organization", {partyId, organizationName: name})
    else svc("create#mantle.party.Person", {partyId, firstName: name, lastName: "Spec"})
    if (roleTypeId) svc("create#mantle.party.PartyRole", {partyId, roleTypeId})
}
function account(partyId, verifiedEmail) {
    svc("create#moqui.security.UserAccount", {
        userId: partyId,
        username: partyId,
        partyId,
        emailAddress: verifiedEmail || partyId.toLowerCase() + "@spp.example.test",
        currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
        passwordHashType: "SHA",
        timeZone: "UTC"
    })
    if (verifiedEmail)
        svc("create#moqui.security.public.VerifiedAddress", {
            userId: partyId,
            emailAddress: verifiedEmail,
            verifiedDate: ec.user.nowTimestamp
        })
    return partyId
}
function staff(kind, permissions) {
    const id = prefix + "_" + kind
    svc("create#moqui.security.UserGroup", {userGroupId: id, description: "Support portal " + kind})
    for (const permission of permissions)
        svc("create#moqui.security.UserGroupPermission", {userGroupId: id, userPermissionId: permission, fromDate: since})
    party(id, "Portal " + kind, null, "PtyPerson", org)
    svc("create#mantle.party.PartyRelationship", {
        fromPartyId: id,
        toPartyId: org,
        relationshipTypeEnumId: "PrtAgent",
        toRoleTypeId: "OrgInternal",
        fromDate: since
    })
    account(id, null)
    svc("create#moqui.security.UserGroupMember", {userId: id, userGroupId: id, fromDate: since})
    return id
}
// a contact grant as redeeming a Support invitation makes it
const grant = (partyId, outsidePartyId, administrator = null) =>
    svc("create#mantle.party.ExternalAccessContact", {
        partyId,
        outsidePartyId,
        organizationPartyId: org,
        app: "support",
        administrator,
        fromDate: since
    })
function sale(shipped) {
    login("john.doe")
    const order = svc("mantle.order.OrderServices.create#Order", {
        vendorPartyId: org,
        customerPartyId: customer,
        facilityId: facility
    })
    svc("mantle.order.OrderServices.add#OrderProductQuantity", {
        orderId: order.orderId,
        orderPartSeqId: order.orderPartSeqId,
        productId: product,
        quantity: 3,
        unitAmount: 20
    })
    svc("mantle.order.OrderServices.place#Order", {orderId: order.orderId})
    svc("mantle.order.OrderServices.approve#Order", {orderId: order.orderId})
    if (shipped)
        svc("mantle.shipment.ShipmentServices.ship#OrderPart", {orderId: order.orderId, orderPartSeqId: order.orderPartSeqId})
    return order.orderId
}
const capability = (recordType, recordId, scopes, token, partyId = customer) =>
    svc("create#mantle.party.ExternalAccessCapability", {
        organizationPartyId: org,
        partyId,
        recordType,
        recordId,
        scopes,
        tokenHash: ec.user.singleUseCodeHash(token),
        fromDate: since,
        thruDate: new Date(Date.now() + 7 * 86400000),
        createdByUserId: ec.user.userId
    })
const token = name => (prefix + name + "0".repeat(48)).slice(0, 48)
// A throttle's bucket of this window removed (record#Attempt's, the framework's Account.js); the requester's key as the spec's
// calls have it.
const requester = () => ec.resource.script("component://framework/service/org/moqui/public/Account.js").requesterKey()
function clearBucket(key, windowMillis) {
    const bucketId = ec.user.singleUseCodeHash(key + ":" + Math.floor(Date.now() / windowMillis))
    find("moqui.server.BucketCounter", {bucketId}).deleteAll()
}
// The specs of one run share the requester's link lookups (100 in ten minutes, ExternalAccess.js tokenCapability): this
// spec's many go between a clear of this window's bucket before and after them, as ShopOperations does for cart creations;
// the throttle is unchanged.
const clearLinkLookups = () => clearBucket("access-token:" + requester(), 600000)
// SEC-PSS-23: an order link's emailed code: the link asks for it (send#OrderChangeCode, its requester's and order's limits
// cleared first), and the delivery's build makes it as an attempt would; {sent, delivery, code, capability}
function changeCode(link, orderId) {
    clearBucket("order-change-code:" + requester(), 600000)
    clearBucket("order-change-code:" + orderId, 3600000)
    const sent = page(null, S + "send#OrderChangeCode", {orderToken: link})
    const delivery = Array.from(
        find("mantle.party.MessageDelivery", {sourceEnumId: "MdsrcOrderChangeCode"}).orderBy("-createdDate").limit(1).list()
    )[0]
    const built = run("john.doe", S + "build#OrderChangeCodeMessage", {eventKey: delivery?.eventKey})
    const capabilityId = String(delivery?.eventKey || "").replace(/^OrderChangeCode:/, "")
    return {
        sent,
        delivery,
        built,
        code: /: ([0-9]{8})/.exec(String(built.bodyText || ""))?.[1] || null,
        capability: () => one("mantle.party.ExternalAccessCapability", {externalAccessCapabilityId: capabilityId})
    }
}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        clearLinkLookups()
        party(org, "Support Portal Spec Co", "OrgInternal", "PtyOrganization", "_NA_")
        svc("mantle.ledger.LedgerServices.init#PartyAccountingConfiguration", {
            organizationPartyId: org,
            sourcePartyId: "DefaultSettings",
            baseCurrencyUomId: "USD"
        })
        svc("mantle.ledger.LedgerServices.get#OrganizationFiscalTimePeriods", {
            organizationPartyId: org,
            filterDate: ec.user.nowTimestamp
        })
        party(customer, "Portal Customer Co", "Customer")
        party(otherCustomer, "Portal Other Customer", "Customer")
        svc("create#mantle.facility.Facility", {facilityId: facility, facilityTypeEnumId: "FcTpWarehouse", ownerPartyId: org})
        svc("mantle.product.AssetServices.receive#Asset", {
            productId: product,
            facilityId: facility,
            ownerPartyId: org,
            quantity: 20,
            acquireCost: 5
        })
        state.admin = staff("ADMIN", ["SUPPORT_POLICY_EDIT", "SUPPORT_CASE_EDIT", "SUPPORT_CASE_MANAGE", "RETURN_POLICY_EDIT"])
        state.agent = staff("AGENT", ["SUPPORT_CASE_EDIT"])
        state.authorizer = staff("AUTHORIZER", ["RETURN_AUTHORIZE"])
        state.queue = run(state.admin, S + "save#ServiceQueue", {
            organizationPartyId: org,
            description: "Portal spec queue"
        }).requestCategoryId
        state.hidden = run(state.admin, S + "save#ServiceQueue", {
            organizationPartyId: org,
            description: "Portal spec internal queue"
        }).requestCategoryId
        run(state.admin, S + "save#ServiceDefaults", {organizationPartyId: org, defaultCategoryId: state.queue})
        state.setting = run(state.admin, S + "save#SupportAppSetting", {organizationPartyId: org, queueIds: state.queue})
        // the return policy a customer may use itself, and a customer reason
        run(state.admin, R + "save#Policy", {
            organizationPartyId: org,
            policyName: "Portal returns",
            windowDays: "30",
            windowFromEnumId: "RpwShipped",
            selfServiceEnabled: "Y",
            destinationFacilityId: facility
        })
        run(state.admin, R + "save#ReturnReason", {
            organizationPartyId: org,
            returnReasonEnumId: "RrsnDefective",
            customerLabel: "It does not work",
            customerVisible: "Y"
        })
        // the organization's site with the Support app
        svc("create#mantle.public.PublicSite", {
            siteId,
            ownerPartyId: org,
            name: "Support portal spec",
            statusId: "PsiPublished",
            registrationModeEnumId: "PrmInvitation",
            locale: "en",
            timeZone: "UTC",
            policyRevision: 1,
            generation: 1
        })
        svc("create#mantle.public.PublicSiteHost", {hostname: "spp.example.test", siteId, canonical: "Y"})
        svc("create#mantle.public.PublicSiteApp", {
            siteId,
            appMountId: "support",
            appCode: "support",
            pathPrefix: "/support",
            disabled: "N",
            targetId: org
        })
        // the customer's contacts: one invited, one invited as its administrator, one of the same email domain never invited;
        // a consumer customer with its own verified account, another with an unverified one
        state.contact = prefix + "_CONTACT"
        party(state.contact, "Ana", null, "PtyPerson", "_NA_")
        account(state.contact, "ana@portal-customer.example.test")
        grant(state.contact, customer)
        state.boss = prefix + "_BOSS"
        party(state.boss, "Bo", null, "PtyPerson", "_NA_")
        account(state.boss, "bo@portal-customer.example.test")
        grant(state.boss, customer, "Y")
        state.outsider = prefix + "_OUTSIDER"
        party(state.outsider, "Cy", null, "PtyPerson", "_NA_")
        account(state.outsider, "cy@portal-customer.example.test")
        state.self = prefix + "_SELF"
        party(state.self, "Dee", "Customer", "PtyPerson", org)
        account(state.self, "dee@consumer.example.test")
        state.unverified = prefix + "_UNVERIFIED"
        party(state.unverified, "Eve", "Customer", "PtyPerson", org)
        account(state.unverified, null)
        // the customer's address, for the return decision's notice
        const mech = svc("create#mantle.party.contact.ContactMech", {
            contactMechTypeEnumId: "CmtEmailAddress",
            infoString: "office@portal-customer.example.test"
        }).contactMechId
        svc("create#mantle.party.contact.PartyContactMech", {
            partyId: customer,
            contactMechId: mech,
            contactMechPurposeId: "EmailPrimary",
            fromDate: since
        })
        // the organization's address, an order link's emailed code's sender (SEC-PSS-23)
        const orgMech = svc("create#mantle.party.contact.ContactMech", {
            contactMechTypeEnumId: "CmtEmailAddress",
            infoString: "support@portal-spec.example.test"
        }).contactMechId
        svc("create#mantle.party.contact.PartyContactMech", {
            partyId: org,
            contactMechId: orgMech,
            contactMechPurposeId: "EmailPrimary",
            fromDate: since
        })
        state.shipped = sale(true)
        state.approved = sale(false)
    },
    cleanupSpec() {
        ec.artifactExecution.disableAuthz()
        clearLinkLookups()
        for (const entity of ["mantle.public.PublicSiteApp", "mantle.public.PublicSiteHost", "mantle.public.PublicSite"])
            find(entity, {siteId}).deleteAll()
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
        login("john.doe")
    }
})

feature("a staged file's type is read from its first eight bytes alone (SEC-PSS-65)", {
    when() {
        const media = ec.resource.script("component://mr-mantle/service/mantle/party/PortalMedia.js")
        const write = (name, bytes) => {
            const location = "runtime://tmp/spp-sniff/" + name
            ec.resource.getLocationReference(location).putBytes(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
            return location
        }
        // a PNG's signature followed by a megabyte, a JPEG's three bytes and nothing after, a text, an empty file; the
        // megabyte is a Uint8Array, not an array of a million numbers, which with its copies came near the script heap's
        // 64 MiB in a worker that had run many specs ("out of memory")
        const png = new Uint8Array(8 + 1048576).fill(0x41)
        png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
        const kinds = [
            write("big.png", png),
            write("short.jpg", [0xff, 0xd8, 0xff]),
            write("plain.txt", Array.from("not an image").map(c => c.charCodeAt(0))),
            write("empty.png", [])
        ].map(location => media.sniff(location)?.type || null)
        return {kinds}
    },
    then({kinds}) {
        kinds == ["image/png", "image/jpeg", null, null]
    }
})
feature("a site's article ratings are bounded per hour, whoever sends them (SEC-PSS-25)", {
    when() {
        // the site's bucket filled to the limit for this hour (record#Attempt's, the framework's Account.js)
        const timeMillis = ec.user.timestampMillis(ec.user.nowTimestamp)
        const bucketId = ec.user.singleUseCodeHash(
            "article-rating-site:" + siteId + ":" + Math.floor(timeMillis / 3600000)
        )
        svc("org.moqui.CounterServices.adjust#BucketCounter", {
            counterScope: "PublicAccount", counterKey: bucketId,
            timeMillis, windowMillis: 3600000, delta: 500
        })
        const rating = {wikiPageId: "SPP_NO_PAGE", token: "n".repeat(32), helpful: "Y"}
        const full = page(null, "mantle.request.KnowledgeServices.rate#Article", rating)
        ec.artifactExecution.disableAuthz()
        find("moqui.server.BucketCounter", {bucketId}).deleteAll()
        // with room left the same rating goes on to the article's own check
        const room = page(null, "mantle.request.KnowledgeServices.rate#Article", rating)
        return {full, room}
    },
    then({full, room}) {
        full.kind == "Tarpit"
        room.kind == "NotFound"
    }
})
feature("a contact files and sees its own cases, an administrator the customer's, the customer's own account its own", {
    when() {
        const filed = page(state.contact, S + "create#CustomerCase", {
            requestName: "Filter does not fit",
            description: "The new filter is too wide: level < 5 and pressure > 3 bar",
            operationId: opId()
        })
        const repeat = page(state.contact, S + "create#CustomerCase", {requestName: "x", description: "y", operationId: "short"})
        const hiddenQueue = page(state.contact, S + "create#CustomerCase", {
            requestName: "Other",
            description: "Other",
            requestCategoryId: state.hidden,
            operationId: opId()
        })
        const colleague = run(state.agent, S + "create#Case", {
            organizationPartyId: org,
            customerPartyId: customer,
            requestName: "Billing address change"
        }).requestId
        const other = run(state.agent, S + "create#Case", {
            organizationPartyId: org,
            customerPartyId: otherCustomer,
            requestName: "Another customer's"
        }).requestId
        const own = page(state.self, S + "create#CustomerCase", {
            requestName: "Thermostat reads high",
            description: "Two degrees",
            operationId: opId()
        })
        const ids = list => (list.caseList || []).map(row => row.requestId)
        // an open request of the customer that is no case, as Sales enters one for a quote
        const quote = svc("create#mantle.request.Request", {
            requestTypeEnumId: "RqtQuote",
            statusId: "ReqSubmitted",
            organizationPartyId: org,
            requestName: "A quote for ten"
        }).requestId
        svc("create#mantle.request.RequestParty", {requestId: quote, partyId: customer, roleTypeId: "Customer", fromDate: since})
        // and an open case of the customer with another organization
        party(prefix + "_ORG_B", "Support Portal Other Co", "OrgInternal", "PtyOrganization", "_NA_")
        const elsewhere = svc("create#mantle.request.Request", {
            requestTypeEnumId: "RqtSupport",
            statusId: "ReqSubmitted",
            organizationPartyId: prefix + "_ORG_B",
            requestName: "Another organization's"
        }).requestId
        svc("create#mantle.request.RequestParty", {requestId: elsewhere, partyId: customer, roleTypeId: "Customer", fromDate: since})
        if (!one("mantle.request.support.CaseProfile", {requestId: elsewhere}))
            svc("create#mantle.request.support.CaseProfile", {requestId: elsewhere})
        // the open cases on the Account hub's card and of get#PortalCounts (none for who acts for nobody) beside those in the list
        const counted = who => [
            Number(String(page(who, S + "get#AccountCard", {}).lines[0]).split(" ")[0]),
            page(who, S + "find#CustomerCases", {statusCategory: "open"}).caseList.length,
            page(who, S + "get#PortalCounts", {}).counts
        ]
        Object.assign(state, {filed: filed.requestId, colleague, other})
        return {
            filed,
            repeat,
            hiddenQueue,
            contact: ids(page(state.contact, S + "find#CustomerCases", {})),
            boss: ids(page(state.boss, S + "find#CustomerCases", {})),
            outsider: page(state.outsider, S + "find#CustomerCases", {}),
            self: ids(page(state.self, S + "find#CustomerCases", {})),
            unverified: page(state.unverified, S + "find#CustomerCases", {}),
            counts: [state.contact, state.boss, state.self, state.outsider].map(counted),
            visitorCounts: page(null, S + "get#PortalCounts", {}).kind,
            elsewhere,
            ownId: own.requestId,
            colleagueAsContact: page(state.contact, S + "get#CustomerCase", {requestId: colleague}).kind,
            colleagueAsBoss: page(state.boss, S + "get#CustomerCase", {requestId: colleague}).case?.requestId,
            otherAsBoss: page(state.boss, S + "get#CustomerCase", {requestId: other}).kind,
            visitor: page(null, S + "get#CustomerCase", {requestId: filed.requestId}).kind,
            organizationPartyId: one("mantle.request.Request", {requestId: filed.requestId}).organizationPartyId,
            parties: rows("mantle.request.RequestParty", {requestId: filed.requestId}).map(
                row => row.roleTypeId + ":" + row.partyId
            ),
            profile: one("mantle.request.support.CaseProfile", {requestId: filed.requestId})
        }
    },
    then(r) {
        !!r.filed.requestId
        r.repeat.kind === "Unprocessable"
        r.hiddenQueue.kind === "Unprocessable"
        r.contact.includes(r.filed.requestId)
        !r.contact.includes(state.colleague)
        r.boss.includes(r.filed.requestId) && r.boss.includes(state.colleague)
        !r.boss.includes(state.other) && !r.boss.includes(r.elsewhere)
        r.outsider.caseList.length === 0 && r.outsider.customers.length === 0
        r.self.length === 1 && r.self[0] === r.ownId
        r.unverified.customers.length === 0
        // the card counts what the list shows: a contact is not told how many cases a colleague has
        r.counts.every(([card, list]) => card === list)
        r.counts.slice(0, 3).every(([, list, counts]) => counts.cases === list && Object.keys(counts).join() === "cases,returns")
        r.counts[3][2] === null && r.visitorCounts === "AuthenticationRequired"
        r.counts[0][0] < r.counts[1][0]
        r.colleagueAsContact === "NotFound"
        r.colleagueAsBoss === state.colleague
        r.otherAsBoss === "NotFound"
        r.visitor === "AuthenticationRequired"
        r.parties.includes("Customer:" + customer) &&
            r.parties.includes("Reporter:" + state.contact) &&
            r.organizationPartyId == org
        !!r.profile
    }
})

feature("a case of two customers is listed and counted only for an account its page opens for, whichever of them it acts for", {
    when() {
        const caseOf = (first, second) => {
            const {requestId} = run(state.agent, S + "create#Case", {organizationPartyId: org, customerPartyId: first, requestName: "Of two customers"})
            svc("create#mantle.request.RequestParty", {requestId, partyId: second, roleTypeId: "Customer", fromDate: since})
            return requestId
        }
        const ids = [caseOf(customer, otherCustomer), caseOf(otherCustomer, customer)]
        // who administers one of the customers alone, and who is besides a plain contact of the other
        const accounts = [
            [[customer, "Y"]],
            [[otherCustomer, "Y"]],
            [[customer, "Y"], [otherCustomer, null]],
            [[otherCustomer, "Y"], [customer, null]]
        ].map((grants, index) => {
            const partyId = prefix + "_TWO" + index
            party(partyId, "Two " + index, null, "PtyPerson", "_NA_")
            account(partyId, "two" + index + "@portal-customer.example.test")
            for (const [outsidePartyId, administrator] of grants) grant(partyId, outsidePartyId, administrator)
            return partyId
        })
        const seen = accounts.map(who => {
            const listed = page(who, S + "find#CustomerCases", {statusCategory: "open", limit: 50}).caseList.map(row => row.requestId)
            return {
                listed: ids.map(id => listed.includes(id)),
                opened: ids.map(requestId => page(who, S + "get#CustomerCase", {requestId}).case?.requestId === requestId),
                counted: page(who, S + "get#PortalCounts", {}).counts.cases === listed.length
            }
        })
        return {seen, opened: seen.map(row => row.opened.filter(Boolean).length)}
    },
    then({seen, opened}) {
        seen.every(row => row.listed.join() === row.opened.join())
        seen.every(row => row.counted)
        // each opens the one that is its customer's first
        opened == [1, 1, 1, 1]
    }
})

feature("MyCases pages by an opaque cursor scoped to the list and the account; a changed email ends the self relationship", {
    when() {
        const first = page(state.boss, S + "find#CustomerCases", {limit: 1})
        const second = page(state.boss, S + "find#CustomerCases", {limit: 1, cursor: first.nextCursor})
        const otherFilter = page(state.boss, S + "find#CustomerCases", {
            limit: 1,
            statusCategory: "open",
            cursor: first.nextCursor
        })
        const otherAccount = page(state.contact, S + "find#CustomerCases", {limit: 1, cursor: first.nextCursor})
        const altered = page(state.boss, S + "find#CustomerCases", {limit: 1, cursor: "00" + first.nextCursor})
        const tooMany = page(state.boss, S + "find#CustomerCases", {limit: 101})
        // the own account's email changed to an address not verified: no longer its own customer's
        svc("update#moqui.security.UserAccount", {userId: state.self, emailAddress: "dee.new@consumer.example.test"})
        const changed = page(state.self, S + "find#CustomerCases", {})
        svc("update#moqui.security.UserAccount", {userId: state.self, emailAddress: "dee@consumer.example.test"})
        const restored = page(state.self, S + "find#CustomerCases", {})
        return {first, second, otherFilter, otherAccount, altered, tooMany, changed, restored}
    },
    then(r) {
        r.first.caseList.length === 1 && !!r.first.nextCursor
        !/SPP/.test(r.first.nextCursor)
        r.second.caseList.length === 1 && r.second.caseList[0].requestId !== r.first.caseList[0].requestId
        r.otherFilter.kind === "Unprocessable"
        r.otherAccount.kind === "Unprocessable"
        r.altered.kind === "Unprocessable"
        r.tooMany.kind === "Unprocessable"
        r.changed.customers.length === 0 && r.changed.caseList.length === 0
        r.restored.caseList.length === 1
    }
})

feature("a form-filed case is no signed-in reader's until a reply from its typed address confirms it (SEC-PSS-28, SEC-PSS-87)", {
    when() {
        // as a queue's public form leaves a case: its filer the typed address's owner, its sender not verified
        svc("update#mantle.request.Request", {requestId: state.filed, filedByPartyId: state.contact, senderVerified: "N"})
        const byAdministrator = page(state.boss, S + "get#CustomerCase", {requestId: state.filed})
        const byFiler = page(state.contact, S + "get#CustomerCase", {requestId: state.filed})
        const listed = (page(state.contact, S + "find#CustomerCases", {}).caseList || []).map(row => row.requestId)
        const after = one("mantle.request.Request", {requestId: state.filed}).senderVerified
        // confirmed (a reply from the address), it is theirs again
        svc("update#mantle.request.Request", {requestId: state.filed, senderVerified: "Y"})
        const confirmed = page(state.contact, S + "get#CustomerCase", {requestId: state.filed}).case?.requestId
        return {byAdministrator, byFiler, listed, after, confirmed}
    },
    then({byAdministrator, byFiler, listed, after, confirmed}) {
        byAdministrator.kind === "NotFound"
        byFiler.kind === "NotFound"
        !listed.includes(state.filed)
        after === "N"
        confirmed === state.filed
    }
})

feature("a case shows outward messages and shared files only, takes a reply, and is cancelled at its revision", {
    when() {
        const requestId = state.filed
        // an agent's internal note and file, and a file shared with the customer
        const note = svc("create#mantle.party.communication.CommunicationEvent", {
            communicationEventTypeId: "Comment",
            statusId: "CeReceived",
            fromPartyId: state.agent,
            body: "Internal: refund risk",
            entryDate: ec.user.nowTimestamp
        }).communicationEventId
        svc("create#mantle.request.RequestCommEvent", {requestId, communicationEventId: note})
        // The same channel and parties: only the explicitly outward message may appear.
        for (const audienceEnumId of [null, "RecInternal", "RecExternal"]) {
            const {communicationEventId} = svc("create#mantle.party.communication.CommunicationEvent", {
                communicationEventTypeId: "Phone",
                audienceEnumId,
                statusId: "CeSent",
                fromPartyId: state.agent,
                toPartyId: customer,
                body: "Call details " + audienceEnumId,
                entryDate: ec.user.nowTimestamp
            })
            svc("create#mantle.request.RequestCommEvent", {requestId, communicationEventId})
        }
        svc("create#mantle.record.RecordContent", {
            recordEntityName: "mantle.request.Request",
            recordId: requestId,
            contentTypeEnumId: "RqCntInternal",
            contentLocation: "dbresource://spp/internal.pdf",
            contentDate: ec.user.nowTimestamp
        })
        svc("create#mantle.record.RecordContent", {
            recordEntityName: "mantle.request.Request",
            recordId: requestId,
            contentTypeEnumId: "RqCntCustomerShared",
            contentLocation: "dbresource://spp/size-chart.pdf",
            contentDate: ec.user.nowTimestamp
        })
        const reply = page(state.contact, S + "reply#CustomerCase", {requestId, body: "It is 2 mm too wide", operationId: opId()})
        const read = page(state.contact, S + "get#CustomerCase", {requestId})
        // A project and a case may share a message. Access to the case alone cannot reveal it.
        const workEffortId = prefix + "_SHARED"
        svc("create#mantle.work.effort.WorkEffort", {workEffortId, workEffortTypeEnumId: "WetProject", ownerPartyId: org})
        svc("create#mantle.work.effort.WorkEffortSetting", {workEffortId, settingTypeEnumId: "WstClientSignIn", settingValue: "Y"})
        svc("create#mantle.work.effort.WorkEffortCommEvent", {workEffortId, communicationEventId: reply.messageId})
        const shown = () => page(state.contact, S + "get#CustomerCase", {requestId}).messageList.some(m => m.messageId === reply.messageId)
        const userGroupId = prefix + "_CLIENT"
        svc("create#moqui.security.UserGroup", {userGroupId, description: "Case and project"})
        svc("create#moqui.security.UserGroupPermission", {userGroupId, userPermissionId: "PROJECT_CLIENT", fromDate: since})
        svc("create#moqui.security.UserGroupMember", {userGroupId, userId: state.contact, fromDate: since})
        const caseOnly = shown()
        svc("create#mantle.work.effort.WorkEffortParty", {
            workEffortId,
            partyId: state.contact,
            roleTypeId: "Customer",
            fromDate: since
        })
        const both = shown()
        const event = one("mantle.party.communication.CommunicationEvent", {communicationEventId: reply.messageId})
        const shared = ec.resource.script("component://mr-mantle/service/mantle/request/CaseAudience.js")
        svc("create#moqui.security.UserGroupMember", {userGroupId, userId: state.outsider, fromDate: since})
        svc("create#mantle.work.effort.WorkEffortParty", {workEffortId, partyId: state.outsider, roleTypeId: "ClientManager", fromDate: since})
        login(state.outsider)
        const projectOnly = shared.allows(event, state.outsider)
        login(state.contact)
        const clientWithCase = shared.allows(event, state.contact)
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const taskId = prefix + "_PRIVATE"
        svc("create#mantle.work.effort.WorkEffort", {
            workEffortId: taskId,
            workEffortTypeEnumId: "WetTask",
            rootWorkEffortId: workEffortId,
            ownerPartyId: org,
            visibilityEnumId: "WevRestricted"
        })
        svc("create#mantle.work.effort.WorkEffortCommEvent", {workEffortId: taskId, communicationEventId: reply.messageId})
        const privateTask = shown()
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        // Restore the original case before the customer summary and cancellation checks.
        for (const id of [taskId, workEffortId])
            svc("delete#mantle.work.effort.WorkEffortCommEvent", {workEffortId: id, communicationEventId: reply.messageId})
        const stale = page(state.contact, S + "cancel#CustomerCase", {requestId, expectedRevision: 1, reason: "Fixed it"})
        const cancelled = page(state.contact, S + "cancel#CustomerCase", {
            requestId,
            expectedRevision: read.case.revision,
            reason: "Fixed it myself"
        })
        return {reply, read, stale, cancelled, caseOnly, both, projectOnly, clientWithCase, privateTask, request: one("mantle.request.Request", {requestId})}
    },
    then({reply, read, stale, cancelled, caseOnly, both, projectOnly, clientWithCase, privateTask, request}) {
        !caseOnly
        both
        !projectOnly
        clientWithCase
        !privateTask
        !!reply.messageId
        read.messageList.some(m => m.body === "It is 2 mm too wide" && m.fromCustomer)
        !read.messageList.some(m => String(m.body).includes("refund risk"))
        read.messageList.filter(m => m.body.startsWith("Call details ")).map(m => m.body) == ["Call details RecExternal"]
        read.fileList.length === 1 && read.fileList[0].filename === "size-chart.pdf"
        read.case.statusText === "Received"
        read.capabilities.canCancel === true
        stale.kind === "Conflict" && stale.error.includes("it is now at revision " + read.case.revision)
        cancelled.alreadyApplied === false
        request.statusId === "ReqCancelled" && request.requestResolutionEnumId === "RrWithdrawn"
    }
})

// P16: the case summary print (CaseSummary.js) holds what the page above shows in its customer-visible variant, and the note
// and internal file in its internal one, each labeled
feature("the case summary's customer copy holds the outward messages and shared files only; the internal one all, labeled", {
    when() {
        const print = (username, audience) => run(username, S + "get#CaseSummaryPrint", {requestId: state.filed, audience})
        return {
            customer: print(state.agent, "customer"),
            internal: print(state.agent, "internal"),
            invalid: print(state.agent, "partner"),
            refused: print(state.authorizer, "customer")
        }
    },
    then({customer, internal, invalid, refused}) {
        customer.error === "" && customer.audience === "customer"
        customer.printHtml.includes("Customer copy")
        customer.printHtml.includes("It is 2 mm too wide")
        customer.printHtml.includes("The new filter is too wide: level &lt; 5 and pressure &gt; 3 bar")
        customer.printHtml.includes("size-chart.pdf")
        customer.printHtml.includes("Withdrawn by the customer")
        !customer.printHtml.includes("refund risk")
        !customer.printHtml.includes("internal.pdf")
        !customer.printHtml.includes("Internal")
        internal.error === "" && internal.fileName.includes("-internal")
        internal.printHtml.includes("Internal: not for the customer")
        internal.printHtml.includes("refund risk")
        internal.printHtml.includes("internal.pdf")
        internal.printHtml.includes("It is 2 mm too wide")
        invalid.error.includes("AUDIENCE_INVALID")
        refused.error.includes("PERMISSION_DENIED")
    }
})

// an agent as an app's screen runs the send (the grant of that one service, held to the organization): the stored PDF is a file
// of the case, which the mail client takes as the attachment of the draft all the same
feature("the case summary is mailed to the customer with its stored PDF, by an agent under the app's own grant alone", {
    when() {
        const capture = ec.factory.getTool("MailCapture")
        const {held} = ec.resource.script("component://mr-mantle/test/ServiceGrants.js")
        svc("create#moqui.basic.email.EmailServer", {
            emailServerId: prefix + "_MAIL",
            smtpHost: "127.0.0.1",
            smtpPort: 9,
            smtpStartTls: "N"
        })
        svc("create#moqui.basic.email.EmailAccount", {
            emailAccountId: prefix + "_ACCOUNT",
            ownerPartyId: org,
            accountKindEnumId: "EakShared",
            emailServerId: prefix + "_MAIL",
            emailAddress: "service@portal-spec.example.test",
            accountName: "Portal spec service mail",
            statusId: "EasActive",
            recordFilingEnumId: "ErfLinkedOnly"
        })
        svc("create#moqui.basic.email.EmailAccountUser", {
            emailAccountId: prefix + "_ACCOUNT",
            userId: state.agent,
            fromDate: since,
            permissionEnumId: "EapSend"
        })
        const send = toAddress =>
            held(state.agent, S + "send#CaseSummary", {
                operationKey: opId(),
                requestId: state.filed,
                toAddress,
                emailAccountId: prefix + "_ACCOUNT"
            })
        capture.enable()
        try {
            const sent = send("office@portal-customer.example.test")
            const stranger = send("someone@else.example.test")
            const attached = rows("moqui.basic.email.EmailMessageAttachment", {emailMessageId: sent.emailMessageId || "NONE"})
            const stored = rows("mantle.record.RecordContent", {recordContentId: sent.requestContentId || "NONE"})
            return {sent, stranger, attached, stored}
        } finally {
            capture.reset()
        }
    },
    then({sent, stranger, attached, stored}) {
        sent.error === "" && sent.status !== "failed"
        stored.length === 1 && stored[0].contentLocation.endsWith("Case-" + state.filed + ".pdf")
        attached.length === 1 && attached[0].fileName === "Case-" + state.filed + ".pdf"
        stranger.error.includes("RECIPIENT_UNCHECKED")
    }
})

feature("a queue's form token files a request that reads no case; a forged token finds nothing", {
    when() {
        const intake = token("Intake")
        capability("RequestCategory", state.queue, "CaseIntake", intake, null)
        const intakeView = page(null, S + "get#CaseIntake", {token: intake})
        const sent = page(null, S + "create#CustomerCase", {
            token: intake,
            firstName: "Fay",
            lastName: "Visitor",
            emailAddress: "fay@visitor.example.test",
            requestName: "Do you ship to Canada?",
            description: "Asking before I order",
            operationId: opId()
        })
        const forged = page(null, S + "create#CustomerCase", {
            token: "x".repeat(48),
            firstName: "A",
            lastName: "B",
            emailAddress: "a@b.example.test",
            requestName: "s",
            description: "d",
            operationId: opId()
        })
        const made = rows("mantle.request.Request", {requestCategoryId: state.queue, requestName: "Do you ship to Canada?"})
        return {intakeView, sent, forged, made}
    },
    then({intakeView, sent, forged, made}) {
        intakeView.mode === "token" && intakeView.capabilities.needsSender === true
        sent.receipt.received === true
        sent.requestId == null
        forged.kind === "NotFound"
        made.length === 1
    }
})

// SEC-PSS-92: a site's form runs its checks (the honeypot, the fields, the hourly limits) before it stages a file, so a post
// that makes nothing costs no write or scan; one that makes a request stages its file
feature("a queue's form stages a file only for a post that makes a request (SEC-PSS-92)", {
    when() {
        const intake = token("StageIntake")
        capability("RequestCategory", state.queue, "CaseIntake", intake, null)
        const post = (fields, n) => {
            const wrote = []
            logout()
            ec.message.pushErrors()
            try {
                const out = ec.resource.script("component://mr-mantle/service/mantle/request/SupportPortal.js").execute("createCustomerCase", {
                    siteId,
                    token: intake,
                    firstName: "Sam",
                    lastName: "Stager",
                    emailAddress: "stager" + n + "@visitor.example.test",
                    requestName: "A file " + n,
                    description: "With a photo",
                    operationId: opId(),
                    ...fields,
                    file: {
                        name: "photo.pdf",
                        size: 20,
                        contentType: "application/pdf",
                        write: location => {
                            wrote.push(location)
                            ec.resource.getLocationReference(location).putText("%PDF-1.4 a case file")
                        }
                    }
                })
                return {received: !!out?.receipt?.received, wrote: wrote.length}
            } catch (error) {
                return {kind: error.moquiErrorKind || "Error", wrote: wrote.length}
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
                login("john.doe")
                ec.artifactExecution.disableAuthz()
            }
        }
        return {robot: post({website: "https://spam.example.test"}, 1), noName: post({firstName: ""}, 2), person: post({}, 3)}
    },
    then({robot, noName, person}) {
        robot.received === true && robot.wrote === 0
        noName.kind === "Unprocessable" && noName.wrote === 0
        person.received === true && person.wrote === 1
    }
})

feature("a signed-in account filing a queue's form with its own verified address has its case at once; another address waits (SEC-PSS-87)", {
    when() {
        const intake = token("SignedIntake")
        capability("RequestCategory", state.queue, "CaseIntake", intake, null)
        const card = () => Number(String(page(state.self, S + "get#AccountCard", {}).lines?.[0] || "").split(" ")[0])
        const before = card()
        const file = (emailAddress, requestName) =>
            page(state.self, S + "create#CustomerCase", {
                token: intake,
                firstName: "Dee",
                lastName: "Spec",
                emailAddress,
                requestName,
                description: "Filed through the form signed in",
                operationId: opId()
            })
        const own = file(" Dee@Consumer.example.test ", "Signed-in form case")
        const ownCase = one("mantle.request.Request", {requestCategoryId: state.queue, requestName: "Signed-in form case"})
        // the case profile is made after the filing's commit
        const profiled = ({requestId}) => svc("mantle.request.SupportCaseServices.ensure#CaseProfile", {requestId})
        profiled(ownCase)
        const afterOwn = card()
        const other = file("someone@elsewhere.example.test", "Another address's form case")
        const otherCase = one("mantle.request.Request", {requestCategoryId: state.queue, requestName: "Another address's form case"})
        profiled(otherCase)
        const listed = (page(state.self, S + "find#CustomerCases", {}).caseList || []).map(row => row.requestId)
        return {before, own, ownCase, afterOwn, other, otherCase, listed, afterOther: card()}
    },
    then({before, own, ownCase, afterOwn, other, otherCase, listed, afterOther}) {
        own.receipt.message.includes("follow it in your cases")
        ownCase.senderVerified === "Y"
        listed.includes(ownCase.requestId)
        afterOwn === before + 1
        other.receipt.message.includes("once you reply from that address")
        otherCase.senderVerified === "N"
        !listed.includes(otherCase.requestId)
        afterOther === afterOwn
    }
})
feature("a return of a shipped order's eligible lines is requested, read through its RMA link and withdrawn before receipt", {
    when() {
        const offer = page(state.contact, R + "get#ReturnableOrder", {orderId: state.shipped})
        const seq = offer.order.lines[0].orderItemSeqId
        const tooMany = page(state.contact, R + "request#CustomerReturn", {
            orderId: state.shipped,
            lines: [{orderItemSeqId: seq, quantity: 9, returnReasonEnumId: "RrsnDefective", returnResponseEnumId: "RrspCredit"}],
            operationId: opId()
        })
        const otherReason = page(state.contact, R + "request#CustomerReturn", {
            orderId: state.shipped,
            lines: [
                {orderItemSeqId: seq, quantity: 1, returnReasonEnumId: "RrsnDamagedShip", returnResponseEnumId: "RrspCredit"}
            ],
            operationId: opId()
        })
        const requested = page(state.contact, R + "request#CustomerReturn", {
            orderId: state.shipped,
            lines: [{orderItemSeqId: seq, quantity: 1, returnReasonEnumId: "RrsnDefective", returnResponseEnumId: "RrspCredit"}],
            customerReference: "ANA-1",
            operationId: opId()
        })
        const header = one("mantle.order.return.ReturnHeader", {returnId: requested.returnId})
        const rma = token("Rma")
        capability("ReturnHeader", requested.returnId, "ReturnRma", rma)
        const byLink = page(null, R + "get#CustomerReturn", {token: rma})
        const outsider = page(state.outsider, R + "get#CustomerReturn", {returnId: requested.returnId})
        const listed = page(state.boss, R + "find#CustomerReturns", {})
        // beside it one still being written, which neither the list nor the number has
        svc("create#mantle.order.return.ReturnHeader", {
            returnId: prefix + "_WRITING",
            statusId: "ReturnCreated",
            customerPartyId: customer,
            vendorPartyId: org,
            entryDate: ec.user.nowTimestamp
        })
        const open = page(state.boss, S + "get#PortalCounts", {}).counts.returns
        const relisted = page(state.boss, R + "find#CustomerReturns", {}).returnList.length
        const withdrawn = page(null, R + "withdraw#CustomerReturn", {
            token: rma,
            expectedRevision: byLink.return.revision,
            operationId: opId()
        })
        return {
            offer,
            tooMany,
            otherReason,
            requested,
            header,
            byLink,
            outsider,
            listed,
            open,
            relisted,
            openAfter: page(state.boss, S + "get#PortalCounts", {}).counts.returns,
            withdrawn,
            after: one("mantle.order.return.ReturnHeader", {returnId: requested.returnId})
        }
    },
    then(r) {
        r.offer.order.lines[0].returnable === true
        r.offer.reasons.some(row => row.text === "It does not work")
        r.tooMany.kind === "Unprocessable"
        r.otherReason.kind === "Unprocessable"
        !!r.requested.returnId
        r.header.statusId === "ReturnRequested" &&
            r.header.facilityId === facility &&
            !!r.header.returnPolicyId &&
            r.header.customerReference === "ANA-1"
        rows("mantle.order.return.ReturnParty", {returnId: r.requested.returnId, roleTypeId: "Assignee"}).length === 0
        r.byLink.return.reference && r.byLink.return.statusText === "Requested" && r.byLink.capabilities.canWithdraw === true
        r.byLink.via === "token"
        r.outsider.kind === "NotFound"
        r.listed.returnList.some(row => row.returnId === r.requested.returnId)
        // the number of open returns: the one asked for, and none once it is withdrawn
        r.open === 1 && r.relisted === r.listed.returnList.length && r.openAfter === 0
        r.withdrawn.alreadyApplied === false
        r.after.statusId === "ReturnCancelled"
    }
})

feature(
    "a retried return request answers the first; a withdrawal needs the revision shown; the authorization tells the customer",
    {
        when() {
            const seq = page(state.contact, R + "get#ReturnableOrder", {orderId: state.shipped}).order.lines[0].orderItemSeqId
            const input = {
                orderId: state.shipped,
                lines: [
                    {orderItemSeqId: seq, quantity: 3, returnReasonEnumId: "RrsnDefective", returnResponseEnumId: "RrspCredit"}
                ],
                operationId: opId()
            }
            const first = page(state.contact, R + "request#CustomerReturn", input)
            const retry = page(state.contact, R + "request#CustomerReturn", input)
            const otherPayload = page(
                state.contact,
                R + "request#CustomerReturn",
                Object.assign({}, input, {customerReference: "X"})
            )
            const noRevision = page(state.contact, R + "withdraw#CustomerReturn", {returnId: first.returnId, operationId: opId()})
            const stale = page(state.contact, R + "withdraw#CustomerReturn", {
                returnId: first.returnId,
                expectedRevision: "1",
                operationId: opId()
            })
            const authorized = run(state.authorizer, R + "authorize#Return", {operationKey: opId(), returnId: first.returnId})
            const end = Date.now() + 5000
            // The notice is sent after the authorization commits, on another thread: its message is written first as a
            // draft without a body, then given its body (ES_READY, or ES_SENT once sent), so wait for that.
            let notices = []
            while (!(notices.length && notices.every(row => row.statusId !== "ES_DRAFT")) && Date.now() < end)
                notices = rows("moqui.basic.email.EmailMessage", {emailTemplateId: "MANTLE_RETURN_DECISION_EMAIL"}).filter(row =>
                    String(row.toAddresses || "").includes("office@portal-customer.example.test")
                )
            return {first, retry, otherPayload, noRevision, stale, authorized, notices}
        },
        then(r) {
            !!r.first.returnId && r.first.alreadyApplied === false
            r.retry.returnId === r.first.returnId && r.retry.alreadyApplied === true
            r.otherPayload.kind === "Conflict"
            r.noRevision.kind === "Unprocessable"
            r.stale.kind === "Conflict" && r.stale.error.includes("it is now at revision")
            r.authorized.error === ""
            r.notices.length === 1
            String(r.notices[0].body).includes("https://spp.example.test/support/CustomerReturn?token=")
            String(r.notices[0].body).includes("is authorized")
        }
    }
)

feature("a cancel request of an approved order is filed as a proposal, read and withdrawn by its filer", {
    when() {
        const intake = page(state.contact, S + "get#CaseIntake", {orderId: state.approved})
        const seq = intake.order.lines[0].orderItemSeqId
        const noConsent = page(state.contact, O + "request#CustomerCancel", {
            orderId: state.approved,
            lines: [{orderItemSeqId: seq}],
            operationId: opId()
        })
        const asked = page(state.contact, O + "request#CustomerCancel", {
            orderId: state.approved,
            lines: [{orderItemSeqId: seq, quantity: 2}],
            reason: "Ordered twice",
            consent: "Y",
            operationId: opId()
        })
        const read = page(state.contact, O + "get#CustomerCancel", {requestId: asked.requestId})
        const otherCustomer = page(state.outsider, O + "get#CustomerCancel", {requestId: asked.requestId})
        const noRevision = page(state.contact, O + "withdraw#CustomerCancel", {requestId: asked.requestId})
        const withdrawn = page(state.contact, O + "withdraw#CustomerCancel", {
            requestId: asked.requestId,
            expectedRevision: read.request.revision
        })
        return {
            intake,
            noConsent,
            asked,
            read,
            otherCustomer,
            noRevision,
            withdrawn,
            request: one("mantle.request.Request", {requestId: asked.requestId})
        }
    },
    then(r) {
        r.intake.order.capabilities.canRequestCancel === true
        r.noConsent.kind === "Unprocessable"
        r.asked.stateText === "Cancellation requested" && r.asked.immediate === false
        r.request.requestTypeEnumId === "RqtOrderChange" && r.request.filedByPartyId === state.contact
        r.read.request.stateText && r.read.request.capabilities.canWithdraw === true
        r.otherCustomer.kind === "NotFound"
        r.noRevision.kind === "Unprocessable"
        r.withdrawn.stateText === "Withdrawn"
        r.request.statusId === "ReqCancelled"
    }
})

// Shop P6 (impl-shop F27; design-customer-service §8 Access): a guest's order link (the SalesOrder OrderView capability)
// admits the customer services for its one order, as a contact or the self relationship does, each write with the code
// emailed for it (SEC-PSS-23); the case carries the order's store (impl-commerce F37)
feature("a guest's order link files a case, a return and a cancel request for its one order; another order is refused", {
    when() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        svc("create#mantle.product.store.ProductStore", {
            productStoreId: prefix + "_STORE",
            storeName: "Portal spec store",
            organizationPartyId: org
        })
        const shipped = sale(true)
        const approved = sale(false)
        for (const orderId of [shipped, approved])
            svc("update#mantle.order.OrderHeader", {orderId, productStoreId: prefix + "_STORE"})
        capability("SalesOrder", shipped, "OrderView", token("LinkShipped"))
        capability("SalesOrder", approved, "OrderView", token("LinkApproved"))
        const link = token("LinkShipped")
        const intake = page(null, S + "get#CaseIntake", {orderToken: link})
        const filed = page(null, S + "create#CustomerCase", {
            orderToken: link,
            requestName: "About my order",
            description: "Where is the second one?",
            changeCode: changeCode(link, shipped).code,
            operationId: opId()
        })
        const offer = page(null, R + "get#ReturnableOrder", {orderToken: link, orderId: shipped})
        const seq = offer.order?.lines[0]?.orderItemSeqId
        const returned = page(null, R + "request#CustomerReturn", {
            orderToken: link,
            orderId: shipped,
            lines: [{orderItemSeqId: seq, quantity: 1, returnReasonEnumId: "RrsnDefective", returnResponseEnumId: "RrspCredit"}],
            changeCode: changeCode(link, shipped).code,
            operationId: opId()
        })
        const cancelSeq = page(null, S + "get#CaseIntake", {orderToken: token("LinkApproved")}).order?.lines[0]?.orderItemSeqId
        const cancel = page(null, O + "request#CustomerCancel", {
            orderToken: token("LinkApproved"),
            orderId: approved,
            lines: [{orderItemSeqId: cancelSeq, quantity: 1}],
            consent: "Y",
            changeCode: changeCode(token("LinkApproved"), approved).code,
            operationId: opId()
        })
        // the link of one order reaches no other, and no link no order
        const otherOrder = page(null, R + "get#ReturnableOrder", {orderToken: link, orderId: approved})
        const noLink = page(null, R + "request#CustomerReturn", {orderId: shipped, lines: [], operationId: opId()})
        return {
            shipped,
            intake,
            filed,
            request: one("mantle.request.Request", {requestId: filed.requestId}),
            caseCustomer: rows("mantle.request.RequestParty", {requestId: filed.requestId, roleTypeId: "Customer"})[0]?.partyId,
            returned,
            header: one("mantle.order.return.ReturnHeader", {returnId: returned.returnId}),
            cancel,
            otherOrder,
            noLink
        }
    },
    then(r) {
        r.intake.mode === "orderLink"
        r.intake.order.orderId === r.shipped
        r.caseCustomer === customer
        r.request.productStoreId === prefix + "_STORE"
        r.request.filedByPartyId == null
        r.header.statusId === "ReturnRequested"
        r.cancel.stateText != null
        r.otherOrder.kind === "NotFound"
        r.noLink.kind === "AuthenticationRequired"
    }
})

feature("an order link's cancel, return and case need the code emailed to the order: once, for 15 minutes, wrong tries counted (SEC-PSS-23)", {
    when() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        const orderId = sale(false)
        const link = token("LinkCode")
        capability("SalesOrder", orderId, "OrderView", link)
        // reads keep the link alone
        const read = page(null, S + "get#CaseIntake", {orderToken: link})
        const lines = [{orderItemSeqId: read.order?.lines[0]?.orderItemSeqId, quantity: 1}]
        const cancel = changeCode =>
            page(null, O + "request#CustomerCancel", {orderToken: link, orderId, lines, consent: "Y", changeCode, operationId: opId()})
        const noCode = {
            cancel: cancel(null),
            return: page(null, R + "request#CustomerReturn", {orderToken: link, orderId, lines: [], operationId: opId()}),
            case: page(null, S + "create#CustomerCase", {
                orderToken: link,
                requestName: "About my order",
                description: "Is it on its way?",
                operationId: opId()
            })
        }
        const first = changeCode(link, orderId)
        const wrongCode = first.code === "00000000" ? "00000001" : "00000000"
        const wrong = cancel(wrongCode)
        const afterWrong = first.capability()
        const used = cancel(first.code)
        const again = cancel(first.code)
        // a code past its 15 minutes
        const late = changeCode(link, orderId)
        svc("update#mantle.party.ExternalAccessCapability", {
            externalAccessCapabilityId: late.capability().externalAccessCapabilityId,
            thruDate: new Date(Date.now() - 1000)
        })
        const expired = cancel(late.code)
        // the fifth wrong try ends a code
        const tried = changeCode(link, orderId)
        const tries = [1, 2, 3, 4, 5].map(() => cancel(wrongCode))
        const afterTries = cancel(tried.code)
        return {read, noCode, first, wrong, afterWrong, used, again, expired, tried, tries, afterTries, ended: tried.capability()}
    },
    then(r) {
        r.read.mode === "orderLink"
        r.noCode.cancel.kind === "Unprocessable" && r.noCode.cancel.error.includes("Email me a code")
        r.noCode.return.kind === "Unprocessable" && r.noCode.return.error.includes("Email me a code")
        r.noCode.case.kind === "Unprocessable" && r.noCode.case.error.includes("Email me a code")
        r.first.sent.sent === true
        /^[0-9]{8}$/.test(r.first.code)
        // never kept in clear: not on the delivery, and the capability holds its digest over the link
        !String(r.first.delivery.parametersJson || "").includes(r.first.code)
        r.afterWrong.scopes === "OrderChange" && r.afterWrong.tokenHash !== ec.user.singleUseCodeHash(r.first.code)
        r.wrong.kind === "Unprocessable" && r.wrong.error.includes("not right")
        r.afterWrong.failedTries === 1 && r.afterWrong.revokedDate == null
        r.used.stateText === "Cancellation requested"
        r.again.error.includes("expired or was used")
        r.expired.error.includes("expired or was used")
        r.tries.every(t => t.error.includes("not right"))
        r.afterTries.error.includes("expired or was used")
        r.ended.failedTries === 5 && r.ended.revokedDate != null
    }
})

feature("an article's rating takes only the nonce the server signed for that view of that article (SEC-PSS-25)", {
    when() {
        const W = "org.moqui.resource.WikiServices."
        const K = "mantle.request.KnowledgeServices."
        run("john.doe", W + "create#WikiSpace", {wikiSpaceId: "SPPHELP", description: "Support portal spec help"})
        const article = name => {
            const out = run("john.doe", W + "update#WikiPage", {wikiSpaceId: "SPPHELP", parentPath: "help", pageName: name,
                pageText: name + " in five steps."})
            run("john.doe", W + "set#PublishedVersion", {wikiPageId: out.wikiPageId, publishedVersionName: out.versionName})
            return out.wikiPageId
        }
        const pairing = article("SPP pairing"),
            battery = article("SPP battery")
        run(state.admin, K + "save#ServiceKnowledgeSource", {
            organizationPartyId: org,
            wikiSpaceId: "SPPHELP",
            pagePathPrefix: "help",
            audienceEnumId: "RecPublic",
            localeLanguage: "en"
        })
        const read = page(null, K + "get#CustomerArticle", {wikiPageId: pairing})
        const other = page(null, K + "get#CustomerArticle", {wikiPageId: battery})
        const nonce = String(read.nonce || "")
        const rate = token => page(null, K + "rate#Article", {wikiPageId: pairing, token, helpful: "Y"})
        const edited = nonce.slice(0, -1) + (nonce.endsWith("A") ? "B" : "A")
        return {
            read,
            rated: rate(nonce),
            again: rate(nonce),
            unsigned: rate("n".repeat(32)),
            otherArticle: rate(String(other.nonce || "")),
            edited: rate(edited),
            otherView: rate("x".repeat(24) + nonce.slice(24))
        }
    },
    then({read, rated, again, unsigned, otherArticle, edited, otherView}) {
        read.article.title != null
        rated.alreadyApplied === false
        rated.receipt.helpful === true
        again.alreadyApplied === true
        unsigned.kind === "Unprocessable"
        otherArticle.kind === "Unprocessable"
        edited.kind === "Unprocessable"
        otherView.kind === "Unprocessable"
    }
})

feature("a new Support app setting keeps the lists not given and clears one given empty", {
    when() {
        const save = parameters =>
            one("mantle.request.support.SupportAppSetting", {
                supportAppSettingId: run(
                    state.admin,
                    S + "save#SupportAppSetting",
                    Object.assign({organizationPartyId: org}, parameters)
                ).supportAppSettingId
            })
        // the queues, in order, and the spaces are SupportAppQueue and SupportAppWikiSpace rows of the setting (D2)
        const listsOf = row => ({
            ...row.getMap(),
            queueIds: Array.from(
                find("mantle.request.support.SupportAppQueue", {supportAppSettingId: row.supportAppSettingId})
                    .orderBy("sequenceNum")
                    .list()
            ).map(queue => queue.requestCategoryId),
            wikiSpaceIds: rows("mantle.request.support.SupportAppWikiSpace", {supportAppSettingId: row.supportAppSettingId}).map(
                space => space.wikiSpaceId
            )
        })
        const typed = listsOf(save({typeEnumIds: "RqtSupport", wikiSpaceIds: "SPPHELP"}))
        const cleared = listsOf(save({queueIds: ""}))
        const both = listsOf(save({queueIds: [state.hidden, state.queue]}))
        const read = run(state.admin, S + "get#SupportAppSetting", {organizationPartyId: org}).setting
        const back = listsOf(save({queueIds: state.queue, wikiSpaceIds: ""}))
        return {typed, cleared, both, read, back}
    },
    then({typed, cleared, both, read, back}) {
        typed.queueIds == [state.queue] && typed.typeEnumIds == "RqtSupport" && typed.wikiSpaceIds == ["SPPHELP"]
        cleared.queueIds == [] && cleared.typeEnumIds == "RqtSupport" && cleared.wikiSpaceIds == ["SPPHELP"]
        both.queueIds == [state.hidden, state.queue]
        // the setting's readers take the lists as before, comma separated
        read.queueIds == state.hidden + "," + state.queue && read.wikiSpaceIds == "SPPHELP"
        back.queueIds == [state.queue] && back.wikiSpaceIds == []
    }
})
