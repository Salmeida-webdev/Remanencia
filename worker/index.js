const DEFAULT_ORIGINS = ["https://remanencia.netlify.app", "http://localhost:5173", "http://127.0.0.1:5173"];
const PASSWORD_ITERATIONS = 160000;
const SESSION_DAYS = 7;
const MAX_JSON_BYTES = 6 * 1024 * 1024;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function allowedOrigins(env) {
  const configured = String(env.ALLOWED_ORIGINS || "").split(",").map(value => value.trim()).filter(Boolean);
  return new Set(configured.length ? configured : DEFAULT_ORIGINS);
}

function responseHeaders(request, env) {
  const headers = new Headers({
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer"
  });
  const origin = request.headers.get("Origin");
  if (origin && allowedOrigins(env).has(origin)) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}

function json(request, env, value, status = 200) {
  const headers = responseHeaders(request, env);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  return new Response(JSON.stringify(value), { status, headers });
}

function fail(request, env, message, status = 400) {
  return json(request, env, { error: message }, status);
}

function randomBytes(size) {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return bytes;
}

function toBase64Url(bytes) {
  let binary = "";
  bytes.forEach(byte => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value) {
  const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}

async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  return toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

async function hashPassword(password, salt = randomBytes(16), iterations = PASSWORD_ITERATIONS) {
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, material, 256);
  return "pbkdf2$" + iterations + "$" + toBase64Url(salt) + "$" + toBase64Url(new Uint8Array(bits));
}

function constantTimeEqual(a, b) {
  const left = new TextEncoder().encode(String(a));
  const right = new TextEncoder().encode(String(b));
  let difference = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) difference |= (left[index] || 0) ^ (right[index] || 0);
  return difference === 0;
}

async function passwordMatches(password, stored) {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 300000) return false;
  const actual = await hashPassword(password, fromBase64Url(parts[2]), iterations);
  return constantTimeEqual(actual.split("$")[3], parts[3]);
}

function newId(prefix) {
  return prefix + "-" + toBase64Url(randomBytes(12)).toUpperCase();
}

async function readJson(request) {
  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > MAX_JSON_BYTES) throw new Error("PAYLOAD_TOO_LARGE");
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_JSON_BYTES) throw new Error("PAYLOAD_TOO_LARGE");
  try { return JSON.parse(text || "{}"); } catch { throw new Error("INVALID_JSON"); }
}

function cleanText(value, max = 240) {
  return String(value == null ? "" : value).trim().slice(0, max);
}

function publicUser(row, profile) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    isAdmin: !!row.is_admin,
    technicianId: row.technician_id || null,
    profileId: row.profile_id || null,
    initials: profile?.initials || row.name.split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase(),
    region: profile?.region || "Operação Remanência"
  };
}

async function resolveUser(env, user) {
  if (!user) return null;
  if (user.role === "technician") {
    const profile = await env.DB.prepare("SELECT id, name, initials, region, role, color FROM technicians WHERE id = ?").bind(user.technician_id).first();
    return publicUser(user, profile);
  }
  const profile = await env.DB.prepare("SELECT id, name, initials, region, role FROM supervisors WHERE id = ?").bind(user.profile_id || "sup-marina").first();
  return publicUser(user, profile);
}

async function authenticate(request, env) {
  const authorization = request.headers.get("Authorization") || "";
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]{30,100})$/);
  if (!match) return null;
  const tokenHash = await sha256(match[1]);
  const row = await env.DB.prepare(
    "SELECT u.id, u.name, u.email, u.role, u.is_admin, u.technician_id, u.profile_id, s.id AS session_id " +
    "FROM sessions s JOIN users u ON u.id = s.user_id " +
    "WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1 LIMIT 1"
  ).bind(tokenHash, new Date().toISOString()).first();
  if (!row) return null;
  return { ...row, public: await resolveUser(env, row) };
}

