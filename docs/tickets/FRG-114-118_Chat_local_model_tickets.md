# TeczoForge Studio — Chat: pick Claude or the local Qwen model, and run a reply again with the other one (FRG-114 to FRG-120)

Tickets that add a second chat model. Run them in order, one at a time. Each ticket
follows `CLAUDE.md` (git rules, definition of done, report format).

Wroom is not connected right now. This file takes its place. Treat each ticket below exactly like a
Wroom ticket. FRG-114 to FRG-120 follow the last used ticket (FRG-113). If Wroom is used again later,
Jaya adds these tickets there with the same numbers.

## Goal of the whole feature

1. The chat page has a dropdown to pick the model: "Claude" or "Qwen3.8-27B (local)".
2. Qwen runs on System 1, in the llama-server that Translate already uses. No Ollama. No new program.
3. Qwen can make draft board cards, like Claude (FRG-119).
4. Under a finished reply, a button runs the same message again with the other model.
   Both answers are kept. Jaya picks which one the chat goes on with.

Why: the chat can then work without the Claude API, costs nothing per message, and Jaya can compare
the two models on the same question.

## Decisions already made (21 Nov 2026)

| Topic | Decision | Why |
|---|---|---|
| Local runner | The existing llama.cpp `llama-server` (`translateServer.ts`) | The same Qwen3.8-27B model is already set up for Translate. Ollama would need a second 20 GB copy and a second program on the GPU. |
| Model files | The same as Translate: `TRANSLATE_MODEL_PATH` and `TRANSLATE_MMPROJ_PATH` | One model, one set of settings. Do not rename these env vars in these tickets. |
| Board cards | Qwen makes board cards too, but only from FRG-119, the last ticket | Local tool calls are less reliable. Plain chat must work first. FRG-119 can be turned off with `CHAT_LOCAL_CARDS=off`. |
| Rerun | Only the newest reply of a chat can be run again | Fewer special cases. Older replies have later messages that were based on them. |
| Two answers | Stored as versions of ONE reply, not as two replies | Two replies in a row would break the message order the Claude API expects. |
| Daily token limit | Counts Claude only | Local tokens cost nothing. |

## What is already there (checked on 21 Nov 2026)

1. Chat (`backend/src/chat.ts`, FRG-23 to FRG-28). `POST /api/chat/<id>/messages` saves the user
   message, then streams the reply as SSE events: `text`, `card`, `done`, `error`. Stop closes the
   request, and the text so far is saved.
2. The Claude client (`backend/src/claudeClient.ts`). `CLAUDE_MODEL` and `ANTHROPIC_API_KEY` come from `backend/.env`.
3. `ChatMessage` in `backend/src/db.ts` has `role`, `text`, `createdAt`, `username`, `inputTokens`,
   `outputTokens`, `stopped`, `cards`, `images`. `ChatUsage` already has a `model` field.
4. llama-server (`backend/src/translateServer.ts`, FRG-90 and FRG-93):
   1. `startTranslateServer()` starts it and waits until the model is loaded. `stopTranslateServer()` stops it.
   2. It starts with `--jinja`, `--reasoning off`, `-np 1` (one request at a time) and `--ctx-size TRANSLATE_CONTEXT` (default 24576).
   3. It answers on `http://127.0.0.1:TRANSLATE_PORT/v1/chat/completions` (OpenAI style). Pictures go in as `image_url` data URLs. `translateDocuments.ts` already does this.
5. GPU sharing (FRG-93): `translationHoldsGpu()` is true while the model is on the GPU. While it is
   true, `queueWorkflow` in `comfyui.ts` refuses new ComfyUI jobs ("The GPU is busy with a translation").
   The Translate worker (`runWorker` in `translateDocuments.ts`) takes the GPU only when ComfyUI's
   queue is empty, asks ComfyUI to free its memory, then starts llama-server. When it has no more
   documents, it stops llama-server and gives the GPU back.
