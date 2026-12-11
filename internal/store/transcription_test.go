package store_test

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/voice"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"testing"
	"time"
)

type recordingSpeech struct {
	calls int
	fail  bool
}

func (s *recordingSpeech) Transcribe(_ context.Context, mime string, b []byte) (voice.Transcript, error) {
	s.calls++
	if s.fail || mime != "audio/wav" || len(b) != 3 {
		return voice.Transcript{}, errors.New("fixture outage")
	}
	return voice.Transcript{Text: "Fan is quiet", Confidence: .93}, nil
}

type fixtureAudio struct{ app.UploadMediaVerifier }

func (fixtureAudio) ReadAudio(context.Context, auth.Principal, domain.UploadKey) ([]byte, string, time.Duration, error) {
	return []byte{1, 2, 3}, "audio/wav", time.Second, nil
}
func TestVoiceReplayAfterOutageCommitsOneTranscript(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	c := connectOwner(t, ctx, pg.OwnerDSN)
	f := seedServiceFixture(t, ctx, c, "Voice")
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	id, _ := domain.ParseSessionID(f.session)
	tid, _ := domain.ParseTenantID(f.tenant)
	uid, _ := domain.ParseUserID(f.user)
	actor := auth.Principal{TenantID: tid, UserID: uid, Role: auth.Tech}
	key := "t/" + f.tenant + "/uploads/" + uuid.NewString()
	runSQL(t, ctx, c, "INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by,media_verified_at)VALUES($1,$2,'audio','audio/wav',3,$3,now())", key, f.tenant, f.user)
	data, err := json.Marshal(domain.AudioPayload{PayloadVersion: domain.PayloadVersion{V: 1}, Key: domain.UploadKey(key), DurationMS: 1000})
	if err != nil {
		t.Fatal(err)
	}
	ev := domain.Event{ID: domain.EventID(uuid.Must(uuid.NewV7())), Kind: domain.EventAudio, Payload: data}
	service := app.NewDiagnosis(store.NewSessions(pool), nil, ctx, nil, fixtureAudio{})
	speech := &recordingSpeech{fail: true}
	service.UseTranscriber(speech)
	if _, err := service.Append(ctx, actor, id, ev); !errors.Is(err, domain.ErrDegraded) {
		t.Fatal("failed audio did not offer typed input", err)
	}
	speech.fail = false
	for range 2 {
		change, err := service.Append(ctx, actor, id, ev)
		if err != nil || change.Event.ID != ev.ID {
			t.Fatal(change, err)
		}
	}
	if speech.calls != 2 {
		t.Fatalf("provider called %d times", speech.calls)
	}
	var audio, transcripts int
	if err := c.QueryRow(ctx, `SELECT count(*) FILTER(WHERE kind='audio'),count(*) FILTER(WHERE kind='transcript' AND actor='system' AND payload->>'text'='Fan is quiet') FROM session_events WHERE session_id=$1`, f.session).Scan(&audio, &transcripts); err != nil || audio != 1 || transcripts != 1 {
		t.Fatal(audio, transcripts, err)
	}
}
