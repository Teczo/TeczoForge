import dns from "node:dns";
import { MongoClient } from "mongodb";
import type { CollationOptions, Collection, Db, Filter } from "mongodb";
import { HttpError } from "./httpError.js";
import { IMAGE_ENDINGS, kindOfFile } from "./outputKinds.js";
import type { OutputKind } from "./outputKinds.js";

// The connection string is a secret. Never print it.
const MONGODB_URI = process.env.MONGODB_URI;
const DB_NAME = "teczoforge";

// The Atlas address (mongodb+srv://) needs an SRV DNS lookup. On System 1 the local DNS
// server refuses that lookup from Node ("querySrv ECONNREFUSED"), so ask public DNS instead.
dns.setServers(["8.8.8.8", "1.1.1.1"]);

// How long to wait for MongoDB before giving up. Generation must not wait long for it.
const TIMEOUT_MS = 3000;

// draft: a board card, saved but not run yet (FRG-22). queued: waiting in ComfyUI's queue.
// running: ComfyUI is working on it. done, failed or cancelled: finished.
export type JobStatus = "draft" | "queued" | "running" | "done" | "failed" | "cancelled";

// The two board columns a draft can be in. The user moves drafts between them.
export type DraftColumn = "idea" | "ready";

// One record per job. It is saved when the job starts, and again each time its status changes.
export type Job = {
  id: string; // A UUID. Jobs from before FRG-20 do not have it.
  presetId: string | null;
  inputs: unknown; // The values used, including the random seed. A draft keeps the values as typed.
  status: JobStatus;
  promptId: string | null; // ComfyUI's job id. null until ComfyUI has accepted the job.
  outputFile: string | null; // For example "data/outputs/text-to-image-basic-1791353459669-a1b2c3.png"
  imageUrl: string | null; // The finished file, of any kind (the name is from before FRG-29).
  outputKind?: OutputKind; // image, video, audio or 3d (FRG-29). Older jobs: see withOutputKind.
  error: string | null;
  durationMs: number; // 0 until the job is finished.
  maxGpuTempC?: number; // The highest GPU temperature (°C) seen while it ran (FRG-99). Missing when unknown.
  createdAt: Date;
  createdBy: string | null; // The username of who started the job. Jobs from before FRG-16 do not have it.
  cancelledBy?: string | null; // Only on cancelled jobs: who cancelled it, and when.
  cancelledAt?: Date;
  title?: string; // Only on jobs that started as a board card (FRG-22).
  column?: DraftColumn; // Only used while the job is a draft.
  conversationId?: string; // Only on cards Claude made in a chat (FRG-24).
  inputFiles?: string[]; // Kept start images, for example "data/inputs/teczoforge-1-a1b2c3.png" (FRG-25).
  sourceJobId?: string; // "Send to": the job whose result is this job's start image (FRG-26).
  // A rigged 3D model (FRG-131): how many bones, and whether the finger names were put right.
  rig?: { bones: number; fingersRenamed: boolean };
  // An animated character (FRG-134): the rigged character and the motions, one clip each.
  // Not sourceJobIds: that field means "joined clips".
  animation?: { rigJobId: string; clips: { motionJobId: string; name: string }[] };
  // A motion from a video (FRG-133): its length, frames per second and number of frames.
  motion?: { seconds: number; fps: number; frames: number };
  // Make the voice fit the video (FRG-85): only on jobs of a preset with "audioFit".
  audioOriginal?: string; // The voice the user picked, in data/inputs. job.inputs has this name too.
  audioUsed?: string; // The fitted WAV in data/inputs that ComfyUI got.
  audioCut?: boolean; // true: the voice was longer than the video, so its end is not used.
  // "Extend video" (FRG-54): the clip this one continues from its last frame, and the first clip
  // of the chain. The first clip gets chainRootId = its own id when it is first extended.
  parentJobId?: string;
  chainRootId?: string;
  // "Join all" (FRG-55): the clips joined into this video, in order. Only on joined videos.
  sourceJobIds?: string[];
  // "Make a longer video" (FRG-56): only on the chain job. When it is done, it is the joined video.
  chain?: ChainState;
  // The project this job or card belongs to (FRG-40). Older jobs get "Unsorted" when the backend
  // starts (see moveOldJobsToUnsorted). Empty only if MongoDB was never reached since the start.
  projectId: string;
};

// The saved state of a "Make a longer video" chain (FRG-56). With it, a backend restart carries on.
export type ChainState = {
  totalSeconds: number; // The length the user chose, for example 15.
  clips: number; // How many clips to make.
  prompts: string[]; // One prompt per clip (the same prompt for each, unless the user wrote one per clip).
  clipJobIds: string[]; // The clip jobs started so far, in order.
};

// Which jobs GET /api/jobs returns. See listJobs.
export type JobQuery = {
  limit: number;
  before: Date | null; // Only jobs made before this time (for the next page).
  status: JobStatus | null;
  createdBy: string | null;
  projectId: string | null; // Only jobs in this project (FRG-40).
  motionsOnly?: boolean; // Only motions from a video, for the Animate page (FRG-135).
};

// One team member who can log in. Accounts are made with "npm run user" (see setUser.ts).
export type User = {
  username: string; // Lowercase, unique.
  passwordHash: string; // Never the password itself (see auth.ts).
  createdAt: Date;
  updatedAt: Date;
};

