package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"hash"
	"image/png"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type privateCorpus struct {
	Version int                    `json:"version"`
	Cases   map[string]privateCase `json:"cases"`
}

type privateCase struct {
	Nameplate  string       `json:"nameplate"`
	Pages      []sourcePage `json:"pages"`
	PriorFixes []sourceFix  `json:"prior_fixes"`
}

type sourcePage struct {
	ID        string             `json:"id"`
	Title     string             `json:"title"`
	Number    int                `json:"number"`
	Kind      string             `json:"kind"`
	TextFile  string             `json:"text_file"`
	ImageFile string             `json:"image_file,omitempty"`
	Warnings  []string           `json:"warnings,omitempty"`
	Faults    []domain.PageFault `json:"fault_codes,omitempty"`
	Parts     []domain.PagePart  `json:"parts,omitempty"`
	text      string
	image     []byte
}

type sourceFix struct {
	ID      string `json:"id"`
	Symptom string `json:"symptom"`
	Cause   string `json:"cause"`
	Action  string `json:"action"`
	Outcome string `json:"outcome"`
}

func loadPrivateCorpus(root *os.Root, inputs []scenario, oracle []expectation, digest hash.Hash) (*privateCorpus, error) {
	manifest, err := readPrivateAsset(root, privateManifestName, 2<<20, nil)
	if err != nil {
		return nil, fmt.Errorf("read private corpus manifest: %w", err)
	}
	var corpus privateCorpus
	decoder := json.NewDecoder(bytes.NewReader(manifest))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&corpus); err != nil {
		return nil, fmt.Errorf("decode private corpus manifest: %w", err)
	}
	if decoder.Decode(new(json.RawMessage)) != io.EOF || corpus.Version != 1 || len(inputs) == 0 || len(corpus.Cases) != len(inputs) {
		return nil, errors.New("expected private corpus version 1 with an entry for each input case")
	}
	hashFixture(digest, privateManifestName, manifest)
	var controls []os.FileInfo
	for _, name := range []string{privateManifestName, "synthetic-inputs.json", "synthetic-oracle.json"} {
		info, err := root.Stat(name)
		if err != nil {
			return nil, err
		}
		controls = append(controls, info)
	}
	files := map[string][]byte{}
	seen := map[string]bool{}
	for _, input := range inputs {
		c, ok := corpus.Cases[input.ID]
		if !ok || input.ID == "" || seen[input.ID] || strings.TrimSpace(input.Symptom) == "" || strings.TrimSpace(c.Nameplate) == "" {
			return nil, errors.New("each input case needs a unique ID, reported symptom and corpus nameplate")
		}
		if input.Cause != "" || input.Hint != "" || input.Part != "" || input.Tool != "" || input.BypassFixture || len(input.PriorFixes) != 0 ||
			input.Unit != "" || input.Target != 0 || input.SecondUnit != "" || input.SecondTarget != 0 {
			return nil, errors.New("private case inputs contain simulator fixture data")
		}
		if err := c.loadSources(root, files, controls); err != nil {
			return nil, err
		}
		seen[input.ID] = true
	}
	for _, want := range oracle {
		if want.SourceID != "" && !corpus.Cases[want.ID].containsSource(want.SourceID) {
			return nil, errors.New("oracle expects a source alias missing from its private corpus case")
		}
	}
	for _, name := range slices.Sorted(maps.Keys(files)) {
		hashFixture(digest, name, files[name])
	}
	return &corpus, nil
}

func (c privateCase) containsSource(id string) bool {
	return slices.ContainsFunc(c.Pages, func(page sourcePage) bool { return page.ID == id }) ||
		slices.ContainsFunc(c.PriorFixes, func(fix sourceFix) bool { return fix.ID == id })
}

func (c privateCase) loadSources(root *os.Root, files map[string][]byte, controls []os.FileInfo) error {
	read := func(name string, maxBytes int64) ([]byte, error) {
		if data, ok := files[name]; ok {
			if int64(len(data)) > maxBytes {
				return nil, errors.New("private source exceeds the file size limit")
			}
			return data, nil
		}
		data, err := readPrivateAsset(root, name, maxBytes, controls)
		if err == nil {
			files[name] = data
		}
		return data, err
	}
	aliases := map[string]bool{}
	pageNumbers := map[string]map[int]bool{}
	for i := range c.Pages {
		page := &c.Pages[i]
		if page.ID == "" || aliases[page.ID] || strings.TrimSpace(page.Title) == "" || utf8.RuneCountInString(page.Title) > 300 ||
			page.Number < 1 || page.Number > 2000 || !slices.Contains([]string{"wiring", "fault_table", "parts", "procedure", "spec", "other"}, page.Kind) {
			return errors.New("invalid private manual page metadata or duplicated source alias")
		}
		aliases[page.ID] = true
		if pageNumbers[page.Title] == nil {
			pageNumbers[page.Title] = map[int]bool{}
		}
		if pageNumbers[page.Title][page.Number] {
			return errors.New("private manual page number is duplicated for the same title")
		}
		pageNumbers[page.Title][page.Number] = true
		data, err := read(page.TextFile, 128<<10)
		if err != nil || !utf8.Valid(data) || strings.TrimSpace(string(data)) == "" || bytes.Contains(data, []byte{0}) {
			return errors.New("private manual pages need nonempty UTF-8 text files inside the fixture directory")
		}
		page.text = string(data)
		if page.ImageFile != "" {
			page.image, err = read(page.ImageFile, 5<<20)
			if err != nil {
				return errors.New("private manual page image could not be read")
			}
			config, err := png.DecodeConfig(bytes.NewReader(page.image))
			if err != nil || max(config.Height, config.Width) > 1568 {
				return errors.New("private manual images must be PNGs with a long edge of at most 1568 pixels")
			}
		}
	}
	for _, fix := range c.PriorFixes {
		if fix.ID == "" || aliases[fix.ID] || strings.TrimSpace(fix.Symptom) == "" || strings.TrimSpace(fix.Cause) == "" ||
			strings.TrimSpace(fix.Action) == "" || !slices.Contains([]string{"held", "callback", "unknown", "pending"}, fix.Outcome) {
			return errors.New("invalid private prior fix or duplicated source alias")
		}
		aliases[fix.ID] = true
	}
	return nil
}

func readPrivateAsset(root *os.Root, name string, limit int64, controls []os.FileInfo) ([]byte, error) {
	if !filepath.IsLocal(name) || filepath.Clean(name) != name || name == "." {
		return nil, errors.New("private fixture paths must be canonical and relative to the fixture directory")
	}
	info, err := root.Stat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit {
		return nil, errors.New("private fixture asset must be a regular file within the size limit")
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer func() { _ = f.Close() }()
	opened, err := f.Stat()
	if err != nil || !os.SameFile(info, opened) {
		return nil, errors.New("private fixture asset changed during read")
	}
	if slices.ContainsFunc(controls, func(control os.FileInfo) bool { return os.SameFile(control, opened) }) {
		return nil, errors.New("benchmark control files cannot also supply evidence")
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, errors.New("private fixture asset could not be read within the size limit")
	}
	return data, nil
}
