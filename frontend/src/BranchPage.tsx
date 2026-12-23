import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { AudioLines, Box, ChevronDown, Download, Film, GitBranch, ImageIcon, Maximize, Maximize2, Minimize2, Music, Pencil, Plus, RotateCcw, Trash2, Wand2, X } from "lucide-react";
import type { Project } from "./App";
import { AnimateBox, AnimationBadge, AnimationBody } from "./BranchAnimation";
import type { AnimateChoice, AnimationAction, AnimationActor, AnimationInfo } from "./BranchAnimation";
import { askConfirm, askText } from "./dialogs";
import { describeProgress } from "./Generate";
import type { Preset, Progress } from "./Generate";
import Markdown from "./markdown";
import Media, { ModelPreview } from "./Media";
import type { OutputKind } from "./Media";
import { loadPresets } from "./SendToMenu";
import { Badge, btn, FIELD, ICON, ICON_BUTTON, Loading, Notice } from "./ui";

// The Branch page (FRG-122, ticket: docs/tickets/FRG-122_Branch_canvas_tickets.md).
// A chat on a big canvas: each question and its answer is one card (a node). From any node the user
// can ask a follow-up, which makes a child node below it. Lines join parents and children.
// The model only sees the path from the first node down to the node it answers (see backend/src/branch.ts).
// The canvas is plain React: the nodes are HTML cards, the lines are one SVG. Both sit in one
// "world" layer that is moved (pan) and scaled (zoom) with a CSS transform.

// ---- Types, as the backend sends them ----

type ModelId = "qwen" | "claude";
type BranchModel = { id: ModelId; label: string; ready: boolean; problem?: string };
type CanvasSummary = { id: string; title: string; projectId: string; model: ModelId; updatedAt: string };
// FRG-123: a prompt for a picture, music or speech that the answer holds. null: none.
type MediaKind = "image" | "music" | "speech";
type MediaLabel = { kind: MediaKind; prompt: string; lyrics?: string };
// FRG-124: the job of a media node. null: the job is gone.
type JobStatus = "queued" | "running" | "done" | "failed" | "cancelled";
type NodeJob = { status: JobStatus; progress: Progress | null; outputUrl: string | null; outputKind: OutputKind | null; error: string | null };
type BranchNode = {
  id: string;
  parentId: string | null;
  // "media": a node that made a job from a preset (FRG-124). Its prompt is the generation prompt.
  // "animation": a 3D model that gets a movement, step by step (FRG-138, see BranchAnimation.tsx).
  kind: "text" | "media" | "animation";
  animation?: { jobs: Record<string, string>; actor?: AnimationActor; savedMotion?: boolean };
  animationInfo?: AnimationInfo;
  media: MediaLabel | null;
  presetId?: string;
  jobId?: string;
  inputs?: Record<string, unknown>;
  job?: NodeJob | null;
  prompt: string;
  answer: string;
  model: ModelId;
  modelLabel: string;
  suggestions: string[];
  x: number;
  y: number;
  status: "streaming" | "done" | "error";
  error: string | null;
  note: string | null;
};
type CanvasData = CanvasSummary & { nodes: BranchNode[] };

// A question that was sent, before the backend saved its node (for example while Qwen loads).
type Pending = { parentId: string | null; prompt: string; x: number; y: number };

// Where the user is looking: a world point (wx, wy) is drawn at (wx * zoom + x, wy * zoom + y).
type View = { x: number; y: number; zoom: number };

// ---- Sizes on the canvas (world units: pixels at zoom 1) ----

const NODE_WIDTH = 320;
const DEFAULT_HEIGHT = 180; // Used until a node has been drawn and measured.
const GAP_X = 40; // Between children side by side.
const GAP_Y = 80; // Between a parent and its children.
const MIN_ZOOM = 0.2;
const MAX_ZOOM = 2;
const MAX_PROMPT_LENGTH = 8000;
// Follow running jobs this often (FRG-125). Never more than once a second.
const JOB_POLL_MS = 1000;
// Follow running animations this often (FRG-138).
const ANIMATION_POLL_MS = 1500;

// The preset each media kind uses when the list has it (FRG-125). Otherwise the first that fits.
const DEFAULT_PRESET: Record<MediaKind, string> = { image: "text-to-image-basic", music: "music-ace-step-xl", speech: "" };
const CREATE_TITLE: Record<MediaKind, string> = { image: "Create image", music: "Create music", speech: "Create speech" };

// The presets that fit a media kind: text in, no start picture.
function presetsFor(kind: MediaKind, presets: Preset[]): Preset[] {
  return presets.filter((preset) => {
    if (preset.inputs.some((input) => input.kind === "image")) return false;
    if (kind === "image") return preset.type === "image";
    if (kind === "music") return preset.type === "audio" && !preset.speech;
    return preset.type === "audio" && preset.speech === true;
  });
}

// FRG-126: what can be made from a finished picture. One group per kind of result. The presets are
// read from the list, so a new preset folder with a start image shows up here with no code change.
type PictureAction = { id: string; label: string; presets: Preset[]; promptLabel: string | null };

// A preset's first text input (the prompt), if it has one.
const textInputOf = (preset: Preset) => preset.inputs.find((input) => input.kind === "text");

function pictureActions(presets: Preset[]): PictureAction[] {
  // Presets that take a start picture and need nothing else from the user that a node cannot give
  // (no sound, no finished 3D model or video, FRG-130).
  const usable = presets.filter(
    (p) => p.inputs.some((i) => i.kind === "image") && !p.inputs.some((i) => ["audio", "model", "video"].includes(i.kind)),
  );
  const actions: PictureAction[] = [];
  const group = (id: string, label: string, promptLabel: string | null, list: Preset[]) => {
    if (list.length > 0) actions.push({ id, label, presets: list, promptLabel });
  };
  const isPicture = (p: Preset) => p.type === "image" || p.type === "edit";
  // "Change": picture presets with a prompt. Picture presets without a prompt (Remove background, ...) get a button each.
  group("change", "Change", "What should change?", usable.filter((p) => isPicture(p) && textInputOf(p)));
  group("video", "Video", "How should it move?", usable.filter((p) => p.type === "video"));
  group("3d", "3D", null, usable.filter((p) => p.type === "3d"));
  for (const p of usable.filter((p) => !["video", "3d"].includes(p.type) && !(isPicture(p) && textInputOf(p)))) {
    group(p.id, p.sendToLabel || p.name, null, [p]);
  }
  return actions;
}

const isRunning = (job: NodeJob | null | undefined) => job?.status === "queued" || job?.status === "running";

function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

// Read the SSE events of an answer. They are separated by a blank line (the same as the Chat page).
async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (name: string | undefined, data: any) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      onEvent(block.match(/^event: (.*)$/m)?.[1], JSON.parse(block.match(/^data: (.*)$/m)?.[1] ?? "{}"));
    }
  }
}

// The error text of a JSON answer, or a general one.
async function errorOf(response: Response): Promise<string> {
  const body = await response.json().catch(() => null);
  return body?.error ?? `The backend answered HTTP ${response.status}.`;
}

