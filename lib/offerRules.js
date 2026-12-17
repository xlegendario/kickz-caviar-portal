// lib/offerRules.js
//
// De regels die bepalen of er op een order geboden kan worden, en met welk
// VAT-type. Gebruikt door de publieke offer-pagina (/offer/...) om te tonen
// wat er mogelijk is.
//
// LET OP: discord-wtb-bot blijft de handhaver. Elke offer gaat daar langs
// /seller-offer/place-from-portal en wordt daar opnieuw gecontroleerd. Wat
// hier staat is er alleen om de seller vooraf te laten zien wat hij mag, zodat
// hij niet op een geweigerde offer stuit. Wijkt de bot af, dan wint de bot —
// deze module mag nooit ruimer zijn dan wat daar staat.

// Spiegelt de statuscontrole in place-from-portal.
const MEMBER_WTB_CLOSED_STATUSES = ["Confirmed", "Allocated", "Fulfilled", "Cancelled"];

export function normalizeSourceType(input) {
  const value = String(input || "").trim().toLowerCase();

  if (value === "order" || value === "orders") return "order";
  if (value === "member-wtb" || value === "member_wtb") return "member_wtb";

  return null;
}

export function isOpenForOffers({ sourceType, fulfillmentStatus }) {
  const status = String(fulfillmentStatus || "").trim();

  if (sourceType === "order") {
    if (status === "Outsource") return { open: true, reason: "" };

    return {
      open: false,
      reason: "This order is no longer open for offers."
    };
  }

  if (sourceType === "member_wtb") {
    if (!MEMBER_WTB_CLOSED_STATUSES.includes(status)) return { open: true, reason: "" };

    return {
      open: false,
      reason: "This WTB is no longer open for offers."
    };
  }

  return { open: false, reason: "Unknown order type." };
}

// Spiegelt isVatTypeAllowedForMemberWtbFilter in discord-wtb-bot.
export function allowedVatTypesForMemberWtb(filter) {
  const clean = String(filter || "").trim();

  if (clean === "B2B Only") return ["VAT0", "VAT21"];
  if (clean === "Margin Only" || clean === "Private Only") return ["Margin"];

  return ["Margin", "VAT0", "VAT21"];
}

// Spiegelt validateSellerVatEligibility in discord-wtb-bot: zonder VAT ID ben
// je geen geregistreerd bedrijf en kun je alleen Margin verkopen; een Nederlands
// bedrijf kan geen VAT0 leveren aan een Nederlandse B.V. en een niet-Nederlands
// bedrijf geen VAT21.
export function vatTypesForSeller({ vatId, country }) {
  if (!String(vatId || "").trim()) return ["Margin"];

  const isNl = String(country || "").trim().toLowerCase() === "netherlands";

  return isNl ? ["Margin", "VAT21"] : ["Margin", "VAT0"];
}

// Wat deze seller op dit specifieke order mag bieden: de doorsnede van wat de
// koper accepteert en wat de seller fiscaal mag leveren. Is die leeg, dan heeft
// het geen zin de offer-knop te tonen — dat scheelt de seller een afwijzing
// waar hij niets aan kan veranderen.
export function offerableVatTypes({ sourceType, buyingInventoryFilter, vatId, country }) {
  const seller = vatTypesForSeller({ vatId, country });

  if (sourceType !== "member_wtb") return seller;

  const buyer = allowedVatTypesForMemberWtb(buyingInventoryFilter);

  return seller.filter((type) => buyer.includes(type));
}

// Leest een met de hand getypt VAT-type in.
//
// Discord-modals kennen geen dropdown en geen tekenmasker — alleen een vrij
// tekstveld. Een masker was dus geen optie, en had case en spaties toch niet
// opgelost. Daarom hier soepel inlezen: alles wat herkenbaar naar een van de
// drie types wijst wordt genormaliseerd, en alleen echt onleesbare invoer
// wordt geweigerd.
export function normalizeVatTypeInput(input) {
  const clean = String(input ?? "").toLowerCase().replace(/[\s._-]/g, "");

  if (!clean) return "";

  if (clean === "margin" || clean === "marge" || clean === "m") return "Margin";

  // "vat21", "21", "btw21", "vat21%"
  if (/^(vat|btw)?21%?$/.test(clean)) return "VAT21";

  // "vat0", "0", "vat00", "nulvat"
  if (/^(vat|btw)?0+%?$/.test(clean)) return "VAT0";

  return "";
}

