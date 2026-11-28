import { test } from "node:test";
import assert from "node:assert/strict";
import { cartTotal, lineTotal } from "../src/cart.js";

test("line total", () => {
  assert.equal(lineTotal({ priceCents: 250, qty: 2 }), 500);
});

test("cart total without discount", () => {
  assert.equal(
    cartTotal([
      { priceCents: 250, qty: 2 },
      { priceCents: 100, qty: 1 },
    ]),
    600,
  );
});
