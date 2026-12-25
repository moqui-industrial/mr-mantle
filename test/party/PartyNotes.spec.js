// A party's notes, the removal of its roles and the duplicates of a new customer (mr-marble's MR Upgrade, round 2,
// plan/MR-Upgrade.md §11 Returns and parties; PartyNotes.js): a note is written by anyone who reads the party and changed or
// removed by its author or a RECORD_NOTE_ADMIN holder; another organization's party is refused; a role is removed by the
// holder of its kind's permission and an internal organization's role is protected; find#CustomerDuplicates finds the
// organization's customers and leaves another organization's out. Spec-local organizations and users.
// Run: ./moq test mr-mantle --spec PartyNotes
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const P = "mantle.party.PartyServices."
const notes = ec.resource.script("component://mr-mantle/service/mantle/record/RecordNotes.js")
let f, other, clerk, colleague, noteAdmin, sales, otherSales, buyer, directory
const PARTY = "SPEC_PNT_PARTY"
const rows = (entity, conditions) => settle().lib.rows(entity, conditions)
spec({
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = settle().fixtures("SPEC_PNT")
        other = settle().fixtures("SPEC_PNT_B")
        clerk = settle().user(f, "CLERK", [])
        colleague = settle().user(f, "COLL", [])
        noteAdmin = settle().user(f, "NADMIN", ["RECORD_NOTE_ADMIN"])
        sales = settle().user(f, "SALES", ["SALES_ACCOUNT_EDIT"])
        otherSales = settle().user(other, "SALES", ["SALES_ACCOUNT_EDIT"])
        buyer = settle().user(f, "BUYER", ["SUPPLIER_PROFILE_EDIT"])
        directory = settle().user(f, "DIR", ["CONTACT_ADMIN"])
        const call = settle().call
        call("create#mantle.party.Party", {partyId: PARTY, partyTypeEnumId: "PtyOrganization", ownerPartyId: f.org})
        call("create#mantle.party.Organization", {partyId: PARTY, organizationName: "Spec Pnt Widgets"})
        for (const roleTypeId of ["Customer", "Supplier"]) call("create#mantle.party.PartyRole", {partyId: PARTY, roleTypeId})
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})

feature("a note is written by one who reads the party and changed or removed by its author or a note administrator", {
    when() {
        const out = {}
        login(clerk)
        const {communicationEventId} = settle().call(P + "create#PartyNote", {partyId: PARTY, noteText: " Called them "})
        out.empty = settle().rejected(P + "create#PartyNote", {partyId: PARTY, noteText: " "})
        login(otherSales)
        out.otherOrg = settle().rejected(P + "create#PartyNote", {partyId: PARTY, noteText: "Not ours"})
        login(colleague)
        out.colleague = settle().rejected(P + "update#PartyNote", {partyId: PARTY, communicationEventId, noteText: "Changed"})
        out.colleagueDelete = settle().rejected(P + "delete#PartyNote", {partyId: PARTY, communicationEventId})
        login(noteAdmin)
        settle().call(P + "update#PartyNote", {partyId: PARTY, communicationEventId, noteText: "Corrected"})
        out.changed = notes.list("mantle.party.Party", PARTY)
        login(clerk)
        settle().call(P + "delete#PartyNote", {partyId: PARTY, communicationEventId})
        out.after = notes.list("mantle.party.Party", PARTY)
        return out
    },
    then({empty, otherOrg, colleague, colleagueDelete, changed, after}) {
        empty.includes("NOTE_REQUIRED")
        otherOrg.includes("PARTY_UNAVAILABLE")
        colleague.includes("NOTE_UNAVAILABLE") && colleagueDelete.includes("NOTE_UNAVAILABLE")
        changed.length == 1 && changed[0].body == "Corrected" && changed[0].noteUserId == clerk
        after.length == 0
    }
})

