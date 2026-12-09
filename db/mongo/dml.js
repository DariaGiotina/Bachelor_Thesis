// =====================================================================================
// Modificări de date, erori așteptate și tranzacții (Task M9), perechea MongoDB a fișierului
// db/oracle/dml.sql. Rulare după setup.js și seed.js, din folderul db/mongo:
//   mongosh --quiet mongodb://localhost:27017/skincare dml.js
//
// Totul se face pe un utilizator de test (aceleași chei ca în Oracle), șters la sfârșit prin
// eraseUser, așa că datele comune rămân neschimbate (7 utilizatori, 14 fotografii). Fiecare
// instrucțiune care trebuie să eșueze afișează „X.Y așteptat: ...”; dacă reușește sau dă altă
// eroare, scriptul se oprește la final cu cod de ieșire 1.
//
// Diferențe față de Oracle, din natura bazei de date: MongoDB nu are valori implicite (DEFAULT),
// deci câmpurile se scriu explicit; nu are chei străine (ștergerea unui ingredient folosit și
// vârsta minimă rămân reguli ale backend-ului, vezi schema/not_in_validators.md); nu are puncte
// de salvare (SAVEPOINT), doar anularea întregii tranzacții; nu are drepturi pe coloane sau
// tabele în containerul local (utilizatorul aplicației de pe Atlas are readWrite pe baza skincare).
// =====================================================================================

load("functions.js");

const demoUser = UUID("0d000000-0000-4000-8000-000000000001");
const demoAnalysis = UUID("0d000000-0000-4000-8000-0000000000a1");
const demoRoutine = UUID("0d000000-0000-4000-8000-0000000000b1");
const demoFamily = UUID("0d000000-0000-4000-8000-0000000000d1");
const demoToken = [null, UUID("0d000000-0000-4000-8000-0000000000e1"), UUID("0d000000-0000-4000-8000-0000000000e2"),
                   UUID("0d000000-0000-4000-8000-0000000000e3")];
const anaAmRoutine = UUID("1c4091b8-b058-52bc-8e69-4129ef46b748");   // rutina model din datele de test
const day = ISODate("2026-11-20T00:00:00Z");
const in30days = () => new Date(Date.now() + 30 * 24 * 3600 * 1000);
// rezumat SHA-256 în hexazecimal, ca STANDARD_HASH(..., 'SHA256') din Oracle
const sha256 = (text) => require("crypto").createHash("sha256").update(text).digest("hex");

let failures = 0;
const shown = [];

// rulează fn, care trebuie să eșueze cu eroarea descrisă de test(e)
function expectError(label, fn, test) {
  try {
    fn();
    print("FAIL  " + label + ": instrucțiunea a reușit");
    failures++;
  } catch (e) {
    if (test(e)) {
      shown.push(label);
      print(label + " așteptat: " + (e.code !== undefined ? "[" + e.code + "] " : "") + String(e.message).split("\n")[0].slice(0, 160));
    } else {
      print("FAIL  " + label + ": altă eroare: " + e.code + " " + e.message);
      failures++;
    }
  }
}
const duplicateKey = (e) => e.code === 11000;          // E11000: valoare dublă într-un index unic
const validation = (e) => e.code === 121;              // DocumentValidationFailure: validatorul a refuzat
const code = (c) => (e) => e.code === c;               // codurile funcțiilor din functions.js

// =====================================================================================
// 0. Pregătire: utilizatorul de test rămas dintr-o rulare oprită la jumătate se șterge
// =====================================================================================
try {
  eraseUser(demoUser);
  print("Utilizator de test rămas dintr-o rulare anterioară, șters.");
} catch (e) {
  if (e.code !== -20008) throw e;
}

// =====================================================================================
// 1. Inserări
// =====================================================================================

// 1.1 insertOne: un utilizator. Valorile implicite din Oracle (language, time_zone,
//     failed_logins) se scriu explicit
db.users.insertOne({
  _id: demoUser, schema_version: 1, email: "test.dml@example.com",
  password_hash: "$argon2id$v=19$m=65536,t=3,p=4$ZGVtb3NhbHQ$ZGVtb2hhc2hkZW1vaGFzaA",
  first_name: "Test", last_name: "Demo", date_of_birth: ISODate("1998-05-14T00:00:00Z"),
  skin_profile: { skin_type: "combination", main_concern: "acne", climate: "temperate" },
  language: "ro", time_zone: "Europe/Bucharest", created_at: ISODate("2026-11-20T07:55:00Z"),
  account_status: { email_verified_at: null, failed_logins: NumberInt(0), locked_until: null, deletion_requested_at: null },
  reminders: [],
});

