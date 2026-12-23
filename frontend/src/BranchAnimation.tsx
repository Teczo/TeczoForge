import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Circle, CircleAlert, Download, Film, LoaderCircle, PersonStanding, RotateCcw } from "lucide-react";
import { describeProgress } from "./Generate";
import type { Preset, Progress } from "./Generate";
import FbxButton from "./FbxButton";
import Media, { ModelPreview } from "./Media";
import type { OutputKind } from "./Media";
import { Badge, btn, FIELD, Loading, Tabs } from "./ui";

// Animate a 3D model on the Branch canvas (FRG-138, see backend/src/branchAnimate.ts).
// AnimateBox: the button and the box under a finished 3D model, to make a new motion or to use a saved one
// (FRG-139). AnimationBody: the card that
// shows the steps. The backend goes from step to step. It only waits after the video, until the user
// presses "Use this video".

type StepId = "rig" | "picture" | "video" | "motion" | "animate";
type StepJob = { jobId: string; status: string; progress: Progress | null; outputUrl: string | null; outputKind: OutputKind | null; error: string | null };
export type AnimationInfo = {
  state: "running" | "check" | "failed" | "done";
  step: StepId; // The step that runs, waits for the user, or failed.
  error: string | null;
  steps: Partial<Record<StepId, StepJob | null>>;
};
export type AnimationAction = "use-video" | "new-video" | "retry";
// Who is in the video that the movement is taken from.
export type AnimationActor = "person" | "character";
// What the user chose in the Animate box: a new motion from a text, or a motion that was made before (FRG-139).
export type AnimateChoice = { prompt: string; presetId: string; actor: AnimationActor } | { motionJobId: string };

const STEPS: { id: StepId; label: string }[] = [
  { id: "rig", label: "Add a skeleton" },
  { id: "picture", label: "Make a picture of a person" }, // Only when the video shows a person.
  { id: "video", label: "Make a video" },
  { id: "motion", label: "Get the motion from the video" },
  { id: "animate", label: "Put the motion on the model" },
];

const MAX_TEXT = 500; // The same limit as the backend.
const DEFAULT_VIDEO_PRESET = "image-to-video-fast";
const ACTORS: { value: AnimationActor; label: string; help: string }[] = [
  { value: "person", label: "A person", help: "Best for most characters, also robots. You check a video of a person, then your model gets the same movement." },
  { value: "character", label: "This character", help: "Uses the picture of your model. Only for a character that looks like a real person: a robot is often not found in the video." },
];

const SOURCES: { value: "new" | "saved"; label: string }[] = [
  { value: "new", label: "New motion" },
  { value: "saved", label: "Saved motion" },
];
const MOTION_LIMIT = 200; // The most jobs GET /api/jobs gives at once.

// Video presets that need only a start picture and a text.
function videoPresets(presets: Preset[]): Preset[] {
  return presets.filter(
    (p) =>
      p.type === "video" &&
      ["image", "text"].every((kind) => p.inputs.some((i) => i.kind === kind)) &&
      !p.inputs.some((i) => ["audio", "model", "video"].includes(i.kind)),
  );
}

// ---- Under a finished 3D model ----

type AnimateBoxProps = { presets: Preset[]; disabled: boolean; onAnimate: (choice: AnimateChoice) => void };

