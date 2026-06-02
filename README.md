# Vexula Backend API

## Setup on Railway

### Environment Variables to add in Railway:

- SUPABASE_SERVICE_KEY = (get from Supabase → Settings → API → service_role key)
- CASHFREE_SECRET = (get from Cashfree → Developers → Webhook secret)
- ADMIN_KEY = (make up any secret password e.g. vexula-admin-2026)

## API Endpoints

|Method|Endpoint             |Description             |
|------|---------------------|------------------------|
|GET   |/                    |Health check            |
|POST  |/api/check-trial     |Check user trial status |
|POST  |/api/create-payment  |Create payment order    |
|POST  |/api/webhook/cashfree|Cashfree payment webhook|
|POST  |/api/upgrade-user    |Manually upgrade user   |
|POST  |/api/admin/users     |List all users          |

## Supabase Tables Required

Run this SQL in Supabase SQL Editor:

```sql
-- Profiles table (tracks plans and trials)
CREATE TABLE IF NOT EXISTS profiles (
  id uuid PRIMARY KEY,
  email text,
  plan text DEFAULT 'trial',
  trial_ends_at timestamptz,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

-- Payment logs
CREATE TABLE IF NOT EXISTS payment_logs (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id uuid,
  email text,
  plan text,
  amount numeric,
  status text,
  created_at timestamptz DEFAULT now()
);

-- Pending upgrades
CREATE TABLE IF NOT EXISTS pending_upgrades (
  id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
  email text,
  plan text,
  payment_data text,
  created_at timestamptz DEFAULT now()
);

-- Disable RLS on all tables
ALTER TABLE profiles DISABLE ROW LEVEL SECURITY;
ALTER TABLE payment_logs DISABLE ROW LEVEL SECURITY;
ALTER TABLE pending_upgrades DISABLE ROW LEVEL SECURITY;
```