feature("same-time notes have distinct IDs and exact links, and the audience must be explicit to share them", {
    when() {
        login(clerk)
        const type = "mantle.party.Party"
        const entryDate = ec.user.nowTimestamp
        const first = notes.create(type, PARTY, {entryDate, body: "Internal"})
        const second = notes.create(type, PARTY, {entryDate, body: "External", audienceEnumId: "RecExternal"})
        const changed = settle().rejected(P + "update#PartyNote", {
            partyId: f.org,
            communicationEventId: first,
            noteText: "Wrong owner"
        })
        const shared = notes.create(type, PARTY, {entryDate, body: "Also linked elsewhere", audienceEnumId: "RecPublic"})
        settle().call("create#mantle.party.communication.CommunicationEventParty", {
            communicationEventId: shared, partyId: f.org, roleTypeId: "_NA_"
        })
        const sharedRemoval = settle().rejected(P + "delete#PartyNote", {partyId: PARTY, communicationEventId: shared})
        return {
            first, second, changed, sharedRemoval, all: notes.list(type, PARTY),
            outside: notes.list(type, PARTY, {external: true}),
            link: rows("mantle.party.communication.CommunicationEventParty", {communicationEventId: first})[0],
            missing: notes.external({})
        }
    },
    then(r) {
        r.first != r.second
        r.sharedRemoval.includes("NOTE_UNAVAILABLE")
        r.all.length == 2
        r.all.every(row => row.isRecordNote == "Y" && row.communicationEventTypeId == "Comment" && row.statusId == "CeSent")
        r.all.find(row => row.communicationEventId == r.first).body == "Internal"
        r.changed.includes("NOTE_UNAVAILABLE")
        r.outside.map(row => row.communicationEventId) == [r.second]
        r.link.partyId == PARTY && r.link.roleTypeId == "_NA_"
        !r.missing
    }
})

feature("a customer's class and identification are set, corrected and ended by the holder of the customer's permission", {
    when() {
        const {call} = settle()
        const current = () =>
            ec.entity
                .find("mantle.party.PartyClassificationAppl")
                .condition("partyId", PARTY)
                .conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)
                .useCache(false)
                .list()
                .map(row => row.partyClassificationId)
        const {partyIdentificationId} = call("create#mantle.party.PartyIdentification", {
            partyId: PARTY,
            partyIdTypeEnumId: "PtidFein",
            idValue: "11-1111111"
        })
        login(sales)
        const {partyClassificationApplId} = call(P + "set#PartyClassification", {partyId: PARTY, partyClassificationId: "CustConsumer"})
        const set = current()
        call(P + "update#PartyIdentification", {partyId: PARTY, partyIdentificationId, idValue: "22-2222222"})
        const idValue = rows("mantle.party.PartyIdentification", {partyIdentificationId})[0].idValue
        login(directory)
        call(P + "end#ClassificationPeriod", {partyId: PARTY, partyClassificationApplId})
        call(P + "delete#PartyIdentification", {partyId: PARTY, partyIdentificationId})
        return {set, idValue, ended: current(), left: rows("mantle.party.PartyIdentification", {partyIdentificationId}).length}
    },
    then({set, idValue, ended, left}) {
        set == ["CustConsumer"]
        idValue == "22-2222222"
        ended.length == 0
        left == 0
    }
})

feature("a role is removed by its kind's permission; an internal organization's role is protected", {
    when() {
        login(sales)
        const supplier = settle().rejected(P + "remove#PartyRole", {partyId: PARTY, roleTypeId: "Supplier"})
        const internal = settle().rejected(P + "remove#PartyRole", {partyId: f.org, roleTypeId: "OrgInternal"})
        login(otherSales)
        const otherOrg = settle().rejected(P + "remove#PartyRole", {partyId: PARTY, roleTypeId: "Customer"})
        login(clerk)
        const clerkRefused = settle().rejected(P + "remove#PartyRole", {partyId: PARTY, roleTypeId: "Customer"})
        login(sales)
        settle().call(P + "remove#PartyRole", {partyId: PARTY, roleTypeId: "Customer"})
        login("john.doe")
        return {
            supplier,
            internal,
            otherOrg,
            clerkRefused,
            roles: rows("mantle.party.PartyRole", {partyId: PARTY}).map(r => r.roleTypeId)
        }
    },
    then({supplier, internal, otherOrg, clerkRefused, roles}) {
        supplier.includes("PERMISSION_DENIED") && supplier.includes("SUPPLIER_PROFILE_EDIT")
        internal.includes("ROLE_PROTECTED")
        otherOrg.includes("PARTY_UNAVAILABLE")
        clerkRefused.includes("PERMISSION_DENIED")
        roles.join(",") == "Supplier"
    }
})