async function recordLoginFailure(env, key) {
  const now = new Date().toISOString();
  const row = await env.DB.prepare("SELECT failures, window_started_at, blocked_until FROM auth_limiter WHERE key_hash = ?").bind(key).first();
  if (row && row.blocked_until && Date.parse(row.blocked_until) > Date.now()) return;
  const fresh = !row || Date.now() - Date.parse(row.window_started_at) > 15 * 60 * 1000;
  const failures = fresh ? 1 : Number(row.failures || 0) + 1;
  const blockedUntil = failures >= 8 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
  await env.DB.prepare(
    "INSERT INTO auth_limiter (key_hash, failures, window_started_at, blocked_until) VALUES (?, ?, ?, ?) " +
    "ON CONFLICT(key_hash) DO UPDATE SET failures = excluded.failures, window_started_at = excluded.window_started_at, blocked_until = excluded.blocked_until"
  ).bind(key, failures, fresh ? now : row.window_started_at, blockedUntil).run();
}

async function login(request, env) {
  let input;
  try { input = await readJson(request); } catch { return fail(request, env, "Não foi possível validar o acesso.", 400); }
  const email = cleanText(input.email, 254).toLowerCase();
  const password = String(input.password || "");
  if (!EMAIL_PATTERN.test(email) || password.length > 256) return fail(request, env, "E-mail ou senha inválidos.", 401);
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const limitKey = await sha256(email + "|" + ip);
  const limit = await env.DB.prepare("SELECT blocked_until FROM auth_limiter WHERE key_hash = ?").bind(limitKey).first();
  if (limit?.blocked_until && Date.parse(limit.blocked_until) > Date.now()) return fail(request, env, "Muitas tentativas. Aguarde 15 minutos e tente novamente.", 429);
  const user = await env.DB.prepare("SELECT id, name, email, role, is_admin, technician_id, profile_id, password_hash FROM users WHERE email = ? AND active = 1 LIMIT 1").bind(email).first();
  if (!user) await hashPassword(password, new Uint8Array(16), PASSWORD_ITERATIONS);
  if (!user || !(await passwordMatches(password, user.password_hash))) {
    await recordLoginFailure(env, limitKey);
    return fail(request, env, "E-mail ou senha inválidos.", 401);
  }
  await env.DB.prepare("DELETE FROM auth_limiter WHERE key_hash = ?").bind(limitKey).run();
  const token = toBase64Url(randomBytes(32));
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  await env.DB.prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)")
    .bind(newId("SES"), user.id, await sha256(token), expiresAt).run();
  const { password_hash: _passwordHash, ...safeUser } = user;
  return json(request, env, { token, expiresAt, user: await resolveUser(env, safeUser) });
}

