# Make an .fbx for Unity from a rigged or animated .glb (FRG-136). Runs inside Blender, with no window:
#   blender --background --factory-startup --python-exit-code 1 --python glb_to_fbx.py -- <in.glb> <out.fbx>
# Only the backend starts it (backend/src/fbx.ts), with two paths that it has checked.
# It writes the mesh, the skeleton, every clip and the pictures into one file.

import os
import sys
import tempfile

import bpy

# The motions have 16 or 24 frames per second. 48 fits both, so no frame moves in time.
FPS = 48


def main():
    glb_path, fbx_path = sys.argv[sys.argv.index("--") + 1:]

    # An empty scene: no cube, light or camera.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.render.fps = FPS
    # disable_bone_shape: do not add the small ball that Blender draws for each bone.
    bpy.ops.import_scene.gltf(filepath=glb_path, disable_bone_shape=True)

    armatures = [o for o in bpy.context.scene.objects if o.type == "ARMATURE"]
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if len(armatures) != 1 or not meshes:
        raise RuntimeError(f"Expected one skeleton and a mesh, found {len(armatures)} and {len(meshes)}.")
    clips = prepare_clips(armatures[0])

    with tempfile.TemporaryDirectory() as folder:
        save_pictures(folder)
        bpy.ops.export_scene.fbx(
            filepath=fbx_path,
            object_types={"ARMATURE", "MESH", "EMPTY"},
            # Unity: 1 unit is 1 metre, and the character gets scale 1.
            apply_scale_options="FBX_SCALE_ALL",
            # Only the bones of the character: no extra end bones.
            add_leaf_bones=False,
            # Each clip is its own take, with the clip's own name (an NLA strip in Blender).
            bake_anim=bool(clips),
            bake_anim_use_nla_strips=True,
            bake_anim_use_all_actions=False,
            bake_anim_simplify_factor=0.0,
            # The pictures go inside the .fbx.
            path_mode="COPY",
            embed_textures=True,
        )

    # The backend writes this line to its log.
    print(f"FBX: {len(armatures[0].data.bones)} bones, {len(clips)} clips, {len(bpy.data.images)} pictures")


# The .glb import switches every clip off ("mute"), and the .fbx export leaves such clips out.
# Switch them on. Returns the names of the clips.
def prepare_clips(armature):
    if not armature.animation_data:
        return []
    armature.animation_data.action = None
    names = []
    for track in armature.animation_data.nla_tracks:
        track.mute = False
        for strip in track.strips:
            strip.mute = False
            strip.name = track.name
            names.append(track.name)
    return names


# The pictures in a .glb have no file name, and could be a type that Unity cannot read (WebP).
# Save each one as a PNG first: the .fbx then holds the PNG, with a real name.
def save_pictures(folder):
    for index, image in enumerate(bpy.data.images):
        path = os.path.join(folder, f"{bpy.path.clean_name(image.name) or 'picture'}_{index}.png")
        image.file_format = "PNG"
        image.save(filepath=path)
        if image.packed_file:
            image.unpack(method="REMOVE")
        image.filepath = path


main()
