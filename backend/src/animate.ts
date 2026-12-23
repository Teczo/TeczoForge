import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Request, Response } from "express";
import { HttpError } from "./httpError.js";
import type { Job } from "./db.js";
import { readGlb, writeGlb } from "./glb.js";
import type { Glb } from "./glb.js";
import { findAnyJob, finish, follow, JOB_ID_PATTERN, jobProjectId, OUTPUTS_DIR, save, sendError } from "./jobs.js";
import type { LiveJob } from "./jobs.js";
import { addClip, retarget } from "./retarget.js";
import { prepareRig } from "./rig.js";

// Put motions on a rigged character (FRG-134): one animated .glb, with one named clip per motion.
// It runs in the backend, not in ComfyUI, so it uses no GPU and works while ComfyUI is busy or
// closed. It is a normal job (saved first, followed with GET /api/jobs/<id>, a gallery item when
// done), like a join (join.ts). One at a time. Between frames it lets other requests run.

const MAX_CLIPS = 10;
const CLIP_NAME = /^[A-Za-z0-9_]{1,40}$/;
const NO_PERSON_MOTION = "This motion has no person in it. Choose another motion.";

type Clip = { motionJobId: string; name: string };

// Only one animate job runs at a time.
let animating = false;

// A finished 3D job and its .glb file, read from data/outputs.
async function finishedModel(id: unknown, what: string): Promise<{ job: Job; glb: Glb }> {
  if (typeof id !== "string" || !JOB_ID_PATTERN.test(id)) throw new HttpError(400, `${what} is not a job id.`);
  const job = await findAnyJob(id);
  if (!job) throw new HttpError(404, `There is no job with this id (${what}).`);
  const fileName = (job.imageUrl ?? "").replace(/^\/api\/outputs\//, "");
  if (job.status !== "done" || !/^[A-Za-z0-9_-]+\.glb$/i.test(fileName)) throw new HttpError(400, `${what} is not a finished 3D model.`);
  let data: Buffer;
  try {
    data = await readFile(path.join(OUTPUTS_DIR, fileName));
  } catch {
    throw new HttpError(404, `The file of ${what} is not in data/outputs any more.`);
  }
  return { job, glb: readGlb(data) };
}

// Check the body of POST /api/animate. Returns the clips and the standing-straight choice.
function checkBody(body: unknown): { rigJobId: unknown; clips: Clip[]; standStraight: boolean } {
  const { rigJobId, clips, standStraight = true } = (body ?? {}) as Record<string, unknown>;
  if (typeof standStraight !== "boolean") throw new HttpError(400, "standStraight must be true or false.");
  if (!Array.isArray(clips) || clips.length < 1 || clips.length > MAX_CLIPS) {
    throw new HttpError(400, `Choose 1 to ${MAX_CLIPS} motions.`);
  }
  const names = new Set<string>();
  const checked = clips.map((clip, index): Clip => {
    const { motionJobId, name } = (clip ?? {}) as Record<string, unknown>;
    if (typeof motionJobId !== "string" || !JOB_ID_PATTERN.test(motionJobId)) throw new HttpError(400, `Motion ${index + 1} is not a job id.`);
    if (typeof name !== "string" || !CLIP_NAME.test(name)) {
      throw new HttpError(400, `Clip name "${String(name).slice(0, 50)}" must be 1 to 40 letters, digits or _.`);
    }
    // Unity and Blender may treat "Walk" and "walk" as the same clip, so case does not count.
    if (names.has(name.toLowerCase())) throw new HttpError(400, `The clip name "${name}" is used twice. Each clip needs its own name.`);
    names.add(name.toLowerCase());
    return { motionJobId, name };
  });
  return { rigJobId, clips: checked, standStraight };
}

// POST /api/animate
// Body: { rigJobId, clips: [{ motionJobId, name }], standStraight: true }. 1 to 10 clips.
// Answer at once: { jobId }. Follow the job with GET /api/jobs/<id>.
export async function animateHandler(req: Request, res: Response) {
  try {
    const live = await startAnimate(req.body, res.locals.username ?? null); // Set by requireLogin in auth.ts.
    res.json({ jobId: live.job.id, warning: live.warning });
  } catch (error) {
    sendError(res, error);
  }
}

// Check everything, save the job and start it. Does not wait until it is done. Throws an HttpError
// (and saves nothing) if something is not right. Also used by the Branch canvas (FRG-138).
export async function startAnimate(body: unknown, createdBy: string | null): Promise<LiveJob> {
  const { rigJobId, clips, standStraight } = checkBody(body);
  // Check the files before the job is made, so a wrong choice gives a message at once.
  const rig = await finishedModel(rigJobId, "The character");
  try {
    prepareRig(rig.glb); // A model that is not rigged as a person is refused here.
  } catch {
    throw new HttpError(400, 'This 3D model has no skeleton of a person. Rig it first with "Rig this model".');
  }
  const motions: Glb[] = [];
  for (const clip of clips) {
    const motion = await finishedModel(clip.motionJobId, `The motion "${clip.name}"`);
    const hasPerson = (motion.glb.json.nodes ?? []).some((node) => node.name === "bone_001");
    if (!motion.glb.json.animations?.length || !hasPerson) throw new HttpError(400, `"${clip.name}": ${NO_PERSON_MOTION}`);
    motions.push(motion.glb);
  }
  // The result goes into the character's project (see projectForNewItem).
  const project = await jobProjectId(undefined, rig.job.id);
  if (animating) throw new HttpError(409, "Another animation is being made. Wait until it is done, then try again.");
  animating = true;

  let live: LiveJob;
  try {
    live = follow({
      id: crypto.randomUUID(),
      presetId: null,
      inputs: { prompt: `Animated: ${clips.map((clip) => clip.name).join(", ")}` },
      status: "running",
      promptId: null,
      outputFile: null,
      imageUrl: null,
      error: null,
      durationMs: 0,
      createdAt: new Date(),
      createdBy,
      projectId: project,
      sourceJobId: rig.job.id, // The character: the project and "Used in" work as for "Send to".
      animation: { rigJobId: rig.job.id, clips },
    });
    live.finishing = true; // The page shows "saving" while it works.
    await save(live);
  } catch (error) {
    animating = false;
    throw error;
  }
  animateInto(live, rig.glb, motions, clips, standStraight).catch((error) => console.error("Animate failed:", error));
  return live;
}

// Let other requests run between frames, so the backend keeps answering.
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

// Make the animated file and mark the job done or failed. Gives the slot back.
async function animateInto(live: LiveJob, rig: Glb, motions: Glb[], clips: Clip[], standStraight: boolean): Promise<void> {
  const started = Date.now();
  try {
    rig.json.animations = []; // Only the new clips.
    for (let i = 0; i < clips.length; i++) {
      const result = await retarget(rig, motions[i], { standStraight }, nextTurn);
      addClip(rig, clips[i].name, result);
    }
    const fileName = `animated-${Date.now()}-${randomBytes(3).toString("hex")}.glb`;
    await mkdir(OUTPUTS_DIR, { recursive: true });
    await writeFile(path.join(OUTPUTS_DIR, fileName), writeGlb(rig));
    console.log(`Animate ${live.job.id}: ${clips.length} clip(s) in ${Date.now() - started} ms.`);
    await finish(live, "done", { outputFile: `data/outputs/${fileName}`, imageUrl: `/api/outputs/${fileName}`, outputKind: "3d" });
  } catch (error) {
    const message = error instanceof HttpError ? error.message : "Could not put the motion on the character. See the backend log.";
    if (!(error instanceof HttpError)) console.error(`Animate ${live.job.id} failed:`, error);
    await finish(live, "failed", { error: message });
  } finally {
    animating = false;
  }
}
