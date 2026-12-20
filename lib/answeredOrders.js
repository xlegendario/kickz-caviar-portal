// lib/answeredOrders.js
//
// Marketplace orders on which every consignor who was asked has said no.
//
// Such an order used to stay on "<marketplace> Processing" until the 24 hour
// timeout of the marketplace service, while there was nobody left to answer.
// ORD-040496 (SneakerAsk, 20-12-2026): one holder, denied within hours, and
// the rest of the day was lost out of a 72 hour deadline.
//
// Read from the Seller Offers rather than hung off the Deny button, so it
// covers every way a consignor drops out (Discord, the portal, a supplier
// API, a paused supplier) and an order missed during a deploy is picked up on
// the next round.

// Statuses that end in "Processing" but wait on something other than a
// consignor: a claim being handled, the Asia partner, or a purchase running.
const NOT_WAITING_ON_CONSIGNORS = new Set([
  "Claim Processing",
  "Dewu Processing",
  "StockX Processing",
  "GOAT Processing"
]);

// askOrderConsignors makes the offers one after another. A supplier that
// refuses at once may be closed before the next holder is even asked.
export const ASKING_MINUTES = 3;

const text = (value) =>
  String((Array.isArray(value) ? value[0] : value)?.name ?? (Array.isArray(value) ? value[0] : value) ?? "").trim();

const linked = (value) => (Array.isArray(value) ? value : []);

export function waitsOnConsignors(fields = {}) {
  const status = text(fields["Fulfillment Status"]);

  return (
    status.endsWith(" Processing") &&
    !NOT_WAITING_ON_CONSIGNORS.has(status) &&
    Boolean(text(fields.Marketplace)) &&
    !linked(fields["Linked Inventory Unit"]).length
  );
}

// offers: [{ fields, createdTime }]. Only the ones made on a consignor's own
// stock count; an order nobody was asked for is not this rule's business.
export function everyoneSaidNo(offers, now = Date.now()) {
  const asked = offers.filter((offer) => text(offer.fields?.["Consignment Inventory ID"]));

  if (!asked.length) return false;

  return asked.every((offer) => {
    const askedAt = Date.parse(offer.fields["Offer Date"] || offer.createdTime || "");

    return (
      offer.fields["Withdrawn?"] === true &&
      !linked(offer.fields["Linked Inventory Unit"]).length &&
      !(now - askedAt < ASKING_MINUTES * 60000)
    );
  });
}

/*
 * One round. `deps` carries the Airtable access and the move itself, so the
 * rule can be tested without either:
 *   listOrders(), readOrder(id), readOffer(id), toOutsource(id)
 */
export async function sendAnsweredOrdersToOutsource(deps, { now = Date.now() } = {}) {
  const moved = [];

  const answered = async (order) => {
    if (!order || !waitsOnConsignors(order.fields)) return false;

    const ids = linked(order.fields["Linked Seller Offers"]);

    if (!ids.length) return false;

    // An offer that cannot be read is not a no: the error ends this order's turn.
    return everyoneSaidNo(await Promise.all(ids.map((id) => deps.readOffer(id))), now);
  };

  for (const order of await deps.listOrders()) {
    try {
      if (!(await answered(order))) continue;

      // Read again right before: a person may have put a pair on it meanwhile.
      if (!(await answered(await deps.readOrder(order.id)))) continue;

      await deps.toOutsource(order.id);
      moved.push(order.id);

      console.log(
        `[answered-orders] ${text(order.fields["Order ID"]) || order.id}: every consignor asked said no, to Outsource.`
      );
    } catch (err) {
      console.error(`[answered-orders] ${text(order.fields?.["Order ID"]) || order.id} failed:`, err.message);
    }
  }

  return moved;
}
