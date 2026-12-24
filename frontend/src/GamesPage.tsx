import { Fragment, useEffect, useRef, useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import { AlertTriangle, ArrowLeft, CheckCircle2, FileUp, Gamepad2, Hand, PersonStanding } from "lucide-react";
import Media, { ModelPreview, outputKind } from "./Media";
import BatchBar, { useActiveBatches } from "./BatchBar";
import EstimateView from "./Estimate";
import { Badge, btn, CARD, CARD_HOVER, EmptyState, FIELD, Loading, Modal, PageHeader } from "./ui";
import type { Tone } from "./ui";

// The Games section (FRG-67): the list of games as tiles, "Import game design (.md)" with a preview
// of the plan before anything is saved, and the detail page of one game with its assets.
// The file format is in docs/game-design-format.md. The backend checks it (backend/src/gameFile.ts)
// and saves it (backend/src/games.ts). Nothing is generated here: that is FRG-68.

const NO_BACKEND = "Could not reach the backend. Make sure it is running, then try again.";

// How often the game page loads the game again while something is being made (FRG-68).
const POLL_MS = 3000;

// The longest asset prompt (MAX_PROMPT_LENGTH in backend/src/games.ts).
const MAX_PROMPT_LENGTH = 2000;

// The biggest design file the backend reads (MAX_GAME_FILE_BYTES in backend/src/gameFile.ts).
const MAX_FILE_BYTES = 1024 * 1024;

type AssetStatus = "planned" | "generating" | "review" | "approved" | "external";
type StatusCounts = Record<AssetStatus, number>;

// One game, as GET /api/games returns it. Only the parts the page uses.
type GameTile = { id: string; name: string; code: string; dimension: string; pipeline: string; counts: StatusCounts };

// The checked plan, as POST /api/games/check returns it. Only the parts the page uses.
type PlanStep = { preset: string; prompt: string };
type PlannedAsset = { id: string; type: string; use: string; source: "forge" | "external"; needs: string[]; steps: PlanStep[] };
type GamePlan = {
  game: { code: string; name: string; dimension: string; pipeline: string; style: string; palette: string[] };
  concept: PlannedAsset;
  assets: PlannedAsset[];
};
type CheckAnswer = { ok: true; plan: GamePlan } | { ok: false; errors: string[] };

// One game with its assets, as GET /api/games/<id> returns it.
type GameAsset = {
  id: string;
  assetId: string;
  type: string;
  prompt: string;
  use: string;
  needs: string[];
  source: "forge" | "external";
  status: AssetStatus;
  removed: boolean;
  steps: { presetId: string; jobIds: string[]; approvedJobId: string | null }[];
  animatedJobId?: string; // The animated character of this asset (FRG-137).
};
type GameDetailAnswer = {
  game: GameTile & { style: string; palette: string[]; fileName: string | null };
  assets: GameAsset[];
};


// The asset types in the order of the format doc.
const TYPES = ["model", "texture", "sprite", "background", "ui", "icon", "music", "sfx"];

const NEED_LABELS: Record<string, string> = {
  rigging: "Rigging",
  animation: "Animation",
  transparent_bg: "Transparent background",
  tiling: "Tiling",
};

// The rig step of a character (FRG-137). The same preset as RIG_PRESET in backend/src/gameFile.ts.
const RIG_PRESET = "rig-skintokens";

// Needs TeczoForge can do itself (FRG-96, FRG-137), with the preset of their step and the step name.
// The same presets as NEED_PRESETS in backend/src/gameFile.ts. A need is only done by TeczoForge
// when the asset really has that step (the preset was installed at import), else it stays "by hand".
const NEED_STEPS: Record<string, { presetId: string; label: string }> = {
  tiling: { presetId: "texture-make-tileable", label: "Make tileable" },
  transparent_bg: { presetId: "image-remove-bg", label: "Remove background" },
  rigging: { presetId: RIG_PRESET, label: "Skeleton" },
  animation: { presetId: RIG_PRESET, label: "Skeleton" }, // After this step, Jaya animates it on the Animate page.
};

// The job of the approved rigged character of an asset with the need "animation", or null (FRG-137).
function rigToAnimate(asset: GameAsset): string | null {
  if (!asset.needs.includes("animation")) return null;
  return asset.steps.find((step) => step.presetId === RIG_PRESET)?.approvedJobId ?? null;
}

// The name of a step from its preset, for example "Remove background". null for other presets.
function needStepLabel(presetId: string): string | null {
  return Object.values(NEED_STEPS).find((step) => step.presetId === presetId)?.label ?? null;
}

const STATUS_STYLES: Record<AssetStatus, { label: string; tone: Tone }> = {
  planned: { label: "Planned", tone: "neutral" },
  generating: { label: "Generating", tone: "info" },
  review: { label: "Review", tone: "warning" },
  approved: { label: "Approved", tone: "success" },
  external: { label: "External", tone: "special" },
};

// The file chosen with "Import game design (.md)", read in the browser.
type ChosenFile = { fileName: string; text: string } | { fileName: string; error: string };

export default function GamesPage({ gameId }: { gameId: string | null }) {
  return gameId ? <GameDetail id={gameId} /> : <GamesList />;
}

// ---- The list of games, and the import ----

function GamesList() {
  const [games, setGames] = useState<GameTile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<ChosenFile | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    async function load() {
      try {
        const response = await fetch("/api/games");
        const body = await response.json().catch(() => null);
        if (!body) setError(NO_BACKEND);
        else if (!response.ok) setError(body.error ?? "Could not load the games.");
        else setGames(body.games);
      } catch {
        setError(NO_BACKEND);
      }
    }
    load();
  }, []);

  function chooseFile() {
    fileInputRef.current?.click();
  }

  // Read the chosen file as text. The backend checks it (see ImportPreview).
  async function onFileChosen(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = ""; // So choosing the same file again (after a fix) reads it again.
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setChosen({ fileName: file.name, error: "This file is too big. The limit is 1 MB." });
      return;
    }
    try {
      setChosen({ fileName: file.name, text: await file.text() });
    } catch {
      setChosen({ fileName: file.name, error: "Could not read this file." });
    }
  }

  return (
    <main className="mx-auto w-full max-w-6xl px-8 pt-8 pb-16">
      <PageHeader title="Games">
        <button type="button" onClick={chooseFile} className={btn("primary")}>
          <FileUp size={16} />
          Import game design (.md)
        </button>
        <input ref={fileInputRef} type="file" accept=".md,text/markdown" onChange={onFileChosen} className="hidden" />
      </PageHeader>

      {/* MongoDB offline: the backend's message. Import still checks a file, but cannot save it. */}
      {error && <p className="message warning">{error}</p>}
      {!games && !error && <Loading>Loading the games...</Loading>}
      {games && games.length === 0 && (
        <EmptyState icon={<Gamepad2 size={18} />} title="No games yet" text="Import a game design file to start one." />
      )}

      {games && games.length > 0 && (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-5">
          {games.map((game) => (
            <Tile key={game.id} game={game} />
          ))}
        </div>
      )}

      {chosen && (
        <ImportPreview
          chosen={chosen}
          onClose={() => setChosen(null)}
          onChooseAnother={chooseFile}
          onCreated={(id) => {
            setChosen(null);
            window.location.hash = `#/games/${id}`;
          }}
        />
      )}
    </main>
  );
}

