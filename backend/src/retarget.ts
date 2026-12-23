import { HttpError } from "./httpError.js";
import { appendFloatAccessor, localMatrix, multiply, parentsOf, readAccessor, worldMatrices } from "./glb.js";
import type { Glb, GltfNode, Mat4 } from "./glb.js";
import { prepareRig } from "./rig.js";

// Put a motion on a rigged character (FRG-134). Plain functions: no routes, no files.
// This is the method of docs/pending-presets/video-to-motion/retarget-prototype.py, in TypeScript.
// The names in [brackets] are the names in that script, so the two can be read side by side.
//
// The motion ("source") is a grey person from SAM 3D Body. Its bones are "bone_000", "bone_001", ...
// The character ("target") has Mixamo bones: "mixamorig:Hips", "mixamorig:LeftArm", ...
// For each frame and each character bone: take how the motion bone turned away from its rest pose,
// in world space, and turn the character bone the same way. Then lift or lower the hips so the
// lowest foot stands on the ground.

const PREFIX = "mixamorig:";
// The most a bone may lean forward or back in frame 0 for the standing-straight fix (degrees).
const MAX_LEAN_DEGREES = 25;

// Character bone -> motion bone number [MAP].
const MAP: Record<string, number> = {
  Hips: 1, Spine: 35, Spine1: 36, Spine2: 37, Neck: 110, Head: 113,
  LeftShoulder: 74, LeftArm: 75, LeftForeArm: 76, LeftHand: 78,
  RightShoulder: 38, RightArm: 39, RightForeArm: 40, RightHand: 42,
  LeftUpLeg: 2, LeftLeg: 3, LeftFoot: 6, LeftToeBase: 8,
  RightUpLeg: 18, RightLeg: 19, RightFoot: 22, RightToeBase: 24,
};
// The first motion bone of each finger. Each finger has three bones in a row [base].
const FINGER_BASE: Record<"Left" | "Right", Record<string, number>> = {
  Left: { Pinky: 80, Ring: 84, Middle: 88, Index: 92, Thumb: 97 },
  Right: { Pinky: 44, Ring: 48, Middle: 52, Index: 56, Thumb: 61 },
};
const FINGERS = ["Index", "Middle", "Ring", "Pinky"];
// The finger bones may be missing: the rig step gives a robot, for example, a hand with only a thumb.
const isFinger = (name: string) => /Hand(Index|Middle|Ring|Pinky|Thumb)\d$/.test(name);

// The direction fix [D]: for these bones, the character's rest pose points another way than the
// motion's (T-pose and A-pose). Each entry: the child bone of the character, and the motion bone
// that is that child. The fix turns the character's bone direction onto the motion's.
const DIRECTION: Record<string, [string, number]> = {};
for (const [side, [foreArm, hand, middle1, leg, foot]] of [
  ["Left", [76, 78, 88, 3, 6]],
  ["Right", [40, 42, 52, 19, 22]],
] as const) {
  DIRECTION[`${side}Arm`] = [`${side}ForeArm`, foreArm];
  DIRECTION[`${side}ForeArm`] = [`${side}Hand`, hand];
  DIRECTION[`${side}Hand`] = [`${side}HandIndex1`, middle1]; // Replaced by the hand fix below.
  DIRECTION[`${side}UpLeg`] = [`${side}Leg`, leg];
  DIRECTION[`${side}Leg`] = [`${side}Foot`, foot];
}
for (const side of ["Left", "Right"] as const) {
  for (const [finger, base] of Object.entries(FINGER_BASE[side])) {
    for (const part of [1, 2, 3]) {
      MAP[`${side}Hand${finger}${part}`] = base + part - 1;
      if (part < 3) DIRECTION[`${side}Hand${finger}${part}`] = [`${side}Hand${finger}${part + 1}`, base + part];
    }
  }
}
// The bones that get the standing-straight fix (a constant lean forward or back, from frame 0).
const STAND_STRAIGHT = ["Hips", "Spine", "Spine1", "Spine2", "Neck", "Head", "LeftFoot", "RightFoot", "LeftToeBase", "RightToeBase"];

export type RetargetOptions = { standStraight: boolean };

