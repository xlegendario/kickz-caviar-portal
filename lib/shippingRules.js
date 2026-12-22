/*
 * Shipping rules: whether a consignor can get a pair to this order's buyer.
 *
 * Since late November 2026 UPS holds parcels from Romania, Hungary and the
 * Czech Republic in Vecses when the label names a sender in another country.
 * Which consignor has that problem, with which carrier, is set on the seller
 * ("UPS Own Sender Only?", "DPD Own Sender Only?"); what label a channel hands
 * out is set on its Merchants row ("Label Made By", "Label Carrier", "Via
 * Warehouse Allowed?"). The listing sync in sneakerask-consignment reads the
 * same fields with the same rule, so a pair that is listed can be shipped.
 *
 *   - "direct": he posts the label as it comes. With `editSender` it is a UPS
 *     label that gets his own address as the sender first (WMS labelSender.js);
 *     that is on per country, "Edit UPS Sender?" in Label Request Routing.
 *   - "via_warehouse": the pair comes to Huizen first, in an inbound batch -
 *     one box, one return label with his own address as the sender.
 *   - "blocked": neither. The sync keeps such stock off the channel, so an
 *     order here predates the rule and is left to the old path.
 */
export const SHIPPING_FIELDS = {
  viaAllowed: "Via Warehouse Allowed?",
  madeBy: "Label Made By",
  carrier: "Label Carrier",
  upsOwnOnly: "UPS Own Sender Only?",
  dpdOwnOnly: "DPD Own Sender Only?",
  editUps: "Edit UPS Sender?"
};

export const INBOUND_STATUS = {
  inBatch: "In Batch",
  awaiting: "Awaiting Shipment",
  received: "Received"
};

// Their pairs lie in Huizen and leave from there, whatever address they have
// (the same list as getSellerCountryCodeFromOrderFields in the WMS), and so
// do our own.
const WAREHOUSE_SELLERS = new Set(["SE-00001", "SE-00309", "SE-00537", "SE-00781", "SE-00455", "SE-00467"]);

export function channelCarriers({ madeBy, carrier }, { dpdReachable }) {
  const routed = dpdReachable ? ["DPD", "UPS"] : ["UPS"];

  // Our own label: the routing table picks, unless the store asked for one
  // carrier (APLUG: UPS). The WMS reads the same field (storeLabelCarrier).
  if (madeBy === "Us") return carrier === "UPS" || carrier === "DPD" ? [carrier] : routed;

  switch (carrier) {
    case "UPS":
      return ["UPS"];
    case "DPD":
      return ["DPD"];
    case "Label Routing":
      return routed;
    default:
      return [];
  }
}

export function shippingRoute(seller, merchant, { dpdReachable = false } = {}) {
  const ownOnly = { UPS: !!seller?.upsOwnOnly, DPD: !!seller?.dpdOwnOnly };

  if (!ownOnly.UPS && !ownOnly.DPD) return { route: "direct", carriers: null };

  const offered = channelCarriers(merchant || {}, { dpdReachable });
  const carriers = offered.filter((carrier) => !ownOnly[carrier]);

  if (carriers.length) return { route: "direct", carriers };

  if (seller?.editUps && offered.includes("UPS")) {
    return { route: "direct", carriers: ["UPS"], editSender: true };
  }

  return merchant?.viaAllowed
    ? { route: "via_warehouse", carriers: [] }
    : { route: "blocked", carriers: [] };
}

function text(value) {
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join(",");
  if (value && typeof value === "object") return text(value.name || value.id || "");
  return value === undefined || value === null ? "" : String(value).trim();
}

function firstId(value) {
  const first = Array.isArray(value) ? value[0] : value;
  if (!first) return "";
  return typeof first === "string" ? first : first.id || "";
}

/*
 * Who ships this order: the claimer of a claimed deal, else the consignor
 * whose offer it carries. Both the record id and the Seller ID are returned,
 * because orders keep one or the other depending on how they were made.
 */
/*
 * Who supplies the order: the seller on its Inventory Unit. "Linked Seller
 * ID" is the lookup of that unit's Seller ID, so whoever claimed or took
 * over the deal is on it once his unit is linked. Claimed Seller ID only
 * counts while no unit is linked yet. Final Offer Seller ID is not read: it
 * keeps the lowest offer, also after another seller took the order, and put
 * ORD-036988 (SE-00569) and ORD-038310 (SE-00481) in SE-00035's batch.
 */
