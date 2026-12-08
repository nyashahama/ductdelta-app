-- +goose Up
-- Keep verification attempts in the same managed one-day retention boundary as
-- code requests, but count the two operations independently.
ALTER TABLE auth_codes
  ADD COLUMN purpose text NOT NULL DEFAULT 'issue' CHECK (purpose IN ('issue', 'verify')),
  ADD COLUMN sign_in_user_id uuid;
