// A party's notes, the removal of its roles and the duplicates of a new customer (mr-marble's MR Upgrade, round 2,
// plan/MR-Upgrade.md §11 Returns and parties; PartyNotes.js): a note is written by anyone who reads the party and changed or
// removed by its author or a RECORD_NOTE_ADMIN holder; another organization's party is refused; a role is removed by the
// holder of its kind's permission and an internal organization's role is protected; find#CustomerDuplicates finds the
// organization's customers and leaves another organization's out. Spec-local organizations and users.
// Run: ./moq test mr-mantle --spec PartyNotes
const settle = () => ec.resource.script("component://mr-mantle/test/account/AccountingSettlementFixtures.js")
const P = "mantle.party.PartyServices."
let f, other, clerk, colleague, noteAdmin, sales, otherSales, directory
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
        const {noteDate} = settle().call(P + "create#PartyNote", {partyId: PARTY, noteText: " Called them "})
        out.empty = settle().rejected(P + "create#PartyNote", {partyId: PARTY, noteText: " "})
        login(otherSales)
        out.otherOrg = settle().rejected(P + "create#PartyNote", {partyId: PARTY, noteText: "Not ours"})
        login(colleague)
        out.colleague = settle().rejected(P + "update#PartyNote", {partyId: PARTY, noteDate, noteText: "Changed"})
        out.colleagueDelete = settle().rejected(P + "delete#PartyNote", {partyId: PARTY, noteDate})
        login(noteAdmin)
        settle().call(P + "update#PartyNote", {partyId: PARTY, noteDate, noteText: "Corrected"})
        out.changed = rows("mantle.party.PartyNote", {partyId: PARTY})
        login(clerk)
        settle().call(P + "delete#PartyNote", {partyId: PARTY, noteDate})
        out.after = rows("mantle.party.PartyNote", {partyId: PARTY})
        return out
    },
    then({empty, otherOrg, colleague, colleagueDelete, changed, after}) {
        empty.includes("NOTE_REQUIRED")
        otherOrg.includes("PARTY_UNAVAILABLE")
        colleague.includes("NOTE_UNAVAILABLE") && colleagueDelete.includes("NOTE_UNAVAILABLE")
        changed.length == 1 && changed[0].noteText == "Corrected" && changed[0].userId == clerk
        after.length == 0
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
