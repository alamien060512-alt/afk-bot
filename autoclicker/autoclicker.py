"""
Window Auto Clicker / Macro Player for Windows
-----------------------------------------------
Build a rhythm of steps (mouse clicks, key presses, waits), pick the target
window, press Start. Input is posted to that window only, so it can sit behind
other apps while you work. Needs only Python 3.8+ (or the built .exe).
"""
import ctypes
import json
import random
import sys
import threading
import time
import tkinter as tk
from ctypes import wintypes
from tkinter import filedialog, messagebox, ttk

if sys.platform != "win32":
    sys.exit("This app only runs on Windows.")

try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    try:
        ctypes.windll.user32.SetProcessDPIAware()
    except Exception:
        pass

user32 = ctypes.windll.user32
user32.GetAsyncKeyState.restype = ctypes.c_short
user32.VkKeyScanW.restype = ctypes.c_short

WM_MOUSEMOVE = 0x0200
WM_KEYDOWN, WM_KEYUP, WM_CHAR = 0x0100, 0x0101, 0x0102
BUTTONS = {
    "Left": (0x0201, 0x0202, 0x1),
    "Right": (0x0204, 0x0205, 0x2),
    "Middle": (0x0207, 0x0208, 0x10),
}
NAMED_KEYS = {
    "enter": 0x0D, "space": 0x20, "tab": 0x09, "esc": 0x1B, "backspace": 0x08,
    "shift": 0x10, "ctrl": 0x11, "alt": 0x12, "delete": 0x2E, "insert": 0x2D,
    "home": 0x24, "end": 0x23, "pageup": 0x21, "pagedown": 0x22,
    "left": 0x25, "up": 0x26, "right": 0x27, "down": 0x28,
}
for i in range(1, 13):
    NAMED_KEYS[f"f{i}"] = 0x6F + i
HOTKEYS = {f"F{i}": 0x6F + i for i in range(6, 11)}
ACTIONS = ["Click", "Key", "Wait"]


def _click(btn, hold, delay):
    return {"action": "Click", "value": btn, "x": 100, "y": 100, "hold": hold, "delay": delay}


# Minecraft Bedrock presets (Bedrock locks the cursor in-game, so clicks use the cursor as-is)
PRESETS = {
    "Right-click every 2 min": [_click("Right", 0.3, 120.0)],
    "AFK fishing (recast every 20s)": [_click("Right", 0.2, 20.0)],
    "Attack (left-click every 0.6s)": [_click("Left", 0.1, 0.6)],
    "Hold left-click, re-press every 30s": [_click("Left", 25.0, 0.5)],
}
EnumProc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)


def window_title(hwnd):
    n = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 1)
    user32.GetWindowTextW(hwnd, buf, n + 1)
    return buf.value


def list_windows():
    found = []

    def cb(hwnd, _):
        if user32.IsWindowVisible(hwnd) and window_title(hwnd).strip():
            found.append((hwnd, window_title(hwnd)))
        return True

    user32.EnumWindows(EnumProc(cb), 0)
    return found


def lp_mouse(x, y):
    return ((y & 0xFFFF) << 16) | (x & 0xFFFF)


def deepest_child(hwnd, x, y):
    pt = wintypes.POINT(x, y)
    target = hwnd
    for _ in range(8):
        child = user32.ChildWindowFromPointEx(target, pt, 0x0001 | 0x0004)
        if not child or child == target:
            break
        user32.MapWindowPoints(target, child, ctypes.byref(pt), 1)
        target = child
    return target, pt.x, pt.y


def do_click(hwnd, x, y, button, hold):
    target, cx, cy = deepest_child(hwnd, x, y)
    down, up, mk = BUTTONS[button]
    lp = lp_mouse(cx, cy)
    user32.PostMessageW(target, WM_MOUSEMOVE, 0, lp)
    user32.PostMessageW(target, down, mk, lp)
    if hold > 0:
        time.sleep(hold)
    user32.PostMessageW(target, up, 0, lp)


def resolve_key(name):
    """Return (vk, char_or_None) for a key name or single character."""
    n = name.strip()
    if n.lower() in NAMED_KEYS:
        return NAMED_KEYS[n.lower()], (" " if n.lower() == "space" else None)
    if len(n) == 1:
        vk = user32.VkKeyScanW(ord(n)) & 0xFF
        return (vk if vk != 0xFF else ord(n.upper())), n
    raise ValueError(f"Unknown key: {name!r}")


