# Window Auto Clicker (Windows)

Clicks inside a **chosen window** in the background, so you can keep using other apps.

## Run
Install Python 3.8+ (python.org, tick "Add to PATH"), then:

    python autoclicker.py

No extra packages needed.

## Make a standalone .exe
    pip install pyinstaller
    pyinstaller --onefile --noconsole autoclicker.py
    (result: dist\autoclicker.exe)

## Use
1. Open the app you want clicked, click **Refresh**, choose it in *Target window*.
2. Click **Pick with mouse (3s)**, then hover over the spot in that window. (Or type x, y manually - they are relative to the window's content area.)
3. Set interval, button, optional click limit.
4. **Start** or press the hotkey (default **F6**) from anywhere to toggle.

## Notes
- Clicks are sent as window messages (`PostMessage`), not by moving your real mouse, so your cursor stays free.
- Most normal apps/browsers work. Some games/apps read raw/DirectInput or ignore background input; those can't be clicked in the background by any simple tool.
- If the target runs as Administrator, run this app as Administrator too.
- The target window can be covered by other windows, but don't minimise it (some apps stop rendering).