// 1.2 $push cu $each și $slice: cele două mementouri adăugate într-o singură actualizare;
//     $slice: 2 păstrează cel mult două elemente (unul pe perioadă), oricâte s-ar adăuga.
//     insertMany: consimțămintele obligatorii, trei documente într-o singură operație
db.users.updateOne({ _id: demoUser }, { $push: { reminders: { $each: [
  { period: "AM", time_of_day: "07:30", enabled: true },
  { period: "PM", time_of_day: "21:00", enabled: true }], $slice: 2 } } });
db.consents.insertMany(["privacy_policy", "photo_processing", "health_data"].map((t) => ({
  _id: UUID(), schema_version: 1, user_id: demoUser, consent_type: t, policy_version: "1.0",
  granted_at: ISODate("2026-11-20T07:56:00Z"), withdrawn_at: null })));

// 1.3 O analiză cu cele patru probabilități și răspunsurile, într-un singur document
db.skin_analyses.insertOne({
  _id: demoAnalysis, schema_version: 1, user_id: demoUser, created_at: ISODate("2026-11-20T08:10:00Z"),
  model_version: "skin_concern_dinov2@6ed60809e644c604", status: "answered", ood_score: Double(0.305),
  answers: [
    { question_id: NumberInt(1), option_value: "AGE_18_TO_29" }, { question_id: NumberInt(2), option_value: "head_or_neck" },
    { question_id: NumberInt(3), option_value: "itching" }, { question_id: NumberInt(3), option_value: "burning" }],
  predictions: [
    { concern_code: "acne", probability: Double(0.64) }, { concern_code: "eczema_dermatitis", probability: Double(0.11) },
    { concern_code: "redness_rosacea", probability: Double(0.15) }, { concern_code: "normal_other", probability: Double(0.10) }],
  zone_assessments: [], photo_ids: [],
});

// 1.4 Perechea lui INSERT ... SELECT: o agregare citește rutina de dimineață a altui utilizator
//     și, prin etapa $merge, scrie rutina nouă (cu pașii copiați și analiza ca sursă)
db.routines.aggregate([
  { $match: { _id: anaAmRoutine } },
  { $project: { _id: demoRoutine, schema_version: 1, user_id: demoUser, period: "AM", complexity_level: "advanced",
                created_at: ISODate("2026-11-20T08:15:00Z"), source_analysis_id: demoAnalysis, steps: "$steps" } },
  { $merge: { into: "routines", on: "_id", whenMatched: "fail", whenNotMatched: "insert" } },
]);

// 1.5 Un jeton de verificare a adresei de e-mail, folosit după 5 minute
db.one_time_tokens.insertOne({
  _id: UUID(), schema_version: 1, user_id: demoUser, purpose: "email_verification", token_hash: sha256("demo-verify"),
  created_at: ISODate("2026-11-20T08:00:00Z"), expires_at: ISODate("2026-11-21T08:00:00Z"),
  used_at: ISODate("2026-11-20T08:05:00Z") });

// =====================================================================================
// 2. Actualizări
// =====================================================================================

// 2.1 Actualizare cu pipeline și $switch (perechea lui UPDATE cu subinterogare și CASE): nivelul
//     rutinei se recalculează din numărul de pași
db.routines.updateMany({ user_id: demoUser }, [{ $set: { complexity_level: { $switch: { branches: [
  { case: { $gte: [{ $size: "$steps" }, 7] }, then: "advanced" },
  { case: { $gte: [{ $size: "$steps" }, 5] }, then: "intermediate" }], default: "basic" } } } }]);

// 2.2 arrayFilters (perechea lui CASE pe rânduri): ora fiecărui memento se schimbă după perioadă
db.users.updateOne({ _id: demoUser },
  { $set: { "reminders.$[am].time_of_day": "07:00", "reminders.$[pm].time_of_day": "21:30" } },
  { arrayFilters: [{ "am.period": "AM" }, { "pm.period": "PM" }] });

// 2.3 Perechea subinterogării corelate: momentul folosirii jetonului se citește, apoi devine
//     momentul verificării adresei, doar dacă adresa nu era deja verificată
const verify = db.one_time_tokens.find({ user_id: demoUser, purpose: "email_verification", used_at: { $ne: null } })
  .sort({ used_at: -1 }).limit(1).toArray();