// "12 of 24 approved". Every asset counts, also external ones: they are approved with "Mark as done
// by hand" (FRG-69). "· 1 by hand": external assets not marked yet.
function approvedText(counts: StatusCounts): string {
  const all = counts.planned + counts.generating + counts.review + counts.approved + counts.external;
  const text = `${counts.approved} of ${all} approved`;
  return counts.external > 0 ? `${text} · ${counts.external} by hand` : text;
}

function Tile({ game }: { game: GameTile }) {
  return (
    <a
      href={`#/games/${game.id}`}
      title={`Open "${game.name}"`}
      className={`block overflow-hidden no-underline ${CARD} ${CARD_HOVER}`}
    >
      <div className="flex aspect-video items-center justify-center bg-frame">
        <Gamepad2 size={40} className="text-ink-3" />
      </div>
      <div className="px-4 pt-3 pb-4">
        <div className="flex items-center gap-2">
          <span className="truncate text-sm font-medium text-ink">{game.name}</span>
          <CodeChip code={game.code} />
        </div>
        <div className="mt-2 text-xs text-ink-2">{approvedText(game.counts)}</div>
        <div className="mt-1 text-xs text-ink-3">
          {game.dimension} · {game.pipeline}
        </div>
      </div>
    </a>
  );
}

function CodeChip({ code }: { code: string }) {
  return (
    <span className="shrink-0 rounded-md bg-hover px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink-2">{code}</span>
  );
}

// ---- The preview of an import ----

type ImportPreviewProps = {
  chosen: ChosenFile;
  onClose: () => void;
  onChooseAnother: () => void;
  onCreated: (gameId: string) => void;
};

