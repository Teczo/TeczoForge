# TeczoForge — Branch canvas: media nodes (image, music, speech, video, 3D) and export (FRG-123 to FRG-128)

Tickets that let a Branch node make pictures, sound, video and 3D models, and branch from them.
Run them in order, one at a time. One branch and one pull request per ticket.

Read CLAUDE.md fully before you start. All its rules apply: git rules (section 8), safety rules
(section 7), allowed dependencies (section 3), presets (section 6), UI theme rules (section 15),
definition of done (section 11), report format (section 12).

Wroom is not connected. This file takes its place. Treat each ticket below exactly like a Wroom
ticket. FRG-123 to FRG-128 follow FRG-122 (Branch canvas). Before the first ticket, save this whole
file as `docs/tickets/FRG-123-128_Branch_media_nodes_tickets.md`.

## Before FRG-123 (checked on 5 Dec 2026)

1. FRG-122 and the node expand change are merged into `main` (5 Dec 2026).
   Start each ticket with `git checkout main`, `git pull`.
   If `main` has no `backend/src/branch.ts`, STOP and report.
2. FRG-120 ("chat gives the GPU back") is also not in `main`: `comfyui.ts` still refuses a job with
   "The GPU is busy with a translation". FRG-124 below has its own small fix for the "branch" user.
   Do not build FRG-120 inside these tickets.

## Goal of the whole feature

1. When a Branch answer contains a prompt for a picture, music or speech, the node shows a small
   "Create image" (or "Create music", "Create speech") box with the prompt, which Jaya can edit.
2. Pressing Create makes a new child node: a media node. It shows progress, then the result.
3. From a picture node, Jaya can branch again: change the picture, make a video, make a 3D model,
   or remove the background. Each one makes a new child node.
4. Any text node can be read aloud (speech).
5. Audio can be downloaded as WAV or MP3. A whole path (first node down to one node) can be
   exported as one ZIP file.

Why: the Branch canvas becomes the place to go from an idea to finished assets, and Jaya can see
every step and every version as a tree.

## Decisions already made (5 Dec 2026)

| Topic | Decision | Why |
|---|---|---|
| When to generate | Only when Jaya presses Create. Never by itself. | Each job uses the GPU and takes time. |
| How the node knows | The follow-up call that already makes the 3 suggestions also returns a "media" label. No extra model call. | Fewer calls. The suggestions call already returns JSON. |
| Kinds of label | `image`, `music`, `speech`. `speech` only when a speech preset exists (FRG-127). | These have text-only presets. Video and 3D need a start picture, so they come from a picture node. |
| Which presets | Any preset that fits, read from the preset folders. No preset names in code, except a default. | New presets then show up with no code change (CLAUDE.md section 6). |
| Jobs | Media nodes make normal jobs with `newJob` from `jobs.ts`. | The jobs then also show in the Gallery and the project, as today. |
| Speech model | Jaya picks the text-to-speech model and exports its ComfyUI workflow himself before FRG-127. | The same way as Avatar (S2V). |

## What is already there (checked on 5 Dec 2026)

1. Branch backend `backend/src/branch.ts`: canvases and nodes in MongoDB, `/api/branch/...` routes,
   `pathTo()` and `pathMessages()` build the context, `parseSuggestions()` reads the follow-up list.
2. `BranchNode` in `backend/src/db.ts`: `prompt`, `answer`, `suggestions`, `x`, `y`, `status`, and so on.
3. Branch page `frontend/src/BranchPage.tsx`: plain React cards and one SVG for the lines.
4. Jobs: `newJob()` and `sendToComfyUI()` in `jobs.ts`. `createJobHandler()` shows how they are used.
5. Send to (`sendTo.ts`): `copyOutputToInputs()` copies a finished picture into ComfyUI's input folder.
   Any preset with an `image` input can take it.
6. Output kinds (`outputKinds.ts`): image, video, audio, 3D.
7. Presets with no start picture: `text-to-image-basic`, `music-ace-step-xl`.
   Presets with a start picture: `image-edit-klein`, `image-to-video-basic`, `image-to-video-fast`,
   `image-to-3d-pixal3d`, `image-to-3d-trellis2`, `image-remove-bg`, `image-to-image-basic`.