async function bootstrap(env, auth) {
  const isSupervisor = auth.role === "supervisor";
  const clientQuery = isSupervisor
    ? env.DB.prepare("SELECT id, name, segment, address, district, city, state, image_index AS imageIndex FROM clients ORDER BY name")
    : env.DB.prepare("SELECT id, name, segment, address, district, city, state, image_index AS imageIndex FROM clients WHERE id IN (SELECT DISTINCT client_id FROM visits WHERE technician_id = ?) ORDER BY name").bind(auth.technician_id);
  const technicianQuery = isSupervisor
    ? env.DB.prepare("SELECT id, name, initials, region, role, color FROM technicians ORDER BY name")
    : env.DB.prepare("SELECT id, name, initials, region, role, color FROM technicians WHERE id = ? ORDER BY name").bind(auth.technician_id);
  const visitQuery = isSupervisor
    ? env.DB.prepare("SELECT id, client_id AS clientId, technician_id AS technicianId, title, category, scheduled_date AS scheduledDate, scheduled_time AS time, due_time AS dueTime, priority, status, review_status AS reviewStatus, review_note AS reviewNote, instructions, observations AS observation, image_index AS imageIndex, created_at AS createdAt, updated_at AS updatedAt FROM visits ORDER BY scheduled_date, scheduled_time")
    : env.DB.prepare("SELECT id, client_id AS clientId, technician_id AS technicianId, title, category, scheduled_date AS scheduledDate, scheduled_time AS time, due_time AS dueTime, priority, status, review_status AS reviewStatus, review_note AS reviewNote, instructions, observations AS observation, image_index AS imageIndex, created_at AS createdAt, updated_at AS updatedAt FROM visits WHERE technician_id = ? ORDER BY scheduled_date, scheduled_time").bind(auth.technician_id);
  const [clientRows, technicianRows, supervisorRows, visitRows] = await Promise.all([
    clientQuery.all(), technicianQuery.all(),
    isSupervisor
      ? env.DB.prepare("SELECT id, name, initials, region, role FROM supervisors ORDER BY name").all()
      : Promise.resolve({ results: [] }),
    visitQuery.all()
  ]);
  const visitIds = (visitRows.results || []).map(row => row.id);
  let checklistRows = { results: [] };
  let evidenceRows = { results: [] };
  if (visitIds.length) {
    const placeholders = visitIds.map(() => "?").join(",");
    [checklistRows, evidenceRows] = await Promise.all([
      env.DB.prepare("SELECT id, visit_id AS visitId, label, required, position, answer, note FROM checklist_items WHERE visit_id IN (" + placeholders + ") ORDER BY visit_id, position").bind(...visitIds).all(),
      env.DB.prepare("SELECT id, visit_id AS visitId, object_key AS objectKey, image_index AS imageIndex, name, content_type AS contentType FROM evidence WHERE visit_id IN (" + placeholders + ") ORDER BY visit_id, id").bind(...visitIds).all()
    ]);
  }
  const checklists = new Map();
  const evidence = new Map();
  (checklistRows.results || []).forEach(row => {
    const list = checklists.get(row.visitId) || [];
    list.push({ id: row.id, label: row.label, required: !!row.required, answer: row.answer || null, note: row.note || "" });
    checklists.set(row.visitId, list);
  });
  (evidenceRows.results || []).forEach(row => {
    const list = evidence.get(row.visitId) || [];
    list.push({ id: row.id, kind: row.objectKey ? "r2" : "sprite", index: row.imageIndex, name: row.name, contentType: row.contentType || null });
    evidence.set(row.visitId, list);
  });
  const clients = clientRows.results || [];
  return {
    clients,
    technicians: technicianRows.results || [],
    supervisors: supervisorRows.results || [],
    visits: (visitRows.results || []).map(row => ({ ...row, observation: row.observation || "", imageIndex: Number(row.imageIndex) || 0, checklist: checklists.get(row.id) || [], evidence: evidence.get(row.id) || [] })),
    user: auth.public,
    source: "cloudflare-d1",
    readOnly: false
  };
}

function validVisit(input) {
  const date = String(input?.scheduledDate || "");
  const time = String(input?.time || "");
  const dueTime = String(input?.dueTime || "");
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(date + "T12:00:00Z")) && new Date(date + "T12:00:00Z").toISOString().startsWith(date);
  const validTime = value => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  return input && cleanText(input.title, 100).length >= 5 &&
    /^[A-Za-z0-9_-]{5,60}$/.test(String(input.id || "")) &&
    validDate && validTime(time) && validTime(dueTime) &&
    ["urgente", "alta", "normal", "baixa"].includes(input.priority) &&
    ["pendente", "em_andamento", "concluida", "com_pendencia"].includes(input.status) &&
    Array.isArray(input.checklist) && input.checklist.length > 0 && input.checklist.length <= 40 &&
    input.checklist.every(item => item && typeof item === "object" && cleanText(item.label, 240).length > 0 &&
      (item.answer == null || ["conforme", "ajuste", "nao_se_aplica"].includes(item.answer))) &&
    cleanText(input.instructions, 1200).length >= 10;
}

