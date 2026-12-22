# TeczoForge — Rig and animate 3D characters (FRG-129 to FRG-137)

Tickets that let Jaya add a skeleton to a 3D character, take motion from a video, and put that motion
on the character. Run them in order, one at a time. One branch and one pull request per ticket.

Read CLAUDE.md fully before you start. All its rules apply: git rules (section 8), safety rules
(section 7), allowed dependencies (section 3), presets (section 6), UI theme rules (section 15),
definition of done (section 11), report format (section 12).

Wroom is not connected. This file takes its place. Treat each ticket below exactly like a Wroom ticket.

## Before FRG-129 (Jaya does this once)

1. FRG-126 is merged (22 Dec 2026).
2. Commit to `main`: this file, `docs/pending-presets/rig-skintokens/`,
   `docs/pending-presets/video-to-motion/`, `docs/comfyui-setup.md` and the `CLAUDE.md` change.

If any of these is missing in `main`, STOP and report.

FRG-127 (speech) and FRG-128 (export) are not part of this work. They can be built before or after.

## Goal of the whole feature

1. A 3D character has a "Rig this model" button. It makes a new 3D model with a skeleton inside.
2. A video has a "Get motion" button. It makes a 3D motion file.
3. A rigged character has an "Animate" button. Jaya picks one or more motions, or makes a new video.
   The result is one animated .glb file.
4. The 3D viewer plays the animation.
5. Unity gets an .fbx file, so the character can use Unity's Humanoid system.

## Words used here

- **Rig**: a skeleton inside a 3D model. Each bone moves a part of the body.
- **Motion**: an animated skeleton of a grey person, made from a video. It can be used on many characters.
- **Clip**: one named animation inside a 3D file, for example `Walk`.
- **Rest pose**: the pose of a skeleton before any animation, for example a T-pose.

## Decisions already made (22-23 Dec 2026)

| Topic | Decision | Why |
|---|---|---|
| Rig tool | SkinTokens, with the add-on ComfyUI-SkinTokens-NoBlender | Tested. 52 bones with Mixamo names. |
| Motion tool | SAM 3D Body, built into ComfyUI | Tested. It follows the video closely. |
| Where the motion is put on the character | In the TeczoForge backend, in TypeScript. No Blender. | Tested with a small script. It only adds data to the .glb. The mesh and pictures are not touched. |
| What Blender does | Only .glb to .fbx (FRG-136) | Unity's Humanoid setup needs .fbx. |
| Motion files | A motion is a normal job with its own gallery item | One motion can be used on many characters. |
| Several motions | One result can hold several clips | A game character needs Idle, Walk and more in one file. |
| Humans only | Two arms, two legs, one person per video | Animals and groups are later. |

## What is already there (checked on 23 Dec 2026)

1. Test results, both workflows, draft `preset.json` files, the test script and check numbers:
   `docs/pending-presets/video-to-motion/README.md`. Read it before FRG-130.
2. `presets.ts`: input kinds are `text`, `seed`, `number`, `image`, `audio`. `PRESET_TYPES` has no `rig` or `motion`.
3. `inputs.ts`: `ensureStartImages()` puts a missing picture or voice back into ComfyUI before a job.
4. `sendTo.ts`: "Send to" only takes pictures. `SendToMenu.tsx`: a video only offers "Extend".
5. `join.ts`: a job that runs in the backend and not in ComfyUI. FRG-134 works the same way.
6. `outputKinds.ts`: `.glb` is kind `3d`. `pickOutputFile()` skips pictures only for `audio` and `3d` presets.
7. `ModelViewer.tsx`: shows a .glb with `three`. It does not play animations.
8. `lastFrame.ts`: `runFfmpeg()` shows how to run another program safely (no shell, with a time limit).
9. `gameFile.ts`: `rigging` and `animation` are always "to do by hand".

## Rules for all tickets

1. Do not install or update ComfyUI, its add-ons, Blender or any model.
2. No new npm dependency. `three` is allowed in the frontend only.
3. Never edit a `workflow.json`. Move it as it is.
4. Never change or overwrite a file in `data/outputs/`. Every result is a new file.
5. If something fails 2 times with the same error, stop and report.
6. Messages to the user are in simple English.