6. Important: today only the Translate worker uses llama-server, and it stops it when it is done.
   If chat used it too, Translate would stop the model in the middle of a chat reply. FRG-114 fixes this first.

## Privacy note (tell Jaya in the FRG-115 report)

With Qwen, the chat text never goes to the Claude API. But conversations are still saved in MongoDB
Atlas, which is in the cloud. So "local" means "the model runs locally", not "nothing leaves the PC".
Do not change this in these tickets.

## Rules for all tickets

1. No new npm dependency. Use `fetch` for llama-server, like `translateDocuments.ts` does.
2. Do not install, start by hand, or change llama.cpp, ComfyUI or their files (CLAUDE.md section 7).
   Starting and stopping llama-server from the backend code, like Translate does, is allowed.
3. Do not download or move model files. Do not rename existing env vars.
4. Claude chat must work exactly as before when the user picks Claude. Old conversations must still open.
5. A message that has no `model` field is a Claude message (all messages from before these tickets).
6. Translate must work exactly as before.
7. Never send work to ComfyUI while the local model is on the GPU. Never load the local model while ComfyUI has a job.
8. New settings are env vars in `backend/.env`, listed in `backend/.env.example` with their defaults.
9. All user-facing text in plain, simple English.
10. If something fails 2 times with the same error, stop and report. Do not keep retrying.
11. If a ticket and `CLAUDE.md` disagree, `CLAUDE.md` wins. Say so in the report.

## FRG-114 — Share the local model between Translate and Chat

**Branch:** `feat/FRG-114-share-local-model`

**Goal:** Translate and Chat can both use llama-server without stopping it under each other.
No chat changes yet. After this ticket, Translate works exactly as before, but through a shared owner.

**In scope**

1. A new small file `backend/src/localModel.ts`. It owns the GPU for the local model. It keeps a set
   of users: `"translate"` and `"chat"`.
   1. `takeLocalModel(user)`: if the model is not on the GPU yet, do what `runWorker` does today:
      take the GPU, check ComfyUI's queue, ask ComfyUI to free its memory, start llama-server.
      If ComfyUI is busy, answer "busy" and do not wait. Then add `user` to the set.
   2. `releaseLocalModel(user)`: remove `user` from the set. When the set is empty, stop llama-server
      and give the GPU back (`setTranslationHoldsGpu(false)`).
   3. `localModelUsers()`: the users now. For the status routes.
2. Move the "take the GPU" steps out of `runWorker` into `takeLocalModel`. Do not copy them.
   `runWorker` keeps its own waiting loop: when the answer is "busy", it waits and asks again, as today.
3. `runWorker` calls `releaseLocalModel("translate")` at the end, in place of `stopTranslateServer()`.
4. `translationHoldsGpu()` keeps its name, so `comfyui.ts` does not change. Add a short comment that it now means "the local model holds the GPU".
5. A test script `npm run local-model-test`: it takes the model as `"chat"`, takes it as `"translate"`,
   releases `"translate"` (llama-server must still run), releases `"chat"` (llama-server must stop).
   It prints each step.

**Out of scope:** any chat change, any page change.

**Exit criteria**

1. Translate one photo. It works as before. After it, llama-server stops and the GPU memory is free (`nvidia-smi`).
2. While Translate runs, a ComfyUI job is still refused with the same message as before.
3. `npm run local-model-test` shows that llama-server only stops when both users have released it.
4. `tsc --noEmit` passes in backend and frontend. No new dependency.

**Stop and report if:** moving the steps would change how Translate waits for ComfyUI, or a
translation document behaves differently from before.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

## FRG-115 — Chat with the local model (backend)

**Branch:** `feat/FRG-115-chat-local-engine`

**Goal:** `POST /api/chat/<id>/messages` can send the message to Qwen in llama-server, and streams
the reply with the same SSE events as Claude. Tested with `curl`. No page change yet.

**In scope**