async function saveVisit(request, env, auth, input, creating) {
  if (!validVisit(input)) return fail(request, env, "Revise os campos da visita antes de salvar.", 422);
  if (input.status === "concluida" && input.checklist.some(item => item.required !== false && !item.answer)) return fail(request, env, "Responda todos os itens obrigatórios antes de concluir.", 422);
  if (input.status === "concluida" && input.checklist.some(item => item.answer === "ajuste")) return fail(request, env, "Registre uma pendência quando algum item exigir ajuste.", 422);
  if (input.status === "com_pendencia" && cleanText(input.observation, 1600).length < 8) return fail(request, env, "Descreva a pendência com pelo menos oito caracteres.", 422);
  const id = String(input.id);
  const current = await env.DB.prepare("SELECT id, technician_id, review_status, status FROM visits WHERE id = ?").bind(id).first();
  if (creating && current) return fail(request, env, "Esta visita já existe.", 409);
  if (!creating && !current) return fail(request, env, "Visita não encontrada.", 404);
  if (auth.role !== "technician" || !auth.technician_id) return fail(request, env, "Este perfil não pode registrar visitas.", 403);
  if (current && current.technician_id !== auth.technician_id) return fail(request, env, "Você não tem acesso a esta visita.", 403);
  if (current && current.status === "concluida" && current.review_status === "aprovado") return fail(request, env, "Uma visita aprovada não pode ser alterada.", 409);
  const client = await env.DB.prepare(
    "SELECT c.image_index FROM clients c WHERE c.id = ? AND EXISTS (SELECT 1 FROM visits assigned WHERE assigned.client_id = c.id AND assigned.technician_id = ?)"
  ).bind(String(input.clientId || ""), auth.technician_id).first();
  if (!client) return fail(request, env, "Selecione um cliente válido.", 422);
  const now = new Date().toISOString();
  const status = input.status;
  const submittedForReview = status === "concluida" || status === "com_pendencia";
  const reviewStatus = !current
    ? (submittedForReview ? "aguardando" : "nao_enviado")
    : submittedForReview && current.review_status !== "aprovado"
      ? "aguardando"
      : status === "em_andamento" && current.review_status === "ajuste_solicitado"
        ? "nao_enviado"
        : current.review_status;
  const values = [
    id, String(input.clientId), auth.technician_id, cleanText(input.title, 100), cleanText(input.category, 80),
    String(input.scheduledDate), String(input.time), String(input.dueTime), input.priority, status, reviewStatus,
    cleanText(input.instructions, 1200), cleanText(input.observation, 1600), Number(client.image_index) || 0, now
  ];
  const visitStatement = current
    ? env.DB.prepare("UPDATE visits SET client_id = ?, title = ?, category = ?, scheduled_date = ?, scheduled_time = ?, due_time = ?, priority = ?, status = ?, review_status = ?, instructions = ?, observations = ?, image_index = ?, updated_at = ? WHERE id = ? AND technician_id = ?")
      .bind(values[1], values[3], values[4], values[5], values[6], values[7], values[8], status, reviewStatus, values[11], values[12], values[13], now, id, auth.technician_id)
    : env.DB.prepare("INSERT INTO visits (id, client_id, technician_id, title, category, scheduled_date, scheduled_time, due_time, priority, status, review_status, instructions, observations, image_index, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(...values.slice(0, 14), now, now);
  const checklistStatements = input.checklist.map((item, index) => {
    const itemId = /^[A-Za-z0-9_-]{1,100}$/.test(String(item.id || "")) ? String(item.id) : newId("CHK");
    const answer = ["conforme", "ajuste", "nao_se_aplica"].includes(item.answer) ? item.answer : null;
    return env.DB.prepare("INSERT INTO checklist_items (id, visit_id, label, required, position, answer, note) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(itemId, id, cleanText(item.label, 240), item.required === false ? 0 : 1, index, answer, cleanText(item.note, 600));
  });
  const statements = [visitStatement];
  if (current) statements.push(env.DB.prepare("DELETE FROM checklist_items WHERE visit_id = ?").bind(id));
  statements.push(...checklistStatements);
  statements.push(env.DB.prepare("INSERT INTO audit_log (id, actor_id, entity_type, entity_id, action) VALUES (?, ?, 'visit', ?, ?)")
    .bind(newId("AUD"), auth.id, id, creating ? "created" : "updated"));
  try {
    await env.DB.batch(statements);
    return json(request, env, { ok: true, id, updatedAt: now }, creating ? 201 : 200);
  } catch {
    return fail(request, env, "Não foi possível gravar a visita no banco. Nenhum envio foi confirmado.", 500);
  }
}

async function reviewVisit(request, env, auth, id) {
  if (auth.role !== "supervisor") return fail(request, env, "Apenas a supervisão pode revisar visitas.", 403);
  let input;
  try { input = await readJson(request); } catch { return fail(request, env, "Revise os dados enviados.", 400); }
  const decision = input.decision;
  const note = cleanText(input.note, 700);
  if (!["approve", "request-adjustment"].includes(decision)) return fail(request, env, "Decisão de revisão inválida.", 422);
  if (decision === "request-adjustment" && note.length < 8) return fail(request, env, "Descreva o ajuste solicitado com pelo menos 8 caracteres.", 422);
  const visit = await env.DB.prepare("SELECT status, review_status FROM visits WHERE id = ?").bind(id).first();
  if (!visit) return fail(request, env, "Visita não encontrada.", 404);
  if (!["concluida", "com_pendencia"].includes(visit.status) || visit.review_status !== "aguardando") return fail(request, env, "Esta visita não está aguardando revisão.", 409);
  const reviewStatus = decision === "approve" ? "aprovado" : "ajuste_solicitado";
  const status = decision === "request-adjustment" ? "com_pendencia" : visit.status;
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("UPDATE visits SET review_status = ?, review_note = ?, status = ?, updated_at = ? WHERE id = ?").bind(reviewStatus, note, status, now, id),
    env.DB.prepare("INSERT INTO audit_log (id, actor_id, entity_type, entity_id, action, detail) VALUES (?, ?, 'visit', ?, ?, ?)").bind(newId("AUD"), auth.id, id, decision, JSON.stringify({ note }))
  ]);
  return json(request, env, { ok: true });
}

