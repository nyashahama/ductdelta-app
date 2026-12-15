package app

import (
	"context"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type SymptomRecording struct {
	ExpectedAssetID domain.AssetID   `json:"expected_asset_id"`
	AudioKey        domain.UploadKey `json:"audio_key"`
}

type SymptomTranscript struct {
	Text       string  `json:"text"`
	Confidence float64 `json:"confidence"`
}

type previewKey struct {
	tenant domain.TenantID
	user   domain.UserID
	audio  domain.UploadKey
}

// TranscribeSymptom previews an owned clip. Only Start can attach it to a session.
func (d *Diagnosis) TranscribeSymptom(ctx context.Context, p auth.Principal, job domain.JobID, input SymptomRecording) (SymptomTranscript, error) {
	var none SymptomTranscript
	fields := validateField(nil, "expected_asset_id", "Confirm the unit first.", validV7(input.ExpectedAssetID))
	fields = validateField(fields, "audio_key", "Choose a recording.", eventText(string(input.AudioKey), 1, 300))
	if err := validate(fields); err != nil {
		return none, err
	}
	if err := d.repo.CheckSymptomJob(ctx, p, job, input.ExpectedAssetID); err != nil {
		return none, err
	}
	if d.speech == nil || d.media == nil || d.root.Err() != nil {
		return none, voiceUnavailable()
	}
	key := previewKey{p.TenantID, p.UserID, input.AudioKey}
	if !d.transcripts.reservePreview(key) {
		return none, voiceUnavailable()
	}
	defer d.transcripts.releasePreview(key)

	// Unlike a saved answer, this draft has no event to finish after disconnect.
	ctx, cancel := context.WithTimeout(ctx, 14*time.Second)
	defer cancel()
	data, mime, _, err := d.media.ReadAudio(ctx, p, input.AudioKey)
	if ctx.Err() != nil {
		return none, voiceUnavailable()
	}
	if err != nil {
		return none, err
	}
	words, err := d.speech.Transcribe(ctx, mime, data)
	if err != nil || !validTranscript(words) {
		return none, voiceUnavailable()
	}
	return SymptomTranscript{Text: words.Text, Confidence: words.Confidence}, nil
}

func (tasks *speechAttempts) reservePreview(key previewKey) bool {
	tasks.mu.Lock()
	defer tasks.mu.Unlock()
	if _, busy := tasks.previews[key]; busy || tasks.full() {
		return false
	}
	if tasks.previews == nil {
		tasks.previews = make(map[previewKey]struct{})
	}
	tasks.previews[key] = struct{}{}
	return true
}

func (tasks *speechAttempts) releasePreview(key previewKey) {
	tasks.mu.Lock()
	defer tasks.mu.Unlock()
	delete(tasks.previews, key)
}
