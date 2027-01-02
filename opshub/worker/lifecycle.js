/**
 * Per-project lifecycle control.
 *
 * Operator intent is persisted in D1 `kv` under `lifecycle:<project>` so a
 * deploy, isolate restart or scheduler sweep can never silently reactivate a
 * project the operator paused or stopped. Intent is advisory to dispatch
 * routes only: it never starts a job, never cancels a running workflow and
 * never touches the global emergency stop.
 *
 * Stale detection is deliberate: an active status whose row has not been
 * updated for longer than STALE_AFTER_S is reported as stale, not running.
 * A stale row is only closed by an explicit operator recovery call.
 */

export const PROJECT_STATES = ["running", "paused", "stopped"];

// Role of each project in the fleet (operator-facing, shown in the dashboard).
export const PROJECTS = [
  { id: "opshub", label: "OpsHub control plane", role: "Operator command centre and provider connections", repo: "opshub", kind: "platform" },
  { id: "trendscope-studio", label: "TrendScope Studio · English trends & internet culture", role: "Trends and general-interest shorts", repo: "trendscope-studio", kind: "studio" },
  { id: "turkish-true-crime-studio", label: "Turkish True Crime Studio", role: "Turkish true-crime / documentary storytelling", repo: "turkish-true-crime-studio", kind: "studio" },
  { id: "deep-history-studio", label: "Deep History Studio · historical storytelling", role: "Historical documentary storytelling", repo: "deep-history-studio", kind: "studio" },
  { id: "icc-engine", label: "ICC engine · research/shadow/paper only", role: "Research, shadow and paper trading only — no live orders", repo: "icc-engine", kind: "engine" },
  { id: "flip-broker", label: "Flip Broker · deal discovery", role: "Deal discovery; approval required before any purchase or seller contact", repo: "flip-broker", kind: "engine" },
  { id: "rwanda-crypto-access-platform", label: "Rwanda Crypto Access · simulation", role: "Simulation only — no custody, deposits or withdrawals", repo: "rwanda-crypto-access-platform", kind: "platform" },
];

// Which provider connections each project actually consumes. `required` must
// all be verified, `any_of` needs at least one verified member per group, and
// `publish` only matters once publishing is enabled (it is not). This is the
// bridge between the Connections Centre and the engines: dispatch responses
// report a project's missing capabilities instead of assuming a connection.
export const PROJECT_CONNECTIONS = {
  opshub: { required: ["github-actions"], any_of: [["cloudflare"], ["open-meteo"]] },
  "trendscope-studio": {
    required: ["github-actions"],
    any_of: [["groq", "gemini"]],
    publish: ["google-youtube", "tiktok", "meta", "postiz"],
  },
  "turkish-true-crime-studio": {
    required: ["github-actions"],
    any_of: [["groq", "gemini"]],
    publish: ["google-youtube", "tiktok", "meta", "postiz"],
  },
  "deep-history-studio": {
    required: ["github-actions"],
    any_of: [["groq", "gemini"]],
    publish: ["google-youtube", "tiktok", "meta", "postiz"],
  },
  "icc-engine": { required: ["github-actions"], any_of: [["oanda"]] },
  "flip-broker": { required: ["github-actions"], any_of: [["business-flip"]] },
  "rwanda-crypto-access-platform": { required: [], any_of: [["render"], ["rwanda-hosting"]] },
};

/**
 * Readiness of one project against a set of verified provider ids.
 * Nothing here asks a provider for anything; it is a pure status projection.
 */
export function projectConnectionReadiness(projectId, verifiedIds = []) {
  const rules = PROJECT_CONNECTIONS[projectId] || { required: [], any_of: [] };
  const verified = new Set((verifiedIds || []).map((id) => String(id)));
  const required = rules.required || [];
  const groups = rules.any_of || [];
  const required_missing = required.filter((id) => !verified.has(id));
  // A group is only unmet when *none* of its members is verified.
  const any_of_missing = groups.filter((group) => group.every((id) => !verified.has(id)));
  const publish = rules.publish || [];
  return {
    project: projectId,
    ready: required_missing.length === 0 && any_of_missing.length === 0,
    required,
    required_missing,
    any_of: groups,
    any_of_missing,
    publish,
    publishing_ready: publish.length > 0 && publish.every((id) => verified.has(id)),
    verified: required.concat(...groups).concat(publish).filter((id) => verified.has(id)),
  };
}

/** Readiness for every registered project. */
export function connectionReadiness(verifiedIds = []) {
  return PROJECTS.map((project) => ({
    id: project.id,
    label: project.label,
    ...projectConnectionReadiness(project.id, verifiedIds),
  }));
}

// Studio identifiers used by the production contract map onto their projects.
export const STUDIO_PROJECT = {
  trendscope: "trendscope-studio",
  "true-crime": "turkish-true-crime-studio",
  "deep-history": "deep-history-studio",
};

// Statuses that claim work is still in flight. `awaiting_approval` and
// `quality_review` are completed renders waiting for an operator decision, so
// they count as active work but are never closed as stale by recovery.
export const ACTIVE_JOB_STATUSES = new Set([
  "dispatched", "accepted", "running", "queued", "in_progress",
  "quality_review", "awaiting_approval",
]);
const APPROVAL_JOB_STATUSES = new Set(["quality_review", "awaiting_approval"]);

// Four hours without a status update is not a healthy render.
export const STALE_AFTER_S = 4 * 60 * 60;

export function projectById(id) {
  return PROJECTS.find((p) => p.id === id) || null;
}

export function projectForRepo(repo) {
  return PROJECTS.find((p) => p.repo === repo) || null;
}

