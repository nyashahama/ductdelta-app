-- +goose Up
CREATE TABLE schema_compatibility (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 release_head bigint NOT NULL DEFAULT 0,
 minimum_reader bigint NOT NULL DEFAULT 0 CHECK (minimum_reader <= release_head)
);
INSERT INTO schema_compatibility(singleton) VALUES(true);
GRANT SELECT ON schema_compatibility TO ductdelta_app;

-- +goose Down
DROP TABLE schema_compatibility;
