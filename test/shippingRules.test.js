import test from "node:test";
import assert from "node:assert/strict";
import {
  shippingRoute,
  createShippingRules,
  inboundBatchCode,
  belongsToSeller,
  orderSupplier,
  labelAction
} from "../lib/shippingRules.js";

const rares = { upsOwnOnly: true, dpdOwnOnly: true };
const domi = { upsOwnOnly: true, dpdOwnOnly: false };

test("the same rule as the listing sync", () => {
  assert.equal(shippingRoute({}, { madeBy: "Them", carrier: "UPS" }).route, "direct");
  assert.equal(shippingRoute(rares, { madeBy: "Us", viaAllowed: true }).route, "via_warehouse");
  assert.equal(shippingRoute(rares, { madeBy: "Them", carrier: "UPS", viaAllowed: false }).route, "blocked");
  assert.deepEqual(shippingRoute(domi, { madeBy: "Them", carrier: "DPD" }), { route: "direct", carriers: ["DPD"] });
  assert.equal(shippingRoute(domi, { madeBy: "Them", carrier: "UPS", viaAllowed: true }).route, "via_warehouse");
});

test("a store that asked for one carrier on our labels gets only that one (APLUG: UPS)", () => {
  const aplug = { madeBy: "Us", carrier: "UPS" };

  assert.deepEqual(shippingRoute(domi, { madeBy: "Us" }, { dpdReachable: true }).carriers, ["DPD"]);
  assert.equal(shippingRoute(domi, aplug, { dpdReachable: true }).route, "blocked");
  assert.deepEqual(shippingRoute({ ...domi, editUps: true }, aplug, { dpdReachable: true }), {
    route: "direct",
    carriers: ["UPS"],
    editSender: true
  });
});

function fakeAirtable({ sellers, merchants, countries }) {
  return (table) => ({
    select: () => ({ all: async () => (table === "Sellers" ? sellers : table === "Routing" ? countries || [] : []) }),
    find: async (id) => {
      const row = merchants[id];
      if (!row) throw new Error("not found");
      return { id, fields: row };
    }
  });
}

test("routeForOrder: a restricted claimer on bol goes via the warehouse, a received pair is direct", async () => {
  const rules = createShippingRules({
    airtable: fakeAirtable({
      sellers: [
        { id: "recRares", fields: { "Seller ID": "SE-00814", "Country Code": "RO", "UPS Own Sender Only?": true, "DPD Own Sender Only?": true } }
      ],
      merchants: { recBol: { "Label Made By": "Us", "Via Warehouse Allowed?": true } }
    }),
    sellersTable: "Sellers",
    merchantsTable: "Merchants",
    dpdForCountry: async () => false
  });

  const order = { Client: ["recBol"], "Linked Seller ID": ["recRares"] };

  assert.equal((await rules.routeForOrder(order)).route, "via_warehouse");
  assert.equal((await rules.routeForOrder({ ...order, "Inbound Status": "Received" })).route, "direct");
  assert.equal((await rules.routeForOrder({ ...order, "Linked Seller ID": ["recOwn"] })).route, "direct");
  assert.equal(
    (await rules.routeForOrder({ Client: ["recBol"], "Claimed Seller ID": ["recRares"] })).route,
    "via_warehouse"
  );
});

test("batch codes and ownership", () => {
  assert.equal(inboundBatchCode("SE-00814", new Date(Date.UTC(2026, 11, 10, 14, 32))), "IB-SE00814-1012-1432");

  const fields = { "Final Offer Seller ID": ["SE-00814"], "Linked Seller ID": ["recRares"], "Claimed Seller ID": [] };

  assert.deepEqual(orderSupplier(fields), { recordId: "recRares", sellerId: "" });
  assert.equal(belongsToSeller(fields, { recordId: "recRares", sellerId: "SE-00814" }), true);
  assert.equal(belongsToSeller(fields, { recordId: "recX", sellerId: "SE-00035" }), false);
});

test("the country decides: a new Hungarian seller cannot post a store's UPS label", async () => {
  const rules = createShippingRules({
    airtable: fakeAirtable({
      sellers: [{ id: "recNewHu", fields: { "Seller ID": "SE-00999", "Country Code": "HU" } }],
      countries: [{ id: "recHU", fields: { "Country Code": "HU", "UPS Own Sender Only?": true } }],
      merchants: {
        recMadonnina: { "Label Made By": "Them", "Label Carrier": "UPS", "Via Warehouse Allowed?": true },
        recGenky: { "Label Made By": "Them", "Label Carrier": "Label Routing", "Via Warehouse Allowed?": true }
      }
    }),
    sellersTable: "Sellers",
    merchantsTable: "Merchants",
    routingTable: "Routing",
    dpdForCountry: async (c) => c === "HU"
  });

  const base = { "Linked Seller ID": ["recNewHu"] };

  assert.equal((await rules.routeForOrder({ ...base, Client: ["recMadonnina"] })).route, "via_warehouse");
  assert.deepEqual((await rules.routeForOrder({ ...base, Client: ["recGenky"] })).carriers, ["DPD"]);
});

