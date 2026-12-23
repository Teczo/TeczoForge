# TeczoForge

A private web app to generate images and videos on our own GPU.
It is similar in idea to Higgsfield: the user picks a preset, types a prompt, and presses Generate.
ComfyUI does the real generation work. This app is a simple, friendly layer on top of it.

- Repo: `Teczo/TeczoForge`
- Tracker: Wroom, project "TeczoForge Studio". Ticket refs look like `FRG-3`.
- Note: the local folder on System 1 may still be named `TeczoAIGenerator`. It is the same project.

## 1. Who uses it and where it runs

- Owner: Jaya (Teczo). Used by Jaya and the Teczo team. Not a public product.
- It runs on "System 1": a Windows PC with an RTX 5090 (32 GB VRAM), 128 GB RAM.
- First it is used on System 1 only. Later the team opens it from other PCs in a browser.
- The DocuNest training platform is a separate project. Do not add training features here.

## 2. How we work (read this first)

1. Build ONLY the ticket you are given. Do not build ahead. Do not add extra features.
2. Tickets are small and come one at a time from Wroom.
   When Wroom is not connected, tickets come from a file in `docs/tickets/`. Treat a ticket there
   exactly like a Wroom ticket (branch name, exit criteria, report).
3. The roadmap in section 9 is for context only. It is not a task list.
4. If a ticket is unclear, or needs a decision that is not in this file, stop and ask.
5. If something fails 2 times with the same error, stop and report. Do not keep retrying.
6. Never change the stack in section 3 without asking.
7. Keep code simple and easy to read. Jaya wants to understand every part of the app.
8. If a ticket and this file disagree, this file wins. Say so in your report.

## 3. Tech stack

| Part | Choice | Notes |
|---|---|---|
| Frontend | Vite + React + TypeScript | In `frontend/`. No Next.js. |
| Backend | Node.js + Express + TypeScript | In `backend/`. Separate from the frontend. |
| Database | MongoDB Atlas (cloud) | Address from env var `MONGODB_URI`. First used in FRG-7. |
| Generation engine | ComfyUI | Portable build in `comfyui/` inside the repo folder, NOT in git. Models in `models/` (or `MODELS_DIR`). See `docs/comfyui-setup.md`. |
| File storage | Local disk | Outputs in `data/outputs/`. |
| Local model engine | llama.cpp llama-server | Used by Translate and Chat. Installed separately on System 1. Not part of this repo. Feature plans: `docs/japanese-translate.md`, `docs/tickets/FRG-114-118_Chat_local_model_tickets.md`. |
| 3D file converter | Blender, with no window | Only makes .fbx from .glb (FRG-136). Installed separately on System 1. Path from `BLENDER_PATH`. |

Rules:
- Frontend and backend stay in separate folders with separate `package.json` files.
- MongoDB Atlas is the only cloud service. No Auth0, no Azure, no Stripe, no other cloud service unless a ticket says so.
- No Docker unless Jaya asks for it.
- Atlas needs internet. Generation must still work if MongoDB cannot be reached. Show a clear warning instead of crashing.
- The Atlas connection string is a secret. It goes in `backend/.env` only. Never commit it. Never print it in logs.

### Allowed dependencies

Wroom tickets say "do not add a dependency". The packages below are part of the
locked stack, so they are allowed when a ticket needs them. Use the smallest set.

- Backend: `express`, `cors`, `dotenv`, `ws`, `mongodb`, `typescript`, `tsx`, `@types/node`, `@types/express`, `@types/cors`, `@types/ws`, `pdfkit`, `@types/pdfkit` (the PDF download of a translation, FRG-95)
- Frontend: `vite`, `react`, `react-dom`, `typescript`, `@vitejs/plugin-react`, `@types/react`, `@types/react-dom`, `tailwindcss`, `@tailwindcss/vite`, `lucide-react`, `@fontsource-variable/inter` (the Inter font, so it works offline), `pdfjs-dist` (reads PDF files on the Translate page, FRG-95)

Anything not on this list: say what and why, then stop and ask.

### Ports and addresses

- Backend: port `4000` (env var `PORT`). Listens on `127.0.0.1` until ticket FRG-15.
- Frontend dev server: port `5180` (fixed, strictPort; AquaTwin uses 5173). It proxies `/api` to the backend.
- ComfyUI: `http://127.0.0.1:8188` (env var `COMFYUI_URL`).
- llama-server: `http://127.0.0.1:8190` (env var `TRANSLATE_PORT`). Only the backend talks to it.
- Every backend route starts with `/api`.

## 4. Folder layout

```
TeczoForge/
  CLAUDE.md
  frontend/          Vite + React app
  backend/           Express API
  presets/           One folder per preset (see section 6)
  data/              Generated outputs. NOT in git.
  docs/              Notes and decisions
  comfyui/           ComfyUI program (ComfyUI_windows_portable). NOT in git.
  models/            ALL model files: ComfyUI subfolders (diffusion_models, vae, ...) and llm/ for translate. NOT in git.
```

