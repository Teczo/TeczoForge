import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ArrowLeft, Check, Circle, CircleAlert, Download, LoaderCircle, PersonStanding, Repeat } from "lucide-react";
import { defaultValues, describeProgress, ImageBox, toInputs } from "./Generate";
import type { Preset, Progress } from "./Generate";
import FbxButton from "./FbxButton";
import Media from "./Media";
import PresetBadges, { confirmResearchOnly, formatSeconds } from "./PresetBadges";
import { loadPresets } from "./SendToMenu";
import { Badge, btn, Button, Card, EmptyState, ICON, Input, LABEL, Loading, Notice, PAGE, PageHeader, SECTION_TITLE, Tabs, Textarea } from "./ui";

// The Animate page (FRG-135): #/animate/<job id of a rigged character>.
// Left: the character, and later the animated character. Right: two ways to give it a motion.
// - Use a saved motion: tick one or more finished motions, then Animate.
// - Make a new motion: a text becomes a video, the user checks the video, then it becomes a motion
//   and the animated character.
// Every step is a normal job (video and motion in ComfyUI, animate in the backend), so each result is
// in the Gallery, also when this page is closed. The page only starts the next step while it is open.

// Same limits as the backend (backend/src/animate.ts and backend/src/presets.ts).
const MAX_CLIPS = 10;
const MAX_CLIP_NAME = 40;
const CLIP_NAME = /^[A-Za-z0-9_]{1,40}$/;
const MAX_PROMPT = 2000;
const MAX_MOTION_TITLE = 60;

// The most jobs GET /api/jobs gives at once.
const MOTION_LIMIT = 200;
const PROGRESS_INTERVAL_MS = 1500;

const DEFAULT_VIDEO_PRESET = "image-to-video-fast";
// A good motion needs the whole body and a still camera, so this is added to every video prompt.
const PROMPT_ENDING = "The whole body stays in view. Static camera, the camera does not move.";

const OFFLINE = "Could not reach the backend. Make sure it is running, then try again.";

// One job, as GET /api/jobs/<id> returns it. Only the parts this page uses.
type Job = {
  id: string;
  status: "draft" | "queued" | "running" | "done" | "failed" | "cancelled";
  inputs: Record<string, unknown>;
  imageUrl: string | null;
  error: string | null;
  createdAt: string;
  progress?: Progress | null;
  warning?: string;
  inputFiles?: string[]; // Kept start pictures, for example "data/inputs/<name>".
  sourceJobId?: string;
  projectId?: string;
  title?: string;
  rig?: { bones: number };
  motion?: { seconds: number };
};

type Clip = { motionJobId: string; name: string };

// The three steps of "Make a new motion". "Use a saved motion" has only the last one.
type Step = "video" | "motion" | "animate";
// The step that is running, or that failed (then error is set).
type Run = { step: Step; progress: Progress | null; error: string | null };

// ---- Talking to the backend ----

// Ask the backend, and return its answer. Throws an Error with a message for the user.
async function ask<T>(url: string, body?: unknown, method = "POST"): Promise<T> {
  const options = body === undefined ? {} : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const response = await fetch(url, options).catch(() => null);
  const answer = await response?.json().catch(() => null);
  if (!response || !answer) throw new Error(OFFLINE);
  if (!response.ok) throw new Error(answer.error ?? "Something went wrong. Please try again.");
  return answer;
}

// Follow a job until it is finished. Returns null if the page was closed meanwhile.
async function followJob(jobId: string, onUpdate: (job: Job) => void, isClosed: () => boolean): Promise<Job | null> {
  while (!isClosed()) {
    const response = await fetch(`/api/jobs/${jobId}`).catch(() => null);
    // No answer: the backend may be starting again. Missing one update is fine.
    const job: Job | null = (await response?.json().catch(() => null)) ?? null;
    if (isClosed()) return null;
    if (response && job) {
      if (!response.ok) throw new Error(job.error ?? "Could not follow the job.");
      if (job.status === "done" && job.imageUrl) return job;
      if (job.status === "cancelled") throw new Error("This step was cancelled.");
      if (job.status !== "queued" && job.status !== "running") throw new Error(job.error ?? "This step failed.");
      onUpdate(job);
    }
    await new Promise((resolve) => setTimeout(resolve, PROGRESS_INTERVAL_MS));
  }
  return null;
}

// The picture a character was made from: its name in data/inputs, and the job that made the picture.
type Picture = { name: string; sourceJobId?: string };