async function manageUsers(request, env, auth, url) {
  if (auth.role !== "supervisor") return fail(request, env, "Apenas a supervisão pode administrar acessos.", 403);
  if (!auth.is_admin) return fail(request, env, "Somente o administrador principal pode administrar acessos.", 403);
  if (request.method === "GET" && url.pathname === "/api/users") {
    const { results = [] } = await env.DB.prepare("SELECT id, name, email, role, is_admin AS isAdmin, technician_id AS technicianId, active, created_at AS createdAt FROM users ORDER BY name").all();
    return json(request, env, { users: results.map(user => ({ ...user, isAdmin: !!user.isAdmin, active: !!user.active })) });
  }
  if (request.method === "POST" && url.pathname === "/api/users") {
    if (!auth.is_admin) return fail(request, env, "Somente o administrador principal pode criar novos acessos.", 403);
    let input;
    try { input = await readJson(request); } catch { return fail(request, env, "Revise os dados do novo acesso.", 400); }
    const name = cleanText(input.name, 120);
    const email = cleanText(input.email, 254).toLowerCase();
    const password = String(input.password || "");
    const role = input.role;
    const technicianId = role === "technician" ? cleanText(input.technicianId, 80) : null;
    if (name.length < 2 || !EMAIL_PATTERN.test(email) || password.length < 12 || password.length > 128 || !["technician", "supervisor"].includes(role)) return fail(request, env, "Informe nome, e-mail, perfil e uma senha com pelo menos 12 caracteres.", 422);
    if (role === "technician") {
      const tech = await env.DB.prepare("SELECT id FROM technicians WHERE id = ?").bind(technicianId).first();
      if (!tech) return fail(request, env, "Selecione um profissional válido.", 422);
      const existing = await env.DB.prepare("SELECT id FROM users WHERE technician_id = ? AND active = 1").bind(technicianId).first();
      if (existing) return fail(request, env, "Este profissional já possui um acesso ativo.", 409);
    }
    if (role === "supervisor" && !auth.is_admin) return fail(request, env, "Somente o administrador pode criar usuários de supervisão.", 403);
    const id = newId("USR");
    const profileId = role === "supervisor" ? newId("SUP") : null;
    const initials = name.split(/\s+/).slice(0, 2).map(part => part[0]).join("").toUpperCase();
    try {
      const statements = [];
      if (profileId) statements.push(env.DB.prepare("INSERT INTO supervisors (id, name, initials, region, role) VALUES (?, ?, ?, 'Operação Remanência', 'Supervisão')")
        .bind(profileId, name, initials));
      statements.push(
        env.DB.prepare("INSERT INTO users (id, name, email, password_hash, role, technician_id, profile_id, is_admin, active) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1)")
          .bind(id, name, email, await hashPassword(password), role, technicianId, profileId),
        env.DB.prepare("INSERT INTO audit_log (id, actor_id, entity_type, entity_id, action) VALUES (?, ?, 'user', ?, 'created')").bind(newId("AUD"), auth.id, id)
      );
      await env.DB.batch(statements);
      return json(request, env, { ok: true, id }, 201);
    } catch {
      return fail(request, env, "Este e-mail já está cadastrado ou não foi possível criar o acesso.", 409);
    }
  }
  const match = url.pathname.match(/^\/api\/users\/([A-Za-z0-9_-]+)\/active$/);
  if (request.method === "PATCH" && match) {
    if (!auth.is_admin) return fail(request, env, "Somente o administrador principal pode alterar acessos.", 403);
    let input;
    try { input = await readJson(request); } catch { return fail(request, env, "Revise a alteração solicitada.", 400); }
    if (typeof input.active !== "boolean") return fail(request, env, "Estado de acesso inválido.", 422);
    if (match[1] === auth.id && !input.active) return fail(request, env, "O administrador não pode desativar o próprio acesso.", 409);
    const result = await env.DB.prepare("UPDATE users SET active = ?, updated_at = ? WHERE id = ? AND is_admin = 0").bind(input.active ? 1 : 0, new Date().toISOString(), match[1]).run();
    if (!result.meta?.changes) return fail(request, env, "Acesso não encontrado ou protegido.", 404);
    if (!input.active) await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(match[1]).run();
    await env.DB.prepare("INSERT INTO audit_log (id, actor_id, entity_type, entity_id, action) VALUES (?, ?, 'user', ?, ?)").bind(newId("AUD"), auth.id, match[1], input.active ? "activated" : "deactivated").run();
    return json(request, env, { ok: true });
  }
  return fail(request, env, "Rota não encontrada.", 404);
}

