// CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
// The organization filters of public sites (data/15-seed-initial/OrganizationFilters.xml): a site is its owner organization's
// (PublicSite.ownerPartyId), and is found too by a person of another organization, or of none, who is a named Owner of it.
// These reads decide the filters, so they take none.
const base = "component://mr-mantle/service/mantle/"
const {find} = ec.resource.script("component://framework/service/org/moqui/ScriptLib.js")
const values = (query, field) => Array.from(query.selectField(field).distinct(true).list(), row => row[field])
const current = query => query.conditionDate("fromDate", "thruDate", ec.user.nowTimestamp)

// The sites the user is an Owner of now, as ForumCore.js isSiteOwner reads it: active, in its dates and not suspended there.
function ownedSiteIds() {
    const partyId = ec.user.userAccount?.partyId
    if (!partyId) return []
    const owned = values(
        current(find("mantle.public.PublicSiteParty", {partyId, roleEnumId: "PsroOwner", statusId: "PspActive"})),
        "siteId"
    )
    if (!owned.length) return owned
    const suspended = values(
        current(find("mantle.forum.ForumSanction", {partyId, sanctionTypeEnumId: "FstSuspend", contactListId: null}))
            .condition("siteId", "in", owned),
        "siteId"
    )
    return owned.filter(siteId => !suspended.includes(siteId))
}
const siteMap = organizationIds => ({
    _join: "or",
    _list: [{ownerPartyId: Array.from(organizationIds || [])}, {siteId: ownedSiteIds()}]
})
// A mount is written by who has its site.
function mountWriteMap(organizationIds) {
    const ids = Array.from(organizationIds || [])
    const sites = ids.length ? values(find("mantle.public.PublicSite").condition("ownerPartyId", "in", ids), "siteId") : []
    return {siteId: sites.concat(ownedSiteIds())}
}
// It is found also by the organization it serves: the one a store is of, or the target itself (PublicApps.js targets).
function mountMap(organizationIds) {
    const ids = Array.from(organizationIds || [])
    if (!ids.length) return mountWriteMap(ids)
    const {apps} = ec.resource.script(base + "public/PublicApps.js")
    const serving = target => Object.keys(apps).filter(app => apps[app].target === target)
    const stores = values(find("mantle.product.store.ProductStore").condition("organizationPartyId", "in", ids), "productStoreId")
    return {
        _join: "or",
        _list: [
            mountWriteMap(ids),
            {appCode: serving("productStore"), targetId: stores},
            {appCode: serving("organization"), targetId: ids}
        ]
    }
}
;({siteMap, mountMap, mountWriteMap})
