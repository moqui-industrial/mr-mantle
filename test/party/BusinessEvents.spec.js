// Business events on the report engine's time series (mantle.party.BusinessEventServices.record#BusinessEvent, BusinessEvents.js;
// BOSS impl-insights P6, F13, F31): the marker of a published price list is made from the record as stored (its name, its
// organization, its key; no amount), a list that is not published or has no organization writes nothing, one event keeps one
// marker, and the mantle-business-events dataset reads it; a dated promotion is a band of its store's organization and a
// closed period a marker named by the period. The owners register the call after their commit (publish#ProductPriceList,
// store#Promotion, close#Period); the organization scope of the dataset is get#OrganizationRowFilter's (OrganizationRowFilter
// spec). New spec, no Groovy original.
const RECORD = "mantle.party.BusinessEventServices.record#BusinessEvent"
const range = {from: "now-1d", thru: "now+1d"}

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
    }
})

function attempt(parameters) {
    try {
        return call(RECORD, parameters)
    } catch (error) {
        ec.message.clearErrors()
        return {error: String(error.message)}
    }
}
const markers = recordId =>
    Array.from(
        call(
            "org.moqui.report.ReportServices.query#Documents",
            Object.assign({datasetId: "mantle-business-events", queryString: "recordId:" + recordId}, range)
        ).hits || []
    )

feature("a published price list is one marker of its organization, made from the record", {
    when() {
        call("create#mantle.party.Party", {partyId: "BEV_ORG", partyTypeEnumId: "PtyOrganization", ownerPartyId: "_NA_"})
        call("create#mantle.party.Organization", {partyId: "BEV_ORG", organizationName: "Business Events Org"})
        call("create#mantle.party.PartyRole", {partyId: "BEV_ORG", roleTypeId: "OrgInternal"})
        for (const [priceListId, statusId, organizationPartyId] of [
            ["BEV_LIST", "PplPublished", "BEV_ORG"],
            ["BEV_DRAFT", "PplDraft", "BEV_ORG"],
            ["BEV_SHARED", "PplPublished", null]
        ])
            call("create#mantle.product.ProductPriceList", {
                productPriceListId: priceListId,
                listName: "Spring list " + priceListId,
                statusId,
                organizationPartyId,
                direction: "sales",
                fromDate: Date.now() - 3600000
            })
        // a dated promotion of the organization's store, and a closed period of the organization
        call("create#mantle.product.store.ProductStore", {
            productStoreId: "BEV_STORE",
            storeName: "Events store",
            organizationPartyId: "BEV_ORG"
        })
        call("create#moqui.service.ServiceRegister", {serviceRegisterId: "BEV_RULE", description: "Business events spec"})
        call("create#mantle.product.store.ProductStorePromotion", {
            storePromotionId: "BEV_PROMO",
            productStoreId: "BEV_STORE",
            serviceRegisterId: "BEV_RULE",
            itemDescription: "Spring sale",
            fromDate: Date.now() - 7200000,
            thruDate: Date.now() + 7200000
        })
        call("create#mantle.party.time.TimePeriod", {
            timePeriodId: "BEV_PERIOD",
            timePeriodTypeId: "FiscalMonth",
            partyId: "BEV_ORG",
            periodName: "March",
            fromDate: "2026-03-01",
            thruDate: "2026-03-31"
        })
        call("create#mantle.ledger.transaction.AccountingCloseRun", {
            accountingCloseRunId: "BEV_RUN",
            organizationPartyId: "BEV_ORG",
            timePeriodId: "BEV_PERIOD",
            statusId: "CrnClosed",
            closedDate: Date.now() - 1800000
        })
        const promotion = attempt({event: "PromotionStart", recordId: "BEV_PROMO"})
        const closed = attempt({event: "PeriodClosed", recordId: "BEV_RUN"})
        const first = attempt({event: "PriceListPublished", recordId: "BEV_LIST"})
        const again = attempt({event: "PriceListPublished", recordId: "BEV_LIST"})
        const found = markers("BEV_LIST")
        return {
            first,
            again,
            count: found.length,
            promotion,
            promotionBody: markers("BEV_PROMO")[0]?.body || {},
            closed,
            closedBody: markers("BEV_PERIOD")[0]?.body || {},
            body: found[0]?.body || {},
            draft: attempt({event: "PriceListPublished", recordId: "BEV_DRAFT"}),
            shared: attempt({event: "PriceListPublished", recordId: "BEV_SHARED"}),
            missing: attempt({event: "PriceListPublished", recordId: "BEV_NONE"}),
            unknown: attempt({event: "Anything", recordId: "BEV_LIST"}).error || ""
        }
    },
    then({first, again, count, promotion, promotionBody, closed, closedBody, body, draft, shared, missing, unknown}) {
        first.recorded
        first.annotationId.startsWith("business-")
        again.annotationId == first.annotationId
        count == 1
        body.source == "business"
        body.organizationPartyId == "BEV_ORG"
        body.event == "PriceListPublished"
        body.recordType == "mantle.product.ProductPriceList"
        body.text == "Price list published: Spring list BEV_LIST"
        promotion.recorded
        promotionBody.text == "Promotion: Spring sale"
        promotionBody.organizationPartyId == "BEV_ORG"
        // a band from its start to its end
        promotionBody.time_end != null
        closed.recorded
        closedBody.text == "Period closed: March"
        closedBody.event == "PeriodClosed"
        !draft.recorded
        !shared.recorded
        !missing.recorded
        unknown.includes("Unknown business event")
    }
})

