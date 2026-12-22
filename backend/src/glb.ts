import { HttpError } from "./httpError.js";

// Read and write .glb files (FRG-131): a binary glTF 2.0 file.
// A .glb has a 12-byte header, then a JSON chunk (the scene: nodes, skins, animations, ...),
// then usually one BIN chunk (the raw numbers: mesh points, pictures, animation keys).
// This file only reads and changes the JSON part, and can add new numbers at the END of the BIN
// chunk. It never changes the bytes that are already there, so the mesh and the pictures stay
// exactly the same. No dependency. docs/pending-presets/video-to-motion/glb.py is the test version.

const MAGIC = 0x46546c67; // "glTF"
const CHUNK_JSON = 0x4e4f534a; // "JSON"
const CHUNK_BIN = 0x004e4942; // "BIN\0"

// The parts of the glTF JSON that TeczoForge uses. Other fields are kept as they are.
export type GltfNode = {
  name?: string;
  children?: number[];
  matrix?: number[]; // 16 numbers, column by column.
  translation?: number[];
  rotation?: number[]; // A quaternion: x, y, z, w.
  scale?: number[];
  [key: string]: unknown;
};
export type GltfAccessor = {
  bufferView?: number;
  byteOffset?: number;
  componentType: number;
  normalized?: boolean;
  count: number;
  type: string;
  min?: number[];
  max?: number[];
  [key: string]: unknown;
};
export type GltfBufferView = { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number; [key: string]: unknown };
export type GltfSkin = { joints: number[]; inverseBindMatrices?: number; skeleton?: number; [key: string]: unknown };
export type GltfAnimation = {
  name?: string;
  channels: { sampler: number; target: { node?: number; path: string } }[];
  samplers: { input: number; output: number; interpolation?: string }[];
  [key: string]: unknown;
};
export type GltfJson = {
  nodes?: GltfNode[];
  skins?: GltfSkin[];
  animations?: GltfAnimation[];
  accessors?: GltfAccessor[];
  bufferViews?: GltfBufferView[];
  buffers?: { byteLength: number; uri?: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

export type Glb = { json: GltfJson; bin: Buffer };

// A broken or unknown file: the job fails with this message.
function broken(reason: string): HttpError {
  return new HttpError(422, `The 3D file is broken or not a .glb file (${reason}).`);
}

// Read a .glb file. Checks the header and every size first, so a broken file gives a clear error.
export function readGlb(data: Buffer): Glb {
  if (data.length < 20) throw broken("too short");
  if (data.readUInt32LE(0) !== MAGIC) throw broken("wrong start");
  if (data.readUInt32LE(4) !== 2) throw broken(`glTF version ${data.readUInt32LE(4)}, only version 2 is known`);
  if (data.readUInt32LE(8) !== data.length) throw broken("the size in the header is not the file size");

  const jsonLength = data.readUInt32LE(12);
  if (data.readUInt32LE(16) !== CHUNK_JSON) throw broken("the first part is not JSON");
  if (20 + jsonLength > data.length) throw broken("the JSON part is longer than the file");
  let json: GltfJson;
  try {
    json = JSON.parse(data.subarray(20, 20 + jsonLength).toString("utf8"));
  } catch {
    throw broken("the JSON part cannot be read");
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) throw broken("the JSON part is not an object");

  // The BIN chunk is optional (a file with no mesh has none).
  let bin: Buffer = Buffer.alloc(0);
  const binStart = 20 + jsonLength;
  if (binStart + 8 <= data.length) {
    const binLength = data.readUInt32LE(binStart);
    if (data.readUInt32LE(binStart + 4) !== CHUNK_BIN) throw broken("the second part is not BIN");
    if (binStart + 8 + binLength > data.length) throw broken("the BIN part is longer than the file");
    bin = data.subarray(binStart + 8, binStart + 8 + binLength);
  }
  return { json, bin };
}

// Write a .glb file. The JSON part is padded with spaces and the BIN part with zeros, to 4 bytes.
export function writeGlb({ json, bin }: Glb): Buffer {
  let jsonBytes = Buffer.from(JSON.stringify(json), "utf8");
  if (jsonBytes.length % 4 !== 0) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(4 - (jsonBytes.length % 4), 0x20)]);
  let binBytes = bin;
  if (binBytes.length % 4 !== 0) binBytes = Buffer.concat([binBytes, Buffer.alloc(4 - (binBytes.length % 4), 0)]);

  const parts: Buffer[] = [];
  const header = Buffer.alloc(12);
  const total = 12 + 8 + jsonBytes.length + (binBytes.length > 0 ? 8 + binBytes.length : 0);
  header.writeUInt32LE(MAGIC, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(total, 8);
  parts.push(header, chunkHeader(jsonBytes.length, CHUNK_JSON), jsonBytes);
  if (binBytes.length > 0) parts.push(chunkHeader(binBytes.length, CHUNK_BIN), binBytes);
  return Buffer.concat(parts);
}

function chunkHeader(length: number, type: number): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(length, 0);
  head.writeUInt32LE(type, 4);
  return head;
}

// ---- Accessors: lists of numbers inside the BIN part ----

const COMPONENT_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_SIZES: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };

