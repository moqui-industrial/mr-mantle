// Content records of payments, agreements and parties (create, update and locate), without an uploaded file: the services
// that save a file take a FileItem, which a spec cannot make. New spec, no Groovy original.
const effectiveTime = Date.now()
let personId, paymentId, agreementId

spec({
    stepwise: true,
    tempSequences: { start: 59600, banks: { "mantle.party.Party": 10, "mantle.account.payment.Payment": 10, "mantle.party.agreement.Agreement": 10 } },
    setupSpec() {
        login("john.doe")
        ec.user.setEffectiveTime(effectiveTime)
    },
    setup() { ec.artifactExecution.disableAuthz() },
    cleanup() { ec.artifactExecution.enableAuthz() },
})

// an enumeration of the type, created when none is seeded
function enumOf(enumTypeId) {
    const found = Array.from(ec.entity.find("moqui.basic.Enumeration").condition("enumTypeId", enumTypeId).list())
    if (found.length) return found[0].enumId
    if (!ec.entity.find("moqui.basic.EnumerationType").condition("enumTypeId", enumTypeId).one()) call("create#moqui.basic.EnumerationType", { enumTypeId, description: enumTypeId })
    call("create#moqui.basic.Enumeration", { enumId: "ZZ" + enumTypeId, enumTypeId, description: enumTypeId })
    return "ZZ" + enumTypeId
}

feature("a payment's content records", {
    when() {
        personId = call("mantle.party.PartyServices.create#Person", { firstName: "Content", lastName: "Holder" }).partyId
        paymentId = call("mantle.account.PaymentServices.create#Payment", { fromPartyId: personId, toPartyId: "ORG_ZIZI_RETAIL", amount: 10, amountUomId: "USD", statusId: "PmntPromised" }).paymentId
        const type = enumOf("PaymentContentType")
        const contentId = call("mantle.account.PaymentServices.create#PaymentContent", { paymentId, contentTypeEnumId: type, description: "receipt" }).paymentContentId
        call("mantle.account.PaymentServices.update#PaymentContent", { paymentContentId: contentId, description: "receipt edited" })
        const content = ec.entity.find("mantle.record.RecordContent").condition("recordContentId",contentId).one()
        const location = call("mantle.account.PaymentServices.get#PaymentContentLocation", { paymentId, contentTypeEnumIdList: [type] })
        const fileId = call("mantle.account.PaymentServices.create#PaymentContent", { paymentId, contentTypeEnumId: type, contentFile: uploadedFile("pay.txt", "proof") }).paymentContentId
        call("mantle.account.PaymentServices.update#PaymentContent", { paymentContentId: fileId, contentFile: uploadedFile("pay2.txt", "proof 2") })
        // who adds a file is its author, and stays so when another changes it
        ec.entity.find("mantle.record.RecordContent").condition("recordContentId", fileId).updateAll({userId: "EX_JOHN_DOE"})
        call("mantle.account.PaymentServices.update#PaymentContent", {paymentContentId: fileId, userId: ec.user.userId})
        const author = ec.entity.find("mantle.record.RecordContent").condition("recordContentId", fileId).one().userId
        return {content, location, contentId, author}
    },
    then({content, location, contentId, author}) {
        content.userId == ec.user.userId
        author == "EX_JOHN_DOE"
        contentId != null
        content.description == "receipt edited"
        content.recordEntityName == "mantle.account.payment.Payment"
        content.recordId == paymentId
        // the entity's defaults: the effective time and the signed-in user
        String(content.contentDate) == String(effectiveTime)
        location.paymentContent.paymentContentId == contentId
    },
})

feature("an agreement's content records", {
    when() {
        agreementId = call("create#mantle.party.agreement.Agreement", { agreementTypeEnumId: enumOf("AgreementType"), fromPartyId: "ORG_ZIZI_RETAIL", toPartyId: personId,
                fromDate: effectiveTime - 86400000 }).agreementId
        const type = "AcntDocument"
        const contentId = call("mantle.party.AgreementServices.create#AgreementContent", { agreementId, contentTypeEnumId: type, description: "terms" }).agreementContentId
        call("mantle.party.AgreementServices.update#AgreementContent", { agreementContentId: contentId, description: "terms edited" })
        const fileId = call("mantle.party.AgreementServices.create#AgreementContent", { agreementId, contentTypeEnumId: type, contentFile: uploadedFile("agr.txt", "signed") }).agreementContentId
        call("mantle.party.AgreementServices.update#AgreementContent", { agreementContentId: fileId, contentFile: uploadedFile("agr2.txt", "signed 2") })
        // who adds a document is its author, and stays so when another changes it
        ec.entity.find("mantle.record.RecordContent").condition("recordContentId", contentId).updateAll({userId: "EX_JOHN_DOE"})
        call("mantle.party.AgreementServices.update#AgreementContent", {agreementContentId: contentId, userId: ec.user.userId})
        const rowOf = id => ec.entity.find("mantle.record.RecordContent").condition("recordContentId", id).one()
        return {content: rowOf(contentId), file: rowOf(fileId)}
    },
    then({content, file}) {
        file.userId == ec.user.userId
        content.userId == "EX_JOHN_DOE"
        content.description == "terms edited"
        content.recordEntityName == "mantle.party.agreement.Agreement"
        content.recordId == agreementId
    },
})

