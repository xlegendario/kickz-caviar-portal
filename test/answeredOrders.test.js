import test from "node:test";
import assert from "node:assert/strict";

import { everyoneSaidNo, sendAnsweredOrdersToOutsource, waitsOnConsignors } from "../lib/answeredOrders.js";

const NOW = Date.parse("2026-12-20T18:00:00Z");
const EARLIER = "2026-12-20T08:15:00Z";

const offer = (fields = {}) => ({
  fields: { "Consignment Inventory ID": "inv", "Offer Date": EARLIER, "Withdrawn?": true, ...fields }
});
const order = (fields = {}) => ({
  id: "rec1",
  fields: {
    "Order ID": "ORD-040496",
    Marketplace: "SneakerAsk",
    "Fulfillment Status": "SneakerAsk Processing",
    "Linked Seller Offers": ["a"],
    ...fields
  }
});

test("the only holder said no: nobody is left to wait for", () => {
  assert.equal(everyoneSaidNo([offer()], NOW), true);
});

test("one holder still deciding keeps the order where it is", () => {
  assert.equal(everyoneSaidNo([offer(), offer({ "Withdrawn?": undefined })], NOW), false);
});

test("nobody asked, or only a regular seller's offer, is not a no", () => {
  assert.equal(everyoneSaidNo([], NOW), false);
  assert.equal(everyoneSaidNo([offer({ "Consignment Inventory ID": "" })], NOW), false);
});

test("a refusal while the others are still being asked waits a moment", () => {
  const justNow = new Date(NOW - 60000).toISOString();

  assert.equal(everyoneSaidNo([offer({ "Offer Date": justNow })], NOW), false);
});

test("claims, the Asia partner, running purchases and store orders are left alone", () => {
  assert.equal(waitsOnConsignors(order().fields), true);
  assert.equal(waitsOnConsignors(order({ "Fulfillment Status": "APLUG Processing", Marketplace: "APLUG" }).fields), true);

  for (const status of ["Claim Processing", "Dewu Processing", "StockX Processing", "GOAT Processing", "Outsource", "Pending"]) {
    assert.equal(waitsOnConsignors(order({ "Fulfillment Status": status }).fields), false, status);
  }

  assert.equal(waitsOnConsignors(order({ "Linked Inventory Unit": ["u"] }).fields), false);
  assert.equal(waitsOnConsignors(order({ Marketplace: undefined }).fields), false);
});

function deps({ fresh = order(), readOffer = async () => offer() } = {}) {
  const sent = [];

  return {
    sent,
    listOrders: async () => [order()],
    readOrder: async () => fresh,
    readOffer,
    toOutsource: async (id) => sent.push(id)
  };
}

test("the order goes to Outsource", async () => {
  const d = deps();

  await sendAnsweredOrdersToOutsource(d, { now: NOW });
  assert.deepEqual(d.sent, ["rec1"]);
});

test("a pair that landed on it meanwhile stops the move", async () => {
  const d = deps({ fresh: order({ "Linked Inventory Unit": ["u"] }) });

  await sendAnsweredOrdersToOutsource(d, { now: NOW });
  assert.deepEqual(d.sent, []);
});

test("an offer that cannot be read is not counted as a no", async () => {
  const d = deps({ readOffer: async () => { throw new Error("429"); } });

  await sendAnsweredOrdersToOutsource(d, { now: NOW });
  assert.deepEqual(d.sent, []);
});