// Shows the checked file before anything is saved. With errors: the list, and no Create button.
// When it is correct: counts per type, the asset table, a time estimate, and "Create game".
function ImportPreview({ chosen, onClose, onChooseAnother, onCreated }: ImportPreviewProps) {
  const [answer, setAnswer] = useState<CheckAnswer | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saveErrors, setSaveErrors] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);

  // Check the file. The time estimate loads by itself once the plan is known (EstimateView, FRG-76).
  useEffect(() => {
    setAnswer(null);
    setProblem(null);
    setSaveErrors(null);
    if ("error" in chosen) return;
    async function check(text: string) {
      try {
        const response = await fetch("/api/games/check", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fileName: chosen.fileName, text }),
        });
        const body = await response.json().catch(() => null);
        if (!body) setProblem(NO_BACKEND);
        else if (!response.ok) setProblem(body.error ?? "Could not check the file.");
        else setAnswer(body);
      } catch {
        setProblem(NO_BACKEND);
      }
    }
    check(chosen.text);
  }, [chosen]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function createGame() {
    if ("error" in chosen) return;
    setSaving(true);
    setSaveErrors(null);
    try {
      const response = await fetch("/api/games/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fileName: chosen.fileName, text: chosen.text }),
      });
      const body = await response.json().catch(() => null);
      if (!body) setSaveErrors([NO_BACKEND]);
      else if (response.ok && body.ok) onCreated(body.game.id);
      else setSaveErrors(body.errors ?? [body.error ?? "Could not save the game."]);
    } catch {
      setSaveErrors([NO_BACKEND]);
    } finally {
      setSaving(false);
    }
  }

  const error = "error" in chosen ? chosen.error : problem;
  const plan = answer?.ok ? answer.plan : null;

  return (
    <Modal title="Import game design" subtitle={chosen.fileName} onClose={onClose} size="lg">

        {error && <p className="message error">{error}</p>}
        {!error && !answer && <p className="text-sm text-ink-3">Checking the file...</p>}

        {answer && !answer.ok && <ErrorList title="This file has problems. Fix them in the file, then import it again." errors={answer.errors} />}

        {plan && (
          <>
            <div className="mb-5 flex items-center gap-2 text-sm text-success">
              <CheckCircle2 size={16} />
              The file is correct. Nothing is saved until you press Create game.
            </div>
            <PlanSummary plan={plan} />
            <TypeCounts assets={plan.assets} />
            <TimeEstimate plan={plan} />
            <PreviewTable assets={plan.assets} />
          </>
        )}

        {saveErrors && <ErrorList title="The game was not saved." errors={saveErrors} />}

        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={onChooseAnother}
            className={btn("secondary")}
          >
            Choose another file
          </button>
          <button
            type="button"
            onClick={onClose}
            className={btn("secondary")}
          >
            Cancel
          </button>
          {/* Only a correct file can be saved. */}
          {plan && (
            <button
              type="button"
              onClick={createGame}
              disabled={saving}
              className={`${btn("primary")} disabled:cursor-wait`}
            >
              {saving ? "Creating..." : "Create game"}
            </button>
          )}
        </div>
    </Modal>
  );
}

function ErrorList({ title, errors }: { title: string; errors: string[] }) {
  return (
    <div className="mb-4 rounded-xl border border-danger-line bg-danger-soft p-4">
      <div className="mb-2 flex items-center gap-2 text-sm font-medium text-danger">
        <AlertTriangle size={16} />
        {title}
      </div>
      <ul className="m-0 space-y-1 pl-6 text-sm text-danger">
        {errors.map((error, index) => (
          <li key={index}>{error}</li>
        ))}
      </ul>
    </div>
  );
}

function PlanSummary({ plan }: { plan: GamePlan }) {
  const { game } = plan;
  return (
    <div className="mb-5 rounded-xl border border-line bg-sidebar p-4">
      <div className="flex items-center gap-2">
        <span className="text-base font-medium text-ink">{game.name}</span>
        <CodeChip code={game.code} />
        <span className="text-xs text-ink-3">
          {game.dimension} · {game.pipeline}
        </span>
      </div>
      <p className="mt-2 mb-0 text-sm text-ink-2">{game.style}</p>
      <Palette colours={game.palette} />
    </div>
  );
}

function Palette({ colours }: { colours: string[] }) {
  if (colours.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-1.5">
      {colours.map((colour) => (
        <span key={colour} title={colour} className="h-5 w-5 rounded-md border border-line" style={{ backgroundColor: colour }} />
      ))}
    </div>
  );
}

function TypeCounts({ assets }: { assets: PlannedAsset[] }) {
  return (
    <div className="mb-5 flex flex-wrap gap-2">
      {TYPES.map((type) => {
        const count = assets.filter((asset) => asset.type === type).length;
        if (count === 0) return null;
        return (
          <span key={type} className="rounded-full border border-line bg-card px-3 py-1 text-xs text-ink-2">
            {count} {type}
          </span>
        );
      })}
      <span className="rounded-lg px-3 py-1.5 text-xs text-ink-3">+ concept art, made by TeczoForge</span>
    </div>
  );
}

// How long the generation will take: every step, plus the concept art, with the time estimate of
// estimate.ts (FRG-76): recent finished jobs, else estimatedSeconds in preset.json, else not known.
function TimeEstimate({ plan }: { plan: GamePlan }) {
  const stepsPerPreset = new Map<string, number>();
  for (const asset of [plan.concept, ...plan.assets]) {
    for (const step of asset.steps) stepsPerPreset.set(step.preset, (stepsPerPreset.get(step.preset) ?? 0) + 1);
  }
  return <EstimateView items={[...stepsPerPreset].map(([presetId, count]) => ({ presetId, count }))} />;
}

