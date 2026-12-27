// Texts for transactional notices (Big-Reviews1 6.11, Easy-Wins D-11; MessageSms.js queueNotice, the MdcSms hand-off of
// MessageDeliveries.js): off unless the install can text (the framework's system sender); only to a mobile number, with the
// recipient's recorded consent to texts with the organization, checked again at the hand-off. The gateway is a stub: the
// framework's SMS adapter at a closed loopback port, so nothing leaves the machine. Standalone: spec-local organization, parties
// and numbers, and the system's number put back after. Run: ./moq test mr-mantle --spec NoticeTexts
const prefix = "NTXT"
const org = prefix + "_ORG"
const bridge = prefix + "_BRIDGE"
const OURS = "+15550008100"
const numbers = {Ann: "+15550108111", Bob: "+15550108112", Dee: "+15550108113"}
const ids = {}
const S = "mantle.party.MessageSmsServices."
let systemNumberBefore = null

const sys = run => {
    const was = ec.artifactExecution.disableAuthz()
    try {
        return run()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
const make = (entity, fields) =>
    sys(() =>
        ec.service
            .sync()
            .name("create#" + entity)
            .parameters(fields)
            .call()
    )
const one = (entity, fields) => sys(() => ec.entity.find(entity).condition(fields).one())
const ago = days => new Date(Date.now() - days * 86400000)
function run(service, parameters) {
    ec.message.pushErrors()
    try {
        const out = sys(() => ec.service.sync().name(service).parameters(parameters).requireNewTransaction(true).call()) || {}
        return Object.assign({}, out, {error: ec.message.hasError() ? ec.message.getErrorsString() : ""})
    } catch (error) {
        return {error: String(error.message || error)}
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
function mobile(partyId, number, contactMechId = partyId + "_TN", days = 30) {
    make("mantle.party.contact.ContactMech", {contactMechId, contactMechTypeEnumId: "CmtTelecomNumber"})
    make("mantle.party.contact.TelecomNumber", {
        contactMechId,
        countryCode: "1",
        areaCode: number.slice(2, 5),
        contactNumber: number.slice(5, 8) + "-" + number.slice(8)
    })
    make("mantle.party.contact.PartyContactMech", {
        partyId,
        contactMechId,
        contactMechPurposeId: "PhoneMobile",
        fromDate: ago(days)
    })
    return contactMechId
}
const consent = (partyId, statusId, days, fields = {}) =>
    make("mantle.party.PartyConsent", {
        partyId,
        purposeEnumId: "PcpSms",
        organizationPartyId: org,
        statusId,
        consentDate: ago(days),
        sourceEnumId: "PcsForm",
        evidenceText: "Spec consent to order texts",
        ...fields
    })
const systemNumber = number =>
    sys(() => {
        const policy = ec.entity.find("moqui.call.VoicePolicy").condition("voicePolicyId", "DEFAULT").one()
        if (policy) {
            policy.set("smsSystemNumber", number)
            policy.update()
        } else ec.entity.makeValue("moqui.call.VoicePolicy").setAll({voicePolicyId: "DEFAULT", smsSystemNumber: number}).create()
    })
const notice = name => ({
    eventKey: prefix + ":" + name,
    recipientPartyId: ids[name],
    organizationPartyId: org,
    smsText: "Your order shipped"
})

spec({
    setupSpec() {
        login("john.doe")
        systemNumberBefore = one("moqui.call.VoicePolicy", {voicePolicyId: "DEFAULT"})?.smsSystemNumber || null
        make("mantle.party.Party", {partyId: org, partyTypeEnumId: "PtyOrganization"})
        make("mantle.party.Organization", {partyId: org, organizationName: "Notice texts spec"})
        // the stub gateway: the framework's SMS adapter at a closed loopback port (nothing is taken)
        make("moqui.chat.ChatBridge", {
            chatBridgeId: bridge,
            typeEnumId: "CbtSms",
            adapterName: "sms",
            name: "Notice texts spec",
            statusId: "CbsConnected",
            configJson: JSON.stringify({apiKey: "spec-key", apiBaseUrl: "http://127.0.0.1:9", allowInternalAddresses: true})
        })
        make("moqui.call.PhoneNumber", {phoneNumber: OURS, messagingBridgeId: bridge, description: "Notice texts spec"})
        // Ann has a mobile number and consented to texts with the organization; Bob has a mobile number and no consent; Cal no
        // mobile; Dee consented for the number she has
        for (const name of ["Ann", "Bob", "Cal", "Dee"]) {
            ids[name] = prefix + "_" + name.toUpperCase()
            make("mantle.party.Party", {partyId: ids[name], partyTypeEnumId: "PtyPerson"})
            make("mantle.party.Person", {partyId: ids[name], firstName: name, lastName: "Noticetext"})
            if (numbers[name]) mobile(ids[name], numbers[name])
        }
        consent(ids.Ann, "PconGranted", 10)
        consent(ids.Dee, "PconGranted", 10, {contactMechId: ids.Dee + "_TN"})
    },
    cleanupSpec() {
        systemNumber(systemNumberBefore)
        login("john.doe")
    }
})

feature("a notice's text is queued only when the install can text, to a mobile number, with the recipient's recorded consent", {
    when() {
        systemNumber(null)
        const off = run(S + "queue#NoticeText", notice("Ann"))
        systemNumber(OURS)
        const ann = run(S + "queue#NoticeText", notice("Ann"))
        const delivery = one("mantle.party.MessageDelivery", {messageDeliveryId: ann.deliveryId || "-"})
        return {
            off,
            ann,
            delivery,
            bob: run(S + "queue#NoticeText", notice("Bob")),
            cal: run(S + "queue#NoticeText", notice("Cal"))
        }
    },
    then({off, ann, delivery, bob, cal}) {
        off.queued == false && off.reasonCode == "SMS_UNAVAILABLE"
        ann.queued == true
        delivery.channelEnumId == "MdcSms" && delivery.transactional == "Y" && delivery.toAddress == numbers.Ann
        bob.queued == false && bob.reasonCode == "NO_CONSENT"
        cal.queued == false && cal.reasonCode == "NO_NUMBER"
    }
})

feature("a queued notice's text whose recipient withdrew consent is suppressed at the hand-off, never sent", {
    when() {
        const queued = run(S + "queue#NoticeText", Object.assign(notice("Ann"), {eventKey: prefix + ":withdrawn"}))
        consent(ids.Ann, "PconWithdrawn", 0.001)
        run("mantle.party.MessageServices.attempt#Delivery", {deliveryId: queued.deliveryId})
        return {queued, delivery: one("mantle.party.MessageDelivery", {messageDeliveryId: queued.deliveryId || "-"})}
    },
    then({queued, delivery}) {
        queued.queued == true
        delivery.statusId == "MdsSuppressed"
        delivery.lastError == "No recorded consent to texts"
    }
})

// the consent is for the number it was given for, whatever its record's id; a withdrawal is for the whole party
feature("a consent given for a number allows texts to that number, not to the next one, and a withdrawal for one stops them all", {
    when() {
        const ask = name => run(S + "queue#NoticeText", Object.assign(notice("Dee"), {eventKey: prefix + ":" + name}))
        const deliveryOf = out => one("mantle.party.MessageDelivery", {messageDeliveryId: out.deliveryId || "-"})
        const given = ask("given")
        // the number she had ends, and she has another
        sys(() =>
            ec.entity
                .find("mantle.party.contact.PartyContactMech")
                .condition({partyId: ids.Dee, contactMechId: ids.Dee + "_TN"})
                .updateAll({thruDate: ago(5)})
        )
        const next = mobile(ids.Dee, "+15550108114", ids.Dee + "_TN2", 4)
        const other = ask("other")
        // the first one again, as another record
        mobile(ids.Dee, numbers.Dee, ids.Dee + "_TN3", 6)
        const same = ask("same")
        consent(ids.Dee, "PconWithdrawn", 2, {contactMechId: next})
        const withdrawn = ask("withdrawn")
        run("mantle.party.MessageServices.attempt#Delivery", {deliveryId: same.deliveryId})
        return {given: deliveryOf(given), other, same: deliveryOf(same), withdrawn}
    },
    then({given, other, same, withdrawn}) {
        given.toAddress == numbers.Dee
        other.queued == false && other.reasonCode == "NO_CONSENT"
        same.toAddress == numbers.Dee
        withdrawn.queued == false && withdrawn.reasonCode == "NO_CONSENT"
        same.statusId == "MdsSuppressed"
    }
})
