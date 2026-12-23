import type Anthropic from "@anthropic-ai/sdk";
import type { Request, Response } from "express";
import type { Collection } from "mongodb";
import { HttpError } from "./httpError.js";
import { findJobsByIds, getBranchCanvasesCollection, getBranchNodesCollection, getChatUsageCollection } from "./db.js";
import type { BranchCanvas, BranchMedia, BranchNode, ChatMessage, ChatUsage, Job, JobStatus } from "./db.js";
import { listPresets, loadPreset } from "./presets.js";
import { findAnyJob, followedJob, newJob, queueJob } from "./jobs.js";
import type { Progress } from "./jobs.js";
import type { OutputKind } from "./outputKinds.js";
import { copyOutputToInputs } from "./upload.js";
import { checkProjectId } from "./projects.js";
import { animationState, STEPS } from "./animationSteps.js";
import type { AnimationInfo } from "./animationSteps.js";
import { CLAUDE_MODEL, claudeClient as client, claudeErrorMessage, fallbackOptions, NOT_SET_UP_MESSAGE, safeLogText } from "./claudeClient.js";
import { LOCAL_IDLE_MINUTES, LOCAL_LABEL, localChatProblem, localErrorMessage, localHistory, streamLocalReply } from "./localChatClient.js";
import type { LocalMessage } from "./localChatClient.js";
import { localModelUsers, releaseLocalModel, takeLocalModel } from "./localModel.js";

// The Branch canvas (FRG-122, ticket: docs/tickets/FRG-122_Branch_canvas_tickets.md).
// A chat on a big canvas: each question and answer is one node. From any node the user can ask a
// follow-up, which makes a child node. The model only sees the path from the first node down to the
// node it answers. It never sees the other branches.
// Two models: "qwen" (the local model in llama-server, the default) and "claude" (the Claude API).
// If Qwen cannot be used, the page gets a clear message. It never switches to Claude by itself.
// Canvases and nodes are saved in MongoDB. Each user can only see their own.
// The prompt and answer text is never written to the log.

type Model = "qwen" | "claude";

const DAILY_LIMIT_TEXT = process.env.CHAT_DAILY_TOKEN_LIMIT ?? "";
const OFFLINE_MESSAGE = "Branch needs MongoDB, which cannot be reached right now. Generating images and videos still works.";
const MAX_PROMPT_LENGTH = 8000;
const DEFAULT_TITLE = "New canvas";
const MAX_TITLE_LENGTH = 80;
const LIST_LIMIT = 100;
// The most nodes on one canvas. Keeps one canvas small enough to load at once.
export const MAX_NODES = 500;
// Positions are kept inside this square, so a broken number can never push a node far away.
const MAX_POSITION = 1_000_000;
// Qwen: the most messages of the path to look at. The path is cut further if it does not fit.
const LOCAL_HISTORY_LIMIT = 400;
// Claude: the longest answer.
const MAX_REPLY_TOKENS = 8000;
// The follow-up call: 3 questions, and maybe a media prompt with lyrics (FRG-123), so it can be longer.
const MAX_FOLLOW_UP_TOKENS = 2500;
const MAX_SUGGESTION_LENGTH = 200;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The app (not the model) makes pictures and music: under an answer with a prompt in it, the user
// gets a "Create image" (music, speech) box. So the model writes the prompt and never says it cannot.
function systemPrompt(withSpeech: boolean): string {
  const kinds = withSpeech ? "pictures, music and speech" : "pictures and music";
  return [
    "You are a helpful assistant inside TeczoForge, a private app of the Teczo team. " +
      "The user explores ideas on a canvas: each question can branch into follow-ups. " +
      "Answer the newest question clearly. Use short paragraphs or lists. Do not repeat earlier answers.",
    `TeczoForge can make ${kinds} on the team's GPU. When the user asks you to make, create, draw or generate one, ` +
      "do not say that you are a text model or that you cannot make it. Write one ready-to-use prompt for it " +
      "(for music: short style tags and the lyrics). Under your answer the user gets a button that makes it from your prompt. " +
      "Never say that it is being made or that it is finished.",
    // FRG-126: a finished picture node has buttons to change it, or to make a video or a 3D model from it.
    "Under a finished picture on the canvas, the user has buttons to change the picture, make a video from it, " +
      "make a 3D model from it, or remove its background. When the user asks for one of these, tell them to use " +
      "that button under the picture. Do not say that it cannot be done.",
    // FRG-138: a finished 3D model has an Animate button.
    "Under a finished 3D model of a person on the canvas, the user has an Animate button to make the model move " +
      "(walk, dance, wave, ...), with a new movement or one that was saved before. When the user asks for a movement, " +
      "tell them to use that button under the 3D model.",
  ].join("\n\n");
}