if (verify.length) {
  db.users.updateOne({ _id: demoUser, "account_status.email_verified_at": null },
                     { $set: { "account_status.email_verified_at": verify[0].used_at } });
}

// 2.4 $inc și operatorul poziţional $: două încercări de autentificare greșite, apoi resetare;
//     mementoul de seară se dezactivează și se reactivează prin elementul găsit de filtru
db.users.updateOne({ _id: demoUser }, { $inc: { "account_status.failed_logins": 2 } });
const failedLogins = db.users.findOne({ _id: demoUser }).account_status.failed_logins;
db.users.updateOne({ _id: demoUser }, { $set: { "account_status.failed_logins": NumberInt(0) } });
db.users.updateOne({ _id: demoUser, "reminders.period": "PM" }, { $set: { "reminders.$.enabled": false } });
db.users.updateOne({ _id: demoUser, "reminders.period": "PM" }, { $set: { "reminders.$.enabled": true } });

const r2 = db.routines.findOne({ _id: demoRoutine });
const u2 = db.users.findOne({ _id: demoUser });
print("2. rutină: " + r2.complexity_level + ", " + r2.steps.length + " pași | mementouri: "
      + u2.reminders.map((m) => m.period + " " + m.time_of_day).join(", ")
      + " | e-mail verificat: " + u2.account_status.email_verified_at.toISOString()
      + " | încercări greșite înainte de resetare: " + failedLogins);

// =====================================================================================
// 3. Upsert, $addToSet, $pull, deleteMany
// =====================================================================================

// 3.1 updateOne cu upsert (perechea lui MERGE): dacă ziua există se schimbă nota, altfel se
//     inserează documentul zilei. Rulat de două ori: prima dată inserează, a doua oară actualizează.
//     Indexul unic (user_id, log_date) garantează o singură zi chiar la cereri simultane
for (const note of ["Prima notă.", "Notă corectată."]) {
  const r = db.daily_logs.updateOne({ user_id: demoUser, log_date: day },
    { $set: { notes: note }, $setOnInsert: { _id: UUID(), schema_version: 1, product_uses: [], progress_photo_id: null } },
    { upsert: true });
  print("3.1 upsert: " + (r.upsertedCount ? "inserat" : "actualizat (" + r.modifiedCount + ")"));
}

// produsele bifate dimineața: toate produsele rutinei ($push cu $each)
const routineProducts = r2.steps.filter((s) => s.product_id !== null).map((s) => s.product_id);
db.daily_logs.updateOne({ user_id: demoUser, log_date: day }, { $push: { product_uses: { $each:
  routineProducts.map((p) => ({ product_id: p, period: "AM", used_at: ISODate("2026-11-20T06:30:00Z") })) } } });

// o mască seara, adăugată de două ori cu $addToSet: a doua oară nu se mai adaugă (element identic)
const mask = db.products.find({ category: "mask" }).sort({ name: 1 }).limit(1).toArray()[0];
for (let i = 0; i < 2; i++) {
  db.daily_logs.updateOne({ user_id: demoUser, log_date: day },
    { $addToSet: { product_uses: { product_id: mask._id, period: "PM", used_at: ISODate("2026-11-20T20:00:00Z") } } });
}
const ticksBefore = db.daily_logs.findOne({ user_id: demoUser, log_date: day }).product_uses.length;

// 3.2 $pull (perechea lui DELETE cu subinterogare): se scot din jurnal toate măștile bifate
const maskIds = db.products.distinct("_id", { category: "mask" });
db.daily_logs.updateMany({ user_id: demoUser }, { $pull: { product_uses: { product_id: { $in: maskIds } } } });
const l3 = db.daily_logs.findOne({ user_id: demoUser, log_date: day });
print("3.2 notă: " + l3.notes + " | produse bifate: " + ticksBefore + " înainte de $pull, " + l3.product_uses.length + " după");

// 3.3 deleteMany: jetoanele de o singură folosință deja folosite ale utilizatorului
print("3.3 jetoane folosite șterse: " + db.one_time_tokens.deleteMany({ user_id: demoUser, used_at: { $ne: null } }).deletedCount);

