// Parent authority first. RecordContent helpers may read outside a caller's entity filters.
// A file of a payment method is changed by who may change the method (PaymentMethodAccess.js requireChange). Who adds a file is its
// author, whoever a person's call names, and stays so when it is changed.
// hemp: mr-mantle:interface/BankPaymentFiles
const files = ec.resource.script("component://mr-mantle/service/mantle/record/RecordContent.js")
const {P, paymentScope, treasury, lib} = ec.resource.script("component://mr-mantle/service/mantle/account/PaymentWorkflow.js")
const {personCall} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
const METHOD = "mantle.account.method.PaymentMethod"
const unavailable = () => lib.denied("RECORD_UNAVAILABLE", "The attachment is unavailable")

function authorize(type, id, write, check) {
    if (!id) unavailable()
    if (type === P) {
        const access = paymentScope({paymentId: id}, write, write)
        if (check && !treasury(access)) unavailable()
        return
    }
    const method = ec.entity.find(METHOD).condition("paymentMethodId", id).forNoKeyUpdate(write).one()
    if (!method || !method.ownerPartyId) unavailable()
    if (method.ownerPartyId !== ec.user.userAccount?.partyId && !lib.access.systemAdmin()) {
        const info = lib.call("mantle.party.CommunicationServices.get#RecordLinkInfo", {
            recordEntityName: METHOD,
            recordId: id,
            checkOnly: true
        })
        if (!info.recordVisible || (write && !(lib.has("PAYMENT_EDIT") || lib.has("ACCOUNTING_ADMIN")))) unavailable()
    }
    if (write) ec.resource.script("component://mr-mantle/service/mantle/account/PaymentMethodAccess.js").requireChange(id)
}

function execute(kind, operation, p) {
    const type = kind === "payment" ? P : METHOD
    const key = kind + "Id"
    const fileKey = kind + "ContentId"
    const requested = p[key]
    const fileId = p[fileKey]
    if (operation === "get") {
        const wanted = Array.from(p.contentTypeEnumIdList)
        authorize(type, requested, false, wanted.includes("PctCheckImage"))
        for (const code of wanted) {
            const row = files
                .find(type, requested)
                .condition("contentTypeEnumId", code)
                .orderBy("-contentDate")
                .limit(1)
                .list()[0]
            if (!row) continue
            const location = !row.contentUseId && files.validLocation(row) ? row.contentLocation : null
            return {
                contentLocation: location,
                [kind + "Content"]: {
                    [key]: requested,
                    [fileKey]: row.recordContentId,
                    contentLocation: location,
                    contentTypeEnumId: code,
                    contentDate: row.contentDate,
                    description: row.description,
                    userId: row.userId
                }
            }
        }
        return {}
    }
    const row = operation === "create" ? null : files.lookup(type, fileId)
    if (operation !== "create" && (!row || (requested && row.recordId !== requested))) unavailable()
    const id = requested || row?.recordId
    authorize(type, id, true, [p.contentTypeEnumId, row?.contentTypeEnumId].includes("PctCheckImage"))
    if (row) {
        const locked = files.one(type, id, fileId, true)
        if (!locked || locked.contentTypeEnumId !== row.contentTypeEnumId) unavailable()
        if (
            type === P &&
            locked.contentLocation &&
            lib.find("mantle.ledger.transaction.AcctgTrans", {paymentId: id, isPosted: "Y"}).count()
        )
            lib.denied("PAYMENT_POSTED", "Payment " + id + " is posted, its file " + fileId + " cannot be replaced")
    }
    if (operation === "save") return {contentLocation: files.save(type, id, fileId, p.contentFile)}
    const fields = {}
    for (const field of ["contentTypeEnumId", "description", "contentDate", "userId"])
        if (p[field] != null) fields[field] = p[field]
    if (personCall()) {
        if (operation === "create") fields.userId = ec.user.userId
        else delete fields.userId
    }
    if (Number(p.contentFile?.size) > 0) fields.contentFile = p.contentFile
    if (operation === "create") return {[fileKey]: files.create(type, id, fields)}
    files.update(type, id, fileId, fields)
    return {}
}
;({execute})
