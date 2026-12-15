# Threat model

This file will hold Bondfire's threat model: the security invariants, each with the name of the test that checks it, and the threat table with impact, mitigation and residual risk per row.

Until it is written out here, the source is section 4 ("Security") of the planning specification, [`docs/pre-window/SPEC.md`](pre-window/SPEC.md#4-security): invariants I1–I20 in 4.1 and threats 1–31 in 4.2. That file is a plan written before the build, not a description of shipped code. Each row moves into this file when the code and the test behind it exist.
