// Express encodes Unicode attachment names using RFC 5987, with a safe fallback.
export function sendEpub(res, file, filename = "book.epub") {
  const cleaned = String(filename)
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, "_");
  const name = cleaned.toLowerCase().endsWith(".epub") ? cleaned : `${cleaned || "book"}.epub`;
  res.download(file, name, {
    headers: { "Content-Type": "application/epub+zip" },
  }, (err) => {
    if (!err || res.headersSent) return;
    res.status(err.statusCode === 404 || err.code === "ENOENT" ? 404 : 500)
      .json({ error: "EPUB download unavailable. Please convert the book again." });
  });
}
// A deploy/restart wipes the dyno disk, so a restored done job often has
// no local EPUB even though its library copy exists. Match that copy
// exactly: same byte size and same normalized filename base (library
// names carry a -ch<N> marker and random suffix). Exact-size matching
// prevents serving a different edition/copy of the same title.
function normalizeBase(name) {
  return String(name || "")
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\.epub$/i, "")
    .replace(/-ch\d+-[a-z0-9]{6}$/i, "")
    .replace(/-[a-z0-9]{6}$/i, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export function findLibraryCopy(job, index) {
  if (!job?.filename || !Number(job.size) || !Array.isArray(index?.f)) return null;
  const wanted = normalizeBase(job.filename);
  if (!wanted) return null;
  const matches = index.f.filter(([path, size]) => {
    if (Number(size) !== Number(job.size) || !String(path).toLowerCase().endsWith(".epub")) return false;
    const candidate = normalizeBase(String(path).split("/").pop());
    // Library slugs truncate at 80 chars, so long titles match by prefix;
    // exact byte size above keeps this from serving a different copy.
    return candidate === wanted || wanted.startsWith(candidate) || candidate.startsWith(wanted);
  });
  return matches.length ? matches[matches.length - 1][0] : null;
}

export function libraryDownloadUrl(repo, path) {
  return `https://huggingface.co/datasets/${repo}/resolve/main/${String(path).split("/").map(encodeURIComponent).join("/")}?download=true`;
}
