// Netlify Function: shared saved details backed by Supabase.
// Supabase service-role credentials stay on the server in Netlify environment variables.
const TABLES = {
  subjects: "subjects",
  teachers: "teachers",
  students: "students"
};

function headers() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return {
    apikey: key,
    Authorization: "Bearer " + key,
    "Content-Type": "application/json"
  };
}

function mapRow(kind, row) {
  if (kind === "subjects") return {
    id: row.id, name: row.name || row.subject_name || "",
    code: row.code || row.course_code || "", short: row.short || ""
  };
  if (kind === "teachers") return {
    id: row.id, name: row.name || row.teacher_name || "",
    designation: row.designation || ""
  };
  return {
    id: row.id, name: row.name || row.student_name || "",
    roll: row.roll || row.roll_number || "",
    semSection: row.semSection || [row.semester, row.section].filter(Boolean).join(" ")
  };
}

function makeRow(kind, item) {
  if (kind === "subjects") return {
    name: item.name, subject_name: item.name,
    code: item.code, course_code: item.code, short: item.short || null
  };
  if (kind === "teachers") return {
    name: item.name, teacher_name: item.name,
    designation: item.designation || null
  };
  return {
    name: item.name, student_name: item.name,
    roll: item.roll || null, roll_number: item.roll || null,
    semSection: item.semSection || null
  };
}

async function supabase(path, options = {}) {
  const base = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!base || !key) throw new Error("Supabase server settings are missing in Netlify.");
  const response = await fetch(base.replace(/\/$/, "") + "/rest/v1/" + path, {
    ...options,
    headers: { ...headers(), ...(options.headers || {}) }
  });
  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch (_) { data = raw; }
  if (!response.ok) {
    const message = data && data.message ? data.message : "Supabase request failed (" + response.status + ")";
    throw new Error(message);
  }
  return data;
}

function sameRecord(kind, a, b) {
  const eq = (x, y) => String(x || "").trim().toLowerCase() === String(y || "").trim().toLowerCase();
  if (kind === "subjects") return eq(a.code, b.code) || eq(a.name, b.name);
  if (kind === "teachers") return eq(a.name, b.name);
  return eq(a.name, b.name) && eq(a.roll, b.roll);
}

exports.handler = async function (event) {
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, x-admin-pin",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Content-Type": "application/json"
  };
  const reply = (statusCode, body) => ({ statusCode, headers: cors, body: JSON.stringify(body) });

  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers: cors, body: "" };

  try {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      return reply(500, { error: "Supabase server settings are missing in Netlify." });
    }

    if (event.httpMethod === "GET") {
      const output = {};
      for (const kind of Object.keys(TABLES)) {
        const rows = await supabase(TABLES[kind] + "?select=*&order=created_at.desc");
        output[kind] = (rows || []).map(row => mapRow(kind, row));
      }
      return reply(200, output);
    }

    const body = event.body ? JSON.parse(event.body) : {};
    const kind = body.kind;
    if (!TABLES[kind]) return reply(400, { error: "Invalid record type." });

    if (event.httpMethod === "POST") {
      if (!body.item || !body.item.name) return reply(400, { error: "A record name is required." });
      const rows = await supabase(TABLES[kind] + "?select=*", { method: "GET" });
      const existing = (rows || []).map(row => mapRow(kind, row)).find(row => sameRecord(kind, row, body.item));
      const payload = makeRow(kind, body.item);
      let saved;
      if (existing) {
        const updated = await supabase(TABLES[kind] + "?id=eq." + encodeURIComponent(existing.id) + "&select=*", {
          method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify(payload)
        });
        saved = updated[0];
      } else {
        const inserted = await supabase(TABLES[kind] + "?select=*", {
          method: "POST", headers: { Prefer: "return=representation" }, body: JSON.stringify(payload)
        });
        saved = inserted[0];
      }
      return reply(200, { item: mapRow(kind, saved) });
    }

    if (event.httpMethod === "DELETE") {
      const expectedPin = process.env.SAVED_DETAILS_ADMIN_PIN;
      const suppliedPin = event.headers && (event.headers["x-admin-pin"] || event.headers["X-Admin-Pin"]);
      if (!expectedPin) return reply(503, { error: "Admin PIN is not configured in Netlify yet." });
      if (!suppliedPin || suppliedPin !== expectedPin) return reply(403, { error: "Incorrect admin PIN." });
      if (!body.id) return reply(400, { error: "Record ID is required." });
      await supabase(TABLES[kind] + "?id=eq." + encodeURIComponent(body.id), { method: "DELETE" });
      return reply(200, { deleted: true });
    }

    return reply(405, { error: "Method not allowed." });
  } catch (error) {
    return reply(500, { error: error.message || "Unexpected server error." });
  }
};