---

## FRG-129 — Choose how detailed a 3D model is

**Branch:** `feat/FRG-129-3d-detail-choice`

**Goal:** Jaya can make a light 3D model that is right for a game character.

**In scope**

1. In `presets/image-to-3d-trellis2/preset.json` and `presets/image-to-3d-pixal3d/preset.json`, add one input:
   key `detail`, label "Detail", kind `number`, node `186`, field `target_face_count`, default `700000`,
   options: `700000` "High (700,000 triangles)", `50000` "Game character (50,000)", `30000` "Light (30,000)".
   Note: "Choose Game character if you want to rig and animate it."
2. Check that the choice shows on the Generate page, in Edit on a board card, and in chat cards.

**Out of scope:** any code change, other presets, changing models that exist, Games and Packs settings.

**Exit criteria**

1. TRELLIS.2 with "Game character" gives a .glb with 50,000 triangles or fewer. It looks right in the viewer.
2. The same for Pixal3D.
3. With no choice, the result is the same as today (up to 700,000).
4. A Games model card and a Packs model card still run.
5. No `.ts` or `.tsx` file changed. If one must change, STOP and say why.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

---

## FRG-130 — Presets can take a 3D model or a video as input

**Branch:** `feat/FRG-130-model-and-video-inputs`

**Goal:** A preset can use a finished 3D model or a finished video, the same way it uses a picture today.

**In scope**

1. `presets.ts`: two new input kinds.
   1. `model`: the file name of a finished `.glb` in `data/outputs/`.
   2. `video`: the file name of a finished `.mp4`, `.webm` or `.mov` in `data/outputs/`.
   3. Only plain names: letters, digits, `_` and `-`, then the ending. No folders, no `..`.
2. `presets.ts`: add `rig` and `motion` to `PRESET_TYPES`.
3. `outputKinds.ts`: for `rig` and `motion` presets, `pickOutputFile()` skips pictures, as for `3d`.
4. `inputs.ts`: before a job is queued, make sure the file is in ComfyUI's input folder.
   1. If it is missing, upload it from `data/outputs/` with the same name.
   2. Do not make a copy in `data/inputs/`. These files are large.
   3. First check if the file is there without downloading all of it (a `HEAD` request to `/view`).
      If ComfyUI does not support that, say so in the report and use the check that exists today.
   4. ComfyUI refuses uploads above 100 MB. Above 95 MB, answer: "This 3D model is too large.
      Make it again with Detail set to Game character." For a video: "This video is too large."
5. `sendTo.ts`: a finished 3D model can go to a preset with a `model` input, and a finished video to a
   preset with a `video` input. The new job keeps `sourceJobId`, as today. Pictures work as before.
6. `SendToMenu.tsx`: a 3D result lists the presets with a `model` input. A video lists "Extend", as today,
   and also the presets with a `video` input. If the list is empty, show no menu.
7. Generate page: for a `model` or `video` input, show the chosen file and a "Choose" button. It opens a
   list of finished 3D models or videos (`GET /api/jobs?status=done`). Reuse the look of the picture picker.
8. Chat: a preset with a `model` or `video` input gets no chat tool, like `audio` today.
9. Branch: a picture node must not offer these presets. Check `pictureActions` in `BranchPage.tsx`.

**Out of scope:** uploading your own video or 3D file, the rig and motion presets, the viewer.

**Exit criteria**

1. Make a test preset folder with a `model` input from `docs/pending-presets/rig-skintokens/`.
   A finished 3D model can be sent to it from the Gallery and from the Generate page. The job runs.
   Remove the test folder before the pull request.
2. The same with `docs/pending-presets/video-to-motion/` and a finished video.
3. Delete the file from ComfyUI's input folder and run the job again. It still works.
4. A name such as `../x.glb`, or a picture name in a `model` input, is refused with a clear message.
5. Send to for pictures, Extend for videos, Avatar and chat cards work as before.
6. `tsc --noEmit` passes in the backend. `npm run typecheck` and `npm run build` pass in the frontend.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

