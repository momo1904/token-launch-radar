# vendor/

Place make.fun's official `makefun-board.ts` here, copied **unchanged** from the
competition kit. `main.ts` imports `buildDossier` from `./vendor/makefun-board.ts`
and writes `/output/dossier.json` with it; the scorer reruns the same file
byte-for-byte and compares. Do not edit the file, and do not gitignore this
directory. Until the official file is in place, `main.ts` still writes the
board, data and dashboard and reports that the dossier was skipped.
