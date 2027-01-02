// The restricted numbers of the model that no one searches by (docs/security/Data-Classes.md): a tax registration's number, an
// employee's tax account numbers and an address's door or gate code are ciphertext in the row and in the audit log, and the door
// code is left out of every read of an address but a delivery's (mr-boss WarehouseShipping has that one). What a tax registration's
// number is answered as is in AccountingCustomerFinance and AccountingTax. A card's numbers, an account's code and PIN and a
// person's maiden name are in none of the REST answers it asks for, and an account's code in no text made of its name.
// Does not prove: that a service this spec does not call leaves the door code, or one of the others, out.
// Run: ./moq test mr-mantle --spec RestrictedNumbers
const contacts = "mantle.party.ContactServices."
const CODE = "GATE-4417"
const PARTY = "SPEC_RSTR_PERSON"
// as long as the field takes in the clear: what is stored of it is longer
const ACCOUNTS = "ACCT-5550002 ".repeat(19).trim()
const address = contactMechId => ec.entity.find("mantle.party.contact.PostalAddress").condition({contactMechId}).one()
const cell = sql => String(ec.entity.runSqlStatement("transactional", sql, 1).records[0][0])
const audits = (changedEntityName, changedFieldName, pkPrimaryValue) =>
    Array.from(
        ec.entity.find("moqui.entity.EntityAuditLog").condition({changedEntityName, changedFieldName, pkPrimaryValue}).list()
    )
const sealed = (text, plain) => text.startsWith("v2:") && !text.includes(plain)
let contactMechId

spec({
    stepwise: true,
    setupSpec() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
        call("create#mantle.party.Party", {partyId: PARTY, partyTypeEnumId: "PtyPerson"})
        call("create#mantle.party.Person", {partyId: PARTY, firstName: "Rena", lastName: "Stricted"})
        contactMechId = call(contacts + "create#PostalAddress", {
            partyId: PARTY,
            contactMechPurposeId: "PostalPrimary",
            address1: "1 Gate Rd",
            city: "Orem",
            stateProvinceGeoId: "USA_UT",
            countryGeoId: "USA",
            postalCode: "84057",
            accessCode: CODE
        }).contactMechId
    },
    setup() {
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
    }
})

feature("a tax registration's number, tax account numbers and a door code are ciphertext in the row and in the audit log", {
    when() {
        const taxAuthorityPartyId = call("create#mantle.other.tax.TaxAuthorityParty", {
            partyId: PARTY,
            taxAuthorityId: "UsaIrs",
            fromDate: 0,
            partyTaxId: "98-7654321"
        }).taxAuthorityPartyId
        call("update#mantle.other.tax.TaxAuthorityParty", {taxAuthorityPartyId, partyTaxId: "98-1112222"})
        call("create#mantle.humanres.employment.Employee", {partyId: PARTY, taxAccountNumbers: "ACCT-5550001"})
        call("update#mantle.humanres.employment.Employee", {partyId: PARTY, taxAccountNumbers: ACCOUNTS})
        const other = call("create#mantle.party.contact.ContactMech", {contactMechTypeEnumId: "CmtPostalAddress"}).contactMechId
        call("create#mantle.party.contact.PostalAddress", {contactMechId: other, address1: "2 Gate Rd", accessCode: CODE})
        call("update#mantle.party.contact.PostalAddress", {contactMechId: other, accessCode: "GATE-9001"})
        return {
            taxId: cell(`SELECT PARTY_TAX_ID FROM TAX_AUTHORITY_PARTY WHERE TAX_AUTHORITY_PARTY_ID = '${taxAuthorityPartyId}'`),
            accounts: cell(`SELECT TAX_ACCOUNT_NUMBERS FROM EMPLOYEE WHERE PARTY_ID = '${PARTY}'`),
            code: cell(`SELECT ACCESS_CODE FROM POSTAL_ADDRESS WHERE CONTACT_MECH_ID = '${contactMechId}'`),
            read: [
                ec.entity.find("mantle.other.tax.TaxAuthorityParty").condition({taxAuthorityPartyId}).one().partyTaxId,
                address(contactMechId).accessCode,
                ec.entity.find("mantle.humanres.employment.Employee").condition({partyId: PARTY}).one().taxAccountNumbers
            ],
            audits: {
                taxId: audits("mantle.other.tax.TaxAuthorityParty", "partyTaxId", taxAuthorityPartyId),
                accounts: audits("mantle.humanres.employment.Employee", "taxAccountNumbers", PARTY),
                code: audits("mantle.party.contact.PostalAddress", "accessCode", other)
            }
        }
    },
    then({taxId, accounts, code, read, audits}) {
        sealed(taxId, "98-1112222")
        sealed(accounts, "ACCT-5550002")
        // longer than a text-medium column of the databases that hold it to 255 characters (PostgreSQL does not)
        accounts.length > 255
        ec.entity.getEntityDefinition("mantle.humanres.employment.Employee").getFieldInfo("taxAccountNumbers").type == "text-long"
        sealed(code, CODE)
        read == ["98-1112222", CODE, ACCOUNTS]
        // a create of a registration is audited too
        audits.taxId.length == 2
        audits.accounts.length == 1
        audits.code.length == 1
        Object.values(audits)
            .flat()
            .flatMap(row => [row.oldValueText, row.newValueText])
            .filter(Boolean)
            // the whole number: a piece as short as "98-" is in a ciphertext by chance
            .every(text => sealed(String(text), "98-7654321") && !/98-1112222|ACCT-|GATE-/.test(text))
    }
})