---

## FRG-131 — Rig a character

**Branch:** `feat/FRG-131-rig-character`

**Goal:** "Rig this model" gives a 3D character with a correct skeleton.

**In scope**

1. Move `docs/pending-presets/rig-skintokens/` to `presets/rig-skintokens/`. Check the node ids in `preset.json`.
2. New file `backend/src/glb.ts`: read a .glb file, change its JSON part, write it as a new file.
   1. It reads nodes, skins, animations, accessors and buffer views. It can add data at the end.
   2. It never changes the mesh or the pictures.
   3. It checks the file header and sizes first. A broken file gives a clear error.
   4. No dependency. `docs/pending-presets/video-to-motion/glb.py` shows how the file is built.
3. After a `rig` job finishes, and before it is marked done, check the skeleton:
   1. These bones must be there, each with the start `mixamorig:`: Hips, Spine, Neck, Head, and for Left and
      Right: Arm, ForeArm, Hand, UpLeg, Leg, Foot.
   2. If one is missing, the job fails: "This model could not be rigged as a person. Use one character with
      two arms and two legs, in a T-pose, with the arms away from the body."
4. Put the finger names right. The add-on often mixes up Index, Middle, Ring and Pinky.
   1. For each hand, order the four fingers across the palm, starting at the thumb side. Use the method in
      `retarget-prototype.py` (search for "order the fingers across the palm").
   2. Rename the bones in the saved file. If a hand has no thumb or not four fingers, leave its names alone.
5. Save on the job: `rig: { bones: <number>, fingersRenamed: true | false }`.
6. Show "Rigged" as a small `Badge` on the job in the Gallery and on the Generate page.
7. Sidebar: rig presets show in the 3D group on the Generate page.
8. Under the preset, show the tips: T-pose or A-pose, arms away from the body, empty hands, and
   Detail set to "Game character".

**Out of scope:** moving bones by hand, animals, the viewer, animation.

**Exit criteria**

1. A T-pose character with "Game character" detail is rigged in about 30 seconds (the first run after
   ComfyUI starts can be slower).
2. The new .glb opens in Blender or another viewer, with a skeleton and the same colours as before.
3. The left and right finger names are in the right order: Index next to the thumb, then Middle, Ring, Pinky.
   Test with `riglow_00001.glb` in ComfyUI's `output\3d\` folder: all four names on both hands were wrong there.
4. A model that is not a person (for example a pump) fails with the message in 3.2, or is refused by the
   add-on with a clear message. The backend does not crash.
5. `tsc --noEmit` and `npm run build` pass. No new dependency.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

---

## FRG-132 — The 3D viewer plays animations and shows bones

**Branch:** `feat/FRG-132-viewer-animation`

**Goal:** Jaya can see if a rig and an animation are good, inside TeczoForge.

**In scope** (only `ModelViewer.tsx` and its styles, unless a shared part is needed)

1. If the .glb has animations: play the first one, in a loop.
2. Controls in the bar: Play / Pause, a time slider, speed (0.5x, 1x), and a clip dropdown if there are
   two clips or more.
3. If the .glb has a skeleton: a "Show bones" button. Use `SkeletonHelper` from `three`.
4. The camera is placed from the first frame. The body must not disappear when it moves
   (set `frustumCulled = false` on skinned meshes).
5. The saved picture for the grids shows the first frame.
6. Free the animation and the helper when the viewer closes.
7. A model with no animation and no skeleton looks exactly as today.

**Out of scope:** editing animation, showing two models at once, recording a video.

**Exit criteria**

1. `soldier-march-low-detail-test.glb` in `TeczoForge Library\3D Models` marches. Pause, the slider and
   the speed work.
2. "Show bones" shows the skeleton, and it moves with the body.
3. A plain 3D model shows no new buttons.
4. Open and close the viewer 10 times. The browser console has no errors and no "too many WebGL contexts".
5. Light and dark mode look right. `npm run typecheck` and `npm run build` pass.

