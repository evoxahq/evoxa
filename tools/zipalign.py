#!/usr/bin/env python3
"""Minimal zipalign replacement: aligns STORED zip entries to 4 bytes.

Rebuilds the archive preserving order, compression and metadata. Uncompressed
entries get a 0xD935 alignment extra field so payloads start on a 4-byte
boundary (required for resources.arsc on Android 11+).
"""
import struct
import sys
import zipfile
import zlib


def build_extra(extra: bytes, base_offset: int) -> bytes:
    """Return extra field with alignment padding, and aligned data offset."""
    clean = b""
    i = 0
    while i + 4 <= len(extra):
        hid, size = struct.unpack_from("<HH", extra, i)
        if i + 4 + size > len(extra):
            break
        if hid != 0xD935:
            clean += extra[i:i + 4 + size]
        i += 4 + size

    need = (-(base_offset + len(clean))) % 4
    if need == 0:
        return clean
    if need < 4:
        need += 4
    return clean + struct.pack("<HH", 0xD935, need - 4) + b"\x00" * (need - 4)


def main(src: str, dst: str) -> None:
    with zipfile.ZipFile(src) as zin:
        entries = [(info, zin.read(info.filename)) for info in zin.infolist()]

    cd = []
    with open(dst, "wb") as f:
        for info, data in entries:
            name = info.filename.encode("utf-8")
            stored = info.compress_type == zipfile.ZIP_STORED
            crc = zlib.crc32(data) & 0xFFFFFFFF
            if stored:
                payload = data
                method = zipfile.ZIP_STORED
            else:
                co = zlib.compressobj(9, zlib.DEFLATED, -15)
                payload = co.compress(data) + co.flush()
                method = zipfile.ZIP_DEFLATED

            offset = f.tell()
            extra = b""
            if stored:
                base = offset + 30 + len(name)
                extra = build_extra(info.extra, base)
            else:
                extra = info.extra

            flag_bits = info.flag_bits & ~0x08  # no data descriptor
            y, mo, d, h, mi, se = info.date_time
            dos_time = (h << 11) | (mi << 5) | (se // 2)
            dos_date = ((y - 1980) << 9) | (mo << 5) | d

            local = struct.pack(
                "<IHHHHHIIIHH",
                0x04034B50, 20, flag_bits, method,
                dos_time, dos_date, crc, len(payload), len(data),
                len(name), len(extra),
            )
            f.write(local)
            f.write(name)
            f.write(extra)
            f.write(payload)
            cd.append((info, name, flag_bits, method, dos_time, dos_date,
                       crc, len(payload), len(data), extra, offset))

        cd_start = f.tell()
        for (info, name, flag_bits, method, dos_time, dos_date,
             crc, csize, usize, extra, offset) in cd:
            central = struct.pack(
                "<IHHHHHHIIIHHHHHII",
                0x02014B50, 20, 20, flag_bits, method,
                dos_time, dos_date, crc, csize, usize,
                len(name), len(extra), 0, 0, 0,
                info.external_attr, offset,
            )
            f.write(central)
            f.write(name)
            f.write(extra)
        cd_end = f.tell()

        f.write(struct.pack(
            "<IHHHHIIH",
            0x06054B50, 0, 0, len(cd), len(cd),
            cd_end - cd_start, cd_start, 0,
        ))

    with zipfile.ZipFile(dst) as z:
        bad = z.testzip()
        if bad is not None:
            raise SystemExit("corrupt entry: " + bad)

    with zipfile.ZipFile(dst) as z:
        for info in z.infolist():
            if info.compress_type == zipfile.ZIP_STORED:
                with open(dst, "rb") as f:
                    f.seek(info.header_offset)
                    hdr = f.read(30)
                    nlen, elen = struct.unpack_from("<HH", hdr, 26)
                    data_start = info.header_offset + 30 + nlen + elen
                    if data_start % 4 != 0:
                        raise SystemExit("misaligned: %s at %d" % (info.filename, data_start))

    print("aligned %d entries -> %s" % (len(cd), dst))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
