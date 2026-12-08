#!/usr/bin/env python3
"""Bake a customized Evoxa companion VRM from the CC0 Sendagaya Shino model.

Recolors the base VRM to the reference palette (chestnut hair, brown eyes,
cream top, navy pleated skirt, blue ribbon), shrinks textures and repacks the
GLB so the asset is small enough to ship inside the APK.

Usage: python3 bake.py <in.vrm> <out.vrm>
"""
import io
import json
import struct
import sys

from PIL import Image

# ---------------------------------------------------------------- utilities


def lerp(a, b, t):
    return a + (b - a) * t


def ramp(stops):
    """stops: [(luma, (r,g,b)), ...] -> three 256 entry LUTs."""
    stops = sorted(stops)
    luts = [[0] * 256 for _ in range(3)]
    for i in range(256):
        lo, hi = stops[0], stops[-1]
        for s in stops:
            if s[0] <= i:
                lo = s
            if s[0] >= i:
                hi = s
                break
        span = max(1, hi[0] - lo[0])
        t = (i - lo[0]) / span
        for c in range(3):
            luts[c][i] = int(round(lerp(lo[1][c], hi[1][c], t)))
    return luts


def apply_ramp(img, stops, keep_alpha=True):
    alpha = img.getchannel('A') if keep_alpha and img.mode == 'RGBA' else None
    g = img.convert('RGB').convert('L')
    luts = ramp(stops)
    out = Image.merge('RGB', (g.point(luts[0]), g.point(luts[1]), g.point(luts[2])))
    if alpha is not None:
        out.putalpha(alpha)
    return out


def encode(img, fmt):
    buf = io.BytesIO()
    if fmt == 'jpeg':
        img.convert('RGB').save(buf, 'JPEG', quality=90, optimize=True)
        return buf.getvalue(), 'image/jpeg'
    img.save(buf, 'PNG', optimize=True)
    return buf.getvalue(), 'image/png'


def has_alpha(img):
    if img.mode != 'RGBA':
        return False
    lo, hi = img.getchannel('A').getextrema()
    return lo < 250


# ------------------------------------------------------------------ palette

HAIR = [
    (0, (15, 8, 4)),
    (56, (46, 27, 14)),
    (112, (74, 45, 23)),
    (172, (98, 62, 33)),
    (228, (102, 69, 40)),
    (255, (120, 84, 52)),
]
HAIR_TIP = [
    (0, (26, 14, 7)),
    (70, (64, 38, 19)),
    (150, (100, 62, 32)),
    (215, (112, 77, 44)),
    (255, (136, 98, 60)),
]
EYE = [
    (0, (22, 13, 8)),
    (70, (78, 45, 24)),
    (140, (122, 76, 36)),
    (205, (168, 116, 58)),
    (255, (226, 190, 130)),
]
CREAM = [
    (0, (92, 84, 70)),
    (46, (170, 156, 132)),
    (92, (222, 208, 182)),
    (140, (243, 232, 210)),
    (200, (251, 244, 228)),
    (255, (255, 253, 246)),
]
NAVY = [
    (0, (8, 11, 21)),
    (52, (19, 28, 52)),
    (104, (30, 43, 77)),
    (160, (44, 60, 96)),
    (220, (70, 86, 120)),
    (255, (96, 110, 140)),
]
RIBBON = [
    (0, (10, 18, 42)),
    (60, (26, 48, 104)),
    (120, (40, 78, 168)),
    (190, (70, 116, 214)),
    (255, (140, 176, 244)),
]
SHOE = [
    (0, (12, 12, 18)),
    (70, (32, 34, 48)),
    (150, (58, 60, 78)),
    (255, (96, 98, 116)),
]

# material name prefix -> (ramp, max texture edge)
PLAN = {
    'F00_000_HairBack_00_HAIR': (HAIR, 1024),
    'F00_000_Hair_00_HAIR_01': (HAIR, 1024),
    'F00_000_Hair_00_HAIR_02': (HAIR_TIP, 1024),
    'F00_000_00_EyeIris_00_EYE': (EYE, 512),
    'F00_001_01_Tops_01_CLOTH': (CREAM, 1024),
    'F00_001_01_Bottoms_01_CLOTH': (NAVY, 512),
    'F00_001_01_Accessory_01_CLOTH': (RIBBON, 256),
    'F00_001_01_Shoes_01_CLOTH': (SHOE, 256),
}

FACTORS = {
    'F00_000_HairBack_00_HAIR': (1.0, 1.0, 1.0, 1.0),
    'F00_000_Hair_00_HAIR_01': (1.0, 1.0, 1.0, 1.0),
    'F00_000_Hair_00_HAIR_02': (1.0, 1.0, 1.0, 1.0),
    'F00_000_00_FaceEyelash_00_FACE': (0.30, 0.185, 0.11, 1.0),
    'F00_000_00_FaceEyeline_00_FACE': (0.30, 0.185, 0.11, 1.0),
    'F00_000_00_FaceBrow_00_FACE': (0.34, 0.21, 0.125, 1.0),
}

MAX_EDGE_DEFAULT = 1024
# textures that must stay lossless because they carry alpha
ALPHA_KEEP = ('FaceEyeline', 'FaceEyelash', 'FaceBrow', 'EyeHighlight', 'EyeExtra')


def parse_glb(raw):
    assert raw[:4] == b'glTF', 'not a GLB'
    off = 12
    chunks = []
    while off < len(raw):
        clen, ctype = struct.unpack('<II', raw[off:off + 8])
        chunks.append((ctype, raw[off + 8:off + 8 + clen]))
        off += 8 + clen
    jchunk = next(c for c in chunks if c[0] == 0x4E4F534A)[1]
    bchunk = next(c for c in chunks if c[0] == 0x004E4942)[1]
    return json.loads(jchunk.decode('utf-8')), bytearray(bchunk)