1. New env vars in `backend/.env.example`:
   1. `CHAT_LOCAL=on` — `off` hides the local model from chat.
   2. `CHAT_LOCAL_LABEL=Qwen3.8-27B` — the name shown on the page.
   3. `CHAT_LOCAL_IDLE_MINUTES=5` — unload the model after this many minutes with no local chat reply. 0 means unload right after each reply.
   4. `CHAT_LOCAL_MAX_REPLY_TOKENS=4000`.
2. A new file `backend/src/localChatClient.ts`:
   1. It sends the history to `/v1/chat/completions` with `stream: true`, and reads the streamed pieces.
   2. It turns the conversation into the OpenAI style: system prompt, then the messages. Pictures as `image_url` data URLs (reuse `picturesToSend` from `chatImages.ts`). Same `HISTORY_LIMIT` as Claude.
   3. A short local system prompt in `chatPrompt.ts`: the same help text as Claude's prompt, plus "You cannot make board cards. If asked, say the user can switch to Claude for that."
   4. If the history does not fit in `TRANSLATE_CONTEXT`, drop the oldest messages until it fits, and add a note at the end of the reply: "Older messages were left out, because they do not fit in the local model."
   5. Plain-English errors, like `claudeErrorMessage`.
3. In `chat.ts`:
   1. The request body gets `model: "claude" | "local"`. Missing means `"claude"`. Anything else answers 400.
   2. Split the reply code into two engines: the Claude loop as it is today, and the local one. Both send the same SSE events. The local one never sends `card`.
   3. Local engine: `takeLocalModel("chat")` before the request. If the answer is "busy", answer a normal JSON 409 before the stream starts: "The GPU is busy with a generation. Use Claude, or try again when it is done."
   4. If a translation is running (the `"translate"` user holds the model), answer 409: "Qwen is busy with a translation. Use Claude, or try again later." Do not wait in line behind the translation.
   5. While the model loads, send a new SSE event `status` with `{ "text": "Loading Qwen. The first time takes about a minute." }`.
   6. After the reply, start the idle timer. When it ends, `releaseLocalModel("chat")`. A new local message resets the timer.
   7. Stop works: abort the `fetch`, save the text so far, as with Claude.
4. Save the model on each reply: `model: "claude" | "local"` and `modelLabel` (for example the `CLAUDE_MODEL` value, or `CHAT_LOCAL_LABEL`). Save `model` in `ChatUsage` too.
5. The daily token limit (`CHAT_DAILY_TOKEN_LIMIT`) only counts rows where the model is Claude. The local engine does not check the limit.
6. `GET /api/chat/models` answers a list:
   `[{ "id": "claude", "label": "Claude", "ready": true }, { "id": "local", "label": "Qwen3.8-27B", "ready": false, "problem": "..." }]`.
   `ready` uses the existing setup checks (`NOT_SET_UP_MESSAGE`, `checkTranslateSetup()`). It does not start llama-server.
7. `GET /api/chat/status` stays as it is, so the page keeps working until FRG-116.
8. Update `CLAUDE.md` section 3: the "Translation engine" row becomes "Local model engine (llama.cpp llama-server). Used by Translate and Chat."

**Out of scope:** the page (FRG-116), rerun (FRG-117), board cards with Qwen.

**Exit criteria**

1. With `curl`, a message with `"model": "local"` streams a reply from Qwen. The backend log shows no Claude API call.
2. The saved reply has `model: "local"` and `modelLabel`.
3. A message with no `model` works with Claude exactly as before, including cards.
4. With a ComfyUI job running, a local message answers 409 with the GPU message, and nothing is loaded.
5. After `CHAT_LOCAL_IDLE_MINUTES` with no local message, llama-server stops and the GPU memory is free.
6. Stop during a local reply saves the text so far, with `stopped: true`.
7. `tsc --noEmit` passes in backend and frontend. No new dependency.

**Stop and report if:** llama-server cannot take the chat history format, or pictures in chat do not
work with the current `TRANSLATE_IMAGE_*` settings. Do not change those settings, ask Jaya.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST. Include the privacy note above.

