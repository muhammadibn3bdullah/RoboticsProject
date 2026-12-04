#!/usr/bin/env python3
"""Render a scripted Pathfinder + RoboRoute Sentinel product-demo video.

The routes and search expansion counts come from the repository's actual
JavaScript pathfinding engine. The video is a deterministic scripted
simulation showcase, not a screen recording of Gazebo/PX4 or a live MQTT run.
"""
from __future__ import annotations

import json
import math
import os
import shutil
import subprocess
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
ASSET = ROOT / "assets"
FRAMES = Path("/mnt/data/demo_frames")
DATA_FILE = Path("/tmp/pathfinder-video-data.json")
W, H = 1280, 720
FPS = 12
DURATION = 13.2
TOTAL = int(FPS * DURATION)

BG = (8, 13, 22)
PANEL = (14, 23, 36)
PANEL2 = (17, 28, 43)
LINE = (36, 53, 70)
TEXT = (234, 242, 251)
MUTED = (129, 145, 166)
DIM = (83, 100, 122)
MINT = (101, 230, 194)
CORAL = (255, 116, 135)
BLUE = (142, 215, 255)
AMBER = (255, 190, 104)
PURPLE = (187, 146, 255)

FONT_REG = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
FONT_BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
FONT_MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
FONT_ITALIC = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf"

def font(size: int, weight: str = "reg"):
    p = FONT_BOLD if weight == "bold" else FONT_MONO if weight == "mono" else FONT_ITALIC if weight == "italic" else FONT_REG
    return ImageFont.truetype(p, size)

F = {k: font(s, w) for k, s, w in [
    ("brand", 22, "bold"), ("brand_small", 10, "mono"), ("title", 26, "bold"),
    ("section", 12, "bold"), ("body", 12, "reg"), ("small", 10, "reg"),
    ("tiny", 8, "mono"), ("metric", 22, "bold"), ("hero", 48, "bold"),
    ("hero_sub", 18, "reg"), ("mono", 10, "mono"), ("label", 9, "mono"),
    ("chip", 9, "bold"), ("number", 15, "bold")
]}

with open(DATA_FILE, "r", encoding="utf-8") as f:
    DATA = json.load(f)
BASE_PATH = DATA["base"]["path"]
IOT_PATH = DATA["iot"]["path"]
DRONE_PATH = DATA["drone"]["path"]
WALLS = {tuple(map(int, k.split(","))) for k in DATA["walls"]}
DYNAMIC = {(x, y) for x in range(12, 15) for y in range(14, 17)}

GRID_X, GRID_Y, CELL = 65, 178, 25
GRID_W, GRID_H = 28 * CELL, 18 * CELL

# Precompute the low-contrast atmospheric base once; every frame only adds motion.
yy, xx = np.mgrid[0:H, 0:W]
k = (yy / H)[..., None]
base = np.array([12, 23, 35], dtype=np.float32) * (1-k) + np.array(BG, dtype=np.float32) * k
glow = np.maximum(0, 1 - np.sqrt(((xx-270)/650)**2 + ((yy-80)/420)**2)) * .10
BG_ARRAY = np.clip(base * (1 + glow[..., None]), 0, 255).astype(np.uint8)
BG_BASE = Image.fromarray(BG_ARRAY, "RGB").convert("RGBA")


def clamp(v, lo=0.0, hi=1.0): return max(lo, min(hi, v))
def ease(v):
    v = clamp(v)
    return 1 - (1 - v) ** 3

def mix(a, b, t): return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))

def rounded(draw, box, r, fill, outline=None, width=1):
    draw.rounded_rectangle(box, radius=r, fill=fill, outline=outline, width=width)

def txt(draw, xy, text, fnt, fill=TEXT, anchor=None):
    draw.text(xy, text, font=fnt, fill=fill, anchor=anchor)

def line(draw, pts, fill, width=2):
    if len(pts) >= 2: draw.line(pts, fill=fill, width=width, joint="curve")

