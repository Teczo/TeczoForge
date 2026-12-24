# TeczoForge — Games for Unreal Engine (FRG-141)

Read CLAUDE.md fully before you start. All its rules apply.
Wroom is not connected. This file takes its place. Second change of the Yodha demo plan (25 Dec 2026).

**Branch:** `feat/FRG-141-unreal-games`.

## Goal

A game design file can be for Unreal Engine. Until now only Unity was possible.

## In scope

1. `"pipeline": "Unreal"` is allowed in a game design file.
2. The export of such a game has instructions for Unreal, and no Unity editor script.
3. The export step on the game page names the right engine.

## Out of scope

Unreal bone names, a root bone and the right .fbx size (next ticket). Changes to packs. An import script for Unreal.

## Exit criteria

1. A game file with `"pipeline": "Unreal"` is accepted. A wrong value gives an error that names every choice.
2. The Unreal export has the assets, the manifest, the design file and the Unreal README. It has no `Editor` folder.
3. A Unity game exports the same files with the same content as before.
4. Light and dark mode look right. `tsc --noEmit` and `npm run build` pass. No new dependency.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.
