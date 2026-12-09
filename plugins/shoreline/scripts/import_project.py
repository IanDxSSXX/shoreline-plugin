#!/usr/bin/env python3
"""Copy a complete LaTeX project after validating every archive entry."""
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import sys
import zipfile

MAX_TOTAL = 100 * 1024 * 1024
MAX_FILE = 30 * 1024 * 1024
MAX_FILES = 2000

def validate_name(name):
    p = PurePosixPath(name)
    if not name or '\\' in name or '\x00' in name or p.is_absolute() or '..' in p.parts or ':' in name:
        raise ValueError('Unsafe project path: ' + name)
    if any(part in ('.git', '.shoreline', 'node_modules') for part in p.parts):
        raise ValueError('Project contains an unrelated private/runtime folder: ' + name)
    return p

def import_project(source, target):
    source, target = Path(source), Path(target)
    if source.is_symlink():
        raise ValueError('Import a real project, not a symlink.')
    records = []
    archive = None
    if source.is_dir():
        for item in source.rglob('*'):
            if item.is_symlink():
                raise ValueError('Project contains a symlink: ' + str(item))
            if item.is_file():
                records.append((item.relative_to(source).as_posix(), item.stat().st_size, item))
    elif source.suffix.lower() == '.zip':
        archive = zipfile.ZipFile(source)
        for entry in archive.infolist():
            validate_name(entry.filename)
            mode = entry.external_attr >> 16
            if stat.S_ISLNK(mode) or (stat.S_IFMT(mode) and not (stat.S_ISREG(mode) or stat.S_ISDIR(mode))):
                raise ValueError('Archive contains a special file: ' + entry.filename)
            if entry.flag_bits & 1:
                raise ValueError('Encrypted ZIP files are unsupported.')
            if entry.is_dir() or entry.filename.startswith('__MACOSX/') or Path(entry.filename).name == '.DS_Store':
                continue
            records.append((entry.filename, entry.file_size, entry))
    elif source.suffix.lower() == '.tex':
        records = [(source.name, source.stat().st_size, source)]
    else:
        raise ValueError('Import an Overleaf source ZIP, project folder, or .tex file. A PDF is a reference, not editable LaTeX source.')
    try:
        if not records or len(records) > MAX_FILES or sum(r[1] for r in records) > MAX_TOTAL or any(r[1] > MAX_FILE for r in records):
            raise ValueError('Project exceeds limits (2,000 files / 100 MB total / 30 MB per file), or is empty.')
        names = [validate_name(r[0]) for r in records]
        # Remove a single wrapper directory, without flattening any project subfolders.
        strip = all(len(n.parts) > 1 for n in names) and len({n.parts[0] for n in names}) == 1
        seen = set()
        for name, size, entry in records:
            parts = validate_name(name).parts
            relative = Path(*parts[1:]) if strip else Path(*parts)
            key = relative.as_posix().casefold()
            if key in seen or relative.name == '.shoreline-resume.json':
                raise ValueError('Duplicate/reserved project path: ' + str(relative))
            seen.add(key)
            output = target / relative
            output.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            if archive:
                with archive.open(entry) as src, open(output, 'xb') as dest:
                    remaining = size
                    while data := src.read(min(1024 * 1024, remaining + 1)):
                        remaining -= len(data)
                        if remaining < 0:
                            raise ValueError('ZIP expanded beyond its declared size.')
                        dest.write(data)
                    if remaining:
                        raise ValueError('Incomplete ZIP entry.')
            else:
                shutil.copyfile(entry, output)
            os.chmod(output, 0o600)
        candidates = []
        for tex in target.rglob('*.tex'):
            if '\\documentclass' in tex.read_text(errors='replace'):
                candidates.append(tex.relative_to(target).as_posix())
        if not candidates:
            raise ValueError('No LaTeX entry file with \\documentclass found.')
        return {'files': len(records), 'mainCandidates': sorted(candidates)}
    finally:
        if archive:
            archive.close()

if __name__ == '__main__':
    try:
        print(json.dumps(import_project(*sys.argv[1:])))
    except Exception as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