/*
 * Which existing offer on a piece of stock stops a new round being opened.
 *
 * A record is passed its own offers on that stock - already filtered to the
 * ones the store has not denied - and the first that belongs to this order or
 * want-to-buy is the one in the way. A denied offer never reaches here: that
 * is the store refusing a price, not the consignor refusing us, so the pair
 * may be offered again.
 *
 * A WITHDRAWN offer counts as in the way too. Every writer of that flag is a
 * refusal or a seller pulling his own offer, so asking the same man the same
 * question again is pestering him.
 *
 * Unless he withdrew it because his shelf was empty, which `waiveWithdrawn`
 * says. That is not an answer about our price, and when the size comes back
 * the question is genuinely new. Only the supplier retry sets it, and only a
 * withdrawn offer is waived - a live round is still a live round.
 */
export function blockingOfferOnStock({
  offers = [],
  sourceRecordId,
  offerLink,
  waiveWithdrawn = false
} = {}) {
  if (!sourceRecordId || !offerLink) return null;

  return (
    offers.find((record) => {
      const linked = record?.fields?.[offerLink] || [];

      if (!linked.includes(sourceRecordId)) return false;

      return !(waiveWithdrawn && record?.fields?.["Withdrawn?"] === true);
    }) || null
  );
}

/*
 * Does this holder fit a Shade Studios sale as it stands?
 *
 * Shade is a German business: a VAT0 pair is sold to them net under reverse
 * charge, so their payout and his ask are on the same scale and there is
 * nothing to gross up. Margin is the same number either way. VAT21 is not
 * cleared for a sale to them, and every other marketplace keeps its own rule.
 *
 * ORD-031640: WIZSNKRS at 77 VAT0 against a payout of 87.50 and a budget of
 * 78.57 was read as a German store's gross price, ceiling 73.53, and held.
 */
export function fitsShadeBudget({ marketplace, vatType, sellerPrice, budget }) {
  // Nordic Sneakers buys the same way: VAT0 net, the payout is the invoice.
  if (!["Shade Studios", "Nordic Sneakers"].includes(marketplace)) return false;
  if (!["VAT0", "MARGIN"].includes(String(vatType || "").trim().toUpperCase())) return false;

  const price = Number(sellerPrice);
  const limit = Number(budget);

  return price > 0 && limit > 0 && price - limit <= 0.01;
}

/*
 * What a holder of a pair sold on a marketplace is asked to confirm, or null
 * when this sale keeps the ordinary offer path.
 *
 * Shade Studios and Nordic Sneakers: his own price, inside the budget only.
 *
 * OBLIO and Sneaker Lane: his own price inside the budget, and the budget
 * itself above it, the same two answers sneakerask-consignment gives at the
 * sale. Without this the offer waited for the store to press Accept on a sale
 * it had already made, and the consignor was asked only then (ORD-039530:
 * twenty hours). They pay one net total, so VAT0 is taken as it is and a
 * VAT21 ask loses its 21% first.
 *
 * lowerToBudget is false for our own shelf, which has a fixed price.
 */
export function marketplaceAskAmount({ marketplace, vatType, sellerPrice, budget, lowerToBudget = true }) {
  if (fitsShadeBudget({ marketplace, vatType, sellerPrice, budget })) return Number(sellerPrice);

  if (!["OBLIO", "Sneaker Lane"].includes(marketplace)) return null;

  const type = String(vatType || "").trim().toUpperCase();
  if (!["VAT0", "MARGIN", "VAT21"].includes(type)) return null;

  const price = Number(sellerPrice);
  const limit = Number(budget) * (type === "VAT21" ? 1.21 : 1);

  if (!(price > 0) || !(limit > 0)) return null;
  if (price - limit <= 0.01) return price;
  if (!lowerToBudget) return null;

  return Math.floor(limit + 0.01) || null;
}
