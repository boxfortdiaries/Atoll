# Atoll one-thumb driving rule

This is a permanent pre-publish contract for the phone build. A change cannot ship if any law below fails, unless the project owner explicitly overrides that specific failure.

## 1. The chase camera follows the tug

- The camera rides behind the tug.
- While the player steers, camera yaw follows the tug's heading. There is no independent one-finger orbit or pitch control.
- The authored chase pitch remains stable. Camera gestures may change zoom distance only; they never orbit, pitch, pan, or reposition the camera independently of the tug.
- Law 1 governs normal interactive play. A fully scripted, non-interactive cutscene may temporarily use an authored camera when that framing is part of the event.
- While a scripted cutscene is active, no drive, orbit, pitch, pan, zoom, or reset gesture is accepted. The locked chase camera and normal gesture controls return immediately when the cutscene ends.

## 2. Gesture kind decides the action — never screen position

- A single-finger press-and-drag that starts anywhere on the unobstructed play surface drives the tug. Holding applies throttle, horizontal drag steers, and release eases the tug to a stop through the existing boat drag.
- Two-finger pinch changes chase distance anywhere on the unobstructed play surface. It has no top, bottom, left, right, percentage, or orientation zone.
- Double-tapping the unobstructed play surface resets chase zoom to the authored default distance only. Camera yaw, pitch, target, framing, and chase lock do not change.
- Beginning a pinch cancels any pending single-finger drive claim, so the same touch sequence can never drive and zoom at once.
- No screen-region percentage zones, split-screen controls, independent camera orbit, or camera-position gestures may return.

## 3. HUD controls own their touches

- A touch that starts on a button, the sea chart, the autopilot prompt, a fishing control, a modal, or the settings panel belongs to that control.
- A HUD-owned touch must never apply throttle, steer, start a pinch, or count toward the play-surface double-tap reset.
- Controls may occupy the layout where they are useful; they do not create invisible driving or camera zones around themselves.
- No new driving button, joystick, orbit control, camera-position control, or extra HUD chrome is added.

## Required gate

Run `node assets/one-thumb-driving-check.mjs index.html --prove` before publishing. The command must:

1. pass the fixed candidate build, proving chase yaw follows steering, tap-drag drives from widely separated play-surface locations, pinch zoom works in widely separated locations, double-tap performs a zoom-only reset, and HUD controls keep touch ownership;
2. enable a temporary old bottom-band region regression; and
3. show that the same check fails that deliberately broken variant with a named law-2 failure; and
4. run an isolated scripted quest-and-mail loop that accepts a quest from an island dock, picks up its matching mail, delivers it to the destination island, verifies quest progress advanced and both delivery and quest coins were paid, then restores the touched game state;
5. buy a shipyard engine upgrade through the production purchase function, verify the listed coins are spent and top speed increases, then restore every upgrade tier and coin value; and
6. expand the sea chart with a full quest/mail summary and prove the chart, footer, quest list, and Full Tour button do not overlap.
