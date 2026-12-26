// The visitor id (uid) proves who started a job, but saved job records sit in
// a public dataset. Only a one-way hash of it is written there.
import crypto from "node:crypto";

const PREFIX = "sha256:";
const hash = (uid) => PREFIX + crypto.createHash("sha256").update(String(uid)).digest("hex");

/** Copy of a job that is safe to save publicly. */
export function publicJob(job) {
  if (!job?.uid || job.uid.startsWith(PREFIX)) return job;
  return { ...job, uid: hash(job.uid) };
}

/** True when `uid` started the job; restored jobs only know the hash. */
export function ownsJob(job, uid) {
  if (!job.uid) return true;
  return job.uid.startsWith(PREFIX) ? hash(uid) === job.uid : uid === job.uid;
}