// Go back from the rigged model to the 3D model it was made from (sourceJobId). That job keeps its
// start picture (inputFiles). null if there is none: then the page asks for a picture.
async function findPicture(rig: Job): Promise<Picture | null> {
  let job = rig;
  // A rigged model can be rigged again, so there can be more than one step. 5 is more than enough.
  for (let step = 0; step < 5; step++) {
    const file = job.inputFiles?.find((name) => /\.(png|jpe?g|webp)$/i.test(name));
    if (file) return { name: file.replace(/^data\/inputs\//, ""), sourceJobId: job.sourceJobId };
    if (!job.sourceJobId) return null;
    try {
      job = await ask<Job>(`/api/jobs/${job.sourceJobId}`);
    } catch {
      return null;
    }
  }
  return null;
}

// ---- Names and prompts ----

// A clip name from any text: only letters, digits and _. "Walk slowly" becomes "Walk_slowly".
function clipNameFrom(text: string): string {
  const name = text.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_/, "").slice(0, MAX_CLIP_NAME).replace(/_$/, "");
  return name || "Motion";
}

// The same name, with _2, _3, ... if another clip has it already. Capital letters do not count.
function freeName(name: string, clips: Clip[]): string {
  const used = new Set(clips.map((clip) => clip.name.toLowerCase()));
  let free = name;
  for (let n = 2; used.has(free.toLowerCase()); n++) free = `${name.slice(0, MAX_CLIP_NAME - 3)}_${n}`;
  return free;
}

// Why this clip name cannot be used, or null.
function nameProblem(clip: Clip, clips: Clip[]): string | null {
  if (!CLIP_NAME.test(clip.name)) return `Use 1 to ${MAX_CLIP_NAME} letters, digits or _.`;
  const same = clips.filter((other) => other.name.toLowerCase() === clip.name.toLowerCase());
  return same.length > 1 ? "Two clips have this name. Each clip needs its own name." : null;
}

function videoPrompt(text: string): string {
  const action = text.trim();
  if (!action) return "";
  return `${action}${/[.!?]$/.test(action) ? "" : "."} ${PROMPT_ENDING}`;
}

function motionName(job: Job): string {
  return job.title ?? "No name yet";
}

// ---- The page ----

export default function AnimatePage({ rigJobId }: { rigJobId: string }) {
  const [rig, setRig] = useState<Job | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [picture, setPicture] = useState<Picture | null | undefined>(undefined); // undefined: still looking.
  const [asset, setAsset] = useState<RigAsset | null>(null); // The game asset this character is for, if any.
  const [motions, setMotions] = useState<Job[] | null>(null);
  const [motionsError, setMotionsError] = useState<string | null>(null);
  const [presets, setPresets] = useState<Preset[] | null>(null);

  const [mode, setMode] = useState<"saved" | "new">("saved");
  const [chosen, setChosen] = useState<Clip[]>([]); // The ticked motions, in the order they were ticked.

  // "Make a new motion"
  const [text, setText] = useState("");
  const [editedPrompt, setEditedPrompt] = useState<string | null>(null); // null: the prompt follows the text.
  const [presetId, setPresetId] = useState(DEFAULT_VIDEO_PRESET);
  const [video, setVideo] = useState<Job | null>(null);
  const [motion, setMotion] = useState<Job | null>(null);

  const [run, setRun] = useState<Run | null>(null);
  const [starting, setStarting] = useState(false); // From the click until the first step runs.
  const [warning, setWarning] = useState<string | null>(null);
  const [result, setResult] = useState<{ job: Job; clips: Clip[] } | null>(null);
  const lastClips = useRef<Clip[]>([]); // For "Try again" on the last step.
  const videoText = useRef(""); // The text the video was made with. The text box can change after that.

  // The steps stop when the page is closed. (Set to false again here: in development React mounts twice.)
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);

  // Load the character, then find the picture it was made from.
  useEffect(() => {
    let stale = false;
    async function load() {
      try {
        const job = await ask<Job>(`/api/jobs/${encodeURIComponent(rigJobId)}`);
        if (stale) return;
        if (job.status !== "done" || !job.imageUrl) return setLoadError("This job has no finished 3D model.");
        if (!job.rig) return setLoadError('This 3D model has no skeleton. Rig it first with "Rig this model".');
        setRig(job);
        // Without an answer the page still works, only without "Use for this asset".
        ask<{ asset: RigAsset | null }>(`/api/games/asset-of-rig/${job.id}`)
          .then((answer) => !stale && setAsset(answer.asset))
          .catch(() => {});
        const found = await findPicture(job);
        if (!stale) setPicture(found);
      } catch (error) {
        if (!stale) setLoadError((error as Error).message);
      }
    }
    load();
    return () => {
      stale = true;
    };
  }, [rigJobId]);

  // The motions of all projects: one motion can be used on many characters.
  async function loadMotions() {
    try {
      const answer = await ask<{ jobs: Job[] }>(`/api/jobs?status=done&motion=1&limit=${MOTION_LIMIT}`);
      setMotions(answer.jobs.filter((job) => job.imageUrl));
      setMotionsError(null);
    } catch (error) {
      setMotionsError((error as Error).message);
    }
  }
  useEffect(() => {
    loadMotions();
    loadPresets().then(setPresets);
  }, []);

  const videoPresets = (presets ?? []).filter((p) => p.type === "video" && p.inputs.some((input) => input.kind === "image"));
  const videoPreset = videoPresets.find((p) => p.id === presetId) ?? videoPresets[0];
  const motionPreset = presets?.find((p) => p.type === "motion" && p.inputs.some((input) => input.kind === "video"));
  const prompt = editedPrompt ?? videoPrompt(text);
  const busy = starting || (run !== null && !run.error);

  // ---- The steps ----

  // Start a job and follow it. Returns the finished job. Returns null if it failed (run then has the
  // message) or if the page was closed.
  async function runStep(step: Step, url: string, body: unknown): Promise<Job | null> {
    setRun({ step, progress: null, error: null });
    try {
      const started = await ask<{ jobId: string; warning?: string }>(url, body);
      if (started.warning) setWarning(started.warning);
      const job = await followJob(started.jobId, (update) => setRun({ step, progress: update.progress ?? null, error: null }), () => closed.current);
      if (job) setRun(null);
      return job;
    } catch (error) {
      if (!closed.current) setRun({ step, progress: null, error: (error as Error).message });
      return null;
    }
  }

  // Step 1: the video. Then the page stops, so the user can check it. No seed is sent, so the
  // backend picks a new one each time and "Try again" makes a different video.
  async function makeVideo() {
    if (!videoPreset || !picture) return;
    setStarting(true);
    const allowed = await confirmResearchOnly(videoPreset);
    setStarting(false);
    if (!allowed) return;
    setWarning(null);
    setVideo(null);
    setMotion(null);
    videoText.current = text.trim();
    const values = defaultValues(videoPreset);
    for (const input of videoPreset.inputs) {
      if (input.kind === "image") values[input.key] = picture.name;
    }
    const promptInput = videoPreset.inputs.find((input) => input.kind === "text" && !input.options);
    if (promptInput) values[promptInput.key] = prompt;
    const job = await runStep("video", "/api/jobs", {
      presetId: videoPreset.id,
      inputs: toInputs(videoPreset, values),
      sourceJobId: picture.sourceJobId,
      projectId: rig?.projectId || undefined,
    });
    if (job) setVideo(job);
  }

  // Step 2: the motion from the video. Step 3 follows by itself.
  async function makeMotion() {
    const videoInput = motionPreset?.inputs.find((input) => input.kind === "video");
    if (!motionPreset || !videoInput || !video) return;
    const job = await runStep("motion", "/api/jobs", {
      presetId: motionPreset.id,
      inputs: { [videoInput.key]: video.imageUrl!.replace(/^\/api\/outputs\//, "") },
      sourceJobId: video.id,
    });
    if (!job) return;
    setMotion(job);
    // Name the motion after the text, so it can be found in the list. Without a name it still works.
    await ask(`/api/jobs/${job.id}/title`, { title: videoText.current.slice(0, MAX_MOTION_TITLE).trim() }, "PATCH").catch(() => {});
    if (closed.current) return;
    loadMotions();
    await animate([{ motionJobId: job.id, name: clipNameFrom(videoText.current) }]);
  }

  // Step 3: put the motions on the character (FRG-134).
  async function animate(clips: Clip[]) {
    lastClips.current = clips;
    const job = await runStep("animate", "/api/animate", { rigJobId, clips });
    if (job) setResult({ job, clips });
  }

  function tryAgain(step: Step) {
    if (step === "video") makeVideo();
    else if (step === "motion") makeMotion();
    else animate(lastClips.current);
  }

  // "Animate again": back to the choices, with the character on the left.
  function startAgain() {
    setResult(null);
    setRun(null);
    setWarning(null);
    setVideo(null);
    setMotion(null);
  }

  function changeMode(next: "saved" | "new") {
    setMode(next);
    setRun(null); // An old error belongs to the other choice.
  }

  // ---- What to show ----

  if (loadError) {
    return (
      <main className={PAGE}>
        <PageHeader title="Animate" />
        <Notice tone="danger">{loadError}</Notice>
        <p>
          <a className={btn()} href="#/gallery">
            <ArrowLeft {...ICON} /> Back to gallery
          </a>
        </p>
      </main>
    );
  }
  if (!rig) {
    return (
      <main className={PAGE}>
        <PageHeader title="Animate" />
        <Loading>Loading the character...</Loading>
      </main>
    );
  }

  const shownUrl = (result?.job ?? rig).imageUrl!;

  return (
    <main className={PAGE}>
      <PageHeader title="Animate">
        <a className={btn()} href={`#/gallery/${rig.id}`}>
          <ArrowLeft {...ICON} /> Back to gallery
        </a>
      </PageHeader>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
        <Card className="p-4 lg:sticky lg:top-[calc(var(--header-h)+16px)]">
          <div className="mb-3 flex items-center gap-2">
            <h2 className={SECTION_TITLE}>{result ? "Animated character" : "Character"}</h2>
            {!result && <Badge tone="special">Rigged</Badge>}
          </div>
          <div className="aspect-square max-h-[70vh] w-full">
            <Media key={shownUrl} url={shownUrl} kind="3d" mode="full" alt={result ? "The animated character" : "The rigged character"} />
          </div>
        </Card>

        <Card className="p-4">
          {warning && (
            <Notice tone="warning" className="mb-4">
              Warning: {warning}
            </Notice>
          )}
          {result ? (
            <ResultPanel job={result.job} clips={result.clips} asset={asset} onAgain={startAgain} />
          ) : (
            <>
              <Tabs
                label="Where the motion comes from"
                items={[
                  { value: "saved", label: "Use a saved motion" },
                  { value: "new", label: "Make a new motion" },
                ]}
                value={mode}
                onChange={changeMode}
                disabled={busy}
              />
              <div className="mt-4">
                {mode === "saved" ? (
                  <>
                    <SavedMotions motions={motions} error={motionsError} chosen={chosen} disabled={busy} onChange={setChosen} />
                    {run && (
                      <ul className="m-0 mt-4 list-none p-0">
                        <StepRow label="Animate" step="animate" run={run} done={false} onTryAgain={tryAgain} />
                      </ul>
                    )}
                    <Button
                      variant="primary"
                      className="mt-4 w-full"
                      disabled={busy || chosen.length === 0 || chosen.some((clip) => nameProblem(clip, chosen))}
                      onClick={() => animate(chosen)}
                    >
                      <PersonStanding {...ICON} /> {busy ? "Animating..." : "Animate"}
                    </Button>
                  </>
                ) : (
                  <>
                    {(run || video) && (
                      <ul className="m-0 mb-4 list-none space-y-3 border-b border-line p-0 pb-4">
                        <StepRow label="1. Make the video" step="video" run={run} done={video !== null} onTryAgain={tryAgain} />
                        <StepRow label="2. Get the motion" step="motion" run={run} done={motion !== null} onTryAgain={tryAgain} />
                        <StepRow label="3. Animate the character" step="animate" run={run} done={false} onTryAgain={tryAgain} />
                      </ul>
                    )}
                    {busy && (
                      <p className="m-0 mb-4 text-[13px] text-ink-3">
                        Keep this page open. If you leave, the next step does not start, but finished steps stay in the Gallery.
                      </p>
                    )}
                    {video && (
                      <VideoCheck
                        video={video}
                        // The motion failed: "Try again" is on that step. A new video is the other way out.
                        motionFailed={run?.step === "motion" && run.error !== null}
                        locked={busy || motion !== null}
                        canUse={motionPreset !== undefined}
                        onUse={makeMotion}
                        onTryAgain={makeVideo}
                      />
                    )}
                    {!motion && (
                      <NewMotionForm
                        text={text}
                        onText={setText}
                        prompt={prompt}
                        edited={editedPrompt !== null}
                        onPrompt={setEditedPrompt}
                        picture={picture}
                        onPicture={(name) => setPicture({ name })}
                        presets={videoPresets}
                        preset={videoPreset}
                        presetsLoaded={presets !== null}
                        onPreset={setPresetId}
                        disabled={busy}
                        showStart={!video && !(run?.step === "video" && run.error)}
                        onStart={makeVideo}
                      />
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </Card>
      </div>
    </main>
  );
}

// ---- Use a saved motion ----

type SavedMotionsProps = {
  motions: Job[] | null;
  error: string | null;
  chosen: Clip[];
  disabled: boolean;
  onChange: (clips: Clip[]) => void;
};
function SavedMotions({ motions, error, chosen, disabled, onChange }: SavedMotionsProps) {
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!motions) return <Loading>Loading the motions...</Loading>;
  if (motions.length === 0) {
    return <EmptyState icon={<PersonStanding {...ICON} />} title="No motions yet" text='Make one with "Make a new motion", or press "Get motion" on a video in the Gallery.' />;
  }

  function toggle(job: Job) {
    if (chosen.some((clip) => clip.motionJobId === job.id)) onChange(chosen.filter((clip) => clip.motionJobId !== job.id));
    else onChange([...chosen, { motionJobId: job.id, name: freeName(clipNameFrom(job.title ?? ""), chosen) }]);
  }

  return (
    <>
      <p className="m-0 mb-3 text-[13px] text-ink-2">Tick one or more motions. Each one becomes a clip in the same file. At most {MAX_CLIPS}.</p>
      <ul className="m-0 max-h-[50vh] list-none space-y-2 overflow-y-auto p-0">
        {motions.map((job) => {
          const clip = chosen.find((c) => c.motionJobId === job.id);
          const problem = clip && nameProblem(clip, chosen);
          return (
            <li key={job.id} className={`rounded-[10px] border p-2 ${clip ? "border-line-strong bg-hover/40" : "border-line"}`}>
              <label className="flex cursor-pointer items-center gap-3">
                <input type="checkbox" checked={clip !== undefined} disabled={disabled || (!clip && chosen.length >= MAX_CLIPS)} onChange={() => toggle(job)} />
                <span className="h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-frame">
                  <Media url={job.imageUrl!} kind="3d" mode="thumbnail" alt={motionName(job)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-sm ${job.title ? "text-ink" : "text-ink-3"}`}>{motionName(job)}</span>
                  <span className="block text-xs text-ink-3">{new Date(job.createdAt).toLocaleString()}</span>
                </span>
                {job.motion && <Badge tone="info">{job.motion.seconds.toFixed(1)} s</Badge>}
              </label>
              {clip && (
                <label className="mt-2 block">
                  <span className={LABEL}>Clip name</span>
                  <Input
                    value={clip.name}
                    maxLength={MAX_CLIP_NAME}
                    disabled={disabled}
                    onChange={(event) => onChange(chosen.map((c) => (c === clip ? { ...c, name: event.target.value } : c)))}
                  />
                  {problem && <span className="mt-1 block text-[13px] text-danger">{problem}</span>}
                </label>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

// ---- Make a new motion ----

type NewMotionFormProps = {
  text: string;
  onText: (text: string) => void;
  prompt: string;
  edited: boolean; // The user changed the full prompt, so it no longer follows the text.
  onPrompt: (prompt: string | null) => void;
  picture: Picture | null | undefined;
  onPicture: (name: string) => void;
  presets: Preset[];
  preset: Preset | undefined;
  presetsLoaded: boolean;
  onPreset: (id: string) => void;
  disabled: boolean;
  showStart: boolean; // Not while a video is shown or failed: then "Try again" makes the next one.
  onStart: () => void;
};
function NewMotionForm(props: NewMotionFormProps) {
  const { text, prompt, edited, picture, preset, presets, disabled } = props;
  const [changing, setChanging] = useState(false); // "Change" was pressed on the picture.

  if (props.presetsLoaded && !preset) return <Notice tone="warning">There is no video preset with a start picture, so a new motion cannot be made here.</Notice>;

  return (
    <div className="space-y-4">
      <label className="block">
        <span className={LABEL}>What should the character do?</span>
        <Textarea rows={2} value={text} maxLength={500} disabled={disabled} onChange={(event) => props.onText(event.target.value)} placeholder="For example: He waves with his right hand" />
      </label>

      <div>
        <span className={LABEL}>Start picture</span>
        {picture === undefined ? (
          <Loading>Looking for the picture of this character...</Loading>
        ) : picture && !changing ? (
          <div className="flex items-center gap-3">
            <img src={`/api/inputs/${encodeURIComponent(picture.name)}`} alt="Start picture" className="h-24 w-24 rounded-[10px] bg-frame object-contain" />
            <Button size="sm" disabled={disabled} onClick={() => setChanging(true)}>
              Change
            </Button>
          </div>
        ) : (
          <>
            {!picture && <p className="m-0 mb-2 text-[13px] text-ink-2">The picture this character was made from was not found. Choose a picture of the character.</p>}
            <ImageBox
              input={{ key: "animate-picture", label: "Start picture", kind: "image" }}
              value=""
              disabled={disabled}
              onChange={(name) => {
                if (!name) return; // The upload has just started.
                props.onPicture(name);
                setChanging(false);
              }}
            />
            {picture && (
              <Button size="sm" variant="ghost" onClick={() => setChanging(false)}>
                Keep the old picture
              </Button>
            )}
          </>
        )}
        <p className="m-0 mt-2 text-[13px] text-ink-3">A picture where the person stands normally works best.</p>
      </div>

      <label className="block">
        <span className={LABEL}>Full video prompt</span>
        <Textarea rows={4} value={prompt} maxLength={MAX_PROMPT} disabled={disabled} onChange={(event) => props.onPrompt(event.target.value)} placeholder="Made from your text. You can change it here." />
      </label>
      {edited && (
        <Button size="sm" variant="ghost" disabled={disabled} onClick={() => props.onPrompt(null)}>
          Make the prompt from my text again
        </Button>
      )}

      <div>
        <label className="block">
          <span className={LABEL}>Video preset</span>
          <select
            className="h-9 w-full cursor-pointer rounded-[10px] border border-line bg-card px-3 text-sm text-ink outline-none hover:border-line-strong focus:border-accent focus:ring-3 focus:ring-focus-ring disabled:cursor-not-allowed disabled:opacity-60"
            value={preset?.id ?? ""}
            disabled={disabled}
            onChange={(event) => props.onPreset(event.target.value)}
          >
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {preset && (
          <div className="preset-facts">
            <PresetBadges preset={preset} />
            {preset.estimatedSeconds && <span>Usually takes {formatSeconds(preset.estimatedSeconds)}.</span>}
          </div>
        )}
      </div>

      {props.showStart && (
        <Button variant="primary" className="w-full" disabled={disabled || !picture || !preset || !text.trim() || !prompt.trim()} onClick={props.onStart}>
          Make the video
        </Button>
      )}
    </div>
  );
}

// The finished video. A bad video gives a bad motion, so the user looks at it before the next step.
type VideoCheckProps = {
  video: Job;
  motionFailed: boolean;
  locked: boolean; // The next steps are running, or the motion is done.
  canUse: boolean; // There is a preset that makes a motion from a video.
  onUse: () => void;
  onTryAgain: () => void;
};
function VideoCheck({ video, motionFailed, locked, canUse, onUse, onTryAgain }: VideoCheckProps) {
  return (
    <div className="mb-4 border-b border-line pb-4">
      <div className="overflow-hidden rounded-[10px] bg-frame">
        <Media key={video.imageUrl} url={video.imageUrl!} kind="video" mode="full" alt="The new video" style={{ display: "block", width: "100%", maxHeight: 420 }} />
      </div>
      {!locked && (
        <>
          <p className="mt-3 mb-3 text-[13px] text-ink-2">
            {motionFailed
              ? "If the motion fails again, make a new video. You can change the text or the picture below first."
              : "Is the whole body in view, and is the movement right? If not, try again. You can change the text or the picture below first."}
          </p>
          <div className="flex flex-wrap gap-2">
            {!motionFailed && (
              <Button variant="primary" disabled={!canUse} onClick={onUse}>
                <Check {...ICON} /> Use this video
              </Button>
            )}
            <Button onClick={onTryAgain}>
              <Repeat {...ICON} /> {motionFailed ? "Make a new video" : "Try again"}
            </Button>
          </div>
          {!canUse && <p className="m-0 mt-2 text-[13px] text-danger">There is no preset that makes a motion from a video.</p>}
        </>
      )}
    </div>
  );
}

// ---- Shared parts ----

// One step: waiting, running (with its progress), done, or failed with "Try again" for this step only.
type StepRowProps = { label: string; step: Step; run: Run | null; done: boolean; onTryAgain: (step: Step) => void };
function StepRow({ label, step, run, done, onTryAgain }: StepRowProps) {
  const current = run?.step === step ? run : null;
  const failed = current !== null && current.error !== null;

  let icon: ReactNode = <Circle {...ICON} className="text-ink-3" />;
  if (failed) icon = <CircleAlert {...ICON} className="text-danger" />;
  else if (current) icon = <LoaderCircle {...ICON} className="animate-spin text-ink" />;
  else if (done) icon = <Check {...ICON} className="text-success" />;

  // The animate step runs in the backend, not in ComfyUI, and has no percentage.
  const progress = step === "animate" ? { text: "Putting the motion on the character...", percent: null } : describeProgress(current?.progress ?? null);

  return (
    <li className="flex gap-2.5">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className={`text-sm ${current || done ? "text-ink" : "text-ink-3"}`}>{label}</div>
        {current && !failed && (
          <>
            <div className="text-[13px] text-ink-2">{progress.text}</div>
            {progress.percent !== null && (
              <div className="progress-bar mt-2">
                <div style={{ width: `${progress.percent}%` }} />
              </div>
            )}
          </>
        )}
        {failed && (
          <>
            <div className="mb-2 text-[13px] wrap-anywhere text-danger">{current!.error}</div>
            <Button size="sm" onClick={() => onTryAgain(step)}>
              <Repeat {...ICON} /> Try again
            </Button>
          </>
        )}
      </div>
    </li>
  );
}

// The game asset this character is for (FRG-137), as GET /api/games/asset-of-rig/<job id> returns it.
type RigAsset = { gameId: string; id: string; assetId: string; gameName: string };

// "Use for this asset" (FRG-137): the export of the game then uses this animated character.
// Shows nothing if the character is not for a game asset that needs an animation.
function UseForAsset({ jobId, asset }: { jobId: string; asset: RigAsset | null }) {
  const [state, setState] = useState<"ready" | "saving" | "used">("ready");
  const [error, setError] = useState<string | null>(null);
  if (!asset) return null;

  async function use() {
    setState("saving");
    setError(null);
    try {
      await ask(`/api/games/${asset!.gameId}/assets/${asset!.id}/animated`, { jobId });
      setState("used");
    } catch (problem) {
      setError((problem as Error).message);
      setState("ready");
    }
  }

  return (
    <div className="mt-4 rounded-xl border border-line p-3 text-sm text-ink-2">
      <div className="wrap-anywhere">
        This character is for <span className="font-medium text-ink">{asset.assetId}</span> in the game {asset.gameName}.
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {state === "used" ? (
          <span className="inline-flex items-center gap-1.5 text-success">
            <Check {...ICON} /> The game uses this animated character.
          </span>
        ) : (
          <Button variant="primary" onClick={use} disabled={state === "saving"}>
            {state === "saving" ? "Saving..." : "Use for this asset"}
          </Button>
        )}
        <a className={btn()} href={`#/games/${asset.gameId}`}>
          Back to the game
        </a>
      </div>
      {error && <div className="mt-2 text-[13px] wrap-anywhere text-danger">{error}</div>}
    </div>
  );
}

type ResultPanelProps = { job: Job; clips: Clip[]; asset: RigAsset | null; onAgain: () => void };

function ResultPanel({ job, clips, asset, onAgain }: ResultPanelProps) {
  return (
    <>
      <Notice tone="success">The animated character is ready. It is also in the Gallery.</Notice>
      <UseForAsset key={job.id} jobId={job.id} asset={asset} />
      <h2 className={`${SECTION_TITLE} mt-4 mb-2`}>{clips.length === 1 ? "1 clip" : `${clips.length} clips`} in this file</h2>
      <ul className="m-0 space-y-1 pl-5 text-sm wrap-anywhere text-ink-2">
        {clips.map((clip) => (
          <li key={clip.name}>{clip.name}</li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap gap-2">
        <a className={btn(asset ? "secondary" : "primary")} href={job.imageUrl!} download>
          <Download {...ICON} /> Download
        </a>
        <FbxButton jobId={job.id} />
        <Button onClick={onAgain}>
          <Repeat {...ICON} /> Animate again
        </Button>
        <a className={btn()} href={`#/gallery/${job.id}`}>
          Open in gallery
        </a>
      </div>
    </>
  );
}
