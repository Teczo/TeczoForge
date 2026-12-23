import type { AnimationStep, BranchAnimation } from "./db.js";
import type { NodeJob } from "./branch.js";

// Where an animation node of the Branch canvas is (FRG-138). Worked out from its jobs each time, so
// nothing else has to be saved. Only this small calculation is here; branchAnimate.ts starts the steps.

export const STEPS: AnimationStep[] = ["rig", "picture", "video", "motion", "animate"];

// The steps of one animation. With a saved motion (FRG-139) there is no video to make. The picture of a
// person is only made when the video shows a person.
export const stepsOf = (animation: BranchAnimation): AnimationStep[] =>
  animation.savedMotion ? ["rig", "animate"] : STEPS.filter((step) => step !== "picture" || animation.actor === "person");

// "check": the video is done and waits for "Use this video". `step` is the step it is about.
export type AnimationState = { state: "running" | "check" | "failed" | "done"; step: AnimationStep; error: string | null };

// What the page gets: the state, and the job of each step that was started (null: the job is gone).
export type AnimationInfo = AnimationState & { steps: Partial<Record<AnimationStep, NodeJob | null>> };

export function animationState(animation: BranchAnimation, jobs: AnimationInfo["steps"]): AnimationState {
  if (jobs.animate?.status === "done") return { state: "done", step: "animate", error: null };
  for (const step of stepsOf(animation)) {
    if (!animation.jobs[step]) {
      if (step === "motion" && !animation.videoOk) return { state: "check", step: "video", error: null };
      // Not started yet: it starts now, or it could not start.
      return { state: animation.error ? "failed" : "running", step, error: animation.error };
    }
    const job = jobs[step];
    if (!job) return { state: "failed", step, error: "This job is not in the job list any more." };
    if (job.status === "queued" || job.status === "running") return { state: "running", step, error: null };
    if (job.status === "cancelled") return { state: "failed", step, error: "This step was cancelled." };
    if (job.status !== "done") return { state: "failed", step, error: job.error ?? "This step failed." };
  }
  return { state: "done", step: "animate", error: null };
}
