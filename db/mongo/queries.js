// =====================================================================================
// Interogări numerotate (Task M6), perechea MongoDB a fișierului db/oracle/queries.sql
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
// Interogări: Q01 Q02 Q03 Q04 Q07 Q11 Q12 Q17 Q25 Q33 (celelalte din Oracle urmează în M8)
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

// =====================================================================================
// 7. Interogări avansate
// =====================================================================================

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

// =====================================================================================
// Rezumat
// =====================================================================================
const failed = results.filter((r) => !r.ok).map((r) => r.no);
print(failed.length === 0
  ? `QUERIES OK ${results.length}/${results.length}`
  : `QUERIES FAILED ${failed.length}/${results.length}: ${failed.join(", ")}`);
if (failed.length) quit(1);