// The result for one motion: per frame, one rotation (x, y, z, w, relative to the parent) for each
// character bone, and the place of the hips.
export type Retargeted = {
  times: number[]; // Seconds, one per frame (the motion's own speed).
  rotations: Map<number, number[][]>; // Character node -> one quaternion per frame.
  hipsNode: number;
  hipsTranslation: number[][]; // One [x, y, z] per frame, relative to the hips' parent.
};

// Retarget one motion onto the character. The finger names of the character are put right first
// (prepareRig, FRG-131), in rig.json. onFrame is awaited after each frame, so the caller can let other
// work run in between.
export async function retarget(rig: Glb, motion: Glb, options: RetargetOptions, onFrame?: () => Promise<void>): Promise<Retargeted> {
  prepareRig(rig);
  const target = rig.json;
  const source = motion.json;
  const targetNodes = target.nodes ?? [];
  const sourceNodes = source.nodes ?? [];

  const targetIndex = new Map<string, number>();
  targetNodes.forEach((node, index) => node.name && targetIndex.set(node.name, index));
  const sourceIndex = new Map<string, number>();
  sourceNodes.forEach((node, index) => node.name && sourceIndex.set(node.name, index));
  // [m]: a character bone, [b]: a motion bone.
  const m = (name: string): number => {
    const index = targetIndex.get(PREFIX + name);
    if (index === undefined) throw new HttpError(422, `This character has no bone "${name}", so the motion cannot be put on it.`);
    return index;
  };
  const b = (number: number): number => {
    const index = sourceIndex.get(`bone_${String(number).padStart(3, "0")}`);
    if (index === undefined) throw new HttpError(422, "This motion cannot be used: it does not have all the bones of a person.");
    return index;
  };

  // The motion's rest pose [sr]: the inverse of each joint's inverse bind matrix.
  const skin = source.skins?.[0];
  if (!skin || skin.inverseBindMatrices === undefined) throw new HttpError(422, "This motion has no skeleton.");
  const inverseBind = readAccessor(motion, skin.inverseBindMatrices);
  const rest = new Map<number, Mat4>();
  skin.joints.forEach((joint, k) => rest.set(joint, invert4(inverseBind[k])));
  const restOf = (index: number): Mat4 => {
    const matrix = rest.get(index);
    if (!matrix) throw new HttpError(422, "This motion cannot be used: a bone is not in its skeleton.");
    return matrix;
  };

  // The character's rest pose [TR] and parents [P].
  const targetRest = worldMatrices(target);
  const parents = parentsOf(target);
  const tPos = (name: string) => positionOf(targetRest[m(name)]);
  const sPos = (number: number) => positionOf(restOf(b(number)));

  // The bones to move: all of them, without the finger bones this character does not have.
  // Another bone that is missing stops with the message in m().
  const has = (name: string) => targetIndex.has(PREFIX + name);
  const bones = Object.keys(MAP).filter((name) => has(name) || !isFinger(name));

  // The fix for each bone [A]: a turn applied in the character's rest pose.
  const fix = new Map<string, number[]>();
  for (const name of bones) {
    const direction = DIRECTION[name];
    fix.set(name, direction && has(direction[0]) ? align(subtract(tPos(direction[0]), tPos(name)), subtract(sPos(direction[1]), sPos(MAP[name]))) : IDENTITY);
  }
  // The hands: the whole hand frame (along the middle finger, across from pinky to index).
  // Without those fingers, the hand turns with its forearm.
  for (const [side, hand, middle, index, pinky] of [
    ["Left", 78, 88, 92, 80],
    ["Right", 42, 52, 56, 44],
  ] as const) {
    const hasPalm = ["Middle1", "Index1", "Pinky1"].every((finger) => has(`${side}Hand${finger}`));
    const handFix = hasPalm
      ? mul3(
          frame(subtract(sPos(middle), sPos(hand)), subtract(sPos(index), sPos(pinky))),
          transpose3(frame(subtract(tPos(`${side}HandMiddle1`), tPos(`${side}Hand`)), subtract(tPos(`${side}HandIndex1`), tPos(`${side}HandPinky1`)))),
        )
      : fix.get(`${side}ForeArm`)!;
    fix.set(`${side}Hand`, handFix);
    for (const finger of [...FINGERS, "Thumb"]) {
      for (const part of [1, 2]) {
        const name = `${side}Hand${finger}${part}`;
        const [childName, childNumber] = DIRECTION[name];
        if (!has(name) || !has(childName)) {
          fix.set(name, handFix);
          continue;
        }
        const turned = mulVec(handFix, subtract(tPos(childName), tPos(name)));
        fix.set(name, mul3(align(turned, subtract(sPos(childNumber), sPos(MAP[name]))), handFix));
      }
      fix.set(`${side}Hand${finger}3`, fix.get(`${side}Hand${finger}2`)!);
    }
  }

  // The motion's animation: every rotation, translation and scale channel [smp], and the frame times.
  const animation = source.animations?.[0];
  if (!animation || animation.samplers.length === 0) throw new HttpError(422, "This motion has no animation.");
  const channels = animation.channels
    .filter((channel) => channel.target.node !== undefined && ["rotation", "translation", "scale"].includes(channel.target.path))
    .map((channel) => ({
      node: channel.target.node!,
      path: channel.target.path as "rotation" | "translation" | "scale",
      values: readAccessor(motion, animation.samplers[channel.sampler].output),
    }));
  const times = readAccessor(motion, animation.samplers[0].input).map((item) => item[0]);
  const frames = times.length;

  // The character's bones from the hips down, parents first [order], and which are moved [inv].
  const hips = m("Hips");
  const order: number[] = [];
  const visit = (index: number) => {
    order.push(index);
    targetNodes[index].children?.forEach(visit);
  };
  visit(hips);
  const nameOf = new Map<number, string>();
  for (const name of bones) nameOf.set(m(name), name);

  const feet = ["LeftFoot", "RightFoot", "LeftToeBase", "RightToeBase"].map(m);
  const footRestHeight = new Map(feet.map((foot) => [foot, targetRest[foot][13]] as const)); // [off]
  const hipsParent = parents.get(hips);
  const parentWorld = hipsParent === undefined ? IDENTITY4 : targetRest[hipsParent]; // [WP]
  const parentWorldInverse = invert4(parentWorld);

  // The motion's pose in one frame [S.world(ov)].
  const sourceWorld = (frame: number): Mat4[] => {
    const overrides = new Map<number, Partial<Pick<GltfNode, "translation" | "rotation" | "scale">>>();
    for (const channel of channels) {
      const value = channel.values[Math.min(frame, channel.values.length - 1)];
      overrides.set(channel.node, { ...overrides.get(channel.node), [channel.path]: value });
    }
    return worldWithOverrides(sourceNodes, overrides);
  };

  // Standing-straight fix [CAL]: in frame 0, how far each body bone leans forward or back (around X).
  // That lean is taken out of every frame. A lean above MAX_LEAN_DEGREES is left alone (it is a real pose).
  const standFix = new Map<string, number[]>();
  if (options.standStraight) {
    const first = sourceWorld(0);
    for (const name of STAND_STRAIGHT) {
      const bone = b(MAP[name]);
      const up = mulVec(mul3(orthonormal(rotationOf(first[bone])), transpose3(orthonormal(rotationOf(restOf(bone))))), [0, 1, 0]);
      const angle = -Math.atan2(up[2], up[1]);
      if (Math.abs(angle) <= (MAX_LEAN_DEGREES * Math.PI) / 180) standFix.set(name, rotationX(angle));
    }
  }

  // Values that are the same in every frame.
  const restRotation = new Map<number, number[]>(); // [nr(TR[i])]
  for (const index of nameOf.keys()) restRotation.set(index, orthonormal(rotationOf(targetRest[index])));
  const sourceRestInverse = new Map<string, number[]>(); // [nr(sr[s]).T]
  for (const name of nameOf.values()) sourceRestInverse.set(name, transpose3(orthonormal(rotationOf(restOf(b(MAP[name]))))));
  const restLocal = new Map<number, Mat4>(order.map((index) => [index, localMatrix(targetNodes[index])] as const));

  const rotations = new Map<number, number[][]>([...nameOf.keys()].map((index) => [index, []]));
  const hipsTranslation: number[][] = [];
  for (let frame = 0; frame < frames; frame++) {
    const posed = sourceWorld(frame); // [SW]
    const world = new Map<number, Mat4>(); // [W]
    for (const index of order) {
      const parent = parents.get(index);
      const parentMatrix = parent !== undefined && world.has(parent) ? world.get(parent)! : parentWorld; // [PW]
      const matrix = multiply(parentMatrix, restLocal.get(index)!);
      const name = nameOf.get(index);
      if (name !== undefined) {
        // [R = nr(SW[s]) @ nr(sr[s]).T @ CAL[n] @ A[n] @ nr(TR[i])]
        const turned = mul3(
          mul3(mul3(mul3(orthonormal(rotationOf(posed[b(MAP[name])])), sourceRestInverse.get(name)!), standFix.get(name) ?? IDENTITY), fix.get(name)!),
          restRotation.get(index)!,
        );
        let quaternion = quaternionOf(mul3(transpose3(orthonormal(rotationOf(parentMatrix))), turned));
        // Keep each bone's quaternions on the same side, so the animation does not spin the long way round.
        const before = rotations.get(index)!.at(-1);
        if (before && dot4(quaternion, before) < 0) quaternion = quaternion.map((value) => -value);
        rotations.get(index)!.push(quaternion);
        setRotation(matrix, turned);
      }
      world.set(index, matrix);
    }
    // Ground fix: lift or lower the hips so the lowest foot is at its rest height [dy].
    const lift = Math.max(...feet.map((foot) => footRestHeight.get(foot)! - world.get(foot)![13]));
    const place = positionOf(targetRest[hips]);
    hipsTranslation.push(transformPoint(parentWorldInverse, [place[0], place[1] + lift, place[2]]));
    if (onFrame) await onFrame();
  }

  return { times, rotations, hipsNode: hips, hipsTranslation };
}

