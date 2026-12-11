-- +goose Up

ALTER TABLE model_call_reservations DROP CONSTRAINT model_call_reservations_purpose_check;
ALTER TABLE model_call_reservations ADD CONSTRAINT model_call_reservations_purpose_check
  CHECK (purpose IN ('step', 'label_outcome', 'bench', 'nameplate', 'draft_fix',
    'transcribe_page', 'classify_page', 'extract_page'));
