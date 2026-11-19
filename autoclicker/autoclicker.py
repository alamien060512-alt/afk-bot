"""
Window Auto Clicker for Windows
--------------------------------
Pick a target window, pick where inside it to click, press Start (or F6).
Clicks are posted straight to that window's message queue, so the window can
be behind other apps or minimised-to-background and you can keep using your
computer. No third-party packages needed - just Python 3.8+ on Windows.
"""
import ctypes
import random
import sys
import threading
import time
import tkinter as tk
from ctypes import wintypes
from tkinter import messagebox, ttk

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

WM_MOUSEMOVE = 0x0200
WM_LBUTTONDOWN, WM_LBUTTONUP = 0x0201, 0x0202
WM_RBUTTONDOWN, WM_RBUTTONUP = 0x0204, 0x0205
WM_MBUTTONDOWN, WM_MBUTTONUP = 0x0207, 0x0208
MK_LBUTTON, MK_RBUTTON, MK_MBUTTON = 0x1, 0x2, 0x10

BUTTONS = {
    "Left": (WM_LBUTTONDOWN, WM_LBUTTONUP, MK_LBUTTON),
    "Right": (WM_RBUTTONDOWN, WM_RBUTTONUP, MK_RBUTTON),
    "Middle": (WM_MBUTTONDOWN, WM_MBUTTONUP, MK_MBUTTON),
}
HOTKEYS = {"F6": 0x75, "F7": 0x76, "F8": 0x77, "F9": 0x78, "F10": 0x79}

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


def make_lparam(x, y):
    return ((y & 0xFFFF) << 16) | (x & 0xFFFF)


def post_click(hwnd, x, y, button):
    """Post a click at client coords (x, y) of top-level window hwnd."""
    # Find the deepest child control under the point so apps with child
    # windows (browsers, editors, games with render panes) receive it.
    target = hwnd
    cx, cy = x, y
    pt = wintypes.POINT(x, y)
    for _ in range(8):
        child = user32.ChildWindowFromPointEx(target, pt, 0x0001 | 0x0004)  # skip invisible/transparent
        if not child or child == target:
            break
        user32.MapWindowPoints(target, child, ctypes.byref(pt), 1)
        target = child
    cx, cy = pt.x, pt.y

    down, up, mk = BUTTONS[button]
    lp = make_lparam(cx, cy)
    user32.PostMessageW(target, WM_MOUSEMOVE, 0, lp)
    user32.PostMessageW(target, down, mk, lp)
    user32.PostMessageW(target, up, 0, lp)