export function projectForStudio(studio) {
  const id = STUDIO_PROJECT[String(studio || "").trim().toLowerCase()];
  return id ? projectById(id) : null;
}

export function intentKey(projectId) {
  return "lifecycle:" + String(projectId);
}

export function normalizeIntent(raw) {
  let value = raw;
  if (typeof value === "string") {
    try { value = JSON.parse(value); } catch (_) { value = null; }
  }
  const state = value && PROJECT_STATES.includes(value.state) ? value.state : "running";
  return {
    state,
    changed_at: Number(value && value.changed_at) || null,
    changed_by: String((value && value.changed_by) || "unknown").slice(0, 80),
    reason: String((value && value.reason) || "").slice(0, 300),
  };
}

/** Returns a human-readable reason when dispatch must be refused. */
export function intentBlock(intent) {
  const state = normalizeIntent(intent).state;
  if (state === "paused") return "This project is paused by the operator; new dispatches are blocked until it is resumed.";
  if (state === "stopped") return "This project is stopped by the operator; new dispatches are blocked until it is started.";
  return null;
}

export function isActiveStatus(status) {
  return ACTIVE_JOB_STATUSES.has(String(status || "").toLowerCase());
}

export function jobIsStale(job, nowS = Math.floor(Date.now() / 1000), staleAfterS = STALE_AFTER_S) {
  if (!job || !isActiveStatus(job.status)) return false;
  // A finished render waiting for editorial approval is not abandoned work.
  if (APPROVAL_JOB_STATUSES.has(String(job.status || "").toLowerCase())) return false;
  const updated = Number(job.updated_at) || 0;
  if (!updated) return false;
  return nowS - updated > staleAfterS;
}

function emptyProjectRow(project, intent) {
  return {
    id: project.id,
    label: project.label,
    role: project.role || "",
    repo: project.repo,
    kind: project.kind,
    state: intent.state,
    intent,
    active_jobs: 0,
    failed_jobs: 0,
    stale_jobs: [],
    last_activity: null,
    blocked: intentBlock(intent) !== null,
  };
}

/**
 * Build the lifecycle view from already-read rows.
 * @param {{intents?: Record<string, any>, jobs?: any[], productions?: any[], nowS?: number, staleAfterS?: number}} input
 */
export function buildLifecycle({ intents = {}, jobs = [], productions = [], nowS = Math.floor(Date.now() / 1000), staleAfterS = STALE_AFTER_S } = {}) {
  const byProject = new Map();
  for (const project of PROJECTS) {
    byProject.set(project.id, emptyProjectRow(project, normalizeIntent(intents[project.id])));
  }

  const touch = (row, at) => {
    if (!row) return;
    const ts = Number(at) || 0;
    if (ts && (!row.last_activity || ts > row.last_activity)) row.last_activity = ts;
  };

  for (const job of jobs) {
    const project = projectForRepo(job.service) || projectById(job.service);
    if (!project) continue;
    const row = byProject.get(project.id);
    touch(row, job.updated_at || job.created_at);
    if (isActiveStatus(job.status)) row.active_jobs += 1;
    if (String(job.status || "").toLowerCase() === "failed") row.failed_jobs += 1;
    if (jobIsStale(job, nowS, staleAfterS)) {
      row.stale_jobs.push({
        job_id: String(job.job_id || ""),
        status: String(job.status || ""),
        updated_at: Number(job.updated_at) || null,
        detail: String(job.detail || "").slice(0, 200),
      });
      // A stale row is not running work; it must not also count as active.
      row.active_jobs = Math.max(0, row.active_jobs - 1);
    }
  }

  for (const production of productions) {
    const project = projectForStudio(production.studio);
    if (!project) continue;
    const row = byProject.get(project.id);
    touch(row, production.updated_at || production.created_at);
    if (isActiveStatus(production.status)) row.active_jobs += 1;
    if (String(production.status || "").toLowerCase() === "failed") row.failed_jobs += 1;
    if (jobIsStale(production, nowS, staleAfterS)) {
      row.stale_jobs.push({
        job_id: String(production.job_id || ""),
        status: String(production.status || ""),
        updated_at: Number(production.updated_at) || null,
        detail: String(production.topic || "").slice(0, 200),
      });
      row.active_jobs = Math.max(0, row.active_jobs - 1);
    }
  }

  const list = PROJECTS.map((project) => byProject.get(project.id));
  return { generated_at: nowS, stale_after_s: staleAfterS, projects: list };
}

export function lifecycleSummary(view) {
  const list = (view && view.projects) || [];
  const states = { running: 0, paused: 0, stopped: 0 };
  let stale = 0;
  let active = 0;
  let failed = 0;
  for (const row of list) {
    if (!row) continue;
    if (Object.prototype.hasOwnProperty.call(states, row.state)) states[row.state] += 1;
    stale += Array.isArray(row.stale_jobs) ? row.stale_jobs.length : 0;
    active += Number(row.active_jobs) || 0;
    failed += Number(row.failed_jobs) || 0;
  }
  return { total: list.length, states, stale, active, failed, blocked: list.filter((row) => row.blocked).length };
}

/** True when the action would change persisted intent. */
export function actionToState(action) {
  switch (String(action || "").trim().toLowerCase()) {
    case "start":
    case "resume":
      return "running";
    case "pause":
      return "paused";
    case "stop":
      return "stopped";
    default:
      return null;
  }
}

/** Stale rows belonging to one project, ready to be closed by an operator. */
export function staleJobsFor(view, projectId) {
  const row = ((view && view.projects) || []).find((item) => item.id === projectId);
  return row ? row.stale_jobs : [];
}