feature("the name, details and contact information of a shared customer or supplier are corrected by its role's editor, the rest by a contact administrator", {
    when() {
        const call = settle().call
        const party = (partyId, organizationName, roles) => {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyOrganization"})
            call("create#mantle.party.Organization", {partyId, organizationName})
            for (const roleTypeId of roles) call("create#mantle.party.PartyRole", {partyId, roleTypeId})
            return partyId
        }
        const customer = party("SPEC_PNT_SHARED", "Spec Pnt Shard Goods", ["Customer", "CustomerBillTo"])
        const both = party("SPEC_PNT_BOTH", "Spec Pnt Both Ways", ["Customer", "Supplier"])
        const partner = party("SPEC_PNT_PARTNER", "Spec Pnt Partners", ["Customer", "Partner"])
        const rename = (partyId, organizationName) =>
            settle().rejected(P + "update#PartyDetail", {partyId, organizationName, comments: "Name corrected"})
        const supplier = party("SPEC_PNT_SHSUP", "Spec Pnt Shared Supply", ["Supplier"])
        const {partyIdentificationId} = call("create#mantle.party.PartyIdentification", {
            partyId: customer,
            partyIdTypeEnumId: "PtidFein",
            idValue: "33-3333333"
        })
        const C = "mantle.party.ContactServices."
        // a phone, a web address and an address, then the email added, changed and removed, as the contact forms and REST send them
        const contacts = partyId => {
            const added = call(C + "store#PartyContactInfo", {
                partyId,
                emailAddress: "first." + partyId.toLowerCase() + "@example.com",
                emailContactMechPurposeId: "EmailPrimary",
                areaCode: "555",
                contactNumber: "010-0100",
                telecomContactMechPurposeId: "PhonePrimary",
                webAddress: "https://example.com/" + partyId,
                webContactMechPurposeId: "WebUrlPrimary",
                address1: "7 Shared Street",
                city: "Springfield",
                countryGeoId: "USA",
                postalContactMechPurposeId: "PostalPrimary"
            })
            const changed = call(C + "store#PartyContactInfo", {
                partyId,
                emailContactMechId: added.emailContactMechId,
                emailAddress: "second." + partyId.toLowerCase() + "@example.com",
                emailContactMechPurposeId: "EmailPrimary"
            })
            const kinds = () =>
                rows("mantle.party.contact.PartyContactMech", {partyId})
                    .filter(row => !row.thruDate || Number(row.thruDate) > Number(ec.user.nowTimestamp))
                    .map(row => row.contactMechPurposeId)
                    .sort()
                    .join(",")
            const before = kinds()
            call(C + "delete#PartyContactMech", {
                partyId,
                contactMechId: changed.emailContactMechId,
                contactMechPurposeId: "EmailPrimary"
            })
            return {before, after: kinds()}
        }
        login(buyer)
        const supplierContacts = contacts(supplier)
        login(sales)
        const out = {
            contacts: [contacts(customer), supplierContacts],
            idNumber: settle().rejected(P + "update#PartyIdentification", {
                partyId: customer,
                partyIdentificationId,
                idValue: "44-4444444"
            }),
            customer: rename(customer, "Spec Pnt Shared Goods"),
            both: rename(both, "Spec Pnt Both"),
            partner: rename(partner, "Spec Pnt Partner"),
            kind: settle().rejected(P + "convert#PartyToPerson", {partyId: customer})
        }
        // the trust level of an address is finance's or a contact administrator's, its other marks its editor's
        const {contactMechId} = rows("mantle.party.contact.PartyContactMech", {partyId: customer, contactMechPurposeId: "PostalPrimary"})[0]
        const mark = fields => settle().rejected(C + "update#ContactMechMutable", {contactMechId, ...fields})
        out.trust = [mark({validateMessage: "Suite missing"}), mark({trustLevelEnumId: "CmtlVerified"}), mark({trustLevelEnumId: null})]
        // the geos of an address the user reads, and none of another user's personal contact
        const geosOf = id => Array.from(settle().call(C + "get#PostalAddressGeoIdSet", {contactMechId: id}).geoIdSet)
        out.geos = [geosOf(contactMechId)]
        settle().call("update#mantle.party.Party", {partyId: customer, privateOwnerUserId: "EX_JOHN_DOE"})
        out.geos.push(geosOf(contactMechId))
        settle().call("update#mantle.party.Party", {partyId: customer, privateOwnerUserId: null})
        login(clerk)
        out.clerk = rename(customer, "Spec Pnt Clerk")
        login(directory)
        out.directory = rename(partner, "Spec Pnt Partner")
        out.trust.push(mark({trustLevelEnumId: "CmtlVerified"}))
        login("john.doe")
        const nameOf = partyId => rows("mantle.party.Organization", {partyId})[0].organizationName
        return Object.assign(out, {names: [customer, both, partner].map(nameOf)})
    },
    then({customer, both, partner, kind, clerk, directory, names, contacts, idNumber, trust, geos}) {
        geos[0].join() == "USA" && geos[1].length == 0
        !trust[0] && trust[1].includes("TRUST_PROTECTED") && trust[2].includes("TRUST_PROTECTED") && !trust[3]
        contacts.every(row => row.before == "EmailPrimary,PhonePrimary,PostalPrimary,WebUrlPrimary")
        contacts.every(row => row.after == "PhonePrimary,PostalPrimary,WebUrlPrimary")
        idNumber.includes("PERMISSION_DENIED")
        !customer && !directory
        both.includes("PERMISSION_DENIED") && partner.includes("PERMISSION_DENIED") && clerk.includes("PERMISSION_DENIED")
        kind.includes("PERMISSION_DENIED")
        names.join(",") == "Spec Pnt Shared Goods,Spec Pnt Both Ways,Spec Pnt Partner"
    }
})

