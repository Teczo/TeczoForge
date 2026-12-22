import { HttpError } from "./httpError.js";
import { readAccessor, readGlb } from "./glb.js";

// After a "motion" job (FRG-133): check that SAM 3D Body found a person, and read how long the motion is.
// The result is an animated grey person. Its bones are named "bone_000", "bone_001", ...

export const NO_PERSON = "No person was found in this video. Use a video of one person with the whole body in view.";

export type MotionInfo = { seconds: number; fps: number; frames: number };

// Throws NO_PERSON if the file has no animation, or no bone "bone_001".
export function checkMotion(data: Buffer): MotionInfo {
  const glb = readGlb(data);
  const animation = glb.json.animations?.[0];
  const hasBone = (glb.json.nodes ?? []).some((node) => node.name === "bone_001");
  if (!animation || animation.channels.length === 0 || !hasBone) throw new HttpError(422, NO_PERSON);

  // The key times of the first channel: one per frame, in seconds.
  const sampler = animation.samplers[animation.channels[0].sampler];
  if (!sampler) throw new HttpError(422, NO_PERSON);
  const times = readAccessor(glb, sampler.input).map((item) => item[0]);
  const frames = times.length;
  if (frames < 2) throw new HttpError(422, NO_PERSON);
  const seconds = times[frames - 1] - times[0];
  // For example 81 frames over 5.0 seconds: 16 frames per second.
  const fps = seconds > 0 ? Math.round((frames - 1) / seconds) : 0;
  return { seconds: Math.round(seconds * 100) / 100, fps, frames };
}