`data/`, `comfyui/`, `models/`, `node_modules/`, `.env`, and all model files are in `.gitignore`. Keep it that way.
The models folder can live somewhere else (for example an external drive): set `MODELS_DIR` in `backend/.env`.
`start-teczoforge.bat` writes ComfyUI's `extra_model_paths.yaml` from it at every start.
Each of `backend/` and `frontend/` has a `.env.example` file that lists its env vars with safe default values.

## 5. How the parts talk to each other

```
Browser  --->  Backend (Express)  --->  ComfyUI (127.0.0.1:8188)
                    |
                    +--> MongoDB (jobs, gallery, users)
                    +--> data/outputs (image and video files)
```

1. The browser talks ONLY to our backend. It never talks to ComfyUI.
2. The backend sends a workflow to ComfyUI and watches its progress.
3. When ComfyUI finishes, the backend copies the result to `data/outputs/` and saves a record in MongoDB.
4. ComfyUI's queue runs the jobs. TeczoForge also has a small batch list (`batches.ts`, FRG-75):
   it gives ComfyUI one batch job at a time, so a batch can pause. Single jobs still go straight to ComfyUI.

ComfyUI API. Check these against the installed ComfyUI version (0.39.0) before use:
- `POST /prompt` : start a job. Body is a workflow in "API format".
- `GET /history/{prompt_id}` : result of a finished job.
- `GET /view?filename=...` : download an output file.
- `POST /upload/image` : upload an input image.
- `GET /queue` : jobs waiting and running.
- `GET /system_stats` : simple check that ComfyUI is running.
- `POST /interrupt` : stop the running job.
- `POST /free` : unload models from the GPU. Used only by the translation feature (section 7, rule 10).
- WebSocket `/ws?clientId=...` : live progress messages.

## 6. Presets (the main idea of the app)

A preset hides all technical settings. The user only sees a few simple inputs.

Each preset is one folder:

```
presets/text-to-image-basic/
  workflow.json      ComfyUI workflow, exported in API format
  preset.json        Name, type, and which inputs the user can change
```

`presets/text-to-image-basic/` is the real, working example. Read it before any preset work.

Rules:
- In `preset.json`, `node` and `field` say where a value goes inside `workflow.json`.
- Input kinds: `text`, `seed`, `number`, `image`, `audio` (FRG-84), `model` and `video` (FRG-130).
- Node IDs can contain a colon, for example `57:27`. Treat them as plain text keys.
- Adding a new preset must NOT need code changes. Only a new folder.
- Jaya creates and tests workflows in ComfyUI. Do not invent workflow files or node IDs.
  If a ticket needs a workflow that does not exist, stop and ask for it.
- Never edit a `workflow.json` by hand.

## 7. Safety rules (do not break these)

1. ComfyUI must listen on `127.0.0.1` only. Never expose it to the network or the internet.
   Reason: ComfyUI has no login, and its custom nodes can run code on the PC.
2. Only the backend may call ComfyUI.
3. Do not open the backend to the internet. Remote access is a later ticket (FRG-17), with a login.
4. Never commit secrets, `.env` files, model files, or generated outputs.
5. Do not download AI models. They are very large. Jaya downloads them by hand.
6. Do not install, start, stop, or change ComfyUI or its custom nodes. Jaya starts it by hand.
   If ComfyUI is not running when you need it, stop and ask Jaya to start it.
7. Do not delete anything inside `data/` without asking.
8. Validate every user input in the backend before it goes into a workflow.
   Audio uploads: WAV, MP3 or FLAC only, checked by the first bytes, at most 20 MB and 30 seconds.
9. The backend may start and stop `llama-server.exe` (path from `LLAMA_SERVER_PATH`).
   It must listen on `127.0.0.1` only. Do not install or update llama.cpp. Do not download model files.
10. The backend may call ComfyUI `POST /free` to ask it to unload its models before a translation.
    This is the only way the app may change ComfyUI's state. (This is an exception to rule 6.)
11. Translation documents are private client data. They never go to the Claude API or any
    internet service. Do not write document text into logs.
12. The backend may run `blender.exe` (path from `BLENDER_PATH`) with no window, only with the script in
    `backend/blender/`, no shell and a time limit (FRG-136). Do not install or update Blender.
13. ComfyUI has one add-on: ComfyUI-SkinTokens-NoBlender (rigging, FRG-131). Jaya chose it and installed it.
    Do not add, update or change add-ons. See `docs/comfyui-setup.md`.

## 8. Git rules

Follow these steps for EVERY ticket. This avoids merge conflicts.

