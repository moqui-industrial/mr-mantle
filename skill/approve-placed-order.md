---
name: approve-placed-order
title: Approving a placed order
description: Use when the user approves a placed sales or purchase order, or asks why an order cannot be approved or went on hold when approved.
kind: reference
aliases: [approve the order, approve this order, order approval, approve the po, approve the purchase order, approve the sales order, credit hold, on hold, release the hold, approval date]
services: [mantle.order.OrderServices.approve#Order, mantle.order.OrderServices.release#OrderHold]
risk: confirm
---
An order is approved with `mantle.order.OrderServices.approve#Order`, which the order page's Approve button runs
(Marble's Order › OrderDetail `approveOrder`, and the apps' own order pages). It moves a placed (or processing) order
or one part of it to Approved, after the checks below. Press the button the page shows.

## Steps
1. Open the order and read its status and parts. Approve is offered on a Placed, Processing or Held order to a user
   who may approve it; an Open order is placed first (its own step, never in the same write).
2. A page that shows Approve Warnings lists what to look at first; say them and let the user decide on Approve Order
   Anyway.
3. Approve: `do Approve` (a part's own Approve for one part). Where no order page is open, an app that offers the tool
   `order_approve` (BOSS) runs the same service with `orderId` (and `orderPartSeqId` for one part). It writes: the user
   approves the card.
4. Leave `approvedDate` out unless the user named a time: the service sets it to now. A named time is sent as
   `YYYY-MM-DD HH:mm`; the word `now` is not a timestamp.
5. Read the result, not only that it ran:
   - `creditHeld` true: the customer's credit policy put the order (or the part) on a Credit hold instead; it is not
     approved. Say the warning it gave and `orderHoldReasonId`.
   - `creditWarning`: approved, with that warning; say it.
   - `heldPartSeqIds`: on an order of several parts, these parts were held and the others approved.

## Held orders
- An order or part with an open hold reason is not approved: the service answers `ORDER_HOLD_OPEN`. The hold is
  released instead, with the release the page shows (`release#OrderHold` with the reason and a comment the user gives; the
  tool `order_release_hold` where an app offers it);
  the order then goes back to the status the reason names, and is approved after that if it still needs it.
- A release needs the permission the reason's type names; a Credit or Payment hold is released through its own owner
  (credit or payment), not as a manual hold.

## Permissions
- A sales or internal order needs `ORDER_APPROVE`; a seller whose Sales policy requires approval needs
  `SALES_ORDER_APPROVE` in the approver's scope and a current decision of each Sales order rule the order meets.
- A purchase order needs `PURCHASE_ORDER_APPROVE` (or `ORDER_APPROVE` when the buying organization has no approval gate);
  with the gate on, an approval decision for the order's revision first.
- A refusal is the answer: say what it names and who could approve; never look for another way to approve.
