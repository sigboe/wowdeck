# Screenshots in PRs

A PR that changes what a player sees shows it: every changed screen or state
has a screenshot in the body's Evidence section. #503 is the model.

## Which shots

- One per state the PR changes, taken from the PR's own build on a device.
  Put states that contrast side by side: before and after, or the changed case
  beside the one that stays the same.
- Ask for them in the `deck-test` or `droiddeck-test` brief, naming each state,
  so one run both tests the change and returns the PNGs.
- With no device run yet, open the PR without them, write "Screenshots: none
  yet, no device run" in Evidence, and tell the owner. The device rules in
  `AGENTS.md` still decide when a run may start.

## Before uploading

The repo is public, and an uploaded image keeps its URL after the PR body
drops it. Read every PNG first and check two things:

- **It is private-safe.** Crop to our own UI. Big Picture shots show the
  player's Steam avatar at the top right; crop it out, or swap it on screen
  with `tools/deck-ui/readme-avatar.js` (its header has the command). Names,
  friends, chats and account data stay out of the frame too.
- **It shows the claim** its caption makes.

## Uploading

`gh` uploads images itself with `--attach`, on `pr create|edit|comment` and
`issue create|edit|comment`. T3's `pull_request_create` and
`pull_request_update` cannot attach: create the PR with T3, then add the images
with `gh pr edit`.

1. Put `body.md` and the PNGs in one scratch directory. `body.md` is the whole
   PR body, because `--body-file` replaces it; for an existing PR start from
   `gh pr view <n> --json body --jq .body`, which keeps earlier uploads' URLs.
2. Reference each new image in `body.md` as `./<file>.png`, with alt text that
   says what it shows:

   ```markdown
   On kaptan, 2026-12-25, with this build's `dist/index.js` (`1c0fb183…`):

   | Installed: Options (new) | Not installed: Release channel (unchanged) |
   | --- | --- |
   | ![The full addon menu on an installed result](./installed.png) | ![The Release channel menu on a result that is not installed](./not-installed.png) |
   ```

3. Run `gh` from inside that directory with `-R`. Older `gh` (the nix shell's
   2.102) resolves the paths against the working directory, newer against the
   body file's:

   ```sh
   cd <scratch dir>
   gh pr edit <n> -R sigboe/wowdeck --body-file body.md \
     --attach ./installed.png --attach ./not-installed.png
   ```

Done when `gh pr view <n> --json body` holds no `./` image path and every
`github.com/user-attachments/assets/…` URL answers 200 to
`curl -sL -o /dev/null -w '%{http_code}'`. Use a GET: `curl -I` gets 403. A
fresh upload can answer 404 for about 20 s.
