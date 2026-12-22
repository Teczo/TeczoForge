import { HttpError } from "./httpError.js";
import type { Workflow } from "./presets.js";
import type { OutputFile } from "./outputKinds.js";
import { translationHoldsGpu } from "./translateServer.js";

export const COMFYUI_URL = process.env.COMFYUI_URL ?? "http://127.0.0.1:8188";

// Our name in ComfyUI. ComfyUI sends live progress only to the client that queued the job,
// so we send this id with every job and use it for the WebSocket (see progress.ts).
// It stays the same after a backend restart, so jobs started before the restart still get progress.
export const CLIENT_ID = "teczoforge-backend";

// How long to wait for one ComfyUI request (not the whole job).
const REQUEST_TIMEOUT_MS = 10_000;


// Call ComfyUI. If it does not answer, throw a clear "offline" error.
async function callComfyUI(urlPath: string, options: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(`${COMFYUI_URL}${urlPath}`, {
      ...options,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(503, "ComfyUI is not running or not answering. Start ComfyUI and try again.");
  }
}

// Send a workflow to ComfyUI's queue. Returns the job id (prompt_id).
export async function queueWorkflow(workflow: Workflow): Promise<string> {
  // This is the one place where work goes to ComfyUI. While a translation uses the GPU, a
  // generation job would not fit next to it, so it is refused here (FRG-93).
  if (translationHoldsGpu()) {
    throw new HttpError(409, "The GPU is busy with a translation. Try again in a minute.");
  }
  const response = await callComfyUI("/prompt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: workflow, client_id: CLIENT_ID }),
  });
  const body = await response.json().catch(() => ({}));

  if (!response.ok) {
    // ComfyUI explains what is wrong, for example a missing model file.
    const reason = body?.error?.message ?? `HTTP ${response.status}`;
    throw new HttpError(502, `ComfyUI did not accept the job: ${reason}${findNodeErrors(body?.node_errors)}`);
  }
  return body.prompt_id;
}

// ComfyUI's queue: the job ids running now, and the ones waiting, first in line first.
export async function getQueue(): Promise<{ running: string[]; pending: string[] }> {
  const response = await callComfyUI("/queue");
  const queue = await response.json();
  // Each item is [number, prompt_id, ...]. A lower number was queued earlier.
  const ids = (items: [number, string][]) => [...items].sort((a, b) => a[0] - b[0]).map((item) => item[1]);
  return { running: ids(queue.queue_running ?? []), pending: ids(queue.queue_pending ?? []) };
}

// Ask ComfyUI to unload its models and free the GPU memory, before a translation (FRG-93).
// This is the only way the app changes ComfyUI's state (CLAUDE.md section 7, rule 10).
export async function freeMemory(): Promise<void> {
  const response = await callComfyUI("/free", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ unload_models: true, free_memory: true }),
  });
  if (!response.ok) {
    throw new HttpError(502, `ComfyUI did not free its memory (HTTP ${response.status}).`);
  }
}

// Remove a waiting job from ComfyUI's queue. A job that is already running is not touched.
export async function removeFromQueue(promptId: string): Promise<void> {
  const response = await callComfyUI("/queue", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ delete: [promptId] }),
  });
  if (!response.ok) {
    throw new HttpError(502, `ComfyUI did not remove the job from its queue (HTTP ${response.status}).`);
  }
}

// Stop the running job, but only if it is this one. ComfyUI checks the prompt_id itself too,
// so another job is never stopped.
export async function interruptJob(promptId: string): Promise<void> {
  const response = await callComfyUI("/interrupt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt_id: promptId }),
  });
  if (!response.ok) {
    throw new HttpError(502, `ComfyUI did not stop the job (HTTP ${response.status}).`);
  }
}

// Upload a picture into ComfyUI's input folder. Returns the file name ComfyUI saved it as.
export async function uploadImage(image: Buffer, fileName: string, contentType: string): Promise<string> {
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(image)], { type: contentType }), fileName);
  form.append("overwrite", "false"); // Never replace a file that is already there.
  const response = await callComfyUI("/upload/image", { method: "POST", body: form });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.name) {
    throw new HttpError(502, `ComfyUI did not accept the image (HTTP ${response.status}).`);
  }
  return body.name;
}