// A door code belongs to a place, and whoever changes the address is not shown it: it stays with the place, and goes when the
// address becomes another one.
feature(
    "a door code stays with the same place, goes with another street, unit, city, postal code or country, and is replaced or cleared unseen",
    {
        when() {
            const before = contactMechId
            const save = values => {
                contactMechId = call(contacts + "update#PartyPostalAddress", {
                    partyId: PARTY,
                    contactMechPurposeId: "PostalPrimary",
                    contactMechId,
                    ...values
                }).contactMechId
                return address(contactMechId).accessCode
            }
            const same = [save({address1: "1 Gate Rd", accessCode: ""}), contactMechId == before]
            // each from the place it names first to the other
            const place = {address1: "1 23rd Street", address2: "Apt 4", city: "Orem", postalCode: "84057"}
            const changed = (from, to) => {
                save({...place, ...from, accessCode: CODE})
                return save({...place, ...from, ...to})
            }
            const kept = [
                changed({}, {address1: "1  23RD ST.", city: "OREM", postalCode: "84057-1234"}),
                changed({}, {address2: "", unitNumber: "Apartment #4"}),
                changed({unitNumber: null, address1: "9 O'Brien Avenue N.W."}, {address1: "9 OBrien Ave NW"})
            ]
            const moves = [
                [{}, {address1: "12 3rd St"}],
                [{}, {address1: "123rd St"}],
                [{}, {address1: "1 23rd Ave"}],
                [{}, {address2: "Apt 5"}],
                [{}, {address2: null}],
                [{address1: "5 E Street"}, {address1: "5 East Street"}],
                [{}, {city: "Provo"}],
                [{}, {postalCode: "84604"}],
                [{countryGeoId: "CAN", stateProvinceGeoId: null, postalCode: "K1A 0B1"}, {postalCode: "K1A 0B2"}],
                [{countryGeoId: "CAN", stateProvinceGeoId: null}, {countryGeoId: "MEX"}]
            ].map(([from, to]) => changed({countryGeoId: "USA", stateProvinceGeoId: "USA_UT", ...from}, to))
            const replaced = save({accessCode: "NEW-1"})
            const cleared = save({clearAccessCode: true})
            save({
                address1: "3 Gate Rd",
                address2: null,
                unitNumber: null,
                city: "Orem",
                postalCode: "84057",
                stateProvinceGeoId: "USA_UT",
                countryGeoId: "USA",
                accessCode: CODE
            })
            return {same, kept, moves, replaced, cleared}
        },
        then({same, kept, moves, replaced, cleared}) {
            same == [CODE, true]
            kept == [CODE, CODE, CODE]
            moves == [null, null, null, null, null, null, null, null, null, null]
            replaced == "NEW-1"
            cleared == null
        }
    }
)

