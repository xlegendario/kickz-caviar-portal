/*
 * Inbound batch card on the consignor dashboard.
 *
 * Pairs that have to come to our warehouse first (shipping rules: the
 * consignor cannot post the buyer's label) wait here instead of getting a
 * label each. The consignor ticks what goes in one box (2 kg a pair is assumed),
 * and gets one return label with his own address as the sender plus a
 * packing list to put in the box. Shown only when there is something in it.
 */
(function () {
  const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function seller() {
    try {
      return JSON.parse(localStorage.getItem("kc_seller") || "null");
    } catch {
      return null;
    }
  }

  function card() {
    let el = document.getElementById("inboundBatchCard");

    if (!el) {
      const content = document.getElementById("dashboardContent");
      const anchor = content?.querySelector(".dashboard-stats-panel");
      if (!content || !anchor) return null;

      el = document.createElement("section");
      el.id = "inboundBatchCard";
      el.className = "dashboard-table-card";
      el.style.marginBottom = "16px";
      anchor.parentNode.insertBefore(el, anchor);
    }

    return el;
  }

  function packingList(batch, items, sellerName) {
    const win = window.open("", "_blank");
    if (!win) return alert("Allow pop-ups to print the packing list.");

    win.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(batch)}</title>
      <style>body{font-family:Arial,sans-serif;padding:24px}h1{font-size:22px;margin:0 0 4px}
      table{border-collapse:collapse;width:100%;margin-top:16px}td,th{border:1px solid #999;padding:6px 8px;text-align:left;font-size:13px}
      .big{font-size:28px;font-weight:bold;letter-spacing:1px}</style></head><body>
      <div class="big">${esc(batch)}</div>
      <h1>Packing list - put this in the box</h1>
      <div>${esc(sellerName)} &middot; ${items.length} pair(s)</div>
      <table><tr><th>#</th><th>Order</th><th>Product</th><th>SKU</th><th>Size</th></tr>
      ${items.map((it, i) => `<tr><td>${i + 1}</td><td>${esc(it.order_id)}</td><td>${esc(it.product_name)}</td><td>${esc(it.sku)}</td><td>${esc(it.size)}</td></tr>`).join("")}
      </table><script>window.print()<\/script></body></html>`);
    win.document.close();
  }

  async function render() {
    const who = seller();
    if (!who?.id) return;

    let data;

    try {
      const res = await fetch(`/api/dashboard/inbound-batch?seller_record_id=${encodeURIComponent(who.id)}`);
      if (!res.ok) return;
      data = await res.json();
    } catch {
      return;
    }

    const open = data.open || [];
    const shipped = data.shipped || [];
    const el = card();
    if (!el) return;

    if (!open.length && !shipped.length) {
      el.remove();
      return;
    }

    const openRows = open
      .map(
        (it) => `<tr>
          <td><input type="checkbox" class="ib-pick" value="${esc(it.order_record_id)}" checked></td>
          <td style="white-space:nowrap">${esc(it.order_id)}</td>
          <td style="white-space:normal;word-break:break-word;max-width:420px">${esc(it.product_name)}</td>
          <td style="white-space:nowrap">${esc(it.sku)}</td><td style="white-space:nowrap">${esc(it.size)}</td>
          <td><button type="button" class="ib-remove" data-order="${esc(it.order_record_id)}" title="Take this pair out of the batch"
            style="background:none;border:none;color:inherit;font-size:16px;cursor:pointer;opacity:.7">✕</button></td></tr>`
      )
      .join("");

    const boxes = shipped
      .map(
        (box) => `<div style="border:1px solid rgba(127,127,127,.35);border-radius:10px;padding:10px 12px;margin-top:10px">
          <strong>${esc(box.batch)}</strong> &middot; ${box.items.length} pair(s) &middot; ${esc(box.status || "")}
          ${box.tracking_number && box.tracking_number !== box.batch ? `&middot; tracking ${esc(box.tracking_number)}` : ""}
          <div style="margin-top:6px;display:flex;gap:8px;flex-wrap:wrap">
            ${box.label_url ? `<a class="dashboard-refresh-btn" href="${esc(box.label_url)}" target="_blank" rel="noopener">Download label</a>` : ""}
            <button class="dashboard-refresh-btn ib-print" type="button" data-batch="${esc(box.batch)}">Packing list</button>
          </div>
          <div style="margin-top:6px;font-size:13px;opacity:.8">${box.items.map((it) => `${esc(it.order_id)} ${esc(it.sku)} ${esc(it.size)}`).join(" &middot; ")}</div>
        </div>`
      )
      .join("");

    el.innerHTML = `
      <div class="dashboard-table-header">
        <div>
          <h2>📦 Inbound batch</h2>
          <p>These pairs go to our warehouse first, all together in ONE box with ONE label.
          Tick the pairs that go in this box and press Ship box.
          You get a UPS return label with your own address as sender, and a packing list to put in the box.
          Pairs listed here are no longer in Confirmed or Ready To Ship.</p>
        </div>
      </div>
      ${open.length ? `<h3 style="margin-top:8px">Still to ship (${open.length})</h3>
        <div class="dashboard-table-wrap"><table class="dashboard-table">
          <thead><tr><th></th><th>Order</th><th>Product</th><th>SKU</th><th>Size</th><th></th></tr></thead>
          <tbody>${openRows}</tbody></table></div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px">
          <button class="dashboard-refresh-btn" type="button" id="ibShip">Ship box</button>
          <span id="ibMsg" style="font-size:13px"></span>
        </div>` : `<p style="opacity:.8">Nothing waiting to be shipped.</p>`}
      ${shipped.length ? `<h3 style="margin-top:16px">Boxed with a label, on the way to us (${shipped.reduce((sum, box) => sum + box.items.length, 0)})</h3>${boxes}` : ""}`;

    el.querySelectorAll(".ib-print").forEach((btn) =>
      btn.addEventListener("click", () => {
        const box = shipped.find((b) => b.batch === btn.dataset.batch);
        if (box) packingList(box.batch, box.items, who.name || who.seller_id || "");
      })
    );

    el.querySelectorAll(".ib-remove").forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!confirm("Take this pair out of the batch? It goes back to Confirmed.")) return;
        btn.disabled = true;

        try {
          const res = await fetch("/api/dashboard/inbound-batch/remove", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ seller_record_id: who.id, order_record_id: btn.dataset.order })
          });
          const out = await res.json().catch(() => ({}));
          if (!res.ok) {
            alert(out.error || "Could not remove this pair.");
            btn.disabled = false;
            return;
          }
          await render();
          if (typeof loadDashboardData === "function") await loadDashboardData();
          if (typeof loadDashboardCounts === "function") await loadDashboardCounts();
        } catch {
          alert("Network error, please try again.");
          btn.disabled = false;
        }
      })
    );

    const ship = el.querySelector("#ibShip");

    ship?.addEventListener("click", async () => {
      const ids = [...el.querySelectorAll(".ib-pick:checked")].map((c) => c.value);
      const msg = el.querySelector("#ibMsg");

      if (!ids.length) return (msg.textContent = "Tick at least one pair.");
      if (!confirm(`Make ONE label for a box with ${ids.length} pair(s)?`)) return;

      ship.disabled = true;
      msg.textContent = "Making your label...";

      try {
        const res = await fetch("/api/dashboard/inbound-batch/ship", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ seller_record_id: who.id, order_record_ids: ids })
        });
        const out = await res.json().catch(() => ({}));

        if (!res.ok) {
          msg.textContent = (out.error || "Something went wrong.") + (out.details ? ` (${out.details})` : "");
          ship.disabled = false;
          return;
        }

        if (out.label_url) window.open(out.label_url, "_blank");
        packingList(out.batch, out.items || [], who.name || who.seller_id || "");
        await render();
      } catch {
        msg.textContent = "Network error, please try again.";
        ship.disabled = false;
      }
    });
  }

  window.refreshInboundBatch = render;

  document.addEventListener("click", (event) => {
    if (event.target?.id === "dashboardRefreshBtn") setTimeout(render, 300);
  });

  setTimeout(render, 800);
  setInterval(render, 120000);
})();
