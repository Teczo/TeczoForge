import { access } from "node:fs/promises";
import path from "node:path";
import type { Request, Response } from "express";
import { startAnimate } from "./animate.js";
import { STEPS } from "./animationSteps.js";
import {
  CANVAS_NOT_FOUND,
  checkId,
  checkPosition,
  freeGpuForJob,
  MAX_NODES,
  NODE_NOT_FOUND,
  sendError,
  withCanvases,
  withJobInfo,
  withNodes,
} from "./branch.js";
import { safeLogText } from "./claudeClient.js";
import { findUsedIn } from "./db.js";
import type { AnimationStep, BranchAnimation, BranchNode, Job } from "./db.js";
import { HttpError } from "./httpError.js";
import { findAnyJob, nameMotion, newJob, onJobDone, OUTPUTS_DIR, queueJob } from "./jobs.js";
import { listPresets, loadPreset } from "./presets.js";
import type { Preset } from "./presets.js";

// Animate a 3D model on the Branch canvas (FRG-138, ticket: docs/tickets/FRG-138_Branch_animate_ticket.md).
// One node ("animation") runs four normal jobs, one after another:
//   rig     add a skeleton to the 3D model (an older rig of the same model is used again)
//   video   the picture the model was made from, and what the character should do
//           -> STOP: the user looks at the video, and presses "Use this video" or "Try again"
//   motion  get the motion from the video
//   animate put the motion on the rigged model (animate.ts)
// The backend starts the next step when a job is done, so the page can be closed.
// The user's text is never written to the log.

const MAX_TEXT_LENGTH = 500;
// A good motion needs the whole body and a still camera (the same text as in FRG-135).
const PROMPT_ENDING = "The whole body stays in view. Static camera, the camera does not move.";
const MAX_CLIP_NAME = 40; // The same limit as in animate.ts.

// ---- Small helpers ----

const fileNameOf = (job: Job) => (job.imageUrl ?? "").replace(/^\/api\/outputs\//, "");

// A finished job, or a clear message.
async function doneJob(id: string | undefined, what: string): Promise<Job> {
  const job = id ? await findAnyJob(id) : null;
  if (!job || job.status !== "done" || !job.imageUrl) throw new HttpError(409, `${what} is not there any more.`);
  return job;
}

// The preset of a type ("rig" or "motion"), read from the preset folders.
async function presetOfType(type: "rig" | "motion"): Promise<{ id: string; preset: Preset }> {
  const found = (await listPresets()).find((preset) => preset.type === type);
  if (!found) throw new HttpError(400, `There is no preset to ${type === "rig" ? "rig a character" : "get motion from a video"}.`);
  return { id: found.id, preset: (await loadPreset(found.id)).preset };
}

const inputKey = (preset: Preset, kind: string) => preset.inputs.find((input) => input.kind === kind)?.key;

// A video preset that needs only a start picture and a text.
async function checkVideoPreset(presetId: unknown): Promise<string> {
  const { preset } = await loadPreset(presetId);
  const fits = preset.type === "video" && inputKey(preset, "image") && inputKey(preset, "text");
  if (!fits || preset.inputs.some((input) => ["audio", "model", "video"].includes(input.kind))) {
    throw new HttpError(400, "Choose a preset that makes a video from a picture and a text.");
  }
  return presetId as string; // Checked by loadPreset.
}

// A clip name from the user's text: only letters, digits and _. "Walk slowly" becomes "Walk_slowly".
function clipName(text: string): string {
  const name = text.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_/, "").slice(0, MAX_CLIP_NAME).replace(/_$/, "");
  return name || "Motion";
}

// ---- Starting one step ----

// Start a preset job, the same way as POST /api/branch/nodes/<id>/generate. Returns the job id.
async function startJob(node: BranchNode, presetId: string, inputs: Record<string, unknown>, sourceJobId: string | undefined): Promise<string> {
  const canvas = await withCanvases((c) => c.findOne({ id: node.canvasId, userId: node.userId }));
  if (!canvas) throw CANVAS_NOT_FOUND();
  await freeGpuForJob();
  const { live, workflow } = await newJob({ presetId, inputs, sourceJobId, projectId: canvas.projectId, createdBy: node.userId });
  const failed = await queueJob(live, workflow);
  if (failed !== null) throw new HttpError(failed, live.job.error ?? "ComfyUI did not accept the job.");
  return live.job.id;
}

// The newest finished rig of this 3D model whose file is still there, or null.
async function olderRig(modelJobId: string): Promise<string | null> {
  const rigs = (await findUsedIn(modelJobId)).filter((job) => job.rig && job.status === "done").reverse();
  for (const rig of rigs) {
    const there = await access(path.join(OUTPUTS_DIR, fileNameOf(rig))).then(() => true, () => false);
    if (there) return rig.id;
  }
  return null;
}

