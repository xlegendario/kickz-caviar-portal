import test from "node:test";
import assert from "node:assert/strict";

import { alertsFor, answerOf, consignorState, messageFor, runOrderAlertsRound } from "../lib/orderAlerts.js";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const ago = (hours) => new Date(NOW - hours * 3_600_000).toISOString();

const offer = (fields = {}, id = "o1") => ({
  id,
  fields: {
    "Consignment Inventory ID": "inv", "Offer Date": ago(2), "Seller Offer": 600, "Seller ID (Lookup)": ["SE-00633"], ...fields
  }
});
const order = (fields = {}) => ({
  id: "r1",
  fields: {
    "Order ID": "ORD-040496", "Store Name": ["SneakerAsk"], Marketplace: "SneakerAsk", Size: "38", "Selling Price": 671,
    "Shopify Product Name": "Jordan 1", "Sold From": "SE-00633 (asks EUR 600.00)", "Linked Seller Offers": ["o1"],
    "Marketplace Ship By": ago(-50), "Fulfillment Status": "Outsource", ...fields
  }
});
const store = (fields = {}) => order({ Marketplace: undefined, "Sold From": undefined, "Promised Ship By": ago(-10), "Marketplace Ship By": undefined, ...fields });
const denied = (hours = 1) => offer({ "Withdrawn?": true, "Consignor Answer": "Denied", "Consignor Answer At": ago(hours) });

test("a denial just now is told, one from before it was written down is not", () => {
  assert.equal(alertsFor(order(), [denied()], NOW).noConsignor, true);
  assert.equal(alertsFor(order(), [offer({ "Withdrawn?": true })], NOW).noConsignor, false);
  assert.equal(alertsFor(order({ "No Consignor Alert At": ago(1) }), [denied()], NOW).noConsignor, false);
  const before = offer({ "Withdrawn?": true, "Consignor Answer": "Denied", "Consignor Answer At": "2026-12-20T20:30:00Z" });
  assert.equal(alertsFor(order(), [before], Date.parse("2026-12-20T22:00:00Z")).noConsignor, false);
});

test("another holder who can still answer keeps it quiet", () => {
  assert.equal(alertsFor(order(), [denied(), offer({}, "o2")], NOW).noConsignor, false);
});

test("silence counts 24 hours after the question", () => {
  const { state, silent } = consignorState(order(), [offer({ "Offer Date": ago(25) })], NOW);

  assert.equal(state, "gone");
  assert.equal(new Date(silent[0].at).toISOString(), ago(1));
  assert.equal(consignorState(order(), [offer({ "Offer Date": ago(23) })], NOW).state, "waiting");
});

test("a store that has not accepted yet is not our delay", () => {
  const unasked = offer({ "Offer Date": ago(40) });

  assert.equal(consignorState(store(), [unasked], NOW).state, "store");
  assert.equal(alertsFor(store(), [unasked], NOW).deadline, false);
  assert.equal(alertsFor(store(), [offer({ "Offer Date": ago(40), "Consignor Asked At": ago(3) })], NOW).deadline, true);
});

test("an answer from before he was asked again does not count", () => {
  assert.equal(answerOf(offer({ "Consignor Answer": "Denied", "Consignor Answer At": ago(9), "Consignor Asked At": ago(2) })), null);
});

test("the deadline: only inside the last day, never after", () => {
  const at = (hours) => alertsFor(order({ "Marketplace Ship By": ago(-hours) }), [offer()], NOW).deadline;

  assert.equal(at(25), false);
  assert.equal(at(23), true);
  assert.equal(at(-1), false);
  assert.equal(alertsFor(order({ "Marketplace Ship By": undefined }), [], NOW).deadline, false);
});

test("the message names whose price was sold, not the spare", () => {
  const spare = { ...denied(), id: "o2" };
  spare.fields = { ...spare.fields, "Seller ID (Lookup)": ["SE-00001"] };
  const { gone } = consignorState(order(), [spare, denied()], NOW);
  const { title, lines } = messageFor("noConsignor", order(), { gone });

  assert.equal(title, "⚠️ No consignor left: ORD-040496");
  assert.deepEqual(lines, [
    "SneakerAsk · Jordan 1 · 38 · sold for €671",
    "**Responsible:** SE-00633 (asked €600)",
    "**Reason:** Denied",
    "**Ship by:** 24 Dec, 15:00"
  ]);
});

function deps(orders, offers, { fail = false } = {}) {
  const log = { orders: [], offers: [], sent: [] };

  return {
    log,
    listOrders: async () => orders,
    listOffers: async () => offers,
    updateOrder: async (id, fields) => log.orders.push(fields),
    updateOffer: async (id, fields) => log.offers.push(fields),
    send: async (message) => { if (fail) throw new Error("401"); log.sent.push(message.title); }
  };
}

test("one message when both apply, and both are marked", async () => {
  const d = deps([order({ "Marketplace Ship By": ago(-5) })], [denied()]);

  await runOrderAlertsRound(d, { now: NOW });
  assert.equal(d.log.sent.length, 1);
  assert.deepEqual(Object.keys(d.log.orders[0]), ["No Consignor Alert At", "Deadline Alert At"]);
});

test("a message that did not arrive is tried again", async () => {
  const d = deps([order()], [denied()], { fail: true });

  await runOrderAlertsRound(d, { now: NOW });
  assert.equal(d.log.orders.at(-1)["No Consignor Alert At"], null);
});

test("silence is written down; an offer that was not read stops the order", async () => {
  const quiet = deps([order()], [offer({ "Offer Date": ago(25) })]);

  await runOrderAlertsRound(quiet, { now: NOW });
  assert.equal(quiet.log.offers[0]["Consignor Answer"], "No reply");

  const missing = deps([order({ "Linked Seller Offers": ["o1", "o2"] })], [denied()]);

  await runOrderAlertsRound(missing, { now: NOW });
  assert.deepEqual(missing.log.sent, []);
});