// A change of an address and a merge answer the same whatever code is given, so the answer says nothing of the stored one.
feature("a right guess of a door code is answered as a wrong one, by the change of an address and by a merge", {
    when() {
        const person = (partyId, accessCode) => {
            call("create#mantle.party.Party", {partyId, partyTypeEnumId: "PtyPerson"})
            call("create#mantle.party.Person", {partyId, firstName: "Gus", lastName: "Guess"})
            return call(contacts + "create#PostalAddress", {
                partyId,
                contactMechPurposeId: "PostalPrimary",
                toName: "Gus Guess",
                address1: "8 Gate Rd",
                city: "Orem",
                postalCode: "84057",
                accessCode
            }).contactMechId
        }
        const current = partyId =>
            Array.from(
                ec.entity
                    .find("mantle.party.contact.PartyContactMech")
                    .condition({partyId})
                    .conditionDate("fromDate", "thruDate", null)
                    .list()
            )
        const tried = ["GATE-RIGHT", "GATE-WRONG"].map((guess, index) => {
            const [partyId, other] = ["SPEC_GUESS_" + index, "SPEC_GUESS_OF_" + index]
            const made = person(partyId, "GATE-RIGHT")
            const answered = call(contacts + "update#PartyPostalAddress", {
                partyId,
                contactMechId: made,
                contactMechPurposeId: "PostalPrimary",
                accessCode: guess
            }).contactMechId
            person(other, "GATE-RIGHT")
            call("mantle.party.DuplicateServices.merge#Parties", {toPartyId: partyId, fromPartyId: other})
            return {another: answered != made, addresses: current(partyId).length}
        })
        return {tried}
    },
    then({tried}) {
        tried[0] == {another: true, addresses: 2}
        tried[1] == tried[0]
    }
})

feature("a read of an address leaves its door code out, from a service, service REST and a list of the same address", {
    when() {
        const facilityId = call("create#mantle.facility.Facility", {facilityName: "Gate yard", ownerPartyId: PARTY}).facilityId
        call("create#mantle.facility.FacilityContactMech", {
            facilityId,
            contactMechId,
            contactMechPurposeId: "PostalPrimary",
            fromDate: 0
        })
        const info = call(contacts + "get#PartyContactInfo", {partyId: PARTY, postalContactMechPurposeId: "PostalPrimary"})
        const list = call(contacts + "get#PartyContactInfoList", {partyId: PARTY, postalContactMechPurposeId: "PostalPrimary"})
        const facility = call("mantle.facility.ContactServices.get#FacilityContactInfo", {
            facilityId,
            postalContactMechPurposeId: "PostalPrimary"
        })
        // a facility's address, by the same rule
        const edit = values => {
            call("mantle.facility.FacilityServices.update#Facility", {facilityId, address1: "3 Gate Rd", ...values})
            const link = ec.entity
                .find("mantle.facility.FacilityContactMech")
                .condition({facilityId})
                .conditionDate("fromDate", "thruDate", null)
                .one()
            return address(link.contactMechId).accessCode
        }
        const facilityCodes = [
            edit({address1: "3 Gate Road"}),
            edit({address1: "9 Yard Ln"}),
            edit({address1: "9 Yard Ln", accessCode: "YARD-1"}),
            // the code alone
            edit({address1: null, clearAccessCode: true})
        ]
        const isSet = call("mantle.facility.FacilityServices.get#Facility", {facilityId}).accessCodeIsSet
        // a code that could not be decrypted: the address is changed without it, with a message
        const lose = id =>
            ec.resource.script("component://mr-mantle/test/LostKeys.js").lose("POSTAL_ADDRESS", "ACCESS_CODE", "CONTACT_MECH_ID", id)
        const told = change => {
            ec.message.clearAll()
            const code = change()
            const text = ec.message.getMessagesString()
            ec.message.clearAll()
            return [code ?? null, text.includes("could not be read")]
        }
        edit({address1: "9 Yard Ln", accessCode: "YARD-2"})
        lose(ec.entity.find("mantle.facility.FacilityContactMech").condition({facilityId}).conditionDate("fromDate", "thruDate", null).one().contactMechId)
        const spare = "SPEC_LOST_CODE"
        call("create#mantle.party.Party", {partyId: spare, partyTypeEnumId: "PtyPerson"})
        const spareAddress = {partyId: spare, contactMechPurposeId: "PostalPrimary", address1: "5 Lost Rd", city: "Orem", postalCode: "84057"}
        const spareId = call(contacts + "create#PostalAddress", {...spareAddress, accessCode: "LOST-1"}).contactMechId
        lose(spareId)
        const lost = [
            told(() => edit({address1: "9 Yard Ln", directions: "Left"})),
            told(() =>
                address(call(contacts + "update#PartyPostalAddress", {...spareAddress, contactMechId: spareId, toName: "Lou"}).contactMechId)
                    .accessCode
            )
        ]
        const duplicates = call("mantle.party.DuplicateServices.find#PostalAddresses", {toPartyId: PARTY, address1: "3 Gate Rd"})
        const rest = path =>
            screenTest("rest").render(
                "s1/mantle/parties/" + PARTY + "/contactMechs/" + path,
                {postalContactMechPurposeId: "PostalPrimary"},
                "get"
            ).output
        return {
            read: [
                info.postalAddress,
                list.postalAddressList[0].postalAddress,
                facility.postalAddress,
                duplicates.postalAddressList[0]
            ].map(row => [row.address1, row.accessCode ?? null]),
            rest: [rest("info"), rest("infoList"), rest("postalAddresses")],
            stored: address(contactMechId).accessCode,
            facilityCodes,
            isSet,
            lost
        }
    },
    then({read, rest, stored, facilityCodes, isSet, lost}) {
        lost == [
            [null, true],
            [null, true]
        ]
        isSet === false
        facilityCodes == [CODE, null, "YARD-1", null]
        read == Array(4).fill(["3 Gate Rd", null])
        rest.every(output => output.includes("3 Gate Rd") && !output.includes(CODE))
        stored == CODE
    }
})

