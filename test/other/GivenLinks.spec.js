// The links and invitations Mantle's applications gave out, ended all at once (service/GivenLinks.secas.xml on the framework's
// org.moqui.admin.IdentityServices.end#ComponentLinks, which revoke#AllAccess and `moqui operator end-links` call by kind): each is
// counted and, by a run, ended; an unsubscribe link stays. In a transaction the spec rolls back.
// Run: ./moq test mr-mantle --spec GivenLinks
const ID = "SPEC_GLK"
const later = Date.now() + 86400000
const KINDS = ["issuedAccess", "portalLinks", "otherLinks", "mcpTokens"]

const make = (entityName, fields) => ec.entity.makeValue(entityName).setFields(fields, true, null, null).create()
const one = (entityName, conditions) => ec.entity.find(entityName).condition(conditions).disableAuthz().one()
const run = countOnly =>
    Object.fromEntries(KINDS.map(kind => [kind, ec.service.sync().name("org.moqui.admin.IdentityServices.end#ComponentLinks")
        .parameters({kind, countOnly}).disableAuthz().call()]))

// Whether each of the spec's links still works by its row.
const works = () => ({
    staff: one("mantle.party.UserInvitation", {userInvitationId: ID}).statusId === "UinvPending",
    household: one("mantle.party.HouseholdInvitation", {householdInvitationId: ID}).statusId === "HinvWaiting",
    site: one("mantle.public.PublicSiteInvitation", {publicSiteInvitationId: ID}).revokedDate == null,
    record: one("mantle.party.ExternalAccessCapability", {externalAccessCapabilityId: ID}).revokedDate == null,
    cart: one("mantle.order.StoreCartAccess", {storeCartAccessId: ID}).recoveryTokenHash != null,
    invoicePayment: one("mantle.account.payment.PortalPaymentAttempt", {paymentId: ID}).returnKeyHash != null,
    checkout: one("mantle.order.StoreCheckout", {storeCheckoutId: ID}).returnKeyHash != null,
    reservation: one("mantle.work.registration.EventReservation", {eventReservationId: ID}).returnKeyHash != null,
    calendar: one("mantle.work.calendar.CalendarShare", {calendarShareId: ID}).thruDate == null,
    requestForm: one("mantle.work.effort.WorkEffortSetting", {workEffortId: ID, settingTypeEnumId: "WstIntakeToken"}) != null,
    forumReply: one("mantle.forum.ForumReplyToken", {forumReplyTokenId: ID}).revokedDate == null,
    heldMail: one("mantle.forum.ForumHeldMail", {forumHeldMailId: ID}).tokenHash != null,
    themePreview: Number(one("mantle.public.PublicThemePreview", {publicThemePreviewId: ID}).expireDate) === later
})

spec({
    setupSpec() {
        ec.user.internalLoginUser("john.doe")
        ec.artifactExecution.disableAuthz()
    }
})

feature("Each kind of link of the applications is counted and then ended, and an unsubscribe link stays", {
    when() {
        const began = ec.transaction.begin(null)
        try {
            const before = run(true)
            const now = ec.user.nowTimestamp
            make("mantle.party.UserInvitation", {userInvitationId: ID, emailAddress: "spec@example.org", statusId: "UinvPending",
                tokenHash: "spec-glk", expireDate: later})
            make("mantle.party.Party", {partyId: ID, partyTypeEnumId: "PtyOrganization"})
            make("mantle.party.HouseholdBundle", {householdBundleId: ID, memberKindEnumId: "HmkGuest"})
            make("mantle.party.HouseholdInvitation", {householdInvitationId: ID, organizationPartyId: ID, memberKindEnumId: "HmkGuest",
                householdBundleId: ID, statusId: "HinvWaiting", tokenHash: "spec-glk", expireDate: later})
            make("mantle.public.PublicSiteInvitation", {publicSiteInvitationId: ID, tokenHash: "spec-glk", expireDate: later})
            make("mantle.party.ExternalAccessCapability", {externalAccessCapabilityId: ID, recordType: "Invoice", recordId: ID,
                scopes: "InvoicePay", tokenHash: "spec-glk", fromDate: now, thruDate: later})
            make("mantle.order.StoreCartAccess", {storeCartAccessId: ID, recoveryTokenHash: "spec-glk"})
            make("mantle.account.payment.Payment", {paymentId: ID, statusId: "PmntProposed", paymentTypeEnumId: "PtInvoicePayment"})
            make("mantle.account.payment.PortalPaymentAttempt", {paymentId: ID, returnKeyHash: "spec-glk", createdDate: now})
            make("mantle.order.StoreCheckout", {storeCheckoutId: ID, returnKeyHash: "spec-glk"})
            make("mantle.work.registration.EventReservation", {eventReservationId: ID, returnKeyHash: "spec-glk"})
            make("mantle.work.calendar.Calendar", {calendarId: ID, calendarName: "Spec calendar"})
            make("mantle.work.calendar.CalendarShare", {calendarShareId: ID, calendarId: ID, permissionEnumId: "CalpFreeBusy",
                publishToken: "spec-glk", fromDate: now})
            make("mantle.work.effort.WorkEffort", {workEffortId: ID, workEffortTypeEnumId: "WetProject", workEffortName: "Spec project"})
            make("mantle.work.effort.WorkEffortSetting", {workEffortId: ID, settingTypeEnumId: "WstIntakeToken", settingValue: "spec-glk"})
            make("mantle.forum.ForumReplyToken", {forumReplyTokenId: ID, tokenHash: "spec-glk", expireDate: later})
            make("mantle.forum.ForumHeldMail", {forumHeldMailId: ID, tokenHash: "spec-glk", statusId: "FhmHeld", expireDate: later})
            make("mantle.public.PublicThemePreview", {publicThemePreviewId: ID, tokenHash: "spec-glk", expireDate: later})
            make("mantle.marketing.contact.ContactListToken", {contactListTokenId: ID, tokenHash: "spec-glk", thruDate: later})
            const counted = run(true)
            const afterCount = works()
            const ended = run(false)
            return {before, counted, afterCount, ended, after: works(), again: run(true),
                unsubscribe: Number(one("mantle.marketing.contact.ContactListToken", {contactListTokenId: ID}).thruDate)}
        } finally {
            ec.transaction.rollback(began, "Spec links rolled back", null)
        }
    },
    then({before, counted, afterCount, ended, after, again, unsubscribe}) {
        KINDS.map(kind => counted[kind].endedCount - before[kind].endedCount).join() == "3,5,5,0"
        Object.values(afterCount).every(Boolean)
        KINDS.every(kind => ended[kind].endedCount == counted[kind].endedCount && ended[kind].failedCount == 0)
        Object.values(after).every(value => !value)
        KINDS.every(kind => again[kind].endedCount == 0)
        unsubscribe == later
    }
})