function PreviewTable({ assets }: { assets: PlannedAsset[] }) {
  return (
    <Table head={["Id", "Type", "Use", "Needs"]}>
      {assets.map((asset) => (
        <tr key={asset.id} className="border-t border-line align-top">
          <Cell mono>{asset.id}</Cell>
          <Cell>{asset.type}</Cell>
          <Cell>{asset.use}</Cell>
          <Cell>
            <Needs needs={asset.needs} external={asset.source === "external"} stepPresets={asset.steps.map((step) => step.preset)} />
          </Cell>
        </tr>
      ))}
    </Table>
  );
}

// ---- The detail page of one game ----

function GameDetail({ id }: { id: string }) {
  const [detail, setDetail] = useState<GameDetailAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  // "Generate all" makes a batch (FRG-75). Its bar shows here while it runs or is paused.
  const gameBatches = useActiveBatches().filter((batch) => batch.owner.type === "game" && batch.owner.id === id);

  async function load() {
    try {
      const response = await fetch(`/api/games/${encodeURIComponent(id)}`);
      const body = await response.json().catch(() => null);
      if (!body) setError(NO_BACKEND);
      else if (!response.ok) setError(body.error ?? "Could not load the game.");
      else {
        setDetail(body);
        setError(null);
      }
    } catch {
      setError(NO_BACKEND);
    }
  }

  useEffect(() => {
    setDetail(null);
    setError(null);
    load();
  }, [id]);

  // While something is being made, load the game again every few seconds, so the statuses
  // (generating -> review) and the concept pictures show up by themselves (FRG-68).
  const generating = detail?.assets.some((asset) => !asset.removed && asset.status === "generating") ?? false;
  useEffect(() => {
    if (!generating) return;
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [generating, id]);

  // Removed assets (after a re-import, FRG-72) are not shown. The concept art (type "reference",
  // FRG-68) is shown in step 1, not in the table.
  const concept = detail?.assets.find((asset) => asset.type === "reference" && !asset.removed);
  const assets = detail?.assets.filter((asset) => !asset.removed && asset.type !== "reference") ?? [];
  const counts = Object.fromEntries(Object.keys(STATUS_STYLES).map((status) => [status, 0])) as StatusCounts;
  for (const asset of assets) counts[asset.status] += 1;

  return (
    <main className="mx-auto w-full max-w-6xl px-8 pt-8 pb-16">
      <a href="#/games" className="mb-4 inline-flex items-center gap-1.5 text-sm text-ink-2 no-underline hover:text-ink">
        <ArrowLeft size={16} />
        Games
      </a>

      {error && <p className="message warning">{error}</p>}
      {!detail && !error && <p className="text-sm text-ink-3">Loading the game...</p>}

      {detail && (
        <>
          <div className="mb-6">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="m-0 text-[28px] leading-tight font-medium tracking-[-0.02em] text-ink">{detail.game.name}</h1>
              <CodeChip code={detail.game.code} />
              <span className="text-sm text-ink-3">
                {detail.game.dimension} · {detail.game.pipeline}
              </span>
            </div>
            <p className="mt-2 mb-0 max-w-3xl text-sm text-ink-2">{detail.game.style}</p>
            <Palette colours={detail.game.palette} />
            <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
              <span className="text-ink-2">{approvedText(counts)}</span>
              {(Object.keys(STATUS_STYLES) as AssetStatus[]).map((status) =>
                counts[status] > 0 ? (
                  <Badge key={status} tone={STATUS_STYLES[status].tone}>
                    {counts[status]} {STATUS_STYLES[status].label.toLowerCase()}
                  </Badge>
                ) : null,
              )}
            </div>
          </div>

          {gameBatches.map((batch) => (
            <BatchBar key={batch.id} batchId={batch.id} />
          ))}
          <GameSteps
            gameId={detail.game.id}
            projectName={detail.game.name}
            engine={detail.game.pipeline === "Unreal" ? "Unreal" : "Unity"}
            concept={concept}
            assets={assets}
            onChanged={load}
          />

          <Table head={["Id", "Type", "Use", "Needs", "Status"]}>
            {assets.map((asset) => (
              <Fragment key={asset.id}>
                <tr className="border-t border-line align-top">
                  <Cell mono>{asset.assetId}</Cell>
                  <Cell>{asset.type}</Cell>
                  <Cell>{asset.use}</Cell>
                  <Cell>
                    <Needs needs={asset.needs} external={asset.source === "external"} stepPresets={asset.steps.map((step) => step.presetId)} />
                  </Cell>
                  <Cell>
                    <StatusBadge status={asset.status} />
                  </Cell>
                </tr>
                {/* The results to review, and the actions (FRG-69). Nothing while the asset has no card. */}
                {(asset.source === "external" || asset.steps.some((step) => step.jobIds.length > 0)) && (
                  <tr>
                    <td colSpan={5} className="px-3 pb-4">
                      <AssetReview gameId={detail.game.id} asset={asset} onChanged={load} canEditPrompt />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </Table>
        </>
      )}
    </main>
  );
}

function StatusBadge({ status }: { status: AssetStatus }) {
  const style = STATUS_STYLES[status];
  return <Badge tone={style.tone}>{style.label}</Badge>;
}

// The needs of an asset. A need with a TeczoForge step (FRG-96: the asset has a step with its preset)
// is done by TeczoForge. Every other need gets the "to do by hand" note: someone does it by hand after
// the export. An external asset is made by hand as a whole.
// stepPresets: the preset ids of the asset's steps.
function Needs({ needs, external, stepPresets }: { needs: string[]; external: boolean; stepPresets: string[] }) {
  if (needs.length === 0 && !external) return <span className="text-ink-3">-</span>;
  const byForge = needs.filter((need) => NEED_STEPS[need] && stepPresets.includes(NEED_STEPS[need].presetId));
  const byHand = needs.filter((need) => !byForge.includes(need));
  const label = (need: string) => NEED_LABELS[need] ?? need;
  return (
    <div className="space-y-1">
      {external && <HandNote>To do by hand: not made by TeczoForge</HandNote>}
      {byForge.length > 0 && <div className="text-xs text-ink-3">By TeczoForge: {byForge.map(label).join(", ")}</div>}
      {byHand.length > 0 && <HandNote>To do by hand: {byHand.map(label).join(", ")}</HandNote>}
    </div>
  );
}

function HandNote({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-1.5 text-xs text-warning">
      <Hand size={13} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

// ---- Concept art first, then all asset cards (FRG-68) ----

// The answer of a step: what happened, and any problems.
type StepResult = { text: string; errors: string[] };

type GameStepsProps = {
  gameId: string;
  projectName: string;
  engine: "Unity" | "Unreal"; // Which export kit the game gets (FRG-141).
  concept: GameAsset | undefined;
  assets: GameAsset[];
  onChanged: () => void; // Load the game again.
};

// The three steps on the game page:
// 1. "Make concept art": 3 pictures in the game's style. Approve one (the same Approve as every asset, FRG-69).
// 2. "Create all asset cards": only after a concept is chosen. One board card per planned asset.
// 3. "Generate all": one batch of every Ready card of this game. It runs one card at a time (FRG-75).
function GameSteps({ gameId, projectName, engine, concept, assets, onChanged }: GameStepsProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<StepResult | null>(null);
  const [exportReport, setExportReport] = useState<ExportReport | null>(null);

  async function post(name: string, url: string, body?: unknown): Promise<Record<string, unknown> | null> {
    setBusy(name);
    setResult(null);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const answer = await response.json().catch(() => null);
      if (!answer) {
        setResult({ text: "", errors: [NO_BACKEND] });
        return null;
      }
      if (!response.ok) {
        setResult({ text: "", errors: [answer.error ?? "Something went wrong."] });
        return null;
      }
      return answer;
    } catch {
      setResult({ text: "", errors: [NO_BACKEND] });
      return null;
    } finally {
      setBusy(null);
      onChanged();
    }
  }

  async function makeConcept() {
    const answer = await post("concept", `/api/games/${gameId}/concept`);
    if (answer) setResult({ text: `Started ${answer.queued} concept picture(s).`, errors: answer.errors as string[] });
  }

  async function createCards() {
    const answer = await post("cards", `/api/games/${gameId}/cards`);
    if (answer) {
      setResult({ text: `Made ${answer.created} card(s) on the Board, in the project "${projectName}".`, errors: answer.errors as string[] });
    }
  }

  // "Export to Unity folder" (FRG-70), or Unreal (FRG-141): the backend writes the folder and answers with a report.
  async function exportGame() {
    setExportReport(null);
    const answer = await post("export", `/api/games/${gameId}/export`);
    if (answer) setExportReport(answer as unknown as ExportReport);
  }

  async function generateAll() {
    const answer = await post("generate", `/api/games/${gameId}/generate`);
    if (answer) {
      const text =
        answer.queued === 0 ? "No Ready cards to start." : `Started a batch of ${answer.queued} card(s). They run one at a time; pause it in the bar above.`;
      setResult({ text, errors: answer.errors as string[] });
    }
  }

  const conceptChosen = concept?.status === "approved";
  const conceptRunning = concept?.status === "generating";
  const plannedCount = assets.filter((asset) => asset.status === "planned").length;
  const hasCards = [concept, ...assets].some((asset) => asset?.steps.some((step) => step.jobIds.length > 0));

  return (
    <div className="mb-6 space-y-3">
      <StepBox
        number={1}
        title="Make concept art"
        text="Three pictures in the game's style. Approve one before the asset cards are made."
        done={conceptChosen}
        action={
          <StepButton
            label={busy === "concept" ? "Starting..." : "Make concept art"}
            onClick={makeConcept}
            disabled={busy !== null || conceptChosen || conceptRunning}
          />
        }
      >
        {concept && (
          <div className="mt-3">
            <AssetReview gameId={gameId} asset={concept} onChanged={onChanged} canEditPrompt={false} />
          </div>
        )}
      </StepBox>

      <StepBox
        number={2}
        title="Create all asset cards"
        text={
          conceptChosen
            ? `One board card per planned asset, in the Ready column. ${plannedCount} planned asset(s) left.`
            : "Approve a concept in step 1 first."
        }
        done={conceptChosen && plannedCount === 0}
        action={
          <StepButton
            label={busy === "cards" ? "Creating..." : "Create all asset cards"}
            onClick={createCards}
            disabled={busy !== null || !conceptChosen || plannedCount === 0}
          />
        }
      />

      <StepBox
        number={3}
        title="Generate all"
        text="Runs every Ready card of this game as one batch, one card at a time. You can pause it. Finished assets show Review."
        done={false}
        action={
          <StepButton label={busy === "generate" ? "Starting..." : "Generate all"} onClick={generateAll} disabled={busy !== null || !hasCards} />
        }
      />

      <StepBox
        number={4}
        title={`Export to ${engine} folder`}
        text={`Writes every approved asset, the concept art, the design file and asset_manifest.json into one folder. Characters with a skeleton also get an .fbx file (a few seconds each). ${
          engine === "Unreal" ? "Keep the folder outside the Content folder, and let Claude Code import it into Unreal." : "Copy the folder into Unity's Assets folder."
        } Exporting again only adds and replaces files.`}
        done={false}
        action={<StepButton label={busy === "export" ? "Exporting..." : `Export to ${engine} folder`} onClick={exportGame} disabled={busy !== null} />}
      >
        {exportReport && <ExportSummary report={exportReport} />}
      </StepBox>

      {result && (result.text || result.errors.length > 0) && (
        <div>
          {result.text && <p className="m-0 text-sm text-success">{result.text}</p>}
          {result.errors.length > 0 && <ErrorList title="Some steps did not work." errors={result.errors} />}
        </div>
      )}
    </div>
  );
}

// The answer of POST /api/games/<id>/export (ExportReport in backend/src/gameExport.ts).
type ExportReport = { folder: string; written: string[]; overwritten: string[]; missing: string[]; problems: string[]; notes: string[] };

// Where the export is, and what it did: files written and overwritten, and assets still missing.
function ExportSummary({ report }: { report: ExportReport }) {
  return (
    <div className="mt-3 space-y-2 text-sm">
      <div className="text-ink-2">
        Folder: <span className="font-mono text-xs break-all text-ink select-all">{report.folder}</span>
      </div>
      <div className="text-ink-2">
        {report.written.length} new file(s) written, {report.overwritten.length} file(s) overwritten.
      </div>
      {report.missing.length === 0 ? (
        <div className="text-success">Every asset is in the folder.</div>
      ) : (
        <div className="text-warning">
          Still missing (not approved yet): {report.missing.join(", ")}
        </div>
      )}
      {report.notes.map((note) => (
        <div key={note} className="text-warning">
          {note}
        </div>
      ))}
      {report.problems.length > 0 && <ErrorList title="Some approved files could not be found or made." errors={report.problems} />}
    </div>
  );
}

type StepBoxProps = { number: number; title: string; text: string; done: boolean; action: ReactNode; children?: ReactNode };

function StepBox({ number, title, text, done, action, children }: StepBoxProps) {
  return (
    <div className="rounded-xl border border-line bg-card p-4">
      <div className="flex flex-wrap items-center gap-3">
        <span
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-medium ${
            done ? "bg-success-soft text-success" : "bg-hover text-ink-2"
          }`}
        >
          {done ? <CheckCircle2 size={16} /> : number}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-ink">{title}</div>
          <div className="text-xs text-ink-2">{text}</div>
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

function StepButton({ label, onClick, disabled }: { label: string; onClick: () => void; disabled: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={btn("primary")}
    >
      {label}
    </button>
  );
}

// ---- Review, variants and approve (FRG-69) ----

// One result, as GET /api/jobs/<id> returns it. Only the parts the page uses.
type ResultJob = { id: string; presetId?: string | null; status: string; imageUrl: string | null; outputKind?: string | null; error: string | null };

// Load these jobs, and load them again every few seconds while one is waiting or running.
function useJobs(ids: string[], key: string): ResultJob[] {
  const [jobs, setJobs] = useState<ResultJob[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (ids.length === 0) {
      setJobs([]);
      return;
    }
    async function load() {
      const loaded = await Promise.all(
        ids.map(async (jobId) => {
          try {
            const response = await fetch(`/api/jobs/${jobId}`);
            return response.ok ? ((await response.json()) as ResultJob) : null;
          } catch {
            return null;
          }
        }),
      );
      setJobs(loaded.filter((job): job is ResultJob => job !== null));
    }
    load();
  }, [key, tick]);
  const running = jobs.some((job) => job.status === "queued" || job.status === "running");
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setTick((t) => t + 1), POLL_MS);
    return () => clearInterval(timer);
  }, [running]);
  return jobs;
}

// What each step of an asset makes, shown above its results.
function stepLabel(asset: GameAsset, index: number): string {
  if (asset.type === "model" && index < 2) return `Step ${index + 1} of ${asset.steps.length}: ${index === 0 ? "reference picture" : "3D model"}`;
  // The steps for the needs (FRG-96, FRG-137), for example "Step 2 of 2: Remove background".
  if (asset.steps.length > 1) {
    const name = index === 0 ? "picture" : (needStepLabel(asset.steps[index].presetId) ?? asset.steps[index].presetId);
    return `Step ${index + 1} of ${asset.steps.length}: ${name}`;
  }
  return "Results";
}

type AssetReviewProps = {
  gameId: string;
  asset: GameAsset;
  onChanged: () => void; // Load the game again.
  canEditPrompt: boolean;
};

// The results of an asset's current step (the first step without an approved result), each with
// Approve, plus "Make variant" and "Edit prompt". An approved asset shows its approved result.
// A rigged character with the need "animation" has "Animate" (FRG-137): it opens the Animate page.
// An external asset has "Mark as done by hand".
function AssetReview({ gameId, asset, onChanged, canEditPrompt }: AssetReviewProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  // A note from approve or variant (FRG-98), for example "Added to the paused batch ...".
  const [note, setNote] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null); // The prompt being edited, or null.

  const stepIndex = asset.steps.findIndex((step) => !step.approvedJobId);
  const approved = asset.status === "approved" || stepIndex < 0;
  // Approved: the animated character, else the approved result of the last step. Otherwise: every
  // result of the current step.
  const approvedResult = asset.animatedJobId ?? asset.steps.at(-1)?.approvedJobId;
  const ids = approved ? (approvedResult ? [approvedResult] : []) : (asset.steps[stepIndex]?.jobIds ?? []);
  const rigId = approved ? rigToAnimate(asset) : null;
  const jobs = useJobs(ids, `${ids.join(",")}|${asset.status}`);

  async function send(name: string, method: "POST" | "PATCH", url: string, body?: unknown): Promise<boolean> {
    setBusy(name);
    setErrors([]);
    setNote(null);
    try {
      const response = await fetch(url, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const answer = await response.json().catch(() => null);
      if (!answer) setErrors([NO_BACKEND]);
      else if (!response.ok) setErrors([answer.error ?? "Something went wrong."]);
      else {
        setErrors(answer.errors ?? []);
        setNote(typeof answer.note === "string" ? answer.note : null);
      }
      return !!answer && response.ok;
    } catch {
      setErrors([NO_BACKEND]);
      return false;
    } finally {
      setBusy(null);
      onChanged();
    }
  }

  const base = `/api/games/${gameId}/assets/${asset.id}`;

  if (asset.source === "external") {
    return asset.status === "approved" ? (
      <p className="m-0 flex items-center gap-1.5 text-xs text-success">
        <CheckCircle2 size={14} /> Done by hand
      </p>
    ) : (
      <div>
        <SmallButton label={busy ? "Saving..." : "Mark as done by hand"} disabled={busy !== null} onClick={() => send("hand", "POST", `${base}/done-by-hand`)} />
        {errors.length > 0 && <ErrorList title="This did not work." errors={errors} />}
      </div>
    );
  }
  if (ids.length === 0) return null; // No card yet (step 2 of the game page).

  return (
    <div>
      {!approved && <div className="mb-2 text-xs font-medium text-ink-2">{stepLabel(asset, stepIndex)}</div>}
      {rigId && !asset.animatedJobId && (
        <div className="mb-2 text-xs font-medium text-ink-2">
          Now animate this character: choose its motions, then press "Use for this asset".
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        {jobs.map((job) => (
          <ResultTile
            key={job.id}
            job={job}
            approved={approved}
            canApprove={!approved && busy === null}
            onApprove={() => send("approve", "POST", `${base}/approve`, { jobId: job.id })}
          />
        ))}
      </div>

      {rigId && (
        <a href={`#/animate/${rigId}`} className={`${btn(asset.animatedJobId ? "secondary" : "primary", "xs")} mt-3`}>
          <PersonStanding size={14} strokeWidth={1.5} /> {asset.animatedJobId ? "Animate again" : "Animate"}
        </a>
      )}

      {!approved && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <SmallButton
            label={busy === "variant" ? "Starting..." : "Make variant"}
            disabled={busy !== null}
            onClick={() => send("variant", "POST", `${base}/variant`)}
          />
          {canEditPrompt && stepIndex === 0 && editing === null && (
            <SmallButton label="Edit prompt" disabled={busy !== null} onClick={() => setEditing(asset.prompt)} />
          )}
        </div>
      )}

      {editing !== null && (
        <div className="mt-3 max-w-2xl">
          <textarea
            value={editing}
            onChange={(event) => setEditing(event.target.value)}
            maxLength={MAX_PROMPT_LENGTH}
            rows={3}
            className={`${FIELD} py-2 leading-relaxed`}
          />
          <p className="mt-1 mb-2 text-xs text-ink-3">Used for the next variant. The game's style and palette are added in front.</p>
          <div className="flex gap-2">
            <SmallButton
              label={busy === "prompt" ? "Saving..." : "Save prompt"}
              disabled={busy !== null || editing.trim() === ""}
              onClick={async () => {
                if (await send("prompt", "PATCH", base, { prompt: editing })) setEditing(null);
              }}
            />
            <SmallButton label="Cancel" disabled={busy !== null} onClick={() => setEditing(null)} />
          </div>
        </div>
      )}

      {note && <p className="mt-2 mb-0 text-xs text-ink-2">{note}</p>}
      {errors.length > 0 && <ErrorList title="This did not work." errors={errors} />}
    </div>
  );
}

// One result: the picture, sound or 3D model (in the 3D viewer), or where the job is now.
function ResultTile({ job, approved, canApprove, onApprove }: { job: ResultJob; approved: boolean; canApprove: boolean; onApprove: () => void }) {
  const kind = outputKind(job);
  const done = job.status === "done" && job.imageUrl;
  // A 3D result shows its picture until "View 3D" is pressed: a page has many results, and a
  // browser can only keep a few live 3D views.
  const [viewing3d, setViewing3d] = useState(false);
  // A result of the tiling step (FRG-97) can be shown 2 x 2, to check for seams before approving.
  const tileable = done && kind === "image" && job.presetId === NEED_STEPS.tiling.presetId;
  const [tiled, setTiled] = useState(false);
  // The 3D viewer needs at least 320 px of height (.model-viewer in styles.css), so an open 3D tile is
  // bigger. The tiled preview is bigger too, so each of the 4 copies is easy to see.
  const big = done && ((kind === "3d" && viewing3d) || (tileable && tiled));
  return (
    <div className={`${big ? "w-80" : "w-56"} overflow-hidden rounded-lg border ${approved ? "border-success" : "border-line"}`}>
      <div className={`flex ${big ? "h-80" : "h-56"} items-center justify-center overflow-hidden bg-frame`}>
        {done && kind === "3d" ? (
          <ModelPreview url={job.imageUrl!} alt="Result" open={viewing3d} onToggle={() => setViewing3d(!viewing3d)} style={{ width: "100%", height: "100%" }} />
        ) : tileable && tiled ? (
          // The picture repeated: each copy is half the frame wide and high, so 2 x 2 copies fill it.
          <div
            role="img"
            aria-label="Tiled preview, 2 by 2"
            className="h-full w-full"
            style={{ backgroundImage: `url(${JSON.stringify(job.imageUrl)})`, backgroundSize: "50% 50%", backgroundRepeat: "repeat" }}
          />
        ) : done ? (
          <Media url={job.imageUrl!} kind={kind} alt="Result" mode="thumbnail" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        ) : (
          <span className="px-3 text-center text-xs text-ink-3">
            {job.status === "queued"
              ? "Waiting in ComfyUI's queue..."
              : job.status === "running"
                ? "Making..."
                : job.status === "draft"
                  ? `On the board, not run: ${job.error ?? "press Generate all."}`
                  : "Not finished."}
          </span>
        )}
      </div>
      <div className="space-y-2 p-2">
        {tileable && (
          <button type="button" onClick={() => setTiled(!tiled)} className={`${btn("secondary", "xs")} w-full`}>
            {tiled ? "Single picture" : "Tiled preview"}
          </button>
        )}
        {approved ? (
          <span className="flex items-center justify-center gap-1.5 py-1 text-xs font-medium text-success">
            <CheckCircle2 size={14} /> Approved
          </span>
        ) : (
          <button
            type="button"
            onClick={onApprove}
            disabled={!canApprove || !done}
            className={`${btn("success", "xs")} w-full`}
          >
            Approve
          </button>
        )}
      </div>
    </div>
  );
}

function SmallButton({ label, onClick, disabled }: { label: string; onClick: () => void; disabled: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={btn("secondary", "xs")}
    >
      {label}
    </button>
  );
}

// ---- Small shared parts ----

function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-line">
      <table className="w-full border-collapse text-left text-sm">
        <thead className="bg-frame">
          <tr>
            {head.map((title) => (
              <th key={title} className="px-3 py-2 text-xs font-medium text-ink-3">
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Cell({ children, mono }: { children: ReactNode; mono?: boolean }) {
  return <td className={`px-3 py-2 text-ink-2 ${mono ? "font-mono text-xs break-all" : ""}`}>{children}</td>;
}
