# Validate usefulness with five developers

Recruit five Rust developers who maintain an existing PostgreSQL database and are willing to try generated tokio-postgres code. Use a disposable copy or sanitized schema. Do not collect database URLs, credentials, or application data.

Ask each participant to install from source, select tables, generate modules, compile one create/read operation, then change a column and run check/regeneration. Let them follow the README without live coaching; record where assistance becomes necessary.

Capture:

- Time to first compiling operation and number of manual repairs.
- Unsupported types/keys/defaults and confusing errors.
- Whether safe regeneration preserves their application changes.
- What they currently use and whether this saves meaningful time.
- Whether they independently reuse it after a later schema change.

Proceed with further feature investment when several participants complete the workflow without assistance and return to use it. Prefer observed repeat use over stars or download counts. If setup dominates the saved effort, improve that workflow or narrow the supported audience before adding features.

No interviews or independent onboarding trials have been conducted as part of this implementation. Outreach and participation must be arranged separately.
