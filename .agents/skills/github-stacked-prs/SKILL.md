---
name: github-stacked-prs
description: Split dependent work into reviewable GitHub pull requests, plan branch bases, restack corrections, and verify the next eligible layer. Use for stacked or chained PRs, including shared work between an implementer and a reviewer.
---

# GitHub stacked PRs

A stack is an ordered chain of branches above the trunk. Each branch has one PR based on the branch below it. Use independent branches from trunk for unrelated work. A shared changelog alone can often be handled separately.

## Plan the layers

1. Map each dependency to an acceptance test, one owning writer and an issue if one exists. Draft missing issue text when useful. File an issue only within publication authority. A request for a plan ends at the plan.
2. Work bottom up. Keep each diff independently buildable. Count tests and docs when measuring a requested size bound. Preserve existing commits and unrelated edits. Verify the target remote, trunk and branch ancestry before changing anything.
3. In a shared task, publish the ordered base → head pairs and their commit IDs in the agreed thread if authorized. Keep one writer per branch and one active review at the bottom. Route consequential choices through the designated human contact. A peer handoff never grants permission.

## Build and publish

Use ordinary Git branches or an already available stack tool. Inspect local command help before relying on extension-specific flags. Skip tool installation and machine configuration changes unless requested. For example, from a clean, isolated checkout with an up-to-date local trunk named `main`, start the foundation with `git switch -c fix/parser main`. Once its changes are tested and committed, create the dependent branch with `git switch -c fix/import fix/parser`.

Use the project's PR template when present. Otherwise use a short action title, an issue link and the headings Description, Type, Testing, Screenshots and video. Describe the change in first person. Mark applicable type and test checkboxes and record actual results. Include UI evidence or explain its absence. Use closing keywords only if the PR resolves the issue. Keep the layer's dependency clear without numbering the title. Post review verdicts separately in the conversation. Keep replies to the changed commit, evidence and next step. Omit tool signatures and coordination logs.

Publish only tested layers within the authorized set. Check for existing remote branches and PRs before creating anything. For example, if those names and targets have been verified, publish the bottom layer first.

```sh
git push origin fix/parser
gh pr create --base main --head fix/parser --title "Validate parser input" --body-file "$PARSER_BODY"
```

After confirming that PR and the dependent diff, publish the next layer only if authorized.

```sh
git push origin fix/import
gh pr create --base fix/parser --head fix/import --title "Handle invalid imports" --body-file "$IMPORT_BODY"
```

The body variables point to reviewed drafts outside the tracked diff. A GitHub client can perform equivalent operations. Confirm each actual target and link. Optional stack tooling can link existing PRs in order when explicitly requested. Avoid batch submission that changes unapproved layers.

## Corrections and merge

- Fix a defect on its owning branch. Record each old parent tip before replaying descendants. After a squash merge, replay only the child commits above the old parent tip onto the new base. Verify the range diff before accepting a replay. Stop if the boundary or ownership is unclear.
- Restacking invalidates dependent evidence. Rebuild and retest changed layers. Refresh remote head, base, comments, inline feedback, reviews and required checks. Coordinate any rewrite with each owner and obtain specific authorization. If allowed, pin a lease to the previously inspected remote object ID. Never overwrite unseen commits.
- Give the verifier a single ready layer, its base/head, tests and known gaps. Report which layers are local, published, verified or merged. A correction requests retesting.
- Merge only the lowest eligible PR, after explicit human authorization for that revision, independent review and all required checks. Confirm live head and base, use a head-pinned operation and respect branch protection. Reject commands that merge extra layers. Observe the merge remotely, refresh ancestry and verify the next target before continuing.