export function AnimateBox({ presets, disabled, onAnimate }: AnimateBoxProps) {
  const fitting = videoPresets(presets);
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState<"new" | "saved">("new");
  const [text, setText] = useState("");
  const [chosen, setChosen] = useState("");
  const [actor, setActor] = useState<AnimationActor>("person");
  const preset = fitting.find((p) => p.id === chosen) ?? fitting.find((p) => p.id === DEFAULT_VIDEO_PRESET) ?? fitting[0];
  // Animate needs a preset that rigs and one that gets the motion from a video.
  if (!preset || !["rig", "motion"].every((type) => presets.some((p) => p.type === type))) return null;

  return (
    <div className="mt-3 border-t border-line pt-3">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        disabled={disabled}
        aria-expanded={open}
        className={`${btn(open ? "secondary" : "ghost", "xs")} border border-line`}
      >
        <PersonStanding size={14} strokeWidth={1.5} />
        Animate
      </button>
      {open && (
        <div data-raised="" className="mt-2 rounded-[10px] border border-line p-2.5">
          <div className="mb-2">
            <Tabs label="Where the motion comes from" items={SOURCES} value={source} onChange={setSource} />
          </div>
          {source === "saved" ? (
            <SavedMotions
              disabled={disabled}
              onUse={(motionJobId) => {
                onAnimate({ motionJobId });
                setOpen(false);
              }}
            />
          ) : (
            <>
              <textarea
                aria-label="What should the character do?"
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="What should the character do? For example: walk on the spot"
                maxLength={MAX_TEXT}
                rows={2}
                autoFocus
                data-scroll=""
                className={`${FIELD} resize-y py-1.5 text-[13px]`}
              />
              <div className="mt-1.5 text-xs text-ink-2">Make the video with</div>
              <div className="mt-1">
                <Tabs label="Make the video with" items={ACTORS} value={actor} onChange={setActor} />
              </div>
              <p className="mt-1.5 mb-2 text-xs text-ink-3">{ACTORS.find((a) => a.value === actor)!.help} The model needs two arms and two legs.</p>
              <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1">
                  <select
                    aria-label="Video preset"
                    value={preset.id}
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
                <button
                  type="button"
                  onClick={() => {
                    onAnimate({ prompt: text.trim(), presetId: preset.id, actor });
                    setOpen(false);
                    setText("");
                  }}
                  disabled={disabled || text.trim() === ""}
                  className={btn("primary", "xs")}
                >
                  Create
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// One finished motion, as GET /api/jobs returns it. Only the parts used here.
type Motion = { id: string; title?: string; imageUrl: string | null; createdAt: string; motion?: { seconds: number } };
const motionName = (motion: Motion) => motion.title ?? "No name yet";

// "Saved motion" (FRG-139): the motions of all projects, the newest first. Choose one, look at it
// in 3D if you want, and use it. No new video is made.
function SavedMotions({ disabled, onUse }: { disabled: boolean; onUse: (motionJobId: string) => void }) {
  const [motions, setMotions] = useState<Motion[] | null>(null);
  const [error, setError] = useState(false);
  const [chosen, setChosen] = useState<Motion | null>(null);
  const [open3d, setOpen3d] = useState(false);

  useEffect(() => {
    let closed = false;
    fetch(`/api/jobs?status=done&motion=1&limit=${MOTION_LIMIT}`)
      .then((response) => (response.ok ? response.json() : Promise.reject()))
      .then((answer: { jobs: Motion[] }) => !closed && setMotions(answer.jobs.filter((job) => job.imageUrl)))
      .catch(() => !closed && setError(true));
    return () => {
      closed = true;
    };
  }, []);

  if (error) return <p className="m-0 text-xs text-danger">The motions could not be loaded. Close this box and open it again.</p>;
  if (!motions) return <Loading>Loading the motions...</Loading>;
  if (motions.length === 0) {
    return <p className="m-0 text-xs text-ink-3">No motions yet. Make a new motion first, or press "Get motion" on a video in the Gallery.</p>;
  }

  return (
    <>
      <p className="mt-0 mb-2 text-xs text-ink-3">These motions were made before. No new video is needed. The model needs two arms and two legs.</p>
      <ul data-scroll="" data-nodrag aria-label="Saved motions" className="m-0 flex max-h-56 list-none flex-col gap-1 overflow-y-auto p-0">
        {motions.map((motion) => (
          <li key={motion.id}>
            <button
              type="button"
              aria-pressed={chosen?.id === motion.id}
              onClick={() => {
                setChosen(motion);
                setOpen3d(false);
              }}
              className={`flex w-full cursor-pointer items-center gap-2.5 rounded-[10px] border p-1.5 text-left ${
                chosen?.id === motion.id ? "border-line-strong bg-hover" : "border-transparent bg-transparent hover:bg-hover"
              }`}
            >
              <span className="h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-frame">
                <Media url={motion.imageUrl!} kind="3d" mode="thumbnail" alt={motionName(motion)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
              </span>
              <span className="min-w-0 flex-1">
                <span className={`block truncate text-[13px] ${motion.title ? "text-ink" : "text-ink-3"}`} title={motion.title}>
                  {motionName(motion)}
                </span>
                <span className="block text-xs text-ink-3">{new Date(motion.createdAt).toLocaleString()}</span>
              </span>
              {motion.motion && <span className="shrink-0 text-xs text-ink-3">{motion.motion.seconds.toFixed(1)} s</span>}
            </button>
          </li>
        ))}
      </ul>
      {chosen && (
        <div data-nodrag className="mt-2 overflow-hidden rounded-[10px] bg-frame">
          <ModelPreview key={chosen.id} url={chosen.imageUrl!} alt={motionName(chosen)} open={open3d} onToggle={() => setOpen3d(!open3d)} style={{ width: "100%", height: open3d ? 320 : 160 }} />
        </div>
      )}
      <div className="mt-2 flex justify-end">
        <button type="button" onClick={() => onUse(chosen!.id)} disabled={disabled || !chosen} className={btn("primary", "xs")}>
          Use this motion
        </button>
      </div>
    </>
  );
}

// ---- The animation card ----

export function AnimationBadge({ info }: { info: AnimationInfo }) {
  if (info.state === "done") return <Badge tone="success">Done</Badge>;
  if (info.state === "failed") return <Badge tone="danger">Stopped</Badge>;
  if (info.state === "check") return <Badge tone="warning">Check the video</Badge>;
  return <Badge tone="info">Running</Badge>;
}

type AnimationBodyProps = {
  prompt: string;
  actor: AnimationActor;
  savedMotion: boolean; // A motion that was made before (FRG-139): no video steps.
  info: AnimationInfo;
  onAction: (action: AnimationAction) => Promise<void>;
  onCancel: (step: StepId) => Promise<void>;
};

export function AnimationBody({ prompt, actor, savedMotion, info, onAction, onCancel }: AnimationBodyProps) {
  // A button was pressed, and the backend has not answered yet.
  const [busy, setBusy] = useState(false);
  const [open3d, setOpen3d] = useState(false);
  const [showVideo, setShowVideo] = useState(false);
  // Open the 3D view by itself only when the card is finished while the user looks at it. After a
  // reload it shows a picture: a browser can only keep a few live 3D views.
  const wasRunning = useRef(info.state === "running");
  useEffect(() => {
    if (info.state === "done" && wasRunning.current) setOpen3d(true);
    wasRunning.current = info.state === "running";
  }, [info.state]);

  async function press(work: () => Promise<void>) {
    setBusy(true);
    await work();
    setBusy(false);
  }

  const video = info.steps.video?.outputUrl;
  const result = info.steps.animate?.outputUrl;
  const steps = STEPS.filter((step) => (savedMotion ? step.id === "rig" || step.id === "animate" : step.id !== "picture" || actor === "person"));
  const current = steps.findIndex((step) => step.id === info.step);
  // While the user checks the video, or when they want to see it again.
  const videoShown = video && (info.state === "check" || showVideo);

  return (
    <>
      <div className="text-sm font-medium whitespace-pre-wrap text-ink">{prompt}</div>

      {info.state === "done" && result ? (
        <div data-nodrag className="branch-animation mt-3 overflow-hidden rounded-[10px] bg-frame">
          <ModelPreview url={result} alt={prompt} open={open3d} onToggle={() => setOpen3d(!open3d)} style={{ width: "100%", height: open3d ? 420 : 288 }} />
        </div>
      ) : (
        <ol className="m-0 mt-3 flex list-none flex-col gap-1.5 p-0">
          {steps.map((step, index) => {
            const done = index < current || (step.id === info.step && info.state === "check");
            const active = !done && step.id === info.step;
            const failed = active && info.state === "failed";
            return (
              <li key={step.id} className={`flex items-center gap-2 text-[13px] ${active ? "text-ink" : done ? "text-ink-2" : "text-ink-3"}`}>
                {done ? (
                  <Check size={14} strokeWidth={1.5} className="shrink-0 text-success" />
                ) : failed ? (
                  <CircleAlert size={14} strokeWidth={1.5} className="shrink-0 text-danger" />
                ) : active ? (
                  <LoaderCircle size={14} strokeWidth={1.5} className="shrink-0 animate-spin" />
                ) : (
                  <Circle size={14} strokeWidth={1.5} className="shrink-0" />
                )}
                {step.label}
              </li>
            );
          })}
        </ol>
      )}

      {info.state === "running" && <StepProgress info={info} busy={busy} onCancel={() => press(() => onCancel(info.step))} />}

      {info.state === "failed" && (
        <div className="mt-3">
          <div className="text-xs text-danger">{info.error}</div>
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" onClick={() => press(() => onAction("retry"))} disabled={busy} className={btn("secondary", "xs")}>
              <RotateCcw size={14} strokeWidth={1.5} />
              Try again
            </button>
            {/* The motion could not be read from this video: another video can help. */}
            {video && (
              <button type="button" onClick={() => press(() => onAction("new-video"))} disabled={busy} className={btn("ghost", "xs")}>
                Make a new video
              </button>
            )}
          </div>
        </div>
      )}

      {videoShown && (
        <div data-nodrag className="mt-3 overflow-hidden rounded-[10px] bg-frame">
          <Media url={video} kind="video" mode="full" alt={prompt} style={{ display: "block", width: "100%", height: "auto" }} />
        </div>
      )}
      {info.state === "check" && (
        <>
          <p className="mt-2 mb-0 text-xs text-ink-3">{actor === "person" ? "Your model will move like this person." : "The model will move like this."} Is the whole body in view, and is the movement right?</p>
          <div className="mt-2 flex justify-end gap-2">
            <button type="button" onClick={() => press(() => onAction("new-video"))} disabled={busy} title="Make another video with the same text" className={btn("ghost", "xs")}>
              <RotateCcw size={14} strokeWidth={1.5} />
              Try again
            </button>
            <button type="button" onClick={() => press(() => onAction("use-video"))} disabled={busy} className={btn("primary", "xs")}>
              Use this video
            </button>
          </div>
        </>
      )}

      {info.state !== "check" && (video || result) && (
        <div className="mt-2 flex flex-wrap justify-end gap-2">
          {video && (
            <button type="button" onClick={() => setShowVideo(!showVideo)} aria-expanded={showVideo} className={btn("ghost", "xs")}>
              <Film size={14} strokeWidth={1.5} />
              {showVideo ? "Hide video" : "Show video"}
            </button>
          )}
          {result && (
            <a href={result} download className={`${btn("secondary", "xs")} no-underline`}>
              <Download size={14} strokeWidth={1.5} />
              Download
            </a>
          )}
          {result && <FbxButton jobId={info.steps.animate!.jobId} look={btn("secondary", "xs")} iconSize={14} />}
        </div>
      )}
    </>
  );
}

// The bar of the running step. The last step takes a few seconds in the backend and cannot be cancelled.
function StepProgress({ info, busy, onCancel }: { info: AnimationInfo; busy: boolean; onCancel: () => void }) {
  const progress = info.steps[info.step]?.progress ?? null;
  const { text, percent } = describeProgress(progress);
  const started = Boolean(info.steps[info.step]);
  return (
    <div className="mt-3 rounded-[10px] bg-frame p-2.5">
      <div className="h-1.5 overflow-hidden rounded-full bg-line">
        <div className={`h-full rounded-full bg-primary ${percent === null ? "w-1/3 animate-pulse" : ""}`} style={percent === null ? undefined : { width: `${percent}%` }} />
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span className="min-w-0 flex-1 text-xs text-ink-2">{started ? text : "Starting..."}</span>
        {started && info.step !== "animate" && progress?.state !== "finishing" && (
          <button type="button" onClick={onCancel} disabled={busy} className={btn("ghost", "xs")}>
            {busy ? "Cancelling..." : "Cancel"}
          </button>
        )}
      </div>
    </div>
  );
}
