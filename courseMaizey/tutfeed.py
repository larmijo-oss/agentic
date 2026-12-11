#!/usr/bin/env python3
# tutfeed.py -- chunk tutorials into section turns and dictate each one.
# usage:   python3 tutfeed.py tut1.md tut2.md ...   (files in document order)
# env:     HARNESSD, APPID, MODEL,
#          SKIP (turns to skip from the top of the whole list; to resume an
#          interrupted feed, set it to the last printed turn and rerun the
#          same command)
import json, os, re, ssl, sys, urllib.request

SKIP     = int(os.environ.get("SKIP", "0"))
HARNESSD = os.environ.get("HARNESSD", "https://mada.eecs.umich.edu")
APPID    = os.environ.get("APPID", "edu.umich.reactive.YOUR_UNIQNAME")
if "YOUR_UNIQNAME" in APPID:             # placeholder means the student never set it
    sys.exit("error: APPID still contains YOUR_UNIQNAME -- set it to your uniqname")
MODEL    = os.environ.get("MODEL", "gemma4:e4b") # qwen3.5:9b doesn't do structured output well
MAXCHARS = 4000                          # = MAX_RECALL_ITEM_CHARS: keep every bullet whole

ssl._create_default_https_context = ssl._create_unverified_context  # mada's cert

def chunkify(markdown, docname):
    chunks = []
    # the YAML front matter is publication metadata, not course content --
    # dictating it makes a no-content turn
    markdown = re.sub(r"\A---\n.*?\n---\n", "", markdown, flags=re.S)
    # prefer ## cuts, fallback to # cuts for flatter documents
    marker = "## " if re.search(r"^## ", markdown, re.M) else "# "
    for section in re.split(rf"\n(?={marker})", markdown):     # files without ## fall back to #
        body = section.strip()
        if not body:
            continue
        heading = body.splitlines()[0][len(marker):].strip() if body.startswith(marker) else "preamble"
        pieces, current = [], ""
        for para in body.split("\n\n"):                     # oversize: cut on blank lines
            if current and len(current) + len(para) > MAXCHARS:
                pieces.append(current)
                current = ""
            current += para + "\n\n"
        pieces.append(current)
        for part, piece in enumerate(pieces, 1):
            suffix = f" (part {part})" if len(pieces) > 1 else ""
            chunks.append(f"In {docname}, section '{heading}'{suffix}:\n\n{piece.strip()}")
    return chunks

def dictate(text):
    body = json.dumps({"appID": APPID, "model": MODEL, "stream": True,
                       "messages": [{"role": "user", "content": text}]}).encode()
    request = urllib.request.Request(f"{HARNESSD}/llmsearch", data=body,
                                     headers={"Content-Type": "application/json"})
    urllib.request.urlopen(request, timeout=900).read()     # drain SSE to stream end

chunks = []
for path in sys.argv[1:]:
    chunks.extend(chunkify(open(path, encoding="utf-8").read(), os.path.basename(path)))
print(f"{len(chunks)} chunks")
for i, chunk in enumerate(chunks, 1):
    if i <= SKIP:                        # resume: skip what a previous run already fed
        continue
    dictate(chunk)
    print(f"turn {i}: {chunk.splitlines()[0][:70]}")