// One message in a chat conversation (FRG-23).
export type ChatMessage = {
  role: "user" | "assistant";
  text: string;
  createdAt: Date;
  username: string; // Who sent it, or who asked for this reply.
  // Only on replies: tokens used for this reply. Input includes cached tokens.
  inputTokens?: number;
  outputTokens?: number;
  stopped?: boolean; // The user pressed Stop. The text is what arrived until then.
  cards?: { id: string; title: string; presetId: string }[]; // Board cards Claude made in this reply (FRG-24).
  images?: { id: string; path: string }[]; // Pictures attached to this message, kept in data/inputs (FRG-25).
  // Only on replies: which model wrote it (FRG-115). Missing means Claude (all replies from before FRG-115).
  model?: "claude" | "local";
  modelLabel?: string; // For example the CLAUDE_MODEL value, or CHAT_LOCAL_LABEL.
  // Only on replies (FRG-117): the answers made by "run again". The first answer stays in the
  // fields above, so old code and old replies keep working.
  versions?: ReplyVersion[];
  // Which answer the chat goes on with. 0 (or missing) is the first answer, 1 is versions[0], and so on.
  chosen?: number;
};

// One answer made by "run again" (FRG-117).
export type ReplyVersion = {
  model: "claude" | "local";
  modelLabel: string;
  text: string;
  inputTokens: number;
  outputTokens: number;
  stopped?: boolean;
  createdAt: Date;
};

// A chat conversation. Only its owner can read it.
export type Conversation = {
  id: string; // A UUID.
  owner: string;
  // The project this conversation belongs to (FRG-42). Cards Claude makes here go into it.
  // Older conversations get "Unsorted" when the backend starts (see moveOldConversationsToUnsorted).
  projectId: string;
  title: string;
  // The model chosen for this chat on the page (FRG-116). Missing means Claude.
  model?: "claude" | "local";
  messages: ChatMessage[];
  createdAt: Date;
  updatedAt: Date;
};

// Tokens used by one chat reply. Kept apart from the conversation, so deleting a
// conversation does not change what was used today (CHAT_DAILY_TOKEN_LIMIT).
export type ChatUsage = {
  username: string;
  conversationId: string;
  // "claude" or "local" (FRG-115). Rows from before FRG-115 have the Claude model name here: they are Claude too.
  model: string;
  modelLabel?: string; // The CLAUDE_MODEL value, or CHAT_LOCAL_LABEL (FRG-115).
  inputTokens: number;
  outputTokens: number;
  createdAt: Date;
};

// A project: a named container for jobs, board cards and chats (FRG-39).
// Everyone on the team can see and use every project. Projects are never deleted, only archived.
export type Project = {
  id: string; // A UUID.
  name: string; // 1 to 60 characters. Unique, not counting capital letters.
  createdBy: string | null; // The username. null for "Unsorted", which the backend makes itself.
  createdAt: Date;
  updatedAt: Date;
  archived: boolean;
  // "game": the project of an imported game (FRG-66). "pack": the project of an imported pack (FRG-78).
  // Older projects have no kind and are normal projects.
  kind?: "game" | "pack";
};

// ---- Games (FRG-66) ----

// An imported game design file. Its project (kind "game") holds the game's jobs and cards.
export type Game = {
  id: string; // A UUID.
  projectId: string;
  code: string; // 3 capital letters. Unique: no two games have the same code.
  name: string;
  dimension: string; // "2D" or "3D"
  pipeline: string; // "URP", "HDRP" or "BuiltIn" (Unity), or "Unreal" (FRG-141)
  style: string;
  palette: string[];
  fileName: string | null;
  designText: string; // The whole .md file, kept for the export.
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
};

// planned: nothing made yet. generating: a job is running. review: made, waiting for approval.
// approved: done. external: not made by TeczoForge (source "external" in the file).
export type GameAssetStatus = "planned" | "generating" | "review" | "approved" | "external";

export const GAME_ASSET_STATUSES: GameAssetStatus[] = ["planned", "generating", "review", "approved", "external"];

// One generation step of an asset: the preset, the jobs made with it, and the one that was approved.
export type GameAssetStep = {
  presetId: string;
  jobIds: string[];
  approvedJobId: string | null;
};

// One asset from the design file. The concept art is an asset too (FRG-68): type "reference",
// id {CODE}_REF_Style_Concept, order -1. It is not in the file; "Make concept art" adds it.
export type GameAsset = {
  id: string; // A UUID.
  gameId: string;
  order: number; // Its place in the file, from 0. The list is shown in this order.
  assetId: string; // The id from the file, for example "SKR_BG_Levels_Sky".
  type: string;
  category: string;
  prompt: string; // As written in the file. The full prompt (with style and palette) is made by gameFile.ts.
  use: string;
  options: { size?: [number, number]; target_height_m?: number; duration_s?: number };
  source: "forge" | "external";
  needs: string[];
  status: GameAssetStatus;
  steps: GameAssetStep[]; // Empty for external assets.
  // The animated character chosen with "Use for this asset" (FRG-137). Only for a model with the need
  // "animation" and a rig step. The export then uses this file, not the result of the last step.
  animatedJobId?: string;
  removed: boolean;
};

// ---- Packs (FRG-78) ----

// An imported pack file (docs/pack-format.md). Its project (kind "pack", same name) holds its jobs and cards.
export type Pack = {
  id: string; // A UUID.
  projectId: string;
  code: string; // 2 to 5 capital letters. Unique: no two packs have the same code.
  name: string;
  engine: string; // "unreal" or "none"
  style: string;
  defaults: { pictures: number; model_presets: string[]; model_seeds: number }; // As in the file (short preset names).
  fileName: string | null;
  packText: string; // The whole pack file.
  sourceDocName: string; // The document Claude made the pack file from (FRG-79). Empty for a pack file imported as it is.
  // How the pack runs (FRG-80): "pictures_first" (someone picks, then starts the 3D models) or
  // "full_auto" (the first finished picture is picked and the next cards start by themselves).
  // Missing until the first run.
  runMode?: "pictures_first" | "full_auto";
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
};