// Add one retargeted motion to the character as a named clip. The numbers go at the end of the file.
export function addClip(rig: Glb, name: string, result: Retargeted): void {
  const timeAccessor = appendFloatAccessor(rig, result.times.map((time) => [time]), "SCALAR");
  const samplers: { input: number; output: number; interpolation: string }[] = [];
  const channels: { sampler: number; target: { node: number; path: string } }[] = [];
  for (const [node, quaternions] of result.rotations) {
    samplers.push({ input: timeAccessor, output: appendFloatAccessor(rig, quaternions, "VEC4"), interpolation: "LINEAR" });
    channels.push({ sampler: samplers.length - 1, target: { node, path: "rotation" } });
  }
  samplers.push({ input: timeAccessor, output: appendFloatAccessor(rig, result.hipsTranslation, "VEC3"), interpolation: "LINEAR" });
  channels.push({ sampler: samplers.length - 1, target: { node: result.hipsNode, path: "translation" } });
  rig.json.animations ??= [];
  rig.json.animations.push({ name, samplers, channels });
}

// The world matrix of every node, with some nodes' translation, rotation or scale replaced.
// A node with a replacement uses its own values for the rest (its "matrix" is not used then).
export function worldWithOverrides(nodes: GltfNode[], overrides: Map<number, Partial<Pick<GltfNode, "translation" | "rotation" | "scale">>>): Mat4[] {
  const parents = new Map<number, number>();
  nodes.forEach((node, index) => node.children?.forEach((child) => parents.set(child, index)));
  const world: (Mat4 | undefined)[] = new Array(nodes.length);
  const visit = (index: number): Mat4 => {
    if (world[index]) return world[index]!;
    const node = nodes[index];
    const override = overrides.get(index);
    const own = override
      ? localMatrix({
          translation: override.translation ?? node.translation,
          rotation: override.rotation ?? node.rotation,
          scale: override.scale ?? node.scale,
        })
      : localMatrix(node);
    const parent = parents.get(index);
    world[index] = parent === undefined ? own : multiply(visit(parent), own);
    return world[index]!;
  };
  return nodes.map((_, index) => visit(index));
}

