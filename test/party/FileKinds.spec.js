// The files a person gives for a record hold what their names say (record/FileKinds.js), of each service that stores one.
const kinds = () => ec.resource.script("component://mr-mantle/service/mantle/record/FileKinds.js")
const MISMATCH = "FILE_KIND_MISMATCH"
const bytes = (...values) => String.fromCharCode(...values)
const PDF = "%PDF-1.7 a spec's file"
const PNG = bytes(0x89) + "PNG\r\n" + bytes(0x1a) + "\n"
const file = (name, content) => uploadedFile(name, content, "application/octet-stream", true)
const refusal = (name, parameters) => {
    ec.message.pushErrors()
    try {
        call(name, parameters)
        return ec.message.getErrorsString() || ""
    } catch (error) {
        return String(error.message || error)
    } finally {
        ec.message.clearErrors()
        ec.message.popErrors()
    }
}
const enumOf = enumTypeId => ec.entity.find("moqui.basic.Enumeration").condition({enumTypeId}).orderBy("enumId").list()[0]?.enumId
const made = (entity, fields, key) => call("create#" + entity, fields)[key]

spec({
    setup() {
        login("john.doe")
        ec.artifactExecution.disableAuthz()
    },
    cleanup() {
        ec.artifactExecution.enableAuthz()
    }
})

feature("v5.0.0-5.2.2: a file's leading bytes are those of its extension, for the kinds that can be told", {
    when() {
        const zip = "PK" + bytes(3, 4) + "..........",
            ole = bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)
        const own = {
            pdf: [PDF],
            png: [PNG],
            jpg: [bytes(0xff, 0xd8, 0xff, 0xe0)],
            jpeg: [bytes(0xff, 0xd8, 0xff, 0xe1)],
            gif: ["GIF89a", "GIF87a"],
            webp: ["RIFF1234WEBP"],
            docx: [zip, ole],
            xlsx: [zip, ole],
            pptx: [zip, ole],
            zip: [zip, "PK" + bytes(5, 6)]
        }
        const page = "<html><script>alert(1)</script></html>"
        const fits = (name, content) => kinds().fits(name, file(name, content))
        return {
            own: Object.entries(own).flatMap(([kind, list]) => list.map(content => fits("a file." + kind, content))),
            upper: fits("SCAN.PDF", PDF),
            page: Object.keys(own).map(kind => fits("a file." + kind, page)),
            crossed: [
                fits("photo.png", PDF),
                fits("photo.webp", "RIFF1234WAVE"),
                fits("letter.pdf.png", PDF),
                fits("x.docx", PDF)
            ],
            empty: fits("short.pdf", "%P"),
            // no kind to hold them to
            others: [fits("notes.txt", page), fits("table.csv", "a,b"), fits("no extension", page), fits("old.doc", "{\\rtf1")]
        }
    },
    then({own, upper, page, crossed, empty, others}) {
        own.length == 15 && own.every(Boolean)
        upper
        page.every(fitting => !fitting)
        crossed.every(fitting => !fitting)
        !empty
        others.every(Boolean)
    }
})

feature("v5.0.0-5.2.2: every service that stores a record's file refuses one that is not what its name says", {
    when() {
        const ORG = "ORG_ZIZI_RETAIL"
        const partyId = made("mantle.party.Party", {partyTypeEnumId: "PtyPerson"}, "partyId")
        const invoiceId = made(
            "mantle.account.invoice.Invoice",
            {invoiceTypeEnumId: "InvoiceSales", fromPartyId: ORG, toPartyId: "EX_JOHN_DOE", statusId: "InvoiceInProcess"},
            "invoiceId"
        )
        const productId = made("mantle.product.Product", {productName: "File kinds", ownerPartyId: ORG}, "productId")
        const productCategoryId = made("mantle.product.category.ProductCategory", {categoryName: "Kinds"}, "productCategoryId")
        const orderId = made("mantle.order.OrderHeader", {statusId: "OrderOpen"}, "orderId")
        call("create#mantle.order.OrderPart", {orderId, orderPartSeqId: "01", vendorPartyId: ORG, customerPartyId: "EX_JOHN_DOE"})
        const shipmentId = made("mantle.shipment.Shipment", {statusId: "ShipInput", fromPartyId: ORG}, "shipmentId")
        const workEffortId = made("mantle.work.effort.WorkEffort", {workEffortName: "File kinds"}, "workEffortId")
        const requestId = made("mantle.request.Request", {requestName: "File kinds", statusId: "ReqDraft"}, "requestId")
        const facilityId = made("mantle.facility.Facility", {facilityName: "File kinds", ownerPartyId: ORG}, "facilityId")
        const services = {
            "party.PartyServices.create#PartyContent": {partyId, partyContentTypeEnumId: "PcntFaceImage"},
            "account.InvoiceServices.create#InvoiceContent": {invoiceId, contentTypeEnumId: "IctNote"},
            "product.ProductServices.create#ProductContent": {productId, productContentTypeEnumId: enumOf("ProductContentType")},
            "product.ProductServices.create#ProductCategoryContent": {
                productCategoryId,
                categoryContentTypeEnumId: enumOf("ProductCategoryContentType")
            },
            "order.OrderServices.create#OrderContent": {orderId},
            "shipment.ShipmentServices.create#ShipmentContent": {shipmentId},
            "work.WorkEffortServices.create#WorkEffortContent": {workEffortId},
            "request.RequestServices.create#RequestContent": {requestId, contentTypeEnumId: "RqCntUserDefined"},
            "facility.FacilityServices.create#FacilityCertification": {facilityId}
        }
        const answers = Object.entries(services).map(([name, parameters]) => {
            const given = (fileName, content) => {
                const field = name.startsWith("facility") ? "documentFile" : "contentFile"
                return refusal("mantle." + name, {...parameters, [field]: file(fileName, content)})
            }
            return {name, page: given("scan.pdf", "<html></html>"), pdf: given("scan.pdf", PDF)}
        })
        return {answers}
    },
    then({answers}) {
        answers.length == 9
        answers.filter(answer => !answer.page.includes(MISMATCH)).map(answer => answer.name + ": " + answer.page) == []
        // the control: the same call with a PDF's bytes
        answers.filter(answer => answer.pdf).map(answer => answer.name + ": " + answer.pdf) == []
    }
})
