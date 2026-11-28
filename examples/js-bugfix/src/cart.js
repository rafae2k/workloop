// Cart totals in cents.
export function lineTotal(item) {
  return item.priceCents * item.qty;
}

export function cartTotal(items, discountPercent = 0) {
  const subtotal = items.reduce((sum, item) => sum + lineTotal(item), 0);
  const discount = Math.round(subtotal * discountPercent) / 100;
  return subtotal - discount;
}
