---
name: contact-info
title: Adding or changing contact info
description: Use when the user adds or changes a phone number, an email address or a postal address of a customer, supplier, person or organization.
kind: reference
aliases: [contact info, contact details, phone number, telephone, mobile number, email address, e-mail, postal address, mailing address, add a phone, change the email, update contact, contact mech, purpose]
services: [mantle.party.ContactServices.store#PartyContactInfo, mantle.party.ContactServices.get#PartyContactInfo]
risk: confirm
---
Mantle keeps a party's phone numbers, email addresses and postal addresses as contact mechs, each linked to the party
with a purpose. One service stores them all: `mantle.party.ContactServices.store#PartyContactInfo`, which a party's
Contact Info form calls (Marble's Party › EditParty › Update Contact Info, and the apps' own contact forms). Use that
form on the party's screen; where none is open, an app that offers the tool `party_store_contact_info` (BOSS) runs the
same service, one kind of contact a call.

## Steps
1. Find the party first (its page, or the app's party search) and use its `partyId`, which the service requires. It
   changes a party only for a user with the right to it: their own party; another user's account only with
   `ADMIN_IDENTITY_MANAGE`; an internal organization with `ADMIN_SETTINGS_MANAGE` in it; any other party the permission of
   its role (a customer's `SALES_ACCOUNT_EDIT`, a supplier's `SUPPLIER_PROFILE_EDIT`) or `CONTACT_ADMIN`. It changes no
   order or shipment: an order's ship-to is Order Detail's, a shipment's address Shipment Detail's.
2. Read what it has on the party's page: its current phone, email and address by purpose.
   An employee's home and mobile phone, home address and, beside a work one, primary email show only to them and HR;
   for anyone else the page leaves them out, which does not mean there is none.
   To change one, pass its id (`telecomContactMechId`, `emailContactMechId`, `postalContactMechId`), which must be one the
   party has (`PARTY_CONTACT_UNAVAILABLE` otherwise: read the party's own again); with no id a new one is created, and `replaceByPurpose: true` replaces the one of that purpose instead.
3. Send the purpose with each kind, or the new contact is not linked to the party for anything:
   `telecomContactMechPurposeId`, `emailContactMechPurposeId`, `postalContactMechPurposeId`. Use the default the form
   shows; with none, `PhonePrimary`, `EmailPrimary` and `PostalPrimary`. Others (`PhoneMobile`, `PhoneWork`,
   `EmailBilling`, `PostalShippingDest`, `PostalBilling`) only when the user names that use. They are
   `ContactMechPurpose` keys; read them with `data entity=mantle.party.contact.ContactMechPurpose` if unsure.
4. A phone written as one string is split into three fields:
   - `countryCode`: digits only, `1` (a leading `+` is refused);
   - `areaCode`: digits, `503`;
   - `contactNumber`: the subscriber number, `555-0148` (digits with `-`, `.` or spaces);
   - `telecomExtension` only when the user gave one.
   For `+44 20 7946 0958`: `44`, `20`, `7946 0958`. Ask when the country is not clear from the number or the party.
5. An email goes in `emailAddress`; it must be a valid address. A web site goes in `webAddress` with
   `webContactMechPurposeId` `WebUrlPrimary`.
6. A postal address: `address1`, `address2`, `city`, `postalCode`, `countryGeoId` and `stateProvinceGeoId`, with the
   keys the `address-entry` skill says (`USA`, `USA_OR`; never `US`, `OR` or `Oregon`). Add `toName` or `attnName`
   only when given.
7. It writes: the user approves it. Read the result: the ids it returns are the contact mechs to use next.

## Do not
- Guess a missing piece (an area code, a postal code, the state): ask.
- Put two phones or two emails in one call; store each, one write at a time.
- Store contact details the user gave for one purpose (a delivery) as the party's primary without asking.