// The follow-up call (FRG-123): 3 follow-up questions, and a "media" label when the answer holds a
// prompt for a picture, music or speech. Speech is only offered when a speech preset exists.
function followUpRequest(withSpeech: boolean): string {
  const kinds = withSpeech ? "a picture, music or speech" : "a picture or music";
  return [
    "Answer only with one JSON object, no other text, in this shape:",
    '{ "suggestions": ["...", "...", "..."], "media": null }',
    "suggestions: 3 short follow-up questions the user could ask next about this answer.",
    `media: null, unless the user asked to make ${kinds}, or for a prompt or a description to make one, or the answer is clearly one. Then media is:`,
    '- a picture: { "kind": "image", "prompt": "<the picture prompt from the answer>" }',
    '- music: { "kind": "music", "prompt": "<the style as short comma-separated tags>", "lyrics": "<the lyrics from the answer, or [instrumental]>" }',
    ...(withSpeech ? ['- speech: { "kind": "speech", "prompt": "<the exact words to speak>" }'] : []),
    "Take the prompt from the answer. If the answer has more than one, take the first. For anything else, media is null.",
  ].join("\n");
}

// The longest media prompt and lyrics that are kept. Longer text is cut.
const MAX_MEDIA_PROMPT_LENGTH = 2000;
const MAX_MEDIA_LYRICS_LENGTH = 3000;
const NO_LYRICS = "[instrumental]";

// Is there a text-to-speech preset (type "audio" with "speech": true)? Read from the preset folders.
async function speechPresetExists(): Promise<boolean> {
  try {
    return (await listPresets()).some((preset) => preset.speech);
  } catch {
    return false;
  }
}

const QWEN_WRITING_MESSAGE = "Qwen is writing an answer. Try again when it is done.";

const LEFT_OUT_NOTE = "The oldest questions on this path were left out, because they do not fit in the local model.";

// ---- Small helpers, the same as in chat.ts ----

export function sendError(res: Response, error: unknown) {
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  console.error("Branch failed:", safeLogText(error));
  res.status(500).json({ error: "Something went wrong on the server. See the backend log." });
}

// Run work on a MongoDB collection. If MongoDB cannot be reached, throw the clear 503 message.
async function withCollection<T, C>(open: () => Promise<C>, work: (collection: C) => Promise<T>): Promise<T> {
  try {
    return await work(await open());
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.warn(`Warning: branch could not use MongoDB. ${safeLogText(error)}`);
    throw new HttpError(503, OFFLINE_MESSAGE);
  }
}

export const withCanvases = <T>(work: (c: Collection<BranchCanvas>) => Promise<T>) => withCollection(getBranchCanvasesCollection, work);
export const withNodes = <T>(work: (c: Collection<BranchNode>) => Promise<T>) => withCollection(getBranchNodesCollection, work);

export function checkId(value: unknown, what: string): string {
  const id = String(value);
  if (!ID_PATTERN.test(id)) throw new HttpError(400, `This is not a ${what} id.`);
  return id;
}

function checkTitle(title: unknown): string {
  if (typeof title !== "string" || title.trim() === "") throw new HttpError(400, "A title cannot be empty.");
  if (title.trim().length > MAX_TITLE_LENGTH) throw new HttpError(400, `A title can be at most ${MAX_TITLE_LENGTH} characters.`);
  return title.trim();
}

function checkModel(value: unknown): Model {
  if (value === "qwen" || value === "claude") return value;
  throw new HttpError(400, 'model must be "qwen" or "claude".');
}

export function checkPosition(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > MAX_POSITION) {
    throw new HttpError(400, `${name} must be a number between -${MAX_POSITION} and ${MAX_POSITION}.`);
  }
  return Math.round(value);
}

export const CANVAS_NOT_FOUND = () => new HttpError(404, "There is no canvas with this id.");
export const NODE_NOT_FOUND = () => new HttpError(404, "There is no node with this id.");

function labelOf(model: Model): string {
  return model === "qwen" ? LOCAL_LABEL : CLAUDE_MODEL;
}

// Why a model cannot be used now, or null when it can. Does not start llama-server.
function modelProblem(model: Model): string | null {
  if (model === "claude") return client ? null : NOT_SET_UP_MESSAGE;
  return localChatProblem();
}

// ---- The daily Claude token limit (CHAT_DAILY_TOKEN_LIMIT, shared with the chat) ----

function dailyTokenLimit(): number {
  if (DAILY_LIMIT_TEXT === "") return 0;
  const limit = Number(DAILY_LIMIT_TEXT);
  return Number.isInteger(limit) && limit > 0 ? limit : 0; // chat.ts warns about a wrong value at start.
}

// Claude tokens this user used since midnight, in the chat and here. Local model tokens do not count.
async function tokensUsedToday(username: string): Promise<number> {
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  const rows = await withCollection(getChatUsageCollection, (usage: Collection<ChatUsage>) =>
    usage
      .aggregate<{ total: number }>([
        { $match: { username, createdAt: { $gte: midnight }, model: { $ne: "local" } } },
        { $group: { _id: null, total: { $sum: { $add: ["$inputTokens", "$outputTokens"] } } } },
      ])
      .toArray(),
  );
  return rows[0]?.total ?? 0;
}

// ---- Holding the local model (the same idea as the chat) ----

// The local model stays loaded for CHAT_LOCAL_IDLE_MINUTES after the last Qwen answer here, so the next
// question is fast. Then Branch lets go of it, and llama-server stops if Chat and Translate do not use it.
let localAnswers = 0; // Qwen answers running now.
let idleTimer: ReturnType<typeof setTimeout> | null = null;

