---
name: address-entry
title: Entering a postal address with country and state
description: Use when the user enters a postal address and you set its country, state or province, on a form or in a service call.
kind: reference
aliases: [postal address, shipping address, billing address, street address, country, state, province, state code, geo, geoid, zip code, postal code]
services: [mantle.party.ContactServices.store#PartyContactInfo]
---
A postal address's country and state are `moqui.basic.Geo` keys, not codes or names: `countryGeoId` is the country's
`geoId` (`USA`, `CAN`, `GBR`) and `stateProvinceGeoId` the state's or province's `geoId` (`USA_OR` for Oregon,
`CAN_ON` for Ontario). The two-letter `geoCodeAlpha2` (`US`, `OR`) is a different column, and a key of the wrong kind
fails the foreign key and saves nothing.

## On a screen
1. `set` the country first: the State drop-down depends on it and lists only that country's states.
2. Then `set` the state by its name (`Oregon`) or its key (`USA_OR`), in the same call or the next. A drop-down takes a
   label or a value; the label (`OR - Oregon`) is display text, the value saved is the key.
3. Leave the state empty for a country the form offers none for. Fill `Address 1`, `City` and `Postal Code` as given.

## In a service call
1. Look the keys up before the call: `data entity=moqui.basic.Geo where={"geoName": "Oregon"}` (or
   `{"geoCodeAlpha2": "OR"}`), and take the `geoId` of the row whose type is a state or province (`GEOT_STATE`,
   `GEOT_PROVINCE`) of the country: its key starts with the country's (`USA_`). A country is
   `{"geoTypeEnumId": "GEOT_COUNTRY", "geoName": "Canada"}`.
2. A form's states list comes from its `getGeoCountryStates` transition, which takes the query `countryGeoId` (it maps
   it to the service's `geoId`; a `geoId` query leaves the list empty) and answers `resultList[].geoId`.
3. Pass `countryGeoId` and `stateProvinceGeoId` with those keys; the same holds for every lookup: the value is the
   option's key (`partyId`, `productId`, `facilityId`), never its label or a pseudo id.

## Do not
- Build a key from a name or a code (`USA_` plus `OR`): read it from the drop-down or `data`.
- Pick between two matches (Georgia the state, Georgia the country): ask.
