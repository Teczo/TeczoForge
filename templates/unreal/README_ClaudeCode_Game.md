# {NAME} ({CODE}): assets from TeczoForge for Unreal Engine

This folder was exported by TeczoForge. It holds the art and audio for the Unreal game **{NAME}**
(game code `{CODE}`). Claude Code: read all of this before you import anything.

## 1. Read the manifest first

1. Read `asset_manifest.json` first. Find every asset by its `id`, and use its `path`.
2. Never guess a file name or a folder. If an asset is not in the manifest, ask Jaya.
3. `{CODE}_GameDesign.md` in this folder says what each asset is for.

## 2. Do not change this folder

1. Do not rename, move or edit any file here. TeczoForge overwrites them on the next export.
2. Keep this folder outside the `Content` folder of the project. Import from it into `Content`.
3. Use the asset `id` as the name in Unreal, so a new export can replace the old asset.

## 3. 3D models (.glb)

1. Import the `.glb`. Unreal reads glTF files, so no other program is needed.
2. Scale each model so its height is `target_height_m` from the manifest. Metres x 100 = Unreal centimetres.
   Measure the bounds after the import, then scale. Do not guess the scale.
3. Put the pivot at the bottom centre.
4. Turn Nanite on for models without a skeleton.
5. Use simple collision for objects that the player can touch. Use no collision for the others.

## 4. Characters with a skeleton (.fbx)

1. An asset with an `fbxPath` has a skeleton. Import the `.fbx` as a Skeletal Mesh, not the `.glb`.
2. The bones have Mixamo names, and the top bone is the hips. There is no root bone.
   The `.fbx` was first made for Unity, so check the size after the import: compare it with `target_height_m`.
3. If the size or the skeleton is wrong, stop and tell Jaya. Do not repair the file by hand.
4. `clips` lists the animation clips in the file. Use the IK Retargeter to put other animations on the character.
5. If `fbxPath` is null but the `.glb` has a skeleton, tell Jaya: Blender must be set up in TeczoForge.

## 5. Pictures and sound

1. `Textures/`: normal colour textures with mipmaps, sRGB on.
2. `UI/`, `Icons/`, `Sprites/`: texture group UI, no mipmaps, compression for user interface.
3. `Backgrounds/`: no mipmaps.
4. `Audio/`: music from TeczoForge is `.mp3`. If Unreal refuses a file type, stop and tell Jaya.

## 6. Assets that are not ready

1. `"status": "missing"`: not approved yet. Use a grey shape with the asset's `id` as its name.
2. `"status": "external"`: made by hand outside TeczoForge. Use a placeholder and tell Jaya.
3. `needs` lists work that is not done yet. Give Jaya a list. Do not pretend it is done.
