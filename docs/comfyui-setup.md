# ComfyUI setup on System 1

Last checked: 2026-11-04

## Install

- Install path: `comfyui\ComfyUI_windows_portable\` inside the repo folder (not in git).
  Moved there from `C:\AI\ComfyUI_windows_portable\` on 2026-11-14. The old folder is renamed to `C:\AI\ComfyUI_windows_portable_OLD\`.
- Models: in `models\` inside the repo folder (not in git), or wherever `MODELS_DIR` in `backend\.env` points. See "Models folder" below.
- Type: official Windows portable build (NVIDIA)
- Source: `github.com/Comfy-Org/ComfyUI` (the old `comfyanonymous/ComfyUI` address redirects here)
- ComfyUI version: 0.39.0
- PyTorch: 2.14.0 with CUDA 13.0
- Python: 3.13.14 (bundled inside the portable folder)
- Unpacked with Windows built-in `tar.exe`. 7-Zip is not installed.
- One custom node: ComfyUI-SkinTokens-NoBlender (added 2026-12-22, see "Rigging and motion" below). No ComfyUI-Manager.

## Hardware seen by ComfyUI

- GPU: NVIDIA GeForce RTX 5090, 32,607 MB VRAM (driver 595.79)
- RAM: 128,627 MB
- Log line: `Device: cuda:0 NVIDIA GeForce RTX 5090 : cudaMallocAsync`

## How to start

Double-click `start-teczoforge.bat` in the repo folder (or the TeczoForge desktop shortcut). It:

1. Reads `MODELS_DIR` from `backend\.env` (empty: the `models\` folder in the repo).
2. Stops with a clear message if that folder does not exist (for example, the external drive is not plugged in).
3. Writes `comfyui\ComfyUI_windows_portable\ComfyUI\extra_model_paths.yaml`, so ComfyUI looks for every
   model type in `MODELS_DIR\<subfolder>`. This file is made new at every start. Do not edit it by hand.
4. Starts ComfyUI in a **minimised** window on the taskbar, with the same flags as `run_nvidia_gpu.bat`
   plus `--disable-auto-launch` (no extra ComfyUI browser tab). It uses `conhost.exe`, the classic console
   window, because Windows Terminal ignores "start minimised".

- To see the ComfyUI log, click the "ComfyUI" window on the taskbar. At the top it shows
  `Adding extra search path ... <MODELS_DIR>\...` for each model type.
- Closing that window stops ComfyUI.
- `run_nvidia_gpu.bat` in the ComfyUI folder still works, but then the window is not minimised and a browser tab opens.

## Models folder

All model files are in ONE folder: `MODELS_DIR` in `backend\.env`. Empty means `models\` in the repo folder.
Inside it are ComfyUI's usual subfolders (`diffusion_models\`, `text_encoders\`, `vae\`, `loras\`, ...)
and `llm\qwen3.8-27b\` for the translate model. The translate paths in `backend\.env` are relative to this folder,
for example `TRANSLATE_MODEL_PATH=llm\qwen3.8-27b\Qwen3.8-27B-UD-Q5_K_M.gguf`.

### How to move models to an external drive

1. Close the ComfyUI, backend and frontend windows.
2. Move the whole `models` folder to the drive, for example to `E:\TeczoForgeModels`.
3. In `backend\.env`, set `MODELS_DIR=E:\TeczoForgeModels`. Then start TeczoForge as usual.

If the drive is not plugged in, `start-teczoforge.bat` says so and does not start ComfyUI.

## Address

- `http://127.0.0.1:8188`
- It listens on this PC only. Do not change this (see CLAUDE.md section 7).

## Models installed

