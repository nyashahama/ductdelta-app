-- +goose Up
CREATE TABLE manual_contacts (
 tenant_id uuid PRIMARY KEY,
 user_id uuid NOT NULL,
 version integer NOT NULL DEFAULT 1 CHECK(version > 0),
 FOREIGN KEY (tenant_id,user_id) REFERENCES users(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE manual_contacts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON manual_contacts USING (tenant_id=current_tenant()) WITH CHECK (tenant_id=current_tenant());
GRANT SELECT, INSERT, UPDATE(user_id,version) ON manual_contacts TO ductdelta_app;
-- +goose Down
DROP TABLE manual_contacts;