feature("an approved agreement's PDF is neither changed nor replaced, and no other document becomes one", {
    when() {
        const location = `dbresource://mantle/content/agreement/${agreementId}/approved/Agreement.txt`
        ec.resource.getLocationReference(location).putText("as approved")
        const rowOf = (agreementContentId) => ec.entity.find("mantle.record.RecordContent").condition({ recordContentId:agreementContentId }).one()
        const approvedId = ec.resource.script('component://mr-mantle/service/mantle/record/RecordContent.js').retain("mantle.party.agreement.Agreement", agreementId,
            {contentLocation: location,contentTypeEnumId: "AcntApprovedVersion",recordRevision:"1"}, StringUtilities.base64Decode(StringUtilities.base64Encode("as approved")), "approved-agreement")
        const otherId = call("mantle.party.AgreementServices.create#AgreementContent", { agreementId, contentTypeEnumId: "AcntDocument", description: "draft" }).agreementContentId
        const refusal = (parameters) => {
            ec.message.pushErrors()
            try {
                ec.service.sync().name("mantle.party.AgreementServices.update#AgreementContent").parameters(parameters).requireNewTransaction(true).call()
                return ec.message.getErrorsString() || ""
            } catch (error) {
                return String(error.message || error)
            } finally {
                ec.message.clearErrors()
                ec.message.popErrors()
            }
        }
        const replaced = refusal({ agreementContentId: approvedId, contentFile: uploadedFile("Agreement.txt", "tampered") })
        const retyped = refusal({ agreementContentId: approvedId, contentTypeEnumId: "AcntDocument" })
        const claimed = refusal({ agreementContentId: otherId, contentTypeEnumId: "AcntApprovedVersion" })
        return { replaced, retyped, claimed, location, approved: rowOf(approvedId), other: rowOf(otherId), text: ec.resource.getLocationReference(location).getText() }
    },
    then({ replaced, retyped, claimed, location, approved, other, text }) {
        replaced.includes("AGREEMENT_APPROVED_FILE")
        retyped.includes("AGREEMENT_APPROVED_FILE")
        claimed.includes("AGREEMENT_APPROVED_FILE")
        approved.contentLocation == location
        approved.contentTypeEnumId == "AcntApprovedVersion"
        other.contentTypeEnumId == "AcntDocument"
        text == "as approved"
    },
})

feature("a party's content records", {
    when() {
        const type = "PcntFaceImage"
        const contentId = call("mantle.party.PartyServices.create#PartyContent", { partyId: personId, partyContentTypeEnumId: type, description: "photo" }).partyContentId
        call("mantle.party.PartyServices.update#PartyContent", { partyContentId: contentId, description: "photo edited" })
        const fileId = call("mantle.party.PartyServices.create#PartyContent", { partyId: personId, partyContentTypeEnumId: type, contentFile: uploadedFile("face.txt", "face") }).partyContentId
        call("mantle.party.PartyServices.update#PartyContent", { partyContentId: fileId, contentFile: uploadedFile("face2.txt", "face 2") })
        const content = ec.entity.find("mantle.party.PartyContent").condition("partyContentId", contentId).one()
        const location = call("mantle.party.PartyServices.get#PartyContentLocation", { partyId: personId, partyContentTypeEnumIdList: [type] })
        return { content, location }
    },
    then({ content, location }) {
        content.description == "photo edited"
        content.partyId == personId
        location != null
    },
})

feature("ordinary party uploads use a scoped file while the typed photo stays in the party slot", {
    when() {
        const service = "mantle.party.PartyServices."
        const upload = call(service + "create#PartyContent", {partyId:personId, partyContentTypeEnumId:"PcntUserDefined",
            contentFile:uploadedFile("letter.txt","first")})
        const id = upload.partyContentId
        call(service + "update#PartyContent", {partyId:personId, partyContentId:id, recordContentId:id, description:"Letter",
            contentFile:uploadedFile("letter.txt","second")})
        const row = ec.entity.find("mantle.record.RecordContent").condition("recordContentId",id).one()
        const found = call(service + "get#PartyContentLocation", {partyId:personId,partyContentTypeEnumIdList:["PcntUserDefined"]})
        return {row, found}
    },
    then({row, found}) {
        row.recordEntityName == "mantle.party.Party" && row.recordId == personId
        row.contentTypeEnumId == "PcntUserDefined" && row.description == "Letter"
        row.contentHash == ec.resource.digestText("second")
        found.contentLocation == row.contentLocation
    }
})
