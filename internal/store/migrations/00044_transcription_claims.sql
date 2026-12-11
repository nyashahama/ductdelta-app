-- +goose Up
CREATE TABLE transcription_claims(
 tenant_id uuid NOT NULL,
 session_id uuid NOT NULL,
 audio_event_id uuid PRIMARY KEY REFERENCES session_events(id) ON DELETE CASCADE,
 attempt_id uuid NOT NULL,
 expires_at timestamptz NOT NULL,
 FOREIGN KEY(tenant_id,session_id) REFERENCES sessions(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE transcription_claims ENABLE ROW LEVEL SECURITY;
CREATE POLICY transcription_tenant ON transcription_claims
 USING(tenant_id=current_tenant()) WITH CHECK(tenant_id=current_tenant());
GRANT SELECT,INSERT,UPDATE,DELETE ON transcription_claims TO ductdelta_app;
CREATE UNIQUE INDEX session_transcript_audio ON session_events(session_id,((payload->>'audio_seq')::bigint)) WHERE kind='transcript';

-- +goose Down
DROP INDEX session_transcript_audio;
DROP TABLE transcription_claims;
