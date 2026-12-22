import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { AnimationMixer, Box3, PMREMGenerator, PerspectiveCamera, Scene, SkeletonHelper, Vector3, WebGLRenderer } from "three";
import type { AnimationAction, AnimationClip, Mesh, Object3D, SkinnedMesh } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { Bone, Box, Download, Pause, Play } from "lucide-react";
import { keepThumbnail, THUMBNAIL_SIZE } from "./modelThumbnail";

// The 3D viewer (FRG-27). Shows a .glb model: drag to rotate, scroll or pinch to zoom,
// right-drag to move. "Reset view" goes back to the first view.
// A model with animations plays the first one in a loop, with Play / Pause, a time slider, the
// speed and a list of clips. A model with a skeleton can show its bones (FRG-132).
// It also draws the still pictures of models for the grids (renderThumbnail, at the end).
// This file is the only one that uses "three". Media.tsx and modelThumbnail.ts load it only when
// a model is shown or a picture must be made, so other pages do not download three.

type ModelViewerProps = { url: string; alt: string; style?: CSSProperties };

// The speeds the player offers.
const SPEEDS = [0.5, 1];
// How often the time slider follows the animation, in milliseconds (not every frame).
const SLIDER_UPDATE_MS = 100;

// The animation player: the mixer plays one clip at a time on the model.
type Player = { mixer: AnimationMixer; clips: AnimationClip[]; action: AnimationAction };