// Start a step and return its job id. Throws an HttpError with a message for the user.
async function startStep(node: BranchNode, animation: BranchAnimation, step: AnimationStep): Promise<string> {
  if (step === "rig") {
    const older = await olderRig(animation.modelJobId);
    if (older) return older;
    const model = await doneJob(animation.modelJobId, "The 3D model");
    const { id, preset } = await presetOfType("rig");
    return await startJob(node, id, { [inputKey(preset, "model") ?? "model"]: fileNameOf(model) }, model.id);
  }
  if (step === "video") {
    const { preset } = await loadPreset(animation.videoPresetId);
    const model = await findAnyJob(animation.modelJobId);
    // No seed: every video gets a new random one.
    const inputs = { [inputKey(preset, "image")!]: animation.picture, [inputKey(preset, "text")!]: animation.videoPrompt };
    return await startJob(node, animation.videoPresetId, inputs, model?.sourceJobId);
  }
  if (step === "motion") {
    const video = await doneJob(animation.jobs.video, "The video");
    const { id, preset } = await presetOfType("motion");
    return await startJob(node, id, { [inputKey(preset, "video") ?? "video"]: fileNameOf(video) }, video.id);
  }
  const motion = await doneJob(animation.jobs.motion, "The motion");
  // Name the motion after the text, so it can be found and used again. Not worth failing for.
  if (!motion.title) {
    await nameMotion(motion.id, node.prompt.trim().replace(/\s+/g, " ")).catch((error) =>
      console.warn(`Warning: Branch could not name a motion. ${safeLogText(error)}`),
    );
  }
  const clips = [{ motionJobId: motion.id, name: clipName(node.prompt) }];
  return (await startAnimate({ rigJobId: animation.jobs.rig, clips }, node.userId)).job.id;
}

// ---- Going from step to step ----

// Changes to animation nodes are made one at a time, so a step is never started twice.
let turn: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = turn.then(work);
  turn = result.catch(() => {});
  return result;
}

const messageOf = (error: unknown) => {
  if (error instanceof HttpError) return error.message;
  console.error("Branch: an animation step could not start:", safeLogText(error));
  return "This step could not start. See the backend log.";
};

// Start the next step of a node, if it is time for it. It looks again after each start: a step can be
// done at once (an older rig is used again, or ComfyUI still has the result).
async function carryOn(nodeId: string): Promise<void> {
  for (let i = 0; i <= STEPS.length; i++) {
    const node = await withNodes((c) => c.findOne({ id: nodeId }, { projection: { _id: 0 } }));
    if (!node?.animation) return; // The canvas was deleted.
    const { state, step } = (await withJobInfo([node]))[0].animationInfo!;
    if (state !== "running" || node.animation.jobs[step]) return; // Finished, failed, waiting for the user, or busy.
    try {
      const jobId = await startStep(node, node.animation, step);
      await withNodes((c) => c.updateOne({ id: nodeId }, { $set: { [`animation.jobs.${step}`]: jobId } }));
      console.log(`Branch: animation step "${step}" of node ${nodeId}.`);
    } catch (error) {
      await withNodes((c) => c.updateOne({ id: nodeId }, { $set: { "animation.error": messageOf(error) } }));
      return;
    }
  }
}

// The nodes that already wait for their turn, so the page asking every second does not fill the line.
const waiting = new Set<string>();
function carryOnSoon(nodeId: string) {
  if (waiting.has(nodeId)) return;
  waiting.add(nodeId);
  inTurn(() => {
    waiting.delete(nodeId);
    return carryOn(nodeId);
  }).catch((error) => console.warn(`Warning: Branch could not carry on an animation. ${safeLogText(error)}`));
}

// A rig or a motion is done: start the next step of its node. (After a video the user looks first,
// and "animate" is the last step.) This also works for a job that finished after a restart.
onJobDone((job) => {
  if (!job.rig && !job.motion) return;
  withNodes((c) => c.findOne({ $or: [{ "animation.jobs.rig": job.id }, { "animation.jobs.motion": job.id }] })).then(
    (node) => node && carryOnSoon(node.id),
    () => {}, // MongoDB is offline: withNodes has written a warning. The page asks again (getNodeHandler).
  );
});

// ---- Routes ----

// GET /api/branch/nodes/<id>  One of my nodes, with its job(s). The page follows an animation with it.
// If a step should have started but did not (the backend stopped in between), it starts now.
export async function getNodeHandler(req: Request, res: Response) {
  try {
    const id = checkId(req.params.id, "node");
    const node = await withNodes((c) => c.findOne({ id, userId: res.locals.username }, { projection: { _id: 0 } }));
    if (!node) throw NODE_NOT_FOUND();
    const [withInfo] = await withJobInfo([node]);
    const info = withInfo.animationInfo;
    if (info?.state === "running" && !node.animation?.jobs[info.step]) carryOnSoon(id);
    res.json({ node: withInfo });
  } catch (error) {
    sendError(res, error);
  }
}

