// =====================================================================================
// Folosirea indexurilor (Task M10): planul de execuție al celor mai dese citiri ale aplicației.
// Rulare după setup.js și seed.js, din folderul db/mongo:
//   mongosh --quiet mongodb://localhost:27017/skincare explain.js
//
// explain("executionStats") arată planul ales de MongoDB și ce a citit efectiv. Pentru fiecare
// citire se verifică: (1) planul folosește indexul așteptat (etapa IXSCAN = parcurgerea unui
// index), (2) nu citește toată colecția (etapa COLLSCAN), (3) nu sortează în memorie (etapa
// SORT) acolo unde indexul dă deja ordinea, (4) cheile de index citite și documentele citite
// nu depășesc documentele întoarse: indexul duce direct la rezultat.
// =====================================================================================

const ana = UUID("d109b953-449e-5db0-81bc-e29308531c31");   // utilizatoarea cu cele mai multe date

// toate etapele unui plan, din arbore (MongoDB 8.0 pune planul în queryPlan sau direct în winningPlan)
function stages(plan, out = []) {
  if (!plan || typeof plan !== "object") return out;
  if (plan.stage) out.push(plan.stage + (plan.indexName ? "(" + plan.indexName + ")" : ""));
  for (const k of ["queryPlan", "inputStage", "outerStage", "innerStage"]) stages(plan[k], out);
  (plan.inputStages || []).forEach((p) => stages(p, out));
  return out;
}

const CASES = [
  { no: "E1", what: "autentificare: utilizatorul după e-mail", index: "uq_users_email",
    run: () => db.users.find({ email: "ana.popescu@example.com" }) },
  { no: "E2", what: "reînnoire: cheia de reîmprospătare după rezumat", index: "uq_refresh_tokens_hash",
    run: () => db.refresh_tokens.find({ token_hash: db.refresh_tokens.findOne({ user_id: ana }).token_hash }) },
  { no: "E3", what: "istoric: analizele unui utilizator, cele mai noi întâi", index: "ix_skin_analyses_user_created",
    noSort: true, run: () => db.skin_analyses.find({ user_id: ana }).sort({ created_at: -1 }).limit(20) },
  { no: "E4", what: "scanare: produsul după codul de bare", index: "uq_products_barcode",
    run: () => db.products.find({ barcode: "3401575645851" }) },
  { no: "E5", what: "calendar: zilele de jurnal ale unei luni", index: "uq_daily_logs_user_date",
    run: () => db.daily_logs.find({ user_id: ana, log_date: { $gte: ISODate("2026-10-01T00:00:00Z"), $lt: ISODate("2026-11-01T00:00:00Z") } }) },
  { no: "E6", what: "jurnal: fotografia de progres a unei zile", index: "uq_photos_log",
    run: () => db.photos.find({ log_id: db.photos.findOne({ kind: "PROGRESS" }).log_id }) },
  { no: "E7", what: "rezultat: fotografia după cheia hărții de căldură", index: "uq_photos_heatmap",
    run: () => db.photos.find({ heatmap_key: db.photos.findOne({ heatmap_key: { $gt: "" } }).heatmap_key }) },
];

let failures = 0;
for (const c of CASES) {
  const e = c.run().explain("executionStats");
  const st = e.executionStats;
  const plan = stages(e.queryPlanner.winningPlan);
  const usesIndex = plan.some((s) => s === "IXSCAN(" + c.index + ")" || s.includes("(" + c.index + ")"));
  const collscan = plan.some((s) => s.startsWith("COLLSCAN"));
  const sorted = plan.some((s) => s === "SORT");
  const tight = st.totalKeysExamined <= st.nReturned && st.totalDocsExamined <= st.nReturned;
  const ok = usesIndex && !collscan && !(c.noSort && sorted) && tight && st.nReturned > 0;
  if (!ok) failures++;
  print(`${c.no} ${c.what}: plan ${plan.join(" <- ")} | chei citite ${st.totalKeysExamined}, documente citite ${st.totalDocsExamined}, întoarse ${st.nReturned} -> ${ok ? "OK" : "PROBLEMĂ"}`);
}
print(failures === 0 ? `EXPLAIN OK ${CASES.length}/${CASES.length}` : `EXPLAIN FAILED: ${failures}`);
if (failures) quit(1);
