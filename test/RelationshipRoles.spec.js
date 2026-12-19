// Both short aliases and the full lookup names must keep the role of the local field.
function checkRole(entity, alias, source, target) {
    const definition = ec.entity.getEntityDefinition(entity)
    const role = definition.getRelationshipInfo(alias)
    const full = definition.getRelationshipInfo(role.relationshipName)
    assert.equal(role.keyMap[source], target, entity + "." + alias)
    assert.equal(full.keyMap[source], target, role.relationshipName)
}

feature("the party on a row and its organization scope resolve independently", {
    expect() {
        for (const entity of ["mantle.order.OrderItemParty", "mantle.order.OrderPartParty"]) {
            checkRole(entity, "organization", "partyId", "partyId")
            checkRole(entity, "scopeOrganization", "organizationPartyId", "partyId")
        }
        checkRole("mantle.party.UserLifecycleOperation", "organization", "organizationPartyId", "partyId")
        checkRole("mantle.party.UserLifecycleOperation", "subjectParty", "partyId", "partyId")
    }
})

feature("postal and telephone endpoints and wiki content and space types each have their own lookup", {
    expect() {
        const route = "mantle.shipment.ShipmentRouteSegment"
        checkRole(route, "originPostal", "originPostalContactMechId", "contactMechId")
        checkRole(route, "originTelecom", "originTelecomContactMechId", "contactMechId")
        checkRole(route, "destPostal", "destPostalContactMechId", "contactMechId")
        checkRole(route, "destTelecom", "destTelecomContactMechId", "contactMechId")
        checkRole("mantle.product.store.ProductStoreWikiContent", "type", "contentTypeEnumId", "enumId")
        checkRole("mantle.product.store.ProductStoreWikiContent", "spaceType", "spaceTypeEnumId", "enumId")
    }
})

feature("a putaway rule uses its own facility for both locations and a financial transaction keeps its invoice line", {
    expect() {
        const rule = ec.entity.getEntityDefinition("mantle.facility.PutawayRule")
        const row = {facilityId: "A", fromLocationSeqId: "01", toLocationSeqId: "02"}
        for (const field of ["fromLocationSeqId", "toLocationSeqId"]) {
            const rel = rule.getRelationshipsInfo(false).find(r => r.keyMap[field] === "locationSeqId")
            assert.equal(rel.type, "one")
            const key = rel.getTargetParameterMap(row)
            assert.equal(key.facilityId, "A")
            assert.equal(key.locationSeqId, row[field])
        }
        const trans = ec.entity.getEntityDefinition("mantle.account.financial.FinancialAccountTrans")
        const item = trans.getRelationshipsInfo(false).find(r => r.relatedEntityName === "mantle.account.invoice.InvoiceItem")
        assert.equal(item.type, "one-nofk")
        assert.equal(item.keyMap.invoiceId, "invoiceId")
        assert.equal(item.keyMap.invoiceItemSeqId, "invoiceItemSeqId")
    }
})