// planned: nothing made yet. pictures: making the pictures. pick_picture: waiting for someone to pick one.
// models: making the 3D models. pick_model: waiting for a pick. done: finished. skip: made outside
// TeczoForge. failed: could not be made.
export type PackItemStatus = "planned" | "pictures" | "pick_picture" | "models" | "pick_model" | "done" | "skip" | "failed";

export const PACK_ITEM_STATUSES: PackItemStatus[] = ["planned", "pictures", "pick_picture", "models", "pick_model", "done", "skip", "failed"];

// One item of a pack, from the file, with what has been made for it so far.
export type PackItem = {
  id: string; // A UUID.
  packId: string;
  order: number; // Its place in the file, from 0.
  itemId: string; // The id from the file, for example "VEG-01".
  name: string;
  group: string;
  kind: "model" | "picture" | "skip";
  prompt: string | null; // The full prompt (with the pack style). null for edits and skips.
  editFrom: string | null; // The itemId of the earlier item whose picked picture is edited.
  editPrompt: string | null;
  size: [number, number] | null; // null for edits and skips.
  pictures: number;
  modelPresetIds: string[]; // Full preset ids, for example "image-to-3d-trellis2". Empty unless kind "model".
  modelSeeds: number;
  realSize: { height_m?: number; length_m?: number; width_m?: number } | null;
  notes: string;
  status: PackItemStatus;
  pictureJobIds: string[];
  pickedPictureJobId: string | null;
  autoPicked: boolean;
  modelJobIds: string[];
  pickedModelJobId: string | null;
  error: string | null;
};

export async function getPacksCollection(): Promise<Collection<Pack>> {
  return (await getDatabase()).collection<Pack>("packs");
}

export async function getPackItemsCollection(): Promise<Collection<PackItem>> {
  return (await getDatabase()).collection<PackItem>("packItems");
}

// ---- Batches (FRG-75) ----

// running: cards start one after the other. paused: no new card starts. done: every card is done
// or failed. ended: stopped for good with "End batch"; cards not run stay on the board.
export type BatchState = "running" | "paused" | "done" | "ended";

// A list of board cards that runs by itself, one card at a time (see batches.ts).
export type Batch = {
  id: string; // A UUID.
  name: string;
  projectId: string | null;
  // Who made it: a game, a pack (FRG-80), a person (null), or the Time test (FRG-76, id: its picture card).
  owner: { type: "game" | "pack" | "time-test" | null; id: string | null };
  state: BatchState;
  cardIds: string[]; // In the order they run.
  currentCardId: string | null; // The card running now (or the one a paused batch still waits for).
  retries: Record<string, number>; // Key: card id. How many times the card failed.
  failedCardIds: string[]; // Failed twice. A failed card never stops the batch.
  doneCardIds: string[];
  note: string | null; // Why it paused, in plain English.
  createdBy: string | null; // Only this user can pause, resume, stop or end it.
  createdAt: Date;
  updatedAt: Date;
  pausedAt: Date | null;
  finishedAt: Date | null;
};

export async function getBatchesCollection(): Promise<Collection<Batch>> {
  return (await getDatabase()).collection<Batch>("batches");
}

// The project that always exists. Made when the backend starts, if it is missing (FRG-39).
export const UNSORTED_PROJECT_NAME = "Unsorted";

// Compare project names without capital letters: "Summer" and "summer" are the same name.
// Used by the unique index on name, and to sort the list by name.
export const PROJECT_NAME_COLLATION: CollationOptions = { locale: "en", strength: 2 };

// The id of "Unsorted", kept once it is known. It never changes: "Unsorted" cannot be renamed.
let unsortedProjectId: string | null = null;

let connecting: Promise<MongoClient> | null = null;

// Connect once and reuse the connection. If it fails, the next call tries again.
async function getDatabase(): Promise<Db> {
  if (!MONGODB_URI) {
    throw new Error("MONGODB_URI is not set in backend/.env");
  }
  if (!connecting) {
    connecting = (async () => {
      const client = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: TIMEOUT_MS });
      try {
        return await client.connect();
      } catch (error) {
        connecting = null;
        await client.close().catch(() => {});
        throw error;
      }
    })();
  }
  const client = await connecting;
  return client.db(DB_NAME);
}

async function getJobsCollection(): Promise<Collection<Job>> {
  return (await getDatabase()).collection<Job>("jobs");
}

// The users collection. Usernames are unique (the index is made once, in checkDatabase).
export async function getUsersCollection(): Promise<Collection<User>> {
  return (await getDatabase()).collection<User>("users");
}

// The chat conversations (FRG-23).
export async function getConversationsCollection(): Promise<Collection<Conversation>> {
  return (await getDatabase()).collection<Conversation>("conversations");
}

// The projects (FRG-39). Names are unique (the index is made once, in checkDatabase).
export async function getProjectsCollection(): Promise<Collection<Project>> {
  return (await getDatabase()).collection<Project>("projects");
}

// The games and their assets (FRG-66). Game codes are unique (the index is made once, in checkDatabase).
export async function getGamesCollection(): Promise<Collection<Game>> {
  return (await getDatabase()).collection<Game>("games");
}

export async function getGameAssetsCollection(): Promise<Collection<GameAsset>> {
  return (await getDatabase()).collection<GameAsset>("gameAssets");
}

export async function getChatUsageCollection(): Promise<Collection<ChatUsage>> {
  return (await getDatabase()).collection<ChatUsage>("chat_usage");
}