8. `ModelViewer.tsx` shows 3D models. `VoicePicker.tsx` shows an audio player.
9. ffmpeg is already used by the backend (`join.ts`, `lastFrame.ts`, `audioFit.ts`).
10. GPU sharing: `localModel.ts` has the users `"translate" | "chat" | "branch"`.

## Rules for all tickets

1. No new dependency. If you think you need one, STOP and ask.
2. No change to ComfyUI, llama.cpp, model files, or `.env` files (only `.env.example`).
3. No change to the Chat page, Translate page, Games or Packs, except where a ticket says so.
4. Never log prompt text, answer text or the API key.
5. Old nodes (made before these tickets) must still load and work. Missing new fields mean "text node".
6. Colours only from `theme.css`. Check light AND dark mode.
7. If the same error happens 2 times, STOP and report. Do not keep retrying.
8. If something needs a decision not written here, pick the simplest option that fits CLAUDE.md,
   write it under NOTICED, and keep going.

---

## FRG-123 — Branch answers get a media label (backend)

**Branch:** `feat/FRG-123-branch-media-label`

**Goal:** After an answer, the node knows if the answer holds a prompt for a picture, music or
speech, and stores that prompt. No page change yet.

**In scope**

1. Change the follow-up call in `branch.ts` (the one that makes the 3 suggestions). It now asks for:
   `{ "suggestions": ["...", "...", "..."], "media": null }` or
   `{ "suggestions": [...], "media": { "kind": "image" | "music" | "speech", "prompt": "...", "lyrics": "..." } }`.
   1. `lyrics` only for music. Missing means `[instrumental]`.
   2. Tell the model: give a media label only when the user asked for a prompt or a description to
      make a picture, music or speech, or the answer is clearly one. Otherwise `null`.
   3. Offer `speech` only when a speech preset exists (a preset with `type: "audio"` and a
      `"speech": true` field). Until FRG-127, the model is never told about speech.
2. Read the answer with care:
   1. The old answer (a plain JSON array) still works: suggestions only, media `null`.
   2. Broken JSON, an unknown kind, or an empty prompt: media `null`. Never fail the node.
   3. Prompt at most 2000 characters, lyrics at most 3000. Cut longer text.
3. New field on `BranchNode` in `db.ts`: `media: { kind, prompt, lyrics? } | null`.
4. `GET /api/branch/canvases/:id` returns `media` on each node.

**Out of scope:** any button or page change (FRG-125), making jobs (FRG-124).

**Exit criteria**

1. Ask "Give me a prompt for a flying character". The node gets `media.kind = "image"` and a prompt.
2. Ask "Write calm lo-fi music for a menu screen". The node gets `media.kind = "music"`.
3. Ask "What is a NavMesh?". The node gets `media: null`.
4. Try test 1 five times with Qwen and five times with Claude. Write how many of each were right.
5. Old canvases load with no error.
6. `tsc --noEmit` passes in backend and frontend.

**Stop and report if:** Qwen gives a right label in fewer than 3 of 5 tries. Do not tune the prompt for long.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

---

## FRG-124 — Make a media node from a node (backend)

**Branch:** `feat/FRG-124-branch-media-node`

**Goal:** A new route makes a job from a node, and saves a child node that is linked to that job.

**In scope**

1. New fields on `BranchNode`:
   1. `kind: "text" | "media"`. Missing means `"text"`.
   2. For media nodes: `presetId`, `jobId`, `inputs` (the values sent to the preset, no file data).
   3. For media nodes, `prompt` is the generation prompt and `answer` is empty.
2. New route `POST /api/branch/nodes/:id/generate`. Body: `{ presetId, inputs, x, y }`.
   1. Login needed. The node must belong to the user.
   2. The parent can be any node. If the parent is a media node with a finished picture, and the
      preset has an `image` input, fill that input with the parent's picture
      (use `copyOutputToInputs()` the same way as `sendTo.ts`, and set `sourceJobId`).
   3. Make the job with `newJob()` and `sendToComfyUI()`, the same way as `createJobHandler()`.
      Use the canvas's `projectId`. So the job shows in the Gallery and the project.
   4. Save the child node with `kind: "media"`, `jobId`, `status: "done"` for the node itself
      (the job has its own status).
   5. Answer `{ node }`.
3. GPU: before the job is sent, if the `"branch"` user holds Qwen and no Branch answer is streaming,
   call `releaseLocalModel("branch")` and wait until it is done. If a Branch answer is streaming,
   answer 409: "Qwen is writing an answer. Try again when it is done."
   If another user (`"chat"` or `"translate"`) holds the model, keep today's message. Write it under NOTICED.