def do_key(hwnd, name, hold):
    vk, ch = resolve_key(name)
    scan = user32.MapVirtualKeyW(vk, 0)
    ext = 1 << 24 if vk in (0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x21, 0x22, 0x23, 0x24) else 0
    lp_down = 1 | (scan << 16) | ext
    lp_up = lp_down | (1 << 30) | (1 << 31)
    user32.PostMessageW(hwnd, WM_KEYDOWN, vk, lp_down)
    if ch:
        user32.PostMessageW(hwnd, WM_CHAR, ord(ch), lp_down)
    if hold > 0:
        time.sleep(hold)
    user32.PostMessageW(hwnd, WM_KEYUP, vk, lp_up)


def focus_window(hwnd):
    """Bring hwnd to the front. Returns the previously active window."""
    prev = user32.GetForegroundWindow()
    if prev != hwnd:
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, 9)  # SW_RESTORE
        k32 = ctypes.windll.kernel32
        me = k32.GetCurrentThreadId()
        fg = user32.GetWindowThreadProcessId(prev, None)
        user32.AttachThreadInput(me, fg, True)
        user32.SetForegroundWindow(hwnd)
        user32.AttachThreadInput(me, fg, False)
        time.sleep(0.12)
    return prev


def restore_window(prev, hwnd):
    if prev and prev != hwnd and user32.IsWindow(prev):
        user32.SetForegroundWindow(prev)


def focus_click(hwnd, x, y, button, hold, move):
    prev = focus_window(hwnd)
    old = wintypes.POINT()
    user32.GetCursorPos(ctypes.byref(old))
    if move:
        pt = wintypes.POINT(x, y)
        user32.ClientToScreen(hwnd, ctypes.byref(pt))
        user32.SetCursorPos(pt.x, pt.y)
        time.sleep(0.03)
    down, up = {"Left": (0x2, 0x4), "Right": (0x8, 0x10), "Middle": (0x20, 0x40)}[button]
    user32.mouse_event(down, 0, 0, 0, 0)
    time.sleep(max(hold, 0.06))
    user32.mouse_event(up, 0, 0, 0, 0)
    if move:
        user32.SetCursorPos(old.x, old.y)
    restore_window(prev, hwnd)


def focus_key(hwnd, name, hold):
    prev = focus_window(hwnd)
    vk, _ = resolve_key(name)
    scan = user32.MapVirtualKeyW(vk, 0)
    ext = 1 if vk in (0x25, 0x26, 0x27, 0x28, 0x2D, 0x2E, 0x21, 0x22, 0x23, 0x24) else 0
    user32.keybd_event(vk, scan, ext, 0)
    time.sleep(max(hold, 0.05))
    user32.keybd_event(vk, scan, ext | 2, 0)
    restore_window(prev, hwnd)


