// lib/orderAlerts.js
//
// Two messages to us about orders sold on our stock that have no pair:
//   - no consignor is left: everyone asked denied, or said nothing for a day
//   - less than 24 hours until it has to ship
//
// Once an order falls back to Outsource it looks like any other open order,
// while a marketplace fines us when it is late and a store was promised 48
// hours. Each order gets each message once ("No Consignor Alert At" and
// "Deadline Alert At" on the order).
//
// The same round writes down who stayed silent. Denied and refused are
// written by denyConsignmentSellerOffer at the moment itself.

export const ANSWER = { denied: "Denied", supplier: "Refused by supplier", silent: "No reply" };

const HOUR = 3_600_000;
export const REPLY_HOURS = 24;
export const DEADLINE_HOURS = 24;

// An answer older than this is history (a backlog, or the service was down),
// not something to wake anyone up for.
const FRESH_HOURS = 12;
// Nothing from before these messages existed (Dario: no messages after the fact).
const ALERTS_FROM = Date.parse("2026-12-20T21:00:00Z");
const MAX_PER_ROUND = 10;

const text = (value) => {
  const one = Array.isArray(value) ? value[0] : value;

  return String(one?.name ?? one ?? "").trim();
};
const when = (value) => {
  const at = Date.parse(text(value));

  return Number.isFinite(at) ? at : null;
};
const linked = (value) => (Array.isArray(value) ? value : []);

// Null for an offer that was never put to the consignor: on a store order he
// is only asked after the store accepts. A marketplace order asks at once.
export function askedAt(offer, isMarketplace) {
  const f = offer.fields || {};

  return when(f["Consignor Asked At"]) ?? (isMarketplace ? when(f["Offer Date"]) : null);
}

// The answer that counts now. One from before he was asked again does not.
export function answerOf(offer) {
  const f = offer.fields || {};
  const answer = text(f["Consignor Answer"]);
  const at = when(f["Consignor Answer At"]);
  const asked = when(f["Consignor Asked At"]);

  if (answer && !(asked !== null && at !== null && at < asked)) return { answer, at };

  // A denial from before the answer was written down.
  return f["Withdrawn?"] === true ? { answer: ANSWER.denied, at: null } : null;
}

/*
 * state: "nobody"  no consignor was asked or offered
 *        "store"   our offer lies with the store, it is their move
 *        "waiting" a consignor can still answer in time
 *        "gone"    everyone who was asked let it go
 */
export function consignorState(order, offers, now = Date.now()) {
  const isMarketplace = Boolean(text(order.fields?.Marketplace));
  const ours = offers.filter((offer) => text(offer.fields?.["Consignment Inventory ID"]));

  if (!ours.length) return { state: "nobody", silent: [], gone: [] };

  const silent = [];
  const gone = [];
  let waiting = 0;
  let unasked = 0;

  for (const offer of ours) {
    const answer = answerOf(offer);

    if (answer) {
      gone.push({ offer, ...answer });
      continue;
    }

    const asked = askedAt(offer, isMarketplace);

    if (asked === null) {
      if (text(offer.fields["Consignment Confirm Message ID"])) waiting += 1;
      else unasked += 1;
    } else if (now - asked >= REPLY_HOURS * HOUR) {
      const entry = { offer, answer: ANSWER.silent, at: asked + REPLY_HOURS * HOUR };

      silent.push(entry);
      gone.push(entry);
    } else {
      waiting += 1;
    }
  }

  const state = waiting ? "waiting" : gone.length ? (unasked ? "open" : "gone") : "store";

  return { state, silent, gone };
}

export const deadlineOf = (fields = {}) =>
  when(fields["Marketplace Ship By"]) ?? when(fields["Promised Ship By"]);

// Which messages this order needs. Pure, for the tests.
export function alertsFor(order, offers, now = Date.now()) {
  const f = order.fields || {};
  const { state, gone, silent } = consignorState(order, offers, now);
  const deadline = deadlineOf(f);
  const soon = deadline !== null && deadline > now && deadline - now <= DEADLINE_HOURS * HOUR;
  const lastAnswer = Math.max(...gone.map((entry) => entry.at ?? 0), 0);

  return {
    silent,
    gone,
    noConsignor: !text(f["No Consignor Alert At"]) && state === "gone" && now - lastAnswer <= FRESH_HOURS * HOUR &&
      lastAnswer >= ALERTS_FROM,
    deadline: !text(f["Deadline Alert At"]) && soon && state !== "store",
    soon
  };
}

const euro = (value) => {
  const n = Number(Array.isArray(value) ? value[0] : value);

  return Number.isFinite(n) && n > 0 ? `€${n.toFixed(2).replace(/\.00$/, "")}` : "";
};

const moment = (at) =>
  at === null
    ? "unknown"
    : new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Amsterdam", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
      }).format(new Date(at));

