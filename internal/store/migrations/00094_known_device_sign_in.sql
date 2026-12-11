-- +goose Up
-- Requests from devices that signed in to an address before are counted apart
-- from everyone else's, so flooding an address cannot lock out its devices.
ALTER TABLE public.auth_codes ADD COLUMN known_device boolean NOT NULL DEFAULT false;

-- +goose Down
ALTER TABLE public.auth_codes DROP COLUMN known_device;
