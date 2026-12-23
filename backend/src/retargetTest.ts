import { readFile } from "node:fs/promises";
import path from "node:path";
import { readAccessor, readGlb, writeGlb } from "./glb.js";
import { addClip, retarget, worldWithOverrides } from "./retarget.js";

// npm run retarget-test (FRG-134): check retarget.ts against the test script.
// It puts motion_00001.glb on riglow_00001.glb (both in ComfyUI's output\3d folder), reads the new
// file back, and compares the joint positions with docs/pending-presets/video-to-motion/reference.json
// (made by retarget-prototype.py). Each joint and frame must be within 0.005. Prints OK or FAIL for each.
// No GPU, no ComfyUI and no MongoDB needed. Nothing is saved.

const REPO = path.join(import.meta.dirname, "..", "..");
const COMFYUI_3D = path.join(REPO, "comfyui", "ComfyUI_windows_portable", "ComfyUI", "output", "3d");
const REFERENCE = path.join(REPO, "docs", "pending-presets", "video-to-motion", "reference.json");
const LIMIT = 0.005;

type Reference = { motion: string; rig: string; positions: Record<string, Record<string, number[]>> };

async function main() {
  const reference: Reference = JSON.parse(await readFile(REFERENCE, "utf8"));
  const rig = readGlb(await readFile(path.join(COMFYUI_3D, reference.rig)));
  const motion = readGlb(await readFile(path.join(COMFYUI_3D, reference.motion)));

  const started = Date.now();
  const result = await retarget(rig, motion, { standStraight: true });
  rig.json.animations = [];
  addClip(rig, "test", result);
  const animated = readGlb(writeGlb(rig)); // Read back the file as it would be saved.
  console.log(`Retargeted ${result.times.length} frames in ${Date.now() - started} ms.`);

  // The pose of the new file in one frame: its own animation channels, applied to its nodes.
  const nodes = animated.json.nodes ?? [];
  const animation = animated.json.animations![0];
  const channels = animation.channels.map((channel) => ({
    node: channel.target.node!,
    path: channel.target.path,
    values: readAccessor(animated, animation.samplers[channel.sampler].output),
  }));
  const indexOf = new Map(nodes.map((node, index) => [node.name, index] as const));

  let failed = 0;
  let worst = 0;
  for (const [frameText, joints] of Object.entries(reference.positions)) {
    const frame = Number(frameText);
    const overrides = new Map<number, Record<string, number[]>>();
    for (const channel of channels) overrides.set(channel.node, { ...overrides.get(channel.node), [channel.path]: channel.values[frame] });
    const world = worldWithOverrides(nodes, overrides);
    for (const [joint, expected] of Object.entries(joints)) {
      const index = indexOf.get(`mixamorig:${joint}`);
      if (index === undefined) {
        console.log(`FAIL frame ${frame} ${joint}: the bone is missing`);
        failed++;
        continue;
      }
      const matrix = world[index];
      const distance = Math.max(...[0, 1, 2].map((axis) => Math.abs(matrix[12 + axis] - expected[axis])));
      worst = Math.max(worst, distance);
      const ok = distance <= LIMIT;
      if (!ok) failed++;
      console.log(`${ok ? "OK  " : "FAIL"} frame ${String(frame).padStart(2)} ${joint.padEnd(16)} off by ${distance.toFixed(5)}`);
    }
  }
  console.log(failed === 0 ? `OK: every joint is within ${LIMIT} (largest difference ${worst.toFixed(5)}).` : `FAIL: ${failed} joint positions are more than ${LIMIT} away.`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error("FAIL:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
