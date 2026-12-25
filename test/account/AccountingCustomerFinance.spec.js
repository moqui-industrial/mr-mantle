const helper = () => ec.resource.script("component://mr-mantle/test/ledger/AccountingReceivablesFixtures.js")
const native = (name, p) => helper().call("mantle.account.CustomerFinanceServices." + name, p)
let f, bankMethodId
spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        f = helper().fixtures("NATIVE_CUST")
        helper().draft(f)
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        login("john.doe")
    }
})
feature("a treasury writer stores a customer bank account while AR is refused the same valid write", {
    when() {
        const parameters = {
            organizationPartyId: f.org,
            customerPartyId: f.customer,
            bankName: "Customer bank",
            accountNumber: "123456789012",
            routingNumber: "111000025",
            typeEnumId: "BatChecking"
        }
        login(f.users.ar)
        const denied = helper().rejected("mantle.account.CustomerFinanceServices.store#CustomerBankAccount", parameters)
        // a person's own call: their sign-in is asked for, and what is refused for want of access is not
        const {as, asked} = ec.resource.script("component://mr-mantle/test/RecentAuthCalls.js")
        const S = "mantle.account.CustomerFinanceServices.store#CustomerBankAccount"
        const stale = as(f.users.treasury, 6, S, parameters)
        const byAr = as(f.users.ar, 6, S, parameters)
        const recent = as(f.users.treasury, 1, S, parameters)
        // a change ends the account and makes another, so it is of the row as it is now
        const now = ec.entity.find("mantle.account.method.PaymentMethod").condition({paymentMethodId: recent.paymentMethodId}).disableAuthz().one()
        const change = Object.assign({}, parameters, {paymentMethodId: recent.paymentMethodId, bankName: "Native Other Bank",
            lastUpdatedStamp: now.lastUpdatedStamp})
        const changes = [6, 1].map(minutes => as(f.users.treasury, minutes, S, change))
        login(f.users.treasury)
        const stored = native("store#CustomerBankAccount", parameters)
        bankMethodId = stored.paymentMethodId
        const detail = native("get#CustomerFinance", parameters)
        return {denied, stored, detail, stale: [asked(stale), stale.paymentMethodId], byAr: byAr.error, recent, changes: changes.map(asked),
            changed: changes[1].error}
    },
    then({denied, stored, detail, stale, byAr, recent, changes, changed}) {
        denied.includes("PERMISSION_DENIED")
        stale == [true, undefined]
        byAr.includes("PERMISSION_DENIED")
        recent.error == "" && !!recent.paymentMethodId
        changes == [true, false] && changed == ""
        !!stored.paymentMethodId
        detail.paymentMethods.some(row => row.paymentMethodId == bankMethodId && row.maskedAccountNumber == "•••• 9012")
        !JSON.stringify(detail).includes("123456789012")
    }
})
feature("financial readers receive no bank or tax details and cannot edit customer identifications", {
    when() {
        login(f.users.read)
        const detail = native("get#CustomerFinance", {organizationPartyId: f.org, customerPartyId: f.customer})
        const denied = helper().rejected("mantle.account.CustomerFinanceServices.store#CustomerIdentification", {
            organizationPartyId: f.org,
            customerPartyId: f.customer,
            partyIdTypeEnumId: "PtidDuns",
            idValue: "123456789"
        })
        return {detail, denied}
    },
    then({detail, denied}) {
        detail.paymentMethods.length == 0
        detail.taxRegistrations.length == 0
        detail.capabilities.canEditIdentifications == false
        denied.includes("PERMISSION_DENIED")
    }
})
feature("customer headers omit unrelated decrypted personal information", {
    when() {
        const customer = "NATIVE_CUST_PERSON"
        helper().call("create#mantle.party.Party", {partyId: customer, partyTypeEnumId: "PtyPerson"})
        helper().call("create#mantle.party.Person", {
            partyId: customer,
            firstName: "Customer",
            lastName: "Person",
            mothersMaidenName: "Private family value",
            birthDate: "1980-01-01",
            gender: "F"
        })
        helper().call("create#mantle.party.PartyRelationship", {
            fromPartyId: f.org,
            toPartyId: customer,
            relationshipTypeEnumId: "PrtCustomer",
            fromDate: 0
        })
        login(f.users.ar)
        const detail = native("get#CustomerFinance", {organizationPartyId: f.org, customerPartyId: customer})
        return {detail}
    },
    then({detail}) {
        detail.customer.firstName == "Customer"
        detail.customer.mothersMaidenName == null
        detail.customer.birthDate == null
        detail.customer.gender == null
        !JSON.stringify(detail).includes("Private family value")
    }
})
feature("authorized customer contacts include postal and telephone subtypes without private contact metadata", {
    when() {
        const postal = helper().call("mantle.party.ContactServices.create#PostalAddress", {
            partyId: f.customer,
            contactMechPurposeId: "PostalBilling",
            address1: "123 Finance Street",
            address2: "Suite 4",
            city: "Chicago",
            stateProvinceGeoId: "USA_IL",
            countryGeoId: "USA",
            postalCode: "60601",
            accessCode: "PRIVATE-ENTRY-CODE"
        })
        const phone = helper().call("mantle.party.ContactServices.create#TelecomNumber", {
            partyId: f.customer,
            contactMechPurposeId: "PhonePrimary",
            countryCode: "1",
            areaCode: "312",
            contactNumber: "5551234",
            extension: "42"
        })
        const email = helper().call("mantle.party.ContactServices.create#EmailAddress", {
            partyId: f.customer,
            contactMechPurposeId: "EmailBilling",
            emailAddress: "billing@native.example"
        })
        login(f.users.ar)
        const detail = native("get#CustomerFinance", {organizationPartyId: f.org, customerPartyId: f.customer})
        return {detail, postalId: postal.contactMechId, phoneId: phone.contactMechId, emailId: email.contactMechId}
    },
    then({detail, postalId, phoneId, emailId}) {
        const postal = detail.contacts.find(row => row.contactMechId == postalId)
        const phone = detail.contacts.find(row => row.contactMechId == phoneId)
        postal.address1 == "123 Finance Street"
        postal.address2 == "Suite 4"
        postal.city == "Chicago"
        postal.stateProvinceGeoId == "USA_IL"
        !!postal.stateProvinceGeoName
        postal.countryGeoId == "USA"
        postal.postalCode == "60601"
        !!postal.purposeDescription
        phone.countryCode == "1"
        phone.areaCode == "312"
        phone.contactNumber == "555-1234"
        phone.extension == "42"
        !!phone.purposeDescription
        detail.contacts.some(row => row.contactMechId == emailId && row.infoString == "billing@native.example")
        detail.sendTo == "billing@native.example"
        !JSON.stringify(detail.contacts).includes("PRIVATE-ENTRY-CODE")
        detail.contacts.every(row => row.verifyCode == null && row.comments == null && row.accessCode == null)
    }
})
// SEC-BOS-82: identifications are answered masked to their last four characters, a tax identification (PtidSsn, PtidFein,
// PtidFuid) never, and an edit without a new value keeps the stored one; a tax identification and a masked value are refused
feature("AR stores a customer identification and reads it masked; a tax identification is never answered nor written", {
    when() {
        const ssnRow = helper().call("create#mantle.party.PartyIdentification", {
            partyId: f.customer,
            partyIdTypeEnumId: "PtidSsn",
            idValue: "123-45-6789"
        })
        login(f.users.ar)
        const request = {organizationPartyId: f.org, customerPartyId: f.customer, partyIdTypeEnumId: "PtidDuns"}
        const stored = native("store#CustomerIdentification", Object.assign({idValue: "123456789", issuedBy: "D&B"}, request))
        const first = native("get#CustomerFinance", {organizationPartyId: f.org, customerPartyId: f.customer})
        const row = JSON.parse(JSON.stringify(first.identifications)).find(row => row.partyIdTypeEnumId == "PtidDuns")
        // the edit form sends no value: the stored one is kept; a change names the row (a party may have more than one of a type)
        const named = {partyIdentificationId: row.partyIdentificationId}
        native("store#CustomerIdentification", Object.assign({lastUpdatedStamp: row.lastUpdatedStamp, issuedBy: "Dun"}, named, request))
        const kept = helper().lib.one("mantle.party.PartyIdentification", named)
        const maskedBack = helper().rejected(
            "mantle.account.CustomerFinanceServices.store#CustomerIdentification",
            Object.assign({lastUpdatedStamp: kept.lastUpdatedStamp, idValue: row.valueText}, named, request)
        )
        // K2: a second identification of the type is another row; a change naming the tax row by its id is refused
        const second = native("store#CustomerIdentification", Object.assign({idValue: "987654321"}, request))
        const dunsCount = ec.entity
            .find("mantle.party.PartyIdentification")
            .condition({partyId: f.customer, partyIdTypeEnumId: "PtidDuns"})
            .disableAuthz()
            .count()
        const taxById = helper().rejected(
            "mantle.account.CustomerFinanceServices.store#CustomerIdentification",
            Object.assign({}, request, {partyIdentificationId: ssnRow.partyIdentificationId, lastUpdatedStamp: kept.lastUpdatedStamp, issuedBy: "X"})
        )
        const ssn = helper().rejected(
            "mantle.account.CustomerFinanceServices.store#CustomerIdentification",
            Object.assign({}, request, {partyIdTypeEnumId: "PtidSsn", idValue: "987-65-4321"})
        )
        const detail = native("get#CustomerFinance", {organizationPartyId: f.org, customerPartyId: f.customer})
        return {stored, row, kept, maskedBack, ssn, detail, second, dunsCount, taxById}
    },
    then({stored, row, kept, maskedBack, ssn, detail, second, dunsCount, taxById}) {
        stored.partyIdTypeEnumId == "PtidDuns"
        stored.partyIdentificationId == row.partyIdentificationId
        second.partyIdentificationId != row.partyIdentificationId
        dunsCount == 2
        taxById.includes("RECORD_UNAVAILABLE")
        stored.idValue == null
        row.valueText == "•••• 6789"
        row.idValue == null
        kept.idValue == "123456789"
        kept.issuedBy == "Dun"
        maskedBack.includes("IDENTIFICATION_VALUE_MASKED")
        ssn.includes("IDENTIFICATION_TYPE_RESTRICTED")
        !detail.identifications.some(row => row.partyIdTypeEnumId == "PtidSsn")
        !JSON.stringify(detail).includes("123456789")
        !JSON.stringify(detail).includes("123-45-6789")
    }
})
// SEC-BOS-82: Accounting's customer and supplier scope is a business relationship: an employee of the organization (with
// their payroll invoices) or of any other, an internal organization (rolled up into it) and a party related in another way
// are refused, and a former employee's payroll invoices make no supplier, while a pay run's third-party payee is one; a
// payroll bank account is refused to Accounting's bank writer (payroll changes it in People)
feature("an employee, an internal organization and a non-customer relationship are no customer or supplier of finance", {
    when() {
        const person = (partyId, thruDate) => {
            helper().call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
            helper().call("create#mantle.party.Person", {partyId, firstName: "Pay", lastName: partyId})
            helper().call("create#mantle.party.PartyRelationship", {
                partyRelationshipId: partyId + "_EMP",
                fromPartyId: partyId,
                toPartyId: f.org,
                relationshipTypeEnumId: "PrtEmployee",
                fromDate: 0,
                thruDate
            })
            const employment = helper().call("create#mantle.humanres.employment.Employment", {
                partyRelationshipId: partyId + "_EMP"
            })
            // net pay: a pay run's invoice of the employment
            helper().call("create#mantle.account.invoice.Invoice", {
                invoiceTypeEnumId: "InvoicePayroll",
                partyRelationshipId: employment.partyRelationshipId,
                fromPartyId: partyId,
                toPartyId: f.org,
                statusId: "InvoiceIncoming",
                invoiceDate: ec.user.nowTimestamp,
                currencyUomId: "USD"
            })
            helper().call("create#mantle.party.PartyIdentification", {
                partyId,
                partyIdTypeEnumId: "PtidPassport",
                idValue: "P1234567"
            })
            return partyId
        }
        const employee = person("NATIVE_CUST_EMPLOYEE", null)
        const former = person("NATIVE_CUST_FORMER", Number(ec.user.nowTimestamp) - 86400000)
        const internal = "NATIVE_CUST_INTERNAL"
        helper().call("create#mantle.party.Party", {partyId: internal, partyTypeEnumId: "PtyOrganization"})
        helper().call("create#mantle.party.Organization", {partyId: internal, organizationName: "Internal child"})
        helper().call("create#mantle.party.PartyRole", {partyId: internal, roleTypeId: "OrgInternal"})
        helper().call("create#mantle.party.PartyRelationship", {
            fromPartyId: internal,
            toPartyId: f.org,
            relationshipTypeEnumId: "PrtOrgRollup",
            fromDate: 0
        })
        const contact = "NATIVE_CUST_CONTACT"
        helper().call("create#mantle.party.Party", {partyId: contact, partyTypeEnumId: "PtyPerson"})
        helper().call("create#mantle.party.Person", {partyId: contact, firstName: "Only", lastName: "Contact"})
        helper().call("create#mantle.party.PartyRelationship", {
            fromPartyId: contact,
            toPartyId: f.org,
            relationshipTypeEnumId: "PrtContact",
            fromDate: 0
        })
        // employed by another organization, with an ordinary bill to this one
        const elsewhereEmployer = "NATIVE_CUST_EMPLOYER_B"
        helper().call("create#mantle.party.Party", {partyId: elsewhereEmployer, partyTypeEnumId: "PtyOrganization"})
        helper().call("create#mantle.party.PartyRole", {partyId: elsewhereEmployer, roleTypeId: "OrgInternal"})
        // a customer's contact person recorded as employed by their own, outside company (create#Person employerPartyId)
        const outsideCompany = "NATIVE_CUST_OUTSIDE_CO"
        helper().call("create#mantle.party.Party", {partyId: outsideCompany, partyTypeEnumId: "PtyOrganization"})
        const outsideContact = "NATIVE_CUST_OUTSIDE_PERSON"
        helper().call("create#mantle.party.Party", {partyId: outsideContact, partyTypeEnumId: "PtyPerson"})
        helper().call("create#mantle.party.Person", {partyId: outsideContact, firstName: "Buys", lastName: "Outside"})
        for (const [toPartyId, relationshipTypeEnumId] of [
            [outsideCompany, "PrtEmployee"],
            [f.org, "PrtCustomer"]
        ])
            helper().call("create#mantle.party.PartyRelationship", {
                fromPartyId: outsideContact,
                toPartyId,
                relationshipTypeEnumId,
                fromDate: 0
            })
        const elsewhere = "NATIVE_CUST_ELSEWHERE"
        helper().call("create#mantle.party.Party", {partyId: elsewhere, partyTypeEnumId: "PtyPerson"})
        helper().call("create#mantle.party.Person", {partyId: elsewhere, firstName: "Works", lastName: "Elsewhere"})
        helper().call("create#mantle.party.PartyRelationship", {
            fromPartyId: elsewhere,
            toPartyId: elsewhereEmployer,
            relationshipTypeEnumId: "PrtEmployee",
            fromDate: 0
        })
        const bill = (fromPartyId, invoiceTypeEnumId) =>
            helper().call("create#mantle.account.invoice.Invoice", {
                invoiceTypeEnumId,
                fromPartyId,
                toPartyId: f.org,
                statusId: "InvoiceIncoming",
                invoiceDate: ec.user.nowTimestamp,
                currencyUomId: "USD"
            })
        bill(elsewhere, "InvoiceSales")
        // a pay run's third-party payee (a benefit provider): its payroll invoice names no employment
        const provider = "NATIVE_CUST_BENEFITS"
        helper().call("create#mantle.party.Party", {partyId: provider, partyTypeEnumId: "PtyOrganization"})
        helper().call("create#mantle.party.Organization", {partyId: provider, organizationName: "Benefit provider"})
        bill(provider, "InvoicePayroll")
        // a payroll bank account on the customer (People's store#PayrollBankAccount writes these)
        const payrollMethodId = helper().call("mantle.account.PaymentMethodServices.create#BankAccount", {
            ownerPartyId: f.customer,
            purposeEnumId: "PmpPayroll",
            bankName: "Payroll bank",
            accountNumber: "777788889999",
            routingNumber: "111000025"
        }).paymentMethodId
        const payrollStamp = helper().lib.one("mantle.account.method.PaymentMethod", {
            paymentMethodId: payrollMethodId
        }).lastUpdatedStamp
        const customerOf = partyId =>
            helper().rejected("mantle.account.CustomerFinanceServices.get#CustomerFinance", {
                organizationPartyId: f.org,
                customerPartyId: partyId
            })
        const supplierOf = partyId =>
            helper().rejected("mantle.party.SupplierServices.get#SupplierFinance", {
                organizationPartyId: f.org,
                supplierPartyId: partyId
            })
        login(f.users.ar)
        const customer = {
            employee: customerOf(employee),
            internal: customerOf(internal),
            contact: customerOf(contact),
            outsideContact: customerOf(outsideContact)
        }
        const identification = helper().rejected("mantle.account.CustomerFinanceServices.store#CustomerIdentification", {
            organizationPartyId: f.org,
            customerPartyId: employee,
            partyIdTypeEnumId: "PtidPassport",
            idValue: "P7654321"
        })
        login(f.users.ap)
        const supplier = {
            employee: supplierOf(employee),
            former: supplierOf(former),
            internal: supplierOf(internal),
            elsewhere: supplierOf(elsewhere),
            provider: supplierOf(provider)
        }
        login(f.users.treasury)
        const bank = helper().rejected("mantle.account.CustomerFinanceServices.store#CustomerBankAccount", {
            organizationPartyId: f.org,
            customerPartyId: employee,
            side: "supplier",
            bankName: "Payroll bank",
            accountNumber: "222233334444",
            routingNumber: "111000025",
            typeEnumId: "BatChecking"
        })
        const payrollBank = helper().rejected("mantle.account.CustomerFinanceServices.store#CustomerBankAccount", {
            organizationPartyId: f.org,
            customerPartyId: f.customer,
            paymentMethodId: payrollMethodId,
            lastUpdatedStamp: payrollStamp,
            bankName: "Changed by treasury"
        })
        return {customer, identification, supplier, bank, payrollBank}
    },
    then({customer, identification, supplier, bank, payrollBank}) {
        customer.employee.includes("EMPLOYEE_EXCLUDED")
        customer.internal.includes("INTERCOMPANY_EXCLUDED")
        customer.contact.includes("CUSTOMER_SCOPE_INVALID")
        customer.outsideContact == ""
        identification.includes("EMPLOYEE_EXCLUDED")
        supplier.employee.includes("EMPLOYEE_EXCLUDED")
        supplier.former.includes("SUPPLIER_SCOPE_INVALID")
        supplier.internal.includes("INTERCOMPANY_EXCLUDED")
        supplier.elsewhere.includes("EMPLOYEE_EXCLUDED")
        supplier.provider == ""
        payrollBank.includes("PAYMENT_METHOD_UNAVAILABLE")
        bank.includes("EMPLOYEE_EXCLUDED")
    }
})
feature("customer finance rejects another organization and another customer's bank method", {
    when() {
        login(f.users.treasury)
        const foreign = helper().rejected("mantle.account.CustomerFinanceServices.get#CustomerFinance", {
            organizationPartyId: "ORG_ZIZI_CORP",
            customerPartyId: f.customer
        })
        const wrong = helper().rejected("mantle.account.CustomerFinanceServices.store#CustomerBankAccount", {
            organizationPartyId: f.org,
            customerPartyId: f.customer,
            paymentMethodId: "UNKNOWN_METHOD",
            bankName: "Wrong owner"
        })
        return {foreign, wrong}
    },
    then({foreign, wrong}) {
        foreign.includes("ORGANIZATION_DENIED")
        wrong.includes("PAYMENT_METHOD_UNAVAILABLE")
    }
})
feature("tax users maintain dated customer registrations and AR cannot submit the same valid registration", {
    when() {
        const parameters = {
            organizationPartyId: f.org,
            customerPartyId: f.customer,
            taxAuthorityId: "UsaIrs",
            fromDate: 0,
            partyTaxId: "12-3456789",
            isExempt: "N",
            isNexus: "Y"
        }
        login(f.users.ar)
        const refused = helper().rejected("mantle.account.CustomerFinanceServices.store#CustomerTaxRegistration", parameters)
        login(f.users.tax)
        const created = native("store#CustomerTaxRegistration", parameters)
        const detail = native("get#CustomerFinance", {organizationPartyId: f.org, customerPartyId: f.customer})
        const row = detail.taxRegistrations.find(item => item.taxAuthorityPartyId === created.taxAuthorityPartyId)
        const change = {
            organizationPartyId: f.org, customerPartyId: f.customer, taxAuthorityId: "UsaIrs",
            taxAuthorityPartyId: row.taxAuthorityPartyId, lastUpdatedStamp: row.lastUpdatedStamp,
            thruDate: 100000
        }
        const changed = native("store#CustomerTaxRegistration", change)
        const service = "mantle.account.CustomerFinanceServices.store#CustomerTaxRegistration"
        const stale = helper().rejected(service, change)
        const unknown = helper().rejected(service, {...change, taxAuthorityPartyId: "OTHER_REGISTRATION"})
        const number = taxAuthorityPartyId =>
            ec.entity.find("mantle.other.tax.TaxAuthorityParty").condition({taxAuthorityPartyId}).disableAuthz().one()
        // the form sends back what it was shown
        const shown = number(created.taxAuthorityPartyId)
        native("store#CustomerTaxRegistration", {
            ...change, lastUpdatedStamp: shown.lastUpdatedStamp, partyTaxId: row.partyTaxId, isExempt: "Y"
        })
        const kept = number(created.taxAuthorityPartyId)
        const maskedText = helper().rejected(service, {...change, lastUpdatedStamp: kept.lastUpdatedStamp, partyTaxId: "•••• 1111"})
        const whole = {organizationPartyId: f.org, taxAuthorityPartyId: created.taxAuthorityPartyId}
        const asked = helper().call("mantle.other.TaxServices.get#TaxRegistrationNumber", whole)
        login(f.users.ar)
        const askedByAr = helper().rejected("mantle.other.TaxServices.get#TaxRegistrationNumber", whole)
        login(f.users.tax)
        const next = native("store#CustomerTaxRegistration", {...parameters, fromDate: 100000})
        const overlap = helper().rejected(service, {...parameters, fromDate: 50000})
        const after = native("get#CustomerFinance", {organizationPartyId: f.org, customerPartyId: f.customer})
        // one that could not be decrypted stays as stored through a change of the rest
        login("john.doe")
        const keys = ec.resource.script("component://mr-mantle/test/LostKeys.js")
        const by = ["TAX_AUTHORITY_PARTY", "PARTY_TAX_ID", "TAX_AUTHORITY_PARTY_ID", created.taxAuthorityPartyId]
        const lostNumber = keys.lose(...by)
        login(f.users.tax)
        const lostRow = native("get#CustomerFinance", {organizationPartyId: f.org, customerPartyId: f.customer}).taxRegistrations.find(
            found => found.taxAuthorityPartyId === created.taxAuthorityPartyId
        )
        native("store#CustomerTaxRegistration", {
            ...change, lastUpdatedStamp: kept.lastUpdatedStamp, partyTaxId: lostRow.partyTaxId, isExempt: "N"
        })
        login("john.doe")
        const lost = [lostRow.partyTaxId, keys.stored(...by) === lostNumber, number(created.taxAuthorityPartyId).isExempt]
        return {refused, created, changed, stale, unknown, next, overlap, detail: after, row, kept, maskedText, asked, askedByAr, lost}
    },
    then({refused, created, changed, stale, unknown, next, overlap, detail, row, kept, maskedText, asked, askedByAr, lost}) {
        refused.includes("PERMISSION_DENIED")
        !!created.taxAuthorityPartyId
        changed.taxAuthorityPartyId == created.taxAuthorityPartyId
        next.taxAuthorityPartyId != created.taxAuthorityPartyId
        stale.includes("STALE_REVISION")
        unknown.includes("STALE_REVISION")
        overlap.includes("DATED_OVERLAP")
        detail.taxRegistrations.filter(row => row.taxAuthorityId == "UsaIrs" && row.partyTaxId == "•••• 6789").length == 2
        !JSON.stringify(detail).includes("12-3456789")
        row.partyTaxId == "•••• 6789"
        kept.partyTaxId == "12-3456789" && kept.isExempt == "Y"
        maskedText.includes("TAX_ID_MASKED")
        // the whole number, one registration at a time, for who keeps tax statements
        asked.partyTaxId == "12-3456789"
        askedByAr.includes("PERMISSION_DENIED")
        lost == ["•••• not readable", true, "N"]
    }
})
// The number is answered only of a party that the organization deals with, on the side asked for. Does not prove: that each relationship
// of a side opens it (check#CustomerScope's own, in the features above).
feature("a tax user is refused the whole number of a stranger, of an employee and of another internal organization", {
    when() {
        const parties = {stranger: "TAX_NUMBER_STRANGER", employee: "TAX_NUMBER_EMPLOYEE", internal: "TAX_NUMBER_INTERNAL"}
        const asked = {}
        for (const [kind, partyId] of Object.entries(parties)) {
            helper().call("create#mantle.party.Party", {partyId, partyTypeEnumId: kind === "internal" ? "PtyOrganization" : "PtyPerson"})
            asked[kind] = {
                organizationPartyId: f.org,
                taxAuthorityPartyId: helper().call("create#mantle.other.tax.TaxAuthorityParty", {
                    partyId, taxAuthorityId: "UsaIrs", fromDate: 0, partyTaxId: "98-7654321"
                }).taxAuthorityPartyId
            }
        }
        helper().call("create#mantle.party.PartyRole", {partyId: parties.internal, roleTypeId: "OrgInternal"})
        helper().call("create#mantle.party.PartyRelationship", {
            fromPartyId: parties.employee, toPartyId: f.org, relationshipTypeEnumId: "PrtEmployee", fromDate: 0
        })
        // each would be a customer of the organization but for what it is
        for (const partyId of [parties.employee, parties.internal])
            helper().call("create#mantle.party.PartyRelationship", {
                fromPartyId: partyId, toPartyId: f.org, relationshipTypeEnumId: "PrtCustomer", fromDate: 0
            })
        login(f.users.tax)
        const answers = kind => ["customer", "supplier"].map(side =>
            helper().rejected("mantle.other.TaxServices.get#TaxRegistrationNumber", {...asked[kind], side}))
        return {stranger: answers("stranger"), employee: answers("employee"), internal: answers("internal")}
    },
    then({stranger, employee, internal}) {
        stranger[0].includes("CUSTOMER_SCOPE_INVALID") && stranger[1].includes("SUPPLIER_SCOPE_INVALID")
        employee.every(text => text.includes("EMPLOYEE_EXCLUDED"))
        internal.every(text => text.includes("INTERCOMPANY_EXCLUDED"))
    }
})
feature("customer aging by due date and the latest received payment are by currency", {
    when() {
        const invoice = (name, p) => helper().call("mantle.account.InvoiceServices." + name, p)
        for (const [days, amount] of [
            [-5, "10"],
            [15, "20"],
            [45, "30"],
            [75, "40"],
            [100, "50"]
        ]) {
            const record = helper().draft(f, amount)
            const saved = invoice("store#InvoiceDraft", {
                invoiceId: record.invoiceId,
                lastUpdatedStamp: record.lastUpdatedStamp,
                dueDate: helper().lib.entityLib.daysAgo(days, f.org)
            })
            invoice("change#InvoiceState", {
                invoiceId: record.invoiceId,
                action: "finalize",
                lastUpdatedStamp: saved.lastUpdatedStamp
            })
        }
        for (const [id, statusId, days, amount, currency] of [
            ["OLD", "PmntConfirmed", 2, "6", "USD"],
            ["RECEIVED", "PmntDelivered", 1, "7", "USD"],
            ["DRAFT", "PmntProposed", 0, "999", "USD"],
            ["FUTURE", "PmntConfirmed", -5, "888", "USD"],
            ["EURO", "PmntDelivered", 1, "3", "EUR"]
        ])
            helper().call("create#mantle.account.payment.Payment", {
                paymentId: "NATIVE_CUST_" + id,
                fromPartyId: f.customer,
                toPartyId: f.org,
                statusId,
                paymentTypeEnumId: "PtInvoicePayment",
                amount,
                amountUomId: currency,
                effectiveDate: Number(ec.user.nowTimestamp) - days * 86400000
            })
        login(f.users.ar)
        return {detail: native("get#CustomerFinance", {organizationPartyId: f.org, customerPartyId: f.customer})}
    },
    then({detail}) {
        const usd = detail.summaryRows.find(row => row.currencyUomId == "USD")
        const eur = detail.summaryRows.find(row => row.currencyUomId == "EUR")
        usd.current.eq(10)
        usd.days1To30.eq(20)
        usd.days31To60.eq(30)
        usd.days61To90.eq(40)
        usd.over90.eq(50)
        usd.openReceivable.eq(150)
        usd.overdue.eq(140)
        usd.lastPaymentAmount.eq(7)
        usd.lastPaymentDate != null
        eur.openReceivable.isZero()
        eur.lastPaymentAmount.eq(3)
    }
})
