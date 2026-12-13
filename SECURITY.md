# Security policy

Oxibench parses files from strangers, so security reports get priority over everything else.

## Reporting a vulnerability

Report privately through GitHub's "Report a vulnerability" button on the repository's Security tab. Do not open a public issue for a suspected vulnerability.

Include the file that triggers the problem if you can, the command you ran, the `oxi --version` output and your platform.

## What to expect

- An acknowledgement within 3 working days.
- A fix or a mitigation plan within 30 days for confirmed issues.
- Public disclosure 90 days after the report, or when a fix ships, whichever comes first. We will agree a different date with you if a fix needs longer.
- Fixes ship as GitHub Security Advisories with CVE IDs, and you are credited unless you ask not to be.

## Scope

In scope: memory-safety bugs, panics or hangs on crafted input, resource-limit bypasses (decompression bombs, pixel or page limits), path traversal on extraction or output, any network access by the engine, execution of macros or scripts from a document, and data that `--strip-metadata` or redaction leaves behind.

Out of scope: bugs that need a malicious recipe or command line supplied by the same user who runs it.

## Supported versions

Each major version receives security fixes for 12 months after the next major version ships.
