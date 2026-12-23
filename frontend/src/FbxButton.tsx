import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { btn } from "./ui";

// "Download FBX" (FRG-136): a rigged or animated character as an .fbx file for Unity.
// The backend makes the file with Blender the first time (a few seconds) and keeps it.
// look: the button classes of the page. The Gallery and Generate use the older "button" class.
export default function FbxButton({ jobId, look = btn(), iconSize = 16 }: { jobId: string; look?: string; iconSize?: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Another character: forget the last error.
  useEffect(() => setError(null), [jobId]);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/jobs/${jobId}/fbx`, { method: "POST" });
      const body = await response.json().catch(() => null);
      if (!body) setError("Could not reach the backend. Make sure it is running, then try again.");
      else if (!response.ok) setError(body.error ?? "Could not make the FBX file.");
      else {
        const link = document.createElement("a");
        link.href = body.url;
        link.download = "";
        link.click();
      }
    } catch {
      setError("Could not reach the backend. Make sure it is running, then try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex max-w-full flex-col items-start gap-1">
      <button type="button" className={look} onClick={download} disabled={busy} title="For Unity: the character with its skeleton, clips and colours">
        <Download size={iconSize} strokeWidth={1.5} /> {busy ? "Making the FBX..." : "Download FBX"}
      </button>
      {error && (
        <span role="alert" className="max-w-80 text-[13px] wrap-anywhere whitespace-normal text-danger">
          {error}
        </span>
      )}
    </span>
  );
}
