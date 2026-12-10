# EQA locks r2 (supplements README-lock.md, which is unchanged)

## r2 (Sun 6 Dec 2026 ~2:30pm AEDT): CI-cause locks C1, C2, C3 and pass-signal integrity
The first 6 locks (README-lock.md) are unchanged (shas in SHA256SUMS). Added, all committed UNCHANGED in the step 0 lock-only commit:
| File | Repo path | Role |
|---|---|---|
| eqa_ios_paywall_ci_r2.js | `eqa/eqa_ios_paywall_ci_r2.js` | 8 static rows, node only: `node eqa/eqa_ios_paywall_ci_r2.js .` |
| ios-paywall-ci-locks.yml | `.github/workflows/ios-paywall-ci-locks.yml` | ubuntu job `paywall-locks` runs eqa_ios_paywall_run.js and eqa_ios_paywall_ci_r2.js on every PR, so the red is recorded in CI. |
Not locks, reference only (do not commit as-is; the builder may reuse them): `reference-green-ios-b12-launch-log.yml` and `reference-green-capture-b12-launch-log.sh` are the throwaway-green shape for C3.
No testMatch line is needed for the files under `eqa/`.

Root causes, evidence and rows (b12 runs are on PR 227 head 57623c6; the redesign branch starts from main 1e6e88d, whose iOS tree equals main 773cca3e):
- C1 Me row crosses the tab bar (design-uitest 46548214539, screenshots 46548214470, AuditSupport.swift:572, row (20, 735.3, 374, 74) so maxY 809.3 > limit 805 = fold 813 - 8). b12 replaced the Me Dark Mode Toggle with an HStack + UIViewRepresentable switch and re-skinned the Me header (SettingsView.swift +78/-24 vs 1e6e88d). Main's SettingsView has the plain Toggle row; the clearance assertion passes there by code comparison, UNTESTED in CI since main has had no iOS UI run on this tree. Rows: CI-C1a (assertion and TabBarClearanceUITests not loosened), CI-C1b (SettingsView byte-identical to main, Toggle row kept).
- C2 launch frame (uitest 46548214638): b12 set LaunchBackground to dark green 0F2A1F; scripts/pick-launch-frame.py accepts only a white field (white_ratio > 0.85), so every frame scored white=0.001 and "no candidate looks like the system launch screen". Rows: CI-C2a (colorset white while the scorer wants white; scorer and capture script unchanged), CI-C2b (step still runs, still fails the job, not masked). Note the b12 acceptance row IS-K2 (launch background not white) conflicts with the scorer; it is out of this round.
- C3 iPad launch-log hang (launch-log 46548214561): the iPhone capture finished at 01:13:40Z ("launch log iphone ... exit=0"), then nothing until the job was cancelled at 01:58:22Z. That is the 55 minute job timeout (started 01:03:09Z), not a person. Cause: scripts/capture-b12-launch-log.sh cleanup() runs `kill -INT "$LOG_PID"; wait "$LOG_PID"` on a background `script -q ... log stream`; background jobs in non-interactive bash ignore SIGINT, so wait never returns (the post-cancel cleanup log shows an orphan DTServiceHub process). Mechanism is inferred from the log and the code, not reproduced (no macOS on the desk). Rows: CI-C3a (no INT-only kill then wait), CI-C3b (job timeout <= 25, one step per device with step timeout <= 15, no continue-on-error).
  round-complete 46548214550 went red at 01:16:58Z because screenshots 46548214470 failed (C1), not because of the hang. A hung launch-log would still hold round-complete pending until its 45 minute timeout.
- CI-PS1 required jobs exist (brand-shots, launch-log, screenshots, uitest, design-uitest, round-complete, build-for-testing). CI-PS2 no continue-on-error, disabled job, new XCTSkip (> 4), new -skip-testing (> 1), raised job timeouts (screenshots 60, uitest 90, design-uitest 90, round-complete 45), or edited round-complete.js / round-complete.yml.
- Caveat: main has no iOS UI run since 24 Nov, so C1 and C2 on main are green by code comparison, UNTESTED in CI. The locks are red on b12 57623c6 and, on 1e6e88d, only CI-PS1 is red (brand-shots and launch-log not on main yet, build-for-testing arrives in step 0).

## r2 results (logs/ci-r2-*.txt, logs/mutants-ci-r2.txt)
- Red on b12 head 57623c6, twice, identical: 6 of 8 rows fail (C1b, C2a, C3a, C3b, PS1, PS2).
- Red on main 1e6e88d, twice, identical: 1 of 8 fails (PS1). C1, C2, C3 rows are regression guards at base.
- Green on /tmp/eqa-pw-green2 (the earlier green shape + launch-log workflow with TERM/KILL cleanup, 25 min job, two 12 min steps), twice, identical: 8 of 8. The first 6 locks on the same tree: 16/16 and 5/5 OVERALL PASS. The repo's CI-evidence and testmatch-guard Jest checks pass (17 tests).
- Mutants caught 21 of 21: delete the launch-log job, rename the uitest job, delete the screenshots workflow, -skip-testing, XCTSkip, continue-on-error (two), timeout raised only (three variants), INT-only cleanup, drop the iPad step, one step for both devices, remove the Dark Mode row, shrink the Me footer, loosen the assertion (two), dark launch background, scorer loosened, pick call masked, round-complete timeout raised.