// Is the job finished? Returns the files from the output node, or null if it is not in
// ComfyUI's history (not finished yet, or ComfyUI does not know it). Throws if the job failed.
export async function getFinishedOutput(promptId: string, outputNode: string): Promise<OutputFile[] | null> {
  const response = await callComfyUI(`/history/${encodeURIComponent(promptId)}`);
  const history = await response.json();
  const job = history[promptId];

  // The job shows up in history only when it is finished.
  if (!job) return null;
  if (job.status?.status_str === "error") {
    throw new HttpError(502, `ComfyUI job failed: ${findErrorMessage(job.status.messages)}`);
  }
  const files = outputFilesOf(job.outputs?.[outputNode]);
  if (files.length === 0) {
    throw new HttpError(502, "ComfyUI finished the job but made no output file.");
  }
  return files;
}

// Every file in one node's output, in order (FRG-29). Pictures and videos come in "images",
// but other nodes use other lists ("audio", "gifs", "3d", ...). So every list is read, and
// any item with a filename, a subfolder and a type is a file. Other values are skipped.
// The 3D save node (Save3DAdvanced, FRG-27) is different: it gives the file as text in
// "result", for example "3d/ComfyUI_00001.glb", or "name.glb [temp]" for a preview.
export function outputFilesOf(nodeOutput: unknown): OutputFile[] {
  if (typeof nodeOutput !== "object" || nodeOutput === null) return [];
  const files: OutputFile[] = [];
  for (const [listName, list] of Object.entries(nodeOutput)) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (
        typeof item?.filename === "string" &&
        typeof item?.subfolder === "string" &&
        typeof item?.type === "string"
      ) {
        files.push({ filename: item.filename, subfolder: item.subfolder, type: item.type });
      } else if (listName === "result" && typeof item === "string") {
        const file = fileFromText(item);
        if (file) files.push(file);
      }
    }
  }
  return files;
}

// "3d/ComfyUI_00001.glb" -> { filename: "ComfyUI_00001.glb", subfolder: "3d", type: "output" }.
// A " [temp]" or " [input]" at the end sets the type. Returns null for text that is not a file
// name with an ending (the 3D node's "result" also holds other values).
function fileFromText(text: string): OutputFile | null {
  const match = /^(.+?)(?: \[(output|temp|input)\])?$/.exec(text.trim());
  if (!match || !/\.[A-Za-z0-9]+$/.test(match[1])) return null;
  const parts = match[1].split("/");
  const filename = parts.pop()!;
  return { filename, subfolder: parts.join("/"), type: match[2] ?? "output" };
}

// A picture from ComfyUI's input folder, or null if it is not there (FRG-25).
export async function getInputImage(name: string): Promise<Buffer | null> {
  const query = new URLSearchParams({ filename: name, subfolder: "", type: "input" });
  const response = await callComfyUI(`/view?${query}`);
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new HttpError(502, `Could not check the start image in ComfyUI (HTTP ${response.status}).`);
  }
  return Buffer.from(await response.arrayBuffer());
}

// Is this file in ComfyUI's input folder? Asks with a HEAD request, so a large 3D model or video
// is not downloaded just to check it (FRG-130). ComfyUI 0.39.0 answers HEAD on /view.
export async function inputFileExists(name: string): Promise<boolean> {
  const query = new URLSearchParams({ filename: name, subfolder: "", type: "input" });
  const response = await callComfyUI(`/view?${query}`, { method: "HEAD" });
  if (response.status === 404) return false;
  if (!response.ok) {
    throw new HttpError(502, `Could not check the file "${name}" in ComfyUI (HTTP ${response.status}).`);
  }
  return true;
}

// Download one output file from ComfyUI.
export async function downloadOutput(file: OutputFile): Promise<Buffer> {
  const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder, type: file.type });
  const response = await callComfyUI(`/view?${query}`);
  if (!response.ok) {
    throw new HttpError(502, `Could not download the result from ComfyUI (HTTP ${response.status}).`);
  }
  return Buffer.from(await response.arrayBuffer());
}

// Turn ComfyUI's per-node errors into one line,
// for example ". width: Value 1 smaller than min of 16".
function findNodeErrors(nodeErrors: unknown): string {
  if (typeof nodeErrors !== "object" || nodeErrors === null) return "";
  const lines: string[] = [];
  for (const node of Object.values(nodeErrors)) {
    for (const error of node?.errors ?? []) {
      lines.push(error.details ? `${error.details}: ${error.message}` : error.message);
    }
  }
  return lines.length > 0 ? `. ${lines.join("; ")}` : "";
}

// Find the error text inside ComfyUI's status messages.
function findErrorMessage(messages: unknown): string {
  if (Array.isArray(messages)) {
    for (const [type, data] of messages) {
      if (type === "execution_error" && data?.exception_message) return data.exception_message;
    }
  }
  return "unknown error";
}
