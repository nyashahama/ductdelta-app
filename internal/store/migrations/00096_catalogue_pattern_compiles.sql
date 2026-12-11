-- +goose Up
-- Matching runs patterns through PostgreSQL's regex engine, so a pattern it
-- cannot compile would fail every match for its manufacturer. Evaluating the
-- pattern once raises invalid_regular_expression and refuses the row.
ALTER TABLE public.equipment_models ADD CONSTRAINT equipment_models_pattern_compiles
  CHECK (length(model_pattern) BETWEEN 1 AND 200 AND ('' ~ model_pattern) IS NOT NULL);

-- +goose Down
ALTER TABLE public.equipment_models DROP CONSTRAINT equipment_models_pattern_compiles;
