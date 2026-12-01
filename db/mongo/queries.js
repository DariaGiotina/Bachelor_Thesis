// =====================================================================================
// Interogări numerotate (Tasks M6, M8), perechea MongoDB a fișierului db/oracle/queries.sql
// MongoDB 8.0, baza skincare. Rulare după setup.js și seed.js, din folderul db/mongo:
//   mongosh --quiet mongodb://localhost:27017/skincare queries.js
//
// Fiecare interogare păstrează numărul, enunțul și numărul de rânduri așteptat din Oracle.
// Un „rând” este un document la ieșirea ultimei etape. Data de referință a datelor de test
// este 01.11.2026 (reference_time din db/seed/seed_data.yaml), ca rezultatele să nu se
// schimbe în timp. La final se afișează rezumatul; dacă un număr diferă, scriptul se
// oprește cu cod de ieșire 1.
//
// Coloanele au aceeași ordine ca în Oracle (de aceea $project scrie "$câmp", nu 1).
// Interogări: Q01 Q02 Q03 Q04 Q07 Q11 Q12 Q17 Q25 Q33 (Task M6) și Q14 Q16 Q21 Q26 Q30 Q31 Q32 Q34 (Task M8)
// =====================================================================================

const results = [];

// afișează numărul interogării, rândurile obținute față de cele așteptate și primele rânduri
function show(no, expected, rows) {
  const ok = rows.length === expected && rows.length > 0;
  results.push({ no, ok });
  print(`${no}: ${rows.length} rânduri, așteptat ${expected} -> ${ok ? "OK" : "DIFERIT"}`);
  rows.slice(0, 5).forEach((r) => printjson(r));
  if (rows.length > 5) print(`   ... încă ${rows.length - 5}`);
}

// cheile UUID se afișează ca text, ca în Oracle (CHAR(36))
const uuidText = (expr) => ({ $convert: { input: expr, to: "string", format: "uuid" } });

// =====================================================================================
// 2. Selecție, proiecție, expresii
// =====================================================================================

// Q01 (rânduri așteptate: 14) Să se afișeze mărcile distincte ale produselor, în ordine alfabetică.
// SQL: SELECT DISTINCT + ORDER BY -> $group pe marcă (o grupă = o valoare distinctă) + $sort
const q01 = db.products.aggregate([
  { $group: { _id: "$brand" } },
  { $sort: { _id: 1 } },
  { $project: { _id: 0, marca: "$_id" } },
]).toArray();
show("Q01", 14, q01);

// Q02 (rânduri așteptate: 6) Să se afișeze produsele al căror nume conține „micell”, fără să conteze majusculele, cu mărimea ambalajului sau „necunoscută”.
// SQL: LOWER(name) LIKE '%micell%' + NVL -> $regex cu opțiunea i + $ifNull
const q02 = db.products.aggregate([
  { $match: { name: { $regex: "micell", $options: "i" } } },
  { $sort: { brand: 1, name: 1 } },
  { $project: { _id: 0, produs: "$name", marca: "$brand", ambalaj: { $ifNull: ["$pack_size", "necunoscută"] } } },
]).toArray();
show("Q02", 6, q02);

// Q03 (rânduri așteptate: 4) Să se afișeze analizele cu scorul de fotografie neobișnuită între 0,30 și 0,40 și statusul answered sau uncertain, de la cel mai mare scor.
// SQL: BETWEEN + IN + ORDER BY DESC -> $gte/$lte + $in + sort descrescător
const q03 = db.skin_analyses.find(
  { ood_score: { $gte: 0.30, $lte: 0.40 }, status: { $in: ["answered", "uncertain"] } },
  { _id: 1, status: 1, ood_score: 1 },
).sort({ ood_score: -1 }).toArray();
show("Q03", 4, q03);

// Q04 (rânduri așteptate: 1) Să se afișeze utilizatorii care nu și-au verificat încă adresa de e-mail.
// SQL: IS NULL -> în MongoDB { câmp: null } găsește și câmpul lipsă, și valoarea null
const q04 = db.users.find(
  { "account_status.email_verified_at": null },
  { _id: 0, email: 1, created_at: 1 },
).sort({ created_at: 1 }).toArray();
show("Q04", 1, q04);

// =====================================================================================
// 3. Joncțiuni
// =====================================================================================