def write_glb(gltf, binbuf):
    js = json.dumps(gltf, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    js += b' ' * ((4 - len(js) % 4) % 4)
    b = bytes(binbuf) + b'\x00' * ((4 - len(binbuf) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(b)
    out = bytearray()
    out += b'glTF' + struct.pack('<II', 2, total)
    out += struct.pack('<II', len(js), 0x4E4F534A) + js
    out += struct.pack('<II', len(b), 0x004E4942) + b
    return bytes(out)


def main(src, dst):
    gltf, buf = parse_glb(open(src, 'rb').read())
    old = [(bv.get('byteOffset', 0), bv['byteLength']) for bv in gltf['bufferViews']]

    # index images by the material that uses them (via baseColorTexture)
    img_plan = {}
    for m in gltf.get('materials', []):
        name = m.get('name', '')
        tex = m.get('pbrMetallicRoughness', {}).get('baseColorTexture', {}).get('index')
        for key, (rp, edge) in PLAN.items():
            if name.startswith(key) and tex is not None:
                src_img = gltf['textures'][tex]['source']
                img_plan[src_img] = (rp, edge)

    new_image_bytes = {}
    stats = []
    for i, im in enumerate(gltf.get('images', [])):
        bv_index = im['bufferView']
        bv = gltf['bufferViews'][bv_index]
        o, ln = old[bv_index]
        data = bytes(buf[o:o + ln])
        try:
            img = Image.open(io.BytesIO(data))
            img.load()
        except Exception:
            continue
        rgba = img.convert('RGBA')
        alpha = has_alpha(rgba)
        img = rgba if alpha else img.convert('RGB')
        plan = img_plan.get(i)
        max_edge = plan[1] if plan else MAX_EDGE_DEFAULT
        name = im.get('name', '')
        if 'Thumbnail' in name or (not plan and 'Matcap' in name):
            img = img.resize((96, 96))
            max_edge = 96
        if plan:
            img = apply_ramp(img if img.mode == 'RGBA' else img.convert('RGBA'),
                             plan[0], keep_alpha=img.mode == 'RGBA')
        if max(img.width, img.height) > max_edge:
            r = max_edge / max(img.width, img.height)
            img = img.resize((max(1, round(img.width * r)), max(1, round(img.height * r))),
                             Image.LANCZOS)
        want_alpha = (img.mode == 'RGBA' and has_alpha(img)) or any(k in name for k in ALPHA_KEEP)
        payload, mime = encode(img, 'png' if want_alpha else 'jpeg')
        new_image_bytes[bv_index] = payload
        im['mimeType'] = mime
        stats.append((name, img.size, mime, len(data), len(payload)))

    for m in gltf.get('materials', []):
        name = m.get('name', '')
        for key, fac in FACTORS.items():
            if name.startswith(key):
                pbr = m.setdefault('pbrMetallicRoughness', {})
                pbr['baseColorFactor'] = list(fac)

    # VRM0 stores the real MToon colours in the VRM extension, not in the
    # glTF material, so they have to be rewritten there as well.
    mtoon = {
        'F00_000_HairBack_00_HAIR': ((0.80, 0.73, 0.67, 1), (0.48, 0.36, 0.28, 1)),
        'F00_000_Hair_00_HAIR_01': ((0.80, 0.73, 0.67, 1), (0.48, 0.36, 0.28, 1)),
        'F00_000_Hair_00_HAIR_02': ((0.82, 0.75, 0.68, 1), (0.55, 0.42, 0.32, 1)),
        'F00_000_00_FaceEyelash_00_FACE': ((0.24, 0.145, 0.085, 1), (0.16, 0.095, 0.055, 1)),
        'F00_000_00_FaceEyeline_00_FACE': ((0.24, 0.145, 0.085, 1), (0.16, 0.095, 0.055, 1)),
        'F00_000_00_FaceBrow_00_FACE': ((0.26, 0.155, 0.09, 1), (0.18, 0.105, 0.06, 1)),
    }
    for mp in gltf.get('extensions', {}).get('VRM', {}).get('materialProperties', []):
        name = mp.get('name', '')
        for key, (col, shade) in mtoon.items():
            if name.startswith(key):
                vp = mp.setdefault('vectorProperties', {})
                vp['_Color'] = list(col)
                vp['_ShadeColor'] = list(shade)
                vp['_EmissionColor'] = [0, 0, 0, 1]
                vp['_OutlineColor'] = [0.13, 0.08, 0.05, 1]

    # rebuild the binary buffer, bufferView by bufferView
    out = bytearray()
    for i, bv in enumerate(gltf['bufferViews']):
        o, ln = old[i]
        data = new_image_bytes.get(i)
        if data is None:
            data = bytes(buf[o:o + ln])
        while len(out) % 4:
            out += b'\x00'
        bv['byteOffset'] = len(out)
        bv['byteLength'] = len(data)
        out += data
    while len(out) % 4:
        out += b'\x00'
    gltf['buffers'] = [{'byteLength': len(out)}]

    blob = write_glb(gltf, out)
    open(dst, 'wb').write(blob)
    print('wrote %s  %.2f MB' % (dst, len(blob) / 1048576))
    for name, size, mime, before, after in stats:
        if before > 20000 or name.lower().startswith('thumbnail'):
            print('  %-38s %-10s %7.2f KB -> %6.1f KB' %
                  (name[:38], '%dx%d' % size, before / 1024, after / 1024))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
