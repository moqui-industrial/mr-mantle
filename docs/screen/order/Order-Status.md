## Order Status Reference

Each heading is the word the IronStone BOSS apps show for the status (a sales quote, a sales order and a purchase order
each have their own), then after the dot the status's description, which Marble's screens show; one word is the same in both.

### Main Status Flow

#### Draft · Open (Tentative)

The initial status for most orders. Orders in this status may be changed by Customer or by Vendor. A quote is a draft
too while it is being revised.

#### Requested · Quote Requested by Customer

An order in this status is a request for a quote. This is an alternative to going directly from Draft to Awaiting
approval.

From this status a Customer may place an order, or a Vendor may propose a quote to be accepted (placed) by Customer.

#### Proposed · Quote Proposed by Vendor

This status means the order is a quote proposed by Vendor, but not yet accepted (placed) by Customer. A supplier's quote
in Purchasing reads Quoted.

#### Awaiting approval · Placed by Customer

The order is placed by the Customer, or on behalf of Customer at the Customer's request. A sales quote placed by its
acceptance reads Accepted.

A sales order in this status is generally not editable by a Customer, but may be changed by Vendor (for sales orders).

For purchase orders this means the order has been placed by a buyer but is awaiting approval before sending to Vendor.

#### Approved

An order in this status has been approved by the vendor for fulfillment. In this status one or more shipments may be created for
items on the order.

An approved sales order's lines, ship-to and terms change by a proposed change, and Warehouse moves it to another facility. How
it is handled (its priority, dates and instructions) may be changed directly, and once some of it has shipped what is left may
be cancelled. Fulfilled quantities may not be cancelled but may be returned.
For partially fulfilled orders if unfulfilled quantities are cancelled or removed the order will go to the Completed status.

More detailed information about partial fulfillment is tracked per item by quantity.

#### Sent

Generally used only for purchase orders (Customer is an Internal Organization) to denote that the order has been sent to Vendor.

#### Completed

An order, or part of an order, goes into this status once all quantities of all items have been fulfilled.

### Other Statuses

#### Processing

This is an interim status between Awaiting approval and Approved used only when an order has started review and
processing for approval.

#### On hold · Held

Use this status to hold an order after it has been placed and before it is Approved. An order held only for a change (a
purchase order's revision or a sales order's change) reads In revision.

#### Rejected · Rejected by Vendor

Rejected by Vendor.

#### Cancelled · Cancelled by Customer

The order was cancelled, by the customer or the seller. A sales quote cancelled by the customer's decline reads Declined,
and one the seller withdrew (never placed and not declined) reads Withdrawn; a supplier's quote cancelled when its RFQ closed reads Not awarded.

#### Wish List

A special status for orders that represent a wish list. Orders in this status do not typically change status.

#### Gift Registry

A special status for orders that represent a gift registry list. Orders in this status do not typically change status.