class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("Window Auto Clicker")
        self.resizable(False, False)
        self.windows = []
        self.running = False
        self.thread = None
        self.clicks = 0
        self._hk_down = False

        pad = {"padx": 8, "pady": 4}
        f = ttk.Frame(self, padding=10)
        f.grid()

        ttk.Label(f, text="Target window").grid(row=0, column=0, sticky="w", **pad)
        self.win_var = tk.StringVar()
        self.win_box = ttk.Combobox(f, textvariable=self.win_var, width=48, state="readonly")
        self.win_box.grid(row=0, column=1, columnspan=2, **pad)
        ttk.Button(f, text="Refresh", command=self.refresh).grid(row=0, column=3, **pad)

        ttk.Label(f, text="Click position (x, y in window)").grid(row=1, column=0, sticky="w", **pad)
        self.x_var, self.y_var = tk.IntVar(value=100), tk.IntVar(value=100)
        pos = ttk.Frame(f)
        pos.grid(row=1, column=1, sticky="w", **pad)
        ttk.Spinbox(pos, from_=0, to=10000, textvariable=self.x_var, width=6).pack(side="left")
        ttk.Spinbox(pos, from_=0, to=10000, textvariable=self.y_var, width=6).pack(side="left", padx=4)
        ttk.Button(f, text="Pick with mouse (3s)", command=self.pick).grid(row=1, column=2, columnspan=2, sticky="w", **pad)

        ttk.Label(f, text="Interval (seconds)").grid(row=2, column=0, sticky="w", **pad)
        self.int_var = tk.DoubleVar(value=1.0)
        ttk.Spinbox(f, from_=0.01, to=3600, increment=0.1, textvariable=self.int_var, width=8).grid(row=2, column=1, sticky="w", **pad)

        ttk.Label(f, text="Random +/- (seconds)").grid(row=3, column=0, sticky="w", **pad)
        self.jit_var = tk.DoubleVar(value=0.0)
        ttk.Spinbox(f, from_=0, to=60, increment=0.1, textvariable=self.jit_var, width=8).grid(row=3, column=1, sticky="w", **pad)

        ttk.Label(f, text="Mouse button").grid(row=4, column=0, sticky="w", **pad)
        self.btn_var = tk.StringVar(value="Left")
        ttk.Combobox(f, textvariable=self.btn_var, values=list(BUTTONS), width=8, state="readonly").grid(row=4, column=1, sticky="w", **pad)

        ttk.Label(f, text="Stop after N clicks (0 = never)").grid(row=5, column=0, sticky="w", **pad)
        self.max_var = tk.IntVar(value=0)
        ttk.Spinbox(f, from_=0, to=10_000_000, textvariable=self.max_var, width=8).grid(row=5, column=1, sticky="w", **pad)

        ttk.Label(f, text="Start/Stop hotkey").grid(row=6, column=0, sticky="w", **pad)
        self.hk_var = tk.StringVar(value="F6")
        ttk.Combobox(f, textvariable=self.hk_var, values=list(HOTKEYS), width=8, state="readonly").grid(row=6, column=1, sticky="w", **pad)

        self.toggle_btn = ttk.Button(f, text="Start", command=self.toggle)
        self.toggle_btn.grid(row=7, column=0, columnspan=2, sticky="we", **pad)
        self.status = ttk.Label(f, text="Idle")
        self.status.grid(row=7, column=2, columnspan=2, sticky="w", **pad)

        self.refresh()
        self.after(50, self.poll_hotkey)
        self.protocol("WM_DELETE_WINDOW", self.on_close)

    # ---- helpers
    def refresh(self):
        me = self.winfo_id()
        self.windows = [(h, t) for h, t in list_windows() if h != user32.GetParent(me) and t != self.title()]
        self.win_box["values"] = [t for _, t in self.windows]
        if self.windows and not self.win_var.get():
            self.win_box.current(0)

    def selected_hwnd(self):
        idx = self.win_box.current()
        if idx < 0 or idx >= len(self.windows):
            return None
        return self.windows[idx][0]

    def pick(self):
        hwnd = self.selected_hwnd()
        if not hwnd:
            return messagebox.showwarning("Pick", "Select a target window first.")
        self.status.config(text="Move mouse over the spot in target window...")
        self._countdown(hwnd, 3)

    def _countdown(self, hwnd, n):
        if n:
            self.status.config(text=f"Hover over target spot... {n}")
            return self.after(1000, self._countdown, hwnd, n - 1)
        pt = wintypes.POINT()
        user32.GetCursorPos(ctypes.byref(pt))
        rect = wintypes.RECT()
        user32.GetClientRect(hwnd, ctypes.byref(rect))
        user32.ScreenToClient(hwnd, ctypes.byref(pt))
        if 0 <= pt.x <= rect.right and 0 <= pt.y <= rect.bottom:
            self.x_var.set(pt.x)
            self.y_var.set(pt.y)
            self.status.config(text=f"Picked ({pt.x}, {pt.y})")
        else:
            self.status.config(text="Mouse wasn't over the target window")

    # ---- run control
    def toggle(self):
        if self.running:
            self.stop()
        else:
            self.start()

    def start(self):
        hwnd = self.selected_hwnd()
        if not hwnd or not user32.IsWindow(hwnd):
            return messagebox.showwarning("Start", "Select a valid target window first.")
        try:
            x, y = self.x_var.get(), self.y_var.get()
            interval, jitter = float(self.int_var.get()), float(self.jit_var.get())
            limit = self.max_var.get()
        except tk.TclError:
            return messagebox.showwarning("Start", "Check your numeric settings.")
        self.running = True
        self.clicks = 0
        self.toggle_btn.config(text="Stop")
        self.thread = threading.Thread(
            target=self.loop, args=(hwnd, x, y, interval, jitter, self.btn_var.get(), limit), daemon=True)
        self.thread.start()

    def stop(self, msg="Stopped"):
        self.running = False
        self.toggle_btn.config(text="Start")
        self.status.config(text=f"{msg} ({self.clicks} clicks)")

    def loop(self, hwnd, x, y, interval, jitter, button, limit):
        reason = "Stopped"
        while self.running:
            if not user32.IsWindow(hwnd):
                reason = "Target window closed"
                break
            post_click(hwnd, x, y, button)
            self.clicks += 1
            self.after(0, lambda c=self.clicks: self.status.config(text=f"Running - {c} clicks"))
            if limit and self.clicks >= limit:
                reason = "Done"
                break
            wait = max(0.005, interval + random.uniform(-jitter, jitter))
            end = time.time() + wait
            while self.running and time.time() < end:
                time.sleep(min(0.05, max(0, end - time.time())))
        if self.running:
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
