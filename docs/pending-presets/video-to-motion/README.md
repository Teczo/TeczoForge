# Rig and video-to-motion test (Step 0, 22-23 Dec 2026)

Tested on System 1, ComfyUI 0.39.0, RTX 5090. Workflows are in API format. Not loaded by the app
(they are in `docs/`, not `presets/`). FRG-131 and FRG-133 move them into `presets/`.

| Test | Result |
|---|---|
| Rig, 696,556 triangles | 52 bones, Mixamo names. 141 s, including a 1.6 GB model download |
| Rig, 49,421 triangles | 52 bones, Mixamo names. 22 s |
| TRELLIS.2 with node `186` `target_face_count` 50000 | 49,421 triangles, 32 MB, 59 s |
| Video to motion, 81 frames at 16 fps | 29 s |
| The same motion on both models | Good. Arms, legs, feet and fingers follow the video |

1. Rig: `../rig-skintokens/workflow.json`. Input: node `2` `model_file`. Output: node `4`.
   A plain file name in ComfyUI's `input\` folder works. No `3d\` subfolder is needed.
   The finger names from the add-on are often in the wrong order. The prototype puts them right.
2. Motion: `workflow.json`. Input: node `1` `file`. Output: node `12` (an animated .glb of a grey person).
   `fps` comes from the video, so the speed is right. Node `15` is only a check video.
   SAM 3.1 tracking is not used. It is only needed for more than one person.
3. Apply: `retarget-prototype.py` (with `glb.py`) is a test script, not app code. Run it like this:
   `python retarget-prototype.py no out.glb motion.glb rigged.glb`
   `no` = leave the shoulders alone. `sh` turns the shoulders too, but it looked worse.
   `reference.json` has joint positions made by this script, to check the app code against.
   The two .glb files it names are in ComfyUI's `output\3d\` folder on System 1.
4. Add-on fix: ComfyUI-SkinTokens-NoBlender does not work with diffusers 0.43.0. In
   `skin_vae/autoencoders/autoencoder_kl_tripo2.py` and `skin_vae/transformers/tripo2_transformer.py`,
   `LayerNorm` is now imported from `torch.nn`. An update of the add-on can remove this fix.
