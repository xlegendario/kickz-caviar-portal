import test from "node:test";
import assert from "node:assert/strict";
import { onHolidayOn, holidayToday, createHolidayGate } from "../lib/holiday.js";

const eminent = {
  id: "recEminent",
  fields: { "Seller ID": "SE-00633", "Holiday From": "2026-12-23", "Holiday Until": "2027-01-02" }
};

const wiz = {
  id: "recWClbQslqUanGx6",
  fields: { "Seller ID": "SE-00930", "Holiday From": "2026-12-20", "Holiday Until": "2026-12-28" }
};

function gateOn(day, records = [eminent, wiz], { listSellers } = {}) {
  return createHolidayGate({
    listSellers: listSellers || (async () => records),
    now: () => new Date(`${day}T12:00:00.000Z`)
  });
}

test("away from the first day up to and including the last", () => {
  assert.equal(onHolidayOn(eminent.fields, "2026-12-22"), false);
  assert.equal(onHolidayOn(eminent.fields, "2026-12-23"), true);
  assert.equal(onHolidayOn(eminent.fields, "2027-01-02"), true);
  assert.equal(onHolidayOn(eminent.fields, "2027-01-03"), false);
});

test("a seller with no dates is never away", () => {
  assert.equal(onHolidayOn({}, "2026-12-23"), false);
  assert.equal(onHolidayOn(undefined, "2026-12-23"), false);
});

test("one date on its own still counts", () => {
  assert.equal(onHolidayOn({ "Holiday From": "2026-12-23" }, "2027-06-01"), true);
  assert.equal(onHolidayOn({ "Holiday Until": "2027-01-02" }, "2026-01-01"), true);
});

test("today is the consignor's day, not the server's", () => {
  assert.equal(holidayToday(new Date("2026-12-22T23:30:00.000Z")), "2026-12-23");
  assert.equal(holidayToday(new Date("2026-12-22T09:00:00.000Z")), "2026-12-22");
});

test("stock of a consignor who is away is not offered to anybody", async () => {
  const rows = [
    { id: 1, seller_id: "SE-00633", seller_record_id: "recEminent" },
    { id: 2, seller_id: "SE-00781", seller_record_id: "recJimmy" },
    { id: 3, seller_id: "SE-00930", seller_record_id: "recWClbQslqUanGx6" }
  ];

  const left = await gateOn("2026-12-23").withoutHolidayRows(rows);

  assert.deepEqual(left.map((row) => row.id), [2]);
});

test("on the day after, everybody is back", async () => {
  const rows = [{ id: 1, seller_id: "SE-00930", seller_record_id: "recWClbQslqUanGx6" }];

  assert.equal((await gateOn("2026-12-28").withoutHolidayRows(rows)).length, 0);
  assert.equal((await gateOn("2026-12-29").withoutHolidayRows(rows)).length, 1);
});

test("a seller is recognised by record id and by Seller ID", async () => {
  const gate = gateOn("2026-12-23");

  assert.equal(await gate.isAway("recEminent"), true);
  assert.equal(await gate.isAway("SE-00633"), true);
  assert.equal(await gate.isAway("se-00633"), true);
  assert.equal(await gate.isAway("SE-00781"), false);
  assert.equal(await gate.isAway(""), false);
});

test("Airtable being down is not a holiday", async () => {
  const gate = gateOn("2026-12-23", [], {
    listSellers: async () => {
      throw new Error("Airtable is having a moment");
    }
  });

  const rows = [{ id: 1, seller_id: "SE-00633", seller_record_id: "recEminent" }];

  assert.equal((await gate.withoutHolidayRows(rows)).length, 1);
});

test("the list is read once a minute, not once an order", async () => {
  let reads = 0;

  const gate = gateOn("2026-12-23", undefined, {
    listSellers: async () => {
      reads += 1;
      return [eminent];
    }
  });

  const rows = [{ id: 1, seller_id: "SE-00633", seller_record_id: "recEminent" }];

  await gate.withoutHolidayRows(rows);
  await gate.withoutHolidayRows(rows);
  await gate.isAway("recEminent");

  assert.equal(reads, 1);

  gate.forget();
  await gate.withoutHolidayRows(rows);

  assert.equal(reads, 2);
});