// The closer, publisher or sender holds the owner's service, never the engine's business annotation artifact.
feature("an owner with no grant of the report engine's still leaves the marker, and may not write one directly", {
    when() {
        const id = "BEV_OWNER"
        call("create#moqui.security.UserAccount", {
            userId: id,
            username: id.toLowerCase(),
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA"
        })
        call("create#moqui.security.UserGroup", {userGroupId: id, description: "Business events spec owner"})
        call("create#moqui.security.UserGroupMember", {userGroupId: id, userId: id, fromDate: 0})
        call("create#moqui.security.ArtifactGroup", {artifactGroupId: id, description: "Business events spec"})
        call("create#moqui.security.ArtifactGroupMember", {
            artifactGroupId: id,
            artifactName: RECORD,
            artifactTypeEnumId: "AT_SERVICE",
            nameIsPattern: "N",
            inheritAuthz: "Y"
        })
        call("create#moqui.security.ArtifactAuthz", {
            artifactAuthzId: id,
            artifactGroupId: id,
            userGroupId: id,
            authzTypeEnumId: "AUTHZT_ALLOW",
            authzActionEnumId: "AUTHZA_ALL"
        })
        login(id.toLowerCase())
        ec.artifactExecution.enableAuthz()
        try {
            const out = attempt({event: "PeriodClosed", recordId: "BEV_RUN"})
            let direct = ""
            try {
                call("org.moqui.report.ReportServices.create#Annotation", {source: "business", event: "PeriodClosed", text: "Forged"})
            } catch (error) {
                direct = String(error.message)
            }
            ec.message.clearErrors()
            return {out, direct, userId: ec.user.userId}
        } finally {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
        }
    },
    then({out, direct, userId}) {
        out.recorded == true
        direct.includes("is not authorized for AT_SERVICE")
        userId == "BEV_OWNER"
    }
})

// An owner's service that another service called with authorization off, for a user who holds no grant of either: the call
// registered for the commit is the server's own bookkeeping, checked as nobody's. It was refused as it was registered, and
// only logged.
feature("an event registered with authorization off, for a user with no grant, is recorded after the commit", {
    when() {
        const id = "BEV_NO_GRANT"
        call("create#moqui.security.UserAccount", {
            userId: id,
            username: id.toLowerCase(),
            currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
            passwordHashType: "SHA"
        })
        call("create#mantle.product.ProductPriceList", {
            productPriceListId: "BEV_LATER",
            listName: "Later list",
            statusId: "PplPublished",
            organizationPartyId: "BEV_ORG",
            direction: "sales",
            fromDate: Date.now() - 3600000
        })
        const parameters = {event: "PriceListPublished", recordId: "BEV_LATER"}
        login(id.toLowerCase())
        ec.artifactExecution.enableAuthz()
        let checked = ""
        try {
            // the control: with authorization on this user runs neither
            try {
                call("mantle.eventtest.EventTestServices.own#Event", parameters)
            } catch (error) {
                checked = String(error.message)
            }
            ec.message.clearErrors()
            ec.service.sync().name("mantle.eventtest.EventTestServices.own#Event").parameters(parameters).disableAuthz().call()
        } finally {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
        }
        // on a service worker, once the call's transaction committed
        let found = markers("BEV_LATER")
        for (let tries = 0; tries < 100 && !found.length; tries++) {
            sleep(50)
            found = markers("BEV_LATER")
        }
        return {checked, count: found.length, text: found[0]?.body.text}
    },
    then({checked, count, text}) {
        checked.includes("is not authorized for AT_SERVICE")
        count == 1
        text == "Price list published: Later list"
    }
})
