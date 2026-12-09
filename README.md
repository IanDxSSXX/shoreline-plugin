# Shoreline

A local job-search workspace for Codex in VS Code. Collect jobs, review matches in a browser, and edit complete LaTeX resume projects with the agent you already use.

## Install

Requirements: **Node.js 24+**, npm, a current [Codex CLI](https://learn.chatgpt.com/docs/developer-commands?surface=cli) with `codex plugin`, and the Codex extension in VS Code. Resume ZIP import needs Python 3; PDF compilation needs [Tectonic](https://tectonic-typesetting.github.io/); source diffs need Git. macOS is the supported platform for managed scheduling. This is a repo-distributed plugin, not a listing in the public OpenAI directory.

```sh
codex plugin marketplace add IanDxSSXX/shoreline-plugin --ref v0.1.1
codex plugin add shoreline@shoreline-tools
```

Restart the Codex conversation, then ask:

> Use $shoreline-setup to create ~/Developer/job-search. I want backend engineering jobs in the Bay Area. Collect jobs every morning at 9. Do not run scheduled AI yet.

The setup skill installs pinned npm dependencies and initializes a separate workspace. Open that workspace in VS Code. It includes project-local `.agents/skills`, so it remains usable when the extension does not expose repo marketplace plugins. Invoke `$shoreline-jobs` or `$shoreline-resumes` in the Codex extension. If the installed plugin is not discoverable in your VS Code version, use the local checkout method below once to create the workspace; the project skills are then present in the folder itself.

### Local checkout / development

```sh
git clone https://github.com/IanDxSSXX/shoreline-plugin.git
cd shoreline-plugin
npm ci --prefix plugins/shoreline --ignore-scripts --no-audit --no-fund
node plugins/shoreline/scripts/shoreline.mjs init --workspace ~/Developer/job-search
code ~/Developer/job-search
```

Then tell Codex what jobs you want. Your brief is stored in `profile/preferences.md`; confirmed career facts are in `profile/experience.md`. Nothing uploads your workspace or syncs your resumes to a Shoreline server. Matching sends the configured brief, confirmed experience and selected job text to your locally authenticated Codex provider. Normal Codex usage limits apply.

## Use

In the initialized workspace:

```sh
./shoreline doctor
./shoreline collect
./shoreline match --limit 40
./shoreline preview --open
```

You can also use VS Code's **Run Task** for Collect jobs, Match jobs, and Open opportunities. In the Codex conversation:

> Find backend roles that mention distributed systems. Keep visa sponsorship unknown unless the employer confirms it. Show the best options and save the ones I choose.

> Import this Overleaf ZIP as general. Make a separate version for this job, improve the relevant experience, and show me the PDF and changes.

```sh
./shoreline resume import ~/Downloads/overleaf.zip --name general
./shoreline resume duplicate general company-role --job posting/...
./shoreline resume checkpoint company-role --message "Before tailoring"
# Ask Codex to edit the appropriate files in resumes/company-role/.
./shoreline resume build company-role --open
./shoreline resume history company-role
```

Multi-file Overleaf projects retain nested files, styles, images and fonts. Ambiguous entry files require a choice. PDF-only imports are not converted losslessly; an agent can reconstruct a new LaTeX version from a PDF when requested. Snapshots live outside the project in `.shoreline/resume-history/`.

### Daily collection

```sh
./shoreline schedule enable --time 09:00
./shoreline schedule status
./shoreline schedule disable
./shoreline schedule remove
```

The first enable runs once immediately to catch up, then at the chosen local time. On macOS, prefer `~/Developer/job-search`; protected folders or external volumes can prevent a LaunchAgent from opening the workspace. `schedule status` reports the OS process state and last exit code. **Collection alone uses no AI.** Add `--ai` to explicitly enable matching of new/changed jobs after each daily collection. It processes at most 40 jobs per run by default; remaining jobs stay visibly unreviewed. Change the cap/batch size in `.shoreline/config.json` or run more manual batches. There is no model polling or infinite agent loop. Sleep/offline time may delay collection; launchd coalesces wake-time events and the next login checks whether work is due. A failed attempt is recorded; `refresh` retries immediately, otherwise the next scheduled period retries.

The LaunchAgent references a runtime snapshot in your workspace, not a disposable plugin cache. Removing the plugin doesn't stop that timer or delete your files. Use `schedule remove` before uninstalling if you want it stopped.

### Models and local tools

```sh
codex login
./shoreline config --model gpt-6.2-sol
./shoreline config --model default
./shoreline config --codex /absolute/path/to/codex --tectonic /absolute/path/to/tectonic
```

Choose a model available to your account. Scheduled matching uses `codex exec`, isolated temporary context, read-only sandbox, disabled shell/apps/plugins/browser/subagents, a JSON output schema, timeouts and quote validation. It uses the CLI default model unless explicitly configured; arbitrary user Codex configuration is not inherited. Interactive resume edits and recommendations use your current VS Code Codex conversation, not nested agents.

## Files and context

```text
job-search/
  AGENTS.md
  shoreline                       # Local CLI
  profile/preferences.md          # Natural-language brief
  profile/experience.md            # Confirmed facts
  profile/sources.json             # Enabled sources and evidence URLs
  opportunities/index.html         # Self-contained local preview
  opportunities/shortlisted/       # Saved jobs as readable files
  resumes/<name>/                  # Complete editable projects and built PDFs
  applications/
  interviews/
  .agents/skills/                  # VS Code workspace skills
  .vscode/tasks.json
  .shoreline/                      # SQLite, runtime, run logs and snapshots
```

The agent queries jobs by ID/search rather than loading the catalog into context. Variants record their parent, entry file and linked job in `.shoreline-resume.json`. No embeddings or RAG service is required. The HTML searches the full collected catalog, ranked with recommendations first, and displays rows in batches of 80. HTML filters are read-only and work via `file://`, with no local server. Its **Copy to Codex** button carries the job ID into your next conversation.

## Collection and failure behavior

- Employer adapters: Ashby, Greenhouse, Lever and JobPosting JSON-LD. An employer career page must link to the exact ATS board. Sources that cannot verify are reported, not silently accepted.
- Community adapters: Simplify new-grad listings, Landed's sponsorship-oriented list, and optionally HN Who is hiring (off initially due to request volume). Community entries do **not** prove employer sponsorship. HN discovers current threads from the publisher, not a hard-coded month. These public sources may change, fail or impose restrictions; the plugin does not bypass login, CAPTCHAs or access controls.
- Stable IDs derive from canonical posting URLs; repeated imports deduplicate and preserve source attribution. Missing postings close only after two complete daily observations. Failed or malformed snapshots leave prior jobs intact.
- Each match is cached by job-content hash + preferences/experience hash + configured model + prompt version. Changing the brief reuses the collected jobs. Changing a JD invalidates only that job's match. Pending jobs are ordered by a lexical relevance heuristic before bounded AI batches; this prioritizes review without excluding the remainder. Pending, possible and rejected results remain distinguishable.
- Due calendar runs fetch a fresh snapshot even when a manual collection occurred within the previous 24 hours. Manual collection uses the 24-hour cache by default. `collect --force` refreshes on demand. `status` exposes source errors, run records and recorded token usage when Codex reports it. No quota percentage is fabricated.
- A worker lock prevents overlapping mutations. Writes use transactions/atomic replacement. Last-good HTML/PDF/cache survives failed operations. Keep backups of the workspace; snapshots are local, not an off-device backup.

## Updates and uninstall

Plugin releases are pinned by the marketplace ref. To change releases, re-add the marketplace with the desired ref, then reinstall the plugin using the CLI. Existing workspaces intentionally retain their tested runtime snapshot in this first release; create a new workspace for a new runtime or migrate it explicitly after backing up. Do not overwrite `.shoreline` to upgrade: it contains your data and history.

```sh
./shoreline schedule remove
codex plugin remove shoreline@shoreline-tools
```

This release does not automate applications, manage mail/calendar, or run a cloud service. It prepares materials and opens original application links. The existing Shoreline Mac app is independent.

## Tests

```sh
npm ci --prefix plugins/shoreline --ignore-scripts --no-audit --no-fund
npm test
```

Tests use synthetic fixtures and temporary workspaces. Live source, Codex and TeX checks are separate from the deterministic suite. Source adapters originated in the owner's Shoreline collector and are maintained here independently.

MIT license.
