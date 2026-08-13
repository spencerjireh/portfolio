"""
Build reference/reference.blend -- image planes placed for sculpting.

    node scripts/scaffold/fetch_reference.mjs
    blender -b --factory-startup -P scripts/scaffold/make_reference_blend.py
    blender -b --factory-startup -P scripts/scaffold/make_reference_blend.py -- --scan reference/scan.glb

How to use it, and why it is a separate file:

    In rose.blend:  File > Append > reference/reference.blend > Collection > REF

    Images are deliberately NOT packed. The .blend stores paths, not pixels, so
    appending REF into rose.blend costs a few KB rather than 10 MB -- which is
    what keeps the committed rose.blend small and its binary diffs readable.
    The cost is that a fresh clone shows empty placeholders until someone runs
    the fetcher; that is the right trade for a file in git.

    Everything in REF is hide_select, so it cannot be grabbed, moved or joined
    into the sculpt by accident. The bake ignores every object not named `Rose`
    regardless, and Rose Tools > Validate warns if stray MESH objects appear.

The planes are sized against a unit bloom: docs/rose-spec.md says the bake
normalizes the radius to 1.0, so a plane 2.6 units tall stands a comfortable
amount taller than the flower you are matching to it.

What each view is for:

    TOP     the furled heart. A hybrid tea's centre is a SPIRAL of overlapping
            edges seen end-on, not blades radiating from a point. Getting this
            wrong is what makes a bloom print as a starburst.
    FRONT   whorl heights and how far the guard petals reflex.
    SIDE    the three-quarter attitude the piece is actually seen at, and the
            calyx below the bloom.
"""

import glob
import math
import os
import sys

import bpy

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
IMAGES = os.path.join(REPO, "reference", "images")
OUT = os.path.join(REPO, "reference", "reference.blend")

PLANE_HEIGHT = 2.6
BEHIND = 1.6

# (name, image glob, location, rotation) -- rotations put each plane in its own
# axis plane, facing the viewport axis it is named for.
VIEWS = [
    ("REF_TOP", "chromo-04*", (0.0, 0.0, -BEHIND), (0.0, 0.0, 0.0)),
    ("REF_FRONT", "chromo-03*", (0.0, BEHIND, 0.0), (math.pi / 2, 0.0, 0.0)),
    ("REF_SIDE", "chromo-01*", (BEHIND, 0.0, 0.0), (math.pi / 2, 0.0, math.pi / 2)),
    ("REF_PLATE", "plate-01*", (-BEHIND, 0.0, 0.0), (math.pi / 2, 0.0, -math.pi / 2)),
]


def parse_args():
    argv = sys.argv
    args = argv[argv.index("--") + 1 :] if "--" in argv else []
    scan = None
    for i, a in enumerate(args):
        if a == "--scan" and i + 1 < len(args):
            scan = args[i + 1]
    return scan


def first(pattern):
    hits = sorted(glob.glob(os.path.join(IMAGES, pattern)))
    return hits[0] if hits else None


def add_reference_plane(name, path, location, rotation, collection):
    image = bpy.data.images.load(path, check_existing=True)
    # Never pack. See the module docstring -- this is what keeps rose.blend small
    # when the REF collection is appended into it.
    image.use_fake_user = False

    empty = bpy.data.objects.new(name, None)
    empty.empty_display_type = "IMAGE"
    empty.data = image
    empty.empty_display_size = PLANE_HEIGHT
    empty.location = location
    empty.rotation_euler = rotation
    # Behind the sculpt and semi-transparent, so it reads as reference rather
    # than competing with the mesh.
    empty.use_empty_image_alpha = True
    empty.color[3] = 0.55
    empty.empty_image_depth = "BACK"
    empty.hide_select = True
    collection.objects.link(empty)
    return empty


def import_scan(path, collection):
    """
    Optional 3D reference, e.g. a CC0 photogrammetry bloom.

    Reference ONLY. A scan is one welded shell with no petal islands, so it can
    never satisfy rose-spec.md rule 6 -- do not try to sculpt on top of it or
    ship any part of it. It is here to be measured against.
    """
    before = set(bpy.data.objects)
    ext = os.path.splitext(path)[1].lower()
    if ext in (".glb", ".gltf"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".obj":
        bpy.ops.wm.obj_import(filepath=path)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path)
    else:
        raise SystemExit(f"\n  unsupported scan format '{ext}' (want .glb/.gltf/.obj/.fbx)\n")

    imported = [o for o in bpy.data.objects if o not in before]
    for obj in imported:
        obj.name = f"REF_SCAN_{obj.name}"
        obj.hide_select = True
        if obj.type == "MESH" and len(obj.data.polygons) > 60_000:
            # Viewport comfort only; nothing downstream reads this geometry.
            mod = obj.modifiers.new("RefDecimate", "DECIMATE")
            mod.ratio = min(1.0, 60_000 / len(obj.data.polygons))
        for coll in list(obj.users_collection):
            coll.objects.unlink(obj)
        collection.objects.link(obj)
    return imported


def main():
    scan = parse_args()
    bpy.ops.wm.read_factory_settings(use_empty=True)

    collection = bpy.data.collections.new("REF")
    bpy.context.scene.collection.children.link(collection)

    if not os.path.isdir(IMAGES):
        raise SystemExit(
            "\n  reference/images/ does not exist. Fetch it first:\n\n"
            "      node scripts/scaffold/fetch_reference.mjs\n"
        )

    placed = 0
    for name, pattern, location, rotation in VIEWS:
        path = first(pattern)
        if path is None:
            print(f"  skipped   {name}: no image matching {pattern}")
            continue
        add_reference_plane(name, path, location, rotation, collection)
        print(f"  placed    {name:12s} {os.path.basename(path)}")
        placed += 1

    if scan:
        if not os.path.exists(scan):
            raise SystemExit(f"\n  scan not found: {scan}\n")
        imported = import_scan(os.path.abspath(scan), collection)
        print(f"  imported  {len(imported)} object(s) from {os.path.basename(scan)}")

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=OUT)
    print(f"\n  wrote     {OUT}  ({placed} planes)")
    print("  Append the REF collection into rose.blend to sculpt against it:")
    print("      File > Append > reference/reference.blend > Collection > REF")


if __name__ == "__main__":
    main()
