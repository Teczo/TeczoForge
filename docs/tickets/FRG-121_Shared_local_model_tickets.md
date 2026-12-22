# TeczoForge Studio — Share llama-server with the Edutok Creator (FRG-121)

One ticket. It follows `CLAUDE.md` (git rules, definition of done, report format).
Wroom is not connected right now. This file takes its place. FRG-121 follows the last used ticket (FRG-120).
Start it only after FRG-119 and FRG-120 are merged into `main`.

## Goal

TeczoForge and the Edutok Creator GPU agent both use the same llama-server and the same Qwen model on System 1.
Neither app stops llama-server while the other app is using it.
Neither app sends a job to ComfyUI while the local model is on the GPU.

Why: the Edutok Creator gets a model selector (its Phase 19). Its "local" choice uses this llama-server.
Keeping one model on the GPU saves about 20 GB of VRAM and one copy of the model files.

## Decisions already made by Jaya (22 Nov 2026)

| Topic | Decision | Why |
|---|---|---|
| One or two llama-servers | One, shared | Two copies of Qwen do not fit on the GPU next to ComfyUI. |
| Always on, or on when needed | On when needed. It stops when no app uses it. | ComfyUI needs the VRAM for video jobs. |
| How the two apps agree | Small files in a shared folder (rules below). No new server, no new dependency. | Works when only one of the two apps is running. Neither app imports code from the other. |

## What is already there (checked on 22 Nov 2026)

1. `backend/src/localModel.ts` (FRG-114): `takeLocalModel(user)` and `releaseLocalModel(user)` for `"translate"` and `"chat"`.
   It only knows about users inside this backend.
2. `backend/src/translateServer.ts`: `startTranslateServer()` and `stopTranslateServer()`.
   It only stops a llama-server that it started itself. A llama-server started by someone else is used, never stopped.
3. `backend/src/comfyui.ts` `queueWorkflow`: refuses new ComfyUI jobs while `translationHoldsGpu()` is true.
4. On exit, the backend kills its own llama-server (`process.on("exit")` in `translateServer.ts`).

## Shared local model rules (v1, 22 Nov 2026)

This section is the same, word for word, in two files:
- Edutok Creator: `docs/tickets/P19_AI_model_selector_tickets.md`
- TeczoForge: `docs/tickets/FRG-121_Shared_local_model_tickets.md`

If a rule must change, change it in both files and tell Jaya.

1. One llama-server on System 1 runs the local Qwen model for every Teczo app.
   Today the users are TeczoForge (Translate, Chat) and the Edutok Creator GPU agent.
2. Shared folder: `C:\ProgramData\Teczo\local-model\`. Env `LOCAL_MODEL_SHARED_DIR` can change it.
   Each app makes the folder if it is missing.
3. Holder files: `holders/<app>.json` with `{ "app", "pid", "since", "heartbeatAt" }` (ISO times).
   1. App names: `teczoforge` and `edutok-agent`.
   2. An app writes its file when it takes the model.
   3. While it holds the model, it updates `heartbeatAt` every 30 seconds.
   4. It deletes its file when it releases the model.
   5. A file with `heartbeatAt` older than 120 seconds is "stale". Any app may delete a stale file.
   6. When an app starts, it deletes its own old holder file (left over from a crash).
4. Server file: `server.json` with `{ "pid", "port", "startedBy", "startedAt" }`.
   1. The app that starts llama-server writes it.
   2. The app that stops llama-server deletes it.
5. Step lock: every "take" and "release" step runs while holding `step.lock`.
   1. Make it with exclusive create (Node `fs.open(path, "wx")`).
   2. If it already exists, wait 500 ms and try again, for up to 30 seconds. Then fail with a clear message.
   3. A `step.lock` older than 60 seconds is stale. Delete it and try again.
   4. Always delete `step.lock` at the end of the step, also after an error.
6. Take (inside the step lock):
   1. Delete stale holder files.
   2. If no live holder file exists: look at ComfyUI's queue (`GET http://127.0.0.1:8188/queue`).
      If a job is running or waiting, answer "busy". Write nothing. The caller tries again later.
   3. If no live holder file exists and ComfyUI is idle: ask ComfyUI to free its memory
      (`POST /free` with `{ "unload_models": true, "free_memory": true }`), then wait 3 seconds.
      If ComfyUI is off, skip this.
   4. Write the app's own holder file.
   5. If llama-server does not answer `GET /health` on the port: start it, write `server.json`,
      and wait until `/health` says ready. Loading can take a few minutes. Give up after 5 minutes.
   6. If llama-server already runs, use it as it is.