// Q07 (rânduri așteptate: 7) Să se afișeze răspunsurile din prima analiză a utilizatoarei ana.popescu@example.com, cu textul întrebării și eticheta variantei (INNER JOIN pe patru tabele).
// SQL: INNER JOIN pe patru tabele -> $lookup la analize, prima după created_at, $unwind pe
// răspunsurile incluse în analiză, $lookup la întrebare; eticheta vine din opțiunile incluse în întrebare
const q07 = db.users.aggregate([
  { $match: { email: "ana.popescu@example.com" } },
  { $lookup: { from: "skin_analyses", localField: "_id", foreignField: "user_id", as: "a",
               pipeline: [{ $sort: { created_at: 1 } }, { $limit: 1 }] } },
  { $unwind: "$a" },
  { $unwind: "$a.answers" },
  { $lookup: { from: "questions", localField: "a.answers.question_id", foreignField: "_id", as: "q" } },
  { $unwind: "$q" },
  { $set: { o: { $first: { $filter: { input: "$q.options", as: "o",
                                      cond: { $eq: ["$$o.option_value", "$a.answers.option_value"] } } } } } },
  { $sort: { "q._id": 1, "o.position": 1 } },
  { $project: { _id: 0, question_id: "$q._id", intrebare: "$q.text", raspuns: "$o.label" } },
]).toArray();
show("Q07", 7, q07);

// Q11 (rânduri așteptate: 7) Să se afișeze toți utilizatorii cu numărul lor de analize, inclusiv cei fără nicio analiză (LEFT JOIN).
// SQL: LEFT JOIN + COUNT -> $lookup păstrează utilizatorul și cu o listă goală; $size o numără
const q11 = db.users.aggregate([
  { $lookup: { from: "skin_analyses", localField: "_id", foreignField: "user_id", as: "a",
               pipeline: [{ $project: { _id: 1 } }] } },
  { $project: { _id: 0, email: 1, analize: { $size: "$a" } } },
  { $sort: { analize: -1, email: 1 } },
]).toArray();
show("Q11", 7, q11);

// Q12 (rânduri așteptate: 1) Să se afișeze ingredientele care nu apar în niciun produs (RIGHT JOIN).
// SQL: RIGHT JOIN + IS NULL -> $lookup din ingrediente spre produse, apoi lista de produse goală
const q12 = db.ingredients.aggregate([
  { $lookup: { from: "products", localField: "_id", foreignField: "ingredients.ingredient_id", as: "p",
               pipeline: [{ $project: { _id: 1 } }] } },
  { $match: { p: { $size: 0 } } },
  { $sort: { inci_name: 1 } },
  { $project: { _id: 0, inci_name: 1, score: 1 } },
]).toArray();
show("Q12", 1, q12);

// =====================================================================================
// 4. Operatori pe mulțimi
// =====================================================================================

// Q14 (rânduri așteptate: 5) Să se afișeze utilizatorii care au un memento sau o rutină (UNION elimină duplicatele).
// SQL: UNION -> $unionWith adaugă documentele altei colecții; $group pe user_id elimină duplicatele
const q14 = db.users.aggregate([
  { $match: { "reminders.0": { $exists: true } } },
  { $project: { _id: 0, user_id: "$_id" } },
  { $unionWith: { coll: "routines", pipeline: [{ $project: { _id: 0, user_id: "$user_id" } }] } },
  { $group: { _id: "$user_id" } },
  { $project: { _id: 0, user_id: uuidText("$_id") } },
  { $sort: { user_id: 1 } },
]).toArray();
show("Q14", 5, q14);

// Q16 (rânduri așteptate: 2) Să se afișeze utilizatorii care nu au nicio analiză (MINUS).
// SQL: MINUS -> mulțimea tuturor utilizatorilor $setDifference mulțimea celor cu analize
const q16 = db.users.aggregate([
  { $group: { _id: null, toti: { $addToSet: "$_id" } } },
  { $lookup: { from: "skin_analyses", pipeline: [{ $group: { _id: null, cu_analize: { $addToSet: "$user_id" } } }], as: "a" } },
  { $project: { _id: 0, rest: { $setDifference: ["$toti", { $ifNull: [{ $first: "$a.cu_analize" }, []] }] } } },
  { $unwind: "$rest" },
  { $project: { user_id: uuidText("$rest") } },
  { $sort: { user_id: 1 } },
]).toArray();
show("Q16", 2, q16);

// =====================================================================================
// 5. Subinterogări
// =====================================================================================

// Q17 (rânduri așteptate: 9) Să se afișeze produsele care conțin cel puțin un ingredient marcat ca parfum (IN cu subinterogare).
// SQL: IN cu subinterogare -> $lookup la ingredientele produsului, apoi $elemMatch pe marcaj
const q17 = db.products.aggregate([
  { $lookup: { from: "ingredients", localField: "ingredients.ingredient_id", foreignField: "_id", as: "ing",
               pipeline: [{ $project: { flags: 1 } }] } },
  { $match: { ing: { $elemMatch: { flags: "fragrance" } } } },
  { $sort: { brand: 1, name: 1 } },
  { $project: { _id: 0, name: 1, brand: 1 } },
]).toArray();
show("Q17", 9, q17);