// ---- Branch canvas (FRG-122) ----

// A branch canvas: a chat on a big canvas, where each question and answer is one node.
// Only its owner can read it. It belongs to a project, like a chat.
export type BranchCanvas = {
  id: string; // A UUID.
  userId: string; // The username of the owner.
  projectId: string;
  title: string;
  model: "qwen" | "claude"; // The model new nodes use. A new canvas starts with "qwen".
  createdAt: Date;
  updatedAt: Date;
};

// One question and its answer on a branch canvas. The model only sees the path from the
// first node down to this node, never the other branches.
// A media label on a Branch node (FRG-123). `lyrics` only for music ("[instrumental]" when there are none).
export type BranchMedia = { kind: "image" | "music" | "speech"; prompt: string; lyrics?: string };

// An animation of a 3D model (FRG-138). One node runs its jobs one after another (see branchAnimate.ts).
export type AnimationStep = "rig" | "picture" | "video" | "motion" | "animate";
// Who is in the video: a person, or the character itself. The motion step finds a person best.
export type AnimationActor = "person" | "character";
export type BranchAnimation = {
  modelJobId: string; // The 3D model (the parent node's job).
  actor?: AnimationActor; // Missing on the first animations: "character".
  // FRG-139: a motion that was made before. Its job is in `jobs.motion` from the start, and there is no
  // video: picture, videoPresetId and videoPrompt are empty.
  savedMotion?: boolean;
  picture: string; // The start picture of the video: a name in data/inputs. Empty until the person's picture is there.
  videoPresetId: string;
  videoPrompt: string; // The node's prompt, with the text about the camera added.
  jobs: Partial<Record<AnimationStep, string>>; // The job of each step that was started.
  videoOk: boolean; // The user pressed "Use this video".
  error: string | null; // Why the next step could not start. A job that failed has its own error.
};

export type BranchNode = {
  id: string; // A UUID.
  canvasId: string;
  userId: string; // The username of the owner (the same as the canvas).
  parentId: string | null; // null for the first node (the root).
  prompt: string;
  answer: string;
  model: "qwen" | "claude";
  modelLabel: string; // For example CHAT_LOCAL_LABEL, or the CLAUDE_MODEL value.
  suggestions: string[]; // Up to 3 short follow-up questions, made after the answer.
  // FRG-123: the answer holds a prompt for a picture, music or speech. null: it does not.
  // Missing on nodes made before FRG-123: read it as null.
  media?: BranchMedia | null;
  // FRG-124: "media" nodes make a job from a preset. Missing on older nodes: read it as "text".
  // A media node's `prompt` is the generation prompt, its `answer` is empty, and its `status` is
  // the node's own ("done" once the job is sent). The job has its own status.
  // "animation" nodes (FRG-138) have `animation`; their `prompt` is what the character should do.
  kind?: "text" | "media" | "animation";
  animation?: BranchAnimation;
  presetId?: string; // Media nodes only.
  jobId?: string; // Media nodes only: the job in the jobs collection.
  inputs?: Record<string, unknown>; // Media nodes only: the values sent to the preset (names, never file data).
  x: number; // Where the node is on the canvas.
  y: number;
  status: "streaming" | "done" | "error";
  error: string | null; // Plain English, when status is "error" or the answer was cut off.
  note: string | null; // A small note, for example "older nodes were left out" for Qwen.
  inputTokens: number;
  outputTokens: number;
  createdAt: Date;
};

export async function getBranchCanvasesCollection(): Promise<Collection<BranchCanvas>> {
  return (await getDatabase()).collection<BranchCanvas>("branchCanvases");
}

export async function getBranchNodesCollection(): Promise<Collection<BranchNode>> {
  return (await getDatabase()).collection<BranchNode>("branchNodes");
}

// Close the connection (used by the "npm run user" command when it is done).
export async function closeDatabase(): Promise<void> {
  if (connecting) await (await connecting).close();
  connecting = null;
}

// Jobs from before FRG-29 have no outputKind. Work it out from the file ending when reading.
function withOutputKind(job: Job): Job {
  if (job.outputKind || !job.imageUrl) return job;
  const kind = kindOfFile(job.imageUrl);
  return kind ? { ...job, outputKind: kind } : job;
}

// Save a job: add it, or replace the saved copy with the same id. Returns a warning if it could
// not be saved. Never throws, so generation still works when MongoDB is offline.
export async function saveJob(job: Job): Promise<string | undefined> {
  try {
    const jobs = await getJobsCollection();
    await jobs.replaceOne({ id: job.id }, job, { upsert: true });
    return undefined;
  } catch (error) {
    console.warn(`Warning: job not saved. ${safeMessage(error)}`);
    return "This job was not saved to the job history because MongoDB cannot be reached.";
  }
}

// One page of jobs, newest first.
export async function listJobs(query: JobQuery): Promise<Job[]> {
  const filter: Filter<Job> = {};
  if (query.before) filter.createdAt = { $lt: query.before };
  if (query.status) filter.status = query.status;
  if (query.createdBy) filter.createdBy = query.createdBy;
  if (query.projectId) filter.projectId = query.projectId;
  if (query.motionsOnly) filter.motion = { $exists: true };
  try {
    const jobs = await getJobsCollection();
    const found = await jobs.find(filter, { projection: { _id: 0 } }).sort({ createdAt: -1 }).limit(query.limit).toArray();
    return found.map(withOutputKind);
  } catch (error) {
    console.warn(`Warning: could not read jobs. ${safeMessage(error)}`);
    throw new HttpError(503, "The job history is not available because MongoDB cannot be reached.");
  }
}