export function orderSupplier(fields) {
  return {
    recordId: firstId(fields?.["Linked Seller ID"]) || firstId(fields?.["Claimed Seller ID"]),
    sellerId: ""
  };
}

/*
 * Sellers with a sender restriction, the Merchants row of an order, and the
 * route between them. The restricted list is a handful of rows and is cached
 * for a few minutes; a Merchants row is read per order.
 */
export function createShippingRules({
  airtable,
  sellersTable,
  merchantsTable,
  routingTable = "Label Request Routing",
  dpdForCountry,
  now = () => Date.now()
}) {
  let restricted = null;
  let restrictedAt = 0;
  let editing = null;
  let editingAt = 0;

  async function restrictedSellers() {
    if (restricted && now() - restrictedAt < 5 * 60 * 1000) return restricted;

    /*
     * The country decides first: UPS holds every parcel from RO/HU/CZ whose
     * label names another sender, so a new Hungarian seller has the problem
     * from his first sale. Label Request Routing marks those countries; the
     * seller's own checkboxes add to it.
     */
    const countryRows = await airtable(routingTable)
      .select({
        fields: ["Country Code", SHIPPING_FIELDS.upsOwnOnly, SHIPPING_FIELDS.dpdOwnOnly, SHIPPING_FIELDS.editUps],
        filterByFormula: `OR({${SHIPPING_FIELDS.upsOwnOnly}}, {${SHIPPING_FIELDS.dpdOwnOnly}})`
      })
      .all();

    const byCountry = new Map(
      countryRows
        .map((row) => [
          text(row.fields["Country Code"]).toUpperCase(),
          {
            upsOwnOnly: !!row.fields[SHIPPING_FIELDS.upsOwnOnly],
            dpdOwnOnly: !!row.fields[SHIPPING_FIELDS.dpdOwnOnly],
            editUps: !!row.fields[SHIPPING_FIELDS.editUps]
          }
        ])
        .filter(([code]) => code)
    );

    const countryClause = [...byCountry.keys()]
      .map((code) => `UPPER(TRIM({Country Code} & '')) = '${code}'`)
      .join(", ");

    const rows = await airtable(sellersTable)
      .select({
        fields: ["Seller ID", "Country Code", SHIPPING_FIELDS.upsOwnOnly, SHIPPING_FIELDS.dpdOwnOnly],
        filterByFormula: `OR({${SHIPPING_FIELDS.upsOwnOnly}}, {${SHIPPING_FIELDS.dpdOwnOnly}}${countryClause ? `, ${countryClause}` : ""})`
      })
      .all();

    const map = new Map();

    for (const row of rows) {
      const entry = {
        recordId: row.id,
        sellerId: text(row.fields["Seller ID"]).toUpperCase(),
        country: text(row.fields["Country Code"]).toUpperCase(),
        upsOwnOnly: !!row.fields[SHIPPING_FIELDS.upsOwnOnly],
        dpdOwnOnly: !!row.fields[SHIPPING_FIELDS.dpdOwnOnly]
      };

      const fromCountry = byCountry.get(entry.country);

      if (fromCountry) {
        entry.upsOwnOnly ||= fromCountry.upsOwnOnly;
        entry.dpdOwnOnly ||= fromCountry.dpdOwnOnly;
        entry.editUps = fromCountry.editUps;
      }

      map.set(row.id, entry);
      if (entry.sellerId) map.set(entry.sellerId, entry);
    }

    restricted = map;
    restrictedAt = now();

    return map;
  }

  /*
   * Whose address goes on a UPS label for this order, or null to leave it.
   *
   * UPS started holding foreign senders in Vecses without telling anyone, so
   * this is not limited to the countries where it already went wrong: every
   * country with "Edit UPS Sender?" in Label Request Routing gets it.
   * `required` is only for a seller who cannot post the label otherwise; for
   * anyone else a label that cannot be edited goes out as it came.
   */
  async function upsSenderForOrder(fields) {
    const supplier = orderSupplier(fields);
    if (!supplier.recordId) return null;

    const restrictedSeller = (await restrictedSellers()).get(supplier.recordId);

    if (restrictedSeller?.upsOwnOnly) {
      return labelAction(restrictedSeller, "UPS") === "edit"
        ? { recordId: restrictedSeller.recordId, sellerId: restrictedSeller.sellerId, required: true }
        : null;
    }

    const { fields: seller } = await airtable(sellersTable).find(supplier.recordId);
    const sellerId = text(seller["Seller ID"]).toUpperCase();
    const country = text(seller["Country Code"]).toUpperCase();

    if (!country || WAREHOUSE_SELLERS.has(sellerId) || !(await editCountries()).has(country)) return null;

    return { recordId: supplier.recordId, sellerId, required: false };
  }

  async function editCountries() {
    if (editing && now() - editingAt < 5 * 60 * 1000) return editing;

    const rows = await airtable(routingTable)
      .select({ fields: ["Country Code", SHIPPING_FIELDS.editUps], filterByFormula: `{${SHIPPING_FIELDS.editUps}}` })
      .all();

    editing = new Set(
      rows.filter((row) => row.fields[SHIPPING_FIELDS.editUps]).map((row) => text(row.fields["Country Code"]).toUpperCase())
    );
    editingAt = now();

    return editing;
  }

  async function merchantFor(fields) {
    const id = firstId(fields?.["Client"]);
    if (!id) return null;

    const record = await airtable(merchantsTable).find(id).catch(() => null);
    if (!record) return null;

    return {
      viaAllowed: !!record.fields[SHIPPING_FIELDS.viaAllowed],
      madeBy: text(record.fields[SHIPPING_FIELDS.madeBy]),
      carrier: text(record.fields[SHIPPING_FIELDS.carrier])
    };
  }

  /*
   * The route for one order. A pair already received leaves from Huizen, so
   * it is direct whatever its consignor can post.
   */
  async function routeForOrder(fields) {
    if (text(fields?.["Inbound Status"]) === INBOUND_STATUS.received) {
      return { route: "direct", carriers: null, reason: "received" };
    }

    const supplier = orderSupplier(fields);
    const sellers = await restrictedSellers();
    const seller = supplier.recordId ? sellers.get(supplier.recordId) : sellers.get(supplier.sellerId);

    if (!seller) return { route: "direct", carriers: null, reason: "unrestricted" };

    const merchant = await merchantFor(fields);
    const dpdReachable = seller.country ? await dpdForCountry(seller.country) : false;

    return { ...shippingRoute(seller, merchant, { dpdReachable }), seller, merchant };
  }

  /*
   * Record ids of the suppliers who cannot post to this store themselves.
   * Sellers are judged on the store's own label settings, so a Hungarian
   * seller DPD does reach is not in here.
   */
  async function suppliersNotDirect(merchantFields) {
    const merchant = {
      viaAllowed: !!merchantFields?.[SHIPPING_FIELDS.viaAllowed],
      madeBy: text(merchantFields?.[SHIPPING_FIELDS.madeBy]),
      carrier: text(merchantFields?.[SHIPPING_FIELDS.carrier])
    };
    const hidden = new Set();

    for (const seller of new Set((await restrictedSellers()).values())) {
      const dpdReachable = seller.country ? await dpdForCountry(seller.country) : false;

      if (shippingRoute(seller, merchant, { dpdReachable }).route !== "direct") hidden.add(seller.recordId);
    }

    return hidden;
  }

  return { routeForOrder, restrictedSellers, suppliersNotDirect, upsSenderForOrder };
}

