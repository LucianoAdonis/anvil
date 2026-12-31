#!/usr/bin/env node
// Run from the released checkout. Supply the public Zenodo /api/records/<id> JSON
// on stdin or in a file. This command never contacts Zenodo or changes a record.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { citationVersion } from "./check-version.mjs";

const read = (file) => readFileSync(new URL("../" + file, import.meta.url), "utf8");

// Read the repository's deliberately simple, quoted CFF fields. Keep the full
// schema validation in the release checklist. Refuse unexpected template changes.
export function expectedCitation(cff, appVersion) {
  const version = citationVersion(cff);
  const repo = cff.match(/^repository-code: "([^"]+)"$/m)?.[1];
  const title = cff.match(/^title: "([^"]+)"$/m)?.[1];
  const orcid = cff.match(/^    orcid: "https:\/\/orcid.org\/([\dX-]+)"$/m)?.[1];
  if (!repo || !title || !orcid || !version || version !== appVersion || !/^license: MIT$/m.test(cff))
    throw new Error("Review the citation template and release version before checking Zenodo");
  return { version, repo, title, orcid };
}

export function verifyRecord(record, expected) {
  const { version, repo, title, orcid } = expected;
  const m = record.metadata ?? {};
  const problems = [];
  const doi = record.doi ?? record.pids?.doi?.identifier;
  const concept = record.conceptdoi ?? record.parent?.pids?.doi?.identifier;
  if (!/^\d+$/.test(String(record.id)) || doi !== "10.5281/zenodo." + record.id || doi === concept)
    problems.push("version DOI and record ID");
  if (record.is_published === false || !m.publication_date) problems.push("publication status or date");
  if (m.version !== version && m.version !== "v" + version) problems.push("release version");
  if (m.title !== title) problems.push("software title");
  if ((m.resource_type?.type ?? m.resource_type?.id) !== "software") problems.push("software type");
  const license = m.license?.id ?? m.rights?.[0]?.id;
  // Zenodo's GitHub import can report MIT as "mit-license".
  if (typeof license !== "string" || !["mit", "mit-license"].includes(license.toLowerCase()))
    problems.push("MIT license");
  const match = (value) => value === orcid || value === "https://orcid.org/" + orcid;
  if (!m.creators?.some((c) => match(c.orcid) || c.person_or_org?.identifiers?.some(
    (id) => id.scheme === "orcid" && match(id.identifier),
  ))) problems.push("creator ORCID");
  const links = [repo + "/tree/v" + version, repo + "/releases/tag/v" + version];
  if (!m.related_identifiers?.some((ref) => links.includes(ref.identifier))) problems.push("tagged GitHub source");
  if (problems.length) throw new Error("Review Zenodo metadata for " + problems.join(", "));
  return "https://doi.org/" + doi;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const expected = expectedCitation(read("CITATION.cff"), JSON.parse(read("package.json")).version);
  const record = JSON.parse(readFileSync(process.argv[2] ?? 0, "utf8"));
  console.log(verifyRecord(record, expected));
}
