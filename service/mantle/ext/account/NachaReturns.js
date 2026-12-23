// The same fixed-width return records for the bank import and its masked document view. Only the
// importer supplies checkPaymentId, which may look up the referenced payments of the bank.
// hemp: mr-mantle:interface/BankPaymentFiles
function parse(content, checkPaymentId = () => ({})) {
    const batch = []
    let achEntry = null
    // Groovy's eachLine does not give a last empty line after a trailing line break
    const lines = content.split(/\r\n|\r|\n/)
    if (lines.length && lines[lines.length - 1] === '') lines.pop()
    for (const [index, line] of lines.entries()) {
        if (line.length !== 94) {
            ec.message.addError("Length of the line is incorrect. Perhaps the file is damaged or improperly formatted.")
            continue
        }

        const type = line.slice(0, 1)

        if ("6" === type /* entry detail */) {
            if (achEntry !== null) {
                batch.push(achEntry)
                achEntry = null
            }
            const found = checkPaymentId(line.slice(39, 54).trim())
            achEntry = {
                sourceRow: index + 1,
                recordTypeCode: line[0],
                transactionCode: line.slice(1, 3),
                dfiId: line.slice(3, 11).trim(),
                dfiAccount: line.slice(12, 29).trim(),
                amount: toDecimal(line.slice(29, 39)).divide(100),
                paymentId: found.paymentId,
                fileId: found.fileId,
                idProblem: found.idProblem,
                name: line.slice(54, 76).trim(),
                discretionaryData: line.slice(76, 78),
                addendaIndicator: line[78],
                traceNumber: line.slice(79, 94)
            }

        } else if ("7" === type /* addenda */) {
            if (achEntry !== null) {
                if (!achEntry.addendums) achEntry.addendums = []
                const addenda = {recordTypeCode: line[0], addendaTypeCode: line.slice(1, 3)}
                if (addenda.addendaTypeCode === "99") {
                    addenda.returnReasonCode = line.slice(3, 6)
                    addenda.orgEntryTraceNum = line.slice(6, 21)
                    addenda.dateOfDeath = line.slice(21, 27)
                    addenda.orgDfiId = line.slice(27, 35).trim()
                    addenda.info = line.slice(35, 79).trim()
                    addenda.traceNum = line.slice(79, 94)
                } else if (addenda.addendaTypeCode === "98") {
                    addenda.changeCode = line.slice(3, 6)
                    addenda.orgEntryTraceNum = line.slice(6, 21)
                    addenda.orgDfiId = line.slice(27, 35).trim()
                    addenda.correctedData = line.slice(35, 64).trim()
                    addenda.traceNum = line.slice(79, 94)
                } else {
                    addenda.info = line.slice(3, 83).trim()
                    addenda.addendaSeqNum = line.slice(83, 87)
                    addenda.entrySeqNum = line.slice(87, 94)
                }
                achEntry.addendums.push(addenda)
            }

        } else {
            if (achEntry !== null) {
                batch.push(achEntry)
                achEntry = null
            }
        }
    }

    return batch
}

;({parse})
