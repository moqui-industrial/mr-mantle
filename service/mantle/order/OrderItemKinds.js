// The kinds of an order's lines, which its totals add up by (get#OrderTotals; mr-moqui plans/archive/Big-Reviews1.md 3.6): tax,
// shipping, a discount (a promotion's line or a discount type) and a product (any other line). One list of each for every
// module that groups lines.
const taxTypes = ["ItemSalesTax", "ItemVatTax"]
const discountTypes = ["ItemDiscount", "ItemDiscountAppease", "ItemPromoDiscount", "ItemCouponCredit"]
const shippingType = "ItemShipping"
// tax, shipping, discount or product
function kindOf(item) {
    if (taxTypes.includes(item.itemTypeEnumId)) return "tax"
    if (item.itemTypeEnumId === shippingType) return "shipping"
    if (item.isPromo === "Y" || discountTypes.includes(item.itemTypeEnumId)) return "discount"
    return "product"
}
;({taxTypes, discountTypes, shippingType, kindOf})
