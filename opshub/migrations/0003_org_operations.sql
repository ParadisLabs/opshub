-- 0003_org_operations
-- Organization-wide operations: granular permissions, ICC Decision Desk,
-- studio deliverables and delivery records, team tasks, activity and notifications.
-- The worker also applies the same DDL in ensureOrgTables().

CREATE TABLE IF NOT EXISTS user_grants (
id TEXT PRIMARY KEY, user_id TEXT NOT NULL, permission TEXT NOT NULL,
created_at INTEGER NOT NULL, UNIQUE (user_id, permission)
);

CREATE INDEX IF NOT EXISTS idx_user_grants_user ON user_grants(user_id);

CREATE TABLE IF NOT EXISTS user_profiles (
user_id TEXT PRIMARY KEY, org_role TEXT NOT NULL DEFAULT 'collaborator', updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS icc_opportunities (
opportunity_id TEXT PRIMARY KEY,
signal_id TEXT NOT NULL,
symbol TEXT NOT NULL,
direction INTEGER NOT NULL,
timeframe TEXT,
entry REAL, sl REAL, tp REAL, tp_r REAL,
momentum REAL, quality REAL, tier TEXT, session TEXT, regime INTEGER,
signal_reason TEXT,
signal_created_at INTEGER,
expires_at INTEGER NOT NULL,
status TEXT NOT NULL DEFAULT 'open',
created_by TEXT,
created_by_username TEXT,
created_at INTEGER NOT NULL,
updated_at INTEGER NOT NULL,
cancelled_at INTEGER,
cancelled_by TEXT,
cancel_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_icc_opp_signal ON icc_opportunities(signal_id);

CREATE INDEX IF NOT EXISTS idx_icc_opp_status ON icc_opportunities(status, expires_at);

CREATE TABLE IF NOT EXISTS icc_opportunity_assignments (
id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL, user_id TEXT NOT NULL,
username TEXT NOT NULL, assigned_by TEXT, created_at INTEGER NOT NULL,
UNIQUE (opportunity_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_icc_opp_assign_user ON icc_opportunity_assignments(user_id);

CREATE TABLE IF NOT EXISTS icc_opportunity_decisions (
id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL, user_id TEXT NOT NULL,
operator_username TEXT NOT NULL, decision TEXT NOT NULL CHECK (decision IN ('TAKE','SKIP')),
comment TEXT, reason TEXT, created_at INTEGER NOT NULL,
UNIQUE (opportunity_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_icc_opp_dec_opp ON icc_opportunity_decisions(opportunity_id);

CREATE TABLE IF NOT EXISTS icc_executions (
id TEXT PRIMARY KEY, opportunity_id TEXT NOT NULL, signal_id TEXT, user_id TEXT,
operator_username TEXT NOT NULL, executed_at INTEGER NOT NULL,
entry_price REAL, exit_price REAL, volume REAL, ticket TEXT, broker TEXT,
outcome_r REAL, comment TEXT, recorded_by TEXT NOT NULL, created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_icc_exec_opp ON icc_executions(opportunity_id);

CREATE TABLE IF NOT EXISTS studio_jobs (
job_id TEXT PRIMARY KEY, studio TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
topic TEXT NOT NULL DEFAULT '', repo TEXT, owner TEXT NOT NULL DEFAULT 'owner',
assigned_users TEXT NOT NULL DEFAULT '[]', triggered_by_user_id TEXT,
triggered_by_username TEXT, status TEXT NOT NULL DEFAULT 'dispatched',
created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_studio_jobs_studio ON studio_jobs(studio, updated_at);

CREATE TABLE IF NOT EXISTS deliverables (
id TEXT PRIMARY KEY, studio TEXT NOT NULL, job_id TEXT NOT NULL,
output_title TEXT NOT NULL DEFAULT '', artifact_type TEXT NOT NULL,
r2_key TEXT NOT NULL UNIQUE, filename TEXT NOT NULL DEFAULT '',
content_type TEXT, size INTEGER, owner TEXT NOT NULL DEFAULT 'owner',
assigned_users TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'ready',
qa_status TEXT NOT NULL DEFAULT 'unknown', receipt TEXT NOT NULL DEFAULT '{}',
delivery_destination TEXT, delivery_platform TEXT,
created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_deliverables_job ON deliverables(job_id);

CREATE INDEX IF NOT EXISTS idx_deliverables_studio ON deliverables(studio);

CREATE TABLE IF NOT EXISTS delivery_records (
id TEXT PRIMARY KEY, deliverable_id TEXT NOT NULL, job_id TEXT,
actor_user_id TEXT, actor_username TEXT, action TEXT NOT NULL,
destination TEXT, platform TEXT, comment TEXT, created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_delivery_records_del ON delivery_records(deliverable_id);

CREATE TABLE IF NOT EXISTS team_tasks (
id TEXT PRIMARY KEY, title TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'general',
ref_id TEXT, assigned_to TEXT, assigned_to_username TEXT, assigned_by TEXT,
status TEXT NOT NULL DEFAULT 'open', note TEXT, due_at INTEGER,
created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_team_tasks_user ON team_tasks(assigned_to, status);

CREATE TABLE IF NOT EXISTS org_activity (
id INTEGER PRIMARY KEY AUTOINCREMENT, actor_user_id TEXT, actor_username TEXT,
action TEXT NOT NULL, resource_type TEXT, resource_id TEXT,
details TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_org_activity_created ON org_activity(created_at);

CREATE TABLE IF NOT EXISTS user_notifications (
id TEXT PRIMARY KEY, user_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'info',
title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', ref_type TEXT, ref_id TEXT,
read_at INTEGER, created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_notifications_user ON user_notifications(user_id, created_at);

CREATE TABLE IF NOT EXISTS productions (
job_id TEXT PRIMARY KEY, studio TEXT NOT NULL, topic TEXT, status TEXT NOT NULL,
stage TEXT, progress INTEGER DEFAULT 0, detail TEXT, output TEXT, qa TEXT,
approved_at INTEGER, created_at INTEGER, updated_at INTEGER
);
