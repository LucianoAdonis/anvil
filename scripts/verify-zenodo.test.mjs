import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { expectedCitation, verifyRecord } from "./verify-zenodo.mjs";

const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const cff = read("CITATION.cff");
const expected = expectedCitation(cff, JSON.parse(read("package.json")).version);
const { repo, version, title, orcid } = expected;

// Deliberately synthetic record numbers. No API requests or release credentials.
const record = {
  id: 123, doi: "10.5281/zenodo.123", conceptdoi: "10.5281/zenodo.122",
  metadata: {
    title, version: "v" + version, publication_date: "2001-01-01",
    resource_type: { type: "software" }, license: { id: "MIT" },
    creators: [{ orcid }], related_identifiers: [{ identifier: repo + "/tree/v" + version }],
  },
};

test("identifies the version DOI for GitHub release metadata", () => {
  assert.equal(verifyRecord(record, expected), "https://doi.org/" + record.doi);
  assert.throws(() => expectedCitation(cff, "0.0.0"), /version/);
});

test("accepts Zenodo's MIT identifier without accepting different licenses", () => {
  const withLicense = (id) => ({ ...record, metadata: { ...record.metadata, license: { id } } });
  assert.equal(verifyRecord(withLicense("mit-license"), expected), "https://doi.org/" + record.doi);
  for (const id of ["MIT-0", "mit-license-other", null, 123])
    assert.throws(() => verifyRecord(withLicense(id), expected), /MIT license/);
});

test("also recognizes the nested InvenioRDM export", () => {
  const metadata = {
    ...record.metadata, version, resource_type: { id: "software" }, license: undefined,
    rights: [{ id: "mit" }],
    creators: [{ person_or_org: { identifiers: [{ scheme: "orcid", identifier: orcid }] } }],
  };
  assert.equal(verifyRecord({ id: record.id, pids: { doi: { identifier: record.doi } }, metadata }, expected),
    "https://doi.org/" + record.doi);
});

test("flags a draft, concept DOI, wrong record, stale tag or incomplete attribution", () => {
  for (const patch of [{ is_published: false }, { id: 456 }, { conceptdoi: record.doi }, { doi: null }])
    assert.throws(() => verifyRecord({ ...record, ...patch }, expected), /Review Zenodo/);
  for (const patch of [
    { version: "0.0.0" }, { title: "Different software" }, { creators: [{ orcid: "unknown" }] },
    { license: { id: "other" } }, { resource_type: { type: "dataset" } }, { publication_date: null },
    { related_identifiers: [{ identifier: repo + "/tree/main" }] },
  ]) assert.throws(() => verifyRecord({ ...record, metadata: { ...record.metadata, ...patch } }, expected), /Review Zenodo/);
});