// Read one accessor as a list of items, each a list of numbers (for example one VEC3 per point).
export function readAccessor(glb: Glb, index: number): number[][] {
  const accessor = glb.json.accessors?.[index];
  if (!accessor) throw broken(`accessor ${index} is missing`);
  const size = TYPE_SIZES[accessor.type];
  const bytes = COMPONENT_BYTES[accessor.componentType];
  if (!size || !bytes) throw broken(`accessor ${index} has an unknown type`);
  if (accessor.bufferView === undefined) return Array.from({ length: accessor.count }, () => new Array(size).fill(0));
  const view = glb.json.bufferViews?.[accessor.bufferView];
  if (!view) throw broken(`buffer view ${accessor.bufferView} is missing`);

  const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
  const stride = view.byteStride || size * bytes;
  const end = start + stride * (accessor.count - 1) + size * bytes;
  if (accessor.count > 0 && end > glb.bin.length) throw broken(`accessor ${index} is longer than the BIN part`);

  const items: number[][] = [];
  for (let i = 0; i < accessor.count; i++) {
    const item: number[] = [];
    for (let c = 0; c < size; c++) item.push(readComponent(glb.bin, start + i * stride + c * bytes, accessor.componentType, accessor.normalized));
    items.push(item);
  }
  return items;
}

function readComponent(bin: Buffer, at: number, type: number, normalized?: boolean): number {
  switch (type) {
    case 5126:
      return bin.readFloatLE(at);
    case 5120:
      return normalized ? Math.max(bin.readInt8(at) / 127, -1) : bin.readInt8(at);
    case 5121:
      return normalized ? bin.readUInt8(at) / 255 : bin.readUInt8(at);
    case 5122:
      return normalized ? Math.max(bin.readInt16LE(at) / 32767, -1) : bin.readInt16LE(at);
    case 5123:
      return normalized ? bin.readUInt16LE(at) / 65535 : bin.readUInt16LE(at);
    default:
      return bin.readUInt32LE(at);
  }
}

// Add a list of float numbers at the end of the BIN part, as a new buffer view and accessor.
// Returns the new accessor's index. The bytes already in the file are not touched.
export function appendFloatAccessor(glb: Glb, items: number[][], type: keyof typeof TYPE_SIZES): number {
  const size = TYPE_SIZES[type];
  const padding = (4 - (glb.bin.length % 4)) % 4;
  const data = Buffer.alloc(items.length * size * 4);
  items.forEach((item, i) => {
    if (item.length !== size) throw new Error(`appendFloatAccessor: item ${i} has ${item.length} numbers, ${type} needs ${size}.`);
    item.forEach((value, c) => data.writeFloatLE(value, (i * size + c) * 4));
  });
  const offset = glb.bin.length + padding;
  glb.bin = Buffer.concat([glb.bin, Buffer.alloc(padding), data]);

  const json = glb.json;
  json.buffers ??= [{ byteLength: 0 }];
  json.buffers[0].byteLength = glb.bin.length;
  json.bufferViews ??= [];
  json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: data.length });
  const accessor: GltfAccessor = { bufferView: json.bufferViews.length - 1, componentType: 5126, count: items.length, type };
  if (type === "SCALAR" && items.length > 0) {
    accessor.min = [Math.min(...items.map((item) => item[0]))];
    accessor.max = [Math.max(...items.map((item) => item[0]))];
  }
  json.accessors ??= [];
  json.accessors.push(accessor);
  return json.accessors.length - 1;
}

// ---- Nodes: where each node (and so each bone) is ----

// A 4x4 matrix as 16 numbers, column by column, like glTF writes it.
export type Mat4 = number[];

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array(16).fill(0);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) sum += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

// A node's own matrix (relative to its parent): its "matrix", or built from translation, rotation and scale.
export function localMatrix(node: GltfNode): Mat4 {
  if (node.matrix && node.matrix.length === 16) return [...node.matrix];
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  let [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const length = Math.hypot(x, y, z, w) || 1;
  [x, y, z, w] = [x / length, y / length, z / length, w / length];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

// The parent of each node, by node index.
export function parentsOf(json: GltfJson): Map<number, number> {
  const parents = new Map<number, number>();
  (json.nodes ?? []).forEach((node, index) => node.children?.forEach((child) => parents.set(child, index)));
  return parents;
}

// The world matrix of every node: its own matrix times all its parents' matrices (the rest pose).
export function worldMatrices(json: GltfJson): Mat4[] {
  const nodes = json.nodes ?? [];
  const parents = parentsOf(json);
  const world: (Mat4 | undefined)[] = new Array(nodes.length);
  const visit = (index: number, depth: number): Mat4 => {
    if (world[index]) return world[index]!;
    if (depth > nodes.length) throw broken("the node tree has a loop");
    const parent = parents.get(index);
    const own = localMatrix(nodes[index]);
    world[index] = parent === undefined ? own : multiply(visit(parent, depth + 1), own);
    return world[index]!;
  };
  return nodes.map((_, index) => visit(index, 0));
}

// The position of a world matrix.
export function positionOf(matrix: Mat4): [number, number, number] {
  return [matrix[12], matrix[13], matrix[14]];
}