async function uploadEvidence(request, env, auth, visitId) {
  if (!env.EVIDENCE) return fail(request, env, "O armazenamento de imagens não está configurado.", 503);
  if (auth.role !== "technician") return fail(request, env, "Apenas o profissional responsável pode anexar evidências.", 403);
  const visit = await env.DB.prepare("SELECT technician_id, status, review_status FROM visits WHERE id = ?").bind(visitId).first();
  if (!visit || visit.technician_id !== auth.technician_id) return fail(request, env, "Você não tem acesso a esta visita.", 403);
  if (visit.status === "concluida" && visit.review_status === "aprovado") return fail(request, env, "Uma visita aprovada não pode receber novas evidências.", 409);
  let input;
  try { input = await readJson(request); } catch { return fail(request, env, "A imagem enviada é inválida ou excede o limite.", 413); }
  const id = cleanText(input.id, 100);
  const name = cleanText(input.name, 180) || "Evidência de campo";
  const contentType = ["image/jpeg", "image/png", "image/webp"].includes(input.contentType) ? input.contentType : null;
  const dataUrl = String(input.dataUrl || "");
  const dataMatch = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!/^[A-Za-z0-9_-]{5,100}$/.test(id) || !contentType || !dataMatch || dataMatch[1] !== contentType) return fail(request, env, "O formato desta imagem não é compatível.", 422);
  let bytes;
  try { bytes = Uint8Array.from(atob(dataMatch[2]), char => char.charCodeAt(0)); } catch { return fail(request, env, "Não foi possível ler a imagem.", 422); }
  if (!bytes.byteLength || bytes.byteLength > 4 * 1024 * 1024) return fail(request, env, "A imagem precisa ter até 4 MB depois da compressão.", 413);
  const objectKey = "visits/" + visitId + "/" + id;
  const previous = await env.DB.prepare("SELECT visit_id AS visitId, object_key AS objectKey FROM evidence WHERE id = ?").bind(id).first();
  if (previous && previous.visitId !== visitId) return fail(request, env, "Este identificador de evidência já está associado a outro registro.", 409);
  await env.EVIDENCE.put(objectKey, bytes, { httpMetadata: { contentType, cacheControl: "private, no-store" } });
  try {
    await env.DB.prepare("INSERT INTO evidence (id, visit_id, kind, image_index, name, object_key, content_type, byte_size) VALUES (?, ?, 'sprite', 0, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, object_key = excluded.object_key, content_type = excluded.content_type, byte_size = excluded.byte_size")
      .bind(id, visitId, name, objectKey, contentType, bytes.byteLength).run();
  } catch {
    await env.EVIDENCE.delete(objectKey);
    return fail(request, env, "A imagem não foi associada ao registro.", 500);
  }
  return json(request, env, { ok: true, evidence: { id, kind: "r2", name, contentType } }, 201);
}

