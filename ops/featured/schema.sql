CREATE TABLE IF NOT EXISTS featured_applications (
  id TEXT PRIMARY KEY,
  business TEXT NOT NULL,
  website TEXT NOT NULL,
  industry TEXT NOT NULL,
  city TEXT NOT NULL,
  contact_name TEXT NOT NULL,
  email TEXT NOT NULL,
  description TEXT NOT NULL,
  review_state TEXT NOT NULL DEFAULT 'unpaid',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS featured_payments (
  session_id TEXT PRIMARY KEY,
  application_id TEXT,
  subscription_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  gst INTEGER NOT NULL,
  payment_state TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS featured_payments_app ON featured_payments (application_id);
CREATE INDEX IF NOT EXISTS featured_payments_sub ON featured_payments (subscription_id);
