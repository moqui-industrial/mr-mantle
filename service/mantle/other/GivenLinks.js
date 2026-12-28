// The links, codes and invitations Mantle's applications gave out, ended all at once: this component's part of the kinds of
// org.moqui.admin.IdentityServices.end#ComponentLinks (service/GivenLinks.secas.xml), which revoke#AllAccess and `moqui operator
// end-links` call after a restore, for a copy of a database or in an incident. The sets are read as the framework's
// org/moqui/admin/GivenLinks.js says. Unsubscribe and subscription links stay, since a mail that was sent must go on working,
// and so do ticket codes, whose holders paid for them.
const {endGiven, isSet, before, until, now} = ec.resource.script("component://framework/service/org/moqui/admin/GivenLinks.js")

const noReturnKey = () => ({returnKeyHash: null})
const sets = {
    issuedAccess: [
        {entity: "mantle.party.UserInvitation", fields: "userInvitationId,expireDate", conditions: {statusId: "UinvPending"},
            live: before("expireDate"), set: () => ({statusId: "UinvRevoked", revokedDate: ec.user.nowTimestamp, revokedByUserId: ec.user.userId})},
        {entity: "mantle.party.HouseholdInvitation", fields: "householdInvitationId,expireDate", conditions: {statusId: "HinvWaiting"},
            live: before("expireDate"), set: () => ({statusId: "HinvRevoked", revokedDate: ec.user.nowTimestamp, revokedByUserId: ec.user.userId})},
        {entity: "mantle.public.PublicSiteInvitation", fields: "publicSiteInvitationId,expireDate",
            conditions: {redeemedDate: null, revokedDate: null}, live: before("expireDate"), set: now("revokedDate")}
    ],
    portalLinks: [
        // every link to one record: invoices, orders, quotes, returns, cases, surveys, reservations and a queue's form, with
        // the order change codes and download addresses made by one
        {entity: "mantle.party.ExternalAccessCapability", fields: "externalAccessCapabilityId,thruDate", conditions: {revokedDate: null},
            live: before("thruDate"), set: now("revokedDate")},
        {entity: "mantle.order.StoreCartAccess", fields: "storeCartAccessId", conditions: {recoveryTokenHash: isSet},
            set: () => ({recoveryTokenHash: null})},
        {entity: "mantle.account.payment.PortalPaymentAttempt", fields: "paymentId", conditions: {returnKeyHash: isSet},
            set: noReturnKey},
        {entity: "mantle.order.StoreCheckout", fields: "storeCheckoutId", conditions: {returnKeyHash: isSet}, set: noReturnKey},
        {entity: "mantle.work.registration.EventReservation", fields: "eventReservationId", conditions: {returnKeyHash: isSet},
            set: noReturnKey}
    ],
    otherLinks: [
        {entity: "mantle.work.calendar.CalendarShare", fields: "calendarShareId,thruDate", conditions: {publishToken: isSet},
            live: before("thruDate"), set: now("thruDate")},
        // a project's public request form, turned off as remove#IntakeToken does
        {entity: "mantle.work.effort.WorkEffortSetting", fields: "workEffortId,settingTypeEnumId",
            conditions: {settingTypeEnumId: "WstIntakeToken"}},
        {entity: "mantle.forum.ForumReplyToken", fields: "forumReplyTokenId,expireDate", conditions: {revokedDate: null},
            live: before("expireDate"), set: now("revokedDate")},
        // the link its sender claims a held message by; the message waits for a moderator as before
        {entity: "mantle.forum.ForumHeldMail", fields: "forumHeldMailId,expireDate", conditions: {statusId: "FhmHeld", tokenHash: isSet},
            live: before("expireDate"), set: () => ({tokenHash: null})},
        {entity: "mantle.public.PublicThemePreview", fields: "publicThemePreviewId,expireDate", live: until("expireDate"),
            set: now("expireDate")}
    ]
}

// end#ComponentLinks of a kind: {endedCount, failedCount}, nothing written with countOnly.
const execute = ({kind, countOnly}) => endGiven(sets[kind] || [], countOnly === true)

;({execute})
