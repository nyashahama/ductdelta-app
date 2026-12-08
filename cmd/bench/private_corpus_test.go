package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestPrivateCorpusFingerprintRequiresIndependentEvidence(t *testing.T) {
	dir := t.TempDir()
	fixtures := map[string]string{
		"synthetic-inputs.json": `[{"id":"external-case","symptom":"Supply airflow is low."}]`,
		"synthetic-oracle.json": `[{"id":"external-case","cause":"Hidden root cause","max_steps":2}]`,
	}
	for name, content := range fixtures {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	plain, err := loadBenchmarkFixtures(dir, false)
	if err != nil || plain.Corpus != nil || len(plain.SHA256) != 64 {
		t.Fatalf("offline fixtures = %+v, %v", plain, err)
	}
	if _, err := loadBenchmarkFixtures(dir, true); err == nil {
		t.Fatal("private cases silently fell back to generated public documents")
	}
}

func TestPrivateCorpusHashesConstrainedAssets(t *testing.T) {
	dir := t.TempDir()
	files := map[string]string{
		"synthetic-inputs.json": `[{"id":"field-case","symptom":"Supply airflow is low."}]`,
		"synthetic-oracle.json": `[{"id":"field-case","cause":"Hidden root cause","max_steps":2,"source_id":"procedure"}]`,
		"corpus.json":           `{"version":1,"cases":{"field-case":{"nameplate":"Trainer model A","pages":[{"id":"procedure","title":"Trainer service guide","number":4,"kind":"procedure","text_file":"page.txt"}]}}}`,
		"page.txt":              "Check the grille for debris.",
	}
	for name, contents := range files {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(contents), 0600); err != nil {
			t.Fatal(err)
		}
	}
	first, err := loadBenchmarkFixtures(dir, true)
	if err != nil {
		t.Fatal(err)
	}
	asset := filepath.Join(dir, "page.txt")
	if err := os.WriteFile(asset, []byte("Inspect the damper from its access panel."), 0600); err != nil {
		t.Fatal(err)
	}
	second, err := loadBenchmarkFixtures(dir, true)
	if err != nil || second.Corpus.Cases["field-case"].Pages[0].text != "Inspect the damper from its access panel." || second.SHA256 == first.SHA256 {
		t.Fatalf("fixture did not load or re-fingerprint the changed evidence: %v", err)
	}
	outside := filepath.Join(t.TempDir(), "outside.txt")
	if err := os.WriteFile(outside, []byte("unapproved data"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(asset); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, asset); err != nil {
		t.Fatal(err)
	}
	if _, err := loadBenchmarkFixtures(dir, true); err == nil {
		t.Fatal("private case read an asset from outside the approved directory")
	}
}

func TestPrivateCorpusRejectsAliasedOracle(t *testing.T) {
	dir := t.TempDir()
	for name, content := range map[string]string{
		"synthetic-inputs.json": `[{"id":"field-case","symptom":"Supply airflow is low."}]`,
		"synthetic-oracle.json": `[{"id":"field-case","cause":"Hidden root cause","max_steps":2}]`,
		"corpus.json":           `{"version":1,"cases":{"field-case":{"nameplate":"Trainer model A","pages":[{"id":"procedure","title":"Trainer service guide","number":4,"kind":"procedure","text_file":"page.txt"}]}}}`,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Link(filepath.Join(dir, "synthetic-oracle.json"), filepath.Join(dir, "page.txt")); err != nil {
		t.Fatal(err)
	}
	if _, err := loadBenchmarkFixtures(dir, true); err == nil {
		t.Fatal("private corpus accepted the oracle as evidence through an alias")
	}
}