To test a file that is not a job: copy it into `data/outputs/` with a new name, open it through
`/api/outputs/<name>`, and remove your copy after the test. If there is no simple way to open it in the
viewer, test after FRG-134 and say so in the report.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

---

## FRG-133 — Get motion from a video

**Branch:** `feat/FRG-133-video-to-motion`

**Goal:** "Get motion" on a finished video gives a 3D motion that can be used again.

**In scope**

1. Move `docs/pending-presets/video-to-motion/preset.json` and `workflow.json` to `presets/video-to-motion/`.
   Leave the README, the test script and `reference.json` in `docs/`.
2. Check the node ids. Output is node `12`. Node `15` (a check video) is not used by the app.
3. A finished motion is kind `3d` and shows in the viewer as a moving grey person.
4. Show "Motion" as a small `Badge` in the Gallery and on the Generate page.
5. After the job, read the .glb with `glb.ts`. If it has no animation, or it has no `bone_001`, the job fails:
   "No person was found in this video. Use a video of one person with the whole body in view."
6. Save on the job: `motion: { seconds, fps, frames }`. Show the length in seconds.
7. A motion can be renamed, for example "Walk". Save the name in the job's `title`. If the app has no route
   to change a title, add `PATCH /api/jobs/<id>/title` (1 to 60 characters, any team member).
8. Under the preset, show the tips: one person, whole body in view, camera not moving, and the video should
   start with the person standing straight.

**Out of scope:** more than one person, faces, uploading your own video, cutting the motion.

**Exit criteria**

1. "Get motion" on a 5 second Wan video gives a motion of 5.0 seconds (81 frames at 16 fps).
2. The grey person does the same movement as the video, at the same speed.
3. A video with no person (for example the red car) fails with the message in 5.
4. Rename a motion to "Walk". The name is still there after a page reload.
5. `tsc --noEmit` and `npm run build` pass.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

---

## FRG-134 — Put motions on a rigged character

**Branch:** `feat/FRG-134-apply-motion`

**Goal:** The backend makes one animated .glb from a rigged character and one or more motions.

This is the hardest ticket. A working test script exists: `docs/pending-presets/video-to-motion/retarget-prototype.py`.
Copy its method into TypeScript. Do not invent another method.

**In scope**

1. New file `backend/src/retarget.ts`: plain functions, no routes, no file access.
   1. Input: the rigged model and one motion (from `glb.ts`). Output: per frame, one rotation for each
      character bone, and the place of the hips.
   2. Bone table, from `bone_NNN` to Mixamo names: copy `MAP` and the finger table from the script.
   3. For each frame and bone: take the change of the motion bone from its rest pose, in world space, and
      give the character bone the same change.
   4. Direction fix for arms, hands, fingers, upper legs and lower legs. The two rest poses are different
      (A-pose and T-pose). Feet, body, head and shoulders get no direction fix.
   5. Standing-straight fix: frame 0 is used to remove a constant lean forward or back of the body, neck,
      head and feet. It is on by default and can be turned off. If the lean of a bone is more than
      25 degrees, do not fix that bone.
   6. Ground fix: move the hips up or down so that the lowest foot is on the ground in every frame.
   7. The finger names must be right first (FRG-131). For a rig made before FRG-131, use the same function.
2. New file `backend/src/animate.ts`: the job.
   1. `POST /api/animate`, body: `{ rigJobId, clips: [{ motionJobId, name }], standStraight: true }`.
      1 to 10 clips. Names: 1 to 40 letters, digits or `_`, and all different.
   2. It is a normal job that runs in the backend, like a join (`join.ts`). One at a time.
      `sourceJobId` is the rigged character, so the project and "Used in" work.
   3. Do not use `sourceJobIds`. That field means "joined clips". Save `animation: { rigJobId, clips }` instead.
   4. Each motion becomes one clip in the new file, with the given name and its own speed.
   5. The result is `animated-<time>-<random>.glb` in `data/outputs/`, kind `3d`.
   6. It uses no GPU. It must work while ComfyUI is busy or closed. It must not block the backend: other
      requests still answer. Let other work run between frames, or use a worker thread from Node.js.
   7. Cancel is not needed. Answer: "This only takes a short time."
