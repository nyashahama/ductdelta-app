-- +goose Up
-- Keep row numbers only. Serial numbers and other CSV fields stay in the file.
ALTER TABLE imports
  ADD COLUMN rows_without_serial integer CHECK (rows_without_serial BETWEEN 0 AND 50000),
  ADD COLUMN missing_serial_rows integer[] CHECK (cardinality(missing_serial_rows) <= 8);
-- +goose Down
ALTER TABLE imports DROP COLUMN missing_serial_rows, DROP COLUMN rows_without_serial;
