---
name: shoreline-resumes
description: Import complete Overleaf projects, edit or tailor LaTeX resumes to specific jobs, manage variants and recoverable history, and compile PDF previews in a Shoreline workspace.
---

# Resume projects

Use the workspace's `./shoreline` CLI. Run `resume list` to find projects; read the selected project's `.shoreline-resume.json` for its main file, parent and linked job. When multiple projects are plausible and no choice is inferable, ask which base to use. The whole project is editable, including nested `\input`/`\include` files, classes and styles. Do not restrict edits to whichever file happens to be open in VS Code.

## Import and versions

- `resume import <overleaf.zip|folder|file.tex> --name general` preserves the complete project structure. If multiple entry files are found, inspect them and use `resume main general <entry.tex>` to choose. Never flatten an Overleaf project or silently discard support files.
- A PDF can be read as a reference by the agent, but it is not editable LaTeX source. Ask for the source ZIP when exact layout fidelity matters. For a user-requested reconstruction, read the PDF using available document tools, extract only supported facts, use `resume new <name>`, and visually compare the output; do not claim a lossless import.
- `resume duplicate general company-role --job <full-job-id>` preserves the base and records the variant's relationship to the job. Prefer a variant when tailoring to a different role; edit the existing variant for follow-ups.
- `resume checkpoint <name> --message "Before tailoring"` creates an immutable source snapshot. Run it before each requested editing batch. `resume history`, `resume diff <name> <snapshot>` and `resume restore <name> <snapshot>` support review/undo. Restore also snapshots the current project.

## Edit in the current Codex conversation

Read `profile/experience.md`, the relevant project files, and `jobs show <id> --enrich` for a linked role. Use normal file-editing tools directly; do not start another Codex session for resume editing. Reorder and rewrite verified achievements around the actual JD, preserving dates, employers, credentials and metrics. Ask about missing facts; never invent stronger results, employment or work authorization.

Edit the relevant nested files in place. Preserve the user's formatting unless they ask for redesign. When the user supplies new confirmed facts, update `profile/experience.md` without treating persuasive wording as a new fact. Existing variants are not silently rewritten when the profile changes.

Run `resume build <name>` and inspect its PDF using available PDF/preview tools. Compilation uses Tectonic in untrusted mode and keeps the previous good PDF if compilation fails. If Tectonic or a required font/package is unavailable, give the specific error and retain the edits/snapshot. Do not claim visual validation from a successful compile alone.

Finish with links to changed source files and the PDF, a concise explanation of the substantive changes, any factual questions that remain, and the snapshot ID for undo. Offer the original application URL when relevant; no application submission is built into this release.