## FRG-116 — Model dropdown on the chat page

**Branch:** `feat/FRG-116-chat-model-dropdown`

**Goal:** Jaya picks Claude or Qwen next to the Send button. Each reply shows which model wrote it.

**In scope**

1. On page load, read `GET /api/chat/models`.
2. A small dropdown next to the Send button (`Chat.tsx`): "Claude" and "Qwen3.8-27B (local)" (the label from the backend).
   A model that is not ready is greyed out. Hovering shows its `problem` text.
3. The chosen model goes in the body of `POST /api/chat/<id>/messages`.
4. Each conversation remembers its model:
   1. `Conversation` in `db.ts` gets `model?: "claude" | "local"`. Missing means Claude.
   2. `PATCH /api/chat/conversations/<id>` accepts `model`. Changing it does not change the list order.
   3. A new chat starts with the model of the last chat Jaya used (keep it in `localStorage`, wrapped in try/catch).
5. Under each reply, a small grey label with the model: "Claude" or "Qwen3.8-27B (local)". Old replies with no `model` show "Claude".
6. The new `status` event shows as a grey line in the reply while Qwen loads.
7. A 409 answer (GPU busy, translation running) shows as a normal notice under the box, with the text from the backend.
8. When Qwen is picked, the Attach button keeps working. Pictures go to Qwen.
9. Theme colours only (CLAUDE.md section 15). Keep the dropdown small. It must fit on a narrow window.

**Out of scope:** rerun (FRG-117, FRG-118).

**Exit criteria**

1. Pick Qwen, send a message. The reply streams, and its label says Qwen.
2. Switch to Claude in the same chat, send a message. The reply label says Claude, and Claude sees the earlier Qwen messages.
3. Reload the page. The chat still has the model last chosen for it.
4. With `CHAT_LOCAL=off`, Qwen is greyed out with a clear reason.
5. `npm run typecheck` and `npm run build` pass in `frontend`. No new dependency.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

## FRG-117 — Run the newest reply again with another model (backend)

**Branch:** `feat/FRG-117-chat-rerun`

**Goal:** A route that runs the last user message again with a chosen model, and keeps both answers
as versions of the same reply.

**In scope**

1. `ChatMessage` (replies only) gets:
   1. `versions?: { model, modelLabel, text, inputTokens, outputTokens, stopped?, createdAt }[]` — the answers made by rerun.
   2. `chosen?: number` — which answer the chat goes on with. 0 (or missing) is the first answer, the one in the top-level fields. 1 is `versions[0]`, and so on.
   3. The first answer stays in the top-level fields, so old code and old replies keep working.
2. `POST /api/chat/<id>/rerun`, body `{ "model": "claude" | "local" }`:
   1. Only the newest message of the chat, and only if it is a reply. Else 400: "Only the newest reply can be run again."
   2. Sends the history up to and including the user message before that reply.
   3. Streams with the same SSE events as a normal message, through the same engine code as FRG-115.
   4. Never makes board cards, also with Claude. Tell Claude in a short extra line in the request: "Do not make cards for this answer." Do not send the card tools at all for a rerun.
   5. Saves the new answer in `versions`, and sets `chosen` to it.
   6. Same checks as a normal message: daily limit for Claude, GPU busy for local, Stop.
   7. At most 4 versions per reply. Then 400: "This reply already has 5 answers."
3. `PATCH /api/chat/conversations/<id>/chosen`, body `{ "chosen": 1 }`: changes the chosen answer of the newest reply.
4. The history sent to the model (`historyFor` and the local version) uses the chosen answer of each reply. The card note (`cardsNote`) only goes with answer 0, because only answer 0 can have cards.

**Out of scope:** the page (FRG-118), rerun of older replies.

**Exit criteria**

