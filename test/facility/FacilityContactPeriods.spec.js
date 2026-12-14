// A contact may serve multiple purposes. A return of the very same contact is a new period.
const entity = "mantle.facility.FacilityContactMech"
const services = "mantle.facility.ContactServices."
const facilityId = "SPEC_FCM"
const other = "SPEC_FCM_OTHER"
const now = Date.now()
const contactMechId = "SPEC_FCM_EMAIL"
const scope = {facilityId, contactMechId, contactMechPurposeId: "EmailPrimary"}
const add = fields => call("create#" + entity, {...scope, ...fields}).facilityContactMechId
const row = facilityContactMechId => ec.entity.find(entity).condition({facilityContactMechId}).one()
const refuse = (name, fields) => {
    try {
        call(name, fields)
        return ""
    } catch (e) {
        ec.message.clearErrors()
        return String(e.message)
    }
}

spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        for (const id of [facilityId, other]) call("create#mantle.facility.Facility", {facilityId: id, facilityName: id})
        call("create#mantle.party.contact.ContactMech", {contactMechId, contactMechTypeEnumId: "CmtEmailAddress", infoString: "old@example.com"})
    },
    setup() {
        ec.artifactExecution.disableAuthz()
        ec.user.setEffectiveTime(now)
    },
    cleanup() {
        ec.user.setEffectiveTime(null)
        ec.artifactExecution.enableAuthz()
    },
    cleanupSpec() {
        ec.artifactExecution.disableAuthz()
        const contacts = Array.from(ec.entity.find(entity).condition("facilityId", "in", [facilityId, other]).list())
        for (const link of contacts) link.delete()
        const ids = Array.from(new Set(contacts.map(link => link.contactMechId)))
        if (ids.length) ec.entity.find("mantle.party.contact.ContactMech").condition("contactMechId", "in", ids).deleteAll()
        ec.entity.find("mantle.facility.Facility").condition("facilityId", "in", [facilityId, other]).deleteAll()
        ec.artifactExecution.enableAuthz()
    }
})

feature("only the selected current period moves to the replacement contact", {
    when() {
        const old = add({fromDate: now - 5000, thruDate: now - 2000})
        const selected = add({fromDate: now - 1000, thruDate: now + 1000, comments: "keep me", extension: "x123"})
        const future = add({fromDate: now + 1000})
        const billing = add({contactMechPurposeId: "EmailBilling"})
        const edit = services + "update#FacilityContactOther"
        const replacement = call(edit, {...scope, facilityContactMechId: selected, infoString: "new@example.com"})
        const end = services + "delete#FacilityContactMech"
        const stale = refuse(end, {...scope, facilityContactMechId: old})
        const wrongOwner = refuse(end, {...scope, facilityId: other, facilityContactMechId: billing, contactMechPurposeId: "EmailBilling"})
        const view = ec.entity.find(entity + "Info").condition({facilityContactMechId: replacement.facilityContactMechId}).one()
        return {old: row(old), selected: row(selected), future: row(future), billing: row(billing), replacement, view, stale, wrongOwner}
    },
    then(r) {
        r.replacement.facilityContactMechIdList == [r.replacement.facilityContactMechId]
        r.replacement.contactMechId != contactMechId
        r.selected.facilityContactMechId != r.replacement.facilityContactMechId
        Number(r.selected.thruDate) == now
        Number(r.view.fromDate) == now
        Number(r.view.thruDate) == now + 1000
        r.view.extension == "x123"
        r.view.comments == "keep me"
        r.view.infoString == "new@example.com"
        Number(r.old.thruDate) == now - 2000
        r.future.thruDate == null
        r.billing.thruDate == null
        r.stale.includes("FACILITY_CONTACT_CHANGED")
        r.wrongOwner.includes("FACILITY_CONTACT_CHANGED")
    }
})

feature("ending by former key leaves history, future links and other purposes alone", {
    when() {
        const out = call("mantle.party.ContactServices.create#EmailAddress", {facilityId, emailAddress: "end@example.com",
            contactMechPurposeId: "EmailPayment"})
        const match = {facilityId, contactMechId: out.contactMechId, contactMechPurposeId: "EmailPayment"}
        const past = add({...match, fromDate: now - 2000, thruDate: now - 1000})
        call("update#" + entity, {facilityContactMechId: out.facilityContactMechId, thruDate: now + 1000})
        const next = add({...match, fromDate: now + 1000})
        const conflict = refuse("create#" + entity, {...match, fromDate: now + 500})
        const end = services + "delete#FacilityContactMech"
        const stale = refuse(end, {...match, fromDate: now - 2000})
        call(end, {...match, fromDate: now})
        return {past: row(past), current: row(out.facilityContactMechId), next: row(next), conflict, stale}
    },
    then(r) {
        Number(r.past.thruDate) == now - 1000
        Number(r.current.thruDate) == now
        r.next.thruDate == null
        r.conflict.includes("FACILITY_PERIOD_OVERLAP")
        r.stale.includes("FACILITY_CONTACT_CHANGED")
    }
})

feature("multiple current purposes move together but an ambiguous purpose requires a selection", {
    when() {
        const active = {facilityId: other, contactMechPurposeId: "EmailBilling"}
        const create = emailAddress => call("mantle.party.ContactServices.create#EmailAddress", {...active, emailAddress})
        const a = create("a@example.com")
        const b = create("b@example.com")
        const secondary = add({...active, contactMechId: a.contactMechId, contactMechPurposeId: "EmailPrimary"})
        const edit = services + "update#FacilityContactOther"
        const ambiguous = refuse(edit, {...active, infoString: "mixed@example.com"})
        const replacement = call(edit, {facilityId: other, contactMechId: a.contactMechId, infoString: "new@example.com"})
        const ids = replacement.facilityContactMechIdList
        return {ambiguous, replacement, purposes: ids.map(id => row(id).contactMechPurposeId).sort(),
            active: row(b.facilityContactMechId), ended: [a.facilityContactMechId, secondary].map(id => Number(row(id).thruDate))}
    },
    then(r) {
        r.ambiguous.includes("FACILITY_CONTACT_AMBIGUOUS")
        r.replacement.facilityContactMechId == null
        r.purposes == ["EmailBilling", "EmailPrimary"]
        r.ended == [now, now]
        r.active.thruDate == null
    }
})
