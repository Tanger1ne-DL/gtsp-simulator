"""Repack aapt2 output with a stored classes.dex.

aapt2 has already packed AndroidManifest.xml, resources and assets (including
assets/web) into the base APK. This script copies every base entry as-is and
replaces/creates only classes.dex, which must be stored (uncompressed) so that
zipalign can align it for uncompressed dex loading.

Usage:
    python repack_apk.py <base.apk> <classes.dex> <out.apk>
"""
import sys
import zipfile

if len(sys.argv) != 4:
    sys.stderr.write("usage: repack_apk.py <base.apk> <classes.dex> <out.apk>\n")
    sys.exit(2)

base, dex, out = sys.argv[1:4]
seen = set()

with zipfile.ZipFile(base) as zin, zipfile.ZipFile(out, "w") as zout:
    for info in zin.infolist():
        name = info.filename
        if name == "classes.dex" or name in seen:
            continue
        seen.add(name)
        data = zin.read(name)
        entry = zipfile.ZipInfo(name, date_time=info.date_time)
        entry.external_attr = info.external_attr
        entry.create_system = info.create_system
        # resources.arsc must stay uncompressed for Android 11+.
        if name == "resources.arsc":
            entry.compress_type = zipfile.ZIP_STORED
        else:
            entry.compress_type = zipfile.ZIP_DEFLATED
        zout.writestr(entry, data)

    dex_bytes = open(dex, "rb").read()
    dex_entry = zipfile.ZipInfo("classes.dex", date_time=(2026, 1, 1, 0, 0, 0))
    dex_entry.external_attr = 0o644 << 16
    dex_entry.compress_type = zipfile.ZIP_STORED
    zout.writestr(dex_entry, dex_bytes)

print("repacked", out)