// One job by its id, or null if there is none.
export async function findJob(id: string): Promise<Job | null> {
  try {
    const jobs = await getJobsCollection();
    const job = await jobs.findOne({ id }, { projection: { _id: 0 } });
    return job && withOutputKind(job);
  } catch (error) {
    console.warn(`Warning: could not read the job. ${safeMessage(error)}`);
    throw new HttpError(503, "This job is not available because MongoDB cannot be reached.");
  }
}

// ---- Board drafts (FRG-22) ----
// Drafts need MongoDB. These functions throw a clear 503 error when it cannot be reached.

const BOARD_OFFLINE_MESSAGE =
  "The board needs MongoDB, which cannot be reached right now. The Generate page still works.";

async function withJobs<T>(work: (jobs: Collection<Job>) => Promise<T>): Promise<T> {
  try {
    return await work(await getJobsCollection());
  } catch (error) {
    console.warn(`Warning: board not available. ${safeMessage(error)}`);
    throw new HttpError(503, BOARD_OFFLINE_MESSAGE);
  }
}

export function insertDraft(draft: Job): Promise<void> {
  return withJobs(async (jobs) => {
    await jobs.insertOne({ ...draft }); // A copy: insertOne adds MongoDB's own _id to what it gets.
  });
}

// Change a draft. Only while it is still a draft. Returns false if there is no such draft.
export function updateDraft(id: string, fields: Partial<Job>): Promise<boolean> {
  return withJobs(async (jobs) => (await jobs.updateOne({ id, status: "draft" }, { $set: fields })).matchedCount > 0);
}

// Delete a draft. A job that has run is never deleted. Returns false if there is no such draft.
export function deleteDraft(id: string): Promise<boolean> {
  return withJobs(async (jobs) => (await jobs.deleteOne({ id, status: "draft" })).deletedCount > 0);
}

// The cards among these ids that are still drafts in the Ready column, oldest first ("Generate all", FRG-68).
export function findReadyDrafts(ids: string[]): Promise<Job[]> {
  return withJobs((jobs) =>
    jobs.find({ id: { $in: ids }, status: "draft", column: "ready" }, { projection: { _id: 0 } }).sort({ createdAt: 1 }).toArray(),
  );
}

// These cards and jobs, in any order (a batch, FRG-75). Ids that are not found are left out.
export function findCards(ids: string[]): Promise<Job[]> {
  return withJobs((jobs) => jobs.find({ id: { $in: ids } }, { projection: { _id: 0 } }).toArray());
}

// Turn a draft into a job, in one step, so it can never run twice.
// Returns the changed job, or null if it is no longer a draft.
export function claimDraft(id: string, fields: Partial<Job>): Promise<Job | null> {
  return withJobs((jobs) =>
    jobs.findOneAndUpdate(
      { id, status: "draft" },
      { $set: fields },
      { returnDocument: "after", projection: { _id: 0 } },
    ),
  );
}

// One job by id, for the board routes (throws the board message when MongoDB is offline).
export function findBoardJob(id: string): Promise<Job | null> {
  return withJobs(async (jobs) => {
    const job = await jobs.findOne({ id }, { projection: { _id: 0 } });
    return job && withOutputKind(job);
  });
}

// The saved cards for the board: all drafts (oldest first), and the newest finished jobs
// that started as a draft (they have a title). With a projectId, only that project's cards (FRG-42).
export function listBoardJobs(doneLimit: number, projectId: string | null): Promise<{ drafts: Job[]; done: Job[] }> {
  const inProject: Filter<Job> = projectId ? { projectId } : {};
  return withJobs(async (jobs) => ({
    drafts: await jobs.find({ status: "draft", ...inProject }, { projection: { _id: 0 } }).sort({ createdAt: 1 }).toArray(),
    done: (
      await jobs
        .find({ status: "done", title: { $exists: true }, ...inProject }, { projection: { _id: 0 } })
        .sort({ createdAt: -1 })
        .limit(doneLimit)
        .toArray()
    ).map(withOutputKind),
  }));
}

// How many jobs each project has, for "Manage projects" (FRG-43). Board cards that have not run
// (drafts) are not counted. Key: project id.
export async function countJobsByProject(): Promise<Map<string, number>> {
  try {
    const jobs = await getJobsCollection();
    const rows = await jobs
      .aggregate<{ _id: string; count: number }>([
        { $match: { status: { $ne: "draft" } } },
        { $group: { _id: "$projectId", count: { $sum: 1 } } },
      ])
      .toArray();
    return new Map(rows.map((row) => [row._id, row.count]));
  } catch (error) {
    console.warn(`Warning: could not count the jobs. ${safeMessage(error)}`);
    throw new HttpError(503, "Projects are not available because MongoDB cannot be reached.");
  }
}

// What a project tile shows (FRG-49). See summarizeProjects.
export type ProjectSummary = {
  jobCount: number; // Jobs, not counting board cards that have not run (same as countJobsByProject).
  chatCount: number; // Conversations, of all users.
  cardCount: number; // Board cards that have not run yet (drafts).
  lastActivity: Date | null; // The newest createdAt of its jobs and cards, or updatedAt of its chats.
  cover: string | null; // The address of the newest finished picture, for example "/api/outputs/....png".
};

// A picture job: outputKind "image", or (older jobs, before FRG-29) a file with a picture ending.
const IMAGE_URL_PATTERN = new RegExp(`\\.(${IMAGE_ENDINGS.join("|")})$`, "i");

