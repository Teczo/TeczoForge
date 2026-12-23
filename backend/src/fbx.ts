import { spawn } from "node:child_process";
import { access, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import type { Request, Response } from "express";
import { HttpError } from "./httpError.js";
import { findAnyJob, JOB_ID_PATTERN, OUTPUTS_DIR, sendError } from "./jobs.js";

// "Download FBX" (FRG-136): a rigged or animated character as an .fbx file for Unity.
// Blender makes it from the .glb, with no window and only with our own script
// (backend/blender/glb_to_fbx.py). The .glb in data/outputs is only read, never changed.
// The file is kept in data/fbx and used again the next time.

export const FBX_DIR = path.join(import.meta.dirname, "..", "..", "data", "fbx");
const SCRIPT = path.join(import.meta.dirname, "..", "blender", "glb_to_fbx.py");

// The full path to blender.exe, from backend/.env. Empty: this feature is off.
const BLENDER_PATH = process.env.BLENDER_PATH ?? "";
// A big character (700,000 triangles) takes about 10 seconds. This is a safety limit.
const BLENDER_TIMEOUT_MS = 3 * 60_000;

// Only one file is made at a time: its name and the work. A second request for the same file waits for it.
let making: { fileName: string; done: Promise<void> } | null = null;

const exists = (file: string) => access(file).then(() => true, () => false);

// POST /api/jobs/<id>/fbx
// Answer when the file is ready: { "url": "/api/fbx/<name>.fbx" }.
export async function fbxHandler(req: Request, res: Response) {
  try {
    res.json({ url: `/api/fbx/${await fbxOfJob(String(req.params.id))}` });
  } catch (error) {
    sendError(res, error);
  }
}

// The name of the .fbx in data/fbx of a rigged or animated character. Makes the file if there is none yet.
// waitForOther: wait while another .fbx is being made, instead of stopping with a message. The game
// export uses it (FRG-137).
export async function fbxOfJob(jobId: string, waitForOther = false): Promise<string> {
  if (!JOB_ID_PATTERN.test(jobId)) throw new HttpError(400, "This is not a job id.");
  const job = await findAnyJob(jobId);
  if (!job) throw new HttpError(404, "There is no job with this id.");
  const glbName = (job.imageUrl ?? "").replace(/^\/api\/outputs\//, "");
  // Only a plain file name (no folders, no "..").
  if (job.status !== "done" || !(job.rig || job.animation) || !/^[A-Za-z0-9_-]+\.glb$/i.test(glbName)) {
    throw new HttpError(400, "Only a finished character with a skeleton can be saved as FBX.");
  }

  const fileName = glbName.replace(/\.glb$/i, ".fbx");
  if (await exists(path.join(FBX_DIR, fileName))) return fileName;

  await requireBlender();
  const glbPath = path.join(OUTPUTS_DIR, glbName);
  if (!(await exists(glbPath))) throw new HttpError(404, "This character is not in data/outputs any more.");

  while (waitForOther && making && making.fileName !== fileName) await making.done.catch(() => {});
  // No "await" between this check and setting "making", so two requests can never both start.
  if (making && making.fileName !== fileName) {
    throw new HttpError(409, "Another FBX file is being made. Wait until it is done, then try again.");
  }
  if (!making) {
    const done = makeFbx(glbPath, fileName).finally(() => (making = null));
    making = { fileName, done };
  }
  await making.done;
  return fileName;
}

// Stop with a clear message if Blender is not set up.
async function requireBlender(): Promise<void> {
  if (BLENDER_PATH === "") {
    throw new HttpError(503, "FBX is not set up. Put the path to blender.exe in BLENDER_PATH in backend/.env.");
  }
  if (path.basename(BLENDER_PATH).toLowerCase() !== "blender.exe" || !(await exists(BLENDER_PATH))) {
    throw new HttpError(503, "Blender was not found. BLENDER_PATH in backend/.env must be the full path to blender.exe.");
  }
}

// Make data/fbx/<fileName>. Blender works in its own new folder, also for its temporary files.
// The .fbx is moved out only when it is complete, so a half-written file is never used.
async function makeFbx(glbPath: string, fileName: string): Promise<void> {
  const started = Date.now();
  await mkdir(FBX_DIR, { recursive: true });
  const workFolder = await mkdtemp(path.join(FBX_DIR, "making-"));
  try {
    const workFile = path.join(workFolder, fileName);
    const log = await runBlender(glbPath, workFile, workFolder);
    await rename(workFile, path.join(FBX_DIR, fileName));
    console.log(`${/^FBX: .*$/m.exec(log)?.[0] ?? "FBX made"} in ${Date.now() - started} ms.`);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error(`FBX ${fileName} failed:`, (error as Error).message);
    throw new HttpError(500, "Could not make the FBX file. See the backend log.");
  } finally {
    // Blender may need a moment to let go of its files after it was stopped.
    await rm(workFolder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch((error) =>
      console.warn(`Warning: could not remove ${workFolder}. ${(error as Error).message}`),
    );
  }
}

// Run our script in Blender. No shell, so a file name can never become a command.
// Returns the end of what Blender wrote.
function runBlender(glbPath: string, fbxPath: string, tempFolder: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = ["--background", "--factory-startup", "--python-exit-code", "1", "--python", SCRIPT, "--", glbPath, fbxPath];
    const blender = spawn(BLENDER_PATH, args, {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, TEMP: tempFolder, TMP: tempFolder },
    });
    let log = "";
    const keep = (chunk: Buffer) => (log = (log + chunk.toString()).slice(-8000)); // Keep only the end.
    blender.stdout.on("data", keep);
    blender.stderr.on("data", keep);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      blender.kill();
    }, BLENDER_TIMEOUT_MS);
    blender.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Blender could not start (${error.message}). Check BLENDER_PATH in backend/.env.`));
    });
    // "close" comes after Blender has ended, so no Blender is left running.
    blender.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new HttpError(504, "Blender took longer than 3 minutes, so it was stopped. No FBX file was made."));
      else if (code === 0) resolve(log);
      else reject(new Error(`Blender stopped with code ${code}: ${log.trim().slice(-2000)}`));
    });
  });
}