4. `GET /api/branch/canvases/:id` adds to each media node: the job status, progress, and the output
   URL and output kind (image, video, audio, 3D). Read the jobs in one database call, not one per node.
5. The context for a text question asked below a media node: the media node becomes one short pair
   of messages, for example user "Make a picture: <prompt>" and assistant "(A picture was made.)".
   Do not send the picture to the model.
6. A text node's `media` label can be used again and again. Each Create makes a new child.

**Out of scope:** the page (FRG-125), deleting nodes, Qwen looking at the picture.

**Exit criteria**

1. With `curl`: from a node with an image label, generate with `text-to-image-basic`. A child node
   appears, and the job shows in the Gallery in the canvas's project.
2. From that picture node, generate with `image-to-video-fast`. The video job uses the picture as its start image.
3. Right after a Qwen answer, generate. The job runs. `nvidia-smi` shows llama-server is gone first.
4. Generate while a Qwen answer is streaming: 409 with the plain-English message.
5. Ask a text question below the picture node. It works, and the log shows the number of messages only.
6. Backend restart: the media nodes and their jobs are still linked.
7. `tsc --noEmit` passes.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

---

## FRG-125 — Media nodes on the Branch page (frontend)

**Branch:** `feat/FRG-125-branch-media-cards`

**Goal:** Jaya sees the Create box on a node, presses Create, and sees the result in a new node.

**In scope**

1. On a text node with a `media` label: a small box under the answer.
   1. Title: "Create image", "Create music" or "Create speech".
   2. The prompt in a text box Jaya can edit. For music, also the lyrics box.
   3. A small preset dropdown: all presets that fit the kind and have no `image` input.
      Default: `text-to-image-basic` for image, `music-ace-step-xl` for music.
   4. A "Create" button. It calls the FRG-124 route. The new child is placed below, like other children.
2. A media node card:
   1. The prompt (short, with "show more"), the preset name, and the status.
   2. While the job runs: the progress, and a Cancel button (uses the cancel route that exists).
   3. When done: the picture, the video player, the audio player, or the 3D view (`ModelViewer`).
   4. A Download button for the file.
   5. If the job fails: the error in plain English, and a "Try again" button that makes a new child.
3. Media nodes are wider than text nodes if needed. Lines and the mini-map still work.
4. The page asks the backend for job progress only while a media node on the canvas is running.
   Use the same way the Gallery or Board follows jobs. Do not ask more than once a second.
5. A node with a `media` label also keeps its suggestion chips and its Branch button.

**Out of scope:** branching from a picture (FRG-126), speech (FRG-127), MP3 and ZIP (FRG-128).

**Exit criteria**

1. Ask Qwen "Give me a prompt for a flying character". The Create image box shows. Edit one word.
   Press Create. A picture node appears, shows progress, then the picture.
2. The same with music: an audio player shows, and the file plays.
3. Cancel a running job. The node shows "Cancelled".
4. Page reload during a job: the progress continues.
5. Light and dark mode look right.
6. `npm run typecheck` and `npm run build` pass in the frontend.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

---

## FRG-126 — Branch from a picture node: change, video, 3D, remove background

**Branch:** `feat/FRG-126-branch-from-picture`

**Goal:** From a finished picture node, Jaya makes small changes, a video, or a 3D model, each as a new child.

**In scope**

1. On a finished picture node: a row of buttons, made from the presets that have an `image` input.
   Group them by the preset's output kind:
   1. "Change" — presets whose output is a picture (for example `image-edit-klein`, `image-to-image-basic`).
      Opens a small box: "What should change?" Jaya types, for example "make the wings blue".
   2. "Video" — presets whose output is a video. Opens a box for the motion prompt.
   3. "3D" — presets whose output is a 3D model.
   4. "Remove background" — `image-remove-bg`, no prompt box.
   5. If a group has more than one preset, a small dropdown picks it. A preset with no prompt input
      gets no prompt box.
2. Each button calls the FRG-124 route with the picture node as the parent.
3. A finished video node: only Download for now. A finished 3D node: Download and the 3D view.
4. A "Make another" button on any media node: the same preset and inputs, new seed, as a sibling node.