7. Release (inside the step lock):
   1. Delete the app's own holder file. Delete stale holder files.
   2. If no live holder file is left: stop llama-server with the pid in `server.json`
      (Windows: `taskkill /PID <pid> /T /F`), then delete `server.json`.
   3. If a live holder file is left, do not stop llama-server.
8. GPU rule: no app sends a job to ComfyUI while any live holder file exists, its own included.
   Each app checks the holders folder right before it sends a job to ComfyUI.
9. Same settings in both apps: the same llama-server program, model file, mmproj file, port (8190),
   context size and flags: `--host 127.0.0.1 --n-gpu-layers all -np 1 --jinja --reasoning off`.
   Each app reads these from its own env. Jaya keeps the two env files the same.
10. Requests use the OpenAI style: `POST http://127.0.0.1:8190/v1/chat/completions`.
    With `-np 1`, llama-server answers one request at a time. Other requests wait in its queue.
11. When an app exits: release the model (rule 7). Never kill llama-server while another app has a live holder file.

## Rules for this ticket

1. No new npm dependency. Use `node:fs` and `node:child_process`.
2. Do not install, start by hand, or change llama.cpp, ComfyUI or their files. Starting and stopping llama-server from the backend code is allowed.
3. Do not rename existing env vars. New settings go in `backend/.env.example` with their defaults.
4. Translate and Chat must work exactly as before when the Edutok agent is not running.
5. All user-facing text in plain, simple English.
6. Writing files in the shared folder (outside the repo) is allowed by this ticket.
7. If something fails 2 times with the same error, stop and report. Do not keep retrying.
8. If this ticket and `CLAUDE.md` disagree, `CLAUDE.md` wins. Say so in the report.

## FRG-121 — Follow the shared local model rules

**Branch:** `feat/FRG-121-shared-local-model`

**In scope**

1. New file `backend/src/sharedLocalModel.ts`: the shared folder, holder files, `server.json`, the step lock,
   stale checks and the heartbeat. App name `teczoforge`.
2. `localModel.ts`:
   1. When the first in-backend user takes the model, do the shared "take" (rule 6). Keep the "busy" answer.
   2. While any in-backend user holds the model, keep the `teczoforge` holder file and its heartbeat.
   3. When the last in-backend user releases, do the shared "release" (rule 7).
      If the Edutok agent still holds the model, do not stop llama-server.
3. `translateServer.ts`:
   1. When it starts llama-server, write `server.json`.
   2. Stopping uses the pid in `server.json`, so it can also stop a llama-server that the Edutok agent started,
      when no live holder is left.
   3. The exit handler: delete our holder file. Kill llama-server only if no other app has a live holder file (rule 11).
4. `comfyui.ts` `queueWorkflow`: also refuse when another app has a live holder file. Text:
   "The GPU is busy with the local AI model (used by the Edutok Creator). Try again in a minute."
5. At backend start: delete our own old holder file (rule 3.6).
6. New setting `LOCAL_MODEL_SHARED_DIR` (default `C:\ProgramData\Teczo\local-model`).
7. A test script `npm run shared-model-test`, using a temp shared folder and no real llama-server:
   1. Take as Forge with no other holder: our holder file is written.
   2. A fake `edutok-agent` holder file exists, Forge releases: llama-server is not stopped.
   3. The fake holder becomes stale (heartbeat 3 minutes old): the next release stops llama-server and deletes `server.json`.
   4. With a live `edutok-agent` holder, `queueWorkflow` is refused with the text above.
   5. Two takes at the same moment: only one runs at a time (step lock).
   It prints each step and PASS or FAIL.

**Out of scope**

1. Any Chat or Translate feature change.
2. Any change to the Edutok Creator.

**Exit criteria**

1. `npm run shared-model-test` passes.
2. `npm run local-model-test` (FRG-114) still passes.
3. Backend and frontend build with no errors.
4. Manual check on System 1, for Jaya, written in the report as numbered steps:
   1. Translate one document with only TeczoForge running: works as before, llama-server stops at the end.
   2. A holder file for `teczoforge` appears in the shared folder while it runs, and is gone after.
5. The branch is pushed and a pull request is open.
