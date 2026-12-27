// Texts for transactional notices (Big-Reviews1 6.11, Easy-Wins D-11; MessageSms.js queueNotice, the MdcSms hand-off of
// MessageDeliveries.js): off unless the organization has a ready SMS sending profile for transactional messages, which gives the
// number, quiet hours and throttle; only to a mobile number, with the recipient's recorded consent to texts with the organization,
// checked again at the hand-off. The gateway is a stub: the framework's SMS adapter at a closed loopback port, so nothing leaves
// the machine. Standalone: spec-local organization, parties and numbers, no system number, put back after.
// Run: ./moq test mr-mantle --spec NoticeTexts
const prefix = "NTXT"
const org = prefix + "_ORG"
const bridge = prefix + "_BRIDGE"
const profile = prefix + "_PROFILE"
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
const change = (entity, fields) => sys(() => ec.service.sync().name("update#" + entity).parameters(fields).call())
function mobile(partyId, number, contactMechId = partyId + "_TN", days = 30, contactMechPurposeId = "PhoneMobile") {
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
        contactMechPurposeId,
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
        make("mantle.party.PartyRole", {partyId: org, roleTypeId: "OrgInternal"})
        // an organization's own number is enough: the install has no system number
        systemNumber(null)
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
        mobile(org, OURS, org + "_TN", 30, "PhonePrimary")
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

feature("a notice's text is queued only with a ready transactional profile, to a mobile number, with the recipient's recorded consent", {
    when() {
        const ask = name => run(S + "queue#NoticeText", notice(name))
        const none = ask("Ann")
        make("mantle.party.MessageSendingProfile", {
            messageSendingProfileId: profile,
            organizationPartyId: org,
            profileName: "Notice texts spec",
            channelEnumId: "MdcSms",
            fromPhoneNumber: OURS,
            purposeEnumId: "MtpPromotional",
            fromDate: ago(30)
        })
        const promotional = ask("Ann")
        const store = fields => change("mantle.party.MessageSendingProfile", {messageSendingProfileId: profile, ...fields})
        // one whose number is not the organization's is not ready
        store({purposeEnumId: "MtpTransactional", fromPhoneNumber: "+15550008109"})
        const notReady = ask("Ann")
        store({fromPhoneNumber: OURS})
        const ann = ask("Ann")
        const delivery = one("mantle.party.MessageDelivery", {messageDeliveryId: ann.deliveryId || "-"})
        return {none, promotional, notReady, ann, delivery, bob: ask("Bob"), cal: ask("Cal")}
    },
    then({none, promotional, notReady, ann, delivery, bob, cal}) {
        none.queued == false && none.reasonCode == "NO_PROFILE"
        promotional.queued == false && promotional.reasonCode == "NO_PROFILE"
        notReady.queued == false && notReady.reasonCode == "SMS_UNAVAILABLE"
        ann.queued == true
        delivery.channelEnumId == "MdcSms" && delivery.transactional == "Y" && delivery.toAddress == numbers.Ann
        delivery.messageSendingProfileId == profile
        bob.queued == false && bob.reasonCode == "NO_CONSENT"
        cal.queued == false && cal.reasonCode == "NO_NUMBER"
    }
})

feature("a notice's text waits out the profile's quiet hours untried, then is handed off from the profile's number", {
    when() {
        const {deliveryId} = run(S + "queue#NoticeText", Object.assign(notice("Ann"), {eventKey: prefix + ":quiet"}))
        const attempt = () => {
            run("mantle.party.MessageServices.attempt#Delivery", {deliveryId})
            return one("mantle.party.MessageDelivery", {messageDeliveryId: deliveryId})
        }
        const clock = hours => new Date(Date.now() + hours * 3600000).toISOString().slice(11, 16)
        const quiet = (quietFrom, quietThru) =>
            change("mantle.party.MessageSendingProfile", {messageSendingProfileId: profile, quietFrom, quietThru, timeZone: "UTC"})
        quiet(clock(-1), clock(2))
        const waiting = attempt()
        quiet(clock(-3), clock(-1))
        return {waiting, tried: attempt(), waitMinutes: (Number(waiting.nextAttemptDate) - Date.now()) / 60000}
    },
    then({waiting, tried, waitMinutes}) {
        waiting.statusId == "MdsQueued" && Number(waiting.attemptCount) == 0
        waitMinutes > 110 && waitMinutes < 125
        // the closed port: the provider was not reached, so it is tried again
        tried.statusId == "MdsRetry" && Number(tried.attemptCount) == 1
    }
})

feature("a queued notice's text whose profile has ended is tried again later, and fails after its five tries", {
    when() {
        const {deliveryId} = run(S + "queue#NoticeText", Object.assign(notice("Ann"), {eventKey: prefix + ":ended"}))
        const attempt = () => {
            run("mantle.party.MessageServices.attempt#Delivery", {deliveryId})
            return one("mantle.party.MessageDelivery", {messageDeliveryId: deliveryId})
        }
        change("mantle.party.MessageSendingProfile", {messageSendingProfileId: profile, thruDate: ago(0.01)})
        const first = attempt()
        for (let i = 0; i < 3; i++) attempt()
        const last = attempt()
        change("mantle.party.MessageSendingProfile", {messageSendingProfileId: profile, thruDate: null})
        return {first, waits: Number(first.nextAttemptDate) > Date.now(), last}
    },
    then({first, waits, last}) {
        first.statusId == "MdsRetry" && Number(first.attemptCount) == 1
        waits == true
        first.lastError.includes("not in effect")
        last.statusId == "MdsFailed" && Number(last.attemptCount) == 5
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