// Q21 (rânduri așteptate: 5) Să se afișeze ingredientele cu scorul cel mai mare (>= ALL).
// SQL: score >= ALL (subinterogare) -> maximul calculat o dată ($lookup cu pipeline fără legătură),
// apoi $match cu $expr (a fi >= toate valorile înseamnă a fi >= maximul lor)
const q21 = db.ingredients.aggregate([
  { $lookup: { from: "ingredients", pipeline: [{ $group: { _id: null, maxim: { $max: "$score" } } }], as: "m" } },
  { $match: { $expr: { $gte: ["$score", { $first: "$m.maxim" }] } } },
  { $project: { _id: 0, inci_name: "$inci_name", score: "$score" } },
  { $sort: { inci_name: 1 } },
]).toArray();
show("Q21", 5, q21);

// =====================================================================================
// 6. Grupare
// =====================================================================================

// Q25 (rânduri așteptate: 3) Să se afișeze, pentru fiecare categorie, numărul de probabilități, media, minimul și maximul, doar pentru categoriile cu media peste 0,20.
// SQL: GROUP BY + HAVING -> $unwind pe predicții, $group, apoi $match după grupare
const q25 = db.skin_analyses.aggregate([
  { $unwind: "$predictions" },
  { $group: { _id: "$predictions.concern_code", numar: { $sum: 1 }, media: { $avg: "$predictions.probability" },
              minim: { $min: "$predictions.probability" }, maxim: { $max: "$predictions.probability" },
              suma: { $sum: "$predictions.probability" } } },
  { $match: { media: { $gt: 0.20 } } },
  { $project: { _id: 0, concern_code: "$_id", numar: "$numar", media: { $round: ["$media", 4] }, minim: "$minim", maxim: "$maxim",
                suma: { $round: ["$suma", 4] } } },
  { $sort: { media: -1 } },
]).toArray();
show("Q25", 3, q25);

// Q26 (rânduri așteptate: 3) Să se afișeze numărul de analize pentru fiecare lună și status.
// SQL: TO_CHAR(created_at, 'YYYY-MM') + GROUP BY -> $dateToString (UTC) + $group pe două chei
const q26 = db.skin_analyses.aggregate([
  { $group: { _id: { luna: { $dateToString: { date: "$created_at", format: "%Y-%m", timezone: "UTC" } }, status: "$status" },
              analize: { $sum: 1 } } },
  { $project: { _id: 0, luna: "$_id.luna", status: "$_id.status", analize: "$analize" } },
  { $sort: { luna: 1, status: 1 } },
]).toArray();
show("Q26", 3, q26);

// Q30 (rânduri așteptate: 3) Să se afișeze numărul de ingrediente din fiecare bandă de siguranță (CASE).
// SQL: CASE WHEN ... în GROUP BY -> $switch calculează banda, $group numără
const q30 = db.ingredients.aggregate([
  { $group: { _id: { $switch: { branches: [
                { case: { $gte: ["$score", 70] }, then: "safe" },
                { case: { $gte: ["$score", 40] }, then: "caution" },
              ], default: "irritant" } },
              ingrediente: { $sum: 1 } } },
  { $project: { _id: 0, banda: "$_id", ingrediente: "$ingrediente" } },
  { $sort: { ingrediente: -1, banda: 1 } },
]).toArray();
show("Q30", 3, q30);

// =====================================================================================
// 7. Interogări avansate
// =====================================================================================

// Q31 (rânduri așteptate: 2) Să se afișeze utilizatorii care pe 20.10.2026 au bifat dimineața toate produsele rutinei lor curente de dimineață (diviziune relațională: nu există niciun produs al rutinei care să nu fi fost bifat).
// SQL: NOT EXISTS (produsele rutinei MINUS produsele bifate) -> $setIsSubset(produsele rutinei,
// produsele bifate); rutina curentă = ultima după created_at ($sort + $limit în $lookup)
const q31 = db.users.aggregate([
  { $lookup: { from: "routines", let: { u: "$_id" }, as: "r", pipeline: [
      { $match: { $expr: { $and: [{ $eq: ["$user_id", "$$u"] }, { $eq: ["$period", "AM"] }] } } },
      { $sort: { created_at: -1 } }, { $limit: 1 }] } },
  { $lookup: { from: "daily_logs", let: { u: "$_id" }, as: "l", pipeline: [
      { $match: { $expr: { $and: [{ $eq: ["$user_id", "$$u"] }, { $eq: ["$log_date", ISODate("2026-10-20T00:00:00Z")] }] } } }] } },
  { $match: { "r.0": { $exists: true }, "l.0": { $exists: true } } },
  { $set: { rutina: { $first: "$r" }, zi: { $first: "$l" } } },
  { $set: {
      necesare: { $setDifference: ["$rutina.steps.product_id", [null]] },
      bifate: { $map: { input: { $filter: { input: "$zi.product_uses", as: "p", cond: { $eq: ["$$p.period", "AM"] } } },
                        as: "p", in: "$$p.product_id" } } } },
  { $match: { $expr: { $setIsSubset: ["$necesare", "$bifate"] } } },
  { $project: { _id: 0, email: "$email" } },
  { $sort: { email: 1 } },
]).toArray();
show("Q31", 2, q31);

