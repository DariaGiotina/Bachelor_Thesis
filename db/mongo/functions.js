// =====================================================================================
// Funcții MongoDB (Task M7): exportUserJson(userId), perechea funcției PL/SQL
// export_user_json din db/oracle/plsql.sql (dreptul de acces și portabilitatea datelor,
// GDPR art. 15 și 20).
//
// Atlas Free nu rulează JavaScript pe server, iar $function, $accumulator și $where sunt
// depreciate din MongoDB 8.0, așa că funcția este o funcție JavaScript din mongosh. Ea doar
// verifică parametrul și trimite O SINGURĂ agregare, care rulează în întregime pe server și
// construiește documentul. Backend-ul va trimite aceeași agregare din Python (Task D3.4).
//
// Încărcare și apel, din folderul db/mongo:
//   mongosh --quiet mongodb://localhost:27017/skincare
//   > load("functions.js")
//   > exportUserJson("<user_id>")          // text UUID sau UUID("...")
//
// Documentul are aceleași chei, în aceeași ordine și cu aceleași sortări ca exportul Oracle;
// datele calendaristice sunt text AAAA-LL-ZZ, momentele text ISO 8601 în UTC, cheile UUID text.
// Nu conține rezumatul parolei, rezumatele jetoanelor și starea contului (date de securitate,
// nu date despre persoană).
// =====================================================================================

// cheie UUID ca text (8-4-4-4-12, litere mici), forma folosită de Oracle și de API
const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// expresii de agregare refolosite: moment -> text ISO în UTC, zi -> AAAA-LL-ZZ, UUID -> text
function _ts(field) {
  return { $dateToString: { date: field, format: "%Y-%m-%dT%H:%M:%S.%LZ", timezone: "UTC", onNull: null } };
}
function _day(field) {
  return { $dateToString: { date: field, format: "%Y-%m-%d", timezone: "UTC", onNull: null } };
}
function _uuid(field) {
  return { $convert: { input: field, to: "string", format: "uuid", onNull: null } };
}