1. With `curl`: send a message to Claude, then rerun with `"local"`. The reply now has one item in `versions`, and `chosen: 1`.
2. Send a next message. The model gets the Qwen answer as the earlier reply (check in the backend log, a short line with the version used, never the full text).
3. Change `chosen` back to 0. The next message gets the Claude answer.
4. Rerun on an older reply answers 400 with the plain-English message.
5. A rerun with Claude makes no cards.
6. `tsc --noEmit` passes in backend and frontend. No new dependency.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

## FRG-118 — Rerun button and answer tabs on the chat page

**Branch:** `feat/FRG-118-chat-rerun-button`

**Goal:** Jaya presses one button under the newest reply to get the other model's answer, and
switches between the answers with small tabs.

**In scope**

1. Under the newest finished reply: a small button "Run with Qwen" if the shown answer is from Claude, or "Run with Claude" if it is from Qwen. Only when that model is ready.
2. Pressing it streams the new answer in place of the shown one, with the Stop button working as usual.
3. When a reply has more than one answer, show small tabs above its text, for example "Claude" and "Qwen", with a number if a model has two answers ("Qwen 2").
   1. The tab of the chosen answer is marked.
   2. Clicking a tab shows that answer and makes it the chosen one (`PATCH .../chosen`).
   3. Board cards show only under answer 0.
4. Older replies show only their chosen answer, with no button and no tabs.
5. Errors (GPU busy, limit reached) show as the normal notice. The shown answer stays as it was.
6. Theme colours only (CLAUDE.md section 15).

**Out of scope:** anything not listed above.

**Exit criteria**

1. Ask Claude a question. Press "Run with Qwen". The Qwen answer streams in. Tabs "Claude" and "Qwen" appear.
2. Click the "Claude" tab, then send a next message. The answer follows the Claude version.
3. Reload the page. The tabs and the chosen answer are the same as before.
4. Stop during a rerun keeps the text so far as that answer, marked "Stopped."
5. `npm run typecheck` and `npm run build` pass in `frontend`. No new dependency.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

## FRG-119 — Qwen makes board cards

**Branch:** `feat/FRG-119-local-chat-cards`

**Goal:** Qwen can make draft board cards from the chat, with the same tools and the same rules as
Claude (FRG-24). A card is only a draft in Ready. Qwen never starts a generation.

**Check before coding**

1. llama-server already starts with `--jinja`, which it needs for tool calls. Send one test request
   with one card tool to `/v1/chat/completions` (with `stream: true`). Check that the answer has a
   `tool_calls` part with a name and JSON arguments. If it does not, stop and report. Do not update
   or change llama.cpp.
2. Count the size of the full tool list from `buildChatTools()` (one tool per preset). Use the
   `/tokenize` route of llama-server, or `usage.prompt_tokens` of the test request. Put the number in the report.

**In scope**

1. New env var `CHAT_LOCAL_CARDS=on` in `backend/.env.example`. `off` means Qwen chat works as in FRG-115, with no tools.
2. Reuse `buildChatTools()` and `runChatTool()` from `chatTools.ts`. Do not copy the tool code.
   1. A small function turns each tool into the OpenAI style: `{ type: "function", function: { name, description, parameters: input_schema } }`.
   2. A small function turns a Qwen tool call into the object `runChatTool` needs (id, name, input).
3. The local engine in `chat.ts` gets the same round loop as Claude: when Qwen calls a tool, run it,
   send the result back as a `tool` message, and ask again.
   1. Same `MAX_TOOL_CALLS` limit and the same "I stopped here" note.
   2. Arguments that are not valid JSON, or fail the checks in `runChatTool`, go back to Qwen as a tool error, so it can fix them. At most 2 tries per tool call. Then stop and tell the user in plain English: "Qwen could not make this card. Try again, or use Claude."
   3. Send the `card` SSE event for each card, as with Claude. Save `cards` on the reply.
   4. Stop works in the middle of a round, as with Claude.
