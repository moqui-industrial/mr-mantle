# Screen documents

Reference notes on Mantle's records, written for the people who use the screens that show them. An application
attaches one to a screen with a `moqui.screen.ScreenDocument` row (screenLocation, docIndex, docLocation, docTitle);
the screen's help button lists it and opens it in a dialog, on that screen and on its subscreens.

| File | What it explains |
|---|---|
| [order/Order-Status.md](order/Order-Status.md) | Order statuses, sales and purchase |
| [order/Order-Roles-Parts.md](order/Order-Roles-Parts.md) | The parties of an order and its parts |
| [account/Invoice-Status.md](account/Invoice-Status.md) | Invoice statuses, outgoing (receivable) and incoming (payable) |
| [account/Payment-Status.md](account/Payment-Status.md) | Payment statuses |
| [account/GL-Account-Class.md](account/GL-Account-Class.md) | The classes of GL accounts |
| [shipment/Shipment-Status.md](shipment/Shipment-Status.md) | Shipment statuses, incoming and outgoing |

Marble ERP's rows are in mr-marble's `data/SimpleScreensSetupData.xml`, IronStone BOSS's in mr-boss's
`data/BossScreenDocumentData.xml`.

A document here:

- is for the person using the screen: what a status, role or field means and the usual flow, with no entity, service
  or code names;
- covers both directions where the record has them (sales and purchase, receivable and payable, incoming and
  outgoing), since one screen often shows both;
- starts with an `##` heading, and has no relative links, images or Mermaid diagrams: the dialog shows the document's
  HTML with no base address.