def path_points(path):
    return [(GRID_X + (p["x"] + .5) * CELL, GRID_Y + (p["y"] + .5) * CELL) for p in path]

def point_at(path, progress):
    if not path: return (0, 0, 1)
    t = clamp(progress) * (len(path) - 1)
    i = min(len(path) - 2, int(t)) if len(path) > 1 else 0
    u = t - i
    a, b = path[i], path[min(i + 1, len(path) - 1)]
    return (a["x"] + (b["x"] - a["x"]) * u,
            a["y"] + (b["y"] - a["y"]) * u,
            (a.get("z", 1)) + (b.get("z", 1) - a.get("z", 1)) * u)

def crop_path(path, progress):
    if progress <= 0: return []
    if progress >= 1: return path_points(path)
    n = max(1, int(clamp(progress) * (len(path) - 1)))
    pts = path_points(path[:n + 1])
    x, y, _ = point_at(path, progress)
    pts.append((GRID_X + (x + .5) * CELL, GRID_Y + (y + .5) * CELL))
    return pts

def draw_bg(im, t):
    im.alpha_composite(BG_BASE)
    d = ImageDraw.Draw(im, "RGBA")
    off = int((t * 5) % 36)
    for x in range(-36 + off, W, 36): d.line((x, 100, x, H - 42), fill=(88, 141, 158, 12), width=1)
    for y in range(100 - off, H - 40, 36): d.line((0, y, W, y), fill=(88, 141, 158, 10), width=1)

def draw_header(d, scene, scene_label):
    d.line((40, 78, W - 40, 78), fill=LINE, width=1)
    # compact Pathfinder mark
    rounded(d, (42, 25, 72, 55), 8, (13, 37, 43), outline=(57, 132, 122), width=1)
    d.line((49, 40, 57, 32, 65, 40, 57, 48, 49, 40), fill=MINT, width=2)
    txt(d, (86, 28), "PATHFINDER", F["brand"], TEXT)
    txt(d, (88, 55), "ROBOROUTE SENTINEL  /  NAVIGATION LAB", F["brand_small"], MUTED)
    # live / simulated indicator
    rounded(d, (1016, 29, 1236, 58), 14, (19, 35, 47), outline=(43, 78, 88), width=1)
    d.ellipse((1030, 40, 1038, 48), fill=MINT)
    txt(d, (1047, 43), "SIMULATION SHOWCASE", F["tiny"], (181, 205, 213), anchor="lm")
    txt(d, (42, 101), scene_label.upper(), F["label"], MINT)
    # progress rail
    x0, x1, y = 1030, 1235, 107
    d.line((x0, y, x1, y), fill=(42, 58, 73), width=3)
    d.line((x0, y, x0 + (x1 - x0) * clamp(scene / 5), y), fill=MINT, width=3)

def draw_panel(d, box, title, kicker=None):
    rounded(d, box, 14, PANEL, outline=(31, 47, 64), width=1)
    x, y, _, _ = box
    if kicker: txt(d, (x + 18, y + 17), kicker.upper(), F["tiny"], MUTED)
    txt(d, (x + 18, y + (36 if kicker else 18)), title, F["section"], TEXT)

