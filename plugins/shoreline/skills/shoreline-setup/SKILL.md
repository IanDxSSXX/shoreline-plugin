---
name: shoreline-setup
description: Initialize or configure a local job-search workspace, including Shoreline dependencies, Codex matching, and a managed daily job collector. Use for setup or scheduling, not ordinary job recommendations.
---

# Shoreline setup

Create an independent user-owned workspace. Keep the conversation in the user's language; generated workspace controls and files use English.

If the current folder has `shoreline` and `.shoreline/config.json`, run `./shoreline doctor`. Otherwise find the installed plugin root (two levels above this SKILL.md, containing `package.json` and `scripts/shoreline.mjs`). Check Node.js 24+ and npm. Install the pinned dependencies with `npm ci --ignore-scripts --no-audit --no-fund --prefix <plugin-root>`, then run `node <plugin-root>/scripts/shoreline.mjs init --workspace <empty-directory>`. Choose a sensible sibling job-search folder if the user has not specified one; never initialize inside the plugin cache or overwrite another project. Quote paths as shell arguments.

The initializer copies a stable runtime and project skills into the workspace. All subsequent commands use `<workspace>/shoreline`. Open that folder in VS Code. Its `.agents/skills` supports project-local discovery even when a VS Code build does not display repo marketplace plugins. New conversations may be needed after installation.

Ask for the user's target roles, locations, seniority and genuine constraints in one short question if not already supplied. Save their wording to `profile/preferences.md`; save confirmed career facts to `profile/experience.md`. Leave unspecified sponsorship, salary and work authorization unknown. Do not seed a fictional profile.

Run `./shoreline collect`, then match only when preferences exist. `./shoreline config --model <model-id>` sets the background matcher model; `--model default` restores the Codex default. `--codex <absolute-path>` and `--tectonic <absolute-path>` resolve missing binaries. Use the normal local `codex login` flow; never copy credentials, request API keys, or put auth files in this workspace. Node 24, Python 3 (ZIP import), Git (diffs) and Tectonic (PDF build) are the documented prerequisites. Install missing dependencies only within the user's authorized setup request, from their official distributions.

Scheduling is off after init. When the user requests daily collection, enable `./shoreline schedule enable --time 09:00` (local time, or their requested time). The timer collects data without model polling. Add `--ai` only when the user asks for scheduled matching as well; it runs bounded new/changed batches, not an idle model loop. Explain the chosen time and whether AI is included. `schedule status`, `disable` and `remove` manage it. A sleeping/offline computer cannot guarantee on-time results; launchd coalesces missed wake-time events and RunAtLoad catches up on next login. A failed run records its error and retains cache; manually run `refresh` to retry immediately.

Finish with the workspace path, the actual collection/matching results, and `opportunities/index.html`. If setup succeeds but a source, auth, or compiler fails, identify that specific limitation instead of claiming end-to-end success. Uninstalling the plugin does not remove user data or the independent timer; run `schedule remove` first to stop it.
