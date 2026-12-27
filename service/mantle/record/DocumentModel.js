// Whether a model is set up to read a person's or a supplier's documents (a bill, a photo of a receipt): model calls on, and the
// extract feature bound to a model (in the conf or by a binding row), so a file goes only to the model an administrator chose for
// documents, never to the assistant's model in its place; with Local Only on that binding it goes to no endpoint off the site.
const {one} = ec.resource.script("component://mr-mantle/service/mantle/ledger/EntityLib.js")
// Why none is: "off" (no model calls) or "unbound", else null.
function missing() {
    if (!ec.llm || !ec.llm.isEnabled()) return "off"
    const bound =
        !!ec.factory.getConfValue("llm-facade/bind[extract]@feature") ||
        !!one("moqui.llm.LlmFeatureBinding", {featureId: "extract"})?.modelId
    return bound ? null : "unbound"
}
;({missing})