function localAnswerStarts() {
  localAnswers++;
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function localAnswerEnds() {
  localAnswers--;
  if (localAnswers > 0) return;
  const letGo = () => {
    idleTimer = null;
    if (localAnswers > 0 || !localModelUsers().includes("branch")) return;
    releaseLocalModel("branch").then(
      () => console.log("Branch: let go of the local model (no Qwen question for a while)."),
      (error: unknown) => console.error(`Branch: could not let go of the local model. ${safeLogText(error)}`),
    );
  };
  if (LOCAL_IDLE_MINUTES === 0) letGo();
  else idleTimer = setTimeout(letGo, LOCAL_IDLE_MINUTES * 60_000);
}

// ---- Routes ----

// GET /api/branch/models  The two models, and whether each can be used now. Does not start llama-server.
// Answer: { "default": "qwen", "models": [{ "id": "qwen", "label": "Qwen3.8-27B", "ready": true }, { "id": "claude", ... }] }
export function branchModelsHandler(_req: Request, res: Response) {
  const models = (["qwen", "claude"] as const).map((id) => {
    const problem = modelProblem(id);
    return { id, label: id === "claude" ? CLAUDE_MODEL || "Claude" : LOCAL_LABEL, ready: problem === null, ...(problem ? { problem } : {}) };
  });
  res.json({ default: "qwen", models });
}

// GET /api/branch/canvases?projectId=<id>  My canvases, newest first, without their nodes.
export async function listCanvasesHandler(req: Request, res: Response) {
  try {
    const userId: string = res.locals.username;
    const projectId = typeof req.query.projectId === "string" ? req.query.projectId : null;
    if (projectId !== null && !ID_PATTERN.test(projectId)) throw new HttpError(400, "projectId must be a project id.");
    const canvases = await withCanvases((c) =>
      c
        .find({ userId, ...(projectId ? { projectId } : {}) }, { projection: { _id: 0 } })
        .sort({ updatedAt: -1 })
        .limit(LIST_LIMIT)
        .toArray(),
    );
    res.json({ canvases });
  } catch (error) {
    sendError(res, error);
  }
}

// POST /api/branch/canvases  Body: { "title": "...", "projectId": "..." } (both optional).
// No projectId: "Unsorted". A new canvas uses Qwen. Answer: the new canvas.
export async function createCanvasHandler(req: Request, res: Response) {
  try {
    const title = req.body?.title === undefined ? DEFAULT_TITLE : checkTitle(req.body.title);
    const projectId = await checkProjectId(req.body?.projectId);
    const now = new Date();
    const canvas: BranchCanvas = {
      id: crypto.randomUUID(),
      userId: res.locals.username,
      projectId,
      title,
      model: "qwen",
      createdAt: now,
      updatedAt: now,
    };
    // A copy: insertOne adds MongoDB's own _id to what it gets.
    await withCanvases((c) => c.insertOne({ ...canvas }));
    res.status(201).json(canvas);
  } catch (error) {
    sendError(res, error);
  }
}

// GET /api/branch/canvases/<id>  One of my canvases, with all its nodes (oldest first).
export async function getCanvasHandler(req: Request, res: Response) {
  try {
    const id = checkId(req.params.id, "canvas");
    const userId: string = res.locals.username;
    const canvas = await withCanvases((c) => c.findOne({ id, userId }, { projection: { _id: 0 } }));
    if (!canvas) throw CANVAS_NOT_FOUND(); // Also for someone else's canvas: we do not say it exists.
    const nodes = await withNodes((c) => c.find({ canvasId: id }, { projection: { _id: 0 } }).sort({ createdAt: 1 }).toArray());
    res.json({ ...canvas, nodes: await withJobInfo(nodes) });
  } catch (error) {
    sendError(res, error);
  }
}

// PATCH /api/branch/canvases/<id>  Body: any of { "title": "...", "model": "qwen" | "claude" }
export async function updateCanvasHandler(req: Request, res: Response) {
  try {
    const id = checkId(req.params.id, "canvas");
    const { title, model } = req.body ?? {};
    if (title === undefined && model === undefined) throw new HttpError(400, "Send a title or a model to change.");
    const fields: { title?: string; model?: Model; updatedAt?: Date } = {};
    if (title !== undefined) {
      fields.title = checkTitle(title);
      fields.updatedAt = new Date();
    }
    if (model !== undefined) fields.model = checkModel(model);
    const userId: string = res.locals.username;
    const result = await withCanvases((c) => c.updateOne({ id, userId }, { $set: fields }));
    if (result.matchedCount === 0) throw CANVAS_NOT_FOUND();
    res.json({ id, ...(fields.title ? { title: fields.title } : {}), ...(fields.model ? { model: fields.model } : {}) });
  } catch (error) {
    sendError(res, error);
  }
}

// DELETE /api/branch/canvases/<id>  Delete one of my canvases and all its nodes. The page asks first.
export async function deleteCanvasHandler(req: Request, res: Response) {
  try {
    const id = checkId(req.params.id, "canvas");
    const userId: string = res.locals.username;
    const result = await withCanvases((c) => c.deleteOne({ id, userId }));
    if (result.deletedCount === 0) throw CANVAS_NOT_FOUND();
    await withNodes((c) => c.deleteMany({ canvasId: id, userId }));
    res.json({ deleted: id });
  } catch (error) {
    sendError(res, error);
  }
}

// PATCH /api/branch/nodes/<id>  Body: { "x": 120, "y": 340 }  A new place after a drag.
export async function moveNodeHandler(req: Request, res: Response) {
  try {
    const id = checkId(req.params.id, "node");
    const x = checkPosition(req.body?.x, "x");
    const y = checkPosition(req.body?.y, "y");
    const userId: string = res.locals.username;
    const result = await withNodes((c) => c.updateOne({ id, userId }, { $set: { x, y } }));
    if (result.matchedCount === 0) throw NODE_NOT_FOUND();
    res.json({ id, x, y });
  } catch (error) {
    sendError(res, error);
  }
}

// The path from the first node down to `parentId` (root first). Only this path goes to the model.
function pathTo(parentId: string | null, nodes: BranchNode[]): BranchNode[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const path: BranchNode[] = [];
  let current = parentId ? byId.get(parentId) : undefined;
  while (current && path.length <= nodes.length) {
    path.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return path;
}

// The path as plain messages: each node is a question and its answer, then the new question.
// A media node (FRG-124) is one short pair: what was made and with which preset. The result itself
// (the picture, the sound, ...) is never sent to the model.
function pathMessages(path: BranchNode[], prompt: string): { role: "user" | "assistant"; text: string }[] {
  const messages: { role: "user" | "assistant"; text: string }[] = [];
  for (const node of path) {
    if (node.kind === "media") {
      messages.push({ role: "user", text: `Make it with ${node.modelLabel}: ${node.prompt.trim() || "(no prompt)"}` });
      messages.push({ role: "assistant", text: `(It was made with ${node.modelLabel}.)` });
      continue;
    }
    if (node.kind === "animation") {
      messages.push({ role: "user", text: `Animate the 3D model: ${node.prompt.trim()}` });
      messages.push({ role: "assistant", text: "(An animation of the 3D model was made.)" });
      continue;
    }
    messages.push({ role: "user", text: node.prompt });
    messages.push({ role: "assistant", text: node.answer.trim() || "(No answer.)" });
  }
  messages.push({ role: "user", text: prompt });
  return messages;
}

// Parse the JSON between the first `open` and the last `close` character. undefined when there is none or it is broken.
function parseJsonPart(text: string, open: string, close: string): unknown {
  const start = text.indexOf(open);
  const end = text.lastIndexOf(close);
  if (start < 0 || end <= start) return undefined;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

// Keep up to 3 good follow-up questions from a list.
function cleanSuggestions(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().replace(/\s+/g, " "))
    .filter((item) => item !== "" && item.length <= MAX_SUGGESTION_LENGTH)
    .slice(0, 3);
}

// Check a media label from the model. Anything wrong (unknown kind, empty prompt, ...) gives null.
function cleanMedia(value: unknown, withSpeech: boolean): BranchMedia | null {
  if (typeof value !== "object" || value === null) return null;
  const { kind, prompt, lyrics } = value as { kind?: unknown; prompt?: unknown; lyrics?: unknown };
  if (kind !== "image" && kind !== "music" && !(kind === "speech" && withSpeech)) return null;
  if (typeof prompt !== "string" || prompt.trim() === "") return null;
  const media: BranchMedia = { kind, prompt: prompt.trim().slice(0, MAX_MEDIA_PROMPT_LENGTH) };
  if (kind === "music") {
    const words = typeof lyrics === "string" ? lyrics.trim() : "";
    media.lyrics = words === "" ? NO_LYRICS : words.slice(0, MAX_MEDIA_LYRICS_LENGTH);
  }
  return media;
}

// Read the follow-up answer: { "suggestions": [...], "media": ... }. A plain JSON array (the answer
// before FRG-123) still works: suggestions only. Broken JSON gives no suggestions and media null.
function parseFollowUp(text: string, withSpeech: boolean): { suggestions: string[]; media: BranchMedia | null } {
  const object = parseJsonPart(text, "{", "}");
  if (typeof object === "object" && object !== null && !Array.isArray(object)) {
    const { suggestions, media } = object as { suggestions?: unknown; media?: unknown };
    return { suggestions: cleanSuggestions(suggestions), media: cleanMedia(media, withSpeech) };
  }
  return { suggestions: cleanSuggestions(parseJsonPart(text, "[", "]")), media: null };
}

// What an engine made for one node.
type AnswerParts = {
  answer: string;
  suggestions: string[];
  media: BranchMedia | null;
  inputTokens: number;
  outputTokens: number;
  error: string | null;
  note: string | null;
};

// The page closes the request (a reload, or leaving the page): stop asking the model.
type StopState = { stopped: boolean; current: { abort(): void } | null };

// POST /api/branch/canvases/<id>/nodes  Body: { "parentId": "<node id>" | null, "prompt": "...", "model": "qwen" | "claude", "x": 0, "y": 0 }
// parentId null makes the first node (the root). A canvas has one root.
// Problems found before the answer starts (not set up, limit reached, GPU busy, ...) are a normal JSON error.
// Then the answer streams as SSE events:
//   event: node         data: { "node": <the saved node, status "streaming"> }
//   event: text         data: { "text": "<next piece>" }
//   event: done         data: { "node": <the finished node, with suggestions> }
//   event: error        data: { "error": "<plain English>" }  (the node is saved with status "error")
export async function addNodeHandler(req: Request, res: Response) {
  const userId: string = res.locals.username;
  let streaming = false;
  const startStream = () => {
    if (streaming) return;
    streaming = true;
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.flushHeaders();
  };
  const sendEvent = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  const stop: StopState = { stopped: false, current: null };
  res.on("close", () => {
    if (!res.writableEnded) {
      stop.stopped = true;
      stop.current?.abort();
    }
  });

  let localStarted = false; // localAnswerStarts() was called, so localAnswerEnds() must follow.
  try {
    let node: BranchNode;
    let path: BranchNode[];
    let usedBefore = 0;
    try {
      // ---- Check everything first ----
      const canvasId = checkId(req.params.id, "canvas");
      const model = checkModel(req.body?.model);
      const prompt = req.body?.prompt;
      if (typeof prompt !== "string" || prompt.trim() === "") throw new HttpError(400, "Type a question first.");
      if (prompt.length > MAX_PROMPT_LENGTH) {
        throw new HttpError(400, `A question can be at most ${MAX_PROMPT_LENGTH.toLocaleString("en")} characters.`);
      }
      const parentId = req.body?.parentId === null || req.body?.parentId === undefined ? null : checkId(req.body.parentId, "node");
      const x = checkPosition(req.body?.x, "x");
      const y = checkPosition(req.body?.y, "y");

      const canvas = await withCanvases((c) => c.findOne({ id: canvasId, userId }, { projection: { _id: 0 } }));
      if (!canvas) throw CANVAS_NOT_FOUND();
      const nodes = await withNodes((c) => c.find({ canvasId }, { projection: { _id: 0 } }).toArray());
      if (nodes.length >= MAX_NODES) throw new HttpError(400, `A canvas can have at most ${MAX_NODES} nodes. Start a new canvas.`);
      if (parentId === null && nodes.some((n) => n.parentId === null)) {
        throw new HttpError(400, "This canvas already has a first question. Branch from a node instead.");
      }
      if (parentId !== null) {
        const parent = nodes.find((n) => n.id === parentId);
        if (!parent) throw NODE_NOT_FOUND();
        if (parent.status === "streaming") throw new HttpError(409, "Wait until this answer is done, then branch from it.");
      }
      path = pathTo(parentId, nodes);

      // The model. Qwen never falls back to Claude: the user picks Claude by hand.
      const problem = modelProblem(model);
      if (problem) throw new HttpError(503, problem);
      if (model === "claude") {
        const limit = dailyTokenLimit();
        if (limit > 0) usedBefore = await tokensUsedToday(userId);
        if (limit > 0 && usedBefore >= limit) {
          throw new HttpError(429, `You have used your Claude limit for today (${limit.toLocaleString("en")} tokens). It starts again at midnight. Qwen still works.`);
        }
      } else {
        // Do not wait in line behind a translation: it can take minutes.
        if (localModelUsers().includes("translate")) {
          throw new HttpError(409, "Qwen is busy with a translation. Try again later, or pick Claude.");
        }
        localAnswerStarts();
        localStarted = true;
        const state = await takeLocalModel("branch", () => {
          // ComfyUI is free and the model starts to load: start the stream. The page shows "Thinking...".
          startStream();
        }).catch((error: unknown) => {
          throw new HttpError(503, error instanceof Error ? error.message : String(error));
        });
        if (state === "busy") {
          throw new HttpError(409, "The GPU is busy with a generation. Try again when it is done, or pick Claude.");
        }
      }

      // ---- The model is ready: save the node ----
      node = {
        id: crypto.randomUUID(),
        canvasId,
        userId,
        parentId,
        prompt,
        answer: "",
        model,
        modelLabel: labelOf(model),
        suggestions: [],
        media: null,
        x,
        y,
        status: "streaming",
        error: null,
        note: null,
        inputTokens: 0,
        outputTokens: 0,
        createdAt: new Date(),
      };
      await withNodes((c) => c.insertOne({ ...node }));
      // The canvas remembers the model of its newest node. The first question becomes the title of a new canvas.
      const fields: Partial<BranchCanvas> = { updatedAt: node.createdAt, model };
      if (parentId === null && canvas.title === DEFAULT_TITLE) fields.title = prompt.trim().replace(/\s+/g, " ").slice(0, 60);
      await withCanvases((c) => c.updateOne({ id: canvasId, userId }, { $set: fields }));
    } catch (error) {
      if (streaming) {
        sendEvent("error", { error: error instanceof HttpError ? error.message : "Something went wrong on the server. See the backend log." });
        res.end();
      } else {
        sendError(res, error);
      }
      return;
    }

    // ---- From here on the answer is an SSE stream ----
    startStream();
    sendEvent("node", { node });
    const messages = pathMessages(path, node.prompt);
    // Only counts, never the text: this shows that a node only gets its own path.
    console.log(`Branch: answering with ${node.model}. The context has ${messages.length} messages (a path of ${path.length} nodes).`);

    const withSpeech = await speechPresetExists();
    const parts =
      node.model === "claude"
        ? await claudeAnswer(messages, usedBefore, withSpeech, sendEvent, stop)
        : await localAnswer(messages, withSpeech, sendEvent, stop);
    if (stop.stopped && !parts.error) parts.error = "Stopped: the page was closed before the answer was done.";

    const finished: BranchNode = {
      ...node,
      answer: parts.answer,
      suggestions: parts.suggestions,
      media: parts.media,
      status: parts.error && parts.answer === "" ? "error" : stop.stopped ? "error" : "done",
      error: parts.error,
      note: parts.note,
      inputTokens: parts.inputTokens,
      outputTokens: parts.outputTokens,
    };
    try {
      const { id, canvasId, userId: owner, ...rest } = finished;
      await withNodes((c) => c.updateOne({ id, canvasId, userId: owner }, { $set: rest }));
      if (parts.inputTokens > 0 || parts.outputTokens > 0) {
        await withCollection(getChatUsageCollection, (usage: Collection<ChatUsage>) =>
          usage.insertOne({
            username: userId,
            conversationId: node.canvasId, // A canvas id: the daily limit counts the chat and Branch together.
            model: node.model === "qwen" ? "local" : "claude",
            modelLabel: node.modelLabel,
            inputTokens: parts.inputTokens,
            outputTokens: parts.outputTokens,
            createdAt: new Date(),
          }),
        );
      }
    } catch (error) {
      finished.status = "error";
      finished.error ??= error instanceof HttpError ? error.message : "The answer could not be saved. See the backend log.";
    }
    if (!stop.stopped) {
      if (finished.status === "error") sendEvent("error", { error: finished.error, node: finished });
      else sendEvent("done", { node: finished });
      res.end();
    }
  } finally {
    if (localStarted) localAnswerEnds();
  }
}

// ---- Media nodes (FRG-124) ----

// What the page gets about the job of a media node.
export type NodeJob = { jobId: string; status: JobStatus; progress: Progress | null; outputUrl: string | null; outputKind: OutputKind | null; error: string | null };

// The nodes as the page gets them. Older nodes get kind "text" and media null. Media nodes also get
// `job`: its status, progress, and the finished file. All jobs are read in one database call; a job the
// backend follows now is taken from memory, because that copy is the newest. null: the job is gone.
// Animation nodes (FRG-138) get `animationInfo`: where they are, and the job of each step.
export async function withJobInfo(nodes: BranchNode[]): Promise<(BranchNode & { job?: NodeJob | null; animationInfo?: AnimationInfo })[]> {
  const ids = nodes.flatMap((node) => {
    if (node.kind === "animation") return Object.values(node.animation?.jobs ?? {});
    return node.kind === "media" && node.jobId ? [node.jobId] : [];
  });
  let saved: Job[];
  try {
    saved = await findJobsByIds(ids);
  } catch (error) {
    console.warn(`Warning: branch could not read the jobs. ${safeLogText(error)}`);
    throw new HttpError(503, OFFLINE_MESSAGE);
  }
  const byId = new Map(saved.map((job) => [job.id, job]));
  const infoOf = (id: string): NodeJob | null => {
    const followed = followedJob(id);
    const job = followed?.job ?? byId.get(id);
    if (!job) return null;
    return {
      jobId: id,
      status: job.status,
      progress: followed?.progress ?? null,
      outputUrl: job.status === "done" ? job.imageUrl : null,
      outputKind: job.status === "done" ? (job.outputKind ?? null) : null,
      error: job.error,
    };
  };
  return nodes.map((node) => {
    const base = { ...node, kind: node.kind ?? "text", media: node.media ?? null };
    if (node.kind === "animation" && node.animation) {
      const steps: AnimationInfo["steps"] = {};
      for (const step of STEPS) {
        const id = node.animation.jobs[step];
        if (id) steps[step] = infoOf(id);
      }
      return { ...base, animationInfo: { ...animationState(node.animation, steps), steps } };
    }
    if (base.kind !== "media" || !node.jobId) return base;
    return { ...base, job: infoOf(node.jobId) };
  });
}

// The GPU: Qwen and a ComfyUI job are never on the GPU together. If Branch holds Qwen, let go of it
// and wait until llama-server has stopped. If Chat or Translate holds it, ComfyUI refuses the job
// afterwards with its own message. Also used by animations (branchAnimate.ts).
export async function freeGpuForJob(): Promise<void> {
  if (localAnswers > 0) throw new HttpError(409, QWEN_WRITING_MESSAGE);
  if (!localModelUsers().includes("branch")) return;
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  await releaseLocalModel("branch");
  console.log("Branch: let go of the local model, so a generation can use the GPU.");
}

// POST /api/branch/nodes/<id>/generate  Body: { "presetId": "text-to-image-basic", "inputs": { "prompt": "..." }, "x": 0, "y": 0 }
// Make a job from a node, and save a child node ("media") linked to it. The parent can be any node.
// If the parent is a media node with a finished picture and the preset has a start image, the
// picture becomes the start image (the same way as "Send to"). The job goes into the canvas's project,
// so it also shows in the Gallery. Answer (201): { "node": <the new media node, with job> }
export async function generateHandler(req: Request, res: Response) {
  try {
    const userId: string = res.locals.username;
    const parentId = checkId(req.params.id, "node");
    const x = checkPosition(req.body?.x, "x");
    const y = checkPosition(req.body?.y, "y");
    const inputs: unknown = req.body?.inputs ?? {};
    if (typeof inputs !== "object" || inputs === null || Array.isArray(inputs)) {
      throw new HttpError(400, 'inputs must be an object, for example { "prompt": "a red car" }.');
    }

    const parent = await withNodes((c) => c.findOne({ id: parentId, userId }, { projection: { _id: 0 } }));
    if (!parent) throw NODE_NOT_FOUND(); // Also for someone else's node: we do not say it exists.
    if (parent.status === "streaming") throw new HttpError(409, "Wait until this answer is done, then make something from it.");
    const canvas = await withCanvases((c) => c.findOne({ id: parent.canvasId, userId }, { projection: { _id: 0 } }));
    if (!canvas) throw CANVAS_NOT_FOUND();
    const count = await withNodes((c) => c.countDocuments({ canvasId: canvas.id }));
    if (count >= MAX_NODES) throw new HttpError(400, `A canvas can have at most ${MAX_NODES} nodes. Start a new canvas.`);
    // The folder name is the preset id: preset.json does not always have an "id" (see checkPreset).
    const { preset } = await loadPreset(req.body?.presetId);
    const presetId = req.body.presetId as string; // Checked by loadPreset.
    if (localAnswers > 0) throw new HttpError(409, QWEN_WRITING_MESSAGE);

    // The parent's finished picture becomes the start image.
    const values: Record<string, unknown> = { ...(inputs as Record<string, unknown>) };
    let sourceJobId: string | undefined;
    const imageInput = preset.inputs.find((input) => input.kind === "image");
    if (imageInput && parent.kind === "media" && parent.jobId) {
      const parentJob = await findAnyJob(parent.jobId);
      if (parentJob?.status === "done" && parentJob.outputKind === "image" && parentJob.imageUrl) {
        values[imageInput.key] = (await copyOutputToInputs(parentJob.imageUrl, true)).name;
        sourceJobId = parentJob.id;
      }
    }

    // Checks again if Qwen is writing: an answer may have started meanwhile.
    await freeGpuForJob();

    // The job, the same way as POST /api/jobs.
    const made = await newJob({ presetId, inputs: values, sourceJobId, projectId: canvas.projectId, createdBy: userId });
    const failedStatus = await queueJob(made.live, made.workflow);
    if (failedStatus !== null) throw new HttpError(failedStatus, made.live.job.error ?? "ComfyUI did not accept the job.");

    // The media node. Its prompt is the first text input of the preset (the generation prompt).
    const used = (made.live.job.inputs ?? {}) as Record<string, unknown>;
    const textInput = preset.inputs.find((input) => input.kind === "text");
    const promptValue = textInput ? used[textInput.key] : undefined;
    const node: BranchNode = {
      id: crypto.randomUUID(),
      canvasId: canvas.id,
      userId,
      parentId,
      kind: "media",
      presetId,
      jobId: made.live.job.id,
      inputs: used,
      prompt: typeof promptValue === "string" ? promptValue : "",
      answer: "",
      model: parent.model,
      modelLabel: preset.name, // Shown on the node, and used in the context of questions below it.
      suggestions: [],
      media: null,
      x,
      y,
      status: "done", // The node itself. The job has its own status.
      error: null,
      note: null,
      inputTokens: 0,
      outputTokens: 0,
      createdAt: new Date(),
    };
    await withNodes((c) => c.insertOne({ ...node }));
    await withCanvases((c) => c.updateOne({ id: canvas.id, userId }, { $set: { updatedAt: node.createdAt } }));
    console.log(`Branch: made a media node with the preset ${presetId}.`);
    res.status(201).json({ node: (await withJobInfo([node]))[0] });
  } catch (error) {
    sendError(res, error);
  }
}

// ---- The two engines ----

// Qwen in llama-server. If the path is too long, the oldest nodes are left out (localHistory) and the node gets a note.
async function localAnswer(
  messages: { role: "user" | "assistant"; text: string }[],
  withSpeech: boolean,
  sendEvent: (event: string, data: unknown) => void,
  stop: StopState,
): Promise<AnswerParts> {
  const parts: AnswerParts = { answer: "", suggestions: [], media: null, inputTokens: 0, outputTokens: 0, error: null, note: null };
  const controller = new AbortController();
  stop.current = controller;
  try {
    const asChat: ChatMessage[] = messages.map((m) => ({ role: m.role, text: m.text, createdAt: new Date(0), username: "" }));
    const history = await localHistory(asChat, systemPrompt(withSpeech), (m) => m.text, LOCAL_HISTORY_LIMIT);
    if (history.leftOut) {
      parts.note = LEFT_OUT_NOTE;
      console.log(`Branch: the path did not fit in Qwen. ${history.messages.length - 1} of ${messages.length} messages were sent.`);
    }
    const result = await streamLocalReply(history.messages, controller.signal, (piece) => {
      parts.answer += piece;
      sendEvent("text", { text: piece });
    });
    parts.inputTokens += result.inputTokens;
    parts.outputTokens += result.outputTokens;
    if (result.finish === "length") {
      parts.error = "The answer was too long and was cut off. Ask for a shorter answer.";
      return parts;
    }
    // The follow-up questions and the media label. They never make the node fail.
    if (!stop.stopped && parts.answer.trim() !== "") {
      try {
        const request: LocalMessage[] = [
          ...history.messages,
          { role: "assistant", content: parts.answer },
          { role: "user", content: followUpRequest(withSpeech) },
        ];
        let text = "";
        const more = await streamLocalReply(request, controller.signal, (piece) => {
          text += piece;
        });
        parts.inputTokens += more.inputTokens;
        parts.outputTokens += more.outputTokens;
        ({ suggestions: parts.suggestions, media: parts.media } = parseFollowUp(text, withSpeech));
      } catch (error) {
        if (!stop.stopped) console.warn(`Warning: Qwen could not suggest follow-up questions. ${safeLogText(error)}`);
      }
    }
  } catch (error) {
    if (!stop.stopped) parts.error = localErrorMessage(error);
  }
  return parts;
}

// The Claude API. Plain text messages, no tools.
async function claudeAnswer(
  messages: { role: "user" | "assistant"; text: string }[],
  usedBefore: number,
  withSpeech: boolean,
  sendEvent: (event: string, data: unknown) => void,
  stop: StopState,
): Promise<AnswerParts> {
  const parts: AnswerParts = { answer: "", suggestions: [], media: null, inputTokens: 0, outputTokens: 0, error: null, note: null };
  const api = client!;
  const apiMessages: Anthropic.Beta.BetaMessageParam[] = messages.map((m) => ({ role: m.role, content: m.text }));
  let roundInput = 0;
  let roundOutput = 0;
  try {
    const stream = api.beta.messages.stream({
      model: CLAUDE_MODEL,
      max_tokens: MAX_REPLY_TOKENS,
      system: systemPrompt(withSpeech),
      messages: apiMessages,
      cache_control: { type: "ephemeral" }, // Reuse the earlier part of the path: cheaper and faster.
      ...fallbackOptions(),
    });
    stop.current = stream;
    for await (const event of stream) {
      if (event.type === "message_start") {
        const usage = event.message.usage;
        roundInput = usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
      } else if (event.type === "message_delta") {
        roundOutput = event.usage.output_tokens;
      } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        parts.answer += event.delta.text;
        sendEvent("text", { text: event.delta.text });
      }
    }
    const final = await stream.finalMessage();
    parts.inputTokens += final.usage.input_tokens + (final.usage.cache_creation_input_tokens ?? 0) + (final.usage.cache_read_input_tokens ?? 0);
    parts.outputTokens += final.usage.output_tokens;
    roundInput = 0;
    roundOutput = 0;
    if (final.stop_reason === "refusal") {
      parts.error = "Claude declined to answer this question. Try asking in a different way.";
      return parts;
    }
    if (final.stop_reason === "max_tokens") {
      parts.error = "The answer was too long and was cut off. Ask for a shorter answer.";
      return parts;
    }
  } catch (error) {
    if (stop.stopped) {
      parts.inputTokens += roundInput;
      parts.outputTokens += roundOutput;
    } else {
      parts.error = claudeErrorMessage(error);
    }
    return parts;
  }

  // The follow-up questions and the media label. They never make the node fail. Skipped when the daily limit is reached.
  const limit = dailyTokenLimit();
  if (stop.stopped || parts.answer.trim() === "" || (limit > 0 && usedBefore + parts.inputTokens + parts.outputTokens >= limit)) return parts;
  try {
    const result = await api.beta.messages.create({
      model: CLAUDE_MODEL,
      max_tokens: MAX_FOLLOW_UP_TOKENS,
      system: systemPrompt(withSpeech),
      messages: [...apiMessages, { role: "assistant", content: parts.answer }, { role: "user", content: followUpRequest(withSpeech) }],
      ...fallbackOptions(),
    });
    parts.inputTokens += result.usage.input_tokens + (result.usage.cache_creation_input_tokens ?? 0) + (result.usage.cache_read_input_tokens ?? 0);
    parts.outputTokens += result.usage.output_tokens;
    const text = result.content.map((block) => (block.type === "text" ? block.text : "")).join("");
    ({ suggestions: parts.suggestions, media: parts.media } = parseFollowUp(text, withSpeech));
  } catch (error) {
    console.warn(`Warning: Claude could not suggest follow-up questions. ${safeLogText(error)}`);
  }
  return parts;
}