async function reconcileEvidence(request, env, auth, visitId) {
  if (auth.role !== "technician") return fail(request, env, "Apenas o profissional responsável pode alterar evidências.", 403);
  const visit = await env.DB.prepare("SELECT technician_id, status, review_status FROM visits WHERE id = ?").bind(visitId).first();
  if (!visit || visit.technician_id !== auth.technician_id) return fail(request, env, "Você não tem acesso a esta visita.", 403);
  if (visit.status === "concluida" && visit.review_status === "aprovado") return fail(request, env, "As evidências de uma visita aprovada não podem ser alteradas.", 409);
  let input;
  try { input = await readJson(request); } catch { return fail(request, env, "A lista de evidências é inválida.", 400); }
  const keep = Array.isArray(input.evidenceIds) ? [...new Set(input.evidenceIds.map(value => cleanText(value, 100)).filter(value => /^[A-Za-z0-9_-]{5,100}$/.test(value)))].slice(0, 6) : [];
  const { results = [] } = await env.DB.prepare("SELECT id, object_key AS objectKey FROM evidence WHERE visit_id = ?").bind(visitId).all();
  const removed = results.filter(row => !keep.includes(row.id));
  if (removed.length) {
    const ids = removed.map(row => row.id);
    const placeholders = ids.map(() => "?").join(",");
    await env.DB.prepare("DELETE FROM evidence WHERE id IN (" + placeholders + ") AND visit_id = ?").bind(...ids, visitId).run();
  }
  for (const row of removed) if (row.objectKey) await env.EVIDENCE?.delete(row.objectKey);
  return json(request, env, { ok: true });
}