3. A check script: `npm run retarget-test` in `backend/package.json`.
   1. It uses `riglow_00001.glb` and `motion_00001.glb` from ComfyUI's `output\3d\` folder and compares the
      joint positions with `docs/pending-presets/video-to-motion/reference.json`.
   2. It prints OK or FAIL for each joint and frame. Add the command to CLAUDE.md section 10.

**Out of scope:** the Animate page, loops, jumps, walking through space, cutting clips, Blender, .fbx.

**Exit criteria**

1. `npm run retarget-test` prints OK for every joint. Every position is within 0.005 of the reference.
2. One rigged soldier with one motion: the viewer shows him marching, with fingers that bend.
3. The same motion on a different rigged character also looks right.
4. Two motions give one .glb with two clips, and the viewer's dropdown shows both names.
5. The original rigged file and the motion file are not changed (compare the file hash before and after).
6. It takes less than 30 seconds for one 5 second motion. Write the time in the report.
7. `tsc --noEmit` passes. No new dependency.

**Stop and report if:** positions are still more than 0.005 away after 2 different tries. Say which joints
and frames are wrong. Do not change `reference.json`.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

---

## FRG-135 — The Animate page

**Branch:** `feat/FRG-135-animate-page`

**Goal:** From a rigged character, Jaya gets an animated character without knowing the steps in between.

**In scope**

1. An "Animate" button on every rigged character (Gallery and Generate page). It opens a full page.
2. Left: the character in the viewer. Right: two choices.
3. **Use a saved motion.** A list of all finished motions with picture, name and length. Jaya ticks one or
   more, checks the clip names, and presses "Animate". This calls `POST /api/animate`.
4. **Make a new motion.** One text box: "What should the character do?"
   1. Start picture: the picture the 3D model was made from. Find it through `sourceJobId`
      (rigged model, then 3D model, then picture). If it is not found, ask for a picture.
   2. If that picture is a T-pose, the video also starts in a T-pose. Show the picture with a "Change"
      button, and the note: "A picture where the person stands normally works best."
   3. Build the video prompt from Jaya's text and add: "The whole body stays in view. Static camera, the
      camera does not move." Show the full prompt. Jaya can edit it.
   4. Video preset: a dropdown of the video presets with an `image` input. Default `image-to-video-fast`.
   5. The steps run one after another: video, then motion, then animate. Each is a normal job.
   6. After the video, STOP and show it: "Use this video" or "Try again" (new seed). A bad video gives a
      bad motion, so Jaya checks it first.
   7. Show which step is running. If a step fails, show its message and a "Try again" for that step only.
   8. After a page reload, finished steps are not lost: the video and the motion are in the Gallery, and
      the motion is in the saved list. The page does not need to continue by itself.
5. The result shows in the viewer, with Download and "Animate again".

**Out of scope:** a new database collection, loops, cutting clips, editing bones, batches.

**Exit criteria**

1. Pick a saved motion and press Animate. The character moves in the viewer.
2. Type "He waves with his right hand". The video is made and shown. "Use this video" makes the motion and
   the animated character with no more clicks.
3. "Try again" on the video makes a different video.
4. Two saved motions give one file with two clips.
5. A model that is not rigged has no Animate button.
6. Light and dark mode look right. `npm run typecheck`, `npm run build` and `tsc --noEmit` pass.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

---

## FRG-136 — Download as FBX for Unity

**Branch:** `feat/FRG-136-fbx-download`

**Goal:** Jaya gets an .fbx file that works with Unity's Humanoid setup.

**Before this ticket (Jaya does this by hand)**

1. Put the full path to `blender.exe` in `BLENDER_PATH` in `backend/.env`,
   for example `C:\Program Files\Blender Foundation\Blender 5.0\blender.exe`.
2. Tell Claude Code the Blender version.

If `BLENDER_PATH` is empty, STOP and report.

**In scope**

1. `BLENDER_PATH` in `backend/.env.example`, with a short explanation. Empty: the feature is off, and the page says
   "FBX is not set up."
