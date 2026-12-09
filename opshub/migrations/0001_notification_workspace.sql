-- 0001_notification_workspace
-- The notification ledger was first deployed without workspace routing. Add the
-- column that lets each notification link into an existing dashboard workspace.
-- The worker applies the same migration in ensureNotificationTables, so a fresh
-- database and a deployed one end at the same shape.

ALTER TABLE notifications ADD COLUMN workspace TEXT NOT NULL DEFAULT 'overview';

CREATE INDEX IF NOT EXISTS idx_notifications_workspace ON notifications(workspace, read_at);