class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("Window Auto Clicker")
        self.resizable(False, False)
        self.windows, self.steps = [], []
        self.running, self.runs, self._hk_down = False, 0, False
        pad = {"padx": 6, "pady": 3}
        root = ttk.Frame(self, padding=10)
        root.grid()

        # target window
        t = ttk.LabelFrame(root, text="1. Target window")
        t.grid(row=0, column=0, sticky="we", **pad)
        self.win_box = ttk.Combobox(t, width=60, state="readonly")
        self.win_box.grid(row=0, column=0, **pad)
        ttk.Button(t, text="Refresh", command=self.refresh).grid(row=0, column=1, **pad)

        # sequence
        s = ttk.LabelFrame(root, text="2. Sequence (runs top to bottom, then repeats)")
        s.grid(row=1, column=0, sticky="we", **pad)
        cols = ("action", "detail", "hold", "delay")
        self.tree = ttk.Treeview(s, columns=cols, show="headings", height=8, selectmode="browse")
        for c, w, txt in (("action", 70, "Action"), ("detail", 280, "What"),
                          ("hold", 80, "Hold (s)"), ("delay", 100, "Wait after (s)")):
            self.tree.heading(c, text=txt)
            self.tree.column(c, width=w, anchor="w")
        self.tree.grid(row=0, column=0, rowspan=5, **pad)
        self.tree.bind("<<TreeviewSelect>>", self.load_selected)
        for i, (txt, cmd) in enumerate((("Move up", lambda: self.move(-1)), ("Move down", lambda: self.move(1)),
                                        ("Duplicate", self.duplicate), ("Delete", self.delete))):
            ttk.Button(s, text=txt, command=cmd).grid(row=i, column=1, sticky="we", **pad)

        # editor
        e = ttk.LabelFrame(root, text="3. Step editor")
        e.grid(row=2, column=0, sticky="we", **pad)
        self.act_var = tk.StringVar(value="Click")
        ttk.Label(e, text="Action").grid(row=0, column=0, **pad)
        ttk.Combobox(e, textvariable=self.act_var, values=ACTIONS, width=7, state="readonly").grid(row=0, column=1, **pad)
        ttk.Label(e, text="Key / Button").grid(row=0, column=2, **pad)
        self.val_var = tk.StringVar(value="Left")
        ttk.Entry(e, textvariable=self.val_var, width=12).grid(row=0, column=3, **pad)
        ttk.Label(e, text="X").grid(row=0, column=4)
        self.x_var, self.y_var = tk.IntVar(value=100), tk.IntVar(value=100)
        ttk.Spinbox(e, from_=0, to=10000, textvariable=self.x_var, width=6).grid(row=0, column=5)
        ttk.Label(e, text="Y").grid(row=0, column=6)
        ttk.Spinbox(e, from_=0, to=10000, textvariable=self.y_var, width=6).grid(row=0, column=7)
        ttk.Button(e, text="Pick position (3s)", command=self.pick).grid(row=0, column=8, **pad)
        ttk.Label(e, text="Hold (s)").grid(row=1, column=0, **pad)
        self.hold_var = tk.DoubleVar(value=0.0)
        ttk.Spinbox(e, from_=0, to=60, increment=0.05, textvariable=self.hold_var, width=7).grid(row=1, column=1, **pad)
        ttk.Label(e, text="Wait after (s)").grid(row=1, column=2, **pad)
        self.delay_var = tk.DoubleVar(value=1.0)
        ttk.Spinbox(e, from_=0, to=3600, increment=0.1, textvariable=self.delay_var, width=7).grid(row=1, column=3, **pad)
        ttk.Button(e, text="Add step", command=self.add).grid(row=1, column=4, columnspan=2, sticky="we", **pad)
        ttk.Button(e, text="Update selected", command=self.update_sel).grid(row=1, column=6, columnspan=3, sticky="we", **pad)
        ttk.Label(e, foreground="gray", text=(
            "Click: Key/Button = Left, Right or Middle, X/Y = spot in window.  "
            "Key: a, 1, space, enter, f5, left, shift...  Wait: only 'Wait after' is used."
        )).grid(row=2, column=0, columnspan=9, sticky="w", **pad)

        # run
        r = ttk.LabelFrame(root, text="4. Run")
        r.grid(row=3, column=0, sticky="we", **pad)
        ttk.Label(r, text="Repeat (0 = forever)").grid(row=0, column=0, **pad)
        self.rep_var = tk.IntVar(value=0)
        ttk.Spinbox(r, from_=0, to=10_000_000, textvariable=self.rep_var, width=8).grid(row=0, column=1, **pad)
        ttk.Label(r, text="Timing jitter +/- (s)").grid(row=0, column=2, **pad)
        self.jit_var = tk.DoubleVar(value=0.0)
        ttk.Spinbox(r, from_=0, to=60, increment=0.05, textvariable=self.jit_var, width=6).grid(row=0, column=3, **pad)
        ttk.Label(r, text="Hotkey").grid(row=0, column=4, **pad)
        self.hk_var = tk.StringVar(value="F6")
        ttk.Combobox(r, textvariable=self.hk_var, values=list(HOTKEYS), width=5, state="readonly").grid(row=0, column=5, **pad)
        self.toggle_btn = ttk.Button(r, text="Start", command=self.toggle)
        self.toggle_btn.grid(row=0, column=6, **pad)
        ttk.Button(r, text="Save profile", command=self.save).grid(row=0, column=7, **pad)
        ttk.Button(r, text="Load profile", command=self.load).grid(row=0, column=8, **pad)
        self.focus_var = tk.BooleanVar(value=True)
        self.nomove_var = tk.BooleanVar(value=False)
        ttk.Checkbutton(r, variable=self.focus_var, text=(
            "Focus mode (needed for games like Minecraft): briefly brings the window to the front, "
            "sends real input, then returns to your previous window")).grid(row=1, column=0, columnspan=9, sticky="w", **pad)
        ttk.Checkbutton(r, variable=self.nomove_var, text=(
            "Don't move my mouse (click where the cursor already is - use for games that lock the cursor)"
        )).grid(row=2, column=0, columnspan=9, sticky="w", **pad)
        ttk.Label(r, text="Bedrock preset").grid(row=3, column=0, **pad)
        self.preset_var = tk.StringVar(value=list(PRESETS)[0])
        ttk.Combobox(r, textvariable=self.preset_var, values=list(PRESETS), width=34, state="readonly").grid(
            row=3, column=1, columnspan=4, sticky="w", **pad)
        ttk.Button(r, text="Apply preset", command=self.apply_preset).grid(row=3, column=5, columnspan=2, sticky="we", **pad)
        self.status = ttk.Label(root, text="Idle")
        self.status.grid(row=4, column=0, sticky="w", **pad)

        self.steps = [{"action": "Click", "value": "Left", "x": 100, "y": 100, "hold": 0.0, "delay": 1.0}]
        self.redraw()
        self.refresh()
        self.after(50, self.poll_hotkey)
        self.protocol("WM_DELETE_WINDOW", self.on_close)

    # ---- window list / picking
    def refresh(self):
        self.windows = [(h, t) for h, t in list_windows() if t != self.title()]
        self.win_box["values"] = [t for _, t in self.windows]
        self.select_minecraft(quiet=True)
        if self.windows and self.win_box.current() < 0:
            self.win_box.current(0)

    def select_minecraft(self, quiet=False):
        """Select the Minecraft window. Bedrock's title is exactly 'Minecraft'."""
        idx = next((i for i, (_, t) in enumerate(self.windows) if t.strip() == "Minecraft"), None)
        if idx is None:
            idx = next((i for i, (_, t) in enumerate(self.windows) if "minecraft" in t.lower()), None)
        if idx is None:
            if not quiet:
                messagebox.showwarning("Minecraft", "No Minecraft window found. Open the game, then press Refresh.")
            return False
        self.win_box.current(idx)
        return True

    def apply_preset(self):
        name = self.preset_var.get()
        if name not in PRESETS:
            return
        self.refresh()
        if not self.select_minecraft():
            return
        self.steps = [dict(x) for x in PRESETS[name]]
        self.rep_var.set(0)
        self.jit_var.set(0.0)
        self.focus_var.set(True)
        self.nomove_var.set(True)
        self.redraw(0)
        self.status.config(text="Bedrock preset loaded - click into the game, then press the hotkey")

    def hwnd(self):
        i = self.win_box.current()
        return self.windows[i][0] if 0 <= i < len(self.windows) else None

    def pick(self, n=3):
        h = self.hwnd()
        if not h:
            return messagebox.showwarning("Pick", "Select a target window first.")
        if n:
            self.status.config(text=f"Hover over the spot in the target window... {n}")
            return self.after(1000, self.pick, n - 1)
        pt, rect = wintypes.POINT(), wintypes.RECT()
        user32.GetCursorPos(ctypes.byref(pt))
        user32.GetClientRect(h, ctypes.byref(rect))
        user32.ScreenToClient(h, ctypes.byref(pt))
        if 0 <= pt.x <= rect.right and 0 <= pt.y <= rect.bottom:
            self.x_var.set(pt.x)
            self.y_var.set(pt.y)
            self.status.config(text=f"Picked ({pt.x}, {pt.y})")
        else:
            self.status.config(text="Mouse wasn't over the target window")

    # ---- step editing
    def read_editor(self):
        a, v = self.act_var.get(), self.val_var.get().strip()
        try:
            step = {"action": a, "value": v, "x": self.x_var.get(), "y": self.y_var.get(),
                    "hold": float(self.hold_var.get()), "delay": float(self.delay_var.get())}
        except tk.TclError:
            messagebox.showwarning("Step", "Check the numeric fields.")
            return None
        if a == "Click" and v.capitalize() not in BUTTONS:
            messagebox.showwarning("Step", "Click button must be Left, Right or Middle.")
            return None
        if a == "Click":
            step["value"] = v.capitalize()
        if a == "Key":
            try:
                resolve_key(v)
            except ValueError as ex:
                messagebox.showwarning("Step", str(ex))
                return None
        return step

    def sel(self):
        s = self.tree.selection()
        return int(s[0]) if s else None

    def redraw(self, select=None):
        self.tree.delete(*self.tree.get_children())
        for i, s in enumerate(self.steps):
            if s["action"] == "Click":
                what = f'{s["value"]} click at ({s["x"]}, {s["y"]})'
            elif s["action"] == "Key":
                what = f'Press "{s["value"]}"'
            else:
                what = "Wait"
            self.tree.insert("", "end", iid=str(i), values=(s["action"], what, s["hold"], s["delay"]))
        if select is not None and 0 <= select < len(self.steps):
            self.tree.selection_set(str(select))

    def load_selected(self, _=None):
        i = self.sel()
        if i is None:
            return
        s = self.steps[i]
        self.act_var.set(s["action"]); self.val_var.set(s["value"])
        self.x_var.set(s["x"]); self.y_var.set(s["y"])
        self.hold_var.set(s["hold"]); self.delay_var.set(s["delay"])

    def add(self):
        s = self.read_editor()
        if s:
            self.steps.append(s)
            self.redraw(len(self.steps) - 1)

    def update_sel(self):
        i, s = self.sel(), self.read_editor()
        if i is not None and s:
            self.steps[i] = s
            self.redraw(i)

    def delete(self):
        i = self.sel()
        if i is not None:
            del self.steps[i]
            self.redraw(min(i, len(self.steps) - 1))

    def duplicate(self):
        i = self.sel()
        if i is not None:
            self.steps.insert(i + 1, dict(self.steps[i]))
            self.redraw(i + 1)

    def move(self, d):
        i = self.sel()
        if i is not None and 0 <= i + d < len(self.steps):
            self.steps[i], self.steps[i + d] = self.steps[i + d], self.steps[i]
            self.redraw(i + d)

    def save(self):
        p = filedialog.asksaveasfilename(defaultextension=".json", filetypes=[("Profile", "*.json")])
        if p:
            with open(p, "w") as f:
                json.dump({"steps": self.steps, "repeat": self.rep_var.get(), "jitter": self.jit_var.get()}, f, indent=2)

    def load(self):
        p = filedialog.askopenfilename(filetypes=[("Profile", "*.json")])
        if not p:
            return
        try:
            with open(p) as f:
                d = json.load(f)
            self.steps = d["steps"]
            self.rep_var.set(d.get("repeat", 0))
            self.jit_var.set(d.get("jitter", 0.0))
        except Exception as ex:
            return messagebox.showerror("Load", f"Couldn't read profile: {ex}")
        self.redraw(0)

    # ---- running
    def toggle(self):
        self.stop() if self.running else self.start()

    def start(self):
        h = self.hwnd()
        if not h or not user32.IsWindow(h):
            return messagebox.showwarning("Start", "Select a valid target window first.")
        if not self.steps:
            return messagebox.showwarning("Start", "Add at least one step.")
        self.running, self.runs = True, 0
        self.toggle_btn.config(text="Stop")
        threading.Thread(target=self.loop, daemon=True, args=(
            h, [dict(s) for s in self.steps], self.rep_var.get(), float(self.jit_var.get()),
            self.focus_var.get(), self.nomove_var.get())).start()

    def stop(self, msg="Stopped"):
        self.running = False
        self.toggle_btn.config(text="Start")
        self.status.config(text=f"{msg} ({self.runs} rounds)")

    def sleep(self, secs):
        end = time.time() + secs
        while self.running and time.time() < end:
            time.sleep(min(0.02, max(0, end - time.time())))

    def loop(self, h, steps, repeat, jitter, focus=False, nomove=False):
        reason = "Stopped"
        while self.running:
            for s in steps:
                if not self.running:
                    break
                if not user32.IsWindow(h):
                    reason = "Target window closed"
                    self.running = False
                    break
                if s["action"] == "Click":
                    if focus:
                        focus_click(h, s["x"], s["y"], s["value"], s["hold"], not nomove)
                    else:
                        do_click(h, s["x"], s["y"], s["value"], s["hold"])
                elif s["action"] == "Key":
                    if focus:
                        focus_key(h, s["value"], s["hold"])
                    else:
                        do_key(h, s["value"], s["hold"])
                self.sleep(max(0.0, s["delay"] + random.uniform(-jitter, jitter)))
            else:
                self.runs += 1
                self.after(0, lambda r=self.runs: self.status.config(text=f"Running - round {r}"))
                if repeat and self.runs >= repeat:
                    reason = "Done"
                    break
                continue
            break
        self.after(0, lambda: self.stop(reason))

    def poll_hotkey(self):
        down = bool(user32.GetAsyncKeyState(HOTKEYS[self.hk_var.get()]) & 0x8000)
        if down and not self._hk_down:
            self.toggle()
        self._hk_down = down
        self.after(50, self.poll_hotkey)

    def on_close(self):
        self.running = False
        self.destroy()


if __name__ == "__main__":
    App().mainloop()
