// lib/holiday.js
//
// Consignors who are away.
//
// A consignor on holiday wants two things to stop: his pairs coming up for
// sale, and us asking him to confirm one that sold. Two dates on his Sellers
// Database record say when - Holiday From and Holiday Until, inclusive - and
// the day after the last one he is back without anybody having to switch
// anything off. Eminent asked for 23-12 to 2-1 on 22-12-2026.
//
// His stock is left exactly as it is. A supplier's pause (Supplier Paused?)
// empties the quantities, which is safe for a catalogue that is read again
// every ten minutes; a consignor types his own numbers in and would get them
// back as zeroes. So a holiday is a filter on the reads, never a write.
//
// The date logic is plain functions so it can be tested without Airtable; the
// portal hands in its own reader, the same way the rest of lib/ works.

// Both dates are inclusive. One on its own still counts: a start with no end
// is away until somebody fills the end in, and an end with no start is away
// until that day. Neither is not a holiday at all - which is every seller,
// so it has to be the cheap answer.
export function onHolidayOn(fields, day) {
  const from = String(fields?.["Holiday From"] || "").slice(0, 10);
  const until = String(fields?.["Holiday Until"] || "").slice(0, 10);

  if (!from && !until) return false;
  if (from && day < from) return false;
  if (until && day > until) return false;

  return true;
}

// Today where the consignor lives, as "2026-12-23". Render runs in UTC and he
// does not: a holiday starting on the 23rd should start when it is the 23rd
// in Amsterdam, not an hour into it.
export function holidayToday(now = new Date()) {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Amsterdam" }).format(now);
}

/*
 * Only the sellers with a date on them.
 *
 * NOT({field} = BLANK()) rather than {field} != BLANK(): on a date field
 * the second one errors per record, Airtable then matches everybody, and
 * the read walks all 943 sellers every minute instead of the three who
 * filled something in. The answer stays right either way - the dates are
 * worked out below - which is exactly why it would never be noticed.
 */
export const HOLIDAY_FORMULA = "OR(NOT({Holiday From} = BLANK()), NOT({Holiday Until} = BLANK()))";

export const HOLIDAY_FIELDS = ["Seller ID", "Holiday From", "Holiday Until"];

/*
 * Who is away, cached for a minute.
 *
 * `listSellers` is given a formula and a field list and returns Airtable
 * records; the portal passes its own. A minute is plenty: an order asks this
 * far more often than a consignor changes his mind, and a minute late on
 * either edge of a ten-day holiday is nothing.
 *
 * A read that fails is not a holiday. Holding every consignor back because
 * Airtable was busy is a far worse afternoon than asking one man who is away,
 * and the next call, a minute later, asks again.
 */
export function createHolidayGate({ listSellers, now = () => new Date(), cacheMs = 60000, log = () => {} }) {
  let cache = { at: 0, away: { recordIds: new Set(), sellerIds: new Set() } };

  async function sellersAway() {
    if (Date.now() - cache.at < cacheMs) return cache.away;

    let records;

    try {
      records = await listSellers(HOLIDAY_FORMULA, HOLIDAY_FIELDS);
    } catch (err) {
      log(`Could not read who is on holiday (${err.message}) - carrying on`);
      return cache.away;
    }

    const day = holidayToday(now());
    const away = { recordIds: new Set(), sellerIds: new Set() };

    for (const record of records || []) {
      if (!onHolidayOn(record?.fields, day)) continue;

      if (record.id) away.recordIds.add(String(record.id));

      const sellerId = String(record.fields?.["Seller ID"] || "").toUpperCase();

      if (sellerId) away.sellerIds.add(sellerId);
    }

    cache = { at: Date.now(), away };

    return away;
  }

  // Whether this one seller is away. Takes a record id or a Seller ID.
  async function isAway(seller) {
    const value = String(seller || "").trim();

    if (!value) return false;

    const away = await sellersAway();

    return away.recordIds.has(value) || away.sellerIds.has(value.toUpperCase());
  }

  /*
   * Stock rows whose holder is here today.
   *
   * Sits beside withoutContractLabelsRows on every path that picks somebody
   * to ask: both answer "this row is not one we may act on right now".
   */
  async function withoutHolidayRows(rows) {
    const list = rows || [];

    if (list.length === 0) return list;

    const away = await sellersAway();

    if (away.recordIds.size === 0 && away.sellerIds.size === 0) return list;

    return list.filter(
      (row) =>
        !away.recordIds.has(String(row?.seller_record_id || "")) &&
        !away.sellerIds.has(String(row?.seller_id || "").toUpperCase())
    );
  }

  function forget() {
    cache = { at: 0, away: { recordIds: new Set(), sellerIds: new Set() } };
  }

  return { sellersAway, isAway, withoutHolidayRows, forget };
}
