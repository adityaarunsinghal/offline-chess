#!/usr/bin/env python3
"""Print the ZIP entries in which two APKs differ. Used by verify.sh when a signature does not carry over.

Usage: apk-diff.py given.apk rebuilt.apk
"""
import hashlib
import re
import struct
import sys
import zipfile

# v1 (JAR) signature files exist only in a signed APK, so they are not differences.
SIGNATURE_FILE = re.compile(r'META-INF/([^/]+\.(SF|RSA|DSA|EC)|MANIFEST\.MF)$')


def entries(path):
    found = {}
    with zipfile.ZipFile(path) as archive, open(path, 'rb') as raw:
        for position, info in enumerate(name for name in archive.infolist()
                                        if not SIGNATURE_FILE.match(name.filename)):
            raw.seek(info.header_offset + 26)
            name_length, extra_length = struct.unpack('<HH', raw.read(4))
            raw.seek(info.header_offset + 30 + name_length)
            local_extra = raw.read(extra_length)
            packed = raw.read(info.compress_size)
            found[info.filename] = {
                'position': position,
                'content': hashlib.sha256(archive.read(info)).hexdigest(),
                'size': info.file_size,
                'compression': (info.compress_type, hashlib.sha256(packed).hexdigest()),
                'time': info.date_time,
                'header': (info.create_system, info.create_version, info.extract_version, info.flag_bits,
                           info.internal_attr, info.external_attr, info.extra, info.comment),
                'padding': local_extra,
            }
    return found


def main(given_path, rebuilt_path):
    given, rebuilt = entries(given_path), entries(rebuilt_path)
    lines = []
    for name in sorted(set(given) | set(rebuilt)):
        if name not in rebuilt:
            lines.append('only in the given APK:  %s (%d bytes)' % (name, given[name]['size']))
        elif name not in given:
            lines.append('only in the fresh build: %s (%d bytes)' % (name, rebuilt[name]['size']))
        else:
            a, b = given[name], rebuilt[name]
            if a['content'] != b['content']:
                lines.append('content differs:         %s (%d and %d bytes, SHA-256 %s… and %s…)'
                             % (name, a['size'], b['size'], a['content'][:16], b['content'][:16]))
                continue
            kinds = [label for key, label in (('compression', 'compressed bytes'), ('time', 'timestamp'),
                                              ('header', 'ZIP header fields'), ('padding', 'alignment padding'))
                     if a[key] != b[key]]
            if kinds:
                lines.append('same content, different %s: %s' % (' and '.join(kinds), name))
    shared = [name for name in given if name in rebuilt]
    if sorted(shared, key=lambda name: given[name]['position']) != sorted(shared, key=lambda name: rebuilt[name]['position']):
        lines.append('the entries are in a different order')
    if not lines:
        lines.append('no entry differs; the difference is in the ZIP directory or the signature itself')
    elif all('alignment padding' in line for line in lines):
        lines.append('Only padding differs: the APK was signed without "apksigner sign --alignment-preserved true".')
    print('\n'.join('  ' + line for line in lines))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