// The tile details of every project, in three aggregations (not one query per project). Key: project id.
// A project with nothing in it is not in the map.
export async function summarizeProjects(): Promise<Map<string, ProjectSummary>> {
  try {
    const jobs = await getJobsCollection();
    const conversations = await getConversationsCollection();
    const [jobRows, coverRows, chatRows] = await Promise.all([
      jobs
        .aggregate<{ _id: string; jobCount: number; cardCount: number; last: Date }>([
          {
            $group: {
              _id: "$projectId",
              jobCount: { $sum: { $cond: [{ $eq: ["$status", "draft"] }, 0, 1] } },
              cardCount: { $sum: { $cond: [{ $eq: ["$status", "draft"] }, 1, 0] } },
              last: { $max: "$createdAt" },
            },
          },
        ])
        .toArray(),
      jobs
        .aggregate<{ _id: string; cover: string }>([
          {
            $match: {
              status: "done",
              imageUrl: { $type: "string" },
              $or: [{ outputKind: "image" }, { outputKind: { $exists: false }, imageUrl: IMAGE_URL_PATTERN }],
            },
          },
          { $sort: { createdAt: -1 } },
          { $group: { _id: "$projectId", cover: { $first: "$imageUrl" } } },
        ])
        .toArray(),
      conversations
        .aggregate<{ _id: string; chatCount: number; last: Date }>([
          { $group: { _id: "$projectId", chatCount: { $sum: 1 }, last: { $max: "$updatedAt" } } },
        ])
        .toArray(),
    ]);

    const summaries = new Map<string, ProjectSummary>();
    const get = (id: string) => {
      let summary = summaries.get(id);
      if (!summary) {
        summary = { jobCount: 0, chatCount: 0, cardCount: 0, lastActivity: null, cover: null };
        summaries.set(id, summary);
      }
      return summary;
    };
    const newest = (a: Date | null, b: Date | null) => (a && b ? (a > b ? a : b) : (a ?? b));
    for (const row of jobRows) {
      const summary = get(row._id);
      summary.jobCount = row.jobCount;
      summary.cardCount = row.cardCount;
      summary.lastActivity = newest(summary.lastActivity, row.last ?? null);
    }
    for (const row of coverRows) get(row._id).cover = row.cover;
    for (const row of chatRows) {
      const summary = get(row._id);
      summary.chatCount = row.chatCount;
      summary.lastActivity = newest(summary.lastActivity, row.last ?? null);
    }
    return summaries;
  } catch (error) {
    console.warn(`Warning: could not read the project details. ${safeMessage(error)}`);
    throw new HttpError(503, "Projects are not available because MongoDB cannot be reached.");
  }
}

// The average time of finished jobs, per preset (FRG-67, the time estimate of a game import).
// Only single jobs count: "Make a longer video" chains and joined videos are left out.
// Key: preset id. A preset with no finished jobs is not in the map.
export async function averageDurationsByPreset(): Promise<Map<string, { averageMs: number; jobs: number }>> {
  try {
    const jobs = await getJobsCollection();
    const rows = await jobs
      .aggregate<{ _id: string; averageMs: number; jobs: number }>([
        {
          $match: {
            status: "done",
            presetId: { $type: "string" },
            durationMs: { $gt: 0 },
            chain: { $exists: false },
            sourceJobIds: { $exists: false },
          },
        },
        { $group: { _id: "$presetId", averageMs: { $avg: "$durationMs" }, jobs: { $sum: 1 } } },
      ])
      .toArray();
    return new Map(rows.map((row) => [row._id, { averageMs: Math.round(row.averageMs), jobs: row.jobs }]));
  } catch (error) {
    console.warn(`Warning: could not read the job times. ${safeMessage(error)}`);
    throw new HttpError(503, "Job times are not available because MongoDB cannot be reached.");
  }
}

// The average time of the last `last` finished jobs of each preset (FRG-76, the time estimate in
// estimate.ts). Single jobs only, like averageDurationsByPreset. Key: preset id. A preset with no
// finished jobs is not in the map. Throws a 503 HttpError when MongoDB cannot be reached.
// maxGpuTempC (FRG-99): the highest GPU temperature of those same jobs, null when none has one.
export async function recentAverageDurations(
  presetIds: string[],
  last: number,
): Promise<Map<string, { averageMs: number; jobs: number; maxGpuTempC: number | null }>> {
  try {
    const jobs = await getJobsCollection();
    const rows = await jobs
      .aggregate<{ _id: string; averageMs: number; jobs: number; maxGpuTempC: number | null }>([
        {
          $match: {
            status: "done",
            presetId: { $in: presetIds },
            durationMs: { $gt: 0 },
            chain: { $exists: false },
            sourceJobIds: { $exists: false },
          },
        },
        { $sort: { createdAt: -1 } },
        { $group: { _id: "$presetId", durations: { $push: "$durationMs" }, temps: { $push: { $ifNull: ["$maxGpuTempC", null] } } } },
        { $project: { recent: { $slice: ["$durations", last] }, recentTemps: { $slice: ["$temps", last] } } },
        // $max skips the nulls (jobs from before FRG-99, or with the temperature unknown).
        { $project: { averageMs: { $avg: "$recent" }, jobs: { $size: "$recent" }, maxGpuTempC: { $max: "$recentTemps" } } },
      ])
      .toArray();
    return new Map(rows.map((row) => [row._id, { averageMs: Math.round(row.averageMs), jobs: row.jobs, maxGpuTempC: row.maxGpuTempC ?? null }]));
  } catch (error) {
    console.warn(`Warning: could not read the job times. ${safeMessage(error)}`);
    throw new HttpError(503, "Job times are not available because MongoDB cannot be reached.");
  }
}

