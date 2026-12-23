# TeczoForge — Branch canvas: animate a 3D model (FRG-138)

Read CLAUDE.md fully before you start. All its rules apply.
Wroom is not connected. This file takes its place. Jaya asked for this on 23 Dec 2026, before FRG-136 and FRG-137.

**Branch:** `feat/FRG-138-branch-animate`. It needs FRG-134 in `main`. It does not need FRG-135.

## Goal

In the Branch canvas, Jaya makes a picture of a character, then a 3D model from it. Then Jaya writes
"make the model walk" or "do a funny dance" under the 3D model, and gets the model with that movement.

## Decisions (Jaya, 23 Dec 2026)

| Topic | Decision |
|---|---|
| Check the video | The card stops after the video. Jaya presses "Use this video" or "Try again". A bad video gives a bad motion. |
| On the canvas | One card for one animation. It shows all steps. Not one card per step. |
| Who is in the video | A choice in the Animate box: "A person" (default) or "This character". The motion step is made for people: in Jaya's two robot videos it found a body in 36 of 81 frames, and in none. |

## In scope

1. A finished 3D card has an "Animate" button. It opens a box: "What should the character do?", and a
   dropdown of the video presets with a start picture. Default: `image-to-video-fast`.
2. "Create" makes one child card. Its steps run one after another, in the backend:
   1. **Rig**: add a skeleton to the 3D model. If this model was rigged before, that rig is used again.
   2. **Person picture**, only for "A person": a picture of a person standing straight, with
      `text-to-image-basic`. It is made once. Later animations use it again.
   3. **Video**: from the person's picture (or, for "This character", the picture the 3D model was made
      from), and Jaya's text. The text "The whole body stays in view. Static camera, the camera does not
      move." is added. With a person, the text also says that the man does the movement and stays a man.
   4. STOP. The card shows the video with "Use this video" and "Try again" (a new video, a new seed).
   5. **Motion**: get the motion from the video. It is named after Jaya's text, so it can be used again.
   6. **Animate**: put the motion on the rigged model (FRG-134).
3. Each step is a normal job, so each result is also in the Gallery and in the canvas's project.
4. The steps go on when the page is closed, and after a backend restart.
5. A step that fails shows its message, and "Try again" for that step only. If the motion fails, a new video can also be made.
6. A running rig, picture, video or motion step can be cancelled.
7. The finished card shows the moving model, Download, and the video.
8. Several animations can be made from one 3D card. Each one is its own card.
9. The Branch model is told about the button, so it can point to it.
10. A character without finger bones (a robot can have only thumbs) can be animated: the fingers stay still.

## Out of scope

Several motions in one file (the Animate page does that), choosing another start picture, starting an
animation from the question box, FBX, a Detail choice for 3D in Branch.

## Exit criteria

1. Picture, 3D, "Animate", "make the model walk": the card rigs the model, makes the video and stops.
2. "Try again" makes a different video. "Use this video" gives the moving model with no more clicks.
3. A second animation of the same 3D model does not rig again.
4. Reload the page during a step: the card goes on. Close the page: the next step still starts.
5. A model that is not a person: the card says so, and nothing crashes.
6. Old canvases load as before. Pictures, video, 3D and music cards work as before.
7. "A person" makes the person's picture only the first time. "This character" makes no person picture.
8. Light and dark mode look right. `tsc --noEmit`, `npm run typecheck` and `npm run build` pass. No new dependency.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.