/*
 * What has to happen to a label that came in for this consignor.
 *
 *   - "send": he can post it.
 *   - "edit": a UPS label that needs his address as the sender first.
 *   - "hold": he cannot post it. Also a UPS label that was not edited for
 *     him, or was edited for the seller who had the order before him.
 */
export function labelAction(seller, carrier, editedFor = "") {
  const ownOnly = (carrier === "UPS" && seller?.upsOwnOnly) || (carrier === "DPD" && seller?.dpdOwnOnly);

  if (!ownOnly) return "send";
  if (carrier !== "UPS" || !seller.editUps) return "hold";

  return editedFor && editedFor === seller.sellerId ? "send" : "edit";
}

/*
 * A batch name a person can say out loud and find again: the consignor and
 * the moment it was shipped, e.g. IB-SE00814-1210-1432.
 */
export function inboundBatchCode(sellerId, date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const who = String(sellerId || "SE").replace(/[^A-Z0-9]/gi, "").toUpperCase();

  return `IB-${who}-${pad(date.getUTCDate())}${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}`;
}

/*
 * Whether an order belongs to this consignor's batch view: he is its
 * supplier (by record id or Seller ID) and it is waiting for, or travelling
 * in, an inbound batch.
 */
export function belongsToSeller(fields, seller) {
  const supplier = orderSupplier(fields);

  return (
    (!!supplier.recordId && supplier.recordId === seller.recordId) ||
    (!!supplier.sellerId && supplier.sellerId === seller.sellerId)
  );
}