def draw_grid(im, d, path=None, path_progress=1.0, visited=None, hazard=False, robot=None, drone=False, altitude=1, drone_mode=False):
    # Outer workspace
    rounded(d, (38, 132, 856, 650), 15, (10, 19, 30), outline=(34, 54, 72), width=1)
    txt(d, (58, 149), "LOCAL ENVIRONMENT  /  OCCUPANCY + VOXEL MAP", F["tiny"], MUTED)
    rounded(d, (690, 143, 836, 166), 11, (18, 40, 48), outline=(44, 91, 91), width=1)
    txt(d, (763, 155), "28 × 18 CELLS", F["tiny"], MINT, anchor="mm")
    # grid background and cells
    x0, y0 = GRID_X, GRID_Y
    d.rectangle((x0, y0, x0 + GRID_W, y0 + GRID_H), fill=(8, 17, 28), outline=(47, 68, 88), width=1)
    visited_set = set()
    if visited:
        upto = max(0, min(len(DATA["base"]["visited"]), int(visited)))
        source = DATA["iot"]["visited"] if hazard else DATA["base"]["visited"]
        for p in source[:upto]: visited_set.add((p["x"], p["y"]))
    for y in range(18):
        for x in range(28):
            x1, y1 = x0 + x * CELL, y0 + y * CELL
            if (x, y) in WALLS:
                fill = (57, 75, 92)
                d.rectangle((x1 + 2, y1 + 2, x1 + CELL - 2, y1 + CELL - 2), fill=fill, outline=(87, 111, 130), width=1)
                d.line((x1 + 4, y1 + 5, x1 + CELL - 4, y1 + 5), fill=(110, 135, 154), width=1)
            else:
                fill = (12, 25, 38) if (x + y) % 2 == 0 else (11, 22, 34)
                if (x, y) in visited_set: fill = (17, 49, 60)
                d.rectangle((x1, y1, x1 + CELL, y1 + CELL), fill=fill)
            d.rectangle((x1, y1, x1 + CELL, y1 + CELL), outline=(37, 55, 72), width=1)
    # obstacle labels / pallets
    for x, y in [(8, 6), (8, 7), (9, 6), (18, 4), (18, 5), (19, 5)]:
        cx, cy = x0 + (x + .5) * CELL, y0 + (y + .5) * CELL
        d.rounded_rectangle((cx - 7, cy - 7, cx + 7, cy + 7), radius=3, fill=(102, 119, 135), outline=(153, 169, 183), width=1)
    # Drone voxel extrusion is a subtle height bar on known walls.
    if drone_mode:
        for (x, y) in WALLS:
            if x in (8, 13, 18, 19):
                cx, cy = x0 + (x + .5) * CELL, y0 + (y + .5) * CELL
                d.rectangle((cx - 5, cy - 8, cx + 5, cy + 8), fill=(80, 107, 132), outline=(132, 169, 192), width=1)
        # vertical risk obstacle and altitude clearance cue
        hx, hy = x0 + (13 + .5) * CELL, y0 + (9 + .5) * CELL
        d.rounded_rectangle((hx - 10, hy - 10, hx + 10, hy + 10), radius=3, fill=(94, 53, 71), outline=CORAL, width=2)
        txt(d, (hx + 18, hy - 8), "H:4", F["tiny"], CORAL)
    # IoT hazard zone, dynamic restriction at crossing
    if hazard:
        hx, hy = x0 + (13 + .5) * CELL, y0 + (15 + .5) * CELL
        # soft danger field
        ov = Image.new("RGBA", (W, H), (0, 0, 0, 0)); od = ImageDraw.Draw(ov)
        od.ellipse((hx - 62, hy - 49, hx + 62, hy + 49), fill=(255, 76, 101, 35), outline=(255, 116, 135, 210), width=2)
        im.alpha_composite(ov)
        d = ImageDraw.Draw(im, "RGBA")
        for x, y in DYNAMIC:
            xx, yy = x0 + x * CELL, y0 + y * CELL
            d.rectangle((xx + 2, yy + 2, xx + CELL - 2, yy + CELL - 2), fill=(122, 43, 61), outline=(255, 116, 135), width=1)
        # scanning arcs and sensor dot
        for rr, aa in [(13, 170), (23, 100), (34, 55)]:
            d.ellipse((hx - rr, hy - rr, hx + rr, hy + rr), outline=(255, 135, 151, aa), width=2)
        d.ellipse((hx - 5, hy - 5, hx + 5, hy + 5), fill=CORAL)
        rounded(d, (hx - 55, hy - 86, hx + 59, hy - 61), 8, (50, 22, 32), outline=(174, 69, 89), width=1)
        txt(d, (hx + 2, hy - 73), "IOT / BLOCKED", F["tiny"], (255, 177, 189), anchor="mm")
    # path and path glow
    if path:
        pts = crop_path(path, path_progress)
        if len(pts) > 1:
            line(d, pts, (37, 129, 122, 70), 12)
            line(d, pts, MINT if not drone else BLUE, 4)
            for p in pts[::max(1, len(pts)//8)]: d.ellipse((p[0]-2, p[1]-2, p[0]+2, p[1]+2), fill=(225, 255, 250))
    # start and goal
    sx, sy = x0 + 2.5 * CELL, y0 + 9.5 * CELL
    gx, gy = x0 + 25.5 * CELL, y0 + 9.5 * CELL
    d.ellipse((sx - 10, sy - 10, sx + 10, sy + 10), fill=(23, 79, 68), outline=MINT, width=2)
    d.ellipse((sx - 3, sy - 3, sx + 3, sy + 3), fill=(215, 255, 242))
    d.ellipse((gx - 10, gy - 10, gx + 10, gy + 10), fill=(77, 36, 49), outline=CORAL, width=2)
    d.ellipse((gx - 3, gy - 3, gx + 3, gy + 3), fill=(255, 223, 228))
    txt(d, (sx, sy + 22), "START", F["tiny"], MINT, anchor="mm")
    txt(d, (gx, gy + 22), "GOAL", F["tiny"], CORAL, anchor="mm")
    # animated vehicle marker
    if robot and path:
        px, py, z = point_at(path, robot)
        cx, cy = x0 + (px + .5) * CELL, y0 + (py + .5) * CELL
        if drone:
            # quadrotor top-view symbol
            d.line((cx - 11, cy - 8, cx + 11, cy + 8), fill=BLUE, width=3)
            d.line((cx - 11, cy + 8, cx + 11, cy - 8), fill=BLUE, width=3)
            for dx, dy in [(-11,-8),(11,-8),(-11,8),(11,8)]:
                d.ellipse((cx+dx-4, cy+dy-4, cx+dx+4, cy+dy+4), fill=(14, 48, 70), outline=BLUE, width=2)
            d.ellipse((cx-4,cy-4,cx+4,cy+4), fill=(242,251,255))
            rounded(d, (cx + 16, cy - 22, cx + 65, cy - 1), 7, (13, 37, 55), outline=(53, 129, 177), width=1)
            txt(d, (cx + 40, cy - 11), f"Z {z:.1f}", F["tiny"], BLUE, anchor="mm")
        else:
            # differential-drive rover icon
            d.rounded_rectangle((cx - 12, cy - 9, cx + 12, cy + 9), radius=4, fill=(216, 247, 244), outline=MINT, width=2)
            d.rectangle((cx - 15, cy - 8, cx - 11, cy - 3), fill=(83, 108, 127))
            d.rectangle((cx - 15, cy + 3, cx - 11, cy + 8), fill=(83, 108, 127))
            d.rectangle((cx + 11, cy - 8, cx + 15, cy - 3), fill=(83, 108, 127))
            d.rectangle((cx + 11, cy + 3, cx + 15, cy + 8), fill=(83, 108, 127))
            d.ellipse((cx - 3, cy - 3, cx + 3, cy + 3), fill=(23, 81, 78))
    # footer legend
    y = 632
    legend = [(MINT, "START / SAFE"), (CORAL, "GOAL / BLOCKED"), ((105, 125, 145), "STATIC OBSTACLE"), (BLUE, "PLANNED ROUTE")]
    x = 64
    for col, label in legend:
        d.ellipse((x, y, x+7, y+7), fill=col)
        txt(d, (x+13, y+4), label, F["tiny"], MUTED, anchor="lm")
        x += 170

def draw_side(im, d, mode, progress, alert=False, drone=False, final=False):
    x0, y0, x1 = 878, 132, 1242
    rounded(d, (x0, y0, x1, 650), 15, (12, 21, 33), outline=(34, 54, 72), width=1)
    if final:
        txt(d, (900, 158), "ONE PLANNER. TWO VEHICLES.", F["tiny"], MINT)
        txt(d, (900, 189), "A shared navigation core", F["section"], TEXT)
        # vehicle types
        for yy, label, sub, col in [(232, "GROUND ROBOT", "2D differential-drive route", MINT), (316, "QUADROTOR DRONE", "3D voxel + altitude-aware route", BLUE)]:
            rounded(d, (898, yy, 1220, yy+66), 10, (18, 32, 46), outline=(44, 67, 84), width=1)
            d.ellipse((915, yy+17, 946, yy+48), outline=col, width=2)
            d.line((923, yy+32, 939, yy+32), fill=col, width=2)
            txt(d, (958, yy+24), label, F["chip"], TEXT)
            txt(d, (958, yy+43), sub, F["tiny"], MUTED)
        txt(d, (900, 415), "INTEGRATION LAYERS", F["tiny"], MUTED)
        for i,(lab, sub) in enumerate([("ROS 2 / NAV2", "Ground navigation adapter"),("PX4 SITL", "Drone mission bridge"),("MQTT GATEWAY", "Dynamic environment risk")]):
            yy=440+i*54
            d.ellipse((902, yy+5, 911, yy+14), fill=[MINT, BLUE, AMBER][i])
            txt(d, (922, yy+8), lab, F["chip"], TEXT, anchor="lm")
            txt(d, (922, yy+27), sub, F["tiny"], MUTED, anchor="lm")
        rounded(d, (900, 611, 1218, 635), 9, (19, 47, 48), outline=(43, 101, 91), width=1)
        txt(d, (1059, 623), "PLAN  ·  DETECT  ·  REPLAN  ·  EXECUTE", F["tiny"], MINT, anchor="mm")
        return
    if mode == "baseline":
        txt(d, (900, 158), "MISSION CONFIGURATION", F["tiny"], MUTED)
        txt(d, (900, 189), "Ground robot", F["section"], TEXT)
        txt(d, (900, 218), "A*  /  8-connected", F["mono"], MINT)
        d.line((900, 240, 1220, 240), fill=LINE, width=1)
        txt(d, (900, 263), "SEARCH PROGRESS", F["tiny"], MUTED)
        # closed/open visualization bars
        for i, (lab, val, col) in enumerate([("OPEN", int(42 + 30*progress), BLUE), ("CLOSED", int(670*progress), MINT)]):
            yy=287+i*51
            txt(d, (900, yy), lab, F["tiny"], MUTED)
            txt(d, (1218, yy), str(val), F["number"], col, anchor="ra")
            rounded(d, (900, yy+14, 1220, yy+21), 4, (27, 42, 57))
            rounded(d, (900, yy+14, 900+320*(progress if i==0 else clamp(progress*1.03)), yy+21), 4, col)
        d.line((900, 399, 1220, 399), fill=LINE, width=1)
        txt(d, (900, 420), "PLANNED ROUTE", F["tiny"], MUTED)
        txt(d, (900, 451), f"{len(BASE_PATH)} waypoints", F["metric"], TEXT)
        txt(d, (900, 480), "Known obstacles avoided", F["small"], MUTED)
        rounded(d, (900, 526, 1220, 568), 9, (16, 43, 39), outline=(36, 94, 81), width=1)
        txt(d, (916, 547), "ROUTE FOUND", F["chip"], MINT, anchor="lm")
        txt(d, (1200, 547), "A*", F["mono"], MINT, anchor="rm")
        txt(d, (900, 612), "STATIC MAP  ·  LOCAL PLANNING", F["tiny"], DIM)
    elif mode == "iot":
        txt(d, (900, 158), "ROBOROUTE SENTINEL", F["tiny"], MUTED)
        txt(d, (900, 189), "Environmental alert", F["section"], TEXT)
        rounded(d, (900, 214, 1220, 268), 9, (52, 25, 36), outline=(150, 64, 84), width=1)
        d.ellipse((916, 232, 931, 247), outline=CORAL, width=2)
        txt(d, (944, 233), "NODE A  /  PRESENCE", F["chip"], (255, 188, 199))
        txt(d, (944, 251), "Obstacle detected near route", F["tiny"], MUTED)
        txt(d, (900, 296), "GATEWAY DECISION", F["tiny"], MUTED)
        rounded(d, (900, 318, 1220, 376), 9, (58, 30, 40), outline=(173, 72, 89), width=1)
        txt(d, (916, 342), "BLOCKED ZONE", F["chip"], CORAL)
        txt(d, (916, 360), "risk map seq  ·  018", F["tiny"], (205, 159, 169))
        d.line((900, 401, 1220, 401), fill=LINE, width=1)
        txt(d, (900, 422), "PATHFINDER RESPONSE", F["tiny"], MUTED)
        txt(d, (900, 455), "Re-planning", F["metric"], TEXT)
        txt(d, (900, 482), "Old route invalidated", F["small"], CORAL)
        rounded(d, (900, 526, 1220, 568), 9, (18, 43, 55), outline=(48, 115, 144), width=1)
        txt(d, (916, 547), "NEW SAFE ROUTE", F["chip"], BLUE, anchor="lm")
        txt(d, (1200, 547), "A*  ↻", F["mono"], BLUE, anchor="rm")
        txt(d, (900, 612), "MQTT DATA  →  GATEWAY  →  RISK MAP", F["tiny"], DIM)
    elif mode == "execute":
        txt(d, (900, 158), "EXECUTION MONITOR", F["tiny"], MUTED)
        txt(d, (900, 189), "Ground robot", F["section"], TEXT)
        txt(d, (900, 222), "PID PATH FOLLOWER", F["mono"], MINT)
        d.line((900, 244, 1220, 244), fill=LINE, width=1)
        txt(d, (900, 270), "MISSION PROGRESS", F["tiny"], MUTED)
        txt(d, (1218, 296), f"{int(progress*100)}%", F["metric"], MINT, anchor="ra")
        rounded(d, (900, 320, 1220, 330), 5, (27, 43, 57))
        rounded(d, (900, 320, 900+320*progress, 330), 5, MINT)
        for i,(lab,val) in enumerate([("SPEED", "0.36 cells/s"),("HEADING", "TRACKING"),("SAFETY", "CLEAR")]):
            yy=374+i*52
            txt(d, (900, yy), lab, F["tiny"], MUTED)
            txt(d, (1218, yy), val, F["small"], [TEXT, BLUE, MINT][i], anchor="ra")
        rounded(d, (900, 548, 1220, 587), 9, (16, 43, 39), outline=(36, 94, 81), width=1)
        txt(d, (916, 567), "FOLLOWING REPLANNED ROUTE", F["tiny"], MINT, anchor="lm")
    elif mode == "drone":
        txt(d, (900, 158), "3D FLIGHT CONFIGURATION", F["tiny"], MUTED)
        txt(d, (900, 189), "Quadrotor drone", F["section"], TEXT)
        txt(d, (900, 218), "A*  /  3D VOXEL SEARCH", F["mono"], BLUE)
        d.line((900, 240, 1220, 240), fill=LINE, width=1)
        txt(d, (900, 263), "ALTITUDE PROFILE", F["tiny"], MUTED)
        # profile chart
        x0,y0,x1,y1=904, 290, 1218, 390
        for i in range(4):
            yy=y0+i*30
            d.line((x0,yy,x1,yy),fill=(35,53,69),width=1)
        prof=[]
        for i,p in enumerate(DRONE_PATH):
            xx=x0+i/(len(DRONE_PATH)-1)*(x1-x0)
            yy=y1-(p.get("z",1)-1)/5*(y1-y0)
            prof.append((xx,yy))
        line(d, prof, (45,100,140), 8); line(d, prof, BLUE, 3)
        rounded(d,(900,417,1220,466),9,(18,38,55),outline=(42,91,120),width=1)
        txt(d,(916,435),"FLIGHT CEILING",F["tiny"],MUTED)
        txt(d,(1202,445),"6 LEVELS",F["chip"],BLUE,anchor="rm")
        txt(d,(900,493),"WIND  ·  ENERGY  ·  RISK",F["tiny"],MUTED)
        for i,(lab,val) in enumerate([("ENERGY", "ESTIMATED"),("WIND", "MODELLED"),("CLEARANCE", "CHECKED")]):
            yy=522+i*32
            txt(d,(900,yy),lab,F["tiny"],MUTED)
            txt(d,(1218,yy),val,F["tiny"],BLUE,anchor="ra")
        txt(d,(900, 620),"SIMULATED MULTIROTOR MODEL",F["tiny"],DIM)


def draw_frame(t):
    im = Image.new("RGBA", (W, H), BG + (255,))
    draw_bg(im, t)
    d = ImageDraw.Draw(im, "RGBA")
    # Scene timing
    # 0-1.5 brand, 1.5-4.2 baseline plan, 4.2-6.8 IoT alert/replan,
    # 6.8-8.8 execution, 8.8-11.2 drone, 11.2-13.2 final architecture.
    if t < 1.5:
        scene=0; label="SMART NAVIGATION / SAFER ENVIRONMENTS"
        draw_header(d, scene, label)
        # hero title floats above a dim map
        rounded(d,(78,190,1202,586),20,(11,21,33,235),outline=(40,66,84),width=1)
        txt(d,(640,284),"PATHFINDER",F["hero"],TEXT,anchor="mm")
        txt(d,(640,345),"+  ROBOROUTE SENTINEL",F["title"],MINT,anchor="mm")
        txt(d,(640,403),"Dynamic risk-aware navigation for ground robots and drones",F["hero_sub"],MUTED,anchor="mm")
        # bottom rail with key concepts
        for i,(title,sub) in enumerate([("PLAN", "A* / 3D VOXELS"),("DETECT", "IOT SENSOR NODES"),("REPLAN", "DYNAMIC RISK MAP"),("EXECUTE", "PID / MPC-LITE")]):
            x=170+i*315
            rounded(d,(x-112,478,x+112,543),10,(17,34,47),outline=(42,67,84),width=1)
            txt(d,(x,501),title,F["chip"],[MINT,BLUE,CORAL,AMBER][i],anchor="mm")
            txt(d,(x,523),sub,F["tiny"],MUTED,anchor="mm")
        txt(d,(640,625),"A LOCAL SIMULATION WORKBENCH  ·  TWO VEHICLE MODELS",F["tiny"],DIM,anchor="mm")
        return im.convert("RGB")

    if t < 4.2:
        scene=1; label="GROUND ROBOT  /  GLOBAL ROUTE PLANNING"
        local=(t-1.5)/2.7
        p=ease(clamp(local*1.25))
        draw_header(d,scene,label)
        draw_grid(im,d,BASE_PATH,p,visited=int(173*p),robot=clamp((local-.5)*1.9))
        draw_side(im,d,"baseline",p)
        txt(d,(47,690),"A* SEARCH  →  OPEN / CLOSED SETS  →  COLLISION-FREE PATH",F["tiny"],MUTED)
        return im.convert("RGB")

    if t < 6.8:
        scene=2; label="IOT EVENT  /  DYNAMIC ENVIRONMENT UPDATE"
        local=(t-4.2)/2.6
        p=ease(clamp((local-.33)/.60))
        draw_header(d,scene,label)
        draw_grid(im,d,IOT_PATH,p,visited=int(208*p),hazard=True,robot=None)
        draw_side(im,d,"iot",p)
        txt(d,(47,690),"ESP32 NODES  →  MQTT  →  GATEWAY DECISION  →  PATHFINDER RE-PLAN",F["tiny"],MUTED)
        # event card / pulse
        if local < .42:
            pulse=.5+.5*math.sin(t*8)
            rounded(d,(500,145,826,174),8,(47,26,35),outline=(155,73,91),width=1)
            txt(d,(663,159),"NEW HAZARD DETECTED",F["tiny"],(255,188,199),anchor="mm")
        return im.convert("RGB")

    if t < 8.8:
        scene=3; label="GROUND ROBOT  /  TRAJECTORY FOLLOWING"
        local=(t-6.8)/2.0
        p=ease(local)
        draw_header(d,scene,label)
        draw_grid(im,d,IOT_PATH,1.0,visited=208,hazard=True,robot=p)
        draw_side(im,d,"execute",p)
        txt(d,(47,690),"LOCAL SAFETY MONITOR  ·  FEEDBACK CONTROL  ·  REPLANNED ROUTE",F["tiny"],MUTED)
        return im.convert("RGB")

    if t < 11.2:
        scene=4; label="QUADROTOR DRONE  /  3D VOXEL NAVIGATION"
        local=(t-8.8)/2.4
        p=ease(local)
        draw_header(d,scene,label)
        draw_grid(im,d,DRONE_PATH,p,visited=0,robot=p,drone=True,drone_mode=True)
        draw_side(im,d,"drone",p)
        txt(d,(47,690),"ALTITUDE-AWARE A*  ·  WIND / ENERGY / RISK COSTS  ·  SAFE CLEARANCE",F["tiny"],MUTED)
        return im.convert("RGB")

    scene=5; label="ONE NAVIGATION CORE  /  MODULAR ROBOTICS ECOSYSTEM"
    draw_header(d,scene,label)
    draw_grid(im,d,IOT_PATH,1,visited=208,hazard=True,robot=.85)
    draw_side(im,d,"final",1,final=True)
    txt(d,(47,690),"PATHFINDER + ROBOroute SENTINEL  ·  EDUCATIONAL SIMULATION + INTEGRATION ADAPTERS",F["tiny"],MUTED)
    return im.convert("RGB")


def main():
    FRAMES.mkdir(parents=True, exist_ok=True)
    for f in FRAMES.glob("frame-*.png"): f.unlink()
    for i in range(TOTAL):
        t=i/FPS
        frame=draw_frame(t)
        frame.save(FRAMES / f"frame-{i:04d}.png", compress_level=1)
        if i in (0, 40, 120, 165, 215, TOTAL-1):
            frame.save(f"/mnt/data/pathfinder_demo_frame_{i:03d}.png")
    mp4=ASSET/"pathfinder-roboroute-demo.mp4"
    subprocess.run(["ffmpeg","-y","-framerate",str(FPS),"-i",str(FRAMES/"frame-%04d.png"),"-vf","scale=960:-1:flags=lanczos","-c:v","libx264","-preset","slow","-crf","30","-pix_fmt","yuv420p","-movflags","+faststart",str(mp4)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    # Lightweight looping preview for README; clicking it opens the full MP4.
    gif=ASSET/"pathfinder-roboroute-hero.gif"
    subprocess.run(["ffmpeg","-y","-i",str(mp4),"-vf","fps=4,scale=360:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=16[p];[s1][p]paletteuse=dither=none","-loop","0",str(gif)],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    # Poster frame.
    shutil.copyfile(f"/mnt/data/pathfinder_demo_frame_{TOTAL-1:03d}.png", ASSET/"pathfinder-roboroute-poster.png")
    print(f"MP4: {mp4} ({mp4.stat().st_size:,} bytes)")
    print(f"GIF: {gif} ({gif.stat().st_size:,} bytes)")

if __name__ == "__main__": main()