// ---- Small math helpers. 3x3 matrices are 9 numbers, row by row. 4x4 matrices are glTF's (column by column). ----

const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const IDENTITY4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function subtract(a: number[], b: number[]): number[] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function cross(a: number[], b: number[]): number[] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dot3(a: number[], b: number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function dot4(a: number[], b: number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3];
}
function normalize(a: number[]): number[] {
  const length = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / length, a[1] / length, a[2] / length];
}
function positionOf(matrix: Mat4): number[] {
  return [matrix[12], matrix[13], matrix[14]];
}
// The 3x3 turn-and-scale part of a 4x4 matrix.
function rotationOf(matrix: Mat4): number[] {
  return [matrix[0], matrix[4], matrix[8], matrix[1], matrix[5], matrix[9], matrix[2], matrix[6], matrix[10]];
}
// Replace the 3x3 part of a 4x4 matrix (its position stays).
function setRotation(matrix: Mat4, rotation: number[]): void {
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) matrix[col * 4 + row] = rotation[row * 3 + col];
}
function transformPoint(matrix: Mat4, point: number[]): number[] {
  return [0, 1, 2].map((row) => matrix[row] * point[0] + matrix[4 + row] * point[1] + matrix[8 + row] * point[2] + matrix[12 + row]);
}
function mul3(a: number[], b: number[]): number[] {
  const out = new Array(9).fill(0);
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      out[row * 3 + col] = a[row * 3] * b[col] + a[row * 3 + 1] * b[3 + col] + a[row * 3 + 2] * b[6 + col];
    }
  }
  return out;
}
function mulVec(a: number[], v: number[]): number[] {
  return [0, 1, 2].map((row) => a[row * 3] * v[0] + a[row * 3 + 1] * v[1] + a[row * 3 + 2] * v[2]);
}
function transpose3(a: number[]): number[] {
  return [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
}
function invert3(a: number[]): number[] {
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = a;
  const c00 = m11 * m22 - m12 * m21;
  const c01 = m12 * m20 - m10 * m22;
  const c02 = m10 * m21 - m11 * m20;
  const det = m00 * c00 + m01 * c01 + m02 * c02;
  const s = 1 / det;
  return [
    c00 * s, (m02 * m21 - m01 * m22) * s, (m01 * m12 - m02 * m11) * s,
    c01 * s, (m00 * m22 - m02 * m20) * s, (m02 * m10 - m00 * m12) * s,
    c02 * s, (m01 * m20 - m00 * m21) * s, (m00 * m11 - m01 * m10) * s,
  ];
}
// The pure turn of a matrix, without its scale [nr]. The script uses SVD; this gives the same
// answer for a turn with scale (the "polar" part), by averaging the matrix with its inverse transpose.
function orthonormal(a: number[]): number[] {
  let x = a;
  for (let step = 0; step < 50; step++) {
    const inverseTranspose = transpose3(invert3(x));
    const next = x.map((value, i) => 0.5 * (value + inverseTranspose[i]));
    const change = next.reduce((sum, value, i) => Math.max(sum, Math.abs(value - x[i])), 0);
    x = next;
    if (change < 1e-12) break;
  }
  return x;
}
// The turn that takes direction a onto direction b [al].
function align(a: number[], b: number[]): number[] {
  const from = normalize(a);
  const to = normalize(b);
  const v = cross(from, to);
  const c = dot3(from, to);
  const k = [0, -v[2], v[1], v[2], 0, -v[0], -v[1], v[0], 0];
  const kk = mul3(k, k);
  return IDENTITY.map((value, i) => value + k[i] + kk[i] / (1 + c));
}
// Three axes as columns: d, then u made square to d, then d x u [frame].
function frame(d: number[], u: number[]): number[] {
  const along = normalize(d);
  const across = normalize(subtract(u, along.map((value) => value * dot3(u, along))));
  const third = cross(along, across);
  return [along[0], across[0], third[0], along[1], across[1], third[1], along[2], across[2], third[2]];
}
function rotationX(angle: number): number[] {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return [1, 0, 0, 0, c, -s, 0, s, c];
}
// A turn as a quaternion x, y, z, w (glTF's order).
function quaternionOf(r: number[]): number[] {
  const [m00, m01, m02, m10, m11, m12, m20, m21, m22] = r;
  const trace = m00 + m11 + m22;
  let q: number[];
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    q = [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s];
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    q = [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s];
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    q = [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s];
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    q = [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s];
  }
  const length = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return q.map((value) => value / length);
}
// The inverse of a 4x4 matrix (glTF order).
function invert4(m: number[]): Mat4 {
  const inv = new Array(16);
  inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10];
  inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10];
  inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9];
  inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9];
  inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10];
  inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10];
  inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9];
  inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9];
  inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6];
  inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6];
  inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5];
  inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5];
  inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6];
  inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6];
  inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5];
  inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5];
  const det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
  if (det === 0) throw new HttpError(422, "A bone of this file has a matrix that cannot be undone.");
  return inv.map((value: number) => value / det);
}