export default function ModelViewer({ url, alt, style }: ModelViewerProps) {
  const box = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const playerRef = useRef<Player | null>(null);
  const bonesRef = useRef<SkeletonHelper | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  // What the bar shows. Only set when the model has animations or a skeleton.
  const [clipNames, setClipNames] = useState<string[]>([]);
  const [clipIndex, setClipIndex] = useState(0);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [speed, setSpeed] = useState(1);
  const [hasBones, setHasBones] = useState(false);
  const [showBones, setShowBones] = useState(false);

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    let stopped = false;
    setClipNames([]);
    setHasBones(false);
    setShowBones(false);
    setPlaying(true);
    setTime(0);

    const renderer = new WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    element.appendChild(renderer.domElement);

    // A soft room light, so the model's textures and metal parts look right.
    const scene = new Scene();
    const pmrem = new PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    const environment = pmrem.fromScene(room, 0.04);
    scene.environment = environment.texture;

    const camera = new PerspectiveCamera(40, 1, 0.01, 1000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controlsRef.current = controls;

    // Keep the picture the size of the box, also in full screen.
    const resize = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (width === 0 || height === 0) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    resize();

    // Each frame: move the animation on by the time since the last frame, then draw.
    let lastFrame = performance.now();
    let lastSlider = 0;
    renderer.setAnimationLoop(() => {
      const now = performance.now();
      const player = playerRef.current;
      if (player) {
        player.mixer.update((now - lastFrame) / 1000);
        if (now - lastSlider > SLIDER_UPDATE_MS) {
          lastSlider = now;
          setTime(player.action.time);
        }
      }
      lastFrame = now;
      controls.update();
      renderer.render(scene, camera);
    });

    let model: Object3D | null = null;
    new GLTFLoader()
      .loadAsync(url)
      .then((gltf) => {
        if (stopped) {
          disposeModel(gltf.scene);
          return;
        }
        model = gltf.scene;
        scene.add(model);

        // A skinned mesh moves away from where it stands at rest. Without this, three may think it is
        // out of view and stop drawing it, so the body would disappear while it moves.
        const skinned = skinnedMeshesOf(model);
        for (const mesh of skinned) mesh.frustumCulled = false;
        if (skinned.length > 0) {
          const helper = new SkeletonHelper(model);
          helper.material.depthTest = false; // The bones show through the body.
          helper.visible = false;
          scene.add(helper);
          bonesRef.current = helper;
          setHasBones(true);
        }

        // Animations: go to the first frame of the first clip, so the camera and the saved picture use it.
        if (gltf.animations.length > 0) {
          const mixer = new AnimationMixer(model);
          const action = mixer.clipAction(gltf.animations[0]).play();
          mixer.update(0);
          playerRef.current = { mixer, clips: gltf.animations, action };
          setClipNames(gltf.animations.map((clip, index) => clip.name || `Clip ${index + 1}`));
          setClipIndex(0);
          setDuration(gltf.animations[0].duration);
        }

        const size = frameModel(model, camera, gltf.animations.length > 0);
        controls.target.set(0, 0, 0);
        controls.minDistance = size * 0.1;
        controls.maxDistance = size * 10;
        controls.update();
        controls.saveState(); // "Reset view" goes back here.
        setState("ready");

        // Keep a square picture of this first view for the grids, if the model has none yet.
        // The canvas is square only for this one draw; resize() puts it back before the next frame.
        renderer.setPixelRatio(1);
        renderer.setSize(THUMBNAIL_SIZE, THUMBNAIL_SIZE, false);
        camera.aspect = 1;
        camera.updateProjectionMatrix();
        renderer.render(scene, camera);
        const picture = canvasPicture(renderer.domElement);
        renderer.setPixelRatio(window.devicePixelRatio);
        resize();
        keepThumbnail(url, picture);
      })
      .catch((error) => {
        console.error("Could not show the 3D model:", error);
        if (!stopped) setState("error");
      });

    return () => {
      stopped = true;
      renderer.setAnimationLoop(null);
      observer.disconnect();
      controls.dispose();
      controlsRef.current = null;
      // Free the animation and the bones helper (FRG-132).
      if (playerRef.current && model) {
        playerRef.current.mixer.stopAllAction();
        playerRef.current.mixer.uncacheRoot(model);
      }
      playerRef.current = null;
      if (bonesRef.current) {
        scene.remove(bonesRef.current);
        bonesRef.current.dispose();
        bonesRef.current = null;
      }
      if (model) disposeModel(model);
      environment.dispose();
      room.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [url]);

  // ---- The player's buttons ----

  function togglePlay() {
    const player = playerRef.current;
    if (!player) return;
    player.action.paused = playing;
    setPlaying(!playing);
  }

  function seek(seconds: number) {
    const player = playerRef.current;
    if (!player) return;
    player.action.time = seconds;
    player.mixer.update(0); // Show the new pose now, also while paused.
    setTime(seconds);
  }

  function chooseSpeed(value: number) {
    if (playerRef.current) playerRef.current.mixer.timeScale = value;
    setSpeed(value);
  }

  function chooseClip(index: number) {
    const player = playerRef.current;
    if (!player) return;
    player.action.stop();
    player.action = player.mixer.clipAction(player.clips[index]).play();
    player.action.paused = !playing;
    player.mixer.update(0);
    setClipIndex(index);
    setDuration(player.clips[index].duration);
    setTime(0);
  }

  function toggleBones() {
    if (bonesRef.current) bonesRef.current.visible = !showBones;
    setShowBones(!showBones);
  }

  const fileName = url.split("/").pop() ?? url;
  const animated = clipNames.length > 0;
  return (
    <div className="model-viewer" style={style} title={alt}>
      <div className="model-viewer-canvas" ref={box} />
      {state !== "ready" && (
        <div className="model-viewer-note">
          <Box size={48} />
          <span>{state === "loading" ? "Loading 3D model..." : "This 3D model could not be shown. Download it to open it in another program."}</span>
          <span className="file-tile-name">{fileName}</span>
        </div>
      )}
      <div className="model-viewer-bar">
        {state === "ready" && animated && (
          <div className="model-viewer-player">
            <button type="button" className="icon-button" onClick={togglePlay} title={playing ? "Pause" : "Play"} aria-label={playing ? "Pause" : "Play"}>
              {playing ? <Pause size={16} /> : <Play size={16} />}
            </button>
            <input
              type="range"
              min={0}
              max={duration || 0}
              step={0.01}
              value={Math.min(time, duration)}
              onChange={(event) => seek(Number(event.target.value))}
              aria-label="Time"
            />
            <span className="model-viewer-time">
              {time.toFixed(1)} / {duration.toFixed(1)} s
            </span>
            <select className="model-viewer-select" value={speed} onChange={(event) => chooseSpeed(Number(event.target.value))} aria-label="Speed">
              {SPEEDS.map((value) => (
                <option key={value} value={value}>
                  {value}x
                </option>
              ))}
            </select>
            {clipNames.length >= 2 && (
              <select className="model-viewer-select" value={clipIndex} onChange={(event) => chooseClip(Number(event.target.value))} aria-label="Clip">
                {clipNames.map((name, index) => (
                  <option key={index} value={index}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}
        {state === "ready" && !animated && <span className="model-viewer-hint">Drag to rotate. Scroll to zoom.</span>}
        {state === "ready" && hasBones && (
          <button type="button" className={`button ${showBones ? "active" : ""}`} onClick={toggleBones} aria-pressed={showBones}>
            <Bone size={16} /> {showBones ? "Hide bones" : "Show bones"}
          </button>
        )}
        {state === "ready" && (
          <button type="button" className="button" onClick={() => controlsRef.current?.reset()}>
            Reset view
          </button>
        )}
        <a className="button" href={url} download>
          <Download size={18} /> Download
        </a>
      </div>
    </div>
  );
}

// The skinned meshes of a model (the parts that move with a skeleton).
function skinnedMeshesOf(model: Object3D): SkinnedMesh[] {
  const meshes: SkinnedMesh[] = [];
  model.traverse((object) => {
    if ((object as SkinnedMesh).isSkinnedMesh) meshes.push(object as SkinnedMesh);
  });
  return meshes;
}

// Put the model in the middle and move the camera back until all of it fits.
// Returns the size of the model (the diagonal of its box).
// animated (FRG-132): the model is measured in its current pose (the first frame), and the camera
// also moves back far enough for the tallest side, with room for the movement. A standing person
// with the arms down has a short diagonal, so the diagonal alone puts the camera too close.
function frameModel(model: Object3D, camera: PerspectiveCamera, animated = false): number {
  model.updateMatrixWorld(true); // The bones must be in their current place before a skinned mesh is measured.
  const bounds = new Box3().setFromObject(model, animated);
  const center = bounds.getCenter(new Vector3());
  const box = bounds.getSize(new Vector3());
  const size = bounds.isEmpty() ? 1 : box.length() || 1;
  model.position.sub(center);
  // The camera's direction is the same for every model. Static models: as before FRG-132.
  let distance = 1;
  if (animated && !bounds.isEmpty()) {
    const tallest = Math.max(box.x, box.y, box.z);
    const fits = (tallest / 2 / Math.tan((camera.fov / 2) * (Math.PI / 180))) * ANIMATED_MARGIN;
    distance = Math.max(1, fits / (size * CAMERA_DIRECTION_LENGTH));
  }
  camera.near = size / 100;
  camera.far = size * 100 * distance;
  camera.updateProjectionMatrix();
  camera.position.set(size * 0.6 * distance, size * 0.35 * distance, size * 0.9 * distance);
  camera.lookAt(0, 0, 0);
  return size * distance;
}

// The length of the camera's direction (0.6, 0.35, 0.9) above.
const CAMERA_DIRECTION_LENGTH = Math.hypot(0.6, 0.35, 0.9);
// Extra room around an animated model, because it moves out of its first pose.
const ANIMATED_MARGIN = 1.35;

// What the canvas shows right now, as a PNG. Call it straight after a draw.
function canvasPicture(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

// ---- Pictures for the grids (see modelThumbnail.ts) ----

// One hidden renderer for all pictures, kept for as long as the page is open. A browser allows
// only a few renderers, so making a new one for each picture would switch off the 3D viewers.
let pictureMaker: { renderer: WebGLRenderer; scene: Scene; camera: PerspectiveCamera } | null = null;

// Draw a model once, from the same first view as the viewer, and give back the PNG picture.
// An animated model is drawn at the first frame of its first clip (FRG-132).
// The model is freed again after the draw. modelThumbnail.ts calls this for one model at a time.
export async function renderThumbnail(url: string): Promise<Blob> {
  if (!pictureMaker) {
    const renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(THUMBNAIL_SIZE, THUMBNAIL_SIZE, false);
    const scene = new Scene();
    const pmrem = new PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    scene.environment = pmrem.fromScene(room, 0.04).texture;
    room.dispose();
    pmrem.dispose();
    pictureMaker = { renderer, scene, camera: new PerspectiveCamera(40, 1, 0.01, 1000) };
  }
  const { renderer, scene, camera } = pictureMaker;
  const gltf = await new GLTFLoader().loadAsync(url);
  const model = gltf.scene;
  let mixer: AnimationMixer | null = null;
  try {
    scene.add(model);
    const skinned = skinnedMeshesOf(model);
    for (const mesh of skinned) mesh.frustumCulled = false;
    const animated = gltf.animations.length > 0;
    if (animated) {
      mixer = new AnimationMixer(model);
      mixer.clipAction(gltf.animations[0]).play();
      mixer.update(0);
    }
    frameModel(model, camera, animated);
    renderer.render(scene, camera);
    const picture = await canvasPicture(renderer.domElement);
    if (!picture) throw new Error("The browser could not save the picture.");
    return picture;
  } finally {
    if (mixer) {
      mixer.stopAllAction();
      mixer.uncacheRoot(model);
    }
    scene.remove(model);
    disposeModel(model);
  }
}

// Free the model's memory on the graphics card.
function disposeModel(model: Object3D) {
  model.traverse((object) => {
    if (!(object as Mesh).isMesh) return;
    const mesh = object as Mesh;
    mesh.geometry.dispose();
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of materials) {
      // Textures are the material's values that have a dispose function (map, normalMap, ...).
      for (const value of Object.values(material)) {
        if (isDisposable(value)) value.dispose();
      }
      material.dispose();
    }
  });
}

function isDisposable(value: unknown): value is { isTexture: true; dispose(): void } {
  return typeof value === "object" && value !== null && (value as { isTexture?: boolean }).isTexture === true;
}
