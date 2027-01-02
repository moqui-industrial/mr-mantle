// The line of a merge request's diff that a review comment is on, for both writers of a comment's anchor
// (CommunicationEventGitAnchor): mantle.work.GitServices store#ReviewAnchor (Projects' Code) and Smithy's reviews
// (SmithyReviews.js lineComment). The line's text is the diff's own, so a thread quotes only what the merge request changes.

// What to ask get#MergeRequestDiff for: one file's hunks, whole however long its diff is (a page's limits do not apply), no html
const ask = path => ({withDiffs: true, path, maxDiffLines: 0, maxFileDiffLines: 0, withHtml: false})
// The text of a file's line in a diff's fileList, by its new or its old number (by both when both are given); null when the
// diff does not have the line.
function textOf(fileList, path, oldLine, newLine) {
    const file = Array.from(fileList || []).find(entry => entry.path === path)
    const line = Array.from(file?.hunks || [])
        .flatMap(hunk => Array.from(hunk.lines || []))
        .find(
            entry =>
                (newLine == null || (entry.newNo != null && Number(entry.newNo) === Number(newLine))) &&
                (oldLine == null || (entry.oldNo != null && Number(entry.oldNo) === Number(oldLine)))
        )
    return line ? String(line.text ?? "") : null
}
;({ask, textOf})