async function serveEvidence(request, env, auth, evidenceId) {
  const row = await env.DB.prepare("SELECT e.object_key AS objectKey, e.content_type AS contentType, e.name, v.technician_id AS technicianId FROM evidence e JOIN visits v ON v.id = e.visit_id WHERE e.id = ?").bind(evidenceId).first();
  if (!row || !row.objectKey) return fail(request, env, "Imagem não encontrada.", 404);
  if (auth.role !== "supervisor" && row.technicianId !== auth.technician_id) return fail(request, env, "Você não tem acesso a esta imagem.", 403);
  const object = await env.EVIDENCE?.get(row.objectKey);
  if (!object) return fail(request, env, "Imagem não encontrada no armazenamento.", 404);
  const headers = responseHeaders(request, env);
  headers.set("Content-Type", row.contentType || "application/octet-stream");
  headers.set("Content-Length", String(object.size));
  headers.set("Cache-Control", "private, no-store");
  headers.set("Content-Disposition", "inline; filename*=UTF-8''" + encodeURIComponent(row.name || "evidencia"));
  return new Response(object.body, { headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    if (origin && !allowedOrigins(env).has(origin)) return new Response("Origem não autorizada.", { status: 403 });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: responseHeaders(request, env) });
    try {
      if (url.pathname === "/health" && request.method === "GET") {
        await env.DB.prepare("SELECT 1 AS connected").first();
        return json(request, env, { ok: true, database: "cloudflare-d1", storage: env.EVIDENCE ? "cloudflare-r2" : "unavailable" });
      }
      if (url.pathname === "/api/login" && request.method === "POST") return await login(request, env);
      const auth = await authenticate(request, env);
      if (!auth) return fail(request, env, "Sua sessão expirou. Entre novamente para continuar.", 401);
      if (url.pathname === "/api/me" && request.method === "GET") return json(request, env, { user: auth.public });
      if (url.pathname === "/api/logout" && request.method === "POST") {
        await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(auth.session_id).run();
        return json(request, env, { ok: true });
      }
      if (url.pathname === "/api/bootstrap" && request.method === "GET") return json(request, env, await bootstrap(env, auth));
      if (url.pathname === "/api/users" || url.pathname.startsWith("/api/users/")) return await manageUsers(request, env, auth, url);
      const uploadMatch = url.pathname.match(/^\/api\/visits\/([A-Za-z0-9_-]+)\/evidence$/);
      if (uploadMatch && request.method === "POST") return await uploadEvidence(request, env, auth, uploadMatch[1]);
      const syncEvidenceMatch = url.pathname.match(/^\/api\/visits\/([A-Za-z0-9_-]+)\/evidence\/sync$/);
      if (syncEvidenceMatch && request.method === "PUT") return await reconcileEvidence(request, env, auth, syncEvidenceMatch[1]);
      const reviewMatch = url.pathname.match(/^\/api\/visits\/([A-Za-z0-9_-]+)\/review$/);
      if (reviewMatch && request.method === "POST") return await reviewVisit(request, env, auth, reviewMatch[1]);
      const evidenceMatch = url.pathname.match(/^\/api\/evidence\/([A-Za-z0-9_-]+)$/);
      if (evidenceMatch && request.method === "GET") return await serveEvidence(request, env, auth, evidenceMatch[1]);
      if (url.pathname === "/api/visits" && request.method === "POST") {
        let input;
        try { input = await readJson(request); } catch { return fail(request, env, "Revise os dados da visita.", 400); }
        return await saveVisit(request, env, auth, input, true);
      }
      const visitMatch = url.pathname.match(/^\/api\/visits\/([A-Za-z0-9_-]+)$/);
      if (visitMatch && request.method === "PUT") {
        let input;
        try { input = await readJson(request); } catch { return fail(request, env, "Revise os dados da visita.", 400); }
        if (String(input.id || "") !== visitMatch[1]) return fail(request, env, "Identificador da visita inválido.", 422);
        return await saveVisit(request, env, auth, input, false);
      }
      return fail(request, env, "Rota não encontrada.", 404);
    } catch (error) {
      if (error && error.message === "PAYLOAD_TOO_LARGE") return fail(request, env, "O arquivo excede o limite permitido.", 413);
      if (error && error.message === "INVALID_JSON") return fail(request, env, "O conteúdo enviado não é válido.", 400);
      return fail(request, env, "Não foi possível concluir a operação. Tente novamente.", 500);
    }
  }
};