2. New file `backend/blender/glb_to_fbx.py` and a small runner in the backend.
   1. Run Blender with no window: `--background --factory-startup --python <script> -- <in.glb> <out.fbx>`.
      No shell. A time limit of 3 minutes. One at a time.
   2. The script takes only the two paths from the backend. The backend checks both.
   3. Read the .glb, write the .fbx with the mesh, the skeleton, every clip, and the pictures inside the file.
   4. Keep the bone names `mixamorig:...`. Do not add extra end bones.
3. `POST /api/jobs/<id>/fbx` makes the file, and a "Download FBX" button on rigged and animated characters
   gets it. Save it in `data/fbx/<name>.fbx`. If it exists already, use it again.
4. CLAUDE.md section 10: how to test this.

**Out of scope:** Unreal, cleaning meshes in Blender, plain 3D models, installing Blender.

**Exit criteria**

1. Download the .fbx of an animated soldier. It has the skeleton, the clips and the colours when opened in Blender.
2. **Jaya checks in Unity** (write these steps in HOW TO TEST): import the .fbx, set Rig to Humanoid, press
   Apply. There is no error, and the clip plays. Say that this was not tested by Claude Code.
3. With `BLENDER_PATH` empty or wrong, the app still starts, and the button gives a clear message.
4. No Blender process is left running after a time-out.
5. `tsc --noEmit` and `npm run build` pass.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / MANUAL SETUP NEEDED / HOW TO TEST.

---

## FRG-137 — Games: rigging and animation are no longer "by hand"

**Branch:** `feat/FRG-137-game-rig-and-animation`

**Goal:** A game character with the need `rigging` or `animation` is finished inside TeczoForge.

**In scope**

1. **Rigging.** A `model` asset with the need `rigging` or `animation` gets a third step, `rig-skintokens`,
   when that preset is installed. It starts when the 3D model is approved, the same way as the steps of FRG-96.
   The step takes the approved 3D model as its `model` input.
2. For these assets, the 3D step uses `detail` 50000. Other models stay at 700000.
3. **Animation.** After the rig is approved, an asset with the need `animation` shows an "Animate" button. It
   opens the Animate page (FRG-135). When the result is done, Jaya presses "Use for this asset".
   1. The export then uses the animated file. The asset is only fully approved when this is done.
   2. Which motions a character gets is Jaya's choice. Nothing is animated by itself.
4. **Export.** For a rigged or animated character, put the .glb and also the .fbx (FRG-136) in
   `Models/{Category}/`, with the same name. In `asset_manifest.json` add `fbxPath` (or `null`) and
   `clips` (a list of names). If Blender is not set up, export the .glb and say so in the export report.
5. `templates/unity/README_ClaudeCode.md`: for characters, use the .fbx with the Humanoid rig. `needs` that
   are finished are no longer listed as open.
6. Games page: a finished need does not show "To do by hand".
7. `npm run games-add-steps` also adds the rig step to `planned` model assets. Started or approved assets:
   it lists them and changes nothing.
8. `docs/game-design-format.md`: change the `needs` line.

**Out of scope:** Packs, a list of motions in the game design file, Unreal, Animator Controllers in Unity.

**Exit criteria**

1. Import a small test game with one character with both needs. It gets 3 steps. After the 3D model is
   approved, the rig step starts by itself.
2. Animate it, press "Use for this asset", and export. The folder has the .glb and the .fbx, and the
   manifest has the clip names.
3. A model with no needs (for example a crate) has 2 steps, as before.
4. With the folder `presets/rig-skintokens/` renamed for a moment, import still works and the label
   "To do by hand: Rigging" shows as before.
5. Games imported before this ticket still open and export.
6. `tsc --noEmit` and `npm run build` pass.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.

---

## Later (not tickets yet)

1. Smooth loops for Walk and Idle, and cutting the start and end of a clip.
2. Upload your own video, for example from a phone.
3. Jumps and walking through space. NVIDIA GEM-X can give this, but it is a separate install.
4. Rig and motion in the Branch canvas.
5. More than one person in a video.
6. Rigging and animation in Asset Packs, and Unreal.