// An administrator, someone granted the REST resource and nothing about payments, and the owner's own user: none of them is
// answered one (Data-Classes.md, "Nobody"), and the card shows by its last digits.
feature("no REST answer has a card's number or security code, an account's code or PIN, or a person's maiden name", {
    when() {
        const vendorPartyId = "ORG_ZIZI_RETAIL"
        const make = (name, fields) => call("create#" + name, fields)
        const values = {
            number: "4111111111111111",
            securityCode: "CVV-7731",
            maiden: "Maidenhead-7731",
            code: "GIFT-7731",
            pin: "PIN-7731"
        }
        call("update#mantle.party.Person", {partyId: PARTY, mothersMaidenName: values.maiden})
        const paymentMethodId = make("mantle.account.method.PaymentMethod", {
            paymentMethodTypeEnumId: "PmtCreditCard",
            ownerPartyId: PARTY,
            postalContactMechId: contactMechId
        }).paymentMethodId
        make("mantle.account.method.CreditCard", {
            paymentMethodId,
            creditCardTypeEnumId: "CctVisa",
            cardNumber: values.number,
            cardSecurityCode: values.securityCode,
            expireDate: "12/2099"
        })
        const finAccountId = make("mantle.account.financial.FinancialAccount", {
            finAccountTypeId: "GiftCard",
            statusId: "FaActive",
            finAccountName: "Gift",
            ownerPartyId: PARTY,
            organizationPartyId: vendorPartyId,
            currencyUomId: "USD",
            finAccountCode: values.code,
            finAccountPin: values.pin
        }).finAccountId
        const orderId = make("mantle.order.OrderHeader", {
            statusId: "OrderPlaced",
            currencyUomId: "USD",
            placedDate: ec.user.nowTimestamp
        }).orderId
        make("mantle.order.OrderPart", {
            orderId,
            orderPartSeqId: "01",
            statusId: "OrderPlaced",
            customerPartyId: PARTY,
            vendorPartyId
        })
        make("mantle.order.OrderPartParty", {orderId, orderPartSeqId: "01", partyId: PARTY, roleTypeId: "CustomerBillTo"})
        const payment = {
            paymentTypeEnumId: "PtInvoicePayment",
            statusId: "PmntPromised",
            fromPartyId: PARTY,
            toPartyId: vendorPartyId,
            amount: 5,
            amountUomId: "USD",
            effectiveDate: ec.user.nowTimestamp
        }
        make("mantle.account.payment.Payment", {
            ...payment,
            orderId,
            orderPartSeqId: "01",
            paymentMethodId,
            paymentInstrumentEnumId: "PiCreditCard"
        })
        const invoiceId = make("mantle.account.invoice.Invoice", {
            invoiceTypeEnumId: "InvoiceSales",
            statusId: "InvoiceInProcess",
            fromPartyId: vendorPartyId,
            toPartyId: PARTY,
            invoiceDate: ec.user.nowTimestamp,
            currencyUomId: "USD"
        }).invoiceId
        const shipmentId = make("mantle.shipment.Shipment", {
            shipmentTypeEnumId: "ShpTpSales",
            statusId: "ShipScheduled",
            fromPartyId: vendorPartyId,
            toPartyId: PARTY
        }).shipmentId
        make("mantle.shipment.ShipmentRouteSegment", {
            shipmentId,
            shipmentRouteSegmentSeqId: "01",
            destPostalContactMechId: contactMechId
        })

        // the text a payment by the account leaves with its authorization and capture
        const accounts = "mantle.account.FinancialAccountServices."
        call(accounts + "deposit#FinancialAccount", {finAccountId, amount: 50})
        const paymentId = make("mantle.account.payment.Payment", {
            ...payment,
            finAccountId,
            paymentInstrumentEnumId: "PiFinancialAccount"
        }).paymentId
        for (const verb of ["authorize", "capture"])
            call(accounts + verb + "#FinancialAccountPayment", {paymentId, paymentGatewayConfigId: "FinancialAccountLocal"})
        const reasons = Array.from(
            ec.entity.find("mantle.account.method.PaymentGatewayResponse").condition({paymentId}).list()
        ).map(row => row.reasonMessage)

        const userGroupId = "SPEC_RSTR_REST"
        make("moqui.security.UserGroup", {userGroupId, description: "The Mantle REST API alone"})
        make("moqui.security.ArtifactAuthz", {
            artifactAuthzId: userGroupId,
            userGroupId,
            artifactGroupId: "MANTLE_API",
            authzTypeEnumId: "AUTHZT_ALWAYS",
            authzActionEnumId: "AUTHZA_ALL"
        })
        make("mantle.party.Party", {partyId: "SPEC_RSTR_CLERK", partyTypeEnumId: "PtyPerson"})
        make("mantle.party.Person", {partyId: "SPEC_RSTR_CLERK", firstName: "Cleo", lastName: "Clerk"})
        for (const partyId of ["SPEC_RSTR_CLERK", PARTY]) {
            make("moqui.security.UserAccount", {
                userId: partyId,
                username: partyId,
                partyId,
                currentPassword: "16ac58bbfa332c1c55bd98b53e60720bfa90d394",
                passwordHashType: "SHA"
            })
            make("moqui.security.UserGroupMember", {userGroupId, userId: partyId, fromDate: 0})
        }
        const reads = {
            order: ["orders/" + orderId + "/displayInfo"],
            lookup: ["lookup", {lookupId: PARTY}],
            invoice: ["invoices/" + invoiceId + "/printInfo"],
            contact: ["shipments/" + shipmentId + "/contactInfo"],
            shipment: ["shipments/" + shipmentId + "/displayInfo"],
            pickPack: ["shipments/" + shipmentId + "/pickPackInfo"],
            statement: ["financialAccounts/" + finAccountId + "/statement"],
            check: ["payments/checkInfo", {paymentIdList: [paymentId], organizationPartyId: vendorPartyId}]
        }
        const withdraw = ["financialAccounts/" + finAccountId + "/withdraw", {amount: 1}, "post"]
        const answered = {}
        const found = []
        const ask = (who, name, [path, parameters, method]) => {
            const {status, output} = screenTest("rest").render("s1/mantle/" + path, parameters || null, method || "get")
            ec.message.clearAll()
            if (status == 200 && /Stricted|Withdrew/.test(output)) (answered[who] ??= {})[name] = output
            for (const [kind, value] of Object.entries(values))
                if (output.includes(value)) found.push([who, name, kind].join(" "))
        }
        ec.artifactExecution.enableAuthz()
        try {
            for (const who of ["john.doe", "SPEC_RSTR_CLERK", PARTY]) {
                login(who)
                for (const [name, read] of Object.entries(reads)) ask(who, name, read)
            }
            login("john.doe")
            ask("john.doe", "withdraw", withdraw)
        } finally {
            login("john.doe")
            ec.artifactExecution.disableAuthz()
        }
        return {answered, found, reasons, finAccountId, values}
    },
    then({answered, found, reasons, finAccountId, values}) {
        found == []
        // what each of them is answered, so that nothing found is not nothing asked
        Object.keys(answered["john.doe"]) == ["order", "lookup", "invoice", "contact", "shipment", "pickPack", "statement", "check", "withdraw"]
        Object.keys(answered["SPEC_RSTR_CLERK"]) == ["order", "lookup", "invoice", "contact"]
        Object.keys(answered[PARTY]) == ["order", "lookup", "invoice", "contact"]
        Object.values(answered).every(({order}) => /"maskedCardNumber" : "[^"]*1111"/.test(order) && order.includes('"expireDate" : "12/2099"'))
        // the account itself is in both
        ["statement", "check"].every(name => answered["john.doe"][name].includes('"finAccountName" : "Gift"'))
        // a payment's record and a withdrawal's answer name the account by its id
        reasons.length == 2
        reasons.every(text => text.includes("account " + finAccountId + ": Gift") && !text.includes(values.code))
        answered["john.doe"].withdraw.includes("from account " + finAccountId + ": Gift")
    }
})

