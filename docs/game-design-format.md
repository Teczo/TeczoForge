# Game design file format (teczoforge-game/1)

A game design file is a `.md` file. Jaya plans a game in Claude chat and gets this file,
then imports it into TeczoForge. TeczoForge plans every asset from it.

The file has free prose (for Claude Code) and exactly ONE ```json block with
`"schema": "teczoforge-game/1"`. JSON is used (not YAML) so no new dependency is needed.

The backend checks a file with `POST /api/games/check` (see `backend/src/gameFile.ts`).
A full example is in `docs/examples/sky-runner.game.md`.

## FORMAT (teczoforge-game/1)

- game.code: 3 capital letters. game.name: 1-60 chars. game.dimension: "2D"|"3D". game.pipeline: "URP"|"HDRP"|"BuiltIn" for Unity, or "Unreal" for Unreal Engine (it decides which export kit is written). game.style: required, max 300 chars, added to the start of every image prompt. game.palette: optional, max 6 hex colours, added as "colour palette: ...".
- assets: 1 to 150. Each: id (required, unique, max 64), type, category (PascalCase, must equal part 3 of id), prompt (required, max 2000), use (required, max 200), optional size [w,h] (image types only; each side a whole number from 512 to 2048 that divides by 16, default [1024, 1024]; for small icons or thin HUD bars use the nearest allowed size, e.g. [512, 512] or [2048, 512], and scale in Unity), target_height_m (models, default 1), duration_s (music), source "forge"(default)|"external", needs: any of rigging, animation, transparent_bg, tiling.
- needs, in general: a need whose preset is not installed stays "to do by hand".
- needs for models: rigging and animation are done by TeczoForge when the preset rig-skintokens is installed. The model then gets a third step that adds a skeleton to the approved 3D model, and it is made with 50,000 triangles. For animation, Jaya then chooses the motions on the Animate page and presses "Use for this asset". Only for a character with two arms and two legs. Write the pose in its prompt, for example "standing in a T-pose, arms away from the body, nothing in the hands". For other types, rigging and animation are always done by hand.
- needs for pictures: transparent_bg and tiling are done by TeczoForge when their preset is installed (image-remove-bg, texture-make-tileable), as extra steps after the picture, for picture types only (texture, sprite, background, ui, icon). Order: tiling first, then the background. Each step uses the approved result of the step before, and the export uses the result of the last step.
- id pattern {CODE}_{TYPECODE}_{Category}_{Name}[_{Variant}], regex ^[A-Z]{3}_(MDL|TEX|SPR|BG|UI|ICO|MUS|SFX)_[A-Z][A-Za-z0-9]*_[A-Z][A-Za-z0-9]*(_[A-Z0-9][A-Za-z0-9]*)?$ . CODE must equal game.code.
- type -> TYPECODE -> export folder -> preset:
  model MDL Models/{Category}/ : text-to-image-basic (reference image) then image-to-3d-trellis2 (.glb), then rig-skintokens for the needs rigging and animation (.glb, exported also as .fbx)
  texture TEX Textures/{Category}/ : text-to-image-basic
  sprite SPR Sprites/{Category}/ : text-to-image-basic
  background BG Backgrounds/{Category}/ : text-to-image-basic
  ui UI UI/{Category}/ : text-to-image-basic
  icon ICO Icons/{Category}/ : text-to-image-basic
  music MUS Audio/Music/{Category}/ : music-ace-step-xl
  sfx SFX Audio/SFX/{Category}/ : external only in v1 (error if source is not external)
- Concept art is made by TeczoForge, not listed in the file: {CODE}_REF_Style_Concept, exported to _Reference/.
- Model reference prompt: "{style}, {prompt}, single object, centred, full view from the front, plain white background, no shadow".
