package store_test

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestVisitPhotoWhileReviewingProposedCause(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	id := domain.SessionID(uuid.Must(uuid.NewV7()))
	start, err := f.sessions.Start(ctx, f.tech, store.StartSession{ID: id, JobID: createFixJob(t, f), Symptom: "Noise", Source: "typed"})
	if err != nil || start.Lease == nil {
		t.Fatalf("start: %v", err)
	}
	step := domain.StepCardPayload{StepNumber: 1, Validation: domain.CardValidation{EvidenceReviewed: true},
		Card: domain.StepCard{Kind: domain.StepConclude, Title: "Review", Conclusion: &domain.Conclusion{Cause: "Noise from fan"},
			Citations: []domain.Citation{{Source: domain.SourcePage, ID: "m", Verified: true}}}}
	if won, err := f.sessions.Publish(ctx, f.tech.TenantID, id, *start.Lease, step); err != nil || !won {
		t.Fatalf("publish: %v", err)
	}
	picture := originalPNGFixture(t)
	key := "t/" + f.tech.TenantID.String() + "/uploads/" + uuid.Must(uuid.NewV7()).String()
	runSQL(t, ctx, f.owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by)
        VALUES($1,$2,'photo','image/png',$3,$4)`, key, f.tech.TenantID.String(), len(picture), f.tech.UserID.String())
	objects := &sessionPhotos{&libraryObjects{data: map[string][]byte{key: picture}}}
	media := app.NewLibrary(store.NewLibraryStore(f.pool, nil), objects)
	service := app.NewDiagnosis(f.sessions, nil, ctx, nil, media)
	photo := domain.Event{ID: domain.EventID(uuid.Must(uuid.NewV7())), Kind: domain.EventPhoto, Payload: json.RawMessage(fmt.Sprintf(`{"v":1,"key":%q}`, key))}
	if _, err := service.Append(ctx, f.other, id, photo); err == nil {
		t.Fatal("foreign tech attached a photo")
	}
	answer := photo
	answer.Payload = json.RawMessage(fmt.Sprintf(`{"v":1,"key":%q,"for_card_seq":2}`, key))
	if _, err := service.Append(ctx, f.tech, id, answer); err == nil {
		t.Fatal("used a photo to answer a conclusion")
	}
	for _, first := range []bool{true, false} {
		saved, err := service.Append(ctx, f.tech, id, photo)
		if err != nil || saved.Created != first || saved.Lease != nil || saved.Pending || len(saved.Events) != 3 || saved.Status != domain.SessionConcluded || saved.State.Awaiting == nil || saved.State.Awaiting.CardSeq != 2 || domain.AcceptedFieldConclusion(saved.State, saved.Events) {
			t.Fatalf("visit evidence on proposed cause: first=%t status=%s err=%v", first, saved.Status, err)
		}
	}
}