1. Before starting: `git checkout main`, then `git pull`.
2. Create a new branch from main. Use the branch name written in the Wroom ticket.
   It looks like `feat/FRG-3-backend-skeleton-with-comfyui-status-check`.
3. Never start a new ticket on an old feature branch.
4. If the working folder has uncommitted changes at the start, stop and report. Do not discard them.
5. Commit in small steps with clear messages. Start each message with the ticket ref, for example `FRG-3: add health route`.
6. When done: push the branch and open a pull request to `main`. Do not merge it yourself.
   If you cannot open a pull request, push the branch and say so in the report.
7. Never commit directly to `main`. Never force-push.
   (Jaya may commit changes to `CLAUDE.md` and `docs/` directly to `main` himself.)

## 9. Roadmap (context only, not a task list)

- Phase 0 (done): ComfyUI installed, first image made, repo pushed.
- Phase 1 (FRG-3 to FRG-6): thin base. One page. Prompt in, image out, shown on screen.
- Phase 2 (FRG-7 to FRG-11): jobs saved in MongoDB, gallery, job progress, preset picker.
- Phase 3 (FRG-12 to FRG-14): image upload, image-to-video preset, video output.
- Phase 4 (FRG-15 to FRG-17): use from other PCs, team login, remote access with Tailscale.
- Later: text-to-video, image editing, upscaling, camera motion presets, consistent characters (LoRA), projects and folders.
- Later: Avatar: recording a voice in the browser, text-to-speech.

## 10. Commands

Fill this in when the ticket that creates each part is done.

- Start everything (Jaya does this): double-click `start-teczoforge.bat` in the repo root.
  It checks the models folder (`MODELS_DIR`), starts ComfyUI minimised from `comfyui\` (skipped if already
  running, no ComfyUI browser tab), waits for it, starts the backend and
  frontend in their own windows, and opens `http://localhost:5180`. Close the windows to stop.
- Start ComfyUI (Jaya does this): see `docs/comfyui-setup.md`
- Backend dev: `cd backend`, then `npm run dev`
- Frontend dev: `cd frontend`, then `npm run dev`
- Frontend check and build: `cd frontend`, then `npm run typecheck` or `npm run build` (the build output goes to `frontend/dist/`, not in git)
- Add a team account, or set a new password: `cd backend`, then `npm run user -- <username>`
  (asks for the password twice). Needs MongoDB. `SESSION_SECRET` in `backend/.env` keeps logins after a restart.
- Make a new `SESSION_SECRET`: `cd backend`, then `npm run secret` (prints 64 hex characters;
  paste it into `backend/.env`). If it is set but shorter than 32 characters, the backend will not start.
- Test the translation engine: `cd backend`, then `npm run translate-test`. It starts llama-server,
  asks the model to say OK, prints the answer, and stops llama-server again. Uses about 22 GB of GPU memory while it runs.
- Test the shared local model (FRG-114): `cd backend`, then `npm run local-model-test`. It takes the
  model as "chat", then as "translate", releases "translate" (llama-server must still run), then
  releases "chat" (llama-server must stop). It prints OK or FAIL for each step. Uses the GPU like
  `translate-test`, and stops if ComfyUI has a job. Do not run it while the backend is translating.
- Test where the model finds the lines on a photo (FRG-103): `cd backend`, then
  `npm run translate-layout-test -- <document id>`. The document must be "done". It writes
  `layout-test.html` (the boxes drawn on the photo) and `layout-test.json` into the document's folder in
  `data/translations`, and prints counts only. Uses the GPU like `translate-test`, and stops if ComfyUI has a job.
  It also prints the call 3 answer to "does the page have a table?" (FRG-111).
- See which pages have a table (FRG-111): `cd backend`, then `npm run translate-table-check`
  (all done documents) or `npm run translate-table-check -- <document id>`. It reads the files only
  (no model, no GPU) and prints yes/no answers, never document text. "not asked" means the document was
  translated before FRG-111: press "Try again" on it first.
- Check that putting a motion on a character still matches the test script (FRG-134): `cd backend`, then
  `npm run retarget-test`. It uses `riglow_00001.glb` and `motion_00001.glb` from ComfyUI's `output\3d\`
  folder and compares joint positions with `docs/pending-presets/video-to-motion/reference.json`. It prints
  OK or FAIL for each joint and frame (each must be within 0.005). No GPU, no ComfyUI, nothing is saved.
- Test "Download FBX" (FRG-136): set `BLENDER_PATH` in `backend/.env` and restart the backend. Open a rigged or
  animated character in the Gallery and press "Download FBX". The file is made once (3 to 10 seconds) and kept in
  `data/fbx/`. Without the app: `blender.exe --background --factory-startup --python-exit-code 1 --python
  backend\blender\glb_to_fbx.py -- <in.glb> <out.fbx>` prints the number of bones, clips and pictures.
  Made and tested with Blender 4.5 LTS. After a Blender update, check that the clips are still in the file.