// =====================================================================================
// 4. Fotografii prin funcțiile din functions.js (documentul fotografiei și referința din
//    analiză sau din ziua de jurnal se scriu în aceeași tranzacție)
// =====================================================================================
for (const shot of ["front", "left", "right"]) addAnalysisPhoto(demoAnalysis, shot);
addProgressPhoto(l3._id, "Prima săptămână");
print("4. fotografii adăugate: 3 la analiză, 1 de progres");

// =====================================================================================
// 5. Instrucțiuni care trebuie să eșueze
// =====================================================================================

// 5.1 Adresă de e-mail duplicată: E11000 pe indexul unic uq_users_email
expectError("5.1", () => db.users.insertOne({ ...db.users.findOne({ email: "ana.popescu@example.com" }), _id: UUID() }),
            duplicateKey);

// 5.2 Probabilitate 1.2: validatorul colecției skin_analyses (interval 0-1)
expectError("5.2", () => db.skin_analyses.updateOne({ _id: demoAnalysis },
  { $set: { "predictions.$[p].probability": Double(1.2) } }, { arrayFilters: [{ "p.concern_code": "acne" }] }), validation);

// 5.3 A doua zi de jurnal pentru aceeași dată: E11000 pe indexul unic uq_daily_logs_user_date
expectError("5.3", () => db.daily_logs.insertOne({ _id: UUID(), schema_version: 1, user_id: demoUser, log_date: day,
  notes: null, progress_photo_id: null, product_uses: [] }), duplicateKey);

// 5.6 A patra fotografie la aceeași analiză: -20003 din addAnalysisPhoto
expectError("5.6", () => addAnalysisPhoto(demoAnalysis, "front"), code(-20003));

// 5.7 Specializare disjunctă: o fotografie PROGRESS cu câmpul analysis_id (al tipului ANALYSIS)
expectError("5.7", () => db.photos.insertOne({ _id: UUID(), schema_version: 1, user_id: demoUser,
  object_key: "photos/0d000000-0000-4000-8000-0000000000f1", content_type: "image/jpeg", captured_at: new Date(),
  kind: "PROGRESS", log_id: l3._id, analysis_id: demoAnalysis }), validation);

// 5.8 Fotografie de progres fără ziua ei de jurnal: -20002 din addProgressPhoto
expectError("5.8", () => addProgressPhoto(UUID("0d000000-0000-4000-8000-0000000000c9"), "Fără zi"), code(-20002));

// 5.9 Tipul unei fotografii nu se schimbă: o fotografie de analiză trecută la PROGRESS nu mai
//     respectă nicio ramură a regulii oneOf
expectError("5.9", () => db.photos.updateOne({ user_id: demoUser, kind: "ANALYSIS" }, { $set: { kind: "PROGRESS" } }),
            validation);

// 5.10 Cod de bare duplicat: E11000 pe indexul unic parțial uq_products_barcode. Un al doilea
//      produs fără cod de bare este acceptat (indexul cuprinde doar codurile existente) și se
//      șterge imediat
const withBarcode = db.products.findOne({ barcode: "3401575645851" });
expectError("5.10", () => db.products.insertOne({ ...withBarcode, _id: UUID() }), duplicateKey);
const noBarcode = { ...db.products.findOne({ barcode: null }), _id: UUID(), name: "Test fără cod de bare" };
db.products.insertOne(noBarcode);
print("5.10 al doilea produs fără cod de bare: acceptat (" + db.products.countDocuments({ barcode: null }) + " produse fără cod)");
db.products.deleteOne({ _id: noBarcode._id });

// =====================================================================================
// 6. Tranzacții
// =====================================================================================

// 6.1 O sesiune nouă (familie de jetoane) cu prima cheie de reîmprospătare
const tokenDoc = (n, revoked) => ({ _id: demoToken[n], schema_version: 1, family_id: demoFamily,
  family_created_at: ISODate("2026-11-20T08:20:00Z"), user_id: demoUser, token_hash: sha256("demo-refresh-" + n),
  expires_at: in30days(), revoked: revoked });
db.refresh_tokens.insertOne(tokenDoc(1, false));

// 6.2 Rotație în ordinea greșită (cheia nouă înainte de revocarea celei vechi): E11000 pe indexul
//     unic parțial uq_refresh_tokens_active_family (o singură cheie nerevocată pe familie)
expectError("6.2", () => db.refresh_tokens.insertOne(tokenDoc(2, false)), duplicateKey);

