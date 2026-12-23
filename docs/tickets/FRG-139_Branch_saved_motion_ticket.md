# TeczoForge — Branch canvas: use a saved motion (FRG-139)

Read CLAUDE.md fully before you start. All its rules apply.
Wroom is not connected. This file takes its place. Jaya asked for this on 23 Dec 2026.

**Branch:** `feat/FRG-139-branch-saved-motion`. It needs FRG-138 in `main`.

## Goal

Jaya makes two characters and wants the same movement on both. Until now each one needed its own video.
Now a motion that was made before can be put on any 3D model in Branch, with no new video.

## In scope

1. The Animate box under a finished 3D card has two choices: "New motion" (as before, the default)
   and "Saved motion".
2. "Saved motion" lists the finished motions of all projects, the newest first: picture, name, date
   and length. It is the same list as on the Animate page. A chosen motion can be looked at in 3D.
3. "Use this motion" makes one card with two steps: add a skeleton (an older one is used again), then
   put the motion on the model. The card has the name of the motion.
4. The rest is the same as for the other animation cards: progress, cancel, "Try again" for a failed
   step, the moving model, Download and Download FBX. It goes on when the page is closed.

## Out of scope

Several motions in one file (the Animate page does that), taking a motion from a video or from an animated
character that has no saved motion, naming a motion in Branch, searching the list.

## Exit criteria

1. Two 3D models, one saved motion: both get the same movement, and no video and no motion job is made.
2. A model without a skeleton gets one first. A model that has one goes straight to the last step.
3. A model that is not a person: the card says so, and nothing crashes.
4. "New motion" and older animation cards work as before.
5. No saved motions yet: the box says how to make one.
6. Light and dark mode look right. `tsc --noEmit` and `npm run build` pass. No new dependency.

**Report:** DONE / NOT DONE / BLOCKED / NOTICED / HOW TO TEST.
