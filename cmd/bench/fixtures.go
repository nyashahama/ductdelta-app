package main

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"hash"
	"os"
)

type benchmarkFixtures struct {
	Inputs []scenario
	Oracle []expectation
	Corpus *privateCorpus
	SHA256 string
}

const privateManifestName = "corpus.json"

func loadBenchmarkFixtures(dir string, private bool) (benchmarkFixtures, error) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return benchmarkFixtures{}, err
	}
	defer func() { _ = root.Close() }()
	var fixtures benchmarkFixtures
	digest := sha256.New()
	for _, item := range []struct {
		name string
		out  any
	}{
		{"synthetic-inputs.json", &fixtures.Inputs},
		{"synthetic-oracle.json", &fixtures.Oracle},
	} {
		data, err := root.ReadFile(item.name)
		if err != nil {
			return benchmarkFixtures{}, err
		}
		if err := json.Unmarshal(data, item.out); err != nil {
			return benchmarkFixtures{}, fmt.Errorf("decode benchmark fixture: %w", err)
		}
		hashFixture(digest, item.name, data)
	}
	if private {
		fixtures.Corpus, err = loadPrivateCorpus(root, fixtures.Inputs, fixtures.Oracle, digest)
		if err != nil {
			return benchmarkFixtures{}, err
		}
	}
	fixtures.SHA256 = hex.EncodeToString(digest.Sum(nil))
	return fixtures, nil
}

func hashFixture(digest hash.Hash, name string, data []byte) {
	for _, field := range [][]byte{[]byte(name), data} {
		_, _ = digest.Write(binary.BigEndian.AppendUint64(nil, uint64(len(field))))
		_, _ = digest.Write(field)
	}
}
