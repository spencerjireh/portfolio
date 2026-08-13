"""
Headless shell for the furl tool. The GUI add-on is the primary path.

    blender -b rose.blend --factory-startup -P scripts/make_furled_key.py -- --check
    blender -b rose.blend --factory-startup -P scripts/make_furled_key.py -- --save

    --check   compute and report, write nothing (default)
    --save    write the Furled key back into the .blend
    --table   print the per-island lean/phi table
    --<name> <value>   override any parameter in rose_furl.DEFAULTS

Prefer the add-on. Tuning a closing transform means dragging its sliders with
Furled.value at 1 and watching the bud rebuild; a save/close/run/reopen loop
cannot do that. This exists for CI, for bulk regeneration, and for the case
where nobody has configured the script directory yet.

--save has one sharp edge: if the GUI has rose.blend open, the next save from
that session overwrites whatever this wrote, silently. Close the file first.
"""

import os
import sys

import bpy

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "lib"))
import rose_furl  # noqa: E402

OBJECT_NAME = "Rose"


def parse_args():
    argv = sys.argv
    args = argv[argv.index("--") + 1 :] if "--" in argv else []
    opts = {"save": False, "table": False, "blend": None, "only_selected": False}
    params = {}
    i = 0
    while i < len(args):
        a = args[i]
        nxt = args[i + 1] if i + 1 < len(args) else None
        if a == "--save":
            opts["save"] = True
        elif a == "--check":
            opts["save"] = False
        elif a == "--table":
            opts["table"] = True
        elif a == "--blend" and nxt:
            opts["blend"] = nxt
            i += 1
        elif a.startswith("--") and a[2:].replace("-", "_") in rose_furl.DEFAULTS and nxt:
            params[a[2:].replace("-", "_")] = float(nxt)
            i += 1
        i += 1
    return opts, params


def main():
    opts, params = parse_args()

    if not bpy.data.filepath:
        if not opts["blend"]:
            raise SystemExit("\n  no .blend loaded and no --blend given\n")
        bpy.ops.wm.open_mainfile(filepath=opts["blend"])

    obj = bpy.data.objects.get(OBJECT_NAME)
    if obj is None or obj.type != "MESH":
        raise SystemExit(f"\n  no mesh object named '{OBJECT_NAME}'\n")

    try:
        result = rose_furl.rebuild_furled(obj, params, opts["only_selected"], write=opts["save"])
    except rose_furl.FurlError as exc:
        raise SystemExit(f"\n  furl failed: {exc}\n") from exc

    settings = dict(rose_furl.DEFAULTS)
    settings.update(params)
    print(f"  islands    {result['islands']}  ({result['moved']} closed)")
    print("  params     " + "  ".join(f"{k} {v}" for k, v in settings.items() if k in params) or "  params     defaults")
    for skip in result["skipped"]:
        print(f"    skipped island {skip['island']}: {skip['skipped']}")
    if result["shared"]:
        print("  warning: this mesh has multiple users; the key was written to all of them")

    if result["drift"] is not None:
        # Idempotency is measured, not asserted. Re-running with the same
        # parameters must report ~0 here.
        print(f"  drift      max |new - existing| = {result['drift']:.6f}")

    if opts["table"]:
        print(f"\n  {'island':>6}  {'lean':>7}  {'phi':>7}  {'coh':>5}  {'r/S':>5}")
        for r in result["report"]:
            if "skipped" in r:
                continue
            print(
                f"  {r['island']:>6}  {r['lean_deg']:>6.1f}d  {r['phi_deg']:>6.1f}d  "
                f"{r['coherence']:>5.2f}  {r['anchor_r']:>5.3f}"
            )

    if opts["save"]:
        bpy.ops.wm.save_mainfile()
        print(f"\n  saved      {bpy.data.filepath}")
    else:
        print("\n  nothing written (--check). Pass --save to write the key.")


if __name__ == "__main__":
    main()