All inside the models folder (`MODELS_DIR`, see above). The 3D and music presets also need these files:
`trellis_2_int8_convrot`, `pixal3d_int8_convrot`, `acestep_v1.5_xl_turbo_bf16` (`diffusion_models\`),
`trellis_2_shape_vae_bf16`, `trellis_2_texture_vae_bf16`, `ace_1.5_vae` (`vae\`), `qwen_0.6b_ace15`, `qwen_4b_ace15`
(`text_encoders\`), `dino_v3_L_naf_fp32` (`clip_vision\`), `moge_2_vitl_normal_fp16` (`geometry_estimation\`)
and `birefnet` (`background_removal\`).

| File | Folder | Size |
|---|---|---|
| `z_image_turbo_bf16.safetensors` | `diffusion_models\` | 11.46 GB |
| `qwen_3_4b.safetensors` | `text_encoders\` | 7.49 GB |
| `ae.safetensors` | `vae\` | 319.8 MB |
| `wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors` | `diffusion_models\` | 13.31 GB |
| `wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors` | `diffusion_models\` | 13.31 GB |
| `umt5_xxl_fp8_e4m3fn_scaled.safetensors` | `text_encoders\` | 6.27 GB |
| `wan_2.1_vae.safetensors` | `vae\` | 0.24 GB |
| `wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise.safetensors` | `loras\` | 1.14 GB |
| `wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise.safetensors` | `loras\` | 1.14 GB |
| `flux-2-klein-4b-fp8.safetensors` | `diffusion_models\` | 4.07 GB |
| `flux2-vae.safetensors` | `vae\` | 336.2 MB |
| `wan2.2_s2v_14B_fp8_scaled.safetensors` | `diffusion_models\` | 16.39 GB |
| `wav2vec2_large_english_fp16.safetensors` | `audio_encoders\` | 631 MB |
| `wan2.2_t2v_lightx2v_4steps_lora_v1.1_high_noise.safetensors` | `loras\` | 1.23 GB |

Note: the Download button in ComfyUI saves files through the browser.
Check that each file ends up in the models folder, in the subfolder listed above.

## First test (text to image)

- Template: `image_z_image_turbo` (Z-Image-Turbo)
- Settings: 1024 x 1024, 8 steps
- First run (models loading): 7.86 seconds
- Second run (models already loaded): 2.71 seconds
- Speed: about 3.5 steps per second
- Model memory loaded: about 19.6 GB in total

## Image-to-video test (FRG-13)

Date: 2026-10-07. Model chosen by Jaya: Wan 2.2 14B image to video (option A).

- Template: "Wan 2.2 14B Image to Video" (`video_wan2_2_14B_i2v`). No custom nodes needed.
- Jaya ran it once by hand in ComfyUI and exported it with Workflow > Export (API).
  It is the preset `presets/image-to-video-basic/` (workflow.json is the unchanged export).
- Settings in the export: 640 x 640, 81 frames at 16 fps (5 seconds), 20 steps
  (10 high-noise + 10 low-noise), cfg 3.5. The template's 4-step speed-up switch is **off**.
- Measured by Claude Code through the ComfyUI API, start image: the red car (1024 x 1024),
  models already in memory from Jaya's run. VRAM is the whole GPU (`nvidia-smi`), sampled every 0.5 s.

| Run | Time | GPU memory before | Peak GPU memory |
|---|---|---|---|
| As exported (20 steps), run 1 | 268.8 s | 15.9 GB | 29.8 GB |
| As exported (20 steps), run 2 | 265.8 s | 15.4 GB | 28.6 GB |
| Test copy with the 4-step speed-up switch on (not saved) | 32.8 s | 15.9 GB | 30.6 GB |

- Peak use is about 29 to 31 GB of the 32.6 GB VRAM. Close other GPU-heavy programs while making videos.
- Output: an `.mp4` file of about 1.5 MB in `ComfyUI\output\video\`.
- The first run after starting ComfyUI is slower, because about 30 GB of models must load. Not measured.

## Image-to-video fast preset (FRG-33)

Date: 2026-10-11. Preset `presets/image-to-video-fast/`.

- Jaya opened the Wan 2.2 image-to-video workflow in ComfyUI, turned the 4-step LightX2V switch **on**
  ("Enable 4steps LoRA?"), ran it, and exported it with Workflow > Export (API). workflow.json is the unchanged export.
- Settings: 640 x 640, 81 frames at 16 fps (5 seconds), 4 steps (2 high-noise + 2 low-noise), cfg 1,
  with the LoRAs `wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise` and `..._low_noise`. Still two sampler passes (`"stages": 2`).
- Measured by Jaya, plus one check run:

| Run | Time | Peak GPU memory |
|---|---|---|
| First run, including model loading | 36.72 s | 28.8 GB |
| Check run by Claude Code through the preset (app's own input checks, then ComfyUI API), 2026-10-11 | 38.5 s | not measured |

- About 7 times faster than the basic preset (about 266 s). `estimatedSeconds` in preset.json is 37.

## Video duration for the Wan image-to-video presets (FRG-52)

Date: 2026-10-14. Both Wan image-to-video presets have a Duration input: 3, 5 (default) or 7 seconds.
The backend writes seconds x 16 + 1 frames (49, 81 or 113) into `length` of the WanImageToVideo node (`129:98`).

- Measured by Claude Code: the workflow was built by the app's own code (`buildWorkflow`), then sent to the
  ComfyUI API. 640 x 640, 16 fps, a new seed for each run. VRAM is the whole GPU (`nvidia-smi`), sampled every 0.5 s.
- Frame counts were checked by decoding each output file: 49, 81 and 113 frames, exactly as chosen.

| Preset | Length | Run | Time | GPU memory before | Peak GPU memory |
|---|---|---|---|---|---|
| Fast | 7 s (113 frames) | Run 1, including model loading | 60.5 s | 1.4 GB | 28.6 GB |
| Fast | 7 s (113 frames) | Run 2 | 52.3 s | 22.5 GB | 29.2 GB |
| Fast | 3 s (49 frames) | For comparison | 17.5 s | 22.6 GB | 31.4 GB |
| Fast | 5 s (81 frames) | For comparison | 34.0 s | 26.0 GB | 31.4 GB |
| Normal (20 steps) | 7 s (113 frames) | Run 1, right after the Fast runs | 468.0 s | 24.3 GB | 30.9 GB |

- 7 s did not run out of memory on either preset, so all three lengths stay.
- 7 s takes about 1.5 to 1.75 times as long as 5 s (Fast: 52 s against 34 to 37 s; Normal: 468 s against about 266 s).
- Peak GPU memory is about the same for every length (29 to 31 GB), because ComfyUI keeps models loaded
  as long as memory allows. It does not show how much memory each length needs.
- The page scales `estimatedSeconds` by the chosen length (Fast, 7 s: about 52 s, which matches the measurement).

## Image edit preset: FLUX.2 klein 4B (FRG-34)

Date: 2026-10-12. Preset `presets/image-edit-klein/` ("Edit Image").

- Template: "Image Edit (Flux.2 Klein 4B Distilled)" (`image_flux2_klein_image_edit_4b_distilled`). No custom nodes needed.
- Licence: Apache 2.0, so client work is OK. Use only the **4B** files. The 9B files have a non-commercial licence.
  The text encoder `qwen_3_4b.safetensors` is the same file Z-Image uses.
- Jaya ran it in ComfyUI and exported it with Workflow > Export (API). workflow.json is the unchanged export.
  It still holds the template's unused second Load Image (node `81`). It is not connected to anything, so ComfyUI skips it.
- Settings: 4 steps, cfg 1, start image scaled to about 1 megapixel. The result has the start image's shape.
- Measured by Claude Code through the preset in the app. Start image: the red paper boat (1024 x 1024),
  instruction "make the sky a sunset. Keep the paper boat, the water and the trees as they are."
  VRAM is the whole GPU (`nvidia-smi`), sampled every 0.5 s.

| Run | Time | GPU memory before | Peak GPU memory |
|---|---|---|---|
| Run 1 (models moved back onto the GPU) | 4.6 s | 4.0 GB | 15.4 GB |
| Run 2 | 2.7 s | 14.2 GB | 16.9 GB |
| Same picture with Z-Image "Image to Image", for comparison | 8.6 s | 2.4 GB | 22.6 GB |

- Result: klein changed only the sky (and its reflection in the water). The boat, water and trees stayed the same.
- Z-Image image to image redraws the whole picture from a full description. On the same picture the sky only turned
  a little pink, and the boat was redrawn. For "change one thing" requests, klein is the better choice.

## Avatar: Wan 2.2 S2V (sound to video)

Date added: 2026-11-04. For the Avatar feature (FRG-83 to FRG-89).

- Three new files, listed in the model table above. Moved from Downloads with `move-s2v-models.bat`.
- The other files S2V needs were already installed: `umt5_xxl_fp8_e4m3fn_scaled` and `wan_2.1_vae`.
- The LoRA is the **text-to-video** 4-step LightX2V LoRA (v1.1, high noise). The ComfyUI S2V template uses it.
  It is not the same file as the two image-to-video LoRAs.
- ComfyUI 0.39.0 has the S2V nodes built in (`WanSoundImageToVideo`, `WanSoundImageToVideoExtend`,
  `AudioEncoderLoader`, `AudioEncoderEncode`). No custom nodes needed.
- Template: "Wan 2.2 14B Sound to Video" (`video_wan2_2_14B_s2v`).
- One S2V part makes 77 frames at 16 fps (about 4.8 s). Longer videos need "extend" parts in the workflow.
- The voice model (wav2vec2) is trained on English. Lip sync may be weaker for other languages.

### Measurements (FRG-83)

Date: 2026-11-05. Measured by Claude Code: each exported workflow was sent to the ComfyUI API as it is, with only the
photo, voice and a new seed filled in. 640 x 640, 16 fps. VRAM is the whole GPU (`nvidia-smi`), sampled every 0.5 s.
Frames and lengths were read from each output file with ffmpeg tools. Tamil and Malay were not tested (Jaya's choice).

| Workflow | Voice | Run | Time | GPU memory before | Peak GPU memory | Frames | Video length | Audio length | Lip sync (Jaya) |
|---|---|---|---|---|---|---|---|---|---|
| `workflow.json` | English, 5.0 s | Run 1, including model loading | 36.0 s | 1.8 GB | 28.6 GB | 78 | 4.875 s | 4.875 s | Accurate |
| `workflow.json` | English, 5.0 s | Run 2 | 31.8 s | 22.7 GB | 27.0 GB | 78 | 4.875 s | 4.875 s | Accurate |
| `workflow-10s.json` | English, 14.0 s | One run | 66.1 s | 22.8 GB | 27.7 GB | 158 | 9.875 s | 9.875 s | Accurate |
| `workflow-15s.json` | English, 14.0 s | One run | 99.9 s | 22.3 GB | 27.1 GB | 238 | 14.875 s | 13.990 s | Accurate |

- Every output `.mp4` has a sound track (AAC). The output node is `113` (SaveVideo).
- A voice longer than the video is cut to the video length. The 5.0 s voice became 4.875 s and the 14.0 s voice became 9.875 s.
- A voice shorter than the video is not stretched or looped. In the 15 s run the audio is 0.885 s shorter than the video,
  so the end of the video has no voice.
- The real frame counts are 78, 158 and 238: one part gives 78 frames, and each Extend part adds 80.
- The 14.0 s voice is the first 14 s of a longer ElevenLabs file, cut during a pause.
- The prompt was kept as exported ("The man is playing the guitar...").
- Jaya's words, for all runs together: "the lip sync is accurate. the body movement is good."
- Framing problem. Jaya: "the framing cuts the face in half", from the top of the nose to the torso, with the hair missing.
  Cause: `WanSoundImageToVideo` centre-crops the photo to the 640 x 640 video. The test photo is 899 x 1474, so about
  288 pixels are lost from the top and from the bottom, and the top of the head is in the part lost at the top.
  A plain centre crop of the photo matches the video frame.
- Framing re-test: the same photo, cropped by hand to a square from its top edge (898 x 898), with `workflow.json` and the
  5.0 s voice. The whole head and face stay in the frame (checked on one frame at 2 s). 32.1 s, 22.3 GB before, 26.5 GB peak,
  78 frames, 4.875 s video, 4.875 s audio. So square photos are not cut. Tall photos need cropping first.


## Rigging and motion (SkinTokens and SAM 3D Body)

Date added: 2026-12-22. For the rig and animate feature (FRG-129 to FRG-137).

- Add-on: `ComfyUI\custom_nodes\ComfyUI-SkinTokens-NoBlender` (commit `0f7cb09`, MIT licence). It needs extra Python packages.
  `packages-before.txt` in the portable folder lists the packages from before the install.
- Local fix in the add-on, because it does not work with diffusers 0.43.0: `LayerNorm` is imported from `torch.nn` in
  `skintokens\vendor\model\skin_vae\autoencoders\autoencoder_kl_tripo2.py` and
  `skintokens\vendor\model\skin_vae\transformers\tripo2_transformer.py`. An update of the add-on can remove this fix.
- The SkinTokens model (about 1.6 GB) is not in the models folder. The add-on keeps it in
  `C:\Users\Teczo Jaya\.cache\huggingface\`. It downloads again if that folder is deleted.
- Motion uses nodes that are built into ComfyUI. New files in the models folder:
  `sam_3d_body_dinov3_bf16.safetensors` (`detection\`, 2.64 GB), `rt_detr_v4-x-hgnet_fp32.safetensors`
  (`diffusion_models\`, 236 MB) and `sam3.1_multiplex_fp16.safetensors` (`checkpoints\`, 1.63 GB).
  The last one is only needed for videos with more than one person. The app does not use it now.
- Test results: `docs/pending-presets/video-to-motion/README.md`.

## Problems found during setup

1. Claude Code could not start the `.bat` file itself. Jaya starts ComfyUI by hand.
2. First start failed with `WinError 4551` on `torch\lib\shm.dll`
   ("An Application Control policy has blocked this file").
   - Cause: Windows Smart App Control was On.
   - Fix used: Jaya turned Smart App Control off
     (Windows Security > App & browser control > Smart App Control settings).
   - If this error returns, check that Smart App Control is still off.

## Not done yet

- Showing videos in the app. This is ticket FRG-14.
