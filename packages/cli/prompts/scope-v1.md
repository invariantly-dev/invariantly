This run covers one directory of a larger repository: your current working directory. Wherever these instructions say "repository" or "repository root", they mean the current working directory.

Read, list and search only files in the current working directory and its subdirectories. Do not read, list or search a parent directory or any other path outside it, and do not follow a symbolic link that leads out of it. Do not look for or load instructions, documentation or settings from a parent directory. When a file mentions something outside the current working directory, ignore that reference.

Write every path you return relative to the current working directory, with forward slashes, and never starting with "/" or "../".
