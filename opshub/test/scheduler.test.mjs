/**
 * Scheduler: DST-correct recurrence, idempotent claiming, operator controls and
 * the signed sweep. Dispatch is stubbed at the fetch boundary — no network.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { localToEpoch, nextRunAt, validateSchedule, zonedParts } from "../worker/scheduler.js";

const DISPATCH_RESULTS = [];
globalThis.fetch = async (url) => {
  DISPATCH_RESULTS.push(String(url));
  return {
    ok: true,
    status: 204,
    json: async () => ({}),
    text: async () => "",
  };
};

const app = (await import("../worker/index.js")).default;
const PASSWORD = "dashboard-test-password";
const AUTH = "Basic " + Buffer.from("operator:" + PASSWORD).toString("base64");
const CRON_SECRET = "test-cron-secret";
const TZ = "Europe/Nicosia";

function d1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const make = (params) => ({
        bind: (...more) => make([...params, ...more]),
        run: async () => ({ meta: { changes: Number(stmt.run(...params).changes) } }),
        first: async () => {
          const row = stmt.get(...params);
          return row === undefined ? null : row;
        },
        all: async () => ({ results: stmt.all(...params) }),
      });
      return make([]);
    },
  };
}

function makeEnv() {
  const sqlite = new DatabaseSync(":memory:");
  return {
    sqlite,
    env: {
      DB: d1(sqlite),
      DASHBOARD_PASSWORD: PASSWORD,
      HUB_CRON_SECRET: CRON_SECRET,
      HUB_GITHUB_TOKEN: "test-token",
      TELEGRAM_BOT_TOKEN: "",
    },
  };
}

const signCron = (raw) => "sha256=" + createHmac("sha256", CRON_SECRET).update(raw).digest("hex");
const cronSweep = (env) => {
  const raw = "{}";
  return app.request("/sweep", {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-cron-signature": signCron(raw) },
    body: raw,
  }, env);
};

const studioBody = (over = {}) => ({
  name: "Morning Deep History",
  project: "deep-history",
  action: "studio_production",
  local_time: "08:00",
  recurrence: "daily",
  payload: { topic: "The fall of Carthage", intent: "test_render" },
  ...over,
});

async function createThroughApi(env, body) {
  return app.request("/dashboard/schedules", {
    method: "POST",
    headers: { authorization: AUTH, "content-type": "application/json" },
    body: JSON.stringify(body),
  }, env);
}

describe("scheduler recurrence", () => {
  test("daily 08:00 stays 08:00 local across the spring DST change", () => {
    const schedule = { timezone: TZ, local_time: "08:00", recurrence: "daily" };
    const before = localToEpoch(2027, 3, 27, 8, 0, TZ); // Saturday, before the switch
    const next = nextRunAt(schedule, before);
    assert.ok(next, "a next occurrence must exist");
    const p = zonedParts(next, TZ);
    assert.equal(p.y, 2027);
    assert.equal(p.mo, 3);
    assert.equal(p.d, 28);
    assert.equal(p.h, 8);
    assert.equal(p.mi, 0);
    assert.equal(next - before, 23 * 3600, "the spring-forward day is 23 hours long");
  });

  test("daily 08:00 stays 08:00 local across the autumn DST change", () => {
    const schedule = { timezone: TZ, local_time: "08:00", recurrence: "daily" };
    const before = localToEpoch(2027, 10, 30, 8, 0, TZ);
    const next = nextRunAt(schedule, before);
    const p = zonedParts(next, TZ);
    assert.equal(p.d, 31);
    assert.equal(p.h, 8);
    assert.equal(next - before, 25 * 3600, "the fall-back day is 25 hours long");
  });

  test("weekly recurrence honours the selected weekdays", () => {
    const tuesday = localToEpoch(2027, 5, 4, 9, 0, TZ);
    const schedule = { timezone: TZ, local_time: "07:30", recurrence: "weekly", weekdays: "1,3" };
    const next = nextRunAt(schedule, tuesday);
    const p = zonedParts(next, TZ);
    assert.equal(p.d, 5, "Wednesday 5 May is the next Mon/Wed occurrence");
    assert.equal(p.h, 7);
    assert.equal(p.mi, 30);
  });

  test("a passed local time rolls to the next day", () => {
    const schedule = { timezone: TZ, local_time: "08:00", recurrence: "daily" };
    const at = localToEpoch(2027, 5, 4, 8, 0, TZ);
    const next = nextRunAt(schedule, at);
    assert.equal(zonedParts(next, TZ).d, 5);
  });

  test("a one-time schedule in the past has no next occurrence", () => {
    const schedule = { timezone: TZ, local_time: "08:00", recurrence: "once", run_date: "2020-01-01" };
    assert.equal(nextRunAt(schedule, Math.floor(Date.now() / 1000)), null);
    const checked = validateSchedule({
      name: "x", project: "icc", action: "icc_run", local_time: "08:00",
      recurrence: "once", run_date: "2020-01-01",
    }, { icc: { actions: ["icc_run"] } });
    assert.equal(checked.ok, false);
  });
});

describe("scheduler validation", () => {
  const projects = {
    "deep-history": { actions: ["studio_production"] },
    icc: { actions: ["icc_run"] },
  };

  test("rejects unknown project, action and malformed time", () => {
    assert.equal(validateSchedule(studioBody({ project: "nope" }), projects).ok, false);
    assert.equal(validateSchedule(studioBody({ action: "publish" }), projects).ok, false);
    assert.equal(validateSchedule(studioBody({ local_time: "8am" }), projects).ok, false);
    assert.equal(validateSchedule(studioBody({ timezone: "Mars/Olympus" }), projects).ok, false);
  });

  test("a studio schedule needs a topic", () => {
    const checked = validateSchedule(studioBody({ payload: {} }), projects);
    assert.equal(checked.ok, false);
    assert.match(checked.error, /topic/i);
  });

  test("accepts a valid studio schedule and computes next_run_at", () => {
    const checked = validateSchedule(studioBody(), projects);
    assert.equal(checked.ok, true);
    assert.ok(checked.value.next_run_at > Math.floor(Date.now() / 1000));
  });
});

describe("scheduler API", () => {
  test("requires the operator credential", async () => {
    const { env } = makeEnv();
    const res = await app.request("/dashboard/schedules", {}, env);
    assert.equal(res.status, 401);
  });

  test("creates, lists, pauses, resumes and deletes a schedule", async () => {
    const { env } = makeEnv();
    const created = await createThroughApi(env, studioBody());
    assert.equal(created.status, 201);
    const body = await created.json();
    assert.equal(body.ok, true);
    assert.equal(body.schedule.project, "deep-history");
    assert.match(body.schedule.summary, /daily at 08:00/);
    const id = body.schedule.id;

    const listed = await app.request("/dashboard/schedules", { headers: { authorization: AUTH } }, env);
    assert.equal(listed.status, 200);
    const list = await listed.json();
    assert.equal(list.summary.total, 1);
    assert.equal(list.summary.active, 1);
    assert.equal(list.projects.length, 5);
    assert.equal(list.schedules[0].payload.topic, "The fall of Carthage");

    const paused = await app.request("/dashboard/schedules/" + id, {
      method: "POST", headers: { authorization: AUTH, "content-type": "application/json" },
      body: JSON.stringify({ op: "pause" }),
    }, env);
    assert.equal(paused.status, 200);
    assert.equal((await paused.json()).schedule.paused, true);

    const resumed = await app.request("/dashboard/schedules/" + id, {
      method: "POST", headers: { authorization: AUTH, "content-type": "application/json" },
      body: JSON.stringify({ op: "resume" }),
    }, env);
    assert.equal(resumed.status, 200);
    assert.equal((await resumed.json()).schedule.paused, false);

    const deleted = await app.request("/dashboard/schedules/" + id, {
      method: "POST", headers: { authorization: AUTH, "content-type": "application/json" },
      body: JSON.stringify({ op: "delete" }),
    }, env);
    assert.equal(deleted.status, 200);
    const after = await (await app.request("/dashboard/schedules", { headers: { authorization: AUTH } }, env)).json();
    assert.equal(after.summary.total, 0);
  });

  test("rejects an invalid schedule instead of storing it", async () => {
    const { env } = makeEnv();
    const res = await createThroughApi(env, studioBody({ local_time: "25:00" }));
    assert.equal(res.status, 400);
  });
});

describe("scheduler sweep", () => {
  test("claims a due occurrence once, dispatches, and never double-fires", async () => {
    const { env, sqlite } = makeEnv();
    const created = await (await createThroughApi(env, studioBody())).json();
    const id = created.schedule.id;
    const now = Math.floor(Date.now() / 1000);
    sqlite.exec("UPDATE schedules SET next_run_at = " + (now - 60) + " WHERE id = '" + id + "'");
    DISPATCH_RESULTS.length = 0;

    const first = await (await cronSweep(env)).json();
    assert.equal(first.scheduled.due, 1);
    assert.equal(first.scheduled.completed, 1);
    assert.equal(first.scheduled.failed, 0);
    assert.ok(DISPATCH_RESULTS.some((u) => u.includes("/repos/ParadisLabs/deep-history-studio/dispatches")));

    const rows = sqlite.prepare("SELECT status, job_id FROM schedule_runs WHERE schedule_id = ? ORDER BY id ASC").all(id);
    assert.equal(rows.length, 2, "created marker + one run");
    assert.equal(rows[0].status, "created");
    assert.equal(rows[1].status, "completed");
    assert.ok(rows[1].job_id, "a production job id is recorded");

    const second = await (await cronSweep(env)).json();
    assert.equal(second.scheduled.due, 0, "the same occurrence must not be claimed twice");
  });

  test("a missed slot is recorded, not fired late", async () => {
    const { env, sqlite } = makeEnv();
    const created = await (await createThroughApi(env, studioBody())).json();
    const id = created.schedule.id;
    const now = Math.floor(Date.now() / 1000);
    sqlite.exec("UPDATE schedules SET next_run_at = " + (now - 3600) + " WHERE id = '" + id + "'");
    const out = await (await cronSweep(env)).json();
    assert.equal(out.scheduled.missed, 1);
    assert.equal(out.scheduled.completed, 0);
  });

  test("the global stop blocks a scheduled dispatch and records why", async () => {
    const { env, sqlite } = makeEnv();
    const created = await (await createThroughApi(env, studioBody())).json();
    const id = created.schedule.id;
    sqlite.exec("INSERT INTO kv(k,v) VALUES('global_stop','true')");
    const now = Math.floor(Date.now() / 1000);
    sqlite.exec("UPDATE schedules SET next_run_at = " + (now - 60) + " WHERE id = '" + id + "'");
    const out = await (await cronSweep(env)).json();
    assert.equal(out.global_stop, true);
    assert.equal(out.scheduled.blocked, 1);
    assert.equal(out.scheduled.completed, 0);
    const run = sqlite.prepare("SELECT status, detail FROM schedule_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT 1").get(id);
    assert.equal(run.status, "blocked");
    assert.match(run.detail, /global stop/i);
  });

  test("the Cloudflare cron trigger claims due schedules without an HTTP ping", async () => {
    const { env, sqlite } = makeEnv();
    const created = await (await createThroughApi(env, studioBody())).json();
    const id = created.schedule.id;
    const now = Math.floor(Date.now() / 1000);
    sqlite.exec("UPDATE schedules SET next_run_at = " + (now - 30) + " WHERE id = '" + id + "'");
    await app.scheduled({ scheduledTime: Date.now(), cron: "*/5 * * * *" }, env, {});
    const run = sqlite.prepare("SELECT status FROM schedule_runs WHERE schedule_id = ? AND status <> 'created'").get(id);
    assert.ok(run, "the cron trigger must record a run");
    assert.equal(run.status, "completed");
  });

  test("telegram /schedules reports the persisted schedule and next local run", async () => {
    const { env } = makeEnv();
    await createThroughApi(env, studioBody());
    const telegramEnv = {
      ...env,
      ENVIRONMENT: "production",
      TELEGRAM_BOT_TOKEN: "123:test-token",
      TELEGRAM_WEBHOOK_SECRET: "ws-secret",
      TELEGRAM_CHAT_ID: "424242",
    };
    const res = await app.request("/telegram?echo=1", {
      method: "POST",
      headers: { "content-type": "application/json", "x-telegram-bot-api-secret-token": "ws-secret" },
      body: JSON.stringify({
        update_id: 9,
        message: {
          message_id: 2, date: 1, chat: { id: 424242, type: "private" },
          from: { id: 424242, is_bot: false, first_name: "Operator" },
          text: "/schedules",
        },
      }),
    }, telegramEnv);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.match(body.reply, /Morning Deep History/);
    assert.match(body.reply, /deep-history/);
    assert.match(body.reply, /1 active/);
  });

  test("run now executes immediately and obeys the global stop", async () => {
    const { env, sqlite } = makeEnv();
    const created = await (await createThroughApi(env, studioBody())).json();
    const id = created.schedule.id;
    const ok = await app.request("/dashboard/schedules/" + id + "/run", {
      method: "POST", headers: { authorization: AUTH },
    }, env);
    assert.equal(ok.status, 202);
    assert.ok((await ok.json()).job_id);

    sqlite.exec("INSERT INTO kv(k,v) VALUES('global_stop','true')");
    const blocked = await app.request("/dashboard/schedules/" + id + "/run", {
      method: "POST", headers: { authorization: AUTH },
    }, env);
    assert.equal(blocked.status, 423);
  });
});