feature("a new customer's duplicates are the organization's customers, never another organization's", {
    when() {
        const call = settle().call
        call("create#mantle.party.Party", {partyId: "SPEC_PNT_CUST", partyTypeEnumId: "PtyOrganization", ownerPartyId: f.org})
        call("create#mantle.party.Organization", {partyId: "SPEC_PNT_CUST", organizationName: "Spec Pnt Gadgets Inc"})
        call("create#mantle.party.PartyRole", {partyId: "SPEC_PNT_CUST", roleTypeId: "Customer"})
        const find = {organizationName: "pnt gadgets"}
        login(sales)
        const found = call(P + "find#CustomerDuplicates", find).duplicateRows
        login(otherSales)
        const otherFound = call(P + "find#CustomerDuplicates", find).duplicateRows
        login(clerk)
        const clerkRefused = settle().rejected(P + "find#CustomerDuplicates", find)
        login("john.doe")
        return {found, otherFound, clerkRefused}
    },
    then({found, otherFound, clerkRefused}) {
        found.map(r => r.partyId).join(",") == "SPEC_PNT_CUST"
        otherFound.length == 0
        clerkRefused.includes("PERMISSION_DENIED")
    }
})

feature("a role is added and removed by its kind's permission: employment's by HR, OrgInternal never by a person", {
    when() {
        const P2 = "mantle.party.PartyServices."
        const call = settle().call
        call("create#mantle.party.Party", {partyId: "SPEC_PNT_STAFF", partyTypeEnumId: "PtyPerson", ownerPartyId: f.org})
        call("create#mantle.party.PartyRole", {partyId: "SPEC_PNT_STAFF", roleTypeId: "Employee"})
        login(directory)
        const stripEmployee = settle().rejected(P2 + "remove#PartyRole", {partyId: "SPEC_PNT_STAFF", roleTypeId: "Employee"})
        const addEmployee = settle().rejected(P2 + "ensure#PartyRole", {partyId: PARTY, roleTypeId: "Employee"})
        const addInternal = settle().rejected(P2 + "ensure#PartyRole", {partyId: PARTY, roleTypeId: "OrgInternal"})
        const addTeam = settle().rejected(P2 + "ensure#PartyRole", {partyId: PARTY, roleTypeId: "OrgTeam"})
        const addUnknown = settle().rejected(P2 + "ensure#PartyRole", {partyId: PARTY, roleTypeId: "SysAdmin"})
        call(P2 + "ensure#PartyRole", {partyId: PARTY, roleTypeId: "Contact"})
        login(sales)
        call(P2 + "ensure#PartyRole", {partyId: PARTY, roleTypeId: "Customer"})
        login("john.doe")
        return {
            stripEmployee,
            addEmployee,
            addInternal,
            addTeam,
            addUnknown,
            roles: rows("mantle.party.PartyRole", {partyId: PARTY})
                .map(r => r.roleTypeId)
                .sort()
        }
    },
    then({stripEmployee, addEmployee, addInternal, addTeam, addUnknown, roles}) {
        stripEmployee.includes("PEOPLE_HR_EDIT") && addEmployee.includes("PEOPLE_HR_EDIT")
        addInternal.includes("ROLE_PROTECTED")
        addTeam.includes("ROLE_PROTECTED") && addUnknown.includes("ROLE_PROTECTED")
        roles.includes("Customer") && roles.includes("Contact") && !roles.includes("OrgInternal") && !roles.includes("Employee")
    }
})
