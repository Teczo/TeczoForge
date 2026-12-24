# TeczoForge — Choose the texture size of a 3D model (FRG-140)

Read CLAUDE.md fully before you start. All its rules apply.
Wroom is not connected. This file takes its place. First change of the Yodha demo plan (24 Dec 2026).

**Branch:** `feat/FRG-140-texture-size-choice`.

## Goal

Every 3D model gets 4K textures today. That is too heavy for a game on a laptop with 6 GB of graphics memory.
The user can now choose 4K, 2K or 1K.

## In scope

1. A "Texture size" choice in both Image to 3D presets (TRELLIS.2 and Pixal3D). 4K stays the default.
2. Only `preset.json` changes. No code, and no change to `workflow.json`.

## Out of scope

The normal map stays 2048 and the ambient occlusion stays 1024: they are fixed in `workflow.json`.
A texture size in game files and pack files.

## Exit criteria

1. The same picture gives a .glb with 4096, 2048 or 1024 colour and surface pictures, as chosen.
2. With no choice, the result is the same as before (4096).
3. Another number is refused with a clear message.
4. Games, packs and Branch still make 3D models as before.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.