4. The local system prompt: remove the line "You cannot make board cards" when `CHAT_LOCAL_CARDS=on`. Use the same card help text as Claude's prompt.
5. The tools and the history must fit in `TRANSLATE_CONTEXT`. Drop the oldest messages first (FRG-115). Never drop tools.
   If the tools alone take more than half of `TRANSLATE_CONTEXT`, do not send them. Qwen then chats with no cards,
   and the backend log has one warning with the numbers.
6. Rerun (FRG-117) still never makes cards, with Qwen too.

**Out of scope:** new tools, changes to `preset.json` files, changes to how Claude makes cards.

**Exit criteria**

1. In a Qwen chat, ask for "a picture of a red car at sunset". A draft card shows under the reply and in Ready. Nothing starts in ComfyUI.
2. Attach a picture and ask for a video from it. The card uses that picture as its start image.
3. Ask for 10 cards. Qwen stops at `MAX_TOOL_CALLS` with the same note as Claude.
4. With `CHAT_LOCAL_CARDS=off`, Qwen chat works as in FRG-115.
5. Claude cards work exactly as before.
6. `tsc --noEmit` passes in backend and frontend. No new dependency.

**Stop and report if:** llama-server gives no `tool_calls` (check 1), or Qwen makes wrong cards in more
than 1 of 5 tries with the same simple request. Say what went wrong. Do not tune the prompt for long.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST. Include the tool list size from check 2,
and how many of 5 tries made the right card.

## FRG-120 — Qwen chat gives the GPU back when Jaya presses Generate

**Branch:** `fix/FRG-120-chat-gives-way-to-generation`

**Problem (found 22 Nov 2026):** After a Qwen reply, chat keeps the model on the GPU for
`CHAT_LOCAL_IDLE_MINUTES` (5 minutes). Qwen makes a card, Jaya presses Generate, and the job is
refused with "The GPU is busy with a translation", even though no translation is running.
So a card made by Qwen cannot run for 5 minutes. The message is also wrong.

**Goal:** When a generation job needs the GPU and only an idle Qwen chat holds it, chat lets go of
the model right away. The job then goes to ComfyUI. The messages say the real reason.

**In scope**

1. In `localModel.ts`, a new function, for example `giveWayToGeneration()`:
   1. If the only user is `"chat"` and no local chat reply is running now: release `"chat"` (stop llama-server, give the GPU back), wait until it is done, then answer "free".
   2. If a local chat reply is running now: answer "chat-busy". Do not stop it.
   3. If `"translate"` holds the model: answer "translate-busy".
   4. It runs in the same `inLine` queue as take and release.
2. Chat tells `localModel.ts` when a local reply starts and ends (today this count lives only in `chat.ts`). Cancel the chat idle timer when chat lets go this way.
3. `queueWorkflow` in `comfyui.ts` calls it before it refuses a job. Messages:
   1. "chat-busy": "Qwen is writing a reply. Try again when it is done."
   2. "translate-busy": "The GPU is busy with a translation. Try again in a minute." (as today)
4. `comfyui.ts` must not import `localModel.ts` if that makes a circular import. Use a small hook that `localModel.ts` sets at start, or another simple way. Say which way in the report.
5. The model must be fully stopped before the job is sent. Log one line: "Chat: let go of the local model for a generation job."
6. The next Qwen message loads the model again, with the usual "Loading Qwen" line.

**Out of scope:** changing the idle time, Translate, batches beyond the shared `queueWorkflow` path.

**Exit criteria**

1. Ask Qwen for a card. Within 1 minute, press Generate on the card. The job runs. `nvidia-smi` shows llama-server is gone before ComfyUI loads its model.
2. Press Generate while a Qwen reply is still streaming. The notice says "Qwen is writing a reply...". The reply is not cut off.
3. During a translation, Generate gives the translation message, as before, and the translation is not stopped.
4. After the job, send a Qwen message. The model loads again and answers.
5. `tsc --noEmit` passes in backend and frontend. No new dependency.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

## Later (not tickets yet)

1. Rerun of older replies.
2. Show two answers side by side.
3. A third model, if Jaya adds one.