// 6.3 Rotația corectă, într-o tranzacție: cheia veche se revocă, cheia nouă se inserează; dacă
//     una eșuează, nu rămâne niciuna
_inTransaction((sdb) => {
  sdb.refresh_tokens.updateOne({ _id: demoToken[1] }, { $set: { revoked: true } });
  sdb.refresh_tokens.insertOne(tokenDoc(2, false));
});

// 6.4 Reutilizarea unei chei revocate (semn că a fost furată): cheia se caută după rezumat; fiind
//     revocată, toată familia se revocă, deci și cheia activă a atacatorului
const reuse = _inTransaction((sdb) => {
  const t = sdb.refresh_tokens.findOne({ token_hash: sha256("demo-refresh-1") });
  return t.revoked ? sdb.refresh_tokens.updateMany({ family_id: t.family_id, revoked: false }, { $set: { revoked: true } }).modifiedCount : 0;
});
print("6.4 cheie reutilizată: familia a fost revocată (" + reuse + " cheie activă revocată); chei active rămase: "
      + db.refresh_tokens.countDocuments({ family_id: demoFamily, revoked: false }));

// 6.5 Anularea unei tranzacții (MongoDB nu are SAVEPOINT): nota și jetonul scrise în tranzacție
//     dispar amândouă la abortTransaction
db.daily_logs.updateMany({ user_id: demoUser }, { $set: { notes: "Notă confirmată." } });
const s = db.getMongo().startSession();
s.startTransaction();
s.getDatabase(db.getName()).daily_logs.updateMany({ user_id: demoUser }, { $set: { notes: "Notă care va fi anulată." } });
s.getDatabase(db.getName()).refresh_tokens.insertOne(tokenDoc(3, true));
s.abortTransaction();
s.endSession();
print("6.5 după abortTransaction: notă = " + db.daily_logs.findOne({ user_id: demoUser }).notes
      + " | jeton anulat găsit: " + db.refresh_tokens.countDocuments({ _id: demoToken[3] }));

// 6.6 Exportul datelor utilizatorului (exportUserJson) și câteva valori citite din el
const exp = exportUserJson(demoUser);
print("6.6 export: " + exp.user.email + " | analize " + exp.analyses.length + " | fotografii la analiză "
      + exp.analyses[0].photos.length + " | pași rutină " + exp.routines[0].steps.length
      + " | fotografie de progres " + (exp.daily_logs[0].progress_photo ? "da" : "nu")
      + " | caractere " + EJSON.stringify(exp).length);

// =====================================================================================
// 7. Ștergerea contului prin eraseUser (GDPR art. 17)
// =====================================================================================
// 7.2 o zi nouă în jurnal și fotografia ei, ca în Oracle înainte de ștergere
db.daily_logs.insertOne({ _id: UUID(), schema_version: 1, user_id: demoUser, log_date: ISODate("2026-11-21T00:00:00Z"),
  notes: null, progress_photo_id: null, product_uses: [] });
addProgressPhoto(db.daily_logs.findOne({ user_id: demoUser, log_date: ISODate("2026-11-21T00:00:00Z") })._id, "A doua zi");

// 7.3 marcajul se scrie întâi, apoi toate documentele utilizatorului se șterg într-o tranzacție
const erased = eraseUser(demoUser);
print("7.3 cont șters prin eraseUser; fotografii șterse: " + erased.photos + " | documente șterse: "
      + JSON.stringify(erased.deleted));

// =====================================================================================
// 8. Verificare: niciun document al utilizatorului de test nu a rămas, iar datele comune au
//    din nou numărul din seed.js (7 utilizatori, 14 fotografii)
// =====================================================================================
const left = db.users.countDocuments({ _id: demoUser })
  + ["consents", "one_time_tokens", "refresh_tokens", "skin_analyses", "photos", "routines", "daily_logs"]
    .reduce((n, c) => n + db.getCollection(c).countDocuments({ user_id: demoUser }), 0);
const users = db.users.countDocuments(), photos = db.photos.countDocuments();
print("8. documente rămase ale utilizatorului de test: " + left + " | utilizatori: " + users + " | fotografii: " + photos);
if (left !== 0 || users !== 7 || photos !== 14) { print("FAIL  8: datele comune s-au schimbat"); failures++; }

print(failures === 0 ? "DML OK: " + shown.length + " erori așteptate (" + shown.join(", ") + ")" : "DML FAILED: " + failures);
if (failures) quit(1);