function exportUserJson(userId) {
  // 1. verificarea parametrului (perechea lui RAISE_APPLICATION_ERROR din Oracle)
  if (userId === undefined || userId === null || userId === "") {
    throw new Error("exportUserJson: parametrul userId lipsește.");
  }
  let id;
  if (typeof userId === "string") {
    const text = userId.trim().toLowerCase();
    if (!UUID_TEXT.test(text)) {
      throw new Error("exportUserJson: '" + userId + "' nu este un UUID valid (8-4-4-4-12 hexazecimal).");
    }
    id = UUID(text);
  } else if (userId instanceof Binary && userId.sub_type === 4) {
    id = userId;
  } else {
    throw new Error("exportUserJson: userId trebuie să fie text UUID sau UUID(\"...\").");
  }

  // 2. o singură agregare pe server: utilizatorul și, prin $lookup, tot ce îi aparține
  const pipeline = [
    { $match: { _id: id } },

    // consimțăminte, în ordinea acordării
    { $lookup: { from: "consents", localField: "_id", foreignField: "user_id", as: "consents", pipeline: [
      { $sort: { granted_at: 1, consent_type: 1 } },
      { $project: { _id: 0, consent_type: "$consent_type", policy_version: "$policy_version",
                    granted_at: _ts("$granted_at"), withdrawn_at: _ts("$withdrawn_at") } },
    ] } },

    // analize, cu predicții, răspunsuri (cheia întrebării în loc de număr) și fotografii
    { $lookup: { from: "skin_analyses", localField: "_id", foreignField: "user_id", as: "analyses", pipeline: [
      { $sort: { created_at: 1 } },
      { $lookup: { from: "questions", localField: "answers.question_id", foreignField: "_id", as: "qs",
                   pipeline: [{ $project: { field_key: 1 } }] } },
      { $lookup: { from: "photos", localField: "_id", foreignField: "analysis_id", as: "photos", pipeline: [
        { $match: { kind: "ANALYSIS" } },
        { $sort: { shot_type: 1 } },
        { $project: { _id: 0, object_key: "$object_key", shot_type: "$shot_type", heatmap_key: { $ifNull: ["$heatmap_key", null] } } },
      ] } },
      { $project: {
        _id: 0,
        analysis_id: _uuid("$_id"),
        created_at: _ts("$created_at"),
        model_version: "$model_version",
        status: "$status",
        ood_score: { $ifNull: ["$ood_score", null] },
        predictions: { $map: {
          input: { $sortArray: { input: "$predictions", sortBy: { probability: -1, concern_code: 1 } } },
          as: "p", in: { concern_code: "$$p.concern_code", probability: "$$p.probability" } } },
        answers: { $map: {
          input: { $sortArray: { input: "$answers", sortBy: { question_id: 1, option_value: 1 } } },
          as: "a", in: {
            question: { $first: { $map: {
              input: { $filter: { input: "$qs", as: "q", cond: { $eq: ["$$q._id", "$$a.question_id"] } } },
              as: "q", in: "$$q.field_key" } } },
            option: "$$a.option_value" } } },
        photos: "$photos",
      } },
    ] } },

    // rutine, cu pașii în ordine; numele produsului este copia din pas (null fără produs)
    { $lookup: { from: "routines", localField: "_id", foreignField: "user_id", as: "routines", pipeline: [
      { $sort: { created_at: 1 } },
      { $project: {
        _id: 0,
        routine_id: _uuid("$_id"),
        period: "$period",
        complexity_level: "$complexity_level",
        created_at: _ts("$created_at"),
        source_analysis_id: _uuid({ $ifNull: ["$source_analysis_id", null] }),
        steps: { $map: {
          input: { $sortArray: { input: "$steps", sortBy: { step_no: 1 } } },
          as: "s", in: { step_no: "$$s.step_no", category: "$$s.category", product: { $ifNull: ["$$s.name", null] },
                         instruction: "$$s.instruction", duration_sec: "$$s.duration_sec" } } },
      } },
    ] } },

    // zilele din jurnal, cu produsele bifate (numele din products) și fotografia de progres
    { $lookup: { from: "daily_logs", localField: "_id", foreignField: "user_id", as: "daily_logs", pipeline: [
      { $sort: { log_date: 1 } },
      { $lookup: { from: "products", localField: "product_uses.product_id", foreignField: "_id", as: "prods",
                   pipeline: [{ $project: { name: 1 } }] } },
      { $lookup: { from: "photos", localField: "_id", foreignField: "log_id", as: "pp",
                   pipeline: [{ $match: { kind: "PROGRESS" } }, { $project: { object_key: "$object_key" } }] } },
      { $project: {
        _id: 0,
        log_date: _day("$log_date"),
        notes: { $ifNull: ["$notes", null] },
        products_used: { $map: {
          input: { $sortArray: { input: "$product_uses", sortBy: { used_at: 1 } } },
          as: "u", in: {
            period: "$$u.period",
            product: { $first: { $map: {
              input: { $filter: { input: "$prods", as: "p", cond: { $eq: ["$$p._id", "$$u.product_id"] } } },
              as: "p", in: "$$p.name" } } },
            used_at: _ts("$$u.used_at") } } },
        progress_photo: { $ifNull: [{ $first: "$pp.object_key" }, null] },
      } },
    ] } },

    // documentul final, cu cheile în ordinea exportului Oracle
    { $project: {
      _id: 0,
      exported_at: _ts("$$NOW"),
      user: {
        user_id: _uuid("$_id"),
        email: "$email",
        first_name: "$first_name",
        last_name: "$last_name",
        date_of_birth: _day("$date_of_birth"),
        skin_type: "$skin_profile.skin_type",
        main_concern: "$skin_profile.main_concern",
        climate: "$skin_profile.climate",
        language: "$language",
        time_zone: "$time_zone",
        created_at: _ts("$created_at"),
        email_verified_at: _ts({ $ifNull: ["$account_status.email_verified_at", null] }),
      },
      consents: "$consents",
      reminders: { $map: {
        input: { $sortArray: { input: { $ifNull: ["$reminders", []] }, sortBy: { period: 1 } } },
        as: "r", in: { period: "$$r.period", time_of_day: "$$r.time_of_day", enabled: "$$r.enabled" } } },
      analyses: "$analyses",
      routines: "$routines",
      daily_logs: "$daily_logs",
    } },
  ];

  const result = db.getCollection("users").aggregate(pipeline).toArray();
  if (result.length === 0) {
    // perechea erorii -20008 din Oracle
    const h = id.toString("hex");
    const text = [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-");
    throw new Error("exportUserJson: utilizatorul " + text + " nu există.");
  }
  return result[0];
}

// =====================================================================================
// Funcții de scriere (Task M9): perechile pachetului photo_api și ale funcției erase_user din
// db/oracle/plsql.sql. Fiecare scrie în mai multe documente într-o singură tranzacție (o
// tranzacție MongoDB cere un set de replici: totul sau nimic, ca în Oracle). Erorile poartă
// în câmpul code același număr ca în Oracle (-20001 ... -20008), ca dml.js să le poată verifica.
// =====================================================================================

// eroare cu cod, perechea lui RAISE_APPLICATION_ERROR
function _fail(code, message) {
  const e = new Error(message);
  e.code = code;
  throw e;
}

// parametru UUID: text 8-4-4-4-12 sau UUID("..."), altfel eroare
function _toUuid(fn, value, name) {
  if (typeof value === "string" && UUID_TEXT.test(value.trim().toLowerCase())) return UUID(value.trim().toLowerCase());
  if (value instanceof Binary && value.sub_type === 4) return value;
  throw new Error(fn + ": " + name + " trebuie să fie text UUID sau UUID(\"...\").");
}

// UUID -> text 8-4-4-4-12
function _uuidText(id) {
  const h = id.toString("hex");
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-");
}

// rulează fn(sdb) într-o tranzacție; sdb este baza de date legată de sesiune
function _inTransaction(fn) {
  const session = db.getMongo().startSession();
  try {
    let result;
    session.withTransaction(() => { result = fn(session.getDatabase(db.getName())); });
    return result;
  } finally {
    session.endSession();
  }
}

// O fotografie de analiză (perechea lui photo_api.add_analysis_photo): documentul din photos și
// referința din skin_analyses.photo_ids se scriu împreună. Limita de 3 fotografii este chiar
// condiția actualizării ("photo_ids.2" nu există = mai puțin de 3), deci două cereri simultane
// nu o pot depăși. Întoarce identificatorul fotografiei.
function addAnalysisPhoto(analysisId, shotType, contentType) {
  const aid = _toUuid("addAnalysisPhoto", analysisId, "analysisId");
  return _inTransaction((sdb) => {
    const analysis = sdb.skin_analyses.findOne({ _id: aid }, { user_id: 1, photo_ids: 1 });
    if (!analysis) _fail(-20001, "Analiza " + _uuidText(aid) + " nu există.");
    const photoId = UUID();
    const r = sdb.skin_analyses.updateOne({ _id: aid, "photo_ids.2": { $exists: false } },
                                          { $push: { photo_ids: photoId } });
    if (r.matchedCount === 0) _fail(-20003, "Analiza " + _uuidText(aid) + " are deja 3 fotografii.");
    sdb.photos.insertOne({
      _id: photoId, schema_version: 1, user_id: analysis.user_id,
      object_key: "photos/" + _uuidText(photoId), content_type: contentType || "image/jpeg",
      captured_at: new Date(), kind: "ANALYSIS", analysis_id: aid, shot_type: shotType, heatmap_key: null,
    });
    return photoId;
  });
}

// O fotografie de progres (perechea lui photo_api.add_progress_photo): ziua din jurnal trebuie să
// existe și să nu aibă deja o fotografie (indexul unic parțial uq_photos_log o apără și el).
function addProgressPhoto(logId, caption, contentType) {
  const lid = _toUuid("addProgressPhoto", logId, "logId");
  return _inTransaction((sdb) => {
    const log = sdb.daily_logs.findOne({ _id: lid }, { user_id: 1 });
    if (!log) _fail(-20002, "Ziua din jurnal " + _uuidText(lid) + " nu există.");
    const photoId = UUID();
    sdb.photos.insertOne({
      _id: photoId, schema_version: 1, user_id: log.user_id,
      object_key: "photos/" + _uuidText(photoId), content_type: contentType || "image/jpeg",
      captured_at: new Date(), kind: "PROGRESS", log_id: lid, caption: caption === undefined ? null : caption,
    });
    sdb.daily_logs.updateOne({ _id: lid }, { $set: { progress_photo_id: photoId } });
    return photoId;
  });
}

// Ștergerea contului (perechea lui erase_user, GDPR art. 17). Pasul 1 scrie marcajul
// account_status.deletion_requested_at într-o operație separată, deja confirmată, ca un job
// întrerupt să poată fi reluat; pasul 2 șterge într-o singură tranzacție toate documentele
// utilizatorului din cele 8 colecții care îi aparțin. Întoarce numărul de fotografii șterse și
// cheile lor, pe care backend-ul le folosește apoi ca să șteargă fișierele din depozitul de obiecte.
function eraseUser(userId) {
  const uid = _toUuid("eraseUser", userId, "userId");
  const marked = db.users.updateOne(
    { _id: uid },
    [{ $set: { "account_status.deletion_requested_at": { $ifNull: ["$account_status.deletion_requested_at", "$$NOW"] } } }]);
  if (marked.matchedCount === 0) _fail(-20008, "Utilizatorul " + _uuidText(uid) + " nu există.");
  return _inTransaction((sdb) => {
    const keys = sdb.photos.find({ user_id: uid }, { object_key: 1 }).toArray().map((p) => p.object_key);
    const deleted = {};
    for (const coll of ["photos", "consents", "one_time_tokens", "refresh_tokens", "skin_analyses",
                        "routines", "daily_logs", "users"]) {
      const filter = coll === "users" ? { _id: uid } : { user_id: uid };
      deleted[coll] = sdb.getCollection(coll).deleteMany(filter).deletedCount;
    }
    return { photos: deleted.photos, object_keys: keys, deleted };
  });
}