// POST /api/branch/nodes/<id>/animate  Body: { "prompt": "make the model walk", "presetId": "image-to-video-fast", "x": 0, "y": 0 }
// The node must have a finished 3D model. Makes a child node and starts its first step.
// Answer (201): { "node": <the new node, with animationInfo> }
export async function animateNodeHandler(req: Request, res: Response) {
  try {
    const userId: string = res.locals.username;
    const parentId = checkId(req.params.id, "node");
    const x = checkPosition(req.body?.x, "x");
    const y = checkPosition(req.body?.y, "y");
    const text = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
    if (text === "") throw new HttpError(400, "Write what the character should do.");
    if (text.length > MAX_TEXT_LENGTH) throw new HttpError(400, `The text can be at most ${MAX_TEXT_LENGTH} characters.`);
    const videoPresetId = await checkVideoPreset(req.body?.presetId);

    const parent = await withNodes((c) => c.findOne({ id: parentId, userId }, { projection: { _id: 0 } }));
    if (!parent) throw NODE_NOT_FOUND();
    const model = parent.kind === "media" && parent.jobId ? await findAnyJob(parent.jobId) : null;
    if (!model || model.status !== "done" || model.outputKind !== "3d") throw new HttpError(400, "Only a finished 3D model can be animated.");
    const picture = model.inputFiles?.find((name) => /\.(png|jpe?g|webp)$/i.test(name))?.replace(/^data\/inputs\//, "");
    if (!picture) throw new HttpError(400, "The picture this 3D model was made from is not there any more, so no video can be made.");
    const count = await withNodes((c) => c.countDocuments({ canvasId: parent.canvasId }));
    if (count >= MAX_NODES) throw new HttpError(400, `A canvas can have at most ${MAX_NODES} nodes. Start a new canvas.`);

    const animation: BranchAnimation = {
      modelJobId: model.id,
      picture,
      videoPresetId,
      videoPrompt: `${text}${/[.!?]$/.test(text) ? "" : "."} ${PROMPT_ENDING}`,
      jobs: {},
      videoOk: false,
      error: null,
    };
    const node: BranchNode = {
      id: crypto.randomUUID(),
      canvasId: parent.canvasId,
      userId,
      parentId,
      kind: "animation",
      animation,
      prompt: text,
      answer: "",
      model: parent.model,
      modelLabel: "Animation",
      suggestions: [],
      media: null,
      x,
      y,
      status: "done", // The node itself. The jobs have their own status.
      error: null,
      note: null,
      inputTokens: 0,
      outputTokens: 0,
      createdAt: new Date(),
    };
    // The first step starts before the node is saved: if it cannot start (ComfyUI is off, ...), the
    // user gets the message and no broken card. An older rig is done already, so then the video starts too.
    await inTurn(async () => {
      animation.jobs.rig = await startStep(node, animation, "rig");
      if ((await findAnyJob(animation.jobs.rig))?.status === "done") animation.jobs.video = await startStep(node, animation, "video");
      await withNodes((c) => c.insertOne({ ...node }));
    });
    await withCanvases((c) => c.updateOne({ id: parent.canvasId, userId }, { $set: { updatedAt: node.createdAt } }));
    carryOnSoon(node.id); // In case the rig was done before the node was saved.
    res.status(201).json({ node: (await withJobInfo([node]))[0] });
  } catch (error) {
    sendError(res, error);
  }
}

// POST /api/branch/nodes/<id>/animation  Body: { "action": "use-video" | "new-video" | "retry" }
// use-video: the video is good, go on. new-video: make another video. retry: do the failed step again.
// Answer: { "node": <the node, with animationInfo> }
export async function animationActionHandler(req: Request, res: Response) {
  try {
    const id = checkId(req.params.id, "node");
    const userId: string = res.locals.username;
    const action: unknown = req.body?.action;
    if (action !== "use-video" && action !== "new-video" && action !== "retry") {
      throw new HttpError(400, 'action must be "use-video", "new-video" or "retry".');
    }
    const changed = await inTurn(async () => {
      const node = await withNodes((c) => c.findOne({ id, userId }, { projection: { _id: 0 } }));
      if (!node?.animation) throw NODE_NOT_FOUND();
      const info = (await withJobInfo([node]))[0].animationInfo!;
      const { state, step } = info;
      const animation: BranchAnimation = { ...node.animation, jobs: { ...node.animation.jobs }, error: null };
      if (action === "use-video" && state === "check") {
        animation.videoOk = true;
      } else if (action === "new-video" && (state === "check" || (state === "failed" && info.steps.video?.status === "done"))) {
        animation.videoOk = false;
        delete animation.jobs.video;
        delete animation.jobs.motion;
        delete animation.jobs.animate;
      } else if (action === "retry" && state === "failed") {
        delete animation.jobs[step];
      } else {
        throw new HttpError(409, "This animation has already gone on. Look at the card again.");
      }
      await withNodes((c) => c.updateOne({ id, userId }, { $set: { animation } }));
      return { ...node, animation };
    });
    carryOnSoon(id);
    res.json({ node: (await withJobInfo([changed]))[0] });
  } catch (error) {
    sendError(res, error);
  }
}
