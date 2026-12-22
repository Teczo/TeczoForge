import { HttpError } from "./httpError.js";
import { positionOf, readGlb, worldMatrices, writeGlb } from "./glb.js";
import type { Glb, GltfJson } from "./glb.js";

// After a "rig" job (FRG-131): check the skeleton, and put the finger names right.
// The add-on ComfyUI-SkinTokens-NoBlender gives bones Mixamo names ("mixamorig:LeftHand", ...).

const PREFIX = "mixamorig:";

// The bones a person needs. Each side has: Arm, ForeArm, Hand, UpLeg, Leg, Foot.
const NEEDED = [
  "Hips",
  "Spine",
  "Neck",
  "Head",
  ...["Left", "Right"].flatMap((side) => ["Arm", "ForeArm", "Hand", "UpLeg", "Leg", "Foot"].map((bone) => side + bone)),
];

export const NOT_A_PERSON =
  "This model could not be rigged as a person. Use one character with two arms and two legs, in a T-pose, with the arms away from the body.";

// The four fingers, in order across the palm, starting next to the thumb.
const FINGERS = ["Index", "Middle", "Ring", "Pinky"] as const;

export type RigInfo = { bones: number; fingersRenamed: boolean };

// Check a rigged .glb and fix its finger names. Returns the file to save (a new copy, or the same
// bytes if nothing changed) and what to save on the job. Throws NOT_A_PERSON if a bone is missing.
export function checkRig(data: Buffer): { data: Buffer; rig: RigInfo } {
  const glb = readGlb(data);
  const rig = prepareRig(glb);
  return { data: rig.fingersRenamed ? writeGlb(glb) : data, rig };
}

// The same check and finger fix on a .glb that is already read; the names change in glb.json.
// Also used when a motion is put on a rig (FRG-134), so a rig made before FRG-131 gets the fix too.
export function prepareRig(glb: Glb): RigInfo {
  const json = glb.json;
  const skin = json.skins?.[0];
  const names = new Set((json.nodes ?? []).map((node) => node.name));
  if (!skin || NEEDED.some((bone) => !names.has(PREFIX + bone))) throw new HttpError(422, NOT_A_PERSON);

  let fingersRenamed = false;
  for (const side of ["Left", "Right"] as const) {
    if (fixFingerNames(json, side)) fingersRenamed = true;
  }
  return { bones: skin.joints.length, fingersRenamed };
}

// The add-on often mixes up Index, Middle, Ring and Pinky. The method is the one in
// docs/pending-presets/video-to-motion/retarget-prototype.py ("order the fingers across the palm"):
// 1. "along": from the hand to the middle of the four finger roots.
// 2. "across": from the hand to the thumb root, without its "along" part. It points to the thumb side.
// 3. Sort the four finger roots by how far they are to the thumb side. The first is Index.
// Then rename the bones (1, 2 and 3 of each finger) to match. Returns true if a name changed.
// A hand with no thumb, or without exactly four fingers, keeps its names.
function fixFingerNames(json: GltfJson, side: "Left" | "Right"): boolean {
  const nodes = json.nodes ?? [];
  const indexOf = new Map<string, number>();
  nodes.forEach((node, index) => node.name && indexOf.set(node.name, index));
  const bone = (name: string) => indexOf.get(PREFIX + side + name);

  const hand = bone("Hand");
  const thumb = bone("HandThumb1");
  if (hand === undefined || thumb === undefined) return false;
  // Every finger needs its three bones.
  const fingerBones = FINGERS.map((finger) => [1, 2, 3].map((part) => bone(`Hand${finger}${part}`)));
  if (fingerBones.some((parts) => parts.some((index) => index === undefined))) return false;

  const world = worldMatrices(json);
  const at = (index: number) => positionOf(world[index]);
  const handPos = at(hand);
  const roots = fingerBones.map((parts) => at(parts[0]!));

  const mean = [0, 1, 2].map((axis) => roots.reduce((sum, root) => sum + root[axis], 0) / roots.length);
  const along = normalize(subtract(mean, handPos));
  let across = subtract(at(thumb), handPos);
  across = subtract(across, scale(along, dot(across, along)));

  // The current finger order across the palm, from the thumb side (biggest first).
  const order = FINGERS.map((_, f) => f).sort((a, b) => dot(roots[b], across) - dot(roots[a], across));
  if (order.every((f, position) => f === position)) return false;

  // The finger now at place "position" gets the name FINGERS[position].
  order.forEach((f, position) => {
    fingerBones[f].forEach((index, part) => {
      nodes[index!].name = `${PREFIX}${side}Hand${FINGERS[position]}${part + 1}`;
    });
  });
  return true;
}

type Vec3 = number[];
const subtract = (a: Vec3, b: Vec3) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: Vec3, s: number) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function normalize(a: Vec3): Vec3 {
  const length = Math.hypot(a[0], a[1], a[2]) || 1;
  return scale(a, 1 / length);
}
