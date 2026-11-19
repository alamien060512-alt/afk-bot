# Window Auto Clicker (Windows)

Plays a configurable sequence of mouse clicks, key presses and waits inside a **chosen window** in the background, so you can keep using other apps.

## Run
Install Python 3.8+ (python.org, tick "Add to PATH"), then:

    python autoclicker.py

No extra packages needed.

## Make a standalone .exe
    pip install pyinstaller
    pyinstaller --onefile --noconsole autoclicker.py
    (result: dist\autoclicker.exe)

## Get the .exe
GitHub > Actions > "Build autoclicker.exe" > latest run > download the **AutoClicker-exe** artifact.

## Use
1. Pick the target window (Refresh if it's not listed).
2. Build a sequence: choose Click / Key / Wait, fill the editor, **Add step**. Reorder with Move up/down. Each step has *Hold* (how long the key/button stays down) and *Wait after* (the rhythm).
3. Set repeat count and optional timing jitter. Start with the button or the hotkey (default F6).
4. Save/Load profiles as JSON.

Keys: letters, digits, space, enter, tab, esc, arrows, f1-f12, shift, ctrl, alt...

## Notes
- Input is posted to the window, so your real mouse/keyboard stay free. Some games ignore background input; keys go to the window as a whole.
- If the target runs as Administrator, run this as Administrator too.
- Don't minimise the target window.

## Games (Minecraft etc.)
Games ignore background input and pause when unfocused. Leave **Focus mode** ticked: for each action the app briefly brings the game to the front, sends real input, then switches back to your previous window. If the game locks the cursor (Minecraft in-game), also tick **Don't move my mouse**. Typing in another app during the split second of an action can leak into the game.

## Minecraft Bedrock quick start
1. Open Minecraft Bedrock and load your world.
2. In the app press **Refresh**, pick a **Bedrock preset**, press **Apply preset** (selects the "Minecraft" window, turns on Focus mode + Don't move my mouse).
3. Click into the game so the cursor is locked, aim at what you want, then press the hotkey (F6 by default; change it if the game uses it).
4. Bedrock pauses when unfocused, and may show the pause menu after Focus mode switches away and back. If a click lands on the pause menu, close it with Esc in-game first, and avoid long idle gaps with other windows on top.