test("the seller who has the order counts, not a stale lowest offer", async () => {
  const { belongsToSeller, orderSupplier } = await import("../lib/shippingRules.js");
  const fields = {
    "Final Offer Seller ID": ["SE-00035", "SE-00569"],
    "Claimed Seller ID": ["recBas"],
    "Linked Seller ID": ["recBas"]
  };
  assert.deepEqual(orderSupplier(fields), { recordId: "recBas", sellerId: "" });
  assert.deepEqual(orderSupplier({ "Linked Seller ID": ["recMateo"], "Final Offer Seller ID": ["SE-00035"] }), { recordId: "recMateo", sellerId: "" });
  assert.equal(belongsToSeller(fields, { recordId: "recDomi", sellerId: "SE-00035" }), false);
  assert.equal(belongsToSeller(fields, { recordId: "recBas", sellerId: "SE-00569" }), true);
  assert.equal(belongsToSeller({ "Final Offer Seller ID": ["SE-00035"] }, { recordId: "recDomi", sellerId: "SE-00035" }), false);
  assert.equal(belongsToSeller({ "Linked Seller ID": ["recDomi"], "Claimed Seller ID": ["recBas"] }, { recordId: "recDomi", sellerId: "SE-00035" }), true);
});

test("suppliersNotDirect: who has to go through the warehouse for a store we label for", async () => {
  const rules = createShippingRules({
    airtable: fakeAirtable({
      sellers: [
        { id: "recRares", fields: { "Seller ID": "SE-00814", "Country Code": "RO" } },
        { id: "recDomi", fields: { "Seller ID": "SE-00035", "Country Code": "HU" } },
        { id: "recJiri", fields: { "Seller ID": "SE-00835", "Country Code": "CZ" } }
      ],
      merchants: {},
      countries: [
        { fields: { "Country Code": "RO", "UPS Own Sender Only?": true, "DPD Own Sender Only?": true } },
        { fields: { "Country Code": "HU", "UPS Own Sender Only?": true } },
        { fields: { "Country Code": "CZ", "UPS Own Sender Only?": true } }
      ]
    }),
    sellersTable: "Sellers",
    merchantsTable: "Merchants",
    routingTable: "Routing",
    dpdForCountry: async (country) => country === "HU"
  });

  // DPD reaches Hungary, so Domi stays; the other two do not.
  const hidden = await rules.suppliersNotDirect({ "Label Made By": "Us", "Via Warehouse Allowed?": true });
  assert.deepEqual([...hidden].sort(), ["recJiri", "recRares"]);
});

test("suppliersNotDirect: nobody, once their UPS labels get their own address", async () => {
  const rules = createShippingRules({
    airtable: fakeAirtable({
      sellers: [{ id: "recRares", fields: { "Seller ID": "SE-00814", "Country Code": "RO" } }],
      merchants: { recWoovin: { "Label Made By": "Them", "Label Carrier": "DPD", "Via Warehouse Allowed?": true } },
      countries: [
        {
          fields: {
            "Country Code": "RO",
            "UPS Own Sender Only?": true,
            "DPD Own Sender Only?": true,
            "Edit UPS Sender?": true
          }
        }
      ]
    }),
    sellersTable: "Sellers",
    merchantsTable: "Merchants",
    routingTable: "Routing",
    dpdForCountry: async () => false
  });

  assert.deepEqual([...(await rules.suppliersNotDirect({ "Label Made By": "Us" }))], []);

  // DPD stays a label he cannot post.
  const order = { Client: ["recWoovin"], "Linked Seller ID": ["recRares"] };
  assert.equal((await rules.routeForOrder(order)).route, "via_warehouse");
});

test("labelAction: what happens to a label that came in", () => {
  const edited = { ...rares, sellerId: "SE-00814", editUps: true };

  assert.equal(labelAction(null, "UPS"), "send");
  assert.equal(labelAction(domi, "DPD"), "send");
  assert.equal(labelAction(domi, "UPS"), "hold");
  assert.equal(labelAction(edited, "UPS"), "edit");
  assert.equal(labelAction(edited, "UPS", "SE-00814"), "send");
  assert.equal(labelAction(edited, "UPS", "SE-00035"), "edit");
  assert.equal(labelAction(edited, "DPD"), "hold");
  assert.equal(labelAction({ ...edited, editUps: false }, "UPS", "SE-00814"), "hold");
});

test("upsSenderForOrder: every country that is ticked, required only where UPS stops the parcel", async () => {
  const sellers = {
    recRares: { "Seller ID": "SE-00814", "Country Code": "RO" },
    recSpain: { "Seller ID": "SE-00100", "Country Code": "ES" },
    recFrance: { "Seller ID": "SE-00101", "Country Code": "FR" },
    recHere: { "Seller ID": "SE-00781", "Country Code": "ES" }
  };
  const rules = createShippingRules({
    airtable: fakeAirtable({
      sellers: [{ id: "recRares", fields: sellers.recRares }],
      merchants: sellers,
      countries: [
        { id: "ro", fields: { "Country Code": "RO", "UPS Own Sender Only?": true, "Edit UPS Sender?": true } },
        { id: "es", fields: { "Country Code": "ES", "Edit UPS Sender?": true } },
        { id: "fr", fields: { "Country Code": "FR" } }
      ]
    }),
    sellersTable: "Sellers",
    merchantsTable: "Merchants",
    routingTable: "Routing",
    dpdForCountry: async () => false
  });
  const sender = (id) => rules.upsSenderForOrder({ "Linked Seller ID": [id] });

  assert.deepEqual(await sender("recRares"), { recordId: "recRares", sellerId: "SE-00814", required: true });
  assert.deepEqual(await sender("recSpain"), { recordId: "recSpain", sellerId: "SE-00100", required: false });
  assert.equal(await sender("recFrance"), null);
  assert.equal(await sender("recHere"), null);
  assert.equal(await rules.upsSenderForOrder({}), null);
});