// Move one job or card to another project (FRG-43). Only its projectId changes: its files stay
// where they are. Returns the changed job, or null if there is no job with this id.
export async function moveJobToProject(id: string, projectId: string): Promise<Job | null> {
  try {
    const jobs = await getJobsCollection();
    const job = await jobs.findOneAndUpdate({ id }, { $set: { projectId } }, { returnDocument: "after", projection: { _id: 0 } });
    return job && withOutputKind(job);
  } catch (error) {
    console.warn(`Warning: could not move the job. ${safeMessage(error)}`);
    throw new HttpError(503, "This job cannot be moved because MongoDB cannot be reached.");
  }
}

// Give a finished job a name (FRG-133, a motion). Returns the changed job, or null if there is none.
export async function setJobTitle(id: string, title: string): Promise<Job | null> {
  try {
    const jobs = await getJobsCollection();
    const job = await jobs.findOneAndUpdate({ id }, { $set: { title } }, { returnDocument: "after", projection: { _id: 0 } });
    return job && withOutputKind(job);
  } catch (error) {
    console.warn(`Warning: could not rename the job. ${safeMessage(error)}`);
    throw new HttpError(503, "This job cannot be renamed because MongoDB cannot be reached.");
  }
}

// "Extend video" (FRG-54): mark a first clip as the start of its chain (chainRootId = its own id).
// A clip that already has a chainRootId keeps it. Returns false (with a warning in the log) if
// MongoDB cannot be reached. Never throws, so the new clip still starts.
export async function markChainRoot(id: string): Promise<boolean> {
  try {
    const jobs = await getJobsCollection();
    await jobs.updateOne({ id, chainRootId: { $exists: false } }, { $set: { chainRootId: id } });
    return true;
  } catch (error) {
    console.warn(`Warning: could not mark job ${id} as the first clip of its chain. ${safeMessage(error)}`);
    return false;
  }
}

// The finished clips that extend this clip (FRG-55, chain view), newest first.
export async function findExtensions(id: string): Promise<Job[]> {
  try {
    const jobs = await getJobsCollection();
    return await jobs
      .find({ parentJobId: id, status: "done" }, { projection: { _id: 0 } })
      .sort({ createdAt: -1 })
      .toArray();
  } catch (error) {
    console.warn(`Warning: could not read the jobs. ${safeMessage(error)}`);
    throw new HttpError(503, "This is not available because MongoDB cannot be reached.");
  }
}

// The jobs and cards made from this job's result with "Send to" (FRG-26), oldest first.
export async function findUsedIn(id: string): Promise<Job[]> {
  try {
    const jobs = await getJobsCollection();
    return await jobs.find({ sourceJobId: id }, { projection: { _id: 0 } }).sort({ createdAt: 1 }).toArray();
  } catch (error) {
    console.warn(`Warning: could not read the jobs. ${safeMessage(error)}`);
    throw new HttpError(503, "This is not available because MongoDB cannot be reached.");
  }
}

// The finished jobs of a preset with exactly this prompt, oldest first (FRG-138: the person's picture).
export async function findDoneJobs(presetId: string, prompt: string): Promise<Job[]> {
  try {
    const jobs = await getJobsCollection();
    return await jobs.find({ presetId, status: "done", "inputs.prompt": prompt }, { projection: { _id: 0 } }).sort({ createdAt: 1 }).toArray();
  } catch (error) {
    console.warn(`Warning: could not read the jobs. ${safeMessage(error)}`);
    throw new HttpError(503, "This is not available because MongoDB cannot be reached.");
  }
}

// Jobs that were waiting or running. Used once when the backend starts (see recoverJobs in jobs.ts).
// Several jobs by id, in one call (FRG-124: the jobs of a Branch canvas's media nodes).
// Throws when MongoDB cannot be reached: the caller decides what to do.
export async function findJobsByIds(ids: string[]): Promise<Job[]> {
  if (ids.length === 0) return [];
  const jobs = await getJobsCollection();
  return (await jobs.find({ id: { $in: ids } }, { projection: { _id: 0 } }).toArray()).map(withOutputKind);
}

export async function findActiveJobs(): Promise<Job[]> {
  const jobs = await getJobsCollection();
  return await jobs.find({ status: { $in: ["queued", "running"] } }, { projection: { _id: 0 } }).toArray();
}

