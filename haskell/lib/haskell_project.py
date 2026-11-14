"""What the haskell plugin's commands share: which project a file belongs to."""

import os
import pathlib

# Files that make a folder a project of one or more packages, and those that make it a package or a
# folder for ghcid.
PROJECT_FILES = ('cabal.project', 'stack.yaml')
PACKAGE_FILES = ('.ghcid',)


def find_root(path):
    """The project root for PATH: the nearest folder upward with a cabal.project or stack.yaml file,
    else the nearest with a *.cabal or .ghcid file, else PATH's folder. A package inside a project so
    belongs to the project, as cabal and stack see it."""
    p = pathlib.Path(path or '.').resolve()
    start = p if p.is_dir() else p.parent
    package = None
    for d in (start, *start.parents):
        try:
            names = os.listdir(d)
        except OSError:
            continue
        if any(n in PROJECT_FILES for n in names):
            return d
        if package is None and any(n in PACKAGE_FILES or n.endswith('.cabal') for n in names):
            package = d
    return package or start
