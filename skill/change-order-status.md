---
name: change-order-status
title: Changing an order's status
description: Use when the user changes an order's status: places, holds, cancels, closes, completes, sends or un-approves it, or asks what status comes next.
kind: reference
aliases: [order status, change the status, change status, place the order, hold the order, cancel the order, close the order, complete the order, un-approve, status flow, status transition, next status]
services: [mantle.order.OrderServices.update#OrderStatus, mantle.order.OrderServices.place#Order, mantle.order.OrderServices.cancel#Order]
risk: confirm
---
An order's status (and each part's) moves only along its status flow, through the buttons the order's page shows for
the status it is in (Marble's Order › OrderDetail: Place, Approve, Hold, Un-approve, Order Sent, Close Order, Propose
Quote and the others). Each button runs the service that checks and records that move. Never invent a `statusId` or
set one directly.

## Steps
1. Open the order's page and read its status. The buttons it shows are the moves this user may make now; a move it does
   not show is not open (wrong status, a missing permission, a warning to answer first).
2. Press the one the user asked for: `do Place`, `do Hold`, `do Close Order`. A button with a confirm or a warnings
   dialog shows it: say what it says, and press its choice (`do Yes`, `do Place Order Anyway`) only when the user agrees.
3. Each is a write the user approves, one at a time. Read the answer: the new status, or the message that refused it.
4. With no screen: read the moves from the status flow,
   `data entity=moqui.basic.StatusFlowTransition where={"statusFlowId": "Default", "statusId": "<current>"}`, and the
   statuses with `data entity=moqui.basic.StatusItem where={"statusTypeId": "OrderHeader"}`; then run the named service
   for that move (`place#Order`, `approve#Order`, `cancel#Order`), not `update#OrderStatus` with a status you chose.

## Which move
- Open → Placed: Place. Placing a sales order and approving it are separate steps the user confirms each.
- Placed or Processing → Approved: Approve (the `approve-placed-order` skill). Approved → Placed: Un-approve,
  for a purchase order only. Nobody takes a sales order's approval back: it changes by a proposed change (Propose
  change; `mantle.order.OrderChangeServices.propose#OrderChange`), so offer that when the user wants to edit it.
- → Held: Hold. A hold with a reason is released, not approved (see `approve-placed-order`).
- Close Order (`cancel#Order`): with nothing shipped the order is cancelled; partly shipped, each item is cut to what
  shipped and the order is completed. Its dialog lists what would be cancelled; say it first.
- A part of an order moves on its own with the part's buttons (Place Part, Approve Part).

## Do not
- Change the status of a different order or part than the one the user named.
- Cancel, close or reject on your own reading of the order: those are the user's decisions.
