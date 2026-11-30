# TeczoForge — Branch canvas (branching AI chat), Qwen default + Claude

Read CLAUDE.md fully before you start. All its rules apply: git rules (section 8),
safety rules (section 7), allowed dependencies (section 3), UI theme rules (section 15),
definition of done (section 11), report format (section 12).

## 0. Ticket number and ticket file

1. Wroom is not connected. Find the highest FRG number used in docs/tickets/ and in git log.
   This ticket is the next number. Below it is called FRG-122.
2. Before writing code, save this whole prompt as
   docs/tickets/FRG-122_Branch_canvas_tickets.md (with the real number).
3. Git: git checkout main, git pull. If there are uncommitted changes, STOP and report.
   Make branch feat/FRG-122-branch-canvas. One branch, one pull request for the whole ticket.
   Commit after each phase below. Start each commit message with FRG-122.

## 1. Goal

A new page "Branch". It is a chat on a big canvas instead of a list.
- Each question + answer is one card (node) on the canvas.
- From any node, the user can ask a follow-up. That makes a child node.
- The user can make many branches from one node, to explore different ideas.
- Lines (bezier curves) join parent and child nodes.
- The model only sees the path from the first node down to the node being answered.
  It never sees other branches.
- Two models: Qwen (local, llama-server) and Claude (API). Qwen is the default.

## 2. Use what already exists. Do not rebuild it.

1. Qwen: backend/src/localChatClient.ts (streamLocalReply, localHistory, localChatProblem, LOCAL_LABEL).
2. Claude: backend/src/claudeClient.ts (claudeClient, CLAUDE_MODEL, fallbackOptions,
   claudeErrorMessage, safeLogText).
3. GPU sharing: backend/src/localModel.ts (takeLocalModel, releaseLocalModel).
   Add a new user "branch" to LocalModelUser. Release it after an idle time, the same way
   chat.ts does with CHAT_LOCAL_IDLE_MINUTES. Do NOT change the cross-app rules in
   docs/tickets/FRG-121_Shared_local_model_tickets.md. If adding "branch" would need a change
   to those rules, STOP and ask.
4. Streaming, login check, daily Claude token limit (CHAT_DAILY_TOKEN_LIMIT), MongoDB access,
   "MongoDB not reachable" warnings: copy the way chat.ts does it. Read chat.ts first.
5. Projects: a canvas belongs to the current project, in the same way a chat does.
6. UI parts: frontend/src/ui.tsx and AppShell.tsx. Icons from lucide-react.

## 3. Scope

IN scope:
1. Backend
   a. MongoDB collections: branchCanvases (id, userId, projectId, title, model, createdAt,
      updatedAt) and branchNodes (id, canvasId, parentId or null, prompt, answer, model
      ("qwen" | "claude"), modelLabel, suggestions (string[]), x, y, status
      ("streaming" | "done" | "error"), error text, token counts, createdAt).
      Add indexes on canvasId and parentId.
   b. Routes, all under /api/branch, all need login, all validate input:
      - GET  /api/branch/models : the two models, which one works now, the reason if one
        does not work (use localChatProblem and the Claude "not set up" message). Default: qwen.
      - GET  /api/branch/canvases?projectId= : list.
      - POST /api/branch/canvases : new canvas.
      - GET  /api/branch/canvases/:id : the canvas with all its nodes.
      - PATCH /api/branch/canvases/:id : rename, or change the default model.
      - DELETE /api/branch/canvases/:id : deletes the canvas and its nodes. The frontend
        must ask "Are you sure?" first.
      - POST /api/branch/canvases/:id/nodes : body { parentId, prompt, model, x, y }.
        Saves the node, builds the context from the path (root -> parent), streams the answer,
        saves the answer.
      - PATCH /api/branch/nodes/:id : save a new x, y after a drag.
   c. Follow-up suggestions: after the answer, ask the same model for 3 short follow-up
      questions as a JSON array. If the JSON is broken, save an empty list. Never fail the node
      because of suggestions.
   d. Qwen context: if the path is too long for Qwen, keep the newest nodes that fit
      (same idea as localHistory). Say so in a small note on the node.
   e. If Qwen cannot be used (CHAT_LOCAL=off, LLAMA_SERVER_PATH empty, GPU busy with ComfyUI):
      do NOT switch to Claude by itself. Return a clear message. The user picks Claude by hand.
   f. Never log prompt or answer text. Never log the API key.

