import { useEffect, useState } from "react";
import { Box, Video } from "lucide-react";
import type { PresetInput } from "./Generate";
import Media, { outputKind } from "./Media";
import { btn, EmptyState, Loading, Modal } from "./ui";

// The box for a "model" or "video" input (FRG-130): a finished 3D model or video from the gallery.
// It looks like the picture box (ImageBox in Generate.tsx). "Choose" opens a list of finished
// results of that kind. The value is the file name in data/outputs, for example
// "image-to-3d-trellis2-1797957497672-8ccd5f.glb". Nothing is uploaded here: the backend puts the
// file into ComfyUI when the job starts.

// How many finished jobs are read for the list (the backend allows at most 200).
const LIST_LIMIT = 200;

type FinishedJob = {
  id: string;
  presetId: string | null;
  imageUrl: string | null;
  outputKind?: string | null;
  title?: string | null;
  inputs?: Record<string, unknown>;
  createdAt: string;
};

// The file name of a finished job, from its address "/api/outputs/<name>".
export function outputFileName(job: { imageUrl: string | null }): string {
  return (job.imageUrl ?? "").replace(/^\/api\/outputs\//, "");
}

function jobName(job: FinishedJob): string {
  const prompt = typeof job.inputs?.prompt === "string" ? job.inputs.prompt : "";
  return job.title || prompt || outputFileName(job);
}

type OutputPickerProps = {
  input: PresetInput; // kind "model" or "video".
  value: string; // The chosen file name, or empty.
  disabled: boolean;
  // The file name, and the job it came from (so the new job keeps sourceJobId).
  onChange: (value: string, jobId: string | null) => void;
};

export default function OutputPicker({ input, value, disabled, onChange }: OutputPickerProps) {
  const [open, setOpen] = useState(false);
  const isModel = input.kind === "model";
  const what = isModel ? "3D model" : "video";
  const Icon = isModel ? Box : Video;
  const shownUrl = value ? `/api/outputs/${encodeURIComponent(value)}` : null;

  return (
    <div className={`upload ${disabled ? "disabled" : ""}`} style={{ cursor: "default" }}>
      {shownUrl ? (
        <span className="upload-thumb" style={{ overflow: "hidden" }}>
          <Media url={shownUrl} kind={isModel ? "3d" : "video"} mode="thumbnail" alt={value} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        </span>
      ) : (
        <span className="upload-thumb">
          <Icon size={24} />
        </span>
      )}
      <span style={{ flex: 1, minWidth: 0 }}>
        <span className="upload-label">{input.label}</span>
        <br />
        <span className="upload-hint" style={{ overflowWrap: "anywhere" }}>
          {value ? value : `Choose a finished ${what} from the gallery.`}
        </span>
      </span>
      <button type="button" className={btn("secondary", "sm")} onClick={() => setOpen(true)} disabled={disabled}>
        Choose
      </button>
      {open && (
        <ChooseDialog
          kind={isModel ? "3d" : "video"}
          what={what}
          onClose={() => setOpen(false)}
          onPick={(job) => {
            onChange(outputFileName(job), job.id);
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}

// The list of finished 3D models or videos, newest first (GET /api/jobs?status=done).
function ChooseDialog(props: { kind: "3d" | "video"; what: string; onClose: () => void; onPick: (job: FinishedJob) => void }) {
  const { kind, what, onClose, onPick } = props;
  const [jobs, setJobs] = useState<FinishedJob[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    fetch(`/api/jobs?status=done&limit=${LIST_LIMIT}`)
      .then((response) => response.json())
      .then((body) => {
        if (stale) return;
        if (!Array.isArray(body?.jobs)) {
          setError(body?.error ?? "Could not load the finished results.");
          return;
        }
        setJobs((body.jobs as FinishedJob[]).filter((job) => job.imageUrl && outputKind(job) === kind));
      })
      .catch(() => !stale && setError("Could not reach the backend. Make sure it is running, then try again."));
    return () => {
      stale = true;
    };
  }, [kind]);

  return (
    <Modal title={`Choose a ${what}`} subtitle={`Finished ${what}s, newest first.`} onClose={onClose} size="lg">
      {error && <p className="message error">{error}</p>}
      {!error && !jobs && <Loading>Loading...</Loading>}
      {jobs && jobs.length === 0 && <EmptyState title={`No finished ${what}s yet`} text={`Make a ${what} first, then choose it here.`} />}
      {jobs && jobs.length > 0 && (
        <div className="grid grid-cols-3 gap-3">
          {jobs.map((job) => (
            <button
              key={job.id}
              type="button"
              onClick={() => onPick(job)}
              className="overflow-hidden rounded-[14px] border border-line bg-card p-0 text-left transition-colors hover:border-line-strong hover:bg-hover"
            >
              <div className="aspect-square bg-frame">
                <Media url={job.imageUrl!} kind={kind} mode="thumbnail" alt={jobName(job)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
              </div>
              <div className="px-3 py-2">
                <div className="truncate text-sm text-ink">{jobName(job)}</div>
                <div className="text-xs text-ink-3">{new Date(job.createdAt).toLocaleString()}</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}