// The badge answers a Person whole; the production run a view of one, which has no maiden name.
feature("an answer with a person's whole record says only whether the maiden name is set, and one of a view nothing of it", {
    when() {
        const maiden = "Maidenhead-7732"
        call("update#mantle.party.Person", {partyId: PARTY, mothersMaidenName: maiden})
        const partyBadgeId = call("create#mantle.party.PartyBadge", {partyId: PARTY}).partyBadgeId
        const workEffortId = call("create#mantle.work.effort.WorkEffort", {workEffortName: "Restricted run"}).workEffortId
        call("create#mantle.work.effort.WorkEffortParty", {workEffortId, partyId: PARTY, roleTypeId: "Assignee", fromDate: 0})
        ec.artifactExecution.enableAuthz()
        try {
            const answers = ["parties/badges/" + partyBadgeId, "workEfforts/" + workEffortId + "/run/displayInfo"].map(path =>
                screenTest("rest").render("s1/mantle/" + path, null, "get")
            )
            return {maiden, answers}
        } finally {
            ec.message.clearAll()
            ec.artifactExecution.disableAuthz()
        }
    },
    then({maiden, answers}) {
        answers.map(({status}) => status) == [200, 200]
        answers.every(({output}) => output.includes('"lastName" : "Stricted"'))
        answers.map(({output}) => output.includes('"mothersMaidenNameIsSet" : true')) == [true, false]
        !answers.some(({output}) => output.includes(maiden))
    }
})

// A person's maiden name is read from the person's own record: no view that a list or a search reads selects it
feature("no view of the model has the maiden name of a person", {
    when() {
        const views = Array.from(ec.entity.getAllEntityNames()).filter(name => ec.entity.getEntityDefinition(name).isViewEntity)
        return {
            views: views.length,
            have: views.filter(name =>
                Array.from(ec.entity.getEntityDefinition(name).allFieldNames).some(field => /mothersMaidenName$/i.test(field))
            )
        }
    },
    then({views, have}) {
        views > 100
        have.join() == ""
    }
})