2. Frontend
   a. New page "Branch" in the sidebar, route #/branch, icon GitBranch.
      Add "branch" to the Page type in AppShell.tsx.
   b. Left side: list of canvases in the current project, "New canvas", rename, delete.
   c. Canvas: infinite area, pan (drag the background), zoom (mouse wheel), drag nodes.
      Build it with plain React + SVG. Do NOT add a canvas or graph library.
   d. Node card: the question, the answer (streams in live), the model label (for example
      "Qwen3.8-27B" or the Claude model), 3 suggestion chips, a "Branch" button.
      Clicking a chip or "Branch" opens a small input under that node and makes a child node.
      New children are placed below the parent, side by side, so they do not overlap.
   e. Model dropdown at the top of the canvas. Qwen is selected first for a new canvas.
      The canvas remembers its model. Each new node uses the dropdown model.
   f. While Qwen loads, show "Loading Qwen..." like the Chat page does.
   g. Mini-map in a corner, and a "Fit to view" button.
   h. First empty canvas: one input in the middle to ask the first question (the root node).
   i. Follow the theme rules: colours only from theme.css, check light AND dark mode.

OUT of scope (do not build):
- Deleting or editing single nodes, voice, images, file upload, card/board tools,
  sharing, exporting, mobile layout work, any change to the Chat page or Translate page.
- No new dependency. If you think you need one, STOP and ask.
- No change to ComfyUI, llama.cpp, model files, or .env files (only .env.example).

## 4. Phases (commit after each)

1. Backend: collections, routes, Qwen + Claude streaming, suggestions.
   Test with curl or a small script: make a canvas, add a root node, add 2 children
   to the root, add a grandchild. Check the grandchild only got its own path as context
   (log the number of messages in the context, not the text).
2. Frontend: page, canvas list, canvas with pan/zoom/drag, nodes, lines, streaming.
3. Frontend: suggestion chips, model dropdown, mini-map, fit to view, saved positions.
4. Clean up: npm run typecheck and npm run build in frontend, backend starts with no errors,
   update CLAUDE.md section 10 only if a command changed, update .env.example only if you
   added a variable (prefer no new variable).

## 5. Testing rules

1. Test Qwen only if ComfyUI has no running job. Qwen uses about 22 GB of GPU memory.
2. If llama-server or Qwen is not set up on this PC, test with Claude, and write down that
   Qwen was not tested and why.
3. If ANTHROPIC_API_KEY is empty, test with Qwen only, and write down that Claude was not tested.
4. Do not ask me for anything during development. Collect every manual step for the end.

## 6. Exit criteria (all must be true)

1. A new canvas uses Qwen by default.
2. I can ask a first question, then make 2+ branches from one node, and branches of branches.
3. A node's answer only uses its own path. Other branches are not in its context.
4. I can switch to Claude in the dropdown, and new nodes use Claude. Each node shows its model.
5. Lines join parent and child. Pan, zoom, drag, mini-map and fit to view work.
6. Node positions and the whole tree are still there after a page reload and a backend restart.
7. If Qwen cannot run, the page shows a clear message and does not crash.
8. Light and dark mode both look right.
9. Typecheck and build pass. Backend and frontend start with no errors.
10. Branch pushed, pull request open to main. Do not merge it.

## 7. Stop rules

1. If the same error happens 2 times, STOP and report. Do not keep retrying.
2. If this prompt and CLAUDE.md disagree, CLAUDE.md wins. Say so in the report.
3. If something needs a decision not written here, pick the simplest option that fits
   CLAUDE.md, write it in the report under NOTICED, and keep going. STOP only if the
   choice would break a rule in CLAUDE.md or change the stack.

## 8. Final report (plain English, short sentences, no jargon)

- DONE: what works now.
- NOT DONE: what is missing.
- BLOCKED: what stopped you.
- NOTICED: anything odd, and any choice you made by yourself.
- MANUAL SETUP NEEDED: only the steps I must do by hand (for example an .env value).
  Write "None" if there are none.
- HOW TO TEST: exact click-by-click steps for me to check it on System 1.
