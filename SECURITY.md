# Security

Anvil downloads and runs third-party engines and model files, so security reports matter.

Please report vulnerabilities privately through GitHub's "Report a vulnerability" button on the Security tab of this repository, not in a public issue. Include the version, OS and steps to reproduce. You should get an answer within a week.

Scope includes: anything that runs or downloads code or files without the user's consent, path traversal in archive extraction or model linking, leaking tokens or local paths into results or logs, and the update and signing chain.

## Monitoring

[Report a vulnerability privately](https://github.com/LucianoAdonis/anvil/security/advisories/new). Please omit secrets, private model names and personal paths from examples.

The repository uses Dependabot alerts, secret scanning with push protection and weekly CodeQL scans for Rust, JavaScript and TypeScript, Python and GitHub Actions. The standalone Swift upgrade test is outside the default CodeQL setup. The [dependency audit](.github/workflows/audit.yml) checks Rust and production npm packages weekly and when dependency inputs change.

Maintainers should review [security alerts](https://github.com/LucianoAdonis/anvil/security) before tagging a release. Confirm whether each finding affects shipped code or a fixture and record any fix or dismissal with its evidence. Keep sensitive details in the private advisory.