- Tests: (not set yet)
- Lint: (not set yet)

System 1 is Windows. Write scripts that work in PowerShell. Use `path.join`, not hard-coded slashes.

## 11. Definition of done for a ticket

A ticket is done only when ALL of these are true:
1. The ticket's EXIT CRITERIA are met, and you tested them on System 1
   (or you say clearly which ones you could not test, and why).
2. Every part that exists (backend, frontend) starts with no errors.
3. No unrelated files were changed.
4. Section 10 is updated if commands changed.
5. The branch is pushed and a pull request is open.

## 12. Status report format

End every session with the report the Wroom ticket asks for: DONE, NOT DONE, BLOCKED, NOTICED.
Then add one more part:

- HOW TO TEST: the exact steps Jaya can follow to check the work himself.

Write it in plain English. Short sentences. No jargon.

## 13. Decisions

Decided:
1. App name: TeczoForge.
2. Database: MongoDB Atlas (cloud).
3. Users: Jaya and the Teczo team. So the app needs user accounts (FRG-16).
4. Remote access: Tailscale (FRG-17).
5. First image model: Z-Image-Turbo.
6. Login method: username and password, stored in MongoDB (`users` collection, scrypt hash).
   Accounts are made by Jaya on System 1 with `npm run user`. No sign-up page. (FRG-16)

Still open (ask before assuming):
1. Which video model to use. Jaya decides after the image-to-video test (FRG-13).

## 14. Design reference

The look of the app is the light mode redesign (section 15). `docs/design/elevenlabs-reference.png`
shows the feel it follows: spacing, font, calm look. It is a picture only. Never copy its logo, name,
brand colours or text. `docs/design/teczoforge_redesign.tsx` is the older dark design; it is kept
for history only. `docs/design/ui-inventory.md` lists every page and part of the UI.

- Do not import a design file into the app. Do not copy code or fake data from it.
- New UI uses Tailwind CSS classes and `lucide-react` icons.
- Older pages (Login, Generate, Gallery, Board) use the classes in `frontend/src/styles.css`.
- Tailwind is loaded in `frontend/src/tailwind.css`, which imports only the theme and utilities
  layers. Tailwind's base reset (preflight) is left out on purpose, because it changes the old pages.
- `tailwind.css` also loads `styles.css`, in a layer below Tailwind's utilities (FRG-46), so a
  Tailwind class always wins over a `styles.css` rule. Do not import `styles.css` anywhere else.
- `docs/` is not part of any type check. `frontend/tsconfig.json` includes only `src` and
  `vite.config.ts`, so `tsc` never tries to compile the design file. Keep it that way.

## 15. UI theme rules

1. Light mode is the default. Dark mode is a choice: the toggle is at the bottom of the sidebar.
   The choice is kept in `localStorage` (`teczoforge.theme`). Do not follow the OS dark setting.
   A small script in `frontend/index.html` sets the theme before the page is drawn. Keep it.
2. Colours are written in ONE file: `frontend/src/theme.css`. It has the light values, the dark
   values, and the same names as Tailwind colours.
3. Never write a colour anywhere else: no hex, `rgb()` or `hsl()`, and no Tailwind colour names
   such as `bg-slate-800` or `text-red-400`. Use the theme:
   - Tailwind classes: `bg-page`, `bg-sidebar`, `bg-card`, `bg-hover`, `bg-frame`, `border-line`,
     `text-ink`, `text-ink-2`, `text-ink-3`, `bg-primary text-on-primary`, `text-danger`,
     `bg-success-soft`, `shadow-float`, ...
   - Plain CSS: `var(--card)`, `var(--ink)`, `var(--line)`, ...
   A new colour gets a new variable in `theme.css`, with a light and a dark value.
   Exception: the translation overlay on the Translate page (`docs/translate-overlay.md`) takes the
   paper colour and the ink colour from the photo itself. Those colours come from the picture, not from the theme.
4. Use the shared parts in `frontend/src/ui.tsx` before making a new one: `Button` / `btn()`,
   `Input` / `FIELD`, `Card` / `CARD`, `Modal`, `Tabs`, `Badge`, `Notice`, `EmptyState`,
   `PageHeader`. The sidebar and top bar are in `AppShell.tsx`.
5. Look: Inter font, 14px text, weights 400 and 500 (no heavy bold). Page title 28px. 4px spacing
   steps. Thin 1px borders. Buttons and inputs 36px high with 10px corners; cards 14px corners.
   Primary button: black with white text (white with black text in dark mode). Shadows only on
   floating things (menus, dialogs, the chat box). Icons 16-18px with thin lines.
6. Pictures, video, 3D and sound sit on the light grey frame (`bg-frame` / `var(--frame)`).
7. Check every UI change in both themes.