// Whose price the sale was made on: "Sold From" on a marketplace order, the
// cheapest one asked on a store order. The others were only spares.
export function responsibleFor(order, gone) {
  const soldFrom = text(order.fields?.["Sold From"]);
  const match = soldFrom.match(/^(SE-\d+)\s*(?:\(asks EUR ([\d.]+)\))?/);
  const sellerOf = (entry) => text(entry.offer.fields["Seller ID (Lookup)"]);

  if (match) {
    return { seller: match[1], asked: euro(match[2]), entry: gone.find((entry) => sellerOf(entry) === match[1]) || null };
  }

  if (soldFrom) return { seller: "", source: soldFrom, entry: gone[0] || null };

  const price = (entry) => Number(entry.offer.fields["Seller Offer"]) || Infinity;
  const entry = [...gone].sort((a, b) => price(a) - price(b))[0] || null;

  return entry ? { seller: sellerOf(entry), asked: euro(entry.offer.fields["Seller Offer"]), entry } : { seller: "", entry: null };
}

export function messageFor(kind, order, { gone }) {
  const f = order.fields || {};
  const { seller, asked, source, entry } = responsibleFor(order, gone);
  const price = euro(f["Selling Price"]);
  const reason = entry ? (entry.answer === ANSWER.silent ? "No reply within 24 hours" : entry.answer) : "";

  return {
    topic: "orders",
    title: kind === "deadline"
      ? `⏰ Less than 24h left, still no pair: ${text(f["Order ID"])}`
      : `⚠️ No consignor left: ${text(f["Order ID"])}`,
    lines: [
      [text(f["Store Name"]), text(f["Shopify Product Name"]) || text(f["Product Name"]), text(f.Size), price && `sold for ${price}`]
        .filter(Boolean).join(" · "),
      seller && `**Responsible:** ${seller}${asked ? ` (asked ${asked})` : ""}`,
      source && `**Sold on:** ${source}`,
      (seller || reason) && `**Reason:** ${reason || "No answer yet"}`,
      `**Ship by:** ${moment(deadlineOf(f))}`
    ].filter(Boolean)
  };
}

export const ORDER_ALERT_FIELDS = [
  "Order ID", "Store Name", "Shopify Product Name", "Product Name", "Size", "Selling Price", "Fulfillment Status",
  "Marketplace", "Marketplace Ship By", "Promised Ship By", "Sold From", "Linked Seller Offers",
  "No Consignor Alert At", "Deadline Alert At"
];

export const OFFER_ALERT_FIELDS = [
  "Consignment Inventory ID", "Consignment Confirm Message ID", "Withdrawn?", "Offer Date", "Seller Offer",
  "Seller ID (Lookup)", "Consignor Asked At", "Consignor Answer", "Consignor Answer At"
];

export const ORDER_ALERT_FORMULA =
  "AND({Linked Inventory Unit} = '', OR({Marketplace} != '', {Promised Ship By} != ''), " +
  "OR({Fulfillment Status} = 'Pending', {Fulfillment Status} = 'Outsource', RIGHT({Fulfillment Status} & '', 11) = ' Processing'))";

/*
 * One round. deps: listOrders(), listOffers(ids), updateOrder(id, fields),
 * updateOffer(id, fields), send(message).
 *
 * The order is marked before the message goes out and unmarked when it did
 * not arrive: the other way round, a failed write would repeat the message
 * every round.
 */
export async function runOrderAlertsRound(deps, { now = Date.now() } = {}) {
  const orders = await deps.listOrders();
  const offers = new Map(
    (await deps.listOffers([...new Set(orders.flatMap((order) => linked(order.fields["Linked Seller Offers"])))]))
      .map((offer) => [offer.id, offer])
  );
  const sent = [];

  for (const order of orders) {
    const id = text(order.fields["Order ID"]) || order.id;

    try {
      const ids = linked(order.fields["Linked Seller Offers"]);
      const own = ids.map((offerId) => offers.get(offerId)).filter(Boolean);

      // An offer that could not be read may be the one still waiting.
      if (own.length !== ids.length) continue;

      const todo = alertsFor(order, own, now);

      for (const entry of todo.silent) {
        await deps.updateOffer(entry.offer.id, {
          "Consignor Answer": entry.answer,
          "Consignor Answer At": new Date(entry.at).toISOString()
        });
      }

      const kind = todo.noConsignor ? "noConsignor" : todo.deadline ? "deadline" : "";

      if (!kind || sent.length >= MAX_PER_ROUND) continue;

      // "No consignor left" names the ship-by too; close to it, one is enough.
      const marks = [
        ...(kind === "noConsignor" ? ["No Consignor Alert At"] : []),
        ...(todo.soon ? ["Deadline Alert At"] : [])
      ];
      const set = (value) => deps.updateOrder(order.id, Object.fromEntries(marks.map((field) => [field, value])));

      await set(new Date(now).toISOString());

      try {
        await deps.send(messageFor(kind, order, todo));
      } catch (err) {
        await set(null);
        throw err;
      }

      sent.push({ id, kind });
      console.log(`[order-alerts] ${id}: ${kind}`);
    } catch (err) {
      console.error(`[order-alerts] ${id} failed:`, err.message);
    }
  }

  return sent;
}