// Check the connection when the backend starts, and say clearly if it does not work.
// Also makes the indexes: createdAt for the newest-first list, id to find one job, and the others below.
// Returns true if MongoDB works.
export async function checkDatabase(): Promise<boolean> {
  try {
    const jobs = await getJobsCollection();
    await jobs.createIndex({ createdAt: -1 });
    await jobs.createIndex({ id: 1 });
    await jobs.createIndex({ sourceJobId: 1 }); // "Used in" (FRG-26).
    await jobs.createIndex({ projectId: 1, createdAt: -1 }); // One project's jobs, newest first (FRG-40).
    // Chat: my conversations, newest first, and one conversation by id.
    const conversations = await getConversationsCollection();
    await conversations.createIndex({ owner: 1, updatedAt: -1 });
    await conversations.createIndex({ id: 1 });
    await (await getChatUsageCollection()).createIndex({ username: 1, createdAt: -1 });
    // Usernames are unique. Made here once, not on every login (FRG-28).
    await (await getUsersCollection()).createIndex({ username: 1 }, { unique: true });
    // Project names are unique, not counting capital letters (FRG-39).
    const projects = await getProjectsCollection();
    await projects.createIndex({ name: 1 }, { unique: true, collation: PROJECT_NAME_COLLATION });
    await projects.createIndex({ id: 1 });
    // Games (FRG-66): one game by id, game codes are unique, and the assets of one game in file order.
    const games = await getGamesCollection();
    await games.createIndex({ id: 1 });
    await games.createIndex({ code: 1 }, { unique: true });
    await (await getGameAssetsCollection()).createIndex({ gameId: 1, order: 1 });
    await (await getGameAssetsCollection()).createIndex({ "steps.jobIds": 1 }); // The asset of a finished job (FRG-68).
    // Packs (FRG-78): one pack by id, pack codes are unique, and the items of one pack in file order.
    const packs = await getPacksCollection();
    await packs.createIndex({ id: 1 });
    await packs.createIndex({ code: 1 }, { unique: true });
    await (await getPackItemsCollection()).createIndex({ packId: 1, order: 1 });
    // Batches (FRG-75): one batch by id, and the list by state, newest first.
    const batches = await getBatchesCollection();
    await batches.createIndex({ id: 1 });
    await batches.createIndex({ state: 1, createdAt: -1 });
    // Branch canvases (FRG-122): my canvases, newest first, one canvas by id, and the nodes of a canvas.
    const branchCanvases = await getBranchCanvasesCollection();
    await branchCanvases.createIndex({ userId: 1, updatedAt: -1 });
    await branchCanvases.createIndex({ id: 1 });
    const branchNodes = await getBranchNodesCollection();
    await branchNodes.createIndex({ id: 1 });
    await branchNodes.createIndex({ canvasId: 1 });
    await branchNodes.createIndex({ parentId: 1 });
    // An answer that was still streaming when the backend stopped will never finish.
    await branchNodes.updateMany(
      { status: "streaming" },
      { $set: { status: "error", error: "The backend stopped before this answer was done." } },
    );
    await ensureUnsortedProject(projects);
    await moveOldJobsToUnsorted(jobs);
    await moveOldConversationsToUnsorted(conversations);
    console.log("MongoDB: connected");
    return true;
  } catch (error) {
    console.warn(`Warning: MongoDB is not available. Images still work, but jobs are not saved. ${safeMessage(error)}`);
    return false;
  }
}

// Make the "Unsorted" project if it is missing (FRG-39). Runs each time the backend starts.
// It only adds the project when no project has this name, and the unique index above
// stops a second one, so a restart never makes two.
async function ensureUnsortedProject(projects: Collection<Project>): Promise<void> {
  const now = new Date();
  const result = await projects.updateOne(
    { name: UNSORTED_PROJECT_NAME },
    {
      $setOnInsert: {
        id: crypto.randomUUID(),
        name: UNSORTED_PROJECT_NAME,
        createdBy: null,
        createdAt: now,
        updatedAt: now,
        archived: false,
      },
    },
    { upsert: true, collation: PROJECT_NAME_COLLATION },
  );
  if (result.upsertedCount > 0) console.log(`Projects: made the "${UNSORTED_PROJECT_NAME}" project.`);
  await getUnsortedProjectId();
}

// The id of "Unsorted" (FRG-40). Throws if MongoDB cannot be reached and the id is not known yet.
export async function getUnsortedProjectId(): Promise<string> {
  if (unsortedProjectId) return unsortedProjectId;
  const projects = await getProjectsCollection();
  const unsorted = await projects.findOne({ name: UNSORTED_PROJECT_NAME }, { collation: PROJECT_NAME_COLLATION });
  if (!unsorted) throw new Error(`The "${UNSORTED_PROJECT_NAME}" project is missing.`);
  unsortedProjectId = unsorted.id;
  return unsortedProjectId;
}

// The id of "Unsorted" if it is already known, without asking MongoDB. Used when MongoDB is offline.
export function knownUnsortedProjectId(): string | null {
  return unsortedProjectId;
}

// Give "Unsorted" to every job and card that has no project yet (FRG-40). Runs each time the
// backend starts. It only changes jobs without a project, so running it again changes nothing.
async function moveOldJobsToUnsorted(jobs: Collection<Job>): Promise<void> {
  const projectId = await getUnsortedProjectId();
  const result = await jobs.updateMany({ $or: [{ projectId: { $exists: false } }, { projectId: "" }] }, { $set: { projectId } });
  if (result.modifiedCount > 0) {
    console.log(`Projects: moved ${result.modifiedCount} job(s) without a project to "${UNSORTED_PROJECT_NAME}".`);
  }
}

// Give "Unsorted" to every chat conversation that has no project yet (FRG-42). Runs each time the
// backend starts. It only changes conversations without a project, so running it again changes nothing.
async function moveOldConversationsToUnsorted(conversations: Collection<Conversation>): Promise<void> {
  const projectId = await getUnsortedProjectId();
  const result = await conversations.updateMany({ projectId: { $exists: false } }, { $set: { projectId } });
  if (result.modifiedCount > 0) {
    console.log(`Projects: moved ${result.modifiedCount} chat(s) without a project to "${UNSORTED_PROJECT_NAME}".`);
  }
}

// How often to try MongoDB again when it could not be reached at start (FRG-28).
const RETRY_MS = 60_000;

// Check MongoDB when the backend starts. If it cannot be reached, try again every minute until
// it works. onFirstConnect runs once, the first time it works (used to recover unfinished jobs).
export async function connectDatabase(onFirstConnect: () => Promise<void>): Promise<void> {
  if (await checkDatabase()) {
    await onFirstConnect();
    return;
  }
  console.log(`MongoDB: trying again in ${RETRY_MS / 1000} seconds.`);
  setTimeout(() => {
    connectDatabase(onFirstConnect).catch((error) => console.error("Connecting to MongoDB failed:", safeMessage(error)));
  }, RETRY_MS);
}

// An error message that is safe to log: any connection string is hidden.
export function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/mongodb(\+srv)?:\/\/\S+/gi, "[connection string hidden]");
}