type BranchPageProps = {
  project: Project | null | undefined; // undefined while the projects load.
  canvasId: string | null; // From the address: #/branch/<canvas id>.
};

export default function BranchPage({ project, canvasId }: BranchPageProps) {
  const projectId = project === undefined ? undefined : (project?.id ?? null);
  const [canvases, setCanvases] = useState<CanvasSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  // The two models and whether each can be used now. Once, when the page opens.
  const [models, setModels] = useState<BranchModel[] | null>(null);

  useEffect(() => {
    fetch("/api/branch/models")
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => setModels(body?.models ?? null))
      .catch(() => setModels(null));
  }, []);

  // The canvas list of the current project.
  const loadList = useCallback(async () => {
    if (projectId === undefined) return;
    try {
      const response = await fetch(`/api/branch/canvases${projectId ? `?projectId=${projectId}` : ""}`);
      if (!response.ok) throw new Error(await errorOf(response));
      setCanvases((await response.json()).canvases);
      setListError(null);
    } catch (error) {
      setListError(error instanceof Error ? error.message : String(error));
    }
  }, [projectId]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  async function newCanvas() {
    try {
      const response = await fetch("/api/branch/canvases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(projectId ? { projectId } : {}),
      });
      if (!response.ok) throw new Error(await errorOf(response));
      const created: CanvasSummary = await response.json();
      await loadList();
      window.location.hash = `#/branch/${created.id}`;
    } catch (error) {
      setListError(error instanceof Error ? error.message : String(error));
    }
  }

  async function renameCanvas(canvas: CanvasSummary) {
    await askText({
      title: "Rename canvas",
      label: "Name",
      value: canvas.title,
      maxLength: 80,
      onSubmit: async (title) => {
        const response = await fetch(`/api/branch/canvases/${canvas.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title }),
        });
        if (!response.ok) return await errorOf(response);
        await loadList();
        return null;
      },
    });
  }

  async function deleteCanvas(canvas: CanvasSummary) {
    const sure = await askConfirm({
      title: "Delete canvas?",
      message: `"${canvas.title}" and all its questions and answers will be deleted. This cannot be undone.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!sure) return;
    const response = await fetch(`/api/branch/canvases/${canvas.id}`, { method: "DELETE" });
    if (!response.ok) {
      setListError(await errorOf(response));
      return;
    }
    if (canvas.id === canvasId) window.location.hash = "#/branch";
    await loadList();
  }

  return (
    <div className="flex h-[calc(100vh-var(--header-h))] min-h-0">
      {/* Left: the canvases of the current project. */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-line bg-page">
        <div className="shrink-0 p-3">
          <button type="button" onClick={newCanvas} disabled={projectId === undefined} className={`${btn("secondary", "sm")} w-full`}>
            <Plus {...ICON} />
            New canvas
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          {listError && <Notice tone="danger" className="mb-2 text-[13px]">{listError}</Notice>}
          {canvases === null && !listError && <Loading>Loading...</Loading>}
          {canvases?.length === 0 && <p className="m-0 px-1 text-[13px] text-ink-3">No canvases in this project yet.</p>}
          {canvases?.map((canvas) => {
            const open = canvas.id === canvasId;
            return (
              <div
                key={canvas.id}
                className={`group flex h-8 items-center gap-1 rounded-lg pr-1 pl-3 ${open ? "bg-hover text-ink" : "text-ink-2 hover:bg-hover hover:text-ink"}`}
              >
                <a href={`#/branch/${canvas.id}`} className="min-w-0 flex-1 truncate text-[13px] text-inherit no-underline" title={canvas.title}>
                  {canvas.title}
                </a>
                <button type="button" onClick={() => renameCanvas(canvas)} title="Rename" aria-label="Rename" className={`${ICON_BUTTON} hidden p-1 group-hover:inline-flex`}>
                  <Pencil size={14} strokeWidth={1.5} />
                </button>
                <button type="button" onClick={() => deleteCanvas(canvas)} title="Delete" aria-label="Delete" className={`${ICON_BUTTON} hidden p-1 group-hover:inline-flex`}>
                  <Trash2 size={14} strokeWidth={1.5} />
                </button>
              </div>
            );
          })}
        </div>
      </aside>

      {/* Right: the open canvas. */}
      <div className="relative min-w-0 flex-1">
        {canvasId ? (
          <CanvasView key={canvasId} canvasId={canvasId} models={models} onChanged={loadList} />
        ) : (
          <div className="flex h-full items-center justify-center p-8">
            <div className="max-w-sm text-center">
              <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full border border-line text-ink-2">
                <GitBranch size={18} strokeWidth={1.5} />
              </div>
              <div className="text-sm font-medium text-ink">Explore ideas on a canvas</div>
              <p className="mt-1 mb-4 text-[13px] text-ink-2">
                Ask a question, then branch from any answer to try different follow-ups. Each branch only sees its own path.
              </p>
              <button type="button" onClick={newCanvas} disabled={projectId === undefined} className={btn("primary")}>
                <Plus {...ICON} />
                New canvas
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---- One open canvas ----

function CanvasView({ canvasId, models, onChanged }: { canvasId: string; models: BranchModel[] | null; onChanged: () => void }) {
  const [canvas, setCanvas] = useState<CanvasData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, zoom: 1 });
  // The measured height of each node card, by node id. Used for the lines and to place new children.
  const [heights, setHeights] = useState<Record<string, number>>({});
  // The small question box under a node: which node, and its text.
  const [composer, setComposer] = useState<{ parentId: string; text: string } | null>(null);
  const [rootText, setRootText] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const areaRef = useRef<HTMLDivElement>(null);
  // The size of the canvas area on the screen, for the mini-map.
  const [areaSize, setAreaSize] = useState({ width: 0, height: 0 });
  const viewRef = useRef(view);
  viewRef.current = view;
  // What a pointer drag is doing now: moving the whole canvas, or one node.
  const dragRef = useRef<
    | { kind: "pan"; startX: number; startY: number; viewX: number; viewY: number }
    | { kind: "node"; id: string; startX: number; startY: number; nodeX: number; nodeY: number; moved: boolean }
    | null
  >(null);

  const nodes = canvas?.nodes ?? [];
  const heightOf = (id: string) => heights[id] ?? DEFAULT_HEIGHT;
  const asking = pending !== null || nodes.some((n) => n.status === "streaming");
  // The presets, for the Create box and Try again (FRG-125).
  const [presets, setPresets] = useState<Preset[]>([]);
  // A Create or Try again is on its way to the backend.
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    loadPresets().then(setPresets);
  }, []);

  // Follow the jobs of media nodes, only while one of them is waiting or running (FRG-125).
  // The same way the Generate page follows its job: GET /api/jobs/<id>, with its progress.
  const runningJobs = nodes.flatMap((n) => (n.kind === "media" && n.jobId && isRunning(n.job) ? [n.jobId] : [])).join(",");
  useEffect(() => {
    if (runningJobs === "") return;
    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return; // The last round has not answered yet.
      busy = true;
      try {
        for (const id of runningJobs.split(",")) {
          const response = await fetch(`/api/jobs/${id}`).catch(() => null);
          if (!response?.ok) continue;
          const job = await response.json();
          const info: NodeJob = {
            status: job.status,
            progress: job.progress ?? null,
            outputUrl: job.status === "done" ? job.imageUrl : null,
            outputKind: job.status === "done" ? (job.outputKind ?? null) : null,
            error: job.error ?? null,
          };
          setCanvas((c) => c && { ...c, nodes: c.nodes.map((n) => (n.jobId === id ? { ...n, job: info } : n)) });
        }
      } finally {
        busy = false;
      }
    }, JOB_POLL_MS);
    return () => clearInterval(timer);
  }, [runningJobs]);

  // Follow the animations that run now (FRG-138). The backend starts the next step by itself, so the
  // whole node is read again, not one job.
  const putNode = (node: BranchNode) =>
    // Keep the place on this screen: the node may be dragged now.
    setCanvas((c) => c && { ...c, nodes: c.nodes.map((n) => (n.id === node.id ? { ...node, x: n.x, y: n.y } : n)) });
  const runningAnimations = nodes.flatMap((n) => (n.animationInfo?.state === "running" ? [n.id] : [])).join(",");
  useEffect(() => {
    if (runningAnimations === "") return;
    let busy = false;
    let closed = false;
    const timer = setInterval(async () => {
      if (busy) return; // The last round has not answered yet.
      busy = true;
      try {
        for (const id of runningAnimations.split(",")) {
          const response = await fetch(`/api/branch/nodes/${id}`).catch(() => null);
          const body = response?.ok ? await response.json().catch(() => null) : null;
          if (body && !closed) putNode(body.node);
        }
      } finally {
        busy = false;
      }
    }, ANIMATION_POLL_MS);
    return () => {
      closed = true;
      clearInterval(timer);
    };
  }, [runningAnimations]);

  // Make a node below `parent` with a preset (the FRG-124 route).
  const createMedia = (parent: BranchNode, presetId: string, inputs: Record<string, unknown>) => createChild(parent, "generate", { presetId, inputs });

  async function createChild(parent: BranchNode, route: "generate" | "animate", values: Record<string, unknown>) {
    if (creating || asking) return;
    setCreating(true);
    setNotice(null);
    try {
      const place = placeChild(parent);
      const response = await fetch(`/api/branch/nodes/${parent.id}/${route}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...values, x: place.x, y: place.y }),
      });
      if (!response.ok) throw new Error(await errorOf(response));
      const { node } = await response.json();
      setCanvas((c) => c && { ...c, nodes: [...c.nodes, node] });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The backend cannot be reached.");
    } finally {
      setCreating(false);
    }
  }

  // Try again after a failed job, or Make another (FRG-126): a new media node next to it (a sibling),
  // with the same preset and values and a new seed.
  function retry(node: BranchNode) {
    const parent = node.parentId ? nodes.find((n) => n.id === node.parentId) : undefined;
    if (!parent || !node.presetId) return;
    const seedKeys = presets.find((p) => p.id === node.presetId)?.inputs.filter((input) => input.kind === "seed").map((input) => input.key) ?? [];
    const inputs = Object.fromEntries(Object.entries(node.inputs ?? {}).filter(([key]) => !seedKeys.includes(key)));
    createMedia(parent, node.presetId, inputs);
  }

  // Cancel a waiting or running job (the cancel route of the jobs).
  async function cancelJob(node: BranchNode) {
    const response = await fetch(`/api/jobs/${node.jobId}/cancel`, { method: "POST" }).catch(() => null);
    if (!response?.ok) {
      setNotice(response ? await errorOf(response) : "The backend cannot be reached.");
      return;
    }
    const job = await response.json();
    setCanvas((c) => c && { ...c, nodes: c.nodes.map((n) => (n.id === node.id ? { ...n, job: { status: job.status, progress: null, outputUrl: null, outputKind: null, error: job.error ?? null } } : n)) });
  }

  // The buttons of an animation card (FRG-138): use the video, make a new video, or try a step again.
  async function animationAction(node: BranchNode, action: AnimationAction) {
    setNotice(null);
    const response = await fetch(`/api/branch/nodes/${node.id}/animation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    }).catch(() => null);
    if (response?.ok) putNode((await response.json()).node);
    else setNotice(response ? await errorOf(response) : "The backend cannot be reached.");
  }

  // Cancel the running step of an animation. The card then shows that the step was cancelled.
  async function cancelStep(node: BranchNode, step: string) {
    const response = await fetch(`/api/jobs/${node.animation?.jobs[step]}/cancel`, { method: "POST" }).catch(() => null);
    if (!response?.ok) {
      setNotice(response ? await errorOf(response) : "The backend cannot be reached.");
      return;
    }
    const again = await fetch(`/api/branch/nodes/${node.id}`).catch(() => null);
    if (again?.ok) putNode((await again.json()).node);
  }

  // Load the canvas with all its nodes.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(`/api/branch/canvases/${canvasId}`);
        if (!response.ok) throw new Error(await errorOf(response));
        const data: CanvasData = await response.json();
        if (cancelled) return;
        setCanvas(data);
        centerOn(data.nodes);
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => {
      cancelled = true;
    };
    // centerOn only reads the size of the area, so it does not need to be a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasId]);

  // Show all nodes: zoom out if needed (never in past 100%), and center them.
  function centerOn(list: BranchNode[]) {
    const area = areaRef.current;
    if (!area || list.length === 0) {
      setView({ x: (area?.clientWidth ?? 0) / 2, y: (area?.clientHeight ?? 0) / 3, zoom: 1 });
      return;
    }
    const left = Math.min(...list.map((n) => n.x));
    const top = Math.min(...list.map((n) => n.y));
    const right = Math.max(...list.map((n) => n.x + NODE_WIDTH));
    const bottom = Math.max(...list.map((n) => n.y + (heights[n.id] ?? DEFAULT_HEIGHT)));
    const padding = 32;
    const toolbar = 56; // Room for the model dropdown and Fit to view at the top.
    const width = area.clientWidth - padding * 2;
    const height = area.clientHeight - padding * 2 - toolbar;
    const zoom = clampZoom(Math.min(1, width / (right - left), height / (bottom - top)));
    setView({
      x: area.clientWidth / 2 - ((left + right) / 2) * zoom,
      y: toolbar + padding + height / 2 - ((top + bottom) / 2) * zoom,
      zoom,
    });
  }

  // Zoom with the mouse wheel, around the mouse pointer. Added by hand, because React's
  // wheel listener cannot stop the page from scrolling. Scrolling inside a long answer still scrolls it.
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const onWheel = (event: WheelEvent) => {
      const scroller = (event.target as HTMLElement).closest("[data-scroll]");
      if (scroller && scroller.scrollHeight > scroller.clientHeight) return;
      event.preventDefault();
      const rect = area.getBoundingClientRect();
      const cx = event.clientX - rect.left;
      const cy = event.clientY - rect.top;
      setView((v) => {
        const zoom = clampZoom(v.zoom * Math.exp(-event.deltaY * 0.0015));
        return { zoom, x: cx - ((cx - v.x) * zoom) / v.zoom, y: cy - ((cy - v.y) * zoom) / v.zoom };
      });
    };
    area.addEventListener("wheel", onWheel, { passive: false });
    return () => area.removeEventListener("wheel", onWheel);
  }, [canvas !== null]);

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    const observer = new ResizeObserver(() => setAreaSize({ width: area.clientWidth, height: area.clientHeight }));
    observer.observe(area);
    return () => observer.disconnect();
  }, []);

  // ---- Pan and drag ----

  function startPan(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    dragRef.current = { kind: "pan", startX: event.clientX, startY: event.clientY, viewX: view.x, viewY: view.y };
    areaRef.current?.setPointerCapture(event.pointerId);
  }

  function startNodeDrag(event: ReactPointerEvent, node: BranchNode) {
    event.stopPropagation(); // Never pan when the pointer goes down on a node.
    if (event.button !== 0) return;
    // Buttons, fields and the answer text keep their normal behaviour (click, type, select text).
    if ((event.target as HTMLElement).closest("button, textarea, input, select, a, [data-nodrag]")) return;
    dragRef.current = { kind: "node", id: node.id, startX: event.clientX, startY: event.clientY, nodeX: node.x, nodeY: node.y, moved: false };
    areaRef.current?.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: ReactPointerEvent) {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (drag.kind === "pan") {
      setView((v) => ({ ...v, x: drag.viewX + dx, y: drag.viewY + dy }));
      return;
    }
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
    drag.moved = true;
    const zoom = viewRef.current.zoom;
    const x = Math.round(drag.nodeX + dx / zoom);
    const y = Math.round(drag.nodeY + dy / zoom);
    setCanvas((c) => c && { ...c, nodes: c.nodes.map((n) => (n.id === drag.id ? { ...n, x, y } : n)) });
  }

  // A node was dragged: save its new place, so it is still there after a reload.
  function onPointerUp() {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.kind !== "node" || !drag.moved) return;
    const node = canvas?.nodes.find((n) => n.id === drag.id);
    if (!node) return;
    fetch(`/api/branch/nodes/${node.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ x: node.x, y: node.y }),
    })
      .then(async (response) => {
        if (!response.ok) setNotice(`The new place was not saved. ${await errorOf(response)}`);
      })
      .catch(() => setNotice("The new place was not saved. The backend cannot be reached."));
  }

  // The model dropdown: new nodes use this model. The canvas remembers it.
  async function chooseModel(model: ModelId) {
    if (!canvas) return;
    const before = canvas.model;
    setCanvas({ ...canvas, model });
    const response = await fetch(`/api/branch/canvases/${canvas.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
    }).catch(() => null);
    if (!response?.ok) {
      setCanvas((c) => c && { ...c, model: before });
      setNotice(response ? await errorOf(response) : "The backend cannot be reached.");
    }
  }

  // ---- Asking ----

  // A free place for a new child: below the parent, right of its other children, not on top of any node.
  function placeChild(parent: BranchNode): { x: number; y: number } {
    const y = parent.y + heightOf(parent.id) + GAP_Y;
    const siblings = nodes.filter((n) => n.parentId === parent.id).length;
    let x = parent.x + siblings * (NODE_WIDTH + GAP_X);
    const overlaps = (cx: number) =>
      nodes.some((n) => cx < n.x + NODE_WIDTH + GAP_X / 2 && n.x < cx + NODE_WIDTH + GAP_X / 2 && y < n.y + heightOf(n.id) && n.y < y + DEFAULT_HEIGHT);
    for (let tries = 0; tries < 200 && overlaps(x); tries++) x += NODE_WIDTH + GAP_X;
    return { x, y };
  }

  async function ask(parentId: string | null, prompt: string) {
    if (!canvas || asking || prompt.trim() === "") return;
    const parent = parentId ? nodes.find((n) => n.id === parentId) : undefined;
    const place = parent ? placeChild(parent) : { x: -NODE_WIDTH / 2, y: 0 };
    const model = canvas.model;
    setNotice(null);
    setComposer(null);
    setPending({ parentId, prompt, ...place });
    const giveBack = () => {
      // The question was not saved: put it back in its box, so it can be sent again.
      if (parentId) setComposer({ parentId, text: prompt });
      else setRootText(prompt);
    };
    try {
      const response = await fetch(`/api/branch/canvases/${canvas.id}/nodes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parentId, prompt, model, x: place.x, y: place.y }),
      });
      if (!response.headers.get("content-type")?.includes("text/event-stream") || !response.body) {
        setNotice(await errorOf(response));
        giveBack();
        return;
      }
      let saved = false;
      await readEvents(response.body, (name, data) => {
        if (name === "node") {
          saved = true;
          setPending(null);
          setCanvas((c) => c && { ...c, nodes: [...c.nodes, data.node] });
          onChanged(); // The first question becomes the title of a new canvas.
        } else if (name === "text") {
          setCanvas((c) => c && { ...c, nodes: c.nodes.map((n) => (n.status === "streaming" ? { ...n, answer: n.answer + data.text } : n)) });
        } else if (name === "done" || name === "error") {
          if (data.node) setCanvas((c) => c && { ...c, nodes: c.nodes.map((n) => (n.id === data.node.id ? data.node : n)) });
          if (name === "error" && !data.node) {
            setNotice(data.error);
            if (!saved) giveBack();
          }
        }
      });
    } catch {
      setNotice("The connection to the backend was lost. Reload the page to see what was saved.");
    } finally {
      setPending(null);
    }
  }

  // ---- Drawing ----

  if (loadError) {
    return (
      <div className="p-6">
        <Notice tone="danger">{loadError}</Notice>
      </div>
    );
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  // A line from the bottom middle of the parent to the top middle of the child.
  const line = (parent: BranchNode, x: number, y: number) => {
    const x1 = parent.x + NODE_WIDTH / 2;
    const y1 = parent.y + heightOf(parent.id);
    const x2 = x + NODE_WIDTH / 2;
    const bend = Math.max(40, Math.abs(y - y1) / 2);
    return `M ${x1} ${y1} C ${x1} ${y1 + bend}, ${x2} ${y - bend}, ${x2} ${y}`;
  };
  const pendingParent = pending?.parentId ? byId.get(pending.parentId) : undefined;
  const empty = canvas !== null && nodes.length === 0 && pending === null;
  const chosen = models?.find((m) => m.id === canvas?.model);

  return (
    <div
      ref={areaRef}
      onPointerDown={startPan}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      // The browser scrolls a hidden-overflow box to show a focused field. The canvas moves with
      // the view instead, so the area itself always stays at the top left.
      onScroll={(event) => {
        event.currentTarget.scrollTop = 0;
        event.currentTarget.scrollLeft = 0;
      }}
      className="relative h-full w-full touch-none overflow-hidden bg-page select-none"
      style={{
        cursor: dragRef.current?.kind === "pan" ? "grabbing" : "default",
        backgroundImage: "radial-gradient(var(--line-strong) 1px, transparent 1px)",
        backgroundSize: `${24 * view.zoom}px ${24 * view.zoom}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
    >
      {canvas === null && <div className="p-6"><Loading>Loading...</Loading></div>}

      {/* The world: every node and line, moved and scaled together. */}
      <div className="absolute top-0 left-0 origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
        <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width="1" height="1">
          {nodes.map((n) => {
            const parent = n.parentId ? byId.get(n.parentId) : undefined;
            return parent ? <path key={n.id} d={line(parent, n.x, n.y)} className="fill-none stroke-line-strong" strokeWidth={1.5} /> : null;
          })}
          {pending && pendingParent && (
            <path d={line(pendingParent, pending.x, pending.y)} className="fill-none stroke-line-strong" strokeWidth={1.5} strokeDasharray="4 4" />
          )}
        </svg>

        {nodes.map((node) => (
          <NodeCard
            key={node.id}
            node={node}
            onHeight={(h) => setHeights((all) => (all[node.id] === h ? all : { ...all, [node.id]: h }))}
            onPointerDown={(event) => startNodeDrag(event, node)}
            onBranch={(text) => setComposer({ parentId: node.id, text })}
            canBranch={!asking && node.status !== "streaming"}
            presets={presets}
            canCreate={!asking && !creating}
            onCreate={(presetId, inputs) => createMedia(node, presetId, inputs)}
            onCancelJob={() => cancelJob(node)}
            onRetry={() => retry(node)}
            onAnimate={(choice) => createChild(node, "animate", choice)}
            onAnimationAction={(action) => animationAction(node, action)}
            onCancelStep={(step) => cancelStep(node, step)}
          />
        ))}

        {/* The question that is on its way, before its node is saved. */}
        {pending && (
          <div className="absolute rounded-[14px] border border-dashed border-line-strong bg-card p-4" style={{ left: pending.x, top: pending.y, width: NODE_WIDTH }}>
            <div className="text-sm font-medium whitespace-pre-wrap text-ink">{pending.prompt}</div>
            <div className="mt-2 text-[13px] text-ink-3"><Thinking /></div>
          </div>
        )}

        {/* The small question box under a node. */}
        {composer && byId.has(composer.parentId) && (
          <div
            className="absolute"
            style={{ left: byId.get(composer.parentId)!.x, top: byId.get(composer.parentId)!.y + heightOf(composer.parentId) + 12, width: NODE_WIDTH }}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <QuestionBox
              value={composer.text}
              onChange={(text) => setComposer({ ...composer, text })}
              onSubmit={() => ask(composer.parentId, composer.text)}
              onCancel={() => setComposer(null)}
              disabled={asking}
              placeholder="Ask a follow-up..."
            />
          </div>
        )}
      </div>

      {/* An empty canvas: one box in the middle for the first question. */}
      {empty && (
        <div className="absolute inset-0 flex items-center justify-center p-6" onPointerDown={(event) => event.stopPropagation()}>
          <div className="w-full max-w-lg">
            <div className="mb-3 text-center text-sm text-ink-2">Ask the first question to start this canvas.</div>
            <QuestionBox value={rootText} onChange={setRootText} onSubmit={() => ask(null, rootText)} disabled={asking} placeholder="What do you want to explore?" autoFocus />
          </div>
        </div>
      )}

      {/* Top left: the model for new nodes, and Fit to view. */}
      {canvas && (
        <div className="absolute top-3 left-3 z-10 flex flex-col items-start gap-2" onPointerDown={(event) => event.stopPropagation()}>
          <div className="flex items-center gap-2">
            <div className="relative">
              <select
                aria-label="Model"
                value={canvas.model}
                onChange={(event) => chooseModel(event.target.value as ModelId)}
                disabled={asking || models === null}
                title={chosen?.ready === false ? chosen.problem : "The model that answers new questions"}
                className="h-8 max-w-[14rem] cursor-pointer appearance-none truncate rounded-full border border-line bg-card pr-7 pl-3 text-xs text-ink-2 shadow-soft outline-none hover:border-line-strong focus:border-accent focus:ring-3 focus:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-60"
              >
                {(models ?? [{ id: canvas.model, label: canvas.model === "qwen" ? "Qwen" : "Claude", ready: true }]).map((m) => (
                  <option key={m.id} value={m.id} disabled={!m.ready} title={m.ready ? undefined : m.problem}>
                    {m.id === "qwen" ? `${m.label} (local)` : `Claude (${m.label})`}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-ink-3" />
            </div>
            <button type="button" onClick={() => centerOn(nodes)} disabled={nodes.length === 0} className={`${btn("secondary", "sm", true)} shadow-soft`} title="Show all nodes">
              <Maximize size={14} strokeWidth={1.5} />
              Fit to view
            </button>
          </div>
          {chosen && !chosen.ready && (
            <Notice tone="warning" className="max-w-sm text-[13px]">
              {chosen.id === "qwen" ? "Qwen" : "Claude"} cannot be used now. {chosen.problem} Pick the other model in the list to go on.
            </Notice>
          )}
          {/* A message about the last action, for example why a question was not answered. */}
          {notice && (
            <Notice tone="danger" className="flex max-w-sm items-start gap-2 text-[13px]">
              <span className="min-w-0 flex-1">{notice}</span>
              <button type="button" onClick={() => setNotice(null)} title="Close" aria-label="Close" className={`${ICON_BUTTON} -m-1 text-inherit`}>
                <X size={14} strokeWidth={1.5} />
              </button>
            </Notice>
          )}
        </div>
      )}

      {/* Bottom right: the mini-map. */}
      {nodes.length > 0 && areaSize.width > 0 && (
        <MiniMap
          nodes={nodes}
          heightOf={heightOf}
          view={view}
          areaSize={areaSize}
          onJump={(wx, wy) => setView((v) => ({ ...v, x: areaSize.width / 2 - wx * v.zoom, y: areaSize.height / 2 - wy * v.zoom }))}
        />
      )}

    </div>
  );
}

// ---- One node card ----

type NodeCardProps = {
  node: BranchNode;
  onHeight: (height: number) => void;
  onPointerDown: (event: ReactPointerEvent) => void;
  onBranch: (text: string) => void; // Opens the question box under this node, with this text.
  canBranch: boolean;
  presets: Preset[];
  canCreate: boolean;
  onCreate: (presetId: string, inputs: Record<string, unknown>) => void; // The Create box (FRG-125).
  onCancelJob: () => void; // Media nodes: cancel the running job.
  onRetry: () => void; // Media nodes: a new node with the same values, after a failed job.
  onAnimate: (choice: AnimateChoice) => void; // 3D models: a new animation below (FRG-138).
  onAnimationAction: (action: AnimationAction) => Promise<void>; // Animation nodes.
  onCancelStep: (step: string) => Promise<void>; // Animation nodes: cancel the running step.
};

function NodeCard(props: NodeCardProps) {
  const { node, onHeight, onPointerDown, onBranch, canBranch, presets, canCreate, onCreate, onCancelJob, onRetry } = props;
  const ref = useRef<HTMLDivElement>(null);
  const onHeightRef = useRef(onHeight);
  onHeightRef.current = onHeight;
  // Compact: the answer has a fixed height and scrolls. Expanded: the card shows the whole answer.
  const [expanded, setExpanded] = useState(false);
  // True when the compact answer is too long to show at once (only then is the toggle useful).
  const [overflows, setOverflows] = useState(false);
  const answerRef = useRef<HTMLDivElement>(null);

  // Check again while the answer grows, and when the card is switched.
  useEffect(() => {
    const answer = answerRef.current;
    if (!answer || expanded) return;
    setOverflows(answer.scrollHeight > answer.clientHeight + 1);
  }, [node.answer, expanded]);

  // Tell the canvas how tall this card is, also while its answer grows. An open box (data-raised) does not
  // count: it closes when the user presses its button, and then the new card would be placed too low.
  useEffect(() => {
    const card = ref.current;
    if (!card) return;
    const observer = new ResizeObserver(() => {
      const box = card.querySelector<HTMLElement>("[data-raised]");
      onHeightRef.current(card.offsetHeight - (box?.offsetHeight ?? 0));
    });
    observer.observe(card);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={ref}
      onPointerDown={onPointerDown}
      // has-[[data-raised]]: an open box (Animate) makes the card longer. It then lies over the card below it.
      className="absolute cursor-grab rounded-[14px] border border-line bg-card p-4 shadow-soft active:cursor-grabbing has-[[data-raised]]:z-[1]"
      style={{ left: node.x, top: node.y, width: NODE_WIDTH }}
    >
      <div className="mb-2 flex items-center gap-2">
        <Badge tone={node.kind !== "text" ? "neutral" : node.model === "qwen" ? "accent" : "special"}>{node.modelLabel}</Badge>
        {node.kind === "media" && <JobBadge job={node.job} />}
        {node.animationInfo && <AnimationBadge info={node.animationInfo} />}
        {node.status === "streaming" && <span className="text-xs text-ink-3">Answering...</span>}
        {(overflows || expanded) && (
          <button
            type="button"
            onClick={() => setExpanded(!expanded)}
            title={expanded ? "Compact: scroll the answer" : "Expand: show the whole answer"}
            aria-label={expanded ? "Compact" : "Expand"}
            aria-expanded={expanded}
            className={`${ICON_BUTTON} -my-1 ml-auto p-1`}
          >
            {expanded ? <Minimize2 size={14} strokeWidth={1.5} /> : <Maximize2 size={14} strokeWidth={1.5} />}
          </button>
        )}
      </div>
      {node.kind === "media" ? (
        <MediaBody node={node} onCancel={onCancelJob} onRetry={onRetry} canRetry={canCreate} presets={presets} onCreate={onCreate} onAnimate={props.onAnimate} />
      ) : node.animationInfo ? (
        <AnimationBody prompt={node.prompt} actor={node.animation?.actor ?? "character"} savedMotion={node.animation?.savedMotion ?? false} info={node.animationInfo} onAction={props.onAnimationAction} onCancel={props.onCancelStep} />
      ) : (
        <div className="text-sm font-medium whitespace-pre-wrap text-ink">{node.prompt}</div>
      )}
      {(node.answer || node.status === "streaming") && (
        <div
          ref={answerRef}
          // Only the compact answer scrolls, so the mouse wheel zooms the canvas over an expanded one.
          data-scroll={expanded ? undefined : ""}
          data-nodrag
          className={`chat-bubble mt-1 max-w-none cursor-text text-sm leading-relaxed text-ink-2 select-text ${expanded ? "" : "max-h-72 overflow-y-auto"}`}
        >
          {node.answer ? <Markdown text={node.answer} /> : <Thinking />}
        </div>
      )}
      {node.note && <div className="mt-2 text-xs text-ink-3">{node.note}</div>}
      {node.error && <div className="mt-2 text-xs text-danger">{node.error}</div>}
      {node.kind === "text" && node.media && node.status === "done" && (
        <CreateBox key={`${node.media.kind}:${node.media.prompt}`} media={node.media} presets={presets} disabled={!canCreate} onCreate={onCreate} />
      )}
      {node.status !== "streaming" && node.suggestions.length > 0 && (
        <div className="mt-3 flex flex-col items-start gap-1.5">
          {node.suggestions.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              onClick={() => onBranch(suggestion)}
              disabled={!canBranch}
              className="max-w-full cursor-pointer rounded-xl border border-line bg-card px-2.5 py-1 text-left text-xs text-ink-2 transition-colors hover:border-line-strong hover:bg-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              {suggestion}
            </button>
          ))}
        </div>
      )}
      {node.status !== "streaming" && (
        <div className="mt-3 flex justify-end">
          <button type="button" onClick={() => onBranch("")} disabled={!canBranch} className={btn("ghost", "xs")}>
            <GitBranch size={14} strokeWidth={1.5} />
            Branch
          </button>
        </div>
      )}
    </div>
  );
}

// ---- Media (FRG-125) ----

// The "Create image" (music, speech) box under an answer with a media label. The prompt (and the
// lyrics for music) can be edited before Create. Each Create makes a new media node below.
type CreateBoxProps = {
  media: MediaLabel;
  presets: Preset[];
  disabled: boolean;
  onCreate: (presetId: string, inputs: Record<string, unknown>) => void;
};

function CreateBox({ media, presets, disabled, onCreate }: CreateBoxProps) {
  const [prompt, setPrompt] = useState(media.prompt);
  const [lyrics, setLyrics] = useState(media.lyrics ?? "[instrumental]");
  const fitting = presetsFor(media.kind, presets);
  const [chosen, setChosen] = useState("");
  const preset = fitting.find((p) => p.id === chosen) ?? fitting.find((p) => p.id === DEFAULT_PRESET[media.kind]) ?? fitting[0];
  const Icon = media.kind === "image" ? ImageIcon : media.kind === "music" ? Music : AudioLines;

  function create() {
    if (!preset || prompt.trim() === "") return;
    // The prompt goes into the preset's first text input. For music, the lyrics go into the input
    // named "lyrics", or else the second text input.
    const texts = preset.inputs.filter((input) => input.kind === "text");
    const inputs: Record<string, unknown> = {};
    if (texts[0]) inputs[texts[0].key] = prompt.trim();
    const lyricsInput = texts.find((input) => input.key === "lyrics") ?? texts[1];
    if (media.kind === "music" && lyricsInput) inputs[lyricsInput.key] = lyrics.trim() || "[instrumental]";
    onCreate(preset.id, inputs);
  }

  return (
    <div className="mt-3 rounded-[10px] border border-line p-2.5">
      <div className="mb-2 flex items-center gap-1.5 text-[13px] font-medium text-ink">
        <Icon size={14} strokeWidth={1.5} />
        {CREATE_TITLE[media.kind]}
      </div>
      <textarea
        aria-label="Prompt"
        value={prompt}
        onChange={(event) => setPrompt(event.target.value)}
        rows={3}
        data-scroll=""
        className={`${FIELD} resize-y py-1.5 text-[13px]`}
      />
      {media.kind === "music" && (
        <textarea
          aria-label="Lyrics"
          value={lyrics}
          onChange={(event) => setLyrics(event.target.value)}
          rows={2}
          data-scroll=""
          placeholder="Lyrics, or [instrumental]"
          className={`${FIELD} mt-1.5 resize-y py-1.5 text-[13px]`}
        />
      )}
      <div className="mt-2 flex items-center gap-2">
        {fitting.length > 0 ? (
          <div className="relative min-w-0 flex-1">
            <select
              aria-label="Preset"
              value={preset?.id ?? ""}
              onChange={(event) => setChosen(event.target.value)}
              className="h-8 w-full cursor-pointer appearance-none truncate rounded-[10px] border border-line bg-card pr-7 pl-2.5 text-xs text-ink-2 outline-none hover:border-line-strong focus:border-accent focus:ring-3 focus:ring-focus-ring"
            >
              {fitting.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <ChevronDown size={14} className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-ink-3" />
          </div>
        ) : (
          <span className="min-w-0 flex-1 text-xs text-ink-3">{presets.length === 0 ? "Loading presets..." : "No preset fits."}</span>
        )}
        <button type="button" onClick={create} disabled={disabled || !preset || prompt.trim() === ""} className={btn("primary", "xs")}>
          Create
        </button>
      </div>
    </div>
  );
}

// FRG-126: the buttons under a finished picture: Change, Video, 3D, Remove background, ...
// A button whose group has one preset and no prompt makes the child at once. Others open a small box
// with a preset dropdown (more than one preset) and a prompt (only when the preset has one).
function PictureActions({ presets, disabled, onCreate }: { presets: Preset[]; disabled: boolean; onCreate: (presetId: string, inputs: Record<string, unknown>) => void }) {
  const actions = pictureActions(presets);
  const [openId, setOpenId] = useState<string | null>(null);
  const [chosen, setChosen] = useState("");
  const [prompt, setPrompt] = useState("");
  const open = actions.find((a) => a.id === openId);
  const preset = open && (open.presets.find((p) => p.id === chosen) ?? open.presets[0]);
  const promptInput = preset && open?.promptLabel ? textInputOf(preset) : undefined;
  if (actions.length === 0) return null;

  function press(action: PictureAction) {
    if (action.presets.length === 1 && !textInputOf(action.presets[0])) {
      setOpenId(null);
      onCreate(action.presets[0].id, {});
      return;
    }
    setOpenId(openId === action.id ? null : action.id);
    setChosen("");
    setPrompt("");
  }

  function create() {
    if (!preset) return;
    if (promptInput && prompt.trim() === "") return;
    onCreate(preset.id, promptInput ? { [promptInput.key]: prompt.trim() } : {});
    setOpenId(null);
  }

  const Icon = (id: string) => (id === "3d" ? Box : id === "video" ? Film : id === "change" ? Wand2 : ImageIcon);
  return (
    <div className="mt-3 border-t border-line pt-3">
      <div className="flex flex-wrap gap-1.5">
        {actions.map((action) => {
          const ActionIcon = Icon(action.id);
          return (
            <button
              key={action.id}
              type="button"
              onClick={() => press(action)}
              disabled={disabled}
              aria-expanded={action.id === openId}
              className={`${btn(action.id === openId ? "secondary" : "ghost", "xs")} border border-line`}
            >
              <ActionIcon size={14} strokeWidth={1.5} />
              {action.label}
            </button>
          );
        })}
      </div>
      {open && preset && (
        <div className="mt-2 rounded-[10px] border border-line p-2.5">
          {promptInput && (
            <textarea
              aria-label={open.promptLabel ?? "Prompt"}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder={open.promptLabel ?? ""}
              rows={2}
              autoFocus
              data-scroll=""
              className={`${FIELD} mb-2 resize-y py-1.5 text-[13px]`}
            />
          )}
          <div className="flex items-center gap-2">
            {open.presets.length > 1 ? (
              <div className="relative min-w-0 flex-1">
                <select
                  aria-label="Preset"
                  value={preset.id}
                  onChange={(event) => setChosen(event.target.value)}
                  className="h-8 w-full cursor-pointer appearance-none truncate rounded-[10px] border border-line bg-card pr-7 pl-2.5 text-xs text-ink-2 outline-none hover:border-line-strong focus:border-accent focus:ring-3 focus:ring-focus-ring"
                >
                  {open.presets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-ink-3" />
              </div>
            ) : (
              <span className="min-w-0 flex-1 truncate text-xs text-ink-3">{preset.name}</span>
            )}
            <button type="button" onClick={create} disabled={disabled || (promptInput !== undefined && prompt.trim() === "")} className={btn("primary", "xs")}>
              Create
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const JOB_STATUS_TEXT: Record<JobStatus, string> = { queued: "Waiting", running: "Running", done: "Done", failed: "Failed", cancelled: "Cancelled" };

// The status of a media node's job, next to the preset name.
function JobBadge({ job }: { job: NodeJob | null | undefined }) {
  if (!job) return <Badge tone="muted">Job not found</Badge>;
  const tone = job.status === "done" ? "success" : job.status === "failed" ? "danger" : job.status === "cancelled" ? "muted" : "info";
  return <Badge tone={tone}>{JOB_STATUS_TEXT[job.status]}</Badge>;
}

// The body of a media node: its prompt, then the progress, the result, or what went wrong.
type MediaBodyProps = {
  node: BranchNode;
  onCancel: () => void;
  onRetry: () => void; // Try again, and Make another (FRG-126): the same preset and values, a new seed.
  canRetry: boolean;
  presets: Preset[];
  onCreate: (presetId: string, inputs: Record<string, unknown>) => void; // A child made from this node's picture (FRG-126).
  onAnimate: (choice: AnimateChoice) => void; // A child made from this node's 3D model (FRG-138).
};

function MediaBody({ node, onCancel, onRetry, canRetry, presets, onCreate, onAnimate }: MediaBodyProps) {
  const [showAll, setShowAll] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [open3d, setOpen3d] = useState(false);
  const job = node.job;
  const longPrompt = node.prompt.length > 140;

  return (
    <>
      {node.prompt && (
        <div className="text-[13px] text-ink-2">
          <span className={`whitespace-pre-wrap ${showAll ? "" : "line-clamp-3"}`}>{node.prompt}</span>
          {longPrompt && (
            <button type="button" onClick={() => setShowAll(!showAll)} className="mt-0.5 cursor-pointer border-0 bg-transparent p-0 text-xs text-ink-3 hover:text-ink">
              {showAll ? "Show less" : "Show more"}
            </button>
          )}
        </div>
      )}

      {job && isRunning(job) && (
        <JobProgress
          progress={job.progress}
          cancelling={cancelling}
          onCancel={async () => {
            setCancelling(true);
            await onCancel();
            setCancelling(false);
          }}
        />
      )}

      {job?.status === "done" && job.outputUrl && (
        <div className="mt-3">
          {/* data-nodrag: the players and the 3D view keep their own mouse use. */}
          <div data-nodrag className="overflow-hidden rounded-[10px] bg-frame">
            {job.outputKind === "audio" ? (
              <audio src={job.outputUrl} controls preload="metadata" className="block w-full" />
            ) : job.outputKind === "3d" ? (
              <ModelPreview url={job.outputUrl} alt={node.prompt} open={open3d} onToggle={() => setOpen3d(!open3d)} style={{ width: "100%", height: 240 }} />
            ) : (
              <Media url={job.outputUrl} kind={job.outputKind ?? "image"} mode="full" alt={node.prompt} style={{ display: "block", width: "100%", height: "auto" }} />
            )}
          </div>
          <div className="mt-2 flex justify-end gap-2">
            {node.presetId && (
              <button type="button" onClick={onRetry} disabled={!canRetry} title="The same preset and values, with a new seed" className={btn("ghost", "xs")}>
                <RotateCcw size={14} strokeWidth={1.5} />
                Make another
              </button>
            )}
            <a href={job.outputUrl} download className={`${btn("secondary", "xs")} no-underline`}>
              <Download size={14} strokeWidth={1.5} />
              Download
            </a>
          </div>
          {job.outputKind === "image" && <PictureActions presets={presets} disabled={!canRetry} onCreate={onCreate} />}
          {job.outputKind === "3d" && <AnimateBox presets={presets} disabled={!canRetry} onAnimate={onAnimate} />}
        </div>
      )}

      {job?.status === "failed" && (
        <div className="mt-2">
          <div className="text-xs text-danger">{job.error ?? "The job failed."}</div>
          <button type="button" onClick={onRetry} disabled={!canRetry} className={`${btn("secondary", "xs")} mt-2`}>
            <RotateCcw size={14} strokeWidth={1.5} />
            Try again
          </button>
        </div>
      )}
      {job?.status === "cancelled" && <div className="mt-2 text-xs text-ink-3">Cancelled.</div>}
      {job === null && <div className="mt-2 text-xs text-ink-3">This job is not in the job list any more.</div>}
    </>
  );
}

// Where a running job is: a bar (or "waiting" text) and Cancel.
function JobProgress({ progress, cancelling, onCancel }: { progress: Progress | null; cancelling: boolean; onCancel: () => void }) {
  const { text, percent } = describeProgress(progress);
  return (
    <div className="mt-3 rounded-[10px] bg-frame p-2.5">
      <div className="h-1.5 overflow-hidden rounded-full bg-line">
        <div className={`h-full rounded-full bg-primary ${percent === null ? "w-1/3 animate-pulse" : ""}`} style={percent === null ? undefined : { width: `${percent}%` }} />
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className="min-w-0 flex-1 text-xs text-ink-2">{text}</span>
        {progress?.state !== "finishing" && (
          <button type="button" onClick={onCancel} disabled={cancelling} className={btn("ghost", "xs")}>
            {cancelling ? "Cancelling..." : "Cancel"}
          </button>
        )}
      </div>
    </div>
  );
}

// ---- The question box (the first question, and follow-ups under a node) ----

type QuestionBoxProps = {
  value: string;
  onChange: (text: string) => void;
  onSubmit: () => void;
  onCancel?: () => void;
  disabled: boolean;
  placeholder: string;
  autoFocus?: boolean;
};

function QuestionBox({ value, onChange, onSubmit, onCancel, disabled, placeholder, autoFocus = true }: QuestionBoxProps) {
  const tooLong = value.length > MAX_PROMPT_LENGTH;

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!disabled && !tooLong && value.trim() !== "") onSubmit();
  }

  // Enter sends, Shift+Enter makes a new line, Escape closes the box.
  function handleKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) handleSubmit(event);
    if (event.key === "Escape") onCancel?.();
  }

  return (
    <form onSubmit={handleSubmit} className="rounded-[14px] border border-line bg-card p-2 shadow-float">
      <textarea
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKey}
        placeholder={placeholder}
        autoFocus={autoFocus}
        rows={2}
        className={`${FIELD} resize-none border-0 py-1.5 hover:border-0 focus:ring-0`}
      />
      <div className="mt-1 flex items-center justify-end gap-2">
        {tooLong && <span className="mr-auto text-xs text-danger">At most {MAX_PROMPT_LENGTH} characters.</span>}
        {onCancel && (
          <button type="button" onClick={onCancel} className={btn("ghost", "sm")}>
            Cancel
          </button>
        )}
        <button type="submit" disabled={disabled || tooLong || value.trim() === ""} className={btn("primary", "sm")}>
          Ask
        </button>
      </div>
    </form>
  );
}

// ---- The mini-map ----

const MAP_WIDTH = 180;
const MAP_HEIGHT = 120;

type MiniMapProps = {
  nodes: BranchNode[];
  heightOf: (id: string) => number;
  view: View;
  areaSize: { width: number; height: number };
  onJump: (worldX: number, worldY: number) => void; // Center the view on this world point.
};

// A small picture of the whole canvas: a box per node, and a frame for the part on the screen.
// A click (or a drag) on it moves the view there.
function MiniMap({ nodes, heightOf, view, areaSize, onJump }: MiniMapProps) {
  // The part of the world on the screen now.
  const seen = { left: -view.x / view.zoom, top: -view.y / view.zoom, width: areaSize.width / view.zoom, height: areaSize.height / view.zoom };
  const left = Math.min(seen.left, ...nodes.map((n) => n.x));
  const top = Math.min(seen.top, ...nodes.map((n) => n.y));
  const right = Math.max(seen.left + seen.width, ...nodes.map((n) => n.x + NODE_WIDTH));
  const bottom = Math.max(seen.top + seen.height, ...nodes.map((n) => n.y + heightOf(n.id)));
  const scale = Math.min(MAP_WIDTH / (right - left), MAP_HEIGHT / (bottom - top));
  // Center the drawing inside the mini-map.
  const offsetX = (MAP_WIDTH - (right - left) * scale) / 2;
  const offsetY = (MAP_HEIGHT - (bottom - top) * scale) / 2;
  const toMap = (x: number, y: number) => ({ x: offsetX + (x - left) * scale, y: offsetY + (y - top) * scale });

  function jump(event: ReactPointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    onJump(left + (event.clientX - rect.left - offsetX) / scale, top + (event.clientY - rect.top - offsetY) / scale);
  }

  const frame = toMap(seen.left, seen.top);
  return (
    <div className="absolute right-3 bottom-3 z-10 rounded-xl border border-line bg-card p-1.5 shadow-soft" onPointerDown={(event) => event.stopPropagation()}>
      <svg
        width={MAP_WIDTH}
        height={MAP_HEIGHT}
        className="block cursor-pointer"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          jump(event);
        }}
        onPointerMove={(event) => {
          if (event.buttons === 1) jump(event);
        }}
        aria-label="Mini-map: click to move the view"
      >
        {nodes.map((n) => {
          const corner = toMap(n.x, n.y);
          return (
            <rect
              key={n.id}
              x={corner.x}
              y={corner.y}
              width={Math.max(2, NODE_WIDTH * scale)}
              height={Math.max(2, heightOf(n.id) * scale)}
              rx={2}
              className={n.status === "error" ? "fill-danger-line" : "fill-line-strong"}
            />
          );
        })}
        <rect x={frame.x} y={frame.y} width={seen.width * scale} height={seen.height * scale} rx={3} className="fill-accent-soft stroke-accent" strokeWidth={1} />
      </svg>
    </div>
  );
}

// "Thinking" with three dots that rise one after the other, while an answer has not started yet.
function Thinking() {
  return (
    <span className="thinking" role="status">
      Thinking
      <span aria-hidden="true">.</span>
      <span aria-hidden="true">.</span>
      <span aria-hidden="true">.</span>
    </span>
  );
}