// Q32 (rânduri așteptate: 5) Să se afișeze ultima analiză a fiecărui utilizator cu categoria principală și încrederea generală (WITH, expresie de tabel comună, peste vederea v_analysis_result).
// SQL: ROW_NUMBER() ... WHERE nr = 1 peste vedere -> $group cu acumulatorul $top (primul document
// în ordinea created_at descrescătoare) peste vederea MongoDB v_analysis_result
const q32 = db.v_analysis_result.aggregate([
  { $group: { _id: "$user_id", ultima: { $top: { sortBy: { created_at: -1 }, output: {
      created_at: "$created_at", status: "$status", top_concern: "$top_concern", overall_confidence: "$overall_confidence" } } } } },
  { $lookup: { from: "users", localField: "_id", foreignField: "_id", as: "u" } },
  { $project: { _id: 0, email: { $first: "$u.email" }, created_at: "$ultima.created_at", status: "$ultima.status",
                top_concern: "$ultima.top_concern", overall_confidence: "$ultima.overall_confidence" } },
  { $sort: { email: 1 } },
]).toArray();
show("Q32", 5, q32);

// Q33 (rânduri așteptate: 5) Să se afișeze cea mai lungă serie de zile consecutive din jurnal pentru fiecare utilizator (funcție fereastră: zilele unei serii au aceeași diferență dată - număr de ordine).
// SQL: ROW_NUMBER() OVER (PARTITION BY ... ORDER BY ...) -> $setWindowFields cu $documentNumber;
// data minus numărul de ordine (în zile) este aceeași pentru toate zilele unei serii
const q33 = db.daily_logs.aggregate([
  { $setWindowFields: { partitionBy: "$user_id", sortBy: { log_date: 1 }, output: { n: { $documentNumber: {} } } } },
  { $set: { grupa: { $dateSubtract: { startDate: "$log_date", unit: "day", amount: "$n" } } } },
  { $group: { _id: { user: "$user_id", grupa: "$grupa" }, zile: { $sum: 1 } } },
  { $group: { _id: "$_id.user", cea_mai_lunga_serie: { $max: "$zile" } } },
  { $project: { _id: 0, user_id: uuidText("$_id"), cea_mai_lunga_serie: "$cea_mai_lunga_serie" } },
  { $sort: { cea_mai_lunga_serie: -1, user_id: 1 } },
]).toArray();
show("Q33", 5, q33);

// Q34 (rânduri așteptate: 5) Să se afișeze primele 5 produse după scorul de siguranță, cu marcajele lor (FETCH FIRST peste vederea v_product_safety).
// SQL: ORDER BY ... FETCH FIRST 5 ROWS ONLY -> $sort + $limit; marcajele, tablou în MongoDB, se
// unesc în text cu „, ” ca LISTAGG (NULL când nu există niciun marcaj)
const q34 = db.v_product_safety.aggregate([
  { $match: { safety_score: { $ne: null } } },
  { $sort: { safety_score: -1, name: 1 } },
  { $limit: 5 },
  { $project: { _id: 0, name: "$name", brand: "$brand", safety_score: "$safety_score", ingredients: "$ingredients",
                safe_count: "$safe_count", caution_count: "$caution_count", irritant_count: "$irritant_count",
                flags: { $cond: [{ $eq: [{ $size: "$flags" }, 0] }, null,
                  { $reduce: { input: "$flags", initialValue: "", in: {
                      $cond: [{ $eq: ["$$value", ""] }, "$$this", { $concat: ["$$value", ", ", "$$this"] }] } } }] } } },
]).toArray();
show("Q34", 5, q34);

// =====================================================================================
// Rezumat
// =====================================================================================
const failed = results.filter((r) => !r.ok).map((r) => r.no);
print(failed.length === 0
  ? `QUERIES OK ${results.length}/${results.length}`
  : `QUERIES FAILED ${failed.length}/${results.length}: ${failed.join(", ")}`);
if (failed.length) quit(1);