**Out of scope:** video from the last frame of a video, extending videos, Blender steps, Qwen looking at the picture.

**Exit criteria**

1. Make a picture. Press Change, type "make the wings blue". A new picture node appears with the change.
2. From the changed picture, press Video. A video node appears and plays.
3. From the first picture, press 3D. A 3D node appears and shows the model.
4. Remove background works.
5. "Make another" gives a new picture with a different seed.
6. A new preset folder with an `image` input shows up in the buttons with no code change.
7. `npm run typecheck` and `npm run build` pass. `tsc --noEmit` passes in the backend.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

---

## FRG-127 — Speech: a text-to-speech preset and "Read aloud"

**Branch:** `feat/FRG-127-speech-preset`

**Before this ticket (Jaya does this by hand):**

1. Pick the text-to-speech model and download it. Check its licence.
2. Install its ComfyUI custom node, if it needs one.
3. Make the workflow in ComfyUI, run it once, and export it (API format) to
   `docs/pending-presets/speech-<name>/workflow.json`.
   Note which node holds the text, the voice sample (if any), the seed and the output.

If the folder in step 3 is missing, STOP and report. Do not install models or custom nodes yourself.

**In scope**

1. Make the preset folder `presets/speech-<name>/` from the exported workflow, with `type: "audio"`
   and a new field `"speech": true`. Inputs: `prompt` (the text to read), and a voice sample
   (`kind: "audio"`) if the model can copy a voice. Set `estimatedSeconds` from one real run.
2. Presets with `"speech": true` are read by the code from the preset folders, as in FRG-123.
3. FRG-123: the model may now give `media.kind = "speech"`.
4. On every finished text node: a small "Read aloud" button. It makes a speech node from the
   node's answer text, with markdown removed.
   1. If the text is longer than the preset can read in one job, read only the first part, and
      say so on the node: "Only the first part was read."
5. If the preset has a voice input: a small voice picker on the Create speech box. Reuse `VoicePicker.tsx`.
6. A finished speech node shows the audio player and Download.

**Out of scope:** splitting long text into many jobs and joining them, sound effects, sending speech to Avatar.

**Exit criteria**

1. "Read aloud" on a short answer gives a speech node that plays the text.
2. Ask "Write a short line for a narrator to say". The node shows "Create speech".
3. If voice copy is supported: a voice sample changes the voice.
4. Music and pictures still work as before.
5. `npm run typecheck`, `npm run build` and `tsc --noEmit` pass.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / MANUAL SETUP NEEDED / HOW TO TEST.

---

## FRG-128 — Download audio as MP3, and export a whole path as ZIP

**Branch:** `feat/FRG-128-branch-export`

**Goal:** Jaya gets the files out of a canvas in a useful format.

**In scope**

1. On an audio node: "Download WAV" and "Download MP3".
   1. MP3 is made by ffmpeg in the backend, the same way the backend already calls ffmpeg.
   2. If the file is already MP3, no conversion. If ffmpeg is missing, show a plain-English message.
2. On any node: "Export this path". It makes one ZIP file with:
   1. Every media file from the first node down to this node, in order, with names like
      `03_image_flying-character.png`, `04_video_flying-character.mp4`.
   2. A `path.md` file: each node's question, answer (text nodes) or prompt and preset (media nodes), in order.
3. Make the ZIP with no new dependency. First check how `packExport.ts` and `gameExport.ts` make their
   files, and do the same. If a ZIP truly needs a new dependency, STOP and ask.
4. Unfinished or failed media nodes are left out of the ZIP, and listed in `path.md` as "not made".

**Out of scope:** exporting a whole canvas with all branches, other audio formats.

**Exit criteria**

1. A music node downloads as WAV and as MP3. Both play.
2. "Export this path" on a 3D node below a picture gives a ZIP with the picture, the 3D file and `path.md`, in order.
3. A path with one failed job still exports, and `path.md` says which one was not made.
4. `npm run typecheck`, `npm run build` and `tsc --noEmit` pass.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

---

## Later (not tickets yet)

1. Qwen looks at a finished picture and suggests the next step (Qwen can read pictures).
2. Sound effects preset (for example Stable Audio Open), as a fourth label kind.
3. Send a speech node to Avatar (S2V) as its voice.
4. Video from the last frame of a video node, and extending video nodes.
5. Export a whole canvas, with all branches.
